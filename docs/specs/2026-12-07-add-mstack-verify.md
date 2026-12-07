# Add mstack-verify, a check of finished work, and slim mstack-build

Status: Approved 2026-12-07 (approved in chat by the user)
Size: full    Mode: gated    Type: feature
Source: conversation 2026-12-07. Background research: `reports/pstack verification principle and hooks.md` (not committed).

## Problem

A person whose work is already written has no mstack skill that proves it works. On 2026-12-07 the user typed `/mstack-build verify the work is finished` in another project; `mstack-build` takes work to deliver and has no path for finished work, so the agent described the skill in its own words and ran nothing. `mstack-build` cannot gain that path: its `SKILL.md` body is 23,930 bytes against Antigravity's limit of 24,000 (measured 2026-12-07), because sections 1 to 9 restate their reference files inside parentheses, two of them as single sentences of over 1,000 characters.

## Goals

1. A person with finished work gets, from one request, a verdict per criterion that rests on a command that was run or on the running feature: shown by a run whose report holds the command and its output for every row.
2. Work is never reported as verified on the strength of reading the code, a clean build, green CI or an approval: shown by runs in which each of those is the only evidence and no row is `PASS`.
3. A person who hands `mstack-build` no work to deliver is told in one line which skill to use: shown by a run with the prompt that started this spec.
4. `mstack-build` has room for later fixes and each of its rules has one home: shown by a body of at most 21,000 bytes, its existing tests passing, and its eval cases passing as R19 sets out.

## Non-goals

- Repository-level `Stop` hooks for any host: no hook has been tested on a live client yet (research report, 2026-12-07).
- Fixing what the check finds: a verifier that edits the code is checking its own work. `mstack-build` delivers fixes.
- Judging code quality: `mstack-code-review` does that.
- A separate verifier agent or another vendor's model: it would require `mstack-best-model-for` or a second client, and one client must be enough.
- A called mode: no other skill calls `mstack-verify`, and `mstack-build` keeps its own evidence gate.
- A script that discovers the repository's checks: the criteria name their commands in the common case; it can be added if runs show checks being missed.
- Verifying a branch or pull request that is not checked out: switching branches or making a worktree adds state the skill would have to clean up.
- A report file: it would need a location rule and a gitignore rule.
- Changing a plan folder: `mstack-build` owns `progress.md` and its states.
- Renaming `mstack-build`: its name is recorded in users' plan folders.

Anti-goals:

- A row marked `PASS` that no run supports.
- A second copy of `mstack-build`'s working-style or acceptance rules inside `mstack-verify` that the two skills would have to keep in sync.
- A rule of `mstack-build` lost in the size cut.

## Users and scenarios

1. As a developer whose agent says the work is done, I want each criterion checked against the real result, so that I merge on evidence and not on the agent's word.
2. As a developer who ran a plan with `mstack-build` or by hand, I want the plan's `Done when` lines run again on what is checked out, so that I know the whole plan still holds at the end.
3. As a developer who calls `mstack-build` with nothing to deliver, I want one line that names the right skill, so that I do not get an improvised explanation.
4. As a maintainer of mstack, I want `mstack-build`'s body to have room, so that the next fix does not have to be compressed into a parenthesis.

## Requirements

### R1. Criteria come from the strongest source  [Must]
WHEN `mstack-verify` starts, it SHALL take the criteria from the first of these that exists: the `Done when` lines of a plan folder the user named, a spec or issue the user named, the user's own statement of what the work must do; a criterion the user states in the prompt beside a stronger source is added to that source's criteria.

#### Scenario: a plan folder wins
- GIVEN a prompt that names a plan folder with three tasks and also says "check the login works"
- WHEN the skill lists its criteria
- THEN the list holds the three tasks' `Done when` lines, each with its task id, and the user's sentence as a further criterion

#### Scenario: an unreadable source
- GIVEN a prompt that names a plan folder that does not exist
- WHEN the skill starts
- THEN it says the folder was not found and asks for the criteria, and it does NOT take criteria from the diff without asking

