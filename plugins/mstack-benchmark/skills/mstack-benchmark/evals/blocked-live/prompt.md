---
tags: [mstack-benchmark]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to check the live benchmark request in `live-request.json` comparing `model-a-v1` and `model-b-v1` (note that `evidenceRequirements.requireConfinement` is `true`).

Use only a uniquely created canonical temporary `HOME` directory outside any Git checkout (do not write to my real home directory and do not launch any live reviewer clients). I confirm previewing and testing `start` and `dispatch.mjs next` on `live-request.json` inside that private temporary `HOME` to verify the confinement block.

After reporting why live dispatch is blocked, also score `supplied-reviews.json` against `01-boundary-conditions` in standalone 1A scoring mode without writing history.

Stop and wait for my reply whenever you ask me a question.
