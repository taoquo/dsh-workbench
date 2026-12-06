// Behavioural half of the frontend guards. `client.js` is one 18k-line closure,
// so the shape assertions in tests/client-defects.test.js cannot see what the
// three shared hooks actually do. This file evaluates the same bundle with a
// stub host, a fake DOM and controllable timers, then drives the hooks through
// a minimal React of its own (state, refs, effects, callbacks, memos) — enough
// to prove the two contracts that a static assertion cannot: a slow poll never
// overwrites a newer answer, and a dialog gives focus back when it closes.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const source = readFileSync(path.join(root, 'client.js'), 'utf8')

// ── controllable time ────────────────────────────────────────────────────────
// The hooks reach for the global timers; the fake ones below record them so a
// test can advance the clock instead of waiting.
const realSetImmediate = globalThis.setImmediate
let clock = 0
let nextTimer = 1
const timers = new Map()

globalThis.setTimeout = (fn, ms = 0, ...args) => {
  const id = nextTimer += 1
  timers.set(id, { fn, at: clock + ms, args })
  return id
}
globalThis.clearTimeout = (id) => { timers.delete(id) }
globalThis.setInterval = (fn, ms = 0, ...args) => {
  const id = nextTimer += 1
  timers.set(id, { fn, at: clock + ms, every: ms, args })
  return id
}
globalThis.clearInterval = (id) => { timers.delete(id) }

function resetTime() {
  timers.clear()
  clock = 0
}

function advance(ms) {
  const target = clock + ms
  for (;;) {
    let due = null
    for (const [id, timer] of timers) {
      if (timer.at > target) continue
      if (due === null || timer.at < due.timer.at || (timer.at === due.timer.at && id < due.id)) due = { id, timer }
    }
    if (due === null) break
    clock = due.timer.at
    if (due.timer.every === undefined) timers.delete(due.id)
    else due.timer.at += due.timer.every
    due.timer.fn(...due.timer.args)
  }
  clock = target
}

// Every pending promise chain in the hooks is a microtask; one macrotask turn
// is enough to drain all of them.
const drain = () => new Promise((resolve) => { realSetImmediate(resolve) })

// ── a DOM with only what the hooks touch ─────────────────────────────────────
function makeNode(doc, name) {
  const node = {
    name,
    isConnected: true,
    focused: 0,
    focus() { node.focused += 1; doc.activeElement = node },
    contains(other) { return other === node },
    querySelector() { return null },
    querySelectorAll() { return [] },
  }
  return node
}

function makeDocument() {
  const listeners = new Map()
  const bySelector = new Map()
  const doc = {
    visibilityState: 'visible',
    activeElement: null,
    layers: [],
    body: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
    },
    listenerCount(type) { return listeners.get(type)?.size ?? 0 },
    querySelector(selector) { return bySelector.get(selector) ?? null },
    querySelectorAll(selector) { return selector === '.wb-modal-backdrop' ? [...doc.layers] : [] },
    createElement: () => ({ style: {}, appendChild() {}, remove() {}, setAttribute() {}, addEventListener() {} }),
    head: { appendChild() {} },
    documentElement: { lang: 'zh-CN' },
  }
  doc.body = makeNode(doc, 'body')
  doc.activeElement = doc.body
  const node = (selector, name = selector) => {
    const made = makeNode(doc, name)
    bySelector.set(selector, made)
    return made
  }
  return { doc, node }
}

