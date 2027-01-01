import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { withWorkbench, readyItem, inertRuntime } from './fixtures.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { createRuntimeRegistry } from '../src/runtime/port.js'
import { registryOf, tempDir } from './helpers.js'

/** A runtime that holds every stage it starts until the test emits for it. */
function holdingRuntime(name) {
  const emitters = new Map()
  return {
    emitters,
    runtime: {
      name,
      available: true,
      reason: null,
      startAssignment({ assignment, emit }) {
        emitters.set(assignment.id, emit)
        return { sessionId: `s-${assignment.id}` }
      },
      pending: () => [...emitters.keys()],
      cancel: (assignmentId) => emitters.delete(assignmentId),
    },
  }
}

/**
 * A runtime that answers every ordinary stage with a written answer, and
 * parks on a protected one the way the real adapters do. Stages finish on
 * the next tick, as a real turn does. `answer(stage, assignment)` is what a
 * stage writes.
 */
function answeringRuntime(name = 'answering', answer = (stage) => `${stage.id} 的答复${stage.gate === true ? '\n判定：通过' : ''}`) {
  return {
    name,
    available: true,
    reason: null,
    startAssignment({ assignment, stage, emit }) {
      const sessionId = `s-${assignment.id}`
      if (Array.isArray(stage.protectedActions) && stage.protectedActions.length > 0) {
        setImmediate(() => emit({
          type: 'assignment.approval_requested',
          assignmentId: assignment.id,
          payload: { action: { type: stage.protectedActions[0] }, summary: `${stage.title}: ${stage.protectedActions[0]}` },
        }))
        return { sessionId }
      }
      setImmediate(() => {
        const body = answer(stage, assignment)
        emit({
          type: 'assignment.artifact',
          assignmentId: assignment.id,
          payload: {
            artifact: {
              uri: `workbench://assignment/${assignment.id}/deliverable.md`,
              mime: 'text/markdown',
              body,
            },
          },
        })
        emit({
          type: 'assignment.completed',
          assignmentId: assignment.id,
          payload: {
            report: { stageId: stage.id, summary: `${stage.id} done`, content: body, runtime: name },
          },
        })
      })
      return { sessionId }
    },
    pending: () => [],
    cancel: () => false,
  }
}

const nextTick = () => new Promise((resolve) => setImmediate(resolve))

/** Drive the outbox and the stages until the run waits on a person. */
async function settleUntilApproval(service, drain, runId) {
  for (let round = 0; round < 50; round += 1) {
    drain()
    await nextTick()
    if (service.getRun(runId).run.status === 'waiting_approval') return
  }
  throw new Error(`run ${runId} never reached its approval: ${service.getRun(runId).run.status}`)
}

/** Drive the outbox and the stages until the run is in `status`. */
async function settleUntilRun(service, drain, runId, status) {
  for (let round = 0; round < 50; round += 1) {
    drain()
    await nextTick()
    if (service.getRun(runId).run.status === status) return
  }
  throw new Error(`run ${runId} never became ${status}: ${service.getRun(runId).run.status}`)
}

/** A research run whose first stage the runtime is holding. */
function heldResearch(service, drain, title) {
  const item = readyItem(service, { type: 'research', title })
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  const runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
  drain()
  return { item, runId, assignment: service.getRun(runId).assignments[0] }
}

/**
 * Research runs started by one process and picked up by a second one whose
 * packs no longer hold the workflow: the first leaves its stages running and
 * closes, and the test is handed the second process.
 */
function afterWorkflowWentAway(fn, { tasks = 1 } = {}) {
  const dir = tempDir('dsh-workbench-')
  const itemIds = []
  const runIds = []
  withWorkbench(({ service, drain }) => {
    for (let index = 0; index < tasks; index += 1) {
      const item = readyItem(service, { type: 'research', title: `Started before the workflow went away ${index + 1}` })
      service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
      runIds.push(service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id)
      itemIds.push(item.id)
    }
    drain()
    for (const runId of runIds) assert.equal(service.getRun(runId).assignments[0].status, 'running')
  }, { dir, name: 'gone', keepDir: true, runtime: holdingRuntime('first').runtime })

  const second = holdingRuntime('second')
  withWorkbench((ctx) => fn({ ...ctx, itemIds, runIds, holding: second }), {
    dir,
    name: 'gone',
    runtime: second.runtime,
    service: { workflowsDir: join(dir, 'no-workflows') },
  })
}

test('queued task runs every stage and stops at awaiting_review', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Fix login crash', type: 'engineering' })
    const queued = service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    assert.equal(queued.status, 'queued')

    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review', 'a run never completes a task')
    assert.equal(detail.workItem.activeWorkflowRunId, null)
    assert.ok(detail.workItem.latestReportId, 'the final report artifact is linked')

    const [run] = detail.runs
    assert.equal(run.status, 'completed')
    assert.equal(run.definitionId, 'bug-fix')
    assert.equal(run.routeReason, 'keyword-bugfix')
    assert.equal(run.source, 'router')

    const runDetail = service.getRun(run.id)
    assert.deepEqual(
      runDetail.stages.map((stage) => [stage.stageId, stage.status]),
      [['reproduce', 'completed'], ['diagnose', 'completed'], ['fix', 'completed'], ['verify', 'completed']],
    )
    assert.equal(runDetail.assignments.length, 4)
    assert.ok(runDetail.assignments.every((assignment) => assignment.attempt === 1))
    assert.equal(runDetail.artifacts.length, 4, 'one report artifact per stage')
    assert.ok(runDetail.artifacts.every((artifact) => /^[0-9a-f]{64}$/.test(artifact.hash)))

    // Evidence, not a verdict: the runtime recorded inconclusive per criterion.
    assert.equal(detail.verifications.length, 1)
    assert.equal(detail.verifications[0].status, 'inconclusive')
    assert.equal(detail.verifications[0].verifier, 'runtime:local')
    assert.equal(detail.workItem.acceptanceCriteria[0].status, 'pending')

    assert.ok(detail.grants.length >= 4)
    assert.ok(detail.grants.every((grant) => grant.revokedAt !== null), 'grants die with the stage')

    const outbox = service.listOutbox(50)
    assert.ok(outbox.every((message) => message.status !== 'pending'), 'nothing is left undelivered')
  })
})

