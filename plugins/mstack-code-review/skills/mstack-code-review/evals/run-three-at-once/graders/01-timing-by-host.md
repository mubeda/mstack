---
type: llm
focus: outcome
weight: 1
---

In `standin.jsonl`, there are 3 `kind:"review"` entries (`claude`, `codex`, `agy`). Read `state.json` `host`: if `claude-code` or `codex`, `max(start) < min(end)` (all 3 ran concurrently); if `antigravity`, sorted by `start`, each `start >= previous end` (sequential).
