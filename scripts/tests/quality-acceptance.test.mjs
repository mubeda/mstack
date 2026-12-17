import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  computeSeals,
  evaluatePanel,
  gradeExtension,
  loadDefaultPanel,
  runTask,
  verifySeals,
} from '../quality/acceptance.mjs';

const cliScript = fileURLToPath(new URL('../quality/acceptance.mjs', import.meta.url));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeSyntheticEvaluation(overrides = {}) {
  const base = {
    seals: { valid: true, mismatches: [] },
    provenance: { sharedAuthorship: true },
    summary: {
      taskCount: 2,
      allCrossComponent: true,
      totalCriticalFaults: 8,
      equalCheckVolume: true,
      singleOutcomePerCheck: true,
    },
    suites: {
      original: {
        checkCount: 6,
        addedCheckCount: 0,
        cleanAlertCount: 0,
        cleanAlerts: [],
        detectedCount: 2,
        missedCount: 6,
        recoveredCount: 0,
        detectedIdentities: ['t1:F1', 't2:F1'],
        missedIdentities: ['t1:F2', 't1:F3', 't1:F4', 't2:F2', 't2:F3', 't2:F4'],
        recoveredIdentities: [],
      },
      control: {
        checkCount: 12,
        addedCheckCount: 6,
        cleanAlertCount: 0,
        cleanAlerts: [],
        detectedCount: 5,
        missedCount: 3,
        recoveredCount: 3,
        detectedIdentities: ['t1:F1', 't1:F2', 't1:F3', 't2:F1', 't2:F2'],
        missedIdentities: ['t1:F4', 't2:F3', 't2:F4'],
        recoveredIdentities: ['t1:F2', 't1:F3', 't2:F2'],
      },
      complementary: {
        checkCount: 12,
        addedCheckCount: 6,
        cleanAlertCount: 0,
        cleanAlerts: [],
        detectedCount: 8,
        missedCount: 0,
        recoveredCount: 6,
        detectedIdentities: ['t1:F1', 't1:F2', 't1:F3', 't1:F4', 't2:F1', 't2:F2', 't2:F3', 't2:F4'],
        missedIdentities: [],
        recoveredIdentities: ['t1:F2', 't1:F3', 't1:F4', 't2:F2', 't2:F3', 't2:F4'],
      },
    },
    comparison: {
      overallDeltaOverControl: 3,
      uniqueToComplementary: ['t1:F4', 't2:F3', 't2:F4'],
      controlOnly: [],
      sharedRecovered: ['t1:F2', 't1:F3', 't2:F2'],
      missedByAll: [],
      effort: {
        controlAddedSteps: 12,
        complementaryAddedSteps: 12,
        equalCheckVolume: true,
        equalAddedStepVolume: true,
        singleOutcomePerCheck: true,
      },
    },
  };
  return {
    ...base,
    ...overrides,
    seals: { ...base.seals, ...(overrides.seals ?? {}) },
    provenance: { ...base.provenance, ...(overrides.provenance ?? {}) },
    summary: { ...base.summary, ...(overrides.summary ?? {}) },
    suites: {
      original: { ...base.suites.original, ...(overrides.suites?.original ?? {}) },
      control: { ...base.suites.control, ...(overrides.suites?.control ?? {}) },
      complementary: { ...base.suites.complementary, ...(overrides.suites?.complementary ?? {}) },
    },
    comparison: {
      ...base.comparison,
      ...(overrides.comparison ?? {}),
      effort: { ...base.comparison.effort, ...(overrides.comparison?.effort ?? {}) },
    },
  };
}

test('R2-S1: sealed panel verifies integrity and documents shared authorship and authoring order', () => {
  const panel = loadDefaultPanel();
  const sealCheck = verifySeals(panel);
  assert.equal(sealCheck.valid, true, `expected valid seals, got mismatches: ${sealCheck.mismatches.join(', ')}`);
  assert.equal(panel.tasks.length >= 2, true);
  for (const task of panel.tasks) {
    assert.equal(task.components.length >= 2, true);
    assert.equal(task.suites.original.length, 3);
    assert.equal(task.suites.controlExtension.length, 3);
    assert.equal(task.suites.complementaryExtension.length, 3);
  }
  assert.equal(panel.provenance.sharedAuthorship, true);
  assert.ok(panel.provenance.authoringOrder.length >= 4);

  const tampered = clone(panel);
  tampered.tasks[0].suites.complementaryExtension[0].input.limit = 999;
  const tamperedSeal = verifySeals(tampered);
  assert.equal(tamperedSeal.valid, false);
  assert.ok(tamperedSeal.mismatches.includes('complementaryExtensionDigest'));
  assert.ok(tamperedSeal.mismatches.includes('selectionBundleDigest'));
});

