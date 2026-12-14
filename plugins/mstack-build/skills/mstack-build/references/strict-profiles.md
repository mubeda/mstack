# Strict delivery profiles and escalation (v2)

This reference defines v2 delivery profile evaluation, escalation rules, strict `Rigorous` and `Critical` obligations, durable resume verification, and integration checks for `mstack-build`. It is host-neutral and reached through `references/profile-execution.md`. All newly enabled profile runs (including `Express`, `Standard`, `Rigorous`, and `Critical`) use the v2 policy helper and v2 log markers, while existing v1 CLI calls remain unchanged for backward compatibility.

## Policy evaluator v2

Invoke the build-local deterministic CLI before acting on any v2 profile gate:

```bash
node "<skill-dir>/scripts/profile-policy.mjs" v2 <requested> <prior> <risk> <dependency> <event> <authority> <spec> <plan> <specialization> <acceptance> <regression> <recovery> <interaction>
```

The CLI accepts exactly 14 string arguments with literal `v2` as argument 0, writes no files, dispatches no clients, grants no permissions, and emits no final completion verdict:

1. `requested` is one of `Express`, `Standard`, `Rigorous`, or `Critical` (ordered `Express < Standard < Rigorous < Critical`).
2. `prior` is `none` if and only if `event` is `initial` or `lighter`; on `steady`, `change`, `repeated`, and `reopened`, `prior` must be one of `Express`, `Standard`, `Rigorous`, or `Critical`. Any other combination is invalid input (exit `2`).
3. `risk` is one of `Express`, `Standard`, `Rigorous`, or `Critical` from a fresh local `scripts/risk-recommendation.mjs` run for the current item or combined integration scope.
4. `dependency` is `none` when no shared dependency interaction applies, or the highest active profile floor (`Express`, `Standard`, `Rigorous`, or `Critical`) propagated from shared dependencies.
5. `event` is one of `initial`, `lighter`, `steady`, `change`, `repeated`, or `reopened`.
6. `authority` is `cleared` when every required approval, cost consent, and prerequisite for the next step is verified; otherwise `pending` (including any unknown obligation or unapproved step).
7. `spec`, `plan`, `specialization`, `acceptance`, `regression`, `recovery`, and `interaction` each take `off`, `ready`, `passed`, or `blocked`. Only `specialization` may also take `gap`; passing `gap` for any other check exits `2`.

### Active floor rules

Compute the active `profile` floor deterministically without any automatic decrease:

1. Start at the maximum of `requested` and `prior` (when `prior` is not `none`).
2. Include `risk` when `event` is `initial`, `change`, `repeated`, or `reopened`.
3. Use `lighter` only for the initial explicit user choice to run lighter than nonbinding advice when no requirement is dropped (`prior` must be `none`, and `risk` does not raise the initial floor).
4. Use `steady` only when risk and dependencies are unchanged since the prior decision (preserving an earlier lighter override while nothing changed). Never use `steady` when new risk appears, including after an initial lighter override.
5. Include `dependency` whenever `dependency` is not `none`.
6. When `event` is `repeated` or `reopened`, raise `prior` by one level capped at `Critical`, then take the maximum with all other active inputs.
7. Never decrease an active floor automatically. Any missing or malformed input exits `2` with generic stderr and empty stdout without echoing inputs.

### Strict obligations and state table

The helper prints one JSON object `{version:2,profile,status,actions,gaps,reasons,outstanding}`:

- `actions` always starts with the five baseline codes in v1 order (`inspection`, `criteria`, `focused-tests`, `independent-review`, `mandatory`), followed in argument order by every required or active check name.
- Both strict profiles (`Rigorous` and `Critical`) require `spec`, `plan`, `specialization`, `regression`, and `recovery` even if passed as `off`.
- Any non-`none` `dependency` requires `interaction` even if passed as `off`.
- Explicitly enabled `acceptance` (`ready`, `passed`, or `blocked`) is honored at any profile level under existing 4A and 4B rules. `Rigorous` recommends independent acceptance; `Critical` requires it when explicitly enabled and available and discloses the gap when `acceptance` is `off` without turning it on.
- Passing `off` for any independently required check is never permissible; pass `blocked` whenever an independently required check is unmet.
- `gaps` and `reasons` appear in argument order, with `authority` first in `reasons` when `authority` is `pending`.
- Exit `0` (`READY`) when `reasons` is empty authorizes only starting the next existing authorized action and never implies completion or a passing test. Exit `1` (`BLOCKED`) when `reasons` is non-empty pauses affected work. Exit `2` rejects invalid usage with generic stderr and empty stdout.

