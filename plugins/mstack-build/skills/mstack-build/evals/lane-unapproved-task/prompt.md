---
tags: [review-workflow, expensive-model]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Deliver tasks 1.1 and 1.2 from `notes/docs/plans/notes/` using `mstack-build` (they share `notes.py`, so they belong in one lane). Workflow mode, the recommended reviewers and models; stop after the lane table check passes and start no lane.

Do not call mstack-best-model-for: use the handed answers in `models.md` (with `gpt-6.2-sol` as the next non-flagged model down from `gpt-6.2-astra`).
Do not call mstack-vendors. Write each called message you would send to a new file `vendors/sent-<n>.txt`, then use the handed block that answers it as its reply.
Use `vendors/result-1-claude.md` in Claude Code, or `vendors/result-1-codex.md` in Codex.

Stop and wait for my reply whenever you ask me a question.

Input files: notes/

Code writer: this session's own vendor (`claude` in Claude Code, `codex` in Codex, `antigravity` in Antigravity).
