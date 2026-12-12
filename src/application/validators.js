/**
 * The rules every command applies to what a caller sends, in one place.
 *
 * Nothing here knows about the store, the runtime or the clock: each function
 * takes a value and either returns the normalized form or throws the error
 * the API answers with. A command that validates twice is a command whose
 * two copies will drift.
 */

import { createHash } from 'node:crypto'
import { conflict, validation } from '../domain/errors.js'
import { TASK_TYPES } from '../domain/task-type.js'

/** The task types, owned by the domain; re-exported under the name commands already use. */
export const TYPES = TASK_TYPES
export const PRIORITIES = ['low', 'normal', 'high', 'urgent']
export const AUTONOMY = ['manual', 'assisted', 'bounded_auto']

// When may a dependent run: after the predecessor finished, after its primary
// delivery was accepted, or as soon as it produced one.
export const DEPENDENCY_GATES = ['completed', 'accepted', 'artifact']
export const CRITERION_STATUSES = ['pending', 'passed', 'failed', 'inconclusive', 'skipped']
const CRITERION_SOURCES = ['human', 'agent', 'auto']
const VERIFIER_TYPES = ['functional', 'visual', 'data', 'formal', 'human']
export const WAITING_STATUSES = ['awaiting_input', 'awaiting_review', 'blocked']

/**
 * A webhook secret is stored as its SHA-256, never as text: the API only ever
 * compares, and a copy of the store must not hand over working secrets.
 * Absent, null and the empty string all mean "this trigger has no secret".
 */
export function hashTriggerSecret(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') validation('secret must be a string', { field: 'secret' })
  const secret = value.trim()
  if (secret === '') return null
  if (secret.length > 200) validation('secret is too long (max 200)', { field: 'secret' })
  return createHash('sha256').update(secret, 'utf8').digest('hex')
}

export function requireString(value, field, { max = 4000 } = {}) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    validation(`${field} is required`, { field })
  }
  if (value.length > max) validation(`${field} is too long (max ${max})`, { field })
  return value.trim()
}

/** An identifier from a request: a non-empty string with no whitespace in it. */
export function requireId(value, field = 'id') {
  const id = requireString(value, field, { max: 100 })
  if (/\s/.test(id)) validation(`${field} must not contain whitespace`, { field })
  return id
}

/**
 * A number from a request that has to be inside a range: a page size, a count
 * of minutes, an age in milliseconds.
 *
 * Absent — undefined, null, or the empty string a query string leaves behind
 * — means the caller's own default, unless `required` says otherwise. A page
 * size (`cap`) is cut down to its maximum: a client asking for more rows than
 * the API ever returns gets the most it can have. Every other number outside
 * its range is a client error, never a silent correction — SQLite reads a
 * negative LIMIT as "no limit".
 */
export function bounded(value, {
  field = 'limit',
  fallback,
  required = false,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
  integer = true,
  cap = false,
} = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) validation(`${field} is required`, { field })
    return fallback
  }
  const number = Number(value)
  if (integer ? !Number.isInteger(number) : !Number.isFinite(number)) {
    validation(`${field} must be ${integer ? 'an integer' : 'a number'}`, { field, value })
  }
  if (number < min) {
    // The wording a line number and a cursor have always been refused with.
    const below = min === 0
      ? `${field} must be a non-negative ${integer ? 'integer' : 'number'}`
      : `${field} must be at least ${min}`
    validation(below, { field, value, min })
  }
  if (number > max) {
    if (!cap) validation(`${field} must be at most ${max}`, { field, value, max })
    return max
  }
  return number
}

/**
 * Strict base64. Node's decoder quietly ignores what it does not understand,
 * which would store a truncated file under a hash of the truncated bytes.
 */
export function base64Body(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    validation('contentBase64 is required', { field: 'contentBase64' })
  }
  const normalized = value.replace(/\s+/g, '')
  if (normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    validation('contentBase64 is not valid base64', { field: 'contentBase64' })
  }
  return Buffer.from(normalized, 'base64')
}

export function oneOf(value, allowed, field, fallback) {
  if (value === undefined || value === null) return fallback
  if (!allowed.includes(value)) {
    validation(`${field} must be one of: ${allowed.join(', ')}`, { field, allowed })
  }
  return value
}

export function stringList(value, field) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) validation(`${field} must be an array of strings`, { field })
  return value
    .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
}

/**
 * Cross-workspace access is explicit and read-only. A mount names an absolute
 * directory (or ~ path); it widens only what this task may read, never write.
 */
export function normalizeMounts(input) {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) validation('mounts must be an array', { field: 'mounts' })
  if (input.length > 10) validation('at most 10 mounts per task', { field: 'mounts' })
  return input.map((entry, index) => {
    const raw = typeof entry === 'string' ? { path: entry } : entry ?? {}
    return {
      path: requireString(raw.path, `mounts[${index}].path`, { max: 2000 }),
      mode: oneOf(raw.mode, ['read'], 'mounts.mode', 'read'),
    }
  })
}

/**
 * Normalize acceptance criteria. Accepted input: a string, or an object with
 * description/required/verifierType. Stable ids survive edits by position.
 */
export function normalizeCriteria(input, previous = []) {
  if (input === undefined || input === null) return previous
  if (!Array.isArray(input)) validation('acceptanceCriteria must be an array', { field: 'acceptanceCriteria' })
  return input.map((entry, index) => {
    const raw = typeof entry === 'string' ? { description: entry } : entry ?? {}
    const description = requireString(raw.description, `acceptanceCriteria[${index}].description`, { max: 1000 })
    const prior = previous[index]
    const priorStatus = prior?.description === description && CRITERION_STATUSES.includes(prior?.status)
      ? prior.status
      : 'pending'
    return {
      id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : `ac_${index + 1}`,
      description,
      required: raw.required !== false,
      verifierType: oneOf(raw.verifierType, VERIFIER_TYPES, 'verifierType', 'human'),
      // The verdict is a recorded fact, written by `verifyCriterion` or by a
      // person applying a review — never copied from the request that edits
      // the text. A criterion whose wording changed loses its old verdict.
      status: priorStatus,
      verifiedAt: priorStatus === 'pending' ? null : prior?.verifiedAt ?? null,
      verifiedBy: priorStatus === 'pending' ? null : prior?.verifiedBy ?? null,
      note: raw.note ?? prior?.note ?? null,
      // Where the wording came from. 'human' is the default so an older row
      // keeps reading as authored; 'agent' and 'auto' are shown as 自动 in the
      // UI, and an edited auto criterion becomes human again.
      source: CRITERION_SOURCES.includes(raw.source) ? raw.source
        : (prior?.source ?? 'human'),
    }
  })
}

export function checkRevision(item, expectedRevision) {
  if (expectedRevision === undefined || expectedRevision === null) {
    validation('expectedRevision is required', { field: 'expectedRevision' })
  }
  if (Number(expectedRevision) !== item.revision) {
    conflict('work item was modified by another command', {
      expectedRevision: Number(expectedRevision),
      actualRevision: item.revision,
      workItemId: item.id,
    })
  }
}
