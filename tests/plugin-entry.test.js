import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { openDatabase } from '../src/persistence/db.js'
import { createWorkbenchService } from '../src/application/service.js'
import { inertRuntime, readyItem } from './fixtures.js'
import { OWNER_COOKIE, apiJson, collectStderr, dropTempDir, registryOf, stubConnection, tempDir } from './helpers.js'

// The plugin writes its warnings to the error stream; this file collects them.
collectStderr()

// The plugin as the host loads it. Everything the host does with a plugin —
// reaching its services through `ctx.inject`, reading the optional ones through
// `ctx.get`, running its disposers — was only ever exercised with a stub that
// did nothing. A wrong service name, a wrong registration call, or a handler
// that never reached the API would have shipped unnoticed. Here the host is a
// fake that records what it was asked to register, and the HTTP handler the
// plugin registered is served on a real socket.

const TOKEN = 'entry-test-token'
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

function fakeHost({ services = ['webServer', 'skills', 'tools'], connection = null } = {}) {
  const log = { info: [], warn: [] }
  const registered = []
  const providers = []
  const invalidations = []
  const tools = []
  const disposers = []
  const host = {
    webServer: { register: (spec) => { registered.push(spec) } },
    skills: {
      // The registry hands the factory a control; `invalidate` is how a
      // provider says that what it lists has changed.
      registerProvider: (factory) => {
        providers.push(factory({ signal: new AbortController().signal, invalidate: () => invalidations.push(true) }))
      },
      list: () => Promise.all(providers.map((provider) => provider.list())).then((lists) => lists.flat()),
    },
    tools: {
      register: (tool) => { tools.push(tool) },
      schemas: () => tools.map((tool) => ({ name: tool.name })),
    },
  }
  const ctx = {
    logger: {
      info: (message) => log.info.push(message),
      warn: (message) => log.warn.push(message),
    },
    effect: (fn) => { disposers.push(fn()) },
    // The host injects only the services it has, and hands the callback a
    // scoped view of them.
    inject: (names, attach) => {
      if (!names.every((name) => services.includes(name))) return
      attach(Object.fromEntries(names.map((name) => [name, host[name]])))
    },
    get: (name) => (name === 'connection' ? connection : undefined),
  }
  return { ctx, log, registered, providers, invalidations, tools, disposers }
}

