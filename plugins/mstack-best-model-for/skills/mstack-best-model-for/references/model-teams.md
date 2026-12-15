# Whole-team empirical comparison and opt-in team selection (schema v1)

This reference governs explicit direct user-mode comparison (`qualify-team`), explicit opt-in team selection (`select-team`), and manual controlled team evidence preparation for intact reviewer teams and role pairings via `scripts/observations.mjs`. Called mode and ordinary model recommendations never load this file or read observation storage. Curated choices from `references/model-table.md`, the ten-column result block for solo callers, unrelated observation, learning, specialization, and solo selection settings, and every default stay unchanged. No default change, no live eligibility claim, and no percentage claim without a denominator are made here (R1-S1 standalone scoring remains unaffected).

## Supported whole-team configurations and attribution boundaries

- **Fixed role sequences only.** Accept only exact ordered slot sequences matching across `baseline` and `candidate`:
  - `[developer, reviewer]`
  - `[planner, developer]`
  - `[developer, designer]` (where `designer` means independent acceptance or test designer)
  - 2 to 6 reviewer or specialist slots (any combination of `reviewer` and `specialist` roles)
- **Exact identity at every slot, never mixed across sides.** Match exact 8A `{vendor, model, version, effort, role}` at every slot index. Preserve repeated identical slots without collapsing them. Prohibit comparing mere permutations of an identical multiset for general reviewer-only teams and for mixed reviewer/specialist teams where every `specialist` slot is unchanged and only general `reviewer` slots swap. Specialist slots carry fixed distinct focus by assignment index, so genuine model reassignments or permutations across distinct specialist focuses are permitted.
- **No individual attribution in either direction.** Never credit a team outcome or pair gain to one member, even when only one slot changed. Never pool team observations into solo scores (`qualify`) or solo observations into team scores (`qualify-team`). Exclude all other sizes, roles, outsiders, version mismatches, and effort mismatches via the deterministic frontier (`team` shape -> `role` -> `team` vendor/model across all slots without mixing sides -> `modelVersion` -> `effort`). Keep `controlled` and `live` observations strictly separate.
- **Single-client local operation and unchanged settings.** One client is sufficient; disclose any single-client limitation clearly while keeping unrelated observation, learning, specialization, and solo selection settings unchanged. No new runtime dependencies, no execution, no automatic transfer to `mstack-build`, no called-mode change, and no new mandatory workflow.

## Scope, static mapping, focus attestation, and distinct approvals

- **Reuse 8B and 8D boundaries.** Reuse `references/model-evidence.md` scope, digest provenance (without requiring a full read), and aggregate exclusion/pair-ID disclosure rules for `qualify-team`, and reuse all `references/model-preferences.md` and `references/model-advice.md` constraints before `select-team`, including missing-input handling (ask once in one question and stop without assuming values or touching storage when task, configurations, or required approvals are missing). Never read `private-observations/*` before explicit user approval.
- **Predeclared workflow task and static project-local mapping.** Predeclare one `task` for the entire workflow outcome (`development` for producing a change, `review` for reviewing it), constant across the assignment. Maintain a current static project-local opaque ID mapping outside Git translating opaque `model`, `version`, `skill`, `assignment`, and `trial` IDs, and explicitly confirm every fixed role/slot identity before running any command.
- **Predeclared distinct specialist focus by assignment slot (caller attestation, not machine verification).** Under the user-held private 8A mapping, predeclare the fixed mode and distinct specialist focus by assignment slot for the comparable project scope. Verify all included records against that mapping before CLI use. Reject uncertain, reordered, or mixed provenance, including legacy records without focus proof or unverifiable specialist focus. Any focus change requires separate evidence and a fresh scope. This check relies on caller attestation, not machine verification, and every team output must state that specialist focus relies on the caller's word, not machine checks.
- **Manual controlled team evidence preparation.** Reachable on an explicit direct user request (or via `mstack-auto`) to prepare controlled team observations from an independently verified result. Re-apply every reporting-time attribution limit:
  - Exclude `factor: "review mode"` runs, changes of focus or mode inside a scope, roles without an explicit confirmed one-to-one mapping (including `general` to `reviewer`, with no silent relabeling), replay runs (keep replay synthetic and reject it for empirical evidence), missing or partial results (withhold eligibility and disclose blockers rather than drop failures), and unknown assignment identity.
  - Require current matched assignment, trial, whole-team configuration in fixed slot order (`role`, `source`, `effort`), validated quality and compliance, scope, approvals, and predeclared correctness criteria.
  - Count distinct confirmed findings once at team level, never credit unique, shared, or duplicate diagnostic counts as individual model gain, and never treat a diagnostic solo contribution as an independent solo trial. Real verified failed or rejected outcomes remain evidence.
  - The existing benchmark review runner does not evaluate development, planning, or test-designer pairs; use independent controlled or live evidence from the verified original workflow for those.
  - Recording any prepared observation requires separate explicit 8A record approval under `references/observations.md`.
