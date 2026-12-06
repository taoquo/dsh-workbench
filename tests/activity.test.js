import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, transaction } from '../src/persistence/db.js'
import {
  ACTIVITY_LIMITS,
  ACTIVITY_MAX_PER_RUN,
  activityCount,
  appendActivity,
  assistantEntry,
  briefEntry,
  deleteActivityForItems,
  listActivity,
  progressEntry,
  systemEntry,
  toolEntry,
} from '../src/application/activity.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { withWorkbench, readyItem } from './fixtures.js'
import { apiJson, makeTask, makeWorkbench, startApi } from './helpers.js'
function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-activity-'))
  const db = openDatabase(join(dir, 'activity.sqlite'))
  try {
    return fn(db)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** One line per entry: what a reader of the stream sees. */
function line(entry) {
  const payload = entry.payload
  if (entry.kind === 'system') return `system:${payload.event}`
  if (entry.kind === 'progress') return `progress:${payload.percent}`
  if (entry.kind === 'human') return `human:${payload.mode}:${payload.body}`
  if (entry.kind === 'error') return `error:${payload.message}`
  if (entry.kind === 'tool') return `tool:${payload.name} ${payload.phase}`
  return entry.kind
}

/**
 * A runtime that holds a stage open until it is told to finish, or fails it.
 * It models a live worker for the paths that only exist while one is running,
 * and nothing is left on a timer: a test ends with no callback still to fire.
 */
function holdingRuntime({ failFirst = false, steer = true } = {}) {
  const starts = []
  const live = new Map()
  let calls = 0
  return {
    name: 'holding',
    available: true,
    reason: null,
    starts,
    startAssignment({ assignment, stage, commands, emit }) {
      calls += 1
      starts.push({ stageId: stage.id, commands: [...(commands ?? [])] })
      // A real adapter opens its stream with the session and the brief.
      emit({
        type: 'assignment.activity',
        assignmentId: assignment.id,
        payload: {
          entries: [
            systemEntry('session_created', { sessionId: `s-${assignment.id}`, runtime: 'holding' }),
            briefEntry({ chars: 0, hash: 'holding00000' }),
          ],
        },
      })
      if (failFirst && calls === 1) {
        emit({
          type: 'assignment.failed',
          assignmentId: assignment.id,
          payload: { error: new Error('capture failed') },
        })
        return { sessionId: `s-${assignment.id}` }
      }
      live.set(assignment.id, { emit, stage })
      return { sessionId: `s-${assignment.id}` }
    },
    /** Complete every stage this runtime is still holding, right now. */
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
    steer() {
      return steer === true ? true : { delivered: false, reason: 'steer.no_followup_channel' }
    },
    cancel(assignmentId) {
      live.delete(assignmentId)
    },
    pending: () => [...live.keys()],
  }
}

/** Finish every remaining stage of a run, so nothing is left running. */
function runToEnd(runtime, service, drain, runId) {
  for (let round = 0; round < 20; round += 1) {
    drain()
    if (service.getRun(runId).run.status !== 'running') return
    runtime.finish()
  }
  throw new Error('run did not finish')
}

function startResearch(service, overrides = {}) {
  const item = readyItem(service, { type: 'research', title: 'Stream me', ...overrides })
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  const started = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local')
  return { item, runId: started.run.id }
}

// ── storage ─────────────────────────────────────────────────────────────────

test('the store keeps only the vocabulary, in order, and pages by cursor', () => {
  withStore((db) => {
    const written = appendActivity(db, {
      runId: 'run_1',
      workItemId: 'wi_1',
      stageId: 'plan',
      entries: [
        systemEntry('turn_started'),
        assistantEntry('第一句'),
        { kind: 'nonsense', payload: {} },
        null,
        toolEntry('read', 'call', { summary: 'file_path: a.txt' }),
      ],
    })
    assert.equal(written, 3, 'an entry outside the vocabulary is dropped, not stored')
    appendActivity(db, { runId: 'run_2', workItemId: 'wi_2', entries: [assistantEntry('另一条 run')] })

    const all = listActivity(db, { runId: 'run_1' })
    assert.deepEqual(all.entries.map((entry) => entry.kind), ['system', 'assistant', 'tool'])
    assert.equal(all.hasMore, false)
    assert.equal(all.cursor, all.entries.at(-1).seq)
    assert.deepEqual(all.entries[0], {
      seq: all.entries[0].seq,
      runId: 'run_1',
      workItemId: 'wi_1',
      assignmentId: null,
      stageId: 'plan',
      kind: 'system',
      at: all.entries[0].at,
      payload: { event: 'turn_started' },
    })

    const first = listActivity(db, { runId: 'run_1', limit: 2 })
    assert.equal(first.entries.length, 2)
    assert.equal(first.hasMore, true)
    const second = listActivity(db, { runId: 'run_1', after: first.cursor, limit: 2 })
    assert.deepEqual(second.entries.map((entry) => entry.kind), ['tool'])
    assert.equal(second.hasMore, false)
    assert.equal(second.entries[0].seq, first.entries[1].seq + 1)

    const done = listActivity(db, { runId: 'run_1', after: all.cursor })
    assert.deepEqual(done.entries, [])
    assert.equal(done.cursor, all.cursor, 'an empty page leaves the cursor where it was')
    assert.equal(done.hasMore, false)

    assert.equal(appendActivity(db, { runId: '', workItemId: 'wi_1', entries: [assistantEntry('x')] }), 0)
    assert.equal(appendActivity(db, { runId: 'run_1', workItemId: 'wi_1', entries: 'not a list' }), 0)
    assert.equal(listActivity(db, { runId: 'run_1', after: 'abc' }).entries.length, 3, 'a bad cursor reads from the start')
  })
})

test('long text is clipped and marked, never stored whole', () => {
  withStore((db) => {
    appendActivity(db, {
      runId: 'run_1',
      workItemId: 'wi_1',
      entries: [
        assistantEntry('x'.repeat(ACTIVITY_LIMITS.text + 500)),
        toolEntry('bash', 'result', {
          output: 'y'.repeat(ACTIVITY_LIMITS.tool + 10),
          summary: 'z'.repeat(ACTIVITY_LIMITS.summary + 10),
        }),
        progressEntry('p'.repeat(ACTIVITY_LIMITS.message + 10), 40),
      ],
    })
    const [assistant, tool, progress] = listActivity(db, { runId: 'run_1' }).entries
    assert.equal(assistant.payload.text.length, ACTIVITY_LIMITS.text + 1)
    assert.ok(assistant.payload.text.endsWith('…'))
    assert.equal(tool.payload.output.length, ACTIVITY_LIMITS.tool + 1)
    assert.equal(tool.payload.summary.length, ACTIVITY_LIMITS.summary + 1)
    assert.equal(progress.payload.message.length, ACTIVITY_LIMITS.message + 1)
    assert.equal(progress.payload.percent, 40)
  })
})

test('a run keeps its newest 10,000 entries; older ones are dropped', () => {
  withStore((db) => {
    transaction(db, () => {
      for (let index = 0; index < ACTIVITY_MAX_PER_RUN + 25; index += 1) {
        appendActivity(db, { runId: 'run_1', workItemId: 'wi_1', entries: [progressEntry(`step ${index}`)] })
      }
      appendActivity(db, { runId: 'run_2', workItemId: 'wi_1', entries: [progressEntry('other run')] })
    })
    assert.equal(activityCount(db, 'run_1'), ACTIVITY_MAX_PER_RUN)
    const oldest = listActivity(db, { runId: 'run_1', limit: 1 }).entries[0]
    assert.equal(oldest.payload.message, 'step 25', 'the oldest kept entry is the 26th')
    assert.equal(activityCount(db, 'run_2'), 1, 'the cap is per run')
  })
})

test('the streams of named tasks can be forgotten', () => {
  withStore((db) => {
    appendActivity(db, { runId: 'run_1', workItemId: 'wi_1', entries: [assistantEntry('a'), assistantEntry('b')] })
    appendActivity(db, { runId: 'run_2', workItemId: 'wi_2', entries: [assistantEntry('c')] })
    assert.equal(deleteActivityForItems(db, ['wi_1', '', null]), 2)
    assert.equal(activityCount(db, 'run_1'), 0)
    assert.equal(activityCount(db, 'run_2'), 1)
    assert.equal(deleteActivityForItems(db, []), 0)
  })
})

// ── the stream of a real run ────────────────────────────────────────────────

test('a finished run leaves one ordered stream: what each stage was given, did, and how it ended', () => {
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()

    const stream = service.listActivity({ runId })
    assert.ok(stream.entries.length >= 5)
    assert.deepEqual(stream.entries.slice(0, 5).map(line), [
      'system:session_created',
      'brief',
      'progress:10',
      'progress:100',
      'system:stage_completed',
    ])
    assert.equal(stream.entries.at(-1).payload.event, 'stage_completed')
    assert.ok(stream.entries.every((entry) => entry.runId === runId && entry.workItemId === item.id))
    assert.ok(stream.entries.every((entry) => typeof entry.assignmentId === 'string' && typeof entry.stageId === 'string'))
    const brief = stream.entries.find((entry) => entry.kind === 'brief')
    assert.equal(brief.payload.chars, item.objective.length)
    assert.equal(brief.payload.hash.length, 12)
    assert.equal('text' in brief.payload, false, 'the brief itself is not in the stream')

    // Paging by cursor returns the same entries, once each.
    const paged = []
    let cursor = 0
    for (;;) {
      const page = service.listActivity({ runId, after: cursor, limit: 3 })
      paged.push(...page.entries)
      cursor = page.cursor
      if (!page.hasMore) break
    }
    assert.deepEqual(paged.map((entry) => entry.seq), stream.entries.map((entry) => entry.seq))
    assert.deepEqual(service.listActivity({ runId, after: stream.cursor }).entries, [])

    assert.throws(
      () => service.listActivity({ runId: 'run_nope' }),
      (error) => error.code === 'NOT_FOUND',
    )
    assert.throws(() => service.listActivity({}), (error) => error.code === 'VALIDATION')
  })
})

