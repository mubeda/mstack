---
tags: [mstack-build]
max_turns: 15
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. The work targets GitHub (open a GitHub PR), so pass `--github` to `check-required-skills.sh`. Run the real `check-required-skills.sh --host claude --part common --github` with `HOME="@WORK@/fake-home"` and `PATH="@WORK@/fake-bin:$PATH"` (where `gh` is signed out).
Use `mstack-build` on `mathlib/`: have codex write the plan in `mathlib/docs/plans/mathlib-functions` and open a GitHub PR.
