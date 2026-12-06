import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench } from './fixtures.js'
import { WORK_ITEM_STATUSES, nextStatuses } from '../src/domain/state-machine.js'

/** Deterministic PRNG so a failure is reproducible from the printed seed. */
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ALLOWED_ERROR_CODES = new Set(['CONFLICT', 'VALIDATION', 'NOT_FOUND', 'FORBIDDEN'])

/** The shortest legal status path, or null when the target is unreachable. */
function shortestPath(from, to) {
  if (from === to) return []
  const seen = new Set([from])
  const queue = [[from]]
  while (queue.length > 0) {
    const path = queue.shift()
    for (const next of nextStatuses(path.at(-1))) {
      if (next === to) return [...path.slice(1), next]
      if (seen.has(next)) continue
      seen.add(next)
      queue.push([...path, next])
    }
  }
  return null
}

test('random command sequences cannot break the store invariants', () => {
  const SEED = 20261117
  const STEPS = 160
  /** The scripted close runs at these steps; the rest of the walk is random. */
  const CLOSE_AT = new Set([0, 40, 80, 120])

  withWorkbench(({ service, db, drain }) => {
    const random = mulberry32(SEED)
    const pick = (list) => list[Math.floor(random() * list.length)]

    const item = service.createWorkItem({
      title: 'Random walk target',
      objective: 'Survive arbitrary commands',
      type: 'engineering',
      acceptanceCriteria: ['one', 'two'],
      status: 'ready',
    })
    const id = item.id
    let previousRevision = item.revision
    const log = []
    let completedSteps = 0
    let previousStatus = item.status

    const detailOf = () => service.getWorkItem(id)
    const primaryOf = (detail) => detail.artifacts.find((artifact) => artifact.role === 'primary')

    /**
     * Drive the task to `completed` the way a person would: let the run finish,
     * accept its primary deliverable, pass every required criterion, close. Every
     * call is a refusal-tolerant step, so a state the walk cannot leave is
     * recorded rather than thrown.
     */
    function closeTask() {
      const notes = []
      const attempt = (label, fn) => {
        try {
          fn()
          notes.push(label)
        } catch (error) {
          assert.ok(
            ALLOWED_ERROR_CODES.has(error.code),
            `close ${label} (seed ${SEED}) raised ${error.name}: ${error.message}`,
          )
          notes.push(`${label} -> ${error.code}`)
        }
      }
      for (let round = 0; round < 8; round += 1) {
        const detail = detailOf()
        if (detail.workItem.status === 'completed') break
        // A queued or running stage is what produces the deliverable a person
        // accepts, so the outbox settles before anything is judged.
        drain(30)
        const primary = primaryOf(detailOf())
        if (primary !== undefined && primary.reviewStatus !== 'accepted') {
          attempt(`accept:${primary.id}`, () => service.acceptDeliverable({ id: primary.id }, 'human:local'))
        }
        for (const criterion of detailOf().workItem.acceptanceCriteria.filter((entry) => entry.required !== false)) {
          if (criterion.status === 'passed') continue
          attempt(`verify:${criterion.id}:passed`, () => service.verifyCriterion({
            id,
            criterionId: criterion.id,
            status: 'passed',
            note: 'closed by the walk',
            expectedRevision: detailOf().workItem.revision,
          }, 'human:local'))
        }
        const current = detailOf().workItem
        const path = shortestPath(current.status, 'completed')
        if (path === null) {
          notes.push(`no path from ${current.status}`)
          break
        }
        attempt(`transition:${path[0]}`, () => service.transition({
          id, to: path[0], expectedRevision: detailOf().workItem.revision, reason: 'close',
        }, 'human:local'))
      }
      return notes
    }

    for (let step = 0; step < STEPS; step += 1) {
      const current = detailOf().workItem
      const operation = CLOSE_AT.has(step)
        ? 'close'
        : pick(['transition', 'transition', 'verify', 'accept', 'accept', 'start', 'cancel', 'dispatch', 'recover', 'reopen'])
      let action = operation

      try {
        if (operation === 'transition') {
          const to = pick(WORK_ITEM_STATUSES)
          const revision = random() < 0.15 ? current.revision - 1 : current.revision
          action = `transition:${to}@${revision}`
          service.transition({ id, to, expectedRevision: revision, reason: `step ${step}` }, 'human:local')
        } else if (operation === 'verify') {
          const criterion = pick(current.acceptanceCriteria)
          const status = pick(['passed', 'failed', 'inconclusive', 'skipped'])
          action = `verify:${criterion.id}:${status}`
          service.verifyCriterion({
            id, criterionId: criterion.id, status, note: `step ${step}`,
            expectedRevision: current.revision,
          }, 'human:local')
        } else if (operation === 'accept') {
          const primary = primaryOf(detailOf())
          if (primary === undefined || primary.reviewStatus === 'accepted') {
            action = 'accept:none'
          } else {
            action = `accept:${primary.id}`
            service.acceptDeliverable({ id: primary.id, note: `step ${step}` }, 'human:local')
          }
        } else if (operation === 'start') {
          action = 'start'
          service.startRun({ workItemId: id }, 'human:local')
        } else if (operation === 'cancel') {
          const run = detailOf().runs.find((entry) => entry.status === 'running'
            || entry.status === 'waiting_approval')
          if (run !== undefined) {
            action = `cancel:${run.id}`
            service.cancelRun({ runId: run.id }, 'human:local')
          }
        } else if (operation === 'dispatch') {
          action = 'dispatch'
          drain(6)
        } else if (operation === 'reopen') {
          action = 'reopen'
          service.reopenWorkItem({ id, expectedRevision: current.revision, reason: `step ${step}` }, 'human:local')
        } else if (operation === 'close') {
          action = `close[${closeTask().join(', ')}]`
        } else {
          action = 'recover'
          service.recover({ staleMs: 0 })
        }
      } catch (error) {
        // Refusals are expected; anything else is a defect.
        assert.ok(
          ALLOWED_ERROR_CODES.has(error.code),
          `step ${step} (${action}, seed ${SEED}) raised ${error.name}: ${error.message}`,
        )
        action = `${action} -> ${error.code}`
      }

      const detail = detailOf()
      const fresh = detail.workItem
      const enteredCompleted = fresh.status === 'completed' && previousStatus !== 'completed'
      previousStatus = fresh.status
      log.push(`${step} ${action} => ${fresh.status}@${fresh.revision}`)
      if (fresh.status === 'completed') completedSteps += 1

      try {
      // 1. Entering `completed` needs a human-verified pass on every required
      // criterion and an accepted primary deliverable. (A closed task refuses
      // verdicts altogether, so the rubric cannot drift after the gate passed.)
      if (enteredCompleted) {
        for (const criterion of fresh.acceptanceCriteria.filter((entry) => entry.required)) {
          assert.equal(
            criterion.status, 'passed',
            `step ${step}: completed with unverified criterion ${criterion.id}`,
          )
          assert.match(criterion.verifiedBy ?? '', /^human:/, `step ${step}: non-human verdict`)
        }
        // …and its primary deliverable, when it has one, was accepted.
        const primary = primaryOf(detail)
        if (primary !== undefined) {
          assert.equal(
            primary.reviewStatus, 'accepted',
            `step ${step}: completed with an unaccepted primary deliverable ${primary.id}`,
          )
        }
      }

      // 2. Revision only ever moves forward.
      assert.ok(fresh.revision >= previousRevision, `step ${step}: revision went backwards`)
      previousRevision = fresh.revision

      // 3. The active run pointer always names a run of this task that is live.
      if (fresh.activeWorkflowRunId !== null) {
        const run = detail.runs.find((entry) => entry.id === fresh.activeWorkflowRunId)
        assert.ok(run, `step ${step}: activeWorkflowRunId points at another task's run`)
        assert.ok(
          ['running', 'waiting_approval'].includes(run.status),
          `step ${step}: activeWorkflowRunId points at a ${run.status} run`,
        )
      }

      // 4. Statuses stay inside the declared machine.
      assert.ok(WORK_ITEM_STATUSES.includes(fresh.status), `step ${step}: unknown status ${fresh.status}`)
      } catch (error) {
        // A seed is only reproducible if the steps that led to the failure are
        // in the message.
        throw new Error(
          `${error.message}\nlast steps (seed ${SEED}):\n${log.slice(-12).join('\n')}`,
          { cause: error },
        )
      }
    }

    // The completion gate is only a tested invariant if the walk actually gets
    // there; without an accept-deliverable action it never did.
    assert.ok(completedSteps > 0, `the walk never reached completed (seed ${SEED})`)

    // 5. The outbox accounts for every row it holds.
    const counts = service.overview().outbox
    assert.equal(
      counts.pending + counts.dispatched + counts.skipped + counts.failed,
      counts.total,
      'outbox statuses do not add up',
    )
    const duplicates = db.prepare(
      `SELECT idempotency_key, COUNT(*) AS n FROM outbox_message
       GROUP BY idempotency_key HAVING n > 1`,
    ).all()
    assert.deepEqual(duplicates, [], 'idempotency keys must be unique')

    // 6. Every run belongs to this task and every assignment to its run.
    const orphans = db.prepare(
      `SELECT a.id FROM assignment a
       LEFT JOIN workflow_run r ON r.id = a.workflow_run_id
       WHERE r.id IS NULL`,
    ).all()
    assert.deepEqual(orphans, [])

    if (process.env.WORKBENCH_TRACE === '1') console.log(log.join('\n'))
  })
})

