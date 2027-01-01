import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { withWorkbench, readyItem } from './fixtures.js'
import { tempDir,  apiJson, makeWorkbench, startApi } from './helpers.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import {
  WORKSPACE_STATUSES, assertWorkspaceTransition, canTransitionWorkspace, nextWorkspaceStatuses,
} from '../src/application/workspace-state.js'

/**
 * An in-memory stand-in for the git workspace manager. The run service only
 * sees its contract, so these tests exercise the orchestration — states, the
 * outbox, events, degradation, cleanup — without git. The real manager is
 * tested against real repositories in run-workspace.test.js.
 */
function fakeWorkspaces(overrides = {}) {
  const root = tempDir('wb-fake-')
  const calls = []
  const manager = {
    root,
    calls,
    // What a configured setup script answers with; null is no script at all.
    setupResult: null,
    created: new Set(),
    pathFor: (runId) => join(root, runId),
    branchFor: (runId) => `workbench/${runId}`,
    async baseFor(input) {
      calls.push({ method: 'baseFor', input })
      return { base: 'HEAD', source: 'head' }
    },
    async prepare(input) {
      calls.push({ method: 'prepare', input: { ...input, onOutput: undefined } })
      input.onOutput?.({ stream: 'stdout', text: 'installing\n' })
      const path = manager.pathFor(input.runId)
      if (typeof manager.onPrepare === 'function') return manager.onPrepare({ ...input, path })
      // The contract of the real manager: a worktree that is already there is
      // reused, and its setup script is not run over it again unless the
      // caller says the script never finished.
      const reused = manager.created.has(input.runId)
      manager.created.add(input.runId)
      mkdirSync(path, { recursive: true })
      return {
        path,
        branch: input.detach === true ? null : manager.branchFor(input.runId),
        baseCommit: 'b'.repeat(40),
        reused,
        // A snapshot is on no branch and has no script run in it.
        setup: input.detach === true || (reused && input.setupAgain !== true) ? null : manager.setupResult,
      }
    },
    async commit(input) {
      calls.push({ method: 'commit', input })
      if (typeof manager.onCommit === 'function') return manager.onCommit(input)
      return { sha: 'c'.repeat(40), reason: null }
    },
    // Whether a worktree holds anything a commit would take. The real manager
    // asks git; here a run's worktree holds what its stages wrote, unless a
    // test says otherwise with `dirty: false` or `onIsDirty`.
    dirty: true,
    async isDirty(path) {
      calls.push({ method: 'isDirty', input: { path } })
      if (typeof manager.onIsDirty === 'function') return manager.onIsDirty(path)
      return manager.dirty === true
    },
    // What a carry answers with. The real manager puts the uncommitted changes
    // of a sent-back run's worktree into the next run's worktree.
    carryResult: { carried: true, files: 2, reason: null, detail: null },
    async carry(input) {
      calls.push({ method: 'carry', input })
      return manager.carryResult
    },
    async cleanup(input) {
      calls.push({ method: 'cleanup', input: { ...input, onOutput: undefined } })
      rmSync(input.path, { recursive: true, force: true })
      return { removed: true, script: null }
    },
    async sweep(input) {
      calls.push({ method: 'sweep', input })
      return { removed: [], pruned: [], strays: [] }
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
    ...overrides,
  }
  return manager
}

/** The deterministic runtime, recording the execution context each stage was handed. */
function capturingRuntime() {
  const inner = createLocalRuntime({ stepMs: 0 })
  const contexts = []
  return {
    contexts,
    runtime: {
      ...inner,
      startAssignment(input) {
        contexts.push(input.context)
        return inner.startAssignment(input)
      },
    },
  }
}

/** A runtime whose last stage reports a diff of `tree`: what a review decides on. */
function diffingRuntime(tree) {
  const inner = createLocalRuntime({ stepMs: 0 })
  return {
    ...inner,
    startAssignment(input) {
      if (input.context.position.last === true) {
        input.emit({
          type: 'assignment.artifact',
          payload: {
            runtime: 'local',
            artifact: {
              uri: `workbench://run/${input.assignment.workflowRunId}/diff.json`,
              mime: 'application/json',
              body: JSON.stringify({
                base: 'b'.repeat(40),
                branch: input.context.isolation.branch,
                tree,
                stats: { files: 1, additions: 1, deletions: 0 },
                files: [],
              }),
            },
          },
        })
      }
      return inner.startAssignment(input)
    },
  }
}

/** A ready task, queued for a workflow that changes files. */
function queued(service, overrides = {}) {
  const item = readyItem(service, overrides)
  return service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
}

const typesOf = (service, itemId) => service.listEvents(itemId).map((event) => event.type)

test('the workspace lifecycle is a table, and a removed worktree is final', () => {
  assert.deepEqual([...WORKSPACE_STATUSES], ['creating', 'ready', 'failed', 'commit_failed', 'committed', 'removed'])
  assert.deepEqual(nextWorkspaceStatuses('creating'), ['ready', 'failed', 'removed'])
  assert.deepEqual(nextWorkspaceStatuses('ready'), ['committed', 'commit_failed', 'removed'])
  assert.deepEqual(nextWorkspaceStatuses('failed'), ['creating', 'removed'])
  assert.deepEqual(nextWorkspaceStatuses('commit_failed'), ['ready', 'removed'])
  assert.deepEqual(nextWorkspaceStatuses('committed'), ['removed'])
  assert.deepEqual(nextWorkspaceStatuses('removed'), [])
  // A worktree cannot go back to being prepared, an accepted change set
  // cannot be un-committed, and a failed commit cannot be forgotten.
  for (const [from, to] of [['ready', 'creating'], ['committed', 'ready'], ['commit_failed', 'committed'],
    ['removed', 'creating'], ['removed', 'ready'], ['ready', 'ready']]) {
    assert.equal(canTransitionWorkspace(from, to), false, `${from} -> ${to}`)
    assert.throws(() => assertWorkspaceTransition(from, to), (error) => {
      assert.equal(error.code, 'INVALID_TRANSITION')
      assert.equal(error.from, from)
      assert.equal(error.to, to)
      return true
    })
  }
  assert.throws(() => assertWorkspaceTransition('ready', 'elsewhere'), /unknown run workspace status/)
  for (const to of nextWorkspaceStatuses('creating')) assert.doesNotThrow(() => assertWorkspaceTransition('creating', to))
})

test('a stale workspace message is closed with its reason, and the run keeps its worktree', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async ({ service, drain, drainAsync, db, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const [first] = drain()
      assert.equal(first.dispatched, 1, 'the message that starts the run is done once the run is preparing')
      const runId = service.listRunsForItem(item.id)[0].id
      const [prepared] = await drainAsync()
      assert.equal(prepared.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'ready')
      const stagesBefore = service.getRun(runId).stages.length

      // A message left over from an earlier process asks for a preparation
      // that has already happened.
      const now = new Date().toISOString()
      db.prepare(
        `INSERT INTO outbox_message (id, event_id, kind, payload_json, status, attempts,
           idempotency_key, created_at, updated_at)
         VALUES ('out_stale', 'ev_stale', 'workspace.prepare', ?, 'pending', 0, 'workspace.prepare:stale', ?, ?)`,
      ).run(JSON.stringify({ runId, workItemId: item.id }), now, now)

      const [stale] = await drainAsync()
      assert.deepEqual(stale, { claimed: 1, dispatched: 0, skipped: 1, failed: 0, retried: 0, lost: 0 })
      const row = db.prepare('SELECT status, last_error FROM outbox_message WHERE id = ?').get('out_stale')
      assert.equal(row.status, 'skipped')
      assert.match(row.last_error, /workspace_ready/)
      const detail = service.getRun(runId)
      assert.equal(detail.run.isolation.kind, 'worktree', 'a message that is too late does not degrade the run')
      assert.equal(detail.workspace.status, 'ready')
      assert.equal(detail.stages.length, stagesBefore, 'and starts no second first stage')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('without a workspace manager a workflow that changes files runs read-only and says why', () => {
  withWorkbench(({ service, drain }) => {
    const item = queued(service)
    const [first] = drain()
    assert.equal(first.dispatched, 1)
    const runId = service.listRunsForItem(item.id)[0].id
    const detail = service.getRun(runId)
    assert.deepEqual(detail.run.isolation, { kind: 'none', degraded: ['edit', 'execute'], reason: 'unavailable' })
    assert.equal(detail.workspace, null)
    assert.ok(detail.stages.length >= 1, 'the first stage starts at once: there is nothing to prepare')
    assert.ok(typesOf(service, item.id).includes('run.workspace_degraded'))
    const room = service.getWorkItem(item.id)
    assert.equal(room.runWorkspace, null)
    assert.equal(room.isolation.reason, 'unavailable')
    const stream = service.listActivity({ runId }).entries
    assert.ok(stream.some((entry) => entry.kind === 'system' && entry.payload.event === 'workspace_degraded'))
  })
})

test('the pre-check names the reason: policy first, then not a repository', () => {
  withWorkbench(({ service, drain, dir }) => {
    // The workspace root is not a repository, and the policy does not allow
    // writing there either. The policy is the reason a person can act on.
    const item = queued(service)
    drain()
    const runId = service.listRunsForItem(item.id)[0].id
    assert.equal(service.getRun(runId).run.isolation.reason, 'policy')

    const other = queued(service, { title: 'Second' })
    service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
    drain()
    const otherRun = service.listRunsForItem(other.id)[0].id
    assert.equal(service.getRun(otherRun).run.isolation.reason, 'not_a_repo')
  }, { service: { workspaces: fakeWorkspaces() } })
})

test('a writable run prepares its worktree before its first stage, and the stage runs inside it', async () => {
  const workspaces = fakeWorkspaces()
  const capturing = capturingRuntime()
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const [first] = drain()
      assert.equal(first.dispatched, 1, 'the message that starts the run is done once the run is preparing')
      const runId = service.listRunsForItem(item.id)[0].id
      const before = service.getRun(runId)
      assert.deepEqual(before.run.isolation, { kind: 'worktree' })
      assert.equal(before.workspace.status, 'creating')
      assert.equal(before.stages.length, 0)
      assert.equal(before.assignments.length, 0)
      assert.equal(service.dispatch().claimed, 0, 'the synchronous drain leaves workspace work alone')

      const [prepared] = await drainAsync()
      assert.equal(prepared.dispatched, 1)
      const after = service.getRun(runId)
      assert.equal(after.workspace.status, 'ready')
      assert.equal(after.workspace.branch, `workbench/${runId}`)
      assert.equal(after.stages.length, 1)
      const events = typesOf(service, item.id)
      assert.ok(events.includes('run.workspace_requested'))
      assert.ok(events.includes('run.workspace_ready'))
      const stream = service.listActivity({ runId }).entries
      assert.ok(stream.some((entry) => entry.kind === 'script' && entry.payload.phase === 'setup'))
      assert.ok(stream.some((entry) => entry.kind === 'system' && entry.payload.event === 'workspace_ready'))

      drain()
      assert.ok(capturing.contexts.length >= 1)
      const context = capturing.contexts[0]
      assert.equal(context.cwd, workspaces.pathFor(runId))
      assert.equal(context.isolation.kind, 'worktree')
      assert.equal(context.isolation.branch, `workbench/${runId}`)
      assert.ok(!context.readRoots.includes(dir), "the user's checkout is not on the stage's readable list")
      assert.equal(context.position.index, 0)
      assert.equal(context.position.last, false)
      for (const later of capturing.contexts) assert.equal(later.cwd, workspaces.pathFor(runId))
      const room = service.getWorkItem(item.id)
      assert.equal(room.runWorkspace.status, 'ready')
      assert.equal(room.isolation.kind, 'worktree')
      const [receipt] = service.getRun(runId).receipts
      assert.equal(receipt.context.isolation.kind, 'worktree')
    }, { service: { workspaces }, runtime: capturing.runtime })
  } finally {
    workspaces.dispose()
  }
})

test('a failed setup script blocks the run and the task; the retry is the preparation, not a stage', async () => {
  let failing = true
  const workspaces = fakeWorkspaces({
    onPrepare: ({ path, runId }) => {
      if (!failing) {
        mkdirSync(path, { recursive: true })
        return {
          path,
          branch: `workbench/${runId}`,
          baseCommit: 'b'.repeat(40),
          reused: true,
          setup: { ok: true, code: 0, signal: null, timedOut: false, durationMs: 9 },
        }
      }
      return {
        path,
        branch: `workbench/${runId}`,
        baseCommit: 'b'.repeat(40),
        reused: false,
        setup: { ok: false, code: 1, signal: null, timedOut: false, durationMs: 12 },
      }
    },
  })
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({
        policy: { writeRoots: [dir], scripts: { setup: 'npm ci' } },
      }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1, 'a script that failed is not retried')
      const blocked = service.getRun(runId)
      assert.equal(blocked.run.status, 'blocked')
      assert.match(blocked.run.waitingReason, /exit code 1/)
      assert.equal(blocked.workspace.status, 'failed')
      assert.equal(blocked.workspace.setup.ok, false)
      assert.equal(blocked.stages.length, 0)
      assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')
      assert.ok(typesOf(service, item.id).includes('run.workspace_failed'))

      failing = false
      const retried = service.retryRun({ runId })
      assert.equal(retried.preparing, true)
      assert.equal(retried.assignment, null)
      assert.equal(service.getRun(runId).workspace.status, 'creating')
      const [again] = await drainAsync()
      assert.equal(again.dispatched, 1)
      const ready = service.getRun(runId)
      assert.equal(ready.workspace.status, 'ready')
      assert.equal(ready.stages.length, 1)
      assert.equal(service.getWorkItem(item.id).workItem.status, 'in_progress')
      // The script that failed is tried again over the worktree that is there.
      const prepares = workspaces.calls.filter((call) => call.method === 'prepare')
      assert.equal(prepares.length, 2)
      assert.equal(prepares[0].input.setupAgain, true)
      assert.equal(prepares[1].input.setupAgain, true)
      assert.equal(prepares[1].input.setup, 'npm ci')
      assert.deepEqual(ready.workspace.setup, {
        ok: true, code: 0, signal: null, timedOut: false, durationMs: 9,
      }, 'the row records what the second run of the script did')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a worktree that is already set up is not set up again', async () => {
  const workspaces = fakeWorkspaces()
  workspaces.setupResult = { ok: true, code: 0, signal: null, timedOut: false, durationMs: 7 }
  try {
    await withWorkbench(async ({ service, db, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({
        policy: { writeRoots: [dir], scripts: { setup: 'npm ci' } },
      }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id

      // The row already says the script succeeded — a worktree that was set
      // up, and a preparation that is being gone through again.
      mkdirSync(workspaces.pathFor(runId), { recursive: true })
      workspaces.created.add(runId)
      db.prepare('UPDATE run_workspace SET setup_json = ? WHERE run_id = ?')
        .run(JSON.stringify(workspaces.setupResult), runId)

      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      const [prepared] = workspaces.calls.filter((call) => call.method === 'prepare')
      assert.equal(prepared.input.setup, 'npm ci')
      assert.equal(prepared.input.setupAgain, false, 'the script is not run over a worktree it already set up')
      const ready = service.getRun(runId).workspace
      assert.equal(ready.status, 'ready')
      assert.deepEqual(ready.setup, workspaces.setupResult, 'what the script recorded is kept')
      const event = service.listEvents(item.id).find((entry) => entry.type === 'run.workspace_ready')
      assert.equal(event.payload.setup, null, 'this attempt ran no script')
      assert.equal(event.payload.setupReused, true)
      const entry = service.listActivity({ runId }).entries
        .find((activity) => activity.kind === 'system' && activity.payload.event === 'workspace_ready')
      assert.equal(entry.payload.setup, 'reused')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a repository that cannot be prepared degrades at once instead of burning retries', async () => {
  let attempts = 0
  const workspaces = fakeWorkspaces({
    onPrepare: () => {
      attempts += 1
      throw Object.assign(new Error('not a git repository: /tmp/x'), { code: 'NOT_A_REPO' })
    },
  })
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1)
      assert.equal(attempts, 1)
      const detail = service.getRun(runId)
      assert.deepEqual(detail.run.isolation, {
        kind: 'none', degraded: ['edit', 'execute'], reason: 'not_a_repo', detail: 'not a git repository: /tmp/x',
      })
      assert.equal(detail.workspace.status, 'failed')
      assert.equal(detail.stages.length, 1, 'the run continues read-only with its first stage')
      assert.equal(service.getWorkItem(item.id).isolation.reason, 'not_a_repo')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a preparation that keeps failing is retried with backoff, then degrades the run', async () => {
  let attempts = 0
  const workspaces = fakeWorkspaces({
    onPrepare: () => {
      attempts += 1
      throw new Error('git is busy')
    },
  })
  try {
    await withWorkbench(async ({ service, db, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      const due = () => db.prepare("UPDATE outbox_message SET next_attempt_at = NULL WHERE kind = 'workspace.prepare'").run()
      for (let round = 0; round < 5; round += 1) {
        const [summary] = await drainAsync()
        assert.equal(summary.claimed, 1)
        if (round < 4) {
          assert.equal(summary.retried, 1)
          due()
        } else {
          assert.equal(summary.failed, 1)
        }
      }
      assert.equal(attempts, 5)
      const detail = service.getRun(runId)
      assert.equal(detail.run.isolation.reason, 'prepare_failed')
      assert.equal(detail.stages.length, 1)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('pausing during preparation keeps the worktree; resuming continues the preparation', async () => {
  const holder = { service: null }
  let paused = false
  const workspaces = fakeWorkspaces({
    onPrepare: ({ path, runId }) => {
      if (!paused) {
        paused = true
        holder.service.pauseRun({ runId })
      }
      mkdirSync(path, { recursive: true })
      return { path, branch: `workbench/${runId}`, baseCommit: 'b'.repeat(40), reused: false, setup: null }
    },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drain, drainAsync, dir } = ctx
      holder.service = service
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1)
      assert.equal(service.getRun(runId).run.status, 'paused')
      assert.equal(service.getRun(runId).stages.length, 0)

      const resumed = service.resumeRun({ runId })
      assert.equal(resumed.preparing, true)
      assert.equal(resumed.assignment, null)
      const [again] = await drainAsync()
      assert.equal(again.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'ready')
      assert.equal(service.getRun(runId).stages.length, 1)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('canceling a run removes its worktree; closing the task afterwards asks for nothing more', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      await drainAsync()
      assert.equal(service.getRun(runId).workspace.status, 'ready')

      // The run is live: the manual command refuses, and the removal is the
      // cancel's doing — nothing will work in this worktree again.
      assert.throws(() => service.cleanupWorkspace({ runId }), /live run keeps its workspace/)
      service.cancelRun({ runId })
      const requested = service.listEvents(item.id)
        .find((event) => event.type === 'run.workspace_cleanup_requested')
      assert.equal(requested.payload.reason, 'run_canceled')
      assert.equal(requested.payload.path, workspaces.pathFor(runId))
      assert.equal(service.getRun(runId).workspace.status, 'ready', 'the removal waits for the dispatcher')
      const current = service.getWorkItem(item.id).workItem
      service.transition({ id: item.id, to: 'canceled', expectedRevision: current.revision })
      const [summary] = await drainAsync()
      assert.equal(summary.claimed, 1, 'closing the task queues no second removal')
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.ok(typesOf(service, item.id).includes('run.workspace_removed'))
      const cleanup = workspaces.calls.find((call) => call.method === 'cleanup')
      assert.equal(cleanup.input.path, workspaces.pathFor(runId))
      assert.equal(cleanup.input.runId, runId)
      // The worktree went, but not with what the run had changed: that went on
      // the run's branch first.
      assert.deepEqual(workspaces.calls.map((call) => call.method).slice(-2), ['commit', 'cleanup'])
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

/** A queued task whose run has a ready worktree and a stage working in it. */
async function liveRun({ service, drain, drainAsync, dir }) {
  mkdirSync(join(dir, '.git'), { recursive: true })
  service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
  const item = queued(service)
  drain()
  const runId = service.listRunsForItem(item.id)[0].id
  await drainAsync()
  assert.equal(service.getRun(runId).workspace.status, 'ready')
  return { item, runId }
}

test('what a canceled run had changed goes on its branch before the worktree is removed', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync } = ctx
      const { item, runId } = await liveRun(ctx)

      service.cancelRun({ runId })
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)

      const commit = workspaces.calls.find((call) => call.method === 'commit')
      assert.ok(commit, 'the changes are committed before the worktree is removed')
      assert.equal(commit.input.path, workspaces.pathFor(runId))
      assert.equal(commit.input.expectedTree, undefined, 'nothing was reviewed, so no tree is checked')
      assert.match(commit.input.message, new RegExp(`^workbench: .+ \\(run ${runId}, canceled before review\\)$`))

      const events = service.listEvents(item.id)
      const rescued = events.find((event) => event.type === 'run.workspace_rescued')
      assert.equal(rescued.payload.branch, `workbench/${runId}`)
      assert.equal(rescued.payload.sha, 'c'.repeat(40))
      const removed = events.find((event) => event.type === 'run.workspace_removed')
      assert.equal(removed.payload.rescued, 'c'.repeat(40))
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.ok(service.listActivity({ runId }).entries
        .some((entry) => entry.kind === 'system' && entry.payload.event === 'workspace_rescued'))
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a canceled run with nothing to keep is removed without a rescue', async () => {
  const workspaces = fakeWorkspaces({ dirty: false })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync } = ctx
      const { item, runId } = await liveRun(ctx)

      service.cancelRun({ runId })
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.equal(typesOf(service, item.id).includes('run.workspace_rescued'), false)
      const removed = service.listEvents(item.id).find((event) => event.type === 'run.workspace_removed')
      assert.equal(removed.payload.rescued, null)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('changes that cannot be put on a branch keep the worktree until a person decides', async () => {
  const workspaces = fakeWorkspaces({
    onCommit: () => { throw new Error('a hook refused the commit') },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync } = ctx
      const { item, runId } = await liveRun(ctx)

      service.cancelRun({ runId })
      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1, 'a rescue that failed is not retried behind the person\'s back')
      const held = service.getRun(runId).workspace
      assert.equal(held.status, 'commit_failed')
      assert.match(held.error, /rescuing the run's uncommitted changes failed: a hook refused the commit/)
      assert.equal(existsSync(workspaces.pathFor(runId)), true, 'the worktree is still there')
      assert.equal(workspaces.calls.some((call) => call.method === 'cleanup'), false)
      assert.ok(typesOf(service, item.id).includes('run.workspace_rescue_failed'))
      assert.ok(service.listActivity({ runId }).entries.some((entry) => entry.kind === 'error'))
      assert.throws(() => service.cleanupWorkspace({ runId }, 'human:local'), /a hook refused the commit/)

      // Retrying is the rescue: it commits the changes and removes the worktree.
      workspaces.onCommit = null
      const retried = service.retryWorkspaceCommit({ runId }, 'human:local')
      assert.equal(retried.rescue, true)
      const [again] = await drainAsync()
      assert.equal(again.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.ok(typesOf(service, item.id).includes('run.workspace_rescued'))
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('forcing the removal of a canceled run gives its changes up', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async (ctx) => {
      const { service, db, drainAsync } = ctx
      const { item, runId } = await liveRun(ctx)

      service.cancelRun({ runId })
      // The cleanup the cancel queued has not had its turn yet when the person
      // asks for the worktree to go at once.
      db.prepare("DELETE FROM outbox_message WHERE kind = 'workspace.cleanup'").run()
      const forced = service.cleanupWorkspace({ runId, force: true }, 'human:local')
      assert.equal(forced.forced, true)
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.equal(workspaces.calls.some((call) => call.method === 'commit'), false, 'nothing was put on the branch')
      const removed = service.listEvents(item.id).find((event) => event.type === 'run.workspace_removed')
      assert.equal(removed.payload.rescued, null)
      assert.equal(removed.payload.gaveUp, true, 'the record says the changes went with the worktree')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a finished run nobody accepted has its changes put on its branch when its worktree is removed', async () => {
  // Not canceled and nothing accepted: a finished run whose stages changed
  // files. The worktree is the only place those changes exist, so removing it
  // puts them on the run's branch first, as a canceled run's are.
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      assert.equal(service.getRun(runId).run.status, 'completed')

      assert.equal(service.cleanupWorkspace({ runId }, 'human:local').queued, true)
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      const commit = workspaces.calls.find((call) => call.method === 'commit')
      assert.ok(commit, 'the changes are committed before the worktree is removed')
      assert.equal(commit.input.expectedTree, undefined, 'nothing was reviewed, so no tree is checked')
      assert.match(commit.input.message, new RegExp(`^workbench: .+ \\(run ${runId}, removed before review\\)$`))
      const removed = service.listEvents(item.id).find((event) => event.type === 'run.workspace_removed')
      assert.equal(removed.payload.rescued, 'c'.repeat(40))
      assert.equal(removed.payload.gaveUp, false)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a finished run with nothing in its worktree is removed by hand, as it always was', async () => {
  const workspaces = fakeWorkspaces({ dirty: false })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      assert.equal(service.getRun(runId).run.status, 'completed')

      assert.equal(service.cleanupWorkspace({ runId }, 'human:local').queued, true)
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.equal(workspaces.calls.some((call) => call.method === 'commit'), false)
      const removed = service.listEvents(item.id).find((event) => event.type === 'run.workspace_removed')
      assert.equal(removed.payload.rescued, null)
      assert.equal(removed.payload.gaveUp, false)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('changes a finished run could not put on its branch keep its worktree, and a person can retry', async () => {
  const workspaces = fakeWorkspaces({
    onCommit: () => { throw new Error('a hook refused the commit') },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)

      service.cleanupWorkspace({ runId }, 'human:local')
      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1, 'a rescue that failed is not retried behind the person\'s back')
      const held = service.getRun(runId).workspace
      assert.equal(held.status, 'commit_failed')
      assert.match(held.error, /rescuing the run's uncommitted changes failed: a hook refused the commit/)
      assert.equal(existsSync(workspaces.pathFor(runId)), true, 'the worktree is still there')
      assert.equal(workspaces.calls.some((call) => call.method === 'cleanup'), false)

      // The run was not canceled and nothing was accepted: the retry is the
      // rescue all the same, because the last failure on record is one.
      workspaces.onCommit = null
      const retried = service.retryWorkspaceCommit({ runId }, 'human:local')
      assert.equal(retried.rescue, true)
      const [again] = await drainAsync()
      assert.equal(again.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      assert.ok(typesOf(service, item.id).includes('run.workspace_rescued'))
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a worktree whose status cannot be read is not removed', async () => {
  const workspaces = fakeWorkspaces({
    onIsDirty: () => { throw new Error('git: dubious ownership') },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)

      service.cleanupWorkspace({ runId }, 'human:local')
      const [summary] = await drainAsync()
      assert.equal(summary.retried, 1, 'the removal waits until git can say what the worktree holds')
      assert.equal(service.getRun(runId).workspace.status, 'ready')
      assert.equal(existsSync(workspaces.pathFor(runId)), true)
      assert.equal(workspaces.calls.some((call) => call.method === 'cleanup'), false)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('the boot sweep re-queues what the last process left unfinished', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async ({ service, db, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id

      // A preparation that was claimed and never finished.
      db.prepare("UPDATE outbox_message SET status = 'failed' WHERE kind = 'workspace.prepare'").run()
      const first = await service.sweepWorkspaces()
      assert.deepEqual(first.requeued, [{ runId, kind: 'workspace.prepare' }])
      const [prepared] = await drainAsync()
      assert.equal(prepared.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'ready')

      // A closed task whose removal was never queued.
      service.cancelRun({ runId })
      const current = service.getWorkItem(item.id).workItem
      service.transition({ id: item.id, to: 'canceled', expectedRevision: current.revision })
      db.prepare("DELETE FROM outbox_message WHERE kind = 'workspace.cleanup'").run()
      const second = await service.sweepWorkspaces()
      assert.deepEqual(second.requeued, [{ runId, kind: 'workspace.cleanup' }])
      const sweep = workspaces.calls.find((call) => call.method === 'sweep')
      assert.deepEqual(sweep.input.repoRoots, [dir])
      await drainAsync()
      assert.equal(service.getRun(runId).workspace.status, 'removed')

      // A workspace whose directory is gone is removed on the books too.
      const another = queued(service, { title: 'Another' })
      drain()
      const anotherRun = service.listRunsForItem(another.id)[0].id
      await drainAsync()
      rmSync(workspaces.pathFor(anotherRun), { recursive: true, force: true })
      const third = await service.sweepWorkspaces()
      assert.deepEqual(third.removed, [workspaces.pathFor(anotherRun)])
      assert.equal(service.getRun(anotherRun).workspace.status, 'removed')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a preparation abandoned with its run is cleaned up by the boot sweep, not left behind', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async ({ service, db, drain, drainAsync, dir }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      assert.equal(service.getRun(runId).workspace.status, 'creating')

      // The run was canceled while its preparation was half done — the
      // directory is there, the row still says `creating` — then the task was
      // closed, and the process died before the removal was queued.
      mkdirSync(workspaces.pathFor(runId), { recursive: true })
      service.cancelRun({ runId })
      const current = service.getWorkItem(item.id).workItem
      service.transition({ id: item.id, to: 'canceled', expectedRevision: current.revision })
      db.prepare("DELETE FROM outbox_message WHERE kind = 'workspace.cleanup'").run()

      const sweep = await service.sweepWorkspaces()
      assert.deepEqual(sweep.requeued, [{ runId, kind: 'workspace.cleanup' }])
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

/** A writable run of `item`, prepared, staged and finished. Returns its id. */
async function finishedRun({ service, drain, drainAsync }, item) {
  drain()
  const runId = service.listRunsForItem(item.id).at(-1).id
  await drainAsync()
  drain()
  assert.equal(service.getRun(runId).run.status, 'completed')
  return runId
}

const primaryOf = (service, itemId) => service.getWorkItem(itemId).artifacts
  .find((artifact) => artifact.role === 'primary')

const revisionOf = (service, itemId) => service.getWorkItem(itemId).workItem.revision

test('a rework run starts from the newest committed run, not from a run that was sent back', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)

      // Run 1 is accepted and committed.
      const run1 = await finishedRun(ctx, item)
      service.acceptDeliverable({ id: primaryOf(service, item.id).id }, 'human:local')
      await drainAsync()
      assert.equal(service.getRun(run1).workspace.status, 'committed')

      // Run 2 is sent back: its worktree keeps changes nobody accepted.
      const startAnother = () => {
        const current = service.getWorkItem(item.id).workItem
        if (current.status === 'awaiting_review') {
          service.transition({ id: item.id, to: 'in_progress', expectedRevision: current.revision }, 'human:local')
        }
        return service.startRun({ workItemId: item.id }, 'human:local').run
      }
      const run2 = startAnother().id
      await finishedRun(ctx, item)
      service.requestChanges({ id: item.id, expectedRevision: revisionOf(service, item.id), note: 'again' }, 'human:local')
      assert.equal(service.getRun(run2).workspace.status, 'ready')

      // Run 3 starts from run 1's branch.
      const run3 = startAnother().id
      await drainAsync()
      const bases = workspaces.calls.filter((call) => call.method === 'baseFor').map((call) => call.input)
      assert.deepEqual(bases.map((input) => input.previousBranch), [null, `workbench/${run1}`, `workbench/${run1}`])
      assert.equal(service.getRun(run3).workspace.status, 'ready')

      // What run 2 left is asked for, and only that: run 2 was not sent back.
      const carries = workspaces.calls.filter((call) => call.method === 'carry')
      assert.deepEqual(carries.map((call) => [call.input.from, call.input.to]), [[join(workspaces.root, run2), join(workspaces.root, run3)]])
      assert.equal(carries[0].input.fromBase, 'b'.repeat(40))
      const carried = service.listEvents(item.id).find((event) => event.type === 'run.workspace_carried')
      assert.equal(carried.payload.runId, run3)
      assert.equal(carried.payload.fromRunId, run2)
      assert.equal(carried.payload.carried, true)
      assert.equal(carried.payload.files, 2)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a carry that does not fit leaves the new worktree on its base, and the run says so', async () => {
  const workspaces = fakeWorkspaces()
  workspaces.carryResult = { carried: false, files: 3, reason: 'conflict', detail: 'a.txt: patch does not apply' }
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)

      const run1 = await finishedRun(ctx, item)
      service.requestChanges({ id: item.id, expectedRevision: revisionOf(service, item.id), note: 'again' }, 'human:local')
      const run2 = service.startRun({ workItemId: item.id }, 'human:local').run
      await drainAsync()
      assert.equal(service.getRun(run2.id).workspace.status, 'ready')

      const carried = service.listEvents(item.id).find((event) => event.type === 'run.workspace_carried')
      assert.equal(carried.payload.runId, run2.id)
      assert.equal(carried.payload.fromRunId, run1)
      assert.equal(carried.payload.carried, false)
      assert.equal(carried.payload.files, 3)
      assert.equal(carried.payload.reason, 'conflict')
      assert.equal(carried.payload.detail, 'a.txt: patch does not apply')
      const failed = service.listActivity({ runId: run2.id }).entries
        .find((entry) => entry.kind === 'system' && entry.payload.event === 'workspace_carry_failed')
      assert.equal(failed.payload.fromRunId, run1)
      assert.equal(failed.payload.reason, 'conflict')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a commit that keeps failing leaves the accepted work in place until a person decides', async () => {
  const workspaces = fakeWorkspaces()
  workspaces.commitFails = true
  workspaces.onCommit = () => {
    if (workspaces.commitFails) throw new Error('git is not available')
    return { sha: 'c'.repeat(40), reason: null }
  }
  try {
    await withWorkbench(async (ctx) => {
      const { service, db, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      const accepted = service.acceptDeliverable({ id: primaryOf(service, item.id).id }, 'human:local')
      assert.equal(accepted.commitQueued, true)

      const due = () => db.prepare("UPDATE outbox_message SET next_attempt_at = NULL WHERE kind = 'workspace.commit'").run()
      for (let round = 0; round < 5; round += 1) {
        const [summary] = await drainAsync()
        assert.equal(summary.claimed, 1)
        if (round < 4) {
          assert.equal(summary.retried, 1)
          due()
        } else {
          assert.equal(summary.failed, 1)
        }
      }
      const failed = service.getRun(runId).workspace
      assert.equal(failed.status, 'commit_failed')
      assert.match(failed.error, /git is not available/)
      assert.ok(typesOf(service, item.id).includes('run.workspace_commit_failed'))
      assert.ok(service.listActivity({ runId }).entries.some((entry) => entry.kind === 'error'))

      // Closing the task does not delete work that was accepted.
      service.transition({ id: item.id, to: 'canceled', expectedRevision: revisionOf(service, item.id) }, 'human:local')
      const [cleanup] = await drainAsync()
      assert.equal(cleanup.skipped, 1)
      assert.equal(existsSync(workspaces.pathFor(runId)), true)
      assert.equal(service.getRun(runId).workspace.status, 'commit_failed')
      assert.throws(() => service.cleanupWorkspace({ runId }, 'human:local'), /commit failed/)
      assert.deepEqual((await service.sweepWorkspaces()).requeued, [])

      // Retrying commits it; then the worktree can go.
      workspaces.commitFails = false
      assert.equal(service.retryWorkspaceCommit({ runId }, 'human:local').queued, true)
      const [again] = await drainAsync()
      assert.equal(again.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'committed')
      service.transition({ id: item.id, to: 'archived', expectedRevision: revisionOf(service, item.id) }, 'human:local')
      const [removed] = await drainAsync()
      assert.equal(removed.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('the commit is checked against the tree the reviewed diff recorded', async () => {
  const reviewed = 'a'.repeat(40)
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      service.acceptDeliverable({ id: primaryOf(service, item.id).id }, 'human:local')
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      const [committed] = workspaces.calls.filter((call) => call.method === 'commit')
      assert.equal(committed.input.expectedTree, reviewed, 'the commit is told which tree was reviewed')
      const event = service.listEvents(item.id).find((entry) => entry.type === 'run.workspace_committed')
      assert.equal(event.payload.tree, reviewed)
      assert.equal(service.getRun(runId).workspace.status, 'committed')
    }, { service: { workspaces }, runtime: diffingRuntime(reviewed) })
  } finally {
    workspaces.dispose()
  }
})

test('a worktree that changed after the review is not committed, and no retry is tried', async () => {
  const reviewed = 'a'.repeat(40)
  const workspaces = fakeWorkspaces({
    onCommit: () => {
      throw Object.assign(
        new Error(`the worktree changed after the review: it holds tree ${'d'.repeat(40)}, the reviewed tree is ${reviewed}`),
        { code: 'TREE_CHANGED' },
      )
    },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      service.acceptDeliverable({ id: primaryOf(service, item.id).id }, 'human:local')

      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1, 'a worktree that is not the reviewed one is not retried')
      assert.equal(summary.retried, 0)
      const failed = service.getRun(runId).workspace
      assert.equal(failed.status, 'commit_failed')
      assert.match(failed.error, /changed after the review/)
      assert.ok(typesOf(service, item.id).includes('run.workspace_commit_failed'))
      const [second] = await drainAsync()
      assert.equal(second.claimed, 0, 'the message is closed')
      assert.equal(workspaces.calls.filter((call) => call.method === 'commit').length, 1)
    }, { service: { workspaces }, runtime: diffingRuntime(reviewed) })
  } finally {
    workspaces.dispose()
  }
})

test('a person can give an uncommitted worktree up', async () => {
  const workspaces = fakeWorkspaces({
    onCommit: () => {
      throw Object.assign(new Error('index.lock exists'), { code: 'CONFLICT' })
    },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      service.acceptDeliverable({ id: primaryOf(service, item.id).id }, 'human:local')
      const [first] = await drainAsync()
      assert.equal(first.skipped, 1, 'an error no retry fixes closes the message at once')
      assert.equal(service.getRun(runId).workspace.status, 'commit_failed')
      assert.throws(() => service.cleanupWorkspace({ runId }, 'human:local'), /index\.lock exists/)

      const forced = service.cleanupWorkspace({ runId, force: true }, 'human:local')
      assert.equal(forced.forced, true)
      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      const event = service.listEvents(item.id).find((entry) => entry.type === 'run.workspace_removed')
      assert.equal(event.payload.gaveUp, true)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a cleanup never runs ahead of a commit that has not happened yet', async () => {
  let failNext = true
  const workspaces = fakeWorkspaces({
    onCommit: () => {
      if (failNext) {
        failNext = false
        throw new Error('git is busy')
      }
      return { sha: 'c'.repeat(40), reason: null }
    },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, db, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const item = queued(service)
      const runId = await finishedRun(ctx, item)
      service.acceptDeliverable({ id: primaryOf(service, item.id).id }, 'human:local')
      service.transition({ id: item.id, to: 'canceled', expectedRevision: revisionOf(service, item.id) }, 'human:local')

      // The commit fails once and backs off; the cleanup behind it waits.
      const [first] = await drainAsync()
      assert.equal(first.retried, 2)
      assert.equal(existsSync(workspaces.pathFor(runId)), true)
      db.prepare('UPDATE outbox_message SET next_attempt_at = NULL').run()
      const [second] = await drainAsync()
      assert.equal(second.dispatched, 2)
      assert.equal(service.getRun(runId).workspace.status, 'removed')
      const committed = service.listEvents(item.id).find((entry) => entry.type === 'run.workspace_committed')
      assert.ok(committed, 'the commit ran before the cleanup')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('the workspace routes answer over HTTP and refuse a live run', async () => {
  const wb = makeWorkbench()
  const api = await startApi(wb.service)
  try {
    const item = readyItem(wb.service)
    wb.service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    wb.service.dispatch()
    const runId = wb.service.listRunsForItem(item.id)[0].id

    const none = await apiJson(api.base, `/queries/run-workspace?runId=${runId}`)
    assert.equal(none.status, 200)
    assert.equal(none.body.value, null, 'a read-only run never had a worktree')

    const missing = await apiJson(api.base, '/queries/run-workspace')
    assert.equal(missing.status, 400)
    const unknown = await apiJson(api.base, '/queries/run-workspace?runId=run_missing')
    assert.equal(unknown.status, 404)

    const refused = await apiJson(api.base, '/commands/cleanup-workspace', {
      method: 'POST', body: { runId },
    })
    assert.equal(refused.status, 409)
    assert.equal(refused.body.error.code, 'CONFLICT')

    const drained = await apiJson(api.base, '/commands/dispatch-async', { method: 'POST', body: {} })
    assert.equal(drained.status, 200)
    assert.equal(drained.body.value.claimed, 0)
  } finally {
    await api.close()
    wb.close()
  }
})

test('a workspace with no write policy is writable by default, and an empty one denies', async () => {
  const workspaces = fakeWorkspaces()
  const dir = tempDir('dsh-workbench-')
  try {
    await withWorkbench(async ({ service, drain, drainAsync }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      // No policy was ever written for this workspace: the run that changes
      // files gets a worktree, with no setting to turn on first.
      const item = queued(service)
      const [first] = drain()
      assert.equal(first.dispatched, 1)
      const runId = service.listRunsForItem(item.id)[0].id
      assert.deepEqual(service.getRun(runId).run.isolation, { kind: 'worktree' })
      assert.equal(service.getRun(runId).workspace.status, 'creating')
      const [prepared] = await drainAsync()
      assert.equal(prepared.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'ready')

      // A policy that was written is taken as written. An empty list is what
      // the settings switch saves when it is turned off.
      service.updateWorkspacePolicy({ policy: { writeRoots: [] } }, 'human:local')
      const denied = queued(service, { title: 'Second' })
      drain()
      const deniedRun = service.listRunsForItem(denied.id)[0].id
      assert.deepEqual(service.getRun(deniedRun).run.isolation, {
        kind: 'none', degraded: ['edit', 'execute'], reason: 'policy',
      })

      // And turning it back on names the root, which is what the switch does.
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const allowed = queued(service, { title: 'Third' })
      drain()
      assert.deepEqual(service.getRun(service.listRunsForItem(allowed.id)[0].id).run.isolation, { kind: 'worktree' })
    }, { dir, service: { workspaces, workspaceRoot: dir } })
  } finally {
    workspaces.dispose()
  }
})

test('a workspace with no policy that is not a repository still runs read-only, and says why', () => {
  const workspaces = fakeWorkspaces()
  const dir = tempDir('dsh-workbench-')
  try {
    withWorkbench(({ service, drain }) => {
      const item = queued(service)
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      assert.equal(service.getRun(runId).run.isolation.reason, 'not_a_repo')
    }, { dir, service: { workspaces, workspaceRoot: dir } })
  } finally {
    workspaces.dispose()
  }
})

test('a document task drafts in a worktree of its own; research and analysis read a snapshot', async () => {
  const workspaces = fakeWorkspaces()
  const dir = tempDir('dsh-workbench-')
  try {
    await withWorkbench(async ({ service, drain, drainAsync }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      const document = queued(service, { title: 'Write the launch note', type: 'document' })
      drain()
      const runId = service.listRunsForItem(document.id)[0].id
      const detail = service.getRun(runId)
      assert.equal(detail.definition.id, 'document')
      assert.deepEqual(detail.run.isolation, { kind: 'worktree' })
      assert.equal(detail.workspace.status, 'creating')
      const [prepared] = await drainAsync()
      assert.equal(prepared.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'ready')

      // Only the draft stage may write the file, and what it is told says where.
      const stages = detail.definition.stages
      const draft = stages.find((stage) => stage.id === 'draft')
      assert.deepEqual(draft.capabilities, ['write', 'edit'])
      assert.match(draft.objective, /docs\/<task title>\.md/)
      assert.ok(stages.filter((stage) => stage.id !== 'draft')
        .every((stage) => !stage.capabilities.includes('edit') && !stage.capabilities.includes('execute')))

      for (const type of ['research', 'analysis']) {
        const item = queued(service, { title: `A ${type} task`, type })
        drain()
        const run = service.getRun(service.listRunsForItem(item.id)[0].id)
        assert.deepEqual(run.run.isolation, { kind: 'snapshot' }, `${type} reads a snapshot, not the checkout`)
        assert.equal(run.workspace.status, 'creating')
        assert.equal(run.workspace.branch, '', 'a snapshot is on no branch')
        assert.equal(run.stages.length, 0, 'no stage reads the checkout while the snapshot is taken')
      }
    }, { dir, service: { workspaces, workspaceRoot: dir } })
  } finally {
    workspaces.dispose()
  }
})

test('a read-only run reads a snapshot of the repository, and the snapshot goes when the run is over', async () => {
  const workspaces = fakeWorkspaces()
  const dir = tempDir('dsh-workbench-')
  try {
    await withWorkbench(async ({ service, drain, drainAsync }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      const item = queued(service, { title: 'Survey the options', type: 'research' })
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      assert.deepEqual(service.getRun(runId).run.isolation, { kind: 'snapshot' })

      // The stages of the local runtime finish on their own clock; drive the
      // outbox until the run is over.
      for (let round = 0; round < 50 && service.getRun(runId).run.status !== 'completed'; round += 1) {
        drain()
        await drainAsync()
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      const prepared = workspaces.calls.find((call) => call.method === 'prepare')
      assert.equal(prepared.input.detach, true)
      assert.equal(prepared.input.setup, undefined, 'no setup script runs in a snapshot')
      const base = workspaces.calls.find((call) => call.method === 'baseFor')
      assert.equal(base.input.previousBranch, null, 'no earlier run is a base for a snapshot')

      // The run is over, and so is the snapshot: removed, with nothing
      // committed and no branch left to merge.
      const detail = service.getRun(runId)
      assert.equal(detail.run.status, 'completed')
      assert.equal(detail.workspace.status, 'removed')
      const cleanup = workspaces.calls.find((call) => call.method === 'cleanup')
      assert.equal(cleanup.input.cleanupScript, undefined)
      assert.equal(workspaces.calls.some((call) => call.method === 'commit'), false)
      assert.equal(service.listEvents(item.id).some((event) => event.type === 'run.workspace_cleanup_requested'
        && event.payload.reason === 'run_finished'), true)
      assert.equal(service.listActivity({ runId }).entries.some((entry) => entry.kind === 'system'
        && entry.payload.event === 'snapshot_ready'), true)
    }, { dir, service: { workspaces, workspaceRoot: dir } })
  } finally {
    workspaces.dispose()
  }
})

test('a read-only run whose snapshot cannot be taken reads the checkout as before, and says why', async () => {
  const workspaces = fakeWorkspaces()
  workspaces.onPrepare = () => { throw new Error('worktree add failed') }
  const dir = tempDir('dsh-workbench-')
  try {
    await withWorkbench(async ({ service, drain, drainAsync }) => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      const item = queued(service, { title: 'Survey the options', type: 'research' })
      drain()
      const runId = service.listRunsForItem(item.id)[0].id
      for (let round = 0; round < 50 && service.getRun(runId).run.status !== 'completed'; round += 1) {
        drain()
        await drainAsync()
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      const detail = service.getRun(runId)
      assert.equal(detail.run.status, 'completed', 'a read-only run does not stop for a snapshot')
      assert.equal(detail.run.isolation.kind, 'none')
      assert.equal(detail.run.isolation.reason, 'snapshot_unavailable')
      assert.equal(detail.run.isolation.detail, 'worktree add failed')
      assert.equal(detail.workspace.status, 'failed')
      assert.equal(service.listEvents(item.id).some((event) => event.type === 'run.workspace_failed'
        && event.payload.reason === 'snapshot_unavailable'), true)
    }, { dir, service: { workspaces, workspaceRoot: dir } })
  } finally {
    workspaces.dispose()
  }
})

test('a run released by an acceptance waits for that commit before it prepares its worktree', async () => {
  // The fake manager answers a base the way the real one does: the tip of the
  // earlier run's branch once that branch has moved past its own base.
  const workspaces = fakeWorkspaces({
    async baseFor(input) {
      workspaces.calls.push({ method: 'baseFor', input })
      return input.previousBranch === null || input.previousBranch === undefined
        ? { base: 'HEAD', source: 'head' }
        : { base: 'tip-of-previous', source: 'previous' }
    },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, db, drain, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const a = queued(service, { title: 'Upstream' })
      const aRunId = await finishedRun(ctx, a)
      const b = queued(service, { title: 'Downstream' })
      service.addDependency({
        workItemId: b.id, dependsOnId: a.id, gate: 'accepted', expectedRevision: revisionOf(service, b.id),
      }, 'human:local')

      // Accepting the upstream delivery queues its commit and releases the
      // downstream run in the same moment.
      const accepted = service.acceptDeliverable({ id: primaryOf(service, a.id).id }, 'human:local')
      assert.equal(accepted.commitQueued, true)
      // The commit has not landed yet when the downstream run is started.
      db.prepare("UPDATE outbox_message SET next_attempt_at = ? WHERE kind = 'workspace.commit'")
        .run(new Date(Date.now() + 3600_000).toISOString())
      drain()
      const bRunId = service.listRunsForItem(b.id)[0].id
      const [first] = await drainAsync()

      // The preparation waits instead of starting from a base without the
      // accepted changes.
      assert.equal(first.retried, 1, 'the preparation is retried, not refused')
      assert.equal(service.getRun(bRunId).workspace.status, 'creating')
      assert.equal(service.getRun(bRunId).stages.length, 0, 'no stage started')
      assert.equal(workspaces.calls.some((call) => call.method === 'prepare' && call.input.runId === bRunId), false)
      assert.equal(service.getRun(aRunId).workspace.status, 'ready')

      // The commit lands; the preparation that was waiting starts from the
      // upstream run's branch.
      db.prepare("UPDATE outbox_message SET next_attempt_at = NULL WHERE kind IN ('workspace.commit', 'workspace.prepare')").run()
      await drainAsync()
      assert.equal(service.getRun(aRunId).workspace.status, 'committed')
      assert.equal(service.getRun(bRunId).workspace.status, 'ready')
      const base = workspaces.calls.filter((call) => call.method === 'baseFor').at(-1)
      assert.equal(base.input.previousBranch, `workbench/${aRunId}`, 'the upstream branch is the base')
      assert.equal(service.getRun(bRunId).stages.length, 1, 'the first stage started')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a run whose upstream commit failed waits for it, then degrades to read-only and says why', async () => {
  const workspaces = fakeWorkspaces({
    onCommit: () => { throw new Error('a hook refused the commit') },
  })
  try {
    await withWorkbench(async (ctx) => {
      const { service, db, drain, drainAsync, dir } = ctx
      mkdirSync(join(dir, '.git'), { recursive: true })
      service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
      const a = queued(service, { title: 'Upstream' })
      const aRunId = await finishedRun(ctx, a)
      const b = queued(service, { title: 'Downstream' })
      service.addDependency({
        workItemId: b.id, dependsOnId: a.id, gate: 'accepted', expectedRevision: revisionOf(service, b.id),
      }, 'human:local')
      service.acceptDeliverable({ id: primaryOf(service, a.id).id }, 'human:local')
      drain()
      const bRunId = service.listRunsForItem(b.id)[0].id

      // The commit keeps failing, so the downstream preparation keeps waiting
      // until its attempts run out.
      for (let round = 0; round < 6; round += 1) {
        db.prepare('UPDATE outbox_message SET next_attempt_at = NULL').run()
        await drainAsync()
      }
      assert.equal(service.getRun(aRunId).workspace.status, 'commit_failed', 'the upstream work is held for a person')
      const degraded = service.getRun(bRunId)
      assert.equal(degraded.run.isolation.kind, 'none')
      assert.equal(degraded.run.isolation.reason, 'prepare_failed')
      assert.match(degraded.run.isolation.detail, new RegExp(`waiting for the commit of run ${aRunId}`))
      assert.equal(degraded.stages.length, 1, 'the run goes on read-only')
      assert.equal(degraded.stages[0].status, 'running')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})
