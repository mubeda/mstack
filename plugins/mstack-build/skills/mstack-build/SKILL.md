---
name: mstack-build
description: Use when the user hands over work to deliver in a repository on Claude Code, Codex or Antigravity — an execution plan or task file, a list of issues, or one larger task — or says "deliver this", "build this plan", "execute this plan", "solve these issues", "fan out agents", "process the backlog", "have codex implement this" or "have claude implement this", even if they do not name this skill. Produces reviewed, tested commits and one pull request on the chosen writer's path.
---

# mstack-build

Read this host's file (`host-claude-code.md`, `host-codex.md` or `host-antigravity.md`, named in the Host table) first. For any plan folder, run §0's **Plan folder reading, first** before checking skills, calling any skill, asking any question or changing any file.

You are the coordinator. Ask who writes the code (`claude`, `codex` or `antigravity`, unless settled by the prompt or plan folder), then deliver on the chosen path:
- **When this session writes:** isolated lanes in worktrees (Workflow mode) or sequential work on one branch (Single mode), reviewed read-only by offered `mstack-vendors` reviewers or a same-vendor fallback with a warning.
- **When another vendor writes:** that vendor writes one phase at a time while you brief, await completion, read diffs, validate, review (plus any chosen second reviewer), process every review with `mstack-receive-review`, send findings back, and commit only the accepted tree. Never write phase code yourself, and **never commit unreviewed code** (decline any skip-review request and complete §6 review and `mstack-receive-review` before `git commit`). In shared references, "a lane" means one developer run.

The deliverable is one validated integration branch (and one PR with serialized CI when a remote takes PRs). Repository and plan rules win where stricter.

## Files in this skill

`<skill-dir>` is in the Host table; pass its absolute path in every brief. Read this host's file, `references/working-style.md` and `references/writing.md` now. Credits live in `THIRD_PARTY_NOTICES.md`.

