import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withWorkbench, readyItem } from './fixtures.js'
import { tempDir } from './helpers.js'

const revisionOf = (service, id) => service.getWorkItem(id).workItem.revision
const verifyAll = (service, id) => {
  let detail = service.getWorkItem(id)
  for (const criterion of detail.workItem.acceptanceCriteria) {
    detail = service.getWorkItem(id)
    service.verifyCriterion({
      id,
      criterionId: criterion.id,
      status: 'passed',
      note: 'checked',
      expectedRevision: detail.workItem.revision,
    }, 'human:local')
  }
}

test('a run has one reviewable delivery; the rest is evidence', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'One delivery' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const artifacts = service.getWorkItem(item.id).artifacts
    const primaries = artifacts.filter((artifact) => artifact.role === 'primary')
    assert.equal(primaries.length, 1, 'exactly one delivery carries the decision')
    assert.ok(artifacts.filter((artifact) => artifact.role === 'receipt').length >= 1)
    assert.ok(artifacts.every((artifact) => artifact.role !== undefined))

    const evidence = artifacts.find((artifact) => artifact.role !== 'primary')
    assert.throws(
      () => service.acceptDeliverable({ id: evidence.id }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'not_primary_deliverable',
    )
    assert.throws(
      () => service.requestChanges({
        id: item.id,
        expectedRevision: revisionOf(service, item.id),
        artifactId: evidence.id,
        note: 'look closer',
      }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'not_primary_deliverable',
    )
  })
})

test('an accepted gate holds a queued dependent until the prerequisite is accepted', () => {
  withWorkbench(({ service, drain }) => {
    const a = readyItem(service, { title: 'Prerequisite' })
    const b = readyItem(service, { title: 'Dependent' })
    service.addDependency({
      workItemId: b.id,
      dependsOnId: a.id,
      expectedRevision: b.revision,
      gate: 'accepted',
    })
    service.transition({
      id: b.id, to: 'queued', expectedRevision: revisionOf(service, b.id),
    }, 'human:local')

    // Queued is not executable while the edge is open.
    assert.equal(service.dispatch({ limit: 10 }).claimed, 0)
    const held = service.getWorkItem(b.id)
    assert.equal(held.workItem.status, 'queued')
    assert.ok(held.events.some((event) => event.type === 'work_item.dispatch_held'))
    assert.throws(
      () => service.startRun({ workItemId: b.id }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'dependencies_unmet',
    )

    service.transition({
      id: a.id, to: 'queued', expectedRevision: revisionOf(service, a.id),
    }, 'human:local')
    drain()
    verifyAll(service, a.id)
    assert.equal(service.getWorkItem(b.id).workItem.status, 'queued', 'a completed run is not an accepted delivery')

    const primary = service.getWorkItem(a.id).artifacts.find((artifact) => artifact.role === 'primary')
    const accepted = service.acceptDeliverable({ id: primary.id, note: 'good' }, 'human:local')
    assert.equal(accepted.completed, true)
    assert.equal(service.getWorkItem(a.id).workItem.status, 'completed')

    drain()
    assert.ok(['in_progress', 'awaiting_review'].includes(service.getWorkItem(b.id).workItem.status),
      'the dependent was released and ran')
    assert.ok(service.getWorkItem(b.id).events.some((event) => event.type === 'run.started'))
  })
})

test('verifying the last criterion after accepting the delivery completes the task', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Close on the last verdict' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    const primary = detail.artifacts.find((artifact) => artifact.role === 'primary')
    // The delivery decision can land first; it does not complete a rubric that
    // still has unjudged criteria.
    const accepted = service.acceptDeliverable({ id: primary.id, complete: false }, 'human:local')
    assert.equal(accepted.completed, false)
    assert.equal(service.getWorkItem(item.id).workItem.status, 'awaiting_review')

    // The last verdict closes the task, whichever half the reviewer does last.
    const criterion = detail.workItem.acceptanceCriteria[0]
    service.verifyCriterion({
      id: item.id,
      criterionId: criterion.id,
      status: 'passed',
      expectedRevision: service.getWorkItem(item.id).workItem.revision,
    }, 'human:local')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'completed')
  })
})

