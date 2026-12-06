import test from 'node:test'
import assert from 'node:assert/strict'
import {
  InvalidTransitionError,
  WORK_ITEM_STATUSES,
  assertTransition,
  canTransition,
  completionGate,
  isStatus,
  nextStatuses,
} from '../src/domain/state-machine.js'

test('every declared status has a transition row', () => {
  for (const status of WORK_ITEM_STATUSES) {
    assert.ok(Array.isArray(nextStatuses(status)), `missing row for ${status}`)
    assert.equal(isStatus(status), true)
  }
  assert.equal(isStatus('done'), false)
})

test('happy path is walkable end to end', () => {
  const path = ['draft', 'ready', 'queued', 'in_progress', 'awaiting_review', 'completed', 'archived']
  for (let i = 0; i < path.length - 1; i += 1) {
    assert.equal(canTransition(path[i], path[i + 1]), true, `${path[i]} -> ${path[i + 1]}`)
    assertTransition(path[i], path[i + 1])
  }
})

test('illegal transitions are refused with a typed error', () => {
  assert.equal(canTransition('draft', 'completed'), false)
  assert.throws(() => assertTransition('draft', 'completed'), InvalidTransitionError)
  assert.throws(() => assertTransition('completed', 'in_progress'), (error) => {
    assert.equal(error.code, 'INVALID_TRANSITION')
    assert.equal(error.from, 'completed')
    assert.equal(error.to, 'in_progress')
    return true
  })
  assert.equal(canTransition('archived', 'draft'), false)
})

test('unknown target status is a validation-class error, not a transition error', () => {
  assert.throws(() => assertTransition('draft', 'done'), (error) => {
    assert.equal(error.code, 'INVALID_STATUS')
    return true
  })
})

test('completion gate requires every required criterion to be passed', () => {
  const criteria = [
    { description: 'tests pass', required: true, status: 'passed', verifiedBy: 'human:local' },
    { description: 'docs updated', required: true, status: 'pending' },
    { description: 'nice to have', required: false, status: 'failed' },
  ]
  const gate = completionGate({ acceptanceCriteria: criteria })
  assert.equal(gate.ok, false)
  assert.deepEqual(gate.unmet.map((entry) => entry.index), [1])

  criteria[1].status = 'passed'
  criteria[1].verifiedBy = 'human:local'
  assert.equal(completionGate({ acceptanceCriteria: criteria }).ok, true)
})

test('a passed criterion only opens the gate when a human recorded it', () => {
  for (const verifiedBy of [undefined, null, 'system:auto-review', 'agent:reviewer', '']) {
    const gate = completionGate({
      acceptanceCriteria: [{ description: 'tests pass', required: true, status: 'passed', verifiedBy }],
    })
    assert.equal(gate.ok, false, String(verifiedBy))
    assert.deepEqual(gate.unmet, [
      { index: 0, description: 'tests pass', status: 'passed', reason: 'not_verified_by_a_human' },
    ])
  }
})

test('a task with no required criteria cannot complete (no vacuous truth)', () => {
  assert.deepEqual(completionGate({ acceptanceCriteria: [] }), {
    ok: false,
    unmet: [],
    reason: 'no_acceptance_criteria',
  })
  assert.equal(completionGate({
    acceptanceCriteria: [{ description: 'optional', required: false, status: 'passed' }],
  }).reason, 'no_acceptance_criteria')
})
