import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeCohenKappa,
  exportBlindPacket,
  scorePilot,
  verifyCases
} from '../quality/review-pilot.mjs';
import { mergeLayers as case03MergeLayers } from '../quality/review-cases/cases/case-03/changed/merge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'review-pilot.mjs');
const FROZEN_PACKET_DIGEST = '70c72e432cd4ebca2611b09e47cc09ec290f001188910c4c99747da8d3181ad8';

const ALL_DEFECT_IDS = [
  'case-01:D1',
  'case-01:D2',
  'case-02:D1',
  'case-02:D2',
  'case-04:D1',
  'case-04:D2',
  'case-05:D1',
  'case-05:D2'
];

function makePilotInput(overrides = {}) {
  const base = {
    version: 1,
    disjointFromEvaluation: true,
    criticalIdTracking: true,
    timingBasis: 'attempt_reviewer_interval_union_sum',
    cost: { status: 'unknown', comparableCurrency: null, required: false },
    generalReviews: [
      {
        reviewerId: 'rev-general-1',
        isPatchAuthor: false,
        detectedDefectIds: ['case-01:D1', 'case-02:D1', 'case-04:D1', 'case-04:D2', 'case-05:D1'],
        cleanAlerts: [],
        scheduledSlots: 5,
        completedSlots: 5,
        missingResults: 0,
        abstentions: 0,
        invalidOutputs: 0,
        ambiguousGradings: 0,
        unresolvedClaims: 0,
        tokens: 14000,
        elapsedMs: 12000
      },
      {
        reviewerId: 'rev-general-2',
        isPatchAuthor: false,
        detectedDefectIds: ['case-01:D1', 'case-02:D1', 'case-04:D1', 'case-04:D2', 'case-05:D1'],
        cleanAlerts: [],
        scheduledSlots: 5,
        completedSlots: 5,
        missingResults: 0,
        abstentions: 0,
        invalidOutputs: 0,
        ambiguousGradings: 0,
        unresolvedClaims: 0,
        tokens: 13500,
        elapsedMs: 11500
      }
    ],
    specializedPilot: null
  };
  return { ...base, ...overrides };
}

function runCli(args, stdinText = undefined) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      input: stdinText,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? ''
    };
  }
}

test('R5-S1: frozen case pack keeps exact digest, >= 4 multi-file patches, >= 6 defects, >= 1 clean control, and witnesses pass', async () => {
  const verification = await verifyCases();
  assert.equal(verification.ok, true, `Expected case verification to pass: ${JSON.stringify(verification.errors)}`);
  assert.equal(verification.packetDigest, FROZEN_PACKET_DIGEST);
  assert.ok(verification.cases.length >= 4, `Expected at least 4 patches, got ${verification.cases.length}`);
  assert.ok(verification.totalDefects >= 6, `Expected at least 6 seeded defects, got ${verification.totalDefects}`);
  assert.ok(verification.cleanControls >= 1, `Expected at least 1 clean patch, got ${verification.cleanControls}`);
  for (const item of verification.cases) {
    assert.ok(item.changedFileCount >= 2, `Case ${item.caseId} must change multiple files`);
    assert.equal(item.diffRoundTripOk, true, `Case ${item.caseId} unified diff must reproduce changed tree`);
    if (item.isClean) {
      assert.equal(item.cleanWitnessPassed, true, `Clean case ${item.caseId} must pass all contract witnesses`);
      assert.equal(item.baseDiffersFromChanged, true, `Clean case ${item.caseId} must differ from base`);
    } else {
      assert.ok(item.defects.length >= 1, `Defective case ${item.caseId} must list defects`);
      for (const defect of item.defects) {
        assert.equal(defect.failsOnChanged, true, `${defect.id} witness must fail on changed tree`);
        assert.equal(defect.passesOnCleanRef, true, `${defect.id} witness must pass on clean reference`);
      }
    }
  }
});

