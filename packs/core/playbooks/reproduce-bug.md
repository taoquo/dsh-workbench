---
title: Reproduce a Bug
phase: investigate
summary: a defect is reported but has not been observed reliably on demand.
writable: true
---
# Reproduce a Bug
**Use when** — a defect is reported but has not been observed reliably on demand.
**Inputs**
- The report: symptoms, steps, environment, and expected behavior.
- Access to the affected system, logs, and recent changes.
- The command or entry point used by a real user.

**Workspace** — when the brief says this run has its own worktree, do all of the work inside it and leave the changes uncommitted: do not commit, push, switch branches or rewrite history. The workbench commits to the run's branch after a human accepts the deliverable; cleanup removes the worktree and keeps the branch. When the brief says the run is read-only, change no files. Keep every scratch file inside the worktree.

## Steps
1. Restate the symptom and the expected behavior in your own words.
2. Build a minimal reproduction: one command, input, or script.
3. Run it at least three times and record whether it fails deterministically or intermittently.
4. Remove steps and inputs one at a time until nothing irrelevant remains.
5. Save the reproduction as a test, script, or documented command path.
6. Record the environment: version, commit, config, and data.

## Exit criteria
- A failing reproduction exists and is saved in the repository or WorkItem.
- Another person can trigger the failure from the recorded steps.
- Expected versus actual behavior is written down.
- Intermittency, if any, is quantified rather than described as "sometimes".
