// No request is left pending forever. The transport tests drive `call` through
// the harness's fake clock; the page tests mount the real page against a stub
// host, so the two things a timeout has to cause are seen where a reader sees
// them: a poll that failed or stopped answering shows the connection line and
// a later good poll takes it away, and a command that times out hands the
// buttons back and says so.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  advance, drain, findByTestId, loadInternals, resetTime, textOf, timers,
} from './client-harness.js'

/** Whether a promise has settled, without making it wait for anything. */
function watch(promise) {
  let state = 'pending'
  promise.then(() => { state = 'fulfilled' }, () => { state = 'rejected' })
  return () => state
}

/** The fake clock advanced the way a real one is: timers fire, then what they started settles. */
async function run(ms, step = 2000) {
  for (let left = ms; left > 0; left -= step) {
    advance(Math.min(step, left))
    await drain()
  }
}

const answer = (value) => ({ status: 200, text: async () => JSON.stringify({ ok: true, value }) })

// ── the transport ────────────────────────────────────────────────────────────
test('call: a request that never answers is abandoned on its deadline', async () => {
  resetTime()
  const { call } = loadInternals(['call'])
  let signal = null
  globalThis.fetch = (url, init) => { signal = init.signal; return new Promise(() => {}) }

  const pending = call('/queries/overview')
  const state = watch(pending)
  advance(29999)
  await drain()
  assert.equal(state(), 'pending', 'still waiting a millisecond before the deadline')

  advance(1)
  await drain()
  assert.equal(state(), 'rejected', 'abandoned on its deadline')
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, 'TIMEOUT')
    assert.equal(error.message, '/queries/overview timed out after 30000 ms')
    return true
  })
  assert.equal(signal.aborted, true, 'the request itself is aborted')
  assert.equal(timers.size, 0, 'and the timer is cleared')
})

test('call: a response whose body never arrives is abandoned as well', async () => {
  resetTime()
  const { call } = loadInternals(['call'])
  globalThis.fetch = async () => ({ status: 200, text: () => new Promise(() => {}) })

  const pending = call('/queries/run?id=run_1')
  const state = watch(pending)
  advance(30000)
  await drain()
  assert.equal(state(), 'rejected')
  await assert.rejects(pending, { code: 'TIMEOUT' })
  assert.equal(timers.size, 0)
})

test('call: the timer is cleared once the answer arrives, and a whole-store command waits five minutes', async () => {
  resetTime()
  const { call } = loadInternals(['call'])
  globalThis.fetch = async () => answer(7)
  assert.equal(await call('/queries/overview'), 7)
  assert.equal(timers.size, 0, 'a settled request leaves no timer behind')

  globalThis.fetch = () => new Promise(() => {})
  const long = [
    ['/commands/backup', {}],
    ['/queries/integrity', undefined],
    ['/commands/restore', {}],
  ]
  for (const [path, body] of long) {
    const pending = call(path, body)
    const state = watch(pending)
    advance(30000)
    await drain()
    assert.equal(state(), 'pending', `${path} outlives the default timeout`)
    advance(270000)
    await drain()
    assert.equal(state(), 'rejected', `${path} is abandoned after five minutes`)
    await assert.rejects(pending, (error) => {
      assert.equal(error.code, 'TIMEOUT')
      assert.equal(error.message, `${path} timed out after 300000 ms`)
      return true
    })
    assert.equal(timers.size, 0)
  }
})

test('call: a request that fails at once is not a timeout', async () => {
  resetTime()
  const { call } = loadInternals(['call'])
  globalThis.fetch = async () => { throw new Error('Failed to fetch') }

  await assert.rejects(call('/queries/overview'), (error) => {
    assert.equal(error.code, undefined)
    assert.match(error.message, /Failed to fetch/)
    return true
  })
  assert.equal(timers.size, 0)
})

test('the two strings a timeout needs are in both dictionaries', () => {
  const { zh, en } = loadInternals(['zh', 'en'])
  assert.equal(zh.connectionLost, '连接中断，重试中…')
  assert.equal(en.connectionLost, 'Connection lost, retrying…')
  assert.equal(zh.actionTimedOut, '操作超时，请重试')
  assert.equal(en.actionTimedOut, 'The action timed out. Please try again.')
})

