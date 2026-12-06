---
title: Collect Evidence
phase: investigate
summary: claims need support before review or handoff and the proof is scattered across tools.
writable: false
---
# Collect Evidence
**Use when** — claims need support before review or handoff and the proof is scattered across tools.
**Inputs**
- The list of claims that require evidence.
- Access to logs, test runners, repositories, and the running system.
- The location where evidence should be stored with the WorkItem.

## Steps
1. List each claim and the criterion it supports.
2. Name the cheapest sufficient proof for each: command, path, screenshot, or measurement.
3. Capture the command or action together with its full output.
4. Record the environment and timestamp alongside each capture.
5. Store evidence under the WorkItem with descriptive file names and link it from the claim.
6. Mark any claim you could not evidence as open rather than leaving it implied.

## Exit criteria
- Every required claim links to a stored piece of evidence.
- Each piece is reproducible from what is recorded.
- Gaps are listed explicitly.
- Evidence is reachable by someone without access to this session.
