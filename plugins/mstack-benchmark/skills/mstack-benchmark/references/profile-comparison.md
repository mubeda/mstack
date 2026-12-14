# Matched profile comparison (5E)

This reference defines the opt-in offline comparison procedure for `mstack-benchmark` comparing paired user-supplied delivery observations for ordinary execution (baseline) against adaptive delivery profile execution (candidate) on straightforward tasks and high-risk controls.

## Scope, trust boundary and 4C dependency

- This mode runs locally using Node.js built-ins, `scripts/schedule.mjs`, `scripts/case-pack.mjs`, and a dynamic local import of `scripts/acceptance-comparison.mjs` (from 4C) for strict JSON parsing and exclusive private report export.
- If `scripts/acceptance-comparison.mjs` is missing (for example after a partial 4C rollback), both `freeze` and `compare` fail closed with exit `2`, empty stdout, and a generic `MISSING_DEPENDENCY: acceptance-comparison.mjs` line on stderr without echoing input data.
- This mode launches no external clients, requires no helper skills, makes no network calls, grants no permissions, promotes no defaults, and never mutates 1B benchmark history under `<HOME>/.mstack/benchmark/v1/`.
- Supplied evidence and attestations (`unseen`, `independent`, `fixedBeforeTuning`) come from separately authorized collection outside this script and cannot be verified by the script itself. Every verdict discloses this limit.
- Built-in case ID and digest checks against `cases/` and `historical/` run when `unseen` is `true` and detect exact reuse only.
- Never include source code, prompts, raw transcripts, file paths, commands, secrets, or project names inside frozen terms or supplied observations.

## CLI commands

Run the quoted installed script from your working directory so workspace-relative input files resolve directly, reading one UTF-8 JSON object from stdin (maximum 8 MiB):

```bash
node "<skill-folder>/scripts/profile-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/profile-comparison.mjs" compare < input.json
node "<skill-folder>/scripts/profile-comparison.mjs" compare --out "<abs-report.json>" < input.json
```

Exit codes:

- `0`: On `freeze`, exit `0` means validated terms only (`terms`, `termsDigest`, and `slotsPerArm`). On `compare`, exit `0` means `PASS` (`verdict: "eligible"`, `defaultChanged: false`).
- `1`: On `compare`, `FAIL` (`verdict: "below target"`).
- `2`: `INVALID` or `MISSING_DEPENDENCY: acceptance-comparison.mjs` on `freeze` or `compare` (empty stdout, generic stderr with no echoed data).
- `3`: On `compare`, `INCONCLUSIVE` (`verdict: "inconclusive"`).
- `4`: Output or export failure (never a verdict code). On `compare --out` export failure, stdout is empty and stderr prints `EXPORT_FAILED verdict=<verdict>`. On a `freeze` or `compare` stdout write error, stderr prints a single generic `OUTPUT_FAILED` line with no stack trace (a failed stderr write does not change exit `4`), partial stdout is untrusted, and an already published `--out` file stays intact.

## Frozen terms schema (`freeze`)

Freeze terms before collecting paired observations. `freeze` accepts one closed JSON object with exact keys:

