---
title: Spike a Prototype
phase: investigate
summary: feasibility or cost of an approach is unknown and a cheap experiment can settle it.
writable: true
---
# Spike a Prototype
**Use when** — feasibility or cost of an approach is unknown and a cheap experiment can settle it.
**Inputs**
- The single feasibility question the spike must answer.
- A timebox and the environment it will run in.
- Where the throwaway code may live, and where it must not.

**Workspace** — when the brief says this run has its own worktree, do all of the work inside it and leave the changes uncommitted: do not commit, push, switch branches or rewrite history. The workbench commits to the run's branch after a human accepts the deliverable; cleanup removes the worktree and keeps the branch. When the brief says the run is read-only, change no files.

## Steps
1. Write the question the spike answers and the signal that counts as yes.
2. Set the timebox before starting; stop when it expires, not when it feels done.
3. Build the smallest thing that exercises the risky part; skip production concerns.
4. Run it and record the command, output, and environment.
5. Decide: viable, not viable, or still unknown, with the evidence behind the call.
6. Capture findings in the WorkItem and delete or quarantine the artifact.

## Exit criteria
- The feasibility question has a yes, no, or unknown answer with evidence.
- The timebox was respected and recorded.
- Findings are written down outside the throwaway code.
- No spike code was merged as production.
