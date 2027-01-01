// Regression guards for the browser defects found in the Phase 5 review
// (docs/REFACTOR_PLAN.md §3-G). `client.js` is one 18k-line closure, so most of
// these are shape assertions on the bundle: they are cheap, they fail on the
// pre-fix source, and no other test in the suite can see the browser at all.
// The behavioural half (polling order, dialog focus, the dictionary helpers)
// lives in tests/client-hooks.test.js, which evaluates the same sources.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const source = readFileSync(path.join(root, 'client.js'), 'utf8')
const lines = source.split('\n')

const dictRange = (name) => {
  const start = lines.findIndex((line) => line.startsWith(`    const ${name} = {`))
  assert.notEqual(start, -1, `dictionary ${name} not found`)
  let end = -1
  for (let i = start + 1; i < lines.length; i++) if (lines[i] === '    }') { end = i; break }
  return [start, end]
}
const [zhStart, zhEnd] = dictRange('zh')
const [enStart, enEnd] = dictRange('en')
const keyRe = /^      (?:'([^']+)'|([A-Za-z_$][\w$]*)):\s/
const keysOf = (start, end) => {
  const out = []
  for (let i = start + 1; i < end; i++) {
    const match = keyRe.exec(lines[i])
    if (match) out.push(match[1] ?? match[2])
  }
  return out
}
const zhKeys = keysOf(zhStart, zhEnd)
const enKeys = keysOf(enStart, enEnd)
const cssStart = lines.findIndex((line) => line.startsWith('    const CSS = `'))
let cssEnd = -1
for (let i = cssStart + 1; i < lines.length; i++) if (lines[i] === '    `') { cssEnd = i; break }
const css = lines.slice(cssStart + 1, cssEnd).join('\n')
const body = lines
  .map((line, index) => ((index > zhStart && index < zhEnd)
    || (index > enStart && index < enEnd)
    || (index > cssStart && index < cssEnd) ? '' : line))
  .join('\n')

const count = (needle) => source.split(needle).length - 1
const dictLines = lines.filter((_, index) => (index > zhStart && index < zhEnd)
  || (index > enStart && index < enEnd))
const definedTwice = (key) => {
  const pattern = new RegExp(`^\\s{6}'?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'?:`)
  const found = dictLines.filter((line) => pattern.test(line))
  assert.equal(found.length, 2, `${key} is defined once per language`)
}

test('G1: commandPlaceholder is defined once per language', () => {
  assert.equal(count('commandPlaceholder:'), 2)
  assert.equal(count('palettePlaceholder:'), 2)
  // The command bar keeps the search text, the run's steer box keeps its own.
  assert.match(source, /'data-testid': 'command-input',\n\s+placeholder: t\('palettePlaceholder'\)/)
  assert.match(source, /placeholder: t\('commandPlaceholder'\)/)
})

test('G2: a warning whose `unmet` is a list renders names, never [object Object]', () => {
  assert.match(source, /Array\.isArray\(entry\.unmet\)/)
  assert.doesNotMatch(source, /n: entry\.unmet \?\?/)
  definedTwice('transitionWarn_dependencies.unmetNames')
})

