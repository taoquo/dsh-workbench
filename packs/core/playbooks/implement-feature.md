---
title: Implement a Feature
phase: build
summary: the objective and acceptance criteria are agreed and the change is ready to build.
writable: true
---
# Implement a Feature
**Use when** — the objective and acceptance criteria are agreed and the change is ready to build.
**Inputs**
- The shaped WorkItem with required criteria.
- Architecture or decision notes for the touched area.
- The repository's conventions, test command, and build command.

**Workspace** — when the brief says this run has its own worktree, do all of the work inside it and leave the changes uncommitted: do not commit, push, switch branches or rewrite history. The workbench commits to the run's branch after a human accepts the deliverable; cleanup removes the worktree and keeps the branch. When the brief says the run is read-only, change no files.

## Steps
1. Re-read the criteria and name the files and interfaces the change will touch.
2. Write a failing test or check for each required behavior.
3. Make the smallest coherent change that turns those checks green.
4. Run the focused checks, then the full suite and build.
5. Exercise the real path the user will take, not only the tests.
6. Record the diff, commands, and output as evidence.

## Exit criteria
- Every required criterion passes with recorded evidence.
- New behavior has a test or check that would fail without the change.
- The full suite and build pass, or each failure is explained.
- The diff contains no work outside the agreed scope.
