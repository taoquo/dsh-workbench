# Contributing

Issues and pull requests are welcome. This document covers how to run the
checks and what a change needs to look like.

## Getting set up

- Node.js 24. The plugin uses the built-in `node:sqlite` module and has **no
  npm dependencies**, so there is nothing to install and no lockfile to update.
- `git` on the `PATH` for the tests that exercise writable execution.

```bash
git clone https://github.com/taoquo/dsh-workbench.git
cd dsh-workbench
npm test
```

To try a change in a real host, link the checkout into a profile and restart
the host (see [README.md](README.md) § Install). Point the host at a throwaway
store (`rootPath` / `workbenchDir` in a patch layer) rather than your own
`~/.dsh/workbench`.

## Checks

```bash
npm test               # the whole suite (node --test)
npm run test:coverage  # the same suite, with a line-coverage floor for src/ and index.js
npm run check:client   # client.js is exactly what client/src builds
npm run build:client   # rebuild client.js after editing client/src
npm run lint           # syntax, whitespace, dictionary parity, stale bundle
npm run typecheck      # relative imports resolve and named exports exist
npm run check          # lint + typecheck together
```

`npm run test:coverage` measures `src/` and `index.js` and fails below 90% line
coverage. The browser bundle is not in the report: it runs inside the test
harness, where Node's coverage does not see its functions, so a number for it
would say more about the harness than about the client.

The checks run in CI on every push to `main` and on every pull request. A
change is ready for review when they all pass.

## How the code is laid out

```
index.js              plugin entry
src/domain            work-item state machine and pure rules (no I/O, no DSH imports)
src/application       service, commands, queries, orchestration, dispatcher
src/persistence       SQLite store, migrations, backup and restore
src/runtime           runtime port and the dsh / local adapters
src/adapters          HTTP routes, model tools, skills, host bridge
client/src            the browser half, concatenated into client.js
packs/core            workflows, playbooks, skills, principles
tests/                node:test suites
docs/                 design, verification and operations documents
```

## Things the tests will tell you

- **An HTTP route and the README are one change.** The route tables in
  `README.md` are compared with the `switch` in `src/adapters/http.js` in both
  directions by `tests/http-routes.test.js`. Add a route, add its row.
- **The store lives outside the package.** `tests/isolation.test.js` pins that
  the database, the store and the stage working directory resolve outside the
  repository. Never commit a `*.sqlite`, `artifacts/` or a worktree.
- **`client.js` is generated.** Edit `client/src/*` and run
  `npm run build:client`. A hand-edited `client.js` fails `check:client`.
  A new fragment has to be placed deliberately in the order list inside
  `scripts/build-client.mjs`; a stray file in `client/src` must not change the
  bundle.

## Conventions

- ES modules, modern Node, no dependencies unless there is no reasonable
  alternative. A dependency is a supply-chain decision for every user.
- Code comments and commit messages are in English. User-facing strings live in
  `client/src/010-dictionary-zh.js` and `client/src/011-dictionary-en.js`;
  keep the two in step.
- **Schema changes are additive migrations.** Add a new step in
  `src/persistence/migrations.js` and bump `SCHEMA_VERSION`; never edit a
  migration that has shipped. A store newer than the plugin is refused, not
  migrated down.
- **A domain rule belongs in the service, not in a front end.** The Web UI, the
  model tools and HTTP must be unable to do anything the other two cannot.
- Tests use `node:test` and a temporary directory per suite; they must not
  touch the developer's real store or network.

## Pull requests

- One topic per pull request. Describe what changed and why, and say how it was
  verified (which tests, and — for a UI change — what you saw).
- Keep the suite green. If a change makes an existing test wrong, say so in the
  description rather than deleting it silently.
- Update the docs that the change makes untrue: `README.md`,
  `README.zh-CN.md`, `docs/RELEASE.md` (operations, configuration, limits) and
  `docs/VERIFICATION.md` (what has been verified).
- Do not include screenshots of real tasks, real stores or real accounts. The
  evidence in `docs/evidence/` uses synthetic scenarios only.

## Reporting a security issue

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).
