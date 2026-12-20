/**
 * The human gates: asking for an approval, deciding it, executing what was
 * approved, and recording a verification.
 *
 * The rules themselves are in `governance.js`; this module is the command
 * surface over them, and it refuses anything that is not a person deciding.
 */

import { requireId } from '../validators.js'

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createGovernanceCommands(ctx) {
  const { actorOf, assertWritable } = ctx

  return {
    requestApproval(input = {}, actor) {
      assertWritable()
      return ctx.governance.requestApproval(input, actorOf(actor))
    },

    decideApproval(input = {}, actor) {
      assertWritable()
      const result = ctx.governance.decideApproval({ ...input, id: requireId(input.id) }, actorOf(actor))
      if (result.status === 'approved' && input.execute === true) {
        const executed = ctx.governance.executeApprovedAction({ id: result.id }, actorOf(actor))
        const resume = ctx.runs.resumeAfterApproval(executed.approval, actorOf(actor))
        return {
          approval: executed.approval,
          artifact: executed.artifact,
          resumed: resume.skipped !== true,
          resume,
        }
      }
      if (result.status === 'rejected') {
        // A rejection is a decision, not a pause: the stage that asked for the
        // action fails with it, so the run does not wait for someone to
        // cancel it by hand.
        const failure = ctx.runs.failAfterRejection(result, actorOf(actor))
        return { approval: result, resumed: false, failure }
      }
      return { approval: result, resumed: false }
    },

    executeApprovedAction(input = {}, actor) {
      assertWritable()
      const result = ctx.governance.executeApprovedAction({ ...input, id: requireId(input.id) }, actorOf(actor))
      const resumed = ctx.runs.resumeAfterApproval(result.approval, actorOf(actor))
      return { ...result, resumed }
    },

    recordVerification(input = {}, actor) {
      assertWritable()
      return ctx.governance.recordVerificationRun(input, actorOf(actor))
    }
  }
}