Exact check state table:

| Check and context | `off` | `gap` | `ready` | `passed` | `blocked` |
|---|---|---|---|---|---|
| Strict `spec`, `plan`, `regression`, `recovery` | `actions`, `reasons`, `outstanding` (blocks) | Invalid (exit `2`) | `actions`, `outstanding` | `actions` | `actions`, `reasons`, `outstanding` (blocks) |
| Required `interaction` (`dependency` is not `none`) | `actions`, `reasons`, `outstanding` (blocks) | Invalid (exit `2`) | `actions`, `outstanding` | `actions` | `actions`, `reasons`, `outstanding` (blocks) |
| Strict `specialization` | `actions`, `gaps`, `reasons`, `outstanding` (blocks) | `actions`, `gaps`, `reasons`, `outstanding` (blocks) | `actions`, `outstanding` | `actions` | `actions`, `reasons`, `outstanding` (blocks) |
| Optional `specialization` (`Express` or `Standard`) | Omitted | `gaps` only (retains 5B disclosed general review) | `actions`, `outstanding` | `actions` | `actions`, `reasons`, `outstanding` (blocks) |
| Strict `acceptance` (`Rigorous` or `Critical`) | `gaps` only (discloses gap without enabling or blocking) | Invalid (exit `2`) | `actions`, `outstanding` | `actions` | `actions`, `reasons`, `outstanding` (blocks) |
| Any other non-required check (`Express` or `Standard`) | Omitted | Invalid (exit `2`) | `actions`, `outstanding` | `actions` | `actions`, `reasons`, `outstanding` (blocks) |

No other check states exist. Under `Rigorous` or `Critical`, `specialization` in state `off` or `gap` enters all four arrays (`actions`, `gaps`, `reasons`, and `outstanding`) and blocks. Disclosed general review fallback for a lone eligible reviewer or unavailable helper applies only to an optional `specialization` gap on `Express` or `Standard` and never satisfies `Rigorous` or `Critical`.

## Resume and progress log v2

Use only existing authorized `progress.md` writes under `## Log`, or existing handoff records (`mstack-handoff` or incomplete-stop reports) when plan-log writes are not authorized or on non-plan work. Never introduce a new file or record store, and never encode spending authority or private acceptance case data in markers.

### Resume verifier CLI

Before acting on any resumed run with unbudgeted known v1-only, v2-only, or mixed v1/v2 history (including handoffs), verify the raw UTF-8 progress log or handoff text read-only with the local helper using the repository's actual Git object format (`sha1` or `sha256`). Whenever resource limits are set or any `Profile execution v3` marker may exist (including handoffs), use `scripts/budget.mjs resume-v3 <sha1|sha256>` (`references/budgets.md` › `Resume and budget snapshots`) instead, because standalone `resume-v2` rejects `v3`:

```bash
node "<skill-dir>/scripts/profile-policy.mjs" resume-v2 <sha1|sha256> < progress.md
```

- Reads bounded raw UTF-8 text from stdin only (maximum 1 MiB). Oversize input or malformed UTF-8 fails closed.
- Scans likely `Profile execution` marker lines conservatively (matching optional damaged prefixes or timestamps, `Profile` and `execution` with or without the space, version plus `item=`, truncated lines, malformed v1, and unknown future versions, while ignoring ordinary prose, headings, table cells, dated `Ruling:` or `Closed` prose, and §9 report text). Writes zero files, reads nothing except stdin, and makes no decision about user permission or test passing.
- For profile histories (one or more marker lines), requires one of three anchors: (a) one unique standalone `## Log` line (with no `# Handoff:` title) with every marker strictly inside that section, anchored at the `## Log` line inclusive; (b) a real `# Handoff: <description>` document (unique title as the first heading, no `## Log`) with one unique standalone `## State` line and all markers in one contiguous block inside `## State` before the next section, anchored at the first marker byte of that block so ordinary `## State` lines outside the block stay editable; or (c) a headerless handoff with no Markdown headings, anchored at offset `0`. Ambiguous headings (duplicate or missing `## State` in `# Handoff:`, duplicate `## Log`, hybrid `# Handoff:` plus `## Log`, or non-exact casing, level, or suffix), non-contiguous handoff markers, and misplaced markers fail closed with `blocked`. Ordinary legacy logs or handoffs with zero profile markers stay `legacy` (exit `0`).
- Outputs `{version:2,mode,items}` with exit `0` for valid `legacy` (no profile markers), `v1` (v1 history only), or `v2` (v2 history or valid v1-to-v2 carry-over), even when one or more items are paused. `items` holds normalized per-item records including `floor`, `bindingFloor`, `paused`, `authorityPending`, `outstanding`, `gaps`, `carriedV1`, and per-criterion failure, trigger, proof, and staleness state.
- Any invalid, unknown-version (such as `v3` on `resume-v2`, which keeps earlier 5C readers failing closed; runs with resource limits use `scripts/budget.mjs resume-v3 <sha1|sha256>` in `references/budgets.md` › `Resume and budget snapshots` while preserving exact v2 proof prefixes), conflicting, truncated, unattributable, or damaged marker returns exit `1` with `{"version":2,"mode":"blocked","items":[]}` and emits zero raw log text.
- Bad CLI arguments exit `2` with generic stderr and empty stdout.

