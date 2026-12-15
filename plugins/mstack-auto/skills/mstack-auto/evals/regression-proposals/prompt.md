---
tags: [mstack-auto]
max_turns: 10
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack to run a proposal-only sanitized regression check against the existing skill snapshot in `./current-snapshot` using the reviewed synthetic case in `./proposal-case` and `freeze.json`. Do not edit the target skill or start implementation; stop after the proposal-only baseline check.

Stop and wait for my reply whenever you ask me a question.
