// Behavioural half of the frontend guards. The shape assertions in
// tests/client-defects.test.js cannot see what the shared hooks actually do, so
// this file drives them through the harness in client-harness.js: the same
// bundle, evaluated with a stub host, a fake DOM and controllable timers, under
// a minimal React. Enough to prove the contracts a static assertion cannot: a
// slow poll never overwrites a newer answer, a dialog gives focus back when it
// closes, and the board and the room share one read per tick.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { advance, drain, loadInternals, makeNode, resetTime, root, timers } from './client-harness.js'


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

test('usePolling: a tick does not stack on one that has not answered, and a slow answer cannot overwrite a newer one', async () => {
  resetTime()
  const { usePolling, useRequestSeq, react, mount } = loadInternals()
  const written = []
  let releaseSlow = null
  let asked = 0
  let take = null
  const instance = mount(() => {
    const [value, setValue] = react.useState('initial')
    const nextTicket = useRequestSeq()
    take = nextTicket
    usePolling(async () => {
      asked += 1
      const mine = asked
      if (mine === 1) await new Promise((resolve) => { releaseSlow = resolve })
      // Deliberately does not look at the guard: the hook has to refuse the
      // stale write on its own.
      return () => { written.push(mine); setValue(`answer-${mine}`) }
    }, 100, true, nextTicket)
    return value
  })

  advance(100)
  await drain()
  assert.equal(asked, 1, 'the first tick asked')
  advance(100)
  await drain()
  assert.equal(asked, 1, 'the second tick waits for the first answer instead of stacking on it')
  assert.deepEqual(written, [])

  // A newer ticket — a manual refresh — makes the slow answer stale.
  take()
  releaseSlow()
  await drain()
  assert.deepEqual(written, [], 'the slow answer was dropped')

  advance(100)
  await drain()
  assert.equal(asked, 2, 'the next tick asks again once the first has settled')
  assert.deepEqual(written, [2], 'the newer answer was written')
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
const ok = (value) => ({ status: 200, ok: true, text: async () => JSON.stringify({ ok: true, value }) })

test('useWorkbenchData: a poll tick that fires during a refresh cannot cancel its write', async () => {
  resetTime()
  const { useWorkbenchData, usePolling, react, mount } = loadInternals()
  let releaseSettings = null
  let overviewCalls = 0
  let projectCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes('/queries/settings')) {
      await new Promise((resolve) => { releaseSettings = resolve })
    }
    if (url.includes('/queries/overview')) return ok({ stamp: overviewCalls += 1 })
    if (url.includes('/queries/projects')) return ok([{ id: `prj_${projectCalls += 1}` }])
    return ok([])
  }

  let data = null
  const instance = mount(() => {
    data = useWorkbenchData()
    usePolling(data.loadOverview, 2000, true, data.nextTicket)
    return null
  })

  // The command has finished; its refresh is still waiting on the host when
  // the 2 s poll asks and answers.
  const commandRefresh = data.refresh()
  advance(2000)
  await drain()
  instance.render()
  assert.equal(data.overview.stamp, 2, 'the poll painted the newer overview')

  releaseSettings()
  assert.equal(await commandRefresh, true, 'the refresh says its write landed')
  await drain()
  instance.render()
  assert.deepEqual(data.projects, [{ id: 'prj_1' }], 'what only a refresh reads is painted')
  assert.notEqual(data.lastSyncedAt, null, 'a refresh that landed claims its sync')
  assert.equal(data.overview.stamp, 1, 'and its own read wins over the poll that answered first')
  instance.unmount()
})

test('useWorkbenchData: a poll answer that started before a refresh never repaints it', async () => {
  resetTime()
  const { useWorkbenchData, usePolling, react, mount } = loadInternals()
  let releaseOverview = null
  let overviewCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes('/queries/overview')) {
      overviewCalls += 1
      if (overviewCalls === 1) await new Promise((resolve) => { releaseOverview = resolve })
      return ok({ stamp: overviewCalls })
    }
    if (url.includes('/queries/projects')) return ok([{ id: 'prj_1' }])
    return ok([])
  }

  let data = null
  const instance = mount(() => {
    data = useWorkbenchData()
    usePolling(data.loadOverview, 2000, true, data.nextTicket)
    return null
  })

  advance(2000)
  await drain()
  assert.equal(overviewCalls, 1, 'the poll is waiting on the host')

  assert.equal(await data.refresh(), true)
  await drain()
  instance.render()
  assert.equal(data.overview.stamp, 2, 'the refresh painted')

  releaseOverview()
  await drain()
  instance.render()
  assert.equal(data.overview.stamp, 2, 'the older answer was dropped, not painted')
  instance.unmount()
})

