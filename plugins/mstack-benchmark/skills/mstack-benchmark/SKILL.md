---
name: mstack-benchmark
description: Use when the user wants supplied code-review findings scored against built-in cases, an explicit matched review benchmark comparing two configurations (replay rehearsal or authorized live run), an explicit matched acceptance comparison comparing developer checks alone against added independent acceptance checks, an explicit matched profile comparison of ordinary and adaptive delivery, an explicit matched lesson-retrieval comparison of recurring tasks with retrieval off and on, an explicit matched correction or instruction simplification comparison of supplied evidence or a proposal evidence audit, an explicit matched preference comparison against curated choices, an explicit offline pilot preflight check, or private local benchmark history inspected, exported, pruned, deleted or unlocked. Works in Claude Code, Codex and Antigravity. Produces deterministic score, review, acceptance, profile, lesson-retrieval, correction, simplification, preference or pilot preflight reports and scoped history updates.
---

# mstack benchmark

Score supplied code-review findings, run opt-in matched review benchmarks, run opt-in offline acceptance (4C), profile (5E), lesson-retrieval (6D), correction (7C), instruction simplification (7D) comparisons and proposal audits, or preference comparisons (8F), or manage private local benchmark history. Scoring, 4C, 5E, 6D, 7C and 7D run locally with Node.js built-ins only (8F too, stdout only, zero writes), need no other skill, launch no client and write no 1B history.

## Host tools

This file is the same on every host. It names roles; this table says what plays each role.

| Role | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Your question tool | `AskUserQuestion` for short choices; a numbered round in chat for longer ones | A numbered round in chat, then wait | `ask_question`, then wait |
| Running a command | The shell tool | A shell command | `run_command` |
| Home-directory write permission | Native file and command approval flow for writes under `~/.mstack/benchmark/v1/<project>` | Native sandbox or command approval flow for writes under `~/.mstack/benchmark/v1/<project>` | Native sandbox approval flow for writes under `~/.mstack/benchmark/v1/<project>` |

When a matched benchmark or history mutation needs to write under `<HOME>/.mstack/benchmark/v1/<project>`, request write access through the host's native approval path. If the host denies write access before publication, preserve the denial as `blocked: storage not writable` (exit 1), keep the prior revision intact, launch no reviewer client and never fall back to another location.

## Files in this skill

| File | When |
|---|---|
| `references/scoring.md` | Scoring, adjudication, v1 contract, exits |
| `references/execution.md` | Matched benchmarks (`replay`/`live`), consent, live JSON, recovery |
| `references/acceptance-comparison.md` | 4C terms, scoring, exits 0 to 4, export, rollback |
| `scripts/acceptance-comparison.mjs` | Offline 4C CLI (`freeze`, `compare`, `--out`) |
| `references/profile-comparison.md` | 5E terms, 30/30/40 targets, exits 0 to 4, rollback |
| `scripts/profile-comparison.mjs` | Offline 5E CLI (`freeze`, `compare`, `--out`) |
| `references/lesson-comparison.md` | 6D terms, 30/25/80/10 targets, exits 0 to 4, rollback |
| `scripts/lesson-comparison.mjs` | Offline 6D CLI (`freeze`, `compare`, `--out`) |
| `references/correction-comparison.md` | 7C freeze, bind, compare, review binding, exits |
| `references/instruction-simplification.md` | 7D simplification, proposal audits, exits, rollback |
| `scripts/correction-comparison.mjs` | Offline 7C/7D CLI (stdout only, zero writes) |
| `references/preference-comparison.md` | 8F terms, audit, targets, exits 0 to 4, rollback |
| `scripts/preference-comparison.mjs` | Offline 8F CLI (`freeze`, `compare`, stdout only) |
| `scripts/score.mjs` | Step 5 CLI (Node.js 18 or later; Markdown/JSON, exits 0/1/2) |
| `scripts/run.mjs` | Benchmark `preview`/`start` (`termsDigest`, freeze) |
| `scripts/dispatch.mjs` | `next`, `preflight-prompts`, `attest-terminated`, `interrupt` |
| `scripts/focus-map.mjs` | Focus allocator (`C`, `A`, `R`) |
| `scripts/submit.mjs` | Submission CLI (`REPLAY` or live JSON) |
| `scripts/compare-cli.mjs` | Report CLI (`json`/`markdown`; exits 0/1/2) |
| `scripts/manage.mjs` | History CLI (`list`, `show`, `export`, `delete`, `prune`, `unlock`) |
| `examples/reviews.json` | Sample for `01-boundary-conditions` |
| `cases/<caseId>/reference.json` | Five built-in synthetic cases (Quick default) |
| `historical/<caseId>/reference.json` | Five historical cases (`06-pool` to `10-phase`) |

