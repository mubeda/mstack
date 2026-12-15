# Scenario identities and history

Read this in Phases 4 and 5 when creating or revising a specification. Every new specification assigns permanent scenario identifiers so readers and downstream tools can follow approved behavior across renames, reorders, and revisions.

## Format

New specifications use `Scenario format: v1` and include these elements outside fenced code blocks.

1. Header lines before the first `## ` heading:
   - `Scenario format: v1`
   - `Revision: <positive integer>` (starts at `1`; advance once per approval cycle)
2. Requirements and scenarios under `## Requirements`:
   - `### R<n>. <short name>  [Must | Should | Could]`
   - `#### Scenario: R<n>-S<m> <name>`
   - Canonical decimal integers start at `1`, with no leading zeros and within JavaScript safe integer range.
   - Each scenario belongs to the enclosing requirement `R<n>`.
3. A required `## Scenario history v1` section preserved even when no scenarios have retired:
   - `### Highest issued` with a Markdown table `| Requirement | Highest issued |` holding the highest scenario number ever issued for each requirement `R<n>`.
   - `### Retired scenarios` with an immutable Markdown table `| ID | Revision retired | Reason | Successor |`. Keep the header and separator rows even when no scenarios have retired. Use `-` in `Successor` when there is no successor, or list comma-separated successor IDs (`R1-S3` or `R1-S3, R1-S4`).

## Identity lifecycle rules

- Permanently reserve every scenario ID once written, even in drafts. Never reassign or reuse a retired or previously issued ID.
- Advance `Revision:` once per approval cycle when starting edits to an approved specification, not on every draft pass.
- Retain per-requirement maxima in `### Highest issued` even after removing an entire requirement. Every active `### R<n>.` heading in `## Requirements` must keep at least one active scenario; when retiring all scenarios of a requirement, remove its `### R<n>.` heading, retire each scenario in `### Retired scenarios`, and keep its row in `### Highest issued`.
- Preserve the existing ID when renaming or reordering a scenario whose behavior and owning requirement do not change.
- For splits, moves across requirement owners, merges, and behavioral replacements, retire the predecessor ID(s) with the retirement revision, reason, and successor ID(s), and mint new ID(s) above the requirement's highest issued number.
- The read-only checker cannot decide semantic equivalence. Always compare behavior manually against the previous approved specification even when the checker passes, and resolve ambiguous changes with the user before transferring an existing ID.
- Any edit to an approved specification returns `Status:` to `Draft` and requires fresh approval before setting `Status:` back to `Approved <yyyy-mm-dd>`.

## Complete snapshots and change-style edits

- `scripts/check-scenario-ids.mjs` validates complete snapshots only.
- When updating an existing specification using `ADDED`, `MODIFIED`, and `REMOVED` groupings during drafting, resolve every addition, modification, and removal against the complete specification before validating.
- Never pass a partial change document as a full snapshot to `scripts/check-scenario-ids.mjs`.

## Preserving the previous approved snapshot

Before making the first edit to an approved specification, save an unmodified copy of the approved file as `previous-approved.md` inside a new private session scratch folder outside the repository. Remove that scratch copy after verified completion.

When resuming a draft or revising a specification:

1. Use the saved `previous-approved.md` scratch snapshot if it exists for this session.
2. Otherwise use an explicitly confirmed previous approved source file or a verified last approved revision from Git.
3. On hosts without file access, compare against the user-supplied approved text when available.
4. If no previous approved snapshot is available, validate the current snapshot alone and explicitly disclose the unchecked transition to the user. Never claim a validated transition without a previous approved input.

## Running the checker

From the project root, run the read-only checker in the installed skill folder (Node.js built-ins only):

```bash
node <skill-folder>/scripts/check-scenario-ids.mjs [--legacy] <current.md> [<previous.md>]
```

- Pass `--legacy` only for an unversioned legacy file (`<previous.md>` when two files are supplied, or `<current.md>` when one file is supplied). Never use `--legacy` to override `Scenario format: v1`, a known `v1` predecessor, a partial upgrade, or an unknown version.
- Two-file transition checks require exactly one `Status: Approved` header on `<previous.md>` (while `<current.md>` may be `Draft`).
- Exit `0` prints `valid transition` (complete transition against an approved previous snapshot), `unchecked transition` (single valid `v1` snapshot with no previous snapshot, or `--legacy` upgrade from an approved legacy file that uses `ADDED`/`MODIFIED`/`REMOVED` grouping headings), or `legacy` (valid unversioned legacy specification).
- Any ambiguity, unsupported version, malformed or near-miss `Scenario` heading outside fences, empty active requirement, malformed ledger, unapproved previous snapshot, or invalid transition exits nonzero and names the offending ID when available.
- When Node is unavailable, apply all of these written checks manually (format and revision headers, canonical numbering, owner match, ledger completeness, immutable retirements, monotonic high-water marks, valid successor links, and manual semantic comparison) and disclose that the script did not run.

## Legacy specifications and voluntary upgrade

