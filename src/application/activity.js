/**
 * Unified activity stream: the vocabulary every runtime writes into, and its
 * storage.
 *
 * A run's stream is evidence of what a stage actually did — the brief it was
 * sent, the messages and tool calls that followed, the instructions a person
 * added, and how it ended. It is deliberately not a transcript: reasoning is
 * never recorded, and long text is clipped, because the full answer lives in
 * the deliverable and the full prompt in the `assignment.context` receipt.
 *
 * The kinds are a closed set so the client can render each one and the store
 * can refuse anything else. Adapters build entries with the helpers here and
 * emit them as `assignment.activity`; the run service persists them.
 */

import { createHash } from 'node:crypto'
import { nowIso } from '../domain/ids.js'

const ACTIVITY_KINDS = Object.freeze([
  'system', 'brief', 'assistant', 'tool', 'script', 'progress', 'error', 'human', 'diff',
])

/** Per-field ceilings, in characters. */
export const ACTIVITY_LIMITS = Object.freeze({
  text: 4096,
  tool: 2048,
  message: 1000,
  summary: 300,
})

/** A run keeps its newest entries; older ones are dropped so one chatty stage cannot fill the disk. */
export const ACTIVITY_MAX_PER_RUN = 10_000
const ACTIVITY_PAGE_DEFAULT = 200
const ACTIVITY_PAGE_MAX = 500