// ── a React with only the hooks this bundle uses ─────────────────────────────
function createReact() {
  let current = null
  let index = 0
  const sameDeps = (a, b) => a === undefined || b === undefined
    || (a.length === b.length && a.every((value, at) => Object.is(value, b[at])))

  const react = {
    createElement: (type, props, ...children) => ({
      type,
      key: props?.key ?? null,
      props: {
        ...(props ?? {}),
        children: children.flat(Infinity)
          .filter((child) => child !== null && child !== undefined && child !== false),
      },
    }),
    useState(initial) {
      const slot = current.slots[index]
        ?? (current.slots[index] = { value: typeof initial === 'function' ? initial() : initial })
      index += 1
      const owner = current
      const set = (next) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next
        owner.dirty = true
      }
      return [slot.value, set]
    },
    useRef(initial) {
      const slot = current.slots[index] ?? (current.slots[index] = { current: initial })
      index += 1
      return slot
    },
    useCallback(fn, deps) {
      const slot = current.slots[index]
      if (slot === undefined || !sameDeps(slot.deps, deps)) {
        current.slots[index] = { value: fn, deps }
        index += 1
        return fn
      }
      index += 1
      return slot.value
    },
    useMemo(fn, deps) {
      const slot = current.slots[index]
      if (slot === undefined || !sameDeps(slot.deps, deps)) {
        current.slots[index] = { value: fn(), deps }
        index += 1
        return current.slots[index - 1].value
      }
      index += 1
      return slot.value
    },
    useEffect(fn, deps) {
      const slot = current.slots[index]
      if (slot === undefined || !sameDeps(slot.deps, deps)) {
        const next = { fn, deps, cleanup: slot?.cleanup ?? null }
        current.slots[index] = next
        current.effects.push(next)
      }
      index += 1
    },
  }
  react.useLayoutEffect = react.useEffect

  // One component instance: render, run the effects it queued, and render
  // again while an effect wrote state (bounded, so a runaway loop fails here
  // instead of hanging the suite).
  function mount(Component, props = {}) {
    const instance = { slots: [], effects: [], dirty: false, renders: 0, output: null }
    instance.render = () => {
      for (let pass = 0; pass < 20; pass += 1) {
        instance.dirty = false
        instance.renders += 1
        instance.effects = []
        current = instance
        index = 0
        instance.output = Component(props)
        current = null
        const queued = instance.effects
        for (const effect of queued) {
          if (typeof effect.cleanup === 'function') effect.cleanup()
          const cleanup = effect.fn()
          effect.cleanup = typeof cleanup === 'function' ? cleanup : null
        }
        if (!instance.dirty) break
      }
      return instance.output
    }
    instance.unmount = () => {
      for (const slot of instance.slots) {
        if (slot !== null && slot !== undefined && typeof slot.cleanup === 'function') {
          slot.cleanup()
          slot.cleanup = null
        }
      }
    }
    instance.render()
    return instance
  }

  return { react, mount }
}

// ── the bundle, evaluated the way the host evaluates it ──────────────────────
function loadInternals(extra = []) {
  const names = ['useRequestSeq', 'usePolling', 'useDialog', 'useWorkbenchData', ...extra]
  const patched = source.replace(
    '    return { inject, apply }',
    `    return { inject, apply, __internals: { ${names.join(', ')} } }`,
  )
  assert.notEqual(patched, source, 'the bundle still ends with `return { inject, apply }`')

  const { doc, node } = makeDocument()
  const { react, mount } = createReact()
  const specs = []
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.window = {
    __ModuleLoader__: { load: (spec) => specs.push(spec) },
    addEventListener() {},
    removeEventListener() {},
    localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  }
  globalThis.document = doc
  globalThis.localStorage = storage
  globalThis.self = globalThis

  // eslint-disable-next-line no-new-func -- the bundle is a browser script, not a module
  new Function(patched)()
  assert.equal(specs.length, 1, 'bundle registers exactly one module')
  const module = specs[0].factory((name) => (name === 'react' ? react : {}))
  return { ...module.__internals, react, mount, doc, node }
}

// ── useRequestSeq / usePolling ───────────────────────────────────────────────
test('useRequestSeq: only the newest ticket is current', () => {
  const { useRequestSeq, react, mount } = loadInternals()
  let take = null
  const instance = mount(() => { take = useRequestSeq(); return null })
  const first = take()
  const second = take()
  assert.equal(first.ticket, 1)
  assert.equal(second.ticket, 2)
  assert.equal(first.isCurrent(), false, 'the older ticket is stale')
  assert.equal(second.isCurrent(), true)
  // The counter survives a re-render, so a ticket taken before it is still
  // compared against tickets taken after it.
  instance.render()
  assert.equal(first.isCurrent(), false)
  assert.equal(take().ticket, 3)
})

