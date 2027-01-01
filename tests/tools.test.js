import test from 'node:test'
import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerTools } from '../src/adapters/tools.js'
import { createPublicWebFetcher } from '../src/adapters/web-fetch.js'
import { withWorkbench, readyItem } from './fixtures.js'
import { tempDir } from './helpers.js'

const TOOL_NAMES = [
  'workbench_create_task',
  'workbench_list_tasks',
  'workbench_update_status',
  'workbench_verify_criterion',
  'workbench_start_run',
  'workbench_run_status',
  'workbench_record_verification',
  'workbench_file_info',
  'workbench_web_search',
  'workbench_web_fetch',
]

/** The only fields `workbench_create_task` may hand to the service. */
const CREATE_WHITELIST = [
  'title', 'objective', 'type', 'priority', 'autonomy', 'projectId',
  'scope', 'exclusions', 'acceptanceCriteria', 'status',
]

function fakeCtx() {
  const registered = []
  const warnings = []
  return {
    registered,
    warnings,
    logger: { warn: (message) => warnings.push(message) },
    tools: { register: (tool) => { registered.push(tool); return () => {} } },
  }
}

const toolOf = (ctx, name) => ctx.registered.find((tool) => tool.name === name)

/** A work item shaped the way the tools read one. */
function fakeItem(overrides = {}) {
  return {
    id: 'wi_1',
    title: 'Probe the runtime',
    status: 'draft',
    type: 'engineering',
    priority: 'normal',
    revision: 1,
    projectId: 'prj_1',
    acceptanceCriteria: [{ id: 'ac_1', description: 'one', required: true, status: 'pending' }],
    ...overrides,
  }
}

/** A service that records what a tool asked it to do. */
function recordingService({ drafting = false } = {}) {
  const calls = []
  const record = (method, result) => (args, actor) => {
    calls.push({ method, args, actor })
    return result
  }
  const service = {
    createWorkItem: record('createWorkItem', fakeItem()),
    listWorkItems: record('listWorkItems', [fakeItem()]),
    transition: record('transition', fakeItem({ status: 'ready', revision: 2 })),
    verifyCriterion: record('verifyCriterion', fakeItem()),
    startRun: record('startRun', {
      run: { id: 'run_1', definitionId: 'feature', routeReason: 'type:engineering' },
      stage: { id: 'plan' },
      assignment: { id: 'asg_1' },
      item: fakeItem({ status: 'in_progress', revision: 3 }),
    }),
    routeWorkItem: record('routeWorkItem', { workflowId: 'feature', reason: 'type:engineering' }),
    listWorkflows: record('listWorkflows', [{ id: 'feature' }]),
    listRunsForItem: record('listRunsForItem', []),
    runtimeInfo: record('runtimeInfo', { selected: 'local' }),
    recordVerification: record('recordVerification', { id: 'ver_1' }),
  }
  if (drafting) {
    service.createWorkItemDrafting = record('createWorkItemDrafting', fakeItem())
  }
  return { service, calls }
}

test('all ten model tools are registered, each with a schema and a renderer', () => {
  const ctx = fakeCtx()
  const names = registerTools(ctx, {}, { getWeb: () => undefined })
  assert.deepEqual([...names].sort(), [...TOOL_NAMES].sort())
  assert.deepEqual(ctx.registered.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort())
  for (const tool of ctx.registered) {
    assert.equal(typeof tool.description, 'string', `${tool.name} has no description`)
    assert.ok(tool.description.length > 0, `${tool.name} has an empty description`)
    assert.equal(tool.parameters?.type, 'object', `${tool.name} has no object schema`)
    assert.equal(typeof tool.execute, 'function', `${tool.name} has no execute`)
    assert.equal(typeof tool.output?.render, 'function', `${tool.name} has no output renderer`)
  }
  const rendered = toolOf(ctx, 'workbench_list_tasks').output.render({}, { count: 0, items: [] })
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /"count": 0/)
})

