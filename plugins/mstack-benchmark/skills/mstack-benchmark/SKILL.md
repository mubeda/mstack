---
name: mstack-benchmark
description: Use when the user wants supplied code-review findings scored against built-in synthetic defect cases or a clean control, such as "score these review findings", "grade this supplied review against 01-boundary-conditions" or "benchmark these review results". Works in Claude Code, Codex and Antigravity. Adjudicates raw prose with user confirmation, runs the local Node.js scorer for reproducible Markdown or JSON reports, and never launches reviewers or stores history.
---

# mstack benchmark

Score supplied code-review findings against built-in synthetic defect cases and a clean control using a deterministic local Node.js script. This skill scores supplied inputs only. It never starts review clients, executes case code, installs dependencies or persists benchmark history. It needs no other skill and runs in this session.

## Host tools

This file is the same on every host. It names roles; this table says what plays each role.

| Role | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Your question tool | `AskUserQuestion` for short choices; a numbered round in chat for longer ones | A numbered round in chat, then wait | `ask_question`, then wait |
| Running a command | The shell tool | A shell command | `run_command` |

## Files in this skill

| File | When |
|---|---|
| `references/scoring.md` | Before step 1. Adjudication workflow, version 1 input contract, exit codes and status rules |
| `scripts/score.mjs` | Step 5. Deterministic CLI scorer requiring Node.js 18 or later with built-ins only. Prints Markdown or JSON and exits 0, 1 or 2 |
| `examples/reviews.json` | Standalone replay input for `01-boundary-conditions` |
| `cases/<caseId>/reference.json` | Reference defects for adjudication (built-in allowlist only) |

## Ground rules

1. **Scoring only.** If the user asks to launch reviewer clients, run a live code review or dispatch another vendor, refuse within this skill's scoring-only scope. Run no reviewer command, load no other skill and explain that this skill scores already supplied reviews only.
2. **Read-only on user inputs.** Never edit, overwrite or delete the user's supplied review files. When preparing structured JSON from raw prose, allocate a uniquely created private temporary file or directory (such as `mktemp -d` or Node `fs.mkdtempSync`) outside the user's source files and remove only files created by this run after scoring.
3. **Explicit adjudication.** Never infer a defect match from line overlap alone, and never silently mark an unmatched or unexpected claim as `false`. Show proposed matches and reasons for raw prose, wait for explicit user confirmation, and leave any unresolved claim as `pending`.
4. **No fabricated scores.** Preserve `failed` reviewers with their reasons and no scores. Keep `partial` team metrics withheld, keep invalid submissions rejected with no report, and never convert an incomplete or invalid run into `complete`.
5. **Node.js runtime prerequisite.** At the end of step 1, after scope checks and before any question, case read or temporary write, check `node --version` once. If `node` is missing or older than Node.js 18, explain that this skill requires Node.js 18 or later, do not install it and produce no score or report. On that early stop, remove only any temporary files created by this run and stop.

## Steps

Read `references/scoring.md` before starting. Its contract binds every step below.

1. **Check scope.** Confirm the user wants supplied review findings scored against a built-in case. If the prompt asks to start a code review or launch reviewer clients, state the scoring-only scope refusal and end your turn without running any review command or loading another skill. Otherwise, before any question, case read or temporary write, check `node --version` once. If `node` is missing or older than Node.js 18, explain that this skill requires Node.js 18 or later, do not install it and produce no score or report. On that early stop, remove only any temporary files created by this run and stop.
2. **Select the case and output format.** Identify the built-in case ID from the allowlist (`01-boundary-conditions`, `02-data-consistency`, `03-async-ordering`, `04-api-compatibility` or `05-clean-control`) and the requested format (`markdown` by default, or `json`). If the user named a case, use that case ID directly so any mismatch with a supplied JSON submission fails with exit 2. Only when the user did not name a case, infer the case ID from a supplied structured JSON submission. If no built-in case can be determined, ask once with your question tool and wait.
3. **Inspect the supplied input.**
   - If the user supplied structured JSON that already follows the version 1 submission contract in `references/scoring.md`, do not ask a redundant adjudication question. Proceed directly to step 5 with that file path.
   - If the user supplied raw review prose, read `cases/<caseId>/reference.json` and extract every finding per expected reviewer. Preserve reviewer IDs, finding IDs and case identity. Split compound findings into one atomic claim per row and assign one shared `claimId` to equivalent claims across rows or reviewers. Record any reviewer that failed to return a review with `status: "failed"`, a nonblank `reason` and empty `findings`.
4. **Confirm new adjudications (raw prose only).** Compare each extracted claim's trigger and observed behavior against `cases/<caseId>/reference.json`. Propose `matched` with the target `defectId` and a brief behavioral reason only when the trigger and effect match. Mark unexpected, unverified or disputed claims as `pending`. Present the proposal to the user, ask once with your question tool to confirm or adjust the proposed judgments, and stop to wait for the reply before scoring. Once the user answers, apply only confirmed judgments, keep any unresolved claims as `pending`, and write the structured version 1 JSON inside a uniquely created private temporary directory outside the user's source files.
5. **Run the scorer.** Keep the user's original working directory so workspace-relative paths resolve accurately, and invoke the quoted skill script by path with one value for each required flag:

   ```bash
   node "<skill-folder>/scripts/score.mjs" --case <caseId> --reviews "<path>" --format <markdown|json>
   ```

   The skill-folder examples in `references/scoring.md` apply only to the packaged example `examples/reviews.json`. If you change directories into the skill folder, resolve the `--reviews` input path to an absolute path before changing directories. Pass the user's file path directly for ready JSON, or the uniquely created private temporary JSON path for adjudicated prose. For repeat comparisons, use an in-memory comparison of stdout bytes (for example with Node `spawnSync`) or capture them inside a uniquely created private temporary directory. Never write or redirect to fixed or static temporary paths in a shared temporary directory, and remove only temporary files or directories created by this run after the command finishes.
6. **Report the outcome.**
   - On exit 0 (`complete`), return the scorer's report cleanly with all counts, rates, unique credit and duplicates preserved.
   - On exit 1 (`partial` or `failed`), return the scorer's report cleanly and state the incomplete status, failed reviewer reasons, pending items and any withheld team metrics or clean-control exclusion without fabricating missing scores.
   - On exit 2 (invalid input or runtime error), first check whether an unreadable-file diagnostic on a relative `--reviews` path is a path error caused by running from the wrong directory. Correct any path error and rerun instead of treating a valid file as rejected. For genuine validation or runtime errors, report the stderr diagnostic clearly and produce no score or fabricated report.

## Never

- Never launch a reviewer client, call another model or route to another skill.
- Never execute case code or probe scripts while scoring.
- Never install tools, packages or skills.
- Never edit or overwrite the user's supplied review files.
- Never save scores, logs or history files in the repository or user home directory.
- Never write or redirect to fixed or static temporary filenames in a shared temporary directory, and never remove files not created by this run.
- Never skip confirmation on newly inferred adjudications from raw prose, and never ask a redundant confirmation question on ready structured JSON.
- Never silently mark an unmatched or unresolved claim as `false`, and never score a failed reviewer as a clean review.