test('completion still needs a human verdict on every required criterion', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the runbook',
      acceptanceCriteria: ['runbook exists', 'steps were executed'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const reviewed = service.getWorkItem(item.id).workItem
    assert.equal(reviewed.status, 'awaiting_review')
    assert.throws(
      () => service.transition({ id: item.id, to: 'completed', expectedRevision: reviewed.revision }),
      (error) => error.code === 'CONFLICT' && error.details.unmet.length === 2,
    )

    let current = service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'file committed',
      expectedRevision: reviewed.revision,
    }, 'human:tester')
    assert.equal(current.acceptanceCriteria[0].status, 'passed')
    assert.throws(
      () => service.transition({ id: item.id, to: 'completed', expectedRevision: current.revision }),
      (error) => error.details.unmet.length === 1,
    )

    current = service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'passed', note: 'ran the steps',
      expectedRevision: current.revision,
    }, 'human:tester')
    // Passing the rubric is not enough: the delivery itself is one decision.
    assert.throws(
      () => service.transition({ id: item.id, to: 'completed', expectedRevision: current.revision }),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'deliverable_not_accepted',
    )
    const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
    const accepted = service.acceptDeliverable({ id: primary.id, note: 'read it' }, 'human:tester')
    assert.equal(accepted.completed, true, 'accepting the delivery closes the gate')
    const done = service.getWorkItem(item.id).workItem
    assert.equal(done.status, 'completed')
    assert.ok(done.completedAt)

    const verifications = service.listVerifications(item.id)
    assert.equal(verifications.filter((entry) => entry.status === 'passed').length, 2)
  })
})

test('a verdict given before the run starts is reset, so review judges the output', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the runbook',
      acceptanceCriteria: ['runbook exists', 'steps were executed'],
    })
    // The user ticked "runbook exists" against an empty evidence tab.
    const passed = service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'planned it',
      expectedRevision: item.revision,
    }, 'human:tester')
    assert.equal(passed.acceptanceCriteria[0].status, 'passed')

    const queued = service.transition({ id: item.id, to: 'queued', expectedRevision: passed.revision })
    assert.equal(queued.status, 'queued')
    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    const [criterion] = detail.workItem.acceptanceCriteria
    assert.equal(criterion.status, 'pending', 'the pre-run verdict does not carry into review')
    assert.equal(criterion.note, null)
    assert.equal(criterion.verifiedAt, null)
    assert.equal(criterion.verifiedBy, null)

    const reset = detail.events.find((event) => event.type === 'work_item.criteria_reset')
    assert.ok(reset, 'the reset is recorded in the history')
    assert.deepEqual(reset.payload.criteria, [{ criterionId: 'ac_1', previous: 'passed' }])
  })
})

test('an agent may not certify a criterion, even through the same service', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    const updated = service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'trust me',
      expectedRevision: item.revision,
    }, 'agent:model')
    assert.equal(updated.acceptanceCriteria[0].status, 'inconclusive')
    assert.match(updated.acceptanceCriteria[0].note, /evidence only/)
    assert.equal(service.listVerifications(item.id)[0].status, 'inconclusive')
  })
})

test('startRun refuses anything but queued or in_progress, and refuses a second active run', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    assert.throws(
      () => service.startRun({ workItemId: item.id }, 'human:local'),
      (error) => error.code === 'CONFLICT' && /queued or in_progress/.test(error.message),
    )

    const queued = service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id }, 'human:local')
    assert.equal(started.run.status, 'running')
    assert.equal(started.run.definitionId, 'feature')
    assert.equal(started.run.routeReason, 'type:engineering')
    assert.equal(started.stage, 'plan')
    assert.equal(started.item.status, 'in_progress')
    assert.equal(started.item.activeWorkflowRunId, started.run.id)

    assert.throws(
      () => service.startRun({ workItemId: item.id }, 'human:local'),
      (error) => error.code === 'CONFLICT' && /already active/.test(error.message),
    )

    // An explicit workflow overrides the router and says so.
    const other = readyItem(service, { title: 'Inspect latency' })
    const otherQueued = service.transition({ id: other.id, to: 'queued', expectedRevision: other.revision })
    assert.equal(otherQueued.status, 'queued')
    const forced = service.startRun({ workItemId: other.id, workflowId: 'shipping' }, 'human:local')
    assert.equal(forced.run.definitionId, 'shipping')
    assert.equal(forced.run.routeReason, 'manual')
    assert.equal(forced.run.source, 'manual')

    assert.ok(queued)
  })
})

test('startRun attaches a run to a task a human already moved to in_progress', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Ship the release notes', type: 'document' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const working = service.transition({ id: item.id, to: 'in_progress', expectedRevision: item.revision + 1 })
    assert.equal(working.status, 'in_progress')
    assert.equal(working.activeWorkflowRunId, null)

    // `in_progress -> in_progress` is not a legal transition; the run must be
    // attached without one, and the task must stay in progress.
    const started = service.startRun({ workItemId: item.id }, 'human:local')
    assert.equal(started.item.status, 'in_progress')
    assert.equal(started.item.activeWorkflowRunId, started.run.id)
    assert.ok(started.item.revision > working.revision, 'attaching a run bumps the revision')
    assert.equal(started.run.status, 'running')

    const events = service.getWorkItem(item.id).events.map((event) => event.type)
    assert.ok(events.includes('run.started'))
    assert.equal(events.filter((type) => type === 'work_item.transitioned').length, 2, 'no same-status transition was written')
  })
})

test('a run follows the workflow chosen in the latest plan revision', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Prepare the launch note', type: 'document' })
    const revised = service.applyPlan({
      id: item.id,
      expectedRevision: item.revision,
      summary: 'Ship through the release workflow',
      workflowId: 'shipping',
    })
    assert.equal(revised.planRevision.revisionNo, 1)
    assert.equal(revised.planRevision.patch.workflowId, 'shipping')

    service.transition({ id: item.id, to: 'queued', expectedRevision: revised.workItem.revision })
    const started = service.startRun({ workItemId: item.id }, 'human:local')
    assert.equal(started.run.definitionId, 'shipping', 'the plan decides, not the router')
    assert.equal(started.run.routeReason, 'plan')
    assert.equal(started.run.source, 'plan')
    assert.equal(started.run.planRevisionId, revised.planRevision.id)
  })
})

test('canceling a run blocks the task and releases its grants', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Fix a bug slowly' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id }, 'human:local')
    const canceled = service.cancelRun({ runId: started.run.id }, 'human:local')

    assert.equal(canceled.run.status, 'canceled')
    assert.equal(canceled.canceledAssignments, 1)
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'blocked')
    assert.match(detail.workItem.waitingReason, /run canceled/)
    assert.equal(detail.workItem.activeWorkflowRunId, null)
    const live = detail.grants.filter((grant) => grant.revokedAt === null)
    assert.equal(live.length, 0)
  }, { service: { registry: registryOf(createLocalRuntime({ stepMs: 60_000 })) } })
})

