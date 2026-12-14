import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WorkbenchError } from './domain/errors.js'

/**
 * A model reference is `provider/model` or `provider/model/effort`. Models are
 * provider-owned ids, so they may contain slashes; only the first and last
 * segment are structural. Returns null for an unusable value rather than
 * silently falling back to the worker's model.
 */
const EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'max', 'default'])
const TOOL_NAME = /^[a-z][a-z0-9_]{1,40}$/

/**
 * The most any timer may wait, and the most any one request or attachment may
 * weigh. A timer set beyond the platform's own limit fires at once instead of
 * never, and a byte ceiling nobody set is a way to run the process out of
 * memory, so both are bounded here.
 */
const MAX_TIMER_MS = 24 * 60 * 60 * 1000
const MAX_BYTES = 64 * 1024 * 1024

const describe = (value) => (typeof value === 'string' ? JSON.stringify(value) : String(value))

/**
 * A path the plugin will read or write. It has to be absolute: "relative"
 * would mean a different directory for every process that starts the plugin.
 */
function pathOf(configured, key, fallback, derivedFrom = null) {
  const unset = configured === undefined || configured === null
  const value = unset ? fallback : configured
  if (typeof value !== 'string' || value.trim() === '' || !isAbsolute(value)) {
    const origin = unset && derivedFrom !== null ? ` (derived from ${derivedFrom})` : ''
    throw new WorkbenchError(
      'VALIDATION',
      `${key} must be an absolute path${origin}; got ${describe(value)}`,
      { field: key, value },
    )
  }
  return value
}

/**
 * A configured number within its range. An unusable one becomes the default
 * and an oversized one the ceiling; either way it is reported, never changed
 * in silence.
 */
function numberOf(configured, key, { fallback, min = 1, max }, warnings) {
  const usable = typeof configured === 'number' || (typeof configured === 'string' && configured.trim() !== '')
  const number = usable ? Number(configured) : NaN
  if (!Number.isFinite(number) || number < min) {
    if (configured !== undefined && configured !== null) {
      warnings.push(`${key}: ${describe(configured)} is not a number of at least ${min}; using ${fallback}`)
    }
    return fallback
  }
  if (number > max) {
    warnings.push(`${key}: ${number} is above the ceiling of ${max}; using ${max}`)
    return max
  }
  return number
}

function flagOf(configured, key, fallback, warnings) {
  if (configured === undefined || configured === null) return fallback
  if (typeof configured === 'boolean') return configured
  warnings.push(`${key}: ${describe(configured)} is not true or false; using ${fallback}`)
  return fallback
}

/** A configured tool list — an array or a comma-separated string — as names only, each once. */
function toolNames(value, key, warnings) {
  if (value === undefined || value === null) return []
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null
  if (list === null) {
    warnings.push(`${key}: expected a list of tool names, got ${describe(value)}; no tool is granted`)
    return []
  }
  const names = []
  for (const entry of list) {
    // An empty entry names nothing, so there is nothing to drop.
    if (entry === '') continue
    const name = typeof entry === 'string' ? entry.trim() : null
    if (name === '') continue
    if (name === null || !TOOL_NAME.test(name)) {
      warnings.push(`${key}: dropped ${describe(entry)} (a tool name is 2 to 41 lowercase letters, digits and underscores)`)
      continue
    }
    if (!names.includes(name)) names.push(name)
  }
  return names
}

/**
 * The host tools that change files and run commands. A tool the workbench
 * itself registers is never one of them — a stage acts through the host,
 * inside its worktree, and nowhere else.
 */
function hostToolNames(value, key, warnings) {
  return toolNames(value, key, warnings).filter((name) => {
    if (!name.startsWith('workbench_')) return true
    warnings.push(`${key}: dropped "${name}" (a stage acts through the host's tools, never the workbench's own)`)
    return false
  })
}

function modelMap(input, warnings) {
  if (input === undefined || input === null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) {
    warnings.push(`stageModels: expected an object of profile → model, got ${describe(input)}; the profile default is used`)
    return {}
  }
  const out = {}
  for (const [profile, ref] of Object.entries(input)) {
    const parsed = parseModelRef(ref)
    if (parsed === null) {
      warnings.push(`stageModels.${profile}: ${describe(ref)} is not provider/model[/effort]; the profile default is used`)
    } else {
      out[profile] = parsed
    }
  }
  return out
}

