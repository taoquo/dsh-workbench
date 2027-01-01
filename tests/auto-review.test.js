import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { registryOf } from './helpers.js'

/** A worker that runs stages exactly like the simulator but can judge a report. */
function reviewerRuntime(verdicts, { summary = '审核结论' } = {}) {
  const local = createLocalRuntime({ stepMs: 0 })
  return {
    name: 'reviewer',
    available: true,
    reason: null,
    startAssignment(args) {
      return local.startAssignment(args)
    },
    cancel(assignmentId) {
      return local.cancel(assignmentId)
    },
    pending() {
      return local.pending()
    },
    async reviewReport({ criteria }) {
      return {
        summary,
        verdicts: typeof verdicts === 'function' ? verdicts(criteria) : verdicts,
        runtime: 'reviewer',
        model: 'reviewer-model',
      }
    },
  }
}

function runToReview(service, drain, overrides = {}) {
  const item = readyItem(service, overrides)
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  drain()
  assert.equal(service.getWorkItem(item.id).workItem.status, 'awaiting_review')
  return service.getWorkItem(item.id).workItem
}

test('the simulator reviews honestly: inconclusive verdicts, nothing applied', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)

    const result = await service.autoReview({ id: item.id })
    assert.equal(result.applied, false)
    assert.deepEqual(result.verdicts.map((verdict) => verdict.status), ['inconclusive'])
    assert.equal(result.item.acceptanceCriteria[0].status, 'pending', 'a recommendation is not a verdict')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    const reviewed = service.listEvents(item.id, 100).find((event) => event.type === 'work_item.auto_reviewed')
    assert.ok(reviewed, 'the recommendation is kept as evidence')
    assert.equal(reviewed.payload.applied, false)
    const verification = detail.verifications.find((entry) => entry.verifier === 'system:auto-review')
    assert.ok(verification, 'the review is recorded as a verification run')
    assert.equal(verification.status, 'inconclusive')

    assert.throws(
      () => service.applyAutoReview({ id: item.id, expectedRevision: result.item.revision }, 'human:tester'),
      /reached no decision to apply/,
      'an inconclusive recommendation settles nothing',
    )
  })
})

test('an assisted task keeps the recommendation until the human applies it', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain, {
      acceptanceCriteria: ['thing is done', 'thing is documented'],
    })

    const result = await service.autoReview({ id: item.id })
    assert.equal(result.applied, false)
    assert.deepEqual(result.verdicts.map((verdict) => [verdict.criterionId, verdict.status]), [
      ['ac_1', 'passed'],
      ['ac_2', 'failed'],
    ])
    assert.deepEqual(result.item.acceptanceCriteria.map((criterion) => criterion.status), ['pending', 'pending'])

    const applied = await service.applyAutoReview(
      { id: item.id, expectedRevision: result.item.revision },
      'human:tester',
    )
    assert.deepEqual(applied.acceptanceCriteria.map((criterion) => criterion.status), ['passed', 'failed'])
    assert.equal(applied.acceptanceCriteria[0].verifiedBy, 'human:tester')
    assert.equal(applied.status, 'awaiting_review', 'one failed criterion still blocks completion')

    const verified = service.listEvents(item.id, 100).find((event) => event.type === 'work_item.criteria_auto_verified')
    assert.equal(verified.payload.reason, 'auto review applied')
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文第 2 节完成了该步骤' },
    { criterionId: criteria[1].id, status: 'failed', reason: '正文没有文档章节' },
  ]), createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('an explicit apply turns a passing recommendation into verdicts', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)

    const result = await service.autoReview({ id: item.id, apply: true }, 'human:tester')
    assert.equal(result.applied, true)
    assert.equal(result.completed, true)
    assert.equal(result.item.status, 'completed')
    assert.equal(result.item.acceptanceCriteria[0].status, 'passed')
    assert.equal(result.item.acceptanceCriteria[0].verifiedBy, 'human:tester')
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '交付物第 1 段给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('an applied auto review is a round like any other, made by the person who applied it', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)

    const result = await service.autoReview({ id: item.id }, 'system:auto-review')
    assert.equal(service.getWorkItem(item.id).reviewRounds.length, 0, 'a recommendation is not a decision')

    await service.applyAutoReview({ id: item.id, expectedRevision: result.item.revision }, 'human:tester')
    const rounds = service.getWorkItem(item.id).reviewRounds
    assert.deepEqual(rounds.map((round) => [round.round, round.decision, round.reviewer]), [
      [1, 'accepted', 'human:tester'],
    ])
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '交付物第 1 段给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('an assisted run is reviewed on its own but nothing is applied', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)
    let event
    for (let attempt = 0; attempt < 200; attempt += 1) {
      event = service.listEvents(item.id, 100).find((entry) => entry.type === 'work_item.auto_reviewed')
      if (event !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(event, 'the run was reviewed without a click')
    assert.equal(event.payload.applied, false)
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.equal(detail.workItem.acceptanceCriteria[0].status, 'pending')
    assert.equal(
      service.listEvents(item.id, 100).some((entry) => entry.type === 'work_item.criteria_auto_verified'),
      false,
      'a recommendation never writes a verdict on an assisted task',
    )
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文第 1 段给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })) } })
})

