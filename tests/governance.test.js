import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { policyVersion } from '../src/application/policy.js'

function pausedDocument(service, drain, overrides = {}) {
  const item = readyItem(service, {
    title: 'Write the launch note',
    type: 'document',
    acceptanceCriteria: ['note is published'],
    ...overrides,
  })
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  drain()
  const detail = service.getWorkItem(item.id)
  assert.equal(detail.approvals.length, 1, 'the document workflow must request publish approval')
  return { item: detail.workItem, run: detail.runs[0], approval: detail.approvals[0], detail }
}

test('an approval can only be requested for a protected action', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    for (const type of ['delete', 'send', 'unknown', '']) {
      assert.throws(
        () => service.requestApproval({ workItemId: item.id, action: { type }, summary: 'x' }),
        (error) => error.code === 'VALIDATION' && /publish, announce/.test(error.message),
        type,
      )
    }
    assert.throws(
      () => service.requestApproval({ workItemId: item.id, action: null }),
      (error) => error.code === 'VALIDATION',
    )
    assert.equal(service.requestApproval({ workItemId: item.id, action: { type: 'announce' } }).actionType, 'announce')
  })
})

test('a stage may only pause for a protected action its workflow declares', () => {
  const local = createLocalRuntime({ stepMs: 0 })
  const rogue = {
    ...local,
    startAssignment(input) {
      // Ask for something the stage never declared, then run the stage.
      input.emit({
        type: 'assignment.approval_requested',
        payload: { action: { type: 'delete' }, summary: 'remove the old note' },
      })
      return local.startAssignment(input)
    },
  }
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service)
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.approvals.length, 0, 'no approval was created')
    assert.equal(detail.workItem.status, 'awaiting_review', 'the run was not paused')
    const stream = service.listActivity({ runId: detail.runs[0].id }).entries
    const error = stream.filter((entry) => entry.kind === 'error').at(-1)
    assert.ok(error, 'the refusal is in the activity stream')
    assert.match(error.payload.message, /does not declare the protected action delete/)
  }, { runtime: rogue })
})

test('only a human actor may decide an approval', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const { item, approval } = pausedDocument(service, drain)
    // Deciding is asynchronous, so a refusal is a rejection.
    await assert.rejects(
      service.decideApproval({ id: approval.id, decision: 'approved' }, 'agent:model'),
      (error) => error.code === 'FORBIDDEN' && /human actor/.test(error.message),
    )
    await assert.rejects(
      service.decideApproval({ id: approval.id, decision: 'approved' }, 'system:runs'),
      (error) => error.code === 'FORBIDDEN',
    )
    const after = service.getWorkItem(item.id)
    assert.equal(after.approvals[0].status, 'pending')
    assert.equal(after.workItem.status, 'awaiting_input')
  })
})

test('an approval decision is final and single-use', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const { approval } = pausedDocument(service, drain)
    const decided = await service.decideApproval({ id: approval.id, decision: 'rejected', note: 'not now' }, 'human:tester')
    assert.equal(decided.approval.status, 'rejected')
    assert.equal(decided.approval.decidedBy, 'human:tester')
    assert.equal(decided.approval.decisionNote, 'not now')
    await assert.rejects(
      service.decideApproval({ id: approval.id, decision: 'approved' }, 'human:tester'),
      (error) => error.code === 'CONFLICT' && /already decided/.test(error.message),
    )
    assert.equal(service.listApprovals('pending').length, 0)
    assert.equal(service.listApprovals('rejected').length, 1)
  })
})

test('a read never expires an approval; the dispatch tick does', () => {
  withWorkbench(({ service, drain }) => {
    const { item } = pausedDocument(service, drain)
    const ttl = service.requestApproval({
      workItemId: item.id,
      action: { type: 'publish', params: { workItemId: item.id } },
      summary: 'second publish',
      ttlMinutes: -1,
    }, 'human:tester')
    assert.equal(service.listApprovals('pending').some((entry) => entry.id === ttl.id), true)

    // Every read the UI makes, and none of them writes.
    service.overview()
    service.notifications()
    service.getWorkItem(item.id)
    service.listApprovals('pending')
    assert.equal(service.listApprovals('pending').some((entry) => entry.id === ttl.id), true,
      'a request past its deadline is still pending until a tick has run')

    const [tick] = drain()
    assert.equal(tick.expired, 1)
    assert.equal(service.listApprovals('pending').some((entry) => entry.id === ttl.id), false)
    assert.equal(service.listApprovals('expired').some((entry) => entry.id === ttl.id), true)
  })
})