test('a tool the host refuses to register is reported, not fatal', () => {
  const ctx = fakeCtx()
  const register = ctx.tools.register
  ctx.tools.register = (tool) => {
    if (tool.name === 'workbench_web_fetch') throw new Error('duplicate tool')
    return register(tool)
  }
  const names = registerTools(ctx, {}, { getWeb: () => undefined })
  assert.equal(names.length, TOOL_NAMES.length, 'the bundle still reports what it built')
  assert.equal(ctx.registered.length, TOOL_NAMES.length - 1)
  assert.equal(ctx.warnings.length, 1)
  assert.match(ctx.warnings[0], /failed to register tool workbench_web_fetch: duplicate tool/)
})

test('workbench_create_task declares status and forwards only the fields it declares', async () => {
  const ctx = fakeCtx()
  const { service, calls } = recordingService({ drafting: true })
  registerTools(ctx, service, { getWeb: () => undefined })
  const create = toolOf(ctx, 'workbench_create_task')

  assert.ok(create.parameters.properties.status, 'status must be declared in the schema')
  assert.deepEqual([...create.parameters.properties.status.enum].sort(), ['draft', 'ready'])

  const args = {
    title: 'Probe the runtime',
    objective: 'Every probe is recorded',
    type: 'engineering',
    priority: 'high',
    autonomy: 'assisted',
    projectId: 'prj_1',
    scope: ['src/'],
    exclusions: ['docs/'],
    acceptanceCriteria: ['one'],
    status: 'ready',
    // Everything below is not the model's to set.
    mounts: ['/Users/you/.ssh'],
    dueAt: '2026-12-31T00:00:00.000Z',
    createdBy: 'human:local',
    id: 'wi_forged',
  }
  const summary = await create.execute(args)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'createWorkItemDrafting')
  assert.equal(calls[0].actor, 'agent')
  const forwarded = calls[0].args
  for (const key of CREATE_WHITELIST) {
    assert.deepEqual(forwarded[key], args[key], `${key} must be forwarded`)
  }
  assert.equal('mounts' in forwarded, false, 'a model may not mount a path')
  assert.equal('dueAt' in forwarded, false)
  assert.equal('createdBy' in forwarded, false)
  assert.equal('id' in forwarded, false)
  for (const key of Object.keys(forwarded)) {
    assert.ok(CREATE_WHITELIST.includes(key), `${key} is not a declared field`)
  }
  assert.deepEqual(summary, {
    id: 'wi_1',
    title: 'Probe the runtime',
    status: 'draft',
    type: 'engineering',
    priority: 'normal',
    revision: 1,
    projectId: 'prj_1',
    acceptance: [{ id: 'ac_1', description: 'one', required: true, status: 'pending' }],
  })
})

test('workbench_create_task creates a task as an agent, not as a person', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const create = toolOf(ctx, 'workbench_create_task')

    const summary = await create.execute({
      title: 'Probe the DSH runtime surface',
      objective: 'Every probe is recorded with a pass or fail',
      acceptanceCriteria: ['The report lists every probe'],
    })
    assert.equal(summary.status, 'draft')
    assert.equal(summary.acceptance.length, 1)
    assert.equal(summary.acceptance[0].status, 'pending')

    const detail = service.getWorkItem(summary.id)
    assert.equal(detail.workItem.createdBy, 'agent')
    assert.ok(detail.events.some((event) => event.actor === 'agent'))
  })
})

test('workbench_list_tasks filters, clamps its limit and summarises every row', async () => {
  const ctx = fakeCtx()
  const { service, calls } = recordingService()
  registerTools(ctx, service, { getWeb: () => undefined })
  const list = toolOf(ctx, 'workbench_list_tasks')

  const all = await list.execute({})
  assert.equal(all.count, 1)
  assert.equal(all.items[0].id, 'wi_1')
  assert.deepEqual(calls.at(-1).args, { status: 'all', projectId: undefined, limit: 20 })

  await list.execute({ status: 'ready', projectId: 'prj_2', limit: 500 })
  assert.deepEqual(calls.at(-1).args, { status: 'ready', projectId: 'prj_2', limit: 100 })

  await list.execute({ limit: 7 })
  assert.equal(calls.at(-1).args.limit, 7)
  assert.deepEqual(
    Object.keys(list.parameters.properties.status.enum).length > 0,
    true,
    'the status filter is an enum',
  )
})