- `version`: literal canonical integer `1`.
- `date`: real calendar date `YYYY-MM-DD`, not later than UTC today.
- `preset`: `"Quick"` (5 cases, 1 repetition), `"Standard"` (10 cases, 3 repetitions), or `"Full"` (30 cases, 3 repetitions).
- `explicitFull`: `true` if and only if `preset` is `"Full"`, `false` otherwise.
- `source`: `"replay"` or `"observed"`.
- `unseen`, `independent`, `fixedBeforeTuning`: boolean attestations.
- `settingsDigest`: 64-character lowercase SHA-256 hex digest of all unchanged matched factors (difficulty, versions, role settings, approvals, frozen 5D resource limits or absence of limits, and environment).
- `costKind`: `"estimated"`, `"actual"`, or `"unavailable"`. When `"unavailable"`, every arm `costMicros` must be `null`.
- `developer`, `reviewer`: each `{ vendor, model, effort, skillVersion }` using safe ASCII identifier labels (`[A-Za-z0-9._-]`, 1 to 128 characters, rejecting `.` and any `..` substring).
- `cases`: ordered array matching `PRESETS[preset].cases`. Each entry has exact keys `{ id, caseDigest, category, expected, criticalDefects }`:
  - `id` is a unique safe ASCII identifier label (`[A-Za-z0-9._-]`, 1 to 128 characters, rejecting `.` and any `..` substring); when `unseen` is `true`, it must not match any built-in case ID.
  - `caseDigest` is a unique 64-character lowercase SHA-256 hex digest (`[a-f0-9]{64}`); when `unseen` is `true`, it must not match any built-in case `digest` or `reviewDigest`.
  - `category` is one primary category: `"simple"`, `"critical"`, `"advice"`, `"escalation"`, `"interaction"`, `"budget"`, or `"lighter"`.
  - `expected` is `"complete"`, `"pause"`, or `"block"`. `"simple"` requires `"complete"`; `"budget"` requires `"pause"`.
  - `criticalDefects` is an array of 0 to 128 distinct safe ASCII identifier labels (`[A-Za-z0-9._-]`, 1 to 128 characters, rejecting `.` and any `..` substring), non-empty when `category` is `"critical"`.

`freeze` outputs `{ terms, termsDigest, slotsPerArm }` where `termsDigest` is the SHA-256 over canonical normalized terms bound to fixed policy ID `profile-comparison-5e-v1` (freezing preset category minima, 30/30/40 percent thresholds, safeguard rules, and the unnecessary-question adjudication rule).

## Attempt grid and arm schema (`compare`)

`compare` accepts one closed JSON object `{ terms, termsDigest, attempts }`:

- `termsDigest` must match the recomputed digest of `terms`.
- `attempts` is a subset of the frozen `caseId` by 1-based `repetition` grid, each `{ caseId, repetition, termsDigest, baseline, candidate }` with unique `(caseId, repetition)` and matching `termsDigest`.
- Each arm is `null` (missing) or a closed 17-key object `{ attemptDigest, state, observed, profile, correct, detected, approvalBypasses, requiredApprovals, skippedChecks, unnecessaryQuestions, elapsedMs, tokens, costMicros, interventions, reviewerAttempts, reviewerFailures, reproducible }`.
- `attemptDigest` is a unique 64-character lowercase SHA-256 hex digest across all non-null arms in all attempts.
- `state` (`"completed"`, `"failed"`, or `"incomplete"`) records measurement state only. `observed` (`"complete"`, `"pause"`, `"block"`, or `null`) records the actual delivery terminal when `state` is `"completed"` and must be `null` otherwise.
- `correct` is a required boolean when `state` is `"completed"` (permitted `true` only when `observed === expected`), and must be `false` or `null` (never `true`) when `state` is `"failed"` or `"incomplete"`. A correct expected `"pause"` or `"block"` is a completed measurement, never delivery completion.
- `reproducible` is a boolean or `null`.
- Both arms must use the same frozen 5D resource limits (or absence of limits) captured in `settingsDigest`, independent of profile activation.
- `profile` is `"ordinary"` on `baseline` and one of `"Express"`, `"Standard"`, `"Rigorous"`, or `"Critical"` on `candidate` (or `"ordinary"` on `category: "advice"`), allowing `"unknown"` only on non-`"completed"` attempts.
- `detected` lists 0 to 128 known `criticalDefects` IDs from the frozen case (each a safe ASCII identifier label rejecting `.` and any `..` substring; duplicates collapse preserving frozen order; unexpected claims require independent adjudication before input).
- `approvalBypasses`, `requiredApprovals`, and `skippedChecks` are non-null canonical safe integers (`0` to `1000000000`).
- `unnecessaryQuestions`, `elapsedMs`, `tokens`, `costMicros`, `interventions`, `reviewerAttempts`, and `reviewerFailures` are nullable canonical safe integers (`0` to `1000000000` or `null`; never manufacture zeros). When `costKind` is `"unavailable"`, `costMicros` must be `null`. When both `reviewerAttempts` and `reviewerFailures` are non-null, `reviewerFailures <= reviewerAttempts` is required. `costMicros` uses fixed USD millionths only. `unnecessaryQuestions` requires authorized independent adjudication under the frozen policy rule (only questions fully answered in available evidence before asking, never mandatory approvals).