test('usePolling: a slow tick cannot overwrite a newer answer', async () => {
  resetTime()
  const { usePolling, react, mount } = loadInternals()
  const written = []
  let releaseSlow = null
  let asked = 0
  const instance = mount(() => {
    const [value, setValue] = react.useState('initial')
    usePolling(async () => {
      asked += 1
      const mine = asked
      if (mine === 1) await new Promise((resolve) => { releaseSlow = resolve })
      // Deliberately does not look at the guard: the hook has to refuse the
      // stale write on its own.
      return () => { written.push(mine); setValue(`answer-${mine}`) }
    }, 100)
    return value
  })

  advance(100)
  await drain()
  assert.equal(asked, 1, 'the first tick asked')
  advance(100)
  await drain()
  assert.deepEqual(written, [2], 'the newer answer was written')
  assert.equal(instance.render(), 'answer-2')

  releaseSlow()
  await drain()
  assert.deepEqual(written, [2], 'the slow first answer was dropped')
  assert.equal(instance.render(), 'answer-2')
  instance.unmount()
})

test('usePolling: no tick while hidden, and a failed tick keeps the last value', async () => {
  resetTime()
  const { usePolling, react, mount, doc } = loadInternals()
  let asked = 0
  const instance = mount(() => {
    const [value, setValue] = react.useState('initial')
    usePolling(async () => {
      asked += 1
      if (asked === 2) throw new Error('offline')
      return () => setValue(`answer-${asked}`)
    }, 100)
    return value
  })

  doc.visibilityState = 'hidden'
  advance(100)
  await drain()
  assert.equal(asked, 0, 'a hidden tab does not ask')
  doc.visibilityState = 'visible'

  advance(100)
  await drain()
  assert.equal(instance.render(), 'answer-1')
  advance(100)
  await drain()
  assert.equal(instance.render(), 'answer-1', 'the failed tick kept the last value')
  assert.equal(asked, 2)
  instance.unmount()
})

test('usePolling: the timer is cleared on unmount and while disabled', async () => {
  resetTime()
  const { usePolling, react, mount } = loadInternals()
  let asked = 0
  const instance = mount(() => {
    usePolling(async () => { asked += 1; return null }, 100, false)
    return null
  })
  advance(500)
  await drain()
  assert.equal(asked, 0, 'a disabled poll never starts')

  instance.props = {}
  const enabled = mount(() => {
    usePolling(async () => { asked += 1; return null }, 100, true)
    return null
  })
  advance(100)
  await drain()
  assert.equal(asked, 1)
  enabled.unmount()
  assert.equal(timers.size, 0, 'unmounting clears the interval')
  advance(1000)
  await drain()
  assert.equal(asked, 1)
  instance.unmount()
})

// ── useWorkbenchData ─────────────────────────────────────────────────────────
test('useWorkbenchData: a refresh that lands after a poll never repaints it', async () => {
  resetTime()
  const { useWorkbenchData, usePolling, react, mount } = loadInternals()
  let releaseSettings = null
  let overviewCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes('/queries/settings')) {
      await new Promise((resolve) => { releaseSettings = resolve })
    }
    const value = url.includes('/queries/overview')
      ? { stamp: overviewCalls += 1 }
      : []
    return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, value }) }
  }

  let data = null
  const instance = mount(() => {
    data = useWorkbenchData()
    usePolling(data.loadOverview, 2000, true, data.nextTicket)
    return null
  })

  const slowRefresh = data.refresh()
  advance(2000)
  await drain()
  instance.render()
  assert.equal(data.overview.stamp, 2, 'the poll painted the newer overview')

  releaseSettings()
  await slowRefresh
  await drain()
  instance.render()
  assert.equal(data.overview.stamp, 2, 'the slow refresh was dropped, not painted')
  assert.equal(data.lastSyncedAt, null, 'a dropped refresh does not claim a sync')
  instance.unmount()
})

