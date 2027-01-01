/**
 * Which stores this process has open.
 *
 * A restore swaps the store file for a backup, and swapping a file under an
 * open connection is how one store becomes two: the connection keeps writing
 * to the file it opened, which is no longer the store, and what it writes is
 * lost with it. The lease row cannot say that on its own — a process that
 * released its lease on unload keeps its connection open on purpose, so that
 * the host's surviving handler can still answer — so every connection this
 * process opens is recorded here, and a restore waits while one of them is
 * still open.
 *
 * The registry lives on `globalThis` under a well-known symbol, like the lease
 * registry: it has to be shared by every copy of this module a host has
 * loaded, including the one a plugin re-applied beside an older one.
 */

import { resolve } from 'node:path'

const REGISTRY = Symbol.for('dsh.workbench.openStores')

function registry() {
  const global = globalThis
  if (!global[REGISTRY]) global[REGISTRY] = new Map()
  return global[REGISTRY]
}

/** Whether a connection still holds its file. A connection that cannot say is taken to hold it. */
const isOpen = (db) => db?.isOpen !== false

/**
 * Record a connection as open. Connections of this store that have since been
 * closed are forgotten on the way in, so a host that reloads the plugin for
 * years does not collect them.
 */
export function trackOpenStore(dbPath, db) {
  const key = resolve(dbPath)
  const stores = registry()
  const open = stores.get(key) ?? new Set()
  for (const other of open) {
    if (!isOpen(other)) open.delete(other)
  }
  open.add(db)
  stores.set(key, open)
}

/** Whether this process still has a connection to the store at `dbPath` open. */
export function hasOpenStore(dbPath) {
  const open = registry().get(resolve(dbPath))
  if (open === undefined) return false
  for (const db of open) {
    if (isOpen(db)) return true
  }
  return false
}
