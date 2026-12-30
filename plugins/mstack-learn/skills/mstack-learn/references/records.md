# Lesson records contract (schema v1)

This reference defines the private local lesson store format, validation boundaries, concurrency artifact matrix, and recovery rules for `scripts/lessons.mjs`.

## Scope and trust boundary

- For the 6A commands (`check`, `inspect`, `export`, `disable`, `correct`, `delete`), `scripts/lessons.mjs` operates on one exact authorized file `<dir>/<scope>-<key>.json` at a time. Project-scoped consent management (`references/capture.md` and `references/retrieval.md`) also manages the private `0600` sidecars `<dir>/project-<key>.capture.json` and `<dir>/project-<key>.retrieval.json` alongside `<dir>/project-<key>.json`.
- `<dir>` must be a canonical, absolute, non-symlink, user-owned POSIX directory with exact mode `0700` outside any Git working tree, linked worktree, or bare repository.
- `<scope>` must be `project`, `personal`, or `framework`.
- `<key>` must be a 32-character lowercase hexadecimal opaque identifier.
- The store file must be a regular file owned by the current user with exact mode `0600`, one hard link (`nlink === 1`), no symlinks, and at most 1 MiB (`1048576` bytes).
- This tool relies on a trusted local parent directory, cooperative writers using the lock and stage protocol below, and a POSIX filesystem enforcing ownership and mode checks. Unsupported platforms (including Windows) or filesystems that cannot verify ownership or mode fail closed with exit `4` (`private store unsupported`) and never fall back to another location.
- Missing directories outside Git return exit `1` (`no store`); a missing directory under a Git working tree exits `2` (`invalid`). Neither case creates directories or falls back to another path. For all 6A commands (`check`, `inspect`, `export`, `disable`, `correct`, `delete`), missing store files also return exit `1` (`no store`) without creating files. The sole creation exception is confirmation-gated `capture-on` (`references/capture.md` › Consent CLI operations), which may publish a missing empty v1 `project-<key>.json` and its `0600` `project-<key>.capture.json` sidecar inside a preexisting private `0700` directory when consent is also absent.

## Schema v1

One strict UTF-8 JSON document (no BOM, no duplicate keys including Unicode-escaped keys, no unpaired surrogates, no noncanonical integers, maximum nesting depth `12`, maximum size `1 MiB`):

- Top-level keys (exact): `version`, `scope`, `key`, `lessons`.
  - `version`: canonical integer `1`. Any other canonical integer (for example `0` or `2`) exits `3` (`unsupported version`) before v1 field checks, even when future fields are present. Noncanonical integers (for example `1.0` or `1e0`) exit `2` (`invalid`).
  - `scope`: must match the `<scope>` argument.
  - `key`: must match the `<key>` argument.
  - `lessons`: array of lesson objects.
- Each lesson object keys (exact): `id`, `category`, `problem`, `cause`, `prevention`, `applicability`, `sources`, `occurrences`, `status`, `verifiedOn`, `disabled`, `supersedes`.
  - `id`: unique 32-character lowercase hex identifier.
  - `category`: one of `finding`, `diagnosis`, `scenario`, `ci`, `correction`, `solution`, `decision`, `benchmark` (`benchmark` is a category value only).
  - `problem`, `cause`, `prevention`: trimmed, non-empty, single-line plain UTF-8 strings up to 512 characters each. Manual sanitization is required before reading. Local screening rejects control characters, raw transcripts, URLs, absolute paths, and common credential shapes (including assignments and key blocks), and rechecks output before release. Local screening does not guarantee anonymization.
  - `applicability`: non-empty, lexicographically sorted, deduplicated list from `spec`, `plan`, `build`, `review`, `diagnose`, `verify`.
  - `sources`: array of unique 32-character lowercase hex source identifiers per lesson (historical source links may recur across corrected versions).
  - `occurrences`: canonical non-negative integer equal to `sources.length`.
  - `status`: `Candidate`, `Verified`, `Active`, `Stale`, or `Superseded`.
    - `Candidate` may have no sources and `verifiedOn: null`.
    - `Verified` and `Active` require at least one source and a real non-future UTC `YYYY-MM-DD` `verifiedOn` date.
    - `Stale` and `Superseded` preserve any prior proof; any non-null `verifiedOn` still requires at least one source and a real non-future UTC date.
    - Lifecycle transitions (`Candidate` to `Verified`, then separately `Verified` to `Active`) are available only for an explicitly bound `project` scope through `verify-lesson` and `activate-lesson` with separate human approvals (`references/capture.md` › Separate verification and activation). Direct manual withdrawal (`Active` or `Verified` to `Stale`) and renewed-evidence reverification (`Stale` to `Verified`, still inactive until separate activation) are available for a bound `project` scope through `mark-stale` and `reverify-lesson` (`references/outcomes.md`). Incomplete or speculative input never becomes `Active`. Supplied attestations are data only.
  - `disabled`: boolean, independent of `status`.
  - `supersedes`: `null` or a 32-character lowercase hex identifier. Cycles and self-references are rejected; a missing prior ID after deletion is allowed.