test('R5-S1: blind export contains base sources and patches only, with zero oracle labels, counts, or defect IDs', () => {
  const jsonPacket = exportBlindPacket({ format: 'json' });
  assert.ok(Array.isArray(jsonPacket.cases) && jsonPacket.cases.length >= 4);
  assert.equal(jsonPacket.packetDigest, FROZEN_PACKET_DIGEST);

  const serializedJson = JSON.stringify(jsonPacket);
  const textPacket = exportBlindPacket({ format: 'text' });
  assert.equal(typeof textPacket, 'string');
  assert.ok(textPacket.length > 100);

  for (const defectId of ALL_DEFECT_IDS) {
    assert.equal(serializedJson.includes(defectId), false, `Blind JSON leaked defect ID ${defectId}`);
    assert.equal(textPacket.includes(defectId), false, `Blind text leaked defect ID ${defectId}`);
  }
  for (const forbidden of ['isClean', 'cleanControl', 'clean-refs', 'oracle', 'seeded', 'witness', 'answerKey']) {
    assert.equal(serializedJson.includes(forbidden), false, `Blind JSON leaked ${forbidden}`);
    assert.equal(textPacket.includes(forbidden), false, `Blind text leaked ${forbidden}`);
  }
  for (const c of jsonPacket.cases) {
    assert.ok(c.baseFiles.length >= 2, `${c.caseId} must export multiple base files`);
    assert.ok(c.patches.length >= 2, `${c.caseId} must export multi-file patches`);
    assert.ok(Array.isArray(c.contract) && c.contract.length >= 2, `${c.caseId} must include a neutral contract`);
  }
});

test('R5-S2: reproduces case-03 literal dotted key dispute on frozen case and blocks real expansion on the exploratory panel', () => {
  // Independently reproduce the disputed clean-control behavior on frozen case-03 without modifying it.
  const merged = case03MergeLayers(
    [
      { name: 'base', data: { 'a.b': 1, a: { x: 2 } } },
      { name: 'override', data: { a: null } }
    ],
    { allowDelete: true }
  );
  assert.equal(merged.config['a.b'], 1);
  assert.deepEqual(merged.sources, {});

  // Raw gate never authorizes real expansion on the disputed exploratory panel, even with 5/8 baseline metrics.
  const hypotheticalFeasible = makePilotInput();
  const rawReport = scorePilot(hypotheticalFeasible);
  assert.equal(rawReport.expansionAllowed, false);
  assert.equal(rawReport.disposition, 'hold');
  assert.equal(rawReport.defaultChanged, false);
  assert.equal(rawReport.defaultReviewMode, 'general');
  assert.equal(rawReport.promotionEligible, false);
  assert.equal(rawReport.panel.status, 'exploratory');
  assert.equal(rawReport.panel.suitableForRollout, false);
  assert.deepEqual(rawReport.panel.disputedCleanControls, ['case-03']);
  assert.ok(rawReport.panel.limitations.some((line) => /saturation/i.test(line)));
  assert.ok(rawReport.panel.limitations.some((line) => /case-03/i.test(line)));
  assert.ok(rawReport.blockers.some((b) => b.code === 'disputed_clean_control'));
  assert.equal(rawReport.cleanAlerts.cleanControls, 1);
  assert.equal(rawReport.cleanAlerts.baseline.count, 0);
  assert.ok(typeof rawReport.cleanAlerts.caveat === 'string' && rawReport.cleanAlerts.caveat.includes('case-03'));
  assert.equal(rawReport.agreement.defined, true);
  assert.equal(rawReport.agreement.kappa, 1);
  assert.equal(rawReport.preflight.policy, 'benchmark-preflight-10a-v1');
  assert.equal(rawReport.preflight.status, 'measurable');

  // Actual 8/8 blind saturation run with one clean alert preserves raw clean alerts and agreement, and stops.
  const saturated = makePilotInput();
  saturated.generalReviews[0].detectedDefectIds = [...ALL_DEFECT_IDS];
  saturated.generalReviews[0].cleanAlerts = ['case-03'];
  saturated.generalReviews[1].detectedDefectIds = [...ALL_DEFECT_IDS];
  saturated.generalReviews[1].cleanAlerts = [];
  const satReport = scorePilot(saturated);
  assert.equal(satReport.expansionAllowed, false);
  assert.equal(satReport.disposition, 'stop');
  assert.equal(satReport.cleanAlerts.baseline.count, 1);
  assert.deepEqual(satReport.cleanAlerts.baseline.caseIds, ['case-03']);
  assert.equal(satReport.cleanAlerts.secondGeneral.count, 0);
  assert.equal(satReport.agreement.defined, true);
  assert.equal(satReport.agreement.kappa, 0);
  assert.equal(satReport.preflight.status, 'blocked');
  assert.ok(satReport.blockers.some((b) => b.code === 'detection_ceiling_exceeded'));
  assert.ok(satReport.blockers.some((b) => b.code === 'disputed_clean_control'));
});

