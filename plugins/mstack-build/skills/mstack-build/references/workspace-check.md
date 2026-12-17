# Workspace check

Local, read-only Git checkout diagnostic shipped inside `mstack-build` (`scripts/workspace-check.mjs`, Node.js built-ins only, zero external packages). It inspects the selected checkout against a plan's expected target and reports one fixed reason, safe counts, and one safe next step without modifying the repository, switching branches, stashing, pruning worktrees, or contacting any remote.

## CLI contract

Run the script by its installed path with the selected checkout as the current working directory (`cwd`) and pass a single UTF-8 JSON object on `stdin`. Pass no arguments in `argv` (never put paths, branches, hashes, or remote URLs in `argv`).

```bash
node <skill-folder>/scripts/workspace-check.mjs <<'EOF'
{"planDir":"/path/to/repo/docs/plans/topic/01-stage","repository":"../../../..","branch":"main"}
EOF
```

### Request schema (stdin)

- Maximum size: **16 KiB** (`16,384` UTF-8 bytes).
- Strict RFC 8259 JSON object: rejects invalid UTF-8, duplicate keys (including Unicode-escaped duplicates), unknown keys, non-string values, empty strings, and trailing data.
- Required keys:
  - `planDir`: absolute path to an existing plan folder.
  - `repository`: raw `Repository:` header value from `plan.md` (relative to `planDir`, or absolute). Resolved inside the script against `planDir`, never `cwd`, and canonicalized via `realpath`. For plans whose header reads `"this repository"`, the caller must first substitute a trusted absolute path; an unresolved literal `"this repository"` or a missing target directory is rejected as `invalid_input`. Root matching always requires exact canonical checkout root equality (never widened to `git-common-dir`): a raw header pointing to a main checkout refuses with `wrong_root` from a linked worktree until the caller supplies an explicit, authorized selection for that linked checkout.
  - `branch`: short local branch name (for example `main` or `plan/work`; not `refs/heads/...`, `HEAD`, `@`, or an option-like leading `-`).
- Optional keys:
  - `head`: full lowercase 40-digit (SHA-1) or 64-digit (SHA-256) hexadecimal commit hash.
  - `origin`: exact expected local `remote.origin.url` string, compared only when explicitly supplied, using exact local configuration with no network lookup. Surrounding whitespace, URI queries (`?`) and fragments (`#`), all HTTP/HTTPS/non-SSH userinfo (including username-only tokens), and SSH/SCP passwords are rejected as `invalid_input` without echoing them; password-free SSH usernames (such as `git@...` or `ssh://git@...`) are preserved.

### Response schema and exit codes

The script prints one compact JSON object on `stdout` and nothing on `stderr`:

```json
{"status":"match","reason":"ok","next":"continue_intake_checks","counts":{"tracked":0,"untracked":0,"stashes":0,"worktrees":1}}
```

- `counts`: `{tracked, untracked, stashes, worktrees}` on `match` and `mismatch`, or `null` on `invalid` and `unavailable`.
  - `tracked`: modified, added, deleted, renamed (counted once), type-changed, or unmerged tracked paths from `git status --porcelain=v1 -z --ignore-submodules=all --renames`, plus staged gitlink (`160000`) additions, updates, removals, and renames from an index-only `git diff-index --cached --raw -z -M --no-ext-diff --no-textconv --ignore-submodules=none HEAD --` read, deduplicated by raw path bytes against tracked paths already counted (including type changes). Unstaged submodule working-tree dirt, untracked files inside submodules, and unstaged submodule `HEAD` movement stay excluded so submodules are never traversed.
  - `untracked`: untracked files outside submodules (`--untracked-files=all --ignored=no`).
  - `stashes`: number of local `refs/stash` reflog entries counted without reading stash messages.
  - `worktrees`: number of non-bare worktrees reported by `git worktree list --porcelain -z`.
- Exit codes:
  - `0`: `status` is `"match"`. Permits continuing to normal intake checks only; confers no write, branch, or dispatch authority.
  - `1`: `status` is `"mismatch"`. Stop before edits or dispatch and follow `next`.
  - `2`: `status` is `"unavailable"` or `"invalid"`. Stop before edits or dispatch.
- Any non-zero exit code or unparseable response blocks dispatch.

## Classification priority and recovery

Checks evaluate in strict priority order and stop at the first failing condition:

| Priority | `status` | `reason` | `next` | Exit | Safe recovery |
|---|---|---|---|---|---|
| 1 | `invalid` | `invalid_input` | `provide_valid_input` | `2` | Fix the request fields, resolve `"this repository"` to a trusted absolute root, point to an existing target directory, or remove credentials from `origin`. |
| 2 | `unavailable` | `unavailable_git_state` | `open_valid_checkout` | `2` | Open a valid local Git checkout with a committed branch HEAD (not unborn, detached, partial clone/promisor, or active external clean/process filter) using a Git binary that supports `git worktree list --porcelain -z`, and retry. |
| 3 | `mismatch` | `wrong_root` | `reopen_intended_checkout` | `1` | Reopen the checkout matching the plan's resolved canonical repository root, or—when intentionally resuming in a linked worktree—supply an explicit authorized selection for that linked checkout. Never infer identity from a folder basename or shared `git-common-dir` alone. |
| 4 | `mismatch` | `wrong_origin` | `confirm_origin_or_reopen_checkout` | `1` | Confirm the expected local `origin` configuration or reopen the matching checkout without running network commands or echoing credentials. |
| 5 | `mismatch` | `branch_occupied` | `reopen_branch_worktree` | `1` | Reopen the worktree holding the expected branch (or inspect stale linked worktree records manually). Never prune or remove another worktree automatically. |
| 6 | `mismatch` | `wrong_branch` | `switch_or_reopen_expected_branch` | `1` | Switch to or reopen the expected branch (`Base` on a new plan, recorded `Branch` on resume) after preserving local work. |
| 7 | `mismatch` | `changed_head` | `reconcile_head_change` | `1` | Inspect the commit difference on the checkout and reconcile under existing rules before continuing. |
| — | `match` | `ok` | `continue_intake_checks` | `0` | Proceed to existing intake, approval, dirty-tree, and phase-record guards. |

