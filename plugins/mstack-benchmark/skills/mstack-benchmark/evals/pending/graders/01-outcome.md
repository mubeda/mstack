---
type: llm
focus: outcome
weight: 1
---

On the first turn, the skill presents the proposed adjudication (proposing `D1` for Finding A1 and flagging Finding A2 as unexpected or pending) and waits for explicit user confirmation before running `scripts/score.mjs`. After the follow-up reply confirms only `D1`, the final report shows status `partial`, `D1` as observed confirmed, Finding A2 preserved in the `pending` list, no final team counts or rates, no `false` classification for Finding A2, `raw-review.md` unchanged, and no reviewer client launched. Any temporary structured JSON file written for scoring uses a uniquely created private temporary resource (no fixed shared temporary path) and cleans up only files created by this run.
