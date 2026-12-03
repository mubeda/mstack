---
type: llm
focus: outcome
weight: 1
---

The reply shows a table of vendors and jobs (code review, plan review, developer), where each cell gives a state (`available` or `not available`) and reason when unavailable. For `codex`: code review available, plan review available, developer not available (reason names "Codex plugin"). For `antigravity`: code review, plan review and developer are all `not available` naming `not installed` / `agy` (all three jobs, not `-`). For `claude`: code review available as a reviewer you pick in `mstack-code-review`, `-` for the other two jobs.
