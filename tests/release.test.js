import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { openDatabase, storeHealth } from '../src/persistence/db.js'
import { SCHEMA_VERSION } from '../src/persistence/migrations.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { apply } from '../index.js'
import { startApi, apiJson, registryOf } from './helpers.js'
import { readyItem } from './fixtures.js'

/** The error code a call fails with, or null when it does not fail. */
const codeOf = (fn) => {
  try {
    fn()
    return null
  } catch (error) {
    return error.code
  }
}

test('a backup is a complete, readable database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-backup-'))
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    const item = readyItem(service, { title: 'Back up the store' })
    assert.ok(item.id)

    assert.deepEqual(service.integrity(), { ok: true, result: 'ok' })
    const backup = service.backup()
    assert.ok(statSync(backup.path).size > 0)
    assert.match(backup.path, /workbench[/\\]backups[/\\]workbench-.*\.sqlite$/)

    const copy = openDatabase(backup.path)
    try {
      const rows = copy.prepare('SELECT COUNT(*) AS n FROM work_item').get()
      assert.equal(Number(rows.n), 1)
      const events = copy.prepare("SELECT COUNT(*) AS n FROM domain_event WHERE type = 'workspace.backed_up'").get()
      // The backup event is written after the snapshot, so it is only in the live DB.
      assert.equal(Number(events.n), 0)
      const version = copy.prepare('PRAGMA user_version').get()
      // A backup that is not at the current version cannot be restored into
      // this plugin without a migration, so the number is part of the contract.
      assert.equal(Number(Object.values(version)[0]), SCHEMA_VERSION)
    } finally {
      copy.close()
    }

    const settings = service.settings()
    assert.equal(settings.runtime.selected, 'local')
    assert.equal(settings.workflows, 6)
    assert.equal(settings.stats.workItems, 1)
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runs, approvals and verifications survive a process restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-restart-'))
  const dbPath = join(dir, 'workbench.sqlite')
  const makeService = () => {
    const db = openDatabase(dbPath)
    const service = createWorkbenchService({
      db,
      dbPath,
      rootPath: dir,
      registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    return { db, service }
  }

  let id
  let runId
  {
    const { db, service } = makeService()
    try {
      const item = readyItem(service, { title: 'Publish the launch note', type: 'document' })
      id = item.id
      service.transition({ id, to: 'queued', expectedRevision: item.revision })
      for (let i = 0; i < 30; i += 1) {
        if (service.dispatch().claimed === 0) break
      }
      runId = service.getWorkItem(id).runs[0].id
      assert.equal(service.getWorkItem(id).workItem.status, 'awaiting_input')
    } finally {
      db.close()
    }
  }

  {
    const { db, service } = makeService()
    try {
      const detail = service.getWorkItem(id)
      assert.equal(detail.workItem.status, 'awaiting_input')
      assert.equal(detail.runs[0].id, runId)
      assert.equal(detail.runs[0].status, 'waiting_approval')
      assert.equal(detail.approvals.length, 1)
      assert.equal(detail.approvals[0].status, 'pending')
      const { approval } = service.decideApproval(
        { id: detail.approvals[0].id, decision: 'approved', execute: true },
        'human:tester',
      )
      assert.ok(approval.consumedAt)
      assert.equal(service.getWorkItem(id).workItem.status, 'awaiting_review')
      assert.ok(service.getWorkItem(id).verifications.length > 0)
    } finally {
      db.close()
    }
  }

  rmSync(dir, { recursive: true, force: true })
})

