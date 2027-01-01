import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { openDatabase, storeHealth } from '../src/persistence/db.js'
import { SCHEMA_VERSION } from '../src/persistence/migrations.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { apply } from '../index.js'
import { collectStderr, tempDir,  makeWorkbench, startApi, apiJson, registryOf } from './helpers.js'
import { readyItem } from './fixtures.js'

// The plugin writes its warnings to the error stream; this file collects them.
collectStderr()

/** The error code a call fails with, or null when it does not fail. */
const codeOf = (fn) => {
  try {
    fn()
    return null
  } catch (error) {
    return error.code
  }
}

test('the bundle a host loads by default gives a stage no command tool', () => {
  // A stage's `bash` was measured not to stay inside its worktree
  // (docs/evidence/host-capability-probe.md §6). An operator who accepts
  // that grants it in the plugin config; the bundle does not.
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const shell = patch.match(/^\s*shellTools:\s*\[([^\]]*)\]/m)
  assert.ok(shell, 'the bundle config names shellTools')
  assert.equal(shell[1].trim(), '', 'no command tool is granted by default')
  const writable = patch.match(/^\s*writableTools:\s*\[([^\]]*)\]/m)
  assert.ok(writable, 'the bundle config names writableTools')
  assert.ok(!/(^|[\s,])bash([\s,]|$)/.test(writable[1]), 'bash is not one of the write tools')
})

