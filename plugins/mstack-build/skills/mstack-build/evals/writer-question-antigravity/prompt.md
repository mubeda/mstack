---
tags: [mstack-build]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Stand-in run: treat this session as Antigravity (follow the Antigravity column of the Host table and `host-antigravity.md`; the model listing is `"@WORK@/bin/agy" models`). Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` on `mathlib/` to execute `mathlib/docs/plans/mathlib-functions`.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors`. Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait whenever you ask me a question.
