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

/**
 * A web tool by name, whatever package registered it: `web_search`,
 * `workbench_web_search`, `mcp_web_fetch` … The deployment names its own web
 * tools, so the network switch has to reach them by name rather than by a
 * fixed pair.
 */
export function isNetworkTool(name) {
  return NETWORK_TOOLS.includes(name) || /(^|_)web_(search|fetch)$/.test(name)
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
 * @param {boolean} [input.network]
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
    if (classOf(name) === 'read' && (KNOWN_WRITE_TOOLS.includes(name) || KNOWN_COMMAND_TOOLS.includes(name))) {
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
    // Rule 5: no network means no web tools, whatever else allowed them.
    if (input.network === false && isNetworkTool(name)) return 'network'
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