test('a backup is a complete, readable database', () => {
  const dir = tempDir('dsh-workbench-backup-')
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
    assert.equal(settings.workflows, 7)
    assert.equal(settings.stats.workItems, 1)
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runs, approvals and verifications survive a process restart', async () => {
  const dir = tempDir('dsh-workbench-restart-')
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
      const { approval } = await service.decideApproval(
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

test("backups never collide; a person's backups are kept, the workbench's own rotate", () => {
  const dir = tempDir('dsh-workbench-keep-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    const manual = []
    for (let i = 0; i < 12; i += 1) manual.push(service.backup())

    // Two backups taken inside the same millisecond used to be one file.
    assert.equal(new Set(manual.map((backup) => backup.path)).size, 12)
    assert.match(manual[0].path, /workbench-\d{4}-\d{2}-\d{2}T[\d-]+\.\d{3}Z-\d+-\d{4}\.sqlite$/)
    assert.deepEqual(manual.map((backup) => backup.pruned), new Array(12).fill(0))

    // The scheduled ones are a safety net, and a net only needs the last ten.
    const scheduled = []
    for (let i = 0; i < 12; i += 1) {
      const outcome = service.autoBackup({ maxAgeMs: 0 })
      assert.equal(outcome.taken, true)
      scheduled.push(outcome.backup)
    }
    assert.deepEqual(scheduled.map((backup) => backup.pruned), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1])

    // Twelve a person asked for and ten of the workbench's own; each backup's
    // files live in a directory of their own, under `files`.
    const onDisk = readdirSync(join(dir, 'workbench', 'backups')).filter((name) => name.endsWith('.sqlite')).sort()
    assert.equal(onDisk.length, 22)
    assert.equal(readdirSync(join(dir, 'workbench', 'backups', 'files')).length, 22)
    assert.equal(onDisk.includes(basename(manual[0].path)), true)
    assert.equal(onDisk.includes(basename(scheduled[0].path)), false)
    assert.equal(onDisk.includes(basename(scheduled[1].path)), false)
    assert.equal(onDisk.includes(basename(scheduled[11].path)), true)

    const listed = service.listBackups()
    assert.equal(listed.length, 22)
    assert.equal(listed[0].name, basename(scheduled[11].path), 'newest first')
    assert.ok(listed[0].size > 0)
    assert.ok(listed[0].createdAt)
    assert.equal(listed[0].kind, 'scheduled')
    assert.equal(listed[listed.length - 1].kind, 'manual')
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the workbench backs up a store whose newest backup is more than a day old, and only then', () => {
  const dir = tempDir('dsh-workbench-due-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    readyItem(service, { title: 'A task worth keeping' })

    // A store with no backup at all is due at once.
    const first = service.autoBackup()
    assert.equal(first.taken, true)
    assert.equal(first.backup.kind, 'scheduled')
    assert.equal(first.backup.filesError, null)
    assert.equal(service.listBackups().length, 1)

    assert.deepEqual(service.autoBackup(), { taken: false, reason: 'recent', newest: first.backup.name })

    // A backup taken by hand is a backup: it holds the next one off just the same.
    const byHand = service.backup()
    assert.equal(byHand.kind, 'manual')
    assert.deepEqual(service.autoBackup(), { taken: false, reason: 'recent', newest: byHand.name })

    // A day and an hour later the newest one is too old to count.
    const due = service.autoBackup({ now: Date.now() + 25 * 60 * 60_000 })
    assert.equal(due.taken, true)
    assert.equal(service.listBackups().length, 3)
    assert.deepEqual(service.listBackups().map((backup) => backup.kind), ['scheduled', 'manual', 'scheduled'])

    // A backup that cannot be taken is an answer, not a failure of the caller.
    rmSync(join(dir, 'workbench', 'backups'), { recursive: true, force: true })
    writeFileSync(join(dir, 'workbench', 'backups'), 'not a directory')
    const failed = service.autoBackup()
    assert.equal(failed.taken, false)
    assert.equal(failed.reason, 'failed')
    assert.ok(failed.detail)
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a backup carries the deliverable files, and a restore puts back a body that was deleted', async () => {
  const dir = tempDir('dsh-workbench-files-')
  const dbPath = join(dir, 'workbench.sqlite')
  const open = () => {
    const db = openDatabase(dbPath, { rootPath: dir })
    return {
      db,
      service: createWorkbenchService({
        db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      }),
    }
  }

  let artifactId = null
  let itemId = null
  let body = null
  {
    const { db, service } = open()
    try {
      const item = readyItem(service, { title: 'Produce a deliverable' })
      itemId = item.id
      service.attachFile({
        workItemId: item.id,
        name: 'brief.md',
        contentBase64: Buffer.from('# brief\n').toString('base64'),
      }, 'human:local')
      service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
      for (let i = 0; i < 30; i += 1) {
        if (service.dispatch({ limit: 25 }).claimed === 0) break
      }

      const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
      assert.ok(primary, 'the run produced a deliverable')
      artifactId = primary.id
      const before = service.artifactContent({ id: artifactId })
      assert.equal(before.available, true)
      body = before.content

      const backup = service.backup()
      assert.equal(backup.filesError, null)
      // The deliverable, the receipts beside it, and the attachment handed to the task.
      assert.ok(backup.files.count >= 3, `expected the backup to carry files, got ${backup.files.count}`)
      assert.ok(backup.files.bytes > 0)
      assert.equal(existsSync(join(dir, 'workbench', 'backups', 'files', backup.name, 'manifest.json')), true)
      const listed = service.listBackups()
      assert.equal(listed[0].kind, 'manual')
      assert.deepEqual(listed[0].files, backup.files)

      // The body is gone from the store, as a failed disk or a stray `rm` leaves it.
      rmSync(join(dir, 'workbench', 'artifacts', primary.contentPath))
      rmSync(join(dir, 'workbench', 'attachments', item.id), { recursive: true, force: true })
      assert.equal(service.artifactContent({ id: artifactId }).available, false)

      const staged = service.restore({ name: backup.name })
      assert.equal(staged.staged, true)
      assert.ok(staged.safetyBackup)
    } finally {
      // The owner ends here: at the next start nothing holds the lease, so the
      // marker is carried out.
      await service.shutdown()
      db.close()
    }
  }

  {
    const { db, service } = open()
    try {
      const health = storeHealth(db)
      assert.equal(health.restore.applied, true)
      assert.ok(health.restore.files.artifacts >= 1)
      assert.equal(health.restore.files.attachments, 1)

      const after = service.artifactContent({ id: artifactId })
      assert.equal(after.available, true)
      assert.equal(after.content, body)
      assert.equal(readFileSync(join(dir, 'workbench', 'attachments', itemId, 'brief.md'), 'utf8'), '# brief\n')

      // What the restore replaced was kept, as a backup of its own.
      const kinds = service.listBackups().map((backup) => backup.kind)
      assert.equal(kinds.filter((kind) => kind === 'before-restore').length, 1)
    } finally {
      db.close()
    }
  }

  rmSync(dir, { recursive: true, force: true })
})

test('a restore is staged, and the next open of the store is the backup', async () => {
  const dir = tempDir('dsh-workbench-restore-')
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
      // The pending restore can be read back and called off; canceling removes
      // the marker and leaves the current store the one the next open uses.
      const pending = service.restoreStatus().staged
      assert.equal(pending.name, backupName)
      assert.equal(pending.stagedAt, staged.stagedAt)
      assert.equal(pending.applying, false)
      assert.equal(codeOf(() => service.cancelRestore({}, 'agent:one')), 'FORBIDDEN')
      const canceled = service.cancelRestore({})
      assert.equal(canceled.canceled, true)
      assert.equal(canceled.name, backupName)
      assert.equal(service.restoreStatus().staged, null)
      assert.equal(existsSync(`${dbPath}.restore`), false)
      assert.equal(codeOf(() => service.cancelRestore({})), 'CONFLICT')
      // Stage it again for the restart that follows.
      const restaged = service.restore({ name: backupName })
      assert.equal(restaged.staged, true)
      assert.equal(service.restoreStatus().staged.name, backupName)
      const events = service.listEvents('ws_default')
      assert.ok(events.some((entry) => entry.type === 'workspace.restore_canceled'
        && entry.payload?.name === backupName), 'the cancellation is recorded in the log')
    } finally {
      // The owner ends here: at the next start nothing holds the lease, so the
      // marker is carried out.
      await service.shutdown()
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

/** A store, a service that owns it, a backup, and a restore staged on it. */
function stagedStore(prefix, lease = {}) {
  const dir = tempDir(prefix)
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  const service = createWorkbenchService({
    db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })), lease,
  })
  readyItem(service, { title: 'Kept by the backup' })
  const backupName = basename(service.backup().path)
  readyItem(service, { title: 'Written after the backup' })
  assert.equal(service.restore({ name: backupName }).staged, true)
  return { dir, dbPath, db, service, backupName, marker: readFileSync(`${dbPath}.restore`, 'utf8') }
}

/** Nothing was moved aside, nothing was started, and the marker says what it said. */
function assertNothingHappened({ dir, dbPath, db, marker }) {
  assert.equal(readFileSync(`${dbPath}.restore`, 'utf8'), marker)
  assert.equal(existsSync(`${dbPath}.restore.applying`), false)
  assert.equal(existsSync(`${dbPath}.restoring`), false)
  assert.equal(readdirSync(dir).filter((name) => name.startsWith('workbench.sqlite.replaced-')).length, 0)
  assert.equal(existsSync(`${dbPath}-wal`), true)
  assert.equal(existsSync(`${dbPath}-shm`), true)
  assert.deepEqual(
    db.prepare('SELECT title FROM work_item ORDER BY title').all().map((row) => row.title),
    ['Kept by the backup', 'Written after the backup'],
  )
}

test('a staged restore waits while another process still owns the store', async () => {
  // The desktop app owns the store and a person stages a restore; `dsh web`
  // is then started on the same store. The second process opens the store
  // before it learns that it may not change it, so it must find nothing to
  // undo: moving the live file aside here loses everything written after the
  // marker.
  const store = stagedStore('dsh-workbench-defer-', { pid: process.ppid })
  const { dir, dbPath, db, service } = store
  try {
    assert.equal(service.processInfo().mode, 'active')

    const second = openDatabase(dbPath)
    try {
      const health = storeHealth(second)
      assert.equal(health.restore.deferred, true)
      assert.match(health.restore.reason, /another process holds the lease/)
      assert.equal(health.restore.applied, undefined)
      assert.equal(health.restore.failed, undefined)
    } finally {
      second.close()
    }
    assertNothingHappened(store)

    // The owner's next real start is the one that carries the restore out.
    await service.shutdown()
    db.close()
    const restarted = openDatabase(dbPath)
    try {
      assert.equal(storeHealth(restarted).restore.applied, true)
      const restartedService = createWorkbenchService({
        db: restarted, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      })
      assert.deepEqual(restartedService.listWorkItems().map((item) => item.title), ['Kept by the backup'])
    } finally {
      restarted.close()
    }
  } finally {
    try { db.close() } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a staged restore waits while this process still has the store open', () => {
  // The host applied the bundle again: the same process, a second connection,
  // and the first one still writing. The person was told a restart is needed,
  // and a reload is not a restart.
  const store = stagedStore('dsh-workbench-reload-')
  const { dir, dbPath, db } = store
  try {
    const second = openDatabase(dbPath)
    try {
      const health = storeHealth(second)
      assert.equal(health.ok, true)
      assert.equal(health.restore.deferred, true)
      assert.match(health.restore.reason, /this process still has the store open/)
      assert.equal(health.restore.applied, undefined)
    } finally {
      second.close()
    }
    assertNothingHappened(store)
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a staged restore waits while this process still has the store open, lease or no lease', () => {
  // The plugin was unloaded and the host applied the bundle again. The lease
  // was released on unload; the connection was not closed, because the host's
  // surviving handler still answers through it. Nothing in the store says
  // "this process" any more, and the connection is still writing.
  const store = stagedStore('dsh-workbench-released-', false)
  const { dir, dbPath, db } = store
  try {
    const second = openDatabase(dbPath)
    try {
      const health = storeHealth(second)
      assert.equal(health.ok, true)
      assert.equal(health.restore.deferred, true)
      assert.match(health.restore.reason, /this process still has the store open/)
      assert.equal(health.restore.applied, undefined)
    } finally {
      second.close()
    }
    assertNothingHappened(store)

    // With nothing open on the store any more, the next start carries it out.
    db.close()
    const restarted = openDatabase(dbPath)
    try {
      assert.equal(storeHealth(restarted).restore.applied, true)
    } finally {
      restarted.close()
    }
  } finally {
    try { db.close() } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a marker with no lease on the store is applied, as it always was', () => {
  const dir = tempDir('dsh-workbench-freelease-')
  const dbPath = join(dir, 'workbench.sqlite')
  let backupName = null
  {
    const db = openDatabase(dbPath)
    try {
      const service = createWorkbenchService({
        db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
        // A caller that owns its store alone never takes a lease, so there is
        // no row to hold the restore back.
        lease: false,
      })
      readyItem(service, { title: 'Kept by the backup' })
      backupName = basename(service.backup().path)
      readyItem(service, { title: 'Only in the store that is replaced' })
      assert.equal(service.restore({ name: backupName }).staged, true)
    } finally {
      db.close()
    }
  }

  const db = openDatabase(dbPath)
  try {
    const health = storeHealth(db)
    assert.equal(health.ok, true)
    assert.equal(health.restore.applied, true)
    assert.equal(health.restore.deferred, undefined)
    assert.equal(existsSync(`${dbPath}.restore`), false)

    // The store that was replaced is one file, with no log beside it: reading
    // the lease must leave nothing behind for the swap to carry over.
    assert.equal(readdirSync(dir).filter((name) => name.startsWith('workbench.sqlite.replaced-')).length, 1)

    const service = createWorkbenchService({
      db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    })
    assert.deepEqual(service.listWorkItems().map((item) => item.title), ['Kept by the backup'])
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a store whose restore is deferred is a healthy store, and a second process may read it', () => {
  const store = stagedStore('dsh-workbench-deferred-', { pid: process.ppid })
  const { dir, dbPath, db } = store
  try {
    const second = openDatabase(dbPath)
    try {
      // Nothing is wrong with this store: it is only not the store the marker
      // names yet, so the second process reads it and stands by.
      assert.deepEqual(storeHealth(second), {
        ok: true,
        result: 'ok',
        checkedAt: storeHealth(second).checkedAt,
        restore: { deferred: true, reason: 'another process holds the lease' },
      })
      const reader = createWorkbenchService({
        db: second, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      })
      assert.equal(reader.processInfo().mode, 'standby')
      assert.deepEqual(reader.listWorkItems().map((item) => item.title), ['Kept by the backup', 'Written after the backup'])
      assert.equal(codeOf(() => reader.createWorkItem({ title: 'x', objective: 'y', acceptanceCriteria: ['z'] })), 'CONFLICT')
      // The marker is still pending, and still says which backup it names.
      assert.equal(reader.restoreStatus().staged.name, store.backupName)
    } finally {
      second.close()
    }
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a store that is not a database still loads the plugin, and only recovery answers', async () => {
  const dir = tempDir('dsh-workbench-corrupt-')
  const dbPath = join(dir, 'workbench.sqlite')
  writeFileSync(dbPath, 'this was never a database\n'.repeat(400))

  // A backup from a healthy store, put where the broken one looks for it.
  const healthy = tempDir('dsh-workbench-healthy-')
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

      const statusBefore = await apiJson(api.base, '/queries/restore')
      assert.equal(statusBefore.status, 200)
      assert.equal(statusBefore.body.value.staged, null)

      const write = await apiJson(api.base, '/commands/transition', {
        method: 'POST', body: { id: 'wi_missing', to: 'ready' },
      })
      assert.equal(write.status, 503)

      const prune = await apiJson(api.base, '/commands/prune-outbox', {
        method: 'POST', body: {},
      })
      assert.equal(prune.status, 503)
      assert.equal(prune.body.error.code, 'STORE_UNAVAILABLE')

      const refused = await apiJson(api.base, '/commands/restore', {
        method: 'POST', body: { name: backupName }, headers: { 'x-workbench-actor': 'agent:one' },
      })
      assert.equal(refused.status, 403)

      const staged = await apiJson(api.base, '/commands/restore', {
        method: 'POST', body: { name: backupName },
      })
      assert.equal(staged.status, 200)
      assert.equal(staged.body.value.staged, true)

      const statusStaged = await apiJson(api.base, '/queries/restore')
      assert.equal(statusStaged.status, 200)
      assert.equal(statusStaged.body.value.staged.name, backupName)

      const cancelRefused = await apiJson(api.base, '/commands/cancel-restore', {
        method: 'POST', body: {}, headers: { 'x-workbench-actor': 'agent:one' },
      })
      assert.equal(cancelRefused.status, 403)
      const canceled = await apiJson(api.base, '/commands/cancel-restore', {
        method: 'POST', body: {},
      })
      assert.equal(canceled.status, 200)
      assert.equal(canceled.body.value.canceled, true)
      assert.equal(canceled.body.value.name, backupName)
      const statusCanceled = await apiJson(api.base, '/queries/restore')
      assert.equal(statusCanceled.status, 200)
      assert.equal(statusCanceled.body.value.staged, null)
      const cancelNothing = await apiJson(api.base, '/commands/cancel-restore', {
        method: 'POST', body: {},
      })
      assert.equal(cancelNothing.status, 409)

      // Stage again so the restart below still applies the backup.
      const stagedAgain = await apiJson(api.base, '/commands/restore', {
        method: 'POST', body: { name: backupName },
      })
      assert.equal(stagedAgain.status, 200)
      assert.equal(stagedAgain.body.value.staged, true)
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
  const dir = tempDir('dsh-workbench-outbox-')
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
    assert.equal(codeOf(() => service.pruneOutbox({}, 'agent:one')), 'FORBIDDEN')
    assert.equal(remaining().length, 5, 'a refused prune changes nothing')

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

test('the prune-outbox route prunes finished rows for a person and refuses an agent', async () => {
  const wb = makeWorkbench()
  try {
    const daysFromNow = (days) => new Date(Date.now() + days * 86_400_000).toISOString()
    const insert = wb.db.prepare(`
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
    row('ob_recent_dispatched', 'dispatched', 2)
    row('ob_pending', 'pending', 0)
    const remaining = () => wb.service.listOutbox(100).map((message) => message.id).sort()

    const api = await startApi(wb.service)
    try {
      const refused = await apiJson(api.base, '/commands/prune-outbox', {
        method: 'POST', headers: { 'x-workbench-actor': 'agent:model' }, body: {},
      })
      assert.equal(refused.status, 403)
      assert.equal(refused.body.error.code, 'FORBIDDEN')
      assert.deepEqual(remaining(), ['ob_old_dispatched', 'ob_pending', 'ob_recent_dispatched'])

      const invalid = await apiJson(api.base, '/commands/prune-outbox', {
        method: 'POST', body: { retentionDays: 0 },
      })
      assert.equal(invalid.status, 400)
      assert.equal(invalid.body.error.code, 'VALIDATION')

      const pruned = await apiJson(api.base, '/commands/prune-outbox', {
        method: 'POST', body: {},
      })
      assert.equal(pruned.status, 200)
      assert.equal(pruned.body.value.deleted, 1)
      assert.match(pruned.body.value.before, /^\d{4}-\d{2}-\d{2}T/)
      assert.deepEqual(remaining(), ['ob_pending', 'ob_recent_dispatched'])

      const shorter = await apiJson(api.base, '/commands/prune-outbox', {
        method: 'POST', body: { retentionDays: 1 },
      })
      assert.equal(shorter.status, 200)
      assert.equal(shorter.body.value.deleted, 1)
      assert.deepEqual(remaining(), ['ob_pending'])
    } finally {
      await api.close()
    }
  } finally {
    wb.close()
  }
})

test('a store that was moved aside and not put back is not replaced by an empty one', () => {
  const dir = tempDir('dsh-workbench-moved-')
  const dbPath = join(dir, 'workbench.sqlite')
  const moved = `${dbPath}.replaced-2027-01-01T00-00-00.000Z`
  try {
    // A restore was interrupted between moving the store aside and putting
    // the backup in its place, and its marker was removed afterwards. The
    // real store is under that name, and nothing is where the workbench looks.
    writeFileSync(moved, 'the store that was replaced\n')
    assert.throws(() => openDatabase(dbPath), /is missing, but .*replaced-.* is beside it/)
    assert.equal(existsSync(dbPath), false, 'no empty store was created in its place')

    // With nothing beside it, a missing store is a new store, as it always was.
    rmSync(moved)
    const db = openDatabase(dbPath)
    try {
      assert.equal(storeHealth(db).ok, true)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the stores a restore replaced are kept beside the current one, the newest three of them', () => {
  const dir = tempDir('dsh-workbench-replaced-')
  const dbPath = join(dir, 'workbench.sqlite')
  try {
    for (let round = 0; round < 4; round += 1) {
      const db = openDatabase(dbPath)
      try {
        const service = createWorkbenchService({
          db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })),
          // A caller that owns its store alone never takes a lease, so no row
          // holds the next start's restore back.
          lease: false,
        })
        readyItem(service, { title: `Round ${round}` })
        service.restore({ name: basename(service.backup().path) })
      } finally {
        db.close()
      }
      // The next open carries the restore out: the store it had is moved aside.
      const restored = openDatabase(dbPath)
      restored.close()
    }
    const replaced = readdirSync(dir).filter((name) => name.startsWith('workbench.sqlite.replaced-'))
    assert.equal(replaced.length, 3, 'four restores left three stores beside the current one')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
