# Host: Codex

## This plugin

- Plugin and skill name: `mstack-build`
- Host: Codex (`Host: codex`, preflight `--host codex`)
- `Executor` value in `progress.md`: `mstack-build`

## When this session writes

### Lanes

Create `<run-dir>` outside the repository (e.g. `${TMPDIR:-/tmp}/mstack-<repo>-<run-id>`). For each lane, create its worktree from `<lane base>` (an approved command, because it writes `.git`), write its brief to `<run-dir>/brief-<lane>.md`, and start it in the background with `codex exec`:

```bash
git worktree add -b mstack/<run-id>/<lane> <run-dir>/wt/<lane> <lane base>
nohup codex exec -m <model> --config model_reasoning_effort="<effort>" --sandbox workspace-write -c sandbox_workspace_write.network_access=false -C <run-dir>/wt/<lane> \
  --json -o <run-dir>/lane-<lane>.md - < <run-dir>/brief-<lane>.md \
  > <run-dir>/lane-<lane>.jsonl 2> <run-dir>/lane-<lane>.err &
echo $! > <run-dir>/lane-<lane>.pid
```

- Start all independent lanes before waiting on any (when explicit resource limits are active under `references/budgets.md` › `Metering, reservations, and dispatch gates`, restrict each all-at-once launch wave to the current `FIT` batch and hold remaining ready lanes in FIFO order on `WAIT`). The first line of `lane-<lane>.jsonl` is a `thread.started` event; record its `thread_id`, branch and worktree in `<run-dir>/lanes.md` so fix rounds can resume it.
- A lane is finished when its process exits (`kill -0 $(cat <run-dir>/lane-<lane>.pid)` fails). Its report is `lane-<lane>.md`. An empty report means the lane failed: read the end of `lane-<lane>.err` and follow `references/working-style.md` for retries.
- Lanes run in `workspace-write` with network off, so a lane can never commit and commands inside the lane stay offline (the approval for `codex exec` to reach its model API is not a grant of network access to lane commands). Keep writer lanes offline: the lane handles only local probes (`references/external-facts.md`), while the coordinator runs `mstack-research` for any broad external lookup and passes verified facts in the lane's brief.

Include these Codex rules in each lane brief:

- **Part 7 (commits):** "Do not commit, push, open a PR or trigger CI. The sandbox keeps `.git` read-only, so leave every change in this worktree, and the coordinator commits it. Where a reference file tells you to commit at a point that later work changes again (for example a failing test before the fix), stop at that point and list that commit (files and message per `references/writing.md`) in your report; the coordinator commits it and resumes you. List any remaining commits in order at the end of your report."
- **Part 8 (questions):** "You cannot ask the user or the coordinator while you run. Finish everything that does not depend on an open decision, then end your run with the question and its evidence in your report; the coordinator resumes your session with the answer."
- **Part 10 (report):** Include `commits to make in order (files and message for each)` alongside the fields of `references/writing.md` › Lane reports.

**Coordinator commit before review (section 6 step 1):** When opt-in acceptance evaluation is active, inspect the lane's uncommitted changes, new files, proposed commit messages, and local branch history (including intermediate commits whose final net diff no longer shows the case) privately at first access before staging, committing (including any mid-task commit point), or transferring to any reviewer (`references/acceptance-evaluation.md` › `Disputes`), and as the committing writer self-check before staging or committing. If uncommitted work contains any raw acceptance case or revealed case input, do not stage, commit, or transfer it to any reviewer; send it back privately in a fix round. If raw case data is already committed in local Git history (including intermediate commits whose final net diff no longer shows the case), mark `BLOCKED`, stop integration, disclosure, and publication (never publish an affected branch), report privately, and preserve history (never rewrite or delete already-committed history, and never add a removal commit and then integrate). Only after that private check passes (or when acceptance evaluation is inactive), commit the lane's work on its branch as approved commands in the order the lane listed. If the lane stopped at a mid-task commit point, commit that point and resume the lane with `"Committed. Continue."` before reviewing. For each commit, write its message to `<run-dir>/commit-<lane>-<n>.txt`, run `references/writing.md`'s mechanical check, run `git -C <run-dir>/wt/<lane> add <files>` and `git -C <run-dir>/wt/<lane> commit -F <run-dir>/commit-<lane>-<n>.txt`, and verify with `git -C <run-dir>/wt/<lane> status --short` that nothing was left out.

**Cleanup (section 7 & section 9):** Remove integrated lane worktrees with `git worktree remove <run-dir>/wt/<lane>`, and name `<run-dir>` with its cleanup command in section 9 (and in any handoff, since it holds uncommitted lane work).

### Fix rounds

Write verified findings to `<run-dir>/findings-<lane>-<n>.md` (instructing the lane to process them with `mstack-receive-review` and report per finding) and resume the lane from its worktree. Always pass model, effort and sandbox again (keeping network off), because `codex exec resume` reads defaults from config:

