    /**
     * One run's detail, read once per tick and shared by every panel that
     * shows it: the room draws the phase chips and the stage list from the
     * same payload, so one run is one request however many panels show it.
     * A run that is still going is re-read every 2 s; a finished one is read
     * once per `revision` (the task row the panel was given changed).
     *
     * `read(runId)` is what fetches it, so the store can be driven without a
     * host.
     */
    const RUN_POLL_MS = 2000

    function createRunStore(read, pollMs = RUN_POLL_MS) {
      const entries = new Map()

      const entryFor = (runId) => {
        let entry = entries.get(runId)
        if (entry === undefined) {
          entry = {
            value: null, listeners: new Set(), live: 0, timer: null, ticket: 0, loading: false, forget: null,
          }
          entries.set(runId, entry)
        }
        return entry
      }

      const fetch = (runId, entry) => {
        // A second panel mounting while a read is on its way waits for that
        // one instead of starting another.
        if (entry.loading) return
        const ticket = entry.ticket + 1
        entry.ticket = ticket
        entry.loading = true
        Promise.resolve()
          .then(() => read(runId))
          .then((value) => {
            entry.loading = false
            // An answer to an older question must not paint over a newer one.
            if (ticket !== entry.ticket) return
            entry.value = value
            for (const listener of [...entry.listeners]) listener()
          })
          .catch(() => { entry.loading = false })
      }

      const sync = (runId, entry) => {
        const wanted = entry.live > 0 && entry.listeners.size > 0
        if (wanted && entry.timer === null) {
          entry.timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            fetch(runId, entry)
          }, pollMs)
        } else if (!wanted && entry.timer !== null) {
          clearInterval(entry.timer)
          entry.timer = null
        }
      }

      // One subscriber in, one function out. The room's panels and the board's
      // cards both go through this, so a run is read once per tick however
      // many places show it.
      const attach = (runId, live, listener) => {
        const current = entryFor(runId)
        // A panel whose props changed unsubscribes and subscribes again in
        // the same commit: what was already read has to still be there.
        if (current.forget !== null) {
          clearTimeout(current.forget)
          current.forget = null
        }
        current.listeners.add(listener)
        if (live) current.live += 1
        fetch(runId, current)
        sync(runId, current)
        return () => {
          current.listeners.delete(listener)
          if (live) current.live -= 1
          sync(runId, current)
          if (current.listeners.size > 0 || current.forget !== null) return
          if (current.timer !== null) {
            clearInterval(current.timer)
            current.timer = null
          }
          // Forgotten only once the next commit has had its chance to
          // subscribe again, so a re-render never flashes "loading".
          current.forget = setTimeout(() => {
            if (current.listeners.size === 0) entries.delete(runId)
          }, 0)
        }
      }

      function useRunDetail(runId, revision, live) {
        const entry = entryFor(runId)
        const [, setTick] = React.useState(0)
        const force = React.useCallback(() => setTick((value) => value + 1), [])
        React.useEffect(() => attach(runId, live, force), [runId, revision, live, force])
        return entry.value
      }

      // Many runs at once, for the board's cards: `runIds` is every run a card
      // shows, `liveRunIds` the ones still advancing. A live run is polled; a
      // finished one is read once. A run that appears, or whose liveness
      // changes, is read again; the others are left alone.
      function useRunSummaries(runIds, liveRunIds) {
        const key = runIds.join('|')
        const liveKey = liveRunIds.join('|')
        const [, setTick] = React.useState(0)
        // What this component is subscribed to: run id → { live, off }.
        const attached = React.useRef(new Map())
        // The subscription is reconciled, not torn down and rebuilt, so a card
        // whose run starts or finishes costs one read rather than a read of
        // every run on the board. Unmount is the only thing that ends it all.
        React.useEffect(() => () => {
          for (const entry of attached.current.values()) entry.off()
          attached.current.clear()
        }, [])
        React.useEffect(() => {
          const ids = key === '' ? [] : key.split('|')
          const wanted = new Set(ids)
          const liveSet = new Set(liveKey === '' ? [] : liveKey.split('|'))
          const force = () => setTick((value) => value + 1)
          const current = attached.current
          for (const [runId, entry] of [...current]) {
            if (wanted.has(runId) && entry.live === liveSet.has(runId)) continue
            entry.off()
            current.delete(runId)
          }
          for (const runId of ids) {
            if (current.has(runId)) continue
            const live = liveSet.has(runId)
            current.set(runId, { live, off: attach(runId, live, force) })
          }
        }, [key, liveKey])
        const summaries = {}
        for (const runId of key === '' ? [] : key.split('|')) {
          const value = entries.get(runId)?.value
          if (value !== null && value !== undefined) summaries[runId] = value
        }
        return summaries
      }

      return { useRunDetail, useRunSummaries, size: () => entries.size }
    }

    const runStore = createRunStore((runId) => queries.run(runId))
    const useRunDetail = runStore.useRunDetail
    const useRunSummaries = runStore.useRunSummaries

    function RunStages({ runId, revision, live, t }) {
      const runDetail = useRunDetail(runId, revision, live)

      if (runDetail === null) return h('p', { className: 'wb-muted wb-small' }, t('loading'))
      const assignmentsByStage = new Map()
      for (const assignment of runDetail.assignments) {
        const list = assignmentsByStage.get(assignment.stageId)
        if (list === undefined) assignmentsByStage.set(assignment.stageId, [assignment])
        else list.push(assignment)
      }
      const assignmentFor = (stageId) => assignmentsByStage.get(stageId)?.[0] ?? null
      // A stage that was retried has several assignment rows; the highest
      // attempt number (or row count, whichever is larger) is what we badge.
      const attemptFor = (stageId) => {
        const list = assignmentsByStage.get(stageId) ?? []
        return list.reduce(
          (max, assignment) => Math.max(max, Number(assignment.attempt) || 0),
          list.length,
        )
      }
      const timeline = Array.isArray(runDetail.timeline) ? runDetail.timeline : []
      const longest = Math.max(1, ...timeline.map((stage) => (Number.isFinite(stage.durationMs) ? stage.durationMs : 0)))
      const receipts = Array.isArray(runDetail.receipts) ? runDetail.receipts : []
      const attribution = runDetail.run?.attribution ?? null
      const attributionText = attribution === null || attribution.origin === undefined
        ? null
        : attribution.origin === 'trigger'
          ? fmt(t('attribution_trigger'), {
            name: attribution.trigger?.name ?? attribution.trigger?.triggerId ?? '—',
          })
          : t(`attribution_${attribution.origin}`)
      return h('div', { className: 'wb-stages-wrap' }, [
        attributionText === null ? null : h('p', {
          key: 'attribution', className: 'wb-muted wb-small', 'data-testid': `run-attribution-${runId}`,
        }, `${t('receiptAttribution')} · ${attributionText}`),
        h('div', { key: 'stages', className: 'wb-stages' }, [
          ...runDetail.stages.map((stage) => {
            const assignment = assignmentFor(stage.stageId)
            const duration = durationText(stage.startedAt, stage.endedAt, t)
            const title = [stage.stageId]
            if (assignment !== null) title.push(roleLabel(assignment.agentProfile, t), `${t('attempt')} ${assignment.attempt}`)
            if (duration !== '') title.push(fmt(t('runDuration'), { duration }))
            const attempt = attemptFor(stage.stageId)
            const label = stageLabel(stage.stageId, t)
            return h('span', {
              key: stage.id,
              className: `wb-stage wb-stage-${stage.status}`,
              'data-testid': `stage-${stage.stageId}`,
              'data-stage-status': stage.status,
              title: title.join(' · '),
            }, attempt > 1 ? `${label} ${fmt(t('attemptBadge'), { count: attempt })}` : label)
          }),
          h('span', { key: 'count', className: 'wb-muted wb-small' },
            countLabel(runDetail.assignments.length, 'assignmentsCountOne', 'assignmentsCount', t)),
        ]),
        timeline.length === 0 ? null : h('div', {
          key: 'timeline', className: 'wb-timeline', 'data-testid': `run-timeline-${runId}`,
        }, [
          h('span', { key: 'title', className: 'wb-muted wb-small' }, t('timelineTitle')),
          ...timeline.map((stage) => {
          const seconds = stage.durationMs === null ? null : Math.round(stage.durationMs / 1000)
          return h('div', {
            key: `${stage.stageId}-${stage.assignmentId ?? 'none'}`,
            className: 'wb-timeline-row', 'data-testid': `timeline-${stage.stageId}`,
          }, [
            h('span', { key: 'name', className: 'wb-timeline-name' }, stageLabel(stage.stageId, t)),
            h('span', { key: 'bar', className: 'wb-timeline-bar' }, seconds === null ? null : h('span', {
              className: 'wb-timeline-fill',
              style: { width: `${Math.max(2, Math.round((stage.durationMs / longest) * 100))}%` },
            })),
            h('span', { key: 'time', className: 'wb-muted wb-small' },
              seconds === null ? t('timelineNoData') : fmt(t('runSeconds'), { n: seconds })),
            stage.toolCalls?.total > 0
              ? h('span', { key: 'tools', className: 'wb-muted wb-small' },
                fmt(t('timelineTools'), { count: stage.toolCalls.total }))
              : null,
          ])
          }),
        ]),
        // A fresh run has nothing to disclose yet; an empty "receipt (0)"
        // was a fold-out that opened onto nothing.
        receipts.length === 0 ? null : h('details', {
          key: 'receipts', className: 'wb-receipts', 'data-testid': `run-receipts-${runId}`,
        }, [
          h('summary', { key: 'summary' }, `${t('receiptTitle')} (${receipts.length})`),
          h('div', { key: 'list' }, receipts.map((receipt) => h('div', {
              key: receipt.assignmentId, className: 'wb-receipt',
              'data-testid': `receipt-${receipt.stageId}`,
            }, [
              h('strong', { key: 'stage' }, stageLabel(receipt.stageId, t)),
              h('span', { key: 'at', className: 'wb-muted wb-small' },
                ` · ${fmt(t('receiptRecorded'), { time: shortTime(receipt.recordedAt) })}`),
              h('ul', { key: 'items', className: 'wb-receipt-list' }, [
                receipt.instruction === undefined ? null : h('li', { key: 'instruction' },
                  `${t('receiptInstruction')} · ${receipt.instruction.chars} · ${receipt.instruction.hash}`),
                receipt.delivery === undefined ? null : h('li', { key: 'delivery' }, [
                  `${t('receiptDelivery')} · ${t('receiptDeliveryPrepared')}`,
                  receipt.delivery.load === undefined
                    ? ''
                    : ` · ${fmt(t('receiptLoad'), { n: receipt.delivery.load.totalChars ?? 0 })}`,
                  Array.isArray(receipt.delivery.truncated) && receipt.delivery.truncated.length > 0
                    ? ` · ${fmt(t('receiptTruncated'), { n: receipt.delivery.truncated.length })}`
                    : '',
                ]),
                receipt.playbook === null || receipt.playbook === undefined ? null : h('li', { key: 'playbook' },
                  `${t('receiptPlaybook')} · ${receipt.playbook}`),
                Array.isArray(receipt.principles) && receipt.principles.length > 0
                  ? h('li', { key: 'principles' }, `${t('receiptPrinciples')} · ${receipt.principles.join(', ')}`)
                  : null,
                Array.isArray(receipt.priorWork) && receipt.priorWork.length > 0
                  ? h('li', { key: 'prior' },
                    `${t('receiptPriorWork')} · ${receipt.priorWork.map((entry) => entry.uri).join(', ')}`)
                  : null,
                Array.isArray(receipt.commands) && receipt.commands.length > 0
                  ? h('li', { key: 'commands' }, `${t('receiptCommands')} · ${receipt.commands.length}`)
                  : null,
                receipt.context === undefined ? null : h('li', { key: 'context' },
                  `${t('receiptContext')} · ${receipt.context.cwd ?? '—'}`),
              ]),
            ]))),
        ]),
      ])
    }

    /** How many stream entries are shown before the reader asks for the rest. */
    const STREAM_VISIBLE = 60

    // One phrase per lifecycle event in the stream. An event this table does
    // not know is shown by its own name rather than hidden.
    const STREAM_EVENTS = {
      session_created: ['会话已创建', 'Session created'],
      turn_started: ['开始一轮', 'Turn started'],
      turn_ended: ['本轮结束', 'Turn ended'],
      turn_interrupted: ['被中断', 'Interrupted'],
      stage_completed: ['阶段完成', 'Stage completed'],
      approval_requested: ['等待审批', 'Waiting for approval'],
      approval_asked: ['请求审批', 'Approval asked'],
      approval_decided: ['审批已决定', 'Approval decided'],
      sandbox_mode: ['沙箱模式', 'Sandbox mode'],
      approval_policy: ['审批策略', 'Approval policy'],
      cwd_changed: ['工作目录变更', 'Working directory changed'],
      model_retry: ['模型重试', 'Model retry'],
      compaction_started: ['上下文压缩', 'Context compaction'],
      canceled: ['已取消', 'Canceled'],
      workspace_ready: ['工作区已就绪', 'Workspace ready'],
      snapshot_ready: ['只读快照已就绪', 'Read-only snapshot ready'],
      workspace_carried: ['已带入上次退回的改动', 'Carried over the sent-back changes'],
      workspace_carry_failed: ['未能带入上次退回的改动', 'Could not carry over the sent-back changes'],
      workspace_failed: ['工作区准备失败', 'Workspace preparation failed'],
      workspace_committed: ['已提交到分支', 'Committed to the branch'],
      workspace_rescued: ['取消前的改动已保留到分支', 'Changes kept on the branch before cancel'],
      workspace_rescue_failed: ['取消前的改动未能保留', 'Changes could not be kept before cancel'],
      unattended_policy_unavailable: ['宿主不支持无人值守策略', 'Host has no unattended policy'],
      tools_unavailable: ['本阶段没有任何工具', 'This stage has no tool'],
      gate_passed: ['把关通过', 'Gate passed'],
      gate_failed: ['把关未通过', 'Gate failed'],
      gate_verdict_missing: ['把关阶段未写判定行', 'Gate stage wrote no verdict line'],
      lost: ['运行时已丢失', 'Lost by the runtime'],
      interrupted: ['已中断', 'Interrupted'],
      resumed: ['已恢复', 'Resumed'],
    }

    /** The phrase for a system entry, plus the one detail that names what it was about. */
    function streamEventText(payload) {
      const pair = STREAM_EVENTS[payload.event]
      const label = pair === undefined ? String(payload.event ?? 'system') : (uiLocale() === 'zh' ? pair[0] : pair[1])
      const detail = payload.reason ?? payload.mode ?? payload.policy ?? payload.outcome
        ?? payload.summary ?? payload.actionType ?? payload.tool ?? payload.cwd
      return detail === null || detail === undefined || detail === '' ? label : `${label} · ${detail}`
    }

    /**
     * One run's activity stream: what each stage was handed, the tool calls and
     * messages that followed, the instructions a person added, and how it
     * ended. A live run is read after its cursor every 1.5s; a finished one is
     * a fold-out that is loaded when it is opened.
     */
    function RunActivity({ runId, live, footer, t }) {
      const [open, setOpen] = React.useState(live)
      const [state, setState] = React.useState({ entries: [], loaded: false, error: null })
      const [showAll, setShowAll] = React.useState(false)
      const cursorRef = React.useRef(0)

      React.useEffect(() => {
        if (!open) return undefined
        let alive = true
        let busy = false
        const read = async (after, replace) => {
          if (busy) return
          busy = true
          try {
            let cursor = after
            let fresh = replace
            // A long stream pages forward; the bound keeps one read from
            // walking an unbounded history.
            for (let page = 0; page < 25; page += 1) {
              const value = await queries.activity(runId, cursor, 200)
              if (!alive) return
              cursor = value.cursor
              setState((prev) => ({
                loaded: true,
                error: null,
                entries: fresh ? value.entries : [...prev.entries, ...value.entries],
              }))
              fresh = false
              if (!value.hasMore) break
            }
            cursorRef.current = cursor
          } catch (error) {
            if (alive) setState((prev) => ({ ...prev, loaded: true, error: String(error?.message ?? error) }))
          } finally {
            busy = false
          }
        }
        cursorRef.current = 0
        read(0, true)
        if (!live) return () => { alive = false }
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          read(cursorRef.current, false)
        }, 1500)
        return () => { alive = false; clearInterval(timer) }
      }, [runId, live, open])

      const entries = state.entries
      // A stage's entries stay together, in stream order; a retried stage is a
      // second group rather than a merged one, so the order of events survives.
      const rows = []
      let lastStage = null
      for (const entry of showAll ? entries : entries.slice(-STREAM_VISIBLE)) {
        if (entry.stageId !== lastStage) {
          rows.push(h('li', {
            key: `stage-${entry.seq}`, className: 'wb-stream-group', 'data-stage': entry.stageId ?? undefined,
          }, entry.stageId === null ? '—' : stageLabel(entry.stageId, t)))
          lastStage = entry.stageId
        }
        const payload = entry.payload ?? {}
        let text = null
        let tone = null
        if (entry.kind === 'system') {
          text = streamEventText(payload)
          tone = 'system'
        } else if (entry.kind === 'brief') {
          text = fmt(t('streamBrief'), { chars: payload.chars ?? 0, hash: payload.hash ?? '—' })
        } else if (entry.kind === 'assistant') {
          text = payload.text ?? ''
        } else if (entry.kind === 'tool') {
          const phase = payload.phase === 'call' ? t('streamToolCall')
            : payload.phase === 'error' ? t('streamToolError') : t('streamToolResult')
          const detail = payload.phase === 'call' ? payload.summary : payload.output
          text = `${payload.name ?? 'tool'} · ${phase}${detail ? ` · ${detail}` : ''}`
          tone = payload.phase === 'error' ? 'error' : 'tool'
        } else if (entry.kind === 'script') {
          text = `${fmt(t('streamScript'), { stream: payload.stream ?? 'stdout' })} · ${payload.text ?? ''}`
          tone = 'tool'
        } else if (entry.kind === 'progress') {
          text = payload.percent === null || payload.percent === undefined
            ? (payload.message ?? '')
            : `${payload.message ?? ''} · ${payload.percent}%`
        } else if (entry.kind === 'error') {
          text = payload.message ?? ''
          tone = 'error'
        } else if (entry.kind === 'human') {
          const mode = payload.mode === 'steer' ? t('streamHumanSteer')
            : payload.mode === 'interrupt' ? t('streamHumanInterrupt') : t('streamHumanQueue')
          text = `${t('streamHuman')} · ${mode} · ${payload.body ?? ''}`
          tone = 'human'
        } else if (entry.kind === 'diff') {
          text = fmt(t('streamDiff'), {
            files: payload.files ?? 0, additions: payload.additions ?? 0, deletions: payload.deletions ?? 0,
          })
        } else {
          text = JSON.stringify(payload)
        }
        rows.push(h('li', {
          key: entry.seq,
          className: `wb-stream-row wb-stream-${entry.kind}`,
          'data-kind': entry.kind,
          'data-tone': tone ?? undefined,
          'data-testid': `stream-entry-${entry.seq}`,
          title: shortTime(entry.at),
        }, [
          h('span', { key: 'dot', className: 'wb-dot' }),
          h('span', { key: 'text', className: 'wb-stream-text' }, text),
          h('span', { key: 'time', className: 'wb-muted' }, clockTime(entry.at)),
        ]))
      }

      return h('div', { className: 'wb-stream', 'data-testid': `run-activity-${runId}` }, [
        h('div', { key: 'head', className: 'wb-stream-head' }, [
          h('button', {
            key: 'toggle',
            type: 'button',
            className: 'wb-btn wb-btn-small',
            'data-testid': `run-activity-toggle-${runId}`,
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen(!open),
          }, open ? t('runActivityHide') : t('runActivityShow')),
          live ? h('span', {
            key: 'live', className: 'wb-stream-live', 'data-testid': `run-activity-live-${runId}`,
          }, t('runActivityLive')) : null,
          open && state.loaded ? h('span', { key: 'n', className: 'wb-count' }, String(entries.length)) : null,
        ]),
        !open ? null : state.error === null ? null : h('p', {
          key: 'error', className: 'wb-error-text wb-small', 'data-testid': `run-activity-error-${runId}`,
        }, fmt(t('runActivityError'), { message: state.error })),
        !open ? null : !state.loaded
          ? h('p', { key: 'loading', className: 'wb-muted wb-small' }, t('loading'))
          : entries.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted wb-small' }, t('runActivityEmpty'))
            : h('ul', { key: 'list', className: 'wb-timeline wb-stream-list' }, rows),
        !open || entries.length <= STREAM_VISIBLE ? null : h('button', {
          key: 'all',
          type: 'button',
          className: 'wb-btn wb-btn-small wb-activity-toggle',
          'data-testid': `run-activity-all-${runId}`,
          onClick: () => setShowAll(!showAll),
        }, showAll ? t('activityCollapse') : fmt(t('activityShowAll'), { count: entries.length })),
        // The instruction form belongs under the stream it will appear in.
        open ? footer : null,
      ])
    }

    /** Live phase for the Work Room: current stage plus every stage's owner. */
    function RunPhase({ runId, revision, live, t }) {
      const run = useRunDetail(runId, revision, live)
      if (run === null) return h('p', { className: 'wb-muted wb-small' }, t('loading'))
      const stages = run.stages ?? []
      const current = stages.find((stage) => stage.status === 'running')
        ?? stages.find((stage) => stage.status === 'pending')
        ?? stages[stages.length - 1]
      const index = current === undefined ? 0 : stages.indexOf(current) + 1
      const profileByStage = new Map()
      for (const assignment of run.assignments ?? []) {
        if (!profileByStage.has(assignment.stageId)) profileByStage.set(assignment.stageId, assignment.agentProfile)
      }
      return h('div', { className: 'wb-phase', 'data-testid': 'room-phase' }, [
        h('div', { key: 'now', className: 'wb-phase-now' }, [
          h('span', { key: 'label', className: 'wb-muted wb-small' }, t('currentPhase')),
          h('strong', { key: 'stage', 'data-testid': 'room-phase-current' },
            current === undefined ? t('none') : stageLabel(current.stageId, t)),
          stages.length === 0 ? null : h('span', { key: 'count', className: 'wb-muted wb-small' },
            `${index}/${stages.length}`),
        ]),
        stages.length === 0 ? null : h('ol', { key: 'stages', className: 'wb-phase-list' }, stages.map((stage) => h('li', {
          key: stage.id, className: `wb-phase-step wb-phase-${stage.status}`,
          'data-stage': stage.stageId,
        }, [
          h('span', { key: 'name', className: 'wb-phase-name' }, stageLabel(stage.stageId, t)),
          h('span', { key: 'profile', className: 'wb-muted wb-small' },
            roleLabel(profileByStage.get(stage.stageId), t)),
          h('span', { key: 'state', className: 'wb-muted wb-small' },
            dictLabel(`stageStatus_${stage.status}`, stage.status, t)),
        ]))),
      ])
    }

    // Product board columns. The status machine still has ten states; a column
    // groups the ones that answer the same user question so the board reads as
    // five decisions instead of ten bookkeeping buckets.
    // One autonomy scale, one set of words: the composer, the edit dialog and
    // both policy selects name the same three levels the same way.