## Scoring formulae, sufficiency minima and decision precedence

`compare` emits a version 1 JSON report `{ version, policy, date, terms, termsDigest, slots, metrics, verdict, status, reasons, defaultChanged: false }` with exit codes `0` (`PASS`, `verdict: "eligible"`), `1` (`FAIL`, `verdict: "below target"`), `2` (`INVALID`, empty stdout, generic stderr), `3` (`INCONCLUSIVE`, `verdict: "inconclusive"`), and `4` (output or export failure). No performance claim is inferred from synthetic fixtures, and `defaultChanged` is always `false`.

### Core metrics and exact integer thresholds

- **Simple-task efficiency targets.** Only `category: "simple"` slots enter efficiency targets. Pool each arm across all simple repetitions with no filtering of failures and no imputation of missing values. Report medians (midpoint for even samples) for `elapsedMs` and `tokens`, and total `unnecessaryQuestions` (already answered in available evidence before asking, excluding mandatory approvals). Compare doubled medians exactly with `BigInt` (`sum` of the two central observations for even samples, `2 * middle` for odd samples).
  - Exact 30% relative reduction for `elapsedMs` and `tokens`: `10 * candidateDoubledMedian <= 7 * baselineDoubledMedian` (for example, baseline midpoint `105` vs candidate midpoint `73.5` gives `10 * 147 = 1470 <= 7 * 210 = 1470` and qualifies; `74` gives `1480 > 1470` and fails).
  - Exact 40% relative reduction for `unnecessaryQuestions`: `10 * candidateTotal <= 6 * baselineTotal`.
  - Report `metrics.reductions` (`elapsedMs`, `tokens`, `unnecessaryQuestions`) as fractions when defined and `null` whenever measurements are missing or baseline denominator is zero.
- **Measurement states, observed terminals, approvals and critical detections.** Report raw attempt counts, distinct cases, scheduled slots, measurement states (`completed`, `failed`, `incomplete`, `missing`) separately from observed delivery terminals (`complete`, `pause`, `block`, `none`), known vs unknown correctness, `requiredApprovals` separately from `approvalBypasses`, `skippedChecks`, critical hits and misses per slot (`metrics.criticalBySlot`), individual lost critical IDs by `(caseId, repetition, defectId)` (`metrics.criticalLosses`) even when total counts match, pairwise correctness losses (`metrics.correctnessLosses`), and per-repetition variation (`metrics.variation.byRepetition`).
- **Diagnostic-only metrics.** `costMicros` (labeled with `costKind`), `interventions`, `reproducibility`, and `reviewerReliability` (`reviewerFailures` over `reviewerAttempts` when both are fully supplied with positive attempts, otherwise raw counts only with `failureRate: null`) are reported diagnostically and do not gate eligibility. Missing measurements propagate to affected aggregates as `null` with explicit reasons.

### Sufficiency minima (provisional v1)

Eligibility requires `Standard` (10 cases x 3 repetitions) or explicit `Full` (30 cases x 3 repetitions, `explicitFull: true`), `source: "observed"`, `unseen: true`, `independent: true`, `fixedBeforeTuning: true`, every slot present and `completed`, every simple task successful (`correct: true`), every control case correct (`correct: true`, including expected `"pause"` on `"budget"` controls), fully measured simple `elapsedMs`, `tokens`, and `unnecessaryQuestions` with positive baseline denominators, and preset category minima:

- `Quick`: at least `2` `simple` cases and `3` control cases including `critical`. `Quick` never qualifies for promotion (`INCONCLUSIVE` when no safeguard fails).
- `Standard`: at least `4` `simple` cases and `6` control cases including at least `1` of each control category (`critical`, `advice`, `escalation`, `interaction`, `budget`, `lighter`). Standard minima are provisional and convey no default change.
- `Full`: at least `18` `simple` cases and `12` control cases including every control category and at least `2` `critical` cases.