```bash
cd <run-dir>/wt/<lane> && nohup codex exec --sandbox workspace-write -c sandbox_workspace_write.network_access=false resume <thread-id> -m <model> \
  -c model_reasoning_effort="<effort>" --json -o <run-dir>/lane-<lane>-fix<n>.md - \
  < <run-dir>/findings-<lane>-<n>.md > <run-dir>/lane-<lane>-fix<n>.jsonl 2> <run-dir>/lane-<lane>-fix<n>.err &
echo $! > <run-dir>/lane-<lane>.pid
```

Wait for exit as in `### Lanes`; the fix report is `lane-<lane>-fix<n>.md`. When opt-in acceptance evaluation is active, run the private raw-case inspection from `### Lanes` at first access (and self-check before staging or committing) before staging, committing, or re-reviewing: send uncommitted raw cases back privately without staging, committing, or sharing, and if raw case data is already committed in local Git history (including intermediate commits whose final net diff no longer shows the case), mark `BLOCKED`, stop integration, disclosure, and publication (never publish an affected branch), report privately, and preserve history (never rewrite or delete already-committed history, and never add a removal commit and then integrate). Only after that private check passes (or when acceptance evaluation is inactive), commit its changes before re-reviewing. On capability failure, resume the same thread with `-m` one tier up; a purely mechanical fix round may resume one tier down.

When opt-in acceptance evaluation reveals a valid failure after evaluation (`references/acceptance-evaluation.md` › `Disputes`), an authorized private ephemeral `<run-dir>/findings-<lane>-<n>.md` (or private vendor round-2 fix brief) is the sole exception for sharing that failing case and its inputs. Explicitly forbid copying revealed raw cases into tracked files, tests, or commit messages, and require explicit user approval for unavoidable transcript visibility. If a brief, message, or output file cannot stay private or required records would need deletion, block disclosure and correction. Never delete mandated review records and never rewrite or delete already-committed history (if raw case data is already committed in local history, mark `BLOCKED`, stop integration, disclosure, and publication, never publish an affected branch, report privately, and preserve history without adding a removal commit to integrate); remove only authorized disposable case material under `<run-dir>` or private scratch and report any remaining exposure.

### Approvals

Codex's `workspace-write` sandbox keeps `.git` read-only and turns the network off. Tell the user in section 0's first message that the run will ask for approval of these commands (run each with escalated permissions, or ask the user to start the session with the access they want to grant):

| Command | Needs | Why |
|---|---|---|
| `git worktree add`, `git commit`, `git cherry-pick`, branch changes | Write access to `.git` | Git stores worktree metadata, the index and commits there |
| `codex exec` and `codex exec resume` for lanes | Network | The lane talks to the model API |
| The `claude -p` or `agy -p` reviewer command from `mstack-vendors` | Network, and writes under the home folder | Claude and Antigravity talk to their provider APIs and store session/auth state under the home folder |
| `gh`, `glab`, `node scripts/forge.mjs gitlab …`, `git push` | Network | They talk to the remote host |
| `scripts/check-required-skills.sh --host codex --part common --github` or with `--gitlab` or `--gitlab-repo URL` | Network | GitLab preflight also contacts the selected host. `gh auth status` queries the host and reports a logged-in `gh` as missing without network |

## When another vendor writes

### Developer runs

Follow the `claude` or `antigravity` developer `Steps` of the final `mstack-vendors` result block (running `claude -p` or `agy -p` in the remote-free copy made by `dev-copy.mjs`, resuming the recorded `session_id` or `conversation_id` in the same copy on fix rounds). Nothing beyond the block's `Steps` is needed for developer runs on this host.

### Approvals

Codex's `workspace-write` sandbox keeps `.git` read-only, limits writes outside the workspace, and turns network access off. Tell the user in section 0's developer-pick message that the run will ask for approval of these commands (run each as an approved command, or start the session with the access you want to grant). Codex has no advisor.

| Command | Needs | Why |
|---|---|---|
| `git add`, `git write-tree`, `git commit`, branch changes | Write access to `.git` | Git writes the index, trees, refs and commits there |
| `dev-copy.mjs` (`make`, `check`, `diff`, `apply`, `remove`) | Writes outside the workspace | The developer copy and scratch files live in the temporary folder outside the checkout |
| `claude -p` and `agy -p` developer and reviewer commands (including `--resume` / `-r` fix rounds) | Network, and writes under the home folder | Both clients talk to their provider APIs and save session/conversation state under the home folder so fix-round resume works |
| `gh`, `glab`, `node scripts/forge.mjs gitlab …`, `git push` | Network | They talk to the remote host |
| `scripts/check-required-skills.sh --host codex --part common --github` or with `--gitlab` or `--gitlab-repo URL` | Network | GitLab preflight also contacts the selected host. `gh auth status` queries GitHub and reports a logged-in `gh` as missing without network |