// ── the poll ─────────────────────────────────────────────────────────────────
test('usePolling: a failed tick is reported, and a later good tick clears it', async () => {
  resetTime()
  const { usePolling, mount } = loadInternals()
  let asked = 0
  let failed = null
  const instance = mount(() => {
    failed = usePolling(async () => {
      asked += 1
      if (asked === 2) throw new Error('offline')
      return null
    }, 100)
    return null
  })

  assert.equal(failed, false, 'nothing has failed yet')
  advance(100)
  await drain()
  instance.render()
  assert.equal(failed, false, 'a good tick leaves it clear')
  advance(100)
  await drain()
  instance.render()
  assert.equal(failed, true, 'a failed tick is recorded')
  advance(100)
  await drain()
  instance.render()
  assert.equal(asked, 3)
  assert.equal(failed, false, 'and the next good tick clears it')
  instance.unmount()
})

test('createRunStore: a read that times out releases the run, so the next tick asks again', async () => {
  resetTime()
  const { createRunStore, mount } = loadInternals(['createRunStore'])
  let reads = 0
  const store = createRunStore(async () => {
    reads += 1
    if (reads === 1) {
      const error = new Error('/queries/run timed out after 30000 ms')
      error.code = 'TIMEOUT'
      throw error
    }
    return { run: { id: 'run_1', status: 'running' }, stages: [] }
  })
  const panel = mount(() => store.useRunDetail('run_1', 1, true))
  await drain()
  assert.equal(reads, 1)
  assert.equal(panel.render(), null, 'nothing to show yet')

  advance(2000)
  await drain()
  assert.equal(reads, 2, 'the timed-out read did not freeze the run')
  assert.equal(panel.render().run.status, 'running')
  panel.unmount()
  advance(0)
})

// ── the page ─────────────────────────────────────────────────────────────────
/** The real page over a stub host: every read answers at once unless the test says otherwise. */
async function mountPage({ hang = [], refuse = [] } = {}) {
  const ctx = loadInternals(['WorkbenchPage', 'en'])
  const state = { hang: new Set(hang), refuse: new Set(refuse) }
  globalThis.fetch = async (url) => {
    const path = String(url).replace('/workbench/api', '')
    if ([...state.hang].some((prefix) => path.startsWith(prefix))) return new Promise(() => {})
    if ([...state.refuse].some((prefix) => path.startsWith(prefix))) throw new Error('Failed to fetch')
    if (path.startsWith('/queries/overview')) {
      return answer({ pendingApprovals: [], needsAttention: [], active: [], counts: {}, recentEvents: [] })
    }
    if (path.startsWith('/queries/settings')) {
      return answer({ process: { mode: 'primary' }, runtime: { selected: 'host' }, workspace: { policy: {} } })
    }
    if (path.startsWith('/queries/skills')) return answer({ registered: false, skills: [] })
    if (path.startsWith('/queries/notifications')) return answer({ counts: {}, total: 0, entries: [] })
    return answer([])
  }
  const page = ctx.renderTree(ctx.react.createElement(ctx.WorkbenchPage, {}), ctx.doc)
  const app = {
    state,
    page,
    en: ctx.en,
    /** Render until nothing is waiting to be applied. */
    async settle() {
      let tree = null
      for (let round = 0; round < 50; round += 1) {
        await drain()
        tree = page.render()
        if (!page.worked) break
      }
      return tree
    },
  }
  await app.settle()
  return app
}

