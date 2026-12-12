/**
 * What an operator needs: the outbox, the runtime, the store's integrity, a
 * backup, the workspace policy and the effective settings.
 *
 * These are the commands behind the settings and diagnostics screens, and
 * every one of them that changes something requires a person.
 */

import { mkdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { transaction, databaseInfo } from '../../persistence/db.js'
import { nowIso } from '../../domain/ids.js'
import { validation } from '../../domain/errors.js'
import { AUTONOMY, bounded, oneOf, stringList } from '../validators.js'
import { integrityOf } from '../../persistence/integrity.js'
import {
  backupsDir, listBackups as backupsIn, stageRestore,
} from '../../persistence/store-recovery.js'
import { createCommand } from '../command.js'

/** How many backups are kept. Older ones are not history anyone reads. */
const BACKUPS_KEPT = 10

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createOperationCommands(ctx) {
  const {
    db, dbPath, rootPath, workspaceRoot, pluginVersion, workspaces, worktreesDir, repo, ro, actorOf,
    definitions, registry, runtimeStatus
  } = ctx
  const command = createCommand(ctx)

  function runtimeInfo() {
    // What the deployment is configured for, and whether it can run: this is
    // the one place that answers while the adapter itself cannot.
    const status = runtimeStatus()
    const selected = status.adapter
    return {
      selected: status.name,
      available: status.available,
      reason: status.reason,
      adapters: registry.list().map((adapter) => ({
        ...adapter,
        capabilities: {
          steer: typeof registry.get(adapter.name)?.steer === 'function',
          interrupt: typeof registry.get(adapter.name)?.interrupt === 'function',
        },
      })),
      host: selected?.host ?? null,
      // What the client may offer for the selected runtime. `activity` is the
      // workbench's own stream, so it is always there; the other two are the
      // adapter's to provide.
      capabilities: {
        steer: typeof selected?.steer === 'function',
        interrupt: typeof selected?.interrupt === 'function',
        activity: true,
      },
    }
  }

  /**
   * A copy of the store, written with `VACUUM INTO`. It is a file operation
   * and a database operation in one, so no transaction wraps it.
   */
  let backupSequence = 0
  const runBackup = command({ tx: false, operator: 'backing up the store' }, (_input, _actor, { event }) => {
    const dir = backupsDir(rootPath)
    mkdirSync(dir, { recursive: true })
    // Milliseconds, the process, and a counter: two backups taken in the same
    // millisecond by the same process are still two files.
    backupSequence += 1
    const stamp = new Date().toISOString().replaceAll(':', '-')
    const target = join(dir, `workbench-${stamp}-${process.pid}-${String(backupSequence).padStart(4, '0')}.sqlite`)
    db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
    const size = statSync(target).size
    // A backup that could not be pruned is still a backup: an old file staying
    // behind is not worth failing the new one for.
    let pruned = 0
    try {
      for (const stale of backupsIn(rootPath).slice(BACKUPS_KEPT)) {
        unlinkSync(join(dir, stale.name))
        pruned += 1
      }
    } catch {
      // Left for the next backup to try again.
    }
    event('workspace.backed_up', { path: target, size, pruned }, {
      aggregateType: 'workspace',
      aggregateId: repo.defaultIds().workspaceId,
    })
    return { path: target, size, at: nowIso(), pruned }
  })

  return {
    listOutbox(limit = 100, status = null) {
      return ro.listOutbox(bounded(limit, { fallback: 100, max: 500, cap: true }), status)
    },

    runtimeInfo,

    integrity() {
      return integrityOf(db)
    },

    /** The caller names no request and no task: only who is asking. */
    backup: (actor) => runBackup({}, actor),

    /** The backups a restore can name, newest first. */
    listBackups() {
      return backupsIn(rootPath)
    },

    /**
     * Put a backup back. The running store is not touched: the request is
     * checked and staged, and the next start of the host makes it the store.
     */
    restore: command({ tx: false, operator: 'restoring a backup' }, ({ name } = {}, actor, { event }) => {
      const staged = stageRestore({ rootPath, dbPath }, name, actorOf(actor))
      // The record of the decision belongs to the store being replaced; the
      // backup that takes its place was taken before this existed.
      event('workspace.restore_staged', {
        name: staged.name, path: staged.path, schemaVersion: staged.schemaVersion,
      }, { aggregateType: 'workspace', aggregateId: repo.defaultIds().workspaceId })
      return staged
    }),

    /**
     * Forget the outbox rows that finished more than `retentionDays` ago.
     * Delivered and skipped rows are history; pending and failed rows are not.
     */
    pruneOutbox: command({ tx: true }, ({ retentionDays } = {}) => {
      const days = bounded(retentionDays, { field: 'retentionDays', fallback: 30, min: 1, max: 3650 })
      const before = new Date(Date.now() - days * 86_400_000).toISOString()
      return { deleted: ro.pruneFinishedOutbox(before), before }
    }),

    /**
     * The workspace is where permissions live: readable roots, network class,
     * default autonomy, and an optional tool subset. A task inherits it and
     * can only add explicit read-only mounts.
     */
    workspaceInfo() {
      return repo.workspaceInfo()
    },

    updateWorkspacePolicy: command({ tx: true, human: 'changing the workspace policy' }, (input = {}, actor, { event }) => {
      const source = input.policy ?? input
      if (source === null || typeof source !== 'object' || Array.isArray(source)) {
        validation('policy must be an object', { field: 'policy' })
      }
      const current = repo.workspaceInfo()?.policy ?? {}
      const next = { ...current }
      if (source.readRoots !== undefined) next.readRoots = stringList(source.readRoots, 'readRoots')
      if (source.writeRoots !== undefined) next.writeRoots = stringList(source.writeRoots, 'writeRoots')
      if (source.network !== undefined) {
        if (source.network !== true && source.network !== false
          && source.network !== 'web-read' && source.network !== 'web-full' && source.network !== 'none') {
          validation('network must be true, false, web-read, web-full or none', { field: 'network' })
        }
        next.network = source.network
      }
      if (source.maxAutonomy !== undefined) {
        next.maxAutonomy = oneOf(source.maxAutonomy, AUTONOMY, 'maxAutonomy', null)
      }
      // The default a new task starts with. It is still capped by maxAutonomy
      // at run time, so setting it never widens what the workspace allows.
      if (source.defaultAutonomy !== undefined) {
        next.defaultAutonomy = oneOf(source.defaultAutonomy, AUTONOMY, 'defaultAutonomy', null)
      }
      if (source.tools !== undefined) {
        if (source.tools !== null && !Array.isArray(source.tools)) {
          validation('tools must be an array or null', { field: 'tools' })
        }
        next.tools = source.tools === null
          ? null
          : source.tools.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
            .map((entry) => entry.trim())
      }
      // The scripts a run's worktree runs around its stages. Each is a shell
      // command line; null or an empty string removes one. A merge, not a
      // replace: a caller that only changes `setup` keeps `cleanup`.
      if (source.scripts !== undefined) {
        if (source.scripts === null) {
          delete next.scripts
        } else {
          if (typeof source.scripts !== 'object' || Array.isArray(source.scripts)) {
            validation('scripts must be an object or null', { field: 'scripts' })
          }
          const scripts = { ...(current.scripts ?? {}) }
          for (const key of ['setup', 'cleanup']) {
            if (source.scripts[key] === undefined) continue
            const value = source.scripts[key]
            if (value === null || value === '') {
              delete scripts[key]
              continue
            }
            if (typeof value !== 'string') validation(`scripts.${key} must be a string`, { field: `scripts.${key}` })
            scripts[key] = value.trim()
          }
          if (source.scripts.envPassthrough !== undefined) {
            scripts.envPassthrough = stringList(source.scripts.envPassthrough, 'scripts.envPassthrough')
          }
          next.scripts = scripts
        }
      }
      const saved = repo.updateWorkspacePolicy(next)
      event('workspace.policy_updated', {
        // The environment names a run's scripts may pass through are part of
        // the record, next to the policy itself.
        policy: next, envPassthrough: next.scripts?.envPassthrough ?? [],
      }, { aggregateType: 'workspace', aggregateId: saved.id })
      return saved
    }),

    settings() {
      return {
        ...databaseInfo(db, dbPath),
        pluginVersion,
        rootPath,
        // Where a run works when it has no worktree of its own: the directory
        // the "writable execution" switch governs, which is not the store home.
        workspaceRoot: workspaceRoot ?? repo.workspaceInfo()?.rootPath ?? rootPath,
        workspace: repo.workspaceInfo(),
        outbox: repo.outboxCounts(),
        stats: repo.stats(),
        runtime: runtimeInfo(),
        workflows: definitions.length,
        // Whether a workflow that changes files can be given a worktree here.
        workspaces: { available: workspaces !== null, worktreesDir },
      }
    }
  }
}
