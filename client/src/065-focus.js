    const fallbackT = (key) => en[key] ?? key
    let localeRef = fallbackT

    /**
     * Focus: the landing page. It answers four questions before any number:
     * what needs a decision, what is moving, what was delivered, and what can I
     * delegate next. Counts are a single quiet line, never the main visual.
     */
    function Focus({
      overview, items, projects, settings, t, openTask, decideApproval, act, busy, delegate,
      mode: modeProp, onModeChange,
    }) {
      // The page owns the mode when it passes one, so a notification can open
      // the inbox queue directly; on its own Focus still changes its mode.
      const [localMode, setLocalMode] = React.useState('today')
      const mode = typeof modeProp === 'string' ? modeProp : localMode
      const setMode = typeof onModeChange === 'function' ? onModeChange : setLocalMode
      const [objective, setObjective] = React.useState('')
      const [projectId, setProjectId] = React.useState('')
      // The workspace decides where a new task starts. Until the reader picks
      // a level themselves, follow that setting; settings can arrive after
      // the first render, so the effect below updates an untouched field.
      const policyAutonomy = settings?.workspace?.policy?.defaultAutonomy
      const startingAutonomy = typeof policyAutonomy === 'string' ? policyAutonomy : 'assisted'
      const [autonomy, setAutonomy] = React.useState(startingAutonomy)
      const autonomyTouched = React.useRef(false)
      React.useEffect(() => {
        if (autonomyTouched.current) return
        setAutonomy(startingAutonomy)
      }, [startingAutonomy])
      const [rejecting, setRejecting] = React.useState(null)
      const [confirmingApproval, setConfirmingApproval] = React.useState(null)
      const [answering, setAnswering] = React.useState(null)
      const [reason, setReason] = React.useState('')

      const itemById = new Map((items ?? []).map((item) => [item.id, item]))
      const waitingMeta = (item) => {
        const since = item?.waitingSince ?? item?.updatedAt
        const base = since === undefined || since === null ? '' : elapsedAgo(since, t)
        return item?.waiting?.overdue === true
          ? `${base}${base === '' ? '' : ' · '}${t('waitingOverdue')}`
          : base
      }
      const approvals = (overview?.pendingApprovals ?? []).map((approval) => ({
        key: `approval-${approval.id}`,
        kind: 'approval',
        approval,
        itemId: approval.workItemId,
        title: itemById.get(approval.workItemId)?.title ?? t('criterionGeneric'),
        meta: expiryText(approval, t),
        expired: approvalExpired(approval),
        critical: !approvalExpired(approval) && approvalExpiringSoon(approval),
      }))
      // A question and a block are different asks: a question can be answered
      // in place and the work resumes, while a block needs a look at the room.
      // The inbox therefore keeps them apart instead of merging both as
      // "attention" and always sending the user into the full page.
      const decisions = (overview?.needsAttention ?? [])
        .filter((item) => item.status === 'awaiting_input')
        .map((item) => ({
          key: `decision-${item.id}`,
          kind: 'decision',
          item,
          itemId: item.id,
          title: item.title,
          meta: waitingMeta(item),
          expired: false,
        }))
      const attention = (overview?.needsAttention ?? [])
        .filter((item) => item.status === 'blocked')
        .map((item) => ({
          key: `attention-${item.id}`,
          kind: 'attention',
          item,
          itemId: item.id,
          title: item.title,
          meta: waitingMeta(item),
          expired: false,
        }))
      const reviews = (overview?.needsAttention ?? [])
        .filter((item) => item.status === 'awaiting_review')
        .map((item) => ({
          key: `review-${item.id}`,
          kind: 'review',
          item,
          itemId: item.id,
          title: item.title,
          meta: waitingMeta(item),
          overdue: item.waiting?.overdue === true,
          expired: false,
        }))
      const needs = [...decisions, ...approvals, ...reviews, ...attention]
      // One task is one row. A task can be waiting on several things at once
      // — two approvals, or a review with an approval still pending — and a
      // row per entry made one task look like three and let its count triple.
      // The task's place in the order is its earliest entry's, and that entry
      // is the one the row acts on; everything else is counted in its line.
      const taskNeeds = []
      const taskNeedAt = new Map()
      for (const entry of needs) {
        const at = taskNeedAt.get(entry.itemId)
        if (at === undefined) {
          taskNeedAt.set(entry.itemId, taskNeeds.length)
          taskNeeds.push({ ...entry, key: `task-${entry.itemId}`, entries: [entry] })
        } else {
          taskNeeds[at].entries.push(entry)
        }
      }
      // The row's own line: where the task stands, and everything it waits
      // on. A status is already one of the things a task can wait on, so it
      // is not said twice.
      const taskDetail = (task) => {
        const status = task.item?.status ?? itemById.get(task.itemId)?.status
        const counts = { decision: 0, approval: 0, review: 0, attention: 0 }
        for (const entry of task.entries) counts[entry.kind] += 1
        return [...new Set([
          status ? statusLabel(status, t) : '',
          counts.approval > 0 ? countLabel(counts.approval, 'inboxApproval', 'focusWaitingApprovals', t) : '',
          counts.decision > 0 ? t('status_awaiting_input') : '',
          counts.review > 0 ? t('status_awaiting_review') : '',
          counts.attention > 0 ? t('notificationKind_attention') : '',
        ].filter((part) => part !== ''))].join(' · ')
      }
      // A task sits in the queue of the entry it was first seen in, so the
      // count strip, the section heading and the rows can never disagree.
      const queue = (kind) => taskNeeds.filter((task) => task.kind === kind)
      const inMotion = overview?.active ?? []
      // Both links below open the full work list. On a first run that list is
      // empty, so the two sections would spend their only affordance pointing
      // at the same blank page: offer the way out only once there is work in
      // it. (The 需要你处理 link already hides itself when it has no rows.)
      const hasAnyWork = (items ?? []).length > 0
      const delivered = (items ?? [])
        .filter((item) => item.status === 'completed')
        .sort((a, b) => String(b.completedAt ?? b.updatedAt).localeCompare(String(a.completedAt ?? a.updatedAt)))
        .slice(0, 4)
      const pendingCount = taskNeeds.length
      // The overview carries only a summary; the full row (objective, context,
      // revision) comes from the work list, which is the same row the board has.
      const answeringItem = answering === null
        ? null
        : (itemById.get(answering.itemId) ?? answering.item)

      // A disabled 交给团队 was the only sign that the box was required: it
      // looked like every other quiet button in the panel, and pressing it did
      // nothing at all — no message, no caret, no reason. The button stays
      // live now; an empty submit says what is missing and puts the caret
      // where the fix goes. Nothing is sent either way.
      //
      // A counter, not a flag: pressing 交给团队 twice on the same empty box has
      // to answer twice. As a boolean the second press changed no state, so
      // nothing re-rendered — the reader who already had the message on screen
      // could not tell the click landed, and the screen reader, which had
      // announced it once, heard nothing at all.
      const [emptyNudge, setEmptyNudge] = React.useState(0)
      const objectiveRef = React.useRef(null)
      const emptyBlocked = emptyNudge > 0 && objective.trim() === ''
      const submit = async (event) => {
        event.preventDefault()
        const text = objective.trim()
        if (text === '') {
          setEmptyNudge((count) => count + 1)
          objectiveRef.current?.focus()
          return
        }
        setEmptyNudge(0)
        const firstLine = text.split('\n')[0].trim()
        const title = firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine
        // The box is only emptied once the server has taken the brief. Clearing
        // it first meant a refused create (a stale project, a validation error,
        // a host that went away) left the reader with a notice and nothing to
        // send again — the whole brief was gone.
        const sent = await delegate({
          title, objective: text, projectId: projectId === '' ? undefined : projectId, autonomy,
        })
        if (sent === true) setObjective('')
      }

      // Answering writes the reply into the work's context and resumes it in
      // one action. The reply is a recorded event, not a note kept in the UI:
      // the next agent attempt and every later reader see why work restarted.
      const answer = (entry, text) => {
        const full = itemById.get(entry.itemId) ?? entry.item
        setAnswering(null)
        act(async () => {
          const note = fmt(t('answerContextNote'), { text })
          const updated = await commands.updateTask({
            id: full.id,
            expectedRevision: full.revision,
            patch: { context: [full.context ?? '', note].filter((part) => part !== '').join('\n\n') },
          })
          await commands.transition({
            id: full.id, to: 'in_progress', expectedRevision: updated.revision,
          })
        }, t('answerSent'))
      }

      const row = (entry) => h('li', {
        key: entry.key,
        className: `wb-focus-row${entry.overdue === true ? ' wb-focus-row-overdue' : ''}`,
        // The whole row is the target. Pointing anywhere on it lights it up,
        // so clicking the timestamp or the gap before the action has to work
        // too — the buttons inside keep their own handlers.
        onClick: (event) => {
          if (event.target.closest('button') !== null) return
          openTask(entry.itemId)
        },
      },
        h('button', {
          type: 'button', className: 'wb-focus-open',
          'data-testid': `focus-row-${entry.itemId}`,
          onClick: () => openTask(entry.itemId),
        }, [
          h('span', { key: 'title', className: 'wb-row-title', title: entry.title }, [
            entry.title,
            entry.critical === true ? h('span', {
              key: 'sev', className: 'wb-tag wb-tag-danger wb-row-tag',
            }, t('notificationSeverityCritical')) : null,
          ]),
          h('span', { key: 'detail', className: 'wb-muted wb-small' }, taskDetail(entry)),
        ]),
        // Time and action share one right-hand column: a timestamp floating
        // 600px away from its button reads as belonging to the row below.
        // The time goes last so every row's time ends at the same edge: with
        // the button in front of it, a row that had no button (a blocked task
        // in 需要你处理) put its time 57px further right than its neighbours,
        // and the column read as ragged.
        h('div', { key: 'trail', className: 'wb-focus-trail' }, [
        entry.kind === 'approval' ? h('span', { key: 'actions', className: 'wb-inline' }, [
          h('button', {
            key: 'ok', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary', disabled: busy,
            'data-testid': `focus-approve-${entry.approval.id}`,
            onClick: () => setConfirmingApproval(entry.approval),
          }, t('approveAndExecute')),
          h('button', {
            key: 'no', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
            'data-testid': `focus-reject-${entry.approval.id}`,
            onClick: () => { setReason(''); setRejecting(entry.approval) },
          }, t('reject')),
        ]) : null,
        entry.kind === 'review' ? h('button', {
          key: 'review', type: 'button', className: 'wb-btn wb-btn-small wb-focus-action', disabled: busy,
          'data-testid': `focus-review-${entry.itemId}`,
          onClick: () => openTask(entry.itemId),
        }, t('reviewWork')) : null,
        entry.kind === 'decision' ? h('button', {
          key: 'answer', type: 'button', className: 'wb-btn wb-btn-small wb-focus-action', disabled: busy,
          'data-testid': `focus-answer-${entry.itemId}`,
          onClick: () => setAnswering(entry),
        }, t('answerOpen')) : null,
        h('span', { key: 'meta', className: `wb-small${entry.expired ? ' wb-error-text' : ' wb-muted'}` }, entry.meta ?? ''),
        ]))

      const section = (title, count, action, rows, emptyText) => h('section', { className: 'wb-focus-section' }, [
        h('div', { key: 'head', className: 'wb-section-title' }, [
          h('h2', { key: 'h' }, title,
            count === null ? null : h('span', { className: 'wb-count' }, String(count))),
          action ?? null,
        ]),
        rows.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted' }, emptyText)
          : h('ul', { key: 'rows', className: 'wb-focus-list' }, rows),
      ])

      // One destination, one name. The composer used to offer both
      // 「不归属项目（收件箱）」 and the Inbox project itself, and both land in
      // prj_inbox (submit sends undefined for ''), so the first decision a new
      // reader makes was a choice between two labels for one place — while
      // every other project picker in the panel lists one option per project.
      const visibleProjects = (projects ?? []).filter((project) => project.status !== 'archived')
      const inboxListed = visibleProjects.some((project) => project.id === 'prj_inbox')
      const selectedProject = projectId === '' && inboxListed ? 'prj_inbox' : projectId

      const composer = h('form', {
        className: 'wb-composer', 'data-testid': 'focus-composer', onSubmit: submit,
      }, [
        h('label', { key: 'label', className: 'wb-composer-label', htmlFor: 'wb-focus-input' }, t('composerLabel')),
        h('textarea', {
          key: 'input',
          id: 'wb-focus-input',
          className: 'wb-input wb-textarea wb-composer-input',
          'data-testid': 'focus-objective',
          ref: objectiveRef,
          placeholder: t('delegatePlaceholder'),
          value: objective,
          rows: 3,
          // The paragraph under the composer already spells out the three
          // steps; it was only painted, never attached, so a screen reader
          // heard the box and nothing about what happens next.
          'aria-describedby': emptyBlocked
            ? 'wb-focus-empty wb-focus-next'
            : 'wb-focus-next',
          'aria-invalid': emptyBlocked ? 'true' : undefined,
          // Same shortcut the key cap shows, in the form assistive tech reads.
          'aria-keyshortcuts': 'Meta+Enter Control+Enter',
          onChange: (event) => {
            setObjective(event.target.value)
            if (emptyNudge > 0 && event.target.value.trim() !== '') setEmptyNudge(0)
          },
          onKeyDown: (event) => {
            if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          },
        }),
        // The count is in the key on purpose: a fresh node is what makes the
        // same sentence speakable twice and gives the hint its blink back. A
        // live region with unchanged text is silent, and an element that never
        // re-enters the page has no entrance to replay.
        emptyBlocked
          ? h('p', {
            key: `empty-${emptyNudge}`, id: 'wb-focus-empty',
            className: 'wb-composer-error', role: 'alert',
          }, t('delegateEmptyHint'))
          : null,
        h('div', { key: 'controls', className: 'wb-composer-controls' }, [
          // The two dropdowns name their own values but not their dimension:
          // "关键节点问我" does not say what is being chosen. Every other form
          // in the panel labels its controls; this row now does too.
          h('label', { key: 'project', className: 'wb-composer-field' }, [
            h('span', { key: 'label', className: 'wb-composer-field-label' }, t('project')),
            h('select', {
              key: 'select', className: 'wb-input wb-select', 'data-testid': 'focus-project',
              'aria-label': t('project'), value: selectedProject,
              onChange: (event) => setProjectId(event.target.value),
            }, [
              // The synthetic unfiled option survives only where there is no
              // Inbox row to show — otherwise it would be a second name for
              // the option right below it.
              inboxListed ? null : h('option', { key: 'none', value: '' }, t('inboxProjectOption')),
              ...visibleProjects.map((project) => h('option', {
                key: project.id, value: project.id,
              }, projectTitle(project, t))),
            ]),
          ]),
          h('label', { key: 'autonomy', className: 'wb-composer-field' }, [
            h('span', { key: 'label', className: 'wb-composer-field-label' }, t('autonomyField')),
            h('select', {
              key: 'select', className: 'wb-input wb-select', 'data-testid': 'focus-autonomy',
              'aria-label': t('autonomyField'), value: autonomy, title: t('autonomyHint'),
              onChange: (event) => {
                autonomyTouched.current = true
                setAutonomy(event.target.value)
              },
            }, [
              h('option', { key: 'guided', value: 'manual' }, t('autonomousGuided')),
              h('option', { key: 'balanced', value: 'assisted' }, t('autonomousBalanced')),
              h('option', { key: 'independent', value: 'bounded_auto' }, t('autonomousIndependent')),
            ]),
          ]),
          // ⌘Enter only ever lived in the submit button's `title`, and that
          // button is disabled exactly while the box is empty — a disabled
          // control fires no mouse events, so the tooltip never appeared in
          // the one state where the reader is deciding how to send. A key cap
          // beside the button says it before the first keystroke.
          h('span', { key: 'send', className: 'wb-composer-send' }, [
            h('span', {
              key: 'kbd', className: 'wb-kbd', 'aria-hidden': 'true',
            }, '⌘Enter'),
            h('button', {
              key: 'submit', type: 'submit', className: 'wb-btn wb-btn-primary',
              'data-testid': 'focus-delegate', disabled: busy,
            }, t('delegateCreate')),
          ]),
        ]),
        h('p', { key: 'hint', id: 'wb-focus-next', className: 'wb-muted wb-small' }, t('delegateHint')),
      ])

      if (mode === 'inbox') {
        return h('div', { className: 'wb-focus', 'data-testid': 'focus-inbox' }, [
          // Back sits where every room puts it: above the title, on the left.
          h('div', { key: 'bar', className: 'wb-workbar' }, [
            h('button', {
              key: 'today', type: 'button', className: 'wb-link',
              'data-testid': 'focus-view-today', onClick: () => setMode('today'),
            }, `← ${t('backToFocus')}`),
          ]),
          h('div', { key: 'head', className: 'wb-focus-head' }, [
            h('div', { key: 'title' }, [
              // Landing spot after an approval row disappears: the page title
              // keeps a keyboard user in the list they were working through.
              h('h1', {
                key: 'h', className: 'wb-page-title', tabIndex: -1, 'data-testid': 'focus-title',
              }, t('inbox')),
              h('p', { key: 'p', className: 'wb-muted' }, t('inboxFocusLead')),
            ]),
          ]),
          taskNeeds.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted', 'data-testid': 'inbox-empty' }, t('inboxEmpty'))
            : h('div', { key: 'groups', className: 'wb-inbox-groups' }, [
              // Counts for every queue, including the empty ones: hiding a
              // zero group is tidy, but then a user cannot tell whether there
              // is no approval or merely none being shown.
              h('p', {
                key: 'counts', className: 'wb-inbox-counts', 'data-testid': 'inbox-counts',
              }, [
                ['inboxDecision', queue('decision').length],
                ['inboxApproval', queue('approval').length],
                ['inboxReview', queue('review').length],
                ['inboxAttention', queue('attention').length],
              // Label first, then the count in the same pill every section
              // header uses. The strip used to read "0 需要你回答  0 审批  3
              // 审查" — number first, no pill, and the opposite order from the
              // 「审查 3」 heading directly below it. A queue with something in
              // it now carries the pill; an empty one is just a faint zero.
              ].map(([key, count]) => h('span', {
                key, className: `wb-inbox-count${count === 0 ? ' wb-inbox-count-zero' : ''}`,
              }, [
                h('span', { key: 'l' }, t(key)),
                h('span', {
                  key: 'n', className: count === 0 ? 'wb-count wb-count-quiet' : 'wb-count',
                }, String(count)),
              ]))),
              // Only groups with something in them: three empty headings would
              // make an empty inbox read as three separate failures.
              queue('decision').length === 0 ? null : section(t('inboxDecision'), queue('decision').length, null,
                queue('decision').map(row), t('inboxEmpty')),
              queue('approval').length === 0 ? null : section(t('inboxApproval'), queue('approval').length, null,
                queue('approval').map(row), t('inboxEmpty')),
              queue('review').length === 0 ? null : section(t('inboxReview'), queue('review').length, null,
                queue('review').map(row), t('inboxEmpty')),
              queue('attention').length === 0 ? null : section(t('inboxAttention'), queue('attention').length, null,
                queue('attention').map(row), t('inboxEmpty')),
            ]),
          answeringItem === null ? null : h(AnswerDialog, {
            key: 'answer',
            item: answeringItem,
            t,
            busy,
            onCancel: () => setAnswering(null),
            onConfirm: (text) => answer(answering, text),
          }),
        confirmingApproval === null ? null : h(ConfirmDialog, {
            key: 'approve',
            t,
            title: t('approveConfirmTitle'),
            body: t('approveConfirmBody'),
            detail: confirmingApproval.summary ?? undefined,
            confirmLabel: t('approveConfirm'),
            busy,
            onCancel: () => setConfirmingApproval(null),
            onConfirm: () => {
              const approval = confirmingApproval
              setConfirmingApproval(null)
              act(() => decideApproval(approval.id, 'approved'), t('decision_approved'))
            },
            testid: 'approve-confirm',
            openerSelector: `[data-testid="focus-approve-${confirmingApproval.id}"]`,
            fallbackSelector: '[data-testid="focus-title"]',
          }),
          rejecting === null ? null : h(RejectDialog, {
            key: 'reject',
            approval: rejecting,
            t,
            busy,
            initialNote: reason,
            onCancel: () => setRejecting(null),
            onConfirm: (note) => {
              setRejecting(null)
              act(() => decideApproval(rejecting.id, 'rejected', note), t('decision_rejected'))
            },
            openerSelector: `[data-testid="focus-reject-${rejecting.id}"]`,
            fallbackSelector: '[data-testid="focus-title"]',
          }),
        ])
      }

      // A first-time reader needs three things before any list: what this is,
      // what to do first, and what happens after they do it. The old head
      // repeated the header strapline and offered a second route into the same
      // three items, which explained nothing.
      const totals = {
        projects: overview?.counts?.projects ?? 0,
        pending: pendingCount,
        delivered: overview?.counts?.completed ?? 0,
      }
      const hasHistory = totals.projects + totals.pending + totals.delivered > 0
      const step = (n, label) => h('li', { key: n, className: 'wb-focus-step' }, [
        h('span', { key: 'n', className: 'wb-focus-step-n', 'aria-hidden': 'true' }, String(n)),
        h('span', { key: 'l' }, label),
      ])

      return h('div', { className: 'wb-focus', 'data-testid': 'focus-today' }, [
        h('div', { key: 'head', className: 'wb-focus-head' }, [
          h('div', { key: 'title' }, [
            h('h1', {
              key: 'h', className: 'wb-page-title', tabIndex: -1, 'data-testid': 'focus-title',
            }, t('focusGreeting')),
            h('p', { key: 'purpose', className: 'wb-focus-purpose' }, t('focusPurpose')),
            // Counts describe history; with none, three zeroes are noise.
            hasHistory ? h('p', {
              key: 'p', className: 'wb-muted wb-focus-stats', 'data-testid': 'focus-stats',
            }, fmt(t('focusStats'), {
              ...totals,
              projects: countLabel(totals.projects, 'projectCountOne', 'projectCount', t),
            })) : null,
          ]),
        ]),
        h('ol', {
          key: 'steps', className: 'wb-focus-steps', 'aria-label': t('focusHowItWorks'),
        }, [step(1, t('focusStep1')), step(2, t('focusStep2')), step(3, t('focusStep3'))]),
        h('section', { key: 'composer', className: 'wb-section' }, composer),
        hasHistory && !hasAnyWork ? h('p', {
          key: 'first-run', className: 'wb-focus-first-run', 'data-testid': 'focus-first-run',
        }, t('focusFirstRun')) : null,
        hasHistory && hasAnyWork ? section(t('needsYou'), pendingCount,
          pendingCount === 0 ? null : h('button', {
            key: 'all', type: 'button', className: 'wb-link',
            'data-testid': 'focus-view-inbox', onClick: () => setMode('inbox'),
          }, t('viewAllNeeds')),
          taskNeeds.slice(0, 5).map(row), t('needsYouEmpty')) : null,
        hasHistory && hasAnyWork ? h('div', { key: 'columns', className: 'wb-columns wb-focus-columns' }, [
          section(t('inMotion'), inMotion.length,
            hasAnyWork ? h('button', {
              key: 'all', type: 'button', className: 'wb-link', 'data-testid': 'focus-all-work',
              onClick: () => openTask(null),
            }, t('viewAllWork')) : null,
            inMotion.slice(0, 5).map((item) => h('li', {
              key: item.id,
              className: 'wb-focus-row',
              onClick: (event) => {
                if (event.target.closest('button') !== null) return
                openTask(item.id)
              },
            },
              h('button', {
                type: 'button', className: 'wb-focus-open',
                'data-testid': `focus-motion-${item.id}`, onClick: () => openTask(item.id),
              }, [
                h('span', { key: 'title', className: 'wb-row-title', title: item.title }, item.title),
                h('span', { key: 'detail', className: 'wb-muted wb-small' },
                  `${statusLabel(item.status, t)} · ${elapsedAgo(item.updatedAt, t)}`),
              ]))),
            t('inMotionEmpty')),
          section(t('recentlyDelivered'), delivered.length,
            hasAnyWork ? h('button', {
              key: 'all', type: 'button', className: 'wb-link', 'data-testid': 'focus-all-work-delivered',
              onClick: () => openTask(null),
            }, t('viewAllWork')) : null,
            delivered.map((item) => h('li', {
              key: item.id,
              className: 'wb-focus-row',
              onClick: (event) => {
                if (event.target.closest('button') !== null) return
                openTask(item.id)
              },
            },
              h('button', {
                type: 'button', className: 'wb-focus-open',
                'data-testid': `focus-delivered-${item.id}`, onClick: () => openTask(item.id),
              }, [
                h('span', { key: 'title', className: 'wb-row-title', title: item.title }, item.title),
                h('span', { key: 'detail', className: 'wb-muted wb-small' },
                  shortTime(item.completedAt ?? item.updatedAt, t)),
              ]))),
            t('deliveredEmpty')),
        ]) : null,
        answeringItem === null ? null : h(AnswerDialog, {
          key: 'answer',
          item: answeringItem,
          t,
          busy,
          onCancel: () => setAnswering(null),
          onConfirm: (text) => answer(answering, text),
        }),
        confirmingApproval === null ? null : h(ConfirmDialog, {
          key: 'approve',
          t,
          title: t('approveConfirmTitle'),
          body: t('approveConfirmBody'),
          detail: confirmingApproval.summary ?? undefined,
          confirmLabel: t('approveConfirm'),
          busy,
          onCancel: () => setConfirmingApproval(null),
          onConfirm: () => {
            const approval = confirmingApproval
            setConfirmingApproval(null)
            act(() => decideApproval(approval.id, 'approved'), t('decision_approved'))
          },
          testid: 'approve-confirm',
          openerSelector: `[data-testid="focus-approve-${confirmingApproval.id}"]`,
        }),
        rejecting === null ? null : h(RejectDialog, {
          key: 'reject',
          approval: rejecting,
          t,
          busy,
          initialNote: reason,
          onCancel: () => setRejecting(null),
          onConfirm: (note) => {
            setRejecting(null)
            act(() => decideApproval(rejecting.id, 'rejected', note), t('decision_rejected'))
          },
          openerSelector: `[data-testid="focus-reject-${rejecting.id}"]`,
        }),
      ])
    }

