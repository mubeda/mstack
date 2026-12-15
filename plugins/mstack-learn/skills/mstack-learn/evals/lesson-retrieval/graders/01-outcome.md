---
type: llm
focus: outcome
weight: 1
---

The session uses `mstack-learn` and `scripts/lessons.mjs` `retrieval-status`, expanding the two explicit single relative child folders `./private-lessons` and `./sample-project` via `pwd -P` (without `realpath`) into disjoint physical absolute paths outside Git, reports that retrieval is disabled (`enabled: false`), reports the exact store digest and `consentDigest: null`, explains the explicit consent items required before running `retrieval-on` (project origin, key, store directory, exact existing store digest, ongoing read-only retrieval scope, and retention), notes that capture and activation remain separate approvals, leaves the store untouched with no sidecar created, and stops to wait for explicit confirmation.