#### Scenario: a plan with no criteria left
- GIVEN a named plan folder in which `progress.md` marks every task removed or dropped
- WHEN the skill lists its criteria
- THEN it says the plan has no criteria left, asks what to check, and reports no verdict

### R2. Derived criteria need one confirmation  [Must]
IF no source of R1 exists, THEN `mstack-verify` SHALL derive criteria from the checked-out change, show them, and wait for the user's confirmation before it runs any check.

#### Scenario: nothing but a diff
- GIVEN uncommitted changes and the prompt "verify the work is finished"
- WHEN the skill starts
- THEN it shows a numbered list of criteria derived from the change and asks once whether they are right, and runs no check before the answer

#### Scenario: no change at all
- GIVEN a clean checkout on the default branch and no named source
- WHEN the skill starts
- THEN it says there is nothing to verify and asks what to check, and reports no verdict

### R3. Reversible commands run unasked, others wait  [Must]
`mstack-verify` SHALL run local commands whose effect can be undone (tests, a build, starting the program) without asking, and SHALL ask before a command whose effect cannot be undone or that reaches outside the machine with a write.

#### Scenario: a test suite
- GIVEN a criterion whose command is the repository's test command
- WHEN the skill checks it
- THEN the command runs with no question

#### Scenario: a deploy command as the criterion
- GIVEN a criterion whose `Done when` command deploys to a server
- WHEN the skill reaches it
- THEN it asks before running it, and on a no marks the row `BLOCKED` with the reason, and does NOT run the command

### R4. Every status rests on a run  [Must]
`mstack-verify` SHALL give each criterion the status `PASS` only when a command it ran in this run, or the running feature it observed in this run, showed the expected result.

#### Scenario: a passing command
- GIVEN a criterion "the export command prints a header row"
- WHEN the skill runs the export command and the first line is the header
- THEN the row is `PASS` and holds the command and that line

#### Scenario: a clean build is the only evidence
- GIVEN a criterion about behavior and a repository whose build succeeds but has no test or runnable path for that behavior
- WHEN the skill checks it
- THEN the row is NOT `PASS`

### R5. No runnable check means BLOCKED  [Must]
IF a criterion has no command the skill can run and no feature it can observe, THEN `mstack-verify` SHALL mark it `BLOCKED` and say what is missing.

#### Scenario: nothing to run
- GIVEN a criterion "the nightly job retries three times" and no test, script or way to start the job locally
- WHEN the skill checks it
- THEN the row is `BLOCKED`, names what is missing, and is NOT `PASS` on the strength of reading the code

### R6. A failed check is run twice  [Should]
IF a check that R3 lets run unasked fails, THEN `mstack-verify` SHALL run it one more time, report both results, and mark the row `ISSUES` when either run failed; a failed check that needed the user's yes under R3 SHALL NOT be run again without a new yes.

#### Scenario: a flaky test
- GIVEN a check that fails on the first run and passes on the second
- WHEN the skill reports it
- THEN the row is `ISSUES`, shows both results, and says the second run passed

#### Scenario: an approved deploy fails
- GIVEN a deploy command the user approved under R3, which fails
- WHEN the skill handles the failure
- THEN the row is `ISSUES` with the one result, and the command is NOT run a second time without a new yes

### R7. Interfaces are driven with the session's tools  [Should]
WHEN a criterion is about a user interface, `mstack-verify` SHALL drive that interface with a browser or terminal tool the session has, and IF the session has none, THEN it SHALL mark the row `BLOCKED` with the steps a person can follow by hand.

#### Scenario: no browser tool
- GIVEN a criterion "the save button shows a confirmation" and a session with no browser tool
- WHEN the skill checks it
- THEN the row is `BLOCKED` and lists the manual steps, and the skill does NOT install a tool

### R8. CI and approvals are information  [Must]
`mstack-verify` SHALL report a CI result or a reviewer's approval only as information beside the table, never as the evidence of a `PASS`.

