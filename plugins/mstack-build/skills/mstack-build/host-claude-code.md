# Host: Claude Code

## This plugin

- Plugin and skill name: `mstack-build`
- Host: Claude Code (`Host: claude-code`, preflight `--host claude`)
- `Executor` value in `progress.md`: `mstack-build`

## When this session writes

### Lanes

Spawn all independent lanes in one message with the `Agent` tool, `isolation: "worktree"`, and the chosen `model` and `effort` from section 3 (when explicit resource limits are active under `references/budgets.md` › `Metering, reservations, and dispatch gates`, restrict each all-at-once launch wave to the current `FIT` batch and hold remaining ready lanes in FIFO order on `WAIT`). Use plain `Agent` subagents, not a Workflow script, so you can send fix rounds to the same lane id later (messaging a Workflow-spawned agent resumes a duplicate writer).

Include these Claude Code rules in each lane brief:

- **Part 3 (base):** The lane's first command is `git merge --ff-only <lane base>`, where `<lane base>` is `<base>` or the earlier lane's accepted branch. If the merge fails, the lane stops and reports.
- **Part 7 (commits):** "Commit to your branch with a clear message. Do not push, do not open a PR, do not trigger CI." When opt-in acceptance evaluation is active, also instruct the committing lane to self-check working changes, new files, and commit messages for any raw acceptance case or revealed case input before staging or committing.
- **Part 8 (advisor):** "You may consult the advisor tool, if your harness has it, for a second opinion on a diagnosis or design."
- **Part 10 (report):** Report `branch name` (from `git branch --show-current`), `worktree` path (from `git rev-parse --show-toplevel`), and `commits` alongside the fields of `references/writing.md` › Lane reports.

Take each lane's `<worktree>` and `<branch>` from the `Agent` result or the lane's report. When opt-in acceptance evaluation is active, inspect the lane's uncommitted changes, new files, commit messages, and local branch commit history (`<lane base>..HEAD`, including intermediate commits whose final net diff no longer shows the case) privately at first access before any staging, commit, or transfer to any reviewer (`references/acceptance-evaluation.md` › `Disputes`): send uncommitted raw cases back privately without staging, committing, or sharing, and if raw case data is already committed in local Git history, mark `BLOCKED`, stop integration, disclosure, and publication (never publish an affected branch), report privately, and preserve history (never rewrite or delete already-committed history, and never add a removal commit and then integrate). When builds are large, include disk cleanup commands for finished worktrees in section 9.

### Fix rounds

Send verified review findings back to the same lane agent using `SendMessage` to its agent id, instructing it to fix in its own worktree, process the findings with `mstack-receive-review`, and report per finding fixed or rejected with a reason.

When opt-in acceptance evaluation reveals a valid failure after evaluation (`references/acceptance-evaluation.md` › `Disputes`), this private `SendMessage` fix round (or private ephemeral vendor round-2 fix brief) is the sole exception for sharing that authorized failing case and its inputs. Explicitly forbid copying revealed raw cases into tracked files, tests, or commit messages, instruct the committing lane to self-check before staging or committing, and require explicit user approval for unavoidable transcript visibility. After the fix round completes, inspect privately at first access before any staging, commit, or transfer to any reviewer (checking uncommitted changes, new files, commit messages, and local commit history including intermediate commits whose final net diff no longer shows the case): send uncommitted raw cases back privately without staging, committing, or sharing, and if raw case data is already committed in local Git history, mark `BLOCKED`, stop integration, disclosure, and publication (never publish an affected branch), report privately, and preserve history (never rewrite or delete already-committed history, and never add a removal commit and then integrate). If a brief, message, or output cannot stay private or required records would need deletion, block disclosure and correction. Never delete mandated review records and never rewrite or delete already-committed history; remove only authorized disposable case material from local private scratch and report any remaining exposure.

When a lane fails on capability and moves up a tier (section 3), start a fresh `Agent` lane one tier up with a consolidated brief and give it the failed lane's branch as its `<lane base>`, because a running `Agent` lane keeps its model.

### Approvals

This workflow lists no special host sandbox approvals in Claude Code.

## When another vendor writes

### Developer runs

- When `codex` develops: follow the `codex` developer `Steps` of the final `mstack-vendors` result block (running through the OpenAI Codex plugin's `codex:codex-rescue` agent and `codex-dev.mjs`).
- When `antigravity` develops: follow the `antigravity` developer `Steps` of the final `mstack-vendors` result block (running `agy -p` in the remote-free copy made by `dev-copy.mjs`, checking the `stream-json` completion gate, resuming via `-r <conversation id>` on fix rounds, and validating/reviewing the pinned candidate before applying to the checkout).
- Never pass `isolation: "worktree"` on the developer call: a background job started in a removed worktree is stranded.
- A developer job ends with the session that started it, so if a run stops with work left, the next session reviews what the working tree holds and starts a fresh run.
- Read-only helper subagents you start (log readers, searches) use the `Agent` tool with `model` and `effort` set explicitly to `mstack-best-model-for`'s `cheap` answer for vendor `claude` and no `isolation`.

### Approvals

This workflow lists no special host sandbox approvals in Claude Code.