function serve(handler) {
  const server = createServer((req, res) => {
    handler(req, res).catch((error) => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: String(error) } }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}/workbench/api`,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}

function scratchConfig(dir, overrides = {}) {
  return {
    dbPath: join(dir, 'workbench.sqlite'),
    rootPath: dir,
    workspaceRoot: join(dir, 'workspace'),
    worktreesDir: join(dir, 'worktrees'),
    apiToken: TOKEN,
    runtime: 'local',
    dispatcherIntervalMs: 60_000,
    ...overrides,
  }
}

test('a full host gets the API, the methodology skills and the model tools', async () => {
  const dir = tempDir('wb-entry-')
  const host = fakeHost()
  const { service, db } = apply(host.ctx, scratchConfig(dir))
  const api = await serve(host.registered[0].handler)
  try {
    assert.equal(host.registered.length, 1)
    assert.equal(host.registered[0].kind, 'prefix')
    assert.equal(host.registered[0].path, '/workbench/api')

    // The handler the host was given is the one answering.
    const health = await apiJson(api.base, '/health', { token: null })
    assert.equal(health.status, 200)
    assert.deepEqual(health.body.value, { ok: true, name: 'workbench', version: VERSION })

    // A host without a connection service: the API asks for the workbench's
    // own token, which the config pinned here.
    const anonymous = await apiJson(api.base, '/queries/settings', { token: null })
    assert.equal(anonymous.status, 401)
    assert.equal(anonymous.body.error.code, 'TOKEN_REQUIRED')
    const settings = await apiJson(api.base, '/queries/settings', { token: TOKEN })
    assert.equal(settings.status, 200)
    assert.equal(settings.body.value.pluginVersion, VERSION)
    assert.ok(host.log.warn.some((message) => message.includes('no connection service')),
      'the fallback is announced')

    // Skills: one provider, the bundled methodology skills.
    assert.equal(host.providers.length, 1)
    assert.equal(host.providers[0].name, 'dsh-workbench')
    const skills = await host.providers[0].list()
    assert.ok(skills.length > 0)
    assert.ok(skills.every((skill) => skill.provider === 'dsh-workbench'))
    assert.ok(skills.some((skill) => skill.name === 'workbench-mode'))

    // Tools: every one namespaced, and the host was told how many.
    const names = host.tools.map((tool) => tool.name)
    assert.ok(names.includes('workbench_create_task'))
    assert.ok(names.every((name) => name.startsWith('workbench_')))
    assert.ok(host.log.info.some((message) => message.includes(`${names.length} tools registered`)))

    // The host's disposer stops the timers at once and leaves the store readable.
    host.disposers[0]()
    assert.equal(service.dispatcherStatus().running, false)
    assert.equal(service.settings().pluginVersion, VERSION)
  } finally {
    await api.close()
    db.close()
    dropTempDir(dir)
  }
})

test('a host with a connection service admits the owner by session, not by token', async () => {
  const dir = tempDir('wb-entry-')
  const host = fakeHost({ connection: stubConnection() })
  const { db } = apply(host.ctx, scratchConfig(dir))
  const api = await serve(host.registered[0].handler)
  try {
    const owner = await apiJson(api.base, '/queries/settings', { token: null, headers: { cookie: OWNER_COOKIE } })
    assert.equal(owner.status, 200)
    const stranger = await apiJson(api.base, '/queries/settings', { token: TOKEN })
    assert.equal(stranger.status, 401)
    assert.equal(stranger.body.error.code, 'UNAUTHORIZED')
    assert.ok(!host.log.warn.some((message) => message.includes('no connection service')),
      'the fallback is not announced when the host can admit the owner itself')
  } finally {
    await api.close()
    host.disposers[0]()
    db.close()
    dropTempDir(dir)
  }
})

test('a host that injects none of the services still gets a workbench', () => {
  const dir = tempDir('wb-entry-')
  const host = fakeHost({ services: [] })
  const { service, db } = apply(host.ctx, scratchConfig(dir))
  try {
    assert.equal(host.registered.length, 0)
    assert.equal(host.providers.length, 0)
    assert.equal(host.tools.length, 0)
    assert.equal(service.settings().pluginVersion, VERSION)
  } finally {
    host.disposers[0]()
    db.close()
    dropTempDir(dir)
  }
})

test('a host with no ctx.inject says what it skipped', () => {
  const dir = tempDir('wb-entry-')
  const log = { info: [], warn: [] }
  const ctx = {
    logger: { info: (message) => log.info.push(message), warn: (message) => log.warn.push(message) },
    effect: () => {},
    get: () => undefined,
  }
  const { service, db } = apply(ctx, scratchConfig(dir))
  try {
    assert.equal(service.settings().pluginVersion, VERSION)
    for (const label of ['http api', 'skill provider', 'model tools']) {
      assert.ok(log.warn.some((message) => message.includes(`ctx.inject unavailable, skipping ${label}`)), label)
    }
  } finally {
    service.stopDispatcher()
    db.close()
    dropTempDir(dir)
  }
})

test('a store that cannot be opened still gets an API that says so and can list backups', async () => {
  const dir = tempDir('wb-entry-')
  writeFileSync(join(dir, 'not-a-directory'), 'x')
  const host = fakeHost()
  const { service } = apply(host.ctx, scratchConfig(dir, {
    dbPath: join(dir, 'not-a-directory', 'workbench.sqlite'),
  }))
  const api = await serve(host.registered[0].handler)
  try {
    assert.equal(service, null)
    assert.ok(host.log.warn.some((message) => message.includes('could not be opened')))

    const health = await apiJson(api.base, '/health', { token: null })
    assert.equal(health.status, 200)
    assert.equal(health.body.value.ok, true)
    assert.equal(health.body.value.store.ok, false)
    assert.equal(health.body.value.store.result, 'unavailable', 'what is wrong with the store is not said without a session')
    assert.doesNotMatch(JSON.stringify(health.body.value), /not-a-directory/, 'nor where it is')

    const overview = await apiJson(api.base, '/queries/overview', { token: TOKEN })
    assert.equal(overview.status, 503)
    assert.equal(overview.body.error.code, 'STORE_UNAVAILABLE')

    const backups = await apiJson(api.base, '/queries/backups', { token: TOKEN })
    assert.equal(backups.status, 200)
    assert.ok(Array.isArray(backups.body.value))

    // With no store there are no settings to honour, so the host is offered
    // no methodology skill at all — never one somebody disabled.
    assert.deepEqual(await host.providers[0].list(), [])
    assert.ok(host.log.warn.some((message) => message.includes('skill settings could not be read')))
  } finally {
    await api.close()
    dropTempDir(dir)
  }
})

test('a skill a person disables leaves the host catalogue, and comes back when it is enabled', async () => {
  const dir = tempDir('wb-entry-')
  const host = fakeHost()
  const { db } = apply(host.ctx, scratchConfig(dir))
  const api = await serve(host.registered[0].handler)
  const offered = () => host.providers[0].list()
  try {
    const before = await apiJson(api.base, '/queries/skills', { token: TOKEN })
    assert.equal(before.status, 200)
    assert.equal(before.body.value.registered, true)
    assert.equal(before.body.value.readable, true)
    assert.equal(before.body.value.skills.length, 8)
    assert.ok(before.body.value.skills.every((skill) => skill.enabled === true && skill.hostListed === true))
    assert.equal(host.invalidations.length, 0, 'nothing changed, so nothing was announced')

    const disabled = await apiJson(api.base, '/commands/update-skill-setting', {
      method: 'POST', token: TOKEN, body: { name: 'architect', enabled: false },
    })
    assert.equal(disabled.status, 200)
    assert.equal(disabled.body.value.enabled, false)
    // The host's own registry no longer offers it, and was told to look again.
    assert.ok(!(await offered()).some((skill) => skill.name === 'architect'))
    assert.equal(host.invalidations.length, 1)

    const after = await apiJson(api.base, '/queries/skills', { token: TOKEN })
    const architect = after.body.value.skills.find((skill) => skill.name === 'architect')
    assert.equal(architect.enabled, false)
    assert.equal(architect.hostListed, false)

    const detail = await apiJson(api.base, '/queries/skill?name=architect', { token: TOKEN })
    assert.equal(detail.status, 200)
    assert.equal(detail.body.value.enabled, false)
    assert.equal(detail.body.value.version, VERSION)
    assert.equal(detail.body.value.usage, null)
    assert.equal(detail.body.value.checks.find((check) => check.id === 'offered').ok, true,
      'the host offers exactly what the setting says')
    assert.ok(detail.body.value.body.characters > 500)

    // Narrowing who may invoke it reaches the host as the invocation policy.
    const narrowed = await apiJson(api.base, '/commands/update-skill-setting', {
      method: 'POST', token: TOKEN, body: { name: 'research', modelInvocable: false },
    })
    assert.equal(narrowed.status, 200)
    assert.deepEqual(
      (await offered()).find((skill) => skill.name === 'research').invocation,
      { modelInvocable: false, userInvocable: true },
    )

    // An agent may not make this decision.
    const byAgent = await apiJson(api.base, '/commands/update-skill-setting', {
      method: 'POST', token: TOKEN, body: { name: 'architect', enabled: true },
      headers: { 'x-workbench-actor': 'agent:writer' },
    })
    assert.equal(byAgent.status, 403)
    assert.ok(!(await offered()).some((skill) => skill.name === 'architect'))

    const enabled = await apiJson(api.base, '/commands/update-skill-setting', {
      method: 'POST', token: TOKEN, body: { name: 'architect', enabled: true },
    })
    assert.equal(enabled.status, 200)
    assert.ok((await offered()).some((skill) => skill.name === 'architect'))
    assert.equal(host.invalidations.length, 3)

    const missing = await apiJson(api.base, '/queries/skill?name=no-such-skill', { token: TOKEN })
    assert.equal(missing.status, 404)
  } finally {
    await api.close()
    host.disposers[0]()
    db.close()
    dropTempDir(dir)
  }
})

for (const STALE_MS of [0, 1500]) {
test(`boot recovery runs once the runtime appears and the lost stage is stale (window ${STALE_MS} ms)`, async () => {
  // A host registers its agent services after its plugins. A process that
  // crashed mid-stage leaves an assignment nobody holds; at boot the runtime
  // is not there yet, so recovery is skipped — and must not stay skipped.
  // The stage is younger than the staleness window when the runtime appears,
  // which is what a crash a moment before the restart looks like.
  const dir = tempDir('wb-entry-recover-')
  const dbPath = join(dir, 'workbench.sqlite')
  let itemId = null
  let runId = null
  let assignmentId = null
  {
    const seeded = openDatabase(dbPath)
    const service = createWorkbenchService({
      db: seeded, dbPath, rootPath: dir, warn: () => {}, registry: registryOf(inertRuntime()),
    })
    const item = readyItem(service)
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const started = service.startRun({ workItemId: item.id })
    itemId = item.id
    runId = started.run.id
    assignmentId = started.assignment.id
    seeded.close()
  }

  const base = fakeHost()
  let runtimeThere = false
  const agents = { factory: {}, create: async () => { throw new Error('the dispatcher is not started in this test') } }
  const sessions = { create() {}, list() {} }
  const ctx = {
    ...base.ctx,
    get: (name) => (runtimeThere && (name === 'agents' || name === 'sessions')
      ? (name === 'agents' ? agents : sessions)
      : base.ctx.get(name)),
  }
  const { service, db } = apply(ctx, scratchConfig(dir, { runtime: 'dsh', recoveryStaleMs: STALE_MS }))
  try {
    assert.ok(
      base.log.warn.some((message) => /boot recovery is waiting for the runtime "dsh"/.test(message)),
      'the boot says recovery is waiting, not that it was skipped',
    )
    assert.equal(service.listEvents(itemId).some((event) => event.type === 'assignment.recovered'), false)

    runtimeThere = true
    const deadline = Date.now() + 8000
    while (Date.now() < deadline && !base.log.warn.some((message) => /replaced 1 lost assignment/.test(message))) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.ok(base.log.warn.some((message) => /replaced 1 lost assignment/.test(message)), 'recovery ran once the runtime was there')
    const assignments = service.getRun(runId).assignments
    assert.equal(assignments.length, 2, 'the lost stage has a replacement')
    assert.equal(assignments.find((entry) => entry.id === assignmentId).status, 'lost')
    assert.equal(assignments.find((entry) => entry.id !== assignmentId).attempt, 2)
  } finally {
    base.disposers.forEach((dispose) => dispose())
    db.close()
  }
})
}
