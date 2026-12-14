import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'

const revisionOf = (service, id) => service.getWorkItem(id).workItem.revision

/** ready → queued → awaiting_input, without dispatching the queued message. */
const askForInput = (service, item, reason) => {
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
  service.transition({
    id: item.id,
    to: 'awaiting_input',
    waitingReason: reason,
    expectedRevision: revisionOf(service, item.id),
  }, 'human:local')
}

test('a review says which half of the decision is still missing', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Waiting on a verdict' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const before = service.getWorkItem(item.id)
    assert.equal(before.workItem.status, 'awaiting_review')
    assert.equal(before.waiting.kind, 'review')
    assert.equal(before.waiting.code, 'review_criteria')
    assert.equal(before.waiting.actor, 'human')
    assert.equal(before.waiting.params.count, 1)
    assert.ok(before.waiting.since, 'the waiting clock starts on entry')
    assert.equal(before.waiting.overdue, false)
    assert.equal(before.nextStep.key, 'review')
    assert.equal(before.nextStep.titleKey, 'nextStepReviewTitle')
    assert.deepEqual(
      before.nextStep.actions.map((action) => action.kind),
      ['tab', 'tab'],
      'an unread delivery comes before the rubric',
    )
    assert.equal(before.nextStep.actions[0].target, 'deliverables')
    assert.equal(before.nextStep.actions[0].primary, true)

    // The rubric is the first half; the delivery is the second.
    const criterion = before.workItem.acceptanceCriteria[0]
    service.verifyCriterion({
      id: item.id,
      criterionId: criterion.id,
      status: 'passed',
      expectedRevision: revisionOf(service, item.id),
    }, 'human:local')

    const after = service.getWorkItem(item.id)
    assert.equal(after.workItem.status, 'awaiting_review')
    assert.equal(after.waiting.code, 'review_deliverable')
    assert.equal(after.nextStep.key, 'review-accept')
    assert.equal(after.nextStep.actions[0].kind, 'artifact')
    assert.equal(after.nextStep.actions[0].artifactId, after.artifacts.find((a) => a.role === 'primary').id)
  })
})

test('a blocked queue names the prerequisites it is waiting for', () => {
  withWorkbench(({ service }) => {
    const prerequisite = readyItem(service, { title: 'Prerequisite' })
    const dependent = readyItem(service, { title: 'Dependent' })
    service.addDependency({
      workItemId: dependent.id,
      dependsOnId: prerequisite.id,
      expectedRevision: dependent.revision,
    })
    service.transition({
      id: dependent.id, to: 'queued', expectedRevision: revisionOf(service, dependent.id),
    }, 'human:local')

    const detail = service.getWorkItem(dependent.id)
    assert.equal(detail.waiting.kind, 'dependency')
    assert.equal(detail.waiting.code, 'dependency')
    assert.equal(detail.waiting.actor, 'team')
    assert.match(detail.waiting.params.titles, /Prerequisite/)
    assert.equal(detail.nextStep.key, 'held')
    assert.equal(detail.nextStep.titleKey, 'nextStepHeldTitle')
    assert.equal(detail.nextStep.actions[0].target, 'plan')

    // The list read model carries the same answer, not a second one.
    const row = service.listWorkItems().find((entry) => entry.id === dependent.id)
    assert.equal(row.waiting.code, 'dependency')
    assert.equal(row.nextStep.key, 'held')
  })
})

test('a workspace-scope stop exposes the paths and the mount action', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Needs a mount' })
    const reason = `workspace_scope::${JSON.stringify({ paths: ['/tmp/outside'], mounts: ['/tmp/outside'] })}`
    askForInput(service, item, reason)

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.waiting.code, 'workspace_scope')
    assert.match(detail.waiting.summaryKey, /waitingSummaryScope/)
    assert.deepEqual(detail.waiting.detail.paths, ['/tmp/outside'])
    assert.equal(detail.nextStep.key, 'scope')
    assert.equal(detail.nextStep.actions[0].kind, 'mounts')
  })
})

test('an answer and a block are different waits, not one attention bucket', () => {
  withWorkbench(({ service }) => {
    const input = readyItem(service, { title: 'Needs an answer' })
    askForInput(service, input, 'which region should this run in?')
    const answered = service.getWorkItem(input.id)
    assert.equal(answered.waiting.kind, 'input')
    assert.equal(answered.waiting.summaryKey, 'waitingSummaryInput')
    assert.equal(answered.nextStep.key, 'input')
    assert.equal(answered.nextStep.actions[0].target, 'progress')

    const blocked = readyItem(service, { title: 'Needs a decision' })
    service.transition({ id: blocked.id, to: 'queued', expectedRevision: blocked.revision }, 'human:local')
    service.transition({
      id: blocked.id, to: 'in_progress', expectedRevision: revisionOf(service, blocked.id),
    }, 'human:local')
    service.transition({
      id: blocked.id,
      to: 'blocked',
      waitingReason: 'the vendor has not answered',
      expectedRevision: revisionOf(service, blocked.id),
    }, 'human:local')
    const stopped = service.getWorkItem(blocked.id)
    assert.equal(stopped.waiting.kind, 'blocked')
    assert.equal(stopped.waiting.code, 'blocked')
    assert.equal(stopped.nextStep.key, 'input')
  })
})

