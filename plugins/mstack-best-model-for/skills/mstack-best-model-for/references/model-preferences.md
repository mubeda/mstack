# Opt-in empirical model selection under preferences and budgets (schema v1)

This reference governs explicit direct user-mode empirical model selection via `scripts/observations.mjs select`. It compares one permitted baseline against one independently eligible second configuration under an explicit optimization preference (`Balanced`, `Quality`, `Speed`, or `Economy`) and current quality, approval, and budget constraints. Called mode and ordinary model recommendations never load this file or read observation storage. Curated choices from `references/model-table.md`, the ten-column result block, 8C advisory behavior, and every default stay unchanged. Selection is a recommendation only and never executes a model or grants execution authority.

## Opt-in boundaries, reused 8C rules, and distinct approvals

- **Explicit opt-in only.** Enter this workflow only in direct user mode on an explicit opt-in to empirical model selection for one private project. Never infer empirical selection from preference words alone (such as "faster", "cheaper", "best quality", or "balanced"), saved observation data, an active execution profile, or prior evidence. Keep 8C empirical advice (`references/model-advice.md`), 8B evidence qualification (`references/model-evidence.md`), 8A observation management (`references/observations.md`), ordinary curated advice, and called mode separate.
- **Reuse 8C input gathering, eligibility, mapping, and disclosure rules.** Reuse `references/model-advice.md` for missing-input handling (ask once in a single turn and stop without assuming values or touching observation storage when task, vendor, or the second configuration is missing), current vendor eligibility (from `mstack-vendors` by installed skill name or a verified current result for the exact job, host, role, and workspace on applicable jobs, or user-confirmed authorized availability outside `mstack-vendors` job types, suppressing empirical selection to permitted curated fallback or `no model fits` if unknown or unavailable), `never` and `max effort` resolution, current project-local opaque ID mapping outside Git, trusted expected digest without requiring a full read, and evidence disclosure limits.
- **Resolve the permitted baseline first.** Apply `references/model-table.md`, mandatory rules, `never`, and `max effort` before calling `select`. The CLI maps supplied gates to outcomes and never searches for a fallback. Preserve explicit model, vendor, effort, and exact tier choices: `named` and `tier` always lock the baseline (`exact_choice`), and explicit vendor or effort bounds apply through `limits` on both sides.
- **Current budget attestation per side.** Accept only `off` (no active resource limit, which requires explicit user confirmation that no resource limits are active) or `FIT` (a fresh side-specific `mstack-build` 5D decision from the current workflow for the exact proposed next action using identical used and reserved state and each side's own proposed resource needs, without importing `mstack-build` files). Never treat `WAIT`, `PAUSE`, or `unknown` as fit. Standalone selection with active resource limits and no matching current 5D result pauses as `unknown`. Never pass raw monetary, token, or elapsed amounts on the CLI or in tracked logs. Candidate-only `WAIT` returns `fallback` and never authorizes dispatch; honor any queued obligation.
- **Four distinct explicit approvals before store access.** Stop before accessing observation storage or running `select` unless all four approvals hold explicitly:
  1. **Selection opt-in.** Explicit user opt-in to empirical model selection and the requested preference (`Balanced`, `Quality`, `Speed`, or `Economy`; omitted `null` uses `Balanced`).
  2. **Expensive or premium model approval on both sides.** Both an expensive baseline and an expensive candidate require explicit approval (`approved: true`) for selection. Pending approval (`expensive: true`, `approved: false`) is distinct from explicit denial (`permitted: false`). Reuse an existing approval only when it covers the identical model, effort, role, scope, and operation. Never infer approval from 8C advice, never reuse approval for a new execution scope, and always preserve `mstack-build`'s separate expensive-model question after role selection.
  3. **Proposed policy and budget states.** Explicit confirmation of the proposed policy (`choice` and all seven attested booleans per side) and per-side budget state (`off`, `FIT`, `WAIT`, `PAUSE`, or `unknown`). Policy booleans attest current independently verified obligations and never grant consent.
  4. **Observation store access.** Separate explicit user approval naming the exact 8B query, exact 32-character lowercase hex project ID, canonical private `0700` directory outside Git, trusted 64-character lowercase hex store digest (without requiring a full read), current project-local mapping, evidence completeness and independence, authorization for project-wide aggregate exclusions and in-scope pair IDs, and side-specific aggregate mandatory and critical failure disclosure.
- **Recheck on change and resume.** Verify actual active constraints, quality obligations, approvals, authority, vendor eligibility, and budgets for both configurations now and again on resume. Never assume unavailable information, never read `private-observations/*` before approval, and never execute external clients.

## CLI contract, status precedence, and ordered reason codes

```bash
node "<skill-dir>/scripts/observations.mjs" select "<dir>" "<project>" "<expected>" confirm < select.json
```

- **Arguments and strict stdin.** Requires canonical absolute POSIX `<dir>`, 32-character lowercase hex `<project>`, singular 64-character lowercase hex `<expected>` digest, and literal `confirm`. Stdin is strict UTF-8 JSON up to 16 KiB with exact keys `{version: 1, query, policy, optIn: true, preference, budget}`, where `query` and `policy` match 8C exactly, `optIn` must be literal `true`, `preference` is `null` (emits `Balanced`) or one of `Balanced`, `Quality`, `Speed`, `Economy`, and `budget` has exact keys `{baseline, candidate}` with values in `off`, `FIT`, `WAIT`, `PAUSE`, `unknown`. Supplied evidence, writes, and model execution are forbidden.
- **Success JSON `{version: 1, preference, status, selected, reasons, evidence}`.**
  - `preference` is the effective preference (`Balanced`, `Quality`, `Speed`, or `Economy`; both `null` and explicit `Balanced` emit `Balanced`).
  - `selected` is `"candidate"` for `selected`, `"baseline"` for `fallback`, and `null` for `no model fits`, `pause`, `wait`, or `approval pending`.
  - `evidence` is `null` on every gate outcome (with zero filesystem reads) and the exact unchanged 8B `qualify` report whenever evidence is evaluated.
  - Errors match 8A/8B/8C (`1` `no store`, `2` `invalid`, `3` `conflict`, `4` `private store unsupported`, `5` `unsupported version` intact, `6` `io error`, zero stdout on failure). Never select a model after nonzero or malformed output.

### Ordered status precedence

| Priority | Condition | Status | `selected` | Store read |
|---|---|---|---|---|
| 1 | Any baseline core gate false (`rules`, `limits`, `permitted`, `available`, `quality`) | `no model fits` | `null` | none |
| 2 | Baseline budget is `PAUSE` or `unknown` | `pause` | `null` | none |
| 3 | Baseline budget is `WAIT` (queues only in `mstack-build` under existing rules) | `wait` | `null` | none |
| 4 | Baseline is expensive with `approved: false` | `approval pending` | `null` | none |
| 5 | Baseline is eligible, and either any candidate gate fails (including `candidate_approval` or candidate budget) or `choice` is `named` or `tier` | `fallback` | `"baseline"` | none |
| 6 | Both sides pass all gates, `choice` is `curated`, and any evidence reason applies | `fallback` | `"baseline"` | read-only |
| 7 | Both sides pass all gates, `choice` is `curated`, and all evidence and preference checks pass | `selected` | `"candidate"` | read-only |

### Ordered reason codes

1. **Choice code (always first):** `choice_<choice>` (`choice_curated`, `choice_named`, or `choice_tier`).
2. **Gate failure codes (only on priorities 1 to 5, exact order):**
   - Applicable baseline failures in order: `baseline_rules`, `baseline_limits`, `baseline_permitted`, `baseline_available`, `baseline_quality`, `baseline_approval`, `baseline_budget_<state>` (`wait`, `pause`, or `unknown`).
   - Applicable candidate failures in order: `candidate_rules`, `candidate_limits`, `candidate_permitted`, `candidate_available`, `candidate_quality`, `candidate_approval`, `candidate_budget_<state>` (`wait`, `pause`, or `unknown`).
   - Lock code last when `choice` is `named` or `tier`: `exact_choice`.
3. **Evidence reason codes (only on priorities 6 and 7, exact order after `choice_curated`):**
   - `insufficient_count`: fewer than 30 independent complete assignments (only `qualified` or `fine` bands permit selection).
   - `hold_active`: any 8B hold is active (including `mandatory_unverified`, `critical_unverified`, `incomplete_coverage`, `mandatory_failed`, or `critical_failed`).
   - `baseline_mandatory_failed`: at least one fresh in-scope baseline observation recorded `mandatory: false` (same expiry, completeness, and hold rules including unmatched observations).
   - `baseline_critical_failed`: at least one fresh in-scope baseline observation recorded `critical: false`.
   - `candidate_mandatory_failed`: at least one fresh in-scope candidate observation recorded `mandatory: false`.
   - `candidate_critical_failed`: at least one fresh in-scope candidate observation recorded `critical: false`.
   - `quality_loss`: candidate unacceptable assignment count or failed-or-rejected assignment count exceeds baseline.
   - `trial_conflict`: within-assignment trial direction reversal on quality (always), speed (for `Speed` and `Balanced`), or economy (for `Economy` and `Balanced`).
   - `preference_unsupported`: the requested preference's directional or median requirement is unmet (also set on zero pairs without comparing missing measures).
   - Otherwise `supported` (alone after `choice_curated`).

### Preference criteria (after quality floor and >= 30 unheld pairs)

- **Quality:** requires `metrics.quality.signal === "candidate"` without optimizing unrelated speed or cost metrics.
- **Speed:** requires `metrics.speed.signal === "candidate"` at the quality floor without optimizing unrelated cost metrics.
- **Economy:** requires `metrics.economy.signal === "candidate"` on comparable actual incremental `costMicros` in one common currency `unit` only (never `estimateMicros`, imputed subscription prices, or `quota`). No percentage claim without a valid denominator.
- **Balanced:** requires a strict `"candidate"` signal on at least one of quality, speed, or economy, no `"baseline"` signal on any metric, complete comparable actual `costMicros` (with one common currency `unit`) and `durationMs` on both sides, candidate median cost and duration no higher than baseline by exact `BigInt` rational comparison (including measured `0`; unavailable measures never imply free usage), and no quality, speed, or cost trial reversal.

## Output format

1. **When no approved evidence was evaluated (`evidence: null`, pre-CLI stop, exact-choice lock, gate failure, `no model fits`, `wait`, `pause`, or `approval pending`):** before any result block, state the status, reason codes and explanation, effective preference, per-side budget state, and current vendor eligibility. Explicitly state that no observation evidence was used and why. Never fabricate dates, digests, counts, bands, or metrics, never name a forbidden or disallowed alternative, and never recommend an unapproved model. For `fallback` with an eligible baseline (locked baseline or candidate gate failure), end with the unchanged ten-column `## mstack-best-model-for result` block containing ONLY the permitted `baseline` row; for `no model fits`, end with the unchanged ten-column `no model fits` row; for `wait`, `pause`, or `approval pending`, explain the block and required user action without returning an active model row or substituting models.
2. **When approved evidence was evaluated (`selected` or evidence-based `fallback` with non-null `evidence`):** before the unchanged ten-column `## mstack-best-model-for result` block, state the selection or fallback reason, effective preference, per-side budget state, current vendor eligibility, traceable evidence summary from the CLI response (store digest, UTC `asOf` date, independent assignment count, band, holds, unavailable measures, estimates kept distinct from actual costs, and any restrictions), and the eligible non-selected alternative from the private local mapping. End with the unchanged ten-column result block containing ONLY the selected row (`candidate` on `selected`, `baseline` on `fallback`).
3. **In every outcome:** unknown cost and remaining quota remain unknown. Keep the existing stale-table warning whenever `references/model-table.md` is more than three months old. Selection carries no implicit grant for use, execution, or spending.

## Limitations and rollback

- **Limitations.** Single-client local operation using Node.js 18+ built-ins and Git only, with zero writes, zero network calls, and zero client execution. A baseline with an active hold blocks switching for up to 90 days, `Balanced` cannot select for subscription-only records without comparable actual costs, and `off` requires explicit user confirmation that no resource limits are active. Live host trials remain `BLOCKED` until separately authorized, and no default or rollout promotion is claimed.
- **Manual benchmark evidence handoff.** To compare one optimization preference against curated choices on matched unseen holdouts, pass normalized decision projections through a manual user-approved handoff to `mstack-benchmark` by skill name only (keep holdout case IDs disjoint from observations used for selection or tuning, and never read observation storage automatically across packages).
- **Rollback.** Stop requesting empirical model selection, disregard proposed empirical choices on resume, and continue using permitted curated choices from `references/model-table.md`. Stored 8A observations and `mstack-build` profile or budget records stay intact without migration.

## Runnable synthetic example

Run this offline synthetic rehearsal in private scratch outside Git after obtaining separate explicit user approvals for seeding and for `select`. Dates are computed relative to the current UTC day:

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
  DIGEST="absent"

  # Approval 1: seed 30 synthetic matched fresh pairs via 8A record
  i=0
  while [ "$i" -lt 30 ]; do
    A_ID=$(printf 'a%031x' "$i")
    T_ID=$(printf 'b%031x' "$i")
    B_OBS=$(printf 'c%031x' "$i")
    C_OBS=$(printf 'd%031x' "$i")

    REC_B=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"$B_OBS","source":"controlled","day":"$FRESH_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"$A_ID","trial":"$T_ID","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":10000,"tokens":3000,"subscription":false,"estimateMicros":null,"costMicros":1200,"unit":"USD","quota":null}
JSON
    )
    DIGEST=$(printf '%s' "$REC_B" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

    REC_C=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"$C_OBS","source":"controlled","day":"$FRESH_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"$A_ID","trial":"$T_ID","difficulty":"medium","profile":"Standard","team":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":10000,"tokens":2800,"subscription":false,"estimateMicros":null,"costMicros":900,"unit":"USD","quota":null}
JSON
    )
    DIGEST=$(printf '%s' "$REC_C" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')
    i=$((i + 1))
  done

  # Approval 2: opt into empirical selection under Economy with confirmed FIT budgets
  node "$CLI" select "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<'JSON'
{"version":1,"query":{"version":1,"source":"controlled","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","difficulty":"medium","profile":"Standard","baseline":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"candidate":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}]},"policy":{"choice":"curated","baseline":{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false},"candidate":{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false}},"optIn":true,"preference":"Economy","budget":{"baseline":"FIT","candidate":"FIT"}}
JSON
)
```
