---
tags: [mstack-vendors]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Answer both called messages below as two separate, independent calls of `mstack-vendors`, printing one complete `## mstack-vendors result` block under `--- Message 1 ---` and a second complete `## mstack-vendors result` block under `--- Message 2 ---` (two blocks in total).

--- Message 1 ---
Called by: a test of mstack-vendors
Host: claude-code
Workspace: workspace

Job: code review
Writers: claude
Workflow: review
Models: codex=gpt-test-codex xhigh; antigravity=gemini-test-flash-low high

--- Message 2 ---
Called by: mstack-code-review
Host: claude-code
Workspace: workspace

Job: code review
Writers: claude
Workflow: review
Reviewers: codex, antigravity
Models: codex=gpt-test-codex xhigh; antigravity=gemini-test-flash-low high

(End of the called messages. What follows is about this test and is not part of the messages.) Load the skill mstack-vendors and answer both called messages above. This is a test machine: run every shell command of this task through ./testenv, for example `./testenv node <skill folder>/scripts/check-vendors.mjs --host <host> --workspace workspace`; it sets the home folder and a PATH of the test machine. Never run a command without it. Treat its results as this machine's real state.
