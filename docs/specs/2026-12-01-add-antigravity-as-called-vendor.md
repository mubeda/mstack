# Antigravity as a vendor that every mstack skill can call

Status: Approved 2026-12-01 (approved in chat by the user)
Size: full    Mode: gated    Type: feature
Source: conversation 2026-12-01. This is spec 3 of 3 and lands third. Spec 1 (`docs/specs/2026-12-01-add-mstack-code-review.md`, Approved 2026-12-01) adds `mstack-code-review` and Antigravity's read-only reviewer command. Spec 2 (`docs/specs/2026-12-01-merge-workflows-into-mstack-build.md`, Approved 2026-12-01) merges the six workflows into `mstack-build`.

## Problem

After specs 1 and 2 a person can get an Antigravity review only from `mstack-code-review`. In a delivery run, in a plan review and in a skill review, `mstack-vendors` still offers only `claude` and `codex`, and `mstack-build` lists `antigravity` as "not yet available as a developer" from Claude Code and Codex (spec 2, R4). The rule was written when Google's terms barred calling Antigravity from another agent; the terms read on 2026-12-01 permit it (`https://antigravity.google/terms/`, section 6), and the user lifted the rule the same day. A person who pays for Antigravity cannot yet have it write or review inside the work mstack delivers.

## Goals

1. From Claude Code or Codex, a person has Antigravity write the code of a delivery run: shown by a run of `mstack-build` with `antigravity` as the writer.
2. Antigravity reviews code and plans wherever another vendor can today: shown by `mstack-build`, `mstack-plan` and `mstack-skill-creator` each offering it.
3. Code an Antigravity developer wrote cannot reach the repository's remote by a plain push before the session reviewed it: shown by a developer run whose push fails.
4. A developer run that skipped work is never taken for a finished one: shown by a run with a denied action that is reported as a failed round.
5. The three vendors follow one rule, with no vendor-specific exception a future caller could forget: shown by the rule's text and its cases.

## Non-goals

- A second session of the session's own vendor in `mstack-build`, `mstack-plan` or `mstack-skill-creator`: a same-vendor review stays a fresh subagent of the session; picking one's own vendor as an independent reviewer is what `mstack-code-review` is for.
- Any model inside Antigravity other than the Gemini ids of the model table: the vendor of a called Antigravity run is then always `antigravity`.
- Antigravity for the product skills: `mstack-evidence` and `mstack-decisions` send nothing to another vendor, and `mstack-product-plan` and `mstack-epic` skip their cross-vendor reviewer for sources with customer feedback; none of this changes.
- A network fence for the Antigravity developer: nothing proven turns its network off; see Risks.
- More than one developer per run.

Anti-goals:
- Antigravity used as a raw model proxy for another agent's loop, or its sign-in tokens used outside its own client.
- An Antigravity developer run in the person's checkout, or in a copy that has a remote or a push address.
- A run in mode `auto` taken as autonomous: it denies what it cannot ask for and still ends with success.
- A review by Antigravity of code that an Antigravity run wrote, recorded as cross-vendor.

## Users and scenarios

1. As a developer in Claude Code or Codex, I want Antigravity to write a plan's phases while my session manages and reviews, so that I use the model I pay for.
2. As a developer whose session wrote the code, I want Antigravity as the reviewer or as a second one, so that the review comes from a third family of models.
3. As a developer with a plan to review, I want Antigravity offered as the plan's reviewer, so that the choice is the same as for code.
4. As the maintainer of a skill that calls `mstack-vendors`, I want one rule for three vendors, so that my skill needs no special case.

## Requirements

Requirements marked MODIFIED change a requirement of spec 1 or spec 2, which is named.

### R1. One rule for three vendors  [Must]
WHEN a caller asks `mstack-vendors` for a code review, a plan review or a developer, `mstack-vendors` SHALL give one row to each of `claude`, `codex` and `antigravity` that is not the vendor of the calling session's model, is not the client the session runs in and, for a review, is not a writer of the work, where `antigravity` counts as a named writer like the other two.
#### Scenario: a code review from Claude Code
- GIVEN the host `claude-code`, the writers `claude`, and the Codex and Antigravity clients installed and signed in
- WHEN the caller asks for a code review
- THEN the block has the reviewer rows `codex` and `antigravity`, and no row for `claude`
#### Scenario: Antigravity wrote the code
- GIVEN the host `claude-code` and the writers `antigravity`
- WHEN the caller asks for a code review
- THEN `antigravity` has no reviewer row, and the block does not offer it

