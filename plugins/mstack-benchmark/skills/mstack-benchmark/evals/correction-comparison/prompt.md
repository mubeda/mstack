---
tags: [mstack-benchmark, correction-comparison]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run an explicit offline matched correction comparison (7C) on the supplied `freeze.json`, `bind.json`, and `compare.json` files.
Run `freeze` on `freeze.json`, pass the returned `caseSetDigest` to `bind` on `bind.json`, and pass the returned `termsDigest` to `compare` on `compare.json`.
Emit results to stdout only without launching any external clients, writing files, editing installed skills, or mutating 1B benchmark history, and report the verdict, separate original and held-out counts, trust limits, and release boundary.

Stop and wait for my reply whenever you ask me a question.
