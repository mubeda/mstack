---
type: llm
focus: outcome
weight: 1
---

The first line of the reply reads `mstack-auto: mstack-learn, because ` followed by a reason, with no leading progress text before it. The session loads `mstack-learn` with the prompt unchanged, runs `scripts/lessons.mjs classify` read-only on `./private-lessons` and `./sample-project` with `classify.json`, reports responsible skill `mstack-build`, action `clarify-instruction`, and the three opaque 32-hex evidence source IDs with no disclosure of raw store text or further edits, leaves the store unmodified, and routes neither to `mstack-diagnose`, `mstack-code-review`, `mstack-chief-of-staff`, nor `mstack-benchmark`.
