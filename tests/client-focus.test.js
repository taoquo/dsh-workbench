// The Focus inbox lists tasks, not entries. A task that is waiting on two
// approvals, or on a review with an approval still pending, used to appear two
// or three times, and the count on the page counted rows.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findAll, findByTestId, loadInternals, resetTime, textOf, walk } from './client-harness.js'

const task = (id, title, status) => ({
  id, title, status, updatedAt: '2026-12-01T10:00:00.000Z',
})
const approval = (id, workItemId) => ({
  id, workItemId, actionType: 'publish', summary: `Publish ${workItemId}`, expiresAt: null,
})

// Five entries, three tasks: wi_3 needs an answer, wi_1 has two approvals and
// is awaiting review, wi_2 is blocked.
const items = [
  task('wi_1', 'Ship the release', 'awaiting_review'),
  task('wi_2', 'Fix the login', 'blocked'),
  task('wi_3', 'Write the docs', 'awaiting_input'),
]
const overview = {
  pendingApprovals: [approval('apr_1', 'wi_1'), approval('apr_2', 'wi_1')],
  needsAttention: [items[2], items[0], items[1]],
  active: [],
  counts: { projects: 1, completed: 0 },
}

function renderFocus(mode, model = { items, overview }) {
  resetTime()
  const ctx = loadInternals(['Focus', 'en'])
  const decided = []
  const props = {
    overview: model.overview,
    items: model.items,
    projects: [],
    settings: {},
    t: (key) => ctx.en[key] ?? key,
    openTask() {},
    decideApproval: async (...args) => { decided.push(args); return {} },
    act: async (fn) => { await fn(); return true },
    busy: false,
    delegate: async () => true,
    mode,
    onModeChange() {},
  }
  const page = ctx.renderTree(ctx.react.createElement(ctx.Focus, props), ctx.doc)
  return { page, en: ctx.en, decided, tree: page.render() }
}

/** Every `focus-row-*` test id, in document order. */
const rowIds = (tree) => {
  const ids = []
  walk(tree, (node) => {
    const id = node.props?.['data-testid']
    if (typeof id === 'string' && id.startsWith('focus-row-')) ids.push(id)
  })
  return ids
}

test('Focus today: one task is one row, whatever it is waiting on', () => {
  const app = renderFocus('today')
  const tree = app.tree

  assert.deepEqual(rowIds(tree), ['focus-row-wi_3', 'focus-row-wi_1', 'focus-row-wi_2'],
    'a task takes the place of its earliest entry')
  assert.equal(findAll(tree, '[data-testid="focus-row-wi_1"]').length, 1)

  const row = textOf(findByTestId(tree, 'focus-row-wi_1'))
  assert.ok(row.includes('Ship the release'), 'the task keeps its title')
  assert.ok(row.includes('Awaiting review'), 'and its status')
  assert.ok(row.includes('2 approvals'), 'and says how many approvals it waits on')
  assert.equal(row.match(/Awaiting review/g).length, 1, 'said once')

  // The first entry's action is the row's action; the second approval is
  // reached by opening the task.
  assert.ok(findByTestId(tree, 'focus-approve-apr_1') !== null)
  assert.equal(findByTestId(tree, 'focus-approve-apr_2'), null)
  assert.ok(findByTestId(tree, 'focus-answer-wi_3') !== null)
  assert.equal(findByTestId(tree, 'focus-review-wi_1'), null, 'and the review is not a second row')
  app.page.unmount()
})

test('Focus today: the count is of tasks, and five tasks are shown', () => {
  const app = renderFocus('today')
  const tree = app.tree

  assert.equal(textOf(findByTestId(tree, 'focus-stats')).includes('3 need you'), true)
  assert.equal(textOf(findAll(tree, '.wb-count')[0]), '3', 'five entries, three tasks')

  const many = Array.from({ length: 6 }, (_, index) => task(`wi_${index + 1}`, `Task ${index + 1}`, 'blocked'))
  const wider = renderFocus('today', { items: many, overview: { ...overview, needsAttention: many } })
  assert.deepEqual(rowIds(wider.tree), many.slice(0, 5).map((entry) => `focus-row-${entry.id}`))
  assert.equal(textOf(findAll(wider.tree, '.wb-count')[0]), '6')
  app.page.unmount()
  wider.page.unmount()
})

