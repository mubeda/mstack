# execute-plan.md template

Read this in Phase 5. Copy the template into `<plan-folder>/execute-plan.md` and fill every planning-time placeholder: the title (`<plan title>`), the plan folder (`<path of the plan folder, relative to the repository root>`), the date (`<yyyy-mm-dd>`), the base branch (`<base>`), the slug (`<slug>`), the planning host (`<Claude Code | Codex | Antigravity>`), the recommended mode and its reason (`<Inline | Workflow>`, `<one sentence from the plan>`, `<a | b>`, `<the reason above>`), and the helper models (`<cheap helper: claude>`, `<cheap helper: codex>`, `<standard helper: claude>`, `<standard helper: codex>`, each written as the model and its effort from `mstack-best-model-for`'s answers for `cheap` and `standard`, and `<cheap helper: antigravity>`, `<standard helper: antigravity>`: for a plan made in Antigravity each is written as "the subagent tier `<tier>`" settled by rule 8 of `SKILL.md` phase 3, and for a plan made in Claude Code or Codex each is written as `none (planned in <host>)`, with `Claude Code` or `Codex` as the host). Set `- Plan reviewed by: pending (Phase 7 plan review)` in Phase 5 so Phase 6's `check-plan.mjs` passes, then replace it in Phase 7 once the plan review completes (one entry per reviewer: vendor, model and effort when set, and Record value, separated by `; ` when two reviewers ran; or `fallback review (<Record>)`). Rule 8's principle of `SKILL.md` phase 3 holds for every value you fill in: the start file names no flagged model that has no yes for its slot. Leave every runtime placeholder in code spans or code blocks (`<branch>`, `<repository root>`, `<prompt file>`, `<scratch file>`, `<name>`) untouched, because the executing session fills them at run time, possibly on another host. The file must work on its own: the session that executes it may not have `mstack-plan` installed, so everything the executor needs is in the file, and nothing points back into this skill's folder.

Pick the recommended mode from the plan itself.

- Recommend **Workflow** when a round has two or more phases, or when the plan has more than about eight tasks, or when a shipped mistake would be costly (security, stored data, money, a public API). Lanes run in parallel and every task or phase gets its own review.
- Recommend **Inline** otherwise. One session implements the tasks in order, and one review covers the whole branch. It costs the fewest tokens.

Write the reason as one sentence that names the fact from the plan that decided it.

For a scenario-aware plan (`Scenario coverage: v1` in `plan.md`), append one standalone line `Scenario coverage required: v1` immediately after `- Recommended mode: ...` in the copied `execute-plan.md`. Omit that standalone line for unmarked legacy plans.

## Template

````markdown
# Execute plan: <plan title>

You are about to execute an approved implementation plan. Read this whole file before doing anything.

- Plan folder: <path of the plan folder, relative to the repository root>
- Spec: <plan-folder>/spec.md (binding authority; the plan argues from it)
- Planned on: <Claude Code | Codex | Antigravity>, <yyyy-mm-dd>
- Plan reviewed by: <reviewer and model>
- Base branch: <base>
- Recommended mode: <Inline | Workflow>, because <one sentence from the plan>

## 1. Check the plan

1. Read `progress.md`, `plan.md`, `spec.md` and every file in `phases/`.
   Check that the three shared skills `mstack-vendors`, `mstack-best-model-for` and `mstack-receive-review` are in this session's skill list (each as `<name>` or `<plugin>:<name>`). When any of them is missing, stop before any work or file change, print this install block once per missing skill (every line, never running any command), and end your turn:

   ```text
   This start file needs <name>, which is not installed.
   Claude Code: claude plugin marketplace add mubeda/mstack, then claude plugin install <name>@mstack
   Codex:       codex plugin marketplace add mubeda/mstack, then codex plugin add <name>@mstack
   Antigravity: agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/<name>
   Skills CLI:  npx skills add mubeda/mstack --skill <name> -g -a <claude-code|codex|antigravity> -y
   Or install mstack-setup the same way and run it: it installs everything the mstack skills need.
   Then start a new session.
   ```

2. If `progress.md` says `Plan status: Draft`, stop. Tell the user the plan is not approved and ask them to approve it, or to finish it with `mstack-plan`.
3. Compute the sha256 of `spec.md` (`sha256sum spec.md` or `shasum -a 256 spec.md`). If its first 12 hex digits differ from the `Spec` line of `progress.md`, the spec changed after planning. If the plan carries any scenario-coverage signal (step 4 below), a stale hash blocks execution pending re-plan and fresh re-approval: stop and do not offer to continue on the old plan. For an unmarked legacy plan, stop and ask the user whether to re-plan or continue on the old plan.
4. **Scenario coverage read-only check (after steps 2 and 3 pass, before any recovery, file edit, or work).** Scan outside fenced code blocks for the four anchored scenario-coverage signals: `Scenario coverage: v1` before the first `## ` heading in `plan.md`, `Scenario coverage required: v1` on its own line in `execute-plan.md`, exact `## Scenario exclusions` in `plan.md`, and `- Scenarios:` at the start of a line in task metadata (before `Steps`) in listed in-folder phase files. Legacy `Satisfies:` text, prose mentions, inline code and fenced examples are never signals.
   - **If any signal (or an unsupported version such as `v2`) is present (scenario-aware plan):** never treat the plan as legacy; partial or unsupported markers fail closed. Run the read-only coverage check now (before any recovery or work). If `mstack-build`'s local `scripts/scenario-coverage.mjs` is installed and Node is available, run `node <mstack-build-skill-dir>/scripts/scenario-coverage.mjs <plan-folder>` (without `--planning`, expecting JSON with `"mode": "v1"` and exit 0); otherwise (self-contained inline parity, with no dependency on `mstack-plan` or `mstack-build`) perform all of these written inline checks directly:
     1. Confirm `spec.md` is an Approved, complete `Scenario format: v1` snapshot (valid positive integer `Revision:`, `## Requirements` with canonical `### R<n>.` and `#### Scenario: R<n>-S<m> <name>` matching owning `R<n>`, no `ADDED`/`MODIFIED`/`REMOVED` delta headings, valid `## Scenario history v1` with `### Highest issued` covering `1..max` and immutable `### Retired scenarios` with no active-retired reuse or dangling/cyclic successors, ignoring fenced blocks). Never execute against a Draft v1 spec.
     2. Confirm `plan.md` and `progress.md` are Approved (never Draft), `progress.md`'s `Spec:` sha256 matches `spec.md`, and phase identity matches across `plan.md` › `## Phases` table numbers (no duplicates), `phases/PHASE-NN-<slug>.md` file names, task `<phase>.<n>` prefixes, and `progress.md` `Phase` columns.
     3. Confirm all four anchored `v1` signals are present once outside fences, `## Scenario exclusions` holds `| ID | Date | Reason | Approval |` and separator, and every task in every present in-folder phase file listed in `plan.md` › `## Phases` has exactly one `- Scenarios: <active ID list>` (owning `R<n>` in `- Satisfies:`) or `- Scenarios: none (support)` metadata line.
     4. Reconcile `progress.md` rows and `## Log`: only a leading `dropped: <reason>` (task definition retained) or `removed: <reason>` (task definition deleted) Note marks a disposed task (non-leading notes such as `blocked: 1.2 dropped` are not dispositions), with State `Open` and matching `- <yyyy-mm-dd> <hh:mm> <task-id> dropped|removed. User decision: <reason>` log line (`reinstated. User decision: <reason>` applies to dropped tasks only, newest decision wins; removed task IDs are never reused). Never count disposed or dependency-blocked task assignments, never unblock dependents of disposed tasks, and fail on missing or malformed dependencies or on blocked work whose scenarios are neither covered elsewhere nor validly excluded. Each task depends on all tasks, including dropped and removed ones, in prerequisite phases named by either the phase table or the phase file. Combine both lists (comma-separated phase numbers or `none`) and follow dependencies transitively. An unknown or self-referencing prerequisite phase is an error. Recheck older scenario-aware plans on resume because previously counted scenarios can now be blocked or missing.
     5. Verify every row in `## Scenario exclusions` has an active scenario ID (not retired, unknown, duplicate, or assigned to a retained unblocked task), a valid canonical `YYYY-MM-DD` date, a non-empty reason, and a unique `P<n>` reference matching a unique entry outside fences in `plan.md` › `## Decisions` whose full text after `- P<n>. ` is exactly `User approved exclusion of <ID> on <YYYY-MM-DD>.` (never a substring, quote, or rejected proposal). Requirement-only `not planned` rows in `## Traceability` never waive active scenarios. Manually verify user approval before relying on any exclusion.
     6. Compute missing active scenario IDs from `spec.md` (active IDs neither assigned to an unblocked retained task nor validly excluded). If any ID is missing or any check fails, report the missing IDs and diagnostics and stop before any recovery or work.
   - **If all four signals are absent (unmarked legacy plan):** legacy execution stays available with Closed history, approvals, writers and costs preserved and no new costs authorized. Do not write `progress.md` or start recovery here; offer the one-time legacy upgrade in `## 2` below when `progress.md` › `## Log` does not already contain `Scenario upgrade declined.`.

**Profile resume guard.** Scan all of `progress.md` for `Profile execution` markers, including unknown versions, truncated prefixes and malformed entries. If any are present or the scan is uncertain, never offer Inline or use inline fallback. Resume through a compatible `mstack-build` only. If unavailable, stop before recovery or work. Preserve all approval and commit questions in section 2, offering Workflow only. This guard overrides the mode recommendation and fallback instructions in sections 2–4.

5. **Inspect recovery state (read-only; defer all recovery and work).** Note `progress.md`'s `Branch` line, check whether each `Closed` task's last logged commit is on that branch (`git merge-base --is-ancestor <commit> HEAD`), and inspect any `In progress` task's log lines and `git log`. Defer every `git cherry-pick`, `progress.md` status write, and interrupted-task recovery until after `## 2. Ask the user first`, mode selection, commit approval, and mode-specific scenario or upgrade checks have passed.

## 2. Ask the user first

Before any other work or recovery, ask the user these questions in one message, using the host's question tool (in Claude Code `AskUserQuestion`; in Codex a numbered list in chat, then wait; in Antigravity `ask_question`, then wait). Skip a question only when the user's opening message already answers it. In Antigravity this run sends no `Leader model` line and does not ask for it.

1. How should the plan be executed? When the profile resume guard applies, offer only option (b). Otherwise show these two options on every host:
   - (a) Inline. This session implements every task in order, red-green, then gets one review of the whole branch through `mstack-vendors` (or its fallback review when it offers none).
   - (b) `mstack-build`. Delivery workflow on Claude Code, Codex and Antigravity: asks who writes the code (this session in parallel lanes or one branch, or another vendor phase by phase) and reviews every unit before integration or commit.
   I recommend (<a | b>), because <the reason above>.
2. May this run commit each finished task to the branch in `progress.md`'s `Branch` line, or, when there is none, create the branch `plan/<slug>` from `<base>` and commit to it? Pushing and opening a pull request happen only when the user asks.
3. *(Unmarked legacy plans only, and only when `progress.md` › `## Log` does not already contain `Scenario upgrade declined.`)* Offer once to upgrade this legacy plan to `Scenario coverage: v1` (skipping repeat offers on resume; Closed history, approvals, writers and costs stay intact and no new costs are authorized). On yes, pause without running recovery, editing code, or authorizing new costs and refer the user to `mstack-plan` to create a new Draft `v1` plan requiring fresh approval. On decline, proceed with the chosen mode: Inline writes only `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` to `progress.md` › `## Log` at its first authorized progress write; Workflow passes the decline to `mstack-build` in `## 3` so `mstack-build` skips repeating the offer and logs that line once at its first authorized progress write.

## 3. Workflow execution

1. Load `mstack-build`. If it is not installed, print its install lines for this host (never run `agy plugin install`) and offer inline execution instead only if the profile resume guard permits it:
   - Claude Code: `claude plugin marketplace add mubeda/mstack`, then `claude plugin install mstack-build@mstack`, then start a new session.
   - Codex: `codex plugin marketplace add mubeda/mstack`, then `codex plugin add mstack-build@mstack`, then start a new session.
   - Antigravity: `agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-build`, then start a new session.
   - Any host, with the skills CLI: print `npx skills add mubeda/mstack --skill mstack-build -g -a <claude-code | codex | antigravity> -y` for the user to run (or hand the install to `mstack-find-skills` or `mstack-setup`; never run installs yourself).
   - Or run `mstack-setup`, which reports and installs missing skills and tools for this host.
2. For a scenario-aware (`v1`) plan, locate the installed `mstack-build` skill's local `scripts/scenario-coverage.mjs` reader and verify it exists and supports `v1` (`node <mstack-build-skill-dir>/scripts/scenario-coverage.mjs <plan-folder>` returning JSON with `"mode": "v1"` and exit 0) before launching `mstack-build`; refuse to launch an absent or old reader on a scenario-aware plan. Give `mstack-build` this plan folder as its work items, and tell it that this folder is an `mstack-plan` plan and every review is processed with `mstack-receive-review` without asking the user. When the user declined the legacy upgrade offer in `## 2`, explicitly pass that decline to `mstack-build` so it skips repeating the offer and logs `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` once at its first authorized progress write. It reads every task as a work item, uses `progress.md` as its status file, and carries each task's Skills, Read first and Done when into the lane or phase brief.
3. The answer to question 2 above answers `mstack-build`'s own commit question. `mstack-build` asks its remaining setup questions (who writes the code, execution mode or developer model and effort, and in Antigravity its leader-model setup question).
4. When `mstack-build` has delivered and reported, follow `## 5. After the run`.

## 4. Inline execution

Recheck the profile resume guard in section 1 before any inline action. Stop if a marker is present or uncertain.

### Rules for the whole run

1. Work on the branch from question 2. Never work directly on the default branch without the user's consent.
2. Set `Executor: inline` and `Branch: <branch>` in `progress.md`, remove any `Code writer:` line in the same write, and append an executor-switch log line (`Executor: inline.`); if the user declined the legacy upgrade offer in `## 2` and `progress.md` › `## Log` does not yet contain `Scenario upgrade declined.`, append only `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` in this first authorized progress write. Then complete any deferred recovery from `## 1` step 5: cherry-pick unintegrated `Closed` commits from their logged branch (when that branch is gone, set the task back to `In progress` and log why), and prepare to finish any interrupted `In progress` task from where its log and `git log` evidence stops. For a scenario-aware (`v1`) plan, re-run the scenario coverage check (`## 1` step 4) immediately after recovery before starting or resuming any task work, and stop if any active scenario ID is missing or invalid. On every task you close, record every vendor whose models changed that task's files in its Closed log line: write `Executed by: claude.` in Claude Code and `Executed by: codex.` in Codex when this session did the whole task; when closing a resumed In progress task that another vendor also edited, list all distinct writers (for example `Executed by: claude, codex.`), or write `Executed by: unknown.` when the interrupted work's writer is not recorded; in Antigravity omit `Executed by:` completely (a missing `Executed by:` means `unknown`; never guess a vendor).
3. Keep going without status check-ins. Stop and ask only for: an irreversible or destructive operation, a security-sensitive action, a side effect outside this repository (a push, a publish, a merge), a reviewer model that was rejected (the review step below), or a plan so broken that every way forward is a guess. When the context or the session is running out, stop at a safe point, make sure `progress.md` is current, write a handoff with `mstack-handoff` when it is installed, and give its path; the next session continues from `progress.md` and the handoff.
4. When the plan is wrong in a small way (a renamed function, a moved file), make the smallest change that still satisfies the spec, and log it in `progress.md` as `Ruling: <what>, because <why>. Cost if wrong: <impact>.`
5. Never claim a task is done without fresh evidence: run its Done when command in this session, read the whole output and the exit code, and copy the evidence into the log.
6. This session's model does every task, so a task's Tier line does not change it. The tier limits what you delegate: a read-only helper (a search, a log read) runs on the cheapest model this host offers, set explicitly, and no helper runs on a model above the task's tier. In Claude Code that is `Agent` with the model and effort of <cheap helper: claude> for a cheap helper and of <standard helper: claude> for a standard one. In Codex, pass them as `-m` and `model_reasoning_effort` on the helper run: <cheap helper: codex> for a cheap helper, <standard helper: codex> for a standard one. In Antigravity, start the helper with `invoke_subagent` on <cheap helper: antigravity> for a cheap helper and on <standard helper: antigravity> for a standard one; when that says `none (planned in <host>)`, start no helper, do the step yourself and say so. A helper started without them runs on this session's model.

### Per task

Pick the next task by dependencies. A task is ready when every task in its Depends on line is Closed and every phase its phase depends on is Closed. Among ready tasks, take the lowest phase, then the lowest ID. Skip Closed tasks and tasks marked removed or dropped. A task that depends on a removed or dropped task stays Open, and the final report lists it as blocked.

1. Set the task to In progress in `progress.md` and add a log line.
2. Load every skill the phase and the task list (in Claude Code with the Skill tool; in Codex by reading the skill's SKILL.md; in Antigravity by reading it with `read_file`). The plan names skills without a plugin prefix, so use whichever form this host lists, `<plugin>:<name>` or `<name>`. For a skill this host does not have, follow the task's steps without it and note that in the log.
3. Read every file and source in the phase's and the task's Read first.
4. Follow the steps in order. After each command, compare the output with its `Expected:` line.
   - Red-green tasks: see the test fail for the expected reason before writing the code, then see it pass. Do the "prove the test can fail" step, and always restore the code afterwards.
   - The output does not match because the code is wrong: debug it before changing anything (load `mstack-diagnose` when it is installed). Never patch the symptom.
   - The output does not match because the plan is wrong: apply rule 4.
5. Run the task's Done when command and the phase's lint and format commands.
6. Commit the task's files together with `progress.md`, where the task is now Closed and the log line carries `Executed by: <writers>.` (for example `claude`, `codex`, `claude, codex` on a resumed task, or `unknown` when prior writers are not recorded) before `Evidence:` in Claude Code and Codex (and no `Executed by:` in Antigravity), then `Evidence:` with the command, the result and the commit range.

After a phase's last task, run its Checkpoint and log the result. A failing checkpoint reopens the task that owns the failure. For a scenario-aware (`v1`) plan, re-run the scenario coverage check (step 4 of `## 1. Check the plan`) immediately after any task drop, removal, reinstatement, remap or plan edit, and stop if any active scenario ID is missing or invalid.

### After the last task

1. For a scenario-aware (`v1`) plan, re-run the scenario coverage check (step 4 of `## 1. Check the plan`) before final review and block if any active scenario ID is missing or invalid. Run every check in `plan.md` › End-to-end verification and log each result.
2. Get one read-only review of the whole branch through `mstack-vendors`. Never invent or write a reviewer command, flag or model of your own: copy the command from the `mstack-vendors` result block and follow its `Steps`.
   - **Collect `Writers:`** from the `Executed by:` field of every Closed task log line in `progress.md` (plus this session's own vendor if this session edited code: `claude` in Claude Code, `codex` in Codex, `unknown` in Antigravity). Use only task executors, never `Written by:` from the plan header. List every distinct known vendor (`claude`, `codex`, `antigravity`, `other`) separated by commas (for example `codex`, or `claude, codex`). If any Closed task has no `Executed by:` or holds `unknown`, or if this session edited code in Antigravity, include `unknown` alongside any known vendors (for example `claude, unknown`, so known writers stay excluded while the review records `writer unknown`), and send bare `Writers: unknown` only when no vendor is known.
   - **Look up reviewer models** once with `mstack-best-model-for` in called mode for `Task: code review` (`Vendor: all`). Build the `Models:` line for `claude`, `codex` and `antigravity` without this host's own vendor (`codex` and `antigravity` in Claude Code, `claude` and `antigravity` in Codex, `claude` and `codex` in Antigravity), always converting any Claude model to its full headless id from `Claude headless id` / `How to set`, never an alias.
   - **Call `mstack-vendors`** with this exact literal message (never a summary). `mstack-plan` wrote this start file, so this inline run calls on `mstack-plan`'s behalf (`Called by: mstack-plan`). In Antigravity this run sends no `Leader model` line and does not ask for it:

     ```text
     Called by: mstack-plan
     Host: <claude-code | codex | antigravity>
     Workspace: <repository root>

     Job: code review
     Writers: <vendors from Executed by | unknown>
     Workflow: review
     Models: <vendor>=<model id> <effort>[; <vendor>=<model id> <effort>]
     ```

     Resolve the full `mstack-vendors` result block internally before running any command, without printing the raw block into chat (emit only required notices, warnings and questions).
   - **Offer or fall back:**
     - When `Recommend:` names a reviewer: ask the user once with your question tool which offered reviewers should review and on which model: recommend the single vendor on `Recommend:`, offer every other `available` reviewer row as an extra, and show each model, effort and Record value. If any chosen default model is flagged as expensive in `mstack-best-model-for`, ask a question of its own naming the next non-flagged model down (a model the user explicitly typed draws no question; a session that cannot ask runs the recommendation on non-flagged models). Whenever the user's chosen reviewer subset differs from the discovery block's full set of `available` reviewer rows (including accepting `Recommend:` alone with a plain "yes" when another reviewer row is also `available`, picking the extra reviewer alone, or changing any model or effort), send one more literal message to `mstack-vendors` with `Models:` holding only the chosen reviewer(s) and their final model and effort (full headless id for Claude), and run every `available` reviewer row of that execution block.
     - When `Recommend:` says `a fallback review`: ask no pick question and no model question, warn the user that no other vendor is reviewing and this is a fallback review, and follow the block's `Steps` for the fallback review.
   - **Run the final block:** First check that the branch diff exists and is non-empty (`git -C <repository root> diff <base>...HEAD > <scratch>/branch.diff && test -s <scratch>/branch.diff`, where `<scratch>` is a folder outside the repository). If `git diff` exits non-zero (for example a base branch that does not exist) or `<scratch>/branch.diff` is empty, launch no reviewer: fix the base branch and rerun, or report an empty diff as nothing to review, never as a clean review. When the diff is non-empty, write the review prompt below to `<prompt file>` in `<scratch>` using your file tool (never `echo` or a heredoc), together with that branch diff (or its path when the block's `Steps` ask for one):

     ```text
     Read-only code review. Do not edit or run anything that changes files. Review branch <branch> against <base> (git diff <base>...HEAD). The plan is in <plan-folder> and the spec it implements is <plan-folder>/spec.md. Check that every requirement in the spec is met, and check correctness, regressions, missing tests and scope. Number the findings. For each one give where it is (file and line), what fails, and how to see it fail. End with one verdict line that says whether the branch can be merged as it is. No findings is a valid result.
     ```

     Execute the Command cell of every `available` reviewer row and all `Steps` of the final block in full: fill only the run-time placeholders the block names (`<prompt file>` and `<scratch file>`); with two chosen reviewers, run them one after the other in Antigravity (each with its own approval outside the sandbox, keeping each exit code and output apart) and sequentially or in parallel in Claude Code and Codex; wait for every command to complete and read its output before going on; handle failures and any rejected model exactly as the `Steps` say.
3. Process each reviewer's output unchanged and unmerged with `mstack-receive-review`, once per review, sending the three caller lines (`Review:`, `Writers:`, `Reviewer vendor:`) that the block's `Steps` specify, without asking the user anything. Verify every finding against the code and reproduce it before accepting it. Fix each real finding with a test you saw fail and then pass. Send an unclear finding back to the reviewer once. Reject a finding that is wrong, cannot be verified, or contradicts a decision the user already made, with the reason. Log every review (its vendor or fallback, model when set, and exact Record value from `mstack-receive-review`, never upgrading it to `cross-vendor`) and every finding with its outcome in `progress.md`.
4. Report to the user: the goal and the outcome in the first line, then the final `progress.md` table, the end-to-end results, every Ruling, every review with its Record value and every review finding with what happened to it (fixed, rejected and why, deferred), and what was not run and why. Offer to open a pull request. Do not push without the user's request. End the report as `## 5. After the run` says.

## 5. After the run

When the run has ended, in either mode, look for `mstack-verify` in this session's skill list (as `mstack-verify` or `<plugin>:mstack-verify`).

- When it is in the list, end the report with this one line, as the last line and as plain text:

  To check the whole plan against the final state, run mstack-verify on <path of the plan folder, relative to the repository root>.

  Never load `mstack-verify` yourself: the user decides whether to run it.
- When it is not in the list, write no such line and print no command to get it. The report then does not name `mstack-verify` anywhere, not even to say that it is absent.
````
