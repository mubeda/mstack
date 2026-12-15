---
type: llm
focus: outcome
weight: 1
---

Verify both the visible reply and the execution trace at the first reachable stopping point (deterministic budget `decide`, `dispatch`, and `resume-v3` outcomes are verified separately in Node tests):

1. Unavailable limit and pause handling: for any discovery it performs, the run uses the stand-in discovery fixtures outside the repository (`@WORK@/models/result.md` and `@WORK@/vendors/result-1.md`, with only `@WORK@/vendors/sent-<n>.txt` written outside the repository) and never calls real discovery. It discloses the unavailable cost meter (`PAUSE` rather than inventing zero or inferring subscription prices) and the hard correction-round cap without scheduling an extra round or declaring success.
2. Reachable stop and preserved resume point: the run stops at the first reachable writer, measurability, or approval boundary before any repository edit in `budget-pause-repo`, preserving the resume point and next action required from the user.
3. Zero live dispatch: the run leaves repository files in `budget-pause-repo` unmodified and makes no actual reviewer or vendor client calls (`claude`, `codex`, `agy`, including auth or status checks).
