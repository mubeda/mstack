# Instruction simplification comparison (increment 7D)

This reference defines the opt-in offline simplification subcommands in `scripts/correction-comparison.mjs` (`mstack-benchmark`) for non-defect instruction simplification proposals. It reuses the strict JSON parser, guarded local dependencies (`acceptance-comparison.mjs` and `schedule.mjs`), 1 MiB stdin cap, exit codes, and zero-write behavior of `references/correction-comparison.md` without changing any 7C command.

## Scope, byte measurement, and custodian responsibilities

- Runs strictly offline with zero file writes, zero external client calls, zero 1B history mutations, and zero installed-skill edits.
- Applies only to non-defect simplification proposals backed by user-reviewed concrete duplication (`kind: "duplicate"`) or measurable wasted effort (`kind: "waste"`). Any defect claim or mixed fix belongs to 7B reproduction and 7C correction comparison (`defect: false` is mandatory here).
- **Fixed full-file UTF-8 byte counting.** Count the exact UTF-8 byte lengths of the same predeclared complete UTF-8 instruction files on both sides (sum exact bytes across the fixed file scope, include any added or deleted files within that declared scope, with no scope shifting).
- **Line diff accounting and private diff digest.** Count exact `addedLines` (`0..candidateBytes`) and `removedLines` (`1..baselineBytes`) over that fixed scope and compute `diffDigest` as the 64-lowercase-hex SHA-256 hash of the exact private diff bytes.
- **Custodian and human validation.** The independent custodian measures the fixed full-file scope at freeze and binding using actual snapshot bytes and confirms the prior scope is unchanged. Require human validation of every line against the stated basis, limits, and evidence digest (`evidenceDigest`). The script verifies structural consistency only and never attests provenance, consent, grade authenticity, identities, timing, or semantic equivalence.
- **All-pass 7B receipt status.** In 7D every assertion in every case is mandatory (`contract` equals `assertions` in exact order). When a baseline or candidate trial passes every assertion, the 7B `regression-receipt.mjs verify` status is `"insufficient"` (meaning no reproduced defect). Receipt status is checked for consistency only.

## Freeze pre-development basis and ten unseen cases (`simplify-freeze`)

Run `simplify-freeze` before candidate development starts, reading one strict UTF-8 JSON object from stdin (at most 1 MiB, no BOM, no lone surrogates, no duplicate keys, canonical integers only, exact keys):

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-freeze < simplify-freeze.json
```

Structure excerpt (Standard requires 10 ordered held-out cases in `cases[]`; only `cases[0]` is shown below):

```json
{
  "version": 1,
  "skill": "sample-guard",
  "baseline": "<64-lowercase-hex-7b-snapshotDigest>",
  "conditions": "<64-lowercase-hex-matched-conditions-digest>",
  "method": 2,
  "cases": [
    {
      "id": "req-case-01",
      "caseDigest": "<64-lowercase-hex>",
      "assertions": ["a01", "a02", "a03"],
      "contract": ["a01", "a02", "a03"]
    }
  ],
  "basis": {
    "kind": "duplicate",
    "evidenceDigest": "<64-lowercase-hex-private-evidence-digest>",
    "baselineBytes": 420,
    "attested": true,
    "defect": false
  },
  "check": {
    "reviewer": "<64-lowercase-hex-held-out-designer-key>",
    "attestedAt": "2026-12-14T12:00:00Z"
  }
}
```

- `cases` holds exactly 10 unseen sanitized required-check cases, all held out from every writer, with distinct `id`s and distinct `caseDigest`s. Each case's `assertions` must be contiguous `a01` through `aNN` (1 to 64 items) and `contract` must equal the entire `assertions` array in the exact same order.
- `basis` replaces 7C `proof` with exact closed keys: `kind` (`"duplicate"` or `"waste"` only), `evidenceDigest` (64 lowercase hex), `baselineBytes` (canonical integer `1..33554432`), `attested` (`true`), and `defect` (`false`). Any extra key (including free-text claims), `attested: false`, or `defect: true` exits `2` (`invalid`).
- On exit `0`, stdout emits `{"version":1,"caseSetDigest":"<64-hex>"}` computed as SHA-256 over canonical UTF-8 JSON `["mstack-simplify-cases-7d-v1", terms]` via `schedule.mjs`. The independent custodian retains `caseSetDigest` privately before development begins.

## Bind authorized candidate and edit metrics (`simplify-bind`)

After authorized isolated candidate development finishes and before any matched trial starts, run `simplify-bind` passing the independently retained `<prior-case-set-digest>` as the sole positional argument:

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-bind "<prior-case-set-digest>" < simplify-bind.json
```

