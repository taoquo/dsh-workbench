    // ── analytics overview ────────────────────────────────────────────────
    // A small trend view over rows the store already keeps: task creation and
    // completion, run outcomes and assignment outcomes by role. Two line
    // charts share a fixed categorical order (blue then orange) and every
    // chart also carries a data table, so identity never depends on color
    // alone.

    const ANALYTICS_RANGES = [7, 14, 30]

    function analyticsScale(maxValue) {
      const max = Math.max(1, Number(maxValue) || 0)
      const rawStep = max / 4
      const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)))
      const normalized = rawStep / magnitude
      const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
      const step = Math.max(1, factor * magnitude)
      const top = Math.max(1, Math.ceil(max / step) * step)
      const ticks = []
      for (let value = 0; value <= top; value += step) ticks.push(value)
      return { top, ticks }
    }

    function analyticsPercent(rate) {
      if (rate === null || rate === undefined) return '—'
      return `${Math.round(rate * 100)}%`
    }

    function analyticsNumber(value, suffix = '') {
      if (value === null || value === undefined) return '—'
      return `${value}${suffix}`
    }

    function TrendChart({ testKey, title, lead, points, series, t }) {
      const [hover, setHover] = React.useState(null)
      const width = 640
      const height = 200
      const padLeft = 36
      const padRight = 14
      const padTop = 14
      const padBottom = 26
      const plotW = width - padLeft - padRight
      const plotH = height - padTop - padBottom
      const count = points.length
      const maxValue = series.reduce((highest, entry) => {
        for (const point of points) {
          const value = Number(point[entry.key] ?? 0)
          if (value > highest) highest = value
        }
        return highest
      }, 0)
      const scale = analyticsScale(maxValue)
      const xAt = (index) => (count <= 1
        ? padLeft + plotW / 2
        : padLeft + (index / (count - 1)) * plotW)
      const yAt = (value) => padTop + (1 - value / scale.top) * plotH
      const onMove = (event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        if (rect.width <= 0 || count === 0) return
        const relative = ((event.clientX - rect.left) / rect.width) * width
        const index = count <= 1
          ? 0
          : Math.max(0, Math.min(count - 1, Math.round(((relative - padLeft) / plotW) * (count - 1))))
        if (hover !== index) setHover(index)
      }
      const tickIndexes = count <= 1
        ? [0]
        : [...new Set([0, Math.floor((count - 1) / 2), count - 1])]
      const empty = maxValue === 0
      const hovered = hover === null || hover < 0 || hover >= count ? null : points[hover]
      const tooltipLeft = hover === null ? 0 : Math.max(4, Math.min(72, (xAt(hover) / width) * 100))
      return h('section', {
        className: 'wb-section wb-analytics-card',
        'data-testid': `analytics-card-${testKey}`,
      }, [
        h('header', { key: 'head', className: 'wb-analytics-card-head' }, [
          h('div', { key: 'titles' }, [
            h('h2', { key: 'title', className: 'wb-analytics-card-title' }, title),
            h('p', { key: 'lead', className: 'wb-muted wb-small' }, lead),
          ]),
          h('div', { key: 'legend', className: 'wb-analytics-legend' },
            series.map((entry, index) => h('span', {
              key: entry.key, className: 'wb-analytics-legend-item',
            }, [
              h('span', {
                key: 'swatch',
                className: `wb-analytics-swatch wb-analytics-swatch-${index + 1}`,
                'aria-hidden': 'true',
              }),
              entry.label,
            ]))),
        ]),
        empty
          ? h('p', { key: 'empty', className: 'wb-muted wb-analytics-empty', 'data-testid': `analytics-empty-${testKey}` },
            t('analyticsNoData'))
          : h('div', {
            key: 'plot',
            className: 'wb-analytics-plot',
            onMouseMove: onMove,
            onMouseLeave: () => setHover(null),
          }, [
            h('svg', {
              key: 'svg',
              viewBox: `0 0 ${width} ${height}`,
              className: 'wb-analytics-svg',
              role: 'img',
              'aria-label': title,
              preserveAspectRatio: 'none',
            }, [
              ...scale.ticks.map((value) => h('g', { key: `grid-${value}` }, [
                h('line', {
                  key: 'line',
                  x1: padLeft, x2: width - padRight,
                  y1: yAt(value), y2: yAt(value),
                  className: 'wb-analytics-grid',
                }),
                h('text', {
                  key: 'label',
                  x: padLeft - 6, y: yAt(value) + 3.5,
                  textAnchor: 'end',
                  className: 'wb-analytics-tick',
                }, String(value)),
              ])),
              ...tickIndexes.map((index) => h('text', {
                key: `x-${index}`,
                x: xAt(index),
                y: height - 7,
                textAnchor: index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle',
                className: 'wb-analytics-tick',
              }, String(points[index]?.date ?? '').slice(5))),
              hover === null || hovered === null ? null : h('line', {
                key: 'crosshair',
                x1: xAt(hover), x2: xAt(hover),
                y1: padTop, y2: padTop + plotH,
                className: 'wb-analytics-crosshair',
              }),
              ...series.map((entry, index) => {
                const d = points.map((point, pointIndex) =>
                  `${pointIndex === 0 ? 'M' : 'L'}${xAt(pointIndex).toFixed(1)},${yAt(Number(point[entry.key] ?? 0)).toFixed(1)}`)
                  .join(' ')
                return h('path', {
                  key: `line-${entry.key}`,
                  d,
                  fill: 'none',
                  className: `wb-analytics-line wb-analytics-${index + 1}`,
                  strokeWidth: 2,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round',
                })
              }),
              hover === null || hovered === null ? null : series.map((entry, index) => h('circle', {
                key: `hover-${entry.key}`,
                cx: xAt(hover),
                cy: yAt(Number(hovered[entry.key] ?? 0)),
                r: 4,
                className: `wb-analytics-dot wb-analytics-fill-${index + 1}`,
              })),
              ...(count === 0 ? [] : series.map((entry, index) => h('circle', {
                key: `end-${entry.key}`,
                cx: xAt(count - 1),
                cy: yAt(Number(points[count - 1][entry.key] ?? 0)),
                r: 4,
                className: `wb-analytics-dot wb-analytics-fill-${index + 1}`,
              }))),
            ]),
            hovered === null ? null : h('div', {
              key: 'tooltip',
              className: 'wb-analytics-tooltip',
              'data-testid': `analytics-tooltip-${testKey}`,
              style: { left: `${tooltipLeft}%` },
              role: 'status',
            }, [
              h('div', { key: 'date', className: 'wb-analytics-tooltip-date' }, hovered.date),
              ...series.map((entry, index) => h('div', { key: entry.key, className: 'wb-analytics-tooltip-row' }, [
                h('span', {
                  key: 'swatch',
                  className: `wb-analytics-swatch wb-analytics-swatch-${index + 1}`,
                  'aria-hidden': 'true',
                }),
                h('span', { key: 'label' }, entry.label),
                h('strong', { key: 'value' }, String(hovered[entry.key] ?? 0)),
              ])),
            ]),
          ]),
        h('details', {
          key: 'table',
          className: 'wb-analytics-table-details',
          'data-testid': `analytics-table-${testKey}`,
        }, [
          h('summary', { key: 'summary', className: 'wb-small' }, t('analyticsTableView')),
          h('div', { key: 'wrap', className: 'wb-analytics-table-wrap' },
            h('table', { key: 'table', className: 'wb-analytics-table' }, [
              h('thead', { key: 'head' }, h('tr', { key: 'row' }, [
                h('th', { key: 'date', scope: 'col' }, t('analyticsDate')),
                ...series.map((entry) => h('th', { key: entry.key, scope: 'col' }, entry.label)),
              ])),
              h('tbody', { key: 'body' },
                points.map((point) => h('tr', { key: point.date }, [
                  h('td', { key: 'date' }, point.date),
                  ...series.map((entry) => h('td', { key: entry.key }, String(point[entry.key] ?? 0))),
                ]))),
            ])),
        ]),
      ])
    }

    function AnalyticsPage({ t }) {
      const [days, setDays] = React.useState(14)
      const [state, setState] = React.useState({ data: null, error: null, loaded: false, refreshing: false })
      const ticketRef = React.useRef(0)

      const load = React.useCallback(async () => {
        const ticket = ticketRef.current + 1
        ticketRef.current = ticket
        setState((previous) => ({ ...previous, error: null, refreshing: true }))
        try {
          const data = await queries.analytics(days)
          if (ticketRef.current !== ticket) return
          setState({ data, error: null, loaded: true, refreshing: false })
        } catch (error) {
          if (ticketRef.current !== ticket) return
          setState((previous) => ({ ...previous, error, loaded: true, refreshing: false }))
        }
      }, [days])

      React.useEffect(() => { load() }, [load])

      const data = state.data
      const summary = data?.summary ?? null
      const tiles = summary === null ? [] : [
        {
          key: 'open', label: t('analyticsOpenTasks'), value: String(summary.openTasks), sub: '',
        },
        {
          key: 'completed', label: t('analyticsCompletedTasks'), value: String(summary.completedTasks),
          sub: fmt(t('analyticsCreatedTasks'), { count: summary.createdTasks }),
        },
        {
          key: 'cycle', label: t('analyticsAvgCycle'),
          value: analyticsNumber(summary.avgCycleHours, summary.avgCycleHours === null ? '' : ` ${t('analyticsHoursUnit')}`),
          sub: '',
        },
        {
          key: 'runs', label: t('analyticsRunSuccess'), value: analyticsPercent(summary.runSuccessRate),
          sub: fmt(t('analyticsRunVerdicts'), {
            completed: summary.runsCompleted, failed: summary.runsFailed,
          }),
        },
        {
          key: 'assignments', label: t('analyticsAssignments'),
          value: String(summary.assignmentsCompleted + summary.assignmentsFailed),
          sub: fmt(t('analyticsAssignmentVerdicts'), {
            completed: summary.assignmentsCompleted, failed: summary.assignmentsFailed,
          }),
        },
      ]
      const roles = data?.roles ?? []
      const taskSeries = [
        { key: 'tasksCreated', label: t('analyticsSeriesCreated') },
        { key: 'tasksCompleted', label: t('analyticsSeriesCompleted') },
      ]
      const runSeries = [
        { key: 'runsCompleted', label: t('analyticsSeriesCompleted') },
        { key: 'runsFailed', label: t('analyticsSeriesFailed') },
      ]

      return h('div', {
        className: 'wb-page wb-analytics-page', 'data-testid': 'analytics-page',
      }, [
        h('div', { key: 'head', className: 'wb-analytics-head' }, [
          h('div', { key: 'titles' }, [
            h('h1', { key: 'title', className: 'wb-page-title' }, t('analyticsTitle')),
            h('p', { key: 'lead', className: 'wb-muted' }, t('analyticsLead')),
          ]),
          h('div', { key: 'controls', className: 'wb-analytics-controls' }, [
            h('div', { key: 'range', className: 'wb-analytics-range', role: 'group', 'aria-label': t('analyticsRange') },
              ANALYTICS_RANGES.map((value) => h('button', {
                key: value,
                type: 'button',
                className: `wb-btn wb-btn-small${days === value ? ' wb-btn-on' : ''}`,
                'aria-pressed': days === value ? 'true' : 'false',
                'data-testid': `analytics-range-${value}`,
                onClick: () => setDays(value),
              }, fmt(t('analyticsDays'), { days: value })))),
            h('button', {
              key: 'refresh', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'analytics-refresh', disabled: state.refreshing,
              onClick: load,
            }, state.refreshing ? t('refreshing') : t('refresh')),
          ]),
        ]),
        state.error !== null && data === null
          ? h('div', { key: 'error', className: 'wb-error-panel', 'data-testid': 'analytics-error' }, [
              h('h2', { key: 'title' }, t('analyticsError')),
              h('p', { key: 'detail', className: 'wb-muted wb-small' },
                String(state.error?.message ?? state.error)),
              h('button', {
                key: 'retry', type: 'button', className: 'wb-btn', onClick: load,
              }, t('retry')),
            ])
          : !state.loaded
            ? h('p', { key: 'loading', className: 'wb-muted', role: 'status' }, t('loading'))
            : [
                state.error === null ? null : h('p', {
                  key: 'stale', className: 'wb-notice', 'data-tone': 'error', role: 'status',
                }, errorTitle(state.error, t)),
                h('div', { key: 'tiles', className: 'wb-analytics-tiles', 'data-testid': 'analytics-tiles' },
                  tiles.map((tile) => h('div', {
                    key: tile.key, className: 'wb-analytics-tile', 'data-testid': `analytics-tile-${tile.key}`,
                  }, [
                    h('span', { key: 'label', className: 'wb-analytics-tile-label' }, tile.label),
                    h('strong', { key: 'value', className: 'wb-analytics-tile-value' }, tile.value),
                    tile.sub === '' ? null : h('span', { key: 'sub', className: 'wb-muted wb-small' }, tile.sub),
                  ]))),
                h('div', { key: 'charts', className: 'wb-analytics-charts' }, [
                  h(TrendChart, {
                    key: 'tasks',
                    testKey: 'tasks',
                    title: t('analyticsTasksTrend'),
                    lead: t('analyticsTasksTrendLead'),
                    points: data.series ?? [],
                    series: taskSeries,
                    t,
                  }),
                  h(TrendChart, {
                    key: 'runs',
                    testKey: 'runs',
                    title: t('analyticsRunsTrend'),
                    lead: t('analyticsRunsTrendLead'),
                    points: data.series ?? [],
                    series: runSeries,
                    t,
                  }),
                ]),
                h('section', {
                  key: 'roles', className: 'wb-section wb-analytics-roles',
                  'data-testid': 'analytics-roles',
                }, [
                  h('h2', { key: 'title', className: 'wb-analytics-card-title' }, t('analyticsRoles')),
                  roles.length === 0
                    ? h('p', { key: 'empty', className: 'wb-muted' }, t('analyticsRolesEmpty'))
                    : h('div', { key: 'wrap', className: 'wb-analytics-table-wrap' },
                      h('table', { key: 'table', className: 'wb-analytics-table' }, [
                        h('thead', { key: 'head' }, h('tr', { key: 'row' }, [
                          h('th', { key: 'role', scope: 'col' }, t('analyticsRole')),
                          h('th', { key: 'done', scope: 'col' }, t('analyticsRoleCompleted')),
                          h('th', { key: 'failed', scope: 'col' }, t('analyticsRoleFailed')),
                          h('th', { key: 'rate', scope: 'col' }, t('analyticsRoleSuccess')),
                          h('th', { key: 'avg', scope: 'col' }, t('analyticsRoleAvg')),
                        ])),
                        h('tbody', { key: 'body' }, roles.map((role) => h('tr', {
                          key: role.profile, 'data-testid': `analytics-role-${role.profile}`,
                        }, [
                          h('td', { key: 'role' }, roleLabel(role.profile, t)),
                          h('td', { key: 'done' }, String(role.completed)),
                          h('td', { key: 'failed' }, String(role.failed)),
                          h('td', { key: 'rate' }, analyticsPercent(role.successRate)),
                          h('td', { key: 'avg' }, role.avgMinutes === null
                            ? '—'
                            : fmt(t('analyticsMinutes'), { value: role.avgMinutes })),
                        ]))),
                      ])),
                ]),
              ],
      ])
    }
