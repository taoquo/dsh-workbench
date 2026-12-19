/**
 * Live view of one host session, normalized into activity entries.
 *
 * The host publishes every appended session event to the agent's own context
 * as `session/event`; a listener registered there sees exactly the sessions
 * that agent drives. This tap subscribes to that feed and also polls
 * `session.seq` as a fallback, so an event is never lost when the host does
 * not deliver it (or when there is no agent context to subscribe on).
 *
 * The two views are reconciled by identity: a host that numbers its events
 * makes the sequence number the identity; one that does not leaves only the
 * content, and the tap matches the feed's copy of an event with the log's
 * copy by a hash of what it says. Either way an event becomes one entry.
 *
 * It records what happened, not what the model thought: reasoning is not in
 * the event vocabulary this maps, and text is clipped by the entry builders.
 */

import { createHash } from 'node:crypto'
import {
  assistantEntry, errorEntry, systemEntry, toolEntry, clip,
} from '../application/activity.js'

/** Arguments worth naming in a one-line summary, in the order they are tried. */
const SUMMARY_KEYS = ['file_path', 'path', 'command', 'pattern', 'query', 'url', 'name']

function textOf(message) {
  const content = message?.content
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** The one field that identifies what a tool call was about, or the raw text. */
export function summarizeArguments(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  try {
    const parsed = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const key of SUMMARY_KEYS) {
        const value = parsed[key]
        if (typeof value === 'string' && value.trim() !== '') return `${key}: ${value.trim()}`
      }
    }
  } catch {
    // Not JSON: the raw text is the best summary there is.
  }
  return raw
}

/**
 * Map one session event to activity entries. `state.calls` pairs a tool result
 * with the name its call carried, because a result event only has the call id.
 * Unknown event types map to nothing — the vocabulary grows with the host, and
 * a new event must never become a wrong entry.
 */
export function normalizeSessionEvent(event, state = { calls: new Map() }) {
  const data = event?.data ?? {}
  switch (event?.type) {
    case 'turn/start':
      return [systemEntry('turn_started', { turn: data.turn ?? null })]
    case 'turn/end':
      return [systemEntry('turn_ended', { turn: data.turn ?? null, reason: data.reason ?? null })]
    case 'assistant/message': {
      const text = textOf(data.message)
      if (text === '') return []
      const entries = [assistantEntry(text)]
      // A turn canceled mid-stream commits its delivered prefix with this marker.
      if (data.interrupted === true) entries.push(systemEntry('turn_interrupted'))
      return entries
    }
    case 'tool/call': {
      if (typeof data.name !== 'string' || data.name === '') return []
      if (data.callId !== undefined && data.callId !== null) state.calls.set(data.callId, data.name)
      return [toolEntry(data.name, 'call', {
        summary: summarizeArguments(data.arguments),
        input: typeof data.arguments === 'string' ? data.arguments : '',
      })]
    }
    case 'tool/result': {
      const message = data.message
      const name = typeof message?.name === 'string' && message.name !== ''
        ? message.name
        : state.calls.get(message?.callId) ?? 'tool'
      const failed = message?.isError === true || data.error !== undefined
      return [toolEntry(name, failed ? 'error' : 'result', {
        output: textOf(message),
        ok: !failed,
      })]
    }
    case 'approval/asked':
      return [systemEntry('approval_asked', { tool: data.toolName ?? null })]
    case 'approval/decided':
      return [systemEntry('approval_decided', { outcome: data.outcome ?? null })]
    case 'sandbox/mode':
      return [systemEntry('sandbox_mode', { mode: data.mode ?? null })]
    case 'approval/policy':
      return [systemEntry('approval_policy', { policy: data.policy ?? null })]
    case 'working-directory/change':
      return [systemEntry('cwd_changed', { cwd: data.cwd ?? data.path ?? null })]
    case 'llm/retry':
      return [systemEntry('model_retry')]
    case 'compaction/start':
      return [systemEntry('compaction_started')]
    default:
      return []
  }
}

function dispose(off) {
  try {
    if (typeof off === 'function') off()
    else if (off !== null && typeof off === 'object' && typeof off.dispose === 'function') off.dispose()
  } catch {
    // Unsubscribing is best effort; the stage is ending either way.
  }
}

/**
 * What an event says, as an identity. A host that does not number its events
 * still hands the same content to the feed and to the log, so equal content
 * is the only thing the two views can be matched on. Null when the event
 * cannot be serialised: such an event has no identity and is never matched.
 */
function contentKey(event) {
  try {
    return createHash('sha256').update(JSON.stringify(event)).digest('hex').slice(0, 32)
  } catch {
    return null
  }
}

