/**
 * Stage tool resolution.
 *
 * A stage may run only the tools that survive every gate: the deployment
 * lists, the workspace policy, the stage's own capabilities and isolation, the
 * network switch, and what the host really exposes. The answer is computed
 * once as a pure function so that the brief, `restrict` and the report all
 * describe the same session instead of three guesses about it.
 *
 * Read tools are never narrowed by capability — a stage that cannot edit still
 * reads. Write and command tools are different: they need both the capability
 * and a worktree, because without a worktree the only tree a stage could
 * touch is the user's own.
 *
 * Every removal is recorded with the first rule that removed the name, so an
 * operator can see why a tool is missing and not only that it is.
 */

export const NETWORK_TOOLS = Object.freeze(['web_search', 'web_fetch'])

/**
 * Network access has two levels. `web-read` lets a stage retrieve external
 * facts (search and fetch); `web-full` additionally allows tools that act on a
 * remote service (submit, post, click, log in). `none` denies both. A name
 * that says it is remote without matching either family — `http_request`,
 * `mcp__slack__post_message`, `send_email` — still passes only when the level
 * is `web-full`: an unknown network tool is not assumed to be read-only.
 *
 * All of this is by name. The host tells the resolver what its tools are
 * called, not what they do, so a tool that reaches the network under a name
 * none of these patterns knows is not seen by the switch; `runtimeTools` is
 * where a deployment says which tools a stage may read with.
 */
const WEB_READ_PATTERN = /(^|_)web_(search|fetch)$/
const WEB_ACTION_PATTERN = /(^|_)(web|browser)_([a-z0-9]+_)*(submit|post|click|type|fill|upload|write|action|interact|login|logout|navigate|browse|open|download|send|publish)(_|$)/

/** Normalize the policy value (boolean or level) to `none | web-read | web-full`. */
export function networkLevel(value) {
  if (value === false || value === 'none') return 'none'
  if (value === 'web-read') return 'web-read'
  if (value === true || value === 'web-full' || value === undefined || value === null) return 'web-full'
  throw new TypeError(`network must be true, false, web-read, web-full or none; got ${JSON.stringify(value)}`)
}

/**
 * Names the host ecosystem gives to tools that change files or run commands.
 * A deployment that misfiles one of these in its read allowlist would hand it
 * to every stage, including read-only stages with no worktree of their own,
 * so the resolver refuses the name instead of trusting the list it is in.
 */
export const KNOWN_WRITE_TOOLS = Object.freeze([
  'write', 'edit', 'multiedit', 'apply_patch', 'patch', 'str_replace_editor',
  'str_replace_based_edit_tool', 'create_file', 'delete_file', 'move_file', 'notebook_edit',
])
export const KNOWN_COMMAND_TOOLS = Object.freeze([
  'bash', 'shell', 'exec', 'execute', 'run_command', 'run_terminal_cmd', 'terminal', 'process', 'spawn',
])

/** The words a name is made of: `mcp__fs__write_file` is `mcp`, `fs`, `write`, `file`. */
function wordsOf(name) {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter((part) => part !== '')
}

// The lists above know the tools the host ecosystem ships. These know the
// names those tools are given when a package or an MCP server renames them:
// `write_file`, `fs_write`, `mcp__fs__write`, `run_shell`, `str_replace`.
const WRITE_WORDS = new Set([
  'write', 'edit', 'patch', 'delete', 'remove', 'rename', 'move', 'mkdir', 'create', 'copy', 'replace',
  'overwrite', 'truncate', 'chmod', 'chown', 'symlink',
])
const COMMAND_WORDS = new Set(['bash', 'shell', 'sh', 'exec', 'spawn', 'terminal', 'powershell', 'cmd'])
const COMMAND_VERBS = new Set(['run', 'execute'])
const COMMAND_CONTEXT = new Set(['command', 'cmd', 'shell', 'script', 'terminal', 'bash', 'sh', 'exec'])

/** Whether a name says it changes files. */
export function isWriteToolName(name) {
  if (typeof name !== 'string') return false
  if (KNOWN_WRITE_TOOLS.includes(name)) return true
  return wordsOf(name).some((part) => WRITE_WORDS.has(part))
}

/** Whether a name says it runs commands. */
export function isCommandToolName(name) {
  if (typeof name !== 'string') return false
  if (KNOWN_COMMAND_TOOLS.includes(name)) return true
  const words = wordsOf(name)
  if (words.some((part) => COMMAND_WORDS.has(part))) return true
  // `run_query` is not a command; `run_shell`, `run_command` and
  // `execute_script` are.
  return words.some((part) => COMMAND_VERBS.has(part)) && words.some((part) => COMMAND_CONTEXT.has(part))
}

// Names that say a tool talks to something remote without being a `web_` or
// `browser_` tool: an HTTP client, a mail or chat client, a webhook. Whether
// such a tool only reads is not knowable from its name, so it is not
// classified further and passes at `web-full` alone.
const REMOTE_WORDS = new Set([
  'http', 'https', 'curl', 'wget', 'request', 'download', 'upload', 'send', 'post', 'email', 'mail', 'slack',
  'webhook',
])

/** Whether a name says it reaches a remote service, by a word no web family covers. */
export function isRemoteToolName(name) {
  return typeof name === 'string' && wordsOf(name).some((part) => REMOTE_WORDS.has(part))
}

