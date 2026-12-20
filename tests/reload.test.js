import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { collectStderr, tempDir,  makeWorkbench, startApi, apiJson } from './helpers.js'
import { withWorkbench, readyItem } from './fixtures.js'

// The plugin writes its warnings to the error stream; this file collects them.
collectStderr()

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

// The host keeps a plugin's prefix handler after disposing the plugin, and a
// reload applies the plugin again beside it. Both halves of that are covered
// here: the handler has to follow the newest service, and disposal must not
// close the store the surviving handler is still answering from. Before this,
// every query returned 500 "statement has been finalized" until the host was
// restarted.

test('the handler a reload leaves behind answers from the newest service', async () => {
  const first = makeWorkbench({ pluginVersion: 'first' })
  const second = makeWorkbench({ pluginVersion: 'second' })
  let live = first.service
  const api = await startApi(() => live)
  try {
    const before = await apiJson(api.base, '/health')
    assert.equal(before.status, 200)
    assert.equal(before.body.value.version, 'first')

    // What disposal used to do to the store this handler was still reading.
    first.close()
    live = second.service

    const after = await apiJson(api.base, '/health')
    assert.equal(after.status, 200)
    assert.equal(after.body.value.version, 'second')

    const overview = await apiJson(api.base, '/queries/overview')
    assert.equal(overview.status, 200)
    assert.equal(overview.body.ok, true)
  } finally {
    await api.close()
    second.close()
  }
})

test('disposal stops the dispatcher but leaves the store readable', () => {
  const dir = tempDir('dsh-workbench-dispose-')
  const dbPath = join(dir, 'workbench.sqlite')
  const disposers = []
  const ctx = {
    effect: (fn) => { disposers.push(fn()) },
    inject: () => {},
    get: () => undefined,
    logger: { info: () => {}, warn: () => {} },
  }

  const { service, db } = apply(ctx, { dbPath, rootPath: dir, dispatcherIntervalMs: 60_000 })
  try {
    // Published for the handler that may outlive this run.
    const slot = globalThis[Symbol.for('dsh.workbench.live')]
    assert.equal(slot.service, service)

    assert.equal(disposers.length, 1)
    disposers[0]()

    // Still answering: the host may route to this plugin's handler after the
    // plugin itself is gone, and a closed store made every such request a 500.
    assert.equal(service.settings().pluginVersion, VERSION)
    assert.equal(service.integrity().ok, true)
  } finally {
    try { service.stopDispatcher() } catch { /* already stopped */ }
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the dispatcher starts only after the boot sweep has finished, and never after disposal', async () => {
  const dir = tempDir('dsh-workbench-order-')
  const disposers = []
  const ctx = () => ({
    effect: (fn) => { disposers.push(fn()) },
    inject: () => {},
    get: () => undefined,
    logger: { info: () => {}, warn: () => {} },
  })
  // The sweep does real file IO, so "finished" is waited for, not assumed.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  const until = async (what, done) => {
    for (let tick = 0; tick < 400 && !done(); tick += 1) await settle()
    assert.equal(done(), true, what)
  }

  // Applied and left alone: nothing dispatches while the sweep is still
  // looking at the disk, and the first tick comes after it.
  const first = apply(ctx(), { dbPath: join(dir, 'first.sqlite'), rootPath: dir, dispatcherIntervalMs: 60_000 })
  try {
    assert.equal(first.service.dispatcherStatus().running, false, 'the sweep has not finished yet')
    await until('the dispatcher starts once the sweep has finished', () => first.service.dispatcherStatus().running)
  } finally {
    disposers[0]()
    first.db.close()
  }

  // Applied and disposed at once: the sweep finishes into a plugin that is gone.
  disposers.length = 0
  const second = apply(ctx(), { dbPath: join(dir, 'second.sqlite'), rootPath: dir, dispatcherIntervalMs: 60_000 })
  disposers[0]()
  try {
    for (let tick = 0; tick < 40; tick += 1) await settle()
    assert.equal(second.service.dispatcherStatus().running, false)
  } finally {
    second.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unloading stops what the runtime holds and releases the workspace manager', async () => {
  const live = new Set()
  const runtime = {
    name: 'holding',
    available: true,
    reason: null,
    startAssignment: ({ assignment }) => {
      live.add(assignment.id)
      return { sessionId: `s-${assignment.id}` }
    },
    cancel: (assignmentId) => live.delete(assignmentId),
    pending: () => [...live],
  }
  const released = []
  const workspaces = { dispose: () => { released.push(true) } }

  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, { type: 'research', title: 'Unload me' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    drain()
    assert.equal(runtime.pending().length, 1, 'the runtime is holding the live stage')
    service.startDispatcher({ intervalMs: 60_000 })

    const result = await service.shutdown()
    assert.equal(result.canceled, 1)
    assert.equal(result.released, true)
    assert.deepEqual(runtime.pending(), [], 'nothing is left running in a plugin that is gone')
    assert.equal(service.dispatcherStatus().running, false)
    assert.deepEqual(released, [true])

    // The ledger is untouched: an assignment the runtime no longer holds is
    // what boot recovery replaces on the next start.
    const detail = service.getRun(runId)
    assert.equal(detail.run.status, 'running')
    assert.equal(detail.assignments.at(-1).status, 'running')

    assert.equal((await service.shutdown()).canceled, 0, 'a second unload has nothing left to stop')
  }, { runtime, service: { workspaces } })
})

test('disposal starts the unload at once and leaves the store readable', async () => {
  const dir = tempDir('dsh-workbench-dispose-')
  const dbPath = join(dir, 'workbench.sqlite')
  const disposers = []
  const ctx = {
    effect: (fn) => { disposers.push(fn()) },
    inject: () => {},
    get: () => undefined,
    logger: { info: () => {}, warn: () => {} },
  }

  const { service, db } = apply(ctx, { dbPath, rootPath: dir, dispatcherIntervalMs: 60_000 })
  try {
    // Let the boot sweep finish so the dispatcher is running, then dispose.
    for (let tick = 0; tick < 400 && !service.dispatcherStatus().running; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(service.dispatcherStatus().running, true)
    disposers[0]()
    assert.equal(service.dispatcherStatus().running, false, 'the timers stop synchronously')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(service.dispatcherStatus().running, false)

    // Still answering: the host may route to this plugin's handler after the
    // plugin itself is gone, and a closed store made every such request a 500.
    assert.equal(service.settings().pluginVersion, VERSION)
    assert.equal(service.integrity().ok, true)
  } finally {
    try { service.stopDispatcher() } catch { /* already stopped */ }
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
