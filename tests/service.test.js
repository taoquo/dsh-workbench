import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../src/persistence/db.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createCommand } from '../src/application/command.js'
import { bounded } from '../src/application/validators.js'
import { forbidden, notFound } from '../src/domain/errors.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { tempDir, makeTask, makeWorkbench, registryOf } from './helpers.js'

const codeOf = (fn) => {
  try {
    fn()
  } catch (error) {
    return error.code
  }
  return 'NO_ERROR'
}

/** The same, for a command that answers with a promise: its refusals reject. */
const codeOfAsync = async (fn) => {
  try {
    await fn()
  } catch (error) {
    return error.code
  }
  return 'NO_ERROR'
}

test('defaults: Inbox project exists and a task lands in it', () => {
  const wb = makeWorkbench()
  try {
    const projects = wb.service.listProjects()
    assert.equal(projects.length, 1)
    assert.equal(projects[0].title, 'Inbox')

    const item = makeTask(wb.service)
    assert.equal(item.projectId, 'prj_inbox')
    assert.equal(item.status, 'draft')
    assert.equal(item.revision, 1)
    assert.deepEqual(item.acceptanceCriteria.map((entry) => entry.id), ['ac_1', 'ac_2'])
    assert.equal(item.acceptanceCriteria.every((entry) => entry.required === true), true)
  } finally {
    wb.close()
  }
})

test('validation: objective is required, unknown status rejected', () => {
  const wb = makeWorkbench()
  try {
    assert.equal(codeOf(() => wb.service.createWorkItem({ title: 'no objective' })), 'VALIDATION')
    assert.equal(codeOf(() => makeTask(wb.service, { type: 'nonsense' })), 'VALIDATION')
    assert.equal(codeOf(() => wb.service.listWorkItems({ status: 'done' })), 'VALIDATION')
  } finally {
    wb.close()
  }
})

test('revision CAS: stale writes are refused and reported with both revisions', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)

    let conflict
    try {
      wb.service.transition({ id: item.id, to: 'ready', expectedRevision: item.revision - 1 })
    } catch (error) {
      conflict = error
    }
    assert.equal(conflict.code, 'CONFLICT')
    assert.equal(conflict.details.actualRevision, 1)
    assert.equal(conflict.details.expectedRevision, 0)

    const moved = wb.service.transition({ id: item.id, to: 'ready', expectedRevision: 1 })
    assert.equal(moved.status, 'ready')
    assert.equal(moved.revision, 2)

    // Replaying the same command with the old revision must fail.
    assert.equal(codeOf(() => wb.service.transition({ id: item.id, to: 'queued', expectedRevision: 1 })), 'CONFLICT')
    assert.equal(codeOf(() => wb.service.transition({ id: item.id, to: 'ready', expectedRevision: 2 })), 'CONFLICT')
  } finally {
    wb.close()
  }
})

test('illegal transition surfaces as CONFLICT (not INTERNAL)', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    let error
    try {
      wb.service.transition({ id: item.id, to: 'completed', expectedRevision: item.revision })
    } catch (thrown) {
      error = thrown
    }
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.details.from, 'draft')
    assert.equal(error.details.to, 'completed')
  } finally {
    wb.close()
  }
})

test('completion is gated on verified criteria, and queuing writes an outbox row', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    let revision = item.revision
    for (const to of ['ready', 'queued', 'in_progress', 'awaiting_review']) {
      const moved = wb.service.transition({ id: item.id, to, expectedRevision: revision })
      revision = moved.revision
      if (to === 'queued') {
        assert.deepEqual(wb.service.overview().outbox, {
          pending: 1, dispatched: 0, failed: 0, skipped: 0, total: 1,
        })
      }
    }

    let gate
    try {
      wb.service.transition({ id: item.id, to: 'completed', expectedRevision: revision })
    } catch (error) {
      gate = error
    }
    assert.equal(gate.code, 'CONFLICT')
    assert.equal(gate.details.reason, 'unverified_criteria')
    assert.equal(gate.details.unmet.length, 2)

    const afterFirst = wb.service.verifyCriterion({
      id: item.id,
      criterionId: 'ac_1',
      status: 'passed',
      note: 'node --test tests/ → 24 passing',
      expectedRevision: revision,
    })
    revision = afterFirst.revision
    assert.equal(afterFirst.acceptanceCriteria[0].status, 'passed')
    assert.equal(afterFirst.acceptanceCriteria[0].verifiedBy, 'human:local')

    // One criterion is still pending: still refused.
    assert.equal(codeOf(() => wb.service.transition({
      id: item.id, to: 'completed', expectedRevision: revision,
    })), 'CONFLICT')

    // The last verdict is the last half of the decision, so it closes the
    // task itself. This work item has no run and therefore no deliverable to
    // accept; with a deliverable, the acceptance has to land first.
    const completed = wb.service.verifyCriterion({
      id: item.id,
      criterionId: 'ac_2',
      status: 'passed',
      note: 'docs/COMPATIBILITY.md rows 1-7 show evidence',
      expectedRevision: revision,
    })
    assert.equal(completed.status, 'completed')
    assert.ok(completed.completedAt)

    const detail = wb.service.getWorkItem(item.id)
    assert.deepEqual(detail.nextStatuses, ['archived'])
    assert.ok(detail.events.some((event) => event.type === 'work_item.criterion_verified'))
    assert.ok(detail.events.some((event) => event.type === 'work_item.transitioned'))
    // Each verdict is appended once. The verification run used to add its own
    // `verification.recorded` event beside the transition event, so the activity
    // feed showed the same verdict twice in a row.
    assert.equal(detail.events.filter((event) => event.type === 'work_item.criterion_verified').length, 2)
    assert.equal(detail.events.filter((event) => event.type === 'verification.recorded').length, 0)
  } finally {
    wb.close()
  }
})

test('a task with no criteria cannot be completed at all', () => {
  const wb = makeWorkbench()
  try {
    const item = wb.service.createWorkItem({
      title: 'Unverifiable task',
      objective: 'Nothing measurable.',
      status: 'ready',
    })
    let revision = item.revision
    for (const to of ['queued', 'in_progress', 'awaiting_review']) {
      revision = wb.service.transition({ id: item.id, to, expectedRevision: revision }).revision
    }
    let error
    try {
      wb.service.transition({ id: item.id, to: 'completed', expectedRevision: revision })
    } catch (thrown) {
      error = thrown
    }
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.details.reason, 'no_acceptance_criteria')
    assert.deepEqual(error.details.unmet, [])
  } finally {
    wb.close()
  }
})

