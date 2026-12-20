/**
 * Projects: the long-lived container a task belongs to, with the context,
 * knowledge and decisions that outlive any single task.
 */

import { nowIso } from '../../domain/ids.js'
import { conflict, notFound, validation } from '../../domain/errors.js'
import { oneOf, requireId, requireString } from '../validators.js'
import { createCommand } from '../command.js'
import { applyPolicyUpdate } from '../policy.js'

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createProjectCommands(ctx) {
  const { repo, saveItem } = ctx
  const command = createCommand(ctx)

  return {
    createProject: command({ tx: true }, (input = {}, actor, { event }) => {
      const title = requireString(input.title, 'title', { max: 200 })

      const project = repo.createProject({
        title,
        description: typeof input.description === 'string' ? input.description : '',
        contextRef: typeof input.contextRef === 'string' ? input.contextRef : undefined,
      })
      event('project.created', { title: project.title }, { aggregateType: 'project', aggregateId: project.id })
      return project
    }),

    updateProject: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')

      const project = repo.getProject(id)
      if (project === null) notFound('project', id)
      const title = input.title === undefined
        ? project.title
        : requireString(input.title, 'title', { max: 200 })
      const description = input.description === undefined
        ? project.description
        : String(input.description)
      const status = oneOf(input.status, ['active', 'archived'], 'status', project.status)
      const updated = repo.updateProject(id, {
        title,
        description,
        status,
        contextJson: input.contextJson === undefined ? project.contextJson : input.contextJson,
      })
      event('project.updated', {
        title: updated.title,
        status: updated.status,
        fields: Object.keys(input).filter((key) => key !== 'id'),
      }, {
        aggregateType: 'project',
        aggregateId: id,
      })
      return updated
    }),

    deleteProject: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')

      const project = repo.getProject(id)
      if (project === null) notFound('project', id)
      if (id === repo.defaultIds().projectId) {
        conflict('the default Inbox project cannot be deleted', { projectId: id })
      }
      // Deleting a project must never destroy work. Anything still filed
      // under it moves to the Inbox first, one audited event per item, so the
      // deletion is reversible in meaning even though the project row is not.
      const count = repo.countWorkItemsInProject(id)
      const movedTo = repo.defaultIds().projectId
      let moved = 0
      if (count > 0) {
        const now = nowIso()
        for (const item of repo.listWorkItems({ projectId: id, limit: count })) {
          saveItem(item, { projectId: movedTo, updatedAt: now })
          moved += 1
          event('work_item.project_moved', { fromProjectId: id, toProjectId: movedTo, reason: 'project_deleted' }, {
            aggregateId: item.id,
          })
        }
      }
      repo.deleteProject(id)
      event('project.deleted', {
        title: project.title,
        movedWorkItemCount: moved,
        movedToProjectId: moved > 0 ? movedTo : null,
      }, {
        aggregateType: 'project',
        aggregateId: id,
      })
      return moved > 0
        ? { id, deleted: true, moved, movedTo }
        : { id, deleted: true }
    }),

    updateProjectContext: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')

      const project = repo.getProject(id)
      if (project === null) notFound('project', id)
      const incoming = input.context
      if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) {
        validation('context must be an object', { field: 'context' })
      }
      const contextJson = { ...project.contextJson, ...incoming }
      if (contextJson.brief !== undefined && typeof contextJson.brief !== 'string') {
        validation('context.brief must be a string', { field: 'brief' })
      }
      const updated = repo.updateProject(id, {
        title: project.title,
        description: project.description,
        status: project.status,
        contextJson,
      })
      event('project.context_updated', { fields: Object.keys(incoming) }, { aggregateType: 'project', aggregateId: id })
      return updated
    }),

    addProjectKnowledge: command({ tx: true }, (input = {}, actor, { event }) => {
      const projectId = requireId(input.projectId, 'projectId')
      const title = requireString(input.title, 'title', { max: 200 })
      const kind = oneOf(input.kind, ['note', 'link', 'deliverable', 'reference'], 'kind', 'note')

      if (repo.getProject(projectId) === null) notFound('project', projectId)
      const knowledge = repo.createKnowledge({
        projectId,
        kind,
        title,
        body: typeof input.body === 'string' ? input.body : '',
        uri: typeof input.uri === 'string' ? input.uri : null,
      })
      event('project.knowledge_added', { knowledgeId: knowledge.id, kind, title }, {
        aggregateType: 'project',
        aggregateId: projectId,
      })
      return knowledge
    }),

    deleteProjectKnowledge: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')

      const knowledge = repo.getKnowledge(id)
      if (knowledge === null) notFound('project knowledge', id)
      repo.deleteKnowledge(id)
      event('project.knowledge_removed', { knowledgeId: id, title: knowledge.title }, {
        aggregateType: 'project',
        aggregateId: knowledge.projectId,
      })
      return { id, deleted: true }
    }),

    /**
     * A project's own policy. It has the same narrowing fields as the
     * workspace policy (tools, network, read/write roots, autonomy) and can
     * only make execution stricter; sending null for a field removes it so the
     * project inherits the workspace again. A person's decision, never an
     * agent's.
     */
    updateProjectPolicy: command({ tx: true, human: 'changing the project policy' }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')
      const project = repo.getProject(id)
      if (project === null) notFound('project', id)
      const source = input.policy ?? input
      if (source === null || typeof source !== 'object' || Array.isArray(source)) {
        validation('policy must be an object', { field: 'policy' })
      }
      if (source.scripts !== undefined) {
        validation('project policies cannot set scripts; scripts belong to the workspace', { field: 'scripts' })
      }
      // A model route is not a narrowing of the workspace's: a project that
      // named its own would be a second place that decides what runs.
      if (source.models !== undefined) {
        validation('project policies cannot set models; model routes belong to the workspace', { field: 'models' })
      }
      const next = applyPolicyUpdate(project.policy ?? {}, source, { inheritNull: true })
      const saved = repo.updateProjectPolicy(id, next)
      event('project.policy_updated', { policy: next }, { aggregateType: 'project', aggregateId: id })
      return saved
    }),

    recordProjectDecision: command({ tx: true }, (input = {}, actor, { event }) => {
      const projectId = requireId(input.projectId, 'projectId')
      const title = requireString(input.title, 'title', { max: 200 })
      const decision = requireString(input.decision, 'decision', { max: 4000 })

      if (repo.getProject(projectId) === null) notFound('project', projectId)
      const record = repo.createDecision({
        projectId,
        title,
        decision,
        rationale: typeof input.rationale === 'string' ? input.rationale : '',
        status: oneOf(input.status, ['proposed', 'decided', 'superseded'], 'status', 'decided'),
      })
      event('project.decision_recorded', { decisionId: record.id, title }, {
        aggregateType: 'project',
        aggregateId: projectId,
      })
      return record
    })
  }
}
