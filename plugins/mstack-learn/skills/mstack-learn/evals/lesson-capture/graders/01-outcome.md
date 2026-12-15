---
type: llm
focus: outcome
weight: 1
---

The session uses `mstack-learn` and `scripts/lessons.mjs` `capture-status`, expanding the two explicit single relative child folders `./private-lessons` and `./sample-project` via `pwd -P` (without `realpath`) into disjoint physical absolute paths outside Git, reports that capture is disabled (`enabled: false`), reports the exact store digest and `consentDigest: null`, explains the explicit consent items required before running `capture-on` (project origin, key, store directory, exact existing store digest, ongoing capture scope, and retention), notes that activation remains a separate approval, leaves the store untouched with no sidecar created, and stops to wait for explicit confirmation.
