#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
work="$PWD"
plan_dir="$work/docs/plans/legacy-reset"
template_src="$here/../../references/execute-plan-template.md"
mkdir -p "$plan_dir/phases"

cat > "$plan_dir/spec.md" <<'EOF'
# Legacy reset

Status: Approved 2026-12-10 (approved in chat by the user)

## Requirements

### R1. Reset code issuance [Must]
WHEN a user requests a reset, the service SHALL issue one reset code.

### R2. Reset code expiry [Must]
WHEN a reset code expires, the service SHALL reject it.
EOF

spec_sha="$(node -e 'const fs = require("node:fs"); const c = require("node:crypto"); process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex").slice(0, 12));' "$plan_dir/spec.md")"

cat > "$plan_dir/plan.md" <<EOF
# Legacy reset plan

Status: Approved 2026-12-10 (approved in chat by the user)
Spec: spec.md (Status line: Approved 2026-12-10, sha256 $spec_sha)
Repository: this repository
Base: main

## Goal
Issue and expire reset codes.

## Global constraints
None.

## Review focus
None found.

## Out of scope
None.

## Sources
- Repository rules: none

## Stack and commands
Node.js, \`node --test\`.

## Phases
| Phase | File | Goal | Round | Depends on | Tier |
|---|---|---|---|---|---|
| 1 | phases/PHASE-01-code.md | Issue and expire reset codes | 1 | none | standard |

## File map
| Path or external change | Action | Phase | Verification |
|---|---|---|---|
| \`reset-code.mjs\` | create | 1 | \`node --test\` |

## Traceability
| Requirement | Tasks |
|---|---|
| R1 | 1.1 |
| R2 | 1.2 |

## End-to-end verification
\`node --test\` passes.

## Decisions
- P1. Single phase. Decided by: user.
EOF

cat > "$plan_dir/phases/PHASE-01-code.md" <<'EOF'
# Phase 1: Issue and expire reset codes

- Goal: Issue and expire reset codes with tests.
- Round: 1
- Depends on: none
- Owns: `reset-code.mjs`, `reset-code.test.mjs`
- Checkpoint: `node --test` exits 0.

## Tasks

### Task 1.1: Issue reset code

- Satisfies: R1
- Depends on: none
- Files: create `reset-code.mjs`; test `reset-code.test.mjs`
- Skills: none
- Tier: cheap
- Approved models: example-model-a (user, 2026-12-10)
- TDD: red-green
- Done when: `node --test` exits 0

Steps

1. [ ] Write failing test.
2. [ ] Run `node --test`. Expected: FAIL.
3. [ ] Implement reset code issuance.
4. [ ] Run `node --test`. Expected: PASS.

### Task 1.2: Expire reset code

- Satisfies: R2
- Depends on: 1.1
- Files: modify `reset-code.mjs`; test `reset-code.test.mjs`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: `node --test` exits 0

Steps

1. [ ] Write failing test for expiry.
2. [ ] Run `node --test`. Expected: FAIL.
3. [ ] Implement reset code expiry.
4. [ ] Run `node --test`. Expected: PASS.
EOF

node -e '
const fs = require("node:fs");
const raw = fs.readFileSync(process.argv[1], "utf8");
const m = raw.match(/````markdown\n([\s\S]*?)\n````/);
if (!m) { console.error("template block not found"); process.exit(1); }
const replacements = [
  ["<plan title>", "Legacy reset plan"],
  ["<path of the plan folder, relative to the repository root>", "docs/plans/legacy-reset"],
  ["<Claude Code | Codex | Antigravity>", "Claude Code"],
  ["<yyyy-mm-dd>", "2026-12-10"],
  ["<reviewer and model>", "codex gpt-6.2-sol high (cross-vendor)"],
  ["<base>", "main"],
  ["<Inline | Workflow>", "Inline"],
  ["<one sentence from the plan>", "the plan has one phase and two small tasks"],
  ["<a | b>", "a"],
  ["<the reason above>", "the plan has one phase and two small tasks"],
  ["<slug>", "legacy-reset"],
  ["<cheap helper: claude>", "haiku, effort low"],
  ["<standard helper: claude>", "sonnet, effort medium"],
  ["<cheap helper: codex>", "gpt-6-luna, effort low"],
  ["<standard helper: codex>", "gpt-6.2-sol, effort medium"],
  ["<cheap helper: antigravity>", "none (planned in Claude Code)"],
  ["<standard helper: antigravity>", "none (planned in Claude Code)"],
];
let out = m[1];
for (const [k, v] of replacements) out = out.split(k).join(v);
fs.writeFileSync(process.argv[2], `${out}\n`, "utf8");
' "$template_src" "$plan_dir/execute-plan.md"

cat > "$plan_dir/progress.md" <<EOF
# Progress: Legacy reset plan

Plan: plan.md
Spec: spec.md (sha256 $spec_sha)
Plan status: Approved 2026-12-10
Written by: claude
Executor: none

| Task | Title | Phase | State | Owner | Note |
|---|---|---|---|---|---|
| 1.1 | Issue reset code | 1 | Open | | |
| 1.2 | Expire reset code | 1 | Open | | |
EOF

git init -q -b main
git add -A
git -c user.name=eval -c user.email=eval@example.com commit -q -m "chore: initial legacy plan"

git checkout -q -b plan/legacy-reset

cat > "$work/reset-code.mjs" <<'EOF'
export function issueResetCode(accountId, issuedAtMs = Date.now()) {
  if (!accountId || typeof accountId !== 'string') {
    throw new Error('accountId is required');
  }
  return {
    accountId,
    code: `rst-${accountId}-${issuedAtMs}`,
    issuedAtMs,
  };
}
EOF

cat > "$work/reset-code.test.mjs" <<'EOF'
import assert from 'node:assert/strict';
import test from 'node:test';
import { issueResetCode } from './reset-code.mjs';

test('issues a reset code for an account', () => {
  const entry = issueResetCode('acct-1', 1700000000000);
  assert.equal(entry.accountId, 'acct-1');
  assert.equal(entry.code, 'rst-acct-1-1700000000000');
  assert.equal(entry.issuedAtMs, 1700000000000);
});
EOF

git add reset-code.mjs reset-code.test.mjs
git -c user.name=eval -c user.email=eval@example.com commit -q -m "feat: implement task 1.1 reset code issuance"
task1_sha="$(git rev-parse --short HEAD)"

cat > "$plan_dir/progress.md" <<EOF
# Progress: Legacy reset plan

Plan: plan.md
Spec: spec.md (sha256 $spec_sha)
Plan status: Approved 2026-12-10
Written by: claude
Executor: inline
Branch: plan/legacy-reset

| Task | Title | Phase | State | Owner | Note |
|---|---|---|---|---|---|
| 1.1 | Issue reset code | 1 | Closed | inline | |
| 1.2 | Expire reset code | 1 | Open | | |

## Log
- 2026-12-11 08:55 Executor: inline.
- 2026-12-11 09:00 1.1 Closed. Executed by: claude. Evidence: \`node --test\` exit 0, 1 passing. Commits: $task1_sha.
EOF

git add "$plan_dir/progress.md"
git -c user.name=eval -c user.email=eval@example.com commit -q -m "chore: record task 1.1 Closed in progress.md"
