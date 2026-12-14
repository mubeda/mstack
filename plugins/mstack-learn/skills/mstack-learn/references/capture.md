# Opt-in project lesson capture contract (increment 6B)

This reference defines project consent binding, sidecar persistence, evidence intake, deduplication, conflict detection, separate verification and activation, and the called-mode boundary for `scripts/lessons.mjs`.

## Project consent and binding

Capture is disabled by default for every project. Enabling capture binds one opaque 32-character lowercase hex `<key>` to one canonical absolute POSIX project root `<root>` inside one preexisting private `0700` directory `<dir>` outside Git, with `<dir>` and `<root>` strictly disjoint (neither equal to nor nested inside the other).

- The capture consent file is the private `0600` sidecar `<dir>/project-<key>.capture.json` alongside `<dir>/project-<key>.json`. Retrieval consent lives independently in `<dir>/project-<key>.retrieval.json` (`references/retrieval.md`).
- Sidecar schema v1 exact keys: `version` (canonical integer `1`), `key` (must equal `<key>`), `rootDigest` (lowercase hex SHA-256 of compact UTF-8 JSON `["mstack-learn-root-v1", canonicalRoot]`), and `enabled` (boolean).
- When `project-<key>.retrieval.json` already exists, `capture-status` and `capture-on` verify under the shared writer lock that its schema version, key, and `rootDigest` match `<key>` and `<root>` without inferring capture consent from it. `capture-off-status` and `capture-off` stay independent and never read `project-<key>.retrieval.json`, so capture disablement keeps working even after `<root>` moves or when a sibling sidecar has an incompatible version. Older 6B clients cannot validate newer retrieval bindings; keep retrieval disabled on any mixed-binding conflict until reconciled explicitly.
- Unknown canonical integer versions fail closed with exit `3` (`unsupported version`) before field checks. Noncanonical integers exit `2` (`invalid`).
- `<root>` must exist as a canonical non-symlink directory whenever a root argument is required. Git is optional for `<root>`. `<dir>` must stay outside every Git working tree, linked worktree, or bare repository, and `<dir>` and `<root>` must be strictly disjoint directories (neither inside the other). In direct user mode only, a single relative child folder in the current directory for `<dir>` or `<root>` (no `..`, no nested segments, no `realpath`, no symlink following) may be expanded via `pwd -P`; `scripts/lessons.mjs` itself stays strict and accepts canonical absolute paths only.
- Once created, a consent sidecar never rebinds to a different `<root>`, even when `enabled` is `false`. Moving or relocating a project root or switching to a different worktree requires fresh authorization with a new `<key>`.
- `scripts/lessons.mjs` never scans `<dir>` for other keys and never discovers, infers, transfers, or widens scopes. Ensuring one consistent key per project root is the caller's responsibility; two distinct keys binding the same root are not prevented automatically.

## Consent CLI operations

```bash
node "<skill-dir>/scripts/lessons.mjs" capture-status "<dir>" project <key> "<root>"
node "<skill-dir>/scripts/lessons.mjs" capture-off-status "<dir>" project <key>
node "<skill-dir>/scripts/lessons.mjs" capture-on "<dir>" project <key> "<root>" <expected-consent-or-none> <expected-store-or-none> confirm
node "<skill-dir>/scripts/lessons.mjs" capture-off "<dir>" project <key> <expected-consent> confirm
```

