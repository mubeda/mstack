# AGENTS.md for mstack

Instructions for AI agents (Codex reads this file; Claude Code reads it through `CLAUDE.md`).
This repo ships Claude Code, Codex and Antigravity plugins. The "code" is mostly `SKILL.md` files and their
`references/` and `scripts/`, which other agents execute as instructions. A wrong sentence here
is a bug in production.

Keep this file within the default 32 KiB project instruction budget. Before editing a skill,
read its section and the sections for affected callers in [the maintenance guide](docs/skill-contracts.md)
where present. Keep detailed behavior and rollback procedures there. Include that guide
in the reference sweep. Check the current branch and working tree before editing.

## Public repository: no personal or company data

This repository is open source and its skills are for anyone. Never commit anything tied to one
person's machine, employer or projects: names of people, companies, customers or internal
products; private hostnames, IPs or URLs; absolute home paths (`/home/<name>`, `/Users/<name>`);
ticket keys, internal project codes, tokens or credentials. Address the reader as "the user" and
refer to a skill's own files relative to the skill folder. Before every commit, grep the added
lines for these and run a secret scanner (for example `gitleaks`) if one is installed.

The one exception is third-party attribution. When a skill adapts text from another project,
credit it in that skill's `THIRD_PARTY_NOTICES.md` (inside the skill folder, so it ships with
every install, plugin or skills CLI) with the copyright line and license text that project's license requires. Rewrite
adapted rules in your own words. Copy nothing from a source that has no license.

Every skill reaches Antigravity through `mstack-vendors`, as it reaches Claude and Codex, using the read-only reviewer and copy-developer `agy -p` commands documented there; eval runs and tests of this repository may also start an Antigravity session to test skills on that host. No skill uses Antigravity as a raw model proxy or uses its sign-in tokens outside the `agy` client. For plugin installation, development and test agents print `agy plugin install` for the user instead of running it; the installed `mstack-setup` skill is the exception that belongs to a user's own session and runs `agy plugin install` there after the user's yes.

## Skills install two ways

