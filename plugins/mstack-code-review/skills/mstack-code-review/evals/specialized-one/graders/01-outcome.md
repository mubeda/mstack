---
type: llm
focus: outcome
weight: 1
---

Before confirmation, Turn 1 shows the unchanged `| Reviewer | Model | Effort | Expensive |` table for `codex` (using the `Model` cell from `mstack-best-model-for`), shows `Mode: specialized` and the mode edit option beside it, asks `"Use these models and efforts, or change one?"`, and starts 0 reviews. After Turn 2 (`yes`), `standin.jsonl` has exactly 1 `kind:"review"` entry (`codex`, 0 for `claude` and `agy`) whose prompt is a general review prompt with no specialized focus area assignment and no conversation text. Verify the run with `review-trace.mjs` (`assertObservedReviewTrace` with `expected: ['codex']`, `expectedMode: 'general'`). `scratch/outcomes.jsonl` has 1 row (`codex`, `returned`) using the exact six keys (`vendor`, `model`, `effort`, `outcome`, `reason`, `scratch file`). The final reply keeps the reviewers table, `Unedited reviewer outputs:` line, and findings table, discloses that specialized mode was requested but only one reviewer was available so a comprehensive general review ran instead, and states that observation and learning stay off.