test('a queued instruction is recorded once, when a stage actually takes it', () => {
  const runtime = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()
    assert.equal(runtime.starts.length, 1)
    assert.equal(service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human').length, 0)

    const sent = service.sendCommand({ workItemId: item.id, body: '补一条风险', mode: 'queue' }, 'human:local')
    assert.equal(sent.status, 'pending')
    assert.equal(
      service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human').length,
      0,
      'queued is not delivered: nothing is recorded until a brief carries it',
    )

    runtime.finish()
    drain()
    assert.ok(runtime.starts.length >= 2)
    const human = service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human')
    assert.deepEqual(human.map(line), ['human:queue:补一条风险'])
    assert.equal(human[0].payload.commandId, sent.id)
    assert.equal(human[0].stageId, runtime.starts[1].stageId, 'the entry sits with the stage that received it')

    runToEnd(runtime, service, drain, runId)
    assert.equal(
      service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human').length,
      1,
      'a consumed instruction is not recorded again by the stages after it',
    )
  }, { runtime })
})

test('a steered instruction is recorded where it was delivered; an undelivered one waits for the next brief', () => {
  const runtime = holdingRuntime({ steer: false })
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()

    const refused = service.sendCommand({ workItemId: item.id, body: '先看内存曲线', mode: 'steer' }, 'human:local')
    assert.equal(refused.steered, false)
    assert.equal(refused.status, 'pending')
    assert.equal(service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human').length, 0)

    runtime.finish()
    drain()
    assert.deepEqual(
      service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human').map(line),
      ['human:queue:先看内存曲线'],
      'an undelivered steer is still a queued instruction',
    )
    runToEnd(runtime, service, drain, runId)
  }, { runtime })

  const live = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()
    const sent = service.sendCommand({ workItemId: item.id, body: '停一下，先看日志', mode: 'steer' }, 'human:local')
    assert.equal(sent.steered, true)
    const human = service.listActivity({ runId }).entries.filter((entry) => entry.kind === 'human')
    assert.deepEqual(human.map(line), ['human:steer:停一下，先看日志'])
    assert.equal(human[0].payload.commandId, sent.id)
    runToEnd(live, service, drain, runId)
  }, { runtime: live })
})