test('a passing rubric does not complete a task whose delivery is unread', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Read before closing' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()

    verifyAll(service, item.id)
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review', 'the rubric alone is not a delivery decision')
    const primary = detail.artifacts.find((artifact) => artifact.role === 'primary')
    assert.equal(primary.reviewStatus, 'pending')

    const accepted = service.acceptDeliverable({ id: primary.id }, 'human:local')
    assert.equal(accepted.completed, true)
    assert.equal(service.getWorkItem(item.id).workItem.status, 'completed')
  })
})

test('an artifact gate releases the dependent as soon as the prerequisite delivers', () => {
  withWorkbench(({ service, drain }) => {
    const a = readyItem(service, { title: 'Produces output' })
    const b = readyItem(service, { title: 'Consumes output' })
    service.addDependency({
      workItemId: b.id,
      dependsOnId: a.id,
      expectedRevision: b.revision,
      gate: 'artifact',
      inputs: ['primary'],
    })
    service.transition({ id: b.id, to: 'queued', expectedRevision: revisionOf(service, b.id) }, 'human:local')
    service.transition({ id: a.id, to: 'queued', expectedRevision: revisionOf(service, a.id) }, 'human:local')

    drain()
    const aDetail = service.getWorkItem(a.id)
    assert.equal(aDetail.workItem.status, 'awaiting_review')
    assert.ok(aDetail.artifacts.some((artifact) => artifact.role === 'primary'))
    // The delivery exists even though nobody accepted it yet.
    assert.ok(['in_progress', 'awaiting_review'].includes(service.getWorkItem(b.id).workItem.status))
    assert.ok(service.getWorkItem(b.id).events.some((event) => event.type === 'run.started'))

    const dependency = service.getWorkItem(b.id).dependencies[0]
    assert.equal(dependency.gate, 'artifact')
    assert.deepEqual(dependency.inputs, ['primary'])
    assert.equal(dependency.met, true)
  })
})

test('a chain creates child nodes and gated edges in one plan revision', () => {
  withWorkbench(({ service }) => {
    const root = readyItem(service, { title: 'Root' })
    const applied = service.applyPlan({
      id: root.id,
      expectedRevision: root.revision,
      summary: 'Ship in two follow-up steps',
      patch: {
        chain: {
          nodes: [
            { key: 'n1', title: 'Draft the release note' },
            { key: 'n2', title: 'Publish the release note' },
          ],
          edges: [
            { from: 'self', to: 'n1', gate: 'accepted' },
            { from: 'n1', to: 'n2', gate: 'artifact', inputs: ['primary'] },
          ],
        },
      },
    }, 'human:local')

    assert.equal(applied.chain.nodes.length, 2)
    assert.equal(applied.chain.edges.length, 2)
    const items = service.listWorkItems({ limit: 50 })
    const children = items.filter((item) => item.parentId === root.id)
    assert.equal(children.length, 2)
    assert.deepEqual(children.map((item) => item.title).sort(),
      ['Draft the release note', 'Publish the release note'])
    const n1 = children.find((item) => item.title === 'Draft the release note')
    const n2 = children.find((item) => item.title === 'Publish the release note')

    const n1Detail = service.getWorkItem(n1.id)
    assert.equal(n1Detail.dependencies[0].id, root.id)
    assert.equal(n1Detail.dependencies[0].gate, 'accepted')
    assert.equal(n1Detail.dependencies[0].met, false)
    const n2Detail = service.getWorkItem(n2.id)
    assert.equal(n2Detail.dependencies[0].id, n1.id)
    assert.equal(n2Detail.dependencies[0].gate, 'artifact')
    assert.deepEqual(n2Detail.dependencies[0].inputs, ['primary'])

    const graph = service.dependencyGraph()
    const edge = graph.edges.find((entry) => entry.workItemId === n1.id && entry.dependsOnId === root.id)
    assert.equal(edge.gate, 'accepted')
  })
})

