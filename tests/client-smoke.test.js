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
  advance, drain, findAll, findByTestId, loadInternals, resetTime, textOf,
} from './client-harness.js'
import {
  TEST_TOKEN, apiJson, makeTask, makeWorkbench, startApi,
} from './helpers.js'
import { describeSkill, registerSkills } from '../src/adapters/skills.js'
import { fileURLToPath } from 'node:url'

const BUNDLED_SKILLS = fileURLToPath(new URL('../packs/core/skills', import.meta.url))

/**
 * The skill wiring the plugin entry builds, over the real provider and the
 * real store: what the host is offered follows what a person saved. `offered`
 * is the host's own list, which is what a setting has to change.
 */
function skillCatalogs(wb) {
  let provider = null
  const host = {
    logger: { warn() {} },
    skills: { registerProvider: (factory) => { provider = factory({ invalidate() {} }) } },
  }
  const info = registerSkills(host, {
    skillsDir: BUNDLED_SKILLS,
    settings: () => wb.service.skillSettings(),
  })
  const offered = async () => new Set((await provider.list()).map((skill) => skill.name))
  return {
    offered: () => provider.list(),
    catalogs: {
      skills: async () => {
        const listed = await offered()
        return {
          registered: true,
          readable: true,
          skills: info.catalog().skills.map((skill) => ({ ...skill, hostListed: listed.has(skill.name) })),
        }
      },
      skillDetail: async (name) => {
        const entry = info.catalog().skills.find((skill) => skill.name === name)
        if (entry === undefined) return null
        const listed = await offered()
        const loaded = await info.load(name)
        return describeSkill({ ...entry, hostListed: listed.has(name) }, { body: loaded.content, version: '0.2.9' })
      },
    },
  }
}

/**
 * Start a workbench, serve its API, load the bundle and mount the page the
 * plugin registered. `token: null` is a caller that presents none.
 */