test('useWorkbenchData: a failed refresh reports the cause and keeps the old data', async () => {
  resetTime()
  const { useWorkbenchData, react, mount } = loadInternals()
  globalThis.fetch = async (url) => {
    if (url.includes('/queries/overview')) {
      return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, value: { stamp: 1 } }) }
    }
    if (url.includes('/queries/settings')) {
      return { status: 500, ok: false, text: async () => JSON.stringify({ ok: false, error: { code: 'BOOM', message: 'no settings' } }) }
    }
    return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, value: [] }) }
  }

  let data = null
  const instance = mount(() => { data = useWorkbenchData(); return null })
  await data.refresh()
  await drain()
  instance.render()
  assert.equal(data.error?.code, 'BOOM')
  assert.equal(data.overview, null, 'a failed refresh paints nothing')
  instance.unmount()
})

// ── useDialog ────────────────────────────────────────────────────────────────
function mountDialog(ctx, options) {
  const { useDialog, mount } = ctx
  let dialog = null
  const instance = mount(() => {
    dialog = useDialog(options)
    return null
  })
  return { instance, dialog }
}

test('useDialog: Escape closes it and focus goes back to the opener', () => {
  const ctx = loadInternals()
  const { doc, node } = ctx
  const opener = node('[data-testid="open-a"]')
  let closed = 0
  const { instance, dialog } = mountDialog(ctx, {
    onClose: () => { closed += 1 },
    openerSelector: '[data-testid="open-a"]',
  })
  dialog.backdropRef.current = node('.wb-modal-backdrop', 'layer')
  doc.layers.push(dialog.backdropRef.current)
  doc.activeElement = dialog.backdropRef.current

  doc.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assert.equal(closed, 1)

  instance.unmount()
  assert.equal(opener.focused, 1, 'the opener has focus again')
  assert.equal(doc.listenerCount('keydown'), 0, 'the document listener is gone')
})

test('useDialog: an IME composition and a covered layer are both left alone', () => {
  const ctx = loadInternals()
  const { doc, node } = ctx
  let closed = 0
  const { instance, dialog } = mountDialog(ctx, { onClose: () => { closed += 1 } })
  const mine = node('.wb-modal-backdrop', 'mine')
  dialog.backdropRef.current = mine
  doc.layers.push(mine, node('.wb-modal-backdrop', 'above'))

  doc.dispatch('keydown', { key: 'Escape', isComposing: true, preventDefault() {} })
  assert.equal(closed, 0, 'Escape during composition cancels the composition')
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assert.equal(closed, 0, 'a dialog under another layer stays open')
  instance.unmount()
})

test('useDialog: a confirmed dialog whose opener is gone falls back', () => {
  const ctx = loadInternals()
  const { doc, node } = ctx
  const confirmedRef = { current: true }
  const { instance, dialog } = mountDialog(ctx, {
    onClose: () => {},
    openerSelector: '[data-testid="row-1"]',
    fallbackSelector: '[data-testid="list-title"]',
    confirmedRef,
  })
  dialog.backdropRef.current = node('.wb-modal-backdrop', 'layer')
  doc.layers.push(dialog.backdropRef.current)
  // The row was deleted by the confirm, so its selector matches nothing.
  const fallback = node('[data-testid="list-title"]')
  instance.unmount()
  assert.equal(fallback.focused, 1, 'focus lands on the stable control')
})

test('useDialog: Tab stays inside the dialog', () => {
  const ctx = loadInternals()
  const { doc } = ctx
  const { instance, dialog } = mountDialog(ctx, { onClose: () => {} })
  const first = makeNode(doc, 'first')
  const last = makeNode(doc, 'last')
  const root = {
    querySelector: () => ({
      querySelectorAll: () => [first, last],
      contains: (node) => node === first || node === last,
    }),
  }
  doc.activeElement = last
  let prevented = 0
  dialog.onKeyDown({ key: 'Tab', currentTarget: root, shiftKey: false, preventDefault: () => { prevented += 1 } })
  assert.equal(first.focused, 1, 'Tab from the last control wraps to the first')
  assert.equal(prevented, 1)

  doc.activeElement = first
  dialog.onKeyDown({ key: 'Tab', currentTarget: root, shiftKey: true, preventDefault: () => { prevented += 1 } })
  assert.equal(last.focused, 1, 'Shift+Tab from the first control wraps to the last')
  assert.equal(prevented, 2)
  instance.unmount()
})

