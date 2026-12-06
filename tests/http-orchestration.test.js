import test from 'node:test'
import assert from 'node:assert/strict'
import { apiJson, makeTask, makeWorkbench, startApi } from './helpers.js'
import { inertRuntime } from './fixtures.js'

async function withApi(fn, options = {}) {
  const wb = makeWorkbench(options)
  const api = await startApi(wb.service)
  try {
    return await fn({ wb, api })
  } finally {
    await api.close()
    wb.close()
  }
}

async function drainViaHttp(api) {
  for (let round = 0; round < 30; round += 1) {
    const result = await apiJson(api.base, '/commands/dispatch', { method: 'POST', body: { limit: 20 } })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    if (result.body.value.claimed === 0) return
  }
  throw new Error('outbox did not drain')
}

test('a document run pauses on publish and a human approves it over HTTP', async () => {
  await withApi(async ({ wb, api }) => {
    const item = makeTask(wb.service, {
      title: 'Write the launch note',
      type: 'document',
      acceptanceCriteria: ['note is published'],
      status: 'ready',
    })
    const queued = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'queued', expectedRevision: item.revision },
    })
    assert.equal(queued.status, 200)
    await drainViaHttp(api)

    const paused = await apiJson(api.base, `/queries/work-item?id=${item.id}`)
    assert.equal(paused.body.value.workItem.status, 'awaiting_input')
    const approval = paused.body.value.approvals[0]
    assert.equal(approval.actionType, 'publish')

    const asAgent = await apiJson(api.base, '/commands/decide-approval', {
      method: 'POST',
      headers: { 'x-workbench-actor': 'agent:model' },
      body: { id: approval.id, decision: 'approved', execute: true },
    })
    assert.equal(asAgent.status, 403)
    assert.equal(asAgent.body.error.code, 'FORBIDDEN')

    const asHuman = await apiJson(api.base, '/commands/decide-approval', {
      method: 'POST',
      headers: { 'x-workbench-actor': 'human:reviewer' },
      body: { id: approval.id, decision: 'approved', execute: true },
    })
    assert.equal(asHuman.status, 200, JSON.stringify(asHuman.body))
    assert.equal(asHuman.body.value.resumed, true)

    const after = await apiJson(api.base, `/queries/work-item?id=${item.id}`)
    assert.equal(after.body.value.workItem.status, 'awaiting_review')
    assert.ok(after.body.value.verifications.length > 0)
    const runId = after.body.value.runs[0].id
    const run = await apiJson(api.base, `/queries/run?id=${runId}`)
    assert.equal(run.body.value.run.status, 'completed')
    assert.equal(run.body.value.definition.id, 'document')
    assert.equal(run.body.value.stages.length, 4)
  })
})

test('read-only orchestration routes expose runtime, workflows and outbox', async () => {
  await withApi(async ({ api }) => {
    const runtime = await apiJson(api.base, '/queries/runtime')
    assert.equal(runtime.body.value.selected, 'local')
    assert.equal(runtime.body.value.adapters.some((adapter) => adapter.name === 'local'), true)

    const workflows = await apiJson(api.base, '/queries/workflows')
    assert.equal(workflows.body.value.length, 6)
    assert.ok(workflows.body.value.every((workflow) => workflow.stages.length > 0))

    const outbox = await apiJson(api.base, '/queries/outbox?limit=5')
    assert.equal(Array.isArray(outbox.body.value), true)

    const integrity = await apiJson(api.base, '/queries/integrity')
    assert.equal(integrity.body.value.ok, true)

    const backup = await apiJson(api.base, '/commands/backup', { method: 'POST', body: {} })
    assert.equal(backup.status, 200)
    assert.ok(backup.body.value.size > 0)

    const invalid = await apiJson(api.base, '/queries/route')
    assert.equal(invalid.status, 400)
  })
})

test('recovering lost work needs a threshold, and leaves what was just updated alone', async () => {
  await withApi(async ({ wb, api }) => {
    const item = makeTask(wb.service, { status: 'ready' })
    const queued = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'queued', expectedRevision: item.revision },
    })
    assert.equal(queued.status, 200)
    // A run the runtime of this process never took: its assignment is live on
    // the books and held by nobody.
    const started = wb.service.startRun({ workItemId: item.id }, 'human:local')
    const assignmentId = started.assignment.id

    const missing = await apiJson(api.base, '/commands/recover', { method: 'POST', body: {} })
    assert.equal(missing.status, 400)
    assert.equal(missing.body.error.code, 'VALIDATION')
    assert.equal(missing.body.error.details.field, 'staleMs')
    const negative = await apiJson(api.base, '/commands/recover', { method: 'POST', body: { staleMs: -1 } })
    assert.equal(negative.status, 400)
    const asAgent = await apiJson(api.base, '/commands/recover', {
      method: 'POST', headers: { 'x-workbench-actor': 'agent:model' }, body: { staleMs: 0 },
    })
    assert.equal(asAgent.status, 403)

    // It began an hour ago and was updated a moment ago: an hour's threshold
    // leaves it alone.
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    wb.db.prepare('UPDATE assignment SET started_at = ?, created_at = ? WHERE id = ?')
      .run(hourAgo, hourAgo, assignmentId)
    const fresh = await apiJson(api.base, '/commands/recover', { method: 'POST', body: { staleMs: 60 * 60 * 1000 } })
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body))
    assert.deepEqual(fresh.body.value.recovered, [])
    assert.equal(wb.service.getWorkItem(item.id).assignments.find((a) => a.id === assignmentId).status, 'starting')

    // Nothing has touched it for an hour: it is lost, and a replacement takes over.
    wb.db.prepare('UPDATE assignment SET updated_at = ? WHERE id = ?').run(hourAgo, assignmentId)
    const stale = await apiJson(api.base, '/commands/recover', { method: 'POST', body: { staleMs: 60 * 60 * 1000 } })
    assert.equal(stale.status, 200, JSON.stringify(stale.body))
    assert.equal(stale.body.value.recovered.length, 1)
    assert.equal(stale.body.value.recovered[0].previous, assignmentId)
    assert.equal(wb.service.getWorkItem(item.id).assignments.find((a) => a.id === assignmentId).status, 'lost')
  }, { runtime: inertRuntime() })
})
