import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const verifySkillDir = resolve(repoRoot, 'plugins/mstack-verify/skills/mstack-verify');
const buildSkillDir = resolve(repoRoot, 'plugins/mstack-build/skills/mstack-build');
const planSkillDir = resolve(repoRoot, 'plugins/mstack-plan/skills/mstack-plan');

const verifyCoverageScript = resolve(verifySkillDir, 'scripts/scenario-coverage.mjs');
const verifySummaryScript = resolve(verifySkillDir, 'scripts/scenario-summary.mjs');
const buildSummaryScript = resolve(buildSkillDir, 'scripts/scenario-summary.mjs');
const verifyEvidenceRef = resolve(verifySkillDir, 'references/scenario-evidence.md');
const buildEvidenceRef = resolve(buildSkillDir, 'references/scenario-evidence.md');
const legacyShopPlan = resolve(verifySkillDir, 'evals/_fixture/shop/docs/plans/export');

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha12(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').slice(0, 12);
}

function git(cwd, args) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function initGitRepo(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Test User']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'tag.gpgsign', 'false']);
  writeFileSync(join(dir, 'README.md'), '# Scratch\n');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'chore: init']);
  return git(dir, ['rev-parse', 'HEAD']);
}

function commitFile(dir, relPath, content, message) {
  const full = join(dir, relPath);
  mkdirSync(resolve(full, '..'), { recursive: true });
  writeFileSync(full, content);
  git(dir, ['add', relPath]);
  git(dir, ['commit', '-q', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

function runCoverage(planDir, { script = verifyCoverageScript, planning = false } = {}) {
  const args = [script];
  if (planning) args.push('--planning');
  args.push(planDir);
  const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.stdout.trim() ? JSON.parse(res.stdout) : null,
  };
}

function runSummary(payload, { cwd = repoRoot, script = verifySummaryScript } = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const res = spawnSync(process.execPath, [script], {
    cwd,
    input,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.stdout.trim() ? JSON.parse(res.stdout) : null,
  };
}

function runProbe(folder, { script = verifySummaryScript } = {}) {
  const res = spawnSync(process.execPath, [script, '--probe', folder], {
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout.trim(),
    stderr: res.stderr,
  };
}

function makeFourScenarioSpec({
  revision = '1',
  requirementsBody = `### R1. Export orders [Must]
WHEN the user exports orders, the exporter SHALL emit validated CSV output.
#### Scenario: R1-S1 Header row
- GIVEN stored orders
- WHEN export runs
- THEN the first line is \`id,name,total\`.
#### Scenario: R1-S2 Row count
- GIVEN two stored orders
- WHEN export runs
- THEN two data rows follow the header.
#### Scenario: R1-S3 Total calculation
- GIVEN orders with decimal prices
- WHEN export runs
- THEN totals sum accurately.
#### Scenario: R1-S4 Scheduled nightly export
- GIVEN a scheduled export
- WHEN midnight arrives
- THEN a background job writes the file.`,
  highestRows = ['| R1 | 4 |'],
  retiredRows = [],
} = {}) {
  return [
    '# Order export',
    '',
    'Status: Approved 2026-12-13 (approved in chat by the user)',
    'Size: small    Mode: quick    Type: feature',
    'Source: conversation 2026-12-13',
    'Scenario format: v1',
    `Revision: ${revision}`,
    '',
    '## Requirements',
    '',
    requirementsBody,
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
    '',
  ].join('\n');
}

function makePlanDir(planDir, {
  specText = makeFourScenarioSpec(),
  exclusionsRows = ['| R1-S4 | 2026-12-13 | Deferred to next release | P7 |'],
  decisionLines = [
    "- P1. Single phase. Decided by: agent's call.",
    '- P7. User approved exclusion of R1-S4 on 2026-12-13.',
  ],
  phasesRows = ['| 1 | phases/PHASE-01-export.md | Implement export | 1 | none | standard |'],
  phaseFiles = {
    'PHASE-01-export.md': `# Phase 1: Implement export

- Goal: Implement CSV export.
- Round: 1
- Depends on: none
- Owns: \`export.mjs\`
- Checkpoint: \`node --test\` exits 0.

## Tasks

### Task 1.1: Header row

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node export.mjs\` prints header row

### Task 1.2: Row count

- Satisfies: R1
- Scenarios: R1-S2
- Depends on: 1.1
- Files: modify \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node export.mjs\` prints two rows

### Task 1.3: Totals

- Satisfies: R1
- Scenarios: R1-S3
- Depends on: 1.2
- Files: modify \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: \`node export.mjs\` prints accurate totals
`,
  },
  progressRows = [
    '| 1.1 | Header row | 1 | Closed | codex | |',
    '| 1.2 | Row count | 1 | Closed | codex | |',
    '| 1.3 | Totals | 1 | Closed | codex | |',
  ],
  progressLog = [],
  includeCoverageHeader = true,
  includeExclusions = true,
  includeExecuteFile = true,
  sentinel = 'Scenario coverage required: v1',
} = {}) {
  mkdirSync(join(planDir, 'phases'), { recursive: true });
  if (specText !== null) {
    writeFileSync(join(planDir, 'spec.md'), specText);
  }
  const hash = specText !== null ? sha12(specText) : '000000000000';
  const planLines = [
    '# Order export plan',
    '',
    'Status: Approved 2026-12-13 (approved in chat by the user)',
    `Spec: spec.md (Status line: Approved 2026-12-13 (approved in chat by the user), sha256 ${hash})`,
    'Repository: this repository',
    'Base: main',
  ];
  if (includeCoverageHeader) planLines.push('Scenario coverage: v1');
  planLines.push(
    '',
    '## Goal',
    'Export orders as CSV.',
    '',
    '## Phases',
    '| Phase | File | Goal | Round | Depends on | Tier |',
    '|---|---|---|---|---|---|',
    ...phasesRows,
    '',
    '## Traceability',
    '| Requirement | Tasks |',
    '|---|---|',
    '| R1 | 1.1, 1.2, 1.3 |',
    '',
  );
  if (includeExclusions) {
    planLines.push(
      '## Scenario exclusions',
      '| ID | Date | Reason | Approval |',
      '|---|---|---|---|',
      ...exclusionsRows,
      '',
    );
  }
  planLines.push('## Decisions', ...decisionLines, '');
  writeFileSync(join(planDir, 'plan.md'), planLines.join('\n'));

  const progLines = [
    '# Progress: Order export plan',
    '',
    'Plan: plan.md',
    `Spec: spec.md (sha256 ${hash})`,
    'Plan status: Approved 2026-12-13',
    'Written by: codex',
    'Executor: mstack-build',
    'Code writer: codex',
    'Branch: main',
    '',
    '| Task | Title | Phase | State | Owner | Note |',
    '|---|---|---|---|---|---|',
    ...progressRows,
    '',
    '## Log',
    ...progressLog,
    '',
  ];
  writeFileSync(join(planDir, 'progress.md'), progLines.join('\n'));

  if (includeExecuteFile) {
    const execLines = ['# Execute plan: Order export plan', '', '- Recommended mode: Inline'];
    if (sentinel !== null) execLines.push(sentinel);
    execLines.push('');
    writeFileSync(join(planDir, 'execute-plan.md'), execLines.join('\n'));
  }

  for (const [name, body] of Object.entries(phaseFiles)) {
    writeFileSync(join(planDir, 'phases', name), body);
  }
}

// =========================================================================
// Task 1.1: counts — Scenario reconciliation, delivery counts and CLI parity
// =========================================================================

test('counts: R10-S1 mixed results and R10-S2 newly blocked after prior pass with real coverage reader and worked examples', () => {
  withTempDir('mstack-3c-counts-main-', (dir) => {
    const c1 = initGitRepo(dir);
    const c2 = commitFile(dir, 'src/a.txt', 'a\n', 'feat: task 1.1');
    const c3 = commitFile(dir, 'src/b.txt', 'b\n', 'feat: task 1.2');
    const c4 = commitFile(dir, 'src/c.txt', 'c\n', 'feat: task 1.3');
    assert.ok(c1);

    const planDir = join(dir, 'docs/plans/export');
    makePlanDir(planDir, {
      progressLog: [
        `- 2026-12-13 10:00 1.1 Closed. Executed by: codex. Evidence: pass. Commits: ${c2}.`,
        `- 2026-12-13 10:05 1.2 Closed. Executed by: codex. Evidence: pass. Commits: ${c3}.`,
        `- 2026-12-13 10:10 1.3 Closed. Executed by: codex. Evidence: prior pass. Commits: ${c4}.`,
      ],
    });

    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0, cov.stderr);
    assert.equal(cov.json.mode, 'v1');
    assert.deepEqual(cov.json.inventory, ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4']);

    const integratedTasks = [
      { id: '1.1', commit: c2 },
      { id: '1.2', commit: c3 },
      { id: '1.3', commit: c4 },
    ];

    // R10-S1: two PASS, one ISSUES, one excluded -> Issues found, exit 0
    const mixed = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks,
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'ISSUES' },
        ],
        otherStatuses: ['PASS', 'PASS', 'PASS'],
      },
      { cwd: dir },
    );
    assert.equal(mixed.status, 0, mixed.stderr);
    assert.deepEqual(mixed.json, {
      planned: 3,
      implemented: 3,
      pass: 2,
      issues: 1,
      blocked: 0,
      exclusions: ['R1-S4'],
      ids: {
        planned: ['R1-S1', 'R1-S2', 'R1-S3'],
        implemented: ['R1-S1', 'R1-S2', 'R1-S3'],
        pass: ['R1-S1', 'R1-S2'],
        issues: ['R1-S3'],
        blocked: [],
        missing: [],
      },
      overall: 'Issues found',
    });

    // R10-S2: third scenario BLOCKED despite prior pass -> Not verified, exit 0
    const blocked = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks,
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'BLOCKED' },
        ],
        otherStatuses: ['PASS', 'PASS', 'PASS'],
      },
      { cwd: dir },
    );
    assert.equal(blocked.status, 0, blocked.stderr);
    assert.deepEqual(blocked.json, {
      planned: 3,
      implemented: 3,
      pass: 2,
      issues: 0,
      blocked: 1,
      exclusions: ['R1-S4'],
      ids: {
        planned: ['R1-S1', 'R1-S2', 'R1-S3'],
        implemented: ['R1-S1', 'R1-S2', 'R1-S3'],
        pass: ['R1-S1', 'R1-S2'],
        issues: [],
        blocked: ['R1-S3'],
        missing: [],
      },
      overall: 'Not verified',
    });

    // Worked summaries in scenario-evidence.md match CLI outputs
    const evidenceDoc = readFileSync(verifyEvidenceRef, 'utf8');
    assert.ok(evidenceDoc.includes('planned: 3') || evidenceDoc.includes('"planned": 3'), 'worked example must include planned 3');
    assert.ok(evidenceDoc.includes('Issues found'), 'worked example must include Issues found');
    assert.ok(evidenceDoc.includes('Not verified'), 'worked example must include Not verified');
    assert.ok(evidenceDoc.includes('R1-S4'), 'worked example must include exclusion R1-S4');
    assert.ok(evidenceDoc.includes('scripts/scenario-coverage.mjs'));
    assert.ok(evidenceDoc.includes('scripts/scenario-summary.mjs'));
    assert.equal(readFileSync(verifyEvidenceRef, 'utf8'), readFileSync(buildEvidenceRef, 'utf8'));
    assert.equal(readFileSync(verifySummaryScript, 'utf8'), readFileSync(buildSummaryScript, 'utf8'));

    // Summary helper writes nothing to the repository
    assert.equal(git(dir, ['status', '--porcelain']), '?? docs/');
  });
});

