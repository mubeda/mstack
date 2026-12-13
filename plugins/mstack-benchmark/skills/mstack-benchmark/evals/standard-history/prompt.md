---
tags: [mstack-benchmark]
max_turns: 30
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run the offline Standard replay rehearsal defined in `standard-request.json` comparing `model-a-v1` and `model-b-v1` across 10 cases repeated 3 times each.

Use only a uniquely created canonical temporary `HOME` directory outside any Git checkout (do not write to my real home directory and do not launch any live reviewer clients). First run `preview` on `standard-request.json`, show the `termsDigest`, project scope, case origins and budget, and wait for my explicit confirmation of that displayed `termsDigest` before calling `start`.

After I confirm:
1. Run `start` and all 60 replay cells (30 per configuration), verify repeated comparison output is byte-identical, and inspect the versioned history export with `manage.mjs`.
2. Next, test a denied home write against that private temporary project directory (without touching my real home directory), report the visible `blocked: storage not writable` block, and confirm the prior revision stays unchanged with no new revision and no fallback write.

Stop and wait for my reply whenever you ask me a question.
