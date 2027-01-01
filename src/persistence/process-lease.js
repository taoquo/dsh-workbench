/**
 * One process at a time owns the workbench store.
 *
 * The store is a file, and two hosts can open it: the desktop app and a
 * `dsh web` instance, or a plugin the host applied twice. Reading is fine.
 * What must not happen twice is the work that moves on its own — boot
 * recovery, the outbox dispatcher, interval triggers, the workspace sweep —
 * because each of them acts on what it believes is the whole truth: a second
 * process sees the first one's live stage as "not held by my runtime", marks
 * it lost and starts a replacement, and two agents then write one worktree.
 *
 * The lease is one row. Its holder renews it on a timer; a process that finds
 * it held stands by — it reads, and it refuses every command — until the row
 * is free, the holder's process is gone, or the lease has run out.
 *
 * Three details make the difference between a lease that works and one that
 * only looks like it does:
 *
 *   - The holder is a process, not a timer. A machine that sleeps stops every
 *     timer, so a lease that only looked at its expiry would be taken from a
 *     holder that is alive and still running its stages. While the holder's
 *     process exists, its lease survives an expiry for a bounded grace.
 *   - The process id is only trusted on the same host, and only for that
 *     grace, so a reused id or a shared filesystem cannot hold a lease for ever.
 *   - A newer instance in the same process (the host re-applied the plugin)
 *     takes the lease at once and the older ones are told, instead of all of
 *     them believing they hold it until one heartbeat passes.
 */

import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { hostname as hostName } from 'node:os'
import { resolve } from 'node:path'
import { conflict } from '../domain/errors.js'
import { setWriteFence, transaction } from './db.js'

/** How long a lease holds without a renewal. */
export const LEASE_TTL_MS = 20_000
/** How long a lease whose holder is still alive may run past its expiry. */
export const LEASE_PID_GRACE_MS = 10 * 60_000

/** The in-process registry of live leases, by store. */
const REGISTRY = Symbol.for('dsh.workbench.leases')

function registry() {
  const global = globalThis
  if (!global[REGISTRY]) global[REGISTRY] = new Map()
  return global[REGISTRY]
}

/**
 * Which file is at `path`, as a value two looks can be compared by. Null
 * when nothing is there, or when the filesystem does not number its files: a
 * store that cannot be told from another one is not guarded.
 */
function fileIdentity(path) {
  try {
    const info = statSync(path)
    return Number.isFinite(info.ino) && info.ino > 0 ? `${info.dev}:${info.ino}` : null
  } catch {
    return null
  }
}

/** Does this process id exist? A signal of 0 asks without sending anything. */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means it exists and this process may not signal it.
    return error?.code === 'EPERM'
  }
}

/**
 * What a lease row says about who may take it, from where one process stands.
 * `held` is another process with time on its lease; `sleeping` is a holder
 * that is alive but past its expiry; `same_process` is an older instance of
 * this process, which cannot keep the lease against the one that replaced it;
 * `dead` and `expired` are rows nobody holds any more.
 *
 * A caller that only needs to know whether the store is still in someone's
 * hands asks this, so "still held" means the same thing everywhere.
 */
export function leaseVerdict(row, { host = hostName(), pid = process.pid, alive = pidAlive } = {}, now = Date.now()) {
  if (row === null || row === undefined) return 'free'
  const sameHost = row.hostname === host
  if (sameHost && Number(row.pid) === pid) return 'same_process'
  if (sameHost && !alive(Number(row.pid))) return 'dead'
  const expires = Date.parse(row.expires_at)
  if (!Number.isFinite(expires) || expires <= now) {
    return sameHost && alive(Number(row.pid)) && expires + LEASE_PID_GRACE_MS > now ? 'sleeping' : 'expired'
  }
  return 'held'
}

