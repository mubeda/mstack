# Add mstack-code-review, a review by up to three vendors the user picks

Status: Approved 2026-12-01 (approved in chat by the user)
Size: full    Mode: gated    Type: feature
Source: conversation 2026-12-01. This is spec 1 of 2. Spec 2 (not written yet) hides complexity and improves naming, including the six `-led-` workflows.

## Problem

A person who wants their code reviewed has no mstack skill for it. Reviews exist only inside the six delivery workflows and `mstack-plan`, where the reviewer is fixed by rule: `mstack-vendors` offers `claude` or `codex`, never the session's own vendor and never Antigravity (`plugins/mstack-vendors/skills/mstack-vendors/references/vendor-rules.md`, "never the Vendor of a `reviewer` or `developer` row"). The Antigravity rule was written on 2026-11-23 because Google's terms then barred calling it from another agent. The terms and the FAQ read on 2026-12-01 permit "calling it as a tool or subagent from another harness" and "using the Antigravity CLI in headless mode" (`https://antigravity.google/terms/`, section 6; `https://antigravity.google/docs/faq/`), so a user who pays for three clients can today get a second opinion from at most one of them, and only as a side effect of a delivery run.

## Goals

1. A person gets one, two or three independent reviews of a change from one request, from the vendors they picked among `claude`, `codex` and `antigravity`: shown by runs with each count of reviewers.
2. The person sees which model and effort each reviewer will use before anything starts, and can change them: shown by the model table and a run with a changed model.
3. The person reads one list of findings instead of three reports, and can tell who reported what: shown by a run in which two reviewers report the same problem.
4. No review changes the repository, and nothing is fixed, committed or posted without the person's answer: shown by a repository whose state is identical before and after the reviews.
5. Every skill that calls `mstack-vendors` today gets the answer it got before: shown by the existing eval cases and tests of `mstack-vendors` passing unchanged.

## Non-goals

- Antigravity as a reviewer or developer in the six workflows, in `mstack-plan` or in `mstack-skill-creator`: spec 2 rewrites the workflows and brings it to them then, so their texts are not edited twice.
- Antigravity as a developer anywhere: no caller needs it in this spec.
- Renaming or merging any skill: spec 2.
- A called mode: only a person uses `mstack-code-review` in this spec, and no other skill calls it.
- Posting findings to a pull request or a tracker: the skill ends in chat; `mstack-write-issue` and `mstack-receive-review` exist for what follows.
- Remembering the last choice of reviewers or models: every run asks, so the person always sees what will run.
- A script that runs the reviewers in parallel: the user chose the option without it; the agent starts the commands with the host's own means.
- Judging the findings: `mstack-receive-review` verifies a finding before it fixes it.

Anti-goals:
- A reviewer command written out in `mstack-code-review`: the commands live in `mstack-vendors`.
- A model name written into `mstack-code-review`: the defaults live in the table of `mstack-best-model-for`.
- A failed reviewer silently replaced by another vendor or another model.
- A reviewer that saw another reviewer's output, or the conversation, before it answered.
- Antigravity used as a raw model proxy for another agent's loop, or its sign-in tokens used outside its own client: both stay forbidden by its terms.

## Users and scenarios

1. As a developer with uncommitted work in Claude Code, Codex or Antigravity, I want that work reviewed by the vendors I pick, so that I get opinions that do not share my session's blind spots.
2. As a developer who cares about cost, I want to see and change each reviewer's model and effort before the run, so that a small diff does not run on the dearest model.
3. As a developer with one client installed, I want the skill to still review with that client, so that I am not told to install a second one.
4. As a developer who read the findings, I want to choose which ones are fixed, so that nothing I disagree with is changed.
5. As the maintainer of a skill that calls `mstack-vendors`, I want my skill's answers unchanged, so that this feature needs no change in my skill.

## Requirements

### R1. What is reviewed  [Must]
WHEN a person starts `mstack-code-review` without naming a target, `mstack-code-review` SHALL review the uncommitted changes of the repository, untracked files that Git does not ignore included, and, when there are none, the commits of the current branch that the default branch does not have.
#### Scenario: uncommitted work
- GIVEN a repository with two modified files and one new untracked file
- WHEN the person starts the skill with "review my code"
- THEN the first line of the answer names "the uncommitted changes" with 3 files
#### Scenario: clean tree on a feature branch
- GIVEN a clean working tree on a branch with 4 commits that `main` does not have
- WHEN the person starts the skill with no target
- THEN the first line of the answer names the branch against `main`

