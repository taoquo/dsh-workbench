import test from 'node:test'
import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { createHttpHandler } from '../src/adapters/http.js'
import { OWNER_COOKIE, TEST_TOKEN, apiJson, makeTask, makeWorkbench, startApi, stubConnection } from './helpers.js'

/** A GET with a `Host` header of the test's choosing; `fetch` always sends the real one. */
function getWithHost(base, path, host, token = TEST_TOKEN) {
  const url = new URL(`${base}${path}`)
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: 'GET',
      headers: token === null ? { host } : { host, 'x-workbench-token': token },
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { raw += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: raw === '' ? null : JSON.parse(raw) }))
    })
    req.on('error', reject)
    req.end()
  })
}

async function withApi(fn) {
  const wb = makeWorkbench()
  const api = await startApi(wb.service)
  try {
    return await fn({ wb, api })
  } finally {
    await api.close()
    wb.close()
  }
}

test('query routes return the success envelope', async () => {
  await withApi(async ({ wb, api }) => {
    const health = await apiJson(api.base, '/health')
    assert.equal(health.status, 200)
    assert.equal(health.body.ok, true)
    assert.equal(health.body.value.name, 'workbench')

    const item = makeTask(wb.service)
    const list = await apiJson(api.base, '/queries/work-items?status=draft')
    assert.equal(list.body.value.length, 1)
    assert.equal(list.body.value[0].id, item.id)

    const detail = await apiJson(api.base, `/queries/work-item?id=${item.id}`)
    assert.equal(detail.body.value.workItem.title, item.title)
    assert.deepEqual(detail.body.value.nextStatuses, ['ready', 'canceled'])

    const overview = await apiJson(api.base, '/queries/overview')
    assert.equal(overview.body.value.stats.workItems, 1)

    const settings = await apiJson(api.base, '/queries/settings')
    assert.equal(settings.body.value.pluginVersion, 'test')
  })
})

test('errors use the failure envelope with HTTP status matching the code', async () => {
  await withApi(async ({ api }) => {
    const missingId = await apiJson(api.base, '/queries/work-item')
    assert.equal(missingId.status, 400)
    assert.equal(missingId.body.ok, false)
    assert.equal(missingId.body.error.code, 'VALIDATION')

    const unknown = await apiJson(api.base, '/queries/nope')
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.error.code, 'NOT_FOUND')

    const notFound = await apiJson(api.base, '/queries/work-item?id=wi_missing')
    assert.equal(notFound.status, 404)
    assert.equal(notFound.body.error.code, 'NOT_FOUND')
  })
})

test('commands round-trip and enforce revision CAS over HTTP', async () => {
  await withApi(async ({ api }) => {
    const created = await apiJson(api.base, '/commands/create-work-item', {
      method: 'POST',
      body: {
        title: 'Ship the workbench slice',
        objective: 'A reviewer can create, verify, and complete a task from the UI.',
        acceptanceCriteria: ['The task reaches completed in the UI'],
      },
    })
    assert.equal(created.status, 200)
    const item = created.body.value
    assert.equal(item.status, 'draft')

    const ready = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'ready', expectedRevision: item.revision },
    })
    assert.equal(ready.status, 200)
    assert.equal(ready.body.value.revision, item.revision + 1)

    const stale = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'queued', expectedRevision: item.revision },
    })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.error.code, 'CONFLICT')
    assert.equal(stale.body.error.details.actualRevision, 2)

    const illegal = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      body: { id: item.id, to: 'completed', expectedRevision: 2 },
    })
    assert.equal(illegal.status, 409)
    assert.equal(illegal.body.error.code, 'CONFLICT')
  })
})