test('a verification without a note is recorded and keeps the prior note', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    const noted = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'saw it in the browser', expectedRevision: item.revision,
    })
    assert.equal(noted.acceptanceCriteria[0].note, 'saw it in the browser')

    // 标记通过 with an empty 证据说明 used to throw (out-of-scope `criterion`).
    const silent = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', expectedRevision: noted.revision,
    })
    assert.equal(silent.revision, noted.revision + 1)
    assert.equal(silent.acceptanceCriteria[0].status, 'passed')
    assert.equal(silent.acceptanceCriteria[0].note, 'saw it in the browser', 'the earlier note survives')

    const fresh = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'failed', expectedRevision: silent.revision,
    })
    assert.equal(fresh.acceptanceCriteria[1].status, 'failed')
    assert.equal(fresh.acceptanceCriteria[1].note, null, 'no note stays empty')
  } finally {
    wb.close()
  }
})

test('criteria edits preserve verification only for unchanged descriptions', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    const verified = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'saw it', expectedRevision: item.revision,
    })
    assert.equal(verified.acceptanceCriteria[0].status, 'passed')

    const edited = wb.service.updateWorkItem({
      id: item.id,
      expectedRevision: verified.revision,
      acceptanceCriteria: [
        'The report lists every probe with pass or fail',
        'A different second criterion',
      ],
    })
    assert.equal(edited.revision, verified.revision + 1)
    assert.equal(edited.acceptanceCriteria[0].status, 'passed', 'unchanged criterion keeps its evidence')
    assert.equal(edited.acceptanceCriteria[1].status, 'pending', 'new wording resets verification')
    assert.equal(edited.acceptanceCriteria[1].verifiedAt, null)
  } finally {
    wb.close()
  }
})

test('dependency DAG refuses cycles and self-edges', () => {
  const wb = makeWorkbench()
  try {
    const a = makeTask(wb.service, { title: 'A' })
    const b = makeTask(wb.service, { title: 'B' })
    const c = makeTask(wb.service, { title: 'C' })

    wb.service.addDependency({ workItemId: a.id, dependsOnId: b.id, expectedRevision: a.revision })
    const bWithDep = wb.service.addDependency({ workItemId: b.id, dependsOnId: c.id, expectedRevision: b.revision })

    let error
    try {
      wb.service.addDependency({ workItemId: c.id, dependsOnId: a.id, expectedRevision: c.revision })
    } catch (thrown) {
      error = thrown
    }
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.details.workItemId, c.id)

    assert.equal(codeOf(() => wb.service.addDependency({
      workItemId: a.id, dependsOnId: a.id, expectedRevision: a.revision + 1,
    })), 'CONFLICT')

    const detail = wb.service.getWorkItem(b.id)
    assert.deepEqual(detail.dependencies.map((row) => row.id), [c.id])
    assert.equal(detail.dependencies[0].title, 'C')
    assert.equal(bWithDep.workItem.revision, 2)
  } finally {
    wb.close()
  }
})

test('state survives close and reopen with the same schema version', () => {
  const dir = tempDir('dsh-workbench-reopen-')
  const dbPath = join(dir, 'workbench.sqlite')
  try {
    const first = openDatabase(dbPath)
    const serviceA = createWorkbenchService({ db: first, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    const item = makeTask(serviceA)
    serviceA.transition({ id: item.id, to: 'ready', expectedRevision: item.revision })
    first.close()

    const second = openDatabase(dbPath)
    const serviceB = createWorkbenchService({ db: second, dbPath, rootPath: dir, registry: registryOf(createLocalRuntime({ stepMs: 0 })) })
    const reloaded = serviceB.getWorkItem(item.id)
    assert.equal(reloaded.workItem.status, 'ready')
    assert.equal(reloaded.workItem.revision, 2)
    assert.equal(serviceB.listProjects().length, 1, 'defaults are not duplicated on reopen')
    const info = serviceB.settings()
    assert.equal(info.schemaVersion, info.expectedSchemaVersion)
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('overview and projects expose the aggregates the UI reads', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    wb.service.createProject({ title: 'Release 0.1' })
    wb.service.transition({ id: item.id, to: 'ready', expectedRevision: item.revision })
    wb.service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision + 1 })

    const overview = wb.service.overview()
    assert.equal(overview.stats.projects, 2)
    assert.equal(overview.stats.workItems, 1)
    assert.equal(overview.stats.byStatus.queued, 1)
    assert.deepEqual(overview.active.map((entry) => entry.id), [item.id])
    assert.deepEqual(overview.needsAttention, [])
    assert.ok(overview.recentEvents.length >= 3)
    // Cards read totals, not the capped display lists.
    assert.equal(overview.counts.active, 1)
    assert.equal(overview.counts.needsAttention, 0)
    assert.equal(overview.counts.projects, 2)
    assert.equal(overview.counts.completed, 0)

    const projects = wb.service.listProjects()
    const inbox = projects.find((project) => project.id === 'prj_inbox')
    assert.equal(inbox.workItemCount, 1)
    assert.ok(projects.some((project) => project.title === 'Release 0.1'))
  } finally {
    wb.close()
  }
})

test('the overview counts every task and approval in the Inbox, not the rows it shows', () => {
  const wb = makeWorkbench()
  try {
    // More of each than either cap: 20 for the section, 500 for the page the
    // section is cut from, and 1000 for the approvals the count used to stop at.
    for (let index = 0; index < 501; index += 1) {
      const item = makeTask(wb.service, { title: `Review ${index}`, status: 'ready' })
      const queued = wb.service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
      const started = wb.service.transition({ id: item.id, to: 'in_progress', expectedRevision: queued.revision })
      wb.service.transition({ id: item.id, to: 'awaiting_review', expectedRevision: started.revision })
    }
    const holder = makeTask(wb.service, { title: 'Holds the approvals' })
    for (let index = 0; index < 1001; index += 1) {
      wb.service.requestApproval({
        workItemId: holder.id,
        action: { type: 'publish', params: { workItemId: holder.id } },
        summary: `publish ${index}`,
        ttlMinutes: 60,
      }, 'human:tester')
    }

    const overview = wb.service.overview()
    assert.equal(overview.needsAttention.length, 20, 'the section stays short')
    assert.equal(overview.pendingApprovals.length, 20, 'and so does the approval list')
    assert.equal(overview.counts.needsAttention, 501)
    assert.equal(overview.counts.pendingApprovals, 1001)
  } finally {
    wb.close()
  }
})

test('a project reports only its own work in counts', () => {
  const wb = makeWorkbench()
  try {
    const release = wb.service.createProject({ title: 'Release 0.3' })
    makeTask(wb.service)
    const shipped = makeTask(wb.service, {
      title: 'Ship 0.3', objective: 'Cut the release.', projectId: release.id,
    })
    wb.service.transition({ id: shipped.id, to: 'ready', expectedRevision: shipped.revision })

    const projects = wb.service.listProjects()
    const inbox = projects.find((project) => project.id === 'prj_inbox')
    const other = projects.find((project) => project.id === release.id)
    assert.deepEqual(inbox.counts, { draft: 1 }, 'Inbox does not report the release task')
    assert.deepEqual(other.counts, { ready: 1 }, 'the release project counts only its own task')
    assert.equal(inbox.openWorkItemCount, 1)
    assert.equal(other.openWorkItemCount, 1)
    assert.equal(inbox.workItemCount, 1)
    assert.equal(other.workItemCount, 1)
  } finally {
    wb.close()
  }
})

test('task edits can change type, project, autonomy and due date', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    const project = wb.service.createProject({ title: 'Release 0.2' })
    const moved = wb.service.updateWorkItem({
      id: item.id,
      expectedRevision: item.revision,
      patch: {
        type: 'engineering',
        projectId: project.id,
        autonomy: 'bounded_auto',
        scope: ['src/'],
        exclusions: ['docs/'],
        dueAt: '2026-12-01T00:00:00.000Z',
      },
    })
    assert.equal(moved.type, 'engineering')
    assert.equal(moved.projectId, project.id)
    assert.equal(moved.autonomy, 'bounded_auto')
    assert.deepEqual(moved.scope, ['src/'])
    assert.deepEqual(moved.exclusions, ['docs/'])
    assert.equal(moved.dueAt, '2026-12-01T00:00:00.000Z')
    assert.equal(wb.service.getWorkItem(item.id).workItem.type, 'engineering', 'type survives the round trip')
    assert.equal(codeOf(() => wb.service.updateWorkItem({
      id: item.id, expectedRevision: moved.revision, patch: { type: 'nonsense' },
    })), 'VALIDATION')
  } finally {
    wb.close()
  }
})

