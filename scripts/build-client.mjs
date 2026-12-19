#!/usr/bin/env node
// Concatenates `client/src/*` into the single `client.js` the host loads.
//
// The host has no bundler: it evaluates one script that registers itself with
// `window.__ModuleLoader__`. So "building" is exactly concatenation, in a fixed
// order, with no transformation — which is what makes the output reproducible
// and `npm run check:client` meaningful: if the generated file differs from the
// committed one, someone edited `client.js` by hand and the sources are stale.
//
//   node scripts/build-client.mjs            write client.js
//   node scripts/build-client.mjs --check    compare, exit 1 when stale
//
// Order is the list below, not the directory listing: a new fragment has to be
// placed deliberately, and a stray file in client/src must never change the
// bundle. Every fragment is a contiguous slice of the bundle, so each one ends
// where the next begins and the join is byte-exact.

import { readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const srcDir = path.join(root, 'client', 'src')
const output = path.join(root, 'client.js')

export const SOURCES = [
  // The loader call, the React handle and the constants every fragment reads.
  '000-preamble.js',
  // Both dictionaries, before anything that looks a key up.
  '010-dictionary-zh.js',
  '011-dictionary-en.js',
  // call / queries / commands.
  '020-transport.js',
  // The two pills and the pure formatting helpers.
  '030-primitives.js',
  '031-format.js',
  // Shared hooks and the small dialogs that use them.
  '040-hooks.js',
  '045-answer-dialog.js',
  '050-palette.js',
  '055-notifications.js',
  // The page shell and every room tab.
  '060-page.js',
  '061-recovery.js',
  '062-view-state.js',
  '065-focus.js',
  '070-plan-map.js',
  '072-work-list.js',
  '074-projects.js',
  '076-team.js',
  '078-triggers.js',
  '080-library.js',
  '082-run-panels.js',
  '084-board.js',
  // The five room tabs, then the room that chooses between them.
  '085-rooms.js',
  '086-task-detail.js',
  // Cross-task activity explorer.
  '088-activity.js',
  // Analytics overview: trend charts and role execution table.
  '089-analytics.js',
  // Deliverable reading: markdown, the diff, and the review dialogs.
  '090-markdown.js',
  '092-diff.js',
  '094-deliverable.js',
  '096-task-dialogs.js',
  '097-confirm-dialogs.js',
  '098-settings.js',
  '099-create-task.js',
  // Glyphs, the stylesheet, and the inject/apply tail.
  '100-glyphs.js',
  '200-styles.js',
  '300-footer.js',
]

export function render() {
  return SOURCES.map((name) => readFileSync(path.join(srcDir, name), 'utf8')).join('')
}

export function build() {
  const next = render()
  writeFileSync(output, next)
  return next
}

export function check() {
  const expected = render()
  const actual = readFileSync(output, 'utf8')
  if (expected === actual) return { ok: true }
  // Show where they diverge so a stale bundle is a one-line fix, not a hunt.
  const limit = Math.max(expected.length, actual.length)
  let at = 0
  while (at < limit && expected[at] === actual[at]) at += 1
  const before = expected.slice(Math.max(0, at - 80), at)
  const line = expected.slice(0, at).split('\n').length
  return {
    ok: false,
    line,
    expected: expected.slice(at, at + 80),
    actual: actual.slice(at, at + 80),
    before,
  }
}

function main(argv) {
  if (argv.includes('--check')) {
    const result = check()
    if (result.ok) {
      process.stdout.write('client.js matches client/src\n')
      return 0
    }
    process.stderr.write('client.js is stale: it does not match client/src\n')
    process.stderr.write(`first difference near bundle line ${result.line}\n`)
    process.stderr.write(`  ...${result.before}\n`)
    process.stderr.write(`  generated: ${JSON.stringify(result.expected)}\n`)
    process.stderr.write(`  committed: ${JSON.stringify(result.actual)}\n`)
    process.stderr.write('run `npm run build:client` to regenerate it\n')
    return 1
  }
  build()
  process.stdout.write(`wrote ${path.relative(root, output)}\n`)
  return 0
}

// `process.argv[1]` and `import.meta.url` can name the same file through
// different symlinks (macOS hands out `/var/folders/...` for a temp dir whose
// real path is `/private/var/folders/...`), so compare the resolved paths.
const invokedAs = process.argv[1] === undefined ? null : realpathSync(process.argv[1])
if (invokedAs === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2))
}
