# Changelog

## v0.21.24 — 2026-12-30

### Connect a runner to mstack

- Request structured build and verification results on Claude Code, Codex or Antigravity. Generate a human-readable summary with only approved evidence references.
- Check the current commit, approved scope, independent verification, CI, reviews and budgets before presenting work for acceptance. A planned manual check stays visibly unverified.
- Check provider restrictions and host capabilities before sharing work. Select additional component checks and confirm downstream evidence across repositories.
- Reconcile interrupted commits, pushes, pull or merge requests and replies against fresh observations before retrying.

These features are opt-in. Existing workflows need no migration. The runner remains responsible for authentication, durable records, publication and release decisions. The offline examples use simulated observations. Live unattended delivery across all three hosts remains untested.

See the [runner guide](https://github.com/mubeda/mstack/blob/v0.21.24/docs/factory.md) and [full comparison](https://github.com/mubeda/mstack/compare/v0.21.23...v0.21.24).

## v0.21.23 — 2026-12-23

### Start mstack-build when nobody can answer its questions

- A request to `mstack-build` 0.1.22 can now say `Nobody can answer questions in this run.` and carry the start answers: the writer, the mode, the reviewers and models, and the approval of commits, push and pull request. The run then asks nothing. Issue [#82](https://github.com/mubeda/mstack/issues/82).
- Where no writer is named, recorded or inferred, this session writes. Where the request leaves the mode, the reviewers or a model open, the run takes the recommended choice and never an expensive model you did not name.
- A missing approval or an unclear requirement is never guessed. The run finishes the work that does not depend on it, keeps it on the local branch, and stops without a push.
- Such a run ends with a `## mstack-build result` block. It says `delivered` or `stopped`, what was and was not delivered, and each open question with the words that settle it.
- On GitHub and on GitLab, the approval of one pull request or merge request in the request also covers the title and description the run writes.
- Replies to review comments stay drafts in the report, unless the request says `Replies to review comments are approved`.

In such a run commits, the push and the pull request always need their approval in the request, also in a repository whose rules do not restrict them. Ordinary runs ask the same questions as before. No migration is required.

[Compare v0.21.22 with v0.21.23](https://github.com/mubeda/mstack/compare/v0.21.22...v0.21.23)

## v0.21.22 — 2026-12-22

### Current models, and Claude reviews that count again

- `mstack-best-model-for` 0.1.14 answers with Claude Opus 5.6 and Sonnet 5.6. Their ids need Claude Code 2.1.354 or later. The full id of `fable` is now given too, so `mstack-build` 0.1.21 can run it as a developer you name.
- In Antigravity the cheap tier is now `gemini-helium-low` and the standard tier `gemini-helium-medium`. Hydrogen is the fallback below Helium. Gemini 3.8 Flash and Gemini 4 Argon left the table: a user who names one still gets an answer, which says that its price and efforts are not listed.
- `mstack-code-review` 0.1.6 says so under its reviewer table when you pick a Gemini model whose price and efforts are not listed.
- Every `claude -p` command now names its session. Without a name Claude Code starts a small second model beside the one asked for, and the skills then rejected a valid review as a run on another model. This changes `mstack-vendors` 0.1.4, `mstack-epic` 0.1.3, `mstack-product-plan` 0.1.3 and `mstack-skill-creator` 0.3.21.
- Six long skills now say near the top to read the file again after a context compaction, because Claude Code then keeps only the first 5,000 tokens of a skill: `mstack-build` 0.1.21, `mstack-plan` 0.3.15, `mstack-learn` 0.1.10, `mstack-diagnose` 0.3.6, `mstack-research` 0.1.4 and `mstack-anonymize` 0.1.3.

`mstack-benchmark` 0.1.16 and `mstack-web-ui` 0.3.1 change only tests and evals. No migration is required.

[Compare v0.21.21 with v0.21.22](https://github.com/mubeda/mstack/compare/v0.21.21...v0.21.22)

## v0.21.21 — 2026-12-18

### Check the workspace before starting or resuming a plan

- `mstack-build` 0.1.20 checks the selected checkout and branch before plan work begins. It checks the local origin only when you explicitly select one.
- The coordinator rechecks the checkout and commit before launching workers, applying patches and committing changes. It verifies the resulting history and files before accepting an integration.
- If the workspace changes, the build stops and explains how to recover. It leaves your edits, stashes and linked worktrees in place. A successful check still requires the usual approvals.

Both plugin and standalone installations include the diagnostic. Existing plans need no migration. For an external plan that points to a different checkout, explicitly select the intended linked worktree on fresh intake before retrying.

[Compare v0.21.20 with v0.21.21](https://github.com/mubeda/mstack/compare/v0.21.20...v0.21.21)

## v0.21.20 — 2026-12-17

### Regression tests for ready-work selection and JSON parsing

- Check UTF-8 byte limits for strings, buffers and typed arrays, including views into larger buffers.
- Verify that sibling containers share the same nesting depth and that deeper containers respect the configured limit.
- Check that the 256-character write-path limit includes separators.
- Distinguish an active task that exactly fills the budget from a reservation that exceeds it or causes arithmetic overflow.

This release adds ten tests to the offline quality suite. Installed skills, runtime behavior and defaults are unchanged. No migration is required.

[Compare v0.21.19 with v0.21.20](https://github.com/mubeda/mstack/compare/v0.21.19...v0.21.20)

## v0.21.19 — 2026-12-17

### Offline quality and benchmark tools

- Compare task context, lesson retrieval, acceptance coverage and review results using repository tools and synthetic fixtures.
- Replay a dependency-aware schedule, check evaluation evidence, and exercise proposal screening, project scope, interrupted delivery and cross-project consent offline.
- Reuse the linked audit validator and Java syntax-tree checks in [the instrument guide](https://github.com/mubeda/mstack/blob/v0.21.19/scripts/quality/instruments/README.md). A structural match can flag repeated examples. Independent review is still needed to judge whether the reasoning is different.

These are developer tools in the source archive. Installed skills and their defaults are unchanged. No migration is required. The included examples are for regression testing and must be excluded from future blind studies. Private trial inputs, keys and reviewer responses stay outside the release.

[Compare v0.21.18 with v0.21.19](https://github.com/mubeda/mstack/compare/v0.21.18...v0.21.19)

## v0.21.18 — 2026-12-16

### Clean ticket attachments, verify results and keep placeholders consistent

`mstack-anonymize` 0.1.2 adds opt-in local text extraction for PDF and image attachments, a deterministic post-check, consistent placeholders across runs, and wider ticket form coverage. `mstack-auto` 0.1.34 and `mstack-find-skills` 0.2.16 update their routing and matching entries for these capabilities. Issues [#73](https://github.com/mubeda/mstack/issues/73), [#74](https://github.com/mubeda/mstack/issues/74), [#75](https://github.com/mubeda/mstack/issues/75) and [#76](https://github.com/mubeda/mstack/issues/76).

- Pass `--extract` to extract text locally from verified PDF, PNG, JPEG, TIFF and WebP files with `pdftotext`, `pdftoppm` and `tesseract` in a private temporary folder without a shell, bounded by size and page caps. The script outputs cleaned Markdown only, withholds originals and metadata, reports partial empty pages on mixed PDFs, and exits non-zero when a tool is missing, fails, exceeds a cap or yields no text. Without `--extract`, binary files remain refused. Attachment filenames in metadata also replace terms-file and JSON-learned names, including hyphen and underscore forms.
- Repeat `--terms` to apply multiple deny lists and pass `--check` to verify required UTF-8 terms lists and scan rendered output for remaining form matches and whole-word, case-insensitive terms. Terms-list errors (missing, unreadable, invalid UTF-8 or skipped lines) fail closed with exit 3 and counts only before input, state or lock creation. Remaining-value findings release any temporary state lock taken to read state and fail closed with exit 3 and counts only with no output, stdout or state change.
- Pass `--placeholder-state <file>` to assign consistent placeholders across separate runs using HMAC-SHA256 with a local 32-byte secret (lowercasing dictionary-derived types) and no original values or reverse map. The state file is refused inside any Git work tree or repository and on Windows, requires current-user ownership and mode `0600`, protects both the state file and its `.lock` file from output aliases, and replaces state via temp-file fsync and rename before writing output bytes.
- Default form rules now cover `@name` (including single-character handles), `[~name]` and `[~accountid:...]` mentions, single-label host names after `host`, `server`, `node` or `hostname` (including quoted or `:`/`=` separators, excluding `/` paths and prose stopwords, plus JSON keys and CSV columns ending in `host` or `hostname`), leading-0 national phone numbers with a single space, hyphen or `/` and at least 5 digits, and JSON change-history `fromString` and `toString` values when `field` is `assignee`, `reporter` or `creator` regardless of key order.

No measured framework improvement is claimed for these changes. Existing defaults stay unchanged outside the added conservative ticket forms, and no migration is required.

[Full comparison](https://github.com/mubeda/mstack/compare/v0.21.17...v0.21.18)

## v0.21.17 — 2026-12-15

### Work with GitLab issues and merge requests

Use `mstack-backlog-triage` and `mstack-write-issue` with GitLab issues. Review merge requests with `mstack-code-review`, read discussions with `mstack-receive-review` and open a merge request through `mstack-build` after approval. These workflows support GitLab.com and confirmed self-hosted projects, including nested groups. [Issue #38](https://github.com/mubeda/mstack/issues/38)

`mstack-setup` checks for the optional GitLab CLI. Sign in with `glab` for the target host. Reviewing a diff requires the server's `raw_diffs` endpoint. If GitLab access fails, the skills explain what is missing and keep the work on the selected host.

### Compare review time consistently

`mstack-benchmark` now labels how it measured each side of a review-mode (v2) comparison. Active review time counts overlaps once and excludes idle gaps. Older records with missing intervals can use a saved span that includes those gaps. The report withholds differences between unlike measurements and omits totals and spreads that would combine them.

Rerun the comparison from saved measurements to refresh older labels. The promotion gate still requires individual reviewer timing. No history migration is required.

[Full comparison](https://github.com/mubeda/mstack/compare/v0.21.16...v0.21.17)

## v0.21.16 — 2026-12-15

### Check a benchmark before spending a run

Ask `mstack-benchmark` for an offline pilot preflight before freezing a comparison. It flags targets a perfect result could never reach, missing measurements and gaps in grading. For example, a 30% improvement on 58 detections in 75 opportunities would require 76 detections. The check starts no model sessions and writes no benchmark history.

### Shorten handoffs for simple tasks

Request a compact handoff for a single eligible Express task. The coordinator can omit duplicate optional text within each brief. Required instructions, approval checks and the context each reviewer needs stay in place.

### Reproduce two offline experiments

- Compare three original checks with two six-check suites. In the synthetic panel, the blind extension caught seven of ten faults and missed three critical faults caught by the equal-size control. The installed acceptance designer stays unchanged.
- Test sparse lesson requests against 48 synthetic queries. Checking joined identifiers recovered four relevant matches, raising recall from 19/26 to 23/26 with no incorrect returns. This remains a repository experiment. Installed retrieval still uses exact words.

The maintenance guide now lives in [docs/skill-contracts.md](https://github.com/mubeda/mstack/blob/v0.21.16/docs/skill-contracts.md). No default settings or data formats changed. No migration is required.

[Full comparison](https://github.com/mubeda/mstack/compare/v0.21.15...v0.21.16)

## v0.21.15 — 2026-12-15

### More selective project lessons

With opt-in retrieval, `mstack-learn` 0.1.8 now requires a match in the saved problem description. Matches confined to the cause or prevention advice return no lessons.

Requests with three or more terms need two distinct subject words in the problem. Shorter requests need one. This reduces unrelated suggestions but can miss useful advice when the original description is sparse.

In two small synthetic comparisons, the share of relevant suggestions rose from 9/13 to 9/9 on ten reconstructed tasks and from 15/21 to 14/14 on 24 fresh queries. All nine unrelated queries received no advice. The new matcher missed one useful lesson that shared only one substantive term, lowering recall from 15/15 to 14/15.

The 120-call trial comparing retrieval on and off fell below the delivery target. Diagnosis took 0.82% longer with retrieval. Neither group repeated a tracked failure, so the trial could not measure a reduction in recurrence.

Retrieval stays off by default. Existing stores and permissions need no migration.

[Full comparison](https://github.com/mubeda/mstack/compare/v0.21.14...v0.21.15)

## v0.21.14 — 2026-12-15

This first tagged release of mstack includes 30 individually installable plugins for Claude Code, Codex and Antigravity. Earlier marketplace versions shipped without GitHub releases. Their history is summarized below.

### What changed

- **Measure reviews.** Score supplied findings against five synthetic cases, including a clean control. Compare configurations on repeatable schedules, keep failures visible and inspect or remove local benchmark history. [#39](https://github.com/mubeda/mstack/pull/39) and [#40](https://github.com/mubeda/mstack/pull/40)
- **Specialize reviews.** Give independent reviewers complementary areas to check and report gaps when a reviewer is unavailable. Compare specialist teams with general reviewers on the same benchmark cases. [#41](https://github.com/mubeda/mstack/pull/41) and [#42](https://github.com/mubeda/mstack/pull/42)
- **Track acceptance criteria.** Keep scenario IDs stable from specification to plan. See which scenarios were delivered, verified, excluded or blocked. [#43](https://github.com/mubeda/mstack/pull/43) [#44](https://github.com/mubeda/mstack/pull/44) [#45](https://github.com/mubeda/mstack/pull/45)
- **Check work independently.** Freeze acceptance cases before implementation, reassess stale results and measure what independent checks caught. [#46](https://github.com/mubeda/mstack/pull/46) [#47](https://github.com/mubeda/mstack/pull/47) [#48](https://github.com/mubeda/mstack/pull/48)
- **Choose the depth of a build.** Request risk-based advice or opt into Express, Standard, Rigorous or Critical delivery. Set resource limits and preserve outstanding obligations on resume. [#49](https://github.com/mubeda/mstack/pull/49) [#50](https://github.com/mubeda/mstack/pull/50) [#51](https://github.com/mubeda/mstack/pull/51) [#52](https://github.com/mubeda/mstack/pull/52) [#53](https://github.com/mubeda/mstack/pull/53)
- **Reuse verified lessons.** Capture and retrieve project lessons with separate permissions. Limit retrieval, disable stale advice and compare outcomes with retrieval on and off. [#54](https://github.com/mubeda/mstack/pull/54) [#55](https://github.com/mubeda/mstack/pull/55) [#56](https://github.com/mubeda/mstack/pull/56) [#57](https://github.com/mubeda/mstack/pull/57)
- **Prevent recurring failures.** Classify verified failures, require a reproducible example for a correction and compare proposed instructions on unseen cases. Audit simplifications for lost checks. [#58](https://github.com/mubeda/mstack/pull/58) [#59](https://github.com/mubeda/mstack/pull/59) [#60](https://github.com/mubeda/mstack/pull/60) [#61](https://github.com/mubeda/mstack/pull/61)
- **Compare model choices.** Inspect authorized observations and compare individuals or intact teams under Balanced, Quality, Speed or Economy. See why a choice was unavailable or why curated advice was retained. [#62](https://github.com/mubeda/mstack/pull/62) [#63](https://github.com/mubeda/mstack/pull/63) [#64](https://github.com/mubeda/mstack/pull/64) [#65](https://github.com/mubeda/mstack/pull/65) [#66](https://github.com/mubeda/mstack/pull/66) [#67](https://github.com/mubeda/mstack/pull/67)

### Fixes from review

- Live benchmark timing and dispatch budgets exclude gaps between reviewer runs. Concurrent work counts once. [#68](https://github.com/mubeda/mstack/pull/68)
- Coverage checks follow prerequisite phases. Plans that previously counted work blocked by dropped tasks can now report missing scenarios. After a cherry-pick or rebase, the delivery log records verified integration commits so the verifier can distinguish a delivered task from a passing scenario. [#68](https://github.com/mubeda/mstack/pull/68)
- The router recognizes standalone acceptance design requests. The plan launcher blocks inline recovery when it finds profile obligations. Passing verification preserves the history needed to reopen a fixed finding. [#68](https://github.com/mubeda/mstack/pull/68)
- Private comparison exports reject destinations inside benchmark history. [#53](https://github.com/mubeda/mstack/pull/53)

### Upgrading

Use the instructions for your [installation method](https://github.com/mubeda/mstack/blob/v0.21.14/README.md). Replace `<plugin>` with the plugin name.

- **Claude Code** — Run `/plugin marketplace update mstack`, then `/plugin update <plugin>@mstack`.
- **Codex** — Run `codex plugin marketplace upgrade mstack`, then `codex plugin add <plugin>@mstack` again for each plugin you use.
- **Antigravity** — Install each plugin from its directory with `agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/<plugin>`. This URL follows `main`.
- **Skills CLI** — Run `npx skills update`.

### Compatibility and defaults

- Existing plans can continue in their original format. Use matching, current versions of `mstack-plan`, `mstack-build` and `mstack-verify` for scenario coverage. For older plans with profile or budget markers, have `mstack-plan` add the resume guard to `execute-plan.md` before resuming through a compatible `mstack-build`.
- Install `mstack-benchmark` or `mstack-learn` only if needed. Standalone scoring uses Node.js 18 or later. Private lesson and model observation stores require supported POSIX permissions outside Git.
- General reviews and curated model advice remain the defaults. Live comparisons, learning and empirical selection require explicit opt-in. Synthetic tests verify the comparison rules. Real-world quality, speed and cost improvements remain unmeasured.

### Earlier untagged history through 0.19.2

- **November 9–11, 2026.** The Claude Code and Codex marketplaces launched with five plugins. Follow-up work added handoffs, backlog triage, skill authoring, setup, discovery, model guidance, brainstorming, review processing and long-running goal coordination.
- **November 12–21.** Product planning, epics, evidence and decisions joined the collection. Routing, research, issue drafting, anonymization and web interface guidance expanded the workflow.
- **November 23–30.** Antigravity became the third supported host. Shared vendor selection, multi-host delivery, merge-conflict resolution and prompt refinement followed. Inline helper calls became quieter.
- **December 2–12.** `mstack-build` consolidated the six host-led workflows. Standalone code review and verification became available. Updates improved model recommendations and CI diagnosis for overlapping jobs.

[Earlier commit history](https://github.com/mubeda/mstack/commits/3df98500a14bc5fd4a527effdb49a7e82e54e6f5) · [Changes since marketplace 0.19.2](https://github.com/mubeda/mstack/compare/3df98500a14bc5fd4a527effdb49a7e82e54e6f5...v0.21.14)
