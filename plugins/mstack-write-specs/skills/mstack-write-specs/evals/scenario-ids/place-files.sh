#!/usr/bin/env bash
set -eu

mkdir -p docs/specs

cat <<'EOF' > docs/specs/reset-rev1.md
# Password reset links

Status: Approved 2026-12-01 (approved in chat by the user)
Size: small    Mode: quick    Type: feature
Source: conversation 2026-12-01
Scenario format: v1
Revision: 1

## Problem
Users locked out of their accounts need a self-service reset path.

## Goals
1. Let account holders reset passwords without support help.

## Non-goals
- Admin-triggered resets are excluded to keep privileged paths separate.

## Users and scenarios
1. As an account holder, I want a reset link so I can regain access.

## Requirements

### R1. Reset link handling  [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link and conceal account existence.
#### Scenario: R1-S1 Send reset email
- GIVEN a registered email address
- WHEN the user submits the reset form
- THEN one reset email is sent.
#### Scenario: R1-S2 Hide unknown email
- GIVEN an unknown email address
- WHEN the user submits the reset form
- THEN the generic confirmation appears, and no email is sent.
#### Scenario: R1-S3 Legacy SMS fallback
- GIVEN an account with a verified phone number
- WHEN the user selects SMS fallback
- THEN one SMS reset code is sent.

## Constraints and assumptions
- Reset links expire after 30 minutes.

## Decisions
D1. Send reset links by email and optional SMS. Alternatives considered: email only (deferred). Decided by: user. Source: interview 2026-12-01.

## Verification
- R1: integration tests for registered email, unknown email, and SMS fallback.

## Scenario history v1

### Highest issued

| Requirement | Highest issued |
|---|---|
| R1 | 3 |

### Retired scenarios

| ID | Revision retired | Reason | Successor |
|---|---|---|---|

## Appendix: interview record
- 2026-12-01 Q: Offer reset links? / Recommended: yes / Decision: accepted.
EOF

cat <<'EOF' > docs/specs/reset-rev2.md
# Password reset links

Status: Draft
Size: small    Mode: quick    Type: feature
Source: conversation 2026-12-13
Scenario format: v1
Revision: 2

## Problem
Users locked out of their accounts need a self-service reset path without SMS risk.

## Goals
1. Let account holders reset passwords by email only with rate limiting.

## Non-goals
- Admin-triggered resets and SMS reset codes are excluded to reduce account takeover risk.

## Users and scenarios
1. As an account holder, I want an email reset link so I can regain access safely.

## Requirements

### R1. Reset link handling  [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link, conceal account existence, and throttle requests beyond three per hour.
#### Scenario: R1-S2 Conceal unknown email
- GIVEN an unknown email address
- WHEN the user submits the reset form
- THEN the generic confirmation appears, and no email is sent.
#### Scenario: R1-S1 Deliver reset link email
- GIVEN a registered email address
- WHEN the user submits the reset form
- THEN one reset email is sent.
#### Scenario: R1-S4 Rate limit reset requests
- GIVEN three reset emails were sent in the past hour
- WHEN the user submits a fourth request
- THEN the request is throttled, and no fourth email is sent.

## Constraints and assumptions
- Reset links expire after 30 minutes and rate limit is three emails per hour.

## Decisions
D1. Remove SMS fallback and enforce rate limiting. Alternatives considered: keep SMS (higher SIM-swap risk). Decided by: user. Source: interview 2026-12-13.

## Verification
- R1: integration tests for registered email, unknown email, and fourth hourly request.

## Scenario history v1

### Highest issued

| Requirement | Highest issued |
|---|---|
| R1 | 4 |

### Retired scenarios

| ID | Revision retired | Reason | Successor |
|---|---|---|---|
| R1-S3 | 2 | SMS fallback removed from scope | - |

## Appendix: interview record
- 2026-12-01 Q: Offer reset links? / Recommended: yes / Decision: accepted.
- 2026-12-13 Q: Retire SMS fallback and cap reset emails at three per hour? / Recommended: yes / Decision: accepted.
EOF
