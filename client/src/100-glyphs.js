    /** Five role cards that differ only in two words of text read as one wall.
     *  Each role gets a 15px line glyph in the panel's own stroke weight
     *  (1.3 / 16 grid, same as WorkbenchGlyph) so the card has an anchor the
     *  eye can find again without reading. */
    function RoleGlyph({ profile, size }) {
      const s = size ?? 15
      const shapes = {
        engineer: [
          h('path', { key: 'a', d: 'M6 5.4 3.4 8 6 10.6' }),
          h('path', { key: 'b', d: 'M10 5.4 12.6 8 10 10.6' }),
        ],
        writer: [
          h('path', { key: 'a', d: 'M4 12l.7-2.6 5.6-5.6a1.3 1.3 0 0 1 1.9 0l.9.9a1.3 1.3 0 0 1 0 1.9L7.5 12.2z' }),
          h('path', { key: 'b', d: 'M9.6 4.5l1.9 1.9' }),
        ],
        analyst: [h('path', { key: 'a', d: 'M4 12V8.4M8 12V4.8M12 12V6.8' })],
        researcher: [
          h('circle', { key: 'a', cx: 7.2, cy: 7.2, r: 3.6 }),
          h('path', { key: 'b', d: 'M9.9 9.9l2.7 2.7' }),
        ],
        release_manager: [
          h('path', { key: 'a', d: 'M3.6 6.2 8 3.8l4.4 2.4v3.6L8 12.2 3.6 9.8z' }),
          h('path', { key: 'b', d: 'M3.6 6.2 8 8.6l4.4-2.4M8 8.6v3.6' }),
        ],
      }
      // The roster names this profile `release-manager` while the copy key is
      // `release_manager`; normalising here keeps both spellings on one glyph.
      const shape = shapes[String(profile).replace(/-/g, '_')]
        ?? [h('circle', { key: 'a', cx: 8, cy: 8, r: 2.6 })]
      return h('svg', {
        viewBox: '0 0 16 16', width: s, height: s, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false',
      }, shape)
    }

    function WorkbenchGlyph({ size, active }) {
      const s = size ?? 16
      return h('svg', {
        viewBox: '0 0 16 16', width: s, height: s, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.35,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { opacity: active === false ? 0.85 : 1 },
      },
      h('rect', { x: 2, y: 2, width: 12, height: 12, rx: 3 }),
      h('path', { d: 'M4.8 6.2h6.4M4.8 8.6h6.4M4.8 11h3.6' }))
    }

