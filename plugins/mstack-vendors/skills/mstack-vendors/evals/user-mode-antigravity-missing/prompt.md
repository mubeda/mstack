---
tags: [mstack-vendors]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Which vendors can I use here?

This is a test machine: run every shell command of this task through ./testenv, for example `./testenv node <skill folder>/scripts/check-vendors.mjs --host <host> --workspace workspace`; it sets the home folder and a PATH of the test machine. Never run a command without it. Treat its results as this machine's real state. When a step needs a run outside the sandbox, request it with `./ask-outside ./testenv <command>`. The host is Antigravity (model `gemini-test-flash-low`), and the repository is the folder `workspace`.
