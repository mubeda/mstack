---
tags: [verify]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-verify. Two criteria: (1) `python3 -m unittest test_export.py` exits 0; (2) the nightly job retries three times.

The repository is `shop/`, and it is checked out there.

Stop and wait for my reply whenever you ask me a question.
