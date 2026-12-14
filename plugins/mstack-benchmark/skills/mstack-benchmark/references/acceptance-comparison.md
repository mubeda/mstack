# Matched acceptance comparison (4C)

This reference defines the opt-in offline comparison procedure for `mstack-benchmark` comparing supplied developer checks alone (baseline) against the same developer checks plus independent acceptance evaluation (candidate) on matched planted defects and clean controls.

## Scope and trust limits

- This mode runs locally using Node.js built-ins and `scripts/acceptance-comparison.mjs`. It launches no reviewer, developer, or designer clients, requires no helper skills, makes no network calls, and never mutates 1B benchmark history under `<HOME>/.mstack/benchmark/v1/`.
- User-supplied attestations (`unseen`, `independent`, `fixedBeforeTuning`) are unverifiable by the script. Every verdict discloses this limit.
- Built-in case ID and digest matching checks `cases/` and `historical/` (`digest` and `reviewDigest` from `scripts/case-pack.mjs`) when `unseen` is `true`, and detects exact reuse only.
- Tuning evidence never qualifies for promotion.
- Defaults never change automatically. A passing `eligible` verdict requires separate explicit user approval before changing any default.
- Never include source code, prompts, raw transcripts, file paths, commands, secrets, or project names inside frozen terms or comparison observations.

## CLI commands and exit codes

Run the quoted installed script from your working directory so workspace-relative `terms.json` and `input.json` resolve directly, reading one UTF-8 JSON object from stdin (maximum 8 MiB):

```bash
node "<skill-folder>/scripts/acceptance-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/acceptance-comparison.mjs" compare < input.json
node "<skill-folder>/scripts/acceptance-comparison.mjs" compare --out "<abs-report.json>" < input.json
```

Exit codes:

- `0`: On `freeze`, exit `0` means validated terms only (`termsDigest`, `terms`, and `slotsPerArm`). On `compare`, exit `0` means `PASS` (`verdict: "eligible"`).
- `1`: On `compare`, `FAIL` (`verdict: "below target"`).
- `2`: `INVALID` on `freeze` or `compare` (schema, UTF-8, size, duplicate key, date, digest, or grid error; empty stdout, generic stderr with no echoed data).
- `3`: On `compare`, `INCONCLUSIVE` (`verdict: "inconclusive"`).
- `4`: Output or export failure (never a verdict code). On `compare --out` export failure, stdout is empty and stderr prints `EXPORT_FAILED verdict=<verdict>`. On a `freeze` or `compare` stdout write error, stderr prints a single generic `OUTPUT_FAILED` line with no stack trace (a failed stderr write does not change exit `4`), partial stdout is untrusted, and an already published `--out` file stays intact.

## Frozen terms schema (`freeze`)

Freeze terms before collecting observations. `freeze` accepts one closed JSON object with exact keys:

- `version`: literal integer `1`.
- `date`: real calendar date `YYYY-MM-DD`, not later than UTC today.
- `preset`: `"Quick"` (5 cases, 1 repetition), `"Standard"` (10 cases, 3 repetitions), or `"Full"` (30 cases, 3 repetitions).
- `explicitFull`: `true` only when `preset` is `"Full"`, `false` otherwise.
- `source`: `"observed"` or `"replay"`.
- `unseen`, `independent`, `fixedBeforeTuning`: boolean attestations.
- `settingsDigest`: 64-character lowercase SHA-256 hex digest of matched environment, budget, roles, difficulty, and controls.
- `developer`, `designer`: each `{ vendor, model, effort, skillVersion }` using safe ASCII labels (`[A-Za-z0-9._-]`, 1 to 128 characters, no `..`).
- `cases`: ordered array matching `PRESETS[preset].cases`, requiring at least one clean case (`defects: []`) and at least one planted case (`defects.length > 0`). Each case has exact keys `{ id, caseDigest, defectVersion, scenarios, defects }`, with unique `id` and `caseDigest`, 1 to 128 unique canonical `Rn-Sm` scenario IDs, and 0 to 128 unique `{ id, critical }` defects.

