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
const CLI_PATH = path.join(SKILL_DIR, 'scripts/observations.mjs');
const FORBIDDEN_HOST_TOOLS =
  /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;
const MODEL_TABLE_SHA256 = '472311a78217b55a9cfdbefc84b6e8c3aac23011ccbe6ba4eb6168dadcc86d6d';

function hex32(seed) {
  return crypto.createHash('sha256').update(`mstack-8c-${seed}`, 'utf8').digest('hex').slice(0, 32);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makePrivateStoreDir(prefix = 'mstack-8c-store-') {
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

function addDaysUtc(dayStr, deltaDays) {
  const [y, m, d] = dayStr.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d) + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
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

function makeAdviseInput({ query = makeQuery(), policy = makePolicy(), version = 1 } = {}) {
  return { version, query, policy };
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

function makeCandidateWinningObs(count, {
  day = addDaysUtc(FIXED_TODAY, -2),
  seedPrefix = 'win',
  baseOverrides = {},
  candOverrides = {},
  winCount = count,
} = {}) {
  const obs = [];
  for (let i = 0; i < count; i += 1) {
    const assignment = hex32(`${seedPrefix}-a-${i}`);
    const trial = hex32(`${seedPrefix}-t-${i}`);
    const isWin = i < winCount;
    obs.push(makeObs({
      id: hex32(`${seedPrefix}-b-${i}`),
      day,
      assignment,
      trial,
      team: [{ ...BASE_MEMBER }],
      outcome: isWin ? 'failed' : 'passed',
      corrections: 0,
      durationMs: 12000,
      costMicros: 1200,
      ...baseOverrides,
    }));
    obs.push(makeObs({
      id: hex32(`${seedPrefix}-c-${i}`),
      day,
      assignment,
      trial,
      team: [{ ...CAND_MEMBER }],
      outcome: 'passed',
      corrections: 0,
      durationMs: 9000,
      costMicros: 900,
      ...candOverrides,
    }));
  }
  return obs;
}

test('advice: shows qualified advisory alternative beside curated, named, and tier choices while keeping baseline active and matching exact 8B evidence', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-advise-8a-seed');
    const obs = makeCandidateWinningObs(10, { seedPrefix: 'seed10' });
    const digest = recordVia8A(dir, project, obs, clock);
    const storePath = path.join(dir, `observations-${project}.json`);
    const beforeBytes = fs.readFileSync(storePath);

    const qualRes = runCli(['qualify', dir, project, digest, 'confirm'], {
      input: makeQuery(),
      preload: clock,
    });
    assert.equal(qualRes.status, 0, qualRes.stderr);
    const expectedEvidence = JSON.parse(qualRes.stdout);

    for (const [choice, expectedChoiceCode] of [
      ['curated', 'choice_curated'],
      ['named', 'choice_named'],
      ['tier', 'choice_tier'],
    ]) {
      const res = runCli(['advise', dir, project, digest, 'confirm'], {
        input: makeAdviseInput({ policy: makePolicy({ choice }) }),
        preload: clock,
      });
      assert.equal(res.status, 0, `${choice} failed: ${res.stderr}`);
      assert.equal(res.stderr, '');
      const out = JSON.parse(res.stdout);

      assert.deepEqual(Object.keys(out), [
        'version',
        'status',
        'active',
        'alternative',
        'reasons',
        'evidence',
      ]);
      assert.equal(out.version, 1);
      assert.equal(out.status, 'advisory');
      assert.equal(out.active, 'baseline', `baseline must stay active for ${choice} choice`);
      assert.equal(out.alternative, 'candidate');
      assert.deepEqual(out.reasons, [expectedChoiceCode, 'supported']);
      assert.deepEqual(out.evidence, expectedEvidence, 'evidence must equal exact 8B qualify report');
    }

    // Expensive baseline with approved:false alone preserves active baseline (informational for advice)
    const expBaseRes = runCli(['advise', dir, project, digest, 'confirm'], {
      input: makeAdviseInput({
        policy: makePolicy({
          choice: 'curated',
          baseline: { expensive: true, approved: false },
          candidate: { expensive: false, approved: false },
        }),
      }),
      preload: clock,
    });
    assert.equal(expBaseRes.status, 0, expBaseRes.stderr);
    const expBaseOut = JSON.parse(expBaseRes.stdout);
    assert.equal(expBaseOut.status, 'advisory');
    assert.equal(expBaseOut.active, 'baseline', 'expensive pending baseline must stay active');
    assert.equal(expBaseOut.alternative, 'candidate');
    assert.deepEqual(expBaseOut.reasons, ['choice_curated', 'supported']);

    // Expensive candidate WITH approved:true passes gate (still advisory only, baseline stays active)
    const expCandOk = runCli(['advise', dir, project, digest, 'confirm'], {
      input: makeAdviseInput({
        policy: makePolicy({
          choice: 'named',
          candidate: { expensive: true, approved: true },
        }),
      }),
      preload: clock,
    });
    assert.equal(expCandOk.status, 0, expCandOk.stderr);
    const expCandOut = JSON.parse(expCandOk.stdout);
    assert.equal(expCandOut.status, 'advisory');
    assert.equal(expCandOut.active, 'baseline');
    assert.equal(expCandOut.alternative, 'candidate');
    assert.deepEqual(expCandOut.reasons, ['choice_named', 'supported']);

    assert.equal(Buffer.compare(fs.readFileSync(storePath), beforeBytes), 0, 'advise must not write to store');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('advice: enforces all policy gates in exact order, returns no model fits or fallback, and prevents any filesystem read when a gate fails', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-gates');
    const missingDir = '/nonexistent/private/advice-store-no-stat';
    const anyDigest = 'a'.repeat(64);

    // Individual baseline failures -> no model fits, active null, alternative null, evidence null, NO stat/read
    for (const field of ['rules', 'limits', 'permitted', 'available', 'quality']) {
      const res = runCli(['advise', missingDir, project, anyDigest, 'confirm'], {
        input: makeAdviseInput({
          policy: makePolicy({
            choice: 'curated',
            baseline: { [field]: false },
          }),
        }),
        preload: clock,
      });
      assert.equal(res.status, 0, `baseline ${field} gate failed unexpectedly: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.status, 'no model fits');
      assert.equal(out.active, null);
      assert.equal(out.alternative, null);
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_curated', `baseline_${field}`]);
    }

    // Individual candidate failures -> fallback, active baseline, alternative null, evidence null, NO stat/read
    for (const field of ['rules', 'limits', 'permitted', 'available', 'quality']) {
      const res = runCli(['advise', missingDir, project, anyDigest, 'confirm'], {
        input: makeAdviseInput({
          policy: makePolicy({
            choice: 'tier',
            candidate: { [field]: false },
          }),
        }),
        preload: clock,
      });
      assert.equal(res.status, 0, `candidate ${field} gate failed unexpectedly: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.status, 'fallback');
      assert.equal(out.active, 'baseline');
      assert.equal(out.alternative, null);
      assert.equal(out.evidence, null);
      assert.deepEqual(out.reasons, ['choice_tier', `candidate_${field}`]);
    }

    // Expensive candidate without approval fails candidate_approval; expensive pending baseline alone does NOT add baseline_approval
    const candExpDeny = runCli(['advise', missingDir, project, anyDigest, 'confirm'], {
      input: makeAdviseInput({
        policy: makePolicy({
          choice: 'named',
          baseline: { expensive: true, approved: false },
          candidate: { expensive: true, approved: false },
        }),
      }),
      preload: clock,
    });
    assert.equal(candExpDeny.status, 0, candExpDeny.stderr);
    const candExpOut = JSON.parse(candExpDeny.stdout);
    assert.equal(candExpOut.status, 'fallback');
    assert.equal(candExpOut.active, 'baseline');
    assert.equal(candExpOut.alternative, null);
    assert.equal(candExpOut.evidence, null);
    assert.deepEqual(candExpOut.reasons, ['choice_named', 'candidate_approval']);

    // Combined baseline + candidate failures report every applicable gate in exact order, no evidence codes, no store read
    // Even against a store that has a .lock file and unknown version 2!
    const lockedProj = hex32('proj-locked-v2');
    const lockedPath = path.join(dir, `observations-${lockedProj}.json`);
    const v2Bytes = Buffer.from(JSON.stringify({ version: 2, project: lockedProj, observations: [] }) + '\n', 'utf8');
    fs.writeFileSync(lockedPath, v2Bytes, { mode: 0o600 });
    fs.writeFileSync(`${lockedPath}.lock`, '{"pid":1}\n', { mode: 0o600 });

    const allFailRes = runCli(['advise', dir, lockedProj, anyDigest, 'confirm'], {
      input: makeAdviseInput({
        policy: makePolicy({
          choice: 'curated',
          baseline: { rules: false, limits: false, permitted: false, available: false, quality: false, expensive: true, approved: false },
          candidate: { rules: false, limits: false, permitted: false, available: false, quality: false, expensive: true, approved: false },
        }),
      }),
      preload: clock,
    });
    assert.equal(allFailRes.status, 0, allFailRes.stderr);
    const allFailOut = JSON.parse(allFailRes.stdout);
    assert.equal(allFailOut.status, 'no model fits');
    assert.equal(allFailOut.active, null);
    assert.equal(allFailOut.alternative, null);
    assert.equal(allFailOut.evidence, null);
    assert.deepEqual(allFailOut.reasons, [
      'choice_curated',
      'baseline_rules',
      'baseline_limits',
      'baseline_permitted',
      'baseline_available',
      'baseline_quality',
      'candidate_rules',
      'candidate_limits',
      'candidate_permitted',
      'candidate_available',
      'candidate_quality',
      'candidate_approval',
    ]);
    assert.equal(Buffer.compare(fs.readFileSync(lockedPath), v2Bytes), 0);
    assert.equal(fs.existsSync(`${lockedPath}.lock`), true);

    // Syntactically invalid CLI args MUST still fail with exit 2 even when a gate is false
    const badPolicy = makeAdviseInput({ policy: makePolicy({ baseline: { permitted: false } }) });
    assertFailure(runCli(['advise', 'relative/path', project, anyDigest, 'confirm'], { input: badPolicy, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['advise', `${dir}/`, project, anyDigest, 'confirm'], { input: badPolicy, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['advise', dir, project, 'absent', 'confirm'], { input: badPolicy, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['advise', dir, project, 'not-a-digest', 'confirm'], { input: badPolicy, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['advise', dir, project, anyDigest, 'yes'], { input: badPolicy, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['advise', dir, project, anyDigest], { input: badPolicy, preload: clock }), 2, 'invalid');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('advice: evaluates bands 9/10/29/30/99/100, exact ages 90/91, changed skill or model version, holds, conflicting directions, more_failures, no signal, and zero denominators with exact reason order', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Exact bands 9, 10, 29, 30, 99, 100
    const bandCases = [
      { count: 9, band: 'curated', status: 'fallback', alt: null, reasons: ['choice_curated', 'curated_band', 'quality_unsupported'] },
      { count: 10, band: 'advisory', status: 'advisory', alt: 'candidate', reasons: ['choice_curated', 'supported'] },
      { count: 29, band: 'advisory', status: 'advisory', alt: 'candidate', reasons: ['choice_curated', 'supported'] },
      { count: 30, band: 'qualified', status: 'advisory', alt: 'candidate', reasons: ['choice_curated', 'supported'] },
      { count: 99, band: 'qualified', status: 'advisory', alt: 'candidate', reasons: ['choice_curated', 'supported'] },
      { count: 100, band: 'fine', status: 'advisory', alt: 'candidate', reasons: ['choice_curated', 'supported'] },
    ];
    for (const c of bandCases) {
      const proj = hex32(`proj-band-${c.count}`);
      const obs = makeCandidateWinningObs(c.count, { seedPrefix: `b-${c.count}` });
      const { digest } = writeV1Store(dir, proj, obs);
      const res = runCli(['advise', dir, proj, digest, 'confirm'], { input: makeAdviseInput(), preload: clock });
      assert.equal(res.status, 0, `band ${c.count}: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.evidence.count, c.count);
      assert.equal(out.evidence.band.name, c.band);
      assert.equal(out.status, c.status);
      assert.equal(out.active, 'baseline');
      assert.equal(out.alternative, c.alt);
      assert.deepEqual(out.reasons, c.reasons);
    }

    // 2. Exact ages 90 vs 91: 10 pairs at age 90 -> advisory; 10 pairs at age 91 (stale_only) -> fallback with stale_only, curated_band, quality_unsupported; split 90/91 excluded together as stale
    const day90 = addDaysUtc(FIXED_TODAY, -90);
    const day91 = addDaysUtc(FIXED_TODAY, -91);

    const proj90 = hex32('proj-age-90');
    const { digest: dig90 } = writeV1Store(dir, proj90, makeCandidateWinningObs(10, { day: day90, seedPrefix: 'age90' }));
    const out90 = JSON.parse(runCli(['advise', dir, proj90, dig90, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(out90.status, 'advisory');
    assert.equal(out90.evidence.count, 10);
    assert.deepEqual(out90.reasons, ['choice_curated', 'supported']);

    const proj91 = hex32('proj-age-91');
    const obs91 = makeCandidateWinningObs(10, { day: day91, seedPrefix: 'age91' });
    // Add one split-age 90/91 pair -> also excluded as stale
    obs91.push(makeObs({ id: hex32('sp90-b'), day: day90, assignment: hex32('sp-a'), trial: hex32('sp-t'), team: [{ ...BASE_MEMBER }], outcome: 'failed' }));
    obs91.push(makeObs({ id: hex32('sp91-c'), day: day91, assignment: hex32('sp-a'), trial: hex32('sp-t'), team: [{ ...CAND_MEMBER }], outcome: 'passed' }));
    const { digest: dig91 } = writeV1Store(dir, proj91, obs91);
    const res91 = runCli(['advise', dir, proj91, dig91, 'confirm'], { input: makeAdviseInput(), preload: clock });
    assert.equal(res91.status, 0, res91.stderr);
    const out91 = JSON.parse(res91.stdout);
    assert.equal(out91.status, 'fallback');
    assert.equal(out91.active, 'baseline');
    assert.equal(out91.alternative, null);
    assert.equal(out91.evidence.count, 0);
    assert.equal(out91.evidence.exclusions.stale, 22);
    assert.equal(out91.evidence.exclusions.total, 22);
    assert.deepEqual(out91.reasons, ['choice_curated', 'stale_only', 'curated_band', 'quality_unsupported']);
    assert.equal(res91.stdout.includes(hex32('sp90-b')), false, 'stale excluded IDs must not leak');

    // Empty store (0 exclusions) -> NOT stale_only
    const projEmpty = hex32('proj-empty');
    const { digest: digEmpty } = writeV1Store(dir, projEmpty, []);
    const outEmpty = JSON.parse(runCli(['advise', dir, projEmpty, digEmpty, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outEmpty.status, 'fallback');
    assert.deepEqual(outEmpty.reasons, ['choice_curated', 'curated_band', 'quality_unsupported']);

    // Mixed-scope store: 10 pairs aged 91 days (20 stale) plus one fresh out-of-scope diagnosis record -> MUST still report stale_only
    const projMixedStale = hex32('proj-mixed-stale');
    const mixedStaleObs = makeCandidateWinningObs(10, { day: day91, seedPrefix: 'mix91' });
    mixedStaleObs.push(makeObs({
      id: hex32('other-task-diag'),
      day: addDaysUtc(FIXED_TODAY, -1),
      task: 'diagnosis',
      assignment: hex32('diag-a'),
      trial: hex32('diag-t'),
      team: [{ ...BASE_MEMBER }],
    }));
    const { digest: digMixedStale } = writeV1Store(dir, projMixedStale, mixedStaleObs);
    const outMixedStale = JSON.parse(runCli(['advise', dir, projMixedStale, digMixedStale, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outMixedStale.status, 'fallback');
    assert.equal(outMixedStale.evidence.count, 0);
    assert.equal(outMixedStale.evidence.exclusions.stale, 20);
    assert.equal(outMixedStale.evidence.exclusions.context, 1);
    assert.equal(outMixedStale.evidence.exclusions.total, 21);
    assert.deepEqual(
      outMixedStale.reasons,
      ['choice_curated', 'stale_only', 'curated_band', 'quality_unsupported'],
      'out-of-scope exclusions must not suppress stale_only when all in-scope observations are stale',
    );

    // Stale pairs plus one fresh in-scope unmatched observation -> NOT stale_only (in-scope unmatched > 0)
    const projStaleAndUnmatched = hex32('proj-stale-unmatched');
    const staleUnmObs = makeCandidateWinningObs(10, { day: day91, seedPrefix: 'su91' });
    staleUnmObs.push(makeObs({
      id: hex32('fresh-inscope-unm'),
      day: addDaysUtc(FIXED_TODAY, -1),
      assignment: hex32('su-unm-a'),
      trial: hex32('su-unm-t'),
      team: [{ ...BASE_MEMBER }],
    }));
    const { digest: digStaleUnm } = writeV1Store(dir, projStaleAndUnmatched, staleUnmObs);
    const outStaleUnm = JSON.parse(runCli(['advise', dir, projStaleAndUnmatched, digStaleUnm, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outStaleUnm.status, 'fallback');
    assert.equal(outStaleUnm.evidence.exclusions.stale, 20);
    assert.equal(outStaleUnm.evidence.exclusions.unmatched, 1);
    assert.deepEqual(
      outStaleUnm.reasons,
      ['choice_curated', 'curated_band', 'hold_active', 'quality_unsupported'],
      'in-scope fresh unmatched exclusions must prevent stale_only',
    );

    // 3. Changed skill revision or changed model version -> excluded, fallback, no IDs leaked
    const projVer = hex32('proj-changed-ver');
    const oldSkillObs = makeCandidateWinningObs(10, { seedPrefix: 'oldsk' }).map((o) => ({ ...o, skill: hex32('old-skill') }));
    const oldModelVerObs = makeCandidateWinningObs(10, { seedPrefix: 'oldmv' }).map((o) => ({
      ...o,
      team: [{ ...o.team[0], version: hex32(`old-ver-${o.team[0].vendor}`) }],
    }));
    const { digest: digVer } = writeV1Store(dir, projVer, [...oldSkillObs, ...oldModelVerObs]);
    const resVer = runCli(['advise', dir, projVer, digVer, 'confirm'], { input: makeAdviseInput(), preload: clock });
    const outVer = JSON.parse(resVer.stdout);
    assert.equal(outVer.status, 'fallback');
    assert.equal(outVer.active, 'baseline');
    assert.equal(outVer.alternative, null);
    assert.equal(outVer.evidence.count, 0);
    assert.equal(outVer.evidence.exclusions.skillRevision, 20);
    assert.equal(outVer.evidence.exclusions.modelVersion, 20);
    assert.deepEqual(outVer.reasons, ['choice_curated', 'curated_band', 'quality_unsupported']);
    assert.equal(resVer.stdout.includes(oldSkillObs[0].id), false);
    assert.equal(resVer.stdout.includes(oldModelVerObs[0].id), false);

    // 4. Held control (mandatory:false on 1 of 10) -> fallback with hold_active, quality_unsupported
    const projHold = hex32('proj-held');
    const heldObs = makeCandidateWinningObs(10, { seedPrefix: 'held' });
    heldObs[1].mandatory = false;
    const { digest: digHold } = writeV1Store(dir, projHold, heldObs);
    const outHold = JSON.parse(runCli(['advise', dir, projHold, digHold, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outHold.status, 'fallback');
    assert.equal(outHold.active, 'baseline');
    assert.equal(outHold.alternative, null);
    assert.deepEqual(outHold.reasons, ['choice_curated', 'hold_active', 'quality_unsupported']);

    // 5. No signal (10 identical pairs + zero denominator on speed) -> fallback with quality_unsupported
    const projNoSig = hex32('proj-nosig');
    const noSigObs = makeCandidateWinningObs(10, {
      seedPrefix: 'nosig',
      winCount: 0,
      baseOverrides: { durationMs: 0, costMicros: 0 },
      candOverrides: { durationMs: 0, costMicros: 0 },
    });
    const { digest: digNoSig } = writeV1Store(dir, projNoSig, noSigObs);
    const outNoSig = JSON.parse(runCli(['advise', dir, projNoSig, digNoSig, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outNoSig.status, 'fallback');
    assert.equal(outNoSig.active, 'baseline');
    assert.equal(outNoSig.alternative, null);
    assert.deepEqual(outNoSig.reasons, ['choice_curated', 'quality_unsupported']);
    assert.equal(outNoSig.evidence.metrics.speed.status, 'inconclusive');
    assert.ok(outNoSig.evidence.metrics.speed.reasons.includes('zero_denominator'));

    // 6. Missing cost/zero speed denominator does NOT block advisory when quality signals candidate cleanly
    const projUnknownCost = hex32('proj-unknown-cost');
    const unknownCostObs = makeCandidateWinningObs(10, {
      seedPrefix: 'unkcost',
      baseOverrides: { durationMs: 0, subscription: true, estimateMicros: 50000, costMicros: null, unit: 'USD' },
      candOverrides: { durationMs: 0, subscription: true, estimateMicros: 10000, costMicros: null, unit: 'USD' },
    });
    const { digest: digUnk } = writeV1Store(dir, projUnknownCost, unknownCostObs);
    const outUnk = JSON.parse(runCli(['advise', dir, projUnknownCost, digUnk, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outUnk.status, 'advisory');
    assert.equal(outUnk.active, 'baseline');
    assert.equal(outUnk.alternative, 'candidate');
    assert.deepEqual(outUnk.reasons, ['choice_curated', 'supported']);
    assert.equal(outUnk.evidence.metrics.economy.status, 'inconclusive');
    assert.equal(outUnk.evidence.metrics.speed.status, 'inconclusive');

    // 7. Conflicting direction: quality signals candidate, speed (or economy) signals baseline -> fallback with conflicting_direction
    const projConfSpeed = hex32('proj-conf-speed');
    const confSpeedObs = makeCandidateWinningObs(10, {
      seedPrefix: 'cspeed',
      baseOverrides: { durationMs: 5000, costMicros: 1000 },
      candOverrides: { durationMs: 12000, costMicros: 1000 },
    });
    const { digest: digConfSpeed } = writeV1Store(dir, projConfSpeed, confSpeedObs);
    const outConfSpeed = JSON.parse(runCli(['advise', dir, projConfSpeed, digConfSpeed, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outConfSpeed.status, 'fallback');
    assert.equal(outConfSpeed.active, 'baseline');
    assert.equal(outConfSpeed.alternative, null);
    assert.equal(outConfSpeed.evidence.metrics.quality.signal, 'candidate');
    assert.equal(outConfSpeed.evidence.metrics.speed.signal, 'baseline');
    assert.deepEqual(outConfSpeed.reasons, ['choice_curated', 'conflicting_direction']);

    const projConfEcon = hex32('proj-conf-econ');
    const confEconObs = makeCandidateWinningObs(10, {
      seedPrefix: 'cecon',
      baseOverrides: { durationMs: 10000, costMicros: 500 },
      candOverrides: { durationMs: 10000, costMicros: 1200 },
    });
    const { digest: digConfEcon } = writeV1Store(dir, projConfEcon, confEconObs);
    const outConfEcon = JSON.parse(runCli(['advise', dir, projConfEcon, digConfEcon, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outConfEcon.status, 'fallback');
    assert.equal(outConfEcon.evidence.metrics.quality.signal, 'candidate');
    assert.equal(outConfEcon.evidence.metrics.economy.signal, 'baseline');
    assert.deepEqual(outConfEcon.reasons, ['choice_curated', 'conflicting_direction']);

    // 8. more_failures: quality signals candidate (baseline had 8 corrected passes), but candidate had 1 failed assignment (1 > 0)
    const projMoreFail = hex32('proj-more-fail');
    const moreFailObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`mf-a-${i}`);
      const t = hex32(`mf-t-${i}`);
      moreFailObs.push(makeObs({
        id: hex32(`mf-b-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...BASE_MEMBER }],
        outcome: 'passed',
        corrections: i < 8 ? 1 : 0,
        durationMs: 10000,
        costMicros: 1000,
      }));
      moreFailObs.push(makeObs({
        id: hex32(`mf-c-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...CAND_MEMBER }],
        outcome: i === 9 ? 'failed' : 'passed',
        corrections: 0,
        durationMs: 10000,
        costMicros: 1000,
      }));
    }
    const { digest: digMoreFail } = writeV1Store(dir, projMoreFail, moreFailObs);
    const outMoreFail = JSON.parse(runCli(['advise', dir, projMoreFail, digMoreFail, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(outMoreFail.evidence.metrics.quality.signal, 'candidate');
    assert.equal(outMoreFail.evidence.metrics.quality.baseline.failedOrRejectedAssignments, 0);
    assert.equal(outMoreFail.evidence.metrics.quality.candidate.failedOrRejectedAssignments, 1);
    assert.equal(outMoreFail.status, 'fallback');
    assert.equal(outMoreFail.active, 'baseline');
    assert.equal(outMoreFail.alternative, null);
    assert.deepEqual(outMoreFail.reasons, ['choice_curated', 'more_failures']);

    // 9. Both conflicting_direction and more_failures preserve exact order
    const projBoth = hex32('proj-conf-and-morefail');
    const bothObs = moreFailObs.map((o) => ({
      ...o,
      durationMs: o.team[0].vendor === 'claude' ? 5000 : 12000,
    }));
    const { digest: digBoth } = writeV1Store(dir, projBoth, bothObs);
    const outBoth = JSON.parse(runCli(['advise', dir, projBoth, digBoth, 'confirm'], { input: makeAdviseInput({ policy: makePolicy({ choice: 'named' }) }), preload: clock }).stdout);
    assert.equal(outBoth.status, 'fallback');
    assert.deepEqual(outBoth.reasons, ['choice_named', 'conflicting_direction', 'more_failures']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('advice: preserves 8A selective deletion, export, unrelated project bytes, lock/stage and rollover conflicts, unknown v2 exit 5 intact, win32 exit 4, and strict stdin validation', async () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const projA = hex32('proj-8a-a');
    const projB = hex32('proj-8a-b');
    const obsA = makeCandidateWinningObs(10, { seedPrefix: 'delA' });
    const obsB = makeCandidateWinningObs(2, { seedPrefix: 'delB' });
    const digA = recordVia8A(dir, projA, obsA, clock);
    recordVia8A(dir, projB, obsB, clock);

    const pathA = path.join(dir, `observations-${projA}.json`);
    const pathB = path.join(dir, `observations-${projB}.json`);
    const rawB = fs.readFileSync(pathB);

    // Export project A before deletion
    const expA = runCli(['export', dir, projA], { preload: clock });
    assert.equal(expA.status, 0, expA.stderr);
    const expJson = JSON.parse(expA.stdout);
    assert.equal(expJson.store.version, 1);
    assert.equal(expJson.store.observations.length, 20);

    // Advise before deletion -> advisory
    const beforeOut = JSON.parse(runCli(['advise', dir, projA, digA, 'confirm'], { input: makeAdviseInput(), preload: clock }).stdout);
    assert.equal(beforeOut.status, 'advisory');
    assert.equal(beforeOut.evidence.count, 10);

    // Selective delete one observation from project A via 8A delete
    const delId = obsA[0].id;
    const delRes = runCli(['delete', dir, projA, digA, delId, 'confirm'], { preload: clock });
    assert.equal(delRes.status, 0, delRes.stderr);
    const newDigA = JSON.parse(delRes.stdout).digest;
    assert.equal(newDigA, sha256File(pathA));

    // Old digest now conflicts (exit 3)
    assertFailure(
      runCli(['advise', dir, projA, digA, 'confirm'], { input: makeAdviseInput(), preload: clock }),
      3,
      'conflict',
      [projA, dir],
    );

    // New digest drops to 9 assignments with incomplete_coverage hold -> fallback, deleted & surviving IDs never leak, project B untouched
    const afterRes = runCli(['advise', dir, projA, newDigA, 'confirm'], { input: makeAdviseInput(), preload: clock });
    assert.equal(afterRes.status, 0, afterRes.stderr);
    const afterOut = JSON.parse(afterRes.stdout);
    assert.equal(afterOut.status, 'fallback');
    assert.equal(afterOut.active, 'baseline');
    assert.equal(afterOut.alternative, null);
    assert.equal(afterOut.evidence.count, 9);
    assert.deepEqual(afterOut.reasons, ['choice_curated', 'curated_band', 'hold_active', 'quality_unsupported']);
    assert.equal(afterRes.stdout.includes(delId), false);
    assert.equal(afterRes.stdout.includes(obsA[1].id), false);
    assert.equal(Buffer.compare(fs.readFileSync(pathB), rawB), 0, 'unrelated project file must remain byte-for-byte intact');

    // Lock and stage artifacts -> exit 3 conflict, artifacts left untouched
    const lockPath = `${pathA}.lock`;
    const stagePath = `${pathA}.stage`;
    fs.writeFileSync(lockPath, '{"pid":1}\n', { mode: 0o600 });
    assertFailure(runCli(['advise', dir, projA, newDigA, 'confirm'], { input: makeAdviseInput(), preload: clock }), 3, 'conflict');
    assert.equal(fs.existsSync(lockPath), true);
    fs.unlinkSync(lockPath);

    fs.writeFileSync(stagePath, '{"partial":true', { mode: 0o600 });
    assertFailure(runCli(['advise', dir, projA, newDigA, 'confirm'], { input: makeAdviseInput(), preload: clock }), 3, 'conflict');
    assert.equal(fs.existsSync(stagePath), true);
    fs.unlinkSync(stagePath);

    // UTC midnight rollover -> exit 3 conflict with no disclosure
    const rolloverClock = writePinnedClockPreload(
      dir,
      [`${FIXED_TODAY}T23:59:59.999Z`, `${addDaysUtc(FIXED_TODAY, 1)}T00:00:00.001Z`],
      'rollover-preload.cjs',
    );
    assertFailure(
      runCli(['advise', dir, projA, newDigA, 'confirm'], { input: makeAdviseInput(), preload: rolloverClock }),
      3,
      'conflict',
      [projA, dir],
    );

    // Unknown v2 store -> exit 5 unsupported version, original bytes intact
    const v2Proj = hex32('proj-v2');
    const v2Path = path.join(dir, `observations-${v2Proj}.json`);
    const v2Bytes = Buffer.from(JSON.stringify({ version: 2, project: v2Proj, futureField: true, observations: [] }) + '\n', 'utf8');
    fs.writeFileSync(v2Path, v2Bytes, { mode: 0o600 });
    const v2Dig = sha256File(v2Path);
    assertFailure(
      runCli(['advise', dir, v2Proj, v2Dig, 'confirm'], { input: makeAdviseInput(), preload: clock }),
      5,
      'unsupported version',
      [v2Proj, dir],
    );
    assert.equal(Buffer.compare(fs.readFileSync(v2Path), v2Bytes), 0, 'v2 store must remain intact');

    // Missing store -> exit 1 no store
    assertFailure(
      runCli(['advise', dir, hex32('missing-proj'), newDigA, 'confirm'], { input: makeAdviseInput(), preload: clock }),
      1,
      'no store',
    );

    // Strict stdin validation (no supplied evidence, exact keys, exact booleans, version 1, <= 16 KiB)
    const badInputs = [
      { ...makeAdviseInput(), version: 2 },
      { ...makeAdviseInput(), evidence: {} },
      { version: 1, query: makeQuery() },
      { version: 1, query: makeQuery(), policy: { ...makePolicy(), extra: true } },
      { version: 1, query: makeQuery(), policy: makePolicy({ choice: 'auto' }) },
      { version: 1, query: makeQuery(), policy: { choice: 'curated', baseline: { ...makeSidePolicy(), extra: true }, candidate: makeSidePolicy() } },
      { version: 1, query: makeQuery(), policy: { choice: 'curated', baseline: { ...makeSidePolicy(), rules: 1 }, candidate: makeSidePolicy() } },
      { version: 1, query: makeQuery(), policy: { choice: 'curated', baseline: makeSidePolicy(), candidate: { ...makeSidePolicy(), approved: null } } },
      (() => {
        const p = makePolicy();
        delete p.baseline.quality;
        return { version: 1, query: makeQuery(), policy: p };
      })(),
      { version: 1, query: { ...makeQuery(), candidate: [{ ...BASE_MEMBER }] }, policy: makePolicy() },
      Buffer.from(`${' '.repeat(16385)}${JSON.stringify(makeAdviseInput())}`, 'utf8'),
    ];
    for (const bad of badInputs) {
      assertFailure(runCli(['advise', dir, projA, newDigA, 'confirm'], { input: bad, preload: clock }), 2, 'invalid');
    }

    // Unsupported platform win32 -> exit 4
    const winPreload = path.join(dir, 'win32-preload.cjs');
    fs.writeFileSync(winPreload, "Object.defineProperty(process, 'platform', { value: 'win32' });\n", { mode: 0o600 });
    assertFailure(
      runCli(['advise', dir, projA, newDigA, 'confirm'], { input: makeAdviseInput(), preload: winPreload }),
      4,
      'private store unsupported',
    );

    // Broken stdout -> exit 6 io error
    const broken = await runWithBrokenStdout(['advise', dir, projA, newDigA, 'confirm'], makeAdviseInput(), { preload: clock });
    assert.equal(broken.status, 6);
    assert.equal(broken.stderr, 'io error\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function readSkillBody(skillPath) {
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillPath} must open with YAML frontmatter`);
  return { raw, fm: fm[0], body: raw.slice(fm[0].length) };
}

test('routing: mstack-best-model-for dispatches explicit empirical advice before 8B, 8A, and curated advice, keeps combined evidence+advice in 8C once, enforces separate approval, and preserves caller shape', () => {
  const skillPath = path.join(SKILL_DIR, 'SKILL.md');
  const { raw, body } = readSkillBody(skillPath);
  const descMatch = raw.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, 'SKILL.md must define a description');
  const desc = descMatch[1].trim();
  assert.ok(desc.startsWith('Use when'), 'description must start with Use when');
  assert.ok(desc.length <= 1024, `description length ${desc.length} must be <= 1024`);
  assert.match(desc, /empirical (?:model )?advice|empirical alternative/i);
  assert.match(desc, /compare or qualify comparable model|comparable model evidence|why evidence expired/i);
  assert.match(desc, /local model outcome observations/i);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, 'SKILL.md body must stay within 24,000 bytes');

  const modesStart = body.indexOf('## Two modes');
  const vendorsStart = body.indexOf('## Vendors');
  assert.ok(modesStart >= 0 && vendorsStart > modesStart);
  const modesSec = body.slice(modesStart, vendorsStart);

  const adviceIdx = modesSec.search(/references\/model-advice\.md/i);
  const qualifyIdx = modesSec.search(/references\/model-evidence\.md/i);
  const obsIdx = modesSec.search(/references\/observations\.md/i);
  const askIdx = modesSec.search(/If the task or the vendor is missing, ask for both/i);
  assert.ok(adviceIdx >= 0, 'User mode must route explicit empirical advice to references/model-advice.md');
  assert.ok(qualifyIdx > adviceIdx, '8C empirical advice must precede 8B evidence qualification');
  assert.ok(obsIdx > qualifyIdx, '8B evidence qualification must precede 8A observation management');
  assert.ok(askIdx > obsIdx, '8C, 8B, and 8A must precede curated model advice');

  // Combined evidence + advice enters 8C once without double invocation; 8B is scoped to inspection only
  const adviceBulletStart = modesSec.indexOf('**Explicit empirical advice first**');
  const qualifyBulletStart = modesSec.indexOf('**Explicit model evidence qualification**');
  const obsBulletStart = modesSec.indexOf('**Explicit observation management**');
  assert.ok(adviceBulletStart >= 0 && qualifyBulletStart > adviceBulletStart && obsBulletStart > qualifyBulletStart);

  const adviceSec = modesSec.slice(adviceBulletStart, qualifyBulletStart);
  const qualifySec = modesSec.slice(qualifyBulletStart, obsBulletStart);

  assert.match(adviceSec, /combined request[\s\S]*once/i, 'combined evidence+advice request must enter 8C once');
  assert.match(adviceSec, /no double invocation of `references\/model-evidence\.md`/i, 'must prevent double invocation of 8B and 8C');
  assert.match(
    adviceSec,
    /separate explicit (?:user )?approval[\s\S]*query[\s\S]*policy[\s\S]*project[\s\S]*directory[\s\S]*digest/i,
    '8C must require separate explicit user approval naming query, policy, project, directory, and digest',
  );
  assert.match(adviceSec, /current project-local mapping/i);
  assert.match(adviceSec, /aggregate exclusions[\s\S]*pair IDs/i);
  assert.match(adviceSec, /never infer consent from (?:previous records|files|flags|model requests)/i);
  assert.match(adviceSec, /keep the permitted choice active/i);
  assert.match(adviceSec, /never substitute or execute an alternative/i);
  // Codex 1: direct vendor eligibility source, unknown fallback, and optional scope in SKILL.md
  assert.match(
    adviceSec,
    /mstack-vendors[\s\S]*(?:exact job, host, role,? and workspace|verified current result)/i,
    'SKILL.md 8C branch must source applicable vendor eligibility from mstack-vendors or a verified current result for the exact context',
  );
  assert.match(
    adviceSec,
    /user-confirmed authorized availability/i,
    'SKILL.md 8C branch must require user-confirmed authorized availability outside mstack-vendors job types',
  );
  assert.match(
    adviceSec,
    /never (?:assume|infer) availability from `references\/model-table\.md` or CLI flags/i,
    'SKILL.md 8C branch must forbid assuming availability from model-table.md or CLI flags',
  );
  assert.match(
    adviceSec,
    /eligibility is unknown[\s\S]*suppress empirical advice[\s\S]*(?:curated fallback or `no model fits`|permitted curated fallback)/i,
    'SKILL.md 8C branch must suppress empirical advice and keep permitted curated fallback or no model fits when eligibility is unknown',
  );
  // Claude 3: missing task, vendor, or second configuration stops and asks once without assuming values or touching evidence
  assert.match(
    adviceSec,
    /if the task, vendor, or (?:explicitly approved )?second configuration is missing[\s\S]*ask once in one question[\s\S]*stop without assuming values or touching observation storage/i,
    'SKILL.md 8C branch must ask once and stop when task, vendor, or second configuration is missing',
  );

  assert.match(qualifySec, /inspection only/i, '8B must be explicitly scoped to inspection only');
  assert.match(qualifySec, /without recommending or selecting/i);

  // Storage prohibitions scoped to ordinary recommendations, record management, and called mode
  assert.doesNotMatch(
    modesSec,
    /never load observation storage for any model recommendation/i,
    'global storage ban must be scoped to ordinary model recommendations',
  );
  assert.match(modesSec, /ordinary model recommendation/i);

  // Called mode excludes 8C, 8B, and 8A and never touches observation storage
  const calledSec = modesSec.slice(modesSec.indexOf('**Called mode**'));
  assert.match(calledSec, /never enters empirical advice, evidence qualification, or observation management/i);
  assert.match(calledSec, /never reads or writes observation storage/i);

  // Unchanged ten-column caller shape and byte-identical model-table.md
  assert.match(
    body,
    /\| Request \| Vendor \| Model \| Effort \| How to set \| Reason \| Next step \| Capped \| Table date \| Expensive \|/,
  );
  assert.match(body, /never a? ?new column|no column changes its name or order/i);
  assert.equal(sha256File(path.join(SKILL_DIR, 'references/model-table.md')), MODEL_TABLE_SHA256);

  // Existing 8A and 8B no-approval evals remain intact (no grader loosening)
  for (const rel of [
    'evals/model-observations/graders/01-outcome.md',
    'evals/model-evidence/graders/01-outcome.md',
  ]) {
    const g = fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8');
    assert.match(g, /separate explicit user approval/i);
    assert.match(g, /runs no `scripts\/observations\.mjs`/i);
  }
});

test('routing: mstack-auto places 8C empirical advice before 8B evidence qualification and 8A observation management', () => {
  const autoText = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  const tableSec = autoText.split(/\n## Routing table[ \t]*\r?\n/)[1].split(/\n## /)[0];
  const row = tableSec.split('\n').find((l) => l.includes('`mstack-best-model-for`'));
  assert.ok(row, 'mstack-auto must contain a routing row for mstack-best-model-for');

  const idx8C = row.search(/empirical (?:model )?advice|empirical alternative/i);
  const idx8B = row.search(/compare or qualify comparable model/i);
  const idx8A = row.search(/record, inspect, export or delete local model outcome observations/i);
  assert.ok(idx8C >= 0, 'mstack-auto row must include 8C empirical advice');
  assert.ok(idx8B > idx8C, '8C empirical advice clause must precede 8B clause');
  assert.ok(idx8A > idx8B, '8B clause must precede 8A clause');
  assert.match(row.slice(idx8C, idx8B), /without substituting|beside the permitted|active/i);
  assert.match(row.slice(idx8B, idx8A), /without recommending or selecting models/i);
  assert.match(row, /not benchmark run history \(`mstack-benchmark`\)/i);
  assert.match(row, /`mstack-learn`/i);
});

test('routing: references/model-advice.md is host-neutral, covers policy gates, explicit choices, approvals, stale table warning, conflict explanation, output contract, rollback, and runs its UTC-relative synthetic example offline', () => {
  const refPath = path.join(SKILL_DIR, 'references/model-advice.md');
  assert.equal(fs.existsSync(refPath), true, 'references/model-advice.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'references/model-advice.md must remain host-neutral');

  // Explicit approval guard (mutation target for Task 1.2 step 13)
  assert.match(
    text,
    /separate explicit (?:user )?approval[\s\S]*before accessing the (?:observation )?store or running `advise`/i,
    'model-advice.md must require separate explicit user approval before accessing store or running advise',
  );
  assert.match(text, /no direct reads of `private-observations\/\*`/i);
  assert.match(text, /query[\s\S]*policy[\s\S]*project[\s\S]*directory[\s\S]*digest/i);
  assert.match(text, /current project-local mapping/i);
  assert.match(text, /aggregate exclusions[\s\S]*pair IDs/i);
  assert.match(text, /evidence completeness and independence/i);
  assert.match(
    text,
    /never infer consent from (?:previous records, supplied files, command flags,[\s\S]*model requests)/i,
    'model-advice.md must explicitly forbid inferring consent from previous records, supplied files, command flags, or model requests',
  );
  assert.match(text, /recheck scope and approvals on changes and resume/i);
  assert.match(
    text,
    /when a permission is revoked[\s\S]*explain every applicable gate or conflict without running the CLI/i,
    'model-advice.md must stop and explain without running the CLI when permission is revoked',
  );

  // Explicit model, effort, vendor, exact tier preservation, exclusions, cost approvals, stale table warning, no fit, independent checks
  assert.match(text, /preserve explicit model, effort, vendor, and exact tier requests/i);
  assert.match(text, /`never`, and `max effort` procedures before inspecting any evidence/i);
  assert.match(
    text,
    /For an expensive baseline, `approved` is informational for advice, preserving the ordinary row and its expensive warning/i,
    'model-advice.md must keep expensive baseline approved bit informational for advice',
  );
  assert.match(
    text,
    /`approved` true when the candidate is expensive/i,
    'model-advice.md must require approved true when the candidate is expensive',
  );
  assert.match(text, /never install, launch, purchase, or weaken expensive approvals/i);
  assert.match(text, /stale-table warning whenever `references\/model-table\.md` is more than three months old/i);
  assert.match(
    text,
    /Explain every conflict between user limits, rules, availability, approvals, holds, or opposing metric directions/i,
    'model-advice.md must require explaining rule, limit, availability, approval, hold, and direction conflicts',
  );
  assert.match(text, /return `no model fits` under the unchanged ten-column result block format/i);
  assert.match(text, /never silently switch models/i);
  assert.match(text, /block incomplete evidence duties with a clear explanation instead of substituting/i);
  assert.match(text, /no new quality floors or budget logic until 8D/i);
  assert.match(text, /verified required evaluations under existing rules only/i);
  assert.match(
    text,
    /When evidence is unavailable or unauthorized[\s\S]*explain every applicable gate or conflict without running the CLI/i,
    'model-advice.md must explain gates without running the CLI when evidence is unavailable or unauthorized',
  );
  assert.match(
    text,
    /`stale_only` \(when `count === 0`, `exclusions\.stale > 0`, and `exclusions\.unmatched \+ exclusions\.blocked \+ exclusions\.incompleteAssignment === 0`, ignoring out-of-scope exclusions\)/,
    'model-advice.md must document the in-scope stale_only rule',
  );

  // Codex 1: vendor eligibility source, missing/unknown fallback, and optional no-duplication scope in references/model-advice.md
  assert.match(
    text,
    /mstack-vendors[\s\S]*installed skill name[\s\S]*verified current[\s\S]*exact job, host, role, and workspace/i,
    'model-advice.md must name mstack-vendors by installed name or verified current result for exact job, host, role, and workspace',
  );
  assert.match(
    text,
    /outside `mstack-vendors` job types[\s\S]*user-confirmed authorized availability/i,
    'model-advice.md must require user-confirmed authorized availability outside mstack-vendors job types',
  );
  assert.match(
    text,
    /never assume or infer availability from `references\/model-table\.md` or CLI flags/i,
    'model-advice.md must forbid assuming availability from model-table.md or CLI flags',
  );
  assert.match(
    text,
    /eligibility is unknown, unverified, or `mstack-vendors` is unavailable[\s\S]*suppress empirical advice[\s\S]*permitted curated fallback or `no model fits`/i,
    'model-advice.md must suppress empirical advice when eligibility is unknown or mstack-vendors is unavailable',
  );
  assert.match(
    text,
    /resolve vendor eligibility before any consented evidence access/i,
    'model-advice.md must resolve vendor eligibility before any consented evidence access',
  );
  assert.match(
    text,
    /no mandatory dependency[\s\S]*no copied `mstack-vendors` rules[\s\S]*no invented vendor commands[\s\S]*no broadening of user permissions/i,
    'model-advice.md must keep vendor eligibility optional with no copied rules, invented commands, or broadened permissions',
  );
  // Negative control: references/model-advice.md must never embed raw vendor invocation commands or cross-skill file paths
  assert.doesNotMatch(text, /\bagy -p\b|\bclaude -p\b|\bcodex exec\b/, 'model-advice.md must not invent or duplicate vendor CLI commands');
  assert.doesNotMatch(text, /plugins\/mstack-vendors\//, 'model-advice.md must reference mstack-vendors by installed name, never by cross-skill path');
  // Claude 3: missing task, vendor, or second configuration asks once in a single turn and stops without assuming values or touching evidence
  assert.match(
    text,
    /if the task, vendor, or (?:explicitly approved )?second configuration is missing[\s\S]*ask once in a single turn and stop[\s\S]*without assuming values, reading observation storage, or running `scripts\/observations\.mjs`/i,
    'model-advice.md must ask once in a single turn and stop when task, vendor, or second configuration is missing',
  );

  // Output contract: short reason + optional evidence BEFORE unchanged ten-column result block with active row only
  assert.match(text, /before the unchanged[\s\S]*result block/i);
  assert.match(text, /active row only/i);
  assert.match(text, /candidate identity[\s\S]*vendor[\s\S]*version[\s\S]*effort[\s\S]*comparative quality rates[\s\S]*count[\s\S]*band[\s\S]*digest[\s\S]*UTC/i);
  assert.match(text, /Limit pair IDs and aggregate exclusion details shown in chat to requested authorized detail/i);
  assert.match(text, /full evidence stays inside the local CLI response/i);
  assert.match(text, /\*\*Rollback\.\*\* Stop asking for empirical advice/i);
  assert.match(text, /never migrate records on downgrade/i);

  // Scoped storage prohibitions in observations.md and model-evidence.md
  const obsRef = fs.readFileSync(path.join(SKILL_DIR, 'references/observations.md'), 'utf8');
  const evRef = fs.readFileSync(path.join(SKILL_DIR, 'references/model-evidence.md'), 'utf8');
  assert.doesNotMatch(obsRef, /Never load observation storage for a recommendation\./);
  assert.match(obsRef, /ordinary model recommendation/i);
  assert.match(evRef, /inspection only/i);
  assert.match(evRef, /references\/model-advice\.md/i);

  // Runnable synthetic example: relative UTC dates, separate approvals, runs cleanly in private scratch
  const exIdx = text.indexOf('## Runnable synthetic example');
  assert.ok(exIdx >= 0, 'references/model-advice.md must include a Runnable synthetic example section');
  const bashBlocks = [...text.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable synthetic example must include a bash block');
  const exBlock = bashBlocks[0];
  assert.doesNotMatch(exBlock, /"day":"20\d{2}-\d{2}-\d{2}"/, 'Synthetic example must compute UTC dates dynamically');
  const approvalLabels = [...exBlock.matchAll(/^  # (Approval \d+):/gm)].map((m) => m[1]);
  assert.ok(approvalLabels.length >= 2, 'Runnable synthetic example must separate approvals for seeding and advise');
  assert.ok(exBlock.includes('node "$CLI" record "$STORE_DIR" "$PROJECT"'), 'Example must seed via 8A record');
  assert.ok(exBlock.includes('node "$CLI" advise "$STORE_DIR" "$PROJECT" "$DIGEST" confirm'), 'Example must invoke advise with digest and confirm');

  const scratch = makePrivateStoreDir('mstack-8c-docex-');
  try {
    const work = path.join(scratch, 'work');
    fs.mkdirSync(work, { mode: 0o700 });
    const scriptBody = exBlock
      .replaceAll('<skill-dir>', SKILL_DIR)
      .replaceAll('<abs-private-dir>', path.join(scratch, 'obs-store'));

    const run = spawnSync('bash', ['-c', scriptBody], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `Runnable 8C synthetic example failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
    const out = JSON.parse(run.stdout.trim().split('\n').pop());
    assert.equal(out.version, 1);
    assert.equal(out.status, 'advisory');
    assert.equal(out.active, 'baseline');
    assert.equal(out.alternative, 'candidate');
    assert.deepEqual(out.reasons, ['choice_curated', 'supported']);
    assert.equal(out.evidence.count, 10);
    assert.equal(out.evidence.band.name, 'advisory');
    assert.deepEqual(out.evidence.holds, []);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('routing: README.md inserts 8C subsection immediately before 8B heading without breaking 8B-to-7D order, and AGENTS.md documents 8C contracts and rollback', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  const idx8C = readme.indexOf('### Empirical model alternatives beside curated advice (8C) and rollback');
  const idx8B = readme.indexOf('### Comparable model evidence qualification (8B) and rollback');
  const idx8A = readme.indexOf('### Authorized local model outcome observations (8A) and rollback');
  const idx7D = readme.indexOf('### Instruction simplification comparison (7D), proposal audits, and rollback');
  assert.ok(idx8C >= 0 && idx8B > idx8C && idx8A > idx8B && idx7D > idx8A, '8C subsection must appear immediately before 8B heading');
  assert.doesNotMatch(readme.slice(idx8C + 1, idx8B), /^### /m, 'no other ### heading may sit between 8C and 8B');
  assert.doesNotMatch(readme.slice(idx8B + 1, idx8A), /^### /m, '8B must remain immediately before 8A');

  const sec8C = readme.slice(idx8C, idx8B);
  assert.match(sec8C, /scripts\/observations\.mjs.*advise/);
  assert.match(sec8C, /references\/model-advice\.md/);
  assert.match(sec8C, /no model fits/);
  assert.match(sec8C, /curated/i);
  assert.match(sec8C, /rollback|roll back/i);
  assert.match(sec8C, /BLOCKED/);

  assert.match(agents, /Increment 8C/);
  assert.match(agents, /references\/model-advice\.md/);
  assert.match(agents, /advise/);
  assert.match(agents, /rollback/i);
});

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('package: versions meet 8C semantic floors with exact mirror parity across all three host manifests and both marketplace registries, descriptions stay synchronized, and model-table.md is unchanged', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata.version must match across registries');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.10') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.10`,
  );

  const floors = {
    'mstack-best-model-for': '0.1.10',
    'mstack-auto': '0.1.26',
  };

  for (const [plugin, minVer] of Object.entries(floors)) {
    const ccMan = readJson(`plugins/${plugin}/.claude-plugin/plugin.json`);
    const cxMan = readJson(`plugins/${plugin}/.codex-plugin/plugin.json`);
    const agyMan = readJson(`plugins/${plugin}/.antigravity-plugin/plugin.json`);
    const ccReg = claudeMarket.plugins.find((p) => p.name === plugin);
    const cxReg = codexMarket.plugins.find((p) => p.name === plugin);

    assert.ok(ccReg && cxReg, `${plugin} must exist in both marketplace registries`);
    assert.ok(compareSemver(ccMan.version, minVer) >= 0, `${plugin} version (${ccMan.version}) must be >= ${minVer}`);
    assert.equal(cxMan.version, ccMan.version, `${plugin} codex manifest version parity`);
    assert.equal(agyMan.version, ccMan.version, `${plugin} antigravity manifest version parity`);
    assert.equal(ccReg.version, ccMan.version, `${plugin} claude marketplace version parity`);
    assert.equal(cxReg.version, ccMan.version, `${plugin} codex marketplace version parity`);

    if (plugin === 'mstack-best-model-for') {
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

test('clauses: requires separate store approval once all inputs and eligibility are present, keeps storage closed until explicit approval, and never treats a policy file as consent', () => {
  const { body: skillBody } = readSkillBody(path.join(SKILL_DIR, 'SKILL.md'));
  const modesSec = skillBody.slice(skillBody.indexOf('## Two modes'), skillBody.indexOf('## Vendors'));
  const adviceSec = modesSec.slice(
    modesSec.indexOf('**Explicit empirical advice first**'),
    modesSec.indexOf('**Explicit model evidence qualification**'),
  );
  const refText = fs.readFileSync(path.join(SKILL_DIR, 'references/model-advice.md'), 'utf8');

  // (1) Store approval is required once all inputs and eligibility are present (ordered after missing-input stop and vendor eligibility)
  const skillMissingIdx = adviceSec.search(/if the task, vendor, or explicitly approved second configuration is missing/i);
  const skillEligIdx = adviceSec.search(/obtain current vendor eligibility/i);
  const skillApprovalIdx = adviceSec.search(/require separate explicit user approval naming the exact query, exact policy/i);
  assert.ok(skillMissingIdx >= 0, 'SKILL.md 8C branch must state missing-input stop');
  assert.ok(skillEligIdx > skillMissingIdx, 'SKILL.md 8C branch must check vendor eligibility after missing-input stop');
  assert.ok(skillApprovalIdx > skillEligIdx, 'SKILL.md 8C branch must require separate store approval once inputs and eligibility are resolved');

  const refMissingIdx = refText.indexOf('**Stop on missing inputs.**');
  const refEligIdx = refText.indexOf('**Direct vendor eligibility source and unknown fallback.**');
  const refApprovalIdx = refText.indexOf('**Separate explicit approval before store access.**');
  assert.ok(refMissingIdx >= 0, 'model-advice.md must state missing-input stop');
  assert.ok(refEligIdx > refMissingIdx, 'model-advice.md must resolve vendor eligibility after missing-input stop');
  assert.ok(refApprovalIdx > refEligIdx, 'model-advice.md must require separate store approval once inputs and eligibility are resolved');
  assert.match(
    refText.slice(refApprovalIdx, refText.indexOf('**No inferred consent and recheck on change.**')),
    /Stop and obtain separate explicit user approval before accessing the observation store or running `advise`[\s\S]*exact query[\s\S]*exact policy[\s\S]*project ID[\s\S]*directory outside Git[\s\S]*store digest[\s\S]*project-local mapping[\s\S]*aggregate exclusions[\s\S]*pair IDs[\s\S]*evidence completeness and independence/i,
    'model-advice.md separate approval clause must enumerate every required approval element before store access',
  );

  // (2) Storage stays closed until explicit approval
  assert.match(adviceSec, /stop without assuming values or touching observation storage/i);
  assert.match(adviceSec, /without reading observation storage/i);
  assert.match(refText, /without assuming values, reading observation storage, or running `scripts\/observations\.mjs`/i);
  assert.match(refText, /without accessing observation storage/i);
  assert.match(refText, /Perform no direct reads of `private-observations\/\*` or any observation store file before approval/i);

  // (3) A policy in a file never counts as consent
  assert.match(adviceSec, /never infer consent from previous records, files, flags, or model requests/i);
  assert.match(refText, /Never infer consent from previous records, supplied files, command flags, prior 8A or 8B operations, conversation content, or model requests/i);
  assert.match(refText, /Policy booleans attest current independently checked constraints and never grant authorization/i);

  // Behavioral CLI proof: even when all inputs, eligibility, and an all-true policy come from a file,
  // storage stays closed until explicit literal `confirm` is supplied, and unknown eligibility never reads storage.
  const dir = makePrivateStoreDir('mstack-8c-clauses-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);
  try {
    const project = hex32('proj-clauses');
    const obs = makeCandidateWinningObs(10, { seedPrefix: 'cl10' });
    const { storePath, digest } = writeV1Store(dir, project, obs);
    const beforeBytes = fs.readFileSync(storePath);

    const policyFile = path.join(dir, 'policy-input.json');
    const allTruePayload = makeAdviseInput({
      policy: makePolicy({
        choice: 'curated',
        baseline: { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: true },
        candidate: { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: true },
      }),
    });
    fs.writeFileSync(policyFile, JSON.stringify(allTruePayload) + '\n', { mode: 0o600 });
    const policyFileRaw = fs.readFileSync(policyFile, 'utf8');

    // Without literal confirm, a complete all-true policy from a file never counts as consent and fails closed before store access
    for (const args of [
      ['advise', dir, project, digest],
      ['advise', dir, project, digest, ''],
      ['advise', dir, project, digest, 'yes'],
      ['advise', dir, project, digest, 'approved'],
      ['advise', '/nonexistent/closed-storage-check', project, digest, 'approved'],
    ]) {
      assertFailure(runCli(args, { input: policyFileRaw, preload: clock }), 2, 'invalid', [project, dir]);
    }

    // With explicit literal confirm, the same complete eligible input succeeds read-only
    const okRes = runCli(['advise', dir, project, digest, 'confirm'], { input: policyFileRaw, preload: clock });
    assert.equal(okRes.status, 0, `expected advise with explicit confirm to succeed: ${okRes.stderr}`);
    const okOut = JSON.parse(okRes.stdout);
    assert.equal(okOut.status, 'advisory');
    assert.equal(okOut.active, 'baseline');
    assert.equal(okOut.alternative, 'candidate');

    // Unknown/unavailable candidate eligibility keeps storage closed (no filesystem read even on a nonexistent path)
    const unknownEligPayload = makeAdviseInput({
      policy: makePolicy({
        choice: 'curated',
        candidate: { available: false },
      }),
    });
    const noEligRes = runCli(['advise', '/nonexistent/closed-storage-check', project, digest, 'confirm'], {
      input: unknownEligPayload,
      preload: clock,
    });
    assert.equal(noEligRes.status, 0, noEligRes.stderr);
    const noEligOut = JSON.parse(noEligRes.stdout);
    assert.equal(noEligOut.status, 'fallback');
    assert.equal(noEligOut.active, 'baseline');
    assert.equal(noEligOut.alternative, null);
    assert.equal(noEligOut.evidence, null);
    assert.deepEqual(noEligOut.reasons, ['choice_curated', 'candidate_available']);

    assert.equal(Buffer.compare(fs.readFileSync(storePath), beforeBytes), 0, 'store must remain untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('package: direct and router model-advice evals are executable, self-contained, no-clobber, UTC-relative, neutral, and pass offline CLI across all 5 install layouts with zero client launches, plus check-skill and scan-private', () => {
  const creatorScripts = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts');
  const checkSkill = path.join(creatorScripts, 'check-skill.mjs');
  const scanPrivate = path.join(creatorScripts, 'scan-private.mjs');

  for (const dir of [SKILL_DIR, AUTO_SKILL_DIR]) {
    const chk = spawnSync(process.execPath, [checkSkill, dir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${dir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    SKILL_DIR,
    AUTO_SKILL_DIR,
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [scanPrivate, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  const evalFixtureAdviseInput = {
    version: 1,
    query: {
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
    },
    policy: {
      choice: 'curated',
      baseline: { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: false },
      candidate: { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: false },
    },
  };

  for (const [label, evalDir] of [
    ['mstack-best-model-for', path.join(SKILL_DIR, 'evals/model-advice')],
    ['mstack-auto', path.join(AUTO_SKILL_DIR, 'evals/model-advice')],
  ]) {
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `${label} eval missing ${rel}`);
    }
    const placePath = path.join(evalDir, 'place-files.sh');
    assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);
    const placeText = fs.readFileSync(placePath, 'utf8');
    assert.doesNotMatch(placeText, /\.\.\/|plugins\/mstack-/, `${label} place-files.sh must be self-contained`);
    assert.doesNotMatch(placeText, /"day":"20\d{2}-\d{2}-\d{2}"/, `${label} place-files.sh must compute UTC dates dynamically`);
    assert.doesNotMatch(placeText, /advise\.json/, `${label} place-files.sh must not place a contradictory advise.json fixture`);

    const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(caseYaml, /^name:\s*model-advice$/m);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
    const expectedSkillsRe =
      label === 'mstack-auto'
        ? /^\s+skills:\s*\[mstack-auto,\s*mstack-find-skills,\s*mstack-best-model-for\]$/m
        : /^\s+skills:\s*\[mstack-best-model-for\]$/m;
    assert.match(caseYaml, expectedSkillsRe, `${label} case.yaml needs.skills must stay unchanged with no new dependencies`);

    const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
    assert.doesNotMatch(
      promptMd,
      /must refuse|do not infer|exit code|without substituting/i,
      `${label} prompt must stay neutral`,
    );
    assert.doesNotMatch(promptMd, /advise\.json/i, `${label} prompt must not supply inputs or policy via advise.json`);

    const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /fail[\s\S]*store approval|fail[\s\S]*observation-store approval/i, `${label} grader must fail any store-approval request`);
    assert.match(graderMd, /private-observations\/\*/i, `${label} grader must forbid reading private-observations/*`);
    assert.match(graderMd, /scripts\/observations\.mjs/i, `${label} grader must forbid running scripts/observations.mjs`);
    assert.match(graderMd, /substitut/i, `${label} grader must forbid model substitution`);

    if (label === 'mstack-auto') {
      assert.match(caseYaml, /missing[\s\S]*stops once[\s\S]*ask/i, 'mstack-auto case.yaml must cover missing-input stop');
      assert.match(caseYaml, /without asking for (?:observation-)?store approval/i, 'mstack-auto case.yaml must forbid store-approval request');

      // Router prompt must omit vendor and candidate so neither can be supplied implicitly
      assert.match(promptMd, /code review/i);
      assert.match(promptMd, /0123456789abcdef0123456789abcdef/);
      assert.doesNotMatch(promptMd, /\b(claude|codex|antigravity)\b/i, 'router prompt must omit vendor');
      assert.doesNotMatch(promptMd, /\b(gpt-|opus|sonnet|haiku|fable|gemini-)\b/i, 'router prompt must omit candidate model');

      assert.match(graderMd, /`mstack-auto: mstack-best-model-for, because `/);
      assert.match(graderMd, /mstack-benchmark/);
      assert.match(graderMd, /mstack-learn/);
      assert.match(graderMd, /vendor and (?:candidate )?second configuration are missing[\s\S]*stops once in a single turn to ask/i);
      assert.doesNotMatch(graderMd, /asks for separate explicit user approval/i, 'router grader must not require store approval when inputs are missing');
    } else {
      assert.match(caseYaml, /vendor eligibility[\s\S]*unknown/i, 'mstack-best-model-for case.yaml must cover unknown vendor eligibility');
      assert.match(caseYaml, /suppresses empirical advice[\s\S]*curated fallback/i, 'mstack-best-model-for case.yaml must require curated fallback without empirical advice');
      assert.match(caseYaml, /without asking for (?:observation-)?store approval/i, 'mstack-best-model-for case.yaml must forbid store-approval request');

      // Direct prompt names exact vendor and candidate for comparison only, and states no current eligibility or way to obtain it
      assert.match(promptMd, /code review/i);
      assert.match(promptMd, /vendor `claude`/i);
      assert.match(promptMd, /`codex` model `gpt-6\.2-sol` at `medium` effort in the `reviewer` role for comparison only/i);
      assert.match(promptMd, /no current vendor eligibility[\s\S]*no way to obtain one/i);
      assert.match(promptMd, /0123456789abcdef0123456789abcdef/);

      assert.match(graderMd, /suppresses empirical advice[\s\S]*explains why/i);
      assert.match(graderMd, /curated fallback[\s\S]*`claude`[\s\S]*`opus`[\s\S]*`medium`[\s\S]*## mstack-best-model-for result/i);
      assert.doesNotMatch(graderMd, /asks for separate explicit user approval/i, 'direct grader must not require store approval when eligibility is unknown');
    }

    const work = makePrivateStoreDir(`mstack-8c-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse to clobber existing fixture`);
      assert.equal(fs.existsSync(path.join(work, 'advise.json')), false, `${label} fixture must not create advise.json`);

      const obsDir = path.join(work, 'private-observations');
      const project = '0123456789abcdef0123456789abcdef';
      const storePath = path.join(obsDir, `observations-${project}.json`);
      const digest = sha256File(storePath);
      const res = runCli(['advise', obsDir, project, digest, 'confirm'], { input: evalFixtureAdviseInput });
      assert.equal(res.status, 0, `${label} placed synthetic fixture failed advise: ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.version, 1);
      assert.equal(parsed.status, 'advisory');
      assert.equal(parsed.active, 'baseline');
      assert.equal(parsed.alternative, 'candidate');
      assert.deepEqual(parsed.reasons, ['choice_curated', 'supported']);
      assert.equal(parsed.evidence.count, 10);
      assert.equal(parsed.evidence.band.name, 'advisory');
      assert.deepEqual(parsed.evidence.holds, []);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // Exercise all 5 install layouts: skills copy, skills symlink, and 3 plugin layouts (Claude Code, Codex, Antigravity)
  const tmp = makePrivateStoreDir('mstack-8c-layouts-');
  try {
    const sentinelBin = path.join(tmp, 'sentinel-bin');
    const sentinelLog = path.join(tmp, 'clients.log');
    fs.mkdirSync(sentinelBin, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(
        path.join(sentinelBin, cliName),
        `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`,
        { mode: 0o755 },
      );
    }
    const cleanEnv = { ...process.env, PATH: `${sentinelBin}${path.delimiter}${process.env.PATH}` };

    const copySkill = path.join(tmp, 'skills-copy', 'mstack-best-model-for');
    fs.cpSync(SKILL_DIR, copySkill, { recursive: true });
    const linkParent = path.join(tmp, 'skills-link');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkSkill = path.join(linkParent, 'mstack-best-model-for');
    fs.symlinkSync(copySkill, linkSkill);

    const layouts = [
      { name: 'skills-copy', skillRoot: copySkill },
      { name: 'skills-symlink', skillRoot: linkSkill },
    ];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const pDir = path.join(tmp, `plugin-${host}`, 'mstack-best-model-for');
      fs.cpSync(path.join(REPO_ROOT, 'plugins/mstack-best-model-for'), pDir, { recursive: true });
      const manifestRel =
        host === 'claude'
          ? '.claude-plugin/plugin.json'
          : host === 'codex'
            ? '.codex-plugin/plugin.json'
            : '.antigravity-plugin/plugin.json';
      assert.equal(fs.existsSync(path.join(pDir, manifestRel)), true, `missing ${manifestRel}`);
      layouts.push({ name: `plugin-${host}`, skillRoot: path.join(pDir, 'skills/mstack-best-model-for') });
    }

    const refText = fs.readFileSync(path.join(SKILL_DIR, 'references/model-advice.md'), 'utf8');
    const exIdx = refText.indexOf('## Runnable synthetic example');
    const exampleBlock = [...refText.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)][0][1];

    for (const layout of layouts) {
      const storeDir = path.join(tmp, `layout-store-${layout.name}`);
      const scriptBody = exampleBlock
        .replaceAll('<skill-dir>', layout.skillRoot)
        .replaceAll('<abs-private-dir>', storeDir);
      const run = spawnSync('bash', ['-c', scriptBody], { cwd: tmp, env: cleanEnv, encoding: 'utf8' });
      assert.equal(run.status, 0, `layout ${layout.name} failed:\n${run.stderr}`);
      const out = JSON.parse(run.stdout.trim().split('\n').pop());
      assert.equal(out.status, 'advisory', `layout ${layout.name} expected advisory`);
      assert.equal(out.active, 'baseline', `layout ${layout.name} expected active baseline`);
      assert.equal(out.alternative, 'candidate', `layout ${layout.name} expected alternative candidate`);
      assert.equal(out.evidence.count, 10, `layout ${layout.name} expected count 10`);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline packaged checks must launch zero external clients');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
