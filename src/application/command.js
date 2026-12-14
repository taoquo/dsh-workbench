/**
 * One way to write a command.
 *
 * A command is `(input, actor)`. Around its body every command used to write
 * out the same things: who may call it, which task — and which revision of
 * that task — it may change, the transaction it runs in, and the event it
 * leaves in the log. Written out per command they drift; here they are
 * options, and what is left is the command itself.
 *
 *   const transition = command({ tx: true, cas: 'id' }, (input, actor, { item, event }) => {
 *     const saved = applyTransition(item, 'ready', { actor })
 *     return saved
 *   })
 *
 * `tx` must be stated. A command that holds the write lock while it calls a
 * host is a bug, and so is one that writes outside a transaction; neither
 * should be the default nobody sees.
 *
 * `cas` names the field of `input` that carries the task id — a field name, or
 * `{ field, read }` when the id is not simply `input[field]`. The task is
 * loaded, checked against `input.expectedRevision`, and handed to the body as
 * `item`: a command that changes a task can only do so against the revision
 * it was read at.
 *
 * `human` and `operator` are the sentence the command is refused with when
 * the caller is not a person. They are checked before anything is read, so a
 * caller that may not act learns nothing about the task.
 *
 * `before(input, actor)` runs before the transaction and before the task is
 * loaded, for checks that must not depend on the store: the shape of the
 * request, and who may make it. What it returns reaches the body as
 * `prepared`, so the values it validated are the ones the body uses.
 *
 * `event(type, payload)` appends a domain event already stamped with the
 * caller and the task. A different aggregate or actor is an option.
 *
 * The body also gets `who`, the caller's actor string: the one thing a
 * command most often needs to record besides the event.
 */

import { transaction } from '../persistence/db.js'
import { checkRevision, requireId } from './validators.js'

export function createCommand({
  db,
  load,
  requireHuman,
  requireOperator,
  actorOf,
  appendEvent,
  // Every command changes the store, so every command answers the same first
  // question: may this process write? (A process that does not own the store
  // reads and refuses.)
  assertWritable = () => {},
}) {
  function command({ tx, cas = null, human = null, operator = null, before = null }, body) {
    if (typeof tx !== 'boolean') {
      throw new TypeError('a command must say whether it runs in a transaction')
    }
    if (cas !== null && typeof cas !== 'string' && (typeof cas !== 'object' || typeof cas.read !== 'function')) {
      throw new TypeError('cas must be a field name or { field, read }')
    }
    const field = cas === null ? null : (typeof cas === 'string' ? cas : (cas.field ?? 'id'))
    const read = cas === null ? null : (typeof cas === 'string' ? (input) => input[cas] : cas.read)

    return function run(input, actor) {
      // Who may act comes first: nothing below may depend on the store.
      if (human !== null) requireHuman(actor, human)
      if (operator !== null) requireOperator(actor, operator)
      assertWritable()
      const prepared = before === null ? undefined : before(input ?? {}, actor)

      const work = () => {
        const item = cas === null ? null : load(requireId(read(input ?? {}), field))
        if (item !== null) checkRevision(item, input?.expectedRevision)
        const who = actorOf(actor)
        const event = (type, payload, { aggregateType = 'work_item', aggregateId = item?.id, actor: by = who } = {}) => {
          if (aggregateId === undefined) {
            throw new TypeError(`event ${type} needs an aggregateId: this command has no task of its own`)
          }
          return appendEvent({ aggregateType, aggregateId, type, payload, actor: by })
        }
        return body(input, actor, { item, event, who, prepared })
      }
      return tx ? transaction(db, work) : work()
    }
  }

  return command
}