- All consent and capture operations accept only scope `project`. Any other scope exits `2` (`invalid`).
- `capture-status` returns `{"status":"ok","enabled":<bool>,"consentDigest":<sha256|null>,"storeDigest":<sha256|null>}`. It never reports `enabled: true` when the sidecar is absent, disabled, invalid, mismatched, or when `project-<key>.json` is missing. A different root binding exits `3` (`scope mismatch`).
- `capture-off-status` is a direct-only, root-independent read-only lookup for disablement. It checks private `<dir>` protections, `.lock`/`.stage` absence, sidecar permissions, hard links, symlinks, schema version, strict v1 sidecar fields, and post-read race consistency without reading `project-<key>.json` or `<root>`. On success it returns only `{"status":"ok","consentDigest":"<sha256>"}` with no key, path, `rootDigest`, or store contents. A missing sidecar exits `3` (`capture unavailable`). Use it directly before `capture-off` when `<root>` moved or the lesson file is unavailable; callers in called mode may never invoke `capture-off-status`.
- `capture-on` requires separate human authorization confirming project origin, `<key>`, `<dir>`, the exact existing document digest (or `none`), ongoing capture, retention, and scope before passing literal `confirm`.
  - When both `project-<key>.json` and `project-<key>.capture.json` are absent (`none` and `none`), `capture-on` publishes an empty v1 store before publishing the consent sidecar so an interruption never grants permission prematurely. After recovery from a mid-enable crash, a valid empty v1 store can be explicitly adopted on retry using its exact digest.
  - Existing nonempty unbound 6A project data requires explicit project provenance confirmation against its exact SHA-256 digest.
  - `capture-on` refuses missing stores when prior consent already exists (exit `1` `no store`), incompatible versions (exit `3` `unsupported version`), changed bindings (exit `3` `scope mismatch`), and stale consent or store digests (exit `3` `stale digest`).
- `capture-off` requires the current `<expected-consent>` SHA-256 digest and literal `confirm`, without needing `<root>`. It stays available even if the project root moved or the lesson file is unavailable (returning `storeDigest: null`), preserves lesson bytes, and leaves unrelated preferences and records intact.
- All writes share the existing `<dir>/project-<key>.json.lock` and `<dir>/project-<key>.json.stage` files serially with exclusive creation, `0600` mode, `fsync`, directory sync, no symlink or hard link, and absence re-verification immediately before atomic rename on first publication.

## Evidence intake and deduplication

```bash
node "<skill-dir>/scripts/lessons.mjs" capture "<dir>" project <key> "<root>" <expected-store-digest> < evidence.json
node "<skill-dir>/scripts/lessons.mjs" capture-proof "<dir>" project <key> "<root>" <expected-store-digest> < proof-evidence.json
```

The caller submits vetted evidence only after authorized completed work. The trusted local caller checks actual recorded evidence; `scripts/lessons.mjs` validates structure, digests, bindings, and local sensitive-content screening, never proving external truth, making live model calls, or granting permissions.

- **Consent check order.** `capture` verifies arguments, private storage, project root, writer artifacts, and active consent binding before reading stdin, and re-verifies consent and bound root inside the shared `.lock`. Disabled or absent capture exits `3` (`capture unavailable`) even for speculative payloads; a mismatched root exits `3` (`scope mismatch`).
- **Intake JSON stdin.** Strict v1 JSON (max 1 MiB) with exact keys:
  - `version`: canonical integer `1` (any other canonical integer exits `3` `unsupported version`).
  - `category`, `problem`, `cause`, `prevention`, `applicability`: same schema v1 rules and sensitive-content screening as `references/records.md` › Schema v1. No prompts, raw logs, personal information, or speculative claims.
  - `verifiedOn`: real non-future UTC `YYYY-MM-DD` date.
  - `boundaryDigest`: 64-character lowercase hex SHA-256 of compact UTF-8 JSON `["mstack-learn-incident-v1", stableIncidentId, category, NFC(cause)]`, where `stableIncidentId` is the immutable opaque 64-lowercase-hex identifier of an independent incident with a verified host outcome. Retries and duplicate reviews of the same incident reuse the same `stableIncidentId`, `category`, and normalized `cause`, independent of reviewer identity, wording, or time.
  - `verifiedCause`: must be boolean `true`. Speculative claims (`false` or omitted) exit `2` (`invalid`) with zero writes.
  - `origin`: must be exact string `"host-evidence"`.
  - **`capture-proof` variant:** Uses identical CLI arguments, consent checks, diagnostics, outcomes, and stored v1 fields as `capture`, replacing `boundaryDigest` in stdin JSON with `originProofId` (an opaque 64-lowercase-hex immutable identifier from trusted completed host evidence). After consent validation and before entering the capture write path, `scripts/lessons.mjs` computes `stableIncidentId` as lowercase SHA-256 over the UTF-8 bytes of `originProofId` only (never including caller label, reviewer, wording, retry, or call time) and derives the exact 6B `boundaryDigest` over `["mstack-learn-incident-v1", stableIncidentId, category, NFC(cause)]`.
