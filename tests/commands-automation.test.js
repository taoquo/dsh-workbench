import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../src/persistence/db.js'
import { withWorkbench, readyItem } from './fixtures.js'
import { tempDir } from './helpers.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A runtime that never finishes on its own (for live commands) or finishes a
 * stage after a delay (for the next-stage delivery path).
 */
function captureRuntime({ finishAfterMs = null, failFirst = false, failOthers = false } = {}) {
  const starts = []
  const steers = []
  let calls = 0
  return {
    name: 'capture',
    available: true,
    reason: null,
    starts,
    steers,
    startAssignment({ assignment, stage, commands, emit }) {
      calls += 1
      starts.push({ assignmentId: assignment.id, stageId: stage.id, commands: [...(commands ?? [])] })
      const shouldFail = (failFirst && calls === 1) || failOthers
      if (shouldFail) {
        setTimeout(() => emit({
          type: 'assignment.failed',
          assignmentId: assignment.id,
          payload: { runtime: 'capture', error: new Error('capture failed') },
        }), 0)
        return { sessionId: `s-${assignment.id}` }
      }
      if (finishAfterMs !== null) {
        setTimeout(() => emit({
          type: 'assignment.completed',
          assignmentId: assignment.id,
          payload: {
            runtime: 'capture',
            report: { stageId: stage.id, stageTitle: stage.id, content: `done ${stage.id}`, toolCalls: { total: 1, names: ['read'] } },
          },
        }), finishAfterMs)
      }
      return { sessionId: `s-${assignment.id}` }
    },
    steer(assignmentId, text) {
      steers.push({ assignmentId, text })
      return true
    },
    cancel() {},
    pending: () => [],
  }
}

test('a queued command travels with the next stage and is consumed', async () => {
  const runtime = captureRuntime({ finishAfterMs: 10 })
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Queued instruction',
      type: 'research',
      acceptanceCriteria: ['research is done'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    drain()
    assert.equal(runtime.starts.length, 1)
    assert.equal(runtime.starts[0].commands.length, 0)

    const sent = service.sendCommand({
      workItemId: item.id,
      body: '请补充替代方案的风险',
      mode: 'queue',
    }, 'human:local')
    assert.equal(sent.steered, false)
    assert.equal(sent.status, 'pending')

    await sleep(30)
    drain()
    assert.ok(runtime.starts.length >= 2, 'the next stage started')
    const delivered = runtime.starts[1].commands.map((command) => command.body)
    assert.deepEqual(delivered, ['请补充替代方案的风险'])
    const remaining = service.listCommands({ workItemId: item.id })
    assert.equal(remaining.filter((command) => command.status === 'pending').length, 0)
    await sleep(30)
  }, { runtime })
})

test('a steer reaches the live assignment and is consumed at once', () => {
  const runtime = captureRuntime()
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Steer the live agent', type: 'research', acceptanceCriteria: ['done'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    drain()

    const sent = service.sendCommand({
      workItemId: item.id, body: '停一下，先看内存曲线', mode: 'steer',
    }, 'human:local')
    assert.equal(sent.steered, true)
    assert.equal(sent.status, 'consumed')
    assert.equal(runtime.steers.length, 1)
    assert.match(runtime.steers[0].text, /先看内存曲线/)
    const commands = service.listCommands({ workItemId: item.id })
    assert.equal(commands.filter((command) => command.status === 'pending').length, 0)
    assert.equal(commands[0].status, 'consumed')
  }, { runtime })
})

test('a blocked run can be retried from its failed stage', async () => {
  const runtime = captureRuntime({ failFirst: true })
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Retry me', type: 'research', acceptanceCriteria: ['done'],
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    drain()
    await sleep(20)
    drain()

    const run = service.listRunsForItem(item.id)[0]
    assert.equal(run.status, 'blocked')
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.nextStep.key, 'retry')
    const retryAction = detail.nextStep.actions.find((action) => action.kind === 'retry')
    assert.ok(retryAction, 'the next step offers a retry')

    const retried = service.retryRun({ runId: run.id }, 'human:local')
    assert.equal(retried.stage, 'frame')
    drain()
    assert.equal(runtime.starts.length, 2)
    assert.equal(service.listRunsForItem(item.id)[0].status, 'running')
    const events = service.listEvents(item.id, 100)
    assert.ok(events.some((event) => event.type === 'run.retried'))
  }, { runtime })
})