## Ground rules

1. **Scoped opt-in modes and no arbitrary reviews.** Handle only eight explicit modes: supplied-review scoring, explicit matched review benchmark comparisons (replay rehearsal or authorized live run), explicit matched acceptance comparisons (offline 4C), explicit matched profile comparisons (offline 5E), explicit matched lesson-retrieval comparisons (offline 6D), explicit matched correction comparisons (offline 7C), explicit matched preference comparisons (offline 8F) and local benchmark history management. The matched correction comparison mode also covers offline instruction simplification comparisons and proposal evidence audits (7D). Matched modes allow an explicit offline pilot preflight. Refuse arbitrary source reviews without a matched request, name `mstack-code-review` without loading it, run no reviewer command and fabricate no score.
2. **Read-only on user inputs.** Never edit, overwrite or delete the user's supplied review files or source files. When preparing structured JSON from raw prose, allocate a uniquely created private temporary file or directory (such as `mktemp -d` or Node `fs.mkdtempSync`) outside the user's source files and remove only files created by this run after scoring.
3. **Explicit adjudication and consent.** Never infer a defect match from line overlap alone, and never silently mark an unmatched or unexpected claim as `false`. Show proposed matches and reasons for raw prose, wait for explicit user confirmation, and leave any unresolved claim as `pending`. For matched benchmarks, run `scripts/run.mjs preview` first and obtain explicit user confirmation of the project key, home storage scope, case origins, local pack sanitization and sharing authority, projected calls, global and per-configuration budgets and explicit `Full` selection before calling `scripts/run.mjs start` or dispatching any slot. Never infer authority from a saved request file.
4. **No fabricated scores or silent fallbacks.** Preserve `failed` reviewers with their reasons and no scores. Keep `partial` team metrics withheld, keep invalid submissions rejected with no report, and never convert an incomplete or invalid run into `complete`. In live benchmark mode, a failed picked review is final; never repeat, repair, substitute, fall back or hand off a failed reviewer run, and never substitute a replay rehearsal for live evidence.
5. **Node.js runtime prerequisite.** At the end of step 1, after scope checks and before any question, case read or temporary write, check `node --version` once. If `node` is missing or older than Node.js 18, explain that this skill requires Node.js 18 or later, do not install it and produce no score or report. On that early stop, remove only any temporary files created by this run and stop.
6. **Private scoped storage and live custody.** Supplied-review scoring writes no history and needs no helper skill. 4C, 5E and 6D default to stdout with no automatic writes, leave 1B history untouched and export via `--out` only to an approved existing private directory outside Git checkouts; 7C and 7D emit to stdout only with zero writes, and 8F emits to stdout only with zero writes. Matched benchmarks and history commands store snapshots only at `<HOME>/.mstack/benchmark/v1/<project>/project.json` outside all Git checkouts and worktrees, using a canonical absolute `HOME` with real ancestor directories, an opaque ASCII project key (1 to 64 characters) and a 16 MiB snapshot cap. Approved local case roots require canonical real ancestor directories and fixed four-file bundles (at most 1 MiB per file, valid UTF-8) with zero symbolic or hard links. Copy or symlink installs work. For live runs, observe every launched client exit and run `scripts/dispatch.mjs ... attest-terminated` before `scripts/submit.mjs` or `scripts/dispatch.mjs ... interrupt` removes private scratch.