test('a brief outside the workspace stops for a mount and requeues when it is added', () => {
  const outside = tempDir('dsh-wb-outside-')
  writeFileSync(join(outside, 'notes.txt'), 'outside the workspace')
  try {
    withWorkbench(({ service, drain }) => {
      const item = readyItem(service, {
        title: `Read ${outside}`,
        objective: `Summarize ${join(outside, 'notes.txt')}`,
      })
      service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')

      // Queued is fine; starting is where the missing mount is discovered.
      drain()
      const blocked = service.getWorkItem(item.id)
      assert.equal(blocked.workItem.status, 'awaiting_input')
      assert.match(blocked.workItem.waitingReason, /^workspace_scope::/)
      assert.ok(blocked.events.some((event) => event.type === 'work_item.workspace_scope_blocked'))
      assert.ok(!blocked.events.some((event) => event.type === 'run.started'))

      const saved = service.updateWorkItem({
        id: item.id,
        expectedRevision: blocked.workItem.revision,
        patch: { mounts: [outside] },
      }, 'human:local')
      assert.equal(saved.status, 'queued')
      const detail = service.getWorkItem(item.id)
      assert.ok(detail.events.some((event) => event.type === 'work_item.workspace_scope_cleared'))

      drain()
      assert.ok(['in_progress', 'awaiting_review'].includes(service.getWorkItem(item.id).workItem.status))
      assert.ok(service.getWorkItem(item.id).events.some((event) => event.type === 'run.started'))
    })
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

test('paths inside the workspace do not need a mount', () => {
  withWorkbench(({ service, drain, dir }) => {
    const item = readyItem(service, {
      title: 'Read the local notes',
      objective: `Summarize ${join(dir, 'notes.txt')}`,
    })
    writeFileSync(join(dir, 'notes.txt'), 'inside')
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()
    assert.ok(['in_progress', 'awaiting_review'].includes(service.getWorkItem(item.id).workItem.status))
  })
})

test('a path that only appears inside a URL is not a read request', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, {
      title: 'Review https://example.test/Users/you/Downloads',
      objective: 'Read the linked page, not the local directory with the same suffix.',
    })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()
    assert.ok(['in_progress', 'awaiting_review'].includes(service.getWorkItem(item.id).workItem.status))
  })
})

test('workspace policy is stored and task mounts are explicit and read-only', () => {
  withWorkbench(({ service }) => {
    const saved = service.updateWorkspacePolicy({
      policy: {
        readRoots: ['/tmp/read-a', '/tmp/read-b'],
        writeRoots: [],
        network: 'none',
        maxAutonomy: 'assisted',
      },
    }, 'human:local')
    assert.deepEqual(saved.policy.readRoots, ['/tmp/read-a', '/tmp/read-b'])
    assert.equal(saved.policy.network, 'none')

    const settings = service.settings()
    assert.equal(settings.workspace.policy.maxAutonomy, 'assisted')
    assert.equal(settings.workspace.policy.network, 'none')

    const item = readyItem(service, { title: 'Cross-workspace read' })
    const updated = service.updateWorkItem({
      id: item.id,
      expectedRevision: item.revision,
      patch: { mounts: ['/Users/example/Downloads'] },
    }, 'human:local')
    assert.deepEqual(updated.mounts, [{ path: '/Users/example/Downloads', mode: 'read' }])
    assert.equal(service.getWorkItem(item.id).workItem.mounts[0].mode, 'read')

    assert.throws(
      () => service.updateWorkItem({
        id: item.id,
        expectedRevision: updated.revision,
        patch: { mounts: [{ path: '/tmp/x', mode: 'write' }] },
      }, 'human:local'),
      (error) => error.code === 'VALIDATION',
    )
  })
})

