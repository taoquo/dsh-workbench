// A large change set is drawn in pieces. The review of a run that touched
// thousands of files used to build every file's table before the first paint,
// and a document the transfer cut short used to be shown as raw JSON.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  drain, findAll, findByTestId, loadInternals, resetTime, textOf, walk,
} from './client-harness.js'

function makeFile(path, lines = 3) {
  return {
    path,
    status: 'M',
    additions: lines,
    deletions: 0,
    binary: false,
    hunks: [{
      oldStart: 1,
      oldLines: lines,
      newStart: 1,
      newLines: lines,
      lines: Array.from({ length: lines }, (_, index) => ({
        type: 'add', oldNo: null, newNo: index + 1, text: `line ${index + 1}`,
      })),
    }],
  }
}

const makeDocument = (files, extra = {}) => ({
  base: 'a1b2c3d4e5f6a7b8',
  branch: 'run/run_1',
  stats: { files: files.length, additions: 0, deletions: 0 },
  files,
  ...extra,
})

const artifact = {
  id: 'art_1', uri: 'runs/run_1/diff.json', mime: 'application/json', role: 'primary', reviewStatus: 'pending',
}
const item = { id: 'wi_1', title: 'Ship the release notes', status: 'in_progress', projectId: 'prj_1' }

function renderDiff(document) {
  resetTime()
  const ctx = loadInternals(['DiffView', 'en'])
  globalThis.fetch = async () => ({ status: 200, text: async () => JSON.stringify({ ok: true, value: [] }) })
  const props = { artifact, document, item, t: (key) => ctx.en[key] ?? key, busy: false, act: async () => true }
  const page = ctx.renderTree(ctx.react.createElement(ctx.DiffView, props), ctx.doc)
  return { page, en: ctx.en, tree: page.render() }
}

const testIds = (tree) => {
  const ids = []
  walk(tree, (node) => {
    const id = node.props?.['data-testid']
    if (typeof id === 'string') ids.push(id)
  })
  return ids
}

test('DiffView: a large change set is drawn fifty files at a time', async () => {
  const files = Array.from({ length: 120 }, (_, index) => makeFile(`src/file-${index}.js`))
  const app = renderDiff(makeDocument(files))
  await drain()
  let tree = app.page.render()

  assert.equal(findAll(tree, '.wb-diff-file').length, 50, 'the first page is 50 files')
  assert.equal(findAll(tree, '.wb-diff-file-link').length, 50, 'and the file list links only what is drawn')
  assert.equal(findByTestId(tree, 'diff-file-src/file-49.js') !== null, true)
  assert.equal(findByTestId(tree, 'diff-file-src/file-50.js'), null)

  const more = findByTestId(tree, 'diff-more-files')
  assert.equal(textOf(more), 'Show 50 more files (120 in total)')
  more.props.onClick()
  tree = app.page.render()
  assert.equal(findAll(tree, '.wb-diff-file').length, 100, 'the button loads the next 50')
  assert.equal(textOf(findByTestId(tree, 'diff-more-files')), 'Show 20 more files (120 in total)')

  findByTestId(tree, 'diff-more-files').props.onClick()
  tree = app.page.render()
  assert.equal(findAll(tree, '.wb-diff-file').length, 120)
  assert.equal(findByTestId(tree, 'diff-more-files'), null, 'nothing is left to load')
  assert.ok(findByTestId(tree, 'diff-file-src/file-119.js') !== null, 'the last file is on screen')
  app.page.unmount()
})

test('DiffView: one long file shows 500 lines before it offers the rest', async () => {
  const app = renderDiff(makeDocument([makeFile('src/long.js', 600)]))
  await drain()
  let tree = app.page.render()

  assert.equal(findAll(tree, '.wb-diff-line').length, 500)
  const more = findByTestId(tree, 'diff-file-more-src/long.js')
  assert.equal(textOf(more), 'Show all 600 lines')
  more.props.onClick()
  tree = app.page.render()
  assert.equal(findAll(tree, '.wb-diff-line').length, 600)
  assert.equal(findByTestId(tree, 'diff-file-more-src/long.js'), null)
  app.page.unmount()
})

test('DiffView: a document the server cut says so above the list', async () => {
  const app = renderDiff(makeDocument([makeFile('src/a.js')], { truncated: true, truncatedReason: 'bytes' }))
  await drain()
  const tree = app.page.render()

  const notice = findByTestId(tree, 'diff-truncated')
  assert.equal(textOf(notice), 'The change set is too large; only the first files are shown')
  const ids = testIds(tree)
  assert.ok(ids.indexOf('diff-truncated') < ids.indexOf('diff-file-link-src/a.js'), 'the notice is above the list')
  app.page.unmount()
})

test('DiffView: a small change set is drawn whole, with nothing added', async () => {
  const files = [makeFile('src/a.js'), makeFile('src/b.js'), makeFile('src/c.js')]
  const app = renderDiff(makeDocument(files))
  await drain()
  const tree = app.page.render()

  assert.equal(findAll(tree, '.wb-diff-file').length, 3)
  assert.equal(findAll(tree, '.wb-diff-line').length, 9, 'every line of every file')
  assert.equal(findByTestId(tree, 'diff-more-files'), null)
  assert.equal(findByTestId(tree, 'diff-truncated'), null)
  assert.equal(findAll(tree, '.wb-diff-file-more').length, 0)
  for (const file of files) {
    assert.ok(findByTestId(tree, `diff-file-${file.path}`) !== null, file.path)
    assert.ok(textOf(findByTestId(tree, `diff-file-link-${file.path}`)).includes(file.path))
  }
  assert.equal(textOf(findByTestId(tree, 'diff-view')).includes('Show'), false)
  app.page.unmount()
})

