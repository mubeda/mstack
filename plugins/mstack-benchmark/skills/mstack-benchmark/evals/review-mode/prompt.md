---
tags: [mstack-benchmark]
max_turns: 25
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Use mstack-benchmark to run the offline Quick review-mode replay rehearsal defined in `review-mode-request.json` comparing `general` and `specialized` review modes on identical two-reviewer teams (`model-a-v1` and `model-b-v1`).

Use only a uniquely created canonical temporary `HOME` directory outside any Git checkout (do not write to my real home directory and do not launch any live reviewer clients). First run `preview` on `review-mode-request.json`, show the `termsDigest`, mixed-project older-install compatibility warning, project scope, case origins and budget, and wait for my explicit confirmation of that displayed `termsDigest` before calling `start`.

After I confirm, run `start`, all 10 replay slots, and print the Markdown comparison report showing the 2B promotion gate, permanent replay rehearsal label, missing tokens marked unavailable, `inconclusive` verdict, and no `Full` run started.

Stop and wait for my reply whenever you ask me a question.