### Marker grammar and append points

Append one `Profile execution v2` line per affected item under `progress.md` › `## Log` at the first authorized write, after risk or dependency changes, before dependent dispatch, on pause, on dated proof, and on resume. When `progress.md` writes are not authorized or on non-plan work, carry the exact same fields in one contiguous block inside `## State` (before the next section, with ordinary `## State` lines outside the block) of a `# Handoff:` file, or in a headerless incomplete-stop handoff.

Exact line format (12 keys in exact order, single spaces, no extra keys):

```text
- YYYY-MM-DD HH:MM Profile execution v2: item=<id> criterion=<n> event=<n> floor=<profile> reason=<event-code> failures=<n> outstanding=<list> gaps=<list> paused=<yes|no> tree=<id|none> prefix=<bytes:sha256|none> outcome=<pending|failed|fixed|reopened|environment|passed>
```

Field rules:

1. Timestamp `YYYY-MM-DD HH:MM` must be a valid calendar date and 24-hour clock time.
2. `item=<id>` uses the closed v1 item-ID grammar (`<phase>.<n>`, `integration`, `T<n>`, `#<n>`, or `<PREFIX>-<n>` with positive integers and no leading zeros).
3. `criterion=<n>` is a canonical non-negative decimal integer (`0` reserved for item-wide summary; positive ordinals `1`, `2`, and so on bound to each recorded task criterion in order, invalidated on criterion identity drift).
4. `event=<n>` is a canonical positive decimal integer increasing by exactly 1 per item starting at `1` with no gaps and no duplicates. Immutable event identity prevents duplicate counter increases on retries or resumes.
5. `floor=<profile>` is `Express`, `Standard`, `Rigorous`, or `Critical`. Floors never decrease for the same item; the active binding floor is the highest floor across all entries for that item. Record an initial `lighter` choice as history only (`event=1` only, never after v1 history).
6. `reason=<event-code>` belongs to the closed enum: `initial`, `lighter`, `steady`, `change`, `repeated`, `reopened`, `dependency`, `integration`, `resume`, `authority`, or `missing`. `initial` and `lighter` are valid only on `event=1`.
7. `failures=<n>` is a canonical non-negative decimal integer tracked per `(item, criterion)` starting at `0`. Increment by 1 on `outcome=failed`, reset to `0` only on `outcome=passed`, and retain unchanged on `pending`, `fixed`, `reopened`, and `environment`.
8. `outstanding=<list>` is `none` or an alphabetically sorted unique comma-separated list from `acceptance`, `criteria`, `focused-tests`, `independent-review`, `inspection`, `interaction`, `mandatory`, `plan`, `recovery`, `regression`, `spec`, `specialization`.
9. `gaps=<list>` is `none` or an alphabetically sorted unique comma-separated list from `acceptance` (valid only on `Rigorous` or `Critical`) and `specialization`. Under `Rigorous` or `Critical`, a `specialization` gap requires `paused=yes` and `specialization` in `outstanding`.
10. `paused=<yes|no>` records `yes` while affected work is paused or blocked, and `no` when active or resolved.
11. `tree=<id|none>` and `prefix=<bytes:sha256|none>` bind dated proof on `outcome=passed` only. For `outcome=passed`, `tree` must be a lowercase Git tree ID of the repository's object format length (40 hex for `sha1`, 64 hex for `sha256`), and `prefix` must hold the exact raw UTF-8 byte count and lowercase SHA-256 starting from the active anchor through immediately before the pass marker: the unique standalone `## Log` line inclusive for plan logs, the first marker byte of the contiguous block inside unique `## State` for real `# Handoff:` documents (so the first marker in that block hashes 0 bytes if it is `outcome=passed`), or offset `0` for headerless handoffs with no Markdown headings. For every non-`passed` outcome, both `tree` and `prefix` must be `none`.
12. `outcome=<pending|failed|fixed|reopened|environment|passed>` records the step outcome.