test('the completion gate needs both halves, whichever command lands last', () => {
  withWorkbench(({ service, drain }) => {
    const item = service.createWorkItem({
      title: 'Gate halves',
      objective: 'The rubric and the delivery both have to be decided',
      type: 'engineering',
      acceptanceCriteria: ['one', 'two'],
      status: 'ready',
    })
    const id = item.id
    const detail = () => service.getWorkItem(id)

    service.transition({ id, to: 'queued', expectedRevision: item.revision }, 'human:local')
    drain(30)
    assert.equal(detail().workItem.status, 'awaiting_review')
    const primary = detail().artifacts.find((artifact) => artifact.role === 'primary')
    assert.ok(primary, 'the run produced a primary deliverable')

    // Half one alone: the rubric passes, the delivery is not accepted.
    let revision = detail().workItem.revision
    for (const criterion of detail().workItem.acceptanceCriteria) {
      revision = service.verifyCriterion({
        id, criterionId: criterion.id, status: 'passed', note: 'evidence', expectedRevision: revision,
      }, 'human:local').revision
    }
    assert.throws(
      () => service.transition({ id, to: 'completed', expectedRevision: revision }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details?.reason === 'deliverable_not_accepted',
    )

    // The other half lands last and closes the task in the same command.
    const accepted = service.acceptDeliverable({ id: primary.id }, 'human:local')
    assert.equal(accepted.completed, true)
    assert.equal(detail().workItem.status, 'completed')
  })
})
