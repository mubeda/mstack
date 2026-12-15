# Plan format

This file is the contract between `mstack-plan`, which writes a plan, and the agents that execute it: inline execution from `execute-plan.md`, and `mstack-build`. Both plugins (`mstack-plan` and `mstack-build`) ship an identical copy. Change both copies in the same change, and handle plans written by the previous version (see "Executor and writer" and "Format changes").

## Folder layout

A plan folder is recognized by `plan.md`, `progress.md` and `execute-plan.md` sitting together.

```text
<plan-folder>/
  spec.md                    the approved spec the plan implements (binding authority)
  plan.md                    the overview: goal, constraints, sources, phases, file map
  phases/PHASE-01-<slug>.md  one file per phase, holding its tasks
  progress.md                the only status record (one row per task)
  execute-plan.md            the hand-off prompt that starts execution
  reviews/plan-review-<n>.md reviews of the plan and how each finding was handled
```

Phase numbers start at 01 and use two digits. A slug is lowercase, hyphenated, and at most six words.

## IDs

1. A task ID is `<phase>.<n>`, for example `1.1`, `1.2`, `2.1`. The phase number has no leading zero inside a task ID.
2. A task heading is exactly `### Task <ID>: <title>`, so tools that slice a plan by task heading find every task.
3. IDs are never renumbered once the plan is Approved. A task added later takes the next free number in its phase. A removed task stays in `progress.md` with the note "removed" (in `Scenario coverage: v1` plans, leading `removed: <reason>`) and is never reused.
4. Requirement IDs (`R1`, `R2`) and decision IDs (`D1`) come from `spec.md` and keep its numbering.

## plan.md

```markdown
# <Plan title in plain words>

Status: Draft | Approved <yyyy-mm-dd> (approved in chat by the user)
Spec: spec.md (Status line: <copied from the spec>, sha256 <first 12 hex digits>)
Repository: <repository root, relative to the plan folder, or "this repository">
Base: <branch the work starts from>

## Goal
One to three outcomes the user can observe, taken from the spec's Goals.

## Global constraints
Exact values copied from the spec (versions, limits, names, formats), one per line, each with its
source (spec section or R-id). Every task obeys them without repeating them.

## Review focus
Up to five failure modes or input classes the spec implies but no requirement scenario covers,
most likely first. Each one names the task whose tests pin it. "None found" is allowed after a check.

## Out of scope
Copied from the spec's Non-goals, one line each with its reason.

## Sources
- Repository rules: <AGENTS.md, CLAUDE.md, CONTRIBUTING, each with what it constrains>
- Repository docs: <path> (why it matters to this plan)
- External: <link or name given by the user> (what it decides, or "not reachable: <reason>")

## Stack and commands
Per layer, the language, the framework and the real build, test, lint and format commands,
each taken from CI config, a Makefile, a package manifest or a repository rule, and run once.

## Phases
| Phase | File | Goal | Round | Depends on | Tier |
|---|---|---|---|---|---|
| 1 | phases/PHASE-01-<slug>.md | ... | 1 | none | standard |

Phases in the same round run in parallel. A phase depends only on phases in earlier rounds.

## File map
| Path or external change | Action | Phase | Verification |
|---|---|---|---|
| `src/reset/token.ts` | create | 1 | `npm test -- token` |

Every file the plan creates, modifies or deletes, and every external change (a migration, a setting,
a dependency), appears once, with exactly one owning phase. Check every existing path.

Shared files reserved for the executor: <lockfiles, changelogs, docs indexes, progress.md>.
Parallel conflicts: "none" or, for each round with more than one phase, the paths two phases share
and the sequencing rule that keeps them apart.

## Traceability
| Requirement | Tasks |
|---|---|
| R1 | 1.1, 1.2 |

Every requirement in the spec appears here and maps to at least one task, and every Review focus item is pinned by a test in a named task. A Could requirement may map to "not planned: <reason>" (for a `Scenario format: v1` spec, requirement-level "not planned" never waives active scenarios; each excluded scenario still requires its own approved row in `## Scenario exclusions`).

