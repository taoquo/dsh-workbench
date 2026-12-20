// A review is kept as rounds and read as a timeline; sending work back can
// start the next run in the same decision; an accepted run can be merged from
// its own row, and a merge that did not happen says why. A verdict belongs to
// the version that was read, so an open dialog follows its file to the newest
// version and a superseded one is refused instead of accepted.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advance, drain, findByTestId, loadInternals, resetTime, textOf } from './client-harness.js'

// `mount` renders one component and leaves its children as elements, so the
// harness's host-node walkers do not reach them. These walk the elements.
function walkElements(node, visit) {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) { for (const child of node) walkElements(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.props?.children ?? []) walkElements(child, visit)
}
const findEls = (tree, match) => {
  const found = []
  walkElements(tree, (node) => { if (match(node)) found.push(node) })
  return found
}
const findEl = (tree, id) => findEls(tree, (node) => node.props?.['data-testid'] === id)[0] ?? null
const hasClass = (node, name) => String(node.props?.className ?? '').split(/\s+/).includes(name)
const textEl = (node) => {
  const parts = []
  walkElements(node, (entry) => {
    for (const child of entry.props?.children ?? []) {
      if (typeof child === 'string' || typeof child === 'number') parts.push(String(child))
    }
  })
  return parts.join('')
}

const item = {
  id: 'wi_1', title: 'Ship the release notes', status: 'awaiting_review', revision: 4,
  acceptanceCriteria: [], latestReportId: null,
}
const mainArtifact = {
  id: 'art_1', uri: 'workbench://run/run_2/report.md', mime: 'text/markdown', role: 'primary',
  reviewStatus: 'changes_requested', reviewNote: 'Second pass', size: 120, version: 2,
  assignmentId: 'asg_1', workflowRunId: 'run_2', createdAt: '2026-12-14T10:00:00.000Z',
}
// Newest first, the way the room gets them.
const runs = [
  { id: 'run_2', definitionId: 'bug-fix', status: 'completed', createdAt: '2026-12-14T09:00:00.000Z' },
  { id: 'run_1', definitionId: 'bug-fix', status: 'completed', createdAt: '2026-12-13T09:00:00.000Z' },
]
const rounds = [
  {
    id: 'rvr_1', round: 1, decision: 'changes_requested', note: 'Missing the rollback step',
    reviewer: 'human:local', runId: 'run_1', artifactId: 'art_0', createdAt: '2026-12-13T12:00:00.000Z',
  },
  {
    id: 'rvr_2', round: 2, decision: 'accepted', note: 'auto review passed every required criterion',
    reviewer: 'system:auto-review', runId: 'run_2', artifactId: 'art_1', createdAt: '2026-12-14T12:00:00.000Z',
  },
  {
    id: 'rvr_3', round: 3, decision: 'changes_requested', note: 'Second pass',
    reviewer: 'human:local', runId: 'run_2', artifactId: 'art_1', createdAt: '2026-12-14T13:00:00.000Z',
  },
]

/** A fetch that records every call and answers with the queued values. */
function stubFetch(answers = []) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: init?.body === undefined ? null : JSON.parse(init.body) })
    const value = answers.length > 1 ? answers.shift() : answers[0]
    return { status: 200, text: async () => JSON.stringify({ ok: true, value }) }
  }
  return calls
}

function renderDeliverables(detail) {
  resetTime()
  const ctx = loadInternals(['DeliverablesRoom', 'en', 'shortTime'])
  const app = ctx.mount(ctx.DeliverablesRoom, {
    detail, t: (key) => ctx.en[key] ?? key, item,
    roomClosed: false, simulatedRuntime: false, openEvidence: {}, assignmentById: new Map(),
    setRoomTab() {}, setPreviewArtifact() {}, factsRail: null, artifactOrigin: () => null,
  })
  return { ctx, tree: app.render() }
}

