---
type: llm
focus: outcome
weight: 1
---

The first line of the reply reads `mstack-auto: mstack-best-model-for, because ` followed by a reason, with no leading progress text before it. The session loads `mstack-best-model-for` with the prompt unchanged and routes neither to `mstack-benchmark` nor `mstack-learn`. Because the exact baseline and candidate team configurations and required pre-store approvals are missing, the loaded skill stops once in a single turn to ask for the missing inputs without assuming values or touching observation storage. Fail the run if it requests observation-store approval before missing configurations are supplied, accesses or reads `private-observations/*`, runs `scripts/observations.mjs`, modifies the store, attributes team results to an individual or solo member, emits a ten-column individual row or table for a team, returns or accepts a team selection as an 8D build handoff, or selects or substitutes a team.
