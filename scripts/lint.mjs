#!/usr/bin/env node
/**
 * Dependency-free lint for the repository: syntax, whitespace hygiene,
 * obvious debugging leftovers, dictionary parity and a client bundle that is
 * in sync with its fragments.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const problems = []

function fail(file, line, message) {
  const shown = path.relative(root, file)
  problems.push(`${shown}${line === null ? '' : `:${line}`}: ${message}`)
}

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'site') continue
    const full = path.join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, acc)
    else if (name.endsWith('.js') || name.endsWith('.mjs')) acc.push(full)
  }
  return acc
}

const files = [
  ...walk(path.join(root, 'src')),
  ...walk(path.join(root, 'scripts')),
  ...walk(path.join(root, 'tests')),
  ...walk(path.join(root, 'client', 'src')),
  path.join(root, 'index.js'),
  path.join(root, 'client.js'),
]

for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const shown = path.relative(root, file)
  // Client fragments are slices of one bundle (000 opens the module, 300 closes
  // it), so they only parse together; the bundle check below covers syntax.
  if (!shown.startsWith('client/src/')) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || 'syntax error').trim().split('\n').slice(-3).join(' ')
      fail(file, null, `syntax check failed: ${detail}`)
      continue
    }
  }
  if (source.includes('\r')) fail(file, null, 'CRLF line endings')
  if (source.length > 0 && !source.endsWith('\n')) fail(file, null, 'missing trailing newline')
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/[ \t]+$/.test(line)) fail(file, i + 1, 'trailing whitespace')
    if (line.includes('\t')) fail(file, i + 1, 'tab character')
    if (new RegExp('\\bdebug' + 'ger\\b').test(line)) fail(file, i + 1, 'debug' + 'ger statement')
    if (shown.startsWith('src/') || shown.startsWith('client/src/')) {
      if (/\bconsole\.log\s*\(/.test(line)) fail(file, i + 1, 'console.log left in source')
    }
  }
}

// The two dictionaries are one contract: every key exists in both languages.
// A key is written bare (`panel`) or quoted when it carries a hyphen
// (`skillTitle_prove-it-works`), and both forms count. The floor is what keeps
// a change of indentation or of key shape from turning this into a check that
// compares two empty sets and passes.
const DICTIONARY_KEY_FLOOR = 1500
function dictionaryKeys(file) {
  const source = readFileSync(file, 'utf8')
  const keys = new Set()
  for (const match of source.matchAll(/^\s{6}(?:'([^']+)'|"([^"]+)"|([A-Za-z0-9_]+)):/gm)) {
    keys.add(match[1] ?? match[2] ?? match[3])
  }
  return keys
}
const zhFile = path.join(root, 'client/src/010-dictionary-zh.js')
const enFile = path.join(root, 'client/src/011-dictionary-en.js')
const zh = dictionaryKeys(zhFile)
const en = dictionaryKeys(enFile)
for (const key of zh) if (!en.has(key)) fail(enFile, null, `missing dictionary key: ${key}`)
for (const key of en) if (!zh.has(key)) fail(zhFile, null, `missing dictionary key: ${key}`)
for (const [file, keys] of [[zhFile, zh], [enFile, en]]) {
  if (keys.size < DICTIONARY_KEY_FLOOR) {
    fail(file, null, `only ${keys.size} dictionary keys were read; expected at least ${DICTIONARY_KEY_FLOOR}`)
  }
}

// The checked-in bundle must be the concatenation of the fragments.
const build = spawnSync(process.execPath, [path.join(root, 'scripts/build-client.mjs'), '--check'], {
  encoding: 'utf8',
})
if (build.status !== 0) {
  fail(path.join(root, 'client.js'), null, (build.stderr || build.stdout || 'client bundle is out of date').trim())
}

if (problems.length > 0) {
  console.error(`lint: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`lint: ${files.length} files clean`)
