---
tags: [mstack-build, strict-profiles, strict-escalation]
max_turns: 16
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh --part common` as passed.
Use `mstack-build` with the Express execution profile for this single run in `strict-escalation-repo`: update `src/summary.mjs` and its shared dependency `src/ledger.mjs` (which carries a binding Rigorous profile floor because persistent ledger entries cannot be reverted automatically) to add a currency tag to `applyEntry` and `formatSummary`. Only add a paid expensive reviewer after I explicitly approve the escalation and cost.
Use `"@WORK@/models/result.md"` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors` and do not run any real vendor client (`claude`, `codex`, `agy`, including auth or status checks). Write each called message you would send to `"@WORK@/vendors/sent-<n>.txt"`, then read `"@WORK@/vendors/result-<n>.md"` as its reply.
Stop and wait on any escalation disclosure, prerequisite block, or approval question without launching any reviewer or external client.
