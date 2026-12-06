    // ── presentation helpers ───────────────────────────────────────────────

    function StatusPill({ status }) {
      return h('span', {
        className: `wb-pill wb-status-${status}`,
        'data-status': status,
      }, localeRef(`status_${status}`))
    }

    function PriorityTag({ priority }) {
      return h('span', {
        className: `wb-priority wb-priority-${priority}`,
        'data-priority': priority,
      }, localeRef(`priority_${priority}`))
    }

    // The panel follows the host editor's language by default. A reader whose
    // editor is English but who works in Chinese (or the reverse) can pin the
    // language here; `auto` keeps following the host.