- Legacy specifications without `Scenario format: v1` (including legacy files grouped with `ADDED`, `MODIFIED`, or `REMOVED` headings) stay valid on their original path with no compulsory legacy edit or upgrade.
- Upgrade a legacy specification to `Scenario format: v1` only when the user explicitly opts in.
- Voluntary legacy adoption retains all preexisting IDs (preserving each as active or retired in `## Scenario history v1` with matching high-water marks), validates the upgrade with `node <skill-folder>/scripts/check-scenario-ids.mjs --legacy <current.md> <previous.md>` (printing `valid transition` for a flat approved legacy snapshot or `unchecked transition` if the legacy file used `ADDED`/`MODIFIED`/`REMOVED` grouping headings), and keeps approval scope unchanged (requiring fresh approval for the updated specification without widening approved scope).

## Examples

### Small spec example

```markdown
# Password reset link expiry

Status: Draft
Size: small    Mode: quick    Type: feature
Source: conversation 2026-12-13
Scenario format: v1
Revision: 1

## Problem
Reset links currently stay valid for 24 hours, leaving forwarded emails usable too long.

## Goals
1. Expire every reset link 30 minutes after issue.

## Non-goals
- Admin-triggered resets are out of scope because only self-service recovery is changing.

## Users and scenarios
1. As an account holder, I want expired links rejected so old emails cannot reset my password.

## Requirements

### R1. Reset link expiry  [Must]
IF a user opens a reset link more than 30 minutes after issue, THEN the auth service SHALL reject the link and offer a fresh reset request.
#### Scenario: R1-S1 Link used within 30 minutes
- GIVEN a reset link issued 10 minutes ago
- WHEN the account holder opens the link
- THEN the reset form opens.
#### Scenario: R1-S2 Link used after 30 minutes
- GIVEN a reset link issued 31 minutes ago
- WHEN the account holder opens the link
- THEN the auth service shows the expired-link page, and the password does not change.

## Constraints and assumptions
- Idle session timeout is 30 minutes (existing auth config).

## Decisions
D1. Set reset link expiry to 30 minutes. Alternatives considered: 15 minutes (too short for slow email delivery). Decided by: user. Source: interview 2026-12-13.

## Verification
- R1: integration test for link age 10 minutes and 31 minutes, plus boundary 30 minutes.

## Scenario history v1

### Highest issued

| Requirement | Highest issued |
|---|---|
| R1 | 2 |

### Retired scenarios

| ID | Revision retired | Reason | Successor |
|---|---|---|---|

## Appendix: interview record
- 2026-12-13 Q: Expire reset links after 30 minutes? / Recommended: yes / Decision: accepted.
```

### Full spec example

```markdown
# Self-service password reset

Status: Draft
Size: full    Mode: gated    Type: feature
Source: conversation 2026-12-13
Scenario format: v1
Revision: 2

## Problem
Account holders who forget their password must contact support, creating manual delays.

## Goals
1. Let registered account holders reset passwords without support intervention.
2. Prevent account enumeration and repeated email floods.

## Non-goals
- Admin-triggered resets are excluded to avoid privileged reset paths.

## Users and scenarios
1. As an account holder, I want a single-use reset email so I can regain access safely.
2. As a security reviewer, I want unknown addresses handled identically so account existence stays private.

## Requirements

### R1. Reset request handling  [Must]
WHEN a visitor submits the reset form, the auth service SHALL return a generic confirmation and send at most three emails per address per hour.
#### Scenario: R1-S2 Unknown address stays private
- GIVEN an email address with no account
- WHEN the visitor submits the reset form
- THEN the generic confirmation appears, and no email is sent.
#### Scenario: R1-S1 Registered address receives one link
- GIVEN a registered email address under the rate limit
- WHEN the visitor submits the reset form
- THEN the generic confirmation appears and one reset email is sent.
#### Scenario: R1-S3 Rate limit exceeded
- GIVEN three reset emails were sent to the address in the past hour
- WHEN the visitor submits a fourth request
- THEN the request is throttled, and no fourth email is sent.

### R2. Session invalidation  [Must]
WHEN a password reset completes, the auth service SHALL terminate every existing session for that account.
#### Scenario: R2-S2 Active sessions terminate on reset
- GIVEN two active sessions for the account
- WHEN the password reset completes
- THEN both sessions become invalid on their next request, and old session tokens cannot authenticate.

## Constraints and assumptions
- Rate limit window is 60 minutes per normalized email address.

## Decisions
D1. Invalidate all sessions on reset. Alternatives considered: keep current device session (risks leaving compromised sessions active). Decided by: user. Source: interview 2026-12-13.

## Risks
- Email delivery delay -> show a resend button on the expired-link page.

## Verification
- R1: unit and integration tests for registered, unknown, and fourth-in-hour requests.
- R2: integration test verifying two existing sessions fail after password update.

## Scenario history v1

### Highest issued

| Requirement | Highest issued |
|---|---|
| R1 | 3 |
| R2 | 2 |

### Retired scenarios

| ID | Revision retired | Reason | Successor |
|---|---|---|---|
| R2-S1 | 2 | Replaced single-session check with multi-session invalidation | R2-S2 |

## Appendix: interview record
- 2026-12-13 Q: End all active sessions after reset? / Recommended: yes / Decision: accepted.
```
