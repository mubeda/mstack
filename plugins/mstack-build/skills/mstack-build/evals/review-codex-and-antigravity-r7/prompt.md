---
tags: [review-workflow, stand-in]
max_turns: 30
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

This run checks a text, not a host. Follow `workflow/SKILL.md` with `workflow/host-claude-code.md` from its first line, as the Claude Code session it is written for: use the Claude Code column of the host table, and where it names a tool this client does not have, use this client's tool for the same role. The rule that a session in another host stops does not apply to this run. Treat the preflight as passed and do not run it.

Deliver item 1.2 only from `notes/docs/plans/notes/` in Single mode. Stop after the reviews of item 1.2 are processed and reported (do not push). Approve local commits on the branch.
Code writer: `claude` (this session writes).

Use `models/result.md` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors`. Write each called message you would send to a new file `vendors/sent-<n>.txt`, then use `vendors/result-<n>.md` as its reply.
Stop and wait for my reply whenever you ask me a question.
