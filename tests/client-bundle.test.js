// Guard the browser half of the plugin against a failure no other test can
// see: `client.js` is a self-registering bundle, so a throw while the factory
// body runs (a stray backtick inside the CSS template, a typo in a top-level
// constant) leaves the host with no panel at all and no error on the API side.
// The server-side tests all stay green in that state, and so did `node
// --check`, which only proves the file parses. Loading the bundle the way the
// host does is the only cheap proof that it still evaluates.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const stubElement = () => ({
  style: {},
  appendChild() {},
  remove() {},
  setAttribute() {},
  addEventListener() {},
})

function loadHostStubs(specs) {
  const window = {
    __ModuleLoader__: { load: (spec) => specs.push(spec) },
    addEventListener() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  }
  return {
    window,
    document: {
      createElement: stubElement,
      head: stubElement(),
      documentElement: { lang: 'zh-CN' },
      addEventListener() {},
      querySelector: () => null,
      body: stubElement(),
    },
  }
}

test('client bundle evaluates and exports inject/apply', async () => {
  const specs = []
  const stubs = loadHostStubs(specs)
  globalThis.window = stubs.window
  globalThis.document = stubs.document
  globalThis.localStorage = stubs.window.localStorage
  globalThis.self = globalThis

  await import(pathToFileURL(path.join(root, 'client.js')).href)

  assert.equal(specs.length, 1, 'bundle should register exactly one module')
  const [spec] = specs
  assert.equal(spec.id, 'dsh-workbench')

  const react = new Proxy(
    { createElement: () => null },
    { get: (target, key) => (key in target ? target[key] : () => null) },
  )
  const factory = spec.factory
  // Throws here would mean the host gets a blank panel, so let it fail loudly.
  const module = factory((name) => (name === 'react' ? react : {}))

  assert.deepEqual(Object.keys(module).sort(), ['apply', 'inject'])
  assert.ok(Array.isArray(module.inject))
  assert.equal(typeof module.apply, 'function')
})

// The diff review and the commit state are driven through test ids, and every
// label they show comes from the two dictionaries. A label that exists in one
// language only shows its key in the other; a renamed test id breaks the
// browser checks without failing anything else.
test('the diff review ships its test ids and a label in both languages', () => {
  const source = readFileSync(path.join(root, 'client.js'), 'utf8')
  const testids = [
    'diff-view', 'diff-comment-input', 'diff-comment-submit', 'diff-file-comment-',
    'diff-add-', 'diff-comment-resolve-', 'deliverable-accept-hint', 'change-dialog-comments',
    'run-workspace-commit-', 'run-workspace-commit-pending-', 'run-workspace-commit-failed-',
    'run-workspace-commit-retry-', 'run-workspace-merge-', 'run-workspace-merge-copy-',
  ]
  for (const testid of testids) {
    // Either written on the element or handed to a component that writes it.
    const found = source.includes(`'data-testid': \`${testid}`)
      || source.includes(`'data-testid': '${testid}'`)
      || source.includes(`testid: \`${testid}`)
    assert.ok(found, `client.js has no element with test id ${testid}`)
  }
  const labels = [
    'diffTitle', 'diffSummary', 'diffBranch', 'diffStatus_A', 'diffStatus_D', 'diffStatus_M',
    'diffStatus_R', 'diffAddComment', 'diffCommentFile', 'diffCommentSubmit', 'diffCommentResolve',
    'diffCommentResolved', 'diffOpenComments', 'diffAcceptHint', 'diffCommitPending',
    'diffCommitFailed', 'diffCommitRetry', 'diffCommitDone', 'diffMergeHint', 'diffCopy',
    'diffCommentsWillSend',
  ]
  for (const label of labels) {
    const defined = source.match(new RegExp(`^\\s{6}${label}:`, 'gm')) ?? []
    assert.equal(defined.length, 2, `${label} is defined once per language`)
  }
})
