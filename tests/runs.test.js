import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem, inertRuntime } from './fixtures.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { createRuntimeRegistry } from '../src/runtime/port.js'
import { registryOf } from './helpers.js'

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

test('a second protected stage pauses again under its own approval', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, {
      title: '0.2.0 release rollout',
      acceptanceCriteria: ['released and announced'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    let detail = service.getWorkItem(item.id)
    assert.equal(detail.approvals[0].actionType, 'publish')
    assert.match(detail.workItem.waitingReason, /pending for publish/)

    service.decideApproval(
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

    service.decideApproval(
      { id: pending[0].id, decision: 'approved', execute: true },
      'human:tester',
    )
    detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.equal(detail.workItem.waitingReason, 'run finished; every criterion needs a human verdict')
  })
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