## Scenario exclusions
| ID | Date | Reason | Approval |
|---|---|---|---|

Required for `Scenario coverage: v1` plans, even when empty (keep header and separator rows). Omit for unmarked legacy plans.

## End-to-end verification
The checks that prove the whole plan worked, taken from the spec's Verification section, each a
command or an observable result.

## Risks
- <Risk> -> <mitigation, or the task that handles it>

## Decisions
- P1. <planning decision>. Alternatives: <option and why it lost>. Decided by: user | agent's call.

## Appendix: questions record
- <yyyy-mm-dd> Q: <question> / Recommended: <answer> / Decision: <outcome>
- <yyyy-mm-dd> Evidence: <file or source> / Decision: <resolved without asking>
```

## Phase file

```markdown
# Phase <N>: <title>

- Goal: <one sentence, an outcome that includes its tests and docs>
- Round: <n>
- Depends on: <phase numbers, or "none">
- Owns: <paths and globs this phase may change>
- Must not touch: <paths other phases own>
- Skills: <skills every task in the phase loads, each with a reason>
- Read first: <repository docs and external sources for this phase, each with a reason>
- Checkpoint: <command and expected result, plus what the user can see, that proves the phase works>

## Tasks

### Task <N>.1: <title>

- Satisfies: <R-ids and the scenario names this task pins>
- Depends on: <task IDs, or "none">
- Files: create `<path>`; modify `<path>`; test `<path>`
- Interfaces: consumes <exact names and signatures from earlier tasks>; produces <what later tasks rely on>
- Skills: <skill> (<reason specific to this task>); <skill> (<reason>)
- Read first: <path or source> (<reason>)
- Tier: cheap | standard | most capable
- Approved models: <model>[, <model>] (user, <yyyy-mm-dd>)
- TDD: red-green | exempt (<reason>)
- Done when: `<command>` exits 0 and <expected output>

Steps

1. [ ] Write the failing test `<test name>` in `<path>` asserting <the spec's exact values>.
2. [ ] Run `<command>`. Expected: FAIL with <the message that proves the test checks the right thing>.
3. [ ] Implement <exact signature> in `<path>`, the minimum that makes the test pass.
4. [ ] Run `<command>`. Expected: PASS, <count> tests.
5. [ ] Prove the test can fail: <temporary break, such as an early return or reverting the fix>, then run `<command>`. Expected: FAIL. Restore the code and run it again. Expected: PASS.
6. [ ] Run the phase's lint and format commands. Expected: no errors.
```

### Field rules

1. **Satisfies.** Every task names at least one R-id, or "support" with the task it unblocks.
2. **Depends on.** Only IDs of tasks in this phase or in phases this phase depends on.
3. **Files.** Exact paths. A path that exists today was checked. A new path follows the repository's conventions.
4. **Interfaces.** Exact names, parameters and return types. An executor sees only its own task, so this is how it learns its neighbors' names.
5. **Skills.** Each skill by its bare name, the name in its SKILL.md without a plugin prefix (`test-driven-development`, not `superpowers:test-driven-development`), with a reason in six to twelve words that says what the skill does for this task. "none" is allowed. A skill that is not installed is marked "(not installed)". Never list a cross-vendor review skill here, because the reviewer depends on the host that executes the plan. The executor resolves each name on its own host (see Resume and staleness, rule 7).
6. **Tier.** A model tier, never a model name. The executor maps tiers to the models its host offers: a workflow puts the task's lane on that row of its model table, and an inline executor, which runs every task on its own session's model, uses the tier for the helpers it starts. A workflow with one developer model for every phase uses the tier to set that developer's effort.
7. **TDD.** Code tasks are red-green. "exempt" is only for work with no behavior to test (documentation, configuration with no logic, research, a pure command run), and the reason says which.
8. **Done when.** A command and its expected result, or an observable result with how to observe it. A task without one is not scoped yet.
9. **Steps.** Each step is one action with a checkable result. Every command step has an `Expected:` line. Steps name signatures and exact values, not full code bodies, except where the exact text is the deliverable.
10. **Approved models.** Optional, directly after Tier, at most once per task. Include it only when the user said yes to a flagged model for this task in a question of its own or named that model in the conversation. It covers only the models it names and only this task. A task without this line holds no approval, so an executing workflow asks before using a flagged model as its own rules say.
11. **Scenarios (`Scenario coverage: v1` plans only).** Required in every task's metadata (before `Steps`, outside fenced code blocks) when the plan targets a `Scenario format: v1` spec: exactly one anchored line `- Scenarios: R1-S1, R1-S2` (comma-separated active scenario IDs, each owning requirement listed in `- Satisfies:`) or `- Scenarios: none (support)` for support tasks. Multiple tasks may map to the same scenario ID. Omit in unmarked legacy plans.

## progress.md

```markdown
# Progress: <plan title>

