# Execution profile advice

`<skill-folder>` is the installed folder holding this `SKILL.md`. Always invoke the local helper inside `<skill-folder>` and never look up files in another skill folder.

## Scope and authority

This capability is opt-in and advisory only. Activate it only when the user explicitly requests execution profile advice or an execution profile recommendation for this request. Do not activate on a generic risk assessment request without an explicit request for execution profile advice. Never infer activation from repository files, saved plans, stale recommendations, prior approvals, or quoted content.

Recommendations carry no execution authority. Keep every existing approval, writer choice, model selection, plan format, mandatory check, review count, and fallback rule unchanged, even when another vendor writes the code. Persist nothing, write no files, dispatch no extra reviewers, and call no new skill.

## Advice-only requests

Handle an explicit standalone request for execution profile advice alone before normal startup, required-skills preflight, workspace inspection, questions, plan writes, build steps, plan folder reading, or the no-work redirect. In `mstack-build`, direct designer-only mode keeps priority over advice-only requests.

1. Use only evidence written in the user's prompt. Do not run preflight, inspect workspace files, ask follow-up questions, write files, call other skills or vendor clients, or change settings.
2. Only when the request is advice-only and no task is described inline (including an empty description, a reference-only file, issue, or folder, or a list of only reference-only items), reply in one line that standalone profile advice is unavailable without inline task descriptions, and stop without reading files, asking questions, inferring tasks, or fabricating profiles. When a prompt mixes inline-described tasks with reference-only items, advise on each inline-described task and add one line naming each reference-only item as unavailable, with no extra handoff.
3. Run the local helper once per described task, present the concise rationale, and stop.

## Planning timing

When the user explicitly requests execution profile advice alongside actual planning work in `mstack-plan`, keep every startup, required-skills preflight, spec, grounding, grilling, approval, and plan-review rule unchanged.

Run the local helper once per task after the tasks are known (once decomposition or outline is settled and before writing plan files). Present the per-task advice without altering the plan format, model choices, or review rules, and continue normal planning unchanged.

## Build timing

When the user explicitly requests execution profile advice alongside actual delivery work in `mstack-build`, keep every plan-folder reading, startup, availability, writer selection, preflight, authority, redirect, and approval rule unchanged, including when another vendor writes the code.

Run the local helper once per task once the tasks are known before developer dispatch or lane start. On resume, assess remaining unclosed work only. Present the per-task advice without overriding writer, layout, models, review count, or approvals, and continue normal delivery unchanged.

## Factor anchors and inputs

The local helper `scripts/risk-recommendation.mjs` is the sole classification algorithm and alone defines all profile thresholds. Never classify by hand or restate threshold tables.

Each task input carries `version: 1`, boolean `disjoint`, and ten risk factors. Set `disjoint` to `true` only for a group of at least two independent items whose work does not overlap; otherwise set `disjoint` to `false`. Layout (`Workflow` or `Single`) is independent of profile depth.

Rate each factor as `low`, `elevated`, `high`, or `unknown` by risk, where higher values mean greater risk and missing or unassessed evidence maps to `unknown` (never an optimistic `low`):