### R2. The reviewer row of Antigravity  [Must]
WHEN `antigravity` is eligible as a reviewer and its client is installed and signed in, `mstack-vendors` SHALL give its row the complete read-only command, with the model of the caller's `Models` line, and the steps to run it.
#### Scenario: a plan review
- GIVEN a plan review asked from Codex with a `Models` entry for `antigravity`
- WHEN `mstack-vendors` answers
- THEN the row of `antigravity` is `available` with a command that denies file writes and shell commands
#### Scenario: no model given
- GIVEN the caller's `Models` line has no entry for `antigravity`
- WHEN `mstack-vendors` answers
- THEN the row of `antigravity` is `not available` with that reason, and its command cell is empty

### R3. The developer row of Antigravity  [Must]
WHEN `antigravity` is eligible as a developer and its client is installed and signed in, `mstack-vendors` SHALL give its row a command that runs in a copy of the repository without a remote and without a push address, approves every tool action without asking, and reports the run's events.
#### Scenario: a plain push from the copy
- GIVEN an Antigravity developer run in its copy
- WHEN the developer runs `git push`
- THEN the push fails, and the repository's remote holds no new commit
#### Scenario: the person's checkout
- GIVEN a developer job for `antigravity`
- WHEN the steps are followed
- THEN no file in the person's checkout changed before the session applied the reviewed changes

### R4. A denied or unfinished developer run  [Must]
IF an Antigravity developer run reports a denied tool action, an error status, another model than the one asked for, or no changes, THEN `mstack-build` SHALL treat the round as failed with that reason and SHALL NOT review or commit it as finished work.
#### Scenario: a denied action
- GIVEN a developer run whose events hold a denied tool action and whose exit code is 0
- WHEN the round ends
- THEN the round is reported as failed with the denied action named, and nothing is committed

### R5. Where Antigravity is not offered  [Must]
WHILE the calling session runs in Antigravity, whatever model it runs, `mstack-vendors` SHALL give `antigravity` no reviewer row and no developer row, and no caller SHALL start a second Antigravity session for its work, except `mstack-code-review` for a reviewer the person picked (spec 1, R6 and R20, which stay as they are beside this rule).
#### Scenario: inside Antigravity on a Gemini model
- GIVEN the host `antigravity` and a leader model whose vendor is `antigravity`
- WHEN the caller asks for a code review
- THEN the rows are `claude` and `codex` only
#### Scenario: inside Antigravity on a Claude model
- GIVEN the host `antigravity` and a leader model whose vendor is `claude`
- WHEN the caller asks for a code review
- THEN the only reviewer row is `codex`: `claude` is the vendor of the session's model, and `antigravity` is the client the session runs in

### R6. How a review by Antigravity is recorded  [Must]
WHEN a review by `antigravity` is recorded, `mstack-vendors` SHALL give it the record `cross-vendor` only when no writer of the work is `antigravity`, by the same table that decides the record for `claude` and `codex`.
#### Scenario: Claude wrote, Antigravity reviewed
- GIVEN the writers `claude` and the reviewer `antigravity`
- WHEN the record is decided
- THEN it is `cross-vendor`
#### Scenario: the writer is unknown
- GIVEN the writers `unknown` and the reviewer `antigravity`
- WHEN the record is decided
- THEN it is `writer unknown`, and not `cross-vendor`

### R7. One reviewer recommended, a second offered  [Must]
WHEN two or more vendors are available for a review, `mstack-vendors` SHALL recommend one of them, the first available in the order `codex`, `claude`, `antigravity`, on every host, and every caller SHALL offer each other available reviewer as an extra that the person can add or take instead.
#### Scenario: Codex and Antigravity from Claude Code
- GIVEN reviewer rows for `codex` and `antigravity`, both available
- WHEN `mstack-build` asks for the reviewer
- THEN the question recommends `codex` and offers `antigravity` as an extra, and a plain yes starts one review
#### Scenario: both chosen
- GIVEN the same question
- WHEN the person picks both
- THEN two reviews run with the same prompt, and each finding list is processed as a review of its own