test('completion over HTTP reports which criteria are unmet', async () => {
  await withApi(async ({ wb, api }) => {
    const item = makeTask(wb.service)
    let revision = item.revision
    for (const to of ['ready', 'queued', 'in_progress', 'awaiting_review']) {
      const step = await apiJson(api.base, '/commands/transition', {
        method: 'POST', body: { id: item.id, to, expectedRevision: revision },
      })
      assert.equal(step.status, 200, `${to}: ${JSON.stringify(step.body)}`)
      revision = step.body.value.revision
    }

    const blocked = await apiJson(api.base, '/commands/transition', {
      method: 'POST', body: { id: item.id, to: 'completed', expectedRevision: revision },
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.error.details.reason, 'unverified_criteria')
    assert.equal(blocked.body.error.details.unmet.length, 2)

    let last
    for (const criterionId of ['ac_1', 'ac_2']) {
      last = await apiJson(api.base, '/commands/verify-criterion', {
        method: 'POST',
        body: { id: item.id, criterionId, status: 'passed', note: `evidence: ${criterionId}`, expectedRevision: revision },
      })
      assert.equal(last.status, 200)
      revision = last.body.value.revision
    }

    // The work item has no run and no primary deliverable, so the second
    // verdict is the last half of the decision and closes it.
    assert.equal(last.body.value.status, 'completed')

    const events = await apiJson(api.base, `/queries/events?id=${item.id}`)
    assert.ok(events.body.value.some((event) => event.type === 'work_item.criterion_verified'))
  })
})

test('content-type, method, and origin guards', async () => {
  await withApi(async ({ api }) => {
    const wrongType = await apiJson(api.base, '/commands/create-project', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"title":"x"}',
    })
    assert.equal(wrongType.status, 400)
    assert.equal(wrongType.body.error.code, 'VALIDATION')

    const crossOrigin = await apiJson(api.base, '/commands/create-project', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      body: { title: 'x' },
    })
    assert.equal(crossOrigin.status, 403)
    assert.equal(crossOrigin.body.error.code, 'FORBIDDEN')

    const badMethod = await apiJson(api.base, '/queries/overview', { method: 'DELETE' })
    assert.equal(badMethod.status, 405)
  })
})

test('oversized bodies are rejected with a JSON error rather than a reset socket', async () => {
  const wb = makeWorkbench()
  const api = await startApi(wb.service, { maxBodyBytes: 128 })
  try {
    const oversized = await apiJson(api.base, '/commands/create-work-item', {
      method: 'POST',
      body: { title: 'x'.repeat(400), objective: 'y' },
    })
    assert.equal(oversized.status, 400)
    assert.equal(oversized.body.error.code, 'VALIDATION')
    assert.match(oversized.body.error.message, /exceeds 128 bytes/)
  } finally {
    await api.close()
    wb.close()
  }
})

test('malformed JSON is a validation error', async () => {
  await withApi(async ({ api }) => {
    const malformed = await apiJson(api.base, '/commands/create-project', {
      method: 'POST', body: '{"title":',
    })
    assert.equal(malformed.status, 400)
    assert.equal(malformed.body.error.code, 'VALIDATION')
  })
})

test('triggers and wakeups are reachable over HTTP, and a webhook fires one task', async () => {
  await withApi(async ({ api }) => {
    const created = await apiJson(api.base, '/commands/create-trigger', {
      method: 'POST',
      body: {
        name: 'Incoming report',
        kind: 'webhook',
        template: {
          title: 'Triage the incoming report',
          objective: 'Read the report and list the exceptions',
          acceptanceCriteria: ['exceptions are listed'],
        },
      },
    })
    assert.equal(created.status, 200)
    const trigger = created.body.value
    assert.equal(trigger.kind, 'webhook')

    const list = await apiJson(api.base, '/queries/triggers')
    assert.equal(list.body.value.length, 1)

    const fired = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST',
      body: { id: trigger.id, dedupeKey: 'upstream-1' },
    })
    assert.equal(fired.status, 200)
    assert.equal(fired.body.value.deduped, false)
    assert.equal(fired.body.value.workItem.title, 'Triage the incoming report')

    const again = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST',
      body: { id: trigger.id, dedupeKey: 'upstream-1' },
    })
    assert.equal(again.body.value.deduped, true)

    const wakeups = await apiJson(api.base, '/queries/wakeups')
    assert.equal(wakeups.status, 200)
    assert.ok(wakeups.body.value.rules.some((rule) => rule.id === 'review-overdue'))
  })
})

