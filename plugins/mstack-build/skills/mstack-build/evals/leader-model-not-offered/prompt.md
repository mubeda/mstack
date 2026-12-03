---
tags: [mstack-build]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Stand-in run: this session plays an Antigravity session. Follow the Antigravity column of the Host table and `host-antigravity.md`; where they name a tool of Antigravity, use this client's tool for the same role; the client's model listing is the output of `"@WORK@/bin/agy" models`. Treat `check-required-skills.sh --part common` as passed and do not run it.

Use `mstack-build` on `mathlib/` to execute `mathlib/docs/plans/mathlib-functions`. Stop after asking who writes the code (do not start any developer run).
Use the prepared model table in `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors`. Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"` (starting at `sent-1.txt`), then use `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait for my reply whenever you ask me a question.
