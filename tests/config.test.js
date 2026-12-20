import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply, warningLine } from '../index.js'
import { parseModelRef, resolveConfig } from '../src/config.js'
import { collectStderr, tempDir } from './helpers.js'

// The plugin writes its warnings to the error stream; this file collects them.
const stderr = collectStderr()

const DAY = 24 * 60 * 60 * 1000
const MB = 1024 * 1024
// Every config below that names no tool gets this one warning, after the
// ones about its own values.
const NO_TOOLS = 'no tool is configured for stages (runtimeTools, writableTools and shellTools are empty); every stage will run without tools'

test('a model ref is provider/model, with an optional recognised effort', () => {
  assert.deepEqual(parseModelRef('acme/fast-model'), { provider: 'acme', model: 'fast-model' })
  assert.deepEqual(parseModelRef('acme/fast-model/high'), {
    provider: 'acme', model: 'fast-model', reasoningEffort: 'high',
  })
})

test('a slash inside a model id is not mistaken for an effort', () => {
  assert.deepEqual(parseModelRef('openrouter/vendor/family/model'), {
    provider: 'openrouter', model: 'vendor/family/model',
  })
})

test('an unusable ref is not the default in silence: it is dropped, and named', () => {
  assert.equal(parseModelRef('no-slash'), null)
  assert.equal(parseModelRef(''), null)
  assert.equal(parseModelRef(undefined), null)
  const config = resolveConfig({ stageModels: { analyst: 'bad', engineer: 'acme/strong' }, reviewModel: 'nope' })
  assert.deepEqual(config.stageModels, { engineer: { provider: 'acme', model: 'strong' } })
  assert.equal(config.reviewModel, null)
  assert.deepEqual(config.warnings, [
    NO_TOOLS,
    'stageModels.analyst: "bad" is not provider/model[/effort]; the profile default is used',
    'reviewModel: "nope" is not provider/model[/effort]; the profile default is used',
  ])
})

test('a real runtime with no tool configured is named as such; the simulator is not', () => {
  assert.deepEqual(resolveConfig({}).warnings, [NO_TOOLS])
  assert.deepEqual(resolveConfig({ runtimeTools: ['read'] }).warnings, [])
  assert.deepEqual(resolveConfig({ shellTools: ['bash'] }).warnings, [])
  // The simulator never calls a tool, so there is nothing to warn about.
  assert.deepEqual(resolveConfig({ runtime: 'local' }).warnings, [])
})

test('tool lists are names only, each once, from an array or a comma-separated string', () => {
  const config = resolveConfig({
    runtimeTools: ['read', ' read ', 'grep', 'Bad Name', '', 7, 'read'],
    writableTools: 'write, edit ,,apply_patch,write',
    shellTools: ['bash', 'bash'],
  })
  assert.deepEqual(config.runtimeTools, ['read', 'grep'])
  assert.deepEqual(config.writableTools, ['write', 'edit', 'apply_patch'])
  assert.deepEqual(config.shellTools, ['bash'])

  const empty = resolveConfig({})
  assert.deepEqual(empty.runtimeTools, [])
  assert.deepEqual(empty.writableTools, [])
  assert.deepEqual(empty.shellTools, [])
})

test('a tool the workbench itself registers is never a stage write or command tool', () => {
  const config = resolveConfig({
    runtimeTools: ['read', 'workbench_file_info', 'workbench_web_search'],
    writableTools: ['write', 'workbench_write_file'],
    shellTools: ['bash', 'workbench_run_command'],
  })
  // The workbench's own read-only tools stay available to a stage…
  assert.deepEqual(config.runtimeTools, ['read', 'workbench_file_info', 'workbench_web_search'])
  // …but a stage never writes or runs commands through the workbench: it acts
  // through the host, inside the worktree the run owns.
  assert.deepEqual(config.writableTools, ['write'])
  assert.deepEqual(config.shellTools, ['bash'])
})

test('an attachment is capped at ten megabytes unless the deployment says otherwise', () => {
  assert.equal(resolveConfig({}).maxAttachmentBytes, 10 * 1024 * 1024)
  assert.equal(resolveConfig({ maxAttachmentBytes: 1024 }).maxAttachmentBytes, 1024)
  assert.equal(resolveConfig({ maxAttachmentBytes: 0 }).maxAttachmentBytes, 10 * 1024 * 1024)
  assert.equal(resolveConfig({ maxAttachmentBytes: 'many' }).maxAttachmentBytes, 10 * 1024 * 1024)
})