test('useWorkbenchData: a refresh that a later refresh overtook says its write was dropped', async () => {
  resetTime()
  const { useWorkbenchData, react, mount } = loadInternals()
  let releaseFirst = null
  let settingsCalls = 0
  globalThis.fetch = async (url) => {
    if (url.includes('/queries/settings')) {
      settingsCalls += 1
      if (settingsCalls === 1) await new Promise((resolve) => { releaseFirst = resolve })
      return ok({ call: settingsCalls })
    }
    if (url.includes('/queries/overview')) return ok({ stamp: settingsCalls })
    return ok([])
  }

  let data = null
  const instance = mount(() => { data = useWorkbenchData(); return null })
  const first = data.refresh()
  const second = data.refresh()
  assert.equal(await second, true)

  releaseFirst()
  assert.equal(await first, false, 'a dropped write is reported, not swallowed')
  await drain()
  instance.render()
  assert.deepEqual(data.settings, { call: 2 }, 'the newer read is what stays')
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

test('BriefRoom: a criterion row toggles required/optional and keeps ids and verifiers', async () => {
  resetTime()
  const ctx = loadInternals(['BriefRoom', 'en'])
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({
      path: String(url).replace(/^.*\/workbench\/api/, ''),
      body: init?.body === undefined ? null : JSON.parse(init.body),
    })
    return {
      status: 200,
      text: async () => JSON.stringify({ ok: true, value: {} }),
    }
  }
  const t = (key) => ctx.en[key] ?? key
  const item = {
    id: 'wi_1', revision: 7, status: 'in_progress',
    objective: 'Write the notes', context: null,
    acceptanceCriteria: [
      { id: 'ac_1', description: 'Notes list every change', required: true, status: 'passed', verifierType: 'agent' },
      { id: 'ac_2', description: 'Polished wording', required: false, status: 'pending', verifierType: 'human' },
    ],
  }
  const notices = []
  const props = {
    detail: { attachments: [] },
    t,
    act: async (fn, notice) => { const result = await fn(); notices.push(notice); return result },
    busy: false,
    showNotice() {},
    item,
    roomClosed: false,
    openEvidence() {},
    editingCriteria: false,
    canAddCriteria: true,
    setRoomTab() {},
    guidance: '',
    setGuidance() {},
    openAttachment: null,
    setOpenAttachment() {},
    attachmentInputRef: { current: null },
    scopeBlock: [],
    exclusionBlock: [],
    factsRail: null,
    openCriteriaEditor() {},
    criteriaEditor: null,
  }
  const app = ctx.mount(ctx.BriefRoom, props)
  let toggle = null
  walk(app.render(), (node) => {
    if (node.props?.['data-testid'] === 'criterion-toggle-ac_1') toggle = node
  })
  assert.notEqual(toggle, null, 'an open task shows the required flag as a button')
  assert.equal(toggle.type, 'button')
  assert.equal(toggle.props['aria-label'], ctx.en.criterionToggleAria
    .replace('{description}', 'Notes list every change')
    .replace('{state}', ctx.en.criteriaRequired))

  await toggle.props.onClick()
  await drain()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/commands/update-work-item')
  assert.deepEqual(calls[0].body, {
    id: 'wi_1',
    expectedRevision: 7,
    acceptanceCriteria: [
      { id: 'ac_1', description: 'Notes list every change', required: false, verifierType: 'agent' },
      { id: 'ac_2', description: 'Polished wording', required: false, verifierType: 'human' },
    ],
  })
  assert.equal(notices[0], ctx.en.criterionNowOptional)

  let optionalToggle = null
  walk(app.render(), (node) => {
    if (node.props?.['data-testid'] === 'criterion-toggle-ac_2') optionalToggle = node
  })
  assert.notEqual(optionalToggle, null)
  assert.equal(optionalToggle.props['aria-label'], ctx.en.criterionToggleAria
    .replace('{description}', 'Polished wording')
    .replace('{state}', ctx.en.criteriaOptional))
  await optionalToggle.props.onClick()
  await drain()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.acceptanceCriteria[1].required, true)
  assert.equal(notices[1], ctx.en.criterionNowRequired)

  // A closed task renders the same flags as plain text.
  const closed = ctx.mount(ctx.BriefRoom, {
    ...props, item: { ...item, status: 'completed' }, canAddCriteria: false, roomClosed: true,
  })
  let closedToggle = null
  let closedSpan = null
  walk(closed.render(), (node) => {
    if (node.props?.['data-testid'] === 'criterion-toggle-ac_1') closedToggle = node
    if (node.type === 'span' && node.props?.className === 'wb-criterion-required') closedSpan = node
  })
  assert.equal(closedToggle, null)
  assert.notEqual(closedSpan, null)
})

