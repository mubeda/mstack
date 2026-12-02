# Result tables and fix hand-off

Read this file in Section 5 before writing the final report.

## 1. Reviewers table

Always show one row per accepted reviewer from Section 3 (including any reviewer that failed or was not started), in the order `claude`, `codex`, `antigravity`:

```text
| Reviewer | Model | Effort | Record | Result |
|---|---|---|---|---|
| <vendor> | <model> | <effort> | <record> | <result> |
```

- `Record`: take the row's Record from the execution block of `mstack-vendors` (under the picked-group rule, which depends on `Leader`, never on `Writers: unknown`): `same-vendor` when the reviewer's vendor equals this session's `Leader` vendor (`claude` on Claude Code, `codex` on Codex, or the resolved model vendor on Antigravity), `cross-vendor` when `Leader` is known and differs from the reviewer's vendor, and `writer unknown` ONLY when `Leader` is `unknown` (never `writer unknown` on Claude Code or Codex; use `-` if the row was `not available` in the execution block).
- `Result`:
  - `no findings` when the reviewer returned with no findings;
  - `<n> finding` or `<n> findings` when the reviewer returned with findings;
  - `failed: <reason>` when the reviewer failed or was not started.

Directly under the reviewers table, always include the folder holding the unedited reviewer outputs (which lies outside the repository):

```text
Unedited reviewer outputs: <absolute path of scratch folder>
```

## 2. When there are no findings or every reviewer failed

- **Every reviewer failed:** stop after the reviewers table and the unedited outputs line. Show **no** findings table and ask **no** question about fixes.
- **Every returning reviewer reported no findings (zero findings total):** add one line under the reviewers table stating that every reviewer reported no findings (keeping the unedited outputs line). Show **no** findings table and ask **no** question about fixes.

## 3. Merging and sorting findings

When at least one reviewer returned findings:

1. Read each returning reviewer's findings (`Severity`, `Title`, `File`, `Scenario`, `Reproduce`, `Recommendation`) from its scratch file.
2. **Merge duplicates:** two findings from different reviewers represent the same finding when they name the same file, lines that overlap or touch, and the same defect. When in doubt, keep them as two separate rows. Never drop a finding because only one reviewer reported it.
3. **Different severities:** if two or more reviewers give the same merged finding different severities, show the **highest** severity in the table row (`critical` > `high` > `medium` > `low`) and add a note directly under the findings table naming each reviewer's rating (for example: `Severity note for #1: claude rated medium; codex rated high.`).
4. **Sort order:** sort rows most severe first in exact severity order `critical`, `high`, `medium`, `low` (breaking ties by file path and line number), numbered sequentially starting at `1`.
5. Show one merged table:

```text
| # | Severity | Where | Finding | Reported by |
|---|---|---|---|---|
| 1 | critical|high|medium|low | <file>:<lines> | <one-line description> | <vendor>[, <vendor>] |
```

Put any severity-disagreement notes directly below this table.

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
