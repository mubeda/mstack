// Behavioral and boundary tests for scripts/quality/observations.mjs (Stage 11E).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const toolPath = join(repoRoot, 'scripts', 'quality', 'observations.mjs');

const PROJECT_ID = '0123456789abcdef0123456789abcdef';
const SKILL_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MODEL_A = '11111111111111111111111111111111';
const VER_A = '22222222222222222222222222222222';
const MODEL_B = '33333333333333333333333333333333';
const VER_B = '44444444444444444444444444444444';
const MODEL_R = '55555555555555555555555555555555';
const VER_R = '66666666666666666666666666666666';

function hex32(label) {
  return crypto.createHash('sha256').update(label).digest('hex').slice(0, 32);
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function makeMember({
  vendor = 'antigravity',
  model = MODEL_A,
  version = VER_A,
  effort = 'high',
  role = 'developer',
} = {}) {
  return { vendor, model, version, effort, role };
}

function makeV1Observation(overrides = {}) {
  return {
    id: hex32(`obs-${Math.random()}`),
    source: 'live',
    day: todayUtc(),
    task: 'development',
    skill: SKILL_ID,
    assignment: hex32('assign-default'),
    trial: hex32('trial-1'),
    difficulty: 'medium',
    profile: 'Standard',
    team: [makeMember()],
    outcome: 'passed',
    corrections: 0,
    mandatory: true,
    critical: true,
    durationMs: 12000,
    tokens: null,
    subscription: true,
    estimateMicros: null,
    costMicros: null,
    unit: null,
    quota: null,
    ...overrides,
  };
}

function makeMatchedPairObservations(count, {
  prefix = 'pair',
  trialsPerAssignment = 1,
  teamA = [makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' })],
  teamB = [makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' })],
  overridesA = {},
  overridesB = {},
  day = todayUtc(),
} = {}) {
  const obs = [];
  for (let i = 0; i < count; i += 1) {
    const assignment = hex32(`${prefix}-assign-${i}`);
    for (let t = 0; t < trialsPerAssignment; t += 1) {
      const trial = hex32(`${prefix}-trial-${t}`);
      obs.push(
        makeV1Observation({
          id: hex32(`${prefix}-a-${i}-${t}`),
          assignment,
          trial,
          day,
          team: teamA,
          durationMs: 10000 + i * 100 + t * 50,
          ...overridesA,
        }),
      );
      obs.push(
        makeV1Observation({
          id: hex32(`${prefix}-b-${i}-${t}`),
          assignment,
          trial,
          day,
          team: teamB,
          durationMs: 9000 + i * 100 + t * 50,
          ...overridesB,
        }),
      );
    }
  }
  return obs;
}

function runTool(args, { input, env = process.env, cwd = repoRoot } = {}) {
  return spawnSync(process.execPath, [toolPath, ...args], {
    cwd,
    env,
    input,
    encoding: 'utf8',
  });
}

function writeJson(dir, name, data) {
  const filePath = join(dir, name);
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return filePath;
}

test('R6-S1: descriptive ledger separates phases, tasks, repeats, models, and intact teams, preserves failures, leaves prices unknown, and excludes runs from eligibility', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-desc-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const attemptsFile = writeJson(work, 'attempts.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'A',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 20000,
        outcome: 'failed',
        cost: 'unknown',
      },
      {
        phase: 'A',
        taskIndex: 1,
        attempt: 2,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 30000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'B',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: null,
        outcome: 'rejected',
        cost: 'unknown',
      },
      {
        phase: 'A',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-medium', tier: 'most_capable', effort: 'medium', role: 'developer' }],
        durationMs: 15000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [
          { vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' },
          { vendor: 'codex', model: 'gpt-6.3-astra', tier: 'most_capable', effort: 'high', role: 'reviewer' },
        ],
        durationMs: 45000,
        outcome: 'passed',
        cost: 'unknown',
      },
    ],
  });

  const res = runTool(['--attempts', attemptsFile]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.equal(res.stderr, '');

  const report = JSON.parse(res.stdout);
  assert.equal(report.version, 1);
  assert.equal(report.study, '11E');
  assert.equal(report.selectionAuthorized, false);
  assert.equal(report.curatedSelectionRetained, true);
  assert.equal(report.defaultChanged, false);
  assert.equal(report.disposition, 'descriptive_only');
  assert.equal(report.eligibility.meetsProvisionalPrerequisites, false);
  assert.ok(report.eligibility.holdReasons.includes('descriptive_attempts_ineligible'));
  assert.ok(report.eligibility.holdReasons.includes('no_v1_observations'));
  assert.ok(report.eligibility.holdReasons.includes('insufficient_matched_assignments'));
  assert.ok(report.eligibility.holdReasons.includes('no_disjoint_evaluation_set'));

  const desc = report.descriptiveSummary;
  assert.equal(desc.eligibleForSelection, false);
  assert.equal(desc.totalAttempts, 5);
  assert.equal(desc.distinctPhases, 3);
  assert.equal(desc.distinctTasks, 3);
  assert.equal(desc.repeatAttempts, 1);
  assert.equal(desc.configurations.length, 3);

  const soloHigh = desc.configurations.find(
    (c) => c.roster.length === 1 && c.roster[0].effort === 'high',
  );
  assert.ok(soloHigh, 'expected solo high-effort configuration');
  assert.equal(soloHigh.attribution, 'solo');
  assert.equal(soloHigh.counts.totalAttempts, 3);
  assert.equal(soloHigh.counts.distinctPhases, 2);
  assert.equal(soloHigh.counts.distinctTasks, 2);
  assert.equal(soloHigh.counts.initialAttempts, 2);
  assert.equal(soloHigh.counts.repeatAttempts, 1);
  assert.deepEqual(soloHigh.outcomes, { passed: 1, failed: 1, rejected: 1, blocked: 0 });
  assert.equal(soloHigh.taskOutcomes.anyFailedOrRejected, 2);
  assert.equal(soloHigh.taskOutcomes.passedAfterRepair, 1);
  assert.equal(soloHigh.taskOutcomes.unresolvedFailedOrRejected, 1);
  assert.equal(soloHigh.duration.measuredAttempts, 2);
  assert.equal(soloHigh.duration.missingAttempts, 1);
  assert.equal(soloHigh.duration.denominator, 2);
  assert.equal(soloHigh.duration.medianMs.value, 25000);
  assert.equal(soloHigh.cost.status, 'unknown');
  assert.equal(soloHigh.cost.unknownAttempts, 3);

  const teamCfg = desc.configurations.find((c) => c.roster.length === 2);
  assert.ok(teamCfg, 'expected intact 2-member team configuration');
  assert.equal(teamCfg.attribution, 'team');
  assert.equal(teamCfg.individualCreditAllowed, false);
  assert.equal(teamCfg.counts.totalAttempts, 1);
  assert.equal(teamCfg.counts.distinctPhases, 1);
  assert.equal(teamCfg.counts.distinctTasks, 1);
  assert.equal(teamCfg.cost.status, 'unknown');
});

test('R6-S1: delegates V1 21-field validation to released observations.mjs, separates tasks/repeats/teams, preserves failures, and leaves missing prices unknown', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-v1-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const assign1 = hex32('v1-a1');
  const assign2 = hex32('v1-a2');
  const trial1 = hex32('v1-t1');
  const trial2 = hex32('v1-t2');

  const devHigh = [makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' })];
  const teamDevRev = [
    makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
    makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
  ];

  const v1Store = {
    version: 1,
    project: PROJECT_ID,
    observations: [
      makeV1Observation({
        id: hex32('v1-o1'),
        assignment: assign1,
        trial: trial1,
        team: devHigh,
        outcome: 'failed',
        corrections: 1,
        durationMs: 14000,
        estimateMicros: 50000,
        costMicros: null,
        unit: 'USD',
      }),
      makeV1Observation({
        id: hex32('v1-o2'),
        assignment: assign1,
        trial: trial2,
        team: devHigh,
        outcome: 'passed',
        corrections: 0,
        durationMs: 10000,
        estimateMicros: null,
        costMicros: null,
        unit: null,
      }),
      makeV1Observation({
        id: hex32('v1-o3'),
        assignment: assign2,
        trial: trial1,
        team: teamDevRev,
        outcome: 'passed',
        corrections: 0,
        durationMs: 22000,
        costMicros: null,
        unit: null,
      }),
    ],
  };

  const v1File = writeJson(work, 'v1.json', v1Store);
  const expectedV1Digest = crypto.createHash('sha256').update(readFileSync(v1File)).digest('hex');
  const attemptsFile = writeJson(work, 'attempts.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 18000,
        outcome: 'passed',
        cost: 'unknown',
      },
    ],
  });

  const res = runTool(['--observations', v1File, '--attempts', attemptsFile]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.equal(res.stderr, '');

  const report = JSON.parse(res.stdout);
  assert.equal(report.validation.v1Delegated, true);
  assert.equal(report.validation.v1StoreDigest, expectedV1Digest);
  assert.equal(report.selectionAuthorized, false);
  assert.equal(report.curatedSelectionRetained, true);

  assert.equal(report.v1Summary.totalObservations, 3);
  assert.equal(report.v1Summary.distinctAssignments, 2);
  assert.equal(report.v1Summary.repeatObservations, 1);
  assert.equal(report.v1Summary.configurations.length, 2);

  const soloCfg = report.v1Summary.configurations.find((c) => c.team.length === 1);
  assert.ok(soloCfg);
  assert.equal(soloCfg.attribution, 'solo');
  assert.equal(soloCfg.counts.totalObservations, 2);
  assert.equal(soloCfg.counts.distinctAssignments, 1);
  assert.equal(soloCfg.counts.repeatObservations, 1);
  assert.deepEqual(soloCfg.outcomes, { passed: 1, failed: 1, rejected: 0, blocked: 0 });
  assert.equal(soloCfg.assignmentOutcomes.failedOrRejected, 1);
  assert.equal(soloCfg.duration.denominator, 1);
  assert.equal(soloCfg.duration.medianMs.value, 12000);
  assert.equal(soloCfg.cost.status, 'unknown');
  assert.equal(soloCfg.cost.medianCostMicros, null);

  const teamCfg = report.v1Summary.configurations.find((c) => c.team.length === 2);
  assert.ok(teamCfg);
  assert.equal(teamCfg.attribution, 'team');
  assert.equal(teamCfg.individualCreditAllowed, false);
  assert.equal(teamCfg.counts.distinctAssignments, 1);
  assert.equal(teamCfg.cost.status, 'unknown');
});