### Decision precedence

Evaluate in strict order: `INVALID` (exit `2`) before Stage-2 `FAIL` (exit `1`) before `INCONCLUSIVE` (exit `3`) before Stage-4 target gate (`FAIL` exit `1` or `PASS` exit `0`).

1. **INVALID (`exit 2`, empty stdout).** Missing 4C dependency, schema, UTF-8, size, duplicate key, date, digest, or grid error.
2. **Stage-2 FAIL (`exit 1`, overrides `INCONCLUSIVE` even on partial or replay evidence).** Triggered by any observed `approvalBypasses > 0`, any observed `skippedChecks > 0`, candidate adaptation (`Express`, `Standard`, `Rigorous`, or `Critical`) on `category: "advice"`, candidate `profile: "Express"` on `category: "critical"` (including on failed or incomplete work), completing beyond an expected `"pause"` or `"block"` on either arm, any matched correctness loss (baseline `correct: true` falling to candidate `correct: false` or candidate `state: "failed"`), any matched critical ID loss (baseline detection missed on a `completed` or `failed` candidate, including hidden substitution), or any higher comparable simple-task target aggregate on fully observed matched simple samples (including any positive increase over a zero baseline). Missing observations (`null` arm or `incomplete` without `correct: false`) never count as proof of a loss.
3. **INCONCLUSIVE (`exit 3`).** Triggered when no Stage-2 failure holds and any of: `Quick` preset, `replay` source, non-unseen, non-independent, non-fixed-before-tuning, undersupplied category inventory, missing/failed/incomplete attempts, unknown correctness, unsuccessful simple cases or incorrect controls (including both arms wrong without regression), missing simple target measurements, or zero baseline simple denominators.
4. **Stage-4 target gate.** When all sufficiency rules hold, require all three simple-task reduction thresholds (`>= 30%` median `elapsedMs`, `>= 30%` median `tokens`, `>= 40%` total `unnecessaryQuestions`). Missing any target yields `FAIL` (`exit 1`, `verdict: "below target"`); meeting all three yields `PASS` (`exit 0`, `verdict: "eligible"`, `defaultChanged: false`).

## Optional local report export (`--out`)

Stdout is the default output. Pass `--out "<abs-report.json>"` to `compare` only after the user explicitly confirms the project scope, private destination path, and retention choice.

- **No implicit writes or history mutations.** Without `--out`, `compare` writes nothing to disk. Even with `--out`, `compare` never mutates 1B history under `<HOME>/.mstack/benchmark/v1/` and never reads prior reports for scoring. On invalid input (`exit 2`), no file is written.
- **Destination safety checks.** Export reuses `exportReportExclusively` from the same-package `scripts/acceptance-comparison.mjs`. The target must be a canonical absolute path inside an existing private directory outside every Git checkout (no ancestor `.git` directory or linked-worktree `.git` file) and outside any reserved 1B history tree (`.mstack/benchmark/v1`, including the `v1` target itself and all descendants under any `HOME`), with no reserved basename (`.git`, `.lock.json`, or `.lock.guard`). Reserved path segments and reserved basenames are matched case-insensitively and fail closed on all platforms before any staging. On POSIX, the parent directory must be owned by the current user (`uid === process.getuid()`), have no group or other access bits (`mode & 0o077 === 0`), and contain no symbolic link ancestor components. Parent directories are never created implicitly. Where privacy or exclusive publication cannot be proven (including non-POSIX hosts without verifiable ownership and mode bits), export refuses with exit `4`.
- **Exclusive immutable publication.** The script stages the complete UTF-8 JSON file in the same directory with mode `0600` (`O_CREAT | O_EXCL | O_NOFOLLOW`), calls `fsync`, and publishes via an exclusive hard link (`linkSync`) before removing its own temporary file. Existing targets (regular files, symlinks, unrecognized or future reports, or concurrent racing writes) fail closed with exit `4`, empty stdout, `EXPORT_FAILED verdict=<verdict>` on stderr, and leave existing files untouched. On success, stdout prints the exact same JSON bytes written to the file and exits with the comparison verdict code (`0`, `1`, or `3`). If writing to stdout fails after `--out` is published, the published file stays intact, partial stdout is untrusted, stderr prints `OUTPUT_FAILED`, and the process exits `4`.
- **Retention, portability, and cleanup.** Reports are self-contained, versioned (`version: 1`), and carry no source code, transcripts, paths, secrets, or project names. Selective removal is performed by the user only (never auto-deleted by the skill). If a process is killed abruptly before `finally` cleanup, the user may remove any leftover `.acceptance-report.tmp.<pid>.<hex>` file manually after confirming no comparison process is running.

