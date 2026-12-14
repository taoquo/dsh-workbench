// Harness for the browser half. `client.js` is one 18k-line closure, so the
// shape assertions in tests/client-defects.test.js cannot see what it does.
// This file evaluates the same bundle the way the host evaluates it — a stub
// module loader, a fake DOM, controllable timers and a minimal React (state,
// refs, effects, callbacks, memos) — and hands a test three things:
//   loadInternals(names)  named functions from inside the closure
//   mount(Component)      one component, rendered by that React
//   renderTree(element)   a whole tree, rendered by that React
// tests/client-hooks.test.js drives the shared hooks through it;
// tests/client-smoke.test.js mounts the real page against the real HTTP API.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const source = readFileSync(path.join(root, 'client.js'), 'utf8')

// ── controllable time ────────────────────────────────────────────────────────
// The client reaches for the global timers; the fake ones below record them so
// a test can advance the clock instead of waiting.
const realSetImmediate = globalThis.setImmediate
let clock = 0
let nextTimer = 1
export const timers = new Map()

// Node's own machinery runs beside these fakes in the smoke test (the HTTP
// server, fetch), and it calls unref()/refresh() on what a timer returns. The
// id is therefore a Number that answers them; it still compares and deletes
// like the number it wraps.
function timerHandle(id) {
  const handle = new Number(id)
  handle.unref = () => handle
  handle.ref = () => handle
  handle.refresh = () => handle
  return handle
}

globalThis.setTimeout = (fn, ms = 0, ...args) => {
  const id = timerHandle(nextTimer += 1)
  timers.set(id, { fn, at: clock + ms, args })
  return id
}
globalThis.clearTimeout = (id) => { timers.delete(id) }
globalThis.setInterval = (fn, ms = 0, ...args) => {
  const id = timerHandle(nextTimer += 1)
  timers.set(id, { fn, at: clock + ms, every: ms, args })
  return id
}
globalThis.clearInterval = (id) => { timers.delete(id) }

export function resetTime() {
  timers.clear()
  clock = 0
}

export function advance(ms) {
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

// Every pending promise chain in the client is a microtask; one macrotask turn
// is enough to drain all of them.
export const drain = () => new Promise((resolve) => { realSetImmediate(resolve) })

// ── a DOM with only what the client touches ──────────────────────────────────
export function makeNode(doc, name) {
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

// The selectors the client writes: `[data-testid="…"]`, `.class`, `#id`, tag.
function matches(node, selector) {
  if (node === null || node === undefined || node.props === undefined) return false
  const testId = /^\[data-testid="([^"]+)"\]$/.exec(selector)
  if (testId !== null) return node.props['data-testid'] === testId[1]
  if (selector.startsWith('.')) return String(node.props.className ?? '').split(/\s+/).includes(selector.slice(1))
  if (selector.startsWith('#')) return node.props.id === selector.slice(1)
  return node.type === selector
}

export function walk(node, visit) {
  if (node === null || node === undefined) return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

export function findAll(node, selector) {
  const found = []
  walk(node, (entry) => { if (matches(entry, selector)) found.push(entry) })
  return found
}

export function findByTestId(node, id) {
  return findAll(node, `[data-testid="${id}"]`)[0] ?? null
}

export function textOf(node) {
  let text = ''
  walk(node, (entry) => { if (typeof entry.text === 'string') text += entry.text })
  return text
}

// A host element as the tree renderer makes it: the node the client's refs and
// focus code will see, plus its props for a test to read.
function makeHostNode(doc, type, props) {
  const node = {
    type,
    name: type,
    props,
    children: [],
    isConnected: true,
    focused: 0,
    focus() { node.focused += 1; doc.activeElement = node },
    blur() { if (doc.activeElement === node) doc.activeElement = doc.body },
    contains(other) { return other === node },
    querySelector(selector) { return findAll(node, selector)[0] ?? null },
    querySelectorAll(selector) { return findAll(node, selector) },
    closest(selector) { return matches(node, selector) ? node : null },
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 } },
    scrollIntoView() {},
    select() {},
    setSelectionRange() {},
    addEventListener() {},
    removeEventListener() {},
    // Nothing is laid out, so every measurement is zero: the scroll-edge
    // strips read as "no overflow" and never ask for an edge.
    scrollWidth: 0,
    clientWidth: 0,
    scrollHeight: 0,
    clientHeight: 0,
    scrollLeft: 0,
    scrollTop: 0,
    getAttribute(name) { return name in node.props ? String(node.props[name]) : null },
    setAttribute(name, value) { node.props[name] = value },
    removeAttribute(name) { delete node.props[name] },
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  }
  return node
}

