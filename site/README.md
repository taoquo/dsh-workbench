# workbench — the plugin's site

A static, buildless page: two files of HTML, one stylesheet, no JavaScript. It
presents DSH Workbench in English and Chinese, in the family language —
parchment, the one serif, one cinnabar accent. The panel itself takes its
colours and fonts from the DSH host (see `../docs/DESIGN.md`); the brand lives
here, on the mark and the site.

## Preview

```bash
python3 -m http.server 4174 --directory public
# open http://localhost:4174
```

## Roles

`public/styles.css` defines the eight web roles of `tokens.json` →
`roles[*].web`, and nothing else. The family audit reads this directory as the
`workbench` surface, so an unregistered value fails instead of drifting.

| variable | role | value |
|---|---|---|
| `--page` | page | `#F6F0EA` |
| `--card` | card | `#FBF7F3` |
| `--rule` | line | `#E6DACD` |
| `--ink` | ink | `#191514` |
| `--ink-warm` | ink-warm | `#3A312D` |
| `--muted` | ink-tertiary | `#756A63` |
| `--accent` | accent | `#B83D2E` |
| `--on-accent` | on-accent | `#FFFFFF` |

Type: the one family serif stack, with no second voice.

## Components

| component | what it is |
|---|---|
| top bar | back-link to taoquo.com, repository, language switch |
| hero | mark, eyebrow, wordmark, one-liner, status line |
| figure | one panel capture in a paper frame, with a caption |
| guarantee cards | three hairline cards, numbered |
| code block | the three install commands, set in the serif |
| colophon | GitHub, RELEASE, MIT |

## States

| state | how it looks |
|---|---|
| link hover | border or underline turns accent, text turns ink |
| keyboard focus | 2px accent outline, 3px offset, on every link |
| current language | accent fill, on-accent text |
| narrow (≤ 860px, ≤ 760px) | cards stack, code block scrolls sideways |
| reduced motion | transitions off |

## Assets

| file | source |
|---|---|
| `workbench-mark.svg` | the single source of the mark: the full symbol, plus `#small` for 32pt and below |
| `icon-256.png`, `icon-180.png`, `icon-128.png` | `scripts/export-mark.sh` (rsvg-convert) |
| `share.png` | `scripts/share-card.html`, rendered at 1200×630 in a browser |
| `workbench-evidence-light.webp`, `workbench-evidence-dark.webp` | the panel's Evidence page, captured from the current build |

The captures show a synthetic task on an isolated host with the offline
runtime; they hold no real task. Replace them when the panel changes, and bump
`?v=` in both HTML files.

## For machines

The page is static, so every fact is already in the raw HTML. On top of that
it publishes what AI answer engines and crawlers look for:

| file | what it is | keep in step with |
|---|---|---|
| `public/robots.txt` | allows every crawler, names the answer engines explicitly, points at the sitemap | the hostname |
| `public/sitemap.xml` | both editions with `hreflang` alternates | `lastmod` when the page text changes |
| `public/llms.txt` | a one-paragraph definition and the links to the page and the repository | the product's one-liner or URL |
| JSON-LD in both pages | `Organization`, `WebSite`, `SoftwareApplication` | the visible tagline and status line, word for word |

The back-link in the top bar goes to <https://taoquo.com/> on the English page
and <https://taoquo.com/index-zh> on the Chinese page.

## Deploy

A Cloudflare Worker (`dsh-workbench-site`) serves `public/` as static assets,
bound to `workbench.taoquo.com` by `wrangler.jsonc` — the same shape as the
family homepage.

```bash
npm install     # once
npm run check   # dry run, no upload
npm run dev     # local Workers runtime
npm run deploy  # upload and attach the custom domain
```