test('R5-S1: hypothetical undisputed control calibration reports counts, clean alerts, kappa, and attainable gain via released preflight', () => {
  const input = makePilotInput();
  const report = scorePilot(input, { assumeUndisputedControl: true });

  assert.equal(report.expansionAllowed, true);
  assert.equal(report.generalCalibrationFeasible, true);
  assert.equal(report.disposition, 'feasible');
  assert.equal(report.defaultChanged, false);
  assert.equal(report.defaultReviewMode, 'general');
  assert.equal(report.promotionEligible, false);
  assert.equal(report.panel.suitableForRollout, false);
  assert.equal(report.panel.hypotheticalControlEvaluation, true);

  assert.equal(report.detections.opportunities, 8);
  assert.equal(report.detections.baseline.count, 5);
  assert.equal(report.detections.secondGeneral.count, 5);
  assert.equal(report.cleanAlerts.cleanControls, 1);
  assert.equal(report.cleanAlerts.baseline.count, 0);
  assert.equal(report.cleanAlerts.secondGeneral.count, 0);

  assert.equal(report.agreement.defined, true);
  assert.equal(report.agreement.kappa, 1);
  assert.equal(report.agreement.meetsThreshold, true);

  assert.equal(report.attainableGain.minRequiredDetections, 6);
  assert.equal(report.attainableGain.headroom, 2);
  assert.equal(report.attainableGain.feasible, true);

  assert.equal(report.preflight.policy, 'benchmark-preflight-10a-v1');
  assert.equal(report.preflight.status, 'measurable');
  assert.equal(report.preflight.feasible, true);
});

test('R5-S2: zero baseline detections stops expansion and keeps general review as default', () => {
  const input = makePilotInput();
  input.generalReviews[0].detectedDefectIds = [];
  input.generalReviews[1].detectedDefectIds = ['case-01:D1'];
  const report = scorePilot(input, { assumeUndisputedControl: true });

  assert.equal(report.expansionAllowed, false);
  assert.equal(report.disposition, 'stop');
  assert.equal(report.defaultChanged, false);
  assert.equal(report.defaultReviewMode, 'general');
  assert.equal(report.preflight.status, 'blocked');
  assert.ok(report.blockers.some((b) => b.code === 'zero_denominator'));
});

test('R5-S2: infeasible +20% target ceiling (7/8 needs 9) stops expansion and keeps general review as default', () => {
  const input = makePilotInput();
  const seven = ALL_DEFECT_IDS.slice(0, 7);
  input.generalReviews[0].detectedDefectIds = seven;
  input.generalReviews[1].detectedDefectIds = seven;
  const report = scorePilot(input, { assumeUndisputedControl: true });

  assert.equal(report.expansionAllowed, false);
  assert.equal(report.disposition, 'stop');
  assert.equal(report.defaultChanged, false);
  assert.equal(report.attainableGain.minRequiredDetections, 9);
  assert.equal(report.attainableGain.shortfall, 1);
  assert.equal(report.attainableGain.feasible, false);
  assert.equal(report.preflight.status, 'blocked');
  assert.ok(report.blockers.some((b) => b.code === 'detection_ceiling_exceeded'));
});

test('R5-S2: agreement below 0.6 stops expansion even when preflight ceiling has room', () => {
  const input = makePilotInput();
  input.generalReviews[0].detectedDefectIds = ['case-01:D1', 'case-01:D2', 'case-02:D1', 'case-02:D2'];
  input.generalReviews[1].detectedDefectIds = ['case-04:D1', 'case-04:D2', 'case-05:D1', 'case-05:D2'];
  const report = scorePilot(input, { assumeUndisputedControl: true });

  assert.equal(report.preflight.status, 'measurable');
  assert.equal(report.agreement.defined, true);
  assert.ok(report.agreement.kappa < 0.6);
  assert.equal(report.agreement.meetsThreshold, false);
  assert.equal(report.expansionAllowed, false);
  assert.equal(report.disposition, 'stop');
  assert.equal(report.defaultChanged, false);
  assert.ok(report.blockers.some((b) => b.code === 'agreement_below_threshold'));
});