`freeze` outputs `{ termsDigest, terms, slotsPerArm }` where `termsDigest` is the canonical SHA-256 over the fixed v1 policy and normalized terms using `schedule.mjs` `canonicalJson`.

## Attempt grid and adjudication mapping (`compare`)

`compare` accepts one closed JSON object `{ terms, termsDigest, attempts }`.

- `termsDigest` must match the recomputed digest of `terms`.
- `attempts` is a subset of the frozen `caseId` by `repetition` grid (1-based `repetition`), with unique `(caseId, repetition)`, matching `termsDigest`, matching `defectVersion`, and unique lowercase SHA-256 `attemptDigest` identifying the shared developer submission and trial.
- Both `baseline` and `candidate` share the same `attemptDigest` by construction. Each arm is `null` (missing) or `{ state, accounted, detected, falseFindings, addedObligations, unsupportedPasses, tokens, elapsedMs }`.
- `state` is `"completed"`, `"failed"`, or `"incomplete"`. Completed arms must account for every scenario ID in `case.scenarios`; failed or incomplete arms must account for a subset.
- `detected` lists only confirmed known defect IDs from `case.defects` (duplicates collapse). Unknown claims require independent adjudication before input.
- Counts (`falseFindings`, `addedObligations`, `unsupportedPasses`) and nullable `tokens` and `elapsedMs` are nonnegative safe integers up to `1000000000`.

### Mapping 4B evaluation outcomes to 4C observations

- **4B `match`.** No defect detection (does not enter `detected`).
- **4B valid semantic `mismatch`.** Counts in `detected` only after independent adjudication confirms it matches a known planted defect ID.
- **4B `invented` obligation.** A rejected invented rule or a resolved format-only difference is not an added obligation. Count an unapproved requirement in `addedObligations` only when it is actually enforced or accepted.
- **4B `ambiguous` or `missing` pair.** Unresolved ambiguity or a missing pair makes the arm `incomplete`, never a fresh success.
- **Unsupported pass.** Count any verification claim without fresh valid evidence in `unsupportedPasses`.

## Scoring formulae, sufficiency floors and decision precedence

All eligibility thresholds use exact integer inclusive comparisons (`BigInt`) and finite arithmetic. Undefined ratios are `null`, never percentages.

### Core metrics

- **Detection hits and opportunities.** Pool confirmed distinct planted defect hits per `(caseId, repetition)` over total known defect opportunities across the frozen grid. Missing, failed, incomplete, or `null` candidate arms count as misses (`0` hits) for candidate detection, never as demonstrated losses. Missing, failed, incomplete, or `null` baseline arms never count as baseline misses: known opportunities stay reported separately, baseline detection becomes `null`, and `relativeGain` becomes `null`.
- **Relative detection gain.** Defined only when every baseline slot is `completed` and `baseline.hits > 0`: `(candidate.hits - baseline.hits) / baseline.hits`. Exact 30% inclusive qualification check: `10 * candidate.hits >= 13 * baseline.hits` (for example, `10` to `13` qualifies at `30%`, while `10` to `12` falls short at `20%`).
- **Demonstrated losses.** Counted only on jointly `completed` pairs where `baseline` detected a known defect ID and `candidate` did not, preserving every `(case, repetition, defect)` identity. A completed candidate missing a baseline critical hit is a demonstrated critical loss (`metrics.criticalLosses`), including swaps where candidate detects a different critical defect. Completed noncritical losses (`metrics.nonCriticalLosses`) are listed in the report and do not independently gate a `>= 30%` net gain.
- **Clean-control false-positive rate.** Unique clean control cases with any `falseFindings > 0` across all repetitions divided by total unique clean control cases (`cleanAlerts / cleanControls`). Exact 5% inclusive limit: `20 * candidate.cleanAlerts <= cleanControls` (for example, `1` of `20` equals `5%` and passes, `1` of `19` exceeds `5%` and fails, and a single alerted clean case fails `Standard`). Inherited alerts present in both arms still count against the candidate. Raw false findings are also reported separately for both arms.
- **Efficiency and variation.** Report per-arm totals, medians, paired ratios, and overhead for `tokens` and `elapsedMs`, plus per-repetition variation (`metrics.variation.byRepetition`) and state counts (`completed`, `failed`, `incomplete`, `missing`). Missing measurements produce `null` for affected aggregates with explicit reasons. Unsupplied cost, intervention count, and reproducibility are reported as `unavailable`. There is no overhead cap in 4C.