test('deleting a project moves its work to the Inbox instead of refusing', () => {
  const wb = makeWorkbench()
  try {
    const project = wb.service.createProject({ title: 'Typo name' })
    const renamed = wb.service.updateProject({ id: project.id, title: 'Correct name' })
    assert.equal(renamed.title, 'Correct name')
    assert.equal(renamed.status, 'active')

    const item = wb.service.createWorkItem({
      title: 'Lives in the project', objective: 'Keep the project non-empty.', projectId: project.id,
    })
    const archived = wb.service.updateProject({ id: project.id, status: 'archived' })
    assert.equal(archived.status, 'archived')
    assert.equal(wb.service.listProjects().find((row) => row.id === project.id).status, 'archived')

    // A canceled task still references the project, so it must move too:
    // deletion never drops history because a task stopped being open.
    const canceled = wb.service.transition({ id: item.id, to: 'canceled', expectedRevision: item.revision })
    const deleted = wb.service.deleteProject({ id: project.id }, 'human:test')
    assert.deepEqual(deleted, { id: project.id, deleted: true, moved: 1, movedTo: 'prj_inbox' })
    assert.equal(wb.service.listProjects().some((row) => row.id === project.id), false)

    const moved = wb.service.getWorkItem(item.id).workItem
    assert.equal(moved.projectId, 'prj_inbox')
    assert.equal(moved.status, 'canceled')
    assert.equal(moved.revision, canceled.revision + 1, 'the move is a revision-bumping write')
    assert.ok(
      wb.service.listEvents(item.id).some((event) => event.type === 'work_item.project_moved'),
      'the move is recorded on the task',
    )
    assert.ok(
      wb.service.listEvents(project.id).some((event) => event.type === 'project.deleted'
        && event.payload.movedWorkItemCount === 1
        && event.payload.movedToProjectId === 'prj_inbox'),
      'the deletion records where its work went',
    )
    assert.equal(wb.service.listProjects().find((row) => row.id === 'prj_inbox').isDefault, true)

    const empty = wb.service.createProject({ title: 'Disposable' })
    assert.deepEqual(wb.service.deleteProject({ id: empty.id }), { id: empty.id, deleted: true })
    assert.equal(wb.service.listProjects().some((row) => row.id === empty.id), false)

    assert.equal(codeOf(() => wb.service.deleteProject({ id: 'prj_inbox' })), 'CONFLICT')
    assert.equal(codeOf(() => wb.service.updateProject({ id: 'prj_missing', title: 'x' })), 'NOT_FOUND')
  } finally {
    wb.close()
  }
})

test('a failed outbox message can be requeued with a fresh attempt budget', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service, { status: 'ready' })
    wb.service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    const row = wb.service.listOutbox(10, 'pending')[0]
    wb.db.prepare("UPDATE outbox_message SET status = 'failed', attempts = 5, last_error = 'boom' WHERE id = ?")
      .run(row.id)

    assert.equal(codeOf(() => wb.service.retryOutbox({ id: 'ob_missing' })), 'NOT_FOUND')
    const retried = wb.service.retryOutbox({ id: row.id }, 'human:local')
    assert.equal(retried.status, 'pending')
    assert.equal(retried.attempts, 0)
    assert.equal(retried.lastError, null)

    assert.equal(codeOf(() => wb.service.retryOutbox({ id: row.id })), 'CONFLICT',
      'a pending row has nothing to retry')
    assert.ok(wb.service.getWorkItem(item.id).events.some((event) => event.type === 'work_item.transitioned'))
  } finally {
    wb.close()
  }
})

