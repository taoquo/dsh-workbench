---
title: Diagnose Root Cause
phase: investigate
summary: a defect reproduces and the mechanism behind it is still unknown.
writable: false
---
# Diagnose Root Cause
**Use when** — a defect reproduces and the mechanism behind it is still unknown.
**Inputs**
- A reliable reproduction.
- Candidate components, logs, traces, and change history.
- The system's expected behavior or invariants.

## Steps
1. Trace backward from the symptom and mark where state first diverges from expected.
2. Isolate candidates by bisecting components, inputs, or recent changes.
3. Write a mechanism statement: "A causes B because C."
4. Test the mechanism by prediction: change one condition and check the predicted effect.
5. Check for contributing factors that make the failure more likely.
6. Name the smallest change that would break the mechanism.

## Exit criteria
- The mechanism statement explains the reproduction without hand-waving.
- A prediction derived from it was tested and held.
- Cause is distinguished from trigger and from contributing factors.
- The fix scope is named, even if the fix itself is out of scope.
