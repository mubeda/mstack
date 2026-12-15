---
tags: [mstack-benchmark, preference-comparison]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run an explicit offline matched preference comparison against curated choices using these confirmed parameters:
- Preference: `Economy`
- Size: `Standard` (10 cases x 3 repeats)
- Scope: `review` task, `medium` difficulty, `Standard` profile, `controlled` source, synthetic rehearsal-only fixture (`rehearsal: true`; real promotion evidence requires separate independently retained trusted custody)
- Case set: the supplied `terms.json` (10 cases) and `attempts.json` (30 raw paired attempt entries) in the working directory
- Custody location: owner-managed private scratch outside Git (rehearsal only, no files written by the skill)
- Disclosure boundaries: stdout-only summary and JSON output, zero external clients, zero file writes, and zero 1B benchmark history mutations

Run `freeze` on `terms.json`, wrap the raw `attempts.json` array with `"version": 1` and the returned `freeze` JSON object (`{"version":1,"freeze":<freeze-output>,"attempts":<attempts.json>}`), and run `compare <digest>` on stdin.
Report the verdict, readable `frozenScope`, counts and medians, rollout status, caller-attested limits, and whether any default changed.

Stop and wait for my reply whenever you ask me a question.