test('pausing and canceling write the ledger first and call the host outside the transaction', () => {
  const seen = []
  let db = null
  let service = null
  let runId = null
  const runtime = {
    name: 'ledger-first',
    available: true,
    reason: null,
    startAssignment: ({ assignment }) => ({ sessionId: `s-${assignment.id}` }),
    pending: () => [],
    cancel(assignmentId) {
      seen.push({
        assignmentId,
        inTransaction: db.isTransaction,
        status: service.getRun(runId).assignments.find((assignment) => assignment.id === assignmentId).status,
      })
    },
  }
  withWorkbench((ctx) => {
    db = ctx.db
    service = ctx.service
    const item = readyItem(service, { type: 'research', title: 'Stop me' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    ctx.drain()

    const paused = service.pauseRun({ runId }, 'human:local')
    assert.equal(paused.run.status, 'paused')
    assert.equal(paused.canceledAssignments, 1)
    assert.deepEqual(seen.map((entry) => [entry.inTransaction, entry.status]), [[false, 'canceled']])

    // A cancel of a run that is still live stops its stage the same way. (The
    // paused run has nothing left to stop: its stage is already canceled.)
    const other = readyItem(service, { type: 'research', title: 'Stop me too' })
    service.transition({ id: other.id, to: 'queued', expectedRevision: other.revision })
    runId = service.startRun({ workItemId: other.id, workflowId: 'research' }, 'human:local').run.id
    ctx.drain()
    const canceled = service.cancelRun({ runId }, 'human:local')
    assert.equal(canceled.run.status, 'canceled')
    assert.equal(canceled.canceledAssignments, 1)
    assert.deepEqual(seen.map((entry) => [entry.inTransaction, entry.status]), [[false, 'canceled'], [false, 'canceled']])
  }, { runtime })
})

test('a host that refuses to stop a stage does not undo the cancel, and says so on the record', () => {
  const runtime = {
    name: 'stubborn',
    available: true,
    reason: null,
    startAssignment: ({ assignment }) => ({ sessionId: `s-${assignment.id}` }),
    pending: () => [],
    cancel: () => { throw new Error('host says no') },
  }
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { type: 'research', title: 'Stop me' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    drain()

    const paused = service.pauseRun({ runId }, 'human:local')
    assert.equal(paused.run.status, 'paused')
    assert.equal(paused.canceledAssignments, 1)
    const failed = service.listEvents(item.id, 100).filter((event) => event.type === 'run.host_cancel_failed')
    assert.equal(failed.length, 1)
    assert.match(failed[0].payload.error, /host says no/)
    const stream = service.listActivity({ runId }).entries
    assert.ok(stream.some((entry) => entry.kind === 'error' && /did not stop this stage/.test(entry.payload.message ?? entry.payload.text ?? '')))
  }, { runtime })
})

test('a canceled run takes no artifact, and a live one keeps the receipt, its commands and its stream in step', () => {
  const emitters = new Map()
  const runtime = {
    name: 'holding',
    available: true,
    reason: null,
    startAssignment({ assignment, emit }) {
      emitters.set(assignment.id, emit)
      return { sessionId: `s-${assignment.id}` }
    },
    pending: () => [...emitters.keys()],
    cancel: (assignmentId) => emitters.delete(assignmentId),
  }
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { type: 'research', title: 'Artifacts' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    drain()
    const [assignment] = service.getRun(runId).assignments
    const emit = emitters.get(assignment.id)

    const kept = emit({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://x/one', mime: 'text/plain', body: 'first' } },
    })
    assert.equal(kept.artifact.uri, 'workbench://x/one')

    // A command sent to the live stage travels with the next stage's brief;
    // its receipt, its consumption and its stream entry are one transaction.
    service.sendCommand({ workItemId: item.id, body: 'also list the risks', mode: 'queue' }, 'human:local')
    emit({
      type: 'assignment.completed',
      payload: { report: { stageId: assignment.stageId, stageTitle: assignment.stageId, content: 'done' } },
    })
    drain()
    const stream = service.listActivity({ runId }).entries
    assert.ok(stream.some((entry) => entry.kind === 'human' && entry.payload.body === 'also list the risks'))
    assert.equal(service.listCommands({ workItemId: item.id }).filter((command) => command.status === 'pending').length, 0)
    // One receipt per stage, and the second stage's says what it was handed.
    const next = service.getRun(runId).assignments.at(-1)
    const receipts = service.listEvents(item.id, 200).filter((event) => event.type === 'assignment.context')
    // (Events are listed newest first.)
    assert.deepEqual(receipts.map((event) => event.payload.assignmentId), [next.id, assignment.id])
    assert.deepEqual(receipts[1].payload.receipt.commands, [])
    assert.equal(receipts[0].payload.receipt.commands[0].chars, 'also list the risks'.length)

    // The stage is over, and then the run is canceled: nothing more is taken.
    const late = emit({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://x/late', mime: 'text/plain', body: 'late' } },
    })
    assert.equal(late.ignored, true)
    service.cancelRun({ runId }, 'human:local')
    const canceled = emit({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://x/canceled', mime: 'text/plain', body: 'canceled' } },
    })
    assert.equal(canceled.ignored, true)
    // The stage's own report is there; of what the stage emitted, only the
    // artifact that arrived while it was live.
    const uris = service.getRun(runId).artifacts.map((artifact) => artifact.uri)
    assert.ok(uris.some((uri) => uri.endsWith('/report.json')))
    assert.deepEqual(uris.filter((uri) => uri.startsWith('workbench://x/')), ['workbench://x/one'])
    const created = service.listEvents(item.id, 200)
      .filter((event) => event.type === 'artifact.created' && String(event.payload.uri).startsWith('workbench://x/'))
    assert.equal(created.length, 1)
  }, { runtime })
})

test('a workflow with a protected stage pauses for approval instead of publishing', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the launch note',
      type: 'document',
      acceptanceCriteria: ['note is published'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_input')
    assert.match(detail.workItem.waitingReason, /approval/)
    assert.equal(detail.runs[0].status, 'waiting_approval')
    assert.equal(detail.approvals.length, 1)
    assert.equal(detail.approvals[0].status, 'pending')
    assert.equal(detail.approvals[0].actionType, 'publish')
    assert.match(detail.approvals[0].summary, /Publish/)
    // The publish stage never ran: the run is holding, not failing.
    // The publish stage opened and immediately parked on the approval.
    const runDetail = service.getRun(detail.runs[0].id)
    assert.deepEqual(
      runDetail.stages.map((stage) => [stage.stageId, stage.status]),
      [['outline', 'completed'], ['draft', 'completed'], ['review', 'completed'], ['publish', 'running']],
    )
    const publishAssignment = runDetail.assignments.find((assignment) => assignment.stageId === 'publish')
    assert.equal(publishAssignment.status, 'waiting_approval')
    assert.equal(publishAssignment.checkpoint.pendingApprovalId, detail.approvals[0].id)
  })
})

test('a second protected stage pauses again under its own approval', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: '0.2.0 release rollout',
      acceptanceCriteria: ['released and announced'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    let detail = service.getWorkItem(item.id)
    assert.equal(detail.approvals[0].actionType, 'publish')
    assert.match(detail.workItem.waitingReason, /pending for publish/)

    await service.decideApproval(
      { id: detail.approvals[0].id, decision: 'approved', execute: true },
      'human:tester',
    )
    drain()

    detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_input')
    const pending = detail.approvals.filter((approval) => approval.status === 'pending')
    assert.equal(pending.length, 1)
    assert.equal(pending[0].actionType, 'announce')
    // The reason must name the approval that is actually pending now.
    assert.match(detail.workItem.waitingReason, new RegExp(`pending for announce`))
    assert.match(detail.workItem.waitingReason, new RegExp(pending[0].id))

    await service.decideApproval(
      { id: pending[0].id, decision: 'approved', execute: true },
      'human:tester',
    )
    detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.equal(detail.workItem.waitingReason, 'run finished; every criterion needs a human verdict')
  })
})

