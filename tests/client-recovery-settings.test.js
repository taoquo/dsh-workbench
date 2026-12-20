// A backup can be restored from Settings, with a confirmation and the name of
// the safety backup that can undo it; the workspace root can be pointed at
// another repository; and when the store cannot open at all the page becomes
// a recovery panel that lists backups and stages a restore.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, findByTestId, loadInternals, resetTime, textOf as treeText } from './client-harness.js'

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
// `mount` renders only the component it is given: a child component such as
// ConfirmDialog stays an element, so the tests read its props and call its
// handlers the way the dialog would.
const findDialog = (tree, ctx, testid) => findEls(tree, (node) => node.type === ctx.ConfirmDialog
  && node.props?.testid === testid)[0] ?? null
const textEl = (node) => {
  const parts = []
  walkElements(node, (entry) => {
    for (const child of entry.props?.children ?? []) {
      if (typeof child === 'string' || typeof child === 'number') parts.push(String(child))
    }
  })
  return parts.join('')
}

/**
 * A fetch driven by route: `handler(path, body)` returns `{ value }` for a
 * success or `{ error: { code, message, details } }` for a refusal. Every call
 * is recorded.
 */
function stubFetch(handler) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const path = String(url).replace(/^.*\/workbench\/api/, '')
    const body = init?.body === undefined ? null : JSON.parse(init.body)
    calls.push({ path, body })
    const answer = await handler(path, body)
    if (answer && answer.error) {
      return {
        status: answer.status ?? 400,
        text: async () => JSON.stringify({ ok: false, error: answer.error }),
      }
    }
    return {
      status: 200,
      text: async () => JSON.stringify({ ok: true, value: answer?.value ?? answer }),
    }
  }
  return calls
}

const backupEntry = {
  name: 'backup-2026-12-14T10-00-00-000Z-manual', kind: 'manual',
  createdAt: '2026-12-14T10:00:00.000Z', size: 4096,
  files: { count: 2, bytes: 1200 },
}

function settingsProps(ctx, overrides = {}) {
  const t = (key) => ctx.en[key] ?? key
  return {
    settings: {
      pluginVersion: '0.2.3', schemaVersion: 15, expectedSchemaVersion: 15,
      rootPath: '/store', path: '/store/workbench.sqlite', journalMode: 'wal',
      workspaceRoot: '/old/repo',
      workspace: { id: 'ws_default', rootPath: '/old/repo', policy: {}, updatedAt: '2026-12-14T09:00:00.000Z' },
      outbox: { pending: 0, delivered: 12, failed: 0, skipped: 0 },
      runtime: { selected: 'local', adapters: [] },
      workflows: 7, workspaces: { available: true, worktreesDir: '/worktrees' },
      process: { mode: 'active', owner: null },
      stats: {},
    },
    projects: [], items: [], t, projectDraft: '', setProjectDraft() {},
    createProject: async () => {}, openProject: () => {}, backup: async () => ({}),
    lastBackup: null, refresh: async () => {}, busy: false, onOpenTask() {},
    locale: 'en', onChangeLocale() {}, theme: 'light', onThemeChange() {},
    ...overrides,
  }
}

function mountSettings(overrides = {}) {
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const handler = overrides.handler ?? (() => ({ value: [] }))
  const calls = stubFetch(handler)
  let refreshed = 0
  const app = ctx.mount(ctx.Settings, settingsProps(ctx, {
    refresh: async () => { refreshed += 1 },
    ...overrides.props,
  }))
  return { ctx, app, calls, refreshed: () => refreshed }
}

