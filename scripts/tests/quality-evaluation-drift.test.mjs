// Tests and reusable synthetic fixture for Stage 16B paired evaluation drift monitor.
// Exports createSyntheticDriftInput without registering tests when imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyntheticSealInput } from './quality-evaluation-seal.test.mjs';
import { evaluateSeal, normalizeContent, sha256Hex } from '../quality/evaluation-seal.mjs';
import {
  DRIFT_POLICY_ID,
  DRIFT_POOL,
  DRIFT_VERSION,
  EFFORT_DEVIATION_THRESHOLD,
  InvalidDriftInputError,
  REQUIRED_REPEATS,
  baselineDigest,
  evaluateDrift,
  evaluateDriftJson
} from '../quality/evaluation-drift.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'evaluation-drift.mjs');

function localSha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function createSyntheticDriftInput(options = {}) {
  const sealInput = options.sealInput ?? createSyntheticSealInput({
    casesPerPool: options.casesPerPool,
    auditMode: options.auditMode
  });
  const sealReceipt = evaluateSeal(sealInput);
  if (!sealReceipt.sealed) {
    throw new Error('Synthetic drift fixture requires a sealable 16A input.');
  }

  const truthById = new Map(sealInput.truth.map((t) => [t.id, t.fault]));
  const poolCases = sealInput.cases.filter((c) => c.pool === DRIFT_POOL);
  const defaultSteps = options.defaultSteps ?? 10;

  const baseline = [];
  const candidate = [];

  for (const repeat of REQUIRED_REPEATS) {
    for (const c of poolCases) {
      const fault = truthById.get(c.id);
      const checkDigest = sha256Hex(c.check);
      const steps = Math.min(defaultSteps, c.budget);
      const baseAlert = options.baselineAlertFn ? options.baselineAlertFn(c, fault, repeat) : fault;
      const candAlert = options.candidateAlertFn ? options.candidateAlertFn(c, fault, repeat) : baseAlert;
      baseline.push({
        id: c.id,
        checkDigest,
        repeat,
        budget: c.budget,
        steps,
        alert: baseAlert
      });
      candidate.push({
        id: c.id,
        checkDigest,
        repeat,
        budget: c.budget,
        steps,
        alert: candAlert
      });
    }
  }

  return {
    version: DRIFT_VERSION,
    sealInput,
    manifestDigest: sealReceipt.manifestDigest,
    baselineDigest: baselineDigest(baseline),
    baseline,
    candidate
  };
}

function runCli(stdinInput, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      input: stdinInput,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? ''),
      stderr: Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? '')
    };
  }
}