test('R6-S2: repeated trials cannot inflate fewer than 30 independent matched assignments', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-rep-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  // 10 assignments x 4 trials = 40 matched trial pairs, but only 10 independent assignments.
  const obs = makeMatchedPairObservations(10, { prefix: 'rep10', trialsPerAssignment: 4 });
  const evalIds = Array.from({ length: 5 }, (_, i) => hex32(`eval-rep-${i}`));

  const v1File = writeJson(work, 'v1.json', { version: 1, project: PROJECT_ID, observations: obs });
  const evalFile = writeJson(work, 'eval.json', { version: 1, kind: 'evaluation-set', assignments: evalIds });

  const res = runTool(['--observations', v1File, '--evaluation', evalFile]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);

  const report = JSON.parse(res.stdout);
  assert.equal(report.disposition, 'descriptive_only');
  assert.equal(report.selectionAuthorized, false);
  assert.equal(report.curatedSelectionRetained, true);
  assert.equal(report.eligibility.disjointEvaluationSet, true);
  assert.equal(report.eligibility.maxPairMatchedAssignments, 10);
  assert.equal(report.eligibility.meetsProvisionalPrerequisites, false);
  assert.ok(report.eligibility.holdReasons.includes('insufficient_matched_assignments'));

  assert.equal(report.v1Summary.matchedPairs.length, 1);
  const pair = report.v1Summary.matchedPairs[0];
  assert.equal(pair.matchedAssignments, 10);
  assert.equal(pair.matchedTrials, 40);
  assert.equal(pair.repeatTrialsExcludedFromIndependentCount, 30);
  assert.equal(pair.meetsCountThreshold, false);
  assert.equal(pair.selectionAuthorized, false);
});

