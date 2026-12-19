    // ── global activity explorer ───────────────────────────────────────────
    // Every run's activity stream in one timeline. The run room shows one
    // stream; this page answers the cross-task question ("what happened
    // across the whole workspace?"). Advanced Inspector opens the raw entry
    // beside the readable line, so an operator can see identifiers and payload
    // without leaving the page.

    const ACTIVITY_KINDS_UI = [
      'system', 'brief', 'assistant', 'tool', 'script', 'progress', 'error', 'human', 'diff',
    ]

    function activityEntryText(entry, t) {
      const payload = entry.payload ?? {}
      if (entry.kind === 'system') return typeof streamEventText === 'function'
        ? streamEventText(payload)
        : String(payload.event ?? 'system')
      if (entry.kind === 'brief') {
        return fmt(t('streamBrief'), { chars: payload.chars ?? 0, hash: payload.hash ?? '—' })
      }
      if (entry.kind === 'assistant') return String(payload.text ?? '')
      if (entry.kind === 'tool') {
        const phase = payload.phase === 'call' ? t('streamToolCall')
          : payload.phase === 'error' ? t('streamToolError') : t('streamToolResult')
        const detail = payload.phase === 'call' ? payload.summary : payload.output
        return `${payload.name ?? 'tool'} · ${phase}${detail ? ` · ${detail}` : ''}`
      }
      if (entry.kind === 'script') {
        return `${fmt(t('streamScript'), { stream: payload.stream ?? 'stdout' })} · ${payload.text ?? ''}`
      }
      if (entry.kind === 'progress') {
        return payload.percent === null || payload.percent === undefined
          ? String(payload.message ?? '')
          : `${payload.message ?? ''} · ${payload.percent}%`
      }
      if (entry.kind === 'error') return String(payload.message ?? '')
      if (entry.kind === 'human') {
        const mode = payload.mode === 'steer' ? t('streamHumanSteer')
          : payload.mode === 'interrupt' ? t('streamHumanInterrupt') : t('streamHumanQueue')
        return `${t('streamHuman')} · ${mode} · ${payload.body ?? ''}`
      }
      if (entry.kind === 'diff') {
        return fmt(t('streamDiff'), {
          files: payload.files ?? 0, additions: payload.additions ?? 0, deletions: payload.deletions ?? 0,
        })
      }
      return JSON.stringify(payload)
    }

    function ActivityPage({ t, openTask }) {
      const [kind, setKind] = React.useState('')
      const [draft, setDraft] = React.useState('')
      const [query, setQuery] = React.useState('')
      const [state, setState] = React.useState({ entries: [], cursor: 0, hasMore: false, loaded: false, error: null })
      const [loadingMore, setLoadingMore] = React.useState(false)
      const [openSeq, setOpenSeq] = React.useState(null)
      const ticketRef = React.useRef(0)

      const load = React.useCallback(async (after = 0, append = false) => {
        const ticket = ticketRef.current + 1
        ticketRef.current = ticket
        if (append) setLoadingMore(true)
        else setState((prev) => ({ ...prev, loaded: false, error: null }))
        try {
          const value = await queries.activityGlobal({
            kind: kind === '' ? undefined : kind,
            q: query === '' ? undefined : query,
            after,
            limit: 100,
          })
          if (ticketRef.current !== ticket) return
          setState((prev) => append
            ? {
                entries: [...prev.entries, ...(value?.entries ?? [])],
                cursor: value?.cursor ?? prev.cursor,
                hasMore: value?.hasMore === true,
                loaded: true,
                error: null,
              }
            : {
                entries: value?.entries ?? [],
                cursor: value?.cursor ?? 0,
                hasMore: value?.hasMore === true,
                loaded: true,
                error: null,
              })
        } catch (cause) {
          if (ticketRef.current === ticket) {
            setState((prev) => ({ ...prev, loaded: true, error: cause }))
          }
        } finally {
          if (append) setLoadingMore(false)
        }
      }, [kind, query])

      React.useEffect(() => { load(0, false) }, [load])

      const submitSearch = (event) => {
        event.preventDefault()
        const next = draft.trim()
        if (next === query) load(0, false)
        else setQuery(next)
      }

      const rows = state.entries.map((entry) => {
        const inspectorOpen = openSeq === entry.seq
        const title = entry.workItemTitle || entry.workItemId || ''
        return h('li', {
          key: entry.seq,
          className: 'wb-activity-global-row',
          'data-kind': entry.kind,
          'data-testid': `activity-row-${entry.seq}`,
          title: shortTime(entry.at, t),
        }, [
          h('div', { key: 'main', className: 'wb-activity-global-main' }, [
            h('span', { key: 'dot', className: 'wb-dot' }),
            h('span', { key: 'kind', className: 'wb-pill wb-activity-kind' },
              t(`activityKind_${entry.kind}`)),
            h('span', { key: 'body', className: 'wb-activity-global-body' }, [
              entry.workItemId === null || entry.workItemId === undefined
                ? null
                : h('button', {
                    key: 'task', type: 'button', className: 'wb-link wb-activity-task',
                    'data-testid': `activity-task-${entry.seq}`,
                    title: t('activityOpenTask'),
                    onClick: () => openTask(entry.workItemId),
                  }, title),
              h('span', { key: 'text', className: 'wb-activity-global-text' },
                activityEntryText(entry, t)),
            ]),
            h('span', { key: 'time', className: 'wb-muted wb-small' }, clockTime(entry.at)),
            h('button', {
              key: 'inspect',
              type: 'button',
              className: 'wb-btn wb-btn-small',
              'aria-expanded': inspectorOpen ? 'true' : 'false',
              'data-testid': `activity-inspect-${entry.seq}`,
              onClick: () => setOpenSeq(inspectorOpen ? null : entry.seq),
            }, inspectorOpen ? t('activityInspectorHide') : t('activityInspector')),
          ]),
          inspectorOpen ? h('div', {
            key: 'inspector', className: 'wb-activity-inspector',
            'data-testid': `activity-inspector-${entry.seq}`,
          }, [
            h('dl', { key: 'meta', className: 'wb-activity-meta' }, [
              h('dt', { key: 'seq-t' }, t('activitySeq')), h('dd', { key: 'seq-v' }, String(entry.seq)),
              h('dt', { key: 'run-t' }, t('activityRun')), h('dd', { key: 'run-v' }, entry.runId ?? '—'),
              h('dt', { key: 'asg-t' }, t('activityAssignment')),
              h('dd', { key: 'asg-v' }, entry.assignmentId ?? '—'),
              h('dt', { key: 'stage-t' }, t('activityStage')),
              h('dd', { key: 'stage-v' }, entry.stageId === null ? '—' : stageLabel(entry.stageId, t)),
              h('dt', { key: 'status-t' }, 'status'), h('dd', { key: 'status-v' }, entry.runStatus ?? '—'),
              h('dt', { key: 'at-t' }, t('updated')), h('dd', { key: 'at-v' }, String(entry.at ?? '—')),
            ]),
            h('p', { key: 'payload-title', className: 'wb-muted wb-small' }, t('activityPayload')),
            h('pre', { key: 'payload', className: 'wb-pre wb-activity-json' },
              JSON.stringify(entry.payload ?? {}, null, 2)),
          ]) : null,
        ])
      })

      return h('div', {
        className: 'wb-page wb-activity-page', 'data-testid': 'activity-page',
      }, [
        h('h1', { key: 'title', className: 'wb-page-title' }, t('activityExplorerTitle')),
        h('p', { key: 'lead', className: 'wb-muted' }, t('activityExplorerLead')),
        h('form', { key: 'filters', className: 'wb-activity-filters', onSubmit: submitSearch }, [
          h('label', { key: 'kind', className: 'wb-activity-filter' }, [
            h('span', { key: 'label', className: 'wb-muted wb-small' }, t('activityKindFilter')),
            h('select', {
              key: 'select', className: 'wb-input wb-select', 'data-testid': 'activity-kind',
              value: kind, onChange: (event) => setKind(event.target.value),
            }, [
              h('option', { key: 'all', value: '' }, t('activityAllKinds')),
              ...ACTIVITY_KINDS_UI.map((name) => h('option', { key: name, value: name },
                t(`activityKind_${name}`))),
            ]),
          ]),
          h('label', { key: 'search', className: 'wb-activity-filter wb-activity-search' }, [
            h('span', { key: 'label', className: 'wb-muted wb-small' }, t('activitySearch')),
            h('input', {
              key: 'input', type: 'search', className: 'wb-input', 'data-testid': 'activity-search',
              placeholder: t('activitySearchPlaceholder'), value: draft,
              onChange: (event) => setDraft(event.target.value),
            }),
          ]),
          h('button', {
            key: 'submit', type: 'submit', className: 'wb-btn wb-btn-small wb-btn-primary',
            'data-testid': 'activity-filter',
          }, t('activitySearch')),
          h('button', {
            key: 'refresh', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'activity-refresh',
            onClick: (event) => { event.preventDefault(); load(0, false) },
          }, t('refresh')),
        ]),
        state.error !== null
          ? h('div', { key: 'error', className: 'wb-error-panel', 'data-testid': 'activity-error' }, [
              h('h2', { key: 'title' }, t('activityError')),
              h('p', { key: 'detail', className: 'wb-muted wb-small' },
                String(state.error?.message ?? state.error)),
              h('button', {
                key: 'retry', type: 'button', className: 'wb-btn', onClick: () => load(0, false),
              }, t('retry')),
            ])
          : !state.loaded
            ? h('p', { key: 'loading', className: 'wb-muted', role: 'status' }, t('loading'))
            : state.entries.length === 0
              ? h('p', { key: 'empty', className: 'wb-muted', 'data-testid': 'activity-empty' },
                t('activityEmpty'))
              : h('ul', {
                  key: 'list', className: 'wb-timeline wb-activity-feed wb-activity-global',
                  'data-testid': 'activity-list',
                }, rows),
        state.loaded && state.hasMore
          ? h('button', {
              key: 'more', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'activity-more', disabled: loadingMore,
              onClick: () => load(state.cursor, true),
            }, loadingMore ? t('loading') : t('activityLoadMore'))
          : null,
      ])
    }