test('workbench_update_status offers only the statuses an agent may set', () => {
  const ctx = fakeCtx()
  registerTools(ctx, {}, { getWeb: () => undefined })
  const update = toolOf(ctx, 'workbench_update_status')
  assert.deepEqual(
    [...update.parameters.properties.to.enum].sort(),
    ['awaiting_input', 'blocked', 'draft', 'ready'],
  )
})

test('workbench_update_status moves a task with its revision and refuses a stale one', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const update = toolOf(ctx, 'workbench_update_status')
    const item = readyItem(service, { status: 'draft' })

    const moved = await update.execute({
      id: item.id, to: 'ready', expectedRevision: item.revision, reason: 'shaped',
    })
    assert.equal(moved.status, 'ready')
    assert.equal(moved.revision, item.revision + 1)

    await assert.rejects(
      () => update.execute({ id: item.id, to: 'blocked', expectedRevision: item.revision }),
      (error) => error.code === 'CONFLICT',
    )
  })
})

test('workbench_update_status cannot queue, cancel or archive a task', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const update = toolOf(ctx, 'workbench_update_status')
    const item = readyItem(service)

    for (const to of ['queued', 'in_progress', 'awaiting_review', 'completed', 'canceled', 'archived']) {
      await assert.rejects(
        () => update.execute({ id: item.id, to, expectedRevision: item.revision }),
        (error) => ['FORBIDDEN', 'VALIDATION', 'CONFLICT'].includes(error.code),
        `an agent must not move a task to ${to}`,
      )
      assert.equal(service.getWorkItem(item.id).workItem.status, 'ready', `${to} changed the status`)
    }
  })
})

test('an agent verdict of passed is stored as inconclusive evidence', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const verify = toolOf(ctx, 'workbench_verify_criterion')
    const item = readyItem(service)

    assert.deepEqual(
      [...verify.parameters.properties.status.enum].sort(),
      ['failed', 'inconclusive', 'passed', 'skipped'],
    )
    const summary = await verify.execute({
      id: item.id,
      criterionId: 'ac_1',
      status: 'passed',
      note: 'npm test -> 366 passing',
      expectedRevision: item.revision,
    })
    assert.equal(summary.acceptance[0].status, 'inconclusive')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.acceptanceCriteria[0].status, 'inconclusive')
    assert.match(detail.workItem.acceptanceCriteria[0].verifiedBy, /^agent/)
    assert.doesNotMatch(detail.workItem.acceptanceCriteria[0].verifiedBy, /^human:/)
    // The task cannot complete on an agent verdict.
    assert.throws(
      () => service.transition(
        { id: item.id, to: 'completed', expectedRevision: summary.revision },
        'human:local',
      ),
      (error) => error.code === 'CONFLICT',
    )
  })
})

test('workbench_start_run starts the routed workflow and never completes the task', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const start = toolOf(ctx, 'workbench_start_run')
    const item = readyItem(service)
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })

    const started = await start.execute({ workItemId: item.id })
    assert.equal(started.runId.startsWith('run_'), true)
    assert.equal(started.definitionId, 'feature')
    assert.equal(started.routeReason, 'type:engineering')
    assert.equal(started.itemStatus, 'in_progress')
    assert.notEqual(started.itemStatus, 'completed')

    // A second start while the run is live is a conflict, not a second run.
    await assert.rejects(
      () => start.execute({ workItemId: item.id }),
      (error) => error.code === 'CONFLICT',
    )
    assert.equal(service.getWorkItem(item.id).runs.length, 1)
  })
})