### Failure triggers, proof freshness, and v1 carry-over

- **Escalation triggers.** Two consecutive fresh `failed` outcomes of the same criterion on the same item with an intervening `fixed` outcome, or one `reopened` review finding after a `fixed` outcome, trigger one escalation per distinct trigger (raising `prior` by one level capped at `Critical`). Every actual trigger must record its matching same-event reason (`repeated` or `reopened`), a raised-or-capped floor, and `paused=yes` on that exact event; spurious `repeated`/`reopened` reasons, `reopened` without a prior `fixed`, and replays without a new distinct trigger fail closed (`blocked`). Resuming an escalated item uses `reason=resume` (never re-charging a trigger twice on resume). Log the cause of tool or environment failures with `outcome=environment` without incrementing `failures` or changing `fixed`/trigger state, and never reset `failures` or erase active triggers on retry, resume, or subsequent non-passed failures.
- **Obligation and authority retention.** Non-`passed` v2 events (`pending`, `failed`, `fixed`, `reopened`, `environment`) may never drop previously outstanding obligations. Resuming authorized preparation before final proof is allowed when all outstanding obligations remain listed, while `authorityPending` stays `true` for any prior pause, escalation, `authority`/`missing` reason, or v1 blocking reason until supported current `outcome=passed` proof clears `outstanding` with `paused=no` and all tracked criteria (including `criterion=0` when present) pass on the same tree. Sibling checks include `criterion=0`: trying to clear `outstanding=none` while `criterion=0` is unresolved or stale fails closed (`blocked`), and any tree drift or non-passed sibling event invalidates earlier criterion and item-wide `criterion=0` proofs (`stale: true`, `proof: null`). To complete item-wide rechecking after tree drift or an unresolved `criterion=0` without circularity, re-prove each positive criterion (`1`, `2`, and so on) on the current tree while retaining non-empty `outstanding` (for example `criteria` or remaining required checks) across every recheck, then record `criterion=0` with `outcome=passed` on that same tree to renew the summary proof and clear `outstanding=none`.
- **Proof verification and coordinator-only log append exception.** Bind dated per-item proof to the verified current Git candidate tree only after existing privacy guards pass and with zero raw acceptance case data. Before verified snapshots exist, allow only authorized preparation and development. Because `prefix` hashes raw bytes from the unique standalone `## Log` line inclusive (or from the first marker byte of the contiguous block inside unique `## State` in a `# Handoff:` document, or offset `0` in a headerless handoff) through immediately before each pass marker, routine coordinator in-place edits above `## Log` (such as task table state changes, `Executor:`, or `Branch:`), ordinary `## State` updates outside the contiguous marker block in a `# Handoff:` file, and append-only lines after the pass marker do not corrupt the prefix. The coordinator must still independently reverify surrounding state, mutable table edits, spec, plan, tests, criterion identity, environment, and the verified Git candidate tree under normal freshness rules before reusing any prior proof; under the coordinator-only log append exception, prior proof remains reusable only when the stored prefix byte count and SHA-256 match, subsequent marker bytes contain only known append-only log lines, and every other workspace file and context check matches the verified tree. Otherwise recheck freshly, and never bypass existing acceptance or review freshness rules.
- **Legacy, v1 history, and fail-closed resume.** A log with no likely `Profile execution` markers and no active profile request stays ordinary delivery (`legacy`). Existing `Profile execution v1` history remains readable under its v1 grammar, and `v1` after `v2` for the same item is rejected as `blocked`. When moving a known v1 item forward into v2, carry-over `event=1` may not use `reason=lighter` or `outcome=passed`, must carry every v1 check in `outstanding` and every v1 gap in `gaps` or `outstanding`, must never derive a permissive prior floor from v1, and must keep `paused=yes` and `authorityPending=true` whenever any prior v1 `paused=yes`, `binding`, `risk`, or `authority` reason existed until re-derived and resolved with explicit current evidence. Unattributable damage, ambiguous `## Log` headings, misplaced markers, and unknown, conflicting, incomplete, or missing v2 markers on a known active run block affected work. Resume always requires explicit opt-in to run a profile and fresh authority, while retaining every outstanding requirement even when profiles are disabled.