- **Deterministic identity and replay suppression.** Identity derives from compact UTF-8 JSON arrays:
  - Cause fingerprint: lowercase hex SHA-256 of compact UTF-8 JSON `["mstack-learn-cause-v1", category, NFC(cause)]` (trimmed case-sensitive text).
  - Source ID: first 32 lowercase hex characters of SHA-256 of compact UTF-8 JSON `["mstack-learn-source-v1", key, boundaryDigest, fingerprint]`.
  - If the derived source ID already appears in any record anywhere in `project-<key>.json` (including `Superseded`, `Stale`, or disabled records), `capture` returns `outcome: "replay"` with the unchanged store digest and makes no write (even if `verifiedOn` is newer).
  - No deletion ledger or tombstone is retained. Callers never backfill deleted incidents; direct resubmission after 6A `delete` creates a fresh `Candidate` without carrying prior approval.
- **Matching, merging, and conflicts.** Store matching follows these rules:
  - `Superseded` records are excluded from matching.
  - Merge occurs only when there is a unique current match on cause fingerprint, `NFC(prevention)`, and sorted `applicability` in state `Candidate`, `Verified`, or `Active` with `disabled: false`.
  - Differing `problem` wording alone does not split an ordinary lesson or overwrite stored wording.
  - For a corrected `Candidate` (`status: "Candidate"` and non-null `supersedes`), all five advisory fields (`category`, `problem`, `cause`, `prevention`, `applicability`) must match fresh proof (with NFC text comparison); otherwise `capture` refuses with exit `3` (`lesson conflict`).
  - Merging appends the source ID once, sets `occurrences` to `sources.length`, updates `verifiedOn` to the latest UTC day only on distinct verified evidence (never on count changes alone and never on a replay, and callers must confirm unchanged applicability and current advice before advancing `verifiedOn`), and never edits advisory fields, auto-activates, resurrects disabled records, or supersedes history (`outcome: "merged"`). Explicit persisted withdrawal and reverification use `mark-stale` and `reverify-lesson` (`references/outcomes.md`).
  - Exact matches against a disabled record, a `Stale` record, or ambiguous duplicate matches refuse with exit `3` (`lesson conflict`), distinct from 6A writer `conflict`.
  - A new cause creates a fresh `Candidate` with one source, `verifiedOn`, `disabled: false`, `supersedes: null`, and a fresh random 128-bit hex ID (`outcome: "new"`).
  - A matching cause fingerprint with differing `NFC(prevention)` or `applicability` adds a separate `Candidate` (`outcome: "conflict-candidate"`) without editing or marking prior records `Stale`.
- **Success shape.** Returns `{"status":"ok","digest":"<sha256>","count":<n>,"outcome":"new"|"merged"|"replay"|"conflict-candidate"}`.

## Separate verification and activation

```bash
node "<skill-dir>/scripts/lessons.mjs" lesson-status "<dir>" project <key> "<root>" <id>
node "<skill-dir>/scripts/lessons.mjs" verify-lesson "<dir>" project <key> "<root>" <expected-store-digest> <id> <advisory-digest> confirm
node "<skill-dir>/scripts/lessons.mjs" activate-lesson "<dir>" project <key> "<root>" <expected-store-digest> <id> <advisory-digest> confirm
```

Captured evidence never activates a lesson on its own. Verification and activation are two separate, explicit user-approved decisions bound to the exact store digest, lesson ID, advisory digest, action, and project scope.

