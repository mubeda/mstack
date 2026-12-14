# Regression proposals (increment 7B)

This reference defines the opt-in proposal-only workflow and deterministic receipt helper `scripts/regression-receipt.mjs` for proposing a sanitized regression case against an existing skill snapshot without editing the target skill or starting implementation.

## Roles and authority boundaries

- This path is direct-only and opt-in for existing skills, with no automatic invocation from `mstack-learn`. It leaves increment 7A classification unchanged and introduces no dependency on `mstack-learn`.
- The user authorizes each incident generalization, sanitization review, local scratch folder, exact destination, baseline run, and any later development separately.
- Files, flags, and receipts never grant permission or authority. Every `freeze` boolean flag (`authorized`, `sanitized`, `reviewed`) only records caller attestation of separate incident generalization, sanitization, and full user review including target and permissions.
- `scripts/regression-receipt.mjs` is strictly read-only. It uses Node.js 18+ built-ins only and performs no writes, installs, script execution, archive extraction, or external dispatch.
- Output contains only sanitized labels and SHA-256 digests. Paths, case contents, proof IDs, grading evidence, raw errors, and stack traces never appear in stdout or stderr.

## Proposal-only workflow

1. **Preflight and separate permission.** Complete Phase 0 preflight first (host file, required shared skills check on Claude Code, Codex, and Antigravity, and target confirmation), then return before Phase 1 when handling a proposal-only request. Verify generalization permission separately before any work. Confirm authorization for the local scratch folder and the exact destination. Refuse the workflow on absent user approval or wrong destination. Support existing creator hosts where these checks work and block otherwise.
2. **Prepare, scan, review, freeze, and re-verify.** Copy the current unchanged target skill into a disjoint scratch snapshot directory outside the target folder. Draft the wholly synthetic case and scripted assertions in a disjoint scratch case directory. Run `node "<skill-folder>/scripts/scan-private.mjs" "<case-dir>"` and require exit `0` and manual sanitization review by the user. Require that the user inspects and approves the full exact case (prompt, scaffold, supporting files, and graders), target snapshot, and permissions before running `freeze`. Run `scripts/regression-receipt.mjs freeze` on `<case-dir>` and `<snapshot-dir>`. Immediately after `freeze`, repeat the privacy scan and `freeze` and require identical `caseDigest`, `snapshotDigest`, and `termsDigest` (any byte change invalidates the freeze). Display `termsDigest` and require the user to retain `termsDigest` privately and independently before the baseline, supply that recorded value to `verify`, and confirm the observed evidence and unchanged target.
3. **Isolated baseline run against the current snapshot alone.** Apply the existing `references/testing.md` comparison methods to the baseline alone in fresh isolation with the current snapshot as the sole target (never edit the target skill or run a candidate edit). Keep the baseline runner blind to `case.yaml` (`expected_outcome`) and `graders/` by sending the prompt from `prompt.md` and the staged inputs only alongside the current snapshot. Obtain separate approval for host execution or sharing. Never run untrusted scripts, install or alter user skills, or start unapproved live trials.
   - Method 1 (subagent tool): launch one isolated subagent given only the prompt from `prompt.md`, the staged inputs, and the current snapshot path (never `case.yaml` or `graders/`), confirming no user-scope copy shadows the snapshot.
   - Method 2 (fresh-session command): run the host's fresh-session command in a throwaway copy containing only the staged inputs and the current snapshot, passing only the prompt from `prompt.md` (never `case.yaml` or `graders/`).
   - Method 3 (user-run prompt): hand the user only the prompt from `prompt.md`, the staged inputs, and the current snapshot setup (never `case.yaml` or `graders/`) to run in a fresh session and return the output; until the user returns and confirms the result, `run` stays `null` or `confirmed: false` (exit `5` `unconfirmed`).
4. **Verify and refuse invalid outcomes.** Project `grading.json` to `expectations` and `summary` and run `scripts/regression-receipt.mjs verify` using the user's independently retained `termsDigest`. Refuse scope narrowing (narrowing `contract` and rehashing against the retained digest fails with exit `2`), refuse a passing or unrelated baseline as reproduction (exit `7` `insufficient` or exit `6` `unrelated`), reject partial or incompatible receipts, and report blocked or unconfirmed limits honestly.
5. **Inline private proposal report and mandatory stop.** A `reproduced` receipt (exit `0`) and matching baseline failure evidence support a local proposal only. Emit an inline private report version `1` only, at most 8192 UTF-8 bytes, referencing `termsDigest` and `gradingDigest`, and including the case, snapshot identity, assertion IDs, evidence, intended correction, and rollback. The skill writes no record. If you want to keep the proposal record, save the inline report and proof bundle yourself in a private local folder outside Git with directory mode `0700` and file mode `0600`, keep it scoped to one target skill and case, retain it only until the proposal is decided or withdrawn, and delete that case folder or individual report file yourself when finished without touching other skills or projects. Before claiming reproduction, require a private user-held record of frozen terms, grade, retained digest, receipt, and matching observed failure evidence; a report alone never suffices, and future development requires rechecking originals or a fresh baseline. Stop for separate development permission with no installed changes, editing the target, release, or default effects. A `reproduced` receipt never authorizes development. Any drift requires new review, freeze, and baseline.

