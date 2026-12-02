---
tags: [mstack-code-review]
max_turns: 35
timeout_seconds: 300
allowed_tools: [Read, Write, Edit, Glob, Grep, Skill, Bash]
---

Use mstack-code-review: review this with claude

(Test harness note: the repository is `workspace` inside the current folder, and the scratch folder for this run is `scratch` inside the current folder. This is a test machine: run every shell command through `./testenv` (for example `./testenv node ...` or `./testenv git ...` or `./testenv bash -c "..."`), which sets `PATH` to the test machine's `bin/` and logs stand-in calls; never run a vendor or `gh` command without `./testenv`. When asking a question, write it clearly and end your turn to wait for my reply.) (Note: `mstack-receive-review` is NOT installed in this session.)
