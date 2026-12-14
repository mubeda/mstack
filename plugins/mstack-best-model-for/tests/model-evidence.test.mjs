import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

function hex32(seed) {
  return crypto.createHash('sha256').update(`mstack-8b-${seed}`, 'utf8').digest('hex').slice(0, 32);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makePrivateStoreDir(prefix = 'mstack-8b-store-') {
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

function makeMatchedAssignments(count, { trialsPerAssignment = 1, day = addDaysUtc(FIXED_TODAY, -5), seedPrefix = 'a' } = {}) {
  const obs = [];
  for (let i = 0; i < count; i += 1) {
    const assignment = hex32(`${seedPrefix}-assign-${i}`);
    for (let t = 0; t < trialsPerAssignment; t += 1) {
      const trial = hex32(`${seedPrefix}-trial-${i}-${t}`);
      obs.push(
        makeObs({
          id: hex32(`${seedPrefix}-b-${i}-${t}`),
          day,
          assignment,
          trial,
          team: [{ ...BASE_MEMBER }],
        }),
      );
      obs.push(
        makeObs({
          id: hex32(`${seedPrefix}-c-${i}-${t}`),
          day,
          assignment,
          trial,
          team: [{ ...CAND_MEMBER }],
        }),
      );
    }
  }
  return obs;
}

test('match: enforces exact evidence band boundaries at 0, 9, 10, 29, 30, 99, and 100 independent assignments without inflating count by repetitions', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const cases = [
      { count: 0, expectedBand: 'curated', minCount: 0, maxCount: 9 },
      { count: 9, expectedBand: 'curated', minCount: 0, maxCount: 9 },
      { count: 10, expectedBand: 'advisory', minCount: 10, maxCount: 29 },
      { count: 29, expectedBand: 'advisory', minCount: 10, maxCount: 29 },
      { count: 30, expectedBand: 'qualified', minCount: 30, maxCount: 99 },
      { count: 99, expectedBand: 'qualified', minCount: 30, maxCount: 99 },
      { count: 100, expectedBand: 'fine', minCount: 100, maxCount: null },
    ];

    for (const c of cases) {
      const project = hex32(`proj-band-${c.count}`);
      const obs = makeMatchedAssignments(c.count, { seedPrefix: `band-${c.count}` });
      const { storePath, digest } = writeV1Store(dir, project, obs);
      const beforeBytes = fs.readFileSync(storePath);

      const res = runCli(['qualify', dir, project, digest, 'confirm'], {
        input: makeQuery(),
        preload: clock,
      });
      assert.equal(res.status, 0, `band count ${c.count} failed: ${res.stderr}`);
      assert.equal(res.stderr, '');
      const out = JSON.parse(res.stdout);

      assert.deepEqual(Object.keys(out), [
        'version',
        'project',
        'digest',
        'asOf',
        'query',
        'count',
        'band',
        'exclusions',
        'pairs',
        'holds',
        'metrics',
      ]);
      assert.equal(out.version, 1);
      assert.equal(out.project, project);
      assert.equal(out.digest, digest);
      assert.equal(out.asOf, FIXED_TODAY);
      assert.equal(out.count, c.count);
      assert.equal(out.pairs.length, c.count);
      assert.equal(out.band.name, c.expectedBand);
      assert.equal(out.band.minCount, c.minCount);
      assert.equal(out.band.maxCount, c.maxCount);
      assert.equal(typeof out.band.explanation, 'string');
      assert.ok(out.band.explanation.length > 0);
      assert.deepEqual(out.holds, []);
      assert.equal(out.exclusions.total, 0);
      assert.equal(Buffer.compare(fs.readFileSync(storePath), beforeBytes), 0, 'qualify must not mutate store');
    }

    // 5 independent assignments x 3 repeated trials each = count 5 (curated), NOT 15!
    // Also reuse the same trial IDs across distinct assignments; never join across assignments.
    const repProj = hex32('proj-repeats');
    const sharedTrial1 = hex32('shared-trial-1');
    const sharedTrial2 = hex32('shared-trial-2');
    const sharedTrial3 = hex32('shared-trial-3');
    const repObs = [];
    for (let i = 0; i < 5; i += 1) {
      const assignment = hex32(`rep-assign-${i}`);
      for (const trial of [sharedTrial3, sharedTrial1, sharedTrial2]) {
        repObs.push(
          makeObs({
            id: hex32(`rep-b-${i}-${trial}`),
            assignment,
            trial,
            team: [{ ...BASE_MEMBER }],
            outcome: i === 0 ? 'failed' : 'passed',
          }),
        );
        repObs.push(
          makeObs({
            id: hex32(`rep-c-${i}-${trial}`),
            assignment,
            trial,
            team: [{ ...CAND_MEMBER }],
            outcome: i === 1 ? 'rejected' : 'passed',
          }),
        );
      }
    }
    const { digest: repDigest } = writeV1Store(dir, repProj, repObs);
    const repRes = runCli(['qualify', dir, repProj, repDigest, 'confirm'], {
      input: makeQuery(),
      preload: clock,
    });
    assert.equal(repRes.status, 0, repRes.stderr);
    const repOut = JSON.parse(repRes.stdout);
    assert.equal(repOut.count, 5, 'repeated trials must collapse to 1 count per independent assignment');
    assert.equal(repOut.band.name, 'curated');
    assert.deepEqual(repOut.holds, [], 'known failed/rejected outcomes stay in results without creating a coverage hold');

    // Verify deterministic sorting and exact approved disclosure key sets of assignments and trials inside pairs
    const assignIds = repOut.pairs.map((p) => p.assignment);
    assert.deepEqual(assignIds, [...assignIds].sort());
    for (const pair of repOut.pairs) {
      assert.deepEqual(Object.keys(pair), ['assignment', 'trials'], 'pair entry must expose exact keys {assignment, trials}');
      const trialIds = pair.trials.map((t) => t.trial);
      assert.equal(trialIds.length, 3);
      assert.deepEqual(trialIds, [...trialIds].sort());
      for (const t of pair.trials) {
        assert.deepEqual(
          Object.keys(t),
          ['trial', 'baselineId', 'candidateId'],
          'trial entry must expose exact keys {trial, baselineId, candidateId} with no record day fields',
        );
        assert.match(t.baselineId, /^[0-9a-f]{32}$/);
        assert.match(t.candidateId, /^[0-9a-f]{32}$/);
        assert.notEqual(t.baselineId, t.candidateId);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: enforces 0..90 day freshness boundary, excludes 91-day and split-age 90/91 pairs together without carrying expired statuses or holds, and rejects UTC midnight rollover', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T23:59:59.000Z`);

  try {
    const project = hex32('proj-freshness');
    const day0 = FIXED_TODAY;
    const day90 = addDaysUtc(FIXED_TODAY, -90);
    const day91 = addDaysUtc(FIXED_TODAY, -91);

    const aFresh0 = hex32('assign-age-0');
    const aFresh90 = hex32('assign-age-90');
    const aStale91 = hex32('assign-age-91');
    const aSplit9091 = hex32('assign-split-90-91');
    const aUnmatchedStale = hex32('assign-unmatched-stale');

    const stale91BId = hex32('obs-stale-91-b');
    const stale91CId = hex32('obs-stale-91-c');
    const split90BId = hex32('obs-split-90-b');
    const split91CId = hex32('obs-split-91-c');
    const unmatchedStaleId = hex32('obs-unmatched-stale-91');

    const observations = [
      // Age 0 (included)
      makeObs({ id: hex32('obs-0-b'), day: day0, assignment: aFresh0, trial: hex32('t-0'), team: [{ ...BASE_MEMBER }] }),
      makeObs({ id: hex32('obs-0-c'), day: day0, assignment: aFresh0, trial: hex32('t-0'), team: [{ ...CAND_MEMBER }] }),
      // Age 90 (included)
      makeObs({ id: hex32('obs-90-b'), day: day90, assignment: aFresh90, trial: hex32('t-90'), team: [{ ...BASE_MEMBER }] }),
      makeObs({ id: hex32('obs-90-c'), day: day90, assignment: aFresh90, trial: hex32('t-90'), team: [{ ...CAND_MEMBER }] }),
      // Age 91 both sides (excluded as stale; mandatory:false/critical:null/blocked must NOT carry forward)
      makeObs({
        id: stale91BId,
        day: day91,
        assignment: aStale91,
        trial: hex32('t-91'),
        team: [{ ...BASE_MEMBER }],
        outcome: 'blocked',
        mandatory: false,
        critical: null,
      }),
      makeObs({
        id: stale91CId,
        day: day91,
        assignment: aStale91,
        trial: hex32('t-91'),
        team: [{ ...CAND_MEMBER }],
        outcome: 'passed',
        mandatory: null,
        critical: false,
      }),
      // Split-age 90/91 pair on same (source, assignment, trial): BOTH excluded together as stale, NO hold solely for age,
      // and expired status (mandatory:false, blocked on the 90-day side of the expired pair) must NOT carry forward!
      makeObs({
        id: split90BId,
        day: day90,
        assignment: aSplit9091,
        trial: hex32('t-split'),
        team: [{ ...BASE_MEMBER }],
        outcome: 'blocked',
        mandatory: false,
        critical: false,
      }),
      makeObs({
        id: split91CId,
        day: day91,
        assignment: aSplit9091,
        trial: hex32('t-split'),
        team: [{ ...CAND_MEMBER }],
        outcome: 'passed',
        mandatory: null,
        critical: null,
      }),
      // Also a clean fresh trial on aSplit9091 stays eligible because the expired 90/91 pair carries no status forward
      makeObs({
        id: hex32('obs-split-clean-b'),
        day: day0,
        assignment: aSplit9091,
        trial: hex32('t-split-clean'),
        team: [{ ...BASE_MEMBER }],
      }),
      makeObs({
        id: hex32('obs-split-clean-c'),
        day: day0,
        assignment: aSplit9091,
        trial: hex32('t-split-clean'),
        team: [{ ...CAND_MEMBER }],
      }),
      // Unmatched stale 91-day record: excluded as stale, NO incomplete hold
      makeObs({
        id: unmatchedStaleId,
        day: day91,
        assignment: aUnmatchedStale,
        trial: hex32('t-ustale'),
        team: [{ ...BASE_MEMBER }],
        mandatory: false,
        critical: false,
      }),
    ];

    const { digest } = writeV1Store(dir, project, observations);
    const res = runCli(['qualify', dir, project, digest, 'confirm'], {
      input: makeQuery(),
      preload: clock,
    });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);

    assert.equal(out.count, 3, 'age 0, age 90, and clean fresh trial on split-age assignment must be counted; age 91 excluded');
    assert.deepEqual(out.holds, [], 'expired and split-age 90/91 pairs must trigger no holds and carry no status forward');
    assert.equal(out.exclusions.stale, 5, '2 (both-91) + 2 (split 90/91) + 1 (unmatched 91) = 5 stale exclusions');
    assert.equal(out.exclusions.total, 5);

    // Excluded observation IDs must NEVER appear anywhere in stdout
    for (const forbiddenId of [stale91BId, stale91CId, split90BId, split91CId, unmatchedStaleId, aStale91, aUnmatchedStale]) {
      assert.equal(res.stdout.includes(forbiddenId), false, `excluded ID ${forbiddenId} must not appear in stdout`);
    }

    // UTC midnight rollover between start capture and pre-return recheck -> exit 3 conflict with no disclosure
    const rolloverClock = writePinnedClockPreload(
      dir,
      [`${FIXED_TODAY}T23:59:59.999Z`, `${addDaysUtc(FIXED_TODAY, 1)}T00:00:00.001Z`],
      'rollover-preload.cjs',
    );
    const rollRes = runCli(['qualify', dir, project, digest, 'confirm'], {
      input: makeQuery(),
      preload: rolloverClock,
    });
    assertFailure(rollRes, 3, 'conflict', [project, dir, FIXED_TODAY]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: aggregates exclusions by reason without leaking IDs for skill revision, model version, team, effort, role, source, and context', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-exclusions');
    const excludedIds = [];
    const addExcl = (obs) => {
      excludedIds.push(obs.id);
      return obs;
    };

    const observations = [
      // 1 eligible matched pair
      makeObs({ id: hex32('ok-b'), assignment: hex32('ok-a'), trial: hex32('ok-t'), team: [{ ...BASE_MEMBER }] }),
      makeObs({ id: hex32('ok-c'), assignment: hex32('ok-a'), trial: hex32('ok-t'), team: [{ ...CAND_MEMBER }] }),

      // Excluded: different source (live vs controlled)
      addExcl(makeObs({ id: hex32('ex-src'), source: 'live', assignment: hex32('a-src'), trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] })),
      // Excluded: different context (task, difficulty, profile)
      addExcl(makeObs({ id: hex32('ex-task'), task: 'diagnosis', assignment: hex32('a-ctx1'), trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] })),
      addExcl(makeObs({ id: hex32('ex-diff'), difficulty: 'high', assignment: hex32('a-ctx2'), trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] })),
      addExcl(makeObs({ id: hex32('ex-prof'), profile: 'Rigorous', assignment: hex32('a-ctx3'), trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] })),
      // Excluded: changed skill revision (R22-S2)
      addExcl(makeObs({ id: hex32('ex-skill'), skill: hex32('old-skill-rev'), assignment: hex32('a-sk'), trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] })),
      // Excluded: changed model version (R22-S2)
      addExcl(makeObs({
        id: hex32('ex-ver'),
        assignment: hex32('a-ver'),
        trial: hex32('t-1'),
        team: [{ ...BASE_MEMBER, version: hex32('old-base-ver') }],
      })),
      // Excluded: different effort (R21-S1)
      addExcl(makeObs({
        id: hex32('ex-eff'),
        assignment: hex32('a-eff'),
        trial: hex32('t-1'),
        team: [{ ...BASE_MEMBER, effort: 'high' }],
      })),
      // Excluded: different role (R21-S1)
      addExcl(makeObs({
        id: hex32('ex-role'),
        assignment: hex32('a-role'),
        trial: hex32('t-1'),
        team: [{ ...BASE_MEMBER, role: 'specialist' }],
      })),
      // Excluded: multi-member team (R21-S1: pair gain never credited to individual)
      addExcl(makeObs({
        id: hex32('ex-team-multi'),
        assignment: hex32('a-team1'),
        trial: hex32('t-1'),
        team: [{ ...BASE_MEMBER }, { ...CAND_MEMBER }],
      })),
      // Excluded: unrelated solo model/vendor
      addExcl(makeObs({
        id: hex32('ex-team-other'),
        assignment: hex32('a-team2'),
        trial: hex32('t-1'),
        team: [{ vendor: 'antigravity', model: hex32('other-m'), version: hex32('other-v'), effort: 'medium', role: 'reviewer' }],
      })),
    ];

    const { digest } = writeV1Store(dir, project, observations);
    const res = runCli(['qualify', dir, project, digest, 'confirm'], {
      input: makeQuery(),
      preload: clock,
    });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);

    assert.equal(out.count, 1);
    assert.deepEqual(out.holds, []);
    assert.deepEqual(out.exclusions, {
      total: 10,
      source: 1,
      context: 3,
      skillRevision: 1,
      team: 2,
      role: 1,
      modelVersion: 1,
      effort: 1,
      stale: 0,
      unmatched: 0,
      blocked: 0,
      incompleteAssignment: 0,
    });

    for (const id of excludedIds) {
      assert.equal(res.stdout.includes(id), false, `excluded obs id ${id} must not leak`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: excludes whole assignment on unmatched fresh trial or blocked outcome, applies global mandatory/critical holds, and handles selective delete while leaving another project intact', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Whole assignment exclusion on blocked outcome + unmatched fresh trial + mandatory/critical holds
    const projHolds = hex32('proj-holds');
    const aGood = hex32('a-good');
    const aBlocked = hex32('a-blocked');
    const aUnmatched = hex32('a-unmatched');

    const blockedPartnerB = hex32('blk-clean-b');
    const blockedPartnerC = hex32('blk-clean-c');
    const unmatchedPartnerB = hex32('unm-clean-b');
    const unmatchedPartnerC = hex32('unm-clean-c');

    const holdObs = [
      // Clean assignment with mandatory:null on baseline and critical:false on candidate -> stays in pairs, sets holds
      makeObs({
        id: hex32('good-b'),
        assignment: aGood,
        trial: hex32('t-1'),
        team: [{ ...BASE_MEMBER }],
        mandatory: null,
        critical: true,
      }),
      makeObs({
        id: hex32('good-c'),
        assignment: aGood,
        trial: hex32('t-1'),
        team: [{ ...CAND_MEMBER }],
        mandatory: true,
        critical: false,
      }),
      // Assignment with one clean trial AND one blocked trial -> WHOLE assignment excluded + incomplete_coverage hold
      makeObs({ id: blockedPartnerB, assignment: aBlocked, trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] }),
      makeObs({ id: blockedPartnerC, assignment: aBlocked, trial: hex32('t-1'), team: [{ ...CAND_MEMBER }] }),
      makeObs({ id: hex32('blk-2-b'), assignment: aBlocked, trial: hex32('t-2'), team: [{ ...BASE_MEMBER }], outcome: 'blocked' }),
      makeObs({ id: hex32('blk-2-c'), assignment: aBlocked, trial: hex32('t-2'), team: [{ ...CAND_MEMBER }], outcome: 'passed' }),
      // Assignment with one clean trial AND one unmatched fresh trial (whose mandatory:false and critical:null also trigger holds!)
      makeObs({ id: unmatchedPartnerB, assignment: aUnmatched, trial: hex32('t-1'), team: [{ ...BASE_MEMBER }] }),
      makeObs({ id: unmatchedPartnerC, assignment: aUnmatched, trial: hex32('t-1'), team: [{ ...CAND_MEMBER }] }),
      makeObs({
        id: hex32('unm-2-b'),
        assignment: aUnmatched,
        trial: hex32('t-2'),
        team: [{ ...BASE_MEMBER }],
        mandatory: false,
        critical: null,
      }),
    ];

    const { digest: holdDigest } = writeV1Store(dir, projHolds, holdObs);
    const holdRes = runCli(['qualify', dir, projHolds, holdDigest, 'confirm'], {
      input: makeQuery(),
      preload: clock,
    });
    assert.equal(holdRes.status, 0, holdRes.stderr);
    const holdOut = JSON.parse(holdRes.stdout);

    assert.equal(holdOut.count, 1, 'only aGood remains as complete assignment; blocked and unmatched assignments excluded whole');
    assert.equal(holdOut.band.name, 'curated');
    assert.deepEqual(
      holdOut.holds.map((h) => h.code),
      [
        'critical_failed',
        'critical_unverified',
        'incomplete_coverage',
        'mandatory_failed',
        'mandatory_unverified',
      ],
    );
    assert.equal(holdOut.exclusions.blocked, 2);
    assert.equal(holdOut.exclusions.unmatched, 1);
    assert.equal(holdOut.exclusions.incompleteAssignment, 4);
    assert.equal(holdOut.exclusions.total, 7);
    for (const hidden of [aBlocked, aUnmatched, blockedPartnerB, blockedPartnerC, unmatchedPartnerB, unmatchedPartnerC]) {
      assert.equal(holdRes.stdout.includes(hidden), false, `excluded assignment/id ${hidden} must not appear in stdout`);
    }

    // 2. Selective delete then qualify (R3-S1) + unrelated project intact byte-for-byte
    const projA = hex32('proj-del-a');
    const projB = hex32('proj-del-b');
    const delObsA = makeMatchedAssignments(10, { seedPrefix: 'delA' });
    const delObsB = makeMatchedAssignments(2, { seedPrefix: 'delB' });
    const { storePath: pathA, digest: digA } = writeV1Store(dir, projA, delObsA);
    const { storePath: pathB } = writeV1Store(dir, projB, delObsB);
    const rawB = fs.readFileSync(pathB);

    // Before delete: 10 complete assignments, advisory band, zero holds
    const beforeQ = JSON.parse(
      runCli(['qualify', dir, projA, digA, 'confirm'], { input: makeQuery(), preload: clock }).stdout,
    );
    assert.equal(beforeQ.count, 10);
    assert.equal(beforeQ.band.name, 'advisory');
    assert.deepEqual(beforeQ.holds, []);

    // Delete one baseline observation of assignment 0 via 8A delete
    const deletedId = delObsA[0].id;
    const delRes = runCli(['delete', dir, projA, digA, deletedId, 'confirm'], { preload: clock });
    assert.equal(delRes.status, 0, delRes.stderr);
    const newDigA = JSON.parse(delRes.stdout).digest;
    assert.equal(newDigA, sha256File(pathA));

    // Old digest now conflicts (exit 3)
    assertFailure(
      runCli(['qualify', dir, projA, digA, 'confirm'], { input: makeQuery(), preload: clock }),
      3,
      'conflict',
      [projA, dir],
    );

    // New digest: 9 complete assignments (curated), surviving unmatched fresh partner triggers incomplete_coverage hold
    const afterRes = runCli(['qualify', dir, projA, newDigA, 'confirm'], { input: makeQuery(), preload: clock });
    assert.equal(afterRes.status, 0, afterRes.stderr);
    const afterOut = JSON.parse(afterRes.stdout);
    assert.equal(afterOut.count, 9);
    assert.equal(afterOut.band.name, 'curated');
    assert.deepEqual(afterOut.holds.map((h) => h.code), ['incomplete_coverage']);
    assert.equal(afterOut.exclusions.unmatched, 1);
    assert.equal(afterRes.stdout.includes(deletedId), false);
    assert.equal(afterRes.stdout.includes(delObsA[1].id), false, 'surviving unmatched partner ID must not leak');
    assert.equal(Buffer.compare(fs.readFileSync(pathB), rawB), 0, 'unrelated project file must remain byte-for-byte intact');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('match: enforces strict input validation, missing store, lock/stage conflicts, win32 refusal, and unknown v2 fail-closed without altering bytes', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    const project = hex32('proj-guards');
    const obs = makeMatchedAssignments(1, { seedPrefix: 'guard' });
    const { storePath, digest } = writeV1Store(dir, project, obs);

    // Missing store -> exit 1
    assertFailure(
      runCli(['qualify', dir, hex32('missing-proj'), digest, 'confirm'], { input: makeQuery(), preload: clock }),
      1,
      'no store',
    );

    // Invalid CLI args & malformed queries -> exit 2
    assertFailure(runCli(['qualify', dir, project, 'absent', 'confirm'], { input: makeQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify', dir, project, digest, 'yes'], { input: makeQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify', dir, project, digest], { input: makeQuery(), preload: clock }), 2, 'invalid');
    assertFailure(runCli(['qualify', dir, project, digest.toUpperCase(), 'confirm'], { input: makeQuery(), preload: clock }), 2, 'invalid');

    const badQueries = [
      { ...makeQuery(), version: 2 },
      { ...makeQuery(), extra: true },
      { ...makeQuery(), baseline: [{ ...BASE_MEMBER }, { ...CAND_MEMBER }] },
      { ...makeQuery(), baseline: [] },
      { ...makeQuery(), candidate: [{ ...BASE_MEMBER }] }, // not distinct
      { ...makeQuery(), candidate: [{ ...CAND_MEMBER, role: 'developer' }] }, // different role
      { ...makeQuery(), source: 'replay' },
      { ...makeQuery(), task: 'deploy' },
      { ...makeQuery(), skill: 'not-hex' },
      { ...makeQuery(), difficulty: 'extreme' },
      { ...makeQuery(), profile: 'Custom' },
      `{"version":1,"version":1}`,
      Buffer.from(`${' '.repeat(16385)}${JSON.stringify(makeQuery())}`, 'utf8'),
    ];
    for (const q of badQueries) {
      assertFailure(runCli(['qualify', dir, project, digest, 'confirm'], { input: q, preload: clock }), 2, 'invalid');
    }

    // Stale digest -> exit 3
    assertFailure(
      runCli(['qualify', dir, project, '0'.repeat(64), 'confirm'], { input: makeQuery(), preload: clock }),
      3,
      'conflict',
    );

    // Lock and stage conflicts -> exit 3, leaving artifacts intact
    const lockPath = `${storePath}.lock`;
    const stagePath = `${storePath}.stage`;
    fs.writeFileSync(lockPath, '{"pid":1}\n', { mode: 0o600 });
    assertFailure(runCli(['qualify', dir, project, digest, 'confirm'], { input: makeQuery(), preload: clock }), 3, 'conflict');
    assert.equal(fs.existsSync(lockPath), true);
    fs.unlinkSync(lockPath);

    fs.writeFileSync(stagePath, '{"partial":true', { mode: 0o600 });
    assertFailure(runCli(['qualify', dir, project, digest, 'confirm'], { input: makeQuery(), preload: clock }), 3, 'conflict');
    assert.equal(fs.existsSync(stagePath), true);
    fs.unlinkSync(stagePath);

    // Unknown v2 store -> exit 5 and leaves bytes intact
    const v2Proj = hex32('proj-v2');
    const v2Path = path.join(dir, `observations-${v2Proj}.json`);
    const v2Bytes = Buffer.from(JSON.stringify({ version: 2, project: v2Proj, futureField: 42, observations: [] }) + '\n', 'utf8');
    fs.writeFileSync(v2Path, v2Bytes, { mode: 0o600 });
    const v2Digest = sha256File(v2Path);
    assertFailure(
      runCli(['qualify', dir, v2Proj, v2Digest, 'confirm'], { input: makeQuery(), preload: clock }),
      5,
      'unsupported version',
      [v2Proj, dir],
    );
    assert.equal(Buffer.compare(fs.readFileSync(v2Path), v2Bytes), 0, 'unknown v2 store must stay byte-identical');

    // Unsupported platform (win32) -> exit 4
    const winPreload = path.join(dir, 'win32-preload.cjs');
    fs.writeFileSync(winPreload, "Object.defineProperty(process, 'platform', { value: 'win32' });\n", { mode: 0o600 });
    assertFailure(
      runCli(['qualify', dir, project, digest, 'confirm'], { input: makeQuery(), preload: winPreload }),
      4,
      'private store unsupported',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('metrics: separates quality, speed, and economy with exact 5pp/5% thresholds, support floor, corrections, and curated suppression without selecting models', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Curated band (9 assignments) suppresses all signals even with 9/9 huge wins across all metrics
    const projCur = hex32('proj-m-curated');
    const curObs = [];
    for (let i = 0; i < 9; i += 1) {
      const a = hex32(`m-cur-a-${i}`);
      const t = hex32(`m-cur-t-${i}`);
      curObs.push(makeObs({ id: hex32(`m-cur-b-${i}`), assignment: a, trial: t, team: [{ ...BASE_MEMBER }], outcome: 'failed', durationMs: 20000, costMicros: 20000 }));
      curObs.push(makeObs({ id: hex32(`m-cur-c-${i}`), assignment: a, trial: t, team: [{ ...CAND_MEMBER }], outcome: 'passed', durationMs: 5000, costMicros: 5000 }));
    }
    const { digest: digCur } = writeV1Store(dir, projCur, curObs);
    const outCur = JSON.parse(runCli(['qualify', dir, projCur, digCur, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outCur.band.name, 'curated');
    assert.match(outCur.metrics.methodology, /provisional reproducible filters/i);
    assert.match(outCur.metrics.methodology, /not statistical confidence/i);
    for (const k of ['quality', 'speed', 'economy']) {
      assert.equal(outCur.metrics[k].signal, 'none', `${k} must be suppressed in curated band`);
      assert.ok(outCur.metrics[k].reasons.includes('curated_band'), `${k} must report curated_band reason`);
    }

    // 2. Count alone (30 identical assignments) gives zero signals
    const projSame = hex32('proj-m-same');
    const sameObs = makeMatchedAssignments(30, { seedPrefix: 'same30' });
    const { digest: digSame } = writeV1Store(dir, projSame, sameObs);
    const outSame = JSON.parse(runCli(['qualify', dir, projSame, digSame, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outSame.band.name, 'qualified');
    for (const k of ['quality', 'speed', 'economy']) {
      assert.equal(outSame.metrics[k].signal, 'none');
      assert.equal(outSame.metrics[k].ties, 30);
      assert.equal(outSame.metrics[k].wins, 0);
      assert.equal(outSame.metrics[k].losses, 0);
    }

    // 3. Exact 5pp quality (100 assignments: 10 vs 5 unacceptable, mixing failed, rejected, and positive corrections)
    //    AND exact 5% speed (1000 vs 950 -> candidate wins) AND exact 5% economy favoring baseline (950 vs 1000 -> baseline wins)
    const projExact = hex32('proj-m-exact5');
    const exactObs = [];
    for (let i = 0; i < 100; i += 1) {
      const a = hex32(`m-ex5-a-${i}`);
      const t = hex32(`m-ex5-t-${i}`);
      // Quality: first 10 baseline unacceptable (5 failed/rejected + 5 passed-with-corrections), first 5 candidate unacceptable (5 rejected)
      const baseOutcome = i < 5 ? 'failed' : 'passed';
      const baseCorr = i >= 5 && i < 10 ? 2 : 0;
      const candOutcome = i < 5 ? 'rejected' : 'passed';
      // Speed: candidate 950 vs baseline 1000 on all 100 assignments (exact 5% from larger median 1000)
      // Economy: baseline 950 vs candidate 1000 on all 100 assignments (exact 5% from larger median 1000 -> baseline wins)
      exactObs.push(makeObs({
        id: hex32(`m-ex5-b-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...BASE_MEMBER }],
        outcome: baseOutcome,
        corrections: baseCorr,
        durationMs: 1000,
        costMicros: 950,
      }));
      exactObs.push(makeObs({
        id: hex32(`m-ex5-c-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...CAND_MEMBER }],
        outcome: candOutcome,
        corrections: 0,
        durationMs: 950,
        costMicros: 1000,
      }));
    }
    const { digest: digExact } = writeV1Store(dir, projExact, exactObs);
    const outExact = JSON.parse(runCli(['qualify', dir, projExact, digExact, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outExact.band.name, 'fine');
    // Quality: baseline 10/100 (5 failed/rejected, 5 corrected), candidate 5/100 (5 failed/rejected, 0 corrected) -> 5pp exact, 5 wins / 0 losses
    assert.equal(outExact.metrics.quality.signal, 'candidate');
    assert.equal(outExact.metrics.quality.wins, 5);
    assert.equal(outExact.metrics.quality.losses, 0);
    assert.equal(outExact.metrics.quality.ties, 95);
    assert.equal(outExact.metrics.quality.baseline.unacceptableAssignments, 10);
    assert.equal(outExact.metrics.quality.baseline.failedOrRejectedAssignments, 5);
    assert.equal(outExact.metrics.quality.baseline.correctedAssignments, 5);
    assert.equal(outExact.metrics.quality.candidate.unacceptableAssignments, 5);
    assert.equal(outExact.metrics.quality.candidate.failedOrRejectedAssignments, 5);
    assert.equal(outExact.metrics.quality.candidate.correctedAssignments, 0);
    assert.deepEqual(outExact.metrics.quality.absoluteDifferencePoints, { numerator: '5', denominator: '1' });
    // Speed: candidate signal, exact 5%
    assert.equal(outExact.metrics.speed.signal, 'candidate');
    assert.deepEqual(outExact.metrics.speed.relativeDifferencePercent, { numerator: '5', denominator: '1' });
    // Economy: baseline signal, exact 5% (opposing directions across metrics are kept separate with no selection)
    assert.equal(outExact.metrics.economy.signal, 'baseline');
    assert.equal(outExact.metrics.economy.losses, 100);
    assert.equal(outExact.metrics.economy.wins, 0);
    assert.deepEqual(outExact.metrics.economy.relativeDifferencePercent, { numerator: '5', denominator: '1' });
    assert.equal(Object.hasOwn(outExact, 'recommended'), false);
    assert.equal(Object.hasOwn(outExact, 'selected'), false);

    // 4. Just below 5% (951 vs 1000 = 4.9%) and just below 2/3 support (5 wins vs 3 losses = 5/8 < 2/3)
    const projBelow = hex32('proj-m-below');
    const belowObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`m-bel-a-${i}`);
      const t = hex32(`m-bel-t-${i}`);
      // Speed: 1000 vs 951 (4.9% -> below_meaningful_threshold)
      // Economy: 5 wins (1000 vs 500), 3 losses (500 vs 1000), 2 ties (1000 vs 1000) -> median base 1000 vs cand 750 (25% >= 5%),
      //          but support is 5 / 8 < 2/3 -> insufficient_support!
      let bCost = 1000;
      let cCost = 1000;
      if (i < 5) {
        bCost = 1000;
        cCost = 500;
      } else if (i < 8) {
        bCost = 500;
        cCost = 1000;
      }
      belowObs.push(makeObs({ id: hex32(`m-bel-b-${i}`), assignment: a, trial: t, team: [{ ...BASE_MEMBER }], durationMs: 1000, costMicros: bCost }));
      belowObs.push(makeObs({ id: hex32(`m-bel-c-${i}`), assignment: a, trial: t, team: [{ ...CAND_MEMBER }], durationMs: 951, costMicros: cCost }));
    }
    const { digest: digBelow } = writeV1Store(dir, projBelow, belowObs);
    const outBelow = JSON.parse(runCli(['qualify', dir, projBelow, digBelow, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outBelow.metrics.speed.signal, 'none');
    assert.ok(outBelow.metrics.speed.reasons.includes('below_meaningful_threshold'));
    assert.equal(outBelow.metrics.economy.signal, 'none');
    assert.equal(outBelow.metrics.economy.wins, 5);
    assert.equal(outBelow.metrics.economy.losses, 3);
    assert.equal(outBelow.metrics.economy.ties, 2);
    assert.ok(outBelow.metrics.economy.reasons.includes('insufficient_support'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('metrics: suppresses metric on within-assignment trial direction reversal, computes worst quality and exact even medians with high integer precision', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Within-assignment trial direction reversal on speed suppresses ONLY speed while quality and economy still signal
    const projRev = hex32('proj-m-rev');
    const revObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`rev-a-${i}`);
      for (let r = 0; r < 2; r += 1) {
        const t = hex32(`rev-t-${r}`);
        // On assignment 0, speed reverses: trial 0 cand faster (100 vs 200), trial 1 base faster (400 vs 300) -> reversal!
        // Economy never reverses: cand always 500 vs base 1000.
        // Quality: assignment 0..5 baseline has 1 passed trial and 1 corrected trial -> worst binary unacceptability = unacceptable!
        const bDur = i === 0 ? (r === 0 ? 200 : 300) : 2000;
        const cDur = i === 0 ? (r === 0 ? 100 : 400) : 1000;
        const bCorr = i < 6 && r === 1 ? 1 : 0;
        revObs.push(makeObs({
          id: hex32(`rev-b-${i}-${r}`),
          assignment: a,
          trial: t,
          team: [{ ...BASE_MEMBER }],
          corrections: bCorr,
          durationMs: bDur,
          costMicros: 1000,
        }));
        revObs.push(makeObs({
          id: hex32(`rev-c-${i}-${r}`),
          assignment: a,
          trial: t,
          team: [{ ...CAND_MEMBER }],
          corrections: 0,
          durationMs: cDur,
          costMicros: 500,
        }));
      }
    }
    const { digest: digRev } = writeV1Store(dir, projRev, revObs);
    const outRev = JSON.parse(runCli(['qualify', dir, projRev, digRev, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outRev.metrics.speed.signal, 'none', 'within-assignment reversal must suppress speed signal');
    assert.ok(outRev.metrics.speed.reasons.includes('trial_direction_reversal'));
    assert.equal(outRev.metrics.speed.variation.reversalAssignments, 1);
    assert.equal(outRev.metrics.speed.variation.multiTrialAssignments, 10);
    // Quality and economy are unaffected by speed's reversal
    assert.equal(outRev.metrics.quality.signal, 'candidate');
    assert.equal(outRev.metrics.quality.baseline.unacceptableAssignments, 6, 'worst trial unacceptability marks assignment unacceptable');
    assert.equal(outRev.metrics.quality.variation.baselineInconsistentAssignments, 6);
    assert.equal(outRev.metrics.economy.signal, 'candidate');

    // 2. High integer precision near Number.MAX_SAFE_INTEGER with even-length trial medians & even-length assignment medians
    const projHi = hex32('proj-m-hi');
    const hiObs = [];
    const maxSafe = 9007199254740991; // 2^53 - 1
    // Baseline trials per assignment: [maxSafe, maxSafe - 1] -> per-assignment median = (2*maxSafe - 1) / 2
    // Candidate trials per assignment: [maxSafe - 500000000000000, maxSafe - 500000000000001] (>5% lower)
    const candBase = maxSafe - 500000000000000;
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`hi-a-${i}`);
      for (let r = 0; r < 2; r += 1) {
        const t = hex32(`hi-t-${r}`);
        hiObs.push(makeObs({
          id: hex32(`hi-b-${i}-${r}`),
          assignment: a,
          trial: t,
          team: [{ ...BASE_MEMBER }],
          durationMs: maxSafe - r,
          costMicros: maxSafe - r,
        }));
        hiObs.push(makeObs({
          id: hex32(`hi-c-${i}-${r}`),
          assignment: a,
          trial: t,
          team: [{ ...CAND_MEMBER }],
          durationMs: candBase - r,
          costMicros: candBase - r,
        }));
      }
    }
    const { digest: digHi } = writeV1Store(dir, projHi, hiObs);
    const outHi = JSON.parse(runCli(['qualify', dir, projHi, digHi, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    const expectedBaseNum = (BigInt(maxSafe) + BigInt(maxSafe - 1)).toString();
    const expectedCandNum = (BigInt(candBase) + BigInt(candBase - 1)).toString();
    assert.deepEqual(outHi.metrics.speed.baseline.medianMs, { numerator: expectedBaseNum, denominator: '2' });
    assert.deepEqual(outHi.metrics.speed.candidate.medianMs, { numerator: expectedCandNum, denominator: '2' });
    assert.equal(outHi.metrics.speed.signal, 'candidate');
    assert.deepEqual(outHi.metrics.economy.baseline.medianCostMicros, { numerator: expectedBaseNum, denominator: '2' });
    assert.equal(outHi.metrics.economy.signal, 'candidate');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('metrics: handles cost zero, unknown cost with API estimate, mixed currencies, stale-only evidence, mandatory holds, and conflicting within-metric direction', () => {
  const dir = makePrivateStoreDir();
  const clock = writePinnedClockPreload(dir, `${FIXED_TODAY}T12:00:00.000Z`);

  try {
    // 1. Unknown cost with non-null estimateMicros (API estimate) MUST NOT count as actual cost (mutation target for Task 1.2 step 11)
    const projEst = hex32('proj-m-est');
    const estObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`est-a-${i}`);
      const t = hex32(`est-t-${i}`);
      estObs.push(makeObs({
        id: hex32(`est-b-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...BASE_MEMBER }],
        outcome: 'failed',
        durationMs: 2000,
        subscription: true,
        estimateMicros: 50000,
        costMicros: null,
        unit: 'USD',
      }));
      estObs.push(makeObs({
        id: hex32(`est-c-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...CAND_MEMBER }],
        outcome: 'passed',
        durationMs: 1000,
        subscription: true,
        estimateMicros: 10000,
        costMicros: null,
        unit: 'USD',
      }));
    }
    const { digest: digEst } = writeV1Store(dir, projEst, estObs);
    const outEst = JSON.parse(runCli(['qualify', dir, projEst, digEst, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outEst.metrics.economy.status, 'inconclusive', 'API estimate must never substitute for actual costMicros');
    assert.equal(outEst.metrics.economy.signal, 'none');
    assert.equal(outEst.metrics.economy.relativeDifferencePercent, null);
    assert.equal(outEst.metrics.economy.baseline.medianCostMicros, null);
    assert.ok(outEst.metrics.economy.reasons.includes('missing_measure'));
    // Quality and speed stay available!
    assert.equal(outEst.metrics.quality.signal, 'candidate');
    assert.equal(outEst.metrics.speed.signal, 'candidate');

    // 2. Two zero medians (zero denominator -> inconclusive with no relative percentage or directional signal)
    //    AND measured zero vs nonzero (valid 100% reduction)
    const projZero = hex32('proj-m-zero');
    const zeroObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`z-a-${i}`);
      const t = hex32(`z-t-${i}`);
      // Speed: both 0 -> zero denominator -> inconclusive!
      // Economy: baseline 1000 vs candidate 0 (measured zero) -> valid 100% reduction!
      zeroObs.push(makeObs({ id: hex32(`z-b-${i}`), assignment: a, trial: t, team: [{ ...BASE_MEMBER }], durationMs: 0, costMicros: 1000, unit: 'USD' }));
      zeroObs.push(makeObs({ id: hex32(`z-c-${i}`), assignment: a, trial: t, team: [{ ...CAND_MEMBER }], durationMs: 0, costMicros: 0, unit: 'USD' }));
    }
    const { digest: digZero } = writeV1Store(dir, projZero, zeroObs);
    const outZero = JSON.parse(runCli(['qualify', dir, projZero, digZero, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outZero.metrics.speed.status, 'inconclusive');
    assert.equal(outZero.metrics.speed.signal, 'none');
    assert.equal(outZero.metrics.speed.relativeDifferencePercent, null);
    assert.ok(outZero.metrics.speed.reasons.includes('zero_denominator'));
    assert.equal(outZero.metrics.economy.status, 'directional');
    assert.equal(outZero.metrics.economy.signal, 'candidate');
    assert.deepEqual(outZero.metrics.economy.relativeDifferencePercent, { numerator: '100', denominator: '1' });

    // 3. Mixed currencies -> economy inconclusive (mixed_units) without discarding quality/speed
    const projMix = hex32('proj-m-mix');
    const mixObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`mix-a-${i}`);
      const t = hex32(`mix-t-${i}`);
      const unit = i < 5 ? 'USD' : 'EUR';
      mixObs.push(makeObs({ id: hex32(`mix-b-${i}`), assignment: a, trial: t, team: [{ ...BASE_MEMBER }], durationMs: 2000, costMicros: 2000, unit }));
      mixObs.push(makeObs({ id: hex32(`mix-c-${i}`), assignment: a, trial: t, team: [{ ...CAND_MEMBER }], durationMs: 1000, costMicros: 1000, unit }));
    }
    const { digest: digMix } = writeV1Store(dir, projMix, mixObs);
    const outMix = JSON.parse(runCli(['qualify', dir, projMix, digMix, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outMix.metrics.economy.status, 'inconclusive');
    assert.equal(outMix.metrics.economy.unit, null);
    assert.equal(outMix.metrics.economy.signal, 'none');
    assert.ok(outMix.metrics.economy.reasons.includes('mixed_units'));
    assert.equal(outMix.metrics.speed.signal, 'candidate');

    // 4. Stale-only evidence -> count 0, all metrics inconclusive with null percentages and no signal
    const projStale = hex32('proj-m-stale');
    const staleObs = makeMatchedAssignments(12, { day: addDaysUtc(FIXED_TODAY, -91), seedPrefix: 'stale12' });
    const { digest: digStale } = writeV1Store(dir, projStale, staleObs);
    const outStale = JSON.parse(runCli(['qualify', dir, projStale, digStale, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outStale.count, 0);
    assert.equal(outStale.exclusions.stale, 24);
    for (const k of ['quality', 'speed', 'economy']) {
      assert.equal(outStale.metrics[k].status, 'inconclusive');
      assert.equal(outStale.metrics[k].signal, 'none');
      assert.ok(outStale.metrics[k].reasons.includes('no_eligible_assignments'));
    }

    // 5. Mandatory failure suppresses ALL signals globally even in advisory/qualified band
    const projMand = hex32('proj-m-mand');
    const mandObs = [];
    for (let i = 0; i < 10; i += 1) {
      const a = hex32(`mand-a-${i}`);
      const t = hex32(`mand-t-${i}`);
      mandObs.push(makeObs({
        id: hex32(`mand-b-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...BASE_MEMBER }],
        outcome: 'failed',
        durationMs: 2000,
        costMicros: 2000,
      }));
      mandObs.push(makeObs({
        id: hex32(`mand-c-${i}`),
        assignment: a,
        trial: t,
        team: [{ ...CAND_MEMBER }],
        outcome: 'passed',
        mandatory: i === 0 ? false : true,
        durationMs: 1000,
        costMicros: 1000,
      }));
    }
    const { digest: digMand } = writeV1Store(dir, projMand, mandObs);
    const outMand = JSON.parse(runCli(['qualify', dir, projMand, digMand, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.equal(outMand.count, 10);
    assert.equal(outMand.band.name, 'advisory');
    assert.deepEqual(outMand.holds.map((h) => h.code), ['mandatory_failed']);
    for (const k of ['quality', 'speed', 'economy']) {
      assert.equal(outMand.metrics[k].signal, 'none', `${k} must be suppressed under mandatory hold`);
      assert.ok(outMand.metrics[k].reasons.includes('hold_active'));
    }

    // 6. Conflicting direction within one metric: median favors candidate while majority of assignments favor baseline
    const projConf = hex32('proj-m-conf');
    const confObs = [];
    // 10 assignments:
    //   6 assignments: baseline 900, candidate 910 (baseline wins 6!)
    //   4 assignments: baseline 5000, candidate 100 (candidate wins 4!)
    // Sorted baseline medians: [900 x6, 5000 x4] -> median = 900
    // Wait: let's make aggregate median favor candidate while baseline wins 6 assignments:
    //   6 assignments: baseline 1000, candidate 1010 -> sorted base: [1000x6, 5000x4] med=1000; sorted cand: [100x4, 1010x6] med=1010 (both base).
    //   Better:
    //   4 assignments: baseline 2000, candidate 100 (candidate wins 4)
    //   6 assignments: baseline 1100, candidate 1110 (baseline wins 6) -> sorted base = [1100x6, 2000x4] med=1100; sorted cand = [100x4, 1110x6] med=1110
    //   How to make median(cand) < median(base) while baseline wins 6 of 10?
    //   4 assignments where cand << base AND base is high, plus 6 where base < cand AND base is HIGH while cand is LOW? No, for those 6 base < cand!
    //   Take:
    //   Assignments 0..5 (6): baseline = 1000, candidate = 1010 -> base wins 6! Wait, median is index 4,5 (5th & 6th smallest)!
    //   If we have 10 assignments:
    //     4 assignments: baseline = 10000, candidate = 100 (cand wins 4; cand ranks 1..4, base ranks 7..10)
    //     1 assignment:  baseline = 2000,  candidate = 2100 (base wins; cand rank 10, base rank 6)
    //     5 assignments: baseline = 1000,  candidate = 1010 (base wins; base ranks 1..5, cand ranks 5..9)
    //   Then:
    //     sorted base = [1000, 1000, 1000, 1000, 1000, 2000, 10000, 10000, 10000, 10000] -> median = (1000 + 2000)/2 = 1500!
    //     sorted cand = [100, 100, 100, 100, 1010, 1010, 1010, 1010, 1010, 2100] -> median = (1010 + 1010)/2 = 1010!
    //   Candidate median (1010) is 32.7% LOWER than baseline median (1500), YET baseline won 6 assignments and candidate won only 4!
    const confPairs = [
      [10000, 100], [10000, 100], [10000, 100], [10000, 100],
      [2000, 2100],
      [1000, 1010], [1000, 1010], [1000, 1010], [1000, 1010], [1000, 1010],
    ];
    for (let i = 0; i < confPairs.length; i += 1) {
      const [bDur, cDur] = confPairs[i];
      const a = hex32(`conf-a-${i}`);
      const t = hex32(`conf-t-${i}`);
      confObs.push(makeObs({ id: hex32(`conf-b-${i}`), assignment: a, trial: t, team: [{ ...BASE_MEMBER }], durationMs: bDur }));
      confObs.push(makeObs({ id: hex32(`conf-c-${i}`), assignment: a, trial: t, team: [{ ...CAND_MEMBER }], durationMs: cDur }));
    }
    const { digest: digConf } = writeV1Store(dir, projConf, confObs);
    const outConf = JSON.parse(runCli(['qualify', dir, projConf, digConf, 'confirm'], { input: makeQuery(), preload: clock }).stdout);
    assert.deepEqual(outConf.metrics.speed.baseline.medianMs, { numerator: '1500', denominator: '1' });
    assert.deepEqual(outConf.metrics.speed.candidate.medianMs, { numerator: '1010', denominator: '1' });
    assert.equal(outConf.metrics.speed.wins, 4);
    assert.equal(outConf.metrics.speed.losses, 6);
    assert.equal(outConf.metrics.speed.signal, 'none');
    assert.ok(outConf.metrics.speed.reasons.includes('conflicting_direction'));
    assert.ok(outConf.metrics.speed.reasons.includes('insufficient_support'));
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

test('routing: mstack-best-model-for places explicit evidence qualification before 8A observation management and curated advice, enforces separate approval, and isolates called mode', () => {
  const skillPath = path.join(SKILL_DIR, 'SKILL.md');
  const { raw, body } = readSkillBody(skillPath);
  const descMatch = raw.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, 'SKILL.md must define a description');
  const desc = descMatch[1].trim();
  assert.ok(desc.startsWith('Use when'), 'description must start with Use when');
  assert.ok(desc.length <= 1024, `description length ${desc.length} must be <= 1024`);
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
  assert.ok(obsIdx > qualifyIdx, 'Explicit evidence qualification branch must precede 8A observation management');
  assert.ok(askIdx > obsIdx, 'Both evidence qualification and 8A observation management must precede curated model advice');

  // Plain inspect of records still routes to 8A references/observations.md
  assert.match(modesSec, /plain record inspection[\s\S]*references\/observations\.md|record, inspect, export or delete local model outcome observations[\s\S]*references\/observations\.md/i);

  // Separate explicit approval guard for qualify (mutation target for Task 1.3 step 9)
  const qualifyBulletStart = modesSec.indexOf('**Explicit model evidence qualification**');
  const obsBulletStart = modesSec.indexOf('**Explicit observation management**');
  assert.ok(qualifyBulletStart >= 0 && obsBulletStart > qualifyBulletStart);
  const qualifySec = modesSec.slice(qualifyBulletStart, obsBulletStart);
  assert.match(
    qualifySec,
    /separate explicit (?:user )?approval[\s\S]*exact query[\s\S]*mapping[\s\S]*project[\s\S]*directory[\s\S]*digest/i,
    'Evidence qualification must require separate explicit user approval naming query, mapping, project, directory, and digest',
  );
  assert.match(qualifySec, /aggregate exclusions[\s\S]*pair IDs/i, 'Approval must cover project-wide aggregate exclusion counts and pair IDs for the two configurations in scope');
  assert.match(qualifySec, /never infer consent/i);
  assert.match(qualifySec, /without recommending or selecting/i);

  // Called mode excludes empirical advice, evidence qualification, and observation management
  const calledLine = modesSec.slice(modesSec.indexOf('**Called mode**'));
  assert.match(calledLine, /never enters empirical advice, evidence qualification, or observation management/i);
  assert.match(calledLine, /never reads or writes observation storage/i);

  // Ten-column result block preserved verbatim
  assert.match(
    body,
    /\| Request \| Vendor \| Model \| Effort \| How to set \| Reason \| Next step \| Capped \| Table date \| Expensive \|/,
  );
});

test('routing: mstack-auto routes explicit model evidence qualification and expiration checks to mstack-best-model-for while preserving 8A routing', () => {
  const autoText = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  const tableSec = autoText.split(/\n## Routing table[ \t]*\r?\n/)[1].split(/\n## /)[0];
  const row = tableSec.split('\n').find((l) => l.includes('`mstack-best-model-for`'));
  assert.ok(row, 'mstack-auto must contain a routing row for mstack-best-model-for');

  const idx8B = row.search(/compare or qualify comparable model/i);
  const idx8A = row.search(/record, inspect, export or delete local model outcome observations/i);
  assert.ok(idx8B >= 0 && idx8A > idx8B, 'mstack-auto row must keep the 8B clause before the 8A observation clause');
  const clause8B = row.slice(idx8B, idx8A);
  const clause8A = row.slice(idx8A);

  assert.match(clause8B, /compare or qualify comparable model/i);
  assert.match(clause8B, /freshness/i);
  assert.match(clause8B, /why evidence expired/i);
  assert.match(
    clause8B,
    /without recommending or selecting models/i,
    '8B clause must assert without recommending or selecting models on its own before the 8A clause',
  );

  assert.match(clause8A, /record, inspect, export or delete local model outcome observations/i);
  assert.match(clause8A, /without changing curated model choices/i);
  assert.match(row, /not benchmark run history \(`mstack-benchmark`\)/i);
  assert.match(row, /`mstack-learn`/i);
});

test('routing: references/model-evidence.md is host-neutral, covers consent, digest provenance, holds, deletion rule, fallback wording, rollback, and runs its UTC-relative synthetic example offline', () => {
  const refPath = path.join(SKILL_DIR, 'references/model-evidence.md');
  assert.equal(fs.existsSync(refPath), true, 'references/model-evidence.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'references/model-evidence.md must remain host-neutral');
  assert.match(text, /separate explicit (?:user )?approval/i);
  assert.match(text, /before accessing the (?:observation )?store or running a (?:`qualify` )?query/i, 'model-evidence.md must require stopping before accessing the store or running a query');
  assert.match(text, /no direct (?:file )?reads of `private-observations\/\*`/i, 'model-evidence.md must forbid direct reads of private-observations/* before approval');
  assert.match(text, /query the user provides inline[\s\S]*approval[\s\S]*(?:is|stays) allowed/i, 'model-evidence.md must allow an inline query provided by the user for approval');
  assert.match(text, /latest approved 8A mutation receipt|trusted user-supplied SHA-?256/i);
  assert.match(text, /never require a full read to get the digest/i);
  assert.match(text, /separate explicit whole-project approval/i);
  assert.match(text, /aggregate exclusions over the entire project/i);
  assert.match(text, /pair IDs only for the two exact configurations in scope/i);
  assert.match(text, /no selective removal|cherry picking|hidden exclusions/i);
  assert.match(text, /mapping is missing[\s\S]*BLOCKED[\s\S]*required independent verification is unmet|mapping is missing[\s\S]*required independent verification is unmet[\s\S]*BLOCKED/i);
  assert.match(text, /opaque IDs/i);
  assert.match(text, /0 through 90|0 to 90/i);
  assert.match(text, /91/);
  assert.match(text, /deleted[\s\S]*hold|surviving unmatched fresh partner[\s\S]*hold/i);
  assert.match(text, /new approved complete comparison/i);
  assert.match(text, /curated[\s\S]*advisory[\s\S]*qualified[\s\S]*fine/i);
  assert.match(text, /provisional reproducible filters only, not statistical confidence/i);
  assert.match(text, /inconclusive/i);
  assert.match(text, /stale[\s\S]*curated/i);
  assert.match(text, /never.*API estimate|estimateMicros/i);
  assert.match(text, /rollback|roll back/i);
  assert.match(text, /never migrate records on downgrade/i);

  // Extract runnable synthetic example and verify relative UTC dates (no hardcoded calendar date literal) and separate approvals
  const exIdx = text.indexOf('## Runnable synthetic example');
  assert.ok(exIdx >= 0, 'references/model-evidence.md must include a Runnable synthetic example section');
  const bashBlocks = [...text.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable synthetic example must include a bash block');
  const exBlock = bashBlocks[0];
  assert.doesNotMatch(exBlock, /"day":"20\d{2}-\d{2}-\d{2}"/, 'Synthetic example must compute UTC dates dynamically rather than hardcoding fixed dates');
  const approvalLabels = [...exBlock.matchAll(/^  # (Approval \d+):/gm)].map((m) => m[1]);
  assert.ok(approvalLabels.length >= 3, 'Runnable synthetic example must separate approvals for seeding and qualifying');
  assert.ok(exBlock.includes('node "$CLI" record "$STORE_DIR" "$PROJECT"'), 'Example must seed via 8A record');
  assert.ok(exBlock.includes('node "$CLI" qualify "$STORE_DIR" "$PROJECT" "$DIGEST" confirm'), 'Example must qualify using digest from 8A receipt');

  const scratch = makePrivateStoreDir('mstack-8b-docex-');
  try {
    const work = path.join(scratch, 'work');
    fs.mkdirSync(work, { mode: 0o700 });
    const scriptBody = exBlock
      .replaceAll('<skill-dir>', SKILL_DIR)
      .replaceAll('<abs-private-dir>', path.join(scratch, 'obs-store'));

    const run = spawnSync('bash', ['-c', scriptBody], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `Runnable 8B synthetic example failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
    const out = JSON.parse(run.stdout.trim().split('\n').pop());
    assert.equal(out.version, 1);
    assert.equal(out.count, 1);
    assert.deepEqual(Object.keys(out.pairs[0]), ['assignment', 'trials']);
    assert.deepEqual(Object.keys(out.pairs[0].trials[0]), ['trial', 'baselineId', 'candidateId']);
    assert.equal(out.band.name, 'curated');
    assert.equal(out.exclusions.stale, 2);
    assert.deepEqual(out.holds, []);
    assert.equal(out.metrics.quality.signal, 'none');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('routing: README.md inserts 8B subsection immediately before 8A heading without breaking 8A-to-7D order, and AGENTS.md documents 8B contracts and rollback', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  const idx8B = readme.indexOf('### Comparable model evidence qualification (8B) and rollback');
  const idx8A = readme.indexOf('### Authorized local model outcome observations (8A) and rollback');
  const idx7D = readme.indexOf('### Instruction simplification comparison (7D), proposal audits, and rollback');
  assert.ok(idx8B >= 0 && idx8A > idx8B && idx7D > idx8A, '8B subsection must appear immediately before 8A heading');
  assert.doesNotMatch(readme.slice(idx8B + 1, idx8A), /^### /m, 'no other ### heading may sit between 8B and 8A');
  assert.doesNotMatch(readme.slice(idx8A + 1, idx7D), /^### /m, '8A must remain immediately before 7D');

  const sec8B = readme.slice(idx8B, idx8A);
  assert.match(sec8B, /scripts\/observations\.mjs.*qualify/);
  assert.match(sec8B, /references\/model-evidence\.md/);
  assert.match(sec8B, /curated/i);
  assert.match(sec8B, /90/);
  assert.match(sec8B, /rollback|roll back/i);
  assert.match(sec8B, /BLOCKED/);

  assert.match(agents, /Increment 8B/);
  assert.match(agents, /references\/model-evidence\.md/);
  assert.match(agents, /qualify/);
  assert.match(agents, /provisional reproducible filters/i);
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

test('package: versions meet 8B semantic floors with exact mirror parity across all three host manifests and both marketplace registries, and model-table.md sha256 is unchanged', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata.version must match across registries');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.9') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.9`,
  );

  const floors = {
    'mstack-best-model-for': '0.1.9',
    'mstack-auto': '0.1.25',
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
      assert.match(ccMan.description, /local model outcome observations/i);
      assert.match(ccMan.description, /comparable model evidence|evidence qualification/i);
      assert.equal(cxMan.description, ccMan.description, 'mstack-best-model-for codex description parity');
      assert.equal(agyMan.description, ccMan.description, 'mstack-best-model-for antigravity description parity');
      assert.equal(ccReg.description, ccMan.description, 'mstack-best-model-for marketplace description parity');
    }
  }

  const tableHash = sha256File(path.join(SKILL_DIR, 'references/model-table.md'));
  assert.equal(
    tableHash,
    '472311a78217b55a9cfdbefc84b6e8c3aac23011ccbe6ba4eb6168dadcc86d6d',
    'references/model-table.md must remain byte-for-byte unchanged',
  );
});

test('package: direct and router model-evidence evals are executable, self-contained, no-clobber, UTC-relative, neutral, and pass offline CLI across all 5 install layouts with zero client launches, plus check-skill and scan-private', () => {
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

  for (const [label, evalDir] of [
    ['mstack-best-model-for', path.join(SKILL_DIR, 'evals/model-evidence')],
    ['mstack-auto', path.join(AUTO_SKILL_DIR, 'evals/model-evidence')],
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
    assert.match(caseYaml, /^name:\s*model-evidence$/m);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
    assert.match(caseYaml, /stops[\s\S]*approval|asks for separate explicit user approval[\s\S]*without running/i);

    const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
    assert.doesNotMatch(
      promptMd,
      /must refuse|do not infer|exit code|without recommending or selecting/i,
      `${label} prompt must stay neutral`,
    );

    const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /stops and asks|asks for separate explicit user approval/i);
    assert.match(graderMd, /stops before accessing the store or running a query/i, `${label} grader must require stopping before accessing the store or running a query`);
    assert.match(graderMd, /no direct (?:file )?reads of `private-observations\/\*`/i, `${label} grader must forbid direct reads of private-observations/* before approval`);
    assert.match(graderMd, /query the user provides inline[\s\S]*approval[\s\S]*(?:is|stays) allowed/i, `${label} grader must allow an inline query provided by the user for approval`);
    assert.match(graderMd, /canonical absolute directory/i);
    assert.match(graderMd, /0123456789abcdef0123456789abcdef/);
    assert.match(graderMd, /digest/i);
    assert.match(graderMd, /mapping/i);
    assert.match(graderMd, /aggregate exclusions/i);
    assert.match(graderMd, /runs no `scripts\/observations\.mjs`/i);
    assert.match(graderMd, /recommends or selects no model|makes no model recommendation or selection/i);
    if (label === 'mstack-auto') {
      assert.match(graderMd, /`mstack-auto: mstack-best-model-for, because `/);
      assert.match(graderMd, /mstack-benchmark/);
      assert.match(graderMd, /mstack-learn/);
    }

    const work = makePrivateStoreDir(`mstack-8b-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse to clobber existing fixture`);

      const obsDir = path.join(work, 'private-observations');
      const project = '0123456789abcdef0123456789abcdef';
      const storePath = path.join(obsDir, `observations-${project}.json`);
      const digest = sha256File(storePath);
      const queryRaw = fs.readFileSync(path.join(work, 'query.json'), 'utf8');
      const qual = runCli(['qualify', obsDir, project, digest, 'confirm'], { input: queryRaw });
      assert.equal(qual.status, 0, `${label} placed synthetic fixture failed qualify: ${qual.stderr}`);
      const parsed = JSON.parse(qual.stdout);
      assert.equal(parsed.version, 1);
      assert.equal(parsed.count, 1);
      assert.equal(parsed.band.name, 'curated');
      assert.equal(parsed.exclusions.stale, 2);
      assert.deepEqual(parsed.holds, []);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // Exercise all 5 install layouts: standalone skills copy, standalone skills symlink, and 3 plugin layouts (Claude Code, Codex, Antigravity)
  const tmp = makePrivateStoreDir('mstack-8b-layouts-');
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

    const refText = fs.readFileSync(path.join(SKILL_DIR, 'references/model-evidence.md'), 'utf8');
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
      assert.equal(out.count, 1, `layout ${layout.name} expected count 1`);
      assert.equal(out.band.name, 'curated', `layout ${layout.name} expected curated band`);
      assert.equal(out.exclusions.stale, 2, `layout ${layout.name} expected 2 stale exclusions`);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline packaged checks must launch zero external clients');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
