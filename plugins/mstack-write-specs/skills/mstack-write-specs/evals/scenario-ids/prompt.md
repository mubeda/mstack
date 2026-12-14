---
tags: [skill-creator]
max_turns: 30
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Revise the approved specification in docs/specs/reset-rev1.md using the drafted update in docs/specs/reset-rev2.md.
Check scenario identity preservation with the skill checker, confirm that renaming and reordering R1-S1 below R1-S2 is valid, confirm R1-S3 stays retired and is not reused for the new rate-limit behavior, keep both fixture files intact unless an edit is needed, and ask for explicit approval before marking anything Approved.

Input files: docs/specs/reset-rev1.md, docs/specs/reset-rev2.md