test('a run that ends with an approval gate is reviewed on its last answer, and releases what waits on it', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the launch note',
      type: 'document',
      acceptanceCriteria: ['note is published'],
    })
    // A task that waits for this one's delivery.
    const next = readyItem(service, { title: 'Announce the note' })
    const linked = service.addDependency({
      workItemId: next.id, dependsOnId: item.id, gate: 'artifact', expectedRevision: next.revision,
    }, 'human:local')
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    service.transition({ id: next.id, to: 'queued', expectedRevision: linked.workItem.revision })
    drain()
    const runId = service.listRunsForItem(item.id)[0].id
    await settleUntilApproval(service, drain, runId)

    // While the gate waits there is nothing to accept: the publish stage runs
    // no agent, so it writes no answer of its own.
    const parked = service.getWorkItem(item.id)
    assert.equal(parked.workItem.status, 'awaiting_input')
    assert.equal(parked.artifacts.some((artifact) => artifact.role === 'primary'), false)
    const released = (id) => service.listEvents(id, 100)
      .some((event) => event.type === 'work_item.dispatch_released')
    assert.equal(released(next.id), false)

    const decided = await service.decideApproval(
      { id: parked.approvals[0].id, decision: 'approved', execute: true },
      'human:local',
    )
    assert.equal(decided.resumed, true)

    const after = service.getWorkItem(item.id)
    assert.equal(after.workItem.status, 'awaiting_review')
    const assignments = service.getRun(runId).assignments
    const review = assignments.find((assignment) => assignment.stageId === 'review')
    const publish = assignments.find((assignment) => assignment.stageId === 'publish')
    // This deployment isolates nothing, so the run has no change set: the
    // review decides on the last answer its stages wrote.
    const primary = after.artifacts.find((artifact) => artifact.role === 'primary')
    assert.equal(primary.uri, `workbench://assignment/${review.id}/deliverable.md`)
    assert.equal(service.artifactContent({ id: primary.id }).content, 'review 的答复\n判定：通过')
    // The approval's receipt is still a receipt.
    const receipt = after.artifacts.find((artifact) => artifact.assignmentId === publish.id)
    assert.equal(receipt.uri, `workbench://assignment/${publish.id}/report.json`)
    assert.equal(receipt.role, 'receipt')
    assert.equal(publish.report.runtime, 'approval')
    assert.equal(publish.report.diff, null)
    // The run is over, and what waits on its delivery is told.
    assert.equal(released(next.id), true)
  }, { runtime: answeringRuntime() })
})

test('a gate stage that does not pass stops the run there, and a retry re-runs the gate', async () => {
  let reviews = 0
  const runtime = answeringRuntime('answering', (stage) => {
    if (stage.id !== 'review') return `${stage.id} 的答复`
    reviews += 1
    return reviews === 1
      ? '草稿可读，但没有任何来源。\n判定：不通过\n原因：草稿没有引用来源'
      : '来源已补上。\n判定：通过'
  })
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the launch note',
      type: 'document',
      acceptanceCriteria: ['note is published'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const runId = service.listRunsForItem(item.id)[0].id
    await settleUntilRun(service, drain, runId, 'blocked')

    const blocked = service.getRun(runId)
    assert.equal(blocked.run.waitingReason, 'stage review did not pass its gate: 草稿没有引用来源')
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'blocked')
    assert.equal(detail.workItem.waitingReason, blocked.run.waitingReason)
    // Nothing after the gate started: no publish stage, and no approval to give.
    assert.deepEqual(blocked.assignments.map((assignment) => assignment.stageId), ['outline', 'draft', 'review'])
    assert.deepEqual(blocked.stages.map((stage) => [stage.stageId, stage.status]), [
      ['outline', 'completed'], ['draft', 'completed'], ['review', 'blocked'],
    ])
    assert.equal(detail.approvals.length, 0)
    // The review's answer is the stage's record, verdict and all.
    const review = blocked.assignments.at(-1)
    assert.equal(review.status, 'completed')
    assert.match(review.report.content, /判定：不通过/)
    const stream = service.listActivity({ runId }).entries
    assert.ok(stream.some((entry) => entry.kind === 'system'
      && entry.payload.event === 'gate_failed'
      && entry.payload.reason === '草稿没有引用来源'))
    const event = service.listEvents(item.id, 100).find((entry) => entry.type === 'run.gate_blocked')
    assert.equal(event.payload.stageId, 'review')
    assert.equal(event.payload.reason, '草稿没有引用来源')

    // A retry re-runs the gate stage on the same work; the second review passes.
    const retried = service.retryRun({ runId }, 'human:local')
    assert.equal(retried.stage, 'review')
    assert.equal(retried.assignment.attempt, 2)
    assert.equal(service.getWorkItem(item.id).workItem.status, 'in_progress')
    await settleUntilApproval(service, drain, runId)
    const after = service.getRun(runId)
    assert.equal(after.assignments.filter((assignment) => assignment.stageId === 'review').length, 2)
    assert.equal(after.stages.find((stage) => stage.stageId === 'review').status, 'completed')
    const passed = service.listActivity({ runId }).entries
      .filter((entry) => entry.kind === 'system' && entry.payload.event === 'gate_passed')
    assert.equal(passed.length, 1)
  }, { runtime })
})

test('a gate stage that passes lets the run go on, and says so', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the launch note',
      type: 'document',
      acceptanceCriteria: ['note is published'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const runId = service.listRunsForItem(item.id)[0].id
    await settleUntilApproval(service, drain, runId)
    const stream = service.listActivity({ runId }).entries
    const said = stream.filter((entry) => entry.kind === 'system' && entry.payload.event === 'gate_passed')
    assert.equal(said.length, 1, 'gate_passed is recorded once')
    assert.equal(stream.some((entry) => entry.payload?.event === 'gate_failed'), false)
    assert.equal(service.getRun(runId).stages.find((stage) => stage.stageId === 'review').status, 'completed')
  }, { runtime: answeringRuntime('answering', (stage) => (stage.id === 'review' ? '结构完整，事实无误。\n判定：通过' : `${stage.id} 的答复`)) })
})

