// The site is two pages, one stylesheet and no JavaScript, and nothing builds
// it. These tests are what notices a reference that leads to a file that is
// not there, a second voice in the stylesheet, or one language drifting away
// from the other. The version each page names is checked in version.test.js.

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const site = path.join(root, 'site')
const publicDir = path.join(site, 'public')
const scriptsDir = path.join(site, 'scripts')
const pages = ['index.html', 'index-zh.html']
const read = (dir, file) => readFileSync(path.join(dir, file), 'utf8')

// `href` and `src` values, in the order the page uses them.
const references = (html) => [...html.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((match) => match[1])
const local = (value) => !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('//')
const withoutQuery = (value) => value.split(/[?#]/)[0]
const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1])
// The tags of a page in order, comments aside: its structure, not its words.
const shape = (html) => (html.replace(/<!--[\s\S]*?-->/g, '').match(/<[a-z][a-z0-9-]*/gi) ?? [])
  .map((tag) => tag.toLowerCase())

test('every reference in a page leads to a file that is there', () => {
  for (const page of pages) {
    const html = read(publicDir, page)
    for (const value of references(html)) {
      if (!local(value)) continue
      if (value.startsWith('#')) {
        assert.ok(ids(html).includes(value.slice(1)), `${page} → ${value}`)
        continue
      }
      const target = path.resolve(publicDir, withoutQuery(value))
      assert.ok(target.startsWith(publicDir + path.sep), `${page} → ${value} stays inside the site`)
      assert.ok(existsSync(target), `${page} → ${value}`)
    }
  }
})

test('the site ships no JavaScript and no inline style', () => {
  const documents = [...pages.map((page) => [publicDir, page]), [scriptsDir, 'share-card.html']]
  for (const [dir, file] of documents) {
    const html = read(dir, file)
    // A JSON-LD block is data for crawlers, not code the browser runs. It must
    // parse as JSON, and every other script element is refused.
    const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
    for (const match of html.matchAll(jsonLd)) {
      assert.doesNotThrow(() => JSON.parse(match[1]), `${file} JSON-LD is valid JSON`)
    }
    assert.doesNotMatch(html.replace(jsonLd, ''), /<script/i, `${file} has no script element`)
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${file} has no inline event handler`)
    assert.doesNotMatch(html, /javascript:/i, `${file} has no javascript: address`)
    assert.doesNotMatch(html, /\sstyle="/i, `${file} writes no style of its own`)
  }
  // The host is told the same thing, so a script that slipped in would not run.
  assert.match(read(publicDir, '_headers'), /script-src 'none'/)
})

test('one stylesheet, and every value it reads is defined in it', () => {
  for (const page of pages) {
    const sheets = [...read(publicDir, page).matchAll(/<link rel="stylesheet" href="([^"]+)"/g)]
      .map((match) => match[1])
    assert.deepEqual(sheets, ['styles.css'], page)
  }
  const css = read(publicDir, 'styles.css')
  const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]))
  for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
    assert.ok(defined.has(match[1]), `styles.css reads ${match[1]}`)
  }
  for (const match of css.matchAll(/url\(\s*['"]?([^'")]+)/g)) {
    if (!local(match[1])) continue
    assert.ok(existsSync(path.resolve(publicDir, withoutQuery(match[1]))), `styles.css → ${match[1]}`)
  }
})

test('the stylesheet carries the web roles the site document lists', () => {
  const css = read(publicDir, 'styles.css')
  const documented = [...read(site, 'README.md').matchAll(/^\| `(--[a-z-]+)` \| ([a-z-]+) \| `(#[0-9A-Fa-f]{6})` \|$/gm)]
  assert.equal(documented.length, 8, 'the eight web roles are listed')
  for (const [, name, role, value] of documented) {
    const declared = new RegExp(`${name}:\\s*${value}\\s*;`, 'i')
    assert.match(css, declared, `${role} is ${value}`)
  }
})

test('the two languages are one page', () => {
  const en = read(publicDir, 'index.html')
  const zh = read(publicDir, 'index-zh.html')
  assert.match(en, /<html lang="en">/)
  assert.match(zh, /<html lang="zh-Hans">/)
  assert.deepEqual(shape(zh), shape(en), 'the same elements in the same order')
  assert.deepEqual(ids(zh), ids(en), 'the same anchors')
  // Each page offers the other, and both point at the same places outside. A
  // page's own address (canonical and alternate-language links) is not one of
  // them: those name the page itself, so they differ by language.
  assert.ok(references(en).includes('index-zh.html'))
  assert.ok(references(zh).includes('index.html'))
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(en)
  assert.ok(canonical !== null, 'the English page names its address')
  const origin = new URL(canonical[1]).origin
  // The family link goes to the main page in the page's own language: the
  // English page links to https://taoquo.com/, the Chinese page to its Chinese
  // edition. That one link differs by design; every other outside address is
  // the same on both pages.
  assert.ok(references(en).includes('https://taoquo.com/'), 'the English page links to the family home')
  assert.ok(references(zh).includes('https://taoquo.com/index-zh'), 'the Chinese page links to the family home in Chinese')
  const familyHome = (value) => (value === 'https://taoquo.com/index-zh' ? 'https://taoquo.com/' : value)
  const outside = (html) => references(html)
    .filter((value) => !local(value) && !value.startsWith(`${origin}/`))
    .map(familyHome)
    .sort()
  assert.deepEqual(outside(zh), outside(en))
})

test('the share card is drawn from files that are there', () => {
  const html = read(scriptsDir, 'share-card.html')
  for (const value of references(html)) {
    if (!local(value)) continue
    const target = path.resolve(scriptsDir, withoutQuery(value))
    assert.ok(target.startsWith(site + path.sep), `share-card.html → ${value} stays inside the site`)
    assert.ok(existsSync(target), `share-card.html → ${value}`)
  }
})
