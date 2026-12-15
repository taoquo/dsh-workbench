    /**
     * The review of a run's changes: the files it touched, the lines, and the
     * comments a person leaves on them. A comment is the instruction the next
     * run is given, so the thread sits on the line it is about, not in a
     * separate list. Everything here is data from the server rendered as text.
     */
    function DiffView({ artifact, document, item, t, busy, act }) {
      const closed = item.status === 'archived' || item.status === 'canceled'
      const [comments, setComments] = React.useState([])
      const [loadError, setLoadError] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [draftText, setDraftText] = React.useState('')
      const [expanded, setExpanded] = React.useState(() => new Set())
      // A change set of thousands of files is drawn a page at a time: every
      // file is a table of its own, and building them all before the first
      // paint is what made a large run's review look like a hung panel.
      const [filesShown, setFilesShown] = React.useState(DIFF_FILES_SHOWN)
      const rootRef = React.useRef(null)
      // The dialog keeps this component when another deliverable is previewed,
      // so a new document starts at its first page again.
      React.useEffect(() => { setFilesShown(DIFF_FILES_SHOWN) }, [document])

      const loadComments = React.useCallback(() => {
        let live = true
        queries.reviewComments(artifact.id)
          .then((list) => {
            if (!live) return
            setComments(Array.isArray(list) ? list : [])
            setLoadError(null)
          })
          .catch((cause) => { if (live) setLoadError(cause) })
        return () => { live = false }
      }, [artifact.id])
      React.useEffect(() => loadComments(), [loadComments])

      const threads = React.useMemo(() => {
        const map = new Map()
        for (const comment of comments) {
          const key = JSON.stringify([comment.path, comment.line, comment.side])
          const list = map.get(key)
          if (list === undefined) map.set(key, [comment])
          else list.push(comment)
        }
        return map
      }, [comments])
      const openCount = comments.filter((comment) => comment.status === 'open').length

      const startDraft = (path, line, side) => {
        setDraft({ path, line, side })
        setDraftText('')
      }
      const submitDraft = async () => {
        if (draft === null || draftText.trim() === '') return
        const added = await act(() => commands.addReviewComment({
          artifactId: artifact.id,
          path: draft.path,
          line: draft.line,
          side: draft.side,
          body: draftText.trim(),
        }), t('diffCommentAdded'))
        if (!added) return
        setDraft(null)
        setDraftText('')
        loadComments()
      }
      const resolveComment = async (id) => {
        if (await act(() => commands.resolveReviewComment({ id }), t('diffCommentResolved'))) {
          loadComments()
        }
      }

      const threadNode = (path, line, side) => {
        const list = threads.get(JSON.stringify([path, line, side])) ?? []
        const drafting = draft !== null && draft.path === path && draft.line === line && draft.side === side
        if (list.length === 0 && !drafting) return null
        return h('div', {
          className: 'wb-diff-thread',
          'data-testid': `diff-thread-${path}-${line}-${side}`,
        }, [
          ...list.map((comment) => h('div', {
            key: comment.id,
            className: `wb-diff-comment${comment.status === 'resolved' ? ' wb-diff-comment-resolved' : ''}`,
            'data-testid': `diff-comment-${comment.id}`,
          }, [
            h('p', { key: 'body', className: 'wb-diff-comment-body' }, comment.body),
            h('div', { key: 'meta', className: 'wb-inline' }, [
              h('span', { key: 'by', className: 'wb-muted wb-small' },
                `${actorLabel(comment.createdBy, t)} · ${shortTime(comment.createdAt)}`),
              comment.status === 'resolved'
                ? h('span', { key: 'state', className: 'wb-muted wb-small' }, t('diffCommentResolved'))
                : comment.deliveredAt !== null
                  ? h('span', { key: 'sent', className: 'wb-muted wb-small' }, t('diffCommentDelivered'))
                  : null,
              comment.status === 'open' && !closed ? h('button', {
                key: 'resolve',
                type: 'button',
                className: 'wb-btn wb-btn-small wb-btn-quiet',
                'data-testid': `diff-comment-resolve-${comment.id}`,
                disabled: busy,
                onClick: () => resolveComment(comment.id),
              }, t('diffCommentResolve')) : null,
            ]),
          ])),
          drafting ? h('div', { key: 'draft', className: 'wb-diff-draft' }, [
            h('textarea', {
              key: 'input',
              className: 'wb-input wb-textarea',
              rows: 3,
              autoFocus: true,
              'data-testid': 'diff-comment-input',
              placeholder: t('diffCommentPlaceholder'),
              value: draftText,
              onChange: (event) => setDraftText(event.target.value),
            }),
            h('div', { key: 'actions', className: 'wb-inline' }, [
              h('button', {
                key: 'cancel',
                type: 'button',
                className: 'wb-btn wb-btn-small',
                onClick: () => setDraft(null),
              }, t('cancel')),
              h('button', {
                key: 'send',
                type: 'button',
                className: 'wb-btn wb-btn-small wb-btn-primary',
                'data-testid': 'diff-comment-submit',
                disabled: busy || draftText.trim() === '',
                onClick: submitDraft,
              }, t('diffCommentSubmit')),
            ]),
          ]) : null,
        ])
      }

      const fileNode = (file, index) => {
        const hunks = Array.isArray(file.hunks) ? file.hunks : []
        const total = hunks.reduce((sum, hunk) => sum + (hunk.lines?.length ?? 0), 0)
        const limit = expanded.has(file.path) ? Number.POSITIVE_INFINITY : DIFF_LINES_SHOWN
        const open = comments.filter((comment) => comment.path === file.path && comment.status === 'open').length
        const rows = []
        let shown = 0
        let done = false
        for (let hunkIndex = 0; hunkIndex < hunks.length && !done; hunkIndex += 1) {
          const hunk = hunks[hunkIndex]
          rows.push(h('tr', { key: `hunk-${hunkIndex}`, className: 'wb-diff-hunk' },
            h('td', { colSpan: 5 }, `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`)))
          for (const line of hunk.lines ?? []) {
            if (shown >= limit) {
              done = true
              break
            }
            shown += 1
            // A deleted line is commented on by its old number, every other
            // line by its new one: that is the side a person is looking at.
            const lineNo = line.newNo ?? line.oldNo
            const side = line.newNo === null || line.newNo === undefined ? 'old' : 'new'
            const thread = threadNode(file.path, lineNo, side)
            const row = h('tr', {
              key: `line-${hunkIndex}-${shown}`,
              className: `wb-diff-line wb-diff-line-${line.type}`,
              'data-testid': `diff-line-${file.path}-${lineNo}`,
            }, [
              h('td', { key: 'old', className: 'wb-diff-no' },
                line.oldNo === null || line.oldNo === undefined ? '' : String(line.oldNo)),
              h('td', { key: 'new', className: 'wb-diff-no' },
                line.newNo === null || line.newNo === undefined ? '' : String(line.newNo)),
              h('td', { key: 'mark', className: 'wb-diff-mark' },
                line.type === 'add' ? '+' : line.type === 'del' ? '−' : ''),
              h('td', { key: 'text', className: 'wb-diff-text' }, line.text),
              h('td', { key: 'act', className: 'wb-diff-act' }, closed ? null : h('button', {
                type: 'button',
                className: 'wb-diff-add',
                'aria-label': t('diffAddComment'),
                title: t('diffAddComment'),
                'data-testid': `diff-add-${file.path}-${lineNo}`,
                disabled: busy,
                onClick: () => startDraft(file.path, lineNo, side),
              }, '+')),
            ])
            if (thread === null) rows.push(row)
            else {
              rows.push(row, h('tr', {
                key: `thread-${hunkIndex}-${shown}`,
                className: 'wb-diff-thread-row',
              }, h('td', { colSpan: 5 }, thread)))
            }
          }
        }
        return h('section', {
          key: file.path,
          className: 'wb-diff-file',
          'data-testid': `diff-file-${file.path}`,
          'data-diff-index': index,
        }, [
          h('div', { key: 'head', className: 'wb-diff-file-head' }, [
            h('span', {
              key: 'status', className: `wb-diff-status wb-diff-status-${file.status}`,
            }, t(`diffStatus_${file.status}`)),
            h('span', { key: 'path', className: 'wb-diff-path', title: file.path },
              file.status === 'R' && file.oldPath ? `${file.oldPath} → ${file.path}` : file.path),
            h('span', { key: 'stat', className: 'wb-diff-stat' }, `+${file.additions} −${file.deletions}`),
            open > 0 ? h('span', { key: 'open', className: 'wb-diff-open' },
              fmt(t('diffOpenComments'), { n: String(open) })) : null,
            closed ? null : h('button', {
              key: 'comment',
              type: 'button',
              className: 'wb-btn wb-btn-small wb-btn-quiet',
              'data-testid': `diff-file-comment-${file.path}`,
              disabled: busy,
              onClick: () => startDraft(file.path, 0, 'new'),
            }, t('diffCommentFile')),
          ]),
          threadNode(file.path, 0, 'new'),
          file.binary ? h('p', { key: 'body', className: 'wb-muted wb-small' }, t('diffBinary'))
            : file.contentOmitted === true ? h('p', { key: 'body', className: 'wb-muted wb-small' }, t('diffOmitted'))
              : total === 0 ? h('p', { key: 'body', className: 'wb-muted wb-small' }, t('diffNoLines'))
                : h('table', { key: 'body', className: 'wb-diff-table' }, h('tbody', null, rows)),
          shown < total ? h('button', {
            key: 'more',
            type: 'button',
            className: 'wb-btn wb-btn-small',
            'data-testid': `diff-file-more-${file.path}`,
            onClick: () => setExpanded((current) => new Set([...current, file.path])),
          }, fmt(t('diffShowAll'), { n: String(total) })) : null,
        ])
      }

      const files = Array.isArray(document.files) ? document.files : []
      const shownFiles = files.slice(0, filesShown)
      const filesLeft = files.length - shownFiles.length
      const fileList = h('nav', { key: 'files', className: 'wb-diff-files', 'aria-label': t('diffFiles') },
        shownFiles.map((file, index) => h('button', {
          key: file.path,
          type: 'button',
          className: 'wb-diff-file-link',
          'data-testid': `diff-file-link-${file.path}`,
          onClick: () => {
            const root = rootRef.current
            const target = root === null ? null : root.querySelector(`[data-diff-index="${index}"]`)
            if (target !== null && typeof target.scrollIntoView === 'function') {
              target.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
            }
          },
        }, [
          h('span', { key: 'status', className: `wb-diff-status wb-diff-status-${file.status}` },
            t(`diffStatus_${file.status}`)),
          h('span', { key: 'path', className: 'wb-diff-path', title: file.path }, file.path),
          h('span', { key: 'stat', className: 'wb-diff-stat' }, `+${file.additions} −${file.deletions}`),
        ])))

      return h('div', { ref: rootRef, className: 'wb-diff', 'data-testid': 'diff-view' }, [
        h('div', { key: 'summary', className: 'wb-diff-summary' }, [
          h('span', { key: 'stat', className: 'wb-doc-stat-strong' }, fmt(t('diffSummary'), {
            files: String(document.stats?.files ?? files.length),
            additions: String(document.stats?.additions ?? 0),
            deletions: String(document.stats?.deletions ?? 0),
          })),
          document.branch ? h('span', { key: 'branch', className: 'wb-muted wb-small' },
            fmt(t('diffBranch'), { branch: document.branch, base: String(document.base ?? '').slice(0, 7) })) : null,
          openCount > 0 ? h('span', { key: 'open', className: 'wb-diff-open' },
            fmt(t('diffOpenComments'), { n: String(openCount) })) : null,
          closed ? h('span', { key: 'closed', className: 'wb-muted wb-small' }, t('diffReadOnly')) : null,
        ]),
        document.truncated === true ? h('p', {
          key: 'truncated', className: 'wb-run-note', 'data-testid': 'diff-truncated',
        }, t('diffTruncated')) : null,
        loadError !== null ? h('p', { key: 'error', className: 'wb-error-text' }, errorTitle(loadError, t)) : null,
        files.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted', 'data-testid': 'diff-empty' }, t('diffEmpty'))
          : h('div', { key: 'body', className: 'wb-diff-body' }, [
            fileList,
            h('div', { key: 'content', className: 'wb-diff-content' }, [
              ...shownFiles.map(fileNode),
              filesLeft === 0 ? null : h('button', {
                key: 'more-files',
                type: 'button',
                className: 'wb-btn wb-btn-small',
                'data-testid': 'diff-more-files',
                onClick: () => setFilesShown((count) => count + DIFF_FILES_SHOWN),
              }, fmt(t('diffMoreFiles'), {
                n: String(Math.min(DIFF_FILES_SHOWN, filesLeft)),
                total: String(files.length),
              })),
            ]),
          ]),
        closed || comments.length > 0 || files.length === 0 ? null : h('p', {
          key: 'hint', className: 'wb-muted wb-small',
        }, t('diffNoComments')),
      ])
    }