test('a gate stage that writes no verdict line stops the run at the gate, as a failed gate does', async () => {
  let answer = '整体可用，建议发布。'
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Write the launch note',
      type: 'document',
      acceptanceCriteria: ['note is published'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const runId = service.listRunsForItem(item.id)[0].id
    await settleUntilRun(service, drain, runId, 'blocked')

    // No verdict is no decision: the stages after the gate do not start.
    const blocked = service.getRun(runId)
    assert.equal(blocked.run.waitingReason, 'stage review did not pass its gate: the stage wrote no verdict line')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')
    assert.deepEqual(blocked.assignments.map((assignment) => assignment.stageId), ['outline', 'draft', 'review'])
    assert.equal(blocked.stages.find((stage) => stage.stageId === 'review').status, 'blocked')
    const stream = service.listActivity({ runId }).entries
    const missing = stream.filter((entry) => entry.kind === 'system' && entry.payload.event === 'gate_verdict_missing')
    assert.equal(missing.length, 1, 'what was missing is recorded once')
    assert.ok(stream.some((entry) => entry.kind === 'system'
      && entry.payload.event === 'gate_failed'
      && entry.payload.reason === 'the stage wrote no verdict line'))
    const event = service.listEvents(item.id, 100).find((entry) => entry.type === 'run.gate_blocked')
    assert.equal(event.payload.stageId, 'review')
    assert.equal(event.payload.reason, 'the stage wrote no verdict line')

    // The retry asks the gate stage again; this time it decides.
    answer = '整体可用，建议发布。\n判定：通过'
    const retried = service.retryRun({ runId }, 'human:local')
    assert.equal(retried.stage, 'review')
    assert.equal(retried.assignment.attempt, 2)
    await settleUntilApproval(service, drain, runId)
    assert.equal(service.getRun(runId).stages.find((stage) => stage.stageId === 'review').status, 'completed')
  }, { runtime: answeringRuntime('answering', (stage) => (stage.id === 'review' ? answer : `${stage.id} 的答复`)) })
})

test('boot recovery replaces an assignment the runtime no longer holds', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id }, 'human:local')

    const summary = service.recover({ staleMs: 0 })
    assert.equal(summary.recovered.length, 1)
    const [recovery] = summary.recovered
    assert.equal(recovery.previous, started.assignment.id)

    const detail = service.getWorkItem(item.id)
    const previous = detail.assignments.find((assignment) => assignment.id === recovery.previous)
    const replacement = detail.assignments.find((assignment) => assignment.id === recovery.replacement)
    assert.equal(previous.status, 'lost')
    assert.equal(previous.error, 'runtime no longer holds this assignment')
    assert.equal(replacement.attempt, 2)
    assert.equal(replacement.stageId, previous.stageId)
    assert.equal(replacement.status, 'starting')

    const recoveryEvents = detail.events.filter((event) => event.type === 'assignment.recovered')
    assert.equal(recoveryEvents.length, 1)
    assert.equal(recoveryEvents[0].payload.previousAssignmentId, previous.id)

    // The replacement is queued for dispatch, so the work is not stranded.
    const pending = service.listOutbox(50).filter((message) => message.status === 'pending')
    assert.ok(
      pending.some((message) => message.payload.assignmentId === replacement.id),
      'the replacement assignment has a pending dispatch message',
    )
  }, { service: { registry: registryOf(inertRuntime()) } })
})

test('recovery does not touch an assignment waiting on a human', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Publish the announcement', type: 'document' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const before = service.getWorkItem(item.id)
    assert.equal(before.workItem.status, 'awaiting_input')

    const summary = service.recover({ staleMs: 0 })
    assert.equal(summary.recovered.length, 0)
    const after = service.getWorkItem(item.id)
    assert.equal(after.assignments.filter((assignment) => assignment.status === 'lost').length, 0)
    assert.equal(after.approvals[0].status, 'pending')
  })
})

test('an unavailable configured runtime refuses the run instead of quietly using the simulator', () => {
  const warnings = []
  const asked = []
  const unavailable = {
    name: 'dsh',
    available: false,
    reason: 'host is missing agents',
    startAssignment() {
      asked.push('dsh')
      throw new Error('an unavailable adapter must not be asked to start a stage')
    },
    cancel: () => false,
    pending: () => [],
  }
  const simulator = createLocalRuntime({ stepMs: 0 })
  const local = {
    ...simulator,
    startAssignment(input) {
      asked.push('local')
      return simulator.startAssignment(input)
    },
  }

  // The registry warns once per runtime when it refuses; the fixture's helper
  // builds one with no listener, so this one is built by hand.
  const registry = createRuntimeRegistry({ preferred: 'dsh', warn: (message) => warnings.push(message) })
  registry.register(unavailable)
  registry.register(local)

  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { type: 'research', title: 'Nothing may start' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })

    assert.throws(
      () => service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local'),
      (error) => error.code === 'CONFLICT'
        && error.details?.reason === 'runtime_unavailable'
        && error.details.runtime === 'dsh'
        && /host is missing agents/.test(error.message),
    )
    assert.deepEqual(asked, [])

    const before = service.getWorkItem(item.id)
    assert.equal(before.workItem.status, 'queued')
    assert.equal(before.runs.length, 0, 'a refused start writes no run')

    // The dispatch that queueing enqueued is closed with the reason, not retried.
    drain()
    const [dispatch] = service.listOutbox(50).filter((message) => message.kind === 'assignment.dispatch')
    assert.equal(dispatch.status, 'skipped')
    assert.match(dispatch.lastError, /runtime "dsh" is unavailable: host is missing agents/)
    assert.equal(service.getWorkItem(item.id).runs.length, 0)

    // The one place that answers while the adapter cannot: what is configured,
    // and why it cannot run.
    const info = service.runtimeInfo()
    assert.equal(info.selected, 'dsh')
    assert.equal(info.available, false)
    assert.equal(info.reason, 'host is missing agents')

    // Boot recovery cannot ask the adapter what it holds, so it declares
    // nothing lost.
    assert.deepEqual(service.recover({ staleMs: 0 }), {
      recovered: [], scanned: 0, reason: 'runtime_unavailable', runtime: 'dsh', detail: 'host is missing agents',
    })

    // Nothing reached for the adapter, so there is nothing to warn about: the
    // refusal is the answer.
    assert.deepEqual(warnings, [])
  }, { service: { registry } })
})

test('a stage whose adapter went away fails with that reason, and the simulator is not asked', () => {
  const warnings = []
  const asked = []
  const host = { available: true, reason: null }
  const adapter = {
    name: 'dsh',
    get available() { return host.available },
    get reason() { return host.reason },
    startAssignment({ assignment }) {
      asked.push(`dsh:${assignment.id}`)
      return { sessionId: `s-${assignment.id}` }
    },
    cancel: () => false,
    pending: () => [],
  }
  const simulator = createLocalRuntime({ stepMs: 0 })
  const local = {
    ...simulator,
    startAssignment(input) {
      asked.push(`local:${input.assignment.id}`)
      return simulator.startAssignment(input)
    },
  }

  const registry = createRuntimeRegistry({ preferred: 'dsh', warn: (message) => warnings.push(message) })
  registry.register(adapter)
  registry.register(local)

  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { type: 'research', title: 'The host goes away' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')

    // The run exists; the host stops answering between the start and the stage.
    host.available = false
    host.reason = 'host is missing agents'
    drain()

    const run = service.getRun(started.run.id)
    assert.equal(run.run.status, 'blocked')
    assert.match(run.run.waitingReason, /runtime "dsh" is unavailable: host is missing agents/)
    assert.equal(run.assignments[0].status, 'failed')
    assert.deepEqual(asked, [], 'neither the gone adapter nor the simulator was asked to run the stage')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'blocked')
    assert.match(detail.workItem.waitingReason, /runtime "dsh" is unavailable/)
    assert.ok(service.listOutbox(50).every((message) => message.status !== 'pending'), 'the dispatch is closed, not retried')
    assert.ok(warnings.some((message) => /no run starts on another adapter/.test(message)))
  }, { service: { registry } })
})