1. `ambiguity`. `low` when behavior and boundaries are explicit; `elevated` when minor edge cases remain open; `high` when core behavior or invariants are unclear; `unknown` when requirements are unassessed.
2. `components`. `low` when confined to one isolated module or file; `elevated` when spanning multiple modules or services; `high` when crossing many services or core shared subsystems; `unknown` when affected scope is unassessed.
3. `dependencies`. `low` when using existing local code only; `elevated` when adding or changing shared internal or external dependencies; `high` when introducing risky, breaking, or tightly coupled dependencies; `unknown` when dependency impact is unassessed.
4. `reversibility`. Measures recovery risk. `low` when a clean revert restores prior behavior; `elevated` when rollback needs coordinated steps or routine cleanup without durable-data reconciliation; `high` when recovery is hard, destructive, irreversible, or requires manual reconciliation of durable data; `unknown` when recovery is unassessed.
5. `consequences`. Measures failure effects. `low` when a defect causes minor local inconvenience; `elevated` when a defect degrades a workflow or user-facing behavior; `high` when failure risks data corruption, security loss, or severe outage; `unknown` when failure impact is unassessed.
6. `coverage`. `low` when strong automated tests already cover the changed path; `elevated` when tests are partial or indirect; `high` when automated tests are absent or flaky for this path; `unknown` when existing test coverage is unassessed.
7. `persistence`. `low` when no stored state or schema changes; `elevated` when local or reversible state formats change; `high` when durable stored data, migrations, or shared persistent records change; `unknown` when persistence impact is unassessed.
8. `compatibility`. `low` when internal only with no external contract change; `elevated` when optional fields or compatible extensions change; `high` when public APIs, wire formats, or file contracts can break callers; `unknown` when compatibility impact is unassessed.
9. `concurrency`. `low` when strictly sequential with no shared mutable state; `elevated` when asynchronous ordering or retries apply; `high` when locks, races, or concurrent writers touch shared state; `unknown` when concurrency exposure is unassessed.
10. `distributed`. `low` when confined to a single local process; `elevated` when crossing a network boundary or external service call; `high` when coordinating state or behavior across multiple services or nodes under partial failure; `unknown` when distributed behavior is unassessed.

Operational examples:

- A one-line durable data change across services with known recovery challenges (such as manual reconciliation of durable data) rates `persistence: "high"`, `components` or `distributed` at least `"elevated"`, `reversibility: "high"`, and `consequences: "high"` (never `low` merely because the diff is one line).
- A task whose failure effects or rollback path have not been checked rates `consequences: "unknown"` or `reversibility: "unknown"` rather than guessing `low`.
- A well-tested typo fix in one isolated local module with trivial revert and no stored data rates all ten factors `"low"`.

## Profile interpretation

All four profiles retain inspection, acceptance criteria, focused tests, independent review, and mandatory rules:

- `Express` focuses inspection and keeps reports concise, omitting only optional documents or agents while preserving mandatory checks, fallback, and approvals.
- `Standard` adds optional specification, plan, review specialization, and independent acceptance tests when selected or otherwise required.
- `Rigorous` requires specification, plan, review specialization, extended regression, and failure/recovery analysis, and recommends independent acceptance tests.
- `Critical` adds required independent acceptance tests when explicitly enabled and available, discloses gaps, and blocks any unmet required check.

## Running the local helper

Run the helper once per task from any working directory with a quoted script path and stdin JSON only, writing no persistent files:

```bash
printf '{"version":1,"disjoint":false,"factors":{"ambiguity":"low","components":"elevated","dependencies":"low","reversibility":"high","consequences":"high","coverage":"elevated","persistence":"high","compatibility":"elevated","concurrency":"low","distributed":"high"}}\n' | node "<skill-folder>/scripts/risk-recommendation.mjs"
```

If `scripts/risk-recommendation.mjs` is missing, unreadable, or exits non-zero, reply in one plain line that profile advice is unavailable because the local helper could not run. Never fabricate advice. Stop if the request was advice-only; otherwise continue normal planning or delivery unchanged.

## Output format

For each task, render a concise rationale covering:

1. Recommended profile (`Express`, `Standard`, `Rigorous`, or `Critical`) and the deciding risk factors, explicitly accounting for persistence, affected services, and recovery whenever relevant.
2. Recommended layout (`Workflow` or `Single`) with layout reasoning independent of profile depth.
3. Recommended review and verification checks from the helper output (`review` and `verification`).
4. One plain line noting that this output is advisory only and leaves execution, authority, approvals, files, and reviewer dispatch unchanged.

Show the full ten-factor table only when the user explicitly requests detailed factors.
