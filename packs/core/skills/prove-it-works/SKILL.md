---
name: prove-it-works
description: Demonstrate that each acceptance criterion holds against the real artifact, with captured evidence.
whenToUse: Work is about to be called done, reviewed, or handed off and the claim must survive someone else checking it.
inputs:
  - The acceptance criteria, copied verbatim from the WorkItem
  - The real artifact to demonstrate against
  - A clean state to run from, with commit, branch, version and config recorded
outputs:
  - One entry per criterion with action, output and environment
  - The negative case for each check
  - A status per criterion (passed, failed or inconclusive)
  - Any criterion that could not be tested, and why
---

# Prove It Works

The claim under test is not "the work is good" but "criterion N holds." Prove it one
criterion at a time.

## Sequence

1. **Restate the criteria verbatim.** Copy them from the WorkItem. Do not improve
   them now; if one is unfalsifiable, flag it instead of interpreting it.
2. **Design the smallest demonstration for each.** A command, a request, a click
   path. It must exercise the real artifact, not a mock or a description of it.
3. **Include the failure case.** Show at least one input or condition where the
   behavior is absent or rejected. A check that passes everything proves nothing.
4. **Run it fresh.** Start from a clean state when the criterion is about setup.
   Record the commit, branch, version, and config.
5. **Capture the output.** Paste the command and its output, or save the log,
   screenshot, or file. A summary is not evidence.
6. **Mark each criterion** `passed`, `failed`, or `inconclusive`. Inconclusive is
   a valid result; guessing is not.
7. **Report failures before successes.** Lead with anything that did not hold, then
   the rest.

## Evidence to produce

- One entry per criterion: action, output, and environment.
- The negative case for each check.
- A status line per criterion.
- Any criterion that could not be tested and the reason.

## Failure modes this prevents

- **Self-attestation** — "tested locally" with nothing attached.
- **Mock testing** — proving the stub works, not the system.
- **Happy path only** — no rejection or boundary case.
- **Stale evidence** — a passing run from before the last change.
- **Completion by assertion** — status moved without a check.