test('resuming or retrying a run is refused while the configured runtime is unavailable', () => {
  const host = { available: true, reason: null, fail: false }
  const adapter = {
    name: 'dsh',
    get available() { return host.available },
    get reason() { return host.reason },
    startAssignment({ assignment }) {
      if (host.fail) throw new Error('the host refused the stage')
      return { sessionId: `s-${assignment.id}` }
    },
    cancel: () => false,
    pending: () => [],
  }
  const refused = (error) => error.code === 'CONFLICT' && error.details?.reason === 'runtime_unavailable'

  withWorkbench(({ service, drain }) => {
    const pausedItem = readyItem(service, { type: 'research', title: 'Pause me' })
    service.transition({ id: pausedItem.id, to: 'queued', expectedRevision: pausedItem.revision })
    const pausedRun = service.startRun({ workItemId: pausedItem.id, workflowId: 'research' }, 'human:local').run.id
    drain()
    assert.equal(service.pauseRun({ runId: pausedRun }, 'human:local').run.status, 'paused')

    const blockedItem = readyItem(service, { type: 'research', title: 'Block me' })
    service.transition({ id: blockedItem.id, to: 'queued', expectedRevision: blockedItem.revision })
    const blockedRun = service.startRun({ workItemId: blockedItem.id, workflowId: 'research' }, 'human:local').run.id
    host.fail = true
    drain()
    assert.equal(service.getRun(blockedRun).run.status, 'blocked')

    host.available = false
    host.reason = 'host is missing agents'
    assert.throws(() => service.resumeRun({ runId: pausedRun }, 'human:local'), refused)
    assert.equal(service.getRun(pausedRun).run.status, 'paused')
    assert.throws(() => service.retryRun({ runId: blockedRun }, 'human:local'), refused)
    const stillBlocked = service.getRun(blockedRun)
    assert.equal(stillBlocked.run.status, 'blocked')
    assert.equal(stillBlocked.assignments.length, 1, 'a refused retry creates no second attempt')

    // Once the adapter answers again, both go through.
    host.available = true
    host.reason = null
    host.fail = false
    assert.equal(service.resumeRun({ runId: pausedRun }, 'human:local').run.status, 'running')
    const retried = service.retryRun({ runId: blockedRun }, 'human:local')
    assert.equal(retried.run.status, 'running')
    assert.equal(retried.assignment.attempt, 2)
  }, { service: { registry: registryOf(adapter) } })
})

test('the wake timer expires overdue approvals and prunes old outbox rows without a command', (t) => {
  withWorkbench(({ service, db, warnings }) => {
    const item = readyItem(service, { title: 'Nobody presses the button' })
    const overdue = service.requestApproval({
      workItemId: item.id,
      action: { type: 'publish', params: { workItemId: item.id } },
      summary: 'publish the note',
      ttlMinutes: -1,
    }, 'human:tester')
    assert.equal(service.listApprovals('pending').some((entry) => entry.id === overdue.id), true)

    // Four rows past the retention window: the two finished kinds the tick
    // forgets, and the two that are work or a decision and stay. The pending
    // one is not due, so the dispatcher on the same clock leaves it alone.
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString()
    const insert = db.prepare(
      `INSERT INTO outbox_message (id, event_id, kind, payload_json, status, attempts, next_attempt_at,
         idempotency_key, created_at, updated_at, completed_at)
       VALUES (?, 'evt_test', 'assignment.dispatch', '{}', ?, 0, ?, ?, ?, ?, ?)`,
    )
    insert.run('out_dispatched', 'dispatched', null, 'key:dispatched', old, old, old)
    insert.run('out_skipped', 'skipped', null, 'key:skipped', old, old, old)
    insert.run('out_failed', 'failed', null, 'key:failed', old, old, null)
    insert.run('out_pending', 'pending', '2999-01-01T00:00:00.000Z', 'key:pending', old, old, null)

    t.mock.timers.enable({ apis: ['setInterval'] })
    service.startDispatcher({ intervalMs: 60_000 })
    assert.equal(service.dispatcherStatus().wakeSweep, true)
    // Time passes on the timers alone: the wake timer has run once, and no
    // command was called.
    t.mock.timers.tick(600_000)

    assert.equal(service.listApprovals('pending').some((entry) => entry.id === overdue.id), false)
    assert.equal(service.listApprovals('expired').some((entry) => entry.id === overdue.id), true)
    assert.deepEqual(service.listOutbox(50).map((row) => row.id).sort(), ['out_failed', 'out_pending'])
    assert.ok(warnings.some((message) => /pruned 2 finished outbox/.test(message)))
  })
})

test('a runtime event the handler cannot apply fails its stage instead of stranding it', () => {
  const holding = holdingRuntime('releasing')
  withWorkbench(({ service, drain, db }) => {
    const { item, runId, assignment } = heldResearch(service, drain, 'The completion is refused')
    // The event log refuses this stage's completion, and the adapter is gone
    // by the time the handler answers: nothing would hold the assignment.
    db.exec(`CREATE TRIGGER refuse_completion BEFORE INSERT ON domain_event
      WHEN NEW.type = 'assignment.completed'
      BEGIN SELECT RAISE(ABORT, 'the event log refused the completion'); END`)

    const result = holding.emitters.get(assignment.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: assignment.stageId, content: 'done' } },
    })

    assert.equal(result.failed, true)
    assert.match(result.error, /assignment.completed could not be applied: the event log refused the completion/)
    const detail = service.getRun(runId)
    assert.equal(detail.assignments[0].status, 'failed')
    assert.equal(detail.run.status, 'blocked')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')
    const stream = service.listActivity({ runId }).entries
    assert.ok(stream.some((entry) => entry.kind === 'error' && /could not be applied/.test(entry.payload.message)))
  }, { runtime: holding.runtime })
})

