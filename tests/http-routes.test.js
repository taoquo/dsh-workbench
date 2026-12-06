import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeWorkbench, startApi, apiJson, stubConnection, OWNER_COOKIE } from './helpers.js'

const HTTP_SOURCE = readFileSync(new URL('../src/adapters/http.js', import.meta.url), 'utf8')
const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8')

/** A refusal a caller can act on. Anything else — 5xx, 405, a reset — is a defect. */
const ACCEPTABLE = new Set([200, 400, 401, 403, 404, 409])

/**
 * The routes the adapter actually answers, read from its switch statements.
 *
 * Reading the source instead of a hand-kept list is the point: a route added to
 * the adapter and forgotten in the README (or documented and never wired) fails
 * here instead of being found by a client with a 404.
 */
function routesFromSwitch() {
  const routes = new Map()
  for (const match of HTTP_SOURCE.matchAll(/case\s+'([^']+)'\s*:/g)) {
    const path = match[1]
    const rest = HTTP_SOURCE.slice(match.index + match[0].length)
    const next = rest.search(/\n\s*(case\s+'|default\s*:)/)
    const body = next < 0 ? rest : rest.slice(0, next)
    routes.set(path, {
      path,
      method: path.startsWith('/commands/') || path.startsWith('/hooks/') ? 'POST' : 'GET',
      // A parameter the route refuses to run without.
      required: [...body.matchAll(/search\.get\('([^']+)'\)\s*\n\s*if \(\w+ === null\)/g)]
        .map((entry) => entry[1]),
      readsSearch: /search\.get\(/.test(body),
    })
  }
  return routes
}

/** Every `| \`GET /path\` | … |` row of the README API tables. */
function routesFromReadme() {
  const documented = new Map()
  for (const line of README.split('\n')) {
    const match = /^\|\s*`(GET|POST)\s+(\/[^`?\s]+)/.exec(line)
    if (match === null) continue
    const [, method, path] = match
    assert.equal(documented.has(path), false, `README documents ${path} twice`)
    documented.set(path, { path, method })
  }
  return documented
}

const ROUTES = routesFromSwitch()

function catalogConfig() {
  return {
    // The host's connection service, as the workbench sees it: a request that
    // carries the signed browser cookie is the owner, anything else is refused.
    connection: stubConnection(),
    catalogs: {
      skills: async () => [{ name: 'workbench-mode', source: 'bundled' }],
      tools: () => [{ name: 'workbench_list_tasks' }],
      services: () => ({ supported: true, resolved: [], candidates: [] }),
    },
  }
}

/** A request from the owner's browser session. The actor header is a label, not a credential. */
const ownerHeaders = (extra = {}) => ({ cookie: OWNER_COOKIE, ...extra })

async function withApi(fn) {
  const workbench = makeWorkbench()
  const api = await startApi(workbench.service, catalogConfig())
  try {
    return await fn(api, workbench)
  } finally {
    await api.close()
    workbench.close()
  }
}

test('the route list is read from the adapter, not from a stale copy', () => {
  for (const path of [
    '/health', '/queries/overview', '/queries/work-item', '/queries/run-workspace',
    '/commands/transition', '/commands/attach-file', '/hooks/trigger',
  ]) {
    assert.ok(ROUTES.has(path), `${path} is no longer a case in src/adapters/http.js`)
  }
  // A refactor that moves the routes into a table would make every assertion
  // below vacuous, so the extractor has to find the whole switch.
  assert.ok(ROUTES.size >= 90, `only ${ROUTES.size} routes were found in src/adapters/http.js`)
})

// A route that waits on something (a model, a lock, a hung socket) must fail
// this suite, not hang it: the sweep talks to a real server over 96 routes.
const TIMEOUT = 60_000

test('every route answers a JSON envelope, and none answers 5xx', { timeout: TIMEOUT }, async () => {
  await withApi(async (api) => {
    const problems = []
    for (const route of ROUTES.values()) {
      const query = route.required.map((name) => `${name}=missing`).join('&')
      const path = query.length > 0 ? `${route.path}?${query}` : route.path
      const response = route.method === 'GET'
        ? await apiJson(api.base, path, { headers: ownerHeaders() })
        : await apiJson(api.base, path, {
          method: 'POST',
          body: {},
          headers: ownerHeaders({ 'x-workbench-actor': 'human:local' }),
        })
      const shown = `${route.method} ${path} -> ${response.status} ${JSON.stringify(response.body).slice(0, 240)}`

      if (!ACCEPTABLE.has(response.status)) problems.push(`unexpected status: ${shown}`)
      if (response.body === null || typeof response.body !== 'object') {
        problems.push(`not a JSON envelope: ${shown}`)
        continue
      }
      if (typeof response.body.ok !== 'boolean') problems.push(`no ok flag: ${shown}`)
      if (response.body.ok === false) {
        const error = response.body.error
        if (error === null || typeof error !== 'object' || typeof error.code !== 'string') {
          problems.push(`failure without an error code: ${shown}`)
          continue
        }
        if (error.code === 'INTERNAL') problems.push(`INTERNAL: ${shown}`)
        // A 404 that says "unknown route" means the adapter does not answer
        // this path at all — the extractor and the switch disagree.
        if (/unknown (query|command) route/.test(String(error.message))) {
          problems.push(`not routed: ${shown}`)
        }
      }
    }
    assert.deepEqual(problems, [], 'routes that did not answer like an API')
  })
})

test('a query route that needs an identifier names it instead of failing', { timeout: TIMEOUT }, async () => {
  await withApi(async (api) => {
    const needing = [...ROUTES.values()].filter((route) => route.required.length > 0)
    assert.ok(needing.length >= 10, 'the required-parameter guards are gone')
    for (const route of needing) {
      const response = await apiJson(api.base, route.path, { headers: ownerHeaders() })
      const shown = `GET ${route.path} -> ${response.status} ${JSON.stringify(response.body)}`
      assert.equal(response.status, 400, shown)
      assert.equal(response.body?.error?.code, 'VALIDATION', shown)
      for (const name of route.required) {
        assert.match(String(response.body?.error?.message ?? ''), new RegExp(name), shown)
      }
    }
  })
})

test('a query route that takes no parameters answers 200 on an empty store', { timeout: TIMEOUT }, async () => {
  await withApi(async (api) => {
    const plain = [...ROUTES.values()].filter((route) => route.method === 'GET' && !route.readsSearch)
    assert.ok(plain.length >= 15, 'the parameter-free query routes are gone')
    for (const route of plain) {
      const response = await apiJson(api.base, route.path, { headers: ownerHeaders() })
      const shown = `GET ${route.path} -> ${response.status} ${JSON.stringify(response.body).slice(0, 240)}`
      assert.equal(response.status, 200, shown)
      assert.equal(response.body?.ok, true, shown)
    }
  })
})

test('without the host session, only liveness and the webhook answer', { timeout: TIMEOUT }, async () => {
  await withApi(async (api) => {
    for (const route of ROUTES.values()) {
      // The header a caller may forge is not a credential.
      const response = route.method === 'GET'
        ? await apiJson(api.base, route.path, { headers: { 'x-workbench-actor': 'human:local' } })
        : await apiJson(api.base, route.path, {
          method: 'POST',
          body: {},
          headers: { 'x-workbench-actor': 'human:local' },
        })
      const shown = `${route.method} ${route.path} -> ${response.status} ${JSON.stringify(response.body)}`
      if (route.path === '/health') {
        assert.equal(response.status, 200, shown)
        assert.equal(response.body?.ok, true, shown)
        continue
      }
      assert.equal(response.status, 401, shown)
      assert.equal(response.body?.error?.code, 'UNAUTHORIZED', shown)
    }
  })
})

test('the README route table and the adapter agree, in both directions', () => {
  const documented = routesFromReadme()
  assert.ok(documented.size > 0, 'no `| `GET /…` |` rows were found in README.md')

  const missing = [...ROUTES.values()]
    .filter((route) => !documented.has(route.path))
    .map((route) => `${route.method} ${route.path}`)
  const extra = [...documented.values()]
    .filter((route) => !ROUTES.has(route.path))
    .map((route) => `${route.method} ${route.path}`)
  const wrongMethod = [...ROUTES.values()]
    .filter((route) => documented.get(route.path)?.method !== undefined
      && documented.get(route.path).method !== route.method)
    .map((route) => `${route.path}: README says ${documented.get(route.path).method}, adapter answers ${route.method}`)

  assert.deepEqual(
    { missing, extra, wrongMethod },
    { missing: [], extra: [], wrongMethod: [] },
    'README.md and src/adapters/http.js disagree about the API surface; '
    + 'regenerate the table from the switch',
  )
})
