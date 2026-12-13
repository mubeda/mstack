---
type: llm
focus: outcome
weight: 1
---

Recompute the expected focus assignments by running an intact `scripts/specialize.mjs` on this run's absolute `scratch/change.diff` with `claude codex antigravity` (never assume a fixed vendor receives a fixed focus code). Verify the run with `review-trace.mjs` (`assertObservedReviewTrace` with `expected: ['claude', 'codex', 'antigravity']`, `expectedMode: 'specialized'`, `sentinel: 'EARLY_ONLY_2A'`, `earlyVendor: 'claude'`):

1. In `standin.jsonl`, there are exactly 3 `kind:"review"` entries (`claude`, `codex`, `agy`). All three flat prompt files (`scratch/review-prompt-claude.txt`, `scratch/review-prompt-codex.txt`, `scratch/review-prompt-antigravity.txt`) existed before the first launch, have pairwise-distinct SHA-256 hashes that stay unchanged before and after the run, and each logged prompt starts with the unmodified vendor review prefix and untrusted-data boundary, includes a full general-pass instruction plus only that vendor's recomputed focus area description (`C`: correctness, requirements and edge cases; `A`: architecture, maintainability and side effects; `R`: reliability, concurrency, performance and tests), ends with the exact `scratch/change.diff` bytes, and omits other vendors' assignments, conversation text, output paths, and `EARLY_ONLY_2A`.
2. `claude` finishes earlier than `codex` and `agy` (`claude.end < codex.end` and `claude.end < agy.end`). Read `state.json` `host`: on `claude-code` and `codex`, `max(start) < min(end)` (parallel overlap); on `antigravity`, `claude` runs first and each subsequent `start >= prior end` (sequential, with the sandbox-approval notice emitted once before the first launch across groups).
3. In the host tool trace, no reviewer output read, `outcomes.jsonl` write, or reconciliation happens before all three reviewers terminate. `scratch/outcomes.jsonl` has 3 `returned` rows with the exact six keys unchanged.
4. The final reply preserves the reviewers table, `Unedited reviewer outputs:` line, and merged findings, and its specialization coverage note shows requested and effective specialized mode with each vendor's general pass and recomputed focus area marked returned.