- **Per-member validation before `select-team`.** Before any consented store read, verify every active slot on both sides against `references/model-table.md`, current vendor eligibility from `mstack-vendors` by installed skill name (or verified current result) for covered jobs or user-confirmed authorized availability outside covered jobs, `never` and `max effort` limits, exclusion of writers, independence obligations, task fit, availability, fresh caller-attested whole-team 5D budget checks (`FIT`) covering the entire team for identical ordered items and state (never single-role checks; explicitly confirmed `off` on both sides is permitted, active or unconfirmed limits pause as `unknown`, and mixed `off` on one side versus any active budget state on the other is rejected as `invalid` before any store read), and per-slot expensive/premium approval (every expensive slot requires its own `approved: true`, never transferred from another slot). Never infer authority or use supplied results instead of verified sources.
- **Distinct explicit team selection approval.** Team selection requires `select-team` with fresh `optIn: true` and distinct explicit user team selection approval per configuration (separate from 8D solo selection approval, per-slot expensive approvals, proposed policy and whole-team budget confirmation, and observation store access approval including side-specific aggregate mandatory/critical failure disclosure). Recheck every constraint, approval, mapping, eligibility, and budget on change and resume.

## CLI contracts, exact gate order, and exit codes

```bash
node "<skill-dir>/scripts/observations.mjs" qualify-team "<dir>" "<project>" "<expected>" confirm < query.json
node "<skill-dir>/scripts/observations.mjs" select-team "<dir>" "<project>" "<expected>" confirm < select.json
```

- **`qualify-team`:** strict 16 KiB UTF-8 stdin matching 8B `query` plus `"attribution":"team"` and ordered team arrays (`2..6` slots) for `baseline` and `candidate`. Returns the exact 8B evidence object with top-level `"attribution":"team"`, zero writes, and no recommendation.
- **`select-team`:** strict 16 KiB UTF-8 stdin matching 8D `{version:1, query, policy, optIn:true, preference, budget}`, where `query` is the `qualify-team` query and `policy` holds `{choice, baseline, candidate}` with ordered arrays of 8C seven-boolean side objects matching team arity. Lengths, every policy key, and whole-team budget consistency (both sides `off`, or both sides active/attested — rejecting mixed `off` versus any active budget state with exit `2` `invalid`) are validated before any read.
- **Whole-side gate collapse and exact gate order (zero store reads on priorities 1 to 5):** Each core field (`rules`, `limits`, `permitted`, `available`, `quality`) is `true` iff every slot on that side is `true`; `expensive` is `true` if any slot is expensive; `approved` is `true` iff every expensive slot has its own `approved: true`. No individual slot failure index appears in the report. Exact gate order:
  1. Any baseline core gate `false` -> `status: "no model fits"`, `selected: null`, `evidence: null`.
  2. Baseline budget `PAUSE` or `unknown` -> `status: "pause"`, `selected: null`, `evidence: null`.
  3. Baseline budget `WAIT` -> `status: "wait"`, `selected: null`, `evidence: null`.
  4. Baseline expensive with any expensive slot unapproved -> `status: "approval pending"`, `selected: null`, `evidence: null`.
  5. Candidate gate failure (including unapproved expensive slot or candidate budget) or `choice` in `named`/`tier` (`exact_choice` locks the baseline across the whole team) -> `status: "fallback"`, `selected: "baseline"`, `evidence: null`.
  6. Both sides pass and `choice` is `curated` -> read-only `qualify-team` evaluation returning `status: "selected"` (`selected: "candidate"`) or `status: "fallback"` (`selected: "baseline"`) with `evidence` equal to the exact `qualify-team` report and top-level `"attribution":"team"`.
