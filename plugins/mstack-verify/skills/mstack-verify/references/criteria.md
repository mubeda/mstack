# Criteria and checks

Read this before step 1 of `SKILL.md`. Each rule is stated once, here.

## Where the criteria come from

Take the criteria from the first of these that exists:

1. The `Done when` lines of a plan folder the user named.
2. A spec or an issue the user named: its acceptance criteria, or its requirements with their scenarios.
3. The user's own statement of what the work must do.

A criterion the user states in the prompt beside a stronger source is added to that source's criteria, as a further criterion. A named source that does not exist or cannot be read is said to be missing, and you ask for the criteria. Never fall back to the diff without asking.

## A plan folder

A plan folder is a folder in the plan format of `mstack-plan`: it holds `plan.md`, `progress.md` and its phase files.

**Its repository.** The `Repository:` line of `plan.md` is a path relative to the plan folder, or the words "this repository" for the repository that holds the folder. Resolve it and compare it with the root of the repository that is checked out. When they are the same, go on. When they differ, or the path cannot be resolved, name the repository the plan gives, run no check, report no verdict and ask the user to open that repository. A `plan.md` with no `Repository:` line belongs to the repository that holds the plan folder: go on when that is the repository checked out, and when the folder lies in no repository, say that the plan names none and ask which one it belongs to, without running a check.

**Its criteria.** Every task's `Done when` line is one criterion, named with its task id.

- A task that `progress.md` marks removed or dropped gets no row. List it as information beside the table.
- A task with no `Done when` line gets a `BLOCKED` row that says the line is missing.
- A phase file that `plan.md` lists and that is missing or cannot be read gets one `BLOCKED` row that names the file, so the plan is never `Verified` without it.
- The row of a task whose state is not `Closed` notes that state.
- When every task is removed or dropped and every listed phase file was read, the plan has no criteria left: say so, ask what to check, and report no verdict.

## Derived criteria

With no source at all, read the checked-out change (the uncommitted changes, or the commits the current branch has beyond the default branch) and write down what that change must do to count as working. Show the criteria as a numbered list and ask once whether they are right. Run nothing before the answer.

- With no change at all, or in a folder that is not a Git repository and so shows no change, say there is nothing to verify and ask what to check. Report no verdict.
- When nobody can answer (a run with no person in it), print the derived criteria, run no check and report no verdict. An unconfirmed criterion never leads to a verdict.

## Which commands run unasked

Run without a question every local command whose effect can be undone: a test suite, a build, a linter, starting the program on this machine, reading from a local service.

Ask before a command whose effect cannot be undone or that writes outside this machine. These kinds always wait for a yes: a deploy, a migration on real data, a write to a service outside the machine (an upload, a call that changes data there), and deleting data. Ask one question that names the command and what it will do. On a no, do not run it: the row is `BLOCKED` with the reason "the user did not approve the command".

A criterion whose command is itself an action the Never list of `SKILL.md` forbids (`git commit`, `git push`, a comment on a pull request, a branch switch, an install) is never run, and no yes is asked for it: the row is `BLOCKED`, with the reason that this skill does not do that and the command for the user to run. A check script that changes or stages a file as a side effect is still a check: run it, and treat the change as "Tracked files" says.

## What counts as evidence

A row is `PASS` only on the result of a command you ran in this run, or of the running feature you observed in this run, where that result is what the criterion expects. Keep the command and the lines that decide it.

None of these is evidence, alone or together: reading the code, a build, type check or linter that passes when the criterion is about behavior it does not exercise, green CI, a reviewer's approval, a commit message, a log line of a plan folder, and what this session did earlier. Report a CI result or an approval as information beside the table. A criterion whose only support is of this kind is `BLOCKED`, with what is missing to check it. A criterion that is itself the build, the type check or the linter ("the build exits 0") is decided by running that command.

## A check that cannot give a result

When a criterion has no command you can run and no feature you can observe, the row is `BLOCKED` and says what is missing: a test, a script, a way to start the thing locally, a credential.

A check that could not produce a result is `BLOCKED` too, and is not run again: a missing dependency, a command that is not found, a suite that cannot start. `ISSUES` is only for a check that ran and whose result contradicts the criterion.

A command that runs longer than the host's limit for one command is `BLOCKED`, with the command for the user to run.

## A failed check

A failed check that ran unasked is run one more time. Report both results. The row is `ISSUES` when either run failed, also when the second run passed, and the row says so.

A failed command that needed the user's yes is not run again without a new yes. Its row is `ISSUES` with the one result.

## Interfaces

A criterion about a user interface is checked by driving that interface with a browser or terminal tool this session has: start the program, do what the criterion describes, and keep what you observed. An action in an interface that writes outside this machine or cannot be undone (submitting an order to a shared service, deleting a record) waits for the same yes as a command, by "Which commands run unasked"; an action the Never list of `SKILL.md` forbids (a comment on a pull request, for one) is `BLOCKED` without a question, as a command is. When the session has no such tool, the row is `BLOCKED` and lists the steps a person can follow by hand. Never install a tool for it.

## Tracked files

A check may change a tracked file as a side effect. That is the check's effect, not your edit: report it, and never revert, stage or commit it.

Outside a Git repository there is no tracked file: skip this part, check the criteria the user gave, and say in the report that changes by a check were not compared.

1. Before the first check, and again after each check, record the state of the tracked files from `git status --porcelain --untracked-files=no`, `git diff --binary` and `git diff --cached --binary`. Compare the whole output, so that a file already changed or staged at the start, and a binary file, still count when a check changes them again. A new untracked file is no change to a tracked file.
2. A check after which the recorded state differs changed a tracked file. Name the check and the file in the report.
3. When every criterion has been checked once, take the last check that changed a tracked file. Run again, once and in their order, the checks that ran before it and whose row is `PASS`. Do not run again the check that made the change. A row shows the result of its last run. When that run no longer shows the expected result, the row takes the status the usual rules give that run (`ISSUES` for a result that contradicts the criterion, `BLOCKED` for a run that gave no result), with both results, and the run is not repeated: the second run of "A failed check" does not apply to it.
4. When one of these further runs changes a tracked file again, stop there and start no further run of any check. Every `PASS` row whose last run came before that change becomes `BLOCKED`, with the reason that a tracked file changed after its last run.
5. A command that needed a yes is run again only on a new yes. Without one, its row becomes `BLOCKED` with that reason.

## Many criteria, and criteria that disagree

Every criterion gets its row, however many there are. Never sample. Two criteria that contradict each other are both checked and both reported as they are. Do not pick one.
