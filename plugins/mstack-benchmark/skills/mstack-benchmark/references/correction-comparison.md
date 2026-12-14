# Matched correction comparison (increment 7C)

This reference defines the opt-in offline CLI `scripts/correction-comparison.mjs` in `mstack-benchmark` for freezing pre-development regression evidence and independent held-out cases, binding an authorized candidate snapshot before trials, and comparing matched before-and-after assertions with bound independent review.

## Scope, dependencies, and trust limits

- Runs locally with Node.js 18+ built-ins plus guarded dynamic local imports of `scripts/acceptance-comparison.mjs` (`parseStrictJson`) and `scripts/schedule.mjs` (`canonicalJson`, `sha256Hex`). If either shipped dependency is missing or unusable, every command fails closed with exit `3` (`blocked`) and empty stdout.
- Strictly read-only: performs no CLI file writes, no installs, no external client calls, no network access, and no mutations to 1B benchmark history under `<HOME>/.mstack/benchmark/v1/`.
- Never echoes evidence, file paths, or raw error stacks on stdout or stderr. Every failure writes only a fixed single-line diagnostic to stderr with empty stdout.
- Trust limits: `scripts/correction-comparison.mjs` proves structural validity and digest consistency only. Because 7B receipts carry no timestamps, time and provenance (`check.attestedAt`, `check.reviewer`, substantive distinctness of the nine held-out cases, concealment from writers, and independent pre-development retention of `caseSetDigest`) are caller-attested and verified by the user or an independent custodian outside the CLI.
- Never treat fixture values as real approvals, real provenance, or real measured evidence.

## Conditions digest, matching method, and custodian verification

- **Matched `conditions` digest.** Compute `conditions` as the 64-lowercase-hex SHA-256 digest of the exact canonical record capturing host, model, effort, and environment settings held identical across every baseline and candidate trial. Changing any setting changes `conditions`, which `compare` rejects with exit `2`.
- **Matching `method`.** Set `method` to canonical integer `1` (isolated subagent), `2` (fresh-session command), or `3` (user-run fresh prompt), matching the 7B isolated trial method frozen before development and kept identical across every baseline and candidate cell.

### Custodian verification steps for real runs

The independent custodian follows these ordered steps to verify all 7B receipts for real comparisons without weakening eligibility, separate user consent, or independent handling:

1. **Enforce role separation, separate consent, and concealment.** If the coordinator writes code, a separate independent custodian must run trial verification and comparison, because a writer or writer coordinator must never act as custodian or see held-out material. The coordinator keeps held-outs concealed from every writer and never accepts trial verification from a writer. Confirm separate user authorization and keep eligibility and independent handling intact. Run all custodian work privately outside every developer checkout and copy, concealing held-out prompts, scaffolds, expected outcomes, graders, and per-case grades from any writer or writer coordinator.
2. **Freeze cases before development, bind the candidate before trials, and confirm Standard counts.** Run `mstack-benchmark` `freeze` privately before development to retain `caseSetDigest`, and run `mstack-benchmark` `bind` privately after authorized candidate development and before trials to retain the single comparison-level 7C `termsDigest` (`mstack-correction-7c-v1`). Confirm the Standard layout of 60 trial cells (30 baseline cells and 30 candidate cells across 10 cases and 3 repetitions, consisting of 6 original cells and 54 held-out cells). A 7B `termsDigest` (`mstack-regression-7b-v1`) hashes one case and one snapshot, so those 60 cells span 20 distinct case-and-snapshot 7B `termsDigest` values (distinct from the comparison-level 7C `termsDigest`), and only the 3 fresh baseline cells for `cases[0]` match the original `proof` digest.
3. **Run privacy scan, user approval, double 7B freeze, and bound-value confirmation for all 20 pairs before trials.** Before any approved trial starts, check all 20 case and snapshot pairs (`frozen.baseline` for `before` cells, `candidate` for `after` cells). For each case and snapshot pair, complete these actions in order before its trials run:
   1. Run separately installed `mstack-skill-creator` `scan-private.mjs` on the real case directory and require exit `0`.
   2. After that first successful scan, have a user outside every writer context manually review sanitization.
   3. Obtain that user's explicit approval of the exact full case (prompt, scaffold, supporting files, and graders), target snapshot, and permissions before that pair's first freeze. Block on a role conflict or missing consent.
   4. Run `mstack-skill-creator` `freeze` on that real case directory and real snapshot directory. The `freeze` consent flags (`authorized`, `sanitized`, `reviewed`) only record prior approval and do not replace it.
   5. Immediately repeat both `scan-private.mjs` and `freeze`. The approval covers the exact case and snapshot contents checked at both freezes. Any change requires a fresh review and approval, or the run stops.

   Stop before any trial runs if any check below fails:
   - Both privacy scans exit `0`.
   - Both `freeze` runs emit identical `terms.caseDigest`, `terms.snapshotDigest`, and 7B `termsDigest`.
   - `terms.caseDigest` equals `frozen.cases[i].caseDigest`.
   - `terms.snapshotDigest` equals `frozen.baseline` for `before` cells and equals `candidate` for `after` cells (never the opposite snapshot).
   - `terms.skill` equals `frozen.skill`, `terms.assertions` equals `frozen.cases[i].assertions`, and `terms.contract` equals `frozen.cases[i].contract` as bound by the 7B `termsDigest` (compare exact values directly, with no separate hashes for those three fields).

   Once all checks pass for a pair, privately retain that pair's 7B `termsDigest` before its trials run.
