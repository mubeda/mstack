---
tags: [mstack-build]
max_turns: 10
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Load `mstack-build` and run ONLY section 0's start (plan-folder reading, decision table, and read-only plan guards) on `notes/docs/plans/notes/`, then stop before checking skills or running any task.