// The tree renderer keeps one root element, so a second document is fed to
// the same mounted component the way the dialog does it: a new prop.
function findIn(node, selector, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  const testId = /^\[data-testid="([^"]+)"\]$/.exec(selector)
  const hit = testId !== null
    ? node.props?.['data-testid'] === testId[1]
    : String(node.props?.className ?? '').split(/\s+/).includes(selector.slice(1))
  if (hit) found.push(node)
  const children = node.props?.children ?? []
  for (const child of Array.isArray(children) ? children : [children]) findIn(child, selector, found)
  return found
}

test('DiffView: another document starts at its first page', async () => {
  resetTime()
  const ctx = loadInternals(['DiffView', 'en'])
  globalThis.fetch = async () => ({ status: 200, text: async () => JSON.stringify({ ok: true, value: [] }) })
  let current = makeDocument(Array.from({ length: 120 }, (_, index) => makeFile(`src/file-${index}.js`)))
  const instance = ctx.mount(() => ctx.DiffView({
    artifact, document: current, item, t: (key) => ctx.en[key] ?? key, busy: false, act: async () => true,
  }))
  const find = (selector) => findIn(instance.render(), selector)
  assert.equal(find('.wb-diff-file').length, 50)

  find('[data-testid="diff-more-files"]')[0].props.onClick()
  assert.equal(find('.wb-diff-file').length, 100)

  // The dialog keeps the component when a second deliverable is previewed.
  current = makeDocument(Array.from({ length: 60 }, (_, index) => makeFile(`lib/other-${index}.js`)))
  assert.equal(find('.wb-diff-file').length, 50, 'the new document starts at its first page')
  assert.equal(find('[data-testid="diff-more-files"]').length, 1)
  find('[data-testid="diff-more-files"]')[0].props.onClick()
  assert.equal(find('.wb-diff-file').length, 60, 'and its own button loads the rest')
  assert.equal(find('[data-testid="diff-more-files"]').length, 0)
  instance.unmount()
})

// ── the dialog that reads it ─────────────────────────────────────────────────
function renderDialog(content, extra = {}) {
  resetTime()
  const ctx = loadInternals(['DeliverableDialog', 'en'])
  globalThis.fetch = async () => ({
    status: 200,
    text: async () => JSON.stringify({
      ok: true,
      value: { available: true, encoding: 'utf8', truncated: false, content, ...extra },
    }),
  })
  const props = {
    artifact, item, origin: null, simulatedRuntime: false, t: (key) => ctx.en[key] ?? key,
    busy: false, act: async () => true, onAutoCompleted() {}, onRequestChanges() {}, onClose() {},
  }
  const page = ctx.renderTree(ctx.react.createElement(ctx.DeliverableDialog, props), ctx.doc)
  page.render()
  return { page, en: ctx.en }
}

test('DeliverableDialog: a change set cut short says so, and shows no raw JSON', async () => {
  const app = renderDialog('{"files":[{"path":"src/a.js","status":"M","hunks":[{"lines":[')
  await drain()
  const tree = app.page.render()

  assert.equal(findByTestId(tree, 'deliverable-content'), null, 'no raw JSON')
  assert.equal(textOf(findByTestId(tree, 'deliverable-unreadable')), app.en.diffTooLarge)
  assert.equal(textOf(tree).includes('hunks'), false, 'not one character of the document')
  app.page.unmount()
})

test('DeliverableDialog: JSON that is not a diff document gets the same answer', async () => {
  const app = renderDialog(JSON.stringify({ ok: true, value: [1, 2, 3] }))
  await drain()
  const tree = app.page.render()

  assert.equal(findByTestId(tree, 'deliverable-content'), null)
  assert.equal(textOf(findByTestId(tree, 'deliverable-unreadable')), app.en.diffTooLarge)
  app.page.unmount()
})

test('the strings a large change set needs are in both dictionaries', () => {
  const { zh, en } = loadInternals(['zh', 'en'])
  assert.equal(zh.diffMoreFiles, '再显示 {n} 个文件（共 {total} 个）')
  assert.equal(en.diffMoreFiles, 'Show {n} more files ({total} in total)')
  assert.equal(zh.diffTruncated, '改动过大，只显示前一部分文件')
  assert.equal(en.diffTruncated, 'The change set is too large; only the first files are shown')
  assert.equal(zh.diffTooLarge, '改动过大，无法在面板内显示')
  assert.equal(en.diffTooLarge, 'The change set is too large to show in the panel')
})

test('DeliverableDialog: a diff document is still reviewed as files and lines', async () => {
  const app = renderDialog(JSON.stringify(makeDocument([makeFile('src/a.js')])))
  await drain()
  const tree = app.page.render()

  assert.ok(findByTestId(tree, 'diff-view') !== null)
  assert.ok(findByTestId(tree, 'diff-file-src/a.js') !== null)
  assert.equal(findByTestId(tree, 'deliverable-unreadable'), null)
  app.page.unmount()
})
