---
name: mstack-plan
description: Use when the user has a spec, requirements or a spec.md and wants an implementation plan, a master plan, a phase or task breakdown, or work decomposed for agents, or says "plan this", "break this down", "decompose the spec", "create the plan" or "plan the implementation", even if they do not name this skill. Turns an approved spec into a reviewed, phase-by-phase, test-first plan with the right skills named for every task, a progress file, and an execute-plan.md that starts inline or multi-agent execution. Plans only; it never implements, and it does not run an existing plan (`mstack-build` does that).
---

# mstack plan

After a context compaction, read this whole file again: only its start may be left.

You turn an approved spec into an implementation plan that an agent in a fresh session can execute task by task. The plan is the deliverable. You never implement it.

A good plan maps every spec requirement to a task sized for one fresh session with a failing-first test and matched skills, passes review via `mstack-vendors` (or its fallback), and ships `progress.md` and `execute-plan.md` so inline runs and `mstack-build` can execute, hand over, and resume it.

## Host tools

This skill runs in Claude Code, in Codex and in Antigravity. It names roles, not tools.

| Role | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Your question tool | `AskUserQuestion` | A numbered round in chat, then wait for the reply | `ask_question`, then wait for the reply |
| Your subagent tool | `Agent` | The session's agent tool if it has one, otherwise a separate read-only `codex exec` run | `invoke_subagent`, on the subagent tier that the `antigravity` row of the model call below names under "How to set" |
| Loading a skill | The Skill tool | Read the skill's SKILL.md and follow it | Read the skill's SKILL.md with `read_file` and follow it |
| The skill folder | The base directory shown when this skill loaded | The folder of this SKILL.md | The folder of this SKILL.md |
| The cross-vendor reviewer | From `mstack-vendors`, at Phase 7 | From `mstack-vendors`, at Phase 7 | From `mstack-vendors`, at Phase 7 |
| `<host>` for the scripts | `claude` | `codex` | `antigravity` |

Without a subagent tool, do the delegated step yourself and say so.

Set the model on every subagent, because one started without it runs on this session's model, the most expensive choice. Before the first subagent, before phase 3 sets a tier, and before phase 7 calls `mstack-vendors`, make one called-mode call to `mstack-best-model-for` with exactly this message:

```text
Called by: mstack-plan
Vendor: all
Tiers: cheap, standard, most capable
Task: code review
```

The block returns three rows per request (`claude`, `codex`, `antigravity`), and a missing row is never an answer. This host's vendor is `claude` in Claude Code, `codex` in Codex and `antigravity` in Antigravity for the model call; for `progress.md` and `mstack-vendors`, this session's vendor is `claude` in Claude Code, `codex` in Codex and `unknown` in Antigravity.

Rule 8 of phase 3 governs every model named here and below: no flagged model runs or is written without its own yes. Before the first lookup, read "Before the round" in `references/expensive-choices.md`: it says which model a lookup takes while the `cheap` row is flagged, and gives the second call for the alternatives.

Its `cheap` answer for this host's vendor, as rule 8 settled it, goes on every read-only search or lookup; its helper answers fill `execute-plan.md` in phase 5. Its `code review` answers fill the `Models` line sent to `mstack-vendors` in phase 7 for the reviewer vendors other than this host (`codex` and `antigravity` in Claude Code, `claude` and `antigravity` in Codex, `claude` and `codex` in Antigravity), always converting any Claude model to its full headless id from `Claude headless id` / `How to set`, never an alias.

A called skill ends that skill, never your turn. Resolve its result block internally without printing raw called-skill blocks into chat (emit only required notices, warnings and questions), and start your next step in the same turn.

## Files in this skill

