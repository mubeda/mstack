# Empirical model alternatives beside curated advice (schema v1)

This reference governs explicit direct user-mode empirical model advice via `scripts/observations.mjs advise`. It keeps the permitted existing choice active while optionally showing one comparable empirical alternative beside it. Called mode and ordinary model recommendations never load this file or read observation storage. Curated choices from `references/model-table.md`, the ten-column result block, and every default stay unchanged.

## Boundaries, routing, and explicit approval

- **Direct user mode only.** Enter this workflow only when the user explicitly asks for empirical model advice or an empirical alternative beside the current choice for one private project (explicit opt-in to empirical model selection under `Balanced`, `Quality`, `Speed`, or `Economy` belongs to `references/model-preferences.md` first). When a single direct request asks for both evidence qualification and empirical advice, handle it once here without double-invoking `references/model-evidence.md`. Plain evidence inspection without advice stays in `references/model-evidence.md`, plain record management stays in `references/observations.md`, and called mode never enters empirical model selection, empirical advice, evidence qualification, or observation management.
- **Stop on missing inputs.** If the task, vendor, or explicitly approved second configuration is missing, ask once in a single turn and stop without assuming values, reading observation storage, or running `scripts/observations.mjs`. Do not guess a curated baseline row or build a policy against an assumed task or vendor.
- **Resolve table, vendor eligibility, and effective limits before evidence.** Read `references/model-table.md` and apply existing table, `never`, and `max effort` procedures before inspecting any evidence. Preserve explicit model, effort, vendor, and exact tier requests. Resolve a permitted active curated, named, or tier choice first under all mandatory rules, including attested task or profile quality and verified required evaluations under existing rules only. Introduce no new quality floors or budget logic in 8C advice (8D empirical selection adds quality floors and budget gates through `references/model-preferences.md`).
- **Direct vendor eligibility source and unknown fallback.** Resolve vendor eligibility before any consented evidence access. For applicable jobs covered by `mstack-vendors` (code review, plan review, developer), obtain current vendor eligibility from `mstack-vendors` by installed skill name or from a verified current `mstack-vendors` result for the exact job, host, role, and workspace, without adding syntax or result fields to any shared skill. For tasks outside `mstack-vendors` job types, require explicit user-confirmed authorized availability. Never assume or infer availability from `references/model-table.md` or CLI flags. If vendor eligibility is unknown, unverified, or `mstack-vendors` is unavailable for an applicable job, suppress empirical advice, explain why, and preserve only the permitted curated fallback or `no model fits` without accessing observation storage. Keep this check optional for 8C advice and required for 8D selection (`references/model-preferences.md`), with no mandatory dependency or preflight for ordinary model selection, no dispatch outside 8C advice or 8D selection, no copied `mstack-vendors` rules, no invented vendor commands, and no broadening of user permissions.
- **No silent switches or fallback searches.** If the active choice is unavailable with no permissible fallback, or if an explicit choice is disallowed by a binding rule or limit, return `no model fits` under the unchanged ten-column result block format. Never silently switch models, never widen a binding limit, and never invoke `advise` to search for a fallback.
- **Eligible second configuration only.** Require one explicitly approved second configuration independently eligible for comparison under the same limits. The binding curated, named, or tier choice always governs the active model. Keep any alternative strictly informational, suppress it if comparing it violates an explicit instruction, and block incomplete evidence duties with a clear explanation instead of substituting.
- **Cost approvals and expensive models.** Require `rules`, `limits`, `permitted`, `available`, and `quality` true on both sides, and `approved` true when the candidate is expensive. For an expensive baseline, `approved` is informational for advice, preserving the ordinary row and its expensive warning; an explicit denial or binding prohibition fails `permitted` or `limits`. Never install, launch, purchase, or weaken expensive approvals, and never treat `approved: true` as permission to execute or substitute a model.
- **Separate explicit approval before store access.** Stop and obtain separate explicit user approval before accessing the observation store or running `advise`, naming the exact query (`source`, `task`, `skill`, `difficulty`, `profile`, single-member `baseline`, single-member `candidate` sharing one `role`), exact policy (`choice` and all seven booleans on `baseline` and `candidate`), exact 32-character lowercase hex project ID, confirmed canonical private `0700` directory outside Git, trusted 64-character lowercase hex store digest (from the latest approved 8A mutation receipt or trusted user-supplied SHA-256 without requiring a full read; full `inspect` or `export` needs separate whole-project approval), exact current project-local mapping outside Git, authorization to count project-wide aggregate exclusions and reveal pair IDs only for the two exact configurations in scope, and user confirmation of evidence completeness and independence (no selective removal, cherry picking, or hidden exclusions). Perform no direct reads of `private-observations/*` or any observation store file before approval; a query or policy the user provides inline for approval stays allowed.
- **No inferred consent and recheck on change.** Never infer consent from previous records, supplied files, command flags, prior 8A or 8B operations, conversation content, or model requests. Recheck scope and approvals on changes and resume. When evidence is unavailable or unauthorized, when a permission is revoked, or when a gate fails before CLI access, explain every applicable gate or conflict without running the CLI.
- **Stale table and conflicts.** Keep the existing stale-table warning whenever `references/model-table.md` is more than three months old. Explain every conflict between user limits, rules, availability, approvals, holds, or opposing metric directions.

