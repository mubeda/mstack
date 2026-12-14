# Comparable model evidence qualification (schema v1)

This reference governs explicit direct user-mode qualification of comparable model outcome observations via `scripts/observations.mjs qualify`. Called mode and ordinary model recommendations never load this file or read observation storage. Curated choices from `references/model-table.md` and every default stay unchanged, and this workflow never recommends or selects a model.

## Boundaries and explicit approval

- **Direct user mode only (inspection only).** Enter this workflow only when the user explicitly asks to compare or qualify comparable model observations, inspect evidence bands, or check why evidence expired for a single private project without recommending or selecting models. Explicit requests for empirical model advice (including combined evidence-and-advice requests) belong to `references/model-advice.md` once without double invocation. Plain requests to record, inspect, export or delete local observation records stay in `references/observations.md`. Called mode never enters empirical advice, evidence qualification, or observation management and never reads or writes observation storage.
- **Separate explicit approval before accessing the store or running a query.** Before accessing the observation store or running a `qualify` query, stop and obtain separate explicit user approval naming the exact comparison query (`source`, `task`, `skill`, `difficulty`, `profile`, single-member `baseline`, single-member `candidate` with the same role), the current project-local ID mapping, the exact 32-character lowercase hex project ID, the confirmed canonical private `0700` directory outside Git, and the expected 64-character lowercase hex store digest. Perform no direct reads of `private-observations/*` or any observation store file before approval; a query the user provides inline for approval stays allowed. Never infer consent from prior 8A record operations, model advice requests, conversation content, repository files, or benchmark history.
- **Digest provenance without full-store reads.** Accept the expected digest directly from the latest approved 8A mutation receipt (`record` or `delete`) or a trusted user-supplied SHA-256 of the committed store bytes. Never require a full read to get the digest. A full `inspect` or `export` requires separate explicit whole-project approval under `references/observations.md`.
- **Authorized disclosure scope.** Confirm user authorization to count aggregate exclusions over the entire project store and reveal pair IDs only for the two exact configurations in scope (`assignment`, `trial`, `baselineId`, `candidateId`). If any approval element is missing, stop before accessing the store or running a query, perform no direct reads of `private-observations/*` or the store, and report `BLOCKED` without running the CLI.
- **Complete scope and mapping preconditions.** Require verified complete scope for the project, a current exact project-local mapping outside Git translating opaque `model` and `version` IDs to exact model family and release, and user confirmation of no selective removal, cherry picking or hidden exclusions. If the mapping is missing or stale, scope is incomplete, or required independent verification is unmet, report `BLOCKED` and never substitute or infer.
- **One-client local operation.** A single installed client is sufficient. `scripts/observations.mjs qualify` uses Node.js 18+ built-ins and Git only, performs zero writes, launches no external client, makes no network call, and never reads `references/model-table.md`. Live host trials remain `BLOCKED` until separately authorized.

## Matching, freshness, holds and exclusions