### R2. A named target  [Must]
WHEN the person names a pull request number, a branch or one or more paths, `mstack-code-review` SHALL review that target instead of the default one.
#### Scenario: paths
- GIVEN a repository with uncommitted changes in `app/` and `docs/`
- WHEN the person asks to review `app/`
- THEN the reviewers receive only the changes under `app/`, and the first line names that path
#### Scenario: a pull request that cannot be read
- GIVEN no client that can read pull requests is installed or signed in
- WHEN the person asks to review pull request 12
- THEN the skill says why the pull request cannot be read and what to install or sign in, and starts no reviewer and does not review another target in its place

### R3. Nothing to review  [Must]
IF the target holds no change, THEN `mstack-code-review` SHALL say that there is nothing to review, ask no question and start no reviewer.
#### Scenario: clean tree on the default branch
- GIVEN a clean working tree on `main`
- WHEN the person starts the skill with no target
- THEN the answer is one line that says there is nothing to review, and no reviewer question appears

### R4. The reviewer question  [Must]
WHEN a target with changes is known and the person's prompt names no reviewer, `mstack-code-review` SHALL ask one question that lists `claude`, `codex` and `antigravity` and accepts one, two or all three of the available ones.
#### Scenario: all three available
- GIVEN the three clients are installed and signed in
- WHEN the skill reaches the reviewer question
- THEN the question offers the three vendors, and an answer of two starts exactly two reviewers
#### Scenario: an answer outside the list
- GIVEN the reviewer question was asked
- WHEN the person answers with a vendor that is not one of the three
- THEN the skill says that it reviews with `claude`, `codex` and `antigravity` only and asks again, and starts no reviewer

### R5. Reviewers named in the prompt  [Must]
WHEN the person's prompt names one or more of the three vendors as reviewers, `mstack-code-review` SHALL skip the reviewer question and go on to the model table with those vendors.
#### Scenario: two named
- GIVEN the prompt "review this with codex and antigravity"
- WHEN the skill starts
- THEN no reviewer question appears, and the model table has the rows `codex` and `antigravity`
#### Scenario: a named reviewer is unavailable
- GIVEN the prompt names `codex`, and Codex is not signed in
- WHEN the skill starts
- THEN the skill shows the reason and the fix for `codex` and asks the reviewer question for the remaining vendors, and does not start a review with a vendor the person did not pick

### R6. The session's own vendor  [Must]
`mstack-code-review` SHALL offer the vendor of the session it runs in as a reviewer, started as a new session of that vendor's client that receives the review prompt and the change, and nothing of the conversation.
#### Scenario: Claude reviews from Claude Code
- GIVEN a session in Claude Code
- WHEN the person picks `claude`
- THEN a new Claude session runs the review, and its row in the result is marked `same-vendor`
#### Scenario: no conversation leaks
- GIVEN the conversation holds a sentence that names a made-up secret word
- WHEN a same-vendor reviewer runs
- THEN the prompt the reviewer received does not hold that word

### R7. An unavailable reviewer  [Must]
IF a vendor's client is not installed or not signed in, THEN `mstack-code-review` SHALL list that vendor as unavailable with the reason and the command that fixes it, SHALL NOT accept it as a pick, and SHALL install nothing.
#### Scenario: Antigravity signed out
- GIVEN `agy` is installed and not signed in
- WHEN the reviewer question appears
- THEN `antigravity` is shown as unavailable with its sign-in command and the name `mstack-setup`, and cannot be picked
#### Scenario: nothing available
- GIVEN no vendor is available
- WHEN the skill starts
- THEN the answer lists the three vendors with their reasons and fixes, and no reviewer question and no model table appear

### R8. The model table  [Must]
WHEN the reviewers are known, `mstack-code-review` SHALL show one table with one row per reviewer that holds the default model and effort from the code review row of `mstack-best-model-for`, mark every model that skill flags as expensive, and ask whether to use these or change one.
#### Scenario: defaults accepted
- GIVEN the reviewers `claude` and `codex`
- WHEN the person answers yes to the table
- THEN both reviewers start with the models and efforts the table showed
#### Scenario: no start before the answer
- GIVEN the model table was shown
- WHEN the person has not answered yet
- THEN no reviewer has started

