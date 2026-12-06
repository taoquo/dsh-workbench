/**
 * Steering and interrupting a running assignment: two delivery attempts with
 * an outcome, so a queued instruction can say why it did not arrive now.
 */
/**
 * Steering is a delivery attempt with an outcome, not a boolean. Adapters may
 * answer `true`/`false` (older ones) or `{delivered, reason}`; both become a
 * namespaced reason so a queued instruction can say why it did not arrive now.
 */
export function attemptSteer(adapter, assignmentId, text) {
  if (adapter === null || adapter === undefined || typeof adapter.steer !== 'function') {
    return { delivered: false, reason: 'steer.runtime_unsupported' }
  }
  try {
    const result = adapter.steer(assignmentId, text)
    if (result === true) return { delivered: true, reason: null }
    if (result !== null && typeof result === 'object') {
      return result.delivered === true
        ? { delivered: true, reason: null }
        : {
            delivered: false,
            reason: typeof result.reason === 'string' && result.reason !== ''
              ? result.reason
              : 'steer.host_rejected',
          }
    }
    return { delivered: false, reason: 'steer.host_rejected' }
  } catch {
    return { delivered: false, reason: 'steer.runtime_error' }
  }
}

/**
 * An interrupt is a delivery attempt too, and it waits: the adapter aborts the
 * running turn, lets it settle, and only then sends the instruction as the
 * next turn. `mode` names the host path that made it work.
 */
export async function attemptInterrupt(adapter, assignmentId, text) {
  if (adapter === null || adapter === undefined || typeof adapter.interrupt !== 'function') {
    return { delivered: false, reason: 'interrupt.runtime_unsupported' }
  }
  try {
    const result = await adapter.interrupt(assignmentId, text)
    if (result === true) return { delivered: true, reason: null, mode: 'turn_abort' }
    if (result !== null && typeof result === 'object') {
      return result.delivered === true
        ? { delivered: true, reason: null, mode: typeof result.mode === 'string' ? result.mode : 'turn_abort' }
        : {
            delivered: false,
            reason: typeof result.reason === 'string' && result.reason !== ''
              ? result.reason
              : 'interrupt.host_rejected',
          }
    }
    return { delivered: false, reason: 'interrupt.host_rejected' }
  } catch {
    return { delivered: false, reason: 'interrupt.runtime_error' }
  }
}
