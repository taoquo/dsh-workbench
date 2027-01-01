import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { nowIso } from '../src/domain/ids.js'
import { createDispatcher, BACKOFF_MS, MAX_ATTEMPTS } from '../src/application/dispatcher.js'
import { withWorkbench, readyItem, inertRuntime } from './fixtures.js'
import { registryOf } from './helpers.js'

/**
 * Minimal in-memory outbox with the same contract the dispatcher relies on:
 * `claimOutbox(now, limit, kinds)` returns at most `limit` pending rows of the
 * requested kinds whose next attempt is due, oldest first.
 *
 * The first version of this fake ignored all three filters, so two of its
 * assertions described paths production cannot reach: a row of a kind no lane
 * handles is never claimed at all, and a row whose next attempt is in the
 * future is not claimed either.
 */
function fakeStore(messages) {
  const rows = new Map(messages.map((message, index) => [message.id, {
    attempts: 0,
    status: 'pending',
    payload: {},
    nextAttemptAt: null,
    createdAt: `2026-01-01T00:00:0${index}.000Z`,
    ...message,
  }]))
  const log = { claims: [], dispatched: [], skipped: [], retried: [] }
  return {
    log,
    rows,
    claimOutbox(now, limit = 10, kinds = null) {
      // Positional today; an options object is accepted so a lease-based claim
      // does not silently turn every row into a claim.
      const options = typeof now === 'object' && now !== null ? now : { now, limit, kinds }
      const wanted = Array.isArray(options.kinds) && options.kinds.length > 0
        ? new Set(options.kinds)
        : null
      const due = typeof options.now === 'string' ? options.now : null
      const max = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 10
      const claimed = [...rows.values()]
        .filter((row) => row.status === 'pending')
        .filter((row) => wanted === null || wanted.has(row.kind))
        .filter((row) => due === null || row.nextAttemptAt === null || row.nextAttemptAt <= due)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
        .slice(0, max)
      log.claims.push({
        now: due,
        limit: max,
        kinds: options.kinds ?? null,
        ids: claimed.map((row) => row.id),
      })
      return claimed
    },
    getAssignment: (id) => (id === 'missing' ? null : { id }),
    markOutboxDispatched(id) {
      rows.get(id).status = 'dispatched'
      log.dispatched.push(id)
    },
    markOutboxSkipped(id, reason = null) {
      rows.get(id).status = 'skipped'
      rows.get(id).lastError = reason
      log.skipped.push(id)
    },
    retryOutbox(id, { status, nextAttemptAt, error }) {
      const row = rows.get(id)
      row.attempts += 1
      row.status = status
      row.nextAttemptAt = nextAttemptAt ?? null
      log.retried.push({ id, status, nextAttemptAt, error, attempts: row.attempts })
    },
  }
}

/**
 * A store that takes leases, like the real one: a claim marks the rows it
 * takes, a row with a live lease is invisible to every other owner, and a
 * finisher only finishes a row its caller still holds.
 */