| File | When |
|---|---|
| `references/plan-format.md` | Phases 3 and 5: layout, fields, states, resume (`mstack-build` shares it) |
| `references/codegraph.md` | Phase 1, before reading code |
| `references/plan-review.md` | Phase 7 |
| `references/expensive-choices.md` | Rule 8: before first lookup, phase 3 after rule 7, and whenever a stage or slot appears or changes |
| `references/resume.md` | Section 0, when the folder already holds a plan |
| `references/old-start-file.md` | Section 0, when `references/resume.md` migrates an older `execute-plan.md` |
| `references/research.md` | Phase 1, step 6 |
| `references/required-skills.md` | Section 0 before planning, and Preflight after the script |
| `references/risk-recommendation.md` | Section 0, opt-in profile advice alone or alongside planning |
| `references/execute-plan-template.md` | Phase 5 |
| `scripts/check-required-skills.sh` | Preflight |
| `scripts/check-plan.mjs` | Phases 6 and 7 |
| `scripts/scenario-coverage.mjs` | Phases 5, 6 and 7 (called by `check-plan.mjs`) |
| `scripts/risk-recommendation.mjs` | Section 0 and Phase 5 opt-in profile advice |

## Ground rules

1. **Plan, do not build.** Write only inside the plan folder, never edit repo code, and never commit or push unless asked.
2. **The spec binds.** The plan argues from it. Undecided requirements go back to `mstack-write-specs`, never into the plan as guesses.
3. **Facts are yours, decisions are the user's.** Settle and cite facts from the repo, docs and sources; ask only for decisions, with recommendations.
4. **Test first.** Behavior tasks use red-green (failing test, failure run, minimal code, passing run, failure-still-fires check). Non-behavior work is exempt only with the reason written down.
5. **The review always runs.** Review every plan before approval via `mstack-vendors` or its fallback (`references/plan-review.md`); never ask whether to review.
6. **Approval is an explicit yes to the written plan.** Outline approval, "just write it", silence or a review verdict never approve; post-approval edits revert to Draft.
7. **Keep secrets out.** Cite sources by link or name; never copy credentials, tokens or personal data.

## 0. Start

**Opt-in profile advice (before startup).** Only on an explicit user request for execution profile advice for this request, follow `references/risk-recommendation.md` (`Advice-only requests` stops here with no preflight, workspace reads, writes, or questions, reporting unavailable in one line if no task is described inline; alongside planning, continue startup normally and follow `Planning timing`).

**Required skills, first.** For actual planning, before any planning question or other planning work, check `mstack-find-skills`, `mstack-best-model-for`, `mstack-receive-review`, `mstack-research` and `mstack-vendors`. Follow `references/required-skills.md` now, before any planning step: it gives the three cases and install block. Its rules bind.

There is no built-in fallback for any of them.

Optional project lessons (intake and completion): follow `references/optional-lessons.md`.

Then send one message that restates the user's goal in a sentence and asks these questions together with your question tool. Skip a question only when the request already answers it.

1. **Where should the plan go?** Recommend, in this order: the folder the spec already sits in when it is a plan folder of its own, the repository's existing plans folder if it has one (look for `docs/plans/`, `plans/`, `docs/specs/`), or `docs/plans/<yyyy-mm-dd>-<slug>/`. Accept any path.
2. **Which spec?** Only when the request names none. Offer the specs you find (`rg -l --glob '*.md' '^### R1\b'`, `docs/specs/`), newest first.
3. **External sources.** Ask whether there is any information outside the repository the plan should use, such as links, wiki pages, design files, tracker issues, API or vendor documentation, or earlier decisions. Recommend "none" only when the spec's Source line and the repository docs already cover the work.

Do not ask for a reviewer model in this first message: tell the user in one line that the reviewers and their models are chosen at the plan review in phase 7. In Antigravity this skill sends no `Leader model` line and does not ask for it. When you asked any of questions 1 to 3, end your turn and wait for the reply before running Preflight or reading the code.

When the folder already holds a plan (`plan.md` and `progress.md`), read both and resume instead: read `references/resume.md` first and follow it before any other step. Its rules bind.

## Preflight

```bash
bash <skill-folder>/scripts/check-required-skills.sh --host <host>
```

It checks `node`, `git` and the five shared skills, and notes the recommended mstack skills.

Then read "What the preflight found" in `references/required-skills.md` and do what it says for each `MISSING` line; its rules bind. This skill installs nothing itself.

## 1. Ground

Read before you ask. Send broad searches to your subagent tool and ask it for file pointers and short excerpts, not file dumps.

