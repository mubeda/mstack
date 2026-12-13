# Result tables and fix hand-off

Read this file in Section 5 before writing the final report.

## 1. Reviewers table

Always show one row per accepted reviewer from Section 3 (including any reviewer that failed or was not started), in the order `claude`, `codex`, `antigravity`:

```text
| Reviewer | Model | Effort | Record | Result |
|---|---|---|---|---|
| <vendor> | <model> | <effort> | <record> | <result> |
```

- `Record`: take the row's `Record` cell unchanged from the execution block of `mstack-vendors` (use `-` if the row was `not available` in the execution block; never recompute or upgrade it here).
- `Result`:
  - `no findings` when the reviewer returned with no findings;
  - `<n> finding` or `<n> findings` when the reviewer returned with findings;
  - `failed: <reason>` when the reviewer failed or was not started.

Directly under the reviewers table, always include the folder holding the unedited reviewer outputs (which lies outside the repository):

```text
Unedited reviewer outputs: <absolute path of scratch folder>
```

### Specialization coverage

When no specialization was requested (`requestedMode` is `general` or absent), omit this note and preserve the default report layout unchanged.

When specialization was requested for this run (`requestedMode: "specialized"`), place a short specialization coverage note directly after the `Unedited reviewer outputs:` line and before the result-specific stopping rules below, using the in-session specialization context and `<scratch>/outcomes.jsonl` (keep `<scratch>/outcomes.jsonl` unchanged with no new fields and launch no extra reviewer):

- State the requested mode (`specialized`) and the effective mode (`specialized`, `general` with its disclosure reason such as only one available reviewer with observation and learning off or helper failure, or `none` when zero accepted reviewers remained available and no review ran).
- List every accepted reviewer in canonical order (`claude`, `codex`, `antigravity`) with its general pass (none when `effectiveMode` is `none`), its assigned focus areas (no focus assignments when general fallback, never launched, or zero available reviewers), and its outcome status distinguishing `returned`, `failed`, and `never launched` (pre-launch exclusion, with its exact failure reason).
- Explicitly name any uncovered focus areas from failed assigned reviewers.
- Never count a failed or never-launched reviewer as clean, and never credit a returned general pass as specialized coverage for a failed reviewer's assigned focus areas.

## 2. When there are no findings or every reviewer failed

- **Every reviewer failed:** stop after the reviewers table, the unedited outputs line, and the specialization coverage note when applicable. Show **no** findings table and ask **no** question about fixes.
- **All accepted reviewers returned with no findings (zero findings total):** add one line under the reviewers table stating that every reviewer reported no findings (keeping the unedited outputs line, and the specialization coverage note when applicable). Show **no** findings table and ask **no** question about fixes.
- **Every returning reviewer reported no findings while at least one accepted reviewer failed or was never launched (partial clean return):** add one line under the reviewers table stating that only the returning reviewers reported no findings (never say every reviewer reported no findings), keeping the unedited outputs line and the specialization coverage note when applicable so failed reviewers and any failed assigned focus areas stay explicitly uncovered. Show **no** findings table and ask **no** question about fixes.

## 3. Merging and sorting findings

When at least one reviewer returned findings:

1. Read each returning reviewer's findings (`Severity`, `Title`, `File`, `Scenario`, `Reproduce`, `Recommendation`) from its scratch file.
2. **Merge duplicates:** two findings from different reviewers represent the same finding when they name the same file, lines that overlap or touch, and the same defect. When in doubt, keep them as two separate rows. Retain all distinct defects and minority or unique findings, and never drop a finding because only one reviewer reported it. A missing mention alone is not contradictory evidence.
3. **Different severities:** if two or more reviewers give the same merged finding different severities, show the **highest** severity in the table row (`critical` > `high` > `medium` > `low`) and add a note directly under the findings table naming each reviewer's rating (for example: `Severity note for #1: claude rated medium; codex rated high.`).
4. **Sort order:** sort rows most severe first in exact severity order `critical`, `high`, `medium`, `low` (breaking ties by file path and line number), numbered sequentially starting at `1`.
5. **Investigate disagreements with evidence.** When specialization was requested (`requestedMode: "specialized"`), after all initial reviews finish, check any conflicting claims or severity differences against the authorized diff, relevant workspace evidence inside the authorized target workspace, or existing test results already present there. Never execute the target change, never access unrelated files outside the authorized scope, apply no automatic fix, and launch no new reviewer. Add a concrete evidence note directly below the findings table (next to any severity note) citing the file path, lines, observed evidence, and what remains uncertain. Preserve each original judgment verbatim and mark unresolved disputes explicitly. When no specialization was requested (`requestedMode` is `general` or absent), skip this step so general mode reports, severity-disagreement notes, and post-review tool calls stay unchanged.
6. Show one merged table:

```text
| # | Severity | Where | Finding | Reported by |
|---|---|---|---|---|
| 1 | critical|high|medium|low | <file>:<lines> | <one-line description> | <vendor>[, <vendor>] |
```

Put any severity-disagreement notes directly below this table, and when specialization was requested put any evidence notes directly below this table as well.

## 4. Choosing what to fix

- **When the reviewed target is not the current checkout** (another branch not currently checked out, or a pull request): ask **no** question about fixes, edit **no** file, and add one line explaining that fixes are not offered because the reviewed target is not the current checkout.
- Otherwise, check this session's full available skill list (including `<plugin>:mstack-receive-review`) before deciding whether `mstack-receive-review` is installed.

- **When `mstack-receive-review` is in this session's skill list:** end your turn with this question using your question tool:

  ```text
  Which findings should I fix? Answer all, numbers, or none
  ```

  Wait for the user's answer and edit no file until they reply.

- **When `mstack-receive-review` is NOT in this session's skill list:** ask **no** question about fixes, edit **no** file, and end your reply right after the findings table (and any severity notes) with this install block:

  ```text
  mstack-code-review needs mstack-receive-review to verify and apply fixes, which is not installed.
  Claude Code: claude plugin marketplace add mubeda/mstack, then claude plugin install mstack-receive-review@mstack
  Codex:       codex plugin marketplace add mubeda/mstack, then codex plugin add mstack-receive-review@mstack
  Antigravity: agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-receive-review
  Skills CLI:  npx skills add mubeda/mstack --skill mstack-receive-review -g -a <claude-code|codex|antigravity> -y
  Or install mstack-setup the same way and run it: it installs everything the mstack skills need.
  Then start a new session.
  ```