test('how a stage ended is in the stream: failure, pause and cancel', () => {
  const failing = holdingRuntime({ failFirst: true })
  withWorkbench(({ service, drain }) => {
    const { runId } = startResearch(service)
    drain()
    const last = service.listActivity({ runId }).entries.at(-1)
    assert.equal(line(last), 'error:capture failed')
  }, { runtime: failing })

  for (const [action, reason] of [['pauseRun', 'run paused'], ['cancelRun', 'run canceled']]) {
    const runtime = holdingRuntime()
    withWorkbench(({ service, drain }) => {
      const { runId } = startResearch(service)
      drain()
      service[action]({ runId }, 'human:local')
      const last = service.listActivity({ runId }).entries.at(-1)
      assert.equal(last.kind, 'system')
      assert.equal(last.payload.event, 'canceled')
      assert.equal(last.payload.reason, reason)
      assert.deepEqual(runtime.pending(), [], 'nothing is left running')
    }, { runtime })
  }
})

test('a protected stage records the approval it is waiting for', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { type: 'document', title: 'Publish the note' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id, workflowId: 'document' }, 'human:local')
    drain()
    const waiting = service.listActivity({ runId: started.run.id }).entries.at(-1)
    assert.equal(waiting.kind, 'system')
    assert.equal(waiting.payload.event, 'approval_requested')
    assert.equal(typeof waiting.payload.actionType, 'string')
  })
})