export function parseModelRef(value) {
  if (typeof value !== 'string') return null
  const parts = value.trim().split('/').filter((part) => part !== '')
  if (parts.length < 2) return null
  const [provider] = parts
  // Only a recognised effort word is structural. A model id may itself contain
  // slashes (`vendor/family/model`), so an unknown last segment stays part of
  // the model rather than becoming an invented effort.
  const effort = parts.length > 2 && EFFORTS.has(parts.at(-1)) ? parts.at(-1) : undefined
  const model = parts.slice(1, effort === undefined ? undefined : -1).join('/')
  if (provider === '' || model === '') return null
  return { provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) }
}

/**
 * Resolve plugin configuration against the real DSH home and this package.
 *
 * A path is where the store, the artifacts or a stage's work will be, so one
 * that is not absolute is refused — there is no safe default for it. Anything
 * else that cannot be used as written (a tool name that is not a name, a model
 * reference without a provider, a number out of range) is replaced by the
 * value that will be used, and every such replacement is listed in `warnings`
 * for the caller to log. Nothing is dropped in silence.
 */
export function resolveConfig(config = {}) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new WorkbenchError('VALIDATION', `the workbench config must be an object; got ${describe(config)}`, {
      value: config,
    })
  }
  const warnings = []
  const dshHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  const workbenchDir = pathOf(config.workbenchDir, 'workbenchDir', join(dshHome, 'workbench'), 'DSH_HOME')
  const dbPath = pathOf(config.dbPath, 'dbPath', join(workbenchDir, 'workbench.sqlite'), 'workbenchDir')
  const skillsDir = pathOf(config.skillsDir, 'skillsDir', fileURLToPath(new URL('../packs/core/skills/', import.meta.url)))
  const rootPath = pathOf(config.rootPath, 'rootPath', dshHome, 'DSH_HOME')
  // Where a stage works when its run has no worktree of its own. It is not the
  // store: a read-only stage used to start in the store home, which put the
  // database and every other task's deliverables inside its readable range.
  // An operator who set `rootPath` explicitly meant that directory as the
  // workspace, so it stays the default for them.
  const defaultWorkspaceRoot = config.rootPath === undefined ? join(dshHome, 'workspace') : rootPath
  const workspaceRootIsDefault = config.rootPath === undefined
    && (config.workspaceRoot === undefined
      || (typeof config.workspaceRoot === 'string' && config.workspaceRoot.trim() === ''))
  const workspaceRoot = typeof config.workspaceRoot === 'string' && config.workspaceRoot.trim() === ''
    ? (warnings.push(`workspaceRoot: blank; using ${defaultWorkspaceRoot}`), defaultWorkspaceRoot)
    : pathOf(config.workspaceRoot, 'workspaceRoot', defaultWorkspaceRoot, config.rootPath === undefined ? 'DSH_HOME' : 'rootPath')
  // The web surface disables the global tool packages and lets every session
  // mount an Agent preset instead. Stages mount the same preset as an ordinary
  // session, then narrow it to the read-only allowlist above. Empty means the
  // profile's default preset.
  const agentPreset = typeof config.agentPreset === 'string' ? config.agentPreset.trim() : ''
  if (config.agentPreset !== undefined && config.agentPreset !== null && typeof config.agentPreset !== 'string') {
    warnings.push(`agentPreset: expected a string, got ${describe(config.agentPreset)}; the profile default is used`)
  }
  // Read-only tools a stage may use. A stage runs unattended, so this is an
  // allowlist, never "everything the host has": a tool that needs approval
  // would park the turn.
  const runtimeTools = toolNames(config.runtimeTools, 'runtimeTools', warnings)
  // The host tools that change files and run commands. These are candidates
  // only: a stage gets them when its manifest says it may and the run has a
  // worktree of its own (see resolveStageTools).
  const writableTools = hostToolNames(config.writableTools, 'writableTools', warnings)
  const shellTools = hostToolNames(config.shellTools, 'shellTools', warnings)

  // The real runtime is the default. The simulator is a test double: what it
  // "delivers" is a fixed template, and a configuration that never named a
  // runtime must not hand that over as work. `runtime: local` chooses it.
  const runtime = config.runtime === 'local' ? 'local' : 'dsh'
  if (config.runtime !== undefined && config.runtime !== null && config.runtime !== 'dsh' && config.runtime !== 'local') {
    warnings.push(`runtime: ${describe(config.runtime)} is not an adapter (local or dsh); using dsh`)
  }
  // The credential the API asks for when the host has no connection service.
  // Left unset, the plugin makes one per run and prints it.
  const apiToken = typeof config.apiToken === 'string' && config.apiToken.trim() !== '' ? config.apiToken.trim() : null
  // A stage may run on a different model than the profile default. The
  // reviewer uses its own route so judging is not the same model grading
  // itself. Both are optional; without them the profile default is used.
  const stageModels = modelMap(config.stageModels, warnings)
  const reviewModel = parseModelRef(config.reviewModel)
  if (config.reviewModel !== undefined && config.reviewModel !== null && reviewModel === null) {
    warnings.push(`reviewModel: ${describe(config.reviewModel)} is not provider/model[/effort]; the profile default is used`)
  }

  return {
    dshHome,
    workbenchDir,
    dbPath,
    skillsDir,
    rootPath,
    workspaceRoot,
    // True when `workspaceRoot` is the workbench's own default directory and
    // not a place an operator named. Only that directory is created and
    // initialised for a run that changes files (see workspace-bootstrap.js).
    workspaceRootIsDefault,
    // Where a writable run's worktree lives: one directory per run, outside
    // the repository, so a run never sees its own checkout as a nested one.
    worktreesDir: pathOf(config.worktreesDir, 'worktreesDir', join(workbenchDir, 'worktrees'), 'workbenchDir'),
    // How long a setup or cleanup script may run before it is killed.
    scriptTimeoutMs: numberOf(config.scriptTimeoutMs, 'scriptTimeoutMs', { fallback: 600_000, max: MAX_TIMER_MS }, warnings),
    maxBodyBytes: numberOf(config.maxBodyBytes, 'maxBodyBytes', { fallback: 1_048_576, max: MAX_BYTES }, warnings),
    runtime,
    apiToken,
    // The local runtime is deterministic: one tick per step, no model call.
    runtimeStepMs: numberOf(config.runtimeStepMs, 'runtimeStepMs', { fallback: 900, min: 0, max: MAX_TIMER_MS }, warnings),
    // One real stage is one model turn; a long research answer needs room.
    runtimeTimeoutMs: numberOf(config.runtimeTimeoutMs, 'runtimeTimeoutMs', { fallback: 15 * 60 * 1000, max: MAX_TIMER_MS }, warnings),
    runtimeTools,
    writableTools,
    shellTools,
    // One attachment, at most. The HTTP route allows a little more so the
    // base64 envelope of a file this size still fits.
    maxAttachmentBytes: numberOf(config.maxAttachmentBytes, 'maxAttachmentBytes', {
      fallback: 10 * 1024 * 1024,
      max: MAX_BYTES,
    }, warnings),
    agentPreset,
    dispatcherIntervalMs: numberOf(config.dispatcherIntervalMs, 'dispatcherIntervalMs', { fallback: 1500, max: MAX_TIMER_MS }, warnings),
    recoveryStaleMs: numberOf(config.recoveryStaleMs, 'recoveryStaleMs', { fallback: 5000, min: 0, max: MAX_TIMER_MS }, warnings),
    // A brief is enough to start. Criteria are drafted from it instead of
    // being dictated by the person handing the work over.
    // Review every finished run without being asked. The recommendation never
    // settles a criterion on its own; a person still applies it.
    autoReviewOnFinish: flagOf(config.autoReviewOnFinish, 'autoReviewOnFinish', true, warnings),
    autoCriteria: flagOf(config.autoCriteria, 'autoCriteria', true, warnings),
    criteriaDraftTimeoutMs: numberOf(config.criteriaDraftTimeoutMs, 'criteriaDraftTimeoutMs', {
      fallback: 60_000,
      max: MAX_TIMER_MS,
    }, warnings),
    // Ready means "the team may start": a task that reaches ready is queued
    // without a second drag. Set false to make ready a holding state again.
    autoDispatch: flagOf(config.autoDispatch, 'autoDispatch', true, warnings),
    stageModels,
    reviewModel,
    // What could not be used as configured, one line each, for the caller to log.
    warnings,
  }
}
