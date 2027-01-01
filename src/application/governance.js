import { createHash } from 'node:crypto'
import { conflict, forbidden, notFound, validation } from '../domain/errors.js'
import { nowIso } from '../domain/ids.js'
import { riskLevelFor } from '../domain/workflow.js'
import { DEFAULT_MAX_TOOL_CALLS, canonicalPolicy, policyVersion as policyVersionOf } from './policy.js'

const VERIFICATION_STATUSES = ['passed', 'failed', 'inconclusive', 'skipped']
/**
 * The closed set of actions an approval can authorise. A stage declares which
 * of these it pauses for; an approval for anything else could never be
 * executed (no grant carries the capability), so it is refused at the request.
 */
const PROTECTED_ACTIONS = Object.freeze(['publish', 'announce'])
const PROTECTED = PROTECTED_ACTIONS

/** Stable JSON: key order must not change an approval's identity. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function hashAction(action) {
  return createHash('sha256').update(canonicalJson({ type: action.type, params: action.params ?? {} })).digest('hex')
}

const isHuman = (actor) => typeof actor === 'string' && actor.startsWith('human:')

/**
 * Governance: grants, approvals, verification records.
 *
 * The rules that matter here are refusal rules — an agent may request and may
 * produce evidence, but only a human decision can authorise a protected action,
 * and only a human verdict can mark a criterion passed.
 */
