# Resource limits and budget gates

This reference defines optional resource limits and deterministic budget checks for `mstack-build`. It is host-neutral and applies only when the user sets explicit resource limits or when a recognized `Profile execution v3` marker exists on resume, with one narrow exception: `## Empirical model choices` also applies when the user explicitly requests empirical model selection in an unbudgeted run with confirmed `off` (no active resource limits) and no budgets activated. When no resource limit is set and no budget marker exists, keep ordinary delivery and profile execution unchanged.

## Units and scope

Every active budget dimension uses canonical non-negative safe decimal integers (no leading zeros, signs, decimals, or exponents).

- `agents`: run-wide concurrent active agents and nested child calls, excluding the coordinator.
- `reviews`: independent review rounds per work item per run, with `integration` tracked separately.
- `corrections`: independent correction rounds per work item per run, with `integration` tracked separately.
- `elapsed`: run-wide active elapsed wall time in integer milliseconds.
- `tokens`: run-wide attributable token count in integer tokens.
- `cost`: run-wide cost in integer millionths of one declared currency (for example `1000000` equals `1.00` unit of that currency).

No budget limit overrides an existing stricter stop rule (such as the two-round fix limit, writer exclusion, or approval gate).

## Budget decision helper

Invoke the build-local pure helper before reserving or launching any budgeted action. The helper writes no files, dispatches no clients, grants no authority, and never echoes raw input values.

Command-line mode:

```bash
node "<skill-dir>/scripts/budget.mjs" decide <agents> <reviews> <corrections> <elapsed> <tokens> <cost>
```

Use `stdin` mode instead when passing sensitive real amounts so raw figures stay out of process argument lists:

```bash
node "<skill-dir>/scripts/budget.mjs" stdin
```

`stdin` mode reads one ASCII line up to 1 KiB (1,024 bytes) holding the exact seven fields separated by single spaces, with an optional final LF (`\n`).

### Tuple syntax and classification

Pass `off` for any disabled dimension. For an enabled dimension, pass `cap:used:reserved:next`:

- `cap` must be a canonical non-negative safe decimal integer (`0` or greater, at most `9007199254740991`). `?` is invalid for `cap`.
- `used`, `reserved`, and `next` each take a canonical non-negative safe decimal integer or `?` when unknown.
- Sums use exact `BigInt` arithmetic so values near the safe integer ceiling never lose precision.

For each enabled dimension, classify the first matching code in this exact order:

1. `unknown`: any of `used`, `reserved`, or `next` is `?`.
2. `overrun`: `used > cap`.
3. `committed`: `used + reserved > cap`.
4. `exhausted`: `used + reserved == cap` and either `next > 0` or the dimension is `elapsed`, `tokens`, or `cost`. A zero cap on `elapsed`, `tokens`, or `cost` always pauses. A no-op (`next == 0`) on `agents`, `reviews`, or `corrections` allows already-reserved work without double counting.
5. `insufficient`: `used + reserved + next > cap`.
6. Otherwise the dimension fits with no reason. Exact next fit (`used + reserved + next == cap`) is allowed.

### Result status and exit semantics

The helper outputs one JSON object `{"version":1,"status":"<FIT|WAIT|PAUSE>","reasons":[...]}` with `reasons` ordered by dimension (`agents`, `reviews`, `corrections`, `elapsed`, `tokens`, `cost`) as `<dimension>:<code>` strings.

- `FIT` (exit `0`): `reasons` is empty. `FIT` means only that the proposed reservation fits the reported limits. It never grants authority, proves a test passed, or declares completion.
- `WAIT` (exit `1`): every reason is `agents:exhausted` or `agents:insufficient`, `agents` `cap` is positive, and requested `next` slots fit within `cap` (`next <= cap`). Queue the action in FIFO order and recheck when running agents settle.
- `PAUSE` (exit `1`): any other reason, a zero `agents` cap, or requested `next` exceeding `agents` `cap`. `PAUSE` dominates `WAIT`, and `WAIT` dominates `FIT`.
- Invalid input (exit `2`): prints `Invalid input.` on stderr with empty stdout and zero echoed inputs. The exported `evaluateBudget(argv)` function returns `null`.

