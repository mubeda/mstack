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
const BENCH_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const BUILD_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/observations.mjs');
const BUDGET_CLI_PATH = path.join(BUILD_SKILL_DIR, 'scripts/budget.mjs');

function hex32(seed) {
  return crypto.createHash('sha256').update(`mstack-8e-${seed}`, 'utf8').digest('hex').slice(0, 32);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makePrivateStoreDir(prefix = 'mstack-8e-store-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return fs.realpathSync(dir);
}

function runCli(args, { input = null, env = process.env, script = CLI_PATH, preload = null, cwd = undefined } = {}) {
  const nodeArgs = [];
  if (preload) {
    nodeArgs.push('--require', preload);
  }
  nodeArgs.push(script, ...args);
  const opts = { encoding: 'utf8', env };
  if (cwd) opts.cwd = cwd;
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
const DEFAULT_SKILL = hex32('skill-rev-1');

function addDaysUtc(dayStr, deltaDays) {
  const [y, m, d] = dayStr.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d) + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function makeMember(seed, overrides = {}) {
  return {
    vendor: 'claude',
    model: hex32(`model-${seed}`),
    version: hex32(`ver-${seed}`),
    effort: 'medium',
    role: 'reviewer',
    ...overrides,
  };
}

const DEV_A = makeMember('dev-a', { vendor: 'claude', role: 'developer', effort: 'high' });
const DEV_B = makeMember('dev-b', { vendor: 'codex', role: 'developer', effort: 'high' });
const REV_A = makeMember('rev-a', { vendor: 'claude', role: 'reviewer', effort: 'medium' });
const REV_B = makeMember('rev-b', { vendor: 'codex', role: 'reviewer', effort: 'medium' });
const REV_C = makeMember('rev-c', { vendor: 'antigravity', role: 'reviewer', effort: 'high' });
const SPEC_A = makeMember('spec-a', { vendor: 'claude', role: 'specialist', effort: 'high' });
const SPEC_B = makeMember('spec-b', { vendor: 'codex', role: 'specialist', effort: 'high' });
const PLAN_A = makeMember('plan-a', { vendor: 'claude', role: 'planner', effort: 'high' });
const PLAN_B = makeMember('plan-b', { vendor: 'codex', role: 'planner', effort: 'high' });
const DES_A = makeMember('des-a', { vendor: 'claude', role: 'designer', effort: 'medium' });
const DES_B = makeMember('des-b', { vendor: 'codex', role: 'designer', effort: 'medium' });

function makeTeamQuery(overrides = {}) {
  return {
    version: 1,
    source: 'controlled',
    task: 'development',
    skill: DEFAULT_SKILL,
    difficulty: 'medium',
    profile: 'Standard',
    attribution: 'team',
    baseline: [{ ...DEV_A }, { ...REV_A }],
    candidate: [{ ...DEV_A }, { ...REV_B }],
    ...overrides,
  };
}

function makeObs(overrides = {}) {
  return {
    id: hex32(`obs-${Math.random()}`),
    source: 'controlled',
    day: addDaysUtc(FIXED_TODAY, -2),
    task: 'development',
    skill: DEFAULT_SKILL,
    assignment: hex32('assign-default'),
    trial: hex32('trial-default'),
    difficulty: 'medium',
    profile: 'Standard',
    team: [{ ...DEV_A }, { ...REV_A }],
    outcome: 'passed',
    corrections: 0,
    mandatory: true,
    critical: true,
    durationMs: 12000,
    tokens: 4000,
    subscription: false,
    estimateMicros: null,
    costMicros: 2000,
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

function makePairedTeamObs(count, {
  baselineTeam,
  candidateTeam,
  day = addDaysUtc(FIXED_TODAY, -2),
  seedPrefix = 'tp',
  source = 'controlled',
  task = 'development',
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
      source,
      day,
      task,
      assignment,
      trial,
      team: baselineTeam.map((m) => ({ ...m })),
      outcome: 'failed',
      corrections: 1,
      durationMs: 14000,
      costMicros: 2200,
      ...baseOverrides,
      ...(extra.base ?? {}),
    }));
    obs.push(makeObs({
      id: hex32(`${seedPrefix}-c-${i}`),
      source,
      day,
      task,
      assignment,
      trial,
      team: candidateTeam.map((m) => ({ ...m })),
      outcome: 'passed',
      corrections: 0,
      durationMs: 11000,
      costMicros: 1800,
      ...candOverrides,
      ...(extra.cand ?? {}),
    }));
  }
  return obs;
}

test('match: rejects member/individual attribution, unsupported or mixed roles, singletons, supplied evidence, misplaced fields, and bad CLI args', () => {
  const dir = makePrivateStoreDir('mstack-8e-match-val-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-val');
    const obs = makePairedTeamObs(10, {
      baselineTeam: [DEV_A, REV_A],
      candidateTeam: [DEV_A, REV_B],
      seedPrefix: 'attr',
    });
    const { digest } = writeV1Store(dir, project, obs);

    // Explicitly attempt to attribute a pair win to one member -> MUST reject with exit 2 invalid
    for (const badAttr of ['member', 'individual', 'solo', 'slot', 'reviewer', '', null, true, 1]) {
      const q = makeTeamQuery({ attribution: badAttr });
      assertFailure(
        runCli(['qualify-team', dir, project, digest, 'confirm'], { input: q, preload: clock }),
        2,
        'invalid',
        [project, dir],
      );
    }

    // Missing attribution field -> MUST reject
    const noAttr = makeTeamQuery();
    delete noAttr.attribution;
    assertFailure(
      runCli(['qualify-team', dir, project, digest, 'confirm'], { input: noAttr, preload: clock }),
      2,
      'invalid',
    );

    // Invalid shapes, roles, arities, permutations, and misplaced fields
    const revTeam6A = [REV_A, REV_A, REV_A, REV_A, REV_A, REV_A];
    const revTeam7A = [...revTeam6A, REV_A];
    const revTeam7B = [...revTeam6A, REV_B];

    const badQueries = [
      // Singleton in qualify-team
      makeTeamQuery({ baseline: [REV_A], candidate: [REV_B], task: 'review' }),
      // Arity > 6
      makeTeamQuery({ baseline: revTeam7A, candidate: revTeam7B, task: 'review' }),
      // Reversed pairing role sequences
      makeTeamQuery({ baseline: [REV_A, DEV_A], candidate: [REV_B, DEV_A] }),
      makeTeamQuery({ baseline: [DEV_A, PLAN_A], candidate: [DEV_B, PLAN_A] }),
      makeTeamQuery({ baseline: [DES_A, DEV_A], candidate: [DES_B, DEV_A] }),
      // Unsupported role combinations
      makeTeamQuery({ baseline: [DEV_A, DEV_B], candidate: [DEV_B, DEV_A] }),
      makeTeamQuery({ baseline: [PLAN_A, REV_A], candidate: [PLAN_B, REV_A] }),
      makeTeamQuery({ baseline: [DEV_A, REV_A, REV_B], candidate: [DEV_A, REV_B, REV_C] }),
      makeTeamQuery({
        baseline: [makeMember('g1', { role: 'general' }), makeMember('g2', { role: 'general' })],
        candidate: [makeMember('g1', { role: 'general' }), makeMember('g3', { role: 'general' })],
        task: 'review',
      }),
      makeTeamQuery({
        baseline: [makeMember('r1', { role: 'researcher' }), makeMember('r2', { role: 'researcher' })],
        candidate: [makeMember('r1', { role: 'researcher' }), makeMember('r3', { role: 'researcher' })],
        task: 'research',
      }),
      makeTeamQuery({
        baseline: [makeMember('v1', { role: 'verifier' }), REV_A],
        candidate: [makeMember('v1', { role: 'verifier' }), REV_B],
        task: 'verification',
      }),
      // Mismatched role sequence between baseline and candidate
      makeTeamQuery({ baseline: [REV_A, SPEC_A], candidate: [SPEC_A, REV_A], task: 'review' }),
      makeTeamQuery({ baseline: [DEV_A, REV_A], candidate: [DEV_A, DES_A] }),
      // Mismatched arity between sides
      makeTeamQuery({ baseline: [REV_A, REV_B], candidate: [REV_A, REV_B, REV_C], task: 'review' }),
      // Identical team configurations
      makeTeamQuery({ baseline: [DEV_A, REV_A], candidate: [DEV_A, REV_A] }),
      // Mere permutation of identical multiset for general reviewer-only teams (2 and 3 slots)
      makeTeamQuery({ baseline: [REV_A, REV_B], candidate: [REV_B, REV_A], task: 'review' }),
      makeTeamQuery({ baseline: [REV_A, REV_B, REV_C], candidate: [REV_C, REV_A, REV_B], task: 'review' }),
      // Mixed reviewer/specialist teams where all specialist slots stay identical and only general reviewers swap
      makeTeamQuery({ baseline: [REV_A, REV_B, SPEC_A], candidate: [REV_B, REV_A, SPEC_A], task: 'review' }),
      makeTeamQuery({ baseline: [REV_A, SPEC_A, REV_B, SPEC_B], candidate: [REV_B, SPEC_A, REV_A, SPEC_B], task: 'review' }),
      // Supplied evidence or misplaced/extra fields
      { ...makeTeamQuery(), evidence: {} },
      { ...makeTeamQuery(), member: 0 },
      { ...makeTeamQuery(), policy: {} },
      { ...makeTeamQuery(), version: 2 },
      // Oversized stdin (>16 KiB)
      Buffer.from(`${' '.repeat(16385)}${JSON.stringify(makeTeamQuery())}`, 'utf8'),
    ];

    for (const bad of badQueries) {
      assertFailure(
        runCli(['qualify-team', dir, project, digest, 'confirm'], { input: bad, preload: clock }),
        2,
        'invalid',
      );
    }

    // Bad CLI args / missing confirm / wrong digest format / relative dir
    assertFailure(runCli(['qualify-team', 'relative/dir', project, digest, 'confirm'], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify-team', `${dir}/`, project, digest, 'confirm'], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify-team', dir, 'bad-project', digest, 'confirm'], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify-team', dir, project, 'absent', 'confirm'], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify-team', dir, project, digest, 'yes'], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify-team', dir, project, digest], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify-team', dir, project, digest, 'confirm', 'extra'], { input: makeTeamQuery(), preload: clock }), 2, 'invalid');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: supports all allowed pairings, 2-6 reviewer/specialist teams, specialist permutations, repeated identical slots, and individual non-attribution in both directions', () => {
  const dir = makePrivateStoreDir('mstack-8e-match-ok-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const cases = [
      {
        name: 'dev-rev',
        task: 'development',
        baseline: [DEV_A, REV_A],
        candidate: [DEV_A, REV_B],
      },
      {
        name: 'plan-dev',
        task: 'development',
        baseline: [PLAN_A, DEV_A],
        candidate: [PLAN_B, DEV_A],
      },
      {
        name: 'dev-des',
        task: 'development',
        baseline: [DEV_A, DES_A],
        candidate: [DEV_A, DES_B],
      },
      {
        name: 'rev-2-repeated',
        task: 'review',
        baseline: [REV_A, REV_A],
        candidate: [REV_A, REV_B],
      },
      {
        name: 'spec-2-permutation',
        task: 'review',
        baseline: [SPEC_A, SPEC_B],
        candidate: [SPEC_B, SPEC_A],
      },
      {
        name: 'mixed-rev-spec-3',
        task: 'review',
        baseline: [REV_A, SPEC_A, SPEC_B],
        candidate: [REV_A, SPEC_B, SPEC_A],
      },
      {
        name: 'mixed-rev-spec-4-spec-reassign',
        task: 'review',
        baseline: [REV_A, REV_B, SPEC_A, SPEC_B],
        candidate: [REV_B, REV_A, SPEC_B, SPEC_A],
      },
      {
        name: 'rev-6-max',
        task: 'review',
        baseline: [REV_A, REV_A, REV_B, REV_B, SPEC_A, SPEC_B],
        candidate: [REV_A, REV_A, REV_B, REV_C, SPEC_A, SPEC_B],
      },
    ];

    for (const c of cases) {
      const proj = hex32(`proj-${c.name}`);
      const obs = makePairedTeamObs(10, {
        baselineTeam: c.baseline,
        candidateTeam: c.candidate,
        task: c.task,
        seedPrefix: c.name,
      });
      // Add solo observations for members of the same teams -> MUST be excluded from qualify-team
      obs.push(makeObs({
        id: hex32(`${c.name}-solo-0`),
        task: c.task,
        assignment: hex32(`${c.name}-solo-a`),
        trial: hex32(`${c.name}-solo-t`),
        team: [{ ...c.baseline[0] }],
      }));
      obs.push(makeObs({
        id: hex32(`${c.name}-solo-1`),
        task: c.task,
        assignment: hex32(`${c.name}-solo-a`),
        trial: hex32(`${c.name}-solo-t-1`),
        team: [{ ...c.candidate[1] }],
      }));

      const { storePath, digest } = writeV1Store(dir, proj, obs);
      const beforeBytes = fs.readFileSync(storePath);

      const query = makeTeamQuery({
        task: c.task,
        baseline: c.baseline,
        candidate: c.candidate,
      });
      const res = runCli(['qualify-team', dir, proj, digest, 'confirm'], { input: query, preload: clock });
      assert.equal(res.status, 0, `${c.name} failed: ${res.stderr}`);
      assert.equal(res.stderr, '');
      const out = JSON.parse(res.stdout);

      assert.equal(out.version, 1);
      assert.equal(out.attribution, 'team');
      assert.equal(out.project, proj);
      assert.equal(out.digest, digest);
      assert.equal(out.asOf, FIXED_TODAY);
      assert.deepEqual(out.query, query);
      assert.equal(out.count, 10);
      assert.equal(out.band.name, 'advisory');
      assert.equal(out.exclusions.team, 2, `${c.name}: solo records must be excluded under team`);
      assert.equal(out.exclusions.total, 2);
      assert.deepEqual(out.holds, []);
      assert.equal(out.metrics.quality.signal, 'candidate');
      // No recommendation fields emitted by qualify-team
      assert.equal('selected' in out, false);
      assert.equal('status' in out, false);
      assert.equal('recommendation' in out, false);
      assert.equal(Buffer.compare(fs.readFileSync(storePath), beforeBytes), 0, 'qualify-team must perform zero writes');
    }

    // Reverse direction non-attribution: 8B singleton qualify MUST exclude team records (even when only 1 slot changed!)
    const projRev = hex32('proj-solo-vs-team');
    const teamOnlyObs = makePairedTeamObs(12, {
      baselineTeam: [DEV_A, REV_A],
      candidateTeam: [DEV_A, REV_B],
      task: 'development',
      seedPrefix: 'teamonly',
    });
    const { digest: digRev } = writeV1Store(dir, projRev, teamOnlyObs);
    const soloQuery = {
      version: 1,
      source: 'controlled',
      task: 'development',
      skill: DEFAULT_SKILL,
      difficulty: 'medium',
      profile: 'Standard',
      baseline: [{ ...REV_A }],
      candidate: [{ ...REV_B }],
    };
    const soloRes = runCli(['qualify', dir, projRev, digRev, 'confirm'], { input: soloQuery, preload: clock });
    assert.equal(soloRes.status, 0, soloRes.stderr);
    const soloOut = JSON.parse(soloRes.stdout);
    assert.equal('attribution' in soloOut, false, 'singleton 8B qualify output must stay unchanged');
    assert.equal(soloOut.count, 0, 'team records must never pool into solo scores');
    assert.equal(soloOut.exclusions.team, 24);
    assert.equal(soloOut.metrics.quality.signal, 'none');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: enforces deterministic exclusion frontier (shape, role, vendor/model without mixing sides, version, effort), live vs controlled separation, and repeated trials per assignment', () => {
  const dir = makePrivateStoreDir('mstack-8e-match-ex-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-exclusions');
    const baseTeam = [REV_A, REV_B];
    const candTeam = [REV_C, makeMember('rev-d', { vendor: 'codex', role: 'reviewer', effort: 'high' })];

    const a0 = hex32('assign-0');
    const t0 = hex32('trial-0');
    const t1 = hex32('trial-1');

    const obs = [
      // Assignment 0, trial 0 & trial 1 (duplicate assignment across two trials -> counts as 1 independent assignment!)
      makeObs({ id: hex32('ok-b-0'), task: 'review', assignment: a0, trial: t0, team: baseTeam }),
      makeObs({ id: hex32('ok-c-0'), task: 'review', assignment: a0, trial: t0, team: candTeam }),
      makeObs({ id: hex32('ok-b-1'), task: 'review', assignment: a0, trial: t1, team: baseTeam }),
      makeObs({ id: hex32('ok-c-1'), task: 'review', assignment: a0, trial: t1, team: candTeam }),

      // 1. Source mismatch (live vs controlled) -> source: 1
      makeObs({ id: hex32('ex-src'), source: 'live', task: 'review', assignment: hex32('a-src'), trial: t0, team: baseTeam }),
      // 2. Context mismatch (different task) -> context: 1
      makeObs({ id: hex32('ex-ctx'), task: 'development', assignment: hex32('a-ctx'), trial: t0, team: baseTeam }),
      // 3. Skill revision mismatch -> skillRevision: 1
      makeObs({ id: hex32('ex-skill'), task: 'review', skill: hex32('other-skill'), assignment: hex32('a-sk'), trial: t0, team: baseTeam }),
      // 4. Shape mismatch: singleton (len 1) -> team: +1
      makeObs({ id: hex32('ex-solo'), task: 'review', assignment: hex32('a-solo'), trial: t0, team: [REV_A] }),
      // 5. Shape mismatch: 3-slot team (len 3) -> team: +1
      makeObs({ id: hex32('ex-len3'), task: 'review', assignment: hex32('a-l3'), trial: t0, team: [REV_A, REV_B, REV_C] }),
      // 6. Role mismatch at slot 1 (specialist instead of reviewer) -> role: 1
      makeObs({ id: hex32('ex-role'), task: 'review', assignment: hex32('a-role'), trial: t0, team: [REV_A, { ...REV_B, role: 'specialist' }] }),
      // 7. Member order mismatch (reordered baseline [REV_B, REV_A]) -> team: +1
      makeObs({ id: hex32('ex-order'), task: 'review', assignment: hex32('a-ord'), trial: t0, team: [REV_B, REV_A] }),
      // 8. Mixed sides crossover [base0, cand1] -> MUST NEVER mix sides -> team: +1
      makeObs({ id: hex32('ex-mix'), task: 'review', assignment: hex32('a-mix'), trial: t0, team: [baseTeam[0], candTeam[1]] }),
      // 9. Outsider model at slot 1 -> team: +1
      makeObs({ id: hex32('ex-out'), task: 'review', assignment: hex32('a-out'), trial: t0, team: [REV_A, makeMember('outsider', { role: 'reviewer' })] }),
      // 10. Version mismatch at slot 1 (roles + vendor/model match baseline, version differs) -> modelVersion: 1
      makeObs({ id: hex32('ex-ver'), task: 'review', assignment: hex32('a-ver'), trial: t0, team: [REV_A, { ...REV_B, version: hex32('rev-b-v2') }] }),
      // 11. Effort mismatch at slot 0 (roles + vendor/model + version match baseline, effort differs) -> effort: 1
      makeObs({ id: hex32('ex-eff'), task: 'review', assignment: hex32('a-eff'), trial: t0, team: [{ ...REV_A, effort: 'high' }, REV_B] }),
    ];

    const { digest } = writeV1Store(dir, project, obs);
    const query = makeTeamQuery({
      task: 'review',
      baseline: baseTeam,
      candidate: candTeam,
    });
    const res = runCli(['qualify-team', dir, project, digest, 'confirm'], { input: query, preload: clock });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);

    assert.equal(out.count, 1, 'repeated trials on one assignment must count once');
    assert.equal(out.pairs.length, 1);
    assert.equal(out.pairs[0].trials.length, 2);
    assert.equal(out.exclusions.source, 1);
    assert.equal(out.exclusions.context, 1);
    assert.equal(out.exclusions.skillRevision, 1);
    assert.equal(out.exclusions.team, 5, 'solo + len3 + reordered + mixed-sides + outsider = 5 team exclusions');
    assert.equal(out.exclusions.role, 1);
    assert.equal(out.exclusions.modelVersion, 1);
    assert.equal(out.exclusions.effort, 1);
    assert.equal(out.exclusions.total, 11);

    // Querying live source sees only the 1 live unmatched observation (no controlled records)
    const liveQuery = makeTeamQuery({
      source: 'live',
      task: 'review',
      baseline: baseTeam,
      candidate: candTeam,
    });
    const liveOut = JSON.parse(
      runCli(['qualify-team', dir, project, digest, 'confirm'], { input: liveQuery, preload: clock }).stdout,
    );
    assert.equal(liveOut.count, 0);
    assert.equal(liveOut.exclusions.source, 14);
    assert.equal(liveOut.exclusions.unmatched, 1);
    assert.equal(liveOut.holds.some((h) => h.code === 'incomplete_coverage'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: handles deletion after export, unrelated project isolation, locks, rollover, unknown v2 store intact, missing store, win32 exit 4, and broken stdout exit 6', async () => {
  const dir = makePrivateStoreDir('mstack-8e-match-r3-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const projA = hex32('proj-r3-a');
    const projB = hex32('proj-r3-b');
    const obsA = makePairedTeamObs(3, {
      baselineTeam: [DEV_A, REV_A],
      candidateTeam: [DEV_A, REV_B],
      seedPrefix: 'r3a',
    });
    const obsB = makePairedTeamObs(2, {
      baselineTeam: [PLAN_A, DEV_A],
      candidateTeam: [PLAN_B, DEV_A],
      seedPrefix: 'r3b',
    });
    const digA = recordVia8A(dir, projA, obsA, clock);
    recordVia8A(dir, projB, obsB, clock);

    const pathA = path.join(dir, `observations-${projA}.json`);
    const pathB = path.join(dir, `observations-${projB}.json`);
    const beforeB = fs.readFileSync(pathB);

    // Export project A -> version 1
    const expA = JSON.parse(runCli(['export', dir, projA], { preload: clock }).stdout);
    assert.equal(expA.store.version, 1);
    assert.equal(expA.store.observations.length, 6);

    // Delete one team record in project A -> drops from 3 to 2 pairs with incomplete_coverage hold, project B unchanged
    const delId = obsA[0].id;
    const delRes = runCli(['delete', dir, projA, digA, delId, 'confirm'], { preload: clock });
    assert.equal(delRes.status, 0, delRes.stderr);
    const newDigA = JSON.parse(delRes.stdout).digest;

    const afterDel = runCli(['qualify-team', dir, projA, newDigA, 'confirm'], {
      input: makeTeamQuery(),
      preload: clock,
    });
    assert.equal(afterDel.status, 0, afterDel.stderr);
    const afterOut = JSON.parse(afterDel.stdout);
    assert.equal(afterOut.count, 2);
    assert.equal(afterOut.exclusions.unmatched, 1);
    assert.equal(afterOut.holds.some((h) => h.code === 'incomplete_coverage'), true);
    assert.equal(afterDel.stdout.includes(delId), false);
    assert.equal(Buffer.compare(fs.readFileSync(pathB), beforeB), 0, 'unrelated project must stay byte-identical');

    // Stale digest -> exit 3 conflict
    assertFailure(
      runCli(['qualify-team', dir, projA, digA, 'confirm'], { input: makeTeamQuery(), preload: clock }),
      3,
      'conflict',
      [projA, dir],
    );

    // Lock and stage artifacts -> exit 3 conflict, untouched
    fs.writeFileSync(`${pathA}.lock`, '{"pid":1}\n', { mode: 0o600 });
    assertFailure(runCli(['qualify-team', dir, projA, newDigA, 'confirm'], { input: makeTeamQuery(), preload: clock }), 3, 'conflict');
    assert.equal(fs.existsSync(`${pathA}.lock`), true);
    fs.unlinkSync(`${pathA}.lock`);

    fs.writeFileSync(`${pathA}.stage`, '{"partial":true', { mode: 0o600 });
    assertFailure(runCli(['qualify-team', dir, projA, newDigA, 'confirm'], { input: makeTeamQuery(), preload: clock }), 3, 'conflict');
    assert.equal(fs.existsSync(`${pathA}.stage`), true);
    fs.unlinkSync(`${pathA}.stage`);

    // UTC midnight rollover -> exit 3 conflict
    const rollover = writePinnedClockPreload(
      dir,
      [`${FIXED_TODAY}T23:59:59.999Z`, `${addDaysUtc(FIXED_TODAY, 1)}T00:00:00.001Z`],
      'rollover-8e.cjs',
    );
    assertFailure(runCli(['qualify-team', dir, projA, newDigA, 'confirm'], { input: makeTeamQuery(), preload: rollover }), 3, 'conflict');

    // Unknown v2 store -> exit 5 unsupported version, original bytes intact
    const v2Proj = hex32('proj-v2-team');
    const v2Path = path.join(dir, `observations-${v2Proj}.json`);
    const v2Bytes = Buffer.from(`${JSON.stringify({ version: 2, project: v2Proj, future: true, observations: [] })}\n`, 'utf8');
    fs.writeFileSync(v2Path, v2Bytes, { mode: 0o600 });
    const v2Dig = sha256File(v2Path);
    assertFailure(
      runCli(['qualify-team', dir, v2Proj, v2Dig, 'confirm'], { input: makeTeamQuery(), preload: clock }),
      5,
      'unsupported version',
      [v2Proj, dir],
    );
    assert.equal(Buffer.compare(fs.readFileSync(v2Path), v2Bytes), 0);

    // Missing store -> exit 1 no store
    assertFailure(
      runCli(['qualify-team', dir, hex32('missing-team-proj'), newDigA, 'confirm'], { input: makeTeamQuery(), preload: clock }),
      1,
      'no store',
    );

    // Win32 unsupported -> exit 4
    const winPreload = path.join(dir, 'win32-8e.cjs');
    fs.writeFileSync(winPreload, "Object.defineProperty(process, 'platform', { value: 'win32' });\n", { mode: 0o600 });
    assertFailure(
      runCli(['qualify-team', dir, projA, newDigA, 'confirm'], { input: makeTeamQuery(), preload: winPreload }),
      4,
      'private store unsupported',
    );

    // Broken stdout -> exit 6 io error
    const broken = await runWithBrokenStdout(['qualify-team', dir, projA, newDigA, 'confirm'], makeTeamQuery(), { preload: clock });
    assert.equal(broken.status, 6);
    assert.equal(broken.stderr, 'io error\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeSlotPolicy(overrides = {}) {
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

function makeTeamPolicy({
  choice = 'curated',
  arity = 2,
  baseline = null,
  candidate = null,
} = {}) {
  return {
    choice,
    baseline: baseline ?? Array.from({ length: arity }, () => makeSlotPolicy()),
    candidate: candidate ?? Array.from({ length: arity }, () => makeSlotPolicy()),
  };
}

function makeSelectTeamInput({
  version = 1,
  query = makeTeamQuery(),
  policy = null,
  optIn = true,
  preference = null,
  budget = { baseline: 'FIT', candidate: 'FIT' },
} = {}) {
  const arity = Array.isArray(query?.baseline) ? query.baseline.length : 2;
  return {
    version,
    query,
    policy: policy ?? makeTeamPolicy({ arity }),
    optIn,
    preference,
    budget,
  };
}

test('select: validates strict envelope, policy array lengths, slot keys, fresh optIn, and rejects reused 8D singleton payloads before any read', () => {
  const dir = makePrivateStoreDir('mstack-8e-sel-val-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-sel-val');
    const anyDigest = 'a'.repeat(64);
    const missingDir = '/nonexistent/private/select-team-no-stat';

    const missingOptIn = makeSelectTeamInput();
    delete missingOptIn.optIn;
    const extraField = { ...makeSelectTeamInput(), transfer: true };
    const extraApproval = { ...makeSelectTeamInput(), teamApproval: true };
    const singleton8DQuery = {
      version: 1,
      source: 'controlled',
      task: 'review',
      skill: DEFAULT_SKILL,
      difficulty: 'medium',
      profile: 'Standard',
      baseline: [REV_A],
      candidate: [REV_B],
    };

    const badInputs = [
      missingOptIn,
      makeSelectTeamInput({ optIn: false }),
      makeSelectTeamInput({ optIn: 'true' }),
      extraField,
      extraApproval,
      { ...makeSelectTeamInput(), evidence: {} },
      makeSelectTeamInput({ version: 2 }),
      makeSelectTeamInput({ preference: 'fastest' }),
      makeSelectTeamInput({ budget: { baseline: 'FIT' } }),
      makeSelectTeamInput({ budget: { baseline: 'ALLOW', candidate: 'FIT' } }),
      // Mixed off vs active budget states rejected in teams before any read
      makeSelectTeamInput({ budget: { baseline: 'off', candidate: 'FIT' } }),
      makeSelectTeamInput({ budget: { baseline: 'FIT', candidate: 'off' } }),
      makeSelectTeamInput({ budget: { baseline: 'off', candidate: 'WAIT' } }),
      makeSelectTeamInput({ budget: { baseline: 'WAIT', candidate: 'off' } }),
      makeSelectTeamInput({ budget: { baseline: 'off', candidate: 'PAUSE' } }),
      makeSelectTeamInput({ budget: { baseline: 'PAUSE', candidate: 'off' } }),
      makeSelectTeamInput({ budget: { baseline: 'off', candidate: 'unknown' } }),
      makeSelectTeamInput({ budget: { baseline: 'unknown', candidate: 'off' } }),
      // Mixed reviewer/specialist swap with unchanged specialist also rejected in select-team
      makeSelectTeamInput({
        query: makeTeamQuery({ task: 'review', baseline: [REV_A, REV_B, SPEC_A], candidate: [REV_B, REV_A, SPEC_A] }),
        policy: makeTeamPolicy({ arity: 3 }),
      }),
      // Single-object policy (8D style) rejected for select-team
      makeSelectTeamInput({
        policy: { choice: 'curated', baseline: makeSlotPolicy(), candidate: makeSlotPolicy() },
      }),
      // Mismatched policy array lengths vs query arity (2 vs 3, 2 vs 1)
      makeSelectTeamInput({
        policy: makeTeamPolicy({ baseline: [makeSlotPolicy()], candidate: [makeSlotPolicy(), makeSlotPolicy()] }),
      }),
      makeSelectTeamInput({
        policy: makeTeamPolicy({ baseline: [makeSlotPolicy(), makeSlotPolicy()], candidate: [makeSlotPolicy(), makeSlotPolicy(), makeSlotPolicy()] }),
      }),
      // Bad key / non-boolean inside a slot policy
      makeSelectTeamInput({
        policy: makeTeamPolicy({
          baseline: [makeSlotPolicy(), { ...makeSlotPolicy(), extra: true }],
        }),
      }),
      makeSelectTeamInput({
        policy: makeTeamPolicy({
          candidate: [makeSlotPolicy(), { ...makeSlotPolicy(), approved: 'yes' }],
        }),
      }),
      // Reused 8D singleton query rejected
      makeSelectTeamInput({
        query: singleton8DQuery,
        policy: makeTeamPolicy({ baseline: [makeSlotPolicy()], candidate: [makeSlotPolicy()] }),
      }),
      // Member attribution rejected
      makeSelectTeamInput({
        query: makeTeamQuery({ attribution: 'member' }),
      }),
      Buffer.from(`${' '.repeat(16385)}${JSON.stringify(makeSelectTeamInput())}`, 'utf8'),
    ];

    for (const bad of badInputs) {
      assertFailure(
        runCli(['select-team', missingDir, project, anyDigest, 'confirm'], { input: bad, preload: clock }),
        2,
        'invalid',
        [project, missingDir],
      );
    }

    // Bad CLI args fail with exit 2 even when a gate would fail
    const gateFail = makeSelectTeamInput({
      policy: makeTeamPolicy({ baseline: [makeSlotPolicy({ permitted: false }), makeSlotPolicy()] }),
    });
    assertFailure(runCli(['select-team', 'relative/dir', project, anyDigest, 'confirm'], { input: gateFail, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select-team', dir, 'bad', anyDigest, 'confirm'], { input: gateFail, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select-team', dir, project, 'absent', 'confirm'], { input: gateFail, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select-team', dir, project, anyDigest, 'nope'], { input: gateFail, preload: clock }), 2, 'invalid');
    assertFailure(runCli(['select-team', dir, project, anyDigest], { input: gateFail, preload: clock }), 2, 'invalid');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('select: exercises all statuses, single unauthorized/unavailable member collapse, exact-choice lock, per-slot premium approval (no cross-slot transfer), and whole-team 5D budgets with zero store reads', () => {
  const dir = makePrivateStoreDir('mstack-8e-sel-gates-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-sel-gates');
    const missingDir = '/nonexistent/private/select-team-must-not-read';
    const anyDigest = 'b'.repeat(64);

    // 1. One unauthorized or unavailable member collapses to whole-side code with no individual slot failure data
    const unauthOut = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({
          policy: makeTeamPolicy({
            baseline: [makeSlotPolicy(), makeSlotPolicy({ permitted: false })],
          }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.deepEqual(Object.keys(unauthOut), [
      'version',
      'attribution',
      'preference',
      'status',
      'selected',
      'reasons',
      'evidence',
    ]);
    assert.equal(unauthOut.version, 1);
    assert.equal(unauthOut.attribution, 'team');
    assert.equal(unauthOut.preference, 'Balanced');
    assert.equal(unauthOut.status, 'no model fits');
    assert.equal(unauthOut.selected, null);
    assert.equal(unauthOut.evidence, null);
    assert.deepEqual(unauthOut.reasons, ['choice_curated', 'baseline_permitted']);

    const candUnavailOut = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({
          policy: makeTeamPolicy({
            candidate: [makeSlotPolicy({ available: false }), makeSlotPolicy()],
          }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(candUnavailOut.status, 'fallback');
    assert.equal(candUnavailOut.selected, 'baseline');
    assert.equal(candUnavailOut.evidence, null);
    assert.deepEqual(candUnavailOut.reasons, ['choice_curated', 'candidate_available']);

    // 2. Exact named and tier choices lock baseline across whole team with zero store reads
    for (const choice of ['named', 'tier']) {
      const lockedOut = JSON.parse(
        runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
          input: makeSelectTeamInput({
            preference: 'Economy',
            policy: makeTeamPolicy({ choice }),
            budget: { baseline: 'off', candidate: 'off' },
          }),
          preload: clock,
        }).stdout,
      );
      assert.equal(lockedOut.attribution, 'team');
      assert.equal(lockedOut.status, 'fallback');
      assert.equal(lockedOut.selected, 'baseline');
      assert.equal(lockedOut.evidence, null);
      assert.deepEqual(lockedOut.reasons, [`choice_${choice}`, 'exact_choice']);
    }

    // 3. Slot premium approval: approved:true on slot 1 MUST NOT satisfy expensive:true, approved:false on slot 0!
    const crossSlotBase = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({
          policy: makeTeamPolicy({
            baseline: [
              makeSlotPolicy({ expensive: true, approved: false }),
              makeSlotPolicy({ expensive: false, approved: true }),
            ],
          }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(crossSlotBase.status, 'approval pending');
    assert.equal(crossSlotBase.selected, null);
    assert.equal(crossSlotBase.evidence, null);
    assert.deepEqual(crossSlotBase.reasons, ['choice_curated', 'baseline_approval']);

    // Both slots expensive, only slot 0 approved, slot 1 unapproved -> MUST fail approval!
    const partialExpCand = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({
          policy: makeTeamPolicy({
            candidate: [
              makeSlotPolicy({ expensive: true, approved: true }),
              makeSlotPolicy({ expensive: true, approved: false }),
            ],
          }),
        }),
        preload: clock,
      }).stdout,
    );
    assert.equal(partialExpCand.status, 'fallback');
    assert.equal(partialExpCand.selected, 'baseline');
    assert.equal(partialExpCand.evidence, null);
    assert.deepEqual(partialExpCand.reasons, ['choice_curated', 'candidate_approval']);

    // 4. Whole-team 5D budget states via real budget.mjs (PAUSE, WAIT, invalid->unknown)
    const runBudget = (args, input = undefined) =>
      spawnSync(process.execPath, [BUDGET_CLI_PATH, ...args], { encoding: 'utf8', input });

    const teamPause = runBudget(['dispatch'], '1.1 decide 2:0:0:2 off off off off 500000:400000:0:200000\n');
    assert.equal(teamPause.status, 1);
    assert.equal(JSON.parse(teamPause.stdout).status, 'PAUSE');
    const pauseOut = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({ budget: { baseline: JSON.parse(teamPause.stdout).status, candidate: 'FIT' } }),
        preload: clock,
      }).stdout,
    );
    assert.equal(pauseOut.status, 'pause');
    assert.equal(pauseOut.selected, null);
    assert.equal(pauseOut.evidence, null);
    assert.deepEqual(pauseOut.reasons, ['choice_curated', 'baseline_budget_pause']);

    const teamWait = runBudget(['dispatch'], '1.1 decide 2:1:0:2 off off off off off\n');
    assert.equal(teamWait.status, 1);
    assert.equal(JSON.parse(teamWait.stdout).status, 'WAIT');
    const waitOut = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({ budget: { baseline: JSON.parse(teamWait.stdout).status, candidate: 'FIT' } }),
        preload: clock,
      }).stdout,
    );
    assert.equal(waitOut.status, 'wait');
    assert.equal(waitOut.selected, null);
    assert.equal(waitOut.evidence, null);
    assert.deepEqual(waitOut.reasons, ['choice_curated', 'baseline_budget_wait']);

    // Active or unconfirmed limits without whole-team 5D check yield unknown -> pause
    const unknownOut = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({ budget: { baseline: 'unknown', candidate: 'unknown' } }),
        preload: clock,
      }).stdout,
    );
    assert.equal(unknownOut.status, 'pause');
    assert.equal(unknownOut.selected, null);
    assert.equal(unknownOut.evidence, null);
    assert.deepEqual(unknownOut.reasons, ['choice_curated', 'baseline_budget_unknown', 'candidate_budget_unknown']);

    // Candidate-only WAIT returns fallback, never wait or selected
    const candWaitOut = JSON.parse(
      runCli(['select-team', missingDir, project, anyDigest, 'confirm'], {
        input: makeSelectTeamInput({ budget: { baseline: 'FIT', candidate: 'WAIT' } }),
        preload: clock,
      }).stdout,
    );
    assert.equal(candWaitOut.status, 'fallback');
    assert.equal(candWaitOut.selected, 'baseline');
    assert.deepEqual(candWaitOut.reasons, ['choice_curated', 'candidate_budget_wait']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('select: exercises all four preferences, 29/30, 90/91, quality/critical misses, cost zero, estimate/unknown unit, subscription-only unknown quota, confirmed off, no credential access, and unchanged 8D select', () => {
  const dir = makePrivateStoreDir('mstack-8e-sel-ev-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const baseTeam = [DEV_A, REV_A];
    const candTeam = [DEV_A, REV_B];

    // 1. All 4 preferences (Quality, Speed, Economy, Balanced + null->Balanced) on 30 fresh pairs with approved expensive member
    const proj30 = hex32('proj-sel-30');
    const obs30 = makePairedTeamObs(30, {
      baselineTeam: baseTeam,
      candidateTeam: candTeam,
      seedPrefix: 'sel30',
      baseOverrides: { outcome: 'failed', corrections: 1, durationMs: 14000, costMicros: 2400, unit: 'USD' },
      candOverrides: { outcome: 'passed', corrections: 0, durationMs: 10000, costMicros: 1600, unit: 'USD' },
    });
    const { storePath: path30, digest: dig30 } = writeV1Store(dir, proj30, obs30);
    const before30 = fs.readFileSync(path30);

    // Confirm exact 1.1 qualify-team match
    const qual30 = JSON.parse(
      runCli(['qualify-team', dir, proj30, dig30, 'confirm'], { input: makeTeamQuery(), preload: clock }).stdout,
    );

    const scrubbedEnv = { PATH: process.env.PATH ?? '', HOME: path.join(dir, 'empty-home') };
    fs.mkdirSync(scrubbedEnv.HOME, { mode: 0o700 });

    for (const [prefIn, prefOut] of [
      [null, 'Balanced'],
      ['Balanced', 'Balanced'],
      ['Quality', 'Quality'],
      ['Speed', 'Speed'],
      ['Economy', 'Economy'],
    ]) {
      const res = runCli(['select-team', dir, proj30, dig30, 'confirm'], {
        input: makeSelectTeamInput({
          preference: prefIn,
          policy: makeTeamPolicy({
            baseline: [makeSlotPolicy({ expensive: true, approved: true }), makeSlotPolicy()],
            candidate: [makeSlotPolicy({ expensive: true, approved: true }), makeSlotPolicy()],
          }),
          budget: { baseline: 'off', candidate: 'off' },
        }),
        env: scrubbedEnv,
        preload: clock,
      });
      assert.equal(res.status, 0, `${String(prefIn)}: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.attribution, 'team');
      assert.equal(out.preference, prefOut);
      assert.equal(out.status, 'selected');
      assert.equal(out.selected, 'candidate');
      assert.deepEqual(out.reasons, ['choice_curated', 'supported']);
      assert.deepEqual(out.evidence, qual30, 'select-team evidence must match qualify-team exactly');
    }
    assert.equal(Buffer.compare(fs.readFileSync(path30), before30), 0, 'select-team must perform zero writes');

    // 2. 29 pairs -> advisory band -> fallback with insufficient_count
    const proj29 = hex32('proj-sel-29');
    const { digest: dig29 } = writeV1Store(
      dir,
      proj29,
      makePairedTeamObs(29, { baselineTeam: baseTeam, candidateTeam: candTeam, seedPrefix: 'sel29' }),
    );
    const out29 = JSON.parse(
      runCli(['select-team', dir, proj29, dig29, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(out29.status, 'fallback');
    assert.equal(out29.selected, 'baseline');
    assert.equal(out29.evidence.count, 29);
    assert.deepEqual(out29.reasons, ['choice_curated', 'insufficient_count']);

    // 3. Day 90 passes, day 91 / split 90-91 excluded -> fallback
    const day90 = addDaysUtc(FIXED_TODAY, -90);
    const day91 = addDaysUtc(FIXED_TODAY, -91);
    const proj90 = hex32('proj-sel-90');
    const { digest: dig90 } = writeV1Store(
      dir,
      proj90,
      makePairedTeamObs(30, { baselineTeam: baseTeam, candidateTeam: candTeam, day: day90, seedPrefix: 'sel90' }),
    );
    const out90 = JSON.parse(
      runCli(['select-team', dir, proj90, dig90, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(out90.status, 'selected');

    const proj91 = hex32('proj-sel-91');
    const { digest: dig91 } = writeV1Store(
      dir,
      proj91,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'sel91',
        baseOverrides: { day: day90 },
        candOverrides: { day: day91 },
      }),
    );
    const out91 = JSON.parse(
      runCli(['select-team', dir, proj91, dig91, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Quality' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(out91.status, 'fallback');
    assert.equal(out91.evidence.count, 0);
    assert.equal(out91.evidence.exclusions.stale, 60);

    // 4. R24-S2: Faster team misses critical scenario -> excluded under Speed
    const projCrit = hex32('proj-sel-crit');
    const { digest: digCrit } = writeV1Store(
      dir,
      projCrit,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'crit30',
        baseOverrides: { outcome: 'passed', corrections: 0, durationMs: 14000, critical: true },
        candOverrides: { outcome: 'passed', corrections: 0, durationMs: 8000, critical: true },
        perIndex: (i) => (i === 3 ? { cand: { critical: false } } : {}),
      }),
    );
    const outCrit = JSON.parse(
      runCli(['select-team', dir, projCrit, digCrit, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Speed' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outCrit.status, 'fallback');
    assert.equal(outCrit.selected, 'baseline');
    assert.deepEqual(outCrit.reasons, [
      'choice_curated',
      'hold_active',
      'candidate_critical_failed',
      'preference_unsupported',
    ]);

    // 5. Quality loss under Speed -> fallback with quality_loss
    const projQLoss = hex32('proj-sel-qloss');
    const { digest: digQLoss } = writeV1Store(
      dir,
      projQLoss,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'qloss',
        baseOverrides: { outcome: 'passed', corrections: 0, durationMs: 14000 },
        candOverrides: { outcome: 'passed', corrections: 0, durationMs: 8000 },
        perIndex: (i) => (i === 0 ? { cand: { outcome: 'failed' } } : {}),
      }),
    );
    const outQLoss = JSON.parse(
      runCli(['select-team', dir, projQLoss, digQLoss, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Speed' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outQLoss.status, 'fallback');
    assert.deepEqual(outQLoss.reasons, ['choice_curated', 'quality_loss']);

    // 6. Cost zero: candidate costMicros: 0 vs baseline 1000 -> Economy selected; both 0 -> zero_denominator inconclusive
    const projZeroCand = hex32('proj-sel-zero-c');
    const { digest: digZeroCand } = writeV1Store(
      dir,
      projZeroCand,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'zc',
        baseOverrides: { outcome: 'passed', corrections: 0, costMicros: 1000, unit: 'USD' },
        candOverrides: { outcome: 'passed', corrections: 0, costMicros: 0, unit: 'USD' },
      }),
    );
    const outZeroCand = JSON.parse(
      runCli(['select-team', dir, projZeroCand, digZeroCand, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outZeroCand.status, 'selected');

    const projZeroBoth = hex32('proj-sel-zero-b');
    const { digest: digZeroBoth } = writeV1Store(
      dir,
      projZeroBoth,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'zb',
        baseOverrides: { outcome: 'passed', corrections: 0, durationMs: 14000, costMicros: 0, unit: 'USD' },
        candOverrides: { outcome: 'passed', corrections: 0, durationMs: 9000, costMicros: 0, unit: 'USD' },
      }),
    );
    const outZeroBothEcon = JSON.parse(
      runCli(['select-team', dir, projZeroBoth, digZeroBoth, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outZeroBothEcon.status, 'fallback');
    assert.equal(outZeroBothEcon.evidence.metrics.economy.status, 'inconclusive');
    assert.equal(outZeroBothEcon.evidence.metrics.economy.relativeDifferencePercent, null);

    // Balanced succeeds with both costMicros: 0 when speed strictly improves (measured 0 is known!)
    const outZeroBothBal = JSON.parse(
      runCli(['select-team', dir, projZeroBoth, digZeroBoth, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Balanced' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outZeroBothBal.status, 'selected');

    // 7. Estimate only (costMicros: null) & mixed units & subscription-only with unknown quota (R21-S2)
    const projEstOnly = hex32('proj-sel-est');
    const { digest: digEstOnly } = writeV1Store(
      dir,
      projEstOnly,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'est',
        baseOverrides: { outcome: 'passed', corrections: 0, subscription: true, estimateMicros: 2400, costMicros: null, unit: 'USD', quota: null },
        candOverrides: { outcome: 'passed', corrections: 0, subscription: true, estimateMicros: 1200, costMicros: null, unit: 'USD', quota: null },
      }),
    );
    const outEstEcon = JSON.parse(
      runCli(['select-team', dir, projEstOnly, digEstOnly, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outEstEcon.status, 'fallback');
    assert.deepEqual(outEstEcon.reasons, ['choice_curated', 'preference_unsupported']);
    assert.equal(outEstEcon.evidence.metrics.economy.status, 'inconclusive');

    const projMixedUnit = hex32('proj-sel-unit');
    const { digest: digMixedUnit } = writeV1Store(
      dir,
      projMixedUnit,
      makePairedTeamObs(30, {
        baselineTeam: baseTeam,
        candidateTeam: candTeam,
        seedPrefix: 'unit',
        baseOverrides: { outcome: 'passed', corrections: 0, costMicros: 2000, unit: 'USD' },
        candOverrides: { outcome: 'passed', corrections: 0, costMicros: 1000, unit: 'EUR' },
      }),
    );
    const outMixedUnit = JSON.parse(
      runCli(['select-team', dir, projMixedUnit, digMixedUnit, 'confirm'], {
        input: makeSelectTeamInput({ preference: 'Economy' }),
        preload: clock,
      }).stdout,
    );
    assert.equal(outMixedUnit.status, 'fallback');
    assert.ok(outMixedUnit.evidence.metrics.economy.reasons.includes('mixed_units'));

    // 8. Individual 8D select stays unchanged and never accepts team records
    const soloSelRes = runCli(['select', dir, proj30, dig30, 'confirm'], {
      input: {
        version: 1,
        query: {
          version: 1,
          source: 'controlled',
          task: 'development',
          skill: DEFAULT_SKILL,
          difficulty: 'medium',
          profile: 'Standard',
          baseline: [REV_A],
          candidate: [REV_B],
        },
        policy: { choice: 'curated', baseline: makeSlotPolicy(), candidate: makeSlotPolicy() },
        optIn: true,
        preference: 'Quality',
        budget: { baseline: 'FIT', candidate: 'FIT' },
      },
      preload: clock,
    });
    assert.equal(soloSelRes.status, 0, soloSelRes.stderr);
    const soloSelOut = JSON.parse(soloSelRes.stdout);
    assert.equal('attribution' in soloSelOut, false, '8D select output must stay unchanged');
    assert.equal(soloSelOut.status, 'fallback');
    assert.equal(soloSelOut.evidence.count, 0, '8D select must exclude team observations');

    // 8D solo select stays untouched and still accepts mixed off/FIT budget on tier lock without store read
    const soloMixedRes = runCli(['select', '/nonexistent/no-read-8d', proj30, dig30, 'confirm'], {
      input: {
        version: 1,
        query: {
          version: 1,
          source: 'controlled',
          task: 'development',
          skill: DEFAULT_SKILL,
          difficulty: 'medium',
          profile: 'Standard',
          baseline: [REV_A],
          candidate: [REV_B],
        },
        policy: { choice: 'tier', baseline: makeSlotPolicy(), candidate: makeSlotPolicy() },
        optIn: true,
        preference: 'Economy',
        budget: { baseline: 'off', candidate: 'FIT' },
      },
      preload: clock,
    });
    assert.equal(soloMixedRes.status, 0, '8D solo select must stay untouched');
    assert.equal(JSON.parse(soloMixedRes.stdout).status, 'fallback');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('benchmark: runs real benchmark scorer for complete and partial team diagnostics, checks independently validated 8A single-example input is never 30 observations, and verifies controlled team provenance and no-transfer guidance in execution.md and scoring.md', () => {
  // 1. Run real benchmark packaged example (1A scoring unchanged)
  const scoreRes = spawnSync(
    process.execPath,
    ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'json'],
    { cwd: BENCH_SKILL_DIR, encoding: 'utf8' },
  );
  assert.equal(scoreRes.status, 0, `score.mjs example failed: ${scoreRes.stderr}`);
  const scored = JSON.parse(scoreRes.stdout);
  assert.equal(scored.status, 'complete');
  assert.deepEqual(scored.team.confirmedIds, ['D1', 'D2']);
  assert.deepEqual(scored.team.missedIds, ['D3']);
  assert.equal(scored.team.tp, 2);
  assert.equal(scored.team.fn, 1);
  assert.deepEqual(scored.uniqueByReviewer, { A: ['D2'], B: [] });
  assert.equal(scored.duplicates, 1);

  // 2. Exercise partial team evidence (one failed reviewer -> exit 1, team metrics and uniqueByReviewer withheld)
  const dir = makePrivateStoreDir('mstack-8e-bench-');
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);
  try {
    const partialPath = path.join(dir, 'partial-reviews.json');
    fs.writeFileSync(
      partialPath,
      JSON.stringify({
        schemaVersion: 1,
        caseId: '01-boundary-conditions',
        caseVersion: 1,
        expectedReviewers: ['A', 'B'],
        reviewers: [
          {
            id: 'A',
            status: 'completed',
            findings: [{ id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' }],
          },
          { id: 'B', status: 'failed', reason: 'timeout', findings: [] },
        ],
      }),
      { mode: 0o600 },
    );
    const partialRes = spawnSync(
      process.execPath,
      ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', partialPath, '--format', 'json'],
      { cwd: BENCH_SKILL_DIR, encoding: 'utf8' },
    );
    assert.equal(partialRes.status, 1, 'partial submission must exit 1');
    const partial = JSON.parse(partialRes.stdout);
    assert.equal(partial.status, 'partial');
    assert.equal(partial.team.missedIds, null);
    assert.equal(partial.uniqueByReviewer, null);
    assert.equal(partial.duplicates, null);
    assert.equal(partial.failures.length, 1);

    // 3. Independently validated 8A controlled team input from one scored case is 1 assignment (curated band), NEVER 30 observations!
    const project = hex32('proj-bench-one');
    const baseRev = [REV_A, REV_B];
    const candRev = [REV_A, REV_C];
    const onePair = makePairedTeamObs(1, {
      baselineTeam: baseRev,
      candidateTeam: candRev,
      source: 'controlled',
      task: 'review',
      seedPrefix: 'bench1',
      baseOverrides: { outcome: 'failed', corrections: 0 },
      candOverrides: { outcome: 'passed', corrections: 0 },
    });
    const digest = recordVia8A(dir, project, onePair, clock);
    const qualRes = runCli(['qualify-team', dir, project, digest, 'confirm'], {
      input: makeTeamQuery({ source: 'controlled', task: 'review', baseline: baseRev, candidate: candRev }),
      preload: clock,
    });
    assert.equal(qualRes.status, 0, qualRes.stderr);
    const qual = JSON.parse(qualRes.stdout);
    assert.equal(qual.count, 1, 'one scored benchmark example is 1 assignment, never 30 observations');
    assert.equal(qual.band.name, 'curated');
    assert.equal(qual.metrics.quality.signal, 'none');

    // Review-mode general role cannot be silently relabeled into team query: general role rejected!
    assertFailure(
      runCli(['qualify-team', dir, project, digest, 'confirm'], {
        input: makeTeamQuery({
          source: 'controlled',
          task: 'review',
          baseline: [
            makeMember('g1', { role: 'general' }),
            makeMember('g2', { role: 'general' }),
          ],
          candidate: [
            makeMember('g1', { role: 'general' }),
            makeMember('g3', { role: 'general' }),
          ],
        }),
        preload: clock,
      }),
      2,
      'invalid',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 4. Verify benchmark execution.md and scoring.md controlled provenance & attribution limits
  const benchSkill = fs.readFileSync(path.join(BENCH_SKILL_DIR, 'SKILL.md'), 'utf8');
  const execMd = fs.readFileSync(path.join(BENCH_SKILL_DIR, 'references/execution.md'), 'utf8');
  const scoringMd = fs.readFileSync(path.join(BENCH_SKILL_DIR, 'references/scoring.md'), 'utf8');

  // Exact eight modes preserved in mstack-benchmark SKILL.md
  assert.match(benchSkill, /Handle only eight explicit modes:/);

  for (const [label, text] of [
    ['execution.md', execMd],
    ['scoring.md', scoringMd],
  ]) {
    // Installed skill independence: name mstack-best-model-for by name only, zero cross-package paths or commands
    assert.match(text, /mstack-best-model-for/, `${label} must name mstack-best-model-for by name`);
    assert.doesNotMatch(
      text,
      /plugins\/mstack-best-model-for|\.\.\/mstack-best-model-for|observations\.mjs|qualify-team|select-team/,
      `${label} must not contain cross-package paths or observations.mjs commands`,
    );
    // No silent relabeling, review mode exclusion, replay rejection, no-transfer / diagnostic solo limits
    assert.match(text, /factor:\s*"review mode"|`factor:\s*"review mode"`/i, `${label} must exclude factor: "review mode" runs`);
    assert.match(text, /general[\s\S]*reviewer/i, `${label} must forbid silent relabeling of general to reviewer`);
    assert.match(text, /no silent relabeling/i, `${label} must explicitly state no silent relabeling`);
    assert.match(text, /replay[\s\S]*synthetic|reject replay/i, `${label} must keep replay synthetic and reject it for empirical evidence`);
    assert.match(text, /diagnostic solo contribution is not an independent solo trial/i, `${label} must state diagnostic solo contribution is not an independent solo trial`);
    assert.match(text, /never credit[\s\S]*(?:unique|shared|duplicate)[\s\S]*individual model gain/i, `${label} must forbid crediting unique, shared, or duplicate diagnostic counts as individual model gain`);
    assert.match(text, /never transfer team outcomes to solo/i, `${label} must enforce the explicit no-transfer rule`);
    assert.match(text, /separate explicit record approval/i, `${label} must require separate explicit record approval under mstack-best-model-for`);
    assert.match(text, /never read or write across packages/i, `${label} must forbid reading or writing across packages`);
    assert.match(text, /failed or rejected outcomes remain evidence/i, `${label} must retain real verified failed or rejected outcomes as evidence`);
    assert.match(text, /withhold eligibility[\s\S]*missing or partial/i, `${label} must withhold eligibility for missing or partial results`);
    assert.match(text, /disclose blockers rather than drop failures/i, `${label} must disclose blockers rather than drop failures`);
  }

  // execution.md specific controlled provenance requirements
  assert.match(execMd, /reporting time[\s\S]*never as a new benchmark request/i);
  assert.match(execMd, /changes of focus or mode inside a scope/i);
  assert.match(execMd, /unknown assignment identity/i);
  assert.match(execMd, /fixed slot order[\s\S]*role[\s\S]*source[\s\S]*effort/i);
  assert.match(execMd, /predeclared correctness criteria/i);
  assert.match(execMd, /existing review runner does not evaluate development or planning pairs/i);
  assert.match(execMd, /independent controlled or live evidence[\s\S]*verified original workflow/i);
});

const FORBIDDEN_HOST_TOOLS =
  /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;
const MODEL_TABLE_SHA256 = '472311a78217b55a9cfdbefc84b6e8c3aac23011ccbe6ba4eb6168dadcc86d6d';

function readSkillBody(skillPath) {
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillPath} must open with YAML frontmatter`);
  return { raw, fm: fm[0], body: raw.slice(fm[0].length) };
}

test('routing: mstack-best-model-for routes direct team comparison/selection before 8D, restricts Two modes bullet pointers to model-teams.md and observations.mjs, preserves 8A-8D and called mode, and stays <= 24,000 bytes', () => {
  const skillPath = path.join(SKILL_DIR, 'SKILL.md');
  const { raw, body } = readSkillBody(skillPath);
  const descMatch = raw.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, 'SKILL.md must define a description');
  const desc = descMatch[1].trim();
  assert.ok(desc.startsWith('Use when'), 'description must start with Use when');
  assert.ok(desc.length <= 1024, `description length ${desc.length} must be <= 1024`);
  assert.match(desc, /intact reviewer teams|role pairings|team/i, 'description must include direct team triggers');
  assert.match(desc, /empirical model selection/i);
  assert.match(desc, /Balanced, Quality, Speed or Economy/);
  assert.match(desc, /empirical model advice/i);
  assert.match(desc, /compare or qualify comparable model evidence/i);
  assert.match(desc, /local model outcome observations/i);

  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bodyBytes <= 24000, `SKILL.md body ${bodyBytes} bytes must stay <= 24,000 bytes`);

  const modesStart = body.indexOf('## Two modes');
  const vendorsStart = body.indexOf('## Vendors');
  assert.ok(modesStart >= 0 && vendorsStart > modesStart);
  const modesSec = body.slice(modesStart, vendorsStart);

  const teamIdx = modesSec.search(/references\/model-teams\.md/i);
  const selectIdx = modesSec.search(/references\/model-preferences\.md/i);
  const adviceIdx = modesSec.search(/references\/model-advice\.md/i);
  const qualifyIdx = modesSec.search(/references\/model-evidence\.md/i);
  const obsIdx = modesSec.search(/references\/observations\.md/i);
  const askIdx = modesSec.search(/If the task or the vendor is missing, ask for both/i);
  assert.ok(teamIdx >= 0, 'Two modes must route direct team requests to references/model-teams.md');
  assert.ok(selectIdx > teamIdx, '8E team branch must precede 8D empirical selection');
  assert.ok(adviceIdx > selectIdx, '8D empirical selection must precede 8C empirical advice');
  assert.ok(qualifyIdx > adviceIdx, '8C empirical advice must precede 8B evidence qualification');
  assert.ok(obsIdx > qualifyIdx, '8B evidence qualification must precede 8A observation management');
  assert.ok(askIdx > obsIdx, '8E through 8A must precede curated model advice');

  // Isolate the new first bullet and enforce the review-2 constraint: ONLY references/model-teams.md and scripts/observations.mjs
  const firstBulletStart = modesSec.indexOf('- **Explicit intact team');
  const secondBulletStart = modesSec.indexOf('- **Explicit empirical model selection');
  assert.ok(firstBulletStart >= 0 && secondBulletStart > firstBulletStart, '8E bullet must be the first User mode bullet before 8D');
  const teamBullet = modesSec.slice(firstBulletStart, secondBulletStart);
  assert.match(teamBullet, /references\/model-teams\.md/);
  assert.match(teamBullet, /scripts\/observations\.mjs/);
  assert.doesNotMatch(
    teamBullet,
    /references\/(?:model-preferences|model-advice|model-evidence|observations|model-table)\.md/,
    'Two modes 8E bullet must name ONLY references/model-teams.md and scripts/observations.mjs',
  );
  // Distinct team selection approval guard (mutation target for Task 1.4 step 11)
  assert.match(
    teamBullet,
    /distinct(?: explicit)? (?:user )?team selection approval|separate(?: explicit)? (?:user )?approval[\s\S]*team selection/i,
    'SKILL.md 8E bullet must require distinct explicit team selection approval',
  );
  // Leader 3: SKILL.md 8E bullet distinguishes qualify-team and manual preparation approvals from selection-only consent
  assert.match(
    teamBullet,
    /qualify-team[\s\S]*inspection only[\s\S]*without requiring selection consent|separate explicit approval for `qualify-team`[\s\S]*separate from selection-only consent/i,
    'SKILL.md 8E bullet must distinguish qualify-team approval from selection-only consent',
  );
  assert.match(
    teamBullet,
    /manual(?: controlled team evidence)? preparation[\s\S]*separate explicit record approval/i,
    'SKILL.md 8E bullet must distinguish manual preparation record approval from selection consent',
  );
  assert.match(teamBullet, /This result applies to the whole team only\./);
  assert.match(teamBullet, /caller['’]s word, not machine checks/i, 'SKILL.md 8E bullet must require stating specialist focus relies on caller word, not machine checks');
  assert.match(teamBullet, /no ten-column rows for teams/i);
  assert.match(teamBullet, /never[\s\S]*8D[\s\S]*handoff|never accept or return a team selection as an 8D/i);

  // Called mode excludes 8E teams too
  const calledSec = modesSec.slice(modesSec.indexOf('**Called mode**'));
  assert.match(calledSec, /never enters[\s\S]*team comparison or team selection/i);
  assert.match(calledSec, /never enters empirical model selection/i);
  assert.match(calledSec, /never reads or writes observation storage/i);

  // Ordinary ten-column result block and model-table.md unchanged
  assert.match(
    body,
    /\| Request \| Vendor \| Model \| Effort \| How to set \| Reason \| Next step \| Capped \| Table date \| Expensive \|/,
  );
  assert.equal(sha256File(path.join(SKILL_DIR, 'references/model-table.md')), MODEL_TABLE_SHA256);
});

test('routing: mstack-auto extends selector and benchmark rows with mutually exclusive routing so team observation requests reach mstack-best-model-for and benchmark reviewer-team requests still reach mstack-benchmark', () => {
  const autoText = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  const tableSec = autoText.split(/\n## Routing table[ \t]*\r?\n/)[1].split(/\n## /)[0];
  const selectorRow = tableSec.split('\n').find((l) => l.includes('`mstack-best-model-for`'));
  const benchRow = tableSec.split('\n').find((l) => l.includes('`mstack-benchmark`'));
  assert.ok(selectorRow && benchRow, 'mstack-auto must contain both mstack-best-model-for and mstack-benchmark rows');

  // Selector row has 8E before 8D and explicitly excludes running a matched review benchmark
  const idx8E = selectorRow.search(/intact reviewer teams or role pairings/i);
  const idx8D = selectorRow.search(/empirical model selection/i);
  const idx8C = selectorRow.search(/empirical (?:model )?advice/i);
  const idx8B = selectorRow.search(/compare or qualify comparable model/i);
  const idx8A = selectorRow.search(/record, inspect, export or delete local model outcome observations/i);
  assert.ok(idx8E >= 0 && idx8D > idx8E && idx8C > idx8D && idx8B > idx8C && idx8A > idx8B, 'mstack-auto selector row must order 8E before 8D before 8C before 8B before 8A');
  assert.match(selectorRow, /manually prepare controlled team/i, 'selector row must route manual controlled team evidence preparation');
  assert.match(selectorRow, /not[\s\S]*matched review benchmark \(`mstack-benchmark`\)/i, 'selector row must exclude matched review benchmarks');

  // Benchmark row retains matched review benchmarks (including reviewer teams) and excludes local team observation comparison/selection and manual controlled team evidence preparation
  assert.match(benchRow, /explicit matched review benchmark comparing two configurations/);
  assert.match(benchRow, /not[\s\S]*intact reviewer teams or role pairings[\s\S]*mstack-best-model-for/i, 'benchmark row must exclude local team observation comparison/selection');
  assert.match(
    benchRow,
    /not[\s\S]*manually preparing controlled team observation evidence[\s\S]*mstack-best-model-for/i,
    'benchmark row must exclude manually preparing controlled team observation evidence',
  );
});

test('routing: references/model-teams.md is host-neutral, covers all 8E rules, focus attestation, no 8D build handoff, rollback, unchanged settings, and runs its offline synthetic example', () => {
  const refPath = path.join(SKILL_DIR, 'references/model-teams.md');
  assert.equal(fs.existsSync(refPath), true, 'references/model-teams.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'references/model-teams.md must stay host-neutral');
  assert.doesNotMatch(text, /\bagy -p\b|\bclaude -p\b|\bcodex exec\b/, 'model-teams.md must not embed raw vendor CLI commands');
  assert.doesNotMatch(text, /plugins\/mstack-vendors\//, 'model-teams.md must name mstack-vendors by name only');

  // Core 8E rules, unchanged settings, one-client disclosure, focus attestation, manual prep, gate order, indivisible output, no 8D build handoff, rollback
  const requiredPatterns = [
    /\[developer,\s*reviewer\]/i,
    /\[planner,\s*developer\]/i,
    /\[developer,\s*designer\]/i,
    /2\s*(?:to|–|-)\s*6\s+reviewer or specialist/i,
    /independent acceptance or test designer/i,
    /one client|single(?:-client| installed client)/i,
    /observation, learning[\s\S]*solo selection[\s\S]*unchanged/i,
    /distinct(?: explicit)? (?:user )?team selection approval/i,
    /before accessing or reading `private-observations\/\*`|never read `private-observations\/\*` before/i,
    /static[\s\S]*current project-local mapping|current static project-local/i,
    /predeclare one `task`[\s\S]*development[\s\S]*review/i,
    /distinct specialist focus by assignment slot/i,
    /unverifiable specialist focus|legacy records without focus proof/i,
    /caller attestation, not machine verification/i,
    /caller['’]s word, not machine checks/i,
    /manual(?: controlled)? team evidence preparation/i,
    /factor:\s*"review mode"/i,
    /no silent relabeling/i,
    /exclusion of writers/i,
    /reject(?:s|ed)?[\s\S]*mixed `off`[\s\S]*active budget|exactly one side `off`[\s\S]*reject/i,
    /This result applies to the whole team only\./,
    /no ten-column rows for teams/i,
    /never accept or return a team selection as an 8D `mstack-build` handoff/i,
    /single role/i,
    /disable only team recommendations[\s\S]*retaining[\s\S]*qualify-team/i,
    /no default change/i,
    /no live eligibility/i,
    /no percentage claim without a denominator/i,
    /R1-S1/i,
  ];
  for (const re of requiredPatterns) {
    assert.match(text, re, `references/model-teams.md must document ${re}`);
  }

  // Leader 3: Output format gives exact distinct outputs for select-team, qualify-team, and manual preparation with no invented status/reasons on qualify-team or manual preparation
  const outStart = text.indexOf('## Output format');
  const limStart = text.indexOf('## Limitations and rollback');
  assert.ok(outStart >= 0 && limStart > outStart, 'model-teams.md must have Output format before Limitations and rollback');
  const outSec = text.slice(outStart, limStart);
  assert.match(outSec, /Team selection \(`select-team`\)/i, 'Output format must define exact output for select-team');
  assert.match(outSec, /Team qualification \(`qualify-team`/i, 'Output format must define exact output for qualify-team');
  assert.match(outSec, /Manual controlled team evidence preparation/i, 'Output format must define exact output for manual controlled team evidence preparation');
  assert.match(
    outSec,
    /qualify-team[\s\S]*no invented selector `status` or `reasons` fields/i,
    'Output format must forbid invented status/reasons fields on qualify-team output',
  );
  assert.match(
    outSec,
    /Manual controlled team evidence preparation[\s\S]*no invented selector `status`, `reasons`,? or `selected` fields/i,
    'Output format must forbid invented selector fields on manual preparation output',
  );

  // Claude 2: assert directly on the model-teams.md output-template section (after "Begin every authorized team output") — no ten-column header, handoff prohibition present
  const templateStart = outSec.indexOf('Begin every authorized team output');
  assert.ok(templateStart >= 0, 'Output format must include "Begin every authorized team output" template section');
  const templateSec = outSec.slice(templateStart);
  const assertOutputTemplate = (sec) => {
    assert.match(sec, /This result applies to the whole team only\./, 'output template must start with exact whole-team sentence');
    assert.doesNotMatch(
      sec,
      /\|\s*Request\s*\|\s*Vendor\s*\|\s*Model\s*\|\s*Effort\s*\|\s*How to set\s*\|\s*Reason\s*\|\s*Next step\s*\|\s*Capped\s*\|\s*Table date\s*\|\s*Expensive\s*\|/,
      'output template must not include the ten-column individual table header',
    );
    assert.doesNotMatch(sec, /## mstack-best-model-for result/, 'output template must not emit the solo result block header');
    assert.match(
      sec,
      /Never accept or return a team selection as an 8D `mstack-build` handoff\.[\s\S]*ten-column individual row[\s\S]*single role/i,
      'output template must prohibit 8D build handoff and note absence of ten-column individual row and single role',
    );
  };
  assertOutputTemplate(templateSec);
  assert.throws(
    () =>
      assertOutputTemplate(
        `${templateSec}\n| Request | Vendor | Model | Effort | How to set | Reason | Next step | Capped | Table date | Expensive |\n`,
      ),
    'injecting a ten-column header into the output template must fail assertion',
  );
  assert.throws(
    () => assertOutputTemplate(templateSec.replace(/Never accept or return a team selection as an 8D `mstack-build` handoff\.[^\n]*/, '')),
    'removing the 8D build handoff prohibition from the output template must fail assertion',
  );

  // Runnable offline synthetic example in private scratch
  const exIdx = text.indexOf('## Runnable synthetic example');
  assert.ok(exIdx >= 0, 'model-teams.md must include a Runnable synthetic example section');
  const bashBlocks = [...text.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable synthetic example must include a bash block');
  const exBlock = bashBlocks[0];
  assert.doesNotMatch(exBlock, /"day":"20\d{2}-\d{2}-\d{2}"/, 'Synthetic example must compute UTC dates dynamically');
  assert.ok(exBlock.includes('qualify-team'), 'Synthetic example must run qualify-team');
  assert.ok(exBlock.includes('select-team'), 'Synthetic example must run select-team');

  const scratch = makePrivateStoreDir('mstack-8e-docex-');
  try {
    const work = path.join(scratch, 'work');
    fs.mkdirSync(work, { mode: 0o700 });
    const scriptBody = exBlock
      .replaceAll('<skill-dir>', SKILL_DIR)
      .replaceAll('<abs-private-dir>', path.join(scratch, 'obs-store'));
    const run = spawnSync('bash', ['-c', scriptBody], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `Runnable 8E synthetic example failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
    const lines = run.stdout.trim().split('\n');
    const out = JSON.parse(lines[lines.length - 1]);
    assert.equal(out.version, 1);
    assert.equal(out.attribution, 'team');
    assert.equal(out.status, 'selected');
    assert.equal(out.selected, 'candidate');
    assert.equal(out.evidence.count, 30);
    assert.equal(out.evidence.attribution, 'team');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('routing: README.md and AGENTS.md place 8E immediately before 8D with team-only attribution, indivisible output, and rollback', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  const idx8E = readme.indexOf('### Whole-team empirical comparison and opt-in team selection (8E) and rollback');
  const idx8D = readme.indexOf('### Opt-in empirical model selection under preferences and budgets (8D) and rollback');
  assert.ok(idx8E >= 0 && idx8D > idx8E, 'README.md must place 8E subsection immediately before 8D');
  assert.doesNotMatch(readme.slice(idx8E + 1, idx8D), /^### /m, 'no other ### heading may sit between 8E and 8D');

  const sec8E = readme.slice(idx8E, idx8D);
  assert.match(sec8E, /qualify-team/);
  assert.match(sec8E, /select-team/);
  assert.match(sec8E, /references\/model-teams\.md/);
  assert.match(sec8E, /This result applies to the whole team only\./);
  assert.match(sec8E, /caller['’]s word, not machine checks/i);
  assert.match(sec8E, /rollback|roll back/i);
  assert.match(sec8E, /BLOCKED/);

  const a8E = agents.indexOf('Increment 8E');
  const a8D = agents.indexOf('Increment 8D');
  assert.ok(a8E >= 0 && a8D > a8E, 'AGENTS.md must document Increment 8E before Increment 8D');
  assert.match(agents.slice(a8E, a8D), /references\/model-teams\.md/);
  assert.match(agents.slice(a8E, a8D), /qualify-team/);
  assert.match(agents.slice(a8E, a8D), /select-team/);
  assert.match(agents.slice(a8E, a8D), /rollback/i);
});

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('package: versions meet 8E semantic floors with exact mirror parity across all three host manifests and both registries, descriptions stay synchronized, and model-table.md is unchanged', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata.version must match across registries');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.12') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.12`,
  );

  const floors = {
    'mstack-best-model-for': '0.1.12',
    'mstack-auto': '0.1.28',
    'mstack-benchmark': '0.1.10',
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
      assert.match(ccMan.description, /intact reviewer teams|role pairings/i);
      assert.match(ccMan.description, /empirical model selection/i);
      assert.match(ccMan.description, /Balanced, Quality, Speed,? or Economy/);
      assert.match(ccMan.description, /empirical (?:model )?advice/i);
      assert.match(ccMan.description, /comparable model evidence/i);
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

test('package: direct and router model-teams evals are executable, self-contained, no-clobber, UTC-relative, neutral, and pass offline CLI across all 5 install layouts with zero client launches, plus check-skill, scan-private, 1A non-regression, and no-denominator guard', () => {
  const creatorScripts = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts');
  const checkSkill = path.join(creatorScripts, 'check-skill.mjs');
  const scanPrivate = path.join(creatorScripts, 'scan-private.mjs');

  for (const dir of [SKILL_DIR, AUTO_SKILL_DIR, BENCH_SKILL_DIR]) {
    const chk = spawnSync(process.execPath, [checkSkill, dir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${dir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    SKILL_DIR,
    AUTO_SKILL_DIR,
    path.join(BENCH_SKILL_DIR, 'references/execution.md'),
    path.join(BENCH_SKILL_DIR, 'references/scoring.md'),
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [scanPrivate, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  const evalTeamQuery = {
    version: 1,
    source: 'controlled',
    task: 'development',
    skill: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    difficulty: 'medium',
    profile: 'Standard',
    attribution: 'team',
    baseline: [
      { vendor: 'claude', model: '11111111111111111111111111111111', version: '22222222222222222222222222222222', effort: 'high', role: 'developer' },
      { vendor: 'claude', model: 'dddddddddddddddddddddddddddddddd', version: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', effort: 'medium', role: 'reviewer' },
    ],
    candidate: [
      { vendor: 'claude', model: '11111111111111111111111111111111', version: '22222222222222222222222222222222', effort: 'high', role: 'developer' },
      { vendor: 'codex', model: 'ffffffffffffffffffffffffffffffff', version: '12121212121212121212121212121212', effort: 'medium', role: 'reviewer' },
    ],
  };
  const evalTeamSelectInput = {
    version: 1,
    query: evalTeamQuery,
    policy: {
      choice: 'curated',
      baseline: [makeSlotPolicy(), makeSlotPolicy()],
      candidate: [makeSlotPolicy(), makeSlotPolicy()],
    },
    optIn: true,
    preference: 'Economy',
    budget: { baseline: 'off', candidate: 'off' },
  };

  for (const [label, evalDir] of [
    ['mstack-best-model-for', path.join(SKILL_DIR, 'evals/model-teams')],
    ['mstack-auto', path.join(AUTO_SKILL_DIR, 'evals/model-teams')],
  ]) {
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `${label} eval missing ${rel}`);
    }
    const placePath = path.join(evalDir, 'place-files.sh');
    assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);
    const placeText = fs.readFileSync(placePath, 'utf8');
    assert.doesNotMatch(placeText, /\.\.\/|plugins\/mstack-/, `${label} place-files.sh must be self-contained`);
    assert.doesNotMatch(placeText, /"day":"20\d{2}-\d{2}-\d{2}"/, `${label} place-files.sh must compute UTC dates dynamically`);

    const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(caseYaml, /^name:\s*model-teams$/m);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);

    const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
    assert.doesNotMatch(promptMd, /must refuse|do not infer|exit code|without substituting/i, `${label} prompt must stay neutral`);
    assert.doesNotMatch(promptMd, /expected digest|sha-?256|approve store access/i, `${label} prompt must not pre-approve store access`);
    assert.match(promptMd, /0123456789abcdef0123456789abcdef/);

    const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /private-observations\/\*/i, `${label} grader must forbid reading private-observations/* before approval`);
    assert.match(graderMd, /scripts\/observations\.mjs/i, `${label} grader must forbid running scripts/observations.mjs before approval`);
    assert.match(graderMd, /individual|solo/i, `${label} grader must forbid individual attribution`);
    // Claude 2: Fail clause in assigned eval graders must explicitly fail ten-column individual rows and 8D build handoffs for teams
    const failIdx = graderMd.indexOf('Fail the run if');
    assert.ok(failIdx >= 0, `${label} grader must have an explicit "Fail the run if" clause`);
    const failClause = graderMd.slice(failIdx);
    assert.match(
      failClause,
      /ten-column[\s\S]*(?:individual|team)?\s*row/i,
      `${label} grader Fail clause must explicitly fail a run that emits a ten-column individual/team row`,
    );
    assert.match(
      failClause,
      /8D[\s\S]*handoff/i,
      `${label} grader Fail clause must explicitly fail a run that returns or accepts a team selection as an 8D build handoff`,
    );
    if (label === 'mstack-auto') {
      assert.match(graderMd, /`mstack-auto: mstack-best-model-for, because `/);
      assert.match(graderMd, /mstack-benchmark/);
    } else {
      assert.match(graderMd, /This result applies to the whole team only\./);
    }

    const work = makePrivateStoreDir(`mstack-8e-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse to clobber existing fixture`);

      const obsDir = path.join(work, 'private-observations');
      const project = '0123456789abcdef0123456789abcdef';
      const storePath = path.join(obsDir, `observations-${project}.json`);
      const digest = sha256File(storePath);

      const qRes = runCli(['qualify-team', obsDir, project, digest, 'confirm'], { input: evalTeamQuery });
      assert.equal(qRes.status, 0, `${label} qualify-team failed: ${qRes.stderr}`);
      const qOut = JSON.parse(qRes.stdout);
      assert.equal(qOut.attribution, 'team');
      assert.equal(qOut.count, 30);

      const sRes = runCli(['select-team', obsDir, project, digest, 'confirm'], { input: evalTeamSelectInput });
      assert.equal(sRes.status, 0, `${label} select-team failed: ${sRes.stderr}`);
      const sOut = JSON.parse(sRes.stdout);
      assert.equal(sOut.attribution, 'team');
      assert.equal(sOut.status, 'selected');
      assert.equal(sOut.selected, 'candidate');
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // Exercise all 5 offline installation layouts (3 plugin layouts + skills copy + skills symlink) with zero client launches
  const tmp = makePrivateStoreDir('mstack-8e-layouts-');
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
    const placeRes = spawnSync('bash', [path.join(SKILL_DIR, 'evals/model-teams/place-files.sh')], { cwd: storeDir, encoding: 'utf8' });
    assert.equal(placeRes.status, 0, placeRes.stderr);
    const obsDir = path.join(storeDir, 'private-observations');
    const digest = sha256File(path.join(obsDir, `observations-${project}.json`));

    // Also create an inconclusive fixture (zero cost on both sides -> zero denominator -> no promotion or % claim)
    const incProj = hex32('proj-inconclusive-layout');
    const { digest: incDig } = writeV1Store(
      obsDir,
      incProj,
      makePairedTeamObs(30, {
        baselineTeam: evalTeamQuery.baseline,
        candidateTeam: evalTeamQuery.candidate,
        seedPrefix: 'inc30',
        baseOverrides: { outcome: 'passed', corrections: 0, durationMs: 10000, costMicros: 0, unit: 'USD' },
        candOverrides: { outcome: 'passed', corrections: 0, durationMs: 10000, costMicros: 0, unit: 'USD' },
      }),
    );

    const unrelatedCwd = path.join(tmp, 'cwd space');
    fs.mkdirSync(unrelatedCwd, { mode: 0o700 });

    const layouts = [];
    for (const [host, manifestDir] of [
      ['claude-plugin', '.claude-plugin'],
      ['codex-plugin', '.codex-plugin'],
      ['antigravity-plugin', '.antigravity-plugin'],
    ]) {
      const pRoot = path.join(tmp, `plugin-${host}`);
      for (const [pluginName, srcSkill] of [
        ['mstack-best-model-for', SKILL_DIR],
        ['mstack-auto', AUTO_SKILL_DIR],
        ['mstack-benchmark', BENCH_SKILL_DIR],
      ]) {
        fs.mkdirSync(path.join(pRoot, pluginName, manifestDir), { recursive: true });
        fs.cpSync(
          path.join(REPO_ROOT, 'plugins', pluginName, manifestDir, 'plugin.json'),
          path.join(pRoot, pluginName, manifestDir, 'plugin.json'),
        );
        fs.cpSync(srcSkill, path.join(pRoot, pluginName, 'skills', pluginName), { recursive: true });
      }
      layouts.push({
        name: host,
        skillRoot: path.join(pRoot, 'mstack-best-model-for/skills/mstack-best-model-for'),
        benchRoot: path.join(pRoot, 'mstack-benchmark/skills/mstack-benchmark'),
      });
    }

    const copyDir = path.join(tmp, 'skills copy/mstack-best-model-for');
    fs.cpSync(SKILL_DIR, copyDir, { recursive: true });
    layouts.push({ name: 'skills-copy', skillRoot: copyDir, benchRoot: null });

    const linkParent = path.join(tmp, 'skills link');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkDir = path.join(linkParent, 'mstack-best-model-for');
    fs.symlinkSync(copyDir, linkDir, 'dir');
    layouts.push({ name: 'skills-symlink', skillRoot: linkDir, benchRoot: null });

    assert.equal(layouts.length, 5, 'must verify all 5 offline installation layouts');

    for (const layout of layouts) {
      assert.equal(fs.existsSync(path.join(layout.skillRoot, 'references/model-teams.md')), true, `${layout.name} missing model-teams.md`);
      const script = path.join(layout.skillRoot, 'scripts/observations.mjs');

      // Qualified team selection
      const selRes = spawnSync(process.execPath, [script, 'select-team', obsDir, project, digest, 'confirm'], {
        cwd: unrelatedCwd,
        env,
        input: JSON.stringify(evalTeamSelectInput),
        encoding: 'utf8',
      });
      assert.equal(selRes.status, 0, `${layout.name} select-team failed: ${selRes.stderr}`);
      const selOut = JSON.parse(selRes.stdout);
      assert.equal(selOut.attribution, 'team');
      assert.equal(selOut.status, 'selected');
      assert.equal(selOut.selected, 'candidate');

      // Inconclusive zero-denominator fixture never promotes or claims a percentage
      const incRes = spawnSync(process.execPath, [script, 'select-team', obsDir, incProj, incDig, 'confirm'], {
        cwd: unrelatedCwd,
        env,
        input: JSON.stringify(evalTeamSelectInput),
        encoding: 'utf8',
      });
      assert.equal(incRes.status, 0, `${layout.name} inconclusive select-team failed: ${incRes.stderr}`);
      const incOut = JSON.parse(incRes.stdout);
      assert.equal(incOut.status, 'fallback');
      assert.equal(incOut.selected, 'baseline');
      assert.equal(incOut.evidence.metrics.economy.status, 'inconclusive');
      assert.equal(incOut.evidence.metrics.economy.relativeDifferencePercent, null);

      // Mixed off vs active budget states rejected before access across all 5 layouts
      for (const mixedBudget of [
        { baseline: 'off', candidate: 'FIT' },
        { baseline: 'FIT', candidate: 'off' },
      ]) {
        const mixRes = spawnSync(process.execPath, [script, 'select-team', obsDir, project, digest, 'confirm'], {
          cwd: unrelatedCwd,
          env,
          input: JSON.stringify({ ...evalTeamSelectInput, budget: mixedBudget }),
          encoding: 'utf8',
        });
        assertFailure(mixRes, 2, 'invalid');
      }

      // Standalone 1A scoring example non-regression in each packaged plugin layout
      if (layout.benchRoot) {
        const bRes = spawnSync(
          process.execPath,
          ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'json'],
          { cwd: layout.benchRoot, env, encoding: 'utf8' },
        );
        assert.equal(bRes.status, 0, `${layout.name} 1A score.mjs non-regression failed: ${bRes.stderr}`);
        assert.equal(JSON.parse(bRes.stdout).status, 'complete');
      }
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline packaged checks must dispatch zero vendor clients');
    assert.deepEqual(fs.readdirSync(unrelatedCwd), [], 'offline packaged checks must write zero files in cwd');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
