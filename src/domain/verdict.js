/**
 * A gate stage's verdict line.
 *
 * A stage a workflow marks `gate: true` decides whether the stages after it
 * run. Its answer has to end with a line the application can read, so that
 * "不通过" stops the run instead of being followed by a publish nobody
 * approved of. The line is fixed: `判定：通过` or `判定：不通过`, with a
 * `原因：…` line after a failing one.
 *
 * The reader is deliberately narrow. It takes the last line that is exactly a
 * verdict and nothing else: a sentence that happens to contain the word is
 * not a decision, and a stage that wrote no verdict line has made no decision
 * the application acts on.
 */

/** The label of the verdict line. */
const LABEL = /^(?:判定|判定结果)$/
/** The verdict itself, with one parenthetical allowed after it. */
const VALUE = /^(通过|不通过|未通过|需返工)(?:\s*[（(][^）)]*[）)])?$/
/** Why a stage did not pass. */
const REASON = /^原因\s*[：:]\s*(.+)$/
/** What a line may be wrapped in — list markers, quotes, emphasis — and still be the fixed line. */
const WRAPPER = /^[\s　>*_`#\-+]+|[\s　>*_`#\-+]+$/g
/** Sentence punctuation a model may put after the verdict. */
const TAIL = /[。.！!；;]+$/

function bare(line) {
  return String(line).replace(WRAPPER, '')
}

function readLine(line) {
  const text = bare(line)
  const split = text.search(/[：:]/)
  if (split === -1) return null
  if (!LABEL.test(text.slice(0, split).trim())) return null
  const match = VALUE.exec(text.slice(split + 1).replace(TAIL, '').trim())
  if (match === null) return null
  return { passed: match[1] === '通过' }
}

/**
 * The verdict a stage's answer carries, or null when it carries none.
 * `reason` is the `原因：` line after a failing verdict, when there is one.
 */
export function parseVerdict(text) {
  if (typeof text !== 'string') return null
  const lines = text.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const verdict = readLine(lines[index])
    if (verdict === null) continue
    let reason = null
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = bare(lines[next])
      if (candidate === '') continue
      const match = REASON.exec(candidate)
      if (match !== null) reason = match[1].replace(TAIL, '').trim() || null
      break
    }
    return { passed: verdict.passed, reason, line: bare(lines[index]) }
  }
  return null
}