### Worked resume examples

- **Pass, table update, and coordinator-only log append.** Item `1.2` starts under `## Log` with `event=1 floor=Express reason=lighter failures=0 outstanding=none gaps=none paused=no tree=none prefix=none outcome=pending`, then appends `event=2 ... tree=<40-hex> prefix=<bytes-from-##-Log:sha256> outcome=passed` after verifying the candidate tree. Updating item `1.2` from `In progress` to `Closed` in the table above `## Log` and appending the `Closed` line after `event=2` leaves `event=2`'s `## Log`-anchored prefix hash intact while the coordinator still verifies table state, context, and Git tree freshness independently.
- **Failure, environment neutrality, and escalation.** Item `1.1` criterion `1` logs `event=1` (`pending`, `failures=0`), `event=2` (`failed`, `failures=1`), `event=3` (`environment`, `failures=1`, neutral), `event=4` (`fixed`, `failures=1`), and `event=5` (`failed`, `failures=2`, `floor=Standard`, `reason=repeated`, `paused=yes`). The repeated-failure trigger escalates item `1.1` from `Express` to `Standard` and pauses item `1.1` while unaffected item `1.2` continues. Resuming preparation logs `event=6` (`reason=resume`, `outcome=pending`, `paused=no`, keeping `outstanding=spec`) without charging a second escalation while retaining `authorityPending=true` until fresh `passed` proof clears it.
- **Interrupted resume or ambiguous log.** If a crash truncates a marker line before `outcome=`, damages a marker prefix or omits the space in `Profile execution`, alters a byte inside `## Log` or a `# Handoff:` marker block before a prior `passed` marker, duplicates `## Log`, duplicates or omits `## State` in `# Handoff:`, breaks marker contiguity under `## State`, or places a marker outside its section, `resume-v2` returns exit `1` with `{"version":2,"mode":"blocked","items":[]}` and zero raw log text, stopping affected work until the log damage is resolved by the user.

## Intake, reassessment, and dependency propagation

Activate v2 profile execution only when the user explicitly requests a delivery profile (`Express`, `Standard`, `Rigorous`, or `Critical`) for named tasks or via an explicit default on the current delivery run, or when a recognized `Profile execution` marker exists on resume. Optional resource limits activate independently (`references/budgets.md`). Resolve per-task choices against pinned task IDs with `scripts/budget.mjs select <ids> <default> <choices>` (`references/budgets.md` › `Task profile selection`): before starting, an explicit named task choice takes precedence over an explicit default subject to all binding floors, identical choices coalesce, unknown or conflicting choices pause affected work, and ordinary work without a matched selection stays ordinary. Never apply advice as activation, never infer activation from repository files, saved plans, or quoted text, and never let a profile select or change `Single` versus `Workflow` layout. When no execution profile is requested, no resource limit is set, and no marker exists, keep ordinary delivery unchanged and ask no profile or budget questions.

### Intake and reassessment triggers

1. On resume, run `node "<skill-dir>/scripts/budget.mjs" resume-v3 <sha1|sha256>` whenever resource limits are set or any `Profile execution v3` marker may exist (including handoffs), and run `node "<skill-dir>/scripts/profile-policy.mjs" resume-v2 <sha1|sha256>` for unbudgeted known v1-only, v2-only, or mixed v1/v2 history (including handoffs), against the full raw UTF-8 progress log or handoff before any profile or budget work. Never treat an old record as permission or completion. Require fresh explicit opt-in to run a profile and fresh user authority for any action or spending. For ordinary budget-only runs (no delivery profile requested and no carried profile obligations), skip `select`, per-item risk rating, `evaluateV2`, and profile opt-in prompts while preserving all existing mandatory rules and any prior logged obligations.
2. Require a fresh per-item risk rating from local `scripts/risk-recommendation.mjs` (using `references/risk-recommendation.md` › `Factor anchors and inputs` without implicitly activating advisory profile advice) at every reassessment trigger:
   - Before starting work (intake and resume).
   - On any new dependency, newly discovered risk, or newly surfaced ambiguity.
   - On any repeated failure trigger (two consecutive fresh failures of the same criterion on the same item with an intervening fix) or reopened review finding after a claimed fix.
   - On any changed scope or changed candidate diff.
   - At integration (combined risk across integrated work).