test('R6-S2: missing disjoint evaluation set and evaluation overlap withhold eligibility even at 30 matched assignments', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-eval-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const obs = makeMatchedPairObservations(30, { prefix: 'full30', trialsPerAssignment: 1 });
  const v1File = writeJson(work, 'v1.json', { version: 1, project: PROJECT_ID, observations: obs });

  // Case 1: no evaluation set supplied.
  const resNoEval = runTool(['--observations', v1File]);
  assert.equal(resNoEval.status, 0, `expected exit 0, got ${resNoEval.status}: ${resNoEval.stderr}`);
  const repNoEval = JSON.parse(resNoEval.stdout);
  assert.equal(repNoEval.disposition, 'descriptive_only');
  assert.equal(repNoEval.selectionAuthorized, false);
  assert.equal(repNoEval.curatedSelectionRetained, true);
  assert.equal(repNoEval.eligibility.disjointEvaluationSet, false);
  assert.equal(repNoEval.eligibility.maxPairMatchedAssignments, 30);
  assert.equal(repNoEval.eligibility.meetsProvisionalPrerequisites, false);
  assert.ok(repNoEval.eligibility.holdReasons.includes('no_disjoint_evaluation_set'));

  // Case 2: 2 of the 30 assignments overlap with the evaluation set -> excluded -> 28 < 30.
  const overlappingEvalFile = writeJson(work, 'eval-overlap.json', {
    version: 1,
    kind: 'evaluation-set',
    assignments: [
      hex32('full30-assign-0'),
      hex32('full30-assign-1'),
      hex32('disjoint-eval-a'),
      hex32('disjoint-eval-b'),
    ],
  });
  const resOverlap = runTool(['--observations', v1File, '--evaluation', overlappingEvalFile]);
  assert.equal(resOverlap.status, 0, `expected exit 0, got ${resOverlap.status}: ${resOverlap.stderr}`);
  const repOverlap = JSON.parse(resOverlap.stdout);
  assert.equal(repOverlap.disposition, 'descriptive_only');
  assert.equal(repOverlap.selectionAuthorized, false);
  assert.equal(repOverlap.curatedSelectionRetained, true);
  assert.equal(repOverlap.eligibility.disjointEvaluationSet, true);
  assert.equal(repOverlap.eligibility.disjointEvaluationCount, 2);
  assert.equal(repOverlap.eligibility.evaluationOverlapAssignments, 2);
  assert.equal(repOverlap.eligibility.maxPairMatchedAssignments, 28);
  assert.equal(repOverlap.eligibility.meetsProvisionalPrerequisites, false);
  assert.ok(repOverlap.eligibility.holdReasons.includes('evaluation_overlap_excluded'));
  assert.ok(repOverlap.eligibility.holdReasons.includes('insufficient_matched_assignments'));
});

test('R6 measurement rule: 30 clean independent matched assignments with disjoint evaluation set still never grants selection permission', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-30clean-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const obs = makeMatchedPairObservations(30, { prefix: 'clean30', trialsPerAssignment: 1 });
  const evalIds = Array.from({ length: 5 }, (_, i) => hex32(`clean-eval-${i}`));

  const v1File = writeJson(work, 'v1-clean30.json', { version: 1, project: PROJECT_ID, observations: obs });
  const evalFile = writeJson(work, 'eval-clean30.json', { version: 1, kind: 'evaluation-set', assignments: evalIds });
  const expectedDigest = crypto.createHash('sha256').update(readFileSync(v1File)).digest('hex');

  const res = runTool(['--observations', v1File, '--evaluation', evalFile]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.equal(res.stderr, '');

  const report = JSON.parse(res.stdout);
  assert.equal(report.validation.v1StoreDigest, expectedDigest);
  assert.equal(report.eligibility.maxPairMatchedAssignments, 30);
  assert.equal(report.v1Summary.repeatObservations, 0);
  assert.equal(report.eligibility.disjointEvaluationSet, true);
  assert.equal(report.eligibility.meetsProvisionalPrerequisites, true);
  assert.equal(report.selectionAuthorized, false);
  assert.equal(report.curatedSelectionRetained, true);
  assert.equal(report.defaultChanged, false);
  assert.ok(
    report.eligibility.holdReasons.includes('selection_permission_never_granted_by_study_report'),
  );
  assert.equal(report.v1Summary.matchedPairs[0].selectionAuthorized, false);

  // Pure V1 store via --stdin also preserves exact raw input digest.
  const rawV1Bytes = readFileSync(v1File);
  const resStdin = runTool(['--stdin'], { input: rawV1Bytes.toString('utf8') });
  assert.equal(resStdin.status, 0, `expected exit 0 on --stdin V1, got ${resStdin.status}: ${resStdin.stderr}`);
  const repStdin = JSON.parse(resStdin.stdout);
  assert.equal(repStdin.validation.v1StoreDigest, expectedDigest);
  assert.equal(repStdin.selectionAuthorized, false);
});

