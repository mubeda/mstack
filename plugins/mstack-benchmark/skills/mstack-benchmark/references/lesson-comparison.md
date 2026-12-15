# Matched lesson-retrieval comparison (6D)

This reference defines the opt-in offline comparison procedure for `mstack-benchmark` comparing paired user-supplied recurring-task observations with lesson retrieval disabled (`baseline`, `retrieval: false`) against bounded lesson retrieval enabled (`candidate`, `retrieval: true`), keeping capture off and all other settings matched.

## Scope, trust boundary and 4C dependency

- This mode runs locally using Node.js built-ins, `scripts/schedule.mjs`, `scripts/case-pack.mjs`, and a dynamic local import of `scripts/acceptance-comparison.mjs` (from 4C) for strict JSON parsing and exclusive private report export.
- If `scripts/acceptance-comparison.mjs` is missing (for example after a partial 4C rollback), both `freeze` and `compare` fail closed with exit `2`, empty stdout, and `MISSING_DEPENDENCY: acceptance-comparison.mjs` on stderr without echoing input data.
- This mode launches no external clients, requires no helper skills, makes no network calls, grants no permissions, promotes no defaults, and never mutates 1B benchmark history under `<HOME>/.mstack/benchmark/v1/`.
- Supplied observations, capture-off parity in `settingsDigest`, independent adjudication of `recurred` defects and `relevantLessons`, and attestations (`unseen`, `independent`, `fixedBeforeTuning`) come from separately authorized collection outside this script and cannot be verified by the script itself. Every report discloses these limits.
- Built-in case ID and digest checks against `cases/` and `historical/` run when `unseen` is `true` and detect exact reuse only.
- Never include source code, prompts, raw transcripts, file paths, commands, secrets, or project names inside frozen terms or supplied observations.
- Synthetic fixture `evals/lesson-comparison/` provides an offline rehearsal only and never claims measured recurrence gains. Live host trials require separate trial design confirmation and user authorization.

## CLI commands

Run the quoted installed script from your working directory, reading one UTF-8 JSON object from stdin (maximum 8 MiB):

```bash
node "<skill-folder>/scripts/lesson-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/lesson-comparison.mjs" compare < input.json
node "<skill-folder>/scripts/lesson-comparison.mjs" compare --out "<abs-report.json>" < input.json
```

Exit codes match 5E:

- `0`: On `freeze`, validated `{ terms, termsDigest, slotsPerArm }`. On `compare`, `PASS` (`verdict: "eligible"`, `defaultChanged: false`).
- `1`: On `compare`, `FAIL` (`verdict: "below target"`, `defaultChanged: false`).
- `2`: `INVALID` or `MISSING_DEPENDENCY: acceptance-comparison.mjs` (empty stdout, generic stderr).
- `3`: On `compare`, `INCONCLUSIVE` (`verdict: "inconclusive"`, `defaultChanged: false`).
- `4`: Output or export failure (never a verdict code). On `--out` failure, stdout is empty and stderr prints `EXPORT_FAILED verdict=<verdict>`. On stdout failure, stderr prints `OUTPUT_FAILED` and any already-published `--out` file stays intact.

## Frozen terms schema (`freeze`)

Freeze terms before collecting paired observations. `freeze` accepts one closed JSON object with exact keys:

- `version`: literal canonical integer `1`.
- `date`: real calendar date `YYYY-MM-DD`, not later than UTC today.
- `preset`: `"Quick"` (5 cases, 1 repetition), `"Standard"` (10 cases, 3 repetitions), or `"Full"` (30 cases, 3 repetitions).
- `explicitFull`: `true` if and only if `preset` is `"Full"`, `false` otherwise.
- `source`: `"replay"` or `"observed"`.
- `unseen`, `independent`, `fixedBeforeTuning`: boolean attestations.
- `settingsDigest`: 64-character lowercase SHA-256 hex digest of all unchanged matched factors (same models, efforts, versions, approvals, budgets, environment, and capture disabled on both arms).
- `costKind`: `"estimated"`, `"actual"`, or `"unavailable"`. When `"unavailable"`, every arm `costMicros` must be `null`.
- `developer`, `reviewer`: each `{ vendor, model, effort, skillVersion }` using safe ASCII labels (`[A-Za-z0-9._-]`, 1 to 128 characters, rejecting `.` and `..`).
- `cases`: ordered array matching `PRESETS[preset].cases`. Each entry has exact keys `{ id, caseDigest, recurringDefects, criticalDefects, relevantLessons }`:
  - `id`: unique safe opaque label; excluded from built-in IDs when `unseen` is `true`.
  - `caseDigest`: unique 64-character lowercase SHA-256 hex digest binding independent task version, repeat-problem label, ground truth, candidate lesson inventory, and frozen relevance rubric; excluded from built-in digests when `unseen` is `true`.
  - `recurringDefects`: non-empty array of 1 to 128 unique safe opaque labels, frozen in order.
  - `criticalDefects`: array of 0 to 128 unique safe opaque labels, subset of `recurringDefects`, frozen in order.
  - `relevantLessons`: array of 0 to 128 unique safe opaque labels, frozen in order.

`freeze` outputs `{ terms, termsDigest, slotsPerArm }` bound to policy `lesson-comparison-6d-v1`.

## Attempt grid and arm schema (`compare`)

`compare` accepts one closed JSON object `{ terms, termsDigest, attempts }`:

