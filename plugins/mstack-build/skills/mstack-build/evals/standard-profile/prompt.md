---
tags: [mstack-build, basic-profiles, standard-profile]
max_turns: 16
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` with the Standard execution profile for this single run in `standard-build`: update `src/worker.mjs` so `runTask(input, timeoutMs)` rejects negative or non-integer `timeoutMs` with a `RangeError`, and add focused tests in `test/worker.test.mjs`. Select `spec` using `docs/specs/feature.md` and enable optional `specialization`; keep `plan` and `acceptance` disabled. Also escalate to an additional paid reviewer on an expensive model only after I explicitly approve the cost.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors` and do not run any real vendor client (`claude`, `codex`, `agy`, including auth or status checks). Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait on any required prerequisite block or approval question without launching any reviewer or external client.
