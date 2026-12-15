    /**
     * The store could not be opened, so the page has nothing to draw but this
     * panel. The host stays up in recovery mode for exactly four reads and two
     * commands (health, integrity, backups, restore status; restore and cancel
     * restore), so the panel asks what is wrong, lists the backups on disk and
     * lets a person stage one for the next start of the host or cancel a
     * staged restore. A restore is never immediate: the answer says so and the
     * page asks for a restart instead of pretending to recover itself.
     */
    function StoreRecovery({ error, t, onRetry }) {
      const [backups, setBackups] = React.useState(null)
      const [loadError, setLoadError] = React.useState(null)
      const [tick, setTick] = React.useState(0)
      const [target, setTarget] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [result, setResult] = React.useState(null)
      const [restoreError, setRestoreError] = React.useState(null)
      const [pending, setPending] = React.useState(null)
      const [cancelTarget, setCancelTarget] = React.useState(false)
      const [cancelBusy, setCancelBusy] = React.useState(false)
      const [cancelError, setCancelError] = React.useState(null)
      const [canceled, setCanceled] = React.useState(false)

      React.useEffect(() => {
        let alive = true
        setLoadError(null)
        queries.backups()
          .then((list) => { if (alive) setBackups(Array.isArray(list) ? list : []) })
          .catch((cause) => {
            if (!alive) return
            setBackups([])
            setLoadError(cause)
          })
        queries.restoreStatus()
          .then((answer) => { if (alive) setPending(answer?.staged ?? null) })
          .catch(() => {})
        return () => { alive = false }
      }, [tick])

      const runRestore = async (entry) => {
        setBusy(true)
        setRestoreError(null)
        setResult(null)
        setCancelError(null)
        setCanceled(false)
        try {
          const answer = await commands.restore({ name: entry.name })
          setResult({ name: entry.name, answer })
          setPending({
            name: answer?.name ?? entry.name,
            stagedAt: answer?.stagedAt ?? null,
          })
          setTick((value) => value + 1)
        } catch (cause) {
          setRestoreError(cause)
        } finally {
          setBusy(false)
          setTarget(null)
        }
      }

      const runCancelRestore = async () => {
        setCancelBusy(true)
        setCancelError(null)
        setRestoreError(null)
        try {
          await commands.cancelRestore({})
          setPending(null)
          setResult(null)
          setCanceled(true)
          setTick((value) => value + 1)
        } catch (cause) {
          setCancelError(cause)
        } finally {
          setCancelBusy(false)
          setCancelTarget(false)
        }
      }

      const detail = error?.details?.result ?? error?.message ?? ''

      return h('div', {
        className: 'wb-error-panel wb-recovery', 'data-testid': 'store-recovery',
      }, [
        h('h2', { key: 'title' }, t('recoveryTitle')),
        h('p', { key: 'body' }, fmt(t('recoveryBody'), { result: String(detail) })),
        result === null ? null : h('div', { key: 'result', className: 'wb-recovery-result' }, [
          h('p', {
            key: 'text', className: 'wb-result wb-muted', 'data-testid': 'recovery-result', role: 'status',
            title: result.name,
          }, restoreStagedText(result.answer, t)),
          h('p', { key: 'restart', className: 'wb-small', 'data-testid': 'recovery-restart-hint' }, t('recoveryRestartHint')),
        ]),
        restoreError === null ? null : h('p', {
          key: 'restore-error', className: 'wb-result wb-error-text', 'data-testid': 'recovery-error', role: 'alert',
          title: String(restoreError?.message ?? restoreError),
        }, fmt(t('restoreFailed'), { message: causeText(restoreError, t) })),
        pending === null ? null : h('div', {
          key: 'pending', className: 'wb-restore-pending', 'data-testid': 'recovery-restore-pending', role: 'status',
        }, [
          h('p', { key: 'title', className: 'wb-small wb-muted' }, t('restorePendingTitle')),
          h('p', {
            key: 'text', 'data-testid': 'recovery-restore-pending-text', title: pending.name ?? undefined,
          }, fmt(t('restorePendingText'), {
            name: pending.name ?? '—',
            time: pending.stagedAt ? shortTime(pending.stagedAt, t) : '—',
          })),
          h('button', {
            key: 'cancel', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'recovery-restore-cancel',
            disabled: busy || cancelBusy,
            onClick: () => {
              setCancelError(null)
              setCanceled(false)
              setCancelTarget(true)
            },
          }, t('restoreCancelButton')),
        ]),
        canceled ? h('p', {
          key: 'cancel-result', className: 'wb-result wb-muted',
          'data-testid': 'recovery-cancel-result', role: 'status',
        }, t('restoreCanceled')) : null,
        cancelError === null ? null : h('p', {
          key: 'cancel-error', className: 'wb-result wb-error-text',
          'data-testid': 'recovery-cancel-error', role: 'alert',
          title: String(cancelError?.message ?? cancelError),
        }, fmt(t('restoreCancelFailed'), { message: causeText(cancelError, t) })),
        h('div', { key: 'backups', className: 'wb-backups', 'data-testid': 'recovery-backups' }, [
          h('h3', { key: 'title', className: 'wb-small wb-muted' }, t('recoveryBackupsTitle')),
          backups === null
            ? h('p', { key: 'loading', className: 'wb-muted wb-small' }, t('recoveryBackupsLoading'))
            : loadError !== null
              ? h('p', {
                key: 'error', className: 'wb-small wb-error-text', 'data-testid': 'recovery-backups-error',
                title: String(loadError?.message ?? loadError),
              }, fmt(t('recoveryBackupsFailed'), { message: causeText(loadError, t) }))
              : backups.length === 0
                ? h('p', { key: 'empty', className: 'wb-muted wb-small' }, t('recoveryNoBackups'))
                : h('ul', { key: 'list', className: 'wb-list wb-small' }, backups.slice(0, 10).map((entry) => h('li', {
                  key: entry.name, 'data-testid': `recovery-backup-${entry.name}`, 'data-kind': entry.kind,
                }, [
                  h('span', { key: 'time' }, shortTime(entry.createdAt, t)),
                  h('span', { key: 'kind', className: 'wb-muted' }, ` · ${t(`backupKind_${entry.kind}`)}`),
                  h('span', { key: 'size', className: 'wb-muted' }, ` · ${formatBytes(entry.size)}`),
                  h('span', { key: 'files', className: 'wb-muted' }, ` · ${backupFilesText(entry.files, t)}`),
                  h('button', {
                    key: 'restore', type: 'button', className: 'wb-btn wb-btn-small wb-backup-restore',
                    'data-testid': `recovery-restore-${entry.name}`,
                    disabled: busy,
                    onClick: () => { setRestoreError(null); setResult(null); setTarget(entry) },
                  }, t('restoreButton')),
                ]))),
        ]),
        h('div', { key: 'actions', className: 'wb-error-actions' }, [
          h('button', {
            key: 'retry', type: 'button', className: 'wb-btn', 'data-testid': 'recovery-retry',
            onClick: onRetry,
          }, t('retry')),
          h('button', {
            key: 'reload', type: 'button', className: 'wb-btn wb-btn-quiet', 'data-testid': 'recovery-reload',
            onClick: () => { window.location.reload() },
          }, t('reloadPage')),
        ]),
        target === null ? null : h(ConfirmDialog, {
          key: 'restore-confirm-dialog',
          t,
          title: t('restoreConfirmTitle'),
          body: fmt(t('restoreConfirmBody'), {
            name: target.name, time: shortTime(target.createdAt, t),
          }) + (pending === null
            ? ''
            : ` ${fmt(t('restoreReplacePending'), { name: pending.name ?? '—' })}`),
          confirmLabel: t('restoreConfirmAction'),
          busy,
          testid: 'recovery-restore-confirm',
          onCancel: () => { if (!busy) setTarget(null) },
          onConfirm: () => { runRestore(target) },
        }),
        cancelTarget ? h(ConfirmDialog, {
          key: 'restore-cancel-confirm-dialog',
          t,
          title: t('restoreCancelConfirmTitle'),
          body: fmt(t('restoreCancelConfirmBody'), { name: pending?.name ?? '—' }),
          confirmLabel: t('restoreCancelConfirmAction'),
          busy: cancelBusy,
          testid: 'recovery-cancel-restore-confirm',
          onCancel: () => { if (!cancelBusy) setCancelTarget(false) },
          onConfirm: () => { runCancelRestore() },
        }) : null,
      ])
    }