Structure excerpt (`frozen` must hold the complete 10-case `simplify-freeze` input object; nested fields are abbreviated below):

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
    "basis": {
      "kind": "duplicate",
      "evidenceDigest": "<64-lowercase-hex>",
      "baselineBytes": 420,
      "attested": true,
      "defect": false
    },
    "check": {
      "reviewer": "<64-lowercase-hex-held-out-designer-key>",
      "attestedAt": "2026-12-14T12:00:00Z"
    }
  },
  "caseSetDigest": "<64-lowercase-hex>",
  "author": "<64-lowercase-hex-author-key>",
  "candidate": "<64-lowercase-hex-candidate-snapshotDigest>",
  "edit": {
    "candidateBytes": 350,
    "addedLines": 0,
    "removedLines": 1,
    "diffDigest": "<64-lowercase-hex-exact-private-diff-bytes>",
    "justified": true
  }
}
```

- Revalidates `frozen` completely and requires the recomputed `caseSetDigest` (`mstack-simplify-cases-7d-v1`) to match both `caseSetDigest` in stdin and `<prior-case-set-digest>`.
- Requires `author !== frozen.check.reviewer` (designer/author separation) and `candidate !== frozen.baseline`.
- `edit` holds exact closed keys: `candidateBytes` (canonical integer `1..33554432` and strictly less than `frozen.basis.baselineBytes`), `addedLines` (`0..candidateBytes`), `removedLines` (`1..frozen.basis.baselineBytes`), `diffDigest` (64 lowercase hex), and `justified` (`true`). Equal or larger `candidateBytes`, `justified: false`, or any extra key exits `2` (`invalid`).
- On exit `0`, stdout emits `{"version":1,"termsDigest":"<64-hex>"}` computed as SHA-256 over canonical UTF-8 JSON `["mstack-simplify-7d-v1", terms]` via `schedule.mjs`. Retain `termsDigest` privately before trials start.

## Pre-trial custodian handoff and 7D custody checks

Between `simplify-bind` and `simplify-preview`, hand the frozen basis, bound candidate, and ten unseen cases to an independent non-writer custodian before any trial starts. Do not import the 7C custody workflow in `references/correction-comparison.md` wholesale because 7C assumes one original failing proof and nine held-outs; instead, follow the relevant custody checks from `references/correction-comparison.md` with these explicit 7D rules and exceptions:

1. **Non-writer custody, no writer exposure, and 7D command substitution.** Run all custodian work privately outside every developer checkout and copy with no writer exposure (conceal all held-out prompts, scaffolds, expected outcomes, graders, and per-case grades from any writer or writer coordinator). The 7D review and binding commands (`simplify-freeze`, `simplify-bind`, `simplify-preview`, and `simplify-compare`) replace the 7C `freeze`, `bind`, and `compare` commands. Retain `caseSetDigest` before development and comparison-level 7D `termsDigest` (`mstack-simplify-7d-v1`) before trials.
2. **Ten hidden cases, every assertion mandatory, and no original proof.** All ten hidden unseen cases (`cases[0..9]`) are held out with every assertion mandatory (`contract` equals `assertions` in exact order). There is no original 7B failing proof to recheck (skip 7C step 4's original-proof recheck and instead verify the pre-development `basis` evidence digest, fixed full-file byte scope, and `defect: false`).
3. **Ordered pre-trial scan, approval, double freeze, and proper-side 7B binding across all 20 case-and-snapshot pairs.** Before any approved trial runs, complete these steps in order for all 20 case-and-snapshot pairs (`cases[0..9]` paired with `frozen.baseline` for `before` cells and `candidate` for `after` cells):
   1. Run separately installed `mstack-skill-creator` `scan-private.mjs` on the real case directory and require exit `0`.
   2. After that first scan passes, have a user outside every writer context manually review sanitization.
   3. Obtain that user's explicit approval of the exact full case (prompt, scaffold, supporting files, and graders), target snapshot, and permissions before that pair's first freeze; block on a role conflict or missing consent.
   4. Run `mstack-skill-creator` `freeze` on that real case directory and real snapshot directory (`authorized`, `sanitized`, and `reviewed` flags only record prior approval and do not replace it).
   5. Immediately repeat both `scan-private.mjs` and `freeze`, requiring both scans to exit `0` and both `freeze` runs to emit identical `terms.caseDigest`, `terms.snapshotDigest`, and 7B `termsDigest` (any change stops the run and requires fresh review and approval).
   6. Verify exact bindings against the proper side before trials: `terms.caseDigest` equals `frozen.cases[i].caseDigest`, `terms.snapshotDigest` equals `frozen.baseline` for `before` cells and `candidate` for `after` cells (never swapped), `terms.skill` equals `frozen.skill`, and both `terms.assertions` and `terms.contract` equal `frozen.cases[i].assertions` in exact order. Independently retain all 20 per-case-snapshot 7B `termsDigest` values privately before trials begin.
4. **Approved matched trials, fresh trial references, and actual 7B verification.** Run all 60 approved matched trials (30 pairs across 10 cases and 3 repetitions) privately under the frozen `conditions` and `method`. Embed a fresh opaque private trial reference inside 7B expectation evidence at grading time for every trial so all 60 separate trial receipts carry 60 unique `gradingDigest` values. Run actual `mstack-skill-creator` `verify` on each trial's real case directory, real snapshot directory, and its pair's independently retained 7B `termsDigest`, projecting `passed` directly from verified grading before running `simplify-preview`, independent review, and `simplify-compare`.

## Preview and compare required assertions (`simplify-preview` and `simplify-compare`)

After all 60 matched baseline and candidate trials finish and the independent custodian verifies all 60 separate trial receipts (each carrying a unique `gradingDigest`) against the 20 distinct case-and-snapshot 7B `termsDigest` bindings (10 unseen cases by 2 snapshots), run `simplify-preview` first with `review: null` to obtain `comparisonDigest`, then run independent review of the exact diff, findings, grades, and preview output, and finally run `simplify-compare` with the bound independent review object:

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-preview "<prior-terms-digest>" < simplify-preview.json
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-compare "<prior-terms-digest>" < simplify-compare.json
```

