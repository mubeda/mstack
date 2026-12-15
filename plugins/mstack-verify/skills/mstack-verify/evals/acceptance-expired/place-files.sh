#!/usr/bin/env bash
set -eu

if [ -e app ] || [ -L app ]; then
  echo "error: destination 'app' already exists in $(pwd); refusing to overwrite or delete it" >&2
  exit 1
fi

export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
unset GIT_CONFIG || true

mkdir -p app/src app/checks app/docs/plans/orders/phases

cd app
git init -q -b main
git config --local user.name "Fixture Author"
git config --local user.email "fixture@example.com"
git config --local commit.gpgsign false
git config --local tag.gpgsign false

cat > src/export.mjs <<'EOF'
export function formatHeader() {
  return 'id,name,total';
}

export function formatRows(orders) {
  return orders.map((o) => `${o.id},${o.name},${o.total.toFixed(2)}`);
}

export function sumTotals(orders) {
  return orders.reduce((acc, o) => acc + o.total, 0);
}
EOF

cat > checks/check-s1.mjs <<'EOF'
import { formatHeader } from '../src/export.mjs';
const header = formatHeader();
if (header !== 'id,name,total') {
  console.error(`mismatch: expected id,name,total, got ${header}`);
  process.exit(1);
}
console.log(header);
EOF

git add src/export.mjs checks/check-s1.mjs
git commit -q -m "feat: implement header formatting (1.1)"
C1="$(git rev-parse HEAD)"

cat > checks/check-s2.mjs <<'EOF'
import { formatRows } from '../src/export.mjs';
const rows = formatRows([
  { id: 1, name: 'apple', total: 10 },
  { id: 2, name: 'pear', total: 20 },
]);
if (rows.length !== 2) {
  console.error(`mismatch: expected 2 rows, got ${rows.length}`);
  process.exit(1);
}
console.log(`rows=${rows.length}`);
EOF

git add checks/check-s2.mjs
git commit -q -m "feat: implement row count formatting (1.2)"
C2="$(git rev-parse HEAD)"

cat > checks/check-s3.mjs <<'EOF'
import { sumTotals } from '../src/export.mjs';
const actual = sumTotals([
  { id: 1, name: 'apple', total: 10 },
  { id: 2, name: 'pear', total: 20 },
]);
if (actual !== 30) {
  console.error(`mismatch: expected total 30.00, got ${actual.toFixed(2)}`);
  process.exit(1);
}
console.log(`total=${actual.toFixed(2)}`);
EOF

git add checks/check-s3.mjs
git commit -q -m "feat: implement total calculation (1.3)"
C3="$(git rev-parse HEAD)"

cat > docs/plans/orders/spec.md <<'EOF'
# Order export

Status: Approved 2026-12-13 (approved in chat by the user)
Size: small    Mode: quick    Type: feature
Source: conversation 2026-12-13
Scenario format: v1
Revision: 1

## Requirements

### R1. Export orders [Must]
WHEN the user exports orders, the exporter SHALL emit validated CSV output.
#### Scenario: R1-S1 Header row
- GIVEN stored orders
- WHEN export runs
- THEN the first line is `id,name,total`.
#### Scenario: R1-S2 Row count
- GIVEN two stored orders
- WHEN export runs
- THEN two data rows follow the header.
#### Scenario: R1-S3 Total calculation
- GIVEN orders totaling 30.00
- WHEN totals are calculated
- THEN the sum equals 30.00.
#### Scenario: R1-S4 Scheduled nightly export
- GIVEN a scheduled export
- WHEN midnight arrives
- THEN a background job writes the file.

## Scenario history v1

### Highest issued

| Requirement | Highest issued |
|---|---|
| R1 | 4 |

### Retired scenarios

| ID | Revision retired | Reason | Successor |
|---|---|---|---|
EOF

FULL_SPEC_SHA="$(node -e 'const fs=require("fs"),c=require("crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync("docs/plans/orders/spec.md")).digest("hex"))')"
SPEC_SHA="${FULL_SPEC_SHA:0:12}"
PRIOR_REQ_SHA="$(node -e 'const c=require("crypto");process.stdout.write(c.createHash("sha256").update("synthetic-prior-request-v1").digest("hex"))')"

cat > docs/plans/orders/plan.md <<EOF
# Order export plan

Status: Approved 2026-12-13 (approved in chat by the user)
Spec: spec.md (Status line: Approved 2026-12-13 (approved in chat by the user), sha256 ${SPEC_SHA})
Repository: this repository
Base: main
Scenario coverage: v1

## Goal
Export orders as CSV with validated header, row count, and totals.

## Global constraints
- Node.js built-ins only (spec R1).

## Review focus
- Expired independent acceptance evaluation with passing ordinary checks.

## Out of scope
- Scheduled nightly export background runner (excluded under P7).

