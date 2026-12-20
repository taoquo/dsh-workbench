/**
 * Agent runtime port.
 *
 * The workbench owns assignments and their evidence; a runtime adapter owns the
 * actual execution. Adapters may only emit events through `emit` — they never
 * write WorkItem status. That keeps "session ended" and "task completed"
 * separate facts (invariant 10).
 *
 * An adapter is one object:
 *
 *   name             string          what a run's events and receipts call it
 *   available        boolean         may a dispatch start on it right now?
 *   reason           string | null   why not, when it may not
 *   startAssignment  (input) → { sessionId }                 required
 *   cancel           (assignmentId) → boolean                 required
 *   pending          () → assignmentId[]                      required
 *   steer?           (assignmentId, text) → { delivered, reason }
 *   interrupt?       (assignmentId, text) → Promise<{ delivered, reason, mode }>
 *   draftBrief?      ({ brief, timeoutMs }) → Promise<{ brief, type? }>
 *   draftCriteria?   ({ brief, timeoutMs }) → Promise<{ criteria }>
 *   reviewReport?    ({ workItem, criteria, report, diff, timeoutMs }) → Promise<…>
 *   host?            object          what the host exposes, for `/queries/runtime`
 *
 * `startAssignment` is given `{ assignment, workItem, stage, priorStages,
 * priorWork, attachments, commands, context, emit }` and returns the session id
 * it opened. `cancel` returns false when the adapter held nothing under that
 * id. `pending` is what it still holds: a finished or paused assignment is not
 * in it, which is what boot recovery reads to tell a lost stage from a live one.
 *
 * Event shapes:
 *   assignment.progress          { assignmentId, message, percent? }
 *   assignment.activity          { assignmentId, payload: { entries: [{ kind, payload }] } }
 *   assignment.artifact          { assignmentId, artifact: { uri, mime, body } }
 *   assignment.approval_requested{ assignmentId, action: { type, params }, summary }
 *   assignment.completed         { assignmentId, report }
 *   assignment.failed            { assignmentId, error }
 */

import { WorkbenchError } from '../domain/errors.js'

/** The methods an adapter must have, and the ones it may have. */
export const RUNTIME_ADAPTER_METHODS = Object.freeze({
  required: Object.freeze(['startAssignment', 'cancel', 'pending']),
  optional: Object.freeze(['steer', 'interrupt', 'draftBrief', 'draftCriteria', 'reviewReport']),
})

/**
 * What is wrong with this adapter, or an empty list when it can be registered.
 * Registration is where an incomplete adapter has to stop: the application
 * calls `cancel` and `pending` on whatever it is handed, and an adapter that
 * only half exists would fail in the middle of a run instead of here.
 */
export function adapterProblems(adapter) {
  if (adapter === null || typeof adapter !== 'object') return ['an adapter must be an object']
  const problems = []
  if (typeof adapter.name !== 'string' || adapter.name.trim() === '') {
    problems.push('name must be a non-empty string')
  }
  for (const method of RUNTIME_ADAPTER_METHODS.required) {
    if (typeof adapter[method] !== 'function') problems.push(`${method} must be a function`)
  }
  for (const method of RUNTIME_ADAPTER_METHODS.optional) {
    if (adapter[method] !== undefined && typeof adapter[method] !== 'function') {
      problems.push(`${method} must be a function when it is present`)
    }
  }
  if (adapter.available !== undefined && typeof adapter.available !== 'boolean') {
    problems.push('available must be true or false when it is present')
  }
  if (adapter.reason !== undefined && adapter.reason !== null && typeof adapter.reason !== 'string') {
    problems.push('reason must be a string or null when it is present')
  }
  if (adapter.host !== undefined && (adapter.host === null || typeof adapter.host !== 'object')) {
    problems.push('host must be an object when it is present')
  }
  return problems
}

/**
 * The adapters a deployment has, and the one it is configured to use. The
 * application is handed one of these; it never imports an adapter itself.
 *
 * Selection never substitutes one adapter for another. The local runtime is a
 * deterministic simulator — a test double, not a fallback: a deployment
 * configured for `dsh` whose host cannot create agents must be told so, not
 * have its work "done" by a simulator that produces a report no one can review.
 */
export function createRuntimeRegistry({ warn = () => {}, preferred = 'local' } = {}) {
  const adapters = new Map()
  // Selection runs on every dispatch, so an unavailable adapter would repeat
  // the same warning forever. Say it once per name.
  const warned = new Set()

  return {
    /** Throws a TypeError naming everything that is wrong with the adapter. */
    register(adapter) {
      const problems = adapterProblems(adapter)
      if (problems.length > 0) {
        const name = adapter !== null && typeof adapter === 'object' && typeof adapter.name === 'string'
          ? JSON.stringify(adapter.name)
          : 'without a name'
        throw new TypeError(`runtime adapter ${name} cannot be registered: ${problems.join('; ')}`)
      }
      adapters.set(adapter.name, adapter)
    },

    get(name) {
      return adapters.get(name) ?? null
    },

    /**
     * The named adapter as it is right now. Never throws, so a caller that
     * only reads — runtime info, boot recovery, shutdown — can ask even when
     * the deployment cannot run anything.
     */
    resolve(name = preferred) {
      const adapter = adapters.get(name) ?? null
      if (adapter === null) {
        return {
          name,
          adapter: null,
          available: false,
          reason: adapters.size === 0 ? 'no runtime adapter is registered' : `"${name}" is not registered`,
        }
      }
      const available = adapter.available !== false
      return {
        name,
        adapter,
        available,
        reason: available
          ? null
          : (typeof adapter.reason === 'string' && adapter.reason !== '' ? adapter.reason : 'the adapter says it is unavailable'),
      }
    },

    /**
     * The adapter a dispatch runs on: the configured one, or a refusal. The
     * refusal is a CONFLICT carrying `runtime_unavailable`, so the dispatcher
     * skips the message instead of retrying a start that cannot succeed.
     */
    select(name = preferred) {
      const status = this.resolve(name)
      if (status.adapter === null && adapters.size === 0) throw new Error('no runtime adapter is registered')
      if (!status.available) {
        if (!warned.has(name)) {
          warned.add(name)
          warn(`runtime "${name}" is unavailable (${status.reason}); no run starts on another adapter`)
        }
        throw new WorkbenchError(
          'CONFLICT',
          `the configured runtime "${name}" is unavailable: ${status.reason}`,
          { reason: 'runtime_unavailable', runtime: name, detail: status.reason },
        )
      }
      return status.adapter
    },

    list() {
      return [...adapters.values()].map((adapter) => ({
        name: adapter.name,
        available: adapter.available !== false,
        reason: adapter.reason ?? null,
      }))
    },
  }
}