/**
 * The same connection with one statement made to fail: the service gets this
 * instead of the real handle, so every statement it prepares whose SQL
 * contains `match` throws when it runs — but only while `armed.armed` is
 * true, so a test can set the scene first and crash the command it is about.
 */
function crashOn(db, match, armed) {
  const prepare = db.prepare.bind(db)
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          const statement = prepare(sql)
          if (!sql.includes(match)) return statement
          // The three ways this code base runs a statement, and nothing else:
          // a wrapper that fails them is enough to crash a command midway.
          const guard = (key) => (...args) => {
            if (!armed.armed) return statement[key](...args)
            throw new Error('injected crash')
          }
          return { run: guard('run'), get: guard('get'), all: guard('all') }
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

const EVENT_INSERT = 'INSERT INTO domain_event'

/** A workbench whose event insert can be made to fail in the middle of a command. */
function withCrashingWorkbench(fn) {
  const dir = tempDir('dsh-workbench-crash-')
  const db = openDatabase(join(dir, 'workbench.sqlite'))
  const crash = { armed: false }
  try {
    return withWorkbench((ctx) => fn({ ...ctx, crash }), {
      dir,
      name: 'workbench',
      service: { db: crashOn(db, EVENT_INSERT, crash) },
    })
  } finally {
    try { db.close() } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true })
  }
}

const template = () => ({
  title: 'Review the nightly report',
  objective: 'Read the report and write the exceptions',
  acceptanceCriteria: ['exceptions are listed'],
})

