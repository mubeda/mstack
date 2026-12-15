# When this session writes: setup, intake, partitioning and lane briefs

Read this at sections 0 (`Remaining setup`), 1, 2, 3, 4 and 5 of `SKILL.md`.

## Section 0: Mode and reviewer setup

For framework correction work on an existing skill regression proposal (including a plan or resume omitting the 7B label), stop and follow `references/correction-review.md` › `Pre-development gate` before any writing, lane, dispatch, work approval, or other side effect; ordinary work stays unchanged.

For pure framework instruction simplification proposals on an existing skill (by substance, including a plan or resume omitting labels), stop and follow `references/correction-review.md` › `Pre-development gate` before any writing, lane, dispatch, work approval, or other side effect; ordinary work stays unchanged.

Reuse step 2's models and step 3's leader model from `SKILL.md` › §0 (never ask the leader model again). Never print raw called-skill blocks; emit required sandbox notices and warnings. Offer whichever eligible external reviewers `mstack-vendors` returns (`antigravity` included on Claude Code and Codex, never on host Antigravity).

1. **Goal, mode and lane availability.** Restate the goal and smallest change (`references/working-style.md`), include the upfront approval disclosure from this host's file › `When this session writes` › `Approvals`, and ask once with your question tool (skip if already answered) for **Workflow mode** (parallel lanes in worktrees; recommended for 2+ disjoint items) or **Single mode** (sequential on one branch), and wait. In Antigravity, check whether `review-lane` is listed (`host-antigravity.md` › `When this session writes` › `Lanes`).
2. **Cheap-lane review models.** Group 1 uses step 2's `code review` answers from `mstack-best-model-for`. For group 2 (cheap-tier lanes), call `mstack-best-model-for` once for `Task: code review` with `Limits: max effort: <one listed level below group 1's effort>` (`low < medium < high < xhigh < max`), repeating group 1 when already at the lowest listed level or capped.
3. **Reviewer calls to `mstack-vendors` (always whole literal messages with `Called by: mstack-build`):**
   - **(a) Leader call (Antigravity only).** Send once to get `Leader:` (never classify the model id yourself):

     ```text
     Called by: mstack-build
     Host: antigravity
     Workspace: <main checkout path>
     Leader model: <exact listed id; omit line if none>

     Job: code review
     Writers: unknown
     Workflow: review
     Models: claude=<full headless id> <effort>; codex=<model> <effort>
     ```

   - **(b) Selection (start call, every host).** `Writers:` = leader's vendor (host's in Claude Code/Codex; `(a)`'s `Leader:` in Antigravity) plus lanes' vendor when lanes run (Antigravity lanes = `antigravity`). With `unknown` leader and no lanes: bare `Writers: unknown`; with `unknown` leader plus Antigravity lanes: `Writers: antigravity, unknown`. Group 1 holds each eligible reviewer vendor's `code review` model and effort from `Vendor: all` (full Claude headless id; omit this host's own vendor, so Claude Code sends `codex` and `antigravity`, Codex sends `claude` and `antigravity`, Antigravity sends `claude` and `codex`); group 2 holds the cheap-tier models:

     ```text
     Called by: mstack-build
     Host: <host table Host:>
     Workspace: <main checkout path>
     Leader model: <exact listed id; Antigravity only, omit if none>

     Job: code review
     Writers: <writers>
     Workflow: review
     Models: <group 1 models>

     Job: code review
     Writers: <writers>
     Workflow: review
     Models: <group 2 models for cheap-tier lanes>
     ```

     Resolve the block internally before any question or command.
     - On `Recommend:` naming a reviewer: unless the user already answered which reviewers and models to use, ask once with your question tool which offered reviewers should review and whether to keep their models (`Recommend:` is the one recommended default; offer every other `available` reviewer row as an extra the user can add or take instead), and end your turn to wait.
     - **Expensive reviewer model (separate turn):** Only AFTER the reviewer-choice question is answered (never in the same turn), once per chosen reviewer whose model is flagged (`Expensive: yes`) and was NOT explicitly named by the user for that reviewer in this run, ask one separate question naming that flagged model and the next non-flagged model down and wait. A general instruction like "use the recommended reviewers and models" or "default models" never counts as naming a flagged model and never skips this question; a task's `- Approved models:` line never covers a reviewer role. On no, switch to the next non-flagged model down and send `(c)`.
     - On `Recommend: a fallback review`: ask no pick question, warn the user, and follow fallback `Steps`.
   - **(c) Refresh.** Whenever the chosen reviewer subset differs from `(b)`'s full set of `available` reviewer rows (including accepting `Recommend:` alone when another reviewer row is also `available`, picking an extra reviewer alone, or choosing a subset) OR any chosen model/effort differs from `(b)`'s `Models:`, send one literal message with `Models:` holding ONLY the chosen vendor(s) and final models/efforts (groups 1 and 2) before any review runs. Run ONLY that final block's `available` reviewer rows. Only when specialization is selected or independently required and separately authorized under an active execution profile (including even when ordinary `(c)` refresh did not run because all `(b)` reviewers and models were accepted unchanged), follow `references/profile-execution.md` › `Specialized independent review` for the additional per-active-tier singleton refresh; when `specialization` is `off`, skip singleton refresh and run ordinary general review.
   - **(d) Unknown lane writer (Antigravity).** When any round on a lane branch has an unreadable or non-Gemini transcript (`host-antigravity.md`), send one literal call with `Writers:` keeping every known writer across all rounds beside `unknown` (bare `unknown` only if none is known) and `Models:` holding only chosen reviewer(s). Only when specialization is selected or independently required and separately authorized, follow `references/profile-execution.md` › `Specialized independent review` for the updated per-active-tier singleton refresh.
   - **(e) Integration (§7).** Send one literal call with `Writers:` = union of verified writers across accepted work (including co-writers noted after `Evidence:` on resume) and the leader's writer, and `Models:` holding only chosen reviewer(s), whenever it differs from `(b)`/`(c)`. Only when specialization is selected or independently required and separately authorized, follow `references/profile-execution.md` › `Specialized independent review` for the updated per-active-tier singleton refresh.

## Work items

A work item is one unit of work with its own acceptance criteria and its own entry in the status table.

| Source | Examples | How you read it at intake | Item IDs |
|---|---|---|---|
| Tracker issues | GitHub issue numbers or links, an issue table or screenshot, issues in another tracker | On GitLab read `gitlab issue <n>` including notes per `references/forge.md`. On GitHub, `gh issue view <n> --json number,title,body,labels,comments,state`. For another tracker, use its CLI or connected tool if the session has one, otherwise ask the user to paste each issue. A table or screenshot is only a pointer list. A triage table from `mstack-backlog-triage` is one too: its now rows are the items, its Type column gives each item's type, and its acceptance hint seeds the criteria, marked inferred. The issue body and comments are the requirements | The tracker's IDs (issue number or key) |
| A plan | An execution plan, a tasks file, phase files, a plan folder | Read the whole plan and every file it points to. Each task or phase becomes an item, with the plan's own acceptance criteria, file lists, order and validation commands as the requirements | The plan's own task or phase IDs |
| One task | A feature, a refactor or a bug described in the request | Split it into the smallest items that each give an independently verifiable result, and confirm the list with the user in the grilling round | `T1`, `T2`, and so on |

When the plan tracks status itself (checkboxes, a status column, a tasks file), you own that file. Update it as items change state and commit it at integration. Lanes never edit it.

For an `mstack-plan` folder (holding `plan.md`, `progress.md` and `execute-plan.md`), read `references/plan-format.md` at intake and run its resume and staleness checks first. Each task is a work item with its task ID as the item ID. Its Satisfies line and matching spec requirements are the acceptance criteria, its Files are the predicted files, its Depends on lines and phase rounds are the dependencies, its Tier picks the row of section 3's table, and its Done when is the evidence. If `scripts/scenario-coverage.mjs` reported `legacy` and `progress.md` › `## Log` does not already contain `Scenario upgrade declined.`, handle the one-time voluntary upgrade offer after existing intake, approval, hash, writer and setup gates pass (and before starting work or authorizing new costs): if the start file (`execute-plan.md`) or caller already passed a legacy upgrade decline for this run, skip repeating the offer and record ONLY `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` in `progress.md` › `## Log` at the first authorized progress write (after clean-start, branch setup and commit approval); otherwise offer once to upgrade this legacy plan to `Scenario coverage: v1`. On yes, pause without editing code or redoing Closed tasks and refer the user to `mstack-plan`; on decline, keep all Closed history, approvals, writers and costs intact, skip repeat offers on resume, and record ONLY `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` in `progress.md` › `## Log` at that first authorized progress write. Set `progress.md`'s `Executor` line to `mstack-build` (as the host file of this host — `host-claude-code.md`, `host-codex.md` or `host-antigravity.md` — specifies), `Code writer` to this host's writer label, and `Branch` to the integration branch. Skip Closed tasks after checking their commits are on the integration branch (bring in any that a stopped run closed but never integrated), resume In progress tasks from their log lines, and update the task's row and append a log line whenever an item changes state, in the same message as the status table: `In progress` lines carry `Owner: <lane or inline>`, and `Closed` lines carry `Executed by: <writers>.` (the lane's verified vendor, the leader's vendor in Single mode, both when the leader also edited the lane's files, or bare `unknown` whenever any writer is unknown, recording any known co-writers after `Evidence:` per `plan-format.md`), `Evidence:`, the lane branch and its accepted commits, because the task closes before integration.

