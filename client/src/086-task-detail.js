    function TaskDetail({ detail, items, projects, t, act, busy, decideApproval, showNotice, runtime }) {
      const item = detail.workItem
      // Archived and canceled work is history. The API still accepts a
      // criterion verdict on it (the transition table refuses, but verify does
      // not), so the room itself has to stop offering a write that would
      // rewrite a closed record.
      const roomClosed = item.status === 'archived' || item.status === 'canceled'
      // Completion is a closed record as well: a failed verdict written onto
      // a completed task would leave it contradicting its own criteria while
      // its status still says done. The room keeps the record readable and
      // offers the one honest way back — reopen — instead of a verdict write.
      const verdictsReadOnly = roomClosed || item.status === 'completed'
      // The simulator's reports are stage receipts, not work products. The
      // room says so before a reader opens one, and the preview refuses the
      // two writes that would treat the receipt as a result.
      const simulatedRuntime = runtime?.selected === 'local'
      const [notes, setNotes] = React.useState({})
      const [depTarget, setDepTarget] = React.useState('')
      const [depQuery, setDepQuery] = React.useState('')
      const [reportAssignment, setReportAssignment] = React.useState(null)
      const [rejecting, setRejecting] = React.useState(null)
      const [confirmingApproval, setConfirmingApproval] = React.useState(null)
      const [confirmCancelRun, setConfirmCancelRun] = React.useState(false)
      // Which run's commit-failed worktree is being abandoned. Deleting it is
      // the one irreversible answer to a commit that kept failing, so it asks
      // a second time and says what is lost.
      const [abandoningRun, setAbandoningRun] = React.useState(null)
      const [confirmVerify, setConfirmVerify] = React.useState(null)
      // Auto review is a suggestion from a separate agent. The latest stored
      // event keeps it visible after a reload; the in-flight result wins while
      // the request is still fresh.
      const [autoReviewState, setAutoReviewState] = React.useState({ busy: false, result: null })
      const [showAllActivity, setShowAllActivity] = React.useState(false)
      const [showAllVerifications, setShowAllVerifications] = React.useState(false)
      // Evidence beyond the first two paths was folded into a `+N` whose only
      // content was a `title` on the line: a phone has no hover, so those
      // paths could never be read on one. The count is now a control.
      const [openEvidence, setOpenEvidence] = React.useState({})
      const [editingCriteria, setEditingCriteria] = React.useState(false)
      const [criteriaDraft, setCriteriaDraft] = React.useState('')
      const [editDraft, setEditDraft] = React.useState(null)
      // Canceling or archiving cannot be undone; the room asks once, exactly
      // like the board's move menu.
      const [confirmStatus, setConfirmStatus] = React.useState(null)
      // Completing with unread deliverables closes the review without one;
      // the room asks once, and the safe answer is the focused one.
      const [confirmComplete, setConfirmComplete] = React.useState(false)
      // Completing is the only move with no reverse edge. Undo reopens the
      // task exactly where it was (verdicts and deliverable untouched), so a
      // mistaken click costs one press instead of a new revision of work.
      const offerCompleteUndo = (automatic = false) => {
        showNotice?.(automatic ? t('workAutoCompleted') : t('workCompleted'), 10000, {
          label: t('undo'),
          run: () => act(async () => {
            const fresh = await queries.workItem(item.id)
            await commands.reopenWorkItem({
              id: item.id, expectedRevision: fresh.workItem.revision,
            })
            showNotice?.(t('workReopened'))
          }),
        })
      }
      const completeWithUndo = () => act(async () => {
        const result = await commands.transition({
          id: item.id, to: 'completed', expectedRevision: item.revision,
        })
        if (result?.status === 'completed') offerCompleteUndo()
        return null
      }, null)
      const closeComplete = () => {
        setConfirmComplete(false)
        const opener = document.querySelector('[data-testid="to-completed"]')
        if (opener !== null && typeof opener.focus === 'function') opener.focus()
      }
      // Same contract as the board's move confirm: the opener is recorded
      // where the dialog is summoned, and refocused when it closes.
      const returnFocusRef = React.useRef(null)
      const statusOpen = confirmStatus !== null
      // The server previews the move before it happens: which gate applies,
      // what else changes, and what a person should know first.
      const [confirmPreview, setConfirmPreview] = React.useState(null)
      const previewLine = (prefix, entry) => {
        const key = `${prefix}_${entry.code}`
        // `unmet` is a list of dependencies, not a number: stuffing it into
        // `{n}` printed "[object Object],[object Object] 项依赖尚未满足". The
        // count is the list's length and the names say which tasks to open.
        const unmet = Array.isArray(entry.unmet) ? entry.unmet : null
        const n = unmet === null ? (entry.unmet ?? entry.count ?? 0) : unmet.length
        const names = unmet === null
          ? []
          : unmet.map((dependency) => (typeof dependency === 'string'
            ? dependency
            : (dependency?.title ?? dependency?.id ?? '')))
            .filter((name) => typeof name === 'string' && name !== '')
        const namesKey = `${key}Names`
        const text = names.length > 0 && t(namesKey) !== namesKey ? t(namesKey) : t(key)
        if (text === key || text === namesKey) return entry.summary ?? entry.code
        return fmt(text, { n, count: entry.count ?? 0, names: names.join(t('listJoin')) })
      }
      // Opening a record swaps the whole view. Focus used to stay on the row
      // that had just been removed, which handed it to <body>: the next Tab
      // began at the sidebar and the reader had to walk back to the record
      // they had just opened. The title is the page's name, so focus lands
      // there — and screen readers read it, which is also the announcement
      // that the view changed.
      const roomTitleRef = React.useRef(null)
      React.useEffect(() => {
        const title = roomTitleRef.current
        if (title === null || typeof title.focus !== 'function') return
        title.focus({ preventScroll: true })
      }, [item.id])
      React.useEffect(() => {
        if (statusOpen) return undefined
        const target = returnFocusRef.current
        returnFocusRef.current = null
        if (target !== null && typeof target.focus === 'function' && document.contains(target)) target.focus()
        return undefined
      }, [statusOpen])
      const transitions = detail.nextStatuses ?? []
      const requiredCriteria = item.acceptanceCriteria.filter((criterion) => criterion.required)
      const unmet = requiredCriteria.filter((criterion) => criterion.status !== 'passed')
      // Completion has two halves: the rubric passed and the delivery was
      // accepted. The server refuses the transition until both hold, so the
      // button must not promise it on the rubric alone.
      const primaryArtifact = (detail.artifacts ?? [])
        .find((artifact) => artifact.role === 'primary') ?? null
      const primaryAccepted = primaryArtifact === null || primaryArtifact.reviewStatus === 'accepted'
      // The server's gate is the one that would decide; the local count is the
      // same rule with more detail for the hint. Both have to hold.
      const serverGate = detail.completion ?? null
      const gateOpen = serverGate === null || serverGate.ok === true
      const canComplete = requiredCriteria.length > 0 && unmet.length === 0 && primaryAccepted && gateOpen
      // "Verify first" is wrong once a human already verified a criterion and
      // failed it: that one needs rework, not another click on 标记通过.
      const failedRequired = requiredCriteria.filter((criterion) => criterion.status === 'failed').length
      // Pending and inconclusive both mean "no human verdict yet".
      const pendingRequired = unmet.length - failedRequired
      const blockedCopy = !gateOpen
        ? t('completeBlockedUnverified')
        : requiredCriteria.length === 0
        ? t('completeBlockedNoCriteria')
        : unmet.length === 0 && !primaryAccepted
          ? t('completeBlockedDeliverable')
        // English cannot say "1 required criteria", so every count that can
        // be one has a One variant; zh reads the same either way.
        : failedRequired === 0
          ? fmt(t(pendingRequired === 1 ? 'completeBlockedOne' : 'completeBlocked'), {
              count: pendingRequired,
            })
          : fmt(t(pendingRequired === 0
            ? (failedRequired === 1 ? 'completeBlockedFailedOne' : 'completeBlockedFailed')
            : (failedRequired === 1 ? 'completeBlockedMixedOne' : 'completeBlockedMixed')), {
            failed: failedRequired, count: pendingRequired,
          })
      // A task with no criteria can never pass the completion guard, so offer the
      // only rescue the API has: append criteria to a work item that is still
      // open. 进行中 and 待审查 are the states where a user actually notices the
      // dead end, so restricting the rescue to the pre-run states would hide it
      // exactly when it is needed.
      const canAddCriteria = !['completed', 'canceled', 'archived'].includes(item.status)
      const criteriaLines = criteriaDraft.split('\n').map((line) => line.trim()).filter(Boolean)
      const depCandidates = (items ?? []).filter((candidate) => candidate.id !== item.id
        && candidate.status !== 'archived' && candidate.status !== 'canceled'
        && !detail.dependencies.some((dependency) => dependency.id === candidate.id))
      const depMatches = depCandidates.filter((candidate) =>
        candidate.title.toLowerCase().includes(depQuery.trim().toLowerCase()))
      const assignmentById = new Map(
        (detail.assignments ?? []).map((assignment) => [assignment.id, assignment]))
      const [roomTab, setRoomTab] = React.useState(null)
      const [guidance, setGuidance] = React.useState('')
      const [commandText, setCommandText] = React.useState('')
      const [commandMode, setCommandMode] = React.useState('queue')
      const [previewArtifact, setPreviewArtifact] = React.useState(null)
      const [changeNote, setChangeNote] = React.useState(null)
      const [expandedRevision, setExpandedRevision] = React.useState(null)
      const [revisingPlan, setRevisingPlan] = React.useState(false)
      const [openAttachment, setOpenAttachment] = React.useState(null)
      const attachmentInputRef = React.useRef(null)
      // A room opens where the decision is: an approval needs Evidence, a block
      // needs Progress; everything else opens on the Brief. A review with
      // unreviewed deliverables opens on them first — the verdict page asks
      // you to judge an answer you have not read yet.
      // Evidence is not a queue: only the primary delivery can be pending.
      const pendingDeliverables = (detail.artifacts ?? [])
        .filter((artifact) => artifact.reviewStatus === 'pending' && artifact.role === 'primary').length
      const defaultRoom = item.status === 'awaiting_review'
        ? (pendingDeliverables > 0 ? 'deliverables' : 'evidence')
        : (item.status === 'awaiting_input' || item.status === 'blocked' ? 'progress' : 'brief')
      const room = roomTab ?? defaultRoom

      // On a phone the strip scrolls sideways once English labels are in it.
      // A room opened from the next-step strip (证据) or restored from the last
      // visit must not leave its own tab off-screen.
      React.useEffect(() => {
        const el = document.querySelector('.wb-room-nav .wb-room-tab-active')
        if (el !== null && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      }, [room])

      // Every state has one honest next move. Saying it at the top of the room
      // means a first-time user never has to infer it from the transition row.
      const nextStepButton = (key, label, testid, onClick, primary) => h('button', {
        key, type: 'button',
        className: `wb-btn wb-btn-small${primary ? ' wb-btn-primary' : ''}`,
        'data-testid': testid,
        disabled: busy,
        onClick,
      }, label)
      const openEdit = (focusMounts = false) => setEditDraft({
        title: item.title,
        objective: item.objective,
        priority: item.priority,
        type: item.type,
        autonomy: item.autonomy,
        projectId: item.projectId,
        scopeText: (item.scope ?? []).join('\n'),
        exclusionsText: (item.exclusions ?? []).join('\n'),
        mountsText: (item.mounts ?? [])
          .map((mount) => (typeof mount === 'string' ? mount : mount?.path))
          .filter(Boolean).join('\n'),
        dueDate: item.dueAt ? item.dueAt.slice(0, 10) : '',
        mountsFocus: focusMounts,
      })
      // The server owns the answer to "what now?". Its descriptor carries a
      // key, a copy key and an action kind; the room only renders it. The
      // client-side derivation below stays as a fallback for an older server,
      // so a cached client cannot show a blank strip.
      const serverNextStep = detail.nextStep === null || detail.nextStep === undefined
        ? null
        : (() => {
            const step = detail.nextStep
            const actions = (step.actions ?? [])
              // A tab action for the tab already open would be a no-op button.
              .filter((action) => !(action.kind === 'tab' && action.target === room))
              .map((action, index) => {
                const run = action.kind === 'transition'
                  ? action.to === 'completed'
                    ? completeWithUndo
                    : action.to === 'canceled' || action.to === 'archived'
                      ? () => setConfirmStatus(action.to)
                      : () => act(() => commands.transition({
                          id: item.id, to: action.to, expectedRevision: item.revision,
                        }), t('transitioned'))
                  : action.kind === 'tab'
                    ? () => {
                        setRoomTab(action.target)
                        if (action.editCriteria) setEditingCriteria(true)
                      }
                    : action.kind === 'artifact'
                      ? () => {
                          const artifact = (detail.artifacts ?? [])
                            .find((candidate) => candidate.id === action.artifactId)
                          if (artifact !== undefined) setPreviewArtifact(artifact)
                        }
                      : action.kind === 'retry'
                        ? () => act(() => commands.retryRun({
                            runId: action.runId,
                          }), t('runRetried'))
                        : action.kind === 'start-run'
                          ? () => act(() => commands.startRun({ workItemId: item.id }),
                              (result) => (result?.blocked === true ? t('workspaceScopeNotice') : t('runStarted')))
                        : action.kind === 'mounts'
                          ? () => openEdit(true)
                          : () => {}
                return nextStepButton(
                  action.key,
                  t(action.labelKey),
                  action.testId ?? `next-step-${action.key}`,
                  run,
                  action.primary === true && index === 0,
                )
              })
            return {
              key: step.key,
              title: t(step.titleKey),
              body: fmt(t(step.bodyKey), step.params ?? {}),
              actions,
            }
          })()
      const nextStep = serverNextStep ?? (() => {
        const showCriteria = () => {
          setRoomTab('evidence')
          setEditingCriteria(true)
        }
        if (item.status === 'draft') {
          return item.acceptanceCriteria.length === 0
            ? {
                key: 'draft-criteria',
                title: t('nextStepDraftTitle'),
                body: t('nextStepDraftBody'),
                actions: [nextStepButton('criteria', t('nextStepStartCriteria'), 'next-step-criteria', showCriteria, true)],
              }
            : {
                key: 'draft-ready',
                title: t('nextStepDraftReadyTitle'),
                body: t('nextStepDraftReadyBody'),
                actions: transitions.includes('ready')
                  ? [nextStepButton('ready', t('nextStepMarkReady'), 'next-step-ready', () => act(
                    () => commands.transition({ id: item.id, to: 'ready', expectedRevision: item.revision }),
                    t('transitioned')), true)]
                  : [],
              }
        }
        if (item.status === 'ready') {
          return { key: 'ready', title: t('nextStepReadyTitle'), body: t('nextStepReadyBody'), actions: [] }
        }
        if (item.status === 'queued' || item.status === 'in_progress') {
          // Nothing for the reader to do: the work is running. 「查看进度」
          // pointed at the 进展 tab sitting directly under this sentence, so
          // the strip had a button that duplicated the tab bar — and a card
          // that only narrates renders as one quiet line instead (see
          // nextStepBlock below).
          const held = (detail.dependencies ?? []).filter((dependency) => dependency.met === false)
          if (item.status === 'queued' && held.length > 0) {
            return {
              key: 'held',
              title: t('nextStepActiveTitle'),
              body: fmt(t('dispatchHeldHint'), { titles: held.map((dependency) => dependency.title).join('、') }),
              actions: [],
            }
          }
          return {
            key: 'active',
            title: t('nextStepActiveTitle'),
            body: t('nextStepActiveBody'),
            actions: [],
          }
        }
        if (item.status === 'awaiting_input' || item.status === 'blocked') {
          const scopeBlock = workspaceScopeBlocked(item.waitingReason)
          if (scopeBlock !== null) {
            return {
              key: 'scope',
              title: t('nextStepScopeTitle'),
              body: fmt(t('nextStepScopeBody'), {
                paths: scopeBlock.paths.length === 0 ? t('workspaceScopeBlockedShort') : scopeBlock.paths.join('、'),
              }),
              actions: [nextStepButton('mounts', t('nextStepScopeMounts'), 'next-step-scope-mounts',
                () => openEdit(true), true)],
            }
          }
          return {
            key: 'input',
            title: t('nextStepInputTitle'),
            body: t('nextStepInputBody'),
            actions: [nextStepButton('progress', t('nextStepViewProgress'), 'next-step-progress',
              () => setRoomTab('progress'), true)],
          }
        }
        if (item.status === 'awaiting_review') {
          // The review has an order: read what was delivered, judge the rubric,
          // then accept the delivery. The strip names the half that is still
          // missing — repeating "judge every criterion" after every criterion
          // passed made a finished review look unfinished and left the only
          // closing move (标记为完成) in the header where nobody looked.
          if (requiredCriteria.length === 0) {
            return {
              key: 'review-no-criteria',
              title: t('nextStepReviewNoCriteriaTitle'),
              body: t('completeBlockedNoCriteria'),
              actions: [nextStepButton('criteria', t('nextStepStartCriteria'),
                'next-step-criteria', showCriteria, true)],
            }
          }
          if (unmet.length === 0 && primaryAccepted && !gateOpen) {
            // Every criterion reads "passed" and the delivery is accepted, yet
            // the gate is shut: a verdict no person stands behind.
            return {
              key: 'review-unverified',
              title: t('nextStepReviewReadyTitle'),
              body: t('completeBlockedUnverified'),
              actions: [],
            }
          }
          if (unmet.length === 0 && primaryAccepted) {
            return {
              key: 'review-complete',
              title: t('nextStepReviewReadyTitle'),
              body: t('nextStepReviewReadyBody'),
              actions: [nextStepButton('complete', t('markComplete'), 'next-step-complete',
                () => act(() => commands.transition({
                  id: item.id, to: 'completed', expectedRevision: item.revision,
                }), t('transitioned')), true)],
            }
          }
          if (unmet.length === 0) {
            return {
              key: 'review-accept',
              title: t('nextStepReviewAcceptTitle'),
              body: t('nextStepReviewAcceptBody'),
              actions: [nextStepButton('deliverable', t('nextStepReviewOpenPrimary'),
                'next-step-primary', () => setPreviewArtifact(primaryArtifact), true)],
            }
          }
          // The review has an order: read what was delivered, then judge it.
          // A room that opened on the verdicts with unread reports in the next
          // tab asked the reviewer to judge an answer they had not seen.
          const reviewActions = []
          if (pendingDeliverables > 0 && room !== 'deliverables') {
            reviewActions.push(nextStepButton('deliverables', t('nextStepViewDeliverables'),
              'next-step-deliverables', () => setRoomTab('deliverables'), true))
          }
          if (room !== 'evidence') {
            reviewActions.push(nextStepButton('evidence', t('openEvidence'), 'next-step-evidence',
              () => setRoomTab('evidence'), reviewActions.length === 0))
          }
          return {
            key: 'review',
            title: t('nextStepReviewTitle'),
            body: pendingDeliverables > 0 && room !== 'deliverables'
              ? fmt(t('nextStepReviewArtifacts'), { count: pendingDeliverables })
              : failedRequired > 0
                ? fmt(t(failedRequired === 1 ? 'nextStepReviewFailedOne' : 'nextStepReviewFailed'), {
                    failed: failedRequired,
                  })
                : fmt(t(pendingRequired === 1 ? 'nextStepReviewPendingOne' : 'nextStepReviewPending'), {
                    count: pendingRequired,
                  }),
            actions: reviewActions,
          }
        }
        if (item.status === 'completed') {
          return { key: 'done', title: t('nextStepDoneTitle'), body: t('nextStepDoneBody'), actions: [] }
        }
        return null
      })()
      // A strip earns its card when it carries a move you can make. States
      // that only narrate — running, ready, done — become one quiet line:
      // a 75px tinted panel repeating the status pill pushed the tab strip
      // (and the work behind it) 56px further down on every visit.
      const nextStepBlock = nextStep === null ? null : (nextStep.actions.length === 0
        ? h('p', {
            key: 'next-step', className: 'wb-next-step-line',
            'data-testid': 'next-step', 'data-status': item.status,
          }, [
            h('strong', { key: 'title' }, nextStep.title),
            // Title and body are two sentences. An 8px flex gap is not a stop
            // between them in Chinese, so the line read 「…等你验收逐条判定…」
            // as one clause; the middot is the same separator the meta row uses.
            h('span', { key: 'sep', className: 'wb-next-step-sep', 'aria-hidden': 'true' }, '·'),
            h('span', { key: 'body' }, nextStep.body),
          ])
        : h('section', {
            key: 'next-step', className: 'wb-next-step', 'data-testid': 'next-step', 'data-status': item.status,
          }, [
            h('div', { key: 'text', className: 'wb-next-step-text' }, [
              h('h3', { key: 'title', className: 'wb-next-step-title' }, nextStep.title),
              h('p', { key: 'body', className: 'wb-next-step-body' }, nextStep.body),
            ]),
            h('div', { key: 'actions', className: 'wb-next-step-actions' }, nextStep.actions),
          ]))

      // The waiting chip is the room's one-line answer to "why is this not
      // moving?" — the status pill says what it is, not what it needs.
      const waiting = detail.waiting ?? null
      const waitingChip = waiting === null || waiting.summaryKey === null || waiting.kind === 'run'
        ? null
        : h('span', {
            key: 'waiting',
            className: `wb-waiting-chip${waiting.overdue === true ? ' wb-waiting-overdue' : ''}`,
            'data-testid': 'detail-waiting',
            'data-kind': waiting.kind,
            title: waiting.reason === null || waiting.reason === undefined
              ? undefined
              : (transitionReasonText(waiting.reason, t) || waiting.reason),
          }, [
            h('span', { key: 'dot', className: 'wb-waiting-dot', 'aria-hidden': 'true' }),
            h('span', { key: 'text' }, fmt(t(waiting.summaryKey), waiting.params ?? {})),
            waiting.since === null
              ? null
              : h('span', { key: 'age', className: 'wb-waiting-age' }, elapsedAgo(waiting.since, t)),
          ])

      const header = h('div', { className: 'wb-detail-head' }, [
        h('div', { key: 'identity' }, [
          // The room is a page, not a panel: with the list's h1 gone this was
          // the only heading above the room's h3 sections, and it was an h2 —
          // so a reader jumping by heading found no page title at all.
          h('h1', {
            key: 'title', ref: roomTitleRef, tabIndex: -1, 'data-testid': 'room-title',
          }, item.title),
          h('div', { key: 'meta', className: 'wb-meta-row' }, [
            h('span', {
              key: 'status', 'data-testid': 'detail-status', 'data-status': item.status,
            }, h(StatusPill, { status: item.status })),
            h(PriorityTag, { key: 'priority', priority: item.priority }),
            waitingChip,
            h('span', { key: 'created', className: 'wb-muted wb-small' },
              `${t('createdAt')} ${shortTime(item.createdAt)}`),
          ]),
        ]),
        h('div', { key: 'actions', className: 'wb-transitions' }, [
          item.status === 'archived' ? null : h('button', {
            key: 'edit',
            type: 'button',
            className: 'wb-btn wb-btn-small',
            'data-testid': 'task-edit',
            onClick: () => openEdit(),
          }, t('editTask')),
          // One destination deserves a button: completing. Every other
          // legal move is a rare administrative step, so it lives in one
          // menu instead of five equal-weight boxes.
          transitions.filter((status) => status !== 'completed').length === 0
            ? null
            : h('select', {
              key: 'transition',
              className: 'wb-input wb-select wb-status-move',
              'data-testid': 'task-transition',
              'aria-label': t('changeStatus'),
              value: '',
              disabled: busy,
              onChange: (event) => {
                const to = event.target.value
                if (to === '') return
                event.target.value = ''
                const opener = event.target
                const transitionNow = () => act(() => commands.transition({
                  id: item.id,
                  to,
                  expectedRevision: item.revision,
                  waitingReason: to === 'blocked' ? 'blocked from Workbench UI' : undefined,
                }), t('transitioned'))
                // The preview decides whether this is a quiet move or one that
                // needs a confirmation: a destructive step, or one with a gate
                // or warning worth reading first. If the preview itself fails,
                // the move still runs — it must not become a new failure mode.
                commands.previewTransition({ id: item.id, to })
                  .then((preview) => {
                    const warnings = preview?.warnings ?? []
                    if (preview?.requiresConfirm === true || warnings.length > 0) {
                      returnFocusRef.current = opener
                      setConfirmPreview(preview)
                      setConfirmStatus(to)
                      return
                    }
                    transitionNow()
                  })
                  .catch(() => transitionNow())
              },
            }, [
              h('option', { key: 'none', value: '' }, t('changeStatus')),
              ...transitions.filter((status) => status !== 'completed')
                .map((status) => h('option', {
                  key: status, value: status, 'data-testid': `to-${status}`,
                }, localeRef(`status_${status}`))),
            ]),
          // The next-step strip already leads with this exact button. Two
          // primaries for one move made the room look like it asked twice.
          transitions.includes('completed') && (detail.nextStep?.actions ?? [])
            .every((action) => !(action.kind === 'transition' && action.to === 'completed'))
            ? h('button', {
            key: 'completed',
            type: 'button',
            className: 'wb-btn wb-btn-small wb-btn-primary',
            'data-testid': 'to-completed',
            disabled: busy || !canComplete,
            'aria-label': !canComplete ? blockedCopy : undefined,
            onClick: () => {
              if (pendingDeliverables > 0) { setConfirmComplete(true); return }
              completeWithUndo()
            },
          }, t('markComplete')) : null,
          transitions.includes('completed') && !canComplete
            ? h('span', {
                key: 'complete-hint',
                className: 'wb-hint wb-hint-complete',
                role: 'note',
                'data-testid': 'complete-hint',
              }, blockedCopy)
            : null,
        ]),
      ])

      const scopeBlock = item.scope.length === 0 ? [] : [
        h('h3', { key: 'scope-title' }, t('scope')),
        h('ul', { key: 'scope-list', className: 'wb-bullets' },
          item.scope.map((entry, index) => h('li', { key: index }, entry))),
      ]
      const exclusionBlock = item.exclusions.length === 0 ? [] : [
        h('h3', { key: 'exclusions-title' }, t('exclusions')),
        h('ul', { key: 'exclusions-list', className: 'wb-bullets' },
          item.exclusions.map((entry, index) => h('li', { key: index }, entry))),
      ]

      // The reference facts used to live inside the Brief card, so the body
      // column narrowed on that tab and widened by 300px on every other one.
      // The rail now belongs to the room: all five tabs share one grid.
      const factsRail = h('aside', {
        key: 'facts', className: 'wb-facts-panel wb-room-facts', 'aria-label': t('factsLabel'),
      }, h('dl', { key: 'facts-list', className: 'wb-facts' }, [
        h('div', { key: 'project' }, [
          h('dt', { key: 'label' }, t('project')),
          h('dd', { key: 'value' }, projectTitle(detail.project ?? null, t) || t('none')),
        ]),
        h('div', { key: 'type' }, [
          h('dt', { key: 'label' }, t('type')),
          // A type the workbench decided is marked as such, with the reason it
          // gave; a type a person chose or changed carries no mark.
          h('dd', { key: 'value', title: detail.typeReason ?? item.type }, [
            typeLabel(item.type),
            detail.typeSource === 'agent' || detail.typeSource === 'heuristic'
              ? h('span', { key: 'source', className: 'wb-muted wb-small' },
                ` · ${typeSourceLabel(detail.typeSource, t)}`)
              : null,
          ]),
        ]),
        h('div', { key: 'updated' }, [
          h('dt', { key: 'label' }, t('updated')),
          h('dd', { key: 'value' }, shortTime(item.updatedAt)),
        ]),
      ]))


      // One editor wherever the list is shown: it opens with the current list,
      // one criterion a line, because saving replaces the whole list — adding a
      // line and rewriting the set are the same gesture. Before this, the
      // editor existed only inside the empty state, so a task that already had
      // one criterion could never gain a second one from anywhere in the room.
      const openCriteriaEditor = () => {
        setCriteriaDraft(item.acceptanceCriteria
          .map((criterion) => criterion.description).join('\n'))
        setEditingCriteria(true)
      }
      const criteriaEditor = h('div', { key: 'editor', className: 'wb-criteria-editor' }, [
        // Saving sends the whole list back, so a line you delete is a criterion
        // you delete. The editor says so on one line rather than surprising
        // anyone with it after the save.
        h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('criteriaEditorHint')),
        h('textarea', {
          key: 'input',
          className: 'wb-input wb-textarea',
          rows: 3,
          value: criteriaDraft,
          placeholder: t('acceptancePlaceholder'),
          'data-testid': 'new-criteria-input',
          autoFocus: true,
          onChange: (event) => setCriteriaDraft(event.target.value),
        }),
        h('div', { key: 'actions', className: 'wb-inline' }, [
          h('button', {
            key: 'save',
            type: 'button',
            className: 'wb-btn wb-btn-small wb-btn-primary',
            'data-testid': 'save-criteria',
            disabled: busy || criteriaLines.length === 0,
            onClick: () => act(async () => {
              // A line left word for word as it was keeps the optional flag it
              // was given. So does a line edited in place: fixing a typo in an
              // optional criterion used to make it required — a stricter
              // completion gate, silently, from a spelling change. Position is
              // only trusted while the list keeps its length; once a line is
              // added or removed, positions mean nothing and a reworded line
              // falls back to required (a new criterion always is).
              const before = item.acceptanceCriteria
              const wasRequired = new Map(before.map((criterion) => [criterion.description, criterion.required]))
              const inPlace = criteriaLines.length === before.length
              await commands.updateTask({
                id: item.id,
                expectedRevision: item.revision,
                acceptanceCriteria: criteriaLines.map((description, index) => ({
                  description,
                  required: wasRequired.has(description)
                    ? wasRequired.get(description)
                    : (inPlace ? before[index].required : true),
                })),
              })
              setCriteriaDraft('')
              setEditingCriteria(false)
            }, t('criteriaAdded')),
          }, t('save')),
          h('button', {
            key: 'cancel',
            type: 'button',
            className: 'wb-btn wb-btn-small',
            'data-testid': 'cancel-criteria',
            onClick: () => {
              setCriteriaDraft('')
              setEditingCriteria(false)
            },
          }, t('cancel')),
        ]),
      ])



      const giveVerdict = (criterion, status) => act(() => commands.verify({
        id: item.id, criterionId: criterion.id, status,
        note: notes[criterion.id] ?? '', expectedRevision: item.revision,
      }), (result) => {
        // The last criterion closes the task; the undo travels with the
        // confirmation so that automatic close is reversible too.
        if (result?.status === 'completed') offerCompleteUndo()
        return t('verified')
      })
      const closeVerify = () => {
        const pending = confirmVerify
        setConfirmVerify(null)
        if (pending !== null) focusTestId(`verify-${pending.criterion.id}-${pending.status}`)
      }








      const runs = detail.runs ?? []
      const verifications = detail.verifications ?? []
      const visibleVerifications = showAllVerifications ? verifications : verifications.slice(0, 6)
      const activeRun = detail.activeRun ?? null
      const pendingApprovals = (detail.approvals ?? []).filter((approval) => approval.status === 'pending')
      // startRun accepts queued (moves to in_progress) and in_progress (attaches
      // the run in place). It refuses a second live run for the same task.
      const canStartRun = (item.status === 'queued' || item.status === 'in_progress')
        && activeRun === null

      // The instruction form sits at the bottom of the live run's activity
      // stream — the place the instruction will appear once it is delivered.
      const canInterrupt = runtime?.capabilities?.interrupt === true



      // The room says where execution stands before it lists anything: the
      // current stage is RunPhase's job, the next one is derived here from the
      // run's stage rows and the manifest that owns them.
      const stageTitle = new Map((detail.workflow?.stages ?? []).map((stage) => [stage.id, stage]))

      // Every stage report is called `report.json`, so the file name alone never
      // says which stage produced it. The assignment behind the artifact does.
      const artifactOrigin = (artifact) => {
        const assignment = assignmentById.get(artifact.assignmentId)
        if (assignment === undefined) return null
        const title = stageLabel(stageTitle.get(assignment.stageId)?.title ?? assignment.stageId, t)
        return assignment.attempt > 1 ? `${title} · ${fmt(t('attemptNo'), { n: assignment.attempt })}` : title
      }

      // The dialog outlives the click that opened it, and polls keep arriving
      // meanwhile, so what it shows follows the task: the row itself for its
      // verdict, and the newest version of the same file, because every
      // version is a row of its own and the server refuses a verdict on
      // anything older.
      const shownArtifact = (() => {
        if (previewArtifact === null) return null
        const rows = detail.artifacts ?? []
        const opened = rows.find((entry) => entry.id === previewArtifact.id) ?? previewArtifact
        return rows
          .filter((entry) => entry.uri === opened.uri && entry.version > opened.version)
          .sort((a, b) => b.version - a.version)[0] ?? opened
      })()

      const roomTabs = [
        ['brief', t('roomBrief')],
        ['progress', t('roomProgress')],
        ['deliverables', t('roomDeliverables')],
        ['evidence', t('roomEvidence')],
        ['plan', t('roomPlan')],
      ]
      const roomIds = roomTabs.map(([id]) => id)
      const roomNav = h('nav', {
        key: 'room-nav', className: 'wb-room-nav', role: 'tablist', 'aria-label': t('roomTitle'),
        onKeyDown: tabKeyHandler(roomIds, room, setRoomTab, 'room-tab-'),
      }, roomTabs.map(([id, label]) => h('button', {
        key: id,
        type: 'button',
        role: 'tab',
        id: `room-tab-${id}`,
        className: `wb-room-tab${room === id ? ' wb-room-tab-active' : ''}`,
        'aria-selected': room === id ? 'true' : 'false',
        // Only the open panel is in the document; the four closed tabs used to
        // promise panels that did not exist. A tab controls the panel it owns
        // *now*, so the reference travels with the selection.
        'aria-controls': room === id ? `room-panel-${id}` : undefined,
        tabIndex: room === id ? 0 : -1,
        'data-testid': `room-tab-${id}`,
        'data-label': label,
        onClick: () => setRoomTab(id),
      }, label)))

      // The room context: every value, setter and callback the five room
      // components read. One object, so a tab is a component and the four
      // closed ones are never built.
      const rooms = {
        detail,
        t,
        act,
        busy,
        showNotice,
        // Accepting the delivery and applying an auto review can each close
        // the task. Both offer the same undo the last verdict does.
        onAutoCompleted: () => offerCompleteUndo(true),
        items,
        item,
        roomClosed,
        verdictsReadOnly,
        simulatedRuntime,
        notes,
        setNotes,
        depTarget,
        setDepTarget,
        depQuery,
        setDepQuery,
        setReportAssignment,
        setRejecting,
        setConfirmingApproval,
        setConfirmCancelRun,
        setAbandoningRun,
        setConfirmVerify,
        autoReviewState,
        setAutoReviewState,
        showAllActivity,
        setShowAllActivity,
        showAllVerifications,
        setShowAllVerifications,
        openEvidence,
        setOpenEvidence,
        editingCriteria,
        canAddCriteria,
        depCandidates,
        depMatches,
        assignmentById,
        setRoomTab,
        guidance,
        setGuidance,
        commandText,
        setCommandText,
        commandMode,
        setCommandMode,
        setPreviewArtifact,
        expandedRevision,
        setExpandedRevision,
        setRevisingPlan,
        openAttachment,
        setOpenAttachment,
        attachmentInputRef,
        scopeBlock,
        exclusionBlock,
        factsRail,
        openCriteriaEditor,
        criteriaEditor,
        giveVerdict,
        runs,
        verifications,
        visibleVerifications,
        activeRun,
        pendingApprovals,
        canStartRun,
        canInterrupt,
        stageTitle,
        artifactOrigin,
      }
      const roomBody = room === 'brief' ? h(BriefRoom, rooms)
        : room === 'progress' ? h(ProgressRoom, rooms)
          : room === 'deliverables' ? h(DeliverablesRoom, rooms)
            : room === 'evidence' ? h(EvidenceRoom, rooms)
              : h(PlanRoom, rooms)

      // The tab strip sits directly under the title and never moves: the
      // next-step banner is content (and the evidence tab does not carry one),
      // so it belongs below the tabs, not between them and the header.
      return h('div', { className: 'wb-detail' }, [
        header,
        roomNav,
        nextStepBlock,
        roomBody,
        editDraft === null ? null : h(EditTaskDialog, {
          key: 'edit',
          item,
          projects,
          draft: editDraft,
          setDraft: setEditDraft,
          t,
          busy,
          act,
          onClose: () => setEditDraft(null),
        }),
        confirmVerify === null ? null : h('div', {
          key: 'confirm-verify',
          className: 'wb-modal-backdrop',
          onClick: (event) => { if (event.target === event.currentTarget) closeVerify() },
          onKeyDown: (event) => {
            if (event.key === 'Escape') { closeVerify(); return }
            trapDialogTab(event)
          },
        },
          h('div', {
            className: 'wb-modal',
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-labelledby': 'verify-unrun-title',
            'data-testid': 'verify-unrun-confirm',
          }, [
            h('h2', { key: 'title', id: 'verify-unrun-title' }, t('verifyUnrunTitle')),
            h('p', { key: 'body', className: 'wb-muted' }, t('verifyUnrunBody')),
            h('div', { key: 'actions', className: 'wb-modal-actions' }, [
              h('button', {
                key: 'cancel', type: 'button', className: 'wb-btn wb-btn-primary',
                'data-testid': 'verify-unrun-cancel', autoFocus: true, onClick: closeVerify,
              }, t('verifyUnrunCancel')),
              h('button', {
                key: 'ok', type: 'button', className: 'wb-btn',
                'data-testid': 'verify-unrun-confirm-yes',
                onClick: () => {
                  const pending = confirmVerify
                  setConfirmVerify(null)
                  giveVerdict(pending.criterion, pending.status)
                },
              }, t('verifyUnrunConfirm')),
            ]),
          ])),
        reportAssignment === null ? null : h(ReportDialog, {
          key: 'report',
          assignment: assignmentById.get(reportAssignment) ?? null,
          assignmentId: reportAssignment,
          t,
          onClose: () => setReportAssignment(null),
        }),
        previewArtifact === null ? null : h(DeliverableDialog, {
          key: 'deliverable',
          artifact: shownArtifact,
          item,
          origin: artifactOrigin(shownArtifact),
          simulatedRuntime,
          t,
          busy,
          act,
          onAutoCompleted: () => offerCompleteUndo(true),
          onRequestChanges: () => {
            setChangeNote({ artifact: shownArtifact })
            setPreviewArtifact(null)
          },
          onClose: () => setPreviewArtifact(null),
        }),
        revisingPlan ? h(PlanRevisionDialog, {
          key: 'revise-plan',
          item,
          t,
          busy,
          act,
          onClose: () => setRevisingPlan(false),
        }) : null,
        changeNote === null ? null : h(ChangeRequestDialog, {
          key: 'change-note',
          item,
          artifact: changeNote.artifact ?? null,
          t,
          busy,
          act,
          onClose: () => setChangeNote(null),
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
            act(() => decideApproval(approval.id, 'approved'), t('approvalDecided'))
          },
          testid: 'approve-confirm',
          openerSelector: `[data-testid="approve-${confirmingApproval.id}"]`,
          fallbackSelector: '[data-testid="room-title"]',
        }),
        confirmCancelRun && activeRun !== null ? h(ConfirmDialog, {
          key: 'cancel-run',
          t,
          title: t('cancelRunConfirmTitle'),
          body: t('cancelRunConfirmBody'),
          confirmLabel: t('cancelRunConfirm'),
          tone: 'danger',
          busy,
          onCancel: () => setConfirmCancelRun(false),
          onConfirm: () => {
            const run = activeRun
            setConfirmCancelRun(false)
            act(() => commands.cancelRun({ runId: run.id }), t('runCanceled'))
          },
          testid: 'cancel-run-confirm',
          openerSelector: '[data-testid="cancel-run"]',
          fallbackSelector: '[data-testid="room-title"]',
        }) : null,
        rejecting === null ? null : h(RejectDialog, {
          key: 'reject',
          approval: rejecting,
          t,
          busy,
          openerSelector: `[data-testid="reject-${rejecting.id}"]`,
          fallbackSelector: '[data-testid="room-title"]',
          onCancel: () => setRejecting(null),
          onConfirm: async (note) => {
            await act(() => decideApproval(rejecting.id, 'rejected', note), t('approvalDecided'))
            setRejecting(null)
          },
        }),
        confirmStatus === null ? null : h('div', {
          key: 'confirm-status',
          className: 'wb-modal-backdrop',
          onClick: (event) => { if (event.target === event.currentTarget) { setConfirmStatus(null); setConfirmPreview(null) } },
          onKeyDown: (event) => {
            if (event.key === 'Escape') { setConfirmStatus(null); setConfirmPreview(null); return }
            trapDialogTab(event)
          },
        },
          h('div', {
            className: 'wb-modal',
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-labelledby': 'room-confirm-title',
            'data-testid': 'room-confirm',
          }, [
            h('h2', { key: 'title', id: 'room-confirm-title' }, confirmPreview === null || (confirmPreview.warnings ?? []).length === 0
              ? t('destructiveTitle')
              : t('transitionPreviewTitle')),
            h('p', { key: 'body', className: 'wb-muted' }, fmt(t('destructiveBody'), {
              title: item.title, to: localeRef(`status_${confirmStatus}`),
            })),
            confirmPreview === null ? null : h('ul', {
              key: 'preview', className: 'wb-bullets', 'data-testid': 'room-confirm-preview',
            }, [
              ...(confirmPreview.warnings ?? []).map((warning, index) => h('li', {
                key: `w-${index}`, className: 'wb-error-text',
              }, previewLine('transitionWarn', warning))),
              ...(confirmPreview.effects ?? []).map((effect, index) => h('li', {
                key: `e-${index}`, className: 'wb-muted',
              }, previewLine('transitionEffect', effect))),
            ]),
            h('div', { key: 'actions', className: 'wb-modal-actions' }, [
              h('button', {
                key: 'keep', type: 'button', className: 'wb-btn',
                'data-testid': 'room-confirm-keep', autoFocus: true,
                onClick: () => { setConfirmStatus(null); setConfirmPreview(null) },
              }, t('destructiveKeep')),
              h('button', {
                key: 'ok', type: 'button',
                className: `wb-btn ${confirmStatus === 'canceled' || confirmStatus === 'archived' ? 'wb-btn-danger-solid' : 'wb-btn-primary'}`,
                'data-testid': 'room-confirm-ok',
                onClick: () => {
                  const status = confirmStatus
                  setConfirmStatus(null)
                  setConfirmPreview(null)
                  act(() => commands.transition({
                    id: item.id, to: status, expectedRevision: item.revision,
                  }), t('transitioned'))
                },
              }, confirmStatus === 'canceled' || confirmStatus === 'archived'
                ? t('destructiveConfirm')
                : t('transitionConfirm')),
            ]),
          ])),
        // The review has a last step that can be skipped by accident. This
        // asks once, in the same shape as the archive confirm, and puts the
        // safe answer first.
        confirmComplete ? h('div', {
          key: 'confirm-complete',
          className: 'wb-modal-backdrop',
          onClick: (event) => { if (event.target === event.currentTarget) closeComplete() },
          onKeyDown: (event) => {
            if (event.key === 'Escape') { closeComplete(); return }
            trapDialogTab(event)
          },
        },
          h('div', {
            className: 'wb-modal',
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-labelledby': 'room-complete-title',
            'data-testid': 'room-complete-confirm',
          }, [
            h('h2', { key: 'title', id: 'room-complete-title' }, t('completeUnreviewedTitle')),
            h('p', { key: 'body', className: 'wb-muted' },
              fmt(t('completeUnreviewedBody'), { count: pendingDeliverables })),
            h('div', { key: 'actions', className: 'wb-modal-actions' }, [
              h('button', {
                key: 'review', type: 'button', className: 'wb-btn wb-btn-primary',
                'data-testid': 'complete-review-first', autoFocus: true,
                onClick: () => { setConfirmComplete(false); setRoomTab('deliverables'); focusTestId('room-tab-deliverables') },
              }, t('completeReviewFirst')),
              h('button', {
                key: 'ok', type: 'button', className: 'wb-btn',
                'data-testid': 'complete-confirm',
                onClick: () => {
                  setConfirmComplete(false)
                  completeWithUndo()
                },
              }, t('completeAnyway')),
            ]),
          ])) : null,
        // The second confirmation for giving up on a commit that kept failing.
        // `force` is what makes the server delete a worktree it is otherwise
        // protecting, so the reader is told what is being thrown away.
        abandoningRun === null ? null : h(ConfirmDialog, {
          key: 'abandon-workspace',
          t,
          title: t('abandonWorkspaceTitle'),
          body: t('abandonWorkspaceBody'),
          confirmLabel: t('abandonWorkspace'),
          tone: 'danger',
          busy,
          testid: 'abandon-workspace-confirm',
          openerSelector: `[data-testid="run-workspace-abandon-${abandoningRun}"]`,
          fallbackSelector: '[data-testid="room-title"]',
          onCancel: () => setAbandoningRun(null),
          onConfirm: () => {
            const runId = abandoningRun
            setAbandoningRun(null)
            act(() => commands.cleanupWorkspace({ runId, force: true }), t('abandonWorkspaceDone'))
          },
        }),
      ])
    }