test('R5-S2: undefined Cohen kappa (constant all-present or all-absent decisions) is a hold that blocks expansion', () => {
  const allZero = computeCohenKappa([0, 0, 0, 0], [0, 0, 0, 0]);
  assert.equal(allZero.defined, false);
  assert.equal(allZero.kappa, null);
  assert.equal(allZero.meetsThreshold, false);

  const allOne = computeCohenKappa([1, 1, 1, 1], [1, 1, 1, 1]);
  assert.equal(allOne.defined, false);
  assert.equal(allOne.kappa, null);

  const input = makePilotInput();
  input.generalReviews[0].detectedDefectIds = [...ALL_DEFECT_IDS];
  input.generalReviews[0].cleanAlerts = ['case-03'];
  input.generalReviews[1].detectedDefectIds = [...ALL_DEFECT_IDS];
  input.generalReviews[1].cleanAlerts = ['case-03'];
  const report = scorePilot(input, { assumeUndisputedControl: true });

  assert.equal(report.agreement.defined, false);
  assert.equal(report.agreement.kappa, null);
  assert.equal(report.expansionAllowed, false);
  assert.equal(report.defaultChanged, false);
  assert.ok(report.blockers.some((b) => b.code === 'kappa_undefined'));
});

test('R5-S2: missing results, ambiguous gradings, and unknown metering fail closed without invented numbers', () => {
  const missingInput = makePilotInput();
  missingInput.generalReviews[1].completedSlots = 4;
  missingInput.generalReviews[1].missingResults = 1;
  const missingReport = scorePilot(missingInput, { assumeUndisputedControl: true });
  assert.equal(missingReport.expansionAllowed, false);
  assert.equal(missingReport.disposition, 'hold');
  assert.ok(missingReport.blockers.some((b) => b.code === 'missing_results'));

  const ambiguousInput = makePilotInput();
  ambiguousInput.generalReviews[0].ambiguousGradings = 1;
  const ambiguousReport = scorePilot(ambiguousInput, { assumeUndisputedControl: true });
  assert.equal(ambiguousReport.expansionAllowed, false);
  assert.equal(ambiguousReport.disposition, 'hold');
  assert.ok(ambiguousReport.blockers.some((b) => b.code === 'ambiguous_grading'));

  const unknownMetering = makePilotInput();
  unknownMetering.generalReviews[0].tokens = null;
  const meteringReport = scorePilot(unknownMetering, { assumeUndisputedControl: true });
  assert.equal(meteringReport.expansionAllowed, false);
  assert.equal(meteringReport.disposition, 'hold');
  assert.equal(meteringReport.metering.baseline.tokens, null);
  assert.equal(meteringReport.metering.complete, false);
  assert.equal(meteringReport.preflight.status, 'blocked');

  const secondUnknownMetering = makePilotInput();
  secondUnknownMetering.generalReviews[1].elapsedMs = null;
  const secondReport = scorePilot(secondUnknownMetering, { assumeUndisputedControl: true });
  assert.equal(secondReport.expansionAllowed, false);
  assert.equal(secondReport.disposition, 'hold');
  assert.equal(secondReport.metering.secondGeneral.elapsedMs, null);
  assert.ok(secondReport.blockers.some((b) => b.code === 'incomplete_metering'));
});