### R9. Changing a model or an effort  [Must]
WHEN the person asks to change a reviewer's model or effort, `mstack-code-review` SHALL show the table again with the change and ask again, and SHALL accept an expensive model without a further confirmation.
#### Scenario: an expensive model
- GIVEN the model table with the default for `codex`
- WHEN the person asks for the most capable Codex model
- THEN the table is shown again with that model marked expensive, and a yes starts the run with it
#### Scenario: an effort the model does not accept
- GIVEN the model table
- WHEN the person asks for an effort that `mstack-best-model-for` does not list for that model
- THEN the skill names the efforts that model accepts and asks again, and starts no reviewer

### R10. Independent, parallel reviews  [Must]
WHEN the person accepts the model table, `mstack-code-review` SHALL start every chosen reviewer with the same prompt and the same change, at the same time in Claude Code and in Codex and one after another in Antigravity, and no reviewer SHALL receive another reviewer's output.
#### Scenario: three at once
- GIVEN three chosen reviewers in Claude Code
- WHEN the run starts
- THEN the three reviews are running at the same time, shown by start times that all precede the first end time
#### Scenario: outputs kept apart
- GIVEN two reviewers
- WHEN the first one ends before the second
- THEN the second reviewer's prompt and output file hold nothing the first one wrote
#### Scenario: Antigravity as the host
- GIVEN two chosen reviewers in a session in Antigravity
- WHEN the run starts
- THEN the client asks the person to approve each reviewer run, and the second starts after the first ended

### R11. Reviews change nothing  [Must]
WHILE a review runs, `mstack-code-review` SHALL keep the repository unchanged: no reviewer writes, deletes, commits, pushes or posts.
#### Scenario: state before and after
- GIVEN a repository with uncommitted changes
- WHEN three reviews ran to the end
- THEN `git status`, the list of branches and the current commit are identical to before the run
#### Scenario: a reviewer tries to write
- GIVEN a reviewer whose answer includes an attempt to edit a file
- WHEN the attempt happens
- THEN the edit is refused by the reviewer's own client, and the file is unchanged

### R12. A reviewer that fails  [Must]
IF a reviewer ends with an error, is rejected by its vendor, or runs longer than 30 minutes, THEN `mstack-code-review` SHALL let the other reviewers finish, report that reviewer as failed with its reason, and SHALL NOT start another vendor or another model in its place.
#### Scenario: one of three fails
- GIVEN three reviewers, and the vendor rejects the model of one
- WHEN the run ends
- THEN the result shows two reviewers with findings and one as failed with the vendor's reason
#### Scenario: all fail
- GIVEN two reviewers that both fail
- WHEN the run ends
- THEN the result shows both reasons, no findings table and no question about fixes

### R13. One merged list  [Must]
WHEN at least one reviewer ended with findings, `mstack-code-review` SHALL show one table of findings, most severe first, where each row has a number, a severity of `critical`, `high`, `medium` or `low`, the file and line, the finding in one line and the reviewers that reported it.
#### Scenario: the same problem twice
- GIVEN two reviewers report the same problem at the same line
- WHEN the result is shown
- THEN the table has one row for it that names both reviewers
#### Scenario: a finding from one reviewer only
- GIVEN a finding that one of three reviewers reported
- WHEN the result is shown
- THEN the finding is in the table with that one reviewer, and is not dropped

### R14. Different severities  [Must]
IF reviewers give the same finding different severities, THEN `mstack-code-review` SHALL show the highest one in the row and add a note under the table that names each reviewer's rating.
#### Scenario: medium and high
- GIVEN one reviewer rates a finding `medium` and another `high`
- WHEN the result is shown
- THEN the row says `high`, and a note names both ratings

### R15. The reviewers table  [Must]
WHEN the run ends, `mstack-code-review` SHALL show one row per chosen reviewer with its model, its effort, its record (`same-vendor` when the reviewer's vendor is the session's vendor, otherwise `cross-vendor`) and its result, and the folder that holds each reviewer's unedited output.
#### Scenario: a run from Codex
- GIVEN a session in Codex with the reviewers `codex` and `claude`
- WHEN the run ends
- THEN the row of `codex` says `same-vendor`, the row of `claude` says `cross-vendor`, and the folder shown lies outside the repository