function assertNoSensitiveLeak(report, sealInput, secretSentinels = []) {
  const text = JSON.stringify(report);
  assert.equal(/"fault"\s*:\s*(true|false)/.test(text), false, 'Report must not expose fault ground truth.');
  assert.equal(text.includes(sealInput.cases[0].task), false, 'Report must not expose raw task text.');
  assert.equal(text.includes(sealInput.cases[0].patch), false, 'Report must not expose raw patch text.');
  assert.equal(text.includes(sealInput.cases[0].check), false, 'Report must not expose raw check text.');
  assert.equal(text.includes(sealInput.history[0].entries[0].task), false, 'Report must not expose history text.');
  for (const sentinel of secretSentinels) {
    assert.equal(text.includes(sentinel), false, 'Report must not expose secret sentinel.');
  }
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

if (isDirectRun(import.meta.url)) {
  test('R2-S1: valid stable control passes with CLI parity, pinned 16A commitments, and no leaks', () => {
    const input = createSyntheticDriftInput();
    const report = evaluateDrift(input);

    assert.equal(report.version, DRIFT_VERSION);
    assert.equal(report.policy, DRIFT_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.custodianPinning, 'external_custodian_assumed_unverified');
    assert.equal(report.preflight.applied, false);
    assert.equal(report.seal.sealed, true);
    assert.equal(report.seal.manifestDigestMatched, true);
    assert.equal(report.seal.actualManifestDigest, input.manifestDigest);
    assert.equal(report.seal.pool, DRIFT_POOL);
    assert.match(report.seal.poolDigest, /^[a-f0-9]{64}$/);
    assert.ok(report.seal.commitments && typeof report.seal.commitments.casesDigest === 'string');
    assert.equal(report.baseline.digestMatched, true);
    assert.equal(report.baseline.actualBaselineDigest, input.baselineDigest);
    assert.match(report.observationsDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(report.exposedReservedPools, []);
    assert.deepEqual(report.issues, []);

    assert.equal(report.summary.sealedPoolCases, 30);
    assert.equal(report.summary.faultCases, 15);
    assert.equal(report.summary.cleanCases, 15);
    assert.equal(report.summary.lostCount, 0);
    assert.equal(report.summary.gainedCount, 0);
    assert.equal(report.summary.baselineCleanAlertCount, 0);
    assert.equal(report.summary.candidateCleanAlertCount, 0);
    assert.equal(report.summary.unstableBaselineCount, 0);
    assert.equal(report.summary.unstableCandidateCount, 0);
    assert.deepEqual(report.identities.lostIds, []);
    assert.deepEqual(report.identities.gainedIds, []);
    assert.equal(report.identities.retainedAllRepeatsIds.length, 15);

    for (const r of ['1', '2']) {
      const rep = report.repeats[r];
      assert.equal(rep.pairedCases, 30);
      assert.equal(rep.counts.retained, 15);
      assert.equal(rep.counts.lost, 0);
      assert.equal(rep.counts.gained, 0);
      assert.equal(rep.counts.baselineCleanAlerts, 0);
      assert.equal(rep.counts.candidateCleanAlerts, 0);
      assert.equal(rep.effort.comparable, true);
      assert.equal(rep.effort.baselineTotalSteps, 300);
      assert.equal(rep.effort.candidateTotalSteps, 300);
      assert.equal(rep.effort.absDiffSteps, 0);
      assert.equal(rep.effort.deviationRatio, 0);
      assert.deepEqual(rep.effort.deviationRational, { numerator: '0', denominator: '300' });
      assert.equal(rep.effort.threshold, EFFORT_DEVIATION_THRESHOLD);
      assert.equal(rep.effort.exceedsThreshold, false);
    }

    assertNoSensitiveLeak(report, input.sealInput);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S1: reports gained IDs without double counting when candidate improves stably without losses', () => {
    const input = createSyntheticDriftInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-16B-case-01' && c.id !== 'syn-16B-case-03',
      candidateAlertFn: (_c, fault) => fault
    });
    const report = evaluateDrift(input);

    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.deepEqual(report.issues, []);
    assert.deepEqual(report.identities.lostIds, []);
    assert.deepEqual(report.identities.gainedIds, ['syn-16B-case-01', 'syn-16B-case-03']);
    assert.equal(report.summary.gainedCount, 2);
    assert.equal(report.repeats['1'].counts.gained, 2);
    assert.equal(report.repeats['2'].counts.gained, 2);
    assert.deepEqual(report.repeats['1'].identities.gainedIds, ['syn-16B-case-01', 'syn-16B-case-03']);
    assert.deepEqual(report.repeats['2'].identities.gainedIds, ['syn-16B-case-01', 'syn-16B-case-03']);
  });

  test('R2-S1: reverse order invariance across sealInput, baseline, and candidate', () => {
    const original = createSyntheticDriftInput();
    const reversed = createSyntheticDriftInput();

    reversed.sealInput.cases.reverse();
    reversed.sealInput.truth.reverse();
    reversed.sealInput.labels.reverse();
    reversed.sealInput.labels[0].values.reverse();
    reversed.sealInput.labels[1].values.reverse();
    reversed.sealInput.history.reverse();
    for (const h of reversed.sealInput.history) h.entries.reverse();
    reversed.sealInput.audit.reports.reverse();
    reversed.baseline.reverse();
    reversed.candidate.reverse();

    assert.equal(baselineDigest(original.baseline), baselineDigest(reversed.baseline));

    const r1 = evaluateDrift(original);
    const r2 = evaluateDrift(reversed);
    assert.equal(r1.passed, true);
    assert.equal(r2.passed, true);
    assert.equal(r1.observationsDigest, r2.observationsDigest);
    assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  });

  test('R2-S1 and R2-S2: exact 10% effort boundary passes (+10% and -10%) and 1 step beyond withholds', () => {
    // Baseline total per repeat is 30 * 10 = 300; exact 10% is +-30 steps.
    const exactPlus = createSyntheticDriftInput();
    // Increase 15 cases with budget >= 12 by +2 steps each in both repeats => +30 steps (330/300 = +10%)
    let remaining = 30;
    for (const row of exactPlus.candidate.filter((r) => r.repeat === 1)) {
      const room = row.budget - row.steps;
      const add = Math.min(room, remaining);
      row.steps += add;
      remaining -= add;
    }
    assert.equal(remaining, 0);
    const rPlus = evaluateDrift(exactPlus);
    assert.equal(rPlus.passed, true);
    assert.equal(rPlus.status, 'measured');
    assert.equal(rPlus.repeats['1'].effort.baselineTotalSteps, 300);
    assert.equal(rPlus.repeats['1'].effort.candidateTotalSteps, 330);
    assert.deepEqual(rPlus.repeats['1'].effort.deviationRational, { numerator: '30', denominator: '300' });
    assert.equal(rPlus.repeats['1'].effort.exceedsThreshold, false);

    // Add 1 more step (+31/300 > 10%) => withhold on repeat 1 only
    const overPlus = structuredClone(exactPlus);
    const extraTarget = overPlus.candidate.find((r) => r.repeat === 1 && r.steps < r.budget);
    extraTarget.steps += 1;
    const rOverPlus = evaluateDrift(overPlus);
    assert.equal(rOverPlus.passed, false);
    assert.equal(rOverPlus.status, 'withheld');
    assert.equal(rOverPlus.repeats['1'].effort.candidateTotalSteps, 331);
    assert.deepEqual(rOverPlus.repeats['1'].effort.deviationRational, { numerator: '31', denominator: '300' });
    assert.equal(rOverPlus.repeats['1'].effort.exceedsThreshold, true);
    assert.equal(rOverPlus.repeats['2'].effort.exceedsThreshold, false);
    assert.ok(rOverPlus.issues.some((i) => i.code === 'effort_deviation_exceeded' && i.repeat === 1));

    // Exact -10% (-30/300) in repeat 2 passes
    const exactMinus = createSyntheticDriftInput();
    for (let i = 0; i < 30; i += 1) {
      exactMinus.candidate.filter((r) => r.repeat === 2)[i].steps -= 1;
    }
    const rMinus = evaluateDrift(exactMinus);
    assert.equal(rMinus.passed, true);
    assert.equal(rMinus.repeats['2'].effort.candidateTotalSteps, 270);
    assert.deepEqual(rMinus.repeats['2'].effort.deviationRational, { numerator: '30', denominator: '300' });
    assert.equal(rMinus.repeats['2'].effort.exceedsThreshold, false);

    // -31/300 (>10% decrease) in repeat 2 withholds
    const overMinus = structuredClone(exactMinus);
    overMinus.candidate.find((r) => r.repeat === 2 && r.steps > 1).steps -= 1;
    const rOverMinus = evaluateDrift(overMinus);
    assert.equal(rOverMinus.passed, false);
    assert.equal(rOverMinus.repeats['2'].effort.candidateTotalSteps, 269);
    assert.equal(rOverMinus.repeats['2'].effort.exceedsThreshold, true);
    assert.ok(rOverMinus.issues.some((i) => i.code === 'effort_deviation_exceeded' && i.repeat === 2));

    // Exact BigInt boundary when per-repeat step sums exceed Number.MAX_SAFE_INTEGER
    const largeSeal = createSyntheticSealInput();
    const bigBudget = 8_000_000_000_000_000;
    const bigBaseSteps = 5_000_000_000_000_000; // 30 * 5e15 = 1.5e17 > MAX_SAFE_INTEGER
    for (const c of largeSeal.cases) {
      if (c.pool === DRIFT_POOL) c.budget = bigBudget;
    }
    const largeExact = createSyntheticDriftInput({ sealInput: largeSeal, defaultSteps: bigBaseSteps });
    for (const row of largeExact.candidate.filter((r) => r.repeat === 1)) {
      row.steps = bigBaseSteps + 500_000_000_000_000; // exact +10%
    }
    const rLargeExact = evaluateDrift(largeExact);
    assert.equal(rLargeExact.passed, true);
    assert.equal(rLargeExact.repeats['1'].effort.exceedsThreshold, false);
    assert.equal(rLargeExact.repeats['1'].effort.deviationRational.numerator, '15000000000000000');
    assert.equal(rLargeExact.repeats['1'].effort.deviationRational.denominator, '150000000000000000');
    assert.doesNotThrow(() => JSON.stringify(rLargeExact));

    const largeOver = structuredClone(largeExact);
    largeOver.candidate.find((r) => r.repeat === 1).steps += 1; // +1 step over exact 10%
    const rLargeOver = evaluateDrift(largeOver);
    assert.equal(rLargeOver.passed, false);
    assert.equal(rLargeOver.repeats['1'].effort.exceedsThreshold, true);
    assert.equal(rLargeOver.repeats['1'].effort.deviationRational.numerator, '15000000000000001');
  });

  test('R2-S1: evaluateDrift and baselineDigest do not mutate caller inputs', () => {
    const input = createSyntheticDriftInput();
    const snapshot = structuredClone(input);

    const d = baselineDigest(input.baseline);
    assert.equal(d, input.baselineDigest);
    const report = evaluateDrift(input);
    assert.equal(report.passed, true);
    assert.deepEqual(input, snapshot);
  });

  test('R2-S2: explicit withheld upstream receipt refuses with exit 1 echoing only status, digest, and reason', () => {
    const receiptDigest = localSha256('withheld-upstream-seal-receipt-v1');
    const withheldInput = {
      version: 1,
      status: 'withheld',
      receiptDigest
    };
    const report = evaluateDrift(withheldInput);

    assert.equal(report.version, 1);
    assert.equal(report.policy, DRIFT_POLICY_ID);
    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.receiptDigest, receiptDigest);
    assert.equal(report.reason, 'upstream_seal_withheld');
    assert.deepEqual(report.issues, [{ code: 'upstream_seal_withheld', receiptDigest }]);
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'repeats'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'identities'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'seal'), false);

    const cli = runCli(JSON.stringify(withheldInput));
    assert.equal(cli.status, 1);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S2: separate repeat evaluation never pools repeats to hide effort or detection failure', () => {
    // Repeat 1 is +15% (+45 steps via larger budgets), repeat 2 is -15% (-45 steps): pooled diff is 0, must withhold both repeats
    const sealInput = createSyntheticSealInput();
    for (const c of sealInput.cases) {
      if (c.pool === DRIFT_POOL) c.budget = 20;
    }
    const pooled = createSyntheticDriftInput({ sealInput, defaultSteps: 10 });
    let addRem = 45;
    for (const row of pooled.candidate.filter((r) => r.repeat === 1)) {
      const add = Math.min(2, addRem);
      row.steps += add;
      addRem -= add;
    }
    let subRem = 45;
    for (const row of pooled.candidate.filter((r) => r.repeat === 2)) {
      const sub = Math.min(2, subRem);
      row.steps -= sub;
      subRem -= sub;
    }
    const rPooled = evaluateDrift(pooled);
    assert.equal(rPooled.passed, false);
    assert.ok(rPooled.issues.some((i) => i.code === 'effort_deviation_exceeded' && i.repeat === 1));
    assert.ok(rPooled.issues.some((i) => i.code === 'effort_deviation_exceeded' && i.repeat === 2));

    // Critical loss in repeat 2 only (repeat 1 passes)
    const lossRepeat2 = createSyntheticDriftInput();
    const targetRow = lossRepeat2.candidate.find((r) => r.id === 'syn-16B-case-01' && r.repeat === 2);
    targetRow.alert = false;
    const rLoss2 = evaluateDrift(lossRepeat2);
    assert.equal(rLoss2.passed, false);
    assert.deepEqual(rLoss2.repeats['1'].identities.lostIds, []);
    assert.deepEqual(rLoss2.repeats['2'].identities.lostIds, ['syn-16B-case-01']);
    assert.deepEqual(rLoss2.identities.lostIds, ['syn-16B-case-01']);
    assert.ok(rLoss2.issues.some((i) => i.code === 'critical_detection_loss' && i.caseId === 'syn-16B-case-01' && i.repeat === 2));
    assert.ok(rLoss2.issues.some((i) => i.code === 'repeat_instability' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-01'));
  });

  test('R2-S2: critical loss masked by two gains still withholds and reports both lost and gained IDs without double counting', () => {
    const input = createSyntheticDriftInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-16B-case-03' && c.id !== 'syn-16B-case-05',
      candidateAlertFn: (c, fault) => fault && c.id !== 'syn-16B-case-01'
    });
    const report = evaluateDrift(input);

    assert.equal(report.passed, false);
    assert.equal(report.status, 'withheld');
    assert.deepEqual(report.identities.lostIds, ['syn-16B-case-01']);
    assert.deepEqual(report.identities.gainedIds, ['syn-16B-case-03', 'syn-16B-case-05']);
    assert.equal(report.summary.lostCount, 1);
    assert.equal(report.summary.gainedCount, 2);
    assert.equal(report.repeats['1'].counts.baselineDetections, 13);
    assert.equal(report.repeats['1'].counts.candidateDetections, 14);
    assert.ok(report.issues.some((i) => i.code === 'critical_detection_loss' && i.caseId === 'syn-16B-case-01' && i.repeat === 1));
    assert.ok(report.issues.some((i) => i.code === 'critical_detection_loss' && i.caseId === 'syn-16B-case-01' && i.repeat === 2));

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 1);
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S2: detects swapped IDs (within 16B and cross-pool) and unrecognized checkDigest', () => {
    const swapped = createSyntheticDriftInput();
    const rowA = swapped.candidate.find((r) => r.id === 'syn-16B-case-01' && r.repeat === 1);
    const rowB = swapped.candidate.find((r) => r.id === 'syn-16B-case-02' && r.repeat === 1);
    const tmp = rowA.checkDigest;
    rowA.checkDigest = rowB.checkDigest;
    rowB.checkDigest = tmp;

    const rSwapped = evaluateDrift(swapped);
    assert.equal(rSwapped.passed, false);
    assert.ok(
      rSwapped.issues.some(
        (i) =>
          i.code === 'swapped_case_id' &&
          i.arm === 'candidate' &&
          i.caseId === 'syn-16B-case-01' &&
          i.matchedCaseId === 'syn-16B-case-02' &&
          i.repeat === 1
      )
    );
    assert.ok(
      rSwapped.issues.some(
        (i) =>
          i.code === 'swapped_case_id' &&
          i.arm === 'candidate' &&
          i.caseId === 'syn-16B-case-02' &&
          i.matchedCaseId === 'syn-16B-case-01' &&
          i.repeat === 1
      )
    );

    const crossPoolSwap = createSyntheticDriftInput();
    const case13B = crossPoolSwap.sealInput.cases.find((c) => c.pool === '13B');
    crossPoolSwap.candidate.find((r) => r.id === 'syn-16B-case-01' && r.repeat === 2).checkDigest = sha256Hex(case13B.check);
    const rCross = evaluateDrift(crossPoolSwap);
    assert.equal(rCross.passed, false);
    assert.ok(
      rCross.issues.some(
        (i) =>
          i.code === 'swapped_case_id' &&
          i.caseId === 'syn-16B-case-01' &&
          i.matchedCaseId === case13B.id &&
          i.repeat === 2
      )
    );

    const wrongCheck = createSyntheticDriftInput();
    wrongCheck.candidate.find((r) => r.id === 'syn-16B-case-03' && r.repeat === 1).checkDigest = localSha256('tampered-check');
    const rWrong = evaluateDrift(wrongCheck);
    assert.equal(rWrong.passed, false);
    assert.ok(
      rWrong.issues.some(
        (i) => i.code === 'check_digest_mismatch' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-03' && i.repeat === 1
      )
    );

    // Normalized check digest must NOT satisfy raw checkDigest binding
    const normCheck = createSyntheticDriftInput();
    const case03 = normCheck.sealInput.cases.find((c) => c.id === 'syn-16B-case-03');
    normCheck.candidate.find((r) => r.id === 'syn-16B-case-03' && r.repeat === 2).checkDigest = sha256Hex(
      normalizeContent(case03.check)
    );
    const rNormCheck = evaluateDrift(normCheck);
    assert.equal(rNormCheck.passed, false);
    assert.ok(
      rNormCheck.issues.some(
        (i) => i.code === 'check_digest_mismatch' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-03' && i.repeat === 2
      )
    );
  });

  test('R2-S2: stops on repeat instability in candidate or baseline even without detection loss', () => {
    // Flaky gain in candidate (baseline missed in both repeats, candidate hit r1 and missed r2)
    const flakyCand = createSyntheticDriftInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-16B-case-01',
      candidateAlertFn: (c, fault, repeat) => (c.id === 'syn-16B-case-01' ? repeat === 1 : fault)
    });
    const rFlakyCand = evaluateDrift(flakyCand);
    assert.equal(rFlakyCand.passed, false);
    assert.deepEqual(rFlakyCand.identities.lostIds, []);
    assert.deepEqual(rFlakyCand.identities.unstableCandidateIds, ['syn-16B-case-01']);
    assert.ok(rFlakyCand.issues.some((i) => i.code === 'repeat_instability' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-01'));

    // Flaky baseline mirrored by candidate (no loss in either repeat, still unstable)
    const flakyBase = createSyntheticDriftInput({
      baselineAlertFn: (c, fault, repeat) => (c.id === 'syn-16B-case-03' ? repeat === 1 : fault),
      candidateAlertFn: (c, fault, repeat) => (c.id === 'syn-16B-case-03' ? repeat === 1 : fault)
    });
    const rFlakyBase = evaluateDrift(flakyBase);
    assert.equal(rFlakyBase.passed, false);
    assert.deepEqual(rFlakyBase.identities.unstableBaselineIds, ['syn-16B-case-03']);
    assert.deepEqual(rFlakyBase.identities.unstableCandidateIds, ['syn-16B-case-03']);
    assert.ok(rFlakyBase.issues.some((i) => i.code === 'repeat_instability' && i.arm === 'baseline' && i.caseId === 'syn-16B-case-03'));
    assert.ok(rFlakyBase.issues.some((i) => i.code === 'repeat_instability' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-03'));
  });

  test('R2-S2: stops on clean alert in baseline, candidate, or both arms', () => {
    const candClean = createSyntheticDriftInput();
    candClean.candidate.find((r) => r.id === 'syn-16B-case-02' && r.repeat === 1).alert = true;
    const rCand = evaluateDrift(candClean);
    assert.equal(rCand.passed, false);
    assert.deepEqual(rCand.identities.candidateCleanAlertIds, ['syn-16B-case-02']);
    assert.ok(rCand.issues.some((i) => i.code === 'clean_alert' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-02' && i.repeat === 1));

    const bothClean = createSyntheticDriftInput({
      baselineAlertFn: (c, fault) => fault || c.id === 'syn-16B-case-04',
      candidateAlertFn: (c, fault) => fault || c.id === 'syn-16B-case-04'
    });
    const rBoth = evaluateDrift(bothClean);
    assert.equal(rBoth.passed, false);
    assert.deepEqual(rBoth.identities.baselineCleanAlertIds, ['syn-16B-case-04']);
    assert.deepEqual(rBoth.identities.candidateCleanAlertIds, ['syn-16B-case-04']);
    assert.ok(rBoth.issues.some((i) => i.code === 'clean_alert' && i.arm === 'baseline' && i.caseId === 'syn-16B-case-04'));
    assert.ok(rBoth.issues.some((i) => i.code === 'clean_alert' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-04'));
  });

  test('R2-S2: stops on orphan, missing pair, duplicate, out-of-pool, and unknown observations', () => {
    // Orphan candidate observation (missing in baseline)
    const orphan = createSyntheticDriftInput();
    orphan.baseline = orphan.baseline.filter((r) => !(r.id === 'syn-16B-case-05' && r.repeat === 1));
    orphan.baselineDigest = baselineDigest(orphan.baseline);
    const rOrphan = evaluateDrift(orphan);
    assert.equal(rOrphan.passed, false);
    assert.ok(rOrphan.issues.some((i) => i.code === 'orphan_observation' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-05' && i.repeat === 1));

    // Missing in both arms
    const missingBoth = createSyntheticDriftInput();
    missingBoth.baseline = missingBoth.baseline.filter((r) => !(r.id === 'syn-16B-case-06' && r.repeat === 2));
    missingBoth.candidate = missingBoth.candidate.filter((r) => !(r.id === 'syn-16B-case-06' && r.repeat === 2));
    missingBoth.baselineDigest = baselineDigest(missingBoth.baseline);
    const rMissing = evaluateDrift(missingBoth);
    assert.equal(rMissing.passed, false);
    assert.ok(rMissing.issues.some((i) => i.code === 'missing_observation' && i.arm === 'baseline' && i.caseId === 'syn-16B-case-06' && i.repeat === 2));
    assert.ok(rMissing.issues.some((i) => i.code === 'missing_observation' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-06' && i.repeat === 2));

    // Duplicate observation in candidate
    const dup = createSyntheticDriftInput();
    dup.candidate.push(structuredClone(dup.candidate[0]));
    const rDup = evaluateDrift(dup);
    assert.equal(rDup.passed, false);
    assert.ok(rDup.issues.some((i) => i.code === 'duplicate_observation' && i.arm === 'candidate' && i.caseId === dup.candidate[0].id && i.repeat === dup.candidate[0].repeat));

    // Out-of-pool (13B) observation in candidate
    const outPool = createSyntheticDriftInput();
    const case13B = outPool.sealInput.cases.find((c) => c.pool === '13B');
    outPool.candidate.push({
      id: case13B.id,
      checkDigest: sha256Hex(case13B.check),
      repeat: 1,
      budget: case13B.budget,
      steps: 5,
      alert: true
    });
    const rOutPool = evaluateDrift(outPool);
    assert.equal(rOutPool.passed, false);
    assert.ok(rOutPool.issues.some((i) => i.code === 'out_of_pool_case' && i.arm === 'candidate' && i.caseId === case13B.id && i.pool === '13B'));

    // Unknown case ID in candidate
    const unknown = createSyntheticDriftInput();
    unknown.candidate.push({
      id: 'syn-unknown-case-99',
      checkDigest: localSha256('unknown-check'),
      repeat: 1,
      budget: 10,
      steps: 5,
      alert: false
    });
    const rUnknown = evaluateDrift(unknown);
    assert.equal(rUnknown.passed, false);
    assert.ok(rUnknown.issues.some((i) => i.code === 'unknown_case' && i.arm === 'candidate' && i.caseId === 'syn-unknown-case-99'));
  });

  test('R2-S2: stops on changed baselineDigest, manifestDigest mismatch, budget mismatch, steps > budget, unknown effort, and unsafe 16A seal', () => {
    // Changed baseline digest (baseline row mutated after pinning)
    const changedBase = createSyntheticDriftInput();
    changedBase.baseline[0].steps = changedBase.baseline[0].steps - 1;
    const rChangedBase = evaluateDrift(changedBase);
    assert.equal(rChangedBase.passed, false);
    assert.equal(rChangedBase.baseline.digestMatched, false);
    assert.ok(rChangedBase.issues.some((i) => i.code === 'baseline_digest_mismatch'));

    // Manifest digest mismatch (sealInput role changed while keeping old pinned manifestDigest)
    const badManifest = createSyntheticDriftInput();
    badManifest.sealInput.roles.custodian = 'syn-custodian-tampered';
    const rBadManifest = evaluateDrift(badManifest);
    assert.equal(rBadManifest.passed, false);
    assert.equal(rBadManifest.seal.manifestDigestMatched, false);
    assert.ok(rBadManifest.issues.some((i) => i.code === 'manifest_digest_mismatch'));

    // Nonmatching budget in candidate
    const badBudget = createSyntheticDriftInput();
    badBudget.candidate[0].budget += 1;
    const rBadBudget = evaluateDrift(badBudget);
    assert.equal(rBadBudget.passed, false);
    assert.ok(rBadBudget.issues.some((i) => i.code === 'budget_mismatch' && i.arm === 'candidate' && i.caseId === badBudget.candidate[0].id));

    // Steps exceeding budget in candidate
    const overSteps = createSyntheticDriftInput();
    overSteps.candidate[0].steps = overSteps.candidate[0].budget + 1;
    const rOverSteps = evaluateDrift(overSteps);
    assert.equal(rOverSteps.passed, false);
    assert.ok(rOverSteps.issues.some((i) => i.code === 'steps_exceed_budget' && i.arm === 'candidate' && i.caseId === overSteps.candidate[0].id));

    // Missing or unknown effort (null and 'unknown')
    const nullSteps = createSyntheticDriftInput();
    nullSteps.candidate[0].steps = null;
    const rNullSteps = evaluateDrift(nullSteps);
    assert.equal(rNullSteps.passed, false);
    assert.ok(rNullSteps.issues.some((i) => i.code === 'missing_or_unknown_effort' && i.arm === 'candidate' && i.caseId === nullSteps.candidate[0].id));

    const unknownSteps = createSyntheticDriftInput();
    unknownSteps.baseline[1].steps = 'unknown';
    const rUnknownSteps = evaluateDrift(unknownSteps);
    assert.equal(rUnknownSteps.passed, false);
    assert.ok(rUnknownSteps.issues.some((i) => i.code === 'missing_or_unknown_effort' && i.arm === 'baseline' && i.caseId === unknownSteps.baseline[1].id));

    // Unsafe 16A seal (disputed label -> 16A withholds; 16B must withhold byte-identically across opposite truths/keyDigests)
    const unsafeFault = createSyntheticDriftInput();
    unsafeFault.sealInput.labels[1].values[0].fault = !unsafeFault.sealInput.labels[1].values[0].fault;
    unsafeFault.sealInput.truth[0].fault = true;
    unsafeFault.sealInput.keyDigest = localSha256('unsafe-key-alpha');

    const unsafeClean = createSyntheticDriftInput();
    unsafeClean.sealInput.labels[1].values[0].fault = !unsafeClean.sealInput.labels[1].values[0].fault;
    unsafeClean.sealInput.truth[0].fault = false;
    unsafeClean.sealInput.keyDigest = localSha256('unsafe-key-beta');

    const rUnsafe = evaluateDrift(unsafeFault);
    const rUnsafeClean = evaluateDrift(unsafeClean);
    assert.equal(rUnsafe.passed, false);
    assert.equal(rUnsafe.status, 'withheld');
    assert.equal(rUnsafe.seal.sealed, false);
    assert.equal(rUnsafe.seal.commitments, null);
    assert.equal(Object.prototype.hasOwnProperty.call(rUnsafe, 'identities'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rUnsafe, 'repeats'), false);
    assert.ok(rUnsafe.issues.some((i) => i.code === 'unsafe_seal'));
    assert.equal(JSON.stringify(rUnsafe), JSON.stringify(rUnsafeClean));
    assertNoSensitiveLeak(rUnsafe, unsafeFault.sealInput);

    const cliUnsafe = runCli(JSON.stringify(unsafeFault));
    assert.equal(cliUnsafe.status, 1);
    assert.deepEqual(JSON.parse(cliUnsafe.stdout), rUnsafe);
  });

  test('R2-S2 regression: stale manifestDigest withholds commitments, scoring, and truth signals byte-identically across flipped truths', () => {
    const staleCustodian = createSyntheticDriftInput();
    staleCustodian.sealInput.roles.custodian = 'syn-custodian-tampered';
    const rStale = evaluateDrift(staleCustodian);

    assert.equal(rStale.passed, false);
    assert.equal(rStale.status, 'withheld');
    assert.equal(rStale.seal.manifestDigestMatched, false);
    assert.equal(rStale.seal.commitments, null);
    assert.equal(rStale.seal.actualManifestDigest, null);
    assert.equal(rStale.seal.poolDigest, null);
    assert.equal(Object.prototype.hasOwnProperty.call(rStale, 'identities'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rStale, 'repeats'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rStale, 'summary'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rStale, 'exposedReservedPools'), false);
    assert.ok(rStale.issues.some((i) => i.code === 'manifest_digest_mismatch'));

    // Flipping truth + agreeing labels + opposite keyDigests under a stale pinned manifest must produce byte-identical output
    const pinnedManifest = localSha256('stale-pinned-manifest-v1');
    const flipA = createSyntheticDriftInput();
    flipA.manifestDigest = pinnedManifest;
    flipA.sealInput.keyDigest = localSha256('stale-key-alpha');
    const flipB = createSyntheticDriftInput();
    flipB.manifestDigest = pinnedManifest;
    flipB.sealInput.keyDigest = localSha256('stale-key-beta');
    const flipTargetId = flipB.sealInput.cases[0].id;
    const flippedVal = !flipB.sealInput.truth.find((t) => t.id === flipTargetId).fault;
    flipB.sealInput.truth.find((t) => t.id === flipTargetId).fault = flippedVal;
    flipB.sealInput.labels[0].values.find((v) => v.id === flipTargetId).fault = flippedVal;
    flipB.sealInput.labels[1].values.find((v) => v.id === flipTargetId).fault = flippedVal;

    const rFlipA = evaluateDrift(flipA);
    const rFlipB = evaluateDrift(flipB);
    assert.equal(rFlipA.passed, false);
    assert.equal(rFlipA.seal.commitments, null);
    assert.equal(Object.prototype.hasOwnProperty.call(rFlipA, 'identities'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rFlipA, 'repeats'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rFlipA, 'summary'), false);
    assert.equal(JSON.stringify(rFlipA), JSON.stringify(rFlipB));
    assertNoSensitiveLeak(rFlipA, flipA.sealInput);

    const cliFlipA = runCli(JSON.stringify(flipA));
    const cliFlipB = runCli(JSON.stringify(flipB));
    assert.equal(cliFlipA.status, 1);
    assert.equal(cliFlipB.status, 1);
    assert.equal(cliFlipA.stdout, cliFlipB.stdout);
    assert.deepEqual(JSON.parse(cliFlipA.stdout), rFlipA);
  });

  test('R2-S2 regression: stale baselineDigest withholds truth-derived scoring and commitments while preserving structural and effort issues', () => {
    // Reproduces false gain attribution when baseline alert is tampered without updating baselineDigest
    const staleBase = createSyntheticDriftInput();
    for (const row of staleBase.baseline) {
      if (row.id === 'syn-16B-case-01') row.alert = false;
    }
    const rStaleBase = evaluateDrift(staleBase);

    assert.equal(rStaleBase.passed, false);
    assert.equal(rStaleBase.status, 'withheld');
    assert.equal(rStaleBase.baseline.digestMatched, false);
    assert.equal(rStaleBase.seal.commitments, null);
    assert.equal(Object.prototype.hasOwnProperty.call(rStaleBase, 'identities'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rStaleBase, 'repeats'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rStaleBase, 'summary'), false);
    assert.ok(rStaleBase.issues.some((i) => i.code === 'baseline_digest_mismatch'));
    assertNoSensitiveLeak(rStaleBase, staleBase.sealInput);

    // Coinciding orphan, duplicate, and missing-effort issues must still be reported with exact IDs
    const combined = createSyntheticDriftInput();
    combined.baseline = combined.baseline.filter((r) => !(r.id === 'syn-16B-case-05' && r.repeat === 1));
    combined.candidate.push(structuredClone(combined.candidate.find((r) => r.id === 'syn-16B-case-03' && r.repeat === 1)));
    combined.candidate.find((r) => r.id === 'syn-16B-case-04' && r.repeat === 2).steps = null;

    const rCombined = evaluateDrift(combined);
    assert.equal(rCombined.passed, false);
    assert.equal(rCombined.seal.commitments, null);
    assert.equal(Object.prototype.hasOwnProperty.call(rCombined, 'identities'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rCombined, 'repeats'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rCombined, 'summary'), false);
    assert.ok(rCombined.issues.some((i) => i.code === 'baseline_digest_mismatch'));
    assert.ok(rCombined.issues.some((i) => i.code === 'orphan_observation' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-05' && i.repeat === 1));
    assert.ok(rCombined.issues.some((i) => i.code === 'duplicate_observation' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-03' && i.repeat === 1));
    assert.ok(rCombined.issues.some((i) => i.code === 'missing_or_unknown_effort' && i.arm === 'candidate' && i.caseId === 'syn-16B-case-04' && i.repeat === 2));
  });

  test('R2-S2 regression: reports both reserved pools (13B and 17B) for retirement on ID or checkDigest match across both arms', () => {
    // Combined case: first candidate row has a 13B case ID and a 17B check digest
    const combined = createSyntheticDriftInput();
    const case13B = combined.sealInput.cases.find((c) => c.pool === '13B');
    const case17B = combined.sealInput.cases.find((c) => c.pool === '17B');
    combined.candidate[0].id = case13B.id;
    combined.candidate[0].checkDigest = sha256Hex(case17B.check);

    const rCombined = evaluateDrift(combined);
    assert.equal(rCombined.passed, false);
    assert.equal(rCombined.status, 'withheld');
    assert.deepEqual(rCombined.exposedReservedPools, ['13B', '17B']);
    assert.ok(rCombined.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '13B' && i.retirementRequired === true));
    assert.ok(rCombined.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '17B' && i.retirementRequired === true));
    assert.ok(rCombined.issues.some((i) => i.code === 'out_of_pool_case' && i.arm === 'candidate' && i.caseId === case13B.id && i.pool === '13B'));
    assert.ok(rCombined.issues.some((i) => i.code === 'swapped_case_id' && i.arm === 'candidate' && i.caseId === case13B.id && i.matchedCaseId === case17B.id));

    // Exposure across baseline arm on an invalid duplicate/unknown row with steps: null and stale baselineDigest
    const baseExposure = createSyntheticDriftInput();
    const case13B2 = baseExposure.sealInput.cases.find((c) => c.pool === '13B');
    const case17B2 = baseExposure.sealInput.cases.find((c) => c.pool === '17B');
    baseExposure.baseline.push({
      id: 'syn-unknown-row',
      checkDigest: sha256Hex(case13B2.check),
      repeat: 1,
      budget: 10,
      steps: null,
      alert: false
    });
    const dupRow = structuredClone(baseExposure.candidate[0]);
    dupRow.checkDigest = sha256Hex(case17B2.check);
    dupRow.steps = 'unknown';
    baseExposure.candidate.push(dupRow);

    const rBaseExp = evaluateDrift(baseExposure);
    assert.equal(rBaseExp.passed, false);
    assert.equal(rBaseExp.seal.commitments, null);
    assert.equal(Object.prototype.hasOwnProperty.call(rBaseExp, 'identities'), false);
    assert.deepEqual(rBaseExp.exposedReservedPools, ['13B', '17B']);
    assert.ok(rBaseExp.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '13B' && i.retirementRequired === true));
    assert.ok(rBaseExp.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '17B' && i.retirementRequired === true));
    assert.ok(rBaseExp.issues.some((i) => i.code === 'unknown_case' && i.arm === 'baseline' && i.caseId === 'syn-unknown-row'));
    assert.ok(rBaseExp.issues.some((i) => i.code === 'duplicate_observation' && i.arm === 'candidate' && i.caseId === dupRow.id));
  });

  test('Malformed inputs throw InvalidDriftInputError and CLI exits 2 without stack traces or leaks', () => {
    const secretSentinel = 'DRIFT_SECRET_CANARY_424242';
    const valid = createSyntheticDriftInput();
    const validJson = JSON.stringify(valid);

    // Duplicate plain and escaped JSON keys
    const dupPlain = validJson.replace('"version":1', '"version":1,"version":1');
    assert.throws(() => evaluateDriftJson(dupPlain), InvalidDriftInputError);
    const cliDup = runCli(dupPlain);
    assert.equal(cliDup.status, 2);
    assert.equal(cliDup.stdout, '');
    assert.equal(cliDup.stderr.includes('Error:'), false);

    const dupEscaped = validJson.replace('"version":1', '"version":1,"\\u0076ersion":1');
    assert.throws(() => evaluateDriftJson(dupEscaped), InvalidDriftInputError);

    // Float-as-integer literals rejected (outer version, repeat, budget, steps, and inside sealInput)
    assert.throws(() => evaluateDriftJson(validJson.replace('"version":1', '"version":1.0')), InvalidDriftInputError);
    assert.throws(() => evaluateDriftJson(validJson.replace('"repeat":1', '"repeat":1.0')), InvalidDriftInputError);
    assert.throws(() => evaluateDriftJson(validJson.replace('"steps":10', '"steps":10.0')), InvalidDriftInputError);
    const sealFloatBudget = validJson.replace('"budget":11', '"budget":11.0');
    assert.throws(() => evaluateDriftJson(sealFloatBudget), InvalidDriftInputError);
    assert.equal(runCli(sealFloatBudget).status, 2);

    // Spoofed JsonNumber-like plain object rejected in pure API
    const spoofed = createSyntheticDriftInput();
    spoofed.version = { raw: '1', value: 1 };
    assert.throws(() => evaluateDrift(spoofed), InvalidDriftInputError);

    // Non-positive steps (0), negative steps, invalid repeat (3), zero digest, extra key, wrong withheld status
    const zeroSteps = createSyntheticDriftInput();
    zeroSteps.candidate[0].steps = 0;
    assert.throws(() => evaluateDrift(zeroSteps), InvalidDriftInputError);

    const negSteps = createSyntheticDriftInput();
    negSteps.candidate[0].steps = -2;
    assert.throws(() => evaluateDrift(negSteps), InvalidDriftInputError);

    const badRepeat = createSyntheticDriftInput();
    badRepeat.candidate[0].repeat = 3;
    assert.throws(() => evaluateDrift(badRepeat), InvalidDriftInputError);

    const zeroDigest = createSyntheticDriftInput();
    zeroDigest.manifestDigest = '0'.repeat(64);
    assert.throws(() => evaluateDrift(zeroDigest), InvalidDriftInputError);

    const extraField = createSyntheticDriftInput();
    extraField.unexpected = true;
    assert.throws(() => evaluateDrift(extraField), InvalidDriftInputError);

    assert.throws(
      () => evaluateDrift({ version: 1, status: 'sealed', receiptDigest: localSha256('x') }),
      InvalidDriftInputError
    );
    assert.throws(
      () => evaluateDrift({ version: 1, status: 'withheld', receiptDigest: '0'.repeat(64) }),
      InvalidDriftInputError
    );

    // baselineDigest rejects unknown/over-budget steps
    const badBaseRows = structuredClone(valid.baseline);
    badBaseRows[0].steps = null;
    assert.throws(() => baselineDigest(badBaseRows), InvalidDriftInputError);
    const overBaseRows = structuredClone(valid.baseline);
    overBaseRows[0].steps = overBaseRows[0].budget + 1;
    assert.throws(() => baselineDigest(overBaseRows), InvalidDriftInputError);

    // Secret sentinel never leaks in error message or stderr
    const badSecret = createSyntheticDriftInput();
    badSecret.baselineDigest = secretSentinel;
    assert.throws(
      () => evaluateDrift(badSecret),
      (err) => err instanceof InvalidDriftInputError && !err.message.includes(secretSentinel)
    );
    const cliSecret = runCli(JSON.stringify(badSecret));
    assert.equal(cliSecret.status, 2);
    assert.equal(cliSecret.stdout, '');
    assert.equal(cliSecret.stderr.includes(secretSentinel), false);
    assert.equal(cliSecret.stderr.includes('at '), false);

    // UTF-8 BOM, empty stdin, invalid UTF-8 bytes, extra CLI args
    assert.equal(runCli(`\uFEFF${validJson}`).status, 2);
    assert.equal(runCli('').status, 2);
    assert.equal(runCli(Buffer.from([0x7b, 0xff, 0x7d])).status, 2);
    assert.equal(runCli(validJson, ['--create-baseline']).status, 2);
  });

  test('Exported createSyntheticDriftInput does not register tests when imported by another module', () => {
    const script = [
      "import { createSyntheticDriftInput } from './scripts/tests/quality-evaluation-drift.test.mjs';",
      'const input = createSyntheticDriftInput();',
      'process.stdout.write(JSON.stringify({ version: input.version, baselineLen: input.baseline.length, candidateLen: input.candidate.length }));'
    ].join('\n');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    assert.deepEqual(JSON.parse(out), { version: 1, baselineLen: 60, candidateLen: 60 });
  });
}