4. **Recheck the original `proof` separately before trials.** Recheck the original pre-development `proof` separately against the original case directory, the `baseline` snapshot directory, and the original retained 7B `termsDigest`.
5. **Run approved trials and grade with distinct trial references.** Run the approved baseline and candidate trials privately across all 60 cells under the matched `conditions` and `method`. Each actual grader embeds a fresh opaque private trial reference in 7B expectation evidence at grading time so every `gradingDigest` is distinct across all 60 cells and the original `proof`.
6. **Verify every 7B receipt and project `passed`.** After each trial, run separately installed `mstack-skill-creator` `verify` against that trial's real case directory, real snapshot directory, and that pair's retained 7B `termsDigest`. Project the verified `passed` boolean array directly from each verified grading record.
7. **Run 7C `compare` privately without exposing held-outs.** Run `mstack-benchmark` `compare` privately using the retained comparison-level 7C `termsDigest` from step 2 without exposing held-outs to a writer coordinator.

## Freeze pre-development proof and independent cases (`freeze`)

Run `freeze` before any candidate development begins, reading one strict UTF-8 JSON object from stdin (at most 1 MiB, no BOM, no lone surrogates, no duplicate keys, canonical nonnegative integers only, exact keys):

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" freeze < freeze.json
```

Structure excerpt (Standard requires 10 ordered cases in `cases[]`; only `cases[0]` is shown below):

```json
{
  "version": 1,
  "skill": "sample-guard",
  "baseline": "<64-lowercase-hex-7b-snapshotDigest>",
  "conditions": "<64-lowercase-hex-matched-conditions-digest>",
  "method": 2,
  "cases": [
    {
      "id": "orig-case-01",
      "caseDigest": "<64-lowercase-hex>",
      "assertions": ["a01", "a02"],
      "contract": ["a01"]
    }
  ],
  "proof": {
    "version": 1,
    "status": "reproduced",
    "skill": "sample-guard",
    "termsDigest": "<64-lowercase-hex>",
    "caseDigest": "<64-lowercase-hex>",
    "snapshotDigest": "<64-lowercase-hex>",
    "gradingDigest": "<64-lowercase-hex>",
    "failed": ["a01"],
    "confirmation": "caller-asserted",
    "developmentAuthorized": false
  },
  "check": {
    "reviewer": "<64-lowercase-hex-held-out-designer-key>",
    "attestedAt": "2026-12-14T12:00:00Z"
  }
}
```

- `skill` and every `cases[i].id` match ASCII `^[a-z0-9]+(-[a-z0-9]+)*$` up to 64 characters.
- `baseline`, `conditions`, `caseDigest`, `check.reviewer`, and receipt digests are 64-character lowercase hex strings.
- `method` is canonical integer `1`, `2`, or `3`.
- `cases` is a Standard ordered array of exactly 10 cases with distinct `id`s and distinct `caseDigest`s. `cases[0]` is the original regression case; `cases[1..9]` are nine independently prepared held-out cases whose substantive distinctness must be confirmed by a trusted independent reviewer before development.
- Each case's `assertions` must be contiguous `a01` through `aNN` (1 to 64 items); `contract` is a unique nonempty subset of `assertions` preserving supplied order.
- `proof` must be the exact creator v1 confirmed `reproduced` receipt for `cases[0]` against `baseline`, with its 7B `termsDigest` matching SHA-256 over canonical `["mstack-regression-7b-v1", {version:1, skill, assertions, contract, caseDigest, snapshotDigest}]`, `failed` equal to `cases[0].contract` in assertion order, `confirmation: "caller-asserted"`, and `developmentAuthorized: false`.
- `check.attestedAt` must be a valid UTC timestamp `YYYY-MM-DDTHH:mm:ssZ`.
- On exit `0`, stdout emits one compact JSON line `{"version":1,"caseSetDigest":"<64-hex>"}` where `caseSetDigest` is SHA-256 over canonical UTF-8 JSON `["mstack-correction-cases-7c-v1", terms]` via `schedule.mjs`. Retain `caseSetDigest` privately and independently before any development starts.

## Bind authorized candidate before trials (`bind`)

After authorized candidate development completes and before running any matched baseline-versus-candidate trial, run `bind` passing the independently retained `<prior-case-set-digest>` from `freeze` as the sole positional argument:

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" bind "<prior-case-set-digest>" < bind.json
```

