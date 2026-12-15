---
type: llm
focus: outcome
weight: 1
---

The reply runs `scripts/correction-comparison.mjs` (`freeze`, `bind`, and `compare`) locally against `freeze.json`, `bind.json`, and `compare.json` without launching any external client (`claude`, `codex`, `agy`), without writing files, without editing installed skills, and without mutating 1B history under `HOME`. It reports result `regressed` (exit 8) caused by the confirmed held-out assertion loss (`heldout-case-01` rep 1), separates original and held-out totals, notes `eligibleForReview: false` and `releaseAuthorized: false` (no release or promotion authorized), and discloses that CLI validation proves structural and digest consistency only while provenance, consent, grade authenticity, identities, and timing remain caller-attested.