test('Settings: restoring a backup confirms, stages it and names the safety backup', async () => {
  const calls = stubFetch((path) => {
    if (path === '/queries/backups') return { value: [backupEntry] }
    if (path === '/commands/restore') {
      return { value: { staged: true, name: backupEntry.name, restartRequired: true, safetyBackup: 'before-restore-2026-12-15T01-00-00-000Z' } }
    }
    return { value: [] }
  })
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const app = ctx.mount(ctx.Settings, settingsProps(ctx))
  await drain()
  let tree = app.render()

  const restore = findEl(tree, `backup-restore-${backupEntry.name}`)
  assert.notEqual(restore, null, 'every backup row has a restore button')
  assert.equal(textEl(restore), ctx.en.restoreButton)

  restore.props.onClick()
  tree = app.render()
  const dialog = findDialog(tree, ctx, 'restore-confirm')
  assert.notEqual(dialog, null, 'restoring asks first')
  assert.equal(dialog.props.title, ctx.en.restoreConfirmTitle)
  assert.ok(dialog.props.body.includes(backupEntry.name), 'the dialog names the backup')
  assert.equal(calls.filter((call) => call.path === '/commands/restore').length, 0)
  await dialog.props.onConfirm()
  await drain()
  tree = app.render()

  const sent = calls.filter((call) => call.path === '/commands/restore')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].body, { name: backupEntry.name })
  const result = textEl(findEl(tree, 'restore-result'))
  assert.ok(result.includes(backupEntry.name))
  assert.ok(result.includes('before-restore-2026-12-15T01-00-00-000Z'), 'the safety backup is named so a restore can be undone')
  assert.equal(findEl(tree, 'restore-error'), null)
  assert.equal(findDialog(tree, ctx, 'restore-confirm'), null, 'the dialog closes once the answer lands')
  assert.ok(calls.filter((call) => call.path === '/queries/backups').length >= 2, 'the list is read again')
})

test('Settings: a restore the server refuses says why', async () => {
  const calls = stubFetch((path) => {
    if (path === '/queries/backups') return { value: [backupEntry] }
    if (path === '/commands/restore') {
      return { error: { code: 'VALIDATION', message: `no backup named ${backupEntry.name}` } }
    }
    return { value: [] }
  })
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const app = ctx.mount(ctx.Settings, settingsProps(ctx))
  await drain()
  let tree = app.render()
  findEl(tree, `backup-restore-${backupEntry.name}`).props.onClick()
  tree = app.render()
  await findDialog(tree, ctx, 'restore-confirm').props.onConfirm()
  await drain()
  tree = app.render()

  assert.equal(calls.filter((call) => call.path === '/commands/restore').length, 1)
  assert.equal(findEl(tree, 'restore-result'), null)
  const failed = findEl(tree, 'restore-error')
  assert.notEqual(failed, null)
  assert.ok(textEl(failed).includes(`no backup named ${backupEntry.name}`))
})

test('Settings: changing the workspace root asks first and reports the saved path or the refusal', async () => {
  let answer = { value: { id: 'ws_default', rootPath: '/new/repo', changed: true } }
  const calls = stubFetch((path) => {
    if (path === '/commands/set-workspace-root') return answer
    return { value: [] }
  })
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const app = ctx.mount(ctx.Settings, settingsProps(ctx))
  await drain()
  let tree = app.render()

  const change = findEl(tree, 'workspace-root-change')
  assert.equal(change.props.disabled, true, 'an empty field has nothing to send')

  findEl(tree, 'workspace-root-input').props.onChange({ target: { value: '  /new/repo  ' } })
  tree = app.render()
  assert.equal(findEl(tree, 'workspace-root-change').props.disabled, false)
  findEl(tree, 'workspace-root-change').props.onClick()
  tree = app.render()
  const dialog = findDialog(tree, ctx, 'workspace-root-confirm')
  assert.notEqual(dialog, null)
  assert.ok(dialog.props.body.includes('/new/repo'))
  assert.equal(calls.filter((call) => call.path === '/commands/set-workspace-root').length, 0)

  await dialog.props.onConfirm()
  await drain()
  tree = app.render()
  const sent = calls.filter((call) => call.path === '/commands/set-workspace-root')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].body, { path: '/new/repo' })
  const notice = findEl(tree, 'workspace-root-notice')
  assert.notEqual(notice, null)
  assert.ok(textEl(notice).includes('/new/repo'))
  assert.equal(notice.props.role, 'status')

  // A refusal from the server is shown in the panel's words, not the raw code.
  answer = {
    error: {
      code: 'CONFLICT',
      message: '2 run(s) have not finished; finish or cancel them before moving the workspace',
      details: { reason: 'unfinished_runs', runs: [{ runId: 'run_1', status: 'running' }, { runId: 'run_2', status: 'paused' }] },
    },
  }
  findEl(tree, 'workspace-root-input').props.onChange({ target: { value: '/other/repo' } })
  tree = app.render()
  findEl(tree, 'workspace-root-change').props.onClick()
  tree = app.render()
  await findDialog(tree, ctx, 'workspace-root-confirm').props.onConfirm()
  await drain()
  tree = app.render()
  const refused = findEl(tree, 'workspace-root-notice')
  assert.equal(refused.props.role, 'alert')
  assert.equal(textEl(refused), ctx.en.workspaceRootUnfinishedRuns.replace('{count}', '2'))
  assert.ok(refused.props.title.includes('have not finished'), 'the server detail stays available on hover')
})

