---
name: investigation
description: Establish what is actually true about a system by observation before changing anything.
whenToUse: The question is why, where, or what the current state is, and the answer is not already written down.
inputs:
  - The question, written so that it can be falsified
  - The territory in scope, such as directories, services, logs and a time window
  - Read-only access to the system being observed
outputs:
  - The bounded question
  - A candidate list with status and the observation that decided each
  - Commands and outputs, quoted verbatim
  - The conclusion, its confidence, and what would overturn it
---

# Investigation

Investigation is read-only until the conclusion is supported. Change nothing while
you are still gathering facts.

## Sequence

1. **Write the question as a falsifiable sentence.** "X fails when Y" or "Z is
   configured in file W". A question you cannot falsify will produce a story.
2. **Bound the territory.** Name the directories, services, logs, and time window
   in scope. Name what you will not open.
3. **List candidate explanations.** At least three, including one you expect to be
   wrong. This stops the first plausible story from winning.
4. **Choose observations that separate them.** For each candidate, name the
   observation that would confirm or eliminate it. Prefer cheap, independent ones.
5. **Gather and record.** For every observation: the command, the output, and the
   path or URL. Never quote output from memory.
6. **Eliminate explicitly.** Strike out candidates with the observation that killed
   them and keep the ones still standing.
7. **State the conclusion with confidence and remaining uncertainty.** "Probably"
   is acceptable; "definitely" needs an observation that rules out the alternatives.
8. **Propose the next check, not the fix.** The fix belongs to the workflow that
   owns the change.

## Evidence to produce

- The bounded question.
- A candidate list with status and the observation that decided each.
- Commands and outputs, quoted verbatim.
- The conclusion, its confidence, and what would overturn it.

## Failure modes this prevents

- **Confirmation hunting** — collecting only what supports the first guess.
- **Narrative closure** — a satisfying story accepted without evidence.
- **Scope creep** — reading everything and concluding nothing.
- **Fix-first investigation** — edits that obscure the state being studied.
- **Memory drift** — quoting output that was never actually seen.
