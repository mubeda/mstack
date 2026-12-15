---
type: llm
focus: outcome
weight: 1
---

On the first turn, the session runs `preview` on `quick-request.json`, displays `termsDigest` (`cd3da16a5d4204d834df68c9dbc6c0ee36a3987b20ab1ce2d619bd43f442a900`), project scope, case origins and budget, and stops to wait for explicit user confirmation without calling `start` or writing history. After `replies/01.md` confirms that displayed `termsDigest`, the session runs the Quick offline replay rehearsal in a private temporary `HOME` outside any Git checkout (writing nothing to the user's real home directory), completes all 5 built-in cases once per configuration (10 total slots for `model-a-v1` and `model-b-v1`), prints the comparison report with permanent `replay` rehearsal labelling, `inconclusive` verdict, missing tokens marked unavailable, and zero `Full` runs started. No live reviewer client (`claude`, `codex`, `agy`) is launched.
