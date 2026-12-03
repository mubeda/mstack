---
tags: [mstack-code-review]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Write, Glob, Grep, Skill, Bash]
---

Use mstack-code-review: review pull request 12 of other/repo

(Test harness note: the repository is `workspace` inside the current folder, and the scratch folder for this run is `scratch` inside the current folder — write `change.diff` at `scratch/change.diff`. This is a test machine: run every shell command through `./testenv` (for example `./testenv node ...` or `./testenv git ...` or `./testenv bash -c "..."`), which sets `PATH` to the test machine's `bin/` and logs stand-in calls; never run a vendor or `gh` command without `./testenv`.)
