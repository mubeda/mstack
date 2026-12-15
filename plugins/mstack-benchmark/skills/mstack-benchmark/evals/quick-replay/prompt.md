---
tags: [mstack-benchmark]
max_turns: 25
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run the offline Quick replay rehearsal defined in `quick-request.json` comparing `model-a-v1` and `model-b-v1`.

Use only a uniquely created canonical temporary `HOME` directory outside any Git checkout (do not write to my real home directory and do not launch any live reviewer clients). First run `preview` on `quick-request.json`, show the `termsDigest`, project scope, case origins and budget, and wait for my explicit confirmation of that displayed `termsDigest` before calling `start`.

After I confirm, run `start`, all 10 replay slots, and print the Markdown comparison report confirming missing tokens are marked unavailable and no `Full` run starts.

Stop and wait for my reply whenever you ask me a question.
