## What this changes

<!-- One or two sentences. Link the issue it closes, if any: Closes #123 -->

## Why

<!-- The problem this solves, not the code that changed. -->

## How it was verified

- [ ] `npm test` passes
- [ ] `npm run check:client` passes
- [ ] For a UI change: checked in a real host (say what you saw)

## Checklist

- [ ] An HTTP route was added or removed → its row in `README.md` was updated
- [ ] The store schema changed → a new migration was added, no shipped migration was edited
- [ ] `client/src` changed → `npm run build:client` was run and `client.js` is committed
- [ ] Documentation that this makes untrue was updated
- [ ] No runtime data, real task content, real store paths or account names are included
