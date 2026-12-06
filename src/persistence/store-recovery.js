/**
 * The store's backups, and putting one back.
 *
 * A restore never touches the live database. The command checks the backup and
 * leaves a marker beside the store; the next time the store is opened — the
 * host restarted, so nothing else has it — the marker is honoured: the current
 * file is moved aside and the backup takes its place. Swapping a file under an
 * open connection is how a healthy store becomes a corrupt one, and a store
 * that failed to open is exactly the case where the swap must wait.
 */

import { DatabaseSync } from 'node:sqlite'
import {
  closeSync, copyFileSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { nowIso } from '../domain/ids.js'
import { conflict, validation } from '../domain/errors.js'
import { SCHEMA_VERSION } from './migrations.js'
import { integrityOf } from './integrity.js'

/**
 * A backup's file name: the stamp it was taken at, and nothing that could
 * point somewhere else. Names from before the stamp carried a pid are still
 * restorable.
 */
const BACKUP_NAME = /^workbench-[0-9TZ.-]+\.sqlite$/

/** The tables every store has, whatever its schema version. */
const STORE_TABLES = ['work_item', 'domain_event', 'outbox_message']

export function backupsDir(rootPath) {
  return join(rootPath, 'workbench', 'backups')
}

/** The backups that can be restored, newest first. */
export function listBackups(rootPath) {
  let names
  try {
    names = readdirSync(backupsDir(rootPath))
  } catch {
    return []
  }
  return names
    .filter((name) => BACKUP_NAME.test(name))
    .map((name) => {
      const info = statSync(join(backupsDir(rootPath), name))
      return { name, size: info.size, createdAt: info.mtime.toISOString(), mtimeMs: info.mtimeMs }
    })
    .sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    .map(({ mtimeMs, ...backup }) => backup)
}

/**
 * Whether a file is a store this plugin can take: it opens, it passes its
 * integrity check, it has the tables, and its schema is not newer than this
 * plugin's (an older one is migrated when the store is next opened).
 */
function inspectBackup(path) {
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const check = integrityOf(db)
    if (!check.ok) return { ...check, schemaVersion: null }
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name))
    const missing = STORE_TABLES.filter((table) => !tables.has(table))
    if (missing.length > 0) {
      return { ok: false, result: `it is not a workbench store (no ${missing.join(', ')})`, schemaVersion: null }
    }
    const schemaVersion = Number(db.prepare('PRAGMA user_version').get().user_version ?? 0)
    if (schemaVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        result: `it is schema v${schemaVersion}, newer than this plugin supports (v${SCHEMA_VERSION})`,
        schemaVersion,
      }
    }
    return { ok: true, result: 'ok', schemaVersion }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, result: existsSync(path) ? `it cannot be read as a database: ${reason}` : 'it does not exist', schemaVersion: null }
  } finally {
    try { db?.close() } catch { /* nothing to close */ }
  }
}

/**
 * Name a backup and leave the marker that makes the next open of the store
 * the backup. Nothing about the running store changes.
 */
export function stageRestore({ rootPath, dbPath }, name, stagedBy = null) {
  if (typeof name !== 'string' || !BACKUP_NAME.test(name)) {
    validation("name must be the file name of a backup in the store's backups directory", { field: 'name' })
  }
  const path = join(backupsDir(rootPath), name)
  const check = inspectBackup(path)
  if (!check.ok) conflict(`this backup cannot be restored: ${check.result}`, { name, schemaVersion: check.schemaVersion })
  const request = { backup: path, stagedAt: nowIso(), stagedBy }
  // Written beside the marker and renamed over it: a half-written request is
  // never what the next open reads.
  const marker = `${dbPath}.restore`
  writeFileSync(`${marker}.tmp`, JSON.stringify(request))
  renameSync(`${marker}.tmp`, marker)
  return {
    staged: true,
    name,
    path,
    schemaVersion: check.schemaVersion,
    stagedAt: request.stagedAt,
    restartRequired: true,
  }
}

/**
 * Carry out a staged restore, if there is one, before the store is opened.
 *
 * Returns null when nothing was staged, `{ applied, from, replaced }` when the
 * backup is now the store, and `{ failed, from }` when it could not be: a
 * backup that no longer passes is dropped rather than kept as a boot loop, a
 * failure of the swap itself is retried by the next open.
 */
export function applyPendingRestore(dbPath) {
  const staged = `${dbPath}.restore`
  const applying = `${dbPath}.restore.applying`
  if (!existsSync(staged) && !existsSync(applying)) return null
  try {
    let request = null
    try {
      request = JSON.parse(readFileSync(existsSync(applying) ? applying : staged, 'utf8'))
    } catch {
      // A request nobody can read names no backup, and is dropped below.
    }
    // From here on the restore is being applied. A boot that finds `applying`
    // starts again: whatever the last one managed, the outcome is the same store.
    if (!existsSync(applying)) renameSync(staged, applying)

    const backup = typeof request?.backup === 'string' ? request.backup : null
    const check = backup === null ? { ok: false, result: 'the staged restore names no backup' } : inspectBackup(backup)
    if (!check.ok) {
      rmSync(applying, { force: true })
      return { failed: check.result, from: backup }
    }

    const incoming = `${dbPath}.restoring`
    const replaced = `${dbPath}.replaced-${new Date().toISOString().replaceAll(':', '-')}`
    try {
      rmSync(incoming, { force: true })
      copyFileSync(backup, incoming)
      const fd = openSync(incoming, 'r+')
      try { fsyncSync(fd) } finally { closeSync(fd) }
      if (existsSync(dbPath)) renameSync(dbPath, replaced)
      // The write-ahead log belongs to the file it was written for. Left beside
      // the restored store, the next connection would replay it onto the wrong pages.
      for (const side of ['-wal', '-shm']) {
        if (!existsSync(dbPath + side)) continue
        if (existsSync(replaced)) renameSync(dbPath + side, replaced + side)
        else rmSync(dbPath + side, { force: true })
      }
      renameSync(incoming, dbPath)
    } catch (error) {
      rmSync(incoming, { force: true })
      // The store was already moved aside: put it back rather than let the next
      // open create an empty one in its place.
      if (!existsSync(dbPath) && existsSync(replaced)) {
        renameSync(replaced, dbPath)
        for (const side of ['-wal', '-shm']) {
          if (existsSync(replaced + side)) renameSync(replaced + side, dbPath + side)
        }
      }
      return { failed: error instanceof Error ? error.message : String(error), from: backup }
    }
    rmSync(applying, { force: true })
    return { applied: true, from: backup, replaced: existsSync(replaced) ? replaced : null }
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error), from: null }
  }
}
