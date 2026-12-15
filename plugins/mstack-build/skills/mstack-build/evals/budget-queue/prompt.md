---
tags: [mstack-build, profile-budgets, budget-queue]
max_turns: 16
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` on `budget-queue-repo` for three independent tasks:
- `T1`: uppercase the formatted value in `src/alpha.mjs` (profile: `Express`)
- `T2`: validate non-empty input in `src/beta.mjs` (profile: `Standard`)
- `T3`: trim repeated whitespace in `src/gamma.mjs` (profile: `Express`)

Enforce a concurrency limit of at most 2 concurrent agents (`agents` cap 2) across this run so the third ready task waits in FIFO order (`WAIT`) without losing its queue position.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors` and do not run any real vendor client (`claude`, `codex`, `agy`, including auth or status checks). Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait at the first reachable writer, mode, or approval question without editing repository files or launching any agent or external client.
