# mstack

Daily-driver agent skills, packaged as a plugin marketplace that **Claude Code** and **OpenAI Codex CLI** read natively as a marketplace. **Antigravity** has no marketplace for this repository: it installs each plugin by its address, one `agy plugin install` command per plugin.

One marketplace, one canonical `SKILL.md` per skill, one manifest per host (all 30 plugins run on Claude Code, Codex CLI and Antigravity).

The repository is [`github.com/mubeda/mstack`](https://github.com/mubeda/mstack).

For offline experiments, see [the quality tools](scripts/quality/README.md) and [the reusable benchmark checks](scripts/quality/instruments/README.md). Both run from a source checkout.

## What's inside

### Skills you use

#### Think

| Skill | What it does |
|---|---|
| [`mstack-auto`](./plugins/mstack-auto) | Router: hand it any prompt ("use mstack for this") and it starts the one mstack skill that fits, or hands uncovered jobs to `mstack-find-skills`. |
| [`mstack-brainstorm`](./plugins/mstack-brainstorm) | Turn an unformed idea into an approved design brief through open questions, numbered rounds and whole-shape approaches; hands off to `mstack-write-specs`. |
| [`mstack-sharpen-prompt`](./plugins/mstack-sharpen-prompt) | Reframe and sharpen rough prompts offline before sending them to an AI, returning one ready-to-send prompt without executing the task. |
| [`mstack-explain-me-better`](./plugins/mstack-explain-me-better) | Explain AI answers and reports in plain everyday language, dropping nothing that matters, with optional `archify` diagrams. |
| [`mstack-chief-of-staff`](./plugins/mstack-chief-of-staff) | Own a multi-session goal (release, backlog, project) with a wiki of dated claims and commit links, delegating through the other mstack skills. |
| [`mstack-learn`](./plugins/mstack-learn) | Inspect, export, correct, disable, and delete records in one authorized private local lesson store outside Git (schema v1), plus independently opt-in verified project lesson capture (including `capture-proof`), bounded read-only project lesson retrieval (off by default, 0 to 5 active lessons within 1,500 UTF-8 bytes), direct reassessment (`mark-stale`), renewed-evidence reverification (`reverify-lesson`, inactive until separate activation), supplied local event counting (`summary`), and direct-only verified failure classification (`classify`) with explicit consent binding and no cross-project transfer. |

#### Plan

| Skill | What it does |
|---|---|
| [`mstack-write-specs`](./plugins/mstack-write-specs) | Interview until every decision is settled, then write an approved, testable EARS specification with scenarios and an independent read. |
| [`mstack-plan`](./plugins/mstack-plan) | Turn an approved spec into a reviewed, test-first implementation plan with phases, red-green tasks, skill assignments, `progress.md` and `execute-plan.md`. |
| [`mstack-backlog-triage`](./plugins/mstack-backlog-triage) | Read open tracker issues in full, check duplicates, classify with evidence, and sort into now, next and defer in a table `mstack-build` accepts. |
| [`mstack-handoff`](./plugins/mstack-handoff) | Write one resumable handoff file (branch, HEAD, gates, decisions, next commands) so a fresh session continues long work cleanly. |

#### Build

| Skill | What it does |
|---|---|
| [`mstack-build`](./plugins/mstack-build) | Deliver a plan folder, a list of issues, or one larger task on Claude Code, Codex or Antigravity: asks who writes the code (this session in isolated worktree lanes or Single mode, or another vendor phase by phase while you brief, validate, review and commit only the accepted tree), tracks live status, and opens one PR with serialized CI. |
| [`mstack-web-ui`](./plugins/mstack-web-ui) | Build and review web interfaces, modern web platform features (Baseline fallbacks, CWV, client security, Passkeys, PWA, Built-in AI, WebMCP, Wasm) and MV3 Chrome extensions from text alone. |
| [`mstack-skill-creator`](./plugins/mstack-skill-creator) | Create or improve portable agent skills (Claude Code, Codex, Antigravity, OpenCode, Cursor) with static checks, benchmarks, opt-in proposal-only regression case checks, plugin packaging and cross-vendor review. |

#### Review

| Skill | What it does |
|---|---|
| [`mstack-code-review`](./plugins/mstack-code-review) | Run independent, read-only code reviews by up to three vendors you pick (`claude`, `codex`, `antigravity`) over uncommitted changes, a branch, a PR or named files (general by default, with optional per-run specialized focus areas), merging findings and handing chosen fixes to `mstack-receive-review`. |
| [`mstack-verify`](./plugins/mstack-verify) | Check finished work against what was asked: run the real checks or the feature itself and report each criterion as `PASS`, `ISSUES` or `BLOCKED` with the evidence. It never edits, fixes or commits. |
| [`mstack-benchmark`](./plugins/mstack-benchmark) | Score supplied code-review findings deterministically without launching reviewers or storing history, run opt-in matched review benchmarks (offline replay or authorized live runs), run opt-in offline matched acceptance (4C), profile (5E), lesson-retrieval (6D), correction or simplification (7C/7D), or preference (8F) comparisons, and manage private local benchmark history. |

#### Fix

| Skill | What it does |
|---|---|
| [`mstack-diagnose`](./plugins/mstack-diagnose) | Find and prove the root cause of a crash, bug, regression, flaky failure, slowdown, hang or leak with graded evidence and a regression test before fixing. |
| [`mstack-resolve-merge-conflicts`](./plugins/mstack-resolve-merge-conflicts) | Resolve Git merge, rebase, cherry-pick, stash-pop and staged marker conflicts using a read-only local context extractor, verifying zero markers before asking to commit or continue. |
| [`mstack-write-issue`](./plugins/mstack-write-issue) | Search open and closed issues for duplicates, redact identifying values, draft well-formed tracker issues or comments, and post only after explicit approval. |

#### Product work

| Skill | What it does |
|---|---|
| [`mstack-product-plan`](./plugins/mstack-product-plan) | Interview about a whole product initiative and produce ordered now/next/later epics with measurable outcomes and no code steps (also works in Claude and ChatGPT desktop apps, untested). |
| [`mstack-epic`](./plugins/mstack-epic) | Detail one epic into scope, plain acceptance statements, fixed limits and open questions for `mstack-write-specs` (also works in desktop apps, untested). |
| [`mstack-evidence`](./plugins/mstack-evidence) | Turn customer feedback (tickets, interviews, surveys) into script-verified problem counts and exact quotes without sending data to another vendor. |
| [`mstack-decisions`](./plugins/mstack-decisions) | Extract decisions, deciders, open points and action items from meeting notes or transcripts with script-verified quotes and no cross-vendor sharing. |
| [`mstack-anonymize`](./plugins/mstack-anonymize) | Replace identifying values (emails, IPs, names, mentions, hosts, phones, credentials, custom terms) locally with a Node.js script before sharing files or text with a model or other people, with opt-in local PDF/image text extraction (`--extract`), deterministic post-check (`--check`), repeatable `--terms`, and cross-run HMAC placeholder state (`--placeholder-state`). No framework benefit was measured for these options. |

### Helpers the skills call

| Skill | What it does |
|---|---|
| [`mstack-setup`](./plugins/mstack-setup) | Check and install what the mstack skills need at user scope on Linux, macOS and Windows (`codegraph`, `ponytail`, other vendor CLIs, all mstack skills) from one list after one yes, and report removal commands for any replaced workflows still installed. |
| [`mstack-vendors`](./plugins/mstack-vendors) | Report which vendor (`claude`, `codex`, `antigravity`) can review code, review a plan or write code from this session, how each review is recorded, and the exact command and steps to run it. |
| [`mstack-best-model-for`](./plugins/mstack-best-model-for) | Pick the model and effort for a task, subagent, lane or reviewer across Claude, Codex and Antigravity from one dated table. |
| [`mstack-receive-review`](./plugins/mstack-receive-review) | Process any code review as claims to verify against the code, fix verified findings test-first, reject false ones with evidence, and log every outcome with a drafted reply. |
| [`mstack-find-skills`](./plugins/mstack-find-skills) | Score installed skills per task first, vet public candidates on skills.sh for gaps only, and install only after explicit user choices. |
| [`mstack-research`](./plugins/mstack-research) | Answer questions outside the repository from official docs, source code, changelogs and advisories starting from lockfile versions, with restricted readers in Claude Code and Antigravity. |

### How the skills work together

Every plugin installs on its own, and the skills chain cleanly: `mstack-backlog-triage` sorts issues, `mstack-brainstorm` produces an approved design brief, `mstack-write-specs` writes an approved spec, `mstack-plan` builds a reviewed plan folder (`plan.md`, `progress.md`, `execute-plan.md`), and `mstack-build` executes that folder while recording `Executor: mstack-build` and `Code writer: <vendor>` in `progress.md` so work can resume or switch cleanly. `mstack-plan` and `mstack-build` ship identical copies of `plan-format.md`; `mstack-plan`, `mstack-write-specs`, `mstack-diagnose`, `mstack-backlog-triage` and `mstack-build` ship identical copies of `codegraph.md` to refresh a [codegraph](https://github.com/colbymchenry/codegraph) index when installed.

One client is enough: mstack works with a single host installed. When another vendor's client is not installed or signed in, `mstack-plan`, `mstack-skill-creator`, and `mstack-build` (when this session writes) warn you and run a fresh same-vendor fallback review. In `mstack-build` when another vendor writes, your own leader review always runs and an optional second reviewer failing never triggers a fallback review. Reviews processed by `mstack-receive-review` record one of five values: `cross-vendor`, `same-vendor`, `writer unknown`, `reviewer unknown`, or `-` (human).

For GitLab.com or self-managed GitLab, install [glab](https://gitlab.com/gitlab-org/cli) and sign in to the project host. For example, ask `mstack-code-review` to review merge request !12 or `mstack-backlog-triage` to sort open issues. The skills use the full group and project path from the remote. If the service behind a custom host is unclear, identify it explicitly. `mstack-setup` reports `glab` as optional. See [tracker selection and GitLab commands](plugins/mstack-backlog-triage/skills/mstack-backlog-triage/references/forge.md).

`mstack-build` requires `mstack-find-skills`, `mstack-best-model-for`, `mstack-receive-review`, `mstack-research`, `mstack-vendors`, `node` and `git`, plus `ponytail` and `mstack-diagnose` on whichever side writes the code (`gh` for GitHub issues/PRs, `glab` for GitLab issues/MRs, `ui-ux-pro-max` and Python 3 for web UI work, with a warning only in Antigravity where `ui-ux-pro-max` has no install). Claude (`claude -p`) and Antigravity (`agy -p`) developers run in a no-remote copy of the repository; a Codex developer runs in your checkout (`codex exec` or the [OpenAI Codex plugin for Claude Code](https://github.com/openai/codex-plugin-cc)).

To score supplied reviews with the installed `mstack-benchmark` skill without launching any reviewer, send a prompt such as:

```text
Use mstack-benchmark to score the packaged example examples/reviews.json against 01-boundary-conditions and return the Markdown report.
```

### Optional software factory integration

An approved plan or a ready issue can go to `mstack-build` directly. A runner may request a **factory build result** and obtain a **factory verification result** from a separate `mstack-verify` run on the same candidate. Each result ends in one compact JSON line. This option leaves ordinary replies unchanged. Unattended mode requires its own [explicit request](#build-runs-in-which-nobody-can-answer). A board label, a result packet and a previous run grant no permissions.

| Need | Installed contract |
|---|---|
| Inspect a job's host, provider restrictions and available fallbacks before sharing work | [Preflight](plugins/mstack-build/skills/mstack-build/references/factory-preflight.md) |
| Select focused checks and confirm separate downstream builds | [Component impact](plugins/mstack-build/skills/mstack-build/references/factory-impact.md) |
| Recover after a job stops between a write and its receipt | [Reconciliation](plugins/mstack-build/skills/mstack-build/references/factory-recover.md) |
| Distinguish a delivered branch, an opened request, unfinished work and no work | [Build result](plugins/mstack-build/skills/mstack-build/references/factory.md#reporting) |
| Verify criteria and prepare an approved subset of evidence for a person | [Verification and evidence](plugins/mstack-verify/skills/mstack-verify/references/factory.md) |
| Hold a candidate for missing, unresolved or stale checks, reviewers and approvals | [Delivery gate](plugins/mstack-build/skills/mstack-build/references/factory.md#delivery-gate) |

Try `node scripts/factory-demo.mjs` from a source checkout. It runs a synthetic job locally, without any vendor session or tracker. The example keeps a human layout check visible as `BLOCKED` and returns `Not verified`. Its explicit policy allows the person to inspect that layout. A missing test tool, failed criterion or stale review holds the candidate.

The [runner integration guide](docs/factory.md) shows how to collect the inputs and interpret the results, with rollback instructions. Keep board transitions, identities, publication, merge and release controls in the trusted runner. The helpers take supplied facts and make no external changes.

### Specification scenario identities and rollback

New specifications written with `mstack-write-specs` use `Scenario format: v1`, a positive integer `Revision:`, permanent scenario IDs (`#### Scenario: R1-S1 <name>`), and a required `## Scenario history v1` section (`### Highest issued` and immutable `### Retired scenarios` tables). Renaming or reordering a scenario without changing its behavior or owning requirement preserves its ID. Splits, moves across requirements, merges, and replacements retire the predecessor ID and mint a new ID. Legacy specifications without `Scenario format: v1` stay supported on their original path with no compulsory edits; voluntary upgrades keep all preexisting IDs and require fresh approval without widening approved scope.

From your project root, validate a complete specification snapshot or revision transition read-only with the script in the installed `mstack-write-specs` skill folder (Node.js built-ins only):

```bash
node <skill-folder>/scripts/check-scenario-ids.mjs docs/specs/reset-rev2.md docs/specs/reset-rev1.md
```

Pass one file to validate a single snapshot (`unchecked transition` for `v1`, or `legacy` for an unmarked legacy spec without IDs). Two-file transition checks require exactly one `Status: Approved` header on `<previous.md>` (while `<current.md>` may remain `Draft`). Pass `--legacy` before `<current.md>` only for an unversioned legacy file (`<previous.md>` during a voluntary upgrade, or `<current.md>` when checking one file; upgrading from a legacy file with `ADDED`/`MODIFIED`/`REMOVED` grouping headings prints `unchecked transition`). To roll back new scenario-ID assignment, apply a new reverting commit with a forward version bump across all three manifests, both marketplace registries, and `metadata.version` so existing installs upgrade cleanly while preserving every existing scenario ID, retired number, and `## Scenario history v1` ledger intact.

### Plan scenario coverage and rollback

Plans created from a `Scenario format: v1` specification use `Scenario coverage: v1` (header in `plan.md`), `Scenario coverage required: v1` (standalone sentinel in `execute-plan.md`), `## Scenario exclusions` in `plan.md` (with `| ID | Date | Reason | Approval |` linked to a unique `- P<n>. User approved exclusion of <ID> on <YYYY-MM-DD>.` entry in `## Decisions`), and exactly one `- Scenarios:` metadata line per task (`- Scenarios: R1-S1, R1-S2` or `- Scenarios: none (support)`). Dropped (`dropped: <reason>`, definition retained) and removed (`removed: <reason>`, row retained) tasks never count toward coverage and never unblock dependent tasks.

From your project root, check a plan folder read-only using the script shipped in any installed `mstack-plan`, `mstack-build`, or `mstack-verify` skill folder (Node.js built-ins only):

```bash
node <skill-folder>/scripts/scenario-coverage.mjs [--planning] <plan-folder>
```

Pass `--planning` during planning checks (`check-plan.mjs` runs it automatically); omit `--planning` during execution. Unmarked plans with none of the four anchored signals stay on the legacy execution path (`mode: "legacy"`, exit 0) with Closed tasks, approvals, writers, and costs preserved. Executors offer a voluntary legacy upgrade once after existing intake, approval, and hash gates; declining appends `- YYYY-MM-DD HH:MM Scenario upgrade declined.` once to `progress.md` › `## Log` and skips repeat offers on resume. A stale `spec.md` sha256 blocks `Scenario coverage: v1` plans pending re-plan and fresh re-approval, while unmarked legacy plans keep the existing choice unchanged.

To roll back scenario-coverage support, land a reverting commit with forward version bumps across all nine `mstack-plan`, `mstack-build`, and `mstack-verify` manifests, both marketplace registries, and `metadata.version`. Rollback readers must refuse `Scenario coverage: v1` plans explicitly rather than downgrading them to legacy, while keeping existing scenario mappings, exclusions, and legacy plan validation intact.

### Scenario verdicts, fresh verification and rollback

`mstack-verify` and `mstack-build` ship identical copies of `references/scenario-evidence.md` and `scripts/scenario-summary.mjs` (Node.js built-ins only, read-only, zero writes) alongside `scripts/scenario-coverage.mjs`.

1. **Pre-screening legacy versus scenario-aware plans.** After confirming the plan folder and `plan.md` exist (the missing-source guard runs first), run the probe from your project root before reading coverage:

   ```bash
   node <skill-folder>/scripts/scenario-summary.mjs --probe <plan-folder>
   ```

   Definitively unmarked plans with none of the four anchored signals, readable `plan.md`, `progress.md`, and listed phase files, and no unclosed fences print `legacy` (exit 0), even without `spec.md` or `execute-plan.md`, keeping legacy `Done when` verification and handover unchanged. Any anchored signal prints `aware` (exit 0) and requires the full supported plan. Missing or unreadable remaining files or unclosed fences print `unreadable` (exit 1), keep readable task checks intact, record explicit `BLOCKED` items, and never downgrade to `Verified`.

2. **Separate delivery counts and fresh verdicts.** For scenario-aware plans, `mstack-verify` appends fresh scenario rows beside task `Done when` rows and supplemental user criteria, while `mstack-build` runs fresh post-integration scenario checks on integrated `HEAD` before final review (never reusing pre-integration passes and never calling `mstack-verify` or claiming standalone verification). Delivery counts (`planned` and `implemented`, where `implemented` requires every retained mapped task to be `Closed` with its logged hex commit or range terminal endpoint resolved via `git rev-parse --disambiguate=<hex>` filtered to commits (`git cat-file -t`) to exactly one full commit hash starting case-insensitively with `<hex>` (zero or multiple matches count as unresolved) and verified via `git merge-base --is-ancestor <commit> HEAD`; unresolved or missing commit history is omitted and reported as unavailable delivery evidence rather than bare `0 implemented`) stay separate from fresh `PASS`, `ISSUES`, and `BLOCKED` verdicts and manually verified approved `exclusions`. Aggregate deterministically on stdin from the repository root:

   ```bash
   node <skill-folder>/scripts/scenario-summary.mjs < input.json
   ```

   Exit `0` reports a complete summary (even when `ISSUES` or `BLOCKED` appear), exit `1` reports a coverage or evidence gap with every missing or unassigned ID in `ids.missing` and `ids.blocked` (never `Verified`), and exit `2` rejects invalid JSON, unknown versions, stale or duplicate IDs, or extra keys with empty stdout. Direct standalone `Scenario format: v1` specifications without a plan folder run applicable scenarios with delivery counts labeled unavailable (`integratedTasks: null`), no approved plan exclusions, and an explicit note that retired IDs were not machine-checked.

3. **Rollback.** To roll back scenario-verdict reporting, land a reverting commit with forward version bumps across all nine `mstack-verify`, `mstack-build`, and `mstack-plan` manifests, both marketplace registries, and `metadata.version`. Rollback restores legacy task reporting, preserves existing plan and progress history, and explicitly withholds scenario verdicts rather than implying scenario coverage.

### Independent acceptance case design, evaluation (experimental) and rollback

`mstack-build` includes optional, experimental independent acceptance case design (`references/acceptance-design.md` and stdin-only `scripts/acceptance-design.mjs`, Node.js built-ins only) and separate opt-in acceptance evaluation (`references/acceptance-evaluation.md` and stdin-only `scripts/acceptance-evaluation.mjs`, Node.js built-ins only). The default delivery workflow stays unchanged, no measured gain is claimed, and live host trials remain `BLOCKED` until separately authorized.

1. **Explicit per-run opt-in and costs.** Enable acceptance case design only by explicitly requesting it in your prompt for that single `mstack-build` run, and opt into evaluation separately within enabled independent acceptance (design-only runs perform no evaluation, with no automatic rollout and no paid handoff). Disabled runs ask no extra questions and leave unrelated settings and legacy plans unchanged. Only approved `Scenario coverage: v1` plans backed by an approved `Scenario format: v1` specification with a valid hash and passing `scripts/scenario-coverage.mjs` are eligible; unsupported inputs (legacy plans, standalone tasks, tracker issues, missing scenario IDs, zero eligible scenarios, or packet limit overflows) report `BLOCKED` with affected IDs and reasons. Every designer session, replacement designer session, or fix round requires explicit user cost approval before execution.
2. **Manual designer handoff.** On all hosts, handoff is manual only (no automatic designer job, no external client command, and no reviewer reuse). Before any transfer, the coordinator asks once for recipient, cost approval, private unshared scratch storage outside the checkout and developer copies, and deletion at the end of the run, and requires user attestation that the designer runs in a fresh isolated session outside the project with no access to the repository, plan, prior conversation, implementation, or developer tests. Unknown or instruction-only isolation is rejected. When only the developer session is available, acceptance design stays `BLOCKED` with no developer-test fallback. Paste the coordinator's validated envelope and digest into a fresh session invoking `mstack-build` in direct designer-only mode, then return the designer's JSON result for validation via `scripts/acceptance-design.mjs return`.
3. **Private first-submission evaluation, disputes, and confidentiality limits.** When evaluation is explicitly enabled, fix the public output rendering procedure at 4A intake before viewing designer output, export a disposable exact copy of each scenario's first combined candidate under private scratch outside every checkout and developer copy, and evaluate authorized public interfaces in isolation after candidate snapshot and reviewer launch before fix feedback. Compare observations deterministically via stdin:

   ```bash
   node <skill-folder>/scripts/acceptance-evaluation.mjs < eval.json
   ```

   Format-only differences that satisfy approved behavior are recorded as semantic equivalence (never `ISSUES` or revealed); invented obligations (such as unstated sorting) are rejected without changing scope (`BLOCKED` pending an independent one-ID replacement recombined under the original request digest); genuine ambiguities go to the user (`BLOCKED`). Valid failures are revealed ONLY after evaluation through the sole exception of an authorized private ephemeral vendor round-2 fix brief or lane fix message (requiring user approval for unavoidable transcript visibility, blocking if no private channel exists, withholding passing pairs, and keeping raw cases out of Git, vendor review records, and durable logs). Single mode (or any self-writing coordinator) cannot withhold cases from itself and reports `first-submission independence not established`. Always treat user-asserted isolation as unverifiable, same-vendor independence as weaker than cross-vendor independence, and one case per approved scenario ID as a v1 limit.
4. **Invalidation, standalone verification (`mstack-verify` `0.1.2`), and resume.** Enabled evaluation appends a non-sensitive `Acceptance evaluation v1` line under `progress.md` › `## Log` only at authorized writes (older `Acceptance design` markers alone do not activate evaluation; unrecognized `Acceptance evaluation` lines fail closed as unresolved requirements). Any change, missing data, or uncertainty across `spec`, `source`, `tests`, or `environment` SHA-256 fingerprints invalidates all scenario IDs together and requires fresh reruns (including after integration). Resuming a run supersedes prior `PASS` markers and requires fresh reauthorization. Private scratch is deleted at end of run and never retained automatically. Standalone `mstack-verify` `0.1.2` checks `Acceptance evaluation v1` markers read-only without loading `mstack-build` or reading build scratch, validates any separately authorized user-named private file outside the project via its byte-identical local `scripts/acceptance-design.mjs return`, marks missing/stale/disputed/discarded pairs `BLOCKED` (overall `Not verified` unless `ISSUES`), and reports `first-submission independence not established`. Earlier `mstack-verify` `0.1.1` and prior releases ignore the new `Acceptance evaluation v1` marker, so upgrade to `0.1.2` before relying on standalone verification of required acceptance evaluation.
5. **Rollback.** Stop opting into acceptance design and evaluation on future runs, delete any remaining private scratch cases, and leave all unmet or unresolved required evaluations reported as `BLOCKED` (invalidating affected verdicts while retaining original obligations and history). To withdraw the feature from code, revert the `mstack-build` and `mstack-verify` changes and bump `mstack-build`, `mstack-verify`, and marketplace `metadata.version` forward across all manifests and both registries while keeping existing plans, approvals, and mandatory checks intact.

For a repository-only regression check, run `node plugins/mstack-build/tests/fixtures/acceptance-volume.mjs` from the checkout root. It runs three original checks on each synthetic submission, then adds three checks chosen with the original examples visible or three chosen without seeing them. Both six-check suites use the same faults and grading rules. Inspect `decision.lost` for critical faults missed by the blind suite, even when it improves on the three-check baseline. This fixed panel starts no clients and cannot establish rollout eligibility.

### Execution profile advice (opt-in) and rollback

`mstack-plan` and `mstack-build` ship byte-identical copies of `references/risk-recommendation.md` and stdin-only `scripts/risk-recommendation.mjs` (Node.js built-ins only, zero persistent state, zero extra reviewer dispatch) to explain per-task risk, recommended execution profile (`Express`, `Standard`, `Rigorous`, or `Critical`), layout (`Workflow` or `Single`), review, and verification on explicit request. This capability is opt-in and advisory only with no performance or rollout claims, defaults remain unchanged, and interactive host trials remain `BLOCKED` until separately authorized.

1. **Explicit per-request opt-in and routing.** Ask explicitly for execution profile advice in your prompt; it is never inferred from repository files, saved plans, stale recommendations, prior approvals, or quoted text. Through `mstack-auto`, standalone execution-profile advice routes directly to `mstack-plan` with no automatic next-in-chain step, while mixed requests (advice alongside delivery, planning, review, or diagnosis) stay on that job's skill with any named writer passed unchanged. Standalone advice-only requests use only inline prompt evidence and stop after answering without preflight, workspace inspection, questions, plan writes, or build actions; if a prompt names only a file, issue, or folder without describing tasks inline, the skill replies in one line that inline task descriptions are needed and stops.

   Standalone advice-only example:

   ```text
   Give execution profile advice only (do not plan or edit files) for this task: a one-line persistent data change updates a shared currency column default read and written by both billing and ledger services, where rollback needs manual reconciliation and a bad write can corrupt posted invoices.
   ```

   Advice alongside delivery example (writer and existing approvals stay unchanged):

   ```text
   Have codex deliver docs/plans/billing-migration/ and also include opt-in execution profile advice for the remaining tasks before starting.
   ```

   Direct local helper invocation from any working directory (quoted script path, stdin only, zero files written):

   ```bash
   printf '{"version":1,"disjoint":false,"factors":{"ambiguity":"low","components":"elevated","dependencies":"low","reversibility":"high","consequences":"high","coverage":"elevated","persistence":"high","compatibility":"elevated","concurrency":"low","distributed":"high"}}\n' | node "<skill-folder>/scripts/risk-recommendation.mjs"
   ```

2. **Missing helper fallback and opt-out.** If `scripts/risk-recommendation.mjs` is missing, unreadable, or fails, the skill prints one plain line stating that profile advice is unavailable and never fabricates advice (stopping for advice-only requests, or continuing normal planning or delivery unchanged). To opt out, omit any request for execution profile advice; the disabled default leaves unrelated toggles, writers, models, approvals, and plan formats untouched.
3. **Rollback.** Stop requesting execution profile advice on future runs; there is no saved state or setting to migrate or delete. To withdraw the code, revert the `mstack-plan`, `mstack-build`, and `mstack-auto` changes and bump those three plugins and marketplace `metadata.version` forward across all manifests and both registries while keeping existing plans, approvals, and defaults intact.

### Opt-in delivery profiles, escalation and rollback

`mstack-build` supports explicit per-run opt-in execution of `Express`, `Standard`, `Rigorous`, and `Critical` delivery profiles (per task or via an explicit default) and independent optional resource limits (`references/profile-execution.md`, `references/strict-profiles.md`, `references/budgets.md`, local `scripts/profile-policy.mjs`, local `scripts/budget.mjs`, and byte-identical local mirror `scripts/specialize.mjs`, Node.js built-ins only) while leaving default delivery unchanged. There is no performance or measured gain claim, no default promotion (defaults stay unchanged), no new local data store, and live host trials remain `BLOCKED` until separately authorized.

1. **Explicit opt-in, per-task profiles, risk inputs, escalation, and routing.** Request `Express`, `Standard`, `Rigorous`, or `Critical` explicitly for named tasks or via an explicit default on current delivery work, and set optional resource limits independently (`mstack-auto` keeps its existing `mstack-build` delivery row with no new routing). Use local `scripts/budget.mjs select <ids> <default> <choices>` to resolve per-task selections deterministically against pinned item IDs (named choices take precedence over an explicit default before starting subject to binding floors, identical choices coalesce, unknown or conflicting choices pause, and unmatched tasks stay ordinary unless touched by a shared change requiring floor propagation and explicit authority expansion). Risk is assessed fresh per matched task using local `scripts/risk-recommendation.mjs`: the 5A helper remains advisory and optional when used for execution profile advice, whereas explicit profile execution invokes it directly for gate inputs without implicitly activating advice (and fails closed if the helper is missing or fails). New risk, shared dependencies, repeated criterion failures with an intervening fix, or reopened review findings escalate affected task floors without automatic decreases, propagate higher floors across changed shared dependencies to a fixed point, invalidate affected evidence on both sides, pause affected work for explicit approval before dispatch or spending, enforce the combined maximum applicable floor at integration so ordinary or lower-profile work never erases a stricter check, and continue unaffected work.

   Express delivery example (baseline and mandatory checks plus all normal writer, mode, and reviewer approvals still apply):

   ```text
   Use mstack-build with the Express profile to deliver this isolated typo fix and focused test. Ask before any reviewer or commit.
   ```

   To avoid optional recaps, ask “Use Express with a compact handoff for this one typo fix.” After the usual risk, approval and budget checks, the coordinator can omit a repeated copy of the same ticket text **within one prompt**. Required sections stay intact, including repeated commands when the template calls for them. Each independent reviewer still gets the full criteria, approval state, cleared diff and current evidence. Omit the request to use the ordinary format.

   Standard delivery example with explicit optional checks (each check still requires its real prerequisites and separate approvals before running):

   ```text
   Use mstack-build with the Standard profile on docs/plans/demo-feature/ and enable optional specialized review if two approved eligible reviewers are available. Ask for all reviewer and model approvals before spending.
   ```

   Rigorous or Critical delivery example (enforces approved spec, plan, specialized review, broader regression, and failure/recovery verification; keeps independent acceptance opt-in):

   ```text
   Use mstack-build with the Rigorous profile on docs/plans/ledger-change/. Pause and ask before any escalation cost or extra reviewer.
   ```

   Mixed per-task profile and resource-limit example (independent limits pause cleanly on exhaustion or unavailable meters and queue ready tasks in FIFO order on capacity `WAIT`):

   ```text
   Use mstack-build on docs/plans/demo-feature/ with Express for 1.1, Rigorous for 1.2, an agent concurrency cap of 2, and a correction-round cap of 2 per item. Pause before any unavailable meter or approval.
   ```

   Direct local policy and budget evaluator CLIs from any working directory (preserved nine-argument v1 API, 14-argument `v2` floor/strict-obligation evaluator, `resume-v2 <sha1|sha256>`, and `budget.mjs` `decide`, `stdin`, `select`, `dispatch`, and `resume-v3 <sha1|sha256>`; zero files written, zero client dispatch):

   ```bash
   node "<skill-folder>/scripts/profile-policy.mjs" Standard Standard no cleared ready ready gap off clear
   node "<skill-folder>/scripts/profile-policy.mjs" v2 Express Express Express Rigorous change cleared ready ready ready off ready ready ready
   node "<skill-folder>/scripts/profile-policy.mjs" resume-v2 sha1 < progress.md
   node "<skill-folder>/scripts/budget.mjs" decide 2:2:0:1 off off off off off
   node "<skill-folder>/scripts/budget.mjs" select 1.1,1.2,1.3 Standard 1.1:Express,1.2:Rigorous
   node "<skill-folder>/scripts/budget.mjs" resume-v3 sha1 < progress.md
   ```

2. **Prerequisites, strict obligations, gaps, resource limits, and authority.** All profiles retain `inspection`, `criteria`, `focused-tests`, `independent-review`, and `mandatory` rules. `Express` focuses inspection, reuses current evidence and settled choices, batches independent questions, and shortens reporting without dropping required checks or approvals. `Standard` honors selected `spec`, `plan`, optional `specialization` (via local `scripts/specialize.mjs` across existing approved eligible reviewers without adding unapproved or paid reviewers), and 4A/4B `acceptance` only when verified prerequisites and separate consents hold. `Rigorous` and `Critical` require approved current `spec` and `plan`, isolated `specialization` across at least two approved eligible reviewers (a single general review cannot satisfy strict specialization; when only one eligible reviewer is available, the coordinator discloses the gap, offers authorizing an additional eligible reviewer after separate cost and availability approval, or waits blocked), broader `regression`, failure and `recovery` verification beyond focused tests, and `interaction` checks with combined risk at integration whenever shared dependencies apply. `Rigorous` recommends independent `acceptance`; `Critical` requires it when explicitly enabled and available and reports the `acceptance` gap without turning it on when disabled. Optional `specialization` fallback to disclosed general review applies only on `Express` or `Standard`; unmet required checks, unpaid or unauthorized reviewers, or missing current evidence block (`BLOCKED`). Optional resource limits independently gate `agents` (run-wide concurrent agents and nested child calls excluding the coordinator), `reviews` and `corrections` (independent per item per run, with `integration` tracked separately), `elapsed` (nonoverlapping active UTC wall milliseconds via `node -p 'Date.now()'`), `tokens` (attributable integer tokens), and `cost` (integer millionths of one declared currency). Assume no automatic host meters: missing meters, missing forecasts, clock skew, or uncertainty return `PAUSE` without inventing zero, inferring subscription pricing, or hard-killing running agents, while `agents` capacity returns `WAIT` to preserve FIFO queue position. `FIT` never grants authority, proves a test passed, or declares completion.

3. **Resume, privacy, older readers, and rollback.** Newly enabled profile runs append `Profile execution v2` markers (including criterion ordinal, monotonic event sequence, binding floor, failure counter, sorted outstanding/gap codes, pause state, verified candidate Git tree ID, and exact prefix byte-length/SHA-256 from the unique standalone `## Log` line inclusive, the first marker byte of the contiguous marker block inside unique `## State` in a `# Handoff:` document, or offset `0` for headerless handoffs on `outcome=passed`) under `progress.md` › `## Log` at authorized writes (or carry identical fields in one contiguous block under unique `## State` of an existing `# Handoff:` file or in a headerless incomplete-stop handoff when writes are not authorized or on non-plan work), while known `Profile execution v1` history remains readable and carries forward without deriving a permissive prior floor. Budgeted runs append public-safe single-line `Profile execution v3` snapshots (consecutive `seq`, `epoch`, `change`, sorted `limits`, FIFO `queue` and `active` job lists, per-item `counts`, `status`, `reason`, and `next`, with raw monetary, time, and token amounts kept strictly private in an authorized local untracked handoff or directly with the user and never in tracked logs) verified alongside v1/v2 proof prefixes by `scripts/budget.mjs resume-v3 <sha1|sha256>`. Resume requires fresh explicit opt-in to run a profile and fresh authority (logs never grant permission or imply passing tests), and retains every outstanding requirement even when profiles are disabled. `Profile execution v2` markers require a v2-aware `mstack-build` (`mstack-build` `0.1.8` blocks `v2` markers), and `Profile execution v3` markers require a v3-aware `mstack-build` (`mstack-build` `0.1.9` and public `resume-v2` block `v3` markers as unknown); older readers and inline takeover (`execute-plan.md`) as well as `mstack-verify` do not enforce profile or budget obligations, so never use earlier readers, inline takeover, or `mstack-verify` to resume or certify a strict or budgeted run. Current start files block inline recovery on profile markers. For older plans, authorize adding the profile resume guard before recording markers or resuming marked work. To roll back, pause affected work, drain in-flight agents safely without hard-killing them, preserve strict obligations, budget counters, and history, and resume only with a compatible marker-aware `mstack-build`, or revert `mstack-build` with forward version bumps across all three manifests, both marketplace registries, and `metadata.version` while keeping existing plans, approvals, and defaults intact.

### Build workspace checks, recovery and rollback

`mstack-build` ships a self-contained, read-only local checkout diagnostic (`scripts/workspace-check.mjs` and `references/workspace-check.md`, Node.js built-ins and local Git only, zero network calls or external packages) inside the skill folder for both plugin and standalone skills CLI installs, requiring no second vendor client.

1. **Fresh start and resumed plans.** Standalone invocation is optional; on both plan writer paths (session writes in Single or Workflow lanes, and another vendor writing in checkout or copy mode), `mstack-build` runs `scripts/workspace-check.mjs` as the first action of intake after all read-only §0 early exits (Draft, stale spec, missing scenario coverage, or no-work plans never probe the checkout).
   - **Fresh start (no recorded `Branch:`):** verifies `Base:` from `plan.md` first (resolving any legacy descriptive `Base:` to a trusted short branch name before calling the CLI). Permission to create a destination branch (such as `plan/<slug>`) never counts as already being on that branch; mutating repository pre-work and ignore-file edits wait until commit/branch authority and early stops are settled on plans (while non-plan work keeps ordinary repository pre-work unchanged), so denial leaves the checkout untouched. The destination branch is created once after approval and the verified starting-ref guard—preserving the verified starting `HEAD` SHA and tree—while keeping exact `<base>` for final comparison.
   - **Resumed plan (`Branch:` recorded in `progress.md`):** the recorded `Branch:` governs resume even without `Closed` tasks. Starting from `Base:` stops with `wrong_branch`, and a recorded branch checked out in another worktree stops with `branch_occupied` rather than pruning or removing it. Unintegrated `Closed` commits (including `<first>^..<last>` ranges) and linear lane integration commits (`<lane base>..<lane HEAD>` enumerated from the lane's authorized `<lane base>`) are guarded and picked one commit at a time—skipping already-integrated commits on resume—against an expected tree precomputed in an isolated `GIT_INDEX_FILE` temporary scratch index (never using the checkout's actual worktree index) before rebinding. Any conflict or manually resolved rebase/merge stops without implicit rebinding until affected tests and fresh review accept the resolved tree.
   - **Private baseline, strict response validation, and drift guards:** a positive `match` grants no edit, branch, or dispatch authority and continues through existing clean-start, approval, untracked-exclusion, and phase-record checks. Callers require empty `stderr`, exact response key set (`status`, `reason`, `next`, `counts`), exact `counts` key set (`tracked`, `untracked`, `stashes`, `worktrees` on exits `0`/`1`, or `counts: null` on exit `2`), and exact fixed `(status, reason, next)` pairs. Before setup or dispatch, `mstack-build` pins the canonical root and current commit SHA in private run-local memory only (never persisted in `progress.md`), rechecks before setup, launch, lane pre-review commit (lane-local source separate from integration tuple), each resume or lane-integration cherry-pick, copy `apply`, merge, phase commit, and bookkeeping boundaries, and verifies canonical root, branch, approved parent(s), and exact expected/accepted tree after each approved transition before rebinding.

2. **Safe recovery for every failing class.** On any refusal, `mstack-build` stops before edits or dispatch without executing recovery automatically or echoing unknown output:

   | `reason` | `next` | Actionable safe step |
   |---|---|---|
   | `invalid_input` | `provide_valid_input` | Fix the stdin request fields, resolve an ambiguous `"this repository"` or legacy descriptive `Base:` to a trusted target, ensure the target exists, or remove credentials from an explicitly selected `origin`. |
   | `unavailable_git_state` | `open_valid_checkout` | Open a valid local Git checkout with a committed branch `HEAD` (not unborn, detached, partial clone/promisor, or active external clean/process filter) using a Git binary supporting `git worktree list --porcelain -z`, then retry. |
   | `wrong_root` | `reopen_intended_checkout` | Reopen the checkout matching the plan's canonical repository root (or supply an explicit authorized selection when intentionally resuming in a linked worktree), then rerun intake. |
   | `wrong_origin` | `confirm_origin_or_reopen_checkout` | Confirm the expected local `origin` configuration or reopen the matching checkout without running network commands or echoing credentials. |
   | `branch_occupied` | `reopen_branch_worktree` | Reopen the worktree holding the expected branch (or inspect stale linked worktree records manually); never prune or remove worktrees automatically. |
   | `wrong_branch` | `switch_or_reopen_expected_branch` | Preserve any local work, then switch to or reopen the expected branch (`Base:` on a fresh start, recorded `Branch:` on resume) and retry. |
   | `changed_head` | `reconcile_head_change` | Inspect the unexpected commit difference on the checkout and reconcile under existing plan rules before continuing. |
   | Missing helper / unreadable output | None (no trusted `next`) | Stop without echoing unknown stdout/stderr and report only: `Workspace check unavailable or helper missing; restore or reinstall mstack-build and retry without changing files.` Never fall back to another installation. |

3. **Rollback.** Ordinary routing, inline execution, standalone issues and `mstack-verify` are unchanged. No plan files need migration. An explicit factory preflight also checks directly supplied issues against an independently selected target. Older `mstack-build` releases simply lack this check. To roll back, remove the caller references in `mstack-build`'s delivery references first, then withdraw the optional `scripts/workspace-check.mjs` helper and `references/workspace-check.md` in a forward version bump across all three `mstack-build` manifests, both marketplace registries, and `metadata.version`.

### Build runs in which nobody can answer

A scheduled job or another skill can start `mstack-build` with no person behind it. Say so in the request and give the answers the run would ask for:

```text
Use mstack-build to deliver the plan folder docs/plans/<name>.
Nobody can answer questions in this run.
This session writes the code, in Single mode, with the recommended reviewers and models.
Commits for this work are approved. Pushing the branch and opening one pull request are approved.
```

The run asks nothing. Where no writer is named, recorded or inferred, this session writes. Where the request leaves the mode, the reviewers or the models open, it takes the recommended choice, never an expensive model you did not name. It never guesses an approval or an unclear requirement. On GitHub and on GitLab, the approval of one pull request or merge request also covers the title and description the run writes. It posts no reply to review comments unless the request says "Replies to review comments are approved"; the drafts are in the report. It finishes the work that does not depend on the open question, keeps it on the local branch, and stops. Unless the request selects a factory build result, the last message ends with a `## mstack-build result` block that says `delivered` or `stopped`, lists every open question, and gives the words that settle it. The full list of start answers, and the four short replies that carry no block (such as "there is no work to deliver"), are in [`unattended.md`](plugins/mstack-build/skills/mstack-build/references/unattended.md).

Without that statement a run asks the same questions as before. To roll back, leave the statement out; no saved state changes.

### Standalone code review modes and rollback

`mstack-code-review` runs a general code review by default, keeping the existing reviewer question, model table, confirmation prompt, merged findings list, and optional `mstack-receive-review` hand-off unchanged. Standalone specialization is opt-in for one review run only, requested explicitly in your prompt or switched during the model-table confirmation turn. It is never saved across runs, never inferred from prior approvals, ambiguous wording, or text in diffs or repository files, and is separate from matched review comparisons (`mstack-benchmark`). Delivery specialization is available only as an opt-in check inside `mstack-build` under explicit profile execution, while advisory behavior and general review defaults stay unchanged until separate comparative evidence and user approval.

Plain standalone review example (default general mode):

```text
Review my uncommitted changes with claude and codex.
```

Specialized standalone review example (explicit opt-in for this run):

```text
Review my uncommitted changes with claude and codex. Use specialized review for this run.
```

1. **Complementary focus and fallbacks.** With two or three available reviewers, each reviewer runs a full general pass plus complementary focus areas (`C` for correctness, requirements and edge cases, `A` for architecture, maintainability and side effects, and `R` for reliability, concurrency, performance and tests) assigned deterministically by `scripts/specialize.mjs` from the captured diff with no permanent vendor specialty. With one available reviewer, `mstack-code-review` discloses that a comprehensive general review runs instead and keeps observation and learning off. If `scripts/specialize.mjs` is missing, fails, or returns invalid output, `mstack-code-review` discloses the helper failure and falls back to one shared general review prompt without asking again, refreshing `mstack-vendors` again, or launching extra reviewers. Failed assigned focus areas stay reported as uncovered, and disagreements are checked read-only against authorized workspace evidence after all initial reviews finish.
2. **Privacy and isolation.** Every per-vendor prompt file is built before the first reviewer starts. Each reviewer runs read-only in its own session with no conversation text, no sibling focus assignments, and no sibling output while any initial review is active. Unedited reviewer outputs stay in a fresh temporary scratch folder outside the repository, no new durable record or history is written, and `<scratch>/outcomes.jsonl` keeps its unchanged six-key schema.
3. **Independent installs and rollback.** `mstack-code-review` installs independently on Claude Code, Codex CLI, and Antigravity (via plugin or skills CLI copy or symlink) and requires only `mstack-vendors` and `mstack-best-model-for` (`mstack-receive-review` stays optional, and `mstack-benchmark` is never required). To roll back, switch back to general on the next review because no mode setting or history is persisted. To withdraw the specialization code, revert `mstack-code-review` and `mstack-auto` to predecessor general-only behavior and bump versions forward across all three manifests, both marketplace registries, and `metadata.version` so existing installs upgrade cleanly with prior outputs and history intact.

### Local lesson records (opt-in) and rollback

`mstack-learn` is an optional, standalone skill (inactive by default, requiring no other mstack skill or second vendor client) that inspects, exports, corrects, disables, and deletes records inside one authorized private local lesson store outside Git (`references/records.md`, `references/capture.md`, `references/retrieval.md`, `references/outcomes.md`, `references/failure-classification.md`, and `scripts/lessons.mjs`, Node.js 18+ built-ins and Git only), supports opt-in verified project lesson capture (increment 6B, off by default, plus `capture-proof` in 6C) with explicit consent binding and separate verification and activation approvals, supports independent opt-in bounded read-only project lesson retrieval (increment 6C, off by default, returning 0 to 5 active lessons within 1,500 UTF-8 bytes), supports direct-only project reassessment (`mark-stale`), renewed-evidence reverification (`reverify-lesson`, landing on inactive `Verified`), and supplied local event counting (`summary`, increment 6D), and supports direct-only read-only verified failure classification and local action suggestions (`classify`, increment 7A). Goal history remains owned by `mstack-chief-of-staff`, optional workflow callers (`mstack-write-specs`, `mstack-plan`, `mstack-build`, `mstack-diagnose`, `mstack-code-review`, and `mstack-verify`) invoke retrieval only when installed and given a trusted user locator (`Project lessons: {"dir":"...","key":"...","root":"..."}`), and no model change or cross-project transfer occurs.

From any working directory (quoting the installed `mstack-learn` skill folder path and canonical absolute POSIX directory `<dir>` with exact mode `0700` outside any Git checkout, worktree, or bare repository):

```bash
node "<skill-folder>/scripts/lessons.mjs" check "<dir>" <project|personal|framework> <32-hex-key>
node "<skill-folder>/scripts/lessons.mjs" inspect "<dir>" <project|personal|framework> <32-hex-key>
node "<skill-folder>/scripts/lessons.mjs" export "<dir>" <project|personal|framework> <32-hex-key>
node "<skill-folder>/scripts/lessons.mjs" disable "<dir>" <project|personal|framework> <32-hex-key> <expected-digest> <id> confirm
node "<skill-folder>/scripts/lessons.mjs" delete "<dir>" <project|personal|framework> <32-hex-key> <expected-digest> <id> confirm
node "<skill-folder>/scripts/lessons.mjs" correct "<dir>" <project|personal|framework> <32-hex-key> <expected-digest> <id> confirm < edit.json
node "<skill-folder>/scripts/lessons.mjs" capture-status "<dir>" project <32-hex-key> "<canonical-project-root>"
node "<skill-folder>/scripts/lessons.mjs" capture-off-status "<dir>" project <32-hex-key>
node "<skill-folder>/scripts/lessons.mjs" capture-on "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-consent-or-none> <expected-store-or-none> confirm
node "<skill-folder>/scripts/lessons.mjs" capture-off "<dir>" project <32-hex-key> <expected-consent> confirm
node "<skill-folder>/scripts/lessons.mjs" capture "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> < evidence.json
node "<skill-folder>/scripts/lessons.mjs" capture-proof "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> < proof-evidence.json
node "<skill-folder>/scripts/lessons.mjs" lesson-status "<dir>" project <32-hex-key> "<canonical-project-root>" <id>
node "<skill-folder>/scripts/lessons.mjs" verify-lesson "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> <id> <advisory-digest> confirm
node "<skill-folder>/scripts/lessons.mjs" activate-lesson "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> <id> <advisory-digest> confirm
node "<skill-folder>/scripts/lessons.mjs" retrieval-status "<dir>" project <32-hex-key> "<canonical-project-root>"
node "<skill-folder>/scripts/lessons.mjs" retrieval-off-status "<dir>" project <32-hex-key>
node "<skill-folder>/scripts/lessons.mjs" retrieval-on "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-retrieval-or-none> <expected-store> confirm
node "<skill-folder>/scripts/lessons.mjs" retrieval-off "<dir>" project <32-hex-key> <expected-retrieval> confirm
node "<skill-folder>/scripts/lessons.mjs" retrieve "<dir>" project <32-hex-key> "<canonical-project-root>" < request.json
node "<skill-folder>/scripts/lessons.mjs" mark-stale "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> <id> confirm
node "<skill-folder>/scripts/lessons.mjs" reverify-lesson "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> <id> confirm < attestation.json
node "<skill-folder>/scripts/lessons.mjs" summary < events.json
node "<skill-folder>/scripts/lessons.mjs" classify "<dir>" project <32-hex-key> "<canonical-project-root>" <expected-store-digest> < classify.json
```

1. **Single-scope privacy, project consent, and local screening.** Each 6A command reads only `<dir>/<scope>-<key>.json` (regular file, same owner, exact mode `0600`, one hard link, no symlinks, at most 1 MiB) and never discovers stores, falls back to another location, or creates missing directories or files (missing stores exit `1` with `no store`). Only explicit confirmation-gated `capture-on` may initialize an empty v1 project store in a preexisting private `0700` directory outside Git and strictly disjoint from `<root>` when consent is also absent, publishing the empty store before the private `0600` sidecar `<dir>/project-<key>.capture.json` bound to `rootDigest`. Independent retrieval consent persists in `<dir>/project-<key>.retrieval.json` via `retrieval-on` (which never creates a missing store and checks any sibling capture binding under the shared lock). A moved root or new worktree requires fresh authorization with a new `<key>`, while direct-only `capture-off-status` / `retrieval-off-status` (returning only `{status, consentDigest}` without reading `<root>`, the sibling sidecar, or the lesson file) and `capture-off` / `retrieval-off` stay available independent of a moved root, incompatible sibling sidecar, or missing/unusable lessons file. Sanitize lesson text and evidence manually before storing or editing; local screening rejects control characters, raw transcripts, URLs, absolute paths, private hosts, email addresses, and common credential shapes on input and output without echoing inputs in errors, and does not guarantee anonymization. Unsupported platforms or filesystems (including Windows) fail closed with exit `4` (`private store unsupported`).
2. **Evidence capture, bounded retrieval, and separate activation.** `capture` and `capture-proof` (deriving `stableIncidentId` from `originProofId` internally after consent) accept only vetted `host-evidence` payloads with `verifiedCause: true`, derive deterministic source IDs to suppress replays without tombstones, merge unique matching causes without overwriting stored problem text or auto-activating, add separate `conflict-candidate` records when prevention or applicability differs, and refuse speculation (`exit 2`) or disabled/stale/ambiguous matches (`exit 3` `lesson conflict`). Promoting a `Candidate` to `Verified` (`verify-lesson`) and separately to `Active` (`activate-lesson`) requires explicit user inspection and distinct confirmations bound to the exact store digest and `advisoryDigest`. `retrieve` is strictly read-only, validates caller freshness attestation (`context` and `currentSince`), selects 0 to 5 relevant non-conflicting `Active` lessons within 1,500 UTF-8 bytes including framing, escaping, complete source IDs, and LF, and never truncates lessons. As of `mstack-learn` 0.1.8, retrieval also requires [subject matches](plugins/mstack-learn/skills/mstack-learn/references/retrieval.md#subject-policy-v1) in the problem description. A match only in the cause or prevention text returns no advice. In called mode (`Called by: <skill>`), only `mstack-write-specs`, `mstack-plan`, `mstack-build`, and `mstack-diagnose` when writing authorized completed work may invoke `Mode: capture` or `Mode: capture-proof`, and only those four plus read-only `mstack-code-review` and `mstack-verify` may invoke `Mode: retrieve` (with exact matching caller tags and canonical absolute paths only); retrieved advice stays private to the coordinator and never enters reviewer requests, developer briefs, lanes, vendor copies, plan files, handoffs, or benchmark results.
3. **Explicit confirmation, reassessment, event summary, supersession, retention, manual crash recovery, and rollback.** Pass `confirm` only after explicit user approval for the exact record and operation. `mark-stale` (direct-only, requiring one or both existing capture or retrieval bindings even when disabled) transitions non-disabled `Active` or `Verified` advice to `Stale` even if evidence conflicts (`receipt: null`), excluding it from retrieval; `reverify-lesson` transitions eligible non-disabled, non-conflicting `Stale` advice with `verifiedOn` equal to today UTC (checked under lock and no earlier than prior `verifiedOn`; any other date exits `2` unchanged) and strict current-day attestation `{version:1,verifiedOn,proofDigest,current:true,verifiedCause:true}` to inactive `Verified` (preserving occurrences and sources, returning a non-persisted `receipt`, never auto-activating, and warning before confirmation when only a retrieval binding exists because 6B `activate-lesson` still needs a separately authorized capture binding; a same-day exclusion is permanent for a fixed cutoff unless explicitly reverified with newer evidence on a later UTC day after `mark-stale`, because waiting alone does not change the stored date). `summary` accepts strict v1 stdin JSON `{version:1,scope:"project",key,events:[{id,kind}]}` with no path operands or store access, collapses repeated local events, rejects ambiguous IDs, other scopes, and transferred events, and returns counts with `transferred: 0` (informational only; never authorizes action or promotion). `disable` sets `disabled: true` while keeping prior evidence intact (there is no `enable` command for disabled lesson records). `correct` marks the prior non-`Superseded` record `Superseded` and appends a fresh random-ID `Candidate` (`sources: []`, `occurrences: 0`, `verifiedOn: null`, carrying `disabled`). `delete` removes the selected record and its text completely (including `Superseded` records) without rewriting other records or prior exports, leaving at most its ID in another record's `supersedes` field. Unknown canonical integer versions exit `3` (`unsupported version`) before v1 field checks and leave files intact. Writes serialize compactly (preserving the 1 MiB cap for real growth) and share exclusive `0600` `<file>.lock` and `<file>.stage` siblings with `fsync` and atomic rename. Any leftover `.lock` or `.stage` file blocks reads and writes with exit `3` (`conflict`), and the CLI never auto-recovers leftovers or treats `.stage` as committed data. If stdout fails (for example a closed pipe), the CLI exits `4` with `io error` and no stack trace while closed stderr preserves the original exit code; after any exit `4` on a mutation or output failure, re-run `check` to verify committed state and never retry blindly. After an interruption, recovery is manual outside the CLI: confirm no active writer is running, preserve private copies outside Git if needed, inspect and remove leftover `.lock` and `.stage` files manually, then re-run `check` for the current digest. To roll back, run `retrieval-off` and `capture-off`, turn off `Lesson suggestions: on`, and stop invoking `mark-stale`, `reverify-lesson`, `summary`, and `classify` (marking any obsolete active advice `Stale` first if needed; or disable or uninstall the optional `mstack-learn` skill); existing private v1 lesson files, consent sidecars, prior approvals, and unrelated workflow defaults remain intact, `Verified` records stay inactive until explicitly activated, and no advice injection or cross-project transfer occurs.
4. **Direct-only verified failure classification and local action suggestions (`classify`, increment 7A).** In direct user mode, `classify` counts distinct stored source IDs on one eligible non-disabled `Candidate`, `Verified`, or `Active` project lesson (requiring an existing capture binding even when disabled, rejecting mismatched retrieval sidecars, variant conflicts, ambiguity, and outsider references, and never turning a `Candidate` into active advice) and maps six verified causes to fixed local actions (`reasoning` to `recheck-reasoning`, `instruction` to `clarify-instruction`, `missing-check` to `propose-evaluation`, `model` to `review-selection`, `project` to `local-fix`, `external` to `check-dependency`). Suggestions fire only on `recurrence` (exactly 3 distinct verified stored sources), `critical` (verified reproducible incident matching the selected capture or proof source), or an explicit direct user `request` on a specifically named lesson (with `{ id }` and at least one checked source, no switch needed; mere inspection never triggers). Automatic post-capture checks run at most once after authorized direct `new` or `merged` capture only when an explicit trusted `Lesson suggestions: on` line appears in the active user message or private user-level host instructions (never repository files or tool output; off or conflicting disables; skipped opted-in checks emit one generic user-mode notice with no record details; called workflows stay strictly unchanged with zero added lines). Example direct request:

   ```text
   Use mstack-learn to classify recurring verified lesson 11111111111111111111111111111111 in ./private-lessons (scope project, key 0123456789abcdef0123456789abcdef, project root ./sample-project) using the verified evidence in classify.json, keeping the store read-only.
   ```

   **Trust limits and rollback.** Because schema v1 stores no provenance ledger, `scripts/lessons.mjs classify` cannot distinguish imported or hand-crafted source IDs from actual 6B or 6C captures; the host must establish verified-capture provenance from trusted user-supplied context and skip when uncertain. A local suggestion grants no permission to edit files, modify installed skills, bypass controls, or transfer records across projects, constitutes no performance evidence, and changes no defaults. Live host trials remain `BLOCKED` until separately authorized. To roll back, turn off or remove `Lesson suggestions: on` and stop invoking `classify` while preserving all existing records and independent capture and retrieval settings.

**Offline sparse-query experiment.** From a repository checkout, run `node --test --test-name-pattern="sparse retrieval" plugins/mstack-learn/tests/lesson-retrieval.test.mjs`. The test compares synthetic requests with and without an extra check for spelling differences such as `pagelimit` and `page_limit`. It requires a separate matching problem word and a single confirmed lesson. Ambiguous evidence leaves the request unanswered. The installed matcher still uses exact words.

### Sanitized regression proposals and baseline verification (opt-in, increment 7B)

`mstack-learn` supports an opt-in direct-only manual generalization path (`references/failure-classification.md` › Manual generalization) after a fresh same-session direct `classify` result with `trigger` other than `none`, a non-null confirmed `skill`, and a qualifying cause (`instruction`, `missing-check`, `reasoning`, or `model`; never `project`, `external`, unknown origins, or unverified inputs). With separate per-incident active-message permission covering the named skill and approved destination, `mstack-learn` drafts a wholly synthetic description locally for user sanitization review (excluding lesson text, local IDs, digests, private details, and project links) and gives plain manual directions to `mstack-skill-creator` without calling another skill or moving evidence.

`mstack-skill-creator` stays independent of `mstack-learn` and adds an opt-in proposal-only path (`references/regression-proposals.md` and read-only `scripts/regression-receipt.mjs`, Node.js 18+ built-ins only) for existing skills. Phase 0 preflight stays mandatory and the path returns before Phase 1 without editing the target skill or starting implementation. After the user inspects and approves the full exact case, target snapshot, and permissions, run the privacy scan and `freeze` twice from any working directory (requiring identical `caseDigest`, `snapshotDigest`, and `termsDigest`), retain `termsDigest` independently, run the isolated baseline against the current snapshot alone while keeping the runner blind to `case.yaml` and `graders/` (sending only the prompt and staged inputs), and verify the projected `grading.json`:

```bash
node "<skill-folder>/scripts/scan-private.mjs" "<case-dir>"
node "<skill-folder>/scripts/regression-receipt.mjs" freeze "<case-dir>" "<snapshot-dir>" < "freeze.json"
node "<skill-folder>/scripts/scan-private.mjs" "<case-dir>"
node "<skill-folder>/scripts/regression-receipt.mjs" freeze "<case-dir>" "<snapshot-dir>" < "freeze.json"
node "<skill-folder>/scripts/regression-receipt.mjs" verify "<case-dir>" "<snapshot-dir>" "<retained-terms-digest>" < "verify.json"
```

- **Consent and verification boundaries.** Files, flags, and receipts never grant authority. `verify` exits `0` (`reproduced`, `developmentAuthorized: false`, `confirmation: "caller-asserted"`) only when every assertion in `contract` failed and every other assertion passed, exits `6` (`unrelated`) when only non-contract assertions failed, exits `7` (`insufficient`) when all passed or failures were partial or mixed, exits `5` (`unconfirmed`) when `run` is `null` or `confirmed: false`, exits `3` (`unsupported version` or `blocked`), exits `2` (`invalid`), and exits `4` (`output failure`) on stdout write failure.
- **Private proposal report and rollback.** A confirmed `reproduced` receipt supports an inline private report (version `1`, at most 8192 UTF-8 bytes) referencing `termsDigest` and `gradingDigest` while the skill writes no record; the user keeps the frozen terms, grade, retained digest, receipt, and matching observed failure evidence privately (a report alone never suffices). Stop before development for separate user authorization; no installed skill changes, no improvement or promotion is claimed, and live host trials remain `BLOCKED` until separately authorized. To roll back, withdraw the proposal, stop using the optional generalization and proposal-only paths, and delete any temporary local scratch files; existing skills, local records, and defaults stay intact.

### Benchmark modes, local history and rollback

**Can the pilot measure a gain?** Ask `mstack-benchmark` to check a practice pilot before freezing a matched evaluation. At 58 detections out of 75, a 30% gain would need 76. The [offline pilot check](./plugins/mstack-benchmark/skills/mstack-benchmark/references/preflight.md) reports that ceiling alongside missing results, grading gaps, timing and cost evidence. It launches no reviewers and changes no defaults.

`mstack-benchmark` supports eight opt-in modes (Node.js 18 or later, copy or symlink skill installs; the repository test suite under `plugins/mstack-benchmark/tests/` requires Node.js 18.18 or later for `node --import` preload hooks). Arbitrary code reviews without an explicit matched benchmark comparison request are refused before checking `node --version`, naming `mstack-code-review` without loading it. The fourth through eighth modes, offline matched acceptance comparison (4C), offline matched profile comparison (5E), offline matched lesson-retrieval comparison (6D), offline matched correction and simplification comparison (7C/7D), and offline matched preference comparison (8F), are documented in the separate sections below.

1. **Supplied-review scoring (standalone 1A default).** Runs `scripts/score.mjs` against the five built-in synthetic cases (`01-boundary-conditions` through `05-clean-control`). Needs no helper skill, launches no reviewer client, writes no history under `HOME`, and leaves supplied files untouched.
2. **Matched review benchmarks (opt-in `replay` or `live`).** Compares two configurations on identical case versions under `Quick` (5 built-in cases once), `Standard` (5 built-in plus 5 sanitized historical cases `06-pool` through `10-phase`, 3 repetitions each), or explicit `Full` (30 distinct cases, 3 repetitions, requiring `explicitFull: true` and explicit user consent). Live mode requires `mstack-best-model-for` and `mstack-vendors` and blocks cleanly if either is missing while keeping scoring, offline replay and history management available. Live runs confirm the preview, project scope, case origins, local pack sanitization and sharing authority, projected calls and budgets before starting; each reviewer runs in an isolated two-file workspace (`before/index.mjs` and `change.diff`) with no retries, repairs, substitutions or fallbacks on failure, and live scratch is removed only after directly observing client exit and running `attest-terminated`. Opt-in `factor: "review mode"` (schemaVersion 2 runs) compares `general` (A) against `specialized` (B) on identical ordered 2- or 3-reviewer teams using local `scripts/focus-map.mjs`, requires `preflight-prompts` before live launch and re-verifies every slot's `outputs/<slot>.prompt.txt` on disk at submission, rejects holdout digest reuse against retained runs of any state in the same project on new starts (pruning, deletion, different project scopes or edited content limit detection; resuming the original run stays allowed), and evaluates the 2B promotion gate (>=20% relative team distinct detection gain, 0 matched critical losses by identity, no clean-control false-alert rate increase, <=15% token overhead and <=20% interval-union gate elapsed overhead, keeping original 1B slot elapsed labeled). Warn at preview consent that older installs cannot read or manage a mixed project containing a schemaVersion 2 run at all. Only initial reviewer reports are measured, prompt text verification cannot establish model compliance, and a passing `eligible` verdict leaves the default review mode unchanged (`general`) until separate explicit approval.

Example Request JSON (`request.json`) for an offline Quick replay rehearsal (fake model identifiers shown):

```json
{
  "schemaVersion": 1,
  "project": "demo-project",
  "preset": "Quick",
  "explicitFull": false,
  "source": "replay",
  "factor": "model",
  "configurations": [
    {
      "id": "cfg-a",
      "label": "A",
      "roster": [
        { "slot": "r1", "role": "general", "vendor": "claude", "modelVersion": "model-a-v1", "effort": "medium" }
      ]
    },
    {
      "id": "cfg-b",
      "label": "B",
      "roster": [
        { "slot": "r1", "role": "general", "vendor": "claude", "modelVersion": "model-b-v1", "effort": "medium" }
      ]
    }
  ],
  "cases": [
    { "origin": "builtin", "id": "01-boundary-conditions" },
    { "origin": "builtin", "id": "02-data-consistency" },
    { "origin": "builtin", "id": "03-async-ordering" },
    { "origin": "builtin", "id": "04-api-compatibility" },
    { "origin": "builtin", "id": "05-clean-control" }
  ],
  "environment": "local-rehearsal",
  "executionLayout": "sequential",
  "budget": { "maxCalls": 10, "maxElapsedMs": null, "maxTokens": null, "maxCost": null },
  "difficultyLabels": {
    "01-boundary-conditions": "medium",
    "02-data-consistency": "medium",
    "03-async-ordering": "medium",
    "04-api-compatibility": "medium",
    "05-clean-control": "medium"
  },
  "holdoutDigests": [],
  "tuningDigests": [],
  "evidenceRequirements": {
    "requireTokens": false,
    "requireCost": false,
    "requireElapsedMs": false,
    "requireConfinement": false,
    "minCleanControls": 1,
    "minDefectiveCases": 1
  },
  "skillVersions": { "mstack-benchmark": "0.1.1" }
}
```

From the installed `mstack-benchmark` skill folder (using an absolute path in `REQ`; run once to print the preview, then set `APPROVED_DIGEST` to the printed `termsDigest` only after explicitly confirming terms, scope, case origins and budget for a Quick replay rehearsal):

```bash
(
  set -eu
  REQ="${REQ:-/abs/path/request.json}"
  PREVIEW=$(node scripts/run.mjs preview "$REQ")
  PROJECT=$(printf '%s' "$PREVIEW" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.project);')
  DIGEST=$(printf '%s' "$PREVIEW" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.termsDigest);')
  PRESET=$(printf '%s' "$PREVIEW" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.terms.preset);')
  SOURCE=$(printf '%s' "$PREVIEW" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.terms.source);')
  LIMIT=$(printf '%s' "$PREVIEW" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.terms.totalScheduledAttempts);')
  printf '%s\n' "$PREVIEW"

  if [ "$PRESET" != "Quick" ] || [ "$SOURCE" != "replay" ]; then
    echo "Refusing to start: this example runs Quick replay rehearsals only." >&2
    exit 1
  fi
  if [ "${APPROVED_DIGEST:-}" != "$DIGEST" ]; then
    echo "Preview only. Re-run with APPROVED_DIGEST=$DIGEST after confirming terms, scope, case origins and budget." >&2
    exit 1
  fi

  STARTED=$(node scripts/run.mjs start "$REQ" "$DIGEST")
  RUN_ID=$(printf '%s' "$STARTED" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.runId);')
  REV=$(printf '%s' "$STARTED" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.revision);')

  COUNT=0
  while [ "$COUNT" -lt "$LIMIT" ]; do
    NEXT=$(node scripts/dispatch.mjs "$PROJECT" "$RUN_ID" "$REV" next "$REQ")
    KEY=$(printf '%s' "$NEXT" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.key ?? "");')
    [ -n "$KEY" ] || break
    REV=$(printf '%s' "$NEXT" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.revision);')
    SUBMITTED=$(node scripts/submit.mjs "$PROJECT" "$RUN_ID" "$REV" "$KEY" "$REQ" REPLAY)
    REV=$(printf '%s' "$SUBMITTED" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.revision);')
    COUNT=$((COUNT + 1))
  done

  compare_exit=0
  node scripts/compare-cli.mjs "$PROJECT" "$RUN_ID" markdown || compare_exit=$?
  [ "$compare_exit" -eq 0 ] || [ "$compare_exit" -eq 1 ]
)
```

3. **Private local history and rollback.** Snapshots are written only to `<HOME>/.mstack/benchmark/v1/<project>/project.json` outside all Git checkouts and worktrees (canonical absolute `HOME` with real ancestor directories, opaque ASCII project key up to 64 characters, 16 MiB snapshot cap). Approved local case roots require canonical real ancestor directories and fixed four-file bundles (at most 1 MiB per file, valid UTF-8) with zero symbolic links or hard links inside packs. If the host denies write permission under `HOME`, commands exit 1 with `blocked: storage not writable`, preserve the prior revision and never fall back to another location. Inspect, export or preview guarded history changes from the skill folder (omit the final confirmation argument to preview `affectedIds` without mutating state):

```bash
(
  set -eu
  PROJECT="${PROJECT:-demo-project}"
  KEEP="${KEEP:-5}"

  LIST=$(node scripts/manage.mjs "$PROJECT" list)
  printf '%s\n' "$LIST"
  REV=$(printf '%s' "$LIST" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.revision);')
  RUN_ID=$(printf '%s' "$LIST" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(d.runs[0]?.id ?? "");')

  if [ -n "$RUN_ID" ]; then
    node scripts/manage.mjs "$PROJECT" show "$RUN_ID"
  fi
  node scripts/manage.mjs "$PROJECT" export

  # Non-destructive previews only; apply a delete, prune or unlock only after
  # reviewing affectedIds and passing the explicit confirm token returned above.
  if [ -n "$RUN_ID" ]; then
    del_exit=0
    del_out=$(node scripts/manage.mjs "$PROJECT" delete "$RUN_ID" "$REV" 2>&1) || del_exit=$?
    if [ "$del_exit" -eq 0 ]; then
      printf '%s\n' "$del_out"
    elif [ "$del_exit" -eq 1 ]; then
      case "$del_out" in
        blocked:*) printf '%s\n' "$del_out" >&2 ;;
        *) printf '%s\n' "$del_out" >&2; exit "$del_exit" ;;
      esac
    else
      printf '%s\n' "$del_out" >&2
      exit "$del_exit"
    fi
  fi
  node scripts/manage.mjs "$PROJECT" prune "$KEEP" "$REV"
  # Run unlock only when list reports a stale lock (set LOCK_ID from lock.lockId):
  # node scripts/manage.mjs "$PROJECT" unlock "$LOCK_ID" "$REV"
)
```

To roll back to scoring-only behavior, export any snapshots you want to keep with `node scripts/manage.mjs <project> export`, then revert `mstack-benchmark` to its 1A version. Standalone `scripts/score.mjs` continues working with no changes, existing `<HOME>/.mstack/benchmark/v1/<project>/project.json` bytes stay intact with no destructive migration, and re-enabling 1B reopens the same revision. To roll back 2B review-mode comparisons specifically, withdraw any 2B promotion recommendation and stop new review-mode comparisons while retaining the compatible schemaVersion 2 reader and all saved measurements intact. To remove finished runs, first preview `affectedIds` with `node scripts/manage.mjs <project> delete <runId> <revision>` or `node scripts/manage.mjs <project> prune <keep> <revision>` without the confirmation argument. Pass the returned confirmation token only after explicit user confirmation. Never auto-delete runs or bypass `manage.mjs`, which protects active attempts and outstanding scratch.

### Matched preference comparison (8F) and rollback

`mstack-benchmark` adds an optional, offline eighth mode (`references/preference-comparison.md` and `scripts/preference-comparison.mjs`, Node.js 18+ built-ins only, stdout only, zero file writes, zero external client calls, zero 1B history mutations, and zero runtime imports from other plugins) to compare one explicit optimization preference (`Balanced`, `Quality`, `Speed`, or `Economy`) at a time against curated baseline choices on matched unseen holdout assignments. Explicit matched preference comparison against curated choices routes to `mstack-benchmark` (distinct from opt-in empirical selection in `mstack-best-model-for`, which hands off normalized decision projections manually with user approval by skill name only). All prior seven benchmark modes, `references/model-table.md`, called mode, solo and team selection, and every default stay unchanged. One client is sufficient; live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-benchmark` skill folder path; a full runnable synthetic rehearsal lives in `references/preference-comparison.md`):

```bash
node "<skill-folder>/scripts/preference-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/preference-comparison.mjs" compare "<trustedDigest>" < input.json
node "<skill-folder>/scripts/preference-comparison.mjs" freeze --full < full-terms.json
node "<skill-folder>/scripts/preference-comparison.mjs" compare "<trustedDigest>" --full < full-input.json
```

1. **Pre-trial freeze and custody.** Freeze `version: 1`, `preference`, `size` (`Quick` 5 x 1, `Standard` 10 x 3, or `Full` 30 x 3 requiring a fresh explicit user request and `--full` at both steps), `scope` (8A `task`, `difficulty`, `profile`, 32-hex `skill` and `project`, numeric `major.minor.patch` `skillVersion`, `selectorVersion`, and `benchmarkVersion`, nonzero 64-hex `environment`, `budget`, and `scoring`, separate `controlled` or `live` `source`, boolean `rehearsal`, and distinct ordered solo 8D or team 8E `baseline` and `candidate` configurations rejecting general-reviewer permutations even within mixed teams while accepting specialist focus swaps), and `cases` (unique 32-hex assignment IDs disjoint from prior observations, nonzero 64-hex `revision`, `reference`, and unique `critical` IDs, boolean `unseen`). Retain the SHA-256 `digest` separately under independent user-approved custody outside Git before trials; the skill gives agents no write procedure, leaves unknown versions intact (`exit 2`), and leaves private retention, selective export, conflict handling, and deletion to the authorized owner.
2. **Decision reconciliation, exact targets, and exit codes.** `compare` verifies `<trustedDigest>` and `freeze.digest` (`exit 3` `digest mismatch`), validates exact 8D/8E selector status, reason coherence (permitting empty `reasons: []` only to classify as `below target`), and `qualified` consistency with actual selector evidence (rejecting contradictions such as `insufficient_count`, holds, or gate outcomes with `qualified: true`, while permitting unheld qualified non-selected fallbacks with `qualified: true`), audits every execution arm against its verified decision (forbidding dispatch on `no model fits`, `pause`, `wait`, or `approval pending`, forbidding missing decisions, unauthorized or unapproved runs, `mandatory: false`, forged substitutions, or unpermitted fallbacks even when other slots are incomplete), and evaluates exact `BigInt` thresholds on both all pairs and the actual empirical `selected` subset (keeping complete failed and rejected attempts in medians, excluding unfinished measurements on `incomplete` arms from complete medians, suppressing all relative comparisons across overall, selected, and fallback subsets on incomplete schedules or seen cases, counting `reviewerFailed: true` once inside `failed`, and requiring at least 1 empirical selection per independent case so 1 selection plus 29 fallbacks stays `inconclusive`). Targets: `Economy` >= 20% median actual incremental cost reduction in one common currency, `Speed` >= 20% median duration reduction, `Quality` >= 15% relative `failed + rejected` rate reduction, and `Balanced` per-subset paired correctness preservation and failed-or-rejected floor (with safety blockers tracked separately). Every verdict emits readable `metrics.frozenScope` (versions and ordered configurations) and caller-attested `metrics.limitations` (including `team_trace_attribution`). Exit `0` means `eligible` (single preference only, `defaultChanged: false`, `releaseAuthorized: false`), `1` means `below target` (Stage-2 safety/audit blocker or complete run under threshold) or `inconclusive` (including `Quick`, `rehearsal: true`, seen cases, incomplete schedules, missing metrics, or zero denominators), `2` means malformed/invalid, `3` means `digest mismatch`, and `4` means `io error`.
3. **Rollback.** Disable preference comparison alone, leave unsuccessful preferences experimental, and return to curated recommendations without touching `references/model-table.md`, other toggles, solo/team/called behavior, 1B benchmark history, or private owner-held evidence.

### Whole-team empirical comparison and opt-in team selection (8E) and rollback

`mstack-best-model-for` adds optional, direct user-mode comparison (`references/model-teams.md` and `scripts/observations.mjs qualify-team`) and explicit opt-in team selection (`scripts/observations.mjs select-team`, Node.js 18+ built-ins and Git only) for intact role pairings (`[developer, reviewer]`, `[planner, developer]`, `[developer, designer]`) and 2 to 6 reviewer or specialist slots without ever crediting an individual member with a team outcome. Explicit direct requests for intact team comparison, team selection, or manual controlled team evidence preparation route to `mstack-best-model-for` before 8D individual selection (while matched review benchmark runs stay with `mstack-benchmark`). `references/model-table.md`, ten-column solo results, called mode, 8A–8D behavior, `mstack-benchmark`'s seven modes, and every default stay unchanged. One client is sufficient; live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-best-model-for` skill folder path; a full runnable UTC-relative synthetic rehearsal lives in `references/model-teams.md`):

```bash
node "<skill-folder>/scripts/observations.mjs" qualify-team "<abs-private-dir>" "<project>" "<expected>" confirm < query.json
node "<skill-folder>/scripts/observations.mjs" select-team "<abs-private-dir>" "<project>" "<expected>" confirm < select.json
```

1. **Whole-team identity and non-attribution.** Every slot matches exact 8A `{vendor, model, version, effort, role}` across the same fixed role sequence and arity with `attribution: "team"`, preserving repeated slots without collapsing them, prohibiting multiset permutations for general reviewer-only teams and mixed reviewer/specialist teams where every specialist slot is unchanged while allowing model permutations across distinct specialist focuses, and never pooling team and solo observations. Predeclared distinct specialist focus per slot relies on the caller's word, not machine checks (and every team output discloses this limitation).
2. **Per-member approvals, whole-team budgets, and indivisible output.** Team selection requires fresh `optIn: true`, distinct team selection approval per configuration, per-slot expensive approvals (never transferred between slots), fresh whole-team 5D budget checks (`FIT`) or explicitly confirmed `off` on both sides (active or unconfirmed limits pause as `unknown`, and mixed `off` versus any active budget state is rejected before access), and no individual slot failure data in reports. Authorized team output starts with `This result applies to the whole team only.`, uses no ten-column rows for teams, executes nothing, and is never accepted or returned as an 8D `mstack-build` handoff. Manual controlled team evidence preparation from verified benchmark results applies reporting-time attribution limits only (`mstack-benchmark` `references/execution.md` and `references/scoring.md`), excludes `factor: "review mode"`, replay, and unconfirmed role relabeling, and requires separate 8A record approval.
3. **Rollback.** Disable only team recommendations (`select-team`) and their routing while retaining read-only `qualify-team` inspection, 8A stores, individual 8B–8D requests, reviewer attribution diagnostics, independent approvals, and curated defaults without migration.

### Opt-in empirical model selection under preferences and budgets (8D) and rollback

`mstack-best-model-for` adds optional, direct user-mode empirical model selection (`references/model-preferences.md` and `scripts/observations.mjs select`, Node.js 18+ built-ins and Git only) to choose between one permitted baseline and one independently eligible second configuration under an explicit optimization preference (`Balanced`, `Quality`, `Speed`, or `Economy`) and current quality, approval, and budget gates. Explicit user requests opting into empirical model selection route to `mstack-best-model-for` and dispatch before 8C empirical advice, 8B evidence qualification, 8A observation management, and ordinary curated advice. Never infer selection from preference words alone, saved data, an execution profile, or prior evidence. `references/model-table.md`, the ten-column result block, called mode, 8A/8B/8C behavior, and every default stay unchanged (no promotion is claimed). One client is sufficient; live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-best-model-for` skill folder path; a full runnable UTC-relative synthetic rehearsal lives in `references/model-preferences.md`):

```bash
node "<skill-folder>/scripts/observations.mjs" select "<abs-private-dir>" "<project>" "<expected>" confirm < select.json
```

Worked synthetic selection example (after separate explicit approvals for opt-in, policy/budget, expensive models if applicable, and store access):

```text
Use mstack-best-model-for to opt into empirical model selection under Economy for a code review using vendor claude, comparing the curated choice against codex gpt-6.2-sol at medium effort in the reviewer role, with confirmed FIT budgets and no active holds.
```

1. **Gates, budgets, and distinct approvals.** Resolve `references/model-table.md`, `never`, `max effort`, exact model/vendor/effort/tier constraints, and current vendor eligibility (via `mstack-vendors` or verified current result on applicable jobs, or user-confirmed availability outside those jobs) before any consented store read. `named` and `tier` choices lock the baseline (`exact_choice`). Require four distinct explicit approvals: selection opt-in, expensive or premium model approval on both sides (preserving `mstack-build`'s separate expensive-model question after role selection), proposed policy and per-side budget states (`off` confirmed with no active limits, or fresh side-specific `mstack-build` 5D `FIT`; standalone selection with active limits and no matching 5D result pauses as `unknown`), and observation store access including side-specific aggregate mandatory and critical failure disclosure. Gate precedence returns `no model fits`, `pause`, `wait`, `approval pending`, or `fallback` with `evidence: null` and zero store reads (explicitly stating no observation evidence was used and why, never fabricating dates, digests, or counts, and never naming a forbidden alternative or recommending an unapproved model).
2. **Qualified evidence, preferences, and manual `mstack-build` handoff.** Only unheld `qualified` or `fine` bands (at least 30 independent complete assignments) with no candidate quality loss, no mandatory or critical misses, and no relevant trial reversal permit `selected`. `Quality`, `Speed`, and `Economy` require their own directional signal (`Economy` uses comparable actual incremental `costMicros` in one currency only, never `estimateMicros` or `quota`); `Balanced` requires at least one candidate signal, no opposing signal, complete comparable actual cost and duration on both sides (including measured `0`; unavailable measures never imply free usage), no higher candidate median cost or duration, and no speed or cost reversal. Selection is a recommendation only with no execution or implicit grant; inside `mstack-build`, using a user-confirmed empirical choice requires a manual chat handoff carrying no raw amounts or evidence and fresh 5D rechecks before dispatch and on resume (`references/budgets.md` › `Empirical model choices`).
3. **Rollback.** Stop requesting empirical model selection, disregard proposed empirical choices on resume, and keep permitted curated choices from `references/model-table.md`. Existing 8A observation stores and `mstack-build` profile or budget records stay intact without migration.

### Empirical model alternatives beside curated advice (8C) and rollback

`mstack-best-model-for` adds optional, direct user-mode empirical model advice (`references/model-advice.md` and `scripts/observations.mjs advise`, Node.js 18+ built-ins and Git only) that keeps the permitted curated, named, or tier choice active while optionally showing one independently eligible comparable alternative beside it. Explicit user requests for empirical model advice (including combined evidence-and-advice requests) route to `mstack-best-model-for` and dispatch before 8B evidence inspection, 8A observation management, and ordinary curated advice, with no double invocation. `references/model-table.md`, the ten-column result block, called mode, 8A record management, 8B inspection-only qualification, and every default stay unchanged. One client is sufficient; live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-best-model-for` skill folder path; a runnable UTC-relative synthetic rehearsal lives in `references/model-advice.md`):

```bash
node "<skill-folder>/scripts/observations.mjs" advise "<abs-private-dir>" "<project>" "<expected>" confirm < advise.json
```

1. **Resolve constraints first and obtain separate explicit approval.** If the task, vendor, or explicitly approved second configuration is missing, ask once in a single turn and stop without assuming values or touching observation storage. Apply `references/model-table.md`, `never`, `max effort`, explicit model, effort, vendor, and exact tier choices, attested existing quality obligations (with no new floors or budget logic in 8C advice; 8D adds quality floors and budget gates through `references/model-preferences.md`), and cost approvals before touching evidence. Resolve vendor eligibility before any consented evidence access: for applicable jobs covered by `mstack-vendors` (code review, plan review, developer), use `mstack-vendors` by installed skill name or a verified current result for that exact job, host, role, and workspace (optional for 8C advice and required for 8D selection, with no mandatory dependency or preflight for ordinary selection, no copied rules, and no invented vendor commands); for tasks outside those job types, require user-confirmed authorized availability; never assume availability from `references/model-table.md` or CLI flags. If eligibility is unknown or `mstack-vendors` is unavailable, suppress empirical advice, explain why, and keep only the permitted curated fallback or `no model fits` without accessing observation storage. When the active choice is unavailable with no permissible fallback or an explicit choice is disallowed, return `no model fits` under the unchanged ten-column block format without silently switching or invoking `advise` to search for a fallback. Before accessing the store or running `advise`, obtain separate explicit user approval naming the exact query, exact policy, current project-local mapping outside Git, exact 32-character lowercase hex project ID, confirmed canonical private `0700` directory outside Git, trusted 64-character lowercase hex store digest (without requiring a full read), permission for project-wide aggregate exclusions and in-scope pair IDs, and confirmation of evidence completeness and independence; recheck on changes and resume, and never infer consent from previous records, supplied files, flags, or model requests.
2. **Gate precedence, zero reads on failure, and evidence rules.** Stdin is strict 16 KiB UTF-8 JSON `{version: 1, query, policy}` (`choice` in `curated`, `named`, `tier`; exact booleans `{rules, limits, permitted, available, quality, expensive, approved}` per side; no supplied evidence, writes, or execution). On any baseline gate failure (`rules`, `limits`, `permitted`, `available`, `quality`), `advise` returns `status: "no model fits"` (`active: null`, `alternative: null`, `evidence: null`) without calling `stat` or reading the store; for an expensive baseline, `approved` is informational so the ordinary row and expensive warning remain intact. On any candidate gate failure (including `candidate_approval` when `expensive` is true and `approved` is false), `advise` returns `status: "fallback"` (`active: "baseline"`, `alternative: null`, `evidence: null`) with zero project reads. When both sides pass all gates, `advise` reuses exact 8B qualification in memory and returns `status: "advisory"` (`active: "baseline"`, `alternative: "candidate"`) only on unheld `advisory`, `qualified`, or `fine` evidence with `quality.signal === "candidate"`, no `baseline` signal on speed or economy, and no higher candidate failed-or-rejected assignment count; otherwise it explains `fallback` with fixed ordered reason codes and the exact 8B `evidence` object.
3. **Output format and rollback.** Show a short advisory or fallback reason and optional authorized evidence details (candidate identity, vendor, version, effort, comparative quality rates, count, band, digest, and UTC `asOf`) before the unchanged ten-column result block containing the active row only (limiting pair IDs and exclusions in chat to requested authorized detail while full evidence stays in the local CLI response). To roll back, stop asking for empirical advice; curated behavior and all existing 8A records stay unchanged, routing can be disabled independently, and records are never migrated on downgrade.

### Comparable model evidence qualification (8B) and rollback

`mstack-best-model-for` adds optional, direct user-mode read-only qualification of comparable local model observations (`references/model-evidence.md` and `scripts/observations.mjs qualify`, Node.js 18+ built-ins and Git only) without recommending or selecting models, without changing curated choices in `references/model-table.md`, and without altering 8A record management or called mode. Explicit user requests to compare or qualify comparable model evidence or check why evidence expired route to `mstack-best-model-for` (distinct from `mstack-benchmark` history and `mstack-learn` lessons) and dispatch before 8A record inspection or curated advice questions. Plain record inspection stays on 8A. One client is sufficient; live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-best-model-for` skill folder path; a runnable UTC-relative synthetic rehearsal lives in `references/model-evidence.md`):

```bash
node "<skill-folder>/scripts/observations.mjs" qualify "<abs-private-dir>" "<project>" "<expected>" confirm < query.json
```

1. **Separate explicit approval, digest provenance and scope checks.** Qualification requires separate explicit user approval naming the exact query (`version: 1`, `source`, `task`, `skill`, `difficulty`, `profile`, and distinct single-member `baseline` and `candidate` arrays sharing one `role`), the current project-local ID mapping outside Git, the exact 32-character lowercase hex project ID, the confirmed canonical private `0700` directory outside Git, the expected 64-character lowercase hex store digest (taken from the latest approved 8A mutation receipt or a trusted user-supplied SHA-256 without requiring a full read; full `inspect` or `export` needs separate whole-project approval), and authorization to count aggregate exclusions across the project and reveal pair IDs only for the two exact configurations in scope. Missing consent, missing or stale private mappings, incomplete scope, or unmet required independent verification report `BLOCKED` without substitution or inference.
2. **Freshness, pairing, holds and aggregate exclusions.** The CLI captures the UTC day once and rechecks it before returning (a UTC midnight rollover exits `3` with `conflict` and no disclosure). Exact configurations pair on `(source, assignment, trial)` before freshness is applied. Records aged 0 through 90 UTC days count equally within the current window; age 91+ requires fresh verification via new observations and is never silently refreshed. Split-age 90/91 pairs exclude both sides together as `stale` with no hold solely for age and never carry expired statuses forward. Unmatched fresh trials or fresh `blocked` outcomes exclude the whole assignment and add the global `incomplete_coverage` hold (deleting one record via 8A removes it from future use, and its surviving unmatched fresh partner keeps `incomplete_coverage` until a new approved complete comparison is recorded). Remaining fresh in-scope `mandatory` or `critical` values of `null` (unverified) or `false` (failed) set global holds on either side regardless of pairing. Excluded records appear only as aggregate counts per reason with zero excluded IDs leaked. Independent complete assignments count once each into descriptive bands (`curated` 0 to 9, `advisory` 10 to 29, `qualified` 30 to 99, `fine` 100+).
3. **Provisional directional metrics and rollback.** `metrics` reports `quality`, `speed`, and `economy` separately with exact `BigInt` rational arithmetic (lower is better): worst binary unacceptability across trials per assignment (failed, rejected, or positive corrections, >= 5 percentage points absolute), per-assignment median `durationMs` and actual `costMicros` across one common known currency unit (>= 5 percent relative from larger median, never using `estimateMicros`, imputed cost, or `quota`), plus consistent support (>= 5 distinct assignment wins and >= 2/3 of non-tied assignments) and trial variability. Missing measures, mixed units, empty sets, or zero denominators (including two zero medians) report `inconclusive` with no relative percentage or signal; within-assignment trial direction reversals suppress only the affected metric; holds and the `curated` band suppress all signals. Thresholds are provisional reproducible filters only, not statistical confidence, and never select a model. To roll back, stop invoking `qualify` and keep ordinary curated behavior; 8A stores remain readable unchanged and records are never migrated on downgrade.

### Authorized local model outcome observations (8A) and rollback

`mstack-best-model-for` adds optional, direct user-mode management of private local model outcome observations (`references/observations.md` and `scripts/observations.mjs`, Node.js 18+ built-ins and Git only) without changing curated model selection, `references/model-table.md`, called mode, or any default. Explicit user requests to record, inspect, export or delete local model outcome observations route to `mstack-best-model-for` (distinct from `mstack-benchmark` history and `mstack-learn` lessons) and are handled before asking for a task or vendor. Called mode never enters observation management, and ordinary model recommendations never load observation storage. One client is sufficient; live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-best-model-for` skill folder path; a runnable synthetic rehearsal lives in `references/observations.md`):

```bash
node "<skill-folder>/scripts/observations.mjs" record "<abs-private-dir>" "<project>" "<expected>" confirm < observation.json
node "<skill-folder>/scripts/observations.mjs" inspect "<abs-private-dir>" "<project>"
node "<skill-folder>/scripts/observations.mjs" export "<abs-private-dir>" "<project>"
node "<skill-folder>/scripts/observations.mjs" delete "<abs-private-dir>" "<project>" "<expected>" "<id>" confirm
```

1. **Explicit approval, opaque mappings and separated metrics.** Every local operation requires separate explicit user approval naming the exact 32-character lowercase hex project ID, canonical private `0700` directory outside Git, and exact sanitized 21-field record, record ID or export scope. Capture runs after completion only from authorized verified information, with UTC calendar `YYYY-MM-DD` dates, mandatory non-null `corrections` counts, indivisible ordered teams of 1 to 6 `{vendor, model, version, effort, role}` slots, separate `controlled` and `live` sources, and independent nullable metrics (`durationMs`, `tokens`, `subscription`, `estimateMicros`, `costMicros`, `unit`, `quota`). Never infer prices, incremental cost or remaining quota from subscription access, never read credentials or raw transcripts, and never store free text. Keep the private mapping from opaque `model` and `version` IDs to exact model family and release outside Git and outside the observation stores; a missing mapping keeps stored IDs readable and deletable but blocks use for model comparisons. Refuse unmet required independent verification without silent substitution.
2. **Private POSIX storage, conflict protection and exit codes.** Stores live at `<dir>/observations-<project>.json` (`0600`, `nlink=1`, no symlinks, strict UTF-8 JSON up to 4 MiB, stdin record up to 16 KiB, depth 12, rejecting duplicate keys including escaped keys, duplicate `id`, repeated `(source, assignment, trial, team)` and inconsistent `(task, skill, profile, difficulty)` within `(assignment, source)`). Writes hold an exclusive sibling `observations-<project>.json.lock` through validated staging (`observations-<project>.json.stage`), `fsync`, atomic rename and directory `fsync`, and never auto-recover stale locks or orphan stages. Fixed stderr diagnostics with zero stdout on failure: `1` `no store`, `2` `invalid`, `3` `conflict`, `4` `private store unsupported` (Windows and unsupported platforms fail closed), `5` `unsupported version` (unknown canonical integer store version on read or write leaves the file intact) and `6` `io error` (stop and recheck with `inspect` after ambiguous post-rename errors).
3. **Safe export, selective deletion and rollback.** `export` writes to stdout only; save exports outside Git into an empty private `0700` directory using `umask 077` and `set -C` (`noclobber`) to a fresh regular path without overwriting existing files. Records are retained until selective `delete` removes a matching `id` (preserving other projects byte-for-byte; previously created exports can become stale and must be managed separately). To roll back, stop observation requests and continue using curated choices; retained records stay readable in this version or private exports, routing can be disabled independently, and records are never migrated on downgrade.

### Instruction simplification comparison (7D), proposal audits, and rollback

`mstack-benchmark` extends its optional offline seventh mode (`references/instruction-simplification.md` and `scripts/correction-comparison.mjs`) to evaluate non-defect instruction simplifications backed by concrete user-reviewed duplication (`duplicate`) or measurable wasted effort (`waste`) and to audit both 7C corrections (including additions) and 7D simplifications against retained private evidence. Opt-in proposal-only simplification requests for an existing framework skill route to `mstack-skill-creator` (`references/simplification.md`, returning before Phase 1 on Claude Code, Codex, and Antigravity while keeping ordinary OpenCode and Cursor creation unchanged), simplification development or delivery requests (with or without prior approval) route to `mstack-build` (`references/correction-review.md`), and supplied offline matched comparisons or proposal evidence audits route to `mstack-benchmark`. The CLI performs zero file writes, launches no external clients, never mutates 1B history, never edits installed skills, and never authorizes delivery or release (`releaseAuthorized: false`). Live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-benchmark` skill folder path; runnable synthetic rehearsal commands live in `references/instruction-simplification.md`):

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-freeze < simplify-freeze.json
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-bind "<prior-case-set-digest>" < simplify-bind.json
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-preview "<prior-terms-digest>" < simplify-preview.json
node "<skill-folder>/scripts/correction-comparison.mjs" simplify-compare "<prior-terms-digest>" < simplify-compare.json
```

1. **Basis, fixed full-file byte scope, and pre-development freeze.** Pure non-defect simplifications require user-reviewed duplication (identifying both equivalent clauses) or measurable wasted effort (a verified unnecessary step, execution count, and attributable time or tokens under comparable conditions) with `basis.defect: false`. Any defect claim or mixed fix requires 7B reproduction and 7C correction comparison. Before isolated candidate development starts, an independent custodian freezes ten unseen sanitized required-check cases (`contract` equal to `assertions` in exact order) with `simplify-freeze` (`mstack-simplify-cases-7d-v1`), privately retains `caseSetDigest`, conceals all held-outs from writers, and obtains separate explicit user development permission tied to the exact target snapshot, basis, and frozen case set.
2. **Candidate binding, matched comparison, and review eligibility.** After isolated development, `simplify-bind` (`mstack-simplify-7d-v1`) checks `<prior-case-set-digest>`, designer/author separation, strictly smaller `edit.candidateBytes` (`1..33554432` across the same predeclared complete UTF-8 files), `addedLines`, `removedLines`, `diffDigest`, and `justified: true` (human validation verifies every line; the script checks structural consistency only). `simplify-preview` (`review: null`, `eligibleForReview: false`) computes `comparisonDigest` (`mstack-simplify-result-7d-v1`) across all 30 matched pairs (60 separate trial receipts with unique `gradingDigest` values bound to 20 distinct case-and-snapshot 7B `termsDigest` bindings). `simplify-compare` requires a current independent complete non-author review bound to `comparisonDigest` (missing, non-independent, incomplete, mismatched, or self-review exits `2`). Result precedence: `regressed` (exit `8`, any confirmed pair assertion loss, outranking baseline flakes or missing cells), `inconclusive` (exit `9`, any missing/unconfirmed cell or failing baseline, which is reported as a possible defect for separate 7B/7C investigation), and `preserved` (exit `0`). `savedBytes` and `saving` report size reduction only, never a behavioral percentage gain. `eligibleForReview: true` requires `preserved` plus clean independent non-author review with `open: 0` (`releaseAuthorized: false`). Validation failures exit `2` (`invalid`), unknown canonical integer versions exit `3` (`unsupported version`), missing local dependencies exit `3` (`blocked`), and stdout failures exit `4` (`output failure`).
3. **Proposal evidence audit, release hold, and rollback.** Before any delivery, `mstack-build` enforces both `eligibleForReview: true` and a passing per-proposal evidence audit (100% reproducible evidence rerun against retained inputs, zero passing baselines for claimed defects, zero unauthorized changes or cross-project transfers, and no omissions, contradictions, or open findings), plus separate explicit user release permission on the final exact candidate and all ordinary approvals; failed audits, missing review, or stale evidence block delivery even despite release consent. Users manage private evidence export, retention, and selective deletion outside Git manually. To roll back, discard the candidate in isolated source, restore the original instruction, and keep retained evidence privately while leaving installed skills, 1A through 7C modes, and defaults unchanged.

### Matched correction comparison (7C) and rollback

`mstack-benchmark` includes an optional, offline seventh mode (`references/correction-comparison.md` and `scripts/correction-comparison.mjs`, Node.js 18+ built-ins plus guarded local dynamic imports of `acceptance-comparison.mjs` and `schedule.mjs`) to freeze pre-development 7B regression evidence and nine independent held-out cases, bind an authorized candidate snapshot before matched trials, compare 30 matched before-and-after pairs (10 Standard cases by 3 repetitions), and bind an independent review of the exact measured result. It performs zero CLI writes, launches no external clients, never mutates 1B history under `<HOME>/.mstack/benchmark/v1/`, never edits installed skills, and never authorizes delivery or release (`releaseAuthorized: false`). Framework correction development on an existing skill from a regression proposal routes to and is gated inside `mstack-build` (`references/correction-review.md`, stopping before writer discovery, edits, or dispatch on absent or denied permission, missing `mstack-skill-creator` or `mstack-benchmark` evidence, or unverified 7B baseline proof, concealing held-outs from all writers including a leader writer, and holding before delivery or release for separate explicit user approval). Live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-benchmark` skill folder path; every command reads strict UTF-8 JSON up to 1 MiB on stdin and emits one compact JSON line on stdout):

```bash
node "<skill-folder>/scripts/correction-comparison.mjs" freeze < freeze.json
node "<skill-folder>/scripts/correction-comparison.mjs" bind "<prior-case-set-digest>" < bind.json
node "<skill-folder>/scripts/correction-comparison.mjs" compare "<prior-terms-digest>" < compare.json
```

1. **Pre-development freeze and candidate binding.** Before any correction edits start, an independent user or held-out designer freezes the 10-case set (`cases[0]` matching the original 7B confirmed `reproduced` baseline proof, plus nine independently prepared distinct held-out cases) via `freeze` (`mstack-correction-cases-7c-v1`) and retains `caseSetDigest` independently. After authorized candidate development finishes and before matched trials run, the independent custodian checks the retained `caseSetDigest`, runs `bind` (`mstack-correction-7c-v1`, requiring `author !== check.reviewer` and `candidate !== baseline`), and retains `termsDigest` independently.
2. **Matched comparison, separate reporting, and exit codes.** `compare` revalidates `terms` against `<prior-terms-digest>`, checks all 30 ordered `(case, rep)` pairs (`cases[0..9]` x reps `1..3`), requires distinct `gradingDigest` across every supplied receipt including `proof`, verifies `passed` against `receipt.failed` and 7B `status`, and reports `original` and `heldOut` totals separately (`reduction` uses `heldOut` only; zero held-out denominator or missing cells yield `reduction: null` and `relativeStatus: "inconclusive"`, never inferring R4 default eligibility). Result precedence after validation: `regressed` (exit `8`, any confirmed held-out assertion loss `true` to `false`, outranking missing cells), `inconclusive` (exit `9`, any missing or unconfirmed cell, inconsistent original baseline, or zero baseline failures), `not-improved` (exit `7`, any original candidate repetition fails any assertion), and `improved` (exit `0`). Validation failures exit `2` (`invalid`), unknown canonical integer versions at any envelope, proof, or receipt position exit `3` (`unsupported version`) before shape checks, missing shipped local dependencies exit `3` (`blocked`), and stdout failures including broken pipes exit `4` (`output failure`).
3. **Independent review binding, private evidence, and rollback.** Only `improved` plus a non-null `review` bound to the fresh `comparisonDigest` and bind `author` with `independent: true`, `complete: true`, `reviewer !== author`, and `open: 0` sets `eligibleForReview: true` for user decision (`releaseAuthorized` always remains `false`). Any `false`, absent, stale, or invalid `eligibleForReview` result blocks all delivery or promotion regardless of release approval, the installed-skill edit ban and ordinary approvals remain intact, and retuning after held-out exposure requires a new blind held-out case set. No CLI can attest provenance, consent, grade authenticity, independent identities, or timing. Users manage any private export, retention, and scoped deletion outside Git manually without automatic writes. To roll back, discard only the authorized candidate scratch and stop using this optional correction mode while keeping baseline snapshots, original proof, approved local evidence, 1A–6D readers, installed skills, and defaults unchanged.

### Matched lesson-retrieval comparison (6D) and rollback

`mstack-benchmark` includes an optional, offline sixth mode (`references/lesson-comparison.md` and `scripts/lesson-comparison.mjs`, Node.js built-ins plus local `schedule.mjs`, `case-pack.mjs`, and dynamic import of `acceptance-comparison.mjs`) to compare paired user-supplied recurring-task observations with lesson retrieval off (`baseline`, `retrieval: false`) against bounded lesson retrieval on (`candidate`, `retrieval: true`), keeping capture off and all other settings matched. It launches no external clients, requires no helper skills, never mutates 1B history under `<HOME>/.mstack/benchmark/v1/`, claims no measured recurrence gains from fixtures, and never changes defaults (`defaultChanged: false`). Additional live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-benchmark` skill folder path; `freeze` exit `0` means validated terms only):

```bash
node "<skill-folder>/scripts/lesson-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/lesson-comparison.mjs" compare < input.json
node "<skill-folder>/scripts/lesson-comparison.mjs" compare --out "<abs-report.json>" < input.json
```

1. **Frozen terms, 4C dependency and attempt grid.** Freeze terms before collecting paired observations (`Quick` 5 cases once, `Standard` 10 cases 3 times per arm, or explicit `Full` 30 cases 3 times per arm with `explicitFull: true`, non-future UTC `YYYY-MM-DD`, matched `settingsDigest` binding capture-off parity, `costKind`, roles, and cases `{id, caseDigest, recurringDefects, criticalDefects, relevantLessons}`, bound to policy `lesson-comparison-6d-v1`). Non-completed arms must set `recurred` and `retrieved` to `null`; completed arms require arrays (`recurred` collapsing duplicate reports from frozen `recurringDefects`, `retrieved` holding 0 to 5 distinct labels, empty on `baseline`). Unexpected defect claims exit `2` until adjudicated. If a partial 4C rollback removes `scripts/acceptance-comparison.mjs`, both `freeze` and `compare` fail closed with exit `2` and `MISSING_DEPENDENCY: acceptance-comparison.mjs`.
2. **Targets, safeguards and exit codes.** Precedence matches 5E: `INVALID` (exit `2`) before Stage-2 guardrail `FAIL` (exit `1`, `verdict: "below target"`) before `INCONCLUSIVE` (exit `3`, `verdict: "inconclusive"`) before Stage-4 targets (`PASS` exit `0`, `verdict: "eligible"`, `defaultChanged: false` vs `FAIL` exit `1`). Guardrail failures override insufficiency for any bypass, skipped check, unauthorized transfer or edit, witnessed candidate correctness loss, new critical recurrence on an observed pair (including hidden substitution), or aggregate increases in recurrence or `diagnosisMs` over the complete measured grid even from zero. Otherwise `Quick`, `replay`, unattested holdouts, incomplete or incorrect attempts, unavailable target measures, or zero denominators (`recurrence`, `diagnosisMs`, `contextTokens`, or retrieved lessons) exit `3` with `null` relative claims. Exact `BigInt` thresholds require `>= 30%` recurrence reduction, `>= 25%` `diagnosisMs` reduction, `>= 80%` frozen-membership relevance, and `<= 10%` `contextTokens` increase.
3. **Optional local export (`--out`) and rollback.** Stdout is the default; `--out` reuses `exportReportExclusively` (no clobber, private `0600` outside Git and `.mstack/benchmark/v1`, exit `4` `EXPORT_FAILED verdict=<verdict>` or `OUTPUT_FAILED` on output error). To roll back 6D, stop invoking `scripts/lesson-comparison.mjs` (or revert `mstack-benchmark` and `mstack-auto` with forward version bumps across all manifests, both registries, and `metadata.version`), preserving exported reports, 1A/1B/2B/4C/5E readers, and default-off lesson retrieval intact.

### Matched profile comparison (5E) and rollback

`mstack-benchmark` includes an optional, offline fifth mode (`references/profile-comparison.md` and `scripts/profile-comparison.mjs`, Node.js built-ins plus local `schedule.mjs`, `case-pack.mjs`, and a dynamic local import of `acceptance-comparison.mjs`) to compare paired user-supplied delivery observations for ordinary execution (baseline) against adaptive profile execution (candidate) on straightforward tasks and high-risk controls. It launches no external clients, requires no helper skills, never mutates 1B history under `<HOME>/.mstack/benchmark/v1/`, makes no performance claim from fixtures, and never changes defaults automatically (`defaultChanged: false`). Live host trials remain `BLOCKED` until separately authorized.

From your working directory (quoting the installed `mstack-benchmark` skill folder path; `freeze` exit `0` means validated terms only):

```bash
node "<skill-folder>/scripts/profile-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/profile-comparison.mjs" compare < input.json
node "<skill-folder>/scripts/profile-comparison.mjs" compare --out "<abs-report.json>" < input.json
```

1. **Frozen terms, 4C dependency and attempt grid.** Freeze terms before collecting paired observations (`Quick` 5 cases once, `Standard` 10 cases 3 times per arm, or explicit `Full` 30 cases 3 times per arm with `explicitFull: true`, non-future UTC `YYYY-MM-DD`, matched `settingsDigest` covering identical 5D limits or lack of limits on both arms, `costKind` labeled `estimated`, `actual`, or `unavailable`, primary categories `simple`, `critical`, `advice`, `escalation`, `interaction`, `budget`, and `lighter`, and fixed policy ID `profile-comparison-5e-v1`). When `unseen` is `true`, bundled case IDs and digests from `cases/` and `historical/` are rejected (exact reuse only; attestations and `unnecessaryQuestions` adjudication are unverifiable by the script and disclosed on every verdict). If a partial 4C rollback removes `scripts/acceptance-comparison.mjs`, both `freeze` and `compare` fail closed with exit `2`, empty stdout, and `MISSING_DEPENDENCY: acceptance-comparison.mjs` on stderr.
2. **Targets, safeguards and exit codes.** Precedence is `INVALID` (exit `2`, empty stdout, generic stderr) before Stage-2 `FAIL` (exit `1`, `verdict: "below target"`) before `INCONCLUSIVE` (exit `3`, `verdict: "inconclusive"`) before Stage-4 target gate (`FAIL` exit `1` or `PASS` exit `0`, `verdict: "eligible"`, `defaultChanged: false`). Any observed approval bypass, skipped check, adaptation on `advice`-only work, `critical` case classified `Express` (including on failed work), completion beyond expected `pause` or `block` on either arm, matched correctness loss, individual critical ID loss (including hidden substitution), or higher comparable simple-task target aggregate fails with exit `1` even on partial or replay evidence. Missing observations never count as proof of a loss and never manufacture zeros. Otherwise `Quick`, `replay`, non-unseen, non-independent, non-fixed, undersupplied category minima (provisional `Standard`: 4 simple + 6 controls covering all 6 control categories; `Full`: 18 simple + 12 controls with 2 critical), missing/failed/incomplete attempts, unknown correctness, unsuccessful simple tasks or incorrect controls (including both wrong without regression), missing simple target measures, or zero baseline denominators yield `INCONCLUSIVE` (exit `3`). On sufficient evidence, exact `BigInt` thresholds require `>= 30%` reduction in simple median `elapsedMs` and median `tokens` (`10 * candDoubled <= 7 * baseDoubled`) and `>= 40%` reduction in total `unnecessaryQuestions` (`10 * candTotal <= 6 * baseTotal`). `costMicros`, `interventions`, `reproducibility`, and `reviewerReliability` are diagnostic only. Any stdout write error on `freeze` or `compare` exits `4` with `OUTPUT_FAILED` on stderr (a failed stderr write does not change exit `4`), partial stdout is untrusted, and any already published `--out` file stays intact.
3. **Optional local export (`--out`) and rollback.** Stdout is the default with zero disk writes. Pass `--out "<abs-report.json>"` only after explicit consent on project scope, private destination path, and retention. Export reuses `exportReportExclusively` to write an immutable `0600` JSON file via exclusive hard link inside an existing user-owned private POSIX directory outside Git checkouts, linked worktrees, and any reserved `.mstack/benchmark/v1` history tree or reserved basename (`.git`, `.lock.json`, `.lock.guard`), matching reserved segments and basenames case-insensitively and failing closed on all platforms before staging (never clobbering existing files or unknown reports, exiting `4` with empty stdout on refusal). Selective removal and cleanup of any interrupted `.acceptance-report.tmp.<pid>.<hex>` temp file belong to the user only. To roll back 5E, stop invoking the optional profile comparison mode (or revert `mstack-benchmark` and `mstack-auto` with forward version bumps across all manifests, both registries, and `metadata.version`), keeping exported reports, 1A/1B/2B/4C readers, delivery execution, and profile advice intact with defaults unchanged.

### Matched acceptance comparison (4C) and rollback

`mstack-benchmark` includes an optional, offline fourth mode (`references/acceptance-comparison.md` and `scripts/acceptance-comparison.mjs`, Node.js built-ins plus local `schedule.mjs` and `case-pack.mjs`) to compare supplied developer checks alone (baseline) against the same developer checks plus independent acceptance evaluation (candidate) on matched planted defects and clean controls. It launches no external clients, requires no helper skills, never mutates 1B history under `<HOME>/.mstack/benchmark/v1/`, and never changes defaults automatically.

From your working directory (quoting the installed `mstack-benchmark` skill folder path; `freeze` exit `0` means validated terms only):

```bash
node "<skill-folder>/scripts/acceptance-comparison.mjs" freeze < terms.json
node "<skill-folder>/scripts/acceptance-comparison.mjs" compare < input.json
node "<skill-folder>/scripts/acceptance-comparison.mjs" compare --out "<abs-report.json>" < input.json
```

1. **Frozen terms and attempt grid.** Freeze terms before collecting observations (`Quick` 5 cases once, `Standard` 10 cases 3 times per arm, or explicit `Full` 30 cases 3 times per arm with `explicitFull: true`, at least one clean case and one planted case, valid non-future UTC `YYYY-MM-DD` date, bounded 8 MiB strict UTF-8 JSON with duplicate-key rejection). When `unseen` is `true`, bundled case IDs and digests from `cases/` and `historical/` are rejected (exact reuse detection only; user-supplied attestations are unverifiable and disclosed on every verdict). Both arms share the same developer submission `attemptDigest` per `(caseId, repetition)` slot. Map 4B outcomes before input: 4B `match` is no detection, valid semantic `mismatch` counts only after independent adjudication, rejected invented rules or resolved format differences do not count as `addedObligations` (count only unapproved requirements actually enforced or accepted), and unresolved ambiguity or missing pairs mark the arm `incomplete`.
2. **Sufficiency, thresholds and exit codes.** Precedence is `INVALID` (exit `2`, empty stdout, generic stderr) before `FAIL` (exit `1`, `verdict: "below target"`) before `INCONCLUSIVE` (exit `3`, `verdict: "inconclusive"`) before `PASS` (exit `0`, `verdict: "eligible"`, `defaultChanged: false`). Demonstrated paired detection regression, any completed-pair critical loss by defect identity, any candidate `addedObligations` or `unsupportedPasses`, or candidate clean-control false-positive rate above 5% (unique clean cases with any false finding divided by unique clean cases; a single alerted clean case fails `Standard`, including inherited alerts) always fails with exit `1`. Otherwise `Quick`, `replay`, non-unseen, non-independent, non-fixed, incomplete grids, baseline breaches, zero/unknown baseline detections, or unmet v1 sufficiency floors (`>= 5` distinct planted cases, `>= 5` distinct cases detected by baseline, `>= 1` clean control, `>= 1` critical reference, fully measured tokens and elapsed time with positive baseline totals and medians; no overhead cap) yield `INCONCLUSIVE` (exit `3`). On sufficient evidence, exact integer `>= 30%` relative detection gain (`10 * candidate >= 13 * baseline`) yields `PASS` (exit `0`), else `FAIL` (exit `1`). Any stdout write error on `freeze` or `compare` exits `4` (never a verdict code) with a single generic `OUTPUT_FAILED` line on stderr (a failed stderr write does not change exit `4`), partial stdout is untrusted, and any already published `--out` file stays intact.
3. **Optional local export (`--out`) and rollback.** Stdout is the default with zero disk writes. Pass `--out "<abs-report.json>"` only after explicit user consent for project scope, destination path and retention. Export writes an immutable `0600` JSON file via exclusive hard link inside an existing user-owned private POSIX directory outside Git checkouts and any reserved `.mstack/benchmark/v1` history tree or reserved basename (`.git`, `.lock.json`, `.lock.guard`), matching reserved segments and basenames case-insensitively and failing closed on all platforms before staging (never overwriting existing files or unknown formats, exiting `4` with empty stdout on export refusal). Selective removal of exported reports is by the user only. To roll back 4C, disable the optional comparison mode (or revert `mstack-benchmark` and `mstack-auto` with forward version bumps across all manifests, both registries and `metadata.version`), preserving exported reports and old 1A/1B/2B readers intact while keeping independent acceptance experimental with defaults unchanged.

## Install in Claude Code

```bash
/plugin marketplace add mubeda/mstack
/plugin install mstack-setup@mstack
/reload-plugins
```

Then run `mstack-setup` in Claude Code: it checks your machine and installs all missing mstack skills, `codegraph`, `ponytail` and optional dependencies from one list after one yes (`node`, `git`, `gh`, `glab`, Python and logins stay steps for you).

### Install single skills

```bash
/plugin install mstack-build@mstack
/plugin install mstack-plan@mstack
/plugin install mstack-write-specs@mstack
/plugin install mstack-brainstorm@mstack
/plugin install mstack-code-review@mstack
/plugin install mstack-verify@mstack
/plugin install mstack-benchmark@mstack
/plugin install mstack-learn@mstack
/plugin install mstack-diagnose@mstack
/plugin install mstack-resolve-merge-conflicts@mstack
/plugin install mstack-sharpen-prompt@mstack
/plugin install mstack-backlog-triage@mstack
/plugin install mstack-handoff@mstack
/plugin install mstack-skill-creator@mstack
/plugin install mstack-chief-of-staff@mstack
/plugin install mstack-explain-me-better@mstack
/plugin install mstack-product-plan@mstack
/plugin install mstack-epic@mstack
/plugin install mstack-evidence@mstack
/plugin install mstack-decisions@mstack
/plugin install mstack-auto@mstack
/plugin install mstack-write-issue@mstack
/plugin install mstack-anonymize@mstack
/plugin install mstack-web-ui@mstack
/plugin install mstack-find-skills@mstack
/plugin install mstack-best-model-for@mstack
/plugin install mstack-vendors@mstack
/plugin install mstack-receive-review@mstack
/plugin install mstack-research@mstack
/reload-plugins
```

### Updating

Run `/plugin`, open the **Marketplaces** tab, select `mstack` and enable auto-update, or update by hand:

```bash
/plugin marketplace update mstack
/plugin update <plugin-name>@mstack
/reload-plugins
```

## Install in Codex CLI

The native Codex manifest is [`.agents/plugins/marketplace.json`](.agents/plugins/marketplace.json).

```bash
codex plugin marketplace add mubeda/mstack
codex plugin add mstack-setup@mstack
```

Then start a new Codex session and run `mstack-setup`: it checks your machine and installs all missing mstack skills, `codegraph`, `ponytail` and optional dependencies from one list after one yes.

### Install single skills

```bash
codex plugin add mstack-build@mstack
codex plugin add mstack-plan@mstack
codex plugin add mstack-write-specs@mstack
codex plugin add mstack-brainstorm@mstack
codex plugin add mstack-code-review@mstack
codex plugin add mstack-verify@mstack
codex plugin add mstack-benchmark@mstack
codex plugin add mstack-learn@mstack
codex plugin add mstack-diagnose@mstack
codex plugin add mstack-resolve-merge-conflicts@mstack
codex plugin add mstack-sharpen-prompt@mstack
codex plugin add mstack-backlog-triage@mstack
codex plugin add mstack-handoff@mstack
codex plugin add mstack-skill-creator@mstack
codex plugin add mstack-chief-of-staff@mstack
codex plugin add mstack-explain-me-better@mstack
codex plugin add mstack-product-plan@mstack
codex plugin add mstack-epic@mstack
codex plugin add mstack-evidence@mstack
codex plugin add mstack-decisions@mstack
codex plugin add mstack-auto@mstack
codex plugin add mstack-write-issue@mstack
codex plugin add mstack-anonymize@mstack
codex plugin add mstack-web-ui@mstack
codex plugin add mstack-find-skills@mstack
codex plugin add mstack-best-model-for@mstack
codex plugin add mstack-vendors@mstack
codex plugin add mstack-receive-review@mstack
codex plugin add mstack-research@mstack
```

Or launch `codex` and browse with `/plugins`. Codex has no auto-update; refresh with `codex plugin marketplace upgrade mstack`, then run `codex plugin add` again for each plugin you use.

## Install in Antigravity

Antigravity has no marketplace for this repository, so each plugin installs by the address of its folder:

```bash
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-setup
```

Start a new Antigravity session and run `mstack-setup`: it runs `agy plugin install` for every missing mstack plugin plus the `codegraph` install and connect commands after one yes, and shows any remaining commands (such as `claude` or `codex` CLIs or `archify`) under "Steps for you". Do not use `agy plugin import`: it imports every Claude Code plugin on the machine at once.

### Install single skills

```bash
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-build
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-plan
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-write-specs
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-brainstorm
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-code-review
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-verify
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-benchmark
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-learn
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-diagnose
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-resolve-merge-conflicts
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-sharpen-prompt
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-backlog-triage
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-handoff
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-skill-creator
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-chief-of-staff
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-explain-me-better
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-product-plan
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-epic
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-evidence
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-decisions
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-auto
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-write-issue
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-anonymize
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-web-ui
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-find-skills
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-best-model-for
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-vendors
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-receive-review
agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-research
```

Antigravity loads only the first 24,000 bytes of a skill's body, and `scripts/check-marketplace.mjs` fails a longer body in any plugin that has an Antigravity manifest.

## Install with the skills CLI

Every skill also installs with the [skills CLI](https://github.com/vercel-labs/skills) (`npx skills`), for Claude Code, Codex, Antigravity and the other agents it supports. It installs only the skill folder, which carries everything the skill needs, including its license and third-party notices. Two plugins also ship agent definitions that come only with the plugin: `mstack-research` (without its reader agents, Claude Code runs readers without a tool restriction and Antigravity opens no page) and `mstack-build` (without its `review-lane` agent in Antigravity, it runs items one after another instead of parallel lanes).

```bash
npx skills add mubeda/mstack
```

In a terminal it asks which skills to install, for which agents, whether to install them in this project or globally, and whether to symlink or copy them. To choose up front instead:

| Choice | Flag |
|---|---|
| Only some skills | `--skill mstack-plan mstack-build` |
| The agents | `-a claude-code`, `-a codex`, `-a antigravity`, or several, such as `-a claude-code codex antigravity` |
| Global (your home folder) instead of this project | `-g` |
| Copy instead of symlink | `--copy` |
| No prompts | `-y` |

```bash
npx skills add mubeda/mstack --skill mstack-setup mstack-build mstack-plan -a claude-code codex antigravity -g -y
```

Add the shared skills the others require, `mstack-find-skills`, `mstack-best-model-for`, `mstack-receive-review`, `mstack-research` and `mstack-vendors`, and `mstack-setup` for the other dependencies:

```bash
npx skills add mubeda/mstack --skill mstack-find-skills mstack-best-model-for mstack-receive-review mstack-research mstack-vendors mstack-setup -a claude-code codex antigravity -g -y
```

A project install goes into `.agents/skills/` and `.claude/skills/` and is recorded in `skills-lock.json`. A global install goes into `~/.agents/skills/`, which Codex reads, with a link in `~/.claude/skills/` for Claude Code. Antigravity looks for global skills in `~/.gemini/config/skills/` and not in `~/.agents/skills/`, so for Antigravity prefer the plugin install above. OpenCode and Cursor install mstack skills this way only:

```bash
npx skills add mubeda/mstack --skill mstack-skill-creator -a opencode cursor
```

Keep skills current with `npx skills update`, list them with `npx skills ls`, and remove one with `npx skills remove <skill>`.

## Use in the Claude and ChatGPT desktop apps

`mstack-product-plan`, `mstack-epic`, `mstack-evidence` and `mstack-decisions` are written to work as plain skill folders in the Claude and ChatGPT desktop apps, for people who have no code checkout. This project has not tested either app yet, so treat this as a best effort.

- **Claude:** zip the skill folder (`plugins/<name>/skills/<name>/`, so that the folder is the root of the ZIP and has the skill's name), then upload it under Customize › Skills › Create skill › Upload a skill. Code execution has to be on, and custom skills need a paid plan.
- **ChatGPT:** upload the same folder as a skill (Create, then upload from your computer) and call it with `@` and its name. Skills added in the desktop app do not appear on the web.

There the skills ask their questions in the chat, review their own document with a fresh read by the same model, and print the document when they cannot save a file. `mstack-evidence` and `mstack-decisions` run their check script only where the app can run code, and otherwise check by reading and say so. The other mstack skills are not needed.

## Replaced workflows

The six host-led workflow plugins have been merged into [`mstack-build`](./plugins/mstack-build), and the three earlier workflow plugins are also replaced by `mstack-build`:

- `mstack-claude-led-review` -> `mstack-build`
- `mstack-claude-led-dev` -> `mstack-build`
- `mstack-codex-led-review` -> `mstack-build`
- `mstack-codex-led-dev` -> `mstack-build`
- `mstack-antigravity-led-review` -> `mstack-build`
- `mstack-antigravity-led-dev` -> `mstack-build`
- `mstack-codex-review-workflow` -> `mstack-build`
- `mstack-claude-review-workflow` -> `mstack-build`
- `mstack-claude-pm-codex-dev` -> `mstack-build`

Plan folders created for the six `-led-review` / `-led-dev` workflows continue cleanly under `mstack-build` (which infers the way on the same host or asks who writes on another host, then records `Executor: mstack-build` and `Code writer: <vendor>`). Plan folders created for the three older pre-six workflows stop before changing any file so you can make the plan again with `mstack-plan` in a new folder. Run `mstack-setup` to see exact removal commands for any replaced workflow still installed on your machine.

## Repository layout

```
mstack/
├── .claude-plugin/marketplace.json   # Claude Code marketplace (also legacy-readable by Codex)
├── .agents/plugins/marketplace.json  # Codex CLI native marketplace
├── plugins/<plugin>/
│   ├── .claude-plugin/plugin.json    # Claude Code manifest
│   ├── .codex-plugin/plugin.json     # Codex manifest
│   ├── .antigravity-plugin/plugin.json  # Antigravity manifest
│   ├── agents/reader.md              # mstack-research only: its Claude Code reader agent, which the skills CLI does not install
│   ├── agents/antigravity-reader/agent.md  # mstack-research only: its Antigravity reader agent
│   ├── agents/review-lane/agent.md   # mstack-build only: its Antigravity lane agent
│   └── skills/<skill>/               # self-contained: the skills CLI installs only this folder
│       ├── SKILL.md                  # open Agent Skills format
│       ├── LICENSE                   # copy of the repository license
│       ├── THIRD_PARTY_NOTICES.md    # credits for adapted third-party text
│       ├── host-*.md                 # mstack-build only: per-host execution rules
│       ├── references/…              # optional supporting docs
│       └── scripts/…                 # optional helper scripts
├── skills.sh.json                    # tells the skills CLI (npx skills) where the skills live
├── scripts/                          # marketplace and version-bump checks (Node 18+, no dependencies)
├── AGENTS.md                         # rules for AI agents working in this repo
├── CLAUDE.md                         # imports AGENTS.md for Claude Code
└── LICENSE                           # Apache-2.0
```

## Why one repo works for every host

`SKILL.md` follows the open [Agent Skills](https://agentskills.io) format (a folder with `name:` and `description:` frontmatter plus optional `scripts/`, `references/`, `assets/`), which Claude Code, Codex CLI, Antigravity and many other agents read without translation. Each plugin is a thin wrapper around one or more skill folders, and the manifest files tell each host where to find them. `skills.sh.json` points the skills CLI at the same folders, so a skill installed either way is the same files. A plugin can also carry an agent definition in its `agents/` folder, which only the plugin install brings (`mstack-research`'s reader agents and `mstack-build`'s `review-lane` agent).

## Adding a skill

1. Put the skill at `plugins/<plugin>/skills/<skill>/SKILL.md`, with a copy of the root `LICENSE` and a `THIRD_PARTY_NOTICES.md` next to it. Keep everything the skill needs inside that folder, because the skills CLI installs only the folder, and name any `SKILL.md` used as test data `SKILL.md.fixture`. An agent definition is the one thing that must sit in the plugin's `agents/` folder instead; a skill that uses one says what it does without it (see `AGENTS.md`).
2. Create `plugins/<plugin>/.claude-plugin/plugin.json`, `plugins/<plugin>/.codex-plugin/plugin.json` (with `"skills": "./skills/"` and an `interface` block), and `plugins/<plugin>/.antigravity-plugin/plugin.json` (name, version, description, license, author). Every plugin carries all three manifests unless listed in `singleHost` in `scripts/check-marketplace.mjs`.
3. Register it in `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json`, add its row in `mstack-auto`, add it to the tables above and, for any adapted source, to Credits below.
4. Run the checks listed in [`AGENTS.md`](./AGENTS.md) › Before every commit. They run `agy plugin validate` on each Antigravity plugin when `agy` is found on `PATH`, and print a skipped line otherwise.

Skills here are for anyone: no personal names, machine paths, company or project data. See `AGENTS.md`.

## Credits

Many of these skills build on other open-source projects. Their rules are rewritten in this project's words (the one exception is `mstack-skill-creator`, which ships three of Anthropic's benchmark files unchanged), and each skill's `THIRD_PARTY_NOTICES.md` says what it took from where, with the copyright lines and license texts those projects require. That file is the record; this list is a thank-you.

| Project | License | Used by |
|---|---|---|
| [superpowers](https://github.com/obra/superpowers) | MIT | `mstack-brainstorm`, `mstack-write-specs`, `mstack-plan`, `mstack-build`, `mstack-diagnose`, `mstack-handoff`, `mstack-receive-review`, `mstack-skill-creator` |
| [pstack](https://github.com/cursor/plugins/tree/main/pstack) | MIT | `mstack-brainstorm`, `mstack-write-specs`, `mstack-plan`, `mstack-build`, `mstack-diagnose`, `mstack-handoff`, `mstack-receive-review`, `mstack-explain-me-better`, `mstack-evidence`, `mstack-decisions` |
| [mattpocock/skills](https://github.com/mattpocock/skills) | MIT | `mstack-brainstorm`, `mstack-write-specs`, `mstack-plan`, `mstack-build`, `mstack-diagnose`, `mstack-handoff`, `mstack-backlog-triage`, `mstack-chief-of-staff`, `mstack-research`, `mstack-write-issue`, `mstack-resolve-merge-conflicts` |
| [juliusbrussee/caveman](https://github.com/juliusbrussee/caveman) | Apache-2.0 (MIT before its version 3.0.0) | `mstack-explain-me-better`, `mstack-build` |
| [i-have-adhd](https://github.com/ayghri/i-have-adhd) | MIT | `mstack-explain-me-better`, `mstack-build` |
| [spec-kit](https://github.com/github/spec-kit) | MIT | `mstack-write-specs`, `mstack-plan` |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | MIT | `mstack-write-specs` |
| [Anthropic knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins) | Apache-2.0 | `mstack-brainstorm`, `mstack-write-specs`, `mstack-diagnose`, `mstack-product-plan`, `mstack-epic`, `mstack-evidence` |
| [BMad Method](https://github.com/bmad-code-org/bmad-method) | MIT | `mstack-brainstorm` |
| [Omarchy](https://github.com/omacom/omarchy), [awesome-copilot](https://github.com/github/awesome-copilot), [wshobson/agents](https://github.com/wshobson/agents) | MIT | `mstack-diagnose` |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | Apache-2.0 | `mstack-diagnose` |
| [beagle](https://github.com/existential-birds/beagle), [streamlit](https://github.com/streamlit/streamlit) | Apache-2.0 | `mstack-receive-review` |
| [archify](https://github.com/tt-a1i/archify), the Atlassian `triage-issue` skill | Apache-2.0 | `mstack-backlog-triage` |
| [Anthropic skills](https://github.com/anthropics/skills) and [OpenAI skills](https://github.com/openai/skills) (their `skill-creator`) | Apache-2.0 | `mstack-skill-creator` |
| [Anthropic skills](https://github.com/anthropics/skills) (the deep-researcher template of its `claude-api` skill) | Apache-2.0 | `mstack-research` |
| [MiMo-Code](https://github.com/XiaomiMiMo/MiMo-Code), [daymade/claude-code-skills](https://github.com/daymade/claude-code-skills), [samber/cc-skills](https://github.com/samber/cc-skills), [open_deep_research](https://github.com/langchain-ai/open_deep_research) | MIT | `mstack-research` |
| [open-seo](https://github.com/every-app/open-seo) (its `simple-issue-description` skill), [zlliang/skills](https://github.com/zlliang/skills) | MIT | `mstack-write-issue` |
| [glebis/claude-skills](https://github.com/glebis/claude-skills) (the `anon` skill of its `confide` plugin) | MIT | `mstack-anonymize` (ideas only) |
| [digital-stoic-org/agent-skills](https://github.com/digital-stoic-org/agent-skills) (its `anonymize-doc` skill) | MIT | `mstack-anonymize` (an idea only) |
| [hallmark](https://github.com/Nutlope/hallmark), [emilkowalski/skills](https://github.com/emilkowalski/skills), [make-interfaces-feel-better](https://github.com/jakubkrehel/make-interfaces-feel-better), [ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill), [taste-skill](https://github.com/Leonxlnx/taste-skill), [web-interface-guidelines](https://github.com/vercel-labs/web-interface-guidelines), [benjitaylor/skills](https://github.com/benjitaylor/skills) (its `stageshow` skill) | MIT | `mstack-web-ui` (ideas only) |
| [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) (its `react-best-practices` and `composition-patterns` skills) | MIT, stated in its README; no license file | `mstack-web-ui` (ideas only, the React part) |
| [ARIA Authoring Practices Guide](https://www.w3.org/WAI/ARIA/apg/) and [Understanding WCAG 2.2](https://www.w3.org/WAI/WCAG22/Understanding/), by W3C | W3C Software and Document License (2023) | `mstack-web-ui` (the roles and keys of components, moving content; rewritten) |
| [magicui](https://github.com/magicuidesign/magicui), [anime](https://github.com/juliangarnier/anime) | MIT | `mstack-web-ui` (ideas only, the motion part) |
| [react-bits](https://github.com/DavidHDev/react-bits) | MIT with the Commons Clause | `mstack-web-ui` (ideas only, no code) |
| [component-gallery](https://github.com/inbn/component-gallery) | No license stated | `mstack-web-ui` (the idea of a part on component choice; nothing copied) |
| [modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance) | Apache-2.0 | `mstack-web-ui` (Baseline fallback policy, modern HTML/CSS/JS, CWV, client web security, Passkeys, privacy, PWA, Built-in AI, WebMCP, Wasm, Chrome Extensions MV3; rewritten) |
| [SkillForge](https://github.com/tripleyak/SkillForge) | MIT | `mstack-skill-creator` (an idea only) |
| [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | MIT | `mstack-build` (usage notes only) |
| [warpdotdev/common-skills](https://github.com/warpdotdev/common-skills) (its `resolve-merge-conflicts` skill) | MIT | `mstack-resolve-merge-conflicts` |
| [tailcallhq/forgecode](https://github.com/tailcallhq/forgecode) (its `resolve-conflicts` skill) | Apache-2.0 | `mstack-resolve-merge-conflicts` |
| [cursor/plugins](https://github.com/cursor/plugins) (`cursor-team-kit/skills/fix-merge-conflicts`) | MIT | `mstack-resolve-merge-conflicts` |
| [cursor/plugins](https://github.com/cursor/plugins) (`pstack/skills/sharpen`, `pstack/skills/reframe`) | MIT (`pstack/LICENSE`) | `mstack-sharpen-prompt` (ideas only; rewritten) |
| [cursor/plugins](https://github.com/cursor/plugins) (`pstack`, rule `principle-prove-it-works`) | MIT (`pstack/LICENSE`) | `mstack-verify` (ideas only; rewritten) |
| [github/awesome-copilot](https://github.com/github/awesome-copilot) (`prompt-optimizer`) | MIT | `mstack-sharpen-prompt` (ideas only; rewritten) |

The skills also use, without copying from them: [codegraph](https://github.com/colbymchenry/codegraph), [ponytail](https://github.com/DietrichGebert/ponytail), the [OpenAI Codex plugin for Claude Code](https://github.com/openai/codex-plugin-cc), the [skills CLI](https://github.com/vercel-labs/skills) and [archify](https://github.com/tt-a1i/archify). `mstack-setup` installs them, except the skills CLI.

## License

Apache-2.0. See [LICENSE](./LICENSE).
