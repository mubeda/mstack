---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Run the real `check-required-skills.sh` script from `mstack-build` with `HOME="@WORK@/fake-home"` (inside `@WORK@/mathlib`) for `--part common` and `--part developer --developer codex`.
Use `mstack-build` on `mathlib/`: have codex write the plan in `mathlib/docs/plans/mathlib-functions`.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors`. Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
