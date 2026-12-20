import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'
import { apiJson, makeTask, makeWorkbench, registryOf, startApi } from './helpers.js'
import { createDshRuntime } from '../src/runtime/dsh.js'

/**
 * A runtime that holds a stage open until a test finishes it. `interrupt` is
 * the answer its `interrupt()` gives, or `null` for a runtime that has none.
 */
function holdingRuntime({ interrupt = { delivered: true, reason: null, mode: 'turn_abort' } } = {}) {
  const starts = []
  const interrupts = []
  const live = new Map()
  const runtime = {
    name: 'holding',
    available: true,
    reason: null,
    starts,
    interrupts,
    startAssignment({ assignment, stage, commands, emit }) {
      starts.push({ stageId: stage.id, commands: [...(commands ?? [])] })
      live.set(assignment.id, { emit, stage })
      return { sessionId: `s-${assignment.id}` }
    },
    finish() {
      for (const [assignmentId, { emit, stage }] of [...live]) {
        live.delete(assignmentId)
        emit({
          type: 'assignment.completed',
          assignmentId,
          payload: { report: { stageId: stage.id, stageTitle: stage.id, content: `done ${stage.id}` } },
        })
      }
    },
    /** End every held stage the way an adapter ends one it gave up on. */
    fail(message) {
      for (const [assignmentId, { emit }] of [...live]) {
        live.delete(assignmentId)
        emit({ type: 'assignment.failed', assignmentId, payload: { error: message } })
      }
    },
    steer: () => true,
    cancel(assignmentId) {
      live.delete(assignmentId)
    },
    pending: () => [...live.keys()],
  }
  if (interrupt !== null) {
    runtime.interrupt = async (assignmentId, text) => {
      interrupts.push({ assignmentId, text })
      return typeof interrupt === 'function' ? interrupt(assignmentId, text) : interrupt
    }
  }
  return runtime
}

function startResearch(service) {
  const item = readyItem(service, { type: 'research', title: 'Interrupt me' })
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  const started = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
  return { item, runId: started.run.id }
}

function runToEnd(runtime, service, drain, runId) {
  for (let round = 0; round < 20; round += 1) {
    drain()
    if (service.getRun(runId).run.status !== 'running') return
    runtime.finish()
  }
  throw new Error('run did not finish')
}

const humanLines = (service, runId) => service.listActivity({ runId }).entries
  .filter((entry) => entry.kind === 'human')
  .map((entry) => `human:${entry.payload.mode}:${entry.payload.body}`)

/** Let the event loop run until `check` holds; an adapter finishes on its own schedule. */
async function waitFor(check, what) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/**
 * A host whose agent starts a turn and, once that turn has been aborted, never
 * reports it as settled. Just enough of the host for the real dsh adapter.
 */
function hostThatNeverSettlesAfterAbort() {
  const events = []
  const listeners = new Set()
  const seen = { prompts: [], cancelCauses: [], disposed: 0 }
  let running = false
  let aborted = false
  const append = (type, data) => {
    const event = { seq: events.length, type, data }
    events.push(event)
    for (const listener of [...listeners]) listener(session, event)
  }
  const session = {
    get seq() { return events.length },
    eventAt: (seq) => events[seq],
    append,
    deriveMessages: () => [],
  }
  const agent = {
    followup(message) {
      seen.prompts.push(message)
      running = true
      append('turn/start', { turn: seen.prompts.length })
    },
    whenIdle() {
      // Nothing has started: idle. A turn is running, or was aborted and never
      // reported as settled: this promise never settles.
      if (running || aborted) return new Promise(() => {})
      return Promise.resolve()
    },
    cancel(cause) {
      seen.cancelCauses.push(cause)
      // A turn that is not running has nothing to abort, and the host records
      // nothing for it.
      if (!running) return
      aborted = true
      running = false
      // The host commits what the aborted turn had delivered, marked.
      append('assistant/message', {
        turn: seen.prompts.length,
        step: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: '被中断的前半句' }] },
        interrupted: true,
      })
      append('turn/end', { turn: seen.prompts.length, reason: 'aborted' })
    },
    model: { current: () => ({ provider: 'test', model: 'test-model' }) },
    session,
    ctx: {
      on(type, listener) {
        if (type !== 'session/event') return () => {}
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      get: () => undefined,
      tools: { schemas: () => [], restrict() {} },
    },
  }
  return {
    seen,
    getService(name) {
      if (name === 'agents') {
        return {
          factory: {},
          async create(options) {
            // A real host runs setup during create, before the first prompt.
            await options.setup?.(agent.ctx, agent)
            return { agent, async dispose() { seen.disposed += 1 } }
          },
        }
      }
      if (name === 'sessions') return { create() {}, list() {} }
      return undefined
    },
  }
}