/**
 * A web tool by name, whatever package registered it: `web_search`,
 * `workbench_web_search`, `mcp_web_fetch` … The deployment names its own web
 * tools, so the network switch has to reach them by name rather than by a
 * fixed pair.
 */
export function isNetworkReadTool(name) {
  return typeof name === 'string' && (NETWORK_TOOLS.includes(name) || WEB_READ_PATTERN.test(name))
}

/** A network tool that changes remote state or interacts with a page. */
export function isNetworkActionTool(name) {
  return typeof name === 'string' && WEB_ACTION_PATTERN.test(name)
}

export function isNetworkTool(name) {
  return isNetworkReadTool(name) || isNetworkActionTool(name)
}

/**
 * A list of names, or null when the caller gave none. A wrong shape is a bug
 * in the caller, not a policy to guess at, so it is rejected rather than
 * quietly read as "nothing allowed" or "nothing restricted".
 */
function given(value, label) {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array of names`)
  return value
}

/** Only strings name tools; anything else in a list is a typo that grants nothing. */
function names(list) {
  return list === null ? [] : list.filter((entry) => typeof entry === 'string')
}

/**
 * Resolve the tools a stage may run.
 *
 * @param {object} input
 * @param {string[]} input.configured   deployment read-class allowlist (required)
 * @param {string[]} [input.writable]   deployment write-class names
 * @param {string[]} [input.shell]      deployment command-class names
 * @param {string[]} [input.capabilities] the stage's manifest capabilities
 * @param {{ kind: string } | null} [input.isolation]
 * @param {boolean|string} [input.network] false/true or none/web-read/web-full
 * @param {string[] | null} [input.policyTools] non-empty means "only these"
 * @param {string[] | null} [input.visible] names the host exposes; null = cannot enumerate
 * @returns {{ granted: string[], classes: { read: string[], edit: string[], shell: string[] },
 *   denied: Array<{ name: string, reason: string }> }}
 */
export function resolveStageTools(input) {
  const configuredList = given(input?.configured, 'configured')
  if (configuredList === null) {
    throw new TypeError('configured is required: the deployment read-class allowlist')
  }
  const configured = names(configuredList)
  const writable = names(given(input.writable, 'writable'))
  const shell = names(given(input.shell, 'shell'))
  const capabilities = names(given(input.capabilities, 'capabilities'))
  const policyList = given(input.policyTools, 'policyTools')
  const visibleList = given(input.visible, 'visible')
  const policy = policyList !== null && policyList.length > 0 ? new Set(policyList) : null
  const visible = visibleList === null ? null : new Set(visibleList)

  // Rule 1: the three deployment lists, in their own order, each name once.
  const candidates = []
  const seen = new Set()
  for (const name of [...configured, ...writable, ...shell]) {
    if (seen.has(name)) continue
    seen.add(name)
    candidates.push(name)
  }

  const level = networkLevel(input.network)
  const writeClass = new Set(writable)
  const commandClass = new Set(shell)
  const seenInConfigured = new Set(configured)
  const inWorktree = input.isolation?.kind === 'worktree'

  /**
   * A name in both lists is a write tool. The deployment putting `bash` in
   * `writable` says what it is for, and the command-class rule must not hand
   * it to a stage that may execute but not edit.
   */
  const classOf = (name) => {
    if (writeClass.has(name)) return 'edit'
    return commandClass.has(name) ? 'shell' : 'read'
  }

  /**
   * The first rule that removes a name, or null when it survives all of them.
   * The rules only ever remove, so the first one that does is the reason.
   */
  const denial = (name) => {
    // Rule 1b: the lists say what a name is for, and a name that contradicts
    // them is refused rather than graded by the list it was found in. A
    // workbench tool is read-class only when the read allowlist names it and
    // no write or command list does; a known write or command tool that only
    // the read allowlist carries is never read-class.
    if (name.startsWith('workbench_')
      && (!seenInConfigured.has(name) || writeClass.has(name) || commandClass.has(name))) {
      return 'class'
    }
    if (classOf(name) === 'read' && !name.startsWith('workbench_')
      && (isWriteToolName(name) || isCommandToolName(name))) {
      return 'class'
    }
    // Rule 2: a workspace policy that names tools is an allowlist.
    if (policy !== null && !policy.has(name)) return 'policy'
    // Rules 3 and 4: the capability says the stage may, the worktree says where.
    const toolClass = classOf(name)
    if (toolClass !== 'read') {
      if (!capabilities.includes(toolClass === 'edit' ? 'edit' : 'execute')) return 'capability'
      if (!inWorktree) return 'isolation'
    }
    // Rule 5: network access has two levels. `none` removes every network
    // tool; `web-read` keeps retrieval and removes tools that act remotely.
    if (isNetworkTool(name)) {
      if (level === 'none') return 'network'
      if (level === 'web-read' && !isNetworkReadTool(name)) return 'network-action'
    } else if (isRemoteToolName(name) && level !== 'web-full') {
      return level === 'none' ? 'network' : 'network-unknown'
    }
    // Rule 6: a host that can enumerate its tools decides what exists.
    if (visible !== null && !visible.has(name)) return 'host'
    return null
  }

  const granted = []
  const denied = []
  for (const name of candidates) {
    const reason = denial(name)
    if (reason === null) granted.push(name)
    else denied.push({ name, reason })
  }

  const classes = { read: [], edit: [], shell: [] }
  for (const name of granted) classes[classOf(name)].push(name)

  return { granted, classes, denied }
}