1. **The spec.** Read it in full. If it lives outside the plan folder, copy it to `<plan-folder>/spec.md` and record the original path under `plan.md` › Sources. If its Status is Draft, tell the user and recommend finishing it with `mstack-write-specs` first; plan from a Draft only on the user's explicit yes, and record that (for a Draft `Scenario format: v1` spec, write `Draft planning: approved <yyyy-mm-dd>` in `plan.md`). With no spec at all, recommend `mstack-write-specs` with its save location set to `<plan-folder>/spec.md`, and stop until the spec exists. When the whole change touches one or two files with an obvious approach, say that it needs no plan, and stop unless the user still wants one.
2. **Repository rules.** Read every AGENTS.md, CLAUDE.md, CONTRIBUTING and README that applies. They bind the plan, the same as the spec.
3. **Documentation.** Find the repository's docs and decide which ones this plan must use.
   - Look in `docs/`, `doc/`, `documentation/`, `adr/`, `adrs/`, `decisions/`, `rfcs/`, `design/`, `architecture*`, `specs/`, `plans/`, `wiki/`, any docs index, and every path the rules files or README point to.
   - Search them case-insensitively for the spec's nouns: requirement names, components, entities, endpoints, screens. One hit is enough to read the file.
   - Keep each doc that constrains or explains the work, with its path and one line on why it matters. Earlier plans and specs in the repository show its conventions.
   - Each relevant doc goes into `plan.md` › Sources and into the Read first line of every phase and task it affects.
4. **External sources.** Read each source the user gave, with whatever tool the session has (a web fetch, a connected tool, `gh`). These are the sources somebody handed you; facts nobody gave are step 6's. Keep only what bears on the plan and cite it. When a source cannot be reached (a login, no connector), ask the user to paste the part that matters, and record it as "not reachable: <reason>" until they do.
5. **The code.** Follow `references/codegraph.md` before reading code. Then map the entry points, the conventions, the test layout, and every existing file the spec touches. Take the build, test, lint and format commands from CI config, a Makefile, a package manifest or a repository rule, and run the test command once to confirm it works (skip and say so when it needs services or takes very long).

6. **Research what the repository cannot answer.** After the code is read, list two kinds of item:
   - every package, SDK or external API that the spec's work adds, upgrades or uses in a way the repository does not use yet;
   - every name, signature, command, flag, limit or behavior of something outside the repository that a task's steps would state, and that the spec, the repository and the user's sources do not give.

   With no item, or with one, follow `references/research.md`: it holds the exact message for `mstack-research` and the rules for reading its result block. Its rules bind.

   Never state a call, a flag or a default of an external package in a task when neither the repository nor a claim of the block supports it.

## 2. Questions

Grill the plan, not the spec. The spec settled what to build. Ask only the decisions the spec leaves to the plan, such as the order of delivery, one pull request or several, the level of tests where the spec names none, migration and rollout order, what may be stubbed, and which existing code to reuse or replace.

1. Model the open decisions as a tree. The frontier is every decision whose prerequisites are settled. Ask the whole frontier in one numbered round, never one question at a time and never everything at once. A question that depends on another open question waits for a later round.
2. Settle facts yourself and never ask them. In each question's body, cite the doc, source or file that frames it.
3. Word each question so that "yes" accepts your recommendation, and accept answers by number. Each item has the question, a short context with lettered options, and a last sentence with your recommendation and its reason.
4. Recompute the frontier after every answer. Stop when it is empty, then restate the shared understanding in a few lines and wait for the user to confirm it.
5. A question about a requirement itself (what the system must do) is a spec gap. Name it, recommend updating the spec with `mstack-write-specs`, and do not plan that part until it is settled.
6. Record every decision and every fact that resolved a question in `plan.md` › Appendix: questions record.

## 3. Decompose

Follow `references/plan-format.md`.