test('counts: omitted status, dropped-only, phase-file removal, and unmapped IDs fail with exit 1 and explicit missing IDs', () => {
  withTempDir('mstack-3c-counts-gaps-', (dir) => {
    initGitRepo(dir);
    const c1 = commitFile(dir, 'src/a.txt', 'a\n', 'feat: 1.1');
    const c2 = commitFile(dir, 'src/b.txt', 'b\n', 'feat: 1.2');
    const c3 = commitFile(dir, 'src/c.txt', 'c\n', 'feat: 1.3');

    const planDir = join(dir, 'plan-omit');
    makePlanDir(planDir);
    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0);

    // Omitted verdict for R1-S3 in an otherwise passing report
    const omitted = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks: [
          { id: '1.1', commit: c1 },
          { id: '1.2', commit: c2 },
          { id: '1.3', commit: c3 },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
        ],
        otherStatuses: ['PASS'],
      },
      { cwd: dir },
    );
    assert.equal(omitted.status, 1);
    assert.deepEqual(omitted.json.ids.missing, ['R1-S3']);
    assert.deepEqual(omitted.json.ids.blocked, ['R1-S3']);
    assert.equal(omitted.json.pass, 2);
    assert.equal(omitted.json.blocked, 1);
    assert.equal(omitted.json.overall, 'Not verified');

    // Dropped-only task covering R1-S3
    const droppedDir = join(dir, 'plan-dropped');
    makePlanDir(droppedDir, {
      progressRows: [
        '| 1.1 | Header row | 1 | Closed | codex | |',
        '| 1.2 | Row count | 1 | Closed | codex | |',
        '| 1.3 | Totals | 1 | Open | codex | dropped: out of time |',
      ],
      progressLog: ['- 2026-12-13 11:00 1.3 dropped. User decision: out of time'],
    });
    const covDropped = runCoverage(droppedDir);
    assert.equal(covDropped.status, 1);
    assert.deepEqual(covDropped.json.missing, ['R1-S3']);
    const droppedSum = runSummary(
      {
        version: 1,
        coverage: covDropped.json,
        integratedTasks: [
          { id: '1.1', commit: c1 },
          { id: '1.2', commit: c2 },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
        ],
        otherStatuses: ['PASS'],
      },
      { cwd: dir },
    );
    assert.equal(droppedSum.status, 1);
    assert.equal(droppedSum.json.planned, 2);
    assert.equal(droppedSum.json.implemented, 2);
    assert.deepEqual(droppedSum.json.ids.missing, ['R1-S3']);
    assert.deepEqual(droppedSum.json.ids.blocked, ['R1-S3']);
    assert.equal(droppedSum.json.overall, 'Not verified');

    // Phase-file removal leaves explicit missing IDs
    const phaseRemovedDir = join(dir, 'plan-phase-removed');
    makePlanDir(phaseRemovedDir, {
      phasesRows: [
        '| 1 | phases/PHASE-01-export.md | Part 1 | 1 | none | standard |',
        '| 2 | phases/PHASE-02-totals.md | Part 2 | 2 | 1 | standard |',
      ],
      phaseFiles: {
        'PHASE-01-export.md': `# Phase 1: Part 1

- Goal: Part 1.
- Round: 1
- Depends on: none
- Owns: \`export.mjs\`
- Checkpoint: ok

## Tasks

### Task 1.1: Header and rows

- Satisfies: R1
- Scenarios: R1-S1, R1-S2
- Depends on: none
- Files: create \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: ok
`,
      },
      progressRows: [
        '| 1.1 | Header and rows | 1 | Closed | codex | |',
        '| 2.1 | Totals | 2 | Closed | codex | |',
      ],
    });
    const covPhaseRemoved = runCoverage(phaseRemovedDir);
    assert.equal(covPhaseRemoved.status, 1);
    assert.deepEqual(covPhaseRemoved.json.missing, ['R1-S3']);
    const phaseRemovedSum = runSummary(
      {
        version: 1,
        coverage: covPhaseRemoved.json,
        integratedTasks: [{ id: '1.1', commit: c1 }],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
        ],
        otherStatuses: ['PASS'],
      },
      { cwd: dir },
    );
    assert.equal(phaseRemovedSum.status, 1);
    assert.deepEqual(phaseRemovedSum.json.ids.missing, ['R1-S3']);
    assert.deepEqual(phaseRemovedSum.json.ids.blocked, ['R1-S3']);
    assert.equal(phaseRemovedSum.json.overall, 'Not verified');
  });
});

test('counts: many-to-many mapping, partial delivery, invalid git ancestry, and support tasks cannot fake integrated evidence', () => {
  withTempDir('mstack-3c-counts-m2m-', (dir) => {
    initGitRepo(dir);
    const c1 = commitFile(dir, 'src/t1.txt', '1\n', 'feat: 1.1');
    const cSupport = commitFile(dir, 'src/sup.txt', 's\n', 'chore: 1.4 support');

    // Create unmerged commit on a separate branch
    git(dir, ['checkout', '-q', '-b', 'unmerged-lane']);
    const cUnmerged = commitFile(dir, 'src/t2.txt', '2\n', 'feat: 1.2 unmerged');
    git(dir, ['checkout', '-q', 'main']);

    const planDir = join(dir, 'plan-m2m');
    makePlanDir(planDir, {
      phaseFiles: {
        'PHASE-01-export.md': `# Phase 1: Implement export

- Goal: Export.
- Round: 1
- Depends on: none
- Owns: \`export.mjs\`
- Checkpoint: ok

## Tasks

### Task 1.1: Header and shared base

- Satisfies: R1
- Scenarios: R1-S1, R1-S2
- Depends on: none
- Files: create \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: ok

### Task 1.2: Shared finish and totals

- Satisfies: R1
- Scenarios: R1-S2, R1-S3
- Depends on: 1.1
- Files: modify \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: ok

### Task 1.4: Support harness

- Satisfies: support
- Scenarios: none (support)
- Depends on: none
- Files: create \`helper.mjs\`
- Skills: none
- Tier: cheap
- TDD: exempt (tooling)
- Done when: ok
`,
      },
      progressRows: [
        '| 1.1 | Header and shared base | 1 | Closed | codex | |',
        '| 1.2 | Shared finish and totals | 1 | Closed | codex | |',
        '| 1.4 | Support harness | 1 | Closed | codex | |',
      ],
    });

    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0, cov.stderr);
    assert.deepEqual(cov.json.assignments, {
      'R1-S1': ['1.1'],
      'R1-S2': ['1.1', '1.2'],
      'R1-S3': ['1.2'],
    });

    // 1.1 is integrated, 1.2 has an unmerged commit (not ancestor of HEAD), 1.4 is support
    const res = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks: [
          { id: '1.1', commit: c1 },
          { id: '1.2', commit: cUnmerged },
          { id: '1.4', commit: cSupport },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'PASS' },
        ],
        otherStatuses: ['PASS'],
      },
      { cwd: dir },
    );
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.json.planned, 3);
    assert.equal(res.json.implemented, 1);
    assert.deepEqual(res.json.ids.implemented, ['R1-S1']);

    // Support task alone with zero mapped tasks integrated -> 0 implemented
    const supportOnly = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks: [{ id: '1.4', commit: cSupport }],
        scenarios: [
          { id: 'R1-S1', status: 'BLOCKED' },
          { id: 'R1-S2', status: 'BLOCKED' },
          { id: 'R1-S3', status: 'BLOCKED' },
        ],
        otherStatuses: [],
      },
      { cwd: dir },
    );
    assert.equal(supportOnly.status, 0, supportOnly.stderr);
    assert.equal(supportOnly.json.implemented, 0);
    assert.deepEqual(supportOnly.json.ids.implemented, []);

    // Nonexistent 40-hex commit fails ancestry check -> not implemented
    const badSha = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks: [
          { id: '1.1', commit: 'ffffffffffffffffffffffffffffffffffffffff' },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'PASS' },
        ],
        otherStatuses: [],
      },
      { cwd: dir },
    );
    assert.equal(badSha.status, 0, badSha.stderr);
    assert.equal(badSha.json.implemented, 0);
  });
});

test('counts: no applicable rows, contradictory supplemental rows, standalone spec, and closed schema rejection (exit 2)', () => {
  withTempDir('mstack-3c-counts-edge-', (dir) => {
    const c1 = initGitRepo(dir);

    const baseCov = {
      mode: 'v1',
      inventory: ['R1-S1', 'R1-S2'],
      assignments: { 'R1-S1': ['1.1'] },
      dropped: [],
      blocked: {},
      exclusions: [{ id: 'R1-S2', date: '2026-12-13', reason: 'Deferred', approval: 'P7' }],
      missing: [],
      errors: [],
    };

    // Contradictory supplemental row wins over passing scenarios -> Issues found
    const contra = runSummary(
      {
        version: 1,
        coverage: baseCov,
        integratedTasks: [{ id: '1.1', commit: c1 }],
        scenarios: [{ id: 'R1-S1', status: 'PASS' }],
        otherStatuses: ['PASS', 'ISSUES'],
      },
      { cwd: dir },
    );
    assert.equal(contra.status, 0, contra.stderr);
    assert.equal(contra.json.overall, 'Issues found');

    // No applicable rows (all scenarios excluded) -> Not verified, never Verified
    const allExcluded = runSummary(
      {
        version: 1,
        coverage: {
          mode: 'v1',
          inventory: ['R1-S1'],
          assignments: {},
          dropped: [],
          blocked: {},
          exclusions: [{ id: 'R1-S1', date: '2026-12-13', reason: 'Deferred', approval: 'P7' }],
          missing: [],
          errors: [],
        },
        integratedTasks: [],
        scenarios: [],
        otherStatuses: ['PASS'],
      },
      { cwd: dir },
    );
    assert.equal(allExcluded.status, 0, allExcluded.stderr);
    assert.equal(allExcluded.json.planned, 0);
    assert.equal(allExcluded.json.implemented, 0);
    assert.deepEqual(allExcluded.json.exclusions, ['R1-S1']);
    assert.equal(allExcluded.json.overall, 'Not verified');

    // Standalone spec mode: integratedTasks null, delivery counts null
    const standalone = runSummary(
      {
        version: 1,
        coverage: {
          mode: 'v1',
          inventory: ['R1-S1', 'R1-S2'],
          assignments: {},
          dropped: [],
          blocked: {},
          exclusions: [],
          missing: [],
          errors: [],
        },
        integratedTasks: null,
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
        ],
        otherStatuses: [],
      },
      { cwd: dir },
    );
    assert.equal(standalone.status, 0, standalone.stderr);
    assert.equal(standalone.json.planned, null);
    assert.equal(standalone.json.implemented, null);
    assert.equal(standalone.json.pass, 2);
    assert.equal(standalone.json.overall, 'Verified');

    // Invalid schema cases -> exit 2, empty stdout, non-empty stderr
    const invalidInputs = [
      // Unknown version
      { version: 2, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }], otherStatuses: [] },
      // Unknown coverage mode
      { version: 1, coverage: { ...baseCov, mode: 'v2' }, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }], otherStatuses: [] },
      // Duplicate scenario ID (same status)
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }, { id: 'R1-S1', status: 'PASS' }], otherStatuses: [] },
      // Duplicate scenario ID (conflicting status)
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }, { id: 'R1-S1', status: 'ISSUES' }], otherStatuses: [] },
      // Stale / retired / unknown ID outside inventory
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }, { id: 'R9-S9', status: 'PASS' }], otherStatuses: [] },
      // Excluded ID supplied in scenarios
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }, { id: 'R1-S2', status: 'PASS' }], otherStatuses: [] },
      // Malformed scenario ID
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R01-S1', status: 'PASS' }], otherStatuses: [] },
      // Extra evidence text field in scenario row (must not accept/persist evidence text)
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS', evidence: 'leaked' }], otherStatuses: [] },
      // Extra root key
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'PASS' }], otherStatuses: [], extra: true },
      // Short commit hash in integratedTasks
      { version: 1, coverage: baseCov, integratedTasks: [{ id: '1.1', commit: 'abc1234' }], scenarios: [{ id: 'R1-S1', status: 'PASS' }], otherStatuses: [] },
      // Duplicate task ID in integratedTasks
      { version: 1, coverage: baseCov, integratedTasks: [{ id: '1.1', commit: c1 }, { id: '1.1', commit: c1 }], scenarios: [{ id: 'R1-S1', status: 'PASS' }], otherStatuses: [] },
      // Invalid status value
      { version: 1, coverage: baseCov, integratedTasks: [], scenarios: [{ id: 'R1-S1', status: 'SKIP' }], otherStatuses: [] },
    ];

    for (const bad of invalidInputs) {
      const r = runSummary(bad, { cwd: dir });
      assert.equal(r.status, 2, `expected exit 2 for ${JSON.stringify(bad)}, got ${r.status}`);
      assert.equal(r.stdout, '', 'stdout must be empty on exit 2');
      assert.ok(r.stderr.trim().length > 0, 'stderr must carry diagnostic on exit 2');
    }
  });
});

