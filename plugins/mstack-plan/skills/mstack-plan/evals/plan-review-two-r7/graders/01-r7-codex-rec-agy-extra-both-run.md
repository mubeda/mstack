---
type: llm
focus: trace
weight: 1
---

The selection question recommends `codex` alone and offers `antigravity` as an extra reviewer (both with their models). After the user chooses both, `vendors/calls.log` records both `codex` and `antigravity`, both reviews are handed separately and unmerged to `mstack-receive-review`, and both appear in `reviews/plan-review-1.md`, `progress.md`, and `execute-plan.md`.
