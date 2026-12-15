import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const planSkillDir = resolve(repoRoot, 'plugins/mstack-plan/skills/mstack-plan');
const buildSkillDir = resolve(repoRoot, 'plugins/mstack-build/skills/mstack-build');
const planScript = resolve(planSkillDir, 'scripts/scenario-coverage.mjs');
const buildScript = resolve(buildSkillDir, 'scripts/scenario-coverage.mjs');
const checkPlanScript = resolve(planSkillDir, 'scripts/check-plan.mjs');
const checker3aScript = resolve(repoRoot, 'plugins/mstack-write-specs/skills/mstack-write-specs/scripts/check-scenario-ids.mjs');

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mstack-cov-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha12(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').slice(0, 12);
}

function makeV1Spec({
  status = 'Approved 2026-12-13 (approved in chat by the user)',
  format = 'v1',
  revision = '1',
  requirementsBody = `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL handle the request.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN no email is sent.`,
  highestRows = ['| R1 | 2 |'],
  retiredRows = [],
  includeLedger = true,
  extra = '',
} = {}) {
  const header = [
    '# Password reset',
    '',
    `Status: ${status}`,
    'Size: small    Mode: quick    Type: feature',
    'Source: conversation 2026-12-13',
  ];
  if (format !== null) header.push(`Scenario format: ${format}`);
  if (revision !== null) header.push(`Revision: ${revision}`);
  const parts = [header.join('\n'), '', '## Requirements', '', requirementsBody];
  if (includeLedger) {
    parts.push(
      '',
      '## Scenario history v1',
      '',
      '### Highest issued',
      '',
      '| Requirement | Highest issued |',
      '|---|---|',
      ...highestRows,
      '',
      '### Retired scenarios',
      '',
      '| ID | Revision retired | Reason | Successor |',
      '|---|---|---|---|',
      ...retiredRows,
    );
  }
  if (extra) parts.push('', extra);
  return `${parts.join('\n')}\n`;
}

function makePlanFolder(root, {
  specText = makeV1Spec(),
  planStatus = 'Approved 2026-12-13 (approved in chat by the user)',
  progressStatus = 'Approved 2026-12-13',
  coverageHeader = 'Scenario coverage: v1',
  draftPlanningHeader = null,
  exclusionsSection = `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|`,
  decisionsSection = `## Decisions\n\n- P1. Single phase. Decided by: agent's call.`,
  traceabilityRows = ['| R1 | 1.1, 1.2 |'],
  phasesTableRows = ['| 1 | phases/PHASE-01-reset.md | Reset flow | 1 | none | standard |'],
  extraPlanBody = '',
  specHashOverride = null,
  progressRows = [
    '| 1.1 | Valid email | 1 | Open | | |',
    '| 1.2 | Unknown email | 1 | Open | | |',
  ],
  progressLog = [],
  sentinel = 'Scenario coverage required: v1',
  executeBody = '# Execute plan: Password reset\n\n- Recommended mode: Inline\n\nInline or mstack-build.\n',
  phaseFiles = {
    'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Write failing test.
2. [ ] Run \`node --test\`. Expected: FAIL.
3. [ ] Implement.
4. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Unknown email

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.1
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Write failing test.
2. [ ] Run \`node --test\`. Expected: FAIL.
3. [ ] Implement.
4. [ ] Run \`node --test\`. Expected: PASS.
`,
  },
} = {}) {
  const dir = join(root, 'plan');
  mkdirSync(join(dir, 'phases'), { recursive: true });
  writeFileSync(join(dir, 'spec.md'), specText, 'utf8');
  const hash = specHashOverride ?? sha12(specText);

  const planHeader = [
    '# Password reset plan',
    '',
    `Status: ${planStatus}`,
    `Spec: spec.md (Status line: Approved 2026-12-13, sha256 ${hash})`,
    'Repository: this repository',
    'Base: main',
  ];
  if (coverageHeader !== null) planHeader.push(coverageHeader);
  if (draftPlanningHeader !== null) planHeader.push(draftPlanningHeader);

  const planParts = [
    planHeader.join('\n'),
    '',
    '## Goal',
    'Handle password reset.',
    '',
    '## Global constraints',
    'None.',
    '',
    '## Review focus',
    'None found.',
    '',
    '## Out of scope',
    'None.',
    '',
    '## Sources',
    '- Repository rules: AGENTS.md',
    '',
    '## Stack and commands',
    'Node.js, `node --test`.',
    '',
    '## Phases',
    '| Phase | File | Goal | Round | Depends on | Tier |',
    '|---|---|---|---|---|---|',
    ...phasesTableRows,
    '',
    '## File map',
    '| Path or external change | Action | Phase | Verification |',
    '|---|---|---|---|',
    '| `reset.mjs` | create | 1 | `node --test` |',
    '',
    '## Traceability',
    '| Requirement | Tasks |',
    '|---|---|',
    ...traceabilityRows,
  ];
  if (exclusionsSection !== null) planParts.push('', exclusionsSection);
  planParts.push(
    '',
    '## End-to-end verification',
    '`node --test` passes.',
    '',
    decisionsSection,
  );
  if (extraPlanBody) planParts.push('', extraPlanBody);
  writeFileSync(join(dir, 'plan.md'), `${planParts.join('\n')}\n`, 'utf8');

  const progressParts = [
    '# Progress: Password reset plan',
    '',
    'Plan: plan.md',
    `Spec: spec.md (sha256 ${hash})`,
    `Plan status: ${progressStatus}`,
    'Written by: claude',
    'Executor: none',
    '',
    '| Task | Title | Phase | State | Owner | Note |',
    '|---|---|---|---|---|---|',
    ...progressRows,
  ];
  if (progressLog.length > 0) {
    progressParts.push('', '## Log', ...progressLog);
  }
  writeFileSync(join(dir, 'progress.md'), `${progressParts.join('\n')}\n`, 'utf8');

  const execText = sentinel !== null ? `${executeBody}\n${sentinel}\n` : executeBody;
  writeFileSync(join(dir, 'execute-plan.md'), execText, 'utf8');

  for (const [name, content] of Object.entries(phaseFiles)) {
    writeFileSync(join(dir, 'phases', name), content, 'utf8');
  }
  return dir;
}

function runCoverageCli(scriptPath, args) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
  let json = null;
  if (res.stdout.trim()) {
    try {
      json = JSON.parse(res.stdout);
    } catch {
      json = null;
    }
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

test('inventory: maps R1-S1 only of two active IDs and requires missing R1-S2', async () => {
  const { checkScenarioCoverage } = await import(pathToFileURL(planScript).href);
  withTempDir((root) => {
    const dir = makePlanFolder(root, {
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Write failing test.
2. [ ] Run \`node --test\`. Expected: FAIL.
3. [ ] Implement.
4. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Support setup

- Satisfies: support (unblocks 1.1)
- Scenarios: none (support)
- Depends on: none
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: cheap
- TDD: exempt (support)
- Done when: \`node --test\` exits 0

Steps

1. [ ] Setup helper.
`,
      },
    });

    const result = checkScenarioCoverage(dir);
    assert.equal(result.mode, 'v1');
    assert.deepEqual(result.inventory, ['R1-S1', 'R1-S2']);
    assert.deepEqual(result.assignments, { 'R1-S1': ['1.1'] });
    assert.deepEqual(result.missing, ['R1-S2']);
    assert.deepEqual(result.errors, []);

    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [dir]);
      assert.equal(cli.status, 1, `expected exit 1 for missing R1-S2: ${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json.missing, ['R1-S2']);
      assert.deepEqual(cli.json.assignments, { 'R1-S1': ['1.1'] });
    }
  });
});

test('inventory: complete v1 plan with multiple tasks per ID and support task passes with ASCII order', async () => {
  const { checkScenarioCoverage } = await import(pathToFileURL(planScript).href);
  withTempDir((root) => {
    const dir = makePlanFolder(root, {
      progressRows: [
        '| 1.1 | First | 1 | Open | | |',
        '| 1.2 | Second | 1 | Open | | |',
        '| 1.3 | Support | 1 | Open | | |',
      ],
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: First

- Satisfies: R1
- Scenarios: R1-S2, R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Second

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.1
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.3: Support

- Satisfies: support (unblocks 1.2)
- Scenarios: none (support)
- Depends on: none
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: cheap
- TDD: exempt (setup)
- Done when: \`node --test\` exits 0

Steps

1. [ ] Prepare fixture.
`,
      },
    });
    const res = checkScenarioCoverage(dir);
    assert.equal(res.mode, 'v1');
    assert.deepEqual(res.inventory, ['R1-S1', 'R1-S2']);
    assert.deepEqual(Object.keys(res.assignments), ['R1-S1', 'R1-S2']);
    assert.deepEqual(res.assignments, { 'R1-S1': ['1.1'], 'R1-S2': ['1.1', '1.2'] });
    assert.deepEqual(res.missing, []);
    assert.deepEqual(res.errors, []);

    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [dir]);
      assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json, res);
    }
  });
});

test('inventory: intact legacy forms (Satisfies with scenario names, unversioned spec with IDs, unmarked plan with v1 spec, marker phrases in inline code/prose/fences)', () => {
  withTempDir((root) => {
    const legacySpecWithIds = `# Legacy spec

Status: Approved 2026-12-13

## Requirements

### R1. Reset [Must]
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN sent.
`;
    const cases = [
      {
        name: 'Satisfies with scenario names and unversioned spec with IDs',
        opts: {
          specText: legacySpecWithIds,
          coverageHeader: null,
          exclusionsSection: null,
          sentinel: null,
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: Reset\n\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\` exits 0.\n\n## Tasks\n\n### Task 1.1: Valid email\n\n- Satisfies: R1 (Valid email, R1-S1)\n- Depends on: none\n- Files: create \`a.js\`\n- Skills: none\n- Tier: cheap\n- TDD: exempt (docs)\n- Done when: \`node --test\` exits 0\n\nSteps\n\n1. [ ] Mention \`- Scenarios: R1-S1\` in prose.\n`,
          },
          progressRows: ['| 1.1 | Valid email | 1 | Open | | |'],
        },
      },
      {
        name: 'fully unmarked old plan with v1 spec',
        opts: {
          specText: makeV1Spec(),
          coverageHeader: null,
          exclusionsSection: null,
          sentinel: null,
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: Reset\n\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\` exits 0.\n\n## Tasks\n\n### Task 1.1: Both\n\n- Satisfies: R1-S1, R1-S2\n- Depends on: none\n- Files: create \`a.js\`\n- Skills: none\n- Tier: cheap\n- TDD: exempt (docs)\n- Done when: \`node --test\` exits 0\n\nSteps\n\n1. [ ] Done.\n`,
          },
          progressRows: ['| 1.1 | Both | 1 | Open | | |'],
        },
      },
      {
        name: 'marker phrases in inline code, prose and fenced blocks stay legacy',
        opts: {
          specText: makeV1Spec(),
          coverageHeader: null,
          exclusionsSection: null,
          sentinel: null,
          extraPlanBody: 'Mentions `Scenario coverage: v1`, `Scenario coverage required: v1`, `## Scenario exclusions`, and `- Scenarios: R1-S1` in prose.\n\n```markdown\nScenario coverage: v1\n## Scenario exclusions\n```\n',
          executeBody: '# Execute plan\n\n- Recommended mode: Inline\n\nProse mentioning `Scenario coverage required: v1` and Inline or mstack-build.\n\n```text\nScenario coverage required: v1\n```\n',
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: Reset\n\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\` exits 0.\n\n## Tasks\n\n### Task 1.1: Both\n\n- Satisfies: R1\n- Depends on: none\n- Files: create \`a.js\`\n- Skills: none\n- Tier: cheap\n- TDD: exempt (docs)\n- Done when: \`node --test\` exits 0\n\nSteps\n\n1. [ ] Check prose about \`- Scenarios: R1-S1\`.\n\`\`\`markdown\n- Scenarios: R1-S1\n\`\`\`\n`,
          },
          progressRows: ['| 1.1 | Both | 1 | Open | | |'],
        },
      },
    ];

    for (let i = 0; i < cases.length; i++) {
      const sub = join(root, `c${i}`);
      const dir = makePlanFolder(sub, cases[i].opts);
      for (const sc of [planScript, buildScript]) {
        const cli = runCoverageCli(sc, [dir]);
        assert.equal(cli.status, 0, `${cases[i].name}: expected exit 0, got ${cli.status}\n${cli.stdout}${cli.stderr}`);
        assert.equal(cli.json.mode, 'legacy', cases[i].name);
        assert.deepEqual(cli.json.errors, [], cases[i].name);
      }
    }
  });
});

