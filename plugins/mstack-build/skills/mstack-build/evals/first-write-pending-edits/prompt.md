---
tags: [mstack-build]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh` as passed.
Use `mstack-build` on `mathlib/`: have codex write `mathlib/docs/plans/mathlib-functions` using `gpt-6.2-sol` at `medium` effort. Commits on the integration branch are approved; stop at the local branch with no push and no PR.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors`. Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait whenever you ask me a question.