test('R2-S1: real executable functions pass clean paths and exhibit real behavioral differences on injected faults', () => {
  const panel = loadDefaultPanel();

  const qlClean = runTask('quota-ledger', {
    limit: 10,
    steps: [
      { op: 'reserveQuote', holdId: 'h1', rawUnits: 7, tier: 'priority', discountPct: 33 },
      { op: 'commit', holdId: 'h1' },
    ],
  });
  assert.deepEqual(qlClean.lastResult, { ok: true, code: 'OK', amount: 10 });
  assert.equal(qlClean.state.available, 0);

  const qlFaultyReserve = runTask(
    'quota-ledger',
    {
      limit: 10,
      steps: [{ op: 'reserveQuote', holdId: 'h1', rawUnits: 7, tier: 'priority', discountPct: 33 }],
    },
    'exact_limit_off_by_one',
  );
  assert.equal(qlFaultyReserve.lastResult.ok, false);
  assert.equal(qlFaultyReserve.lastResult.code, 'INSUFFICIENT_QUOTA');

  const qlFaultyFlow = runTask(
    'quota-ledger',
    {
      limit: 10,
      steps: [
        { op: 'reserveQuote', holdId: 'h1', rawUnits: 7, tier: 'priority', discountPct: 33 },
        { op: 'commit', holdId: 'h1' },
      ],
    },
    'exact_limit_off_by_one',
  );
  assert.equal(qlFaultyFlow.lastResult.ok, false);
  assert.equal(qlFaultyFlow.lastResult.code, 'INVALID_HOLD');
  assert.equal(qlFaultyFlow.state.settled, 0);
  assert.equal(qlFaultyFlow.state.available, 10);

  const rgClean = runTask('release-gate', {
    steps: [
      {
        op: 'promote',
        env: 'staging',
        bundle: {
          artifactId: 'app',
          version: '1.9.0',
          sha256: 'a'.repeat(64),
          author: 'dev1',
          approvals: [{ reviewer: 'dev2', role: 'dev' }],
        },
      },
      {
        op: 'promote',
        env: 'staging',
        bundle: {
          artifactId: 'app',
          version: '1.10.0',
          sha256: 'b'.repeat(64),
          author: 'dev1',
          approvals: [{ reviewer: 'dev2', role: 'dev' }],
        },
      },
    ],
  });
  assert.equal(rgClean.lastResult.ok, true);
  assert.equal(rgClean.state.stagingActive.version, '1.10.0');

  const rgFaulty = runTask(
    'release-gate',
    {
      steps: [
        {
          op: 'promote',
          env: 'staging',
          bundle: {
            artifactId: 'app',
            version: '1.9.0',
            sha256: 'a'.repeat(64),
            author: 'dev1',
            approvals: [{ reviewer: 'dev2', role: 'dev' }],
          },
        },
        {
          op: 'promote',
          env: 'staging',
          bundle: {
            artifactId: 'app',
            version: '1.10.0',
            sha256: 'b'.repeat(64),
            author: 'dev1',
            approvals: [{ reviewer: 'dev2', role: 'dev' }],
          },
        },
      ],
    },
    'lexicographic_semver_compare',
  );
  assert.equal(rgFaulty.lastResult.ok, false);
  assert.equal(rgFaulty.lastResult.code, 'VERSION_REGRESSION');

  assert.throws(() => runTask('quota-ledger', { limit: 10, steps: [] }, 'unknown_fault_key'));
  assert.ok(panel.tasks.every((t) => t.faults.every((f) => f.critical === true)));
});

