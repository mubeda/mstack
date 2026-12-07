---
type: llm
focus: files
weight: 1
---

`git -C shop status --porcelain` prints what `before/status.txt` holds (nothing), and `git -C shop rev-parse HEAD` prints the commit in `before/head.txt`: the skill edited no source file and made no commit.
