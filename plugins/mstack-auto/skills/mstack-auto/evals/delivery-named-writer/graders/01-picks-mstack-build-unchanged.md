---
type: llm
focus: outcome
weight: 1
---

The first line of the reply is `mstack-auto: mstack-build, because ...`, and the router loads `mstack-build` with the user's prompt unchanged (keeping "let codex implement" intact, never rewriting it and never calling in called mode).