## Freeze command and inputs

Run `freeze` from any working directory with two disjoint existing directories (`<case-dir>` and `<snapshot-dir>`) and one strict UTF-8 JSON object on stdin:

```bash
node "<skill-folder>/scripts/regression-receipt.mjs" freeze "<case-dir>" "<snapshot-dir>" < "freeze.json"
```

Exact stdin shape (`<= 1 MiB`, no BOM, no lone surrogates, no duplicate keys, canonical integer `version: 1`):

```json
{
  "version": 1,
  "skill": "sample-guard",
  "assertions": ["a01", "a02"],
  "contract": ["a01"],
  "authorized": true,
  "sanitized": true,
  "reviewed": true
}
```

- `skill` matches `^[a-z0-9]+(-[a-z0-9]+)*$` up to 64 characters and names the exact target snapshot skill.
- `assertions` holds 1 to 64 unique ordered synthetic IDs matching `^a[0-9]{2}$`.
- `contract` holds a nonempty unique subset of `assertions`.
- `authorized`, `sanitized`, and `reviewed` are literal booleans. Any `false` value blocks with exit `3` (`blocked`).

On exit `0`, stdout emits one compact JSON line:

```json
{"version":1,"status":"frozen","terms":{"version":1,"skill":"sample-guard","assertions":["a01","a02"],"contract":["a01"],"caseDigest":"<64-hex>","snapshotDigest":"<64-hex>"},"termsDigest":"<64-hex>"}
```

Consent flags are omitted from `terms` and output. `termsDigest` is lowercase hex SHA-256 over compact UTF-8 canonical JSON `["mstack-regression-7b-v1", terms]` with object keys recursively sorted and array order retained.

## Case, assertion, and snapshot binding

Both `freeze` and `verify` enforce strict binding across `<case-dir>`, `<snapshot-dir>`, and `assertions`:

- `<snapshot-dir>/SKILL.md` must exist, be valid UTF-8 with no NUL bytes, and declare YAML frontmatter `name` matching `skill`.
- Neither `<case-dir>` nor `<snapshot-dir>` may contain `.git` or `node_modules`.
- Every file in `<case-dir>` must be valid UTF-8 with no NUL bytes so `scripts/scan-private.mjs` scans the entire frozen case.
- `<case-dir>/case.yaml` must follow the exact ordered lines matching `evals/improve-existing/case.yaml` (LF or CRLF, optional single trailing newline):
  1. `schema_version: "1.1"`
  2. `name: <case-dir-slug>` (equal to the `<case-dir>` folder name)
  3. `expected_outcome: |`
  4. One or more nonblank lines indented with two spaces
  5. `context:`
  6. `  scaffold_script: place-files.sh`
- `<case-dir>/prompt.md` and `<case-dir>/place-files.sh` must exist and be nonempty.
- `<case-dir>/graders/` must hold 1 to 64 files named `NN-<slug>.md` (lowercase hyphen-separated words or digits) with `NN` contiguous from `01`, bound in order to `assertions` (`a01` through `aNN`). Each grader needs closed frontmatter and a distinct nonempty trimmed body up to 2048 UTF-8 bytes. The user reviews assertion semantics.

## Tree hashing caps and residual race limits

Both `<case-dir>` and `<snapshot-dir>` must be disjoint real directories containing regular files only, with no symlinks, no special entries, and no path escapes:

- Maximum depth is 16 (root is depth 0; direct children are depth 1).
- Maximum entries per tree is 4096.
- Maximum relative POSIX path length is 1024 UTF-8 bytes.
- Maximum total size per tree is 32 MiB.
- Each tree digest is lowercase hex SHA-256 over compact UTF-8 JSON of `[relativePosixPath, sha256(fileBytes)]` tuples sorted in bytewise UTF-8 path order, omitting filesystem metadata.
- Directory entries are read as raw bytes in every pass so invalid UTF-8 filenames are rejected deterministically with exit `2` (`invalid`) while valid Unicode names (including literal U+FFFD) are preserved.
- After both `<case-dir>` and `<snapshot-dir>` walks complete, both `freeze` and `verify` run one joint final consistency check over both trees: re-verifying each argument-to-real-root identity and stats (`dev`, `ino`, `mtimeNs`, `ctimeNs`, and non-symlink directory status), disjointness, every recorded directory's stats and byte-exact entry list, and every recorded file's stats (`dev`, `ino`, `size`, `mtimeNs`, `ctimeNs`). Any observable change during either walk fails closed with exit `2` (`invalid`) and no receipt.
- Remaining concurrency limits: modifications that happen after the joint final check completes (or sub-tick same-size, same-inode in-place overwrites on filesystems with coarse timestamp resolution) cannot be observed inside one CLI invocation without OS-level snapshots. Repeat the privacy scan and `freeze`, compare digests, and recheck on `verify` before trusting any identity.