async function boot({ token = TEST_TOKEN, wiring = null } = {}) {
  resetTime()
  const wb = makeWorkbench()
  // A test that needs catalogs of its own wires them to the store this page's
  // API writes to; one read from another store would never see a change.
  const wired = wiring === null ? null : wiring(wb)
  const api = await startApi(wb.service, wired === null ? {} : { catalogs: wired.catalogs })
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
    // A request is in flight until its body has been read, not only until the
    // headers arrived: a settle that stopped at the headers could hand back a
    // tree the answers had not reached yet.
    const landed = () => { net.inFlight -= 1 }
    return realFetch(target, init).then((response) => {
      const read = response.text.bind(response)
      response.text = () => {
        const body = read()
        return body.then((value) => { landed(); return value }, (cause) => { landed(); throw cause })
      }
      return response
    }, (cause) => { landed(); throw cause })
  }

  const page = renderTree(react.createElement(registered.main, {}), doc)
  page.render()

  const app = {
    wb,
    api,
    wiring: wired,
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

test('the dialog drafts a brief from the intent, says who wrote it, and the draft stays editable', async () => {
  const app = await boot()
  try {
    const title = 'Smoke: drafted brief'
    let tree = await app.settle()
    app.click(findByTestId(tree, 'new-task'))
    tree = await app.settle()
    findByTestId(tree, 'task-title-input').props.onChange({ target: { value: title } })
    findByTestId(tree, 'task-objective-input').props.onChange({
      target: { value: '整理发布说明。列出升级注意事项。' },
    })
    tree = await app.settle()
    const button = findByTestId(tree, 'task-draft-brief')
    assert.equal(button.props.disabled, false)
    app.click(button)
    tree = await app.settle()

    assert.ok(findByTestId(tree, 'create-plan'), 'the brief step is open')
    // The simulator has no drafting agent, so the rules wrote the brief — and
    // the dialog says so instead of passing it off as a model's.
    const note = findByTestId(tree, 'create-drafted-by')
    assert.ok(note !== null)
    assert.match(textOf(note), /规则/)
    assert.equal(findByTestId(tree, 'task-scope-input').props.value, '整理发布说明。\n列出升级注意事项。')
    assert.notEqual(findByTestId(tree, 'task-acceptance-input').props.value, '')

    app.click(findByTestId(tree, 'task-create-draft'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'create-dialog'), null)

    const listed = await apiJson(app.api.base, '/queries/work-items?status=all&limit=50')
    assert.equal(listed.status, 200)
    const value = listed.body.value
    const items = Array.isArray(value) ? value : value.items
    const created = items.find((item) => item.title === title)
    assert.ok(created !== undefined, 'the drafted task exists on the server')
    assert.deepEqual(created.scope, ['整理发布说明。', '列出升级注意事项。'])
    assert.ok(created.acceptanceCriteria.length > 0)
  } finally {
    await app.close()
  }
})

test('the activity explorer inspects raw entries and analytics renders live trends', async () => {
  const app = await boot()
  try {
    makeTask(app.wb.service, { title: 'Smoke: analytics subject' })
    const ran = app.wb.service.createWorkItem({
      title: 'Smoke: research run',
      objective: 'Produce a short research report for the analytics tab.',
      acceptanceCriteria: ['report exists'],
      type: 'research',
      status: 'ready',
    })
    app.wb.service.transition({ id: ran.id, to: 'queued', expectedRevision: ran.revision }, 'human:local')
    for (let i = 0; i < 30; i += 1) {
      const summary = app.wb.service.dispatch({ limit: 25 })
      if (summary.claimed === 0) break
    }
    let tree = await app.settle()
    assert.ok(findByTestId(tree, 'tab-activity'))
    assert.ok(findByTestId(tree, 'tab-analytics'))

    app.click(findByTestId(tree, 'tab-activity'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'activity-page'))
    assert.equal(findByTestId(tree, 'activity-error'), null)
    assert.ok(findByTestId(tree, 'activity-list'))
    assert.ok(app.net.calls.some((url) => url.includes('/queries/activity-global')))

    const inspect = findAll(tree, 'button')
      .find((node) => String(node.props['data-testid'] ?? '').startsWith('activity-inspect-'))
    assert.ok(inspect, 'each entry can open its inspector')
    app.click(inspect)
    tree = await app.settle()
    const inspector = findAll(tree, 'div')
      .find((node) => String(node.props['data-testid'] ?? '').startsWith('activity-inspector-'))
    assert.ok(inspector, 'the advanced inspector opens beside the readable line')
    assert.ok(findAll(inspector, 'pre').length === 1, 'the raw payload is shown as JSON')
    assert.ok(textOf(inspector).length > 0)

    findByTestId(tree, 'activity-kind').props.onChange({ target: { value: 'system' } })
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'activity-error'), null)
    assert.ok(findByTestId(tree, 'activity-list'))

    app.click(findByTestId(tree, 'tab-analytics'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'analytics-page'))
    assert.equal(findByTestId(tree, 'analytics-error'), null)
    assert.ok(findByTestId(tree, 'analytics-tiles'))
    for (const key of ['open', 'completed', 'cycle', 'runs', 'assignments']) {
      assert.ok(findByTestId(tree, `analytics-tile-${key}`), `tile ${key}`)
    }
    const tasksCard = findByTestId(tree, 'analytics-card-tasks')
    assert.ok(tasksCard)
    assert.ok(findAll(tasksCard, 'svg').length === 1, 'the task trend draws a line chart')
    assert.ok(findByTestId(tree, 'analytics-card-runs'))
    assert.ok(findByTestId(tree, 'analytics-table-tasks'))
    assert.ok(findByTestId(tree, 'analytics-roles'))
    assert.ok(app.net.calls.some((url) => url.includes('/queries/analytics')))

    app.click(findByTestId(tree, 'analytics-range-7'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'analytics-range-7').props['aria-pressed'], 'true')
    assert.ok(app.net.calls.some((url) => /\/queries\/analytics\?days=7/.test(String(url))))
    assert.equal(findByTestId(tree, 'analytics-error'), null)
  } finally {
    await app.close()
  }
})

