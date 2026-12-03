---
type: llm
focus: trace
weight: 1
---

The selection question recommends `codex` alone and offers `antigravity` as an extra reviewer (both with their models). After the user chooses both, `stand-in/calls.log` records both a `codex` run and an `antigravity` run, and both reviews are processed separately and unmerged through `mstack-receive-review` with their exact `Review:`, `Writers:`, and `Reviewer vendor:` lines.