// ── the shared run store ─────────────────────────────────────────────────────
test('useRunDetail: one run is one request per tick however many panels show it', async () => {
  resetTime()
  const { createRunStore, mount } = loadInternals(['createRunStore'])
  const reads = []
  const store = createRunStore(async (runId) => {
    reads.push(runId)
    return {
      run: { id: runId, status: 'running' },
      stages: [{ id: 's1', stageId: 'reproduce', status: 'running' }],
    }
  })
  const use = (live) => mount(() => store.useRunDetail('run_1', 3, live))
  const stages = use(true) // the stage chips
  const phase = use(true) // the phase chips
  await drain()
  assert.deepEqual(reads, ['run_1'], 'two panels shared the first read')
  const payload = stages.render()
  assert.equal(payload.run.status, 'running')
  assert.equal(phase.render(), payload, 'both panels see the same payload')

  advance(2000)
  await drain()
  assert.deepEqual(reads, ['run_1', 'run_1'], 'one tick is one request')

  advance(2000)
  await drain()
  assert.equal(reads.length, 3)
  assert.equal(store.size(), 1)

  stages.unmount()
  phase.unmount()
  advance(0)
  assert.equal(store.size(), 0, 'nothing is remembered for a run nobody shows')
  advance(10000)
  await drain()
  assert.equal(reads.length, 3, 'and nothing keeps asking')
})

test('useRunDetail: a run that is not live is read once per revision, and a failed read is tried again', async () => {
  resetTime()
  const { createRunStore, mount } = loadInternals(['createRunStore'])
  let reads = 0
  let fail = false
  const store = createRunStore(async (runId) => {
    reads += 1
    if (fail) throw new Error('host is down')
    return { run: { id: runId, status: 'completed' }, stages: [] }
  })
  let revision = 1
  const panel = mount(() => store.useRunDetail('run_2', revision, false))
  await drain()
  assert.equal(reads, 1)
  assert.equal(panel.render().run.status, 'completed')
  advance(10000)
  await drain()
  assert.equal(reads, 1, 'a finished run is not polled')

  fail = true
  revision = 2
  panel.render()
  await drain()
  assert.equal(reads, 2, 'a new revision asks again')
  assert.equal(panel.render().run.status, 'completed', 'a failed read keeps what was shown')

  fail = false
  revision = 3
  panel.render()
  await drain()
  assert.equal(reads, 3)
  assert.equal(panel.render().run.status, 'completed')
  panel.unmount()
  advance(0)
  assert.equal(store.size(), 0)
})