function leaseStore(messages) {
  const rows = new Map(messages.map((message, index) => [message.id, {
    attempts: 0,
    status: 'pending',
    payload: {},
    nextAttemptAt: null,
    leaseUntil: null,
    claimedBy: null,
    createdAt: `2026-01-01T00:00:0${index}.000Z`,
    ...message,
  }]))
  const held = (row, owner) => owner === null || row.claimedBy === owner
  return {
    rows,
    getAssignment: (id) => ({ id }),
    claimOutbox(now, limit = 10, kinds = null, { owner = null, leaseMs = 0 } = {}) {
      const wanted = Array.isArray(kinds) && kinds.length > 0 ? new Set(kinds) : null
      return [...rows.values()]
        .filter((row) => row.status === 'pending' && (wanted === null || wanted.has(row.kind)))
        .filter((row) => row.nextAttemptAt === null || row.nextAttemptAt <= now)
        .filter((row) => !owner || row.leaseUntil === null || row.leaseUntil <= now)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
        .slice(0, limit)
        .map((row) => {
          if (!owner) return row
          row.claimedBy = owner
          row.leaseUntil = new Date(Date.parse(now) + leaseMs).toISOString()
          return row
        })
    },
    renewOutboxLease(id, owner, leaseMs) {
      const row = rows.get(id)
      if (!held(row, owner) || row.status !== 'pending') return false
      row.leaseUntil = new Date(Date.parse(nowIso()) + leaseMs).toISOString()
      return true
    },
    releaseExpiredOutboxLeases(now) {
      let released = 0
      for (const row of rows.values()) {
        if (row.status === 'pending' && row.leaseUntil !== null && row.leaseUntil <= now) {
          row.claimedBy = null
          row.leaseUntil = null
          released += 1
        }
      }
      return released
    },
    markOutboxDispatched(id, owner = null) {
      const row = rows.get(id)
      if (!held(row, owner)) return null
      row.status = 'dispatched'
      row.claimedBy = null
      row.leaseUntil = null
      return row
    },
    markOutboxSkipped(id, reason = null, owner = null) {
      const row = rows.get(id)
      if (!held(row, owner)) return null
      row.status = 'skipped'
      row.lastError = reason
      row.claimedBy = null
      row.leaseUntil = null
      return row
    },
    retryOutbox(id, { status, nextAttemptAt, error }, owner = null) {
      const row = rows.get(id)
      if (!held(row, owner)) return null
      row.attempts += 1
      row.status = status
      row.nextAttemptAt = nextAttemptAt ?? null
      row.lastError = error
      row.claimedBy = null
      row.leaseUntil = null
      return row
    },
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

/** Poll until `check` holds, so a test waits for an outcome and not for a length of time. */
async function until(check, ms = 3000) {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await tick()
  return check()
}

test('two drains that overlap take different rows, and one repository runs in order', async () => {
  const ro = leaseStore([
    { id: 'out_a1', kind: 'workspace.prepare', payload: { runId: 'run_a1', repoRoot: '/repo/a' } },
    { id: 'out_a2', kind: 'workspace.prepare', payload: { runId: 'run_a2', repoRoot: '/repo/a' } },
    { id: 'out_b1', kind: 'workspace.prepare', payload: { runId: 'run_b1', repoRoot: '/repo/b' } },
  ])
  const started = []
  const gates = new Map()
  const active = new Set()
  let mostAtOnce = 0
  const dispatcher = createDispatcher({
    ro,
    runs: {
      prepareWorkspace(runId) {
        started.push(runId)
        active.add(runId)
        mostAtOnce = Math.max(mostAtOnce, active.size)
        return new Promise((resolve) => {
          gates.set(runId, () => { active.delete(runId); resolve({ status: 'ready' }) })
        })
      },
    },
  })

  // One call takes the oldest two rows (both repositories); the call that
  // overlaps it takes the third. No row is prepared twice.
  const first = dispatcher.drainAsync({ limit: 2 })
  const second = dispatcher.drainAsync({ limit: 2 })
  assert.equal(await until(() => gates.size >= 2), true, 'two repositories have started')
  assert.deepEqual([...started].sort(), ['run_a1', 'run_b1'], 'different repositories run side by side')
  assert.equal(mostAtOnce, 2)
  for (const gate of [...gates.values()]) gate()
  gates.clear()
  assert.equal(await until(() => gates.has('run_a2')), true, 'the second message of a repository has started')
  assert.deepEqual([...started].sort(), ['run_a1', 'run_a2', 'run_b1'], 'the same repository waits its turn')
  assert.equal(mostAtOnce, 2, 'and never two of one repository at once')
  for (const gate of [...gates.values()]) gate()

  const [one, two] = await Promise.all([first, second])
  assert.equal(one.claimed + two.claimed, 3)
  assert.equal(one.dispatched + two.dispatched, 3)
  assert.deepEqual([...ro.rows.values()].map((row) => row.status), ['dispatched', 'dispatched', 'dispatched'])
})

test('a worker whose lease ran out does not finish the row another one took', () => {
  const ro = leaseStore([{ id: 'out_1', kind: 'assignment.dispatch', payload: { assignmentId: 'asg_1' } }])
  const slow = createDispatcher({
    ro,
    runs: { startAssignment: () => ({ status: 'started' }) },
  })
  // The first worker claims the row and stalls; its lease runs out.
  const claimed = ro.claimOutbox('2026-01-01T00:00:00.000Z', 1, ['assignment.dispatch'], { owner: 'gone', leaseMs: 1 })
  assert.equal(claimed.length, 1)
  const later = '2026-01-01T00:01:00.000Z'
  assert.equal(ro.releaseExpiredOutboxLeases(later), 1)
  const took = slow.drain()
  assert.equal(took.dispatched, 1)
  assert.equal(ro.markOutboxDispatched('out_1', 'gone'), null, 'the old holder cannot overwrite the new one')
  assert.equal(ro.rows.get('out_1').status, 'dispatched')
  // Nothing is left for the second drain to claim.
  assert.equal(slow.drain().claimed, 0)
})

test('a dispatch that keeps failing backs off then gives up', () => {
  const ro = fakeStore([{ id: 'out_1', kind: 'assignment.dispatch', payload: { assignmentId: 'asg_1' } }])
  let clock = Date.parse('2026-01-01T00:00:00.000Z')
  const dispatcher = createDispatcher({
    ro,
    runs: { startAssignment: () => ({ status: 'starting' }) },
    clock: () => clock,
  })

  const T0 = clock
  const statuses = []
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    // The real loop: each attempt stamps the next one from the injected clock,
    // and the claim only finds the row again once that clock has reached the
    // stamp — so the wait between two attempts is the backoff itself.
    assert.equal(dispatcher.drain().claimed, 1, `attempt ${attempt + 1} is due`)
    statuses.push(ro.rows.get('out_1').status)
    assert.equal(dispatcher.drain().claimed, 0, 'and the next one is not due before its backoff has elapsed')
    clock += BACKOFF_MS[attempt]
  }
  assert.deepEqual(statuses.slice(0, -1), Array(MAX_ATTEMPTS - 1).fill('pending'))
  assert.equal(statuses.at(-1), 'failed')
  // The stamps are the delays laid end to end, one per attempt.
  const waited = BACKOFF_MS.map((_, index) => BACKOFF_MS.slice(0, index).reduce((total, step) => total + step, 0))
  assert.deepEqual(
    ro.log.retried.map((entry) => entry.nextAttemptAt),
    BACKOFF_MS.map((delay, index) => new Date(T0 + waited[index] + delay).toISOString())
      .concat([null]),
  )
  assert.equal(ro.log.dispatched.length, 0)
  assert.match(ro.log.retried.at(-1).error, /starting/)
  // The synchronous lane only ever asks for assignment dispatches.
  assert.deepEqual(ro.log.claims[0].kinds, ['assignment.dispatch'])
})

test('a message whose next attempt is in the future is not claimed', () => {
  const ro = fakeStore([
    {
      id: 'out_due',
      kind: 'assignment.dispatch',
      payload: { assignmentId: 'asg_1' },
      nextAttemptAt: '2000-01-01T00:00:00.000Z',
    },
    {
      id: 'out_later',
      kind: 'assignment.dispatch',
      payload: { assignmentId: 'asg_1' },
      nextAttemptAt: '2999-01-01T00:00:00.000Z',
    },
  ])
  const dispatcher = createDispatcher({
    ro,
    runs: { startAssignment: () => ({ status: 'started' }) },
  })

  const summary = dispatcher.drain()
  assert.deepEqual(summary, { claimed: 1, dispatched: 1, skipped: 0, failed: 0, retried: 0, lost: 0 })
  assert.deepEqual(ro.log.dispatched, ['out_due'])
  assert.equal(ro.rows.get('out_later').status, 'pending', 'a row that is not due stays queued')
  assert.equal(ro.rows.get('out_later').attempts, 0)

  // …and the limit is a limit: three due rows, a lane that takes two.
  const many = fakeStore(Array.from({ length: 3 }, (_, index) => ({
    id: `out_${index}`,
    kind: 'assignment.dispatch',
    payload: { assignmentId: `asg_${index}` },
  })))
  const limited = createDispatcher({ ro: many, runs: { startAssignment: () => ({ status: 'started' }) } })
  assert.equal(limited.drain({ limit: 2 }).claimed, 2)
  assert.equal(many.rows.get('out_2').status, 'pending')
})

test('an exception is a retry, not a lost message', () => {
  const ro = fakeStore([{ id: 'out_1', kind: 'assignment.dispatch', payload: { assignmentId: 'asg_1' } }])
  const dispatcher = createDispatcher({
    ro,
    runs: { startAssignment: () => { throw new Error('runtime exploded') } },
  })
  const summary = dispatcher.drain()
  assert.equal(summary.retried, 1)
  assert.equal(ro.rows.get('out_1').status, 'pending')
  assert.match(ro.log.retried[0].error, /runtime exploded/)
})

test('each lane claims only the kinds it handles, and a dangling assignment is skipped', async () => {
  const ro = fakeStore([
    { id: 'out_kind', kind: 'something.else', payload: {} },
    { id: 'out_dangling', kind: 'assignment.dispatch', payload: { assignmentId: 'missing' } },
    { id: 'out_prepare', kind: 'workspace.prepare', payload: { runId: 'run_1' } },
  ])
  const dispatcher = createDispatcher({
    ro,
    runs: {
      startAssignment: () => { throw new Error('must not be called') },
      // No workspace handlers: the async lane has nothing to run a prepare with.
    },
  })

  const summary = dispatcher.drain()
  assert.deepEqual(summary, { claimed: 1, dispatched: 0, skipped: 1, failed: 0, retried: 0, lost: 0 })
  assert.deepEqual(ro.log.skipped, ['out_dangling'])
  assert.equal(ro.rows.get('out_kind').status, 'pending', 'no lane claims a kind it does not handle')
  // The settings page prints the reason; a skip that records none reads as a
  // blank there.
  assert.match(ro.rows.get('out_dangling').lastError, /no longer exists/)

  const workspace = await dispatcher.drainAsync()
  assert.deepEqual(workspace, { claimed: 1, dispatched: 0, skipped: 1, failed: 0, retried: 0, lost: 0 })
  assert.equal(ro.rows.get('out_prepare').status, 'skipped')
  assert.match(ro.rows.get('out_prepare').lastError, /kind workspace\.prepare is not dispatched/)
  assert.equal(ro.rows.get('out_kind').status, 'pending')
})

test('a dispatch that arrives after its run finished records why it was skipped', () => {
  const ro = fakeStore([{ id: 'out_1', kind: 'assignment.dispatch', payload: { assignmentId: 'asg_1' } }])
  const dispatcher = createDispatcher({
    ro,
    runs: { startAssignment: () => ({ status: 'run_completed' }) },
  })
  dispatcher.drain()
  assert.equal(ro.rows.get('out_1').status, 'skipped')
  assert.equal(ro.rows.get('out_1').lastError, 'assignment is run_completed')
})

test('a runtime crash blocks the task and consumes its message instead of looping', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service)
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'blocked')
    assert.match(detail.workItem.waitingReason, /inert runtime cannot start assignments/)
    assert.equal(detail.runs[0].status, 'blocked')
    const failed = detail.assignments.filter((assignment) => assignment.status === 'failed')
    assert.equal(failed.length, 1)
    assert.match(failed[0].error, /inert runtime/)
    assert.equal(detail.grants.every((grant) => grant.revokedAt !== null), true)
    assert.equal(service.listOutbox(50).filter((message) => message.status === 'pending').length, 0)
  }, { service: { registry: registryOf(inertRuntime()) } })
})