test('the page: a failed poll shows the connection line, and a good poll takes it away', async () => {
  const app = await mountPage()
  try {
    let tree = await app.settle()
    assert.equal(findByTestId(tree, 'connection-banner'), null, 'a healthy page says nothing')

    app.state.refuse.add('/queries/overview')
    tree = (await run(2000), await app.settle())
    const banner = findByTestId(tree, 'connection-banner')
    assert.ok(banner !== null, 'the failed poll is visible')
    assert.equal(banner.props.role, 'status')
    assert.equal(textOf(banner), app.en.connectionLost)
    assert.equal(findByTestId(tree, 'error-banner'), null, 'the red banner keeps its own meaning')

    app.state.refuse.clear()
    tree = (await run(2000), await app.settle())
    assert.equal(findByTestId(tree, 'connection-banner'), null, 'the next good poll clears it')
  } finally {
    app.page.unmount()
  }
})

test('the page: a poll that stops answering shows the connection line once its deadline passes', async () => {
  const app = await mountPage()
  try {
    let tree = await app.settle()
    app.state.hang.add('/queries/overview')
    // The poll asks at 2 s; its request is abandoned 30 s later.
    tree = (await run(32000), await app.settle())
    assert.ok(findByTestId(tree, 'connection-banner') !== null, 'a host that says nothing is visible too')

    app.state.hang.clear()
    tree = (await run(2000), await app.settle())
    assert.equal(findByTestId(tree, 'connection-banner'), null)
  } finally {
    app.page.unmount()
  }
})

test('the page: a command that times out hands the buttons back and says so', async () => {
  const app = await mountPage({ hang: ['/commands/create-work-item'] })
  try {
    let tree = await app.settle()
    findByTestId(tree, 'focus-objective').props.onChange({ target: { value: 'Ship the release notes' } })
    tree = await app.settle()
    const submitted = findByTestId(tree, 'focus-composer').props.onSubmit({ preventDefault() {} })
    const state = watch(submitted)
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'focus-delegate').props.disabled, true, 'the command is in flight')

    // Creating a task may wait a minute for criteria to be drafted, so the
    // client gives it longer than an ordinary command.
    await run(90000)
    assert.equal(state(), 'fulfilled', 'the command was abandoned on its deadline')
    advance(0)
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'focus-delegate').props.disabled, false, 'the button works again')
    assert.equal(findByTestId(tree, 'refresh').props.disabled, false)
    assert.equal(textOf(findByTestId(tree, 'notice')), app.en.actionTimedOut)
    assert.equal(findByTestId(tree, 'connection-banner'), null, 'a command that timed out is not a lost connection')
  } finally {
    app.page.unmount()
  }
})

test('the page: a timed-out backup clears the busy flag the settings page set', async () => {
  const app = await mountPage({ hang: ['/commands/backup'] })
  try {
    let tree = await app.settle()
    findByTestId(tree, 'tab-settings').props.onClick()
    tree = await app.settle()
    const pending = findByTestId(tree, 'backup').props.onClick()
    const state = watch(pending)
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'backup').props.disabled, true, 'the backup is in flight')

    await run(300000)
    assert.equal(state(), 'fulfilled', 'the backup was abandoned after five minutes')
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'backup').props.disabled, false, 'the button is live again')
    assert.ok(textOf(findByTestId(tree, 'backup-result')).length > 0, 'and the failure is reported')
  } finally {
    app.page.unmount()
  }
})

test('call: a command that waits on a model turn is given the budget the server gives it', async () => {
  resetTime()
  const { call } = loadInternals(['call'])
  globalThis.fetch = () => new Promise(() => {})
  // Drafting criteria or a brief may take a minute, an automatic review as
  // long as a stage (15 minutes). A client that gave up first reported a
  // failure the server then completed minutes later.
  for (const [path, ms] of [
    ['/commands/create-work-item', 90000],
    ['/commands/draft-brief', 90000],
    ['/commands/auto-review', 960000],
  ]) {
    const pending = call(path, {})
    const state = watch(pending)
    advance(ms - 1)
    await drain()
    assert.equal(state(), 'pending', `${path} outlives the default timeout`)
    advance(1)
    await drain()
    assert.equal(state(), 'rejected', `${path} is abandoned on its own deadline`)
    await assert.rejects(pending, (error) => {
      assert.equal(error.code, 'TIMEOUT')
      assert.equal(error.message, `${path} timed out after ${ms} ms`)
      return true
    })
    assert.equal(timers.size, 0)
  }
})