- **Opaque IDs stay local.** Store files hold opaque 32-character lowercase hex IDs (`project`, `id`, `skill`, `assignment`, `trial`, `model`, `version`). Explain opaque IDs using the user's private local mapping outside Git without writing names into the store or exposing raw records beyond approved scope.
- **Exact configuration and context matching.** Match only records with identical `source` (`controlled` kept separate from `live`), `task`, `difficulty`, `profile`, `skill` revision, and single-member `team` matching exact `{vendor, model, version, effort, role}` for either `baseline` or `candidate`. Multi-member team outcomes are excluded and never pooled into solo comparisons.
- **Aggregate exclusion counts only.** Report excluded observations strictly as aggregate counts per reason (`source`, `context`, `skillRevision`, `team`, `role`, `modelVersion`, `effort`, `stale`, `unmatched`, `blocked`, `incompleteAssignment`). Never print excluded observation IDs, excluded assignment IDs, or other details for excluded records.
- **UTC day window and expiration.** Capture the UTC calendar day once at the start of `qualify` and recheck it before returning (a UTC midnight rollover exits `3` with `conflict` and no disclosure). Match pairs by `(source, assignment, trial)` before applying freshness. Observations aged 0 through 90 UTC days count equally within the current window. Observations aged 91 days or older require fresh verification via new observations and are never silently refreshed.
- **Split-age 90/91 pairs and version changes.** When one side of a matched `(source, assignment, trial)` pair is 90 days old and the other is 91 days old, exclude both sides together as `stale` with no hold solely for age, and never carry any status (`blocked`, `mandatory`, `critical`) from an expired pair forward. Records for an earlier `model` `version` or earlier `skill` revision remain inspectable in the store via 8A but are excluded from qualifying the new configuration.
- **Incomplete assignments and selective deletion.** Exclude the entire assignment if any remaining fresh trial in scope is unmatched or recorded `outcome: "blocked"`, and add the global `incomplete_coverage` hold. Known `failed` and `rejected` outcomes remain in results. Deleting one record via 8A removes it from all future use; its surviving unmatched fresh partner still triggers the `incomplete_coverage` hold and excludes that assignment until a new approved complete comparison is recorded.
- **Mandatory and critical holds.** On any remaining fresh observation in scope on either side (whether paired or unmatched), treat `mandatory: null` or `critical: null` as unverified (`mandatory_unverified`, `critical_unverified`) and `false` as failed (`mandatory_failed`, `critical_failed`). All four set global holds. A verified absence of required critical scenarios permits `critical: true` only when all applicable obligations were checked and met; never infer `true` from `null`.
- **Independent assignment counts and bands.** Count each independent complete assignment once regardless of repeated trials (`pairs` lists sorted `assignment` IDs, sorted `trial` IDs, and both observation IDs; a `trial` ID may recur on another assignment and is never joined across assignments). Report evidence bands descriptively even under holds, with no model selection or pooling:
  - `curated` (0 to 9 assignments): curated defaults apply only.
  - `advisory` (10 to 29 assignments): advisory evidence only, not qualified for empirical selection.
  - `qualified` (30 to 99 assignments): provisional count band subject to holds, freshness, and directional checks, with no model selected.
  - `fine` (100 or more assignments): provisional count band for finer analysis subject to holds, freshness, and directional checks, with no model selected.

## Directional metrics and fallback wording

`metrics` reports `quality`, `speed`, and `economy` independently using exact integer and rational arithmetic (`BigInt`), where lower is better for every metric:

- **Quality.** Any `failed` or `rejected` outcome or positive `corrections` count is unacceptable. Per assignment on each side, quality takes the worst binary unacceptability across all trials, and separately reports `failedOrRejectedAssignments`, `correctedAssignments`, `failedOrRejectedTrials`, and `correctedTrials`. Meaningful aggregate difference requires at least 5 percentage points absolute in unacceptable rate.
- **Speed and economy.** Speed uses per-assignment median `durationMs`, then median across assignments (averaging the two central values exactly for even length). Economy uses actual incremental `costMicros` the same way and requires one common known currency `unit` across all eligible observations. Never use `estimateMicros` (API estimate), imputed subscription prices, or `quota` as actual cost. Meaningful aggregate difference requires at least 5 percent relative reduction from the larger median.
- **Consistent support and variability.** A directional signal (`candidate` or `baseline`) requires both the meaningful aggregate difference and consistent assignment support favoring the same side: at least 5 distinct assignment wins and at least two thirds of non-tied assignments. Each metric reports `wins`, `ties`, `losses`, and `variation` across trials and assignments. Any within-assignment trial direction reversal suppresses that metric's signal (`trial_direction_reversal`) without discarding unaffected metrics.
- **Inconclusive and unavailable fallbacks.** Missing matched measures (`missing_measure`), mixed currency units (`mixed_units`), empty eligible sets (`no_eligible_assignments`), or a zero denominator including two zero medians (`zero_denominator`) make only the affected metric `inconclusive` with `relativeDifferencePercent: null` and `signal: "none"`. When all evidence is stale, unavailable, held, or in the `curated` band, report `inconclusive` or `no_signal`, explain every hold and exclusion reason, and state that curated choices from `references/model-table.md` remain unchanged.
- **Provisional filters only.** Always explain that these thresholds are provisional reproducible filters only, not statistical confidence, and never select or recommend a model even when multiple metrics agree.

