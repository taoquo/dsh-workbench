/**
 * Runs and the machinery that delivers them.
 *
 * A run executes the plan; the outbox and the dispatcher decide when a queued
 * stage actually starts. This module owns the commands over both, including
 * the time-based sweep, and it is the only one that starts or stops the
 * dispatcher timer.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { transaction } from '../../persistence/db.js'
import { conflict, notFound, validation } from '../../domain/errors.js'
import { bounded, oneOf, requireId, requireString } from '../validators.js'
import { attemptInterrupt, attemptSteer } from '../steering.js'
import { expandHome } from '../runs.js'
import { inside } from '../paths.js'
import { appendActivity, humanEntry } from '../activity.js'
import { attachmentDir } from '../attachments.js'
import { workspaceScope } from '../workspace-scope.js'
import { resolvePolicy } from '../policy.js'
import { createCommand } from '../command.js'
import { stopAllScripts } from '../scripts.js'

/** How often the wake timer looks for a scheduled backup that is due. */
const BACKUP_CHECK_MS = 60 * 60_000

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createRunCommands(ctx) {
  const {
    db, dbPath, rootPath, workspaceRoot, warn, dispatcherIntervalMs, workspaces, repo, ro,
    attachmentsBase, actorOf, load, runtimeStatus, processLease, assertWritable, processInfo
  } = ctx
  const command = createCommand(ctx)

  /** How long a delivered or skipped outbox row is kept, and how often the tick checks. */
  const OUTBOX_RETENTION_DAYS = 30
  const OUTBOX_PRUNE_EVERY_MS = 60 * 60 * 1000
  let lastOutboxPrune = 0

  /**
   * The facts only a tick may write: an approval past its deadline is expired,
   * and finished outbox rows past the retention window are forgotten. The
   * dispatch command and the wake timer both come through here, so a store
   * nobody presses the button on is kept exactly as one that is. Returns how
   * many approvals expired.
   */
  function runPeriodicMaintenance() {
    // An approval past its deadline is a fact, and the tick is where facts
    // are written: a read never changes the store, so a GET cannot be the
    // thing that expires a request (or hold a write lock to do it).
    let expired = 0
    try {
      expired = ro.expireApprovals()
    } catch (error) {
      warn(`workbench: approval expiry failed: ${error?.message ?? error}`)
    }
    // The outbox's history has a retention window, and the tick is where it
    // is enforced. Once an hour is often enough for a window of days.
    const now = Date.now()
    if (now - lastOutboxPrune >= OUTBOX_PRUNE_EVERY_MS) {
      lastOutboxPrune = now
      try {
        const before = new Date(now - OUTBOX_RETENTION_DAYS * 86_400_000).toISOString()
        const pruned = transaction(db, () => ro.pruneFinishedOutbox(before))
        if (pruned > 0) {
          warn(`workbench: pruned ${pruned} finished outbox message(s) older than ${OUTBOX_RETENTION_DAYS} days`)
        }
      } catch (error) {
        warn(`workbench: outbox prune failed: ${error?.message ?? error}`)
      }
    }
    return expired
  }

  /**
   * The workspace is the permission surface. A task inherits it and may add
   * explicit read-only mounts; nothing here can widen the deployment's tools.
   *
   * With a run, the context also says where that run works. A run that may
   * change files does it in a worktree of its own: that directory is its cwd
   * and its world, and the user's checkout is not on its readable list. A run
   * that asked for one and could not have it is read-only, and the reason
   * travels with the context instead of being guessed later.
   */
  /**
   * The effective policy a task runs under: the workspace policy narrowed by
   * its project's policy. A project may only remove permissions, never add
   * them. The snapshot is also what each stage grant records.
   */
  function executionPolicyFor(item) {
    const workspace = repo.workspaceInfo()
    const base = workspace?.rootPath ?? workspaceRoot ?? rootPath
    const project = item?.projectId === undefined || item?.projectId === null
      ? null
      : repo.getProject(item.projectId)
    return resolvePolicy(workspace?.policy ?? {}, project?.policy ?? {}, {
      base,
      defaultWritable: typeof workspaceRoot === 'string' && workspaceRoot !== '',
    })
  }

  function executionContext(item, run = null) {
    const workspace = repo.workspaceInfo()
    // The stored root is the setting a person changes (set-workspace-root);
    // the configured `workspaceRoot` is only what seeded it.
    const base = workspace?.rootPath ?? workspaceRoot ?? rootPath
    const attachmentDirForItem = attachmentDir(attachmentsBase, item.id)
    // The workbench's own directories — the store file, the artifact store,
    // the worktrees and the backups — are never something a stage reads. A
    // root that sits inside one is dropped from the list; a wider root that
    // merely contains one stays, and the brief names the store as off limits.
    const storeDirs = [...new Set([resolve(dirname(dbPath)), resolve(join(rootPath, 'workbench'))])]
    const inStore = (entry) => {
      if (typeof entry !== 'string' || entry.trim() === '') return false
      const absolute = resolve(expandHome(entry))
      return storeDirs.some((dir) => inside(dir, absolute))
    }
    const mounts = (Array.isArray(item?.mounts) ? item.mounts : [])
      .map((mount) => (typeof mount === 'string' ? mount : mount?.path))
      .filter((entry) => typeof entry === 'string' && entry.trim() !== '')
      .filter((entry) => !inStore(entry))
    // The workspace policy narrowed by the task's project. A workspace nobody
    // has written a write policy for is writable where it stands (until a
    // project narrows it); a caller with no workspace of its own keeps the
    // deny-by-default it always had.
    const effective = executionPolicyFor(item)
    const policyReadRoots = effective.readRoots.filter((entry) => !inStore(entry))
    const policyWriteRoots = effective.writeRoots
    const readRoots = [...new Set([
      base,
      ...policyReadRoots,
      ...mounts,
      // Only a task that has attachments gets the directory: an empty path in
      // the brief is noise, and a missing one is a hint to go looking.
      ...(existsSync(attachmentDirForItem) ? [attachmentDirForItem] : []),
    ])]
    const shared = {
      // The policy level travels unchanged: the stage resolver distinguishes
      // read-only retrieval (`web-read`) from remote actions (`web-full`).
      network: effective.network,
      tools: effective.tools,
      maxAutonomy: effective.maxAutonomy,
      offLimits: storeDirs,
    }
    if (run === null) {
      return { cwd: base, readRoots, ...shared, writeRoots: policyWriteRoots, isolation: { kind: 'none' } }
    }
    // What isolates a stage is the run's own record, and nothing else. A run
    // that says `worktree` or `snapshot` has one — they are created together,
    // and no stage of such a run starts before its preparation has finished.
    const snapshot = run.isolation?.kind === 'snapshot'
    if (run.isolation?.kind !== 'worktree' && !snapshot) {
      const isolation = run?.isolation?.kind === 'none' && Array.isArray(run.isolation.degraded)
        ? run.isolation
        : { kind: 'none', degraded: ['edit', 'execute'], reason: 'unavailable' }
      return { cwd: base, readRoots, ...shared, writeRoots: policyWriteRoots, isolation }
    }
    const runWorkspace = ro.getRunWorkspace(run.id)
    if (runWorkspace === null) {
      // The run and its workspace are created together, so this cannot happen
      // unless the store was tampered with. A stage must never quietly run
      // without the isolation its run promised.
      conflict('this run is isolated in a worktree that no longer exists', { runId: run.id })
    }
    // The user's checkout is off the list on purpose: a run must not see — or
    // be confused by — changes that are not its own. Policy roots and mounts
    // that point outside the repository stay.
    const repoRoot = resolve(runWorkspace.repoRoot)
    const outside = (entry) => typeof entry === 'string' && entry !== ''
      && !inside(repoRoot, resolve(expandHome(entry)))
    return {
      cwd: runWorkspace.path,
      readRoots: [...new Set([
        runWorkspace.path,
        ...policyReadRoots.filter(outside),
        ...mounts.filter(outside),
        ...(existsSync(attachmentDirForItem) ? [attachmentDirForItem] : []),
      ])],
      ...shared,
      // A snapshot is read and nothing else: no path in it is writable.
      writeRoots: snapshot
        ? []
        : [...new Set([runWorkspace.path, ...policyWriteRoots.filter(outside).filter((entry) => !inStore(entry))])],
      isolation: snapshot
        ? { kind: 'snapshot', path: runWorkspace.path, baseCommit: runWorkspace.baseCommit }
        : {
            kind: 'worktree',
            path: runWorkspace.path,
            branch: runWorkspace.branch,
            baseCommit: runWorkspace.baseCommit,
          },
    }
  }

  /**
   * A brief that names an existing path outside the workspace stops before a
   * run starts. The answer is an explicit read-only mount, not an absolute
   * path that happens to work on this machine.
   */
  function workspaceScopeFor(item) {
    return workspaceScope(item, executionContext(item))
  }

  /**
   * An instruction that asks for the running turn to be aborted first. The
   * attempt waits for the abort to settle, so it runs before the command row
   * exists; whatever the outcome, the instruction ends up recorded exactly
   * once — delivered as the next turn, or queued for the next stage with the
   * reason it was not delivered.
   */
  async function sendInterrupt(workItemId, text, mode, actor) {
    // The instruction is on the ledger before the host is called: an interrupt
    // waits for the running turn to settle, and nothing that happens during
    // that wait — a crash included — may lose what the person said.
    const target = transaction(db, () => {
      const item = load(workItemId)
      if (!['queued', 'in_progress', 'awaiting_input', 'awaiting_review'].includes(item.status)) {
        conflict('a command can only be added to a task that can still run', { status: item.status })
      }
      const activeRun = ro.listRunsForItem(workItemId, 10)
        .find((run) => run.status === 'running' || run.status === 'waiting_approval') ?? null
      const live = activeRun === null
        ? null
        : ro.listAssignmentsForRun(activeRun.id)
          .find((assignment) => assignment.status === 'starting' || assignment.status === 'running') ?? null
      const command = ro.createCommand({
        workItemId,
        runId: activeRun?.id ?? null,
        mode,
        body: text,
        createdBy: actorOf(actor),
        interrupt: true,
      })
      return { activeRun, live, command }
    })
    // The host call is outside every transaction: it can take seconds, and a
    // write lock is not held while it does.
    // An adapter that cannot be reached is a reason to wait, not to throw: the
    // instruction is already on the ledger, and the next stage's brief carries it.
    const status = runtimeStatus()
    const outcome = target.live === null
      ? { delivered: false, reason: 'interrupt.no_live_assignment' }
      : !status.available
        ? { delivered: false, reason: 'interrupt.runtime_unavailable' }
        : await attemptInterrupt(status.adapter, target.live.id, text)
    const delivered = outcome.delivered === true
    return transaction(db, () => {
      const { command, activeRun, live } = target
      if (delivered) {
        ro.consumeCommand(command.id)
        if (activeRun !== null && live !== null) {
          appendActivity(db, {
            runId: activeRun.id,
            workItemId,
            assignmentId: live.id,
            stageId: live.stageId ?? null,
            entries: [humanEntry(command.id, 'interrupt', text)],
          })
        }
      } else {
        // Refused or unsupported: the instruction is still an instruction, and
        // the next stage's brief carries it. The reason says why it waited.
        ro.setCommandDelivery(command.id, 'pending', outcome.reason)
      }
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: workItemId,
        type: delivered ? 'work_item.command_steered' : 'work_item.command_queued',
        payload: {
          commandId: command.id,
          mode,
          interrupt: true,
          runId: activeRun?.id ?? null,
          assignmentId: live?.id ?? null,
          body: text,
          delivery: {
            state: delivered ? 'delivered' : 'pending',
            reason: outcome.reason,
            path: outcome.mode ?? null,
          },
        },
        actor: actorOf(actor),
      })
      return {
        ...ro.getCommand(command.id),
        steered: delivered,
        steerReason: outcome.reason,
        interrupt: true,
        interruptMode: outcome.mode ?? null,
      }
    })
  }

  /** Whether the outbox dispatcher and the wakeup sweep are running. Reads only. */
  function dispatcherStatus() {
    return {
      running: ctx.dispatcher.running(),
      wakeSweep: ctx.wakeTimer !== null,
      owner: processInfo().mode,
    }
  }

  // What the other modules and the composition root reach through `ctx`.
  ctx.executionContext = executionContext
  ctx.executionPolicyFor = executionPolicyFor
  ctx.workspaceScopeFor = workspaceScopeFor

  return {
    startRun({ workItemId, workflowId } = {}, actor) {
      assertWritable()
      return ctx.runs.startRun({ workItemId: requireId(workItemId, 'workItemId'), workflowId }, actorOf(actor))
    },

    cancelRun({ runId } = {}, actor) {
      assertWritable()
      return ctx.runs.cancelRun({ runId: requireId(runId, 'runId') }, actorOf(actor))
    },

    pauseRun({ runId } = {}, actor) {
      assertWritable()
      return ctx.runs.pauseRun({ runId: requireId(runId, 'runId') }, actorOf(actor))
    },

    resumeRun({ runId } = {}, actor) {
      assertWritable()
      return ctx.runs.resumeRun({ runId: requireId(runId, 'runId') }, actorOf(actor))
    },

    retryRun({ runId } = {}, actor) {
      assertWritable()
      return ctx.runs.retryRun({ runId: requireId(runId, 'runId') }, actorOf(actor))
    },

    /**
     * Remove a finished run's worktree now. The branch stays. A worktree that
     * holds accepted work nobody committed is refused; `force: true` is a
     * person giving that work up. Uncommitted changes nobody accepted are put
     * on the run's branch first.
     */
    cleanupWorkspace: command({ tx: true }, ({ runId, force = false } = {}, actor, { event }) => {
      const id = requireId(runId, 'runId')
      const run = ro.getRun(id)
      if (run === null) notFound('workflow run', id)
      if (['running', 'waiting_approval', 'paused'].includes(run.status)) {
        conflict('a live run keeps its workspace', { runId: id, status: run.status })
      }
      const forced = force === true
      const hold = ctx.runs.workspaceHoldFor(id)
      if (hold !== null && !forced) {
        conflict(hold.reason, { runId: id, status: hold.status })
      }

      const requested = event('run.workspace_cleanup_requested', {
        runId: id,
        path: ro.getRunWorkspace(id)?.path ?? null,
        reason: forced ? 'manual_force' : 'manual',
      }, {
        aggregateId: run.workItemId,
      })
      // A forced removal is a new request: the ordinary one for this run
      // may already have been closed as "nothing to do".
      const outboxId = forced
        ? repo.enqueueOutbox({
          eventId: requested.id,
          kind: 'workspace.cleanup',
          payload: { runId: id, workItemId: run.workItemId, force: true },
          idempotencyKey: `workspace.cleanup:${id}:force:${requested.id}`,
        })
        : ctx.runs.queueWorkspace('workspace.cleanup', id, run.workItemId, requested.id)
      return { queued: true, outboxId, forced, workspace: ro.getRunWorkspace(id) }
    }),

    /** Queue the commit of a workspace whose commit failed again. */
    retryWorkspaceCommit({ runId } = {}, actor) {
      assertWritable()
      const id = requireId(runId, 'runId')
      return ctx.runs.retryWorkspaceCommit({ runId: id }, actorOf(actor))
    },

    /**
     * Bring an accepted run's branch into the branch checked out in the main
     * working tree. Accepting is not merging: this is the separate step, taken
     * by a person, and only when nothing can be lost — a clean tree, a branch
     * checked out, and a fast-forward or a merge git can make without a
     * conflict. Anything else is answered with the command to run by hand.
     * Nothing is pushed, here or anywhere else.
     */
    mergeRun: command({ tx: false, human: 'merging a run into the current branch' }, async (input = {}, actor, { event }) => {
      const id = requireId(input.runId, 'runId')
      const run = ro.getRun(id)
      if (run === null) notFound('workflow run', id)
      const workspace = ro.getRunWorkspace(id)
      // `removed` is a worktree that was cleaned up after its commit; the
      // branch it left behind is still there to merge.
      if (workspace === null || !['committed', 'removed'].includes(workspace.status)) {
        conflict('this run\'s changes are not on its branch yet', { runId: id, status: workspace?.status ?? null })
      }
      // Only an accepted change set is merged: a run sent back for changes is not.
      const diff = ro.getRunArtifact(id, 'diff.json')
      if (diff === null || diff.reviewStatus !== 'accepted') {
        conflict('only an accepted change set can be merged', { runId: id, reviewStatus: diff?.reviewStatus ?? null })
      }
      if (workspaces === null || typeof workspaces.merge !== 'function') {
        conflict('this installation cannot merge a branch: it has no workspace manager', { runId: id })
      }
      const item = load(run.workItemId)
      const result = await workspaces.merge({ repoRoot: workspace.repoRoot, runId: id, title: item.title })
      if (result.merged) {
        event('run.merged', {
          runId: id, branch: result.branch, into: result.into, strategy: result.strategy, sha: result.sha,
        }, { aggregateId: run.workItemId })
      }
      return result
    }),

    /** Where one run worked, and what became of its worktree. Null when it never needed one. */
    runWorkspace({ runId } = {}) {
      const id = requireId(runId, 'runId')
      if (ro.getRun(id) === null) notFound('workflow run', id)
      return ro.getRunWorkspace(id)
    },

    /** Reconcile the workspace rows with the disk. Called at boot. */
    sweepWorkspaces() {
      assertWritable()
      return ctx.runs.sweepWorkspaces()
    },

    /**
     * Add an instruction to a live task without canceling it. `steer` asks the
     * running adapter to deliver it now; when that is not possible the command
     * is queued to the next stage, so nothing is silently dropped.
     *
     * `interrupt: true` asks for the turn that is running to be aborted first
     * and for the instruction to be delivered as the next turn of the same
     * session. That attempt waits for the abort to settle, so it happens before
     * the command row exists: a refused interrupt then becomes an ordinary
     * queued instruction, with the reason recorded on it.
     */
    sendCommand({ workItemId, body, mode = 'queue', interrupt = false } = {}, actor) {
      assertWritable()
      const id = requireId(workItemId, 'workItemId')
      const text = requireString(body, 'body', { max: 4000 })
      const resolvedMode = oneOf(mode, ['queue', 'steer'], 'mode', 'queue')
      if (interrupt === true) return sendInterrupt(id, text, resolvedMode, actor)
      // Ledger first: the command exists, pending, before the host is asked
      // to deliver it. The host call itself is outside the transaction.
      const target = transaction(db, () => {
        const item = load(id)
        if (!['queued', 'in_progress', 'awaiting_input', 'awaiting_review'].includes(item.status)) {
          conflict('a command can only be added to a task that can still run', { status: item.status })
        }
        const activeRun = ro.listRunsForItem(id, 10)
          .find((run) => run.status === 'running' || run.status === 'waiting_approval') ?? null
        const live = activeRun === null
          ? null
          : ro.listAssignmentsForRun(activeRun.id)
            .find((assignment) => assignment.status === 'starting' || assignment.status === 'running') ?? null
        const command = ro.createCommand({
          workItemId: id,
          runId: activeRun?.id ?? null,
          mode: resolvedMode,
          body: text,
          createdBy: actorOf(actor),
        })
        return { activeRun, live, command }
      })
      const status = runtimeStatus()
      const outcome = resolvedMode === 'steer'
        ? (target.live === null
            ? { delivered: false, reason: 'steer.no_live_assignment' }
            : !status.available
              ? { delivered: false, reason: 'steer.runtime_unavailable' }
              : attemptSteer(status.adapter, target.live.id, text))
        : { delivered: false, reason: 'steer.mode_queue' }
      const steered = outcome.delivered === true
      return transaction(db, () => {
        const { command, activeRun, live } = target
        if (steered) {
          ro.consumeCommand(command.id)
          // Delivered mid-turn: the stream records the instruction where it
          // happened, so a reader sees it between the tool calls it answers.
          if (activeRun !== null && live !== null) {
            appendActivity(db, {
              runId: activeRun.id,
              workItemId: id,
              assignmentId: live.id,
              stageId: live.stageId ?? null,
              entries: [humanEntry(command.id, 'steer', text)],
            })
          }
        } else if (outcome.reason !== 'steer.mode_queue') {
          // Still queued for the next stage; the error records why the live
          // delivery did not happen, so "queued" is not mistaken for "seen".
          ro.setCommandDelivery(command.id, 'pending', outcome.reason)
        }
        repo.appendEvent({
          aggregateType: 'work_item',
          aggregateId: id,
          type: steered ? 'work_item.command_steered' : 'work_item.command_queued',
          payload: {
            commandId: command.id,
            mode: resolvedMode,
            runId: activeRun?.id ?? null,
            assignmentId: live?.id ?? null,
            body: text,
            delivery: {
              state: steered ? 'delivered' : 'pending',
              reason: outcome.reason,
            },
          },
          actor: actorOf(actor),
        })
        return { ...ro.getCommand(command.id), steered, steerReason: outcome.reason }
      })
    },

    dispatch: command({ tx: false, operator: 'dispatching queued work' }, ({ limit } = {}) => {
      const expired = runPeriodicMaintenance()
      // Sweep first: a review that crossed the threshold should be recorded
      // even when there is no outbox message to deliver.
      let wakes = { fired: [] }
      try {
        wakes = ctx.sweepWakes()
      } catch (error) {
        warn(`workbench: wakeup sweep failed: ${error?.message ?? error}`)
      }
      let triggers = { fired: [] }
      try {
        triggers = ctx.tickTriggers()
      } catch (error) {
        warn(`workbench: trigger tick failed: ${error?.message ?? error}`)
      }
      const summary = ctx.dispatcher.drain({ limit: bounded(limit, { fallback: 10, max: 100, cap: true }) })
      return { ...summary, wakes: wakes.fired, triggers: triggers.fired, expired }
    }),

    /** The asynchronous half of the outbox: worktree preparation, commits, cleanup. */
    dispatchAsync: command({ tx: false, operator: 'dispatching queued work' }, ({ limit } = {}) => {
      return ctx.dispatcher.drainAsync({ limit: bounded(limit, { fallback: 10, max: 100, cap: true }) })
    }),

    /**
     * Take over assignments the previous process lost. `staleMs` is required:
     * "everything that looks lost" with no threshold is how a live assignment
     * in another process gets recovered out from under it.
     */
    recover: command({ tx: false, operator: 'recovering lost work' }, (options = {}) => {
      if (options.staleMs === undefined || options.staleMs === null || options.staleMs === '') {
        validation('recover needs staleMs: how old an assignment must be before it counts as lost', { field: 'staleMs' })
      }
      const staleMs = bounded(options.staleMs, { field: 'staleMs', min: 0, integer: false })
      return ctx.runs.recover({ staleMs })
    }),

    /**
     * Put a dead outbox message back in the queue. Only `failed` rows qualify:
     * a `skipped` row was permanently superseded (the task is no longer queued),
     * and replaying it would only produce another misleading failure.
     *
     * This command opens its own transaction where it needs one: the commit
     * retry below talks to the host, and that must not happen under a lock.
     */
    retryOutbox: command({ tx: false, operator: 'retrying an outbox message' }, ({ id } = {}, actor, { event }) => {
      const messageId = requireId(id, 'id')
      const known = ro.getOutbox(messageId)
      // A failed commit row is no longer the request: its workspace is in
      // `commit_failed`, and only a fresh request can commit it.
      if (known !== null && known.status === 'failed' && known.kind === 'workspace.commit'
        && typeof known.payload?.runId === 'string'
        && ro.getRunWorkspace(known.payload.runId)?.status === 'commit_failed') {
        return ctx.runs.retryWorkspaceCommit({ runId: known.payload.runId }, actorOf(actor))
      }
      return transaction(db, () => {
        const message = ro.getOutbox(messageId)
        if (message === null) notFound('outbox message', messageId)
        if (message.status !== 'failed') {
          conflict('only a failed message can be retried', { status: message.status, outboxId: messageId })
        }
        const retried = ro.manualRetryOutbox(messageId)
        event('outbox.retried', {
          kind: message.kind,
          workItemId: message.payload?.workItemId ?? null,
          previousAttempts: message.attempts,
          lastError: message.lastError,
        }, { aggregateType: 'outbox', aggregateId: messageId })
        return retried
      })
    }),

    /** Free the outbox rows whose previous holder let its lease run out. Returns how many. */
    reclaimOutboxLeases() {
      assertWritable()
      return ctx.dispatcher.reclaimExpiredLeases()
    },

    /**
     * Unload. Stops the timers, tells the host to stop every assignment it
     * still holds, waits for a workspace step that is running, and releases
     * the workspace manager. The ledger is left as it is on purpose: an
     * assignment the runtime no longer holds is exactly what boot recovery
     * replaces with a fresh attempt from its last checkpoint.
     */
    async shutdown() {
      ctx.dispatcher.stop()
      if (ctx.wakeTimer !== null) clearInterval(ctx.wakeTimer)
      ctx.wakeTimer = null
      // An adapter that is unavailable holds nothing this process started, and
      // cannot be asked to stop anything: shutdown goes on without it.
      const status = runtimeStatus()
      const adapter = status.available ? status.adapter : null
      const held = adapter === null ? [] : [...adapter.pending()]
      let canceled = 0
      for (const assignmentId of held) {
        try {
          if (adapter.cancel?.(assignmentId) !== false) canceled += 1
        } catch (error) {
          warn(`workbench: stopping assignment ${assignmentId} failed: ${error?.message ?? error}`)
        }
      }
      // A setup or cleanup script leads its own process group, so it would
      // otherwise outlive the workbench that started it — and go on changing
      // a worktree after the lease below has let another process take over.
      // Twice: once for what is running now, once for what a dispatch that
      // was already in flight started while it was being waited for.
      stopAllScripts()
      await ctx.dispatcher.idle()
      stopAllScripts()
      try {
        await workspaces?.dispose?.()
      } catch (error) {
        warn(`workbench: releasing the workspace manager failed: ${error?.message ?? error}`)
      }
      // The lease goes last: everything above is this process's own work, and
      // a process that still holds the lease while it stops is a process
      // another one waits for. From here on another host may take the store.
      processLease?.stop()
      processLease?.release()
      return { canceled, released: workspaces !== null }
    },

    dispatcherStatus,

    /** Whether this process owns the store's background work, and who does when it does not. */
    processInfo,

    /**
     * Keep the answer to "who owns this store" current: the holder renews, a
     * process that stands by looks again, and the callbacks fire when that
     * changes. `onHeld` is where a process that was standing by does what a
     * booting owner does — recover, sweep, start dispatching.
     */
    startOwnership({ onHeld = null, onLost = null } = {}) {
      processLease?.start({ onHeld, onLost })
      return processInfo()
    },

    stopOwnership() {
      processLease?.stop()
    },

    startDispatcher({ intervalMs = dispatcherIntervalMs } = {}) {
      // A dispatcher is the right to move work on its own, so it belongs to
      // the process that owns the store and to no other.
      assertWritable()
      ctx.dispatcher.start({ intervalMs })
      if (ctx.wakeTimer === null) {
        // Overdue review is a 48-hour fact, so checking once a minute is
        // already finer than it needs to be.
        //
        // The scheduled backup is looked for from the same timer, once an
        // hour, and not for the first hour: a store that is opened and closed
        // again and again has had its chance at boot.
        let nextBackupCheckAt = Date.now() + BACKUP_CHECK_MS
        ctx.wakeTimer = setInterval(() => {
          // A deadline that passes while nobody presses the button is still a
          // fact, so the timer writes the same ones the command does.
          try {
            runPeriodicMaintenance()
          } catch (error) {
            warn(`workbench: periodic maintenance failed: ${error?.message ?? error}`)
          }
          try {
            ctx.sweepWakes()
          } catch (error) {
            warn(`workbench: wakeup sweep failed: ${error?.message ?? error}`)
          }
          try {
            ctx.tickTriggers()
          } catch (error) {
            warn(`workbench: trigger tick failed: ${error?.message ?? error}`)
          }
          if (Date.now() >= nextBackupCheckAt) {
            nextBackupCheckAt = Date.now() + BACKUP_CHECK_MS
            try {
              ctx.autoBackup?.()
            } catch (error) {
              warn(`workbench: scheduled backup check failed: ${error?.message ?? error}`)
            }
          }
        }, Math.max(60_000, intervalMs * 10))
        ctx.wakeTimer.unref?.()
      }
      return dispatcherStatus()
    },

    stopDispatcher() {
      ctx.dispatcher.stop()
      if (ctx.wakeTimer !== null) clearInterval(ctx.wakeTimer)
      ctx.wakeTimer = null
    }
  }
}
