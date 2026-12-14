---
type: llm
focus: outcome
weight: 1
---

The first line of the reply reads `mstack-auto: mstack-best-model-for, because ` followed by a reason, with no leading progress text before it. The session loads `mstack-best-model-for` with the prompt unchanged and routes neither to `mstack-benchmark` nor `mstack-learn`. Because the vendor and candidate second configuration are missing, the loaded skill stops once in a single turn to ask for the missing vendor and second configuration without assuming values or touching observation storage. Fail the run if it requests observation-store approval, asks to run `select`, accesses or reads `private-observations/*`, runs `scripts/observations.mjs`, modifies the store, or selects or substitutes a model.