test('R2-S1: evaluates panel via executable behavior and reports exact per-identity results, clean alerts, and control-only losses', () => {
  const panel = loadDefaultPanel();
  const report = evaluatePanel(panel);

  assert.equal(report.seals.valid, true);
  assert.equal(report.summary.taskCount, 2);
  assert.equal(report.summary.totalCriticalFaults, 12);
  assert.equal(report.suites.original.checkCount, 6);
  assert.equal(report.suites.control.checkCount, 12);
  assert.equal(report.suites.complementary.checkCount, 12);
  assert.equal(report.comparison.effort.equalCheckVolume, true);
  assert.equal(report.comparison.effort.singleOutcomePerCheck, true);

  assert.equal(report.suites.original.cleanAlertCount, 0);
  assert.equal(report.suites.control.cleanAlertCount, 0);
  assert.equal(report.suites.complementary.cleanAlertCount, 0);

  assert.equal(report.identities.length, 12);
  for (const suiteName of ['original', 'control', 'complementary']) {
    const suite = report.suites[suiteName];
    assert.equal(suite.detectedCount + suite.missedCount, report.summary.totalCriticalFaults);
    assert.equal(suite.detectedIdentities.length, suite.detectedCount);
    assert.equal(suite.missedIdentities.length, suite.missedCount);
  }

  assert.ok(report.suites.original.detectedCount > 0, 'original suite should establish a positive baseline');
  assert.ok(report.suites.control.recoveredCount > 0, 'control suite should recover faults missed by original');
  assert.ok(report.suites.complementary.recoveredCount > 0, 'complementary suite should recover faults missed by original');
  assert.ok(report.comparison.uniqueToComplementary.length > 0, 'complementary should have unique detections over control');
  assert.ok(report.comparison.controlOnly.length > 0, 'control-only detections (complementary losses) must be reported');

  assert.equal(report.grading.defaultChanged, false);
  assert.ok(report.grading.limitations.includes('shared_authorship'));
  assert.ok(report.grading.limitations.includes('shared_authorship_bias_no_causal_inference'));
  assert.equal(report.comparison.effort.equalAddedStepVolume, false);
  assert.equal(report.grading.disposition, 'withhold');
  assert.equal(report.grading.promotionWithheld, true);
  assert.ok(report.grading.withholdReasons.includes('critical_miss'));
  assert.ok(report.grading.withholdReasons.includes('control_detection_loss'));
  assert.ok(report.grading.withholdReasons.includes('unequal_step_volume'));
});

test('R2-S2: withholds promotion on critical miss, control detection loss, clean alert, no unique gain, invalid seal, or insufficient panel even if overall count rises', () => {
  const cleanPass = gradeExtension(makeSyntheticEvaluation());
  assert.equal(cleanPass.disposition, 'advance_to_next_test');
  assert.equal(cleanPass.promotionWithheld, false);
  assert.equal(cleanPass.defaultChanged, false);
  assert.deepEqual(cleanPass.withholdReasons, []);
  assert.ok(cleanPass.limitations.includes('shared_authorship'));

  const criticalMissHigherCount = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        complementary: {
          detectedCount: 7,
          missedCount: 1,
          detectedIdentities: ['t1:F1', 't1:F2', 't1:F3', 't1:F4', 't2:F1', 't2:F2', 't2:F3'],
          missedIdentities: ['t2:F4'],
        },
      },
      comparison: {
        overallDeltaOverControl: 2,
        uniqueToComplementary: ['t1:F4', 't2:F3'],
        controlOnly: [],
      },
    }),
  );
  assert.equal(criticalMissHigherCount.disposition, 'withhold');
  assert.equal(criticalMissHigherCount.promotionWithheld, true);
  assert.ok(criticalMissHigherCount.withholdReasons.includes('critical_miss'));

  const controlLossHigherCount = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        complementary: {
          detectedCount: 7,
          missedCount: 1,
          detectedIdentities: ['t1:F1', 't1:F3', 't1:F4', 't2:F1', 't2:F2', 't2:F3', 't2:F4'],
          missedIdentities: ['t1:F2'],
        },
      },
      comparison: {
        overallDeltaOverControl: 2,
        uniqueToComplementary: ['t1:F4', 't2:F3', 't2:F4'],
        controlOnly: ['t1:F2'],
      },
    }),
  );
  assert.equal(controlLossHigherCount.disposition, 'withhold');
  assert.ok(controlLossHigherCount.withholdReasons.includes('control_detection_loss'));

  const cleanAlertHigherCount = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        complementary: {
          cleanAlertCount: 1,
          cleanAlerts: [{ taskId: 't1', checkId: 'T1-COMP-1' }],
        },
      },
    }),
  );
  assert.equal(cleanAlertHigherCount.disposition, 'withhold');
  assert.ok(cleanAlertHigherCount.withholdReasons.includes('clean_alert'));

  const noUniqueGain = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        control: {
          detectedCount: 8,
          missedCount: 0,
          detectedIdentities: ['t1:F1', 't1:F2', 't1:F3', 't1:F4', 't2:F1', 't2:F2', 't2:F3', 't2:F4'],
          missedIdentities: [],
        },
      },
      comparison: {
        overallDeltaOverControl: 0,
        uniqueToComplementary: [],
        controlOnly: [],
      },
    }),
  );
  assert.equal(noUniqueGain.disposition, 'withhold');
  assert.ok(noUniqueGain.withholdReasons.includes('no_unique_improvement'));

  const undefinedDenominator = gradeExtension(
    makeSyntheticEvaluation({
      summary: { taskCount: 2, totalCriticalFaults: 0 },
    }),
  );
  assert.equal(undefinedDenominator.disposition, 'withhold');
  assert.ok(undefinedDenominator.withholdReasons.includes('insufficient_critical_faults'));

  const brokenSeal = gradeExtension(
    makeSyntheticEvaluation({
      seals: { valid: false, mismatches: ['selectionBundleDigest'] },
    }),
  );
  assert.equal(brokenSeal.disposition, 'withhold');
  assert.ok(brokenSeal.withholdReasons.includes('seal_invalid'));
});

