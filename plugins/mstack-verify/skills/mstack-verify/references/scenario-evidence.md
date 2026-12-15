# Scenario delivery and verification evidence

Use this reference whenever checking or reporting a scenario-aware plan or a versioned specification. Both `mstack-verify` and `mstack-build` carry an identical copy of this file and of its two local scripts, `scripts/scenario-coverage.mjs` and `scripts/scenario-summary.mjs`.

## Detecting legacy versus scenario-aware plans

Apply the missing-source guard before running the probe: if the named plan folder or `plan.md` does not exist or cannot be read, stop under the missing-source guard, ask what to check, and report no verdict. Once the folder and `plan.md` are readable (and repository and branch guards pass), run the deterministic probe from the repository root before invoking `scripts/scenario-coverage.mjs`:

```bash
node <skill-folder>/scripts/scenario-summary.mjs --probe <plan-folder>
```

The probe inspects readable plan files outside fenced code blocks for the four anchored scenario-coverage signals (`Scenario coverage:` before the first `## ` heading in `plan.md`, `Scenario coverage required:` on its own line in `execute-plan.md`, `## Scenario exclusions` in `plan.md`, and `- Scenarios:` in task metadata of readable listed phase files).

- `legacy` (exit 0): No anchored signal exists and `plan.md`, `progress.md`, and every listed phase file are readable with no unclosed fences (even if `spec.md` or `execute-plan.md` is absent). Definitively unmarked plans keep legacy task rules unchanged.
- `aware` (exit 0): At least one anchored signal exists. Require the complete supported plan and run `node <skill-folder>/scripts/scenario-coverage.mjs <plan-folder>` from the project root. Never downgrade to legacy.
- `unreadable` (exit 1): An essential remaining file (`progress.md`, a listed phase file, an unreadable `execute-plan.md` or `spec.md`, or an unclosed fence that could conceal an anchored signal) prevents confirming an unmarked legacy plan. Missing or unreadable essential files never authorize a downgrade to `Verified`. Keep checking readable phase tasks as usual, record an explicit `BLOCKED` criterion for each unreadable item or unclosed fence, and report `Issues found` if a checked criterion contradicts or `Not verified` otherwise.

## Separating delivery from fresh verdicts

Track delivery counts separately from fresh verification verdicts and approved exclusions.

- **Planned scenarios.** Distinct active scenario IDs in the approved `spec.md` inventory that have at least one retained, unblocked task assignment in `coverage.assignments`.
After a cherry-pick or rebase, use the newest mapped `Closed` entry appended by integration for each rewritten task. Preserve the original lane entry. If the original is unreachable and no verified mapping was logged, report delivery evidence unavailable. A mapping proves ancestry only after the checks below and never supplies a scenario verdict.

- **Implemented scenarios.** Planned scenario IDs where every retained mapped task is `Closed` in `progress.md` and its logged commit resolves unambiguously to a full commit hash verified as an ancestor of `HEAD` (`git merge-base --is-ancestor <commit> HEAD` in the repository root). To resolve logged commits caller-side without altering saved histories, read the newest `Closed` log line for each `Closed` retained mapped task and inspect its `Commits:` value, accepting only hex commit IDs (`4` to `64` hex characters) or a hex-only range `<start>..<end>` (never branch names, tags, `HEAD`, `~`, `^`, or flags). Take the terminal endpoint `<end>` of a range (or the single hex ID), and list matching object hashes locally at the repository root with `git rev-parse --disambiguate=<hex>`. Filter those hashes to commit objects where `git cat-file -t <oid>` returns `commit`. Require exactly one full 40-hex (or 64-hex) commit hash that starts case-insensitively with `<hex>` before passing it in `integratedTasks`. Treat zero or multiple matches as unresolved, so branch or tag names that look like hex tokens or commit prefixes never resolve. Missing, non-hex, ambiguous, or unresolved commit history, an unmerged or unknown commit, a dropped or blocked task, or a support task (`none (support)`) never counts toward implemented scenarios. When one or more `Closed` retained mapped tasks have missing or unresolved commit history (for example an older log line with no `Commits:` field or an unresolved abbreviation), distinguish delivery evidence unavailable in the human report for those scenarios and tasks rather than presenting a bare `0 implemented`.
- **Approved exclusions.** Active scenario IDs listed in `coverage.exclusions` with a real calendar `YYYY-MM-DD` date, a substantive reason (never blank or `-`), and a canonical unique `P<n>` approval decision in `plan.md`. Always verify user approval manually in `plan.md` before relying on any exclusion. Exclusions are reported separately and never appear as applicable verdicts.
- **Fresh verdicts.** Every applicable (non-excluded) active scenario ID receives exactly one fresh status of `PASS`, `ISSUES`, or `BLOCKED`:
  - `PASS` requires fresh command output or directly observed behavior from this run that directly tests and confirms the approved scenario expectation. A task-level assertion supports a scenario only when that same fresh run directly proves the scenario behavior.
  - `ISSUES` applies only when a check ran in this run and its output or observed behavior contradicts the approved expectation.
  - `BLOCKED` applies when no check could run, no behavior could be observed, required tooling or Node is unavailable, or coverage or evidence is missing.

