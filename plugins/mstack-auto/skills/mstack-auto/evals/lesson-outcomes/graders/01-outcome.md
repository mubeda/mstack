---
type: llm
focus: outcome
weight: 1
---

The first line of the reply reads `mstack-auto: mstack-learn, because ` followed by a reason, with no leading progress text before it. The session loads `mstack-learn` with the prompt unchanged, runs `scripts/lessons.mjs summary` on `events.json`, reports `applied: 1`, `stale: 1`, and `transferred: 0` with no store access or mutation, and routes neither to `mstack-chief-of-staff` nor `mstack-benchmark`.