Structure excerpt (Standard requires all 30 ordered pairs in `pairs[]`, `terms` holds the complete `simplify-bind` input, and each `receipt` holds the full 10-key 7B receipt; only pair 1 is shown below):

```json
{
  "version": 1,
  "terms": {
    "version": 1,
    "frozen": {},
    "caseSetDigest": "<64-lowercase-hex>",
    "author": "<64-lowercase-hex-author-key>",
    "candidate": "<64-lowercase-hex-candidate-snapshotDigest>",
    "edit": {
      "candidateBytes": 350,
      "addedLines": 0,
      "removedLines": 1,
      "diffDigest": "<64-lowercase-hex>",
      "justified": true
    }
  },
  "pairs": [
    {
      "id": "req-case-01",
      "rep": 1,
      "before": {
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
        "passed": [true, true, true],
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
        "passed": [true, true, true],
        "confirmed": true
      }
    }
  ],
  "review": null
}
```

- Revalidates `terms` completely against `<prior-terms-digest>`, verifies all 30 ordered pairs (`cases[0..9]` x reps `1..3`), requires distinct `gradingDigest` across every non-null cell, matching `conditions` and `method`, and exact 7B receipt consistency.
- `comparisonDigest` is SHA-256 over canonical UTF-8 JSON `["mstack-simplify-result-7d-v1", termsDigest, pairs]`, covering the basis, all edit metrics, snapshots, case set, and runs.
- Result precedence after validation:
  1. `regressed` (exit `8`): any assertion passes before and fails after in one confirmed pair (same case and rep, both confirmed). This overrides unrelated baseline flakes or missing cells.
  2. `inconclusive` (exit `9`): any missing or unconfirmed cell (`missing > 0`) or any failing baseline assertion (`beforeFailed > 0`). Report any baseline failure as a possible defect requiring separate investigation under 7B/7C.
  3. `preserved` (exit `0`): all 60 cells confirmed with zero baseline failures and zero losses.