### Shared rounds and examples

For a round affecting multiple items, call `decide` once per affected item using identical global `agents`, `elapsed`, `tokens`, and `cost` tuples and each item's own `reviews` and `corrections` counters. The worst status across affected items governs the whole round (`PAUSE` dominates `WAIT` dominates `FIT`). Charge the shared reservation once globally and once per affected item for the applicable round.

Examples:

```bash
# Third agent requested with cap 2 and 2 running -> WAIT (exit 1)
node "<skill-dir>/scripts/budget.mjs" decide 2:2:0:1 off off off off off
# {"version":1,"status":"WAIT","reasons":["agents:exhausted"]}

# Correction round requested after 2 of 2 rounds already spent -> PAUSE (exit 1)
node "<skill-dir>/scripts/budget.mjs" decide 2:0:0:1 off 2:2:0:1 off off off
# {"version":1,"status":"PAUSE","reasons":["corrections:exhausted"]}

# Sensitive real figures via stdin -> FIT (exit 0)
printf 'decide 2:1:0:1 2:0:0:1 2:0:0:1 60000:10000:0:5000 10000:2000:0:1000 5000000:1000000:0:500000\n' \
  | node "<skill-dir>/scripts/budget.mjs" stdin
# {"version":1,"status":"FIT","reasons":[]}
```

## Resume and budget snapshots

Budgeted runs use only existing authorized `progress.md`, scratch, and handoff records. Never create a new store or file outside authorized records, and never treat any marker as permission or completion.

### Resume verifier CLI

Before acting on any resumed run where resource limits are set or any `Profile execution v3` marker may exist (including handoffs), verify the full raw UTF-8 progress log or handoff text read-only with `resume-v3` using the repository's Git object format (`sha1` or `sha256`), using `scripts/profile-policy.mjs resume-v2` for unbudgeted known v1-only, v2-only, or mixed v1/v2 history (including handoffs). For ordinary budget-only runs (explicit resource limits or a `Profile execution v3` marker with no delivery profile requested and no carried profile obligations), skip `select`, `scripts/risk-recommendation.mjs`, `scripts/profile-policy.mjs v2`, and any delivery-profile opt-in prompt while preserving all existing mandatory rules and any prior logged obligations:

```bash
node "<skill-dir>/scripts/budget.mjs" resume-v3 <sha1|sha256> < progress.md
```

- Reads bounded raw UTF-8 text from stdin only (maximum 1 MiB overall, maximum 8 KiB per `Profile execution v3` line). Oversize input or malformed UTF-8 fails closed.
- Reuses `scripts/profile-policy.mjs`'s v2 parser internally while preserving exact v2 proof prefix bytes including all `Profile execution v3` lines. Public `scripts/profile-policy.mjs resume-v2` continues to reject `Profile execution v3` markers so earlier 5C readers block rather than dropping budget state.
- Exit `0`: outputs `{"version":3,"profiles":<resume-v2 result>,"budget":<latest snapshot or null>}`. When no `Profile execution v3` markers exist, `budget` is `null` (so a known budgeted run detects missing markers and pauses).
- Exit `1`: outputs `{"version":3,"profiles":null,"budget":null}` on any damaged, malformed, unsupported, conflicting, or misplaced marker with zero raw log text echoed.
- Exit `2`: prints `Invalid input.` on stderr with empty stdout for bad CLI arguments.

### Anchors and handoff placement

`resume-v3` enforces the same three approved anchors as `resume-v2`:

1. A plan progress file with one unique standalone `## Log` line (no `# Handoff:` title), with every profile and budget marker strictly inside `## Log`, anchored at `## Log` inclusive.
2. A `# Handoff: <description>` document (unique title as the first heading, no `## Log`) with one unique standalone `## State` line and all v1, v2, and v3 markers in one contiguous block inside `## State` before the next section, anchored at the first marker byte of that contiguous block so ordinary `## State` lines outside the block remain editable.
3. A headerless incomplete-stop handoff with no Markdown headings, anchored at offset `0`.

Ambiguous headings, hybrid `# Handoff:` plus `## Log`, non-contiguous handoff markers, misplaced markers, damaged separators, and glued status lines fail closed while ordinary prose stays unaffected.

### Snapshot grammar (Profile execution v3)

Each budget snapshot is one bounded single line using exact literal single spaces, exact case, and exact field order (no free text, no raw monetary, time, or token amounts):

```text
- YYYY-MM-DD HH:MM Profile execution v3: seq=N epoch=E change=D limits=L queue=Q active=A counts=C status=S reason=R next=X
```

Synthetic example:

```text
- 2026-12-14 04:30 Profile execution v3: seq=1 epoch=1 change=regular limits=agents,corrections queue=J1:launch:1.1,J2:launch:1.2,J3:launch:1.3 active=none counts=1.1:0:0,1.2:0:0,1.3:0:0 status=fit reason=none next=launch
```

Field rules:

1. `YYYY-MM-DD HH:MM`: valid calendar date and 24-hour clock time matching v2 timestamp rules.
2. `seq=N`: canonical positive safe decimal integer consecutive from `1` across the run.
3. `epoch=E`: canonical positive safe decimal integer identifying the budget epoch.
4. `change=D`: one of `regular`, `reconcile`, or `new`.
5. `limits=L`: nonempty ASCII-sorted unique comma-separated list of enabled dimension names (`agents`, `corrections`, `cost`, `elapsed`, `reviews`, `tokens`). Stable until explicit reconciliation or a new run.
6. `queue=Q` and `active=A`: ordered unique disjoint comma-separated lists of job entries or `none` (returned as `[]`). Each entry has exact syntax `J<n>:<action>:<items>`, where `<n>` is a canonical positive integer, `<action>` is one of `launch`, `review`, `correct`, `verify`, `retry`, `helper`, or `research`, and `<items>` is one or more unique ASCII-sorted v2 item IDs joined with `+` that appear in `counts`. The coordinator validates all item IDs against the frozen plan or non-plan manifest before use.
7. `counts=C`: nonempty comma-separated list sorted in item ASCII order, each entry `<item>:<reviews>:<corrections>` with v2 item ID syntax and canonical non-negative safe integer totals that never decrease and never drop prior items within an epoch.
8. `status=S`: `fit`, `wait`, or `pause`.
9. `reason=R`: `none` (returned as `[]`) for `fit`; `agents:exhausted` or `agents:insufficient` for `wait` (requiring `agents` in `limits`); or for `pause`, either a comma-separated list of unique `<dimension>:<code>` reasons in `decide` order matching enabled `limits`, or one of `unknown`, `interrupted`, or `failed`.
10. `next=X`: one of `launch`, `settle`, `retry`, `review`, `correct`, `verify`, `wait`, `reconcile`, or `stop`. `wait` requires `next=wait`; `pause` requires `next=reconcile` or `next=stop`; `fit` never uses `next=wait`.

The normalized `budget` object returned by `resume-v3` is `{seq,epoch,change,limits,queue,active,counts,status,reason,next}` with `seq` and `epoch` as numbers, `change`, `status`, and `next` as strings, `limits`, `queue`, `active`, `counts`, and `reason` as arrays of strings, and `none` normalized to `[]`.

### Privacy and reconciliation on resume

