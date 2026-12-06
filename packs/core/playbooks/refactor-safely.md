---
title: Refactor Safely
phase: build
summary: internal structure must change while observable behavior must stay the same.
writable: true
---
# Refactor Safely
**Use when** — internal structure must change while observable behavior must stay the same.
**Inputs**
- The target structure and the reason for it.
- Baseline evidence: current test results and representative outputs.
- Coverage gaps in the area being changed.

**Workspace** — when the brief says this run has its own worktree, do all of the work inside it and leave the changes uncommitted: do not commit, push, switch branches or rewrite history. The workbench commits to the run's branch after a human accepts the deliverable; cleanup removes the worktree and keeps the branch. When the brief says the run is read-only, change no files.

## Steps
1. Capture the baseline: run the tests and record representative outputs.
2. Add characterization tests wherever behavior is not covered.
3. Make one structural move at a time, each independently reviewable.
4. Re-run the same checks after every move and compare against the baseline.
5. Keep public behavior unchanged; if a change is intentional, record it separately as a feature.
6. Remove dead code only after it is proven unreferenced.

## Exit criteria
- Baseline and final outputs match for all unchanged behavior.
- The full suite passes at every recorded step.
- Intentional behavior changes are listed and approved separately.
- The diff changes structure, not unrelated logic.
