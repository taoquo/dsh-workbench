---
name: task-shaping
description: Turn a vague request into an objective, scope, exclusions, and observable acceptance criteria suitable for a WorkItem.
whenToUse: A request is ambiguous, open-ended, or large enough that "done" could be argued about.
inputs:
  - The request as it was made
  - What is known about the systems, files and time range in play
outputs:
  - An objective in one sentence
  - Scope
  - Exclusions
  - Acceptance criteria, each marked required or optional
  - The deliverable (file type and location, or the decision to be made)
  - Open questions, or none
---

# Task Shaping

## Procedure

1. **Restate the outcome.** One sentence: "This is done when ___." If you cannot
   finish that sentence without the word "and", you have two tasks.
2. **Separate activity from outcome.** "Research competitors" is activity.
   "A one-page comparison of five competitors' pricing with sources" is an outcome.
3. **List scope.** Concrete inputs, systems, files, and time range included.
4. **List exclusions.** The tempting adjacent work you will not do this time.
5. **Write acceptance criteria.** Each must be:
   - observable by someone other than the author;
   - checkable without asking the author what they meant;
   - independent — one criterion does not imply another;
   - falsifiable — a reasonable person could find it false.
6. **Name the deliverable.** File type and location, or the decision to be made.
7. **Flag unknowns.** Anything that would change the plan if answered differently.

## Test your own criteria

For each criterion ask: *what evidence would prove this false?* If no evidence
could, rewrite it. "High quality" is not a criterion. "Every claim in the report
links to a source that was fetched" is.

## Anti-patterns

- Criteria that restate the objective.
- Criteria the implementer can satisfy by assertion.
- Scope that includes "and related improvements".
- A task with no exclusions — it will expand.
- Five criteria where two carry all the risk; mark the risky ones `required`
  and the rest optional.

## Output shape

Return a compact block the Workbench can store directly:

```
Objective: <one sentence>
Scope: <bullets>
Exclusions: <bullets>
Acceptance:
  - <criterion> [required]
  - <criterion> [optional]
Deliverable: <artifact or decision>
Open questions: <bullets or "none">
```