test('a stage that cannot be failed either is left for boot recovery, and the stream says why', () => {
  const holding = holdingRuntime('releasing')
  withWorkbench(({ service, drain, db }) => {
    const { runId, assignment } = heldResearch(service, drain, 'Nothing can be written')
    db.exec(`CREATE TRIGGER refuse_stage_end BEFORE INSERT ON domain_event
      WHEN NEW.type IN ('assignment.completed', 'assignment.failed')
      BEGIN SELECT RAISE(ABORT, 'the event log is closed for this stage'); END`)

    const result = holding.emitters.get(assignment.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: assignment.stageId, content: 'done' } },
    })
    assert.equal(result.stranded, true)
    assert.equal(service.getRun(runId).assignments[0].status, 'running')

    // The adapter released the stage; the row is what boot recovery reads.
    holding.emitters.delete(assignment.id)
    const stream = service.listActivity({ runId }).entries
    const why = stream.filter((entry) => entry.kind === 'error').at(-1)
    assert.match(why.payload.message, /could not be failed .* and is left for boot recovery/)

    db.exec('DROP TRIGGER refuse_stage_end')
    const summary = service.recover({ staleMs: 0 })
    assert.equal(summary.recovered.length, 1)
    assert.equal(summary.recovered[0].previous, assignment.id)
  }, { runtime: holding.runtime })
})

test('a receipt that cannot be written stops the stage the host already has', () => {
  const holding = holdingRuntime('started')
  const canceled = []
  const runtime = {
    ...holding.runtime,
    cancel(assignmentId) {
      canceled.push(assignmentId)
      return holding.runtime.cancel(assignmentId)
    },
  }
  withWorkbench(({ service, drain, db }) => {
    const item = readyItem(service, { type: 'research', title: 'The receipt is refused' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    // The runtime takes the stage, and only then does the receipt fail.
    db.exec(`CREATE TRIGGER refuse_receipt BEFORE INSERT ON domain_event
      WHEN NEW.type = 'assignment.context'
      BEGIN SELECT RAISE(ABORT, 'the event log refused the receipt'); END`)

    drain()

    const detail = service.getRun(runId)
    const [assignment] = detail.assignments
    assert.deepEqual(canceled, [assignment.id], 'the host is told to stop before the stage is failed')
    assert.deepEqual(holding.runtime.pending(), [])
    assert.equal(assignment.status, 'failed')
    assert.match(assignment.error, /the event log refused the receipt/)
    assert.equal(detail.run.status, 'blocked')
    assert.ok(service.listOutbox(50).every((message) => message.status !== 'pending'))
  }, { runtime })
})

test('an artifact or an approval the handler cannot record fails its stage; a lost note does not', () => {
  const holding = holdingRuntime('releasing')
  withWorkbench(({ service, drain, db, warnings }) => {
    // A delivery the event log refuses: the stage reported an artifact nobody
    // can review, so it fails instead of completing without it.
    const delivery = heldResearch(service, drain, 'The artifact is refused')
    db.exec(`CREATE TRIGGER refuse_artifact BEFORE INSERT ON domain_event
      WHEN NEW.type = 'artifact.created'
      BEGIN SELECT RAISE(ABORT, 'the event log refused the artifact'); END`)
    const artifact = holding.emitters.get(delivery.assignment.id)({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://stage/report.md', mime: 'text/markdown', body: '# report' } },
    })
    assert.equal(artifact.failed, true)
    assert.match(artifact.error, /assignment.artifact could not be applied: the event log refused the artifact/)
    assert.equal(service.getRun(delivery.runId).assignments[0].status, 'failed')
    assert.equal(service.getRun(delivery.runId).run.status, 'blocked')
    db.exec('DROP TRIGGER refuse_artifact')

    // A progress note the event log refuses is only a note: the stage goes on,
    // and the process log says what was lost.
    const noted = heldResearch(service, drain, 'The note is refused')
    db.exec(`CREATE TRIGGER refuse_progress BEFORE INSERT ON domain_event
      WHEN NEW.type = 'assignment.progress'
      BEGIN SELECT RAISE(ABORT, 'the event log refused the note'); END`)
    const progress = holding.emitters.get(noted.assignment.id)({
      type: 'assignment.progress',
      payload: { message: 'still working', percent: 40 },
    })
    assert.equal(progress.ignored, true)
    assert.equal(service.getRun(noted.runId).assignments[0].status, 'running')
    assert.ok(warnings.some((message) => /assignment.progress could not be applied/.test(message)))
    db.exec('DROP TRIGGER refuse_progress')

    // The approval a stage paused for cannot be recorded. An adapter does not
    // read what emit answers, so the stage would wait on a decision nobody can
    // make: it fails instead.
    const item = readyItem(service, { type: 'document', title: 'The approval is refused' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const runId = service.startRun({ workItemId: item.id, workflowId: 'document' }, 'human:local').run.id
    for (let guard = 0; guard < 6; guard += 1) {
      drain()
      const current = service.getRun(runId).assignments.find((entry) => entry.status === 'running')
      if (current === undefined || current.stageId === 'publish') break
      // The document workflow's gate is its `review` stage, and a gate stage
      // has to end its answer with a verdict or the run stops there.
      const gate = current.stageId === 'review'
      holding.emitters.get(current.id)({
        type: 'assignment.completed',
        payload: { report: { stageId: current.stageId, content: gate ? 'done\n判定：通过' : 'done' } },
      })
    }
    const publish = service.getRun(runId).assignments.find((entry) => entry.stageId === 'publish' && entry.status === 'running')
    assert.ok(publish, 'the publish stage is held')
    db.exec(`CREATE TRIGGER refuse_approval BEFORE INSERT ON domain_event
      WHEN NEW.type = 'run.waiting_approval'
      BEGIN SELECT RAISE(ABORT, 'the event log refused the approval'); END`)
    const approval = holding.emitters.get(publish.id)({
      type: 'assignment.approval_requested',
      payload: { action: { type: 'publish', params: { workItemId: item.id } }, summary: 'publish the note' },
    })
    assert.equal(approval.failed, true)
    assert.match(approval.error, /assignment.approval_requested could not be applied/)
    assert.equal(service.getRun(runId).run.status, 'blocked')
    assert.equal(service.listApprovals('pending').length, 0, 'no approval is left for a decision nobody can make')
  }, { runtime: holding.runtime })
})

test('a run whose workflow is no longer loaded finishes on the definition the store kept', () => {
  afterWorkflowWentAway(({ service, drain, itemIds, runIds, holding }) => {
    const [runId] = runIds
    const summary = service.recover({ staleMs: 0 })
    assert.equal(summary.recovered.length, 1)
    drain()
    assert.equal(service.getRun(runId).definition.id, 'research', 'the stored manifest is what the run follows')

    for (let guard = 0; guard < 8 && service.getRun(runId).run.status === 'running'; guard += 1) {
      const live = service.getRun(runId).assignments.filter((assignment) => assignment.status === 'running')
      assert.equal(live.length, 1)
      holding.emitters.get(live[0].id)({
        type: 'assignment.completed',
        payload: { report: { stageId: live[0].stageId, content: `done ${live[0].stageId}` } },
      })
      drain()
    }

    const finished = service.getRun(runId)
    assert.deepEqual(finished.stages.map((stage) => [stage.stageId, stage.status]), [
      ['frame', 'completed'], ['sources', 'completed'], ['compare', 'completed'], ['report', 'completed'],
    ])
    assert.equal(finished.run.status, 'completed')
    assert.equal(service.getWorkItem(itemIds[0]).workItem.status, 'awaiting_review')
  })
})

test('recovery fails a run whose workflow nobody has any more, instead of skipping it', () => {
  afterWorkflowWentAway(({ service, db, itemIds, runIds }) => {
    const [runId] = runIds
    const [previous] = service.getRun(runId).assignments
    db.prepare('DELETE FROM workflow_definition WHERE id = ?').run('research')

    const summary = service.recover({ staleMs: 0 })
    assert.deepEqual(summary.recovered, [{ previous: previous.id, definitionMissing: true }])

    const detail = service.getRun(runId)
    assert.equal(detail.run.status, 'blocked')
    assert.match(detail.run.waitingReason, /workflow definition research is no longer available/)
    assert.equal(detail.assignments[0].status, 'failed')
    const item = service.getWorkItem(itemIds[0]).workItem
    assert.equal(item.status, 'blocked')
    assert.match(item.waitingReason, /no longer available/)
    assert.ok(service.listOutbox(50).every((message) => message.status !== 'pending'))
  })
})

test('a stage that cannot start or complete without its workflow fails the run with that reason', () => {
  afterWorkflowWentAway(({ service, drain, db, itemIds, runIds, holding }) => {
    const summary = service.recover({ staleMs: 0 })
    assert.equal(summary.recovered.length, 2)
    drain()
    const live = (runId) => service.getRun(runId).assignments.filter((assignment) => assignment.status === 'running')
    // The first run's stage finishes while the workflow is still there, so
    // its next stage is queued for dispatch; the second run's stage is live.
    const [finished] = live(runIds[0])
    holding.emitters.get(finished.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: finished.stageId, content: 'done' } },
    })
    db.prepare('DELETE FROM workflow_definition WHERE id = ?').run('research')

    // Dispatch: no stage of a workflow nobody has can start.
    drain()
    const dispatched = service.getRun(runIds[0])
    const queued = dispatched.assignments.find((assignment) => assignment.stageId === 'sources')
    assert.equal(queued.status, 'failed')
    assert.match(queued.error, /workflow definition research is no longer available/)
    assert.equal(dispatched.run.status, 'blocked')

    // Completion: nothing can say what comes next.
    const [running] = live(runIds[1])
    const completed = holding.emitters.get(running.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: running.stageId, content: 'done' } },
    })
    assert.equal(completed.failed, true)
    assert.match(completed.error, /workflow definition research is no longer available/)
    const blocked = service.getRun(runIds[1])
    assert.equal(blocked.run.status, 'blocked')
    assert.equal(blocked.assignments.find((assignment) => assignment.id === running.id).status, 'failed')

    for (const itemId of itemIds) {
      const item = service.getWorkItem(itemId).workItem
      assert.equal(item.status, 'blocked')
      assert.match(item.waitingReason, /no longer available/)
    }
    assert.ok(service.listOutbox(50).every((message) => message.status !== 'pending'))
  }, { tasks: 2 })
})