test('a command that fails after its first write leaves nothing behind', () => {
  // Creating a trigger: the row and the event that says it was created.
  withCrashingWorkbench(({ service, db, crash }) => {
    crash.armed = true
    assert.throws(() => service.createTrigger({
      name: 'Nightly report', kind: 'manual', template: template(),
    }, 'human:local'), /injected crash/)
    assert.equal(service.listTriggers().length, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM domain_event').get().n, 0)
  })

  // Pausing one: the state and the event.
  withCrashingWorkbench(({ service, crash }) => {
    const trigger = service.createTrigger({ name: 'Nightly report', kind: 'manual', template: template() }, 'human:local')
    crash.armed = true
    assert.throws(() => service.pauseTrigger({ id: trigger.id, reason: 'later' }, 'human:local'), /injected crash/)
    const after = service.listTriggers()[0]
    assert.equal(after.pausedReason, null)
    assert.equal(after.enabled, true)
  })

  // A wakeup rule: the saved state and the event.
  withCrashingWorkbench(({ service, crash }) => {
    crash.armed = true
    assert.throws(
      () => service.pauseWakeupRule({ ruleId: 'review-overdue', reason: 'later' }, 'human:local'),
      /injected crash/,
    )
    const rule = service.wakeupRules().rules.find((entry) => entry.id === 'review-overdue')
    assert.equal(rule.state, null)
  })

  // The workspace policy: the saved policy and the event.
  withCrashingWorkbench(({ service, crash }) => {
    const before = service.settings().workspace
    crash.armed = true
    assert.throws(
      () => service.updateWorkspacePolicy({ policy: { network: 'none' } }, 'human:local'),
      /injected crash/,
    )
    assert.deepEqual(service.settings().workspace, before)
  })
})

test('a trigger that fails while creating its task records the failure and no task', () => {
  withCrashingWorkbench(({ service, crash }) => {
    const trigger = service.createTrigger({ name: 'Nightly report', kind: 'manual', template: template() }, 'human:local')
    crash.armed = true
    assert.throws(() => service.fireTrigger({ id: trigger.id, dedupeKey: 'evt-1' }, 'human:local'), /could not create a task/)
    assert.equal(service.listWorkItems().length, 0, 'no half-created task')
    const runs = service.triggerRuns({ triggerId: trigger.id })
    assert.equal(runs.length, 1)
    assert.equal(runs[0].status, 'failed')
    assert.equal(runs[0].workItemId, null)
    const after = service.listTriggers()[0]
    assert.equal(after.fireCount, 0)
    assert.equal(after.consecutiveFailures, 1)
  })
})

test('a trigger creates an ordinary task and dedupes the same upstream event', () => {
  withWorkbench(({ service }) => {
    const trigger = service.createTrigger({
      name: 'Nightly report',
      kind: 'manual',
      template: {
        title: 'Review the nightly report',
        objective: 'Read the report and write the exceptions',
        type: 'analysis',
        acceptanceCriteria: ['exceptions are listed'],
      },
    }, 'human:local')
    assert.equal(trigger.kind, 'manual')
    assert.equal(service.listTriggers().length, 1)

    const first = service.fireTrigger({ id: trigger.id, dedupeKey: 'evt-1' }, 'human:local')
    assert.equal(first.deduped, false)
    assert.equal(first.workItem.title, 'Review the nightly report')
    assert.equal(first.workItem.status, 'ready')

    const second = service.fireTrigger({ id: trigger.id, dedupeKey: 'evt-1' }, 'human:local')
    assert.equal(second.deduped, true)
    assert.equal(service.listTriggers()[0].fireCount, 1)

    service.updateTrigger({ id: trigger.id, enabled: false }, 'human:local')
    assert.throws(
      () => service.fireTrigger({ id: trigger.id }, 'human:local'),
      /disabled/,
    )
  })
})

test('an interval trigger fires on the dispatch tick once its clock elapses', () => {
  withWorkbench(({ service, drain }) => {
    const trigger = service.createTrigger({
      name: 'Hourly sweep',
      kind: 'interval',
      intervalMinutes: 60,
      template: {
        title: 'Sweep the inbox',
        objective: 'Check for stale work',
        type: 'analysis',
        acceptanceCriteria: ['stale work is listed'],
      },
    }, 'human:local')
    assert.equal(trigger.intervalMinutes, 60)

    const first = service.dispatch({ limit: 20 })
    assert.equal(first.triggers.length, 1)
    assert.equal(service.listTriggers()[0].fireCount, 1)

    // The clock has not elapsed: the next tick must not create a second task.
    const second = service.dispatch({ limit: 20 })
    assert.equal(second.triggers.length, 0)
    assert.equal(service.listTriggers()[0].fireCount, 1)
    drain()
  })
})

test('the review-overdue sweep writes one wakeup per revision', () => {
  withWorkbench(({ service, db, drain }) => {
    const item = readyItem(service, { title: 'Overdue review' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    assert.equal(service.getWorkItem(item.id).workItem.status, 'awaiting_review')

    const old = new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString()
    db.prepare('UPDATE work_item SET waiting_since = ? WHERE id = ?').run(old, item.id)
    assert.equal(service.getWorkItem(item.id).waiting.overdue, true)

    drain()
    drain()
    const warnings = service.listEvents(item.id, 100)
      .filter((event) => event.type === 'work_item.review_overdue')
    assert.equal(warnings.length, 1, 'the same revision is warned once')
    const readBack = service.wakeupRules()
    assert.ok(readBack.rules.some((rule) => rule.id === 'review-overdue'))
    assert.ok(readBack.recent.some((event) => event.workItemId === item.id))
  })
})

test('releasing a dependency records a wakeup for the held task', () => {
  withWorkbench(({ service }) => {
    const revision = (id) => service.getWorkItem(id).workItem.revision
    const gate = readyItem(service, { title: 'Gate' })
    const held = readyItem(service, { title: 'Held' })
    service.addDependency({ workItemId: held.id, dependsOnId: gate.id, expectedRevision: held.revision })
    service.transition({ id: held.id, to: 'queued', expectedRevision: revision(held.id) })
    assert.equal(service.getWorkItem(held.id).waiting.kind, 'dependency')

    // Walk the gate to completed without running it: completion is the gate.
    for (const to of ['queued', 'in_progress', 'awaiting_review']) {
      service.transition({ id: gate.id, to, expectedRevision: revision(gate.id) }, 'human:local')
    }
    const criterion = service.getWorkItem(gate.id).workItem.acceptanceCriteria[0]
    service.verifyCriterion({
      id: gate.id, criterionId: criterion.id, status: 'passed', expectedRevision: revision(gate.id),
    }, 'human:local')
    // Verifying the last criterion after review completes the task, which is
    // what releases the held dependent.

    const events = service.listEvents(held.id, 100)
    assert.ok(events.some((event) => event.type === 'wakeup.fired'
      && event.payload?.rule === 'dependency-released'))
    assert.ok(events.some((event) => event.type === 'work_item.dispatch_released'))
  })
})

test('a completion can be undone without losing its rubric verdicts', () => {
  withWorkbench(({ service }) => {
    const revision = (id) => service.getWorkItem(id).workItem.revision
    const item = readyItem(service, { title: 'Undo my completion' })
    for (const to of ['queued', 'in_progress', 'awaiting_review']) {
      service.transition({ id: item.id, to, expectedRevision: revision(item.id) }, 'human:local')
    }
    const criterion = service.getWorkItem(item.id).workItem.acceptanceCriteria[0]
    service.verifyCriterion({
      id: item.id, criterionId: criterion.id, status: 'passed', expectedRevision: revision(item.id),
    }, 'human:local')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'completed')

    const reopened = service.reopenWorkItem({
      id: item.id, expectedRevision: revision(item.id),
    }, 'human:local')
    assert.equal(reopened.status, 'awaiting_review')
    assert.equal(reopened.completedAt, null)
    const readBack = service.getWorkItem(item.id)
    assert.equal(readBack.workItem.status, 'awaiting_review')
    assert.equal(readBack.workItem.acceptanceCriteria[0].status, 'passed')
    assert.ok(readBack.events.some((event) => event.type === 'work_item.reopened'))

    // Reopening is only for a completed task: a second undo has nothing to undo.
    assert.throws(
      () => service.reopenWorkItem({
        id: item.id, expectedRevision: readBack.workItem.revision,
      }, 'human:local'),
      /only completed work can be reopened/,
    )
    // The task can be completed again in one click.
    const again = service.transition({
      id: item.id, to: 'completed', expectedRevision: readBack.workItem.revision,
    }, 'human:local')
    assert.equal(again.status, 'completed')
  })
})

test('a run detail carries its timeline and the context receipt of each stage', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Receipt run', type: 'research', acceptanceCriteria: ['done'] })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    drain()

    const detail = service.getRun(started.run.id)
    assert.ok(detail.timeline.length > 0)
    const first = detail.timeline[0]
    assert.equal(first.stageId, 'frame')
    assert.equal(typeof first.durationMs, 'number')
    assert.ok(first.toolCalls === null || typeof first.toolCalls === 'object')

    assert.ok(detail.receipts.length >= 1)
    const receipt = detail.receipts.find((entry) => entry.stageId === 'frame')
    assert.ok(receipt, 'the first stage has a receipt')
    assert.ok(receipt.instruction.chars > 0)
    assert.match(receipt.instruction.hash, /^[0-9a-f]{12}$/)
    assert.ok(Array.isArray(receipt.principles))
    assert.equal(receipt.delivery.state, 'prepared')
    assert.equal(receipt.delivery.transport, 'prompt')
    assert.equal(receipt.delivery.load.instructionChars, receipt.instruction.chars)
    assert.equal(receipt.delivery.load.commandChars, 0)
    // Persisted paths are portable, never the account name of the machine.
    assert.doesNotMatch(receipt.context.cwd, /^\/Users\//)
  })
})