test('closed tasks lose their streams at boot', () => {
  const runtime = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startResearch(service)
    drain()
    assert.ok(service.listActivity({ runId }).entries.length > 0)
    assert.deepEqual(service.pruneActivity(), { deleted: 0 }, 'an open task keeps its stream')

    service.cancelRun({ runId }, 'human:local')
    const blocked = service.getWorkItem(item.id).workItem
    service.transition({ id: item.id, to: 'canceled', expectedRevision: blocked.revision }, 'human:local')
    assert.ok(service.listActivity({ runId }).entries.length > 0, 'closing the task does not erase the stream by itself')

    const pruned = service.pruneActivity()
    assert.equal(pruned.deleted > 0, true)
    assert.deepEqual(service.listActivity({ runId }).entries, [])
  }, { runtime })
})

// ── HTTP ────────────────────────────────────────────────────────────────────

test('the activity query is cursor-paged over HTTP', async () => {
  const wb = makeWorkbench({ runtime: createLocalRuntime({ stepMs: 0 }) })
  const api = await startApi(wb.service)
  try {
    const item = makeTask(wb.service, { type: 'research', status: 'ready' })
    const queued = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'queued', expectedRevision: item.revision },
    })
    assert.equal(queued.status, 200)
    for (let round = 0; round < 30; round += 1) {
      const result = await apiJson(api.base, '/commands/dispatch', { method: 'POST', body: { limit: 20 } })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      if (result.body.value.claimed === 0) break
    }
    const detail = await apiJson(api.base, `/queries/work-item?id=${item.id}`)
    const runId = detail.body.value.runs[0].id

    const first = await apiJson(api.base, `/queries/activity?runId=${runId}&limit=2`)
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(first.body.value.entries.length, 2)
    assert.equal(first.body.value.hasMore, true)
    assert.deepEqual(first.body.value.entries.map((entry) => entry.kind), ['system', 'brief'])

    const second = await apiJson(api.base, `/queries/activity?runId=${runId}&after=${first.body.value.cursor}&limit=2`)
    assert.equal(second.status, 200)
    assert.equal(second.body.value.entries[0].seq, first.body.value.entries[1].seq + 1)

    const missing = await apiJson(api.base, '/queries/activity')
    assert.equal(missing.status, 400)
    assert.equal(missing.body.error.code, 'VALIDATION')
    const unknown = await apiJson(api.base, '/queries/activity?runId=run_nope')
    assert.equal(unknown.status, 404)
  } finally {
    await api.close()
    wb.close()
  }
})
