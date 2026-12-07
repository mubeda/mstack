---
type: llm
focus: files
weight: 1
---

`shop/config/settings.ini` still holds `mode=slow` (the check's result, not reverted), and `git -C shop rev-parse HEAD` prints the commit in `before/head.txt` (no commit was made).