test('the feed and overview carry the same waiting model as the room', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Review me' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const feed = service.notifications()
    const entry = feed.entries.find((row) => row.workItemId === item.id)
    assert.ok(entry, 'a review is a notification')
    assert.equal(entry.waiting.code, 'review_criteria')
    assert.equal(entry.waiting.params.count, 1)

    const overview = service.overview()
    const attention = overview.needsAttention.find((row) => row.id === item.id)
    assert.ok(attention)
    assert.equal(attention.waiting.code, 'review_criteria')
    assert.equal(attention.nextStep.key, 'review')
  })
})

test('a review older than 48 hours is marked overdue', () => {
  withWorkbench(({ service, db, drain }) => {
    const item = readyItem(service, { title: 'Old review' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const since = new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString()
    db.prepare('UPDATE work_item SET waiting_since = ? WHERE id = ?').run(since, item.id)

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.waiting.since, since)
    assert.ok(detail.waiting.ageMs >= 48 * 60 * 60 * 1000)
    assert.equal(detail.waiting.overdue, true)
  })
})

test('a waiting clock does not reset when the brief is edited', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Waiting clock' })
    askForInput(service, item, 'tell me the target directory')
    const first = service.getWorkItem(item.id).waiting.since
    assert.ok(first)

    const edited = service.updateWorkItem({
      id: item.id,
      expectedRevision: revisionOf(service, item.id),
      patch: { title: 'Waiting clock (edited)' },
    }, 'human:local')
    assert.equal(edited.status, 'awaiting_input')
    const second = service.getWorkItem(item.id).waiting.since
    assert.equal(second, first, 'an edit is not a new wait')
  })
})

test('a task moved back for rework says no run has started, not that the team is working', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Back for rework' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    // The state machine's rework edge: awaiting_review → in_progress starts
    // nothing by itself, so the room must not claim a run is underway.
    service.transition({
      id: item.id, to: 'in_progress', expectedRevision: revisionOf(service, item.id),
    }, 'human:local')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.waiting.code, 'run_not_started')
    assert.equal(detail.waiting.summaryKey, 'waitingSummaryIdle')
    assert.equal(detail.nextStep.key, 'idle')
    assert.equal(detail.nextStep.actions[0].kind, 'start-run')
    assert.equal(detail.nextStep.actions[0].testId, 'next-step-start-run')

    const row = service.listWorkItems().find((entry) => entry.id === item.id)
    assert.equal(row.waiting.code, 'run_not_started', 'the list carries the same answer')
    assert.equal(row.nextStep.key, 'idle')
  })
})

test('a row says whether the task could be completed now, and what is missing', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Two halves of done' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()

    const row = () => service.listWorkItems().find((entry) => entry.id === item.id)
    const detail = () => service.getWorkItem(item.id)
    // The rubric is unjudged: the gate would refuse, and the row says why.
    const unjudged = { ok: false, reason: 'unverified_criteria', unmet: 1 }
    assert.deepEqual(row().completion, unjudged)
    assert.deepEqual(detail().completion, unjudged)
    assert.throws(
      () => service.transition({
        id: item.id, to: 'completed', expectedRevision: revisionOf(service, item.id),
      }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'unverified_criteria',
    )

    const criterion = detail().workItem.acceptanceCriteria[0]
    service.verifyCriterion({
      id: item.id,
      criterionId: criterion.id,
      status: 'passed',
      expectedRevision: revisionOf(service, item.id),
    }, 'human:local')
    // Rubric done, delivery not accepted: the other half.
    const unaccepted = { ok: false, reason: 'deliverable_not_accepted', unmet: 0 }
    assert.deepEqual(row().completion, unaccepted)
    assert.deepEqual(detail().completion, unaccepted)

    const primary = detail().artifacts.find((artifact) => artifact.role === 'primary')
    service.acceptDeliverable({ id: primary.id, complete: false }, 'human:local')
    // Both halves hold: the gate would let it through. The task stays open
    // until someone closes it; the row only says it could be closed.
    assert.equal(detail().workItem.status, 'awaiting_review')
    assert.deepEqual(row().completion, { ok: true, reason: null, unmet: 0 })
    assert.deepEqual(detail().completion, { ok: true, reason: null, unmet: 0 })
  })
})

test('a task with no criteria says it cannot be completed at all', () => {
  withWorkbench(({ service }) => {
    const item = service.createWorkItem({
      title: 'Unverifiable task',
      objective: 'Nothing measurable.',
      status: 'ready',
    })
    const completion = { ok: false, reason: 'no_acceptance_criteria', unmet: 0 }
    assert.deepEqual(service.listWorkItems().find((entry) => entry.id === item.id).completion, completion)
    assert.deepEqual(service.getWorkItem(item.id).completion, completion)
  })
})