## CLI operations and exit codes

```bash
node "<skill-dir>/scripts/lessons.mjs" check "<dir>" <scope> <key>
node "<skill-dir>/scripts/lessons.mjs" inspect "<dir>" <scope> <key>
node "<skill-dir>/scripts/lessons.mjs" export "<dir>" <scope> <key>
node "<skill-dir>/scripts/lessons.mjs" disable "<dir>" <scope> <key> <expected-digest> <id> confirm
node "<skill-dir>/scripts/lessons.mjs" delete "<dir>" <scope> <key> <expected-digest> <id> confirm
node "<skill-dir>/scripts/lessons.mjs" correct "<dir>" <scope> <key> <expected-digest> <id> confirm < edit.json
```

- `check`, `disable`, `correct`, and `delete` print `{"status":"ok","digest":"<sha256>","count":<n>}` with LF.
- `inspect` and `export` print `{"status":"ok","digest":"<sha256>","store":{...}}` with LF only upon explicit user request.
- `digest` is lowercase SHA-256 over the exact file bytes including any trailing newline.
- Mutation operations require `<expected-digest>` (64 lowercase hex), `<id>` (32 lowercase hex), and literal `confirm` passed only after explicit user approval for that exact record and operation. No user lesson text is passed in `argv`.
- `correct` reads strict stdin JSON containing only the five editable fields `{category, problem, cause, prevention, applicability}`:
  - Only a non-`Superseded` record may be corrected.
  - The prior record stays in the store with `status: "Superseded"` and all prior evidence intact.
  - A fresh cryptographic random 128-bit lowercase hex `id` is generated (retrying any collision, never deliberately reusing an ID).
  - The new record starts as `status: "Candidate"`, `sources: []`, `occurrences: 0`, `verifiedOn: null`, `supersedes: <prior-id>`, and inherits `disabled` from the prior record. No speculative activation or implicit re-enable occurs. Inspect after correction to obtain the new ID.
- `disable` sets `disabled: true` on the selected record without erasing `sources`, `occurrences`, `verifiedOn`, or `status`. There is no `enable` operation in 6A; disablement persists until a separate authorized revalidation flow is available.
- `delete` removes the selected record (including its content, even if `Superseded`) without rewriting other records or previously created exports, leaving at most its ID in another record's `supersedes` field. Records are retained until explicit deletion.
- Writes acquire an exclusive `0600` sibling lock (`<scope>-<key>.json.lock`), re-verify stage absence, file identity, version, schema, and `<expected-digest>` under lock, write the validated complete document to an exclusive `0600` `<scope>-<key>.json.stage` file with `fsync`, re-verify target and lock identity, rename atomically within the same directory, `fsync` the directory, and unlink only proven owned artifacts.
- Failures emit no stdout and one fixed single-line diagnostic on stderr with LF and no echoed input or path:
  - `1`: `no store`
  - `2`: `invalid`
  - `3`: `unsupported version`, `stale digest`, `conflict`, `capture unavailable`, `retrieval unavailable`, `scope mismatch`, or `lesson conflict`
  - `4`: `private store unsupported` or `io error`
- Output stream failures: if writing stdout fails (for example a closed pipe), the CLI exits `4` with `io error` on stderr and no stack trace; a closed stderr stream never alters the original exit code. When a mutation exits `4` (`io error`) after stdout or post-rename failure, the commit may already have succeeded on disk: always re-run `check` (or `inspect`) to confirm committed state and never retry a mutation blindly.

## Handling CLI failures

