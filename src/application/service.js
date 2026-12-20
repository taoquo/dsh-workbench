/**
 * The composition root of the workbench service.
 *
 * Every command and query lives in a module next to this file; this one
 * opens the store, builds the things every module shares and wires the
 * modules together. `createWorkbenchService` keeps its signature and the
 * table of public methods it returns — the modules are how the code is
 * organized, not a second API.
 *
 * `ctx` is the contract between the modules: the stores, the clock-bound
 * helpers and the late services are read from it, and each module assigns
 * the helpers it shares with the others onto it before it returns.
 */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { storeHealth, transaction } from '../persistence/db.js'
import { createRepositories } from '../persistence/repositories.js'
import { createRuntimeRepo } from '../persistence/runtime-repo.js'
import { createProcessLease } from '../persistence/process-lease.js'
import { nowIso } from '../domain/ids.js'
import { loadDefinitions } from '../domain/workflow.js'
import { WorkbenchError, conflict, notFound } from '../domain/errors.js'
import { requireHuman as requireHumanActor, requireOperator as requireOperatorActor } from './actors.js'
import { createGovernance } from './governance.js'
import { createRunService } from './runs.js'
import { createArtifactStore } from './artifact-store.js'
import {
  LIVE_RUN_STATUSES,
  buildReadModel,
  isDependencySatisfied,
  unmetDependenciesFor,
} from './read-model.js'
import { createDispatcher } from './dispatcher.js'
import { encodeWorkspaceScopeReason } from './workspace-scope.js'
import { createQueries } from './queries.js'
import { createWorkItemCommands } from './commands/work-items.js'
import { createDependencyCommands } from './commands/dependencies.js'
import { createProjectCommands } from './commands/projects.js'
import { createDeliverableCommands } from './commands/deliverables.js'
import { createGovernanceCommands } from './commands/governance.js'
import { createRunCommands } from './commands/runs.js'
import { createAutomationCommands } from './commands/automation.js'
import { createOperationCommands } from './commands/operations.js'
import { createSkillCommands } from './commands/skills.js'

const DEFAULT_WORKFLOWS_DIR = fileURLToPath(new URL('../../packs/core/workflows/', import.meta.url))

