import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { DEFAULT_MAX_TOOL_CALLS, resolvePolicy, policyVersion } from '../src/application/policy.js'

function capturingRuntime() {
  const inner = createLocalRuntime({ stepMs: 0 })
  const starts = []
  return {
    starts,
    runtime: {
      ...inner,
      startAssignment(input) {
        starts.push(input)
        return inner.startAssignment(input)
      },
    },
  }
}

test('a project policy is a person\'s decision and only keeps narrowing fields', () => {
  withWorkbench(({ service }) => {
    const project = service.createProject({ title: 'Locked down' })
    assert.throws(
      () => service.updateProjectPolicy({ id: project.id, policy: { network: 'web-read' } }, 'agent:one'),
      (error) => error.code === 'FORBIDDEN',
    )
    assert.equal(service.getProjectDetail(project.id).project.policy.network, undefined)

    const saved = service.updateProjectPolicy({
      id: project.id,
      policy: { network: 'web-read', tools: ['read', ' web_search ', ''] },
    }, 'human:local')
    assert.deepEqual(saved.policy, { network: 'web-read', tools: ['read', 'web_search'] })
    assert.deepEqual(service.getProjectDetail(project.id).project.policy, saved.policy)

    assert.throws(
      () => service.updateProjectPolicy({ id: project.id, policy: { network: 'bogus' } }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'network',
    )
    assert.throws(
      () => service.updateProjectPolicy({ id: project.id, policy: { scripts: { setup: 'echo hi' } } }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'scripts',
    )
    assert.throws(
      () => service.updateProjectPolicy({ id: 'prj_missing', policy: {} }, 'human:local'),
      (error) => error.code === 'NOT_FOUND',
    )

    // null removes a field, so the project falls back to the workspace policy.
    const cleared = service.updateProjectPolicy({ id: project.id, policy: { network: null } }, 'human:local')
    assert.equal('network' in cleared.policy, false)
    assert.deepEqual(cleared.policy.tools, ['read', 'web_search'])
    const clearedTools = service.updateProjectPolicy({ id: project.id, policy: { tools: null } }, 'human:local')
    assert.deepEqual(clearedTools.policy, {})
    assert.ok(service.listEvents(project.id).some((event) => event.type === 'project.policy_updated'))
  })
})

test('resolvePolicy narrows every field and never lets a project widen the workspace', () => {
  const workspace = {
    readRoots: ['/work/a', '/work/b'],
    writeRoots: ['/work'],
    tools: ['read', 'write', 'web_search'],
    network: 'web-full',
    defaultAutonomy: 'bounded_auto',
    maxAutonomy: 'bounded_auto',
  }
  const project = {
    readRoots: ['/work/a'],
    writeRoots: [],
    tools: ['read', 'web_search', 'admin'],
    network: 'web-read',
    defaultAutonomy: 'assisted',
    maxAutonomy: 'assisted',
  }
  assert.deepEqual(resolvePolicy(workspace, project), {
    readRoots: ['/work/a'],
    writeRoots: [],
    network: 'web-read',
    tools: ['read', 'web_search'],
    maxAutonomy: 'assisted',
    defaultAutonomy: 'assisted',
    maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
  })

  // Every field tries to widen, and every field stays at the workspace value.
  const widening = {
    readRoots: ['/'],
    writeRoots: ['/'],
    tools: ['read', 'admin'],
    network: 'web-full',
    defaultAutonomy: 'bounded_auto',
    maxAutonomy: 'bounded_auto',
  }
  const locked = { ...workspace, network: 'none', defaultAutonomy: 'manual', maxAutonomy: 'manual' }
  assert.deepEqual(resolvePolicy(locked, widening), {
    readRoots: ['/work/a', '/work/b'],
    writeRoots: ['/work'],
    network: 'none',
    tools: ['read'],
    maxAutonomy: 'manual',
    defaultAutonomy: 'manual',
    maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
  })

  // An unwritten write policy follows the workspace default; a project can
  // still deny writes by narrowing it to an empty list.
  assert.deepEqual(resolvePolicy({}, {}, { base: '/repo', defaultWritable: true }).writeRoots, ['/repo'])
  assert.deepEqual(
    resolvePolicy({}, { writeRoots: [] }, { base: '/repo', defaultWritable: true }).writeRoots,
    [],
  )
  // A project naming a directory inside a workspace root narrows to that
  // directory; naming an overlapping parent keeps the workspace root.
  assert.deepEqual(
    resolvePolicy({ readRoots: ['/work/a'], writeRoots: ['/repo'] }, { readRoots: ['/work/a/docs'], writeRoots: ['/repo/src'] }).readRoots,
    ['/work/a/docs'],
  )
  assert.deepEqual(
    resolvePolicy({ readRoots: ['/work/a'], writeRoots: ['/repo'] }, { readRoots: ['/work/a/docs'], writeRoots: ['/repo/src'] }).writeRoots,
    ['/repo/src'],
  )
  assert.deepEqual(
    resolvePolicy({ readRoots: ['/work/a'] }, { readRoots: ['/work'] }).readRoots,
    ['/work/a'],
  )
  // A project cannot raise the implicit starting autonomy above assisted.
  assert.equal(resolvePolicy({}, { defaultAutonomy: 'bounded_auto' }).defaultAutonomy, 'assisted')
  assert.equal(resolvePolicy({}, { defaultAutonomy: 'manual' }).defaultAutonomy, 'manual')
})

test('a tool-call ceiling is the workspace\'s to set and a project\'s only to lower, and the grant carries it', () => {
  const capturing = capturingRuntime()
  withWorkbench(({ service, drain }) => {
    const project = service.createProject({ title: 'Budgeted' })
    const grantOf = (itemId) => service.getWorkItem(itemId).grants[0]
    const start = (title) => {
      const item = readyItem(service, { projectId: project.id, title })
      service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
      drain()
      return item.id
    }

    // Nothing is written: the built-in default stands.
    const first = start('Default ceiling')
    assert.equal(grantOf(first).budget.maxToolCalls, DEFAULT_MAX_TOOL_CALLS)
    assert.equal(
      capturing.starts.find((entry) => entry.workItem.id === first).context.budget.maxToolCalls,
      DEFAULT_MAX_TOOL_CALLS,
    )

    // The workspace raises it, and the project lowers it.
    service.updateWorkspacePolicy({ policy: { budget: { maxToolCalls: 300 } } }, 'human:local')
    assert.equal(grantOf(start('Workspace raises the ceiling')).budget.maxToolCalls, 300)
    service.updateProjectPolicy({ id: project.id, policy: { budget: { maxToolCalls: 80 } } }, 'human:local')
    assert.equal(grantOf(start('Project lowers the ceiling')).budget.maxToolCalls, 80)

    // A project cannot raise what the workspace allows.
    service.updateProjectPolicy({ id: project.id, policy: { budget: { maxToolCalls: 500 } } }, 'human:local')
    assert.equal(grantOf(start('Project cannot raise the ceiling')).budget.maxToolCalls, 300)

    // Only a whole number in range is a ceiling.
    for (const bad of [0, 1001, 1.5, '20']) {
      assert.throws(
        () => service.updateProjectPolicy({ id: project.id, policy: { budget: { maxToolCalls: bad } } }, 'human:local'),
        (error) => error.code === 'VALIDATION' && error.details.field === 'budget.maxToolCalls',
      )
    }
    assert.throws(
      () => service.updateWorkspacePolicy({ policy: { budget: [30] } }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'budget',
    )

    // null: the project inherits the workspace again; the workspace clears its own.
    const cleared = service.updateProjectPolicy({ id: project.id, policy: { budget: null } }, 'human:local')
    assert.equal('budget' in cleared.policy, false)
    assert.equal(grantOf(start('Project inherits again')).budget.maxToolCalls, 300)
    service.updateWorkspacePolicy({ policy: { budget: null } }, 'human:local')
    assert.equal(grantOf(start('Workspace cleared')).budget.maxToolCalls, DEFAULT_MAX_TOOL_CALLS)
  }, { runtime: capturing.runtime })
})

test('policy versions are content hashes, stable for the same policy and different after a change', () => {
  const policy = resolvePolicy({ tools: ['read', 'write'], network: 'web-full' }, { tools: ['read'], network: 'web-read' })
  const same = resolvePolicy({ tools: ['read', 'write'], network: 'web-full' }, { tools: ['read'], network: 'web-read' })
  const changed = resolvePolicy({ tools: ['read', 'write'], network: 'web-full' }, { tools: ['read'], network: 'none' })
  assert.match(policyVersion(policy), /^p_[0-9a-f]{12}$/)
  assert.equal(policyVersion(policy), policyVersion(same))
  assert.notEqual(policyVersion(policy), policyVersion(changed))
})

test('a stage runs under the narrowed policy and its grant records the exact snapshot', () => {
  const capturing = capturingRuntime()
  withWorkbench(({ service, drain, dir }) => {
    const allowed = '/tmp/dsh-policy-allowed'
    const other = '/tmp/dsh-policy-other'
    service.updateWorkspacePolicy({
      policy: {
        readRoots: [allowed, other],
        writeRoots: [dir],
        tools: ['read', 'write', 'web_search'],
        network: 'web-full',
        defaultAutonomy: 'bounded_auto',
        maxAutonomy: 'bounded_auto',
      },
    }, 'human:local')
    const project = service.createProject({ title: 'Narrow project' })
    const narrowed = service.updateProjectPolicy({
      id: project.id,
      policy: {
        readRoots: [allowed],
        writeRoots: [],
        tools: ['read', 'web_search'],
        network: 'web-read',
        defaultAutonomy: 'assisted',
        maxAutonomy: 'assisted',
      },
    }, 'human:local')
    const item = readyItem(service, { projectId: project.id, title: 'Run under a project policy' })
    assert.equal(item.autonomy, 'assisted', 'the project lowers the starting autonomy')
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()

    const started = capturing.starts.find((entry) => entry.workItem.id === item.id)
    assert.ok(started, 'the stage started')
    assert.equal(started.context.network, 'web-read')
    assert.deepEqual(started.context.tools, ['read', 'web_search'])
    assert.ok(started.context.readRoots.includes(allowed))
    assert.ok(!started.context.readRoots.includes(other), 'a read root outside the project policy is dropped')
    assert.deepEqual(started.context.writeRoots, [], 'the project denies writable runs')
    assert.equal(started.context.maxAutonomy, 'assisted')

    const expected = resolvePolicy(
      service.workspaceInfo().policy,
      narrowed.policy,
      { base: dir, defaultWritable: false },
    )
    const grants = service.getWorkItem(item.id).grants
    assert.ok(grants.length > 0)
    for (const grant of grants) {
      assert.equal(grant.policyVersion, policyVersion(expected))
      assert.deepEqual(grant.policy, expected)
      assert.equal(grant.policy.network, 'web-read')
      assert.equal(grant.policy.defaultAutonomy, 'assisted')
    }
    assert.equal(
      service.getWorkItem(item.id).events.find((event) => event.type === 'grant.created').payload.policyVersion,
      policyVersion(expected),
    )

    // Changing the project policy changes the next run's version and snapshot.
    service.updateProjectPolicy({ id: project.id, policy: { network: 'none' } }, 'human:local')
    const next = readyItem(service, { projectId: project.id, title: 'Run after the policy changed' })
    service.transition({ id: next.id, to: 'queued', expectedRevision: next.revision }, 'human:local')
    drain()
    const nextGrants = service.getWorkItem(next.id).grants
    assert.ok(nextGrants.length > 0)
    assert.notEqual(nextGrants[0].policyVersion, grants[0].policyVersion)
    assert.equal(nextGrants[0].policy.network, 'none')
    const nextStart = capturing.starts.find((entry) => entry.workItem.id === next.id)
    assert.equal(nextStart.context.network, 'none')

    // Clearing the tool list returns the project to the workspace's tools.
    service.updateProjectPolicy({ id: project.id, policy: { tools: null } }, 'human:local')
    const third = readyItem(service, { projectId: project.id, title: 'Tools follow the workspace again' })
    service.transition({ id: third.id, to: 'queued', expectedRevision: third.revision }, 'human:local')
    drain()
    const thirdGrant = service.getWorkItem(third.id).grants[0]
    assert.deepEqual(thirdGrant.policy.tools, ['read', 'write', 'web_search'])
  }, { runtime: capturing.runtime })
})
