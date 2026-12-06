/**
 * `PRAGMA integrity_check`: every page of the store, and every index against
 * the table it indexes. It answers one row, `ok`, or one row per problem; a
 * file that is not a database at all makes it throw.
 */
export function integrityOf(db) {
  const rows = db.prepare('PRAGMA integrity_check').all()
  const messages = rows.map((row) => String(Object.values(row)[0] ?? '').trim())
  const ok = messages.length === 1 && messages[0].toLowerCase() === 'ok'
  return { ok, result: ok ? 'ok' : (messages.join('; ') || 'the integrity check answered nothing') }
}