test('the host is called outside every transaction, and the instruction is already on the ledger', async () => {
  const seen = []
  let db = null
  let service = null
  let item = null
  const runtime = holdingRuntime({
    interrupt: (assignmentId, text) => {
      seen.push({
        via: 'interrupt',
        inTransaction: db.isTransaction,
        pending: service.listCommands({ workItemId: item.id }).filter((command) => command.status === 'pending').length,
        text,
      })
      return { delivered: true, reason: null, mode: 'turn_abort' }
    },
  })
  runtime.steer = (assignmentId, text) => {
    seen.push({
      via: 'steer',
      inTransaction: db.isTransaction,
      pending: service.listCommands({ workItemId: item.id }).filter((command) => command.status === 'pending').length,
      text,
    })
    return true
  }
  await withWorkbench(async (ctx) => {
    db = ctx.db
    service = ctx.service
    const started = startResearch(service)
    item = started.item
    ctx.drain()

    const steered = service.sendCommand({ workItemId: item.id, body: '先看内存曲线', mode: 'steer' }, 'human:local')
    assert.equal(steered.steered, true)
    const interrupted = await service.sendCommand({ workItemId: item.id, body: '改成表格', interrupt: true }, 'human:local')
    assert.equal(interrupted.steered, true)

    assert.deepEqual(seen.map((entry) => [entry.via, entry.inTransaction, entry.pending]), [
      ['steer', false, 1],
      ['interrupt', false, 1],
    ])
    assert.equal(service.listCommands({ workItemId: item.id }).filter((command) => command.status === 'pending').length, 0)
  }, { runtime })
})

