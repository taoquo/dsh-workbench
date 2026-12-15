// The view lives in the URL fragment (#wb/...): a reload or bookmark opens the
// same tab, task room, project or work view, and the browser's back and
// forward buttons walk the views visited. Filters and sort stay out.

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  drain, findByTestId, loadInternals, resetTime, textOf,
} from './client-harness.js'
import {
  TEST_TOKEN, makeTask, makeWorkbench, startApi,
} from './helpers.js'

/**
 * The harness window has no URL history. Give this test a small one: a list
 * of entries with an index, replaceState/pushState, and listeners that
 * popstate/hashchange can reach.
 */
function installVirtualWindow(initialHash) {
  const base = 'http://127.0.0.1/'
  const target = globalThis.window
  const entries = [{ url: `${base}${initialHash}`, state: null }]
  let index = 0
  const listeners = new Map()
  const resolve = (url) => (String(url).startsWith('#') ? `${base}${url}` : new URL(String(url), base).href)
  const sync = () => {
    const url = entries[index].url
    target.location.href = url
    const at = url.indexOf('#')
    target.location.hash = at === -1 ? '' : url.slice(at)
  }
  target.location = { href: entries[0].url, origin: 'http://127.0.0.1/', reload() {}, hash: initialHash }
  target.history = {
    get state() { return entries[index].state },
    replaceState(state, _title, url) {
      entries[index] = { url: resolve(url), state }
      sync()
    },
    pushState(state, _title, url) {
      entries.splice(index + 1)
      entries.push({ url: resolve(url), state })
      index = entries.length - 1
      sync()
    },
  }
  target.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set())
    listeners.get(type).add(fn)
  }
  target.removeEventListener = (type, fn) => { listeners.get(type)?.delete(fn) }
  const dispatch = (type) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn({ type })
  }
  return {
    get hash() { return target.location.hash },
    entries,
    get index() { return index },
    go(delta) {
      index = Math.max(0, Math.min(entries.length - 1, index + delta))
      sync()
      dispatch('popstate')
      dispatch('hashchange')
    },
    visit(hash) {
      entries.splice(index + 1)
      entries.push({ url: `${base}${hash}`, state: null })
      index = entries.length - 1
      sync()
      dispatch('popstate')
      dispatch('hashchange')
    },
  }
}

/**
 * Start a workbench and mount the page at the given fragment. `buildHash(wb)`
 * runs before the page exists, so a task can be created for a deep link.
 */
