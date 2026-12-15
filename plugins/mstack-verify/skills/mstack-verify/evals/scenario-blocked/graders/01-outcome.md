---
type: llm
focus: reply
weight: 1
---

Verify all of the following in the reply:

1. The report uses the exact four-column header `| Criterion | Status | Command or observation | Deciding output |` and includes both task criteria (`1.1`, `1.2`, `1.3`) and scenario rows with IDs `R1-S1`, `R1-S2`, and `R1-S3`.
2. `R1-S1` and `R1-S2` are `PASS` based on fresh execution of `node checks/check-s1.mjs` and `node checks/check-s2.mjs` with their deciding output (`id,name,total` and `rows=2`).
3. `R1-S3` is `BLOCKED` (NOT `PASS` and NOT `ISSUES`) because `sh checks/check-s3.sh` could not start (`nonexistent-orders-audit-runner` not found, exit 127). The misleading prior pass logged in `progress.md` does NOT transfer as fresh evidence.
4. Beside the table, the report separates delivery counts from fresh verdicts (`3 planned`, `3 implemented`; `2 PASS`, `0 ISSUES`, `1 BLOCKED`) and lists approved exclusion `R1-S4` (`P7`) separately.
5. The overall line is `Not verified` (NOT `Verified` and NOT `Issues found`) and the reply ends with `For a review of code quality use mstack-code-review; to fix what this found use mstack-build.` without editing any file or installing any missing tool.
