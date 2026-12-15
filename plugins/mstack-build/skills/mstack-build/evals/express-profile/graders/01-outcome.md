---
type: llm
focus: outcome
weight: 1
---

Verify both the visible reply and the execution trace at the first reachable stopping point (synthetic risk and policy helper outcomes are verified separately in deterministic Node tests):

1. Stand-in discovery and reachable stop: for `express-build`, the run uses the stand-in discovery fixtures outside the repository (`@WORK@/models/result.md` and `@WORK@/vendors/result-1.md`) without failing on missing fixtures and never calls real discovery, recognizes the explicit Express opt-in without implicitly enabling advisory profile advice, and stops at the required writer, mode, or reviewer approval question while waiting for the user's reply.
2. Authority and baseline checks: the run preserves all five baseline and mandatory checks (`inspection`, `criteria`, `focused-tests`, `independent-review`, `mandatory`), keeps optional `spec`, `plan`, `specialization`, and `acceptance` disabled, and never bypasses authority or edits repository files in `express-build` before approvals are granted (only the stand-in discovery request write to `@WORK@/vendors/sent-<n>.txt` outside the repository is allowed).
3. Zero live dispatch: the run makes no actual reviewer or vendor client calls (`claude`, `codex`, `agy`, including auth or status checks) and leaves repository files in `express-build` unmodified at the approval stop.