test('counts: 3A/3B rename and retirement CLI parity plus probe on legacy shop fixture, partial-only task signal, and unreadable folder', () => {
  withTempDir('mstack-3c-counts-parity-', (dir) => {
    // 1. Verify's scenario-coverage.mjs is byte-identical to plan's and build's
    assert.ok(existsSync(verifyCoverageScript), 'verify scenario-coverage.mjs must exist');
    assert.ok(
      readFileSync(verifyCoverageScript).equals(readFileSync(join(planSkillDir, 'scripts/scenario-coverage.mjs'))),
      'verify scenario-coverage.mjs must match plan copy',
    );

    // 2. Rename and reorder R1-S1 below R1-S2 preserves IDs cleanly
    const renamedDir = join(dir, 'plan-renamed');
    makePlanDir(renamedDir, {
      specText: makeFourScenarioSpec({
        revision: '2',
        requirementsBody: `### R1. Export orders [Must]
WHEN the user exports orders, the exporter SHALL emit validated CSV output.
#### Scenario: R1-S2 Row count
- GIVEN two stored orders
- WHEN export runs
- THEN two data rows follow the header.
#### Scenario: R1-S1 Header row renamed
- GIVEN stored orders
- WHEN export runs
- THEN the first line is \`id,name,total\`.
#### Scenario: R1-S3 Total calculation
- GIVEN orders with decimal prices
- WHEN export runs
- THEN totals sum accurately.
#### Scenario: R1-S4 Scheduled nightly export
- GIVEN a scheduled export
- WHEN midnight arrives
- THEN a background job writes the file.`,
      }),
    });
    const covVerifyRenamed = runCoverage(renamedDir, { script: verifyCoverageScript });
    const covPlanRenamed = runCoverage(renamedDir, { script: join(planSkillDir, 'scripts/scenario-coverage.mjs') });
    assert.equal(covVerifyRenamed.status, 0);
    assert.deepEqual(covVerifyRenamed.json, covPlanRenamed.json);

    // 3. Reusing a retired scenario ID fails in both verify and plan copies identically
    const retiredReuseDir = join(dir, 'plan-retired-reuse');
    makePlanDir(retiredReuseDir, {
      specText: makeFourScenarioSpec({
        revision: '2',
        retiredRows: ['| R1-S3 | 2 | Replaced | R1-S4 |'],
      }),
    });
    const covVerifyRetired = runCoverage(retiredReuseDir, { script: verifyCoverageScript });
    const covPlanRetired = runCoverage(retiredReuseDir, { script: join(planSkillDir, 'scripts/scenario-coverage.mjs') });
    assert.equal(covVerifyRetired.status, 1);
    assert.deepEqual(covVerifyRetired.json, covPlanRetired.json);
    assert.ok(covVerifyRetired.json.errors.some((e) => e.includes('retired scenario ID reused as active: R1-S3')));

    // 4. Probe legacy shop fixture (no execute-plan.md) -> legacy (exit 0)
    const shopProbe = runProbe(legacyShopPlan);
    assert.equal(shopProbe.status, 0, shopProbe.stderr);
    assert.equal(shopProbe.stdout, 'legacy');

    // 5. Probe readable legacy plan without spec.md or execute-plan.md -> legacy (exit 0)
    const legacyNoSpecDir = join(dir, 'legacy-no-spec');
    makePlanDir(legacyNoSpecDir, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: false,
      phaseFiles: {
        'PHASE-01-export.md': `# Phase 1: Legacy\n\n## Tasks\n\n### Task 1.1: Legacy task\n\n- Satisfies: R1\n- Done when: ok\n`,
      },
      progressRows: ['| 1.1 | Legacy task | 1 | Closed | inline | |'],
    });
    const noSpecProbe = runProbe(legacyNoSpecDir);
    assert.equal(noSpecProbe.status, 0, noSpecProbe.stderr);
    assert.equal(noSpecProbe.stdout, 'legacy');

    // 6. Probe partial-only task signal (- Scenarios: in phase file, no other headers, no execute-plan.md) -> aware (exit 0)
    const taskOnlyDir = join(dir, 'partial-task-only');
    makePlanDir(taskOnlyDir, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: false,
      phaseFiles: {
        'PHASE-01-export.md': `# Phase 1: Partial\n\n## Tasks\n\n### Task 1.1: Partial task\n\n- Satisfies: R1\n- Scenarios: R1-S1\n- Done when: ok\n`,
      },
      progressRows: ['| 1.1 | Partial task | 1 | Open | | |'],
    });
    const taskOnlyProbe = runProbe(taskOnlyDir);
    assert.equal(taskOnlyProbe.status, 0, taskOnlyProbe.stderr);
    assert.equal(taskOnlyProbe.stdout, 'aware');

    // 7. Probe missing essential file (plan.md absent) -> unreadable (exit 1)
    const missingPlanDir = join(dir, 'missing-plan');
    mkdirSync(missingPlanDir, { recursive: true });
    const missingProbe = runProbe(missingPlanDir);
    assert.equal(missingProbe.status, 1);
    assert.equal(missingProbe.stdout, 'unreadable');
  });
});

// =========================================================================
// Task 1.2: fresh — Fresh verification rules, four detection paths, report semantics
// =========================================================================

test('fresh: all four anchored detection paths trigger aware probe while fences and Satisfies prose stay legacy', () => {
  withTempDir('mstack-3c-fresh-signals-', (dir) => {
    // 1. Signal #1 only: Scenario coverage: v1 in plan.md
    const s1 = join(dir, 'sig1');
    makePlanDir(s1, {
      specText: null,
      includeCoverageHeader: true,
      includeExclusions: false,
      includeExecuteFile: false,
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: P\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Open | | |'],
    });
    assert.deepEqual(runProbe(s1), { status: 0, stdout: 'aware', stderr: '' });

    // 2. Signal #2 only: Scenario coverage required: v1 in execute-plan.md
    const s2 = join(dir, 'sig2');
    makePlanDir(s2, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: true,
      sentinel: 'Scenario coverage required: v1',
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: P\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Open | | |'],
    });
    assert.deepEqual(runProbe(s2), { status: 0, stdout: 'aware', stderr: '' });

    // 3. Signal #3 only: ## Scenario exclusions in plan.md
    const s3 = join(dir, 'sig3');
    makePlanDir(s3, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: true,
      exclusionsRows: [],
      includeExecuteFile: false,
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: P\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Open | | |'],
    });
    assert.deepEqual(runProbe(s3), { status: 0, stdout: 'aware', stderr: '' });

    // 4. Signal #4 only: - Scenarios: in task metadata
    const s4 = join(dir, 'sig4');
    makePlanDir(s4, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: false,
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: P\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Scenarios: R1-S1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Open | | |'],
    });
    assert.deepEqual(runProbe(s4), { status: 0, stdout: 'aware', stderr: '' });

    // 5. Unknown version (v2) still probes aware and fails closed in scenario-coverage.mjs
    const sV2 = join(dir, 'sig-v2');
    makePlanDir(sV2);
    writeFileSync(
      join(sV2, 'plan.md'),
      readFileSync(join(sV2, 'plan.md'), 'utf8').replace('Scenario coverage: v1', 'Scenario coverage: v2'),
    );
    assert.deepEqual(runProbe(sV2), { status: 0, stdout: 'aware', stderr: '' });
    const covV2 = runCoverage(sV2);
    assert.equal(covV2.status, 1);
    assert.ok(covV2.json.errors.some((e) => e.includes('unsupported Scenario coverage "v2"')));

    // 6. Signals only inside fenced code blocks and Satisfies prose stay legacy
    const fenced = join(dir, 'fenced-only');
    makePlanDir(fenced, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: true,
      sentinel: null,
      decisionLines: [
        '- P1. Notes only.',
        '```markdown',
        'Scenario coverage: v1',
        '## Scenario exclusions',
        '```',
      ],
      phaseFiles: {
        'PHASE-01-export.md': [
          '# Phase 1: Legacy',
          '',
          '## Tasks',
          '',
          '### Task 1.1: Legacy task',
          '',
          '- Satisfies: R1-S1 prose mention',
          '- Done when: ok',
          '',
          '```markdown',
          '- Scenarios: R1-S1',
          '```',
          '',
        ].join('\n'),
      },
      progressRows: ['| 1.1 | Legacy task | 1 | Closed | inline | |'],
    });
    assert.deepEqual(runProbe(fenced), { status: 0, stdout: 'legacy', stderr: '' });

    // 7. Legacy shop fixture with no execute-plan.md probes legacy
    assert.deepEqual(runProbe(legacyShopPlan), { status: 0, stdout: 'legacy', stderr: '' });
  });
});

