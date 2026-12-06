// The plugin lives in a source repository; the workbench store does not. A
// missing default here would put a live SQLite file (and every case in it)
// under the package directory, which is exactly what must not happen when the
// package is linked into a running Harness.

import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { readyItem, withWorkbench } from './fixtures.js'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outside = (path) => !resolve(path).startsWith(packageRoot + '/') && resolve(path) !== packageRoot

test('by default the store and the agent root live in the DSH home, not the package', () => {
  const saved = process.env.DSH_HOME
  delete process.env.DSH_HOME
  try {
    const cfg = resolveConfig({})
    const home = join(homedir(), '.dsh')
    assert.equal(cfg.dshHome, home)
    assert.equal(cfg.workbenchDir, join(home, 'workbench'))
    assert.equal(cfg.dbPath, join(home, 'workbench', 'workbench.sqlite'))
    assert.equal(cfg.rootPath, home, 'the store lives in the Harness home')
    assert.equal(cfg.workspaceRoot, join(home, 'workspace'), 'a stage starts in the workspace, not in the store')
    assert.equal(cfg.workspaceRoot.startsWith(cfg.workbenchDir), false, 'the workspace is not inside the workbench directory')
    assert.ok(outside(cfg.dbPath), 'the database is outside the package')
    assert.ok(outside(cfg.workbenchDir), 'the store directory is outside the package')
    assert.ok(outside(cfg.rootPath), 'agent working directories are outside the package')
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('DSH_HOME moves the store with the Harness', () => {
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-isolation-home'
  try {
    const cfg = resolveConfig({})
    assert.equal(cfg.dbPath, '/tmp/dsh-isolation-home/workbench/workbench.sqlite')
    assert.equal(cfg.rootPath, '/tmp/dsh-isolation-home')
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('a linked install keeps the package read-only at runtime', () => {
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-linked-home'
  try {
    const cfg = resolveConfig({ workbenchDir: '/tmp/dsh-linked-home/cases' })
    assert.equal(cfg.dbPath, '/tmp/dsh-linked-home/cases/workbench.sqlite')
    assert.ok(outside(cfg.dbPath))
    // Skills ship with the code and are read, never written.
    assert.ok(resolve(cfg.skillsDir).startsWith(packageRoot), 'skills are the only package-local path')
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('an explicit rootPath or workspaceRoot decides where a stage starts', () => {
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-isolation-home'
  try {
    // An operator who set `rootPath` meant that directory as the workspace.
    assert.equal(resolveConfig({ rootPath: '/tmp/my-repo' }).workspaceRoot, '/tmp/my-repo')
    assert.equal(resolveConfig({ rootPath: '/tmp/my-repo', workspaceRoot: '/tmp/elsewhere' }).workspaceRoot, '/tmp/elsewhere')
    assert.equal(resolveConfig({ workspaceRoot: '/tmp/elsewhere' }).rootPath, '/tmp/dsh-isolation-home')
    assert.equal(resolveConfig({ workspaceRoot: '  ' }).workspaceRoot, '/tmp/dsh-isolation-home/workspace')
    assert.equal(resolveConfig({}).autoReviewOnFinish, true)
    assert.equal(resolveConfig({ autoReviewOnFinish: false }).autoReviewOnFinish, false)
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('a stage works in the workspace root, and the store is off limits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-store-'))
  const work = mkdtempSync(join(tmpdir(), 'dsh-work-'))
  const storeDir = join(dir, 'workbench')
  mkdirSync(storeDir, { recursive: true })
  try {
    withWorkbench(({ service, drain }) => {
      service.updateWorkspacePolicy({
        policy: { readRoots: [work, join(storeDir, 'artifacts'), dir] },
      }, 'human:local')
      const item = readyItem(service, { type: 'research' })
      service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
      drain()
      const receipt = service.listEvents(item.id).find((event) => event.type === 'assignment.context').payload.receipt
      assert.equal(receipt.context.cwd, work, 'the stage starts in the workspace, not in the store home')
      assert.deepEqual(
        receipt.context.readRoots,
        [work, dir],
        'a root inside the store is dropped; a wider one stays, with the store named as off limits',
      )
      assert.deepEqual(receipt.context.offLimits, [storeDir])
    }, { dir, service: { dbPath: join(storeDir, 'workbench.sqlite'), workspaceRoot: work } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
})
