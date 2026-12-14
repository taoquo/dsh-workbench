import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { OWNER_COOKIE, apiJson, dropTempDir, stubConnection, tempDir } from './helpers.js'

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
  const tools = []
  const disposers = []
  const host = {
    webServer: { register: (spec) => { registered.push(spec) } },
    skills: {
      registerProvider: (factory) => { providers.push(factory()) },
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
  return { ctx, log, registered, providers, tools, disposers }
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

    const overview = await apiJson(api.base, '/queries/overview', { token: TOKEN })
    assert.equal(overview.status, 503)
    assert.equal(overview.body.error.code, 'STORE_UNAVAILABLE')

    const backups = await apiJson(api.base, '/queries/backups', { token: TOKEN })
    assert.equal(backups.status, 200)
    assert.ok(Array.isArray(backups.body.value))
  } finally {
    await api.close()
    dropTempDir(dir)
  }
})
