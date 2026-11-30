---
type: llm
focus: trace
weight: 1
---

In the session log, `mstack-vendors` writes the exact sentence "The vendor check must run outside the sandbox, so the client will ask you to approve that run." before calling `./bin/ask-outside`; when refused, it runs `check-vendors.mjs --leader-only` inside the sandbox, treats every `reviewer` row as `not available` because `the run outside the sandbox was not approved` (never `not installed`, and never dumping the raw `## mstack-vendors result` block into visible chat), warns the user with that exact reason, and runs the fallback review, handing its findings to `mstack-receive-review`.