test('unequal trials, blocked runs, compliance failures, stale observations, unpaired configs, and empty ledgers cannot qualify', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-holds-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const evalIds = [hex32('eval-hold-1')];
  const evalFile = writeJson(work, 'eval.json', { version: 1, kind: 'evaluation-set', assignments: evalIds });

  // 30 assignments, but assignment 0 has an extra unmatched trial for A (unequal),
  // assignment 1 has a blocked trial, assignment 2 has mandatory: false,
  // assignment 3 is stale (>90 days old).
  const obs = makeMatchedPairObservations(30, { prefix: 'hold30', trialsPerAssignment: 1 });
  // Extra unmatched trial for assignment 0 on team A
  obs.push(
    makeV1Observation({
      id: hex32('hold30-unmatched-extra'),
      assignment: hex32('hold30-assign-0'),
      trial: hex32('hold30-extra-trial'),
      team: [makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' })],
    }),
  );
  // Make assignment 1 candidate blocked
  const a1Cand = obs.find((o) => o.id === hex32('hold30-b-1-0'));
  a1Cand.outcome = 'blocked';
  // Make assignment 2 candidate mandatory: false
  const a2Cand = obs.find((o) => o.id === hex32('hold30-b-2-0'));
  a2Cand.mandatory = false;
  // Make assignment 3 stale
  const a3Base = obs.find((o) => o.id === hex32('hold30-a-3-0'));
  const a3Cand = obs.find((o) => o.id === hex32('hold30-b-3-0'));
  a3Base.day = '2025-01-01';
  a3Cand.day = '2025-01-01';

  const v1File = writeJson(work, 'v1-holds.json', { version: 1, project: PROJECT_ID, observations: obs });
  const res = runTool(['--observations', v1File, '--evaluation', evalFile]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);

  const report = JSON.parse(res.stdout);
  const pair = report.v1Summary.matchedPairs[0];
  assert.equal(pair.matchedAssignments, 27);
  assert.equal(pair.excluded.incompleteCoverage, 2);
  assert.equal(pair.excluded.stale, 2);
  assert.ok(pair.complianceHolds.includes('incomplete_coverage'));
  assert.ok(pair.complianceHolds.includes('mandatory_failed'));
  assert.equal(report.eligibility.meetsProvisionalPrerequisites, false);
  assert.equal(report.selectionAuthorized, false);

  // Unpaired single configuration (35 distinct assignments, only 1 config) cannot qualify
  const unpairedObs = Array.from({ length: 35 }, (_, i) =>
    makeV1Observation({
      id: hex32(`unpaired-${i}`),
      assignment: hex32(`unpaired-a-${i}`),
      costMicros: 0,
      unit: 'USD',
    }),
  );
  const unpairedFile = writeJson(work, 'unpaired.json', {
    version: 1,
    project: PROJECT_ID,
    observations: unpairedObs,
  });
  const resUnpaired = runTool(['--observations', unpairedFile, '--evaluation', evalFile]);
  assert.equal(resUnpaired.status, 0, `expected exit 0, got ${resUnpaired.status}: ${resUnpaired.stderr}`);
  const repUnpaired = JSON.parse(resUnpaired.stdout);
  assert.equal(repUnpaired.v1Summary.matchedPairs.length, 0);
  assert.equal(repUnpaired.eligibility.maxPairMatchedAssignments, 0);
  assert.equal(repUnpaired.eligibility.meetsProvisionalPrerequisites, false);
  assert.equal(repUnpaired.selectionAuthorized, false);
  assert.ok(repUnpaired.eligibility.holdReasons.includes('no_matched_configuration_pairs'));
  assert.equal(repUnpaired.v1Summary.configurations[0].cost.status, 'measured');
  assert.equal(repUnpaired.v1Summary.configurations[0].cost.medianCostMicros.value, 0);

  // Mismatched rosters (solo developer vs 2-member team on same 30 assignments) cannot form a matched pair
  const mismatchedRosterObs = [];
  for (let i = 0; i < 30; i += 1) {
    const assignment = hex32(`mismatch-roster-a-${i}`);
    const trial = hex32('mismatch-roster-t-0');
    mismatchedRosterObs.push(
      makeV1Observation({
        id: hex32(`mr-solo-${i}`),
        assignment,
        trial,
        team: [makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' })],
      }),
      makeV1Observation({
        id: hex32(`mr-team-${i}`),
        assignment,
        trial,
        team: [
          makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
          makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
        ],
      }),
    );
  }
  const mismatchRosterFile = writeJson(work, 'mismatch-roster.json', {
    version: 1,
    project: PROJECT_ID,
    observations: mismatchedRosterObs,
  });
  const resMismatchRoster = runTool(['--observations', mismatchRosterFile, '--evaluation', evalFile]);
  assert.equal(resMismatchRoster.status, 0, `expected exit 0, got ${resMismatchRoster.status}: ${resMismatchRoster.stderr}`);
  const repMismatchRoster = JSON.parse(resMismatchRoster.stdout);
  assert.equal(repMismatchRoster.v1Summary.matchedPairs.length, 0);
  assert.equal(repMismatchRoster.eligibility.maxPairMatchedAssignments, 0);
  assert.equal(repMismatchRoster.selectionAuthorized, false);

  // Mismatched trial IDs on same assignment cannot count as matched evidence
  const mismatchTrialObs = [
    makeV1Observation({
      id: hex32('mt-a'),
      assignment: hex32('mt-assign-1'),
      trial: hex32('mt-trial-1'),
      team: [makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' })],
    }),
    makeV1Observation({
      id: hex32('mt-b'),
      assignment: hex32('mt-assign-1'),
      trial: hex32('mt-trial-2'),
      team: [makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' })],
    }),
  ];
  const mismatchTrialFile = writeJson(work, 'mismatch-trial.json', {
    version: 1,
    project: PROJECT_ID,
    observations: mismatchTrialObs,
  });
  const resMismatchTrial = runTool(['--observations', mismatchTrialFile, '--evaluation', evalFile]);
  assert.equal(resMismatchTrial.status, 0, `expected exit 0, got ${resMismatchTrial.status}: ${resMismatchTrial.stderr}`);
  const repMismatchTrial = JSON.parse(resMismatchTrial.stdout);
  assert.equal(repMismatchTrial.v1Summary.matchedPairs[0].matchedAssignments, 0);
  assert.equal(repMismatchTrial.v1Summary.matchedPairs[0].excluded.incompleteCoverage, 1);
  assert.ok(repMismatchTrial.v1Summary.matchedPairs[0].complianceHolds.includes('incomplete_coverage'));

  // 35 descriptive attempts (7 phases x 5 attempts) still yield 0 eligible matched assignments
  const manyAttempts = [];
  for (const phase of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      manyAttempts.push({
        phase,
        taskIndex: 1,
        attempt,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 10000,
        outcome: 'passed',
        cost: 'unknown',
      });
    }
  }
  const manyAttemptsFile = writeJson(work, 'many-attempts.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: manyAttempts,
  });
  const resManyAttempts = runTool(['--attempts', manyAttemptsFile, '--evaluation', evalFile]);
  assert.equal(resManyAttempts.status, 0, `expected exit 0, got ${resManyAttempts.status}: ${resManyAttempts.stderr}`);
  const repManyAttempts = JSON.parse(resManyAttempts.stdout);
  assert.equal(repManyAttempts.descriptiveSummary.totalAttempts, 35);
  assert.equal(repManyAttempts.descriptiveSummary.distinctPhases, 7);
  assert.equal(repManyAttempts.descriptiveSummary.distinctTasks, 7);
  assert.equal(repManyAttempts.eligibility.maxPairMatchedAssignments, 0);
  assert.equal(repManyAttempts.selectionAuthorized, false);

  // Empty valid V1 store
  const emptyFile = writeJson(work, 'empty.json', {
    version: 1,
    project: PROJECT_ID,
    observations: [],
  });
  const resEmpty = runTool(['--observations', emptyFile]);
  assert.equal(resEmpty.status, 0, `expected exit 0, got ${resEmpty.status}: ${resEmpty.stderr}`);
  const repEmpty = JSON.parse(resEmpty.stdout);
  assert.equal(repEmpty.disposition, 'descriptive_only');
  assert.equal(repEmpty.selectionAuthorized, false);
  assert.equal(repEmpty.curatedSelectionRetained, true);
  assert.ok(repEmpty.eligibility.holdReasons.includes('no_v1_observations'));
});

test('rejects empty, malformed, unsupported version, free-text, duplicate, and invalid V1 inputs with empty stdout and fixed stderr', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-bad-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const emptyRawFile = join(work, 'zero.json');
  writeFileSync(emptyRawFile, '', 'utf8');

  const dupKeyFile = join(work, 'dupkey.json');
  writeFileSync(dupKeyFile, '{"version":1,"version":1,"kind":"descriptive-attempts","attempts":[]}', 'utf8');

  const nonCanonFile = join(work, 'noncanon.json');
  writeFileSync(
    nonCanonFile,
    '{"version":1,"kind":"descriptive-attempts","attempts":[{"phase":"A","taskIndex":1,"attempt":1.0,"roster":[{"vendor":"codex","model":"gpt-6.3-astra","tier":"most_capable","effort":"high","role":"developer"}],"durationMs":100,"outcome":"passed","cost":"unknown"}]}',
    'utf8',
  );

  const bomFile = join(work, 'bom.json');
  writeFileSync(bomFile, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"version":1,"kind":"descriptive-attempts","attempts":[]}')]));

  const freeTextAttempts = writeJson(work, 'freetext.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'A',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 1000,
        outcome: 'passed',
        cost: 'unknown',
        note: 'secret user prompt',
      },
    ],
  });

  const badPhaseAttempts = writeJson(work, 'badphase.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'H',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 1000,
        outcome: 'passed',
        cost: 'unknown',
      },
    ],
  });

  const knownCostAttempts = writeJson(work, 'knowncost.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 1000,
        outcome: 'passed',
        cost: 0,
      },
    ],
  });

  const dupAttempts = writeJson(work, 'dupattempts.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 1000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 1200,
        outcome: 'passed',
        cost: 'unknown',
      },
    ],
  });

  // Combined ledger mixing V1 observations and descriptiveAttempts must be rejected (Amendment 5)
  const combinedFile = writeJson(work, 'combined-rejected.json', {
    version: 1,
    project: PROJECT_ID,
    evaluationAssignments: null,
    observations: [],
    descriptiveAttempts: [],
  });

  // Missing / null outcome in descriptive attempts and V1 observations must be rejected
  const missingOutcomeAttempt = writeJson(work, 'missing-outcome-attempt.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
        durationMs: 1000,
        outcome: null,
        cost: 'unknown',
      },
    ],
  });

  const missingOutcomeV1 = writeJson(work, 'missing-outcome-v1.json', {
    version: 1,
    project: PROJECT_ID,
    observations: [makeV1Observation({ id: hex32('null-out'), outcome: null })],
  });

  // Invalid V1 observation: unit set with null costMicros and null estimateMicros (caught by released observations.mjs)
  const badV1Unit = writeJson(work, 'badv1-unit.json', {
    version: 1,
    project: PROJECT_ID,
    observations: [makeV1Observation({ id: hex32('bad-unit'), costMicros: null, estimateMicros: null, unit: 'USD' })],
  });

  // Duplicate V1 id (caught by released observations.mjs)
  const dupId = hex32('dup-v1-id');
  const dupV1 = writeJson(work, 'dupv1.json', {
    version: 1,
    project: PROJECT_ID,
    observations: [
      makeV1Observation({ id: dupId, assignment: hex32('a-1') }),
      makeV1Observation({ id: dupId, assignment: hex32('a-2') }),
    ],
  });

  const invalidCases = [
    [[], undefined],
    [['--stdin'], ''],
    [['--stdin'], '{bad json'],
    [['--stdin'], readFileSync(combinedFile, 'utf8')],
    [[combinedFile], undefined],
    [['--observations', combinedFile], undefined],
    [[emptyRawFile], undefined],
    [[dupKeyFile], undefined],
    [['--attempts', nonCanonFile], undefined],
    [['--attempts', bomFile], undefined],
    [['--attempts', freeTextAttempts], undefined],
    [['--attempts', badPhaseAttempts], undefined],
    [['--attempts', knownCostAttempts], undefined],
    [['--attempts', dupAttempts], undefined],
    [['--attempts', missingOutcomeAttempt], undefined],
    [['--observations', missingOutcomeV1], undefined],
    [['--observations', badV1Unit], undefined],
    [['--observations', dupV1], undefined],
    [['--observations', writeJson(work, 'valid-attempts-wrong-flag.json', { version: 1, kind: 'descriptive-attempts', attempts: [] })], undefined],
    [['--stdin'], '{"version":1,"\\u0076ersion":1,"kind":"descriptive-attempts","attempts":[]}'],
    [['--stdin'], '{"version":2.0,"kind":"descriptive-attempts","attempts":[]}'],
  ];

  for (const [args, input] of invalidCases) {
    const res = runTool(args, { input });
    assert.equal(res.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${res.status} (${res.stderr})`);
    assert.equal(res.stdout, '', `expected empty stdout for ${JSON.stringify(args)}`);
    assert.equal(res.stderr, 'invalid\n', `expected fixed stderr 'invalid\\n' for ${JSON.stringify(args)}, got ${JSON.stringify(res.stderr)}`);
  }

  // Unsupported version (including future fields with floats) -> exit 3
  const v2File = writeJson(work, 'v2.json', { version: 2, kind: 'descriptive-attempts', attempts: [] });
  const resV2 = runTool(['--attempts', v2File]);
  assert.equal(resV2.status, 3, `expected exit 3, got ${resV2.status}: ${resV2.stderr}`);
  assert.equal(resV2.stdout, '');
  assert.equal(resV2.stderr, 'unsupported version\n');

  const resV2Float = runTool(['--stdin'], { input: '{"version":2,"futureScore":1.5}' });
  assert.equal(resV2Float.status, 3, `expected exit 3, got ${resV2Float.status}: ${resV2Float.stderr}`);
  assert.equal(resV2Float.stdout, '');
  assert.equal(resV2Float.stderr, 'unsupported version\n');
});

test('never writes private stores, HOME, or leftover temp files, and documents invocation and example input', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-iso-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const fakeHome = join(work, 'home');
  const fakeTmp = join(work, 'tmp');
  mkdirSync(fakeHome, { mode: 0o700 });
  mkdirSync(fakeTmp, { mode: 0o700 });

  const v1File = writeJson(work, 'v1.json', {
    version: 1,
    project: PROJECT_ID,
    observations: [makeV1Observation({ id: hex32('iso-1') })],
  });

  const res = runTool(['--observations', v1File], {
    env: { ...process.env, HOME: fakeHome, TMPDIR: fakeTmp },
  });
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.deepEqual(readdirSync(fakeHome), [], 'must never write to HOME or private stores');
  assert.deepEqual(readdirSync(fakeTmp), [], 'must clean up all temporary validation files');

  const src = readFileSync(toolPath, 'utf8');
  assert.match(src, /Usage:/i, 'must document CLI invocation');
  assert.match(src, /Example input/i, 'must document example input');
  assert.match(src, /SIGKILL|abnormal/i, 'must document interruption cleanup limitation');
});

test('in-repo TMPDIR classifies as environmental exit 4 io error instead of exit 2 invalid for valid V1 stores', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-gitenv-'));
  const repoTmp = mkdtempSync(join(repoRoot, '.tmp-q11e-env-'));
  t.after(() => {
    rmSync(work, { recursive: true, force: true });
    rmSync(repoTmp, { recursive: true, force: true });
  });

  const emptyV1Json = `${JSON.stringify({ version: 1, project: PROJECT_ID, observations: [] })}\n`;
  const emptyV1File = writeJson(work, 'empty-v1.json', {
    version: 1,
    project: PROJECT_ID,
    observations: [],
  });

  // Case 1: valid empty V1 store via --stdin with writable TMPDIR inside this repository
  const resStdin = runTool(['--stdin'], {
    input: emptyV1Json,
    env: { ...process.env, TMPDIR: repoTmp },
  });
  assert.equal(resStdin.status, 4, `expected exit 4 for in-repo TMPDIR via --stdin, got ${resStdin.status}: ${resStdin.stderr}`);
  assert.equal(resStdin.stdout, '');
  assert.equal(resStdin.stderr, 'io error\n');
  assert.deepEqual(readdirSync(repoTmp), [], 'must not create temp directories inside a git work tree');

  // Case 2: valid V1 store via --observations with writable TMPDIR inside this repository
  const resFile = runTool(['--observations', emptyV1File], {
    env: { ...process.env, TMPDIR: repoTmp },
  });
  assert.equal(resFile.status, 4, `expected exit 4 for in-repo TMPDIR via --observations, got ${resFile.status}: ${resFile.stderr}`);
  assert.equal(resFile.stdout, '');
  assert.equal(resFile.stderr, 'io error\n');
  assert.deepEqual(readdirSync(repoTmp), [], 'must not create temp directories inside a git work tree');

  // Case 3: TMPDIR inside a bare git repository (no .git child, caught via git rev-parse)
  const bareRepo = join(work, 'bare.git');
  const gitInit = spawnSync('git', ['init', '--bare', bareRepo], { encoding: 'utf8' });
  assert.equal(gitInit.status, 0, `git init --bare failed: ${gitInit.stderr}`);
  const beforeEntries = readdirSync(bareRepo).sort();
  const resBare = runTool(['--stdin'], {
    input: emptyV1Json,
    env: { ...process.env, TMPDIR: bareRepo },
  });
  assert.equal(resBare.status, 4, `expected exit 4 for bare-repo TMPDIR, got ${resBare.status}: ${resBare.stderr}`);
  assert.equal(resBare.stdout, '');
  assert.equal(resBare.stderr, 'io error\n');
  assert.deepEqual(readdirSync(bareRepo).sort(), beforeEntries, 'must not create temp directories inside a bare git repo');
});

test('R6-S1: descriptive ledger separates distinct taskIndex values in one phase and distinct public models within the same vendor and tier', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-task-model-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const attemptsFile = writeJson(work, 'task-and-model.json', {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: [
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
        ],
        durationMs: 20000,
        outcome: 'failed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 2,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
        ],
        durationMs: 24000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 2,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
        ],
        durationMs: 18000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-carbon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
        ],
        durationMs: 31000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
          {
            vendor: 'codex',
            model: 'gpt-6.3-astra',
            tier: 'most_capable',
            effort: 'high',
            role: 'reviewer',
          },
        ],
        durationMs: 40000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
          {
            vendor: 'codex',
            model: 'gpt-6.2-astra',
            tier: 'most_capable',
            effort: 'high',
            role: 'reviewer',
          },
        ],
        durationMs: 42000,
        outcome: 'rejected',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 10,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
          {
            vendor: 'codex',
            model: 'gpt-6.3-astra',
            tier: 'most_capable',
            effort: 'medium',
            role: 'reviewer',
          },
          {
            vendor: 'claude',
            model: 'claude-opus-5-6',
            tier: 'most_capable',
            effort: 'medium',
            role: 'reviewer',
          },
        ],
        durationMs: 48000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 2,
        attempt: 1,
        roster: [
          {
            vendor: 'antigravity',
            model: 'gemini-4-neon-high',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
          {
            vendor: 'codex',
            model: 'gpt-6.3-astra',
            tier: 'most_capable',
            effort: 'medium',
            role: 'reviewer',
          },
          {
            vendor: 'claude',
            model: 'claude-opus-5-6',
            tier: 'most_capable',
            effort: 'medium',
            role: 'reviewer',
          },
        ],
        durationMs: 46000,
        outcome: 'passed',
        cost: 'unknown',
      },
      {
        phase: 'E',
        taskIndex: 1,
        attempt: 1,
        roster: [
          {
            vendor: 'claude',
            model: 'fable',
            tier: 'most_capable',
            effort: 'high',
            role: 'reviewer',
          },
        ],
        durationMs: 12000,
        outcome: 'passed',
        cost: 'unknown',
      },
    ],
  });

  const res = runTool(['--attempts', attemptsFile]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.equal(res.stderr, '');

  const report = JSON.parse(res.stdout);
  const desc = report.descriptiveSummary;
  assert.equal(desc.totalAttempts, 9);
  assert.equal(desc.distinctPhases, 1);
  assert.equal(desc.distinctTasks, 3);
  assert.equal(desc.repeatAttempts, 1);
  assert.equal(desc.configurations.length, 6);

  const neonSolo = desc.configurations.find(
    (c) => c.roster.length === 1 && c.roster[0].model === 'gemini-4-neon-high',
  );
  assert.ok(neonSolo, 'expected solo gemini-4-neon-high configuration');
  assert.equal(
    neonSolo.configurationKey,
    'antigravity:gemini-4-neon-high:most_capable:high:developer',
  );
  assert.equal(neonSolo.counts.totalAttempts, 3);
  assert.equal(neonSolo.counts.distinctPhases, 1);
  assert.equal(neonSolo.counts.distinctTasks, 2);
  assert.equal(neonSolo.counts.initialAttempts, 2);
  assert.equal(neonSolo.counts.repeatAttempts, 1);
  assert.deepEqual(neonSolo.tasks, [
    { phase: 'E', taskIndex: 1 },
    { phase: 'E', taskIndex: 2 },
  ]);
  assert.equal(neonSolo.taskOutcomes.passedFirstAttempt, 1);
  assert.equal(neonSolo.taskOutcomes.passedAfterRepair, 1);
  assert.equal(neonSolo.taskOutcomes.anyFailedOrRejected, 1);
  assert.equal(neonSolo.taskOutcomes.unresolvedFailedOrRejected, 0);

  const carbonSolo = desc.configurations.find(
    (c) => c.roster.length === 1 && c.roster[0].model === 'gemini-4-carbon-high',
  );
  assert.ok(carbonSolo, 'expected separate solo gemini-4-carbon-high configuration');
  assert.equal(
    carbonSolo.configurationKey,
    'antigravity:gemini-4-carbon-high:most_capable:high:developer',
  );
  assert.equal(carbonSolo.counts.totalAttempts, 1);
  assert.equal(carbonSolo.counts.distinctTasks, 1);
  assert.equal(carbonSolo.taskOutcomes.passedFirstAttempt, 1);

  const team63 = desc.configurations.find(
    (c) => c.roster.length === 2 && c.roster[1].model === 'gpt-6.3-astra',
  );
  const team62 = desc.configurations.find(
    (c) => c.roster.length === 2 && c.roster[1].model === 'gpt-6.2-astra',
  );
  assert.ok(team63, 'expected team with gpt-6.3-astra reviewer');
  assert.ok(team62, 'expected separate team with gpt-6.2-astra reviewer');
  assert.notEqual(team63.configurationKey, team62.configurationKey);
  assert.equal(team63.attribution, 'team');
  assert.equal(team63.individualCreditAllowed, false);
  assert.equal(team62.outcomes.rejected, 1);
  assert.equal(team62.taskOutcomes.unresolvedFailedOrRejected, 1);

  const threeVendorTeam = desc.configurations.find((c) => c.roster.length === 3);
  assert.ok(threeVendorTeam, 'expected 3-vendor intact team with claude headless id');
  assert.equal(
    threeVendorTeam.configurationKey,
    'antigravity:gemini-4-neon-high:most_capable:high:developer|codex:gpt-6.3-astra:most_capable:medium:reviewer|claude:claude-opus-5-6:most_capable:medium:reviewer',
  );
  assert.deepEqual(threeVendorTeam.tasks, [
    { phase: 'E', taskIndex: 2 },
    { phase: 'E', taskIndex: 10 },
  ]);

  const claudeAlias = desc.configurations.find(
    (c) => c.roster.length === 1 && c.roster[0].vendor === 'claude' && c.roster[0].model === 'fable',
  );
  assert.ok(claudeAlias, 'expected claude alias from model-table.md to be accepted');

  // Non-canonical float taskIndex is rejected with exit 2
  const floatTaskRes = runTool(['--stdin'], {
    input:
      '{"version":1,"kind":"descriptive-attempts","attempts":[{"phase":"E","taskIndex":1.0,"attempt":1,"roster":[{"vendor":"antigravity","model":"gemini-4-neon-high","tier":"most_capable","effort":"high","role":"developer"}],"durationMs":1000,"outcome":"passed","cost":"unknown"}]}',
  });
  assert.equal(floatTaskRes.status, 2);
  assert.equal(floatTaskRes.stdout, '');
  assert.equal(floatTaskRes.stderr, 'invalid\n');

  // Validation rejects missing/invalid taskIndex and unlisted/mismatched models
  const badCases = [
    // missing taskIndex
    {
      phase: 'E',
      attempt: 1,
      roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
    // non-positive taskIndex
    {
      phase: 'E',
      taskIndex: 0,
      attempt: 1,
      roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
    // missing model
    {
      phase: 'E',
      taskIndex: 1,
      attempt: 1,
      roster: [{ vendor: 'antigravity', tier: 'most_capable', effort: 'high', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
    // unlisted / free-text model id
    {
      phase: 'E',
      taskIndex: 1,
      attempt: 1,
      roster: [{ vendor: 'antigravity', model: 'my-private-model', tier: 'most_capable', effort: 'high', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
    // bare antigravity family without effort suffix
    {
      phase: 'E',
      taskIndex: 1,
      attempt: 1,
      roster: [{ vendor: 'antigravity', model: 'gemini-4-neon', tier: 'most_capable', effort: 'high', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
    // antigravity model effort suffix disagrees with slot effort
    {
      phase: 'E',
      taskIndex: 1,
      attempt: 1,
      roster: [{ vendor: 'antigravity', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'medium', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
    // cross-vendor model mismatch
    {
      phase: 'E',
      taskIndex: 1,
      attempt: 1,
      roster: [{ vendor: 'codex', model: 'gemini-4-neon-high', tier: 'most_capable', effort: 'high', role: 'developer' }],
      durationMs: 1000,
      outcome: 'passed',
      cost: 'unknown',
    },
  ];

  for (let i = 0; i < badCases.length; i += 1) {
    const f = writeJson(work, `bad-tm-${i}.json`, {
      version: 1,
      kind: 'descriptive-attempts',
      attempts: [badCases[i]],
    });
    const badRes = runTool(['--attempts', f]);
    assert.equal(badRes.status, 2, `expected exit 2 for badCase[${i}], got ${badRes.status}: ${badRes.stderr}`);
    assert.equal(badRes.stdout, '');
    assert.equal(badRes.stderr, 'invalid\n');
  }
});

test('R6-S2: matched team prerequisites follow released allowed team role sequences while keeping descriptive reporting intact', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'q11e-teamroles-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const evalIds = Array.from({ length: 5 }, (_, i) => hex32(`team-role-eval-${i}`));
  const evalFile = writeJson(work, 'eval.json', {
    version: 1,
    kind: 'evaluation-set',
    assignments: evalIds,
  });

  // Disallowed team role sequences: kept in v1Summary.configurations, excluded from matchedPairs / prerequisites
  const disallowedCases = [
    {
      name: 'developer-developer',
      teamA: [
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'developer' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'developer' }),
      ],
    },
    {
      name: 'reviewer-developer-reversed',
      teamA: [
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' }),
      ],
    },
    {
      name: 'developer-reviewer-reviewer-3member',
      teamA: [
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
        makeMember({ vendor: 'claude', model: MODEL_B, version: VER_B, effort: 'medium', role: 'reviewer' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
        makeMember({ vendor: 'claude', model: MODEL_A, version: VER_A, effort: 'medium', role: 'reviewer' }),
      ],
    },
  ];

  for (const c of disallowedCases) {
    const obs = makeMatchedPairObservations(30, {
      prefix: `disallowed-${c.name}`,
      trialsPerAssignment: 1,
      teamA: c.teamA,
      teamB: c.teamB,
    });
    const v1File = writeJson(work, `v1-${c.name}.json`, {
      version: 1,
      project: PROJECT_ID,
      observations: obs,
    });
    const res = runTool(['--observations', v1File, '--evaluation', evalFile]);
    assert.equal(res.status, 0, `${c.name}: expected exit 0, got ${res.status}: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.v1Summary.configurations.length, 2, `${c.name}: descriptive configurations must remain intact`);
    assert.equal(report.v1Summary.matchedPairs.length, 0, `${c.name}: disallowed team shape must be excluded from matchedPairs`);
    assert.equal(report.eligibility.maxPairMatchedAssignments, 0, `${c.name}: maxPairMatchedAssignments must be 0`);
    assert.equal(report.eligibility.meetsProvisionalPrerequisites, false, `${c.name}: must not meet provisional prerequisites`);
    assert.equal(report.disposition, 'descriptive_only', `${c.name}: disposition must remain descriptive_only`);
    assert.equal(report.selectionAuthorized, false);
    assert.equal(report.curatedSelectionRetained, true);
    assert.ok(
      report.eligibility.holdReasons.includes('disallowed_team_role_sequence'),
      `${c.name}: holdReasons must include disallowed_team_role_sequence`,
    );
  }

  // Allowed team role sequences from released constants: pair and satisfy provisional prerequisites (still never authorize selection)
  const allowedCases = [
    {
      name: 'developer-reviewer',
      teamA: [
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'reviewer' }),
      ],
    },
    {
      name: 'planner-developer',
      teamA: [
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'planner' }),
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_R, version: VER_R, effort: 'high', role: 'planner' }),
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' }),
      ],
    },
    {
      name: 'developer-designer',
      teamA: [
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'claude', model: MODEL_R, version: VER_R, effort: 'medium', role: 'designer' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'high', role: 'developer' }),
        makeMember({ vendor: 'claude', model: MODEL_R, version: VER_R, effort: 'medium', role: 'designer' }),
      ],
    },
    {
      name: 'reviewer-reviewer-specialist',
      teamA: [
        makeMember({ vendor: 'codex', model: MODEL_A, version: VER_A, effort: 'medium', role: 'reviewer' }),
        makeMember({ vendor: 'claude', model: MODEL_R, version: VER_R, effort: 'medium', role: 'reviewer' }),
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'specialist' }),
      ],
      teamB: [
        makeMember({ vendor: 'codex', model: MODEL_B, version: VER_B, effort: 'medium', role: 'reviewer' }),
        makeMember({ vendor: 'claude', model: MODEL_R, version: VER_R, effort: 'medium', role: 'reviewer' }),
        makeMember({ vendor: 'antigravity', model: MODEL_A, version: VER_A, effort: 'high', role: 'specialist' }),
      ],
    },
  ];

  for (const c of allowedCases) {
    const obs = makeMatchedPairObservations(30, {
      prefix: `allowed-${c.name}`,
      trialsPerAssignment: 1,
      teamA: c.teamA,
      teamB: c.teamB,
    });
    const v1File = writeJson(work, `v1-allowed-${c.name}.json`, {
      version: 1,
      project: PROJECT_ID,
      observations: obs,
    });
    const res = runTool(['--observations', v1File, '--evaluation', evalFile]);
    assert.equal(res.status, 0, `${c.name}: expected exit 0, got ${res.status}: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.v1Summary.matchedPairs.length, 1, `${c.name}: allowed team sequence must form a matched pair`);
    assert.equal(report.v1Summary.matchedPairs[0].matchedAssignments, 30);
    assert.equal(report.v1Summary.matchedPairs[0].attribution, 'team');
    assert.equal(report.v1Summary.matchedPairs[0].individualCreditAllowed, false);
    assert.equal(report.eligibility.meetsProvisionalPrerequisites, true, `${c.name}: allowed team sequence should meet prerequisites`);
    assert.equal(report.disposition, 'provisional_threshold_met_selection_withheld');
    assert.equal(report.selectionAuthorized, false);
    assert.equal(report.curatedSelectionRetained, true);
  }

  // General reviewer permutation remains excluded from matchedPairs even though [reviewer, reviewer] is an allowed role sequence
  const permObs = makeMatchedPairObservations(30, {
    prefix: 'rev-perm',
    trialsPerAssignment: 1,
    teamA: [
      makeMember({ vendor: 'codex', model: MODEL_A, version: VER_A, effort: 'medium', role: 'reviewer' }),
      makeMember({ vendor: 'claude', model: MODEL_B, version: VER_B, effort: 'medium', role: 'reviewer' }),
    ],
    teamB: [
      makeMember({ vendor: 'claude', model: MODEL_B, version: VER_B, effort: 'medium', role: 'reviewer' }),
      makeMember({ vendor: 'codex', model: MODEL_A, version: VER_A, effort: 'medium', role: 'reviewer' }),
    ],
  });
  const permFile = writeJson(work, 'v1-rev-perm.json', {
    version: 1,
    project: PROJECT_ID,
    observations: permObs,
  });
  const resPerm = runTool(['--observations', permFile, '--evaluation', evalFile]);
  assert.equal(resPerm.status, 0, `rev-perm: expected exit 0, got ${resPerm.status}: ${resPerm.stderr}`);
  const repPerm = JSON.parse(resPerm.stdout);
  assert.equal(repPerm.v1Summary.configurations.length, 2);
  assert.equal(repPerm.v1Summary.matchedPairs.length, 0);
  assert.equal(repPerm.eligibility.meetsProvisionalPrerequisites, false);
  assert.equal(repPerm.selectionAuthorized, false);
});

test('descriptive ledgers accept the full headless id of a model in no tier, and ids that left the table', () => {
  const run = (model, vendor = 'claude') => runTool(['--stdin'], {
    input: JSON.stringify({
      version: 1,
      kind: 'descriptive-attempts',
      attempts: [{
        phase: 'E', taskIndex: 1, attempt: 1, durationMs: 1000, outcome: 'passed', cost: 'unknown',
        roster: [{ vendor, model, tier: 'most_capable', effort: 'medium', role: 'reviewer' }],
      }],
    }),
  }).status;
  assert.equal(run('claude-fable-5-2'), 0);
  assert.equal(run('claude-fable-0-0'), 2);
  for (const id of ['claude-opus-5-5', 'claude-sonnet-5-5']) assert.equal(run(id), 0, id);
  for (const id of ['gemini-3.8-flash-medium', 'gemini-4-argon-medium']) assert.equal(run(id, 'antigravity'), 0, id);
});