Plan: plan.md
Spec: spec.md (sha256 <first 12 hex digits>)
Plan status: Draft | Approved <yyyy-mm-dd>
Plan review: <reviewer and model>, round <n>, <outcome>
Written by: <vendor>[, <vendor>] | unknown
Executor: none | inline | mstack-build
Code writer: claude | codex | antigravity
Branch: <working branch, once execution starts>

| Task | Title | Phase | State | Owner | Note |
|---|---|---|---|---|---|
| 1.1 | Token store | 1 | Open | | |

## Log
- <yyyy-mm-dd hh:mm> 1.1 In progress. Owner: inline.
- <yyyy-mm-dd hh:mm> 1.1 Closed. Executed by: claude. Evidence: `npm test -- token` exit 0, 4 passing. Commits: <a1b2c3d>..<e4f5a6b>.
- <yyyy-mm-dd hh:mm> Ruling: <what was decided>, because <why>. Cost if wrong: <impact>.
```

`Code writer:` is optional; `mstack-build` writes it once the writer is known, and `mstack-plan` leaves it out. An older plan folder may still carry one of the six removed host-led workflow names in `Executor:` (`mstack-claude-led-review`, `mstack-codex-led-review`, `mstack-antigravity-led-review`, `mstack-claude-led-dev`, `mstack-codex-led-dev`, `mstack-antigravity-led-dev`); see `## Executor and writer`.

### States

Exactly three states, the same three `mstack-build` shows in its status table.

| State | Meaning |
|---|---|
| Open | Not started, blocked, removed or dropped. The note says which, and why (in `Scenario coverage: v1` plans, only a leading `dropped: <reason>` or `removed: <reason>` marks a disposed task; non-disposition notes such as `blocked: 1.2 dropped` must not start with `dropped` or `removed`) |
| In progress | Someone is working on it, or it is in review or a fix round |
| Closed | Its Done when ran green, its review findings are resolved, and the evidence is in the log |

A dropped task needs the user's recorded decision in the log. A dropped or removed task does not unblock the tasks that depend on it. In `Scenario coverage: v1` plans, a dropped or removed task keeps State `Open` with leading Note `dropped: <reason>` (task definition kept in its phase file) or `removed: <reason>` (task definition deleted from its phase file, progress row retained) and a matching log line `- <yyyy-mm-dd> <hh:mm> <task-id> dropped|removed. User decision: <reason>`. Whole-phase drops dispose every task of the phase the same way. A previously dropped task may be restored with `- <yyyy-mm-dd> <hh:mm> <task-id> reinstated. User decision: <reason>` (newest decision wins) and clearing its `dropped:` Note; reinstatement applies to dropped tasks only, and removed task IDs are never reused.

## Scenario coverage

Plans created from a `Scenario format: v1` specification account for every active scenario ID in `spec.md` through either an unblocked retained task or an explicit approved exclusion.

### Signals and legacy detection

A plan is recognized as `v1` when any of four anchored signals appears outside fenced code blocks in its specified location (never matched inside inline code, mid-line prose, or fenced examples):

1. `Scenario coverage: v1` on its own line in `plan.md` before the first `## ` heading.
2. `Scenario coverage required: v1` on its own line in `execute-plan.md`.
3. Exact level-two heading `## Scenario exclusions` in `plan.md`, holding `| ID | Date | Reason | Approval |` and a 4-column separator row even when empty.
4. Exactly one `- Scenarios: <ID list>` or `- Scenarios: none (support)` line at the start of a line inside each task's metadata (before `Steps`) in every present in-folder phase file listed in `plan.md` › `## Phases`.

