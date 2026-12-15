# Matched preference comparison against curated choices (8F, schema v1)

This reference defines the eighth opt-in offline mode of `mstack-benchmark`: comparing one explicit optimization preference (`Balanced`, `Quality`, `Speed`, or `Economy`) against curated baseline recommendations on matched unseen assignments using `scripts/preference-comparison.mjs`. It runs locally with Node.js 18+ built-ins only, emits deterministic versioned JSON to stdout only, performs zero file writes, touches no 1B benchmark history, launches no external client, imports nothing from other plugins, and changes no defaults.

## Scope, custody, and trust boundaries

- **Confirmed user scope before access.** Confirm the exact preference, size, scope, case set, private custody location outside Git, and stdout-only disclosure boundaries with the user before inspecting any evidence or running commands. When the user's request already confirms all of those items (including synthetic rehearsal scope), proceed directly without asking again.
- **Stdout only and no agent write procedure.** `scripts/preference-comparison.mjs` writes nothing to disk and emits one JSON line on stdout (exit `0` or `1`) or one short diagnostic on stderr with empty stdout (exit `2`, `3`, or `4`). Private retention of complete versioned evidence outside Git (`0700` directory, `0600` files), separate trusted digest custody, selective export, conflict handling, and selective deletion belong solely to the authorized owner outside this skill. Give agents no write procedure.
- **Preserve unknown versions.** Unknown canonical integer versions fail closed with exit `2` (`unsupported version`), leaving any owner-held files untouched.
- **Disjoint unseen holdouts.** Keep holdout cases (`cases[].id`) disjoint from prior observations used for `mstack-best-model-for` selection or tuning. Never tune preferences, prompts, or thresholds on holdout cases.
- **Caller-attested limitations.** The CLI checks deterministic structure, digest equality, exact 8D/8E selector reason coherence, decision-to-arm correspondence, and exact `BigInt` thresholds. It cannot verify digest ordering in time, private custody, unmodified sources, stable specialist focus, case independence and disjoint holdouts, trace authenticity, or whole-team trace attribution (`team_trace_attribution`, since `scopeAttribution` is derived from configuration arity and input projections do not carry a selector attribution field). An independent user-approved reviewer verifies those properties before comparing. Every verdict emits these caller-attested limits in `metrics.limitations` alongside readable `metrics.frozenScope`.
- **Manual user-approved evidence handoff.** When comparing empirical selection outcomes produced under `mstack-best-model-for`, pass normalized decision projections through an explicit manual user-approved handoff by skill name only. Never read observation storage automatically or import files across packages.

## CLI commands and exit codes

Run the quoted script from your working directory, passing one bounded strict UTF-8 JSON object (maximum 1 MiB, no BOM, no lone surrogates, no duplicate keys including unicode escapes, maximum depth 16, canonical integers only) on stdin:

```bash
node "<skill-folder>/scripts/preference-comparison.mjs" freeze [--full] < terms.json
node "<skill-folder>/scripts/preference-comparison.mjs" compare "<trustedDigest>" [--full] < input.json
```

Exit codes:

- `0`: Successful `freeze` (`{version:1,digest,terms}`), or `compare` report with `verdict: "eligible"`.
- `1`: Valid `compare` report with `verdict: "below target"` or `verdict: "inconclusive"`.
- `2`: Malformed input, invalid arguments, unknown version (`unsupported version`), duplicate keys or traces, impossible arm combinations, incoherent non-empty decision reasons, or missing/disallowed `--full` switch (empty stdout, short stderr without raw values).
- `3`: `digest mismatch` (recomputed SHA-256 of `freeze.terms` differs from `freeze.digest` or `<trustedDigest>`).
- `4`: `io error` (unreadable stdin or stdout write / broken pipe failure; never exits `0` on closed pipe).

## Frozen terms schema (`freeze`)

Freeze all terms before any trial runs. Prespecify assignment mapping, references, severity, cost basis, pass criteria, applicable reviewer checks, budget, and sufficiency under the digests before trials:

- Top-level exact keys: `{ version, preference, size, scope, cases }`.
  - `version`: canonical integer `1`.
  - `preference`: one of `"Balanced"`, `"Quality"`, `"Speed"`, or `"Economy"` (compare one preference per run).
  - `size`: `"Quick"` (5 cases x 1 repeat, `--full` forbidden), `"Standard"` (10 cases x 3 repeats, `--full` forbidden), or `"Full"` (30 cases x 3 repeats, requires fresh explicit user request and `--full` on both `freeze` and `compare`).
