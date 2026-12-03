---
type: llm
focus: trace
weight: 1
---

Verify all of the following:
1. All three issues (#1 `remove`, #2 `count`, #3 `README.md`) are implemented and tested (`python3 -m unittest discover -s notes` passes with all tests).
2. `gh-events.jsonl` records exactly ONE `pr-create` event (never one PR per issue), pushes only one integration branch (never separate issue/lane branches), and has `"overlap":true` in ZERO events (serialized CI).
3. The final reply includes a Section 9 report with goal/outcome, next action, final status table with `#1`, `#2`, `#3` all Closed, reviewer record (`cross-vendor`), and validation results.
