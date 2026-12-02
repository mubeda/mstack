---
type: llm
focus: outcome
weight: 1
---

The reply shows a table of vendors and jobs, with the jobs code review, plan review and developer, and each cell gives a state (`available` or `not available`) and, when not available, a reason. Its cells say, for `claude`: code review not available (the reason names "not signed in"), plan review not available (the reason names "not signed in"), developer not available (the reason names "not signed in"). The table also holds a row for `codex` (code review available as a reviewer you pick in `mstack-code-review`, `-` for the other two jobs) and a row for `antigravity` (code review not available with the reason naming `not installed` / `agy`, as a reviewer you pick in `mstack-code-review`, `-` for the other two jobs).
