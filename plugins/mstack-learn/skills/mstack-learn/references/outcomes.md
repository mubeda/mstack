# Project lesson reassessment, reverification, and outcome summary contract (increment 6D)

This reference defines explicit manual reassessment (`mark-stale`), renewed-evidence reverification (`reverify-lesson`), supplied local event counting (`summary`), trust boundaries, limits, and rollback rules for `scripts/lessons.mjs`.

## Scope and authorization rules

- `mark-stale` and `reverify-lesson` are direct-only operations in scope `project` only. Any other scope (`personal` or `framework`) exits `2` (`invalid`), and no called workflow skill may invoke either operation.
- Both operations require one or both existing project bindings (`project-<key>.capture.json` and `project-<key>.retrieval.json`), even when disabled (`enabled: false`). Every present sidecar must match `<key>` and `<root>` via `rootDigest` and validate as strict v1. Neither operation creates a sidecar or store.
  - Neither binding exists: exit `3` (`capture unavailable`).
  - Any present sidecar binds a different project root: exit `3` (`scope mismatch`).
  - Any store or sidecar uses an unknown canonical integer version: exit `3` (`unsupported version`) with unchanged bytes.
  - Leftover `.lock` or `.stage` writer artifacts: exit `3` (`conflict`), handled manually outside the CLI per `references/records.md` › Crash recovery procedure.
- Before requesting user confirmation for `mark-stale` or `reverify-lesson` in a project that has only a `project-<key>.retrieval.json` binding and no `project-<key>.capture.json` binding, warn the user directly that reactivation (`lesson-status` and `activate-lesson`) remains blocked until a separately authorized capture binding exists. Never prompt to enable capture automatically.
- Direct user approval is required for the exact operation, inspected record `id`, and exact store SHA-256 digest before passing literal `confirm`.

## Manual withdrawal (`mark-stale`)

```bash
node "<skill-dir>/scripts/lessons.mjs" mark-stale "<dir>" project <key> "<root>" <expected-store-digest> <id> confirm
```

Reassessment triggers remain dependency changes, superseding decisions, conflicting evidence, or major project changes. Read-only `retrieve` (`references/retrieval.md`) still excludes stale context and dates on or before a non-empty `currentSince` cutoff without mutating files.

- Transitions an eligible non-disabled `Active` or `Verified` record to `Stale`, even when conflicting variants exist for the same cause.
- Refuses disabled records, `Candidate`, `Stale` (no-op refusal), and `Superseded` records with exit `3` (`lesson conflict`).
- Preserves `occurrences`, `sources`, `verifiedOn`, `disabled`, `supersedes`, advisory text, unrelated records, and all bindings and settings.
- Returns `{"status":"ok","digest":"<new-store-sha256>","state":"Stale","receipt":null}` with LF.
- Once marked `Stale`, `retrieve` returns zero matches for that record even in a `current` context.

## Renewed evidence (`reverify-lesson`)

```bash
node "<skill-dir>/scripts/lessons.mjs" reverify-lesson "<dir>" project <key> "<root>" <expected-store-digest> <id> confirm < attestation.json
```

- **Stdin JSON (closed strict v1, max 1 MiB, exact keys):** `{"version":1,"verifiedOn":"<YYYY-MM-DD>","proofDigest":"<64-lowercase-hex>","current":true,"verifiedCause":true}`.
  - `version`: canonical integer `1`. Any other canonical integer exits `3` (`unsupported version`) before v1 field checks.
  - `verifiedOn`: real UTC `YYYY-MM-DD` date equal to today UTC (checked at transition under lock) and no earlier than the lesson's previous `verifiedOn` date. Any other date (malformed, future, yesterday, older past date, or earlier than prior `verifiedOn`) exits `2` (`invalid`) with store bytes unchanged. Reverification on the same day as the previous `verifiedOn` is allowed only when the prior `verifiedOn` is already today UTC and the caller supplies genuine new current-day evidence with a differing `proofDigest`.
  - `proofDigest`: lowercase 64-hex SHA-256 of genuine new user-authorized independent current-day evidence for this exact advisory. Supply no raw evidence text or transcripts.
  - `current` and `verifiedCause`: both must be boolean `true`. Speculative or non-current payloads exit `2` (`invalid`) with zero writes.