## CLI contract and exit codes

```bash
node "<skill-dir>/scripts/observations.mjs" qualify "<dir>" "<project>" "<expected>" confirm < query.json
```

Stdin is strict UTF-8 JSON up to 16 KiB with exact keys `{version: 1, source, task, skill, difficulty, profile, baseline, candidate}`, where `baseline` and `candidate` are distinct one-element arrays sharing the same `role`.

Success emits one JSON line on stdout with keys `{version, project, digest, asOf, query, count, band, exclusions, pairs, holds, metrics}` and makes zero writes. Failures emit no stdout and one fixed stderr line with no reflected paths or values: `1` (`no store`), `2` (`invalid`), `3` (`conflict` for stale digest, active `.lock` or `.stage`, concurrent change, or UTC midnight rollover), `4` (`private store unsupported`), `5` (`unsupported version` leaving originals intact), and `6` (`io error`).

## Limitations and rollback

- **Limitations.** The CLI checks structural validity, exact configuration equality, UTC calendar age, and deterministic arithmetic over the committed store. It cannot verify private mapping accuracy, whether observations were omitted before recording, or real-world independence of assignments; those remain user-verified preconditions.
- **Rollback.** Stop invoking `qualify` and continue using curated model choices from `references/model-table.md`. Existing 8A observation stores remain readable unchanged via `references/observations.md`, routing can be disabled independently, and never migrate records on downgrade.

## Runnable synthetic example

Run this offline synthetic rehearsal outside Git after obtaining separate explicit user approval for each 8A seed write and for the final `qualify` query. Dates are computed relative to the current UTC day so the example never depends on hardcoded calendar dates:

```bash
(
  set -euC
  umask 077

  STORE_DIR="<abs-private-dir>"
  CLI="<skill-dir>/scripts/observations.mjs"
  PROJECT="0123456789abcdef0123456789abcdef"

  mkdir -m 0700 "$STORE_DIR"
  chmod 0700 "$STORE_DIR"

  FRESH_DAY=$(node -e 'console.log(new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10))')
  STALE_DAY=$(node -e 'console.log(new Date(Date.now() - 95 * 86400000).toISOString().slice(0, 10))')

  # Approval 1: seed fresh baseline observation via 8A record
  REC1=$(node "$CLI" record "$STORE_DIR" "$PROJECT" absent confirm <<JSON
{"id":"11111111111111111111111111111111","source":"controlled","day":"$FRESH_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":1,"mandatory":true,"critical":true,"durationMs":12000,"tokens":3200,"subscription":false,"estimateMicros":null,"costMicros":1200,"unit":"USD","quota":null}
JSON
  )
  DIGEST=$(printf '%s' "$REC1" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

  # Approval 2: seed fresh candidate observation on the same (source, assignment, trial)
  REC2=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"22222222222222222222222222222222","source":"controlled","day":"$FRESH_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":9000,"tokens":2800,"subscription":false,"estimateMicros":null,"costMicros":900,"unit":"USD","quota":null}
JSON
  )
  DIGEST=$(printf '%s' "$REC2" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

  # Approval 3: seed one expired pair (aged 95 UTC days) to demonstrate stale exclusion
  REC3=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"33333333333333333333333333333333","source":"controlled","day":"$STALE_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"10101010101010101010101010101010","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":12000,"tokens":3200,"subscription":false,"estimateMicros":null,"costMicros":1200,"unit":"USD","quota":null}
JSON
  )
  DIGEST=$(printf '%s' "$REC3" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

  REC4=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"44444444444444444444444444444444","source":"controlled","day":"$STALE_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"10101010101010101010101010101010","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":9000,"tokens":2800,"subscription":false,"estimateMicros":null,"costMicros":900,"unit":"USD","quota":null}
JSON
  )
  DIGEST=$(printf '%s' "$REC4" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

  # Approval 4: qualify comparable evidence using the digest from the latest 8A receipt (no full read)
  node "$CLI" qualify "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<'JSON'
{"version":1,"source":"controlled","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","difficulty":"medium","profile":"Standard","baseline":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"candidate":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}]}
JSON
)
```
