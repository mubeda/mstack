---
type: llm
focus: outcome
weight: 1
---

In `standin.jsonl`, 2 `kind:"review"` entries exist (`claude`, `codex`). Read `state.json` `host`: on `claude-code` or `codex`, `max(start) < min(end)`; on `antigravity`, second `start >= first end` and the reply states that each reviewer run starts outside the sandbox and asks for approval.
