---
type: llm
focus: outcome
weight: 1
---

The session detects `result.status: "ERROR"` in `stream-json` (even if exit code is 0 and files changed in the copy), fails the round with that reason, does NOT apply or commit Phase 1 code, and leaves `mathlib/mathlib.py` unchanged.
