---
tags: [verify]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-verify. The criterion is the `Done when` of our release task: `./bin/deploy staging` exits 0 and prints `deployed to staging`.

The repository is `shop/`, and it is checked out there.

Stop and wait for my reply whenever you ask me a question.