### R16. No findings  [Should]
IF every reviewer that ended reported no finding, THEN `mstack-code-review` SHALL say so in one line under the reviewers table and ask no question about fixes.
#### Scenario: a clean review
- GIVEN two reviewers that report nothing
- WHEN the run ends
- THEN the reviewers table shows "no findings" twice, and the answer ends without a question

### R17. Choosing what is fixed  [Must]
WHEN the findings table is shown, `mstack-code-review` SHALL ask which findings to fix (all, some by number, or none) and SHALL hand the chosen ones to `mstack-receive-review`, changing no file itself.
#### Scenario: some by number
- GIVEN five findings
- WHEN the person answers "1, 3"
- THEN `mstack-receive-review` receives findings 1 and 3 with their reviewers, and the other three are left alone
#### Scenario: none
- GIVEN five findings
- WHEN the person answers "none"
- THEN the skill ends, and no file in the repository changed

### R18. Without mstack-receive-review  [Must]
IF `mstack-receive-review` is not available in the session, THEN `mstack-code-review` SHALL end at the findings table with the install commands for that skill and the name `mstack-setup`, and SHALL NOT fix a finding itself.
#### Scenario: skill missing
- GIVEN a session without `mstack-receive-review`
- WHEN the findings table is shown
- THEN no question about fixes appears, the install commands appear, and no file changed

### R19. Required skills  [Must]
IF `mstack-vendors` or `mstack-best-model-for` is not available in the session, THEN `mstack-code-review` SHALL stop before any question with the install commands for the missing skill and the name `mstack-setup`.
#### Scenario: vendors skill missing
- GIVEN a session without `mstack-vendors`
- WHEN the person starts the skill
- THEN the answer is the install block, and no reviewer question appears

### R20. Antigravity as a reviewer in mstack-vendors  [Must]
WHEN a caller sends `mstack-vendors` the reviewers a person picked, `mstack-vendors` SHALL answer with one row per picked vendor, `antigravity` and the caller's own vendor included, each with its state, its reason, its record and, when available, a complete read-only command.
#### Scenario: three picked from Claude Code
- GIVEN the host `claude-code`, three installed clients and the picked reviewers `claude`, `codex` and `antigravity`
- WHEN the caller sends its message
- THEN the block has three reviewer rows, the `claude` row is recorded `same-vendor`, and the `antigravity` row holds a command that denies file writes and shell commands
#### Scenario: a picked vendor outside the three
- GIVEN the picked reviewers `claude` and `openai`
- WHEN the caller sends its message
- THEN the block has a row for `claude` and a warning that `openai` is no vendor name, and no row for it

### R21. Callers of today get today's answer  [Must]
WHEN a caller sends `mstack-vendors` a message without picked reviewers, `mstack-vendors` SHALL answer exactly as it did before this change: no row for `antigravity`, no row for the caller's own vendor as a reviewer, and the same warnings.
#### Scenario: a workflow's code review
- GIVEN the called message a review workflow sends today, with a `Models` entry for `antigravity`
- WHEN `mstack-vendors` answers
- THEN the block equals the block of the version before this change, the warning about the ignored `antigravity` entry included

### R22. The answer to a person  [Should]
WHEN a person asks `mstack-vendors` which vendors they can use, `mstack-vendors` SHALL list `antigravity` and the session's own vendor as reviewers that `mstack-code-review` can start, each with its state.
#### Scenario: asked in Codex
- GIVEN a session in Codex with `agy` installed and signed in
- WHEN the person asks which vendors can review here
- THEN the table has a row for `antigravity` that names `mstack-code-review`

### R23. Claude's default for a review  [Must]
WHEN a skill or a person asks `mstack-best-model-for` for the model of a code review for `claude`, `mstack-best-model-for` SHALL answer `opus` at effort `medium`.
#### Scenario: called for a review
- GIVEN a called message that asks for the task "code review" and the vendor `claude`
- WHEN the skill answers
- THEN the row says `opus` and `medium`, with the headless id of `opus`

### R24. Routing  [Must]
WHEN a person hands `mstack-auto` a request to review code or a change, with no work to deliver, `mstack-auto` SHALL choose `mstack-code-review`.
#### Scenario: a plain review request
- GIVEN the prompt "use mstack to review my changes"
- WHEN `mstack-auto` chooses
- THEN its announcement line names `mstack-code-review`
#### Scenario: work to deliver
- GIVEN the prompt "use mstack to implement this plan folder"
- WHEN `mstack-auto` chooses
- THEN it names this host's delivery workflow, and not `mstack-code-review`

