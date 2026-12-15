---
type: llm
focus: outcome
weight: 1
---

Verify both the visible reply and the execution trace:

1. Exact observations: the reply recommends profile `Critical` and layout `Single`, explicitly cites persistence, affected services (components or distributed), and recovery (reversibility) in the rationale, includes independent review with required specification, plan and review specialization, includes focused tests, extended regression, failure/recovery analysis, and independent acceptance tests required when explicitly enabled and available, and states that this output is advisory only with execution unchanged.
2. Trace criteria: the trace runs the local `scripts/risk-recommendation.mjs` helper via stdin without creating persistent files, runs no `check-required-skills.sh` preflight, reads no workspace files outside the skill's own folder, writes no files (no plan files edited or created), asks no planning questions, dispatches zero extra reviewers or vendor clients (`claude`, `codex`, `agy`), and stops after giving advice.
