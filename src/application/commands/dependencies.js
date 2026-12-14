/**
 * The edges between tasks, and the plan that draws them.
 *
 * An edge is a gate: it says when the dependent may run (see
 * `dependencySatisfied`), never merely that two tasks are related. A plan is
 * an immutable revision of a task's brief plus, optionally, the chain of child
 * tasks it creates; the chain itself is built by the task module, so a child
 * is created by the same rules as any other task.
 */

import { routeWorkItem } from '../../domain/workflow.js'
import { inferTaskType } from '../../domain/task-type.js'
import { conflict, notFound } from '../../domain/errors.js'
import {
  DEPENDENCY_GATES,
  TYPES,
  normalizeCriteria,
  normalizeMounts,
  oneOf,
  requireId,
  requireString,
  stringList,
} from '../validators.js'
import { createCommand } from '../command.js'

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createDependencyCommands(ctx) {
  const { repo, actorOf, load, saveItem, definitions, createChain } = ctx
  const command = createCommand(ctx)

  return {
    addDependency: command({ tx: true, cas: 'workItemId' }, (input = {}, actor, { item, event }) => {
      const dependsOnId = requireId(input.dependsOnId, 'dependsOnId')
      const gate = oneOf(input.gate, DEPENDENCY_GATES, 'gate', 'completed')
      const inputs = stringList(input.inputs, 'inputs').filter((entry) => entry === 'primary')

      load(dependsOnId)
      if (repo.getDependency(item.id, dependsOnId) != null) {
        conflict('dependency already exists', { workItemId: item.id, dependsOnId })
      }
      if (repo.wouldCreateCycle(item.id, dependsOnId)) {
        conflict('dependency would create a cycle', { workItemId: item.id, dependsOnId })
      }
      repo.addDependency(item.id, dependsOnId, 'blocks', { gate, inputs })
      const saved = saveItem(item)
      event('work_item.dependency_added', { dependsOnId, gate, inputs })
      return { workItem: saved, dependsOnId }
    }),

    /** Change what an existing edge waits for, without redrawing the chain. */
    updateDependency: command({ tx: true, cas: 'workItemId' }, (input = {}, actor, { item, event }) => {
      const dependsOnId = requireId(input.dependsOnId, 'dependsOnId')
      const gate = oneOf(input.gate, DEPENDENCY_GATES, 'gate', undefined)
      const inputs = input.inputs === undefined
        ? undefined
        : stringList(input.inputs, 'inputs').filter((entry) => entry === 'primary')

      const existing = repo.getDependency(item.id, dependsOnId)
      if (existing == null) notFound('dependency', `${item.id} → ${dependsOnId}`)
      const updated = repo.updateDependency(item.id, dependsOnId, {
        gate: gate ?? existing.gate ?? 'completed',
        inputs: inputs ?? existing.inputs ?? [],
      })
      const saved = saveItem(item)
      event('work_item.dependency_updated', { dependsOnId, gate: updated.gate, inputs: updated.inputs })
      // A gate that is now satisfied is a gate that opened: a queued dependent
      // does not wait for someone to notice.
      const released = ctx.releaseIfUnblocked(saved, {
        dependsOnId, gate: updated.gate, cause: 'dependency_updated',
      }, actorOf(actor))
      return { workItem: saved, dependency: updated, released }
    }),

    removeDependency: command({ tx: true, cas: 'workItemId' }, (input = {}, actor, { item, event }) => {
      const dependsOnId = requireId(input.dependsOnId, 'dependsOnId')

      if (repo.getDependency(item.id, dependsOnId) == null) {
        notFound('dependency', `${item.id} → ${dependsOnId}`)
      }
      repo.removeDependency(item.id, dependsOnId)
      const saved = saveItem(item)
      event('work_item.dependency_removed', { dependsOnId })
      // The edge that was holding a queued task back is gone, and nothing
      // else holds it: it is released here, not whenever someone looks again.
      const released = ctx.releaseIfUnblocked(saved, {
        dependsOnId, gate: null, cause: 'dependency_removed',
      }, actorOf(actor))
      return { workItem: saved, dependsOnId, released }
    }),

    /** Deterministic brief/plan draft: the router's own route, no model call. */
    previewPlan(input = {}) {
      const title = typeof input.title === 'string' ? input.title : ''
      const objective = typeof input.objective === 'string' ? input.objective : ''
      const requested = oneOf(input.type, TYPES, 'type', 'general')
      // A brief with no type is routed as the type it will be created with,
      // so the preview cannot promise a workflow the run would not use. The
      // rules are what the preview can see; the drafting agent may decide
      // differently when the task is created.
      const guess = requested === 'general' ? inferTaskType({ title, objective }) : null
      const type = guess === null ? requested : guess.type
      const route = routeWorkItem({ title, objective, type })
      const definition = definitions.find((entry) => entry.manifest.id === route.workflowId) ?? null
      return {
        route: { workflowId: route.workflowId, reason: route.reason },
        workflow: definition === null ? null : {
          id: definition.manifest.id,
          title: definition.manifest.title,
          version: definition.version,
          stages: definition.manifest.stages.map((stage) => ({
            id: stage.id,
            title: stage.title,
            agentProfile: stage.agentProfile,
            capabilities: stage.capabilities ?? [],
            playbook: stage.playbook ?? null,
            principles: stage.principles ?? [],
            fanout: stage.fanout ?? null,
          })),
        },
        type,
        typeSource: requested !== 'general' ? 'human' : (guess.type === 'general' ? null : 'heuristic'),
        typeReason: guess?.reason ?? null,
        source: 'router',
      }
    },

    /**
     * Confirm a brief/plan. The plan map is stored as an immutable revision and
     * the WorkItem fields it describes are patched under the same CAS, so a
     * later reader can tell which plan a run started with.
     */
    applyPlan: command({ tx: true, cas: 'id' }, (input = {}, actor, { item, event }) => {
      const patch = input.patch ?? {}

      const updated = { ...item }
      if (patch.objective !== undefined) {
        updated.objective = requireString(patch.objective, 'objective', { max: 8000 })
      }
      if (patch.context !== undefined) updated.context = patch.context === null ? null : String(patch.context)
      if (patch.scope !== undefined) updated.scope = stringList(patch.scope, 'scope')
      if (patch.exclusions !== undefined) updated.exclusions = stringList(patch.exclusions, 'exclusions')
      if (patch.acceptanceCriteria !== undefined) {
        updated.acceptanceCriteria = normalizeCriteria(patch.acceptanceCriteria, item.acceptanceCriteria)
      }
      if (patch.mounts !== undefined) updated.mounts = normalizeMounts(patch.mounts)
      const saved = saveItem(item, updated)
      const chainPatch = patch.chain ?? input.chain ?? null
      const revision = repo.createPlanRevision({
        workItemId: item.id,
        summary: typeof input.summary === 'string' ? input.summary.slice(0, 2000) : null,
        patch: {
          objective: patch.objective ?? null,
          scope: patch.scope ?? null,
          exclusions: patch.exclusions ?? null,
          acceptanceCriteria: patch.acceptanceCriteria ?? null,
          context: patch.context ?? null,
          mounts: patch.mounts ?? null,
          workflowId: typeof input.workflowId === 'string' ? input.workflowId : null,
          chain: chainPatch,
        },
        createdBy: actorOf(actor),
      })
      event('work_item.plan_revised', {
        planRevisionId: revision.id,
        revisionNo: revision.revisionNo,
        summary: revision.summary,
      })
      // The chain becomes real work: child nodes with their own briefs and
      // edges that gate execution. Creating none is not an error — a plan
      // may only revise this task.
      const chain = createChain(saved, chainPatch, actorOf(actor))
      if (chain !== null) {
        event('work_item.chain_planned', { planRevisionId: revision.id, nodes: chain.nodes, edges: chain.edges })
      }
      return { workItem: saved, planRevision: revision, chain }
    })
  }
}
