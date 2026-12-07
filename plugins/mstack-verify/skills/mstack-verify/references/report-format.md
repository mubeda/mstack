# The report

Read this before step 7 of `SKILL.md`. The report is the reply in chat. It has four parts, in this order.

## 1. The table

One row per criterion, in the order of the criteria list, under exactly this header:

```text
| Criterion | Status | Command or observation | Deciding output |
|---|---|---|---|
| 2.1 The export command prints a header row | PASS | `./export --csv` | `id,name,total` (first line) |
| The nightly job retries three times | BLOCKED | none: no test, script or local way to start the job | missing: a way to run the job locally |
| 1.2 `make test` exits 0 | ISSUES | `make test`, run twice | run 1: `FAILED tests/test_total.py::test_sum`, exit 1; run 2: exit 0, passed |
```

- **Criterion:** the criterion in its source's words, with its task id when it comes from a plan. Note the task's state when it is not `Closed`.
- **Status:** exactly `PASS`, `ISSUES` or `BLOCKED`.
- **Command or observation:** the command as it was run, or what was done to the running feature. For `BLOCKED` with no check run, write `none` and why. A check that ran and gave no result, ran too long, or lost its `PASS` to a later change of a tracked file keeps its command.
- **Deciding output:** the shortest lines of output that decide the row, with the exit code where it matters. For `BLOCKED`, what is missing, the command for the user to run, or the steps a person follows by hand. When a check ran more than once, give each result.

## 2. Information beside the table

Under the table, one line each, only for what applies:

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

1. `Issues found` when any row is `ISSUES`.
2. `Not verified` when any row is `BLOCKED`.
3. `Verified` otherwise.

Never write `Verified` while a `PASS` row was last run before a tracked file changed. Such a row is run again or becomes `BLOCKED` first.

Write no overall line when no check ran because a question is open: the criteria are unconfirmed, the plan names another repository, or the named branch is not checked out.

Then end with this closing line, and load neither skill:

```text
For a review of code quality use mstack-code-review; to fix what this found use mstack-build.
```
