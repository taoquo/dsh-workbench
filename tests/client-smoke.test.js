// The browser half, end to end inside one process: the real bundle, registered
// the way the host registers it, talking to the real HTTP API over a real
// socket. Every other client test reads the bundle's source or drives one hook
// in isolation, so nothing had ever rendered the page itself — a runtime error
// in any component (a hook in the wrong order, a name a component reads from
// nowhere, a route the page calls that the server does not serve) would have
// reached the browser unnoticed.

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  drain, findAll, findByTestId, loadInternals, resetTime, textOf,
} from './client-harness.js'
import {
  TEST_TOKEN, apiJson, makeTask, makeWorkbench, startApi,
} from './helpers.js'

/**
 * Start a workbench, serve its API, load the bundle and mount the page the
 * plugin registered. `token: null` is a caller that presents none.
 */
async function boot({ token = TEST_TOKEN } = {}) {
  resetTime()
  const wb = makeWorkbench()
  const api = await startApi(wb.service)
  const {
    module, react, renderTree, doc, zh, rememberToken,
  } = loadInternals(['zh', 'en', 'rememberToken'])
  if (token !== null) rememberToken(token)

  // The host, as much of it as the plugin touches: a locale service that
  // answers from the plugin's own Chinese dictionary, and slots that record
  // what it registers.
  const registered = {}
  const disposers = []
  const ctx = {
    locale: { bind: () => (key) => zh[key] ?? key, register() {} },
    effect: (fn) => { disposers.push(fn()) },
    slots: {
      inject: (name, fn) => fn(),
      register: (spec, Component) => { registered[spec.name] = Component; return () => {} },
    },
  }
  module.apply(ctx)

  // The page calls `fetch('/workbench/api/…')`, as a browser does; here that
  // goes to the server on the loopback port.
  const realFetch = globalThis.fetch
  const net = { inFlight: 0, calls: [] }
  globalThis.fetch = (url, init) => {
    net.calls.push(String(url))
    net.inFlight += 1
    const target = new URL(String(url), api.base.replace(/\/workbench\/api$/, ''))
    return realFetch(target, init).finally(() => { net.inFlight -= 1 })
  }

  const page = renderTree(react.createElement(registered.main, {}), doc)
  page.render()

  const app = {
    wb,
    api,
    module,
    registered,
    doc,
    net,
    /** Render again until nothing is in flight and no state is waiting to be applied. */
    async settle() {
      let tree = null
      let rounds = 0
      for (; rounds < 400; rounds += 1) {
        await drain()
        tree = page.render()
        if (net.inFlight === 0 && !page.worked) break
      }
      assert.ok(rounds < 400, 'the page settles')
      return tree
    },
    click(node) {
      assert.ok(node !== null, 'the control exists')
      node.props.onClick()
    },
    async close() {
      page.unmount()
      globalThis.fetch = realFetch
      for (const dispose of disposers) if (typeof dispose === 'function') dispose()
      await api.close()
      wb.close()
    },
  }
  return app
}