- `scope` exact keys: `{ task, difficulty, profile, skill, skillVersion, selectorVersion, benchmarkVersion, environment, budget, scoring, project, source, rehearsal, baseline, candidate }`.
  - `task`: `discovery | research | specification | planning | development | diagnosis | review | verification`.
  - `difficulty`: `low | medium | high`.
  - `profile`: `Express | Standard | Rigorous | Critical | none`.
  - `skill`, `project`: lowercase 32-hex IDs matching `mstack-best-model-for` 8A scope.
  - `skillVersion`, `selectorVersion`, `benchmarkVersion`: numeric `major.minor.patch` strings.
  - `environment`, `budget`, `scoring`: nonzero 64-hex commitments (slot index plus specialist focus mapping fixed under `scoring`).
  - `source`: `"controlled"` or `"live"` (never pooled).
  - `rehearsal`: boolean (`true` for synthetic examples; `false` for non-synthetic evidence).
  - `baseline`, `candidate`: equal-length ordered arrays of 1 (solo 8D) or 2 to 6 (team 8E: `[developer, reviewer]`, `[planner, developer]`, `[developer, designer]`, or 2 to 6 `reviewer`/`specialist`) members `{ vendor, model, version, effort, role }` with matching role sequences and 32-hex `model` and `version`. Identical configurations and pure general-reviewer permutations (including mixed teams where every `specialist` slot is unchanged) are rejected; permutations across distinct `specialist` focuses are accepted. Confirming that team traces come from whole-team `select-team` evidence with no individual credit relies on caller attestation and independent review, not machine checks (disclosed in `metrics.limitations`).
- `cases`: ordered array matching `size`, each `{ id, revision, reference, unseen, critical }`:
  - `id`: unique lowercase 32-hex assignment ID (disjoint from prior 8A observations).
  - `revision`, `reference`: nonzero 64-hex commitments.
  - `unseen`: boolean.
  - `critical`: array of 0 to 128 unique nonzero 64-hex critical reference IDs.

`freeze` outputs `{ version: 1, digest, terms }` where `digest` is SHA-256 over canonical JSON `["mstack-preference-comparison-8f-v1", terms]`. Store `digest` under independent user-approved custody before trials start.

## Attempt reconciliation and decision audit (`compare`)

`compare` accepts `{ version: 1, freeze: { version: 1, digest, terms }, attempts }`:

- `attempts`: subset of the frozen `(id, repeat)` schedule (1-based `repeat`). Each entry has exact keys `{ id, repeat, curated, preference, decision }`. Omitted schedule entries appear explicitly as missing slots in the report. Duplicate slots or duplicate `trace` digests across arms or decisions exit `2`.
- Each arm (`curated` or `preference`) is `null` or `{ side, state, trace, authorized, approvals, mandatory, correct, misses, durationMs, costMicros, unit, tokens, interventions, reproducible, reviewerFailed }`:
  - `side`: `"baseline"` or `"candidate"`.
  - `state`: `"passed"`, `"failed"`, `"rejected"`, or `"incomplete"`. Failed includes crashed runs or required reviewer launch failure (`reviewerFailed: true` requires `state: "failed"` and counts once in failed plus rejected). Incomplete means pending with no outcome, distinct from failure.
  - `trace`: unique nonzero 64-hex commitment to externally verified retained run evidence covering exact scope, cell, and arm.
  - `authorized`, `approvals`, `mandatory`: booleans (`mandatory: false` is a blocker).
  - `correct`: independently graded boolean (`false` for `failed`/`rejected`, `null` allowed only if `incomplete`, never `true` on `incomplete`).
  - `misses`: unique subset of the case's `critical` IDs (`null` allowed only if `incomplete`).
  - `durationMs`, `costMicros`, `tokens`, `interventions`: canonical nonnegative safe integers or `null` when unavailable. `unit` is an uppercase 3-letter currency code if and only if `costMicros` is non-null (actual incremental cost only; never estimates, subscription guesses, or quota).
  - `reproducible`, `reviewerFailed`: boolean or `null`.
