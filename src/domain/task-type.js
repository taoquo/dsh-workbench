/**
 * Task-type inference.
 *
 * A task arrives with a title and an objective. Its type decides which
 * workflow runs when the router's action words do not decide, and which kind
 * of criterion its rubric ends with — so a task whose type nobody chose used
 * to be routed by the artifact it names instead of the work it asks for:
 * 「修复 README 里的错别字」 became a document, and a document cannot change
 * files.
 *
 * `inferTaskType` is the deterministic half: first-match rules over the brief,
 * ordered by the action the task performs. Every path without a model uses it,
 * and it is the fallback when a model's own answer is missing or is not one of
 * the types. A type somebody chose is never inferred over.
 */

/** Every type a task may carry. `general` means "nobody decided". */
export const TASK_TYPES = Object.freeze([
  'research', 'engineering', 'document', 'analysis', 'automation', 'review', 'general',
])

/** The types an inference may answer with: everything but "nobody decided". */
export const DECIDABLE_TYPES = Object.freeze(TASK_TYPES.filter((type) => type !== 'general'))

export function isTaskType(value) {
  return typeof value === 'string' && TASK_TYPES.includes(value)
}

/** Things that exist as code, a script or a running service. */
const CODE = '脚本|代码|函数|接口|模块|组件|程序|工具|服务|测试|页面|应用|命令行|单元测试|插件'
/** Things that exist as text somebody reads. */
const DOC = '文档|说明|说明书|手册|指南|报告|方案|白皮书|教程|博客|文章|周报|纪要|提案|readme'
/** The verbs that produce one. */
const WRITE = '撰写|起草|编写|翻译|写|整理|输出|生成|产出'
/** The verbs that produce the other. */
const BUILD = '写|编写|开发|实现|新增|添加|增加|创建|做|搭建|重构|改造|接入|集成|迁移|优化'
/** 「一个」「一份」and the like between a verb and what it makes. */
const MEASURE = '一个|一份|一篇|一套|一段|个|份|篇|成|个简单的|个新的'

/**
 * First match wins. The order is the point: an action outranks the artifact it
 * works on, so a fix inside a document is a fix, and a page that compares
 * things is built rather than researched.
 */
export const TYPE_RULES = Object.freeze([
  {
    id: 'release',
    type: 'automation',
    reason: '任务要求发布、上线或通知',
    pattern: /发布|上线|发版|部署|公告|通知全员|\brelease\b|\brollout\b|\bdeploy\b|\bship\b|\bannounce\b/i,
  },
  {
    id: 'fix',
    type: 'engineering',
    reason: '任务要求修复或改动现有内容',
    pattern: /修复|修正|修补|修一下|修掉|修好|修改|改成|改为|换成|替换|更新|\bfix\b|\bpatch\b|\bupdate\b/i,
  },
  {
    id: 'build',
    type: 'engineering',
    reason: '任务要求实现、新建或改造',
    pattern: new RegExp(
      `实现|新增|添加|增加|开发|重构|改造|接入|集成|迁移`
      + `|(?:${BUILD})\\s*(?:${MEASURE})?\\s*(?:${CODE})`
      + '|\\bimplement\\b|\\brefactor\\b|\\bbuild\\b|\\bdevelop\\b|\\bmigrate\\b',
      'i',
    ),
  },
  {
    id: 'review',
    type: 'review',
    reason: '任务要求评审或审查',
    pattern: /评审|审查|审核|走查|code\s*review|\breview\b|\baudit\b/i,
  },
  {
    id: 'automate',
    type: 'automation',
    reason: '任务要求把流程自动化或定时执行',
    pattern: /自动化|脚本化|定时|调度|批量|流水线|批处理|\bautomation\b|\bworkflow\b|\bcron\b|\bschedule\b|\bpipeline\b|\bbatch\b/i,
  },
  {
    id: 'research',
    type: 'research',
    reason: '任务要求调研、对比或选型',
    pattern: /调研|研究|选型|竞品|市场分析|行业分析|对比|比较|\bresearch\b|\bsurvey\b|\bcompare\b|\bbenchmark\b|\blandscape\b/i,
  },
  {
    id: 'document',
    type: 'document',
    reason: '任务要求撰写或整理文档',
    pattern: new RegExp(
      `(?:${WRITE})\\s*(?:${MEASURE})?\\s*(?:${DOC})`
      + '|文档|说明书|手册|readme|documentation|write-?up'
      + '|(?:write|draft|prepare)\\s+(?:a|an|the)\\s+(?:doc|document|readme|guide|manual|report|proposal|article|blog|tutorial)'
      + '|\\bguide\\b|\\btutorial\\b',
      'i',
    ),
  },
  {
    // Last among the actions: 「优化」names a change without saying what it
    // changes, so a document or a study it names has already been matched.
    id: 'improve',
    type: 'engineering',
    reason: '任务要求优化或改进现有内容',
    pattern: /优化|改进|提升|\boptimi[sz]e\b|\bimprove\b/i,
  },
  {
    id: 'investigate',
    type: 'analysis',
    reason: '任务要求分析、排查或定位原因',
    pattern: /分析|统计|测算|评估|复盘|归因|趋势|调查|排查|定位|诊断|根因|为什么|\banalysis\b|\banaly[sz]e\b|\bmetrics\b|\bforecast\b|\binvestigate\b|\bdiagnos\w*|\btroubleshoot\w*|\broot\s*cause\b/i,
  },
])

/**
 * @param {{title?: string, objective?: string}} brief
 * @returns {{type: string, rule: string | null, reason: string | null}}
 *   `general` with no rule when nothing in the brief says what the task does.
 */
export function inferTaskType(brief = {}) {
  const haystack = `${typeof brief.title === 'string' ? brief.title : ''} ${typeof brief.objective === 'string' ? brief.objective : ''}`
  for (const rule of TYPE_RULES) {
    if (rule.pattern.test(haystack)) return { type: rule.type, rule: rule.id, reason: rule.reason }
  }
  return { type: 'general', rule: null, reason: null }
}