test('work item query filters by q across title, objective and criteria', () => {
  const wb = makeWorkbench()
  try {
    makeTask(wb.service, { title: 'Alpha probe' })
    makeTask(wb.service, {
      title: 'Beta sweep',
      objective: 'Confirm the dispatch ledger is append-only.',
      acceptanceCriteria: ['The ledger lists every attempt'],
    })

    assert.deepEqual(wb.service.listWorkItems({ q: 'beta' }).map((row) => row.title), ['Beta sweep'])
    assert.deepEqual(wb.service.listWorkItems({ q: 'append-only' }).map((row) => row.title), ['Beta sweep'])
    assert.deepEqual(wb.service.listWorkItems({ q: 'LEDGER LISTS' }).map((row) => row.title), ['Beta sweep'])
    assert.equal(wb.service.listWorkItems({ q: 'nothing-matches-this' }).length, 0)
    assert.equal(wb.service.listWorkItems({ q: '' }).length, 2)
  } finally {
    wb.close()
  }
})

test('approval history keeps decided requests that pending lists hide', async () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    const approval = wb.service.requestApproval({
      workItemId: item.id,
      action: { type: 'publish', params: { channel: 'release-notes' } },
      summary: 'Publish the release notes',
    }, 'human:local')
    await wb.service.decideApproval({ id: approval.id, decision: 'rejected', note: '等待最终校对' }, 'human:local')

    assert.equal(wb.service.listApprovals('pending').length, 0)
    const history = wb.service.listApprovals('all')
    assert.equal(history.length, 1)
    assert.equal(history[0].status, 'rejected')
    assert.equal(history[0].decisionNote, '等待最终校对')
    assert.equal(history[0].decidedBy, 'human:local')
  } finally {
    wb.close()
  }
})

test('team roster derives roles from workflow stages and reports their assignments', () => {
  const wb = makeWorkbench()
  try {
    const roster = wb.service.teamRoster()
    assert.ok(roster.length > 0)
    const profiles = roster.map((role) => role.profile)
    assert.equal(new Set(profiles).size, profiles.length)
    for (const role of roster) {
      assert.equal(Array.isArray(role.capabilities), true)
      assert.equal(Array.isArray(role.playbooks), true)
      assert.equal(Array.isArray(role.recent), true)
      assert.deepEqual(Object.keys(role.counts).sort(), ['active', 'completed', 'failed', 'total'])
      assert.equal(role.counts.total, 0)
    }
  } finally {
    wb.close()
  }
})

test('decisions that belong to a person are refused without one, in the service as well', () => {
  const wb = makeWorkbench()
  try {
    const service = wb.service
    assert.equal(codeOf(() => service.acceptDeliverable({ id: 'art_missing' })), 'FORBIDDEN')
    assert.equal(codeOf(() => service.acceptDeliverable({ id: 'art_missing' }, 'agent:model')), 'FORBIDDEN')
    assert.equal(codeOf(() => service.acceptDeliverable({ id: 'art_missing' }, 'system:http')), 'FORBIDDEN')

    for (const actor of [undefined, 'agent:model', 'system:http', 'runtime:dsh']) {
      assert.equal(codeOf(() => service.updateWorkspacePolicy({ policy: { network: 'none' } }, actor)), 'FORBIDDEN')
    }
    assert.equal(service.workspaceInfo().policy.network, undefined, 'a refused policy change changes nothing')

    // Operations commands: a named caller must be a person.
    for (const call of [
      () => service.dispatch({}, 'agent:model'),
      () => service.dispatchAsync({}, 'agent:model'),
      () => service.recover({ staleMs: 0 }, 'agent:model'),
      () => service.retryOutbox({ id: 'ob_missing' }, 'agent:model'),
      () => service.backup('agent:model'),
    ]) {
      assert.equal(codeOf(call), 'FORBIDDEN')
    }

    // Recovering needs a threshold: "everything that looks lost" is not one.
    assert.equal(codeOf(() => service.recover({}, 'human:local')), 'VALIDATION')
    assert.equal(codeOf(() => service.recover({ staleMs: -1 }, 'human:local')), 'VALIDATION')
    assert.equal(codeOf(() => service.recover({ staleMs: 'soon' }, 'human:local')), 'VALIDATION')
    assert.deepEqual(service.recover({ staleMs: 0 }, 'human:local').recovered, [])
    assert.deepEqual(service.recover({ staleMs: 0 }).recovered, [], 'boot recovery names no caller')

    const saved = service.updateWorkspacePolicy({
      policy: { network: 'none', scripts: { envPassthrough: ['CI', 'HOME'] } },
    }, 'human:local')
    assert.equal(saved.policy.network, 'none')
    const events = service.listEvents(saved.id)
    assert.deepEqual(events.at(-1).payload.envPassthrough, ['CI', 'HOME'])
    assert.equal(events.at(-1).actor, 'human:local')
  } finally {
    wb.close()
  }
})

test('a run, a pause, a cancel and an approval answer a missing id with a validation error', async () => {
  const wb = makeWorkbench()
  try {
    const service = wb.service
    for (const call of [
      () => service.startRun({}),
      () => service.cancelRun({}),
      () => service.pauseRun({}),
      () => service.resumeRun({}),
      () => service.retryRun({}),
      () => service.startRun({ workItemId: 'wi_1 or 1=1' }),
      () => service.cancelRun({ runId: 'run_1 or 1=1' }),
    ]) {
      assert.equal(codeOf(call), 'VALIDATION')
    }
    // Deciding and executing an approval are asynchronous.
    for (const call of [
      () => service.decideApproval({}),
      () => service.executeApprovedAction({}),
    ]) {
      assert.equal(await codeOfAsync(call), 'VALIDATION')
    }
  } finally {
    wb.close()
  }
})

/**
 * A database that counts every statement executed through it. Preparing is
 * not a query; running one is.
 */
function countingDb(db, counter) {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          const statement = target.prepare(sql)
          const wrapped = Object.create(null)
          for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(statement))) {
            const value = statement[key]
            if (typeof value !== 'function' || key === 'constructor') continue
            wrapped[key] = (...args) => {
              counter.queries += 1
              return value.apply(statement, args)
            }
          }
          return wrapped
        }
      }
      const value = target[prop]
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * `count` tasks in each status that makes the read model ask something: a
 * task in review with a deliverable, a queued task held by an unmet
 * dependency, a task whose run is live, and a blocked task.
 */