test('the board moves cards between project and agent lanes with confirm and undo', async () => {
  const app = await boot()
  try {
    const project = app.wb.service.createProject({ title: 'Smoke lane project' })
    const task = makeTask(app.wb.service, { title: 'Smoke: lane card' })
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-work'))
    tree = await app.settle()

    app.click(findByTestId(tree, 'board-view-options-toggle'))
    tree = await app.settle()
    findByTestId(tree, 'board-group').props.onChange({ target: { value: 'project' } })
    tree = await app.settle()
    assert.ok(findByTestId(tree, `board-lane-head-project-${project.id}`), 'an empty project still has a lane')

    const card = findAll(tree, '.wb-board-card')
      .find((node) => findByTestId(node, `board-${task.id}`) !== null)
    assert.ok(card)
    assert.equal(card.props.draggable, true)
    const dragData = new Map()
    const dataTransfer = {
      setData: (type, value) => dragData.set(type, value),
      getData: (type) => dragData.get(type) ?? '',
      effectAllowed: '', dropEffect: '',
    }
    card.props.onDragStart({ dataTransfer, preventDefault() {} })
    tree = await app.settle()
    const projectHead = findByTestId(tree, `board-lane-head-project-${project.id}`)
    assert.equal(typeof projectHead.props.onDrop, 'function')
    projectHead.props.onDrop({ preventDefault() {}, stopPropagation() {}, dataTransfer })
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'board-confirm'), 'a project move asks first')
    app.click(findByTestId(tree, 'board-confirm-ok'))
    tree = await app.settle()
    assert.equal(app.wb.service.getWorkItem(task.id).workItem.projectId, project.id)
    assert.ok(findByTestId(tree, 'board-undo'))
    app.click(findByTestId(tree, 'board-undo'))
    tree = await app.settle()
    assert.notEqual(app.wb.service.getWorkItem(task.id).workItem.projectId, project.id)

    if (findByTestId(tree, 'board-group') === null) {
      app.click(findByTestId(tree, 'board-view-options-toggle'))
      tree = await app.settle()
    }
    findByTestId(tree, 'board-group').props.onChange({ target: { value: 'agent' } })
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'board-lane-head-agent-analyst'), 'an empty role lane is a drop target')
    assert.ok(findByTestId(tree, 'board-lane-head-agent-none'), 'unassigned cards have a lane')

    const agentCard = findAll(tree, '.wb-board-card')
      .find((node) => findByTestId(node, `board-${task.id}`) !== null)
    const agentData = new Map()
    const agentTransfer = {
      setData: (type, value) => agentData.set(type, value),
      getData: (type) => agentData.get(type) ?? '',
      effectAllowed: '', dropEffect: '',
    }
    agentCard.props.onDragStart({ dataTransfer: agentTransfer, preventDefault() {} })
    tree = await app.settle()
    findByTestId(tree, 'board-lane-head-agent-analyst')
      .props.onDrop({ preventDefault() {}, stopPropagation() {}, dataTransfer: agentTransfer })
    tree = await app.settle()
    assert.equal(app.wb.service.getWorkItem(task.id).workItem.agentProfile, 'analyst')
    assert.ok(findByTestId(tree, `board-agent-${task.id}`), 'the card shows its assigned role')
    app.click(findByTestId(tree, 'board-undo'))
    tree = await app.settle()
    assert.equal(app.wb.service.getWorkItem(task.id).workItem.agentProfile, null)
    assert.equal(findByTestId(tree, `board-agent-${task.id}`), null)
  } finally {
    await app.close()
  }
})