test('a redelivered message for a finished assignment is a no-op', () => {
  for (const status of ['completed', 'canceled', 'lost', 'failed', 'waiting_approval', 'running']) {
    const ro = fakeStore([{ id: 'out_1', kind: 'assignment.dispatch', payload: { assignmentId: 'asg_1' } }])
    const dispatcher = createDispatcher({ ro, runs: { startAssignment: () => ({ status }) } })
    const summary = dispatcher.drain()
    assert.deepEqual(summary, { claimed: 1, dispatched: 0, skipped: 1, failed: 0, retried: 0, lost: 0 })
    assert.equal(ro.rows.get('out_1').status, 'skipped')
    // A second delivery has nothing to claim.
    assert.equal(dispatcher.drain().claimed, 0)
  }
})

test('a work-item dispatch that started the run skips the stage it already started', () => {
  // Starting a run enqueues a dispatch for the first stage; the work-item
  // message then recurses into that same assignment. It is running by the time
  // the second claim lands, which must be a one-tick no-op — retrying it would
  // exhaust the backoff and mark a healthy, long-running stage failed.
  const ro = fakeStore([{
    id: 'out_work',
    kind: 'assignment.dispatch',
    payload: { workItemId: 'wi_1' },
  }])
  const dispatcher = createDispatcher({
    ro,
    runs: {
      startRun: () => ({ status: 'started', assignment: { id: 'asg_1' } }),
      startAssignment: () => ({ status: 'running' }),
    },
  })
  const summary = dispatcher.drain()
  assert.deepEqual(summary, { claimed: 1, dispatched: 0, skipped: 1, failed: 0, retried: 0, lost: 0 })
  assert.equal(ro.rows.get('out_work').status, 'skipped')
  assert.equal(ro.rows.get('out_work').lastError, 'assignment is running')
  assert.deepEqual(ro.log.retried, [])
})