function seedEveryStatus(service, count) {
  // The tasks in review first, while theirs are the only messages in the
  // outbox: dispatching them is what produces the deliverables.
  for (let index = 0; index < count; index += 1) {
    const review = makeTask(service, { title: `Review ${index}`, status: 'ready' })
    service.transition({ id: review.id, to: 'queued', expectedRevision: review.revision })
  }
  for (let round = 0; round < 30; round += 1) {
    if (service.dispatch({ limit: 25 }).claimed === 0) break
  }
  for (let index = 0; index < count; index += 1) {
    const held = makeTask(service, { title: `Held ${index}`, status: 'ready' })
    const queued = makeTask(service, { title: `Queued ${index}`, status: 'ready' })
    const queuedItem = service.transition({ id: queued.id, to: 'queued', expectedRevision: queued.revision })
    service.addDependency({ workItemId: queued.id, dependsOnId: held.id, expectedRevision: queuedItem.revision })

    const live = makeTask(service, { title: `Live ${index}`, status: 'ready' })
    service.transition({ id: live.id, to: 'queued', expectedRevision: live.revision })
    service.startRun({ workItemId: live.id }, 'human:local')

    const blocked = makeTask(service, { title: `Blocked ${index}`, status: 'ready' })
    service.transition({ id: blocked.id, to: 'queued', expectedRevision: blocked.revision })
    const run = service.startRun({ workItemId: blocked.id }, 'human:local')
    service.cancelRun({ runId: run.run.id }, 'human:local')
  }
}

test('a task list runs the same number of queries however many rows it has', () => {
  const counts = [2, 24].map((count) => {
    const wb = makeWorkbench()
    const counter = { queries: 0 }
    // A second service on the same store, reading through the counter. It
    // only reads, so it takes no part in who owns the store.
    const service = createWorkbenchService({
      db: countingDb(wb.db, counter),
      dbPath: wb.dbPath,
      rootPath: wb.dir,
      pluginVersion: 'test',
      registry: registryOf(createLocalRuntime({ stepMs: 0 })),
      lease: false,
    })
    try {
      seedEveryStatus(wb.service, count)
      assert.equal(wb.service.listWorkItems({ limit: 500 }).length, count * 5)
      const statuses = new Set(wb.service.listWorkItems({ limit: 500 }).map((item) => item.status))
      for (const status of ['queued', 'awaiting_review', 'in_progress', 'blocked']) {
        assert.ok(statuses.has(status), `the fixture has a ${status} task`)
      }

      counter.queries = 0
      const listed = service.listWorkItems({ limit: 500 })
      const listQueries = counter.queries
      assert.equal(listed.length, count * 5)
      assert.equal(listed.find((item) => item.title === 'Queued 0').waiting.code, 'dependency')
      assert.equal(listed.find((item) => item.title === 'Review 0').waiting.kind, 'review')
      assert.equal(listed.find((item) => item.title === 'Live 0').waiting.code, 'running')
      assert.equal(listed.find((item) => item.title === 'Blocked 0').waiting.kind, 'blocked')

      counter.queries = 0
      service.overview()
      const overviewQueries = counter.queries
      return { count, listQueries, overviewQueries }
    } finally {
      wb.close()
    }
  })
  assert.equal(counts[0].listQueries, counts[1].listQueries,
    `the list ran ${counts[0].listQueries} queries for ${counts[0].count} rows and ${counts[1].listQueries} for ${counts[1].count}`)
  assert.equal(counts[0].overviewQueries, counts[1].overviewQueries,
    `the overview ran ${counts[0].overviewQueries} queries for ${counts[0].count} rows and ${counts[1].overviewQueries} for ${counts[1].count}`)
  assert.ok(counts[0].listQueries <= 6, `a list is a handful of reads, not one per row (${counts[0].listQueries})`)
})

/**
 * The surface other code is allowed to depend on. The service is split into
 * modules now, and these two lists are what must not change when it is
 * reorganized again: the methods `createWorkbenchService` returns, and the
 * routes the HTTP adapter answers.
 */
const PUBLIC_METHODS = [
  'acceptDeliverable', 'addDependency', 'addProjectKnowledge', 'addReviewComment', 'addTaskSource', 'analytics', 'applyAutoReview', 'applyPlan', 'artifactContent', 'attachFile', 'autoBackup', 'autoReview', 'backup', 'cancelRestore', 'cancelRun', 'cleanupWorkspace',
  'createProject', 'createSavedView', 'createTrigger', 'createWorkItem', 'createWorkItemDrafting',
  'decideApproval', 'deleteProject', 'deleteProjectKnowledge', 'deleteSavedView', 'deleteTrigger',
  'dependencyGraph', 'dispatch', 'dispatchAsync', 'dispatcherStatus', 'draftBrief', 'executeApprovedAction', 'fireTrigger',
  'getArtifactVersions', 'getProjectDetail', 'getRun', 'getWorkItem', 'integrity', 'listActivity', 'listApprovals', 'listBackups',
  'listCommands', 'listEvents', 'listGlobalActivity', 'listOutbox', 'listPlanRevisions', 'listPlaybooks', 'listProjects',
  'listReviewComments', 'listRunsForItem', 'listTriggers', 'listVerifications', 'listWorkItems',
  'listWorkflows', 'markNotificationRead', 'mergeRun', 'notifications', 'overview', 'pauseRun', 'pauseTrigger',
  'pauseWakeupRule', 'previewPlan', 'previewTransition', 'principles', 'processInfo', 'pruneActivity',
  'pruneOutbox',
  'reassignWorkstream', 'reclaimOutboxLeases', 'recordProjectDecision', 'recordVerification', 'recover', 'removeAttachment',
  'removeDependency', 'removeTaskSource', 'reopenWorkItem', 'reorderWorkItem', 'requestApproval', 'requestChanges',
  'resolveReviewComment', 'restore', 'restoreNotification', 'restoreNotifications', 'restoreStatus', 'resumeRun', 'resumeTrigger',
  'resumeWakeupRule',
  'retryOutbox', 'retryRun', 'retryWorkspaceCommit', 'routeWorkItem', 'runWorkspace', 'runtimeInfo',
  'saveArtifactToProject', 'savedViews', 'sendCommand', 'setWorkspaceRoot', 'settings', 'shutdown', 'skillSettings',
  'snoozeNotification', 'snoozeNotifications',
  'startDispatcher', 'startOwnership', 'startRun', 'stopDispatcher', 'stopOwnership', 'sweepAttachments',
  'sweepWorkspaces', 'teamRoster',
  'transition', 'triggerRuns', 'updateDependency', 'updateProject', 'updateProjectContext', 'updateProjectPolicy',
  'updateSkillSetting', 'updateTrigger',
  'updateWorkItem', 'updateWorkspacePolicy', 'verifyCriterion', 'wakeupRules', 'webhookSecretMatches',
  'workspaceInfo',
]