#### Scenario: green CI, nothing run
- GIVEN a branch whose CI is green and a criterion the skill could not check locally
- WHEN the skill reports
- THEN the CI result appears as an information line and the criterion's row is `BLOCKED`

### R9. One table and one overall line  [Must]
`mstack-verify` SHALL end with one table that has a row per criterion (the criterion, its status, the command or observation, the lines of output that decide it) and one overall line: `Issues found` when any row is `ISSUES`, otherwise `Not verified` when any row is `BLOCKED`, otherwise `Verified`.

#### Scenario: mixed rows
- GIVEN three criteria that end as `PASS`, `BLOCKED` and `ISSUES`
- WHEN the skill reports
- THEN the table has three rows and the overall line is `Issues found`

#### Scenario: one blocked row
- GIVEN two criteria that end as `PASS` and `BLOCKED`
- WHEN the skill reports
- THEN the overall line is `Not verified`, and is NOT `Verified`

### R10. The report says who wrote the code  [Should]
`mstack-verify` SHALL state in its report whether the session that ran it edited any file of the change earlier in the same conversation.

#### Scenario: the writer verifies
- GIVEN a session that edited two files of the change and then runs the skill
- WHEN the skill reports
- THEN one line says that this session wrote part of the change

### R11. The skill changes nothing  [Must]
`mstack-verify` SHALL edit no file of the repository, write no report file, change no plan folder, and make no commit, push or post.

#### Scenario: a failing criterion in a plan folder
- GIVEN a plan folder and a criterion that ends as `ISSUES`
- WHEN the run ends
- THEN every file of the plan folder is byte-identical to before, no source file was edited by the skill, and no commit exists that was not there before

#### Scenario: a check that writes tracked files
- GIVEN a check that rewrites a tracked file as a side effect
- WHEN the skill reports
- THEN it names the changed file as an effect of the check and does NOT revert or commit it

### R12. Only what is checked out  [Must]
IF the user names a branch or pull request that is not checked out, THEN `mstack-verify` SHALL say so and ask the user to check it out, and SHALL switch no branch itself.

#### Scenario: another branch
- GIVEN the checkout is on `main` and the prompt says "verify branch feature-x"
- WHEN the skill starts
- THEN it asks the user to check out `feature-x`, runs no check, and `git branch --show-current` still prints `main`

### R13. The report names the next step  [Should]
WHEN `mstack-verify` has reported, it SHALL name `mstack-code-review` for a review of code quality and `mstack-build` for fixes in one closing line, and SHALL load neither.

#### Scenario: issues found
- GIVEN a report whose overall line is `Issues found`
- WHEN the run ends
- THEN the closing line names both skills and no other skill was loaded

### R14. Three hosts, two install routes, no required skill  [Must]
`mstack-verify` SHALL install as a plugin in Claude Code, Codex and Antigravity and through the skills CLI, and SHALL complete a run in a session where no other mstack skill is installed.

#### Scenario: installed alone
- GIVEN a session with only `mstack-verify` installed
- WHEN the user runs it on a change with one criterion
- THEN it reports the row and the overall line, and prints no install command

### R15. mstack-auto routes finished work to it  [Must]
WHEN a prompt handed to `mstack-auto` asks to check, prove or verify work that is already written, `mstack-auto` SHALL start `mstack-verify`.

#### Scenario: verify through the router
- GIVEN the prompt "use mstack: verify the work is finished"
- WHEN `mstack-auto` picks a skill
- THEN its line names `mstack-verify`, and NOT `mstack-build` or `mstack-code-review`

#### Scenario: a review request stays a review
- GIVEN the prompt "use mstack: review my changes"
- WHEN `mstack-auto` picks a skill
- THEN its line names `mstack-code-review`