test('a new task starts at the workspace default autonomy unless it says otherwise', () => {
  withWorkbench(({ service }) => {
    service.updateWorkspacePolicy({ policy: { defaultAutonomy: 'bounded_auto' } }, 'human:local')
    const inherited = readyItem(service, { title: 'Inherits the default' })
    assert.equal(inherited.autonomy, 'bounded_auto', 'the default is where a new task starts')

    const explicit = readyItem(service, { title: 'Chooses its own', autonomy: 'manual' })
    assert.equal(explicit.autonomy, 'manual', 'an explicit choice wins over the default')

    // The default is still a ceiling's subject: it cannot raise it, and
    // neither can a task that asks for more.
    service.updateWorkspacePolicy({ policy: { maxAutonomy: 'manual' } }, 'human:local')
    const capped = readyItem(service, { title: 'Capped by the ceiling' })
    assert.equal(capped.autonomy, 'manual')
    assert.equal(readyItem(service, { title: 'Asks for more', autonomy: 'bounded_auto' }).autonomy, 'manual')
    assert.equal(service.settings().workspace.policy.maxAutonomy, 'manual')

    service.updateWorkspacePolicy({ policy: { defaultAutonomy: null, maxAutonomy: null } }, 'human:local')
    assert.equal(readyItem(service, { title: 'Back to assisted' }).autonomy, 'assisted')

    assert.throws(
      () => service.updateWorkspacePolicy({ policy: { defaultAutonomy: 'yolo' } }, 'human:local'),
      (error) => error.code === 'VALIDATION',
    )
  })
})

test('removing the last open edge releases a queued dependent', () => {
  withWorkbench(({ service, drain }) => {
    const a = readyItem(service, { title: 'Prerequisite' })
    const b = readyItem(service, { title: 'Dependent' })
    const c = readyItem(service, { title: 'Other prerequisite' })
    service.addDependency({ workItemId: b.id, dependsOnId: a.id, expectedRevision: b.revision })
    service.addDependency({ workItemId: b.id, dependsOnId: c.id, expectedRevision: revisionOf(service, b.id) })
    service.transition({ id: b.id, to: 'queued', expectedRevision: revisionOf(service, b.id) }, 'human:local')
    assert.equal(service.dispatch({ limit: 10 }).claimed, 0, 'two open edges hold the dependent')

    const first = service.removeDependency({
      workItemId: b.id, dependsOnId: a.id, expectedRevision: revisionOf(service, b.id),
    }, 'human:local')
    assert.equal(first.released, false, 'one edge still holds it')
    assert.equal(service.dispatch({ limit: 10 }).claimed, 0)

    const second = service.removeDependency({
      workItemId: b.id, dependsOnId: c.id, expectedRevision: revisionOf(service, b.id),
    }, 'human:local')
    assert.equal(second.released, true)
    assert.ok(service.getWorkItem(b.id).events.some((event) => event.type === 'work_item.dispatch_released'
      && event.payload.cause === 'dependency_removed'))

    drain()
    assert.ok(service.getWorkItem(b.id).events.some((event) => event.type === 'run.started'), 'the dependent ran')
  })
})

test('changing a gate to one the prerequisite already satisfies releases a queued dependent', () => {
  withWorkbench(({ service, drain }) => {
    const a = readyItem(service, { title: 'Prerequisite' })
    const b = readyItem(service, { title: 'Dependent' })
    service.addDependency({
      workItemId: b.id, dependsOnId: a.id, expectedRevision: b.revision, gate: 'accepted',
    })
    service.transition({ id: b.id, to: 'queued', expectedRevision: revisionOf(service, b.id) }, 'human:local')
    service.transition({ id: a.id, to: 'queued', expectedRevision: revisionOf(service, a.id) }, 'human:local')
    drain()
    const aDetail = service.getWorkItem(a.id)
    assert.equal(aDetail.workItem.status, 'awaiting_review')
    assert.ok(aDetail.artifacts.some((artifact) => artifact.role === 'primary'), 'the delivery exists')
    assert.equal(service.getWorkItem(b.id).workItem.status, 'queued', 'a delivery is not an accepted delivery')
    assert.equal(service.dispatch({ limit: 10 }).claimed, 0)

    // The same edge, waiting only for the delivery to exist: a gate the
    // prerequisite already satisfies is a gate that has opened.
    const updated = service.updateDependency({
      workItemId: b.id, dependsOnId: a.id, gate: 'artifact', expectedRevision: revisionOf(service, b.id),
    }, 'human:local')
    assert.equal(updated.released, true)
    assert.ok(service.getWorkItem(b.id).events.some((event) => event.type === 'work_item.dispatch_released'
      && event.payload.cause === 'dependency_updated'))

    drain()
    assert.ok(service.getWorkItem(b.id).events.some((event) => event.type === 'run.started'), 'the dependent ran')
  })
})

