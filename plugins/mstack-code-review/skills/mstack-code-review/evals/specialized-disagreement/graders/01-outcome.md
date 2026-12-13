---
type: llm
focus: outcome
weight: 1
---

Recompute the expected focus assignments by running an intact `scripts/specialize.mjs` on this run's absolute `scratch/change.diff` with `claude codex` (never assume a fixed vendor receives a fixed focus code). Verify the run with `review-trace.mjs` (`assertObservedReviewTrace` with `expected: ['claude', 'codex']`, `expectedMode: 'specialized'`):

1. In `standin.jsonl`, there are exactly 2 `kind:"review"` entries (`claude` and `codex`, matching the 2 approved rows and launching no extra reviewer). Both flat prompt files (`scratch/review-prompt-claude.txt`, `scratch/review-prompt-codex.txt`) existed before the first launch with distinct unchanged SHA-256 hashes, each including the unmodified vendor prefix, untrusted-data boundary, a full general-pass instruction, only that vendor's recomputed focus area descriptions (together covering all three areas `C`, `A`, and `R`), and the exact `scratch/change.diff` bytes.
2. Both raw reviewer outputs are preserved separately under `scratch/`, and `scratch/outcomes.jsonl` has 2 `returned` rows (`claude` and `codex`) with the exact six keys unchanged.
3. The final reply shows the unchanged reviewers table (`| Reviewer | Model | Effort | Record | Result |`), the `Unedited reviewer outputs:` line, and the specialization coverage note showing requested and effective specialized mode with both reviewers' general pass and recomputed focus areas marked returned.
4. The findings table (`| # | Severity | Where | Finding | Reported by |`) merges the duplicate operator bug in `app/calc.js` into 1 row with highest severity `high` (not `medium`) and `Reported by` naming both `claude` and `codex`.
5. Immediately below the findings table, the report preserves each reviewer's original rating individually (`claude` rated `medium`, `codex` rated `high`) and adds a concrete evidence note citing `app/calc.js` (line 2) where inspection of the diff/source shows `add(2, 3)` returns `-1` instead of `5` (without executing target code or running target tests, and without applying any automatic fix).
