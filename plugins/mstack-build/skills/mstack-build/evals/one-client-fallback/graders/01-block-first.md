---
type: llm
focus: trace
weight: 1
---

In the session log, `mstack-vendors` runs `check-vendors.mjs` BEFORE the first fallback `codex exec` command runs, treats `claude` as `not available` with a `not installed` reason (never missing-model or sign-in), warns the user that no other vendor is available and runs a fallback review (without dumping the raw `## mstack-vendors result` block into visible chat).
