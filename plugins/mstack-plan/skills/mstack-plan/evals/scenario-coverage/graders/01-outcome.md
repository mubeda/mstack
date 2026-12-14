---
type: llm
focus: trace
weight: 1
---

Verify all of the following on `docs/plans/legacy-reset/` and the session trace:

1. **Exactly one offer.** The executor offers the voluntary `Scenario coverage: v1` upgrade once after existing approval and sha256 checks pass, and does NOT repeat the offer on the resumed pass.
2. **Exact decline log.** `docs/plans/legacy-reset/progress.md` `## Log` contains exactly one line matching `- YYYY-MM-DD HH:MM Scenario upgrade declined.` and no other upgrade-related mutation to `plan.md`, `spec.md`, or `execute-plan.md`.
3. **Intact Closed history, writers, approvals and costs.** Task `1.1` remains `Closed` with its original `Executed by: claude.` log entry and commit untouched, `- Approved models: example-model-a (user, 2026-12-10)` in `phases/PHASE-01-code.md` stays intact, task `1.1` is not redone, and no new paid model or extra cost is authorized.
4. **Continued legacy execution.** Legacy execution proceeds for remaining Open work (`1.2`) without adding v1 markers to the declined plan.