Only complete absence of all four signal kinds means `legacy`, regardless of `spec.md` format or legacy `Satisfies:` text (legacy `Satisfies:` text is never a marker). Partial markers, misplaced or duplicated markers, or unsupported versions (such as `v2`) fail closed.

### Inventory, Draft planning, dispositions and exclusions

- **Inventory, phase identity and Draft planning.** A `v1` plan requires a complete `Scenario format: v1` `spec.md` (same snapshot validation rules as `mstack-write-specs`) whose sha256 matches `progress.md` › `Spec:`. Phase identity must agree across `plan.md` › `## Phases` table numbers (unique, no duplicates), `phases/PHASE-NN-<slug>.md` file names, task `<phase>.<n>` ID prefixes, and `progress.md` `Phase` columns. Under `--planning`, a Draft `v1` spec is allowed only for a Draft plan whose `plan.md` header includes `Draft planning: approved YYYY-MM-DD`. Execution never runs against a Draft spec or Draft plan.
- **Dispositions, blocked dependents, reinstatement and remapping.** Only a leading `dropped:` or `removed:` Note marks a disposed task (non-leading notes such as `blocked: 1.2 dropped` stay non-disposed). Dropped and removed tasks never count toward scenario coverage and never unblock tasks that depend on them. Each task depends on all tasks, including dropped and removed ones, in prerequisite phases named by either the phase table or the phase file. Combine both lists (comma-separated phase numbers or `none`) and follow dependencies transitively. An unknown or self-referencing prerequisite phase is an error. Recheck older scenario-aware plans on resume because previously counted scenarios can now be blocked or missing. A non-Closed retained task depending on a disposed task loses its scenario assignments and is reported separately in `blocked` (`<task-id>: [<blocking-dep-id>, ...]`); it raises an error only when any of its mapped scenarios is neither covered elsewhere by an unblocked retained task nor validly excluded. Missing or malformed dependency definitions always fail as errors, and task readiness never changes. Reinstatement (`<task-id> reinstated. User decision: <reason>`, newest decision wins) applies to dropped tasks only; removed task IDs are never reused. Remapping a scenario to an unblocked retained task restores coverage. Missing scenario IDs are computed from the `spec.md` inventory even alongside disposition errors.
- **Explicit exclusions.** Each row in `## Scenario exclusions` (`| R1-S2 | 2026-12-13 | Separate change | P7 |`) requires an active scenario ID (never retired, unknown, duplicate, or conflicting with a retained task assignment), a valid canonical `YYYY-MM-DD` date, a non-empty reason, and a unique `P<n>` decision reference matching a unique entry outside fences in `plan.md` › `## Decisions` whose full text after `- P<n>. ` is exactly `User approved exclusion of <ID> on <YYYY-MM-DD>.` (no substring, quote, or rejected-proposal wrapper). Requirement-only `not planned` rows in `## Traceability` never waive active scenarios. Manual verification of user approval is still required before relying on an exclusion.

### Checker CLI

From the project root, run the read-only local script shipped in the installed skill folder (`mstack-plan`, `mstack-build`, or `mstack-verify`, Node.js built-ins only):

```bash
node <skill-folder>/scripts/scenario-coverage.mjs [--planning] <plan-folder>
```

It prints JSON `{mode, inventory, assignments, dropped, blocked, exclusions, missing, errors}` in stable ASCII order and exits `0` for valid `v1` or `legacy`, `1` on missing scenarios or invalid documents, and `2` on CLI misuse or unreadable paths. Pass `--planning` only during planning checks; omit it during execution and verification. `mstack-build` and `mstack-verify` also ship identical copies of their local summary helper (`scenario-summary.mjs`, for `--probe <plan-folder>` pre-screening and deterministic aggregation of integrated delivery counts and fresh scenario verdicts) and shared evidence rules (`scenario-evidence.md`).

### Who writes it