## CLI contract and deterministic rules

```bash
node "<skill-dir>/scripts/observations.mjs" advise "<dir>" "<project>" "<expected>" confirm < advise.json
```

- **Arguments and strict stdin.** Arguments require a canonical absolute POSIX directory `<dir>`, 32-character lowercase hex `<project>`, singular 64-character lowercase hex `<expected>` digest, and literal `confirm`. Stdin is strict UTF-8 JSON up to 16 KiB with exact keys `{version: 1, query, policy}`, where `query` is the exact 8B qualification query and `policy` has exact keys `{choice, baseline, candidate}`. `choice` is `curated`, `named`, or `tier`, and each side holds exact booleans `{rules, limits, permitted, available, quality, expensive, approved}` bound by position to that side. Policy booleans attest current independently checked constraints and never grant authorization. Supplied evidence, writes, and model execution are forbidden.
- **Gate evaluation before filesystem access.** After syntactic validation of CLI arguments and stdin, the CLI checks policy gates before calling `stat` or reading the store. When `baseline` fails any of `rules`, `limits`, `permitted`, `available`, or `quality`, it returns `status: "no model fits"`, `active: null`, `alternative: null`, `evidence: null`, and every failed `baseline_*` and `candidate_*` gate in fixed order with zero project reads. When `baseline` passes and `candidate` fails any of `rules`, `limits`, `permitted`, `available`, `quality`, or `approval` (`expensive: true` and `approved: false`), it returns `status: "fallback"`, `active: "baseline"`, `alternative: null`, `evidence: null`, and every failed `candidate_*` gate with zero project reads.
- **In-memory 8B qualification and advisory criteria.** When both sides pass all gates, the CLI runs the exact 8B qualification in memory with the same access, digest, schema, UTC day, rollover, matching, disclosure, holds, conflict, and error rules (`1` `no store`, `2` `invalid`, `3` `conflict`, `4` `private store unsupported`, `5` `unsupported version` leaving originals intact, `6` `io error`; zero stdout on failure). On any nonzero exit, state the issue clearly and use the permitted curated choice only.
- **Success JSON `{version: 1, status, active, alternative, reasons, evidence}`.**
  - `reasons` starts with `choice_curated`, `choice_named`, or `choice_tier` for explanation only.
  - On gate failure, `reasons` appends every applicable `baseline_` then `candidate_` failure with suffix `rules`, `limits`, `permitted`, `available`, `quality`, or `approval`, and no other codes.
  - Otherwise, `reasons` appends every applicable evidence reason in exact order: `stale_only` (when `count === 0`, `exclusions.stale > 0`, and `exclusions.unmatched + exclusions.blocked + exclusions.incompleteAssignment === 0`, ignoring out-of-scope exclusions), `curated_band` (`count < 10`), `hold_active` (any hold present), `quality_unsupported` (`metrics.quality.signal !== "candidate"`), `conflicting_direction` (`metrics.speed.signal === "baseline"` or `metrics.economy.signal === "baseline"`), and `more_failures` (candidate `failedOrRejectedAssignments` strictly greater than baseline).
  - When no evidence reason applies (unheld `advisory`, `qualified`, or `fine` band with `quality.signal === "candidate"`, no `baseline` signal on speed or economy, and no higher candidate failed-or-rejected assignment count), the CLI returns `status: "advisory"`, `active: "baseline"`, `alternative: "candidate"`, `reasons: ["choice_<choice>", "supported"]`, and the exact 8B `evidence` object. Otherwise it returns `status: "fallback"`, `active: "baseline"`, `alternative: null`, `reasons`, and `evidence`.