test('workbench_run_status reads the route, the runs and the runtime without writing', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const status = toolOf(ctx, 'workbench_run_status')
    const item = readyItem(service)
    const before = service.getWorkItem(item.id).workItem.revision

    const result = await status.execute({ workItemId: item.id })
    assert.deepEqual(Object.keys(result).sort(), ['route', 'runs', 'runtime', 'workflows'])
    assert.equal(result.route.workflowId, 'feature')
    assert.equal(result.workflows.length, 7)
    assert.equal(result.runs.length, 0)
    assert.equal(result.runtime.selected, 'local')
    assert.equal(service.getWorkItem(item.id).workItem.revision, before)
  })
})

test('workbench_record_verification records evidence without deciding the criterion', async () => {
  await withWorkbench(async ({ service }) => {
    const ctx = fakeCtx()
    registerTools(ctx, service, { getWeb: () => undefined })
    const record = toolOf(ctx, 'workbench_record_verification')
    const item = readyItem(service)

    const recorded = await record.execute({
      workItemId: item.id,
      criterionId: 'ac_1',
      status: 'passed',
      summary: 'the command exited 0',
      evidence: ['npm test'],
    })
    assert.ok(recorded.verification.id)
    assert.equal(recorded.downgraded, true, 'an agent verdict of passed is evidence only')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.verifications.length, 1)
    assert.equal(detail.verifications[0].verifier, 'agent')
    assert.equal(detail.verifications[0].status, 'inconclusive')
    assert.equal(detail.workItem.acceptanceCriteria[0].status, 'pending')
  })
})

