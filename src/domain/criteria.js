/**
 * Acceptance-criteria drafting.
 *
 * A person handing over a task should not have to write the rubric for it as
 * well: the brief already says what must be true. `draftCriteria` turns that
 * brief into criteria a reviewer can check against a deliverable without
 * asking a follow-up question. It is deliberately deterministic — it runs in
 * the same tick as task creation, and every rule is stated instead of scored.
 *
 * The result is a starting point, not a verdict: it is stored with
 * `source: 'auto'`, shown as 自动 in the UI, and editable like any other
 * criterion. The model-assisted draft (see runtime `draftCriteria`) replaces
 * it when a model is available; this module is the offline answer.
 */

const MAX_CRITERIA = 4
const MAX_DESCRIPTION = 240

const TYPE_RULES = {
  research: '关键结论都给出可核对的来源（链接或文档名称）与日期；检索不到的写「待确认」，不得编造',
  analysis: '每个判断都附上支撑它的数据或事实，并说明推断链条；区分事实与推测',
  engineering: '说明改动点、验证方式与回滚方式，给出可复现的命令或步骤',
  document: '成稿结构完整（标题、分节、要点），可直接交付，不需要二次改写结构',
  review: '对每个被审对象给出明确结论（通过 / 不通过 / 待确认）及依据',
  automation: '给出可直接执行的步骤或脚本要点，并写清前置条件与失败时的处理',
  general: '关键结论有依据，并给出可直接执行的下一步（做什么、由谁做、何时做）',
}

function trim(value, max = MAX_DESCRIPTION) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('，'), cut.lastIndexOf('. '))
  return `${(stop > max * 0.5 ? cut.slice(0, stop) : cut).trim()}…`
}

/** The first thing the brief asks for, without a trailing「等」clause. */
function goalLine(objective, title) {
  const text = String(objective ?? '').trim()
  const first = text.split(/\n+/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
  const sentence = first.split(/(?<=[。！？!?；;])/).map((part) => part.trim()).find((part) => part.length > 0) ?? ''
  const source = sentence !== '' ? sentence : (first !== '' ? first : String(title ?? '').trim())
  return trim(source.replace(/[。！？!?；;]+$/, ''), 90)
}

/**
 * @param {{title?: string, objective?: string, type?: string, scope?: string[], exclusions?: string[]}} brief
 * @returns {Array<{description: string, required: boolean, source: 'auto'}>}
 */
export function draftCriteria(brief = {}) {
  const title = typeof brief.title === 'string' ? brief.title.trim() : ''
  const objective = typeof brief.objective === 'string' ? brief.objective.trim() : ''
  const type = typeof brief.type === 'string' && TYPE_RULES[brief.type] !== undefined ? brief.type : 'general'
  const scope = Array.isArray(brief.scope)
    ? brief.scope.filter((entry) => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
    : []

  const criteria = []
  const goal = goalLine(objective, title)
  if (goal !== '') {
    criteria.push({
      description: `交付物直接回答任务目标：${goal}。结论先行，覆盖目标里的每一项要求`,
      required: true,
      source: 'auto',
    })
  }
  if (scope.length > 0) {
    criteria.push({
      description: `逐项覆盖任务范围：${trim(scope.join('、'), 140)}；范围内没有做的部分要明确说明`,
      required: true,
      source: 'auto',
    })
  }
  criteria.push({ description: TYPE_RULES[type], required: true, source: 'auto' })
  criteria.push({
    description: '对无法核实或未完成的部分标注「待确认」，不把推测写成事实，不编造数据、来源或链接',
    required: true,
    source: 'auto',
  })
  return criteria.slice(0, MAX_CRITERIA).map((criterion) => ({
    ...criterion,
    description: trim(criterion.description),
  }))
}