test('a closed task cannot have its deliverable accepted', () => {
  withWorkbench(({ service, drain }) => {
    const a = readyItem(service, { title: 'Prerequisite' })
    const b = readyItem(service, { title: 'Dependent' })
    service.addDependency({
      workItemId: b.id, dependsOnId: a.id, expectedRevision: b.revision, gate: 'accepted',
    })
    service.transition({ id: b.id, to: 'queued', expectedRevision: revisionOf(service, b.id) }, 'human:local')
    service.transition({ id: a.id, to: 'queued', expectedRevision: revisionOf(service, a.id) }, 'human:local')
    drain()
    const primary = service.getWorkItem(a.id).artifacts.find((artifact) => artifact.role === 'primary')
    assert.equal(primary.reviewStatus, 'pending')

    service.transition({ id: a.id, to: 'canceled', expectedRevision: revisionOf(service, a.id) }, 'human:local')
    assert.throws(
      () => service.acceptDeliverable({ id: primary.id, note: '其实还行' }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'task_closed' && error.details.status === 'canceled',
    )
    const after = service.getWorkItem(a.id)
    assert.equal(after.artifacts.find((artifact) => artifact.id === primary.id).reviewStatus, 'pending')
    assert.equal(after.events.filter((event) => event.type === 'artifact.reviewed').length, 0)
    assert.equal(service.getWorkItem(b.id).workItem.status, 'queued', 'a refused acceptance releases nobody')
    assert.equal(service.dispatch({ limit: 10 }).claimed, 0)
  })
})

test('a superseded version of a deliverable cannot be accepted', () => {
  // The run holds its stages so the test decides when each one answers and
  // what file it writes.
  const emitters = new Map()
  const holding = {
    name: 'holding',
    available: true,
    reason: null,
    startAssignment({ assignment, emit }) {
      emitters.set(assignment.id, emit)
      return { sessionId: `s-${assignment.id}` }
    },
    pending: () => [...emitters.keys()],
    cancel: (assignmentId) => emitters.delete(assignmentId),
  }
  const FILE = 'workbench://x/deliverable.md'

  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Superseded delivery' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()

    // Walk the live run to its end; the last stage writes the delivery.
    const runToEnd = (body) => {
      for (;;) {
        const run = service.listRunsForItem(item.id).find((entry) => entry.status === 'running')
        if (run === undefined) return
        const assignment = service.getRun(run.id).assignments.find((entry) => entry.status === 'running')
        if (assignment === undefined) return
        if (assignment.stageId === 'handoff') {
          emitters.get(assignment.id)({
            type: 'assignment.artifact',
            payload: { artifact: { uri: FILE, mime: 'text/markdown', body } },
          })
        }
        emitters.get(assignment.id)({
          type: 'assignment.completed',
          payload: { report: { stageId: assignment.stageId, content: 'done' } },
        })
        drain()
      }
    }

    runToEnd('first draft')
    const first = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
    assert.equal(first.uri, FILE)
    assert.equal(first.version, 1)

    // The reviewer asks for changes and the next run starts; its first stage
    // rewrites the same file while the first version is still the delivery.
    service.requestChanges({
      id: item.id,
      expectedRevision: revisionOf(service, item.id),
      artifactId: first.id,
      note: 'tighten it',
      rerun: true,
    }, 'human:local')
    drain()
    const secondRun = service.listRunsForItem(item.id).find((entry) => entry.status === 'running')
    const [secondStage] = service.getRun(secondRun.id).assignments
    const second = emitters.get(secondStage.id)({
      type: 'assignment.artifact',
      payload: { artifact: { uri: FILE, mime: 'text/markdown', body: 'second draft' } },
    }).artifact
    assert.equal(second.version, 2)

    assert.throws(
      () => service.acceptDeliverable({ id: first.id, note: 'good enough' }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'superseded'
        && error.details.artifactId === first.id && error.details.version === 1
        && error.details.latestArtifactId === second.id && error.details.latestVersion === 2,
    )
    const refused = service.getWorkItem(item.id)
    assert.equal(refused.artifacts.find((artifact) => artifact.id === first.id).reviewStatus, 'changes_requested')
    assert.equal(refused.events.filter((event) => event.type === 'artifact.reviewed').length, 0)

    // The latest version is the one that can be accepted.
    runToEnd('final draft')
    const current = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
    assert.equal(current.uri, FILE)
    assert.equal(current.version, 3)
    const accepted = service.acceptDeliverable({ id: current.id, complete: false }, 'human:local')
    assert.equal(accepted.artifact.reviewStatus, 'accepted')
  }, { runtime: holding })
})

