    // The view the panel shows lives in the URL fragment (#wb/...). The host
    // owns the path and query — its token rides there — so only the fragment
    // is the workbench's. It survives a reload and a bookmark, and makes the
    // browser's back and forward buttons walk the views the reader visited.
    // Filters, sort and scroll stay out: they are working state, not a place.
    const VIEW_TABS = Object.freeze(['focus', 'work', 'projects', 'team', 'library', 'activity', 'analytics', 'settings'])
    const VIEW_WORK_MODES = Object.freeze(['board', 'list', 'map'])

    function encodeViewState({ tab, selectedId = null, openProjectId = null, workView = 'board' } = {}) {
      const segment = (value) => encodeURIComponent(String(value))
      const hasId = (value) => value !== null && value !== undefined && value !== ''
      if (tab === 'work' && hasId(selectedId)) return `#wb/task/${segment(selectedId)}`
      if (tab === 'work') {
        const mode = VIEW_WORK_MODES.includes(workView) ? workView : 'board'
        return mode === 'board' ? '#wb/work' : `#wb/work/${mode}`
      }
      if (tab === 'projects') return hasId(openProjectId) ? `#wb/project/${segment(openProjectId)}` : '#wb/projects'
      return VIEW_TABS.includes(tab) ? `#wb/${tab}` : '#wb/focus'
    }

    function decodeViewState(hash) {
      if (typeof hash !== 'string') return null
      const raw = hash.startsWith('#') ? hash.slice(1) : hash
      if (!raw.startsWith('wb/')) return null
      let parts
      try {
        parts = raw.slice(3).split('/').filter(Boolean).map(decodeURIComponent)
      } catch {
        return null
      }
      if (parts.length === 0 || parts.length > 2) return null
      const [head, value] = parts
      if (head === 'task' && parts.length === 2) return { tab: 'work', selectedId: value }
      if (head === 'work') {
        if (parts.length === 1) return { tab: 'work', workView: 'board', selectedId: null }
        if (parts.length === 2 && VIEW_WORK_MODES.includes(value)) return { tab: 'work', workView: value, selectedId: null }
        return null
      }
      if (head === 'project' && parts.length === 2) return { tab: 'projects', openProjectId: value }
      if (head === 'projects' && parts.length === 1) return { tab: 'projects', openProjectId: null }
      if (parts.length === 1 && head !== 'work' && head !== 'projects' && VIEW_TABS.includes(head)) return { tab: head }
      return null
    }
