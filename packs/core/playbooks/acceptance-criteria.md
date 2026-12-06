---
title: Write Acceptance Criteria
phase: shape
summary: the objective is known but "done" could still be argued about.
writable: false
---
# Write Acceptance Criteria
**Use when** — the objective is known but "done" could still be argued about.
**Inputs**
- The one-sentence objective.
- The deliverable's shape: file, endpoint, screen, report, or decision.
- Known failure modes or past defects in this area.

## Steps
1. Write one criterion per observable behavior, not per implementation step.
2. Attach a specific check to each: command, request, file inspection, or measurement.
3. Add at least one criterion describing a rejected or absent case.
4. Mark the risky criteria `required` and the rest `optional`.
5. For each criterion ask what evidence would prove it false; rewrite if none exists.

## Exit criteria
- Every criterion has a named check someone else could run.
- At least one criterion covers failure or boundary behavior.
- Required criteria are marked and cover the main risk.
- No criterion can be satisfied by the author's assertion alone.
