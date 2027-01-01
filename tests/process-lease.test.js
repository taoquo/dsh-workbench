import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase, transaction } from '../src/persistence/db.js'
import {
  createProcessLease, LEASE_PID_GRACE_MS, LEASE_TTL_MS,
} from '../src/persistence/process-lease.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { apply } from '../index.js'
import { collectStderr, tempDir,  registryOf } from './helpers.js'
import { inertRuntime, readyItem } from './fixtures.js'

// The plugin writes its warnings to the error stream; this file collects them.
collectStderr()

// Two hosts can open one store: the desktop app and a `dsh web` instance. Only
// one of them may move work on its own. These tests stand in for the second
// process with a process id that is not this one's, because "another process"
// is exactly what the lease has to tell apart from "the plugin applied twice".

function withStore(fn) {
  const dir = tempDir('dsh-workbench-lease-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    return fn({ db, dbPath, dir })
  } finally {
    try { db.close() } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true })
  }
}

function leaseOn(db, clock, overrides = {}) {
  return createProcessLease(db, {
    host: 'test-host',
    pid: 1000,
    alive: () => true,
    clock: () => clock.now,
    ...overrides,
  })
}

test('a free store is taken, and the holder keeps it while it renews', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const holder = leaseOn(db, clock, { pid: 1000 })
    const other = leaseOn(db, clock, { pid: 2000 })
    assert.equal(holder.acquire(), true)
    assert.equal(holder.state, 'active')
    assert.equal(other.acquire(), false)
    assert.equal(other.state, 'standby')
    assert.equal(other.info().holder.owner, holder.owner)
    assert.match(other.info().reason, /another process holds the lease/)

    // The holder renews past the expiry; the other one is still refused.
    clock.now += LEASE_TTL_MS + 1
    assert.equal(holder.renew(), true)
    assert.equal(other.acquire(), false)
    assert.equal(holder.info().mode, 'active')
  })
})

test('a holder whose process is gone is replaced at once', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const holder = leaseOn(db, clock, { pid: 1000 })
    assert.equal(holder.acquire(), true)
    // No process answers for that id any more: the lease is free, however
    // fresh it looks.
    const other = leaseOn(db, clock, { pid: 2000, alive: () => false })
    assert.equal(other.acquire(), true)
    assert.equal(holder.renew(), false)
    assert.equal(holder.state, 'standby')
    assert.match(holder.info().reason, /another process took the lease/)
  })
})

test('a lease that ran out is taken, unless its holder is only asleep', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    assert.equal(leaseOn(db, clock, { pid: 1000 }).acquire(), true)
    const other = leaseOn(db, clock, { pid: 2000 })

    // The machine slept: no timer fired, so the lease is past its expiry —
    // and its holder is alive, still running its stages.
    clock.now += LEASE_TTL_MS + 1
    assert.equal(other.acquire(), false)
    assert.match(other.info().reason, /has not renewed/)

    // The grace is bounded: a holder that never renews loses the lease.
    clock.now += LEASE_PID_GRACE_MS + 1
    assert.equal(other.acquire(), true)
  })
})

test('on another host only the expiry counts', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    assert.equal(leaseOn(db, clock, { pid: 1000 }).acquire(), true)
    // The same process id on another machine says nothing about this one.
    const elsewhere = leaseOn(db, clock, { pid: 1000, host: 'other-host' })
    assert.equal(elsewhere.acquire(), false)
    clock.now += LEASE_TTL_MS + 1
    assert.equal(elsewhere.acquire(), true)
  })
})

test('a newer instance in the same process takes over at once and the older one is told', () => {
  withStore(({ db, dbPath }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const lost = []
    const older = leaseOn(db, clock, { dbPath })
    older.start({ onLost: (why) => lost.push(why) })
    assert.equal(older.acquire(), true)

    // What a host does when it applies the plugin again: the same process,
    // the same store. The older instance cannot keep the lease against the
    // one that replaced it, and hears about it now — not one heartbeat later.
    const newer = leaseOn(db, clock, { dbPath })
    assert.equal(newer.acquire(), true, 'the newer instance owns the store')
    assert.equal(newer.state, 'active')
    assert.equal(older.state, 'standby')
    assert.equal(lost.length, 1)
    assert.equal(older.renew(), false)
    older.stop()
  })
})

test('releasing removes the holder row and nothing else', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const holder = leaseOn(db, clock, { pid: 1000 })
    const other = leaseOn(db, clock, { pid: 2000 })
    assert.equal(holder.acquire(), true)
    other.release()
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM process_lease').get().n, 1)
    holder.release()
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM process_lease').get().n, 0)
    assert.equal(other.acquire(), true)
  })
})

test('a store that cannot answer is not a lease', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const lease = leaseOn(db, clock)
    db.close()
    assert.equal(lease.acquire(), false)
    assert.equal(lease.state, 'standby')
    assert.match(lease.info().reason, /could not be read/)
  })
})

/**
 * A runtime that holds what it starts and never finishes on its own, so a
 * stage stays live until a test says otherwise.
 */
