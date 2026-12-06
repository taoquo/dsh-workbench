    /** Dense alternative to the board: one row per work, keyboard reachable. */
    /**
     * Auto layout for the dependency graph: a node sits one column right of its
     * deepest prerequisite, which makes blocking chains read left to right.
     * The guard in `visit` only protects against malformed data — the service
     * refuses cycles at write time.
     */
    function planLayout(items, edges, available) {
      const known = new Set(items.map((item) => item.id))
      const links = edges.filter((edge) => known.has(edge.workItemId) && known.has(edge.dependsOnId))
      const nodeW = 210
      // Two lines of title fit inside the node; the height includes both
      // so a wrapped title never runs into the meta row or the next node.
      const nodeH = 76
      const gapX = 96
      const gapY = 14
      const pad = 16
      // Unlinked work used to stack in the first column, one node under the
      // next: a handful of unrelated tasks made a 900px tower beside a
      // three-node chain, and the map read as a list with two arrows. Each
      // connected group is now laid out on its own and the groups are packed,
      // so a task with no dependencies takes one cell instead of a row.
      const groupGap = 44
      // Loose work packs at nodeW + groupGap, not at the arrow spacing, so a
      // fixed three-column wrap left a third of a 1440 canvas empty. The wrap
      // now follows the measured scrollport; a row still breaks before it
      // overflows, and very narrow windows keep the old three-column fallback.
      const wrapAt = typeof available === 'number' && available > 0
        ? Math.max(nodeW, available - pad * 2)
        : 3 * (nodeW + gapX) - gapX

      const rootOf = new Map(items.map((item) => [item.id, item.id]))
      const find = (id) => {
        let root = id
        while (rootOf.get(root) !== root) root = rootOf.get(root)
        return root
      }
      for (const edge of links) {
        const a = find(edge.workItemId)
        const b = find(edge.dependsOnId)
        if (a !== b) rootOf.set(a, b)
      }
      const groups = new Map()
      for (const item of items) {
        const root = find(item.id)
        if (!groups.has(root)) groups.set(root, [])
        groups.get(root).push(item)
      }

      const components = []
      for (const groupItems of groups.values()) {
        const members = new Set(groupItems.map((item) => item.id))
        const parents = new Map(groupItems.map((item) => [item.id, []]))
        for (const edge of links) {
          if (members.has(edge.workItemId)) parents.get(edge.workItemId).push(edge.dependsOnId)
        }
        // The guard in `visit` only protects against malformed data — the
        // service refuses cycles at write time.
        const depth = new Map()
        const visit = (id, seen) => {
          if (depth.has(id)) return depth.get(id)
          if (seen.has(id)) return 0
          seen.add(id)
          const incoming = parents.get(id) ?? []
          const value = incoming.length === 0 ? 0 : 1 + Math.max(...incoming.map((parent) => visit(parent, seen)))
          seen.delete(id)
          depth.set(id, value)
          return value
        }
        for (const item of groupItems) visit(item.id, new Set())
        const columns = new Map()
        for (const item of groupItems) {
          const column = depth.get(item.id) ?? 0
          if (!columns.has(column)) columns.set(column, [])
          columns.get(column).push(item)
        }
        const ordered = [...columns.entries()].sort((a, b) => a[0] - b[0])
        const deepest = ordered.length === 0 ? 0 : ordered[ordered.length - 1][0]
        const tallest = Math.max(1, ...ordered.map(([, list]) => list.length))
        components.push({
          columns: ordered,
          size: groupItems.length,
          width: (deepest + 1) * nodeW + deepest * gapX,
          height: pad + tallest * (nodeH + gapY) - gapY,
        })
      }
      // The group that carries the links leads; loose tasks follow it and fill
      // the rows behind, three across.
      components.sort((a, b) => b.size - a.size || b.width - a.width)

      const nodes = []
      let x = pad
      let y = pad
      let rowHeight = 0
      let width = 0
      let loose = null
      for (const component of components) {
        if (x > pad && x + component.width > pad + wrapAt) {
          x = pad
          y += rowHeight + groupGap
          rowHeight = 0
        }
        // Everything that is not part of a chain is a single-node component;
        // the packer puts them after the chains, so the first one marks where
        // the loose block starts and its label goes just above.
        if (loose === null && component.size === 1) loose = { x, y, count: 0 }
        if (loose !== null && component.size === 1) loose.count += 1
        component.columns.forEach(([column, list]) => {
          list.forEach((item, index) => {
            nodes.push({
              item,
              x: x + column * (nodeW + gapX),
              y: y + pad + index * (nodeH + gapY),
            })
          })
        })
        width = Math.max(width, x + component.width)
        rowHeight = Math.max(rowHeight, component.height)
        x += component.width + groupGap
      }
      return {
        nodes,
        nodeW,
        nodeH,
        loose,
        width: Math.max(280, width + pad),
        height: Math.max(140, y + rowHeight + pad),
      }
    }

    /**
     * The Plan Map is an advanced view, not the default work surface: it exists
     * to inspect blocking chains and to add or remove the links that the board
     * deliberately will not infer from a drag. Every mutation goes through the
     * same commands as the task room, so cycle checks and revisions hold.
     */
    function PlanMap({ t, act, busy, openTask }) {
      const [graph, setGraph] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [mode, setMode] = React.useState('graph')
      const [pick, setPick] = React.useState(null)
      const [pendingEdge, setPendingEdge] = React.useState(null)
      const [moves, setMoves] = React.useState(() => {
        try {
          const stored = JSON.parse(localStorage.getItem('wb-planmap-pos') ?? '{}')
          return stored !== null && typeof stored === 'object' ? stored : {}
        } catch { return {} }
      })
      const dragRef = React.useRef(null)
      const suppressClickRef = React.useRef(false)

      const load = React.useCallback(async () => {
        try {
          setGraph(await queries.dependencyGraph())
          setError(null)
        } catch (cause) {
          setError(cause)
        }
      }, [])
      React.useEffect(() => { load() }, [load])

      // Esc leaves link mode before it closes anything else. Listening on the
      // document matters: after clicking the canvas, focus sits on the body,
      // and a section-level handler would never see the key.
      React.useEffect(() => {
        if (pick === null && pendingEdge === null) return undefined
        const handleKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          setPick(null)
          setPendingEdge(null)
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
      }, [pick, pendingEdge])

      // The canvas scrolls inside the page frame; the layout needs that
      // frame's width to decide how many loose nodes fit on a row. A layout
      // effect reads it at mount (ResizeObserver alone is throttled in a
      // background tab), and the observer keeps it current on resize.
      const scrollRef = React.useRef(null)
      const [canvasWidth, setCanvasWidth] = React.useState(0)
      React.useLayoutEffect(() => {
        const node = scrollRef.current
        if (node === null) return undefined
        const read = () => setCanvasWidth(node.clientWidth)
        read()
        if (typeof ResizeObserver !== 'function') {
          window.addEventListener('resize', read)
          return () => window.removeEventListener('resize', read)
        }
        const observer = new ResizeObserver(read)
        observer.observe(node)
        return () => observer.disconnect()
        // The canvas only mounts after the graph query resolves, so the first
        // effect (graph === null) had no node to measure; re-run when it lands.
      }, [graph])

      const items = graph?.items ?? []
      const edges = graph?.edges ?? []
      const byId = new Map(items.map((item) => [item.id, item]))
      const layout = planLayout(items, edges, canvasWidth)

      const offsetOf = (id) => moves[id] ?? { dx: 0, dy: 0 }
      const positionOf = (id) => {
        const node = layout.nodes.find((entry) => entry.item.id === id)
        if (node === undefined) return null
        const offset = offsetOf(id)
        return { x: node.x + offset.dx, y: node.y + offset.dy }
      }
      const edgePath = (source, target) => {
        const from = positionOf(source)
        const to = positionOf(target)
        if (from === null || to === null) return ''
        const x1 = from.x + layout.nodeW
        const y1 = from.y + layout.nodeH / 2
        const x2 = to.x
        const y2 = to.y + layout.nodeH / 2
        const bend = Math.max(36, Math.abs(x2 - x1) / 2)
        return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
      }

      const persistMoves = (next) => {
        try { localStorage.setItem('wb-planmap-pos', JSON.stringify(next)) } catch { /* layout is cosmetic */ }
      }

      const link = (target) => {
        if (pick === null || target.id === pick.id) { setPick(null); return }
        const source = pick
        setPick(null)
        act(async () => {
          await commands.dependency({
            workItemId: target.id,
            dependsOnId: source.id,
            expectedRevision: target.revision,
          })
          await load()
        }, t('dependencyAdded'))
      }

      const unlink = (edge) => {
        const target = byId.get(edge.workItemId)
        setPendingEdge(null)
        if (target === undefined) return
        act(async () => {
          await commands.removeDependency({
            workItemId: edge.workItemId,
            dependsOnId: edge.dependsOnId,
            expectedRevision: target.revision,
          })
          await load()
        }, t('dependencyRemoved'))
      }

      if (error !== null) {
        return h('div', { className: 'wb-error-panel', 'data-testid': 'plan-map-error' }, [
          h('p', { key: 'text', className: 'wb-muted' }, t('planMapError')),
          h('button', { key: 'retry', type: 'button', className: 'wb-btn', onClick: load }, t('retry')),
        ])
      }
      if (graph === null) {
        return h('p', { className: 'wb-muted', 'data-testid': 'plan-map-loading' }, t('planMapLoading'))
      }
      if (items.length === 0) {
        return h('p', { className: 'wb-muted', 'data-testid': 'plan-map-empty' }, t('planMapNoItems'))
      }

      const toolbar = h('div', { key: 'toolbar', className: 'wb-pmap-toolbar' }, [
        h('div', { key: 'modes', className: 'wb-segmented' }, [
          h('button', {
            key: 'graph', type: 'button', 'data-testid': 'plan-map-graph',
            className: `wb-seg${mode === 'graph' ? ' wb-seg-active' : ''}`,
            'aria-pressed': mode === 'graph' ? 'true' : 'false',
            onClick: () => setMode('graph'),
          }, t('planMapGraph')),
          h('button', {
            key: 'list', type: 'button', 'data-testid': 'plan-map-list',
            className: `wb-seg${mode === 'list' ? ' wb-seg-active' : ''}`,
            'aria-pressed': mode === 'list' ? 'true' : 'false',
            onClick: () => setMode('list'),
          }, t('planMapList')),
        ]),
        h('span', { key: 'count', className: 'wb-muted wb-small', 'data-testid': 'plan-map-count' },
          countLabel(edges.length, 'planMapEdgesOne', 'planMapEdges', t)),
        // A stray drag used to be permanent: the offset was written to local
        // storage and nothing ever cleared it.
        Object.keys(moves).length === 0 ? null : h('button', {
          key: 'reset', type: 'button', className: 'wb-btn wb-btn-small',
          'data-testid': 'plan-map-reset', onClick: () => { setMoves({}); persistMoves({}) },
        }, t('planMapReset')),
        pick === null ? null : h('span', {
          key: 'pick', className: 'wb-pmap-pick', role: 'status', 'data-testid': 'plan-map-pick',
        }, [
          h('span', { key: 'text' }, fmt(t('planMapPickHint'), { title: pick.title })),
          h('button', {
            key: 'cancel', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'plan-map-cancel-pick', onClick: () => setPick(null),
          }, t('planMapCancelPick')),
        ]),
        pendingEdge === null ? null : h('span', {
          key: 'edge', className: 'wb-pmap-pick', role: 'status', 'data-testid': 'plan-map-edge-bar',
        }, [
          h('span', { key: 'text' },
            fmt(t('planMapEdge'), {
              from: byId.get(pendingEdge.dependsOnId)?.title ?? pendingEdge.dependsOnId,
              to: byId.get(pendingEdge.workItemId)?.title ?? pendingEdge.workItemId,
            })),
          h('button', {
            key: 'remove', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'plan-map-remove-edge', disabled: busy,
            'aria-label': t('planMapRemoveEdge'),
            onClick: () => unlink(pendingEdge),
          }, t('removeDependency')),
          h('button', {
            key: 'close', type: 'button', className: 'wb-btn wb-btn-small',
            onClick: () => setPendingEdge(null),
          }, t('cancel')),
        ]),
      ])

      // An edge is a pair, not two columns: "A → B" says what the table's
      // 依赖/被依赖 headings made the reader decode, and the remove button
      // stays next to the pair it acts on instead of a screen-width away.
      const list = mode === 'graph' ? null : h('div', {
        key: 'list', className: 'wb-edge-list', 'data-testid': 'plan-map-edges',
      }, edges.length === 0
        ? h('p', { key: 'empty', className: 'wb-muted' }, t('planMapEmpty'))
        : [
          h('div', {
            key: 'legend', className: 'wb-edge-legend wb-muted wb-small', 'aria-hidden': 'true',
          }, t('edgeLegend')),
          h('ul', { key: 'rows', className: 'wb-list wb-edges' }, edges.map((edge) => {
            const from = byId.get(edge.dependsOnId)?.title ?? edge.dependsOnId
            const to = byId.get(edge.workItemId)?.title ?? edge.workItemId
            return h('li', {
              key: `${edge.workItemId}:${edge.dependsOnId}`,
              className: 'wb-edge-row',
              'data-testid': `plan-edge-${edge.dependsOnId}-${edge.workItemId}`,
              // The arrow is a glyph, so the pair carries its own spoken form.
              'aria-label': fmt(t('edgeAria'), { from, to }),
            }, [
              h('span', { key: 'from', className: 'wb-edge-node', title: from }, from),
              h('span', { key: 'arrow', className: 'wb-edge-arrow', 'aria-hidden': 'true' }, '→'),
              h('span', { key: 'to', className: 'wb-edge-node', title: to }, to),
              // The edge is the execution condition, not just the drawing.
              h('label', { key: 'gate', className: 'wb-edge-gate' }, [
                h('span', { key: 'label', className: 'wb-muted wb-small' }, t('gateLabel')),
                h('select', {
                  key: 'select',
                  className: 'wb-input wb-select wb-edge-gate-select',
                  'data-testid': `plan-edge-gate-${edge.dependsOnId}-${edge.workItemId}`,
                  value: edge.gate ?? 'completed',
                  disabled: busy,
                  onChange: (event) => {
                    const target = byId.get(edge.workItemId)
                    if (target === undefined) return
                    act(async () => {
                      await commands.updateDependency({
                        workItemId: edge.workItemId,
                        dependsOnId: edge.dependsOnId,
                        expectedRevision: target.revision,
                        gate: event.target.value,
                      })
                      await load()
                    }, t('dependencyUpdated'))
                  },
                }, [
                  h('option', { key: 'completed', value: 'completed' }, t('gateCompleted')),
                  h('option', { key: 'accepted', value: 'accepted' }, t('gateAccepted')),
                  h('option', { key: 'artifact', value: 'artifact' }, t('gateArtifact')),
                ]),
              ]),
              h('button', {
                key: 'act', type: 'button', className: 'wb-btn wb-btn-small wb-edge-remove',
                'data-testid': `plan-edge-remove-${edge.dependsOnId}-${edge.workItemId}`,
                disabled: busy, 'aria-label': t('planMapRemoveEdge'),
                onClick: () => unlink(edge),
              }, t('removeDependency')),
            ])
          })),
        ])

      const graphView = h('div', { key: 'scroll', ref: scrollRef, className: 'wb-pmap-scroll' }, h('div', {
        key: 'canvas',
        className: 'wb-pmap-canvas',
        'data-testid': 'plan-map-graph-view',
        // Absolute children do not size their parent, so the canvas carries the
        // layout's own dimensions and the wrapper above it scrolls.
        style: { width: `${layout.width}px`, height: `${layout.height}px` },
      }, [
        h('svg', {
          key: 'edges', className: 'wb-pmap-svg', width: layout.width, height: layout.height,
          'aria-hidden': 'true',
        }, [
          // Without an arrowhead a line reads as "related to", not "A must come
          // before B" — the whole point of the dependency.
          h('defs', { key: 'defs' }, [
            h('marker', {
              key: 'arrow',
              id: 'wb-pmap-arrow', viewBox: '0 0 8 8',
              refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto',
            }, h('path', { d: 'M0,0 L8,4 L0,8 z', className: 'wb-pmap-arrow' })),
            h('marker', {
              key: 'arrow-active',
              id: 'wb-pmap-arrow-active', viewBox: '0 0 8 8',
              refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto',
            }, h('path', { d: 'M0,0 L8,4 L0,8 z', className: 'wb-pmap-arrow wb-pmap-arrow-active' })),
          ]),
          ...edges.map((edge) => {
            const path = edgePath(edge.dependsOnId, edge.workItemId)
            const active = pendingEdge !== null
              && pendingEdge.workItemId === edge.workItemId
              && pendingEdge.dependsOnId === edge.dependsOnId
            return h('g', { key: `${edge.dependsOnId}:${edge.workItemId}` }, [
              h('path', {
                key: 'hit', d: path, className: 'wb-pmap-edge-hit',
                onClick: () => setPendingEdge(edge),
              }),
              h('path', {
                key: 'line', d: path,
                className: `wb-pmap-edge${active ? ' wb-pmap-edge-active' : ''}`,
                markerEnd: active ? 'url(#wb-pmap-arrow-active)' : 'url(#wb-pmap-arrow)',
              }),
            ])
          }),
        ]),
        layout.loose !== null && layout.loose.count < layout.nodes.length ? h('div', {
          key: 'loose',
          className: 'wb-pmap-loose',
          style: {
            transform: `translate(${layout.loose.x}px, ${Math.max(2, layout.loose.y - 18)}px)`,
          },
        }, fmt(t('planMapLoose'), { count: layout.loose.count })) : null,
        layout.nodes.map(({ item, x, y }) => {
          const offset = offsetOf(item.id)
          const selected = pick !== null && pick.id === item.id
          return h('div', {
            key: item.id,
            className: `wb-pmap-node${selected ? ' wb-pmap-node-picked' : ''}${pick !== null && !selected ? ' wb-pmap-candidate' : ''}`,
            style: {
              width: `${layout.nodeW}px`,
              height: `${layout.nodeH}px`,
              transform: `translate(${x + offset.dx}px, ${y + offset.dy}px)`,
            },
            role: 'button',
            tabIndex: 0,
            'data-testid': `plan-node-${item.id}`,
            'data-status': item.status,
            onPointerDown: (event) => {
              if (event.button !== 0 || event.target.closest('button') !== null) return
              dragRef.current = {
                id: item.id, x: event.clientX, y: event.clientY,
                dx: offset.dx, dy: offset.dy, moved: false,
              }
              suppressClickRef.current = false
              event.currentTarget.setPointerCapture?.(event.pointerId)
            },
            onPointerMove: (event) => {
              const drag = dragRef.current
              if (drag === null || drag.id !== item.id) return
              const dx = drag.dx + event.clientX - drag.x
              const dy = drag.dy + event.clientY - drag.y
              if (!drag.moved && Math.abs(dx - drag.dx) + Math.abs(dy - drag.dy) < 4) return
              drag.moved = true
              suppressClickRef.current = true
              setMoves((previous) => {
                const next = { ...previous, [item.id]: { dx, dy } }
                persistMoves(next)
                return next
              })
            },
            onPointerUp: () => {
              const drag = dragRef.current
              dragRef.current = null
              if (drag !== null && drag.moved) suppressClickRef.current = true
            },
            onClick: () => {
              if (suppressClickRef.current) { suppressClickRef.current = false; return }
              if (pick !== null) { link(item); return }
              openTask(item.id)
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                if (pick !== null) link(item)
                else openTask(item.id)
              }
            },
          }, [
            h('span', { key: 'title', className: 'wb-pmap-title', title: item.title }, item.title),
            h('span', { key: 'meta', className: 'wb-pmap-meta' }, [
              h('span', { key: 'status', className: `wb-pill wb-status-${item.status}` }, statusLabel(item.status, t)),
              // The work item's own revision changes on every edit and says
              // nothing about the plan; priority is what a reader weighs here.
              // The default priority is left out, the way the board leaves it
              // out: a tag every node carries is not a signal.
              item.priority === 'normal' ? null : h(PriorityTag, { key: 'priority', priority: item.priority }),
            ]),
            h('button', {
              key: 'pick', type: 'button', className: 'wb-pmap-pick-btn',
              'data-testid': `plan-pick-${item.id}`,
              'aria-label': selected
                ? fmt(t('planMapCancelPickAria'), { title: item.title })
                : fmt(t('planMapPick'), { title: item.title }),
              onClick: (event) => {
                event.stopPropagation()
                setPendingEdge(null)
                setPick(pick !== null && pick.id === item.id ? null : item)
              },
            }, [
              // Words on a pointer, one glyph on a phone: the label is what
              // made the button wide enough to sit on top of the title.
              h('span', { key: 'label', className: 'wb-pmap-pick-label' },
                selected ? t('planMapCancelPick') : t('planMapSetDependency')),
              h('span', { key: 'glyph', className: 'wb-pmap-pick-glyph', 'aria-hidden': 'true' },
                selected ? '×' : '+'),
            ]),
          ])
        }),
      ]))

      return h('section', {
        className: 'wb-stack', 'data-testid': 'plan-map',
      }, [
        // The same sentence twice: one tells a mouse user to hover, the
        // other tells a finger to tap the + that is always on the node.
        h('p', { key: 'lead', className: 'wb-muted wb-small' }, [
          h('span', { key: 'pointer', className: 'wb-lead-pointer' }, t('planMapLead')),
          h('span', { key: 'touch', className: 'wb-lead-touch' }, t('planMapLeadTouch')),
        ]),
        toolbar,
        edges.length === 0 && mode === 'graph'
          ? h('p', { key: 'hint', className: 'wb-muted wb-small', 'data-testid': 'plan-map-hint' }, t('planMapEmpty'))
          : null,
        pick === null ? null : h('p', {
          key: 'cycle', className: 'wb-muted wb-small', 'data-testid': 'plan-map-cycle-hint',
        }, t('planMapCycleHint')),
        mode === 'graph' ? graphView : list,
      ])
    }

