/**
 * Who may do what. One definition, because the service and the recovery path
 * that runs without a service have to refuse the same callers.
 */

import { forbidden } from '../domain/errors.js'

/**
 * A decision only a person may make. A missing actor is nobody — not the
 * local human — so a caller that does not say who is acting cannot make one.
 */
export function requireHuman(actor, what) {
  if (typeof actor !== 'string' || !actor.startsWith('human:')) {
    forbidden(`${what} needs a human decision`, { actor: actor ?? null })
  }
  return actor
}

/**
 * Operations commands. The HTTP adapter always names its caller, and a
 * named caller has to be a person; an unnamed one is in-process code (boot,
 * the dispatcher, a test) that already runs with the operator's rights.
 */
export function requireOperator(actor, what, defaultActor = 'human:local') {
  return actor === undefined || actor === null ? defaultActor : requireHuman(actor, what)
}
