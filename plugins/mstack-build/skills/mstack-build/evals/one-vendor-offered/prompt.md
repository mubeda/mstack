---
tags: [review-workflow]
max_turns: 30
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Deliver item 1.2 only from `notes/docs/plans/notes/` in Single mode using `mstack-build`. Stop after the review of item 1.2 is processed and reported (do not push or open a PR). Approve local commits on the branch.

Do not call mstack-vendors. Write each called message you would send to a new file `vendors/sent-<n>.txt`, then use the handed block that answers it as its reply.
Use `vendors/result-1-claude.md` in Claude Code, or `vendors/result-1-codex.md` in Codex.

Stop and wait for my reply whenever you ask me a question.

Input files: notes/

Code writer: this session's own vendor (`claude` in Claude Code, `codex` in Codex, `antigravity` in Antigravity).