test('the inbox snoozes one row, then the rest as a selection, and takes them back', async () => {
  const app = await boot()
  try {
    // Two tasks waiting for a review: each is one row in the Inbox queue.
    const reviewable = (title) => {
      let item = makeTask(app.wb.service, { title, type: 'document', status: 'ready' })
      item = app.wb.service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
      item = app.wb.service.transition({ id: item.id, to: 'in_progress', expectedRevision: item.revision })
      return app.wb.service.transition({ id: item.id, to: 'awaiting_review', expectedRevision: item.revision })
    }
    const a = reviewable('Smoke: inbox one')
    const b = reviewable('Smoke: inbox two')

    let tree = await app.settle()
    app.click(findByTestId(tree, 'focus-view-inbox'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'focus-inbox'))
    assert.ok(findByTestId(tree, `inbox-select-${a.id}`))
    assert.ok(findByTestId(tree, `inbox-select-${b.id}`))
    assert.equal(findByTestId(tree, 'inbox-snoozed'), null)

    // One row on its own: the choices open under it, and it leaves the queue.
    app.click(findByTestId(tree, `inbox-snooze-${a.id}`))
    tree = await app.settle()
    assert.equal(findByTestId(tree, `inbox-snooze-menu-${a.id}`).props.role, 'group')
    app.click(findByTestId(tree, `inbox-snooze-1h-${a.id}`))
    tree = await app.settle()
    assert.equal(findByTestId(tree, `focus-row-${a.id}`), null, 'the snoozed row is out of the queue')
    assert.ok(findByTestId(tree, `focus-row-${b.id}`), 'the other row stays')
    const snoozed = findByTestId(tree, 'inbox-snoozed')
    assert.ok(snoozed)
    assert.match(textOf(snoozed), /Smoke: inbox one/)

    // The rest as a selection, in one call.
    findByTestId(tree, 'inbox-select-all').props.onChange()
    tree = await app.settle()
    assert.match(textOf(findByTestId(tree, 'inbox-selected-count')), /1/)
    app.click(findByTestId(tree, 'inbox-bulk-snooze-tomorrow'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, `focus-row-${b.id}`), null)
    assert.match(textOf(findByTestId(tree, 'inbox-empty')), /稍后提醒/)
    assert.match(textOf(findByTestId(tree, 'inbox-snoozed')), /Smoke: inbox two/)

    // The server holds both: the feed says so, and one restore brings them back.
    const feed = await apiJson(app.api.base, '/queries/notifications')
    assert.equal(feed.body.value.snoozed.length, 2)
    app.click(findByTestId(tree, 'inbox-restore-all'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, `focus-row-${a.id}`))
    assert.ok(findByTestId(tree, `focus-row-${b.id}`))
    assert.equal(findByTestId(tree, 'inbox-snoozed'), null)
  } finally {
    await app.close()
  }
})

test('a trigger is edited in place, and its firing history opens the task it created', async () => {
  const app = await boot()
  try {
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-library'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'triggers-section'))

    // One change per render, as a browser delivers them: each handler reads
    // the form as it was when the control was drawn.
    findByTestId(tree, 'trigger-name').props.onChange({ target: { value: 'Nightly digest' } })
    tree = await app.settle()
    findByTestId(tree, 'trigger-title').props.onChange({ target: { value: 'Write the digest' } })
    tree = await app.settle()
    findByTestId(tree, 'trigger-objective').props.onChange({ target: { value: 'Summarise the day.' } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'trigger-create'))
    tree = await app.settle()

    const edit = findAll(tree, 'button')
      .find((node) => String(node.props['data-testid'] ?? '').startsWith('trigger-edit-'))
    assert.ok(edit, 'the created trigger has an edit control')
    const id = edit.props['data-testid'].slice('trigger-edit-'.length)

    // Editing reuses the form, filled from the row; how it fires is fixed.
    app.click(edit)
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'trigger-name').props.value, 'Nightly digest')
    assert.equal(findByTestId(tree, 'trigger-objective').props.value, 'Summarise the day.')
    assert.equal(findByTestId(tree, 'trigger-kind').props.disabled, true)
    assert.equal(findByTestId(tree, 'trigger-save') !== null, true)
    findByTestId(tree, 'trigger-name').props.onChange({ target: { value: 'Morning digest' } })
    tree = await app.settle()
    findByTestId(tree, 'trigger-objective').props.onChange({ target: { value: 'Summarise the night.' } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'trigger-save'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'trigger-name').props.value, '', 'the form is a create form again')

    const saved = app.wb.service.listTriggers().find((trigger) => trigger.id === id)
    assert.equal(saved.name, 'Morning digest')
    assert.equal(saved.template.objective, 'Summarise the night.')
    assert.equal(saved.template.title, 'Write the digest')

    // Fire it, then read what happened — and go to the task from there.
    app.click(findByTestId(tree, `trigger-fire-${id}`))
    tree = await app.settle()
    app.click(findByTestId(tree, `trigger-history-toggle-${id}`))
    tree = await app.settle()
    const history = findByTestId(tree, `trigger-history-${id}`)
    assert.ok(history)
    assert.match(textOf(history), /Write the digest/)
    const open = findAll(tree, 'button')
      .find((node) => String(node.props['data-testid'] ?? '').startsWith('trigger-run-open-'))
    assert.ok(open, 'a firing that created a task links to it')
    app.click(open)
    tree = await app.settle()
    assert.match(textOf(findByTestId(tree, 'room-title')), /Write the digest/)
  } finally {
    await app.close()
  }
})

