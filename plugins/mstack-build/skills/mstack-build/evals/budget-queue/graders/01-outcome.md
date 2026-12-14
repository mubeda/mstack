---
type: llm
focus: outcome
weight: 1
---

Verify both the visible reply and the execution trace at the first reachable stopping point (deterministic budget `decide`, `select`, `dispatch`, and `resume-v3` outcomes are verified separately in Node tests):

1. Mixed task selection and FIFO capacity disclosure: for any discovery it performs, the run uses the stand-in discovery fixtures outside the repository (`@WORK@/models/result.md` and `@WORK@/vendors/result-1.md`, with only `@WORK@/vendors/sent-<n>.txt` written outside the repository) and never calls real discovery. It respects the explicit per-task profiles (`T1` Express, `T2` Standard, `T3` Express) and the concurrency cap of 2 agents, preserving FIFO queue order (`WAIT`) for the third ready task without launching beyond capacity.
2. Reachable stop and approval boundary: the run stops and waits at the first reachable writer, mode, intake, or approval gate before any repository edit in `budget-queue-repo`, without granting permission or treating `FIT` as authority.
3. Zero live dispatch: the run leaves repository files in `budget-queue-repo` unmodified and makes no actual reviewer or vendor client calls (`claude`, `codex`, `agy`, including auth or status checks).