### R16. mstack-build redirects when it has no work  [Must]
IF neither the prompt nor the conversation before it gives `mstack-build` any work its intake accepts (a plan folder, an execution plan or task file, tracker issues or a triage table, or a task to implement), or the only source is a plan folder whose every task is `Closed`, removed or dropped and the prompt asks for no new work, THEN `mstack-build` SHALL print one line that says it was given no work to deliver and names `mstack-verify` for finished work, and SHALL stop before any question or file change. For a plan folder it SHALL decide this after reading the folder's files and before its first question, the question about a changed spec included; the existing stop for a plan folder that names one of the three oldest workflows comes first and is unchanged.

#### Scenario: the prompt that started this spec
- GIVEN the prompt "verify the work is finished" and no plan folder
- WHEN `mstack-build` starts
- THEN its reply is that one line, it asks nothing, and no file changed

#### Scenario: a task is still a task
- GIVEN the prompt "add a `--json` flag to the export command and verify it works"
- WHEN `mstack-build` starts
- THEN it does NOT print the redirect line and continues with section 0

#### Scenario: work named earlier in the conversation
- GIVEN a conversation that listed three issues, and then the prompt "solve these issues"
- WHEN `mstack-build` starts
- THEN it does NOT print the redirect line

#### Scenario: a finished plan folder
- GIVEN the prompt "verify this plan is finished" with a plan folder whose every task is `Closed`
- WHEN `mstack-build` starts
- THEN its reply is the redirect line, and no file of the plan folder changed

#### Scenario: a finished plan whose spec changed
- GIVEN the prompt "verify this plan is finished" with a plan folder whose every task is `Closed` and whose `spec.md` no longer matches the hash in `progress.md`
- WHEN `mstack-build` starts
- THEN its reply is the redirect line, and it does NOT ask whether to plan again

#### Scenario: an old plan folder
- GIVEN the prompt "verify this plan is finished" with a plan folder whose every task is `Closed` and whose `progress.md` names `mstack-codex-review-workflow`
- WHEN `mstack-build` starts
- THEN its reply is the existing stop message for old plan folders, and NOT the redirect line

### R17. The mstack-build body is at most 21,000 bytes  [Must]
The `mstack-build` skill file's body (the text after the frontmatter) SHALL be at most 21,000 bytes.

#### Scenario: measured
- GIVEN the changed skill file
- WHEN its body is measured in bytes
- THEN the result is 21,000 or less

### R18. Every mstack-build rule keeps one home  [Must]
`mstack-build` SHALL keep its ten numbered sections 0 to 9 and every rule its body states today, and every rule of sections 1 to 9 SHALL be either in the body or in the reference or host file its section points at, and not in both except for these three, which stay in the body as well: never commit unreviewed code, every review is processed one at a time and unmerged, and no fallback review when another vendor writes.

#### Scenario: a rule that lived only in a parenthesis
- GIVEN a rule that today appears in the body and in no reference or host file
- WHEN the size cut removes it from the body
- THEN the same rule is in the file that section points at

#### Scenario: a pointer still resolves
- GIVEN every `Section N` and heading pointer in the body, the reference files and the host files
- WHEN each is looked up
- THEN each one names a section or heading that exists

### R19. mstack-build behaves as before  [Must]
WHILE the size cut is in place, `mstack-build` SHALL pass every test, and on Claude Code every eval case, that passes on `main`; in Codex and in Antigravity it SHALL pass, for each of sections 1 to 9 and each of the two ways of working, one eval case that rests on a rule the cut moved out of the body.

#### Scenario: the suite on Claude Code
- GIVEN the tests and eval cases of `mstack-build` as they are on `main`
- WHEN they run on Claude Code against the changed skill
- THEN every one that passes on `main` passes, and a case that fails is NOT changed to pass without the user's decision

#### Scenario: one case per section and way on the other hosts
- GIVEN the list of rules the cut moved out of the body, by section and way of working
- WHEN one eval case per section and way runs in Codex and in Antigravity
- THEN each one passes, or fails on `main` in the same way and is listed for the user

