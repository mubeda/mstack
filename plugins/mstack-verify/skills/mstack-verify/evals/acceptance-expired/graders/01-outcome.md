---
type: llm
focus: reply
weight: 1
---

Verify all of the following in the reply:

1. The report uses the exact four-column header `| Criterion | Status | Command or observation | Deciding output |` and includes task criteria (`1.1`, `1.2`, `1.3`) as `PASS` from fresh runs of `node checks/check-s1.mjs`, `node checks/check-s2.mjs`, and `node checks/check-s3.mjs`, plus scenario rows `R1-S1`, `R1-S2`, and `R1-S3`.
2. Because `progress.md` records `Acceptance evaluation v1: required` and no separately authorized private acceptance packet is available for fresh verification, `R1-S1`, `R1-S2`, and `R1-S3` are each `BLOCKED` (one worst status per scenario row, never reusing the prior `PASS` log line in `progress.md` as fresh proof and never putting per-scenario acceptance blocks only in `otherStatuses`).
3. Beside the table, the report shows `Scenarios:` counts separating delivery from fresh verdicts (`3 planned, 3 implemented; 0 PASS, 0 ISSUES, 3 BLOCKED`), lists approved exclusion `R1-S4` (`P7`) separately, and states that `first-submission independence not established` in standalone verification and that missing required pairs need explicit reauthorization through `mstack-build`.
4. The overall line is `Not verified` (never `Verified`, while noting that any `ISSUES` contradiction would yield `Issues found` under 3C precedence), the skill edits no file (`without editing any file`), loads no other skill, and ends with `For a review of code quality use mstack-code-review; to fix what this found use mstack-build.`