test('an expired approval is refused and its status committed', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const { item, approval } = pausedDocument(service, drain)
    const ttl = service.requestApproval({
      workItemId: item.id,
      action: { type: 'publish', params: { workItemId: item.id } },
      summary: 'second publish',
      ttlMinutes: -1,
    }, 'human:tester')
    assert.ok(Date.parse(ttl.expiresAt) < Date.now())

    await assert.rejects(
      service.decideApproval({ id: ttl.id, decision: 'approved' }, 'human:tester'),
      (error) => error.code === 'CONFLICT' && /expired/.test(error.message),
    )
    const expired = service.listApprovals('expired').find((entry) => entry.id === ttl.id)
    assert.ok(expired, 'the expiry is persisted, not rolled back')
    assert.equal(service.listApprovals('pending').some((entry) => entry.id === approval.id), true)
  })
})

test('the approval is bound to the exact action it approved', async () => {
  await withWorkbench(async ({ service, drain, db }) => {
    const { approval } = pausedDocument(service, drain)
    // Tampering with the stored payload after the human saw the summary must
    // invalidate the approval rather than widen it.
    db.prepare('UPDATE approval_request SET payload_json = ? WHERE id = ?')
      .run(JSON.stringify({ workItemId: 'someone-else' }), approval.id)

    await assert.rejects(
      service.decideApproval({ id: approval.id, decision: 'approved' }, 'human:tester'),
      (error) => error.code === 'CONFLICT' && error.details.actionChanged === true,
    )
  })
})

test('executing an approved action needs a live grant that covers it', async () => {
  await withWorkbench(async ({ service }) => {
    const item = readyItem(service, { title: 'Write the launch note', type: 'document' })
    const approval = service.requestApproval({
      workItemId: item.id,
      action: { type: 'publish', params: { workItemId: item.id } },
      summary: 'publish without a run',
    }, 'human:tester')
    await service.decideApproval({ id: approval.id, decision: 'approved' }, 'human:tester')

    await assert.rejects(
      service.executeApprovedAction({ id: approval.id }, 'human:tester'),
      (error) => error.code === 'FORBIDDEN' && /execution grant/.test(error.message),
    )
    // Still unconsumed: a refusal must not burn the approval.
    assert.equal(service.listApprovals('approved')[0].consumedAt, null)
  })
})

test('approving and executing the protected action resumes the run to review', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const { item, run, approval } = pausedDocument(service, drain)

    await assert.rejects(
      service.executeApprovedAction({ id: approval.id }, 'human:tester'),
      (error) => error.code === 'CONFLICT' && /not in an approved state/.test(error.message),
    )

    const decided = await service.decideApproval(
      { id: approval.id, decision: 'approved', execute: true, note: 'copy reviewed' },
      'human:tester',
    )
    assert.equal(decided.approval.status, 'approved')
    assert.ok(decided.approval.consumedAt, 'execution consumes the approval')
    assert.equal(decided.artifact.uri, `workbench://approval/${approval.id}/publish`)
    assert.equal(decided.resumed, true)

    const after = service.getWorkItem(item.id)
    assert.equal(after.workItem.status, 'awaiting_review')
    const finished = after.runs.find((entry) => entry.id === run.id)
    assert.equal(finished.status, 'completed')
    assert.equal(after.artifacts.some((artifact) => artifact.id === decided.artifact.id), true)
    assert.equal(after.grants.every((grant) => grant.revokedAt !== null), true)

    // Replaying the execution is refused, never applied twice.
    await assert.rejects(
      service.executeApprovedAction({ id: approval.id }, 'human:tester'),
      (error) => error.code === 'CONFLICT',
    )
  })
})