1. **Task size.** A task is the smallest unit that has its own test cycle, ends in a result that can be checked on its own, fits one fresh agent session, and is worth its own review: a reviewer could reject it while accepting its neighbor. Fold setup, configuration and docs into the task that needs them. Never split by layer, by time, by step count, or by the word "and" in a goal. Cut vertical slices that go through every layer the behavior needs.
2. **Phases.** A phase groups tasks into one outcome with a checkpoint the user can see. A simple change is one phase. Otherwise order phases as: prefactoring that makes the change easy, then the foundation everything else needs, then one phase per user story in the spec's priority order, then polish only if something is left.
3. **Wide changes.** Expand first (add the new form next to the old), migrate the callers in batches, then contract (remove the old form) in a task that depends on every batch.
4. **Dependencies.** Each task's Interfaces say what it consumes and produces, with exact names and signatures. Group phases into rounds from their dependencies. Phases in the same round must own disjoint files, build outputs, fixtures and shared types, or be sequenced. Reserve shared hot files (lockfiles, changelogs, docs indexes, `progress.md`) for the executor.
5. **File map, traceability and scenarios.** Follow `references/plan-format.md` › File map, Traceability and Scenario coverage (for `Scenario format: v1` specs, account for every active scenario ID).
6. **Red-green.** Each GIVEN/WHEN/THEN scenario in the spec becomes a test step with the spec's exact values, and each negative scenario becomes a test that proves what must not happen. Use the step pattern in `references/plan-format.md`.
7. **Tiers.** Give each task a model tier: cheap for a fixed command or a fully specified edit, standard for well-specified code, most capable for security, stored data, concurrency, or a design call the plan leaves open.
8. **Expensive stages and slots.** One principle stands above every other instruction of this skill and its references: this skill never runs and never writes a flagged model, in any step or file, unless the user said yes for exactly that stage or slot or named it. Wherever another instruction names a tier's row or a model (a helper of Host tools, the helper rows the start file is filled from, a retry, a migration), read it as "the choice settled for that slot under this rule". When this principle and another instruction disagree, the principle wins. The rest of this rule is in `references/expensive-choices.md`: read it after rule 7 has set the tiers, before any tier or model is recorded, and again whenever a stage or slot appears or changes. Its rules bind like this one.

Then show the user the outline before writing the full files: a numbered list of phases with their round, and under each, its tasks with title, Satisfies and Depends on, plus the file map in short. Ask whether the granularity is right, whether each dependency is real, and whether to merge or split anything. Recommend approving it when you see no problem. Revise until the user approves the outline.

## 4. Skills

Name the skills for every phase and task with one call:

1. Load `mstack-find-skills` in called mode. Say that `mstack-plan` is calling, and give every task of the approved outline as a work item (its ID, goal and files). When the repository holds skill folders of its own that are not installed (for example `plugins/*/skills/`), add the line `Also read: <those folders>`.
2. Read its result block. Each task's Skills line takes the skills of that task's section, with their reasons. A skill every task in a phase needs goes on the phase instead.
3. When the block lists candidates for gaps, ask the user in one round which to install. For the ones accepted, load `mstack-find-skills` in user mode with one `Install: <source>@<skill>` line per accepted candidate, the source copied unchanged from the block (an `owner/repo` or a web address); it asks how to install, without searching again, and reports each candidate. A skill it reports as installed goes into the plan with the note "installed <yyyy-mm-dd>, loads in a new session". A skill for which it only showed a command for the user to run (the Antigravity plugin route) is recorded as "not installed: the user runs <the command shown>", and its task runs without that specialist until the user has installed it.
4. A gap the user skips, or a search that did not run, is recorded in `plan.md` › Decisions, so the executor knows the task runs without a specialist.

Never install anything without the user's yes.

## 5. Write the plan

