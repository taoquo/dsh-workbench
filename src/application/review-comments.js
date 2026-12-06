/**
 * Line-level review comments, as the next run hears them.
 *
 * A comment is written on one line of one file of a diff. Sending the
 * deliverable back does not lose it: the open comments are folded into the
 * review note, and the same list becomes one queued instruction the next run's
 * stages read in their brief. The wording is the same in both places on
 * purpose — what the reviewer wrote is what the stage is told.
 */

/** One comment as a line a person and a model both read. */
export function commentLine(comment) {
  const where = comment.line === 0
    ? `${comment.path}（整份文件）`
    : `${comment.path}:${comment.line}${comment.side === 'old' ? '（修改前）' : ''}`
  return `- ${where} — ${comment.body}`
}

const COMMENTS_HEADING = '人工要求修改：'

/**
 * The instruction a run is given when a deliverable is sent back with open
 * comments. Null when there is nothing to say.
 */
export function commentsInstruction(comments) {
  const open = (Array.isArray(comments) ? comments : []).filter((comment) => comment?.status === 'open')
  if (open.length === 0) return null
  return [
    `${COMMENTS_HEADING}逐条处理，并在结果里说明每一条是怎么处理的。`,
    ...open.map(commentLine),
  ].join('\n')
}

/**
 * The review note: what the reviewer typed, with the open comments under it.
 * A note is never replaced by the comments, only extended by them.
 */
export function foldCommentsIntoNote(note, comments) {
  const text = typeof note === 'string' ? note.trim() : ''
  const list = (Array.isArray(comments) ? comments : []).filter((comment) => comment?.status === 'open')
  if (list.length === 0) return text
  const block = [COMMENTS_HEADING, ...list.map(commentLine)].join('\n')
  return text === '' ? block : `${text}\n\n${block}`
}