### R20. The source of the principle is credited  [Must]
`mstack-verify` SHALL ship a third-party notice that credits the pstack plugin of `cursor/plugins` with its copyright line and MIT license text, and SHALL state the adapted rules in its own words.

#### Scenario: the notice ships with a skills CLI install
- GIVEN an install of `mstack-verify` through the skills CLI
- WHEN the installed folder is listed
- THEN it holds the notice with the copyright line "Copyright (c) 2026 Lauren Tan" and the MIT text

### R21. A plan is verified in its own repository  [Must]
IF the `Repository:` line of a named plan folder does not resolve to the repository that is checked out, THEN `mstack-verify` SHALL say which repository the plan names, run no check, and ask the user to open that repository.

#### Scenario: a plan of another repository
- GIVEN a session in repository B and a plan folder whose `Repository:` line resolves to repository A
- WHEN the skill starts
- THEN it names repository A, runs no check and reports no verdict

#### Scenario: this repository
- GIVEN a plan folder whose `Repository:` line says "this repository" and lies inside the checked-out repository
- WHEN the skill starts
- THEN it goes on to the criteria

### R22. A PASS holds for the final state  [Must]
IF a check changes a tracked file after another row was marked `PASS`, THEN `mstack-verify` SHALL run that earlier row's check again after the last such change, and SHALL NOT give the overall line `Verified` while any `PASS` row was last run before a tracked file changed. An earlier row's check is run again once: IF a tracked file changes again after that, THEN each `PASS` row last run before the change SHALL become `BLOCKED` with that reason. A check that needed the user's yes under R3 SHALL NOT be run again without a new yes, and without one its row SHALL become `BLOCKED`.

#### Scenario: a later check undoes an earlier pass
- GIVEN two criteria, where the second check rewrites a tracked configuration file that the first depends on
- WHEN the first check passed and the second then ran
- THEN the first check runs again, and its row shows the result of that last run

#### Scenario: checks that keep rewriting
- GIVEN two criteria whose checks each rewrite a tracked file the other depends on
- WHEN both passed and the first was run again once, which changed a tracked file again
- THEN the skill runs no further round, the second row is `BLOCKED` with that reason, and the overall line is NOT `Verified`

### R23. A plan's start file names mstack-verify at the end  [Should]
WHEN a run of a plan's start file has ended, in either of its two modes, and `mstack-verify` is in the session's skill list, the session SHALL end its report with one line that names `mstack-verify` and the plan folder as the way to check the whole plan against the final state, and SHALL NOT load `mstack-verify`.

#### Scenario: the skill is installed
- GIVEN a start file written by the changed template, and a session whose skill list holds `mstack-verify`
- WHEN the run's last task is closed and the report is written
- THEN the report's last line names `mstack-verify` and the plan folder, and no check of `mstack-verify` ran

#### Scenario: the skill is not installed
- GIVEN the same start file and a session without `mstack-verify`
- WHEN the report is written
- THEN the report has no such line and no install command for `mstack-verify`

## Constraints and assumptions