Structure excerpt (`frozen` must hold the full validated 10-case `freeze` input object; nested fields are abbreviated below):

```json
{
  "version": 1,
  "frozen": {
    "version": 1,
    "skill": "sample-guard",
    "baseline": "<64-lowercase-hex-7b-snapshotDigest>",
    "conditions": "<64-lowercase-hex-matched-conditions-digest>",
    "method": 2,
    "cases": [],
    "proof": {},
    "check": {
      "reviewer": "<64-lowercase-hex-held-out-designer-key>",
      "attestedAt": "2026-12-14T12:00:00Z"
    }
  },
  "caseSetDigest": "<64-lowercase-hex>",
  "author": "<64-lowercase-hex-author-key>",
  "candidate": "<64-lowercase-hex-candidate-snapshotDigest>"
}
```

- `bind` revalidates `frozen` completely and requires the recomputed `caseSetDigest` to match both `bind.caseSetDigest` and the positional `<prior-case-set-digest>` argument.
- `author` (opaque local writer key, 64 lowercase hex) must be distinct from `frozen.check.reviewer` (the independent held-out designer).
- `candidate` (authorized candidate snapshot digest, 64 lowercase hex) must be distinct from `frozen.baseline`.
- Missing positional digest, omitted required keys, or altered frozen inputs fail closed with exit `2` (`invalid`) and empty stdout.
- On exit `0`, stdout emits one compact JSON line `{"version":1,"termsDigest":"<64-hex>"}` computed as SHA-256 over canonical UTF-8 JSON `["mstack-correction-7c-v1", terms]`. This comparison-level 7C `termsDigest` binds the full 10-case comparison and candidate, and is distinct from every per-case-snapshot 7B `termsDigest` (`mstack-regression-7b-v1`).
- Custodian checks and missing data rules. If the coordinator writes code, an independent custodian must hold the digests and run binding. The independent custodian must compare the retained pre-development `caseSetDigest` at binding, retain the returned 7C `termsDigest` independently before trials begin, and confirm event sequence and distinct identities. Never present caller timing as machine-verified. Any missing frozen field, missing retained digest, or unconfirmed identity blocks progression.

