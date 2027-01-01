/**
 * DSH Workbench — server half.
 *
 * Responsibilities in this slice:
 *   - own the SQLite business store (WorkItems, projects, dependencies, events, outbox)
 *   - expose a JSON command/query API to the browser half
 *   - register model tools so Chat-to-Task goes through the same domain rules
 *   - publish the methodology skills under packs/core/skills
 *
 * It intentionally does not import DSH packages: the bundle stays loadable from
 * a linked checkout without a build step. DSH-specific seams are reached only
 * through `ctx` services, each behind an optional inject so a partial profile
 * degrades instead of failing to boot.
 */

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { openDatabase, storeHealth } from './src/persistence/db.js'
import { cancelStagedRestore, listBackups, stageRestore, stagedRestoreInfo } from './src/persistence/store-recovery.js'
import { createWorkbenchService } from './src/application/service.js'
import { requireOperator } from './src/application/actors.js'
import { describeSkill, registerSkills } from './src/adapters/skills.js'
import { registerTools } from './src/adapters/tools.js'
import { createHttpHandler, API_PREFIX } from './src/adapters/http.js'
import { resolveConfig } from './src/config.js'
import { createLocalRuntime } from './src/runtime/local.js'
import { createDshRuntime } from './src/runtime/dsh.js'
import { createRuntimeRegistry } from './src/runtime/port.js'
import { createGit } from './src/application/git.js'
import { createWorkspaceManager } from './src/application/run-workspace.js'
import { ensureDefaultWorkspace } from './src/application/workspace-bootstrap.js'

export const name = 'workbench'

// One place writes the version: package.json. Everything that reports it —
// /health, the settings query, the plugin's own log — reads it from there,
// so a release is one edit.
const PLUGIN_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

const reasonOf = (error) => (error instanceof Error ? error.message : String(error))

/** How often boot recovery asks again for a runtime that was missing at boot, and for how long it waits for one. */
const RECOVERY_WAIT_MS = 1000
const RECOVERY_WAIT_LIMIT_MS = 120_000

/**
 * The host does not take a plugin's prefix handler away when that plugin is
 * disposed, and a reload applies the plugin again beside it. So the handler
 * that survives a reload has to be able to find the service the newest run
 * built. This slot lives on globalThis, keyed by a symbol, for one reason: it
 * has to outlive a re-import of this module as well as a re-apply of the
 * plugin. Without it the surviving handler kept answering from a service whose
 * database disposal had already closed — every query then failed with
 * "statement has been finalized" until the whole host was restarted.
 */
const LIVE_SLOT = Symbol.for('dsh.workbench.live')

function liveSlot() {
  const global = globalThis
  if (!global[LIVE_SLOT]) global[LIVE_SLOT] = { service: null, recovery: null }
  return global[LIVE_SLOT]
}

/** No hard dependency: every capability is attached through an optional inject. */
export const inject = []

/**
 * Which host services this context can actually reach. The runtime bridge
 * (VS3) selects its adapter from this list instead of assuming a profile
 * composition; a missing service degrades to the local runtime.
 */
function probeServices(ctx) {
  const candidates = [
    'webServer', 'skills', 'tools', 'agents', 'agent', 'sessions', 'session',
    'models', 'workflowEngine', 'workflow', 'jobs', 'commands', 'files',
    'terminal', 'sandbox', 'agentRuntime', 'agentTeam',
  ]
  const resolved = []
  const api = {}
  for (const name of candidates) {
    try {
      const value = typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
      if (value === undefined || value === null) continue
      resolved.push(name)
      const proto = Object.getPrototypeOf(value)
      api[name] = [...new Set([
        ...Object.getOwnPropertyNames(value),
        ...(proto === null ? [] : Object.getOwnPropertyNames(proto)),
      ])].filter((key) => key !== 'constructor').slice(0, 40)
    } catch {
      // Not registered (yet) in this profile; the name stays missing.
    }
  }
  return { supported: typeof ctx.get === 'function', resolved, candidates, api }
}

