# Adjudication and scoring reference

This document defines how to adjudicate supplied reviews and run the standalone scorer. The scorer reads only the selected built-in reference and the supplied JSON file. It executes no case code, calls no model and makes no network request.

## Invoking the scorer

Run both commands from the skill folder. Pass one value for each required flag: `--case`, `--reviews` and `--format`.

Markdown report for the packaged example:

```bash
node scripts/score.mjs --case 01-boundary-conditions --reviews examples/reviews.json --format markdown
```

JSON report for the packaged example:

```bash
node scripts/score.mjs --case 01-boundary-conditions --reviews examples/reviews.json --format json
```

Built-in case IDs resolve from the installed skill folder by allowlist: `01-boundary-conditions`, `02-data-consistency`, `03-async-ordering`, `04-api-compatibility` and `05-clean-control`. The `--reviews` path resolves relative to the caller's working directory.

## Exit codes

- Exit 0 means the submission is valid and `status` is `complete`.
- Exit 1 means the submission is valid and `status` is `partial` or `failed`. The full report prints to stdout.
- Exit 2 means the command arguments, files, JSON syntax, schema version or input contract failed validation, or an unexpected runtime error occurred. A diagnostic prints to stderr and stdout stays empty.

## Adjudicating raw review prose

When the user supplies raw prose instead of structured JSON, never rewrite the user's source file. Prepare a structured JSON file in authorized temporary storage, confirm new judgments with the user, run the scorer and discard the temporary file afterward.

1. Extract every original finding from each reviewer and keep the reviewer ID, finding ID and case identity intact.
2. Split compound findings into one atomic claim per row so each finding row maps to one behavior.
3. Link equivalent claims across rows and reviewers with the same `claimId`. Keep distinct finding `id` values for repeated rows from the same reviewer.
4. Compare each claim's reported trigger and observed behavior against the case's `reference.json`, resolved by case origin per `references/execution.md`. Never infer a match from line overlap alone.
5. Propose `matched` with the target `defectId` and a short behavioral reason when the trigger and effect match a reference defect.
6. Leave unexpected or disputed claims as `pending` until confirmed. Never silently mark an unmatched finding `false`.
7. Present proposed matches and any proposed `false` classifications to the user and wait for explicit confirmation before scoring newly inferred judgments.
8. Record any reviewer that did not return a review as `status: "failed"` with a nonblank `reason` and empty `findings`. Never treat a failed reviewer as an empty completed review.

Ready structured JSON submissions that already carry confirmed dispositions score directly without a confirmation step.

## Input contract (version 1)

A submission must match the reference `schemaVersion: 1`, `caseId` and `caseVersion: 1`.

- `expectedReviewers` holds one to three distinct ASCII IDs matching `^[A-Za-z0-9_-]+$`.
- `reviewers` holds one entry per expected reviewer, with no missing, duplicate or unexpected reviewers.
- A `completed` reviewer provides a `findings` array (possibly empty) and omits `reason`.
- A `failed` reviewer provides a nonblank `reason` and an empty `findings` array.
- Each finding holds `{id, claimId, disposition}` plus `defectId` only when `disposition` is `"matched"`.
- Allowed `disposition` values are the lowercase strings `"matched"`, `"false"` and `"pending"`.
- Every row sharing one `claimId` across the submission must agree on `disposition` and, when matched, on `defectId`. Any conflict fails validation with exit 2.

## Scoring and status rules

1. If all expected reviewers have `status: "failed"`, run status is `failed` (exit 1). `team`, `uniqueByReviewer` and `duplicates` are `null`.
2. If any reviewer failed or any finding has `disposition: "pending"`, run status is `partial` (exit 1). Fully adjudicated completed reviewers still receive individual metrics. Reviewers with pending findings appear with output `status: "pending"` and their observed resolved IDs. `team` retains observed `confirmedIds` and `falseClaimIds` while withholding `missedIds`, `tp`, `fp`, `fn`, all `rates`, `uniqueByReviewer` and `duplicates` as `null`.
3. Only when every expected reviewer completed with zero pending findings is run status `complete` (exit 0). Each confirmed defect counts once at each scope, each false claim counts once at each scope, `uniqueByReviewer` credits defects found by one reviewer only, and `duplicates` counts matched rows beyond the first per defect.
4. Zero denominators produce `null` in JSON and `N/A` in Markdown. JSON keeps full numeric ratios and Markdown prints percentages to two decimal places.
5. For `05-clean-control` (zero planted defects), `cleanControl` follows P7. Complete runs are eligible. Partial runs are eligible only when `team.falseClaimIds` contains at least one confirmed false alert. All-failed runs and partial runs with no confirmed false alert are excluded (`eligible: 0`, `rate: null`, Markdown `N/A` with an exclusion explanation).
6. For opt-in `factor: "review mode"` matched comparisons (`references/execution.md`), the 2B gate evaluates team distinct `confirmedIds` once per case and repetition and tracks critical defect losses by identity across repetitions. Only initial reviewer reports are measured; standalone supplied-review scoring (`scripts/score.mjs`) remains unchanged.
7. For opt-in manual preparation of controlled team evidence at reporting time (recorded only after separate explicit record approval under installed `mstack-best-model-for` by name; never read or write across packages), count distinct confirmed findings once at team level and never credit `uniqueByReviewer`, shared, or `duplicates` diagnostic counts as individual model gain. A diagnostic solo contribution is not an independent solo trial, and never transfer team outcomes to solo scores or individual member credit. Exclude `factor: "review mode"` runs, keep replay synthetic and reject replay for empirical evidence, perform no silent relabeling (including `general` to `reviewer`), withhold eligibility for missing or partial results, disclose blockers rather than drop failures, and recognize that real verified failed or rejected outcomes remain evidence.