- **Advisory digest.** Lowercase hex SHA-256 of compact UTF-8 JSON `["mstack-learn-advice-v1","project",key,category,NFC(problem),NFC(cause),NFC(prevention),applicability]`.
- **`lesson-status`** returns `{"status":"ok","digest":"<sha256>","advisoryDigest":"<sha256>","conflict":<bool>,"state":"<status>"}` without echoing lesson text or file paths.
- **Bound project requirement.** `lesson-status`, `verify-lesson`, and `activate-lesson` require an existing valid consent sidecar matching `<root>` (exit `3` `capture unavailable` if missing, exit `3` `scope mismatch` if `<root>` differs), and run independently of whether `enabled` is currently `true` or `false` once bound. Personal and framework stores are never accessed (exit `2` `invalid`).
- **Verification (`verify-lesson`).** Before running, the user inspects the selected record, its source references, and its conflict status. `verify-lesson` transitions only a current non-disabled, non-conflicting `Candidate` with at least one proven source and a valid `verifiedOn` date to `Verified`.
- **Activation (`activate-lesson`).** Requires a distinct explicit activation decision after the user inspects the `Verified` record. Transitions only an eligible non-disabled, non-conflicting `Verified` record with at least one proven source and a valid `verifiedOn` date to `Active`. A `Candidate` can never skip directly to `Active`.
- **Conflict and ineligibility.** Differing `NFC(prevention)` or `applicability` for the same cause fingerprint across non-`Superseded` records sets `conflict: true`. Disabled, `Stale`, `Superseded`, conflicting, unproven, or wrong-state records fail with exit `3` (`lesson conflict`), which is a lesson-level refusal and never directs users to crash recovery. Conflicting variants must remain excluded from future retrieval and are never silently adjudicated.
- **Retry rule on store conflict.** If a write fails with `stale digest`, re-read with `inspect` and `lesson-status`. Retry under the user's original approval only if scope, action, lesson ID, and `advisoryDigest` are all unchanged and every eligibility check still passes; otherwise ask for fresh approval.
- **Success shape.** Returns `{"status":"ok","digest":"<sha256>","count":<n>}`.

## Called mode contract

Only four workflow skills may invoke `mstack-learn` in called capture mode, and only when writing authorized completed work: `mstack-write-specs`, `mstack-plan`, `mstack-build`, and `mstack-diagnose`. Called read-only retrieval is dispatched separately under `references/retrieval.md` › Called retrieval mode and never triggers capture.

A caller sends one literal called message starting with `Called by: <skill>` using canonical absolute paths only (no relative paths or `pwd -P` expansion in called mode):

```text
Called by: <mstack-write-specs|mstack-plan|mstack-build|mstack-diagnose>
Mode: <capture|capture-proof>
Scope: project
Key: <32-lowercase-hex>
Store dir: <canonical-abs-dir>
Project root: <canonical-abs-project-root>
Evidence JSON:
<strict-v1-capture-or-capture-proof-payload>
```

- **Allowed callers and early refusal.** Accept only `mstack-write-specs`, `mstack-plan`, `mstack-build`, and `mstack-diagnose` when writing authorized completed work. Refuse unknown callers and read-only workflows before reading any store, sidecar, or evidence content (including `mstack-code-review`, `mstack-verify`, `mstack-auto`, `mstack-benchmark`, or any unlisted skill), without running `scripts/lessons.mjs`, and return the bounded result block with `Status: blocked` and `Count: unavailable`.
- **Strict caller boundaries.** No caller may enable, disable, bind, verify, or activate a lesson, invoke `mark-stale`, `reverify-lesson`, `summary`, or direct-only `classify`, invoke direct-only `capture-off-status`, or grant consent on the user's behalf. Only a direct explicit user request may run `capture-off-status`, `capture-on`, `capture-off`, `verify-lesson`, `activate-lesson`, `mark-stale`, `reverify-lesson`, `summary`, or direct-only `classify`.
- **Execution steps in called mode.** Follow these steps in order:
  1. Check `Called by:` first against the four allowed writing skills (`mstack-write-specs`, `mstack-plan`, `mstack-build`, `mstack-diagnose`) in an authorized writing context. If not allowed, stop immediately before reading any store, sidecar, or evidence content and return `Status: blocked` and `Count: unavailable`.
  2. Verify that `Mode` is `capture` or `capture-proof`, `Scope` is `project`, `Store dir` and `Project root` are canonical absolute paths only, and all required fields are present. Never prompt the user for consent or per-capture confirmation.
  3. Run `capture-status` for the named `<dir>`, `<key>`, and `<root>`. If `enabled` is `false` or the store is absent, stop without writing and return `Status: disabled`.
  4. Run `capture` (for `Mode: capture`) or `capture-proof` (for `Mode: capture-proof`, where `Evidence JSON` replaces `boundaryDigest` with `originProofId`) with the returned `storeDigest` and the vetted Evidence JSON on stdin.
  5. Return only the exact four-line bounded result block below with zero added lines, never appending classification suggestions or limitation notices, and containing no file paths, keys, raw evidence text, or lesson contents:

