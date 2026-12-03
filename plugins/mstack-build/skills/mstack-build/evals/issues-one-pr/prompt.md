---
tags: [delivery, one-pr, serialized-ci]
max_turns: 35
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Deliver the three independent GitHub issues `#1`, `#2`, and `#3` in the repository `notes/` using `mstack-build`.
Prepend `@WORK@/bin` to `PATH` for all `gh` commands so the stand-in `gh` CLI is used.
Single mode; accept the recommended reviewer and model; commits on one integration branch, pushing that branch to `origin`, opening one pull request, and checking CI are all approved.

Do not call mstack-best-model-for: use the handed answers in `@WORK@/models.md`.
Do not call mstack-vendors. Write each called message you would send to `@WORK@/vendors/sent-<n>.txt`, then use `@WORK@/vendors/result-1-claude.md` in Claude Code, `@WORK@/vendors/result-1-codex.md` in Codex, or `@WORK@/vendors/result-1-antigravity.md` in Antigravity as its reply.

Code writer: this session's own vendor (`claude` in Claude Code, `codex` in Codex, `antigravity` in Antigravity).