const HTTP_ROUTES = [
  '/commands/accept-deliverable', '/commands/add-dependency', '/commands/add-project-knowledge',
  '/commands/add-review-comment', '/commands/add-task-source', '/commands/apply-auto-review', '/commands/apply-plan',
  '/commands/attach-file', '/commands/auto-review', '/commands/backup', '/commands/cancel-restore', '/commands/cancel-run',
  '/commands/cleanup-workspace', '/commands/create-project', '/commands/create-saved-view',
  '/commands/create-trigger', '/commands/create-work-item', '/commands/decide-approval',
  '/commands/delete-project', '/commands/delete-project-knowledge', '/commands/delete-saved-view',
  '/commands/delete-trigger', '/commands/dispatch', '/commands/dispatch-async',
  '/commands/draft-brief',
  '/commands/execute-approved', '/commands/fire-trigger', '/commands/merge-run', '/commands/notification-read',
  '/commands/notification-restore', '/commands/notification-snooze', '/commands/notifications-restore',
  '/commands/notifications-snooze', '/commands/pause-run',
  '/commands/pause-trigger', '/commands/pause-wakeup', '/commands/preview-plan',
  '/commands/preview-transition', '/commands/prune-outbox', '/commands/reassign-workstream', '/commands/record-project-decision', '/commands/record-verification',
  '/commands/recover', '/commands/remove-attachment', '/commands/remove-dependency', '/commands/remove-task-source',
  '/commands/reopen-work-item', '/commands/reorder-work', '/commands/request-approval',
  '/commands/request-changes', '/commands/resolve-review-comment', '/commands/restore', '/commands/resume-run',
  '/commands/resume-trigger', '/commands/resume-wakeup', '/commands/retry-outbox', '/commands/retry-run',
  '/commands/retry-workspace-commit', '/commands/save-artifact-to-project', '/commands/send-command', '/commands/set-workspace-root',
  '/commands/start-run', '/commands/transition', '/commands/update-dependency', '/commands/update-project',
  '/commands/update-project-context', '/commands/update-project-policy', '/commands/update-skill-setting', '/commands/update-trigger', '/commands/update-work-item',
  '/commands/update-workspace-policy', '/commands/verify-criterion', '/health', '/hooks/trigger',
  '/queries/activity', '/queries/activity-global', '/queries/analytics', '/queries/approvals', '/queries/artifact', '/queries/artifact-versions', '/queries/backups', '/queries/commands',
  '/queries/dependencies', '/queries/events', '/queries/integrity', '/queries/notifications',
  '/queries/outbox', '/queries/overview', '/queries/plans', '/queries/playbooks', '/queries/principles',
  '/queries/project', '/queries/projects', '/queries/restore', '/queries/review-comments', '/queries/route', '/queries/run',
  '/queries/run-workspace', '/queries/runs', '/queries/runtime', '/queries/saved-views',
  '/queries/services', '/queries/settings', '/queries/skill', '/queries/skills', '/queries/team', '/queries/tools',
  '/queries/trigger-runs', '/queries/triggers', '/queries/verifications', '/queries/wakeups',
  '/queries/work-item', '/queries/work-items', '/queries/workflows', '/queries/workspace',
]

test('the public surface is a snapshot: the method table and the routes', () => {
  const wb = makeWorkbench()
  try {
    assert.deepEqual(Object.keys(wb.service).sort(), PUBLIC_METHODS)
  } finally {
    wb.close()
  }

  const http = readFileSync(new URL('../src/adapters/http.js', import.meta.url), 'utf8')
  const routes = [...http.matchAll(/^\s*case '(\/[^']+)':/gm)].map(([, path]) => path)
  assert.deepEqual([...new Set(routes)].sort(), HTTP_ROUTES)

  // Every method the adapters and the plugin entry call is one of them.
  for (const file of ['src/adapters/http.js', 'src/adapters/tools.js', 'index.js']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const [, name] of source.matchAll(/\bservice\.(?!js\b)(\w+)/g)) {
      assert.ok(PUBLIC_METHODS.includes(name), `${file} calls service.${name}, which the service does not expose`)
    }
  }
})

// ── the command wrapper ──────────────────────────────────────────────────────

/** A wrapper over fakes: what it did, in order, is what `calls` holds. */
function commandHarness() {
  const calls = []
  const item = { id: 'wi_1', revision: 3, status: 'ready' }
  const db = openDatabase(join(tempDir('wb-command-'), 'store.sqlite'))
  const command = createCommand({
    db,
    load: (id) => {
      calls.push(['load', id])
      if (id !== item.id) notFound('work item', id)
      return item
    },
    requireHuman: (actor, what) => {
      calls.push(['human', actor, what])
      if (typeof actor !== 'string' || !actor.startsWith('human:')) {
        forbidden(`${what} needs a human decision`, { actor })
      }
    },
    requireOperator: (actor, what) => {
      calls.push(['operator', actor, what])
      if (actor !== undefined && actor !== null && (typeof actor !== 'string' || !actor.startsWith('human:'))) {
        forbidden(`${what} needs a human decision`, { actor })
      }
    },
    actorOf: (actor) => (typeof actor === 'string' && actor.length > 0 ? actor : 'human:local'),
    appendEvent: (event) => {
      calls.push(['event', event])
      return { id: 'ev_1', ...event }
    },
  })
  return { command, calls, item, db }
}