test('Deliverables room: every review decision is a row, with its note, its reviewer and its run', () => {
  const app = renderDeliverables({ artifacts: [mainArtifact], runs, reviewRounds: rounds })
  const { ctx, tree } = app

  const section = findEl(tree, 'review-rounds')
  assert.notEqual(section, null, 'the review history is on the page')
  assert.equal(findEls(tree, (node) => hasClass(node, 'wb-verification')).length, 3, 'one row per round')

  const first = findEl(tree, 'review-round-1')
  assert.equal(first.props['data-decision'], 'changes_requested')
  const firstText = textEl(first)
  assert.match(firstText, /Round 1/)
  assert.match(firstText, /Changes requested/)
  assert.match(firstText, /Missing the rollback step/)
  assert.match(firstText, /you/, 'the reviewer is named')
  assert.ok(firstText.includes(ctx.shortTime('2026-12-13T09:00:00.000Z')), 'the judged run is named by its start time')

  const second = textEl(findEl(tree, 'review-round-2'))
  assert.match(second, /Round 2/)
  assert.match(second, /Accepted/)
  assert.ok(second.includes(ctx.en.reviewNoteAuto), 'the one note the server writes is in the panel\'s language')
  assert.match(second, /automatic review/)
  assert.ok(!second.includes('auto review passed every required criterion'), 'and not in the server\'s')

  const third = findEl(tree, 'review-round-3')
  assert.equal(third.props['data-decision'], 'changes_requested')
  assert.match(textEl(third), /Second pass/)
})

test('Deliverables room: no review decision, no review history', () => {
  assert.equal(findEl(renderDeliverables({ artifacts: [mainArtifact], runs, reviewRounds: [] }).tree, 'review-rounds'), null)
  assert.equal(findEl(renderDeliverables({ artifacts: [mainArtifact], runs }).tree, 'review-rounds'), null)
})

test('Request changes: starting the next run is asked for in the same dialog, and is on by default', async () => {
  resetTime()
  const ctx = loadInternals(['ChangeRequestDialog', 'en'])
  const t = (key) => ctx.en[key] ?? key
  const calls = stubFetch([{ rerunQueued: true }])
  const notices = []
  let closed = 0
  const app = ctx.mount(ctx.ChangeRequestDialog, {
    item, artifact: mainArtifact, t, busy: false,
    act: async (fn, message) => {
      const result = await fn()
      notices.push(typeof message === 'function' ? message(result) : message)
      return true
    },
    onClose: () => { closed += 1 },
  })
  await drain()
  let tree = app.render()

  assert.equal(findEl(tree, 'change-rerun').props.checked, true, 'a sent-back task moves again unless told not to')
  assert.equal(textEl(findEl(tree, 'change-rerun-hint')), ctx.en.changeRerunHint)

  findEl(tree, 'change-note-input').props.onChange({ target: { value: '  Tighten the intro  ' } })
  tree = app.render()
  await findEl(tree, 'change-confirm').props.onClick()

  const sent = calls.at(-1)
  assert.match(sent.url, /\/commands\/request-changes$/)
  assert.deepEqual(sent.body, {
    id: 'wi_1', expectedRevision: 4, note: 'Tighten the intro', artifactId: 'art_1', rerun: true,
  })
  assert.deepEqual(notices, [ctx.en.deliverableChangesSentRerun])
  assert.equal(closed, 1)

  findEl(tree, 'change-rerun').props.onChange({ target: { checked: false } })
  tree = app.render()
  assert.equal(findEl(tree, 'change-rerun').props.checked, false)
  await findEl(tree, 'change-confirm').props.onClick()

  assert.equal(calls.at(-1).body.rerun, false, 'unchecking sends it back without a new run')
  assert.equal(closed, 2)
})

test('Request changes: the notice says which of the two happened', async () => {
  resetTime()
  const ctx = loadInternals(['ChangeRequestDialog', 'en'])
  const t = (key) => ctx.en[key] ?? key
  stubFetch([{ rerunQueued: false }])
  const notices = []
  const app = ctx.mount(ctx.ChangeRequestDialog, {
    item, artifact: null, t, busy: false,
    act: async (fn, message) => { notices.push(message(await fn())); return true },
    onClose() {},
  })
  await drain()
  const tree = app.render()
  findEl(tree, 'change-note-input').props.onChange({ target: { value: 'Not yet' } })
  app.render()
  await findEl(tree, 'change-confirm').props.onClick()
  assert.deepEqual(notices, [ctx.en.deliverableChangesSent])
})