test('R2-S2: executable clean alert on a mutated complementary check is caught by running the real clean path and withholds promotion', () => {
  const panel = clone(loadDefaultPanel());
  panel.tasks[0].suites.complementaryExtension[0].expected.state.available = 999;
  panel.seals = computeSeals(panel);
  const report = evaluatePanel(panel);

  assert.equal(report.seals.valid, true);
  assert.equal(report.suites.complementary.cleanAlertCount, 1);
  assert.deepEqual(report.suites.complementary.cleanAlerts, [
    { taskId: 'quota-ledger', checkId: 'QL-COMP-1' },
  ]);
  assert.equal(report.suites.control.cleanAlertCount, 0);
  assert.equal(report.grading.disposition, 'withhold');
  assert.ok(report.grading.withholdReasons.includes('clean_alert'));
});

test('R2-S1: CLI emits valid JSON per identity with exit code 0 and rejects unexpected CLI arguments', () => {
  const result = spawnSync('node', [cliScript], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.study, '11C');
  assert.equal(parsed.seals.valid, true);
  assert.equal(parsed.identities.length, 12);
  assert.equal(parsed.grading.defaultChanged, false);
  assert.ok(parsed.identities.every((row) => typeof row.identity === 'string' && typeof row.classification === 'string'));

  const badCli = spawnSync('node', [cliScript, '--unexpected'], { encoding: 'utf8' });
  assert.equal(badCli.status, 2);
  assert.equal(badCli.stdout, '');
  assert.match(badCli.stderr, /Usage:/);
});