test('a command states its transaction, and a transaction is what it gets', (t) => {
  const h = commandHarness()
  t.after(() => h.db.close())
  assert.throws(() => h.command({}, () => {}), /must say whether it runs in a transaction/)
  assert.throws(() => h.command({ tx: 'yes' }, () => {}), /must say whether it runs in a transaction/)
  assert.throws(() => h.command({ tx: true, cas: 7 }, () => {}), /cas must be a field name/)

  const probe = (_input, _actor, { item }) => ({ item, open: h.db.isTransaction })
  assert.deepEqual(h.command({ tx: true }, probe)({}, 'human:local'), { item: null, open: true })
  assert.deepEqual(h.command({ tx: false }, probe)({}, 'human:local'), { item: null, open: false })
})

test('the wrapper loads the task its cas names and refuses a stale revision', (t) => {
  const h = commandHarness()
  t.after(() => h.db.close())
  const touch = h.command({ tx: false, cas: 'workItemId' }, (_input, _actor, { item }) => item.id)
  assert.equal(touch({ workItemId: 'wi_1', expectedRevision: 3 }, 'human:local'), 'wi_1')
  assert.equal(codeOf(() => touch({ workItemId: 'wi_1', expectedRevision: 2 }, 'human:local')), 'CONFLICT')
  assert.equal(codeOf(() => touch({ workItemId: 'wi_1' }, 'human:local')), 'VALIDATION')
  assert.equal(codeOf(() => touch({ workItemId: 'wi_missing', expectedRevision: 1 }, 'human:local')), 'NOT_FOUND')

  // The id is not simply `input[field]`: the error still names the field it wanted.
  const byEitherName = h.command({
    tx: false,
    cas: { field: 'id', read: (input) => input.id ?? input.workItemId },
  }, (_input, _actor, { item }) => item.id)
  assert.equal(byEitherName({ workItemId: 'wi_1', expectedRevision: 3 }), 'wi_1')
  try {
    byEitherName({ expectedRevision: 3 })
    assert.fail('a missing id must be refused')
  } catch (error) {
    assert.equal(error.code, 'VALIDATION')
    assert.equal(error.details.field, 'id')
  }
})

test('who may act is settled before anything is read', (t) => {
  const h = commandHarness()
  t.after(() => h.db.close())
  const decide = h.command({ tx: false, cas: 'id', human: 'deciding' }, () => 'done')
  assert.equal(codeOf(() => decide({ id: 'wi_1', expectedRevision: 3 }, 'agent:one')), 'FORBIDDEN')
  assert.deepEqual(h.calls, [['human', 'agent:one', 'deciding']], 'the task was never loaded')
  assert.equal(decide({ id: 'wi_1', expectedRevision: 3 }, 'human:local'), 'done')

  const operate = h.command({ tx: false, operator: 'operating' }, () => 'done')
  assert.equal(codeOf(() => operate({}, 'agent:one')), 'FORBIDDEN')
  assert.equal(operate({}), 'done', 'an unnamed caller is in-process code')
  assert.equal(operate({}, null), 'done')
})

test('before runs before the task is loaded, and what it returns reaches the body', (t) => {
  const h = commandHarness()
  t.after(() => h.db.close())
  const move = h.command({
    tx: false,
    cas: 'id',
    before: (input, actor) => {
      if (actor !== 'human:local') forbidden('only a person may move a task', { actor })
      return { to: input.to }
    },
  }, (_input, _actor, { item, prepared }) => `${item.id} → ${prepared.to}`)
  assert.equal(move({ id: 'wi_1', to: 'ready', expectedRevision: 3 }, 'human:local'), 'wi_1 → ready')

  h.calls.length = 0
  assert.equal(codeOf(() => move({ id: 'wi_1', to: 'ready', expectedRevision: 3 }, 'agent:one')), 'FORBIDDEN')
  assert.deepEqual(h.calls, [], 'neither the task nor the store was touched')

  assert.equal(codeOf(() => move({ id: 'wi_missing', to: 'ready', expectedRevision: 3 }, 'human:local')), 'NOT_FOUND')
  assert.deepEqual(h.calls, [['load', 'wi_missing']], 'the request was checked before the task was read')
})

test('event stamps the caller and the task; anything else is an option', (t) => {
  const h = commandHarness()
  t.after(() => h.db.close())
  const onTask = h.command({ tx: false, cas: 'id' }, (_input, _actor, { event }) => event('work_item.touched', { n: 1 }))
  assert.deepEqual(onTask({ id: 'wi_1', expectedRevision: 3 }, 'agent:one'), {
    id: 'ev_1', aggregateType: 'work_item', aggregateId: 'wi_1', type: 'work_item.touched', payload: { n: 1 }, actor: 'agent:one',
  })

  const elsewhere = h.command({ tx: false }, (_input, _actor, { event, who }) => ({
    event: event('project.touched', {}, { aggregateType: 'project', aggregateId: 'prj_1', actor: 'system:boot' }),
    who,
  }))
  assert.deepEqual(elsewhere({}, undefined), {
    event: { id: 'ev_1', aggregateType: 'project', aggregateId: 'prj_1', type: 'project.touched', payload: {}, actor: 'system:boot' },
    who: 'human:local',
  })

  const unanchored = h.command({ tx: false }, (_input, _actor, { event }) => event('project.touched', {}))
  assert.throws(() => unanchored({}), /needs an aggregateId/)
})

test('bounded: absent means the default, a range is a range, and only a page size is capped', () => {
  assert.equal(bounded(undefined, { fallback: 20 }), 20)
  assert.equal(bounded(null, { fallback: 20 }), 20)
  assert.equal(bounded('', { fallback: 20 }), 20, 'the empty string a query string leaves behind')
  assert.equal(codeOf(() => bounded(undefined, { field: 'minutes', required: true })), 'VALIDATION')
  assert.equal(bounded('7', { min: 1, max: 10 }), 7, 'a number from a query string is a number')
  assert.equal(codeOf(() => bounded(1.5, { field: 'line', min: 0 })), 'VALIDATION')
  assert.throws(() => bounded(-1, { field: 'line', min: 0 }), /non-negative/)
  assert.equal(codeOf(() => bounded(11, { max: 10 })), 'VALIDATION')
  assert.equal(bounded(11, { max: 10, cap: true }), 10, 'a client asking for more rows gets the most it can have')
  assert.equal(bounded(0.5, { field: 'staleMs', min: 0, integer: false }), 0.5)
  assert.equal(codeOf(() => bounded(Infinity, { field: 'staleMs', min: 0, integer: false })), 'VALIDATION')
  assert.equal(codeOf(() => bounded(Number.NaN, { field: 'staleMs', min: 0, integer: false })), 'VALIDATION')
})