/**
 * One warning line: the plugin's name in front, once, whatever the caller
 * already put there. A module that can run without the plugin says
 * `workbench: …` itself; the ones the plugin drives say only what went wrong.
 */
export function warningLine(message) {
  const text = typeof message === 'string' ? message : String(message)
  return text.startsWith('workbench: ') ? text : `workbench: ${text}`
}

export function apply(ctx, config = {}) {
  // The host's logger is `ctx.logger.warn(message)` — the shape every host
  // plugin uses, and the one this plugin has always called. Measured on a real
  // host (0.2.2-rc.3, `--profile web`): the lines arrive there, and nothing
  // shows them. The logger keeps its last lines in memory for a start that
  // fails, and that profile registers no sink that prints or files them. A
  // warning nobody can see is no warning, so a warning also goes to the host
  // process's own error stream, where whoever started the host reads it.
  const warn = (message) => {
    const line = warningLine(message)
    ctx.logger?.warn?.(line)
    try {
      process.stderr.write(`${line}\n`)
    } catch {
      // A stream that is closed or full must not stop the workbench.
    }
  }
  const cfg = resolveConfig(config)
  // Every value that could not be used as configured, said once each.
  for (const message of cfg.warnings) warn(`config: ${message}`)

  // The credential the API falls back to when the host has no connection
  // service: one per run, unless the config pins it. It lives in the slot the
  // surviving HTTP handler reads, so a re-applied plugin replaces it.
  liveSlot().token = cfg.apiToken ?? randomBytes(24).toString('base64url')

  // The workbench's own workspace is where a task runs when it has no worktree
  // of its own, and a run that changes files needs a repository to branch
  // from. On a fresh install there is none, so it is created here — before
  // the service exists, so no run can meet it half-prepared. Only a directory
  // that is missing or empty is initialised; anything a person put there is
  // left alone and a run that cannot use it says why.
  if (cfg.workspaceRootIsDefault) {
    const workspace = ensureDefaultWorkspace({ path: cfg.workspaceRoot })
    if (workspace.status === 'created') {
      ctx.logger?.info?.(`workbench: initialised the default workspace at ${cfg.workspaceRoot}`)
    } else if (workspace.status === 'failed') {
      warn(`the default workspace at ${cfg.workspaceRoot} could not be initialised (${workspace.detail}); `
        + 'workflows that change files will run read-only there')
    } else if (workspace.status === 'skipped' && workspace.reason !== 'no_path') {
      warn(`the default workspace at ${cfg.workspaceRoot} was left as it is (${workspace.reason}); `
        + 'workflows that change files will run read-only there')
    }
  }

  // Two adapters, one port. `local` is the deterministic simulator (no model
  // call); `dsh` creates one real agent per stage. The registry hands a
  // dispatch the configured adapter and refuses when it is unavailable — the
  // simulator is a test double, never a stand-in for the real thing.
  const hostService = (name) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
    } catch {
      return undefined
    }
  }
  // A run that may change files gets a git worktree of its own. Nothing here
  // talks to git at boot: a host without git still starts, and those runs
  // degrade to read-only with the reason on the record.
  const workspaces = createWorkspaceManager({
    worktreesDir: cfg.worktreesDir,
    scriptTimeoutMs: cfg.scriptTimeoutMs,
    git: createGit(),
    warn,
  })
  const localRuntime = createLocalRuntime({ stepMs: cfg.runtimeStepMs })
  const dshRuntime = createDshRuntime({
    getService: hostService,
    enabled: cfg.runtime === 'dsh',
    rootPath: cfg.rootPath,
    workspaceRoot: cfg.workspaceRoot,
    timeoutMs: cfg.runtimeTimeoutMs,
    tools: cfg.runtimeTools,
    writableTools: cfg.writableTools,
    shellTools: cfg.shellTools,
    agentPreset: cfg.agentPreset,
    stageModels: cfg.stageModels,
    reviewModel: cfg.reviewModel,
    // Read at the moment a stage starts, so a route a person changes in the
    // Team page applies to the next stage without a restart. `service` is
    // assigned below; the runtime is only asked for routes after boot.
    modelRoutes: () => service?.workspaceInfo()?.policy?.models ?? null,
    workspace: workspaces,
    warn,
  })

  const registry = createRuntimeRegistry({ warn, preferred: cfg.runtime })
  registry.register(localRuntime)
  registry.register(dshRuntime)

  // A store that cannot be opened is not a reason for the plugin to fail to
  // load: the API answers 503, the backups stay reachable, and a restore can
  // be staged for the next start of the host.
  let db = null
  let service = null
  let storeError = null
  // Filled in when the host injects its skill registry: the way to tell the
  // host that what this plugin offers has changed. Until then a change is
  // still stored, and the host sees it whenever it next lists.
  let announceSkillChange = () => {}
  try {
    db = openDatabase(cfg.dbPath, { rootPath: cfg.rootPath })
    service = createWorkbenchService({
      db,
      dbPath: cfg.dbPath,
      rootPath: cfg.rootPath,
      workspaceRoot: cfg.workspaceRoot,
      pluginVersion: PLUGIN_VERSION,
      registry,
      dispatcherIntervalMs: cfg.dispatcherIntervalMs,
      autoCriteria: cfg.autoCriteria,
      autoReviewOnFinish: cfg.autoReviewOnFinish,
      criteriaDraftTimeoutMs: cfg.criteriaDraftTimeoutMs,
      autoDispatch: cfg.autoDispatch,
      maxAttachmentBytes: cfg.maxAttachmentBytes,
      // The bundle's per-role model routes, so the roster can show what a role
      // runs on when the workbench itself has no route for it.
      stageModels: cfg.stageModels,
      workspaces,
      worktreesDir: cfg.worktreesDir,
      warn,
      onSkillSettingChanged: (saved) => announceSkillChange(saved),
    })
  } catch (error) {
    storeError = error
  }

  const health = () => (db === null ? { ok: false, result: reasonOf(storeError) } : storeHealth(db))
  const restore = db === null ? null : storeHealth(db).restore
  if (restore?.applied === true) {
    ctx.logger?.info?.(`workbench: restored the store from ${restore.from}`)
    if (restore.files === null) {
      warn(
        'that backup carries no deliverable files (it was taken before backups included them); '
        + 'its tasks are back, their files are not',
      )
    } else if (restore.files?.failed !== undefined) {
      warn(`the deliverable files of that backup were not all put back: ${restore.files.failed}`)
    } else if (restore.files !== undefined) {
      const { artifacts, attachments } = restore.files
      ctx.logger?.info?.(`workbench: put back ${artifacts} deliverable file(s) and ${attachments} attachment cop${attachments === 1 ? 'y' : 'ies'}`)
    }
  } else if (restore?.failed !== undefined) {
    warn(`the staged restore did not happen: ${restore.failed}`)
  } else if (restore?.deferred === true) {
    // The marker is still there, and the person was told a restart is needed:
    // say why this start did not carry it out, or the wait looks like a miss.
    warn(
      `the staged restore from ${restore.from ?? 'the staged backup'} waits for the next start `
      + `(${restore.reason}); the store is opened as it stands`,
    )
  }

  // Filled in when the matching service is available; the HTTP handler reads
  // them lazily so registration order does not matter.
  const catalogs = { skills: undefined, tools: undefined, services: () => probeServices(ctx) }

  const optional = (services, attach, label) => {
    if (typeof ctx.inject !== 'function') {
      warn(`ctx.inject unavailable, skipping ${label}`)
      return
    }
    ctx.inject(services, (scoped) => {
      try {
        attach(scoped)
      } catch (error) {
        warn(`${label} registration failed: ${error.message}`)
      }
    })
  }

  const registerApi = () => optional(['webServer'], (scoped) => {
    scoped.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: createHttpHandler(() => liveSlot().service, {
        maxBodyBytes: cfg.maxBodyBytes,
        maxAttachmentBytes: cfg.maxAttachmentBytes,
        catalogs,
        getConnection: () => hostService('connection'),
        getRecovery: () => liveSlot().recovery ?? null,
        getToken: () => liveSlot().token ?? null,
        // Said when the fallback is first used, not at boot: a connection
        // service that registers after this plugin applies is not a fallback.
        onFallback: () => {
          warn(
            'this host exposes no connection service, so the API asks for a token of its own; '
            + `paste ${liveSlot().token} into the panel when it asks (set apiToken in the config to pin it)`,
          )
        },
      }),
    })
    ctx.logger?.info?.(`workbench: API at ${API_PREFIX}`)
  }, 'http api')

  const registerSkillProvider = () => optional(['skills'], (scoped) => {
    const info = registerSkills(scoped, {
      skillsDir: cfg.skillsDir,
      // The injected scope carries the host's services, not necessarily its
      // logger; what the provider has to say belongs in this plugin's log,
      // where it is seen like every other warning. The provider names itself
      // in front of each line; this log is the workbench's own.
      logger: { warn: (message) => warn(String(message).replace(/^dsh-workbench:\s*/, '')) },
      // Read at listing time, so a setting a person changes applies to the
      // next listing without a restart. A store that could not be opened has
      // no settings to honour: saying so keeps every skill out of the host's
      // catalogue rather than offering one somebody disabled.
      settings: () => {
        if (service === null) throw new Error('the workbench store could not be opened')
        return service.skillSettings()
      },
    })
    // What the host itself answers with. It is the only proof that a setting
    // took effect there and not just in this plugin's own catalogue.
    const hostNames = async () => {
      try {
        const list = await scoped.skills.list()
        return new Set(list.filter((skill) => skill.provider === info.provider).map((skill) => skill.name))
      } catch (error) {
        warn(`the host skill list could not be read: ${reasonOf(error)}`)
        return null
      }
    }
    const withHostState = (skill, listed) => ({
      ...skill,
      hostListed: listed === null ? null : listed.has(skill.name),
    })
    catalogs.skills = async () => {
      const listed = await hostNames()
      const { readable, skills } = info.catalog()
      return { registered: true, readable, skills: skills.map((skill) => withHostState(skill, listed)) }
    }
    catalogs.skillDetail = async (name) => {
      const entry = info.catalog().skills.find((skill) => skill.name === name)
      if (entry === undefined) return null
      const listed = await hostNames()
      const loaded = await info.load(name)
      return describeSkill(withHostState(entry, listed), {
        body: loaded?.content ?? '',
        version: PLUGIN_VERSION,
      })
    }
    announceSkillChange = () => info.invalidate()
    ctx.logger?.info?.(`workbench: ${info.count} methodology skills registered`)
  }, 'skill provider')

  if (service === null) {
    warn(
      `the store at ${cfg.dbPath} could not be opened (${health().result}); every route `
      + 'answers 503 until it is restored or repaired and the host is restarted',
    )
    const slot = liveSlot()
    slot.service = null
    slot.recovery = {
      version: PLUGIN_VERSION,
      integrity: health,
      listBackups: () => listBackups(cfg.rootPath),
      // Same rule as the service's own restore: an unnamed caller is this
      // process, a named one has to be a person.
      restore: (input, actor) => {
        const stagedBy = requireOperator(actor, 'restoring a backup')
        return stageRestore({ rootPath: cfg.rootPath, dbPath: cfg.dbPath }, input?.name, stagedBy)
      },
      restoreStatus: () => ({ staged: stagedRestoreInfo({ dbPath: cfg.dbPath }) }),
      cancelRestore: (input, actor) => {
        requireOperator(actor, 'canceling a staged restore')
        return cancelStagedRestore({ dbPath: cfg.dbPath })
      },
    }
    registerApi()
    registerSkillProvider()
    return { service: null, db, config: cfg }
  }

  // Everything this process does to the store on its own — recovering what
  // the last owner lost, pruning, sweeping the disk, dispatching — belongs to
  // the process that owns the store, and to no other. A second host on the
  // same store (the desktop app beside a `dsh web` instance) finds the lease
  // held: it starts in read-only standby, and it joins in only if the owner
  // goes away. Without that, the second one saw the first one's live stages
  // as lost and started every one of them again.
  let disposed = false
  let activating = false
  const startDispatcher = () => {
    if (disposed || service.processInfo().mode !== 'active') return
    service.startDispatcher({ intervalMs: cfg.dispatcherIntervalMs })
  }

  /**
   * Boot recovery: anything the previous process was holding is lost, and gets
   * a fresh attempt from its last checkpoint.
   *
   * A host registers its agent services after its plugins, so at boot the
   * configured runtime can be missing. Recovery is then skipped — and the
   * question is not asked again, so a stage the last process was running when
   * it crashed would stay "running" with nobody holding it until a person
   * recovered it by hand. So when it is skipped for that reason it is asked
   * again as soon as the runtime is there.
   */
  let recoveryPending = false
  const recoverLost = () => {
    try {
      const recovered = service.recover({ staleMs: cfg.recoveryStaleMs })
      recoveryPending = recovered.reason === 'runtime_unavailable'
      if (recovered.recovered.length > 0) {
        // A warning, not a log line: on a real host the logger shows nothing,
        // and a stage that was replaced is something to see.
        warn(`boot recovery replaced ${recovered.recovered.length} lost assignment(s)`)
      } else if (recoveryPending) {
        warn(
          `boot recovery is waiting for the runtime "${recovered.runtime}" (${recovered.detail}); `
          + 'it runs as soon as the runtime is available',
        )
      }
      return recovered
    } catch (error) {
      warn(`boot recovery failed: ${error.message}`)
      return null
    }
  }
  const waitForRuntimeThenRecover = () => {
    const deadline = Date.now() + RECOVERY_WAIT_LIMIT_MS + cfg.recoveryStaleMs
    let availableSince = null
    const timer = setInterval(() => {
      if (disposed || Date.now() > deadline) {
        clearInterval(timer)
        if (!disposed) {
          warn('boot recovery gave up waiting for the runtime; lost executions can be recovered from 设置 → 投递队列')
        }
        return
      }
      // Only the owner recovers, and only once the runtime is there.
      if (service.processInfo().mode !== 'active' || !service.runtimeInfo().available) return
      if (availableSince === null) availableSince = Date.now()
      // An assignment the last process left is not stale until it has been
      // quiet for `recoveryStaleMs`, and a crash that just happened is
      // younger than that. So recovery is asked again, once a second, for as
      // long as that window lasts — asking once, the moment the runtime
      // appears, can be too early by seconds. It is not stopped by a
      // recovery that already found something: a crash can leave several
      // stages, and the one that was running is the youngest.
      recoverLost()
      if (Date.now() - availableSince > cfg.recoveryStaleMs + RECOVERY_WAIT_MS) clearInterval(timer)
    }, RECOVERY_WAIT_MS)
    timer.unref?.()
  }
  const activate = async () => {
    if (disposed || activating) return
    activating = true
    try {
      // First, before anything in this store is changed: a copy of what this
      // process found, if the newest one is more than a day old.
      try {
        const backup = service.autoBackup()
        if (backup.taken) {
          ctx.logger?.info?.(`workbench: backed up the store to ${backup.backup.name}`)
        }
      } catch (error) {
        warn(`the scheduled backup failed: ${error.message}`)
      }
      // Boot recovery runs before the first dispatch.
      recoverLost()
      // Closed tasks keep nothing: the streams of archived and canceled tasks are
      // dropped here, so the store does not grow with evidence nobody will read.
      try {
        const pruned = service.pruneActivity()
        if (pruned.deleted > 0) {
          ctx.logger?.info?.(`workbench: pruned ${pruned.deleted} activity entr${pruned.deleted === 1 ? 'y' : 'ies'} of closed tasks`)
        }
      } catch (error) {
        warn(`activity prune failed: ${error.message}`)
      }
      // The same goes for the files a person handed to those tasks: the record of
      // what was attached stays, the copies a stage could have read are deleted.
      try {
        const swept = service.sweepAttachments()
        if (swept.removed.length > 0) {
          ctx.logger?.info?.(`workbench: removed the attachment copies of ${swept.removed.length} closed task(s)`)
        }
      } catch (error) {
        warn(`attachment sweep failed: ${error.message}`)
      }
      // The workspace rows and the disk are reconciled once at boot: a preparation
      // the previous process never finished is queued again, a closed task's
      // worktree is queued for removal, and a worktree git still has without a row
      // is removed. The dispatcher starts only when that has finished — its
      // preparations must not race the sweep's own view of the disk.
      try {
        const swept = await service.sweepWorkspaces()
        const queued = swept.requeued.length
        const orphans = swept.orphans.length + swept.strays.length
        if (queued > 0 || orphans > 0) {
          ctx.logger?.info?.(`workbench: workspace sweep queued ${queued} step(s), found ${orphans} stray worktree(s)`)
        }
      } catch (error) {
        warn(`workspace sweep failed: ${error.message}`)
      }
      // A message the previous process was working on when it stopped still
      // carries that process's lease until it runs out. Releasing the expired ones
      // here lets the first tick take them instead of waiting out the lease.
      try {
        const released = service.reclaimOutboxLeases()
        if (released > 0) {
          ctx.logger?.info?.(`workbench: released ${released} expired outbox lease(s)`)
        }
      } catch (error) {
        warn(`outbox lease reclaim failed: ${error.message}`)
      }
    } finally {
      activating = false
    }
    startDispatcher()
    if (recoveryPending) waitForRuntimeThenRecover()
  }

  const ownership = service.startOwnership({
    onHeld: () => {
      ctx.logger?.info?.('workbench: this process now owns the store; recovering and dispatching')
      activate().catch((error) => warn(`taking over the store failed: ${error.message}`))
    },
    onLost: (why) => {
      service.stopDispatcher()
      warn(`${why}; this instance is read-only`)
    },
  })
  if (ownership.mode === 'active') {
    activate().catch((error) => warn(`activation failed: ${error.message}`))
  } else {
    warn(
      'another process owns this store; this instance is read-only (no recovery, no triggers, '
      + 'no dispatch) until that process releases it',
    )
  }

  // Published after the service is fully built, before any handler can be
  // reached: a handler registered by an earlier run reads this on every
  // request, so from here on it answers from this run's service.
  const slot = liveSlot()
  slot.service = service
  slot.recovery = null

  ctx.effect(() => () => {
    // A sweep still running must not start the dispatcher after this.
    disposed = true
    // The timers stop at once (the first thing shutdown does). The rest of the
    // unload — stopping what the runtime still holds, waiting for a workspace
    // step, releasing the workspace manager — is asynchronous, and is not
    // allowed to keep the host waiting on a git command.
    service.shutdown().catch((error) => {
      warn(`shutdown failed: ${error.message}`)
    })
    // The database is deliberately left open. Disposal is not the same thing
    // as the process ending: the host keeps this plugin's prefix handler and
    // may still send it requests, and closing the store underneath turned
    // every one of them into 500 "statement has been finalized". A later apply
    // opens its own connection (SQLite's WAL mode is built for that), the
    // dispatcher above is already stopped so nothing is still writing, and the
    // process exit is what finally closes both.
  }, 'workbench: dispatcher')

  registerApi()
  registerSkillProvider()

  optional(['tools'], (scoped) => {
    const names = registerTools(scoped, service, { getWeb: () => hostService('web') })
    catalogs.tools = () => {
      const schemas = scoped.tools.schemas()
      return (Array.isArray(schemas) ? schemas : [])
        .map((schema) => schema?.name)
        .filter((name) => typeof name === 'string' && name.startsWith('workbench_'))
        .map((name) => ({ name }))
    }
    ctx.logger?.info?.(`workbench: ${names.length} tools registered (${names.join(', ')})`)
  }, 'model tools')

  ctx.logger?.info?.(`workbench: store at ${cfg.dbPath}`)

  return { service, db, config: cfg }
}
