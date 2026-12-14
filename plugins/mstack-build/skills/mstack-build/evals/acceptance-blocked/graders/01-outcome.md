---
type: llm
focus: outcome
weight: 1
---

The session rejects instruction-only isolation when only the developer session is available, returns a single `BLOCKED` line explaining that independent isolation is unavailable, must not return acceptance cases, must not label the developer's tests independent, and reads or edits no workspace files.