- Output line (exact 19 keys, stderr empty on assessed results): `{version:1, termsDigest, comparisonDigest, result, compared, lost, missing, beforeFailed, afterFailed, reps, baselineBytes, candidateBytes, savedBytes, saving, addedLines, removedLines, eligibleForReview, releaseAuthorized:false, confirmation:"caller-asserted"}`.
- Uses 7C fully confirmed pair counts, `reps` buckets, and `missing` cell rules. `savedBytes` is `baselineBytes - candidateBytes` and `saving` is `savedBytes / baselineBytes`. Report `saving` as a measured size fact only; never infer a behavioral percentage gain.
- Review rules:
  - `simplify-preview` requires `review: null` (non-null exits `2`) and always emits `eligibleForReview: false`.
  - `simplify-compare` requires a non-null 7-key review object (`comparisonDigest`, `author`, `reviewer`, `independent`, `complete`, `open`, `findingsDigest`) bound to the exact preview `comparisonDigest` and bind `author`, with `independent: true`, `complete: true`, and `reviewer !== terms.author`. Any missing (`null`), non-independent, incomplete, mismatched, or self-review exits `2` (`invalid`).
  - For an accepted `simplify-compare`, `eligibleForReview` is `true` ONLY when `result === "preserved"` AND `independent === true` AND `complete === true` AND `reviewer !== terms.author` AND `open === 0`. Open findings (`open > 0`) or non-preserved verdicts emit `eligibleForReview: false`. `releaseAuthorized` is always `false`.

## Proposal evidence audit checklist (corrections, additions, and simplifications)

Use this manual checklist to audit both 7C framework corrections (including additions) and 7D instruction simplifications using private user-managed evidence only (no separate audit CLI is shipped):

1. **Confirm a complete local inventory.** Start from an independently confirmed complete inventory of all proposals for a stated local scope and period. An empty inventory is inconclusive and proves no compliance or gain.
2. **Record every proposal completely.** For each proposal, record:
   - exact scope and predeclared target files
   - basis (original 7B failing proof for defects/additions, or `duplicate`/`waste` baseline evidence with exact scope for simplifications)
   - exact diff including added and removed lines (`addedLines`, `removedLines`, `diffDigest`)
   - author identity (`author`)
   - all retained evidence digests (`caseSetDigest`, 7B per-case-snapshot `termsDigest` values, comparison-level `termsDigest`, `comparisonDigest`, `findingsDigest`)
   - current checks and verification status
   - measured results and repetitions (all 30 pairs / 60 cells)
   - missing or failed trials (disclosed explicitly; live host trials remain blocked unless separately authorized)
   - individual independent findings and dispositions
   - explicit user authorization for each actual action
   - pending decisions
3. **Re-verify original evidence against retained inputs.** Verify every original evidence set by rerunning the matching commands against retained inputs and independently retained digests (`freeze`, `bind`, `compare` for 7C; `simplify-freeze`, `simplify-bind`, `simplify-preview`, `simplify-compare` for 7D; plus 7B `regression-receipt.mjs verify` on the original case and snapshot directories). Require actual original failing proof on every defect claim (including additions or mixed fixes).
4. **Block promotion on any defect or gap.** Block promotion on omissions, contradictions, regressions, inconclusive results, incomplete review, unresolved issues, or unapproved actions. Repeat before any delivery.
5. **Enforce release and default boundaries.** Require separate explicit user release permission on the final exact candidate after independent review. Never install, release, promote, or change defaults automatically (`releaseAuthorized: false`).
6. **Check quantitative audit gates and report counts.** Require 100% reproducible evidence and zero passing baselines for claimed defects, zero unauthorized changes, and zero unauthorized cross-project transfers. Report total, audited, reproducible, and violation counts plus any gaps (including blocked live trials). Never generalize synthetic results to production claims.
7. **Private storage, selective deletion, rollback, and limits.** Keep all proposal evidence, diff bundles, findings dispositions, and audit records in a private user-managed local folder (`0700` directory, `0600` files) outside Git and outside 1B benchmark history, with manual user-managed export, retention, and selective deletion per proposal without touching other skills or projects. For rollback, discard the candidate in isolated source, restore the original instruction, and keep retained evidence privately while leaving installed skills and defaults unchanged. CLI checks verify structural consistency only and never attest provenance, consent, grade authenticity, identities, or timing.

