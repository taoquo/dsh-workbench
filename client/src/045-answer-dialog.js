    /**
     * Focus answers a question where it was asked. The reply is appended to the
     * work's context and the work resumes with the same two domain commands the
     * room would call, so an answer is a recorded fact rather than a local edit.
     */
    function AnswerDialog({ item, t, busy, onCancel, onConfirm }) {
      const [answer, setAnswer] = React.useState('')
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onCancel)
      closeRef.current = onCancel
      const titleId = `wb-answer-title-${item.id}`

      React.useEffect(() => {
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const opener = document.querySelector(`[data-testid="focus-answer-${item.id}"]`)
          if (opener !== null && typeof opener.focus === 'function') opener.focus()
        }
      }, [item.id])

      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const active = document.activeElement
        if (event.shiftKey) {
          if (active === first || !root.contains(active)) {
            event.preventDefault()
            last.focus()
          }
        } else if (active === last || !root.contains(active)) {
          event.preventDefault()
          first.focus()
        }
      }

      const reason = item.waitingReason === null || item.waitingReason === undefined
        ? statusLabel(item.status, t)
        : (transitionReasonText(item.waitingReason, t) || item.waitingReason)

      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal wb-modal-narrow',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'answer-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('answerTitle')),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'wb-modal-close',
              'aria-label': t('close'),
              onClick: onCancel,
            }, '×'),
          ]),
          h('div', { key: 'context', className: 'wb-answer-context' }, [
            h('h3', { key: 'work', className: 'wb-answer-work' }, item.title),
            h('p', { key: 'objective', className: 'wb-muted wb-small' }, item.objective),
            h('div', { key: 'why', className: 'wb-answer-block' }, [
              h('span', { key: 'label', className: 'wb-answer-label' }, t('answerWhy')),
              h('p', { key: 'text' }, reason),
            ]),
            h('div', { key: 'impact', className: 'wb-answer-block' }, [
              h('span', { key: 'label', className: 'wb-answer-label' }, t('answerImpact')),
              h('p', { key: 'text', className: 'wb-muted' }, t('answerImpactText')),
            ]),
          ]),
          h('label', { key: 'input', className: 'wb-field' }, h('span', null, t('answerInput')),
            h('textarea', {
              className: 'wb-input wb-textarea',
              rows: 4,
              value: answer,
              autoFocus: true,
              placeholder: t('answerPlaceholder'),
              'data-testid': 'answer-input',
              onChange: (event) => setAnswer(event.target.value),
            })),
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'wb-btn',
              'data-testid': 'answer-cancel',
              onClick: onCancel,
            }, t('cancel')),
            h('button', {
              key: 'send',
              type: 'button',
              className: 'wb-btn wb-btn-primary',
              'data-testid': 'answer-send',
              disabled: busy || answer.trim() === '',
              onClick: () => onConfirm(answer.trim()),
            }, t('answerSend')),
          ]),
        ]))
    }

    /**
     * A host with no connection service leaves the API unable to tell this page
     * from any other process on the machine, so it asks for the token the host
     * printed. There is nothing to cancel to: without the token the panel is
     * empty, so the dialog stays until a token is accepted.
     */
    function TokenDialog({ t, rejected, onConfirm }) {
      const [token, setToken] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const modalRef = React.useRef(null)
      const titleId = 'wb-token-title'

      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const active = document.activeElement
        if (event.shiftKey) {
          if (active === first || !root.contains(active)) {
            event.preventDefault()
            last.focus()
          }
        } else if (active === last || !root.contains(active)) {
          event.preventDefault()
          first.focus()
        }
      }

      const submit = async () => {
        const value = token.trim()
        if (value === '' || busy) return
        setBusy(true)
        try {
          await onConfirm(value)
        } finally {
          setBusy(false)
        }
      }

      return h('div', { className: 'wb-modal-backdrop' },
        h('div', {
          ref: modalRef,
          className: 'wb-modal wb-modal-narrow',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'token-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('tokenTitle')),
          ]),
          h('p', { key: 'body', className: 'wb-muted' }, t('tokenBody')),
          rejected
            ? h('p', { key: 'rejected', className: 'wb-error-text', role: 'alert' }, t('tokenRejected'))
            : null,
          h('label', { key: 'input', className: 'wb-field' }, h('span', null, t('tokenInput')),
            h('input', {
              className: 'wb-input',
              type: 'text',
              value: token,
              autoFocus: true,
              autoComplete: 'off',
              autoCorrect: 'off',
              autoCapitalize: 'none',
              spellCheck: false,
              placeholder: t('tokenPlaceholder'),
              'data-testid': 'token-input',
              onChange: (event) => setToken(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter' || event.isComposing) return
                event.preventDefault()
                submit()
              },
            })),
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', {
              key: 'send',
              type: 'button',
              className: 'wb-btn wb-btn-primary',
              'data-testid': 'token-submit',
              disabled: busy || token.trim() === '',
              onClick: submit,
            }, busy ? t('tokenChecking') : t('tokenSubmit')),
          ]),
        ]))
    }