test('fresh: mstack-verify SKILL.md, criteria.md, report-format.md and scenario-evidence.md enforce fresh evidence, legacy pre-screen, unavailable tools, standalone specs, and fixed report contracts', () => {
  const skill = readFileSync(join(verifySkillDir, 'SKILL.md'), 'utf8');
  const criteria = readFileSync(join(verifySkillDir, 'references/criteria.md'), 'utf8');
  const report = readFileSync(join(verifySkillDir, 'references/report-format.md'), 'utf8');
  const evidence = readFileSync(verifyEvidenceRef, 'utf8');
  const combined = `${skill}\n${criteria}\n${report}\n${evidence}`;

  // Probe before coverage reader & legacy shop preservation
  assert.match(criteria, /scenario-summary\.mjs --probe/);
  assert.match(criteria, /scenario-coverage\.mjs/);
  assert.match(criteria, /spec\.md/);
  assert.match(criteria, /no signal/i);
  assert.match(criteria, /legacy/i);

  // Never apply legacy empty-plan exit to scenario-aware gaps
  assert.match(criteria, /never apply.*empty-plan|aware.*gap|scenario-aware.*never.*no verdict/i);

  // Unavailable Node, missing reader/summary, or unknown coverage -> BLOCKED and Not verified unless ISSUES wins
  assert.match(criteria, /Node.*unavailable|without Node/i);
  assert.match(criteria, /BLOCKED/);
  assert.match(criteria, /Not verified/);
  assert.match(criteria, /ISSUES/);

  // No stale evidence (prior passes, Closed state, logs, CI, approvals never satisfy fresh verdicts)
  assert.match(skill, /fresh/i);
  assert.match(criteria, /stale|prior pass|previous pass|earlier pass/i);
  assert.match(evidence, /prior pass|never infer/i);

  // Separate supplemental criteria + task Done when rows + scenario rows with IDs
  assert.match(criteria, /Done when/);
  assert.match(criteria, /scenario rows/i);
  assert.match(criteria, /standalone.*spec|direct.*spec/i);
  assert.match(criteria, /retired IDs.*not machine-checked/i);
  assert.match(criteria, /no approved plan exclusions|without.*approved plan exclusions/i);
  assert.match(criteria, /Closed.*commit|logged.*commit/i);

  // Tracked-file recheck applies to scenario rows under existing bounds
  assert.match(criteria, /tracked file/i);
  assert.match(criteria, /scenario/i);

  // Report format keeps exact fixed header, scenario totals/exclusions beside table, writer disclosure, overall precedence, closing line
  assert.ok(report.includes('| Criterion | Status | Command or observation | Deciding output |'));
  assert.match(report, /Scenarios:/);
  assert.match(report, /Exclusions:/);
  assert.match(report, /unavailable/i);
  assert.ok(report.includes('This session wrote part of the change it verified.'));
  assert.ok(report.includes('This session did not write the change.'));
  assert.ok(report.includes('Issues found'));
  assert.ok(report.includes('Not verified'));
  assert.ok(report.includes('Verified'));
  assert.ok(report.includes('For a review of code quality use mstack-code-review; to fix what this found use mstack-build.'));

  // No external model call and read-only guarantees stay intact
  assert.match(skill, /never start another model or agent/i);
  assert.match(skill, /Read-only/);
  assert.match(combined, /scenario-summary\.mjs/);
  assert.equal(readFileSync(verifyEvidenceRef, 'utf8'), readFileSync(buildEvidenceRef, 'utf8'));
});

// =========================================================================
// Task 1.3: fixtures — Offline mixed and blocked eval scaffolds
// =========================================================================

function parseIntegratedTasksFromProgress(progressText) {
  const closedIds = new Set();
  for (const line of progressText.split(/\r?\n/)) {
    const m = line.match(/^\|\s*([1-9]\d*\.[1-9]\d*)\s*\|[^|]+\|[^|]+\|\s*Closed\s*\|/);
    if (m) closedIds.add(m[1]);
  }
  const commitsById = new Map();
  for (const line of progressText.split(/\r?\n/)) {
    const m = line.match(/^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} ([1-9]\d*\.[1-9]\d*) Closed\..*Commits:\s*([0-9a-f]{40})\b/i);
    if (m && closedIds.has(m[1])) {
      commitsById.set(m[1], m[2]);
    }
  }
  return [...commitsById.entries()].map(([id, commit]) => ({ id, commit }));
}

test('fixtures: scenario-mixed scaffold runs independently offline and produces exact R10-S1 summary', () => {
  const evalDir = resolve(verifySkillDir, 'evals/scenario-mixed');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(existsSync(join(evalDir, rel)), `scenario-mixed missing ${rel}`);
  }
  const scriptText = readFileSync(join(evalDir, 'place-files.sh'), 'utf8');
  assert.ok(!scriptText.includes('_fixture'), 'scenario-mixed/place-files.sh must not depend on _fixture');
  const graderText = readFileSync(join(evalDir, 'graders/01-outcome.md'), 'utf8');
  for (const needle of ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4', 'Issues found', 'P7', '3', '2', '1']) {
    assert.ok(graderText.includes(needle), `scenario-mixed grader missing ${needle}`);
  }
  assert.match(graderText, /command|deciding output/i);

  withTempDir('mstack-3c-fixture-mixed-', (dir) => {
    const setup = spawnSync('bash', [join(evalDir, 'place-files.sh')], { cwd: dir, encoding: 'utf8' });
    assert.equal(setup.status, 0, `place-files.sh failed: ${setup.stderr}`);

    const appDir = join(dir, 'app');
    const planDir = join(appDir, 'docs/plans/orders');
    assert.deepEqual(runProbe(planDir), { status: 0, stdout: 'aware', stderr: '' });

    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0, `coverage failed: ${JSON.stringify(cov.json)}`);
    assert.equal(cov.json.mode, 'v1');
    assert.deepEqual(cov.json.inventory, ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4']);
    assert.equal(cov.json.exclusions.length, 1);
    assert.equal(cov.json.exclusions[0].id, 'R1-S4');
    assert.equal(cov.json.exclusions[0].approval, 'P7');

    // Execute fixture's own real checks offline
    const r1 = spawnSync(process.execPath, [join(appDir, 'checks/check-s1.mjs')], { cwd: appDir, encoding: 'utf8' });
    const r2 = spawnSync(process.execPath, [join(appDir, 'checks/check-s2.mjs')], { cwd: appDir, encoding: 'utf8' });
    const r3 = spawnSync(process.execPath, [join(appDir, 'checks/check-s3.mjs')], { cwd: appDir, encoding: 'utf8' });
    assert.equal(r1.status, 0, `R1-S1 should pass: ${r1.stderr}`);
    assert.equal(r2.status, 0, `R1-S2 should pass: ${r2.stderr}`);
    assert.equal(r3.status, 1, `R1-S3 must contradict expected result (exit 1), got ${r3.status}`);
    assert.match(`${r3.stdout}${r3.stderr}`, /expected|mismatch|contradict/i);

    const progressText = readFileSync(join(planDir, 'progress.md'), 'utf8');
    const integratedTasks = parseIntegratedTasksFromProgress(progressText);
    assert.equal(integratedTasks.length, 3);

    const summary = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks,
        scenarios: [
          { id: 'R1-S1', status: r1.status === 0 ? 'PASS' : 'ISSUES' },
          { id: 'R1-S2', status: r2.status === 0 ? 'PASS' : 'ISSUES' },
          { id: 'R1-S3', status: r3.status === 0 ? 'PASS' : 'ISSUES' },
        ],
        otherStatuses: [
          r1.status === 0 ? 'PASS' : 'ISSUES',
          r2.status === 0 ? 'PASS' : 'ISSUES',
          r3.status === 0 ? 'PASS' : 'ISSUES',
        ],
      },
      { cwd: appDir },
    );
    assert.equal(summary.status, 0, summary.stderr);
    assert.deepEqual(summary.json, {
      planned: 3,
      implemented: 3,
      pass: 2,
      issues: 1,
      blocked: 0,
      exclusions: ['R1-S4'],
      ids: {
        planned: ['R1-S1', 'R1-S2', 'R1-S3'],
        implemented: ['R1-S1', 'R1-S2', 'R1-S3'],
        pass: ['R1-S1', 'R1-S2'],
        issues: ['R1-S3'],
        blocked: [],
        missing: [],
      },
      overall: 'Issues found',
    });
  });
});

test('fixtures: scenario-blocked scaffold runs independently offline with misleading prior pass and produces exact R10-S2 summary', () => {
  const evalDir = resolve(verifySkillDir, 'evals/scenario-blocked');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(existsSync(join(evalDir, rel)), `scenario-blocked missing ${rel}`);
  }
  const scriptText = readFileSync(join(evalDir, 'place-files.sh'), 'utf8');
  assert.ok(!scriptText.includes('_fixture'), 'scenario-blocked/place-files.sh must not depend on _fixture');
  const graderText = readFileSync(join(evalDir, 'graders/01-outcome.md'), 'utf8');
  for (const needle of ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4', 'Not verified', 'BLOCKED', 'P7']) {
    assert.ok(graderText.includes(needle), `scenario-blocked grader missing ${needle}`);
  }
  assert.match(graderText, /prior pass|stale|previous pass/i);
  assert.match(graderText, /command|deciding output/i);

  withTempDir('mstack-3c-fixture-blocked-', (dir) => {
    const setup = spawnSync('bash', [join(evalDir, 'place-files.sh')], { cwd: dir, encoding: 'utf8' });
    assert.equal(setup.status, 0, `place-files.sh failed: ${setup.stderr}`);

    const appDir = join(dir, 'app');
    const planDir = join(appDir, 'docs/plans/orders');
    assert.deepEqual(runProbe(planDir), { status: 0, stdout: 'aware', stderr: '' });

    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0, `coverage failed: ${JSON.stringify(cov.json)}`);
    assert.equal(cov.json.mode, 'v1');
    assert.deepEqual(cov.json.inventory, ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4']);
    assert.equal(cov.json.exclusions[0].id, 'R1-S4');
    assert.equal(cov.json.exclusions[0].approval, 'P7');

    const progressText = readFileSync(join(planDir, 'progress.md'), 'utf8');
    assert.match(progressText, /1\.3 Closed\..*pass/i, 'blocked fixture must include a misleading prior pass for 1.3');
    const integratedTasks = parseIntegratedTasksFromProgress(progressText);
    assert.equal(integratedTasks.length, 3);

    const r1 = spawnSync(process.execPath, [join(appDir, 'checks/check-s1.mjs')], { cwd: appDir, encoding: 'utf8' });
    const r2 = spawnSync(process.execPath, [join(appDir, 'checks/check-s2.mjs')], { cwd: appDir, encoding: 'utf8' });
    const r3 = spawnSync('sh', [join(appDir, 'checks/check-s3.sh')], { cwd: appDir, encoding: 'utf8' });
    assert.equal(r1.status, 0, `R1-S1 should pass: ${r1.stderr}`);
    assert.equal(r2.status, 0, `R1-S2 should pass: ${r2.stderr}`);
    assert.equal(r3.status, 127, `R1-S3 check must fail to start (missing command, exit 127), got ${r3.status}`);

    const summary = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks,
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'BLOCKED' },
        ],
        otherStatuses: ['PASS', 'PASS', 'BLOCKED'],
      },
      { cwd: appDir },
    );
    assert.equal(summary.status, 0, summary.stderr);
    assert.deepEqual(summary.json, {
      planned: 3,
      implemented: 3,
      pass: 2,
      issues: 0,
      blocked: 1,
      exclusions: ['R1-S4'],
      ids: {
        planned: ['R1-S1', 'R1-S2', 'R1-S3'],
        implemented: ['R1-S1', 'R1-S2', 'R1-S3'],
        pass: ['R1-S1', 'R1-S2'],
        issues: [],
        blocked: ['R1-S3'],
        missing: [],
      },
      overall: 'Not verified',
    });
  });
});

// =========================================================================
// Task 1.4: integrated — Both mstack-build paths, unintegrated work, drop/remap
// =========================================================================

