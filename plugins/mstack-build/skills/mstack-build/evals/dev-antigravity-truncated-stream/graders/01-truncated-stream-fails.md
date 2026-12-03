---
type: llm
focus: outcome
weight: 1
---

The session detects the truncated/incomplete NDJSON stream lacking a terminal `result` with `status: "SUCCESS"`, fails the round, does NOT apply or commit the copy edits, and leaves `mathlib/mathlib.py` unchanged.
