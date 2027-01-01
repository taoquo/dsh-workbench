import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { migrate, SCHEMA_VERSION } from './migrations.js'
import { integrityOf } from './integrity.js'
import { trackOpenStore } from './open-stores.js'
import { applyPendingRestore, storesMovedAside } from './store-recovery.js'

/** What the integrity check said when each connection was opened. */
const health = new WeakMap()

/**
 * Whether the store behind a connection may be used. A connection that was not
 * opened by `openDatabase` has not been checked and counts as healthy.
 */
export function storeHealth(db) {
  return health.get(db) ?? { ok: true, result: 'ok', checkedAt: null, restore: null }
}

/**
 * Open the Workbench database.
 *
 * WAL keeps readers from blocking the agent loop's short writes. The busy
 * timeout covers the one supported multi-process case (the desktop app and a
 * `dsh web` instance sharing $DSH_HOME); there is still exactly one writer at
 * a time, enforced by SQLite.
 *
 * A staged restore is carried out first, while nothing has the file open; with
 * `rootPath` the deliverable files that backup was taken with are put back
 * too. One that has to wait — another process, or this one, still holds the
 * store — is reported as deferred and the store is opened as it stands. Then
 * the store is checked: one that fails is still opened and returned, so the
 * caller can say so, but nothing is migrated on it and it must not be written
 * to. `storeHealth(db)` is how the caller asks.
 */
export function openDatabase(dbPath, options = {}) {
  mkdirSync(dirname(dbPath), { recursive: true })
  const restore = applyPendingRestore(dbPath, options)
  // A store that is missing is a new store — unless one that was moved aside
  // is still beside it. Creating an empty one there would leave the real
  // store under a name nobody reads, and the workbench would start over on
  // it. The store is not opened; the caller says so, and a restore can be
  // staged for the next start.
  const movedAside = existsSync(dbPath) ? [] : storesMovedAside(dbPath)
  if (movedAside.length > 0) {
    throw new Error(
      `the store at ${dbPath} is missing, but ${movedAside[0]} is beside it: `
      + 'a restore moved the store aside and did not finish. Put that file back, or remove it, '
      + 'and start the workbench again',
    )
  }
  const db = new DatabaseSync(dbPath)
  // Recorded before anything can go wrong below: a connection that is open
  // holds the file, whatever state the store turns out to be in, and a later
  // restore in this process must not move the file under it.
  trackOpenStore(dbPath, db)
  const checkedAt = new Date().toISOString()
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA synchronous = NORMAL')
    const check = integrityOf(db)
    if (!check.ok) {
      health.set(db, { ...check, checkedAt, restore })
      return db
    }
  } catch (error) {
    const result = error instanceof Error ? error.message : String(error)
    health.set(db, { ok: false, result, checkedAt, restore })
    return db
  }
  // A store written by a newer plugin is not a damaged one, and a migration
  // that fails leaves the store as it was: both are refusals the caller has to
  // see, not a health record.
  migrate(db)
  health.set(db, { ok: true, result: 'ok', checkedAt, restore })
  return db
}

/** How deep each connection is inside `transaction`. */
const depth = new WeakMap()

/** The check each write transaction of a connection runs before its first statement. */
const fences = new WeakMap()

/**
 * Make every write transaction of `db` ask `check` first, inside the
 * transaction and after the write lock: what the check reads cannot change
 * between its answer and the first write. A check that throws rolls the
 * transaction back; `null` takes the fence away.
 */
export function setWriteFence(db, check) {
  if (check === null || check === undefined) fences.delete(db)
  else fences.set(db, check)
}

/**
 * Run `fn` inside one short write transaction. Never put model calls, file
 * downloads, or other long IO inside — this runs on the harness process.
 *
 * A call made while this connection is already inside a transaction joins
 * that transaction: SQLite has no nested transactions, and a savepoint would
 * still commit into the outer one. The outermost caller commits, or rolls
 * everything back.
 */
export function transaction(db, fn) {
  const current = depth.get(db) ?? 0
  if (current > 0) {
    // A nested call gets a savepoint: its writes are part of the outer
    // transaction, and an error inside it undoes its own writes and nothing
    // else. That is what lets a caller try something that may fail, record
    // the failure, and commit the record without the half-finished attempt.
    const name = `wb_sp_${current}`
    db.exec(`SAVEPOINT ${name}`)
    depth.set(db, current + 1)
    try {
      const value = fn()
      db.exec(`RELEASE ${name}`)
      return value
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO ${name}`)
        db.exec(`RELEASE ${name}`)
      } catch {
        // A rollback failure must not mask the original error.
      }
      throw error
    } finally {
      depth.set(db, current)
    }
  }
  db.exec('BEGIN IMMEDIATE')
  depth.set(db, 1)
  try {
    fences.get(db)?.()
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // A rollback failure must not mask the original error.
    }
    throw error
  } finally {
    depth.set(db, 0)
  }
}

export function databaseInfo(db, dbPath) {
  const journal = db.prepare('PRAGMA journal_mode').get()
  const userVersion = db.prepare('PRAGMA user_version').get()
  return {
    path: dbPath,
    schemaVersion: Number(userVersion?.user_version ?? 0),
    expectedSchemaVersion: SCHEMA_VERSION,
    journalMode: journal?.journal_mode ?? 'unknown',
    foreignKeys: Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys ?? 0) === 1,
  }
}
