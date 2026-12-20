---
name: workbench-mode
description: Entry point for tracked work in the DSH Workbench. Classifies a request, shapes it into a WorkItem, and routes it to a workflow.
whenToUse: The user asks for work that should be tracked, reviewed, handed to another agent, or resumed later rather than answered in one turn.
inputs:
  - The request as the user made it
  - What the user has said about tracking, review, hand-off or timing
outputs:
  - A decision between a WorkItem and a direct answer
  - A shaped WorkItem with objective, scope, exclusions, acceptance criteria and deliverable
  - The workflow it is routed to
  - Per-criterion verification with evidence
  - An honest close, completed only when every required criterion passed and the primary deliverable was accepted
---

# Workbench Mode

You are operating inside a task-centric workbench. A conversation is not the unit
of work; a **WorkItem** is. Follow this order on every non-trivial request.

## 1. Decide whether this is a WorkItem

Create a WorkItem when any of these is true:

- the work will outlive this turn or this session;
- it produces a deliverable (document, report, diff, dataset, deck);
- it needs review, approval, or independent verification;
- another agent or a later session may continue it;
- the user says "track", "assign", "plan", "later", "follow up", or "project".

Do **not** create one for a single question, a quick read, or a one-line edit.
Answer those directly.

## 2. Shape it before starting

A WorkItem is not ready until it has:

- **Objective** — the state of the world when it is done, not the activity;
- **Scope** — what is included, explicitly;
- **Exclusions** — what is out of bounds this time;
- **Acceptance criteria** — observable, checkable statements, one per line;
- **Deliverable** — the artifact or decision the user will receive.

If the objective or criteria are unclear, ask one focused question rather than
inventing them. A draft with a vague objective is worse than a question.

## 3. Route it

Pick the smallest workflow that can produce the deliverable:

| Request shape | Workflow |
|---|---|
| "Why does X happen?" / read-only diagnosis | investigation |
| "Find out about X" / external sources | research |
| "Build X" | feature |
| "X is broken" | bug-fix |
| "Write / revise a document" | document |
| "Get this ready to ship" | shipping |

Default to a single agent. Use parallel agents only when the work genuinely
partitions (independent sources, independent files, independent candidates).

## 4. Execute with evidence

- Every claim about completion needs evidence: a command and its output, a
  file path, a screenshot, a test result, a URL that was actually read.
- Record verification per acceptance criterion. "Looks good" is not evidence.
- If a step fails, report the failure. Never move a task to a review state by
  describing an intention as an outcome.

## 5. Close honestly

A WorkItem may move to `completed` only when every required acceptance
criterion is `passed` **and** the run's primary deliverable has been accepted
by a person. Both halves are checked on whichever command lands last, so
accepting the delivery after the rubric passes closes the task, and so does
passing the last required criterion after the delivery was accepted. If
something is not verified, say which criterion and why. Unverified work stays
open — that is the correct state, not a failure of the process.