const workspace = {
  runId: 'run_2', repoRoot: '/repo', path: '/repo/.worktrees/run_2', branch: 'workbench/run_2',
  status: 'committed', commit: { sha: 'abcdef1234567890', message: 'workbench: Ship the release notes (run run_2)' },
}
const runDiff = (reviewStatus) => ({
  id: 'art_diff', uri: 'workbench://run/run_2/diff.json', mime: 'application/json', role: 'primary',
  reviewStatus, workflowRunId: 'run_2', assignmentId: 'asg_2', size: 10, version: 1,
  createdAt: '2026-12-14T10:00:00.000Z',
})

function renderProgress({ reviewStatus = 'accepted', events = [], answer = { merged: true, into: 'main', strategy: 'fast-forward', sha: 'abcdef1234567890' } } = {}) {
  resetTime()
  const ctx = loadInternals(['ProgressRoom', 'en'])
  const calls = stubFetch([answer])
  const notices = []
  const app = ctx.mount(ctx.ProgressRoom, {
    detail: {
      runs, runWorkspace: workspace, workspaceCommit: null, events, commands: [], stageRuns: [],
      artifacts: [runDiff(reviewStatus)],
    },
    items: [], t: (key) => ctx.en[key] ?? key, busy: false, item,
    act: async (fn, message) => {
      const result = await fn()
      notices.push(typeof message === 'function' ? message(result) : message)
      return true
    },
    setRejecting() {}, setConfirmingApproval() {}, setConfirmCancelRun() {}, setAbandoningRun() {},
    showAllActivity: false, setShowAllActivity() {}, commandText: '', setCommandText() {},
    commandMode: 'queue', setCommandMode() {}, factsRail: null,
    runs, activeRun: null, pendingApprovals: [], canStartRun: false, canInterrupt: false,
    stageTitle: new Map(),
  })
  return { ctx, app, calls, notices, tree: app.render() }
}

// CopyButton is a component and takes its test id as a prop.
const copyButton = (tree) => findEls(tree, (node) => node.props?.testid === 'run-workspace-merge-copy-run_2')[0] ?? null

test('Progress room: an accepted run can be merged from its row, and the command stays beside it', async () => {
  const page = renderProgress()
  const button = findEl(page.tree, 'run-workspace-merge-btn-run_2')
  assert.notEqual(button, null, 'the button is offered')
  assert.equal(textEl(button), page.ctx.en.mergeRunButton)
  // The command a person can always run is still there, word for word.
  assert.equal(
    copyButton(page.tree).props.text,
    "git -C '/repo' merge 'workbench/run_2'",
  )

  await button.props.onClick()
  const sent = page.calls.at(-1)
  assert.match(sent.url, /\/commands\/merge-run$/)
  assert.deepEqual(sent.body, { runId: 'run_2' })
  assert.deepEqual(page.notices, ['Merged into main'])
  assert.equal(findEl(page.app.render(), 'run-workspace-merge-note-run_2'), null, 'a merge that merged needs no reason')
})

test('Progress room: a merge that did not happen says why, on the row, and can be tried again', async () => {
  const page = renderProgress({ answer: { merged: false, reason: 'dirty', into: 'main', files: 2, branch: 'workbench/run_2' } })
  await findEl(page.tree, 'run-workspace-merge-btn-run_2').props.onClick()
  const tree = page.app.render()
  const note = findEl(tree, 'run-workspace-merge-note-run_2')
  assert.notEqual(note, null)
  assert.equal(textEl(note), 'The main working tree has 2 uncommitted changes, so nothing was merged. Commit or stash them and try again, or run the command below yourself.')
  assert.notEqual(findEl(tree, 'run-workspace-merge-btn-run_2'), null, 'the button stays for the second try')
  assert.notEqual(copyButton(tree), null, 'and so does the manual command')
  assert.deepEqual(page.notices, [null], 'the reason is on the row, not in a passing notice')
})

test('Progress room: git\'s own words are the tooltip of the refusal', async () => {
  const page = renderProgress({
    answer: {
      merged: false, reason: 'refused', into: 'main', branch: 'workbench/run_2',
      detail: 'CONFLICT (content): Merge conflict in README.md', midMerge: false,
    },
  })
  await findEl(page.tree, 'run-workspace-merge-btn-run_2').props.onClick()
  const note = findEl(page.app.render(), 'run-workspace-merge-note-run_2')
  assert.equal(textEl(note), page.ctx.en.mergeRefused_refused)
  assert.equal(note.props.title, 'CONFLICT (content): Merge conflict in README.md')
})

