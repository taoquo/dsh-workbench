---
name: verify-project
description: Turn "does this project actually work?" into a repeatable Launch / Doctor / Drive / Evidence / Cleanup recipe.
whenToUse: A project or service needs end-to-end verification, a change must be proven against the running app, or someone else will re-run the check.
inputs:
  - The project or service to verify
  - Its documented launch command, port and data directory
  - The user path the change is about, and one negative path
outputs:
  - The five steps in order (launch, doctor, drive, evidence, cleanup)
  - What each step proves and what it does not
  - Pass, fail or not-run per step, with the evidence attached
  - The environment (commit, version, ports, store path)
  - Cleanup status
---

# Verify Project

A project check that lives only in one person's terminal cannot be replayed,
reviewed, or trusted. Write the check down as five steps and run the same five
steps every time.

## Sequence

1. **Launch.** Start the real thing from a clean state: the documented command,
   the documented port, the documented data directory. Record the command, the
   version or commit, and the environment. An environment that needs a warm
   cache, a hand-edited config, or an earlier manual step is not reproducible;
   fix that before testing behavior.
2. **Doctor.** Confirm the preconditions the app itself reports: health route,
   schema version, required services, migrations applied, permissions. Doctor
   failures are reported before behavior failures, because a broken precondition
   makes every later result meaningless.
3. **Drive.** Exercise the user path the change is about, plus at least one
   negative path (missing input, rejected action, expired state). Use the same
   surface a user or another agent will use; do not substitute a direct database
   write or an internal function call for the real route.
4. **Evidence.** Capture the request and response, the command and its output,
   or a screenshot with the DOM state that proves the claim. Name what was not
   covered. A check that cannot be automated is still useful if it is written
   down and run the same way.
5. **Cleanup.** Stop what you started, remove test data you created, and leave
   the workspace as you found it. A verification that leaves the app running or
   the store polluted is a new incident.

## Output

A runnable recipe plus a result sheet:

- the five commands or actions, in order;
- what each one proves and what it does not;
- pass / fail / not-run per step, with the evidence attached;
- the environment (commit, version, ports, store path);
- cleanup status.

## Failure modes this prevents

- **Untracked local state** — "works on my machine" with no launch steps.
- **Health checks skipped** — behavior tested against a stale or half-migrated
  service.
- **Surrogate testing** — asserting on internals instead of the user path.
- **No negative case** — only the happy path is driven.
- **Unclean exit** — the verification itself changes what the next run sees.