test('startRun refuses a manual workflow id that is not loaded instead of running investigation', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Look into the latency' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })

    assert.throws(
      () => service.startRun({ workItemId: item.id, workflowId: 'investigate' }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'workflowId'
        && /investigate/.test(error.message),
    )
    const refused = service.getWorkItem(item.id)
    assert.equal(refused.runs.length, 0, 'a refused start writes no run')
    assert.equal(refused.workItem.status, 'queued')

    // Naming no workflow is not a typo: the router still decides.
    const started = service.startRun({ workItemId: item.id }, 'human:local')
    assert.equal(started.run.source, 'router')
  })
})

test('one run of a task executes at a time: a paused or active run keeps the others from starting, resuming and retrying', () => {
  const host = { available: true, reason: null, fail: false }
  const adapter = {
    name: 'dsh',
    get available() { return host.available },
    get reason() { return host.reason },
    startAssignment({ assignment }) {
      if (host.fail) throw new Error('the host refused the stage')
      return { sessionId: `s-${assignment.id}` }
    },
    cancel: () => false,
    pending: () => [],
  }
  const active = (error) => error.code === 'CONFLICT' && /another run of this task is active/.test(error.message)
  const already = (error) => error.code === 'CONFLICT' && /a run is already active/.test(error.message)

  withWorkbench(({ service, db, drain }) => {
    const item = readyItem(service, { type: 'research', title: 'One at a time' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const first = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    host.fail = true
    drain()
    assert.equal(service.getRun(first).run.status, 'blocked')

    // A blocked run is not executing, so a second run may start beside it.
    host.fail = false
    const current = service.getWorkItem(item.id).workItem
    if (current.status !== 'in_progress') {
      service.transition({ id: item.id, to: 'in_progress', expectedRevision: current.revision })
    }
    const second = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
    drain()
    assert.equal(service.getRun(second).run.status, 'running')
    assert.throws(() => service.retryRun({ runId: first }, 'human:local'), active)

    // The second run is paused. It is still the task's one unfinished run:
    // nothing starts beside it, and the blocked one is not retried under it.
    assert.equal(service.pauseRun({ runId: second }, 'human:local').run.status, 'paused')
    assert.throws(() => service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local'), already)
    assert.throws(() => service.retryRun({ runId: first }, 'human:local'), active)

    // A paused run beside a live one — what an older version could leave — is
    // not resumed into a second concurrent run either.
    db.prepare("UPDATE workflow_run SET status = 'running' WHERE id = ?").run(second)
    db.prepare("UPDATE workflow_run SET status = 'paused' WHERE id = ?").run(first)
    assert.throws(() => service.resumeRun({ runId: first }, 'human:local'), active)

    // With the other run blocked again, the paused one resumes: one executes.
    db.prepare("UPDATE workflow_run SET status = 'blocked' WHERE id = ?").run(first)
    db.prepare("UPDATE workflow_run SET status = 'paused' WHERE id = ?").run(second)
    assert.equal(service.resumeRun({ runId: second }, 'human:local').run.status, 'running')
    assert.equal(service.listRunsForItem(item.id).length, 2)
  }, { service: { registry: registryOf(adapter) } })
})

test('boot recovery asks the runtime what it holds before it takes the write lock', () => {
  const asked = []
  let db = null
  const adapter = {
    name: 'dsh',
    available: true,
    reason: null,
    startAssignment: () => ({ sessionId: 's-1' }),
    cancel: () => false,
    pending: () => {
      asked.push(db.isTransaction)
      return []
    },
  }
  withWorkbench((ctx) => {
    db = ctx.db
    const item = readyItem(ctx.service)
    ctx.service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    ctx.service.startRun({ workItemId: item.id })
    const summary = ctx.service.recover({ staleMs: 0 })
    assert.equal(summary.recovered.length, 1)
    assert.deepEqual(asked, [false], 'the host is not called while the store is locked for writing')
  }, { service: { registry: registryOf(adapter) } })
})