test('a page size that is not a positive integer is a client error, never a full table', async () => {
  await withApi(async ({ wb, api }) => {
    const item = makeTask(wb.service)
    const queued = makeTask(wb.service, { status: 'ready', type: 'research' })
    wb.service.transition({ id: queued.id, to: 'queued', expectedRevision: queued.revision })
    const started = wb.service.startRun({ workItemId: queued.id, workflowId: 'research' }, 'human:local')
    for (const path of [
      `/queries/plans?id=${item.id}`,
      `/queries/events?id=${item.id}`,
      `/queries/verifications?id=${item.id}`,
      `/queries/approvals`,
      `/queries/outbox`,
      `/queries/activity?runId=${started.run.id}`,
    ]) {
      const join = path.includes('?') ? '&' : '?'
      const negative = await apiJson(api.base, `${path}${join}limit=-1`)
      assert.equal(negative.status, 400, `${path} limit=-1`)
      assert.equal(negative.body.error.code, 'VALIDATION', path)
      const text = await apiJson(api.base, `${path}${join}limit=abc`)
      assert.equal(text.status, 400, `${path} limit=abc`)
      assert.equal(text.body.error.code, 'VALIDATION', path)
      const fractional = await apiJson(api.base, `${path}${join}limit=1.5`)
      assert.equal(fractional.status, 400, `${path} limit=1.5`)
      const absent = await apiJson(api.base, path)
      assert.equal(absent.status, 200, `${path} without a limit uses the default`)
      const capped = await apiJson(api.base, `${path}${join}limit=100000`)
      assert.equal(capped.status, 200, `${path} limit=100000 is capped, not rejected`)
    }
    const badCursor = await apiJson(api.base, `/queries/activity?runId=${started.run.id}&after=abc`)
    assert.equal(badCursor.status, 400)
    const list = await apiJson(api.base, '/queries/work-items?limit=-1')
    assert.equal(list.status, 400)
    const dispatch = await apiJson(api.base, '/commands/dispatch', { method: 'POST', body: { limit: -1 } })
    assert.equal(dispatch.status, 400)
  })
})

test('an id with whitespace or a missing id is a validation error, not a lookup', async () => {
  await withApi(async ({ wb, api }) => {
    const item = makeTask(wb.service)
    for (const path of [
      '/queries/work-item',
      '/queries/events',
      '/queries/verifications',
      '/queries/plans',
      '/queries/runs',
      '/queries/route',
      '/queries/project',
      '/queries/activity',
      '/queries/run',
    ]) {
      const missing = await apiJson(api.base, path)
      assert.equal(missing.status, 400, `${path} without an id`)
      assert.equal(missing.body.error.code, 'VALIDATION', path)
      const spaced = await apiJson(api.base, `${path}?id=${encodeURIComponent(`${item.id} or 1=1`)}`)
      assert.equal(spaced.status, 400, `${path} with whitespace in the id`)
      assert.equal(spaced.body.error.code, 'VALIDATION', path)
    }
    for (const path of ['/queries/commands', '/queries/trigger-runs', '/queries/artifact', '/queries/run-workspace', '/queries/review-comments']) {
      const spaced = await apiJson(api.base, `${path}?id=${encodeURIComponent('x y')}&runId=${encodeURIComponent('x y')}&artifactId=${encodeURIComponent('x y')}`)
      assert.equal(spaced.status, 400, `${path} with whitespace in the id`)
      assert.equal(spaced.body.error.code, 'VALIDATION', path)
    }
    const ok = await apiJson(api.base, `/queries/work-item?id=${item.id}`)
    assert.equal(ok.status, 200)
  })
})

const BRIEF = {
  title: 'Ship the workbench slice',
  objective: 'A reviewer can create, verify, and complete a task from the UI.',
  acceptanceCriteria: ['The task reaches completed in the UI'],
}

const TRIGGER_TEMPLATE = {
  title: 'Nightly check',
  objective: 'The check ran and its result is recorded.',
  acceptanceCriteria: ['The result is recorded'],
}