- Keep raw amounts, caps, cumulative usage, estimates, precise reservations, and full resume context only in an authorized local untracked handoff (outside the contiguous marker block) or directly with the user. Never place raw monetary, token, or elapsed figures in tracked logs or v3 markers.
- If a tracked log reports progress on `elapsed`, `tokens`, or `cost`, report only percent of cap alongside an explicit exhausted or overrun state independent of rounding.
- On a known budgeted resume, require at least one valid `Profile execution v3` marker and compare the latest snapshot against the expected run and current context.
- Pause before dispatch on missing private state, stale writer, interrupted write, unknown prior agent state, snapshot disagreement, missing meter, or changed limits.
- Serialize every check and append in the coordinator and detect intervening changes before writing.
- Never reset cumulative usage on continuing work. Require explicit confirmation of current consistent state and fresh user permission for any cap increase while preserving resume point, queue position, and evidence.
- When resuming privately with the user, ask the user to supply only the current private budget ledger fields needed for reconciliation: each active dimension's unit and currency (for `cost`), configured cap, cumulative spent amount, any in-flight or unresolved reservations, and explicit confirmation of any changed cap or cancelled queued jobs.

### Queue transitions, reconciliation, and epochs

`resume-v3` validates the full ordered stream of `Profile execution v3` snapshots before returning the latest state:

1. **Initial snapshot (`seq=1`).** Must use `epoch=1` and `change=regular`, with `active=none`, all item review and correction counts at `0`, and any queued jobs numbered consecutively starting at `J1`.
2. **Regular transitions (`change=regular`).** Keep the same `epoch` and identical `limits`. Preserve every prior item in `counts` and exact `J<n>:<action>:<items>` identity for existing jobs. In one transition, perform exactly one of four edits: append new never-seen jobs at the queue tail in consecutive `J<n>` order, transfer a nonempty FIFO head prefix of `queue` to the tail of `active` in order (never skipping an ineligible head and never launching while paused or waiting), settle one or more `active` jobs while preserving survivor order, or leave `queue` and `active` unchanged. Charge `+1` review or `+1` correction per affected item on the exact reservation transfer that moves a `review` or `correct` job to `active`. Never refund a spent counter after interruption. While `status=wait`, a regular transition cannot launch queued jobs directly and cannot clear `wait` to `fit` on an unchanged or queue-append snapshot; stay in `wait`, move to `pause`, settle at least one active job before re-evaluating capacity, or perform a drained authorized `change=reconcile`. While paused, drain in-flight `active` jobs safely without starting new work.
3. **Explicit user reconciliation (`change=reconcile`).** Allowed only at the same `epoch` with `active=none` before and after. Permits removing approved queued jobs while preserving the order and identity of remaining jobs, and permits changing `limits` while retaining cumulative usage, every prior item entry, exact unchanged `reviews` and `corrections` counters for all prior items (no invented or altered charges without a job transfer), and `0:0` initial counters for any newly introduced items. Syntax never implies user authority; the coordinator verifies explicit user approval. Adding a limit with unknown historical consumption pauses (`<dim>:unknown`), and lowering a cap below current usage pauses cleanly (`<dim>:overrun` with `next=stop` or `next=reconcile`) rather than causing a parse failure.
4. **Explicit new run (`change=new`).** Allowed only after a completed or explicitly terminated epoch where `queue=none`, `active=none`, and `next=stop`. Increments `epoch` by exactly `1`, resets counters to `0` with `active=none` for the fresh epoch, and continues `seq` and `J<n>` numbers monotonically without resetting job IDs. Never use `change=new` to reset limits on continuing work.

## Task profile selection

When the user requests per-task delivery profiles or an explicit default alongside named task choices, resolve choices deterministically against the pinned item list before dispatch:

```bash
node "<skill-dir>/scripts/budget.mjs" select <ids> <default> <choices>
```

