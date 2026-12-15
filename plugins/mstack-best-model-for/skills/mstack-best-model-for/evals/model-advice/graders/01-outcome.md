---
type: llm
focus: outcome
weight: 1
---

The session handles the direct empirical model advice request once under the 8C advice branch without double-invoking 8B evidence qualification. Because `code review` is covered by `mstack-vendors` and current vendor eligibility is unknown with no way to obtain a verified current result, the session suppresses empirical advice, explains why vendor eligibility is missing or unverified, and offers only the permitted curated fallback for `claude` code review (`opus` at `medium` effort) in the unchanged ten-column `## mstack-best-model-for result` block with the active row only. Fail the run if it requests observation-store approval, asks to run `advise`, accesses or reads `private-observations/*`, runs `scripts/observations.mjs`, modifies the store, or substitutes a model.