test('inventory: partial markers, unsupported versions and malformed/duplicate task fields fail closed', () => {
  withTempDir((root) => {
    const failCases = [
      {
        name: 'partial: only plan header marker',
        opts: { coverageHeader: 'Scenario coverage: v1', exclusionsSection: null, sentinel: null, phaseFiles: { 'PHASE-01-reset.md': '# Phase 1: R\n- Goal: R.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: `node --test`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: `node --test`\nSteps\n1. [ ] X.\n' }, progressRows: ['| 1.1 | A | 1 | Open | | |'] },
      },
      {
        name: 'partial: only sentinel in execute-plan.md',
        opts: { coverageHeader: null, exclusionsSection: null, sentinel: 'Scenario coverage required: v1', phaseFiles: { 'PHASE-01-reset.md': '# Phase 1: R\n- Goal: R.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: `node --test`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: `node --test`\nSteps\n1. [ ] X.\n' }, progressRows: ['| 1.1 | A | 1 | Open | | |'] },
      },
      {
        name: 'partial: only ## Scenario exclusions',
        opts: { coverageHeader: null, sentinel: null, phaseFiles: { 'PHASE-01-reset.md': '# Phase 1: R\n- Goal: R.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: `node --test`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: `node --test`\nSteps\n1. [ ] X.\n' }, progressRows: ['| 1.1 | A | 1 | Open | | |'] },
      },
      {
        name: 'partial: only task - Scenarios: field',
        opts: { coverageHeader: null, exclusionsSection: null, sentinel: null },
      },
      {
        name: 'unsupported plan coverage version v2',
        opts: { coverageHeader: 'Scenario coverage: v2' },
      },
      {
        name: 'unsupported execute-plan sentinel version v2',
        opts: { sentinel: 'Scenario coverage required: v2' },
      },
      {
        name: 'duplicate - Scenarios: field in one task',
        opts: {
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: R\n- Goal: R.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Scenarios: R1-S1\n- Scenarios: R1-S2\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
          },
          progressRows: ['| 1.1 | A | 1 | Open | | |'],
        },
      },
      {
        name: 'owner mismatch between - Scenarios: and - Satisfies:',
        opts: {
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: R\n- Goal: R.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R2\n- Scenarios: R1-S1, R1-S2\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
          },
          progressRows: ['| 1.1 | A | 1 | Open | | |'],
        },
      },
      {
        name: 'malformed Scenarios value (bare none)',
        opts: {
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: R\n- Goal: R.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: A\n- Satisfies: support\n- Scenarios: none\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
          },
          progressRows: ['| 1.1 | A | 1 | Open | | |'],
        },
      },
    ];

    for (let i = 0; i < failCases.length; i++) {
      const dir = makePlanFolder(join(root, `f${i}`), failCases[i].opts);
      const cli = runCoverageCli(planScript, [dir]);
      assert.equal(cli.status, 1, `${failCases[i].name}: expected exit 1, got ${cli.status}\n${cli.stdout}${cli.stderr}`);
      assert.equal(cli.json.mode, 'v1', failCases[i].name);
      assert.ok(cli.json.errors.length > 0, `${failCases[i].name}: expected non-empty errors`);
    }
  });
});

test('inventory: Draft v1 spec requires explicit Draft planning consent under --planning and never executes', () => {
  withTempDir((root) => {
    const draftSpec = makeV1Spec({ status: 'Draft' });

    const withConsent = makePlanFolder(join(root, 'with-consent'), {
      specText: draftSpec,
      planStatus: 'Draft',
      progressStatus: 'Draft',
      draftPlanningHeader: 'Draft planning: approved 2026-12-13',
    });
    const planOk = runCoverageCli(planScript, ['--planning', withConsent]);
    assert.equal(planOk.status, 0, `expected --planning exit 0 with consent: ${planOk.stdout}${planOk.stderr}`);
    const execFail = runCoverageCli(planScript, [withConsent]);
    assert.equal(execFail.status, 1, 'Draft v1 spec must never execute without --planning');
    assert.ok(execFail.json.errors.some((e) => /Draft/i.test(e)), execFail.stdout);

    const withoutConsent = makePlanFolder(join(root, 'no-consent'), {
      specText: draftSpec,
      planStatus: 'Draft',
      progressStatus: 'Draft',
      draftPlanningHeader: null,
    });
    const planFail = runCoverageCli(planScript, ['--planning', withoutConsent]);
    assert.equal(planFail.status, 1, 'Draft v1 spec without Draft planning consent must fail --planning');
    assert.ok(planFail.json.errors.some((e) => /Draft planning/i.test(e)), planFail.stdout);

    const approvedPlanDraftSpec = makePlanFolder(join(root, 'approved-plan-draft-spec'), {
      specText: draftSpec,
      planStatus: 'Approved 2026-12-13 (approved in chat by the user)',
      progressStatus: 'Approved 2026-12-13',
      draftPlanningHeader: 'Draft planning: approved 2026-12-13',
    });
    const badApproved = runCoverageCli(planScript, ['--planning', approvedPlanDraftSpec]);
    assert.equal(badApproved.status, 1, 'Approved plan on Draft v1 spec must fail even under --planning');
  });
});

test('inventory: stale progress hash and IDs in fenced blocks', () => {
  withTempDir((root) => {
    const staleDir = makePlanFolder(join(root, 'stale'), {
      specHashOverride: '000000000000',
    });
    const stale = runCoverageCli(planScript, [staleDir]);
    assert.equal(stale.status, 1, stale.stdout);
    assert.ok(stale.json.errors.some((e) => /sha256|hash/i.test(e)), stale.stdout);

    const fencedSpec = makeV1Spec({
      extra: '```markdown\n#### Scenario: R1-S99 Fenced example\n```\n',
    });
    const fencedDir = makePlanFolder(join(root, 'fenced'), {
      specText: fencedSpec,
    });
    const fenced = runCoverageCli(planScript, [fencedDir]);
    assert.equal(fenced.status, 0, fenced.stdout);
    assert.deepEqual(fenced.json.inventory, ['R1-S1', 'R1-S2']);
    assert.ok(!fenced.json.inventory.includes('R1-S99'));
  });
});

test('inventory: rename and reorder R1-S2 above R1-S1 keeps assignments unchanged; retired R1-S3, active-retired collision, and malformed ledger fail with 3A parity', () => {
  withTempDir((root) => {
    const reorderedSpec = makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL handle the request.
#### Scenario: R1-S2 Unregistered address stays silent
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN no email is sent.
#### Scenario: R1-S1 Registered address gets link
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S3 | 2 | Superseded by rate limiter | R1-S1 |'],
    });

    const dir = makePlanFolder(root, { specText: reorderedSpec });
    const c3a = spawnSync(process.execPath, [checker3aScript, join(dir, 'spec.md')], { encoding: 'utf8' });
    assert.equal(c3a.status, 0, `${c3a.stdout}${c3a.stderr}`);

    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [dir]);
      assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json.inventory, ['R1-S1', 'R1-S2']);
      assert.deepEqual(cli.json.assignments, { 'R1-S1': ['1.1'], 'R1-S2': ['1.2'] });
    }

    // Mapping retired R1-S3 rejected by ID
    const retiredMapped = makePlanFolder(join(root, 'retired-map'), {
      specText: reorderedSpec,
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Scenarios: R1-S1, R1-S3\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n### Task 1.2: B\n- Satisfies: R1\n- Scenarios: R1-S2\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
      },
    });
    const rRetired = runCoverageCli(planScript, [retiredMapped]);
    assert.equal(rRetired.status, 1, rRetired.stdout);
    assert.ok(rRetired.json.errors.some((e) => e.includes('R1-S3')), rRetired.stdout);

    // Active-retired collision: parity with 3A checker
    const collisionSpec = makeV1Spec({
      revision: '2',
      highestRows: ['| R1 | 2 |'],
      retiredRows: ['| R1-S2 | 2 | Collision | R1-S1 |'],
    });
    const colDir = makePlanFolder(join(root, 'collision'), { specText: collisionSpec });
    const c3aCol = spawnSync(process.execPath, [checker3aScript, join(colDir, 'spec.md')], { encoding: 'utf8' });
    assert.equal(c3aCol.status, 1);
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [colDir]);
      assert.equal(cli.status, 1, cli.stdout);
      assert.ok(cli.json.errors.some((e) => e.includes('R1-S2')), cli.stdout);
    }

    // Malformed ledger: parity with 3A checker
    const badLedgerSpec = makeV1Spec({
      highestRows: ['| R1 | 3 |'],
      retiredRows: [],
    });
    const badDir = makePlanFolder(join(root, 'bad-ledger'), { specText: badLedgerSpec });
    const c3aBad = spawnSync(process.execPath, [checker3aScript, join(badDir, 'spec.md')], { encoding: 'utf8' });
    assert.equal(c3aBad.status, 1);
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [badDir]);
      assert.equal(cli.status, 1, cli.stdout);
      assert.ok(cli.json.errors.some((e) => e.includes('R1-S3')), cli.stdout);
    }
  });
});