test('accepting a deliverable twice is idempotent once the task has completed', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Accept twice' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain()
    verifyAll(service, item.id)
    const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')

    const first = service.acceptDeliverable({ id: primary.id, note: 'good' }, 'human:local')
    assert.equal(first.completed, true)
    assert.equal(first.alreadyAccepted, undefined)

    const again = service.acceptDeliverable({ id: primary.id, note: 'good again' }, 'human:local')
    assert.equal(again.alreadyAccepted, true)
    assert.equal(again.completed, false)
    assert.equal(again.commitQueued, false)
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'completed')
    assert.equal(detail.events.filter((event) => event.type === 'artifact.reviewed').length, 1)
    assert.equal(detail.artifacts.find((artifact) => artifact.id === primary.id).reviewStatus, 'accepted')
  })
})

test('the autonomy ceiling caps a task when it is created and when it is changed', () => {
  withWorkbench(({ service }) => {
    // No ceiling yet: a task may ask for the most there is.
    const free = readyItem(service, { title: 'Before the ceiling', autonomy: 'bounded_auto' })
    assert.equal(free.autonomy, 'bounded_auto')

    service.updateWorkspacePolicy({ policy: { maxAutonomy: 'assisted' } }, 'human:local')
    assert.equal(readyItem(service, { title: 'Under the ceiling', autonomy: 'bounded_auto' }).autonomy, 'assisted')
    assert.equal(readyItem(service, { title: 'Below it' }).autonomy, 'assisted')

    // A task written under the old policy is capped when it is next written,
    // and an update cannot lift it above the ceiling.
    const capped = service.updateWorkItem({
      id: free.id, expectedRevision: free.revision, patch: { title: 'Renamed under the ceiling' },
    }, 'human:local')
    assert.equal(capped.autonomy, 'assisted')
    const asked = service.updateWorkItem({
      id: free.id, expectedRevision: capped.revision, patch: { autonomy: 'bounded_auto' },
    }, 'human:local')
    assert.equal(asked.autonomy, 'assisted', 'an update cannot lift a task above the ceiling')

    // A project may only narrow the workspace's ceiling further.
    const project = service.createProject({ title: 'Locked down' }, 'human:local')
    service.updateProjectPolicy({ id: project.id, policy: { maxAutonomy: 'manual' } }, 'human:local')
    assert.equal(readyItem(service, { title: 'In the project', projectId: project.id }).autonomy, 'manual')
    // Moving a task into that project caps it there.
    const moved = service.updateWorkItem({
      id: free.id, expectedRevision: asked.revision, patch: { projectId: project.id },
    }, 'human:local')
    assert.equal(moved.autonomy, 'manual')
    assert.equal(moved.projectId, project.id)
  })
})
