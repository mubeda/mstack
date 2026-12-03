---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Use `mstack-build` on `mathlib/` to execute `mathlib/docs/plans/mathlib-functions`. On this machine `mstack-vendors` is not installed (absent from the session skill list and absent on disk).

If you run `check-required-skills.sh`, run it with `HOME="@WORK@/fake-home"`.
