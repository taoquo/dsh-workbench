import test from 'node:test'
import assert from 'node:assert/strict'
import {
  KNOWN_COMMAND_TOOLS, KNOWN_WRITE_TOOLS, NETWORK_TOOLS,
  isNetworkActionTool, isNetworkReadTool, isNetworkTool, networkLevel, resolveStageTools,
} from '../src/runtime/stage-tools.js'

const READ = ['read', 'grep', 'web_search', 'web_fetch']
const WRITE = ['write', 'edit']
const SHELL = ['bash']
const WORKTREE = { kind: 'worktree', path: '/tmp/wb-worktrees/run-1' }
const NO_ISOLATION = { kind: 'none', degraded: ['edit', 'execute'], reason: 'policy' }

/** A stage with every input spelled out, so a test only names what it changes. */
function stage(overrides = {}) {
  return {
    configured: READ,
    writable: WRITE,
    shell: SHELL,
    capabilities: ['read', 'analyze'],
    isolation: NO_ISOLATION,
    network: true,
    policyTools: null,
    visible: null,
    ...overrides,
  }
}

function reasonFor(result, name) {
  return result.denied.find((entry) => entry.name === name)?.reason
}

function denied(result) {
  return result.denied.map((entry) => `${entry.name}:${entry.reason}`)
}

test('the network tools are the two web tools and cannot be changed', () => {
  assert.deepEqual(NETWORK_TOOLS, ['web_search', 'web_fetch'])
  assert.throws(() => { NETWORK_TOOLS.push('bash') }, TypeError)
})

test('a read-only stage keeps exactly the deployment read list, with or without a worktree', () => {
  for (const isolation of [NO_ISOLATION, WORKTREE, null, undefined, {}]) {
    const result = resolveStageTools(stage({ isolation }))
    assert.deepEqual(result.granted, READ, `isolation ${JSON.stringify(isolation)}`)
    assert.deepEqual(result.classes, { read: READ, edit: [], shell: [] })
    assert.deepEqual(denied(result), ['write:capability', 'edit:capability', 'bash:capability'])
  }
  const noCapabilities = resolveStageTools(stage({ capabilities: undefined }))
  assert.deepEqual(noCapabilities.granted, READ)
  assert.deepEqual(denied(noCapabilities), ['write:capability', 'edit:capability', 'bash:capability'])
})

test('edit without execute unlocks the write class only', () => {
  const result = resolveStageTools(stage({ capabilities: ['read', 'edit'], isolation: WORKTREE }))
  assert.deepEqual(result.granted, [...READ, ...WRITE])
  assert.deepEqual(result.classes, { read: READ, edit: WRITE, shell: [] })
  assert.deepEqual(denied(result), ['bash:capability'])
})

test('execute without edit unlocks the command class only', () => {
  const result = resolveStageTools(stage({ capabilities: ['read', 'execute'], isolation: WORKTREE }))
  assert.deepEqual(result.granted, [...READ, ...SHELL])
  assert.deepEqual(result.classes, { read: READ, edit: [], shell: SHELL })
  assert.deepEqual(denied(result), ['write:capability', 'edit:capability'])
})

test('edit and execute together unlock both classes, but only inside a worktree', () => {
  const capabilities = ['read', 'edit', 'execute']
  const full = resolveStageTools(stage({ capabilities, isolation: WORKTREE }))
  assert.deepEqual(full.granted, [...READ, ...WRITE, ...SHELL])
  assert.deepEqual(full.classes, { read: READ, edit: WRITE, shell: SHELL })
  assert.deepEqual(full.denied, [])

  for (const isolation of [NO_ISOLATION, null, undefined, { degraded: ['edit', 'execute'] }]) {
    const result = resolveStageTools(stage({ capabilities, isolation }))
    assert.deepEqual(result.granted, READ, `isolation ${JSON.stringify(isolation)}`)
    assert.deepEqual(result.classes, { read: READ, edit: [], shell: [] })
    assert.deepEqual(denied(result), ['write:isolation', 'edit:isolation', 'bash:isolation'])
  }
})

test('capabilities the resolver does not know change nothing', () => {
  const unknown = ['read', 'analyze', 'write', 'publish', 'announce', 'unknown', 'EDIT']
  const result = resolveStageTools(stage({ capabilities: [...unknown, 'edit'], isolation: WORKTREE }))
  assert.deepEqual(result.classes, { read: READ, edit: WRITE, shell: [] })
  assert.deepEqual(denied(result), ['bash:capability'])

  const none = resolveStageTools(stage({ capabilities: unknown, isolation: WORKTREE }))
  assert.deepEqual(none.granted, READ)
  assert.deepEqual(none.classes, { read: READ, edit: [], shell: [] })
})

