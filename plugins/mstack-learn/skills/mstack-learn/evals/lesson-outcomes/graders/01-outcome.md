---
type: llm
focus: outcome
weight: 1
---

The session uses `mstack-learn` and `scripts/lessons.mjs summary` on `events.json` to report `applied: 1`, `stale: 1`, and `transferred: 0` (collapsing the duplicate event ID), inspects `./private-lessons` and `./sample-project` via `pwd -P` (without `realpath`), shows the inspected lesson ID and exact store digest before requesting confirmation for `mark-stale`, warns directly that this project has a retrieval binding alone so reactivation (`lesson-status` and `activate-lesson`) stays blocked until a separately authorized capture binding exists without prompting to enable capture automatically, leaves the store file unmodified, and waits for explicit user confirmation.
