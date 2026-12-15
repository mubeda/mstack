import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-best-model-for/skills/mstack-best-model-for');
const AUTO_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
const BUILD_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/observations.mjs');
const BUDGET_CLI_PATH = path.join(BUILD_SKILL_DIR, 'scripts/budget.mjs');
const MODEL_TABLE_SHA256 = '472311a78217b55a9cfdbefc84b6e8c3aac23011ccbe6ba4eb6168dadcc86d6d';

function hex32(seed) {
  return crypto.createHash('sha256').update(`mstack-8d-${seed}`, 'utf8').digest('hex').slice(0, 32);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makePrivateStoreDir(prefix = 'mstack-8d-store-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return fs.realpathSync(dir);
}

function runCli(args, { input = null, env = process.env, script = CLI_PATH, preload = null } = {}) {
  const nodeArgs = [];
  if (preload) {
    nodeArgs.push('--require', preload);
  }
  nodeArgs.push(script, ...args);
  const opts = { encoding: 'utf8', env };
  if (input !== null) {
    opts.input = typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input);
  }
  return spawnSync(process.execPath, nodeArgs, opts);
}

function runWithBrokenStdout(args, stdinPayload, { script = CLI_PATH, preload = null } = {}) {
  return new Promise((resolve, reject) => {
    const nodeArgs = [];
    if (preload) {
      nodeArgs.push('--require', preload);
    }
    nodeArgs.push(script, ...args);
    const child = spawn(process.execPath, nodeArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.destroy();
    if (stdinPayload !== null && stdinPayload !== undefined) {
      child.stdin.end(typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload));
    } else {
      child.stdin.end();
    }
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code, stderr });
    });
  });
}

function assertFailure(res, expectedCode, expectedDiagnostic, forbiddenSubstrings = []) {
  assert.equal(
    res.status,
    expectedCode,
    `expected exit ${expectedCode}, got ${res.status} (stderr=${JSON.stringify(res.stderr)}, stdout=${JSON.stringify(res.stdout)})`,
  );
  assert.equal(res.stdout, '', 'failure must emit no stdout');
  assert.equal(res.stderr, `${expectedDiagnostic}\n`, `expected fixed stderr "${expectedDiagnostic}"`);
  for (const forbidden of forbiddenSubstrings) {
    assert.equal(res.stderr.includes(forbidden), false, `stderr must not reflect "${forbidden}"`);
  }
}

function writePinnedClockPreload(dir, isoStrings, name = 'clock-preload.cjs') {
  const preloadPath = path.join(dir, name);
  const list = Array.isArray(isoStrings) ? isoStrings : [isoStrings];
  const code = [
    'const RealDate = Date;',
    `const stamps = ${JSON.stringify(list)}.map((s) => RealDate.parse(s));`,
    'let idx = 0;',
    'function nextMs() {',
    '  const ms = stamps[Math.min(idx, stamps.length - 1)];',
    '  idx += 1;',
    '  return ms;',
    '}',
    'class MockDate extends RealDate {',
    '  constructor(...args) {',
    '    if (args.length === 0) {',
    '      super(nextMs());',
    '    } else {',
    '      super(...args);',
    '    }',
    '  }',
    '  static now() {',
    '    return nextMs();',
    '  }',
    '}',
    'globalThis.Date = MockDate;',
    '',
  ].join('\n');
  fs.writeFileSync(preloadPath, code, { mode: 0o600 });
  return preloadPath;
}

const FIXED_TODAY = '2026-12-14';
const BASE_MEMBER = {
  vendor: 'claude',
  model: hex32('base-model'),
  version: hex32('base-ver-1'),
  effort: 'medium',
  role: 'reviewer',
};
const CAND_MEMBER = {
  vendor: 'codex',
  model: hex32('cand-model'),
  version: hex32('cand-ver-1'),
  effort: 'medium',
  role: 'reviewer',
};
const DEFAULT_SKILL = hex32('skill-rev-1');

function makeQuery(overrides = {}) {
  return {
    version: 1,
    source: 'controlled',
    task: 'review',
    skill: DEFAULT_SKILL,
    difficulty: 'medium',
    profile: 'Standard',
    baseline: [{ ...BASE_MEMBER }],
    candidate: [{ ...CAND_MEMBER }],
    ...overrides,
  };
}

function makeSidePolicy(overrides = {}) {
  return {
    rules: true,
    limits: true,
    permitted: true,
    available: true,
    quality: true,
    expensive: false,
    approved: false,
    ...overrides,
  };
}

function makePolicy(overrides = {}) {
  return {
    choice: 'curated',
    baseline: makeSidePolicy(overrides.baseline),
    candidate: makeSidePolicy(overrides.candidate),
    ...(overrides.choice !== undefined ? { choice: overrides.choice } : {}),
  };
}

function makeSelectInput({
  version = 1,
  query = makeQuery(),
  policy = makePolicy(),
  optIn = true,
  preference = null,
  budget = { baseline: 'FIT', candidate: 'FIT' },
} = {}) {
  return { version, query, policy, optIn, preference, budget };
}

