import { randomUUID } from 'node:crypto'
import { nowIso } from '../domain/ids.js'

/**
 * Outbox dispatcher.
 *
 * Delivery is at-least-once: a message is retried until it is dispatched,
 * skipped as a no-op, or exhausts its attempts. Idempotency is enforced by the
 * unique `idempotency_key` at insert time and by the assignment status at
 * dispatch time, so a replay never starts a second assignment.
 */

export const BACKOFF_MS = [1_000, 5_000, 30_000, 120_000]
export const MAX_ATTEMPTS = 5

/**
 * How long a claim on a message holds. A worker that takes longer renews it
 * (the workspace lane heartbeats); a process that dies lets it run out, and
 * the next claim after that picks the row up again.
 */
const LEASE_MS = 60_000

/**
 * Errors that a retry cannot fix. A stale dispatch for a revision that is no
 * longer queued has been superseded: whenever the task is queued again a fresh
 * message with a new idempotency key is written, so retrying the old one only
 * burns attempts and leaves a misleading `failed` row behind.
 */
const PERMANENT_CODES = new Set(['CONFLICT', 'NOT_FOUND', 'VALIDATION'])

/**
 * Workspace failures no retry can fix. A worktree that is no longer the tree
 * the diff described needs a person to look at it: retrying would only commit
 * whatever the worktree holds by the time the attempts run out.
 */
const WORKSPACE_PERMANENT_CODES = new Set(['TREE_CHANGED'])

// Statuses a dispatch can no longer change. `running` belongs here: starting a
// run enqueues a dispatch for the stage it creates, so the work-item message
// that started the run finds that assignment already running when it recurses
// into it. Starting is idempotent, so the second claim is a no-op — retrying it
// would burn the whole backoff and leave a misleading `failed` row whenever a
// stage runs longer than a couple of minutes.
const SKIP_STATUSES = new Set([
  'missing', 'missing_run', 'missing_stage', 'item_not_runnable',
  'run_completed', 'run_canceled', 'run_blocked', 'run_waiting_approval',
  'completed', 'failed', 'canceled', 'lost', 'waiting_approval', 'running',
])

/**
 * Messages that work on a run's git workspace. They talk to git and to
 * scripts, so they are processed by the asynchronous drain, never inside the
 * synchronous one that starts assignments.
 */
const WORKSPACE_KINDS = ['workspace.prepare', 'workspace.commit', 'workspace.cleanup']

// A workspace step did its job.
const WORKSPACE_DONE = new Set(['ready', 'committed', 'no_changes', 'removed'])

// A workspace step has nothing left to do, and no retry would change that. The
// run's own state decides what happens next (resume re-queues preparation, a
// closed task re-queues cleanup), so the message is closed with its reason.
const WORKSPACE_SKIP = new Set([
  'missing_run', 'not_needed', 'already_removed', 'already_degraded', 'already_committed',
  'not_accepted', 'blocked', 'degraded', 'run_not_running',
  // Accepted work whose commit failed waits for a person; no retry of the
  // cleanup would change that. (`uncommitted_accepted` is the other case: the
  // commit has not run yet, so the cleanup is retried until it has.)
  'commit_failed',
])