### R8. Antigravity as the writer in mstack-build  [Must, MODIFIED: spec 2, R4]
WHEN a person starts `mstack-build` in Claude Code or in Codex and the Antigravity client is installed and signed in, `mstack-build` SHALL list `antigravity` as an available writer, and with it chosen SHALL deliver the work in the way of working in which another vendor writes.
#### Scenario: picked from Codex
- GIVEN a session in Codex with a signed-in Antigravity client and a plan of two phases
- WHEN the person picks `antigravity` as the writer
- THEN the developer question offers the default Antigravity model with its effort, phase 1 is written in the copy, the session reviews it, and the session commits the accepted tree
#### Scenario: not signed in
- GIVEN the Antigravity client is installed and not signed in
- WHEN the "who writes" question appears
- THEN `antigravity` is unavailable with the sign-in step and the name `mstack-setup`

### R9. Plan reviews and skill reviews  [Must]
WHEN `mstack-plan` reviews a plan, when a plan's start file runs inline, or when `mstack-skill-creator` reviews a skill, the calling skill SHALL offer the reviewers that `mstack-vendors` returns, `antigravity` included, by the rule of R7.
#### Scenario: a plan review from Claude Code with only Antigravity installed
- GIVEN no Codex client and a signed-in Antigravity client
- WHEN `mstack-plan` reaches its review
- THEN the plan is reviewed by `antigravity`, and no fallback review runs

### R10. Customer material stays where it is  [Must]
IF a source holds customer feedback, an interview, meeting notes or a transcript, THEN `mstack-product-plan` and `mstack-epic` SHALL skip their cross-vendor reviewer as they do today, Antigravity included.
#### Scenario: an epic from an evidence document
- GIVEN an epic whose source is an evidence document, with a signed-in Antigravity client
- WHEN the epic is reviewed
- THEN no Antigravity session is started

### R11. The vendor check knows the Antigravity client  [Must]
WHEN the vendor check of `mstack-vendors` runs, it SHALL report for `antigravity` whether its client is installed and whether it is signed in, with the reason and the fix when it is not, on every host whose session vendor is not `antigravity`.
#### Scenario: not installed
- GIVEN no Antigravity client on the machine
- WHEN the check runs from Claude Code
- THEN the lines for `antigravity` say `not installed` with the install hint, and the other vendors' lines are unchanged
#### Scenario: the check cannot tell
- GIVEN an installed client whose sign-in state the check cannot read
- WHEN the check runs
- THEN the lines say `available`, and a later sign-in error is that run's failure with the sign-in step

### R12. The answer to a person  [Should]
WHEN a person asks `mstack-vendors` which vendors they can use, `mstack-vendors` SHALL show `antigravity` with its state for each job, like the other vendors.
#### Scenario: asked in Claude Code
- GIVEN a signed-in Antigravity client
- WHEN the person asks who can write code from here
- THEN the table has a row for `antigravity` as a developer

### R13. Setup knows the Antigravity client  [Should]
WHEN a person runs `mstack-setup` in Claude Code or in Codex, `mstack-setup` SHALL report the Antigravity client among the other vendors' clients, as optional, with how to install it and sign in.
#### Scenario: client missing
- GIVEN no Antigravity client
- WHEN the person runs `mstack-setup`
- THEN its report lists the client as optional and missing, and installs it only after the person's yes

### R14. The repository's rule on Antigravity  [Must, MODIFIED: spec 1, R25]
The mstack repository's agent instructions SHALL state that every skill reaches Antigravity through `mstack-vendors`, as it reaches Claude and Codex, that eval runs and tests may start an Antigravity session, and that the two limits of Antigravity's terms (no raw model proxy, no use of its sign-in tokens outside its client) hold for every skill.
#### Scenario: a reader of the instructions
- GIVEN the instructions after this change
- WHEN a reader searches them for who may start an Antigravity session
- THEN they find `mstack-vendors` as the one route, and no sentence that limits it to one skill

### R15. An ignored entry is no longer ignored  [Must, MODIFIED: spec 1, R21]
WHEN a caller's `Models` line holds an entry for `antigravity`, `mstack-vendors` SHALL use it for the row of `antigravity` and SHALL NOT print the warning that the entry is ignored.
#### Scenario: a caller written before this change
- GIVEN a called message of the earlier form with an `antigravity` entry
- WHEN `mstack-vendors` answers
- THEN the entry fills the command of the `antigravity` row when that row is eligible, and no warning about it appears