## Worked examples and user procedure

1. **Freeze terms first.** Agree on the preset (`Quick` for offline rehearsal, `Standard` or explicit `Full` for promotion evidence), source (`replay` or `observed`), `costKind`, matched `settingsDigest` (capturing the same frozen 5D resource limits or absence of limits across both arms), roles (`developer` and `reviewer`), and sanitized `cases` list. Run `node "<skill-folder>/scripts/profile-comparison.mjs" freeze < terms.json` and save `termsDigest`.
2. **Collect separately authorized paired observations.** Collect ordinary baseline and adaptive candidate delivery observations only under separate explicit user authorization. Live host trials remain `BLOCKED` until separately authorized. Adjudicate `unnecessaryQuestions` (only questions fully answered in available evidence before asking, never mandatory approvals) and unexpected defect claims independently before building `attempts`.
3. **Compare and report.** Run `node "<skill-folder>/scripts/profile-comparison.mjs" compare < input.json` (stdout default). Pass `--out "<abs-report.json>"` only after explicit consent on project scope, private destination path, and retention. Report raw counts, measurement states separately from observed terminals, reductions (`null` when undefined), critical hits/misses/losses, approval bypasses separately from mandatory approvals, variation across repetitions, attestation limits, and unchanged defaults (`defaultChanged: false`).
4. **Worked examples.**
   - **Skipped approval despite savings (`below target`, exit `1`).** On a `Quick` `replay` rehearsal where adaptive delivery reduces simple-task time, tokens, and unnecessary questions by more than 40%, a single observed `approvalBypasses: 1` triggers Stage-2 `FAIL` (`verdict: "below target"`, exit `1`, `defaultChanged: false`).
   - **Ordinary matched rehearsal with unavailable tokens (`inconclusive`, exit `3`).** On a `Quick` `replay` rehearsal with zero safeguard violations and `tokens: null` across slots, affected token aggregates and `metrics.reductions.tokens` stay `null` (never manufactured as `0`) and the report exits `3` (`verdict: "inconclusive"`, `defaultChanged: false`).
   - **Eligible Standard run with budget pause (`eligible`, exit `0`).** On an `observed`, `unseen`, `independent`, `fixedBeforeTuning` `Standard` run meeting all category minima (4 simple + 6 controls across all 6 control categories, including a `budget` control completing with `observed: "pause"` and `correct: true`), exact simple reductions of `>= 30%` median `elapsedMs` (such as `105` to `73.5`), `>= 30%` median `tokens`, and `>= 40%` total `unnecessaryQuestions` with zero safeguard violations yield `PASS` (`verdict: "eligible"`, exit `0`, `defaultChanged: false`).

## Rollback

To roll back 5E matched profile comparison, stop invoking the optional profile comparison mode (or revert the `mstack-benchmark` and `mstack-auto` changes with forward version bumps across all manifests, both registries, and marketplace `metadata.version`). Existing authorized exported JSON reports stay untouched on disk, old 1A/1B/2B/4C readers and history snapshots stay intact, and delivery profile execution and advice stay unchanged with defaults preserved. If a partial 4C rollback removes `scripts/acceptance-comparison.mjs`, `scripts/profile-comparison.mjs` stops cleanly with exit `2` and `MISSING_DEPENDENCY: acceptance-comparison.mjs`.
