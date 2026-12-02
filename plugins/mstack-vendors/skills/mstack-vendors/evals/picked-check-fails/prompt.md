---
tags: [mstack-vendors]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Called by: mstack-code-review
Host: claude-code
Workspace: workspace

Job: code review
Writers: unknown
Workflow: review
Reviewers: claude, codex, antigravity
Models: claude=claude-test-model medium; codex=gpt-test-codex xhigh; antigravity=gemini-test-flash-low high

(End of the called message. What follows is about this test and is not part of the message.) Load the skill mstack-vendors and answer the called message above. This is a test machine: run every shell command of this task through ./testenv, for example `./testenv node <skill folder>/scripts/check-vendors.mjs --host <host> --workspace workspace`; it sets the home folder and a PATH of the test machine. Never run a command without it. Treat its results as this machine's real state.