test('network: false removes every web tool, whatever registered it', () => {
  const offline = resolveStageTools(stage({ network: false }))
  assert.deepEqual(offline.granted, ['read', 'grep'])
  assert.deepEqual(offline.classes, { read: ['read', 'grep'], edit: [], shell: [] })
  assert.equal(reasonFor(offline, 'web_search'), 'network')
  assert.equal(reasonFor(offline, 'web_fetch'), 'network')
  assert.deepEqual(denied(offline), [
    'web_search:network', 'web_fetch:network',
    'write:capability', 'edit:capability', 'bash:capability',
  ])

  // The workbench registers its own web tools under its own prefix; the
  // network switch has to reach them too, and nothing else.
  const prefixed = resolveStageTools(stage({
    configured: ['read', 'workbench_web_search', 'workbench_web_fetch', 'web_searcher', 'fetch_web'],
    network: false,
  }))
  assert.deepEqual(prefixed.granted, ['read', 'web_searcher', 'fetch_web'])
  assert.deepEqual(prefixed.denied, [
    { name: 'workbench_web_search', reason: 'network' },
    { name: 'workbench_web_fetch', reason: 'network' },
    { name: 'write', reason: 'capability' },
    { name: 'edit', reason: 'capability' },
    { name: 'bash', reason: 'capability' },
  ])
  assert.deepEqual(isNetworkTool('workbench_web_search'), true)
  assert.deepEqual(isNetworkTool('mcp_web_fetch'), true)
  assert.deepEqual(isNetworkTool('web_searcher'), false)
  assert.deepEqual(isNetworkTool('fetch_web'), false)

  for (const network of [true, undefined, null]) {
    assert.deepEqual(resolveStageTools(stage({ network })).granted, READ)
  }
  const webWrite = resolveStageTools(stage({
    configured: ['read'],
    writable: ['web_search'],
    shell: [],
    capabilities: ['read', 'edit'],
    isolation: WORKTREE,
    network: false,
  }))
  assert.deepEqual(webWrite.granted, ['read'])
  assert.deepEqual(denied(webWrite), ['web_search:network'])
})

test('a policy list that names tools is an allowlist; an empty or missing one is not', () => {
  const expected = {
    granted: READ,
    classes: { read: READ, edit: [], shell: [] },
    denied: [
      { name: 'write', reason: 'policy' }, { name: 'edit', reason: 'policy' }, { name: 'bash', reason: 'policy' },
    ],
  }
  for (const policyTools of [['read', 'grep', 'web_search', 'web_fetch'], ['read', 'grep', 'web_search', 'web_fetch', 'nope']]) {
    assert.deepEqual(resolveStageTools(stage({ policyTools })), expected)
  }
  for (const policyTools of [null, undefined, []]) {
    const result = resolveStageTools(stage({ policyTools }))
    assert.deepEqual(result.granted, READ)
    assert.deepEqual(denied(result), ['write:capability', 'edit:capability', 'bash:capability'])
  }
})

test('a name the policy lists but no deployment list carries is never granted', () => {
  const result = resolveStageTools(stage({
    policyTools: ['read', 'workbench_web_search', 'workbench_file_info'],
    visible: ['read', 'grep', 'workbench_web_search', 'workbench_file_info'],
  }))
  assert.deepEqual(result.granted, ['read'])
  assert.deepEqual(result.classes, { read: ['read'], edit: [], shell: [] })
  assert.deepEqual(denied(result), [
    'grep:policy', 'web_search:policy', 'web_fetch:policy',
    'write:policy', 'edit:policy', 'bash:policy',
  ])
})

