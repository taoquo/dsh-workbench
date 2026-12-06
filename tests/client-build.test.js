// `client.js` is generated from `client/src/*` by `scripts/build-client.mjs`.
// The host loads the generated file, so the two must never drift: a hand edit
// to `client.js` is silently lost the next time someone rebuilds, and a hand
// edit to a fragment is silently absent from the panel until someone rebuilds.
// `npm run check:client` is the same comparison as a command; this is the same
// comparison as a test, so a plain `node --test` catches it too.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'

import { SOURCES, render, check } from '../scripts/build-client.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const committed = readFileSync(path.join(root, 'client.js'), 'utf8')

test('client.js is exactly what client/src generates', () => {
  assert.deepEqual(check(), { ok: true })
  assert.equal(render(), committed)
})

test('every fragment in client/src is part of the bundle', () => {
  const onDisk = readdirSync(path.join(root, 'client', 'src')).filter((name) => name.endsWith('.js')).sort()
  assert.deepEqual([...SOURCES].sort(), onDisk)
})

test('the generator is deterministic', () => {
  assert.equal(render(), render())
})

test('npm run check:client passes, and fails on a stale bundle', () => {
  const script = path.join(root, 'scripts', 'build-client.mjs')
  const ok = execFileSync(process.execPath, [script, '--check'], { cwd: root, encoding: 'utf8' })
  assert.match(ok, /client\.js matches client\/src/)

  // A bundle that no longer matches its sources must exit non-zero, and say
  // where it diverged. The scratch copy keeps the committed file untouched.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-client-'))
  try {
    const stale = path.join(dir, 'client.js')
    writeFileSync(stale, committed.replace('const NS = ', 'const NS =  '))
    const result = spawnCheck(script, stale)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /stale/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function spawnCheck(script, bundle) {
  // `--check` always compares against <root>/client.js, so point the script at
  // a scratch root that has the same layout.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-client-root-'))
  try {
    execFileSync('cp', ['-R', path.join(root, 'client'), dir])
    execFileSync('cp', [bundle, path.join(dir, 'client.js')])
    execFileSync('mkdir', ['-p', path.join(dir, 'scripts')])
    execFileSync('cp', [script, path.join(dir, 'scripts', 'build-client.mjs')])
    const result = { status: 0, stderr: '' }
    try {
      execFileSync(process.execPath, [path.join(dir, 'scripts', 'build-client.mjs'), '--check'],
        { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      result.status = error.status ?? 1
      result.stderr = String(error.stderr ?? '')
    }
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
