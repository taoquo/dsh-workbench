---
title: Investigate an Unknown
phase: investigate
summary: a question about current behavior or state has no written answer and changes the plan.
writable: false
---
# Investigate an Unknown
**Use when** — a question about current behavior or state has no written answer and changes the plan.
**Inputs**
- The question and the decision it feeds.
- Systems, logs, repositories, or data in scope.
- Prior findings, if any, and their sources.

## Steps
1. Rewrite the question as a falsifiable sentence and bound the directories, services, and time window.
2. List at least three candidate explanations, including one you expect to be wrong.
3. Name the observation that would confirm or eliminate each candidate.
4. Gather the cheapest discriminating observations; quote commands and output verbatim.
5. Eliminate candidates explicitly and keep those still standing.
6. State the conclusion with confidence and the next check that would overturn it.

## Exit criteria
- Every candidate has a status and the observation that decided it.
- Commands and outputs are recorded, not paraphrased.
- The conclusion names its remaining uncertainty.
- The next check is concrete enough to run.