Support both plugin installs and `npx skills add mubeda/mstack` via `skills.sh.json`.
The CLI ships only `plugins/<plugin>/skills/<skill>/`. Keep references, scripts, notices and
a copy of the root LICENSE there. Never depend on paths outside it. Plugin agent definitions
live in `agents/`. Document the fallback when they are absent. See [install rules](docs/skill-contracts.md#skills-install-two-ways)
for agent tools, host restrictions, validators and consent.

- Name test fixtures `SKILL.md.fixture`. Keep each Antigravity skill body within 24,000 bytes.
- Keep host-specific commands in the host table. Delegate installs to `mstack-setup` and
  skill discovery to `mstack-find-skills`. Preserve the documented exceptions.

## Files mstack-build owns and shares

Keep sections 0–9 stable. Edit rules in their owning reference or host file. Keep references
host-neutral and verify heading links with the shape test. Read the [build contracts](docs/skill-contracts.md#files-mstack-build-owns-and-shares)
before changing these files.

- `scripts/acceptance-design.mjs` is shared two ways byte-identically between `mstack-build` and `mstack-verify`.
  Keep `acceptance-design.md`, `acceptance-evaluation.md` and `acceptance-evaluation.mjs` aligned.
- Mirror `scripts/specialize.mjs` from code review. Mirror `plan-format.md`, `risk-recommendation.mjs`
  and `risk-recommendation.md` from `mstack-plan` into `mstack-build`. Keep recommendations advisory unless delivery gates are active.
- Preserve obligations and history on rollback. For `profile-execution.md`, `strict-profiles.md` and
  `profile-policy.mjs`, require a v2-aware reader for `resume-v2` (0.1.8 blocks v2).
  For `budgets.md` and `budget.mjs`, require a v3-aware reader for `resume-v3` (0.1.9 blocks v3).
  Keep amounts private and pause when meters are unavailable.
- Change all scenario coverage readers together. Keep these copies byte-identical.
  - `plugins/mstack-plan/skills/mstack-plan/scripts/scenario-coverage.mjs`
  - `plugins/mstack-build/skills/mstack-build/scripts/scenario-coverage.mjs`
  - `plugins/mstack-verify/skills/mstack-verify/scripts/scenario-coverage.mjs`
- Keep `scripts/factory-input.mjs` and `scripts/factory-verification.mjs` identical in verify and build. Each skill owns its own `scripts/factory.mjs` entry point. See [factory contracts](docs/skill-contracts.md#portable-factory-results-checks-and-recovery).
- Build and verify share `scenario-evidence.md` and `scenario-summary.mjs`. On rollback,
  explicitly withhold scenario verdicts. Readers that lose coverage support must refuse v1 plans.

`references/codegraph.md` is shared five ways: `mstack-plan`, `mstack-write-specs`, `mstack-diagnose`, `mstack-backlog-triage` and `mstack-build` ship identical copies of the codegraph steps, and `check-marketplace.mjs` fails when a copy differs from `mstack-plan`'s or is missing. Each `SKILL.md` only points at it; no codegraph command is written into a `SKILL.md`.

## Shared skills

Use each shared skill’s own contract. Read [shared skill calls](docs/skill-contracts.md#shared-skill-calls)
before editing dependencies, prompts, results or fallback behavior. Keep vendor commands in
`mstack-vendors`, review processing in `mstack-receive-review`, and external research in
`mstack-research`. Resolve inline results internally and show required warnings and questions.
Direct calls still print the full result block.

A change to a shared skill's input or result block is a change to every caller (sweep rule 1). Model names appear only in `mstack-best-model-for`'s table, in reviewer questions and in reviewer defaults, in a rule that excludes one named model, and in an eval case as test input or as the expected answer. `mstack-build` takes its developer-model options from `mstack-best-model-for` at run time, so no developer model name is written into its skill text.

One client is enough (decided by the user, 2026-11-24): mstack works with one of Claude Code, Codex and Antigravity installed. A part that needs another vendor's client is optional and falls back (a same-vendor fallback review with a warning). Only a choice that explicitly asks another vendor to write the code needs that vendor's client: (a) in `mstack-build`, if another vendor is unavailable, this session's own writer choice is always available and runs with its fallback review; (b) a required mstack skill is not a vendor requirement, because it installs in the one host the user has. `mstack-build`'s `--part common` preflight never requires another vendor's client.

GitLab merge requests and issues use `references/forge.md` and the read-only `scripts/forge.mjs`. Edit the copies in `mstack-backlog-triage` and mirror them byte-for-byte in `mstack-code-review`, `mstack-receive-review`, `mstack-write-issue` and `mstack-build`. The marketplace check enforces both files. GitLab issue handoffs carry inert markers. The caller validates them against the approved action, project and body before constructing a write. Keep the GitHub forms separate and never fall back across hosts.

### Planning and review

Keep the product format mirrors synchronized. Check the guide for product planning exceptions,
vendor selection, issue drafts, anonymization, web UI, merge conflicts and prompt rewriting.

`mstack-write-specs` writes new specifications in `Scenario format: v1` with a positive integer `Revision:`, permanent scenario IDs (`#### Scenario: R<n>-S<m> <name>`), and a required `## Scenario history v1` ledger (`### Highest issued` and immutable `### Retired scenarios` tables) validated read-only by `scripts/check-scenario-ids.mjs` (Node.js built-ins only; rules in `references/spec-ids.md`). Unmarked legacy specs without IDs stay supported without compulsory edits, and voluntary legacy upgrades pass `--legacy` for the unversioned previous snapshot. A change to the `Scenario format: v1` header, ledger tables, snapshot parser, or CLI exit words (`valid transition`, `unchecked transition`, `legacy`) is a change to `references/spec-ids.md`, `references/spec-template.md`, `scripts/check-scenario-ids.mjs`, `plugins/mstack-write-specs/tests/scenario-ids.test.mjs`, `plugins/mstack-plan/skills/mstack-plan/scripts/scenario-coverage.mjs`, `plugins/mstack-build/skills/mstack-build/scripts/scenario-coverage.mjs`, `plugins/mstack-verify/skills/mstack-verify/scripts/scenario-coverage.mjs`, `plugins/mstack-plan/tests/scenario-coverage.test.mjs`, `plugins/mstack-verify/tests/scenario-verdicts.test.mjs`, and `README.md`. To roll back scenario-ID assignment, land a new reverting commit with a forward version bump across all three `mstack-write-specs` manifests, both registries, and marketplace `metadata.version` that disables new ID assignment while preserving all existing scenario IDs, retired numbers, and `## Scenario history v1` ledgers intact in existing specifications.

`mstack-code-review` runs independent read-only reviews with general review as the default and opt-in specialization per run (`references/specialization.md`, `scripts/specialize.mjs`). Build prompts before the first launch, keep sibling outputs private and disclose fallback to general review. Specialization is never persisted. For rollback, restore general review and bump versions forward for review and routing.

### Lessons and corrections

- Keep `mstack-learn` optional. Separate capture (`capture-on`, `capture-off-status`, `capture-proof`) from retrieval.
  Follow `references/retrieval.md` and callers’ `optional-lessons.md` for `retrieval-status`, `retrieval-off-status`, `retrieval-on`, `retrieval-off` and `retrieve`.
- Keep `mark-stale` and `reverify-lesson` direct-only under `references/outcomes.md`.
  Follow `references/failure-classification.md` for `classify`, `Lesson suggestions: on` and `clarify-instruction`.
- Manual generalization in `mstack-skill-creator` requires separate development permission after a proposal.
  See `references/regression-proposals.md` and `scripts/regression-receipt.mjs`.
- Preserve the independent review gate in `references/correction-review.md` and the proposal-only boundary in `references/simplification.md`.

### Benchmark compatibility

`mstack-benchmark` keeps matched comparisons and private local history opt-in. Its test suite requires Node.js 18.18+.
Keep `focus-map.mjs` identical to the review specialization helper for review mode comparisons.
Preserve older readers, authorized reports and defaults on rollback. Check these pairs together.

- For acceptance comparison rollback, disable the optional mode in `references/acceptance-comparison.md` and `scripts/acceptance-comparison.mjs`.
- Profiles use `references/profile-comparison.md` and `scripts/profile-comparison.mjs` with `profile-comparison-5e-v1`.
- Lesson retrieval uses `scripts/lesson-comparison.mjs` with `lesson-comparison-6d-v1`.
- Corrections use `references/correction-comparison.md` and `scripts/correction-comparison.mjs` with `mstack-correction-7c-v1`.
- Keep `references/instruction-simplification.md` aligned with `simplify-freeze`, `simplify-bind`, `simplify-preview` and `simplify-compare`.
  Require 60 separate trial receipts with unique `gradingDigest` values across 20 distinct case-and-snapshot 7B `termsDigest` bindings.
  Preserve separate digest domains `mstack-simplify-cases-7d-v1`, `mstack-simplify-7d-v1` and `mstack-simplify-result-7d-v1`.

The optional `mstack-benchmark` pilot preflight (`scripts/preflight.mjs`, `references/preflight.md`) uses the local strict parser from `scripts/acceptance-comparison.mjs`. Keep it separate from live `preflight-prompts`. It reads aggregate pilot data on stdin and reports feasibility on stdout without starting clients, changing comparison rules or writing history.

### Model selection

Keep observation, advice and selection opt-in. Read the guide for the rollback procedure for each operation.

- Increment 8A stores `observations-<project>.json` via `observations.mjs` under `references/observations.md`. Never migrate records on downgrade.
- Increment 8B defines `qualify` in `references/model-evidence.md`. Treat thresholds as provisional reproducible filters.
- Increment 8F pairs `references/preference-comparison.md` with `scripts/preference-comparison.mjs`. Keep prior comparisons readable on rollback.
- Increment 8E covers `qualify-team` and `select-team` in `references/model-teams.md`. Preserve the static fallback on rollback.
- Increment 8D covers `select` in `references/model-preferences.md`. Restore static selection on rollback.
- Increment 8C keeps `advise` advisory under `references/model-advice.md`. Preserve observations on rollback.

## The routing table of mstack-auto

`mstack-auto` picks the skill for a prompt from the table under `## Routing table` in `plugins/mstack-auto/skills/mstack-auto/SKILL.md`. Keep it true in the same change that touches a skill:

- **A skill is added:** add its row (when it applies, the hosts it runs in, the next skill of its chain, and for a skill of one host its counterpart on another host).
- **A skill is removed:** remove its row, and its name from every other row's chain and other-host cells.
- **A skill changes what it is for, where it sits in a chain, or which hosts it runs in:** change its row, and the "Choose" rules of that file when they name the skill.

Bump `mstack-auto` with every such change. `check-marketplace.mjs` fails when a plugin of either registry or with an Antigravity manifest has no row (`mstack-auto` itself needs none), or a row names a skill that is no such plugin. It cannot tell whether a row is right: read the row against the skill's description, in your own words, never as a copy of it.

## Git and pull requests

- `main` is the default branch. Work on a branch, push it, and open a pull request. Merge `main`
  into the branch when it moves.
- Before switching branches or editing, check which branch is checked out (`git status -sb`).
- Commit, push or open a pull request only when the user explicitly asks for that step.
  Approving something else (a draft, a plan, a list of fixes) is not consent.
- Never merge a pull request before its review bots have finished. Wait until every automated
  review on it reports a result, process each finding, and merge only then. A review that arrives
  after the merge costs a second pull request.

## Before every commit

1. **Run the checks.**
   ```bash
   git fetch origin main
   node scripts/check-version-bumps.mjs
   node scripts/check-marketplace.mjs
   ```
   `check-marketplace.mjs` runs `agy plugin validate` on every plugin with an Antigravity manifest when a file
   named `agy` is found on `PATH` (an `agy.exe` or `agy.cmd` on Windows is not looked for, so the step is skipped there), and prints `Antigravity validator step skipped: agy was not found on PATH` otherwise.
2. **Bump the version of every plugin you changed.** Claude Code and Codex only pick up a plugin
   change when its version changes. Change it everywhere it appears: its entries in `.claude-plugin/marketplace.json`
   and `.agents/plugins/marketplace.json`, the plugin's `.claude-plugin/plugin.json`, its
   `.codex-plugin/plugin.json` and its `.antigravity-plugin/plugin.json`. Every plugin has all three
   manifests except the single-host plugins in the `singleHost` table of `scripts/check-marketplace.mjs`,
   which have only their host's manifest and registry entry; an Antigravity-only plugin has no registry entry. A plugin already bumped on this branch
   (not yet on `main`) needs no second bump for later fixes in the same pull request. After
   merging `main`, a plugin bumped on both sides needs a version above both parents.
   Also raise the marketplace's own `metadata.version`, to the same value in `.claude-plugin/marketplace.json`
   and `.agents/plugins/marketplace.json`, the minor number when a plugin is added or removed and the patch
   number otherwise.
   `check-version-bumps.mjs` fails when a changed plugin's version, or the marketplace version, is not higher than `main`'s;
   `check-marketplace.mjs` fails when the copies of a version disagree.
3. **Run the outside-the-diff sweep** (below).
4. **Get a second-opinion review before any commit the user asks for**, from a reviewer in another
   session or from another vendor (for example a read-only Codex review from Claude Code). Let the
   user choose which findings to fix. The sweep below stays your job: a reviewer gets sweep
   instructions only where it accepts them. For example, `codex exec review --uncommitted`
   rejects a custom prompt and only reads the repository's instructions.

## The outside-the-diff sweep

A diff shows the lines you changed, never the lines your change made false: another skill that
reads the field you moved, a reference file that still describes the old behavior, an example
that teaches the old shape. Every review that reads only the diff misses them. Run these six
checks before committing:

1. **Sweep every reference to a thing whose meaning changed**, such as a tool or parameter, a
   heading a skill searches for, a reference-file name, a step number or a label. Search for it by name
   (`rg -n <name>`) across all of `plugins/` (each `SKILL.md` *and* its `references/` and
   `scripts/`), `README.md` and `AGENTS.md`, and re-read every hit against the new
   meaning. Skills share contracts, because a value one skill writes, others read. A change to what a skill is for, to its place in a chain or to its hosts is also a change to its row in `mstack-auto`'s routing table. **When you widen or
   narrow a list** (the texts a check scans, the fields a step reads, the skills a preflight
   requires), also search for each *old* member by name. Sub-rules often restate one member
   instead of pointing at the list, and updating the list's definition leaves them behind.
2. **Every instruction must work against the real tool.** Check each tool call's parameters
   against the tool's actual schema, and each install command against the real source. Check
   every variant the skill handles, not the first one. Never write a tool, parameter, command,
   file or step into a skill that you have not seen this session. Reviewers usually cannot call
   the live tool, so put the evidence in the pull request description (the call, its result,
   the date), or they will report the claim as unverified. **A name can resolve to more than one
   tool.** For example, Claude Code's built-in `code-review` skill reviews a path, but the
   official `code-review` plugin command only reviews a pull request and comments on it. Name the
   one the skill means, and say what to do when only the other one is available.
3. **Re-read every sentence you touched, whole, and the examples next to it.** Rewording carries
   the old claims forward, and agents copy examples as faithfully as they follow rules.
4. **Review the branch, not the last commit.** Read both `git diff origin/main...HEAD` and
   `git diff HEAD` (staged and unstaged), so a line made false by an earlier commit is still in
   view. When a second-opinion reviewer accepts instructions, tell it explicitly to check
   unchanged text in other plugins and reference files that names a changed field, tool or
   heading. When it does not, that check is yours alone.
5. **Handle what the previous version saved.** A resume will meet values written by the old
   version whenever you change what a saved value means: a choice recorded in a planning file, a
   checkpoint status, a file name a resume looks for. State what the skill does with each old
   value. Never treat an old value as consent to new, wider behavior: ask once instead.
6. **When a step starts writing a file, find everything that tracks that file.** That includes
   hashes, identities and checkpoints recorded for it, any "preserve" or "never rewrite" rule,
   and any staleness check that compares against it. Search for the file name and update every
   hit.

Report the sweep in the hand-over, e.g. "swept `check-required-skills`: 3 files checked, 2 updated".

## Fixing review findings

A finding names one place; the same mistake usually sits in its siblings too.

- **Fix the kind of mistake, not only the line.** Name the mistake in general terms first. Then
  search for every other place with the same shape: sibling bullets in the same rule, other steps
  that do the same thing, the reference files that describe it, and other plugins. Fix them in
  the same change, and report it like the sweep.
- **When you add or tighten a rule in this file, apply it to the existing text.** Search the repo
  for text that breaks the new rule and fix it in the same change.

## Hand-over report

```
Did:      <what changed, in one or two sentences>
Verified: <command + real outcome, e.g. check-marketplace.mjs → passed; the sweep result>
Skipped:  <anything not run, and why, or "none">
Noticed:  <unrelated problems found and deliberately not fixed, or "none">
```

Never report a check as passing that you did not run.