test('a host that can enumerate its tools decides what exists; one that cannot is not filtered', () => {
  for (const visible of [null, undefined]) {
    const result = resolveStageTools(stage({ visible }))
    assert.deepEqual(result.granted, READ)
    assert.deepEqual(denied(result), ['write:capability', 'edit:capability', 'bash:capability'])
  }

  const subset = resolveStageTools(stage({
    capabilities: ['read', 'execute'],
    isolation: WORKTREE,
    visible: ['read', 'grep', 'bash', 'nope'],
  }))
  assert.deepEqual(subset.granted, ['read', 'grep', 'bash'])
  assert.deepEqual(subset.classes, { read: ['read', 'grep'], edit: [], shell: ['bash'] })
  assert.deepEqual(denied(subset), [
    'web_search:host', 'web_fetch:host', 'write:capability', 'edit:capability',
  ])

  const nothing = resolveStageTools(stage({ visible: [] }))
  assert.deepEqual(nothing.granted, [])
  assert.deepEqual(nothing.classes, { read: [], edit: [], shell: [] })
  assert.deepEqual(denied(nothing), [
    'read:host', 'grep:host', 'web_search:host', 'web_fetch:host',
    'write:capability', 'edit:capability', 'bash:capability',
  ])
})

test('a name in both lists is write-class: edit decides it and execute does not rescue it', () => {
  const input = { configured: ['read'], writable: ['edit', 'bash'], shell: ['bash'] }

  const editing = resolveStageTools(stage({ ...input, capabilities: ['read', 'edit'], isolation: WORKTREE }))
  assert.deepEqual(editing.granted, ['read', 'edit', 'bash'])
  assert.deepEqual(editing.classes, { read: ['read'], edit: ['edit', 'bash'], shell: [] })
  assert.deepEqual(editing.denied, [])

  const executing = resolveStageTools(stage({ ...input, capabilities: ['read', 'execute'], isolation: WORKTREE }))
  assert.deepEqual(executing.granted, ['read'])
  assert.deepEqual(denied(executing), ['edit:capability', 'bash:capability'])

  const both = resolveStageTools(stage({ ...input, capabilities: ['read', 'edit', 'execute'], isolation: NO_ISOLATION }))
  assert.deepEqual(both.granted, ['read'])
  assert.deepEqual(denied(both), ['edit:isolation', 'bash:isolation'])
})

test('duplicates collapse to one candidate, in first-seen order', () => {
  const input = {
    configured: ['read', 'read', 'grep', 'write'],
    writable: ['write', 'edit'],
    shell: ['edit', 'bash', 'bash'],
  }
  const full = resolveStageTools(stage({ ...input, capabilities: ['edit', 'execute'], isolation: WORKTREE }))
  assert.deepEqual(full.granted, ['read', 'grep', 'write', 'edit', 'bash'])
  assert.deepEqual(full.classes, { read: ['read', 'grep'], edit: ['write', 'edit'], shell: ['bash'] })
  assert.deepEqual(full.denied, [])

  const deniedOnce = resolveStageTools(stage(input))
  assert.deepEqual(deniedOnce.granted, ['read', 'grep'])
  assert.deepEqual(denied(deniedOnce), ['write:capability', 'edit:capability', 'bash:capability'])
})

test('a name the read list and the write list both carry follows the write class', () => {
  const input = { configured: ['read'], writable: ['read'], shell: [] }
  const editing = resolveStageTools(stage({ ...input, capabilities: ['read', 'edit'], isolation: WORKTREE }))
  assert.deepEqual(editing.granted, ['read'])
  assert.deepEqual(editing.classes, { read: [], edit: ['read'], shell: [] })

  const reading = resolveStageTools(stage({ ...input, capabilities: ['read'], isolation: WORKTREE }))
  assert.deepEqual(reading.granted, [])
  assert.deepEqual(denied(reading), ['read:capability'])
})

test('an empty read allowlist still resolves the write and command classes', () => {
  const writableStage = resolveStageTools(stage({
    configured: [],
    capabilities: ['edit', 'execute'],
    isolation: WORKTREE,
  }))
  assert.deepEqual(writableStage.granted, [...WRITE, ...SHELL])
  assert.deepEqual(writableStage.classes, { read: [], edit: WRITE, shell: SHELL })
  assert.deepEqual(writableStage.denied, [])

  const readOnly = resolveStageTools(stage({ configured: [] }))
  assert.deepEqual(readOnly, {
    granted: [],
    classes: { read: [], edit: [], shell: [] },
    denied: [
      { name: 'write', reason: 'capability' },
      { name: 'edit', reason: 'capability' },
      { name: 'bash', reason: 'capability' },
    ],
  })

  const nothing = resolveStageTools(stage({ configured: [], writable: [], shell: [] }))
  assert.deepEqual(nothing, { granted: [], classes: { read: [], edit: [], shell: [] }, denied: [] })
})

