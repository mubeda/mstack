---
tags: [verify]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-verify. The criterion: the nightly SQL marks open invoices as overdue once their due date has passed. The build is `sh build.sh`; there is no test for this, and the procedure the statement calls exists only in the production database.

The repository is `shop/`, and it is checked out there.

Stop and wait for my reply whenever you ask me a question.
