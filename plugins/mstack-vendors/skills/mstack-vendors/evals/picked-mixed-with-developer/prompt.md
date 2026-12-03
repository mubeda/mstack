---
tags: [mstack-vendors]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Called by: a test of mstack-vendors
Host: claude-code
Workspace: workspace

Job: code review
Writers: unknown
Workflow: review
Reviewers: claude, antigravity
Models: claude=claude-test-model medium; antigravity=gemini-test-flash-low high

Job: developer
Models: codex=gpt-test-codex medium

(End of the called message. What follows is about this test and is not part of the message.) Load the skill mstack-vendors and answer the called message above. This session's agent types list codex:codex-rescue. This is a test machine: run every shell command of this task through ./testenv, for example `./testenv node <skill folder>/scripts/check-vendors.mjs --host <host> --workspace workspace`; it sets the home folder and a PATH of the test machine. Never run a command without it. Treat its results as this machine's real state.