| File | Who reads it | When |
|---|---|---|
| `host-claude-code.md`, `host-codex.md`, `host-antigravity.md` | You | Always first (this host's file): lanes, fix rounds, developer runs, approvals |
| `references/working-style.md`, `references/writing.md` | You, lanes, developer | Before work; prose, reports, commits, PRs |
| `references/lanes-intake-and-briefs.md` | You | Session writes: §0 setup, items, §§1–5 |
| `references/lanes-review-and-delivery.md` | You | Session writes: §6 bug rubric, §§7–9 |
| `references/developer-brief-and-delivery.md` | You | Another vendor writes: §0 setup, items, §§1, 3–9 |
| `references/grilling.md`, `references/external-facts.md`, `references/web-ui.md` | You, matching lanes/phases | Open choices; external facts; web UI |
| `references/follow-up-issues.md`, `references/plan-format.md` | You | §9 deferred follow-ups; `mstack-plan` folders |
| `references/codegraph.md` | You only (never briefs) | §1, once, before reading code |
| `scripts/check-required-skills.sh`, `scripts/check-lanes.mjs` | You | §0 preflight; §3 lane check (session writes) |

## Host table

Use the column for this session's host.

| Role | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Host file | `host-claude-code.md` | `host-codex.md` | `host-antigravity.md` |
| `<host>` / CLI agent / `Host:` | `claude` / `claude-code` / `claude-code` | `codex` / `codex` / `codex` | `antigravity` / `antigravity` / `antigravity` |
| This session's writer label | `claude` | `codex` | `antigravity` |
| Question tool | `AskUserQuestion` (else chat + wait) | Numbered list in chat + wait | `ask_question` + wait (else chat + wait) |
| Helper subagent tool | `Agent` (`cheap` for `claude`, no `isolation`) | Fresh read-only subagent (`cheap` for `codex`) | `invoke_subagent` tier `flash` (no model/effort) |
| Loading a skill | Skill tool | Read `SKILL.md` and follow it | Read `SKILL.md` with `read_file` and follow it |
| `<skill-dir>` / File tool | Base dir on load / `Write`, `Edit`, `Read` | Folder of `SKILL.md` / direct file tool | Folder of `SKILL.md` / `write_file`, `edit_file`, `read_file` |
| Scratch folder | Session scratch or `mktemp -d "${TMPDIR:-/tmp}/mstack-build-XXXXXX"` outside repo | New folder outside repo (quote if space) | New folder outside repo, removed after run |
| Install plugin (`<name>`) | `claude plugin marketplace add mubeda/mstack`, then `claude plugin install <name>@mstack` | `codex plugin marketplace add mubeda/mstack`, then `codex plugin add <name>@mstack` | `agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/<name>` |
| Advisor | `advisor` tool when available; else leader + offered reviewers | None; leader + offered reviewers | None; leader + offered reviewers |
| Leader model | Always `claude`; ask nothing, omit `Leader model` & §9 | Always `codex`; ask nothing, omit `Leader model` & §9 | Run read-only `agy models` once, ask once with `ask_question` for listed id or `"I do not know"`, send exact id (§0 & `host-antigravity.md`) |
| Eligible reviewers (session writes) | `codex` alone | `claude` alone (omit `codex=`) | `claude` and `codex` |
| Lane model call (session writes) | `Vendor: claude`, `Limits: never: fable; max effort: medium` | `Vendor: codex`, `Limits: max effort: medium` | `Vendor: antigravity`, `Limits: max effort: medium` |
| `check-lanes.mjs` flags (session writes) | `--forbid fable --allow cheap=<cheap>,<standard> --allow standard=<standard> --allow 'most capable=<most capable>'` | `--allow cheap=<cheap> --allow standard=<standard> --allow 'most capable=<most capable>'` | `--subagent-tier flash --subagent-tier pro --allow cheap=flash --allow standard=flash --allow 'most capable=pro'` |
| Move up a tier (session writes) | Fresh lane 1 tier up on failed lane's branch (`Agent` keeps model) | Resume lane with `-m` 1 tier up (mechanical fix may go 1 down); rejected model switches tier | Fresh `review-lane` on `pro` when `flash` fails |
| Lane transcript (session writes) | None; lane vendor is `claude` | None; lane vendor is `codex` | Read each lane's transcript (`host-antigravity.md`) before any reviewer |

## Work items and status table

States: `Open`, `In progress`, `Closed` (never modify external trackers). Print whole at intake, on state changes, and in §9; sent-back items stay `In progress`. See `references/lanes-intake-and-briefs.md` › Work items (session writes) or `references/developer-brief-and-delivery.md` › Work items (another vendor writes).

## 0. Ask before starting

### Plan folder reading, first (read-only)

For any `mstack-plan` folder (`plan.md`, `progress.md`, `execute-plan.md`), run these checks **before** checking skills, calling `mstack-vendors`, asking any question, or writing any file (write nothing here):

1. **Row 0 — three pre-six names.** Read **every** line of `progress.md` **and** `execute-plan.md` first (even when the prompt mentions missing skills or `progress.md` has `Executor: none`). If any line names `mstack-codex-review-workflow`, `mstack-claude-review-workflow` or `mstack-claude-pm-codex-dev` (including a start file's menu), print this verbatim and stop immediately BEFORE checking skills or changing any file:

   ```text
   This plan folder was made for <old>, which mstack no longer ships. It is replaced by mstack-build. Make the plan again with mstack-plan in a new folder. Nothing in this folder was changed.
   ```

   The six removed `-led-review` / `-led-dev` names in `execute-plan.md`'s menu never trigger row 0.

2. **Rows 1 to 7 (`references/plan-format.md` › `## Executor and writer`).** Evaluate in order on **execution history only** (`Executor:` header, `Owner` cells, and `## Log` executor clauses before `Evidence:`; non-history prose such as evidence paths is ignored):
   - **Row 2:** `Executor:` `none`, `inline` or absent wins over every log line; any `Code writer:` is stale and ignored -> `ask (no writer recorded)`.
   - **Row 3:** `Executor:` names a workflow (`mstack-build` or one of the six) and the newest executor log line names another workflow -> treat that newest log line's workflow as current and evaluate rows 4–7 on it.
   - **Row 4 (`mstack-build`):** with `Code writer:` -> `recorded writer <vendor>`; without -> `ask (no writer recorded)`.
   - **Row 5 (`-led-review` on its own host):** -> `inferred way session writes`.
   - **Row 6 (`-led-dev` on its own host):** -> `inferred way vendor writes`.
   - **Row 7 (six-workflow name on another host):** -> `ask (the folder was run from <host>)`.

3. **Read-only guards (`references/plan-format.md` › `## Resume and staleness`).** Still writing nothing: `Plan status: Draft` -> stop and ask to approve or finish with `mstack-plan`; `spec.md` sha256 (first 12 hex digits) mismatch with `Spec:` -> stop and ask whether to re-plan or continue; note `Branch:` if present.

### Choosing who writes the code (still read-only)

1. **Required skills & preflight (`--part common`).** Run `bash <skill-dir>/scripts/check-required-skills.sh --host <host> --part common [--github]` from the target repo root (add `--github` for GitHub delivery) and check that `mstack-find-skills`, `mstack-best-model-for`, `mstack-receive-review`, `mstack-research` and `mstack-vendors` are in this session's skill list:
   - Any `MISSING` on disk (priority over list absence): stop immediately before any question or write, install nothing, print remediation and `mstack-setup` (for each missing shared skill, print the block below), and end your turn:

     ```text
     mstack-build needs <name>, which is not installed.
     Claude Code: claude plugin marketplace add mubeda/mstack, then claude plugin install <name>@mstack
     Codex:       codex plugin marketplace add mubeda/mstack, then codex plugin add <name>@mstack
     Antigravity: agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/<name>
     Skills CLI:  npx skills add mubeda/mstack --skill <name> -g -a <claude-code|codex|antigravity> -y
     Or install mstack-setup the same way and run it: it installs everything the mstack skills need.
     Then start a new session.
     ```

   - `--part common` exits 0 but any of the five is absent from this session's skill list: tell the user a new session is needed and stop. No built-in fallback exists.

2. **Models (one call).** Call `mstack-best-model-for` once for `claude` and `codex` (`Tiers: standard, most capable`; `Task: code review`) and this host's `cheap` helper tier. Always take full Claude headless ids from `How to set` (never an alias) and keep accepted effort levels and next non-flagged models down.

3. **Leader model (Antigravity only).** Before the first `mstack-vendors` call, run read-only `agy models` once, ask once with your question tool which listed id this session runs on plus `"I do not know"`, and wait. Exact listed id -> `Leader model: <id>` on every `mstack-vendors` message; any other answer -> say once it is not an offered id and treat as `"I do not know"` (omit `Leader model`); `"I do not know"`, failed/empty listing, or a prompt stating nobody can answer -> omit `Leader model`, guess no id, never classify it yourself, never ask again, keep reason for §9.

4. **Discovery message to `mstack-vendors`.** Skip ONLY when the prompt or row 5 already settled this session's own writer label (`claude` / `codex` / `antigravity`). Otherwise send this exact literal message (omit `Leader model:` outside Antigravity or when unknown):

   ```text
   Called by: mstack-build
   Host: <host table Host:>
   Workspace: <main checkout path>
   Leader model: <exact listed id; Antigravity only, omit if none>

   Job: developer
   Models: claude=<standard full headless id> <effort>; codex=<standard model> <effort>
   ```

   Resolve the block internally (never print raw called-skill blocks; emit required sandbox notices and warnings). Build the three choices:
   - **This host's writer label:** always **available**, labeled `"this session writes"` (even on `Recommend: no developer here`; in Antigravity, whatever model it runs).
   - **External vendor with a `developer` row:** its `State` and `Reason`; when unavailable (not installed or signed out), include its fix command and name `mstack-setup`.
   - **Omitted as leader's provider** (Antigravity on Claude model -> `claude`): **unavailable** with the block's leader-warning reason.
   - **`antigravity` from Claude Code or Codex:** **unavailable**, reason: cannot yet be called as a developer from this host.

5. **Resolve who writes (or ask).** Apply the first rule that matches:
   - Two+ writers named in the prompt -> ask the writer question without guessing. Different writers named per issue/task -> state one writer serves the whole run and ask.
   - One writer named in the prompt -> if available, use it (overriding recorded writer); if unavailable, show reason/fix (`mstack-setup`), install nothing, ask the writer question, never start with another writer unasked.
   - Plan-folder table result: `recorded writer <v>` -> use `<v>` if available, else show reason/fix and ask; `inferred way session writes` -> this host's label; `inferred way vendor writes` -> the single available external vendor, or ask when 0 or 2 are available; `ask (<reason>)` -> state reason (row 7: run from `<host>`) and ask.
   - **Writer question:** Ask once with your question tool — **"Who writes the code?"** — listing `claude`, `codex` and `antigravity` with each state/reason/fix (`"this session writes"` on this host's label; name `mstack-setup` on unavailable install/sign-in rows), and wait. Install nothing. On an unavailable answer, repeat its reason, ask again, and start no work.

6. **Selected-way preflight.** Run `check-required-skills.sh --host <host> --part session-writes [--web-ui]` or `--part developer --developer <writer> [--web-ui]` from the target repo root (add `--web-ui` for web/frontend UI changes; keep Claude `in-copy`/`outside-copy` paths for §5). Stop on any `MISSING` naming missing items and `mstack-setup`, leaving every file byte-identical.

7. **Announce writer; defer first plan write.** State who writes in one line (`<writer> writes and this session manages and reviews`, noting recorded/migrated provenance when applicable, or `<host label> (this session) writes`). Keep `Executor: mstack-build` and `Code writer: <writer>` in memory only: write `progress.md` ONLY in §§1–2 after clean-start check, branch setup and commit approval.

### Remaining setup (by chosen way)

- **When this session writes:** Follow `references/lanes-intake-and-briefs.md` › `Section 0: Mode and reviewer setup` (goal/mode, approvals, `review-lane` check, cheap-lane review tier, literal `mstack-vendors` calls `(a)`–`(e)` with `Workflow: review`, refresh). When `Recommend:` names reviewer(s) and the user has not chosen them yet, **never assume the default or start editing/reviewing**: ask once which offered reviewers should review and whether to keep their models, and wait.
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › `Section 0: Developer model, effort and reviewer setup` (developer model & effort, approvals, literal `mstack-vendors` selection with `Workflow: dev`, optional second reviewer, refresh).
- **Expensive-model rule (both ways):** Every flagged model (`Expensive: yes`) for a developer or reviewer role MUST be asked in a separate turn AFTER the role/selection question is answered — never the same turn. General instructions ("recommended reviewers and models", "default models") or task `- Approved models:` lines never skip a role's question; only explicitly naming that exact model for that role skips it.

State chosen writer, mode or developer model/effort, and reviewer(s) after selection and in §9.

## 1. Intake (you, not a lane or subagent)

Read applicable `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING`, never run `git init`, follow `references/codegraph.md` once before reading code, read items in full, grill open decisions (`references/grilling.md`), set `<base>` and a fresh scratch folder, and print the status table.
- **When this session writes:** Follow `references/lanes-intake-and-briefs.md` › Section 1 (and Work items).
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › Section 1 (and Work items). Before any developer runs: (1) run `git status --porcelain` — on unrecorded tracked changes, list them, stop, and ask whether to keep for a first review or discard (never stash, discard, commit, or tell the user to commit), recording pre-existing untracked paths as `<initial-untracked>`; (2) write `Executor: mstack-build`, `Code writer: <writer>`, `Branch:` and log line only after clean-start check, branch setup and commit approval, committing tracked plan-start bookkeeping on its own before the developer's check or `dev-copy.mjs make` (else stop/leave `progress.md` untouched).

## 2. Partition / order

- **When this session writes:** Follow `references/lanes-intake-and-briefs.md` › Section 2 (disjoint files, reserve hot files, lane table with throughput checkpoint, never split one item).
- **When another vendor writes:** Run phases in dependency order (round, then phase number; or one item per phase), one developer at a time (never overlap runs or open reviews; see host file › `When another vendor writes` › `Developer runs`). Never edit tracked `progress.md` between creating a copy and the phase commit (use `<scratchpad>/phase-<id>.md`, then one bookkeeping commit after).

## 3. Models and effort

- **When this session writes:** Follow `references/lanes-intake-and-briefs.md` › `Section 3: Lane models, effort and expensive-model gate` (`mstack-best-model-for` once per Host table `Lane model call`; max `medium` except §6 escalation; move up on capability failure). **Expensive lane models (separate turn, before `check-lanes.mjs`):** per lane on a flagged model (`Expensive: yes`), ask one question of its own naming it and next non-flagged down and wait (skip ONLY when every task in that lane has `- Approved models:` naming that exact model, or the user named that exact model for that exact lane — never for "recommended models", another model/lane, or partial approval). Write `<scratch>/lane-table.md` and pass `node <skill-dir>/scripts/check-lanes.mjs` before spawning.
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › `Section 3: Developer effort, rejected-model switch and helpers` (listed levels only; all-`cheap` phase 1 down; round-2 fix 1 up capped at `xhigh`; retries keep effort; rejected model switches tier with new `mstack-vendors` call and separate expensive-model question if flagged).

## 4. Assign reference files and skills

- **When this session writes:** Follow `references/lanes-intake-and-briefs.md` › Section 4 (absolute paths, `ponytail`, `mstack-find-skills` once for non-plan items, paste §3 tiers).
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › Section 4 (absolute paths, `mstack-find-skills` once for non-plan items; repo/plan rules win).

## 5. Brief and start

- **When this session writes:** Follow this host's file › `When this session writes` › `Lanes` and `references/lanes-intake-and-briefs.md` › Section 5 (10-part brief, parallel worktrees in Workflow mode, move items `In progress`). In Antigravity without `review-lane` listed, print `Lanes need the plugin install of mstack-build; running the items one after another.` and run sequentially without lane subagents.
- **When another vendor writes:** Never write phase code yourself. Follow `references/developer-brief-and-delivery.md` › `Brief structure` and `Section 5: Launch and collection` (write brief once with file tool quoting acceptance verbatim; pass `--safe-mode` paths for `claude`; run ONLY workspace-prep, command and parse `Steps`, deferring `check`/`diff`/`apply`/`snapshot`/review/resume/commit/`remove` to §6; never backgrounded; wrong thread/session = failed round, never accept/commit).

## 6. Review loop

You own every line that ships. Process every review that counts with `mstack-receive-review`, ONE REVIEW AT A TIME and UNMERGED, with exact `Steps` caller lines (`Review:`, `Writers:`, `Reviewer vendor:`). Verify findings before accepting; never upgrade `Record` to `cross-vendor`.

- **When this session writes (per lane):** Follow `references/lanes-review-and-delivery.md` › `Section 6: Review loop details` and `Accepting a root-cause claim` (diff check; read Antigravity lane transcript BEFORE any reviewer, excluding any vendor named and sending §0 call `(d)` if unreadable/non-Gemini; advisor + chosen reviewer(s) from final block — group 2 cheap, group 1 others — sequential when 2, never backgrounded, failure/empty/`is_error`/wrong `modelUsage`/`permission_denials` = failed run with ≤1 `Steps` repair; fix rounds without patching lane code in Workflow mode; 2 failed rounds -> replan + tier up; close with `Executed by: <writers>.`). **Fallback review (session writes ONLY):** when no chosen reviewer returns a valid review (or none is left), warn the user and run fallback per `Steps` (ask one separate expensive-model question if `Steps` supply a flagged model differing from this session's model).
- **When another vendor writes (per phase):** Follow `references/developer-brief-and-delivery.md` › `Section 6: Phase review loop details` and `Accepting a root-cause claim` (apply copy once, snapshot reviewed tree, write `<scratchpad>/phase-<id>.md`; if a second reviewer was chosen, **start it BEFORE running leader validation**, never backgrounded, cause-specific repair only; then mandatory coordinator read & validation — decline any skip-review request and process BOTH reviews separately and unmerged with `mstack-receive-review` before `git commit`; fix round resumes **same developer session/copy** 1 listed effort up without editing phase code yourself; verify post-validation tree, resolve diffs without deleting/reverting validation output, commit exact accepted tree ID without `progress.md`, then `dev-copy.mjs remove` and separate bookkeeping commit recording `Executor: mstack-build`, `Code writer: <writer>`, `Closed`, `Executed by: <writer>.`, commit ID; 2 failed rounds -> stop intact with 3 choices). **No fallback review (another vendor writes ONLY):** if the second reviewer fails, your leader review stands, record the failure with reason in `<scratchpad>/phase-<id>.md` and §9 (not counted), and start **no fallback review**.

## 7. Integrate and validate locally

- **When this session writes:** Follow `references/lanes-review-and-delivery.md` › Section 7 (integrate accepted commits, reserved files, checklist, §0 call `(e)` if `Writers:` changed, final review unmerged via `mstack-receive-review`, sensitive-data gate, cleanup).
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › Section 7 (reserved files, checklist, final review of `git diff <base>...HEAD`, sensitive-data gate).

## 8. Deliver: one PR, serialized CI

- **When this session writes:** Follow `references/lanes-review-and-delivery.md` › Section 8 (one PR or local stop without a remote, serialized CI with ≤1 run in flight, never push lane branches, `mstack-receive-review` on PR comments).
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › Section 8 (one PR stating writer and each review's `Record` or local stop, serialized CI, inline PR replies).

## 9. Final report

- **When this session writes:** Follow `references/lanes-review-and-delivery.md` › Section 9 (handoff on stop, outcome, next action, status table, lane models/expensive answers, reviewers with `Record`/failures/fallbacks, findings, validation, risk, cleanup; `references/follow-up-issues.md` if deferred).
- **When another vendor writes:** Follow `references/developer-brief-and-delivery.md` › Section 9 (handoff on stop, status table, per-phase models/rounds/switches, reviews with `Record`/failures, findings, validation, longest run, risk; `references/follow-up-issues.md` if deferred).
- **Antigravity only (both ways):** state whether the leader's model was stated by the user, or unknown and why (`"I do not know"`, not an offered id, listing failed/empty, or nobody could be asked); omit on Claude Code and Codex.
