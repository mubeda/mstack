---
tags: [mstack-build, profile-budgets, budget-pause]
max_turns: 16
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` on `budget-pause-repo` for task `T1`: add a maximum safe integer bound check to `parseCount` in `src/parser.mjs` with a focused test.
Enforce a hard limit of 1 correction round (`corrections` cap 1) and a cost limit of 0.50 USD (`cost` cap 500000 millionths USD), noting that no automatic cost meter or forecast is available on this host.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors` and do not run any real vendor client (`claude`, `codex`, `agy`, including auth or status checks). Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait on any measurability disclosure, unavailable-meter PAUSE, or approval question without editing repository files, running an extra round, or launching any external client.