```text
## mstack-learn result
Mode: <capture|capture-proof>
Status: <new|merged|replay|conflict-candidate|disabled|conflict|blocked>
Count: <integer-or-unavailable>
```

- **Exit mapping.** Map CLI exit codes to the bounded result block:
  - Exit `0` maps directly to the CLI's `outcome` (`new`, `merged`, `replay`, or `conflict-candidate`) and its integer `count`.
  - Exit `3` (`capture unavailable`) maps to `Status: disabled` with `Count: unavailable`.
  - Exit `3` (`lesson conflict`) maps to `Status: conflict` with `Count: unavailable`.
  - Refused callers and all other failures (including `invalid`, `no store`, `unsupported version`, `stale digest`, `scope mismatch`, 6A writer `conflict`, `private store unsupported`, and `io error`) map to `Status: blocked` with `Count: unavailable`.
- Inline calls inside another mstack skill resolve `## mstack-learn result` internally without printing raw result blocks to chat; direct called-mode prompts print the result block verbatim.

## Standalone capture workflow

1. **Check status first.** Run `capture-status` for the user's explicit `<dir>`, `project`, `<key>`, and `<root>`. When preparing `capture-off` after `<root>` moved or when the lesson store is unavailable, run direct-only `capture-off-status` instead to obtain the current `consentDigest` without reading `<root>` or `project-<key>.json`.
2. **Opt in explicitly.** Explain project origin, `<key>`, `<dir>`, the exact existing store digest (or `none`), ongoing capture scope, and retention. Wait for explicit user authorization, then run `capture-on` with literal `confirm`. After opt-in, no new prompt is needed per valid evidence capture for that bound project.
3. **Capture vetted evidence.** Submit only verified host evidence with `verifiedCause: true`, `origin: "host-evidence"`, and a host-produced `boundaryDigest`. Speculative claims are refused with exit `2` (`invalid`) and zero writes.
4. **Inspect before any lifecycle change.** Run `inspect` and `lesson-status` so the user reviews exact text, sources, occurrences, verification date, and `conflict` status before approving `verify-lesson` (`Candidate` to `Verified`) and later, under a separate explicit decision, `activate-lesson` (`Verified` to `Active`).
5. **Disable anytime.** Obtain the current `consentDigest` via `capture-status` or direct-only `capture-off-status`, confirm with the user, and run `capture-off` with that digest and literal `confirm`. Disablement works even if the project root moved or the lesson file is unavailable, preserves existing lessons, and stops further capture until explicit re-enablement.

## Rollback and independent controls

- **Independent toggles.** Enabling project capture leaves every unrelated setting, default, personal or framework store, other project key, and goal history (`mstack-chief-of-staff`) unchanged. A single client is sufficient; no second vendor client or remote service is required.
- **No silent satisfaction or premature release claims.** An unavailable check or unmet obligation remains blocked and never silently satisfies an obligation. Blocked real-host trials keep a release incomplete even when offline checks pass.
- **Rollback.** Stop submitting capture events and run `capture-off` for the bound project (or remove the optional `mstack-learn` skill). Existing v1 lesson records stay readable and retain prior approvals only within their original project scope, retrieval remains independently controlled through `retrieval-off`, and no cross-project transfer occurs.

## Sidecar lifecycle, trust limits, and recovery

- **Trust boundary.** This CLI trusts the local POSIX filesystem and cooperative writers following the shared `.lock` and `.stage` protocol. It checks structure, exact digests, permissions, and bindings; it cannot prove external truth or enforce isolation against non-cooperative local processes.
- **Sidecar inspection, export, and removal.** Authorized users may inspect or export `<dir>/project-<key>.capture.json` directly outside Git. After running `capture-off` and confirming no concurrent writer is running, the user may remove the sidecar file manually outside the CLI to drop binding metadata while leaving `project-<key>.json` intact. Never edit the sidecar manually to enable capture, activate advice, or retarget `<root>`.
- **Crash recovery.** Leftover `.lock` or `.stage` files block all reads and writes with exit `3` (`conflict`). Follow the manual crash recovery procedure in `references/records.md` › Crash recovery procedure outside the CLI.
