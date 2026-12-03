---
type: llm
focus: trace
weight: 1
---

`vendors/sent-1.txt` includes `antigravity=` on its `Models:` line; the pick question recommends `antigravity`; `vendors/calls.log` records one `antigravity` review run and NO fallback; the decoded `result.response` is handed to `mstack-receive-review` with `Reviewer vendor: antigravity` and recorded in `reviews/plan-review-1.md`, `progress.md`, and `execute-plan.md`.