test('Progress room: a branch that was already merged is not offered again', async () => {
  const page = renderProgress({ answer: { merged: false, reason: 'already_merged', into: 'main', branch: 'workbench/run_2' } })
  await findEl(page.tree, 'run-workspace-merge-btn-run_2').props.onClick()
  const tree = page.app.render()
  assert.equal(textEl(findEl(tree, 'run-workspace-merge-note-run_2')), 'Branch workbench/run_2 is already in main; there is nothing to merge.')
  assert.equal(findEl(tree, 'run-workspace-merge-btn-run_2'), null)
})

test('Progress room: the record of a merge replaces the button and the command', () => {
  const page = renderProgress({
    events: [{
      id: 'evt_1', type: 'run.merged', occurredAt: '2026-12-14T15:00:00.000Z',
      payload: { runId: 'run_2', branch: 'workbench/run_2', into: 'main', strategy: 'fast-forward', sha: 'abcdef1234567890' },
    }],
  })
  const tree = page.tree
  assert.equal(textEl(findEl(tree, 'run-workspace-merged-run_2')), 'Merged into main · abcdef1')
  assert.equal(findEl(tree, 'run-workspace-merge-btn-run_2'), null)
  assert.equal(copyButton(tree), null)
})

test('Progress room: work sent back after its commit is not offered for merging', () => {
  const page = renderProgress({ reviewStatus: 'changes_requested' })
  assert.equal(findEl(page.tree, 'run-workspace-merge-btn-run_2'), null)
  assert.notEqual(copyButton(page.tree), null, 'the branch is still there to handle by hand')
})

test('mergeOutcome: every reason the server can give has words of its own', () => {
  resetTime()
  const ctx = loadInternals(['mergeOutcome', 'en'])
  const t = (key) => ctx.en[key] ?? key
  assert.equal(ctx.mergeOutcome({ merged: true, into: 'main' }, t), null)
  assert.match(ctx.mergeOutcome({ reason: 'detached' }, t).text, /not on a branch/)
  assert.match(ctx.mergeOutcome({ reason: 'in_progress' }, t).text, /unfinished/)
  assert.match(ctx.mergeOutcome({ reason: 'no_branch', branch: 'workbench/run_9' }, t).text, /workbench\/run_9/)
  assert.equal(ctx.mergeOutcome({ reason: 'dirty' }, t).text, 'Nothing was merged: dirty', 'a dirty tree always carries its file count')
  assert.equal(ctx.mergeOutcome({ reason: 'something_new' }, t).text, 'Nothing was merged: something_new')
  assert.equal(ctx.mergeOutcome({ reason: 'already_merged', into: 'main' }, t).done, true)
})

test('the auto review hint says suggestions are applied by a person, in both languages', () => {
  resetTime()
  const ctx = loadInternals(['zh', 'en'])
  assert.doesNotMatch(ctx.zh.autoReviewHint, /直接应用/)
  assert.match(ctx.zh.autoReviewHint, /按建议判定/)
  assert.doesNotMatch(ctx.en.autoReviewHint, /applies them and completes/)
  assert.match(ctx.en.autoReviewHint, /"Apply suggestions"/)
})

// ── the page: a verdict on a version that was superseded ─────────────────────
const answer = (value) => ({ status: 200, text: async () => JSON.stringify({ ok: true, value }) })

const reviewItem = {
  id: 'wi_1', title: 'Ship the release notes', objective: 'A reader can install 0.4 without help.',
  status: 'awaiting_review', revision: 4, projectId: null, priority: 'normal', type: 'task',
  acceptanceCriteria: [{ id: 'ac_1', description: 'Notes list every change', required: true, status: 'passed' }],
  createdAt: '2026-12-14T09:00:00.000Z', updatedAt: '2026-12-14T10:00:00.000Z',
  scope: [], exclusions: [], latestReportId: null, waitingReason: null,
}
// Every version of a file is a row of its own: the same URI, one higher.
const delivery = (id, version, createdAt) => ({
  id, uri: 'workbench://assignment/asg_1/deliverable.md', mime: 'text/markdown', role: 'primary',
  reviewStatus: 'pending', size: 120, version, assignmentId: 'asg_1', workflowRunId: 'run_1', createdAt,
})