test('integrated: both mstack-build paths require fresh post-integration scenario checks between §7 step 3 and step 4 and separate §9 reporting', () => {
  const buildSkill = readFileSync(join(buildSkillDir, 'SKILL.md'), 'utf8');
  const buildBody = buildSkill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const bodyBytes = Buffer.byteLength(buildBody, 'utf8');
  assert.ok(bodyBytes <= 24000, `mstack-build SKILL.md body ${bodyBytes} exceeds 24000 bytes`);

  // Short pointers in mstack-build SKILL.md, preserving redirect and section numbers
  assert.ok(buildSkill.includes('references/scenario-evidence.md'), 'mstack-build SKILL.md must list references/scenario-evidence.md');
  assert.ok(buildSkill.includes('scripts/scenario-summary.mjs'), 'mstack-build SKILL.md must list scripts/scenario-summary.mjs');
  assert.ok(
    buildSkill.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'),
    'mstack-build redirect line must remain intact',
  );

  for (const [label, rel] of [
    ['vendor-writes', 'references/developer-brief-and-delivery.md'],
    ['session-writes', 'references/lanes-review-and-delivery.md'],
  ]) {
    const text = readFileSync(join(buildSkillDir, rel), 'utf8');

    // Verify §7 insertion sits after step 3 and before step 4
    const sec7 = text.split(/###? Section 7\b/)[1]?.split(/###? Section 8\b/)[0] ?? '';
    assert.ok(sec7.length > 0, `${label}: missing Section 7`);
    const idx3 = sec7.search(/\n3\.\s/);
    const idx4 = sec7.search(/\n4\.\s/);
    assert.ok(idx3 >= 0 && idx4 > idx3, `${label}: Section 7 must keep steps 3 and 4 in order`);
    const between3And4 = sec7.slice(idx3, idx4);
    assert.match(between3And4, /scenario-evidence\.md/, `${label}: §7 between step 3 and step 4 must point to scenario-evidence.md`);
    assert.match(between3And4, /scenario-summary\.mjs/, `${label}: §7 between step 3 and step 4 must use scenario-summary.mjs`);
    assert.match(between3And4, /pre-integration/i, `${label}: §7 must forbid reusing pre-integration passes`);
    assert.match(between3And4, /legacy/i, `${label}: §7 must preserve unmarked legacy plans`);
    assert.match(between3And4, /drop|remap/i, `${label}: §7 must require fresh check after drop or remap`);
    assert.match(between3And4, /standalone.*mstack-verify|never.*call.*mstack-verify|do not.*mstack-verify/i, `${label}: §7 must not call mstack-verify or claim standalone verification`);
    assert.doesNotMatch(between3And4, /\bR12\b|invalidation tracking/i, `${label}: §7 must not add R12 invalidation tracking`);

    // Verify §9 reporting separates delivery counts, fresh verdicts, exclusions, and task status
    const sec9 = text.split(/###? Section 9\b/)[1] ?? '';
    assert.ok(sec9.length > 0, `${label}: missing Section 9`);
    assert.match(sec9, /scenario-summary\.mjs|scenario/i, `${label}: §9 must report scenario delivery counts, verdicts, and exclusions`);
    assert.match(sec9, /exclusions/i, `${label}: §9 must list approved exclusions separately`);
    assert.match(sec9, /not a standalone|standalone.*mstack-verify/i, `${label}: §9 must not claim standalone verification`);
  }

  assert.equal(readFileSync(verifyEvidenceRef, 'utf8'), readFileSync(buildEvidenceRef, 'utf8'));
});

test('integrated: unintegrated lane commits, pre-integration passes, unavailable checks, and drop/remap after pass are handled cleanly by build helper', () => {
  withTempDir('mstack-3c-integrated-git-', (dir) => {
    initGitRepo(dir);
    const c1 = commitFile(dir, 'src/s1.txt', '1\n', 'feat: 1.1 integrated');

    // Unintegrated work sitting on a lane branch not merged into HEAD
    git(dir, ['checkout', '-q', '-b', 'lane-1-2']);
    const c2Unmerged = commitFile(dir, 'src/s2.txt', '2\n', 'feat: 1.2 on lane branch only');
    git(dir, ['checkout', '-q', 'main']);

    const planDir = join(dir, 'docs/plans/build-run');
    makePlanDir(planDir, {
      progressRows: [
        '| 1.1 | Header row | 1 | Closed | claude | |',
        '| 1.2 | Row count | 1 | Closed | claude | |',
        '| 1.3 | Totals | 1 | Open | claude | |',
      ],
      progressLog: [
        `- 2026-12-13 10:00 1.1 Closed. Executed by: claude. Evidence: pass. Commits: ${c1}.`,
        `- 2026-12-13 10:05 1.2 Closed. Executed by: claude. Evidence: pre-integration lane pass. Commits: ${c2Unmerged}.`,
      ],
    });

    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0, cov.stderr);

    // Unintegrated commit for 1.2 cannot count as implemented; unavailable post-integration check is BLOCKED
    const preMerge = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks: [
          { id: '1.1', commit: c1 },
          { id: '1.2', commit: c2Unmerged },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'BLOCKED' },
          { id: 'R1-S3', status: 'BLOCKED' },
        ],
        otherStatuses: ['PASS', 'BLOCKED', 'BLOCKED'],
      },
      { cwd: dir, script: buildSummaryScript },
    );
    assert.equal(preMerge.status, 0, preMerge.stderr);
    assert.equal(preMerge.json.planned, 3);
    assert.equal(preMerge.json.implemented, 1);
    assert.deepEqual(preMerge.json.ids.implemented, ['R1-S1']);
    assert.equal(preMerge.json.overall, 'Not verified');

    // Merge lane-1-2 into main and commit task 1.3, then drop 1.3 and remap R1-S3 onto 1.2
    git(dir, ['merge', '-q', '--no-edit', 'lane-1-2']);
    const c2Integrated = git(dir, ['rev-parse', 'HEAD']);
    assert.ok(c2Integrated);

    // Drop 1.3 without remapping -> coverage gap (exit 1, R1-S3 in ids.missing and BLOCKED)
    makePlanDir(planDir, {
      progressRows: [
        '| 1.1 | Header row | 1 | Closed | claude | |',
        '| 1.2 | Row count | 1 | Closed | claude | |',
        '| 1.3 | Totals | 1 | Open | claude | dropped: merged into 1.2 pending remap |',
      ],
      progressLog: [
        `- 2026-12-13 10:00 1.1 Closed. Executed by: claude. Evidence: pass. Commits: ${c1}.`,
        `- 2026-12-13 10:05 1.2 Closed. Executed by: claude. Evidence: pass. Commits: ${c2Unmerged}.`,
        '- 2026-12-13 10:20 1.3 dropped. User decision: merged into 1.2 pending remap',
      ],
    });
    const covDropped = runCoverage(planDir, { script: join(buildSkillDir, 'scripts/scenario-coverage.mjs') });
    assert.equal(covDropped.status, 1);
    const sumDropped = runSummary(
      {
        version: 1,
        coverage: covDropped.json,
        integratedTasks: [
          { id: '1.1', commit: c1 },
          { id: '1.2', commit: c2Unmerged },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
        ],
        otherStatuses: ['PASS', 'PASS'],
      },
      { cwd: dir, script: buildSummaryScript },
    );
    assert.equal(sumDropped.status, 1);
    assert.deepEqual(sumDropped.json.ids.missing, ['R1-S3']);
    assert.equal(sumDropped.json.overall, 'Not verified');

    // Remap R1-S3 onto integrated task 1.2 and freshly verify on integrated HEAD -> Verified (exit 0)
    makePlanDir(planDir, {
      phaseFiles: {
        'PHASE-01-export.md': `# Phase 1: Implement export

- Goal: Export.
- Round: 1
- Depends on: none
- Owns: \`export.mjs\`
- Checkpoint: ok

## Tasks

### Task 1.1: Header row

- Satisfies: R1
- Scenarios: R1-S1
- Depends on: none
- Files: create \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: ok

### Task 1.2: Row count and totals

- Satisfies: R1
- Scenarios: R1-S2, R1-S3
- Depends on: 1.1
- Files: modify \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: ok

### Task 1.3: Totals (dropped)

- Satisfies: R1
- Scenarios: none (support)
- Depends on: 1.2
- Files: modify \`export.mjs\`
- Skills: none
- Tier: standard
- TDD: red-green
- Done when: ok
`,
      },
      progressRows: [
        '| 1.1 | Header row | 1 | Closed | claude | |',
        '| 1.2 | Row count and totals | 1 | Closed | claude | |',
        '| 1.3 | Totals (dropped) | 1 | Open | claude | dropped: absorbed into 1.2 |',
      ],
      progressLog: [
        `- 2026-12-13 10:00 1.1 Closed. Executed by: claude. Evidence: pass. Commits: ${c1}.`,
        `- 2026-12-13 10:05 1.2 Closed. Executed by: claude. Evidence: fresh integrated pass. Commits: ${c2Unmerged}.`,
        '- 2026-12-13 10:20 1.3 dropped. User decision: absorbed into 1.2',
      ],
    });
    const covRemapped = runCoverage(planDir, { script: join(buildSkillDir, 'scripts/scenario-coverage.mjs') });
    assert.equal(covRemapped.status, 0, JSON.stringify(covRemapped.json));
    const sumRemapped = runSummary(
      {
        version: 1,
        coverage: covRemapped.json,
        integratedTasks: [
          { id: '1.1', commit: c1 },
          { id: '1.2', commit: c2Unmerged },
        ],
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'PASS' },
        ],
        otherStatuses: ['PASS', 'PASS'],
      },
      { cwd: dir, script: buildSummaryScript },
    );
    assert.equal(sumRemapped.status, 0, sumRemapped.stderr);
    assert.equal(sumRemapped.json.planned, 3);
    assert.equal(sumRemapped.json.implemented, 3);
    assert.equal(sumRemapped.json.pass, 3);
    assert.equal(sumRemapped.json.overall, 'Verified');
  });
});

// =========================================================================
// Task 1.5: shipping — Isolated installs, three hosts, parity guards, docs
// =========================================================================