export function createDispatcher({
  ro, runs, backoffMs = BACKOFF_MS, maxAttempts = MAX_ATTEMPTS, clock = () => Date.now(),
  owner = `dsh-${process.pid}-${randomUUID().slice(0, 8)}`, leaseMs = LEASE_MS,
}) {
  let timer = null
  // One lane per repository: git work on one repository runs one message at a
  // time, work on different repositories runs side by side.
  const lanes = new Map()
  // Lanes queued or running. `idle()` waits on this count and not on the map:
  // a settled promise left in the map by a path that did not clean up would
  // have a `while (lanes.size > 0)` loop spin on it for ever, and a loop that
  // never yields to the event loop starves the very timer meant to end it.
  let activeLanes = 0
  const quiet = []

  // The claim decides what is due and the retry stamps when the next attempt
  // is; both read the injected clock, the claim once per drain and the retry
  // when the attempt is given up (a workspace lane can run for a long time
  // before its step fails). Read from two clocks — the wall clock for one and
  // the injected one for the other — a row stamped from the injected clock was
  // compared against the wall clock and waited for the wrong amount of time.
  function claim(limit, kinds, now) {
    return ro.claimOutbox(new Date(now).toISOString(), limit, kinds, { owner, leaseMs })
  }

  function retry(message, error) {
    const attempts = message.attempts + 1
    const delay = backoffMs[Math.min(attempts - 1, backoffMs.length - 1)]
    const status = attempts >= maxAttempts ? 'failed' : 'pending'
    const row = ro.retryOutbox(message.id, {
      status,
      nextAttemptAt: status === 'pending' ? new Date(clock() + delay).toISOString() : null,
      error: String(error?.message ?? error ?? 'dispatch failed'),
    }, owner)
    if (row === null) return 'lost'
    return status
  }

  function skipPermanently(message, error) {
    const row = ro.markOutboxSkipped(message.id, String(error?.message ?? error ?? 'superseded'), owner)
    return row === null ? 'lost' : 'skipped'
  }

  function dispatchOne(message) {
    try {
      const payload = message.payload ?? {}
      if (message.kind !== 'assignment.dispatch') {
        // Say why the row was skipped: the settings page shows the reason, and
        // "kind ... is not dispatched" beats a blank.
        return ro.markOutboxSkipped(message.id, `kind ${message.kind} is not dispatched`, owner) === null ? 'lost' : 'skipped'
      }
      if (typeof payload.assignmentId !== 'string') {
        if (typeof payload.workItemId !== 'string') {
          return retry(message, 'payload has no assignmentId or workItemId')
        }
        let started
        try {
          started = runs.startRun({ workItemId: payload.workItemId }, 'system:dispatcher')
        } catch (error) {
          if (PERMANENT_CODES.has(error?.code)) return skipPermanently(message, error)
          throw error
        }
        if (started?.blocked === true) {
          // The task moved to awaiting_input and the event log explains why;
          // this dispatch has no assignment to start.
          return ro.markOutboxSkipped(message.id, started.reason ?? 'blocked', owner) === null ? 'lost' : 'skipped'
        }
        if (started?.preparing === true) {
          // The run started and is preparing its workspace; its first stage
          // does not exist yet. The message that started the run is done, and
          // the workspace message the run enqueued takes it from here.
          return ro.markOutboxDispatched(message.id, owner) === null ? 'lost' : 'dispatched'
        }
        return dispatchOne({ ...message, payload: { ...payload, assignmentId: started.assignment?.id } })
      }
      const assignment = ro.getAssignment(payload.assignmentId)
      if (assignment === null) {
        return ro.markOutboxSkipped(message.id, 'assignment no longer exists', owner) === null ? 'lost' : 'skipped'
      }
      const result = runs.startAssignment(payload.assignmentId)
      if (result?.status === 'started') {
        return ro.markOutboxDispatched(message.id, owner) === null ? 'lost' : 'dispatched'
      }
      if (SKIP_STATUSES.has(result?.status)) {
        return ro.markOutboxSkipped(message.id, `assignment is ${result.status}`, owner) === null ? 'lost' : 'skipped'
      }
      const state = retry(message, `assignment is ${result?.status ?? 'unknown'}`)
      return state === 'failed' ? 'failed' : 'retried'
    } catch (error) {
      const state = retry(message, error)
      return state === 'failed' ? 'failed' : state === 'lost' ? 'lost' : 'retried'
    }
  }

  /**
   * One workspace message: prepare, commit or clean up a run's worktree. A
   * preparation that used up its attempts does not leave the run stuck with no
   * stage — it degrades the run to read-only, with the reason on the record.
   */
  async function workspaceOne(message) {
    const payload = message.payload ?? {}
    const runId = typeof payload.runId === 'string' ? payload.runId : null
    if (runId === null) {
      return ro.markOutboxSkipped(message.id, 'payload has no runId', owner) === null ? 'lost' : 'skipped'
    }
    const handler = message.kind === 'workspace.prepare'
      ? runs.prepareWorkspace
      : message.kind === 'workspace.commit'
        ? runs.commitWorkspace
        : runs.cleanupWorkspace
    // A prepare can run a setup script for minutes: keep the lease alive while
    // it does, or another worker would decide this one is gone and take over.
    const heartbeat = setInterval(() => {
      try {
        ro.renewOutboxLease?.(message.id, owner, leaseMs)
      } catch {
        // The next heartbeat tries again; the work itself is unaffected.
      }
    }, Math.max(1_000, Math.floor(leaseMs / 3)))
    heartbeat.unref?.()
    try {
      if (typeof handler !== 'function') {
        return ro.markOutboxSkipped(message.id, `kind ${message.kind} is not dispatched`, owner) === null ? 'lost' : 'skipped'
      }
      // Only the cleanup takes options; prepare and commit take the actor next.
      const result = message.kind === 'workspace.cleanup'
        ? await handler(runId, { force: payload.force === true })
        : await handler(runId)
      if (WORKSPACE_DONE.has(result?.status)) {
        return ro.markOutboxDispatched(message.id, owner) === null ? 'lost' : 'dispatched'
      }
      // `workspace_<status>` is the handler saying the workspace is in a state
      // where this step has nothing to do (a preparation that already
      // happened, a commit for a worktree that is gone). Retrying cannot change
      // that, and burning the attempts would end in a spurious `failed` row and
      // a run degraded for no reason.
      if (WORKSPACE_SKIP.has(result?.status) || String(result?.status).startsWith('workspace_')) {
        const row = ro.markOutboxSkipped(message.id, result.reason ?? `workspace step is ${result.status}`, owner)
        return row === null ? 'lost' : 'skipped'
      }
      const state = retry(message, `workspace step is ${result?.status ?? 'unknown'}`)
      if (state === 'failed') workspaceFailed(message, runId, result?.reason)
      return state === 'failed' ? 'failed' : state === 'lost' ? 'lost' : 'retried'
    } catch (error) {
      if (PERMANENT_CODES.has(error?.code) || WORKSPACE_PERMANENT_CODES.has(error?.code)) {
        const state = skipPermanently(message, error)
        if (state === 'skipped') workspaceFailed(message, runId, error?.message ?? String(error), true)
        return state
      }
      const state = retry(message, error)
      if (state === 'failed') workspaceFailed(message, runId, error?.message ?? String(error))
      return state === 'failed' ? 'failed' : state === 'lost' ? 'lost' : 'retried'
    } finally {
      clearInterval(heartbeat)
    }
  }

  /**
   * A workspace message that will not be tried again. A preparation that used
   * up its attempts does not leave the run stuck with no stage — it degrades
   * to read-only, with the reason on the record. A commit that did the same
   * leaves the accepted changes in a worktree nothing may delete.
   */
  function workspaceFailed(message, runId, detail, permanent = false) {
    try {
      if (message.kind === 'workspace.prepare' && !permanent) {
        runs.degradeWorkspace(runId, 'prepare_failed', detail)
      } else if (message.kind === 'workspace.commit') {
        runs.markCommitFailed?.(runId, detail)
      }
    } catch {
      // The run is already gone, already degraded or already marked; the
      // message row stays as the record.
    }
  }

  /**
   * Which repository a workspace message works on. Messages that name no
   * repository get a lane of their own, so they never wait on each other.
   */
  function laneKey(message) {
    const payload = message.payload ?? {}
    if (typeof payload.repoRoot === 'string' && payload.repoRoot !== '') return payload.repoRoot
    const runId = typeof payload.runId === 'string' ? payload.runId : null
    if (runId === null) return `message:${message.id}`
    const workspace = typeof ro.getRunWorkspace === 'function' ? ro.getRunWorkspace(runId) : null
    return typeof workspace?.repoRoot === 'string' && workspace.repoRoot !== ''
      ? workspace.repoRoot
      : `run:${runId}`
  }

  return {
    owner,
    /** Process at most `limit` due assignment messages. Synchronous, so tests are deterministic. */
    drain({ limit = 10 } = {}) {
      const now = clock()
      const messages = claim(limit, ['assignment.dispatch'], now)
      const summary = { claimed: messages.length, dispatched: 0, skipped: 0, failed: 0, retried: 0, lost: 0 }
      for (const message of messages) {
        const outcome = dispatchOne(message)
        if (summary[outcome] !== undefined) summary[outcome] += 1
      }
      return summary
    },

    /**
     * Process at most `limit` due workspace messages. Messages for one
     * repository run one after another; messages for different repositories
     * run side by side. A call that overlaps another one takes the rows the
     * other has not claimed, and waits its turn behind the lane it shares.
     */
    async drainAsync({ limit = 10 } = {}) {
      const now = clock()
      const messages = claim(limit, WORKSPACE_KINDS, now)
      const summary = { claimed: messages.length, dispatched: 0, skipped: 0, failed: 0, retried: 0, lost: 0 }
      const byLane = new Map()
      for (const message of messages) {
        const key = laneKey(message)
        if (!byLane.has(key)) byLane.set(key, [])
        byLane.get(key).push(message)
      }
      await Promise.all([...byLane].map(async ([key, queued]) => {
        const previous = lanes.get(key) ?? Promise.resolve()
        const lane = previous.then(async () => {
          for (const message of queued) {
            const outcome = await workspaceOne(message)
            if (summary[outcome] !== undefined) summary[outcome] += 1
          }
        })
        // The map holds the settled form, so a lane that failed does not reject
        // the one queued behind it. What is taken out again has to be that same
        // promise: a second `.catch()` is a second promise, and comparing with
        // it would never match — the lane would stay in the map for good.
        const settled = lane.then(() => {}, () => {})
        lanes.set(key, settled)
        activeLanes += 1
        try {
          await lane
        } finally {
          if (lanes.get(key) === settled) lanes.delete(key)
          activeLanes -= 1
          if (activeLanes === 0) quiet.splice(0).forEach((resolve) => resolve())
        }
      }))
      return summary
    },

    /**
     * Resolves when no workspace message is being processed — or after
     * `timeoutMs`, so an unload is never held up for good by a git command
     * that will not return.
     */
    idle({ timeoutMs = 10_000 } = {}) {
      const settled = (async () => {
        while (activeLanes > 0) await new Promise((resolve) => { quiet.push(resolve) })
      })()
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return settled
      return new Promise((resolve) => {
        const deadline = setTimeout(resolve, timeoutMs)
        deadline.unref?.()
        // The timer is cleared when the lanes finish first: nothing is left
        // pending, and the wait ends for the same reason it was started.
        settled.then(() => {
          clearTimeout(deadline)
          resolve()
        })
      })
    },

    /**
     * Release the leases of messages whose holder stopped renewing them. A
     * claim already skips those rows, so this only makes the rows plainly
     * claimable; it runs at boot, where the count says how much work the
     * previous process left behind.
     */
    reclaimExpiredLeases(now = nowIso()) {
      return ro.releaseExpiredOutboxLeases?.(now) ?? 0
    },

    start({ intervalMs = 1500 } = {}) {
      if (timer !== null) return
      timer = setInterval(() => {
        try {
          this.drain({ limit: 10 })
        } catch {
          // A dispatcher failure must never take the host process down; the
          // rows stay pending and the next tick retries them.
        }
        this.drainAsync({ limit: 10 }).catch(() => {
          // Same for the workspace drain: its rows stay pending and the next
          // tick retries them.
        })
      }, intervalMs)
      timer.unref?.()
    },

    stop() {
      if (timer !== null) clearInterval(timer)
      timer = null
    },

    running: () => timer !== null,
  }
}