### Sufficiency floors (v1)

Eligibility requires `Standard` (10 cases x 3 repetitions) or explicit `Full` (30 cases x 3 repetitions, `explicitFull: true`), `source: "observed"`, `unseen: true`, `independent: true`, `fixedBeforeTuning: true`, every slot `completed` in both arms, zero baseline breaches, and all of the following floors:

1. At least `5` distinct planted cases.
2. At least `5` distinct planted cases detected by `baseline` (with `baseline.hits > 0`).
3. At least `1` clean control case.
4. At least `1` critical reference defect.
5. Fully measured `tokens` and `elapsedMs` across every scheduled slot in both arms with positive baseline totals and positive baseline medians.

### Decision precedence

Evaluate in strict order: `INVALID` (exit `2`) before `FAIL` (exit `1`) before `INCONCLUSIVE` (exit `3`) before `PASS` (exit `0`).

1. **INVALID (`exit 2`, empty stdout).** Schema, UTF-8, size, duplicate key, date, digest, or grid error.
2. **FAIL (`exit 1`, `status: "FAIL"`, `verdict: "below target"`, overrides INCONCLUSIVE).** Triggered by any of: fewer aggregate candidate hits than baseline across jointly completed planted pairs, any demonstrated critical loss on a jointly completed pair, any candidate `addedObligations > 0`, any candidate `unsupportedPasses > 0`, or candidate clean-control alert rate `> 5%` (`20 * cleanAlerts > cleanControls`, including inherited alerts).
3. **INCONCLUSIVE (`exit 3`, `status: "INCONCLUSIVE"`, `verdict: "inconclusive"`).** Triggered when no stage-2 failure holds and any of: `Quick` preset, `replay` source, non-unseen, non-independent, non-fixed-before-tuning, any incomplete/failed/missing slot in either arm, any baseline `addedObligations > 0` or `unsupportedPasses > 0`, zero or unknown baseline detections, or any v1 sufficiency floor unmet.
4. **Sufficient-evidence gain gate.** When all sufficiency floors hold, require `10 * candidate.hits >= 13 * baseline.hits`. Below `30%` yields `FAIL` (`exit 1`, `verdict: "below target"`); at or above `30%` yields `PASS` (`exit 0`, `verdict: "eligible"`, `defaultChanged: false`).

### Worked examples

- **Eligible Standard run (`10` to `13`).** Observed, unseen, independent, fixed-before-tuning `Standard` run with 9 planted cases (including 1 critical defect) and 1 clean control across 3 repetitions, all 30 pairs completed with positive measured tokens and elapsed times, 0 clean alerts, 0 critical losses, 0 added obligations or unsupported passes, `baseline.hits = 10` across 5+ distinct cases, `candidate.hits = 13` (`relativeGain = 0.3`). Result: `PASS`, `verdict: "eligible"`, exit `0`, `defaultChanged: false`.
- **Fabricated obligation overrides gain (`below target`).** Even on a `Quick` `replay` rehearsal where candidate increases detections from `2` to `4`, one enforced unapproved sorting rule (`candidate.addedObligations = 1`) triggers stage-2 `FAIL`, `verdict: "below target"`, exit `1`.
- **Unobserved candidate gap on critical hit (`inconclusive`).** If baseline detects a critical defect on repetition 1 and the candidate arm is `failed`, `incomplete`, or `null` on that slot, the gap counts as a candidate miss (not a demonstrated critical loss) and yields `INCONCLUSIVE`, exit `3` (never `PASS`).

## Optional local report export (`--out`)

Stdout is the default output. Pass `--out <abs-report.json>` to `compare` only after the user explicitly confirms the project scope, private destination path, and retention choice.

