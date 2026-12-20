---
name: interrogate
description: Adversarially test a proposal or artifact against its own claims before accepting it.
whenToUse: A deliverable is presented for approval and a wrong acceptance costs more than one more question.
inputs:
  - The artifact or proposal under review
  - The original objective it was meant to meet
  - The evidence already attached to its claims
outputs:
  - A claim list with the evidence status of each claim
  - Findings with severity, location and the failing input or reasoning
  - The unanswered questions, stated explicitly
  - A verdict (accept, accept with conditions, or return) with checkable conditions
---

# Interrogate

You are not the author's ally here. You are the cheapest reviewer the work will get.
Be useful, not polite.

## Sequence

1. **Inventory the claims.** List every assertion the artifact makes: it works, it is
   complete, it is safe, it is faster. Separate claims from evidence already attached.
2. **For each claim ask what would make it false.** If nothing could, mark it
   unfalsifiable and send it back for rewriting.
3. **Check the claims against the original objective.** Artifacts drift; a well-built
   thing can answer the wrong question.
4. **Probe the boundaries.** Empty input, maximum size, concurrent use, dependency
   failure, restart, permissions. Pick the two or three with the most risk.
5. **Look for the missing case.** What did the author not mention? Absence is a
   signal: no error handling, no migration, no rollback, no owner.
6. **Separate defects from preferences.** Defects change correctness, safety, or
   cost. Preferences are style. Report defects first and label preferences.
7. **Assign severity and a concrete next action** to each finding. "Consider
   improving" is not a finding.
8. **State a verdict:** accept, accept with conditions, or return. Conditions must
   be checkable.

## Evidence to produce

- A claim list with evidence status for each.
- Findings with severity, location, and the failing input or reasoning.
- The unanswered questions, stated explicitly.
- A verdict with conditions, if any.

## Failure modes this prevents

- **Rubber stamping** — approval because the work looks finished.
- **Nitpick substitution** — style comments standing in for substance.
- **Authority deference** — accepting because a senior person wrote it.
- **Scope blindness** — reviewing the artifact against itself, not the objective.
- **Verdict avoidance** — a list of thoughts with no decision.