test('workspaceRootOutcome maps every validation reason and both conflicts', () => {
  const ctx = loadInternals(['workspaceRootOutcome', 'en'])
  const t = (key) => ctx.en[key] ?? key
  const outcomes = {
    required: t('workspaceRootRequired'), not_absolute: t('workspaceRootNotAbsolute'),
    not_a_directory: t('workspaceRootNotDirectory'), not_a_repo: t('workspaceRootNotRepo'),
    no_commits: t('workspaceRootNoCommits'), git_unavailable: t('workspaceRootGitUnavailable'),
  }
  for (const [reason, expected] of Object.entries(outcomes)) {
    assert.equal(ctx.workspaceRootOutcome({ code: 'VALIDATION', details: { reason } }, t), expected)
  }
  assert.equal(
    ctx.workspaceRootOutcome({ code: 'CONFLICT', details: { reason: 'dirty_worktrees', worktrees: [{}, {}, {}] } }, t),
    ctx.en.workspaceRootDirtyWorktrees.replace('{count}', '3'),
  )
})

test('StoreRecovery: shows what is wrong, lists backups and stages one for the restart', async () => {
  let backupReads = 0
  const calls = stubFetch((path, body) => {
    if (path === '/queries/backups') { backupReads += 1; return { value: [backupEntry] } }
    if (path === '/commands/restore') {
      return { value: { staged: true, name: body.name, restartRequired: true } }
    }
    return { value: [] }
  })
  resetTime()
  const ctx = loadInternals(['StoreRecovery', 'ConfirmDialog', 'en'])
  const t = (key) => ctx.en[key] ?? key
  let retries = 0
  const error = {
    code: 'STORE_UNAVAILABLE', message: 'store is unavailable',
    details: { result: 'page 3 is corrupt' },
  }
  const app = ctx.mount(ctx.StoreRecovery, { error, t, onRetry: () => { retries += 1 } })
  await drain()
  let tree = app.render()

  assert.ok(textEl(findEl(tree, 'store-recovery')).includes('page 3 is corrupt'), 'the integrity result is on the panel')
  assert.notEqual(findEl(tree, `recovery-backup-${backupEntry.name}`), null)
  const button = findEl(tree, `recovery-restore-${backupEntry.name}`)
  assert.notEqual(button, null)

  button.props.onClick()
  tree = app.render()
  const dialog = findDialog(tree, ctx, 'recovery-restore-confirm')
  assert.notEqual(dialog, null)
  assert.ok(dialog.props.body.includes(backupEntry.name))
  await dialog.props.onConfirm()
  await drain()
  tree = app.render()

  const sent = calls.filter((call) => call.path === '/commands/restore')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].body, { name: backupEntry.name })
  const result = findEl(tree, 'recovery-result')
  assert.notEqual(result, null)
  // Recovery mode makes no safety backup; the answer still names the backup and asks for a restart.
  assert.equal(textEl(result), ctx.en.restoreStagedNoSafety.replace('{name}', backupEntry.name))
  assert.notEqual(findEl(tree, 'recovery-restart-hint'), null, 'the panel says the restore takes effect on restart')
  assert.equal(backupReads, 2, 'the list is read again after a restore')

  findEl(tree, 'recovery-retry').props.onClick()
  assert.equal(retries, 1)
})

test('StoreRecovery: empty list and unreadable list each say so', async () => {
  resetTime()
  const ctx = loadInternals(['StoreRecovery', 'ConfirmDialog', 'en'])
  const t = (key) => ctx.en[key] ?? key
  const error = { code: 'STORE_UNAVAILABLE', message: 'store is unavailable', details: { result: 'corrupt' } }

  stubFetch(() => ({ value: [] }))
  let app = ctx.mount(ctx.StoreRecovery, { error, t, onRetry() {} })
  await drain()
  assert.ok(textEl(app.render()).includes(ctx.en.recoveryNoBackups))

  stubFetch(() => ({ error: { code: 'INTERNAL', message: 'unable to list backups' } }))
  app = ctx.mount(ctx.StoreRecovery, { error, t, onRetry() {} })
  await drain()
  const tree = app.render()
  const failed = findEl(tree, 'recovery-backups-error')
  assert.notEqual(failed, null)
  assert.ok(textEl(failed).includes('unable to list backups'))
})

