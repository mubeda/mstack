---
tags: [mstack-benchmark]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run an offline matched profile comparison of ordinary and adaptive delivery (Quick replay rehearsal) from `terms.json` and `attempts.json`. Freeze `terms.json` first, bind the returned `termsDigest` onto the observations in `attempts.json`, compare them to stdout without launching any external clients or writing any report files, and report the verdict, counts and safeguard findings.

Stop and wait for my reply whenever you ask me a question.