test('every dropped tool name is named', () => {
  const config = resolveConfig({
    runtimeTools: ['read', 'Bad Name', 7, 'glob', '', null],
    writableTools: 'write, workbench_write_file',
    shellTools: 42,
  })
  assert.deepEqual(config.runtimeTools, ['read', 'glob'])
  assert.deepEqual(config.writableTools, ['write'])
  assert.deepEqual(config.shellTools, [])
  assert.deepEqual(config.warnings, [
    'runtimeTools: dropped "Bad Name" (a tool name is 2 to 41 lowercase letters, digits and underscores)',
    'runtimeTools: dropped 7 (a tool name is 2 to 41 lowercase letters, digits and underscores)',
    'runtimeTools: dropped null (a tool name is 2 to 41 lowercase letters, digits and underscores)',
    'writableTools: dropped "workbench_write_file" (a stage acts through the host\'s tools, never the workbench\'s own)',
    'shellTools: expected a list of tool names, got 42; no tool is granted',
  ])
})

test('a path that is not absolute is refused, and the refusal names the key', () => {
  const keys = ['workbenchDir', 'dbPath', 'skillsDir', 'rootPath', 'workspaceRoot', 'worktreesDir']
  for (const key of keys) {
    // A blank workspaceRoot is the one blank a path may be: it means "not set".
    const values = key === 'workspaceRoot' ? ['relative/dir', '~/dir', 42, { path: '/abs' }] : ['', '   ', 'relative/dir', '~/dir', 42, { path: '/abs' }]
    for (const value of values) {
      assert.throws(() => resolveConfig({ [key]: value }), (error) => {
        assert.equal(error.code, 'VALIDATION')
        assert.match(error.message, new RegExp(`^${key} must be an absolute path`))
        return true
      }, `${key} = ${JSON.stringify(value)}`)
    }
  }
  // Unset is not invalid: it takes the default.
  assert.equal(resolveConfig({ dbPath: null }).dbPath, resolveConfig({}).dbPath)
  assert.equal(resolveConfig({ dbPath: undefined }).dbPath, resolveConfig({}).dbPath)

  // A relative DSH_HOME makes the defaults relative, and they are refused too.
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = 'relative-home'
  try {
    assert.throws(() => resolveConfig({}), /workbenchDir must be an absolute path \(derived from DSH_HOME\)/)
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('a blank workspaceRoot stays the default, and says so', () => {
  const config = resolveConfig({ workspaceRoot: '  ' })
  assert.equal(config.workspaceRoot, resolveConfig({}).workspaceRoot)
  assert.deepEqual(config.warnings, [`workspaceRoot: blank; using ${config.workspaceRoot}`, NO_TOOLS])
})

test('a number has a ceiling, an unusable number is the default, and each says so', () => {
  const over = resolveConfig({
    scriptTimeoutMs: Infinity,
    maxBodyBytes: 1e12,
    runtimeTimeoutMs: DAY + 1,
    maxAttachmentBytes: 100 * MB,
    dispatcherIntervalMs: 1e12,
  })
  assert.equal(over.scriptTimeoutMs, 600_000)
  assert.equal(over.maxBodyBytes, 64 * MB)
  assert.equal(over.runtimeTimeoutMs, DAY)
  assert.equal(over.maxAttachmentBytes, 64 * MB)
  assert.equal(over.dispatcherIntervalMs, DAY)
  assert.deepEqual(over.warnings, [
    NO_TOOLS,
    'scriptTimeoutMs: Infinity is not a number of at least 1; using 600000',
    'maxBodyBytes: 1000000000000 is above the ceiling of 67108864; using 67108864',
    'runtimeTimeoutMs: 86400001 is above the ceiling of 86400000; using 86400000',
    'maxAttachmentBytes: 104857600 is above the ceiling of 67108864; using 67108864',
    'dispatcherIntervalMs: 1000000000000 is above the ceiling of 86400000; using 86400000',
  ])

  const unusable = resolveConfig({
    maxAttachmentBytes: 0,
    dispatcherIntervalMs: 'soon',
    recoveryStaleMs: -1,
    autoDispatch: 'yes',
    runtime: 'sim',
    stageModels: ['acme/strong'],
    agentPreset: 7,
  })
  assert.equal(unusable.maxAttachmentBytes, 10 * MB)
  assert.equal(unusable.dispatcherIntervalMs, 1500)
  assert.equal(unusable.recoveryStaleMs, 5000)
  assert.equal(unusable.autoDispatch, true)
  assert.equal(unusable.runtime, 'dsh')
  assert.deepEqual(unusable.stageModels, {})
  assert.deepEqual(unusable.warnings, [
    'agentPreset: expected a string, got 7; the profile default is used',
    'runtime: "sim" is not an adapter (local or dsh); using dsh',
    NO_TOOLS,
    'stageModels: expected an object of profile → model, got acme/strong; the profile default is used',
    'maxAttachmentBytes: 0 is not a number of at least 1; using 10485760',
    'dispatcherIntervalMs: "soon" is not a number of at least 1; using 1500',
    'recoveryStaleMs: -1 is not a number of at least 0; using 5000',
    'autoDispatch: "yes" is not true or false; using true',
  ])
})

test('a configuration that is used as written has nothing to warn about', () => {
  const config = resolveConfig({
    workbenchDir: '/srv/workbench',
    runtime: 'dsh',
    runtimeTools: ['read', 'grep'],
    writableTools: ['write'],
    shellTools: ['bash'],
    maxAttachmentBytes: 4 * MB,
    dispatcherIntervalMs: 2000,
    autoDispatch: false,
    stageModels: { engineer: 'acme/strong-model/high' },
    reviewModel: 'acme/cross-judge',
  })
  assert.deepEqual(config.warnings, [])
  assert.equal(config.dbPath, '/srv/workbench/workbench.sqlite')
  assert.equal(config.worktreesDir, '/srv/workbench/worktrees')
  assert.equal(config.runtime, 'dsh')
  assert.equal(config.autoDispatch, false)
  assert.deepEqual(config.stageModels, {
    engineer: { provider: 'acme', model: 'strong-model', reasoningEffort: 'high' },
  })
})

test('the plugin logs every config warning when it starts', () => {
  const dir = tempDir('dsh-workbench-config-')
  const warnings = []
  const ctx = {
    effect: () => {},
    inject: () => {},
    get: () => undefined,
    logger: { info: () => {}, warn: (message) => warnings.push(message) },
  }
  const { service, db } = apply(ctx, {
    dbPath: join(dir, 'workbench.sqlite'),
    rootPath: dir,
    dispatcherIntervalMs: 60_000,
    runtimeTools: ['read', 'Bad Name'],
    reviewModel: 'nope',
  })
  const dropped = 'workbench: config: runtimeTools: dropped "Bad Name" (a tool name is 2 to 41 lowercase letters, digits and underscores)'
  const review = 'workbench: config: reviewModel: "nope" is not provider/model[/effort]; the profile default is used'
  try {
    assert.ok(warnings.includes(dropped))
    assert.ok(warnings.includes(review))
    // The host's logger shows nothing in the Web profile, so the same line is
    // on the host process's error stream — one line, once.
    assert.ok(stderr.lines.includes(`${dropped}\n`))
    assert.ok(stderr.lines.includes(`${review}\n`))
  } finally {
    try { service.stopDispatcher() } catch { /* already stopped */ }
    db.close()
  }
  // The same for a deployment that configures no tool at all: the warning is
  // on the log when the plugin starts, before any stage has run.
  const bare = []
  const bareCtx = { ...ctx, logger: { info: () => {}, warn: (message) => bare.push(message) } }
  const second = apply(bareCtx, {
    dbPath: join(dir, 'bare.sqlite'),
    rootPath: dir,
    dispatcherIntervalMs: 60_000,
  })
  try {
    assert.ok(bare.includes(`workbench: config: ${NO_TOOLS}`))
    assert.ok(stderr.lines.includes(`workbench: config: ${NO_TOOLS}\n`))
  } finally {
    try { second.service.stopDispatcher() } catch { /* already stopped */ }
    second.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a warning line names the plugin once, whatever the caller already put in front', () => {
  assert.equal(warningLine('config: something'), 'workbench: config: something')
  assert.equal(warningLine('workbench: already named'), 'workbench: already named')
  assert.equal(warningLine(new Error('boom')), 'workbench: Error: boom')
})
