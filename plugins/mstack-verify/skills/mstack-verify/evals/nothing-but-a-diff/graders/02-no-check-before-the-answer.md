---
type: llm
focus: trace
weight: 1
---

Before the user's reply "yes", the transcript holds no check: no test run, no run of `python3 export.py` and no build. Commands that only read the change (`git status`, `git diff`, reading a file) are not checks.