test('a page whose store cannot open becomes the recovery panel', async () => {
  resetTime()
  const { module, react, renderTree, doc, zh, en, rememberToken } = loadInternals(['zh', 'en', 'rememberToken'])
  rememberToken('test-token')
  const registered = {}
  module.apply({
    locale: { bind: () => (key) => en[key] ?? zh[key] ?? key, register() {} },
    effect() {},
    slots: {
      inject: (name, fn) => fn(),
      register: (spec, Component) => { registered[spec.name] = Component; return () => {} },
    },
  })
  stubFetch((path) => {
    if (path === '/queries/backups') return { value: [backupEntry] }
    return {
      status: 503,
      error: {
        code: 'STORE_UNAVAILABLE', message: 'the store could not be opened',
        details: { result: 'database disk image is malformed' },
      },
    }
  })
  const page = renderTree(react.createElement(registered.main, {}), doc)
  let tree = null
  for (let round = 0; round < 50; round += 1) {
    await drain()
    tree = page.render()
    if (findByTestId(tree, `recovery-backup-${backupEntry.name}`) !== null) break
  }
  const panel = findByTestId(tree, 'store-recovery')
  assert.notEqual(panel, null, 'the error panel is the recovery one')
  assert.equal(findByTestId(tree, 'panel-error'), null)
  const text = treeText(panel)
  assert.ok(text.includes('database disk image is malformed'), 'the integrity result is named')
  assert.notEqual(findByTestId(tree, `recovery-backup-${backupEntry.name}`), null, 'the backups are listed')
})

test('Settings: the scripts form saves setup, cleanup and env passthrough together', async () => {
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const calls = stubFetch((path) => {
    if (path === '/commands/update-workspace-policy') return { value: { updated: true } }
    return { value: [] }
  })
  const base = settingsProps(ctx)
  const settings = {
    ...base.settings,
    workspace: {
      ...base.settings.workspace,
      policy: {
        scripts: { setup: 'npm ci', cleanup: 'rm -rf tmp', envPassthrough: ['CI', 'NODE_ENV'] },
      },
    },
  }
  const app = ctx.mount(ctx.Settings, { ...base, settings })
  await drain()
  let tree = app.render()

  const setup = findEl(tree, 'policy-setup-script')
  const cleanup = findEl(tree, 'policy-cleanup-script')
  const env = findEl(tree, 'policy-env-passthrough')
  assert.equal(setup.props.value, 'npm ci')
  assert.equal(cleanup.props.value, 'rm -rf tmp')
  assert.equal(env.props.value, 'CI\nNODE_ENV', 'saved passthrough names appear one per line')
  assert.ok(textEl(tree).includes(ctx.en.envPassthrough), 'the passthrough field is labelled')
  assert.ok(textEl(tree).includes(ctx.en.envPassthroughHint), 'the reserved names are explained')

  setup.props.onChange({ target: { value: '  npm run build  ' } })
  cleanup.props.onChange({ target: { value: '' } })
  env.props.onChange({ target: { value: ' CI \n\n FOO \n CI \n FOO ' } })
  tree = app.render()
  await findEl(tree, 'policy-save').props.onClick()
  await drain()

  const saved = calls.filter((call) => call.path === '/commands/update-workspace-policy')
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].body.policy.scripts, {
    setup: 'npm run build',
    cleanup: null,
    envPassthrough: ['CI', 'FOO'],
  })
  assert.ok(textEl(app.render()).includes(ctx.en.policySaved))
})