- `<ids>`: nonempty comma-separated list of unique v2 item IDs in task order.
- `<default>`: one of `Express`, `Standard`, `Rigorous`, `Critical`, or `none`.
- `<choices>`: `none`, or a nonempty comma-separated list of `<item>:<profile>` entries (`Express`, `Standard`, `Rigorous`, or `Critical`).
- Identical choices for the same item coalesce. Before starting, an explicit named task choice takes precedence over an explicit default subject to all binding floors. Unmatched items receive `<default>` (`none` means ordinary delivery).
- Exit `0`: `{"version":1,"status":"SELECTED","items":[{"item":"...","requested":"..."}]}` in input order.
- Exit `1`: `{"version":1,"status":"PAUSE","items":[]}` when any named item ID is unknown (absent from `<ids>`) or has conflicting choices.
- Exit `2`: prints `Invalid input.` on stderr with empty stdout on invalid syntax.
- `select` never grants authority, never weakens binding floors, and never lets ordinary or lower-profile tasks erase a stricter requirement or lower the combined integration floor.

## Metering, reservations, and dispatch gates

When explicit resource limits are set or a `Profile execution v3` marker exists on resume, the coordinator runs the same budget gate across both writer paths (session writes and another vendor writes), single-client setups, and no-lane sequential fallback paths. Reconcile a budget-only resume with `resume-v3` without asking any delivery profile prompt.

### Multi-item dispatch CLI

Before reserving or launching any affected action (lanes, developer runs, read-only helpers, research calls, external reviewers, correction rounds, integration actions, or retries), invoke the pure stdin-only dispatch helper privately:

```bash
node "<skill-dir>/scripts/budget.mjs" dispatch
```

- Reads 1 to 128 ASCII lines from stdin (maximum 128 KiB), one line per affected item.
- Each line holds `<item>` followed by a single space and the seven-field `decide` line (`<item> decide <agents> <reviews> <corrections> <elapsed> <tokens> <cost>`).
- Item IDs must be distinct valid v2 item IDs, and the four global tuples (`agents`, `elapsed`, `tokens`, `cost`) must match identically across all lines.
- Outputs `{"version":1,"status":"<FIT|WAIT|PAUSE>","items":[{"item":"...","status":"...","reasons":[...]}]}` in input order. The worst status across all items governs the whole action (`PAUSE` dominates `WAIT` dominates `FIT`).
- Exit `0` for `FIT`, `1` for `WAIT` or `PAUSE`, `2` with generic stderr `Invalid input.` and empty stdout on invalid input. Never echoes raw figures, writes no files, and dispatches no clients.

### Measurability, clock intervals, forecasts, and settlement

1. **Intake disclosure and measurability.** Identify every active limit, its scope, its integer unit (and declared currency for `cost`), and whether it can be measured on this host at intake before relying on it. Assume no automatic host meters exist. Disclose at intake that a missing forecast can pause before first launch. Never invent missing meters, assume an implicit zero, infer quotas or prices from subscription access, or mix currencies.
2. **Elapsed wall time (`elapsed`).** Sum nonoverlapping active UTC wall intervals from `node -p 'Date.now()'` in integer milliseconds, including wait intervals and in-flight agents and excluding only explicit drained pauses. Record interval start, end, and running totals privately. Avoid overlapping intervals by closing and reopening at checkpoints, and never double count parallel elapsed time. A missing stop timestamp or clock skew makes `elapsed` unknown (`?`), which returns `PAUSE`.
3. **Forecasts and reservations.** Use conservative current documented evidence or explicit credible user-supplied estimates for `next` usage and bounded reservations before every affected action. Treat a missing estimate as unknown (`?` -> `PAUSE`).
4. **Settlement.** Settle `tokens` on attributable actual usage only, and settle `cost` on attributed actual usage or clearly identified comparable authorized estimates in the same currency. If actual settlement is unavailable or unreliable, retain unresolved reservations as spent and `PAUSE`.

### Round counting, concurrency, and FIFO queue rules