test('file info reports size and time for files and directories, never content', async () => {
  const dir = tempDir('wb-file-info-')
  try {
    const file = join(dir, 'sample.mp4')
    await writeFile(file, Buffer.alloc(1234, 7))
    const ctx = fakeCtx()
    registerTools(ctx, {}, { getWeb: () => undefined })
    const tool = ctx.registered.find((entry) => entry.name === 'workbench_file_info')

    const result = await tool.execute({ paths: [file, dir, join(dir, 'missing.mp4')] })
    assert.equal(result.count, 3)
    assert.equal(result.entries[0].kind, 'file')
    assert.equal(result.entries[0].size, 1234)
    assert.match(result.entries[0].modifiedAt, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(result.entries[0].content, undefined, 'metadata only')
    assert.equal(result.entries[1].kind, 'directory')
    assert.equal(result.entries[1].size, null)
    assert.equal(result.entries[2].error, 'not found')

    const relative = await tool.execute({ path: 'relative/file.mp4' })
    assert.match(relative.entries[0].error, /absolute or start with ~/)
    await assert.rejects(() => tool.execute({}), /provide path or paths/)
    await assert.rejects(() => tool.execute({ paths: Array.from({ length: 51 }, (_, i) => `/tmp/${i}`) }), /at most 50 paths/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the web tools are registered and normalize search and fetch results', async () => {
  const ctx = fakeCtx()
  const names = registerTools(ctx, {}, {
    getWeb: () => ({
      async search({ maxResults }) {
        assert.equal(maxResults, 5)
        return {
          content: 'one summary',
          truncated: false,
          sources: [{
            url: 'https://example.com/gold',
            title: 'Gold quote',
            summary: 'spot 4000 USD/oz',
            publishedAt: '2026-11-21T10:00:00Z',
          }],
        }
      },
    }),
    fetchPage: async (url) => ({
      url,
      statusCode: 200,
      body: { kind: 'html', content: '<html><script>evil()</script><h1>Gold</h1><p>4000 USD</p></html>' },
      truncated: false,
    }),
  })

  assert.ok(names.includes('workbench_web_search'))
  assert.ok(names.includes('workbench_web_fetch'))

  const search = ctx.registered.find((tool) => tool.name === 'workbench_web_search')
  const found = await search.execute({ query: 'gold price' })
  assert.equal(found.sources[0].url, 'https://example.com/gold')
  assert.equal(found.sources[0].snippet, 'spot 4000 USD/oz')

  const fetch = ctx.registered.find((tool) => tool.name === 'workbench_web_fetch')
  const page = await fetch.execute({ url: 'https://example.com/gold' })
  assert.deepEqual(page, {
    url: 'https://example.com/gold',
    statusCode: 200,
    kind: 'html',
    truncated: false,
    content: 'Gold 4000 USD',
  })
})

test('web search keeps the source count inside the documented bounds', async () => {
  const seen = []
  const ctx = fakeCtx()
  registerTools(ctx, {}, {
    getWeb: () => ({
      async search({ maxResults }) {
        seen.push(maxResults)
        return { content: '', truncated: false, sources: [] }
      },
    }),
  })
  const search = toolOf(ctx, 'workbench_web_search')
  await search.execute({ query: 'gold', maxResults: 99 })
  await search.execute({ query: 'gold', maxResults: 0 })
  await search.execute({ query: 'gold', maxResults: 'many' })
  assert.deepEqual(seen, [10, 5, 5])
})

test('web search says why it cannot run when the host has no web seam; fetching needs none', async () => {
  const ctx = fakeCtx()
  registerTools(ctx, {}, {
    getWeb: () => undefined,
    fetchPage: async (url) => ({ url, statusCode: 200, body: { kind: 'text', content: 'ok' }, truncated: false }),
  })
  const search = ctx.registered.find((tool) => tool.name === 'workbench_web_search')
  await assert.rejects(() => search.execute({ query: 'gold' }), /no web search capability/)
  // The page is fetched by the plugin itself, so that the address it connects
  // to is the one that was checked. The host's fetcher is not involved.
  const fetch = ctx.registered.find((tool) => tool.name === 'workbench_web_fetch')
  assert.equal((await fetch.execute({ url: 'https://example.com/gold' })).content, 'ok')
})

test('web fetch refuses a non-http scheme and every address that is not the public web', async () => {
  const asked = []
  const ctx = fakeCtx()
  registerTools(ctx, {}, {
    getWeb: () => undefined,
    // The real fetcher, with a resolver that answers from a table. Nothing
    // that is refused gets as far as a connection, so nothing is fetched.
    fetchPage: createPublicWebFetcher({
      lookup: async (host) => {
        asked.push(host)
        if (host === 'rebind.test') return [{ address: '127.0.0.1', family: 4 }]
        if (host === 'gone.test') throw new Error('getaddrinfo ENOTFOUND')
        return [{ address: '93.184.216.34', family: 4 }]
      },
    }),
  })
  const fetch = toolOf(ctx, 'workbench_web_fetch')

  // A scheme that is not http(s) is refused before any name is resolved.
  await assert.rejects(() => fetch.execute({ url: 'file:///etc/passwd' }), /http\(s\)/)
  await assert.rejects(() => fetch.execute({ url: 'http://user:secret@example.com/' }), /credentials/)
  await assert.rejects(() => fetch.execute({ url: 'http://example.com:8080/' }), /port 8080/)

  // Loopback, private, link-local and localhost names never reach a
  // connection: a stage could otherwise read another task's deliverable off
  // the local API.
  const blocked = [
    'http://127.0.0.1:3080/workbench/api/queries/overview',
    'http://localhost:3080/workbench/api/queries/overview',
    'http://[::1]:3080/workbench/api/queries/overview',
    'http://0.0.0.0:3080/',
    'http://10.1.2.3/',
    'http://192.168.1.10/',
    'http://172.16.0.5/',
    'http://169.254.169.254/latest/meta-data/',
  ]
  for (const url of blocked) {
    await assert.rejects(() => fetch.execute({ url }), `web fetch must refuse ${url}`)
  }

  // A name is decided by what it resolves to, and a name that cannot be
  // resolved is not known to be on the public web.
  await assert.rejects(() => fetch.execute({ url: 'http://rebind.test/' }), /rebind\.test resolves to a loopback/)
  await assert.rejects(() => fetch.execute({ url: 'http://gone.test/' }), /gone\.test could not be resolved/)
  assert.deepEqual(asked, ['rebind.test', 'gone.test'], 'no other name was resolved')
})

/** The `workbench_web_fetch` tool over a fetcher that answers with one page. */
function fetchToolFor(body, kind = 'html') {
  const ctx = fakeCtx()
  registerTools(ctx, {}, {
    getWeb: () => undefined,
    fetchPage: async (url) => ({ url, statusCode: 200, body: { kind, content: body }, truncated: false }),
  })
  return toolOf(ctx, 'workbench_web_fetch')
}

test('a fetched page is text: scripts, styles, comments and tags are gone, entities are not', async () => {
  const page = await fetchToolFor([
    '<!doctype html><html><head><TITLE>T</TITLE><style>p { color: red }</style>',
    '<SCRIPT type="text/javascript">var a = "</div>"; if (a < 3) {}</SCRIPT></head>',
    '<body><!-- <h1>hidden</h1> --><h1>Gold &amp; silver</h1><p class="x">4000&nbsp;USD</p>',
    '<p>2 &lt; 3 and 5 &gt; 4</p><p>a &lt; b &gt; c &quot;q&quot; &#39;s&#39;</p>',
    '<scripting>not a script</scripting><script src="x.js"></script><p>after</p>',
    '<p>unfinished <',
  ].join('')).execute({ url: 'https://example.com/gold' })
  assert.equal(page.kind, 'html')
  assert.equal(
    page.content,
    'T Gold & silver 4000 USD 2 < 3 and 5 > 4 a < b > c "q" \'s\' not a script after unfinished <',
  )
})

test('a page that is nothing but unclosed block tags is stripped in one pass', async () => {
  // The regular expressions this replaced scanned to the end of the input
  // from every `<script`, so a page like these — any public page can be —
  // held the whole process for minutes. One pass takes milliseconds.
  const started = Date.now()
  // Nothing in this one is a tag (no `>` anywhere), so all of it is text.
  const open = '<script'.repeat(20_000) + '<style'.repeat(20_000) + '<!--'.repeat(20_000)
  const text = await fetchToolFor(open).execute({ url: 'https://example.com/open' })
  assert.equal(text.content, open.slice(0, 8000))
  // These start blocks that never close, so nothing after the first one is text.
  for (const shape of ['<script>'.repeat(20_000), '<!--'.repeat(20_000), '<style>'.repeat(20_000) + '<p>hidden</p>']) {
    const page = await fetchToolFor(shape).execute({ url: 'https://example.com/unclosed' })
    assert.equal(page.content, '', shape.slice(0, 8))
  }
  // Closed blocks before the unclosed ones: each is skipped in turn.
  const mixed = '<script>x</script>'.repeat(10_000) + '<p>kept</p>' + '<script'.repeat(20_000)
  const mixedText = `kept ${'<script'.repeat(20_000)}`
  assert.equal((await fetchToolFor(mixed).execute({ url: 'https://example.com/mixed' })).content, mixedText.slice(0, 8000))
  const elapsed = Date.now() - started
  assert.ok(elapsed < 2000, `stripping four hostile pages took ${elapsed} ms`)
})

test('the text of a page is capped at 8,000 characters, and a text page is not stripped', async () => {
  const long = 'word '.repeat(4000)
  assert.equal((await fetchToolFor(long).execute({ url: 'https://example.com/long' })).content.length, 8000)
  const plain = await fetchToolFor('<p>kept &amp; literal</p>', 'text').execute({ url: 'https://example.com/plain' })
  assert.equal(plain.kind, 'text')
  assert.equal(plain.content, '<p>kept &amp; literal</p>')
})