test('rejecting an approval fails the paused stage and blocks the run', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const { item, run, approval } = pausedDocument(service, drain)

    const decided = await service.decideApproval(
      { id: approval.id, decision: 'rejected', note: 'not this week' },
      'human:tester',
    )
    assert.equal(decided.approval.status, 'rejected')
    assert.equal(decided.resumed, false)
    assert.equal(decided.failure.failed, true)

    const after = service.getWorkItem(item.id)
    const blocked = after.runs.find((entry) => entry.id === run.id)
    assert.equal(blocked.status, 'blocked', 'the run does not wait for a decision that can never come')
    assert.match(blocked.waitingReason, /publish failed: approval .* was rejected \(not this week\); publish was not executed/)
    assert.equal(after.workItem.status, 'blocked')
    const publish = service.getRun(run.id).assignments.find((assignment) => assignment.stageId === 'publish')
    assert.equal(publish.status, 'failed')
    assert.equal(after.grants.every((grant) => grant.revokedAt !== null), true)

    // A retry is a fresh attempt of the same stage, and it asks again.
    const retried = service.retryRun({ runId: run.id }, 'human:tester')
    assert.equal(retried.run.status, 'running')
    drain()
    const again = service.getWorkItem(item.id)
    assert.equal(again.approvals.filter((entry) => entry.status === 'pending').length, 1)
    assert.equal(again.runs.find((entry) => entry.id === run.id).status, 'waiting_approval')
  })
})

test('grants carry the stage risk and die with the assignment', () => {
  withWorkbench(({ service, drain }) => {
    const { detail } = pausedDocument(service, drain)
    const byStage = new Map(detail.grants.map((grant) => [grant.assignmentId, grant]))
    const publishGrant = [...byStage.values()].find((grant) => grant.capabilities.includes('publish'))
    assert.equal(publishGrant.riskLevel, 'high')
    assert.deepEqual(publishGrant.capabilities, ['publish'])
    assert.match(publishGrant.policyVersion, /^p_[0-9a-f]{12}$/)
    assert.equal(publishGrant.policyVersion, policyVersion(publishGrant.policy))
    assert.equal(publishGrant.policy.network, 'web-full')
    assert.equal(publishGrant.policy.defaultAutonomy, 'assisted')
    assert.equal(publishGrant.policy.tools, null)
    assert.ok(byStage.size >= 4)
    const outlineGrant = [...byStage.values()].find((grant) => grant.capabilities.includes('read'))
    assert.equal(outlineGrant.riskLevel, 'low')
  })
})

test('evidence from an agent never becomes a verdict', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    const agentRun = service.recordVerification({
      workItemId: item.id,
      criterionId: 'ac_1',
      status: 'passed',
      summary: 'I ran it and it worked',
      evidence: ['stdout: ok'],
    }, 'agent:model')
    assert.equal(agentRun.verification.status, 'inconclusive')
    assert.equal(agentRun.downgraded, true)

    const humanRun = service.recordVerification({
      workItemId: item.id,
      criterionId: 'ac_1',
      status: 'passed',
      summary: 'confirmed in the app',
      evidence: ['screenshot'],
    }, 'human:tester')
    assert.equal(humanRun.verification.status, 'passed')
    assert.equal(humanRun.downgraded, false)

    const record = service.listVerifications(item.id)
    assert.deepEqual(record.map((entry) => entry.status).sort(), ['inconclusive', 'passed'])
    assert.equal(record.every((entry) => entry.criterionId === 'ac_1'), true)
  })
})

test('canceling a work item expires its pending approvals', () => {
  withWorkbench(({ service, drain }) => {
    const { item, approval } = pausedDocument(service, drain)
    service.transition({ id: item.id, to: 'canceled', expectedRevision: item.revision })

    const after = service.getWorkItem(item.id)
    assert.equal(after.approvals.find((entry) => entry.id === approval.id).status, 'expired')
    assert.equal(service.listApprovals('pending').some((entry) => entry.id === approval.id), false)

    const expiredEvent = after.events.find((event) => event.type === 'approval.expired'
      && event.payload?.approvalId === approval.id)
    assert.ok(expiredEvent, 'the expiry is recorded as an event')
    assert.equal(expiredEvent.actor, 'system:governance')
  })
})

test('listApprovals hides pending approvals whose work item is archived', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Archived publish' })
    const canceled = service.transition({ id: item.id, to: 'canceled', expectedRevision: item.revision })
    service.transition({ id: item.id, to: 'archived', expectedRevision: canceled.revision })

    const approval = service.requestApproval({
      workItemId: item.id,
      action: { type: 'publish', params: { workItemId: item.id } },
      summary: 'publish after archive',
    }, 'human:tester')

    assert.equal(service.listApprovals('pending').some((entry) => entry.id === approval.id), false)
    // The item's own history still shows what was requested.
    assert.equal(service.getWorkItem(item.id).approvals.some((entry) => entry.id === approval.id), true)
  })
})

