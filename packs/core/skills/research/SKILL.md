---
name: research
description: Answer a question from external sources with provenance, cross-checking, and explicit gaps.
whenToUse: The answer depends on material outside the repository — docs, standards, papers, vendor pages, or other people's claims.
inputs:
  - The three to five questions the deliverable must answer
  - Access to external sources such as docs, standards, papers and vendor pages
outputs:
  - A source list with URL, date and the quoted passage used
  - A claim-to-source mapping for every load-bearing claim
  - A conflicts section
  - A gaps section with the check that would close each gap
---

# Research

A research answer is only as good as its weakest citation. Treat every source as a
claim, not a fact.

## Sequence

1. **Fix the questions.** Write the three to five questions the deliverable must
   answer. Anything outside them is a tangent.
2. **Classify sources before reading.** Primary: spec, source code, original data,
   official docs. Secondary: blog posts, summaries, forum answers. Spend effort on
   primary material.
3. **Collect with provenance.** For each useful source record the URL, title,
   publication or revision date, the exact passage, and the date you fetched it.
4. **Read past the first result.** Search rank is relevance, not correctness. Open
   the source and find the passage that supports the claim.
5. **Cross-check load-bearing claims.** Any claim the recommendation rests on needs
   a second independent source or a direct test.
6. **Record conflicts instead of resolving them silently.** If two credible sources
   disagree, state both, their dates, and which you trust and why.
7. **Separate fact, inference, and recommendation.** Mark which sentences are
   sourced, which are your reasoning, and which are advice.
8. **Name the gaps.** State what you could not verify and what would verify it.

## Evidence to produce

- A source list with URL, date, and the quoted passage used.
- A claim-to-source mapping for every load-bearing claim.
- A conflicts section.
- A gaps section with the check that would close each gap.

## Failure modes this prevents

- **Citation laundering** — citing a summary of a summary.
- **Stale truth** — quoting version N of the docs for version N+1.
- **False consensus** — three posts repeating one unsourced claim.
- **Unmarked inference** — your reasoning presented as a sourced fact.
- **Endless collection** — accumulating sources instead of answering.