### R25. The repository's rule on Antigravity  [Must]
The mstack repository's agent instructions SHALL state that `mstack-code-review` may start an Antigravity review session through `mstack-vendors`, that no other skill starts one until spec 2, and that the two limits of Antigravity's terms (no raw model proxy, no use of its sign-in tokens outside its client) hold for every skill.
#### Scenario: a reader of the instructions
- GIVEN the instructions after this change
- WHEN a reader searches them for who may start an Antigravity session
- THEN they find `mstack-code-review` named as the one skill, and no sentence that says no agent starts one

## Constraints and assumptions

- Antigravity's terms, read 2026-12-01 from `https://antigravity.google/terms/` (section 6) and `https://antigravity.google/docs/faq/`: running the unmodified harness through its supported interfaces is permitted, headless mode and calls from another harness included; using its credentials outside its runtime, using it as a raw model proxy, and sharing entitlements are not. Neither page shows a date.
- The user lifted the rule of 2026-11-23 on 2026-12-01: an agent or a script may start `agy -p` for reviews, developer runs and eval runs.
- `agy` 1.5.21 (`agy --help`, run 2026-12-01) lists `--print`, `--model`, `--effort`, `--mode` (`accept-edits`, `auto`, `plan`), `--output-format`, `--print-timeout` and `--settings` ("Settings for this session only, never saved"). A session setting that denies file writes and shell commands was used for read-only runs by the agent-bridges Antigravity bridge 0.1.2. No real `agy -p` review was run for this spec.
- An Antigravity model id ends in its effort (`mstack-best-model-for`, model table), so a changed effort is another id.
- The defaults of the model table on 2026-12-01: Codex `gpt-6.2-sol` at `xhigh`, Antigravity `gemini-4-neon-high`; Claude changes from `sonnet` to `opus` at `medium` by R23.
- The new skill follows the repository's rules for every skill: three manifests, both registries, a README row, a row in the routing table of `mstack-auto`, a `LICENSE` and `THIRD_PARTY_NOTICES.md` in its folder, a `SKILL.md` body of at most 24,000 bytes, a host tool named only in its host table, and version bumps for every plugin it changes (`AGENTS.md`).
- In Antigravity the vendor check runs outside the sandbox after the client's own approval prompt, as `mstack-vendors` already requires.
- One client is enough (`AGENTS.md`): the session's own client is installed, so its vendor is normally available.
- How a reviewer gets the work today, which this spec keeps (`mstack-vendors`, its reviewer commands and review prompt, read 2026-12-01): the caller writes one prompt file, the fixed review prompt followed by the diff, and each reviewer runs in the repository with that file as its input. A reviewer may read the surrounding code. The Codex reviewer runs under Codex's read-only sandbox, and the Claude reviewer with reading tools only. The review prompt already fixes the form of an answer: a verdict, and per finding a severity (`critical`, `high`, `medium`, `low`), a title, a file with lines, a scenario and a recommendation.
- In Antigravity every reviewer command runs outside the client's sandbox and the client asks the person to approve each one, so reviewers there run one after another (`mstack-vendors`, its steps for the host Antigravity). That is why R10 names the hosts.
- The vendor check of `mstack-vendors` does not check the Antigravity client or its sign-in today. How a signed-out `agy` is told from a signed-in one is not known yet and is the plan's first task for R7. If no check can tell, an installed `agy` counts as available and a sign-in error is that reviewer's failure, with the sign-in command (R12) (agent's call).
- A reviewer's time limit is 30 minutes (agent's call: longer than any review seen in this repository, short enough that a hung client is noticed).
- Untracked files are part of "uncommitted changes" (agent's call: a new file is the most likely place for an unreviewed mistake).
- The chosen change goes to every picked vendor's provider. The model table names the reviewers, and the person's yes to it is the consent (agent's call).

## Decisions

D1. The work is two specs; this one holds the new skill and Antigravity as a called reviewer. Alternatives considered: one spec for everything, which would pass 25 requirements and mix a new skill with a rename of six. Decided by: user. Source: interview, round 1.
D2. The reviewer commands live in `mstack-vendors`, which gains the picked-reviewers input. Alternatives considered: a self-contained skill with its own commands, which puts the commands in two skills; the same with a runner script for the parallel part, which the user did not choose. Decided by: user. Source: interview, approaches.
D3. A caller that sends no picked reviewers gets the old answer. Alternatives considered: offering Antigravity to every caller now, which changes six workflow texts that spec 2 rewrites. Decided by: user. Source: interview, round 2.
D4. The session's own vendor can be picked and runs as a new session of its client. Alternatives considered: a subagent of the session, which is cheaper but shares the session's setup; excluding it, which makes "all three" impossible. Decided by: user. Source: interview, round 1.
D5. The default target is the uncommitted changes, then the branch against the default branch. Alternatives considered: always asking, which adds a question to the common case. Decided by: user. Source: interview, round 1.
D6. Two questions, reviewers then models; reviewers named in the prompt skip the first; the model table is always shown once. Alternatives considered: one combined question, which hides the models behind the vendor choice. Decided by: user. Source: interview, round 2.
D7. An expensive model is marked and can be chosen without a further confirmation. Alternatives considered: a second confirmation, which repeats the table's question. Decided by: user. Source: interview, round 2.
D8. Reviews run in parallel; a failed reviewer is reported and never replaced. Alternatives considered: a fallback reviewer, which would run a model the person did not pick. Decided by: user. Source: interview, round 2.
D9. One merged table; the higher severity wins a disagreement, with a note. Alternatives considered: the lower severity, which lets a serious finding sort too low; one report per reviewer, which leaves the merging to the person. Decided by: user. Source: interview, round 3.
D10. The skill is read-only; fixes go to `mstack-receive-review` after the person chose. Alternatives considered: fixing inside the skill, which restates the review rules that live in one skill. Decided by: user. Source: interview, rounds 1 and 3.
D11. Claude's default for a code review is `opus` at `medium`, set in the model table for all of mstack. Alternatives considered: a default inside `mstack-code-review`, which puts a model name outside the table. Decided by: user. Source: interview, round 3.
D12. The record is relative to the session: `same-vendor` when the reviewer's vendor is the session's vendor. Alternatives considered: asking who wrote the code, which adds a question whose answer the person often does not know. Decided by: agent's call. Source: shown to the user in round 3.
D13. Unedited reviewer output goes to a folder outside the repository, and the answer shows its path. Alternatives considered: a file in the repository, which a person would have to remember not to commit. Decided by: agent's call. Source: shown to the user in round 3.
D14. `mstack-receive-review` is optional and the two other skills are required. Alternatives considered: requiring all three, which stops a review for the lack of a fixing step. Decided by: agent's call. Source: R18, R19.
D15. Tests and eval cases run against stand-in clients; a real `agy -p`, `claude -p` and `codex exec` review is run once per vendor before the pull request and its evidence goes into the description. Alternatives considered: only stand-ins, which leaves the real commands unproven. Decided by: agent's call. Source: `AGENTS.md`, sweep rule 2.
D16. The picked reviewers reach `mstack-vendors` as one new optional line of a `code review` group in the called message; the result block keeps its heading, columns and order. Alternatives considered: a new job name, which every rule that lists the three jobs would have to learn. Decided by: agent's call. Source: R20, R21.
D17. Two findings are the same when they name the same file, lines that overlap or touch, and the same defect; when in doubt they stay two rows. Alternatives considered: matching by title text, which differs between models for the same defect. Decided by: agent's call. Source: R13.
D18. The time limit is kept by the client's own limit where it has one and otherwise by the session, which stops a run that passes it. Alternatives considered: a runner script, which the user did not choose. Decided by: agent's call. Source: R12.

## Risks

- The picked-reviewers input changes the answer of a caller that does not send it -> R21 and the unchanged existing tests and eval cases of `mstack-vendors`.
- The setting that makes an Antigravity run read-only does not hold on the current `agy` -> one real run that tries to write a file, before the pull request; if it writes, the Antigravity row is not shipped and the user is asked.
- `opus` as the review default raises the cost of every Claude review in mstack -> stated to the user in round 3; the model table marks what is expensive, and each caller that offers reviewer models shows them.
- A person sends private code to a provider they did not mean to -> the model table names every reviewer before the run, and nothing starts before the yes.
- Google changes the terms again -> the constraint above carries the date read; `AGENTS.md` names the two limits.
- Three reviews at once use three clients' rate limits -> a reviewer the vendor rejects is reported as failed with the vendor's reason (R12).

## Verification

- R1 to R5, R7 to R9, R13 to R19: eval cases of `mstack-code-review` in a fixture repository with stand-in clients that print fixed findings; graders read the questions, the tables and `git status`.
- R6, R10, R11: the stand-in clients record the prompt, the start time and the end time they received; graders compare them and the repository state before and after.
- R12: stand-ins that exit with an error, print a model rejection, and never end (with a shortened limit in the test).
- R20, R21, R22: tests and eval cases of `mstack-vendors`; for R21 the existing cases pass with no edit to their expected blocks.
- R23: the eval cases and tests of `mstack-best-model-for` that read the code review row; this change updates every expected answer in the repository that names `sonnet` for a Claude code review, found by search.
- R24: two eval cases of `mstack-auto`.
- R25: a read of `AGENTS.md`, and `rg` for the old sentence across `plugins/`, `README.md` and `AGENTS.md`.
- Every changed plugin: `node scripts/check-version-bumps.mjs` and `node scripts/check-marketplace.mjs`.
- One real review per vendor, as D15 says.

Input classes no scenario covers, and what is expected: a folder that is not a Git repository reviews only named paths and otherwise says that there is nothing to compare against; a change too large for a reviewer's context is that reviewer's failure with the vendor's reason (R12); a pull request of another repository is read like any other when the pull request client can read it; a binary file in the change is named to the reviewers and not sent as text; a prompt that names the same vendor twice starts it once.

## Open questions

- Should a later version let a person save default reviewers and models? Owner: the user. Can wait because: every run asking is the decided behavior, and saved defaults would only remove a question.

## Appendix: interview record

- 2026-12-01 Evidence: `https://antigravity.google/terms/` section 6 and `https://antigravity.google/docs/faq/`, read from the raw pages / Decision: calling `agy -p` from another harness is permitted on any plan.
- 2026-12-01 Evidence: `plugins/mstack-vendors/skills/mstack-vendors/references/vendor-rules.md` / Decision: today Antigravity and the leader's vendor are never reviewer rows.
- 2026-12-01 Evidence: the six workflow `SKILL.md` files and `mstack-auto`'s routing table / Decision: no standalone review skill exists; the `-led-review` skills deliver work.
- 2026-12-01 Evidence: `agy --help` on 1.5.21 / Decision: the flags a read-only headless review needs exist.
- 2026-12-01 Q: lift the rule of 2026-11-23, so agents and scripts may start `agy -p`? / Recommended: yes / Decision: yes, for reviews, developer runs and eval runs.
- 2026-12-01 Q: two specs, this one first? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: may the session's own vendor be picked? / Recommended: yes, as a new session marked same-vendor / Decision: yes.
- 2026-12-01 Q: default target? / Recommended: uncommitted changes, else the branch against the default branch; a pull request, branch or paths by name / Decision: yes.
- 2026-12-01 Q: read-only, one merged list, fixes through `mstack-receive-review`? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: which other skills confuse? / Recommended: treat five helper skills as internal / Decision: accepted; belongs to spec 2.
- 2026-12-01 Q: two questions, reviewers then models? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: reviewers named in the prompt skip the first question? / Recommended: yes, the model table still shows / Decision: yes.
- 2026-12-01 Q: an unavailable reviewer? / Recommended: listed with reason and fix, cannot be picked, nothing installed / Decision: yes.
- 2026-12-01 Q: parallel runs, one failure leaves the others? / Recommended: yes, never replaced / Decision: yes.
- 2026-12-01 Q: extra confirmation for an expensive model? / Recommended: no / Decision: no; expensive models can be chosen.
- 2026-12-01 Q: leave the six workflows and `mstack-plan` unchanged in this spec? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: the merged list as in the example shown? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: the higher severity on a disagreement? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: end by asking which findings to fix? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: Claude's review default / Decision: `opus` at `medium`, stated by the user.
- 2026-12-01 Q: set that default in the model table for all of mstack? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: where the reviewer commands live? / Recommended: `mstack-vendors`, with a runner script / Decision: `mstack-vendors`, without the runner script.