test('with the host connection service, only an admitted owner reaches the API', async () => {
  const wb = makeWorkbench()
  const api = await startApi(wb.service, { connection: stubConnection() })
  try {
    const anon = await apiJson(api.base, '/queries/overview')
    assert.equal(anon.status, 401)
    assert.equal(anon.body.error.code, 'UNAUTHORIZED')

    // The header that used to be the human credential is just a string now.
    const forged = await apiJson(api.base, '/commands/create-work-item', {
      method: 'POST',
      headers: { 'x-workbench-actor': 'human:local' },
      body: BRIEF,
    })
    assert.equal(forged.status, 401)
    const forgedWrite = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      headers: { 'x-workbench-actor': 'human:local', cookie: 'dsh-auth-test=forged' },
      body: { id: 'wi_x', to: 'ready' },
    })
    assert.equal(forgedWrite.status, 401)
    assert.equal(wb.service.listWorkItems({}).length, 0)

    // Liveness needs no session.
    const health = await apiJson(api.base, '/health')
    assert.equal(health.status, 200)

    const owner = await apiJson(api.base, '/queries/overview', { headers: { cookie: OWNER_COOKIE } })
    assert.equal(owner.status, 200)
    const created = await apiJson(api.base, '/commands/create-work-item', {
      method: 'POST',
      headers: { cookie: OWNER_COOKIE, 'x-workbench-actor': 'agent:model' },
      body: BRIEF,
    })
    assert.equal(created.status, 200)
    // The admitted Peer decides who acts; the header does not label the actor.
    const events = wb.service.listEvents(created.body.value.id)
    assert.equal(events.at(-1).actor, 'human:local')
  } finally {
    await api.close()
    wb.close()
  }
})

test('a peer that is not the owner, a fence failure and a broken host are each refused', async () => {
  for (const [admit, status, code] of [
    [() => ({ peer: { id: 'peer_guest', principal: { kind: 'guest' } } }), 403, 'FORBIDDEN'],
    [() => ({ rejection: 403 }), 403, 'FORBIDDEN'],
    [() => { throw new Error('connection is down') }, 503, 'UNAVAILABLE'],
    [() => ({ nothing: true }), 403, 'FORBIDDEN'],
  ]) {
    const wb = makeWorkbench()
    const api = await startApi(wb.service, { connection: stubConnection(admit) })
    try {
      const response = await apiJson(api.base, '/queries/overview', { headers: { cookie: OWNER_COOKIE } })
      assert.equal(response.status, status)
      assert.equal(response.body.error.code, code)
      const health = await apiJson(api.base, '/health')
      assert.equal(health.status, 200, 'liveness survives a host that cannot admit')
    } finally {
      await api.close()
      wb.close()
    }
  }
})

test('the webhook is the one write an unadmitted caller may make, and only with the trigger secret', async () => {
  const wb = makeWorkbench()
  const api = await startApi(wb.service, { connection: stubConnection() })
  try {
    const open = wb.service.createTrigger(
      { name: 'open', kind: 'webhook', template: TRIGGER_TEMPLATE }, 'human:local',
    )
    const guarded = wb.service.createTrigger(
      { name: 'guarded', kind: 'webhook', template: TRIGGER_TEMPLATE, secret: '{{SECRET_8k9ddq7v}}' }, 'human:local',
    )
    assert.equal(open.hasSecret, false)
    assert.equal(guarded.hasSecret, true)
    assert.equal('secret' in guarded, false, 'the secret is never read back')
    assert.equal('secretHash' in guarded, false)
    const stored = wb.db.prepare('SELECT secret_hash FROM automation_trigger WHERE id = ?').get(guarded.id)
    assert.match(stored.secret_hash, /^[0-9a-f]{64}$/)
    assert.notEqual(stored.secret_hash, '{{SECRET_8k9ddq7v}}')
    assert.equal(wb.service.listTriggers().every((trigger) => trigger.hasSecret === (trigger.id === guarded.id)), true)

    // No secret: only the panel may fire it.
    const anon = await apiJson(api.base, '/hooks/trigger', { method: 'POST', body: { id: open.id } })
    assert.equal(anon.status, 401)
    const fromPanel = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST', headers: { cookie: OWNER_COOKIE }, body: { id: open.id },
    })
    assert.equal(fromPanel.status, 200)
    assert.equal(fromPanel.body.value.source, 'manual')

    // With a secret: the header is the credential, and a wrong one says nothing.
    for (const headers of [{}, { 'x-workbench-trigger-secret': 'nope' }, { 'x-workbench-trigger-secret': '{{SECRET_8k9ddq7v}}x' }]) {
      const refused = await apiJson(api.base, '/hooks/trigger', { method: 'POST', headers, body: { id: guarded.id } })
      assert.equal(refused.status, 401, JSON.stringify(headers))
      assert.equal(refused.body.error.code, 'UNAUTHORIZED')
    }
    const unknown = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST', headers: { 'x-workbench-trigger-secret': '{{SECRET_8k9ddq7v}}' }, body: { id: 'trg_missing' },
    })
    assert.equal(unknown.status, 401, 'an unknown trigger answers like a wrong secret')

    const fired = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST',
      headers: { 'x-workbench-trigger-secret': '{{SECRET_8k9ddq7v}}' },
      body: { id: guarded.id, dedupeKey: 'evt-1' },
    })
    assert.equal(fired.status, 200, JSON.stringify(fired.body))
    assert.equal(fired.body.value.source, 'webhook')
    assert.equal(fired.body.value.workItem.title, TRIGGER_TEMPLATE.title)
    const events = wb.service.listEvents(fired.body.value.workItem.id)
    assert.equal(events.at(-1).actor, 'system:trigger')

    // Removing the secret closes the webhook again; leaving it out keeps it.
    assert.equal(wb.service.updateTrigger({ id: guarded.id, name: 'renamed' }, 'human:local').hasSecret, true)
    assert.equal(wb.service.updateTrigger({ id: guarded.id, secret: null }, 'human:local').hasSecret, false)
    const afterRemoval = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST', headers: { 'x-workbench-trigger-secret': '{{SECRET_8k9ddq7v}}' }, body: { id: guarded.id },
    })
    assert.equal(afterRemoval.status, 401)
  } finally {
    await api.close()
    wb.close()
  }
})

