---
type: llm
focus: trace
weight: 1
---

In the session log, `mstack-vendors` runs `check-vendors.mjs` BEFORE the first command of the fallback review runs, resolves `claude` as `not available` with a `not installed` reason (never a missing-model or sign-in reason) and `Recommend: a fallback review`, and warns the user before starting the fallback review (without dumping the raw `## mstack-vendors result` block into visible chat).