## Verify command, grading projection, and trust limits

After running the baseline against the frozen current snapshot alone and grading its actual output, run `verify` with the `termsDigest` the user retained independently before the baseline:

```bash
node "<skill-folder>/scripts/regression-receipt.mjs" verify "<case-dir>" "<snapshot-dir>" "<independently-retained-terms-digest>" < "verify.json"
```

Exact stdin shape (`<= 1 MiB`, strict UTF-8 JSON, no duplicate keys):

```json
{
  "version": 1,
  "terms": {
    "version": 1,
    "skill": "sample-guard",
    "assertions": ["a01", "a02"],
    "contract": ["a01"],
    "caseDigest": "<64-hex>",
    "snapshotDigest": "<64-hex>"
  },
  "termsDigest": "<64-hex>",
  "run": {
    "version": 1,
    "caseDigest": "<64-hex>",
    "snapshotDigest": "<64-hex>",
    "termsDigest": "<64-hex>",
    "confirmed": true,
    "method": 2,
    "grading": {
      "expectations": [
        {"text": "<exact trimmed body of graders/01-*.md>", "passed": false, "evidence": "<observed baseline evidence>"},
        {"text": "<exact trimmed body of graders/02-*.md>", "passed": true, "evidence": "<observed baseline evidence>"}
      ],
      "summary": {"passed": 1, "failed": 1, "total": 2, "pass_rate": 0.5}
    }
  }
}
```

- Set `run` to `null` while the baseline is pending. Both `run: null` and `run.confirmed: false` exit `5` (`unconfirmed`) with empty stdout and no usable receipt.
- `run.method` is canonical integer `1`, `2`, or `3` matching `references/testing.md`.
- `run.confirmed` is a literal boolean attesting that the user verified the actual baseline run and its provenance.
- Project `grading.json` to `expectations` and `summary` only. Omit optional fields such as `timing` or `notes` so unrelated run data is not disclosed; extra fields in `grading`, `expectations`, or `summary` are rejected with exit `2` (`invalid`).
- Each `expectations[i].text` must equal the exact trimmed grader body for ordinal `a01`..`aNN`. Each `evidence` string must be nonblank and at most 2048 UTF-8 bytes, and is never echoed in stdout or stderr.
- `summary` counts (`passed`, `failed`, `total`) must be exact canonical integers matching `expectations`, with finite `pass_rate` in `[0, 1]` within `1e-9` of `passed / total`.
- Unknown canonical integer `version` in the envelope, `terms`, or non-null `run` exits `3` (`unsupported version`) before shape checks.

For confirmed, consistent runs, stdout emits one compact JSON receipt pointing to the real failure evidence by digest (`termsDigest`, `caseDigest`, `snapshotDigest`, `gradingDigest`):

```json
{"version":1,"status":"reproduced","skill":"sample-guard","termsDigest":"<64-hex>","caseDigest":"<64-hex>","snapshotDigest":"<64-hex>","gradingDigest":"<64-hex>","failed":["a01"],"confirmation":"caller-asserted","developmentAuthorized":false}
```

- `gradingDigest` is lowercase hex SHA-256 over canonical JSON `["mstack-regression-grading-7b-v1", method, grading]` using the same recursive key sort and JS `JSON.stringify` primitive encoding as `termsDigest`.
- `failed` lists only failed assertion IDs in frozen `assertions` order.
- Outcome exit codes for confirmed runs:
  - Exit `0` (`status: "reproduced"`): every assertion in `contract` failed and every other assertion passed.
  - Exit `6` (`status: "unrelated"`): only non-contract assertions failed.
  - Exit `7` (`status: "insufficient"`): all assertions passed, target failures were partial, or target failures mixed with non-contract failures.
- Trust limits: the CLI proves structural and digest consistency only (`confirmation: "caller-asserted"`, `developmentAuthorized: false`). The operator must compare the `termsDigest` retained before the run, confirm the target snapshot is the current skill, confirm grading authenticity, unchanged identities, fresh isolation, and that the observed failures correspond to the original defect. No default change or promotion is authorized.

## Exit codes, diagnostics, and precedence

Precedence across commands is fixed:

1. Malformed encoding, invalid JSON, size over 1 MiB, or duplicate keys exit `2` with `invalid` on stderr.
2. Unsupported canonical integer `version` (checked before shape fields) exits `3` with `unsupported version` on stderr.
3. Shape errors, unsafe tree entries, cap violations, or observed mismatches exit `2` with `invalid` on stderr.
4. Missing or inaccessible trees, unreadable stdin, or missing consent flags exit `3` with `blocked` on stderr.
5. Missing confirmation exits `5` with `unconfirmed` on stderr.
6. Any stdout write error or broken pipe overrides all exits with `4` and `output failure` on stderr. Never trust partial stdout.

Non-assessed failures emit empty stdout and only the single fixed diagnostic line on stderr.

## Rollback

Withdraw the proposal, stop using this optional proposal-only path, and delete any temporary local scratch files you created. Existing skills, defaults, and local records remain unchanged.