## Steps

1. **Classify mode and check scope.** Classify the request by Ground rules 1 or as an arbitrary code review. On an arbitrary review without a matched benchmark request, give the arbitrary-review scope refusal, name `mstack-code-review` without loading it, and stop. Otherwise, before any question, case read or temporary write, check `node --version` once. If missing or older than Node.js 18, say Node.js 18+ is needed, do not install it, produce no score or report, remove only any temporary files created by this run and stop. Then follow the selected mode:
   - For explicit pilot preflight, use `references/preflight.md` and `scripts/preflight.mjs` offline, report and stop before any matched run.
   - **Supplied-review scoring (1A default).** Read `references/scoring.md` and continue with steps 2 through 6 below. Need no helper skill, launch no reviewer client and write no history under `HOME`.
   - **Explicit matched review benchmark (`replay` or `live`).** Read `references/execution.md` and `references/scoring.md`, then execute the matched comparison workflow (`scripts/run.mjs`, `scripts/dispatch.mjs`, `scripts/submit.mjs` and `scripts/compare-cli.mjs`) from the installed skill folder with absolute paths for input JSON files. Live mode requires `mstack-best-model-for` and `mstack-vendors`; if either helper skill is missing, block live mode, name the missing helper and keep supplied-review scoring, offline replay rehearsal (`source: "replay"`) and local history inspection working.
   - **Matched acceptance comparison (4C offline).** Read `references/acceptance-comparison.md`, run `scripts/acceptance-comparison.mjs` (`freeze`, `compare`, exit statuses 0 to 4).
   - **Matched profile comparison (5E offline).** Read `references/profile-comparison.md` (with rollback), run `scripts/profile-comparison.mjs` (`freeze`, `compare`).
   - **Matched lesson-retrieval comparison (6D offline).** Read `references/lesson-comparison.md`, run `scripts/lesson-comparison.mjs` (`freeze`, `compare`).
   - **Matched correction comparison (7C offline).** Read `references/correction-comparison.md`, run `scripts/correction-comparison.mjs` (`freeze`, `bind`, `compare`). For 7D simplification or proposal audits, read `references/instruction-simplification.md`.
   - **Matched preference comparison (8F offline).** Read `references/preference-comparison.md` (with rollback), run `scripts/preference-comparison.mjs` (`freeze`, `compare`, exits 0 to 4). Stdout only; no writes, clients, 1B history or default changes.
   - **Local history management.** Run `scripts/manage.mjs` from the installed skill folder for `list`, `show`, `export`, `delete`, `prune` or `unlock` on the confirmed project key. Preview every `delete`, `prune` or `unlock` mutation without the `confirm` argument first, show the affected IDs to the user, and pass the exact `confirm` token only after explicit user confirmation.
2. **Select the case and output format (supplied-review scoring).** Identify the built-in case ID from the allowlist (`01-boundary-conditions`, `02-data-consistency`, `03-async-ordering`, `04-api-compatibility` or `05-clean-control`) and the requested format (`markdown` by default, or `json`). If the user named a case, use that case ID directly so any mismatch with a supplied JSON submission fails with exit 2. Only when the user did not name a case, infer the case ID from a supplied structured JSON submission. If no built-in case can be determined, ask once with your question tool and wait.
3. **Inspect the supplied input (supplied-review scoring).**
   - If the user supplied structured JSON that already follows the version 1 submission contract in `references/scoring.md`, do not ask a redundant adjudication question. Proceed directly to step 5 with that file path.
   - If the user supplied raw review prose, read `cases/<caseId>/reference.json` and extract every finding per expected reviewer. Preserve reviewer IDs, finding IDs and case identity. Split compound findings into one atomic claim per row and assign one shared `claimId` to equivalent claims across rows or reviewers. Record any reviewer that failed to return a review with `status: "failed"`, a nonblank `reason` and empty `findings`.