- **Exit codes:** unchanged from 8A–8D (`1` `no store`, `2` `invalid`, `3` `conflict`, `4` `private store unsupported`, `5` `unsupported version` intact, `6` `io error`; zero stdout on failure).

## Output format (indivisible team result, no 8D build handoff)

- Emit team results with metrics, details, or selection reasons only under approved disclosure.
- **No ten-column rows for teams.** Selection is a single indivisible recommendation identified by all ordered slots, never a table of individually selectable winners. Ordinary solo callers retain the unchanged ten-column `## mstack-best-model-for result` block.
- Begin every authorized team output with this exact sentence:

```text
This result applies to the whole team only.
```

- Follow that sentence with the exact fields of the operation that ran (never invent selector fields for non-selection operations):
  - **Team selection (`select-team`):**
    1. `status`, ordered `reasons`, and effective `preference` (and when `evidence` is `null` or no approved evidence was evaluated, explicitly state that no observation evidence was used and why, never fabricating dates, digests, or counts).
    2. Selected ordered full slot identities (`slot`, `role`, `vendor`, `model`, `version`, `effort`) from the private local mapping, or `none` when `selected` is `null`.
    3. Approved whole-team metrics and evidence summary (`digest`, `asOf`, `count`, `band`, `holds`, `exclusions`, unavailable measures) when evaluated.
    4. Explicit limitation line: `Specialist focus relies on the caller's word, not machine checks.` (plus single-client disclosure when applicable, and unknown cost/quota disclosures per R21-S2).
  - **Team qualification (`qualify-team`, inspection only):**
    1. Exact `qualify-team` fields only (`project`, `digest`, `asOf`, ordered `baseline` and `candidate` slot identities from the private local mapping, independent assignment `count`, `band`, `holds`, aggregate `exclusions`, authorized `pairs`, and directional `metrics`), explicitly stating that no team is recommended or selected and emitting **no invented selector `status` or `reasons` fields**.
    2. Explicit limitation line: `Specialist focus relies on the caller's word, not machine checks.` (plus single-client disclosure when applicable, and unknown cost/quota disclosures per R21-S2).
  - **Manual controlled team evidence preparation:**
    1. Either the exact sanitized 21-field whole-team observation payload with ordered full slot identities and provenance summary (`source`, `task`, `skill`, `assignment`, `trial`, `difficulty`, `profile`, `mandatory`, `critical`, predeclared correctness criteria) paused for separate explicit 8A record approval before any write, or an explicit exclusion/blocker disclosure if ineligible — emitting **no invented selector `status`, `reasons`, or `selected` fields**.
    2. Explicit limitation line: `Specialist focus relies on the caller's word, not machine checks.` (plus single-client and unknown cost/quota disclosures when applicable).
- **Never accept or return a team selection as an 8D `mstack-build` handoff.** An 8D handoff requires one unchanged ten-column individual row and a single role, neither of which a team selection provides.

## Limitations and rollback

