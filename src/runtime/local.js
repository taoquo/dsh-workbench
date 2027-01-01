import { nowIso } from '../domain/ids.js'
import { sessionStartEntries } from '../application/activity.js'

/**
 * Local runtime: a deterministic in-process worker.
 *
 * It exists so the whole assignment path — dispatch, stage advance, artifact,
 * approval pause, verification records — can be exercised without a model or a
 * network. It does not pretend to think: the report restates the stage it was
 * given. With `stepMs: 0` every event is emitted synchronously, which is what
 * the tests use; the default spacing makes progress visible in the UI.
 *
 * It holds an assignment only while its stage is in flight. A stage that
 * completed, or paused for a person to approve something, is released at once:
 * `pending()` is what boot recovery reads to tell a lost stage from a live one,
 * and a finished stage that still answered "held" would be a stage nobody can
 * replace.
 */
export function createLocalRuntime({ stepMs = 600 } = {}) {
  const sessions = new Map()
  let counter = 0

  function emitProgress(emit, assignmentId, stage, message, percent) {
    emit({
      type: 'assignment.progress',
      assignmentId,
      payload: { message: `${stage.title}: ${message}`, percent },
    })
  }

  function runStage({ assignment, workItem, stage, emit }) {
    const entry = sessions.get(assignment.id)
    if (entry === undefined || entry.canceled) return
    if (Array.isArray(stage.protectedActions) && stage.protectedActions.length > 0) {
      const type = stage.protectedActions[0]
      emitProgress(emit, assignment.id, stage, `waiting for approval to ${type}`, 60)
      emit({
        type: 'assignment.approval_requested',
        assignmentId: assignment.id,
        payload: {
          action: {
            type,
            params: {
              workItemId: workItem.id,
              stageId: stage.id,
              objective: stage.objective,
            },
          },
          summary: `${stage.title}: ${type} "${workItem.title}"`,
        },
      })
      return
    }
    emitProgress(emit, assignment.id, stage, 'work complete', 100)
    emit({
      type: 'assignment.completed',
      assignmentId: assignment.id,
      payload: {
        report: {
          stageId: stage.id,
          stageTitle: stage.title,
          agentProfile: stage.agentProfile,
          objective: stage.objective,
          summary: `Local runtime completed "${stage.title}" for work item ${workItem.id}.`,
          // A gate stage's answer has to end with a verdict line, or the run
          // stops at the gate. The simulator judges nothing: its line says
          // the mechanics passed, which is all an offline run can say.
          ...(stage.gate === true
            ? { content: `Local runtime completed "${stage.title}".\n判定：通过` }
            : {}),
          evidence: [
            `stage: ${stage.id}`,
            `objective: ${stage.objective}`,
            `capabilities: ${(stage.capabilities ?? []).join(', ') || 'none'}`,
          ],
          runtime: 'local',
          finishedAt: nowIso(),
        },
      },
    })
  }

  /**
   * The stage ended — it completed, or it paused for a person — so the
   * assignment is not held any more. Only this stage's own record is removed:
   * a later stage may already have taken the id.
   */
  function release(assignmentId, entry) {
    if (sessions.get(assignmentId) === entry) sessions.delete(assignmentId)
  }

  return {
    name: 'local',
    available: true,
    reason: null,

    startAssignment({ assignment, workItem, stage, emit }) {
      const sessionId = `local_${++counter}`
      const entry = { canceled: false, sessionId, timers: [] }
      sessions.set(assignment.id, entry)

      // The stream starts the same way on every runtime: a session exists and
      // a brief was prepared for it. A stage that pauses for an approval has
      // no session to open, and gets the same two entries before it pauses.
      emit({
        type: 'assignment.activity',
        assignmentId: assignment.id,
        payload: {
          entries: sessionStartEntries({
            sessionId,
            runtime: 'local',
            brief: typeof workItem?.objective === 'string' ? workItem.objective : '',
          }),
        },
      })

      // A stage that pauses for a person never starts work: its stream is the
      // same on every runtime — the session, the brief, the wait.
      const pauses = Array.isArray(stage.protectedActions) && stage.protectedActions.length > 0
      if (stepMs <= 0) {
        if (!pauses) emitProgress(emit, assignment.id, stage, 'started', 10)
        try {
          runStage({ assignment, workItem, stage, emit })
        } finally {
          release(assignment.id, entry)
        }
        return { sessionId }
      }

      if (!pauses) {
        entry.timers.push(setTimeout(() => {
          emitProgress(emit, assignment.id, stage, 'started', 10)
        }, Math.round(stepMs / 3)))
      }
      entry.timers.push(setTimeout(() => {
        try {
          runStage({ assignment, workItem, stage, emit })
        } finally {
          release(assignment.id, entry)
        }
      }, stepMs))
      return { sessionId }
    },

    /**
     * The simulator has nothing to judge with. Say so instead of inventing a
     * verdict: every criterion comes back inconclusive, which is exactly what
     * "no reviewer ran" means.
     */
    async reviewReport({ criteria }) {
      return {
        summary: '本地模拟器不提供自动审核。',
        verdicts: (criteria ?? []).map((criterion) => ({
          criterionId: criterion.id,
          status: 'inconclusive',
          reason: 'local simulator cannot review a deliverable',
        })),
        runtime: 'local',
        model: null,
      }
    },

    /** Stop future events for this assignment. Returns false when it was already done. */
    cancel(assignmentId) {
      const entry = sessions.get(assignmentId)
      if (entry === undefined) return false
      entry.canceled = true
      for (const timer of entry.timers) clearTimeout(timer)
      sessions.delete(assignmentId)
      return true
    },

    /** Test/diagnostic helper: assignments this runtime still holds. */
    pending() {
      return [...sessions.keys()]
    },
  }
}
