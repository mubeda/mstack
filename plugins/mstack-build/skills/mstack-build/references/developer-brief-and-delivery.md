# When another vendor writes: setup, work items, briefs, root-cause rubric and delivery

This reference holds the vendor-writes rules for section 0 (`Remaining setup`), work items, intake, the order of phases (section 2), section 3 effort rules, briefs, bug-phase root-cause acceptance, and sections 7 to 9. Read the parts that apply to the current phase.

## Section 0: Developer model, effort and reviewer setup

Reuse step 2's models and step 3's leader model from `SKILL.md` › §0 (never ask the leader model again). Never print raw called-skill blocks; emit required sandbox notices and warnings. Offer whichever eligible external reviewers `mstack-vendors` returns (`antigravity` included on Claude Code and Codex, never on host Antigravity or when `antigravity` is the writer).

1. **Developer model and effort (one question).** Restate the goal and smallest change (`references/working-style.md`), include the upfront approval disclosure from this host's file › `When another vendor writes` › `Approvals`, and ask once with your question tool (skip parts already answered; wait): developer model (options from `mstack-best-model-for` or a typed model name) and starting effort (listed levels only). A typed Claude alias (`haiku`, `sonnet`, `opus`) stays user-typed and resolves to its `Claude headless id` in `Models:`.
2. **Expensive developer model (separate turn).** Only AFTER step 1 is answered (never in the same turn), if the chosen developer model is flagged (`Expensive: yes`) and was NOT explicitly typed by the user for the developer role (picking a numbered option or saying "recommended models" / "default models" does NOT skip; a task's `- Approved models:` line never covers a role), ask one separate question naming that flagged model and the next non-flagged model down and wait; on no, switch down.
3. **Selection call to `mstack-vendors`.** Send one whole literal message with `Job: developer` repeated for every `(model, effort)` pair section 3 can reach (`Models: <writer>=<final full id> <effort>` — for `antigravity`, where effort is encoded in the model id suffix such as `-low`, `-medium`, `-high`, `-xhigh`, use each effort level's matching effort-suffixed Gemini model id from `mstack-best-model-for` so the `--model` flag carries the actual effort), plus `Job: code review` (`Workflow: dev`, `Writers: <writer>`, `Models:` with the eligible third-vendor code-review default, or omit `Models:` if none is eligible or a second reviewer was already declined):

   ```text
   Called by: mstack-build
   Host: <host table Host:>
   Workspace: <main checkout path>
   Leader model: <exact listed id; Antigravity only, omit if none>

   Job: developer
   Models: <writer>=<final full id> <effort-1>

   Job: developer
   Models: <writer>=<final full id> <effort-2>

   Job: code review
   Writers: <writer>
   Workflow: dev
   Models: <third-vendor code-review model and effort; omit line if none or declined>
   ```

4. **Second reviewer pick and expensive-model question.** Resolve the block internally. On `Recommend: the leader's review`, ask nothing. On `Recommend: the leader's review + <vendor>`, unless already answered, ask once whether `<vendor>` (plus any additional available reviewer row as an extra) reviews every phase too and on which model (never `<writer>`) and wait. Only AFTER that answer (never in the same turn), if chosen on a flagged model (`Expensive: yes`) not explicitly typed by the user for that reviewer (general "recommended models" never skips; `- Approved models:` never covers a role), ask one separate question naming that model and the next non-flagged model down and wait.
5. **Refresh.** Whenever the user declines an offered second reviewer OR the final developer or reviewer model/effort differs from step 3, send one literal refresh message before anything runs (omitting `Models:` on `Workflow: dev` `code review` when declined). Run **only** the final block's commands.

## Work items

A work item is one unit of work with its own acceptance criteria and its own row in the status table.

| Source | How you read it at intake | Item IDs |
|---|---|---|
| Tracker issues | On GitHub, `gh issue view <n> --json number,title,body,labels,comments,state`; another tracker through its CLI or connected tool, or the user pastes each issue. A table, screenshot or `mstack-backlog-triage` table is a pointer list; its acceptance hints are marked inferred | The tracker's IDs |
| A plan | The whole plan and every file it points to; each task is an item | The plan's task IDs |
| One task | Split into the smallest independently verifiable items, confirmed in the grilling round | `T1`, `T2`, and so on |

A **phase** is what one developer run receives: one phase of a plan, with its tasks in the plan's order, or one work item when there is no plan. Its **phase ID** is the plan's phase number, or the work item's ID without a plan (`T1`, `#41`), and it is the `Phase <phase-id>` line of the brief and the report. In a shell command, always put the phase ID in single quotes (`--phase '#41'`), because a shell reads an unquoted `#` as the start of a comment. In a file name, replace every character outside letters, digits, `.`, `_` and `-` with `-` (`phase-41-round-1.md`). The status table keeps one row per item, so a two-phase plan of four tasks has two developer runs and four rows.

An `mstack-plan` folder (holding `plan.md`, `progress.md` and `execute-plan.md`) follows `references/plan-format.md`: read it at intake and run its resume and staleness checks first. Each task's `Satisfies` line and the spec's requirements are its criteria, its `Files` the predicted files, its `Tier` feeds section 3, and its `Done when` is the evidence. If `scripts/scenario-coverage.mjs` reported `legacy` and `progress.md` › `## Log` does not already contain `Scenario upgrade declined.`, handle the one-time voluntary upgrade offer after existing intake, approval, hash, writer and setup gates pass (and before starting work or authorizing new costs): if the start file (`execute-plan.md`) or caller already passed a legacy upgrade decline for this run, skip repeating the offer and record ONLY `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` in `progress.md` › `## Log` at the first authorized progress write (after clean-start, branch setup and commit approval); otherwise offer once to upgrade this legacy plan to `Scenario coverage: v1`. On yes, pause without editing code or redoing Closed tasks and refer the user to `mstack-plan`; on decline, preserve all Closed history, approvals, writers and costs, skip repeat offers on resume, and record ONLY `- <yyyy-mm-dd> <hh:mm> Scenario upgrade declined.` in `progress.md` › `## Log` at that first authorized progress write. Set `Executor:` in `progress.md` to `mstack-build` (as the host file of this host — `host-claude-code.md`, `host-codex.md` or `host-antigravity.md` — specifies), `Code writer:` to the chosen developer vendor, and `Branch:` to the integration branch. Start no developer run for a phase whose tasks are all Closed with their commits on that branch. Record `Executed by: <developer>.` on every Closed log line together with the phase commit ID.

## Intake and skills assignment (sections 1 to 4)

### Section 1: Intake checklist

1. Read applicable `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING` files. If the target is not a Git repository, stop and ask the user; never run `git init`.
2. **Clean start and tracked plan folder.** Run `git status --porcelain` before writing anything. If uncommitted tracked changes exist for which this session has no phase record, list those paths, stop, and ask the user whether to keep them for a first review or discard them; never stash, discard or commit them yourself, and never tell the user to commit them. Record pre-existing untracked paths (`git ls-files --others --exclude-standard`) as `<initial-untracked>` so copy phases never sweep them into the snapshot or phase commit. For any tracked plan folder (both `claude` and `codex` developers), commit pending plan-start bookkeeping (`Executor:`, `Branch:`, `In progress`) on its own before starting the developer's clean-start check or `dev-copy.mjs make` (or keep start metadata in `<scratchpad>` / stop and ask when commits are not allowed). Write `Executor: mstack-build`, `Code writer: <writer>`, `Branch:` and the log line to `progress.md` only after this clean-start check, the branch setup and the commit approval. When one of them stops the run or commits are not allowed, leave `progress.md` untouched.
3. Follow repo pre-work and `references/codegraph.md` once before reading code. If pre-work creates an untracked folder (such as `.codegraph/`), add `*` to `.gitignore` inside that folder so `git status --porcelain` stays empty again.
4. **Commits.** Where repo rules restrict commits, branches or pushes, ask once here to approve phase commits, the integration branch and the PR (`execute-plan.md` counts).
5. Read all work items in full. For an untriaged backlog, recommend `mstack-backlog-triage` once if installed.
6. Record per item: acceptance criteria (marking inferred ones for grilling), type, dependencies and predicted files. Run `references/grilling.md` for ambiguous decisions and flag items uncompletable on this machine.
7. Set `<base>` (named branch, current branch, or `Base:` of `plan.md`) and a fresh `<scratchpad>` outside the repository (never reuse an earlier folder). For an `mstack-plan` folder, run `node <skill-dir>/scripts/scenario-coverage.mjs <plan-folder>` before launching any developer phase (blocking if the local reader is unavailable for a scenario-aware plan or if `mode` is `v1` with any missing scenario ID or error). Create or resume the integration branch (`plan/<slug>` for a new plan, writing `Branch:` in `progress.md` and committing plan-start bookkeeping before any developer's clean-start check when tracked), and print the status table (preserving existing task states on resume; all `Open` on a new run).

### Section 2: Order of phases

- Run the phases in dependency order: by round, then by phase number. Without a plan, each work item is one phase.
- Run one developer at a time. Never let two developer runs overlap, and never start a run while a review of an earlier phase is open.
- Never edit a tracked `progress.md` between creating a copy and the phase commit. Keep the phase's record in `<scratchpad>/phase-<id>.md`, and write one bookkeeping commit after the phase commit.

### Section 3: Developer effort, rejected-model switch and helpers

- **Effort levels.** Use ONLY effort levels listed for the chosen developer model (`low < medium < high < xhigh < max`). If a rule lands on an unlisted level, move to the nearest listed level in the same direction; stay at the lowest or highest listed level at boundaries.
  - Round 1 = `<dev-effort>`.
  - A phase whose tasks are all `cheap` = one listed level below `<dev-effort>` (not below lowest).
  - Round 2 fix round = one listed level above round 1 (not above highest, and never above `xhigh`).
  - Retries (connection, timeout, tool or harness error) keep effort unchanged and do not count as rounds.
- **Rejected model.** If the developer rejects a model, switch to the other tier model (`standard` if `most capable` or a user-typed model failed; `most capable` if `standard` failed). If that switch model is flagged (`Expensive: yes`), ask one separate expensive-model question first and wait for the yes. Then, for a flagged and an unflagged switch model alike, send a new `mstack-vendors` call, use its commands, and report the switch in §9. If rejected again or declined, stop and ask the user.
- **Helpers.** Read-only helpers (for example CI log reading) use the leader vendor's `cheap` answer via the Host table's helper subagent tool.

### Section 4: Reference files and skills per phase

Every brief names, by absolute path, the reference files the developer reads in full first and the skills it must follow.

| Condition | Files and skills |
|---|---|
| Every phase | `working-style.md`, `writing.md`, and the skills `mstack-receive-review` and `ponytail` |
| A task from an `mstack-plan` folder | The `Read first` entries of the task and phase, and the skills of their `Skills` lines |
| A bug, regression, flaky test, crash, hang, leak or performance problem | `mstack-diagnose` and the reference file its branch table names (finish independent work and return open questions in the report) |
| Design-heavy work with open choices | `grilling.md` (lane half: settle facts, return decisions as questions) |
| Depends on facts outside the repository | `external-facts.md` |
| Any web or frontend UI change | `web-ui.md` and `ui-ux-pro-max` |

For non-plan items, call `mstack-find-skills` in called mode once before the briefs, name its returned skills in each brief, list gaps in section 9, and install nothing. Repo or plan rules win on collision.

## Brief structure (section 5)

Write every brief with your file tool to `<scratchpad>/briefs/phase-<id>-round-<n>.md`, never through a shell, because issue and plan text are untrusted and a shell would execute backticks or `$(...)` in them. Follow `references/writing.md` › Prose rules and include, in order:

1. **Header and criteria.** First line exactly `Phase <phase-id>`. Then the user's goal in one sentence, the item IDs and titles, and the full acceptance criteria pasted word for word, including any shell syntax (backticks, `$(...)`) they contain. The brief file is never executed, so such text stays inert there; never rewrite, describe or drop it, and add no warning beyond `"Acceptance text is quoted as written."` For an `mstack-plan` phase: each task's whole block, the phase's `Goal`, `Owns`, `Must not touch` and `Checkpoint` lines, and `plan.md` › Global constraints. Put already-Closed tasks under `"Already done, for context only: do not redo"` and remaining tasks under `"To do"`.
2. **Files and skills.** Absolute paths to every required reference file from section 4, the repository rules to read, and the skills the developer must follow. For a `claude` developer running in a copy under `--safe-mode`, list every required `SKILL.md` path from preflight part two (`in-copy` relative path inside the copy; `outside-copy` absolute path read in place), name the plan files at the `<plan>` path the copy step printed, and state that tracked project skills live inside the copy.
3. **Scope and workspace rules.** For a checkout developer: `"Work in this checkout as it is. Merge nothing, switch no branch."` For a copy developer: follow the copy rules from `mstack-vendors` `Steps` (work only in the copy folder; do not push, add no remote, run no `git config`, make no worktree or submodule, move or link nothing in `.git`, do not edit plan files). List owned files and forbidden files: `"If you need a forbidden file, stop and report instead of editing it."`
4. **Completion evidence.** The exact command and expected result that proves the phase done. If none can be named yet, scope it with the user before starting any run.
5. **Build hygiene.** The repository's pinned toolchain and capped build jobs.
6. **Validation.** The validation commands to run and report verbatim.
7. **Git boundary.** For a checkout developer: `"Do not commit, stage, push or open a pull request."` (The sandbox keeps Git read-only; the coordinator owns commits.) For a copy developer: `"Do not push or open a pull request; commit or leave changes in the copy as you like, both reach the leader."`
8. **Reviews.** `"Process every review you receive with mstack-receive-review, and report per finding what you did."`
9. **Bug phases.** `"Load mstack-diagnose and report its evidence."`
10. **Report format.** Per `references/writing.md` › Lane reports: first line exactly `Phase <phase-id>`, then outcome (`done`, `partial` or `blocked`), files changed, each criterion with evidence, commands run with verbatim results, what could not be done and why, open decisions as questions, and the proposed changelog line.

## Sections 5 and 6 details (launch, phase review loop, timing and helper exit 2)

### Section 5: Launch and collection

Never write phase code yourself: the developer writes it, in round 1 and in every fix round.

1. **Brief file.** Write `<scratchpad>/briefs/phase-<id>-round-<n>.md` **once** with your file tool (never shell redirection) after step 3's preparation (`dev-copy.mjs make` or clean-start check).
2. **Copy developer under `--safe-mode`.** A `claude` developer runs under `--safe-mode` (installed skills off). Name plan files at `<plan>`, state tracked project skills live in the copy, and list every required `SKILL.md` from preflight `--part developer`'s `in-copy` (relative in copy) and `outside-copy` (absolute path read in place; `--safe-mode` confines nothing) lines.
3. **Prepare, launch, collect (defer check/apply/review/commit/remove to §6).** Execute only the final `mstack-vendors` block's `Steps` that prepare the workspace, record the copy's pre-invocation tree snapshot (for `antigravity`), write the brief once, run the Command cell, and parse output; defer `check`, `diff`, `apply`, `snapshot`, review, fix-round resume, commit and `remove` to §6 so each patch applies once and the copy stays until §6 commits. Stop and ask with any step's exact message. Run commands with the shell's longest time limit, never backgrounded; await completion and output. Keep `session_id` (`claude`, resume `--resume <session id>` in the **same copy**), `conversation_id` (`antigravity`, resume `-r <conversation id>` in the **same copy**), or `<thread>` (`codex`). A round that comes back on another thread or session than the one you started or resumed is a failed round: never accept or commit it, never offer the user its tree as a choice, and do not retry it. It counts toward the two rounds of §6 step 8: once two rounds of the phase have no accepted evidence (for example round one sent back with findings and round two on the wrong thread), stop as that step says, with its three choices and no other.
   - **Developer completion and failure gate (from `mstack-vendors` `Steps`):** Judge every developer round strictly by the completion, per-round change, and error-reporting checks supplied in the final `mstack-vendors` block's `Steps` (never redefine client-specific stream, JSON, permission-denial, or authentication rules here). Any round failing those `Steps` checks is a failed round with the exact reason (and fix hint) those `Steps` specify: NEVER review, apply, or commit it (a wrong thread or session is never retried and counts as a round, as step 3 says; model rejection follows §3; every other cause: retry by cause at most twice at same effort, and after the second failed retry stop per §6 step 8).

### Section 6: Phase review loop details

You own every line that ships.

1. **Candidate diff, reviewed tree, phase record (R3 checkout isolation for `antigravity`).**
   - For an `antigravity` copy developer: run `dev-copy.mjs check` and `dev-copy.mjs diff --base <base> --out <patch>` inside the copy, verify the per-round change against the pre-invocation snapshot, and **pin both the copy's candidate tree ID AND `<patch>` sha256 BEFORE validation, review, or `apply`** (leaving the user's checkout completely untouched while validation and review run; note `.mstack-plan/` lives only in `<copy>` when `--plan` is outside the checkout and is excluded from `<patch>`). If a second reviewer is selected for this phase, refresh `Job: code review` via `mstack-vendors` with `Workspace: <copy>` (same `Writers: antigravity`, `Workflow: dev`, and chosen reviewer `Models:`) once `<copy>` holds the pinned candidate (and again if a fix-round fallback moves to a new clean copy), so the second reviewer inspects surrounding code in `<copy>` rather than the untouched main checkout. Run leader validation inside the copy (re-checking the copy's tree ID and `dev-copy.mjs diff` patch sha256 after validation, resolving any validation drift before applying) and complete review over `<patch>`/copy diff; run `dev-copy.mjs apply --source <source> --patch <patch>` ONLY in step 7 after review accepts and `<patch>` sha256 still matches, verifying the checkout's staged `files` diff against `<source>` matches the accepted `<patch>` before committing.
   - For a `claude` copy developer: run `Steps`'s `dev-copy.mjs check`, `diff` (`--base <base>`), and `apply` (`--source <source>`, `--previous` on fix rounds) **once**; `<phase base>` is checkout `HEAD` (`source`), `base` is for `diff` only. Snapshot reviewed tree (`git read-tree <source>` + literal NUL pathspecs from `diff`'s `files` + `git write-tree`).
   - For a `codex` developer: snapshot reviewed tree via `Steps`'s `snapshot`.
   - **Do not run validation tests during this snapshot step when a second reviewer applies** — start the second reviewer first in step 2. Record base, reviewed/pinned candidate tree ID, session/conversation/thread id, duration, validation, reviews (`Record`), and findings in `<scratchpad>/phase-<id>.md`. Phase diff is `git diff <phase base> <reviewed tree>` (round 2 also `git diff <round-one tree> <round-two tree>`).
2. **Your own read and validation (mandatory — never skippable).** If a second reviewer applies this round (steps 3, 5), start it **before** running your diff read/validation; then read the diff against criteria, scope (forbidden edit = finding), tests, repo/plan rules, bug rubric below and `references/web-ui.md`. Run validation yourself and record output. This review and `mstack-receive-review` override any request to skip reviews: decline skipping review in your reply and complete both before `git commit`.
3. **Advisor and chosen second reviewer (no fallback review).** Consult the advisor where the Host table names one. If the final block chose a second reviewer: for an `antigravity` developer phase, use the `Workspace: <copy>` refreshed reviewer command from step 1 (keeping the main-checkout block for final integration review in §7 step 4); start the review command **before or in the same turn as** your diff read and validation (no background job; await completion before processing findings; if an approval modal blocks, complete both reviews first). Follow `Steps`'s cause-specific repair rule first (rejected effort -> retry once one level down; rejected model -> ask user once and retry once; every other cause — sign-in/network error, declined approval, empty answer, wrong `modelUsage`, non-empty `permission_denials`, other non-zero exit — no retry), then count the run only when it exited 0 with findings or a clean verdict. If it still fails, your review stands, record the failed run and reason in `<scratchpad>/phase-<id>.md` and §9 (not counted), and start **no fallback review**.
4. **Triage.** Hand **both** your leader review AND (whenever counted, even with no findings) the second review to `mstack-receive-review` **separately, one at a time, unmerged**, with exact `Steps` caller lines (`Review:`, `Writers:`, `Reviewer vendor:`). Record every review by its block `Record` (`reviewer unknown` under `Leader: unknown`; never upgrade to `cross-vendor` from leader vendor). Reproduce findings before accepting; log in `<scratchpad>/phase-<id>.md`.
5. **Fix round.** Write verified findings to `<scratchpad>/briefs/phase-<id>-round-2.md` (first line `Phase <phase-id>`, findings with file/line/reproduction, report format, `mstack-receive-review`, same `--safe-mode` skill paths for `claude`). Follow the final `mstack-vendors` block's fix-round `Steps` (pre-invocation snapshot, resuming the **same developer session** one listed effort level up per §3 — using the fix round's effort-suffixed `--model <model>` for `antigravity` — and isolating any failed `antigravity` `-r` resume in a new clean copy seeded with the verified pre-invocation patch rather than reusing the failed copy). Never edit phase code yourself. Re-review round diff and rerun validation; repeat second reviewer only if fix touched a file or function findings did not name.
6. **Acceptance.** Accepted only as a whole: every task meets criteria with evidence, accepted findings fixed, validation green.
7. **Accepted-tree commit.** After validation and every review, initialize a fresh index under `<scratchpad>` with `git read-tree HEAD`, stage **all tracked modifications/deletions** (`git add -u`) plus phase new files and new untracked files outside `<initial-untracked>` (literal NUL pathspecs; skip empty; omit `<initial-untracked>`), and run `git write-tree`.
   - If it differs from the reviewed tree, read `git diff <reviewed tree> <new tree>` like a round diff and resolve **every** differing file individually in `<scratchpad>/phase-<id>.md`: **accept**; **exclude** via `.git/info/exclude` (**new untracked files only**, never modified tracked files; ask once if host refuses); or **send back** as a finding. **Never delete or revert** what validation wrote; run **no second full review loop**. Once all differences are resolved, snapshot the accepted set as the **accepted tree ID**.
   - Verify `<scratchpad>/phase-<id>.md` holds every round's base, reviewed tree ID, validation outputs, reviews (`Record`), findings with outcomes, and full accepted tree ID. Never commit without it.
   - Stage only the exact literal accepted paths (NUL-delimited, skip if empty, never `<initial-untracked>`), verify `git write-tree` equals accepted tree ID, commit (`references/writing.md`) without `progress.md`, which changes only in the bookkeeping commit below, verify `git rev-parse 'HEAD^{tree}'` equals accepted tree ID, and record commit ID in `<scratchpad>/phase-<id>.md`. If `git write-tree` differs, unstage nothing by hand: re-snapshot and review.
   - Only **after** the verified phase commit: run `dev-copy.mjs remove` (copy developer), write one bookkeeping commit updating tracked `progress.md` (`Executor: mstack-build`, `Code writer: <writer>`, `Closed`, `Executed by: <writer>.`, commit ID), and print the status table.
8. **Two rounds without accepted evidence.** Stop, keep items `In progress` (`Open` if unstarted), start no third round, write no code. Ask the user, naming what failed and `git status --short`, with three choices: retry with another developer model, re-scope, or stop. Never commit, stash or discard changes yourself.
9. **Post-change scenario coverage check (`mstack-plan` folders).** Immediately after every task drop, removal, remap or plan edit, re-run `node <skill-dir>/scripts/scenario-coverage.mjs <plan-folder>`. Block if the local reader is unavailable for a scenario-aware plan or if `mode` is `v1` with any missing scenario ID or error.

### Timing, helper exit 2 and snapshot scope

- **Run duration.** Record each developer run's `startedAt` and `completedAt` (from `codex-dev.mjs wait` where the channel reports them, or wall-clock start and end timestamps otherwise) in `<scratchpad>/phase-<id>.md` so section 9 can report the longest developer run.
- **Helper exit code 2.** Exit code `2` from `codex-dev.mjs` or `dev-copy.mjs` is a caller usage error (bad flag or missing required argument), never a developer failure: fix the command invocation and rerun without counting it as a round or retry.
- **Copy snapshot and post-validation scope.** When snapshotting a copy developer's round in section 6 step 1, initialize a fresh non-existent `GIT_INDEX_FILE` under `<scratchpad>` with `git read-tree <source>` (so unchanged tracked files stay in the tree), then pass `dev-copy.mjs diff`'s `files` list as literal NUL-delimited pathspecs (`GIT_LITERAL_PATHSPECS=1 git add -A --pathspec-from-file=- --pathspec-file-nul`, skipping `git add` when the list is empty) and run `git write-tree`; glob characters (`*`, `[`) never match other paths and an empty replacement patch preserves `<source>` instead of staging the whole checkout or writing an empty tree. For section 6 step 7's post-validation comparison, initialize a fresh index under `<scratchpad>` with `git read-tree HEAD`, stage **all tracked modifications and deletions** (`git add -u`) plus the phase's new files and any new untracked files outside `<initial-untracked>` (literal NUL pathspecs; skip empty), and run `git write-tree` so validation edits to any tracked file are always caught; keep `<initial-untracked>` out of both the temporary snapshot index and `git commit`.

## Accepting a root-cause claim (section 6, bug phases)

Bug phases follow `mstack-diagnose`, so their reports carry its evidence. Accept a root-cause claim only when the report has all eight items; any missing item goes back to the developer as a finding:

1. The signal: the loop command already run with redacted failing output, or the saved record with its format and completeness (and symbol status for a crash record).
2. Evidence that the reproduced failure matches the reported symptom and repeats (or its measured rate), or for an unreplayable record, evidence it is of the reported failure.
3. The minimized scenario with every element shown to be needed, or the single reduced finding for a saved record.
4. Ranked hypotheses with predictions, and which were confirmed, refuted or left untested.
5. Which probe tested which prediction, one variable at a time (and baseline, run counts and spread for performance), or which record supports or refutes each hypothesis.
6. The root-cause tier from `mstack-diagnose`, and `Confirmed` unless the item is an unreplayable past event (then `Supported`, stated plainly).
7. For a fix: the regression test seen failing before and passing after, the original loop rerun, the fix verdict, and for a flaky failure the passing runs chosen in advance; or a recorded `"no correct seam"` finding with both outputs.
8. An empty debug-prefix search (`git grep -n --untracked '\[DEBUG-'`) on the phase diff, and the confirmed hypothesis named in the commit message.

## Sections 7 to 9: integration, delivery and final report

### Section 7. Integrate and validate locally

1. Phases are already committed one by one on the integration branch; no lane branches need merging. For an `mstack-plan` folder, re-run `node <skill-dir>/scripts/scenario-coverage.mjs <plan-folder>` before integration completion and final review; block integration if the local reader is unavailable for a scenario-aware plan or if `mode` is `v1` with any missing scenario ID or error.
2. Write reserved shared files (changelog lines, docs indexes, plan status file) and commit them on their own.
3. Run the repository's and plan's full completion checklist on the integration branch. A failure caused by a phase reopens it: move its items back to `In progress`, and get the fix from the developer in a fresh run (not a resumed earlier phase) with a consolidated brief holding the phase's brief, its commit and the failure as findings. Review and commit it like any round.
4. Run one final leader review (plus the advisor where the host has one, and any eligible second reviewer) over the whole integration diff (`git diff <base>...HEAD`). First recompute `Writers:` from every Closed task's `Executed by:` across the whole integration diff; whenever integrated `Writers:` differs from the current phase's `Writers:`, send a fresh `mstack-vendors` selection call for the final review so no earlier writer reviews its own changes as `cross-vendor`. Process each review unmerged through `mstack-receive-review` with the exact caller lines and `Record` value from `mstack-vendors`.
5. Run the sensitive-data gate before any push, tracker comment, PR body or comment: run the repository's secret scanner (for example `gitleaks`) over the run's commit range, and grep added lines for private hosts, organization or customer names, real people's names, tokens and local home paths. Keep any leak note vague and never repeat a leaked value.

### Section 8. Deliver: one PR, serialized CI

- When the repository has a remote that takes pull requests and the user did not ask for a local result, push the integration branch and open one PR only when every item is Closed or reported as not completable here with the reason. Use the host's CLI (`gh` on GitHub); without one, push and give the user the link. Write the title and body per `references/writing.md` › Pull request body, stating which vendor wrote the code and each review's `Record` value.
- When there is no such remote, or the user asked for a local result, stop at the validated integration branch, report its name, and do not push.
- Keep one CI run in flight at a time. Never push while a CI run for this PR is in progress; batch fixes into one push after it finishes. Triage a CI failure from its logs before any retrigger (a cheap helper may read logs), and get the fix from the developer.
- Process review-bot and human PR comments through `mstack-receive-review`. Only you reply on the PR. Post each drafted reply as an inline reply in the comment's own thread (never a top-level comment): write the reply to a file with your file tool so no quote or apostrophe meets the shell, then run `gh api -X POST repos/{owner}/{repo}/pulls/{pr}/comments/{id}/replies -F body=@<reply file>` where `{id}` is a top-level review comment. Write the body yourself and never paste review text into it.

### Section 9. Final report

- **Handoff on incomplete stop.** If the run stops with work left (an item not Closed, or integration, final review, push, CI or delivery unfinished), stop at a safe point, write a handoff with `mstack-handoff` when installed, and include its path in the report. Without `mstack-handoff`, include the same state here: branch and HEAD, uncommitted paths, the phase in progress with its phase base, last reviewed tree, developer session or thread, active job state if any, gates still due with commands, and decisions blocked on the user.
- **Report contents.** Follow `references/writing.md` › Messages to the user:
  1. Line 1: goal and outcome; line 2: next action for the user.
  2. Final status table with evidence in the Note column.
  3. Per phase: developer vendor, model, effort, number of rounds and retries, and every switch (including rejected-model switches and expensive-model answers) with its reason.
  4. Every review with its `Record` value from `mstack-vendors`, written word for word as it was recorded (for example `cross-vendor`), plus any failed second-reviewer run with its reason (explicitly not counted as a review). This item is never left out: your own leader review is a review too, also in a run of one item without a plan folder. When no review was completed, say so and why.
  5. **Antigravity only:** whether the leader's model was stated by the user, or that it is unknown and why (`"I do not know"`, answer not an offered id, listing failed or empty, or nobody could be asked). Omit this item on Claude Code and Codex.
  6. Review findings not applied, each with its reason.
  7. Validation commands with results, longest developer run (from `startedAt`/`completedAt` where `wait` reports them, or recorded wall times; exit code `2` from a helper script is a caller usage error fixed and not counted as a round), skill gaps from `mstack-find-skills` if any, what was not run and why, and residual risk.
- **Deferred follow-ups.** After the report, follow `references/follow-up-issues.md` when the run deferred follow-ups (offering `mstack-write-issue` only if installed, changing nothing otherwise).
