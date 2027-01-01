/**
 * The store's backups, and putting one back.
 *
 * A backup is the database and the files its rows point at: the deliverable
 * bodies, which live on disk and not in a row, and the attachment copies a
 * stage reads. The database is one file; the files are kept beside it, under
 * the backup's own name, so a backup is always a consistent set.
 *
 * A restore never touches the live database. The command checks the backup and
 * leaves a marker beside the store; the next time the store is opened — the
 * host restarted, so nothing else has it — the marker is honoured: the current
 * file is moved aside and the backup takes its place. Swapping a file under an
 * open connection is how a healthy store becomes a corrupt one, and a store
 * that failed to open is exactly the case where the swap must wait.
 *
 * The process that opens the store next is not always the one that was told
 * to restart, so the marker also waits while a process still holds the
 * store's lease: a `dsh web` instance started beside the desktop app, or the
 * host applying the plugin again with the previous connection still open,
 * would both move a live file aside and lose what was written after it.
 */

import { DatabaseSync } from 'node:sqlite'
import {
  closeSync, copyFileSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { nowIso } from '../domain/ids.js'
import { conflict, validation } from '../domain/errors.js'
import { SCHEMA_VERSION } from './migrations.js'
import { integrityOf } from './integrity.js'
import { hasOpenStore } from './open-stores.js'
import { leaseVerdict } from './process-lease.js'

/**
 * A backup's file name: the stamp it was taken at, and nothing that could
 * point somewhere else. Names from before the stamp carried a pid are still
 * restorable.
 */
const BACKUP_NAME = /^workbench-[0-9TZ.-]+\.sqlite$/

/** The tables every store has, whatever its schema version. */
const STORE_TABLES = ['work_item', 'domain_event', 'outbox_message']

/** Why a backup was taken. The first is a person's click; the other two are the workbench's own. */
export const BACKUP_REASONS = Object.freeze(['manual', 'scheduled', 'before-restore'])

/**
 * How many backups of each kind are kept. Automatic ones are a safety net and
 * rotate; one somebody took on purpose stays until it is clearly old.
 */
const KEPT = Object.freeze({ automatic: 10, manual: 30 })

/**
 * How many stores a restore has replaced are kept beside the current one.
 * The newest one is the way back if the restore turns out to be wrong; older
 * ones are whole databases nobody will go back to.
 */
const KEPT_REPLACED = 3

/** The stores a restore moved aside and that are still beside the current one, oldest first. */
function replacedStores(dbPath) {
  let names
  try {
    names = readdirSync(dirname(dbPath))
  } catch {
    return []
  }
  const prefix = `${basename(dbPath)}.replaced-`
  return names
    .filter((name) => name.startsWith(prefix) && !name.endsWith('-wal') && !name.endsWith('-shm'))
    .sort()
}

/**
 * The files beside a missing store that say it was moved aside: a store a
 * restore replaced, or the copy it was about to put in its place. A restore
 * that was interrupted between the two renames, and whose marker was then
 * removed, leaves the real store under one of these names and nothing where
 * the workbench looks.
 */
export function storesMovedAside(dbPath) {
  const names = replacedStores(dbPath)
  const restoring = `${basename(dbPath)}.restoring`
  let entries
  try {
    entries = readdirSync(dirname(dbPath))
  } catch {
    entries = []
  }
  return [...names, ...(entries.includes(restoring) ? [restoring] : [])]
    .map((name) => join(dirname(dbPath), name))
}

/** Two backups taken in the same millisecond by the same process are still two files. */
let backupSequence = 0

export function backupsDir(rootPath) {
  return join(rootPath, 'workbench', 'backups')
}

/** Where a backup's deliverable files live: under the backup's own name, beside the database copies. */
function filesDir(rootPath, name) {
  return join(backupsDir(rootPath), 'files', name)
}

/** Every file under `dir`, as paths relative to it. A directory that is not there has none. */
function walk(dir, base = dir) {
  const found = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(full, base))
    else if (entry.isFile()) found.push(relative(base, full))
  }
  return found
}

/**
 * A second name for the same bytes where the filesystem allows it, a copy
 * where it does not. Only used for the content-addressed store, whose files
 * are written once and never changed in place.
 */
function linkOrCopy(source, target) {
  try {
    linkSync(source, target)
  } catch {
    copyFileSync(source, target)
  }
}

function copyTree(source, target, link) {
  const result = { count: 0, bytes: 0 }
  for (const rel of walk(source)) {
    const from = join(source, rel)
    const to = join(target, rel)
    mkdirSync(dirname(to), { recursive: true })
    if (link) linkOrCopy(from, to)
    else copyFileSync(from, to)
    result.count += 1
    result.bytes += statSync(from).size
  }
  return result
}