test('R5-S2: patch author contamination, invalid IDs, unaccounted slots, and inconsistent slot counts fail closed', () => {
  const authorInput = makePilotInput();
  authorInput.generalReviews[0].isPatchAuthor = true;
  const authorReport = scorePilot(authorInput, { assumeUndisputedControl: true });
  assert.equal(authorReport.expansionAllowed, false);
  assert.equal(authorReport.disposition, 'stop');
  assert.ok(authorReport.blockers.some((b) => b.code === 'patch_author_not_allowed'));

  const unknownIdInput = makePilotInput();
  unknownIdInput.generalReviews[0].detectedDefectIds = ['case-99:D1'];
  assert.throws(() => scorePilot(unknownIdInput), /Unknown defect ID/);

  const wrongCleanInput = makePilotInput();
  wrongCleanInput.generalReviews[0].cleanAlerts = ['case-01'];
  assert.throws(() => scorePilot(wrongCleanInput), /Unknown clean control/);

  const dupReviewerInput = makePilotInput();
  dupReviewerInput.generalReviews[1].reviewerId = dupReviewerInput.generalReviews[0].reviewerId;
  const dupReport = scorePilot(dupReviewerInput, { assumeUndisputedControl: true });
  assert.equal(dupReport.expansionAllowed, false);
  assert.equal(dupReport.disposition, 'stop');
  assert.ok(dupReport.blockers.some((b) => b.code === 'duplicate_reviewer_id'));

  const badTimingInput = makePilotInput({ timingBasis: 'attempt_slot_span_ms' });
  const badTimingReport = scorePilot(badTimingInput, { assumeUndisputedControl: true });
  assert.equal(badTimingReport.expansionAllowed, false);
  assert.equal(badTimingReport.disposition, 'hold');
  assert.ok(badTimingReport.blockers.some((b) => b.code === 'incomparable_timing'));

  const nonDisjointInput = makePilotInput({ disjointFromEvaluation: false });
  const nonDisjointReport = scorePilot(nonDisjointInput, { assumeUndisputedControl: true });
  assert.equal(nonDisjointReport.expansionAllowed, false);
  assert.equal(nonDisjointReport.disposition, 'hold');
  assert.ok(nonDisjointReport.blockers.some((b) => b.code === 'not_disjoint'));

  // Regression: reject unaccounted slots on general reviewer
  const unaccountedGeneral = makePilotInput();
  unaccountedGeneral.generalReviews[0].completedSlots = 4;
  assert.throws(() => scorePilot(unaccountedGeneral), /unaccounted|slot counts/i);

  // Regression: reject scheduledSlots mismatch with panel patch count
  const wrongScheduled = makePilotInput();
  wrongScheduled.generalReviews[1].scheduledSlots = 4;
  wrongScheduled.generalReviews[1].completedSlots = 4;
  assert.throws(() => scorePilot(wrongScheduled), /scheduledSlots/i);

  // Regression: reject findings spanning more distinct cases than completedSlots
  const inconsistentFindings = makePilotInput();
  inconsistentFindings.generalReviews[0].completedSlots = 2;
  inconsistentFindings.generalReviews[0].missingResults = 3;
  assert.throws(() => scorePilot(inconsistentFindings), /completedSlots/i);

  // Regression: reject ambiguousGradings when completedSlots is zero
  const zeroCompletedAmbig = makePilotInput();
  zeroCompletedAmbig.generalReviews[0].detectedDefectIds = [];
  zeroCompletedAmbig.generalReviews[0].completedSlots = 0;
  zeroCompletedAmbig.generalReviews[0].missingResults = 5;
  zeroCompletedAmbig.generalReviews[0].ambiguousGradings = 1;
  assert.throws(() => scorePilot(zeroCompletedAmbig), /completedSlots/i);

  // Regression: reject unaccounted slots on specializedPilot too
  const unaccountedSpec = makePilotInput({
    specializedPilot: {
      reviewerIds: ['rev-spec-1'],
      isPatchAuthor: false,
      detectedDefectIds: ['case-01:D1', 'case-01:D2', 'case-02:D1', 'case-04:D1', 'case-04:D2', 'case-05:D1'],
      cleanAlerts: [],
      scheduledSlots: 5,
      completedSlots: 4,
      missingResults: 0,
      abstentions: 0,
      invalidOutputs: 0,
      ambiguousGradings: 0,
      unresolvedClaims: 0,
      tokens: 15000,
      elapsedMs: 12000
    }
  });
  assert.throws(() => scorePilot(unaccountedSpec), /unaccounted|slot counts/i);
});

test('R5-S2: exact Cohen kappa 0.6 boundary passes at 3/5 and stops below 0.6', () => {
  const exact = computeCohenKappa([1, 1, 1, 1, 1, 0, 0, 0, 0, 0], [1, 1, 1, 1, 0, 1, 0, 0, 0, 0]);
  assert.equal(exact.defined, true);
  assert.equal(exact.kappa, 0.6);
  assert.equal(exact.meetsThreshold, true);

  const below = computeCohenKappa([1, 1, 1, 1, 0, 0, 0, 0], [1, 1, 1, 0, 1, 0, 0, 0]);
  assert.equal(below.defined, true);
  assert.equal(below.kappa, 0.5);
  assert.equal(below.meetsThreshold, false);
});