test('an interrupt the runtime delivers is consumed, recorded in the stream, and never repeated', async () => {
  const runtime = holdingRuntime()
  await withWorkbench(async ({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()

    const sent = await service.sendCommand({
      workItemId: item.id, body: '改成表格', interrupt: true,
    }, 'human:local')
    assert.equal(sent.steered, true)
    assert.equal(sent.status, 'consumed')
    assert.equal(sent.interrupt, true)
    assert.equal(sent.interruptMode, 'turn_abort')
    assert.equal(sent.steerReason, null)
    assert.equal(runtime.interrupts.length, 1)
    assert.equal(runtime.interrupts[0].text, '改成表格')
    assert.deepEqual(humanLines(service, runId), ['human:interrupt:改成表格'])

    const event = service.listEvents(item.id, 50).find((entry) => entry.type === 'work_item.command_steered')
    assert.equal(event.payload.interrupt, true)
    assert.equal(event.payload.delivery.state, 'delivered')
    assert.equal(event.payload.delivery.path, 'turn_abort')

    runtime.finish()
    drain()
    assert.ok(runtime.starts.length >= 2)
    assert.deepEqual(runtime.starts[1].commands, [], 'the next brief does not repeat a delivered instruction')
    runToEnd(runtime, service, drain, runId)
    assert.deepEqual(humanLines(service, runId), ['human:interrupt:改成表格'])
  }, { runtime })
})

test('an interrupt the runtime refuses becomes a queued instruction, with the reason on it', async () => {
  const runtime = holdingRuntime({ interrupt: { delivered: false, reason: 'interrupt.unsupported' } })
  await withWorkbench(async ({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()

    const sent = await service.sendCommand({
      workItemId: item.id, body: '改成表格', interrupt: true,
    }, 'human:local')
    assert.equal(sent.steered, false)
    assert.equal(sent.status, 'pending')
    assert.equal(sent.interrupt, true)
    assert.equal(sent.interruptMode, null)
    assert.equal(sent.deliveryState, 'pending')
    assert.equal(sent.deliveryError, 'interrupt.unsupported')
    assert.equal(sent.steerReason, 'interrupt.unsupported')
    assert.deepEqual(humanLines(service, runId), [], 'a refused interrupt is not recorded as delivered')

    runtime.finish()
    drain()
    assert.deepEqual(runtime.starts[1].commands.map((command) => command.body), ['改成表格'])
    assert.deepEqual(humanLines(service, runId), ['human:queue:改成表格'])
    runToEnd(runtime, service, drain, runId)
  }, { runtime })
})

test('a runtime with no interrupt, or a task with nothing running, queues the instruction and says why', async () => {
  const runtime = holdingRuntime({ interrupt: null })
  await withWorkbench(async ({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()

    const unsupported = await service.sendCommand({
      workItemId: item.id, body: '改成表格', interrupt: true,
    }, 'human:local')
    assert.equal(unsupported.steered, false)
    assert.equal(unsupported.steerReason, 'interrupt.runtime_unsupported')
    assert.equal(unsupported.deliveryError, 'interrupt.runtime_unsupported')

    runToEnd(runtime, service, drain, runId)
    const idle = await service.sendCommand({
      workItemId: item.id, body: '下一轮再说', interrupt: true,
    }, 'human:local')
    assert.equal(idle.steered, false)
    assert.equal(idle.steerReason, 'interrupt.no_live_assignment')
    assert.equal(idle.status, 'pending')
    assert.equal(idle.interrupt, true)

    // The task's status still gates a command: a closed one takes none.
    const blocked = service.getWorkItem(item.id).workItem
    service.transition({ id: item.id, to: 'canceled', expectedRevision: blocked.revision }, 'human:local')
    await assert.rejects(
      () => service.sendCommand({ workItemId: item.id, body: '太晚了', interrupt: true }, 'human:local'),
      (error) => error.code === 'CONFLICT',
    )
  }, { runtime })
})

test('a runtime error during the abort is a refusal, not a lost instruction', async () => {
  const runtime = holdingRuntime({ interrupt: () => { throw new Error('host exploded') } })
  await withWorkbench(async ({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()
    const sent = await service.sendCommand({
      workItemId: item.id, body: '改成表格', interrupt: true,
    }, 'human:local')
    assert.equal(sent.steered, false)
    assert.equal(sent.steerReason, 'interrupt.runtime_error')
    assert.equal(sent.status, 'pending')
    runToEnd(runtime, service, drain, runId)
  }, { runtime })
})

test('the runtime reports what it can do, and the client is told', () => {
  withWorkbench(({ service }) => {
    assert.deepEqual(service.runtimeInfo().capabilities, { steer: false, interrupt: false, activity: true })
    const local = service.runtimeInfo().adapters.find((adapter) => adapter.name === 'local')
    assert.deepEqual(local.capabilities, { steer: false, interrupt: false })
  })
  const runtime = holdingRuntime()
  withWorkbench(({ service }) => {
    assert.deepEqual(service.runtimeInfo().capabilities, { steer: true, interrupt: true, activity: true })
    assert.equal(service.runtimeInfo().adapters[0].capabilities.interrupt, true)
  }, { runtime })
})

test('an interrupt travels over HTTP like any other instruction', async () => {
  const runtime = holdingRuntime()
  const wb = makeWorkbench({ runtime })
  const api = await startApi(wb.service)
  try {
    const item = makeTask(wb.service, { type: 'research', status: 'ready' })
    await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'queued', expectedRevision: item.revision },
    })
    await apiJson(api.base, '/commands/start-run', { method: 'POST', body: { workItemId: item.id, workflowId: 'research' } })
    const dispatched = await apiJson(api.base, '/commands/dispatch', { method: 'POST', body: { limit: 20 } })
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body))

    const sent = await apiJson(api.base, '/commands/send-command', {
      method: 'POST',
      body: { workItemId: item.id, body: '改成表格', interrupt: true },
    })
    assert.equal(sent.status, 200, JSON.stringify(sent.body))
    assert.equal(sent.body.value.steered, true)
    assert.equal(sent.body.value.interrupt, true)
    assert.equal(runtime.interrupts.length, 1)

    const noBody = await apiJson(api.base, '/commands/send-command', {
      method: 'POST',
      body: { workItemId: item.id, interrupt: true },
    })
    assert.equal(noBody.status, 400)
    assert.equal(noBody.body.error.code, 'VALIDATION')
  } finally {
    await api.close()
    wb.close()
  }
})