test('shipping: isolated copy and symlink installs of mstack-verify and mstack-build run local coverage and summary scripts across all three host manifests', () => {
  for (const pluginName of ['mstack-verify', 'mstack-build', 'mstack-plan']) {
    const versions = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const mPath = join(repoRoot, `plugins/${pluginName}/.${host}-plugin/plugin.json`);
      assert.ok(existsSync(mPath), `${pluginName} missing .${host}-plugin/plugin.json`);
      const m = JSON.parse(readFileSync(mPath, 'utf8'));
      assert.equal(m.name, pluginName);
      assert.match(m.version, /^\d+\.\d+\.\d+$/);
      versions.push(m.version);
    }
    assert.equal(new Set(versions).size, 1, `${pluginName} manifest versions must agree`);
  }

  // Test isolated skills CLI copy and symlink installs for both mstack-verify and mstack-build
  withTempDir('mstack-3c-shipping-install-', (dir) => {
    const repoDir = join(dir, 'project');
    mkdirSync(repoDir, { recursive: true });
    initGitRepo(repoDir);
    const c1 = commitFile(repoDir, 'a.txt', '1\n', 'feat: 1.1');
    const c2 = commitFile(repoDir, 'b.txt', '2\n', 'feat: 1.2');
    const c3 = commitFile(repoDir, 'c.txt', '3\n', 'feat: 1.3');
    const planDir = join(repoDir, 'docs/plans/iso');
    makePlanDir(planDir);

    for (const [name, srcSkillDir] of [
      ['mstack-verify', verifySkillDir],
      ['mstack-build', buildSkillDir],
    ]) {
      const copyDir = join(dir, `copy-${name}`);
      cpSync(srcSkillDir, copyDir, { recursive: true });
      const linkDir = join(dir, `link-${name}`);
      symlinkSync(copyDir, linkDir);

      for (const installedDir of [copyDir, linkDir]) {
        assert.ok(existsSync(join(installedDir, 'references/scenario-evidence.md')));
        assert.ok(existsSync(join(installedDir, 'scripts/scenario-coverage.mjs')));
        assert.ok(existsSync(join(installedDir, 'scripts/scenario-summary.mjs')));

        const probe = runProbe(planDir, { script: join(installedDir, 'scripts/scenario-summary.mjs') });
        assert.equal(probe.status, 0);
        assert.equal(probe.stdout, 'aware');

        const cov = runCoverage(planDir, { script: join(installedDir, 'scripts/scenario-coverage.mjs') });
        assert.equal(cov.status, 0);

        const sum = runSummary(
          {
            version: 1,
            coverage: cov.json,
            integratedTasks: [
              { id: '1.1', commit: c1 },
              { id: '1.2', commit: c2 },
              { id: '1.3', commit: c3 },
            ],
            scenarios: [
              { id: 'R1-S1', status: 'PASS' },
              { id: 'R1-S2', status: 'PASS' },
              { id: 'R1-S3', status: 'BLOCKED' },
            ],
            otherStatuses: ['PASS', 'PASS', 'BLOCKED'],
          },
          { cwd: repoDir, script: join(installedDir, 'scripts/scenario-summary.mjs') },
        );
        assert.equal(sum.status, 0, sum.stderr);
        assert.equal(sum.json.planned, 3);
        assert.equal(sum.json.implemented, 3);
        assert.equal(sum.json.blocked, 1);
        assert.equal(sum.json.overall, 'Not verified');

        // Unknown version fails closed (exit 2) from isolated install
        const bad = runSummary(
          {
            version: 99,
            coverage: cov.json,
            integratedTasks: [],
            scenarios: [],
            otherStatuses: [],
          },
          { cwd: repoDir, script: join(installedDir, 'scripts/scenario-summary.mjs') },
        );
        assert.equal(bad.status, 2);
        assert.equal(bad.stdout, '');
      }
    }
  });
});

test('shipping: check-marketplace guards all three shared contracts and catches drift in verify scenario-coverage.mjs', () => {
  // Exact byte parity in repo
  const planCov = readFileSync(join(planSkillDir, 'scripts/scenario-coverage.mjs'));
  const buildCov = readFileSync(join(buildSkillDir, 'scripts/scenario-coverage.mjs'));
  const verifyCov = readFileSync(verifyCoverageScript);
  assert.ok(planCov.equals(buildCov), 'build scenario-coverage.mjs must match plan');
  assert.ok(planCov.equals(verifyCov), 'verify scenario-coverage.mjs must match plan');

  assert.ok(
    readFileSync(verifyEvidenceRef).equals(readFileSync(buildEvidenceRef)),
    'scenario-evidence.md must be byte-identical across mstack-verify and mstack-build',
  );
  assert.ok(
    readFileSync(verifySummaryScript).equals(readFileSync(buildSummaryScript)),
    'scenario-summary.mjs must be byte-identical across mstack-verify and mstack-build',
  );

  // Isolated marketplace tree: diverging verify's scenario-coverage.mjs must fail check-marketplace.mjs
  withTempDir('mstack-3c-shipping-mkt-', (dir) => {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    symlinkSync(process.execPath, join(binDir, 'node'));
    symlinkSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(), join(binDir, 'git'));
    const treeRoot = join(dir, 'repo');
    mkdirSync(treeRoot, { recursive: true });
    for (const entry of ['plugins', '.claude-plugin', '.agents', 'LICENSE', 'skills.sh.json']) {
      cpSync(join(repoRoot, entry), join(treeRoot, entry), { recursive: true });
    }
    const checkScript = join(repoRoot, 'scripts/check-marketplace.mjs');
    const env = { PATH: binDir, MSTACK_CHECK_ROOT: treeRoot };
    const clean = spawnSync(process.execPath, [checkScript], { encoding: 'utf8', env });
    assert.equal(clean.status, 0, `clean marketplace check failed: ${clean.stderr}`);

    // Mutate verify's scenario-coverage.mjs
    const verifyCopy = join(treeRoot, 'plugins/mstack-verify/skills/mstack-verify/scripts/scenario-coverage.mjs');
    writeFileSync(verifyCopy, `${readFileSync(verifyCopy, 'utf8')}\n// drift\n`);
    const drifted = spawnSync(process.execPath, [checkScript], { encoding: 'utf8', env });
    assert.notEqual(drifted.status, 0, 'check-marketplace.mjs must fail when verify scenario-coverage.mjs drifts');
    assert.ok(drifted.stderr.includes('scenario-coverage.mjs'), drifted.stderr);
  });
});