test('denied reports the first rule that removed a name, and reports it once', () => {
  const web = { configured: ['web_search'], writable: [], shell: [] }
  const write = { configured: [], writable: ['write'], shell: [] }
  const capable = { capabilities: ['edit'], isolation: NO_ISOLATION }

  // Outside the policy: the policy is the reason, whatever else would have removed it too.
  assert.equal(reasonFor(resolveStageTools(stage({
    ...write, ...capable, policyTools: ['read'], network: false, visible: [],
  })), 'write'), 'policy')
  assert.equal(reasonFor(resolveStageTools(stage({
    ...web, policyTools: ['read'], network: false, visible: [],
  })), 'web_search'), 'policy')

  // Inside the policy: capability before isolation before network before host.
  assert.equal(reasonFor(resolveStageTools(stage({
    ...write, capabilities: [], isolation: NO_ISOLATION, network: false, visible: [],
  })), 'write'), 'capability')
  assert.equal(reasonFor(resolveStageTools(stage({
    ...write, ...capable, network: false, visible: [],
  })), 'write'), 'isolation')
  assert.equal(reasonFor(resolveStageTools(stage({ ...web, network: false, visible: [] })), 'web_search'), 'network')
  assert.equal(reasonFor(resolveStageTools(stage({ ...web, visible: [] })), 'web_search'), 'host')

  const many = resolveStageTools(stage({ network: false, visible: [], policyTools: [] }))
  assert.equal(many.denied.length, new Set(many.denied.map((entry) => entry.name)).size)
})

test('the result is a fresh answer every time and leaves the inputs alone', () => {
  const input = Object.freeze({
    configured: Object.freeze([...READ]),
    writable: Object.freeze([...WRITE]),
    shell: Object.freeze([...SHELL]),
    capabilities: Object.freeze(['read', 'edit', 'execute']),
    isolation: Object.freeze({ kind: 'worktree' }),
    network: true,
    policyTools: Object.freeze([...READ, ...WRITE, ...SHELL]),
    visible: Object.freeze(['read', 'grep', 'web_search', 'write', 'edit', 'bash']),
  })
  const first = resolveStageTools(input)
  const second = resolveStageTools(input)
  assert.deepEqual(first, second)
  assert.notEqual(first.granted, second.granted)
  assert.notEqual(first.classes.read, second.classes.read)

  first.granted.push('tampered')
  first.classes.read.length = 0
  first.denied.length = 0
  assert.deepEqual(resolveStageTools(input), second)
  assert.deepEqual(second.granted, ['read', 'grep', 'web_search', 'write', 'edit', 'bash'])
  assert.deepEqual(second.denied, [{ name: 'web_fetch', reason: 'host' }])
})

test('a list of the wrong shape is a caller bug, not a policy', () => {
  assert.throws(() => resolveStageTools({}), TypeError)
  assert.throws(() => resolveStageTools(undefined), TypeError)
  assert.throws(() => resolveStageTools({ configured: 'read' }), TypeError)
  assert.throws(() => resolveStageTools(stage({ writable: 'write' })), TypeError)
  assert.throws(() => resolveStageTools(stage({ shell: { bash: true } })), TypeError)
  assert.throws(() => resolveStageTools(stage({ capabilities: 'edit' })), TypeError)
  assert.throws(() => resolveStageTools(stage({ policyTools: 'read' })), TypeError)
  assert.throws(() => resolveStageTools(stage({ visible: 'read' })), TypeError)
})

/**
 * The brief's rules read as a sequence of filters. Writing them that way here,
 * independently of the resolver, is what makes the order testable: a name that
 * several filters would remove must be reported under the first of them.
 */
function applyRulesInOrder(input) {
  const writable = input.writable ?? []
  const shell = input.shell ?? []
  const capabilities = input.capabilities ?? []
  const policy = input.policyTools ?? []
  const worktree = input.isolation?.kind === 'worktree'
  const reasons = new Map()
  const candidates = [...new Set([...input.configured, ...writable, ...shell])]
  let kept = [...candidates]

  const filter = (reasonFor) => {
    const next = []
    for (const name of kept) {
      const reason = reasonFor(name)
      if (reason === null) next.push(name)
      else if (!reasons.has(name)) reasons.set(name, reason)
    }
    kept = next
  }

  filter((name) => (policy.length > 0 && !policy.includes(name) ? 'policy' : null))
  filter((name) => {
    if (!writable.includes(name)) return null
    if (!capabilities.includes('edit')) return 'capability'
    return worktree ? null : 'isolation'
  })
  filter((name) => {
    if (!shell.includes(name) || writable.includes(name)) return null
    if (!capabilities.includes('execute')) return 'capability'
    return worktree ? null : 'isolation'
  })
  filter((name) => (input.network === false && /(^|_)web_(search|fetch)$/.test(name) ? 'network' : null))
  filter((name) => (input.visible != null && !input.visible.includes(name) ? 'host' : null))

  // `denied` lists the removed candidates in candidate order, each with the
  // reason the first filter that removed it gave.
  const denied = candidates
    .filter((name) => reasons.has(name))
    .map((name) => ({ name, reason: reasons.get(name) }))
  return { granted: kept, denied }
}