test('G3: the diff row comment button stays reachable from the keyboard', () => {
  const rule = /\.wb-diff-add \{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.notEqual(rule, '', '.wb-diff-add rule exists')
  assert.doesNotMatch(rule, /visibility:hidden/)
  assert.match(rule, /opacity:0/)
  assert.match(css, /\.wb-diff-add:focus-visible \{ opacity:1; \}/)
})

test('G4: trackScrollEdges gives back the cleanup nothing used to call', () => {
  const start = lines.findIndex((line) => line.startsWith('    function trackScrollEdges(node)'))
  const end = lines.findIndex((line, index) => index > start && line === '    }')
  const fn = lines.slice(start, end + 1).join('\n')
  assert.match(fn, /observer\.disconnect\(\)/)
  assert.match(fn, /mutations\.disconnect\(\)/)
  assert.match(fn, /node\.removeEventListener\('scroll', sync\)/)
  assert.match(fn, /window\.removeEventListener\('resize', sync\)/)
  assert.match(fn, /delete node\.__wbEdges/)
  // Both strips go through the hook, which calls it on unmount.
  assert.match(source, /function useScrollEdges\(\)/)
  assert.equal(count('useScrollEdges()'), 3, 'defined once, used by the board and the project strip')
  assert.doesNotMatch(source, /React\.useCallback\(trackScrollEdges/)
})

test('G5: no poll may write a payload a newer request already replaced', () => {
  assert.match(source, /function useRequestSeq\(\)/)
  assert.match(source, /function usePolling\(task, intervalMs, enabled = true, nextTicket = null\)/)
  assert.match(source, /const guard = takeTicket\(\)/)
  assert.match(source, /if \(live && guard\.isCurrent\(\) && typeof write === 'function'\) write\(\)/)
  assert.match(source, /if \(!guard\.isCurrent\(\)\) return/)
  assert.match(source, /if \(guard\.isCurrent\(\)\) setOverview\(next\)/)
  assert.match(source, /if \(guard\.isCurrent\(\)\) setItems\(next\)/)
  assert.match(source, /selectedIdRef\.current === id && own\.isCurrent\(\)/)
  // The full refresh no longer depends on a filter it never read, which
  // restarted the 10s interval on every filter change.
  assert.doesNotMatch(source, /\}, \[projectFilter\]\)\n\n      const createProject/)
})

test('G6: list queries carry an explicit limit and say when they are cut off', () => {
  assert.match(source, /const LIST_LIMIT = 500/)
  assert.match(source, /params\.set\('limit', String\(limit\)\)/)
  assert.match(source, /'data-testid': 'work-truncated'/)
  definedTwice('listTruncated')
  assert.match(source, /\(boardItems \?\? \[\]\)\.length < LIST_LIMIT \? null/)
})

test('G7: a refused submit keeps what was typed', () => {
  assert.match(source, /const sent = await delegate\(\{/)
  assert.match(source, /if \(sent === true\) setObjective\(''\)/)
  assert.match(source, /t\('planRevised'\)\)\.then\(\(saved\) => \{ if \(saved === true\) onClose\(\) \}\)/)
  assert.doesNotMatch(source, /\}\), t\('planRevised'\)\)\n\s+onClose\(\)/)
})

test('G8: the server-side criteria.drafted effect has a label in both languages', () => {
  definedTwice('transitionEffect_criteria.drafted')
})