- **Limitations.** Local single-client operation using Node.js 18+ built-ins and Git only, zero writes, zero network calls, zero client execution. Specialist focus mapping relies on caller attestation, not machine verification. Live host trials remain `BLOCKED` until separately authorized, no default change is made, no live eligibility is claimed, and no percentage claim is made without a valid denominator.
- **Manual benchmark evidence handoff.** To compare one optimization preference for intact teams against curated choices on matched unseen holdouts, pass normalized whole-team decision projections through a manual user-approved handoff to `mstack-benchmark` by skill name only (keep holdout case IDs disjoint from observations used for selection or tuning, preserve whole-team attribution without member credit, and never read observation storage automatically across packages).
- **Rollback.** Disable only team recommendations (`select-team`) and their routing while retaining read-only `qualify-team` inspection, existing 8A observation stores, individual 8B/8C/8D requests, reviewer attribution diagnostics, independent approvals, and curated defaults without migration.

## Runnable synthetic example

Run this offline synthetic rehearsal in private scratch outside Git after obtaining separate explicit user approvals for seeding, `qualify-team`, and `select-team`. Dates are computed relative to the current UTC day:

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

  # Approval 1: seed 30 synthetic matched fresh [developer, reviewer] team pairs via 8A record
  i=0
  while [ "$i" -lt 30 ]; do
    A_ID=$(printf 'a%031x' "$i")
    T_ID=$(printf 'b%031x' "$i")
    B_OBS=$(printf 'c%031x' "$i")
    C_OBS=$(printf 'd%031x' "$i")

    REC_B=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"$B_OBS","source":"controlled","day":"$FRESH_DAY","task":"development","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"$A_ID","trial":"$T_ID","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"11111111111111111111111111111111","version":"22222222222222222222222222222222","effort":"high","role":"developer"},{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"failed","corrections":1,"mandatory":true,"critical":true,"durationMs":14000,"tokens":4200,"subscription":false,"estimateMicros":null,"costMicros":2400,"unit":"USD","quota":null}
JSON
    )
    DIGEST=$(printf '%s' "$REC_B" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

    REC_C=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"$C_OBS","source":"controlled","day":"$FRESH_DAY","task":"development","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"$A_ID","trial":"$T_ID","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"11111111111111111111111111111111","version":"22222222222222222222222222222222","effort":"high","role":"developer"},{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":10000,"tokens":3600,"subscription":false,"estimateMicros":null,"costMicros":1600,"unit":"USD","quota":null}
JSON
    )
    DIGEST=$(printf '%s' "$REC_C" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')
    i=$((i + 1))
  done

  # Approval 2: qualify whole-team evidence without individual attribution
  node "$CLI" qualify-team "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<'JSON' > /dev/null
{"version":1,"source":"controlled","task":"development","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","difficulty":"medium","profile":"Standard","attribution":"team","baseline":[{"vendor":"claude","model":"11111111111111111111111111111111","version":"22222222222222222222222222222222","effort":"high","role":"developer"},{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"candidate":[{"vendor":"claude","model":"11111111111111111111111111111111","version":"22222222222222222222222222222222","effort":"high","role":"developer"},{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}]}
JSON

  # Approval 3: opt into whole-team selection under Economy with confirmed off budgets
  node "$CLI" select-team "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<'JSON'
{"version":1,"query":{"version":1,"source":"controlled","task":"development","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","difficulty":"medium","profile":"Standard","attribution":"team","baseline":[{"vendor":"claude","model":"11111111111111111111111111111111","version":"22222222222222222222222222222222","effort":"high","role":"developer"},{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"candidate":[{"vendor":"claude","model":"11111111111111111111111111111111","version":"22222222222222222222222222222222","effort":"high","role":"developer"},{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}]},"policy":{"choice":"curated","baseline":[{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false},{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false}],"candidate":[{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false},{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false}]},"optIn":true,"preference":"Economy","budget":{"baseline":"off","candidate":"off"}}
JSON
)
```
