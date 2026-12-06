import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/persistence/db.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { registryOf } from './helpers.js'

/**
 * Fixture for the orchestration suite: a real SQLite store and a complete
 * service whose runtime is deterministic (stepMs 0) unless a test overrides it.
 */
export function withWorkbench(fn, options = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'dsh-workbench-'))
  const dbPath = join(dir, `${options.name ?? 'workbench'}.sqlite`)
  const db = openDatabase(dbPath)
  const warnings = []
  const service = createWorkbenchService({
    db,
    dbPath,
    rootPath: dir,
    warn: (message) => warnings.push(message),
    registry: registryOf(options.runtime ?? createLocalRuntime({ stepMs: 0 })),
    ...(options.service ?? {}),
  })

  /** Drain the outbox until nothing is due. Returns every drain summary. */
  const drain = (rounds = 30) => {
    const summaries = []
    for (let i = 0; i < rounds; i += 1) {
      const summary = service.dispatch({ limit: 25 })
      summaries.push(summary)
      if (summary.claimed === 0) break
    }
    return summaries
  }

  /** Drain the workspace half of the outbox (prepare, commit, cleanup) until nothing is due. */
  const drainAsync = async (rounds = 30) => {
    const summaries = []
    for (let i = 0; i < rounds; i += 1) {
      const summary = await service.dispatchAsync({ limit: 25 })
      summaries.push(summary)
      if (summary.claimed === 0) break
    }
    return summaries
  }

  const cleanup = () => {
    try {
      service.stopDispatcher()
    } catch { /* no dispatcher started */ }
    try { db.close() } catch { /* already closed */ }
    if (options.keepDir !== true) rmSync(dir, { recursive: true, force: true })
  }
  let outcome
  try {
    outcome = fn({ db, dbPath, dir, service, drain, drainAsync, warnings })
  } catch (error) {
    cleanup()
    throw error
  }
  // An async suite keeps the database open until it settles; a sync one keeps
  // today's behaviour (the callback cannot touch the store afterwards anyway).
  if (outcome !== null && typeof outcome?.then === 'function') return outcome.finally(cleanup)
  cleanup()
  return outcome
}

/** Create a ready WorkItem with one required criterion. */
export function readyItem(service, overrides = {}) {
  return service.createWorkItem({
    title: 'Do the thing',
    objective: 'The thing is done and checked',
    type: 'engineering',
    acceptanceCriteria: ['thing is done'],
    status: 'ready',
    ...overrides,
  })
}

/** A runtime that starts nothing and holds nothing — models a dead worker. */
export function inertRuntime() {
  return {
    name: 'inert',
    available: true,
    reason: null,
    startAssignment() {
      throw new Error('inert runtime cannot start assignments')
    },
    cancel: () => false,
    pending: () => [],
  }
}
