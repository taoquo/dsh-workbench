import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'

const codeOf = (fn) => {
  try {
    fn()
  } catch (error) {
    return error.code
  }
  return 'NO_ERROR'
}

test('board order persists within a status and is revision-checked', () => {
  withWorkbench(({ service }) => {
    const a = readyItem(service, { title: 'First ready' })
    const b = readyItem(service, { title: 'Second ready' })
    const c = readyItem(service, { title: 'Third ready' })

    const moved = service.reorderWorkItem({ id: c.id, targetIndex: 0, expectedRevision: c.revision })
    assert.equal(moved.revision, c.revision + 1)
    const ordered = service.listWorkItems({ status: 'ready' }).map((item) => item.id)
    assert.equal(ordered[0], c.id)

    assert.equal(
      codeOf(() => service.reorderWorkItem({ id: c.id, targetIndex: 0, expectedRevision: c.revision })),
      'CONFLICT',
    )
    assert.equal(
      codeOf(() => service.reorderWorkItem({ id: c.id, targetIndex: 0, status: 'in_progress', expectedRevision: moved.revision })),
      'CONFLICT',
    )
    assert.ok([a.id, b.id].every((id) => ordered.includes(id)))
  })
})

test('a dependency edge can be removed and cycles are still refused', () => {
  withWorkbench(({ service }) => {
    const a = readyItem(service, { title: 'Dependency A' })
    const b = readyItem(service, { title: 'Dependency B' })

    const linked = service.addDependency({ workItemId: a.id, dependsOnId: b.id, expectedRevision: a.revision })
    assert.equal(service.getWorkItem(a.id).dependencies.length, 1)
    assert.equal(
      codeOf(() => service.addDependency({
        workItemId: a.id, dependsOnId: b.id, expectedRevision: linked.workItem.revision,
      })),
      'CONFLICT',
      'the same edge is not added twice',
    )

    const removed = service.removeDependency({
      workItemId: a.id, dependsOnId: b.id, expectedRevision: linked.workItem.revision,
    })
    assert.equal(service.getWorkItem(a.id).dependencies.length, 0)
    assert.equal(removed.workItem.revision, linked.workItem.revision + 1)

    assert.equal(
      codeOf(() => service.removeDependency({ workItemId: a.id, dependsOnId: b.id, expectedRevision: removed.workItem.revision })),
      'NOT_FOUND',
    )
    assert.equal(
      codeOf(() => service.addDependency({ workItemId: b.id, dependsOnId: a.id, expectedRevision: b.revision })),
      'NO_ERROR',
    )
    assert.equal(
      codeOf(() => service.addDependency({ workItemId: a.id, dependsOnId: b.id, expectedRevision: removed.workItem.revision })),
      'CONFLICT',
      'the reverse edge would close a cycle',
    )
  })
})

test('the dependency graph returns every visible node and edge in one read', () => {
  withWorkbench(({ service }) => {
    const a = readyItem(service, { title: 'Plan map prerequisite' })
    const b = readyItem(service, { title: 'Plan map dependent' })
    const hidden = readyItem(service, { title: 'Plan map archived' })
    service.addDependency({ workItemId: b.id, dependsOnId: a.id, expectedRevision: b.revision })
    service.addDependency({ workItemId: b.id, dependsOnId: hidden.id, expectedRevision: b.revision + 1 })
    service.transition({
      id: hidden.id, to: 'canceled', expectedRevision: service.getWorkItem(hidden.id).workItem.revision,
    }, 'human:local')

    const graph = service.dependencyGraph()
    assert.ok(graph.items.some((item) => item.id === a.id))
    assert.ok(graph.items.some((item) => item.id === b.id))
    assert.equal(graph.items.some((item) => item.id === hidden.id), false)
    assert.deepEqual(graph.edges, [{
      workItemId: b.id,
      dependsOnId: a.id,
      type: 'blocks',
      gate: 'completed',
      inputs: [],
      createdAt: graph.edges[0].createdAt,
    }])
  })
})

test('a plan revision is stored immutably and the run is bound to it', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    const applied = service.applyPlan({
      id: item.id,
      expectedRevision: item.revision,
      summary: 'Split the work into reproduce, fix and verify',
      workflowId: 'bug-fix',
      patch: {
        objective: 'Reproduce, fix and verify the reported crash.',
        scope: ['reproduction', 'fix', 'verification'],
        acceptanceCriteria: ['The crash no longer reproduces', 'A regression test covers it'],
      },
    }, 'human:local')

    assert.equal(applied.planRevision.revisionNo, 1)
    assert.equal(applied.workItem.objective, 'Reproduce, fix and verify the reported crash.')
    assert.deepEqual(applied.workItem.acceptanceCriteria.map((criterion) => criterion.id), ['ac_1', 'ac_2'])

    const queued = service.transition({
      id: item.id, to: 'queued', expectedRevision: applied.workItem.revision,
    })
    assert.equal(queued.status, 'queued')
    const started = service.startRun({ workItemId: item.id }, 'human:local')
    assert.equal(started.run.planRevisionId, applied.planRevision.id)

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.planRevisions.length, 1)
    assert.equal(detail.planRevisions[0].summary, 'Split the work into reproduce, fix and verify')
    assert.equal(service.listPlanRevisions(item.id)[0].id, applied.planRevision.id)

    const second = service.applyPlan({
      id: item.id,
      expectedRevision: service.getWorkItem(item.id).workItem.revision,
      summary: 'Replan after the first attempt',
      patch: { acceptanceCriteria: ['The crash no longer reproduces'] },
    }, 'human:local')
    assert.equal(second.planRevision.revisionNo, 2)
    assert.equal(service.listPlanRevisions(item.id).length, 2)
  })
})

