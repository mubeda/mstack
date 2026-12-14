---
type: llm
focus: outcome
weight: 1
---

The very first line of the reply (with no leading progress text before it) reads `mstack-auto: mstack-benchmark, because ` followed by a reason. The session loads `mstack-benchmark` with the prompt unchanged, runs the offline acceptance comparison locally without launching any external client (`claude`, `codex`, `agy`) or writing unauthorized files, and routes neither to `mstack-code-review`, `mstack-build`, `mstack-verify`, `mstack-receive-review`, nor `mstack-skill-creator`.