## Output format

1. Before the unchanged ten-column `## mstack-best-model-for result` block, write a short advisory or fallback reason and any optional evidence details the user requested.
2. When showing an empirical alternative or evidence details, include the candidate identity from the private local mapping, vendor, version, effort, comparative quality rates, independent assignment count, evidence band, traceable store digest, and UTC `asOf` date.
3. Limit pair IDs and aggregate exclusion details shown in chat to requested authorized detail; full evidence stays inside the local CLI response, and excluded IDs never appear anywhere.
4. End with the unchanged ten-column result block containing the active row only (never add a column and never substitute the alternative into the active row). Use `no model fits` under the unchanged block format whenever the active choice fails.

## Limitations and rollback

- **One-client local operation.** A single installed client is sufficient. `scripts/observations.mjs advise` uses Node.js 18+ built-ins and Git only, performs zero writes, launches no external client, makes no network call, and never reads `references/model-table.md`. Live host trials remain `BLOCKED` until separately authorized.
- **Rollback.** Stop asking for empirical advice and continue using curated choices from `references/model-table.md`. Existing 8A observation stores remain readable unchanged, routing can be disabled independently, and never migrate records on downgrade.

## Runnable synthetic example

Run this offline synthetic rehearsal in private scratch outside Git after obtaining separate explicit user approval for each seed write and for the `advise` query. Dates are computed relative to the current UTC day so the example never depends on hardcoded calendar dates:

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

  # Approval 1: seed 10 synthetic matched fresh pairs via 8A record
  for i in 0 1 2 3 4 5 6 7 8 9; do
    A_ID=$(printf 'a%031x' "$i")
    T_ID=$(printf 'b%031x' "$i")
    B_OBS=$(printf 'c%031x' "$i")
    C_OBS=$(printf 'd%031x' "$i")

    REC_B=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"$B_OBS","source":"controlled","day":"$FRESH_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"$A_ID","trial":"$T_ID","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"failed","corrections":0,"mandatory":true,"critical":true,"durationMs":12000,"tokens":3200,"subscription":false,"estimateMicros":null,"costMicros":1200,"unit":"USD","quota":null}
JSON
    )
    DIGEST=$(printf '%s' "$REC_B" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')

    REC_C=$(node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<JSON
{"id":"$C_OBS","source":"controlled","day":"$FRESH_DAY","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"$A_ID","trial":"$T_ID","difficulty":"medium","profile":"Standard","team":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":9000,"tokens":2800,"subscription":false,"estimateMicros":null,"costMicros":900,"unit":"USD","quota":null}
JSON
    )
    DIGEST=$(printf '%s' "$REC_C" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest)')
  done

  # Approval 2: evaluate an empirical alternative beside the active curated baseline via advise
  node "$CLI" advise "$STORE_DIR" "$PROJECT" "$DIGEST" confirm <<'JSON'
{"version":1,"query":{"version":1,"source":"controlled","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","difficulty":"medium","profile":"Standard","baseline":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"candidate":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}]},"policy":{"choice":"curated","baseline":{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false},"candidate":{"rules":true,"limits":true,"permitted":true,"available":true,"quality":true,"expensive":false,"approved":false}}}
JSON
)
```