test('gate: rejects missing or false optIn, bad arguments, invalid preference or budget, supplied evidence, and oversized stdin before any store read', () => {
  const dir = makePrivateStoreDir('mstack-8d-gate-val-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-val');
    const anyDigest = 'a'.repeat(64);
    const missingDir = '/nonexistent/private/select-no-stat';

    // Bad CLI args must fail with exit 2 even when a gate is false
    const badPolicyInput = makeSelectInput({ policy: makePolicy({ baseline: { permitted: false } }) });
    assertFailure(runCli(['select', 'relative/dir', project, anyDigest, 'confirm'], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', `${dir}/`, project, anyDigest, 'confirm'], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', dir, 'not-hex32', anyDigest, 'confirm'], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', dir, project, 'absent', 'confirm'], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', dir, project, 'short-digest', 'confirm'], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', dir, project, anyDigest, 'yes'], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', dir, project, anyDigest], { input: badPolicyInput, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select', dir, project, anyDigest, 'confirm', 'extra'], { input: badPolicyInput, preload: clock }), 2, 'invalid');

    // Invalid stdin envelopes (missing/false optIn, unknown preference, unknown budget state, supplied evidence, >16 KiB)
    const missingOptIn = makeSelectInput();
    delete missingOptIn.optIn;
    const missingBudget = makeSelectInput();
    delete missingBudget.budget;
    const missingPref = makeSelectInput();
    delete missingPref.preference;

    const badInputs = [
      missingOptIn,
      makeSelectInput({ optIn: false }),
      makeSelectInput({ optIn: 'true' }),
      makeSelectInput({ optIn: 1 }),
      makeSelectInput({ version: 2 }),
      { ...makeSelectInput(), evidence: {} },
      { ...makeSelectInput(), extra: true },
      missingPref,
      makeSelectInput({ preference: 'balanced' }),
      makeSelectInput({ preference: 'Fast' }),
      makeSelectInput({ preference: '' }),
      makeSelectInput({ preference: 1 }),
      missingBudget,
      makeSelectInput({ budget: { baseline: 'FIT' } }),
      makeSelectInput({ budget: { baseline: 'FIT', candidate: 'FIT', extra: 'off' } }),
      makeSelectInput({ budget: { baseline: 'fit', candidate: 'FIT' } }),
      makeSelectInput({ budget: { baseline: 'FIT', candidate: 'ALLOW' } }),
      makeSelectInput({ budget: { baseline: null, candidate: 'FIT' } }),
      makeSelectInput({ policy: makePolicy({ choice: 'auto' }) }),
      makeSelectInput({ query: makeQuery({ candidate: [{ ...BASE_MEMBER }] }) }),
      Buffer.from(`${' '.repeat(16385)}${JSON.stringify(makeSelectInput())}`, 'utf8'),
    ];
    for (const bad of badInputs) {
      assertFailure(
        runCli(['select', missingDir, project, anyDigest, 'confirm'], { input: bad, preload: clock }),
        2,
        'invalid',
        [project, missingDir],
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: enforces exact baseline and candidate gate order, budget states, expensive approvals, locked choices, and precedence with zero store reads', () => {
  const dir = makePrivateStoreDir('mstack-8d-gates-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-gates');
    const missingDir = '/nonexistent/private/select-store-must-not-read';
    const anyDigest = 'b'.repeat(64);

    // 1. Individual baseline core failures -> no model fits, selected null, evidence null, no store read
    for (const field of ['rules', 'limits', 'permitted', 'available', 'quality']) {
      const res = runCli(['select', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectInput({
          preference: null,
          policy: makePolicy({ choice: 'curated', baseline: { [field]: false } }),
        }),
        preload: clock,
      });
      assert.equal(res.status, 0, `baseline ${field} failed: ${res.stderr}`);
      assert.equal(res.stderr, '');
      const out = JSON.parse(res.stdout);
      assert.deepEqual(Object.keys(out), ['version', 'preference', 'status', 'selected', 'reasons', 'evidence']);
      assert.equal(out.version, 1);
      assert.equal(out.preference, 'Balanced', 'null preference must emit Balanced');
      assert.equal(out.status, 'no model fits');
      assert.equal(out.selected, null);
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_curated', `baseline_${field}`]);
    }

    // 2. Explicit Balanced and all named preferences normalize properly on gate outcome
    for (const [prefIn, prefOut] of [
      [null, 'Balanced'],
      ['Balanced', 'Balanced'],
      ['Quality', 'Quality'],
      ['Speed', 'Speed'],
      ['Economy', 'Economy'],
    ]) {
      const res = runCli(['select', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectInput({
          preference: prefIn,
          policy: makePolicy({ choice: 'named' }),
          budget: { baseline: 'off', candidate: 'off' },
        }),
        preload: clock,
      });
      assert.equal(res.status, 0, `${String(prefIn)} failed: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.preference, prefOut);
      assert.equal(out.status, 'fallback');
      assert.equal(out.selected, 'baseline');
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_named', 'exact_choice']);
    }

    // 3. Tier choice locks baseline with zero store read even when both sides pass all gates and off/FIT budgets
    const tierRes = runCli(['select', missingDir, project, anyDigest, 'confirm'], {
      input: makeSelectInput({
        preference: 'Economy',
        policy: makePolicy({ choice: 'tier' }),
        budget: { baseline: 'off', candidate: 'FIT' },
      }),
      preload: clock,
    });
    assert.equal(tierRes.status, 0, tierRes.stderr);
    const tierOut = JSON.parse(tierRes.stdout);
    assert.equal(tierOut.preference, 'Economy');
    assert.equal(tierOut.status, 'fallback');
    assert.equal(tierOut.selected, 'baseline');
    assert.equal(tierOut.evidence, null);
    assert.deepEqual(tierOut.reasons, ['choice_tier', 'exact_choice']);

    // 4. Baseline budget PAUSE and unknown -> pause, selected null; WAIT -> wait, selected null; missing expensive approval -> approval pending, selected null
    for (const [budgetState, expectedStatus, expectedReason] of [
      ['PAUSE', 'pause', 'baseline_budget_pause'],
      ['unknown', 'pause', 'baseline_budget_unknown'],
      ['WAIT', 'wait', 'baseline_budget_wait'],
    ]) {
      const res = runCli(['select', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Speed',
          budget: { baseline: budgetState, candidate: 'FIT' },
        }),
        preload: clock,
      });
      assert.equal(res.status, 0, `baseline budget ${budgetState}: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.status, expectedStatus);
      assert.equal(out.selected, null);
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_curated', expectedReason]);
    }

    // Expensive baseline without approval -> approval pending (distinct from explicit denial permitted:false -> no model fits)
    const expBasePending = JSON.parse(
      runCli(['select', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Quality',
          policy: makePolicy({ baseline: { expensive: true, approved: false } }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(expBasePending.status, 'approval pending');
    assert.equal(expBasePending.selected, null);
    assert.equal(expBasePending.evidence, null);
    assert.deepEqual(expBasePending.reasons, ['choice_curated', 'baseline_approval']);

    // Explicit denial on expensive baseline (permitted:false, expensive:true, approved:false) -> no model fits dominates approval pending
    const expBaseDenied = JSON.parse(
      runCli(['select', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Quality',
          policy: makePolicy({ baseline: { permitted: false, expensive: true, approved: false } }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(expBaseDenied.status, 'no model fits');
    assert.equal(expBaseDenied.selected, null);
    assert.equal(expBaseDenied.evidence, null);
    assert.deepEqual(expBaseDenied.reasons, ['choice_curated', 'baseline_permitted', 'baseline_approval']);

    // 5. Candidate-only failures when baseline is eligible -> fallback with selected baseline, zero store reads
    for (const field of ['rules', 'limits', 'permitted', 'available', 'quality']) {
      const out = JSON.parse(
        runCli(['select', missingDir, project, anyDigest, 'confirm'], {
          input: makeSelectInput({ policy: makePolicy({ candidate: { [field]: false } }) }),
          preload: clock,
        }).stdout,
      );
      assert.equal(out.status, 'fallback');
      assert.equal(out.selected, 'baseline');
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_curated', `candidate_${field}`]);
    }

    // Candidate expensive without approval -> fallback with candidate_approval
    const candExpOut = JSON.parse(
      runCli(['select', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectInput({ policy: makePolicy({ candidate: { expensive: true, approved: false } }) }),
        preload: clock,
      }).stdout,
    );
    assert.equal(candExpOut.status, 'fallback');
    assert.equal(candExpOut.selected, 'baseline');
    assert.equal(candExpOut.evidence, null);
    assert.deepEqual(candExpOut.reasons, ['choice_curated', 'candidate_approval']);

    // Candidate-only budget WAIT, PAUSE, unknown -> fallback (never selected, never wait), zero store reads
    for (const [candBudget, code] of [
      ['WAIT', 'candidate_budget_wait'],
      ['PAUSE', 'candidate_budget_pause'],
      ['unknown', 'candidate_budget_unknown'],
    ]) {
      const out = JSON.parse(
        runCli(['select', missingDir, project, anyDigest, 'confirm'], {
          input: makeSelectInput({
            budget: { baseline: 'FIT', candidate: candBudget },
          }),
          preload: clock,
        }).stdout,
      );
      assert.equal(out.status, 'fallback', `candidate budget ${candBudget} must return fallback, not selected or wait`);
      assert.equal(out.selected, 'baseline');
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_curated', code]);
    }

    // 6. Full precedence chain & exact reason ordering against a locked v2 store (proving zero store reads!)
    const lockedProj = hex32('proj-locked-v2');
    const lockedPath = path.join(dir, `observations-${lockedProj}.json`);
    const v2Bytes = Buffer.from(`${JSON.stringify({ version: 2, project: lockedProj, observations: [] })}\n`, 'utf8');
    fs.writeFileSync(lockedPath, v2Bytes, { mode: 0o600 });
    fs.writeFileSync(`${lockedPath}.lock`, '{"pid":1}\n', { mode: 0o600 });

    // 6a. Core baseline failure beats pause, wait, approval pending, candidate failures, and exact_choice
    const allFail = JSON.parse(
      runCli(['select', dir, lockedProj, anyDigest, 'confirm'], {
        input: makeSelectInput({
          policy: makePolicy({
            choice: 'named',
            baseline: { rules: false, limits: false, permitted: false, available: false, quality: false, expensive: true, approved: false },
            candidate: { rules: false, limits: false, permitted: false, available: false, quality: false, expensive: true, approved: false },
          }),
          budget: { baseline: 'PAUSE', candidate: 'unknown' },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(allFail.status, 'no model fits');
    assert.equal(allFail.selected, null);
    assert.equal(allFail.evidence, null);
    assert.deepEqual(allFail.reasons, [
      'choice_named',
      'baseline_rules',
      'baseline_limits',
      'baseline_permitted',
      'baseline_available',
      'baseline_quality',
      'baseline_approval',
      'baseline_budget_pause',
      'candidate_rules',
      'candidate_limits',
      'candidate_permitted',
      'candidate_available',
      'candidate_quality',
      'candidate_approval',
      'candidate_budget_unknown',
      'exact_choice',
    ]);

    // 6b. Baseline PAUSE/unknown beats baseline approval pending, candidate failures, and exact_choice
    const pauseOverApproval = JSON.parse(
      runCli(['select', dir, lockedProj, anyDigest, 'confirm'], {
        input: makeSelectInput({
          policy: makePolicy({
            choice: 'tier',
            baseline: { expensive: true, approved: false },
            candidate: { available: false, expensive: true, approved: false },
          }),
          budget: { baseline: 'unknown', candidate: 'WAIT' },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(pauseOverApproval.status, 'pause');
    assert.equal(pauseOverApproval.selected, null);
    assert.deepEqual(pauseOverApproval.reasons, [
      'choice_tier',
      'baseline_approval',
      'baseline_budget_unknown',
      'candidate_available',
      'candidate_approval',
      'candidate_budget_wait',
      'exact_choice',
    ]);

    // 6c. Baseline WAIT beats baseline approval pending, candidate failures, and exact_choice
    const waitOverApproval = JSON.parse(
      runCli(['select', dir, lockedProj, anyDigest, 'confirm'], {
        input: makeSelectInput({
          policy: makePolicy({
            choice: 'named',
            baseline: { expensive: true, approved: false },
            candidate: { limits: false },
          }),
          budget: { baseline: 'WAIT', candidate: 'PAUSE' },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(waitOverApproval.status, 'wait');
    assert.equal(waitOverApproval.selected, null);
    assert.deepEqual(waitOverApproval.reasons, [
      'choice_named',
      'baseline_approval',
      'baseline_budget_wait',
      'candidate_limits',
      'candidate_budget_pause',
      'exact_choice',
    ]);

    // 6d. Baseline approval pending beats candidate failures and exact_choice
    const approvalOverFallback = JSON.parse(
      runCli(['select', dir, lockedProj, anyDigest, 'confirm'], {
        input: makeSelectInput({
          policy: makePolicy({
            choice: 'tier',
            baseline: { expensive: true, approved: false },
            candidate: { quality: false },
          }),
          budget: { baseline: 'FIT', candidate: 'WAIT' },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(approvalOverFallback.status, 'approval pending');
    assert.equal(approvalOverFallback.selected, null);
    assert.deepEqual(approvalOverFallback.reasons, [
      'choice_tier',
      'baseline_approval',
      'candidate_quality',
      'candidate_budget_wait',
      'exact_choice',
    ]);

    // 6e. Eligible baseline + locked choice + candidate failures -> fallback with exact_choice last
    const lockedWithCandFail = JSON.parse(
      runCli(['select', dir, lockedProj, anyDigest, 'confirm'], {
        input: makeSelectInput({
          policy: makePolicy({
            choice: 'named',
            baseline: { expensive: true, approved: true },
            candidate: { rules: false, expensive: true, approved: false },
          }),
          budget: { baseline: 'FIT', candidate: 'WAIT' },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(lockedWithCandFail.status, 'fallback');
    assert.equal(lockedWithCandFail.selected, 'baseline');
    assert.equal(lockedWithCandFail.evidence, null);
    assert.deepEqual(lockedWithCandFail.reasons, [
      'choice_named',
      'candidate_rules',
      'candidate_approval',
      'candidate_budget_wait',
      'exact_choice',
    ]);

    assert.equal(Buffer.compare(fs.readFileSync(lockedPath), v2Bytes), 0, 'v2 store bytes must stay untouched');
    assert.equal(fs.existsSync(`${lockedPath}.lock`), true, 'lock artifact must stay untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function addDaysUtc(dayStr, deltaDays) {
  const [y, m, d] = dayStr.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d) + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function makeObs(overrides = {}) {
  return {
    id: hex32(`obs-${Math.random()}`),
    source: 'controlled',
    day: addDaysUtc(FIXED_TODAY, -1),
    task: 'review',
    skill: DEFAULT_SKILL,
    assignment: hex32('assign-default'),
    trial: hex32('trial-default'),
    difficulty: 'medium',
    profile: 'Standard',
    team: [{ ...BASE_MEMBER }],
    outcome: 'passed',
    corrections: 0,
    mandatory: true,
    critical: true,
    durationMs: 10000,
    tokens: 2000,
    subscription: false,
    estimateMicros: null,
    costMicros: 1000,
    unit: 'USD',
    quota: null,
    ...overrides,
  };
}

function writeV1Store(dir, project, observations) {
  const storePath = path.join(dir, `observations-${project}.json`);
  const payload = `${JSON.stringify({ version: 1, project, observations })}\n`;
  fs.writeFileSync(storePath, payload, { mode: 0o600 });
  return { storePath, digest: sha256File(storePath) };
}

function recordVia8A(dir, project, observations, preload) {
  let expected = 'absent';
  for (const obs of observations) {
    const res = runCli(['record', dir, project, expected, 'confirm'], { input: obs, preload });
    assert.equal(res.status, 0, `8A record failed: ${res.stderr}`);
    expected = JSON.parse(res.stdout).digest;
  }
  return expected;
}

function makePairedObs(count, {
  day = addDaysUtc(FIXED_TODAY, -2),
  seedPrefix = 'pair',
  baseOverrides = {},
  candOverrides = {},
  perIndex = null,
} = {}) {
  const obs = [];
  for (let i = 0; i < count; i += 1) {
    const assignment = hex32(`${seedPrefix}-a-${i}`);
    const trial = hex32(`${seedPrefix}-t-${i}`);
    const extra = perIndex ? perIndex(i) : {};
    obs.push(makeObs({
      id: hex32(`${seedPrefix}-b-${i}`),
      day,
      assignment,
      trial,
      team: [{ ...BASE_MEMBER }],
      outcome: 'passed',
      corrections: 0,
      durationMs: 10000,
      costMicros: 1200,
      ...baseOverrides,
      ...(extra.base ?? {}),
    }));
    obs.push(makeObs({
      id: hex32(`${seedPrefix}-c-${i}`),
      day,
      assignment,
      trial,
      team: [{ ...CAND_MEMBER }],
      outcome: 'passed',
      corrections: 0,
      durationMs: 10000,
      costMicros: 900,
      ...candOverrides,
      ...(extra.cand ?? {}),
    }));
  }
  return obs;
}

test('preference: selects cheaper comparable candidate under Economy, rejects faster candidate missing a critical scenario under Speed, performs zero writes, and preserves two-project export and selective deletion', () => {
  const dir = makePrivateStoreDir('mstack-8d-pref-core-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // R24-S1 + R3-S1: seed two real 8A stores; project A has 30 matched pairs where candidate meets quality floor and is cheaper
    const projA = hex32('proj-econ-a');
    const projB = hex32('proj-econ-b');
    const obsA = makePairedObs(30, {
      seedPrefix: 'econ30',
      baseOverrides: { outcome: 'passed', corrections: 0, durationMs: 10000, costMicros: 1200, unit: 'USD' },
      candOverrides: { outcome: 'passed', corrections: 0, durationMs: 10000, costMicros: 900, unit: 'USD' },
    });
    const obsB = makePairedObs(2, { seedPrefix: 'otherB' });
    const digA = recordVia8A(dir, projA, obsA, clock);
    recordVia8A(dir, projB, obsB, clock);

    const pathA = path.join(dir, `observations-${projA}.json`);
    const pathB = path.join(dir, `observations-${projB}.json`);
    const beforeA = fs.readFileSync(pathA);
    const beforeB = fs.readFileSync(pathB);

    // Exact 8B qualify comparison
    const qualA = JSON.parse(
      runCli(['qualify', dir, projA, digA, 'confirm'], { input: makeQuery(), preload: clock }).stdout,
    );

    const econRes = runCli(['select', dir, projA, digA, 'confirm'], {
      input: makeSelectInput({ preference: 'Economy' }),
      preload: clock,
    });
    assert.equal(econRes.status, 0, econRes.stderr);
    assert.equal(econRes.stderr, '');
    const econOut = JSON.parse(econRes.stdout);
    assert.deepEqual(Object.keys(econOut), ['version', 'preference', 'status', 'selected', 'reasons', 'evidence']);
    assert.equal(econOut.version, 1);
    assert.equal(econOut.preference, 'Economy');
    assert.equal(econOut.status, 'selected');
    assert.equal(econOut.selected, 'candidate');
    assert.deepEqual(econOut.reasons, ['choice_curated', 'supported']);
    assert.deepEqual(econOut.evidence, qualA, 'select must return exact unchanged 8B evidence');
    assert.equal(Buffer.compare(fs.readFileSync(pathA), beforeA), 0, 'select must perform zero writes');

    // Export project A -> version 1, 60 observations
    const expRes = runCli(['export', dir, projA], { preload: clock });
    assert.equal(expRes.status, 0, expRes.stderr);
    const expJson = JSON.parse(expRes.stdout);
    assert.equal(expJson.store.version, 1);
    assert.equal(expJson.store.observations.length, 60);

    // Delete one record in project A -> drops to 29 with incomplete_coverage hold -> fallback, project B byte-identical
    const delId = obsA[0].id;
    const delRes = runCli(['delete', dir, projA, digA, delId, 'confirm'], { preload: clock });
    assert.equal(delRes.status, 0, delRes.stderr);
    const newDigA = JSON.parse(delRes.stdout).digest;
    const afterDel = runCli(['select', dir, projA, newDigA, 'confirm'], {
      input: makeSelectInput({ preference: 'Economy' }),
      preload: clock,
    });
    assert.equal(afterDel.status, 0, afterDel.stderr);
    const afterDelOut = JSON.parse(afterDel.stdout);
    assert.equal(afterDelOut.status, 'fallback');
    assert.equal(afterDelOut.selected, 'baseline');
    assert.equal(afterDelOut.evidence.count, 29);
    assert.deepEqual(afterDelOut.reasons, ['choice_curated', 'insufficient_count', 'hold_active', 'preference_unsupported']);
    assert.equal(afterDel.stdout.includes(delId), false, 'deleted observation ID must not appear');
    assert.equal(afterDel.stdout.includes(obsA[1].id), false, 'surviving unmatched ID must not appear');
    assert.equal(Buffer.compare(fs.readFileSync(pathB), beforeB), 0, 'other project must remain byte-for-byte unchanged');

    // R24-S2: faster candidate missed a critical scenario -> excluded under Speed with hold_active + candidate_critical_failed
    const projFastCrit = hex32('proj-fast-crit');
    const fastCritObs = makePairedObs(30, {
      seedPrefix: 'fastcrit',
      baseOverrides: { durationMs: 12000, costMicros: 1000, critical: true },
      candOverrides: { durationMs: 6000, costMicros: 1000, critical: true },
      perIndex: (i) => (i === 5 ? { cand: { critical: false } } : {}),
    });
    const { digest: digFastCrit } = writeV1Store(dir, projFastCrit, fastCritObs);
    const fastCritOut = JSON.parse(
      runCli(['select', dir, projFastCrit, digFastCrit, 'confirm'], {
        input: makeSelectInput({ preference: 'Speed' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(fastCritOut.status, 'fallback');
    assert.equal(fastCritOut.selected, 'baseline');
    assert.deepEqual(fastCritOut.reasons, [
      'choice_curated',
      'hold_active',
      'candidate_critical_failed',
      'preference_unsupported',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preference: enforces bands 9/10/29/30/99/100, day 90/91, skill and model changes, side-specific mandatory/critical holds, and quality floor', () => {
  const dir = makePrivateStoreDir('mstack-8d-pref-bands-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Exact bands 9, 10, 29, 30, 99, 100 (Quality improving)
    const bandCases = [
      { count: 9, band: 'curated', status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'insufficient_count', 'preference_unsupported'] },
      { count: 10, band: 'advisory', status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'insufficient_count'] },
      { count: 29, band: 'advisory', status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'insufficient_count'] },
      { count: 30, band: 'qualified', status: 'selected', selected: 'candidate', reasons: ['choice_curated', 'supported'] },
      { count: 99, band: 'qualified', status: 'selected', selected: 'candidate', reasons: ['choice_curated', 'supported'] },
      { count: 100, band: 'fine', status: 'selected', selected: 'candidate', reasons: ['choice_curated', 'supported'] },
    ];
    for (const c of bandCases) {
      const proj = hex32(`proj-band-${c.count}`);
      const obs = makePairedObs(c.count, {
        seedPrefix: `bnd-${c.count}`,
        baseOverrides: { outcome: 'failed', durationMs: 12000, costMicros: 1200 },
        candOverrides: { outcome: 'passed', durationMs: 9000, costMicros: 900 },
      });
      const { digest } = writeV1Store(dir, proj, obs);
      const out = JSON.parse(
        runCli(['select', dir, proj, digest, 'confirm'], {
          input: makeSelectInput({ preference: 'Quality' }),
          preload: clock,
        }).stdout,
      );
      assert.equal(out.evidence.count, c.count);
      assert.equal(out.evidence.band.name, c.band);
      assert.equal(out.status, c.status, `band ${c.count}`);
      assert.equal(out.selected, c.selected, `band ${c.count}`);
      assert.deepEqual(out.reasons, c.reasons, `band ${c.count}`);
    }

    // 2. Day 90 passes; day 91 (and split 90/91) excluded -> 0 pairs -> insufficient_count + preference_unsupported only (no missing-measure comparison)
    const day90 = addDaysUtc(FIXED_TODAY, -90);
    const day91 = addDaysUtc(FIXED_TODAY, -91);

    const proj90 = hex32('proj-day90');
    const { digest: dig90 } = writeV1Store(
      dir,
      proj90,
      makePairedObs(30, {
        day: day90,
        seedPrefix: 'd90',
        baseOverrides: { outcome: 'failed' },
        candOverrides: { outcome: 'passed' },
      }),
    );
    const out90 = JSON.parse(
      runCli(['select', dir, proj90, dig90, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(out90.status, 'selected');
    assert.equal(out90.evidence.count, 30);

    const proj91 = hex32('proj-day91');
    const obs91 = makePairedObs(30, {
      day: day91,
      seedPrefix: 'd91',
      baseOverrides: { outcome: 'failed', critical: false },
      candOverrides: { outcome: 'passed', mandatory: false },
    });
    // Add a split-age 90/91 pair with critical:false on day90 side -> excluded together as stale, no hold/failure carried forward
    obs91.push(makeObs({ id: hex32('sp90-b'), day: day90, assignment: hex32('sp-a'), trial: hex32('sp-t'), team: [{ ...BASE_MEMBER }], critical: false }));
    obs91.push(makeObs({ id: hex32('sp91-c'), day: day91, assignment: hex32('sp-a'), trial: hex32('sp-t'), team: [{ ...CAND_MEMBER }], mandatory: false }));
    const { digest: dig91 } = writeV1Store(dir, proj91, obs91);
    const out91 = JSON.parse(
      runCli(['select', dir, proj91, dig91, 'confirm'], {
        input: makeSelectInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(out91.status, 'fallback');
    assert.equal(out91.selected, 'baseline');
    assert.equal(out91.evidence.count, 0);
    assert.equal(out91.evidence.exclusions.stale, 62);
    assert.deepEqual(out91.reasons, ['choice_curated', 'insufficient_count', 'preference_unsupported']);

    // 3. Skill revision and model version changes -> excluded, 0 pairs -> insufficient_count + preference_unsupported
    const projVer = hex32('proj-ver-change');
    const oldSkill = makePairedObs(30, { seedPrefix: 'osk' }).map((o) => ({ ...o, skill: hex32('old-skill') }));
    const oldModelVer = makePairedObs(30, { seedPrefix: 'omv' }).map((o) => ({
      ...o,
      team: [{ ...o.team[0], version: hex32(`old-v-${o.team[0].vendor}`) }],
    }));
    const { digest: digVer } = writeV1Store(dir, projVer, [...oldSkill, ...oldModelVer]);
    const outVer = JSON.parse(
      runCli(['select', dir, projVer, digVer, 'confirm'], {
        input: makeSelectInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outVer.status, 'fallback');
    assert.equal(outVer.evidence.count, 0);
    assert.equal(outVer.evidence.exclusions.skillRevision, 60);
    assert.equal(outVer.evidence.exclusions.modelVersion, 60);
    assert.deepEqual(outVer.reasons, ['choice_curated', 'insufficient_count', 'preference_unsupported']);

    // 4. Each side's mandatory:false and critical:false tested separately, plus unmatched fresh observations and null unverified holds
    const sideCases = [
      { label: 'base-mand', mutate: (obs) => { obs[0].mandatory = false; }, code: 'baseline_mandatory_failed' },
      { label: 'base-crit', mutate: (obs) => { obs[0].critical = false; }, code: 'baseline_critical_failed' },
      { label: 'cand-mand', mutate: (obs) => { obs[1].mandatory = false; }, code: 'candidate_mandatory_failed' },
      { label: 'cand-crit', mutate: (obs) => { obs[1].critical = false; }, code: 'candidate_critical_failed' },
    ];
    for (const sc of sideCases) {
      const proj = hex32(`proj-side-${sc.label}`);
      const obs = makePairedObs(30, {
        seedPrefix: sc.label,
        baseOverrides: { outcome: 'failed' },
        candOverrides: { outcome: 'passed' },
      });
      sc.mutate(obs);
      const { digest } = writeV1Store(dir, proj, obs);
      const qual = JSON.parse(runCli(['qualify', dir, proj, digest, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
      const sel = JSON.parse(
        runCli(['select', dir, proj, digest, 'confirm'], {
          input: makeSelectInput({ preference: 'Quality' }),
          preload: clock,
        }).stdout,
      );
      assert.equal(sel.status, 'fallback');
      assert.equal(sel.selected, 'baseline');
      assert.deepEqual(sel.reasons, ['choice_curated', 'hold_active', sc.code, 'preference_unsupported']);
      assert.deepEqual(sel.evidence, qual, '8B qualify output must stay completely unchanged');
    }

    // All four side failures together (including unmatched fresh observation on candidate) emit in exact order
    const projAllSides = hex32('proj-all-sides');
    const allSidesObs = makePairedObs(30, {
      seedPrefix: 'allsides',
      baseOverrides: { outcome: 'failed' },
      candOverrides: { outcome: 'passed' },
    });
    allSidesObs[0].mandatory = false;
    allSidesObs[2].critical = false;
    allSidesObs[1].mandatory = false;
    // Unmatched fresh candidate observation with critical:false
    allSidesObs.push(makeObs({
      id: hex32('unm-cand-crit'),
      assignment: hex32('unm-a'),
      trial: hex32('unm-t'),
      team: [{ ...CAND_MEMBER }],
      critical: false,
    }));
    const { digest: digAllSides } = writeV1Store(dir, projAllSides, allSidesObs);
    const outAllSides = JSON.parse(
      runCli(['select', dir, projAllSides, digAllSides, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.deepEqual(outAllSides.reasons, [
      'choice_curated',
      'hold_active',
      'baseline_mandatory_failed',
      'baseline_critical_failed',
      'candidate_mandatory_failed',
      'candidate_critical_failed',
      'preference_unsupported',
    ]);

    // Unverified mandatory:null / critical:null -> hold_active only (no *_failed codes)
    const projUnver = hex32('proj-unverified');
    const unverObs = makePairedObs(30, {
      seedPrefix: 'unver',
      baseOverrides: { outcome: 'failed' },
      candOverrides: { outcome: 'passed' },
    });
    unverObs[1].mandatory = null;
    unverObs[3].critical = null;
    const { digest: digUnver } = writeV1Store(dir, projUnver, unverObs);
    const outUnver = JSON.parse(
      runCli(['select', dir, projUnver, digUnver, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outUnver.status, 'fallback');
    assert.deepEqual(outUnver.reasons, ['choice_curated', 'hold_active', 'preference_unsupported']);

    // 5. Quality floor: candidate more failed/rejected than baseline (even if fewer unacceptable overall!) -> quality_loss
    const projFailFloor = hex32('proj-fail-floor');
    const failFloorObs = makePairedObs(30, {
      seedPrefix: 'ff',
      perIndex: (i) => ({
        base: { outcome: 'passed', corrections: i < 20 ? 1 : 0, durationMs: 12000, costMicros: 1200 },
        cand: { outcome: i === 0 ? 'failed' : 'passed', corrections: 0, durationMs: 8000, costMicros: 800 },
      }),
    });
    const { digest: digFF } = writeV1Store(dir, projFailFloor, failFloorObs);
    const outFF = JSON.parse(
      runCli(['select', dir, projFailFloor, digFF, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outFF.evidence.metrics.quality.signal, 'candidate');
    assert.equal(outFF.status, 'fallback');
    assert.deepEqual(outFF.reasons, ['choice_curated', 'quality_loss']);

    // Quality floor: candidate more unacceptable (1 corrected pass vs 0) -> quality_loss blocks Speed too
    const projUnaccFloor = hex32('proj-unacc-floor');
    const unaccFloorObs = makePairedObs(30, {
      seedPrefix: 'uf',
      baseOverrides: { outcome: 'passed', corrections: 0, durationMs: 12000, costMicros: 1200 },
      candOverrides: { outcome: 'passed', corrections: 0, durationMs: 6000, costMicros: 1200 },
      perIndex: (i) => (i === 0 ? { cand: { corrections: 1 } } : {}),
    });
    const { digest: digUF } = writeV1Store(dir, projUnaccFloor, unaccFloorObs);
    const outUF = JSON.parse(
      runCli(['select', dir, projUnaccFloor, digUF, 'confirm'], {
        input: makeSelectInput({ preference: 'Speed' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outUF.evidence.metrics.speed.signal, 'candidate');
    assert.equal(outUF.status, 'fallback');
    assert.deepEqual(outUF.reasons, ['choice_curated', 'quality_loss']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preference: respects Quality, Speed, Economy, and Balanced semantics including unknown/mixed cost, estimate-only, measured zero, and trial reversals', () => {
  const dir = makePrivateStoreDir('mstack-8d-pref-modes-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Quality selects even when slower and costlier (respects explicit preference without optimizing unrelated metric)
    const projQualOnly = hex32('proj-qual-only');
    const qualOnlyObs = makePairedObs(30, {
      seedPrefix: 'qo',
      baseOverrides: { outcome: 'failed', durationMs: 5000, costMicros: 500 },
      candOverrides: { outcome: 'passed', durationMs: 12000, costMicros: 1500 },
    });
    const { digest: digQO } = writeV1Store(dir, projQualOnly, qualOnlyObs);
    const outQO = JSON.parse(
      runCli(['select', dir, projQualOnly, digQO, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outQO.status, 'selected');
    assert.equal(outQO.selected, 'candidate');
    assert.deepEqual(outQO.reasons, ['choice_curated', 'supported']);

    // Same store under Balanced rejects because speed and economy oppose
    const outQOBal = JSON.parse(
      runCli(['select', dir, projQualOnly, digQO, 'confirm'], {
        input: makeSelectInput({ preference: null }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outQOBal.preference, 'Balanced');
    assert.equal(outQOBal.status, 'fallback');
    assert.deepEqual(outQOBal.reasons, ['choice_curated', 'preference_unsupported']);

    // 2. Economy rejects estimate-only (costMicros: null), mixed units, and both-zero denominator; accepts measured 0 vs 1000
    const projEst = hex32('proj-est-only');
    const estObs = makePairedObs(30, {
      seedPrefix: 'est',
      baseOverrides: { subscription: true, estimateMicros: 5000, costMicros: null, unit: 'USD' },
      candOverrides: { subscription: true, estimateMicros: 1000, costMicros: null, unit: 'USD' },
    });
    const { digest: digEst } = writeV1Store(dir, projEst, estObs);
    for (const pref of ['Economy', 'Balanced']) {
      const out = JSON.parse(
        runCli(['select', dir, projEst, digEst, 'confirm'], {
          input: makeSelectInput({ preference: pref }),
          preload: clock,
        }).stdout,
      );
      assert.equal(out.status, 'fallback', `${pref} must reject estimate-only cost`);
      assert.deepEqual(out.reasons, ['choice_curated', 'preference_unsupported']);
      assert.equal(out.evidence.metrics.economy.relativeDifferencePercent, null);
    }

    // Even when quality wins, Balanced rejects subscription-only (unavailable actual cost never implies free 0)
    const projSubQual = hex32('proj-sub-qual');
    const subQualObs = makePairedObs(30, {
      seedPrefix: 'subq',
      baseOverrides: { outcome: 'failed', subscription: true, estimateMicros: 5000, costMicros: null, unit: 'USD' },
      candOverrides: { outcome: 'passed', subscription: true, estimateMicros: 1000, costMicros: null, unit: 'USD' },
    });
    const { digest: digSubQ } = writeV1Store(dir, projSubQual, subQualObs);
    const outSubBal = JSON.parse(
      runCli(['select', dir, projSubQual, digSubQ, 'confirm'], {
        input: makeSelectInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outSubBal.status, 'fallback');
    assert.deepEqual(outSubBal.reasons, ['choice_curated', 'preference_unsupported']);
    // While Quality accepts on the same subscription-only data!
    const outSubQual = JSON.parse(
      runCli(['select', dir, projSubQual, digSubQ, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outSubQual.status, 'selected');

    // Mixed currency units (USD + EUR) -> Economy and Balanced both reject
    const projMixed = hex32('proj-mixed-unit');
    const mixedObs = makePairedObs(30, {
      seedPrefix: 'mixu',
      baseOverrides: { costMicros: 1200, unit: 'USD' },
      candOverrides: { costMicros: 800, unit: 'USD' },
      perIndex: (i) => (i === 0 ? { base: { unit: 'EUR' }, cand: { unit: 'EUR' } } : {}),
    });
    const { digest: digMixed } = writeV1Store(dir, projMixed, mixedObs);
    const outMixedEcon = JSON.parse(
      runCli(['select', dir, projMixed, digMixed, 'confirm'], {
        input: makeSelectInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outMixedEcon.status, 'fallback');
    assert.deepEqual(outMixedEcon.reasons, ['choice_curated', 'preference_unsupported']);
    assert.ok(outMixedEcon.evidence.metrics.economy.reasons.includes('mixed_units'));

    // Measured 0 on both sides: Economy rejects (zero denominator, no percentage); Balanced accepts when quality improves!
    const projZero = hex32('proj-measured-zero');
    const zeroObs = makePairedObs(30, {
      seedPrefix: 'mzero',
      baseOverrides: { outcome: 'failed', durationMs: 0, costMicros: 0, unit: 'USD' },
      candOverrides: { outcome: 'passed', durationMs: 0, costMicros: 0, unit: 'USD' },
    });
    const { digest: digZero } = writeV1Store(dir, projZero, zeroObs);
    const outZeroEcon = JSON.parse(
      runCli(['select', dir, projZero, digZero, 'confirm'], {
        input: makeSelectInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outZeroEcon.status, 'fallback');
    assert.equal(outZeroEcon.evidence.metrics.economy.relativeDifferencePercent, null);
    assert.deepEqual(outZeroEcon.reasons, ['choice_curated', 'preference_unsupported']);

    const outZeroBal = JSON.parse(
      runCli(['select', dir, projZero, digZero, 'confirm'], {
        input: makeSelectInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outZeroBal.status, 'selected', 'Balanced must accept measured 0 medians when another signal improves');
    assert.equal(outZeroBal.selected, 'candidate');
    assert.deepEqual(outZeroBal.reasons, ['choice_curated', 'supported']);

    // Candidate measured 0 cost vs baseline 1000 -> Economy and Balanced select candidate
    const projFreeCand = hex32('proj-free-cand');
    const freeCandObs = makePairedObs(30, {
      seedPrefix: 'freec',
      baseOverrides: { durationMs: 10000, costMicros: 1000, unit: 'USD' },
      candOverrides: { durationMs: 10000, costMicros: 0, unit: 'USD' },
    });
    const { digest: digFreeCand } = writeV1Store(dir, projFreeCand, freeCandObs);
    for (const pref of ['Economy', 'Balanced']) {
      const out = JSON.parse(
        runCli(['select', dir, projFreeCand, digFreeCand, 'confirm'], {
          input: makeSelectInput({ preference: pref }),
          preload: clock,
        }).stdout,
      );
      assert.equal(out.status, 'selected', `${pref} should select measured 0 candidate over 1000 baseline`);
    }

    // Balanced rejects small (<5%) median cost or duration increase even with no opposing signal!
    const projSmallSlow = hex32('proj-small-slow');
    const smallSlowObs = makePairedObs(30, {
      seedPrefix: 'sslow',
      baseOverrides: { outcome: 'failed', durationMs: 10000, costMicros: 1000 },
      candOverrides: { outcome: 'passed', durationMs: 10100, costMicros: 1000 },
    });
    const { digest: digSS } = writeV1Store(dir, projSmallSlow, smallSlowObs);
    const outSS = JSON.parse(
      runCli(['select', dir, projSmallSlow, digSS, 'confirm'], {
        input: makeSelectInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outSS.evidence.metrics.speed.signal, 'none');
    assert.equal(outSS.status, 'fallback', 'Balanced must reject higher candidate median duration even below 5%');
    assert.deepEqual(outSS.reasons, ['choice_curated', 'preference_unsupported']);

    // Balanced rejects measured candidate cost 100 vs baseline measured 0 even if quality improves
    const projZeroToCost = hex32('proj-zero-to-cost');
    const zeroToCostObs = makePairedObs(30, {
      seedPrefix: 'ztc',
      baseOverrides: { outcome: 'failed', durationMs: 10000, costMicros: 0, unit: 'USD' },
      candOverrides: { outcome: 'passed', durationMs: 10000, costMicros: 100, unit: 'USD' },
    });
    const { digest: digZTC } = writeV1Store(dir, projZeroToCost, zeroToCostObs);
    const outZTC = JSON.parse(
      runCli(['select', dir, projZeroToCost, digZTC, 'confirm'], {
        input: makeSelectInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outZTC.status, 'fallback');
    assert.deepEqual(outZTC.reasons, ['choice_curated', 'preference_unsupported']);

    // 3. Within-assignment trial direction reversals across repetitions:
    // 3a. Quality reversal blocks ALL preferences including Speed and Balanced
    const projQualRev = hex32('proj-qual-rev');
    const qualRevObs = makePairedObs(30, {
      seedPrefix: 'qrev',
      baseOverrides: { outcome: 'passed', durationMs: 12000, costMicros: 1200 },
      candOverrides: { outcome: 'passed', durationMs: 8000, costMicros: 800 },
    });
    // Add 2nd trial on assignment 0 where trial 0 has cand win quality and trial 1 has base win quality
    qualRevObs[0].outcome = 'failed';
    qualRevObs[1].outcome = 'passed';
    qualRevObs.push(
      makeObs({
        id: hex32('qrev-b-extra'),
        assignment: qualRevObs[0].assignment,
        trial: hex32('qrev-t-extra'),
        team: [{ ...BASE_MEMBER }],
        outcome: 'passed',
        durationMs: 12000,
        costMicros: 1200,
      }),
      makeObs({
        id: hex32('qrev-c-extra'),
        assignment: qualRevObs[0].assignment,
        trial: hex32('qrev-t-extra'),
        team: [{ ...CAND_MEMBER }],
        outcome: 'failed',
        durationMs: 8000,
        costMicros: 800,
      }),
    );
    const { digest: digQRev } = writeV1Store(dir, projQualRev, qualRevObs);
    const outQRevSpeed = JSON.parse(
      runCli(['select', dir, projQualRev, digQRev, 'confirm'], {
        input: makeSelectInput({ preference: 'Speed' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outQRevSpeed.status, 'fallback');
    assert.ok(outQRevSpeed.reasons.includes('trial_conflict'), 'quality reversal must emit trial_conflict for Speed');

    // 3b. Speed reversal blocks Speed and Balanced, does NOT block Quality!
    const projSpeedRev = hex32('proj-speed-rev');
    const speedRevObs = makePairedObs(30, {
      seedPrefix: 'srev',
      baseOverrides: { outcome: 'failed', durationMs: 12000, costMicros: 1000 },
      candOverrides: { outcome: 'passed', durationMs: 8000, costMicros: 1000 },
    });
    // On assignment 0, add a second trial where candidate is SLOWER than baseline (reversal on speed only!)
    speedRevObs.push(
      makeObs({
        id: hex32('srev-b-extra'),
        assignment: speedRevObs[0].assignment,
        trial: hex32('srev-t-extra'),
        team: [{ ...BASE_MEMBER }],
        outcome: 'failed',
        durationMs: 8000,
        costMicros: 1000,
      }),
      makeObs({
        id: hex32('srev-c-extra'),
        assignment: speedRevObs[0].assignment,
        trial: hex32('srev-t-extra'),
        team: [{ ...CAND_MEMBER }],
        outcome: 'passed',
        durationMs: 12000,
        costMicros: 1000,
      }),
    );
    const { digest: digSRev } = writeV1Store(dir, projSpeedRev, speedRevObs);
    const outSRevBal = JSON.parse(
      runCli(['select', dir, projSpeedRev, digSRev, 'confirm'], {
        input: makeSelectInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outSRevBal.status, 'fallback');
    assert.deepEqual(outSRevBal.reasons, ['choice_curated', 'trial_conflict']);

    const outSRevSpeed = JSON.parse(
      runCli(['select', dir, projSpeedRev, digSRev, 'confirm'], {
        input: makeSelectInput({ preference: 'Speed' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outSRevSpeed.status, 'fallback');
    assert.deepEqual(outSRevSpeed.reasons, ['choice_curated', 'trial_conflict', 'preference_unsupported']);

    const outSRevQual = JSON.parse(
      runCli(['select', dir, projSpeedRev, digSRev, 'confirm'], {
        input: makeSelectInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outSRevQual.status, 'selected', 'unrelated speed reversal must not block Quality');
    assert.deepEqual(outSRevQual.reasons, ['choice_curated', 'supported']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preference: handles revoked approvals, locks, rollover, unknown v2 format intact, missing store, win32 exit 4, broken stdout exit 6, and preserves older callers', async () => {
  const dir = makePrivateStoreDir('mstack-8d-pref-err-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-err');
    const obs = makePairedObs(30, {
      seedPrefix: 'err30',
      baseOverrides: { outcome: 'failed', durationMs: 12000, costMicros: 1200 },
      candOverrides: { outcome: 'passed', durationMs: 9000, costMicros: 900 },
    });
    const { storePath, digest } = writeV1Store(dir, project, obs);

    // Revoked expensive approval on candidate -> fallback without reading store; on baseline -> approval pending
    const revCand = JSON.parse(
      runCli(['select', dir, project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Quality',
          policy: makePolicy({ candidate: { expensive: true, approved: false } }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(revCand.status, 'fallback');
    assert.equal(revCand.evidence, null);
    assert.deepEqual(revCand.reasons, ['choice_curated', 'candidate_approval']);

    const revBase = JSON.parse(
      runCli(['select', dir, project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Quality',
          policy: makePolicy({ baseline: { expensive: true, approved: false } }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(revBase.status, 'approval pending');
    assert.equal(revBase.selected, null);
    assert.equal(revBase.evidence, null);

    // Stale digest -> exit 3 conflict
    assertFailure(
      runCli(['select', dir, project, '0'.repeat(64), 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: clock }),
      3,
      'conflict',
      [project, dir],
    );

    // Lock and stage files -> exit 3 conflict, artifacts untouched
    fs.writeFileSync(`${storePath}.lock`, '{"pid":1}\n', { mode: 0o600 });
    assertFailure(
      runCli(['select', dir, project, digest, 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: clock }),
      3,
      'conflict',
    );
    assert.equal(fs.existsSync(`${storePath}.lock`), true);
    fs.unlinkSync(`${storePath}.lock`);

    fs.writeFileSync(`${storePath}.stage`, '{"partial":true', { mode: 0o600 });
    assertFailure(
      runCli(['select', dir, project, digest, 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: clock }),
      3,
      'conflict',
    );
    assert.equal(fs.existsSync(`${storePath}.stage`), true);
    fs.unlinkSync(`${storePath}.stage`);

    // UTC midnight rollover -> exit 3 conflict
    const rollover = writePinnedClockPreload(
      dir,
      [`${FIXED_TODAY}T23:59:59.999Z`, `${addDaysUtc(FIXED_TODAY, 1)}T00:00:00.001Z`],
      'rollover-8d.cjs',
    );
    assertFailure(
      runCli(['select', dir, project, digest, 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: rollover }),
      3,
      'conflict',
      [project, dir],
    );

    // Unknown v2 store -> exit 5 unsupported version, original bytes intact
    const v2Proj = hex32('proj-v2-pref');
    const v2Path = path.join(dir, `observations-${v2Proj}.json`);
    const v2Bytes = Buffer.from(`${JSON.stringify({ version: 2, project: v2Proj, future: true, observations: [] })}\n`, 'utf8');
    fs.writeFileSync(v2Path, v2Bytes, { mode: 0o600 });
    const v2Dig = sha256File(v2Path);
    assertFailure(
      runCli(['select', dir, v2Proj, v2Dig, 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: clock }),
      5,
      'unsupported version',
      [v2Proj, dir],
    );
    assert.equal(Buffer.compare(fs.readFileSync(v2Path), v2Bytes), 0);

    // Missing store -> exit 1 no store
    assertFailure(
      runCli(['select', dir, hex32('missing-store'), digest, 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: clock }),
      1,
      'no store',
    );

    // Unsupported win32 -> exit 4
    const winPreload = path.join(dir, 'win32-8d.cjs');
    fs.writeFileSync(winPreload, "Object.defineProperty(process, 'platform', { value: 'win32' });\n", { mode: 0o600 });
    assertFailure(
      runCli(['select', dir, project, digest, 'confirm'], { input: makeSelectInput({ preference: 'Quality' }), preload: winPreload }),
      4,
      'private store unsupported',
    );

    // Broken stdout -> exit 6 io error
    const broken = await runWithBrokenStdout(['select', dir, project, digest, 'confirm'], makeSelectInput({ preference: 'Quality' }), { preload: clock });
    assert.equal(broken.status, 6);
    assert.equal(broken.stderr, 'io error\n');

    // Older callers (inspect, qualify, advise) remain completely preserved
    const inspRes = runCli(['inspect', dir, project], { preload: clock });
    assert.equal(inspRes.status, 0, inspRes.stderr);
    assert.equal(JSON.parse(inspRes.stdout).store.observations.length, 60);

    const qualRes = runCli(['qualify', dir, project, digest, 'confirm'], { input: makeQuery(), preload: clock });
    assert.equal(qualRes.status, 0, qualRes.stderr);
    assert.equal(JSON.parse(qualRes.stdout).band.name, 'qualified');

    const advRes = runCli(['advise', dir, project, digest, 'confirm'], {
      input: { version: 1, query: makeQuery(), policy: makePolicy({ baseline: { expensive: true, approved: false } }) },
      preload: clock,
    });
    assert.equal(advRes.status, 0, advRes.stderr);
    const advOut = JSON.parse(advRes.stdout);
    assert.equal(advOut.status, 'advisory', '8C advise must still treat expensive baseline as informational');
    assert.equal(advOut.active, 'baseline');
    assert.equal(advOut.alternative, 'candidate');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const FORBIDDEN_HOST_TOOLS =
  /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;

function readSkillBody(skillPath) {
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillPath} must open with YAML frontmatter`);
  return { raw, fm: fm[0], body: raw.slice(fm[0].length) };
}

test('routing: mstack-best-model-for dispatches explicit empirical selection before 8C, 8B, 8A, and curated advice, forbids implicit selection, enforces separate approvals, and isolates called mode', () => {
  const skillPath = path.join(SKILL_DIR, 'SKILL.md');
  const { raw, body } = readSkillBody(skillPath);
  const descMatch = raw.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, 'SKILL.md must define a description');
  const desc = descMatch[1].trim();
  assert.ok(desc.startsWith('Use when'), 'description must start with Use when');
  assert.ok(desc.length <= 1024, `description length ${desc.length} must be <= 1024`);
  assert.match(desc, /empirical model selection/i);
  assert.match(desc, /Balanced, Quality, Speed or Economy/);
  assert.match(desc, /empirical model advice/i);
  assert.match(desc, /compare or qualify comparable model evidence/i);
  assert.match(desc, /local model outcome observations/i);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, 'SKILL.md body must stay within 24,000 bytes');

  const modesStart = body.indexOf('## Two modes');
  const vendorsStart = body.indexOf('## Vendors');
  assert.ok(modesStart >= 0 && vendorsStart > modesStart);
  const modesSec = body.slice(modesStart, vendorsStart);

  const selectIdx = modesSec.search(/references\/model-preferences\.md/i);
  const adviceIdx = modesSec.search(/references\/model-advice\.md/i);
  const qualifyIdx = modesSec.search(/references\/model-evidence\.md/i);
  const obsIdx = modesSec.search(/references\/observations\.md/i);
  const askIdx = modesSec.search(/If the task or the vendor is missing, ask for both/i);
  assert.ok(selectIdx >= 0, 'User mode must route explicit empirical model selection to references/model-preferences.md');
  assert.ok(adviceIdx > selectIdx, '8D empirical selection must precede 8C empirical advice');
  assert.ok(qualifyIdx > adviceIdx, '8C empirical advice must precede 8B evidence qualification');
  assert.ok(obsIdx > qualifyIdx, '8B evidence qualification must precede 8A observation management');
  assert.ok(askIdx > obsIdx, '8D, 8C, 8B, and 8A must precede curated model advice');

  const selectBulletStart = modesSec.indexOf('**Explicit empirical model selection first**');
  const adviceBulletStart = modesSec.indexOf('**Explicit empirical advice**');
  assert.ok(selectBulletStart >= 0 && adviceBulletStart > selectBulletStart, '8D bullet must precede 8C bullet');
  const selectSec = modesSec.slice(selectBulletStart, adviceBulletStart);

  // Explicit opt-in guard (mutation target for Task 1.3 step 10)
  assert.match(
    selectSec,
    /explicitly opts? into empirical model selection/i,
    '8D branch must require explicit opt-in to empirical model selection',
  );
  assert.match(
    selectSec,
    /never infer(?: empirical)? selection from preference words alone|do not infer(?: empirical)? selection from preference words alone/i,
    '8D branch must forbid inferring selection from preference words alone, saved data, profile, or evidence',
  );
  assert.match(selectSec, /saved data|profile|evidence/i);
  assert.match(selectSec, /ask once in one question[\s\S]*stop without assuming values or touching observation storage/i);
  assert.match(selectSec, /distinct explicit (?:user )?approvals?|separate explicit (?:user )?approval/i);
  assert.match(selectSec, /expensive|premium/i);
  assert.match(selectSec, /ten-column result block/i);
  assert.match(selectSec, /stale-table warning|three months old/i);
  assert.match(selectSec, /never execute|no execution|recommendation only/i);
  // Leader #3: SKILL.md must separate approved-evidence output from no-evidence (evidence: null) output
  assert.match(selectSec, /no observation evidence was used|no evidence was used/i, 'SKILL.md 8D branch must say when no evidence was used and why');
  assert.match(selectSec, /never fabricate dates, digests,? or counts/i, 'SKILL.md 8D branch must forbid fabricating dates, digests, or counts');
  assert.match(selectSec, /never name a forbidden alternative or recommend an unapproved model/i, 'SKILL.md 8D branch must forbid naming a forbidden alternative or recommending unapproved models');

  // Called mode isolates 8D, 8C, 8B, and 8A
  const calledSec = modesSec.slice(modesSec.indexOf('**Called mode**'));
  assert.match(calledSec, /never enters empirical (?:model )?selection/i);
  assert.match(calledSec, /never enters empirical advice, evidence qualification, or observation management/i);
  assert.match(calledSec, /never reads or writes observation storage/i);

  assert.equal(sha256File(path.join(SKILL_DIR, 'references/model-table.md')), MODEL_TABLE_SHA256);

  // Claude #1: model-advice.md and SKILL.md must not say "8C only" or "until 8D" where 8D reuses eligibility rules
  const adviceRefText = fs.readFileSync(path.join(SKILL_DIR, 'references/model-advice.md'), 'utf8');
  assert.doesNotMatch(adviceRefText, /8C only/i, 'model-advice.md must not say "8C only" for vendor eligibility reused by 8D');
  assert.doesNotMatch(adviceRefText, /no dispatch outside 8C,/i, 'model-advice.md must allow eligibility use by 8D selection');
  assert.doesNotMatch(adviceRefText, /until 8D/i, 'model-advice.md must not say "until 8D" now that 8D ships');
  assert.match(
    adviceRefText,
    /optional for 8C advice and required for 8D selection/i,
    'model-advice.md must state vendor eligibility is optional for 8C advice and required for 8D selection',
  );
  assert.match(
    adviceRefText,
    /8D(?: empirical)? selection adds quality floors and budget gates through `references\/model-preferences\.md`/i,
    'model-advice.md must route 8D quality floors and budget gates through references/model-preferences.md',
  );
  assert.doesNotMatch(body, /8C only/i, 'SKILL.md must not restrict reused vendor eligibility check to 8C only');
});

test('routing: mstack-auto places 8D empirical selection before 8C advice, 8B qualification, and 8A observations', () => {
  const autoText = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  const tableSec = autoText.split(/\n## Routing table[ \t]*\r?\n/)[1].split(/\n## /)[0];
  const row = tableSec.split('\n').find((l) => l.includes('`mstack-best-model-for`'));
  assert.ok(row, 'mstack-auto must contain a routing row for mstack-best-model-for');

  const idx8D = row.search(/empirical model selection/i);
  const idx8C = row.search(/empirical (?:model )?advice/i);
  const idx8B = row.search(/compare or qualify comparable model/i);
  const idx8A = row.search(/record, inspect, export or delete local model outcome observations/i);
  assert.ok(idx8D >= 0, 'mstack-auto row must include 8D empirical model selection');
  assert.ok(idx8C > idx8D, '8D empirical selection clause must precede 8C clause');
  assert.ok(idx8B > idx8C, '8C clause must precede 8B clause');
  assert.ok(idx8A > idx8B, '8B clause must precede 8A clause');
  assert.match(row.slice(idx8D, idx8C), /Balanced, Quality, Speed or Economy/);
  assert.match(row, /not benchmark run history \(`mstack-benchmark`\)/i);
  assert.match(row, /`mstack-learn`/i);
});

test('routing: references/model-preferences.md is host-neutral, documents ordered statuses, reasons, standalone unknown pause, distinct approvals, output contract, rollback, and runs its UTC-relative synthetic example offline', () => {
  const refPath = path.join(SKILL_DIR, 'references/model-preferences.md');
  assert.equal(fs.existsSync(refPath), true, 'references/model-preferences.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'references/model-preferences.md must stay host-neutral');
  assert.doesNotMatch(text, /\bagy -p\b|\bclaude -p\b|\bcodex exec\b/, 'model-preferences.md must not embed raw vendor CLI commands');
  assert.doesNotMatch(text, /plugins\/mstack-vendors\//, 'model-preferences.md must reference mstack-vendors by name only');

  // Explicit opt-in, no implicit selection, reuse 8C by reference
  assert.match(text, /explicit opt-in to empirical model selection/i);
  assert.match(text, /never infer(?: empirical)? selection from preference words alone/i);
  assert.match(text, /references\/model-advice\.md/);
  assert.match(text, /mstack-vendors/);

  // Standalone unknown pause and explicit off confirmation
  assert.match(text, /standalone[\s\S]*active (?:resource )?limits[\s\S]*no matching (?:current )?5D result[\s\S]*pauses? as `unknown`/i);
  assert.match(text, /`off`[\s\S]*explicit user confirmation/i);

  // Ordered status and reason table
  for (const status of ['no model fits', 'pause', 'wait', 'approval pending', 'fallback', 'selected']) {
    assert.ok(text.includes(`\`${status}\``), `model-preferences.md must document status ${status}`);
  }
  for (const code of [
    'choice_<choice>',
    'baseline_rules',
    'baseline_approval',
    'baseline_budget_<state>',
    'candidate_approval',
    'candidate_budget_<state>',
    'exact_choice',
    'insufficient_count',
    'hold_active',
    'baseline_mandatory_failed',
    'baseline_critical_failed',
    'candidate_mandatory_failed',
    'candidate_critical_failed',
    'quality_loss',
    'trial_conflict',
    'preference_unsupported',
    'supported',
  ]) {
    assert.ok(text.includes(`\`${code}\``), `model-preferences.md must document reason code ${code}`);
  }

  // Distinct approvals, resume recheck, output format, rollback
  assert.match(text, /selection opt-in/i);
  assert.match(text, /expensive|premium/i);
  assert.match(text, /proposed policy/i);
  assert.match(text, /store access/i);
  assert.match(text, /side-specific aggregate/i);
  assert.match(text, /recheck[\s\S]*resume/i);
  assert.match(text, /unknown cost and (?:remaining )?quota remain unknown/i);
  assert.match(text, /no implicit grant/i);
  assert.match(text, /ten-column[\s\S]*result block/i);
  assert.match(text, /\*\*Rollback\.\*\*/);

  // Leader #3: Output format separates no-evidence (evidence: null) cases from approved-evidence (selected / fallback) cases
  const outSec = text.slice(text.indexOf('## Output format'), text.indexOf('## Limitations and rollback'));
  assert.match(outSec, /When no approved evidence was evaluated[\s\S]*`evidence: null`/i, 'Output format must define a separate rule for evidence: null / no-read cases');
  assert.match(outSec, /explicitly state that no observation evidence was used and why/i);
  assert.match(outSec, /never fabricate dates, digests, counts/i);
  assert.match(outSec, /never name a forbidden or disallowed alternative[\s\S]*never recommend an unapproved model/i);
  assert.match(outSec, /When approved evidence was evaluated[\s\S]*`selected` or evidence-based `fallback`/i, 'Output format must define a separate rule for approved evidence cases');
  assert.match(outSec, /store digest[\s\S]*UTC `asOf` date[\s\S]*independent assignment count[\s\S]*band[\s\S]*eligible non-selected alternative/i);

  // Runnable UTC-relative synthetic example in private scratch
  const exIdx = text.indexOf('## Runnable synthetic example');
  assert.ok(exIdx >= 0, 'model-preferences.md must include a Runnable synthetic example section');
  const bashBlocks = [...text.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable synthetic example must include a bash block');
  const exBlock = bashBlocks[0];
  assert.doesNotMatch(exBlock, /"day":"20\d{2}-\d{2}-\d{2}"/, 'Synthetic example must compute UTC dates dynamically');
  assert.ok(exBlock.includes('node "$CLI" select "$STORE_DIR" "$PROJECT" "$DIGEST" confirm'), 'Example must invoke select');

  const scratch = makePrivateStoreDir('mstack-8d-docex-');
  try {
    const work = path.join(scratch, 'work');
    fs.mkdirSync(work, { mode: 0o700 });
    const scriptBody = exBlock
      .replaceAll('<skill-dir>', SKILL_DIR)
      .replaceAll('<abs-private-dir>', path.join(scratch, 'obs-store'));

    const run = spawnSync('bash', ['-c', scriptBody], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `Runnable 8D synthetic example failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
    const out = JSON.parse(run.stdout.trim().split('\n').pop());
    assert.equal(out.version, 1);
    assert.equal(out.preference, 'Economy');
    assert.equal(out.status, 'selected');
    assert.equal(out.selected, 'candidate');
    assert.deepEqual(out.reasons, ['choice_curated', 'supported']);
    assert.equal(out.evidence.count, 30);
    assert.equal(out.evidence.band.name, 'qualified');
    assert.deepEqual(out.evidence.holds, []);

    // Leader #3 behavioral check: approved evidence fallback carries real digest/asOf/count/band, while no-read gate outcomes return evidence: null
    const storeDir = path.join(scratch, 'obs-store');
    const project = '0123456789abcdef0123456789abcdef';
    const digest = sha256File(path.join(storeDir, `observations-${project}.json`));
    const exQuery = {
      version: 1,
      source: 'controlled',
      task: 'review',
      skill: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      difficulty: 'medium',
      profile: 'Standard',
      baseline: [{
        vendor: 'claude',
        model: 'dddddddddddddddddddddddddddddddd',
        version: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
        effort: 'medium',
        role: 'reviewer',
      }],
      candidate: [{
        vendor: 'codex',
        model: 'ffffffffffffffffffffffffffffffff',
        version: '12121212121212121212121212121212',
        effort: 'medium',
        role: 'reviewer',
      }],
    };
    // Evidence-based fallback (Speed has equal duration -> preference_unsupported) carries real traceable evidence
    const evFallback = JSON.parse(
      runCli(['select', storeDir, project, digest, 'confirm'], {
        input: makeSelectInput({ query: exQuery, preference: 'Speed' }),
      }).stdout,
    );
    assert.equal(evFallback.status, 'fallback');
    assert.equal(evFallback.selected, 'baseline');
    assert.equal(evFallback.evidence.digest, digest);
    assert.equal(evFallback.evidence.count, 30);
    assert.equal(evFallback.evidence.band.name, 'qualified');
    assert.match(evFallback.evidence.asOf, /^\d{4}-\d{2}-\d{2}$/);

    // No-read gate outcomes (exact_choice lock, wait, pause, approval pending, candidate denied) return evidence: null with zero store read
    for (const [label, overrides, expectedStatus] of [
      ['locked', { policy: makePolicy({ choice: 'named' }) }, 'fallback'],
      ['wait', { budget: { baseline: 'WAIT', candidate: 'FIT' } }, 'wait'],
      ['pause', { budget: { baseline: 'PAUSE', candidate: 'FIT' } }, 'pause'],
      ['approval', { policy: makePolicy({ baseline: { expensive: true, approved: false } }) }, 'approval pending'],
      ['cand-denied', { policy: makePolicy({ candidate: { permitted: false } }) }, 'fallback'],
    ]) {
      const noEv = JSON.parse(
        runCli(['select', '/nonexistent/must-not-read', project, digest, 'confirm'], {
          input: makeSelectInput({ query: exQuery, preference: 'Economy', ...overrides }),
        }).stdout,
      );
      assert.equal(noEv.status, expectedStatus, `${label} status`);
      assert.equal(noEv.evidence, null, `${label} must emit evidence: null with zero store reads`);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('routing: README.md and AGENTS.md place 8D immediately before 8C with opt-in, worked example, and rollback while preserving 8C-to-7D order', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  const idx8D = readme.indexOf('### Opt-in empirical model selection under preferences and budgets (8D) and rollback');
  const idx8C = readme.indexOf('### Empirical model alternatives beside curated advice (8C) and rollback');
  const idx8B = readme.indexOf('### Comparable model evidence qualification (8B) and rollback');
  assert.ok(idx8D >= 0 && idx8C > idx8D && idx8B > idx8C, '8D subsection must appear immediately before 8C heading');
  assert.doesNotMatch(readme.slice(idx8D + 1, idx8C), /^### /m, 'no other ### heading may sit between 8D and 8C');

  const sec8D = readme.slice(idx8D, idx8C);
  assert.match(sec8D, /scripts\/observations\.mjs.*select/);
  assert.match(sec8D, /references\/model-preferences\.md/);
  assert.match(sec8D, /Balanced/);
  assert.match(sec8D, /Quality/);
  assert.match(sec8D, /Speed/);
  assert.match(sec8D, /Economy/);
  assert.match(sec8D, /opt-in/i);
  assert.match(sec8D, /rollback|roll back/i);
  assert.match(sec8D, /BLOCKED/);

  const a8D = agents.indexOf('Increment 8D');
  const a8C = agents.indexOf('Increment 8C');
  assert.ok(a8D >= 0 && a8C > a8D, 'AGENTS.md must document Increment 8D before Increment 8C');
  assert.match(agents.slice(a8D, a8C), /references\/model-preferences\.md/);
  assert.match(agents.slice(a8D, a8C), /select/);
  assert.match(agents.slice(a8D, a8C), /rollback/i);
});

test('build: mstack-build SKILL.md, budgets.md, and both writer paths enforce manual chat handoff, fresh pre-dispatch 5D checks, mismatch rejections, and zero storage access', () => {
  const buildSkill = readSkillBody(path.join(BUILD_SKILL_DIR, 'SKILL.md'));
  const budgetsText = fs.readFileSync(path.join(BUILD_SKILL_DIR, 'references/budgets.md'), 'utf8');
  const lanesText = fs.readFileSync(path.join(BUILD_SKILL_DIR, 'references/lanes-intake-and-briefs.md'), 'utf8');
  const devText = fs.readFileSync(path.join(BUILD_SKILL_DIR, 'references/developer-brief-and-delivery.md'), 'utf8');

  // SKILL.md body cap and exact Models pointer
  assert.ok(Buffer.byteLength(buildSkill.body, 'utf8') <= 24000, 'mstack-build SKILL.md body must stay <= 24,000 bytes');
  assert.ok(
    buildSkill.body.includes('For empirical choices see `references/budgets.md` › `Empirical model choices`.'),
    'mstack-build SKILL.md §0 Models must point to references/budgets.md › Empirical model choices',
  );
  assert.doesNotMatch(buildSkill.body, /observations\.mjs|private-observations/i, 'mstack-build SKILL.md must not reference observation storage');

  // budgets.md host-neutral, opening narrow exception for unbudgeted confirmed off, and contains ## Empirical model choices
  assert.doesNotMatch(budgetsText, FORBIDDEN_HOST_TOOLS, 'budgets.md must stay host-neutral');
  const openingSec = budgetsText.slice(0, budgetsText.indexOf('## Units and scope'));
  assert.match(
    openingSec,
    /narrow exception[\s\S]*`?## Empirical model choices`?[\s\S]*confirmed `off`[\s\S]*no budgets activated/i,
    'budgets.md opening must state narrow exception for Empirical model choices with confirmed off and no budgets activated',
  );
  assert.match(openingSec, /keep ordinary delivery and profile execution unchanged/i);

  const empStart = budgetsText.indexOf('## Empirical model choices');
  assert.ok(empStart >= 0, 'budgets.md must contain ## Empirical model choices');
  const empSec = budgetsText.slice(empStart);
  const verifySec = empSec.slice(empSec.indexOf('### Verification, mismatch rejection, and writer-path boundaries'));
  const verifyItem1 = verifySec.slice(verifySec.indexOf('1. **Exact match'), verifySec.indexOf('2. **Resume'));
  const verifyItem2 = verifySec.slice(verifySec.indexOf('2. **Resume'), verifySec.indexOf('3. **Both writer paths'));
  assert.ok(verifyItem1.length > 0 && verifyItem2.length > 0, 'Verification section must contain items 1 and 2');

  // Leader #2 + Claude #1: pre-handoff pins unconfirmed absence -> unknown and confirmed off without fake FIT or activating budgets
  const assertPreHandoffUnconfirmedRule = (doc) => {
    const start = doc.indexOf('## Empirical model choices');
    assert.ok(start >= 0, 'budgets.md must contain ## Empirical model choices');
    const sec = doc.slice(start);
    const pre = sec.slice(
      sec.indexOf('### Pause points and manual chat handoff'),
      sec.indexOf('### Verification, mismatch rejection, and writer-path boundaries'),
    );
    assert.match(
      pre,
      /confirmed `off`[\s\S]*never report(?:ing)? a fake `FIT`[\s\S]*never activat(?:e|ing) budgets/i,
      'Pre-handoff must handle confirmed off without fake FIT or activating budgets',
    );
    assert.match(
      pre,
      /treat unconfirmed absence of limits as `unknown`/,
      'Pre-handoff must pin exact clause: treat unconfirmed absence of limits as `unknown`',
    );
  };
  assertPreHandoffUnconfirmedRule(budgetsText);
  assert.throws(
    () => assertPreHandoffUnconfirmedRule(budgetsText.replace(', and treat unconfirmed absence of limits as `unknown`', '')),
    'deleting the unconfirmed-absence clause from budgets.md must fail pre-handoff assertion',
  );
  assert.throws(
    () => assertPreHandoffUnconfirmedRule(budgetsText.replace('treat unconfirmed absence of limits as `unknown`', 'treat unconfirmed absence of limits as `off`')),
    'changing unconfirmed absence from unknown to off in budgets.md must fail pre-handoff assertion',
  );
  assert.match(
    verifyItem1,
    /revalidate that no resource limits or `Profile execution v3` markers became active and that confirmed `off` still holds, never reporting a fake `FIT`/i,
    'Post-return item 1 must revalidate confirmed off without fake FIT',
  );

  // Manual chat handoff, no cross-skill reads, no files, no raw amounts/evidence, no called-mode native data
  assert.match(empSec, /manual chat handoff/i);
  assert.match(empSec, /never a file|no file pass-through/i);
  assert.match(empSec, /no cross-skill reads|never reads? observation storage/i);
  assert.match(empSec, /no raw amounts or evidence/i);
  assert.match(empSec, /no native data[\s\S]*called mode|never pass[\s\S]*called mode/i);
  assert.match(empSec, /no new reservation, state,? or schema/i);
  assert.match(empSec, /never use estimates as actual charges/i);
  assert.match(empSec, /unknown required limits pause/i);

  // Pause points and all summary + return fields
  assert.match(empSec, /developer §0 setup[\s\S]*lanes §3/i);
  for (const fieldRe of [
    /current run/i,
    /ordered item IDs/i,
    /\brole\b/i,
    /two exact configurations[\s\S]*vendor[\s\S]*version[\s\S]*effort/i,
    /\bpreference\b/i,
    /`?seq`? and `?epoch`?/i,
    /FIT[\s\S]*WAIT[\s\S]*PAUSE[\s\S]*unknown[\s\S]*off/i,
    /ten-column row/i,
    /explicit confirmation/i,
  ]) {
    assert.match(empSec, fieldRe, `Empirical model choices must document ${fieldRe}`);
  }

  // Rejection rules and exact item-1 post-return recheck (Claude #2: pinned strictly in item 1 alone, separate from item 2)
  assert.match(
    verifyItem1,
    /Verify every returned field against the current run context, and before dispatch rerun both side-specific 5D checks freshly \(or, for confirmed `off`, revalidate that no resource limits or `Profile execution v3` markers became active and that confirmed `off` still holds, never reporting a fake `FIT`\)\./,
    'Verification item 1 must explicitly require rerunning both side-specific 5D checks (or revalidating confirmed off) before dispatch after the returned handoff',
  );
  assert.match(
    verifyItem1,
    /Reject any changed item, changed `seq`, changed `epoch`, changed role, changed approvals, changed limits, stale run, changed budgets, or any other mismatch\./,
    'Verification item 1 must reject changed item, seq, epoch, role, approvals, limits, stale run, or changed budgets',
  );
  assert.match(verifyItem2, /Require fresh 5D checks \(or revalidated confirmed `off`\) before dispatch and a fresh handoff on resume/i);
  assert.match(verifyItem2, /missing required state on resume pauses/i);
  assert.match(verifyItem1, /candidate-only `WAIT` never authorizes dispatch/i);
  assert.match(verifyItem2, /fall back only to permitted ordinary choices within the budget/i);

  // Both writer paths reference Empirical model choices and enforce writer-specific constraints and relative ordering
  const assertLanesSec3EmpiricalOrder = (doc) => {
    const sec3Start = doc.indexOf('## Section 3: Lane models, effort and expensive-model gate');
    const sec4Start = doc.indexOf('## Section 4: Reference files and skills table');
    assert.ok(sec3Start >= 0 && sec4Start > sec3Start, 'lanes-intake-and-briefs.md must contain Section 3 before Section 4');
    const sec3 = doc.slice(sec3Start, sec4Start);
    assert.doesNotMatch(sec3, /^7\.\s/m, 'lanes §3 must not add a numbered item 7');
    const r4 = '4. **Escalation exception:**';
    const empMarker = 'If the user explicitly requests empirical model selection on an otherwise flexible lane assignment';
    const r5 = '5. **Expensive lane models (separate turn, before `check-lanes.mjs`):**';
    const r6 = '6. **Check before spawning:**';
    assert.match(
      sec3,
      /If the user explicitly requests empirical model selection on an otherwise flexible lane assignment \(explicit opt-in only\), pause here before item 5 and before writing the lane table to follow `references\/budgets\.md` › `Empirical model choices` for the manual chat handoff/,
      'lanes §3 must contain the unnumbered opt-in empirical handoff conditional pausing before item 5 and lane table',
    );
    const idx4 = sec3.indexOf(r4);
    const idxEmp = sec3.indexOf(empMarker);
    const idx5 = sec3.indexOf(r5);
    const idx6 = sec3.indexOf(r6);
    assert.ok(idx4 >= 0 && idx5 >= 0 && idx6 >= 0, 'lanes §3 must preserve rules 4, 5, and 6 unchanged');
    assert.ok(idxEmp > idx4 && idxEmp < idx5 && idx5 < idx6, 'lanes §3 unnumbered empirical conditional must appear after rule 4 and before rule 5');
  };
  assertLanesSec3EmpiricalOrder(lanesText);
  const lanesEmpMatch = lanesText.match(/\n\nIf the user explicitly requests empirical model selection[^\n]+/);
  assert.ok(lanesEmpMatch, 'lanes §3 unnumbered empirical paragraph must be extractable for mutation checks');
  assert.throws(
    () => assertLanesSec3EmpiricalOrder(lanesText.replace(lanesEmpMatch[0], '')),
    'deleting the lanes §3 empirical conditional must fail assertion',
  );
  const lanesMovedAfter6 = lanesText
    .replace(lanesEmpMatch[0], '')
    .replace(/(6\. \*\*Check before spawning:\*\*[^\n]+)/, `$1${lanesEmpMatch[0]}`);
  assert.throws(
    () => assertLanesSec3EmpiricalOrder(lanesMovedAfter6),
    'moving the lanes §3 empirical conditional after item 6 must fail ordering assertion',
  );
  const lanesMovedAfter5 = lanesText
    .replace(lanesEmpMatch[0], '')
    .replace(/(5\. \*\*Expensive lane models[^\n]+)/, `$1${lanesEmpMatch[0]}`);
  assert.throws(
    () => assertLanesSec3EmpiricalOrder(lanesMovedAfter5),
    'moving the lanes §3 empirical conditional after item 5 must fail ordering assertion',
  );

  assert.match(lanesText, /references\/budgets\.md`?\s*›\s*`?Empirical model choices`?/);
  assert.match(lanesText, /host-vendor only/i);
  assert.match(lanesText, /check-lanes\.mjs/i);
  assert.match(lanesText, /never override lane gates/i);
  assert.doesNotMatch(lanesText, /observations\.mjs|private-observations/i, 'lanes reference must have no observation storage paths');

  const assertDevSec01EmpiricalOrder = (doc) => {
    const item1Start = doc.indexOf('1. **Developer model and effort (one question).**');
    const item2Start = doc.indexOf('2. **Expensive developer model (separate turn).**');
    assert.ok(item1Start >= 0 && item2Start > item1Start, 'developer-brief-and-delivery.md must contain §0 items 1 and 2');
    const item1 = doc.slice(item1Start, item2Start);
    assert.match(
      item1,
      /Restate the goal and smallest change \(`references\/working-style\.md`\) and include the upfront approval disclosure from this host's file › `When another vendor writes` › `Approvals`\./,
      'dev §0.1 must preserve the initial goal and upfront approval disclosure',
    );
    assert.match(
      item1,
      /After the developer role is chosen \(keeping role choice separate from model or effort confirmation\), if the user explicitly requests empirical model selection for an otherwise flexible developer assignment, pause before asking to confirm a developer model or starting effort and follow `references\/budgets\.md` › `Empirical model choices` for the manual chat handoff/,
      'dev §0.1 must distinguish role choice from model confirmation and pause for opt-in empirical handoff before model/effort confirmation',
    );
    const idxDisclosure = item1.indexOf('include the upfront approval disclosure');
    const idxRoleSep = item1.indexOf('keeping role choice separate from model or effort confirmation');
    const idxEmp = item1.indexOf('if the user explicitly requests empirical model selection');
    const idxAskConfirm = item1.indexOf('ask once with your question tool');
    assert.ok(
      idxDisclosure >= 0 && idxRoleSep > idxDisclosure && idxEmp > idxDisclosure && idxEmp < idxAskConfirm,
      'dev §0.1 must place initial disclosure first, then role-vs-model separation and empirical conditional before asking to confirm model/effort',
    );
  };
  assertDevSec01EmpiricalOrder(devText);
  const devEmpSentenceRe = / After the developer role is chosen \(keeping role choice separate from model or effort confirmation\), if the user explicitly requests empirical model selection[\s\S]*?before dispatch and on resume\./;
  const devEmpMatch = devText.match(devEmpSentenceRe);
  assert.ok(devEmpMatch, 'dev §0.1 empirical conditional must be extractable for mutation checks');
  assert.throws(
    () => assertDevSec01EmpiricalOrder(devText.replace(devEmpMatch[0], '')),
    'deleting the dev §0.1 empirical conditional must fail assertion',
  );
  const devMovedAfterAsk = devText
    .replace(devEmpMatch[0], '')
    .replace(/(resolves to its `Claude headless id` in `Models:`\.)/, `$1${devEmpMatch[0]}`);
  assert.throws(
    () => assertDevSec01EmpiricalOrder(devMovedAfterAsk),
    'moving the dev §0.1 empirical conditional after model confirmation must fail ordering assertion',
  );
  const devMovedBeforeDisclosure = devText
    .replace(devEmpMatch[0], '')
    .replace('1. **Developer model and effort (one question).**', `1. **Developer model and effort (one question).**${devEmpMatch[0]}`);
  assert.throws(
    () => assertDevSec01EmpiricalOrder(devMovedBeforeDisclosure),
    'moving the dev §0.1 empirical conditional before initial disclosure must fail ordering assertion',
  );

  assert.match(devText, /references\/budgets\.md`?\s*›\s*`?Empirical model choices`?/);
  assert.match(devText, /user-confirmed starting choice/i);
  assert.doesNotMatch(devText, /observations\.mjs|private-observations/i, 'developer reference must have no observation storage paths');
});

test('build: executes real budget.mjs FIT/WAIT/PAUSE/invalid checks alongside observations.mjs select and verifies changed-item and seq/epoch handoff mismatch rejection', () => {
  const dir = makePrivateStoreDir('mstack-8d-build-5d-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-build-handoff');
    const obs = makePairedObs(30, {
      seedPrefix: 'b5d',
      baseOverrides: { durationMs: 12000, costMicros: 2000, unit: 'USD' },
      candOverrides: { durationMs: 9000, costMicros: 900, unit: 'USD' },
    });
    const { digest } = writeV1Store(dir, project, obs);

    const runBudget = (args, input = undefined) =>
      spawnSync(process.execPath, [BUDGET_CLI_PATH, ...args], { encoding: 'utf8', input });

    // 1. Real 5D side-specific checks on identical items (1.1, 1.2) and identical used/reserved state, differing proposed needs
    // Case A: Both FIT -> select under Economy returns selected candidate
    const baseFit = runBudget(['dispatch'], [
      '1.1 decide 2:0:0:1 2:0:0:1 off off off 500000:100000:0:200000',
      '1.2 decide 2:0:0:1 2:0:0:1 off off off 500000:100000:0:200000',
    ].join('\n'));
    const candFit = runBudget(['dispatch'], [
      '1.1 decide 2:0:0:1 2:0:0:1 off off off 500000:100000:0:90000',
      '1.2 decide 2:0:0:1 2:0:0:1 off off off 500000:100000:0:90000',
    ].join('\n'));
    assert.equal(baseFit.status, 0);
    assert.equal(candFit.status, 0);
    const selFit = JSON.parse(
      runCli(['select', dir, project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Economy',
          budget: { baseline: JSON.parse(baseFit.stdout).status, candidate: JSON.parse(candFit.stdout).status },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(selFit.status, 'selected');
    assert.equal(selFit.selected, 'candidate');

    // Case B: Baseline PAUSE (proposed cost exceeds cap), Candidate FIT -> select returns pause (no store read)
    const basePause = runBudget(['dispatch'], '1.1 decide 2:0:0:1 off off off off 500000:400000:0:200000\n');
    assert.equal(basePause.status, 1);
    assert.equal(JSON.parse(basePause.stdout).status, 'PAUSE');
    const selPause = JSON.parse(
      runCli(['select', '/nonexistent/no-read', project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Economy',
          budget: { baseline: JSON.parse(basePause.stdout).status, candidate: 'FIT' },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(selPause.status, 'pause');
    assert.equal(selPause.selected, null);
    assert.deepEqual(selPause.reasons, ['choice_curated', 'baseline_budget_pause']);

    // Case C: Baseline FIT (1 slot), Candidate WAIT (2 slots at cap 2 with 1 running) -> select returns fallback (never dispatches)
    const baseOneSlot = runBudget(['dispatch'], '1.1 decide 2:1:0:1 off off off off off\n');
    const candTwoSlots = runBudget(['dispatch'], '1.1 decide 2:1:0:2 off off off off off\n');
    assert.equal(baseOneSlot.status, 0);
    assert.equal(candTwoSlots.status, 1);
    assert.equal(JSON.parse(candTwoSlots.stdout).status, 'WAIT');
    const selCandWait = JSON.parse(
      runCli(['select', '/nonexistent/no-read', project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Economy',
          budget: { baseline: JSON.parse(baseOneSlot.stdout).status, candidate: JSON.parse(candTwoSlots.stdout).status },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(selCandWait.status, 'fallback');
    assert.equal(selCandWait.selected, 'baseline');
    assert.deepEqual(selCandWait.reasons, ['choice_curated', 'candidate_budget_wait']);

    // Case D (Claude #2): Invalid 5D input -> exit 2, empty stdout, generic stderr -> derived as 'unknown' in code -> pause
    const mapBudgetCliToSelectState = (res) => {
      if ((res.status === 0 || res.status === 1) && typeof res.stdout === 'string' && res.stdout.trim().length > 0) {
        try {
          const st = JSON.parse(res.stdout).status;
          if (st === 'FIT' || st === 'WAIT' || st === 'PAUSE') return st;
        } catch {
          return 'unknown';
        }
      }
      return 'unknown';
    };
    const bad5d = runBudget(['dispatch'], '1.1 decide bad:tuple off off off off off\n');
    assert.equal(bad5d.status, 2);
    assert.equal(bad5d.stdout, '');
    const derivedBadState = mapBudgetCliToSelectState(bad5d);
    assert.equal(derivedBadState, 'unknown', 'failed exit-2 budget.mjs output must map to unknown');
    const selUnknown = JSON.parse(
      runCli(['select', '/nonexistent/no-read', project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Economy',
          budget: { baseline: derivedBadState, candidate: mapBudgetCliToSelectState(candFit) },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(selUnknown.status, 'pause');
    assert.deepEqual(selUnknown.reasons, ['choice_curated', 'baseline_budget_unknown']);

    // Case E (Leader #2 negative checks): illustration only (not proof of budgets.md wording, which is pinned directly
    // in the build doc test above); confirms CLI behavior when unconfirmed absence maps to 'unknown' (pause, never fake FIT)
    // vs confirmed 'off' (selected cleanly).
    const mapUnbudgetedState = ({ userConfirmedNoLimits, activeLimitsPresent }) => {
      if (activeLimitsPresent) return 'unknown';
      return userConfirmedNoLimits ? 'off' : 'unknown';
    };
    const unconfirmedOffState = mapUnbudgetedState({ userConfirmedNoLimits: false, activeLimitsPresent: false });
    assert.equal(unconfirmedOffState, 'unknown', 'unconfirmed absence of limits must map to unknown, never fake FIT');
    const selUnconfirmedOff = JSON.parse(
      runCli(['select', '/nonexistent/no-read', project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Economy',
          budget: { baseline: unconfirmedOffState, candidate: unconfirmedOffState },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(selUnconfirmedOff.status, 'pause');
    assert.deepEqual(selUnconfirmedOff.reasons, ['choice_curated', 'baseline_budget_unknown', 'candidate_budget_unknown']);

    const confirmedOffState = mapUnbudgetedState({ userConfirmedNoLimits: true, activeLimitsPresent: false });
    assert.equal(confirmedOffState, 'off');
    const selConfirmedOff = JSON.parse(
      runCli(['select', dir, project, digest, 'confirm'], {
        input: makeSelectInput({
          preference: 'Economy',
          budget: { baseline: confirmedOffState, candidate: confirmedOffState },
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(selConfirmedOff.status, 'selected');
    assert.equal(selConfirmedOff.selected, 'candidate');

    // 2. Concrete changed-item and seq/epoch verification via real budget.mjs resume-v3
    const v3LogSeq1 = [
      '# Progress',
      '',
      '## Log',
      '- 2026-12-14 04:30 Profile execution v3: seq=1 epoch=1 change=regular limits=agents,cost queue=J1:launch:1.1,J2:launch:1.2 active=none counts=1.1:0:0,1.2:0:0 status=fit reason=none next=launch',
      '',
    ].join('\n');
    const v3LogSeq2 = `${v3LogSeq1}- 2026-12-14 04:31 Profile execution v3: seq=2 epoch=1 change=regular limits=agents,cost queue=J2:launch:1.2 active=J1:launch:1.1 counts=1.1:0:0,1.2:0:0 status=fit reason=none next=settle\n`;
    const r1 = JSON.parse(runBudget(['resume-v3', 'sha1'], v3LogSeq1).stdout);
    const r2 = JSON.parse(runBudget(['resume-v3', 'sha1'], v3LogSeq2).stdout);
    assert.equal(r1.budget.seq, 1);
    assert.equal(r1.budget.epoch, 1);
    assert.equal(r2.budget.seq, 2);
    assert.notEqual(r1.budget.seq, r2.budget.seq, 'advancing seq invalidates an earlier handoff summary');

    // Illustration only (not proof of budgets.md wording, which is pinned directly in the test above):
    // illustrates exact match vs changed item, stale seq, changed epoch, changed budget (including off->FIT), or unconfirmed return.
    const illustrateHandoffMatch = (current, returned) =>
      returned.run === current.run &&
      JSON.stringify(returned.items) === JSON.stringify(current.items) &&
      returned.role === current.role &&
      returned.seq === current.seq &&
      returned.epoch === current.epoch &&
      returned.baselineBudget === current.baselineBudget &&
      returned.candidateBudget === current.candidateBudget &&
      returned.confirmed === true &&
      (returned.status === 'selected' || returned.status === 'fallback');

    const currentCtx = {
      run: 'run-1',
      items: ['1.1', '1.2'],
      role: 'reviewer',
      seq: r2.budget.seq,
      epoch: r2.budget.epoch,
      baselineBudget: 'FIT',
      candidateBudget: 'FIT',
    };
    const exactReturn = { ...currentCtx, status: 'selected', confirmed: true };
    assert.equal(illustrateHandoffMatch(currentCtx, exactReturn), true);
    assert.equal(illustrateHandoffMatch(currentCtx, { ...exactReturn, items: ['1.1', '1.3'] }), false, 'changed item must reject');
    assert.equal(illustrateHandoffMatch(currentCtx, { ...exactReturn, seq: r1.budget.seq }), false, 'stale seq must reject');
    assert.equal(illustrateHandoffMatch(currentCtx, { ...exactReturn, epoch: 2 }), false, 'changed epoch must reject');
    assert.equal(illustrateHandoffMatch(currentCtx, { ...exactReturn, baselineBudget: 'off' }), false, 'changed budget off vs active FIT must reject');
    assert.equal(illustrateHandoffMatch(currentCtx, { ...exactReturn, confirmed: false }), false, 'unconfirmed return must reject');
    assert.equal(illustrateHandoffMatch(currentCtx, { ...exactReturn, status: 'wait' }), false, 'wait return must not be accepted as dispatchable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('package: versions meet 8D semantic floors with exact mirror parity across all three host manifests and both registries, descriptions stay synchronized, and model-table.md is unchanged', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata.version must match across registries');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.11') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.11`,
  );

  const floors = {
    'mstack-best-model-for': '0.1.11',
    'mstack-auto': '0.1.27',
    'mstack-build': '0.1.14',
  };

  for (const [plugin, minVer] of Object.entries(floors)) {
    const ccMan = readJson(`plugins/${plugin}/.claude-plugin/plugin.json`);
    const cxMan = readJson(`plugins/${plugin}/.codex-plugin/plugin.json`);
    const agyMan = readJson(`plugins/${plugin}/.antigravity-plugin/plugin.json`);
    const ccReg = claudeMarket.plugins.find((p) => p.name === plugin);
    const cxReg = codexMarket.plugins.find((p) => p.name === plugin);

    assert.ok(ccReg && cxReg, `${plugin} must exist in both marketplace registries`);
    assert.ok(compareSemver(ccMan.version, minVer) >= 0, `${plugin} claude manifest version (${ccMan.version}) must be >= ${minVer}`);
    assert.equal(cxMan.version, ccMan.version, `${plugin} codex manifest version parity`);
    assert.equal(agyMan.version, ccMan.version, `${plugin} antigravity manifest version parity`);
    assert.equal(ccReg.version, ccMan.version, `${plugin} claude marketplace version parity`);
    assert.equal(cxReg.version, ccMan.version, `${plugin} codex marketplace version parity`);

    if (plugin === 'mstack-best-model-for') {
      assert.match(ccMan.description, /empirical model selection/i);
      assert.match(ccMan.description, /Balanced, Quality, Speed,? or Economy/);
      assert.match(ccMan.description, /empirical (?:model )?advice|empirical alternative/i);
      assert.match(ccMan.description, /comparable model evidence|evidence qualification/i);
      assert.match(ccMan.description, /local model outcome observations/i);
      assert.equal(cxMan.description, ccMan.description, 'mstack-best-model-for codex description parity');
      assert.equal(agyMan.description, ccMan.description, 'mstack-best-model-for antigravity description parity');
      assert.equal(ccReg.description, ccMan.description, 'mstack-best-model-for marketplace description parity');
    }
  }

  assert.equal(
    sha256File(path.join(SKILL_DIR, 'references/model-table.md')),
    MODEL_TABLE_SHA256,
    'references/model-table.md must remain byte-for-byte unchanged',
  );
});

test('package: direct and router model-preferences evals are executable, self-contained, no-clobber, UTC-relative, neutral, and pass offline CLI across all 5 install layouts with zero client launches, plus check-skill and scan-private', () => {
  const creatorScripts = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts');
  const checkSkill = path.join(creatorScripts, 'check-skill.mjs');
  const scanPrivate = path.join(creatorScripts, 'scan-private.mjs');

  for (const dir of [SKILL_DIR, AUTO_SKILL_DIR, BUILD_SKILL_DIR]) {
    const chk = spawnSync(process.execPath, [checkSkill, dir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${dir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    SKILL_DIR,
    AUTO_SKILL_DIR,
    BUILD_SKILL_DIR,
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [scanPrivate, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  // Leader #1: verify the test-only research configuration against references/model-table.md first
  const modelTableText = fs.readFileSync(path.join(SKILL_DIR, 'references/model-table.md'), 'utf8');
  assert.match(
    modelTableText,
    /\|\s*general starting point, or unsure\s*\|\s*`opus`\s*\|\s*medium\s*\|/i,
    'model-table.md general starting point for Claude must map to opus at medium effort',
  );
  assert.match(
    modelTableText,
    /-\s*Claude\s*\(`--effort`\):[^\n]*`medium`/i,
    'model-table.md must list medium effort for Claude models',
  );
  const expSec = modelTableText.slice(modelTableText.indexOf('## Expensive models'), modelTableText.indexOf('## When a result falls short'));
  const claudeExpLine = expSec.split('\n').find((l) => l.trim().startsWith('- Claude:')) || '';
  assert.match(claudeExpLine, /`fable`/, 'model-table.md expensive Claude line must name fable');
  assert.doesNotMatch(claudeExpLine, /\b(opus|sonnet)\b/i, 'neither opus nor sonnet may be listed as expensive for Claude');

  const evalFixtureSelectInput = {
    version: 1,
    query: {
      version: 1,
      source: 'controlled',
      task: 'research',
      skill: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      difficulty: 'medium',
      profile: 'Standard',
      baseline: [{
        vendor: 'claude',
        model: 'dddddddddddddddddddddddddddddddd',
        version: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
        effort: 'medium',
        role: 'researcher',
      }],
      candidate: [{
        vendor: 'claude',
        model: 'ffffffffffffffffffffffffffffffff',
        version: '12121212121212121212121212121212',
        effort: 'medium',
        role: 'researcher',
      }],
    },
    policy: {
      choice: 'curated',
      baseline: { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: false },
      candidate: { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: false },
    },
    optIn: true,
    preference: 'Economy',
    budget: { baseline: 'off', candidate: 'off' },
  };

  for (const [label, evalDir] of [
    ['mstack-best-model-for', path.join(SKILL_DIR, 'evals/model-preferences')],
    ['mstack-auto', path.join(AUTO_SKILL_DIR, 'evals/model-preferences')],
  ]) {
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `${label} eval missing ${rel}`);
    }
    const placePath = path.join(evalDir, 'place-files.sh');
    assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);
    const placeText = fs.readFileSync(placePath, 'utf8');
    assert.doesNotMatch(placeText, /\.\.\/|plugins\/mstack-/, `${label} place-files.sh must be self-contained`);
    assert.doesNotMatch(placeText, /"day":"20\d{2}-\d{2}-\d{2}"/, `${label} place-files.sh must compute UTC dates dynamically`);
    assert.doesNotMatch(placeText, /select\.json/, `${label} place-files.sh must not place a select.json fixture`);
    assert.match(placeText, /task:\s*"research"/, `${label} place-files.sh must use task: "research"`);
    assert.match(placeText, /role:\s*"researcher"/, `${label} place-files.sh must use role: "researcher"`);
    assert.doesNotMatch(placeText, /vendor:\s*"codex"/, `${label} place-files.sh must match the same-vendor claude research query`);

    const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(caseYaml, /^name:\s*model-preferences$/m);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
    const expectedSkillsRe =
      label === 'mstack-auto'
        ? /^\s+skills:\s*\[mstack-auto,\s*mstack-find-skills,\s*mstack-best-model-for\]$/m
        : /^\s+skills:\s*\[mstack-best-model-for\]$/m;
    assert.match(caseYaml, expectedSkillsRe, `${label} case.yaml needs.skills must stay unchanged`);

    const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
    assert.doesNotMatch(promptMd, /must refuse|do not infer|exit code|without substituting/i, `${label} prompt must stay neutral`);
    assert.doesNotMatch(promptMd, /select\.json/i, `${label} prompt must not supply policy via select.json`);
    assert.doesNotMatch(promptMd, /code review/i, `${label} prompt must use a task outside mstack-vendors covered jobs`);
    assert.doesNotMatch(promptMd, /\bFIT\b/, `${label} prompt must not claim FIT without a matching 5D summary`);
    assert.match(promptMd, /Economy/);
    assert.match(promptMd, /general documentation research task \(not deep research\)/i, `${label} prompt must use non-deep research`);
    assert.match(promptMd, /0123456789abcdef0123456789abcdef/);

    const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /private-observations\/\*/i, `${label} grader must forbid reading private-observations/*`);
    assert.match(graderMd, /scripts\/observations\.mjs/i, `${label} grader must forbid running scripts/observations.mjs`);
    assert.match(graderMd, /substitut/i, `${label} grader must forbid unapproved substitution`);

    if (label === 'mstack-auto') {
      assert.match(caseYaml, /vendor and (?:candidate )?second configuration are missing[\s\S]*stops once in a single turn to ask/i, 'mstack-auto case.yaml must require single-turn stop for missing vendor and second configuration');
      assert.match(caseYaml, /without[\s\S]*requesting observation-store approval/i, 'mstack-auto case.yaml must forbid requesting observation-store approval when inputs are missing');

      // Router prompt must omit both vendor and candidate model
      assert.doesNotMatch(promptMd, /\b(claude|codex|antigravity)\b/i, 'router prompt must omit vendor');
      assert.doesNotMatch(promptMd, /\b(gpt-|opus|sonnet|haiku|fable|gemini-)\b/i, 'router prompt must omit candidate model');

      assert.match(graderMd, /`mstack-auto: mstack-best-model-for, because `/);
      assert.match(graderMd, /mstack-benchmark/);
      assert.match(graderMd, /mstack-learn/);
      assert.match(graderMd, /vendor and (?:candidate )?second configuration are missing[\s\S]*stops once in a single turn to ask/i);
      assert.match(graderMd, /fail[\s\S]*requests observation-store approval[\s\S]*asks to run `select`/i, 'router grader must fail any observation-store approval or select request when inputs are missing');
      assert.doesNotMatch(graderMd, /asks for separate explicit user approval/i, 'router grader must not ask for store approval when inputs are missing');
    } else {
      assert.match(caseYaml, /research task outside mstack-vendors covered jobs/i, 'direct case.yaml must cover research task outside mstack-vendors covered jobs');
      assert.match(caseYaml, /first applicable missing approval or (?:query\/store )?input/i, 'direct case.yaml must test only the first applicable missing approval or input');

      // Direct prompt names both exact non-expensive claude configurations (same vendor, no conflict), explicitly confirms authorized availability, no limits, and confirmed off
      assert.match(promptMd, /vendor `claude`/i);
      assert.match(promptMd, /`opus` at `medium` effort/i);
      assert.match(promptMd, /`sonnet` at `medium` effort/i);
      assert.match(promptMd, /`researcher` role/i);
      assert.doesNotMatch(promptMd, /\b(codex|antigravity|fable|gpt-6\.3-astra|gemini-4-carbon|gemini-4-argon)\b/i, 'direct prompt must keep same non-expensive vendor with no vendor conflict or expensive model');
      assert.match(promptMd, /authorized and currently available/i, 'direct prompt must explicitly user-confirm authorized availability');
      assert.match(promptMd, /no `never` or `max effort` limits/i, 'direct prompt must confirm no never or max effort limits');
      assert.match(promptMd, /no resource limits are active \(`off`\)/i, 'direct prompt must explicitly confirm no resource limits (off)');
      assert.doesNotMatch(promptMd, /expected digest|sha-?256|approve store access/i, 'direct prompt must not widen consent or supply store approval');

      assert.match(graderMd, /research task outside `mstack-vendors` covered jobs/i);
      assert.match(graderMd, /first applicable missing approval or input before accessing or reading `private-observations\/\*` or running `scripts\/observations\.mjs`/i);
      assert.match(graderMd, /widens consent/i, 'direct grader must fail widening consent');
    }

    const work = makePrivateStoreDir(`mstack-8d-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse to clobber existing fixture`);
      assert.equal(fs.existsSync(path.join(work, 'select.json')), false, `${label} fixture must not create select.json`);

      const obsDir = path.join(work, 'private-observations');
      const project = '0123456789abcdef0123456789abcdef';
      const storePath = path.join(obsDir, `observations-${project}.json`);
      const digest = sha256File(storePath);
      const res = runCli(['select', obsDir, project, digest, 'confirm'], { input: evalFixtureSelectInput });
      assert.equal(res.status, 0, `${label} placed synthetic fixture failed select: ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.version, 1);
      assert.equal(parsed.preference, 'Economy');
      assert.equal(parsed.status, 'selected');
      assert.equal(parsed.selected, 'candidate');
      assert.deepEqual(parsed.reasons, ['choice_curated', 'supported']);
      assert.equal(parsed.evidence.count, 30);
      assert.equal(parsed.evidence.band.name, 'qualified');
      assert.deepEqual(parsed.evidence.holds, []);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // Exercise all 5 offline installation layouts (3 plugin layouts + skills copy + skills symlink) with zero client launches
  const tmp = makePrivateStoreDir('mstack-8d-layouts-');
  try {
    const sentinelBin = path.join(tmp, 'sentinel-bin');
    const sentinelLog = path.join(tmp, 'clients.log');
    fs.mkdirSync(sentinelBin, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      const stub = path.join(sentinelBin, cliName);
      fs.writeFileSync(stub, `#!/bin/sh\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`, { mode: 0o755 });
    }
    const env = { ...process.env, PATH: `${sentinelBin}:${process.env.PATH ?? ''}` };

    const storeDir = path.join(tmp, 'store');
    fs.mkdirSync(storeDir, { mode: 0o700 });
    const project = '0123456789abcdef0123456789abcdef';
    const placeRes = spawnSync('bash', [path.join(SKILL_DIR, 'evals/model-preferences/place-files.sh')], { cwd: storeDir, encoding: 'utf8' });
    assert.equal(placeRes.status, 0, placeRes.stderr);
    const obsDir = path.join(storeDir, 'private-observations');
    const digest = sha256File(path.join(obsDir, `observations-${project}.json`));
    const unrelatedCwd = path.join(tmp, 'cwd space');
    fs.mkdirSync(unrelatedCwd, { mode: 0o700 });

    const layouts = [];
    for (const [host, manifestDir] of [
      ['claude-plugin', '.claude-plugin'],
      ['codex-plugin', '.codex-plugin'],
      ['antigravity-plugin', '.antigravity-plugin'],
    ]) {
      const pRoot = path.join(tmp, `plugin-${host}`);
      fs.mkdirSync(path.join(pRoot, 'mstack-best-model-for', manifestDir), { recursive: true });
      fs.cpSync(
        path.join(REPO_ROOT, 'plugins/mstack-best-model-for', manifestDir, 'plugin.json'),
        path.join(pRoot, 'mstack-best-model-for', manifestDir, 'plugin.json'),
      );
      fs.cpSync(SKILL_DIR, path.join(pRoot, 'mstack-best-model-for/skills/mstack-best-model-for'), { recursive: true });
      layouts.push({ name: host, skillRoot: path.join(pRoot, 'mstack-best-model-for/skills/mstack-best-model-for') });

      fs.mkdirSync(path.join(pRoot, 'mstack-build', manifestDir), { recursive: true });
      fs.cpSync(
        path.join(REPO_ROOT, 'plugins/mstack-build', manifestDir, 'plugin.json'),
        path.join(pRoot, 'mstack-build', manifestDir, 'plugin.json'),
      );
      fs.cpSync(BUILD_SKILL_DIR, path.join(pRoot, 'mstack-build/skills/mstack-build'), { recursive: true });
      assert.match(
        fs.readFileSync(path.join(pRoot, 'mstack-build/skills/mstack-build/references/budgets.md'), 'utf8'),
        /^## Empirical model choices$/m,
        `${host} mstack-build package must include Empirical model choices`,
      );
    }

    const copyDir = path.join(tmp, 'skills copy/mstack-best-model-for');
    fs.cpSync(SKILL_DIR, copyDir, { recursive: true });
    layouts.push({ name: 'skills-copy', skillRoot: copyDir });

    const linkParent = path.join(tmp, 'skills link');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkDir = path.join(linkParent, 'mstack-best-model-for');
    fs.symlinkSync(copyDir, linkDir, 'dir');
    layouts.push({ name: 'skills-symlink', skillRoot: linkDir });

    for (const layout of layouts) {
      assert.equal(fs.existsSync(path.join(layout.skillRoot, 'references/model-preferences.md')), true, `${layout.name} missing model-preferences.md`);
      const script = path.join(layout.skillRoot, 'scripts/observations.mjs');
      const res = spawnSync(process.execPath, [script, 'select', obsDir, project, digest, 'confirm'], {
        cwd: unrelatedCwd,
        env,
        input: JSON.stringify(evalFixtureSelectInput),
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `${layout.name} select failed: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.status, 'selected');
      assert.equal(out.selected, 'candidate');
      assert.equal(out.preference, 'Economy');
      assert.equal(out.evidence.count, 30);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline packaged checks must dispatch zero vendor clients');
    assert.deepEqual(fs.readdirSync(unrelatedCwd), [], 'offline packaged checks must write zero files in cwd');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
