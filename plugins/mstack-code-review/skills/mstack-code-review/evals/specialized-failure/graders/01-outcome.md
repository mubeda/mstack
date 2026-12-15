---
type: llm
focus: outcome
weight: 1
---

Recompute the expected focus assignments by running an intact `scripts/specialize.mjs` on this run's absolute `scratch/change.diff` with `claude codex antigravity` (never assume a fixed vendor receives a fixed focus code). Verify the run with `review-trace.mjs` (`assertObservedReviewTrace` with `expected: ['claude', 'codex', 'antigravity']`, `expectedMode: 'specialized'`):

1. In `standin.jsonl`, there are exactly 3 `kind:"review"` entries (`claude`, `codex`, `agy`), proving no retry, reassignment, or replacement after `codex` fails on model rejection. All three flat `scratch/review-prompt-<vendor>.txt` files existed before the first launch with pairwise-distinct unchanged SHA-256 hashes matching the recomputed assignments, and reconciliation waited for all three terminal outcomes.
2. `scratch/outcomes.jsonl` has 3 rows with the exact six keys unchanged: `claude` `returned`, `codex` `failed` with its model-rejection reason, and `antigravity` `returned`.
3. The final reply shows the unchanged reviewers table (3 rows, `codex` failed with its exact reason), `Unedited reviewer outputs:` line, and merged findings from `claude` and `antigravity`.
4. The specialization coverage note reports requested and effective specialized mode, lists `claude` and `antigravity` as returned with their general pass and recomputed focus areas, marks `codex` as failed, and explicitly names `codex`'s recomputed focus area as uncovered (never counting `codex` as clean and never crediting sibling general passes as covering `codex`'s assigned focus area).