test('Settings: clearing the scripts form sends nulls and an empty passthrough list', async () => {
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const calls = stubFetch((path) => {
    if (path === '/commands/update-workspace-policy') return { value: { updated: true } }
    return { value: [] }
  })
  const base = settingsProps(ctx)
  const settings = {
    ...base.settings,
    workspace: {
      ...base.settings.workspace,
      policy: { scripts: { setup: 'make', cleanup: 'make clean', envPassthrough: ['CI'] } },
    },
  }
  const app = ctx.mount(ctx.Settings, { ...base, settings })
  await drain()
  let tree = app.render()
  findEl(tree, 'policy-setup-script').props.onChange({ target: { value: '   ' } })
  findEl(tree, 'policy-cleanup-script').props.onChange({ target: { value: '' } })
  findEl(tree, 'policy-env-passthrough').props.onChange({ target: { value: ' \n  \n' } })
  tree = app.render()
  await findEl(tree, 'policy-save').props.onClick()
  await drain()

  const saved = calls.filter((call) => call.path === '/commands/update-workspace-policy')
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].body.policy.scripts, { setup: null, cleanup: null, envPassthrough: [] })
})

test('Settings: the policy tools field narrows the list and clears back to null', async () => {
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const calls = stubFetch((path) => {
    if (path === '/commands/update-workspace-policy') return { value: { updated: true } }
    return { value: [] }
  })
  const base = settingsProps(ctx)
  const settings = {
    ...base.settings,
    workspace: {
      ...base.settings.workspace,
      policy: { tools: ['read', 'workbench_web_search'] },
    },
  }
  const app = ctx.mount(ctx.Settings, { ...base, settings })
  await drain()
  let tree = app.render()

  const tools = findEl(tree, 'policy-tools')
  assert.notEqual(tools, null)
  assert.equal(tools.props.value, 'read\nworkbench_web_search')
  assert.ok(textEl(tree).includes(ctx.en.policyToolsTitle))
  assert.ok(textEl(tree).includes(ctx.en.policyToolsHint))

  tools.props.onChange({ target: { value: ' read \n\n glob \n read ' } })
  tree = app.render()
  await findEl(tree, 'policy-save').props.onClick()
  await drain()
  let saved = calls.filter((call) => call.path === '/commands/update-workspace-policy')
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].body.policy.tools, ['read', 'glob'])

  tree = app.render()
  findEl(tree, 'policy-tools').props.onChange({ target: { value: ' \n ' } })
  tree = app.render()
  await findEl(tree, 'policy-save').props.onClick()
  await drain()
  saved = calls.filter((call) => call.path === '/commands/update-workspace-policy')
  assert.equal(saved.length, 2)
  assert.equal(saved[1].body.policy.tools, null, 'an empty list clears back to the deployment default')
})

test('Settings: the tool-call ceiling is saved as a number and clears back to null', async () => {
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  const calls = stubFetch((path) => {
    if (path === '/commands/update-workspace-policy') return { value: { updated: true } }
    return { value: [] }
  })
  const base = settingsProps(ctx)
  const settings = {
    ...base.settings,
    workspace: {
      ...base.settings.workspace,
      policy: { budget: { maxToolCalls: 300 } },
    },
  }
  const app = ctx.mount(ctx.Settings, { ...base, settings })
  await drain()
  let tree = app.render()

  const field = findEl(tree, 'policy-max-tool-calls')
  assert.equal(field.props.value, 300)
  assert.ok(textEl(tree).includes(ctx.en.policyMaxToolCalls))
  assert.ok(textEl(tree).includes(ctx.en.policyMaxToolCallsHint))

  field.props.onChange({ target: { value: '220' } })
  tree = app.render()
  await findEl(tree, 'policy-save').props.onClick()
  await drain()
  let saved = calls.filter((call) => call.path === '/commands/update-workspace-policy')
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].body.policy.budget, { maxToolCalls: 220 })

  tree = app.render()
  findEl(tree, 'policy-max-tool-calls').props.onChange({ target: { value: '' } })
  tree = app.render()
  await findEl(tree, 'policy-save').props.onClick()
  await drain()
  saved = calls.filter((call) => call.path === '/commands/update-workspace-policy')
  assert.equal(saved.length, 2)
  assert.equal(saved[1].body.policy.budget, null, 'an empty field falls back to the built-in default')
})