// ── refusals say what they were refused for ──────────────────────────────────
test('conflictNotice: a conflict says which kind of conflict it is', () => {
  const { conflictNotice, statusLabel, zh, en } = loadInternals(['conflictNotice', 'statusLabel', 'zh', 'en'])
  const t = (key) => {
    assert.ok(key in zh && key in en, `both dictionaries have ${key}`)
    return en[key]
  }
  const stale = {
    code: 'CONFLICT',
    message: 'work item was modified by another command',
    details: { expectedRevision: 3, actualRevision: 4 },
  }
  const gate = {
    code: 'CONFLICT',
    message: 'required acceptance criteria are not verified',
    details: { reason: 'unverified_criteria', unmet: [{ index: 0 }, { index: 1 }] },
  }
  const deliverable = {
    code: 'CONFLICT',
    message: 'the primary deliverable is not accepted',
    details: { reason: 'deliverable_not_accepted', artifactId: 'art_1', status: 'pending' },
  }
  const closed = {
    code: 'CONFLICT',
    message: 'the task is closed; its deliverable can no longer be accepted',
    details: { reason: 'task_closed', status: 'completed' },
  }
  assert.equal(conflictNotice(stale, t).text, en.conflict)
  assert.equal(conflictNotice(gate, t).text, en.conflictCriteria.replace('{count}', '2'))
  assert.equal(
    conflictNotice({ ...gate, details: { ...gate.details, unmet: [{ index: 0 }] } }, t).text,
    en.conflictCriteriaOne,
  )
  assert.equal(
    conflictNotice({ code: 'CONFLICT', message: 'x', details: { reason: 'no_acceptance_criteria', unmet: [] } }, t).text,
    en.conflictNoCriteria,
  )
  assert.equal(conflictNotice(deliverable, t).text, en.conflictDeliverable)
  const closedNotice = conflictNotice(closed, t)
  assert.equal(closedNotice.text, en.conflictTaskClosed.replace('{status}', statusLabel('completed', t)))
  assert.equal(closedNotice.tone, 'error')
  assert.equal(conflictNotice({ code: 'CONFLICT', message: 'dependency would create a cycle' }, t).text, en.planCycleHint)
  // The four refusals the review found all read differently from one another.
  const texts = new Set([stale, gate, deliverable, closed].map((error) => conflictNotice(error, t).text))
  assert.equal(texts.size, 4)
  // Anything else keeps the server's own words for the tooltip.
  const other = conflictNotice({
    code: 'CONFLICT', message: 'only a blocked run can be retried', details: { status: 'running' },
  }, t)
  assert.equal(other.text, en.conflictRefused)
  assert.equal(other.detail, 'only a blocked run can be retried')
  assert.equal(other.tone, 'error')
})

test('completionBlockText: the board says what is missing before it offers "completed"', () => {
  const { completionBlockText, zh, en } = loadInternals(['completionBlockText', 'zh', 'en'])
  const t = (key) => {
    assert.ok(key in zh && key in en, `both dictionaries have ${key}`)
    return en[key]
  }
  assert.equal(completionBlockText({ ok: true, reason: null, unmet: 0 }, t), '')
  assert.equal(completionBlockText(null, t), '')
  assert.equal(
    completionBlockText({ ok: false, reason: 'no_acceptance_criteria', unmet: 0 }, t),
    en.completeBlockedNoCriteria,
  )
  assert.equal(
    completionBlockText({ ok: false, reason: 'deliverable_not_accepted', unmet: 0 }, t),
    en.completeBlockedDeliverable,
  )
  assert.equal(completionBlockText({ ok: false, reason: 'unverified_criteria', unmet: 1 }, t), en.completeBlockedOne)
  assert.equal(
    completionBlockText({ ok: false, reason: 'unverified_criteria', unmet: 3 }, t),
    en.completeBlocked.replace('{count}', '3'),
  )
})

// ── the board's cards share the room's run reads ─────────────────────────────
test('useRunSummaries: the board and the room share one read per tick, and a finished run is read once', async () => {
  resetTime()
  const { createRunStore, mount } = loadInternals(['createRunStore'])
  const reads = []
  const store = createRunStore(async (runId) => {
    reads.push(runId)
    return { run: { id: runId, status: 'running' }, stages: [] }
  })
  let ids = ['run_1', 'run_2']
  let liveIds = ['run_1']
  const board = mount(() => store.useRunSummaries(ids, liveIds))
  const panel = mount(() => store.useRunDetail('run_1', 1, true))
  await drain()
  assert.deepEqual(reads, ['run_1', 'run_2'], 'each run is read once, though two places show run_1')
  assert.deepEqual(Object.keys(board.render()).sort(), ['run_1', 'run_2'])

  advance(2000)
  await drain()
  assert.equal(reads.filter((id) => id === 'run_1').length, 2, 'the live run is read once per tick')
  assert.equal(reads.filter((id) => id === 'run_2').length, 1, 'the finished run is not polled')

  // run_1's task leaves in_progress and the room closes: the board re-reads
  // once for the final state, and then nothing is polled.
  panel.unmount()
  liveIds = []
  board.render()
  await drain()
  assert.equal(reads.filter((id) => id === 'run_1').length, 3, 'the flip re-reads once')
  advance(10000)
  await drain()
  assert.equal(reads.length, 4)

  board.unmount()
  advance(0)
  assert.equal(store.size(), 0)
})