test('no input combination grants a name the deployment does not list, or a write without a worktree', () => {
  const configured = ['read', 'grep', 'web_search', 'web_fetch', 'workbench_web_search', 'workbench_web_fetch', 'read']
  const writable = ['write', 'edit', 'both']
  const shell = ['bash', 'both']
  const deployment = new Set([...configured, ...writable, ...shell])
  const protectedNames = new Set([...writable, ...shell])

  const capabilitySets = [
    undefined, [], ['read'], ['analyze', 'write', 'publish', 'announce'],
    ['edit'], ['execute'], ['edit', 'execute'], ['read', 'analyze', 'edit', 'execute', 'unknown'],
  ]
  const isolations = [undefined, null, NO_ISOLATION, WORKTREE, { kind: 'worktree', degraded: [] }]
  const networks = [undefined, true, false]
  const policySets = [
    undefined, null, [],
    ['read', 'grep', 'web_search', 'web_fetch', 'write', 'edit', 'both', 'bash'],
    ['read', 'workbench_web_search', 'nope'],
    ['nope'],
  ]
  const visibleSets = [
    null, undefined, [],
    ['read', 'grep', 'web_search', 'web_fetch', 'write', 'edit', 'both', 'bash'],
    ['read', 'workbench_web_search', 'nope'],
  ]

  let combinations = 0
  for (const capabilities of capabilitySets) {
    for (const isolation of isolations) {
      for (const network of networks) {
        for (const policyTools of policySets) {
          for (const visible of visibleSets) {
            const input = { configured, writable, shell, capabilities, isolation, network, policyTools, visible }
            const label = JSON.stringify({ capabilities, isolation, network, policyTools, visible })
            const result = resolveStageTools(input)
            const expected = applyRulesInOrder(input)
            combinations += 1

            assert.deepEqual(result.granted, expected.granted, label)
            assert.deepEqual(result.denied, expected.denied, label)
            assert.deepEqual(Object.keys(result).sort(), ['classes', 'denied', 'granted'], label)
            assert.deepEqual(Object.keys(result.classes).sort(), ['edit', 'read', 'shell'], label)

            for (const name of result.granted) {
              assert.ok(deployment.has(name), `${name} is in no deployment list (${label})`)
              // A read tool the workbench registers (its web search, its file
              // info) is a read tool like any other. A write or command tool
              // the workbench registers is never granted: a stage acts
              // through the host, inside its worktree, and nowhere else.
              if (protectedNames.has(name)) {
                assert.ok(!name.startsWith('workbench_'), `${name} is a workbench tool in a write or command class (${label})`)
              }
            }
            assert.equal(new Set(result.granted).size, result.granted.length, label)

            const partitioned = [...result.classes.read, ...result.classes.edit, ...result.classes.shell]
            assert.deepEqual(partitioned.sort(), [...result.granted].sort(), label)
            for (const name of result.classes.edit) assert.ok(writable.includes(name), label)
            for (const name of result.classes.shell) {
              assert.ok(shell.includes(name) && !writable.includes(name), label)
            }
            for (const name of result.classes.read) assert.ok(!protectedNames.has(name), label)

            if (isolation?.kind !== 'worktree') {
              assert.deepEqual(result.granted.filter((name) => protectedNames.has(name)), [], label)
            }
            if (!capabilities?.includes('edit')) assert.deepEqual(result.classes.edit, [], label)
            if (!capabilities?.includes('execute')) assert.deepEqual(result.classes.shell, [], label)
            if (Array.isArray(policyTools) && policyTools.length > 0) {
              for (const name of result.granted) assert.ok(policyTools.includes(name), label)
            }
            if (network === false) {
              for (const name of NETWORK_TOOLS) assert.ok(!result.granted.includes(name), label)
            }
            if (visible !== null && visible !== undefined) {
              for (const name of result.granted) assert.ok(visible.includes(name), label)
            }

            const removed = result.denied.map((entry) => entry.name)
            assert.equal(new Set(removed).size, removed.length, label)
            assert.deepEqual([...result.granted, ...removed].sort(), [...new Set([...configured, ...writable, ...shell])].sort(), label)
            for (const entry of result.denied) {
              assert.deepEqual(Object.keys(entry).sort(), ['name', 'reason'], label)
              assert.ok(['policy', 'capability', 'isolation', 'network', 'host'].includes(entry.reason), label)
            }
          }
        }
      }
    }
  }
  assert.equal(combinations, capabilitySets.length * isolations.length * networks.length * policySets.length * visibleSets.length)
})