test('a dispatch superseded by the task leaving queued is skipped, not retried to failure', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service)
    const queued = service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    // The task goes back to ready before the dispatcher picks the message up.
    service.transition({ id: item.id, to: 'ready', expectedRevision: queued.revision })

    const summaries = drain()
    assert.equal(summaries.reduce((total, entry) => total + entry.failed, 0), 0)
    assert.equal(summaries.reduce((total, entry) => total + entry.retried, 0), 0)

    const stale = service.listOutbox(50).find((message) =>
      message.idempotencyKey === `workflow.dispatch:${item.id}:${queued.revision}`)
    assert.equal(stale.status, 'skipped')
    assert.match(stale.lastError, /queued or in_progress/)
    assert.equal(service.getWorkItem(item.id).runs.length, 0, 'no run was started')
  })
})

test('a real run never dispatches the same stage twice', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service)
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const detail = service.getWorkItem(item.id)
    const byStage = new Map()
    for (const assignment of detail.assignments) {
      byStage.set(assignment.stageId, (byStage.get(assignment.stageId) ?? 0) + 1)
    }
    assert.equal([...byStage.values()].every((count) => count === 1), true)
    assert.equal(service.listOutbox(50).filter((message) => message.status === 'pending').length, 0)
  })
})

test('waiting for the workspace lanes to go quiet ends, and the process that waits stays usable', () => {
  // A finished lane used to stay in the lane map, and the wait looped over
  // what was in it. A loop over settled promises never yields to the event
  // loop — not even to the timer meant to end the wait — so an unload after
  // any worktree step spun at 100% CPU for ever. Nothing in this process
  // could report that (nothing else would get to run), so it runs in one of
  // its own, with a deadline.
  const probe = `
    import { createDispatcher } from ${JSON.stringify(new URL('../src/application/dispatcher.js', import.meta.url).href)}
    const rows = new Map([['out_1', {
      id: 'out_1', kind: 'workspace.prepare', attempts: 0, status: 'pending',
      payload: { runId: 'run_1', repoRoot: '/repo/a' },
    }]])
    const ro = {
      claimOutbox: () => [...rows.values()],
      markOutboxDispatched: (id) => ({ id }),
      renewOutboxLease: () => true,
    }
    const dispatcher = createDispatcher({ ro, runs: { prepareWorkspace: async () => ({ status: 'ready' }) } })
    const summary = await dispatcher.drainAsync()
    if (summary.dispatched !== 1) process.exit(2)
    const starved = setTimeout(() => process.exit(3), 3000)
    await dispatcher.idle({ timeoutMs: 1000 })
    clearTimeout(starved)
    process.stdout.write('quiet')
  `
  let out
  try {
    out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
      encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    assert.fail(`the probe did not reach quiet: ${error.signal ?? error.message}\n${error.stderr ?? ''}`)
  }
  assert.equal(out, 'quiet')
})

test('waiting for the lanes ends at the timeout when one of them is stuck', async () => {
  const ro = fakeStore([{ id: 'out_1', kind: 'workspace.prepare', payload: { runId: 'run_1', repoRoot: '/repo/a' } }])
  const dispatcher = createDispatcher({
    ro,
    runs: { prepareWorkspace: () => new Promise(() => {}) },
  })
  void dispatcher.drainAsync()
  // A lane that never finishes is waited for up to the timeout, every time:
  // the wait does not resolve early, and it does not spin either.
  for (const attempt of [1, 2]) {
    const started = Date.now()
    await dispatcher.idle({ timeoutMs: 60 })
    assert.ok(Date.now() - started >= 40, `the ${attempt}. wait ended before its timeout`)
  }
  assert.equal(dispatcher.running(), false)
})