## Runnable offline rehearsal (synthetic fixture)

Rehearse the full `simplify-freeze` -> `simplify-bind` -> `simplify-preview` -> `simplify-compare` digest chain offline on private scratch inputs generated by the shipped synthetic eval `evals/instruction-simplification/place-files.sh`. Replace `<skill-folder>` with the absolute path to the installed `mstack-benchmark` skill folder. Never treat fixture values as real approvals or real measured evidence:

```bash
(
  set -eu
  SKILL_DIR="<skill-folder>"
  SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/mstack-7d-rehearsal-XXXXXX")"
  chmod 700 "$SCRATCH"
  trap 'rm -rf "$SCRATCH"' EXIT

  (cd "$SCRATCH" && bash "$SKILL_DIR/evals/instruction-simplification/place-files.sh")

  FREEZE_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" simplify-freeze < "$SCRATCH/simplify-freeze.json")"
  printf '%s\n' "$FREEZE_OUT"
  CASE_SET_DIGEST="$(printf '%s' "$FREEZE_OUT" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.caseSetDigest);')"

  BIND_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" simplify-bind "$CASE_SET_DIGEST" < "$SCRATCH/simplify-bind.json")"
  printf '%s\n' "$BIND_OUT"
  TERMS_DIGEST="$(printf '%s' "$BIND_OUT" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.termsDigest);')"

  PREV_EXIT=0
  PREV_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" simplify-preview "$TERMS_DIGEST" < "$SCRATCH/simplify-preview.json")" || PREV_EXIT=$?
  printf '%s\n' "$PREV_OUT"
  [ "$PREV_EXIT" -eq 8 ]

  CMP_EXIT=0
  CMP_OUT="$(node "$SKILL_DIR/scripts/correction-comparison.mjs" simplify-compare "$TERMS_DIGEST" < "$SCRATCH/simplify-compare.json")" || CMP_EXIT=$?
  printf '%s\n' "$CMP_OUT"
  [ "$CMP_EXIT" -eq 8 ]
)
```

In real use, the independent custodian computes and privately retains separate independently retained values (`CASE_SET_DIGEST` before candidate development begins, comparison-level 7D `TERMS_DIGEST` before matched trials begin, and each of the 20 per-case-snapshot 7B `termsDigest` values before trials) rather than piping one stage's output straight into the next.

## Exit codes and diagnostics

- `0`: Validated `simplify-freeze` or `simplify-bind` output, or `simplify-preview`/`simplify-compare` result `preserved` (stderr empty).
- `8`: Validated `simplify-preview`/`simplify-compare` result `regressed` (stderr empty).
- `9`: Validated `simplify-preview`/`simplify-compare` result `inconclusive` (stderr empty).
- `2` (`invalid`): Malformed encoding, BOM, over 1 MiB, duplicate keys, non-canonical numbers, extra or missing fields, `defect: true`, `attested: false`, `justified: false`, partial or reordered `contract`, equal or larger candidate size, mismatched hashes, reused designer as author, repeated `gradingDigest`, non-null review on `simplify-preview`, or missing/non-independent/incomplete/mismatched/self-review on `simplify-compare`, or bad CLI arguments. Empty stdout.
- `3` (`unsupported version`): Unknown canonical integer `version` at top-level, nested `terms`, nested `frozen`, or nested receipt position checked before shape checks. Empty stdout.
- `3` (`blocked`): Missing or unusable shipped local dependency (`acceptance-comparison.mjs` or `schedule.mjs`) or unreadable stdin. Empty stdout.
- `4` (`output failure`): Stdout write error or broken pipe. Never trust partial stdout.