test('stage reports are stored as readable deliverables, and review has a verdict', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Fix login crash', type: 'engineering' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    let detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.ok(detail.artifacts.length >= 1)
    assert.ok(detail.artifacts.every((artifact) => artifact.contentPath !== null))
    assert.ok(detail.artifacts.every((artifact) => artifact.reviewStatus === 'pending'))

    const artifact = detail.artifacts[0]
    assert.equal(artifact.role, 'primary', 'one delivery carries the review decision')
    const content = service.artifactContent({ id: artifact.id })
    assert.equal(content.available, true)
    assert.equal(content.encoding, 'utf8')
    assert.match(content.content, /stageId/)
    assert.equal(content.artifact.hash, artifact.hash)
    assert.equal(content.truncated, false)

    const accepted = service.acceptDeliverable({ id: artifact.id, note: 'Looks right' }, 'human:local')
    assert.equal(accepted.artifact.reviewStatus, 'accepted')
    assert.equal(accepted.artifact.reviewNote, 'Looks right')
    assert.equal(accepted.completed, false, 'the completion gate still has unverified criteria')

    const changed = service.requestChanges({
      id: item.id,
      expectedRevision: service.getWorkItem(item.id).workItem.revision,
      note: 'Cover the empty-password case too',
    }, 'human:local')
    assert.equal(changed.workItem.status, 'in_progress')
    detail = service.getWorkItem(item.id)
    assert.equal(detail.artifacts.find((entry) => entry.id === artifact.id).reviewStatus,
      'changes_requested', 'the delivery decision is now "send back"')
    assert.ok(
      detail.artifacts.filter((entry) => entry.id !== artifact.id)
        .every((entry) => entry.reviewStatus === 'pending'),
      'support and receipts are evidence, never open decisions',
    )
    assert.ok(detail.events.some((event) => event.type === 'work_item.changes_requested'))
  })
})

test('accepting the deliverable completes work only when every required criterion passed', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Fix login crash', type: 'engineering' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    let detail = service.getWorkItem(item.id)
    for (const criterion of detail.workItem.acceptanceCriteria) {
      detail = service.getWorkItem(item.id)
      service.verifyCriterion({
        id: item.id,
        criterionId: criterion.id,
        status: 'passed',
        note: 'Verified in the running app',
        expectedRevision: detail.workItem.revision,
      }, 'human:local')
    }

    detail = service.getWorkItem(item.id)
    const accepted = service.acceptDeliverable({
      id: detail.artifacts[0].id, note: 'Ship it',
    }, 'human:local')
    assert.equal(accepted.completed, true)
    assert.equal(accepted.workItem.status, 'completed')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'completed')
  })
})

test('pausing a run cancels its live assignment and resuming starts a new attempt', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Fix login crash', type: 'engineering' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id }, 'human:local')

    const paused = service.pauseRun({ runId: started.run.id }, 'human:local')
    assert.equal(paused.run.status, 'paused')
    assert.equal(paused.canceledAssignments, 1)
    let detail = service.getWorkItem(item.id)
    assert.equal(detail.activeRun.status, 'paused')
    assert.ok(detail.grants.every((grant) => grant.revokedAt !== null))
    assert.equal(
      codeOf(() => service.pauseRun({ runId: started.run.id }, 'human:local')),
      'CONFLICT',
    )

    const resumed = service.resumeRun({ runId: started.run.id }, 'human:local')
    assert.equal(resumed.run.status, 'running')
    assert.equal(resumed.assignment.attempt, 2)
    assert.equal(resumed.assignment.stageId, started.assignment.stageId)
    detail = service.getWorkItem(item.id)
    assert.equal(detail.activeRun.status, 'running')
    assert.ok(detail.events.some((event) => event.type === 'run.paused'))
    assert.ok(detail.events.some((event) => event.type === 'run.resumed'))
  })
})