4. **Confirm new adjudications (raw prose only).** Compare each extracted claim's trigger and observed behavior against `cases/<caseId>/reference.json`. Propose `matched` with the target `defectId` and a brief behavioral reason only when the trigger and effect match. Mark unexpected, unverified or disputed claims as `pending`. Present the proposal to the user, ask once with your question tool to confirm or adjust the proposed judgments, and stop to wait for the reply before scoring. Once the user answers, apply only confirmed judgments, keep any unresolved claims as `pending`, and write the structured version 1 JSON inside a uniquely created private temporary directory outside the user's source files.
5. **Run the scorer (supplied-review scoring).** Keep the user's original working directory so workspace-relative paths resolve accurately, and invoke the quoted skill script by path with one value for each required flag:

   ```bash
   node "<skill-folder>/scripts/score.mjs" --case <caseId> --reviews "<path>" --format <markdown|json>
   ```

   The skill-folder examples in `references/scoring.md` apply only to the packaged example `examples/reviews.json`. If you change directories into the skill folder, resolve the `--reviews` input path to an absolute path before changing directories. Pass the user's file path directly for ready JSON, or the uniquely created private temporary JSON path for adjudicated prose. For repeat comparisons, use an in-memory comparison of stdout bytes (for example with Node `spawnSync`) or capture them inside a uniquely created private temporary directory. Never write or redirect to fixed or static temporary paths in a shared temporary directory, and remove only temporary files or directories created by this run after the command finishes.
6. **Report the outcome (supplied-review scoring).**
   - On exit 0 (`complete`), return the scorer's report cleanly with all counts, rates, unique credit and duplicates preserved.
   - On exit 1 (`partial` or `failed`), return the scorer's report cleanly and state the incomplete status, failed reviewer reasons, pending items and any withheld team metrics or clean-control exclusion without fabricating missing scores.
   - On exit 2 (invalid input or runtime error), first check whether an unreadable-file diagnostic on a relative `--reviews` path is a path error caused by running from the wrong directory. Correct any path error and rerun instead of treating a valid file as rejected. For genuine validation or runtime errors, report the stderr diagnostic clearly and produce no score or fabricated report.

## Matched benchmark workflow and Request JSON v1

Use this section together with `references/execution.md` whenever the user requests an explicit matched review benchmark comparison. Run all matched-benchmark and history CLIs from the installed skill folder with absolute paths for input JSON files.