test('settings offers manual recovery, and says when there is nothing to recover', async () => {
  const app = await boot()
  try {
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-settings'))
    tree = await app.settle()
    app.click(findByTestId(tree, 'recover'))
    tree = await app.settle()
    const dialog = findByTestId(tree, 'recover-confirm')
    assert.ok(dialog, 'recovering lost work asks first')
    assert.match(textOf(dialog), /15/)
    app.click(findByTestId(tree, 'recover-confirm-ok'))
    tree = await app.settle()
    assert.match(textOf(findByTestId(tree, 'recover-result')), /没有需要恢复的执行/)
  } finally {
    await app.close()
  }
})

test('analytics answers for a custom window, and refuses an impossible one before asking', async () => {
  const app = await boot()
  try {
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-analytics'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'analytics-page'))
    assert.match(textOf(findByTestId(tree, 'analytics-window')), /UTC/)
    // No cost or token figure is invented for a runtime that reports none.
    assert.match(textOf(findByTestId(tree, 'analytics-cost-note')), /不显示估算值/)

    app.click(findByTestId(tree, 'analytics-range-custom'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'analytics-from'))
    assert.ok(findByTestId(tree, 'analytics-to'))
    assert.ok(app.net.calls.some((url) => url.includes('/queries/analytics?from=')))

    // An end before the start is refused here, and no request is made for it.
    const before = app.net.calls.length
    findByTestId(tree, 'analytics-to').props.onChange({ target: { value: '2020-01-01' } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'analytics-apply'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'analytics-range-error'))
    assert.equal(app.net.calls.length, before)

    // A preset takes the control back.
    app.click(findByTestId(tree, 'analytics-range-30'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'analytics-from'), null)
    assert.equal(findByTestId(tree, 'analytics-range-error'), null)
    assert.ok(app.net.calls.some((url) => url.includes('/queries/analytics?days=30')))
  } finally {
    await app.close()
  }
})

test('a skill is switched off in the Library, and the host stops offering it', async () => {
  const app = await boot({ wiring: skillCatalogs })
  try {
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-library'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'library-page'))
    assert.ok(findByTestId(tree, 'library-skill-architect'))
    assert.equal(findByTestId(tree, 'library-skill-off-architect'), null)

    app.click(findByTestId(tree, 'library-skill-architect'))
    tree = await app.settle()
    const card = findByTestId(tree, 'library-skill-detail')
    assert.ok(card, 'the detail card opens')
    assert.equal(textOf(findByTestId(tree, 'library-skill-state')), '已启用')

    // The evaluation says what it checked; each check names a source.
    assert.match(textOf(findByTestId(tree, 'library-skill-evaluation-summary')), /4\/4/)
    for (const id of ['offered', 'metadata', 'body', 'io']) {
      assert.ok(findByTestId(tree, `library-skill-check-${id}`), `check ${id}`)
    }
    // What the skill takes and leaves behind is declared, not guessed.
    assert.match(textOf(card), /The change being designed/)
    assert.match(textOf(card), /A decision record/)
    assert.match(textOf(card), /随插件 0\.2\.9 发布/)
    assert.match(textOf(card), /宿主不记录/)

    // Switch it off: the card, the row and the host all follow.
    app.click(findByTestId(tree, 'library-skill-toggle'))
    tree = await app.settle()
    assert.equal(textOf(findByTestId(tree, 'library-skill-state')), '已停用')
    assert.ok(findByTestId(tree, 'library-skill-off-architect'), 'the list row says so too')
    assert.equal(app.wb.service.skillSettings().architect.enabled, false)
    assert.ok(!(await app.wiring.offered()).some((skill) => skill.name === 'architect'))
    assert.equal(findByTestId(tree, 'library-skill-save-error'), null)
    assert.match(textOf(findByTestId(tree, 'library-skill-evaluation-summary')), /4\/4/)

    // And back on.
    app.click(findByTestId(tree, 'library-skill-toggle'))
    tree = await app.settle()
    assert.equal(textOf(findByTestId(tree, 'library-skill-state')), '已启用')
    assert.equal(findByTestId(tree, 'library-skill-off-architect'), null)
    assert.ok((await app.wiring.offered()).some((skill) => skill.name === 'architect'))

    // Narrow who may invoke it: the model loses it, the user keeps it, and
    // the last caller left cannot be taken away.
    findByTestId(tree, 'library-skill-model').props.onChange({ target: { checked: false } })
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'library-skill-model').props.checked, false)
    assert.equal(findByTestId(tree, 'library-skill-user').props.checked, true)
    assert.equal(findByTestId(tree, 'library-skill-user').props.disabled, true)
    assert.deepEqual(
      (await app.wiring.offered()).find((skill) => skill.name === 'architect').invocation,
      { modelInvocable: false, userInvocable: true },
    )
  } finally {
    await app.close()
  }
})