export function createGovernance({ db, ro, appendEvent, transaction, executionPolicyFor = () => null }) {
  function activeGrant(workItemId, capability) {
    const grants = ro.activeGrantsForItem(workItemId)
    return grants.find((grant) => grant.capabilities.includes(capability)) ?? null
  }

  return {
    canonicalJson,
    hashAction,

    createGrant({ workItem, assignment, stage, actor, policy }) {
      // The grant carries the exact effective policy this stage runs under:
      // a content hash for quick comparison and the full snapshot for audit.
      const effective = policy ?? executionPolicyFor(workItem) ?? null
      const version = effective === null ? 'v1' : policyVersionOf(effective)
      const grant = ro.createGrant({
        workItemId: workItem.id,
        assignmentId: assignment.id,
        policyVersion: version,
        policy: effective === null ? {} : canonicalPolicy(effective),
        scope: [...(workItem.scope ?? [])],
        capabilities: [...(stage.capabilities ?? [])],
        // The tool-call ceiling comes from the effective policy: the
        // workspace's, lowered by the project when it names one.
        budget: {
          maxAttempts: 3,
          maxToolCalls: Number.isInteger(effective?.maxToolCalls) ? effective.maxToolCalls : DEFAULT_MAX_TOOL_CALLS,
        },
        riskLevel: riskLevelFor(stage.capabilities ?? []),
      })
      appendEvent({
        aggregateType: 'work_item',
        aggregateId: workItem.id,
        type: 'grant.created',
        payload: {
          grantId: grant.id,
          assignmentId: assignment.id,
          capabilities: grant.capabilities,
          riskLevel: grant.riskLevel,
          policyVersion: grant.policyVersion,
        },
        actor: actor ?? 'system:runs',
      })
      return grant
    },

    revokeGrantsForAssignment(assignmentId, by = 'system:runs') {
      ro.revokeGrantsForAssignment(assignmentId, by)
    },

    requestApproval({ workItemId, action, summary, requestedBy = 'runtime:local', ttlMinutes = 60 }, actor, options = {}) {
      if (action === null || typeof action !== 'object' || typeof action.type !== 'string') {
        validation('action.type is required', { field: 'action' })
      }
      if (!PROTECTED.includes(action.type)) {
        validation(`action.type must be one of: ${PROTECTED.join(', ')}`, {
          field: 'action.type', actionType: action.type,
        })
      }
      const run = () => {
        const hash = hashAction(action)
        const expiresAt = Number.isFinite(Number(ttlMinutes))
          ? new Date(Date.now() + Number(ttlMinutes) * 60_000).toISOString()
          : null
        const approval = ro.createApproval({
          workItemId,
          actionType: action.type,
          actionHash: hash,
          payload: action.params ?? {},
          summary: typeof summary === 'string' && summary.length > 0
            ? summary
            : `Approve ${action.type}`,
          requestedBy,
          expiresAt,
        })
        appendEvent({
          aggregateType: 'work_item',
          aggregateId: workItemId,
          type: 'approval.requested',
          payload: { approvalId: approval.id, actionType: action.type, actionHash: hash },
          actor: actor ?? requestedBy,
        })
        return approval
      }
      return options.inTransaction === true ? run() : transaction(db, run)
    },

    decideApproval({ id, decision, note }, actor) {
      const approval = ro.getApproval(id)
      if (approval === null) notFound('approval', id)
      if (decision !== 'approved' && decision !== 'rejected') {
        validation('decision must be "approved" or "rejected"', { field: 'decision' })
      }
      if (!isHuman(actor)) {
        forbidden('only a human actor may decide an approval', { actor })
      }
      if (approval.status !== 'pending') {
        conflict('approval is already decided', { status: approval.status, approvalId: id })
      }
      if (approval.expiresAt !== null && Date.parse(approval.expiresAt) <= Date.now()) {
        // Commit the expiry, then refuse: throwing inside the transaction would
        // roll the status change back and leave the request pending forever.
        transaction(db, () => {
          ro.decideApproval(id, { status: 'expired', decidedBy: actor, note: 'expired before decision' })
          appendEvent({
            aggregateType: 'work_item',
            aggregateId: approval.workItemId,
            type: 'approval.expired',
            payload: { approvalId: id },
            actor,
          })
        })
        conflict('approval has expired', { approvalId: id, expiresAt: approval.expiresAt })
      }

      return transaction(db, () => {
        const recomputed = hashAction({ type: approval.actionType, params: approval.payload })
        if (recomputed !== approval.actionHash) {
          conflict('approved action payload no longer matches its hash', {
            approvalId: id, actionChanged: true,
          })
        }
        const decided = ro.decideApproval(id, { status: decision, decidedBy: actor, note })
        if (decided === null) conflict('approval is already decided', { approvalId: id })
        appendEvent({
          aggregateType: 'work_item',
          aggregateId: approval.workItemId,
          type: 'approval.decided',
          payload: { approvalId: id, decision, actionType: approval.actionType },
          actor,
        })
        return decided
      })
    },

    executeApprovedAction({ id }, actor) {
      const approval = ro.getApproval(id)
      if (approval === null) notFound('approval', id)
      if (approval.status !== 'approved') {
        conflict('approval is not in an approved state', { status: approval.status, approvalId: id })
      }
      if (approval.consumedAt !== null) {
        conflict('approved action was already executed', { approvalId: id, consumedAt: approval.consumedAt })
      }
      if (approval.expiresAt !== null && Date.parse(approval.expiresAt) <= Date.now()) {
        conflict('approval has expired', { approvalId: id, expiresAt: approval.expiresAt })
      }
      if (hashAction({ type: approval.actionType, params: approval.payload }) !== approval.actionHash) {
        conflict('approved action payload no longer matches its hash', { approvalId: id, actionChanged: true })
      }
      const grant = approval.workItemId === null ? null : activeGrant(approval.workItemId, approval.actionType)
      if (grant === null) {
        forbidden('no live execution grant covers this action', {
          workItemId: approval.workItemId, capability: approval.actionType,
        })
      }

      return transaction(db, () => {
        const consumed = ro.consumeApproval(id)
        if (consumed === null) conflict('approved action was already executed', { approvalId: id })
        const artifact = ro.createArtifact({
          workItemId: approval.workItemId,
          assignmentId: grant.assignmentId,
          uri: `workbench://approval/${approval.id}/${approval.actionType}`,
          hash: approval.actionHash,
          mime: 'application/json',
          size: canonicalJson(approval.payload).length,
        })
        appendEvent({
          aggregateType: 'work_item',
          aggregateId: approval.workItemId,
          type: 'approval.executed',
          payload: {
            approvalId: id,
            actionType: approval.actionType,
            grantId: grant.id,
            artifactId: artifact.id,
          },
          actor: actor ?? 'system:governance',
        })
        return { approval: consumed, artifact, grant }
      })
    },

    recordVerificationRun(input, actor, options = {}) {
      const workItemId = String(input.workItemId ?? '')
      if (workItemId.length === 0) validation('workItemId is required', { field: 'workItemId' })
      const status = input.status
      if (!VERIFICATION_STATUSES.includes(status)) {
        validation(`status must be one of: ${VERIFICATION_STATUSES.join(', ')}`, { field: 'status' })
      }
      const verifier = typeof input.verifier === 'string' && input.verifier.length > 0
        ? input.verifier
        : (isHuman(actor) ? actor : 'agent:unknown')
      const human = isHuman(verifier)
      // A model may collect evidence; it may not certify its own work.
      const recorded = !human && status === 'passed' ? 'inconclusive' : status
      const apply = () => {
        const run = ro.createVerificationRun({
          workItemId,
          criterionId: input.criterionId ?? null,
          status: recorded,
          summary: !human && status === 'passed'
            ? 'agent self-verification is recorded as evidence only'
            : (input.summary ?? null),
          evidence: Array.isArray(input.evidence) ? input.evidence : [],
          verifier,
          createdBy: actor ?? verifier,
        })
        // A caller that already appends its own transition event can suppress
        // this one: `verifyCriterion` writes `work_item.criterion_verified`, and
        // emitting both put the same verdict in the activity feed twice.
        if (options.skipEvent !== true) appendEvent({
          aggregateType: 'work_item',
          aggregateId: workItemId,
          type: 'verification.recorded',
          payload: {
            verificationId: run.id,
            criterionId: run.criterionId,
            status: recorded,
            requested: status,
            verifier,
          },
          actor: actor ?? verifier,
        })
        return { verification: run, downgraded: recorded !== status }
      }
      return options.inTransaction === true ? apply() : transaction(db, apply)
    },

    activeGrant,
    PROTECTED_ACTIONS: PROTECTED,
  }
}
