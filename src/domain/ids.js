import { randomUUID } from 'node:crypto'

/** Branded-looking prefix + collision-resistant random body. */
export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 24)}`
}

export const newWorkItemId = () => newId('wi')
export const newEventId = () => newId('evt')
export const newOutboxId = () => newId('out')

export function nowIso() {
  return new Date().toISOString()
}