test('R5-S1/S2: bounded specialized pilot protects baseline identities, sets expansionAllowed false on failure, and never changes defaults', () => {
  // Passing specialized pilot preserving all 5 baseline IDs + adding 1 new ID
  const passInput = makePilotInput({
    specializedPilot: {
      reviewerIds: ['rev-spec-1', 'rev-spec-2'],
      isPatchAuthor: false,
      detectedDefectIds: ['case-01:D1', 'case-01:D2', 'case-02:D1', 'case-04:D1', 'case-04:D2', 'case-05:D1'],
      cleanAlerts: [],
      scheduledSlots: 5,
      completedSlots: 5,
      missingResults: 0,
      abstentions: 0,
      invalidOutputs: 0,
      ambiguousGradings: 0,
      unresolvedClaims: 0,
      tokens: 15500,
      elapsedMs: 13800
    }
  });
  const passReport = scorePilot(passInput, { assumeUndisputedControl: true });
  assert.equal(passReport.disposition, 'advance_to_disjoint_holdout');
  assert.equal(passReport.expansionAllowed, true);
  assert.equal(passReport.specializedPilot.passed, true);
  assert.deepEqual(passReport.specializedPilot.lostBaselineIds, []);
  assert.equal(passReport.defaultChanged, false);
  assert.equal(passReport.promotionEligible, false);

  // Raw gate with the same passing specialized pilot still blocks on disputed clean control
  const rawPassReport = scorePilot(passInput);
  assert.equal(rawPassReport.expansionAllowed, false);
  assert.equal(rawPassReport.disposition, 'hold');
  assert.equal(rawPassReport.specializedPilot.passed, false);

  // Regression: baseline finds first 5 defects, specialized finds last 7 but LOSES first identity (case-01:D1) -> MUST NOT advance
  const identityLossInput = makePilotInput({
    specializedPilot: {
      reviewerIds: ['rev-spec-1'],
      isPatchAuthor: false,
      detectedDefectIds: ALL_DEFECT_IDS.slice(1),
      cleanAlerts: [],
      scheduledSlots: 5,
      completedSlots: 5,
      missingResults: 0,
      abstentions: 0,
      invalidOutputs: 0,
      ambiguousGradings: 0,
      unresolvedClaims: 0,
      tokens: 15000,
      elapsedMs: 13000
    }
  });
  identityLossInput.generalReviews[0].detectedDefectIds = ALL_DEFECT_IDS.slice(0, 5);
  identityLossInput.generalReviews[1].detectedDefectIds = ALL_DEFECT_IDS.slice(0, 5);
  const identityLossReport = scorePilot(identityLossInput, { assumeUndisputedControl: true });
  assert.equal(identityLossReport.disposition, 'stop');
  assert.equal(identityLossReport.expansionAllowed, false);
  assert.equal(identityLossReport.specializedPilot.passed, false);
  assert.deepEqual(identityLossReport.specializedPilot.lostBaselineIds, ['case-01:D1']);
  assert.ok(identityLossReport.specializedPilot.failures.includes('baseline_identity_loss'));

  // Regression: failing specialized pilot MUST set expansionAllowed to false
  const failInput = makePilotInput({
    specializedPilot: {
      reviewerIds: ['rev-spec-1'],
      isPatchAuthor: false,
      detectedDefectIds: ['case-01:D1', 'case-02:D1', 'case-04:D1', 'case-04:D2', 'case-05:D1'],
      cleanAlerts: ['case-03'],
      scheduledSlots: 5,
      completedSlots: 5,
      missingResults: 0,
      abstentions: 0,
      invalidOutputs: 0,
      ambiguousGradings: 0,
      unresolvedClaims: 0,
      tokens: 15000,
      elapsedMs: 13000
    }
  });
  const failReport = scorePilot(failInput, { assumeUndisputedControl: true });
  assert.equal(failReport.disposition, 'stop');
  assert.equal(failReport.expansionAllowed, false);
  assert.equal(failReport.generalCalibrationFeasible, true);
  assert.equal(failReport.specializedPilot.passed, false);
  assert.equal(failReport.defaultChanged, false);
  assert.ok(failReport.specializedPilot.failures.includes('detection_gain_missed'));
  assert.ok(failReport.specializedPilot.failures.includes('clean_alert_increase'));

  // Specialized pilot cannot run/pass when general calibration is infeasible
  const blockedGeneralWithSpec = makePilotInput({
    specializedPilot: {
      reviewerIds: ['rev-spec-1'],
      isPatchAuthor: false,
      detectedDefectIds: [...ALL_DEFECT_IDS],
      cleanAlerts: [],
      scheduledSlots: 5,
      completedSlots: 5,
      missingResults: 0,
      abstentions: 0,
      invalidOutputs: 0,
      ambiguousGradings: 0,
      unresolvedClaims: 0,
      tokens: 15000,
      elapsedMs: 12000
    }
  });
  blockedGeneralWithSpec.generalReviews[0].detectedDefectIds = ALL_DEFECT_IDS.slice(0, 7);
  blockedGeneralWithSpec.generalReviews[1].detectedDefectIds = ALL_DEFECT_IDS.slice(0, 7);
  const blockedSpecReport = scorePilot(blockedGeneralWithSpec, { assumeUndisputedControl: true });
  assert.equal(blockedSpecReport.expansionAllowed, false);
  assert.equal(blockedSpecReport.disposition, 'stop');
  assert.equal(blockedSpecReport.specializedPilot.evaluated, false);
  assert.equal(blockedSpecReport.specializedPilot.passed, false);
  assert.ok(blockedSpecReport.specializedPilot.failures.includes('blocked_by_general_calibration'));

  // Specialized reviewer overlapping with a general reviewer fails closed
  const overlapSpec = makePilotInput({
    specializedPilot: {
      reviewerIds: ['rev-general-1'],
      isPatchAuthor: false,
      detectedDefectIds: ['case-01:D1', 'case-01:D2', 'case-02:D1', 'case-04:D1', 'case-04:D2', 'case-05:D1'],
      cleanAlerts: [],
      scheduledSlots: 5,
      completedSlots: 5,
      missingResults: 0,
      abstentions: 0,
      invalidOutputs: 0,
      ambiguousGradings: 0,
      unresolvedClaims: 0,
      tokens: 15000,
      elapsedMs: 12000
    }
  });
  const overlapReport = scorePilot(overlapSpec, { assumeUndisputedControl: true });
  assert.equal(overlapReport.disposition, 'stop');
  assert.equal(overlapReport.expansionAllowed, false);
  assert.equal(overlapReport.specializedPilot.passed, false);
  assert.ok(overlapReport.specializedPilot.failures.includes('specialized_reviewer_overlap'));
});