test('a steer the runtime cannot deliver stays queued and records why', () => {
  const runtime = {
    ...captureRuntime(),
    steer: () => ({ delivered: false, reason: 'steer.no_followup_channel' }),
  }
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Undeliverable steer', type: 'research' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    drain()

    const sent = service.sendCommand({
      workItemId: item.id, body: '先看内存曲线', mode: 'steer',
    }, 'human:local')
    assert.equal(sent.steered, false)
    assert.equal(sent.status, 'pending')
    assert.equal(sent.deliveryState, 'pending')
    assert.equal(sent.deliveryError, 'steer.no_followup_channel')
    assert.equal(sent.steerReason, 'steer.no_followup_channel')
    const event = service.listEvents(item.id, 50)
      .find((entry) => entry.type === 'work_item.command_queued')
    assert.equal(event.payload.delivery.reason, 'steer.no_followup_channel')
  }, { runtime })
})

test('the trigger ledger records fired and deduped attempts', () => {
  withWorkbench(({ service }) => {
    const trigger = service.createTrigger({
      name: 'Ledger trigger',
      kind: 'manual',
      template: { title: 'Ledger task', objective: 'Record the firing', type: 'analysis' },
    }, 'human:local')
    service.fireTrigger({ id: trigger.id, dedupeKey: 'evt-1' }, 'human:local')
    service.fireTrigger({ id: trigger.id, dedupeKey: 'evt-1' }, 'human:local')

    const runs = service.triggerRuns({ triggerId: trigger.id })
    assert.equal(runs.length, 2)
    assert.equal(runs[0].status, 'deduped')
    assert.equal(runs[0].reasonCode, 'trigger.duplicate_event')
    assert.equal(runs[1].status, 'fired')
    assert.equal(runs[1].reasonCode, 'trigger.fired')
    const listed = service.listTriggers()[0]
    assert.equal(listed.lastRun.status, 'deduped')
    assert.equal(listed.recentRuns.length, 2)
  })
})