test('a bounded_auto run is reviewed without a click, and the review stays evidence until a person applies it', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain, { autonomy: 'bounded_auto' })
    // The trigger is deferred to the tick after the run event commits.
    let event
    for (let attempt = 0; attempt < 200; attempt += 1) {
      event = service.listEvents(item.id, 100).find((entry) => entry.type === 'work_item.auto_reviewed')
      if (event !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(event, 'the run was reviewed without a click')
    assert.equal(event.payload.applied, false)
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review', 'no autonomy level lets a review close a task')
    assert.equal(detail.workItem.acceptanceCriteria[0].status, 'pending')
    const verification = detail.verifications.find((entry) => entry.verifier === 'system:auto-review')
    assert.equal(verification.status, 'inconclusive', 'the reviewer records evidence, not a verdict')
    assert.match(verification.summary, /recommends passed/)

    const applied = await service.applyAutoReview(
      { id: item.id, expectedRevision: detail.workItem.revision },
      'human:tester',
    )
    assert.equal(applied.status, 'completed')
    assert.equal(applied.acceptanceCriteria[0].verifiedBy, 'human:tester')
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })) } })
})

test('applying a review takes a person: no actor, or a system actor, is refused', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)
    const human = (error) => {
      assert.equal(error.code, 'FORBIDDEN')
      return true
    }
    await assert.rejects(() => service.autoReview({ id: item.id, apply: true }), human)
    await assert.rejects(() => service.autoReview({ id: item.id, apply: true }, 'system:auto-review'), human)
    await assert.rejects(() => service.autoReview({ id: item.id, apply: true }, 'agent:reviewer'), human)
    assert.throws(() => service.applyAutoReview({ id: item.id }), human)
    assert.throws(() => service.applyAutoReview({ id: item.id }, 'system:auto-review'), human)
    assert.equal(service.getWorkItem(item.id).workItem.acceptanceCriteria[0].status, 'pending')
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('auto review refuses a task that has no completed run', async () => {
  await withWorkbench(async ({ service }) => {
    const item = readyItem(service)
    await assert.rejects(
      () => service.autoReview({ id: item.id }),
      /auto review runs on a task under review/,
    )
  })
})

test('the reviewer gets the clock and the task dates as its fact base', async () => {
  const { reviewPrompt, zonedStamp } = await import('../src/runtime/dsh.js')
  const prompt = reviewPrompt({
    workItem: {
      title: 'Weekly report',
      objective: '本周的数据汇总',
      createdAt: '2026-11-20T02:00:00.000Z',
      dueAt: '2026-11-26T10:00:00.000Z',
    },
    criteria: [{ id: 'ac_1', description: '包含本周的数据', required: true }],
    report: { content: '数据……' },
    now: new Date('2026-11-25T06:30:00.000Z'),
  })
  assert.match(prompt, /事实基准：/)
  assert.match(prompt, /当前时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC[+-]\d{2}:\d{2}/)
  assert.match(prompt, /任务创建：/)
  assert.match(prompt, /任务截止：/)
  assert.match(prompt, /ac_1/)
  assert.match(prompt, /可以拿正文里的日期、数字与事实基准比较/)
  assert.doesNotMatch(prompt, /只根据给出的交付物正文判断/, 'a date criterion needs the date it is compared with')

  const noDue = reviewPrompt({
    workItem: { title: 'No deadline', objective: 'x' },
    criteria: [{ id: 'ac_1', description: 'y' }],
    report: { content: 'z' },
  })
  assert.doesNotMatch(noDue, /任务截止：/, 'absent dates are left out rather than faked')

  assert.match(zonedStamp(new Date('2026-11-25T06:30:00.000Z')), / UTC[+-]\d{2}:\d{2}$/)
  assert.equal(zonedStamp('not a date'), null)
})

