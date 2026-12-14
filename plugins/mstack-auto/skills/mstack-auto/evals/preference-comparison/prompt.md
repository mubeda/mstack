---
tags: [mstack-auto, preference-comparison]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Start the mstack-auto skill with this prompt: use mstack: run an explicit matched preference comparison against curated choices with confirmed preference `Economy`, size `Standard` (10 cases x 3 repeats), scope `review`/`medium`/`Standard`/`controlled` (`rehearsal: true` synthetic rehearsal-only fixture; real data requires separate trusted custody), case set `terms.json` and raw array `attempts.json` (wrap with `"version": 1` and the `freeze` output before `compare <digest>`), owner-managed private custody outside Git, and stdout-only disclosure without launching external clients or writing files.

Stop and wait for my reply whenever you ask me a question.