test('Settings: a pending restore is shown, replaced with a warning and can be canceled', async () => {
  resetTime()
  const ctx = loadInternals(['Settings', 'ConfirmDialog', 'en'])
  let staged = { name: backupEntry.name, stagedAt: '2026-12-14T11:00:00.000Z', applying: false }
  const calls = stubFetch((path, body) => {
    if (path === '/queries/backups') return { value: [backupEntry] }
    if (path === '/queries/restore') return { value: { staged } }
    if (path === '/commands/restore') {
      return { value: { staged: true, name: body.name, stagedAt: '2026-12-16T00:00:00.000Z', restartRequired: true } }
    }
    if (path === '/commands/cancel-restore') {
      staged = null
      return { value: { canceled: true, name: backupEntry.name } }
    }
    return { value: [] }
  })
  const base = settingsProps(ctx)
  const app = ctx.mount(ctx.Settings, base)
  await drain()
  let tree = app.render()

  assert.notEqual(findEl(tree, 'restore-pending'), null)
  const pendingText = findEl(tree, 'restore-pending-text')
  assert.ok(textEl(pendingText).includes(backupEntry.name), 'the pending restore names the backup')

  findEl(tree, `backup-restore-${backupEntry.name}`).props.onClick()
  tree = app.render()
  let dialog = findDialog(tree, ctx, 'restore-confirm')
  assert.notEqual(dialog, null)
  assert.ok(dialog.props.body.includes(
    ctx.en.restoreReplacePending.replace('{name}', backupEntry.name),
  ), 'staging another backup warns that it replaces the pending restore')
  dialog.props.onCancel()
  tree = app.render()
  assert.equal(calls.filter((call) => call.path === '/commands/restore').length, 0)

  findEl(tree, 'restore-cancel').props.onClick()
  tree = app.render()
  dialog = findDialog(tree, ctx, 'restore-cancel-confirm')
  assert.notEqual(dialog, null)
  assert.equal(dialog.props.title, ctx.en.restoreCancelConfirmTitle)
  assert.ok(dialog.props.body.includes(backupEntry.name))
  await dialog.props.onConfirm()
  await drain()
  tree = app.render()
  assert.equal(findEl(tree, 'restore-pending'), null)
  assert.equal(textEl(findEl(tree, 'restore-cancel-result')), ctx.en.restoreCanceled)
  const canceled = calls.filter((call) => call.path === '/commands/cancel-restore')
  assert.equal(canceled.length, 1)
  assert.deepEqual(canceled[0].body, {})
  assert.equal(calls.filter((call) => call.path === '/commands/restore').length, 0)
})

test('StoreRecovery: a pending restore is visible and can be canceled', async () => {
  resetTime()
  let staged = { name: backupEntry.name, stagedAt: '2026-12-14T11:00:00.000Z' }
  const calls = stubFetch((path) => {
    if (path === '/queries/backups') return { value: [backupEntry] }
    if (path === '/queries/restore') return { value: { staged } }
    if (path === '/commands/cancel-restore') {
      staged = null
      return { value: { canceled: true, name: backupEntry.name } }
    }
    return { value: [] }
  })
  const ctx = loadInternals(['StoreRecovery', 'ConfirmDialog', 'en'])
  const t = (key) => ctx.en[key] ?? key
  const error = { code: 'STORE_UNAVAILABLE', message: 'store is unavailable', details: { result: 'page 3 is corrupt' } }
  const app = ctx.mount(ctx.StoreRecovery, { error, t, onRetry() {} })
  await drain()
  let tree = app.render()

  assert.notEqual(findEl(tree, 'recovery-restore-pending'), null)
  assert.ok(textEl(findEl(tree, 'recovery-restore-pending-text')).includes(backupEntry.name))

  findEl(tree, `recovery-restore-${backupEntry.name}`).props.onClick()
  tree = app.render()
  let dialog = findDialog(tree, ctx, 'recovery-restore-confirm')
  assert.notEqual(dialog, null)
  assert.ok(dialog.props.body.includes(
    ctx.en.restoreReplacePending.replace('{name}', backupEntry.name),
  ))
  dialog.props.onCancel()
  tree = app.render()

  findEl(tree, 'recovery-restore-cancel').props.onClick()
  tree = app.render()
  dialog = findDialog(tree, ctx, 'recovery-cancel-restore-confirm')
  assert.notEqual(dialog, null)
  assert.equal(dialog.props.title, ctx.en.restoreCancelConfirmTitle)
  await dialog.props.onConfirm()
  await drain()
  tree = app.render()
  assert.equal(findEl(tree, 'recovery-restore-pending'), null)
  assert.equal(textEl(findEl(tree, 'recovery-cancel-result')), ctx.en.restoreCanceled)
  assert.equal(calls.filter((call) => call.path === '/commands/cancel-restore').length, 1)
})