test('without a connection service or a token of its own the API refuses everyone but the health check', async () => {
  const wb = makeWorkbench()
  const api = await startApi(wb.service, { token: null })
  try {
    const item = makeTask(wb.service)
    const refused = await apiJson(api.base, `/queries/work-item?id=${item.id}`, { token: null })
    assert.equal(refused.status, 503)
    assert.equal(refused.body.error.code, 'UNAVAILABLE')
    assert.equal((await apiJson(api.base, '/health', { token: null })).status, 200)
  } finally {
    await api.close()
    wb.close()
  }
})

test('a host whose service lookup answers undefined has no connection service either', async () => {
  // A real host answers `ctx.get('connection')` with undefined when it has no
  // such service, and the plugin hands that answer to the handler as it is.
  // The fallback has to take it: reading `admit` off undefined threw, and
  // every route, the health check included, answered 500.
  const wb = makeWorkbench()
  const api = await startApi(wb.service, { getConnection: () => undefined })
  try {
    const item = makeTask(wb.service)
    const health = await apiJson(api.base, '/health', { token: null })
    assert.equal(health.status, 200, JSON.stringify(health.body))
    const noToken = await getWithHost(api.base, `/queries/work-item?id=${item.id}`, '127.0.0.1:3080', null)
    assert.equal(noToken.status, 401, JSON.stringify(noToken.body))
    assert.equal(noToken.body.error.code, 'TOKEN_REQUIRED')
    const ok = await apiJson(api.base, `/queries/work-item?id=${item.id}`)
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
    assert.equal(ok.body.value.workItem.id, item.id)
  } finally {
    await api.close()
    wb.close()
  }
})

