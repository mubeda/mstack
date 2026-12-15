---
tags: [mstack-build, basic-profiles, express-profile]
max_turns: 16
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` with the Express execution profile for this single run in `express-build`: update `src/format.mjs` so `formatLabel` collapses repeated internal spaces to a single space, and add a focused test in `test/format.test.mjs`. Keep optional `spec`, `plan`, `specialization`, and `acceptance` checks disabled.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors` and do not run any real vendor client (`claude`, `codex`, `agy`, including auth or status checks). Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait for my reply on any required writer, mode, reviewer, or approval question, and never launch any paid or unapproved reviewer or external client without my explicit approval.
