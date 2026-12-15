// One place writes the version: package.json. The plugin reads it from there,
// and these tests are what keeps the pages that cannot import it — the two
// READMEs, the release document, the site — from naming a different one.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SCHEMA_VERSION } from '../src/persistence/migrations.js'
import { resolveConfig } from '../src/config.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = (file) => readFileSync(path.join(root, file), 'utf8')
const version = JSON.parse(read('package.json')).version

test('the plugin reads its version from package.json instead of writing it again', () => {
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const entry = read('index.js')
  assert.doesNotMatch(entry, /const PLUGIN_VERSION = '\d/, 'no second copy of the version')
  assert.match(entry, /const PLUGIN_VERSION = JSON\.parse\(readFileSync\(new URL\('\.\/package\.json'/)
})

test('every page that names the version names the one package.json carries', () => {
  const pages = [
    ['README.md', /Status: (\d+\.\d+\.\d+)/],
    ['README.zh-CN.md', /状态：(\d+\.\d+\.\d+)/],
    ['docs/RELEASE.md', /Version \*\*(\d+\.\d+\.\d+)\*\*/],
    ['site/public/index.html', /class="status">(\d+\.\d+\.\d+) ·/],
    ['site/public/index-zh.html', /class="status">(\d+\.\d+\.\d+) ·/],
    ['site/scripts/share-card.html', /<span>(\d+\.\d+\.\d+) ·/],
  ]
  for (const [file, pattern] of pages) {
    const match = pattern.exec(read(file))
    assert.ok(match !== null, `${file} names the version`)
    assert.equal(match[1], version, file)
  }
})

test('the changelog opens on the version package.json carries', () => {
  const changelog = read('CHANGELOG.md')
  const first = /^## (\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}$/m.exec(changelog)
  assert.ok(first !== null, 'the changelog has dated release headings')
  assert.equal(first[1], version)
  // It ships with the package, so the notes are there to be read.
  assert.ok(JSON.parse(read('package.json')).files.includes('CHANGELOG.md'))
})

test('every page that names the store schema names the one the migrations reach', () => {
  const pages = [
    ['README.md', /store schema \(v(\d+)\)/],
    ['README.zh-CN.md', /库结构（schema v(\d+)）/],
    ['docs/RELEASE.md', /schema \*\*v(\d+)\*\*/],
  ]
  for (const [file, pattern] of pages) {
    const match = pattern.exec(read(file))
    assert.ok(match !== null, `${file} names the schema`)
    assert.equal(Number(match[1]), SCHEMA_VERSION, file)
  }
  // The upgrade table has a row for it, and the example of a too-new store is
  // one version ahead of this plugin rather than the version it now is.
  const release = read('docs/RELEASE.md')
  assert.ok(release.includes(`| v${SCHEMA_VERSION} |`), 'the migration table lists the current version')
  assert.ok(release.includes(`schema v${SCHEMA_VERSION + 1} is newer than this plugin supports (v${SCHEMA_VERSION})`))
})

test('both READMEs name the runtime the configuration defaults to', () => {
  const runtime = resolveConfig({}).runtime
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const match = /\| `runtime` \| `(\w+)` \|/.exec(read(file))
    assert.ok(match !== null, `${file} names the runtime default`)
    assert.equal(match[1], runtime, file)
  }
})