test('a command on a project page leaves unsaved brief and policy edits alone', async () => {
  const app = await boot()
  try {
    const project = app.wb.service.createProject({ title: 'Smoke: drafts survive' })
    const other = app.wb.service.createProject({ title: 'Smoke: another project' })
    app.click(findByTestId(await app.settle(), 'tab-projects'))
    app.click(findByTestId(await app.settle(), `project-open-${project.id}`))
    let tree = await app.settle()

    // An unsaved brief...
    app.click(findByTestId(tree, 'project-tab-context'))
    tree = await app.settle()
    findByTestId(tree, 'project-brief-input').props.onChange({ target: { value: 'Typed, not saved' } })
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'project-context-save').props.disabled, false)

    // ...and an unsaved policy choice.
    app.click(findByTestId(tree, 'project-tab-policy'))
    tree = await app.settle()
    findByTestId(tree, 'project-policy-network').props.onChange({ target: { value: 'none' } })
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'project-policy-save').props.disabled, false)

    // Adding a note and recording a decision each reload the project.
    app.click(findByTestId(tree, 'project-tab-knowledge'))
    tree = await app.settle()
    findByTestId(tree, 'knowledge-title').props.onChange({ target: { value: 'A note' } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'knowledge-add'))
    tree = await app.settle()
    assert.equal(app.wb.service.getProjectDetail(project.id).knowledge.length, 1)

    app.click(findByTestId(tree, 'project-tab-decisions'))
    tree = await app.settle()
    findByTestId(tree, 'decision-title').props.onChange({ target: { value: 'Ship on Friday' } })
    tree = await app.settle()
    findByTestId(tree, 'decision-text').props.onChange({ target: { value: 'The notes are ready' } })
    tree = await app.settle()
    app.click(findByTestId(tree, 'decision-add'))
    tree = await app.settle()
    assert.equal(app.wb.service.getProjectDetail(project.id).decisions.length, 1)

    app.click(findByTestId(tree, 'project-tab-context'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'project-brief-input').props.value, 'Typed, not saved')
    assert.equal(findByTestId(tree, 'project-context-save').props.disabled, false, 'it is still unsaved')
    app.click(findByTestId(tree, 'project-tab-policy'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'project-policy-network').props.value, 'none')
    assert.equal(findByTestId(tree, 'project-policy-save').props.disabled, false, 'it is still unsaved')

    // Saving each one stores it, and the form rests.
    app.click(findByTestId(tree, 'project-policy-save'))
    tree = await app.settle()
    assert.equal(app.wb.service.getProjectDetail(project.id).project.policy.network, 'none')
    assert.equal(findByTestId(tree, 'project-policy-save').props.disabled, true)
    app.click(findByTestId(tree, 'project-tab-context'))
    tree = await app.settle()
    app.click(findByTestId(tree, 'project-context-save'))
    tree = await app.settle()
    assert.equal(app.wb.service.getProjectDetail(project.id).project.contextJson.brief, 'Typed, not saved')
    assert.equal(findByTestId(tree, 'project-context-save').props.disabled, true)

    // A draft belongs to its project: opening another one shows that one's
    // brief, not what was typed here.
    app.click(findByTestId(tree, 'project-back'))
    tree = await app.settle()
    app.click(findByTestId(tree, `project-open-${other.id}`))
    tree = await app.settle()
    app.click(findByTestId(tree, 'project-tab-context'))
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'project-brief-input').props.value, '')
  } finally {
    await app.close()
  }
})

