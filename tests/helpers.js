import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/persistence/db.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createHttpHandler } from '../src/adapters/http.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { createRuntimeRegistry } from '../src/runtime/port.js'

/**
 * A registry as the plugin builds one: the adapters a test needs, the first of
 * them preferred. The deterministic simulator is what a test gets when it names
 * no adapter of its own.
 */
export function registryOf(...adapters) {
  const registry = createRuntimeRegistry({ preferred: adapters[0]?.name })
  for (const adapter of adapters) registry.register(adapter)
  return registry
}

/** A complete workbench (SQLite + service) in a throwaway directory. */
export function makeWorkbench(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workbench-'))
  const dbPath = join(dir, 'workbench.sqlite')
  const db = openDatabase(dbPath)
  const { runtime, runtimes = [], ...rest } = options
  const service = createWorkbenchService({
    db,
    dbPath,
    rootPath: dir,
    pluginVersion: 'test',
    registry: registryOf(runtime ?? createLocalRuntime({ stepMs: 0 }), ...runtimes),
    ...rest,
  })
  return {
    dir,
    db,
    dbPath,
    service,
    close() {
      try { service.stopDispatcher() } catch { /* not started */ }
      try { db.close() } catch { /* already closed */ }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** A draft task with two required criteria (ids ac_1, ac_2). */
export function makeTask(service, overrides = {}) {
  return service.createWorkItem({
    title: 'Probe the DSH runtime surface',
    objective: 'Every probe is recorded with a pass or fail so the matrix can be reviewed.',
    acceptanceCriteria: [
      'The report lists every probe with pass or fail',
      'Each probe names the exact command that produced it',
    ],
    ...overrides,
  })
}

/** Serve the workbench HTTP handler on an ephemeral loopback port. */
export function startApi(service, options = {}) {
  const handler = createHttpHandler(service, options)
  const server = createServer((req, res) => {
    handler(req, res).catch((error) => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: String(error) } }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        base: `http://127.0.0.1:${port}/workbench/api`,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}

/**
 * The host's connection service as the workbench sees it: a request that
 * carries the signed browser cookie is admitted as the owner, anything else
 * is refused. `COOKIE` is the cookie a test sends to be that owner.
 */
export const OWNER_COOKIE = 'dsh-auth-test=1'
export function stubConnection(admit = undefined) {
  return {
    admit(request) {
      if (typeof admit === 'function') return admit(request)
      const cookie = String(request?.headers?.cookie ?? '')
      return cookie.includes(OWNER_COOKIE)
        ? { peer: { id: 'peer_test', principal: { kind: 'owner' } } }
        : { rejection: 401 }
    },
  }
}

/** JSON request helper; returns `{ status, body }` for both success and failure. */
export async function apiJson(base, path, { method = 'GET', body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } }
  if (body !== undefined) {
    init.headers['content-type'] = init.headers['content-type'] ?? 'application/json'
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
  }
  const response = await fetch(`${base}${path}`, init)
  const text = await response.text()
  let parsed
  try {
    parsed = text.length === 0 ? null : JSON.parse(text)
  } catch {
    parsed = { raw: text }
  }
  return { status: response.status, body: parsed }
}