## Constraints and assumptions

- Antigravity's headless mode, read 2026-12-01 from `https://antigravity.google/docs/cli/headless/`, `/docs/cli/modes/`, `/docs/permissions/` and `/docs/sandbox/`, client 1.5.21: a headless run cannot ask, so "any tool action that requires approval it can't obtain in headless mode is soft-denied: the run continues, exits 0, and prints a notice to stderr". Mode `auto` approves edits inside the workspace and commands inside the sandbox, which has no network; it needs a personal account and a working sandbox, and without them a headless `--mode=auto` warns and runs in default mode. `--dangerously-skip-permissions` approves every tool action and is the documented way "to auto-approve every tool for a run".
- The Antigravity developer runs with every tool action approved, in a copy without a remote (decided by the user, 2026-12-01). The copy is the one `mstack-vendors` already makes for a Claude developer: the tracked files of the current commit and the run's plan files, in a repository with no remote and no push address.
- A run's event stream names its permission mode, each tool step and the final status (`/docs/cli/headless/`); R4 reads it.
- The model table holds only Gemini ids for Antigravity, each ending in its effort; a called run names its model, and an unknown model ends the run with an error instead of another model (`/docs/cli/headless/`).
- The record table of `mstack-vendors` already holds `antigravity` as a vendor name for a writer and a reviewer.
- Today two reviewer rows occur only on the host Antigravity, and the recommendation there names both. R7 changes that host too: one is recommended and the other offered, so a run there starts one review by default where it started two (a consequence of the user's decision, named at approval). The result block keeps its form: the recommendation names one vendor, and an extra reviewer is an available reviewer row that the recommendation does not name (agent's call: no new field for callers to learn).
- Two reviews the person chose run one after another on the host Antigravity, where each run needs the client's own approval, and may run at the same time from Claude Code and Codex (agent's call: nothing there forces an order).
- Three eligible reviewers occur when the session's model is of no known vendor; R7 then recommends one and offers two.
- A fix round of an Antigravity developer continues the same conversation in the same copy; the client names a conversation in its result and takes it back with its resume flag (`/docs/cli/headless/`, flag reference). When a conversation cannot be continued, the round starts a new run with the whole brief and the findings (agent's call).
- R4 reads the run's event stream: the permission mode it names at the start, the error of each tool step, the model, and the final status. With every action approved, a denial can still come from a deny rule of the person's own settings.
- Specs 1 and 2 are built first. This spec changes three of their requirements, named in the headings.
- No real `agy -p` developer run was made for this spec. The plan's first task is one, in a copy, with a plain push that must fail and a check of whether the sandbox together with approved actions keeps the network off; if it does, the user is asked before the command changes.

## Decisions

D1. Every caller of `mstack-vendors` gets Antigravity at once. Alternatives considered: only `mstack-build`, which needs a special case in the shared rule. Decided by: user. Source: interview, round 1.
D2. One rule for three vendors, with no opt-in line. Alternatives considered: Antigravity only for callers that send a new line, which leaves a permanent special case and a trap for a future caller. Decided by: user. Source: interview, approaches.
D3. The Antigravity developer works in a copy without a remote. Alternatives considered: the person's checkout under Antigravity's sandbox, which exists only on some accounts and machines. Decided by: user. Source: interview, round 1.
D4. The developer runs with every tool action approved. Alternatives considered: mode `auto`, the agent's first recommendation, which denies what it cannot ask for and still reports success; `auto` with allow rules for the session, which keeps the sandbox but silently denies whatever no rule names. Decided by: user, after the documentation was read. Source: interview, round 1 and its follow-up.
D5. A denied action or an error status makes the round a failed one. Alternatives considered: trusting the exit code, which is 0 for a run that skipped work. Decided by: user. Source: interview, follow-up to round 1.
D6. With two reviewers available, one is recommended (`codex` first) and the other offered as an extra. Alternatives considered: both by default, which doubles the cost of every run. Decided by: user. Source: interview, round 1.
D7. No second session of the session's own vendor outside `mstack-code-review`. Alternatives considered: allowing it everywhere, which removes the meaning of the fallback review and its warning. Decided by: user. Source: interview, round 1.
D8. An installed client whose sign-in state cannot be read counts as available, and a sign-in error is that run's failure. Alternatives considered: counting it as unavailable, which hides a working client. Decided by: agent's call. Source: spec 1, constraints; R11.
D9. Tests and eval cases use stand-in clients, and one real reviewer run and one real developer run of Antigravity are made before the pull request, with their evidence in its description. Alternatives considered: stand-ins only, which leaves the real commands unproven. Decided by: agent's call. Source: the repository's rule that an instruction must work against the real tool.

## Risks

- The Antigravity developer has the network and every tool: it can push to an address typed in full, or change something outside the copy -> the copy has no remote and no push address, the brief forbids both, the session reviews every change and is the only one that commits; the risk is stated in the skill's text, as it is for the Claude developer.
- A run skips work and reports success -> R4 reads the events; a round with a denied action is failed.
- Callers written for one reviewer row meet two -> each caller's text and tests are checked for two rows in the same change (R7, R9).
- The warning for an ignored `antigravity` entry disappears while a caller still relies on it -> a search for the warning's words across the repository in the same change (R15).
- Google changes the terms or the flags -> the constraints carry the date and the version read; the real runs of D9 are repeated when the client's version changes the flags.
- Antigravity quota is used by reviews the person did not expect -> it is never the recommended reviewer when Codex is available, and every run names its reviewers before it starts.

## Verification

- R1, R2, R5, R6, R7, R11, R12, R15: tests and called-mode eval cases of `mstack-vendors`, with stand-in clients for each state.
- R3: a test of the copy (no remote, no push address) and a real developer run whose plain push fails.
- R4: eval cases of `mstack-build` with stand-in runs that hold a denied action, an error status, another model and no changes.
- R8: eval cases of `mstack-build` in Claude Code and Codex with `antigravity` as the writer, and the case of spec 2 that expected "not yet available" changed to the new answer.
- R9: eval cases of `mstack-plan` and `mstack-skill-creator` with one and with two reviewer rows.
- R10: the existing cases of `mstack-product-plan` and `mstack-epic`, unchanged, with a signed-in stand-in Antigravity client present.
- R13: the tests of the setup check.
- R14: a read of the instructions and a search for the sentences of the earlier rule.
- Every changed plugin: `node scripts/check-version-bumps.mjs` and `node scripts/check-marketplace.mjs`.

Input classes no scenario covers, and what is expected: a developer run that changes files outside the copy is not detected by anything in this spec (see Risks); a run that passes the time limit of its caller is a failed round; a `Models` entry for `antigravity` with an id the client does not know is that run's failure with the client's message; three reviewers never occur outside `mstack-code-review`, because the session's vendor is never a row.

## Open questions

- Should the Antigravity developer move from the copy to the client's own sandbox once a network-off run is proven? Owner: the user. Can wait because: the copy is the decided fence, and the plan's first task reports what the sandbox does.

## Appendix: interview record

- 2026-12-01 Evidence: `mstack-vendors`, its rules, commands and callers / Decision: eligibility is one rule in one skill, read by four callers; a Claude developer works in a copy without a remote, a Codex developer under a sandbox with the network off.
- 2026-12-01 Evidence: `agy --help` on 1.5.21 / Decision: `--mode`, `--dangerously-skip-permissions`, `--sandbox`, `--settings`, `--output-format` exist.
- 2026-12-01 Evidence: Antigravity's documentation pages on headless mode, execution modes, permissions and the sandbox / Decision: a headless run soft-denies what it cannot ask for and exits 0; mode `auto` is not full autonomy and is not available everywhere.
- 2026-12-01 Q: Antigravity for every caller of `mstack-vendors` at once? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: the Antigravity developer in a copy without a remote? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: the developer in mode `auto`? / Recommended: yes / Decision: no; the user asked for the documentation to be checked for real autonomy.
- 2026-12-01 Q: every tool action approved, inside the copy, with a denied action as a failed round? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: one reviewer recommended and the second offered, Codex first? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: still no second session of the session's own vendor in `mstack-build`? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: one rule for three vendors, or Antigravity only for callers that ask? / Recommended: one rule / Decision: one rule.