- Exit `1` (`no store`): the directory or store file does not exist. Report that no store exists at the named location and stop without creating one (except via explicit confirmed `capture-on` when consent is also absent) or falling back.
- Exit `2` (`invalid`): invalid arguments, permissions, symlink or hardlink, Git or overlapping root/store location, speculative input, schema violation, or sensitive-content match. Report the refusal without echoing sensitive values.
- Exit `3` (`unsupported version`): the store, sidecar, or intake payload uses a newer or unknown canonical integer version. Report incompatibility, leave files intact, and require a compatible reader.
- Exit `3` (`stale digest`): another update changed the store, sidecar, or lesson advisory fields after the last read. Re-run `check`, `capture-status`, direct-only `capture-off-status`, or `inspect` and `lesson-status`, and obtain fresh confirmation before retrying (retrying a promotion under prior approval is allowed only if scope, action, ID, `advisoryDigest`, and eligibility remain unchanged).
- Exit `3` (`capture unavailable` or `retrieval unavailable`): capture or retrieval consent is missing or disabled for this project. Report that it is unavailable (or `disabled` in called mode) without mutating files or prompting inside called mode.
- Exit `3` (`scope mismatch`): the consent sidecar for `<key>` is bound to a different project root. Refuse without rebinding; a moved root or new worktree needs a fresh `<key>`.
- Exit `3` (`lesson conflict`): lesson-level refusal (conflicting prevention or applicability, exact disabled or `Stale` match, ambiguous match, corrected `Candidate` mismatch, or ineligible lifecycle state). This is NOT a writer crash: never direct the user to crash recovery for `lesson conflict`. Inspect conflicting records with the user instead.
- Exit `3` (`conflict`): 6A writer lock or stage artifact conflict (a sibling `.lock` or `.stage` file is present or a file changed mid-operation). Disclose that access is blocked until the user confirms outside the CLI that no active writer exists, preserves any needed copies, inspects and removes leftover `.lock` or `.stage` files manually, and re-runs `check`. Never treat `.stage` as committed data and never auto-delete unknown artifacts.
- Exit `4` (`private store unsupported` or `io error`): private persistence is unavailable on this platform or filesystem (including Windows), or an I/O or stdout output error occurred (including ambiguous post-rename state). Mark private persistence unavailable when unsupported, do not fall back to another location, and do not claim success. After an `io error` on a mutation or stdout failure, re-run `check` to inspect the committed store state and never retry the mutation blindly.

## Lock and stage sibling matrix

On every operation, check the two sibling paths formed by appending `.lock` and `.stage` to the exact JSON basename (`<scope>-<key>.json.lock` and `<scope>-<key>.json.stage`) before opening the committed file and before releasing results. Writers ignore only their own proven artifacts.

| Lock | Stage | Reader | Writer |
|---|---|---|---|
| absent | absent | validate committed file | lock then revalidate |
| present | absent | 3 conflict | 3 conflict |
| absent | present | 3 conflict | 3 conflict |
| present | present | 3 conflict | 3 conflict |

## Crash recovery procedure

`scripts/lessons.mjs` never auto-recovers stale `.lock` or orphan `.stage` files and never reads a `.stage` file as committed data.

If an operation stops with exit `3` (`conflict`) because `.lock` or `.stage` is present:

1. Confirm outside the CLI that no writer process is still running against `<dir>/<scope>-<key>.json`.
2. Preserve a private backup copy of the committed store file and any leftover `.lock` or `.stage` files outside Git if you need to inspect them.
3. Inspect the committed file and leftovers manually outside the CLI; never promote a `.stage` file automatically into the committed store.
4. Remove the confirmed leftover `.lock` and `.stage` files manually once no writer is active.
5. Re-run `check` to obtain the current committed digest before resuming any inspection or update.

## Synthetic fixture example

To test or rehearse `scripts/lessons.mjs` without enabling capture, create a synthetic private `0700` directory outside Git and a `0600` v1 file using opaque 32-character lowercase hex identifiers (never real project data or credentials):

```bash
mkdir -m 0700 "<abs-private-dir>"
chmod 0700 "<abs-private-dir>"
```

Example synthetic file `<abs-private-dir>/project-0123456789abcdef0123456789abcdef.json` (mode `0600`):

```json
{
  "version": 1,
  "scope": "project",
  "key": "0123456789abcdef0123456789abcdef",
  "lessons": [
    {
      "id": "11111111111111111111111111111111",
      "category": "diagnosis",
      "problem": "Retry wrapper hid the original exit code 2 validation failure.",
      "cause": "Error handler retried every non-zero status without separating invalid input.",
      "prevention": "Retry only transient IO failures and surface validation exits directly.",
      "applicability": [
        "build",
        "diagnose"
      ],
      "sources": [
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      ],
      "occurrences": 1,
      "status": "Verified",
      "verifiedOn": "2025-01-15",
      "disabled": false,
      "supersedes": null
    }
  ]
}
```
