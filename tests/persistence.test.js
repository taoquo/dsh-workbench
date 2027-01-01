import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase, transaction } from '../src/persistence/db.js'
import { migrate, SCHEMA_VERSION } from '../src/persistence/migrations.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { tempDir,  registryOf } from './helpers.js'
import { createRuntimeRepo } from '../src/persistence/runtime-repo.js'
import { createRepositories } from '../src/persistence/repositories.js'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

function withDb(fn) {
  const dir = tempDir('dsh-workbench-db-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  try {
    return fn({ db, dbPath, dir })
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
}

test('migrations land the expected schema version and pragmas', () => {
  withDb(({ db }) => {
    const version = db.prepare('PRAGMA user_version').get()
    assert.equal(Number(Object.values(version)[0]), SCHEMA_VERSION)
    assert.equal(String(db.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase(), 'wal')
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1)
    assert.equal(Number(db.prepare('PRAGMA busy_timeout').get().timeout), 5000)

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all().map((row) => row.name)
    for (const table of ['workspace', 'project', 'work_item', 'work_item_dependency',
      'domain_event', 'outbox_message', 'workflow_definition', 'workflow_run',
      'assignment', 'artifact', 'verification_run', 'approval_request', 'execution_grant']) {
      assert.ok(tables.includes(table), `missing table ${table}`)
    }
  })
})

test('foreign keys are enforced', () => {
  withDb(({ db, dbPath, dir }) => {
    const service = createWorkbenchService({ db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    assert.throws(() => {
      db.prepare(`INSERT INTO work_item (id, workspace_id, project_id, type, title, objective,
        scope_json, exclusions_json, acceptance_json, status, priority, autonomy,
        created_by, created_at, updated_at, revision)
        VALUES ('wi_bad', 'ws_default', 'prj_missing', 'general', 't', 'o', '[]', '[]', '[]',
        'draft', 'normal', 'assisted', 'test', 'now', 'now', 1)`).run()
    }, /FOREIGN KEY/i)
    assert.equal(service.listWorkItems().length, 0)
  })
})

test('migration is idempotent across repeated opens', () => {
  const dir = tempDir('dsh-workbench-idem-')
  const dbPath = join(dir, 'workbench.sqlite')
  try {
    openDatabase(dbPath).close()
    const second = openDatabase(dbPath)
    const version = second.prepare('PRAGMA user_version').get()
    assert.equal(Number(Object.values(version)[0]), SCHEMA_VERSION)
    const projects = second.prepare('SELECT COUNT(*) AS n FROM project').get()
    assert.equal(Number(projects.n), 0, 'migration does not seed rows; ensureDefaults does')
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('listOutbox can return only the rows in a given status', () => {
  withDb(({ db, dbPath, dir }) => {
    const service = createWorkbenchService({ db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    const insert = db.prepare(`INSERT INTO outbox_message (id, event_id, kind, payload_json, status,
      attempts, idempotency_key, created_at, updated_at)
      VALUES (?, ?, 'assignment.dispatch', '{}', ?, 5, ?, ?, ?)`)
    // The failed row is the oldest, the way a dead letter usually sits behind
    // a page of newer successful attempts.
    insert.run('ob_failed', 'ev_1', 'failed', 'k1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    for (let i = 0; i < 3; i += 1) {
      insert.run(`ob_ok_${i}`, `ev_ok_${i}`, 'dispatched', `k_ok_${i}`,
        `2026-01-0${i + 2}T00:00:00.000Z`, `2026-01-0${i + 2}T00:00:00.000Z`)
    }

    const all = service.listOutbox(10)
    assert.equal(all.length, 4)
    assert.equal(all[0].status, 'dispatched', 'newest first')

    const failed = service.listOutbox(10, 'failed')
    assert.deepEqual(failed.map((row) => row.id), ['ob_failed'], 'the old failed row is reachable')
  })
})

test('a nested transaction is a savepoint: its own writes roll back, the outer ones stay', () => {
  withDb(({ db }) => {
    db.exec('CREATE TABLE note (id TEXT PRIMARY KEY, body TEXT)')
    const insert = db.prepare('INSERT INTO note (id, body) VALUES (?, ?)')
    const rows = () => db.prepare('SELECT id FROM note ORDER BY id').all().map((row) => row.id)

    assert.throws(() => transaction(db, () => {
      insert.run('outer-before', 'kept')
      try {
        transaction(db, () => {
          insert.run('inner', 'undone')
          throw new Error('inner failed')
        })
      } catch {
        // The caller handles the failure and carries on.
      }
      insert.run('outer-after', 'kept')
      throw new Error('outer failed')
    }), /outer failed/)
    assert.deepEqual(rows(), [], 'the outer transaction rolled back with everything in it')

    transaction(db, () => {
      insert.run('outer-before', 'kept')
      try {
        transaction(db, () => {
          insert.run('inner', 'undone')
          throw new Error('inner failed')
        })
      } catch {
        // The caller records the failure and commits.
      }
      insert.run('outer-after', 'kept')
    })
    assert.deepEqual(rows(), ['outer-after', 'outer-before'])
  })
})

test('two connections never claim the same outbox message', () => {
  withDb(({ db, dbPath }) => {
    const now = '2026-01-01T00:00:00.000Z'
    const insert = db.prepare(
      `INSERT INTO outbox_message (id, event_id, kind, payload_json, status, attempts,
        idempotency_key, created_at, updated_at)
       VALUES (?, ?, 'assignment.dispatch', '{}', 'pending', 0, ?, ?, ?)`,
    )
    for (const id of ['out_1', 'out_2', 'out_3']) insert.run(id, `ev_${id}`, `key_${id}`, now, now)

    // Two readers of the same file: the plugin loaded twice, or a reload that
    // overlaps the process it replaces. Each claims with its own owner.
    const other = openDatabase(dbPath)
    try {
      const first = createRuntimeRepo(db)
      const second = createRuntimeRepo(other)
      const a = first.claimOutbox(now, 2, ['assignment.dispatch'], { owner: 'a', leaseMs: 60_000 })
      const b = second.claimOutbox(now, 2, ['assignment.dispatch'], { owner: 'b', leaseMs: 60_000 })
      assert.deepEqual(a.map((row) => row.id), ['out_1', 'out_2'])
      assert.deepEqual(b.map((row) => row.id), ['out_3'])
      assert.equal(a[0].claimedBy, 'a')
      assert.equal(a[0].leaseUntil, '2026-01-01T00:01:00.000Z')

      // The holder finishes its row; the other one cannot finish it for it.
      assert.equal(second.markOutboxDispatched('out_1', 'b'), null)
      assert.equal(first.markOutboxDispatched('out_1', 'a').status, 'dispatched')
      assert.equal(first.getOutbox('out_1').leaseUntil, null)

      // A lease that runs out makes the row claimable again, by anyone.
      const later = '2026-01-01T00:02:00.000Z'
      assert.equal(second.renewOutboxLease('out_3', 'a', 60_000, later), false)
      assert.equal(second.renewOutboxLease('out_3', 'b', 60_000, later), true)
      // A's own lease on out_2 ran out with no heartbeat, so A may take it
      // again; b's renewed lease on out_3 keeps it out of reach.
      assert.deepEqual(
        first.claimOutbox(later, 5, ['assignment.dispatch'], { owner: 'a', leaseMs: 60_000 }).map((row) => row.id),
        ['out_2'],
      )
      assert.equal(first.releaseExpiredOutboxLeases('2026-01-01T00:04:00.000Z'), 2)
      const again = first.claimOutbox('2026-01-01T00:04:00.000Z', 5, null, { owner: 'a', leaseMs: 60_000 })
      assert.deepEqual(again.map((row) => row.id), ['out_2', 'out_3'])

      // Without an owner the claim is a plain read, for callers that are the
      // only reader of the table.
      assert.equal(first.claimOutbox('2026-01-01T00:04:00.000Z', 5).length, 2)
    } finally {
      other.close()
    }
  })
})

test('outbox idempotency key is unique', () => {
  withDb(({ db, dbPath, dir }) => {
    const service = createWorkbenchService({ db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    const item = service.createWorkItem({
      title: 'A', objective: 'B', acceptanceCriteria: ['c'], status: 'ready',
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    assert.throws(() => {
      db.prepare(`INSERT INTO outbox_message (id, event_id, kind, payload_json, status, attempts,
        idempotency_key, created_at, updated_at)
        VALUES ('ob_dup', 'ev_fake', 'assignment.dispatch', '{}', 'pending', 0, ?, 'now', 'now')`)
        .run(`workflow.dispatch:${item.id}:2`)
    }, /UNIQUE/i)
  })
})

const MIGRATIONS_SOURCE = readFileSync(new URL('../src/persistence/migrations.js', import.meta.url), 'utf8')

/**
 * The SQL of one migration, read from the source. `MIGRATIONS` is private to
 * the module, and an old store has to be built from exactly what that
 * migration created — a hand-copied schema would drift and quietly stop
 * testing the upgrade path.
 */
function migrationSql(version) {
  const at = MIGRATIONS_SOURCE.indexOf(`version: ${version},`)
  assert.ok(at >= 0, `migration ${version} is not in src/persistence/migrations.js`)
  const open = MIGRATIONS_SOURCE.indexOf('sql: `', at)
  assert.ok(open > at, `migration ${version} has no sql template literal`)
  const sql = MIGRATIONS_SOURCE.slice(open + 'sql: `'.length, MIGRATIONS_SOURCE.indexOf('`', open + 6))
  assert.ok(!sql.includes('${'), `migration ${version} interpolates; it cannot be read as text`)
  return sql
}

/** Every table and index the store holds, minus SQLite's own bookkeeping. */
function schemaObjects(db) {
  return db.prepare(
    "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
  ).all().map((row) => `${row.type}:${row.name}`)
}

const userVersion = (db) => Number(db.prepare('PRAGMA user_version').get().user_version)

test('a store from schema v1 is migrated up to the current version with its rows intact', () => {
  const dir = tempDir('dsh-workbench-v1-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA foreign_keys = ON')
    const v1 = migrationSql(1)
    assert.match(v1, /CREATE TABLE IF NOT EXISTS workspace/, 'that is not migration 1')
    db.exec(v1)
    db.exec('PRAGMA user_version = 1')

    // Rows written by the first version, using only the columns it had.
    db.prepare(`INSERT INTO workspace (id, name, root_path, config_json, created_at, updated_at)
      VALUES ('ws_v1', 'V1 workspace', ?, '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`)
      .run(dir)
    db.prepare(`INSERT INTO work_item (id, workspace_id, type, title, objective, scope_json,
      exclusions_json, acceptance_json, status, priority, autonomy, created_by, created_at,
      updated_at, revision)
      VALUES ('wi_v1', 'ws_v1', 'general', 'Written by v1', 'Survive the upgrade', '[]', '[]', '[]',
      'draft', 'normal', 'assisted', 'human:v1', '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z', 1)`).run()
    assert.equal(userVersion(db), 1)

    assert.equal(migrate(db), SCHEMA_VERSION)
    assert.equal(userVersion(db), SCHEMA_VERSION)

    for (const table of ['workspace', 'project', 'work_item', 'work_item_dependency', 'domain_event',
      'outbox_message', 'workflow_definition', 'workflow_run', 'workflow_stage_run', 'assignment',
      'artifact', 'verification_run', 'approval_request', 'execution_grant', 'plan_revision',
      'project_knowledge', 'project_decision', 'notification_read', 'notification_snooze',
      'saved_view', 'work_item_command', 'automation_trigger', 'automation_trigger_run',
      'wakeup_rule_state', 'run_workspace', 'activity_entry', 'review_comment']) {
      const found = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      assert.ok(found, `missing table ${table} after migrating a v1 store`)
    }

    // The old row is still there, and every column a later version added has
    // its default.
    const item = db.prepare('SELECT * FROM work_item WHERE id = ?').get('wi_v1')
    assert.equal(item.title, 'Written by v1')
    assert.equal(item.revision, 1)
    assert.equal(item.mounts_json, '[]')
    assert.equal(item.waiting_since, null, 'a draft task was never waiting')
    assert.ok(Number(item.sort_order) >= 0)
    assert.equal(db.prepare('SELECT policy_json FROM workspace WHERE id = ?').get('ws_v1').policy_json, '{}')
    // A table only a later version knows is usable.
    db.prepare(`INSERT INTO saved_view (id, name, filter_json, created_at)
      VALUES ('sv_v1', 'V1 view', '{}', '2026-01-01T00:00:00.000Z')`).run()

    // An upgraded store is the same store a fresh one is: same tables, same
    // indexes. A migration that only works on an empty database fails here.
    const freshDir = tempDir('dsh-workbench-fresh-')
    const fresh = openDatabase(join(freshDir, 'workbench.sqlite'))
    try {
      assert.deepEqual(schemaObjects(db), schemaObjects(fresh))
    } finally {
      fresh.close()
      rmSync(freshDir, { recursive: true, force: true })
    }
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a store written by a newer plugin is refused, not migrated down', () => {
  const dir = tempDir('dsh-workbench-newer-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
    assert.throws(() => migrate(db), (error) => {
      assert.equal(error.code, 'ERR_WORKBENCH_STORE_TOO_NEW')
      assert.match(error.message, /newer than this plugin supports/)
      return true
    })
    // The refusal wrote nothing: no table was created and the version stands.
    assert.equal(userVersion(db), SCHEMA_VERSION + 1)
    assert.deepEqual(schemaObjects(db), [])

    // The production entry point refuses it the same way, so a host that
    // starts against a newer store fails loudly instead of corrupting it.
    assert.throws(
      () => openDatabase(dbPath),
      (error) => error.code === 'ERR_WORKBENCH_STORE_TOO_NEW',
    )
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the hot queries search an index instead of scanning a table', () => {
  withDb(({ db }) => {
    const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()
      .map((row) => row.detail).join(' | ')
    // The statements the pages and the dispatcher run all the time, each with
    // the index that answers it. `sorted` says the index carries the order by
    // as well, so the rows come back in order without a temp b-tree.
    const searches = [
      ['SELECT * FROM workflow_run WHERE work_item_id = ? ORDER BY created_at DESC LIMIT 20', 'idx_run_item', true],
      ['SELECT * FROM workflow_run WHERE status = ? ORDER BY created_at DESC LIMIT 50', 'idx_run_status', false],
      ['SELECT * FROM assignment WHERE workflow_run_id = ? ORDER BY created_at ASC', 'idx_assignment_run', false],
      ['SELECT * FROM assignment WHERE work_item_id = ? ORDER BY created_at DESC LIMIT 50', 'idx_assignment_item', true],
      [`SELECT a.*, w.title AS item_title FROM assignment a JOIN work_item w ON w.id = a.work_item_id
        WHERE a.agent_profile = ? ORDER BY a.created_at DESC LIMIT 3`, 'idx_assignment_profile', true],
      ['SELECT * FROM domain_event WHERE aggregate_id = ? ORDER BY seq DESC LIMIT 50', 'idx_event_aggregate_seq', true],
      ['SELECT * FROM domain_event WHERE type = ? ORDER BY occurred_at DESC LIMIT 50', 'idx_event_type_time', true],
      ['SELECT * FROM artifact WHERE assignment_id = ? AND mime = ? ORDER BY created_at DESC LIMIT 1', 'idx_artifact_assignment', false],
      ['SELECT * FROM artifact WHERE workflow_run_id = ? AND uri = ? ORDER BY created_at DESC LIMIT 1', 'idx_artifact_run_uri', false],
    ]
    for (const [sql, index, sorted] of searches) {
      const detail = plan(sql)
      assert.match(detail, new RegExp(`SEARCH \\w+ USING INDEX ${index}\\b`), `${sql}\n${detail}`)
      if (sorted) assert.doesNotMatch(detail, /USE TEMP B-TREE/, `${sql} sorts without a temp b-tree\n${detail}`)
    }
    // The outbox list is the whole table in order: an index scan, not a table scan.
    const outbox = plan('SELECT * FROM outbox_message ORDER BY created_at DESC LIMIT 50')
    assert.match(outbox, /USING INDEX idx_outbox_created\b/, outbox)
    assert.doesNotMatch(outbox, /USE TEMP B-TREE/, outbox)

    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'")
      .all().map((row) => row.name)
    for (const [, index] of searches) assert.ok(indexes.includes(index), `${index} exists`)
    assert.ok(indexes.includes('idx_outbox_created'))
  })
})

test('a task is saved against the revision it was read at, and a stale writer changes nothing', () => {
  withDb(({ db, dbPath, dir }) => {
    const service = createWorkbenchService({ db, dbPath, rootPath: dir, pluginVersion: 'test', registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    const repo = createRepositories(db)
    const item = service.createWorkItem({
      title: 'Written once',
      objective: 'The second writer must not win',
      acceptanceCriteria: [],
    })
    assert.equal(item.revision, 1)

    // Two writers hold the same row. The first one saves; the second is
    // still holding revision 1.
    const first = repo.saveWorkItemCas({ ...item, title: 'First', revision: 2 }, 1)
    assert.equal(first.title, 'First')
    assert.equal(first.revision, 2)
    const second = repo.saveWorkItemCas({ ...item, title: 'Second', revision: 2 }, 1)
    assert.equal(second, null, 'the stale writer is told it lost')
    assert.equal(repo.getWorkItem(item.id).title, 'First')
    assert.equal(repo.getWorkItem(item.id).revision, 2)

    // A writer that read the new revision goes through; a row that is not
    // there at all is not created by a save.
    const third = repo.saveWorkItemCas({ ...first, title: 'Third', revision: 3 }, 2)
    assert.equal(third.title, 'Third')
    assert.equal(third.revision, 3)
    assert.equal(repo.saveWorkItemCas({ ...item, id: 'wi_missing', revision: 2 }, 1), null)

    // And the service says the same thing to a caller whose revision is old.
    assert.throws(
      () => service.updateWorkItem({ id: item.id, expectedRevision: 1, patch: { title: 'Late' } }),
      (error) => error.code === 'CONFLICT' && error.details.actualRevision === 3,
    )
    assert.equal(service.getWorkItem(item.id).workItem.title, 'Third')
  })
})

test('a store whose user_version was lost is migrated again without moving its data a second time', () => {
  withDb(({ db, dbPath, dir }) => {
    // The default workspace the service creates, and rows in states that a
    // step's one-time data moves would change if they ran again.
    createWorkbenchService({ db, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    const insertItem = db.prepare(`INSERT INTO work_item
      (id, workspace_id, type, title, objective, scope_json, exclusions_json, acceptance_json,
       status, priority, autonomy, created_by, created_at, updated_at, revision, sort_order, waiting_since)
      VALUES (?, 'ws_default', 'general', ?, 'o', '[]', '[]', '[]', ?, 'normal', 'assisted',
              'human:test', ?, ?, 1, ?, ?)`)
    // A board order a person chose, the reverse of the order of the timestamps.
    insertItem.run('wi_newer', 'Newer by time', 'ready', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', 2, null)
    insertItem.run('wi_older', 'Older by time', 'ready', '2026-04-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z', 1, null)
    // A task that has been waiting since March and was edited in June.
    insertItem.run('wi_waiting', 'Waiting', 'blocked', '2026-03-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z', 1, '2026-03-01T00:00:00.000Z')
    // A primary deliverable that happens to be named like a receipt.
    const insertArtifact = db.prepare(`INSERT INTO artifact
      (id, work_item_id, uri, hash, mime, size, created_at, role)
      VALUES (?, 'wi_newer', ?, 'h', 'text/plain', 1, '2026-05-01T00:00:00.000Z', ?)`)
    insertArtifact.run('art_odd', 'workbench/artifacts/ab/report.json', 'primary')
    insertArtifact.run('art_other', 'workbench/artifacts/ab/answer.md', 'support')
    // A consumed instruction whose delivery was never confirmed.
    db.prepare(`INSERT INTO work_item_command
      (id, work_item_id, mode, body, status, created_by, created_at, consumed_at, delivery_state)
      VALUES ('cmd_odd', 'wi_newer', 'queue', 'do it', 'consumed', 'human:test',
              '2026-05-01T00:00:00.000Z', '2026-05-01T00:01:00.000Z', 'pending')`).run()
    // A workspace in the state step 10 added.
    db.prepare(`INSERT INTO workflow_run
      (id, work_item_id, definition_id, definition_ver, status, created_at, updated_at)
      VALUES ('run_odd', 'wi_newer', 'wf', '1', 'completed', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z')`).run()
    db.prepare(`INSERT INTO run_workspace (run_id, repo_root, path, branch, status, created_at)
      VALUES ('run_odd', '/repo', '/worktrees/run_odd', 'wb/run_odd', 'commit_failed', '2026-05-01T00:00:00.000Z')`).run()

    const snapshot = () => ({
      schema: schemaObjects(db),
      items: db.prepare('SELECT id, sort_order, waiting_since FROM work_item ORDER BY id').all(),
      artifacts: db.prepare('SELECT id, role FROM artifact ORDER BY id').all(),
      commands: db.prepare('SELECT id, delivery_state, delivered_at FROM work_item_command').all(),
      workspaces: db.prepare('SELECT run_id, status FROM run_workspace').all(),
    })
    const before = snapshot()

    // The version is lost — all of it, or all of it but a few steps — and the
    // store is migrated from there.
    for (const lost of [0, 1, 4, 9, SCHEMA_VERSION]) {
      db.exec(`PRAGMA user_version = ${lost}`)
      assert.equal(migrate(db), SCHEMA_VERSION, `from v${lost}`)
      assert.equal(userVersion(db), SCHEMA_VERSION)
      assert.deepEqual(snapshot(), before, `from v${lost} the data moved`)
    }
  })
})

test('a step that fails is rolled back whole, and a rollback that fails does not hide why', () => {
  const dir = tempDir('dsh-workbench-step-')
  const dbPath = join(dir, 'workbench.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA foreign_keys = ON')
    for (const version of [1, 2, 3]) db.exec(migrationSql(version))
    db.exec('PRAGMA user_version = 3')
    // Step 4 cannot finish: the table it alters halfway through is gone.
    db.exec('DROP TABLE work_item_dependency')

    const failed = (error) => {
      assert.match(error.message, /^migration 4 \(execution contract.*\) failed: .*work_item_dependency/)
      assert.match(error.cause.message, /work_item_dependency/)
      return true
    }
    assert.throws(() => migrate(db), failed)
    // Nothing of step 4 survived, and the version is still the one before it.
    assert.equal(userVersion(db), 3)
    const columns = db.prepare('PRAGMA table_info(artifact)').all().map((row) => row.name)
    assert.equal(columns.includes('role'), false, 'the first half of the step was not rolled back')

    // A rollback that fails must not replace the reason with its own.
    const stubborn = new Proxy(db, {
      get(target, key) {
        const value = Reflect.get(target, key)
        if (typeof value !== 'function') return value
        if (key === 'exec') {
          return (sql) => {
            if (/^ROLLBACK$/i.test(sql.trim())) throw new Error('cannot rollback - no transaction is active')
            return target.exec(sql)
          }
        }
        return value.bind(target)
      },
    })
    assert.throws(() => migrate(stubborn), failed)
    assert.equal(userVersion(db), 3)
  } finally {
    try { db.close() } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the store itself refuses a second decision and a second execution of an approval', () => {
  withDb(({ db }) => {
    const ro = createRuntimeRepo(db)
    const approval = ro.createApproval({
      workItemId: null,
      actionType: 'publish',
      actionHash: 'a'.repeat(64),
      payload: { target: 'the page' },
      summary: 'publish the page',
      requestedBy: 'agent:model',
    })
    assert.equal(approval.status, 'pending')

    const decided = ro.decideApproval(approval.id, { status: 'approved', decidedBy: 'human:tester', note: 'go' })
    assert.equal(decided.status, 'approved')
    // The row says decided; a second decision changes nothing.
    assert.equal(ro.decideApproval(approval.id, { status: 'rejected', decidedBy: 'human:other', note: 'no' }), null)
    const row = ro.getApproval(approval.id)
    assert.equal(row.status, 'approved')
    assert.equal(row.decidedBy, 'human:tester')
    assert.equal(row.decisionNote, 'go')

    const consumed = ro.consumeApproval(approval.id)
    assert.ok(consumed.consumedAt)
    assert.equal(ro.consumeApproval(approval.id), null, 'a second execution changes nothing')
    assert.equal(ro.getApproval(approval.id).consumedAt, consumed.consumedAt)

    // An approval that was never approved is not consumed either.
    const pending = ro.createApproval({
      workItemId: null, actionType: 'publish', actionHash: 'b'.repeat(64), payload: {}, summary: 'publish again',
    })
    assert.equal(ro.consumeApproval(pending.id), null)
    assert.equal(ro.getApproval(pending.id).consumedAt, null)
  })
})

test('the lookups that run on every stage, artifact write and review are indexed', () => {
  withDb(({ db }) => {
    const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => row.detail).join(' | ')
    assert.match(
      plan('SELECT * FROM execution_grant WHERE assignment_id = ? ORDER BY created_at DESC, rowid DESC'),
      /idx_grant_assignment/,
    )
    assert.match(plan('SELECT COALESCE(MAX(version), 0) AS v FROM artifact WHERE uri = ?'), /idx_artifact_uri/)
    assert.match(
      plan("SELECT * FROM review_comment WHERE work_item_id = ? AND status = 'open' ORDER BY created_at ASC, rowid ASC"),
      /idx_review_comment_item/,
    )
    assert.match(
      plan('SELECT * FROM approval_request WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?'),
      /idx_approval_item/,
    )
  })
})