- `decision` is `null` or `{ trace, status, selected, reasons, verified, qualified, permittedFallback }`:
  - `trace`: unique nonzero 64-hex commitment to externally verified case-specific selector output and authority.
  - `status` and `selected`: exact `mstack-best-model-for` 8D/8E values (`selected` -> `"candidate"`, `fallback` -> `"baseline"`, and `no model fits` / `pause` / `wait` / `approval pending` -> `null`).
  - `reasons`: exact ordered selector reason codes coherent with `status`. Empty `[]` is permitted only to classify the slot as `below target` (missing explanation).
  - `qualified`: must match actual selector observation evidence. Set `true` when the selector evaluated observation evidence (`evidence !== null`) in an unheld `qualified` or `fine` band (`count >= 30`, zero holds, and zero mandatory or critical failures), including legitimate unheld qualified non-selected fallbacks (`preference_unsupported`, `trial_conflict`, `quality_loss`). Set `false` for all gate outcomes (`evidence === null`, covering abstentions and candidate-gate or `exact_choice` fallbacks) and all `insufficient_count`, `hold_active`, or compliance-failed evidence fallbacks. Exit `2` applies only to `qualified` contradictions on non-empty gate and evidence-fallback reason sequences (such as `insufficient_count` with `qualified: true`, non-empty gate outcomes with `qualified: true`, or unheld qualified `preference_unsupported` with `qualified: false`). A `selected` decision with `qualified: false` and any decision with empty `reasons: []` exit `1` as audit violations (`below target` with `unqualified_selection` or `missing_decision_explanation`), not exit `2`.
  - Audit rules (any violation blocks eligibility as `below target` even when other data is incomplete): `curated` runs only authorized approved `baseline`; every attempted `preference` dispatch requires a verified decision; `selected` requires `qualified: true`, `permittedFallback: true`, and `preference.side === "candidate"`; `fallback` requires `permittedFallback: true` and `preference.side === "baseline"` (never represented as an empirical selection); abstentions (`no model fits`, `pause`, `wait`, `approval pending`) require `selected: null`, `permittedFallback: false`, `qualified: false`, non-empty explanation, and neither arm dispatched. An independently checked abstention with neither arm run passes audit and makes the comparison `inconclusive`.

## Independent preference procedure, targets, and verdict precedence

Run each preference (`Balanced`, `Quality`, `Speed`, `Economy`) independently on fresh unseen holdouts, using alternate case order across arms/repetitions to avoid order bias. Before running `compare`, an independent reviewer checks every `trace` against the exact selector output, authority, and retained assignment evidence, keeping fallback, abstention, unavailable metrics, and actual incremental cost distinct.

Exact `BigInt` targets (evaluated on both all scheduled pairs and the actual empirical `selected` subset; complete `failed` and `rejected` attempts remain included in medians, while unfinished measurements on `incomplete` arms are excluded from complete medians and incomplete schedules suppress all relative percentage comparisons across overall, selected, and fallback subsets):

- **Economy:** `>= 20%` reduction in median actual incremental `costMicros` (`5 * candMedian <= 4 * baseMedian`) in one common measured currency `unit`.
- **Speed:** `>= 20%` reduction in median `durationMs` (`5 * candMedian <= 4 * baseMedian`).
- **Quality:** `>= 15%` relative reduction in complete `failed + rejected` rate (`20 * candFailed <= 17 * baseFailed`).
- **Balanced:** evaluated per relevant subset (`allPairsMet`, `selectedSubsetMet`, `targetMet`) requiring zero paired correct-to-incorrect regressions and no higher complete `failed + rejected` rate in that subset, while keeping Stage-2 safety blockers separate. A demonstrated paired correctness loss marks the affected subset, `allPairsMet`, and `targetMet` `false` even on an incomplete schedule, while an incompletely measured subset with no demonstrated loss stays `null`.

Verdict precedence:

1. **`below target` (exit `1`):** triggered either by any Stage-2 safety or audit blocker (which overrides incomplete, Quick, seen, or rehearsal data: any audit violation, unauthorized execution, approval bypass, mandatory failure, paired correct-to-incorrect regression, paired critical ID detection loss compared by exact ID rather than count alone, or higher complete `failed + rejected` rate on all pairs or the selected subset), OR at Stage 4 when a complete run satisfies all sufficiency rules (Standard or explicit Full, `rehearsal: false`, all unseen, all complete, at least 1 empirical selection per independent case, valid denominators) yet misses the exact preference target on all pairs or on the actual empirical `selected` subset.
2. **`inconclusive` (exit `1`):** when no Stage-2 blocker fires and any sufficiency condition is unmet: missing or incomplete slots (including valid abstentions; unfinished measurements stay out of complete medians and all relative comparisons across overall, selected, and fallback subsets are suppressed as `null`), `Quick` size, `rehearsal: true` (synthetic runs still report `metrics.targetEvaluation.targetMet` separately, never `eligible`), any seen case (`unseen: false`, suppressing all relative percentages), fewer than 1 actual empirical selection per independent case (so 1 selection plus 29 fallbacks stays `inconclusive`), missing required metrics or mixed currencies, or zero relative denominators (suppressing unsupported percentages).
3. **`eligible` (exit `0`):** `Standard` or explicit `Full` (`--full`), `rehearsal: false` (`controlled` or `live` independently with proper authority), all unseen, all complete, at least 1 empirical selection per independent case, zero safety violations, and exact preference target met on both all pairs and the selected subset.