export function createWorkbenchService({
  db,
  dbPath,
  rootPath,
  /**
   * Where a stage works when its run has no worktree of its own. Null keeps
   * the store home, which is what an embedded caller without a workspace of
   * its own has always had.
   */
  workspaceRoot = null,
  pluginVersion = '0.1.0',
  actor: defaultActor = 'human:local',
  /**
   * The runtime adapters this deployment has, and the one it is configured to
   * use: `registry.select()` answers the adapter a dispatch runs on. The
   * service knows no adapter by name — index.js builds the registry.
   */
  registry,
  workflowsDir = DEFAULT_WORKFLOWS_DIR,
  warn = () => {},
  /**
   * Called after a skill setting has been committed, with the saved setting.
   * The host caches what a skill provider lists, so whoever registered the
   * provider uses this to tell the host that its catalogue changed.
   */
  onSkillSettingChanged = null,
  dispatcherIntervalMs = 1500,
  /**
   * Review every finished run without being asked. The recommendation never
   * settles a criterion on its own; only a human clicking 按建议判定 applies
   * it. Tests that drive the review by hand turn this off.
   */
  autoReviewOnFinish = true,
  /**
   * Draft acceptance criteria from the brief when the caller supplies none.
   * The runtime's drafting agent is used when it has one; the deterministic
   * domain draft is the fallback. Off by default so a bare service (tests,
   * embedded use) keeps requiring the caller to say what done means.
   */
  autoCriteria = false,
  criteriaDraftTimeoutMs = 60_000,
  /** Ready → queued without a second click. Off by default in the service. */
  autoDispatch = false,
  /** One attachment, at most. */
  maxAttachmentBytes = 10 * 1024 * 1024,
  /**
   * The bundle's per-role model routes (`profile → { provider, model }`). The
   * runtime is what runs on them; the service only reads them, so the roster
   * can say what a role runs on when the workspace policy names no route.
   */
  stageModels = {},
  /**
   * The git worktree manager for writable runs. Null means this deployment
   * cannot isolate one, so a workflow that needs to change files runs
   * read-only and says so.
   */
  workspaces = null,
  worktreesDir = null,
  /**
   * The single-owner lease over this store. `false` turns it off, which is
   * for a caller that owns the whole store by itself and says so; an object
   * is passed to the lease (an owner, a clock, a process id — what a test
   * needs to stand in for a second process).
   */
  lease = {},
})
{

  // A store that failed its integrity check is not a store to build on. The
  // caller is told at once, so every route can answer "unavailable" instead of
  // failing somewhere in the middle of a query.
  const health = storeHealth(db)
  if (!health.ok) {
    throw new WorkbenchError('STORE_UNAVAILABLE', `the workbench store failed its integrity check: ${health.result}`, {
      result: health.result,
      path: dbPath,
    })
  }

  if (registry === null || typeof registry !== 'object'
    || typeof registry.select !== 'function' || typeof registry.resolve !== 'function') {
    throw new TypeError('createWorkbenchService needs a runtime registry (createRuntimeRegistry in src/runtime/port.js)')
  }

  const repo = createRepositories(db)

  const ro = createRuntimeRepo(db)

  // Two hosts can open one store; only one of them may move work on its own.
  // The lease is taken here, so from the first command on, a process that
  // does not own the store refuses to change it.
  const processLease = lease === false
    ? null
    : createProcessLease(db, { dbPath, ...(lease === null || typeof lease !== 'object' ? {} : lease) })
  processLease?.acquire()

  /** What every command answers first: this process may change the store. */
  function assertWritable() {
    if (processLease === null || processLease.state === 'active') return
    const info = processLease.info()
    conflict(
      'another workbench process owns this store; this instance is read-only until it releases it',
      { reason: 'lease_held', owner: info.owner, holder: info.holder, standbyReason: info.reason },
    )
  }

  /** Whether this process owns the store's background work, and who does when it does not. */
  const processInfo = () => (processLease === null
    ? { mode: 'active', owner: null, reason: null, holder: null }
    : processLease.info())

  const artifacts = createArtifactStore(rootPath)

  // A stage reads an attachment from a copy under its own name, in one
  // directory per task — never from the artifact store, which holds every
  // deliverable the workbench has ever produced.
  const attachmentsBase = join(rootPath, 'workbench', 'attachments')

  repo.ensureDefaults(rootPath, workspaceRoot)
  // A store from before the workspace root was a setting gets the configured
  // default once; a root a person set through the command is kept.
  repo.adoptWorkspaceRoot(workspaceRoot)

  const actorOf = (actor) => (typeof actor === 'string' && actor.length > 0 ? actor : defaultActor)

  /** The statuses a non-human actor (an agent tool, a script) may move a task to. */
  const AGENT_STATUS_TARGETS = Object.freeze(['draft', 'ready', 'blocked', 'awaiting_input'])

  /** Runs that still own their task: executing, waiting on a person, or paused. */
  const ACTIVE_RUN_STATUSES = ['running', 'waiting_approval', 'paused']

  const liveRuns = (itemId) => ro.listRunsForItem(itemId)
    .filter((run) => ACTIVE_RUN_STATUSES.includes(run.status))

  function assertNoLiveRun(itemId, to) {
    const live = liveRuns(itemId)
    if (live.length === 0) return
    conflict('a run is still active for this task; pause or cancel it first', {
      reason: 'run_active', runIds: live.map((run) => run.id), status: to,
    })
  }

  const requireHuman = (actor, what) => requireHumanActor(actor, what)
  const requireOperator = (actor, what) => requireOperatorActor(actor, what, defaultActor)

  function load(id) {
    const item = repo.getWorkItem(id)
    if (item === null) notFound('work item', id)
    return item
  }

  /**
   * The one way a command writes a task: against the revision it was read at.
   * The database decides whether the row is still that revision, so a writer
   * that got there first is a conflict instead of a lost update.
   */
  function saveItem(item, patch = {}) {
    const updated = {
      ...item,
      ...patch,
      updatedAt: patch.updatedAt ?? nowIso(),
      revision: item.revision + 1,
    }
    const saved = repo.saveWorkItemCas(updated, item.revision)
    if (saved === null) {
      conflict('work item was modified by another command', {
        expectedRevision: item.revision,
        actualRevision: repo.getWorkItem(item.id)?.revision ?? null,
        workItemId: item.id,
      })
    }
    return saved
  }

  function appendEvent(event) {
    return repo.appendEvent(event)
  }

  function enqueueOutbox(message) {
    return repo.enqueueOutbox(message)
  }

  /**
   * One delivery, one decision: the run's final answer is `primary`; earlier
   * answers and JSON receipts are evidence. Only a primary artifact can be
   * accepted or sent back.
   */
  const primaryArtifact = (itemId) => ro.primaryArtifactForItem(itemId)

  /** An edge is a gate: when may the dependent actually execute? */
  function dependencySatisfied(dependency) {
    return isDependencySatisfied(dependency, primaryArtifact(dependency.depends_on_id))
  }

  /** What a list of tasks needs to be decorated, read once for the whole list. */
  const readModel = (items) => buildReadModel({ repo, ro }, items)

  /**
   * The edges that still hold a task back. This is a gate, not a decoration:
   * it is asked before a task is queued or started, so it must not depend on
   * the status the task happens to have at that moment.
   */
  function unmetDependencies(item) {
    return unmetDependenciesFor({ repo, ro }, [item.id]).unmet.get(item.id) ?? []
  }

  /** A run that is actually executing the work, not just one that exists. */
  function hasLiveRun(workItemId) {
    return ro.listRunsForItem(workItemId, 5).some((run) => LIVE_RUN_STATUSES.has(run.status))
  }

  const definitions = loadDefinitions(workflowsDir, warn)

  for (const definition of definitions) ro.upsertDefinition(definition)

  // Selection is per dispatch, not per boot: the host's agent factory may
  // register after this plugin applies, and the configured adapter is only
  // usable once it has. A fixed choice made here would pin the answer.
  // `runtimeFor` is the adapter a dispatch runs on, and refuses when the
  // configured one is unavailable; `runtimeStatus` is the same question for a
  // caller that only reads, and answers instead of refusing.
  const runtimeFor = () => registry.select()
  const runtimeStatus = () => registry.resolve()

  // The shared context. Everything above is fixed for the life of the service;
  // what the modules share with each other is added to it as they are created.
  const ctx = {
    db, dbPath, rootPath, workspaceRoot, pluginVersion, defaultActor,
    workflowsDir, warn, dispatcherIntervalMs, autoReviewOnFinish, autoCriteria,
    criteriaDraftTimeoutMs, autoDispatch, maxAttachmentBytes, stageModels, workspaces, worktreesDir, repo, ro,
    artifacts, attachmentsBase, actorOf, AGENT_STATUS_TARGETS, ACTIVE_RUN_STATUSES, liveRuns,
    assertNoLiveRun, requireHuman, requireOperator, load, saveItem, appendEvent, enqueueOutbox,
    primaryArtifact, dependencySatisfied, readModel, unmetDependencies, hasLiveRun, definitions,
    registry, runtimeFor, runtimeStatus, processLease, assertWritable, processInfo,
    skillSettingChanged: onSkillSettingChanged,
  }

  const queries = createQueries(ctx)
  const workItemCommands = createWorkItemCommands(ctx)
  const dependencyCommands = createDependencyCommands(ctx)
  const projectCommands = createProjectCommands(ctx)
  const deliverableCommands = createDeliverableCommands(ctx)
  const governanceCommands = createGovernanceCommands(ctx)
  const runCommands = createRunCommands(ctx)
  const automationCommands = createAutomationCommands(ctx)
  const operationCommands = createOperationCommands(ctx)
  const skillCommands = createSkillCommands(ctx)

  const governance = createGovernance({
    db, ro, appendEvent, transaction,
    executionPolicyFor: (item) => ctx.executionPolicyFor?.(item) ?? null,
  })

  const runs = createRunService({
    db,
    ro,
    repo,
    artifactStore: artifacts,
    warn,
    listAttachments: ctx.listAttachments,
    listSources: ctx.listSources,
    definitions,
    // `status` never refuses; the other three go through `select`, so a run
    // never starts on an adapter the deployment did not configure.
    runtime: {
      status: runtimeStatus,
      startAssignment: (input) => runtimeFor().startAssignment(input),
      cancel: (id) => runtimeFor().cancel(id),
      pending: () => runtimeFor().pending(),
    },
    governance,
    transaction,
    appendEvent,
    applyTransition: ctx.applyTransition,
    patchItem: ctx.patchItem,
    loadItem: load,
    enqueueOutbox,
    // A gate is checked in the service and again where execution starts: an
    // explicit start-run must not jump a chain either.
    dependencyGate: unmetDependencies,
    executionContext: ctx.executionContext,
    workspaceScopeGate: ctx.workspaceScopeFor,
    workspaces,
    workspacePolicy: () => repo.workspaceInfo()?.policy ?? {},
    onWorkspaceScopeBlocked: (item, scope, actor) => {
      const saved = ctx.applyTransition(item, 'awaiting_input', {
        waitingReason: encodeWorkspaceScopeReason(scope),
        reason: 'workspace scope requires an explicit read-only mount',
        actor,
      })
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: saved.id,
        type: 'work_item.workspace_scope_blocked',
        payload: { paths: scope.paths, suggestedMounts: scope.suggestedMounts },
        actor,
      })
      return saved
    },
    onRunFinished: (finished) => {
      // A run that produced its primary deliverable opens `artifact` gates;
      // completion/accepted gates wait for their own transitions.
      try {
        transaction(db, () => ctx.releaseDependents(finished.item.id, 'system:dispatcher'))
      } catch (error) {
        warn(`workbench: releasing dependents of ${finished.item.id} failed: ${error?.message ?? error}`)
      }
      ctx.scheduleFinishReview(finished)
    },
  })

  const dispatcher = createDispatcher({ ro, runs })

  /** Time-based sweep; the outbox timer only drains messages. */
  let wakeTimer = null

  // The services built after the modules: the modules reach them through `ctx`.
  ctx.governance = governance
  ctx.runs = runs
  ctx.dispatcher = dispatcher
  ctx.wakeTimer = wakeTimer

  return {
    ...queries,
    ...workItemCommands,
    ...dependencyCommands,
    ...projectCommands,
    ...deliverableCommands,
    ...governanceCommands,
    ...runCommands,
    ...automationCommands,
    ...operationCommands,
    ...skillCommands,
  }
}
