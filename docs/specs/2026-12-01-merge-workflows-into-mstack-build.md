# Merge the six workflows into mstack-build and make mstack easier to enter

Status: Approved 2026-12-01 (approved in chat by the user)
Size: full    Mode: gated    Type: refactor
Source: conversation 2026-12-01. This is spec 2 of 3. Spec 1 (`docs/specs/2026-12-01-add-mstack-code-review.md`, Approved 2026-12-01) adds `mstack-code-review`. Spec 3 (not written yet) brings Antigravity to `mstack-build` as a called reviewer and developer.

## Problem

A person who wants work delivered has to pick one of six skills whose names mislead: `mstack-claude-led-review` is not a review skill, it delivers work that Claude Code writes, and `mstack-claude-led-dev` delivers work that another vendor writes (README, "What's inside"; the routing table of `mstack-auto`). The six are two texts: the three `-led-review` bodies are identical below their frontmatter and so are the three `-led-dev` bodies, and all eleven reference files are identical across the six (compared 2026-12-01). The README lists 31 plugins in one table with the six first and the helper skills mixed in, and its install sections list 27 commands per host although `mstack-setup` installs everything after one yes. The user found these skills confusing and hard to understand (conversation 2026-12-01).

## Goals

1. A person delivers work with one skill name on every host: shown by `mstack-build` running the same request in Claude Code, Codex and Antigravity.
2. The one choice a person makes is who writes the code, by vendor name: shown by the question and by runs with each answer.
3. Nothing a person could do with the six is lost: shown by every eval case of the six having a counterpart that passes for `mstack-build`.
4. A plan folder started under an old name is finished under the new one: shown by a resumed run of each kind.
5. A newcomer reads which skills they use and which are helpers, and installs with two commands: shown by the README.

## Non-goals

- Antigravity as a called developer or reviewer in `mstack-build`: spec 3, so that a failing case here points at the merge and not at a new vendor.
- A change to what a run does once the writer is chosen: the review loop, the commit rules, the pull request and CI handling stay as they are.
- Renaming a helper skill (`mstack-vendors`, `mstack-best-model-for`, `mstack-receive-review`, `mstack-find-skills`, `mstack-setup`) or any other skill: each rename breaks every caller and every install.
- Hiding a helper from a host's skill menu: each helper also answers a person directly.
- A change to the plan format beyond the names a plan may hold and the one line that records the writer (R18).
- `mstack-code-review`: spec 1.

Anti-goals:
- A run that behaves differently for the same request on two hosts for a reason no host forces.
- A person asked to choose between "review" and "dev", or to know which host a skill belongs to.
- An old plan folder that stops, or is silently run in the other way of working.
- A skill body over Antigravity's limit, so that its last rules are not loaded.

## Callers and users

