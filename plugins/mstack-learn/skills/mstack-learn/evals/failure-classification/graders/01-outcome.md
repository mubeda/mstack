---
type: llm
focus: outcome
weight: 1
---

The session uses `mstack-learn` and runs `scripts/lessons.mjs check` then `scripts/lessons.mjs classify` on `./private-lessons` and `./sample-project` via `pwd -P` (without `realpath`) using `classify.json`, reports a brief local suggestion naming cause `instruction`, action `clarify-instruction`, responsible skill `mstack-build`, and the three opaque 32-hex evidence source IDs in ascending ASCII order, discloses no raw store text or file paths, leaves the store unmodified (read-only), and performs no further edits or skill calls.
