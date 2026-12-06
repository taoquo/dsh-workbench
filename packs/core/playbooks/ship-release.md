---
title: Ship a Release
phase: deliver
summary: verified work is about to be delivered to users or another team.
writable: true
---
# Ship a Release
**Use when** — verified work is about to be delivered to users or another team.
**Inputs**
- The release scope: included items and their acceptance evidence.
- The release candidate, build, and deploy target.
- Owners for rollback, monitoring, and communication.

**Workspace** — when the brief says this run has its own worktree, do all of the work inside it and leave the changes uncommitted: do not commit, push, switch branches or rewrite history. The workbench commits to the run's branch after a human accepts the deliverable; cleanup removes the worktree and keeps the branch. When the brief says the run is read-only, change no files.

## Steps
1. Freeze scope and list exactly what is included in this release.
2. Confirm every required criterion passed on the release candidate itself.
3. Run the release build, smoke checks, and the real path against the target.
4. Confirm rollback steps and monitoring are in place before publishing.
5. Publish release notes with version, changes, and known issues.
6. Announce the release and record its identifier and evidence links.

## Exit criteria
- Required criteria pass on the artifact actually being shipped.
- Rollback is documented and has an owner.
- Release notes name version, changes, and known issues.
- The release is linked to its WorkItem with evidence.