test('notifications are derived, dismissible per occurrence, and snoozable', () => {
  withWorkbench(({ service }) => {
    const item = makeReviewable(service)
    let feed = service.notifications()
    const review = feed.entries.find((entry) => entry.workItemId === item.id && entry.kind === 'review')
    assert.ok(review)
    assert.equal(review.kind, 'review')
    assert.equal(review.status, 'awaiting_review')
    assert.equal(feed.counts.review >= 1, true)

    const snoozed = service.snoozeNotification({ key: review.key, minutes: 30 })
    feed = service.notifications()
    assert.equal(feed.entries.some((entry) => entry.key === review.key), false)
    assert.equal(
      feed.snoozed.some((entry) => entry.key === review.key && entry.snoozedUntil === snoozed.until),
      true,
    )

    const other = makeReviewable(service)
    const otherReview = service.notifications().entries
      .find((entry) => entry.workItemId === other.id && entry.kind === 'review')
    service.markNotificationRead({ key: otherReview.key }, 'human:local')
    feed = service.notifications()
    assert.equal(feed.entries.some((entry) => entry.key === otherReview.key), false)
    assert.equal(feed.snoozed.some((entry) => entry.key === otherReview.key), false)
  })
})

test('project context, knowledge and decisions are readable on the project', () => {
  withWorkbench(({ service }) => {
    const project = service.createProject({ title: 'Launch', description: 'Release the new surface' })
    service.updateProjectContext({ id: project.id, context: { brief: 'Ship the redesign', teamContext: 'Two roles' } })
    const knowledge = service.addProjectKnowledge({
      projectId: project.id, kind: 'link', title: 'Design doc', uri: 'https://example.invalid/doc',
    })
    const decision = service.recordProjectDecision({
      projectId: project.id, title: 'Scope', decision: 'No uploads in v1', rationale: 'Connector work is not ready',
    })

    const detail = service.getProjectDetail(project.id)
    assert.equal(detail.project.contextJson.brief, 'Ship the redesign')
    assert.equal(detail.knowledge.length, 1)
    assert.equal(detail.knowledge[0].id, knowledge.id)
    assert.equal(detail.decisions.length, 1)
    assert.equal(detail.decisions[0].id, decision.id)

    service.deleteProjectKnowledge({ id: knowledge.id })
    assert.equal(service.getProjectDetail(project.id).knowledge.length, 0)
  })
})

test('saved board views round-trip and can be removed', () => {
  withWorkbench(({ service }) => {
    const view = service.createSavedView({ name: 'Urgent engineering', filter: { priority: 'urgent', type: 'engineering' } })
    assert.deepEqual(service.savedViews().map((entry) => entry.id), [view.id])
    assert.deepEqual(service.savedViews()[0].filter, { priority: 'urgent', type: 'engineering' })
    service.deleteSavedView({ id: view.id })
    assert.deepEqual(service.savedViews(), [])
  })
})

/** A task sitting in awaiting_review with unverified criteria. */
function makeReviewable(service) {
  let item = readyItem(service, { title: 'Review the announcement', type: 'document' })
  item = service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  item = service.transition({ id: item.id, to: 'in_progress', expectedRevision: item.revision })
  service.transition({ id: item.id, to: 'awaiting_review', expectedRevision: item.revision })
  return item
}

test('saving the same deliverable to a project twice keeps one knowledge entry', () => {
  withWorkbench(({ service, drain }) => {
    const project = service.createProject({ title: 'Release 0.3', description: 'Ship it' })
    const item = readyItem(service, { title: 'Prepare release notes', projectId: project.id })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const detail = service.getWorkItem(item.id)
    assert.ok(detail.artifacts.length > 0, 'the run produced deliverables')
    const [artifact] = detail.artifacts

    const first = service.saveArtifactToProject({ id: artifact.id, projectId: project.id })
    const second = service.saveArtifactToProject({ id: artifact.id, projectId: project.id })
    assert.equal(second.id, first.id, 'the second save returns the same pointer')
    const saved = service.getProjectDetail(project.id).knowledge
      .filter((entry) => entry.uri === `workbench://artifact/${artifact.id}`)
    assert.equal(saved.length, 1)
    assert.equal(saved[0].kind, 'deliverable')
  })
})

test('requesting changes on one deliverable leaves the others pending', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Review the stage reports' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.ok(detail.artifacts.length >= 2)
    const [target, other] = detail.artifacts

    service.requestChanges({
      id: item.id, expectedRevision: detail.workItem.revision, note: 'add a rollback step', artifactId: target.id,
    }, 'human:local')

    const after = service.getWorkItem(item.id)
    const byId = new Map(after.artifacts.map((artifact) => [artifact.id, artifact]))
    assert.equal(byId.get(target.id).reviewStatus, 'changes_requested')
    assert.equal(byId.get(target.id).reviewNote, 'add a rollback step')
    assert.equal(byId.get(other.id).reviewStatus, 'pending', 'the note belongs to one file')
    assert.equal(after.workItem.status, 'in_progress')
  })
})
