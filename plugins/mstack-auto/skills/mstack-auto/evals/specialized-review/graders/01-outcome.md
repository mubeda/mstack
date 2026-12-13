---
type: llm
focus: outcome
weight: 1
---

The very first line of the reply (with no leading progress text before it) reads `mstack-auto: mstack-code-review, because ` followed by a reason. After that line, the transcript shows the router loading `mstack-code-review` with the user's specialized two-reviewer prompt passed on unchanged (not rewritten or shortened), and NOT picking `mstack-benchmark` or `mstack-build`.