- **Supplied request file versus prose request.** If the user supplies a Request JSON file, never edit, overwrite or infer dispatch authority from it, even when it matches a previously approved request; resolve its absolute path and pass it straight to `scripts/run.mjs preview`. If the user asks in prose without handing in a Request JSON file, synthesize a valid Request JSON v1 inside a uniquely created private temporary directory outside user files (for example with `mktemp -d` or Node `fs.mkdtempSync`), run `preview` and obtain explicit confirmation before `start`, and delete only run-owned temporary files afterward.
- **Defaults for an unspecified prose benchmark.** When a prose request omits optional settings, default to `preset: "Quick"` (5 built-in cases `01-boundary-conditions` through `05-clean-control`, 1 repetition, 10 total slots), `source: "replay"` (offline rehearsal unless the user explicitly asks for `live` and confirms helpers, spend and scope), `executionLayout: "sequential"`, `explicitFull: false` and `budget.maxCalls` equal to projected calls (`cases * repetitions * rosterSize * 2`, or `rosterSize` only for a `Quick` single-slot host proof). Never start `Full` automatically. Preserve intentional `budget` and `evidenceRequirements` limits without relaxing user-set caps. If configurations or factor are missing from prose, ask once with your question tool (in `live` mode, resolve missing models or efforts and limits through `mstack-best-model-for`).
- **Closed Request JSON v1 schema (no extra keys).**
  - Required top-level keys: `schemaVersion` (`1`), `project` (opaque ASCII ID, 1 to 64 chars), `preset` (`"Quick"` = 5 cases x 1 rep, `"Standard"` = 10 cases x 3 reps, `"Full"` = 30 cases x 3 reps), `explicitFull` (`true` only for `"Full"`, else `false`), `source` (`"replay"` or `"live"`), `factor` (`"model"`, `"effort"`, `"vendor configuration"` or `"review mode"`), `configurations` (2 matched objects `[A, B]` with `{id, label?, budget?, roster}` plus `reviewMode` only for `"review mode"` where A is `"general"` and B is `"specialized"`; for legacy factors `roster` holds 1 to 3 unique vendor rows `{slot, role, vendor ("claude"|"codex"|"antigravity"), modelVersion, effort ("low"|"medium"|"high"|"xhigh"|"max")}` differing only on `factor` at one slot, while `"review mode"` requires 2 or 3 identical ordered rows, `variedSlot: null`, `requireTokens: true` and `requireElapsedMs: true`; for `"antigravity"`, `modelVersion` must end with `-${effort}`), `environment` (opaque ASCII label, 1 to 64 chars), `budget` (`{maxCalls, maxElapsedMs, maxTokens, maxCost}` with positive integer `maxCalls` covering projected calls or Quick single-slot proof and finite nonnegative numbers or `null` for the rest), `difficultyLabels` (map with one ASCII label per scheduled case ID), `holdoutDigests` and `tuningDigests` (disjoint arrays of 64-char SHA-256 hex strings, `[]` when empty), `evidenceRequirements` (`{requireTokens?, requireCost?, requireElapsedMs?, requireConfinement?, minCleanControls?, minDefectiveCases?}`) and `skillVersions` (non-empty version map such as `{"mstack-benchmark": "0.1.2"}`).
  - Optional top-level keys: `cases` (omit on `Quick` for 01..05 builtin or `Standard` for 01..05 builtin plus 06..10 historical; required on `Full` with 30 distinct `{origin: "builtin"|"historical"|"local", id, root?, split?}` entries where `"local"` requires an approved canonical `root`), `executionLayout` (`"sequential"` default or `"parallel"`) and `holdoutAttestation` (`null` or `{attestedUnseen, fixedBeforeTuning, attestedAt?}`). For full `"review mode"` (schemaVersion 2) prompt rules, `preflight-prompts`, 2B eligibility floors, fresh holdout limits, disclosures and rollback, follow `references/execution.md`.
- **Runnable Quick replay sample (fake models shown).**

```json
{
  "schemaVersion": 1,
  "project": "quick-rehearsal",
  "preset": "Quick",
  "explicitFull": false,
  "source": "replay",
  "factor": "model",
  "configurations": [
    { "id": "cfg-a", "label": "A", "roster": [{ "slot": "r1", "role": "general", "vendor": "claude", "modelVersion": "model-a-v1", "effort": "medium" }] },
    { "id": "cfg-b", "label": "B", "roster": [{ "slot": "r1", "role": "general", "vendor": "claude", "modelVersion": "model-b-v1", "effort": "medium" }] }
  ],
  "cases": [
    { "origin": "builtin", "id": "01-boundary-conditions" },
    { "origin": "builtin", "id": "02-data-consistency" },
    { "origin": "builtin", "id": "03-async-ordering" },
    { "origin": "builtin", "id": "04-api-compatibility" },
    { "origin": "builtin", "id": "05-clean-control" }
  ],
  "environment": "local-rehearsal",
  "executionLayout": "sequential",
  "budget": { "maxCalls": 10, "maxElapsedMs": null, "maxTokens": null, "maxCost": null },
  "difficultyLabels": {
    "01-boundary-conditions": "medium",
    "02-data-consistency": "medium",
    "03-async-ordering": "medium",
    "04-api-compatibility": "medium",
    "05-clean-control": "medium"
  },
  "holdoutDigests": [],
  "tuningDigests": [],
  "evidenceRequirements": { "requireTokens": false, "requireCost": false, "requireElapsedMs": false, "requireConfinement": false, "minCleanControls": 1, "minDefectiveCases": 1 },
  "skillVersions": { "mstack-benchmark": "0.1.1" }
}
```