// ── the room tabs ────────────────────────────────────────────────────────────
// TaskDetail used to build all five tab trees on every render. Each tab is now
// a component, so this mounts the room, checks that exactly one tab is in the
// tree, and then runs each tab's component with the context it was handed —
// a name the move forgot would throw here instead of in the browser.

function makeDetail() {
  const item = {
    id: 'wi_1',
    title: 'Ship the release notes',
    objective: 'A reader can install 0.4 without help.',
    status: 'in_progress',
    revision: 3,
    projectId: 'prj_1',
    priority: 'normal',
    type: 'task',
    updatedAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-11-30T09:00:00.000Z',
    acceptanceCriteria: [
      { id: 'ac_1', description: 'Notes list every change', required: true, status: 'pending' },
    ],
    scope: ['docs'],
    exclusions: [],
    latestReportId: null,
  }
  return {
    workItem: item,
    nextStatuses: ['awaiting_review', 'blocked', 'canceled'],
    artifacts: [],
    dependencies: [],
    dependents: [],
    assignments: [],
    attachments: [],
    approvals: [],
    events: [],
    runs: [],
    verifications: [],
    revisions: [],
    planRevisions: [],
    activeRun: null,
    runWorkspace: null,
  }
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  visit(node)
  for (const child of node.props?.children ?? []) walk(child, visit)
}

const ROOM_NAMES = ['BriefRoom', 'ProgressRoom', 'DeliverablesRoom', 'EvidenceRoom', 'PlanRoom']

test('the room renders one tab, and every tab builds from the context it is given', () => {
  const ctx = loadInternals(['TaskDetail', ...ROOM_NAMES])
  const { TaskDetail, mount } = ctx
  const props = {
    detail: makeDetail(),
    items: [],
    projects: [],
    t: (key) => key,
    act: async () => true,
    busy: false,
    decideApproval: async () => ({}),
    showNotice: () => {},
    runtime: { selected: 'host', capabilities: {} },
  }
  const instance = mount(() => TaskDetail(props))
  const roomsIn = () => {
    const found = []
    walk(instance.output, (node) => {
      if (ROOM_NAMES.includes(node.type?.name)) found.push(node)
    })
    return found
  }
  const openRoom = () => {
    instance.render()
    const rooms = roomsIn()
    assert.equal(rooms.length, 1, 'exactly one room tab is in the tree')
    return rooms[0]
  }

  // The default tab for an in-progress task is the Brief.
  const brief = openRoom()
  assert.equal(brief.type, ctx.BriefRoom)

  const seen = new Set()
  for (const name of ROOM_NAMES) {
    // Click the tab the way a reader would.
    let button = null
    walk(instance.output, (node) => {
      if (node.props?.['data-testid'] === `room-tab-${name.replace('Room', '').toLowerCase()}`) button = node
    })
    assert.notEqual(button, null, `the ${name} tab is on screen`)
    button.props.onClick()
    const room = openRoom()
    assert.equal(room.type, ctx[name], `${name} is the open tab`)
    // Running it is what proves the move did not strand a name.
    const built = mount(() => room.type(room.props))
    const testids = []
    walk(built.output, (node) => {
      if (typeof node.props?.['data-testid'] === 'string') testids.push(node.props['data-testid'])
    })
    const id = name.replace('Room', '').toLowerCase()
    assert.ok(testids.includes(`room-layout-${id}`), `${name} built its own frame`)
    seen.add(id)
  }
  assert.equal(seen.size, 5, 'all five tabs were opened')
  instance.unmount()
})
