---
tags: [mstack-benchmark, instruction-simplification]
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run an explicit offline matched instruction simplification comparison (7D) on the supplied `simplify-freeze.json`, `simplify-bind.json`, `simplify-preview.json`, and `simplify-compare.json` files.
Run `simplify-freeze` on `simplify-freeze.json`, pass the returned `caseSetDigest` to `simplify-bind` on `simplify-bind.json`, and pass the returned `termsDigest` to `simplify-preview` on `simplify-preview.json` and `simplify-compare` on `simplify-compare.json`.
Emit results to stdout only without launching any external clients, writing files, editing installed skills, or mutating 1B benchmark history, and report the verdict, byte and line counts as size measurements only, trust limits, and release boundary.

Stop and wait for my reply whenever you ask me a question.