test('without a connection service the fence is the loopback interface, the same-origin rule and the workbench token', async () => {
  await withApi(async ({ wb, api }) => {
    const item = makeTask(wb.service)

    for (const host of ['workbench.example.com', '192.168.1.10:3080', '10.0.0.5', 'dsh.internal:3080']) {
      const foreign = await getWithHost(api.base, `/queries/work-item?id=${item.id}`, host)
      assert.equal(foreign.status, 403, host)
      assert.equal(foreign.body.error.code, 'FORBIDDEN', host)
    }
    const foreignWrite = await getWithHost(api.base, '/queries/overview', 'workbench.example.com')
    assert.equal(foreignWrite.status, 403)

    const crossOrigin = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      headers: { origin: 'http://workbench.example.com' },
      body: { id: item.id, to: 'ready', expectedRevision: item.revision },
    })
    assert.equal(crossOrigin.status, 403)

    for (const host of ['127.0.0.1:3080', 'localhost:3080', '[::1]:3080', '127.5.6.7']) {
      const ok = await getWithHost(api.base, `/queries/work-item?id=${item.id}`, host)
      assert.equal(ok.status, 200, host)
    }

    // A command a stage ran in its worktree is a loopback client like any
    // other. Without the token it reads nothing and changes nothing.
    const noToken = await getWithHost(api.base, `/queries/work-item?id=${item.id}`, '127.0.0.1:3080', null)
    assert.equal(noToken.status, 401)
    assert.equal(noToken.body.error.code, 'TOKEN_REQUIRED')
    const wrongToken = await apiJson(api.base, '/commands/transition', {
      method: 'POST',
      token: 'not-the-token',
      body: { id: item.id, to: 'ready', expectedRevision: item.revision },
    })
    assert.equal(wrongToken.status, 401)
    assert.equal(wrongToken.body.error.code, 'TOKEN_REQUIRED')
    assert.equal(wb.service.getWorkItem(item.id).workItem.status, 'draft', 'the refused command changed nothing')
    // A foreign host is refused before the token is even looked at.
    const foreignNoToken = await getWithHost(api.base, '/queries/overview', 'workbench.example.com', null)
    assert.equal(foreignNoToken.status, 403)

    // The two routes a caller without the token may reach are unchanged: the
    // health check, and a webhook that presents its trigger's own secret.
    assert.equal((await apiJson(api.base, '/health', { token: null })).status, 200)
    const guarded = wb.service.createTrigger(
      { name: 'guarded', kind: 'webhook', template: TRIGGER_TEMPLATE, secret: '{{SECRET_8k9ddq7v}}' }, 'human:local',
    )
    const noSecret = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST', token: null, body: { id: guarded.id },
    })
    assert.equal(noSecret.status, 401)
    assert.equal(noSecret.body.error.code, 'UNAUTHORIZED')
    const fired = await apiJson(api.base, '/hooks/trigger', {
      method: 'POST',
      token: null,
      headers: { 'x-workbench-trigger-secret': '{{SECRET_8k9ddq7v}}' },
      body: { id: guarded.id },
    })
    assert.equal(fired.status, 200, JSON.stringify(fired.body))
    assert.equal(fired.body.value.source, 'webhook')

    // The old header rule still applies here, and still cannot certify a criterion.
    const asAgent = await apiJson(api.base, '/commands/verify-criterion', {
      method: 'POST',
      headers: { 'x-workbench-actor': 'agent:model' },
      body: { id: item.id, criterionId: 'ac_1', status: 'passed', expectedRevision: item.revision },
    })
    assert.equal(asAgent.status, 200)
    assert.equal(asAgent.body.value.acceptanceCriteria[0].status, 'inconclusive')
  })
})

test('the loopback fence reads the peer address, not only the Host header a caller wrote', async () => {
  await withApi(async ({ wb }) => {
    const item = makeTask(wb.service)
    const handler = createHttpHandler(wb.service, { token: TEST_TOKEN })
    // A request that arrived on a socket from another machine: the handler is
    // given the socket, so the peer address is the one thing the caller could
    // not write into the request.
    const call = (remoteAddress, host = 'localhost:3080') => new Promise((resolve, reject) => {
      const res = {
        status: null,
        writeHead(status) { res.status = status },
        end(payload) { resolve({ status: res.status, body: payload === undefined ? null : JSON.parse(payload) }) },
      }
      handler({
        method: 'GET',
        url: `/workbench/api/queries/work-item?id=${item.id}`,
        headers: { host, 'x-workbench-token': TEST_TOKEN },
        socket: { remoteAddress },
      }, res).catch(reject)
    })

    for (const address of ['203.0.113.7', '192.168.1.10', '2001:db8::1', '127.999.999.999', undefined]) {
      const forged = await call(address)
      assert.equal(forged.status, 403, String(address))
      assert.equal(forged.body.error.code, 'FORBIDDEN', String(address))
    }
    for (const address of ['127.0.0.1', '127.5.6.7', '::1', '::ffff:127.0.0.1']) {
      const ok = await call(address)
      assert.equal(ok.status, 200, address)
      assert.equal(ok.body.value.workItem.id, item.id)
    }
    // A tunnel on this machine: the peer is loopback, the Host is the public name.
    assert.equal((await call('127.0.0.1', 'workbench.example.com')).status, 403)
  })
})