export function makeDocument() {
  const listeners = new Map()
  const bySelector = new Map()
  const doc = {
    visibilityState: 'visible',
    activeElement: null,
    layers: [],
    body: null,
    // What the tree renderer last committed. `querySelector` answers from it
    // the way a browser answers from the document, so the client's own focus
    // code finds the controls a test can also see.
    tree: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
    },
    listenerCount(type) { return listeners.get(type)?.size ?? 0 },
    querySelector(selector) { return bySelector.get(selector) ?? findAll(doc.tree, selector)[0] ?? null },
    querySelectorAll(selector) { return selector === '.wb-modal-backdrop' ? [...doc.layers] : [] },
    contains(other) { return other === doc.body || other?.isConnected === true },
    createElement: () => ({
      style: {}, classList: { add() {}, remove() {}, toggle() {} },
      appendChild() {}, remove() {}, setAttribute() {}, addEventListener() {},
    }),
    createRange: () => ({
      selectNodeContents() {}, setStart() {}, setEnd() {}, collapse() {},
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
      getClientRects: () => [],
    }),
    head: { appendChild() {} },
    documentElement: { lang: 'zh-CN', style: { setProperty() {} } },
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
export function createReact() {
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
        const value = typeof next === 'function' ? next(slot.value) : next
        // React does not re-render for the value a slot already holds, and an
        // effect that resets state on every run (`setPos(null)` while closed)
        // relies on that to stop.
        if (Object.is(value, slot.value)) return
        slot.value = value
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

  const runEffects = (instance) => {
    for (const effect of instance.effects) {
      if (typeof effect.cleanup === 'function') effect.cleanup()
      const cleanup = effect.fn()
      effect.cleanup = typeof cleanup === 'function' ? cleanup : null
    }
    instance.effects = []
  }

  const unmountInstance = (instance) => {
    for (const slot of instance.slots) {
      if (slot !== null && slot !== undefined && typeof slot.cleanup === 'function') {
        slot.cleanup()
        slot.cleanup = null
      }
    }
    walk(instance.node, (entry) => {
      const ref = entry.ref
      if (ref === null || ref === undefined) return
      if (typeof ref === 'function') ref(null)
      else ref.current = null
    })
  }

  // One component instance: render, run the effects it queued, and render
  // again while an effect wrote state (bounded, so a runaway loop fails here
  // instead of hanging the suite).
  function mount(Component, props = {}) {
    const instance = { slots: [], effects: [], dirty: false, renders: 0, output: null, node: null }
    instance.render = () => {
      for (let pass = 0; pass < 20; pass += 1) {
        instance.dirty = false
        instance.renders += 1
        instance.effects = []
        current = instance
        index = 0
        instance.output = Component(props)
        current = null
        runEffects(instance)
        if (!instance.dirty) break
      }
      return instance.output
    }
    instance.unmount = () => unmountInstance(instance)
    instance.render()
    return instance
  }

  // A whole tree, the way React renders one: every function component gets its
  // own hook instance keyed by where it sits, children are rendered before
  // their parent's effects run, an instance that left the tree is unmounted,
  // and state written during a pass causes another pass. The result is a plain
  // tree of nodes a test can walk: host elements carry `props` and `children`,
  // text nodes carry `text`, and a component's node also names it.
  function renderTree(element, doc) {
    const instances = new Map()
    let stamp = 0

    const attach = (ref, node) => {
      if (ref === null || ref === undefined) return
      if (typeof ref === 'function') ref(node)
      else ref.current = node
    }

    const renderComponent = (el, at) => {
      const name = el.type.name || 'Anonymous'
      const id = `${at}:${name}`
      let instance = instances.get(id)
      if (instance === undefined) {
        instance = { slots: [], effects: [], dirty: false, renders: 0, node: null, seen: 0 }
        instances.set(id, instance)
      }
      instance.seen = stamp
      instance.dirty = false
      instance.renders += 1
      instance.effects = []
      current = instance
      index = 0
      let output
      try {
        output = el.type(el.props)
      } finally {
        current = null
      }
      const rendered = renderNode(output, id)
      instance.node = rendered
      runEffects(instance)
      return rendered === null ? { component: name, children: [] } : { ...rendered, component: name }
    }

    const renderNode = (el, at) => {
      if (el === null || el === undefined || typeof el === 'boolean') return null
      if (typeof el === 'string' || typeof el === 'number') return { text: String(el) }
      if (Array.isArray(el)) {
        return {
          children: el
            .map((child, position) => renderNode(child, `${at}/${child?.key ?? position}`))
            .filter((child) => child !== null),
        }
      }
      if (typeof el.type === 'function') return renderComponent(el, at)
      const { children = [], ref = null, key = null, ...props } = el.props ?? {}
      const node = makeHostNode(doc, el.type, props)
      node.ref = ref
      attach(ref, node)
      node.children = children
        .map((child, position) => renderNode(child, `${at}/${child?.key ?? position}`))
        .filter((child) => child !== null)
      return node
    }

    const page = {
      // True when the last render() had state to apply or needed a second
      // pass: a test that waits for the page to settle renders again until
      // this stays false.
      worked: false,
      render() {
        let tree = null
        page.worked = [...instances.values()].some((instance) => instance.dirty)
        for (let pass = 0; pass < 30; pass += 1) {
          stamp += 1
          tree = renderNode(element, 'root')
          for (const [id, instance] of [...instances]) {
            if (instance.seen === stamp) continue
            unmountInstance(instance)
            instances.delete(id)
          }
          if (![...instances.values()].some((instance) => instance.dirty)) break
          page.worked = true
        }
        doc.tree = tree
        doc.layers = findAll(tree, '.wb-modal-backdrop')
        return tree
      },
      unmount() {
        for (const instance of [...instances.values()].reverse()) unmountInstance(instance)
        instances.clear()
        doc.tree = null
        doc.layers = []
      },
      size: () => instances.size,
      instances: () => [...instances.entries()],
    }
    return page
  }

  return { react, mount, renderTree }
}

class NullObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// ── the bundle, evaluated the way the host evaluates it ──────────────────────
export function loadInternals(extra = []) {
  const names = ['useRequestSeq', 'usePolling', 'useDialog', 'useWorkbenchData', ...extra]
  const patched = source.replace(
    '    return { inject, apply }',
    `    return { inject, apply, __internals: { ${names.join(', ')} } }`,
  )
  assert.notEqual(patched, source, 'the bundle still ends with `return { inject, apply }`')

  const { doc, node } = makeDocument()
  const { react, mount, renderTree } = createReact()
  const specs = []
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  const selection = { removeAllRanges() {}, addRange() {}, toString: () => '', rangeCount: 0 }
  globalThis.window = {
    __ModuleLoader__: { load: (spec) => specs.push(spec) },
    addEventListener() {},
    removeEventListener() {},
    localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (...args) => globalThis.setTimeout(...args),
    clearTimeout: (...args) => globalThis.clearTimeout(...args),
    setInterval: (...args) => globalThis.setInterval(...args),
    clearInterval: (...args) => globalThis.clearInterval(...args),
    requestAnimationFrame: (fn) => globalThis.setTimeout(fn, 0),
    cancelAnimationFrame: (id) => globalThis.clearTimeout(id),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    getSelection: () => selection,
    location: { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1', reload() {} },
    innerWidth: 1280,
  }
  globalThis.document = doc
  globalThis.localStorage = storage
  globalThis.self = globalThis
  // The observers that watch a strip for overflow never fire here.
  globalThis.ResizeObserver = NullObserver
  globalThis.MutationObserver = NullObserver

  // eslint-disable-next-line no-new-func -- the bundle is a browser script, not a module
  new Function(patched)()
  assert.equal(specs.length, 1, 'bundle registers exactly one module')
  const module = specs[0].factory((name) => (name === 'react' ? react : {}))
  return { ...module.__internals, module, react, mount, renderTree, doc, node }
}