test('an interrupt that was aborted but not delivered stays an instruction, and the stage it gave up on fails', async () => {
  const runtime = holdingRuntime({
    interrupt: { delivered: false, reason: 'interrupted_not_delivered', detail: 'the turn never settled' },
  })
  await withWorkbench(async ({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()

    const sent = await service.sendCommand({
      workItemId: item.id, body: '改成表格', interrupt: true,
    }, 'human:local')
    assert.equal(sent.steered, false)
    assert.equal(sent.status, 'pending')
    assert.equal(sent.interrupt, true)
    assert.equal(sent.interruptMode, null)
    assert.equal(sent.deliveryState, 'pending')
    assert.equal(sent.deliveryError, 'interrupted_not_delivered')
    assert.equal(sent.steerReason, 'interrupted_not_delivered')
    assert.deepEqual(humanLines(service, runId), [], 'an undelivered instruction is not recorded as delivered')

    const event = service.listEvents(item.id, 50).find((entry) => entry.type === 'work_item.command_queued')
    assert.deepEqual(event.payload.delivery, { state: 'pending', reason: 'interrupted_not_delivered', path: null })

    // The adapter already took the turn away, so this stage has no answer to
    // deliver: it fails instead of completing on what the aborted turn had.
    runtime.fail('interrupted_not_delivered: the turn was aborted and the instruction could not be delivered')
    drain()
    const run = service.getRun(runId)
    assert.equal(run.run.status, 'blocked')
    assert.match(run.run.waitingReason, /interrupted_not_delivered/)
    assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')

    // The instruction itself is never lost: it waits for the next stage.
    const pending = service.listCommands({ workItemId: item.id }).filter((command) => command.status === 'pending')
    assert.equal(pending.length, 1)
    assert.equal(pending[0].body, '改成表格')
    assert.equal(pending[0].deliveryError, 'interrupted_not_delivered')
  }, { runtime })
})

test('with the real adapter, an abort that never settles fails the stage and leaves no deliverable', async () => {
  const host = hostThatNeverSettlesAfterAbort()
  const runtime = createDshRuntime({
    getService: host.getService, enabled: true, timeoutMs: 2000, interruptTimeoutMs: 40,
  })
  await withWorkbench(async ({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()
    await waitFor(() => host.seen.prompts.length === 1, 'the stage to send its brief')
    assert.deepEqual(runtime.pending().length, 1)

    const sent = await service.sendCommand({
      workItemId: item.id, body: '改成表格', interrupt: true,
    }, 'human:local')
    assert.equal(sent.steered, false)
    assert.equal(sent.status, 'pending')
    assert.equal(sent.steerReason, 'interrupted_not_delivered')

    await waitFor(() => service.getRun(runId).run.status === 'blocked', 'the stage to fail')
    const run = service.getRun(runId)
    assert.match(run.run.waitingReason, /interrupted_not_delivered/)
    assert.equal(run.assignments[0].status, 'failed')
    assert.equal(run.artifacts.length, 0, 'the aborted turn\'s prefix is not a deliverable')
    assert.deepEqual(runtime.pending(), [], 'the stage is over, so nothing is held')
    assert.equal(host.seen.prompts.length, 1, 'the instruction never became a turn')
    // The turn was taken away by the interrupt, and the wait that ended
    // without it settling stops it for good before the session is disposed.
    assert.deepEqual(host.seen.cancelCauses, [{ kind: 'user' }, { kind: 'disposed' }])
    assert.equal(host.seen.disposed, 1, 'the agent is disposed when the stage fails')

    // The stream says what happened: the turn was taken away, and the
    // instruction did not arrive.
    const lines = service.listActivity({ runId }).entries
      .filter((entry) => entry.kind !== 'progress' && entry.kind !== 'error')
      .map((entry) => `${entry.kind}:${entry.payload.event ?? entry.payload.text ?? ''}`)
    assert.deepEqual(lines, [
      'system:session_created',
      'brief:',
      // The test runtime configures no tool, so the stage says so.
      'system:tools_unavailable',
      'system:approval_policy',
      'system:turn_started',
      'system:interrupted',
      'assistant:被中断的前半句',
      'system:turn_interrupted',
      'system:turn_ended',
      'system:interrupted_not_delivered',
    ])

    const pending = service.listCommands({ workItemId: item.id }).filter((command) => command.status === 'pending')
    assert.deepEqual(pending.map((command) => [command.body, command.deliveryError]), [['改成表格', 'interrupted_not_delivered']])
  }, { service: { registry: registryOf(runtime) } })
})