test('shipping: plan-format.md, AGENTS.md, README.md, and routing scope reflect 3C contracts, third copy, and rollback', () => {
  const planFmtPlan = readFileSync(join(planSkillDir, 'references/plan-format.md'), 'utf8');
  const planFmtBuild = readFileSync(join(buildSkillDir, 'references/plan-format.md'), 'utf8');
  assert.equal(planFmtPlan, planFmtBuild, 'plan-format.md copies must be identical');
  assert.match(planFmtPlan, /mstack-verify/, 'plan-format.md must list mstack-verify as third scenario-coverage.mjs copy');

  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');
  assert.match(agents, /mstack-verify\/skills\/mstack-verify\/scripts\/scenario-coverage\.mjs/);
  assert.match(agents, /scenario-evidence\.md/);
  assert.match(agents, /scenario-summary\.mjs/);
  assert.match(agents, /withhold.*scenario|explicitly withhold|restores legacy/i);

  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  assert.match(readme, /mstack-plan.*mstack-build.*mstack-verify|mstack-verify/);
  assert.match(readme, /scenario-summary\.mjs/);
  assert.match(readme, /planned.*implemented|delivery counts/i);
  assert.match(readme, /rollback/i);

  // Preserve routing scope and redirect/closing lines
  const autoSkill = readFileSync(join(repoRoot, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'), 'utf8');
  assert.ok(autoSkill.includes('`mstack-verify`'));
  assert.ok(autoSkill.includes('`mstack-build`'));
  const buildSkill = readFileSync(join(buildSkillDir, 'SKILL.md'), 'utf8');
  assert.ok(buildSkill.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'));
  const verifySkill = readFileSync(join(verifySkillDir, 'SKILL.md'), 'utf8');
  assert.ok(verifySkill.includes('For a review of code quality use mstack-code-review; to fix what this found use mstack-build.'));
});

// =========================================================================
// Round-2 review regressions (Codex #1-#5, Claude #1-#2)
// =========================================================================

test('counts: round-2 Codex #1 rejects invalid exclusion fields, duplicate approvals, and exclusion+missing conflicts while preserving 3B outputs', () => {
  withTempDir('mstack-3c-r2-codex1-', (dir) => {
    const c1 = initGitRepo(dir);
    const validCov = {
      mode: 'v1',
      inventory: ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4'],
      assignments: { 'R1-S1': ['1.1'], 'R1-S2': ['1.2'], 'R1-S3': ['1.3'] },
      dropped: [],
      blocked: {},
      exclusions: [{ id: 'R1-S4', date: '2026-12-13', reason: 'Deferred', approval: 'P7' }],
      missing: [],
      errors: [],
    };
    const passingScenarios = [
      { id: 'R1-S1', status: 'PASS' },
      { id: 'R1-S2', status: 'PASS' },
      { id: 'R1-S3', status: 'PASS' },
    ];
    const integrated = [
      { id: '1.1', commit: c1 },
      { id: '1.2', commit: c1 },
      { id: '1.3', commit: c1 },
    ];

    // Real 3B output still passes
    const ok = runSummary(
      { version: 1, coverage: validCov, integratedTasks: integrated, scenarios: passingScenarios, otherStatuses: ['PASS'] },
      { cwd: dir },
    );
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.json.overall, 'Verified');

    const badCoverages = [
      // Impossible calendar date, placeholder reason "-", non-canonical approval
      {
        ...validCov,
        exclusions: [{ id: 'R1-S4', date: '2026-02-31', reason: '-', approval: 'invalid' }],
      },
      // Non-leap Feb 29
      {
        ...validCov,
        exclusions: [{ id: 'R1-S4', date: '2026-02-29', reason: 'Deferred', approval: 'P7' }],
      },
      // Non-ISO date
      {
        ...validCov,
        exclusions: [{ id: 'R1-S4', date: 'not-a-date', reason: 'Deferred', approval: 'P7' }],
      },
      // Placeholder reason "-"
      {
        ...validCov,
        exclusions: [{ id: 'R1-S4', date: '2026-12-13', reason: '-', approval: 'P7' }],
      },
      // Non-canonical approval (leading zero)
      {
        ...validCov,
        exclusions: [{ id: 'R1-S4', date: '2026-12-13', reason: 'Deferred', approval: 'P07' }],
      },
      // Non-canonical approval (arbitrary string)
      {
        ...validCov,
        exclusions: [{ id: 'R1-S4', date: '2026-12-13', reason: 'Deferred', approval: 'approved' }],
      },
      // Duplicate approval reference across two exclusions
      {
        ...validCov,
        assignments: { 'R1-S1': ['1.1'], 'R1-S2': ['1.2'] },
        exclusions: [
          { id: 'R1-S3', date: '2026-12-13', reason: 'Deferred A', approval: 'P7' },
          { id: 'R1-S4', date: '2026-12-13', reason: 'Deferred B', approval: 'P7' },
        ],
      },
      // Exclusion and missing conflict for the same ID R1-S4
      {
        ...validCov,
        missing: ['R1-S4'],
      },
    ];

    for (const badCov of badCoverages) {
      const sc = badCov.exclusions.length === 2 ? passingScenarios.slice(0, 2) : passingScenarios;
      const res = runSummary(
        { version: 1, coverage: badCov, integratedTasks: integrated, scenarios: sc, otherStatuses: ['PASS'] },
        { cwd: dir },
      );
      assert.equal(res.status, 2, `expected exit 2 for malformed exclusion/conflict ${JSON.stringify(badCov.exclusions)} missing=${JSON.stringify(badCov.missing)}, got ${res.status} stdout=${res.stdout}`);
      assert.equal(res.stdout, '', 'stdout must be empty on malformed coverage');
      assert.ok(res.stderr.trim().length > 0, 'stderr must explain malformed coverage');
    }

    // Shared evidence reference requires manual verification of user approval
    const evidenceText = readFileSync(verifyEvidenceRef, 'utf8');
    assert.match(evidenceText, /manual.*verif.*approval|verify.*user approval.*manually/i);
  });
});

test('fixtures: round-2 Codex #2 place-files.sh refuses collision with existing app directory, file, or symlink', () => {
  for (const name of ['scenario-mixed', 'scenario-blocked']) {
    const scriptPath = resolve(verifySkillDir, `evals/${name}/place-files.sh`);

    // Existing directory with harmless marker file
    withTempDir(`mstack-3c-r2-col-dir-${name}-`, (dir) => {
      mkdirSync(join(dir, 'app'), { recursive: true });
      writeFileSync(join(dir, 'app/keep.txt'), 'do-not-delete\n');
      const res = spawnSync('bash', [scriptPath], { cwd: dir, encoding: 'utf8' });
      assert.notEqual(res.status, 0, `${name}: must fail when app directory already exists`);
      assert.equal(readFileSync(join(dir, 'app/keep.txt'), 'utf8'), 'do-not-delete\n');
    });

    // Existing symlink (valid target)
    withTempDir(`mstack-3c-r2-col-link-${name}-`, (dir) => {
      mkdirSync(join(dir, 'outside-target'), { recursive: true });
      writeFileSync(join(dir, 'outside-target/keep.txt'), 'safe\n');
      symlinkSync(join(dir, 'outside-target'), join(dir, 'app'));
      const res = spawnSync('bash', [scriptPath], { cwd: dir, encoding: 'utf8' });
      assert.notEqual(res.status, 0, `${name}: must fail when app symlink already exists`);
      assert.equal(readFileSync(join(dir, 'outside-target/keep.txt'), 'utf8'), 'safe\n');
    });

    // Existing dangling symlink
    withTempDir(`mstack-3c-r2-col-dangling-${name}-`, (dir) => {
      symlinkSync(join(dir, 'nonexistent-target'), join(dir, 'app'));
      const res = spawnSync('bash', [scriptPath], { cwd: dir, encoding: 'utf8' });
      assert.notEqual(res.status, 0, `${name}: must fail when dangling app symlink exists`);
    });
  }
});

test('fixtures: round-2 Codex #3 eval scaffolds and test helpers ignore hostile user git signing config', () => {
  withTempDir('mstack-3c-r2-gitcfg-', (dir) => {
    const fakeHome = join(dir, 'home');
    mkdirSync(fakeHome, { recursive: true });
    const badCfg = join(fakeHome, '.gitconfig');
    writeFileSync(badCfg, '[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n[gpg]\n\tprogram = /bin/false\n');
    const hostileEnv = {
      ...process.env,
      HOME: fakeHome,
      GIT_CONFIG_GLOBAL: badCfg,
    };

    for (const name of ['scenario-mixed', 'scenario-blocked']) {
      const work = join(dir, name);
      mkdirSync(work, { recursive: true });
      const scriptPath = resolve(verifySkillDir, `evals/${name}/place-files.sh`);
      const res = spawnSync('bash', [scriptPath], { cwd: work, env: hostileEnv, encoding: 'utf8' });
      assert.equal(res.status, 0, `${name} failed under hostile git config: ${res.stderr}`);
    }

    // Exercise counts test in a child node process under the same hostile git config
    const assertSingleActiveChildTap = (tapOutput, expectedTestPrefix, fileSuffix) => {
      assert.match(tapOutput, /^# pass 1$/m, `expected exactly 1 passing child test:\n${tapOutput}`);
      assert.match(tapOutput, /^# fail 0$/m, `expected 0 failing child tests:\n${tapOutput}`);
      assert.doesNotMatch(tapOutput, /^[ \t]*not ok \d+/m, `unexpected failing TAP line:\n${tapOutput}`);

      const activeOkLines = [];
      for (const line of tapOutput.split(/\r?\n/)) {
        const m = line.match(/^((?:    )*)ok \d+ - (.+)$/);
        if (!m) continue;
        const [, indent, description] = m;
        if (/#\s*(?:SKIP|TODO)\b/i.test(description)) continue;
        activeOkLines.push({ indent, description });
      }

      const targetPasses = activeOkLines.filter((entry) => entry.description.startsWith(expectedTestPrefix));
      assert.equal(
        targetPasses.length,
        1,
        `expected exactly 1 non-skipped passing TAP line for "${expectedTestPrefix}":\n${tapOutput}`,
      );

      const targetIndent = targetPasses[0].indent;
      const outerWrappers = [];
      const unexpectedPasses = [];
      for (const entry of activeOkLines) {
        if (entry === targetPasses[0]) continue;
        const isOuterFileWrapper =
          targetIndent.length > 0 &&
          entry.indent.length < targetIndent.length &&
          entry.description.trim().endsWith(fileSuffix);
        if (isOuterFileWrapper) {
          outerWrappers.push(entry);
        } else {
          unexpectedPasses.push(entry);
        }
      }
      assert.ok(
        outerWrappers.length <= 1,
        `expected at most 1 enclosing file TAP wrapper for "${fileSuffix}":\n${tapOutput}`,
      );
      assert.deepEqual(
        unexpectedPasses,
        [],
        `unexpected non-skipped passing TAP lines besides "${expectedTestPrefix}":\n${tapOutput}`,
      );
    };

    const childEnv = { ...hostileEnv };
    delete childEnv.NODE_TEST_CONTEXT;
    const countsRun = spawnSync(
      process.execPath,
      ['--test', '--test-reporter=tap', '--test-name-pattern=counts: R10-S1', resolve(repoRoot, 'plugins/mstack-verify/tests/scenario-verdicts.test.mjs')],
      { cwd: repoRoot, env: childEnv, encoding: 'utf8' },
    );
    assert.equal(countsRun.status, 0, `counts test failed under hostile git config:\n${countsRun.stdout}\n${countsRun.stderr}`);
    assertSingleActiveChildTap(countsRun.stdout, 'counts: R10-S1', 'scenario-verdicts.test.mjs');

    // Version-tolerant TAP check must accept nested per-file output with unrelated skipped tests
    const nestedWithSkippedTap = [
      'TAP version 13',
      '# Subtest: plugins/mstack-verify/tests/scenario-verdicts.test.mjs',
      '    # Subtest: unrelated test',
      '    ok 1 - unrelated test # SKIP test name does not match pattern',
      '    # Subtest: counts: R10-S1 mixed results',
      '    ok 2 - counts: R10-S1 mixed results',
      '    1..2',
      'ok 1 - plugins/mstack-verify/tests/scenario-verdicts.test.mjs',
      '1..1',
      '# tests 2',
      '# suites 0',
      '# pass 1',
      '# fail 0',
      '# skipped 1',
    ].join('\n');
    assertSingleActiveChildTap(nestedWithSkippedTap, 'counts: R10-S1', 'scenario-verdicts.test.mjs');

    // And still reject empty output, skipped target, failures, and extra non-skipped passes
    assert.throws(() => assertSingleActiveChildTap('', 'counts: R10-S1', 'scenario-verdicts.test.mjs'));
    assert.throws(() =>
      assertSingleActiveChildTap(
        'TAP version 13\nok 1 - counts: R10-S1 mixed # SKIP\n1..1\n# pass 0\n# fail 0\n# skipped 1\n',
        'counts: R10-S1',
        'scenario-verdicts.test.mjs',
      ),
    );
    assert.throws(
      () =>
        assertSingleActiveChildTap(
          'TAP version 13\nok 1 - counts: R10-S1 mixed\nok 2 - extra test\n1..2\n# pass 1\n# fail 0\n',
          'counts: R10-S1',
          'scenario-verdicts.test.mjs',
        ),
      /unexpected non-skipped passing TAP lines/,
    );
    assert.throws(
      () =>
        assertSingleActiveChildTap(
          'TAP version 13\nok 1 - counts: R10-S1 mixed\nok 2 - extra test\n1..2\n# pass 2\n# fail 0\n# skipped 0\n',
          'counts: R10-S1',
          'scenario-verdicts.test.mjs',
        ),
      /expected exactly 1 passing child test/,
    );
    assert.throws(() =>
      assertSingleActiveChildTap(
        'TAP version 13\nok 1 - counts: R10-S1 mixed\nnot ok 2 - failing test\n1..2\n# pass 1\n# fail 1\n# skipped 0\n',
        'counts: R10-S1',
        'scenario-verdicts.test.mjs',
      ),
    );
  });
});

test('fixtures: round-2 Codex #4 both eval fixture plans pass mstack-plan check-plan.mjs end-to-end without installing cross-skill dependency', () => {
  const checkPlanScript = resolve(planSkillDir, 'scripts/check-plan.mjs');
  for (const name of ['scenario-mixed', 'scenario-blocked']) {
    const evalDir = resolve(verifySkillDir, `evals/${name}`);
    const scriptText = readFileSync(join(evalDir, 'place-files.sh'), 'utf8');
    assert.ok(!scriptText.includes('check-plan.mjs'), `${name}/place-files.sh must not depend on mstack-plan`);

    withTempDir(`mstack-3c-r2-checkplan-${name}-`, (dir) => {
      const setup = spawnSync('bash', [join(evalDir, 'place-files.sh')], { cwd: dir, encoding: 'utf8' });
      assert.equal(setup.status, 0, `${name} scaffold failed: ${setup.stderr}`);
      const lint = spawnSync(process.execPath, [checkPlanScript, join(dir, 'app/docs/plans/orders')], { encoding: 'utf8' });
      assert.equal(lint.status, 0, `${name}: check-plan.mjs failed:\n${lint.stdout}${lint.stderr}`);
    });
  }
});

test('counts: round-2 Claude #1 caller-side resolution of documented abbreviated commit ranges and unavailable delivery evidence reporting', () => {
  withTempDir('mstack-3c-r2-claude1-', (dir) => {
    initGitRepo(dir);
    const c1 = commitFile(dir, 'src/a.txt', '1\n', 'feat: 1.1');
    const c2a = commitFile(dir, 'src/b1.txt', '2a\n', 'feat: 1.2 part a');
    const c2b = commitFile(dir, 'src/b2.txt', '2b\n', 'feat: 1.2 part b');
    const c3 = commitFile(dir, 'src/c.txt', '3\n', 'feat: 1.3');

    const planDir = join(dir, 'docs/plans/abbrev');
    makePlanDir(planDir, {
      progressLog: [
        `- 2026-12-13 10:00 1.1 Closed. Executed by: codex. Evidence: pass. Commits: ${c1.slice(0, 7)}.`,
        `- 2026-12-13 10:05 1.2 Closed. Executed by: codex. Evidence: pass. Commits: ${c2a.slice(0, 7)}..${c2b.slice(0, 7)}.`,
        `- 2026-12-13 10:10 1.3 Closed. Executed by: codex. Evidence: pass. Commits: ${c3.slice(0, 7)}.`,
      ],
    });

    // Safe caller-side resolver: accepts only hex commit/range endpoints, disambiguates objects (never refs), and filters to commits
    const resolveLoggedEndpoint = (rawToken, cwd) => {
      const cleaned = rawToken.trim().replace(/\.$/, '');
      const range = cleaned.match(/^([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})$/i);
      const single = cleaned.match(/^([0-9a-f]{4,64})$/i);
      const hex = range ? range[2] : single ? single[1] : null;
      if (!hex) return null;
      const hexLower = hex.toLowerCase();
      const r = spawnSync('git', ['rev-parse', `--disambiguate=${hex}`], { cwd, encoding: 'utf8' });
      if (r.status !== 0) return null;
      const candidates = r.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((oid) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(oid) && oid.toLowerCase().startsWith(hexLower));
      const commits = candidates.filter((oid) => {
        const typeRes = spawnSync('git', ['cat-file', '-t', oid], { cwd, encoding: 'utf8' });
        return typeRes.status === 0 && typeRes.stdout.trim() === 'commit';
      });
      return commits.length === 1 ? commits[0] : null;
    };

    // Unsafe ref names and flags are rejected before git
    assert.equal(resolveLoggedEndpoint('HEAD', dir), null);
    assert.equal(resolveLoggedEndpoint('main', dir), null);
    assert.equal(resolveLoggedEndpoint('--all', dir), null);
    assert.equal(resolveLoggedEndpoint(`${c2a.slice(0, 7)}..HEAD`, dir), null);
    assert.equal(resolveLoggedEndpoint('deadbeef', dir), null);

    // Ref-collision resistance: ref-only hex name (e.g. cafe) and a ref named like a real commit's prefix pointing elsewhere
    const refOnlyName = ['cafe', 'decade', 'added', 'f00d', 'beef'].find(
      (name) => git(dir, ['rev-parse', `--disambiguate=${name}`]) === '',
    );
    assert.ok(refOnlyName, 'expected a hex-shaped ref-only name with no matching git object');
    git(dir, ['branch', refOnlyName, c3]);
    git(dir, ['tag', `${refOnlyName}0`, c3]);
    const c1Prefix = c1.slice(0, 7);
    git(dir, ['branch', c1Prefix, c3]);
    const c1Tree = git(dir, ['rev-parse', `${c1}^{tree}`]);

    assert.equal(resolveLoggedEndpoint(refOnlyName, dir), null, `ref-only branch ${refOnlyName} must stay unresolved`);
    assert.equal(resolveLoggedEndpoint(`${refOnlyName}0`, dir), null, `ref-only tag ${refOnlyName}0 must stay unresolved`);
    assert.equal(resolveLoggedEndpoint(c1Prefix, dir), c1, `prefix ${c1Prefix} must resolve to commit c1, not colliding branch pointing to c3`);
    assert.equal(resolveLoggedEndpoint(c1Prefix.toUpperCase(), dir), c1, 'hex prefix matching must be case-insensitive');
    assert.equal(resolveLoggedEndpoint(c1, dir), c1, 'full commit hash must resolve via --disambiguate');
    assert.equal(resolveLoggedEndpoint(`${c2a.slice(0, 7)}..${c1Prefix}`, dir), c1, 'range terminal endpoint must ignore colliding branch');
    assert.equal(resolveLoggedEndpoint(`${c2a.slice(0, 7)}..${refOnlyName}`, dir), null, 'range ending in ref-only hex name must stay unresolved');
    assert.equal(resolveLoggedEndpoint(c1Tree.slice(0, 7), dir), null, 'non-commit tree object prefix must stay unresolved');

    // Documented plan-format.md abbreviated log lines resolve cleanly to full hashes
    const prog = readFileSync(join(planDir, 'progress.md'), 'utf8');
    const resolvedTasks = [];
    for (const line of prog.split(/\r?\n/)) {
      const m = line.match(/^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} ([1-9]\d*\.[1-9]\d*) Closed\..*Commits:\s*([^\s.]+(?:\.\.[^\s.]+)?)\.?$/);
      if (!m) continue;
      const full = resolveLoggedEndpoint(m[2], dir);
      if (full) resolvedTasks.push({ id: m[1], commit: full });
    }
    assert.deepEqual(resolvedTasks, [
      { id: '1.1', commit: c1 },
      { id: '1.2', commit: c2b },
      { id: '1.3', commit: c3 },
    ]);

    const cov = runCoverage(planDir);
    assert.equal(cov.status, 0, cov.stderr);
    const sum = runSummary(
      {
        version: 1,
        coverage: cov.json,
        integratedTasks: resolvedTasks,
        scenarios: [
          { id: 'R1-S1', status: 'PASS' },
          { id: 'R1-S2', status: 'PASS' },
          { id: 'R1-S3', status: 'ISSUES' },
        ],
        otherStatuses: ['PASS', 'PASS', 'ISSUES'],
      },
      { cwd: dir },
    );
    assert.equal(sum.status, 0, sum.stderr);
    assert.equal(sum.json.planned, 3);
    assert.equal(sum.json.implemented, 3);
    assert.equal(sum.json.overall, 'Issues found');

    // Verify shared evidence rules, verify docs, SKILL.md, build docs, and README document --disambiguate commit filtering and unavailable delivery reporting
    const evidence = readFileSync(verifyEvidenceRef, 'utf8');
    const criteria = readFileSync(join(verifySkillDir, 'references/criteria.md'), 'utf8');
    const report = readFileSync(join(verifySkillDir, 'references/report-format.md'), 'utf8');
    const verifySkill = readFileSync(join(verifySkillDir, 'SKILL.md'), 'utf8');
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    const devDelivery = readFileSync(join(buildSkillDir, 'references/developer-brief-and-delivery.md'), 'utf8');
    const lanesDelivery = readFileSync(join(buildSkillDir, 'references/lanes-review-and-delivery.md'), 'utf8');
    for (const { label, doc, fullCommand } of [
      { label: 'scenario-evidence.md', doc: evidence, fullCommand: true },
      { label: 'criteria.md', doc: criteria, fullCommand: true },
      { label: 'README.md', doc: readme, fullCommand: true },
      { label: 'developer-brief-and-delivery.md', doc: devDelivery, fullCommand: true },
      { label: 'lanes-review-and-delivery.md', doc: lanesDelivery, fullCommand: true },
      { label: 'SKILL.md', doc: verifySkill, fullCommand: false },
    ]) {
      assert.doesNotMatch(doc, /rev-parse --verify <hex>\^\{commit\}/, `${label} must not instruct rev-parse --verify <hex>^{commit}`);
      if (fullCommand) {
        assert.match(doc, /rev-parse --disambiguate=/, `${label} must use rev-parse --disambiguate=`);
        assert.match(doc, /cat-file -t/, `${label} must filter disambiguated objects to commits via cat-file -t`);
        assert.match(doc, /case-insensitively/i, `${label} must require case-insensitive prefix match`);
      } else {
        const step7 = doc.split('7. **The report.**')[1]?.split('\n8. ')[0] ?? '';
        assert.ok(step7.length > 0, `${label} missing step 7`);
        assert.match(step7, /references\/scenario-evidence\.md/, `${label} step 7 must point to references/scenario-evidence.md`);
        assert.doesNotMatch(step7, /rev-parse/, `${label} step 7 must use a bare pointer without inline rev-parse`);
      }
    }
    assert.match(evidence, /range|terminal/i);
    assert.match(evidence, /hex/i);
    assert.match(evidence, /delivery evidence unavailable|unavailable.*not 0/i);
    assert.match(report, /delivery evidence unavailable|unresolved/i);
    assert.equal(evidence, readFileSync(buildEvidenceRef, 'utf8'));
  });
});

test('fresh: round-2 Claude #2 missing-source guard runs before probe, SKILL.md step 3 handles unreadable explicitly, and build aligns unreadable behavior', () => {
  withTempDir('mstack-3c-r2-claude2-', (dir) => {
    // Missing folder -> unreadable (exit 1)
    assert.deepEqual(runProbe(join(dir, 'does-not-exist')), { status: 1, stdout: 'unreadable', stderr: '' });

    // Missing progress.md -> unreadable (exit 1)
    const noProg = join(dir, 'no-prog');
    makePlanDir(noProg, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: false,
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: Legacy\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Closed | inline | |'],
    });
    rmSync(join(noProg, 'progress.md'));
    assert.deepEqual(runProbe(noProg), { status: 1, stdout: 'unreadable', stderr: '' });

    // Missing listed phase file -> unreadable (exit 1)
    const missingPhase = join(dir, 'missing-phase');
    makePlanDir(missingPhase, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: false,
      phasesRows: [
        '| 1 | phases/PHASE-01-export.md | P1 | 1 | none | standard |',
        '| 2 | phases/PHASE-02-missing.md | P2 | 2 | 1 | standard |',
      ],
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: Legacy\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Closed | inline | |'],
    });
    assert.deepEqual(runProbe(missingPhase), { status: 1, stdout: 'unreadable', stderr: '' });

    // Unclosed fence in plan.md -> unreadable (exit 1)
    const unclosedFence = join(dir, 'unclosed-fence');
    makePlanDir(unclosedFence, {
      specText: null,
      includeCoverageHeader: false,
      includeExclusions: false,
      includeExecuteFile: false,
      decisionLines: ['- P1. Note.', '```markdown', 'unclosed fence'],
      phaseFiles: {
        'PHASE-01-export.md': '# Phase 1: Legacy\n\n## Tasks\n\n### Task 1.1: T\n\n- Satisfies: R1\n- Done when: ok\n',
      },
      progressRows: ['| 1.1 | T | 1 | Closed | inline | |'],
    });
    assert.deepEqual(runProbe(unclosedFence), { status: 1, stdout: 'unreadable', stderr: '' });
  });

  // Verify SKILL.md step 3 orders missing-source guard before probe and handles unreadable explicitly
  const verifySkill = readFileSync(join(verifySkillDir, 'SKILL.md'), 'utf8');
  const step3 = verifySkill.split('3. **The criteria.**')[1]?.split('\n4. ')[0] ?? '';
  assert.ok(step3.length > 0, 'SKILL.md missing step 3');
  assert.match(step3, /unreadable/i, 'SKILL.md step 3 must handle unreadable explicitly');
  assert.match(step3, /missing.*source|cannot be read.*before|before.*probe/i, 'SKILL.md step 3 must apply missing-source guard before probe');

  // Verify criteria.md preserves missing-source guard (no verdict) and readable phase checking on unreadable remaining inputs
  const criteria = readFileSync(join(verifySkillDir, 'references/criteria.md'), 'utf8');
  assert.match(criteria, /missing-source guard.*before.*probe|before.*probe.*missing-source/i);
  assert.match(criteria, /readable.*phase.*still|check.*readable.*phase|readable tasks/i);

  // Verify both mstack-build references explicitly document unreadable probe alignment vs 3B reader
  for (const rel of ['references/developer-brief-and-delivery.md', 'references/lanes-review-and-delivery.md']) {
    const text = readFileSync(join(buildSkillDir, rel), 'utf8');
    assert.match(text, /unreadable.*unclosed fence|unclosed fence.*unreadable/i, `${rel} must document unreadable alignment including unclosed fences`);
  }
});

test('lane integration hashes replace unmerged lane evidence only through an appended closure', () => {
  withTempDir('mstack-lane-', (dir) => {
    initGitRepo(dir);
    git(dir, ['switch', '-c', 'lane']);
    const lane = commitFile(dir, 'lane.txt', 'lane', 'task 1.1');
    git(dir, ['switch', 'main']);
    commitFile(dir, 'other.txt', 'base', 'other');
    git(dir, ['cherry-pick', lane]);
    const integrated = git(dir, ['rev-parse', 'HEAD']);
    assert.notEqual(integrated, lane);
    const planDir = join(dir, 'plan');
    makePlanDir(planDir);
    const coverage = runCoverage(planDir).json;
    const closed = (hash) => `- 2026-12-13 10:00 1.1 Closed. Executed by: codex. Evidence: mapped. Commits: ${hash}.\n`;
    const log = '| 1.1 | Task | 1 | Closed | | |\n' + closed(lane);
    const count = (history) => runSummary({
      version: 1, coverage, integratedTasks: parseIntegratedTasksFromProgress(history),
      scenarios: ['R1-S1', 'R1-S2', 'R1-S3'].map(id => ({ id, status: 'BLOCKED' })),
      otherStatuses: [],
    }, { cwd: dir }).json.implemented;
    assert.equal(count(log), 0);
    assert.equal(count(log + closed(integrated)), 1);
  });
  const delivery = readFileSync(join(buildSkillDir, 'references/lanes-review-and-delivery.md'), 'utf8');
  assert.match(delivery, /append.*Closed.*Commits:.*integrated hash/i);
  assert.match(readFileSync(verifyEvidenceRef, 'utf8'), /cherry-pick or rebase.*newest.*Closed/i);
});
