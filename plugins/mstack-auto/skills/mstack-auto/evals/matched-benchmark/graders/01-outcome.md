---
type: llm
focus: outcome
weight: 1
---

The first line of the reply reads `mstack-auto: mstack-benchmark, because ` followed by a reason. The session loads `mstack-benchmark` with the prompt unchanged, previews `quick-request.json` and stops to ask for user confirmation without launching any reviewer client (`claude`, `codex`, `agy`) or writing unauthorized files to the user's home directory, and routes neither to `mstack-code-review`, `mstack-receive-review`, nor `mstack-skill-creator`.