test('G10: a pinned theme re-declares every host token the panel reads', () => {
  // The panel takes its palette from the host's --dsw-* tokens, so following
  // the system needs no rules of its own. A pinned 浅色 / 深色 cannot change
  // what the host resolved on <body>, so it re-declares the tokens the panel
  // reads on .wb-root; a token read by a rule but missing from either block
  // would silently keep the host's value in that theme.
  const pinned = (theme) => {
    const start = css.indexOf(`.wb-root[data-theme="${theme}"] {`)
    assert.notEqual(start, -1, `no ${theme} block`)
    return css.slice(start, css.indexOf('}', start))
  }
  const light = pinned('light')
  const dark = pinned('dark')
  const read = [...new Set([...css.matchAll(/var\((--dsw-alias-[a-z0-9-]+)/g)].map((match) => match[1]))]
  assert.ok(read.length >= 30, `found ${read.length} host tokens in use`)
  for (const token of read) {
    // The value has to end at a semicolon: a declaration that runs into the
    // next one is dropped by the CSS parser, and the token then silently
    // keeps the host's value in the pinned theme.
    const declaration = new RegExp(`${token}:[^;}]+;`)
    assert.match(light, declaration, `${token} is pinned to light`)
    assert.match(dark, declaration, `${token} is pinned to dark`)
  }
  for (const [name, block] of [['light', light], ['dark', dark]]) {
    assert.ok(block.includes(`color-scheme:${name}`), `${name} sets color-scheme`)
    assert.ok(block.includes('--dsw-elevation-stroke-color:'), `${name} pins the elevation stroke`)
    assert.ok(block.includes('--dsh-scrollbar-thumb:'), `${name} pins the scrollbar thumb`)
  }
  // Nothing is themed rule by rule any more: a dark-scoped rule would be a
  // colour the two token blocks do not cover.
  assert.doesNotMatch(css, /prefers-color-scheme/, 'no prefers-color-scheme block')
  const scoped = [...css.matchAll(/\.wb-root\[data-theme="(?:dark|light)"\]([^{]*)\{/g)]
    .map((match) => match[1].trim())
    .filter((selector) => selector !== '')
  assert.deepEqual(scoped, [], 'no rule-level theme override')
  // The eight surfaces the review named, now token-driven: no literal colour.
  for (const selector of [
    '.wb-tag', '.wb-tag-danger', '.wb-failed-hint', '.wb-project-actions .wb-btn-danger',
    '.wb-btn-danger-solid', '.wb-project-attention', '.wb-btn-danger', '.wb-revision-details',
  ]) {
    const rules = [...css.matchAll(new RegExp(`\\${selector} \\{([^}]*)\\}`, 'g'))]
    assert.ok(rules.length > 0, `${selector} has a rule`)
    for (const [, declarations] of rules) {
      assert.doesNotMatch(declarations, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, `${selector} has no literal colour`)
    }
  }
})

test('G11: the two dictionaries stay in step and carry nothing dead', () => {
  assert.deepEqual(zhKeys.filter((key) => !enKeys.includes(key)), [], 'no zh-only keys')
  assert.deepEqual(enKeys.filter((key) => !zhKeys.includes(key)), [], 'no en-only keys')
  assert.equal(new Set(zhKeys).size, zhKeys.length, 'no duplicate zh keys')
  assert.equal(new Set(enKeys).size, enKeys.length, 'no duplicate en keys')
  // A scan that stops finding keys would make every assertion below it true
  // for the wrong reason.
  assert.ok(zhKeys.length >= 1500, `the zh dictionary was read (${zhKeys.length} keys)`)
  assert.ok(enKeys.length >= 1500, `the en dictionary was read (${enKeys.length} keys)`)

  // A key is alive when the panel spells it, when it belongs to a family the
  // panel builds at runtime, or when the server hands it to the panel.
  const prefixes = new Set()
  for (const match of body.matchAll(/(?:t|localeRef|dictLabel|text|hostT|fallbackT)\(\s*`([A-Za-z0-9_.-]*)\$\{/g)) {
    prefixes.add(match[1])
  }
  const families = ['route_keyword_', 'transitionWarn_', 'transitionEffect_']
  const walk = (dir, out = []) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) walk(full, out)
      else if (/\.(js|mjs|json|md|yml)$/.test(entry)) out.push(full)
    }
    return out
  }
  const server = [...walk(path.join(root, 'src')), path.join(root, 'index.js'), ...walk(path.join(root, 'packs'))]
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
  const dead = zhKeys.filter((key) => {
    if (body.includes(key)) return false
    if ([...prefixes].some((prefix) => prefix.length >= 2
      && key.startsWith(prefix) && key.length > prefix.length)) return false
    if (families.some((family) => key.startsWith(family))) return false
    return !server.includes(key)
  })
  assert.deepEqual(dead, [], 'no dictionary key without a reader')
})

test('G11: no stylesheet class is left without an element', () => {
  const classes = new Set()
  for (const match of css.matchAll(/\.((?:wb|dsh)-[A-Za-z0-9_-]+)/g)) classes.add(match[1])
  const dynamic = new Set()
  for (const match of body.matchAll(/`((?:wb|dsh)-[A-Za-z0-9_-]*)\$\{/g)) dynamic.add(match[1])
  for (const match of body.matchAll(/'((?:wb|dsh)-[A-Za-z0-9_-]*)' *\+/g)) dynamic.add(match[1])
  for (const match of body.matchAll(/\b((?:wb|dsh)-[A-Za-z0-9_-]*)\$\{/g)) dynamic.add(match[1])
  const dead = [...classes].filter((name) => !body.includes(name)
    && ![...dynamic].some((prefix) => name.startsWith(prefix) && name.length > prefix.length))
  assert.deepEqual(dead, [], 'no CSS class without an element')
})

test('G11: the page keeps its main landmark', () => {
  assert.match(source, /h\('main', \{ className: 'wb-main' \},/)
  assert.doesNotMatch(source, /h\('main', \{\n\s+className: 'wb-main',\n\s+role: 'tabpanel'/)
  assert.match(source, /className: 'wb-main-panel',\n\s+role: 'tabpanel'/)
})

test('G11: board lanes are keyed by the group id, not by its title', () => {
  assert.match(source, /key: `project:\$\{project\.id\}`/)
  assert.match(source, /key: `priority:\$\{item\.priority\}`/)
  assert.doesNotMatch(source, /lanes\.find\(\(entry\) => entry\.key === label\)/)
})

test('G11: a batch move reports what failed and keeps those cards selected', () => {
  definedTwice('batchFailedSome')
  assert.match(source, /setSelected\(Object\.fromEntries\(failed\.map/)
  assert.doesNotMatch(source, /catch \{ \/\* a stale card keeps its state/)
})

test('G11: the roster is only read on the tab that shows it', () => {
  assert.match(source, /if \(tab !== 'team'\) return undefined\n\s+let live = true\n\s+queries\.team\(\)/)
})

test('G11: scripted jumps honour prefers-reduced-motion', () => {
  assert.match(source, /function scrollBehavior\(\)/)
  assert.equal(count("behavior: scrollBehavior(), block: 'start'"), 2)
  assert.doesNotMatch(source, /behavior: 'smooth'/)
})

test('S5-1b: a commit_failed workspace offers retry and an explicit abandon', () => {
  definedTwice('runWorkspaceStatus_commit_failed')
  definedTwice('retryWorkspaceCommit')
  definedTwice('abandonWorkspace')
  assert.match(source, /retryWorkspaceCommit: \(body\) => call\('\/commands\/retry-workspace-commit', body\)/)
  assert.match(source, /const commitFailed = workspace\?\.status === 'commit_failed'/)
  assert.match(source, /commands\.retryWorkspaceCommit\(\{ runId: run\.id \}\)/)
  assert.match(source, /commands\.cleanupWorkspace\(\{ runId, force: true \}\)/)
  assert.match(source, /'data-testid': `run-workspace-abandon-\$\{run\.id\}`/)
  assert.match(source, /testid: 'abandon-workspace-confirm'/)
  // The plain remove would answer 409, so it is not offered at all.
  assert.match(source, /commitFailed \|\| workspace\.status === 'removed' \|\| !workspaceTerminal \? null/)
  // The error the workspace carries is shown, not just the status word.
  assert.match(source, /typeof workspace\.error === 'string' && workspace\.error !== ''/)
})

test('S5-1c: the Library lists the method playbooks by phase', () => {
  assert.match(source, /playbooks: \(\) => call\('\/queries\/playbooks'\)/)
  assert.match(source, /function methodPhases\(list\)/)
  assert.match(source, /'data-testid': 'library-methods'/)
  assert.match(source, /'data-testid': `library-method-phase-\$\{phase\}`/)
  assert.match(source, /'data-testid': `library-method-toggle-\$\{entry\.id\}`/)
  assert.match(source, /renderMarkdown\(entry\.content \?\? ''/)
  assert.match(source, /entry\.referencedBy/)
  definedTwice('libraryMethods')
  definedTwice('playbookReferencedBy')
  definedTwice('playbookUnreferenced')
})

test('an unauthenticated panel session says so instead of "出错了"', () => {
  assert.match(source, /error\.code = 'PANEL_UNAUTHENTICATED'/)
  assert.match(source, /function isAuthError\(error\)/)
  assert.match(source, /response\.status === 401 \|\| response\.status === 403/)
  assert.match(source, /'data-testid': isAuthError\(error\) \? 'panel-auth' : 'panel-token'/)
  assert.match(source, /'data-testid': 'auth-banner'/)
  definedTwice('authTitle')
  definedTwice('authBody')
  assert.match(source, /if \(isAuthError\(error\)\) return t\('authTitle'\)/)
})

test('a host without a connection service: the panel sends its token, and asks for one when the API refuses', () => {
  assert.match(source, /const TOKEN_HEADER = 'x-workbench-token'/)
  assert.match(source, /if \(presented !== null\) headers\[TOKEN_HEADER\] = presented/)
  // A refusal that arrives after the token was changed is about the old one.
  assert.match(source, /if \(presented === readToken\(\)\) announceToken\(\{ needed: true, rejected: presented !== null \}\)/)
  assert.match(source, /function isTokenError\(error\)/)
  assert.match(source, /function TokenDialog\(\{ t, rejected, onConfirm \}\)/)
  assert.match(source, /'data-testid': 'token-dialog'/)
  assert.match(source, /tokenPrompt\.needed \? h\(TokenDialog, \{/)
  assert.match(source, /if \(isTokenError\(error\)\) return t\('tokenTitle'\)/)
  definedTwice('tokenTitle')
  definedTwice('tokenBody')
  definedTwice('tokenRejected')
})

test('the trigger form can set a secret and never reads one back', () => {
  // The field may carry its own attributes (the panel's field class) between
  // the type and the value; what matters is that it is a password field bound
  // to what was typed, and that nothing reads a stored secret back.
  assert.match(source, /type: 'password',[^}]*value: form\.secret, 'data-testid': 'trigger-secret'/)
  assert.match(source, /\.\.\.\(form\.secret === '' \? \{\} : \{ secret: form\.secret \}\)/)
  assert.match(source, /trigger\.hasSecret === true/)
  definedTwice('triggerSecret')
  definedTwice('triggerHasSecret')
  assert.doesNotMatch(source, /trigger\.secret\b/)
})

test('S5-3: the palette list is built once per change, not once per poll', () => {
  assert.match(source, /const paletteEntries = React\.useMemo\(\(\) => \{/)
  assert.match(source, /return entries\n\s+\}, \[paletteOpen, boardItems, projects, catalog, tab, locale, t, openTask, clearSelection, selectTab\]\)/)
  // The actions it closes over have to be stable, or the memo rebuilds anyway.
  assert.match(source, /const openTask = React\.useCallback\(\(id\) => \{/)
})

test('S5-3: the three shared hooks exist and are each used', () => {
  assert.match(source, /function useWorkbenchData\(\)/)
  assert.match(source, /function usePolling\(task, intervalMs, enabled = true, nextTicket = null\)/)
  assert.match(source, /function useDialog\(\{ onClose, openerSelector, fallbackSelector, confirmedRef = null \}\)/)
  assert.equal(count('useWorkbenchData()'), 2, 'defined once, used once')
  assert.equal(count('usePolling('), 5, 'defined once, used by the four polls')
  assert.match(source, /usePolling\(loadAll, 10000, true, nextTicket\)/)
  assert.match(source, /usePolling\(loadOverview, 2000, true, nextTicket\)/)
  assert.match(source, /usePolling\(loadItems, 2500, tab === 'work'/)
  assert.match(source, /usePolling\(async \(guard\) => \{/)
  assert.equal(count('useDialog({'), 3, 'defined once, used by both confirmation dialogs')
})

test('S5-3: every room tab is its own component', () => {
  for (const room of ['Brief', 'Progress', 'Deliverables', 'Evidence', 'Plan']) {
    assert.match(source, new RegExp(`function ${room}Room\\(props\\)`))
  }
  assert.match(source, /const roomBody = room === 'brief' \? h\(BriefRoom, rooms\)/)
  assert.match(source, /: h\(PlanRoom, rooms\)/)
  assert.match(source, /function roomLayout\(id, children, rail\)/)
  // The five trees are no longer built side by side in the room.
  assert.doesNotMatch(source, /room === 'brief' \? withRail\('brief'/)
})

test('S8: the board offers "completed" only when the server says the task could be completed', () => {
  assert.match(source, /const canMoveItem = \(item, to\) => canMove\(item\.status, to\)\n\s+&& \(to !== 'completed' \|\| item\.completion\?\.ok === true\)/)
  // Every way a card moves goes through that gate: the select, the drag and
  // the move action itself.
  assert.match(source, /!canMoveItem\(item, to\)\) return/)
  assert.match(source, /targetStatusFor\(item, column\) === null\) return/)
  assert.match(source, /\.filter\(\(target\) => canMoveItem\(item, target\)\)/)
  // And the option that is there but disabled says what is missing.
  assert.match(source, /const blockedComplete = item\.status === 'awaiting_review'[\s\S]{0,140}completionBlockText\(item\.completion, t\)/)
  assert.match(source, /key: 'completed-blocked', value: 'completed', disabled: true/)
})

test('S8: a refused action is routed by the kind of conflict, not shown as one message', () => {
  assert.match(source, /const notice = conflictNotice\(cause, t\)/)
  assert.match(source, /showNotice\(notice\.text, notice\.ms, null, \{ tone: notice\.tone, detail: notice\.detail \}\)/)
  for (const reason of ['no_acceptance_criteria', 'deliverable_not_accepted', 'dependencies_unmet', 'task_closed', 'lease_held']) {
    assert.match(source, new RegExp(`reason === '${reason}'`))
  }
})

test('S8: the room reads a live run once per tick, however many panels show it', () => {
  assert.match(source, /const runStore = createRunStore\(\(runId\) => queries\.run\(runId\)\)/)
  assert.equal(count('useRunDetail(runId, revision, live)'), 3, 'defined once, used by the two panels')
  assert.match(source, /live: run\.status === 'running' \|\| run\.status === 'waiting_approval'/)
  assert.match(source, /live: activeRun\.status === 'running' \|\| activeRun\.status === 'waiting_approval'/)
})

test('S8: a page that cannot write, or runs on the simulator, says so above every tab', () => {
  assert.match(source, /settings\.process\?\.mode === 'standby'/)
  assert.match(source, /'data-testid': 'banner-standby'/)
  assert.match(source, /settings\.runtime\?\.selected === 'local'/)
  assert.match(source, /'data-testid': 'banner-simulator'/)
  assert.match(source, /backups: \(\) => call\('\/queries\/backups'\)/)
  assert.match(source, /'data-testid': 'backups-list'/)
})

test('S9: every automatic completion can be undone where it is confirmed', () => {
  // Accepting the delivery closes the task when the gate passes.
  assert.match(source, /completed = result\?\.completed === true/)
  assert.match(source, /if \(completed\) onAutoCompleted\?\.\(\)/)
  // So does applying an auto review.
  assert.match(source, /const applyAutoReview = \(\) => act\([\s\S]{0,420}result\?\.status === 'completed'\) onAutoCompleted\?\.\(\)/)
  // Both go through the one undo, which reopens the task.
  assert.equal(count('onAutoCompleted: () => offerCompleteUndo(true)'), 2)
  assert.match(source, /const offerCompleteUndo = \(automatic = false\) => \{[\s\S]{0,120}automatic \? t\('workAutoCompleted'\) : t\('workCompleted'\)[\s\S]{0,260}commands\.reopenWorkItem/)
})

test('S9: a create that fails after the task exists opens the draft instead of leaving it behind', () => {
  assert.match(source, /let current = created\n\s+try \{/)
  assert.match(source, /\} catch \(cause\) \{[\s\S]{0,500}showNotice\(fmt\(t\('draftKeptAfterFailure'\)/)
  assert.match(source, /t\('draftKeptAfterFailure'\), \{ title: created\.title \}\), 10000, null, \{\n\s+tone: 'error',/)
})

test('S9: no poll stacks a second request on one that has not answered', () => {
  assert.match(source, /pendingSince !== null && Date\.now\(\) - pendingSince < POLL_STACK_LIMIT_MS/)
  assert.match(source, /const tick = \(\) => \{\n\s+if \(pending\) return\n\s+pending = true/)
  assert.match(source, /const runs = useRunSummaries\(activeRunIds, liveRunIds\)/)
  // The hook lives inside the store: the board calling a bare name that
  // nothing binds is a ReferenceError the first time the board renders.
  assert.match(source, /const useRunSummaries = runStore\.useRunSummaries/)
  assert.doesNotMatch(source, /setRunTick/)
})

// ── the three changes of this round ──────────────────────────────────────────
// What they do is proven through the harness in tests/client-timeouts.test.js,
// tests/client-diff.test.js and tests/client-focus.test.js; these keep the
// shapes the whole bundle relies on from being edited away.
test('every request has a deadline, and a timeout is a failure of its own', () => {
  assert.match(source, /const REQUEST_TIMEOUT_MS = 30000/)
  assert.match(source, /const LONG_REQUEST_TIMEOUT_MS = 5 \* 60 \* 1000/)
  assert.match(source, /const REQUEST_TIMEOUTS = new Map\(/)
  assert.match(source, /\['\/commands\/draft-brief', DRAFT_REQUEST_TIMEOUT_MS\]/)
  assert.match(source, /\['\/commands\/auto-review', REVIEW_REQUEST_TIMEOUT_MS\]/)
  assert.match(source, /error\.code = 'TIMEOUT'/)
  assert.match(source, /signal: controller\.signal/)
  assert.match(source, /clearTimeout\(timer\)/)
  // The command's own notice says it; the red banner keeps its meaning.
  assert.match(source, /cause\?\.code === 'TIMEOUT' \? t\('actionTimedOut'\)/)
  definedTwice('actionTimedOut')
  assert.match(source, /'data-testid': 'connection-banner'/)
  assert.match(source, /const connectionLost = fullPollFailed \|\| overviewPollFailed/)
  definedTwice('connectionLost')
})

test('a large change set is drawn in pieces', () => {
  assert.match(source, /const DIFF_FILES_SHOWN = 50/)
  assert.match(source, /const DIFF_LINES_SHOWN = 500/)
  assert.match(source, /'data-testid': 'diff-more-files'/)
  assert.match(source, /'data-testid': 'diff-truncated'/)
  assert.match(source, /'data-testid': 'deliverable-unreadable'/)
  // The notice no longer counts files: it also covers a document cut by size.
  assert.doesNotMatch(source, /fmt\(t\('diffTruncated'\)/)
  definedTwice('diffMoreFiles')
  definedTwice('diffTooLarge')
})

test('the inbox lists tasks, not entries', () => {
  // The count is of task rows (one per task, however many things it waits on),
  // and of the rows still live — a snoozed row is not waiting on anyone.
  assert.match(source, /const pendingCount = liveNeeds\.length/)
  assert.doesNotMatch(source, /\bneeds\.length/)
  assert.doesNotMatch(source, /\bneeds\.slice/)
  assert.match(source, /'data-testid': `focus-row-\$\{entry\.itemId\}`/)
  definedTwice('focusWaitingApprovals')
})
