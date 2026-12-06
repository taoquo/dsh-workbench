    const inject = ['slots', 'locale']

    function apply(ctx) {
      const hostT = ctx.locale.bind(NS)
      // Every string in the panel goes through this wrapper, so the pin above
      // takes effect everywhere, including the sidebar label and date formats.
      const t = (key, ...rest) => {
        const pinned = localePreference()
        if (pinned === 'auto') return hostT(key, ...rest)
        const dict = pinned === 'zh' ? zh : en
        return dict[key] ?? hostT(key, ...rest)
      }
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workbench: dictionaries')

      ctx.effect(() => {
        const style = document.createElement('style')
        style.id = 'dsh-workbench-styles'
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'workbench: styles')

      // Bind the active locale into the page without passing ctx through props.
      ctx.effect(() => {
        localeRef = (key) => t(String(key))
        return () => { localeRef = fallbackT }
      }, 'workbench: locale binding')

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, WorkbenchPage))

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 5,
        label: () => t('panel'),
        locale: NS,
      }, WorkbenchGlyph))
    }

    return { inject, apply }
  },
})