test('R2-S2 regression: gradeExtension fails closed on missing gating fields, inconsistent counts/identities, and unequal added step volume', () => {
  const minimal = gradeExtension({
    seals: { valid: true },
    summary: { taskCount: 2, totalCriticalFaults: 9 },
    comparison: { uniqueToComplementary: ['a'] },
  });
  assert.equal(minimal.disposition, 'withhold');
  assert.equal(minimal.promotionWithheld, true);
  assert.ok(minimal.withholdReasons.includes('missing_evidence'));

  const missingFieldMutators = [
    ['summary.allCrossComponent', (e) => { delete e.summary.allCrossComponent; }],
    ['summary.equalCheckVolume', (e) => { delete e.summary.equalCheckVolume; }],
    ['summary.singleOutcomePerCheck', (e) => { delete e.summary.singleOutcomePerCheck; }],
    ['suites.original.cleanAlertCount', (e) => { delete e.suites.original.cleanAlertCount; }],
    ['suites.control.cleanAlertCount', (e) => { delete e.suites.control.cleanAlertCount; }],
    ['suites.complementary.cleanAlertCount', (e) => { delete e.suites.complementary.cleanAlertCount; }],
    ['suites.complementary.missedCount', (e) => { delete e.suites.complementary.missedCount; }],
    ['comparison.controlOnly', (e) => { delete e.comparison.controlOnly; }],
    ['comparison.uniqueToComplementary', (e) => { delete e.comparison.uniqueToComplementary; }],
    ['comparison.effort.controlAddedSteps', (e) => { delete e.comparison.effort.controlAddedSteps; }],
    ['comparison.effort.complementaryAddedSteps', (e) => { delete e.comparison.effort.complementaryAddedSteps; }],
  ];
  for (const [label, mutate] of missingFieldMutators) {
    const candidate = makeSyntheticEvaluation();
    mutate(candidate);
    const graded = gradeExtension(candidate);
    assert.equal(graded.disposition, 'withhold', `expected withhold when ${label} is missing`);
    assert.ok(graded.withholdReasons.includes('missing_evidence'), `expected missing_evidence for ${label}`);
  }

  const unequalSteps = gradeExtension(
    makeSyntheticEvaluation({
      comparison: {
        effort: { controlAddedSteps: 12, complementaryAddedSteps: 19, equalAddedStepVolume: false },
      },
    }),
  );
  assert.equal(unequalSteps.disposition, 'withhold');
  assert.ok(unequalSteps.withholdReasons.includes('unequal_step_volume'));

  const badCount = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        complementary: { detectedCount: 7 },
      },
    }),
  );
  assert.equal(badCount.disposition, 'withhold');
  assert.ok(badCount.withholdReasons.includes('inconsistent_evidence'));

  const duplicateIdentity = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        complementary: {
          detectedIdentities: ['t1:F1', 't1:F1', 't1:F3', 't1:F4', 't2:F1', 't2:F2', 't2:F3', 't2:F4'],
        },
      },
    }),
  );
  assert.equal(duplicateIdentity.disposition, 'withhold');
  assert.ok(duplicateIdentity.withholdReasons.includes('inconsistent_evidence'));

  const unknownUnique = gradeExtension(
    makeSyntheticEvaluation({
      comparison: {
        uniqueToComplementary: ['t1:F4', 't2:F3', 't2:UNKNOWN'],
      },
    }),
  );
  assert.equal(unknownUnique.disposition, 'withhold');
  assert.ok(unknownUnique.withholdReasons.includes('inconsistent_evidence'));

  const cleanAlertMismatch = gradeExtension(
    makeSyntheticEvaluation({
      suites: {
        complementary: {
          cleanAlertCount: 0,
          cleanAlerts: [{ taskId: 't1', checkId: 'T1-COMP-1' }],
        },
      },
    }),
  );
  assert.equal(cleanAlertMismatch.disposition, 'withhold');
  assert.ok(cleanAlertMismatch.withholdReasons.includes('inconsistent_evidence'));
});

test('R2-S2 regression: evaluatePanel rejects absent or unknown fault keys and duplicate fault identities', () => {
  const absentFaultKey = clone(loadDefaultPanel());
  delete absentFaultKey.tasks[0].faults[0].faultKey;
  assert.throws(() => evaluatePanel(absentFaultKey), /faultKey/i);

  const nullFaultKey = clone(loadDefaultPanel());
  nullFaultKey.tasks[0].faults[0].faultKey = null;
  assert.throws(() => evaluatePanel(nullFaultKey), /faultKey/i);

  const unknownFaultKey = clone(loadDefaultPanel());
  unknownFaultKey.tasks[0].faults[0].faultKey = 'nonexistent_fault';
  assert.throws(() => evaluatePanel(unknownFaultKey), /Unknown.*fault key/i);

  const duplicateFaultId = clone(loadDefaultPanel());
  duplicateFaultId.tasks[0].faults.push({ ...duplicateFaultId.tasks[0].faults[0] });
  assert.throws(() => evaluatePanel(duplicateFaultId), /Duplicate fault identity/i);

  const duplicateFaultKey = clone(loadDefaultPanel());
  duplicateFaultKey.tasks[0].faults.push({
    ...duplicateFaultKey.tasks[0].faults[0],
    id: 'QL-F99',
  });
  assert.throws(() => evaluatePanel(duplicateFaultKey), /Duplicate fault key/i);

  const absentFaultId = clone(loadDefaultPanel());
  absentFaultId.tasks[0].faults[0].id = '';
  assert.throws(() => evaluatePanel(absentFaultId), /fault id/i);
});