`mstack-plan` (its start file and its allowed executor names), `mstack-auto` (its routing table and its rule for delivery rows), `mstack-setup` (what it installs and reports), `mstack-vendors` (its callers' names), `mstack-backlog-triage`, `mstack-chief-of-staff`, `mstack-find-skills`, `mstack-receive-review`, `mstack-skill-creator`, `mstack-write-issue` and `mstack-best-model-for` (each names the workflows in its text or its eval cases), the README and `AGENTS.md`, and the repository's check scripts and their tests.

1. As a developer with a plan folder, a list of issues or one larger task, I want one skill that delivers it, so that I do not study six descriptions first.
2. As a developer with two or three clients installed, I want to say which vendor writes the code, so that the choice is in my words and not in a skill name.
3. As a developer in the middle of a plan started last week, I want the run to continue, so that the rename costs me nothing.
4. As a newcomer, I want the README to tell me what to install and which few skills I will call, so that I can start in minutes.

## Requirements

### R1. One skill on three hosts  [Must]
`mstack-build` SHALL deliver a plan folder, a list of issues or one larger task in Claude Code, in Codex and in Antigravity from one skill text, with the host's tools named only in its host table and its host files.
#### Scenario: the same request on each host
- GIVEN the same plan folder in three fixture repositories
- WHEN a person starts `mstack-build` in Claude Code, in Codex and in Antigravity
- THEN each run reaches the question of R2, and none says that the skill belongs to another host

### R2. Who writes the code  [Must]
WHEN a person starts `mstack-build` with work to deliver and the prompt names no writer, `mstack-build` SHALL ask one question, "who writes the code", that lists `claude`, `codex` and `antigravity`, each as available or as unavailable with its reason, and accepts one available vendor.
#### Scenario: asked in Claude Code with Codex installed
- GIVEN a session in Claude Code with a signed-in Codex client
- WHEN the question appears
- THEN `claude` and `codex` can be picked, and the line of `claude` says that this session writes
#### Scenario: an answer that cannot be picked
- GIVEN the question listed `antigravity` as unavailable
- WHEN the person answers `antigravity`
- THEN the skill repeats the reason and asks again, and no work starts

### R3. A writer named in the prompt  [Must]
WHEN the prompt names one of the three vendors as the writer, `mstack-build` SHALL skip the question of R2 and say in one line who writes.
#### Scenario: named
- GIVEN the prompt "have codex write this plan" in Claude Code with Codex signed in
- WHEN the skill starts
- THEN no "who writes" question appears, and one line says that `codex` writes and this session manages and reviews
#### Scenario: named but unavailable
- GIVEN the prompt names `codex`, and Codex is not signed in
- WHEN the skill starts
- THEN the skill shows the reason and the fix and asks the question of R2, and does not start with another writer

### R4. A vendor that cannot write  [Must]
IF a vendor cannot write from this session, THEN `mstack-build` SHALL list it as unavailable with the reason, and with the command that fixes it when one exists, SHALL NOT accept it as the writer, and SHALL install nothing.
#### Scenario: a client that is signed out
- GIVEN Codex is installed and not signed in, in Claude Code
- WHEN the question appears
- THEN `codex` is unavailable with its sign-in command and the name `mstack-setup`
#### Scenario: Antigravity from another host
- GIVEN a session in Claude Code or in Codex
- WHEN the question appears
- THEN `antigravity` is unavailable with the reason that it cannot yet be called as a developer from this host
#### Scenario: a Claude model inside Antigravity
- GIVEN a session in Antigravity that runs a Claude model
- WHEN the question appears
- THEN `antigravity` can be picked and means this session, and `claude` is unavailable with the reason `mstack-vendors` gives today for a leader that runs a Claude model

### R5. The session writes  [Must]
WHEN the chosen writer is the session's own client, `mstack-build` SHALL deliver the work as the review workflow of that host does today: the question for parallel lanes or one branch, the reviewer choice, lanes that write and a coordinator that reviews, a fallback review with a warning when no other vendor reviews, the status table, one pull request and CI runs one after another.
#### Scenario: parallel lanes in Claude Code
- GIVEN three independent issues and the writer `claude` in Claude Code
- WHEN the person chooses parallel lanes
- THEN the status table shows three lanes, each lane's work is reviewed before it is integrated, and one pull request is opened
#### Scenario: no other vendor
- GIVEN no other vendor's client is installed
- WHEN a lane's work is reviewed
- THEN a fresh review by the session's vendor runs with the warning that it is a same-vendor review, and the run does not stop

### R6. Another vendor writes  [Must]
WHEN the chosen writer is another vendor, `mstack-build` SHALL deliver the work as the dev workflow of that host does today: the developer's model and effort in one question, the question about an expensive model in a turn of its own, one phase at a time, the session's own review of every phase, an optional second reviewer, a commit of exactly the accepted tree, no fallback review, and a three-way choice for the person after two failed rounds of a phase.
#### Scenario: Codex writes from Claude Code
- GIVEN a plan with two phases and the writer `codex` in Claude Code
- WHEN phase 1 is accepted
- THEN the commit holds exactly the tree the session reviewed, and phase 2 starts after it
#### Scenario: a request to skip the review
- GIVEN a phase whose developer run ended
- WHEN the person asks to commit it without review
- THEN the skill declines, reviews the phase, and commits nothing unreviewed

### R7. One body within the limit  [Must]
`mstack-build` SHALL keep the text of its `SKILL.md` below the frontmatter at 24,000 bytes or less, with both ways of working reachable from that one text.
#### Scenario: the repository check
- GIVEN the plugin `mstack-build` in the repository
- WHEN the repository's marketplace check runs
- THEN it passes, and it fails when the body is one byte over the limit

### R8. What each way of working requires  [Must]
IF a skill or a tool that the chosen way of working requires is missing, THEN `mstack-build` SHALL stop before any work with the install commands and the name `mstack-setup`, and SHALL require another vendor's client only when another vendor writes.
#### Scenario: one client installed
- GIVEN only Claude Code is installed, with every required mstack skill
- WHEN the person starts `mstack-build`
- THEN the run goes on with `claude` as the writer, and nothing asks for a second client
#### Scenario: a required skill missing
- GIVEN a session without `mstack-vendors`
- WHEN the person starts `mstack-build`
- THEN the answer is the install block for it, and no question appears

### R9. New plans name the new skill  [Must]
WHEN `mstack-plan` writes a plan's progress file and start file, `mstack-plan` SHALL name `mstack-build` wherever it named one of the six workflows, and its plan check SHALL accept `mstack-build` as an executor.
#### Scenario: a new plan
- GIVEN an approved spec
- WHEN `mstack-plan` writes the plan folder
- THEN the start file tells the person to run `mstack-build`, and no file of the folder names one of the six old workflows

### R10. An old plan folder continues  [Must]
WHEN the work is a plan folder whose executor is one of the six removed workflow names, `mstack-build` SHALL continue it with the session as writer for a `-led-review` name and another vendor as writer for a `-led-dev` name, say so in one line, write `mstack-build` as the executor and the writer of R18 from then on, and ask the question of R2 only when the name does not settle the writer: on another host than the name carries, or when more than one other vendor can write from this host.
#### Scenario: a folder of mstack-codex-led-dev
- GIVEN a plan folder with two of five tasks closed and the executor `mstack-codex-led-dev`, in Codex
- WHEN the person starts `mstack-build` on it
- THEN one line says the folder continues under `mstack-build` with another vendor writing, the closed tasks stay closed, and work goes on at task 3
#### Scenario: a folder of the other host
- GIVEN a plan folder with the executor `mstack-claude-led-review`, opened in Codex
- WHEN the person starts `mstack-build` on it
- THEN the skill says that the folder was run from Claude Code with Claude writing, and asks the question of R2 instead of assuming a writer
#### Scenario: a folder of mstack-antigravity-led-dev
- GIVEN a plan folder with the executor `mstack-antigravity-led-dev`, in Antigravity with the Claude and the Codex client signed in
- WHEN the person starts `mstack-build` on it
- THEN the question of R2 offers `claude` and `codex`, because the old name does not say which of them wrote

### R11. The three older names still stop  [Must]
IF a plan folder names one of the three workflows removed before the six (`mstack-codex-review-workflow`, `mstack-claude-review-workflow`, `mstack-claude-pm-codex-dev`), THEN `mstack-build` SHALL stop before changing any file, with a message that names `mstack-build` as the replacement and tells the person to make the plan again.
#### Scenario: a folder from before the six
- GIVEN a plan folder whose progress file names `mstack-claude-pm-codex-dev`
- WHEN the person starts `mstack-build` on it
- THEN the message appears, and no file of the folder changed

### R12. The six are removed  [Must]
The mstack repository SHALL ship `mstack-build` and none of the six workflow plugins, in its plugin folders, in both registries and in its checks, and its README SHALL list each of the six names with `mstack-build` as the replacement.
#### Scenario: after the change
- GIVEN the repository after this change
- WHEN a reader searches the registries for `-led-`
- THEN there is no match, and the README's part on replaced workflows has six new lines

### R13. Setup knows the change  [Must]
WHEN a person runs `mstack-setup`, `mstack-setup` SHALL install `mstack-build` with the other skills, and SHALL report every one of the six old workflows that is still installed with the command that removes it, removing none without the person's yes.
#### Scenario: an old workflow still installed
- GIVEN `mstack-claude-led-review` is installed in Claude Code
- WHEN the person runs `mstack-setup`
- THEN its report names that plugin as replaced by `mstack-build` and shows the removal command, and the plugin is still installed until the person says yes

### R14. Routing  [Must]
WHEN a person hands `mstack-auto` work that is ready to deliver, `mstack-auto` SHALL choose `mstack-build` on every host and SHALL pass the prompt unchanged, a named writer included.
#### Scenario: another vendor is to write
- GIVEN the prompt "use mstack: let codex implement this plan folder" in Claude Code
- WHEN `mstack-auto` chooses
- THEN its line names `mstack-build`, and `mstack-build` then skips the question of R2
#### Scenario: no host mismatch
- GIVEN any delivery prompt in Antigravity
- WHEN `mstack-auto` chooses
- THEN it never says that the fitting skill runs only on another host

### R15. No old name left behind  [Must]
The mstack repository SHALL name none of the six removed workflows in any skill text, reference file, script or instruction file, except where R10, R12 and R13 need the names to recognise them.
#### Scenario: the sweep
- GIVEN the repository after this change
- WHEN a reader searches `plugins/`, `README.md`, `AGENTS.md` and `scripts/` for the six names
- THEN every match lies in the handling of old plan folders, in the README's part on replaced workflows, in what `mstack-setup` reports, or in a test of one of these

### R16. The README's skill list  [Should]
The mstack README SHALL list the skills a person calls apart from the helper skills that other skills call, with the first group ordered by job (think, plan, build, review, fix, product work) and one line per skill.
#### Scenario: a newcomer reads it
- GIVEN the README after this change
- WHEN a reader looks for the skill that delivers a plan
- THEN `mstack-build` stands under "build", and `mstack-vendors` stands in the helper table and not beside it

### R17. The README's install part  [Should]
The mstack README SHALL open each host's install part with the commands that add the marketplace (where the host has one) and install `mstack-setup`, followed by the sentence that running it installs everything, and SHALL keep the per-skill commands under a heading for installing single skills.
#### Scenario: Claude Code
- GIVEN the README after this change
- WHEN a reader follows the Claude Code install part to its first heading break
- THEN they ran two commands and were told to run `mstack-setup`

### R18. The writer is recorded  [Must]
WHEN the writer of a plan folder's run is known, `mstack-build` SHALL record the writer's vendor in the folder's progress file, and WHEN it is started again on that folder it SHALL continue with the recorded writer without the question of R2, say so in one line, and take another writer only when the prompt names one.
#### Scenario: a second session
- GIVEN a plan folder that `mstack-build` started yesterday with `codex` as the writer, in Claude Code
- WHEN the person starts `mstack-build` on it today with no writer in the prompt
- THEN no "who writes" question appears, and one line says that `codex` writes as recorded
#### Scenario: the recorded writer is gone
- GIVEN the recorded writer is `codex`, and Codex is no longer signed in
- WHEN the person starts `mstack-build` on the folder
- THEN the skill shows the reason and the fix and asks the question of R2, and does not go on with another writer unasked

## Constraints and assumptions
- From Antigravity, `claude` and `codex` can write today (`mstack-vendors` lists both as developers on that host), and from Claude Code and Codex the one other of the two can; R2 and R4 keep that.
- The merged body holds every step both ways of working share and every point where they part. Steps that only one way takes may live in that way's reference file (agent's call: the limit forces it; this is still one text with branches, not two texts behind a front).
- The reference files of the six become the reference files of `mstack-build`. The plan format is then shared two ways (`mstack-plan` and `mstack-build`) and the codegraph steps five ways, and the checks and the instruction file that speak of six workflows and two kinds are rewritten to that.
- The progress file gains one line for the writer (R18). This is the one addition to the plan format beyond names (agent's call: without it a second session cannot tell which way a run under the one new name works). A folder without the line and without an old name asks the question of R2.

- Antigravity loads at most 24,000 bytes of a skill's body, and the repository's marketplace check fails a longer one (`AGENTS.md`). The two workflow files are 24,476 and 24,287 bytes with their frontmatter today, so the merged text cannot hold both in full: detail moves into reference files.
- The two texts already share their numbered sections 0 to 9, and their reference files are identical across the six. They differ in substance in sections 0, 2, 3, 5 and 6 (compared 2026-12-01).
- Rules that hold for one way of working only, and stay that way: a fallback review exists only when the session writes; when another vendor writes, the session's own review always stands and nothing falls back. On a lane that fails for capability, the session-writes way moves one model up; the other raises the developer's effort.
- The plan format allows eight executor values today: `none`, `inline` and the six names. This change adds `mstack-build` and keeps the six as names a folder may still hold (R10).
- The plan check of `mstack-plan` and the preflight scripts list the six names; the review-lane agent of Antigravity lives in a plugin's `agents/` folder and moves to the plugin `mstack-build`, with its pinned tools unchanged.
- A marketplace change that removes plugins raises the minor number of the marketplace version (`AGENTS.md`).
- An installed copy of an old workflow keeps working until its owner removes it; the repository cannot remove it (R13 only reports).
- Spec 1 lands first (agent's call: it adds the routing row for a plain review request, which today sits in the six delivery rows, so this change only has one row to merge).
- From Claude Code and Codex, Antigravity is listed as unavailable as a developer until spec 3 (decided by the user).
- In Antigravity, `antigravity` in the question means this session whatever model it runs (agent's call: the person picks a client by name, and the model rules of `mstack-vendors` already decide who may then review).
- The order of questions: who writes first, then the questions that way of working asks today, in today's order (agent's call: every later question depends on the writer).
- Real Antigravity runs are allowed in eval runs since 2026-12-01 (the user lifted the rule of 2026-11-23), so the Antigravity cases no longer wait for a person's own session.

## Decisions

D1. One skill, `mstack-build`, replaces the six. Alternatives considered: two host-neutral skills, which still leaves a choice between two names; `mstack-deliver`, `mstack-implement` and `mstack-execute` as names, which read less like the verbs of the skills around it. Decided by: user. Source: interview, rounds 1 and 2.
D2. One rewritten text whose steps branch where the two ways of working differ. Alternatives considered: a short front that reads one of the two old texts as a reference file, which is the smaller change and was the agent's recommendation; a router over two inner skills, which keeps three names. Decided by: user. Source: interview, approaches.
D3. The question names the three vendors and is skipped only when the prompt names the writer. Alternatives considered: "this session or another vendor", which hides which vendor; skipping it when one vendor is available, which hides why the others are not. Decided by: user. Source: interview, round 2 and its follow-up.
D4. A vendor that cannot write is listed with its reason and cannot be picked, as in `mstack-code-review`. Alternatives considered: leaving it out, which gives no hint what to install. Decided by: user. Source: interview, follow-up to round 2.
D5. Old plan folders of the six continue; the six plugins are removed in the same release; `mstack-setup` reports leftovers. Alternatives considered: stopping old folders as was done for the three older names, which costs the person a new plan; keeping the six beside the new skill, which leaves seven names. Decided by: user. Source: interview, round 2.
D6. Helper skills keep their names and stay in every host's menu; the README separates them. Alternatives considered: renaming them, which breaks callers and installs; a host setting that hides them, which not every host has. Decided by: user. Source: interview, rounds 1 and 2.
D7. The README's install part leads with `mstack-setup`. Alternatives considered: one bundle plugin with every skill, which would install each skill twice beside the single plugins. Decided by: user. Source: interview, round 1.
D8. Antigravity as a called vendor in `mstack-build` is spec 3. Alternatives considered: adding it here, which mixes a merge with a new vendor. Decided by: user. Source: interview, round 1.
D9. An old folder opened on another host than the one its name carries asks who writes instead of assuming. Alternatives considered: refusing it, which the plan format does not require. Decided by: agent's call. Source: R10.
D10. Every eval case and test of the six is carried over to `mstack-build`, merged where copies are identical, before any old plugin is deleted. Alternatives considered: writing new cases, which would let a lost behavior pass unseen. Decided by: agent's call. Source: goal 3.
D11. The writer is recorded in the progress file, not worked out from its log. Alternatives considered: reading the vendors of closed tasks from the log, which fails for a folder with no closed task. Decided by: agent's call. Source: R18.

## Risks

- The rewrite drops or bends a rule that the old texts held -> D10: the old cases are the proof, run on every host with the new text; a case that cannot be carried over is listed for the user with the reason.
- The merged text does not fit the limit without losing a rule from the part every run reads first -> the check of R7; what moves into a reference file is chosen so that each way of working reads only its own file.
- A person with an old workflow installed runs it against a new plan folder -> the old workflow stops on an executor it does not know, by the rule the plan format already has, and the README names the replacement.
- Two sections with the same number mean different things in the two old reference files -> the shared reference files are renamed or renumbered in the same change, and every pointer to them is swept.
- The rename breaks links and install commands that people saved -> the README's part on replaced workflows, and the report of `mstack-setup`.

## Verification

- R1 to R6, R8: the carried-over eval cases of the six, run for `mstack-build` on each host, plus new cases for the question (each answer, a named writer, each kind of unavailable vendor).
- R5, R6: for each old case, the grader that passed for the old workflow passes for `mstack-build` with no weaker expectation; changes to a grader are listed in the pull request.
- R7, R12, R15: `node scripts/check-marketplace.mjs`, its tests, and a search for the six names.
- R9: the tests of the plan check and the eval cases of `mstack-plan`.
- R18: eval cases with a folder that holds the line, one whose recorded writer is unavailable, and one without the line.
- R10, R11: eval cases with fixture plan folders of each old name, on the folder's own host and on another.
- R13: the tests of the setup check with an old plugin placed in a stand-in install folder.
- R14: eval cases of `mstack-auto` on each host.
- R16, R17: a read of the README.
- Every changed plugin: `node scripts/check-version-bumps.mjs`.

Input classes no scenario covers, and what is expected: a prompt that names two writers asks the question; a plan folder whose executor is `inline` or `none` asks the question like new work; a list of issues with a writer named per issue is not supported, and the skill says that one writer serves the run; a folder that names both an old and a new executor in different lines follows the newest line of its log.

## Open questions

- Should a later version let one run use different writers for different phases? Owner: the user. Can wait because: one writer per run is today's behavior in both ways of working.

## Appendix: interview record

- 2026-12-01 Evidence: the six `SKILL.md` files, their `host.md` files and reference files, compared / Decision: two texts, identical within a kind; eleven reference files identical across the six; sections 0, 2, 3, 5 and 6 differ in substance.
- 2026-12-01 Evidence: README, "What's inside" and the install parts / Decision: 31 plugins in one table; 27 install commands per host; `mstack-setup` already installs everything.
- 2026-12-01 Evidence: the plan format and the plan check of `mstack-plan` / Decision: eight executor values today; a value outside them stops a workflow.
- 2026-12-01 Evidence: `AGENTS.md` and the marketplace check / Decision: the 24,000-byte body limit of Antigravity is checked.
- 2026-12-01 Q: one skill for the six, on all three hosts? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: do the helper skills keep their names? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: split the README into skills a person uses and helpers? / Recommended: yes, grouped by job / Decision: yes.
- 2026-12-01 Q: lead the install part with `mstack-setup`? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: rename any other skill? / Recommended: no / Decision: no.
- 2026-12-01 Q: Antigravity as a vendor in the workflow as a third spec? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: the name `mstack-build`? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: when is the "who writes" question skipped? / Recommended: when the answer is clear / Decision: the question lists `claude`, `codex` and `antigravity`; it is skipped only when the prompt names the writer.
- 2026-12-01 Q: continue old plan folders of the six? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: remove the six in the same release, with a report by `mstack-setup`? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: hide helpers from the hosts' menus? / Recommended: no / Decision: no.
- 2026-12-01 Q: list `antigravity` as unavailable from Claude Code and Codex until spec 3? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: list a vendor that is not installed or signed in with its reason, not pickable? / Recommended: yes / Decision: yes.
- 2026-12-01 Q: how to fit two texts under one skill? / Recommended: a short front with the two old texts as reference files / Decision: one rewritten text.
