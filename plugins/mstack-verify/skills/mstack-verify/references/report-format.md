# The report

Read this before step 7 of `SKILL.md`. For explicit factory output, apply the same evidence and verdict rules with the presentation in `references/factory.md`. The ordinary report is the reply in chat and has four parts in this order.

## 1. The table

One row per criterion, in the order of the criteria list, under exactly this header:

```text
| Criterion | Status | Command or observation | Deciding output |
|---|---|---|---|
| 2.1 The export command prints a header row | PASS | `./export --csv` | `id,name,total` (first line) |
| The nightly job retries three times | BLOCKED | none: no test, script or local way to start the job | missing: a way to run the job locally |
| 1.2 `make test` exits 0 | ISSUES | `make test`, run twice | run 1: `FAILED tests/test_total.py::test_sum`, exit 1; run 2: exit 0, passed |
```

- **Criterion:** the criterion in its source's words, with its task id when it comes from a plan, or with its permanent scenario ID (for example `R1-S1 Header row`) when it is a scenario row appended from a scenario-aware plan or versioned specification. Note a task's state when it is not `Closed`.
- **Status:** exactly `PASS`, `ISSUES` or `BLOCKED`.
- **Command or observation:** the command as it was run, or what was done to the running feature. For `BLOCKED` with no check run, write `none` and why. A check that ran and gave no result, ran too long, or lost its `PASS` to a later change of a tracked file keeps its command.
- **Deciding output:** the shortest lines of output that decide the row, with the exit code where it matters. For `BLOCKED`, what is missing, the command for the user to run, or the steps a person follows by hand. When a check ran more than once, give each result.

## 2. Information beside the table

Under the table, one line each, only for what applies:

- `Scenarios:` for a scenario-aware plan, report delivery counts separately from fresh verdicts using `scripts/scenario-summary.mjs`, for example `Scenarios: 3 planned, 3 implemented; 2 PASS, 1 ISSUES, 0 BLOCKED` (append `; missing: <IDs>` whenever `ids.missing` is non-empty). When one or more `Closed` retained mapped tasks have missing, non-hex, ambiguous, or unresolved commit history in `progress.md`, distinguish unavailable delivery evidence explicitly (for example `Scenarios: 3 planned, delivery evidence unavailable for R1-S1, R1-S2, R1-S3 (unresolved logged commits on Closed tasks 1.1, 1.2, 1.3); 2 PASS, 1 ISSUES, 0 BLOCKED`) rather than reporting a bare `0 implemented`. For a standalone versioned specification without a plan, label delivery counts unavailable (`Scenarios: delivery counts unavailable (standalone spec); 2 PASS, 0 ISSUES, 0 BLOCKED`) and note that retired IDs were not machine-checked. Omit for unmarked legacy plans.
- `Exclusions:` for a scenario-aware plan, list approved excluded scenario IDs separately (for example `Exclusions: R1-S4 (P7)`, or `Exclusions: none`). Omit for unmarked legacy plans and standalone specifications (which have no approved plan exclusions).
- `Acceptance evaluation:` when required independent acceptance evaluation applies (an `Acceptance evaluation` marker exists in `progress.md` or required acceptance evaluation was requested), state whether a separately authorized private packet was validated and checked freshly or whether missing, stale, disputed, or discarded pairs kept affected scenario rows `BLOCKED` pending explicit reauthorization through `mstack-build`, and state explicitly that `first-submission independence not established` in standalone verification. Consolidate acceptance results into the single worst status per scenario row (`ISSUES`, `BLOCKED`, `PASS`) rather than `otherStatuses`, keeping `Issues found` > `Not verified` > `Verified` precedence. Omit when no evaluation marker or requirement exists.
- `CI:` or `Approval:` a CI result or a reviewer's approval the user or the repository shows. It is information and supports no row.
- `Not checked:` each plan task marked removed or dropped, with its id.
- `Changed by a check:` each tracked file a check changed, with the check that changed it. The file was left as the check left it. Outside a Git repository, write `Changed by a check: not compared (no Git repository)`.

## 3. Who wrote the change

One line that says whether this session edited a file of the change earlier in this conversation:

- `This session wrote part of the change it verified.` when it did.
- `This session did not write the change.` when it did not.

History from before this conversation is not read for this line.

## 4. The overall line and the closing line

The overall line is one of three, chosen by the first rule that holds:

1. `Issues found` when any row (task, supplemental criterion, or scenario) is `ISSUES`.
2. `Not verified` when any row is `BLOCKED`, when any coverage or evidence gap exists, or when zero applicable scenarios exist on a scenario-aware plan or versioned specification.
3. `Verified` otherwise (requiring at least one applicable criterion or scenario freshly passing and zero gaps).

Never write `Verified` while a `PASS` row was last run before a tracked file changed. Such a row is run again or becomes `BLOCKED` first.

Write no overall line when no check ran because a question is open: the criteria are unconfirmed, the plan names another repository, or the named branch is not checked out.

Then end with this closing line, and load neither skill:

```text
For a review of code quality use mstack-code-review; to fix what this found use mstack-build.
```
