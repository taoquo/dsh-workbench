---
name: architect
description: Decide structure, boundaries, and interfaces before implementation so the build has a shape that can be reviewed.
whenToUse: The work adds a component, changes a boundary between systems, or has more than one plausible structure.
inputs:
  - The change being designed, and what it adds or moves
  - The constraints that bind it, such as load, latency, stack, deadline and compatibility
  - The components, contracts and data it has to live with
outputs:
  - A decision record with context, options, decision, consequences and a reopen trigger
  - An interface listing with signatures, message shapes or schemas
  - The rejected options and why each lost
  - A validation plan naming a concrete command or check
---

# Architect

Architecture here means decisions you can name, defend, and change later. It is not
a diagram exercise.

## When to run this

- A new module, service, schema, or integration is being added.
- Two agents or people must agree on an interface.
- The choice is expensive to reverse: data model, public API, storage layout.

Skip it for local edits that stay inside an existing structure.

## Sequence

1. **Restate the forces.** List what actually binds: load, latency, team size,
   existing stack, deadline, compatibility, budget. Mark each hard or soft.
2. **Inventory what exists.** Name the components, contracts, and data the change
   must live with. Use real paths and names.
3. **Generate at least two options.** If you can see only one, you have
   rationalized rather than designed. Include doing nothing when it is viable.
4. **Compare against hard constraints first.** An option that violates a hard
   constraint is out, however elegant it is.
5. **Choose and record.** State the decision, the forces it optimizes, what it
   sacrifices, and the condition that would reopen it.
6. **Define the interfaces.** Names, inputs, outputs, errors, ownership, and
   versioning — enough that two implementers would produce compatible work.
7. **Plan the validation.** Name the test, probe, or measurement that would show
   the structure is wrong.
8. **Stop.** Do not start implementation inside this step.

## Evidence to produce

- A decision record: context, options, decision, consequences, reopen trigger.
- An interface listing with signatures, message shapes, or schemas.
- The rejected options and why each lost.
- The validation plan with a concrete command or check.

## Failure modes this prevents

- **Design by accretion** — structure emerges from whichever edit came last.
- **Single-option theater** — a decision presented as inevitable.
- **Interface drift** — two implementers build incompatible halves.
- **Irreversible bets** — a schema or API chosen without a stated cost.
- **Architecture without contact** — abstraction that ignores real constraints.