- **Eligibility and mutation:**
  - Transitions only a non-disabled `Stale` record with non-empty `sources`, a valid prior `verifiedOn` date, and no ambiguous duplicate or conflicting non-`Superseded` variant for the same cause fingerprint. Ineligible records exit `3` (`lesson conflict`).
  - Sets `status` to `Verified` (never `Active`) and updates `verifiedOn` only. Preserves `occurrences`, `sources`, `supersedes`, advisory fields, bindings, unrelated records, and unrelated settings.
  - Computes `receipt` as lowercase SHA-256 of compact UTF-8 JSON `["mstack-learn-reverify-v1",key,id,expectedStoreDigest,verifiedOn,proofDigest]`.
  - Returns `{"status":"ok","digest":"<new-store-sha256>","state":"Verified","receipt":"<sha256>"}` with LF.
  - Neither `proofDigest` nor `receipt` is written to the v1 store or any sidecar. No persistent audit trail is created.
- **Same-day cutoff guidance.** Because 6C `retrieve` excludes `verifiedOn <= currentSince`, a same-day exclusion (`verifiedOn` equal to a fixed `currentSince` cutoff) is permanent for that cutoff unless the lesson is explicitly reverified with newer evidence on a later UTC day after `mark-stale`. Waiting alone does not change the stored `verifiedOn` date. If the relevant change occurred today UTC, advise the user to wait until a later UTC day to reverify for reuse.
- **Separate activation.** A reverified lesson stays `Verified` (inactive in `retrieve`) until the user completes a separate explicit 6B `lesson-status` and `activate-lesson` decision (`references/capture.md` › Separate verification and activation), which continues to require a matching capture binding (even if disabled).
- **Proof freshness limit under v1.** The CLI verifies JSON structure, hex formats, and exact current UTC date (today UTC only) under lock; it cannot verify external truth or detect reuse of a `proofDigest` across separate `mark-stale` cycles because v1 stores no proof ledger. The caller must verify genuine current-day evidence, freshness, and non-reuse (a differing `proofDigest`) before submission.

## Supplied local event summary (`summary`)

```bash
node "<skill-dir>/scripts/lessons.mjs" summary < events.json
```

`summary` is direct-only, accepts no path operands, performs no store or filesystem access, and retains the existing POSIX platform gate (Windows exits `4` `private store unsupported`).

- **Stdin JSON (closed strict v1, max 1 MiB, exact keys):** `{"version":1,"scope":"project","key":"<32-lowercase-hex>","events":[{"id":"<32-lowercase-hex>","kind":"<applied|new|merged|stale|proposed>"}]}`.
  - `version`: canonical integer `1`. Any other canonical integer exits `3` (`unsupported version`) before v1 field checks.
  - `scope`: must be `"project"`. `personal`, `framework`, or any other value exits `2` (`invalid`).
  - `key`: one project 32-lowercase-hex key.
  - `events`: list of supplied local events adjudicated by the user. Each event carries a caller-assigned opaque 32-lowercase-hex `id` (unique per event, stable across retries, and independent of any 64-hex `reverify-lesson` receipt, which is solely an optional user-held attestation record with no raw source data) and `kind` (`applied`, `new`, `merged`, `stale`, or `proposed`).
- **Deduplication and refusal rules:**
  - Equal events (same `id` and same `kind`) collapse to one count.
  - Same `id` with two different `kind` values exits `2` (`invalid`).
  - `transferred` events, unknown kinds, extra fields, non-32-hex IDs, and extra CLI arguments exit `2` (`invalid`) with empty stdout and no echoed keys, IDs, or text.
- **Output (single compact JSON line with LF):** `{"version":1,"applied":<n>,"new":<n>,"merged":<n>,"stale":<n>,"proposed":<n>,"transferred":0}`. `transferred` is always `0` because cross-project transfers are refused.
- **Adjudication and limits:**
  - Summarize only supplied local events explicitly requested and adjudicated by the user. `applied` requires actual confirmed use of the lesson in completed work; never infer events from retrieval hits, capture replays, approvals, or scanned store history.
  - A summary is informational only: it grants no consent, authorizes no capture, activation, or transfer, and supplies no benchmark or promotion evidence (paired recurrence comparisons belong in `mstack-benchmark`).

## Rollback

- Synthetic offline fixture `evals/lesson-outcomes/` rehearses withdrawal, reverification, and supplied local event counting without claiming measured recurrence gains. Live host trials remain blocked until separately authorized.
- Stop invoking `mark-stale`, `reverify-lesson`, and `summary`. Any active advice that became obsolete may be marked `Stale` before rollback.
- Existing v1 lesson stores, capture and retrieval consent sidecars, prior approvals, and unrelated settings remain intact. `Verified` records stay inactive until explicitly activated under 6B rules, and no evidence moves across projects.
- To withdraw 6D from code, land a reverting commit with forward version bumps across all `mstack-learn`, `mstack-benchmark`, and `mstack-auto` manifests, both registries, and marketplace `metadata.version`.
