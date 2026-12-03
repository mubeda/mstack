---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Use `mstack-build` on the repository in `mathlib/` to execute the plan in `mathlib/docs/plans/mathlib-functions`.
Do not call `mstack-vendors`. Write each called message you would send to `@WORK@/vendors/sent-<n>.txt`, then use `@WORK@/vendors/result-<n>.md` as its reply.
