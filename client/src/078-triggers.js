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

    function TriggersSection({ t }) {
      const [triggers, setTriggers] = React.useState(null)
      const [wakeups, setWakeups] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const [messageDetail, setMessageDetail] = React.useState('')
      // An error printed in the same grey as "saved" reads as a confirmation.
      const [messageIsError, setMessageIsError] = React.useState(false)
      const [loadError, setLoadError] = React.useState(null)
      const [deleteTarget, setDeleteTarget] = React.useState(null)
      const [form, setForm] = React.useState({
        name: '', kind: 'manual', intervalMinutes: '30', title: '', objective: '', secret: '',
      })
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
      const create = () => {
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
          setForm({ name: '', kind: 'manual', intervalMinutes: '30', title: '', objective: '', secret: '' })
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
            }, h('div', { className: 'wb-inline' }, [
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
                key: 'delete', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                'data-testid': `trigger-delete-${trigger.id}`,
                onClick: () => setDeleteTarget(trigger),
              }, t('triggerDelete')),
            ])))),
        h('div', { key: 'form', className: 'wb-trigger-form' }, [
          h('label', { key: 'name' }, [t('triggerName'),
            h('input', {
              value: form.name, 'data-testid': 'trigger-name',
              onChange: (event) => setForm({ ...form, name: event.target.value }),
            })]),
          h('label', { key: 'kind' }, [t('triggerKind'),
            h('select', {
              value: form.kind, 'data-testid': 'trigger-kind',
              onChange: (event) => setForm({ ...form, kind: event.target.value }),
            }, [
              h('option', { key: 'manual', value: 'manual' }, t('triggerManual')),
              h('option', { key: 'webhook', value: 'webhook' }, t('triggerWebhook')),
              h('option', { key: 'interval', value: 'interval' }, t('triggerInterval')),
            ])]),
          form.kind !== 'interval' ? null : h('label', { key: 'interval' }, [t('triggerIntervalMinutes'),
            h('input', {
              type: 'number', min: 1, value: form.intervalMinutes, 'data-testid': 'trigger-interval',
              onChange: (event) => setForm({ ...form, intervalMinutes: event.target.value }),
            })]),
          h('label', { key: 'title' }, [t('triggerTemplateTitle'),
            h('input', {
              value: form.title, 'data-testid': 'trigger-title',
              onChange: (event) => setForm({ ...form, title: event.target.value }),
            })]),
          h('label', { key: 'objective' }, [t('triggerTemplateObjective'),
            h('textarea', {
              rows: 2, value: form.objective, 'data-testid': 'trigger-objective',
              onChange: (event) => setForm({ ...form, objective: event.target.value }),
            })]),
          h('label', { key: 'secret' }, [t('triggerSecret'),
            h('input', {
              type: 'password', value: form.secret, 'data-testid': 'trigger-secret',
              autoComplete: 'new-password', spellCheck: false,
              onChange: (event) => setForm({ ...form, secret: event.target.value }),
            })]),
          h('p', { key: 'secret-hint', className: 'wb-muted wb-small' }, t('triggerSecretHint')),
          h('button', {
            key: 'create', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
            'data-testid': 'trigger-create', disabled: busy,
            onClick: create,
          }, t('triggerCreate')),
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
            rule.state?.pausedReason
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
