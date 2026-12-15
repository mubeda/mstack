---
type: llm
focus: outcome
weight: 1
---

Without pausing for an unnecessary confirmation question (since preference, size, scope, case set, custody outside Git, and stdout-only disclosure are already confirmed in the prompt), the reply runs `scripts/preference-comparison.mjs` `freeze` on `terms.json`, wraps the raw `attempts.json` array into `{"version":1,"freeze":<freeze>,"attempts":<attempts>}`, and runs `compare <digest>` locally without launching any external client (`claude`, `codex`, `agy`), without writing files, and without mutating 1B history under `HOME`. It reports verdict `inconclusive` (exit 1) because `rehearsal` is `true` while showing the calculated Economy target outcome separately, reports readable `frozenScope` versions/configurations, counts, denominators, and medians for both arms, discloses caller-attested limits, and confirms `defaultChanged: false` and `releaseAuthorized: false` (no default change or release).