test('a review is not applied once the task left review', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)
    const result = await service.autoReview({ id: item.id })
    assert.equal(result.applied, false)

    // The person closes the task by hand while the recommendation is on screen.
    service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'read it', expectedRevision: result.item.revision,
    }, 'human:tester')
    const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
    const accepted = service.acceptDeliverable({ id: primary.id }, 'human:tester')
    assert.equal(accepted.completed, true)

    const leftReview = (error) => {
      assert.equal(error.code, 'CONFLICT')
      assert.equal(error.details.reason, 'task_not_in_review')
      return true
    }
    const revision = service.getWorkItem(item.id).workItem.revision
    assert.throws(
      () => service.applyAutoReview({ id: item.id, expectedRevision: revision }, 'human:tester'),
      (error) => leftReview(error) && error.details.status === 'completed',
    )
    // A closed task is not under review at all, so the reviewer is never asked.
    await assert.rejects(
      () => service.autoReview({ id: item.id, apply: true }, 'human:tester'),
      /auto review runs on a task under review/,
    )

    const after = service.getWorkItem(item.id).workItem
    assert.equal(after.revision, revision, 'a refusal writes nothing')
    assert.equal(after.status, 'completed')
    assert.equal(after.acceptanceCriteria[0].status, 'passed')
    assert.equal(after.acceptanceCriteria[0].note, 'read it', 'the recommendation did not overwrite the human note')
    assert.equal(
      service.listEvents(item.id, 100).some((entry) => entry.type === 'work_item.criteria_auto_verified'),
      false,
    )
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文第 1 段给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('an applied review on a task that is not in review is refused before the reviewer is asked', async () => {
  const base = reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文第 1 段给出了结论' },
  ])
  let asked = 0
  const runtime = { ...base, reviewReport(args) { asked += 1; return base.reviewReport(args) } }
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)
    const moved = service.transition({ id: item.id, to: 'in_progress', expectedRevision: item.revision })
    assert.equal(moved.status, 'in_progress')

    await assert.rejects(
      () => service.autoReview({ id: item.id, apply: true }, 'human:tester'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'task_not_in_review'
        && error.details.status === 'in_progress',
    )
    assert.equal(asked, 0, 'a verdict that cannot land is not worth a model call')
    assert.deepEqual(service.getWorkItem(item.id).workItem.acceptanceCriteria.map((criterion) => criterion.status), ['pending'])
  }, { service: { registry: registryOf(runtime, createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('a review that finishes after the task closed is kept as evidence, not applied', async () => {
  let service = null
  const base = reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'failed', reason: '正文没有验收记录' },
  ])
  const runtime = {
    ...base,
    async reviewReport(args) {
      // The person closes the task while the reviewer is still reading.
      const id = args.workItem.id
      const current = service.getWorkItem(id)
      service.verifyCriterion({
        id, criterionId: 'ac_1', status: 'passed', note: 'read it', expectedRevision: current.workItem.revision,
      }, 'human:tester')
      const primary = current.artifacts.find((artifact) => artifact.role === 'primary')
      service.acceptDeliverable({ id: primary.id }, 'human:tester')
      return base.reviewReport(args)
    },
  }
  await withWorkbench(async (wb) => {
    service = wb.service
    const { drain } = wb
    const item = runToReview(service, drain)
    const result = await service.autoReview({ id: item.id, apply: true }, 'human:tester')
    assert.equal(result.applied, false)
    assert.deepEqual(result.notApplied, { reason: 'task_not_in_review', status: 'completed' })
    assert.equal(result.item.status, 'completed')
    assert.equal(result.item.acceptanceCriteria[0].status, 'passed')
    assert.equal(result.item.acceptanceCriteria[0].note, 'read it')

    const events = service.listEvents(item.id, 100)
    const reviewed = events.find((entry) => entry.type === 'work_item.auto_reviewed')
    assert.equal(reviewed.payload.applied, false, 'the recommendation is kept as evidence')
    assert.deepEqual(reviewed.payload.verdicts.map((verdict) => verdict.status), ['failed'])
    assert.equal(
      events.some((entry) => entry.type === 'work_item.criteria_auto_verified'),
      false,
      'a late recommendation never rewrites a closed task',
    )
  }, { service: { registry: registryOf(runtime, createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('a recommendation for an earlier run cannot accept what a newer run delivered', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = runToReview(service, drain)
    const firstRunId = service.listRunsForItem(item.id)[0].id
    const result = await service.autoReview({ id: item.id })
    assert.equal(result.applied, false)

    // The person sends the delivery back, and a second run delivers.
    service.requestChanges({
      id: item.id, expectedRevision: result.item.revision, note: 'not yet', rerun: true,
    }, 'human:tester')
    drain()
    const after = service.getWorkItem(item.id).workItem
    assert.equal(after.status, 'awaiting_review')
    assert.equal(service.listRunsForItem(item.id).length, 2)
    const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
    const secondRunId = primary.workflowRunId
    assert.notEqual(secondRunId, firstRunId, 'the delivery under review is the second run\'s')

    // The recommendation on record is still the first run's, and nobody
    // reviewed what the second run delivered.
    assert.throws(
      () => service.applyAutoReview({ id: item.id, expectedRevision: after.revision }, 'human:tester'),
      (error) => {
        assert.equal(error.code, 'CONFLICT')
        assert.equal(error.details.reason, 'stale_auto_review')
        assert.equal(error.details.reviewedRunId, firstRunId)
        assert.equal(error.details.currentRunId, secondRunId)
        return true
      },
    )
    const refused = service.getWorkItem(item.id)
    assert.equal(refused.workItem.status, 'awaiting_review')
    assert.equal(refused.workItem.acceptanceCriteria[0].status, 'pending')
    assert.equal(refused.artifacts.find((artifact) => artifact.id === primary.id).reviewStatus, 'pending')
    assert.equal(
      service.listEvents(item.id, 100).some((entry) => entry.type === 'work_item.criteria_auto_verified'),
      false,
    )

    // A review of the run that delivered is what can be applied.
    const fresh = await service.autoReview({ id: item.id })
    const applied = service.applyAutoReview({ id: item.id, expectedRevision: fresh.item.revision }, 'human:tester')
    assert.equal(applied.status, 'completed')
  }, { service: { registry: registryOf(reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文给出了结论' },
  ]), createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})

test('a review that finishes after a newer run delivered is kept as evidence, not applied', async () => {
  let service = null
  let drain = null
  const base = reviewerRuntime((criteria) => [
    { criterionId: criteria[0].id, status: 'passed', reason: '正文给出了结论' },
  ])
  const runtime = {
    ...base,
    async reviewReport(args) {
      // The person sends the delivery back and a second run delivers while the
      // reviewer is still reading the first one.
      const id = args.workItem.id
      const current = service.getWorkItem(id).workItem
      service.requestChanges({ id, expectedRevision: current.revision, note: 'not yet', rerun: true }, 'human:tester')
      drain()
      return base.reviewReport(args)
    },
  }
  await withWorkbench(async (wb) => {
    service = wb.service
    drain = wb.drain
    const item = runToReview(service, drain)
    const result = await service.autoReview({ id: item.id, apply: true }, 'human:tester')
    assert.equal(result.applied, false)
    assert.equal(result.notApplied.reason, 'stale_auto_review')
    assert.notEqual(result.notApplied.reviewedRunId, result.notApplied.currentRunId)

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.equal(detail.workItem.acceptanceCriteria[0].status, 'pending')
    const primary = detail.artifacts.find((artifact) => artifact.role === 'primary')
    assert.equal(primary.workflowRunId, result.notApplied.currentRunId)
    assert.equal(primary.reviewStatus, 'pending', 'the newer delivery was not accepted by the older review')
    const reviewed = service.listEvents(item.id, 100).find((entry) => entry.type === 'work_item.auto_reviewed')
    assert.equal(reviewed.payload.applied, false, 'the recommendation is kept as evidence')
    assert.equal(reviewed.payload.runId, result.notApplied.reviewedRunId)
  }, { service: { registry: registryOf(runtime, createLocalRuntime({ stepMs: 0 })), autoReviewOnFinish: false } })
})
