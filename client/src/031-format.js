    const LOCALE_KEY = 'wb-locale'
    function localePreference() {
      try {
        const value = window.localStorage.getItem(LOCALE_KEY)
        return value === 'zh' || value === 'en' ? value : 'auto'
      } catch {
        return 'auto'
      }
    }

    function uiLocale() {
      const pinned = localePreference()
      if (pinned !== 'auto') return pinned
      const lang = typeof document === 'undefined' ? '' : document.documentElement?.lang
      return typeof lang === 'string' && lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
    }

    // In-page jumps (a diff's file list, a document outline) glide by default.
    // A reader who asked the system for reduced motion gets the same jump
    // without the travel: the stylesheet already drops every transition and
    // every smooth scroll, and a scripted one would override that choice.
    function scrollBehavior() {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true ? 'auto' : 'smooth'
      } catch {
        return 'smooth'
      }
    }

    // `t` is accepted for call sites that pass the active translator; the
    // locale itself still comes from the document so existing callers keep
    // their one-argument form.
    function shortTime(iso, t = localeRef) {
      if (typeof iso !== 'string') return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return iso
      if (uiLocale() === 'zh') {
        // Assemble the parts explicitly: ICU renders numeric zh-CN month/day
        // as `11/17`, while the UI wants `11月17日 23:27`.
        const parts = new Intl.DateTimeFormat('zh-CN', {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }).formatToParts(date)
        const part = (type) => parts.find((entry) => entry.type === type)?.value ?? ''
        return `${part('month')}月${part('day')}日 ${part('hour')}:${part('minute')}`
      }
      return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    }

    // A log that groups its rows by day says the date once and then only the
    // clock: 53 events inside one minute printed the same `11月19日 01:04` 53
    // times down the right edge — a column of identical strings reads as
    // noise, not as time. The day labels come from `dayLabel` / `localDayKey`
    // above, so the room feed says 今天 and 昨天 exactly like the focus list.
    function clockTime(iso) {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      if (uiLocale() === 'zh') {
        const parts = new Intl.DateTimeFormat('zh-CN', {
          hour: '2-digit', minute: '2-digit',
        }).formatToParts(date)
        const part = (type) => parts.find((entry) => entry.type === type)?.value ?? ''
        return `${part('hour')}:${part('minute')}`
      }
      return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    }

    // A queue asks "how long has this waited", not "when": round to the
    // coarsest unit that still reads as a duration, and call sub-minute waits
    // "just now" instead of showing `0 min`.
    function elapsedTime(iso, t = localeRef) {
      const then = new Date(iso).getTime()
      if (!Number.isFinite(then)) return ''
      const minutes = Math.max(0, Math.round((Date.now() - then) / 60000))
      if (minutes < 1) return t('justNow')
      if (minutes < 60) return fmt(t('minutesAgo'), { n: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return fmt(t('hoursAgo'), { n: hours })
      return fmt(t('daysAgo'), { n: Math.round(hours / 24) })
    }

    // A card says when it last moved, not how long it waited: `17 分钟` next to
    // a task type reads as a duration, so the card needs the `…前` form of the
    // same rounding.
    function elapsedAgo(iso, t = localeRef) {
      const then = new Date(iso).getTime()
      if (!Number.isFinite(then)) return ''
      const minutes = Math.max(0, Math.round((Date.now() - then) / 60000))
      if (minutes < 1) return t('justNow')
      if (minutes < 60) return fmt(t('minutesAgoSuffix'), { n: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return fmt(t('hoursAgoSuffix'), { n: hours })
      return fmt(t('daysAgoSuffix'), { n: Math.round(hours / 24) })
    }

    // A failed request is explained by its code, never by the transport text:
    // `Failed to fetch` and raw API routes belong in the `title` attribute.
    function errorTitle(error, t = localeRef) {
      if (error === null || error === undefined) return t('error')
      if (error.code === undefined) return t('loadingFailed')
      if (isAuthError(error)) return t('authTitle')
      if (isTokenError(error)) return t('tokenTitle')
      if (error.code === 'UNAVAILABLE') return t('errorUnavailable')
      if (error.code === 'VALIDATION') return t('errorValidation')
      if (error.code === 'NOT_FOUND') return t('errorNotFound')
      if (error.code === 'INTERNAL') return t('errorInternal')
      return t('error')
    }

    /**
     * What a backup on disk carries besides the database: its deliverable and
     * attachment files, or nothing.
     */
    function backupFilesText(files, t = localeRef) {
      if (files === null || files === undefined) return t('backupFilesNone')
      if (files.failed !== undefined) return t('backupFilesFailed')
      return fmt(t('backupFiles'), { count: files.count ?? 0, size: formatBytes(files.bytes ?? 0) })
    }

    /**
     * Why a task cannot be completed, in one sentence, from the server's own
     * completion summary. An empty string means the gate is open.
     */
    function completionBlockText(completion, t = localeRef) {
      if (completion === null || completion === undefined || completion.ok === true) return ''
      const count = Number(completion.unmet) || 0
      if (completion.reason === 'no_acceptance_criteria') return t('completeBlockedNoCriteria')
      if (completion.reason === 'deliverable_not_accepted') return t('completeBlockedDeliverable')
      return count === 1 ? t('completeBlockedOne') : fmt(t('completeBlocked'), { count })
    }

    /**
     * What a refused command was refused for. A CONFLICT is several different
     * things — a stale revision, a closed completion gate, a closed task, a
     * refused plan edit — and "someone else changed this" is wrong for most of
     * them. The server says which in `details`; this turns that into one
     * sentence and keeps the server's own words as the tooltip.
     */
    function conflictNotice(error, t = localeRef) {
      const details = error?.details ?? null
      const message = String(error?.message ?? '')
      const reason = details?.reason ?? null
      const refused = (text, ms = 7000) => ({ text, ms, tone: 'error', detail: message })
      if (reason === 'no_acceptance_criteria') return refused(t('conflictNoCriteria'))
      if (reason === 'deliverable_not_accepted') return refused(t('conflictDeliverable'))
      if (reason === 'dependencies_unmet') return refused(t('conflictDependencies'))
      if (reason === 'lease_held') return refused(t('conflictLeaseHeld'), 8000)
      if (reason === 'task_closed') {
        return refused(fmt(t('conflictTaskClosed'), { status: statusLabel(details.status, t) }))
      }
      // The completion gate lists the criteria it could not accept. An empty
      // list with that reason is the "no criteria" case above.
      if (reason === 'unverified_criteria' || (reason === null && Array.isArray(details?.unmet))) {
        const count = Array.isArray(details.unmet) ? details.unmet.length : Number(details?.unmet) || 0
        return refused(count === 1 ? t('conflictCriteriaOne') : fmt(t('conflictCriteria'), { count }))
      }
      if (/cycle/.test(message)) return { text: t('planCycleHint'), ms: 4000, tone: null, detail: null }
      if (/already exists/.test(message)) return { text: t('dependencyExists'), ms: 3000, tone: null, detail: null }
      if (details?.from !== undefined && details?.to !== undefined) {
        return refused(fmt(t('conflictTransition'), {
          from: statusLabel(details.from, t), to: statusLabel(details.to, t),
        }))
      }
      if (details?.expectedRevision !== undefined && details?.actualRevision !== undefined) {
        return { text: t('conflict'), ms: 3000, tone: null, detail: null }
      }
      return refused(t('conflictRefused'), 8000)
    }

    /**
     * Compact elapsed time: one decimal below 10 s (`1.2 秒`), whole seconds
     * up to a minute, then minutes and seconds (`2 分 10 秒`). Missing or
     * inverted timestamps yield an empty string so the caller can omit it.
     */
    function durationText(startIso, endIso, t = localeRef) {
      const start = Date.parse(startIso)
      const end = Date.parse(endIso)
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return ''
      const seconds = (end - start) / 1000
      if (seconds < 10) {
        const tenths = Math.round(seconds * 10) / 10
        // 9.96 s rounds to 10.0; fall through to the whole-second form.
        if (tenths < 10) return fmt(t('durationSeconds'), { value: tenths.toFixed(1) })
      }
      const total = Math.round(seconds)
      if (total < 60) return fmt(t('durationSeconds'), { value: total })
      const minutes = Math.floor(total / 60)
      const rest = total % 60
      return rest === 0
        ? fmt(t('durationMinutes'), { minutes })
        : fmt(t('durationMinutesSeconds'), { minutes, seconds: rest })
    }

    const RUNTIME_VERDICT_SUMMARY = /^Runtime finished "(.*)" without a human verdict$/

    /** Runtime summaries embed the English run title; human notes stay verbatim. */
    function verificationSummaryText(summary, t = localeRef) {
      if (typeof summary !== 'string' || summary === '') return ''
      const match = RUNTIME_VERDICT_SUMMARY.exec(summary)
      return match === null
        ? summary
        : fmt(t('verificationRuntimeSummary'), { stage: runNameLabel(match[1], t) })
    }

    const REPORT_EVIDENCE_URI = /^workbench:\/\/assignment\/([^/]+)\/report\.json$/

    /** Report evidence names its assignment so the record can open the JSON. */
    function reportEvidenceId(path) {
      if (typeof path !== 'string') return null
      const match = REPORT_EVIDENCE_URI.exec(path)
      return match === null ? null : match[1]
    }

    /** A path that has to wrap should break at its separators, not between
     *  two letters of a directory name. Zero-width spaces after each `/` or
     *  `\` give the browser those break opportunities; `overflow-wrap` stays
     *  as the fallback for a segment that is still too long. */
    function breakablePath(value) {
      const text = String(value)
      return /[/\\]/.test(text) ? text.replace(/([/\\])/g, '$1\u200b') : text
    }

    /** `workbench://…/report.json` becomes a readable token; other paths keep
     *  their last segment. The full path always lives in the element's title. */
    function evidenceToken(path, t = localeRef) {
      if (typeof path !== 'string' || path === '') return ''
      if (reportEvidenceId(path) !== null) {
        return fmt(t('verificationReport'), { name: 'report.json' })
      }
      return path.split('/').filter((part) => part !== '').pop() ?? path
    }

    /**
     * ARIA tabs need two behaviours on top of the roles: one tab in the tab
     * order (the selected one) and arrow keys that move both selection and
     * focus. The main navigation has done that since its own round; the room
     * and project tab bars declared `role="tab"` but left every tab tabbable
     * and ignored the arrows, so a keyboard reader walked five stops to reach
     * the panel and the pattern's own keys did nothing.
     */
    const tabKeyHandler = (ids, current, select, testidPrefix) => (event) => {
      const index = ids.indexOf(current)
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      let next = null
      if (step !== 0) next = (index + step + ids.length) % ids.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = ids.length - 1
      if (next === null) return
      event.preventDefault()
      const id = ids[next]
      select(id)
      // Wait for the selected state to paint, so the roving tabIndex has
      // already moved to the destination when focus lands on it — but not on
      // rAF alone: a throttled tab never runs it, and then the selection moved
      // while the focus ring stayed on the old tab, so the next arrow key
      // stepped from the selection and the two drifted apart. focusTestId
      // retries on timers for exactly that case.
      focusTestId(`${testidPrefix}${id}`)
    }

    /**
     * Saving a deliverable to a project used to cache a machine sentence in the
     * knowledge body ("Artifact art_… · application/json · 491 bytes"). It is
     * English for every reader, and it repeats what the row already shows
     * (title, kind, workbench:// pointer) and what the deliverable tab repeats
     * in the reader's units. Rows written before the fix still carry it.
     */
    const legacyArtifactBody = (body) => typeof body === 'string'
      && /^Artifact art_[0-9a-f]{24} · \S+ · \d+ bytes$/.test(body)

    /** Humanized byte count (`320.0 KB`) for the backup result row. */
    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value < 0) return ''
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let size = value
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024
        unit += 1
      }
      return unit === 0 ? `${Math.round(size)} B` : `${size.toFixed(1)} ${units[unit]}`
    }

    /**
     * A chosen file as base64, without the `data:<mime>;base64,` prefix a
     * FileReader puts in front of it. The server takes the bytes and decides
     * the type itself, so the prefix would only be something to strip.
     */
    function fileToBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : ''
          const comma = result.indexOf(',')
          if (comma === -1) {
            reject(new Error('the file could not be read'))
            return
          }
          resolve(result.slice(comma + 1))
        }
        reader.onerror = () => reject(reader.error ?? new Error('the file could not be read'))
        reader.readAsDataURL(file)
      })
    }

    /** Settings facts translate known machine values; unknown ones pass through. */
    function journalModeText(mode, t = localeRef) {
      if (typeof mode !== 'string' || mode === '') return mode ?? ''
      return mode.toLowerCase() === 'wal' ? t('journalWal') : mode
    }

    /** Adapter state is a short pill; the English reason stays in `title` only. */
    function adapterState(adapter, t = localeRef) {
      if (adapter.available === true) return { label: t('adapterAvailable'), hint: null }
      const reason = typeof adapter.reason === 'string' ? adapter.reason : ''
      return {
        label: t('adapterDisabled'),
        hint: /^disabled\b/i.test(reason) ? t('adapterDisabledHint') : t('adapterUnavailable'),
      }
    }

    /** Only this permanent engine error is translated; the raw text stays in `title`. */
    function outboxErrorText(message, t = localeRef) {
      const raw = String(message ?? '')
      if (/can only start from queued or in_progress/i.test(raw)) return t('outboxStaleStatus')
      const assignment = /^assignment is ([a-z_]+)$/.exec(raw)
      if (assignment !== null) {
        const code = assignment[1]
        // The status may be a run status (run_completed) or a task status
        // (completed); both read better than the raw code.
        const status = dictLabel(`runStatus_${code}`, '', t) || dictLabel(`status_${code}`, '', t)
        return status === ''
          ? t('outboxSkippedAssignmentGeneric')
          : fmt(t('outboxSkippedAssignment'), { status })
      }
      if (raw === 'assignment no longer exists') return t('outboxSkippedMissingAssignment')
      if (raw.startsWith('kind ')) return t('outboxSkippedKind')
      return raw
    }

    /**
     * Split `text` around every case-insensitive occurrence of `needle`, marking
     * each hit with a `<mark>`. An empty needle returns the plain string; nothing
     * is injected as HTML, so the source text stays inert.
     */
    function highlight(text, needle) {
      const source = String(text ?? '')
      const query = String(needle ?? '')
      if (query === '') return source
      const lower = source.toLowerCase()
      const target = query.toLowerCase()
      if (target === '') return source
      const parts = []
      let cursor = 0
      let at = lower.indexOf(target)
      while (at !== -1) {
        if (at > cursor) parts.push(source.slice(cursor, at))
        parts.push(h('mark', { key: `mark-${at}`, className: 'wb-mark' },
          source.slice(at, at + target.length)))
        cursor = at + target.length
        at = lower.indexOf(target, cursor)
      }
      if (parts.length === 0) return source
      if (cursor < source.length) parts.push(source.slice(cursor))
      return parts
    }

    /** `null` when the approval never expires; otherwise the countdown text. */
    function expiryText(approval, t = localeRef) {
      const raw = approval?.expiresAt
      if (raw === undefined || raw === null || raw === '') return null
      const at = Date.parse(raw)
      if (!Number.isFinite(at)) return null
      if (at <= Date.now()) return t('approvalExpired')
      const minutes = Math.max(1, Math.round((at - Date.now()) / 60000))
      const duration = minutes < 60
        ? fmt(t('minutesAgo'), { n: minutes })
        : fmt(t('hoursAgo'), { n: Math.round(minutes / 60) })
      return fmt(t('approvalExpiresIn'), { duration })
    }

    function approvalExpired(approval) {
      const at = Date.parse(approval?.expiresAt)
      return Number.isFinite(at) && at <= Date.now()
    }

    /** Same 24-hour line the notification feed uses for `critical`. */
    function approvalExpiringSoon(approval) {
      const at = Date.parse(approval?.expiresAt)
      return Number.isFinite(at) && at - Date.now() <= 24 * 60 * 60 * 1000
    }

    /**
     * The old server wrote criterion_verified + verification.recorded as a pair
     * for one human verdict. Drop the second row of such a pair when it names
     * the same criterion within five seconds, and report how many were merged.
     */
    // Feeds render newest-first, so the pair arrives as recorded→verified;
    // ascending callers see verified→recorded. Either order is one verdict.
    function isDuplicateVerdict(first, second) {
      const types = `${first?.type ?? ''}|${second?.type ?? ''}`
      if (types !== 'work_item.criterion_verified|verification.recorded'
        && types !== 'verification.recorded|work_item.criterion_verified') return false
      const left = first.payload?.criterionId
      const right = second.payload?.criterionId
      if (left === undefined || left === null || left !== right) return false
      const a = Date.parse(first.occurredAt)
      const b = Date.parse(second.occurredAt)
      return Number.isFinite(a) && Number.isFinite(b) && Math.abs(b - a) <= 5000
    }

    function collapseDuplicateEvents(events) {
      const list = events ?? []
      const kept = []
      let collapsed = 0
      let previous = null
      for (const event of list) {
        if (previous !== null && isDuplicateVerdict(previous, event)) {
          collapsed += 1
          previous = event
          continue
        }
        kept.push(event)
        previous = event
      }
      return { events: kept, collapsed }
    }

    /** Local calendar day key (`2026-11-17`), so grouping follows the user's timezone. */
    function localDayKey(date) {
      return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
    }

    /** Divider label for the feed: 今天/昨天/M月D日 (Today/Yesterday/MMM D). */
    function dayLabel(date, t = localeRef) {
      const now = new Date()
      const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate())
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      const diff = Math.round((todayStart.getTime() - dayStart.getTime()) / 86400000)
      if (diff === 0) return t('today')
      if (diff === 1) return t('yesterday')
      if (uiLocale() === 'zh') return `${date.getMonth() + 1}月${date.getDate()}日`
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    }

    /** Substitutes `{name}` placeholders; missing values become an empty string. */
    function fmt(template, values = {}) {
      return String(template ?? '').replace(/\{(\w+)\}/g, (match, key) => (
        values[key] === undefined || values[key] === null ? '' : String(values[key])
      ))
    }

    // `t` is `localeRef` at render time. Unknown keys come back as the key
    // itself, so every helper falls back to the raw machine value instead of
    // leaking a placeholder-looking token into the UI.
    function dictLabel(key, fallback, t = localeRef) {
      const value = t(key)
      return value === key ? fallback : value
    }

    /** Counting a noun: English needs a singular form, Chinese does not, so
     *  every counted noun carries a "1" variant in the dictionary and the
     *  helper picks it. An unknown one-key falls back to the counted text. */
    function countLabel(count, oneKey, manyKey, t = localeRef) {
      const one = t(oneKey)
      if (count === 1 && one !== oneKey) return one
      return fmt(t(manyKey), { n: count, count })
    }

    const text = (key, fallback, values, t = localeRef) => {
      const template = t(key)
      return template === key ? fallback : fmt(template, values)
    }

    function statusLabel(status, t = localeRef) {
      return status ? dictLabel(`status_${status}`, status, t) : ''
    }

    function gateLabelText(gate, t = localeRef) {
      if (gate === 'accepted') return t('gateAccepted')
      if (gate === 'artifact') return t('gateArtifact')
      return t('gateCompleted')
    }

    /** The inbox is a real project whose stored title is English; the panel's
     *  own language wins wherever a project name is shown. */
    function projectTitle(project, t = localeRef) {
      if (project === null || project === undefined) return ''
      return project.id === 'prj_inbox' ? t('inboxTitle') : (project.title ?? '')
    }

    /** The same rule for the sentence under a project's title. The inbox's
     *  stored description is an English seed sentence; no path in the panel
     *  edits that column (the brief lives in contextJson), so the panel's
     *  language wins here too and its detail page stops opening in English. */
    function projectDescription(project, t = localeRef) {
      if (project === null || project === undefined) return ''
      return project.id === 'prj_inbox' ? t('inboxLead') : (project.description ?? '')
    }

    function criterionStatusText(status, t = localeRef) {
      return status ? dictLabel(`criterion_${status}`, status, t) : ''
    }

    function reviewStatusLabel(status, t = localeRef) {
      return status ? dictLabel(`artifactReview_${status}`, status, t) : ''
    }

    /** A review note is the reviewer's own words and is shown as written. The
     *  one note the server writes itself gets the panel's language. */
    function reviewNoteText(note, t = localeRef) {
      if (note === 'auto review passed every required criterion') return t('reviewNoteAuto')
      return typeof note === 'string' ? note : ''
    }

    /** What a merge that did not merge means, in the panel's words; `null`
     *  when it merged. `done` marks the one refusal that needs no second
     *  try: the branch was already in the target. */
    function mergeOutcome(result, t = localeRef) {
      if (result?.merged === true) return null
      const reason = result?.reason ?? 'unknown'
      switch (reason) {
        case 'dirty':
          return Number.isFinite(result.files)
            ? { text: fmt(t('mergeRefused_dirty'), { n: result.files }), tone: 'error' }
            : { text: fmt(t('mergeRefused_other'), { reason }), tone: 'error' }
        case 'detached':
          return { text: t('mergeRefused_detached'), tone: 'error' }
        case 'in_progress':
          return { text: t('mergeRefused_in_progress'), tone: 'error' }
        case 'no_branch':
          return { text: fmt(t('mergeRefused_no_branch'), { branch: result.branch ?? '' }), tone: 'error' }
        case 'already_merged':
          return {
            text: fmt(t('mergeRefused_already_merged'), { branch: result.branch ?? '', into: result.into ?? '' }),
            tone: 'muted', done: true,
          }
        case 'refused':
          // Git's own words stay in the tooltip; the sentence says what happened.
          return { text: t('mergeRefused_refused'), tone: 'error', detail: result.detail ?? null }
        default:
          return { text: fmt(t('mergeRefused_other'), { reason }), tone: 'error' }
      }
    }

    /** What a refused request said, in the server's own words when it gave
     *  any; the panel's generic title when it only carries a code. */
    function causeText(error, t = localeRef) {
      const message = error?.message
      return typeof message === 'string' && message !== '' ? message : errorTitle(error, t)
    }

    /**
     * What a staged restore answers. A restore never touches the running
     * store; the text says which backup was staged and, when the server made
     * one, which copy of the current store can undo it.
     */
    function restoreStagedText(result, t = localeRef) {
      const name = typeof result?.name === 'string' ? result.name : ''
      if (typeof result?.safetyBackup === 'string' && result.safetyBackup !== '') {
        return fmt(t('restoreStaged'), { name, safetyBackup: result.safetyBackup })
      }
      return fmt(t('restoreStagedNoSafety'), { name })
    }

    /**
     * Why changing the workspace root was refused, from the details the
     * server sends: the shape of the path, or what is still in flight in the
     * old repository. Anything else keeps the generic title.
     */
    function workspaceRootOutcome(error, t = localeRef) {
      const reason = error?.details?.reason ?? null
      if (error?.code === 'VALIDATION') {
        if (reason === 'required') return t('workspaceRootRequired')
        if (reason === 'not_absolute') return t('workspaceRootNotAbsolute')
        if (reason === 'not_a_directory') return t('workspaceRootNotDirectory')
        if (reason === 'not_a_repo') return t('workspaceRootNotRepo')
        if (reason === 'no_commits') return t('workspaceRootNoCommits')
        if (reason === 'git_unavailable') return t('workspaceRootGitUnavailable')
      }
      if (error?.code === 'CONFLICT' && reason === 'unfinished_runs') {
        return fmt(t('workspaceRootUnfinishedRuns'), { count: Number(error.details?.runs?.length ?? 0) })
      }
      if (error?.code === 'CONFLICT' && reason === 'dirty_worktrees') {
        return fmt(t('workspaceRootDirtyWorktrees'), { count: Number(error.details?.worktrees?.length ?? 0) })
      }
      return errorTitle(error, t)
    }

    function actionLabel(type, t = localeRef) {
      return type ? dictLabel(`action_${type}`, type, t) : ''
    }

    /** Approval actions get their own labels; unknown types fall back raw. */
    function approvalActionLabel(actionType, t = localeRef) {
      return actionType ? dictLabel(`approval_action_${actionType}`, actionType, t) : ''
    }

    function riskLevelText(level, t = localeRef) {
      return level ? dictLabel(`risk_${level}`, level, t) : ''
    }

    function capabilityLabel(capability, t = localeRef) {
      return capability ? dictLabel(`capability_${capability}`, capability, t) : ''
    }

    function typeLabel(type, t = localeRef) {
      return type ? dictLabel(`type_${type}`, type, t) : ''
    }

    /** Who decided a task's type: the drafting agent or the rules. */
    function typeSourceLabel(source, t = localeRef) {
      return source ? dictLabel(`typeSource_${source}`, source, t) : ''
    }

    function decisionLabel(decision, t = localeRef) {
      return decision ? dictLabel(`decision_${decision}`, decision, t) : ''
    }

    function fieldLabel(field, t = localeRef) {
      return field ? dictLabel(`field_${field}`, field, t) : ''
    }

    /**
     * Stage ids (`self_check`) and the English manifest titles used in runtime
     * progress messages (`Self check`) both resolve to the same key. Unknown
     * values pass through unchanged so a new stage never disappears.
     */
    const STAGE_TITLE_INDEX = new Map()

    // Runtime verdicts name the *run*, not a stage ("Runtime finished
    // "Investigation" without a human verdict"), so workflow titles need their
    // own index to be readable in zh.
    const WORKFLOW_TITLE_INDEX = new Map()

    function workflowLabel(value, t = localeRef) {
      if (typeof value !== 'string' || value === '') return value ?? ''
      const normalized = normalizeStage(value)
      const id = WORKFLOW_TITLE_INDEX.get(normalized) ?? normalized
      // Workflow ids carry hyphens (`bug-fix`); dictionary keys do not.
      return dictLabel(`workflow_${id.replace(/-/g, '_')}`, value, t)
    }

    /** A run's name: a workflow title when it is one, else a stage title. */
    function runNameLabel(value, t = localeRef) {
      const normalized = typeof value === 'string' ? normalizeStage(value) : ''
      if (normalized !== '' && WORKFLOW_TITLE_INDEX.has(normalized)) return workflowLabel(value, t)
      return stageLabel(value, t)
    }

    function normalizeStage(value) {
      return value.toLowerCase().replace(/[\s-]+/g, '_')
    }

    function stageLabel(stage, t = localeRef) {
      if (typeof stage !== 'string' || stage === '') return stage ?? ''
      const normalized = normalizeStage(stage)
      // The index maps a stage title to its id, and ids may carry hyphens
      // (`self-check`); dictionary keys never do.
      const id = (STAGE_TITLE_INDEX.get(normalized) ?? normalized).replace(/-/g, '_')
      return dictLabel(`stage_${id}`, stage, t)
    }

    // Built-in roles reach the UI as manifest ids (`release-manager`). Show the
    // human name where we have one; a custom role keeps its id.
    function roleLabel(profile, t = localeRef) {
      if (typeof profile !== 'string' || profile === '') return profile ?? ''
      return dictLabel(`role_${profile.replace(/-/g, '_')}`, profile, t)
    }

    // The principles file is Markdown on disk. Rendering it as text turned the
    // page into a wall of asterisks; this reads the subset the file actually
    // uses — headings, numbered rules, bold lead-ins — and nothing else.
    //
    // The file is hard-wrapped at about 80 columns, so a sentence continues on
    // the next source line. One node per line therefore cut every rule at the
    // 80th character, and worse, left each of the 24 rules in its own <ol> —
    // the list restarted at 1 twenty-four times. Lines are joined back until a
    // blank line, a heading, or the next rule, and consecutive rules share one
    // list so the numbering runs 1…24 as the file says it does.
    function principlesRules(text) {
      if (typeof text !== 'string') return 0
      return text.split('\n').filter((line) => /^\d+\.\s+/.test(line.trim())).length
    }

    function principlesToNodes(text, t = localeRef) {
      const nodes = []
      let list = null      // the <ol> being filled; consecutive rules share it
      let start = 1        // its first rule's number, so a list can resume at 10
      let buffer = []      // source lines of the paragraph or rule being built
      let numbered = false // whether `buffer` holds a rule
      let key = 0
      const inline = (value, source) => value.split('**').map((part, index) => (
        index % 2 === 1 ? h('strong', { key: `${source}-b${index}` }, part) : part))
      const flush = () => {
        if (buffer.length === 0) { numbered = false; return }
        const joined = buffer.join(' ').replace(/\s{2,}/g, ' ').trim()
        buffer = []
        if (joined === '') { numbered = false; return }
        const source = `${numbered ? 'li' : 'p'}-${key}`
        key += 1
        if (numbered) {
          if (list === null) list = []
          list.push(h('li', { key: source }, inline(joined, source)))
        } else {
          nodes.push(h('p', { key: source }, inline(joined, source)))
        }
        numbered = false
      }
      // Closes the open rule first, then the list, then any open paragraph.
      const close = () => {
        flush()
        if (list === null) return
        const items = list
        list = null
        nodes.push(h('ol', { key: `list-${key}`, className: 'wb-principles-list', start }, items))
        key += 1
      }
      for (const raw of String(text ?? '').split('\n')) {
        const line = raw.trim()
        if (line === '') { flush(); continue }
        if (line.startsWith('## ')) {
          close()
          const source = `h-${key}`
          key += 1
          nodes.push(h('h4', { key: source }, line.slice(3)))
          continue
        }
        if (line.startsWith('# ')) {
          close()
          const source = `h-${key}`
          key += 1
          nodes.push(h('h3', { key: source }, line.slice(2)))
          continue
        }
        const rule = /^(\d+)\.\s+(.*)$/.exec(line)
        if (rule !== null) {
          flush()
          if (list === null) start = Number.parseInt(rule[1], 10)
          numbered = true
          buffer = [rule[2]]
          continue
        }
        // A plain line belongs to the rule above it until a blank line ends
        // that rule; after a blank line it starts a paragraph.
        if (numbered) { buffer.push(line); continue }
        if (list !== null) close()
        buffer.push(line)
      }
      close()
      return nodes
    }

    function actorLabel(actor, t = localeRef) {
      if (typeof actor !== 'string' || actor === '') return actor ?? ''
      const colon = actor.indexOf(':')
      if (colon <= 0) return actor
      const kind = actor.slice(0, colon)
      const name = actor.slice(colon + 1)
      if (name === '') return actor
      switch (kind) {
        case 'human':
          return name === 'local' ? t('actor_human_local') : name
        case 'runtime':
          return name === 'local'
            ? t('actor_runtime_local')
            : fmt(t('actor_runtime'), { name })
        case 'system': {
          // These are roles inside the engine, not names a person can read.
          // Printing `runs` or `auto-review` mid-sentence made a Chinese log
          // look like a stack trace.
          const known = {
            dispatcher: 'actor_dispatcher',
            runs: 'actor_runs',
            trigger: 'actor_trigger',
            wakeup: 'actor_wakeup',
            'auto-review': 'actor_auto_review',
            'auto-dispatch': 'actor_auto_dispatch',
            heuristic: 'actor_heuristic',
          }[name]
          return known === undefined ? t('actor_system') : t(known)
        }
        case 'agent':
          return fmt(t('actor_agent'), { name })
        default:
          return actor
      }
    }

    function routeReasonText(reason, t = localeRef) {
      if (typeof reason !== 'string' || reason === '') return ''
      if (reason.startsWith('type:')) {
        return fmt(t('route_type'), { type: typeLabel(reason.slice(5), t) })
      }
      if (reason.startsWith('keyword-')) {
        const key = `route_keyword_${reason.slice(8).replace(/-/g, '_')}`
        const value = t(key)
        if (value !== key) return value
      }
      if (reason === 'manual') return t('route_manual')
      if (reason === 'plan') return t('route_plan')
      if (reason === 'default') return t('route_default')
      return reason
    }

    /**
     * A workspace-scope stop carries its paths in the waiting reason. Keep the
     * machine-readable form on the item so every surface can offer the same
     * answer, and render only the paths a person needs to act on.
     */
    function workspaceScopeBlocked(reason) {
      const prefix = 'workspace_scope::'
      if (typeof reason !== 'string' || !reason.startsWith(prefix)) return null
      try {
        const data = JSON.parse(reason.slice(prefix.length))
        return {
          paths: Array.isArray(data?.paths) ? data.paths.filter((path) => typeof path === 'string') : [],
          mounts: Array.isArray(data?.mounts) ? data.mounts.filter((path) => typeof path === 'string') : [],
        }
      } catch {
        return { paths: [], mounts: [] }
      }
    }

    /** Service-side transition reasons are English by construction; map the known ones. */
    function transitionReasonText(reason, t = localeRef) {
      if (typeof reason !== 'string' || reason === '') return ''
      const scope = workspaceScopeBlocked(reason)
      if (scope !== null) {
        return scope.paths.length === 0
          ? t('workspaceScopeBlockedShort')
          : fmt(t('workspaceScopeBlocked'), { paths: scope.paths.join('、') })
      }
      let match = /^protected action:\s*(\S+)$/.exec(reason)
      if (match) return fmt(t('event_reason_protected_action'), { action: actionLabel(match[1], t) })
      match = /^approval\s+\S+\s+pending for\s+(\S+)$/.exec(reason)
      if (match) return fmt(t('event_reason_approval_pending'), { action: actionLabel(match[1], t) })
      // The rest are the fixed sentences the run service writes when a run
      // stops. Each one used to reach the page as English inside an
      // otherwise Chinese row; a note a person or a model wrote is not a
      // fixed sentence and stays as written.
      match = /^stage (\S+) failed: (.*)$/.exec(reason)
      if (match) return fmt(t('event_reason_stage_failed'), { stage: stageLabel(match[1], t), message: match[2] })
      match = /^setup script timed out after (\d+) ms$/.exec(reason)
      if (match) return fmt(t('event_reason_setup_timeout'), { ms: match[1] })
      match = /^setup script failed with exit code (.+)$/.exec(reason)
      if (match) return fmt(t('event_reason_setup_failed'), { code: match[1] })
      if (reason === 'paused by you') return t('event_reason_paused')
      if (reason === 'run finished; every criterion needs a human verdict') return t('event_reason_run_finished')
      if (reason === 'run canceled' || /^run \S+ canceled$/.test(reason)) return t('event_reason_run_canceled')
      if (reason === 'blocked from Workbench UI') return t('event_reason_blocked_ui')
      if (reason === 'approval resolved; run resumed') return t('event_reason_approval_resolved')
      if (reason === 'workspace scope requires an explicit read-only mount') return t('workspaceScopeBlockedShort')
      if (reason === 'workspace scope satisfied by read-only mounts') return t('workspaceScopeClearedShort')
      return ''
    }

    /** Messages from the local runtime follow `<stage>: <phase>`; keep unknown text as-is. */
    function progressText(message, t = localeRef) {
      if (typeof message !== 'string' || message === '') return ''
      let match = /^(.+): started$/.exec(message)
      if (match) return fmt(t('progress_started'), { stage: stageLabel(match[1], t) })
      match = /^(.+): work complete$/.exec(message)
      if (match) return fmt(t('progress_work_complete'), { stage: stageLabel(match[1], t) })
      match = /^(.+): waiting for approval to (publish|announce)$/.exec(message)
      if (match) {
        return fmt(t('progress_waiting_approval'), {
          stage: stageLabel(match[1], t), action: actionLabel(match[2], t),
        })
      }
      return message
    }

    /** The outcome an event line stands for, or null for plain narration. */
    function eventTone(event) {
      const status = event.payload?.status
      switch (event.type) {
        case 'work_item.criterion_verified':
        case 'verification.recorded':
        case 'artifact.reviewed':
          if (status === 'passed' || status === 'accepted' || status === 'approved') return 'passed'
          if (status === 'failed' || status === 'rejected') return 'failed'
          if (status === 'pending' || status === 'inconclusive') return 'pending'
          return null
        case 'assignment.failed':
        case 'run.failed':
        case 'work_item.changes_requested':
          return 'failed'
        case 'assignment.completed':
        case 'run.completed':
          return 'passed'
        default:
          return null
      }
    }

    function eventText(event, t = localeRef, resolve = {}) {
      const payload = event.payload ?? {}
      // Payloads carry ids only; a caller that has the task in hand resolves
      // them to what the user can read (criterion text, task title).
      const criterionName = resolve.criterion ?? ((id) => id)
      const workItemName = resolve.workItem ?? ((id) => id)
      switch (event.type) {
        case 'work_item.created':
          return text('event_work_item_created', `created as ${payload.status ?? 'draft'}`,
            { status: statusLabel(payload.status ?? 'draft', t) }, t)
        case 'work_item.transitioned': {
          const reason = transitionReasonText(payload.reason, t)
          return text('event_work_item_transitioned',
            `${payload.from} → ${payload.to}${reason ? ` · ${reason}` : ''}`,
            {
              from: statusLabel(payload.from, t),
              to: statusLabel(payload.to, t),
              reason: reason ? ` · ${reason}` : '',
            }, t)
        }
        case 'work_item.criterion_verified':
          return text('event_work_item_criterion_verified', `${payload.criterionId} ${payload.status}`,
            { criterion: criterionName(payload.criterionId), status: criterionStatusText(payload.status, t) }, t)
        case 'work_item.dependency_added':
          return text('event_work_item_dependency_added', `depends on ${payload.dependsOnId}`,
            { dependency: workItemName(payload.dependsOnId) }, t)
        case 'work_item.dependency_updated':
          return text('event_work_item_dependency_updated',
            `dependency ${payload.dependsOnId} now unlocks ${payload.gate}`,
            {
              dependency: workItemName(payload.dependsOnId),
              gate: gateLabelText(payload.gate, t),
            }, t)
        case 'work_item.dispatch_held':
          return text('event_work_item_dispatch_held',
            `queued, ${(payload.unmet ?? []).length} prerequisite(s) not met`,
            { count: (payload.unmet ?? []).length }, t)
        case 'work_item.dispatch_released':
          return t('event_work_item_dispatch_released')
        case 'work_item.workspace_scope_blocked':
          return text('event_work_item_workspace_scope_blocked',
            `paused by workspace scope: ${(payload.paths ?? []).join(', ')}`,
            { paths: (payload.paths ?? []).join('、') }, t)
        case 'work_item.workspace_scope_cleared':
          return t('event_work_item_workspace_scope_cleared')
        case 'work_item.chain_planned':
          return text('event_work_item_chain_planned',
            `planned ${(payload.nodes ?? []).length} follow-up node(s)`,
            { count: (payload.nodes ?? []).length }, t)
        case 'work_item.updated': {
          const fields = (payload.fields ?? []).map((field) => fieldLabel(field, t)).join(', ')
          return text('event_work_item_updated', `updated: ${fields}`, { fields }, t)
        }
        case 'work_item.waiting_reason': {
          const reason = transitionReasonText(payload.waitingReason, t) || payload.waitingReason || '—'
          return text('event_work_item_waiting_reason', `waiting reason: ${reason}`, { reason }, t)
        }
        case 'project.created':
          return t('event_project_created')
        case 'run.started':
          return text('event_run_started',
            `run started · ${payload.definitionId} (${routeReasonText(payload.routeReason, t)})`,
            {
              workflow: workflowLabel(payload.definitionId, t),
              routeReason: routeReasonText(payload.routeReason, t),
            }, t)
        case 'run.waiting_approval':
          return text('event_run_waiting_approval', `waiting for approval to ${payload.actionType}`,
            { action: actionLabel(payload.actionType, t) }, t)
        case 'run.canceled':
          return text('event_run_canceled', `run canceled · ${payload.assignments} assignment(s)`,
            { count: payload.assignments ?? 0 }, t)
        case 'assignment.created':
          return text('event_assignment_created', `assignment ${payload.stageId} #${payload.attempt}`,
            { stage: stageLabel(payload.stageId, t), attempt: payload.attempt }, t)
        case 'assignment.progress': {
          const percent = payload.percent === null || payload.percent === undefined ? '' : ` · ${payload.percent}%`
          const message = progressText(payload.message, t) || t('progress_label')
          return text('event_assignment_progress', `${message}${percent}`, { message, percent }, t)
        }
        case 'assignment.completed':
          return text('event_assignment_completed', `assignment ${payload.stageId} completed`,
            { stage: stageLabel(payload.stageId, t) }, t)
        case 'assignment.failed':
          return text('event_assignment_failed', `assignment ${payload.stageId} failed: ${payload.error}`,
            { stage: stageLabel(payload.stageId, t), error: payload.error }, t)
        case 'assignment.recovered':
          return text('event_assignment_recovered', `assignment ${payload.attempt} recovered`,
            { attempt: payload.attempt }, t)
        case 'approval.requested':
          return text('event_approval_requested', `approval requested: ${payload.actionType}`,
            { action: actionLabel(payload.actionType, t) }, t)
        case 'approval.decided':
          return text('event_approval_decided', `approval ${payload.decision}: ${payload.actionType}`,
            { decision: decisionLabel(payload.decision, t), action: actionLabel(payload.actionType, t) }, t)
        case 'approval.executed':
          return text('event_approval_executed', `approved action executed: ${payload.actionType}`,
            { action: actionLabel(payload.actionType, t) }, t)
        case 'approval.expired':
          return t('event_approval_expired')
        case 'verification.recorded':
          return text('event_verification_recorded',
            `verification ${payload.criterionId ?? 'task'} → ${payload.status} (${payload.verifier})`,
            {
              criterion: payload.criterionId ? criterionName(payload.criterionId) : '—',
              status: criterionStatusText(payload.status, t),
              verifier: actorLabel(payload.verifier, t),
            }, t)
        case 'grant.created': {
          const capabilities = (payload.capabilities ?? [])
            .map((capability) => capabilityLabel(capability, t)).join('+') || t('none')
          return text('event_grant_created',
            `grant ${capabilities} · ${payload.riskLevel}`,
            { capabilities, risk: riskLevelText(payload.riskLevel, t) }, t)
        }
        case 'work_item.dependency_removed':
          return text('event_work_item_dependency_removed', `dependency removed: ${payload.dependsOnId}`,
            { dependency: workItemName(payload.dependsOnId) }, t)
        case 'work_item.reordered':
          return text('event_work_item_reordered', `reordered the ${payload.status} column`,
            { status: statusLabel(payload.status, t) }, t)
        case 'work_item.plan_revised':
          return text('event_work_item_plan_revised',
            `plan revised to revision ${payload.revisionNo}: ${payload.summary ?? ''}`,
            { n: payload.revisionNo, summary: payload.summary ?? '' }, t)
        case 'work_item.changes_requested':
          return text('event_work_item_changes_requested',
            `changes requested${payload.note ? `: ${payload.note}` : ''}`,
            { note: payload.note ? `${uiLocale() === 'zh' ? '：' : ': '}${payload.note}` : '' }, t)
        case 'artifact.created':
          return text('event_artifact_created',
            `deliverable produced: ${payload.uri ?? payload.artifactId}`,
            { name: payload.uri ? payload.uri.split('/').at(-1) : payload.artifactId }, t)
        case 'artifact.reviewed':
          return text('event_artifact_reviewed',
            `deliverable ${payload.status}${payload.note ? `: ${payload.note}` : ''}`,
            {
              status: reviewStatusLabel(payload.status, t),
              note: payload.note ? ` · ${payload.note}` : '',
            }, t)
        case 'run.paused':
          return text('event_run_paused', `run paused (${payload.canceledAssignments ?? 0} assignment(s) canceled)`,
            { count: payload.canceledAssignments ?? 0 }, t)
        case 'run.resumed':
          return text('event_run_resumed',
            `run resumed · ${payload.stageId} attempt ${payload.attempt}`,
            { stage: stageLabel(payload.stageId, t), attempt: payload.attempt }, t)
        case 'project.context_updated':
          return t('event_project_context_updated')
        case 'project.knowledge_added':
          return text('event_project_knowledge_added', `project knowledge added: ${payload.title ?? ''}`,
            { title: payload.title ?? payload.knowledgeId ?? '' }, t)
        case 'project.knowledge_removed':
          return text('event_project_knowledge_removed', `project knowledge removed: ${payload.title ?? ''}`,
            { title: payload.title ?? payload.knowledgeId ?? '' }, t)
        case 'project.decision_recorded':
          return text('event_project_decision_recorded', `decision recorded: ${payload.title ?? ''}`,
            { title: payload.title ?? payload.decisionId ?? '' }, t)
        case 'project.updated':
          return t('event_project_updated')
        case 'project.deleted':
          return t('event_project_deleted')
        case 'workspace.backed_up':
          return t('event_workspace_backed_up')
        case 'workspace.policy_updated':
          return t('event_workspace_policy_updated')
        case 'workspace.root_changed':
          return text('event_workspace_root_changed',
            `workspace root changed to ${payload.rootPath ?? ''}`,
            { root: payload.rootPath ?? '' }, t)
        case 'workspace.restore_staged':
          return text('event_workspace_restore_staged',
            `restore staged from ${payload.name ?? ''}`,
            { name: payload.name ?? '' }, t)
        case 'workspace.restore_canceled':
          return text('event_workspace_restore_canceled',
            `scheduled restore canceled: ${payload.name ?? ''}`,
            { name: payload.name ?? '' }, t)
        case 'work_item.reopened':
          return text('event_work_item_reopened', 'completion undone; back to review', {}, t)
        case 'work_item.review_overdue':
          return text('event_work_item_review_overdue',
            `waiting for review for ${payload.hours ?? 48} h`,
            { hours: payload.hours ?? 48 }, t)
        case 'work_item.auto_reviewed':
          return text('event_work_item_auto_reviewed',
            `automatic review suggested ${(payload.verdicts ?? []).length} verdict(s)`,
            { count: (payload.verdicts ?? []).length }, t)
        case 'work_item.criteria_auto_verified':
          return text('event_work_item_criteria_auto_verified',
            `automatic review filled ${(payload.verdicts ?? []).length} verdict(s)`,
            { count: (payload.verdicts ?? []).length }, t)
        case 'work_item.criteria_drafted':
          return text('event_work_item_criteria_drafted',
            `drafted ${payload.count ?? 0} acceptance criteria`,
            { count: payload.count ?? 0 }, t)
        case 'work_item.type_inferred':
          return text('event_work_item_type_inferred',
            `type inferred as ${payload.type ?? ''} (${payload.source ?? ''})`,
            { type: typeLabel(payload.type, t), source: typeSourceLabel(payload.source, t) }, t)
        case 'work_item.type_changed':
          return text('event_work_item_type_changed',
            `type changed from ${payload.from ?? ''} to ${payload.to ?? ''}`,
            { from: typeLabel(payload.from, t), to: typeLabel(payload.to, t) }, t)
        case 'work_item.criteria_reset':
          return text('event_work_item_criteria_reset',
            `reset ${(payload.criteria ?? []).length} earlier verdict(s) for the new run`,
            { count: (payload.criteria ?? []).length }, t)
        case 'work_item.project_moved':
          return text('event_work_item_project_moved', 'moved to another project', {}, t)
        case 'work_item.command_queued':
          return text('event_work_item_command_queued',
            'instruction queued for the next stage', {}, t)
        case 'work_item.command_steered':
          return text('event_work_item_command_steered',
            'instruction delivered to the running task', {}, t)
        case 'assignment.context':
          return text('event_assignment_context',
            `context handed to ${payload.stageId ?? 'the stage'}`,
            { stage: stageLabel(payload.stageId, t) }, t)
        case 'assignment.artifact':
          return text('event_assignment_artifact',
            `deliverable produced: ${payload.artifact?.uri ?? payload.artifactId ?? ''}`,
            { name: payload.artifact?.uri?.split('/').at(-1) ?? payload.artifactId ?? '' }, t)
        case 'assignment.approval_requested':
          return text('event_assignment_approval_requested',
            `waiting for approval to ${payload.action?.type ?? ''}`,
            { action: actionLabel(payload.action?.type, t) }, t)
        case 'run.retried':
          return text('event_run_retried',
            `run retried from ${payload.stage ?? payload.stageId ?? ''}`,
            { stage: stageLabel(payload.stage ?? payload.stageId, t) }, t)
        case 'trigger.created':
          return text('event_trigger_created', `trigger created: ${payload.name ?? ''}`,
            { name: payload.name ?? '' }, t)
        case 'trigger.updated':
          return text('event_trigger_updated', `trigger updated: ${payload.name ?? ''}`,
            { name: payload.name ?? '' }, t)
        case 'trigger.fired':
          return text('event_trigger_fired', 'trigger created a task', {}, t)
        case 'trigger.manual_fire':
          return text('event_trigger_manual_fire', 'fired by hand', {}, t)
        case 'trigger.paused':
          return text('event_trigger_paused', 'trigger paused', {}, t)
        case 'trigger.resumed':
          return text('event_trigger_resumed', 'trigger resumed', {}, t)
        case 'wakeup.fired':
          return text('event_wakeup_fired',
            `${dictLabel(`wakeupRule_${payload.rule}`, payload.rule ?? 'reminder', t)} fired`,
            {}, t)
        case 'wakeup.rule_paused':
          return text('event_wakeup_rule_paused', 'reminder rule paused', {}, t)
        case 'wakeup.rule_resumed':
          return text('event_wakeup_rule_resumed', 'reminder rule resumed', {}, t)
        case 'outbox.retried':
          return text('event_outbox_retried', 'delivery retried', {}, t)
        default:
          return t('event_unknown')
      }
    }