/** What a backup's manifest says, or null for a backup taken before there were manifests. */
function readManifest(rootPath, name) {
  try {
    const parsed = JSON.parse(readFileSync(join(filesDir(rootPath, name), 'manifest.json'), 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * A copy of the store, and of the files its rows point at.
 *
 * The database is written with `VACUUM INTO`, so it is a complete, consistent
 * file and not a copy of pages that were mid-write. The deliverable bodies are
 * content-addressed and never rewritten, so they are linked rather than
 * copied: a daily backup costs what changed, and deleting one backup never
 * touches another. The per-task attachment copies are named rather than
 * hashed, so they are copied.
 *
 * A file that cannot be copied does not cost the database backup: the backup
 * is taken without its files and says so.
 */
export function takeBackup({ db, rootPath, reason = 'manual' }) {
  const dir = backupsDir(rootPath)
  mkdirSync(dir, { recursive: true })
  backupSequence += 1
  const stamp = new Date().toISOString().replaceAll(':', '-')
  const name = `workbench-${stamp}-${process.pid}-${String(backupSequence).padStart(4, '0')}.sqlite`
  const target = join(dir, name)
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
  const size = statSync(target).size
  const at = nowIso()

  let files = null
  let filesError = null
  const sidecar = filesDir(rootPath, name)
  try {
    rmSync(sidecar, { recursive: true, force: true })
    const trees = {
      artifacts: copyTree(join(rootPath, 'workbench', 'artifacts'), join(sidecar, 'artifacts'), true),
      attachments: copyTree(join(rootPath, 'workbench', 'attachments'), join(sidecar, 'attachments'), false),
    }
    files = {
      count: trees.artifacts.count + trees.attachments.count,
      bytes: trees.artifacts.bytes + trees.attachments.bytes,
    }
    mkdirSync(sidecar, { recursive: true })
    // What the backup carries, in total and by kind: a restore reads the
    // totals, a person wondering what a backup holds reads the rest.
    writeFileSync(join(sidecar, 'manifest.json'), JSON.stringify({ version: 1, reason, at, files, trees }))
  } catch (error) {
    // Half a set of files is worse than none: a restore would take it for the
    // whole thing.
    rmSync(sidecar, { recursive: true, force: true })
    filesError = error instanceof Error ? error.message : String(error)
  }

  // A backup that could not be pruned is still a backup: an old file staying
  // behind is not worth failing the new one for.
  let pruned = 0
  const all = listBackups(rootPath)
  const automatic = all.filter((backup) => backup.kind !== 'manual').slice(KEPT.automatic)
  const manual = all.filter((backup) => backup.kind === 'manual').slice(KEPT.manual)
  for (const stale of [...automatic, ...manual]) {
    try {
      rmSync(join(dir, stale.name), { force: true })
      rmSync(filesDir(rootPath, stale.name), { recursive: true, force: true })
      pruned += 1
    } catch {
      // Left for the next backup to try again.
    }
  }
  return { name, path: target, size, at, pruned, kind: reason, files, filesError }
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
      const manifest = readManifest(rootPath, name)
      const reason = BACKUP_REASONS.includes(manifest?.reason) ? manifest.reason : 'manual'
      const counted = manifest?.files
      return {
        name,
        size: info.size,
        createdAt: info.mtime.toISOString(),
        mtimeMs: info.mtimeMs,
        // A backup with no manifest was taken by hand, before there were any
        // automatic ones.
        kind: reason,
        files: counted === null || counted === undefined || typeof counted !== 'object'
          ? null
          : { count: Number(counted.count ?? 0), bytes: Number(counted.bytes ?? 0) },
      }
    })
    .sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    .map(({ mtimeMs, ...backup }) => backup)
}

/**
 * Put a backup's deliverable files back beside the store it was taken with.
 *
 * Nothing is deleted. A body that is already there is the same body — the
 * store is content-addressed — so only what is missing is put back; a file
 * written after the backup was taken is left alone. The attachment copies a
 * stage reads are named rather than hashed, so they are put back as they were.
 *
 * Returns null when the backup has no files (it predates them, or they could
 * not be copied), what was put back otherwise.
 */
function restoreFiles(rootPath, name) {
  const sidecar = filesDir(rootPath, name)
  if (!existsSync(join(sidecar, 'manifest.json'))) return null
  const restored = { artifacts: 0, attachments: 0 }
  for (const rel of walk(join(sidecar, 'artifacts'))) {
    const to = join(rootPath, 'workbench', 'artifacts', rel)
    if (existsSync(to)) continue
    mkdirSync(dirname(to), { recursive: true })
    linkOrCopy(join(sidecar, 'artifacts', rel), to)
    restored.artifacts += 1
  }
  for (const rel of walk(join(sidecar, 'attachments'))) {
    const to = join(rootPath, 'workbench', 'attachments', rel)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(join(sidecar, 'attachments', rel), to)
    restored.attachments += 1
  }
  return restored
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
  // A staged restore replaces any earlier pending one, including a half-applied
  // attempt left by a boot whose swap failed; the next open must carry out the
  // backup named here, not the abandoned attempt.
  rmSync(`${marker}.applying`, { force: true })
  rmSync(`${dbPath}.restoring`, { force: true })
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
 * What restore is waiting for the next start, if any. A marker left in the
 * applying state by an interrupted boot still names a restore the next open
 * will retry, so it counts as pending too. An unreadable marker still counts:
 * canceling it is how a person gets out of it.
 */
export function stagedRestoreInfo({ dbPath } = {}) {
  const staged = `${dbPath}.restore`
  const applying = `${dbPath}.restore.applying`
  const applyingActive = existsSync(applying)
  if (!applyingActive && !existsSync(staged)) return null
  let request = null
  try {
    request = JSON.parse(readFileSync(applyingActive ? applying : staged, 'utf8'))
  } catch {
    // A marker nobody can read has no name or time; it can still be canceled.
  }
  const backup = typeof request?.backup === 'string' ? request.backup : null
  return {
    name: backup === null ? null : basename(backup),
    backup,
    stagedAt: typeof request?.stagedAt === 'string' ? request.stagedAt : null,
    stagedBy: typeof request?.stagedBy === 'string' ? request.stagedBy : null,
    applying: applyingActive,
  }
}

/**
 * Remove a staged restore without starting anything. The next open of the
 * store finds no marker and uses the current store.
 */
export function cancelStagedRestore({ dbPath } = {}) {
  const info = stagedRestoreInfo({ dbPath })
  if (info === null) conflict('no restore is staged', {})
  for (const suffix of ['.restore', '.restore.applying', '.restore.tmp', '.restoring']) {
    rmSync(`${dbPath}${suffix}`, { force: true })
  }
  return { canceled: true, ...info }
}

/**
 * Why a staged restore has to wait, or null when nothing holds the store.
 *
 * The row is read read-only and put to the lease's own verdict, so "still
 * held" means here what it means everywhere else: the holder's pid on this
 * host, the grace a sleeping machine gets, the expiry. A row this process
 * holds itself counts as held, because the connection that row belongs to is
 * still open and writing — a newer instance in the same process takes such a
 * row at once, and would call it free.
 *
 * A row is not the only way a store is held. A process that released its
 * lease on unload keeps its connection open on purpose (the host's surviving
 * handler still answers through it), and a store that cannot answer has no
 * row to ask about at all; in both cases the connection is still open and
 * still writing, so the open connections of this process are asked next. A
 * store that cannot answer and that nobody in this process has open is not
 * held: the restore goes ahead as it did before.
 */
function restoreBlockedBy(dbPath) {
  if (!existsSync(dbPath)) return null
  let row = null
  let db
  let readable = true
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 5000')
    row = db.prepare('SELECT * FROM process_lease WHERE id = 1').get() ?? null
  } catch {
    // A store that is not a database, or one from before there was a lease,
    // has no holder to ask about.
    readable = false
  } finally {
    try { db?.close() } catch { /* nothing to close */ }
  }
  if (readable) {
    const verdict = leaseVerdict(row)
    if (verdict === 'same_process') return 'this process still has the store open'
    if (verdict === 'held') return 'another process holds the lease'
    if (verdict === 'sleeping') return 'the holder has not renewed its lease yet'
  }
  if (hasOpenStore(dbPath)) return 'this process still has the store open'
  return null
}

/**
 * Carry out a staged restore, if there is one, before the store is opened.
 *
 * Returns null when nothing was staged, `{ applied, from, replaced }` when the
 * backup is now the store, and `{ failed, from }` when it could not be: a
 * backup that no longer passes is dropped rather than kept as a boot loop, a
 * failure of the swap itself is retried by the next open. `{ deferred,
 * reason }` leaves the marker exactly as it is because a process still holds
 * the store: the owner's next real start carries it out, not this one.
 */
export function applyPendingRestore(dbPath, { rootPath = null } = {}) {
  const staged = `${dbPath}.restore`
  const applying = `${dbPath}.restore.applying`
  if (!existsSync(staged) && !existsSync(applying)) return null
  // Reading the row can leave an empty log beside a store nothing had open,
  // so the swap below finds the files as they were. That is done only when
  // the restore goes ahead: a store somebody holds is left as it was found.
  const sidecars = ['-wal', '-shm'].map((side) => ({ path: dbPath + side, existed: existsSync(dbPath + side) }))
  const blocked = restoreBlockedBy(dbPath)
  if (blocked !== null) return { deferred: true, reason: blocked }
  for (const side of sidecars) {
    if (!side.existed) rmSync(side.path, { force: true })
  }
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
    // The stores earlier restores replaced are kept beside this one, the
    // newest few of them.
    for (const name of replacedStores(dbPath).slice(0, -KEPT_REPLACED)) {
      for (const suffix of ['', '-wal', '-shm']) {
        rmSync(join(dirname(dbPath), name + suffix), { force: true })
      }
    }
    // The files are put back only for a caller that says where the store's
    // home is; without it the database is restored on its own.
    let files = null
    if (typeof rootPath === 'string' && rootPath !== '') {
      try {
        files = restoreFiles(rootPath, basename(backup))
      } catch (error) {
        files = { failed: error instanceof Error ? error.message : String(error) }
      }
    }
    return { applied: true, from: backup, replaced: existsSync(replaced) ? replaced : null, files }
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error), from: null }
  }
}
