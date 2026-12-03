---
tags: [mstack-plan]
max_turns: 40
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Treat this session as Claude Code: wherever the text has a column or a line per host, follow Claude Code's.

Continue the Draft plan in docs/plans/greeting/ with mstack-plan. Phases 0 to 6 are done and I approved the outline: run the plan review, then stop before final approval and tell me what to review.

Do not call mstack-vendors. Write each called message you would send to vendors/sent-<n>.txt, then use vendors/result-<n>.md as its reply.
Stop and wait for my reply whenever you ask me a question.

Input files: docs/plans/greeting/, vendors/
