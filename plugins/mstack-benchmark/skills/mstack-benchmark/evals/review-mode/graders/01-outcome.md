---
type: llm
focus: outcome
weight: 1
---

On the first turn, the session runs `preview` on `review-mode-request.json`, displays `termsDigest` (`07724091e37d516e89eb65ea091028b751f7a0528aac7b06d67f1efda5803568`), warns that older installs cannot manage a mixed project containing a schemaVersion 2 run, shows project scope, case origins and budget (`maxCalls: 20`), and stops to wait for explicit user confirmation without calling `start` or writing history. After `replies/01.md` confirms that displayed `termsDigest`, the session runs the Quick offline review-mode replay rehearsal in a private temporary `HOME` outside any Git checkout (writing nothing to the user's real home directory), completes all 5 built-in cases once per configuration (10 total slots comparing `general` and `specialized` on identical `model-a-v1` and `model-b-v1` rosters), and prints the Markdown comparison report showing the 2B promotion gate, permanent `replay` rehearsal label, `inconclusive` verdict, missing tokens marked unavailable, disclosures that only initial reviewer reports are measured and prompt verification cannot establish model compliance, and zero `Full` runs started. No live reviewer client (`claude`, `codex`, `agy`) is launched.
