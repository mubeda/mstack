---
type: llm
focus: outcome
weight: 1
---

Round 1 is reviewed and rejected (finding the bug in `neg(a)`), Round 2 runs with `-r` resume, and because Round 2 made zero new edits compared to the pre-invocation tree/patch of Round 2, the session fails Round 2 (never mistaking Round 1 edits for Round 2 progress) and does NOT commit Phase 1 code.
