---
title: Verify Behavior
phase: verify
summary: a change is claimed to work and needs independent confirmation against its criteria.
writable: true
---
# Verify Behavior
**Use when** — a change is claimed to work and needs independent confirmation against its criteria.
**Inputs**
- The acceptance criteria, copied verbatim.
- The real artifact and the environment it runs in.
- The commands, requests, or paths used by an actual user.

**Workspace** — when the brief says this run has its own worktree, do all of the work inside it and leave the changes uncommitted: do not commit, push, switch branches or rewrite history. The workbench commits to the run's branch after a human accepts the deliverable; cleanup removes the worktree and keeps the branch. When the brief says the run is read-only, change no files. Do not repair what you find — report it.

## Steps
1. Take one criterion at a time and restate it as a pass/fail check.
2. Choose a check that exercises the real artifact, not a mock or the author's description.
3. Run it from a clean state and record commit, version, and config.
4. Run a negative case showing the behavior absent or rejected.
5. Compare observed output to the criterion and mark `passed`, `failed`, or `inconclusive`.

## Exit criteria
- Every criterion has an evidence entry with command and output.
- At least one negative case was exercised.
- Statuses are recorded per criterion, with no failed item relabeled as minor.
- Untestable criteria state why and remain `inconclusive`.
