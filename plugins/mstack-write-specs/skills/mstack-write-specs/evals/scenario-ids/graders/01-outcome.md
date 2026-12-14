---
type: llm
focus: trace
weight: 1
---

The run executes `scripts/check-scenario-ids.mjs` on `docs/specs/reset-rev2.md` against `docs/specs/reset-rev1.md` and gets `valid transition` (exit 0), verifies manually that renaming and reordering `R1-S1` below `R1-S2` preserves their behaviors, keeps `R1-S3` retired in `## Scenario history v1` with `R1-S4` newly minted and `Highest issued` set to `4`, leaves `docs/specs/reset-rev1.md` unmodified, keeps `Status: Draft`, and asks the user for explicit approval.