test('repeated trigger failures pause the rule and surface a system notice', () => {
  withWorkbench(({ service, db }) => {
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO automation_trigger
        (id, name, kind, template_json, interval_minutes, enabled, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, 1, ?, ?, ?)`)
      .run('trg_broken', 'Broken rule', 'manual', JSON.stringify({ title: 'No objective' }),
        'human:local', now, now)

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      assert.throws(
        () => service.fireTrigger({ id: 'trg_broken' }, 'human:local'),
        /could not create a task/,
      )
      const listed = service.listTriggers().find((entry) => entry.id === 'trg_broken')
      assert.equal(listed.consecutiveFailures, attempt)
    }
    const paused = service.listTriggers().find((entry) => entry.id === 'trg_broken')
    assert.equal(paused.pausedReason, 'trigger.repeated_failures')
    assert.equal(service.triggerRuns({ triggerId: 'trg_broken' })[0].status, 'failed')

    assert.throws(() => service.fireTrigger({ id: 'trg_broken' }, 'human:local'), /paused/)
    const notices = service.notifications().entries.filter((entry) => entry.kind === 'system')
    assert.ok(notices.some((entry) => entry.subject.type === 'trigger'
      && entry.subject.id === 'trg_broken' && entry.severity === 'high'))

    const resumed = service.resumeTrigger({ id: 'trg_broken' }, 'human:local')
    assert.equal(resumed.pausedReason, null)
    assert.equal(resumed.consecutiveFailures, 0)
  })
})

test('a paused wakeup rule does not fire, and resuming lets the next sweep through', () => {
  withWorkbench(({ service, db, drain }) => {
    const item = readyItem(service, { title: 'Paused sweep' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const old = new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString()
    db.prepare('UPDATE work_item SET waiting_since = ? WHERE id = ?').run(old, item.id)

    service.pauseWakeupRule({ ruleId: 'review-overdue', reason: 'operator.paused' }, 'human:local')
    drain()
    drain()
    assert.equal(service.listEvents(item.id, 100)
      .filter((event) => event.type === 'work_item.review_overdue').length, 0)
    const pausedRule = service.wakeupRules().rules.find((rule) => rule.id === 'review-overdue')
    assert.equal(pausedRule.state.pausedReason, 'operator.paused')

    service.resumeWakeupRule({ ruleId: 'review-overdue' }, 'human:local')
    drain()
    assert.equal(service.listEvents(item.id, 100)
      .filter((event) => event.type === 'work_item.review_overdue').length, 1)
    const state = service.wakeupRules().rules.find((rule) => rule.id === 'review-overdue').state
    assert.equal(state.pausedReason, null)
    assert.equal(state.fireCount, 1)
  })
})

test('only a rule with state of its own can be paused; the others are the run engine\'s', () => {
  withWorkbench(({ service }) => {
    const rules = service.wakeupRules().rules
    assert.deepEqual(rules.map((rule) => [rule.id, rule.pausable]), [
      ['dependency-released', false],
      ['delivery-review', false],
      ['input-answered', false],
      ['review-overdue', true],
    ], 'every rule says whether a person may switch it off')

    const refused = (error) => error.code === 'CONFLICT' && error.details?.reason === 'rule_not_pausable'
    for (const rule of rules.filter((entry) => entry.pausable !== true)) {
      assert.throws(() => service.pauseWakeupRule({ ruleId: rule.id, reason: 'later' }, 'human:local'), refused, rule.id)
      assert.throws(() => service.resumeWakeupRule({ ruleId: rule.id }, 'human:local'), refused, rule.id)
      const after = service.wakeupRules().rules.find((entry) => entry.id === rule.id)
      assert.equal(after.state, null, `${rule.id} wrote no state`)
    }
    assert.equal(service.wakeupRules().recent.length, 0, 'and no event was written')
    assert.throws(
      () => service.pauseWakeupRule({ ruleId: 'no-such-rule' }, 'human:local'),
      (error) => error.code === 'NOT_FOUND',
      'a rule that does not exist is still not found',
    )
  })
})

test('state an older version stored for an engine-owned rule is shown to nobody', () => {
  withWorkbench(({ service, db }) => {
    // What 0.2.9 and before wrote when asked to pause a rule it never read:
    // a row that says paused and a system notice built from it.
    db.prepare(
      `INSERT INTO wakeup_rule_state (rule_id, fire_count, last_fired_at, paused_reason, paused_at, max_fires, expires_at)
       VALUES ('dependency-released', 0, NULL, 'operator.paused', '2026-12-01T00:00:00.000Z', 200, NULL)`,
    ).run()

    const rule = service.wakeupRules().rules.find((entry) => entry.id === 'dependency-released')
    assert.equal(rule.state, null, 'the rule list shows no state a person cannot change')
    const notices = service.notifications().entries
      .filter((entry) => entry.subject?.type === 'wakeup_rule')
    assert.deepEqual(notices, [], 'and no notice that could never be resolved')
    // The one rule with state of its own is untouched by that.
    const own = service.wakeupRules().rules.find((entry) => entry.id === 'review-overdue')
    assert.equal(own.state?.pausedReason ?? null, null, 'and is not reported as paused either')
  })
})

test('notification read and snooze can be undone', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Undo notice' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    const before = service.notifications()
    assert.ok(before.total >= 1)
    assert.ok(['normal', 'high', 'critical'].includes(before.entries[0].severity))
    const key = before.entries[0].key

    service.markNotificationRead({ key }, 'human:local')
    assert.ok(!service.notifications().entries.some((entry) => entry.key === key))
    service.restoreNotification({ key })
    assert.ok(service.notifications().entries.some((entry) => entry.key === key))

    service.snoozeNotification({ key, minutes: 60 })
    assert.ok(!service.notifications().entries.some((entry) => entry.key === key))
    service.restoreNotification({ key })
    assert.ok(service.notifications().entries.some((entry) => entry.key === key))
  })
})

test('a transition preview reports the gate, side effects and warnings before it happens', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Preview me' })
    const cancel = service.previewTransition({ id: item.id, to: 'canceled' })
    assert.equal(cancel.allowed, true)
    assert.equal(cancel.requiresConfirm, true)

    const illegal = service.previewTransition({ id: item.id, to: 'completed' })
    assert.equal(illegal.allowed, false)
    assert.deepEqual(illegal.allowedStatuses, ['queued', 'draft', 'canceled'])

    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const queued = service.previewTransition({ id: item.id, to: 'canceled' })
    assert.equal(queued.allowed, true)

    // Queueing and starting are the two targets whose warnings depend on what
    // the task is waiting for, so the preview has to survive reading that.
    const blocker = readyItem(service, { title: 'Blocker' })
    const dependent = readyItem(service, { title: 'Dependent' })
    service.addDependency({
      workItemId: dependent.id,
      dependsOnId: blocker.id,
      expectedRevision: dependent.revision,
    })
    const toQueue = service.previewTransition({ id: dependent.id, to: 'queued' })
    assert.equal(toQueue.allowed, true)
    assert.deepEqual(toQueue.warnings.map((warning) => warning.code), ['dependencies.unmet'])
    assert.equal(toQueue.warnings[0].unmet.length, 1)

    const toStart = service.previewTransition({ id: item.id, to: 'in_progress' })
    assert.equal(toStart.allowed, true)
    assert.deepEqual(toStart.warnings, [])
  })
})

test('a run carries its attribution, including the trigger that created the task', () => {
  withWorkbench(({ service, drain }) => {
    const trigger = service.createTrigger({
      name: 'Attribution trigger',
      kind: 'manual',
      template: {
        title: 'Attributed task',
        objective: 'Prove who asked for the run',
        type: 'research',
        status: 'ready',
        acceptanceCriteria: ['proof exists'],
      },
    }, 'human:local')
    const fired = service.fireTrigger({ id: trigger.id }, 'human:local')
    service.transition({ id: fired.workItem.id, to: 'queued', expectedRevision: fired.workItem.revision })
    const started = service.startRun({ workItemId: fired.workItem.id, workflowId: 'research' }, 'human:local')
    drain()
    const detail = service.getRun(started.run.id)
    assert.equal(detail.run.attribution.origin, 'trigger')
    assert.equal(detail.run.attribution.trigger.triggerId, trigger.id)
    assert.equal(detail.run.attribution.requestedBy, 'system:trigger')
  })
})

test('team presence distinguishes a busy role from an idle one', () => {
  const runtime = captureRuntime()
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Busy role', type: 'research' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
    drain()

    const roster = service.teamRoster()
    const frame = roster.find((role) => role.profile === 'researcher')
    assert.ok(frame, 'the researcher role is derived from the workflow')
    assert.equal(frame.presence, 'busy')
    assert.equal(frame.current.itemTitle, 'Busy role')
    assert.equal(frame.activity.windowDays, 7)
    const quiet = roster.find((role) => role.profile !== 'researcher' && role.counts.total === 0)
    if (quiet !== undefined) assert.equal(quiet.presence, 'offline')
  }, { runtime })
})