Write every file in `references/plan-format.md` › Folder layout, filling every field. For a `Scenario format: v1` spec, include all four coverage signals (`references/plan-format.md` › Scenario coverage). Copy `references/execute-plan-template.md` into `execute-plan.md` and fill every planning-time placeholder, including the recommended mode and its reason (write `pending (Phase 7 plan review)` on `Plan reviewed by` so Phase 6's `check-plan.mjs` passes, then replace it in phase 7 after the plan review completes). Fill its helper placeholders from the `mstack-best-model-for` answers of the Host tools call, for every vendor the block has rows for, because the executing session may run on another host and may not have that skill. A plan made in Claude Code or Codex has no `antigravity` rows: write its Antigravity helper placeholders as `none (planned in <host>)`. A placeholder whose answer is flagged takes what rule 8 of phase 3 settled for that slot: the flagged model after its yes, otherwise the alternative. Rule 8's principle holds for every value of the start file. Create `progress.md` with every task Open, `Executor: none`, `Written by: <claude|codex|unknown>` (`claude` in Claude Code, `codex` in Codex, `unknown` in Antigravity), and the first 12 hex digits of `spec.md`'s sha256 (`sha256sum` or `shasum -a 256`).

Keep it proportionate. Steps name exact signatures, values and commands, not whole code bodies. A plan several times longer than its spec, or longer than the code it describes, has written the code instead of planning it.

## 6. Check

1. Run `node <skill-folder>/scripts/check-plan.mjs <plan-folder>` and fix every line it prints.
2. Then read the plan against what the script cannot see. Every step decides something (no "TBD", no "handle edge cases"). Names and signatures agree across tasks. Each phase file can be executed by someone who read only it and the plan header. Every Read first entry exists. The Review focus is filled or says why it is empty.
3. Stop after three passes, and list for the user whatever still fails.

## 7. Plan review

Read `references/plan-review.md` and follow it in full.

1. Call `mstack-vendors` with the exact literal message of `references/plan-review.md` (never a summary): `Called by: mstack-plan`, `Host: <claude-code|codex|antigravity>`, `Workspace: <repository root>`, no `Leader model` line, `Job: plan review`, `Writers:` from `progress.md`'s `Written by:` (`unknown` when missing or `unknown`), and `Models:` from `mstack-best-model-for` (`code review`) for `claude`, `codex` and `antigravity` minus this host's own vendor (always the full headless id for `claude`).
2. When the result block offers reviewers (`Recommend:` names a reviewer), ask the user once with your question tool which offered reviewers should review and on which model: recommend the single vendor on `Recommend:`, offer every other `available` reviewer row as an extra, and show each model, effort and Record value. If any chosen default model is flagged as expensive in `mstack-best-model-for`, ask a question of its own naming the next non-flagged model down (a model the user explicitly typed draws no question; a session that cannot ask runs the recommendation on non-flagged models). Whenever the user's chosen reviewer subset differs from the discovery block's full set of `available` reviewer rows (including accepting `Recommend:` alone when another reviewer row is also `available`, choosing the extra reviewer alone, or picking a subset) OR any model or effort differs from `Models:`, send one selection refresh message to `mstack-vendors` with `Models:` holding only the chosen reviewer(s) and their final model and effort, and run every `available` reviewer row of that execution block.
3. When the block recommends `a fallback review`, ask no pick question and no model question, warn the user, and follow the block's `Steps` for the fallback review.
4. Run the final block's commands and `Steps` (with two chosen reviewers, one after the other in Antigravity; sequential or parallel in Claude Code and Codex), and hand each reviewer's output unchanged and unmerged to `mstack-receive-review` once per review with the three caller lines (`Review:`, `Writers:`, `Reviewer vendor:`). Record how each finding was handled in `reviews/plan-review-<n>.md`. Any phase or task a fix adds, splits or moves to a flagged tier passes rule 8 of phase 3 first. At most two review rounds.

## 8. Approval

Give the user the plan folder's path, a five-line summary (goal, phases and rounds, task count, the review verdict, open gaps, with research that did not run and `pages not opened (<reason>)` named among the gaps), and the review findings the run did not apply: each one kept for approval with your recommendation, and each one rejected because it contradicted a decision already made. Then ask for an explicit yes to the written plan, with any of those findings the user wants applied. On yes, set `Status: Approved <yyyy-mm-dd> (approved in chat by the user)` in `plan.md` and `Plan status: Approved <yyyy-mm-dd>` in `progress.md`, and run `check-plan.mjs` once more. Any later edit sets both back to Draft.

## 9. Hand-off

Report in this order:

1. The goal and the outcome in one line, with the plan folder's path.
2. Phases with their rounds as a small dependency graph, and the task count.
3. The skills named per phase, the installs the user accepted, and the gaps left. What `mstack-research` was asked, in one line, or that nothing external was needed, or that it did not run.
4. The review: each reviewer, its model, its Record value, verdict, findings fixed, deferred and rejected.
5. How to start: "Open a new session in the repository and say: execute `<plan-folder>/execute-plan.md`." That file first asks whether to run it inline or with `mstack-build`. It recommends inline or a workflow. Say which and why.

Do not start execution in this session unless the user asks. A fresh session starts with a clean context and the plan as its only memory, which is what the plan was written for.