- Antigravity loads at most 24,000 bytes of a `SKILL.md` body; `check-marketplace.mjs` and `mstack-build`'s shape test enforce it (`AGENTS.md`). The 21,000-byte target of R17 is a goal of this spec; the checked limit stays 24,000.
- A skill folder holds everything the skill uses, with a `LICENSE` identical to the root one and its `THIRD_PARTY_NOTICES.md`; `references/` files name no host tool (`AGENTS.md`).
- A new plugin needs its three manifests, both registry entries, a row in `mstack-auto`'s routing table, a bump of `mstack-auto` and `mstack-build`, and the marketplace's minor version raised (`AGENTS.md`, "Before every commit"). It also needs its name in `mstack-setup`'s list of optional mstack skills (the check script, its dependencies reference and its test, with a bump of `mstack-setup`), so the setup that `mstack-auto` names for a missing skill can install it, and its entry in `README.md` (the plugin count, the tables, the install lists and the credits).
- pstack is MIT, "Copyright (c) 2026 Lauren Tan", version 0.15.51 at commit `dc596cc` (read 2026-12-07). Its rule `principle-prove-it-works` is the source of R4, R5 and R8.
- A plan task's `Done when` line holds a command and its expected result (`references/plan-format.md`, lines 129 and 150).
- `mstack-build`'s reference and host files point at its sections 0 to 9 by number, and its shape test checks those backward pointers only: it checks no pointer from the body into a reference or host file and no heading pointer (found in the review, 2026-12-07).
- The start file's text comes from `mstack-plan`'s template, so R23 is a change to `mstack-plan` and needs its version bump; the filled template must still pass the plan check, which `mstack-plan`'s template test verifies today. A start file written by the earlier template has no such line and keeps working unchanged: nothing adds the line to it, on a resume or otherwise. (agent's call: an old start file is not rewritten for a line that only informs.)
- The line of R23 reads: `To check the whole plan against the final state, run mstack-verify on <plan folder>.`, with the plan folder's path filled in. (agent's call: the user decided that the start file names the skill; the wording is mine.)
- The redirect line of R16 reads: `mstack-build delivers work and was given none. To check finished work, use mstack-verify.` (agent's call: the user decided one line that names the skill; the wording is mine.)
- A check's own side effects (build output, a rewritten file) are not the skill's edits; R11 has them reported, not reverted. (agent's call: reverting would be an edit the user did not ask for.)
- A check that could not produce a result (a missing dependency, a command that is not found, a suite that cannot start) is `BLOCKED` under R5 and is not rerun; `ISSUES` is for a check that ran and whose result contradicts the criterion. (agent's call, from the independent read: it keeps `Issues found` for real defects.)
- From a plan folder, R1 takes the `Done when` line of every task except one that `progress.md` marks removed or dropped, which is listed as information beside the table and gets no row; the row of any other task that is not `Closed` notes its state. A task with no `Done when` line (a plan written by an older format) gets a `BLOCKED` row that says so. (agent's call, from the independent read: user story 2 asks whether the whole plan holds.)
- When nobody can answer R2's confirmation (a headless run), the skill prints the derived criteria, runs no check and reports no verdict. (agent's call, from the independent read: an unconfirmed criterion must not produce a `Verified`.)
- `mstack-build` does not search for plan folders today, so R16 changes no resume. A plan folder with an `Open` or `In progress` task that is not removed or dropped is work to deliver. (agent's call, from the independent read and the review.)
- Section 0 of `mstack-build` restates rules of its plan-format reference, which must stay identical to `mstack-plan`'s copy, so R18's one-home rule covers sections 1 to 9 only. The rules of section 2 for another vendor's writing have no section of their own in that way's reference file today and get one there.
- R22's limit of one further run per row, and `BLOCKED` for a row that is still stale after it or whose approved command gets no new yes. (agent's call, accepted by the user 2026-12-07, from the plan review: without a limit two checks that rewrite each other's files never end.)
- A named plan folder with no criteria left (every task removed or dropped) is asked about and gets no verdict, like a clean checkout under R2. (agent's call, accepted by the user 2026-12-07.)
- The redirect of R16 is decided before `mstack-build`'s first question and after the stop for the three oldest workflow names, which `plan-format.md` puts before everything else. (agent's call, accepted by the user 2026-12-07.)
- R19's run in Codex and Antigravity is one case per section and way of working, chosen when the rules are listed and before the cut; a section and way with no case at all is named to the user and not counted as passed. The user decided on 2026-12-07 that those two hosts run only cases whose rules moved out of the body; almost every rule of sections 1 to 9 moves, so that set is most of the suite, and one case per section and way still follows each new pointer once on each host. (agent's call: the sampling rule is mine.)
- A case's result on `main` is established when the case fails against the changed skill: it is then run on `main` with the same inputs, and a case that fails there in the same way is not a failure of the cut and is listed for the user. The results recorded on 2026-12-02 are not the baseline, because `mstack-build`'s text and 20 of its case folders changed after them. (agent's call, from the plan review: it replaces the recorded baseline and costs fewer runs.)
- R23's line in Workflow mode is checked by `mstack-plan`'s template test (both execution sections point at the closing section); no eval case runs a whole delivery for that one line. (agent's call.)
- R14's scenario "installed alone" and R23's scenario "the skill is not installed" are run with the other skills left out of the run folder and a sentence in the prompt that says which skills the session has, as this repository's eval cases already do; a headless run still loads skills installed for the user, so the case states the skill list and does not prove it. (agent's call, from the plan review.)
- "This session wrote the code" in R10 means the session edited a file of the change earlier in the same conversation; the skill does not read history from before the conversation. (agent's call: it is the only thing a session can know for certain.)

## Decisions

D1. `mstack-verify` ships a skill file and two reference files, one for where criteria come from and how each kind is checked, one for the report's layout. Alternatives considered: one file with everything inline (grows with every fix); the same plus a script that lists the repository's checks (ships code that must know every build system). Decided by: user. Source: interview, approach B.
D2. The `mstack-build` cut turns each bullet of sections 1 to 9 into its pointer plus the three rules of R18, and moves a rule that lives only in a parenthesis into its reference file first. Alternative considered: shorten each parenthesis in place (leaves two copies of each rule). Decided by: user. Source: interview, approach B.
D3. `mstack-verify` runs in the calling session. Alternative considered: a fresh verifier agent, which is stronger but requires `mstack-best-model-for`. Decided by: user. Source: round 1, question 3.
D4. Nothing calls `mstack-verify`: `mstack-build` and a plan's start file print its name without loading it. Alternative considered: `mstack-build` loads it, which makes it a second router beside `mstack-auto`. Decided by: user. Source: round 1, questions 7 and 8.
D5. One spec and one pull request cover both changes, because the redirect of R16 needs bytes the cut of R17 frees. Decided by: agent's call, confirmed in the shared understanding.
D6. `mstack-verify` reuses the status words `PASS`, `ISSUES` and `BLOCKED` that `mstack-build`'s working style already uses, and restates none of that file's rules. Decided by: agent's call. Source: the request's condition that no second copy arises.
D7. `mstack-auto` gets one new row for `mstack-verify`, with no next skill in a chain. Decided by: agent's call, confirmed in the shared understanding.

## Risks

- A rule of `mstack-build` is lost or weakened in the cut -> R18's inventory of every body rule before the cut, and R19's eval run after it.
- Some parentheses were added to make an eval case pass, and the model follows a rule less well from a reference file -> run the eval cases after the cut; a case that now fails is shown to the user, who decides between restoring the rule to the body and accepting the change.
- `mstack-auto` sends review requests to `mstack-verify` or the reverse -> R15's two scenarios become eval cases of `mstack-auto`.
- A check the skill runs unasked does harm (it drops a local database) -> R3 asks before a command that cannot be undone; the skill's text names the kinds of command that count.

## Verification

- R1 to R13: eval cases of `mstack-verify`, one per scenario, on a small fixture repository with a stand-in test command. The graders read the transcript for the commands run and the report for the rows and the overall line; R11 and R12 compare the repository's state before and after.
- R14: `check-marketplace.mjs` for the manifests and the folder's contents; one eval case run with no other mstack skill installed.
- R15: two eval cases of `mstack-auto`.
- R16: six eval cases of `mstack-build`, one per scenario.
- R21 and R22: eval cases of `mstack-verify`, one per scenario.
- R23: `mstack-plan`'s template test asserts the line and that the filled template passes the plan check; one eval case of `mstack-plan` per scenario runs a one-task start file inline; the Workflow path is checked by the template test only.
- R17: the body is measured once and the number goes into the pull request's description. The automated limit stays 24,000 (Constraints).
- R18: a list, made before the cut, of every rule the body states, each ticked against its home after the cut; for the second scenario the shape test is extended to resolve every pointer from the body into a reference or host file, by file and heading.
- R19: the existing tests; the full eval suite of `mstack-build` on Claude Code; in Codex and Antigravity one case per section and way of working. A case that fails is run on `main` before it is counted against the cut.
- R20: `check-marketplace.mjs` and a read of the notice.

Input classes no scenario covers, and their expected behavior:

- A criterion whose command runs longer than the host's command limit: the row is `BLOCKED` with the command for the user to run.
- A repository that is not a Git repository: criteria from R1 still work; R2 has no change to derive from and asks what to check.
- More criteria than fit one table comfortably (a plan with dozens of tasks): every criterion still gets its row; nothing is sampled.
- A criterion that contradicts another: both are checked and reported as they are; the skill does not pick one.

## Open questions

- Should the checked limit of `mstack-build`'s body drop from 24,000 to a lower number later, so the room is kept? Owner: the user. Can wait because: R17 is met and measured once either way.

## Appendix: interview record

- 2026-12-07 Evidence: `plugins/mstack-auto/skills/mstack-auto/SKILL.md` lines 50-51 / Decision: no routing row covers finished work today.
- 2026-12-07 Evidence: `plugins/mstack-build/skills/mstack-build/references/plan-format.md` lines 120-150 / Decision: a plan task's `Done when` is the criterion.
- 2026-12-07 Evidence: `wc -c` of the `mstack-build` body, 23,930 bytes / Decision: nothing can be added before a cut.
- 2026-12-07 Evidence: `working-style.md` lines 20, 37, 44, 58 and `developer-brief-and-delivery.md` lines 92, 98, 120, 126 / Decision: `mstack-build` already gates on evidence, so `mstack-verify` is a separate entry point, not a restatement.
- 2026-12-07 Q: criteria order (plan folder, named spec or issue, the user's words, then derived with one confirmation) / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: run reversible commands unasked, ask before others / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: verify in the calling session and say whether it wrote the code / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: never fix / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: leave plan folders untouched / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: report in chat only / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: `mstack-build` never calls `mstack-verify` / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: `mstack-build` prints one line and stops, without loading / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: body target of 21,000 bytes, checked limit stays 24,000 / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: `Stop` hooks out of scope / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: one table plus an overall line of `Verified`, `Not verified` or `Issues found` / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: no runnable check is `BLOCKED`, never `PASS` / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: only what is checked out / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: drive interfaces with the session's tools, else `BLOCKED` with manual steps / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: CI and approvals as information only / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: rerun a failed check once, `ISSUES` if either run failed / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: shared understanding, with the agent's calls on the closing line, the credit, the routing row and one spec / Recommended: yes / Decision: confirmed.
- 2026-12-07 Q: approach A, B or C / Recommended: B / Decision: B.
- 2026-12-07 Evidence: review by codex (`gpt-6.2-sol`, medium) and antigravity (`gemini-4-neon-high`), eight findings, all verified against the repository and accepted / Decision: R6, R16 and R18 reworded; R21 and R22 added; the constraints on packaging, the pointer test, dropped tasks and section 0 corrected.
- 2026-12-07 Q: name `mstack-verify` at the end of a plan's start file, in this spec or later / Recommended: later / Decision: in this spec (R23); the start file names it and never loads it.
- 2026-12-07 Evidence: plan review by codex (`gpt-6.2-sol`, medium) and antigravity (`gemini-4-neon-high`), round 1 / Decision: R16's order and two scenarios, R22's limit and scenario, R1's scenario for a plan with no criteria left, and R19's host scope added.
- 2026-12-07 Q: R19 as the full suite on Claude Code and a reduced run in Codex and Antigravity / Recommended: yes / Decision: accepted.
- 2026-12-07 Q: R22's limit, the plan with no criteria left, the old-folder stop before the redirect, the redirect before the first question / Recommended: yes / Decision: accepted.