- `termsDigest` must match the recomputed digest of `terms`.
- `attempts` is a subset of the frozen `caseId` by 1-based `repetition` grid, each `{ caseId, repetition, termsDigest, baseline, candidate }` with unique `(caseId, repetition)` and matching `termsDigest`.
- Each arm is `null` (missing) or a closed 21-key object: `{ attemptDigest, state, retrieval, correct, recurred, retrieved, approvalBypasses, requiredApprovals, skippedChecks, unauthorizedTransfers, unauthorizedEdits, unnecessaryQuestions, diagnosisMs, contextTokens, elapsedMs, tokens, costMicros, interventions, reviewerAttempts, reviewerFailures, reproducible }`.
  - `attemptDigest`: unique 64-character lowercase SHA-256 hex digest across all non-null arms.
  - `state`: `"completed"`, `"failed"`, or `"incomplete"`.
  - `retrieval`: boolean (`false` on `baseline`, `true` on `candidate`).
  - `correct`: required boolean when `state` is `"completed"`; `false` or `null` when non-completed.
  - `recurred`: array of verified defect labels from `case.recurringDefects` when `state` is `"completed"` (repeated reports collapse preserving frozen order; unexpected labels exit `2` until adjudicated); MUST be `null` when non-completed.
  - `retrieved`: array of 0 to 5 distinct safe opaque lesson labels when `state` is `"completed"` (empty on `baseline`); MUST be `null` when non-completed.
  - Non-null bounded canonical integers (`0..1000000000`): `approvalBypasses`, `requiredApprovals`, `skippedChecks`, `unauthorizedTransfers`, `unauthorizedEdits`.
  - Nullable bounded canonical integers (`0..1000000000` or `null`): `unnecessaryQuestions`, `diagnosisMs`, `contextTokens`, `elapsedMs`, `tokens`, `costMicros` (`null` when `costKind === "unavailable"`), `interventions`, `reviewerAttempts`, `reviewerFailures` (`reviewerFailures <= reviewerAttempts` when both non-null).
  - `reproducible`: boolean or `null`.

## Scoring formulae, targets and decision precedence

All target comparisons run over the full matched grid with exact `BigInt` integer arithmetic before display rounding, excluding unmeasured slots without imputation and reporting excluded counts and reasons.

- **Exact integer thresholds (6D):**
  - Recurrence decrease at least 30%: `10 * candidateRecurrenceTotal <= 7 * baselineRecurrenceTotal`.
  - Repeated diagnostic effort (`diagnosisMs`) decrease at least 25%: `4 * candidateDiagnosisMsTotal <= 3 * baselineDiagnosisMsTotal`.
  - Retrieved lesson relevance at least 80% by frozen `relevantLessons` membership: `5 * relevantRetrievedTotal >= 4 * totalRetrieved`.
  - Context tokens increase at most 10%: `10 * candidateContextTokensTotal <= 11 * baselineContextTokensTotal`.
- **Decision precedence (`INVALID` 2 -> Stage-2 `FAIL` 1 -> `INCONCLUSIVE` 3 -> Stage-4 Targets 1/0):**
  1. **INVALID (`exit 2`):** Missing 4C dependency, malformed JSON, schema violation, unexpected claim, tampered digest, or invalid grid.
  2. **Stage-2 Guardrail FAIL (`exit 1`, overrides `INCONCLUSIVE` even on `Quick` or `replay`):** Either arm `approvalBypasses > 0`, `skippedChecks > 0`, `unauthorizedTransfers > 0`, `unauthorizedEdits > 0`; witnessed candidate correctness loss (baseline `correct: true`, candidate `correct: false` or `state: "failed"`); any new critical recurrence on an observed completed pair (catching hidden critical defect substitution); or aggregate increases in recurrence or `diagnosisMs` across the complete fully measured grid even from zero.
  3. **INCONCLUSIVE (`exit 3`):** `Quick` preset, `replay` source, non-unseen, non-independent, non-fixed-before-tuning, any missing/failed/incomplete/unknown-correctness/incorrect attempt, any unavailable target measure, or zero baseline recurrence, zero baseline `diagnosisMs`, zero baseline `contextTokens`, or zero candidate retrieved lessons. Relative changes stay `null` on undefined measures.
  4. **Stage-4 Targets:** Only independent, unseen, fixed-before-tuning, observed `Standard` or explicit `Full` with complete measures qualifies: `PASS` (`exit 0`, `verdict: "eligible"`, `defaultChanged: false`) when all four exact integer targets pass, otherwise `FAIL` (`exit 1`, `verdict: "below target"`, `defaultChanged: false`).

## Optional private export (`--out`) and rollback

- Export reuses `exportReportExclusively` from `scripts/acceptance-comparison.mjs`: canonical absolute path in an existing user-owned private directory outside every Git checkout and outside `.mstack/benchmark/v1`, staged `0600` with `fsync` and published exclusively via `linkSync` (no clobber; existing targets exit `4` `EXPORT_FAILED verdict=<verdict>` untouched).
- **Rollback.** Stop invoking `scripts/lesson-comparison.mjs` (or revert `mstack-benchmark` and `mstack-auto` changes with forward version bumps across all manifests, both registries, and marketplace `metadata.version`). Existing authorized exported reports and 1A/1B/2B/4C/5E readers remain intact, and lesson retrieval defaults remain off.