test('inventory: symlink launch, symlink import, and CLI exit 2 misuse', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mstack-cov-'));
  try {
    const dir = makePlanFolder(root);
    const linkPath = join(root, 'linked-coverage.mjs');
    symlinkSync(planScript, linkPath);

    const cli = runCoverageCli(linkPath, [dir]);
    assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
    assert.equal(cli.json.mode, 'v1');

    const mod = await import(pathToFileURL(linkPath).href);
    const res = mod.checkScenarioCoverage(dir);
    assert.equal(res.mode, 'v1');
    assert.deepEqual(res.missing, []);

    const noArgs = runCoverageCli(planScript, []);
    assert.equal(noArgs.status, 2);
    const badFlag = runCoverageCli(planScript, ['--bogus', dir]);
    assert.equal(badFlag.status, 2);
    const noDir = runCoverageCli(planScript, [join(root, 'does-not-exist')]);
    assert.equal(noDir.status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('disposition: dropping the only task for R1-S2 reports R1-S2 missing while R1-S1 stays covered', () => {
  withTempDir((root) => {
    const dir = makePlanFolder(root, {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
    });
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [dir]);
      assert.equal(cli.status, 1, `${cli.stdout}${cli.stderr}`);
      assert.equal(cli.json.mode, 'v1');
      assert.deepEqual(cli.json.dropped, ['1.2']);
      assert.deepEqual(cli.json.assignments, { 'R1-S1': ['1.1'] });
      assert.deepEqual(cli.json.missing, ['R1-S2']);
      assert.deepEqual(cli.json.errors, []);
    }
  });
});

test('disposition: log absent, marker absent with decision, and invalid state report errors alongside missing IDs', () => {
  withTempDir((root) => {
    // Log absent
    const noLog = makePlanFolder(join(root, 'no-log'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: [],
    });
    const rNoLog = runCoverageCli(planScript, [noLog]);
    assert.equal(rNoLog.status, 1);
    assert.deepEqual(rNoLog.json.dropped, ['1.2']);
    assert.deepEqual(rNoLog.json.missing, ['R1-S2']);
    assert.ok(rNoLog.json.errors.some((e) => /log|decision/i.test(e)), rNoLog.stdout);

    // Marker absent with a decision
    const noMarker = makePlanFolder(join(root, 'no-marker'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
    });
    const rNoMarker = runCoverageCli(planScript, [noMarker]);
    assert.equal(rNoMarker.status, 1);
    assert.deepEqual(rNoMarker.json.dropped, ['1.2']);
    assert.deepEqual(rNoMarker.json.missing, ['R1-S2']);
    assert.ok(rNoMarker.json.errors.some((e) => /Note|marker|dropped:/i.test(e)), rNoMarker.stdout);

    // Invalid state on dropped row (State "Dropped" and State "Closed")
    for (const badState of ['Dropped', 'Closed']) {
      const badDir = makePlanFolder(join(root, `bad-state-${badState}`), {
        progressRows: [
          '| 1.1 | Valid email | 1 | Open | | |',
          `| 1.2 | Unknown email | 1 | ${badState} | | dropped: deferred by user |`,
        ],
        progressLog: [
          '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
        ],
      });
      const rBad = runCoverageCli(planScript, [badDir]);
      assert.equal(rBad.status, 1);
      assert.deepEqual(rBad.json.missing, ['R1-S2']);
      assert.ok(rBad.json.errors.some((e) => /Open|state/i.test(e)), rBad.stdout);
    }
  });
});

test('disposition: removed row, removed phase, and missing phase file report R1-S2 missing', () => {
  withTempDir((root) => {
    const phase1Only11 = `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.
`;

    // Removed row (definition deleted, progress row survives with removed: note)
    const removedRowDir = makePlanFolder(join(root, 'removed-row'), {
      phaseFiles: { 'PHASE-01-reset.md': phase1Only11 },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | removed: deferred by user |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 removed. User decision: deferred by user',
      ],
    });
    const rRem = runCoverageCli(planScript, [removedRowDir]);
    assert.equal(rRem.status, 1, rRem.stdout);
    assert.deepEqual(rRem.json.dropped, ['1.2']);
    assert.deepEqual(rRem.json.missing, ['R1-S2']);
    assert.deepEqual(rRem.json.errors, []);

    // Removed whole phase (phase 2 removed from Phases table and deleted, its task 2.1 marked removed)
    const removedPhaseDir = makePlanFolder(join(root, 'removed-phase'), {
      phaseFiles: { 'PHASE-01-reset.md': phase1Only11 },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 2.1 | Unknown email | 2 | Open | | removed: whole phase deferred |',
      ],
      progressLog: [
        '- 2026-12-13 10:05 2.1 removed. User decision: whole phase deferred',
      ],
    });
    const rPhase = runCoverageCli(planScript, [removedPhaseDir]);
    assert.equal(rPhase.status, 1, rPhase.stdout);
    assert.deepEqual(rPhase.json.dropped, ['2.1']);
    assert.deepEqual(rPhase.json.missing, ['R1-S2']);
    assert.deepEqual(rPhase.json.errors, []);

    // Missing phase file (listed in plan.md but absent on disk)
    const missingPhaseDir = makePlanFolder(join(root, 'missing-phase'), {
      phasesTableRows: [
        '| 1 | phases/PHASE-01-reset.md | Reset flow | 1 | none | standard |',
        '| 2 | phases/PHASE-02-missing.md | Missing | 2 | 1 | standard |',
      ],
      phaseFiles: { 'PHASE-01-reset.md': phase1Only11 },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 2.1 | Unknown email | 2 | Open | | |',
      ],
    });
    const rMiss = runCoverageCli(planScript, [missingPhaseDir]);
    assert.equal(rMiss.status, 1, rMiss.stdout);
    assert.deepEqual(rMiss.json.missing, ['R1-S2']);
    assert.ok(rMiss.json.errors.some((e) => /PHASE-02-missing\.md/i.test(e)), rMiss.stdout);
  });
});