/**
 * @param {object} options
 * @param {object} [options.agent] - the host agent; its `ctx` is where the feed is subscribed
 * @param {object} [options.session] - the session to read; defaults to `agent.session`
 * @param {(entries: object[]) => void} options.onEntries - receives batches, in session order
 * @param {() => void} [options.onToolCall] - called once for each tool/call event seen
 * @param {number} [options.intervalMs] - fallback poll interval
 * @returns {{ drain: () => void, stop: () => void, mode: 'subscribe' | 'poll' }}
 */
export function createSessionTap({ agent, session, onEntries, onToolCall = null, intervalMs = 300, batchSize = 25 }) {
  const target = session ?? agent?.session
  const state = { calls: new Map() }
  const seen = new Set()
  /**
   * Events without a sequence number, by content: how many copies of each the
   * feed recorded that the log has not met yet, and the other way round. The
   * log reads every event by position and would otherwise record each of them
   * again; a copy that only one view ever saw stays in the count, so a later
   * identical event from the other view is still recorded.
   */
  const unsequenced = new Map()
  /** Has the feed delivered anything at all? A subscription nobody calls is a poll. */
  let fed = false
  let cursor = Number(target?.seq ?? 0)
  let pending = []
  let scheduled = false
  let stopped = false
  let offEvent = null
  let offError = null

  function flush() {
    scheduled = false
    if (pending.length === 0) return
    const batch = pending
    pending = []
    try {
      onEntries(batch)
    } catch {
      // The stream is evidence; a listener that fails must not fail the stage.
    }
  }

  function schedule() {
    if (pending.length >= batchSize) {
      flush()
      return
    }
    if (scheduled) return
    scheduled = true
    queueMicrotask(flush)
  }

  function push(entries) {
    if (entries.length === 0) return
    pending.push(...entries)
    schedule()
  }

  /** Has the other view already recorded this copy? Either way, remember this one. */
  function matchedByOther(key, fromFeed) {
    const entry = unsequenced.get(key) ?? { feed: 0, poll: 0 }
    const mine = fromFeed ? 'feed' : 'poll'
    const theirs = fromFeed ? 'poll' : 'feed'
    if (entry[theirs] > 0) {
      entry[theirs] -= 1
      if (entry.feed === 0 && entry.poll === 0) unsequenced.delete(key)
      else unsequenced.set(key, entry)
      return true
    }
    entry[mine] += 1
    unsequenced.set(key, entry)
    return false
  }

  function handle(event, fromFeed) {
    if (stopped || event === null || typeof event !== 'object') return
    if (Number.isInteger(event.seq)) {
      if (seen.has(event.seq)) return
      seen.add(event.seq)
    } else {
      const key = contentKey(event)
      if (key !== null && matchedByOther(key, fromFeed)) return
    }
    if (event.type === 'tool/call' && typeof onToolCall === 'function') {
      try {
        onToolCall(event)
      } catch {
        // A budget listener must not break the session feed.
      }
    }
    push(normalizeSessionEvent(event, state))
  }

  /** Read every event appended since the last look, in order. */
  function drain() {
    if (stopped) return
    let length = 0
    try {
      length = Number(target?.seq ?? 0)
    } catch {
      return
    }
    for (let seq = cursor; seq < length; seq += 1) {
      let event = null
      try {
        event = target?.eventAt?.(seq)
      } catch {
        event = null
      }
      if (event !== null && event !== undefined) handle(event, false)
    }
    if (length > cursor) cursor = length
  }

  const ctx = agent?.ctx
  if (typeof ctx?.on === 'function') {
    try {
      offEvent = ctx.on('session/event', (...args) => {
        // The host calls a listener with (session, event). A host that
        // publishes the event alone calls it with one argument. How many
        // arguments there are is what says which one is the event — and a
        // call with none is not a delivery at all.
        const event = args.length >= 2 ? args[1] : args.length === 1 ? args[0] : null
        if (event === null || typeof event !== 'object') return
        fed = true
        handle(event, true)
      })
    } catch {
      offEvent = null
    }
    try {
      offError = ctx.on('agent/error', (payload) => {
        if (stopped) return
        const message = payload?.error?.message
          ?? payload?.message
          ?? clip(JSON.stringify(payload ?? null), 400)
        push([errorEntry(message)])
      })
    } catch {
      offError = null
    }
  }

  // The poll runs whether or not the subscription took: it is the fallback,
  // and it also proves the two views agree.
  const timer = setInterval(drain, intervalMs)
  timer.unref?.()

  return {
    /**
     * Which view has actually delivered. `subscribe` only once the feed has
     * handed over an event: a listener that was registered and never called
     * is not a subscription, and saying so would hide a host that publishes
     * nothing.
     */
    get mode() {
      return fed ? 'subscribe' : 'poll'
    },
    drain,
    stop() {
      if (stopped) return
      drain()
      flush()
      stopped = true
      clearInterval(timer)
      dispose(offEvent)
      dispose(offError)
    },
  }
}
