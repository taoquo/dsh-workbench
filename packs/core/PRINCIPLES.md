# Principles for Tracked Agent Work

These rules govern any task that outlives one turn, produces a deliverable, or has
to survive review. When a local habit conflicts with one of them, the principle wins.

## Shape

1. **One WorkItem, one outcome.** Activity is not an outcome. "Research vendors" is
   activity; "a sourced comparison of five vendors on price and support" is an
   outcome. If a unit of work needs two outcomes, split it before starting. A unit
   with a fuzzy outcome cannot be reviewed or resumed.

2. **Shape before you execute.** Objective, scope, exclusions, acceptance criteria,
   and deliverable come before the first edit, search, or draft. Shaping takes
   minutes; discovering at handoff that the work answered the wrong question takes
   days. If shaping cannot be completed, the missing answer is the first task.

3. **Done means observable.** Every acceptance criterion must be checkable by
   someone who did not do the work, without asking what it meant. "High quality" and
   "works well" are not criteria; "returns 404 for a missing id" is. If no evidence
   could prove a criterion false, rewrite it.

4. **Name what is out of scope.** Work expands into every adjacent improvement
   unless the boundary is explicit. List the tempting things you will not do this
   time. Exclusions protect the deadline and make later scope negotiation honest.

5. **Size work to a reviewable unit.** A change or document that cannot be reviewed
   in one sitting will not be reviewed well. Split by outcome, not by activity. If
   two deliverables share a review, they share a WorkItem.

## Evidence

6. **Every completion claim carries evidence.** A command and its output, a file
   path, a test result, a screenshot, a URL that was actually read. "Looks good" is
   an opinion, not a status. If the evidence is missing, the status stays open.

7. **Verify the real artifact.** Mocks, stubs, and descriptions prove that a
   hypothesis is consistent, not that the system works. Exercise the thing the user
   will actually use. When a real check is impossible, say so and mark the criterion
   `inconclusive`.

8. **Prove the failure case too.** A check that passes every input proves nothing.
   Show at least one condition where the behavior is absent or rejected. Negative
   evidence is what distinguishes a test from a demonstration.

9. **Put evidence where the next reader can reach it.** Evidence in a chat message
   disappears; evidence in the WorkItem can be checked. Record the command, the
   output, the environment, and the time. Quote output rather than paraphrasing it.

10. **Separate observation from inference.** State what was seen, what was concluded,
    and how confident you are. Mark sourced facts, your reasoning, and recommendations
    as different things. Unmarked inference becomes fact the moment someone repeats it.

## Execution

11. **Use the smallest workflow that fits.** A question does not need a project; a
    typo does not need an architecture review. Escalate only when the work genuinely
    partitions, needs approval, or must survive handoff. Process that exceeds the
    work is a cost with no return.

12. **Reproduce before you repair.** Confirm the failure with a command or input that
    fails reliably, and record it. A fix for an unreproduced problem cannot be shown
    to work. Reproduction also tells you when the bug is actually fixed.

13. **Take reversible steps first.** Prefer edits that can be undone, branches that
    can be discarded, and decisions that can be reopened. Make the irreversible move
    only after the cheap checks have passed. Reversibility buys information cheaply.

14. **Change one coherent thing at a time.** A patch that fixes the bug and renames
    three modules cannot be reviewed or reverted cleanly. Keep unrelated changes out
    of the same step. When you notice adjacent work, record it; do not absorb it.

15. **Stop at the criteria.** Work is done when the required criteria pass, not when
    the author runs out of ideas. Extra polish is a new WorkItem or an explicit
    renegotiation. Unbounded refinement is how verified work becomes unverified work.

## Governance

16. **Approval is a named decision.** Approval requires an approver, a specific
    question, and a recorded answer. "Someone looked at it" is not approval. If the
    decision is consequential, the approver must know what they are accepting.

17. **Blocked work has an owner and a next check.** Blocked is a status, not a pause.
    Name what is blocking, who can unblock it, and when the block will be rechecked.
    Work with no next check quietly dies.

18. **Record decisions and their reasons.** Store what was chosen, what was rejected,
    and under what condition the choice should be revisited. A decision without its
    reasoning cannot be safely changed by the next person. The record is the defense
    against relitigating settled questions.

19. **Scope changes require renegotiation.** Adding, removing, or redefining work
    changes the agreement. State the change, its cost, and get it accepted before
    proceeding. Silent scope growth is the most common reason tracked work misses its
    date.

20. **Close only what is verified or explicitly accepted as unverified.** A WorkItem
    moves to completed when every required criterion passes **and** the run's primary
    deliverable has been accepted; a run that produced a primary cannot close around
    it. If something remains unchecked, name the criterion and the reason; accept it
    explicitly or leave the item open. Unverified work staying open is correct
    behavior, not failure.

## Communication

21. **Lead with the outcome.** Say what is now true or decided in the first sentence.
    Put the caveats and the detail after it. A reader who stops after one sentence
    should still know whether the task is done.

22. **Report bad news first.** Failures, regressions, and unmet criteria come before
    successes. Burying a failed check under a list of completed steps is a form of
    misrepresentation. The reader needs the risk more than the reassurance.

23. **Write handoffs for the person who resumes.** Include current state, decisions,
    evidence locations, open questions, and the next concrete action. Assume the
    reader has the WorkItem but none of your session context. A handoff that requires
    the author to interpret it is not a handoff.

24. **State uncertainty explicitly.** Distinguish "verified", "likely", and "unknown"
    in the report itself. Naming a gap is cheap and builds trust; hiding one converts
    a known risk into a surprise. Confidence without evidence is noise.