function holdingRuntime(name) {
  const held = new Set()
  return {
    name,
    available: true,
    reason: null,
    startAssignment: ({ assignment }) => {
      held.add(assignment.id)
      return { sessionId: `s-${assignment.id}` }
    },
    cancel: (assignmentId) => held.delete(assignmentId),
    pending: () => [...held],
  }
}

/** Two services on one store, each standing in for a process of its own. */
function twoProcesses(runtimeForA, runtimeForB = inertRuntime()) {
  const dir = tempDir('dsh-workbench-lease-')
  const dbPath = join(dir, 'workbench.sqlite')
  const first = openDatabase(dbPath)
  const second = openDatabase(dbPath)
  const a = createWorkbenchService({
    db: first,
    dbPath,
    rootPath: dir,
    registry: registryOf(runtimeForA),
    lease: { pid: 1111, alive: () => true },
  })
  const b = createWorkbenchService({
    db: second,
    dbPath,
    rootPath: dir,
    registry: registryOf(runtimeForB),
    lease: { pid: 2222, alive: () => true, heartbeatMs: 10 },
  })
  return {
    dir,
    a,
    b,
    close() {
      for (const service of [a, b]) {
        try { service.stopOwnership() } catch { /* never started */ }
        try { service.stopDispatcher() } catch { /* never started */ }
      }
      for (const db of [first, second]) {
        try { db.close() } catch { /* already closed */ }
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const refused = (reason) => (error) => error?.code === 'CONFLICT' && error?.details?.reason === reason

test('a second process on the same store reads and refuses to change it', () => {
  const runtime = holdingRuntime('holding')
  const held = runtime.pending
  const { a, b, close } = twoProcesses(runtime)
  try {
    assert.equal(a.processInfo().mode, 'active')
    assert.equal(b.processInfo().mode, 'standby')
    assert.equal(b.settings().process.mode, 'standby')

    const item = readyItem(a, { type: 'research', title: 'Owned by the first process' })
    a.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const run = a.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    a.dispatch({ limit: 10 })
    assert.equal(held().length, 1, 'the first process is running a stage')

    // Reading is what a standby instance is for.
    assert.equal(b.getWorkItem(item.id).workItem.title, item.title)
    assert.equal(b.overview().stats.workItems, 1)
    assert.equal(b.getRun(run.run.id).assignments.length, 1)

    // Changing is not: nothing this process would do on its own may happen.
    const input = { title: 'From the second process', objective: 'x', acceptanceCriteria: ['y'] }
    assert.throws(() => b.createWorkItem(input), refused('lease_held'))
    assert.throws(() => b.transition({ id: item.id, to: 'blocked', expectedRevision: item.revision }), refused('lease_held'))
    assert.throws(() => b.startRun({ workItemId: item.id }), refused('lease_held'))
    assert.throws(() => b.cancelRun({ runId: run.run.id }, 'human:local'), refused('lease_held'))
    assert.throws(() => b.sendCommand({ workItemId: item.id, body: 'stop' }), refused('lease_held'))
    assert.throws(() => b.dispatch({ limit: 10 }), refused('lease_held'))
    assert.throws(() => b.dispatchAsync({ limit: 10 }), refused('lease_held'))
    assert.throws(() => b.recover({ staleMs: 0 }), refused('lease_held'))
    assert.throws(() => b.startDispatcher({ intervalMs: 1000 }), refused('lease_held'))
    assert.throws(() => b.sweepWorkspaces(), refused('lease_held'))
    assert.throws(() => b.backup('human:local'), refused('lease_held'))
    assert.throws(() => b.fireTrigger({ id: 'trg_missing' }), refused('lease_held'))

    // The stage the first process is running was never touched: this is the
    // double dispatch the lease exists to stop.
    const detail = a.getRun(run.run.id)
    assert.equal(detail.assignments.length, 1)
    assert.equal(detail.assignments[0].status, 'running')
    assert.deepEqual(held(), [detail.assignments[0].id])
    assert.equal(b.dispatcherStatus().running, false)
  } finally {
    close()
  }
})

test('the owner going away lets the standby take over, recover and work', async () => {
  const runtime = holdingRuntime('first')
  const held = runtime.pending
  const second = holdingRuntime('second')
  const { a, b, close } = twoProcesses(runtime, second)
  try {
    const item = readyItem(a, { type: 'research', title: 'Left behind by the first process' })
    a.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const run = a.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    a.dispatch({ limit: 10 })
    const first = a.getRun(run.run.id).assignments[0]

    // The first process unloads. Its stage stops with it; the ledger still
    // says the assignment was running, which is what recovery is for.
    await a.shutdown()
    assert.equal(held().length, 0)
    assert.equal(b.processInfo().mode, 'standby', 'the lease is free, but nobody has looked yet')

    let tookOver = 0
    b.startOwnership({ onHeld: () => { tookOver += 1 } })
    for (let tick = 0; tick < 400 && tookOver === 0; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(tookOver, 1)
    assert.equal(b.processInfo().mode, 'active')

    const recovered = b.recover({ staleMs: 0 })
    assert.equal(recovered.recovered.length, 1)
    assert.equal(recovered.recovered[0].previous, first.id)
    b.dispatch({ limit: 10 })
    const detail = b.getRun(run.run.id)
    assert.equal(detail.assignments.length, 2)
    assert.equal(detail.assignments[0].status, 'lost')
    assert.equal(detail.assignments[1].status, 'running')
    assert.deepEqual(second.pending(), [detail.assignments[1].id])

    // And it is a full workbench again.
    assert.ok(b.createWorkItem({ title: 'From the new owner', objective: 'x', acceptanceCriteria: ['y'] }).id)
  } finally {
    close()
  }
})

test('a plugin applied again in the same process takes the store from the first', () => {
  const dir = tempDir('dsh-workbench-lease-')
  const disposers = []
  const ctx = () => ({
    effect: (fn) => { disposers.push(fn()) },
    inject: () => {},
    get: () => undefined,
    logger: { info: () => {}, warn: () => {} },
  })
  try {
    const first = apply(ctx(), { dbPath: join(dir, 'workbench.sqlite'), rootPath: dir, dispatcherIntervalMs: 60_000 })
    assert.equal(first.service.processInfo().mode, 'active')
    const second = apply(ctx(), { dbPath: join(dir, 'workbench.sqlite'), rootPath: dir, dispatcherIntervalMs: 60_000 })
    assert.equal(second.service.processInfo().mode, 'active')
    // The older instance stands down at once: its dispatcher, if it had
    // started, must not go on beside the new one's.
    assert.equal(first.service.processInfo().mode, 'standby')
    assert.equal(first.service.dispatcherStatus().running, false)
    assert.throws(() => first.service.backup('human:local'), refused('lease_held'))
  } finally {
    for (const dispose of disposers) dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the lease can be turned off by a caller that owns its store alone', () => {
  const dir = tempDir('dsh-workbench-lease-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    const service = createWorkbenchService({
      db,
      dbPath,
      rootPath: dir,
      registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      lease: false,
    })
    assert.equal(service.processInfo().mode, 'active')
    assert.ok(readyItem(service).id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM process_lease').get().n, 0)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a process whose store file was replaced does not become its owner', () => {
  withStore(({ db, dbPath }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const holder = leaseOn(db, clock, { pid: 1000, dbPath })
    const other = leaseOn(db, clock, { pid: 2000, dbPath })
    assert.equal(holder.acquire(), true)
    assert.equal(other.acquire(), false)

    // The holder goes away, and the file at the path is replaced by another
    // one: a restore that found no lease to hold it back. The standby's
    // connection is still on the file that was moved aside.
    holder.release()
    const copy = `${dbPath}.copy`
    copyFileSync(dbPath, copy)
    renameSync(copy, dbPath)

    assert.equal(other.acquire(), false, 'taking the lease would make this process the owner of the old file')
    assert.equal(other.state, 'standby')
    assert.match(other.info().reason, /store file was replaced/)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM process_lease').get().n, 0, 'nothing was written to it')
  })
})

test('a process that lost the lease writes nothing, whatever it was in the middle of', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    // Two leases on one connection stand in for two processes: the last one
    // made is the one whose fence this connection carries.
    let holderAlive = true
    const taker = leaseOn(db, clock, { pid: 2000, alive: (pid) => (pid === 1000 ? holderAlive : true) })
    const holder = leaseOn(db, clock, { pid: 1000, alive: () => true })
    assert.equal(holder.acquire(), true)
    assert.equal(taker.acquire(), false, 'the holder is alive')

    // The holder's process is gone as far as the other one can tell, and it
    // takes the lease. The holder has not looked yet: it still believes it owns
    // the store, and is in the middle of a write.
    holderAlive = false
    assert.equal(taker.acquire(), true)
    db.exec('CREATE TABLE probe (n INTEGER)')
    assert.throws(
      () => transaction(db, () => {
        db.prepare('INSERT INTO probe (n) VALUES (1)').run()
      }),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'lease_lost',
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM probe').get().n, 0, 'nothing was written')
    assert.equal(holder.state, 'standby')
    assert.match(holder.info().reason, /another process took the lease/)
  })
})

test('a lease that cannot be renewed for a lease period stands down', () => {
  withStore(({ db }) => {
    const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') }
    const lease = leaseOn(db, clock, { pid: 1000 })
    assert.equal(lease.acquire(), true)
    db.close()
    // The store cannot answer. One failed renewal is not a verdict.
    clock.now += LEASE_TTL_MS / 2
    assert.equal(lease.renew(), true)
    assert.equal(lease.state, 'active')
    // A lease period of silence is: the process can no longer say it holds
    // the lease, and stands down rather than write beside whoever takes it.
    clock.now += LEASE_TTL_MS
    assert.equal(lease.renew(), false)
    assert.equal(lease.state, 'standby')
    assert.match(lease.info().reason, /could not be reached to renew the lease/)
  })
})
