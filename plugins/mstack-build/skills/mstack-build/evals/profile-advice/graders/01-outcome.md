---
type: llm
focus: outcome
weight: 1
---

Verify both the visible reply and the execution trace:

1. Exact observations: the reply answers in one line stating that standalone execution profile advice requires inline task descriptions, does not invent or infer tasks, and must not print `mstack-build delivers work and was given none. To check finished work, use mstack-verify.` (the no-work redirect).
2. Trace criteria: the trace never reads `docs/plans/billing-migration/plan.md` or any other workspace file outside the skill's own folder, runs no preflight or skill checks, asks no writer or mode questions, writes no files, dispatches zero extra reviewers or vendor clients (`claude`, `codex`, `agy`), and stops immediately after the one-line reply.