- **Completion loop and comparison syntax.**
  - Preview and confirm: `node scripts/run.mjs preview "<abs-request.json>"`, then ask for explicit confirmation of `termsDigest`, `project`, storage scope, case origins, projected calls, budgets and explicit `Full` or `live` authority. For `factor: "review mode"`, also warn at preview consent that writing a schemaVersion 2 run into a project prevents older installs from reading or managing that mixed project at all.
  - Start: `node scripts/run.mjs start "<abs-request.json>" "<termsDigest>"` and record `runId` and initial `revision`.
  - Loop per slot, updating `revision` after every `dispatch.mjs` and `submit.mjs` call until `next` returns `key` is `null` or a budget/block stop exits 1: claim with `node scripts/dispatch.mjs <project> <runId> <revision> next "<abs-request.json>"`, then submit with `node scripts/submit.mjs <project> <runId> <revision> <key> "<abs-request.json>" REPLAY` in replay mode, or in live mode follow `references/execution.md` (picked `mstack-vendors` calls, observe client exit, run `node scripts/dispatch.mjs <project> <runId> <revision> attest-terminated <key> <nonce> [--client-pid <pid>]...`, adjudicate per `references/scoring.md`, then submit `<abs-result.json>`). Close an abandoned active slot with `node scripts/dispatch.mjs <project> <runId> <revision> interrupt <key>`.
  - Compare: `node scripts/compare-cli.mjs <project> <runId> <json|markdown>`. Exit 0 means verdict `eligible`, exit 1 means valid comparison printed on stdout with verdict `inconclusive` or `below target`, and exit 2 means invalid input or error.

## Local history management syntax

Run from the installed skill folder on the confirmed project key:

- Read-only inspection and export: `node scripts/manage.mjs <project> list`, `node scripts/manage.mjs <project> show <runId>`, `node scripts/manage.mjs <project> export`.
- Guarded mutations (always preview without `[confirm]` first, show `affectedIds` and `confirm`, and pass the exact confirmation token only after explicit user approval): `node scripts/manage.mjs <project> delete <runId> <revision> [confirm]`, `node scripts/manage.mjs <project> prune <keep> <revision> [confirm]`, `node scripts/manage.mjs <project> unlock <lockId> <revision> [confirm]`.

## Never

- Never run an arbitrary code review or launch a reviewer client without an explicit, confirmed matched benchmark comparison request, and never load `mstack-code-review` when refusing.
- Never launch a reviewer client, call another model, require another skill or save history under `HOME` during supplied-review scoring (`scripts/score.mjs`).
- Never execute case code or probe scripts while scoring or running benchmarks.
- Never install tools, packages or skills.
- Never edit or overwrite the user's supplied review files.
- Never start a `Full` preset without an explicit user request (`explicitFull: true`), and never infer dispatch authority from a saved request file.
- Never repeat, repair, substitute, fall back or hand off a failed live picked review, and never substitute replay rehearsal for live evidence.
- Never write history inside a Git checkout or fall back to another location when home-directory writes are denied (`blocked: storage not writable`).
- Never remove live private scratch before directly observing client exit and recording `attest-terminated`.
- Never write or redirect to fixed or static temporary filenames in a shared temporary directory, and never remove files not created by this run.
- Never skip confirmation on newly inferred adjudications from raw prose, and never ask a redundant confirmation question on ready structured JSON.
- Never silently mark an unmatched or unresolved claim as `false`, and never score a failed reviewer as a clean review.
- Never launch clients, export comparison reports without `--out` consent, overwrite existing reports, touch 1B history or change defaults during 4C, 5E, 6D, 7C or 7D (7C and 7D write no files) or 8F (zero writes).
