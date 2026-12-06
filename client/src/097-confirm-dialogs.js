    /**
     * Shared rejection prompt for 待审查 and the task detail approval block.
     * The note is optional: an empty textarea still rejects, it just leaves no
     * explanation in the history.
     */
    function RejectDialog({ approval, t, busy, onCancel, onConfirm, openerSelector, fallbackSelector }) {
      const [note, setNote] = React.useState('')
      const confirmedRef = React.useRef(false)
      const { modalRef, onKeyDown } = useDialog({
        onClose: onCancel, openerSelector, fallbackSelector, confirmedRef,
      })
      const titleId = `wb-reject-title-${approval.id}`

      return h('div', {
        className: 'wb-modal-backdrop',
        onKeyDown,
        onClick: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'reject-dialog',
          tabIndex: -1,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('rejectReasonTitle')),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'wb-modal-close',
              'aria-label': t('close'),
              onClick: onCancel,
            }, '×'),
          ]),
          h('label', { key: 'note', className: 'wb-field' }, h('span', null, t('decideNote')),
            h('textarea', {
              className: 'wb-input wb-textarea',
              rows: 3,
              value: note,
              autoFocus: true,
              'data-testid': 'reject-note',
              'aria-label': t('decideNote'),
              onChange: (event) => setNote(event.target.value),
            })),
          h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('rejectReasonHint')),
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'wb-btn',
              'data-testid': 'reject-cancel',
              onClick: onCancel,
            }, t('cancel')),
            h('button', {
              key: 'confirm',
              type: 'button',
              className: 'wb-btn wb-btn-primary',
              'data-testid': 'reject-confirm',
              disabled: busy,
              onClick: () => { confirmedRef.current = true; onConfirm(note) },
            }, t('rejectConfirm')),
          ]),
        ]))
    }

    /**
     * One yes/no gate for the few actions that cannot be taken back. It is
     * deliberately generic: the board, an approval, a run and a trigger all
     * ask the same question in the same shape, with the safe answer focused.
     */
    function ConfirmDialog({
      t, title, body, confirmLabel, busy, tone, onCancel, onConfirm,
      testid = 'confirm-dialog', openerSelector, fallbackSelector, detail,
    }) {
      const confirmedRef = React.useRef(false)
      const { backdropRef, onKeyDown } = useDialog({
        onClose: onCancel, openerSelector, fallbackSelector, confirmedRef,
      })
      const titleId = `${testid}-title`

      return h('div', {
        ref: backdropRef,
        className: 'wb-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) onCancel() },
      },
        h('div', {
          className: 'wb-modal',
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': testid,
          tabIndex: -1,
          onKeyDown,
        }, [
          h('h2', { key: 'title', id: titleId }, title),
          body === undefined || body === null || body === ''
            ? null
            : h('p', { key: 'body', className: 'wb-muted' }, body),
          detail === undefined || detail === null || detail === ''
            ? null
            : h('p', {
              key: 'detail', className: 'wb-muted wb-small', title: detail,
            }, detail),
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', {
              key: 'keep', type: 'button', className: 'wb-btn', autoFocus: true,
              'data-testid': `${testid}-keep`, onClick: onCancel,
            }, t('cancel')),
            h('button', {
              key: 'ok', type: 'button',
              className: `wb-btn ${tone === 'danger' ? 'wb-btn-danger-solid' : 'wb-btn-primary'}`,
              'data-testid': `${testid}-ok`, disabled: busy,
              onClick: () => { confirmedRef.current = true; onConfirm() },
            }, confirmLabel),
          ]),
        ]))
    }

    // The two recovery lists live under a count, so the count has to be able to
    // point at them; the ids are stable because the rows are toggled by buttons.