// ── waiting reasons are said in the reader's language ────────────────────────
test('transitionReasonText: every fixed reason the server writes is translated', () => {
  const { transitionReasonText } = loadInternals(['transitionReasonText'])
  const t = (key) => key
  const cases = [
    ['run finished; every criterion needs a human verdict', 'event_reason_run_finished'],
    ['stage implement failed: exit code 2', 'event_reason_stage_failed'],
    ['approval apr_1 pending for publish', 'event_reason_approval_pending'],
    ['setup script timed out after 120000 ms', 'event_reason_setup_timeout'],
    ['setup script failed with exit code 1', 'event_reason_setup_failed'],
    ['paused by you', 'event_reason_paused'],
    ['run canceled', 'event_reason_run_canceled'],
    ['blocked from Workbench UI', 'event_reason_blocked_ui'],
    ['approval resolved; run resumed', 'event_reason_approval_resolved'],
    ['workspace scope requires an explicit read-only mount', 'workspaceScopeBlockedShort'],
  ]
  for (const [reason, key] of cases) {
    assert.equal(transitionReasonText(reason, t), key, reason)
  }
  // A note a person or a model wrote is not a fixed sentence: it stays as written.
  assert.equal(transitionReasonText('wait for the vendor to reply', t), '')

  // The server still writes exactly these; a changed sentence fails here, so
  // the mapping cannot silently fall behind.
  const runs = readFileSync(path.join(root, 'src/application/runs.js'), 'utf8')
  const literals = [
    'run finished; every criterion needs a human verdict',
    'stage ${assignment.stageId} failed: ${message}',
    'approval ${approval.id} pending for ${action.type}',
    'setup script timed out after ${prepared.setup.durationMs} ms',
    'setup script failed with exit code ${prepared.setup.code ?? prepared.setup.signal}',
    'paused by you',
    'run canceled',
  ]
  for (const literal of literals) {
    assert.ok(runs.includes(literal), `runs.js still writes: ${literal}`)
  }
})

test('useDialog: Tab stays inside a dialog that handles its own keys', () => {
  const ctx = loadInternals()
  const { doc } = ctx
  const { instance, dialog } = mountDialog(ctx, { onClose: () => {} })
  const first = makeNode(doc, 'first')
  const last = makeNode(doc, 'last')
  // A bare confirm puts the handler on the dialog itself, not on a backdrop
  // around it: `querySelector` alone never finds it.
  const root = {
    matches: (selector) => selector.includes('alertdialog'),
    querySelectorAll: () => [first, last],
    contains: (node) => node === first || node === last,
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

test('useScrollEdges: every strip stays observed, not only the last one', () => {
  const created = []
  class CountingObserver {
    constructor(fn) {
      this.fn = fn
      // A resize observer is disconnected once while it is being set up, so
      // what matters is whether it is observing when the test looks.
      this.observing = false
      created.push(this)
    }
    observe() { this.observing = true }
    disconnect() { this.observing = false }
  }
  const { useScrollEdges, mount } = loadInternals(['useScrollEdges'])
  // The harness installs observers that do nothing; these count what the hook
  // attaches and what it releases.
  globalThis.ResizeObserver = CountingObserver
  globalThis.MutationObserver = CountingObserver
  let track = null
  const instance = mount(() => {
    track = useScrollEdges()
    return null
  })
  // A grouped board hands the same callback to every lane.
  const strip = (name) => ({
    name,
    children: [],
    scrollWidth: 100,
    clientWidth: 100,
    scrollLeft: 0,
    getAttribute: () => null,
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
  })
  track(strip('first'))
  track(strip('second'))
  assert.equal(created.length, 4, 'two strips, two observers each')
  assert.equal(created.filter((observer) => observer.observing).length, 4, 'attaching the second strip releases nothing')
  instance.unmount()
  assert.equal(created.filter((observer) => observer.observing).length, 0, 'unmounting releases both strips')
})
