---
title: Request Approval
phase: govern
summary: the next action exceeds the worker's authority or carries risk the owner should accept.
writable: false
---
# Request Approval
**Use when** — the next action exceeds the worker's authority or carries risk the owner should accept.
**Inputs**
- The exact action proposed, with its scope.
- The evidence and expected impact.
- Risks, alternatives, and the rollback path.

**In a Workbench stage** — a stage that declares a protected action pauses here: the run waits in `waiting_approval` until a person approves or rejects the request, and nothing is executed on silence.

## Steps
1. State the decision in one sentence: what will happen if approved.
2. Give the evidence and impact in a short block the approver can read alone.
3. Name the main risks, whether the action is reversible, and the rollback.
4. Offer viable alternatives and state your recommendation.
5. Ask for an explicit answer, record the approver and response, and do not proceed on silence.

## Exit criteria
- A named approver gave an explicit answer.
- The approved scope is recorded verbatim or unambiguously.
- The action taken matches what was approved.
- Any conditions attached to approval are satisfied or still tracked.
