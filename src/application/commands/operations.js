/**
 * What an operator needs: the outbox, the runtime, the store's integrity, a
 * backup, the workspace policy and the effective settings.
 *
 * These are the commands behind the settings and diagnostics screens, and
 * every one of them that changes something requires a person.
 */

import { existsSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { transaction, databaseInfo } from '../../persistence/db.js'
import { conflict, validation } from '../../domain/errors.js'
import { parseModelRef } from '../../domain/model-ref.js'
import { bounded, stringList } from '../validators.js'
import { applyPolicyUpdate } from '../policy.js'
import { integrityOf } from '../../persistence/integrity.js'
import {
  cancelStagedRestore, listBackups as backupsIn, stageRestore, stagedRestoreInfo, takeBackup,
} from '../../persistence/store-recovery.js'
import { createGit } from '../git.js'
import { expandHome } from '../runs.js'
import { createCommand } from '../command.js'

/** How old the newest backup may be before the workbench takes one of its own. */
const AUTO_BACKUP_MAX_AGE_MS = 24 * 60 * 60_000

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createOperationCommands(ctx) {
  const {
    db, dbPath, rootPath, workspaceRoot, pluginVersion, workspaces, worktreesDir, repo, ro, actorOf,
    definitions, registry, runtimeStatus, processInfo, assertWritable, warn
  } = ctx
  const command = createCommand(ctx)
  // The root is checked with git in the same restricted environment a run
  // uses: the configured PATH, no prompt, no user hooks.
  const git = createGit()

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
   * A copy of the store and of the files its rows point at. It is a file
   * operation and a database operation in one, so no transaction wraps it.
   */
  function writeBackup(reason, actor) {
    const backup = takeBackup({ db, rootPath, reason })
    repo.appendEvent({
      aggregateType: 'workspace',
      aggregateId: repo.defaultIds().workspaceId,
      type: 'workspace.backed_up',
      payload: {
        path: backup.path, size: backup.size, pruned: backup.pruned, reason, files: backup.files,
        ...(backup.filesError === null ? {} : { filesError: backup.filesError }),
      },
      actor,
    })
    return backup
  }

  const runBackup = command({ tx: false, operator: 'backing up the store' }, (_input, actor) =>
    writeBackup('manual', actorOf(actor)))

  /**
   * The workbench's own backup, when one is due: a store whose newest backup
   * is more than a day old gets a new one. It never throws — a backup that
   * could not be taken is a warning, not a failure of whatever asked — and it
   * only ever adds: the backups it rotates are its own.
   */
  function autoBackup({ maxAgeMs = AUTO_BACKUP_MAX_AGE_MS, now = Date.now() } = {}) {
    assertWritable()
    const newest = backupsIn(rootPath)[0]
    if (newest !== undefined && Date.parse(newest.createdAt) > now - maxAgeMs) {
      return { taken: false, reason: 'recent', newest: newest.name }
    }
    try {
      return { taken: true, backup: writeBackup('scheduled', 'system:backup') }
    } catch (error) {
      const detail = error?.message ?? String(error)
      warn(`workbench: the scheduled backup failed: ${detail}`)
      return { taken: false, reason: 'failed', detail }
    }
  }
  ctx.autoBackup = autoBackup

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

    /** The backups a restore can name, newest first: what kind each is, and whether it has its files. */
    listBackups() {
      return backupsIn(rootPath)
    },

    autoBackup,

    /**
     * Put a backup back. The running store is not touched: the request is
     * checked and staged, and the next start of the host makes it the store.
     */
    restore: command({ tx: false, operator: 'restoring a backup' }, ({ name } = {}, actor, { event }) => {
      const staged = stageRestore({ rootPath, dbPath }, name, actorOf(actor))
      // What is being replaced is kept, so a restore done by mistake is undone
      // by restoring this one. A store that cannot be backed up is still
      // restorable; the person is told the copy is missing.
      let safetyBackup = null
      try {
        safetyBackup = writeBackup('before-restore', actorOf(actor)).name
      } catch (error) {
        warn(`workbench: the store could not be backed up before the restore: ${error?.message ?? error}`)
      }
      // The record of the decision belongs to the store being replaced; the
      // backup that takes its place was taken before this existed.
      event('workspace.restore_staged', {
        name: staged.name, path: staged.path, schemaVersion: staged.schemaVersion, safetyBackup,
      }, { aggregateType: 'workspace', aggregateId: repo.defaultIds().workspaceId })
      return { ...staged, safetyBackup }
    }),

    /** The restore waiting for the next start, if one was staged. */
    restoreStatus() {
      return { staged: stagedRestoreInfo({ dbPath }) }
    },

    /**
     * Drop a staged restore. Nothing about the running store changes, and the
     * next start finds no marker and keeps the current store.
     */
    cancelRestore: command({ tx: false, operator: 'canceling a staged restore' }, (_input, _actor, { event }) => {
      const canceled = cancelStagedRestore({ dbPath })
      event('workspace.restore_canceled', {
        name: canceled.name, backup: canceled.backup, stagedAt: canceled.stagedAt,
      }, { aggregateType: 'workspace', aggregateId: repo.defaultIds().workspaceId })
      return canceled
    }),

    /**
     * Forget the outbox rows that finished more than `retentionDays` ago.
     * Delivered and skipped rows are history; pending and failed rows are not.
     */
    pruneOutbox: command({ tx: true, operator: 'pruning the outbox' }, ({ retentionDays } = {}) => {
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
      const next = applyPolicyUpdate(current, source)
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
      // Which model each role runs on. The workbench cannot write the host's
      // model configuration; what it can do is choose, per role, the model
      // the stage's own agent is created with. A merge, like scripts: a caller
      // that names one role leaves the others alone, and null or an empty
      // string removes that role's route.
      if (source.models !== undefined) {
        if (source.models === null) {
          delete next.models
        } else {
          if (typeof source.models !== 'object' || Array.isArray(source.models)) {
            validation('models must be an object or null', { field: 'models' })
          }
          const roles = new Set(definitions.flatMap((definition) =>
            definition.manifest.stages.map((stage) => stage.agentProfile)))
          const models = { ...(current.models ?? {}) }
          for (const [profile, ref] of Object.entries(source.models)) {
            if (!roles.has(profile)) {
              validation(`models.${profile} is not a role in any workflow`, { field: `models.${profile}` })
            }
            if (ref === null || ref === '') {
              delete models[profile]
              continue
            }
            if (parseModelRef(ref) === null) {
              validation(`models.${profile} must be provider/model[/effort]`, { field: `models.${profile}` })
            }
            models[profile] = ref.trim()
          }
          if (Object.keys(models).length === 0) delete next.models
          else next.models = models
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

    /**
     * Point the workspace at another repository. The root is where a run
     * works when it has no worktree of its own and the repository a run's
     * worktree is cut from, so it has to be the root of a git repository with
     * a commit. Nothing may still be in flight: a run that has not finished
     * or a worktree that still holds uncommitted changes stays with the
     * repository it was started in, so changing the root underneath it is
     * refused with the reason. A person's decision, stored in the workspace
     * row and remembered across restarts.
     */
    setWorkspaceRoot: command({ tx: false, human: 'changing the workspace root' }, async (input = {}, actor, { event }) => {
      const raw = typeof input.path === 'string' ? input.path.trim() : ''
      if (raw === '') validation('path must be the directory of the repository', { field: 'path', reason: 'required' })
      const expanded = expandHome(raw)
      if (!isAbsolute(expanded)) validation('path must be an absolute path', { field: 'path', reason: 'not_absolute' })
      const target = resolve(expanded)
      let stats = null
      try { stats = statSync(target) } catch { stats = null }
      if (stats === null || !stats.isDirectory()) {
        validation(`${target} is not an existing directory`, { field: 'path', reason: 'not_a_directory' })
      }
      let isRoot = false
      try {
        isRoot = await git.isRepoRoot(target)
      } catch (error) {
        validation(`git could not inspect ${target}: ${error?.message ?? error}`, { field: 'path', reason: 'git_unavailable' })
      }
      if (!isRoot) validation(`${target} is not the root of a git repository`, { field: 'path', reason: 'not_a_repo' })
      let head = null
      try { head = await git.head(target) } catch { head = null }
      if (head === null) validation(`${target} has no commit to start from`, { field: 'path', reason: 'no_commits' })

      const current = repo.workspaceInfo()
      if (current !== null && current.rootPath === target) return { ...current, changed: false }

      const unfinished = []
      for (const status of ['running', 'waiting_approval', 'paused', 'blocked']) {
        for (const run of ro.listRunsByStatus(status, 500)) unfinished.push({ runId: run.id, status })
      }
      if (unfinished.length > 0) {
        conflict(
          `${unfinished.length} run(s) have not finished; finish or cancel them before moving the workspace`,
          { reason: 'unfinished_runs', runs: unfinished },
        )
      }
      const dirty = []
      for (const workspace of ro.listRunWorkspaces()) {
        if (workspace.status === 'removed' || !existsSync(workspace.path)) continue
        let changes = []
        try { changes = await git.statusPorcelain(workspace.path) } catch { changes = [] }
        if (changes.length > 0) {
          dirty.push({ runId: workspace.runId, branch: workspace.branch, path: workspace.path, files: changes.length })
        }
      }
      if (dirty.length > 0) {
        conflict(
          `${dirty.length} worktree(s) still hold uncommitted changes; commit or clean them before moving the workspace`,
          { reason: 'dirty_worktrees', worktrees: dirty },
        )
      }

      const previous = current?.rootPath ?? null
      let saved
      transaction(db, () => {
        saved = repo.updateWorkspaceRoot(target)
        // The writable switch is about the workspace root, not about the path
        // it happened to have: a root that was writable moves with it, and
        // the other write roots stay as written.
        const policy = saved.policy ?? {}
        if (previous !== null && previous !== target
          && Array.isArray(policy.writeRoots) && policy.writeRoots.includes(previous)) {
          const writeRoots = [...new Set(policy.writeRoots.map((entry) => (entry === previous ? target : entry)))]
          saved = repo.updateWorkspacePolicy({ ...policy, writeRoots })
        }
        event('workspace.root_changed', { previous, rootPath: target }, {
          aggregateType: 'workspace', aggregateId: saved.id,
        })
      })
      return { ...saved, changed: true }
    }),

    settings() {
      return {
        ...databaseInfo(db, dbPath),
        pluginVersion,
        rootPath,
        // Where a run works when it has no worktree of its own: the directory
        // the "writable execution" switch governs, which is not the store home.
        workspaceRoot: repo.workspaceInfo()?.rootPath ?? workspaceRoot ?? rootPath,
        workspace: repo.workspaceInfo(),
        outbox: repo.outboxCounts(),
        stats: repo.stats(),
        runtime: runtimeInfo(),
        workflows: definitions.length,
        // Whether a workflow that changes files can be given a worktree here.
        workspaces: { available: workspaces !== null, worktreesDir },
        // Who owns the store's background work. `standby` means another
        // process does, and this instance only reads.
        process: processInfo(),
      }
    }
  }
}