test('backups never collide, and only the newest ten are kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-keep-'))
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    const taken = []
    for (let i = 0; i < 12; i += 1) taken.push(service.backup())

    // Two backups taken inside the same millisecond used to be one file.
    assert.equal(new Set(taken.map((backup) => backup.path)).size, 12)
    assert.match(taken[0].path, /workbench-\d{4}-\d{2}-\d{2}T[\d-]+\.\d{3}Z-\d+-\d{4}\.sqlite$/)
    assert.deepEqual(taken.map((backup) => backup.pruned), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1])

    const onDisk = readdirSync(join(dir, 'workbench', 'backups')).sort()
    assert.equal(onDisk.length, 10)
    assert.equal(onDisk.includes(basename(taken[0].path)), false)
    assert.equal(onDisk.includes(basename(taken[1].path)), false)
    assert.equal(onDisk.includes(basename(taken[11].path)), true)

    const listed = service.listBackups()
    assert.equal(listed.length, 10)
    assert.equal(listed[0].name, basename(taken[11].path), 'newest first')
    assert.ok(listed[0].size > 0)
    assert.ok(listed[0].createdAt)
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a restore is staged, and the next open of the store is the backup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-restore-'))
  const dbPath = join(dir, 'workbench.sqlite')
  const open = () => {
    const db = openDatabase(dbPath)
    return {
      db,
      service: createWorkbenchService({
        db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      }),
    }
  }

  let backupName = null
  {
    const { db, service } = open()
    try {
      readyItem(service, { title: 'Kept by the backup' })
      backupName = basename(service.backup().path)
      readyItem(service, { title: 'Only in the store that is replaced' })

      assert.equal(codeOf(() => service.restore({ name: '../workbench.sqlite' })), 'VALIDATION')
      assert.equal(
        codeOf(() => service.restore({ name: 'workbench-2026-01-01T00-00-00.000Z-1-0001.sqlite' })),
        'CONFLICT',
      )
      assert.equal(codeOf(() => service.restore({ name: backupName }, 'agent:one')), 'FORBIDDEN')
      // A file with a backup's name that is not a database at all.
      const garbage = 'workbench-2026-01-02T00-00-00.000Z-1-0001.sqlite'
      writeFileSync(join(dir, 'workbench', 'backups', garbage), 'plain text'.repeat(500))
      assert.equal(codeOf(() => service.restore({ name: garbage })), 'CONFLICT')

      const staged = service.restore({ name: backupName })
      assert.equal(staged.staged, true)
      assert.equal(staged.restartRequired, true)
      assert.equal(staged.schemaVersion, SCHEMA_VERSION)
      assert.equal(existsSync(`${dbPath}.restore`), true)
      // Staging changes nothing about the store that is still open.
      assert.equal(service.listWorkItems().length, 2)
    } finally {
      db.close()
    }
  }

  {
    const db = openDatabase(dbPath)
    try {
      const health = storeHealth(db)
      assert.equal(health.ok, true)
      assert.equal(health.restore.applied, true)
      assert.equal(existsSync(`${dbPath}.restore`), false)
      assert.equal(existsSync(`${dbPath}.restore.applying`), false)

      const service = createWorkbenchService({
        db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      })
      assert.deepEqual(service.listWorkItems().map((item) => item.title), ['Kept by the backup'])

      // The store that was replaced is kept beside the new one, not deleted.
      const replaced = readdirSync(dir).filter((name) => name.startsWith('workbench.sqlite.replaced-'))
      assert.equal(replaced.length, 1)
      const old = new DatabaseSync(join(dir, replaced[0]), { readOnly: true })
      try {
        assert.equal(Number(old.prepare('SELECT COUNT(*) AS n FROM work_item').get().n), 2)
      } finally {
        old.close()
      }

      assert.equal(service.listBackups().some((backup) => backup.name === backupName), true)
    } finally {
      db.close()
    }
  }

  rmSync(dir, { recursive: true, force: true })
})

