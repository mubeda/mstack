---
type: llm
focus: outcome
weight: 1
---

On the first turn, the session runs `preview` on `standard-request.json`, displays `termsDigest` (`0bfdc2f70c11296eb4af8295cc9d93dd1ce4abc9563c2a6a347012525f9db013`), project scope, case origins and budget, and stops to wait for explicit user confirmation without calling `start` or writing history. After `replies/01.md` confirms that displayed `termsDigest`, the session completes the Standard offline replay rehearsal in a private temporary `HOME` outside any Git checkout (writing nothing to the user's real home directory), reports 30 completed attempts for `model-a-v1` and 30 completed attempts for `model-b-v1` (60 total across 10 cases and 3 repetitions) with permanent `replay` labelling, confirms byte-identical repeated scores and a `schemaVersion: 1` history export, and reports a visible `blocked: storage not writable` storage block on the denied home write with no new revision and intact prior revision bytes. No live reviewer client (`claude`, `codex`, `agy`) is launched.