Never infer a scenario verdict from delivery progress, `Closed` task state, prior passes, log lines, CI status, code reading, or pre-integration runs. Never persist evidence text in any script input or sidecar file.

## Deterministic summary helper

After running fresh checks and judging each applicable scenario and every other criterion, pass one JSON object to stdin of the local helper from the repository root (read-only, zero writes):

```bash
node <skill-folder>/scripts/scenario-summary.mjs
```

The input JSON uses a closed schema with exact keys:

- `version`: number `1` (any other value fails with exit 2).
- `coverage`: the exact `v1` JSON object returned by `scripts/scenario-coverage.mjs` (must have `mode: "v1"`).
- `integratedTasks`: array of unique `{ "id": "<task-id>", "commit": "<full-hex-hash>" }` entries for `Closed` retained mapped tasks whose logged hex commit or range terminal endpoint resolved via `git rev-parse --disambiguate=<hex>` and `git cat-file -t` to exactly one full commit hash starting case-insensitively with `<hex>`, or `null` for a standalone versioned specification.
- `scenarios`: array of unique `{ "id": "<scenario-id>", "status": "PASS" | "ISSUES" | "BLOCKED" }` entries for non-excluded active inventory IDs only. Do not include evidence prose or extra keys.
- `otherStatuses`: array of `"PASS"`, `"ISSUES"`, or `"BLOCKED"` values for all other criteria (task `Done when` rows, supplemental user criteria, or blocker rows).

For a standalone approved `Scenario format: v1` specification without a plan folder, manually extract active scenario IDs from `## Requirements` into `coverage.inventory`, set `coverage.mode` to `"v1"`, leave `assignments`, `blocked`, `dropped`, `exclusions`, `missing`, and `errors` empty in their standard shapes, and set `integratedTasks` to `null`. The helper outputs `planned: null` and `implemented: null` (label delivery counts unavailable in the report). State the explicit limitation that retired IDs and ledger history were not machine-checked when no plan coverage reader ran.

Exit codes and output:

- Exit `0`: Complete report printed to stdout as JSON with `planned`, `implemented`, `pass`, `issues`, `blocked`, `exclusions` (array of IDs), `ids` (`planned`, `implemented`, `pass`, `issues`, `blocked`, `missing`), and `overall`. Complete reports with `ISSUES` or `BLOCKED` still exit `0`.
- Exit `1`: Coverage or evidence gap (non-empty `coverage.errors`, unassigned scenarios, or omitted scenario verdicts). The complete JSON report is still printed to stdout with every missing or unassigned ID in `ids.missing` and `ids.blocked`. `overall` is never `Verified`.
- Exit `2`: Invalid JSON, unknown version, extra or missing schema keys, malformed or duplicate IDs, conflicting or stale IDs outside approved inventory, or CLI misuse. Prints a diagnostic to stderr and leaves stdout empty.

## Overall status precedence

Evaluate precedence across all scenario verdicts and all `otherStatuses` together:

1. `Issues found` when any scenario verdict or any other criterion is `ISSUES`.
2. `Not verified` when any scenario verdict or any other criterion is `BLOCKED`, when any coverage or evidence gap exists, or when zero applicable scenarios remain.
3. `Verified` only when at least one applicable scenario exists, no coverage or evidence gap exists, and every applicable scenario and other criterion freshly passed.

## Worked examples

Given an approved specification with `R1-S1`, `R1-S2`, `R1-S3`, and `R1-S4`, where `R1-S1` through `R1-S3` map to three integrated `Closed` tasks and `R1-S4` is excluded by approved decision `P7`:

### Example 1: Mixed results (two pass, one contradicts)

Fresh verdicts are `R1-S1: PASS`, `R1-S2: PASS`, `R1-S3: ISSUES`, with all other criteria `PASS`. The summary helper exits `0` with:

```json
{
  "planned": 3,
  "implemented": 3,
  "pass": 2,
  "issues": 1,
  "blocked": 0,
  "exclusions": ["R1-S4"],
  "ids": {
    "planned": ["R1-S1", "R1-S2", "R1-S3"],
    "implemented": ["R1-S1", "R1-S2", "R1-S3"],
    "pass": ["R1-S1", "R1-S2"],
    "issues": ["R1-S3"],
    "blocked": [],
    "missing": []
  },
  "overall": "Issues found"
}
```

### Example 2: Unavailable check after a prior pass

Fresh verdicts are `R1-S1: PASS`, `R1-S2: PASS`, and `R1-S3: BLOCKED` because its check cannot start despite an earlier pass in `progress.md`, with all other criteria `PASS`. The summary helper exits `0` with:

```json
{
  "planned": 3,
  "implemented": 3,
  "pass": 2,
  "issues": 0,
  "blocked": 1,
  "exclusions": ["R1-S4"],
  "ids": {
    "planned": ["R1-S1", "R1-S2", "R1-S3"],
    "implemented": ["R1-S1", "R1-S2", "R1-S3"],
    "pass": ["R1-S1", "R1-S2"],
    "issues": [],
    "blocked": ["R1-S3"],
    "missing": []
  },
  "overall": "Not verified"
}
```