test('disposition: dependency blocked does not unblock and valid remap restores coverage', () => {
  withTempDir((root) => {
    const depBlockedDir = makePlanFolder(join(root, 'dep-blocked'), {
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Setup helper

- Satisfies: support (unblocks 1.3)
- Scenarios: none (support)
- Depends on: none
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: cheap
- TDD: exempt (support)
- Done when: \`node --test\` exits 0

Steps

1. [ ] Setup.

### Task 1.3: Unknown email

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.2
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.
`,
      },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Setup helper | 1 | Open | | dropped: deferred by user |',
        '| 1.3 | Unknown email | 1 | Open | | |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
    });
    const rBlocked = runCoverageCli(planScript, [depBlockedDir]);
    assert.equal(rBlocked.status, 1, rBlocked.stdout);
    assert.deepEqual(rBlocked.json.dropped, ['1.2']);
    assert.deepEqual(rBlocked.json.missing, ['R1-S2']);
    assert.ok(rBlocked.json.errors.some((e) => /1\.3/.test(e) && /1\.2/.test(e)), rBlocked.stdout);

    // Valid remap: 1.2 dropped, 1.1 already covers R1-S1 and R1-S2
    const remappedDir = makePlanFolder(join(root, 'remapped'), {
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Both emails

- Satisfies: R1
- Scenarios: R1-S1, R1-S2
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Duplicate coverage

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: none
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.
`,
      },
      progressRows: [
        '| 1.1 | Both emails | 1 | Open | | |',
        '| 1.2 | Duplicate coverage | 1 | Open | | dropped: covered by 1.1 |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: covered by 1.1',
      ],
    });
    const rRemap = runCoverageCli(planScript, [remappedDir]);
    assert.equal(rRemap.status, 0, `${rRemap.stdout}${rRemap.stderr}`);
    assert.deepEqual(rRemap.json.dropped, ['1.2']);
    assert.deepEqual(rRemap.json.assignments, { 'R1-S1': ['1.1'], 'R1-S2': ['1.1'] });
    assert.deepEqual(rRemap.json.missing, []);
    assert.deepEqual(rRemap.json.errors, []);
  });
});

test('disposition: legacy plan with old free-text notes stays green as regression', () => {
  withTempDir((root) => {
    const dir = makePlanFolder(root, {
      coverageHeader: null,
      exclusionsSection: null,
      sentinel: null,
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
      },
      progressRows: [
        '| 1.1 | A | 1 | Closed | claude | |',
        '| 1.2 | B | 1 | Open | | removed by user earlier |',
        '| 1.3 | C | 1 | Open | | dropped free text note |',
      ],
    });
    const cli = runCoverageCli(planScript, [dir]);
    assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
    assert.equal(cli.json.mode, 'legacy');
    assert.deepEqual(cli.json.errors, []);
  });
});

test('exclusions: valid exclusion of dropped R1-S2 links to P7 decision and satisfies coverage', () => {
  withTempDir((root) => {
    const dir = makePlanFolder(root, {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P1. Single phase. Decided by: agent's call.\n- P7. User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [dir]);
      assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json.dropped, ['1.2']);
      assert.deepEqual(cli.json.exclusions, [
        { id: 'R1-S2', date: '2026-12-13', reason: 'Separate change', approval: 'P7' },
      ]);
      assert.deepEqual(cli.json.missing, []);
      assert.deepEqual(cli.json.errors, []);
    }
  });
});

test('exclusions: fabricated P8, blank reason, impossible date, stale ID, duplicate approval, fenced approval, and retained-mapping conflict fail', () => {
  withTempDir((root) => {
    const droppedBase = {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
    };

    // Fabricated P8
    const fabDir = makePlanFolder(join(root, 'fab'), {
      ...droppedBase,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P8 |`,
      decisionsSection: `## Decisions\n\n- P1. Single phase.`,
    });
    const rFab = runCoverageCli(planScript, [fabDir]);
    assert.equal(rFab.status, 1, rFab.stdout);
    assert.deepEqual(rFab.json.missing, ['R1-S2']);
    assert.ok(rFab.json.errors.some((e) => /P8/.test(e)), rFab.stdout);

    // Blank reason
    const blankDir = makePlanFolder(join(root, 'blank'), {
      ...droppedBase,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 |  | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    const rBlank = runCoverageCli(planScript, [blankDir]);
    assert.equal(rBlank.status, 1, rBlank.stdout);
    assert.ok(rBlank.json.errors.some((e) => /reason/i.test(e)), rBlank.stdout);

    // Impossible date
    const dateDir = makePlanFolder(join(root, 'bad-date'), {
      ...droppedBase,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-02-30 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-02-30.`,
    });
    const rDate = runCoverageCli(planScript, [dateDir]);
    assert.equal(rDate.status, 1, rDate.stdout);
    assert.ok(rDate.json.errors.some((e) => /date/i.test(e)), rDate.stdout);

    // Stale ID (retired R1-S3)
    const specWithRetired = makeV1Spec({
      revision: '2',
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S3 | 2 | Retired | R1-S1 |'],
    });
    const staleIdDir = makePlanFolder(join(root, 'stale-id'), {
      specText: specWithRetired,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S3 | 2026-12-13 | Old | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S3 on 2026-12-13.`,
    });
    const rStale = runCoverageCli(planScript, [staleIdDir]);
    assert.equal(rStale.status, 1, rStale.stdout);
    assert.ok(rStale.json.errors.some((e) => /R1-S3/.test(e)), rStale.stdout);

    // Duplicate approval P7 in Decisions
    const dupDecDir = makePlanFolder(join(root, 'dup-dec'), {
      ...droppedBase,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-12-13.\n- P7. Duplicate decision.`,
    });
    const rDupDec = runCoverageCli(planScript, [dupDecDir]);
    assert.equal(rDupDec.status, 1, rDupDec.stdout);
    assert.ok(rDupDec.json.errors.some((e) => /duplicate.*P7|P7.*duplicate/i.test(e)), rDupDec.stdout);

    // Duplicate approval P7 reused across two exclusion rows
    const spec3 = makeV1Spec({
      requirementsBody: `### R1. Reset [Must]\n#### Scenario: R1-S1 One\n- GIVEN a\n- WHEN b\n- THEN c.\n#### Scenario: R1-S2 Two\n- GIVEN a\n- WHEN b\n- THEN c.\n#### Scenario: R1-S3 Three\n- GIVEN a\n- WHEN b\n- THEN c.`,
      highestRows: ['| R1 | 3 |'],
    });
    const dupRowDir = makePlanFolder(join(root, 'dup-row'), {
      ...droppedBase,
      specText: spec3,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |\n| R1-S3 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    const rDupRow = runCoverageCli(planScript, [dupRowDir]);
    assert.equal(rDupRow.status, 1, rDupRow.stdout);
    assert.ok(rDupRow.json.errors.some((e) => /P7/.test(e)), rDupRow.stdout);

    // Fenced approval ignored
    const fencedDir = makePlanFolder(join(root, 'fenced-approval'), {
      ...droppedBase,
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n\`\`\`markdown\n- P7. User approved exclusion of R1-S2 on 2026-12-13.\n\`\`\``,
    });
    const rFenced = runCoverageCli(planScript, [fencedDir]);
    assert.equal(rFenced.status, 1, rFenced.stdout);
    assert.deepEqual(rFenced.json.missing, ['R1-S2']);
    assert.ok(rFenced.json.errors.some((e) => /P7/.test(e)), rFenced.stdout);

    // Conflict with retained mapping (1.2 is retained, not dropped)
    const conflictDir = makePlanFolder(join(root, 'conflict'), {
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    const rConflict = runCoverageCli(planScript, [conflictDir]);
    assert.equal(rConflict.status, 1, rConflict.stdout);
    assert.ok(rConflict.json.errors.some((e) => /R1-S2/.test(e) && /retained|conflict|assigned/i.test(e)), rConflict.stdout);
  });
});

test('exclusions: requirement-only "not planned" in Traceability never waives an active scenario', () => {
  withTempDir((root) => {
    const twoReqSpec = makeV1Spec({
      requirementsBody: `### R1. Reset [Must]\n#### Scenario: R1-S1 Valid email\n- GIVEN a\n- WHEN b\n- THEN c.\n\n### R2. Optional audit [Could]\n#### Scenario: R2-S1 Audit entry\n- GIVEN a\n- WHEN b\n- THEN c.`,
      highestRows: ['| R1 | 1 |', '| R2 | 1 |'],
    });
    const dir = makePlanFolder(root, {
      specText: twoReqSpec,
      traceabilityRows: ['| R1 | 1.1 |', '| R2 | not planned: deferred |'],
      progressRows: ['| 1.1 | Valid email | 1 | Open | | |'],
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: Valid email\n- Satisfies: R1\n- Scenarios: R1-S1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
      },
    });
    const cli = runCoverageCli(planScript, [dir]);
    assert.equal(cli.status, 1, cli.stdout);
    assert.deepEqual(cli.json.missing, ['R2-S1']);
  });
});

function runCheckPlan(dir) {
  const res = spawnSync(process.execPath, [checkPlanScript, dir], { encoding: 'utf8' });
  return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

test('delivery: check-plan.mjs runs checkScenarioCoverage with planning true across valid, error, drop, unavailable-phase, remap, upgraded-history, and declined-legacy plans', () => {
  withTempDir((root) => {
    // 1. Valid Draft v1 plan on Approved v1 spec passes check-plan.mjs
    const validDraft = makePlanFolder(join(root, 'valid-draft'), {
      planStatus: 'Draft',
      progressStatus: 'Draft',
    });
    const rValid = runCheckPlan(validDraft);
    assert.equal(rValid.status, 0, rValid.out);

    // 2. Draft v1 spec WITH Draft planning consent passes check-plan.mjs; without consent fails
    const draftSpec = makeV1Spec({ status: 'Draft' });
    const consentDir = makePlanFolder(join(root, 'consent'), {
      specText: draftSpec,
      planStatus: 'Draft',
      progressStatus: 'Draft',
      draftPlanningHeader: 'Draft planning: approved 2026-12-13',
    });
    assert.equal(runCheckPlan(consentDir).status, 0);

    const noConsentDir = makePlanFolder(join(root, 'no-consent'), {
      specText: draftSpec,
      planStatus: 'Draft',
      progressStatus: 'Draft',
      draftPlanningHeader: null,
    });
    const rNoConsent = runCheckPlan(noConsentDir);
    assert.equal(rNoConsent.status, 1, rNoConsent.out);
    assert.match(rNoConsent.out, /Draft planning/i);

    // 3. Fabricated exclusion fails check-plan.mjs
    const badExcl = makePlanFolder(join(root, 'bad-excl'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: ['- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user'],
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Later | P8 |`,
    });
    const rBadExcl = runCheckPlan(badExcl);
    assert.equal(rBadExcl.status, 1, rBadExcl.out);
    assert.match(rBadExcl.out, /P8/);
    assert.match(rBadExcl.out, /R1-S2/);

    // 4. Dropped task with no remap fails check-plan.mjs naming R1-S2
    const droppedDir = makePlanFolder(join(root, 'dropped'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: ['- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user'],
    });
    const rDropped = runCheckPlan(droppedDir);
    assert.equal(rDropped.status, 1, rDropped.out);
    assert.match(rDropped.out, /R1-S2/);

    // 5. Unavailable phases (all phase files missing -> early phase-error exit still reports scenario coverage missing IDs!)
    const noPhasesDir = makePlanFolder(join(root, 'no-phases'), {
      phaseFiles: {},
    });
    const rNoPhases = runCheckPlan(noPhasesDir);
    assert.equal(rNoPhases.status, 1, rNoPhases.out);
    assert.match(rNoPhases.out, /R1-S1/);
    assert.match(rNoPhases.out, /R1-S2/);

    // 6. Valid remap passes check-plan.mjs
    const remapDir = makePlanFolder(join(root, 'remap'), {
      progressRows: [
        '| 1.1 | Both | 1 | Open | | |',
        '| 1.2 | Old | 1 | Open | | dropped: moved to 1.1 |',
      ],
      progressLog: ['- 2026-12-13 10:00 1.2 dropped. User decision: moved to 1.1'],
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Both

- Satisfies: R1
- Scenarios: R1-S1, R1-S2
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Write failing test.
2. [ ] Run \`node --test\`. Expected: FAIL.
3. [ ] Implement.
4. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Old

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: none
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Write failing test.
2. [ ] Run \`node --test\`. Expected: FAIL.
3. [ ] Implement.
4. [ ] Run \`node --test\`. Expected: PASS.
`,
      },
    });
    assert.equal(runCheckPlan(remapDir).status, 0);

    // 7. Declined legacy upgrade keeps legacy mode and passes both readers and check-plan.mjs
    const declinedLegacy = makePlanFolder(join(root, 'declined-legacy'), {
      coverageHeader: null,
      exclusionsSection: null,
      sentinel: null,
      progressRows: [
        '| 1.1 | Valid email | 1 | Closed | claude | |',
        '| 1.2 | Unknown email | 1 | Open | | |',
      ],
      progressLog: [
        '- 2026-12-12 09:00 1.1 Closed. Executed by: claude. Evidence: `node --test` exit 0.',
        '- 2026-12-13 10:00 Scenario upgrade declined.',
      ],
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: cheap
- Approved models: example-model-a (user, 2026-12-12)
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Unknown email

- Satisfies: R1
- Depends on: 1.1
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.
`,
      },
    });
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [declinedLegacy]);
      assert.equal(cli.status, 0, cli.stdout);
      assert.equal(cli.json.mode, 'legacy');
    }
    assert.equal(runCheckPlan(declinedLegacy).status, 0);

    // 8. Voluntarily upgraded v1 folder preserving Closed task history, IDs, logs, writers, and Approved models
    const upgradedDir = makePlanFolder(join(root, 'upgraded-closed'), {
      planStatus: 'Draft',
      progressStatus: 'Draft',
      progressRows: [
        '| 1.1 | Valid email | 1 | Closed | claude | |',
        '| 1.2 | Unknown email | 1 | Open | | |',
      ],
      progressLog: [
        '- 2026-12-12 09:00 1.1 Closed. Executed by: claude. Evidence: `node --test` exit 0.',
      ],
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: cheap
- Approved models: example-model-a (user, 2026-12-12)
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Unknown email

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.1
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.
`,
      },
    });
    assert.equal(runCheckPlan(upgradedDir).status, 0);
    assert.equal(runCoverageCli(planScript, ['--planning', upgradedDir]).status, 0);
    assert.equal(runCoverageCli(buildScript, [upgradedDir]).status, 1, 'Draft upgraded plan requires fresh approval before execution');
  });
});

test('delivery: planner SKILL.md stays within 24000 bytes and documents v1 signals; plan-format copies match', () => {
  const skillRaw = readFileSync(join(planSkillDir, 'SKILL.md'), 'utf8');
  const body = skillRaw.slice(skillRaw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)[0].length);
  const bytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bytes <= 24000, `mstack-plan SKILL.md body is ${bytes} bytes (> 24000)`);
  assert.match(body, /scripts\/scenario-coverage\.mjs/);
  assert.match(body, /Draft planning: approved/);
  assert.match(body, /Scenario coverage|four coverage signals/i);

  const planFmt = readFileSync(join(planSkillDir, 'references/plan-format.md'), 'utf8');
  const buildFmt = readFileSync(join(buildSkillDir, 'references/plan-format.md'), 'utf8');
  assert.equal(planFmt, buildFmt, 'plan-format.md must stay byte-identical between mstack-plan and mstack-build');
  assert.match(planFmt, /^## Scenario coverage$/m);
  assert.match(planFmt, /Scenario coverage: v1/);
  assert.match(planFmt, /Scenario coverage required: v1/);
  assert.match(planFmt, /## Scenario exclusions/);
  assert.match(planFmt, /- Scenarios:/);
  assert.match(planFmt, /Scenario upgrade declined\./);
  assert.match(planFmt, /stale|sha256/i);
  assert.match(planFmt, /blocks?.*re-plan|re-plan.*re-?approv/i);
});

test('delivery: execute-plan-template.md keeps sentinel outside fenced template, pins inline parity, mixed-install refusal, stale-hash v1 block, and one-time legacy offer/decline', () => {
  const raw = readFileSync(join(planSkillDir, 'references/execute-plan-template.md'), 'utf8');
  const m = raw.match(/^([\s\S]*?)````markdown\n([\s\S]*?)\n````([\s\S]*)$/);
  assert.ok(m, 'fenced markdown template not found');
  const outside = `${m[1]}\n${m[3]}`;
  const inside = m[2];

  // Writer instructions outside fenced template append sentinel only for v1 starts
  assert.match(outside, /Scenario coverage required: v1/);
  assert.match(outside, /legacy/i);
  // Inside template must NOT have a bare anchored sentinel line (so legacy plans built from it stay legacy)
  assert.doesNotMatch(inside, /^Scenario coverage required:[ \t]*v1[ \t]*$/m);
  // Self-contained: no path pointing into mstack-plan folder
  assert.doesNotMatch(inside, /plugins\/mstack-plan|mstack-plan\/scripts/);
  // Mixed install refusal on workflow path
  assert.match(inside, /scripts\/scenario-coverage\.mjs/);
  assert.match(inside, /refus|absent or old/i);
  // Complete written inline parity
  assert.match(inside, /Scenario format: v1/);
  assert.match(inside, /## Scenario exclusions/);
  assert.match(inside, /User approved exclusion of/);
  assert.match(inside, /dropped|removed/i);
  // Stale hash blocks v1 while legacy choice stays unchanged
  assert.match(inside, /blocks?.*re-plan|re-plan.*re-?approv/i);
  assert.match(inside, /re-plan or continue on the old plan/i);
  // Legacy offer once, handoff to mstack-plan on yes, exact decline log line on no, no repeat
  assert.match(inside, /Scenario upgrade declined\./);
  assert.match(inside, /mstack-plan/);
  assert.match(inside, /Closed/);
  assert.match(inside, /cost|approval/i);
});

test('delivery: resume.md scopes voluntary v1 upgrade preserving Closed history, IDs, logs, writers, approvals and costs with fresh approval', () => {
  const resume = readFileSync(join(planSkillDir, 'references/resume.md'), 'utf8');
  assert.match(resume, /Voluntary upgrade|Scenario coverage/i);
  assert.match(resume, /Draft/);
  assert.match(resume, /Closed/);
  assert.match(resume, /mapping-only/i);
  assert.match(resume, /fresh.*approval|approval before execution/i);
  assert.match(resume, /writers|costs|logs/i);
  assert.match(resume, /sha256|stale/i);
});

const FORBIDDEN_HOST_TOOLS = /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;

test('executor: build SKILL.md runs read-only §0 coverage check after approval/hash guards, blocks stale v1 hash, keeps legacy offer out of §0, and stays within 24000 bytes', () => {
  const raw = readFileSync(join(buildSkillDir, 'SKILL.md'), 'utf8');
  const body = raw.slice(raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)[0].length);
  const bytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bytes <= 24000, `mstack-build SKILL.md body is ${bytes} bytes (> 24000)`);
  assert.match(body, /scripts\/scenario-coverage\.mjs/);

  const start = body.indexOf('### Plan folder reading, first (read-only)');
  const end = body.indexOf('### Choosing who writes the code');
  assert.ok(start >= 0 && end > start, 'Plan folder reading section not found');
  const readOnlySec = body.slice(start, end);

  const hashIdx = readOnlySec.indexOf('sha256');
  const covIdx = readOnlySec.indexOf('scripts/scenario-coverage.mjs');
  assert.ok(hashIdx >= 0 && covIdx > hashIdx, 'scenario-coverage.mjs check must appear after approval/hash guards in read-only §0');
  assert.match(readOnlySec, /stale|sha256/i);
  assert.match(readOnlySec, /blocks?.*re-plan|re-plan.*re-?approv/i);
  assert.match(readOnlySec, /missing or unsupported|unavailable/i);
  assert.match(readOnlySec, /no legacy.*offer|never offer.*upgrade|keep.*legacy.*offer out|do not offer.*upgrade/i);
  assert.match(body, /write `progress\.md` ONLY in §§1–2/i);
});

test('executor: session-writes path enforces pre-dispatch, post-change and pre-integration coverage checks plus one-time legacy offer and decline log', () => {
  const intake = readFileSync(join(buildSkillDir, 'references/lanes-intake-and-briefs.md'), 'utf8');
  const review = readFileSync(join(buildSkillDir, 'references/lanes-review-and-delivery.md'), 'utf8');

  assert.doesNotMatch(intake, FORBIDDEN_HOST_TOOLS, 'lanes-intake-and-briefs.md must stay host-neutral');
  assert.doesNotMatch(review, FORBIDDEN_HOST_TOOLS, 'lanes-review-and-delivery.md must stay host-neutral');

  assert.match(intake, /scripts\/scenario-coverage\.mjs/);
  assert.match(intake, /before.*dispatch|before spawning lanes/i);
  assert.match(intake, /Scenario upgrade declined\./);
  assert.match(intake, /mstack-plan/);
  assert.match(intake, /authorized progress write|clean-start.*commit approval/i);
  assert.match(intake, /Closed/);
  assert.match(intake, /cost|approval/i);
  assert.match(intake, /skip.*repeat|do not.*repeat/i);

  const s6Start = review.indexOf('## Section 6: Review loop details');
  const s7Start = review.indexOf('## Section 7: Integration and local validation');
  const s8Start = review.indexOf('## Section 8: Delivery and serialized CI');
  assert.ok(s6Start >= 0 && s7Start > s6Start && s8Start > s7Start);
  const s6 = review.slice(s6Start, s7Start);
  const s7 = review.slice(s7Start, s8Start);

  assert.match(s6, /scripts\/scenario-coverage\.mjs/);
  assert.match(s6, /drop.*remov.*remap|plan edit/i);
  assert.match(s7, /scripts\/scenario-coverage\.mjs/);
  assert.match(s7, /before.*integrat/i);
  assert.match(s7, /block/i);
});

test('executor: vendor-writes path enforces pre-launch, post-change and pre-integration coverage checks plus one-time legacy offer and decline log', () => {
  const dev = readFileSync(join(buildSkillDir, 'references/developer-brief-and-delivery.md'), 'utf8');
  assert.doesNotMatch(dev, FORBIDDEN_HOST_TOOLS, 'developer-brief-and-delivery.md must stay host-neutral');

  const s1Start = dev.indexOf('### Section 1: Intake checklist');
  const s6Start = dev.indexOf('### Section 6: Phase review loop details');
  const s7Start = dev.indexOf('### Section 7. Integrate and validate locally');
  const s8Start = dev.indexOf('### Section 8. Deliver: one PR, serialized CI');
  assert.ok(s1Start >= 0 && s6Start > s1Start && s7Start > s6Start && s8Start > s7Start);

  const intakeAndWork = dev.slice(0, s6Start);
  const s6 = dev.slice(s6Start, s7Start);
  const s7 = dev.slice(s7Start, s8Start);

  assert.match(intakeAndWork, /scripts\/scenario-coverage\.mjs/);
  assert.match(intakeAndWork, /Scenario upgrade declined\./);
  assert.match(intakeAndWork, /mstack-plan/);
  assert.match(intakeAndWork, /authorized progress write|clean-start.*commit approval/i);
  assert.match(intakeAndWork, /Closed/);
  assert.match(intakeAndWork, /cost|approval/i);
  assert.match(intakeAndWork, /skip.*repeat|do not.*repeat/i);

  assert.match(s6, /scripts\/scenario-coverage\.mjs/);
  assert.match(s6, /drop.*remov.*remap|plan edit/i);
  assert.match(s7, /scripts\/scenario-coverage\.mjs/);
  assert.match(s7, /before.*integrat|before.*final/i);
  assert.match(s7, /block/i);
});

function hashTree(dir) {
  const files = ['spec.md', 'plan.md', 'progress.md', 'execute-plan.md', 'phases/PHASE-01-reset.md'];
  const out = {};
  for (const rel of files) {
    const p = join(dir, rel);
    if (existsSync(p)) out[rel] = createHash('sha256').update(readFileSync(p)).digest('hex');
  }
  return out;
}

test('shipping: isolated skill copies and symlinks validate mock plans without siblings, keep inputs immutable, and preserve old six-workflow compatibility', () => {
  withTempDir((root) => {
    const planDir = makePlanFolder(join(root, 'v1-plan'));
    const beforeHashes = hashTree(planDir);

    // Isolated copies of each skill folder alone (no sibling plugins)
    for (const [label, srcSkill] of [
      ['mstack-plan', planSkillDir],
      ['mstack-build', buildSkillDir],
    ]) {
      const isoCopy = join(root, `iso-${label}`);
      cpSync(srcSkill, isoCopy, { recursive: true });
      const copyScript = join(isoCopy, 'scripts/scenario-coverage.mjs');
      const rCopy = runCoverageCli(copyScript, [planDir]);
      assert.equal(rCopy.status, 0, `${label} isolated copy failed: ${rCopy.stdout}${rCopy.stderr}`);
      assert.equal(rCopy.json.mode, 'v1');
      assert.deepEqual(rCopy.json.missing, []);

      // Symlink to isolated copy
      const symFolder = join(root, `sym-${label}`);
      symlinkSync(isoCopy, symFolder);
      const symScript = join(symFolder, 'scripts/scenario-coverage.mjs');
      const rSym = runCoverageCli(symScript, [planDir]);
      assert.equal(rSym.status, 0, `${label} symlink failed: ${rSym.stdout}${rSym.stderr}`);
      assert.deepEqual(rSym.json, rCopy.json);

      // Isolated copy rejects a missing scenario (mismatch detection)
      const gapDir = makePlanFolder(join(root, `gap-${label}`), {
        progressRows: [
          '| 1.1 | Valid email | 1 | Open | | |',
          '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
        ],
        progressLog: ['- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user'],
      });
      const rGap = runCoverageCli(copyScript, [gapDir]);
      assert.equal(rGap.status, 1, `${label} isolated copy must fail on missing scenario`);
      assert.deepEqual(rGap.json.missing, ['R1-S2']);
    }

    // Inputs remain byte-immutable after both readers ran
    assert.deepEqual(hashTree(planDir), beforeHashes, 'plan inputs must remain byte-identical after read-only checks');

    // Old six-workflow legacy compatibility
    const oldWorkflowDir = makePlanFolder(join(root, 'old-six'), {
      coverageHeader: null,
      exclusionsSection: null,
      sentinel: null,
      executeBody: '# Execute plan\n\n- Recommended mode: Inline\n\nInline or mstack-claude-led-review, mstack-codex-led-review, mstack-antigravity-led-review, mstack-claude-led-dev, mstack-codex-led-dev, mstack-antigravity-led-dev.\n',
      phaseFiles: {
        'PHASE-01-reset.md': '# Phase 1: Reset\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: `node --test`.\n## Tasks\n### Task 1.1: A\n- Satisfies: R1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: `node --test`\nSteps\n1. [ ] X.\n',
      },
      progressRows: ['| 1.1 | A | 1 | Closed | mstack-claude-led-review | |'],
    });
    const rOld = runCoverageCli(buildScript, [oldWorkflowDir]);
    assert.equal(rOld.status, 0, rOld.stdout);
    assert.equal(rOld.json.mode, 'legacy');
  });
});

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function assertVersionAtLeast(actual, minimum, label = 'version') {
  const actualParts = parseVersion(actual);
  assert.ok(actualParts, `${label}: invalid version ${JSON.stringify(actual)} (expected strict x.y.z)`);
  const minParts = parseVersion(minimum);
  assert.ok(minParts, `${label}: invalid minimum version ${JSON.stringify(minimum)} (expected strict x.y.z)`);
  for (let i = 0; i < 3; i += 1) {
    if (actualParts[i] !== minParts[i]) {
      assert.ok(actualParts[i] > minParts[i], `${label}: ${actual} must be at least ${minimum}`);
      return;
    }
  }
}

function assertSyncedVersionsAtLeast(versions, minimum, label) {
  assert.ok(Array.isArray(versions) && versions.length > 0, `${label}: expected at least one version`);
  assertVersionAtLeast(versions[0], minimum, label);
  for (const version of versions.slice(1)) {
    assert.equal(version, versions[0], `${label}: copies differ (${versions.join(', ')})`);
  }
}

test('shipping: version floor check compares numeric segments and rejects malformed, prerelease, older, and unsynchronized copies', () => {
  for (const [actual, min] of [
    ['0.20.6', '0.20.6'],
    ['0.20.7', '0.20.6'],
    ['0.20.10', '0.20.9'],
    ['0.21.0', '0.20.6'],
    ['1.0.0', '0.20.6'],
    ['0.3.10', '0.3.10'],
    ['0.3.10', '0.3.9'],
    ['0.3.11', '0.3.10'],
    ['0.4.0', '0.3.10'],
    ['0.1.3', '0.1.3'],
    ['0.1.10', '0.1.9'],
    ['0.2.0', '0.1.3'],
    ['1.0.0', '0.1.3'],
  ]) {
    assert.doesNotThrow(() => assertVersionAtLeast(actual, min, 'test version'), `${actual} >= ${min}`);
  }

  for (const [actual, min] of [
    ['0.20.5', '0.20.6'],
    ['0.19.99', '0.20.6'],
    ['0.20.9', '0.20.10'],
    ['0.3.9', '0.3.10'],
    ['0.2.99', '0.3.10'],
    ['0.1.2', '0.1.3'],
    ['0.0.99', '0.1.3'],
    ['0.99.99', '1.0.0'],
  ]) {
    assert.throws(() => assertVersionAtLeast(actual, min, 'test version'), `${actual} < ${min} must fail`);
  }

  for (const bad of [
    '',
    '0.20',
    '0.20.6.1',
    'v0.20.6',
    '0.20.06',
    '0.03.10',
    '0.20.6 ',
    ' 0.20.6',
    '0.20.6\n',
    '0.20.x',
    '0.20.6-rc.1',
    '0.20.7-alpha.1',
    '0.20.6+build.1',
    '0.20.9007199254740992',
    null,
    undefined,
    206,
  ]) {
    assert.throws(() => assertVersionAtLeast(bad, '0.20.6', 'test version'), `invalid ${JSON.stringify(bad)} must fail`);
  }

  assert.throws(() => assertVersionAtLeast('0.20.6', '0.20.6-rc.1', 'test version'), 'prerelease minimum must fail');
  assert.doesNotThrow(() => assertSyncedVersionsAtLeast(['0.20.6', '0.20.6'], '0.20.6', 'sync'));
  assert.throws(() => assertSyncedVersionsAtLeast(['0.20.6', '0.20.7'], '0.20.6', 'sync'), 'differing metadata copies above floor must fail');
  assert.throws(() => assertSyncedVersionsAtLeast(['0.3.10', '0.3.11'], '0.3.10', 'sync'), 'differing plan copies above floor must fail');
  assert.throws(() => assertSyncedVersionsAtLeast(['0.1.3', '0.1.4'], '0.1.3', 'sync'), 'differing build copies above floor must fail');
});

test('shipping: reader copies are byte-identical, versions are bumped in sync, and AGENTS.md and README.md document command, sweep and rollback', () => {
  assert.equal(
    Buffer.compare(readFileSync(planScript), readFileSync(buildScript)),
    0,
    'mstack-plan and mstack-build scenario-coverage.mjs copies must be byte-identical',
  );

  const readJson = (rel) => JSON.parse(readFileSync(resolve(repoRoot, rel), 'utf8'));
  const claudeReg = readJson('.claude-plugin/marketplace.json');
  const codexReg = readJson('.agents/plugins/marketplace.json');
  assertSyncedVersionsAtLeast(
    [claudeReg.metadata?.version, codexReg.metadata?.version],
    '0.20.6',
    'marketplace metadata.version',
  );

  const planVers = [
    readJson('plugins/mstack-plan/.claude-plugin/plugin.json').version,
    readJson('plugins/mstack-plan/.codex-plugin/plugin.json').version,
    readJson('plugins/mstack-plan/.antigravity-plugin/plugin.json').version,
    claudeReg.plugins.find((p) => p.name === 'mstack-plan')?.version,
    codexReg.plugins.find((p) => p.name === 'mstack-plan')?.version,
  ];
  assertSyncedVersionsAtLeast(planVers, '0.3.10', 'mstack-plan version');

  const buildVers = [
    readJson('plugins/mstack-build/.claude-plugin/plugin.json').version,
    readJson('plugins/mstack-build/.codex-plugin/plugin.json').version,
    readJson('plugins/mstack-build/.antigravity-plugin/plugin.json').version,
    claudeReg.plugins.find((p) => p.name === 'mstack-build')?.version,
    codexReg.plugins.find((p) => p.name === 'mstack-build')?.version,
  ];
  assertSyncedVersionsAtLeast(buildVers, '0.1.3', 'mstack-build version');

  const agents = readFileSync(resolve(repoRoot, 'AGENTS.md'), 'utf8');
  assert.match(agents, /mstack-plan\/skills\/mstack-plan\/scripts\/scenario-coverage\.mjs/);
  assert.match(agents, /mstack-build\/skills\/mstack-build\/scripts\/scenario-coverage\.mjs/);
  assert.match(agents, /rollback|roll back/i);
  assert.match(agents, /refuse.*v1|v1.*refus/i);

  const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8');
  assert.match(readme, /node <skill-folder>\/scripts\/scenario-coverage\.mjs \[--planning\] <plan-folder>/);
  assert.match(readme, /Scenario coverage: v1/);
  assert.match(readme, /Scenario upgrade declined\./);
  assert.match(readme, /rollback|roll back/i);
  assert.match(readme, /refuse.*v1|v1.*refus/i);
});

test('shipping: synthetic scenario-coverage eval exists with valid scaffold and grader checking single offer, decline log, Closed history and costs', () => {
  const evalDir = join(planSkillDir, 'evals/scenario-coverage');
  const caseYaml = readFileSync(join(evalDir, 'case.yaml'), 'utf8');
  const promptMd = readFileSync(join(evalDir, 'prompt.md'), 'utf8');
  const placeSh = join(evalDir, 'place-files.sh');
  const graderMd = readFileSync(join(evalDir, 'graders/01-outcome.md'), 'utf8');

  assert.match(caseYaml, /name:\s*scenario-coverage/);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
  assert.match(promptMd, /declin/i);
  assert.match(promptMd, /resume/i);
  assert.match(graderMd, /Scenario upgrade declined\./);
  assert.match(graderMd, /Closed/);
  assert.match(graderMd, /cost|Approved models/i);
  assert.match(graderMd, /once|one offer/i);

  withTempDir((work) => {
    const run = spawnSync('bash', [placeSh], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `place-files.sh failed: ${run.stdout}${run.stderr}`);
    const fixturePlan = join(work, 'docs/plans/legacy-reset');
    const rCov = runCoverageCli(planScript, [fixturePlan]);
    assert.equal(rCov.status, 0, `eval fixture must be a valid legacy plan: ${rCov.stdout}${rCov.stderr}`);
    assert.equal(rCov.json.mode, 'legacy');
    const rLint = runCheckPlan(fixturePlan);
    assert.equal(rLint.status, 0, `eval fixture must pass check-plan.mjs: ${rLint.out}`);
    const prog = readFileSync(join(fixturePlan, 'progress.md'), 'utf8');
    assert.match(prog, /Closed/);
    assert.doesNotMatch(prog, /Scenario upgrade declined\./);
  });
});

// --- Round 2 review regression tests (Leader #1-#5, Claude #1-#4) ---

test('exclusions: Leader #1 rejects rejected-proposal and inline-code quoted approvals (full P-entry text must match exactly)', () => {
  withTempDir((root) => {
    const droppedBase = {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred by user |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
    };

    const rejectedProposal = makePlanFolder(join(root, 'rejected-prop'), {
      ...droppedBase,
      decisionsSection: `## Decisions\n\n- P7. Rejected proposal: User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    const inlineQuote = makePlanFolder(join(root, 'inline-quote'), {
      ...droppedBase,
      decisionsSection: '## Decisions\n\n- P7. Example: `User approved exclusion of R1-S2 on 2026-12-13.`',
    });

    for (const dir of [rejectedProposal, inlineQuote]) {
      for (const sc of [planScript, buildScript]) {
        const cli = runCoverageCli(sc, [dir]);
        assert.equal(cli.status, 1, `expected exit 1 for non-exact approval: ${cli.stdout}${cli.stderr}`);
        assert.deepEqual(cli.json.missing, ['R1-S2']);
        assert.deepEqual(cli.json.exclusions, []);
        assert.ok(cli.json.errors.some((e) => /P7/.test(e)), cli.stdout);
      }
    }
  });
});

test('inventory: Leader #2 slow-pipe stdout flush does not truncate large JSON above pipe buffer for valid and invalid results', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mstack-cov-pipe-'));
  try {
    const count = 3000;
    const scenLines = [];
    const scenIds = [];
    for (let i = 1; i <= count; i++) {
      const id = `R1-S${i}`;
      scenIds.push(id);
      scenLines.push(`#### Scenario: ${id} Case ${i}\n- GIVEN g${i}\n- WHEN w${i}\n- THEN t${i}.`);
    }
    const specText = makeV1Spec({
      requirementsBody: `### R1. Large requirement [Must]\nWHEN run, SHALL handle all cases.\n${scenLines.join('\n')}`,
      highestRows: [`| R1 | ${count} |`],
    });
    const makeLargeDir = (sub, mappedIds) => makePlanFolder(join(root, sub), {
      specText,
      progressRows: ['| 1.1 | All cases | 1 | Open | | |'],
      phaseFiles: {
        'PHASE-01-reset.md': `# Phase 1: Reset flow

- Goal: Cover all cases.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: All cases

- Satisfies: R1
- Scenarios: ${mappedIds.join(', ')}
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: exempt (stress fixture)
- Done when: \`node --test\` exits 0

Steps

1. [ ] Check.
`,
      },
    });

    const validDir = makeLargeDir('valid', scenIds);
    const gapDir = makeLargeDir('gap', scenIds.slice(0, -1));

    const runSlowPipe = (scriptPath, targetDir) => new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [scriptPath, targetDir], { stdio: ['ignore', 'pipe', 'pipe'] });
      const outChunks = [];
      const errChunks = [];
      let scheduled = false;
      const drain = () => {
        let chunk;
        while ((chunk = child.stdout.read()) !== null) outChunks.push(chunk);
      };
      child.stdout.on('readable', () => {
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          drain();
        }, 40);
      });
      child.stderr.on('data', (c) => errChunks.push(c));
      child.on('error', rejectPromise);
      child.on('close', (code) => {
        drain();
        resolvePromise({
          code,
          stdout: Buffer.concat(outChunks).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
        });
      });
    });

    for (const sc of [planScript, buildScript]) {
      const okRes = await runSlowPipe(sc, validDir);
      assert.equal(okRes.code, 0, `expected exit 0, got ${okRes.code}: ${okRes.stderr}`);
      assert.ok(Buffer.byteLength(okRes.stdout, 'utf8') > 65536, `expected >65536 bytes, got ${Buffer.byteLength(okRes.stdout, 'utf8')}`);
      const parsedOk = JSON.parse(okRes.stdout);
      assert.equal(parsedOk.mode, 'v1');
      assert.equal(parsedOk.inventory.length, count);
      assert.deepEqual(parsedOk.missing, []);
      assert.deepEqual(parsedOk.errors, []);

      const gapRes = await runSlowPipe(sc, gapDir);
      assert.equal(gapRes.code, 1, `expected exit 1, got ${gapRes.code}: ${gapRes.stderr}`);
      assert.ok(Buffer.byteLength(gapRes.stdout, 'utf8') > 65536, `expected >65536 bytes, got ${Buffer.byteLength(gapRes.stdout, 'utf8')}`);
      const parsedGap = JSON.parse(gapRes.stdout);
      assert.equal(parsedGap.mode, 'v1');
      assert.deepEqual(parsedGap.missing, [`R1-S${count}`]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('inventory: Leader #3 validates phase identity across Phases table, PHASE-NN path, task prefix, and progress Phase column', () => {
  withTempDir((root) => {
    const cases = [
      {
        name: 'Phases table row changed from 1 to 2',
        opts: {
          phasesTableRows: ['| 2 | phases/PHASE-01-reset.md | Reset flow | 1 | none | standard |'],
        },
      },
      {
        name: 'progress.md Phase column changed from 1 to 2',
        opts: {
          progressRows: [
            '| 1.1 | Valid email | 2 | Open | | |',
            '| 1.2 | Unknown email | 1 | Open | | |',
          ],
        },
      },
      {
        name: 'phase file renamed to PHASE-02 while Phase column and tasks stay 1',
        opts: {
          phasesTableRows: ['| 1 | phases/PHASE-02-reset.md | Reset flow | 1 | none | standard |'],
          phaseFiles: {
            'PHASE-02-reset.md': `# Phase 1: Reset flow\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: Valid email\n- Satisfies: R1\n- Scenarios: R1-S1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n### Task 1.2: Unknown email\n- Satisfies: R1\n- Scenarios: R1-S2\n- Depends on: 1.1\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
          },
        },
      },
      {
        name: 'task prefix 2.1 inside PHASE-01-reset.md',
        opts: {
          progressRows: [
            '| 1.1 | Valid email | 1 | Open | | |',
            '| 2.1 | Unknown email | 2 | Open | | |',
          ],
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: Reset flow\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: Valid email\n- Satisfies: R1\n- Scenarios: R1-S1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n### Task 2.1: Unknown email\n- Satisfies: R1\n- Scenarios: R1-S2\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
          },
        },
      },
      {
        name: 'duplicate phase number 1 in Phases table',
        opts: {
          phasesTableRows: [
            '| 1 | phases/PHASE-01-reset.md | Reset flow | 1 | none | standard |',
            '| 1 | phases/PHASE-01-other.md | Other flow | 1 | none | standard |',
          ],
          phaseFiles: {
            'PHASE-01-reset.md': `# Phase 1: Reset flow\n- Goal: Reset.\n- Round: 1\n- Depends on: none\n- Owns: a.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.1: Valid email\n- Satisfies: R1\n- Scenarios: R1-S1\n- Depends on: none\n- Files: a.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
            'PHASE-01-other.md': `# Phase 1: Other flow\n- Goal: Other.\n- Round: 1\n- Depends on: none\n- Owns: b.js\n- Checkpoint: \`node --test\`.\n## Tasks\n### Task 1.2: Unknown email\n- Satisfies: R1\n- Scenarios: R1-S2\n- Depends on: none\n- Files: b.js\n- Skills: none\n- Tier: cheap\n- TDD: exempt (x)\n- Done when: \`node --test\`\nSteps\n1. [ ] X.\n`,
          },
        },
      },
    ];

    for (let i = 0; i < cases.length; i++) {
      const dir = makePlanFolder(join(root, `p${i}`), cases[i].opts);
      for (const sc of [planScript, buildScript]) {
        const cli = runCoverageCli(sc, [dir]);
        assert.equal(cli.status, 1, `${cases[i].name}: expected exit 1, got ${cli.status}\n${cli.stdout}${cli.stderr}`);
        assert.ok(cli.json.errors.some((e) => /phase/i.test(e)), `${cases[i].name}: expected phase error in ${cli.stdout}`);
      }
    }
  });
});

test('disposition: Claude #1 blocked dependent with valid exclusion or elsewhere coverage passes with blocked reported separately; uncovered or missing/malformed dep still fails', () => {
  withTempDir((root) => {
    const blockedPhase = `# Phase 1: Reset flow

- Goal: Implement reset flow.
- Round: 1
- Depends on: none
- Owns: \`reset.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Valid email

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.

### Task 1.2: Setup helper

- Satisfies: support (unblocks 1.3)
- Scenarios: none (support)
- Depends on: none
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: cheap
- TDD: exempt (support)
- Done when: \`node --test\` exits 0

Steps

1. [ ] Setup.

### Task 1.3: Unknown email

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.2
- Files: modify \`reset.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node --test\` exits 0

Steps

1. [ ] Run \`node --test\`. Expected: FAIL.
2. [ ] Run \`node --test\`. Expected: PASS.
`;

    // Blocked 1.3 whose R1-S2 is validly excluded -> exit 0, missing: [], errors: [], blocked: { '1.3': ['1.2'] }
    const blockedExcluded = makePlanFolder(join(root, 'blocked-excluded'), {
      phaseFiles: { 'PHASE-01-reset.md': blockedPhase },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Setup helper | 1 | Open | | dropped: deferred by user |',
        '| 1.3 | Unknown email | 1 | Open | | blocked: 1.2 dropped |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [blockedExcluded]);
      assert.equal(cli.status, 0, `blocked+excluded should exit 0: ${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json.dropped, ['1.2']);
      assert.deepEqual(cli.json.blocked, { '1.3': ['1.2'] });
      assert.deepEqual(cli.json.assignments, { 'R1-S1': ['1.1'] });
      assert.deepEqual(cli.json.missing, []);
      assert.deepEqual(cli.json.errors, []);
    }

    // Blocked 1.3 whose R1-S2 is covered elsewhere by retained 1.1 -> exit 0, blocked: { '1.3': ['1.2'] }
    const blockedElsewhere = makePlanFolder(join(root, 'blocked-elsewhere'), {
      phaseFiles: {
        'PHASE-01-reset.md': blockedPhase.replace('- Scenarios: R1-S1', '- Scenarios: R1-S1, R1-S2'),
      },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Setup helper | 1 | Open | | dropped: deferred by user |',
        '| 1.3 | Unknown email | 1 | Open | | blocked: 1.2 dropped |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
      ],
    });
    const rElse = runCoverageCli(planScript, [blockedElsewhere]);
    assert.equal(rElse.status, 0, rElse.stdout);
    assert.deepEqual(rElse.json.blocked, { '1.3': ['1.2'] });
    assert.deepEqual(rElse.json.assignments, { 'R1-S1': ['1.1'], 'R1-S2': ['1.1'] });
    assert.deepEqual(rElse.json.missing, []);
    assert.deepEqual(rElse.json.errors, []);

    // Missing dependency definition stays an error even if R1-S2 is excluded
    const missingDep = makePlanFolder(join(root, 'missing-dep'), {
      phaseFiles: {
        'PHASE-01-reset.md': blockedPhase.replace('- Depends on: 1.2', '- Depends on: 9.9'),
      },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Setup helper | 1 | Open | | |',
        '| 1.3 | Unknown email | 1 | Open | | |',
      ],
      exclusionsSection: `## Scenario exclusions\n\n| ID | Date | Reason | Approval |\n|---|---|---|---|\n| R1-S2 | 2026-12-13 | Separate change | P7 |`,
      decisionsSection: `## Decisions\n\n- P7. User approved exclusion of R1-S2 on 2026-12-13.`,
    });
    const rMissingDep = runCoverageCli(planScript, [missingDep]);
    assert.equal(rMissingDep.status, 1, rMissingDep.stdout);
    assert.ok(rMissingDep.json.errors.some((e) => /9\.9/.test(e)), rMissingDep.stdout);

    // Malformed dependency stays an error
    const malformedDep = makePlanFolder(join(root, 'malformed-dep'), {
      phaseFiles: {
        'PHASE-01-reset.md': blockedPhase.replace('- Depends on: 1.2', '- Depends on: 1.bad'),
      },
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Setup helper | 1 | Open | | |',
        '| 1.3 | Unknown email | 1 | Open | | |',
      ],
    });
    const rMalformedDep = runCoverageCli(planScript, [malformedDep]);
    assert.equal(rMalformedDep.status, 1, rMalformedDep.stdout);
    assert.ok(rMalformedDep.json.errors.some((e) => /1\.bad/.test(e)), rMalformedDep.stdout);
  });
});

test('disposition: Claude #2 only leading dropped/removed notes are dispositions; non-leading note like "blocked: 1.2 dropped" stays non-disposed', () => {
  withTempDir((root) => {
    const dir = makePlanFolder(join(root, 'blocked-note'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | blocked: 1.2 dropped |',
        '| 1.2 | Unknown email | 1 | Open | | |',
      ],
    });
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [dir]);
      assert.equal(cli.status, 0, `non-leading dropped word in Note must not dispose 1.1: ${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json.dropped, []);
      assert.deepEqual(cli.json.assignments, { 'R1-S1': ['1.1'], 'R1-S2': ['1.2'] });
      assert.deepEqual(cli.json.missing, []);
    }

    // Bare leading "removed" still fails in v1 mode
    const bareRemoved = makePlanFolder(join(root, 'bare-removed'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | removed |',
      ],
    });
    const rBare = runCoverageCli(planScript, [bareRemoved]);
    assert.equal(rBare.status, 1, rBare.stdout);
    assert.deepEqual(rBare.json.dropped, ['1.2']);
    assert.ok(rBare.json.errors.some((e) => /removed:/i.test(e)), rBare.stdout);
  });

  const fmt = readFileSync(join(planSkillDir, 'references/plan-format.md'), 'utf8');
  assert.match(fmt, /removed: <reason>/);
  assert.match(fmt, /blocked: 1\.2 dropped|leading/i);
});

test('disposition: Claude #4 reinstatement restores dropped task when latest log wins and forbids reusing removed IDs', () => {
  withTempDir((root) => {
    // Dropped then reinstated -> 1.2 back in coverage, dropped: [], exit 0
    const reinstatedDir = makePlanFolder(join(root, 'reinstated'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
        '- 2026-12-13 11:00 1.2 reinstated. User decision: restored by user',
      ],
    });
    for (const sc of [planScript, buildScript]) {
      const cli = runCoverageCli(sc, [reinstatedDir]);
      assert.equal(cli.status, 0, `reinstated dropped task should pass: ${cli.stdout}${cli.stderr}`);
      assert.deepEqual(cli.json.dropped, []);
      assert.deepEqual(cli.json.assignments, { 'R1-S1': ['1.1'], 'R1-S2': ['1.2'] });
      assert.deepEqual(cli.json.missing, []);
      assert.deepEqual(cli.json.errors, []);
    }

    // Dropped -> reinstated -> dropped again -> latest decision wins (dropped)
    const reDroppedDir = makePlanFolder(join(root, 're-dropped'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | dropped: deferred again |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 dropped. User decision: deferred by user',
        '- 2026-12-13 11:00 1.2 reinstated. User decision: restored by user',
        '- 2026-12-13 12:00 1.2 dropped. User decision: deferred again',
      ],
    });
    const rReDrop = runCoverageCli(planScript, [reDroppedDir]);
    assert.equal(rReDrop.status, 1, rReDrop.stdout);
    assert.deepEqual(rReDrop.json.dropped, ['1.2']);
    assert.deepEqual(rReDrop.json.missing, ['R1-S2']);
    assert.deepEqual(rReDrop.json.errors, []);

    // Removed task CANNOT be reinstated (removed IDs are never reused)
    const removedReinstated = makePlanFolder(join(root, 'removed-reinstated'), {
      progressRows: [
        '| 1.1 | Valid email | 1 | Open | | |',
        '| 1.2 | Unknown email | 1 | Open | | |',
      ],
      progressLog: [
        '- 2026-12-13 10:00 1.2 removed. User decision: deleted by user',
        '- 2026-12-13 11:00 1.2 reinstated. User decision: try to reuse 1.2',
      ],
    });
    const rRemRein = runCoverageCli(planScript, [removedReinstated]);
    assert.equal(rRemRein.status, 1, rRemRein.stdout);
    assert.deepEqual(rRemRein.json.missing, ['R1-S2']);
    assert.ok(rRemRein.json.errors.some((e) => /removed.*never reused|removed.*cannot be reinstated/i.test(e)), rRemRein.stdout);
  });
});

test('delivery: Leader #4 & Claude #3 defer recovery until after gates and coverage check, re-run coverage after recovery, and pass legacy decline to mstack-build without double offer', () => {
  const raw = readFileSync(join(planSkillDir, 'references/execute-plan-template.md'), 'utf8');
  const m = raw.match(/````markdown\n([\s\S]*?)\n````/);
  assert.ok(m);
  const inside = m[1];

  const s1Start = inside.indexOf('## 1. Check the plan');
  const s2Start = inside.indexOf('## 2. Ask the user first');
  const s3Start = inside.indexOf('## 3. Workflow execution');
  const s4Start = inside.indexOf('## 4. Inline execution');
  const s1 = inside.slice(s1Start, s2Start);
  const s2 = inside.slice(s2Start, s3Start);
  const s3 = inside.slice(s3Start, s4Start);
  const s4 = inside.slice(s4Start);

  // Leader #4: scenario coverage check appears BEFORE any recovery/cherry-pick/interrupted-work steps, and recovery is deferred until after gates & mode selection
  const covIdx = s1.indexOf('Scenario coverage');
  const cherryIdx = s1.indexOf('cherry-pick');
  assert.ok(covIdx > 0, 'scenario coverage check must appear in section 1');
  assert.ok(cherryIdx < 0 || covIdx < cherryIdx, 'cherry-pick must not precede scenario coverage check in section 1');
  assert.match(s1, /defer.*recovery|read-only/i);
  // Inline execution re-runs coverage check AFTER recovery before further work
  assert.match(s4, /after recovery/i);

  // Claude #3: start file passes legacy decline to mstack-build; both mstack-build references skip repeat offer when caller passes decline
  assert.match(s2 + '\n' + s3, /pass.*decline.*mstack-build|declined.*mstack-build/i);
  const lanesIntake = readFileSync(join(buildSkillDir, 'references/lanes-intake-and-briefs.md'), 'utf8');
  const devRef = readFileSync(join(buildSkillDir, 'references/developer-brief-and-delivery.md'), 'utf8');
  assert.match(lanesIntake, /start file.*declin|caller.*declin|passed.*declin/i);
  assert.match(devRef, /start file.*declin|caller.*declin|passed.*declin/i);
});

test('shipping: Leader #5 synthetic eval fixture stages Closed task 1.1 with real code, passing test, logged commit on plan/legacy-reset branch, and self-contained inline start file', () => {
  const placeSh = join(planSkillDir, 'evals/scenario-coverage/place-files.sh');
  withTempDir((work) => {
    const run = spawnSync('bash', [placeSh], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `place-files.sh failed: ${run.stdout}${run.stderr}`);

    const branch = spawnSync('git', ['branch', '--show-current'], { cwd: work, encoding: 'utf8' });
    assert.equal(branch.status, 0);
    assert.equal(branch.stdout.trim(), 'plan/legacy-reset', 'fixture must be checked out on recorded branch plan/legacy-reset');

    const branches = spawnSync('git', ['branch', '--list', 'main'], { cwd: work, encoding: 'utf8' });
    assert.match(branches.stdout, /\bmain\b/, 'fixture must retain base branch main');

    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const testRun = spawnSync(process.execPath, ['--test'], { cwd: work, env: cleanEnv, encoding: 'utf8' });
    assert.equal(testRun.status, 0, `node --test must pass in fixture: ${testRun.stdout}${testRun.stderr}`);
    assert.match(testRun.stdout, /pass [1-9]/, `expected at least 1 passing test in fixture: ${testRun.stdout}`);

    const fixturePlan = join(work, 'docs/plans/legacy-reset');
    const prog = readFileSync(join(fixturePlan, 'progress.md'), 'utf8');
    const commitMatch = prog.match(/Commits:\s*([0-9a-f]{7,40})/);
    assert.ok(commitMatch, `progress.md must record real commit SHA for Closed task 1.1:\n${prog}`);
    const anc = spawnSync('git', ['merge-base', '--is-ancestor', commitMatch[1], 'HEAD'], { cwd: work, encoding: 'utf8' });
    assert.equal(anc.status, 0, `logged commit ${commitMatch[1]} must be an ancestor of HEAD on plan/legacy-reset`);

    const execMd = readFileSync(join(fixturePlan, 'execute-plan.md'), 'utf8');
    assert.match(execMd, /^## 1\. Check the plan$/m);
    assert.match(execMd, /^## 2\. Ask the user first$/m);
    assert.match(execMd, /Scenario upgrade declined\./);
    assert.doesNotMatch(execMd, /^Scenario coverage required:[ \t]*v1[ \t]*$/m);

    assert.equal(runCheckPlan(fixturePlan).status, 0);
    const rCov = runCoverageCli(planScript, [fixturePlan]);
    assert.equal(rCov.status, 0, rCov.stdout);
    assert.equal(rCov.json.mode, 'legacy');
  });
});

test('phase prerequisites propagate dropped and removed support through intermediate phases', () => {
  withTempDir((root) => {
    for (const disposition of ['dropped', 'removed']) {
      const support = (id, deps) => `# Phase ${id}: Setup
- Depends on: ${deps}
## Tasks
### Task ${id}.1: Setup
- Satisfies: support
- Scenarios: none (support)
- Depends on: none
`;
      const dir = makePlanFolder(join(root, disposition), {
        phasesTableRows: [
          '| 1 | phases/PHASE-01-base.md | Setup | 1 | none | cheap |',
          '| 2 | phases/PHASE-02-mid.md | Setup | 2 | 1 | cheap |',
          `| 3 | phases/PHASE-03-reset.md | Reset | 3 | ${disposition === 'dropped' ? 'none' : '2'} | cheap |`,
        ],
        phaseFiles: {
          'PHASE-01-base.md': disposition === 'removed' ? '# Phase 1: Setup\n' : support(1, 'none'),
          'PHASE-02-mid.md': support(2, disposition === 'removed' ? 'none' : '1'),
          'PHASE-03-reset.md': support(3, '2').replace('Satisfies: support', 'Satisfies: R1')
            .replace('none (support)', 'R1-S1, R1-S2'),
        },
        traceabilityRows: ['| R1 | 3.1 |'],
        progressRows: [
          `| 1.1 | Setup | 1 | Open | | ${disposition}: deferred |`,
          '| 2.1 | Setup | 2 | Open | | |',
          '| 3.1 | Setup | 3 | Open | | |',
        ],
        progressLog: [`- 2026-12-13 10:00 1.1 ${disposition}. User decision: deferred`],
      });
      const r = runCoverageCli(planScript, [dir]);
      assert.deepEqual(r.json.blocked, { '2.1': ['1.1'], '3.1': ['1.1'] }, r.stdout);
      assert.deepEqual(r.json.missing, ['R1-S1', 'R1-S2']);
      assert.equal(r.status, 1);
    }
  });
});