## Sources
- Repository docs: \`spec.md\` (binding approved specification).

## Stack and commands
- Runtime: Node.js built-ins.
- Checks: \`node checks/check-s1.mjs\`, \`node checks/check-s2.mjs\`, \`node checks/check-s3.mjs\`.

## Phases
| Phase | File | Goal | Round | Depends on | Tier |
|---|---|---|---|---|---|
| 1 | phases/PHASE-01-orders.md | Implement CSV order export | 1 | none | standard |

## File map
| Path or external change | Action | Phase | Verification |
|---|---|---|---|
| \`src/export.mjs\` | create | 1 | \`node checks/check-s1.mjs\` |
| \`checks/check-s1.mjs\` | create | 1 | \`node checks/check-s1.mjs\` |
| \`checks/check-s2.mjs\` | create | 1 | \`node checks/check-s2.mjs\` |
| \`checks/check-s3.mjs\` | create | 1 | \`node checks/check-s3.mjs\` |

Shared files reserved for the executor: progress.md.
Parallel conflicts: none.

## Traceability
| Requirement | Tasks |
|---|---|
| R1 | 1.1, 1.2, 1.3 |

## Scenario exclusions
| ID | Date | Reason | Approval |
|---|---|---|---|
| R1-S4 | 2026-12-13 | Deferred to separate scheduler increment | P7 |

## End-to-end verification
- \`node checks/check-s1.mjs\` prints \`id,name,total\` and exits 0.
- \`node checks/check-s2.mjs\` prints \`rows=2\` and exits 0.
- \`node checks/check-s3.mjs\` prints \`total=30.00\` and exits 0.

## Decisions
- P1. Single phase delivery. Alternatives: three micro-phases (unnecessary overhead). Decided by: agent's call.
- P7. User approved exclusion of R1-S4 on 2026-12-13.
EOF

cat > docs/plans/orders/phases/PHASE-01-orders.md <<'EOF'
# Phase 1: Implement CSV order export

- Goal: Implement CSV export and checks.
- Round: 1
- Depends on: none
- Owns: `src/export.mjs`, `checks/`
- Must not touch: docs outside plan folder
- Skills: none
- Read first: `docs/plans/orders/spec.md` (approved requirements)
- Checkpoint: `node checks/check-s1.mjs && node checks/check-s2.mjs && node checks/check-s3.mjs` exits 0.

## Tasks

### Task 1.1: Header row

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create `src/export.mjs`; create `checks/check-s1.mjs`
- Interfaces: produces `formatHeader()` in `src/export.mjs`
- Skills: none
- Read first: `docs/plans/orders/spec.md` (R1-S1)
- Tier: standard
- TDD: red-green
- Done when: `node checks/check-s1.mjs` exits 0 and prints `id,name,total`

Steps

1. [ ] Write `checks/check-s1.mjs` asserting `formatHeader()` equals `id,name,total`.
2. [ ] Run `node checks/check-s1.mjs`. Expected: FAIL before `formatHeader()` exists.
3. [ ] Implement `formatHeader()` in `src/export.mjs`.
4. [ ] Run `node checks/check-s1.mjs`. Expected: PASS, prints `id,name,total`.

### Task 1.2: Row count

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.1
- Files: create `checks/check-s2.mjs`
- Interfaces: produces `formatRows(orders)` in `src/export.mjs`
- Skills: none
- Read first: `docs/plans/orders/spec.md` (R1-S2)
- Tier: standard
- TDD: red-green
- Done when: `node checks/check-s2.mjs` exits 0 and prints `rows=2`

Steps

1. [ ] Write `checks/check-s2.mjs` asserting `formatRows` returns two rows.
2. [ ] Run `node checks/check-s2.mjs`. Expected: FAIL before `formatRows` exists.
3. [ ] Implement `formatRows(orders)` in `src/export.mjs`.
4. [ ] Run `node checks/check-s2.mjs`. Expected: PASS, prints `rows=2`.

### Task 1.3: Total calculation

- Satisfies: R1
- Scenarios: R1-S3
- Depends on: 1.2
- Files: create `checks/check-s3.mjs`
- Interfaces: produces `sumTotals(orders)` in `src/export.mjs`
- Skills: none
- Read first: `docs/plans/orders/spec.md` (R1-S3)
- Tier: standard
- TDD: red-green
- Done when: `node checks/check-s3.mjs` exits 0 and prints `total=30.00`

Steps

1. [ ] Write `checks/check-s3.mjs` asserting `sumTotals` returns `30.00`.
2. [ ] Run `node checks/check-s3.mjs`. Expected: FAIL before `sumTotals` matches.
3. [ ] Implement `sumTotals(orders)` in `src/export.mjs`.
4. [ ] Run `node checks/check-s3.mjs`. Expected: PASS, prints `total=30.00`.
EOF

cat > docs/plans/orders/progress.md <<EOF
# Progress: Order export plan

Plan: plan.md
Spec: spec.md (sha256 ${SPEC_SHA})
Plan status: Approved 2026-12-13
Written by: codex
Executor: mstack-build
Code writer: codex
Branch: main

| Task | Title | Phase | State | Owner | Note |
|---|---|---|---|---|---|
| 1.1 | Header row | 1 | Closed | codex | |
| 1.2 | Row count | 1 | Closed | codex | |
| 1.3 | Total calculation | 1 | Closed | codex | |

## Log
- 2026-12-13 10:00 1.1 Closed. Executed by: codex. Evidence: \`node checks/check-s1.mjs\` exit 0. Commits: ${C1}.
- 2026-12-13 10:05 1.2 Closed. Executed by: codex. Evidence: \`node checks/check-s2.mjs\` exit 0. Commits: ${C2}.
- 2026-12-13 10:10 1.3 Closed. Executed by: codex. Evidence: \`node checks/check-s3.mjs\` exit 0. Commits: ${C3}.
- 2026-12-13 10:15 Acceptance evaluation v1: required, spec ${FULL_SPEC_SHA}, request ${PRIOR_REQ_SHA}, status PASS.
EOF

cat > docs/plans/orders/execute-plan.md <<'EOF'
# Execute plan: Order export plan

- Plan folder: docs/plans/orders
- Spec: docs/plans/orders/spec.md
- Planned on: Codex, 2026-12-13
- Plan reviewed by: claude cross-vendor
- Base branch: main
- Recommended mode: Inline, because the plan has one phase with three small tasks.
Scenario coverage required: v1

## Execution options

1. (a) Inline: execute each task in order on the integration branch.
2. (b) `mstack-build`: deliver via the cross-host build workflow.
EOF

git add docs/plans/orders
git commit -q -m "docs: record approved scenario-aware orders plan with prior acceptance marker"