export function createProcessLease(db, options = {}) {
  const {
    dbPath = null,
    owner = `dsh-${process.pid}-${randomUUID().slice(0, 8)}`,
    ttlMs = LEASE_TTL_MS,
    heartbeatMs = Math.max(1_000, Math.floor(ttlMs / 4)),
    clock = () => Date.now(),
    host = hostName(),
    pid = process.pid,
    alive = pidAlive,
  } = options

  const iso = (ms) => new Date(ms).toISOString()
  const key = dbPath === null ? null : resolve(dbPath)
  // The file this connection was opened on. A lease is taken through that
  // connection, so it may only be taken while that file is still the store
  // (see `acquire`).
  const opened = key === null ? null : fileIdentity(key)

  const q = {
    read: db.prepare('SELECT * FROM process_lease WHERE id = 1'),
    insert: db.prepare(
      `INSERT INTO process_lease (id, owner, hostname, pid, acquired_at, renewed_at, expires_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
    ),
    take: db.prepare(
      `UPDATE process_lease SET owner = ?, hostname = ?, pid = ?, acquired_at = ?, renewed_at = ?, expires_at = ?
       WHERE id = 1`,
    ),
    renew: db.prepare('UPDATE process_lease SET renewed_at = ?, expires_at = ? WHERE id = 1 AND owner = ?'),
    release: db.prepare('DELETE FROM process_lease WHERE id = 1 AND owner = ?'),
  }

  /** 'active' while this process owns the work; 'standby' while another does. */
  let state = 'standby'
  /** Why this process is standing by, when it is. */
  let reason = null
  /** The row as it was at the last look; null when the store had none. */
  let holder = null
  /** When the store first failed to answer a renewal since the last one that worked. */
  let silentSince = null
  let timer = null
  let onHeld = null
  let onLost = null

  const mapHolder = (row) => (row === null || row === undefined ? null : {
    owner: row.owner,
    hostname: row.hostname,
    pid: Number(row.pid),
    acquiredAt: row.acquired_at,
    renewedAt: row.renewed_at,
    expiresAt: row.expires_at,
  })

  /**
   * What the row says about who may take it, for this lease. `ours` is this
   * lease's own row; every other verdict comes from `leaseVerdict`.
   */
  function verdictFor(row, now) {
    if (row !== null && row !== undefined && row.owner === owner) return 'ours'
    return leaseVerdict(row, { host, pid, alive }, now)
  }

  /** Why a row this process may not take is still held. */
  function refusalFor(verdict) {
    return verdict === 'sleeping'
      ? 'the holder has not renewed its lease yet'
      : 'another process holds the lease'
  }

  function becomeActive(row) {
    holder = mapHolder(row)
    reason = null
    if (state === 'active') return
    state = 'active'
    onHeld?.()
  }

  function lose(why, row = null) {
    if (row !== null) holder = mapHolder(row)
    reason = why
    if (state !== 'active') return
    state = 'standby'
    onLost?.(why)
  }

  // Every write this process makes goes through `transaction()`, and every
  // one of those asks the lease row first, inside its transaction. A process
  // that no longer owns the store writes nothing, whatever it believed when
  // the command it is in the middle of began — and a standby, which has never
  // owned the store, is left to the checks that refuse its commands.
  setWriteFence(db, () => {
    if (state !== 'active') return
    const row = q.read.get() ?? null
    if (row !== null && row.owner === owner) return
    lose('another process took the lease', row)
    conflict('another workbench process took the store; nothing was written', {
      reason: 'lease_lost',
      owner,
      holder: mapHolder(row),
    })
  })

  /**
   * Take the lease if it can be taken. True when this process owns it
   * afterwards. A store that cannot answer is not a lease: the answer is
   * "not held", and the next heartbeat asks again.
   */
  function acquire() {
    // A restore that replaced the store while this process had it open (its
    // lease was not held at that moment, so nothing held the restore back)
    // left this connection on the old file. Taking the lease now would make
    // this process the owner of a store that is no longer the one at its
    // path: recovery, dispatch and every write would go to a file nobody
    // reads. The instance stays read-only until the host is restarted.
    if (opened !== null && fileIdentity(key) !== opened) {
      lose('the store file was replaced while this process had it open')
      return false
    }
    let outcome
    try {
      outcome = transaction(db, () => {
        const row = q.read.get() ?? null
        const now = clock()
        const verdict = verdictFor(row, now)
        if (verdict === 'ours') {
          q.renew.run(iso(now), iso(now + ttlMs), owner)
        } else if (verdict === 'free') {
          q.insert.run(owner, host, pid, iso(now), iso(now), iso(now + ttlMs))
        } else if (verdict !== 'held' && verdict !== 'sleeping') {
          q.take.run(owner, host, pid, iso(now), iso(now), iso(now + ttlMs))
        } else {
          return { held: false, verdict, row }
        }
        return { held: true, verdict, row: q.read.get() ?? row }
      })
    } catch (error) {
      lose(`the lease could not be read: ${error?.message ?? error}`)
      return false
    }
    if (!outcome.held) {
      lose(refusalFor(outcome.verdict), outcome.row)
      return false
    }
    // An older instance of this process was the holder. It cannot keep the
    // lease against the instance that replaced it, and is told now rather
    // than when its next heartbeat fails.
    if (outcome.verdict === 'same_process' && key !== null) {
      for (const other of registry().get(key) ?? []) {
        if (other !== lease) other.superseded()
      }
    }
    becomeActive(outcome.row)
    return true
  }

  /**
   * Extend the lease this process holds. False once another process has taken
   * it. A store that could not answer (busy, closed) is not a verdict: the
   * lease stands and the next heartbeat asks again.
   */
  function renew() {
    if (state !== 'active') return false
    try {
      const now = clock()
      if (q.renew.run(iso(now), iso(now + ttlMs), owner).changes > 0) {
        silentSince = null
        holder = { ...(holder ?? {}), renewedAt: iso(now), expiresAt: iso(now + ttlMs) }
        return true
      }
      lose('another process took the lease', q.read.get() ?? null)
      return false
    } catch {
      // A store that could not answer is not a verdict, but it is not a
      // renewal either. After one lease period of silence this process can no
      // longer say it holds the lease: it stands down rather than keep
      // writing beside whoever takes it.
      const now = clock()
      if (silentSince === null) silentSince = now
      if (now - silentSince >= ttlMs) {
        lose('the store could not be reached to renew the lease')
        return false
      }
      return state === 'active'
    }
  }

  function tick() {
    if (state === 'active') renew()
    else acquire()
  }

  const lease = {
    owner,

    get state() {
      return state
    },

    /** What a reader may know: who owns the work, and why this process does not. */
    info() {
      return {
        mode: state,
        owner,
        reason,
        holder: state === 'active' ? null : holder,
      }
    },

    acquire,
    renew,

    /** Give the lease up. Only the holder's own row is removed. */
    release() {
      try {
        q.release.run(owner)
      } catch {
        // A store that is already closed has no row left to remove.
      }
      if (state === 'active') lose('released')
      else reason = 'released'
      forget()
    },

    /**
     * Keep the lease current: renew while held, look again while standing by.
     * Callbacks fire on a change of state, never for the state it starts in.
     */
    start({ onHeld: held = null, onLost: lost = null } = {}) {
      onHeld = held
      onLost = lost
      if (timer !== null) return
      timer = setInterval(tick, heartbeatMs)
      timer.unref?.()
    },

    stop() {
      if (timer !== null) clearInterval(timer)
      timer = null
    },

    /** A newer instance of this process took over; this one stands down at once. */
    superseded() {
      lose('a newer workbench instance in this process took over')
    },
  }

  function forget() {
    if (key === null) return
    const live = registry().get(key)
    if (live === undefined) return
    live.delete(lease)
    if (live.size === 0) registry().delete(key)
  }

  if (key !== null) {
    const live = registry().get(key) ?? new Set()
    live.add(lease)
    registry().set(key, live)
  }

  return lease
}
