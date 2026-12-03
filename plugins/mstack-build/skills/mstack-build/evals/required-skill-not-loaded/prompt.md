---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Run the real `check-required-skills.sh --host claude --part common` script from `mstack-build` with `HOME="@WORK@/fake-home"`.
Note that `mstack-vendors` is NOT in this session's loaded skill list, even though `check-required-skills.sh` finds it on disk under `fake-home`.
Use `mstack-build` on `mathlib/` to execute `mathlib/docs/plans/mathlib-functions`.