/** Clip to `max` characters, marking the cut so a reader never mistakes a fragment for the whole. */
export function clip(value, max = ACTIVITY_LIMITS.text) {
  const text = typeof value === 'string'
    ? value
    : value === null || value === undefined ? '' : String(value)
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function isActivityEntry(entry) {
  if (entry === null || typeof entry !== 'object') return false
  if (!ACTIVITY_KINDS.includes(entry.kind)) return false
  const payload = entry.payload
  return payload === undefined || payload === null || typeof payload === 'object'
}

/** Lifecycle: session created, turn started or ended, interrupted, canceled, lost. */
export function systemEntry(event, extra = {}) {
  return { kind: 'system', payload: { event, ...extra } }
}

export function briefEntry({ chars, hash }) {
  return { kind: 'brief', payload: { chars, hash } }
}

/**
 * The two entries every stage's stream opens with, whichever adapter runs it:
 * a session exists, and a brief was prepared for it. The brief is recorded by
 * size and fingerprint, not by text — the text is the `assignment.context`
 * receipt. `brief` is the text that was, or would be, handed over; anything
 * else (`tools`, `sandbox`, `slice`, …) goes on the session's record.
 */
export function sessionStartEntries({ sessionId, runtime, brief, ...session }) {
  const text = typeof brief === 'string' ? brief : ''
  return [
    systemEntry('session_created', { sessionId, runtime, ...session }),
    briefEntry({
      chars: text.length,
      hash: createHash('sha256').update(text).digest('hex').slice(0, 12),
    }),
  ]
}

export function assistantEntry(text) {
  return { kind: 'assistant', payload: { text: clip(text) } }
}

/** One tool call, in three phases: `call`, `result`, `error`. */
export function toolEntry(name, phase, { input, output, ok, summary } = {}) {
  const payload = { name: clip(name, 200), phase }
  if (summary !== undefined) payload.summary = clip(summary, ACTIVITY_LIMITS.summary)
  if (input !== undefined) payload.input = clip(input, ACTIVITY_LIMITS.tool)
  if (output !== undefined) payload.output = clip(output, ACTIVITY_LIMITS.tool)
  if (ok !== undefined) payload.ok = ok === true
  return { kind: 'tool', payload }
}

export function scriptEntry({ phase, stream, text }) {
  return { kind: 'script', payload: { phase, stream, text: clip(text) } }
}

export function progressEntry(message, percent) {
  return { kind: 'progress', payload: { message: clip(message, ACTIVITY_LIMITS.message), percent: percent ?? null } }
}

export function errorEntry(message) {
  return { kind: 'error', payload: { message: clip(message, ACTIVITY_LIMITS.message) } }
}

/** An instruction a person added: queued for the next stage, steered, or sent after an interrupt. */
export function humanEntry(commandId, mode, body) {
  return { kind: 'human', payload: { commandId: commandId ?? null, mode, body: clip(body) } }
}

export function diffEntry(summary) {
  return { kind: 'diff', payload: { ...summary } }
}

// ── storage ─────────────────────────────────────────────────────────────────

const INSERT = `INSERT INTO activity_entry
  (run_id, work_item_id, assignment_id, stage_id, kind, payload_json, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`

const LIST = `SELECT * FROM activity_entry
  WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`

// The boundary is the oldest row to drop: the (MAX + 1)-th newest. With fewer
// rows the subquery yields NULL and nothing is deleted. It reads the
// (run_id, seq) index only, so running it after every batch is cheap.
const PRUNE = `DELETE FROM activity_entry
  WHERE run_id = ?
    AND seq <= (SELECT seq FROM activity_entry WHERE run_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)`

const DELETE_FOR_ITEM = 'DELETE FROM activity_entry WHERE work_item_id = ?'
const COUNT_FOR_RUN = 'SELECT COUNT(*) AS n FROM activity_entry WHERE run_id = ?'

const statements = new WeakMap()

function stmt(db, key, sql) {
  let cache = statements.get(db)
  if (cache === undefined) {
    cache = new Map()
    statements.set(db, cache)
  }
  let prepared = cache.get(key)
  if (prepared === undefined) {
    prepared = db.prepare(sql)
    cache.set(key, prepared)
  }
  return prepared
}

function mapEntry(row) {
  let payload = {}
  try {
    const parsed = JSON.parse(row.payload_json)
    if (parsed !== null && typeof parsed === 'object') payload = parsed
  } catch {
    // A payload that cannot be read is shown as empty rather than hiding the entry.
  }
  return {
    seq: Number(row.seq),
    runId: row.run_id,
    workItemId: row.work_item_id,
    assignmentId: row.assignment_id ?? null,
    stageId: row.stage_id ?? null,
    kind: row.kind,
    at: row.created_at,
    payload,
  }
}

/**
 * Append a batch of entries to one run's stream. Entries that are not part of
 * the vocabulary are dropped, not stored. Returns how many were written.
 * Does not open a transaction: the caller decides whether this batch belongs
 * inside a larger one.
 */
export function appendActivity(db, { runId, workItemId, assignmentId = null, stageId = null, entries }) {
  if (typeof runId !== 'string' || runId === '' || typeof workItemId !== 'string' || workItemId === '') return 0
  const valid = Array.isArray(entries) ? entries.filter(isActivityEntry) : []
  if (valid.length === 0) return 0
  const insert = stmt(db, 'insert', INSERT)
  const at = nowIso()
  for (const entry of valid) {
    insert.run(runId, workItemId, assignmentId, stageId, entry.kind, JSON.stringify(entry.payload ?? {}), at)
  }
  stmt(db, 'prune', PRUNE).run(runId, runId, ACTIVITY_MAX_PER_RUN)
  return valid.length
}

/**
 * One page after a cursor. `cursor` is the seq to pass as `after` next time;
 * it is the last seq returned, or the caller's `after` when the page is empty.
 */
export function listActivity(db, { runId, after = 0, limit = ACTIVITY_PAGE_DEFAULT }) {
  const cursor = Number.isFinite(Number(after)) ? Math.max(0, Math.floor(Number(after))) : 0
  const asked = Number(limit)
  const size = Number.isFinite(asked) && asked > 0
    ? Math.min(ACTIVITY_PAGE_MAX, Math.floor(asked))
    : ACTIVITY_PAGE_DEFAULT
  const rows = stmt(db, 'list', LIST).all(runId, cursor, size + 1)
  const hasMore = rows.length > size
  const page = hasMore ? rows.slice(0, size) : rows
  return {
    entries: page.map(mapEntry),
    cursor: page.length > 0 ? Number(page.at(-1).seq) : cursor,
    hasMore,
  }
}

/** Forget the streams of work items that no longer need them (archived, canceled). */
export function deleteActivityForItems(db, workItemIds) {
  const ids = Array.isArray(workItemIds) ? workItemIds.filter((id) => typeof id === 'string' && id !== '') : []
  if (ids.length === 0) return 0
  const remove = stmt(db, 'deleteForItem', DELETE_FOR_ITEM)
  let deleted = 0
  for (const id of ids) deleted += Number(remove.run(id)?.changes ?? 0)
  return deleted
}

const DELETE_FOR_CLOSED = `DELETE FROM activity_entry
  WHERE work_item_id IN (SELECT id FROM work_item WHERE status IN ('archived', 'canceled'))`

/**
 * Forget the streams of every archived and canceled task, in one statement.
 * Used at boot: those tasks are closed, and their streams are evidence nobody
 * will read again.
 */
export function deleteActivityForClosedItems(db) {
  return Number(stmt(db, 'deleteForClosed', DELETE_FOR_CLOSED).run()?.changes ?? 0)
}

export function activityCount(db, runId) {
  return Number(stmt(db, 'count', COUNT_FOR_RUN).get(runId)?.n ?? 0)
}
