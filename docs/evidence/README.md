# Evidence

The numbered files here are screenshots of the synthetic scenario in
`docs/VERIFICATION.md` (task “发布 0.3.0 版本说明”, local runtime). They contain
no real work items.

Screenshots of live runs — UI audits, real cases, real task content — are
runtime data and are **not** part of this repository. They live in the running
Harness:

```
~/.dsh/workbench/evidence/ux/
```

Documents that used to link into `docs/evidence/ux/` now point there. `INDEX.md`
and every `r<round>-*.png` file are in that directory.

`writable-e2e.md` and the `e2e-*.png` files are the writable-execution
acceptance run of 2026-12-05: a synthetic task in a throwaway store and a
temporary git repository, driven on the real host. They contain no real work
items either.

`refactor-e2e.md` and the `walk-*.png` files are the acceptance walkthrough of
2026-12-06, after the refactor: the same kind of throwaway store and temporary
repository, the real `dsh` runtime, driven in the browser. No real work items.

Every screenshot is cropped to the workbench panel (or, where a dialog is open,
to the dialog), so the host's own sidebar — account name, avatar and workspace
list — is not in the picture. Local paths and user names that appeared inside
the panel were replaced with `~` and `human:local`.