## Section 1: Intake checklist

1. Read every applicable AGENTS.md, CLAUDE.md and CONTRIBUTING file, run `git status --short`, and follow repository pre-work (code index sync, docs index, setup steps). Follow `references/codegraph.md` once in your checkout before reading code. Lanes never run pre-work or build an index. Lanes need git worktrees, so if the target is not a Git repository, stop and ask the user (never run `git init` yourself). If repository rules restrict commits, branches or pushes, ask once here to approve lane commits, the integration branch and the PR, and follow the answer.
2. Read every work item in full per the Work items table above. For an untriaged backlog with no triage table, recommend `mstack-backlog-triage` when installed and ask once whether to triage or proceed. After confirming scope, follow `references/optional-lessons.md` › `Intake retrieval` if an explicit trusted locator is supplied.
3. Record per item: acceptance criteria (mark inferred criteria as inferred and confirm while grilling), type (bug, feature, docs, test, CI, measurement), owning package, dependencies (a plan's order counts), and predicted files (`rg` or code index).
4. Where requirements or decisions are ambiguous, grill the user (`references/grilling.md`) before lanes start. Settle facts yourself; ask only for decisions.
5. Prefer agent-runnable verification (scripts, end-to-end drivers, local Docker labs). If an item requires a person at a GUI or device in an agent-managed repository, propose dropping it instead of handing manual steps.
6. Flag items that cannot complete on this machine (another OS, hardware, human measurement, secret). Plan what can be done and state up front what remains.
7. Check disk space (`df -h`) before waves that build heavy targets (Rust, C++, Xcode, Android) and cap concurrent heavy builders.
8. Record `<base>` (branch named by the user, `plan.md` › Base for an `mstack-plan`, otherwise the current branch) and set up the scratch folder per the host table. When resuming an `mstack-plan` that already has a recorded `Branch:` and Closed tasks, resume that integration branch and reconcile any unintegrated closed commits (`git cherry-pick` per `references/plan-format.md`) before spawning lanes, using its reconciled HEAD as `<lane base>` for new lanes while keeping `<base>` for Section 7's final diff.
9. For an `mstack-plan` folder, run `node <skill-dir>/scripts/scenario-coverage.mjs <plan-folder>` before dispatching any lane or starting Single-mode work (blocking if the reader is missing or unsupported for a scenario-aware plan, or if `mode` is `v1` with any missing scenario ID or error). Before dispatch, check `references/acceptance-design.md` › `Progress log and resume` and `references/acceptance-evaluation.md` › `Invalidation` on resume, and if the user's prompt explicitly opted into independent acceptance design for this run, follow `references/acceptance-design.md` › `Coordinator intake and manual handoff` (and when acceptance evaluation is also explicitly enabled, fix the output rendering procedure per `references/acceptance-evaluation.md` › `First submission` and record `pending` per `references/acceptance-evaluation.md` › `Invalidation`; when not requested and no progress marker exists, ask nothing and keep disabled paths unchanged). When a delivery profile (`Express`, `Standard`, `Rigorous`, or `Critical`) is explicitly requested for named tasks or via an explicit default, explicit resource limits are set, or a `Profile execution` marker exists in `progress.md` or handoff, run the intake, resume verification (`scripts/budget.mjs resume-v3` whenever resource limits are set or any `Profile execution v3` marker may exist, including handoffs, and `resume-v2` for unbudgeted known v1-only, v2-only, or mixed v1/v2 history, including handoffs), per-task selection (`scripts/budget.mjs select`), reassessment, and budget gates in `references/profile-execution.md` › `Delivery gates` and `Resume and progress log` (plus `references/strict-profiles.md` › `Intake, reassessment, and dependency propagation` and `Resume and progress log v2`, and `references/budgets.md` › `Task profile selection` when mixing tasks or setting limits) before dispatching any lane or starting Single-mode edits, skipping `select`, risk rating, `evaluateV2`, and profile prompts on ordinary budget-only runs while preserving prior logged obligations, and keeping unmatched ordinary tasks ordinary unless touched by a shared dependency that requires floor propagation and explicit authority expansion. Print the status table with every item Open (preserving existing states on resume).

## Section 2: Partition rules

- Two items whose predicted files overlap, where one changes code the other relies on (store, API, shared type), or that a plan orders go in one lane in sequence, or the later lane starts from the earlier lane's accepted branch.
- Reserve shared hot files (lockfiles, changelogs, generated schemas, shared docs indexes, CI workflows, a plan's status file) for one lane or for you at integration.
- Lanes report changelog and release-note lines; you write them at integration.
- Open the lane table with the throughput checkpoint (`references/working-style.md`), then list lane, items, owned files, forbidden files, plan tier, tier, model, effort, reason, reference files and validation commands before spawning.
- Prefer smaller independent lanes over a few large ones, and never split one item across two writers.

## Section 3: Lane models, effort and expensive-model gate

Call `mstack-best-model-for` in called mode once using Host table `Lane model call (session writes)` (`Tiers: cheap, standard, most capable`). Its answers fill Model and Effort and override any other default.

| Tier | Task shape | Model | Effort |
|---|---|---|---|
| cheap | Docs, copy, mechanical edits, log reading, focused re-checks | `cheap` answer (or `standard` when judgment is needed) | `cheap` answer (`-` for subagent tier) |
| standard | Contained UI or test work with clear criteria | `standard` answer | `standard` answer (`-` for subagent tier) |
| most capable | Root-cause bugs, concurrency, persistence, cross-package design | `most capable` answer | `most capable` answer (`-` for subagent tier) |

Set model and effort (or subagent tier) explicitly on every lane and helper. Never exceed `medium` effort except rule 4. State why any lane needs `most capable`.

1. **Plan tier picks the row:** highest `Tier` among an `mstack-plan` lane's tasks (keep the plan's tier unless a concrete contradiction forces an override — never silently downgrade a `most capable` plan task to bypass the expensive-model question; justify any override in Reason).
2. **Helpers are cheap:** read-only helpers run on the `cheap` row explicitly. When resource limits are active (`references/budgets.md` › `Metering, reservations, and dispatch gates`), run `scripts/budget.mjs dispatch` before launching any helper and require bounded child concurrency or pause before delegation.
3. **Move up, never repeat:** on capability failure (distinct from context/connection/tool errors in `working-style.md`), move up per Host table `Move up a tier` and record it. A `most capable` lane has no higher tier: after two failed rounds, §6 step 5 replans it.
4. **Escalation exception:** a replanned `most capable` lane after two failed rounds may run at `high` where effort levels apply; write `"escalated"` and the reason in the lane table and §9.

If the user explicitly requests empirical model selection on an otherwise flexible lane assignment (explicit opt-in only), pause here before item 5 and before writing the lane table to follow `references/budgets.md` › `Empirical model choices` for the manual chat handoff (no cross-skill reads or observation storage access). Session lanes remain host-vendor only, exact tier and table defaults bind, the `medium` effort cap applies except rule 4 escalation, `check-lanes.mjs` Reason requirements and rule 5's separate expensive-model question remain mandatory, never override lane gates with empirical output, and fresh 5D checks (or revalidated confirmed `off` when no resource limits are active, never a fake `FIT`) must pass before dispatch and on resume.

5. **Expensive lane models (separate turn, before `check-lanes.mjs`):** per lane whose assigned model `mstack-best-model-for` flags (`Expensive: yes`), ask one question of its own naming that flagged model and the next non-flagged model down, and end your turn to wait before writing `lane-table.md`, running `check-lanes.mjs` or spawning. Skip ONLY when (a) every task in the lane carries `- Approved models:` naming that exact flagged model, OR (b) the user explicitly named that exact flagged model for that exact lane in this run. Never skip because of a general instruction ("recommended reviewers and models", "default models"), because of an approval or mention for a different model or a different lane, or because only some tasks in the lane carry approval. On no, put the next non-flagged model down in the lane table (adding it to `--allow 'most capable=...'` for `check-lanes.mjs`) and record every answer for §9. Apply the same check before resuming a lane whose rejected model switches to a flagged tier.
6. **Check before spawning:** write `<scratch>/lane-table.md` (`Lane`, `Items`, `Plan tier`, `Tier`, `Model`, `Effort`, `Reason`) and run `node <skill-dir>/scripts/check-lanes.mjs` with the Host table flags. Spawn only on pass, and rerun on tier changes (without `node`, check the script's top rules by hand and say so).

## Section 4: Reference files and skills table

Every brief names the files the lane must read in full before any work, by absolute path:

| Condition | Files |
|---|---|
| Every lane | `references/working-style.md`, `references/writing.md`, and the `mstack-receive-review` skill |
| An `mstack-plan` task | The Read first entries and Skills lines of the task and its phase (named as this host lists them; skip missing skills and report them) |
| Bug, regression, flaky test, crash, hang, leak, performance or incident | The `mstack-diagnose` skill and the reference file its branch table names (a lane cannot ask the user: finish independent work and end with the question) |
| Design-heavy work with open choices | `references/grilling.md` (the lane fact-finding half) |
| Depends on facts outside the repository | `references/external-facts.md` |
| Any web or frontend UI change | `references/web-ui.md`, plus `ui-ux-pro-max` where installed |

Every writing lane uses `ponytail` for code and keeps its skipped/risk line in the lane report. For work items with no plan `Skills` line, call `mstack-find-skills` once in called mode before writing briefs, include each item's returned skills in its brief, and list gap candidates in section 9 (never install during the run). Include section 3's tier answers in every brief so lanes never call `mstack-best-model-for` or re-run `mstack-diagnose`'s required-skills step. Repository or plan rules win over reference files when they collide (note this in the report).

## Section 5: Lane brief template

Every brief is self-contained, follows `references/writing.md` › Prose rules, and includes parts 1 to 10 in order. When resource limits are active (`references/budgets.md` › `Metering, reservations, and dispatch gates`), check `scripts/budget.mjs dispatch` and persist reservations and counters before launching each `FIT` batch, holding remaining ready lanes in FIFO order on `WAIT` and pausing on `PAUSE`. When a lane starts, move its items to `In progress`.

1. User's goal in one sentence, item IDs and titles, and pasted acceptance criteria (for an `mstack-plan` task: whole task block, phase Goal/Owns/Must not touch/Checkpoint, and `plan.md` › Global constraints, with Done when as part 4's evidence). When opt-in acceptance design is active for this run, follow `references/acceptance-design.md` › `Developer withholding and scratch rules` (give lanes full approved requirements and no acceptance cases or specific case inputs until first submission when feasible; never put raw cases in briefs, Git, or logs, with the sole exception of an authorized private ephemeral lane fix message for a valid failing case revealed after evaluation under `references/acceptance-evaluation.md` › `Disputes`). For authorized framework correction work, follow `references/correction-review.md` › `Held-out concealment` (never pass held-out cases, answers, expected outcomes, graders, or grade details to any lane brief). For authorized framework instruction simplification work, apply the same `references/correction-review.md` › `Held-out concealment` rules so all ten unseen required-check cases, graders, and grades remain concealed from every writer.
2. Absolute paths of files to read in full (section 4), repository rules and skills to load.
3. Base branch (`<lane base>` = `<base>`, the reconciled integration branch HEAD on a resumed plan, or an earlier accepted lane branch), owned files, forbidden files, and "if you need a forbidden file, stop and report instead of editing it" (plus any host-specific base merge rule from the host file of this host — `host-claude-code.md`, `host-codex.md` or `host-antigravity.md` — › When this session writes › Lanes).
4. Proof of done: exact command and expected output. If you cannot name it, the lane is not scoped yet.
5. Build hygiene: isolated target/build directory, capped build jobs, pinned toolchain version check.
6. Validation commands to run and report verbatim (focused tests, typecheck, lint/format, repo/plan checklist).
7. Commit and git rules from the host file of this host › When this session writes › Lanes (never push, never open a PR, never trigger CI).
8. Advisor / question rules from the host file of this host › When this session writes › Lanes (a lane cannot ask the user directly).
9. "Process every review you receive with `mstack-receive-review`, and report per finding what you did."
10. Report format per `references/writing.md` › Lane reports and the host file of this host › When this session writes › Lanes (outcome, branch/commits or commits to make, files changed, each criterion with evidence, commands run, external-facts list, skipped/blocked items, open questions, proposed changelog line).