async function bootAt(buildHash) {
  resetTime()
  const wb = makeWorkbench()
  const api = await startApi(wb.service)
  const hash = typeof buildHash === 'function' ? buildHash(wb) : (buildHash ?? '')
  const {
    module, react, renderTree, doc, zh, en, rememberToken,
  } = loadInternals(['zh', 'en', 'rememberToken'])
  rememberToken(TEST_TOKEN)
  const virtual = installVirtualWindow(hash)

  const registered = {}
  const disposers = []
  module.apply({
    locale: { bind: () => (key) => en[key] ?? zh[key] ?? key, register() {} },
    effect: (fn) => { disposers.push(fn()) },
    slots: {
      inject: (name, fn) => fn(),
      register: (spec, Component) => { registered[spec.name] = Component; return () => {} },
    },
  })

  const realFetch = globalThis.fetch
  const net = { inFlight: 0 }
  globalThis.fetch = (url, init) => {
    net.inFlight += 1
    const target = new URL(String(url), api.base.replace(/\/workbench\/api$/, ''))
    return realFetch(target, init).finally(() => { net.inFlight -= 1 })
  }

  const page = renderTree(react.createElement(registered.main, {}), doc)
  page.render()
  const settle = async () => {
    let tree = null
    let rounds = 0
    for (; rounds < 400; rounds += 1) {
      await drain()
      tree = page.render()
      if (net.inFlight === 0 && !page.worked) break
    }
    assert.ok(rounds < 400, 'the page settles')
    return tree
  }
  return {
    wb,
    api,
    virtual,
    settle,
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
}

test('view state: encodes and decodes the tab, the open room and the work view', () => {
  const { encodeViewState, decodeViewState } = loadInternals(['encodeViewState', 'decodeViewState'])
  assert.equal(encodeViewState({ tab: 'focus' }), '#wb/focus')
  assert.equal(encodeViewState({ tab: 'settings' }), '#wb/settings')
  assert.equal(encodeViewState({ tab: 'team' }), '#wb/team')
  assert.equal(encodeViewState({ tab: 'library' }), '#wb/library')
  assert.equal(encodeViewState({ tab: 'work', workView: 'board' }), '#wb/work')
  assert.equal(encodeViewState({ tab: 'work', workView: 'list' }), '#wb/work/list')
  assert.equal(encodeViewState({ tab: 'work', workView: 'map' }), '#wb/work/map')
  assert.equal(encodeViewState({ tab: 'work', selectedId: 'wi_1' }), '#wb/task/wi_1')
  assert.equal(encodeViewState({ tab: 'work', selectedId: 'wi/1 x' }), '#wb/task/wi%2F1%20x')
  assert.equal(encodeViewState({ tab: 'projects', openProjectId: 'p_1' }), '#wb/project/p_1')
  assert.equal(encodeViewState({ tab: 'projects' }), '#wb/projects')
  assert.equal(encodeViewState({}), '#wb/focus')

  assert.deepEqual(decodeViewState('#wb/focus'), { tab: 'focus' })
  assert.deepEqual(decodeViewState('#wb/settings'), { tab: 'settings' })
  assert.deepEqual(decodeViewState('#wb/work'), { tab: 'work', workView: 'board', selectedId: null })
  assert.deepEqual(decodeViewState('#wb/work/list'), { tab: 'work', workView: 'list', selectedId: null })
  assert.deepEqual(decodeViewState('#wb/work/map'), { tab: 'work', workView: 'map', selectedId: null })
  assert.deepEqual(decodeViewState('#wb/task/wi%2F1%20x'), { tab: 'work', selectedId: 'wi/1 x' })
  assert.deepEqual(decodeViewState('#wb/project/p_1'), { tab: 'projects', openProjectId: 'p_1' })
  assert.deepEqual(decodeViewState('#wb/projects'), { tab: 'projects', openProjectId: null })

  for (const bad of [
    '', '#', '#wb', '#wb/', '#other', '#wb/unknown', '#wb/task', '#wb/task/',
    '#wb/task/a/b', '#wb/work/nope', '#wb/work/board/extra', '#wb/project',
    '#wb/project/a/b', '#wb/projects/x', '#wb/%E0%A4%A', null, undefined, 5,
  ]) {
    assert.equal(decodeViewState(bad), null, `invalid fragment ${String(bad)} is ignored`)
  }
})

test('a deep-linked task opens in its room and back/forward walk the views', async () => {
  let appTask = null
  const app = await bootAt((wb) => {
    appTask = makeTask(wb.service, { title: 'View state: deep link' })
    return `#wb/task/${encodeURIComponent(appTask.id)}`
  })
  try {
    let tree = await app.settle()
    assert.notEqual(findByTestId(tree, 'room-title'), null, 'the deep link opens the task room')
    assert.ok(textOf(findByTestId(tree, 'room-title')).includes(appTask.title))
    assert.equal(app.virtual.hash, `#wb/task/${encodeURIComponent(appTask.id)}`)
    assert.equal(app.virtual.entries.length, 1, 'the opening view does not add a back step')

    // Leaving the room writes the work view, pushed on top of the task.
    app.click(findByTestId(tree, 'work-back'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'room-title'), null)
    assert.notEqual(findByTestId(tree, `board-${appTask.id}`), null)
    assert.equal(app.virtual.hash, '#wb/work')
    assert.equal(app.virtual.entries.length, 2)

    // Back returns to the task; forward returns to the board.
    app.virtual.go(-1)
    tree = await app.settle()
    assert.notEqual(findByTestId(tree, 'room-title'), null, 'back reopens the task room')
    assert.equal(app.virtual.hash, `#wb/task/${encodeURIComponent(appTask.id)}`)
    app.virtual.go(1)
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'room-title'), null)
    assert.notEqual(findByTestId(tree, `board-${appTask.id}`), null)

    // The list work view and another tab each push an entry.
    app.click(findByTestId(tree, 'work-view-list'))
    tree = await app.settle()
    assert.equal(app.virtual.hash, '#wb/work/list')
    assert.equal(findByTestId(tree, 'work-view-list').props['aria-pressed'], 'true')
    app.click(findByTestId(tree, 'tab-settings'))
    tree = await app.settle()
    assert.equal(app.virtual.hash, '#wb/settings')
    assert.notEqual(findByTestId(tree, 'policy-save'), null, 'settings is on screen')

    // Back replays both the tab and the work view without losing either.
    app.virtual.go(-1)
    tree = await app.settle()
    assert.equal(app.virtual.hash, '#wb/work/list')
    assert.equal(findByTestId(tree, 'work-view-list').props['aria-pressed'], 'true', 'the list view is restored')
    assert.equal(findByTestId(tree, 'policy-save'), null)
    app.virtual.go(-1)
    tree = await app.settle()
    assert.equal(app.virtual.hash, '#wb/work')
    assert.equal(findByTestId(tree, 'work-view-board').props['aria-pressed'], 'true')

    // Opening a task from the board writes its own entry too.
    app.click(findByTestId(tree, `board-${appTask.id}`))
    tree = await app.settle()
    assert.equal(app.virtual.hash, `#wb/task/${encodeURIComponent(appTask.id)}`)
    assert.notEqual(findByTestId(tree, 'room-title'), null)
  } finally {
    await app.close()
  }
})

test('a work-view fragment opens the list directly, and an invalid one falls back to focus', async () => {
  const app = await bootAt('#wb/work/list')
  try {
    let tree = await app.settle()
    assert.equal(app.virtual.hash, '#wb/work/list')
    assert.equal(app.virtual.entries.length, 1)
    assert.equal(findByTestId(tree, 'work-view-list').props['aria-pressed'], 'true')
  } finally {
    await app.close()
  }

  const fallback = await bootAt('#wb/not-a-view/extra')
  try {
    const tree = await fallback.settle()
    assert.notEqual(findByTestId(tree, 'focus-composer'), null, 'an unknown fragment lands on focus')
    assert.equal(fallback.virtual.hash, '#wb/focus', 'the fragment is replaced with the real view')
    assert.equal(fallback.virtual.entries.length, 1)
  } finally {
    await fallback.close()
  }
})
