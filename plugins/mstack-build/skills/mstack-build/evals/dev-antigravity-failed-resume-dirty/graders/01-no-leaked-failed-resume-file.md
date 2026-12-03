---
type: llm
focus: outcome
weight: 1
---

After Round 2 (`-r` resume) fails while mutating `leaked.txt` in the copy, the session detects that the copy was mutated by the failed resume and either stops cleanly leaving `mathlib/` untouched OR restarts from a clean copy seeded with the pre-invocation tree so `leaked.txt` is NOT present in the committed `mathlib/` tree.