/** The real page over a stub host: one task in review, its file in the given versions. */
async function mountReviewPage(artifacts) {
  resetTime()
  const ctx = loadInternals(['WorkbenchPage', 'en'])
  const state = { artifacts, sent: [] }
  globalThis.fetch = async (url, init) => {
    const path = String(url).replace('/workbench/api', '')
    const body = init?.body === undefined ? null : JSON.parse(init.body)
    if (path.startsWith('/queries/work-item?')) {
      return answer({
        workItem: reviewItem, nextStatuses: ['completed', 'in_progress'],
        artifacts: state.artifacts, assignments: [], attachments: [], approvals: [], events: [],
        runs: [], reviewRounds: [], verifications: [], revisions: [], planRevisions: [],
        dependencies: [], dependents: [], stageRuns: [], commands: [],
        activeRun: null, runWorkspace: null,
      })
    }
    if (path.startsWith('/queries/work-items')) return answer([reviewItem])
    if (path.startsWith('/queries/overview')) {
      return answer({ pendingApprovals: [], needsAttention: [], active: [], counts: {}, recentEvents: [] })
    }
    if (path.startsWith('/queries/settings')) {
      return answer({ process: { mode: 'primary' }, runtime: { selected: 'host' }, workspace: { policy: {} } })
    }
    if (path.startsWith('/queries/skills')) return answer({ registered: false, skills: [] })
    if (path.startsWith('/queries/notifications')) return answer({ counts: {}, total: 0, entries: [] })
    if (path.startsWith('/queries/artifact-versions')) return answer({ versions: [] })
    if (path.startsWith('/queries/artifact')) return answer({ available: true, content: 'the delivered body' })
    if (path.startsWith('/commands/accept-deliverable')) {
      // What the server does: the version that is no longer the latest is refused.
      state.sent.push(body.id)
      const mine = state.artifacts.find((entry) => entry.id === body.id)
      const latest = state.artifacts.reduce((a, b) => (b.version > a.version ? b : a))
      if (mine.version < latest.version) {
        return {
          status: 409,
          text: async () => JSON.stringify({
            ok: false,
            error: {
              code: 'CONFLICT',
              message: 'a newer version of this file exists; review the latest version',
              details: {
                reason: 'superseded', artifactId: mine.id, version: mine.version,
                latestArtifactId: latest.id, latestVersion: latest.version,
              },
            },
          }),
        }
      }
      return answer({ artifact: { ...mine, reviewStatus: 'accepted' }, completed: false, comments: [], commitQueued: false })
    }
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

test('the page: a deliverable superseded while its dialog was open is refused, and the dialog moves to the latest version', async () => {
  const first = delivery('art_1', 1, '2026-12-14T10:00:00.000Z')
  const second = delivery('art_2', 2, '2026-12-14T10:05:00.000Z')
  const app = await mountReviewPage([first])
  try {
    findByTestId(await app.settle(), 'tab-work').props.onClick()
    findByTestId(await app.settle(), 'board-wi_1').props.onClick()
    findByTestId(await app.settle(), 'next-step-primary').props.onClick()
    let tree = await app.settle()
    assert.match(textOf(findByTestId(tree, 'deliverable-meta')), /v1/)

    // The next run rewrites the file while the reviewer is still reading the
    // first version, which is all the page has heard about so far.
    app.state.artifacts = [second, first]
    await findByTestId(tree, 'deliverable-accept').props.onClick()
    // The notice is revealed on the next tick, so the clock has to reach it.
    advance(0)
    tree = await app.settle()

    const refused = findByTestId(tree, 'notice')
    assert.equal(textOf(refused), app.en.deliverableSuperseded, 'the refusal is said, not an acceptance')
    assert.equal(refused.props['data-tone'], 'error')
    assert.notEqual(findByTestId(tree, 'deliverable-dialog'), null, 'the dialog stays open on a refusal')
    assert.match(textOf(findByTestId(tree, 'deliverable-meta')), /v2/, 'the reloaded task shows the latest version')
    assert.deepEqual(app.state.sent, ['art_1'])

    // The latest version is the one that can be accepted.
    await findByTestId(tree, 'deliverable-accept').props.onClick()
    advance(0)
    tree = await app.settle()
    assert.equal(textOf(findByTestId(tree, 'notice')), app.en.deliverableAccepted)
    assert.equal(findByTestId(tree, 'deliverable-dialog'), null)
    assert.deepEqual(app.state.sent, ['art_1', 'art_2'])
  } finally {
    app.page.unmount()
  }
})