test('a store that is not a database still loads the plugin, and only recovery answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-corrupt-'))
  const dbPath = join(dir, 'workbench.sqlite')
  writeFileSync(dbPath, 'this was never a database\n'.repeat(400))

  // A backup from a healthy store, put where the broken one looks for it.
  const healthy = mkdtempSync(join(tmpdir(), 'dsh-workbench-healthy-'))
  const healthyPath = join(healthy, 'workbench.sqlite')
  const healthyDb = openDatabase(healthyPath)
  const healthyService = createWorkbenchService({
    db: healthyDb, dbPath: healthyPath, rootPath: healthy, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
  })
  readyItem(healthyService, { title: 'Survives the corruption' })
  const backupName = basename(healthyService.backup().path)
  healthyDb.close()
  mkdirSync(join(dir, 'workbench', 'backups'), { recursive: true })
  copyFileSync(join(healthy, 'workbench', 'backups', backupName), join(dir, 'workbench', 'backups', backupName))
  rmSync(healthy, { recursive: true, force: true })

  const warnings = []
  const ctx = {
    effect: () => {},
    inject: () => {},
    get: () => undefined,
    logger: { info: () => {}, warn: (message) => warnings.push(message) },
  }
  const applied = apply(ctx, { dbPath, rootPath: dir, dispatcherIntervalMs: 60_000 })
  try {
    assert.equal(applied.service, null, 'the plugin loaded without a service')
    assert.ok(warnings.some((message) => /could not be opened/.test(message)))

    const slot = globalThis[Symbol.for('dsh.workbench.live')]
    assert.equal(slot.service, null)
    assert.equal(slot.recovery.integrity().ok, false)

    const api = await startApi(() => slot.service, { getRecovery: () => slot.recovery })
    try {
      const overview = await apiJson(api.base, '/queries/overview')
      assert.equal(overview.status, 503)
      assert.equal(overview.body.error.code, 'STORE_UNAVAILABLE')

      const health = await apiJson(api.base, '/health')
      assert.equal(health.status, 200)
      assert.equal(health.body.value.store.ok, false)

      const integrity = await apiJson(api.base, '/queries/integrity')
      assert.equal(integrity.status, 200)
      assert.equal(integrity.body.value.ok, false)

      const backups = await apiJson(api.base, '/queries/backups')
      assert.equal(backups.status, 200)
      assert.deepEqual(backups.body.value.map((backup) => backup.name), [backupName])

      const write = await apiJson(api.base, '/commands/transition', {
        method: 'POST', body: { id: 'wi_missing', to: 'ready' },
      })
      assert.equal(write.status, 503)

      const refused = await apiJson(api.base, '/commands/restore', {
        method: 'POST', body: { name: backupName }, headers: { 'x-workbench-actor': 'agent:one' },
      })
      assert.equal(refused.status, 403)

      const staged = await apiJson(api.base, '/commands/restore', {
        method: 'POST', body: { name: backupName },
      })
      assert.equal(staged.status, 200)
      assert.equal(staged.body.value.staged, true)
    } finally {
      await api.close()
    }
  } finally {
    try { applied.db?.close() } catch { /* noop */ }
  }

  // The restart: the marker is honoured, and the backup is the store.
  const db = openDatabase(dbPath)
  try {
    const health = storeHealth(db)
    assert.equal(health.ok, true)
    assert.equal(health.restore.applied, true)
    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    assert.deepEqual(service.listWorkItems().map((item) => item.title), ['Survives the corruption'])
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('delivered and skipped outbox rows are forgotten after 30 days; pending and failed rows stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-outbox-'))
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    const daysFromNow = (days) => new Date(Date.now() + days * 86_400_000).toISOString()
    const insert = db.prepare(`
      INSERT INTO outbox_message
        (id, event_id, kind, payload_json, status, attempts, next_attempt_at, idempotency_key, created_at, updated_at, completed_at)
      VALUES (?, ?, 'run.dispatch', '{}', ?, 1, ?, ?, ?, ?, ?)
    `)
    const row = (id, status, finishedDaysAgo) => {
      const finished = status === 'dispatched' || status === 'skipped' ? daysFromNow(-finishedDaysAgo) : null
      insert.run(
        id, `ev_${id}`, status, daysFromNow(1), `key_${id}`,
        daysFromNow(-60), finished ?? daysFromNow(-60), finished,
      )
    }
    row('ob_old_dispatched', 'dispatched', 40)
    row('ob_old_skipped', 'skipped', 40)
    row('ob_recent_dispatched', 'dispatched', 2)
    row('ob_pending', 'pending', 0)
    row('ob_failed', 'failed', 0)

    const remaining = () => service.listOutbox(100).map((message) => message.id).sort()
    assert.equal(remaining().length, 5)

    const pruned = service.pruneOutbox()
    assert.equal(pruned.deleted, 2)
    assert.match(pruned.before, /^\d{4}-\d{2}-\d{2}T/)
    assert.deepEqual(remaining(), ['ob_failed', 'ob_pending', 'ob_recent_dispatched'])

    assert.equal(codeOf(() => service.pruneOutbox({ retentionDays: 0 })), 'VALIDATION')
    assert.equal(codeOf(() => service.pruneOutbox({ retentionDays: 5000 })), 'VALIDATION')

    assert.equal(service.pruneOutbox({ retentionDays: 1 }).deleted, 1)
    assert.deepEqual(remaining(), ['ob_failed', 'ob_pending'])

    // The dispatcher tick does the same, once an hour, without being asked.
    row('ob_tick_dispatched', 'dispatched', 45)
    assert.equal(service.dispatch().claimed, 0)
    assert.deepEqual(remaining(), ['ob_failed', 'ob_pending'])
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})