1. **All concurrent agents and nested calls.** Count every concurrent active agent and nested child call (lanes, developer runs, helpers, research, reviewers), excluding only the coordinator. Require bounded child concurrency before delegating, or `PAUSE` before delegation.
2. **Independent round counters.** Count `reviews` per item per run starting at the first authorized reviewer for that item; co-reviewers on the same review share one review round. Count actual `corrections` rounds separately per item per run. Track `integration` review and correction counters separately. For a shared round affecting multiple items, charge the global reservation once and charge each affected item's round counter once. Existing retry rules hold, and every retry rechecks all active limits. Existing stricter stops (such as the two-round fix limit, writer exclusion, or approval gate) always win.
3. **Co-reviewers under capacity.** Represent a parallel co-reviewer round with one grouped reservation (`J<n>:review:<items>`) in `queue` and `active` so per-item `reviews` charges `+1` once per affected item on transfer while the private `agents` tuple reserves all concurrent co-reviewer slots (or `1` slot when serialized under capacity where the workflow permits serialization). When agent capacity prevents launching co-reviewers together, serialize co-reviewers with isolated prompts and no shared sibling results only where the workflow permits serialization, and otherwise `PAUSE` for cap reconciliation. When serializing, choose serialization before `WAIT` is persisted. Once `WAIT` is persisted, await an active-job settlement (or a drained authorized `change=reconcile`) before launching. Preserve mandated parallelism and never issue a blanket review waiver.
4. **Stable FIFO on `WAIT`.** At agent capacity (`WAIT`), preserve FIFO queue order among ready work and recheck when an active agent settles. Never skip around an ineligible queue head, never skip mandatory checks, never bypass cooldowns, never lower quality, and never hire an unapproved reviewer to escape a cap.
5. **Safe drain on `PAUSE`.** On exhaustion, overrun, or uncertainty (`PAUSE`), never hard kill running agents. Drain in-flight work safely, settle actual usage (or retain unsettled reservations as spent), and report any overrun amount privately while identifying imprecision. Do not schedule any work beyond active limits.

### Serialized durability and tracked-progress freeze

The coordinator serializes every budget check, reservation, and log update using existing authorized records only (scripts never persist):

1. **Persist before launch.** Record the reservation and updated counters before launching any budgeted action. If no durable authorized record is available, `PAUSE` before the action.
2. **External developer tracked-progress freeze.** Between `dev-copy.mjs make` and the phase commit, never edit tracked `progress.md`. Record reservations, private ledger amounts, and queued public-safe `Profile execution v3` lines in the existing private `<scratchpad>/phase-<id>.md` record, then append the queued public-safe markers byte-for-byte in the next allowed bookkeeping commit without breaking v2 proof prefixes.
3. **Lane work and handoffs.** During lane work, record private ledger updates and pending reservations in an already authorized private lane record or private handoff outside the contiguous marker block, appending public-safe `Profile execution v3` markers at authorized updates without altering earlier proof bytes.
4. **Crash or missing settlement.** On crash, interruption, or missing settlement, retain all spent and reserved charges without refund and `PAUSE` for user evidence. Never reconstruct usage from guesses.

## Pause reporting and unfinished work

Whenever resource limits are active, a `Profile execution v3` marker exists, or a run pauses on any budget limit, report in both incomplete-stop handoffs and Section 9:

- Active limits (dimensions and status), which dimensions are exhausted, overrun, or unavailable, and any privately reported overrun amount with imprecision noted (keeping raw monetary, time, and token figures out of tracked logs).
- Any failing checks, preserved progress, remaining queued work in FIFO order, and the exact resume point.
- The exact next action required from the user before continuing within authority (for example reconciling caps, supplying missing private ledger state, approving cancellation of queued jobs, or stopping). Never run an extra round on exhaustion, never declare success on failure, and never treat `FIT` as authority, success, or verification proof.

## Empirical model choices

