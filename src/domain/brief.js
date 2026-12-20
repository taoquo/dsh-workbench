/**
 * Brief drafting.
 *
 * A task often starts as one sentence. `draftBrief` turns that intent into
 * the fields the New Work form asks for — a title, the objective, the points
 * it covers and a rubric — without adding anything the intent did not say.
 * It is deliberately deterministic: it runs in the same tick as the click,
 * and every rule is stated instead of scored.
 *
 * The result is a starting point, not a decision: the person edits it before
 * the task exists. The model-assisted draft (see runtime `draftBrief`) replaces
 * it when a model is available; this module is the offline answer, and the
 * caller is told which one produced the brief.
 */

import { draftCriteria } from './criteria.js'

const MAX_TITLE = 60
const MAX_OBJECTIVE = 8000
const MAX_SCOPE = 6
const MAX_BULLET = 120

function collapse(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trim()}…`
}

/**
 * The objective's own statements, one per line. Nothing is inferred here: a
 * sentence the person wrote is a point the brief covers, and a sentence they
 * did not write is not.
 */
export function briefScope(objective) {
  return String(objective ?? '')
    .split(/\n+|(?<=[。！？；;])/)
    .map((entry) => entry.replace(/^[\s\-*•·\d.)、]+/, '').trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => clip(entry, MAX_BULLET))
    .slice(0, MAX_SCOPE)
}

/**
 * @param {{title?: string, objective?: string, type?: string}} brief
 * @returns {{title: string, objective: string, scope: string[], exclusions: string[],
 *   acceptanceCriteria: Array<{description: string, required: boolean, source: 'auto'}>}}
 */
export function draftBrief(brief = {}) {
  const objective = String(brief.objective ?? '').trim().slice(0, MAX_OBJECTIVE)
  const written = collapse(brief.title)
  const title = clip(written === '' ? (objective.split('\n')[0] ?? '').trim() : written, MAX_TITLE)
  const scope = briefScope(objective)
  return {
    title,
    objective,
    scope,
    // Nothing in an intent says what is out of scope; an invented exclusion
    // would be a rule the person never wrote.
    exclusions: [],
    acceptanceCriteria: draftCriteria({ title, objective, type: brief.type, scope }),
  }
}
