    const CSS = `
      /* The panel is styled from the host's own design tokens (--dsw-*): the
         surfaces, labels, hairlines, brand fill, state hues and focus ring are
         DSH's, so light and dark come from the host rather than from a palette
         of the panel's own. The --wb-* names below are the panel's vocabulary,
         kept so the rules that follow read the same; every one is an alias. The
         second value in each var() is a light fallback for a host that ships no
         theme plugin.
         The default 跟随系统 inherits whatever the host resolved. A reader who
         pins 浅色 / 深色 in the panel's settings re-declares the host tokens the
         panel reads on .wb-root itself; those two blocks sit at the end. */
      .wb-root { --wb-canvas:var(--dsw-alias-bg-base,#ffffff);
        --wb-surface:var(--dsw-alias-bg-layer-1,#ffffff);
        --wb-surface-2:var(--dsw-alias-bg-module-platform,#f5f6f7);
        --wb-ink:var(--dsw-alias-label-primary,#0f1115);
        --wb-ink-soft:var(--dsw-alias-label-secondary,#61666b);
        --wb-ink-faint:var(--dsw-alias-label-tertiary,#81858c);
        --wb-muted-color:var(--dsw-alias-label-tertiary,#81858c);
        --wb-line:var(--dsw-alias-border-l2,rgba(0,0,0,.10));
        --wb-line-strong:var(--dsw-alias-border-l4,rgba(0,0,0,.16));
        /* Hover and pressed fills are the host's interactive tints. */
        --wb-tint:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));
        --wb-tint-strong:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.10));
        /* Cards are framed, not lifted: the host's own cards carry a hairline
           and no shadow, so the two shadow tokens the panel still names are
           empty. */
        --wb-shadow-sm:none; --wb-shadow-md:none;
        --wb-radius:var(--dsw-radius-lg,16px); --wb-radius-sm:var(--dsw-radius-sm,8px);
        /* Accent: the host's business blue — active marks, links, focus. */
        --wb-accent:var(--dsw-alias-state-business-primary,#4176e6);
        --wb-accent-soft:color-mix(in srgb, var(--wb-accent) 12%, transparent);
        --wb-accent-strong:var(--wb-accent); --wb-accent-text:var(--dsw-alias-link,#4176e6);
        /* The host's primary button is the brand fill — near-black on light,
           near-white on dark — with the foreground label on it. */
        --wb-primary:var(--dsw-alias-button-primary-fill,#0f1115);
        --wb-primary-hover:var(--dsw-alias-button-primary-hover,#43454a);
        --wb-primary-dimmed:var(--dsw-alias-button-primary-dimmed,#ebeef2);
        --wb-on-primary:var(--dsw-alias-label-primary-foreground,#ffffff);
        /* A pressed toggle is the host's ghost-active state: a filled segment
           inside a hairline, not a tinted accent. */
        --wb-toggle-on:var(--dsw-alias-button-ghost-active-fill,#e9ecf2);
        --wb-toggle-on-stroke:var(--dsw-alias-button-ghost-active-border,#979da6);
        /* Status hues are the host's five state colours plus its neutrals:
           blue for the machine's turn (ready, in progress), violet for waiting
           in line and for review, amber for a question only a person can
           answer, red for blocked, green for done. Green and amber are mixed
           toward the primary label so small pill text keeps its contrast in
           both palettes. Every pill still carries its label, so colour is
           never the only signal. */
        --wb-st-draft:var(--dsw-alias-label-secondary,#61666b);
        --wb-st-ready:var(--dsw-alias-state-business-primary,#4176e6);
        --wb-st-queued:var(--dsw-alias-state-done-primary,#7c3aed);
        --wb-st-in_progress:var(--dsw-alias-state-business-primary,#4176e6);
        --wb-st-awaiting_review:var(--dsw-alias-state-done-primary,#7c3aed);
        --wb-st-awaiting_input:color-mix(in srgb, var(--dsw-alias-state-warn-label,#dd8629) 65%, var(--dsw-alias-label-primary,#0f1115));
        --wb-st-blocked:var(--dsw-alias-state-error-primary,#ec1313);
        --wb-st-completed:color-mix(in srgb, var(--dsw-alias-state-success-primary,#22c55e) 55%, var(--dsw-alias-label-primary,#0f1115));
        --wb-st-canceled:var(--dsw-alias-label-tertiary,#81858c);
        --wb-st-archived:var(--dsw-alias-label-tertiary,#81858c);
        --wb-danger:var(--dsw-alias-state-error-primary,#ec1313);
        --wb-ok:color-mix(in srgb, var(--dsw-alias-state-success-primary,#22c55e) 55%, var(--dsw-alias-label-primary,#0f1115));
        --wb-warn:var(--dsw-alias-state-warn-label,#dd8629);
        --wb-warn-tertiary:var(--dsw-alias-state-warn-tertiary,#fef5e7);
        --wb-info-tertiary:var(--dsw-alias-state-business-tertiary,#e4edfd);
        --wb-code-bg:var(--dsw-alias-markdown-code-block,#f9fafb);
        --wb-subtle:var(--dsw-alias-bg-module-platform,#f5f6f7);
        --wb-check:var(--dsw-alias-brand-primary,#0f1115);
        color-scheme:light dark;
        display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden;
        background:var(--wb-canvas); color:var(--wb-ink);
        font-family:var(--dsw-font-family,inherit); font-size:13px; line-height:20px;
        padding-top: var(--dsh-frame-top-clearance, 0px); box-sizing:border-box; }
      /* Scrollbars are the host's own skin (ui-theme's scrollbar.css): a 5px
         thumb in the theme's scrollbar tokens. Declaring scrollbar-width or
         scrollbar-color here would make WebKit drop every ::-webkit-scrollbar
         rule the host ships, so the panel declares neither. */
      /* The header wraps rather than squeezes: on a narrow panel the actions
         move to their own row instead of crushing every label into a column
         of single characters. */
      .wb-header { display:flex; align-items:center; justify-content:space-between; gap:8px 16px;
        flex-wrap:wrap; padding:20px 24px 12px; }
      .wb-brand { display:flex; align-items:center; gap:12px; min-width:0; }
      .wb-mark { display:flex; align-items:center; justify-content:center; width:32px; height:32px;
        flex:none; box-sizing:border-box; border-radius:var(--dsw-radius-md);
        background:var(--wb-surface); border:0.5px solid var(--dsw-alias-border-l3,rgba(0,0,0,.12));
        color:var(--wb-ink-soft); }
      .wb-brand h1 { font-size:20px; font-weight:500; line-height:28px; margin:0; }
      .wb-brand p { margin:0; font-size:13px; line-height:20px; color:var(--wb-ink-soft); }
      .wb-header-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
      .wb-notice { font-size:12px; line-height:18px; color:var(--wb-ink-soft);
        background:var(--wb-tint); padding:4px 9px; border-radius:var(--dsw-radius-sm);
        display:inline-flex; align-items:center; gap:8px; }
      .wb-notice-undo { font:inherit; color:var(--wb-accent-text); }
      .wb-notice[data-tone="error"] { color:var(--wb-st-blocked);
        background:color-mix(in srgb, var(--wb-st-blocked) 9%, transparent); }
      .wb-notice[data-tone="error"] .wb-notice-undo { color:var(--wb-st-blocked); }
      .wb-row-tag { margin-left:6px; vertical-align:middle; font-weight:500; }
      /* The main navigation is the host's segmented tab bar: a tinted track
         with the open tab as a raised segment. The bar hugs its labels and
         scrolls sideways when a narrow panel cannot hold all six. */
      .wb-tabs { display:flex; align-items:stretch; align-self:flex-start; box-sizing:border-box;
        max-width:calc(100% - 48px); margin:0 24px; padding:4px; gap:0;
        border-radius:var(--dsw-radius-lg); background:var(--wb-surface-2);
        overflow-x:auto; scrollbar-width:none; }
      .wb-tabs::-webkit-scrollbar { display:none; }
      .wb-tab-spacer { flex:0 0 8px; }
      .wb-tab-quiet { color:var(--wb-ink-faint); }
      .wb-tab { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center;
        height:34px; padding:0 12px; border:0; border-radius:var(--dsw-radius-md);
        background:transparent; cursor:pointer; white-space:nowrap;
        font-size:14px; line-height:20px; color:var(--wb-ink-soft);
        transition:color .18s ease, background-color .18s ease; }
      .wb-tab:hover { color:var(--wb-ink); }
      .wb-tab-active { color:var(--wb-ink); font-weight:600;
        background:var(--dsw-alias-bg-layer-3,#ffffff);
        box-shadow:inset 0 0 0 0.5px var(--dsw-alias-border-l3,rgba(0,0,0,.12)); }
      .wb-main { flex:1; min-height:0; overflow:auto; padding:20px 24px 36px; }
      /* The scroll region is the one keyboard stop in the panel that is not a
         control (it carries tabIndex 0 so the page can be scrolled without a
         mouse). Left alone it took the browser's own ring — a 2px blue box
         around the entire 1190 × 895 content area, the only blue in a page
         whose focus ring is the accent. Drawn inside its edge, at the same
         weight as every other stop. */
      .wb-main-panel:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:-2px; }
      .wb-stack { display:flex; flex-direction:column; gap:16px; }
      .wb-pad { padding:8px 2px; }
      .wb-cards { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; }
      .wb-card { border:0.5px solid var(--wb-line); border-radius:var(--wb-radius);
        padding:16px 18px; display:flex; flex-direction:column; gap:3px;
        background:var(--wb-surface); box-shadow:var(--wb-shadow-sm); }
      /* Bare 1fr already means minmax(auto,1fr), and that auto floor is the
         column's min-content: one long work title (nowrap, ellipsis) made
         the left column demand its full text width and pushed the right
         column 700px off the page. minmax(0,…) lets the title truncate. */
      /* Two lists of unrelated length share this grid. Stretched to equal
         height, the shorter card ended in a large empty slab (141px on the
         focus page, two rows beside four), which reads as content that failed
         to load. Each card now ends with its own content. */
      .wb-columns { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr);
        gap:18px; align-items:start; }
      /* One surface for every framed group: cards, sections and board columns
         previously differed in radius and only some had a background. */
      .wb-section { border:0.5px solid var(--wb-line);
        border-radius:var(--wb-radius); padding:16px 18px;
        background:var(--wb-surface); box-shadow:var(--wb-shadow-sm); }
      .wb-page-title { font-size:20px; font-weight:500; line-height:28px; margin:0; }
      .wb-section .wb-section-heading { font-size:14px; font-weight:600;
        color:var(--wb-ink); margin:16px 0 10px; }
      .wb-section .wb-section-heading:first-child { margin-top:0; }
      /* An h3 inside a section groups facts under one heading; at h2 size and
         weight it read as a second section stacked inside the first. */
      .wb-section h3.wb-section-heading { margin:20px 0 8px; font-size:12px; font-weight:600;
        letter-spacing:0.005em; color:var(--wb-ink-soft); }
      .wb-detail h3, .wb-section h2, .wb-section h3 { font-size:14px; font-weight:600; color:var(--wb-ink); margin:18px 0 8px; }
      .wb-detail h3:first-child, .wb-section h2:first-child, .wb-section h3:first-child { margin-top:0; }
      .wb-section-title { display:flex; align-items:center; justify-content:space-between;
        gap:10px; margin:0 0 8px; }
      .wb-section-title h2 { font-size:14px; font-weight:600; margin:0; }
      /* The same row can hold an h3: the Brief's criteria block keeps the
         room's 13.5px heading, and its default 8px bottom margin would
         stretch the row past the 32px quiet button beside it. */
      .wb-section-title h3 { font-size:14px; font-weight:600; margin:0; }
      /* A path is not part of the title. At 7px it read as one word —
         「原则packs/core/PRINCIPLES.md」 — so it becomes a small monospace chip
         that a reader can tell apart from the heading at a glance. The heading
         and the chip share a group so the row's space-between still pushes the
         section's actions to the right edge. */
      .wb-title-group { display:flex; align-items:center; gap:10px; min-width:0; }
      .wb-section-path { font-weight:400;
        font-family:var(--ds-font-family-code, var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)); font-size:11px;
        padding:1px 6px; border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-sm);
        color:var(--wb-muted-color); letter-spacing:0;
        min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      /* Two quiet actions can share the heading's right edge, but they are two
         actions: their own padding is zero, so the row's gap is the only thing
         between the words — at 2px 「编辑标准 去证据页判定」 read as one phrase. */
      .wb-head-actions { display:flex; align-items:center; gap:14px; flex:none;
        margin-left:auto; }
      /* A long heading in a narrow column takes the whole first line and the
         actions follow right-aligned, rather than the title breaking in two. */
      .wb-section-title:has(> .wb-head-actions) { flex-wrap:wrap; }
      .wb-criteria-editor { display:flex; flex-direction:column; gap:8px; margin:0; }
      /* Every paragraph carries the browser's 1em top and bottom margin. In a
         room card that doubles what the section already provides: a heading's
         8px below became 12, a 10px list gap became 22, and a hint's 12px sat
         on top of the card's 16px padding. Headings already bring 18px above
         and 8px below, so a paragraph only needs its own 8px lead — and
         nothing underneath. Dialogs were given the same treatment in R85. */
      .wb-section > p, .wb-brief-criteria-block > p { margin:8px 0 0; }
      /* A caption that belongs to the list below it, not to the section head. */
      .wb-section > p.wb-section-note { margin:6px 0 8px; }
      .wb-criteria-editor > p { margin:0; }
      .wb-count { display:inline-flex; align-items:center; justify-content:center; min-width:19px;
        height:18px; padding:0 6px; margin-left:7px; border-radius:var(--dsw-radius-sm); vertical-align:middle;
        font-size:11.5px; font-weight:600; letter-spacing:0; font-variant-numeric:tabular-nums;
        color:var(--wb-ink-soft); background:var(--wb-tint); }
      .wb-link { display:inline-flex; align-items:center; border:0; background:transparent;
        padding:2px 6px; min-height:28px; border-radius:var(--dsw-radius-sm); cursor:pointer;
        font-size:12px; font-weight:500; color:var(--wb-ink-soft); }
      .wb-link:hover { color:var(--wb-ink); background:var(--wb-tint); }
      .wb-link:focus-visible { color:var(--wb-ink); }
      /* A heading that opens a panel block does not also carry a lead: the
         panel's 14px gap is the spacing between blocks (R95), and the 16px
         margin on top of it made the verification block start 30 below the
         criteria while every other block sat 14. */
      .wb-detail h4 { font-size:11.5px; font-weight:600; letter-spacing:.07em;
        color:var(--wb-ink-faint); margin:0 0 6px; }
      /* Facts sit in their own quiet inset so they read as reference data
         rather than as a second column of prose. */
      .wb-facts-panel { background:var(--wb-surface-2); border-radius:var(--dsw-radius-md);
        padding:6px 14px; align-self:start; }
      .wb-facts { display:grid; gap:0; margin:0; font-size:13px; }
      .wb-facts > div { display:grid; grid-template-columns:64px 1fr; gap:10px;
        align-items:baseline; padding:7px 0; border-bottom:0.5px solid var(--wb-line); }
      .wb-facts > div:last-child { border-bottom:0; }
      .wb-facts dt { font-size:11.5px; color:var(--wb-ink-faint); letter-spacing:.02em; }
      .wb-facts dd { margin:0; color:var(--wb-ink); }
      /* A role's stages, grouped by the workflow that defines them: eight
         stacked rows (500px of the card left empty) become one line per
         workflow, stage names separated by the same middot used everywhere. */
      .wb-stage-groups { display:grid; grid-template-columns:max-content minmax(0,1fr);
        gap:3px 16px; align-items:baseline; }
      .wb-stage-group-key { font-size:11.5px; color:var(--wb-ink-faint); letter-spacing:.02em; }
      .wb-stage-group-val { color:var(--wb-ink); }
      /* A skill's detail reads as two short paragraphs and two facts — not a
         dump of runtime field names (whenToUse, provider, source). */
      .wb-skill-body { display:flex; flex-direction:column; gap:14px; margin-top:12px;
        max-width:720px; }
      .wb-skill-field h3 { margin:0 0 4px; font-size:11.5px; font-weight:600;
        letter-spacing:.03em; color:var(--wb-ink-faint); }
      .wb-skill-field p { margin:0; font-size:14px; line-height:1.65;
        color:var(--wb-ink-soft); text-wrap:pretty; }
      .wb-skill-facts { max-width:420px; }
      /* The switch and who-may-invoke-it sit above the prose: they are what a
         reader changes here, and the text below explains what they change. */
      .wb-skill-state { margin-top:2px; }
      .wb-skill-invocation { display:flex; flex-wrap:wrap; align-items:center; gap:4px 14px;
        margin:10px 0 0; padding:8px 10px; border:0.5px solid var(--wb-line); border-radius:8px; }
      .wb-skill-invocation legend { padding:0 4px; }
      .wb-skill-scope { display:inline-flex; align-items:center; gap:6px; font-size:13px; cursor:pointer; }
      .wb-skill-scope input { accent-color:var(--wb-check); cursor:pointer; }
      .wb-skill-invocation:disabled .wb-skill-scope { cursor:default; color:var(--wb-ink-faint); }
      .wb-skill-io { margin:0; padding-left:18px; font-size:14px; line-height:1.65; color:var(--wb-ink-soft); }
      .wb-skill-checks { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px; }
      .wb-skill-check { display:flex; align-items:baseline; gap:8px; font-size:13px; }
      .wb-skill-check-mark { width:14px; text-align:center; font-weight:600; }
      .wb-skill-check-ok .wb-skill-check-mark { color:var(--wb-st-completed); }
      .wb-skill-check-failed .wb-skill-check-mark { color:var(--wb-st-blocked); }
      .wb-skill-check-unknown .wb-skill-check-mark { color:var(--wb-ink-faint); }
      .wb-skill-off { margin-left:6px; font-weight:400; }
      .wb-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px; }
      /* A row that is a button element and sets no size takes Chrome's default,
         13.3333px — a size that exists nowhere in this file's scale, between
         the 13px body and the 13.5px section title, and only these four row
         classes were on it. Same reason for .wb-project-card and .wb-card-row. */
      .wb-row { display:flex; align-items:center; gap:8px; width:100%; border:0; background:transparent;
        padding:6px 4px; border-radius:var(--dsw-radius-sm); cursor:pointer; text-align:left; color:inherit;
        font-size:13px; }
      .wb-row:hover { background:var(--wb-tint); }
      .wb-row-static { display:flex; align-items:center; gap:8px; padding:4px; }
      /* A knowledge entry is read, not scanned: title with its kind on one
         line, body and link beneath, action in its own column so a long URL
         never pushes the remove button into the middle of the row. */
      .wb-knowledge-list { gap:0; }
      .wb-knowledge-row { display:grid; grid-template-columns:minmax(0,1fr) auto;
        gap:4px 16px; align-items:start; padding:12px 4px;
        border-bottom:0.5px solid var(--wb-line); }
      .wb-knowledge-row:last-child { border-bottom:0; }
      .wb-knowledge-main { min-width:0; display:flex; flex-direction:column; gap:5px; }
      .wb-knowledge-head { display:flex; align-items:center; gap:8px; min-width:0; }
      .wb-knowledge-title { margin:0; min-width:0; font-size:14px; font-weight:600; color:var(--wb-ink);
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-knowledge-head .wb-tag { flex:none; }
      .wb-knowledge-body { margin:0; max-width:70ch; }
      .wb-knowledge-actions { display:flex; justify-content:flex-end; }
      /* One knowledge row kept a bordered 移除 parked at the far edge, as loud
         as the note it deletes. It reads as text until the row is engaged,
         like the settings rows; the confirm pair stays a button. */
      .wb-knowledge-actions > .wb-btn { border-color:transparent; background:transparent;
        color:var(--wb-ink-soft); }
      .wb-knowledge-row:hover .wb-knowledge-actions > .wb-btn:not(:disabled):not(.wb-btn-danger-solid),
      .wb-knowledge-row:focus-within .wb-knowledge-actions > .wb-btn:not(:disabled):not(.wb-btn-danger-solid) {
        border-color:var(--wb-line-strong); background:var(--wb-surface); color:var(--wb-ink); }
      /* Same strip as the project row: cancel, then the filled-red confirm. */
      .wb-knowledge-confirm { display:flex; align-items:center; gap:6px; }
      .wb-knowledge-confirm:focus { outline:none; }
      .wb-knowledge-confirm:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
        outline-offset:2px; border-radius:var(--dsw-radius-sm); }
      .wb-deliverable-row { gap:12px; padding:8px 4px; border-radius:0;
        border-bottom:0.5px solid var(--wb-line); }
      .wb-list li:last-child .wb-deliverable-row { border-bottom:0; }
      .wb-deliverable-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
      .wb-deliverable-name { font-size:13px; color:var(--wb-ink);
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-deliverable-work { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-deliverable-main .wb-deliverable-meta { overflow:hidden; text-overflow:ellipsis;
        white-space:nowrap; }
      .wb-adapter-name { flex:1; min-width:0; display:flex; flex-direction:column; gap:1px; }
      .wb-adapter-hint { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-outbox-line { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-result { margin:6px 0 0; font-size:12px; line-height:1.5; overflow-wrap:anywhere; }
      /* Nowrap + ellipsis is only honest if the full string stays reachable:
         every .wb-row-title repeats its text in the title attribute. */
      .wb-row-title { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; }
      /* The class carried only a colour, so a bare <p class="wb-muted"> took
         the 16px browser default: one empty state rendered at 16px next to
         13px siblings. It now carries the body size too; .wb-small follows and
         still wins where both are present. */
      .wb-muted { color:var(--wb-muted-color); font-size:13px; }
      .wb-small { font-size:12px; color:var(--wb-muted-color); }
      /* Keep the error colour last: expiry lines pair it with wb-muted/wb-small. */
      .wb-error-text { color:var(--wb-st-blocked); }
      .wb-sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
      .wb-pill { display:inline-flex; align-items:center; padding:2px 8px; border-radius:999px;
        font-size:12px; font-weight:500; line-height:18px;
        white-space:nowrap; background:var(--wb-tint);
        color:var(--wb-ink-soft); }
      /* Status is a column in a list, not a word: pills differ in width (2 vs
         3 characters, Ready vs Awaiting review) and a flex row put every title
         at a different x — 62px apart in English. The slot is as wide as the
         longest status label in the current language; the pill keeps its own
         shape inside it. */
      .wb-status-slot { display:flex; flex:none; min-width:52px; }
      .wb-root:lang(en) .wb-status-slot { min-width:107px; }
      /* The wb-tag class was used in several places but never defined, so
         every tag read as plain body text. One definition, one shape. */
      .wb-tag { display:inline-flex; align-items:center; padding:1px 7px; border-radius:999px;
        font-size:12px; line-height:1.6; white-space:nowrap;
        background:var(--wb-tint); color:var(--wb-ink-soft); }
      .wb-tag-danger { background:color-mix(in srgb, var(--wb-st-blocked) 12%, transparent); color:var(--wb-st-blocked); }
      .wb-tag-ok { background:color-mix(in srgb, var(--wb-st-completed) 12%, transparent);
        color:var(--wb-st-completed); }
      /* Each state's tint is mixed from its own hue, so the palette stays
         legible in both themes without a second set of rgba literals. */
      .wb-status-draft { color:var(--wb-st-draft); background:color-mix(in srgb, var(--wb-st-draft) 10%, transparent); }
      .wb-status-ready { color:var(--wb-st-ready); background:color-mix(in srgb, var(--wb-st-ready) 10%, transparent); }
      .wb-status-queued { color:var(--wb-st-queued); background:color-mix(in srgb, var(--wb-st-queued) 10%, transparent); }
      .wb-status-in_progress { color:var(--wb-st-in_progress); background:color-mix(in srgb, var(--wb-st-in_progress) 11%, transparent); }
      .wb-status-awaiting_review { color:var(--wb-st-awaiting_review); background:color-mix(in srgb, var(--wb-st-awaiting_review) 11%, transparent); }
      .wb-status-awaiting_input { color:var(--wb-st-awaiting_input); background:color-mix(in srgb, var(--wb-st-awaiting_input) 11%, transparent); }
      .wb-status-blocked { color:var(--wb-st-blocked); background:color-mix(in srgb, var(--wb-st-blocked) 10%, transparent); }
      .wb-status-completed { color:var(--wb-st-completed); background:color-mix(in srgb, var(--wb-st-completed) 10%, transparent); }
      .wb-status-canceled { color:var(--wb-st-canceled); background:color-mix(in srgb, var(--wb-st-canceled) 8%, transparent); }
      .wb-status-archived { color:var(--wb-st-archived); background:color-mix(in srgb, var(--wb-st-archived) 8%, transparent); }
      .wb-priority { font-size:12px; text-transform:uppercase; letter-spacing:.04em;
        color:var(--wb-muted-color); }
      .wb-priority-high { color:var(--wb-st-awaiting_input); }
      .wb-priority-urgent { color:var(--wb-st-blocked); font-weight:600; }
      .wb-timeline { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:5px; }
      .wb-timeline li { display:flex; align-items:center; gap:8px; font-size:12px; }
      .wb-timeline .wb-day-divider { display:block; margin:0 0 1px; padding-left:2px;
        font-size:12px; font-weight:600; letter-spacing:.06em;
        color:var(--wb-muted-color); }
      /* The day header opens a group of rows: it takes the space above it
         (where the previous day ended) and gives its own first row back the
         list's normal 5px gap, so a day boundary reads as a break and not as
         a row that happens to be bolder. */
      .wb-timeline li.wb-day-row { margin:7px 0 0; }
      .wb-timeline li.wb-day-row:first-child { margin-top:0; }
      .wb-activity-toggle { margin-top:8px; }
      /* One run's activity stream: the stages' own record of what they did.
         A tool line is one line (the whole text is its tooltip); an assistant
         message is prose, so it wraps and scrolls inside its own box. */
      .wb-stream { margin-top:8px; }
      .wb-stream-head { display:flex; align-items:center; gap:8px; }
      .wb-stream-live { display:inline-flex; align-items:center; gap:5px; font-size:12px;
        color:var(--wb-st-completed); }
      .wb-stream-live::before { content:""; width:6px; height:6px; border-radius:50%;
        background:currentColor; animation:wb-stream-pulse 1.6s ease-in-out infinite; }
      @keyframes wb-stream-pulse { 0%,100% { opacity:1; } 50% { opacity:.25; } }
      @media (prefers-reduced-motion: reduce) { .wb-stream-live::before { animation:none; } }
      .wb-stream-list { margin-top:6px; }
      .wb-stream-list li { align-items:flex-start; }
      .wb-stream-list .wb-dot { margin-top:6px; flex:none; }
      .wb-stream-group { margin:8px 0 2px; font-size:12px; font-weight:600; letter-spacing:.04em;
        color:var(--wb-muted-color); }
      .wb-stream-list li.wb-stream-group:first-child { margin-top:0; }
      .wb-stream-text { flex:1; min-width:0; font-size:13px; white-space:pre-wrap;
        overflow-wrap:anywhere; }
      .wb-stream-assistant .wb-stream-text { max-height:9em; overflow:auto; }
      .wb-stream-tool .wb-stream-text, .wb-stream-script .wb-stream-text {
        white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .wb-stream-row[data-tone="error"] .wb-dot { background:var(--wb-st-blocked); }
      .wb-stream-row[data-tone="human"] .wb-dot { background:var(--wb-st-awaiting_input); }
      /* Attachments: the files a person handed the task, listed beside the brief
         they explain. The name is the row's subject, the buttons its actions. */
      .wb-attachments { list-style:none; margin:8px 0 0; padding:0; display:flex; flex-direction:column; gap:8px; }
      .wb-attachment-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-attachment-head h3 { margin:0; flex:1; min-width:0; }
      .wb-attachment-head .wb-row-title { flex:1; min-width:0; }
      .wb-attachment-text { margin:6px 0 0; padding:8px 10px; max-height:18em; overflow:auto; font-size:12px;
        line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; border-radius:var(--dsw-radius-sm);
        background:var(--wb-code-bg); }
      .wb-attachment-image { display:block; max-width:100%; max-height:24em; margin-top:6px; border-radius:var(--dsw-radius-sm); }
      .wb-attach-picker { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-attach-list { list-style:none; margin:6px 0 0; padding:0; display:flex; flex-direction:column; gap:4px; }
      .wb-attach-item { display:flex; align-items:center; gap:8px; font-size:13px; }
      /* Source connectors: external references attached to a task. */
      .wb-source-form { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin-top:8px; }
      .wb-source-form .wb-input { flex:1 1 140px; min-width:0; }
      .wb-source-form .wb-source-connector { flex:0 0 116px; }
      .wb-source-list, .wb-sources { list-style:none; margin:8px 0 0; padding:0;
        display:flex; flex-direction:column; gap:8px; }
      .wb-source-item, .wb-source-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:13px; }
      .wb-source-row { align-items:flex-start; }
      .wb-source-body { flex:1 1 200px; min-width:0; display:flex; flex-direction:column; gap:2px; }
      .wb-source-pill { flex:0 0 auto; padding:1px 7px; border-radius:999px; font-size:11px;
        color:var(--wb-muted); border:0.5px solid var(--wb-line); background:var(--wb-surface); }
      .wb-source-link { text-decoration:underline; overflow-wrap:anywhere; }
      .wb-source-uri { overflow-wrap:anywhere; }
      .wb-stream-row[data-tone="tool"] .wb-dot { background:var(--wb-muted-color); }
      .wb-stream-row[data-tone="system"] .wb-dot { background:transparent; box-sizing:border-box;
        border:1px solid var(--wb-muted-color); }
      .wb-timeline li.wb-verification { align-items:flex-start; }
      /* The feed is the same sentence as a verification record — dot, what
         happened, when — and the two room tabs sat one size apart (12 here,
         13 there). What happened is what you came to read, so it takes the
         body size; the timestamp stays muted. */
      .wb-timeline.wb-activity-feed li { font-size:13px; }
      .wb-verification-body { flex:1; min-width:0; display:flex; flex-direction:column; gap:1px; }
      /* The record is the sentence being kept: criterion, verdict and who
         gave it. It sat at the timeline's 12px — a size below the criteria on
         the same page (13), so the proof read as its footnote. */
      .wb-verification-body .wb-event-text { flex:none; font-size:13px; }
      /* Top-aligned rows put the 5px dot on the line's top edge, where it read
         as a superscript; 7px is the centre of the first 19px line. */
      .wb-timeline li.wb-verification .wb-dot { margin-top:7px; }
      /* Outcome at a glance: the record dot carries the same verdict colour
         as the criteria pills above it, and the sentence's verdict word is
         weighted so a scan down the column finds the failures first. */
      .wb-timeline li.wb-verification[data-state="passed"] .wb-dot { background:var(--wb-st-completed); }
      .wb-timeline li.wb-verification[data-state="failed"] .wb-dot { background:var(--wb-st-blocked); }
      .wb-timeline li.wb-verification[data-state="pending"] .wb-dot,
      .wb-timeline li.wb-verification[data-state="inconclusive"] .wb-dot {
        background:var(--wb-st-awaiting_input); }
      .wb-verdict { font-weight:600; }
      .wb-verdict[data-status="passed"] { color:var(--wb-st-completed); }
      .wb-verdict[data-status="failed"] { color:var(--wb-st-blocked); }
      .wb-verdict[data-status="pending"],
      .wb-verdict[data-status="inconclusive"] { color:var(--wb-st-awaiting_input); }
      /* Two records of the same criterion run together at the list's 5px gap;
         one hairline of air separates a new verdict from the one above it. */
      .wb-timeline li.wb-verification + li.wb-verification { margin-top:3px; }
      /* The activity feed mixes status moves, runs and verdicts. A tone on the
         row lets the dot say which of those it is; narration stays grey. */
      .wb-timeline li[data-tone="passed"] .wb-dot { background:var(--wb-st-completed); }
      .wb-timeline li[data-tone="failed"] .wb-dot { background:var(--wb-st-blocked); }
      .wb-timeline li[data-tone="pending"] .wb-dot { background:var(--wb-st-awaiting_input); }
      .wb-verification-note, .wb-evidence { font-size:12px; line-height:1.45;
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      /* An underlined word inside a one-line record, not a button: padding it
         for a bigger target measured 122 × 29 and the parent's overflow:hidden
         kept hit-testing at the original 17px, so the padding bought nothing
         and clipped its own hover. It stays an inline link. */
      .wb-evidence-link { border:0; background:transparent; padding:0; font:inherit;
        color:inherit; text-decoration:underline; cursor:pointer; }
      .wb-dot { width:5px; height:5px; border-radius:50%; background:var(--wb-ink-faint); flex:none; }
      .wb-event-text { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-toolbar { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:8px; }
      /* "30 items hidden" is a standing fact about the board, not another
         control: parked after the last button it landed mid-row at a width
         that looked like it had been cut off. It belongs on the right edge. */
      .wb-toolbar > [data-testid="board-hidden-count"] { margin-left:auto;
        align-self:center; white-space:nowrap; }
      /* The count is a door, not a caption: it reads as a quiet link and the
         chevron is what says it can be pressed. */
      .wb-board-hidden { padding:0; }
      .wb-board-hidden-go { margin-left:4px; color:var(--wb-ink-faint); }
      .wb-board-hidden:hover .wb-board-hidden-go { color:var(--wb-accent-text); }
      /* The list's scope note: what is on screen, and the way back. */
      .wb-list-scope { display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px;
        margin:0 0 10px; padding:8px 10px; border-radius:var(--dsw-radius-sm); background:var(--wb-tint); }
      .wb-list-scope:focus { outline:none; }
      .wb-list-scope:focus-visible { box-shadow:0 0 0 var(--dsw-focus-ring-width,2px) var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); }
      /* The way out of the scope is the only action in the strip, and in the
         muted link ink it read as a continuation of the sentence beside it.
         Accent ink plus a right-hand position make it a target. */
      .wb-list-scope .wb-link { margin-left:auto; color:var(--wb-accent-text);
        text-decoration:underline; text-underline-offset:2px; }
      .wb-list-scope .wb-link:hover { color:var(--wb-accent-text); background:transparent; }
      /* On a phone the sentence is too long to share the button row, so it used
         to take a row of its own — 26px of a 390 screen spent saying nothing
         the count does not. The short form fits beside 需要你处理 and 视图设置;
         both forms are rendered and the narrower one is shown below 560. */
      .wb-hidden-short { display:none; }
      .wb-toolbar-more { display:flex; flex-wrap:wrap; gap:8px; align-items:center;
        flex:1 1 100%; padding:8px 10px; border:0.5px solid var(--wb-line);
        border-radius:var(--dsw-radius-md); background:var(--wb-surface); }
      /* Three filters do not need to fill a 1100px row; a fixed width keeps
         them grouped and leaves the row readable instead of stretched. */
      .wb-toolbar > .wb-select, .wb-toolbar-more > .wb-select {
        flex:0 1 190px; min-width:150px; }
      /* A 260px basis is what keeps the wrap tidy: the search never leaves room
         for just one select, so the two selects always pair on the next line. */
      .wb-search { flex:1 1 260px; min-width:160px; }
      .wb-task-title { font-size:13px; font-weight:500; }
      .wb-detail { display:flex; flex-direction:column; gap:18px; }
      .wb-next-step { display:flex; align-items:flex-start; justify-content:space-between;
        gap:16px; flex-wrap:wrap; padding:14px 16px; border-radius:var(--wb-radius);
        background:var(--wb-info-tertiary);
        border:0.5px solid color-mix(in srgb, var(--wb-accent) 24%, transparent); }
      .wb-next-step-text { min-width:0; flex:1 1 280px; }
      .wb-next-step-title { margin:0 0 3px; font-size:14px; font-weight:600; }
      .wb-next-step-body { margin:0; font-size:13px; line-height:1.55; color:var(--wb-ink-soft);
        max-width:64ch; }
      .wb-next-step-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
      /* The same sentence when there is no move to make: a lead-in bolded
         and the explanation after it, on one line at the page's left edge.
         No tint, no border, no 32px control — it reads as the room's own
         voice instead of a system banner. */
      .wb-next-step-line { display:flex; align-items:baseline; flex-wrap:wrap;
        gap:2px 8px; margin:0; font-size:13px; line-height:1.5;
        color:var(--wb-ink-soft); }
      .wb-next-step-line strong { font-size:13px; font-weight:600; color:var(--wb-ink); }
      .wb-next-step-sep { color:var(--wb-line-strong); }
      .wb-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap; }
      /* Only the room title is a 21px h1; section headings inside the room
         keep the 13.5px scale every other surface uses. */
      .wb-detail-head h1 { font-size:20px; font-weight:500; margin:0 0 6px; line-height:28px; }
      .wb-detail-head h1:focus-visible { outline:none; }
      .wb-meta-row { display:flex; align-items:center; gap:10px; flex-wrap:wrap;
        font-size:12px; color:var(--wb-ink-faint); }
      /* Faint middots separate the facts; the status pill stays first. */
      .wb-meta-row > * + *::before { content:'·'; margin-right:10px;
        color:var(--wb-line-strong); }
      .wb-meta-row .wb-priority-normal { display:none; }
      .wb-meta-row .wb-muted.wb-small { font-size:12px; color:inherit;
        font-variant-numeric:tabular-nums; }
      /* The one line that turns a state into a reason. It sits in the meta
         row, so the middot other facts get would read as a second dot. */
      .wb-waiting-chip { display:inline-flex; align-items:center; gap:6px;
        padding:2px 8px; border:1px solid var(--wb-line); border-radius:999px;
        background:var(--wb-surface); color:var(--wb-ink-soft);
        font-size:12px; line-height:1.6; }
      .wb-meta-row > .wb-waiting-chip::before { content:none; margin:0; }
      .wb-waiting-dot { width:6px; height:6px; border-radius:50%;
        background:var(--wb-accent); flex:none; }
      .wb-waiting-age { color:var(--wb-ink-faint); font-variant-numeric:tabular-nums; }
      .wb-waiting-overdue { border-color:var(--wb-danger); color:var(--wb-danger); }
      .wb-waiting-overdue .wb-waiting-dot { background:currentColor; }
      /* Scope the highlight to <mark>: .wb-mark is also the brand glyph tile. */
      /* The search highlight is the panel's own accent, not the browser's
         default blue: the matched words are the page's single emphasis. */
      mark.wb-mark { background:var(--wb-accent-soft); color:inherit; border-radius:2px; padding:0 1px; }
      .wb-transitions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .wb-transitions .wb-select.wb-status-move { flex:0 0 auto; width:auto;
        min-width:112px; max-width:170px; font-size:12px; min-height:32px;
        color:var(--wb-ink-soft); }
      /* minmax(0,…) for the same reason as .wb-columns: a nowrap row title
         inside one card must truncate, not widen its track past the page. */
      .wb-grid2 { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:16px; }
      .wb-grid3 { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:16px; }
      /* Prerequisites and dependents rarely hold the same number of rows;
         letting each card hug its content beats two half-empty boxes. */
      .wb-dependency-grid { align-items:start; grid-template-columns:minmax(0,1fr) minmax(0,1fr); }
      /* Edge rows read as "prerequisite → dependent"; the pair hugs its text
         and the remove button follows it instead of drifting to the page edge. */
      .wb-edge-legend { margin:2px 0 4px; }
      .wb-edge-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:8px 4px; font-size:13px; }
      .wb-edge-row + .wb-edge-row { border-top:0.5px solid var(--wb-line); }
      .wb-edge-node { min-width:0; max-width:38ch; overflow:hidden; text-overflow:ellipsis;
        white-space:nowrap; }
      .wb-edge-arrow { flex:none; color:var(--wb-ink-faint); }
      .wb-edge-remove { flex:none; margin-left:4px; }
      .wb-dependency-filter { width:100%; margin-bottom:8px; }
      /* One frame for all five room tabs: prose column plus a reference rail,
         so the reading measure does not change when the tab does. */
      .wb-room-layout { display:grid; grid-template-columns:minmax(0,1fr) 300px;
        gap:28px; align-items:start; }
      .wb-room-facts { position:sticky; top:8px; }
      /* Three short values in a 300px rail left 200px of dead space after
         each one, so the rows read as a table that had given up. Label and
         value now sit at the two ends — the shape a reference rail is for. */
      .wb-room-facts .wb-facts dd { text-align:right; }
      .wb-brief-criteria-block { border-top:0.5px solid var(--wb-line);
        padding-top:16px; }
      .wb-brief-criteria-block h3:first-child { margin-top:0; }
      /* The Brief card stacks prose and criteria; the facts live in the room
         rail, so the card itself needs no second column. */
      .wb-brief-card { display:flex; flex-direction:column; gap:18px; }
      .wb-pre { white-space:pre-wrap; font-size:13px; line-height:1.55; margin:0; }
      .wb-bullets { margin:4px 0 0; padding-left:18px; font-size:12px; line-height:1.6; }
      .wb-brief-criteria { list-style:none; margin:0; padding:0;
        display:flex; flex-direction:column; gap:0; }
      .wb-brief-criteria li { display:flex; align-items:center; flex-wrap:wrap; gap:8px;
        padding:10px 2px; border:0; border-bottom:0.5px solid var(--wb-line);
        border-radius:0; }
      .wb-brief-criteria li:last-child { border-bottom:0; }
      /* A 220px basis made a short criterion claim 220px anyway, so on a
         phone the row ran out of width and 「必需」 dropped to a second line
         at the left edge, under a pill still pinned right. The text grows to
         fill whatever the badges leave instead. */
      .wb-brief-criterion-text { flex:1 1 auto; min-width:0; font-size:13px; }
      .wb-criterion-required { font-size:11.5px; color:var(--wb-ink-faint);
        border:0.5px solid var(--wb-line-strong); border-radius:var(--dsw-radius-sm);
        padding:0 5px; line-height:1.7; }
      .wb-criterion-toggle { background:transparent; cursor:pointer; font-family:inherit; }
      .wb-criterion-toggle:hover:not(:disabled) { color:var(--wb-ink-muted); border-color:var(--wb-ink-faint); }
      .wb-criterion-toggle:disabled { cursor:default; opacity:0.6; }
      .wb-restore-pending { display:flex; flex-direction:column; align-items:flex-start; gap:6px;
        padding:8px 10px; border:0.5px solid var(--wb-line-strong); border-radius:var(--dsw-radius-sm); }
      .wb-restore-pending p { margin:0; }
      .wb-pill[data-status="pending"] { color:var(--wb-st-awaiting_input);
        background:color-mix(in srgb, var(--wb-st-awaiting_input) 10%, transparent); }
      .wb-pill[data-status="passed"] { color:var(--wb-st-completed);
        background:color-mix(in srgb, var(--wb-st-completed) 10%, transparent); }
      .wb-pill[data-status="failed"] { color:var(--wb-st-blocked);
        background:color-mix(in srgb, var(--wb-st-blocked) 10%, transparent); }
      .wb-criteria { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:7px; }
      .wb-criteria li { display:flex; flex-direction:column; gap:5px; padding:7px 8px;
        border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-sm); }
      .wb-criterion-main { display:flex; align-items:center; gap:8px; }
      /* The criterion is the sentence being judged, so it is the line's
         largest text — 13px, the same as the same criterion on the Brief tab,
         where it was already 13. It used to be 12 here: one step below the
         bold uppercase chip beside it, so the verdict read first and the
         standard read as its caption. */
      .wb-criterion-text { flex:1; min-width:0; font-size:13px; }
      .wb-criterion-actions { display:flex; gap:6px; align-items:center; }
      /* 30px input beside two 32px buttons read as a narrower row that was
         still loading. One height for the whole action line. */
      .wb-note { flex:1; min-width:120px; min-height:32px; }
      .wb-btn { border:0.5px solid var(--wb-line-strong); background:var(--wb-surface);
        color:var(--wb-ink); padding:0 12px; border-radius:var(--dsw-radius-md); font-size:13px; line-height:20px;
        font-weight:500; cursor:pointer; min-height:32px; white-space:nowrap;
        transition:background-color .12s ease, border-color .12s ease, box-shadow .12s ease; }
      .wb-btn:hover:not(:disabled) { background:var(--wb-tint); }
      .wb-btn:active:not(:disabled) { background:var(--wb-tint-strong); }
      .wb-btn:disabled { opacity:.4; cursor:not-allowed; }
      /* A tinted primary fill under muted text reads as a broken brand button.
         Disabled is its own neutral state, not a faded accent one. */
      /* A disabled primary is the host's dimmed fill, not a faded brand button:
         the label stays readable and the control reads as "not yet". */
      .wb-btn-primary:disabled { opacity:1; background:var(--wb-primary-dimmed);
        border-color:transparent; color:var(--wb-ink-faint); }
      .wb-btn-primary { background:var(--wb-primary); border-color:transparent;
        color:var(--wb-on-primary); }
      .wb-btn-primary:hover:not(:disabled) { background:var(--wb-primary-hover); }
      .wb-btn-small { padding:0 9px; font-size:12px; min-height:32px; }
      /* A navigation step inside prose reads as a link, not as a form control. */
      .wb-btn-quiet { border-color:transparent; background:transparent;
        color:var(--wb-ink-soft); padding-left:0; padding-right:0; }
      .wb-btn-quiet:hover:not(:disabled) { background:transparent; color:var(--wb-ink);
        text-decoration:underline; }
      /* Settings is reference material: cap the measure instead of letting
         short key/value rows run the width of a wide window. The .wb-pad
         gutter is dropped so its title shares the page grid (x=304). */
      .wb-settings { max-width:840px; padding:0; }
      .wb-hint { font-size:12px; color:var(--wb-st-awaiting_input); }
      /* Why 标记为完成 is disabled. It shares the action row with the button,
         so when the row wraps it landed as a bare sentence under the
         controls; a leading dot marks it as a status note. */
      .wb-hint-complete { display:inline-flex; align-items:center; gap:5px;
        max-width:280px; line-height:1.4; }
      .wb-hint-complete::before { content:''; width:5px; height:5px; border-radius:50%;
        background:currentColor; opacity:.7; flex:none; }
      .wb-failed-hint { display:flex; align-items:center; gap:8px; flex-wrap:wrap;
        margin-top:10px; padding:8px 10px; border-radius:var(--dsw-radius-sm);
        background:var(--wb-warn-tertiary);
        border:0.5px solid color-mix(in srgb, var(--wb-warn) 40%, transparent);
        color:var(--wb-ink-soft); font-size:12px; }
      /* The folded count is a control now, not a title: it opens the rest of
         the evidence line in place, and a long list wraps instead of
         ellipsing off the edge. */
      /* The line and its toggle are one row: the paths take what is left and
         ellipsise, the count keeps its 24px box at the row's end. */
      .wb-evidence-row { display:flex; align-items:center; gap:4px; min-width:0; }
      .wb-evidence-row .wb-evidence { flex:1 1 auto; min-width:0; }
      .wb-evidence-row-open { align-items:flex-start; }
      .wb-evidence-more { display:inline-flex; flex:0 0 auto; align-items:center; justify-content:center;
        box-sizing:border-box; min-width:24px; min-height:24px; padding:0 5px;
        margin-left:3px; vertical-align:middle;
        border:0; background:transparent; font:inherit;
        color:var(--wb-muted-color); cursor:pointer; border-radius:var(--dsw-radius-xs); }
      .wb-evidence-more:hover { color:var(--wb-ink); text-decoration:underline; }
      .wb-evidence-more:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:1px; }
      .wb-evidence-open { white-space:normal; overflow:visible; overflow-wrap:anywhere; }
      /* The ring itself is the host's: its :focus-visible rule sets the colour and
         width, and its pointer-modality rule hides the ring for a mouse click.
         The panel only adds the offset, which the host leaves to components. */
      .wb-root button:focus-visible,
      .wb-root [role="button"]:focus-visible { outline-offset:2px; }
      .wb-tab:focus-visible { border-radius:var(--dsw-radius-sm); }
      .wb-input { border:0.5px solid var(--wb-line-strong); border-radius:var(--dsw-radius-md);
        /* Content-box made min-height mean "content plus 15px of padding and
           border": a 40px field measured 55 next to a 40px select. */
        box-sizing:border-box;
        /* The same 32px baseline as every button and select. Left to its
           padding a text field settled at 30 and, sitting in a row of 32s,
           looked one notch smaller than the controls around it. */
        min-height:32px;
        background:var(--dsw-alias-bg-layer-3,#ffffff); color:var(--wb-ink); padding:7px 10px; font-size:13px; line-height:20px;
        font-family:inherit; outline:none; transition:border-color .12s ease, box-shadow .12s ease; }
      .wb-input::placeholder { color:var(--dsw-alias-label-dimmed,#e9ecf2); }
      /* A field takes the host's focus treatment: the border turns business
         blue and thickens by half a pixel; there is no ring around it. */
      .wb-input:focus { border-color:var(--wb-accent);
        box-shadow:inset 0 0 0 0.5px var(--wb-accent); }
      /* The two filter selects share their own line once the search field
         takes a full row, instead of leaving one 130px select stranded. */
      .wb-select { flex:1 1 130px; min-width:120px; color:var(--wb-ink); }
      /* Inside a column field the 130px basis lands on the vertical axis and
         stretches the control. Only the horizontal toolbars want it. */
      .wb-field > .wb-select { flex:0 0 auto; }
      .wb-textarea { resize:vertical; width:100%; box-sizing:border-box; }
      .wb-inline { display:flex; gap:6px; align-items:center; margin-top:8px; }
      .wb-error-panel { max-width:620px; margin:40px auto; padding:18px; border-radius:var(--dsw-radius-md);
        border:0.5px solid color-mix(in srgb, var(--wb-st-blocked) 50%, transparent); }
      .wb-error-panel h2 { font-size:14px; margin:0 0 8px; color:var(--wb-st-blocked); }
      .wb-error-panel p { font-size:12px; margin:4px 0; }
      /* The panel's two exits share one line. Retry is the cheap one and stays
         primary; reload is the one that recovers a host that was restarted
         underneath the page, so it is visible rather than implied. */
      .wb-error-panel .wb-error-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
      /* The sentence and the buttons wrap by themselves rather than at a
         breakpoint: at 320 the body was squeezed to 88px and 「服务内部出错」
         stacked over four lines beside a row of buttons, while at 390 the same
         row was fine in Chinese and cramped in English — the fit depends on the
         language's button widths, not on the viewport. A 200px basis makes the
         body take its own line exactly when the buttons leave it less than
         that, in either language. */
      .wb-banner { display:flex; align-items:flex-start; flex-wrap:wrap; gap:8px; margin:0 0 12px;
        padding:8px 10px; border-radius:var(--dsw-radius-sm);
        border:0.5px solid color-mix(in srgb, var(--wb-st-blocked) 50%, transparent);
        background:var(--wb-tint); }
      /* Two facts about the process itself, above every tab: this page only
         reads (another process owns the store), or the stages run on the
         simulator. */
      .wb-banners { margin:0 0 4px; }
      .wb-banners .wb-banner { margin:0 0 8px; }
      .wb-banner-warn { border-color:color-mix(in srgb, var(--wb-st-awaiting_input) 50%, transparent);
        background:color-mix(in srgb, var(--wb-st-awaiting_input) 8%, var(--wb-surface)); }
      .wb-banner-body { flex:1 1 200px; min-width:0; display:flex; flex-wrap:wrap;
        align-items:baseline; gap:2px 10px; }
      .wb-banner-body strong { color:var(--wb-st-blocked); }
      .wb-banner > .wb-btn { flex:none; }
      /* The buttons are one item, so a narrow banner moves all of them to the
         second line instead of stranding one beside the sentence; the auto
         margin keeps them against the right edge on either line. */
      .wb-banner-actions { display:flex; align-items:center; gap:8px; flex:none;
        margin-left:auto; }
      .wb-outbox-counts { display:flex; flex-wrap:wrap; align-items:baseline; }
      .wb-outbox-count + .wb-outbox-count::before { content:'·'; margin:0 7px;
        color:var(--wb-ink-faint); }
      .wb-outbox-count-bad { color:var(--wb-st-blocked); font-weight:500; }
      /* Under 560 the four counts wrapped — 320 in Chinese, 390 in English —
         and the second line began with the separator: 「· 2 失败」 read like a
         bullet, and the fact pushed down was 失败, the one worth seeing. The
         inline sentence becomes a two-column block there: no separator can
         start a line, and the numbers line up under each other. */
      @media (max-width:560px) {
        .wb-outbox-counts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr));
          gap:2px 14px; align-items:baseline; }
        .wb-outbox-count + .wb-outbox-count::before { content:none; }
      }
      .wb-outbox-actions { display:flex; flex-wrap:wrap; align-items:flex-start;
        gap:6px; margin-top:8px; }
      .wb-outbox-failures { display:flex; flex-direction:column; align-items:flex-start;
        gap:6px; margin-top:0; }
      .wb-outbox-open { flex:1 1 100%; }
      .wb-outbox-failure-list { display:flex; flex-direction:column; gap:5px; width:100%; }
      .wb-outbox-failure-list[hidden] { display:none; }
      .wb-outbox-failure { padding:6px 8px; border-radius:var(--dsw-radius-sm);
        border:0.5px solid var(--wb-line); }
      .wb-outbox-failure-line { display:flex; flex-wrap:wrap; align-items:baseline;
        gap:4px 6px; font-size:12px; }
      .wb-outbox-failure-error { margin:2px 0 0; overflow-wrap:anywhere; white-space:normal; }
      .wb-outbox-failure-actions { margin-top:4px; }
      .wb-outbox-failure-actions .wb-btn { min-width:24px; }
      /* The row is the hover surface, not just its title: highlighting only the
         open button left a tint that stopped halfway across the row. */
      .wb-project-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap;
        padding:0 8px; margin:0 -8px; border-radius:var(--dsw-radius-sm);
        transition:background-color .12s ease; }
      .wb-project-row:hover { background:var(--wb-tint); }
      .wb-project-row > .wb-row { flex:1 1 220px; min-width:0; }
      .wb-project-row > .wb-row:hover { background:transparent; }
      .wb-project-actions { margin-top:0; flex:none; flex-wrap:wrap; }
      .wb-project-actions .wb-btn { min-width:24px; }
      /* Three bordered buttons per row turned a list of two projects into a
         toolbar; they stay quiet until the row is engaged. */
      .wb-project-actions .wb-btn { border-color:transparent; background:transparent;
        color:var(--wb-ink-soft); }
      .wb-project-row:hover .wb-btn:not(:disabled):not(.wb-btn-danger-solid),
      .wb-project-row:focus-within .wb-btn:not(:disabled):not(.wb-btn-danger-solid) {
        border-color:var(--wb-line-strong); background:var(--wb-surface); color:var(--wb-ink); }
      /* Quiet buttons still have to say which one is irreversible: the generic
         rule above paints every label ink, which would have left 删除 looking
         like 归档 until hovered. */
      .wb-project-actions .wb-btn-danger { color:var(--wb-danger); }
      .wb-project-row:hover .wb-btn-danger:not(:disabled),
      .wb-project-row:focus-within .wb-btn-danger:not(:disabled) {
        border-color:color-mix(in srgb, var(--wb-danger) 35%, transparent); color:var(--wb-danger); }
      .wb-project-rename { margin-top:0; flex:1 1 100%; }
      .wb-project-rename-input { flex:1; min-width:120px; }
      /* The confirmation replaces the row's quiet buttons, and it is the one
         moment in this panel where loud is correct: the action is permanent.
         Sentence and buttons are separate boxes so a narrow row wraps the pair
         together instead of dropping 取消 alone onto the next line. */
      .wb-project-confirm { display:flex; align-items:center; flex-wrap:wrap;
        gap:6px 10px; flex:1 1 100%; margin-top:0; }
      .wb-project-confirm:focus { outline:none; }
      .wb-project-confirm:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
        outline-offset:2px; border-radius:var(--dsw-radius-sm); }
      .wb-project-confirm-text { flex:1 1 220px; min-width:0; color:var(--wb-ink-soft); }
      .wb-project-confirm-actions { display:flex; gap:6px; margin-left:auto; flex:none; }
      .wb-project-confirm .wb-btn { min-width:24px; }
      /* One look for every irreversible confirm in the app: cancel/archive/
         delete/remove. The brand fill means "this is the thing to do", and
         these are the opposite, so they take the host's error fill with the
         foreground label, which is white on light and near-black on dark. */
      .wb-btn-danger-solid { background:var(--wb-danger); border-color:transparent; color:var(--wb-on-primary); }
      .wb-btn-danger-solid:hover:not(:disabled) { background:color-mix(in srgb, var(--wb-danger) 88%, var(--wb-ink)); }
      .wb-loading { padding:40px; text-align:center; color:var(--wb-muted-color); }
      /* A still screen with one word in the middle reads as a page that is
         broken, not one that is coming. The blocks carry the shape of what is
         about to fill them; the pulse is slow enough to read as breathing
         rather than as a progress bar, and it stops for reduced motion. */
      .wb-loading-skeleton { padding:6px 0 0; text-align:left; }
      .wb-skeleton { display:flex; flex-direction:column; gap:12px; }
      .wb-skeleton-block { border-radius:var(--dsw-radius-md);
        background:var(--wb-tint);
        animation:wb-skeleton-pulse 1.5s ease-in-out infinite; }
      .wb-skeleton-title { width:min(320px,62%); height:26px; border-radius:var(--dsw-radius-sm); }
      .wb-skeleton-lead { width:min(520px,84%); height:13px; border-radius:var(--dsw-radius-sm); }
      .wb-skeleton-card { height:168px; }
      .wb-skeleton-rows { display:flex; flex-direction:column; gap:11px; }
      .wb-skeleton-row { height:44px; }
      .wb-skeleton-note { margin:14px 0 0; font-size:12px; }
      @keyframes wb-skeleton-pulse { 0%,100% { opacity:.55; } 50% { opacity:1; } }
      @media (prefers-reduced-motion: reduce) {
        .wb-skeleton-block { animation:none; opacity:.8; }
      }
      /* A project row is a place to walk into, not a filter chip: it carries
         what the project is, how much is open, and whether any of it needs you. */
      /* Add-project row closes the shelf: one more hairline row, not a form. */
      .wb-project-create-form { display:flex; flex-direction:column; gap:4px;
        margin-top:4px; border-top:0.5px solid var(--wb-line); padding-top:2px; }
      .wb-project-create { display:flex; align-items:center; gap:6px; padding:0; }
      .wb-project-add-icon { flex:none; width:20px; text-align:center; font-size:15px;
        line-height:1; color:var(--wb-ink-faint); transition:color .12s ease; }
      .wb-project-create:focus-within .wb-project-add-icon { color:var(--wb-accent); }
      .wb-project-create .wb-input { flex:1 1 auto; min-width:0; background:transparent;
        border-color:transparent; padding:7px 8px; font-size:13px; }
      .wb-project-create .wb-input:hover { background:var(--wb-tint); }
      .wb-project-create .wb-input:focus { background:var(--wb-surface); border-color:var(--wb-line-strong); }
      .wb-project-create .wb-btn { flex:none; }
      /* Projects are a shelf of entries, not a stack of cards: hairline rows
         inside the section card, one hover surface. */
      .wb-project-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; }
      .wb-project-card { display:flex; align-items:center; gap:10px; width:100%; text-align:left;
        padding:12px 8px; border-radius:var(--dsw-radius-sm); cursor:pointer; color:inherit; font-size:13px;
        background:transparent; border:0; border-bottom:0.5px solid var(--wb-line); }
      .wb-project-list li:last-child .wb-project-card { border-bottom:0; }
      /* This empty note carried a class with no rule: its title and its body
         ran together as one sentence. Same shape as every other empty state. */
      .wb-empty { display:flex; flex-direction:column; gap:6px; margin:0;
        padding:6px 8px 12px; }
      .wb-empty strong { font-size:14px; color:var(--wb-ink); }
      .wb-empty span { font-size:13px; color:var(--wb-ink-soft); max-width:64ch; }
      .wb-empty > .wb-btn { align-self:flex-start; margin-top:4px; }
      .wb-project-card:hover { background:var(--wb-tint); }
      .wb-project-card:hover .wb-project-chevron { color:var(--wb-ink); transform:translateX(1px); }
      .wb-project-main { display:flex; flex-direction:column; gap:3px; flex:1 1 auto; min-width:0; }
      .wb-project-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-project-title { font-size:14px; font-weight:600; }
      .wb-project-lead { color:var(--wb-ink-soft); font-size:13px;
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-project-meta { display:flex; gap:10px; color:var(--wb-ink-faint); font-size:11.5px; }
      .wb-project-chevron { color:var(--wb-ink-faint); font-size:15px; line-height:1;
        flex:none; transition:color .12s ease, transform .12s ease; }
      .wb-project-attention { background:color-mix(in srgb, var(--wb-st-awaiting_input) 12%, transparent);
        color:var(--wb-st-awaiting_input); font-size:11.5px; }
      /* What a project holds has to be visible from its default shelf. */
      .wb-project-deposits { display:flex; gap:8px; flex-wrap:wrap; margin:2px 0 14px; }
      .wb-deposit { display:inline-flex; align-items:baseline; gap:6px; padding:5px 12px;
        border-radius:999px; cursor:pointer; color:inherit; background:transparent;
        border:0.5px solid var(--wb-line); font-size:13px; line-height:17px; }
      .wb-deposit:hover { background:var(--wb-tint); }
      .wb-deposit-count { font-weight:600; font-variant-numeric:tabular-nums; }
      .wb-deposit-label { color:var(--wb-muted-color); font-size:12px; }
      /* Links run past the card's edge at phone widths; clip instead of
         reflowing the whole row. */
      .wb-knowledge-link { display:block; align-self:flex-start; max-width:100%;
        color:var(--wb-accent-text);
        font-size:12px; text-decoration:none;
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      /* Internal references (workbench://…) cannot be opened by a browser:
         same truncation, but neutral type colour and a monospaced shape. */
      .wb-knowledge-uri { display:block; align-self:flex-start; max-width:100%;
        font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size:11.5px; color:var(--wb-ink-faint);
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-knowledge-link:hover { text-decoration:underline; }
      /* Verifying a criterion has two outcomes and no default: a filled
         "标记通过" beside an outlined "标记失败" was a preselected answer, on
         the one page whose job is an honest verdict. Both are now outlined
         and coloured by outcome — green for passed, red for failed — and
         the filled accent stays reserved for actions with a single direction
         (保存、新建、发送). */
      /* 通过 and 失败 are the two outcomes of a verdict, and the pills they
         leave behind are green and red. The buttons used the brand accent for
         "pass", one hue step from the red "fail" — at 12px the pair read as
         two shades of the same warning. Same green as the passed pill. */
      .wb-btn-pass { color:var(--wb-st-completed);
        border-color:color-mix(in srgb, var(--wb-st-completed) 35%, transparent); }
      .wb-btn-pass:hover:not(:disabled) {
        background:color-mix(in srgb, var(--wb-st-completed) 8%, transparent);
        border-color:var(--wb-st-completed); }
      /* 标记失败 is a verdict, not a deletion: it carries the same red as the
         failed pill and the verdict word in the feed, while the danger outline
         stays reserved for actions that remove something (取消运行、删除). The
         two reds are one hue step apart on purpose. */
      .wb-btn-fail { color:var(--wb-st-blocked);
        border-color:color-mix(in srgb, var(--wb-st-blocked) 35%, transparent); }
      .wb-btn-fail:hover:not(:disabled) {
        background:color-mix(in srgb, var(--wb-st-blocked) 8%, transparent);
        border-color:var(--wb-st-blocked); }
      /* The host's destructive text action: red ink, and a red wash on hover. */
      .wb-btn-danger { color:var(--wb-danger); border-color:color-mix(in srgb, var(--wb-danger) 35%, transparent); }
      .wb-btn-danger:hover { background:var(--dsw-alias-interactive-bg-hover-danger,color-mix(in srgb, var(--wb-danger) 8%, transparent)); }
      .wb-modal-backdrop { position:fixed; inset:0; background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.24)); display:flex;
        align-items:center; justify-content:center; z-index:60; padding:24px; }
      .wb-modal { width:min(620px,100%); max-height:90vh; overflow:auto; padding:20px 24px 24px;
        border:0; border-radius:var(--dsw-radius-panel,28px); background:var(--dsw-alias-bg-layer-2,#ffffff);
        box-shadow:var(--dsw-elevation-prominent,0 0 0 .5px rgba(0,0,0,.16), 0 3px 8px rgba(0,0,0,.04), 0 0 20px rgba(0,0,0,.05));
        display:flex; flex-direction:column; gap:16px; }
      /* Overlays arrive instead of snapping: 120–160ms is long enough to read
         as motion, short enough to feel immediate. A system that asks for less
         motion gets none of it. */
      @keyframes wb-overlay-fade { from { opacity:0; } to { opacity:1; } }
      @keyframes wb-overlay-rise {
        from { opacity:0; transform:translateY(7px) scale(.985); }
        to { opacity:1; transform:none; }
      }
      @keyframes wb-overlay-pop {
        from { opacity:0; transform:translateY(-5px); }
        to { opacity:1; transform:none; }
      }
      .wb-modal-backdrop { animation:wb-overlay-fade .12s ease-out both; }
      .wb-modal { animation:wb-overlay-rise .16s cubic-bezier(.2,.7,.3,1) both; }
      .wb-notif-panel { animation:wb-overlay-pop .13s cubic-bezier(.2,.7,.3,1) both; }
      @media (prefers-reduced-motion: reduce) {
        .wb-modal-backdrop, .wb-modal, .wb-notif-panel { animation:none; }
      }
      .wb-modal-scroll { max-height:min(86vh,760px); overflow-y:auto; }
      .wb-modal h2 { margin:0; font-size:15px; }
      .wb-modal-head { display:flex; align-items:center; justify-content:space-between;
        gap:12px; }
      .wb-modal-close { border:0; background:transparent; font-size:18px; line-height:1;
        padding:4px 8px; border-radius:var(--dsw-radius-sm); color:var(--wb-ink-faint); cursor:pointer; }
      .wb-modal-close:hover { background:var(--wb-tint);
        color:var(--wb-ink); }
      .wb-settings-fields { display:grid; grid-template-columns:repeat(2, minmax(0,1fr));
        align-items:start; gap:12px 16px; margin-top:10px; max-width:520px; }
      .wb-settings-fields .wb-field { min-width:0; }
      /* The restore button rides at the end of each backup row; the row is an
         inline list item, so a small gap is all it needs. */
      .wb-backup-restore { margin-left:8px; }
      .wb-field-action { margin-top:0; align-self:end; }
      /* The store-unavailable panel is wider than the other error panels: it
         carries the list of backups and their restore buttons. */
      .wb-recovery { max-width:680px; }
      .wb-recovery .wb-backups { margin-top:14px; }
      .wb-recovery .wb-backups h3 { margin:0 0 4px; font-weight:600; }
      .wb-recovery .wb-list li { display:flex; align-items:center; flex-wrap:wrap; gap:2px 0; }
      .wb-recovery .wb-list .wb-backup-restore { margin-left:auto; }
      .wb-recovery .wb-recovery-result { margin-top:10px; }
      .wb-field { display:flex; flex-direction:column; gap:4px; font-size:12px;
        color:var(--wb-ink-soft); }
      /* A field that carries its own note: the note belongs to the control
         above it, so the pair gets a tighter gap than the modal's 11px. */
      .wb-field-stack { display:flex; flex-direction:column; gap:5px; }
      .wb-field-stack > p { margin:0; }
      /* Six recipes, two rows of three, in the same rhythm as the field grid.
         A chip is a filled form, not a second submit: no fill colour, no bold
         border, so it cannot be mistaken for the primary action. */
      .wb-recipes { display:flex; flex-direction:column; gap:7px; }
      .wb-recipes-label { font-size:12px; color:var(--wb-ink-faint); }
      .wb-recipe-chips { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; }
      .wb-recipe { display:flex; flex-direction:column; align-items:flex-start; gap:2px;
        padding:8px 10px; text-align:left; border:0.5px solid var(--wb-line-strong);
        border-radius:var(--wb-radius); background:transparent; color:inherit;
        font:inherit; cursor:pointer; }
      .wb-recipe:hover { background:var(--wb-tint); border-color:var(--wb-line-strong); }
      .wb-recipe:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:1px; }
      .wb-recipe strong { font-size:13px; font-weight:600; }
      .wb-recipe-hint { font-size:11px; color:var(--wb-ink-faint); line-height:1.4; }
      @media (max-width:620px) {
        .wb-recipe-chips { grid-template-columns:repeat(2,minmax(0,1fr)); }
      }
      /* A dialog is a flex column with one gap (11px): every extra margin a
         child brings doubles it. Paragraphs sat 27px apart from their
         neighbours and 16px from nothing at all. */
      .wb-modal > p { margin:0; }
      .wb-modal-actions { display:flex; justify-content:flex-end; gap:8px; }
      /* A destructive confirm must not read as one more line of the form. */
      /* The accent tint is translucent. Painted over the dialog surface it is
         opaque, so the sticky discard bar on a phone does not show the form
         scrolling underneath it. */
      .wb-discard { align-items:center; margin-top:8px; padding:9px 11px; border-radius:var(--dsw-radius-md);
        background:var(--wb-warn-tertiary);
        border:0.5px solid color-mix(in srgb, var(--wb-warn) 40%, transparent); }
      .wb-discard .wb-create-hint { margin-right:auto; }
      .wb-report-json { margin:8px 0 0; padding:10px 12px; border-radius:var(--dsw-radius-sm);
        background:var(--wb-tint); font-size:12px; line-height:1.5;
        max-height:50vh; overflow:auto; white-space:pre; }
      .wb-create-hint { margin-right:auto; align-self:center; font-size:12px;
        color:var(--wb-st-awaiting_input); }
      .wb-required { color:var(--wb-st-blocked); font-weight:600; }
      .wb-kv { display:flex; flex-direction:column; gap:6px; font-size:13px; margin:0; }
      .wb-kv > div { display:grid; grid-template-columns:120px minmax(0,1fr); gap:12px;
        align-items:baseline; }
      .wb-kv dt { font-size:12px; color:var(--wb-ink-faint); }
      .wb-kv dd { margin:0; word-break:normal; overflow-wrap:anywhere; }
      .wb-kv dd.wb-kv-mono { font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size:11.5px; }
      .wb-section-head { display:flex; align-items:center; justify-content:space-between; gap:10px; }
      .wb-section-head h3 { margin:0; }
      .wb-link-button { border:0; background:transparent; padding:0; font:inherit;
        font-size:12px; color:var(--wb-accent-text); cursor:pointer; text-align:left; }
      .wb-link-button:hover { text-decoration:underline; }
      /* A timeline row centers its chrome; a revision row wants it at the top,
         and needs to out-specify the timeline rule to get it. */
      .wb-timeline li.wb-revision-item { align-items:flex-start; }
      /* The disclosure measured 25×17 on the desk and 39×14 on a phone, the
         smallest target in the room and under WCAG 2.2's 24px floor. The
         padding that grows it is drawn back with a matching negative margin,
         so the label sits exactly where it did and the row barely grows. */
      .wb-revision-toggle { flex:none; display:inline-flex; align-items:center;
        min-height:24px; padding:0 4px; margin:-3px -4px -3px -2px;
        border-radius:var(--dsw-radius-sm); color:var(--wb-ink-faint); }
      .wb-revision-toggle:hover { color:var(--wb-ink); }
      .wb-revision-body { display:flex; flex-direction:column; gap:3px; min-width:0; flex:1 1 auto; }
      /* The toggle and timestamp stay row chrome on a desktop (contents keeps
         them as flex items) and become one wrapping unit on a phone. */
      .wb-revision-meta { display:contents; }
      .wb-revision-details { margin:6px 0 2px; display:grid; gap:4px;
        padding:8px 10px; border-radius:var(--dsw-radius-sm); background:var(--wb-subtle); }
      .wb-revision-row { display:grid; grid-template-columns:92px minmax(0,1fr); gap:8px; align-items:start; }
      .wb-revision-row dt { font-size:12px; }
      .wb-revision-row dd { margin:0; font-size:12px; word-break:break-word; }
      /* Lanes are tinted troughs, not framed boxes: one inset surface, and the
         white cards on it carry the lift. This removes the box-inside-a-box
         look the bordered lanes had. */
      /* Lanes are flex items, not equal grid tracks: under a grid every lane
         was one 1fr, so folding a lane left a 220px trough of empty space
         instead of handing that room to the lanes still open. Flex keeps the
         same equal-width look (same 190px basis, same wrapping) and lets a
         collapsed lane give its width back. */
      .wb-board { display:flex; flex-wrap:wrap; gap:10px;
        align-items:flex-start; width:100%; min-width:0; padding-bottom:6px; }
      /* border-box so a collapsed lane's 88px is 88px, not 88 plus its
         padding — the strip measured 104 and its neighbours' gain was short. */
      .wb-board-col { flex:1 1 190px; box-sizing:border-box; border:0; border-radius:var(--dsw-radius-md);
        padding:8px 8px 7px; min-height:90px;
        min-width:0; overflow:hidden; background:var(--wb-surface-2); }
      .wb-board-col[data-collapsed="true"] { flex:0 0 88px; min-width:88px; }
      /* Every open lane ends at its last card, so the five troughs stopped at
         five different heights and the board's bottom edge read as torn. They
         all stretch to the tallest lane in the row instead; a collapsed lane
         is a strip and keeps its own short height. */
      .wb-board-col:not([data-collapsed="true"]) { align-self:stretch; }
      /* A collapsed lane is a strip, not an empty lane: it keeps only its
         header, and the "+" that brings it back stays visible — while the lane
         is collapsed that button is the lane's entire content, so hiding it
         until hover left an empty trough with no way back. */
      .wb-board-col[data-collapsed="true"] { min-height:0; padding-bottom:0; }
      .wb-board-col[data-collapsed="true"] .wb-board-head { margin-bottom:0; }
      .wb-board-col[data-collapsed="true"] .wb-board-head .wb-board-collapse { opacity:1; }
      .wb-board-col.wb-board-col-drop {
        background:color-mix(in srgb, var(--wb-accent) 7%, var(--wb-surface-2));
        box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--wb-accent) 45%, transparent); }
      .wb-card-row span, .wb-board-col .wb-task-title { overflow-wrap:anywhere; }
      .wb-board .wb-list { gap:8px; }
      .wb-board .wb-list { gap:8px; }
      /* The header sits on the lane's edge but its title belongs on the card
         text edge: with 4px padding the lane name started 8px left of every
         title under it, so the column read as slightly toppled. */
      .wb-board-head { display:flex; align-items:center; flex-wrap:wrap; gap:6px;
        margin:0 0 8px; padding:2px 4px 7px 12px; border-bottom:0.5px solid var(--wb-line); }
      .wb-board-head .wb-board-col-title { flex:0 1 auto; white-space:nowrap; }
      /* The pill sets its own 7px left margin for text that follows inline; in
         the header the flex gap already spaces it, so the margin is dropped. */
      .wb-board-head .wb-board-count { margin-left:0; }
      /* Collapsing a column is a rare housekeeping action: the minus stays in
         the tab order but only surfaces when the header is engaged, so five
         headers do not read as five stray minus signs. */
      .wb-board-head .wb-board-collapse { margin-left:auto; opacity:0;
        transition:opacity .12s ease, color .12s ease; }
      .wb-board-head:hover .wb-board-collapse,
      .wb-board-head:focus-within .wb-board-collapse { opacity:1; }
      /* 24px is the floor every other control on this page meets. The minus
         kept its compact 22px box and became the only sub-24 target in the
         whole board, at either width. */
      .wb-board-collapse { border:0; background:transparent; min-width:24px; min-height:24px;
        padding:0; border-radius:var(--dsw-radius-sm); line-height:1; color:var(--wb-ink-faint);
        font-size:13px; cursor:pointer; }
      .wb-board-collapse:hover { background:var(--wb-tint);
        color:var(--wb-ink); }
      @media (hover:none) { .wb-board-head .wb-board-collapse { opacity:1; } }
      .wb-board-empty { margin:0; padding:16px 8px; text-align:center; font-size:11.5px;
        color:var(--wb-ink-faint); border:0.5px dashed var(--wb-line-strong);
        border-radius:var(--dsw-radius-sm); }
      /* A card is a summary. Its shell owns the surface, the row owns the
         click, and the footer only appears on hover or keyboard focus. */
      .wb-board-card { display:flex; flex-direction:column; background:var(--wb-surface);
        border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-md); box-shadow:var(--wb-shadow-sm);
        overflow:hidden; transition:box-shadow .14s ease, border-color .14s ease; }
      .wb-board-card:hover, .wb-board-card:focus-within {
        border-color:var(--wb-line-strong); box-shadow:var(--wb-shadow-md); }
      .wb-board-card .wb-task-title { font-size:13px; font-weight:500; line-height:1.42; }
      .wb-board-card .wb-card-row .wb-pill { align-self:flex-start; }
      /* Type · project · age is one line by contract: a long project name
         truncates and keeps the full string in the tooltip, instead of
         wrapping a card taller than the ones beside it. */
      .wb-board-card .wb-card-meta { max-width:100%; overflow:hidden;
        text-overflow:ellipsis; white-space:nowrap; }
      .wb-card-foot { display:flex; align-items:center; gap:2px; padding:0 6px 6px 8px; }
      .wb-card-order { display:inline-flex; gap:1px; flex:none; opacity:0;
        transition:opacity .12s ease; }
      .wb-board-card:hover .wb-card-order,
      .wb-board-card:focus-within .wb-card-order { opacity:1; }
      .wb-icon-btn { border:0; background:transparent; width:22px; height:22px; padding:0;
        border-radius:var(--dsw-radius-sm); color:var(--wb-ink-faint); font-size:12px; line-height:1;
        cursor:pointer; display:grid; place-items:center; }
      .wb-icon-btn:hover:not(:disabled) { background:var(--wb-tint);
        color:var(--wb-ink); }
      .wb-icon-btn:disabled { opacity:.28; cursor:default; }
      /* The move control paints itself: label + caret, with the native
         select laid invisibly on top. Before this the browser drew a full
         bezel across the card foot, which read as a second card. */
      /* The order arrows hold 54px at the left of the foot even while they are
         invisible, so a left-aligned label sat a quarter into the card and read
         as centred under a left-aligned title. The label belongs to the card's
         trailing edge — where the mobile chip already is; the arrows then join
         it from the left on hover without moving it. */
      .wb-card-move-wrap { position:relative; display:flex; align-items:center;
        justify-content:flex-end; gap:3px; flex:1 1 auto; min-width:0; min-height:22px;
        padding:2px 5px; border-radius:var(--dsw-radius-sm); cursor:pointer; color:var(--wb-ink-faint);
        font-size:11.5px; opacity:0; transition:opacity .12s ease; }
      /* One "Move to…" per column stays visible so the affordance teaches
         itself; the rest wait for hover or keyboard focus instead of
         repeating the same grey line down every card. */
      .wb-board-card:hover .wb-card-move-wrap,
      .wb-board-card:focus-within .wb-card-move-wrap,
      .wb-card-move-wrap.wb-card-move-hint { opacity:1; }
      .wb-card-move-wrap.wb-card-move-hint { color:var(--wb-ink-faint); }
      .wb-card-move-wrap:hover { color:var(--wb-ink);
        background:var(--wb-tint); }
      .wb-card-move-wrap:focus-within { color:var(--wb-ink);
        outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); }
      .wb-card-move-text { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      /* A drawn triangle, not the ⌄ glyph: U+2304 is missing from the UI face,
         so it fell back to a symbol font and sat on the baseline like a stray
         comma — next to the toolbar's ▾ and the notification caret, which are
         both solid downward marks, it was the same control drawn three ways. */
      .wb-card-move-caret { width:0; height:0; flex:none;
        border-left:3.5px solid transparent; border-right:3.5px solid transparent;
        border-top:4px solid currentColor; opacity:.65; }
      /* min-width:0 overrides the select's 120px floor: the overlay is only as
         wide as the chip it sits on, and the floor pushed it past the card's
         clipped edge, cutting the arrow off. */
      .wb-board-card .wb-card-move { position:absolute; inset:0; width:100%; height:100%;
        min-width:0; opacity:0; border:0; padding:0; background:transparent; box-shadow:none;
        cursor:pointer; font-size:16px; }
      .wb-board-card .wb-card-move:disabled { cursor:default; }
      @media (hover:none), (max-width:640px) {
        .wb-card-order, .wb-card-move-wrap { opacity:1; }
        /* With a finger the footer is the only way to change a column, and a
           full-width invisible target does not look tappable. It becomes a
           chip at the card's trailing edge, the way a menu button reads. */
        .wb-card-move-wrap { flex:0 0 auto; margin-left:auto; min-height:30px;
          padding:3px 8px; border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-sm);
          color:var(--wb-ink-soft); }
        .wb-card-move-wrap.wb-card-move-hint { color:var(--wb-ink-soft); }
        /* 26px is a mouse target; a finger needs 32 and the two arrows sit
           side by side, so they get it without crowding the footer. */
        .wb-card-order .wb-icon-btn { width:32px; height:32px; font-size:13px; }
      }
      .wb-card-row { display:flex; flex-direction:column; gap:3px; width:100%; padding:10px 11px 9px;
        border:0; border-radius:0; background:transparent; cursor:pointer;
        text-align:left; color:inherit; font-size:13px; }
      .wb-card-row:hover { background:transparent; }
      .wb-board-stage{font-size:12px;padding:1px 6px;border-radius:var(--dsw-radius-md);background:var(--wb-tint);color:var(--wb-ink-soft);align-self:flex-start}
      .wb-command-block { margin-top:14px; padding-top:12px; border-top:1px solid var(--wb-line); }
      .wb-command-block h4 { margin:0 0 4px; font-size:13px; }
      .wb-command-list { margin:8px 0; }
      .wb-command-list li { display:flex; flex-direction:column; gap:2px; padding:5px 0; }
      .wb-command-form { display:flex; flex-direction:column; gap:6px; margin-top:8px; }
      .wb-command-form .wb-inline { gap:6px; }
      .wb-run { display:flex; flex-direction:column; gap:5px; padding:7px 8px;
        border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-sm); }
      .wb-run-top { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-run-note { margin:0; font-size:12px; color:var(--wb-warn); }
      .wb-run-workspace { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-field-inline { flex-direction:row; align-items:center; gap:8px; }
      .wb-run-title { font-size:12px; font-weight:600; }
      .wb-run-status { font-size:12px; font-weight:600; text-transform:uppercase; letter-spacing:.04em;
        padding:1px 6px; border-radius:var(--dsw-radius-md); background:var(--wb-tint);
        color:var(--wb-ink-soft); }
      /* Run and stage pills take the same status hues as the work items, so a
         "进行中" run and a "进行中" item never read as two different colours. */
      .wb-run-running { background:color-mix(in srgb, var(--wb-st-in_progress) 14%, transparent);
        color:var(--wb-st-in_progress); }
      .wb-run-waiting_approval { background:color-mix(in srgb, var(--wb-st-awaiting_input) 14%, transparent);
        color:var(--wb-st-awaiting_input); }
      .wb-run-completed { background:color-mix(in srgb, var(--wb-st-completed) 14%, transparent);
        color:var(--wb-st-completed); }
      .wb-run-blocked { background:color-mix(in srgb, var(--wb-st-blocked) 14%, transparent);
        color:var(--wb-st-blocked); }
      .wb-stages { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
      .wb-stage { font-size:12px; padding:1.5px 7px; border-radius:999px;
        background:var(--wb-tint);
        color:var(--wb-muted-color); }
      .wb-stage-running { background:color-mix(in srgb, var(--wb-st-in_progress) 14%, transparent);
        color:var(--wb-st-in_progress); font-weight:600; }
      .wb-stage-completed { background:color-mix(in srgb, var(--wb-st-completed) 14%, transparent);
        color:var(--wb-st-completed); }
      .wb-stage-failed { background:color-mix(in srgb, var(--wb-st-blocked) 14%, transparent);
        color:var(--wb-st-blocked); }
      .wb-timeline { display:flex; flex-direction:column; gap:3px; margin-top:6px; }
      .wb-timeline-row { display:grid; grid-template-columns:minmax(90px, 140px) 1fr auto auto;
        align-items:center; gap:8px; font-size:12px; }
      .wb-timeline-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-timeline-bar { height:6px; border-radius:var(--dsw-radius-xs); background:var(--wb-tint); overflow:hidden; }
      .wb-timeline-fill { display:block; height:100%; border-radius:var(--dsw-radius-xs);
        background:var(--wb-accent); }
      .wb-receipts { margin-top:8px; font-size:12px; }
      .wb-receipts summary { cursor:pointer; color:var(--wb-muted-color); }
      .wb-trigger-form { display:flex; flex-direction:column; gap:6px; margin-top:10px;
        padding:10px; border-radius:var(--dsw-radius-sm); background:var(--wb-tint); }
      .wb-trigger-form label { display:flex; flex-direction:column; gap:3px; font-size:12px; }
      /* The firing history opens under the row it belongs to, not as another
         column of the row: a failed firing's message is as long as the error. */
      .wb-trigger-history { margin:6px 0 10px; padding:8px 10px;
        border-radius:var(--dsw-radius-sm); background:var(--wb-tint); }
      .wb-trigger-history h4 { margin:0 0 4px; font-weight:600; }
      .wb-trigger-run-summary { display:inline-block; max-width:46ch; overflow:hidden;
        text-overflow:ellipsis; white-space:nowrap; vertical-align:bottom; }
      .wb-wakeups { margin-top:12px; }
      .wb-wakeups h3 { font-size:13px; margin:10px 0 4px; }
      .wb-receipt { margin-top:6px; padding:6px 8px; border-radius:var(--dsw-radius-sm);
        border:0.5px solid var(--wb-tint); }
      .wb-receipt-list { margin:4px 0 0; padding-left:16px; }
      .wb-approval { display:flex; align-items:center; justify-content:space-between; gap:10px;
        flex-wrap:wrap; padding:8px;
        border:0.5px solid color-mix(in srgb, var(--wb-st-awaiting_input) 45%, transparent);
        border-radius:var(--dsw-radius-sm); background:color-mix(in srgb, var(--wb-st-awaiting_input) 6%, transparent); }
      .wb-approval-body { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1; }
      .wb-approval-type { font-size:12px; font-weight:600; text-transform:uppercase; letter-spacing:.05em;
        color:var(--wb-st-awaiting_input); }
      /* Same row anatomy as .wb-approval, but a review waits on no warning:
         no border, and the body/actions drop the shared 8px top margin. */
      .wb-review { display:flex; align-items:center; justify-content:space-between; gap:10px;
        padding:8px 10px; border-radius:var(--dsw-radius-sm); cursor:pointer; }
      .wb-review:hover { background:var(--wb-tint); }
      .wb-tone-ok { background:color-mix(in srgb, var(--wb-st-completed) 12%, transparent);
        color:var(--wb-st-completed); }
      .wb-tone-muted { background:var(--wb-tint); }
      /* --- Product IA: pages, board columns, work room ------------------ */
      /* The landing page used to cap itself at 960 while 工作 / 项目 / 团队 /
         能力库 ran to the frame edge, so its cards stopped 152px short of
         every sibling tab's and the right edge moved on each switch. The cap
         existed to stop rows stretching on an ultrawide window, so it moves
         out to 1,280: below ~1,620 the landing now shares the frame with the
         data pages, and above it it still keeps a readable measure while the
         board and table take the extra width they can use. */
      .wb-focus { display:flex; flex-direction:column; gap:18px; margin:0;
        max-width:1280px; }
      .wb-composer { display:flex; flex-direction:column; gap:10px; }
      /* Card and section headings are one tier: 14px / 650 / -0.005em. The
         composer label was 15px, which put an inline card's title on the same
         step as a dialog title (.wb-modal h2) and a step above the section
         headings underneath it (需要你处理 / 正在推进 / 最近交付). */
      .wb-composer-label { font-size:14px; font-weight:600;
        color:var(--wb-ink); }
      .wb-composer-input { width:100%; box-sizing:border-box; min-height:66px;
        font-size:14px; line-height:1.55; padding:10px 12px; }
      .wb-composer-controls { display:flex; flex-wrap:wrap; gap:8px; align-items:flex-end; }
      .wb-composer-controls .wb-btn { min-height:32px; }
      /* The action anchors the row: filters read as context, the button as
         the commitment. Bottom-aligned so it sits on the controls' baseline,
         not on their labels. The key cap travels with the button, so the
         auto margin moved from the button to their shared group. */
      .wb-composer-controls .wb-btn-primary { margin-left:0; }
      .wb-composer-send { display:flex; align-items:center; gap:8px; margin-left:auto; }
      .wb-kbd { font-size:11px; line-height:1; padding:3px 5px; border-radius:var(--dsw-radius-sm);
        border:0.5px solid var(--wb-line-strong); background:var(--wb-surface-2);
        color:var(--wb-ink-faint); white-space:nowrap; }
      .wb-composer-field { display:flex; flex-direction:column; gap:4px;
        flex:0 1 auto; min-width:150px; max-width:250px; }
      .wb-composer-field-label { font-size:11.5px; line-height:1.2;
        color:var(--wb-ink-faint); }
      /* flex-basis on a column child would land on the vertical axis. */
      .wb-composer-field .wb-select { flex:0 0 auto; width:100%; min-width:0; max-width:none; }
      .wb-composer > .wb-small { margin:0; font-size:12px; color:var(--wb-ink-faint); }
      /* The empty-submit message sits right under the box it is about, in the
         panel's danger tone: the same grey as the "next steps" line would read
         as another tip instead of something to fix. */
      /* 160ms and 2px: enough that a second press visibly answers, not enough
         to read as a shake. The hint is remounted per press, so this replays
         every time instead of only on the first. */
      @keyframes wb-composer-nudge {
        from { opacity:.4; transform:translateY(-2px); }
        to { opacity:1; transform:none; }
      }
      .wb-composer > .wb-composer-error { margin:0; font-size:12px;
        color:var(--wb-danger);
        animation:wb-composer-nudge 160ms ease-out; }
      /* The landing page's lists get the same surface as the composer: before
         this they floated on the canvas while the form was a card, so the page
         had one framed element and three unframed ones. */
      .wb-focus-section { display:flex; flex-direction:column;
        border:0.5px solid var(--wb-line);
        border-radius:var(--wb-radius); padding:16px 18px;
        background:var(--wb-surface); box-shadow:var(--wb-shadow-sm); }
      .wb-focus-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; }
      .wb-focus-row { display:flex; align-items:center; gap:10px; padding:10px 2px;
        border-bottom:0.5px solid var(--wb-line); cursor:pointer; border-radius:var(--dsw-radius-sm);
        transition:background-color .12s ease; }
      .wb-focus-row:last-child { border-bottom:0; }
      /* A review nobody has opened for two days is the row this page exists
         to surface; a left rule carries that without recolouring the title. */
      .wb-focus-row-overdue { box-shadow:inset 2px 0 0 var(--wb-danger);
        padding-left:10px; }
      /* The row is the hover surface, so the timestamp column lights up with
         the title instead of staying a dead patch on the right. Keyboard focus
         gets the same tint: without it a tabbed-to row looked identical to its
         neighbours and only a thin ring said where you were. */
      .wb-focus-row:hover, .wb-focus-row:focus-within { background:var(--wb-tint); }
      .wb-focus-open { display:flex; flex-direction:column; align-items:flex-start; gap:1px;
        flex:1 1 auto; min-width:0; border:0; background:transparent; padding:2px 0;
        text-align:left; cursor:pointer; color:inherit; font:inherit; }
      /* The text button is not the target — the whole row is, action and time
         included. Ringing only the text column drew a sharp-cornered box that
         sliced the row in two and read like a text field, so the row carries
         the ring, with its own 8px radius. The trailing 审查 keeps its own
         ring: there the ring is about that one button, not the row. */
      .wb-focus-open:focus-visible { border-radius:var(--dsw-radius-sm); }
      @supports selector(:has(*)) {
        .wb-focus-row:has(.wb-focus-open:focus-visible) {
          outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:-1px; }
        .wb-focus-row:has(.wb-focus-open:focus-visible) .wb-focus-open:focus-visible {
          outline:none; }
      }
      .wb-focus-open:hover .wb-row-title { text-decoration:none; }
      .wb-focus-open .wb-row-title { width:100%; font-size:14px; font-weight:500; }
      .wb-focus-open .wb-small { white-space:normal; }
      .wb-focus-row > .wb-inline { margin-top:0; flex:none; }
      .wb-focus-row > .wb-btn, .wb-focus-row > .wb-small { flex:none; }
      /* Row actions stay quiet until the row is engaged; the label is still
         there, just not boxed. The primary approval keeps its fill — it is the
         one action on the page that should read as the next step. */
      .wb-focus-trail .wb-btn:not(.wb-btn-primary) { border-color:transparent;
        background:transparent; color:var(--wb-ink-soft); min-height:28px;
        padding:2px 9px; font-size:12px; }
      /* The trail quiets its buttons so time and title stay loud; the one
         button that opens the waiting work must still read as a button. It is
         declared after the quiet rule, which has the same specificity. */
      .wb-focus-trail .wb-btn.wb-focus-action { border-color:var(--wb-line);
        background:var(--wb-surface); color:var(--wb-ink); }
      .wb-focus-row:hover .wb-focus-trail .wb-btn:not(.wb-btn-primary):not(:disabled),
      .wb-focus-row:focus-within .wb-focus-trail .wb-btn:not(.wb-btn-primary):not(:disabled) {
        border-color:var(--wb-line-strong); background:var(--wb-surface);
        color:var(--wb-ink); }
      .wb-page { display:flex; flex-direction:column; gap:16px; }
      /* The room is the one page made of prose: Brief, 验收标准, 证据说明 and
         the plan's revision summaries all ran the full frame — 1227px of text
         at 1920, 1867px at 2560, which is two or three screens of eye travel
         per line. It takes the landing page's 1,280 cap (and its left edge, so
         switching tabs does not move the margin). The board and the table keep
         the full width: they use it. */
      .wb-room { max-width:1280px; }
      /* Once the frame is wider than the reading column, the column centres
         instead of hugging the left edge: at 1920 the room and the landing
         page left 300px of dead margin on the right, which read as a page
         that had failed to finish loading. Below 1,600 the main area is
         narrower than 1,280, so the rule would do nothing; settings (840)
         keeps its own measure but centres on the same rule. The board, the
         table and the maps keep the full width — they use it. */
      @media (min-width:1600px) {
        .wb-focus, .wb-room, .wb-settings { margin-left:auto; margin-right:auto; }
      }
      .wb-focus-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; }
      .wb-focus-head p { margin:4px 0 0; font-size:12px; }
      .wb-focus-head .wb-focus-purpose { margin-top:8px; max-width:560px;
        font-size:14px; line-height:1.65; color:var(--wb-ink-soft);
        text-wrap:pretty; }
      .wb-focus-stats { font-size:12px; color:var(--wb-ink-faint);
        font-variant-numeric:tabular-nums; }
      /* First run: three empty cards (needs you / in motion / delivered) say
         "nothing here" three times over. One quiet line says where work will
         appear, without three boxes of nothing under the composer. */
      .wb-focus-first-run { margin:0 2px; max-width:56ch; font-size:13px;
        line-height:1.55; color:var(--wb-ink-soft); text-wrap:pretty; }
      /* Inbox: the four queue counts are one quiet line — number first, label
         after. A zero stays visible but recedes, so an empty queue reads as
         "nothing here", not as a queue that failed to load. */
      .wb-inbox-groups { display:flex; flex-direction:column; gap:14px; }
      .wb-inbox-counts { display:flex; flex-wrap:wrap; gap:6px 16px; margin:0;
        font-size:12px; color:var(--wb-ink-soft); }
      .wb-inbox-count { display:inline-flex; align-items:center; gap:6px; }
      .wb-inbox-count .wb-count { margin-left:0; }
      .wb-inbox-count-zero { color:var(--wb-ink-faint); }
      /* Batch: one quiet bar above the queues. It names the selection and
         offers the only two things a selection can do together — every other
         action here is a decision about one row. */
      .wb-inbox-bulk { display:flex; flex-wrap:wrap; align-items:center; gap:8px 14px; }
      .wb-inbox-bulk-all { display:inline-flex; align-items:center; gap:6px;
        font-size:13px; color:var(--wb-ink); cursor:pointer; }
      .wb-inbox-bulk .wb-inline { margin-top:0; margin-left:auto; }
      /* The checkbox is the row's first control; the title still starts where
         it always did, because a row is one thing to open with a box beside it. */
      .wb-inbox-row { flex-wrap:wrap; }
      .wb-inbox-check { flex:none; width:16px; height:16px; margin:0 2px 0 4px;
        accent-color:var(--wb-check); cursor:pointer; }
      .wb-inbox-row-selected { background:var(--wb-tint); }
      /* The two choices sit under the whole row, right-aligned under the link
         that opened them, as the bell's menu does. */
      .wb-inbox-menu { flex:1 1 100%; flex-direction:row; flex-wrap:wrap; gap:4px;
        min-width:0; margin-top:4px; }
      .wb-inbox-menu .wb-notif-menu-item { width:auto; border:0.5px solid var(--wb-line);
        background:var(--wb-surface); }
      .wb-inbox-snoozed-row { cursor:default; }
      .wb-count-quiet { background:transparent; color:var(--wb-ink-faint);
        font-weight:500; min-width:0; padding:0; }
      /* Steps are a single quiet line: the outline numbers carry the order,
         a hairline chevron carries the connection. No filled bubbles. */
      .wb-focus-steps { list-style:none; margin:-4px 0 0; padding:0;
        display:flex; flex-wrap:wrap; align-items:center; row-gap:4px; }
      .wb-focus-step { position:relative; display:flex; align-items:center; gap:7px;
        font-size:13px; color:var(--wb-ink-soft); }
      /* The chevron leads its step, not trails the previous one: on a narrow
         screen the line breaks before a step, so a trailing arrow would hang at
         the end of the previous line with nothing after it. Leading, it opens
         the new line and still reads as "then". */
      .wb-focus-step:not(:first-child) { padding-left:23px; }
      .wb-focus-step:not(:first-child)::before { content:''; position:absolute;
        left:9px; top:50%; width:5px; height:5px; margin-top:-4px;
        border-top:0.5px solid var(--wb-line-strong);
        border-right:0.5px solid var(--wb-line-strong);
        transform:rotate(45deg); }
      /* On a phone the legend wraps; a wrapped line starts at the margin, so a
         leading chevron would hang there before the number. The numbers already
         carry the order — drop the decoration and let every line start on the
         same edge as the badge above it. */
      @media (max-width:640px) {
        .wb-focus-steps { gap:4px 14px; }
        .wb-focus-step:not(:first-child) { padding-left:0; }
        .wb-focus-step:not(:first-child)::before { display:none; }
      }
      .wb-focus-step-n { width:18px; height:18px; border-radius:50%; flex:none;
        display:grid; place-items:center; font-size:11.5px; font-weight:600;
        font-variant-numeric:tabular-nums;
        color:var(--wb-ink-soft); background:var(--wb-surface);
        border:0.5px solid var(--wb-line-strong); }
      /* Action then time, both right-aligned: the timestamp stays with the
         button it describes instead of drifting toward the row below, and
         because it is last its right edge is the row's right edge even on the
         rows that have no button at all. */
      .wb-focus-trail { display:flex; flex-direction:column; align-items:flex-end;
        gap:2px; flex:none; margin-left:auto; }
      /* A wrapped age would give its row two lines and the column below it a
         different height; the sentence is short enough to stay on one. */
      .wb-focus-trail > .wb-small { white-space:nowrap; }
      /* On a wide screen the age and the action belong on one line; the column
         stays for phones, where stacking keeps both inside the row. */
      @media (min-width:700px) {
        .wb-focus-trail { flex-direction:row; align-items:center; gap:12px; }
      }
      .wb-workbar { display:flex; align-items:center; justify-content:space-between; gap:12px;
        padding-bottom:12px; border-bottom:0.5px solid var(--wb-line); }
      .wb-workbar .wb-link { padding-left:0; font-size:13px; color:var(--wb-ink-soft); }
      .wb-workbar .wb-small { font-size:12px; color:var(--wb-ink-faint); }
      .wb-workbar p { margin:4px 0 0; font-size:12px; max-width:64ch; text-wrap:balance; }
      .wb-segmented { display:inline-flex; gap:2px; padding:2px;
        border-radius:var(--dsw-radius-md); background:var(--wb-surface-2); }
      .wb-seg { border:0; background:transparent; padding:0 11px; min-height:28px; cursor:pointer;
        font-size:12px; line-height:18px; color:var(--wb-ink-soft); border-radius:var(--dsw-radius-sm);
        transition:background-color .12s ease, color .12s ease; }
      .wb-seg:hover { color:var(--wb-ink); }
      .wb-seg-active { background:var(--dsw-alias-bg-layer-1,#ffffff); color:var(--wb-ink); font-weight:500;
        box-shadow:var(--dsw-elevation-soft,inset 0 0 0 .5px rgba(0,0,0,.16)); }
      /* No composition bar: one column had a colored rule under its heading and
         four did not, which read as a broken border rather than data. The exact
         state already shows as a badge on the exception card ("草稿" in 就绪). */
      .wb-waiting-reason { font-size:11.5px; color:var(--wb-st-awaiting_input); overflow-wrap:anywhere; }
      .wb-board-col-title { font-size:12px; font-weight:600; letter-spacing:.01em;
        color:var(--wb-ink-soft); margin:0; }
      .wb-board-col[data-accepts="true"] { background:color-mix(in srgb, var(--wb-accent) 5%, var(--wb-surface-2)); }
      .wb-table { width:100%; border-collapse:collapse; font-size:13px; }
      .wb-table th { text-align:left; font-size:12px; line-height:18px;
        color:var(--wb-ink-soft); font-weight:500; padding:0 8px 8px;
        border-bottom:0.5px solid var(--wb-line-strong); }
      /* The table sits straight on the canvas, so its outer columns line up
         with the page title instead of an invisible 8px gutter. */
      .wb-table th:first-child, .wb-table td:first-child { padding-left:0; }
      .wb-table th:last-child, .wb-table td:last-child { padding-right:0; }
      .wb-table td { padding:9px 8px; border-bottom:0.5px solid var(--wb-line);
        vertical-align:middle; }
      .wb-table tbody tr { cursor:pointer; }
      .wb-table tbody tr:hover { background:var(--wb-tint); }
      .wb-table tbody tr:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:-2px; }
      .wb-table-title { font-weight:600; }
      /* The trailing columns are readable down to about a 500px table; below
         that every name wraps. Under 560 the row keeps title and status, and
         the project, priority and time move to one muted line under the title. */
      .wb-table-sub { display:none; }
      .wb-th-plain { display:none; }
      .wb-sort-bar { display:none; }
      .wb-sort-label { font-size:11.5px; font-weight:600; letter-spacing:.04em;
        color:var(--wb-ink-faint); }
      .wb-sort-dir { font-size:11.5px; line-height:1; }
      .wb-th-sort { display:inline-flex; align-items:center; min-height:24px; padding:0;
        border:0; background:transparent; color:inherit; font:inherit; letter-spacing:inherit;
        text-transform:inherit; cursor:pointer; }
      .wb-th-sort:hover { color:var(--wb-ink); text-decoration:underline; }
      .wb-th-sort:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:2px; border-radius:var(--dsw-radius-xs); }
      /* Two columns leave no room for a 24px tap target in the header, so under
         560 the three sorts move to one strip that speaks the same
         segmented-control language as the board / list / map switch, and the
         header keeps the same words as plain labels. */
      @media (max-width:560px) {
        .wb-table th:nth-child(3), .wb-table td:nth-child(3),
        .wb-table th:nth-child(4), .wb-table td:nth-child(4),
        .wb-table th:nth-child(5), .wb-table td:nth-child(5) { display:none; }
        .wb-table-sub { display:flex; flex-wrap:wrap; gap:0 4px; margin-top:3px;
          font-size:12px; font-weight:400; line-height:1.35; color:var(--wb-ink-soft); }
        .wb-table-sub .wb-priority { font-size:11.5px; }
        .wb-th-sort { display:none; }
        .wb-th-plain { display:inline; }
        .wb-sort-bar { display:flex; align-items:center; gap:8px; flex-wrap:wrap;
          margin-bottom:-8px; }
      }
      .wb-row-link { display:inline-flex; align-items:center; min-height:28px; padding:0;
        border:0; background:transparent; color:inherit; font:inherit; font-weight:500;
        text-align:left; cursor:pointer; }
      .wb-row-link:hover { text-decoration:underline; }
      .wb-row-link:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:2px; border-radius:var(--dsw-radius-xs); }
      .wb-cards.wb-team-grid { grid-template-columns:repeat(3,minmax(0,1fr)); }
      /* A role card reads as one record: name, what it can do, what it has
         run, then its latest assignment pinned to the foot of the card. */
      .wb-team-card { gap:6px; position:relative;
        transition:background-color .12s ease, border-color .12s ease; }
      /* The name was the only way in: a 298×18 strip on a 146px card, while the
         chevron sat at the card's right edge and the card itself read as one
         record. The name's hit area is now the card. The ::after resolves
         against the card, so every dead pixel between the title and the footer
         opens the role; the footer's work-item link rides above it and keeps
         its own target. */
      .wb-team-card:hover { background:var(--wb-tint); border-color:var(--wb-line-strong); }
      /* The record opens above the grid, out of the card's own frame. The card
         it belongs to keeps a mark, so 「角色详情 · 工程师」 and one of five
         otherwise identical cards read as the same thing. */
      .wb-team-card-open { border-color:var(--wb-accent-strong); }
      /* A detail heading receives focus when its record opens; a UA-default
         blue ring would be the only blue on the page. */
      .wb-team-detail h2:focus-visible,
      .wb-skill-detail h2:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
        outline-offset:4px; border-radius:var(--dsw-radius-xs); }
      .wb-team-name::after { content:''; position:absolute; inset:0;
        border-radius:var(--wb-radius); }
      /* The global button:focus-visible rule is more specific than the name
         on its own, and it drew a second ring around the 18px strip inside the
         ring around the card. */
      .wb-root .wb-team-name:focus-visible { outline:none; }
      .wb-team-name:focus-visible::after { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));
        outline-offset:-2px; }
      .wb-team-recent { position:relative; z-index:1; }
      .wb-team-card p { margin:0; }
      .wb-team-counts { display:flex; align-items:center; gap:4px 8px; flex-wrap:wrap;
        margin:0; color:var(--wb-ink-soft); font-variant-numeric:tabular-nums; }
      .wb-team-head { display:flex; align-items:center; gap:8px; margin:0 0 2px; }
      /* Presence describes the role right now; it is a small state chip, not a
         second title, so it never competes with the name. */
      .wb-team-presence { flex:none; margin-left:auto; font-size:11px; }
      .wb-team-presence-busy { color:var(--wb-ok); background:color-mix(in srgb, var(--wb-ok) 10%, transparent); }
      .wb-team-presence-idle { color:var(--wb-ink-soft); }
      .wb-team-presence-offline { color:var(--wb-ink-faint); opacity:.8; }
      .wb-team-current { margin:0 0 6px; }
      .wb-team-mark { flex:none; width:26px; height:26px; border-radius:var(--dsw-radius-sm);
        display:grid; place-items:center; background:var(--wb-tint);
        border:0.5px solid var(--wb-line); color:var(--wb-ink-soft);
        font-size:12px; font-weight:600; line-height:1; }
      .wb-team-name-heading { flex:1 1 auto; min-width:0; margin:0; font-size:14px;
        font-weight:600; line-height:1.3; }
      .wb-team-name { display:flex; align-items:center; justify-content:space-between;
        gap:8px; width:100%; font:inherit; margin:0; padding:0; min-height:0;
        text-align:left; }
      .wb-team-name:hover { background:transparent; }
      /* Only the words are underlined: the chevron sits at the card's right
         edge, and a rule running under the empty middle read as a divider. */
      .wb-team-name:hover .wb-team-name-text { text-decoration:underline;
        text-underline-offset:2px; }
      .wb-team-go { flex:none; color:var(--wb-ink-faint); font-size:15px; line-height:1;
        transition:color .12s ease, transform .12s ease; }
      .wb-team-name:hover .wb-team-go { color:var(--wb-ink); transform:translateX(1px); }
      /* The rule divides the counts from the recent block, so it belongs to
         the block (label included), not to the list under the label. */
      .wb-team-recent-block { margin-top:auto; padding-top:8px;
        border-top:0.5px solid var(--wb-line); }
      .wb-team-recent-label { margin:0 0 2px; font-size:11px; font-weight:600;
        letter-spacing:.07em; color:var(--wb-ink-faint); }
      .wb-team-recent { padding-top:0; border-top:0; }
      /* Nothing to list: no rule, because there is nothing above it to divide. */
      .wb-team-recent-empty { border-top:0; padding-top:0; }
      /* The work link under each role is the card's one secondary action; the
         20px line box left it 20 tall, under WCAG 2.2's 24px floor. The box
         grows to 24 and the link fills it. */
      .wb-team-recent li { display:flex; align-items:center; min-height:24px;
        color:var(--wb-ink-faint); font-size:12px; }
      .wb-team-recent .wb-link { display:block; max-width:100%; padding:0;
        min-height:24px; line-height:24px; color:var(--wb-ink-soft);
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:left; }
      .wb-project-create { margin-top:0; }
      .wb-room-nav { display:inline-flex; align-self:flex-start; max-width:100%; box-sizing:border-box;
        gap:0; padding:4px; border-radius:var(--dsw-radius-lg); background:var(--wb-surface-2); }
      /* The first label sits on the page's left edge, like the title and the
         back link above it. The 12px the tabs used to carry pushed every label
         12px right of everything else and stretched the active underline past
         its word; the space between words is the gap's job. */
      .wb-room-tab { flex:0 0 auto; border:0; background:transparent; height:30px; padding:0 12px;
        font-size:13px; line-height:20px; cursor:pointer; color:var(--wb-ink-soft);
        border-radius:var(--dsw-radius-md); white-space:nowrap;
        transition:color .18s ease, background-color .18s ease; }
      .wb-room-tab-active { color:var(--wb-ink); font-weight:600;
        background:var(--dsw-alias-bg-layer-3,#ffffff);
        box-shadow:inset 0 0 0 0.5px var(--dsw-alias-border-l3,rgba(0,0,0,.12)); }
      .wb-room-tab:hover { color:var(--wb-ink); }
      /* The active label is 600. Bolding it at click time made the strip 2px
         wider on every switch, so the tab under the pointer moved. The hidden
         copy reserves the bold width while the visible label keeps its weight. */
      .wb-room-tab::after, .wb-subtab::after { content:attr(data-label); display:block;
        height:0; overflow:hidden; visibility:hidden; font-weight:600; }
      .wb-room-panel { display:flex; flex-direction:column; gap:14px; padding-top:4px; }
      /* A sentence and the control it introduces are two things: the note sat
         flush against the filter below it (measured 0 — the note's only margin
         is its 8px lead from the heading above). */
      .wb-dependency-picker { margin-top:8px; }
      /* The picker's three controls read as one block; the filter's verdict
         sits under them as a note, not as a fourth control. */
      .wb-dependency-hint { margin:8px 0 0; }
      /* The panel's gap is the spacing between its blocks. A caption is a block
         like any other, but every <p> brings the browser's 1em top and bottom:
         evidence and plan, whose first block is a caption, put 26px between
         that line and the card it introduces, while the next card sat 14 away.
         R90 did this for the cards inside; the panel had been missed. */
      .wb-room-panel > p { margin:0; }
      .wb-phase { border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-md); padding:11px 13px;
        background:var(--wb-surface); display:flex; flex-direction:column; gap:9px; }
      .wb-phase-now { display:flex; align-items:baseline; gap:9px; }
      .wb-phase-now strong { font-size:14px; }
      .wb-phase-list { list-style:none; margin:0; padding:0; display:flex; flex-wrap:wrap; gap:6px; }
      .wb-phase-step { display:inline-flex; align-items:center; gap:6px; padding:3px 8px;
        border:0.5px solid var(--wb-line); border-radius:999px; font-size:12px; background:var(--wb-canvas); }
      .wb-phase-running { border-color:var(--wb-accent); }
      .wb-phase-completed { opacity:.72; }
      .wb-phase-failed { border-color:color-mix(in srgb, var(--wb-st-blocked) 60%, transparent); }
      /* A column form stretches its children, so the send button ran the
         full 769px of the card — the widest control in the product for the
         shortest label. The textarea fills the column; the button hugs it
         at the right end, where every other form in the panel puts its
         submit. */
      .wb-guide-form { display:flex; flex-direction:column; gap:6px; }
      .wb-guide-form .wb-btn { align-self:flex-end; }
      .wb-guide-hint { margin:0; }
      .wb-context-preview { white-space:pre-wrap; overflow-wrap:anywhere;
        border-left:2px solid var(--wb-line); padding-left:9px; margin:8px 0 0; }
      .wb-empty-state { display:flex; flex-direction:column; align-items:flex-start; gap:6px;
        border:0.5px dashed var(--wb-line); border-radius:var(--dsw-radius-md); padding:14px;
        max-width:640px; }
      .wb-empty-state strong { font-size:14px; }
      .wb-empty-state p { margin:0; font-size:13px; color:var(--wb-ink-soft); max-width:64ch; }
      .wb-empty-state > div { margin-top:2px; }
      @media (max-width:900px) {
        .wb-cards.wb-team-grid { grid-template-columns:1fr; }
        .wb-workbar { flex-direction:column; align-items:flex-start; }
        /* The work page keeps the desktop arrangement on a narrow screen: the
           title and the view switcher share the first line, and only the lead
           drops below it. Stacked, the switcher sat under a two-line lead and
           pushed the toolbar — and the first task — another 44px down, while
           the desktop already put the two side by side. Display:contents lets
           the title block's own children join this grid, so the lead can span
           the full width under both. */
        .wb-workbar-views { display:grid; grid-template-columns:minmax(0,1fr) auto;
          align-items:center; column-gap:12px; row-gap:6px; }
        .wb-workbar-views > div:first-child { display:contents; }
        .wb-workbar-views > div:first-child > h1 { grid-column:1; grid-row:1; }
        .wb-workbar-views > .wb-segmented { grid-column:2; grid-row:1; justify-self:end; }
        .wb-workbar-views > div:first-child > p { grid-column:1 / -1; grid-row:2;
          margin:4px 0 0; }
        /* The room's bar is a back link and a project name, both short. Stacked,
           the project name hung 52px below the link as an orphaned line; side
           by side they read as the breadcrumb they are. A long name wraps. */
        .wb-room > .wb-workbar { flex-direction:row; flex-wrap:wrap;
          align-items:center; gap:4px 12px; }
      }
      @media (max-width:900px) {
        .wb-cards { grid-template-columns:repeat(2,minmax(0,1fr)); }
        /* Stacked, the single column still needs the zero floor: a long
           title's min-content was making the column 530px wider than the
           phone, and the overflow was clipped instead of truncated. */
        .wb-columns,.wb-grid2 { grid-template-columns:minmax(0,1fr); }
        /* 项目 / 类型 / 优先级 stacked at 390 is three rows and most of a
           screen for three one-word answers. The project select keeps the
           full width — its options carry a project name — and the other two
           share the next row. */
        .wb-grid3 { grid-template-columns:minmax(0,1fr) minmax(0,1fr); }
        .wb-grid3 > :first-child { grid-column:1 / -1; }
        /* A 300px rail beside the body leaves the body 267px at 900 and 9px at
           390; below 900 the rail drops under the content and stops sticking. */
        .wb-room-layout { grid-template-columns:minmax(0,1fr); }
        .wb-room-facts { position:static; }
      }
      /* 自主度 and 截止日期 answer the same question — how may the team act,
         and by when — and each is one short control. Stacked they cost 61px
         of a dialog that is already 812 tall on an 844 screen. They stay
         paired below 900, but only while a date still reads in whole: the
         control has an intrinsic 133px at this font, and the dialog leaves
         vw − 84 for two columns and a 16px gap, so pairing needs 375. At 390
         that is 145 each and 2026/12/31 shows with its icon; at 320 it is
         110 and Chrome draws "2026/12/" — hence the lower bound. */
      @media (min-width:375px) and (max-width:900px) {
        .wb-execution-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
        /* Without this the date's 133px holds its track open and the two
           fields come out 131.5 / 158.5 — paired, but visibly not a pair. */
        .wb-execution-grid > .wb-field { min-width:0; }
      }
      @media (max-width:1100px) {
        .wb-board { flex-wrap:nowrap; overflow-x:auto; scroll-snap-type:x proximity;
          padding-bottom:10px; }
        /* Three whole lanes and a peek of the fourth, not three 200px lanes.
           At a fixed 200 the strip's leftover was whatever the width happened
           to allow: 34px of the next lane's header at 768, 16px at 960, 22px
           at 700 — the orphan glyph the phone block already calls a rendering
           bug, just on a wider screen. Sizing a lane to (width − 30) / 3.4
           keeps three lanes whole and a 76–112px slice of the fourth at every
           width in this range, which is wide enough to read as a lane and to
           say there is more to the right. */
        .wb-board-col { flex:0 0 calc((100% - 30px) / 3.4); }
        .wb-board-col[data-collapsed="true"] { flex:0 0 88px; }
        .wb-board-col { scroll-snap-align:start; }
      }
      /* A lane cut at the edge has to look scrollable, not broken. The fade
         appears on whichever edge still has lanes behind it, and only while
         the strip actually scrolls — a short board keeps clean edges. The
         panel decides that in JS (a zero-range scroll timeline would keep
         painting the fade with nothing there) and the classes follow. */
      /* Phones are where a lane is exactly one screen wide: fading there
         would dissolve the card's own edge, and the lead already says to
         swipe. The fade belongs to the narrow-desktop strip. */
      @media (min-width:721px) and (max-width:1100px) {
        .wb-board[data-edges="end"] {
          -webkit-mask-image:linear-gradient(to right, #000 0, #000 calc(100% - 26px), transparent 100%);
          mask-image:linear-gradient(to right, #000 0, #000 calc(100% - 26px), transparent 100%); }
        .wb-board[data-edges="start"] {
          -webkit-mask-image:linear-gradient(to right, transparent 0, #000 26px, #000 100%);
          mask-image:linear-gradient(to right, transparent 0, #000 26px, #000 100%); }
        .wb-board[data-edges="both"] {
          -webkit-mask-image:linear-gradient(to right, transparent 0, #000 22px, #000 calc(100% - 22px), transparent 100%);
          mask-image:linear-gradient(to right, transparent 0, #000 22px, #000 calc(100% - 22px), transparent 100%); }
      }
      @media (max-width:1080px) {
      }
      @media (max-width:640px) {
        .wb-header { padding:12px 14px 8px; }
        .wb-brand p { display:none; }
        .wb-header-actions { width:100%; justify-content:flex-start; gap:6px; }
        /* English labels are longer than Chinese ones, so at 390 the six tabs
           overflowed a scroller with no affordance and Settings fell outside
           the screen. Wrap instead: every destination stays visible. */
        .wb-tabs { margin:0 14px; max-width:calc(100% - 28px); flex-wrap:wrap; }
        .wb-tab-spacer { display:none; }
        .wb-tab { height:44px; padding:0 12px; }
        /* Quiet-until-hover is a pointer affordance; on touch the row actions
           have to look tappable without a hover to reveal them. */
        .wb-project-actions .wb-btn { border-color:var(--wb-line-strong);
          background:var(--wb-surface); color:var(--wb-ink); }
        .wb-project-actions .wb-btn-danger { color:var(--wb-danger); border-color:color-mix(in srgb, var(--wb-danger) 35%, transparent); }
        /* Filters pair up instead of each owning a line: two selects share
           row one, the toggles share row two. */
        .wb-toolbar .wb-input { min-height:40px; }
        /* An input-and-button row ("New project") with a 16px field no longer
           fits: the field takes the row and the button wraps under it. */
        .wb-inline { flex-wrap:wrap; }
        .wb-inline > .wb-input { flex:1 1 140px; min-width:0; }
        /* Typing and choosing are the same reach as tapping a button: a 30px
           field was the one control still sized for a mouse. 16px is also the
           size below which iOS zooms the page when a field takes focus. */
        .wb-input, .wb-select { min-height:40px; font-size:16px; }
        .wb-textarea { min-height:96px; }
        /* Five labels do not fit a phone row. Wrapping kept them whole, but
           the fifth landed alone on a second line where it read as body text;
           the strip now stays one row and scrolls sideways, the same gesture
           the plan map already teaches. */
        .wb-subtabs { display:inline-flex; align-self:flex-start; max-width:100%; box-sizing:border-box;
        gap:0; padding:4px; border-radius:var(--dsw-radius-lg); background:var(--wb-surface-2); margin:4px 0 12px; }
        .wb-subtabs::-webkit-scrollbar { display:none; }
        .wb-subtab { flex:0 0 auto; border:0; background:transparent; height:30px; padding:0 12px;
        font-size:13px; line-height:20px; cursor:pointer; color:var(--wb-ink-soft);
        border-radius:var(--dsw-radius-md); white-space:nowrap;
        transition:color .18s ease, background-color .18s ease; }
        /* The strip hides its scrollbar, so without a fade the fifth tab
           (中文) or the last two (英文) simply stopped at the card's edge and
           the section they name looked absent. Same edges, same 20px, as the
           board's lanes. */
        .wb-subtabs[data-edges="end"] {
          -webkit-mask-image:linear-gradient(to right, #000 0, #000 calc(100% - 20px), transparent 100%);
          mask-image:linear-gradient(to right, #000 0, #000 calc(100% - 20px), transparent 100%); }
        .wb-subtabs[data-edges="start"] {
          -webkit-mask-image:linear-gradient(to right, transparent 0, #000 20px, #000 100%);
          mask-image:linear-gradient(to right, transparent 0, #000 20px, #000 100%); }
        .wb-subtabs[data-edges="both"] {
          -webkit-mask-image:linear-gradient(to right, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%);
          mask-image:linear-gradient(to right, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%); }
        /* The project form card takes the full column on a phone, and its
           fields keep the touch size the 32px desktop rule would undo. */
        .wb-form-card { max-width:none; }
        .wb-form-card .wb-input { min-height:40px; }
        .wb-form-card .wb-textarea { min-height:96px; }
        /* The primary action stays put while the form scrolls: on a phone the
           dialog fills most of the screen and the buttons used to scroll out. */
        /* A field focused near the end landed under the sticky action bar and
           the reader typed blind; the scrollport reserves the bar's height. */
        .wb-modal { max-height:calc(100vh - 32px); padding-top:0; padding-bottom:0;
          scroll-padding-bottom:184px; }
        /* Title and close stay reachable while the form scrolls; so does the
           primary action, which used to sit below the fold on a short screen. */
        .wb-modal:not(.wb-palette) > .wb-modal-head { position:sticky; top:0; z-index:2;
          margin:0 -24px; padding:16px 24px 10px; background:var(--dsw-alias-bg-layer-2,#ffffff);
          border-bottom:0.5px solid var(--wb-line); }
        .wb-modal > .wb-modal-actions { position:sticky; bottom:0; z-index:2;
          margin:0 -24px; padding:12px 24px calc(12px + env(safe-area-inset-bottom));
          background:var(--dsw-alias-bg-layer-2,#ffffff); border-top:0.5px solid var(--wb-line); }
        /* The discard confirm is its own alert strip, not the form's footer:
           it keeps the accent tint it has on a desktop. */
        .wb-modal > .wb-modal-actions.wb-discard { background:var(--wb-warn-tertiary);
          border-top:0.5px solid color-mix(in srgb, var(--wb-warn) 40%, transparent); }
        /* The zeroed padding above is the sticky bars' to carry. A dialog with
           no head (the destructive confirm) has no bar, so its first line was
           left touching the top edge — the title sat at the same y as the
           rounded corner. */
        .wb-modal > :first-child:not(.wb-modal-head) { margin-top:18px; }
        .wb-toolbar > .wb-select { order:1; flex:1 1 40%; min-width:0; }
        .wb-toolbar > .wb-btn { order:2; flex:0 0 auto; }
        .wb-toolbar > .wb-muted { order:3; flex:1 1 100%; }
        /* The list's count answers the filters beside it. Forced onto its own
           full-width row it read as a caption for the whole page and pushed
           the first task down a line. The board's hidden-count sentence joins
           it — with the short wording, which is what makes the row possible. */
        .wb-toolbar > .wb-toolbar-count { order:2; flex:0 0 auto; margin-left:auto; }
        .wb-toolbar > [data-testid="board-hidden-count"] { order:3; flex:0 0 auto;
          margin-left:auto; }
        .wb-hidden-long { display:none; }
        .wb-hidden-short { display:inline; }
        .wb-toolbar > .wb-toolbar-more { order:4; }
        /* A filesystem path needs the whole row on a phone; a 120px label
           column broke it mid-word. */
        .wb-kv { gap:10px; }
        .wb-kv > div { grid-template-columns:1fr; gap:2px; }
        .wb-settings-fields { grid-template-columns:1fr; max-width:none; }
        /* The English room is wider than a phone, so the strip scrolls
           sideways rather than wrapping a label onto a second row. */
        .wb-room-nav { flex-wrap:nowrap; overflow-x:auto;
          overscroll-behavior-x:contain; scrollbar-width:none;
          scroll-padding-inline:4px; }
        .wb-room-nav::-webkit-scrollbar { display:none; }
        /* overflow-x:auto also clips the 2px ring's 2px offset. */
        .wb-room-nav .wb-room-tab:focus-visible { outline-offset:-2px; }
        /* The dependency picker's select is as wide as its longest "title ·
           status · time" option, which pushed its card to 463px on a 337px
           screen. The select takes the card's width and the action wraps under. */
        .wb-dependency-grid > .wb-section { min-width:0; }
        .wb-dependency-grid .wb-inline { flex-wrap:wrap; }
        .wb-dependency-grid .wb-select { flex:1 1 100%; width:100%; min-width:0; }
        .wb-dependency-grid .wb-btn { flex:1 1 100%; justify-content:center; }
        /* Two 40px-tall verdict buttons need 276px; the criterion keeps 213 at
           320, so they stack instead of running off the screen. */
        .wb-criterion-actions { flex-wrap:wrap; }
        /* Note on its own line, verdicts side by side underneath: squeezing the
           note next to two buttons cut its placeholder to "证据说明（…". */
        .wb-criteria .wb-note { flex:1 1 100%; }
        .wb-criteria .wb-criterion-actions .wb-btn { flex:1 1 0; }
        /* A timeline row is one line on a desktop; on a phone the event is
           allowed two, because a truncated "进行中 → 待输入 · 受保护动作…" says
           nothing. The dot stays with the first line. */
        .wb-event-text { white-space:normal; overflow:visible; }
        /* Same for the verifier's note: "本地执行器完成「功能开发」但未给出…" cut at
           the phone's edge hides the reason the criterion is inconclusive. */
        .wb-verification-note { white-space:normal; overflow:visible; }
        /* A phone turns the revision row into two columns: the summary keeps
           the width, the toggle and time sit under it, right-aligned. */
        .wb-timeline li.wb-revision-item { display:grid;
          grid-template-columns:auto minmax(0,1fr); gap:3px 8px; }
        .wb-revision-item .wb-dot { grid-column:1; grid-row:1; margin-top:5px; }
        .wb-revision-body { grid-column:2; grid-row:1; }
        .wb-revision-meta { display:flex; grid-column:2; grid-row:2;
          justify-content:flex-end; align-items:center; gap:8px; }
        .wb-revision-item .wb-muted { white-space:nowrap; }
        .wb-btn, .wb-composer-controls .wb-btn, .wb-link, .wb-seg { min-height:40px; }
        /* The lane's minus is a glyph, not a label: the shared 24px floor
           would leave a 24px sliver in a 40px row, so on a phone it takes the
           same width as every other button. */
        .wb-board-collapse { min-width:40px; }
        /* Two selects side by side at 390 cut the project name to
           "不归属项目（收件箱…", and the primary action then sits alone on a
           third line looking optional. One control per line. */
        .wb-composer-field { flex:1 1 100%; min-width:0; max-width:none; }
        .wb-composer-controls .wb-btn { flex:1 1 100%; }
        /* A phone has no ⌘: the cap would only tell the reader about a key
           that is not there, so it goes the way of the ⌘K prefix. */
        .wb-composer-send { flex:1 1 100%; }
        .wb-kbd { display:none; }
        /* The × is the only way out of the dialog that needs no reading; a 27px
           glyph is a miss on a phone, so it gets the full touch target. */
        .wb-modal-close { min-width:44px; min-height:44px; font-size:20px; }
        /* One action row instead of three: wrapping cost ~90px of a 844px
           screen, and the ⌘K prefix means nothing without a keyboard. */
        .wb-search-key { display:none; }
        /* Tighter buttons buy the row back: the primary action must stay
           fully visible, not scroll under the edge. */
        .wb-header-actions .wb-btn { padding:0 9px; }
        .wb-header-actions { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; padding-bottom:2px; }
        .wb-header-actions::-webkit-scrollbar { display:none; }
        /* A waiting item keeps its title on its own line; the actions move
           below it instead of squeezing the title to a stub. */
        .wb-focus-row { flex-wrap:wrap; row-gap:6px; }
        .wb-focus-open { flex:1 1 100%; }
        /* With a checkbox in front of it the title keeps the rest of the line;
           a 100% title would push the box onto a line of its own. */
        .wb-inbox-row .wb-focus-open { flex:1 1 calc(100% - 30px); }
        .wb-inbox-check { width:20px; height:20px; }
        .wb-inbox-bulk .wb-inline { margin-left:0; }
        /* Time and action share the line under the title, as one right-aligned
           cluster: the age stays beside its button instead of drifting to the
           far margin where it would read as the next row's label. */
        .wb-focus-trail { flex-direction:row; align-items:center; gap:10px;
          width:100%; justify-content:flex-end; flex-wrap:wrap; row-gap:6px;
          margin-top:2px; }
        /* No hover on touch: the action has to look like a button at rest, and
           the quiet 28px it shrank to on desktop is under the touch minimum. */
        .wb-focus-trail .wb-btn:not(.wb-btn-primary) { border-color:var(--wb-line-strong);
          background:var(--wb-surface); color:var(--wb-ink);
          min-height:40px; padding:6px 14px; font-size:13px; }
        /* A page head is a title block with a count beside it; at 390 the count
           took 80px, so the lead broke at "同一个项目 / 里。" The count moves
           under the lead instead of competing with it. */
        .wb-focus-head { flex-direction:column; align-items:flex-start; gap:8px; }
        /* One column per swipe: at 200px a card's title broke at the second
           comma and the next column was cut mid-word. A 26px peek left an
           orphan glyph of the next heading, which reads as a rendering bug;
           the lead says "左右滑动看其它列", so the swipe is the hint. */
        .wb-board-col { flex:0 0 100%; }
        /* A lane is the whole screen here, so stretching it to the tallest
           lane would only add blank trough to scroll past. */
        .wb-board-col:not([data-collapsed="true"]) { align-self:flex-start; }
        /* There is no tooltip on a phone: a lead cut at the card edge cannot
           be read anywhere, so it takes a second line and clamps there. */
        .wb-project-lead { white-space:normal; display:-webkit-box;
          -webkit-box-orient:vertical; -webkit-line-clamp:2; }
        /* The adapter note names the config key that turns the adapter on;
           "在 bundle 配置中设置" without the rest tells nobody anything. */
        .wb-adapter-hint { white-space:normal; overflow:visible; }
        /* At 305px the pill's 60px left the hint 237px, and the note broke with
           one character stranded under it. The state moves below the note
           instead; the row grows by one line and reads in order. */
        .wb-adapter-row { flex-direction:column; align-items:stretch; gap:2px; }
        .wb-adapter-row .wb-pill { align-self:flex-start; }
        .wb-focus-row > .wb-inline { flex:1 1 100%; }
        /* 11px helper text is comfortable on a desktop and tiny on a phone;
           lift the small-text scale one step without touching headings. */
        .wb-small, .wb-btn-small, .wb-hint, .wb-field,
        .wb-brand p { font-size:12px; }
      }
      /* Below 360px the single header row cannot hold every control; wrapping
         keeps the primary action readable instead of scrolling it under the edge. */
      @media (max-width:359px) {
        .wb-header-actions { flex-wrap:wrap; row-gap:6px; overflow:visible; }
      }
      /* Command bar. The palette is a keyboard-first surface: one input, one
         list, and every row a real destination. */
      .wb-btn-search { font-variant-numeric:tabular-nums; letter-spacing:.01em; }
      .wb-btn-on { background:var(--wb-toggle-on); border-color:transparent; color:var(--wb-ink);
        box-shadow:inset 0 0 0 0.5px var(--wb-toggle-on-stroke); }
      /* A toggle reads as a filter, not as an unlabelled box: a status dot
         before the word fills in when the filter is on. */
      .wb-toolbar > .wb-btn { display:inline-flex; align-items:center; gap:7px; }
      .wb-filter-dot { width:6px; height:6px; border-radius:50%; flex:none;
        background:currentColor; opacity:.3; }
      .wb-btn-on .wb-filter-dot { opacity:1; background:var(--wb-accent); }
      .wb-palette { width:min(620px,100%); padding:0 0 8px; align-self:flex-start; margin-top:12vh; }
      .wb-palette .wb-modal-head { padding:10px 12px; border-bottom:0.5px solid var(--wb-line); }
      /* The field is the dialog. Left alone a native input sizes itself to
         20 characters: 164px inside a 620px shell, so 405px of empty space
         sat between the caret and the ×, and the placeholder ended exactly
         at the cut. On a phone the same 164px sat in a 342px shell. */
      .wb-palette-input { flex:1 1 auto; min-width:0; font-size:14px; border:0;
        background:transparent; padding:6px 4px; outline:none; }
      /* No top padding: the first group's caption carries it, so a stuck
         caption covers the scrollport's edge instead of leaving a 4px slit
         where the row above it shows through. */
      .wb-palette-list { max-height:min(62vh,520px); overflow:auto; padding:0 6px 4px; }
      /* Set by the palette while the list still has rows below the fold. */
      .wb-palette-list.wb-palette-more {
        -webkit-mask-image:linear-gradient(to bottom, #000 0, #000 calc(100% - 22px), transparent 100%);
        mask-image:linear-gradient(to bottom, #000 0, #000 calc(100% - 22px), transparent 100%); }
      .wb-palette-group { padding:1px 0 3px; }
      /* The caption sits on the same x as the row text it names, not on the
         hover pill's left edge (measured 433 against 434). It also stays put
         while its group scrolls — the spacing above it is padding, not margin,
         so rows cannot peek through the strip the sticky box leaves behind. */
      /* -2px, not 0: the group's own 2px top padding sits above the caption, so
         a stuck caption at 0 left a slit where the previous row's text showed
         through. Pulling the sticky edge up by that padding closes it. */
      .wb-palette-group-label { position:sticky; top:-2px; z-index:1;
        margin:0 0 2px; padding:7px 9px 2px; background:var(--dsw-alias-bg-layer-2,#ffffff);
        font-size:12px; letter-spacing:.08em; text-transform:uppercase;
        color:var(--wb-ink-soft); }
      /* A result is a task, a project or a capability — the same things the
         cards behind this dialog list at 13.5. Left on the dialog's inherited
         16 it was two and a half points bigger than the titles it names, and
         every row stood 37 tall. */
      .wb-palette-row { display:flex; align-items:baseline; gap:10px; width:100%; padding:6px 9px;
        border:0; border-radius:var(--dsw-radius-sm); background:transparent; text-align:left; cursor:pointer;
        color:var(--wb-ink); font:inherit; font-size:14px; }
      .wb-palette-row-active { background:var(--wb-tint); }
      .wb-palette-row-label { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wb-palette-row-main { display:flex; align-items:baseline; gap:8px; flex:1 1 auto; min-width:0; }
      /* The page the panel is already showing. A quiet pill, not a highlighted
         row: it is information about where you are, not a suggestion to go. */
      .wb-palette-row-here { flex:none; align-self:center; padding:2px 6px; border-radius:999px;
        border:0.5px solid var(--wb-line-strong); color:var(--wb-ink-soft);
        font-size:11px; line-height:1.2; }
      .wb-palette-row .wb-small { flex:none; max-width:45%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      /* A hairline above the hint keeps the keyboard legend from reading as a
         sliced last row of the list. */
      .wb-palette-hint { margin:0; padding:8px 12px 0; border-top:0.5px solid var(--wb-line);
        font-size:12px; color:var(--wb-ink-soft); }
      /* Why a row matched is part of the answer, especially for a status word
         like 待审查 that only appears in the secondary line. */
      .wb-palette-hit { background:color-mix(in srgb, var(--wb-accent) 18%, transparent); color:inherit; border-radius:var(--dsw-radius-xs);
        padding:0 1px; box-shadow:0 0 0 1px color-mix(in srgb, var(--wb-accent) 18%, transparent); }
      .wb-palette-empty { display:flex; flex-direction:column; align-items:flex-start;
        gap:10px; padding:16px 14px; }
      .wb-palette-empty p { margin:0; }
      /* The app's empty states lead with a 14px ink line and a soft sentence
         under it; this one inherited the dialog's 16px and said
         "没有匹配项" in the softest colour — the largest, quietest text on
         the screen. */
      .wb-palette-empty > p:first-child { font-size:14px; font-weight:600;
        color:var(--wb-ink); }
      /* On a phone the meta line ("进行中 · 收件箱 · 11月19日 01:12") needs more
         room than half the row, and the date was being cut mid-digit. Two
         lines keep every part of it whole; the label is still one line. */
      @media (max-width:480px) {
        .wb-palette-row { flex-direction:column; align-items:stretch; gap:2px;
          padding:8px 9px; min-height:44px; justify-content:center; }
        .wb-palette-row .wb-small { max-width:100%; flex:0 0 auto; }
        .wb-palette-row-main { flex:0 0 auto; }
      }
      .wb-palette-hint-touch { display:none; }
      @media (hover:none), (max-width:640px) {
        .wb-palette-hint-pointer { display:none; }
        .wb-palette-hint-touch { display:inline; }
      }
      /* Answer dialog: the question, the cost of silence, then the reply. */
      .wb-modal-narrow { width:min(560px,100%); }
      .wb-answer-context { display:flex; flex-direction:column; gap:8px; margin:2px 0 10px;
        padding:10px 12px; border-radius:var(--dsw-radius-md); background:var(--wb-canvas);
        border:0.5px solid var(--wb-line); }
      .wb-answer-work { margin:0; font-size:14px; font-weight:600; }
      .wb-answer-block { display:flex; flex-direction:column; gap:2px; }
      .wb-answer-label { font-size:12px; letter-spacing:.06em; text-transform:uppercase; color:var(--wb-ink-soft); }
      .wb-answer-block p { margin:0; font-size:13px; line-height:1.5; }
      /* Two-step composer. The step rail is a progress statement, not a tab
         bar: it must read at a glance which half of the decision is open. */
      .wb-modal-sub { margin:1px 0 0; font-size:12px; color:var(--wb-muted-color); }
      .wb-modal-wide { width:min(820px,100%); }
      .wb-steps { display:flex; gap:16px; list-style:none; margin:0; padding:0 2px; }
      .wb-step { display:flex; align-items:center; gap:7px; font-size:12px;
        color:var(--wb-ink-soft); }
      .wb-step-n { display:inline-flex; align-items:center; justify-content:center;
        width:18px; height:18px; border-radius:50%; border:1px solid var(--wb-line);
        font-size:12px; font-variant-numeric:tabular-nums; }
      .wb-step-active { color:var(--wb-ink); font-weight:600; }
      .wb-step-active .wb-step-n { background:var(--wb-primary); border-color:var(--wb-primary);
        color:var(--wb-on-primary); }
      .wb-step-done .wb-step-n { border-color:var(--wb-accent); color:var(--wb-accent-text); }
      .wb-plan-card { border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-md); padding:11px 13px;
        background:var(--wb-canvas); display:flex; flex-direction:column; gap:8px; }
      .wb-plan-route { display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; }
      .wb-plan-label { font-size:12px; letter-spacing:.07em; text-transform:uppercase;
        color:var(--wb-ink-soft); }
      .wb-plan-stages { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:5px; }
      .wb-plan-stage { display:flex; gap:8px; align-items:flex-start; }
      .wb-stage-n { display:inline-flex; align-items:center; justify-content:center; flex:none;
        width:18px; height:18px; border-radius:var(--dsw-radius-sm); background:var(--wb-accent-soft);
        color:var(--wb-accent-text); font-size:12px; font-variant-numeric:tabular-nums; }
      .wb-stage-body { display:flex; flex-direction:column; gap:1px; min-width:0; }
      .wb-plan-card p { margin:0; }
      /* Board: lanes, density, per-card order controls, batch bar. */
      .wb-lanes { display:flex; flex-direction:column; gap:14px; }
      .wb-lane { display:flex; flex-direction:column; gap:8px; }
      .wb-lane-head { align-self:flex-start; padding:2px 6px 2px 0; border-radius:var(--dsw-radius-sm); }
      .wb-lane-drop .wb-lane-head { background:color-mix(in srgb, var(--wb-accent) 12%, transparent);
        box-shadow:0 0 0 1px var(--wb-accent); }
      .wb-lane-dropzone { border:1px dashed var(--wb-line-strong); border-radius:var(--dsw-radius-md);
        padding:14px 12px; }
      .wb-lane-drop .wb-lane-dropzone { border-color:var(--wb-accent);
        background:color-mix(in srgb, var(--wb-accent) 8%, var(--wb-surface)); }
      .wb-agent-chip { display:inline-flex; align-items:center; padding:1px 6px; border-radius:999px;
        font-size:11px; background:var(--wb-accent-soft); color:var(--wb-accent-text); }
      .wb-lane-title { margin:2px 0 0; font-size:12px; font-weight:600; letter-spacing:.06em;
        color:var(--wb-ink-faint);
        text-transform:uppercase; color:var(--wb-ink-soft); }
      .wb-board-card { position:relative; }
      .wb-card-order { display:inline-flex; gap:2px; }
      .wb-icon-btn { border:0.5px solid var(--wb-line); background:transparent; color:var(--wb-ink-soft);
        border-radius:var(--dsw-radius-sm); width:26px; height:26px; line-height:1; cursor:pointer; font-size:12px;
        padding:0; display:inline-flex; align-items:center; justify-content:center; }
      .wb-icon-btn:hover:not([disabled]) { color:var(--wb-ink); border-color:var(--wb-ink-soft); }
      .wb-icon-btn[disabled] { opacity:.35; cursor:default; }
      /* The checkbox used to be a stretched item in the card's column flow: a
         full-width box with the glyph painted in the middle, so every card in
         selection mode opened with a tick floating above its title. Pinned to
         the corner it costs no height and the title keeps its first line. */
      .wb-card-check { position:absolute; top:9px; right:9px; z-index:2; margin:0;
        width:15px; height:15px; accent-color:var(--wb-check); cursor:pointer; }
      .wb-card-check + .wb-card-row { padding-right:30px; }
      /* A ticked card has to look chosen: the mark alone sat in a 9px corner
         while the rest of the card stayed identical to its neighbours. */
      .wb-board-card-on { border-color:color-mix(in srgb, var(--wb-accent) 45%, var(--wb-line-strong));
        background:color-mix(in srgb, var(--wb-accent) 4%, var(--wb-surface)); }
      /* Moving one card is not what selection mode is for; the footer only
         crowded the card, and its select cannot start a drag anyway. */
      .wb-board-card-select .wb-card-foot { display:none; }
      @media (hover:none), (max-width:640px) {
        .wb-card-check { top:7px; right:7px; width:19px; height:19px; }
        .wb-card-check + .wb-card-row { padding-right:34px; }
      }
      .wb-card-drop-before { box-shadow:0 -2px 0 0 var(--wb-accent); }
      .wb-batchbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap;
        padding:8px 12px; border-radius:var(--dsw-radius-md);
        /* Opaque, unlike the accent tint it is mixed from: the strip now
           stays put while the board scrolls, so cards pass underneath it. */
        background:color-mix(in srgb, var(--wb-accent) 12%, var(--wb-surface));
        border:0.5px solid var(--wb-accent); font-size:12px;
        /* Selection mode is a mode: its actions belong on screen until you
           leave it. Sticking to both edges does that in one rule — on a short
           phone the strip starts below the fold and bottom:8 lifts it into
           view at once; once the board scrolls, top:0 holds it. */
        position:sticky; top:0; bottom:8px; z-index:6; }
      /* Leaving the mode sits apart from the actions on the selection. */
      .wb-batchbar > .wb-btn:last-child { margin-left:auto; }
      /* Nothing chosen yet: this strip is an instruction, not a result, so it
         stays on the neutral tint instead of shouting in the accent. */
      .wb-batchbar-idle { background:color-mix(in srgb, var(--wb-ink) 4%, var(--wb-surface));
        border-color:var(--wb-line); color:var(--wb-ink-soft); }
      .wb-name-input { max-width:200px; }
      .wb-density-compact .wb-board-card { padding:3px 5px; }
      .wb-density-compact .wb-task-title { font-size:12px; }
      .wb-density-compact .wb-card-row { gap:4px; padding:3px 4px; }
      .wb-density-compact .wb-muted.wb-small { font-size:10px; }
      /* Deliverable review */
      .wb-review-chip { display:inline-flex; align-items:center; padding:1px 7px; border-radius:999px;
        font-size:12px; border:0.5px solid var(--wb-line); color:var(--wb-ink-soft); white-space:nowrap; }
      /* The three review states take the same hues as the status family:
         amber for waiting on a person, green for accepted, red for changes
         requested. */
      .wb-review-pending { color:var(--wb-st-awaiting_input); border-color:color-mix(in srgb, var(--wb-st-awaiting_input) 40%, transparent); background:color-mix(in srgb, var(--wb-st-awaiting_input) 10%, transparent); }
      .wb-review-accepted { color:var(--wb-st-completed); border-color:color-mix(in srgb, var(--wb-st-completed) 40%, transparent); background:color-mix(in srgb, var(--wb-st-completed) 10%, transparent); }
      .wb-review-changes_requested { color:var(--wb-st-blocked); border-color:color-mix(in srgb, var(--wb-st-blocked) 40%, transparent); background:color-mix(in srgb, var(--wb-st-blocked) 10%, transparent); }
      .wb-deliverable { align-items:center; padding:10px 4px; }
      /* Files read as one list: a hairline between rows instead of a gap. */
      .wb-deliverables { gap:0; }
      .wb-deliverable + .wb-deliverable { border-top:0.5px solid var(--wb-line); }
      .wb-deliverable .wb-inline { gap:10px; flex:none; }
      /* A review note is a sentence, not a column: it takes the next line
         instead of squeezing the size/status/timestamp off their alignment. */
      .wb-deliverable-body { display:flex; align-items:baseline; gap:8px; min-width:0;
        flex:1 1 auto; flex-wrap:wrap; }
      .wb-deliverable-note { flex:1 1 100%; }
      .wb-deliverable-origin { color:var(--wb-muted-color); }
      /* At 305px the single row wrapped wherever it ran out: "v1" alone on one
         line, the review chip on the next, the timestamp floating between.
         The phone gets a fixed shape — title, then type/size/version with the
         verdict, then the timestamp and 预览 — instead of the leftovers. */
      @media (max-width:560px) {
        .wb-deliverable { display:grid; grid-template-columns:minmax(0,1fr) auto;
          column-gap:10px; align-items:start; padding:12px 2px; }
        .wb-deliverable-body { grid-column:1; row-gap:4px; }
        .wb-deliverable-body .wb-row-title { flex:1 1 100%; white-space:normal;
          overflow:visible; overflow-wrap:anywhere; }
        .wb-deliverable-meta { white-space:nowrap; }
        /* Timestamp over its button in one right-hand rail: the row keeps two
           blocks instead of three stacked bands. */
        .wb-deliverable .wb-inline { grid-column:2; flex-direction:column;
          align-items:flex-end; gap:8px; margin:0; }
      }
      /* A simulator receipt is not a work product; the note has to read as a
         warning at a glance, not as another muted paragraph. */
      .wb-sim-note { display:flex; flex-direction:column; gap:2px; margin:10px 0 0;
        padding:8px 10px; border-radius:var(--dsw-radius-sm); font-size:12px; line-height:1.5;
        color:var(--wb-ink); background:color-mix(in srgb, var(--wb-st-awaiting_input) 8%, transparent);
        border:0.5px solid color-mix(in srgb, var(--wb-st-awaiting_input) 35%, transparent); }
      .wb-sim-note strong { font-weight:600; }
      .wb-deliverable-preview { max-height:64vh; overflow:auto; border:0.5px solid var(--wb-line);
        border-radius:var(--dsw-radius-md); background:var(--wb-canvas); padding:14px 18px 22px;
        overscroll-behavior:contain; scroll-behavior:smooth; }
      .wb-deliverable-content { margin:0; white-space:pre-wrap; overflow-wrap:anywhere;
        font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size:12px; line-height:1.55; }
      .wb-deliverable-image { max-width:100%; border-radius:var(--dsw-radius-sm); display:block; }
      .wb-deliverable-pdf { width:100%; height:62vh; border:0; display:block; background:#fff;
        border-radius:var(--dsw-radius-sm); }
      .wb-office-preview { display:flex; flex-direction:column; gap:10px; }
      .wb-office-doc { display:flex; flex-direction:column; gap:8px; }
      .wb-office-heading { margin:6px 0 0; line-height:1.35; font-weight:600; }
      .wb-office-h1 { font-size:20px; } .wb-office-h2 { font-size:17px; }
      .wb-office-h3 { font-size:15px; } .wb-office-h4, .wb-office-h5, .wb-office-h6 { font-size:13px; }
      .wb-office-para { margin:0; line-height:1.6; white-space:pre-wrap; overflow-wrap:anywhere; }
      .wb-office-slides, .wb-office-sheets { display:flex; flex-direction:column; gap:12px; }
      .wb-office-slide { padding:12px 14px; border:0.5px solid var(--wb-line);
        border-radius:var(--dsw-radius-sm); background:var(--wb-surface); }
      .wb-office-slide-title, .wb-office-sheet-title { margin:0 0 6px; font-size:12px;
        font-weight:600; color:var(--wb-muted); }
      .wb-office-table-wrap { overflow:auto; max-width:100%; }
      .wb-office-table { border-collapse:collapse; font-size:12px; min-width:0; }
      .wb-office-table td { padding:4px 8px; border:0.5px solid var(--wb-line); vertical-align:top;
        white-space:pre-wrap; overflow-wrap:anywhere; max-width:320px; }
      .wb-version-bar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:8px 0 0; }
      .wb-version-select { flex:0 1 240px; width:auto; }
      .wb-version-compare { display:flex; flex-direction:column; gap:8px; }
      .wb-version-diff { display:flex; flex-direction:column; font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size:12px; line-height:1.5; }
      .wb-version-line { display:flex; gap:6px; padding:1px 6px; border-radius:2px; }
      .wb-version-line-add { background:color-mix(in srgb, var(--wb-tone-ok, #2f8f5b) 14%, transparent); }
      .wb-version-line-del { background:color-mix(in srgb, var(--wb-tone-danger, #c0392b) 12%, transparent); }
      .wb-version-sign { flex:0 0 10px; color:var(--wb-muted); user-select:none; }
      .wb-version-line-add .wb-version-sign { color:var(--wb-tone-ok, #2f8f5b); }
      .wb-version-line-del .wb-version-sign { color:var(--wb-tone-danger, #c0392b); }
      .wb-version-text { flex:1 1 auto; min-width:0; white-space:pre-wrap; overflow-wrap:anywhere; }
      /* Diff review: a file rail beside the lines, so a long change set can be
         walked file by file. Colour is only ever a tint behind the line — the
         + and − markers carry the meaning for anyone who cannot see it. */
      .wb-modal-wide.wb-modal-diff { width:min(1100px,100%); }
      .wb-diff { display:flex; flex-direction:column; gap:12px; min-width:0; }
      .wb-diff-summary { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .wb-diff-body { display:grid; grid-template-columns:minmax(0,220px) minmax(0,1fr);
        gap:14px; align-items:start; }
      @media (max-width:720px) { .wb-diff-body { grid-template-columns:minmax(0,1fr); } }
      .wb-diff-files { display:flex; flex-direction:column; gap:2px; position:sticky; top:0; }
      .wb-diff-file-link { display:flex; align-items:baseline; gap:6px; width:100%; text-align:left;
        padding:4px 6px; border:0; border-radius:var(--dsw-radius-sm); background:transparent; color:inherit;
        cursor:pointer; font:inherit; font-size:12px; }
      .wb-diff-file-link:hover { background:var(--wb-tint); }
      .wb-diff-status { flex:none; font-size:11px; padding:0 5px; border-radius:var(--dsw-radius-xs);
        border:0.5px solid var(--wb-line); color:var(--wb-ink-soft); white-space:nowrap; }
      .wb-diff-status-A { color:var(--wb-st-completed); border-color:color-mix(in srgb, var(--wb-st-completed) 40%, transparent); }
      .wb-diff-status-D { color:var(--wb-st-blocked); border-color:color-mix(in srgb, var(--wb-st-blocked) 40%, transparent); }
      .wb-diff-status-R { color:var(--wb-st-awaiting_input); border-color:color-mix(in srgb, var(--wb-st-awaiting_input) 40%, transparent); }
      .wb-diff-path { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis;
        white-space:nowrap; font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); }
      .wb-diff-stat { flex:none; font-variant-numeric:tabular-nums; color:var(--wb-ink-soft); font-size:11px; }
      .wb-diff-open { flex:none; font-size:11px; color:var(--wb-st-awaiting_input); }
      .wb-diff-content { display:flex; flex-direction:column; gap:16px; min-width:0; }
      .wb-diff-file { min-width:0; }
      .wb-diff-file-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap;
        padding:6px 0; border-bottom:0.5px solid var(--wb-line); }
      .wb-diff-table { width:100%; border-collapse:collapse; table-layout:fixed;
        font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size:12px; line-height:1.5; }
      .wb-diff-no { width:44px; padding:0 6px; text-align:right; vertical-align:top;
        color:var(--wb-muted-color); font-variant-numeric:tabular-nums; user-select:none; }
      .wb-diff-mark { width:16px; text-align:center; vertical-align:top; color:var(--wb-ink-soft);
        user-select:none; }
      .wb-diff-text { white-space:pre-wrap; overflow-wrap:anywhere; vertical-align:top; }
      .wb-diff-act { width:24px; vertical-align:top; text-align:center; }
      /* visibility:hidden took the button out of the tab order, so :focus
         could never fire and a keyboard reader had no way to comment on a
         line. Opacity keeps it focusable and hit-testable while invisible. */
      .wb-diff-add { border:0; background:transparent; color:var(--wb-ink-soft); cursor:pointer;
        font:inherit; line-height:1; padding:0 4px; border-radius:var(--dsw-radius-xs); opacity:0; }
      .wb-diff-line:hover .wb-diff-add, .wb-diff-add:focus,
      .wb-diff-add:focus-visible { opacity:1; }
      .wb-diff-line-add { background:var(--dsw-alias-file-diff-added-bg,#e6f4e7); }
      .wb-diff-line-add .wb-diff-no { background:var(--dsw-alias-file-diff-added-gutter,#edf7ed); }
      .wb-diff-line-add .wb-diff-mark { color:var(--dsw-alias-file-diff-added-marker,#01a201); }
      .wb-diff-line-del { background:var(--dsw-alias-file-diff-deleted-bg,#fce6e2); }
      .wb-diff-line-del .wb-diff-no { background:var(--dsw-alias-file-diff-deleted-gutter,#fdece9); }
      .wb-diff-line-del .wb-diff-mark { color:var(--dsw-alias-file-diff-deleted-marker,#ba2723); }
      .wb-diff-hunk td { padding:2px 6px; color:var(--wb-ink-soft);
        border-top:0.5px solid var(--wb-line); }
      .wb-diff-thread-row td { padding:0; }
      .wb-diff-thread { display:flex; flex-direction:column; gap:6px; padding:8px 10px;
        border-left:2px solid var(--wb-line-strong); }
      .wb-diff-comment { display:flex; flex-direction:column; gap:2px; }
      .wb-diff-comment-resolved { opacity:.6; }
      .wb-diff-comment-body { margin:0; white-space:pre-wrap; overflow-wrap:anywhere;
        font-family:inherit; font-size:13px; }
      .wb-diff-draft { display:flex; flex-direction:column; gap:6px; }
      .wb-run-merge { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-run-merge-cmd { font-family:var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size:12px;
        padding:1px 6px; border-radius:var(--dsw-radius-sm); border:0.5px solid var(--wb-line); overflow-wrap:anywhere; }
      /* Rendered markdown is a reading surface: a document measure, a heading
         hierarchy that starts somewhere, and a rail that says what is below
         the fold. Hairlines instead of boxes; the accent appears only on a
         quote rule, a marker and a link underline. */
      .wb-md-preview { display:flex; flex-direction:column; min-height:0; }
      .wb-md-bar { display:flex; align-items:center; justify-content:space-between; gap:12px;
        margin:0 0 16px; padding:0 0 10px; border-bottom:0.5px solid var(--wb-line);
        position:sticky; top:-14px; z-index:3; background:var(--wb-canvas); }
      .wb-doc-stat { display:flex; align-items:center; gap:7px; font-size:12px;
        color:var(--wb-ink-soft); font-variant-numeric:tabular-nums; }
      .wb-doc-stat-strong { color:var(--wb-ink); font-weight:600; }
      .wb-doc-stat-sep { color:var(--wb-line-strong); }
      .wb-doc { display:grid; grid-template-columns:minmax(0,1fr) 168px;
        gap:34px; align-items:start; }
      .wb-doc-article { min-width:0; }
      .wb-doc-outline { position:sticky; top:44px; border-left:0.5px solid var(--wb-line);
        padding-left:14px; max-height:calc(64vh - 80px); overflow:auto; }
      .wb-doc-outline-title { margin:0 0 8px; font-size:11px; font-weight:600;
        letter-spacing:.08em; text-transform:uppercase; color:var(--wb-ink-faint); }
      .wb-doc-outline-list { list-style:none; margin:0; padding:0;
        display:flex; flex-direction:column; gap:1px; }
      .wb-doc-outline-link { display:block; width:100%; text-align:left; border:0;
        background:transparent; padding:3px 0; font:inherit; font-size:12px; line-height:1.45;
        color:var(--wb-ink-soft); cursor:pointer; overflow:hidden; text-overflow:ellipsis;
        white-space:nowrap; }
      .wb-doc-outline-link:hover, .wb-doc-outline-link:focus-visible { color:var(--wb-ink); }
      .wb-doc-outline-depth-2 { padding-left:10px; }
      .wb-doc-outline-depth-3 { padding-left:20px; }
      .wb-md { font:var(--dsw-font-markdown-base,14px/24px system-ui,sans-serif); color:var(--wb-ink); max-width:70ch;
        overflow-wrap:anywhere; }
      .wb-md > :first-child { margin-top:0; }
      .wb-md-heading { line-height:1.35; }
      .wb-md [data-depth="1"] { font:var(--dsw-font-markdown-h1,700 21px/30px system-ui,sans-serif); margin:4px 0 14px; }
      .wb-md [data-depth="2"] { font:var(--dsw-font-markdown-h2,700 19px/28px system-ui,sans-serif); margin:34px 0 12px; }
      .wb-md [data-depth="3"] { font:var(--dsw-font-markdown-h3,700 18px/26px system-ui,sans-serif); margin:24px 0 8px; }
      .wb-md [data-depth="4"] { font:var(--dsw-font-markdown-h4,600 14px/24px system-ui,sans-serif); margin:18px 0 6px; }
      .wb-md [data-depth="5"], .wb-md [data-depth="6"] { font-size:13.5px; font-weight:600;
        margin:16px 0 6px; color:var(--wb-ink-soft); }
      .wb-md-p { margin:0 0 14px; }
      .wb-md-list { margin:0 0 14px; padding-left:22px; }
      .wb-md-list .wb-md-list { margin:6px 0 2px; }
      .wb-md-list li { margin:0 0 6px; padding-left:2px; }
      .wb-md-list li::marker { color:var(--wb-accent-strong); }
      .wb-md-quote { margin:16px 0; padding:10px 15px; border-left:3px solid var(--wb-accent);
        border-radius:0 var(--dsw-radius-md) var(--dsw-radius-md) 0; color:var(--wb-ink-soft);
        background:color-mix(in srgb, var(--wb-accent) 6%, transparent); }
      .wb-md-quote > :last-child { margin-bottom:0; }
      .wb-md-code { position:relative; margin:16px 0; padding:13px 15px; border-radius:var(--dsw-radius-md);
        overflow:auto; background:var(--wb-code-bg); border:0;
        font:var(--dsw-font-markdown-code-block,12px/19px ui-monospace,SFMono-Regular,Menlo,monospace); }
      .wb-md-code[data-lang]::before { content:attr(data-lang); position:absolute; top:6px; right:10px;
        font-size:10px; letter-spacing:.08em; text-transform:uppercase; color:var(--wb-ink-faint); }
      .wb-md-hr { border:0; border-top:0.5px solid var(--wb-line); margin:26px 0; }
      .wb-md a { color:var(--wb-accent-text); text-decoration:none; }
      .wb-md a:hover { text-decoration:underline; text-underline-offset:3px; }
      .wb-md a::after { content:'↗'; font-size:.78em; margin-left:2px; opacity:.6; }
      .wb-md code { font:var(--dsw-font-markdown-code,12px/19px ui-monospace,SFMono-Regular,Menlo,monospace);
        background:var(--dsw-alias-markdown-inline-code,#fafafa); border:0; border-radius:var(--dsw-radius-xs);
        padding:1px 5px; }
      .wb-md-code code { background:none; border:0; padding:0; font-size:inherit; }
      .wb-md-table-wrap { margin:18px 0; border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-md);
        overflow:auto; background:var(--wb-surface); }
      .wb-md-table { border-collapse:collapse; width:100%; font-size:13px; line-height:1.55; }
      /* Auto layout squeezes short verdict columns to one character; a floor
         keeps "满足" / "Met" on one line while the prose column flexes. */
      .wb-md-table th, .wb-md-table td { min-width:5.5em; }
      .wb-md-table th { text-align:left; font:var(--dsw-font-markdown-table-head,500 13px/22px system-ui,sans-serif);
        color:var(--wb-ink-soft); background:var(--wb-surface-2); padding:10px 16px;
        border-bottom:0.5px solid var(--dsw-alias-border-l3,rgba(0,0,0,.12)); }
      .wb-md-table td { padding:10px 16px; border-bottom:0.5px solid var(--wb-line); vertical-align:top; }
      .wb-md-table tbody tr:hover { background:var(--wb-tint); }
      @media (max-width: 760px) {
        .wb-doc { grid-template-columns:minmax(0,1fr); gap:0; }
        .wb-doc-outline { display:none; }
        .wb-md-bar { top:-12px; }
      }
      /* The review target is one card; everything else folds away. */
      .wb-deliverable-primary { margin:10px 0 6px; padding:10px 12px; border-radius:var(--dsw-radius-md);
        background:var(--wb-surface); border:0.5px solid var(--wb-line); }
      .wb-deliverable-primary-title { margin:0 0 2px; font-size:13px; font-weight:600; }
      .wb-deliverables-more { margin-top:10px; }
      .wb-deliverables-more > summary { cursor:pointer; padding:6px 0; color:var(--wb-ink-soft);
        font-size:12px; }
      .wb-review-receipt { color:var(--wb-ink-faint); border-style:dashed; }
      .wb-review-support { color:var(--wb-ink-soft); border-style:dotted; }
      .wb-edge-gate { display:inline-flex; align-items:center; gap:6px; min-width:0; }
      .wb-edge-gate-select { width:auto; min-width:8.5em; padding:2px 6px; font-size:.78rem; }
      .wb-chain-editor { gap:8px; }
      .wb-chain-row { display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:6px; align-items:center; }
      .wb-auto-review { border:0.5px solid var(--wb-line); border-radius:var(--dsw-radius-md); padding:12px 14px;
        background:var(--wb-surface); }
      /* The reviewer's conclusion reads first, then one row per criterion:
         verdict pill, criterion, reason. A quiet card, not a second form. */
      .wb-auto-summary { margin:0 0 10px; padding:10px 13px; border-radius:var(--dsw-radius-md);
        border-left:3px solid var(--wb-st-awaiting_review);
        background:color-mix(in srgb, var(--wb-st-awaiting_review) 7%, transparent);
        font-size:13px; line-height:1.6; color:var(--wb-ink); }
      .wb-auto-verdict { display:flex; align-items:baseline; gap:10px; flex-wrap:wrap;
        padding:7px 0; }
      .wb-auto-verdict .wb-muted { flex:1 1 100%; }
      .wb-criterion-auto { flex:none; }
      .wb-auto-suggest { margin:2px 0 2px 2px; padding-left:10px;
        border-left:2px solid color-mix(in srgb, var(--wb-ink) 16%, transparent); }
      .wb-auto-suggest { display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; }
      .wb-auto-suggest-reason { flex:1 1 220px; min-width:0; overflow:hidden;
        text-overflow:ellipsis; white-space:nowrap; }
      .wb-milestone { display:flex; align-items:center; gap:9px; flex-wrap:wrap;
        padding:8px 12px; border-radius:var(--dsw-radius-md); background:var(--wb-surface);
        border:0.5px solid var(--wb-line); }
      /* Project sub-navigation and forms */
      .wb-subtabs { display:flex; gap:2px; border-bottom:0.5px solid var(--wb-line); margin:4px 0 12px; }
      .wb-subtab { border:0; background:transparent; padding:7px 10px; font-size:12px; cursor:pointer;
        color:var(--wb-ink-soft); border-bottom:2px solid transparent; white-space:nowrap; }
      .wb-subtab-active { color:var(--wb-ink); font-weight:600;
        background:var(--dsw-alias-bg-layer-3,#ffffff);
        box-shadow:inset 0 0 0 0.5px var(--dsw-alias-border-l3,rgba(0,0,0,.12)); }
      .wb-subtab:hover { color:var(--wb-ink); }
      /* One form language for "record something here": labelled fields whose
         action sits at the foot, instead of three 1000px-wide placeholder
         strips and a full-width button that read as a banner. The form belongs
         to the shelf above it: a rule and a heading open it, rather than a
         dashed 560px box that read as scaffolding with half the card blank. */
      .wb-form-card { display:grid; grid-template-columns:1fr; gap:10px; margin-top:18px;
        padding-top:16px; border-top:0.5px solid var(--wb-line); }
      .wb-form-head { margin:0 0 2px; font-size:14px; font-weight:600; color:var(--wb-ink); }
      /* Text keeps a readable measure even when the shelf is 1130 wide; the
         action lines up with the fields instead of floating at the far edge. */
      .wb-form-card .wb-form-field, .wb-form-card .wb-form-actions { max-width:640px; }
      .wb-form-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
      .wb-form-field-label { font-size:11.5px; line-height:1.2; color:var(--wb-ink-faint); }
      .wb-form-card .wb-input { min-height:32px; }
      .wb-form-actions { display:flex; justify-content:flex-end; }
      /* This tab holds nothing but the form, so the card measures the form.
         Full width it was 1130 around a 720 column: a blank band on the right
         and the lead wrapped to a second line ending in a two-character widow. */
      .wb-context-panel { max-width:720px; }
      /* The brief is prose: a 1100px line is unreadable and uneditable. The
         lead takes the same measure as the fields it introduces. */
      /* The lead explains both fields, so it must not read as the first field's
         own label: the paragraph and the label below it are both grey 12px text
         and ran together with no gap. It needs the section's direct-p rule
         beaten, which had already flattened its margin to 8px 0 0. */
      .wb-section > .wb-context-lead { margin:0 0 20px; max-width:720px; }
      .wb-context-form { display:flex; flex-direction:column; gap:14px; max-width:720px; }
      .wb-context-actions { display:flex; align-items:center; justify-content:flex-end; gap:12px; }
      /* An empty project leads with the next step instead of two empty cards. */
      .wb-project-empty { margin-top:2px; }
      /* Title and body on the left, when it was recorded on the right: the
         timestamp used to sit under the text like a second line of it. */
      .wb-decisions { gap:0; }
      .wb-decisions li { display:grid; grid-template-columns:minmax(0,1fr) auto;
        gap:4px 16px; align-items:start; padding:12px 4px;
        border-bottom:0.5px solid var(--wb-line); }
      .wb-decisions li:last-child { border-bottom:0; }
      .wb-decisions li > div { min-width:0; }
      .wb-decisions li > strong, .wb-decisions li > div > strong { font-size:14px; }
      .wb-decisions p { margin:2px 0 0; max-width:70ch; }
      /* Principles are prose, not code: read them, do not decode them. */
      .wb-principles { position:relative; margin:0; }
      .wb-principles-body { max-height:260px; overflow:hidden; font-size:13px; line-height:1.65;
        -webkit-mask-image:linear-gradient(to bottom, #000 70%, transparent 100%);
        mask-image:linear-gradient(to bottom, #000 70%, transparent 100%); }
      .wb-principles-open .wb-principles-body { max-height:none; -webkit-mask-image:none; mask-image:none; }
      /* The rules are prose read at length, so they take the same 70ch measure
         the decisions list already uses. Without it a rule is one 170-character
         line across the card. */
      .wb-principles-body p, .wb-principles-body li { max-width:70ch; }
      .wb-principles-body h3 { font-size:15px; margin:0 0 10px; }
      /* These five words are the only anchors in a 2,500px document. At 13px
         muted they were the same size and weight as the body they label. */
      .wb-principles-body h4 { font-size:12px; margin:22px 0 8px; text-transform:uppercase;
        color:var(--wb-muted-color); letter-spacing:.06em; }
      .wb-principles-body p { margin:6px 0; }
      .wb-principles-body strong { font-weight:600; }
      .wb-principles-list { margin:6px 0; padding-left:20px; display:flex; flex-direction:column; gap:6px; }
      .wb-principles-toggle { margin-top:8px; }
      /* The library is reference data: one aligned table per section, ruled
         by hairlines, instead of loose rows floating in the card. */
      .wb-lib-list { gap:0; }
      /* The method library: one block per phase, and a row whose last column
         is a word (展开全文 / 收起全文) rather than the chevron the pack rows
         use, so it cannot share the chevron's rotated lane. */
      .wb-method-phase + .wb-method-phase { margin-top:14px; }
      .wb-method-phase-title { margin:10px 0 2px; font-size:11.5px; font-weight:600;
        letter-spacing:.04em; text-transform:uppercase; color:var(--wb-ink-faint); }
      .wb-lib-list .wb-method-row { display:grid; grid-template-columns:200px minmax(0,1fr) auto;
        gap:14px; align-items:baseline; }
      .wb-method-meta { display:flex; flex-direction:column; gap:2px; min-width:0; }
      .wb-method-toggle { font-size:12px; color:var(--wb-ink-faint); white-space:nowrap; }
      .wb-method-row-open .wb-method-toggle { color:var(--wb-ink); }
      .wb-method-body { padding:2px 4px 12px; border-bottom:0.5px solid var(--wb-line); }
      .wb-lib-list li:last-child .wb-method-body { border-bottom:0; }
      /* The rows are a button and a div. Only the button is border-box, so
         the playbook's hairline ran 8px past the card's content edge and past
         every skill row above it. */
      .wb-lib-list .wb-row { border-radius:0; padding:9px 4px; box-sizing:border-box;
        border-bottom:0.5px solid var(--wb-line); }
      .wb-lib-list li:last-child .wb-row { border-bottom:0; }
      .wb-lib-list .wb-row:hover { background:var(--wb-tint); }
      .wb-skill-row:hover .wb-skill-name { text-decoration:underline; text-underline-offset:2px; }
      .wb-skill-row, .wb-playbook-row { display:grid; grid-template-columns:180px minmax(0, 1fr);
        gap:14px; align-items:baseline; }
      /* Only the skill rows open a detail; the chevron is that promise. It is
         placed out of the grid flow so both lists keep the same two columns. */
      /* The 18px is the chevron's lane. The playbooks have no chevron but
         share the list, so they take the same lane and both hover surfaces
         end on the same edge. */
      /* Two class names, not one: the .wb-lib-list .wb-row rule above also
         sets a shorthand padding and outranks a bare .wb-skill-row, so the
         lane collapsed to 4px and the chevron sat on top of the description —
         invisible on a one-line desktop row, in the middle of the sentence
         once the row wrapped on a phone. */
      .wb-lib-list .wb-skill-row, .wb-lib-list .wb-playbook-row { position:relative; padding-right:18px; }
      .wb-lib-go { position:absolute; right:2px; top:50%; transform:translateY(-50%);
        color:var(--wb-ink-faint); font-size:15px; line-height:1; }
      .wb-skill-row-open, .wb-skill-row-open:hover {
        background:var(--wb-tint); }
      .wb-skill-row-open .wb-skill-name { font-weight:600; }
      /* A pack opens its stages in place, so its hairline moves below the
         stages and the expanded row reads as one block instead of a row with
         a list pinned under its rule. The chevron turns to point at them. */
      .wb-playbook-row-open .wb-lib-go { transform:translateY(-50%) rotate(90deg); }
      .wb-lib-list .wb-playbook-row-open { border-bottom:0; }
      .wb-pack-stages { gap:7px; padding:1px 4px 11px;
        border-bottom:0.5px solid var(--wb-line); }
      .wb-lib-list li:last-child .wb-pack-stages { border-bottom:0; }
      .wb-playbook-name { font-size:13px; font-weight:600; }
      /* A row is a name, not a file path. The playbooks below had human
         titles while the skills showed their handles, so half the page read
         as runtime internals; the handle moved to the tooltip and the
         detail header, which already spells it. */
      .wb-skill-name { font-size:13px; font-weight:600;
        color:var(--wb-ink); }
      .wb-skill-desc { text-align:left; overflow:hidden; text-overflow:ellipsis;
        font-size:13px; color:var(--wb-ink-soft); }
      .wb-playbook-row .wb-small { font-size:13px; color:var(--wb-ink-soft);
        font-variant-numeric:tabular-nums; }
      @media (max-width:720px) {
        /* Playbooks share the skills' two-column grid. Collapsing only the
           skill rows left the playbook's stage list in a 41px column at 320,
           one word per line. */
        .wb-skill-row, .wb-playbook-row { grid-template-columns:minmax(0, 1fr); gap:2px; }
      }
      .wb-team-detail { margin-bottom:12px; }
      /* Notifications */
      .wb-notif-wrap { position:relative; }
      .wb-bell { display:inline-flex; align-items:center; gap:6px; }
      .wb-bell-badge { display:inline-flex; align-items:center; justify-content:center;
        min-width:17px; height:17px; padding:0 4px; border-radius:999px;
        background:var(--wb-primary); color:var(--wb-on-primary);
        font-size:12px; font-variant-numeric:tabular-nums; }
      /* Placement is measured in JS (see NotificationBell): a CSS anchor
         either runs off the left of a phone or covers the header. */
      .wb-notif-panel { position:absolute; right:0; top:calc(100% + 6px); z-index:40;
        width:min(440px, 92vw); max-height:min(70vh, 560px);
        background:var(--dsw-alias-bg-layer-2,#ffffff); border:0; border-radius:var(--dsw-radius-lg);
        --dsw-elevation-stroke-color:var(--dsw-alias-border-l2,rgba(0,0,0,.10));
        box-shadow:var(--dsw-elevation-prominent,0 0 0 .5px rgba(0,0,0,.16), 0 3px 8px rgba(0,0,0,.04), 0 0 20px rgba(0,0,0,.05)); padding:0;
        display:flex; flex-direction:column; outline:none; }
      .wb-notif-panel-head { display:flex; align-items:center; justify-content:space-between;
        gap:8px; padding:11px 12px 8px; }
      .wb-notif-panel-title { font-size:13px; font-weight:600; }
      .wb-notif-close { width:24px; height:24px; border-radius:var(--dsw-radius-sm); font-size:15px; line-height:1; }
      /* Counts double as filters: a bare sentence made "3 reviews" unactionable. */
      /* The rule under the header belongs to the first thing below it, not to
         the chips: with the strip gone (one category) the header still needs a
         line, and with it the line must not double. */
      .wb-notif-filters { display:flex; flex-wrap:wrap; gap:5px; padding:0 12px 9px; }
      .wb-notif-filter { display:inline-flex; align-items:center; gap:5px; border:0.5px solid var(--wb-line);
        background:transparent; color:var(--wb-ink-soft); border-radius:999px; padding:2px 9px;
        font-size:12px; cursor:pointer; min-height:24px; }
      .wb-notif-filter:hover { color:var(--wb-ink); border-color:var(--wb-ink-soft); }
      .wb-notif-filter-on { background:var(--wb-toggle-on); border-color:transparent;
        color:var(--wb-ink); box-shadow:inset 0 0 0 0.5px var(--wb-toggle-on-stroke); font-weight:600; }
      .wb-notif-filter-zero { opacity:.55; }
      .wb-notif-filter-count { font-variant-numeric:tabular-nums; font-weight:600; }
      .wb-notif-list { overflow:auto; padding:2px 12px; margin:0;
        border-top:0.5px solid var(--wb-line); }
      .wb-notif-loading, .wb-notif-empty { border-top:0.5px solid var(--wb-line); }
      .wb-notif-loading { padding:10px 12px 14px; margin:0; }
      /* The panel's failure line: same sentence and retry as the pages use,
         on one row inside a 440px popover. */
      .wb-notif-failed { display:flex; align-items:center; justify-content:space-between;
        gap:8px; }
      .wb-notif-failed p { margin:0; font-size:12px; }
      .wb-notif-empty { padding:12px; display:flex; flex-direction:column; gap:6px; align-items:flex-start; }
      .wb-notif-empty p { margin:0; }
      .wb-notif-row { padding:9px 2px; border-bottom:0.5px solid var(--wb-line);
        cursor:pointer; border-radius:var(--dsw-radius-sm); transition:background-color .12s ease; }
      .wb-notif-row:last-child { border-bottom:0; }
      /* The row is the hover surface, so the timestamp and the action light up
         with the title rather than staying a dead patch at the bottom. */
      .wb-notif-row:hover { background:var(--wb-tint); }
      .wb-notif-head { display:flex; align-items:baseline; justify-content:space-between; gap:10px; }
      .wb-notif-title { text-align:left; font-weight:500; }
      .wb-notif-kind { flex:none; font-size:12px; color:var(--wb-ink-soft);
        border:0.5px solid var(--wb-line); border-radius:999px; padding:0 7px; }
      .wb-notif-kind-decision { color:var(--wb-accent-text); border-color:var(--wb-accent-text); }
      .wb-notif-kind-attention { color:var(--wb-danger); }
      /* When and what to do share the second line: as two lines they cost 40px
         of a 97px row to say one short phrase each. Not "-foot": that name is
         the panel's own footer bar two screens down. */
      .wb-notif-line { display:flex; align-items:center; gap:12px; margin-top:1px; }
      .wb-notif-meta { flex:1 1 auto; min-width:0; margin:0; white-space:nowrap;
        overflow:hidden; text-overflow:ellipsis; }
      .wb-notif-actions { display:flex; align-items:center; flex:none; gap:12px; }
      /* The verb stays, the box goes. Opening a notification is the row's own
         action now; the labelled button is how you find that out, not the only
         place it happens — three bordered buttons in a 440px panel were the
         heaviest thing in it before a word of any title was read. */
      .wb-notif-go { border-color:transparent; background:transparent;
        color:var(--wb-ink-soft); min-height:24px; padding:0 2px; }
      .wb-notif-go:hover { color:var(--wb-ink); background:transparent; }
      /* Secondary actions open inline under the row. A floating menu would be
         clipped by the panel's scrolling list, and four flat links per row made
         every notification look equally urgent. */
      .wb-notif-more-toggle { display:inline-flex; align-items:center; gap:4px; min-height:24px; }
      .wb-notif-more-on { color:var(--wb-ink); }
      .wb-notif-caret { width:0; height:0; border-left:3.5px solid transparent;
        border-right:3.5px solid transparent; border-top:4px solid currentColor;
        transition:transform .12s ease; }
      /* The board's 视图设置 toggle flips to ▴ while its panel is open; this one
         kept pointing down at a panel now below it, so the only sign it was open
         was the extra band in the list. */
      .wb-notif-more-on .wb-notif-caret { transform:rotate(180deg); }
      /* The same menu was a run of underlined links at 1440 and a stack of rows
         at 390: three blue-underlined words in a bordered strip read like a
         footnote, not like three things you can do, and the two widths looked
         like two different components. It is one small stack everywhere now,
         right-aligned because that is where the 更多 that opened it sits. */
      .wb-notif-menu-list { display:flex; flex-direction:column; gap:2px;
        width:max-content; min-width:168px; margin:8px 0 0 auto; padding:4px; border:0; border-radius:var(--dsw-radius-lg);
        background:var(--dsw-alias-bg-layer-2,#ffffff);
        --dsw-elevation-stroke-color:var(--dsw-alias-border-l1,rgba(0,0,0,.04));
        box-shadow:var(--dsw-elevation-panel,0 0 0 .5px rgba(0,0,0,.16), 0 3px 8px rgba(0,0,0,.03), 0 0 16px rgba(0,0,0,.02)); }
      .wb-notif-menu-item { display:block; box-sizing:border-box; width:100%;
        border:0; background:transparent; padding:7px 10px; border-radius:var(--dsw-radius-sm);
        font:inherit; font-size:12px; color:var(--wb-ink); text-align:left;
        cursor:pointer; min-height:32px; }
      .wb-notif-menu-item:hover { background:var(--wb-tint-strong); }
      .wb-notif-menu-item:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:-1px; }
      .wb-notif-go { font-weight:600; }
      /* These rules live beside the notification CSS, not in the general mobile
         block: a later base rule at equal specificity would win over an earlier
         media query. */
      @media (max-width:640px) {
        /* The five count chips fit one row only by scrolling; wrapping spent a
           whole line on a single zero-count chip. */
        .wb-notif-filters { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none;
          -webkit-mask-image:linear-gradient(to right, #000 calc(100% - 14px), transparent);
          mask-image:linear-gradient(to right, #000 calc(100% - 14px), transparent); }
        .wb-notif-filters::-webkit-scrollbar { display:none; }
        .wb-notif-filter { flex:none; font-size:12px; }
      }
      /* A zero count is a status line, not a filter: it costs a chip of width
         and leads to an empty panel. On a phone it cost width; at 1470 in
         English the five chips were 601 wide in a 416 row, so the two zeros
         that did not fit wrapped a whole second line onto the panel. The rule
         is the same at every width now; the active chip stays visible so an
         "all read" does not make the current filter vanish. */
      .wb-notif-filter-zero:not(.wb-notif-filter-on) { display:none; }
      /* Pointer-sized controls are 24px: the close ×, the filter chips and the
         "更多" toggle were all thumb-sized for a mouse. On touch they grow, and
         the row menu becomes a stack of rows instead of a run of text links. */
      @media (hover:none), (max-width:640px) {
        .wb-notif-close { width:32px; height:32px; font-size:17px; }
        .wb-notif-filter { min-height:32px; padding:4px 11px; }
        .wb-notif-more-toggle { min-height:32px; padding:0 4px; }
        /* The row's own verb was the one control left at 24px here: its
           neighbour 更多 grew on touch and it did not, so the primary action
           was the harder one to hit. */
        .wb-notif-go { min-height:32px; padding:0 4px; }
        .wb-notif-actions { gap:14px; }
        /* The stack is the base shape now; a thumb only makes the rows taller. */
        .wb-notif-menu-item { min-height:38px; font-size:13px; }
      }
      .wb-notif-foot { display:flex; align-items:center; justify-content:space-between; gap:10px;
        padding:9px 12px; border-top:0.5px solid var(--wb-line); }
      /* Plan Map: an advanced canvas. Nodes are absolutely placed by the layout
         function; dragging only updates their visual offset, never the edges. */
      .wb-pmap-toolbar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .wb-pmap-pick { display:inline-flex; align-items:center; gap:8px; padding:5px 9px;
        border-radius:var(--dsw-radius-sm); background:var(--wb-accent-soft); border:0.5px solid var(--wb-accent);
        font-size:12px; }
      .wb-pmap-scroll { overflow:auto; max-height:70vh; border:0.5px solid var(--wb-line);
        border-radius:var(--dsw-radius-md); background:var(--wb-canvas); }
      .wb-pmap-canvas { position:relative; }
      /* The label sits in the gap above the first loose task: without it the
         block reads as part of the graph that simply lost its arrows. */
      .wb-pmap-loose { position:absolute; left:0; top:0; pointer-events:none;
        font-size:11.5px; font-weight:600; letter-spacing:.04em;
        color:var(--wb-ink-faint); white-space:nowrap; }
      .wb-pmap-svg { position:absolute; left:0; top:0; pointer-events:none; }
      .wb-pmap-edge { fill:none; stroke:var(--wb-ink-soft); stroke-width:1.4; opacity:.5;
        pointer-events:none; }
      .wb-pmap-edge-active { stroke:var(--wb-accent); opacity:1; stroke-width:2; }
      .wb-pmap-edge-hit { fill:none; stroke:transparent; stroke-width:16; pointer-events:stroke;
        cursor:pointer; }
      /* box-sizing is load-bearing: the layout gives each node an explicit
         height, and padding added on top of it would make rows overlap. */
      .wb-pmap-node { position:absolute; left:0; top:0; display:flex; flex-direction:column;
        justify-content:center;
        box-sizing:border-box; gap:4px; padding:9px 11px; border-radius:var(--dsw-radius-lg);
        background:var(--dsw-alias-bg-layer-1,#ffffff); border:0;
        box-shadow:var(--dsw-elevation-panel,0 0 0 .5px rgba(0,0,0,.16), 0 3px 8px rgba(0,0,0,.03), 0 0 16px rgba(0,0,0,.02));
        cursor:grab; user-select:none; touch-action:none; }
      .wb-pmap-node:focus-visible { outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:2px; }
      .wb-pmap-node-picked { border-color:var(--wb-accent);
        box-shadow:0 0 0 var(--dsw-focus-ring-width,2px) var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); }
      /* While a prerequisite is picked, every other node is a candidate target. */
      .wb-pmap-candidate { border-style:dashed; border-color:var(--wb-accent); cursor:crosshair; }
      .wb-pmap-candidate:hover { background:var(--wb-accent-soft); }
      .wb-pmap-arrow { fill:var(--wb-ink-soft); }
      .wb-pmap-arrow-active { fill:var(--wb-accent); }
      /* The link button only paints on hover; reserving its full width cost
         two characters of every title at rest. Keep just enough that the
         hover button sits off the last glyph. */
      /* Two lines of 13px Chinese in a 210px node: greedy wrapping filled line
         one and orphaned the last character on line two (「…重复存」/「入」).
         Balanced wrapping gives the two lines similar length instead, so the
         clipped title reads as a title rather than a broken sentence. */
      .wb-pmap-title { font-size:13px; font-weight:600; line-height:1.32;
        display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;
        overflow:hidden; padding-right:26px; text-wrap:balance; }
      .wb-pmap-meta { display:flex; align-items:center; gap:6px; }
      .wb-pmap-pick-btn { position:absolute; right:6px; top:6px; border:0.5px solid var(--wb-line);
        background:var(--wb-surface); color:var(--wb-ink-soft); font-size:12px;
        border-radius:var(--dsw-radius-sm); padding:2px 5px; cursor:pointer; opacity:0; transition:opacity .12s;
        min-height:24px; min-width:24px; display:inline-flex; align-items:center;
        justify-content:center; }
      .wb-pmap-node:hover .wb-pmap-pick-btn,
      .wb-pmap-node:focus-within .wb-pmap-pick-btn,
      .wb-pmap-node-picked .wb-pmap-pick-btn { opacity:1; }
      /* A touch device has no hover: the only way to start a link must be
         visible and tappable. This block sits after the base rule on purpose;
         a narrow-width rule placed earlier would lose to it. */
      .wb-pmap-pick-glyph { display:none; }
      .wb-lead-touch { display:none; }
      @media (hover:none), (max-width:640px) {
        .wb-lead-pointer { display:none; }
        .wb-lead-touch { display:inline; }
        .wb-pmap-pick-btn { opacity:1; min-height:32px; padding:2px 7px; }
        /* A 24px glyph is a 24px tap target. The node is only 210px wide, so
           the paint stays small and the hit area grows behind it instead:
           40 × 48, inside the 96px horizontal and 60px vertical gaps. */
        .wb-pmap-pick-btn::after { content:''; position:absolute; inset:-8px; }
        .wb-pmap-pick-label { display:none; }
        .wb-pmap-pick-glyph { display:inline; font-size:15px; line-height:1; }
        /* The glyph is always visible here, so the title steps aside by its
           width; a full label pushed the last character onto a second line. */
        .wb-pmap-title { padding-right:34px; }
      }
      /* 浅色 / 深色 pinned in the panel's own settings. The host resolves its
         palette on <body> and a panel cannot change that, so a pinned panel
         re-declares on itself the host tokens it reads, with the host's own
         values for that theme (DSH 0.2.2 ui-theme, design-platform.css).
         跟随系统 declares nothing here and takes whatever the host resolved;
         a host that ships no theme plugin gets the light fallbacks written
         into each var() above. */
      .wb-root[data-theme="light"] { color-scheme:light;
        --dsw-alias-bg-base:rgb(255,255,255); --dsw-alias-bg-layer-1:rgb(255,255,255);
        --dsw-alias-bg-layer-2:rgb(255,255,255); --dsw-alias-bg-layer-3:rgb(255,255,255);
        --dsw-alias-bg-mask-1:rgba(0,0,0,0.24); --dsw-alias-bg-module-platform:rgb(245,246,247);
        --dsw-alias-border-l1:rgba(0,0,0,0.04); --dsw-alias-border-l2:rgba(0,0,0,0.1);
        --dsw-alias-border-l3:rgba(0,0,0,0.12); --dsw-alias-border-l4:rgba(0,0,0,0.16);
        --dsw-alias-brand-primary:rgb(15,17,21);
        --dsw-alias-button-ghost-active-border:rgb(151,157,166);
        --dsw-alias-button-ghost-active-fill:rgb(235,238,242);
        --dsw-alias-button-primary-dimmed:rgb(235,238,242);
        --dsw-alias-button-primary-fill:rgb(15,17,21); --dsw-alias-button-primary-hover:rgb(67,69,74);
        --dsw-alias-file-diff-added-bg:rgb(230,244,231);
        --dsw-alias-file-diff-added-gutter:rgb(237,247,237);
        --dsw-alias-file-diff-added-marker:rgb(1,162,65);
        --dsw-alias-file-diff-deleted-bg:rgb(252,230,226);
        --dsw-alias-file-diff-deleted-gutter:rgb(253,236,233);
        --dsw-alias-file-diff-deleted-marker:rgb(186,39,35);
        --dsw-alias-interactive-bg-active:rgba(38,49,72,0.1);
        --dsw-alias-interactive-bg-hover:rgba(38,49,72,0.06);
        --dsw-alias-interactive-bg-hover-danger:rgba(236,19,19,0.05);
        --dsw-alias-label-dimmed:rgb(225,229,238); --dsw-alias-label-primary:rgb(15,17,21);
        --dsw-alias-label-primary-foreground:rgb(255,255,255);
        --dsw-alias-label-secondary:rgb(97,102,107); --dsw-alias-label-tertiary:rgb(129,133,140);
        --dsw-alias-link:rgb(65,118,230); --dsw-alias-markdown-code-block:rgb(249,250,251);
        --dsw-alias-markdown-inline-code:rgb(250,250,250);
        --dsw-alias-state-business-primary:rgb(65,118,230);
        --dsw-alias-state-business-tertiary:rgb(228,237,253);
        --dsw-alias-state-done-primary:rgb(124,58,237); --dsw-alias-state-error-primary:rgb(236,19,19);
        --dsw-alias-state-success-primary:rgb(34,197,94); --dsw-alias-state-warn-label:rgb(221,134,41);
        --dsw-alias-state-warn-tertiary:rgb(254,245,231);
        --dsw-elevation-stroke-color:var(--dsw-alias-border-l4); --dsh-scrollbar-thumb:rgb(229,229,229);
        --dsh-scrollbar-thumb-hover:rgb(212,212,212);
        --wb-viz-1:#257de0; --wb-viz-2:#f47230; }
      .wb-root[data-theme="dark"] { color-scheme:dark;
        --dsw-alias-bg-base:rgb(21,21,23); --dsw-alias-bg-layer-1:rgb(35,35,36);
        --dsw-alias-bg-layer-2:rgb(44,44,46); --dsw-alias-bg-layer-3:rgb(53,54,56);
        --dsw-alias-bg-mask-1:rgba(0,0,0,0.5); --dsw-alias-bg-module-platform:rgb(53,54,56);
        --dsw-alias-border-l1:rgba(255,255,255,0.06); --dsw-alias-border-l2:rgba(255,255,255,0.12);
        --dsw-alias-border-l3:rgba(255,255,255,0.16); --dsw-alias-border-l4:rgba(255,255,255,0.2);
        --dsw-alias-brand-primary:rgb(249,250,251);
        --dsw-alias-button-ghost-active-border:rgb(129,133,140);
        --dsw-alias-button-ghost-active-fill:rgb(67,69,74);
        --dsw-alias-button-primary-dimmed:rgb(67,69,74);
        --dsw-alias-button-primary-fill:rgb(249,250,251);
        --dsw-alias-button-primary-hover:rgb(235,238,242); --dsw-alias-file-diff-added-bg:rgb(31,49,36);
        --dsw-alias-file-diff-added-gutter:rgb(19,32,22);
        --dsw-alias-file-diff-added-marker:rgb(65,201,119);
        --dsw-alias-file-diff-deleted-bg:rgb(60,31,27);
        --dsw-alias-file-diff-deleted-gutter:rgb(40,19,14);
        --dsw-alias-file-diff-deleted-marker:rgb(250,66,62);
        --dsw-alias-interactive-bg-active:rgba(255,255,255,0.14);
        --dsw-alias-interactive-bg-hover:rgba(255,255,255,0.08);
        --dsw-alias-interactive-bg-hover-danger:rgba(242,90,90,0.15);
        --dsw-alias-label-dimmed:rgb(67,69,74); --dsw-alias-label-primary:rgb(249,250,251);
        --dsw-alias-label-primary-foreground:rgb(15,17,21);
        --dsw-alias-label-secondary:rgb(207,211,214); --dsw-alias-label-tertiary:rgb(173,178,184);
        --dsw-alias-link:rgb(122,170,255); --dsw-alias-markdown-code-block:rgb(27,27,28);
        --dsw-alias-markdown-inline-code:rgb(41,41,41);
        --dsw-alias-state-business-primary:rgb(122,170,255);
        --dsw-alias-state-business-tertiary:rgb(52,65,91);
        --dsw-alias-state-done-primary:rgb(167,139,250); --dsw-alias-state-error-primary:rgb(242,90,90);
        --dsw-alias-state-success-primary:rgb(34,197,94); --dsw-alias-state-warn-label:rgb(221,134,41);
        --dsw-alias-state-warn-tertiary:rgb(39,36,31);
        --dsw-elevation-stroke-color:var(--dsw-alias-border-l4); --dsh-scrollbar-thumb:rgb(60,60,61);
        --dsh-scrollbar-thumb-hover:rgb(84,85,87);
        --wb-viz-1:#338ced; --wb-viz-2:#e76624; }
      @media (prefers-reduced-motion: reduce) {
        .wb-root *, .wb-root *::before, .wb-root *::after {
          transition-duration:0.01ms !important; animation-duration:0.01ms !important;
          animation-iteration-count:1 !important; scroll-behavior:auto !important; }
      }
      /* On a phone these lists are not something you scan with a mouse: each
         row is the only way to reach the thing behind it. The desk sizes come
         from density (a settings row 31, a project subtab 33, a recent
         activity link 20), so they get a 40px floor here — the same number the
         sort pills took in R113. Chips stop at 36: they carry 12px words and
         40 would read as a button, not a count. */
      @media (max-width:560px) {
        .wb-row { min-height:40px; }
        .wb-subtab { height:40px; }
        /* The room's tabs are the same kind of control: 30px at a desk, 40px
           for a thumb. */
        .wb-room-tab { height:40px; }
        /* A thumb gets the full 40 on the plan disclosure too; the desk's
           negative vertical margins would let this box overlap the revision
           above it, so on a phone the row grows instead. */
        .wb-revision-toggle { min-height:40px; padding:0 8px; margin-left:-6px; }
        /* The status menu carries its own 32px/12px rule with a heavier
           selector than the field floor above, so it has to be repeated here. */
        .wb-transitions .wb-select.wb-status-move { min-height:40px; font-size:16px; }
        .wb-deposit { min-height:36px; align-items:center; }
        .wb-team-recent li { min-height:40px; }
        .wb-team-recent .wb-link { display:flex; align-items:center;
          min-height:40px; line-height:1.35; }
        .wb-card-order .wb-icon-btn { width:40px; height:40px; }
      }
      /* A hint beside two buttons on a phone is a sentence squeezed into the
         leftover pixels (89px wide, four lines, English). Give the note the
         full row and let the buttons sit under it. */
      @media (max-width:560px) {
        .wb-modal > .wb-modal-actions-note { flex-wrap:wrap; }
        .wb-modal > .wb-modal-actions-note > .wb-create-hint {
          flex:1 1 100%; margin:0 0 2px; align-self:auto; order:-1; line-height:1.45; }
      }
      /* A phone held sideways is 844 wide and only 390 tall. Every width
         breakpoint says "desktop", so a dialog laid itself out like one and
         its actions ended up below the fold, inside the dialog's own scroll:
         the primary button was at y=424 in a 390px viewport. On this screen it
         is the height that squeezes the form, not the width. */
      @media (max-height:520px) {
        /* A field focused near the end landed under the sticky action bar and
           the reader typed blind; the scrollport reserves the bar's height. */
        .wb-modal { max-height:calc(100vh - 32px); padding-top:0; padding-bottom:0;
          scroll-padding-bottom:184px; }
        .wb-modal:not(.wb-palette) > .wb-modal-head { position:sticky; top:0; z-index:2;
          margin:0 -24px; padding:16px 24px 10px; background:var(--dsw-alias-bg-layer-2,#ffffff);
          border-bottom:0.5px solid var(--wb-line); }
        .wb-modal > .wb-modal-actions { position:sticky; bottom:0; z-index:2;
          margin:0 -24px; padding:12px 24px calc(12px + env(safe-area-inset-bottom));
          background:var(--dsw-alias-bg-layer-2,#ffffff); border-top:0.5px solid var(--wb-line); }
        .wb-modal > .wb-modal-actions.wb-discard { background:var(--wb-warn-tertiary);
          border-top:0.5px solid color-mix(in srgb, var(--wb-warn) 40%, transparent); }
        .wb-modal > :first-child:not(.wb-modal-head) { margin-top:18px; }
      }
      /* Touch sizing follows the finger, not the width. A phone held sideways
         is 844 wide and skipped every phone rule: a thumb got 32px buttons and
         a 13px field, and a 13px field is also below the size at which iOS
         zooms the page on focus. These repeat the numbers from the narrow
         blocks on purpose — the layout there is about width, these are about
         reach. Keyed on the pointer so a touch laptop with a mouse keeps its
         desk sizes. */

      /* Global activity explorer: a filter row, a readable timeline, and the
         raw inspector opened under one row. */
      .wb-activity-filters { display:flex; flex-wrap:wrap; align-items:flex-end; gap:10px; margin:12px 0 4px; }
      .wb-activity-filter { display:flex; flex-direction:column; gap:4px; min-width:150px; }
      .wb-activity-search { flex:1 1 260px; }
      .wb-activity-global { list-style:none; padding:0; margin:0; display:flex; flex-direction:column; gap:8px; }
      .wb-activity-global-row { border:0.5px solid var(--wb-line); border-radius:var(--wb-radius-sm);
        padding:10px 12px; background:var(--wb-surface); }
      .wb-activity-global-main { display:flex; align-items:flex-start; gap:8px; flex-wrap:wrap; }
      .wb-activity-global-body { flex:1 1 320px; min-width:0; display:flex; flex-direction:column; gap:2px; }
      .wb-activity-task { align-self:flex-start; font-weight:600; padding:0; }
      .wb-activity-global-text { overflow-wrap:anywhere; white-space:pre-wrap; font-size:13px; }
      .wb-activity-inspector { margin-top:10px; border-top:0.5px solid var(--wb-line); padding-top:8px; }
      .wb-activity-meta { display:grid; grid-template-columns:max-content 1fr; gap:2px 12px;
        margin:0 0 8px; font-size:12px; }
      .wb-activity-meta dt { color:var(--wb-ink-faint); }
      .wb-activity-meta dd { margin:0; overflow-wrap:anywhere; }
      .wb-activity-json { max-height:280px; overflow:auto; }
      /* Analytics: stat tiles, two series-coded trend charts, role table.
         The two series steps come from a validated categorical pair (blue,
         orange); dark mode re-steps them for the dark surface instead of
         flipping the light values. Text always wears the ink tokens. */
      .wb-analytics-page { display:flex; flex-direction:column; gap:14px;
        --wb-viz-1:light-dark(#257de0,#338ced); --wb-viz-2:light-dark(#f47230,#e76624); }
      .wb-analytics-head { display:flex; align-items:flex-start; justify-content:space-between;
        gap:12px; flex-wrap:wrap; }
      .wb-analytics-controls { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-analytics-range { display:inline-flex; gap:4px; flex-wrap:wrap; }
      /* The custom window joins the presets' row instead of opening a second
         one: a range is one decision. The boxes size to their own content. */
      .wb-analytics-custom { display:inline-flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wb-analytics-custom label { display:inline-flex; align-items:center; gap:4px; }
      .wb-analytics-custom input { width:auto; min-width:0; padding:3px 6px; font-size:12px; }
      .wb-analytics-window { margin:2px 0 0; font-variant-numeric:tabular-nums; }
      .wb-analytics-cost { margin:-4px 0 0; }
      .wb-analytics-tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; }
      .wb-analytics-tile { border:0.5px solid var(--wb-line); border-radius:var(--wb-radius);
        background:var(--wb-surface); padding:12px 14px; display:flex; flex-direction:column; gap:2px;
        min-width:0; }
      .wb-analytics-tile-label { font-size:12px; color:var(--wb-ink-soft); }
      .wb-analytics-tile-value { font-size:22px; font-weight:600; line-height:30px; color:var(--wb-ink); }
      .wb-analytics-charts { display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:14px; }
      .wb-analytics-card { display:flex; flex-direction:column; gap:10px; }
      .wb-analytics-card-head { display:flex; align-items:flex-start; justify-content:space-between;
        gap:8px; flex-wrap:wrap; }
      .wb-analytics-card-title { margin:0; font-size:14px; font-weight:600; color:var(--wb-ink); }
      .wb-analytics-legend { display:flex; align-items:center; gap:10px; flex-wrap:wrap; font-size:12px;
        color:var(--wb-ink-soft); }
      .wb-analytics-legend-item { display:inline-flex; align-items:center; gap:5px; }
      .wb-analytics-swatch { display:inline-block; width:10px; height:10px; border-radius:2px; flex:none; }
      .wb-analytics-swatch-1, .wb-analytics-stroke-1 { background:var(--wb-viz-1); }
      .wb-analytics-swatch-2, .wb-analytics-stroke-2 { background:var(--wb-viz-2); }
      .wb-analytics-plot { position:relative; width:100%; }
      .wb-analytics-svg { display:block; width:100%; height:auto; overflow:visible; }
      .wb-analytics-grid { stroke:var(--wb-line); stroke-width:1; }
      .wb-analytics-tick { fill:var(--wb-ink-faint); font-size:10px; font-variant-numeric:tabular-nums; }
      .wb-analytics-crosshair { stroke:var(--wb-line-strong); stroke-width:1; }
      .wb-analytics-line { stroke:var(--wb-viz-1); }
      .wb-analytics-line.wb-analytics-2 { stroke:var(--wb-viz-2); }
      .wb-analytics-dot { stroke:var(--wb-surface); stroke-width:2; }
      .wb-analytics-fill-1 { fill:var(--wb-viz-1); }
      .wb-analytics-fill-2 { fill:var(--wb-viz-2); }
      .wb-analytics-tooltip { position:absolute; top:4px; transform:translateX(-50%); z-index:2;
        background:var(--wb-surface); border:0.5px solid var(--wb-line-strong); border-radius:var(--wb-radius-sm);
        padding:6px 8px; font-size:12px; display:flex; flex-direction:column; gap:2px;
        pointer-events:none; box-shadow:0 2px 8px rgba(0,0,0,.08); min-width:110px; }
      .wb-analytics-tooltip-date { color:var(--wb-ink-soft); font-variant-numeric:tabular-nums; margin-bottom:2px; }
      .wb-analytics-tooltip-row { display:flex; align-items:center; gap:5px; }
      .wb-analytics-tooltip-row strong { margin-left:auto; font-variant-numeric:tabular-nums; }
      .wb-analytics-empty { padding:24px 0; text-align:center; }
      .wb-analytics-table-details summary { cursor:pointer; color:var(--wb-ink-soft); }
      .wb-analytics-table-wrap { overflow-x:auto; margin-top:8px; }
      .wb-analytics-table { width:100%; border-collapse:collapse; font-size:12px; }
      .wb-analytics-table th, .wb-analytics-table td { text-align:left; padding:5px 8px;
        border-bottom:0.5px solid var(--wb-line); white-space:nowrap; }
      .wb-analytics-table th { color:var(--wb-ink-soft); font-weight:500; }
      .wb-analytics-table td:nth-child(n+2), .wb-analytics-table th:nth-child(n+2) {
        text-align:right; font-variant-numeric:tabular-nums; }
      .wb-analytics-roles { display:flex; flex-direction:column; gap:6px; }
      @media (hover:none) and (pointer:coarse) {
        .wb-btn, .wb-link, .wb-seg { min-height:40px; }
        .wb-input, .wb-select { min-height:40px; font-size:16px; }
        /* The add-project row carries its own 13px rule; on a touch screen it
           is the same field as every other one and takes the same size. */
        .wb-project-create .wb-input { font-size:16px; }
        /* The custom range's own 12px rule outranks the field floor above,
           and a field under 16px makes a phone zoom in when it is focused. */
        .wb-analytics-custom input { font-size:16px; }
        /* A checkbox label is the whole tap target of its box: the skill
           scopes and the Inbox's 全选 get the same 40px a button gets. */
        .wb-skill-scope, .wb-inbox-bulk-all { min-height:40px; }
        .wb-skill-scope input, .wb-inbox-bulk-all input { width:20px; height:20px; }
        .wb-textarea { min-height:96px; }
        .wb-form-card .wb-input { min-height:40px; }
        .wb-form-card .wb-textarea { min-height:96px; }
        .wb-toolbar .wb-input { min-height:40px; }
        .wb-transitions .wb-select.wb-status-move { min-height:40px; font-size:16px; }
        .wb-modal-close { min-width:44px; min-height:44px; font-size:20px; }
        .wb-row, .wb-subtab, .wb-room-tab, .wb-team-recent li { min-height:40px; }
        .wb-team-recent .wb-link { display:flex; align-items:center;
          min-height:40px; line-height:1.35; }
        .wb-card-order .wb-icon-btn { width:40px; height:40px; }
        .wb-board-collapse { min-width:40px; }
        .wb-deposit { min-height:36px; }
      }
    `