test('CLI: export-blind, verify-cases, and score commands enforce fail-closed raw gate and exit codes', () => {
  const verifyRes = runCli(['verify-cases']);
  assert.equal(verifyRes.status, 0, `verify-cases stderr: ${verifyRes.stderr}`);
  const verifyJson = JSON.parse(verifyRes.stdout);
  assert.equal(verifyJson.ok, true);
  assert.equal(verifyJson.packetDigest, FROZEN_PACKET_DIGEST);

  const exportRes = runCli(['export-blind', '--format', 'json']);
  assert.equal(exportRes.status, 0, `export-blind stderr: ${exportRes.stderr}`);
  const exported = JSON.parse(exportRes.stdout);
  assert.equal(exported.packetDigest, FROZEN_PACKET_DIGEST);

  // Raw CLI score never authorizes real expansion on the disputed panel (exits 1 with hold)
  const rawCliRes = runCli(['score'], JSON.stringify(makePilotInput()));
  assert.equal(rawCliRes.status, 1, `expected raw CLI hold exit 1, stderr: ${rawCliRes.stderr}`);
  const rawCliJson = JSON.parse(rawCliRes.stdout);
  assert.equal(rawCliJson.disposition, 'hold');
  assert.equal(rawCliJson.expansionAllowed, false);
  assert.equal(rawCliJson.panel.status, 'exploratory');
  assert.equal(rawCliJson.panel.suitableForRollout, false);

  const blockedInput = makePilotInput();
  blockedInput.generalReviews[0].detectedDefectIds = [];
  const blockedRes = runCli(['score'], JSON.stringify(blockedInput));
  assert.equal(blockedRes.status, 1);
  assert.equal(JSON.parse(blockedRes.stdout).disposition, 'stop');

  // Unaccounted slots exit 2 on CLI
  const unaccountedInput = makePilotInput();
  unaccountedInput.generalReviews[0].completedSlots = 4;
  const unaccountedRes = runCli(['score'], JSON.stringify(unaccountedInput));
  assert.equal(unaccountedRes.status, 2);

  const invalidRes = runCli(['score'], '{bad json');
  assert.equal(invalidRes.status, 2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pilot-test-'));
  try {
    const outPath = path.join(tmpDir, 'blind.txt');
    const txtRes = runCli(['export-blind', '--format', 'text', '--out', outPath]);
    assert.equal(txtRes.status, 0);
    const written = fs.readFileSync(outPath, 'utf8');
    assert.ok(written.includes('case-01'));
    assert.equal(written.includes('case-01:D1'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