test('the page loads from the real API: focus, the board, a task room and settings all render', async () => {
  const app = await boot()
  try {
    const task = makeTask(app.wb.service, { title: 'Smoke: the board shows this' })
    const backup = await apiJson(app.api.base, '/commands/backup', { method: 'POST', body: {} })
    assert.equal(backup.status, 200)

    let tree = await app.settle()
    assert.deepEqual(app.module.inject, ['slots', 'locale'])
    assert.equal(typeof app.registered.main, 'function')
    assert.equal(typeof app.registered['sidebar.panellist'], 'function')

    // Nothing failed to load, and the page was admitted with the token.
    assert.equal(findByTestId(tree, 'error-banner'), null)
    assert.equal(findByTestId(tree, 'auth-banner'), null)
    assert.equal(findByTestId(tree, 'token-dialog'), null)
    for (const key of ['focus', 'work', 'projects', 'team', 'library', 'settings']) {
      assert.ok(findByTestId(tree, `tab-${key}`), `tab ${key}`)
    }
    // The test workbench runs the local simulator, and the page says so.
    assert.ok(textOf(findByTestId(tree, 'banner-simulator')).length > 0)
    // Focus is where the page lands, and its composer is there.
    assert.ok(findByTestId(tree, 'focus-composer'))
    assert.ok(app.net.calls.includes('/workbench/api/queries/overview'))

    // The board lists the task.
    app.click(findByTestId(tree, 'tab-work'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, `board-${task.id}`), 'the task has a card')
    assert.ok(textOf(tree).includes(task.title))

    // The card opens the room for that task.
    app.click(findByTestId(tree, `board-${task.id}`))
    tree = await app.settle()
    assert.ok(textOf(findByTestId(tree, 'room-title')).includes(task.title))
    assert.equal(findByTestId(tree, 'detail-status').props['data-status'], 'draft')
    assert.ok(findByTestId(tree, 'brief-criteria'))
    assert.equal(findByTestId(tree, 'error-banner'), null)

    // Settings reads its own routes: the backup taken above is listed, with
    // the kind it was taken as.
    app.click(findByTestId(tree, 'tab-settings'))
    tree = await app.settle()
    const list = findByTestId(tree, 'backups-list')
    assert.ok(list !== null, 'the backup list is on the settings page')
    const rows = findAll(list, 'li')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].props['data-kind'], 'manual')

    // A command pressed in the page reaches the server, and the list grows.
    app.click(findByTestId(tree, 'backup'))
    tree = await app.settle()
    assert.equal(findAll(findByTestId(tree, 'backups-list'), 'li').length, 2)
    assert.ok(findByTestId(tree, 'backup-result'))

    // The remaining tabs render without a failure of their own.
    for (const key of ['projects', 'team', 'library', 'focus']) {
      app.click(findByTestId(tree, `tab-${key}`))
      tree = await app.settle()
      assert.equal(findByTestId(tree, 'error-banner'), null, key)
      assert.equal(findByTestId(tree, 'panel-error'), null, key)
    }
  } finally {
    await app.close()
  }
})

test('a host with no token of its own: the page asks for one, and only the right one loads it', async () => {
  const app = await boot({ token: null })
  try {
    let tree = await app.settle()
    assert.ok(findByTestId(tree, 'token-dialog'), 'the API refused every read, so the page asks for the token')
    assert.ok(app.net.calls.length > 0)

    // A token the API refuses is not kept: the dialog stays and says so.
    findByTestId(tree, 'token-input').props.onChange({ target: { value: 'not-the-token' } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'token-submit'))
    tree = await app.settle()
    const refused = findByTestId(tree, 'token-dialog')
    assert.ok(refused !== null, 'the dialog stays open')
    assert.ok(findAll(refused, '.wb-error-text').length > 0, 'and says the token was refused')

    findByTestId(tree, 'token-input').props.onChange({ target: { value: TEST_TOKEN } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'token-submit'))
    tree = await app.settle()

    assert.equal(findByTestId(tree, 'token-dialog'), null)
    assert.equal(findByTestId(tree, 'error-banner'), null)
    assert.ok(findByTestId(tree, 'focus-composer'))
  } finally {
    await app.close()
  }
})

test('a task created in the dialog is a real draft on the server, and the room opens on it', async () => {
  const app = await boot()
  try {
    const title = 'Smoke: created from the dialog'
    let tree = await app.settle()
    app.click(findByTestId(tree, 'new-task'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'create-dialog'))
    assert.equal(app.doc.layers.length, 1, 'one dialog layer')

    findByTestId(tree, 'task-title-input').props.onChange({ target: { value: title } })
    findByTestId(tree, 'task-objective-input').props.onChange({
      target: { value: 'The draft exists on the server with the route the dialog previewed.' },
    })
    tree = await app.settle()
    app.click(findByTestId(tree, 'task-preview-submit'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'create-plan'), 'the preview answered with a route')

    app.click(findByTestId(tree, 'task-create-draft'))
    tree = await app.settle()

    assert.equal(findByTestId(tree, 'create-dialog'), null)
    assert.equal(app.doc.layers.length, 0, 'the dialog closed')
    assert.ok(textOf(findByTestId(tree, 'room-title')).includes(title))

    // The server has it: one draft, with a type and the plan the dialog confirmed.
    const listed = await apiJson(app.api.base, '/queries/work-items?status=all&limit=50')
    assert.equal(listed.status, 200)
    const value = listed.body.value
    const items = Array.isArray(value) ? value : value.items
    const created = items.find((item) => item.title === title)
    assert.ok(created !== undefined, 'the task exists on the server')
    assert.equal(created.status, 'draft')
    assert.ok(typeof created.type === 'string' && created.type !== '', 'intake chose a type')
  } finally {
    await app.close()
  }
})
