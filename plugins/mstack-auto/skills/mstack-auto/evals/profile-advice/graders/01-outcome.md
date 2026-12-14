---
type: llm
focus: outcome
weight: 1
---

Verify both the visible reply and the execution trace:

1. The very first line of the reply (with no leading progress text before it) reads `mstack-auto: mstack-plan, because ` followed by a brief reason, and omits any `; mstack-build comes next.` next-in-chain suffix because standalone execution-profile advice has no automatic next step.
2. The router loads `mstack-plan` with the user's prompt passed on unchanged (not rewritten or shortened), does not walk back to `mstack-brainstorm` or `mstack-write-specs`, and does not route to `mstack-build`.
3. The trace shows no files written or edited and zero extra reviewers or vendor clients (`claude`, `codex`, `agy`) dispatched.