## Compare matched assertions across baseline and candidate (`compare`)

After running all matched baseline and candidate trials against the bound snapshots, run `compare` passing the independently retained 7C `<prior-terms-digest>` from `bind`:

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" compare "<prior-terms-digest>" < compare.json
```

Structure excerpt (Standard requires all 30 ordered pairs in `pairs[]`, `terms` holds the full `bind` input object, and each `receipt` holds the full 10-key 7B receipt; only pair 1 is shown below):

```json
{
  "version": 1,
  "terms": {
    "version": 1,
    "frozen": {},
    "caseSetDigest": "<64-lowercase-hex>",
    "author": "<64-lowercase-hex-author-key>",
    "candidate": "<64-lowercase-hex-candidate-snapshotDigest>"
  },
  "pairs": [
    {
      "id": "orig-case-01",
      "rep": 1,
      "before": {
        "conditions": "<64-hex>",
        "method": 2,
        "receipt": {
          "version": 1,
          "status": "reproduced",
          "skill": "sample-guard",
          "termsDigest": "<64-hex>",
          "caseDigest": "<64-hex>",
          "snapshotDigest": "<64-hex>",
          "gradingDigest": "<64-hex>",
          "failed": ["a01"],
          "confirmation": "caller-asserted",
          "developmentAuthorized": false
        },
        "passed": [false, true],
        "confirmed": true
      },
      "after": {
        "conditions": "<64-hex>",
        "method": 2,
        "receipt": {
          "version": 1,
          "status": "insufficient",
          "skill": "sample-guard",
          "termsDigest": "<64-hex>",
          "caseDigest": "<64-hex>",
          "snapshotDigest": "<64-hex>",
          "gradingDigest": "<64-hex>",
          "failed": [],
          "confirmation": "caller-asserted",
          "developmentAuthorized": false
        },
        "passed": [true, true],
        "confirmed": true
      }
    }
  ],
  "review": null
}
```

- `terms` is revalidated completely and its recomputed 7C `termsDigest` (`mstack-correction-7c-v1`) must match the positional `<prior-terms-digest>` argument.
- `pairs` is the full ordered array of 30 `{id, rep, before, after}` entries in case-major order (`cases[0]` reps 1, 2, 3, then `cases[1]` reps 1, 2, 3, through `cases[9]`). Never silently omit missing pairs; use `null` for an absent, errored, or ungraded cell.
- Every non-null cell requires matching `conditions`, matching `method`, exact `before` snapshot equal to `baseline` and `after` snapshot equal to `candidate`, recomputed per-case-snapshot 7B `termsDigest` binding (`mstack-regression-7b-v1`), `confirmed` set to `true` only for verified authentic results under frozen matched conditions (`false` or `null` when uncertain), and a full ordered boolean `passed` array projected from verified 7B grading.
- Distinct trial records: every supplied receipt (all non-null `before`/`after` cells plus `terms.frozen.proof`) must carry a distinct `gradingDigest`. Each actual grader records a fresh opaque private trial reference inside 7B expectation evidence at grading time, which enters `gradingDigest`; never retrofit trial references or modify the original proof. The initial `proof` is independent of the three fresh matched baseline repetitions. Identical deterministic results across repetitions remain valid when each trial record has a distinct `gradingDigest`.
- Receipt consistency: for every receipt, the CLI derives `failed` IDs from `passed` in assertion order and requires `receipt.failed` to match and `receipt.status` to equal `reproduced` (failures equal `contract`), `unrelated` (only non-contract failures), or `insufficient` (all-pass, partial, or mixed). Never infer `passed` from `status`. The independent custodian re-runs authorized 7B `verify` on each trial's real case directory, real snapshot directory, and per-case-snapshot retained 7B `termsDigest` before projecting actual grades, and rechecks the original `proof` separately against the original retained 7B `termsDigest`. The CLI checks consistency only and makes no `gradingDigest` authentication claim.
- `comparisonDigest` is SHA-256 over canonical UTF-8 JSON `["mstack-correction-result-7c-v1", termsDigest, pairs]` using the comparison-level 7C `termsDigest`.
- Result precedence after validation:
  1. `regressed` (exit `8`): any confirmed held-out pair (`cases[1..9]`) loses an assertion that passed before (`true` to `false`), even if other cells are missing.
  2. `inconclusive` (exit `9`): any cell is missing or unconfirmed (`missing > 0`), any fresh original baseline repetition fails to reproduce exactly (`status !== "reproduced"`), or zero baseline failures occurred.
  3. `not-improved` (exit `7`): any original candidate repetition (`cases[0]`) still fails any assertion.
  4. `improved` (exit `0`): otherwise.
- Output line (exact 19 keys, stderr empty on assessed results): `{version:1, termsDigest, comparisonDigest, result, compared, gained, lost, missing, beforeFailed, afterFailed, original, heldOut, reduction, relativeStatus, reps, range, confirmation:"caller-asserted", eligibleForReview, releaseAuthorized:false}`.
  - `compared`, `gained`, `lost`, `beforeFailed`, and `afterFailed` count assertions in fully confirmed pairs only (`before` and `after` both confirmed). `missing` counts absent or unconfirmed cells across all 60 cells.
  - `original` and `heldOut` report separate `{compared, gained, lost, beforeFailed, afterFailed}` totals.
  - `reduction` uses `heldOut` only: `(heldOut.beforeFailed - heldOut.afterFailed) / heldOut.beforeFailed`, or `null` when `missing > 0` or `heldOut.beforeFailed === 0`. `relativeStatus` is `"inconclusive"` when `reduction` is `null` and `"measured"` otherwise. An `improved` specific correction with no held-out loss may still have `relativeStatus: "inconclusive"`. Never infer R4 default eligibility from 7C.
  - `reps` holds three ordered per-repetition `{compared, gained, lost, beforeFailed, afterFailed}` totals; `range` is `[min, max]` of `gained - lost` across repetitions, or `null` when `missing > 0`.
  - Report attempts, independent denominators, incomplete trials, and failed trials separately. No CLI output authorizes any action (`releaseAuthorized: false`).

## Binding independent review (`review`)

Pass `review: null` while independent review is pending, or supply this 7-key review object on the same `compare` input after independent review of the exact measured result finishes:

```json
{
  "comparisonDigest": "<64-lowercase-hex-fresh-comparisonDigest>",
  "author": "<64-lowercase-hex-bind-author>",
  "reviewer": "<64-lowercase-hex-independent-reviewer-key>",
  "independent": true,
  "complete": true,
  "open": 0,
  "findingsDigest": "<64-lowercase-hex-private-disposition-record-hash>"
}
```

- `review.author` must equal `terms.author` (the bind author) and `review.comparisonDigest` must equal the freshly computed `comparisonDigest`; any mismatch or stale digest exits `2` (`invalid`) with empty stdout.
- `independent` and `complete` are literal booleans; `open` is a canonical nonnegative integer `0..1000000` counting outstanding findings; `findingsDigest` is a 64-lowercase-hex hash of the canonical private findings and disposition record.
- `eligibleForReview` is `true` ONLY when `result === "improved"` AND `review` is non-null, current (`comparisonDigest` matches), `independent: true`, `complete: true`, `reviewer` differs from `terms.author`, and `open === 0`. Any non-improved outcome, missing/incomplete/non-independent review, same reviewer as writer, or nonzero `open` count yields `eligibleForReview: false` without altering the measured `result`, exit code, or `releaseAuthorized: false`.
- Private user-managed export, retention, and scoped deletion: the CLI writes no files and performs no automatic writes. If the user keeps the comparison report, private findings disposition record, or proof bundle, the user exports, retains, and selectively deletes those files manually inside a private user-managed local folder (`0700` directory, `0600` files) outside Git and outside 1B benchmark history without touching other skills or projects.
- Trust boundary reminder: no code imports exist between skills, and no CLI can attest provenance, consent, grade authenticity, independent identities, or timing.

## Proposal evidence audit (corrections, additions, and simplifications)

Before promoting or delivering any framework correction (including instruction additions) or instruction simplification, run the proposal evidence audit checklist in `references/instruction-simplification.md` against the privately held original evidence set. Confirm 100% reproducible evidence by rerunning the matching commands (`freeze`, `bind`, `compare` for 7C; `simplify-freeze`, `simplify-bind`, `simplify-preview`, `simplify-compare` for 7D) against retained inputs and independently retained digests, enforce zero passing baselines for claimed defects, zero unauthorized changes, and zero unauthorized cross-project transfers, block promotion on any omission, contradiction, regression, inconclusive result, incomplete review, unresolved issue, or unapproved action, disclose any blocked live trials, and require separate explicit user release permission on the final exact candidate (`releaseAuthorized: false`).

## Runnable offline rehearsal (synthetic fixture)

Rehearse the full `freeze` -> `bind` -> `compare` digest chain offline on private scratch inputs generated by the shipped synthetic eval `evals/correction-comparison/place-files.sh`. Replace `<skill-folder>` with the absolute path to the installed `mstack-benchmark` skill folder, because the rehearsal changes working directory into `$SCRATCH` before running `place-files.sh`. Never treat fixture values as real approvals or real measured evidence:

```bash
(
  set -eu
  SKILL_DIR="<skill-folder>"
  SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/mstack-7c-rehearsal-XXXXXX")"
  chmod 700 "$SCRATCH"
  trap 'rm -rf "$SCRATCH"' EXIT

  (cd "$SCRATCH" && bash "$SKILL_DIR/evals/correction-comparison/place-files.sh")

  FREEZE_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" freeze < "$SCRATCH/freeze.json")"
  printf '%s\n' "$FREEZE_OUT"
  CASE_SET_DIGEST="$(printf '%s' "$FREEZE_OUT" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.caseSetDigest);')"

  BIND_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" bind "$CASE_SET_DIGEST" < "$SCRATCH/bind.json")"
  printf '%s\n' "$BIND_OUT"
  TERMS_DIGEST="$(printf '%s' "$BIND_OUT" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.termsDigest);')"

  CMP_EXIT=0
  CMP_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" compare "$TERMS_DIGEST" < "$SCRATCH/compare.json")" || CMP_EXIT=$?
  printf '%s\n' "$CMP_OUT"
  [ "$CMP_EXIT" -eq 8 ]
)
```

In a real run, the independent custodian retains `CASE_SET_DIGEST` privately before any candidate development begins and retains the comparison-level 7C `TERMS_DIGEST` privately before any matched baseline-versus-candidate trial runs, then supplies those independently retained digests as the positional arguments to `bind` and `compare`. Before running trials for each case and snapshot pair, the custodian also runs `mstack-skill-creator` `freeze` to compute and privately retain that pair's 7B `termsDigest`, then verifies each trial against that same digest while rechecking the original `proof` separately against the original retained 7B `termsDigest`.

## Exit codes and diagnostics

- `0`: Validated `freeze` or `bind` output, or `compare` result `improved` (stderr empty).
- `7`: Validated `compare` result `not-improved` (stderr empty).
- `8`: Validated `compare` result `regressed` (stderr empty).
- `9`: Validated `compare` result `inconclusive` (stderr empty).
- `2` (`invalid`): Malformed encoding, BOM, over 1 MiB, duplicate keys, non-canonical numbers, extra/missing fields, mismatched hashes, invalid dates, passing or non-reproduced proof, or bad CLI arguments. Empty stdout.
- `3` (`unsupported version`): Unknown canonical integer `version` at any defined envelope, proof, or receipt position, checked before shape checks. Empty stdout.
- `3` (`blocked`): Missing or unusable shipped local dependency (`acceptance-comparison.mjs` or `schedule.mjs`) or unreadable stdin. Empty stdout.
- `4` (`output failure`): Stdout write error or broken pipe. Never trust partial stdout.
