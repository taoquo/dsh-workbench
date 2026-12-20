    /**
     * Triggers are the external half of wakeups: the same "create work later"
     * idea, driven by a webhook or a clock instead of a domain event.
     */
    /** Trigger outcomes are reason codes; none of them belong on screen. */
    function triggerRunText(run, t = localeRef) {
      const value = String(run?.reasonCode ?? run?.status ?? '')
      if (value === 'trigger.fired' || value === 'fired') return t('triggerRunFired')
      if (value === 'trigger.duplicate_event' || value === 'deduped') return t('triggerRunDeduped')
      if (value === 'failed' || value.startsWith('trigger.fire_failed')) return t('triggerRunFailed')
      return t('triggerRunFailed')
    }

    function triggerPauseText(reason, t = localeRef) {
      if (reason === 'trigger.repeated_failures') return t('triggerPausedRepeated')
      if (reason === 'operator.paused') return t('wakeupPausedOperator')
      return t('triggerPausedGeneric')
    }

    const EMPTY_TRIGGER_FORM = {
      name: '', kind: 'manual', intervalMinutes: '30', title: '', objective: '', secret: '',
    }
    /** How many firings one open history lists before it counts the rest. */
    const TRIGGER_HISTORY_SHOWN = 20

    function TriggersSection({ t, openTask }) {
      const [triggers, setTriggers] = React.useState(null)
      const [wakeups, setWakeups] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const [messageDetail, setMessageDetail] = React.useState('')
      // An error printed in the same grey as "saved" reads as a confirmation.
      const [messageIsError, setMessageIsError] = React.useState(false)
      const [loadError, setLoadError] = React.useState(null)
      const [deleteTarget, setDeleteTarget] = React.useState(null)
      // Editing reuses the create form: the row being edited is the form's
      // subject, and a trigger's kind never changes once it exists.
      const [editing, setEditing] = React.useState(null)
      // The firing history is read when it is opened, not with the list: a
      // trigger that fires every minute would otherwise carry its rows into
      // every list read.
      const [historyFor, setHistoryFor] = React.useState(null)
      const [history, setHistory] = React.useState(null)
      const [historyError, setHistoryError] = React.useState(null)
      const historyRef = React.useRef(null)
      const nameRef = React.useRef(null)
      const [form, setForm] = React.useState(EMPTY_TRIGGER_FORM)
      const load = React.useCallback(() => {
        setLoadError(null)
        queries.triggers()
          .then((list) => setTriggers(list ?? []))
          .catch((cause) => { setTriggers(null); setLoadError(cause) })
        queries.wakeups()
          .then((value) => setWakeups(value ?? null))
          .catch((cause) => { setWakeups(null); setLoadError(cause) })
      }, [])
      React.useEffect(() => { load() }, [load])
      const run = (promise, done) => {
        setBusy(true)
        setMessage('')
        setMessageDetail('')
        setMessageIsError(false)
        promise
          .then((value) => {
            const text = typeof done === 'function' ? done(value) : done
            if (text) setMessage(text)
            load()
          })
          .catch((error) => {
            // The engine speaks in English codes; the headline is ours and the
            // raw cause stays in the tooltip for whoever needs it.
            setMessage(errorTitle(error, t))
            setMessageDetail(String(error?.message ?? error))
            setMessageIsError(true)
          })
          .finally(() => setBusy(false))
      }
      const stopEdit = () => {
        setEditing(null)
        setForm(EMPTY_TRIGGER_FORM)
      }
      const startEdit = (trigger) => {
        setEditing(trigger)
        setForm({
          name: trigger.name,
          kind: trigger.kind,
          intervalMinutes: trigger.intervalMinutes === null ? '30' : String(trigger.intervalMinutes),
          title: trigger.template?.title ?? '',
          objective: trigger.template?.objective ?? '',
          // A secret is never read back, so the box starts empty and an empty
          // box keeps the one the trigger already has.
          secret: '',
        })
        setMessage('')
        setMessageDetail('')
        setMessageIsError(false)
        nameRef.current?.focus?.()
      }
      const toggleHistory = (trigger) => {
        if (historyFor === trigger.id) {
          historyRef.current = null
          setHistoryFor(null)
          return
        }
        historyRef.current = trigger.id
        setHistoryFor(trigger.id)
        setHistory(null)
        setHistoryError(null)
        queries.triggerRuns(trigger.id)
          .then((rows) => { if (historyRef.current === trigger.id) setHistory(rows ?? []) })
          .catch((cause) => { if (historyRef.current === trigger.id) setHistoryError(cause) })
      }
      const historyPanel = (trigger) => {
        if (historyFor !== trigger.id) return null
        const rows = history ?? []
        return h('div', {
          key: 'history', className: 'wb-trigger-history', 'data-testid': `trigger-history-${trigger.id}`,
        }, [
          h('h4', { key: 'h', className: 'wb-small' }, t('triggerHistoryTitle')),
          historyError !== null
            ? h('p', {
              key: 'error', className: 'wb-small wb-error-text', role: 'alert',
              title: String(historyError?.message ?? historyError),
            }, t('triggerHistoryFailed'))
            : history === null
              ? h('p', { key: 'loading', className: 'wb-muted wb-small' }, t('loading'))
              : rows.length === 0
                ? h('p', { key: 'empty', className: 'wb-muted wb-small' }, t('triggerHistoryEmpty'))
                : h('ul', { key: 'rows', className: 'wb-list wb-small' }, rows.slice(0, TRIGGER_HISTORY_SHOWN).map((entry) => h('li', {
                  key: entry.id, 'data-testid': `trigger-run-${entry.id}`,
                }, [
                  h('span', { key: 'time' }, shortTime(entry.createdAt)),
                  h('span', {
                    key: 'status', className: entry.status === 'failed' ? 'wb-error-text' : 'wb-muted',
                  }, ` · ${triggerRunText(entry, t)}`),
                  entry.summary === null || entry.summary === undefined ? null : h('span', {
                    key: 'summary', className: 'wb-muted wb-trigger-run-summary', title: entry.summary,
                  }, ` · ${entry.summary}`),
                  entry.workItemId === null || typeof openTask !== 'function' ? null : h('button', {
                    key: 'open', type: 'button', className: 'wb-link wb-small',
                    'data-testid': `trigger-run-open-${entry.id}`, onClick: () => openTask(entry.workItemId),
                  }, t('openWork')),
                ]))),
          history !== null && rows.length > TRIGGER_HISTORY_SHOWN ? h('p', {
            key: 'more', className: 'wb-muted wb-small',
          }, fmt(t('triggerHistoryMore'), { count: rows.length })) : null,
        ])
      }

      const submit = () => {
        // The server says only "the submitted content is invalid"; name the
        // field that is missing before sending the request.
        const name = form.name.trim()
        const title = form.title.trim()
        const objective = form.objective.trim()
        const minutes = Number(form.intervalMinutes)
        const problem = name === ''
          ? t('triggerNameRequired')
          : title === '' || objective === ''
            ? t('triggerTemplateRequired')
            : form.kind === 'interval'
              && (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60)
              ? t('triggerIntervalInvalid')
              : null
        if (problem !== null) {
          setMessage(problem)
          setMessageDetail('')
          setMessageIsError(true)
          return
        }
        if (editing !== null) {
          // Only what the form shows is rewritten; the rest of the template
          // (type, project, rubric) is the trigger's own and stays as it is.
          run(commands.updateTrigger({
            id: editing.id,
            name: form.name,
            ...(editing.kind === 'interval' ? { intervalMinutes: Number(form.intervalMinutes) } : {}),
            // An empty box keeps the secret the trigger already has.
            ...(form.secret === '' ? {} : { secret: form.secret }),
            template: { ...(editing.template ?? {}), title: form.title, objective: form.objective },
          }), () => {
            stopEdit()
            return t('triggerSaved')
          })
          return
        }
        run(commands.createTrigger({
          name: form.name,
          kind: form.kind,
          ...(form.kind === 'interval' ? { intervalMinutes: Number(form.intervalMinutes) } : {}),
          // An empty box means "no secret", which is what a trigger that is
          // only ever fired from this panel wants. The value is write-only: the
          // API never returns it, so nothing here can display it back.
          ...(form.secret === '' ? {} : { secret: form.secret }),
          template: { title: form.title, objective: form.objective, type: 'automation', status: 'ready' },
        }), () => {
          stopEdit()
          return t('saved')
        })
      }
      return h('section', { className: 'wb-section', 'data-testid': 'triggers-section' }, [
        h('div', { key: 'head', className: 'wb-section-title' }, [
          // Stable focus target after a row is deleted: the create button is
          // disabled while the request is in flight, and a disabled control
          // cannot take focus.
          h('h2', { key: 'h', tabIndex: -1, 'data-testid': 'triggers-title' }, t('triggersTitle')),
        ]),
        h('p', { key: 'intro', className: 'wb-muted wb-small' }, t('triggersIntro')),
        loadError === null ? null : h('div', {
          key: 'load-error', className: 'wb-banner', 'data-testid': 'trigger-load-error',
        }, [
          h('span', { key: 'text', className: 'wb-banner-body' }, t('triggerLoadFailed')),
          h('button', {
            key: 'retry', type: 'button', className: 'wb-btn wb-btn-small', onClick: load,
          }, t('retry')),
        ]),
        // A failed read is not an empty list: rendering one invites the reader
        // to create a duplicate rule for the one that already exists.
        triggers === null
          ? (loadError === null ? h('p', { key: 'loading', className: 'wb-muted' }, t('loading')) : null)
          : triggers.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted' }, t('triggersEmpty'))
            : h('ul', { key: 'list', className: 'wb-list' }, triggers.map((trigger) => h('li', {
              key: trigger.id, 'data-testid': `trigger-${trigger.id}`,
            }, [
              h('div', { key: 'row', className: 'wb-inline' }, [
              h('strong', { key: 'name' }, trigger.name),
              h('span', { key: 'kind', className: 'wb-muted wb-small' },
                dictLabel(`trigger${trigger.kind === 'interval' ? 'Interval' : trigger.kind === 'webhook' ? 'Webhook' : 'Manual'}`, trigger.kind, t)),
              trigger.intervalMinutes === null ? null : h('span', {
                key: 'interval', className: 'wb-muted wb-small',
              }, fmt(t('triggerEveryMinutes'), { n: trigger.intervalMinutes })),
              h('span', { key: 'fired', className: 'wb-muted wb-small' },
                trigger.lastFiredAt === null
                  ? t('triggerNever')
                  : fmt(t('triggerLastFired'), { time: shortTime(trigger.lastFiredAt) })),
              h('span', { key: 'count', className: 'wb-muted wb-small' },
                fmt(t('triggerCount'), { count: trigger.fireCount })),
              trigger.lastRun === null || trigger.lastRun === undefined
                ? null
                : h('span', {
                  key: 'lastrun', className: 'wb-muted wb-small', 'data-testid': `trigger-last-run-${trigger.id}`,
                }, fmt(t('triggerLastRun'), { status: triggerRunText(trigger.lastRun, t) })),
              trigger.pausedReason === null || trigger.pausedReason === undefined
                ? null
                : h('span', {
                  key: 'paused', className: 'wb-tag wb-tag-danger', 'data-testid': `trigger-paused-${trigger.id}`,
                }, fmt(t('triggerPaused'), { reason: triggerPauseText(trigger.pausedReason, t) })),
              trigger.consecutiveFailures > 0
                ? h('span', { key: 'failures', className: 'wb-muted wb-small' },
                  fmt(t('triggerFailures'), { n: trigger.consecutiveFailures }))
                : null,
              // The API answers `hasSecret`, never the secret itself.
              trigger.hasSecret === true ? h('span', {
                key: 'secret', className: 'wb-tag', 'data-testid': `trigger-has-secret-${trigger.id}`,
              }, t('triggerHasSecret')) : null,
              h('button', {
                key: 'fire', type: 'button', className: 'wb-btn wb-btn-small',
                disabled: busy || trigger.pausedReason !== null && trigger.pausedReason !== undefined,
                'data-testid': `trigger-fire-${trigger.id}`,
                onClick: () => run(commands.fireTrigger({ id: trigger.id }), (value) => (value?.deduped === true
                  ? t('triggerDeduped')
                  : fmt(t('triggerFired'), { title: value?.workItem?.title ?? '' }))),
              }, t('triggerFire')),
              trigger.pausedReason === null || trigger.pausedReason === undefined
                ? h('button', {
                  key: 'pause', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                  'data-testid': `trigger-pause-${trigger.id}`,
                  onClick: () => run(commands.pauseTrigger({ id: trigger.id }), t('saved')),
                }, t('triggerPause'))
                : h('button', {
                  key: 'resume', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                  'data-testid': `trigger-resume-${trigger.id}`,
                  onClick: () => run(commands.resumeTrigger({ id: trigger.id }), t('saved')),
                }, t('triggerResume')),
              h('button', {
                key: 'edit', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                'data-testid': `trigger-edit-${trigger.id}`,
                onClick: () => startEdit(trigger),
              }, t('triggerEdit')),
              h('button', {
                key: 'history', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                'data-testid': `trigger-history-toggle-${trigger.id}`,
                'aria-expanded': historyFor === trigger.id ? 'true' : 'false',
                onClick: () => toggleHistory(trigger),
              }, t('triggerHistory')),
              h('button', {
                key: 'delete', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                'data-testid': `trigger-delete-${trigger.id}`,
                onClick: () => setDeleteTarget(trigger),
              }, t('triggerDelete')),
              ]),
              historyPanel(trigger),
            ]))),
        h('div', { key: 'form', className: 'wb-trigger-form' }, [
          editing === null ? null : h('p', {
            key: 'editing', className: 'wb-small', 'data-testid': 'trigger-editing',
          }, fmt(t('triggerEditing'), { name: editing.name })),
          // The fields take the panel's own field classes, as every other form
          // does: a bare control has no focus treatment, and on a touch screen
          // no 40px floor and a font small enough to make a phone zoom in.
          h('label', { key: 'name' }, [t('triggerName'),
            h('input', {
              ref: nameRef, className: 'wb-input', value: form.name, 'data-testid': 'trigger-name',
              onChange: (event) => setForm({ ...form, name: event.target.value }),
            })]),
          h('label', { key: 'kind' }, [t('triggerKind'),
            h('select', {
              className: 'wb-input', value: form.kind, 'data-testid': 'trigger-kind', disabled: editing !== null,
              onChange: (event) => setForm({ ...form, kind: event.target.value }),
            }, [
              h('option', { key: 'manual', value: 'manual' }, t('triggerManual')),
              h('option', { key: 'webhook', value: 'webhook' }, t('triggerWebhook')),
              h('option', { key: 'interval', value: 'interval' }, t('triggerInterval')),
            ]),
            editing === null ? null : h('span', {
              key: 'fixed', className: 'wb-muted wb-small',
            }, t('triggerKindFixed'))]),
          form.kind !== 'interval' ? null : h('label', { key: 'interval' }, [t('triggerIntervalMinutes'),
            h('input', {
              type: 'number', min: 1, className: 'wb-input', value: form.intervalMinutes, 'data-testid': 'trigger-interval',
              onChange: (event) => setForm({ ...form, intervalMinutes: event.target.value }),
            })]),
          h('label', { key: 'title' }, [t('triggerTemplateTitle'),
            h('input', {
              className: 'wb-input', value: form.title, 'data-testid': 'trigger-title',
              onChange: (event) => setForm({ ...form, title: event.target.value }),
            })]),
          h('label', { key: 'objective' }, [t('triggerTemplateObjective'),
            h('textarea', {
              rows: 2, className: 'wb-input wb-textarea', value: form.objective, 'data-testid': 'trigger-objective',
              onChange: (event) => setForm({ ...form, objective: event.target.value }),
            })]),
          h('label', { key: 'secret' }, [t('triggerSecret'),
            h('input', {
              type: 'password', className: 'wb-input', value: form.secret, 'data-testid': 'trigger-secret',
              autoComplete: 'new-password', spellCheck: false,
              onChange: (event) => setForm({ ...form, secret: event.target.value }),
            })]),
          h('p', { key: 'secret-hint', className: 'wb-muted wb-small' },
            editing === null ? t('triggerSecretHint') : t('triggerSecretEditHint')),
          h('div', { key: 'submit', className: 'wb-inline' }, [
            h('button', {
              key: 'create', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
              'data-testid': editing === null ? 'trigger-create' : 'trigger-save', disabled: busy,
              onClick: submit,
            }, editing === null ? t('triggerCreate') : t('triggerSave')),
            editing === null ? null : h('button', {
              key: 'cancel', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'trigger-cancel', disabled: busy, onClick: stopEdit,
            }, t('cancel')),
          ]),
        ]),
        message === '' ? null : h('p', {
          key: 'message',
          className: `wb-small ${messageIsError ? 'wb-error-text' : 'wb-muted'}`,
          title: messageDetail,
          role: messageIsError ? 'alert' : 'status', 'data-testid': 'trigger-message',
        }, message),
        wakeups === null ? null : h('div', { key: 'wakeups', className: 'wb-wakeups', 'data-testid': 'wakeup-rules' }, [
          h('h3', { key: 'h' }, t('wakeupTitle')),
          h('ul', { key: 'rules', className: 'wb-list' }, (wakeups.rules ?? []).map((rule) => h('li', {
            key: rule.id, className: 'wb-inline',
          }, [
            h('strong', { key: 'label' }, dictLabel(`wakeupRule_${rule.id}`, rule.label, t)),
            h('span', { key: 'when', className: 'wb-muted wb-small' }, dictLabel(`wakeupWhen_${rule.id}`, rule.when, t)),
            rule.state === null || rule.state === undefined || rule.state.fireCount === 0
              ? null
              : h('span', { key: 'fires', className: 'wb-muted wb-small' },
                fmt(t('wakeupFires'), { n: rule.state.fireCount })),
            rule.state?.pausedReason
              ? h('span', {
                key: 'paused', className: 'wb-tag wb-tag-danger', 'data-testid': `wakeup-paused-${rule.id}`,
              }, fmt(t('wakeupPaused'), { reason: triggerPauseText(rule.state.pausedReason, t) }))
              : null,
            // A rule the run engine drives cannot be switched off: a button
            // there would look like a control and do nothing.
            rule.pausable === false
              ? h('span', {
                key: 'engine', className: 'wb-muted wb-small', 'data-testid': `wakeup-engine-${rule.id}`,
              }, t('wakeupEngineDriven'))
              : rule.state?.pausedReason
                ? h('button', {
                  key: 'resume', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                  'data-testid': `wakeup-resume-${rule.id}`,
                  onClick: () => run(commands.resumeWakeup({ ruleId: rule.id }), t('saved')),
                }, t('wakeupResume'))
                : h('button', {
                  key: 'pause', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                  'data-testid': `wakeup-pause-${rule.id}`,
                  onClick: () => run(commands.pauseWakeup({ ruleId: rule.id }), t('saved')),
                }, t('wakeupPause')),
          ]))),
          h('h3', { key: 'recent-h' }, t('wakeupRecent')),
          (wakeups.recent ?? []).length === 0
            ? h('p', { key: 'none', className: 'wb-muted wb-small' }, t('wakeupNone'))
            : h('ul', { key: 'recent', className: 'wb-list' }, (wakeups.recent ?? []).map((event, index) => h('li', {
              key: `${event.type}-${event.workItemId}-${index}`, className: 'wb-muted wb-small',
            }, `${dictLabel(`wakeupRule_${event.rule}`, event.rule ?? event.type, t)} · ${shortTime(event.occurredAt)}`))),
        ]),
        deleteTarget === null ? null : h(ConfirmDialog, {
          key: 'delete-trigger',
          t,
          title: t('triggerDeleteConfirmTitle'),
          body: fmt(t('triggerDeleteConfirmBody'), { name: deleteTarget.name }),
          confirmLabel: t('triggerDelete'),
          tone: 'danger',
          busy,
          onCancel: () => setDeleteTarget(null),
          onConfirm: () => {
            const target = deleteTarget
            setDeleteTarget(null)
            if (editing !== null && editing.id === target.id) stopEdit()
            run(commands.deleteTrigger({ id: target.id }), t('triggerDeleted'))
          },
          testid: 'trigger-delete-confirm',
          openerSelector: `[data-testid="trigger-delete-${deleteTarget.id}"]`,
          fallbackSelector: '[data-testid="triggers-title"]',
        }),
      ])
    }

    // The method library groups by the phase a playbook belongs to. Order is
    // the order the server sent (first appearance wins), so a pack that lists
    // its phases in pipeline order reads that way here too.