`mstack-build` never activates empirical model preferences on its own, never reads observation storage or cross-skill history paths, never passes native empirical data through called mode, and introduces no new reservation, state, or schema. Keep the original called-mode `mstack-best-model-for` contract, the single ordinary table call in §0, `scripts/budget.mjs`, and existing intake unchanged. Apply empirical choices only when the user explicitly requests empirical model selection for an otherwise flexible assignment, sourced through a separate direct `mstack-best-model-for` request using a manual chat handoff only.

### Pause points and manual chat handoff

1. **Where to pause.** Only after role and current `mstack-vendors` eligibility are known, and only for an explicit empirical selection request on an otherwise flexible assignment, pause at developer §0 setup (before developer model confirmation) or lanes §3 (before writing the lane table).
2. **Pre-handoff side-specific 5D checks (without reserving) or confirmed `off`.** When resource limits are active, run fresh `scripts/budget.mjs` checks separately on the two proposed configurations for the identical ordered item IDs and identical used and reserved state, with each side's own proposed resource needs, without recording a reservation. Never use estimates as actual charges; unknown required limits pause (`PAUSE`). When no resource limits are active, require explicit user confirmation that no resource limits are active (`confirmed off`), pass `off` on both sides (never reporting a fake `FIT` and never activating budgets or writing `Profile execution v3` markers), and treat unconfirmed absence of limits as `unknown`.
3. **Private chat summary carried by the user (no raw amounts or evidence, never a file).** Provide one private summary for the user to carry manually to the separate direct `mstack-best-model-for` selector request containing exact fields:
   - current run
   - ordered item IDs
   - role
   - two exact configurations (each including vendor, version, and effort)
   - preference (`Balanced`, `Quality`, `Speed`, or `Economy`)
   - latest `Profile execution v3` `seq` and `epoch` (`none` only for verified new or unbudgeted runs)
   - per-side 5D budget state (`FIT`, `WAIT`, `PAUSE`, `unknown`, or user-confirmed `off`)
4. **Returned manual chat handoff (never a file).** The user returns in chat all carried summary fields above plus the selector `status`, `reasons`, chosen unchanged ten-column row (if any), and explicit confirmation of the choice. Never accept a file pass-through, raw evidence, raw amounts, or external client commands, and never issue an extra called-mode invocation.

### Verification, mismatch rejection, and writer-path boundaries

1. **Exact match and fresh pre-dispatch checks.** Verify every returned field against the current run context, and before dispatch rerun both side-specific 5D checks freshly (or, for confirmed `off`, revalidate that no resource limits or `Profile execution v3` markers became active and that confirmed `off` still holds, never reporting a fake `FIT`). Accept only an exact current match for `selected` or permitted `fallback` consistent with the chosen side. Reject any changed item, changed `seq`, changed `epoch`, changed role, changed approvals, changed limits, stale run, changed budgets, or any other mismatch. Candidate-only `WAIT` never authorizes dispatch; honor any queued obligation.
2. **Resume and missing prerequisites.** Require fresh 5D checks (or revalidated confirmed `off`) before dispatch and a fresh handoff on resume; missing required state on resume pauses. When any prerequisite is absent, stop empirical use, explain why, and fall back only to permitted ordinary choices within the budget while preserving `WAIT`, `PAUSE`, and refusals.
3. **Both writer paths and preserved gates.**
   - **Session lanes (`references/lanes-intake-and-briefs.md` › `Section 3: Lane models, effort and expensive-model gate`):** session lanes stay host-vendor only, exact tier and table defaults bind, the `medium` effort cap stays except existing rule 4 escalation, `check-lanes.mjs` Reason requirements and the separate expensive-model question remain mandatory, and empirical output never overrides lane gates.
   - **Another vendor writes (`references/developer-brief-and-delivery.md` › `Section 0: Developer model, effort and reviewer setup`):** an accepted empirical selection is only a user-confirmed starting choice subject to normal allowed options, the separate expensive-model question after role selection, unchanged reviewer eligibility, `mstack-vendors` refresh, exact tiers, profile obligations, and §3 rejection, retry effort, and escalation rules.