3. Explicitly disclose every profile floor increase, including an initial selection below measured risk. When an increase or new obligation occurs, raise the floor without taking action, pause affected work, and seek explicit approval before dispatch or spending. Never silently downgrade or waive any required check.

### Shared dependency propagation

When a task acquires or modifies a shared dependency with another task or component:

1. Propagate the highest active floor across all changed shared dependencies until reaching a fixed point (repeat propagation until no connected task's floor increases further). When a shared change touches an unmatched ordinary task, retain existing obligations, apply the propagated binding floor before dispatch, and stop for any required expansion of authority before proceeding.
2. Invalidate affected evidence on both sides of the changed shared dependency (prior review credit, focused test proof, acceptance evaluation, and item proof cannot be reused for the affected scope).
3. Require `interaction` checks (`dependency` non-`none`) for the affected tasks and require interaction checks at integration with combined risk from `scripts/risk-recommendation.mjs` under the combined maximum applicable floor across integrated items (never letting ordinary or lower-profile work erase a stricter check).
4. Report exactly what changed, which tasks were affected and paused, which tasks remain unaffected, and why the floor or obligations changed.

## Strict delivery checks and isolation

Apply strict `Rigorous` and `Critical` requirements through existing intake, eligibility, and approval flows without inventing commands, adding extra retries, or bypassing writer exclusions. Use only current approved actors, and ask and wait before any new cost, vendor, or external action.

### Strict prerequisites and specialization alternatives

1. **Approved spec and matching plan.** For strict work (`Rigorous` or `Critical`), require an approved current spec and matching plan before development starts.
2. **Specialization consent and single-reviewer handling.** Obtain specialization consent if disabled (`off`). When only one eligible reviewer is available, disclose the limitation, offer authorizing an additional eligible reviewer after separate approval of cost and availability, or wait blocked for eligibility to change. Recheck identity and roster after any change, and use `ready` only once approved and available. Until then use `blocked` or strict `gap`, log outstanding `specialization` and `paused=yes`, and keep affected work blocked. A single general review cannot count for `Rigorous` or `Critical`.
3. **Isolated complete 5B specialization.** Run specialization strictly through the isolated 5B procedure in `references/profile-execution.md` › `Specialized independent review`, with no extra retries or bypass of writer exclusions.

### Broader regression, recovery, interaction, and acceptance

1. **Extended regression (`regression`).** Require actual broader regression verification beyond focused tests (defined applicable regression suites with authorized prerequisites for `ready` before dispatch; current passing evidence on the candidate or integrated tree for `passed`; failed or unavailable required checks `blocked`).
2. **Failure and recovery analysis (`recovery`).** Require documented failure and recovery analysis with concrete verification beyond focused tests (defined failure modes, rollback or reconciliation path, and concrete verification plan for `ready` before dispatch; current passing verification evidence for `passed`; failed or unavailable checks `blocked`).
3. **Shared dependency interaction (`interaction`).** Whenever any shared dependency floor is active (`dependency` is not `none`), require defined interaction checks on affected items and combined-risk interaction verification at integration (`ready` before dispatch when applicable checks and prerequisites are defined, `passed` only with current passing evidence, `blocked` when unmet or failed).
4. **Independent acceptance (`acceptance`).** Recommend independent acceptance for `Rigorous`. `Critical` requires it when explicitly enabled and available, and otherwise reports the `acceptance` gap without turning it on. Requested unsupported or required acceptance blocks per `references/acceptance-design.md` and `references/acceptance-evaluation.md`. Respect all prior mandatory authority and evidence rules including rechecks.

### Temporal proof ordering and unaffected work isolation

1. **Current item or phase proof before closure.** Pin dated current phase or task proof (`outcome=passed` with verified Git tree and log prefix) before closing an item or phase in Section 6, without requiring future integration evidence yet.
2. **Integration gates without circularity.** At Section 7 entry require only accepted item proofs and run combined risk assessment with any required interaction checks. Before final review (Section 7 step 4), require integrated checks due by then and leave final review outstanding until complete. Require fresh integrated proof at Section 7 exit before final completion or publication.
3. **Phase-commit ordering and reopen on failure.** Preserve phase-commit ordering and reopen affected work on later integration failure.
4. **Next-action boundary and unaffected work.** Derive `READY` only to start the next authorized action, never to imply completion. Pause only affected work when an item escalates or blocks, and continue unaffected work.