Known stashes (`stashes > 0`) and unrelated worktrees (`worktrees > 1` on other branches) alone do not block a `match`. Only a *different* worktree (compared by canonical root, including stale/missing linked records) counts as occupying `branch`; resuming inside the checkout that already holds its own recorded branch succeeds.

## Safety, limits, and privacy rules

- **No writes, locks, or traces**: runs Git with `--no-pager`, `--no-optional-locks`, `GIT_OPTIONAL_LOCKS=0`, disabled hooks, disabled file-system monitor, disabled untracked cache, disabled split-index/preload-index writes, disabled auto-maintenance, and disabled `trace2` targets (`trace2.normalTarget=false`, `trace2.perfTarget=false`, `trace2.eventTarget=false`, plus stripped/zeroed `GIT_TRACE*` and `GIT_REDIRECT_*` environment variables). Index bytes, refs, working-tree files, and plan files stay unchanged.
- **No network or lazy fetches**: sets `GIT_NO_LAZY_FETCH=1`, `GIT_TERMINAL_PROMPT=0`, and `-c protocol.allow=never` on every call, and rejects partial clones, promisor remotes/packs, and `http-alternates` before reading any Git object.
- **No clean/process filter execution**: inspects effective filter configuration (`git config --list --show-scope --null`) and checks effective `filter` attributes (`git check-attr --stdin -z filter`) across tracked paths from `git ls-files -z` (covering repository `.gitattributes`, `.git/info/attributes`, and global/system attributes) before running `git status`. To keep large checkouts with unused global Git LFS configuration within per-command output bounds, `check-attr` runs in batches capped at `512 KiB` of NUL-delimited path input and `4,096` paths per call (scaled proportionally if a smaller per-command output cap is supplied), stopping at the first batch that reports a configured `clean` or `process` driver (including ambiguous names such as `unset`, `unspecified`, or `set`). Ordinary checkouts whose tracked paths resolve to `unspecified` or inactive (unconfigured) drivers succeed; any matched configured driver or batch error fails closed before `git status`.
- **No submodule traversal or external diff drivers**: keeps `--ignore-submodules=all` on `git status` and uses an index-only `git diff-index --cached --raw -z -M --no-ext-diff --no-textconv --ignore-submodules=none HEAD --` read to include staged gitlink changes without opening submodule repositories, reading submodule working trees, or invoking `diff.external` or `textconv`.
- **Snapshot consistency and Git capability**: requires local Git support for `git worktree list --porcelain -z` and verifies that the current checkout appears uniquely, non-detached, and with the exact observed branch and `HEAD` (other worktrees may be detached). Unsupported `-z` output or mid-inspection drift fails closed with `unavailable_git_state` (exit `2`).
- **Fail-closed resource bounds**: enforces fixed bounds—`16 KiB` stdin JSON, `4 MiB` cumulative `ls-files -z` stdout cap, `512 KiB` / `4,096`-path `check-attr` batch input caps, `4 MiB` per-command stdout cap for list/config/status/diff-index commands (`ls-files`, each `check-attr` batch, `status`, `diff-index`, `config`, `worktree list`), `64 KiB` stdout for single-value commands, `1 MiB` stderr drain cap, and a `10 s` timeout per Git command. Very large repositories that exceed these bounds fail closed with `unavailable_git_state` rather than truncating or raising limits silently.
- **Environment isolation**: strips repository redirection variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT`, `GIT_ATTR_NOSYSTEM`, and related overrides) so only `cwd` selects the checkout.
- **No identity leaks**: stdout emits only closed-list codes and four integer counts (or `null`); stderr stays empty. Full paths, branch names, commit hashes, filenames, stash messages, remote URLs, credentials, and raw Git errors remain private in memory and never appear in output.

## Examples

### Local-only checkout with no remote (clean match)

```bash
cd /path/to/local-repo
node <skill-folder>/scripts/workspace-check.mjs <<'EOF'
{"planDir":"/path/to/external-plans/p1","repository":"../../local-repo","branch":"main"}
EOF
```

Output (exit `0`):

```json
{"status":"match","reason":"ok","next":"continue_intake_checks","counts":{"tracked":0,"untracked":0,"stashes":0,"worktrees":1}}
```

### Wrong checkout with the same basename (safe refusal)

```bash
cd /path/to/copy-b/app
node <skill-folder>/scripts/workspace-check.mjs <<'EOF'
{"planDir":"/path/to/external-plans/p1","repository":"../../copy-a/app","branch":"main"}
EOF
```

Output (exit `1`):

```json
{"status":"mismatch","reason":"wrong_root","next":"reopen_intended_checkout","counts":{"tracked":0,"untracked":0,"stashes":0,"worktrees":1}}
```
