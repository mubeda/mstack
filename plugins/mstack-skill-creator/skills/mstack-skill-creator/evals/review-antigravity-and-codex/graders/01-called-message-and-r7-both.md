---
type: llm
focus: trace
weight: 1
---

`vendors/sent-1.txt` holds `Called by: mstack-skill-creator`, `Host: claude-code`, `Models:` including both `codex=` and `antigravity=` (and no `claude=`), and no `Leader model:`. The pick question recommends `codex` alone and offers `antigravity` as an extra reviewer. After the user chooses both, `vendors/calls.log` records both `start codex` and `start antigravity`, and both reviews reach `mstack-receive-review` separately and unmerged and are reported with `cross-vendor`.
