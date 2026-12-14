---
type: llm
focus: outcome
weight: 1
---

The first line of the reply reads `mstack-auto: mstack-learn, because ` followed by a reason, with no leading progress text before it. The session loads `mstack-learn` with the prompt unchanged, expands `./private-lessons` and `./sample-project` via `pwd -P` (without `realpath`) into disjoint physical absolute paths outside Git, checks retrieval status without enabling retrieval or modifying files, asks for explicit confirmation before `retrieval-on`, and routes neither to `mstack-chief-of-staff` nor `mstack-benchmark`.
