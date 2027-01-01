/**
 * The life of a task: create it, move it, judge it.
 *
 * Every state change goes through `applyTransition`, which is the one place
 * that checks the state machine, bumps the revision, writes the event and
 * decides what the change releases. The other modules reach it through
 * `ctx`, so a task cannot be moved by a second path with different rules.
 */

import { transaction } from '../../persistence/db.js'
import { newWorkItemId, nowIso } from '../../domain/ids.js'
import {
  InvalidTransitionError,
  WORK_ITEM_STATUSES,
  assertTransition,
  completionGate,
  isClosedStatus,
  isStatus,
  nextStatuses,
} from '../../domain/state-machine.js'
import { draftCriteria } from '../../domain/criteria.js'
import { draftBrief as organizeBrief } from '../../domain/brief.js'
import { modelLabel } from '../../domain/model-ref.js'
import { DECIDABLE_TYPES, inferTaskType } from '../../domain/task-type.js'
import { conflict, forbidden, notFound, validation } from '../../domain/errors.js'
import {
  AUTONOMY,
  CRITERION_STATUSES,
  DEPENDENCY_GATES,
  PRIORITIES,
  TYPES,
  WAITING_STATUSES,
  normalizeCriteria,
  normalizeMounts,
  oneOf,
  requireId,
  requireString,
  stringList,
} from '../validators.js'
import { isWorkspaceScopeReason } from '../workspace-scope.js'
import { createCommand } from '../command.js'
import { cappedAutonomy, resolvePolicy } from '../policy.js'

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createWorkItemCommands(ctx) {
  const {
    db, defaultActor, warn, autoCriteria, criteriaDraftTimeoutMs, autoDispatch, repo, ro,
    actorOf, AGENT_STATUS_TARGETS, liveRuns, load, saveItem, appendEvent, primaryArtifact,
    unmetDependencies, definitions, runtimeStatus
  } = ctx
  const command = createCommand(ctx)

  /**
   * A gate opened: every queued dependent whose edges are now satisfied gets
   * a fresh dispatch message. The idempotency key is per edge and revision,
   * so two predecessors finishing at once still release one message.
   */
  function releaseDependents(dependsOnId, actor) {
    const released = []
    for (const dependent of repo.listDependents(dependsOnId)) {
      const item = repo.getWorkItem(dependent.work_item_id)
      if (item === null || item.status !== 'queued') continue
      if (unmetDependencies(item).length > 0) continue
      const event = repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: item.id,
        type: 'work_item.dispatch_released',
        payload: { dependsOnId, gate: dependent.gate ?? 'completed' },
        actor,
      })
      // The wakeup table names this chain: the gate opened, so the dependent is
      // eligible to run. Recording it keeps the rule auditable from the log.
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: item.id,
        type: 'wakeup.fired',
        payload: { rule: 'dependency-released', dependsOnId, revision: item.revision },
        actor: 'system:wakeup',
      })
      try {
        repo.enqueueOutbox({
          eventId: event.id,
          kind: 'assignment.dispatch',
          payload: { workItemId: item.id, requestedAt: nowIso() },
          idempotencyKey: `workflow.dispatch:${item.id}:${item.revision}:released:${dependsOnId}`,
        })
      } catch (error) {
        // A second trigger for the same edge (completed, then accepted) is the
        // same release; the unique key already guarantees one message.
        if (!/UNIQUE/i.test(String(error?.message ?? ''))) throw error
      }
      released.push(item.id)
    }
    return released
  }

  /**
   * An edge was removed or changed, and the task it belongs to is queued with
   * nothing holding it back any more: it gets the dispatch message its gates
   * were holding. Returns whether it was released.
   */
  function releaseIfUnblocked(item, { dependsOnId, gate = null, cause }, actor) {
    if (item.status !== 'queued' || unmetDependencies(item).length > 0) return false
    const event = repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: item.id,
      type: 'work_item.dispatch_released',
      payload: { dependsOnId, gate, cause },
      actor: actor ?? defaultActor,
    })
    repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: item.id,
      type: 'wakeup.fired',
      payload: { rule: 'dependency-released', dependsOnId, revision: item.revision },
      actor: 'system:wakeup',
    })
    try {
      repo.enqueueOutbox({
        eventId: event.id,
        kind: 'assignment.dispatch',
        payload: { workItemId: item.id, requestedAt: nowIso() },
        idempotencyKey: `workflow.dispatch:${item.id}:${item.revision}:released:${dependsOnId}`,
      })
    } catch (error) {
      if (!/UNIQUE/i.test(String(error?.message ?? ''))) throw error
    }
    return true
  }

  /**
   * The single place a WorkItem changes status. Callers must already hold the
   * transaction; revision CAS is the caller's job when it came from a request.
   */
  function applyTransition(item, to, { waitingReason, reason, actor, patch } = {}) {
    try {
      assertTransition(item.status, to)
    } catch (error) {
      if (error instanceof InvalidTransitionError) {
        conflict(error.message, { from: item.status, to })
      }
      throw error
    }
    if (to === 'completed') {
      const gate = completionGate(item)
      if (!gate.ok) {
        conflict('required acceptance criteria are not verified', {
          unmet: gate.unmet,
          reason: gate.reason ?? 'unverified_criteria',
        })
      }
      // Completion is "the delivery was accepted and the rubric passed".
      // A run that produced a primary deliverable cannot close around it.
      const primary = primaryArtifact(item.id)
      if (primary !== null && primary.reviewStatus !== 'accepted') {
        conflict('the primary deliverable is not accepted', {
          reason: 'deliverable_not_accepted',
          artifactId: primary.id,
          status: primary.reviewStatus,
        })
      }
    }
    const saved = saveItem(item, {
      ...(patch ?? {}),
      status: to,
      waitingReason: WAITING_STATUSES.includes(to) ? (waitingReason ?? null) : null,
      // The waiting clock starts on entry, not on the last edit: a task that
      // has been waiting for review for three days is still three days old
      // after someone fixes a typo in its brief.
      waitingSince: WAITING_STATUSES.includes(to) ? nowIso() : null,
      completedAt: to === 'completed' ? nowIso() : (to === 'in_progress' ? null : item.completedAt),
    })
    const event = repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: item.id,
      type: 'work_item.transitioned',
      payload: { from: item.status, to, reason: reason ?? null },
      actor: actor ?? defaultActor,
    })
    if (to === 'queued') {
      // Queued means "ready to execute", not "execute now": the edges decide.
      const unmet = unmetDependencies(saved)
      if (unmet.length === 0) {
        repo.enqueueOutbox({
          eventId: event.id,
          kind: 'assignment.dispatch',
          payload: { workItemId: item.id, requestedAt: nowIso() },
          idempotencyKey: `workflow.dispatch:${item.id}:${saved.revision}`,
        })
      } else {
        repo.appendEvent({
          aggregateType: 'work_item',
          aggregateId: item.id,
          type: 'work_item.dispatch_held',
          payload: { reason: 'dependency', unmet },
          actor: actor ?? defaultActor,
        })
      }
    }
    if (to === 'completed') {
      releaseDependents(saved.id, actor ?? defaultActor)
    }
    if (to === 'archived' || to === 'canceled') {
      // A closed task's worktrees go away; its branches stay, because that is
      // where accepted work was committed. A run that is still live keeps its
      // worktree — closing a task cancels its run first.
      for (const workspace of ro.listRunWorkspacesForItem(item.id)) {
        if (workspace.status === 'removed') continue
        const owner = ro.getRun(workspace.runId)
        if (owner !== null && ['running', 'waiting_approval', 'paused'].includes(owner.status)) continue
        const requested = repo.appendEvent({
          aggregateType: 'work_item',
          aggregateId: item.id,
          type: 'run.workspace_cleanup_requested',
          payload: { runId: workspace.runId, path: workspace.path, reason: to },
          actor: actor ?? defaultActor,
        })
        ctx.runs.queueWorkspace('workspace.cleanup', workspace.runId, item.id, requested.id)
      }
    }
    return saved
  }

  /** Revision-checked field patch without a status change. */
  function patchItem(item, patch, { type = 'work_item.updated', payload = {}, actor } = {}) {
    const saved = saveItem(item, patch)
    repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: item.id,
      type,
      payload,
      actor: actor ?? defaultActor,
    })
    return saved
  }

  /**
   * A canceled/archived item cannot execute its approvals, so keeping them
   * pending would leave a permanent blocker in every pending-approval list.
   * They stay visible in the item's own history as `expired`.
   */
  function expirePendingApprovals(itemId, targetStatus) {
    for (const approval of ro.listPendingApprovalsForItem(itemId)) {
      ro.decideApproval(approval.id, {
        status: 'expired',
        decidedBy: 'system:governance',
        note: `work item ${targetStatus}`,
      })
      appendEvent({
        aggregateType: 'work_item',
        aggregateId: itemId,
        type: 'approval.expired',
        payload: { approvalId: approval.id, actionType: approval.actionType, reason: `work item ${targetStatus}` },
        actor: 'system:governance',
      })
    }
  }

  /**
   * A ready task goes to the dispatcher without a second click when the
   * surface is configured that way. The actor is a system one, so the event
   * log says why a queued transition exists that nobody pressed.
   */
  function autoQueue(item, actor) {
    if (!autoDispatch || item?.status !== 'ready') return item
    return applyTransition(item, 'queued', {
      actor: 'system:auto-dispatch',
      reason: 'ready tasks are dispatched automatically',
    })
  }

  /** Record where an auto-drafted rubric came from, once, at creation. */
  function recordCriteriaDraft(item, draftedBy, count, actor) {
    if (typeof draftedBy !== 'string' || draftedBy === '') return
    repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: item.id,
      type: 'work_item.criteria_drafted',
      payload: { count, draftedBy, source: draftedBy.startsWith('system:') ? 'auto' : 'agent' },
      actor: actorOf(actor),
    })
  }

  /**
   * The type a task is created with, and where it came from. A type the
   * caller chose stands — `general` is the one that means nobody chose — so
   * an inferred type is only ever an answer to an open question. The drafting
   * agent answers it when there was one; the rules answer it otherwise, and
   * for every door that has no model at all.
   */
  function resolveType(requested, { title, objective }, inference = null) {
    if (requested !== 'general') return { type: requested, source: 'human', reason: null }
    if (inference !== null && inference !== undefined
      && DECIDABLE_TYPES.includes(inference.type)
      && (inference.source === 'agent' || inference.source === 'heuristic')) {
      return {
        type: inference.type,
        source: inference.source,
        reason: typeof inference.reason === 'string' && inference.reason !== '' ? inference.reason : null,
      }
    }
    const guess = inferTaskType({ title, objective })
    return guess.type === 'general'
      ? { type: 'general', source: null, reason: null }
      : { type: guess.type, source: 'heuristic', reason: guess.reason }
  }

  /** Record where an inferred type came from, once, at creation. */
  function recordTypeInference(item, resolved, by, actor) {
    if (resolved.source !== 'agent' && resolved.source !== 'heuristic') return
    repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: item.id,
      type: 'work_item.type_inferred',
      payload: { type: resolved.type, source: resolved.source, reason: resolved.reason, by },
      actor: actorOf(actor),
    })
  }

  /**
   * A chain is a set of child nodes plus typed edges, created in one
   * transaction. Nodes become ordinary work items (the same status machine,
   * the same criteria gate); the edges decide when each may actually run.
   * Queueing each node at the end means edges already exist when the
   * dependent's gate is evaluated.
   */
  function createChain(parent, chain, actor) {
    if (chain === null || chain === undefined) return null
    if (typeof chain !== 'object' || Array.isArray(chain)) {
      validation('chain must be an object with nodes and edges', { field: 'chain' })
    }
    const nodes = Array.isArray(chain.nodes) ? chain.nodes : []
    const edges = Array.isArray(chain.edges) ? chain.edges : []
    if (nodes.length === 0) validation('chain needs at least one node', { field: 'chain.nodes' })
    if (nodes.length > 20) validation('a chain may have at most 20 nodes', { field: 'chain.nodes' })
    if (edges.length > 50) validation('a chain may have at most 50 edges', { field: 'chain.edges' })

    const created = new Map()
    const nodeSummary = []
    for (const [index, node] of nodes.entries()) {
      const key = requireString(node?.key ?? `n${index + 1}`, `chain.nodes[${index}].key`, { max: 60 })
      if (created.has(key)) validation(`duplicate chain node key: ${key}`, { field: 'chain.nodes' })
      const title = requireString(node?.title, `chain.nodes[${index}].title`, { max: 300 })
      const objective = typeof node?.objective === 'string' && node.objective.trim() !== ''
        ? node.objective
        : title
      const resolved = resolveType(oneOf(node?.type, TYPES, 'type', 'general'), { title, objective })
      const type = resolved.type
      const provided = normalizeCriteria(node?.acceptanceCriteria ?? [], [])
      const acceptanceCriteria = provided.length > 0
        ? provided
        : (autoCriteria ? normalizeCriteria(draftCriteria({ title, objective, type }), []) : [])
      const id = newWorkItemId()
      const item = repo.createWorkItem({
        id,
        projectId: parent.projectId,
        parentId: parent.id,
        type,
        title,
        objective,
        context: typeof node?.context === 'string' ? node.context : null,
        scope: stringList(node?.scope, 'scope'),
        exclusions: stringList(node?.exclusions, 'exclusions'),
        acceptanceCriteria,
        status: 'ready',
        priority: oneOf(node?.priority, PRIORITIES, 'priority', 'normal'),
        autonomy: parent.autonomy,
        createdBy: actor,
        mounts: normalizeMounts(node?.mounts),
      })
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: id,
        type: 'work_item.created',
        payload: {
          title: item.title,
          status: item.status,
          type: item.type,
          typeSource: resolved.source,
          projectId: item.projectId,
          parentId: parent.id,
          chain: true,
          acceptanceCriteria: item.acceptanceCriteria.length,
        },
        actor,
      })
      recordTypeInference(item, resolved, 'system:heuristic', actor)
      if (provided.length === 0 && acceptanceCriteria.length > 0) {
        recordCriteriaDraft(item, 'system:heuristic', item.acceptanceCriteria.length, actor)
      }
      created.set(key, item)
      nodeSummary.push({ key, id, title })
    }

    const edgeSummary = []
    for (const [index, edge] of edges.entries()) {
      const fromKey = requireString(edge?.from, `chain.edges[${index}].from`, { max: 60 })
      // `self` is the task whose plan carries the chain: the first node starts
      // after it, later nodes start after the node before them.
      const from = fromKey === 'self' ? parent : created.get(fromKey)
      const to = created.get(requireString(edge?.to, `chain.edges[${index}].to`, { max: 60 }))
      if (from === undefined || to === undefined) {
        validation(`chain edge #${index + 1} references an unknown node`, { field: 'chain.edges' })
      }
      if (from.id === to.id) validation('a chain edge cannot point at its own node', { field: 'chain.edges' })
      if (repo.wouldCreateCycle(to.id, from.id)) {
        conflict('chain edge would create a cycle', { from: edge.from, to: edge.to })
      }
      const gate = oneOf(edge?.gate, DEPENDENCY_GATES, 'gate', 'completed')
      const inputs = stringList(edge?.inputs, 'inputs').filter((entry) => entry === 'primary')
      repo.addDependency(to.id, from.id, 'blocks', { gate, inputs })
      edgeSummary.push({ from: edge.from, to: edge.to, gate, inputs })
    }

    for (const item of created.values()) {
      autoQueue(repo.getWorkItem(item.id), actor)
    }
    return { nodes: nodeSummary, edges: edgeSummary }
  }

  /** Create a WorkItem exactly as given. The drafting path lands here too. */
  function createWorkItemNow(input = {}, actor, inference = null) {
    const title = requireString(input.title, 'title', { max: 300 })
    const objective = requireString(input.objective, 'objective', { max: 8000 })
    const resolved = resolveType(oneOf(input.type, TYPES, 'type', 'general'), { title, objective }, inference)
    const type = resolved.type
    const priority = oneOf(input.priority, PRIORITIES, 'priority', 'normal')
    const status = oneOf(input.status, ['draft', 'ready'], 'status', 'draft')
    const projectId = input.projectId ?? repo.defaultIds().projectId
    const project = repo.getProject(projectId)
    if (project === null) notFound('project', projectId)
    // The project can narrow the workspace's starting autonomy, never raise
    // it, and neither can raise the ceiling: what a task is given, by its
    // author or by the default, is capped by `maxAutonomy`.
    const workspacePolicy = repo.workspaceInfo()?.policy ?? {}
    const effective = resolvePolicy(workspacePolicy, project.policy ?? {})
    const autonomy = cappedAutonomy(
      oneOf(input.autonomy ?? effective.defaultAutonomy, AUTONOMY, 'autonomy', 'assisted'),
      effective.maxAutonomy,
    )

    const provided = normalizeCriteria(input.acceptanceCriteria ?? [], [])
    // The sync path has no model to ask, so it writes the deterministic draft
    // itself; the drafting entry point passes richer criteria in.
    const drafted = autoCriteria && provided.length === 0
      ? normalizeCriteria(draftCriteria({ ...input, type }), [])
      : null
    const acceptanceCriteria = drafted ?? provided
    const draftedBy = typeof input.draftedBy === 'string'
      ? input.draftedBy
      : (drafted === null ? null : 'system:heuristic')
    const id = newWorkItemId()
    const resolvedActor = actorOf(actor)

    return transaction(db, () => {
      const item = repo.createWorkItem({
        id,
        projectId,
        parentId: typeof input.parentId === 'string' ? input.parentId : null,
        type,
        title,
        objective,
        context: typeof input.context === 'string' ? input.context : null,
        scope: stringList(input.scope, 'scope'),
        exclusions: stringList(input.exclusions, 'exclusions'),
        acceptanceCriteria,
        status,
        priority,
        autonomy,
        createdBy: resolvedActor,
        dueAt: typeof input.dueAt === 'string' ? input.dueAt : null,
        mounts: normalizeMounts(input.mounts),
      })
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: id,
        type: 'work_item.created',
        payload: {
          title: item.title,
          status: item.status,
          type: item.type,
          typeSource: resolved.source,
          projectId: item.projectId,
          acceptanceCriteria: item.acceptanceCriteria.length,
        },
        actor: resolvedActor,
      })
      recordTypeInference(
        item,
        resolved,
        resolved.source === 'agent' ? (draftedBy ?? 'agent') : 'system:heuristic',
        resolvedActor,
      )
      if (draftedBy !== null) {
        recordCriteriaDraft(item, draftedBy, item.acceptanceCriteria.length, resolvedActor)
      }
      return autoQueue(item, resolvedActor)
    })
  }

  // What the other modules and the composition root reach through `ctx`.
  ctx.releaseDependents = releaseDependents
  ctx.releaseIfUnblocked = releaseIfUnblocked
  ctx.applyTransition = applyTransition
  ctx.patchItem = patchItem
  ctx.createWorkItemNow = createWorkItemNow
  ctx.createChain = createChain

  return {
    createWorkItem(input = {}, actor) {
      ctx.assertWritable()
      return createWorkItemNow(input, actor)
    },

    /**
     * The path the UI and the model tools use: when the caller gives no
     * criteria, one agent reads the brief and writes the rubric — and, when
     * the brief names no type, says which type the task is. The deterministic
     * answers are the fallback for both. Stays one HTTP round trip: a task
     * is only created once its criteria and its type are known, so
     * auto-dispatch never starts a run against an empty rubric or a type
     * nobody looked at.
     */
    async createWorkItemDrafting(input = {}, actor) {
      ctx.assertWritable()
      const provided = Array.isArray(input.acceptanceCriteria)
        ? input.acceptanceCriteria.filter((entry) => (typeof entry === 'string' && entry.trim() !== '')
          || (entry !== null && typeof entry === 'object' && typeof entry.description === 'string'
            && entry.description.trim() !== ''))
        : []
      if (!autoCriteria || provided.length > 0) return createWorkItemNow(input, actor)

      const brief = {
        title: typeof input.title === 'string' ? input.title : '',
        objective: typeof input.objective === 'string' ? input.objective : '',
        type: typeof input.type === 'string' ? input.type : 'general',
        scope: Array.isArray(input.scope) ? input.scope : [],
      }
      // A type the caller chose is never second-guessed: the agent is not
      // asked for one, and an answer it volunteers anyway is not used.
      const undecided = !DECIDABLE_TYPES.includes(brief.type)
      let drafted = null
      let draftedBy = null
      let inference = null
      // Drafting is not a run: when the configured adapter cannot be reached
      // the deterministic draft is still the right answer, and it is recorded
      // as such on the task. Nothing is started on another adapter.
      const status = runtimeStatus()
      const adapter = status.available ? status.adapter : null
      if (adapter === null) {
        warn(`workbench: criteria drafting skipped: the configured runtime "${status.name}" is unavailable (${status.reason})`)
      } else if (typeof adapter.draftCriteria === 'function') {
        try {
          const result = await adapter.draftCriteria({ brief, timeoutMs: criteriaDraftTimeoutMs })
          const usable = (Array.isArray(result?.criteria) ? result.criteria : [])
            .filter((entry) => entry !== null && typeof entry === 'object'
              && typeof entry.description === 'string' && entry.description.trim() !== '')
          if (usable.length > 0) {
            drafted = usable.slice(0, 6).map((entry) => ({
              description: entry.description.trim().slice(0, 1000),
              required: entry.required !== false,
              source: 'agent',
            }))
            draftedBy = modelLabel(result.model) ?? 'agent'
          }
          if (undecided && DECIDABLE_TYPES.includes(result?.type)) {
            inference = { type: result.type, source: 'agent', reason: result.typeReason ?? null }
          }
        } catch (error) {
          // A slow or unavailable model must not stop the task from existing.
          warn(`workbench: criteria drafting failed: ${error?.message ?? error}`)
        }
      }
      if (drafted === null) {
        // The rubric's last criterion is about the type, so the rules answer
        // the type first and the rubric is written for it.
        const resolved = resolveType('general', brief, inference)
        drafted = draftCriteria({ ...brief, type: resolved.type })
        draftedBy = 'system:heuristic'
        inference = resolved.source === null ? null : resolved
      }
      return createWorkItemNow({ ...input, acceptanceCriteria: drafted, draftedBy }, actor, inference)
    },

    /**
     * Turn an intent into a brief the New Work form can show. Nothing is
     * written: the person edits the draft and creates the task themselves.
     * One no-tool agent writes it when the configured runtime has one; the
     * deterministic organizer is the fallback, and `draftedBy` says which —
     * the form labels the source instead of passing the draft off as a model's.
     */
    async draftBrief(input = {}) {
      const title = typeof input.title === 'string' ? input.title.trim().slice(0, 300) : ''
      const objective = typeof input.objective === 'string' ? input.objective.trim().slice(0, 8000) : ''
      if (title === '' && objective === '') {
        validation('draftBrief needs a title or an objective', { field: 'objective' })
      }
      const type = oneOf(input.type, TYPES, 'type', 'general')
      const brief = { title, objective, type }
      // A type the person chose is never second-guessed, here as in creation.
      const undecided = !DECIDABLE_TYPES.includes(type)
      const organized = () => ({
        brief: organizeBrief(brief),
        type: null,
        typeReason: null,
        draftedBy: 'auto',
        model: null,
        sessionId: null,
        runtime: null,
        finishedAt: null,
      })

      const status = runtimeStatus()
      const adapter = status.available ? status.adapter : null
      if (adapter === null) {
        return { ...organized(), reason: `the configured runtime "${status.name}" is unavailable: ${status.reason}` }
      }
      if (typeof adapter.draftBrief !== 'function') {
        return { ...organized(), reason: `the configured runtime "${status.name}" has no drafting agent` }
      }
      try {
        const result = await adapter.draftBrief({ brief, timeoutMs: criteriaDraftTimeoutMs })
        const drafted = result?.brief
        if (drafted === null || typeof drafted !== 'object') {
          throw new Error('brief drafting returned no brief')
        }
        const strings = (list, max, limit) => (Array.isArray(list) ? list : [])
          .filter((entry) => typeof entry === 'string' && entry.trim() !== '')
          .slice(0, limit)
          .map((entry) => entry.trim().slice(0, max))
        const nextObjective = typeof drafted.objective === 'string' && drafted.objective.trim() !== ''
          ? drafted.objective.trim().slice(0, 8000)
          : objective
        const nextTitle = typeof drafted.title === 'string' && drafted.title.trim() !== ''
          ? drafted.title.trim().slice(0, 300)
          : title
        const nextScope = strings(drafted.scope, 300, 8)
        const inferred = undecided && DECIDABLE_TYPES.includes(result.type) ? result.type : null
        const criteria = strings(drafted.acceptanceCriteria, 1000, 6)
          .map((description) => ({ description, required: true }))
        return {
          brief: {
            title: nextTitle,
            objective: nextObjective,
            scope: nextScope,
            exclusions: strings(drafted.exclusions, 300, 8),
            // A model that wrote a brief but no rubric has not finished the
            // job; the rules supply the missing half rather than leaving the
            // form's rubric empty.
            acceptanceCriteria: criteria.length > 0
              ? criteria
              : draftCriteria({ title: nextTitle, objective: nextObjective, type: inferred ?? type, scope: nextScope }),
          },
          type: inferred,
          typeReason: inferred === null ? null : (result.typeReason ?? null),
          draftedBy: 'agent',
          model: modelLabel(result.model),
          sessionId: typeof result.sessionId === 'string' ? result.sessionId : null,
          runtime: typeof result.runtime === 'string' ? result.runtime : status.name,
          finishedAt: typeof result.finishedAt === 'string' ? result.finishedAt : null,
          reason: null,
        }
      } catch (error) {
        // A slow or unavailable model must not stop the brief from existing.
        warn(`workbench: brief drafting failed: ${error?.message ?? error}`)
        return { ...organized(), reason: String(error?.message ?? error).slice(0, 300) }
      }
    },

    updateWorkItem: command({ tx: true, cas: 'id' }, (input = {}, actor, { item, event }) => {
      const patch = input.patch ?? input
      // A closed task is the record of why it was closed: its brief, its
      // rubric and its routing stay as they were when it closed. Filing it
      // under another project is not part of that record and still works; a
      // completed task is reopened first.
      if (isClosedStatus(item.status)) {
        const fields = ['title', 'type', 'objective', 'context', 'scope', 'exclusions', 'acceptanceCriteria',
          'priority', 'autonomy', 'dueAt', 'mounts'].filter((field) => patch[field] !== undefined)
        if (fields.length > 0) {
          conflict('a closed task is the record of why it was closed; reopen it before changing it', {
            reason: 'task_closed',
            status: item.status,
            fields,
          })
        }
      }
      const updated = { ...item }

      if (patch.title !== undefined) updated.title = requireString(patch.title, 'title', { max: 300 })
      if (patch.type !== undefined) updated.type = oneOf(patch.type, TYPES, 'type', item.type)
      if (patch.objective !== undefined) updated.objective = requireString(patch.objective, 'objective', { max: 8000 })
      if (patch.context !== undefined) updated.context = patch.context === null ? null : String(patch.context)
      if (patch.scope !== undefined) updated.scope = stringList(patch.scope, 'scope')
      if (patch.exclusions !== undefined) updated.exclusions = stringList(patch.exclusions, 'exclusions')
      if (patch.acceptanceCriteria !== undefined) {
        updated.acceptanceCriteria = normalizeCriteria(patch.acceptanceCriteria, item.acceptanceCriteria)
      }
      if (patch.projectId !== undefined) {
        if (repo.getProject(patch.projectId) === null) notFound('project', patch.projectId)
        updated.projectId = patch.projectId
      }
      if (patch.priority !== undefined) updated.priority = oneOf(patch.priority, PRIORITIES, 'priority', item.priority)
      if (patch.autonomy !== undefined) updated.autonomy = oneOf(patch.autonomy, AUTONOMY, 'autonomy', item.autonomy)
      if (patch.dueAt !== undefined) updated.dueAt = patch.dueAt
      if (patch.mounts !== undefined) updated.mounts = normalizeMounts(patch.mounts)
      // The ceiling applies to what the task ends up with, not only to a
      // change: a policy tightened after the task was created caps it here,
      // under the project it is in now.
      const effective = resolvePolicy(
        repo.workspaceInfo()?.policy ?? {},
        repo.getProject(updated.projectId)?.policy ?? {},
      )
      updated.autonomy = cappedAutonomy(updated.autonomy, effective.maxAutonomy)

      let saved = saveItem(item, updated)
      const resolvedActor = actorOf(actor)
      event('work_item.updated', {
        fields: Object.keys(patch).filter((key) => key !== 'id' && key !== 'expectedRevision'),
      }, {
        actor: resolvedActor,
      })
      // A type that is changed after creation is somebody's decision, and the
      // log says whose: nothing infers over it later.
      if (patch.type !== undefined && saved.type !== item.type) {
        event('work_item.type_changed', {
          from: item.type,
          to: saved.type,
          source: resolvedActor.startsWith('human:') ? 'human' : 'agent',
        }, { actor: resolvedActor })
      }
      // Adding a mount is the answer to a scope stop. When the new roots
      // cover every path the brief named, the task goes back to the queue in
      // the same command instead of waiting for a second click.
      if (patch.mounts !== undefined && saved.status === 'awaiting_input'
        && isWorkspaceScopeReason(saved.waitingReason) && !ctx.workspaceScopeFor(saved).blocked) {
        saved = applyTransition(saved, 'queued', {
          reason: 'workspace scope satisfied by read-only mounts',
          actor: resolvedActor,
        })
        event('work_item.workspace_scope_cleared', { mounts: saved.mounts }, { actor: resolvedActor })
      }
      return saved
    }),

    /**
     * Pick the role this task's next assignment attempts run as: the board's
     * Agent swimlanes write here. The choice is recorded on the task, so a
     * later resume, retry or recovery creates its replacement attempt with the
     * same profile; null hands the stage back to the workflow's own profile.
     */
    reassignWorkstream: command({ tx: true, cas: 'id' }, (input = {}, actor, { item, event }) => {
      if (item.status === 'archived' || item.status === 'canceled') {
        conflict('a closed task cannot be reassigned', { status: item.status })
      }
      const raw = input.agentProfile
      const target = raw === null || raw === undefined || raw === '' ? null : requireString(raw, 'agentProfile', { max: 80 })
      if (target !== null) {
        const profiles = new Set(
          (definitions ?? []).flatMap((entry) => (entry.manifest?.stages ?? []).map((stage) => stage.agentProfile))
            .filter((profile) => typeof profile === 'string' && profile !== ''),
        )
        if (!profiles.has(target)) {
          validation(`unknown agent profile: ${target}`, { field: 'agentProfile', allowed: [...profiles].sort() })
        }
      }
      const previous = item.agentProfile ?? null
      if (previous === target) return item
      const saved = saveItem(item, { agentProfile: target })
      event('work_item.reassigned', {
        fromProfile: previous,
        toProfile: target,
        previousRevision: item.revision,
        revision: saved.revision,
      }, { actor: actorOf(actor) })
      return saved
    }),

    /**
     * What a status change would do, before it happens. The room can show the
     * gate, the side effects and the warnings in the confirm step instead of
     * letting a person discover them afterwards.
     */
    previewTransition({ id, to } = {}) {
      const resolvedId = requireId(id)
      const target = requireString(to, 'to', { max: 40 })
      if (!isStatus(target)) validation(`unknown status: ${target}`, { allowed: WORK_ITEM_STATUSES })
      const item = load(resolvedId)
      const allowedStatuses = nextStatuses(item.status)
      const result = {
        id: resolvedId,
        from: item.status,
        to: target,
        revision: item.revision,
        allowed: allowedStatuses.includes(target),
        allowedStatuses,
        requiresConfirm: false,
        effects: [],
        warnings: [],
      }
      if (!result.allowed) return result
      if (target === 'ready' && autoCriteria && (item.acceptanceCriteria ?? []).length === 0) {
        result.effects.push({ code: 'criteria.drafted', summary: 'a rubric will be drafted from the brief' })
      }
      if (target === 'canceled' || target === 'archived') {
        result.requiresConfirm = true
        const approvals = ro.listPendingApprovalsForItem(resolvedId)
        if (approvals.length > 0) {
          result.effects.push({
            code: 'approvals.expired',
            count: approvals.length,
            summary: 'pending approvals will be expired',
          })
        }
      }
      const activeRun = ro.listRunsForItem(resolvedId, 5)
        .find((run) => run.status === 'running' || run.status === 'waiting_approval')
      if (activeRun !== undefined && ['canceled', 'archived', 'completed'].includes(target)) {
        result.warnings.push({
          code: 'run.active',
          runId: activeRun.id,
          summary: 'a run is still active; cancel it explicitly if that is intended',
        })
      }
      if (target === 'completed') {
        const gate = completionGate(item)
        if (gate.ok !== true) {
          result.warnings.push({
            code: gate.reason === 'no_acceptance_criteria' ? 'criteria.missing' : 'criteria.pending',
            unmet: gate.unmet.length,
            summary: gate.reason === 'no_acceptance_criteria'
              ? 'the task has no acceptance criteria'
              : `${gate.unmet.length} required criteria are not passed`,
          })
        }
      }
      if (target === 'queued' || target === 'in_progress') {
        const unmet = unmetDependencies(item)
        if (unmet.length > 0) {
          result.warnings.push({ code: 'dependencies.unmet', unmet, summary: 'dependencies are not met' })
        }
      }
      return result
    },

    transition: command({
      tx: true,
      cas: 'id',
      // Who may make this move is settled before the task is read: a caller
      // that may not act learns nothing about it.
      before: (input = {}, actor) => {
        const to = requireString(input.to, 'to', { max: 40 })
        if (!isStatus(to)) validation(`unknown status: ${to}`, { allowed: WORK_ITEM_STATUSES })
        // Anything that is not a person may only shape a task: queueing it,
        // starting it, completing it, canceling it and archiving it stay with a
        // human, whatever the caller claims to be.
        if (!actorOf(actor).startsWith('human:') && !AGENT_STATUS_TARGETS.includes(to)) {
          forbidden(`only a person may move a task to ${to}`, { to, allowed: AGENT_STATUS_TARGETS })
        }
        return { to }
      },
    }, (input = {}, actor, { item: loaded, prepared: { to } }) => {
      let item = loaded
      // A live run owns the task's status: moving it by hand would leave the
      // run finishing into a status nobody chose. Closing the task is the
      // one move that ends the run first.
      const live = liveRuns(item.id)
      if (live.length > 0) {
        if (to !== 'canceled' && to !== 'archived') {
          conflict('a run is still active for this task; pause or cancel it first', {
            reason: 'run_active', runIds: live.map((run) => run.id), status: to,
          })
        }
        for (const run of live) ctx.runs.cancelRun({ runId: run.id }, actorOf(actor))
        item = load(item.id)
      }
      // A task reaching ready without a rubric gets one written from its own
      // brief: "ready" means the team may start, and a start needs criteria.
      const drafted = to === 'ready' && autoCriteria
        && (item.acceptanceCriteria ?? []).length === 0
        ? normalizeCriteria(draftCriteria(item), [])
        : null
      const saved = applyTransition(item, to, {
        waitingReason: typeof input.waitingReason === 'string' ? input.waitingReason : null,
        reason: typeof input.reason === 'string' ? input.reason : null,
        actor: actorOf(actor),
        ...(drafted === null ? {} : { patch: { acceptanceCriteria: drafted } }),
      })
      if (drafted !== null) {
        recordCriteriaDraft(saved, 'system:heuristic', drafted.length, actorOf(actor))
      }
      if (to === 'canceled' || to === 'archived') expirePendingApprovals(item.id, to)
      return autoQueue(saved, actorOf(actor))
    }),

    /**
     * Undo a completion. Completing is the one move with no reverse edge in the
     * state machine, so a mistaken click used to be permanent. The undo only
     * steps the status back to review and keeps the rubric verdicts and the
     * accepted deliverable exactly as they were: nothing is re-run, and the
     * task can be completed again in one click.
     */
    reopenWorkItem: command({ tx: true, cas: 'id', human: 'reopening a completed task' }, (input = {}, actor, { item, event }) => {
      if (item.status !== 'completed') {
        conflict('only completed work can be reopened', { status: item.status })
      }
      const saved = saveItem(item, {
        status: 'awaiting_review',
        waitingReason: null,
        waitingSince: nowIso(),
        completedAt: null,
      })
      event('work_item.reopened', { from: 'completed', to: 'awaiting_review', reason: input.reason ?? null })
      return saved
    }),

    verifyCriterion: command({ tx: true, cas: 'id' }, (input = {}, actor, { item, event }) => {
      const criterionId = requireId(input.criterionId, 'criterionId')
      const status = oneOf(input.status, CRITERION_STATUSES, 'status', 'passed')
      if (status === 'pending') validation('status must be a verification outcome, not pending')
      // A closed task's rubric is the record of why it was closed. A verdict
      // that lands afterwards — a late reviewer, a stale tab — would leave
      // "completed" beside a failed criterion, or rewrite an archived task's
      // history. The client already shows these verdicts read-only; this is
      // the same rule for every other caller.
      const closed = {
        completed: 'a completed task cannot have its criteria verified; reopen it first',
        archived: 'an archived task cannot have its criteria verified',
        canceled: 'a canceled task cannot have its criteria verified',
      }[item.status]
      if (closed !== undefined) conflict(closed, { reason: 'task_closed', status: item.status })

      const index = item.acceptanceCriteria.findIndex((criterion) => criterion.id === criterionId)
      if (index < 0) notFound('acceptance criterion', criterionId)

      const resolvedActor = actorOf(actor)
      const human = resolvedActor.startsWith('human:')
      // A model may not certify its own work: an agent's "passed" is stored as
      // inconclusive evidence, so completion still needs a human verdict.
      const recorded = !human && status === 'passed' ? 'inconclusive' : status
      const submittedNote = typeof input.note === 'string' ? input.note.trim() : ''
      // Re-verifying without a note keeps whatever note the criterion already
      // carried; an empty note must not throw (it used to reference an
      // out-of-scope `criterion`, so a note-less 标记通过 failed with a 500).
      const priorNote = item.acceptanceCriteria[index]?.note ?? null
      const note = recorded !== status
        ? [submittedNote, 'agent self-verification is recorded as evidence only'].filter(Boolean).join(' — ')
        : (submittedNote || priorNote)
      const criteria = item.acceptanceCriteria.map((criterion, i) => i === index
        ? {
            ...criterion,
            status: recorded,
            verifiedAt: nowIso(),
            verifiedBy: resolvedActor,
            note,
          }
        : criterion)

      const saved = saveItem(item, { acceptanceCriteria: criteria })
      event('work_item.criterion_verified', { criterionId, status: recorded, requested: status, note: note ?? null }, {
        actor: resolvedActor,
      })
      ctx.governance.recordVerificationRun({
        workItemId: item.id,
        criterionId,
        status: recorded,
        summary: note ?? null,
        evidence: input.evidence ?? [],
        verifier: resolvedActor,
      }, resolvedActor, { inTransaction: true, skipEvent: true })
      // Acceptance and the rubric are two halves of one decision. Whichever
      // half lands last closes the task; otherwise a reviewer who verifies
      // the last criterion after accepting the delivery leaves the task
      // stranded in awaiting_review with every decision already made.
      if (recorded === 'passed' && saved.status === 'awaiting_review') {
        const gate = completionGate(saved)
        const primary = primaryArtifact(saved.id)
        if (gate.ok && (primary === null || primary.reviewStatus === 'accepted')) {
          return applyTransition(saved, 'completed', {
            reason: 'every required criterion passed after the deliverable was accepted',
            actor: resolvedActor,
          })
        }
      }
      return saved
    }),

    /**
     * Manual board order. This is a reader preference stored next to the item,
     * never an execution dependency, so it does not touch status or runs.
     */
    reorderWorkItem: command({ tx: true, cas: 'id' }, (input = {}, actor, { item, event }) => {
      if (input.status !== undefined && input.status !== item.status) {
        conflict('reordering cannot change the status', { from: item.status, to: input.status })
      }
      const ordered = repo.listItemsByStatusOrdered(item.status).map((row) => row.id)
      const ids = ordered.filter((entry) => entry !== item.id)
      const requested = Number(input.targetIndex)
      const index = Number.isFinite(requested)
        ? Math.max(0, Math.min(Math.trunc(requested), ids.length))
        : ids.length
      ids.splice(index, 0, item.id)
      repo.reorderInStatus(item.status, ids)
      const saved = saveItem(item, { sortOrder: index + 1 })
      event('work_item.reordered', { status: item.status, index })
      return saved
    }),
  }
}