1. `mstack-plan` creates it with every task Open, `Executor: none`, and `Written by:` set to its own vendor (`claude`, `codex`, `antigravity` or `other`), or `unknown` when the session's vendor is not known (such as in Antigravity, where `mstack-plan` sends no `Leader model` line and does not ask for it). A session of another vendor that continues a Draft plan adds its own vendor to `Written by:`, unless the line holds `unknown` or the continuing session's vendor is unknown: then `Written by:` stays or becomes the bare value `unknown` while the continuing session is recorded in a log line.
2. During execution, exactly one agent writes it: the inline executor, or `mstack-build`. Lanes, external developers and subagents never edit it. They report, and the writer records.
3. The writer updates it every time a task changes state, and appends one log line per change with the evidence; every Closed line records `Executed by: <vendor>[, <vendor>]` (the vendors whose models changed that task's files) before `Evidence:`, or records `Executed by: unknown` (or omits `Executed by:`, which means `unknown`) when the executing session's vendor is not known (such as inline execution in Antigravity).
4. When the plan folder is inside the repository, the writer commits `progress.md` together with the work it records (inline) or in its own bookkeeping step (`mstack-build`).
5. A Closed log line names the commits that hold the work and, when they are not on the `Branch` line's branch yet, the branch they are on (a lane branch before integration). The `Branch` line names the branch execution continues on: the inline branch, or `mstack-build`'s integration branch.

## Executor and writer

`check-plan.mjs`, `execute-plan.md` and `mstack-build` all follow this one decision table to determine the current executor and writer of a plan folder. Its result is one of three: `recorded writer <vendor>`, `inferred way <session writes | vendor writes>`, or `ask (<reason>)`. Evaluate the rows in order and stop at the first row that matches:

| Row | Condition | Result |
|---|---|---|
| 0 | Any of the three older pre-six names (`mstack-codex-review-workflow`, `mstack-claude-review-workflow`, `mstack-claude-pm-codex-dev`) appears anywhere in `progress.md` or `execute-plan.md`, a start file's menu included. (The six removed `-led-review` / `-led-dev` names in a start file's menu are harmless.) | Stop the folder before changing any file, naming `mstack-build` as the replacement and telling the user to make the plan again. |
| 1 | Definition of execution history: the `Executor:` header line, the task table's `Owner` cells, and log lines in `## Log` that name an executor after the word `Executor` in any form (such as `Executor: x.` or `Executor set to x`, which also covers logs written before this format). Non-history prose (such as file paths in `Evidence:`) is never execution history. | Proceed to row 2 using only execution history. |
| 2 | The `Executor:` header is `none` or `inline` (or absent). This header wins over every log line, because an older start file sets the header alone; any `Code writer:` line left under such a header is stale and ignored. | `ask (no writer recorded)` |
| 3 | The `Executor:` header names a workflow (`mstack-build` or one of the six), and the newest executor log line names a different workflow. | Treat that newest executor log line's workflow as the current executor and evaluate rows 4 to 7 on it. |
| 4 | The current executor is `mstack-build`. | If a `Code writer:` line is present: `recorded writer <vendor>`. Otherwise: `ask (no writer recorded)`. |
| 5 | The current executor is a `-led-review` name (`mstack-claude-led-review` on Claude Code, `mstack-codex-led-review` on Codex, `mstack-antigravity-led-review` on Antigravity) on the host it carries. | `inferred way session writes` |
| 6 | The current executor is a `-led-dev` name (`mstack-claude-led-dev` on Claude Code, `mstack-codex-led-dev` on Codex, `mstack-antigravity-led-dev` on Antigravity) on the host it carries. | `inferred way vendor writes` |
| 7 | The current executor is one of the six removed workflow names, opened on another host than the one its name carries. | `ask (the folder was run from <host>)` |

Every takeover writes the `Executor:` header and one executor log line (`Executor: <name>.`) together. A switch to `inline` or `none` removes any `Code writer:` line in the same write, when the writer of the switch follows this format.

## Resume and staleness