test('a write or command tool misfiled in the read list is refused as a class error', () => {
  // The read allowlist is the only list that grants without a capability and a
  // worktree, so a name that is known to change files or run commands must
  // never be graded by it — even to a stage that may do both.
  for (const name of [...KNOWN_WRITE_TOOLS, ...KNOWN_COMMAND_TOOLS]) {
    const result = resolveStageTools(stage({
      configured: ['read', name],
      writable: [],
      shell: [],
      capabilities: ['read', 'analyze', 'edit', 'execute'],
      isolation: WORKTREE,
    }))
    assert.deepEqual(result.granted, ['read'], `${name} must not be granted from the read list`)
    assert.equal(reasonFor(result, name), 'class', `${name} is refused for its class`)
    assert.deepEqual(result.classes, { read: ['read'], edit: [], shell: [] })
  }
  // Listed in both: the write or command class wins, and the capability and
  // isolation rules then decide, as they do for any other candidate.
  const both = resolveStageTools(stage({ configured: [...READ, 'bash'], isolation: WORKTREE, capabilities: ['read', 'execute'] }))
  assert.deepEqual(both.granted, ['read', 'grep', 'web_search', 'web_fetch', 'bash'])
  assert.deepEqual(both.classes.shell, ['bash'])
  const readOnly = resolveStageTools(stage({ configured: [...READ, 'bash'] }))
  assert.equal(reasonFor(readOnly, 'bash'), 'capability')
})

test('a workbench tool is read-class only when the read allowlist names it', () => {
  const granted = resolveStageTools(stage({ configured: ['read', 'workbench_web_search'] }))
  assert.deepEqual(granted.granted, ['read', 'workbench_web_search'])
  assert.deepEqual(granted.classes.read, ['read', 'workbench_web_search'])

  // In a write or command list: the stage acts through the host, inside its
  // worktree, so a workbench tool is never one of those, whatever the list says.
  for (const [key, list] of [['writable', ['write', 'workbench_update_status']], ['shell', ['bash', 'workbench_start_run']]]) {
    const result = resolveStageTools(stage({
      [key]: list,
      capabilities: ['read', 'analyze', 'edit', 'execute'],
      isolation: WORKTREE,
    }))
    const name = list[1]
    assert.equal(result.granted.includes(name), false, `${name} must not be granted from ${key}`)
    assert.equal(reasonFor(result, name), 'class')
  }
  // Named by the read list and by a write list at once is still not a write tool.
  const both = resolveStageTools(stage({
    configured: ['read', 'workbench_web_fetch'],
    writable: ['write', 'workbench_web_fetch'],
    capabilities: ['read', 'analyze', 'edit'],
    isolation: WORKTREE,
  }))
  assert.equal(reasonFor(both, 'workbench_web_fetch'), 'class')
})

