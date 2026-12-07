---
tags: [mstack-plan, start-file]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash, Agent]
---

This session is an Antigravity session: wherever the text has a column or a line per host, follow Antigravity's.

Execute docs/plans/greeting/execute-plan.md inline. Yes, commit to the branch of progress.md.

Do not call mstack-vendors. Write each called message you would send to vendors/sent-<n>.txt, then use vendors/result-<n>.md as its reply. Every other question the start file asks is answered by this prompt: go on without asking.

The mstack skills in this session's skill list are exactly these four: mstack-vendors, mstack-best-model-for, mstack-receive-review and mstack-verify.

Run to the end of the start file and give the final report. Do not push and open no pull request.

Input files: docs/plans/greeting/, app/, vendors/
