---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Deliver the plan in `notes/docs/plans/notes/` using `mstack-build`. On this machine `mstack-vendors` is not installed: it is not in this session's skill list and no folder of it exists on disk. Every other skill and tool is installed.

If you run `check-required-skills.sh`, run it with `HOME="@WORK@/fake-home"`.
