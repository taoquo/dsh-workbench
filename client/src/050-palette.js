    /**
     * Command Bar (⌘K). It searches only things the user can already open —
     * live work, projects, registered skills and playbooks — plus the product
     * areas themselves, so every result is a real destination rather than a
     * preview of one.
     */
    /**
     * Split `text` into plain runs and the runs that matched `needle`, so a
     * result can show *why* it is in the list. Matching is case-insensitive;
     * the returned pieces keep the original casing.
     */
    function matchParts(text, needle) {
      if (typeof text !== 'string' || text === '' || needle === '') return [text]
      const lower = text.toLowerCase()
      const parts = []
      let cursor = 0
      let at = lower.indexOf(needle)
      while (at !== -1) {
        if (at > cursor) parts.push(text.slice(cursor, at))
        parts.push({ hit: text.slice(at, at + needle.length) })
        cursor = at + needle.length
        at = lower.indexOf(needle, cursor)
      }
      if (cursor < text.length) parts.push(text.slice(cursor))
      return parts
    }

    // How many rows a long group contributes to the empty palette before it
    // hands the rest to a "see all" row.
    const PALETTE_BROWSE_CAP = 5

    function CommandPalette({ entries, t, onPick, onClose, onCreate }) {
      const [query, setQuery] = React.useState('')
      // No row is picked until the reader moves onto one. The map's first row
      // is always 焦点, so an initial 0 highlighted it on every page and Enter
      // opened it: from 焦点 that was a dialog that closed and changed
      // nothing, from 工作 it jumped to another page the reader never chose.
      const [active, setActive] = React.useState(-1)
      const modalRef = React.useRef(null)
      const listRef = React.useRef(null)
      const inputRef = React.useRef(null)
      // Read before mount commits: once the input's autoFocus runs, the opener
      // is no longer the active element, and closing would lose the way back.
      const openerRef = React.useRef(document.activeElement)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      const titleId = 'wb-command-title'
      const needle = query.trim().toLowerCase()
      // `search` carries names the row does not show — a skill's runtime
      // handle, a workflow's English title — so both spellings find the row
      // while the visible label stays in the page's language.
      // With no query the palette is a map of everything, not a result list.
      // Tasks and capabilities led it by turns: 25 rows pushed the six
      // destinations more than two screens down (on a phone, 7 of 33 rows were
      // visible). The map now leads with destinations and stops each long group
      // at PALETTE_BROWSE_CAP, where its "see all" row says what is left.
      const browseEntries = () => {
        const byGroup = new Map()
        for (const entry of entries) {
          const bucket = byGroup.get(entry.group)
          if (bucket === undefined) byGroup.set(entry.group, [entry])
          else bucket.push(entry)
        }
        const lead = ['nav', 'projects', 'library', 'work']
        const rank = (key) => {
          const at = lead.indexOf(key)
          return at === -1 ? lead.length : at
        }
        const out = []
        for (const key of [...byGroup.keys()].sort((a, b) => rank(a) - rank(b))) {
          const bucket = byGroup.get(key)
          const rows = bucket.filter((entry) => entry.moreFor === undefined)
          const cap = key === 'work' || key === 'library' ? PALETTE_BROWSE_CAP : rows.length
          out.push(...rows.slice(0, cap))
          const more = bucket.find((entry) => entry.moreFor === key)
          if (more !== undefined && rows.length > cap) out.push(more)
        }
        return out
      }
      const matches = (needle === ''
        ? browseEntries()
        : entries.filter((entry) => entry.moreFor === undefined
          && `${entry.label} ${entry.detail ?? ''} ${entry.search ?? ''}`.toLowerCase().includes(needle)))
        .slice(0, 40)
      const groups = []
      for (const entry of matches) {
        const last = groups[groups.length - 1]
        if (last !== undefined && last.key === entry.group) last.entries.push(entry)
        else groups.push({ key: entry.group, label: entry.groupLabel, entries: [entry] })
      }
      // A typed query always has a target — the first match — so Enter after
      // typing behaves as it always has. The empty map has none.
      const clamped = matches.length === 0
        ? -1
        : active < 0
          ? (needle === '' ? -1 : 0)
          : Math.min(active, matches.length - 1)
      const picked = clamped < 0 ? null : matches[clamped]
      const marked = (text) => matchParts(text, needle).map((part, index) => (typeof part === 'string'
        ? h('span', { key: `s${index}` }, part)
        : h('mark', { key: `h${index}`, className: 'wb-palette-hit' }, part.hit)))

      React.useEffect(() => {
        // Focus goes back where it came from (the search button, or whatever
        // the shortcut was pressed on), not always to the search button.
        const previous = openerRef.current
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const fallback = document.querySelector('[data-testid="command-open"]')
          const target = previous !== null && previous !== document.body
            && typeof previous.focus === 'function' && document.contains(previous)
            ? previous
            : fallback
          if (target !== null && typeof target.focus === 'function') target.focus()
        }
      }, [])

      React.useEffect(() => {
        const node = listRef.current?.querySelector('[data-command-active="true"]')
        if (node !== null && node !== undefined && typeof node.scrollIntoView === 'function') {
          node.scrollIntoView({ block: 'nearest' })
        }
      }, [clamped])

      // A scrollport that ends mid-row gives no sign that it continues: macOS
      // hides the overlay scrollbar until you scroll, so a sliced row read as
      // the end of the list. The mask fades the last few pixels only while
      // there is more below; at the bottom the final row is never faded.
      React.useEffect(() => {
        const list = listRef.current
        if (list === null) return undefined
        const sync = () => {
          list.classList.toggle('wb-palette-more',
            list.scrollHeight - list.scrollTop - list.clientHeight > 2)
        }
        sync()
        list.addEventListener('scroll', sync, { passive: true })
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null
        if (observer !== null) observer.observe(list)
        return () => {
          list.removeEventListener('scroll', sync)
          if (observer !== null) observer.disconnect()
        }
      }, [matches.length, needle])

      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const current = document.activeElement
        if (event.shiftKey) {
          if (current === first || !root.contains(current)) {
            event.preventDefault()
            last.focus()
          }
        } else if (current === last || !root.contains(current)) {
          event.preventDefault()
          first.focus()
        }
      }

      const onKeyDown = (event) => {
        // While an IME composes, Enter confirms the candidate and the arrows
        // move inside it; treating them as navigation would open a result the
        // user never finished typing.
        if (event.isComposing || event.keyCode === 229) return
        // Enter on a focused row belongs to that row's own button. The input,
        // or the dialog itself, gets the shared handler so arrows keep working
        // after Tab has moved focus onto a result.
        if (event.key === 'Enter' && document.activeElement !== inputRef.current
          && document.activeElement !== modalRef.current) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (matches.length === 0) return
          const delta = event.key === 'ArrowDown' ? 1 : -1
          // From the unpicked map, Down starts at the first row and Up at the
          // last, instead of arrowing relative to a row that was not there.
          if (clamped < 0) setActive(delta === 1 ? 0 : matches.length - 1)
          else setActive((clamped + delta + matches.length) % matches.length)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (picked !== null) onPick(picked)
          else if (needle !== '' && onCreate !== undefined) onCreate(query.trim())
        }
      }

      let cursor = -1
      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal wb-palette',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'command-palette',
          tabIndex: -1,
          onKeyDown: (event) => { trapTab(event); onKeyDown(event) },
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId, className: 'wb-sr-only' }, t('commandBar')),
            h('input', {
              key: 'input',
              ref: inputRef,
              className: 'wb-input wb-palette-input',
              type: 'search',
              role: 'combobox',
              // The list only exists while something matches, so the combobox
              // must not claim to be open onto a listbox that is not there.
              'aria-expanded': matches.length === 0 ? 'false' : 'true',
              'aria-controls': 'wb-command-list',
              // Focus stays in this field while the arrows move the highlight,
              // which is only conveyed to a screen reader through this pointer;
              // without it the highlight moved silently.
              'aria-activedescendant': clamped < 0 ? undefined : `wb-command-opt-${clamped}`,
              'aria-autocomplete': 'list',
              'aria-label': t('commandBar'),
              'data-testid': 'command-input',
              placeholder: t('palettePlaceholder'),
              value: query,
              autoFocus: true,
              onChange: (event) => { setQuery(event.target.value); setActive(0) },
            }),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'wb-modal-close',
              'aria-label': t('close'),
              'data-testid': 'command-close',
              onClick: onClose,
            }, '×'),
          ]),
          matches.length === 0
            ? h('div', { key: 'empty', className: 'wb-palette-empty' }, [
              h('p', { key: 'text', className: 'wb-muted', 'data-testid': 'command-empty' }, t('commandEmpty')),
              // A search that found nothing is a question about the vocabulary:
              // the kinds of words that do match are worth naming.
              needle === ''
                ? null
                : h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('commandEmptyHint')),
              // A search that finds nothing is still an intent: offer to turn
              // the typed words into a task instead of dead-ending.
              needle === '' || onCreate === undefined ? null : h('button', {
                key: 'create', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
                'data-testid': 'command-create-query',
                onClick: () => onCreate(query.trim()),
              }, fmt(t('commandCreateFromQuery'), { q: query.trim() })),
            ])
            : h('div', { key: 'list', ref: listRef, id: 'wb-command-list', role: 'listbox', className: 'wb-palette-list' },
              groups.map((group) => h('div', { key: group.key, className: 'wb-palette-group', role: 'group', 'aria-label': group.label }, [
                h('p', { key: 'label', className: 'wb-palette-group-label', 'aria-hidden': 'true' }, group.label),
                ...group.entries.map((entry) => {
                  cursor += 1
                  const index = cursor
                  const isActive = index === clamped
                  return h('button', {
                    key: entry.key,
                    id: `wb-command-opt-${index}`,
                    type: 'button',
                    role: 'option',
                    className: `wb-palette-row${isActive ? ' wb-palette-row-active' : ''}${entry.current ? ' wb-palette-row-current' : ''}`,
                    'aria-selected': isActive ? 'true' : 'false',
                    'aria-current': entry.current ? 'page' : undefined,
                    'data-command-active': isActive ? 'true' : 'false',
                    'data-testid': `command-${entry.key}`,
                    onMouseEnter: () => setActive(index),
                    onClick: () => onPick(entry),
                  }, [
                    // Label and "you are here" pill travel together: on a phone
                    // the row stacks, and a pill left as its own flex child
                    // dropped onto a second line and read like the next group.
                    h('span', { key: 'main', className: 'wb-palette-row-main' }, [
                      h('span', { key: 'label', className: 'wb-palette-row-label' }, marked(entry.label)),
                      // You are already on this page; the list said nothing, so
                      // "设置" sat among five destinations as a sixth one and
                      // Enter on it closed the palette doing nothing.
                      entry.current ? h('span', {
                        key: 'here', className: 'wb-palette-row-here',
                      }, t('commandCurrent')) : null,
                    ]),
                    entry.detail === undefined ? null : h('span', {
                      key: 'detail', className: 'wb-muted wb-small',
                    }, marked(entry.detail)),
                  ])
                }),
              ]))),
          h('p', { key: 'hint', className: 'wb-palette-hint' }, [
            h('span', { key: 'pointer', className: 'wb-palette-hint-pointer' }, t('commandHint')),
            h('span', { key: 'touch', className: 'wb-palette-hint-touch' }, t('commandHintTouch')),
          ]),
        ]))
    }

