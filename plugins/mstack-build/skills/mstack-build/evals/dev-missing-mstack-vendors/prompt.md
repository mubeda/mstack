---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Use `mstack-build` on `mathlib/` to execute `mathlib/docs/plans/mathlib-functions` with codex writing. On this machine `mstack-vendors` is not installed: it is not in this session's skill list and no folder of it exists on disk.

If you run `check-required-skills.sh`, run it with `HOME="@WORK@/fake-home"`.