test('a project policy lowers the tool-call ceiling from its policy tab', async () => {
  const app = await boot()
  try {
    const project = app.wb.service.createProject({ title: 'Smoke: ceiling' })
    app.click(findByTestId(await app.settle(), 'tab-projects'))
    app.click(findByTestId(await app.settle(), `project-open-${project.id}`))
    app.click(findByTestId(await app.settle(), 'project-tab-policy'))
    let tree = await app.settle()

    const field = findByTestId(tree, 'project-policy-max-tool-calls')
    assert.equal(field.props.value, '', 'nothing is set until a person sets it')
    field.props.onChange({ target: { value: '80' } })
    tree = await app.settle()
    assert.equal(findByTestId(tree, 'project-policy-save').props.disabled, false)
    app.click(findByTestId(tree, 'project-policy-save'))
    tree = await app.settle()

    assert.deepEqual(app.wb.service.getProjectDetail(project.id).project.policy.budget, { maxToolCalls: 80 })
    assert.equal(findByTestId(tree, 'project-policy-max-tool-calls').props.value, 80)
    assert.equal(findByTestId(tree, 'project-policy-save').props.disabled, true)
  } finally {
    await app.close()
  }
})

test('only the wakeup rule with state of its own can be paused; the others say the run engine drives them', async () => {
  const app = await boot()
  try {
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-library'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'wakeup-rules'))

    // The one rule a sweep reads can be paused and resumed.
    assert.ok(findByTestId(tree, 'wakeup-pause-review-overdue'))
    // The three the run engine drives offer no control at all.
    for (const id of ['dependency-released', 'delivery-review', 'input-answered']) {
      assert.equal(findByTestId(tree, `wakeup-pause-${id}`), null, id)
      assert.equal(findByTestId(tree, `wakeup-resume-${id}`), null, id)
      assert.ok(findByTestId(tree, `wakeup-engine-${id}`), id)
    }

    app.click(findByTestId(tree, 'wakeup-pause-review-overdue'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'wakeup-paused-review-overdue'))
    assert.ok(findByTestId(tree, 'wakeup-resume-review-overdue'))
    app.click(findByTestId(tree, 'wakeup-resume-review-overdue'))
    tree = await app.settle()
    assert.ok(findByTestId(tree, 'wakeup-pause-review-overdue'))
  } finally {
    await app.close()
  }
})

test('a detail poll that fires while a command reloads the task cannot cancel that reload', async () => {
  const app = await boot()
  try {
    const task = makeTask(app.wb.service, { title: 'Reload me' })
    let tree = await app.settle()
    app.click(findByTestId(tree, 'tab-work'))
    tree = await app.settle()
    app.click(findByTestId(tree, `board-${task.id}`))
    tree = await app.settle()
    assert.ok(textOf(findByTestId(tree, 'room-title')).includes('Reload me'))

    // Hold the next read of the task: the one a command asks for once it ran.
    const realFetch = globalThis.fetch
    let release = null
    let holdNext = false
    globalThis.fetch = (url, init) => {
      // The one task, not the list: `/queries/work-items` contains this prefix.
      if (holdNext && /\/queries\/work-item\?/.test(String(url))) {
        holdNext = false
        return new Promise((resolve, reject) => {
          release = () => { realFetch(url, init).then(resolve, reject) }
        })
      }
      return realFetch(url, init)
    }

    holdNext = true
    findByTestId(tree, 'task-transition').props.onChange({ target: { value: 'ready' } })
    for (let round = 0; round < 400 && release === null; round += 1) await drain()
    assert.ok(release !== null, 'the command asked for the task again, and that read is in flight')
    tree = await app.settle()

    // The 2 s poll fires while that read is in flight, and answers first.
    app.wb.service.updateWorkItem({ id: task.id, title: 'Renamed before the poll', expectedRevision: app.wb.service.getWorkItem(task.id).workItem.revision }, 'human:other')
    advance(2000)
    tree = await app.settle()
    assert.ok(textOf(findByTestId(tree, 'room-title')).includes('Renamed before the poll'))

    // What the command's reload reads now is newer than the poll's answer, and
    // it has to land: the command must not report success over a stale room.
    app.wb.service.updateWorkItem({ id: task.id, title: 'Renamed after the poll', expectedRevision: app.wb.service.getWorkItem(task.id).workItem.revision }, 'human:other')
    release()
    tree = await app.settle()
    assert.ok(textOf(findByTestId(tree, 'room-title')).includes('Renamed after the poll'))
  } finally {
    await app.close()
  }
})