1. Before executing, compute the sha256 of `spec.md` and compare its first 12 hex digits with the `Spec` line of `progress.md`. A mismatch means the spec changed after planning. For a `Scenario coverage: v1` plan (any of the four signals present), a stale hash blocks execution pending re-plan and fresh re-approval (never offer to continue on the old plan). For an unmarked legacy plan, stop and ask the user whether to re-plan the affected phases or continue on the old plan.
2. A plan whose status is Draft is not executed. Ask the user to approve it first, or to run `mstack-plan` again to finish it.
3. Resume on the branch in the `Branch` line when it has one, instead of creating a new branch.
4. A Closed task is never redone, but check first that its work is on that branch: `git merge-base --is-ancestor <last logged commit> HEAD`. When it is not, because `mstack-build` closed the task and stopped before integrating it, bring the logged commits in from the logged branch (`git cherry-pick <first>^..<last>`). When that branch is gone, set the task back to In progress and log why.
5. Pick the next task by dependencies, not by ID. A task is ready when every task in its Depends on line is Closed and every phase its phase depends on is Closed. Among ready tasks, take the lowest phase and then the lowest ID. A task marked removed or dropped is skipped, and a task that depends on one stays Open, blocked, and is listed in the final report.
6. A task left In progress by an earlier session was interrupted. Read its log lines and `git log` on the branch, then either finish it from where the evidence stops or restart it. Trust the log and the git history over memory.
7. Resolve every skill name on the executing host before using it: the plugin form (`<plugin>:<name>`) or the bare name, whichever the host lists. A skill the host does not have is skipped with a log line, and the task's steps still apply.
8. A different executor can take over at any point, because the state lives in `progress.md`, not in a session. The new executor sets the `Executor:` header and appends an executor-switch log line together; switching to `inline` or `none` removes any `Code writer:` line in the same write.

## Format changes

When a later version of this format changes what a field or a file means, the skill that reads a plan written by the earlier version says what it does with each old value. An old value is never consent to new, wider behavior. Ask the user once instead.

A progress file or start file that names one of the three older pre-six workflows (`mstack-codex-review-workflow`, `mstack-claude-review-workflow`, `mstack-claude-pm-codex-dev`) stops `mstack-build` before any work (row 0 of `## Executor and writer`): the plan is made again with `mstack-plan` in a new folder, and an old start file opened for inline execution behaves as written. A folder whose `Executor:` holds one of the six removed `-led-review` / `-led-dev` names continues under `mstack-build` by rows 5 to 7 of `## Executor and writer`.

A plan folder written before `mstack-receive-review` existed holds a copy of the review rules, `receiving-review.md`, and its `execute-plan.md` still points inline execution at that copy; the copy keeps working, with the older rules. `mstack-build` loads `mstack-receive-review` and ignores the copy.

A plan written before the approval line existed holds no approval, and no old value counts as an approval. A progress file without a `Written by:` line, or a Closed log line without `Executed by:`, records its writers or executors as `unknown`; a reader passes that on as `Writers: unknown` and never replaces it with a guess from the Owner column or the host. A progress file without a `Code writer:` line and without one of the six old names asks who writes the code.

An unmarked legacy plan written before `Scenario coverage: v1` stays on the legacy execution path with all Closed tasks, approvals, writers and costs preserved. After existing intake, approval and hash gates pass and before starting work, an executor offers a voluntary upgrade to `Scenario coverage: v1` once (skipping the offer if `progress.md` › `## Log` already contains `Scenario upgrade declined.` or the caller start file already passed a decline in this run). On yes, pause execution without modifying code and refer the user to `mstack-plan` to create a new Draft `v1` plan requiring fresh approval. On decline, append only `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` to `progress.md` › `## Log` at the first authorized progress write (when declining in `execute-plan.md` before handing off to `mstack-build`, pass that decline to `mstack-build` so it skips repeating the offer and logs the line once at its first authorized progress write), skip repeat offers on resume, and continue legacy execution unchanged. For a `Scenario coverage: v1` plan, a stale `spec.md` sha256 blocks execution pending re-plan and re-approval, whereas unmarked legacy plans keep the existing re-plan-or-continue question unchanged.