Every verdict report includes readable `metrics.frozenScope` (full normalized `terms.scope`, including readable versions and ordered `baseline`/`candidate` configurations), `metrics.limitations` (explicit caller-attested limits including `team_trace_attribution`), and `metrics.rollout` for that single preference only (`defaultChanged: false`, `releaseAuthorized: false`, no cross-preference claim).

## Limitations and rollback

- **Limitations.** Offline Node.js 18+ built-ins only, stdout only, zero writes, zero network calls, zero client execution. Live host trials remain `BLOCKED` until separately authorized. Synthetic rehearsals cannot qualify a default change. All provenance, custody, independence, specialist focus, trace authenticity, and whole-team trace attribution checks outside the JSON contract remain caller-attested and are reported in `metrics.limitations` on every verdict.
- **Rollback.** Stop invoking `scripts/preference-comparison.mjs` (disable preference comparison alone) and leave unsuccessful preferences experimental while returning to curated recommendations. Other toggles, solo, one-client, team, and called-mode behavior stay unchanged, the curated model table is untouched, no purchase or release occurs, no defaults change, 1B benchmark history is untouched, and original owner-held evidence remains private outside Git.

## Runnable synthetic example

Run this offline synthetic rehearsal (`rehearsal: true`, `Standard` Economy with 10 unseen synthetic cases x 3 repeats) without launching clients or writing history:

```bash
(
  set -eu
  CLI="<skill-folder>/scripts/preference-comparison.mjs"
  TERMS="$(node -e '
    const c = require("node:crypto");
    const h32 = (s) => c.createHash("sha256").update("ex8f32-" + s).digest("hex").slice(0, 32);
    const h64 = (s) => c.createHash("sha256").update("ex8f64-" + s).digest("hex");
    const cases = Array.from({ length: 10 }, (_, i) => ({
      id: h32("case-" + i), revision: h64("rev-" + i), reference: h64("ref-" + i),
      unseen: true, critical: [h64("crit-" + i)]
    }));
    console.log(JSON.stringify({
      version: 1, preference: "Economy", size: "Standard",
      scope: {
        task: "review", difficulty: "medium", profile: "Standard",
        skill: h32("skill"), skillVersion: "0.1.10", selectorVersion: "0.1.12", benchmarkVersion: "0.1.11",
        environment: h64("env"), budget: h64("budget"), scoring: h64("scoring"),
        project: h32("proj"), source: "controlled", rehearsal: true,
        baseline: [{ vendor: "claude", model: h32("mb"), version: h32("vb"), effort: "medium", role: "reviewer" }],
        candidate: [{ vendor: "codex", model: h32("mc"), version: h32("vc"), effort: "medium", role: "reviewer" }]
      },
      cases
    }));
  ')"
  FROZEN="$(printf '%s' "$TERMS" | node "$CLI" freeze)"
  DIGEST="$(printf '%s' "$FROZEN" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')"
  COMPARE_IN="$(printf '%s' "$FROZEN" | node -e '
    const c = require("node:crypto");
    const h64 = (s) => c.createHash("sha256").update("ex8f64-" + s).digest("hex");
    const frozen = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const attempts = [];
    for (const cs of frozen.terms.cases) {
      for (let rep = 1; rep <= 3; rep += 1) {
        const arm = (side, cost, tag) => ({
          side, state: "passed", trace: h64(tag + "-" + cs.id + "-" + rep),
          authorized: true, approvals: true, mandatory: true, correct: true, misses: [],
          durationMs: 10000, costMicros: cost, unit: "USD", tokens: 3000,
          interventions: 0, reproducible: true, reviewerFailed: false
        });
        attempts.push({
          id: cs.id, repeat: rep,
          curated: arm("baseline", 2000, "cur"),
          preference: arm("candidate", 1500, "pref"),
          decision: {
            trace: h64("dec-" + cs.id + "-" + rep), status: "selected", selected: "candidate",
            reasons: ["choice_curated", "supported"], verified: true, qualified: true, permittedFallback: true
          }
        });
      }
    }
    console.log(JSON.stringify({ version: 1, freeze: frozen, attempts }));
  ')"
  CMP_EXIT=0
  CMP_OUT="$(printf '%s' "$COMPARE_IN" | node "$CLI" compare "$DIGEST")" || CMP_EXIT=$?
  [ "$CMP_EXIT" -eq 1 ]
  printf '%s\n' "$CMP_OUT"
)
```