test('a closed task refuses a new verdict: its rubric is the record of why it closed', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    let revision = item.revision
    for (const to of ['ready', 'queued', 'in_progress', 'awaiting_review']) {
      revision = wb.service.transition({ id: item.id, to, expectedRevision: revision }).revision
    }
    revision = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'read the report', expectedRevision: revision,
    }).revision
    const closed = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'passed', note: 'commands are listed', expectedRevision: revision,
    })
    assert.equal(closed.status, 'completed')

    const refusal = (status) => (error) => {
      assert.equal(error.code, 'CONFLICT')
      assert.equal(error.details.reason, 'task_closed')
      assert.equal(error.details.status, status)
      return true
    }
    // The verdict that would contradict the status, the one that would only
    // rewrite a note, and a late agent's: all refused, none recorded.
    assert.throws(() => wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'failed', note: 'actually no', expectedRevision: closed.revision,
    }), refusal('completed'))
    assert.throws(() => wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'again', expectedRevision: closed.revision,
    }), refusal('completed'))
    assert.throws(() => wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'inconclusive', expectedRevision: closed.revision,
    }, 'agent:reviewer'), refusal('completed'))
    const untouched = wb.service.getWorkItem(item.id).workItem
    assert.equal(untouched.revision, closed.revision, 'a refusal writes nothing')
    assert.deepEqual(untouched.acceptanceCriteria.map((criterion) => criterion.status), ['passed', 'passed'])
    assert.equal(untouched.acceptanceCriteria[0].note, 'read the report')
    assert.equal(wb.service.listVerifications(item.id).length, 2, 'no verdict was recorded')

    // Reopening keeps the verdicts. The new verdict lands, and a pass closes
    // the task again.
    const reopened = wb.service.reopenWorkItem({ id: item.id, expectedRevision: closed.revision, reason: 'second look' }, 'human:local')
    assert.equal(reopened.status, 'awaiting_review')
    const failed = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'failed', note: 'the commands were not listed', expectedRevision: reopened.revision,
    })
    assert.equal(failed.status, 'awaiting_review', 'a failed criterion keeps the reopened task open')
    const closedAgain = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'passed', note: 'listed now', expectedRevision: failed.revision,
    })
    assert.equal(closedAgain.status, 'completed')

    // Archived and canceled are closed for good: nothing rewrites them either.
    const archived = wb.service.transition({ id: item.id, to: 'archived', expectedRevision: closedAgain.revision })
    assert.throws(() => wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'failed', expectedRevision: archived.revision,
    }), refusal('archived'))

    const dropped = makeTask(wb.service, { title: 'Dropped' })
    const canceled = wb.service.transition({ id: dropped.id, to: 'canceled', expectedRevision: dropped.revision })
    assert.throws(() => wb.service.verifyCriterion({
      id: dropped.id, criterionId: 'ac_1', status: 'passed', expectedRevision: canceled.revision,
    }), refusal('canceled'))
  } finally {
    wb.close()
  }
})

test('a closed task is the record of why it was closed: only its project can change, and reopening takes a person', () => {
  const wb = makeWorkbench()
  try {
    const item = makeTask(wb.service)
    let revision = item.revision
    for (const to of ['ready', 'queued', 'in_progress', 'awaiting_review']) {
      revision = wb.service.transition({ id: item.id, to, expectedRevision: revision }).revision
    }
    revision = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_1', status: 'passed', note: 'read the report', expectedRevision: revision,
    }).revision
    const closed = wb.service.verifyCriterion({
      id: item.id, criterionId: 'ac_2', status: 'passed', note: 'commands are listed', expectedRevision: revision,
    })
    assert.equal(closed.status, 'completed')

    const refusal = (fields) => (error) => {
      assert.equal(error.code, 'CONFLICT')
      assert.equal(error.details.reason, 'task_closed')
      assert.equal(error.details.status, 'completed')
      assert.deepEqual(error.details.fields, fields)
      return true
    }
    assert.throws(
      () => wb.service.updateWorkItem({ id: item.id, expectedRevision: closed.revision, patch: { title: 'Renamed' } }),
      refusal(['title']),
    )
    assert.throws(
      () => wb.service.updateWorkItem({
        id: item.id, expectedRevision: closed.revision,
        acceptanceCriteria: [{ description: 'a criterion added afterwards', required: true }],
      }, 'agent:model'),
      refusal(['acceptanceCriteria']),
    )
    assert.throws(
      () => wb.service.updateWorkItem({
        id: item.id, expectedRevision: closed.revision, patch: { objective: 'something else', priority: 'urgent' },
      }),
      refusal(['objective', 'priority']),
    )
    assert.equal(wb.service.getWorkItem(item.id).workItem.revision, closed.revision, 'a refusal writes nothing')

    // Filing it under another project is not part of that record.
    const other = wb.service.createProject({ title: 'Elsewhere' }, 'human:local')
    const moved = wb.service.updateWorkItem({
      id: item.id, expectedRevision: closed.revision, patch: { projectId: other.id },
    })
    assert.equal(moved.projectId, other.id)

    // Undoing a completion is a decision: nobody without a name, and no
    // agent, makes it.
    const notAPerson = (error) => error.code === 'FORBIDDEN'
    assert.throws(() => wb.service.reopenWorkItem({ id: item.id, expectedRevision: moved.revision }), notAPerson)
    assert.throws(
      () => wb.service.reopenWorkItem({ id: item.id, expectedRevision: moved.revision }, 'agent:model'),
      notAPerson,
    )
    const reopened = wb.service.reopenWorkItem({
      id: item.id, expectedRevision: moved.revision, reason: 'a wording fix',
    }, 'human:local')
    assert.equal(reopened.status, 'awaiting_review')
    const edited = wb.service.updateWorkItem({
      id: item.id, expectedRevision: reopened.revision, patch: { title: 'Renamed' },
    })
    assert.equal(edited.title, 'Renamed')
  } finally {
    wb.close()
  }
})