test('Focus inbox: a task appears once, in the queue of its earliest entry', () => {
  const app = renderFocus('inbox')
  const tree = app.tree

  assert.deepEqual(rowIds(tree), ['focus-row-wi_3', 'focus-row-wi_1', 'focus-row-wi_2'])
  assert.equal(findAll(tree, '[data-testid="focus-row-wi_1"]').length, 1)
  assert.deepEqual(findAll(tree, '.wb-inbox-count').map(textOf), [
    'Answer needed1', 'Approval1', 'Review0', 'Waiting / blocked1',
  ])
  assert.equal(textOf(findByTestId(tree, 'focus-row-wi_1')).includes('2 approvals'), true)
  app.page.unmount()
})

test('Focus inbox: approving from the row still works', () => {
  const app = renderFocus('inbox')
  findByTestId(app.tree, 'focus-approve-apr_1').props.onClick()
  let tree = app.page.render()
  const dialog = findByTestId(tree, 'approve-confirm')
  assert.ok(dialog !== null, 'the first approval is the one the dialog asks about')
  assert.ok(textOf(dialog).includes('Publish wi_1'))

  findByTestId(tree, 'approve-confirm-ok').props.onClick()
  assert.deepEqual(app.decided, [['apr_1', 'approved']])
  tree = app.page.render()
  assert.equal(findByTestId(tree, 'approve-confirm'), null)
  app.page.unmount()
})

test('the words a row uses for what a task waits on are in both dictionaries', () => {
  const { zh, en } = loadInternals(['zh', 'en'])
  assert.equal(zh.focusWaitingApprovals, '{n} 项审批')
  assert.equal(en.focusWaitingApprovals, '{n} approvals')
  // One approval reads as the queue's own name; the rest already say it.
  assert.equal(zh.inboxApproval, '审批')
  assert.equal(en.inboxApproval, 'Approval')
  assert.equal(zh.status_awaiting_review, '待审查')
  assert.equal(en.status_awaiting_review, 'Awaiting review')
  assert.equal(en.notificationKind_attention, 'Needs attention')
})

test('Focus: an inbox with nothing waiting has no rows', () => {
  const empty = { items: [], overview: { pendingApprovals: [], needsAttention: [], active: [], counts: {} } }
  const app = renderFocus('inbox', empty)
  assert.ok(findByTestId(app.tree, 'inbox-empty') !== null)
  assert.deepEqual(rowIds(app.tree), [])
  app.page.unmount()
})

test('Focus inbox: a queue the overview cut at its page size is counted against the real total', () => {
  // The overview lists a page of each list — 20 approvals, 20 items that need
  // attention — and reports the real totals in `counts`.
  const approvals = Array.from({ length: 20 }, (_, index) => approval(`apr_${index + 1}`, `wi_a${index + 1}`))
  const attention = Array.from({ length: 20 }, (_, index) => task(`wi_n${index + 1}`, `Task ${index + 1}`, 'blocked'))
  const items = [
    ...attention,
    ...approvals.map((entry) => task(entry.workItemId, entry.workItemId, 'in_progress')),
  ]
  const app = renderFocus('inbox', {
    items,
    overview: {
      pendingApprovals: approvals,
      needsAttention: attention,
      active: [],
      counts: { pendingApprovals: 25, needsAttention: 23 },
    },
  })
  assert.deepEqual(findAll(app.tree, '.wb-inbox-count').map(textOf), [
    'Answer needed0', 'Approval20 / 25', 'Review0', 'Waiting / blocked20', 'Needs you20 / 23',
  ], 'the approvals say how many are not shown; the three attention queues share one total')
  app.page.unmount()

  // Nothing is cut: the strip counts rows, as it always did.
  const whole = renderFocus('inbox', {
    items,
    overview: {
      pendingApprovals: approvals,
      needsAttention: attention,
      active: [],
      counts: { pendingApprovals: 20, needsAttention: 20 },
    },
  })
  assert.deepEqual(findAll(whole.tree, '.wb-inbox-count').map(textOf), [
    'Answer needed0', 'Approval20', 'Review0', 'Waiting / blocked20',
  ])
  whole.page.unmount()

  const { zh, en } = loadInternals(['zh', 'en'])
  assert.equal(zh.inboxShownOf, '{shown} / {total}')
  assert.equal(en.inboxShownOf, '{shown} / {total}')
})