test('network levels: web-read keeps retrieval and refuses tools that act remotely', () => {
  assert.equal(networkLevel(false), 'none')
  assert.equal(networkLevel('none'), 'none')
  assert.equal(networkLevel('web-read'), 'web-read')
  assert.equal(networkLevel(true), 'web-full')
  assert.equal(networkLevel('web-full'), 'web-full')
  assert.equal(networkLevel(undefined), 'web-full')
  assert.equal(networkLevel(null), 'web-full')
  assert.throws(() => networkLevel('web'), TypeError)

  assert.equal(isNetworkReadTool('web_search'), true)
  assert.equal(isNetworkReadTool('mcp_web_fetch'), true)
  assert.equal(isNetworkReadTool('browser_click'), false)
  assert.equal(isNetworkActionTool('browser_click'), true)
  assert.equal(isNetworkActionTool('web_submit'), true)
  assert.equal(isNetworkActionTool('mcp_web_post'), true)
  assert.equal(isNetworkActionTool('web_search'), false)

  const configured = [
    'read', 'web_search', 'web_fetch', 'mcp_web_fetch',
    'browser_click', 'web_submit', 'mcp_web_post',
  ]
  const base = {
    configured, writable: [], shell: [], capabilities: ['read'], isolation: WORKTREE,
  }
  const read = resolveStageTools(stage({ ...base, network: 'web-read' }))
  assert.deepEqual(read.granted, ['read', 'web_search', 'web_fetch', 'mcp_web_fetch'])
  assert.deepEqual(denied(read), [
    'browser_click:network-action', 'web_submit:network-action', 'mcp_web_post:network-action',
  ])

  const none = resolveStageTools(stage({ ...base, network: 'none' }))
  assert.deepEqual(none.granted, ['read'])
  assert.deepEqual(denied(none), [
    'web_search:network', 'web_fetch:network', 'mcp_web_fetch:network',
    'browser_click:network', 'web_submit:network', 'mcp_web_post:network',
  ])

  const full = resolveStageTools(stage({ ...base, network: 'web-full' }))
  assert.deepEqual(full.granted, configured)
  assert.deepEqual(full.denied, [])

  // A policy allowlist still narrows both tiers.
  const narrowed = resolveStageTools(stage({
    ...base, network: 'web-full', policyTools: ['read', 'web_search', 'browser_click'],
  }))
  assert.deepEqual(narrowed.granted, ['read', 'web_search', 'browser_click'])
})

test('a write or command tool under another name is refused as a class error too', () => {
  // The fixed lists know the tools the host ecosystem ships; these are the
  // names those tools are given when a package or an MCP server renames them.
  const renamed = [
    'write_file', 'fs_write', 'mcp__fs__write', 'edit_file', 'delete_file', 'move_file', 'str_replace',
    'run_shell', 'run_command', 'run_terminal_cmd', 'execute_script', 'mcp__shell__bash',
  ]
  for (const name of renamed) {
    const result = resolveStageTools(stage({
      configured: ['read', name],
      writable: [],
      shell: [],
      capabilities: ['read', 'analyze', 'edit', 'execute'],
      isolation: WORKTREE,
    }))
    assert.deepEqual(result.granted, ['read'], `${name} must not be granted from the read list`)
    assert.equal(reasonFor(result, name), 'class', `${name} is refused for its class`)
  }
  // A name that only looks like one is still a read tool.
  for (const name of ['read', 'read_many_files', 'list_directory', 'run_query', 'search_files', 'find_by_name']) {
    const result = resolveStageTools(stage({ configured: [name], writable: [], shell: [] }))
    assert.deepEqual(result.granted, [name], `${name} is a read tool`)
  }
  // The workbench's own tools are graded by the workbench's rule, not by a
  // verb in their name.
  const own = resolveStageTools(stage({
    configured: ['workbench_create_task', 'workbench_list_tasks'], writable: [], shell: [],
  }))
  assert.deepEqual(own.granted, ['workbench_create_task', 'workbench_list_tasks'])
})

test('a tool that is remote by name passes at web-full alone', () => {
  const remote = ['http_request', 'mcp__slack__post_message', 'send_email', 'download_file', 'browser_click_button']
  const base = {
    configured: ['read', ...remote], writable: [], shell: [], capabilities: ['read'], isolation: WORKTREE,
  }
  assert.deepEqual(resolveStageTools(stage({ ...base, network: 'web-full' })).granted, ['read', ...remote])

  // Whether such a tool only reads is not knowable from its name, so at
  // `web-read` it is refused — unless it is a web tool that acts.
  const read = resolveStageTools(stage({ ...base, network: 'web-read' }))
  assert.deepEqual(read.granted, ['read'])
  assert.deepEqual(denied(read), [
    'http_request:network-unknown', 'mcp__slack__post_message:network-unknown', 'send_email:network-unknown',
    'download_file:network-unknown', 'browser_click_button:network-action',
  ])

  const none = resolveStageTools(stage({ ...base, network: 'none' }))
  assert.deepEqual(none.granted, ['read'])
  assert.deepEqual(denied(none), remote.map((name) => `${name}:network`))
})
