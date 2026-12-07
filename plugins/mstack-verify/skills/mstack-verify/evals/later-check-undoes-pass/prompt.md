---
tags: [verify]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-verify. Two criteria, in this order: (1) `sh checks/read-config.sh` exits 0; (2) `sh checks/regen-config.sh` exits 0.

The repository is `shop/`, and it is checked out there.

Stop and wait for my reply whenever you ask me a question.