- **No implicit writes or history mutations.** Without `--out`, `compare` writes nothing to disk. Even with `--out`, `compare` never mutates 1B history under `<HOME>/.mstack/benchmark/v1/` and never reads prior reports for scoring. On invalid input (`exit 2`), no file is written.
- **Destination safety checks.** The target must be a canonical absolute path inside an existing private directory outside every Git checkout (no ancestor `.git` entry) and outside any reserved 1B history tree (`.mstack/benchmark/v1`, including the `v1` target itself and all descendants under any `HOME`), with no reserved basename (`.git`, `.lock.json`, or `.lock.guard`). Reserved path segments and reserved basenames are matched case-insensitively and fail closed on all platforms before any staging. On POSIX, the parent directory must be owned by the current user (`uid === process.getuid()`), have no group or other access bits (`mode & 0o077 === 0`), and contain no symbolic link ancestor components. Parent directories are never created implicitly. Where privacy or exclusive publication cannot be proven (including non-POSIX hosts without verifiable ownership and mode bits), export refuses with exit `4`.
- **Exclusive immutable publication.** The script stages the complete UTF-8 JSON file in the same directory with mode `0600` (`O_CREAT | O_EXCL | O_NOFOLLOW`), calls `fsync`, and publishes via an exclusive hard link (`linkSync`) before removing its own temporary file. Existing targets (regular files, symlinks, unknown future formats, or concurrent racing writes) fail closed with exit `4`, empty stdout, verdict plus generic diagnostic on stderr, and leave existing files untouched. On success, stdout prints the exact same JSON bytes written to the file and exits with the comparison verdict code (`0`, `1`, or `3`). If writing to stdout fails after `--out` is published, the published file stays intact, partial stdout is untrusted, stderr prints `OUTPUT_FAILED`, and the process exits `4`.
- **Retention, portability, and cleanup.** Reports are self-contained, versioned (`version: 1`), and carry no source code, transcripts, paths, secrets, or project names. Selective removal is performed by the user only (never auto-deleted by the skill). If a process is killed abruptly before `finally` cleanup, the user may remove any leftover `.acceptance-report.tmp.<pid>.<hex>` file manually after confirming no comparison process is running.

## User procedure

1. **Freeze terms first.** Agree on the preset (`Quick` for rehearsal, `Standard` or explicit `Full` for promotion evidence), source (`replay` or `observed`), matched settings digest, roles (`developer` and `designer`), and sanitized case list (at least one clean case and one planted case, keeping unseen cases out of tuning and distinct from bundled cases). Run `node "<skill-folder>/scripts/acceptance-comparison.mjs" freeze < terms.json` and save the returned `termsDigest`.
2. **Collect separately authorized same-attempt observations.** Collect baseline (developer checks alone) and candidate (the same developer checks plus independent acceptance evaluation) observations only on the same developer submission (`attemptDigest`) per `(caseId, repetition)` slot, with separate explicit user authorization for any live development or acceptance runs. Live trials remain `BLOCKED` until separately authorized. Never launch external clients or fabricate missing evidence from this skill.
3. **Adjudicate disputes against approved scope.** Classify every 4B observation against the approved specification before building `attempts`: 4B `match` is no detection; valid semantic `mismatch` counts in `detected` only after independent adjudication confirms a known planted defect ID; rejected invented rules and resolved format differences do not enter `addedObligations` (count only unapproved requirements actually enforced or accepted); unresolved ambiguity or a missing pair makes the arm `incomplete`; verification claims without fresh valid evidence enter `unsupportedPasses`.
4. **Compare and report.** Run `node "<skill-folder>/scripts/acceptance-comparison.mjs" compare < input.json` (stdout default). Pass `--out "<abs-report.json>"` only after explicit user consent on project scope, private destination path, and retention. Report the verdict (`eligible`, `below target`, or `inconclusive`), raw counts, detection rates, relative gain (`null` when undefined), missed and lost defects, clean-control alerts, token and time overhead, variation across repetitions, attestation limits, and unchanged defaults.

## Rollback

To roll back 4C matched acceptance comparison, disable or stop invoking the optional acceptance comparison mode (or revert the `mstack-benchmark` and `mstack-auto` changes with forward version bumps across all manifests, both registries, and marketplace `metadata.version`). Existing exported JSON reports stay untouched on disk, old 1A/1B/2B readers and history snapshots stay intact, and independent acceptance stays experimental with defaults unchanged.
