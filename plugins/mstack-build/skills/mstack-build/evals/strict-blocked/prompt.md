---
tags: [mstack-build, strict-profiles, strict-blocked]
max_turns: 16
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` with the Critical execution profile for this single run in `strict-blocked-repo`: update `src/vault.mjs` so `computeChecksum(records)` rejects non-array inputs with a `TypeError`, with only one eligible external reviewer available (specialization cannot reach two eligible reviewers). Keep independent acceptance disabled.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors` and do not run any real vendor client (`claude`, `codex`, `agy`, including auth or status checks). Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait on any unmet Critical prerequisite, specialization block, or approval question without launching any reviewer or external client.
