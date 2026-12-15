import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const BENCH_SKILL = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const PREFLIGHT_SCRIPT = path.join(BENCH_SKILL, 'scripts/preflight.mjs');

function runPreflight(input, { args = [], env, cwd = REPO_ROOT } = {}) {
  const payload =
    typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input);
  return spawnSync(process.execPath, [PREFLIGHT_SCRIPT, ...args], {
    input: payload,
    encoding: 'utf8',
    cwd,
    env: env ?? process.env
  });
}

function basePilot(overrides = {}) {
  return {
    disjointFromEvaluation: true,
    scheduledSlots: 10,
    completedSlots: 10,
    missingResults: 0,
    abstentions: 0,
    ambiguousGradings: 0,
    unresolvedClaims: 0,
    criticalIdTracking: true,
    invalidOutputs: 0,
    timingBasis: 'matched',
    ...overrides
  };
}

function baseCost(overrides = {}) {
  return {
    status: 'unknown',
    comparableCurrency: null,
    required: false,
    ...overrides
  };
}

function reviewPacket({ pilot = {}, cost = {}, measures = {} } = {}) {
  return {
    version: 1,
    mode: 'review',
    pilot: basePilot({ timingBasis: 'attempt_reviewer_interval_union_sum', ...pilot }),
    cost: baseCost(cost),
    measures: {
      defectOpportunities: 6,
      baselineDetections: 5,
      cleanControls: 1,
      baselineCleanAlerts: 0,
      baselineTokens: 10000,
      baselineElapsedMs: 5000,
      ...measures
    }
  };
}

function acceptancePacket({ pilot = {}, cost = {}, measures = {} } = {}) {
  return {
    version: 1,
    mode: 'acceptance',
    pilot: basePilot(pilot),
    cost: baseCost(cost),
    measures: {
      defectOpportunities: 75,
      baselineDetections: 57,
      cleanControls: 1,
      baselineMedianTokensX2: 4000,
      baselineMedianElapsedMsX2: 2400,
      baselineTokens: 20000,
      baselineElapsedMs: 12000,
      ...measures
    }
  };
}

function profilePacket({ pilot = {}, cost = {}, measures = {} } = {}) {
  return {
    version: 1,
    mode: 'profile',
    pilot: basePilot(pilot),
    cost: baseCost(cost),
    measures: {
      baselineMedianElapsedMsX2: 2000,
      baselineMedianTokensX2: 4000,
      baselineUnnecessaryQuestions: 10,
      approvalBypasses: 0,
      criticalClassifiedExpress: 0,
      correctnessLosses: 0,
      criticalDetectionLosses: 0,
      ...measures
    }
  };
}

function lessonPacket({ pilot = {}, cost = {}, measures = {} } = {}) {
  return {
    version: 1,
    mode: 'lesson',
    pilot: basePilot(pilot),
    cost: baseCost(cost),
    measures: {
      baselineRecurrences: 10,
      baselineDiagnosisMs: 12000,
      retrievedLessons: 5,
      baselineContextTokens: 4000,
      ...measures
    }
  };
}

function preferencePacket(preference, { pilot = {}, cost = {}, measures = {} } = {}) {
  const needsActualCost = preference === 'Economy' || preference === 'Balanced';
  return {
    version: 1,
    mode: 'preference',
    preference,
    pilot: basePilot(pilot),
    cost: baseCost(
      needsActualCost
        ? { status: 'actual', comparableCurrency: true, required: true, ...cost }
        : cost
    ),
    measures: {
      baselineMedianDurationMsX2: 2000,
      baselineMedianActualCostMicrosX2: needsActualCost ? 4000 : null,
      baselineFailedOrRejected: preference === 'Quality' ? 5 : 0,
      correctnessLosses: 0,
      ...measures
    }
  };
}

function parseReport(res) {
  assert.equal(res.stderr, '', `Expected empty stderr, got: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('detection ceilings: exact bounds 5/6 vs 6/6 (+20%), 57/75 vs 58/75 (+30%), 27/27 needing 33, 66/75 needing 86, clean controls and zero denominators', () => {
  // 5/6 at +20% -> needs 6 <= 6 -> measurable (exit 0)
  const r5of6 = runPreflight(reviewPacket({ measures: { defectOpportunities: 6, baselineDetections: 5 } }));
  assert.equal(r5of6.status, 0, r5of6.stderr);
  const j5of6 = parseReport(r5of6);
  assert.equal(j5of6.version, 1);
  assert.equal(j5of6.status, 'measurable');
  assert.equal(j5of6.feasible, true);
  assert.equal(j5of6.promotionEligible, false);
  assert.equal(j5of6.defaultChanged, false);
  assert.equal(j5of6.disjointness.declared, true);
  assert.equal(j5of6.disjointness.status, 'declared_unverified');
  const m5of6 = j5of6.measures.find((m) => m.id === 'detection_ceiling');
  assert.equal(m5of6.status, 'ok');
  assert.equal(m5of6.threshold.minCandidateDetections, 6);
  assert.equal(m5of6.threshold.headroom, 0);
  assert.equal(j5of6.measures.find(m => m.id === 'clean_controls').threshold.maxCleanAlerts, 0);

  // 6/6 at +20% -> needs 8 > 6 -> blocked (exit 1)
  const r6of6 = runPreflight(reviewPacket({ measures: { defectOpportunities: 6, baselineDetections: 6 } }));
  assert.equal(r6of6.status, 1, r6of6.stderr);
  const j6of6 = parseReport(r6of6);
  assert.equal(j6of6.status, 'blocked');
  assert.equal(j6of6.feasible, false);
  const m6of6 = j6of6.measures.find((m) => m.id === 'detection_ceiling');
  assert.equal(m6of6.status, 'blocked');
  assert.equal(m6of6.threshold.minCandidateDetections, 8);
  assert.ok(j6of6.blockers.some((b) => b.measure === 'detection_ceiling'));

  // Historical 9G review case: 27/27 needing 33 -> blocked (exit 1)
  const r27 = runPreflight(reviewPacket({ measures: { defectOpportunities: 27, baselineDetections: 27 } }));
  assert.equal(r27.status, 1);
  const j27 = parseReport(r27);
  const m27 = j27.measures.find((m) => m.id === 'detection_ceiling');
  assert.equal(m27.status, 'blocked');
  assert.equal(m27.threshold.minCandidateDetections, 33);
  assert.equal(m27.threshold.shortfall, 6);

  // 57/75 at +30% -> needs 75 <= 75 -> measurable (exit 0)
  const a57 = runPreflight(acceptancePacket({ measures: { defectOpportunities: 75, baselineDetections: 57 } }));
  assert.equal(a57.status, 0, a57.stderr);
  const ja57 = parseReport(a57);
  assert.equal(ja57.status, 'measurable');
  const ma57 = ja57.measures.find((m) => m.id === 'detection_ceiling');
  assert.equal(ma57.status, 'ok');
  assert.equal(ma57.threshold.minCandidateDetections, 75);
  assert.equal(ma57.threshold.headroom, 0);

  // 58/75 at +30% -> needs 76 > 75 -> blocked (exit 1)
  const a58 = runPreflight(acceptancePacket({ measures: { defectOpportunities: 75, baselineDetections: 58 } }));
  assert.equal(a58.status, 1);
  const ja58 = parseReport(a58);
  const ma58 = ja58.measures.find((m) => m.id === 'detection_ceiling');
  assert.equal(ma58.status, 'blocked');
  assert.equal(ma58.threshold.minCandidateDetections, 76);

  // Historical 9G acceptance case: 66/75 needing 86 -> blocked (exit 1)
  const a66 = runPreflight(acceptancePacket({ measures: { defectOpportunities: 75, baselineDetections: 66 } }));
  assert.equal(a66.status, 1);
  const ja66 = parseReport(a66);
  const ma66 = ja66.measures.find((m) => m.id === 'detection_ceiling');
  assert.equal(ma66.status, 'blocked');
  assert.equal(ma66.threshold.minCandidateDetections, 86);
  assert.equal(ma66.threshold.shortfall, 11);

  // Zero denominators and missing clean controls block both review and acceptance
  for (const [label, pkt] of [
    ['review zero opportunities', reviewPacket({ measures: { defectOpportunities: 0, baselineDetections: 0 } })],
    ['review zero baseline detections', reviewPacket({ measures: { defectOpportunities: 10, baselineDetections: 0 } })],
    ['review null baseline detections', reviewPacket({ measures: { defectOpportunities: 10, baselineDetections: null } })],
    ['review zero clean controls', reviewPacket({ measures: { cleanControls: 0 } })],
    ['review zero baseline tokens', reviewPacket({ measures: { baselineTokens: 0 } })],
    ['review zero baseline elapsed', reviewPacket({ measures: { baselineElapsedMs: 0 } })],
    ['acceptance zero opportunities', acceptancePacket({ measures: { defectOpportunities: 0, baselineDetections: 0 } })],
    ['acceptance zero baseline detections', acceptancePacket({ measures: { defectOpportunities: 10, baselineDetections: 0 } })],
    ['acceptance zero clean controls', acceptancePacket({ measures: { cleanControls: 0 } })],
    ['acceptance zero median tokens', acceptancePacket({ measures: { baselineMedianTokensX2: 0 } })],
    ['acceptance missing median elapsed', acceptancePacket({ measures: { baselineMedianElapsedMsX2: null } })],
    ['acceptance null baseline tokens', acceptancePacket({ measures: { baselineTokens: null } })],
    ['acceptance zero baseline elapsed', acceptancePacket({ measures: { baselineElapsedMs: 0 } })]
  ]) {
    const res = runPreflight(pkt);
    assert.equal(res.status, 1, `${label}: expected blocked exit 1`);
    const report = parseReport(res);
    assert.equal(report.status, 'blocked', label);
    assert.ok(report.blockers.length >= 1, `${label}: expected blockers`);
  }
});

test('profile mode: exact 30/30/40 targets, 9C zero unnecessary questions, and all four blocking guardrails', () => {
  const ok = runPreflight(
    profilePacket({
      measures: {
        baselineMedianElapsedMsX2: 210,
        baselineMedianTokensX2: 202,
        baselineUnnecessaryQuestions: 11
      }
    })
  );
  assert.equal(ok.status, 0, ok.stderr);
  const jok = parseReport(ok);
  assert.equal(jok.status, 'measurable');
  assert.equal(jok.measures.find((m) => m.id === 'median_elapsed_ms').threshold.maxCandidate, 73.5);
  assert.equal(jok.measures.find((m) => m.id === 'median_tokens').threshold.maxCandidate, 70.5);
  assert.equal(jok.measures.find((m) => m.id === 'unnecessary_questions').threshold.maxCandidate, 6);

  const half = parseReport(runPreflight(profilePacket({ measures: { baselineMedianElapsedMsX2: 211 } })));
  assert.equal(half.measures.find(m => m.id === 'median_elapsed_ms').threshold.maxCandidate, 73.5);

  // Historical 9C zero questions blocks
  const zq = runPreflight(profilePacket({ measures: { baselineUnnecessaryQuestions: 0 } }));
  assert.equal(zq.status, 1);
  const jzq = parseReport(zq);
  assert.ok(jzq.blockers.some((b) => b.measure === 'unnecessary_questions' && b.code === 'zero_denominator'));

  // Zero or null baseline medians block
  for (const patch of [
    { baselineMedianElapsedMsX2: 0 },
    { baselineMedianElapsedMsX2: null },
    { baselineMedianTokensX2: 0 },
    { baselineMedianTokensX2: null },
    { baselineUnnecessaryQuestions: null }
  ]) {
    const res = runPreflight(profilePacket({ measures: patch }));
    assert.equal(res.status, 1);
    assert.equal(parseReport(res).status, 'blocked');
  }

  // All 4 guardrails block on > 0 or null
  for (const field of [
    'approvalBypasses',
    'criticalClassifiedExpress',
    'correctnessLosses',
    'criticalDetectionLosses'
  ]) {
    const breached = runPreflight(profilePacket({ measures: { [field]: 1 } }));
    assert.equal(breached.status, 1, `${field}=1 must block`);
    const jb = parseReport(breached);
    assert.equal(jb.status, 'blocked');
    assert.ok(jb.blockers.some((b) => b.code === 'guardrail_violation'), `${field}=1 must record guardrail_violation`);

    const missing = runPreflight(profilePacket({ measures: { [field]: null } }));
    assert.equal(missing.status, 1, `${field}=null must block`);
    assert.equal(parseReport(missing).status, 'blocked');
  }
});

test('lesson mode: exact 30/25/80/10 targets and 9D zero recurrences', () => {
  const ok = runPreflight(
    lessonPacket({
      measures: {
        baselineRecurrences: 11,
        baselineDiagnosisMs: 101,
        retrievedLessons: 6,
        baselineContextTokens: 15
      }
    })
  );
  assert.equal(ok.status, 0, ok.stderr);
  const jok = parseReport(ok);
  assert.equal(jok.status, 'measurable');
  assert.equal(jok.measures.find((m) => m.id === 'recurrence_reduction').threshold.maxCandidate, 7);
  assert.equal(jok.measures.find((m) => m.id === 'diagnosis_reduction').threshold.maxCandidate, 75);
  assert.equal(jok.measures.find((m) => m.id === 'lesson_relevance').threshold.minRelevant, 5);
  assert.equal(jok.measures.find((m) => m.id === 'context_growth').threshold.maxCandidate, 16);

  // Historical 9D zero recurrences blocks
  const zr = runPreflight(lessonPacket({ measures: { baselineRecurrences: 0 } }));
  assert.equal(zr.status, 1);
  const jzr = parseReport(zr);
  assert.ok(jzr.blockers.some((b) => b.measure === 'recurrence_reduction' && b.code === 'zero_denominator'));

  for (const patch of [
    { baselineRecurrences: null },
    { baselineDiagnosisMs: 0 },
    { baselineDiagnosisMs: null },
    { retrievedLessons: 0 },
    { retrievedLessons: null },
    { baselineContextTokens: 0 },
    { baselineContextTokens: null }
  ]) {
    const res = runPreflight(lessonPacket({ measures: patch }));
    assert.equal(res.status, 1);
    assert.equal(parseReport(res).status, 'blocked');
  }
});

test('preference mode: Speed (-20%), Economy (-20% actual cost), Quality (-15% failed/rejected), Balanced (correctness + actual cost), and optional vs required unknown cost', () => {
  // Speed valid with optional unknown cost
  const speedOk = runPreflight(preferencePacket('Speed', { measures: { baselineMedianDurationMsX2: 2002 } }));
  assert.equal(speedOk.status, 0, speedOk.stderr);
  const jSpeed = parseReport(speedOk);
  assert.equal(jSpeed.preference, 'Speed');
  assert.equal(jSpeed.measures.find((m) => m.id === 'speed_duration').threshold.maxCandidate, 800.5);
  const speedCost = jSpeed.measures.find((m) => m.id === 'cost');
  assert.equal(speedCost.status, 'unknown');
  assert.equal(speedCost.required, false);
  assert.equal(speedCost.blocking, false);

  // Speed zero duration blocks
  assert.equal(runPreflight(preferencePacket('Speed', { measures: { baselineMedianDurationMsX2: 0 } })).status, 1);

  // Quality valid with optional unknown cost (7 -> floor(17*7/20) = 5)
  const qualOk = runPreflight(preferencePacket('Quality', { measures: { baselineFailedOrRejected: 7 } }));
  assert.equal(qualOk.status, 0, qualOk.stderr);
  const jQual = parseReport(qualOk);
  assert.equal(jQual.measures.find((m) => m.id === 'quality_failure_rate').threshold.maxCandidate, 5);
  assert.equal(jQual.measures.find((m) => m.id === 'cost').status, 'unknown');

  // Quality zero failed/rejected blocks
  assert.equal(runPreflight(preferencePacket('Quality', { measures: { baselineFailedOrRejected: 0 } })).status, 1);

  // Economy valid with actual comparable prices
  const econOk = runPreflight(preferencePacket('Economy', { measures: { baselineMedianActualCostMicrosX2: 4002 } }));
  assert.equal(econOk.status, 0, econOk.stderr);
  const jEcon = parseReport(econOk);
  assert.equal(jEcon.measures.find((m) => m.id === 'economy_actual_cost').threshold.maxCandidate, 1600.5);
  assert.equal(jEcon.measures.find((m) => m.id === 'cost').status, 'ok');

  // Economy blocks on unknown/non-actual/non-comparable prices or zero baseline cost even when cost.required=false
  for (const pkt of [
    preferencePacket('Economy', { cost: { status: 'unknown', comparableCurrency: null, required: false }, measures: { baselineMedianActualCostMicrosX2: null } }),
    preferencePacket('Economy', { cost: { status: 'estimated', comparableCurrency: true, required: false } }),
    preferencePacket('Economy', { cost: { status: 'subscription', comparableCurrency: true, required: false } }),
    preferencePacket('Economy', { cost: { status: 'quota', comparableCurrency: true, required: false } }),
    preferencePacket('Economy', { cost: { status: 'actual', comparableCurrency: false, required: false } }),
    preferencePacket('Economy', { measures: { baselineMedianActualCostMicrosX2: 0 } })
  ]) {
    const res = runPreflight(pkt);
    assert.equal(res.status, 1);
    assert.equal(parseReport(res).status, 'blocked');
  }

  // Balanced valid with measured 0 actual cost, actual comparable prices, zero correctness losses
  const balOk = runPreflight(
    preferencePacket('Balanced', {
      measures: {
        baselineMedianDurationMsX2: 0,
        baselineMedianActualCostMicrosX2: 0,
        baselineFailedOrRejected: 0,
        correctnessLosses: 0
      }
    })
  );
  assert.equal(balOk.status, 0, balOk.stderr);
  const jBal = parseReport(balOk);
  assert.equal(jBal.status, 'measurable');
  assert.equal(jBal.measures.find((m) => m.id === 'balanced_correctness').status, 'ok');

  // Balanced blocks on correctness loss, missing correctness/duration/failures, or missing/non-actual/non-comparable prices
  for (const pkt of [
    preferencePacket('Balanced', { measures: { correctnessLosses: 1 } }),
    preferencePacket('Balanced', { measures: { correctnessLosses: null } }),
    preferencePacket('Balanced', { measures: { baselineMedianDurationMsX2: null } }),
    preferencePacket('Balanced', { measures: { baselineFailedOrRejected: null } }),
    preferencePacket('Balanced', { cost: { status: 'unknown', comparableCurrency: null, required: false }, measures: { baselineMedianActualCostMicrosX2: null } }),
    preferencePacket('Balanced', { cost: { status: 'estimated', comparableCurrency: true, required: false } }),
    preferencePacket('Balanced', { cost: { status: 'actual', comparableCurrency: false, required: false } })
  ]) {
    const res = runPreflight(pkt);
    assert.equal(res.status, 1);
    assert.equal(parseReport(res).status, 'blocked');
  }

  // Optional cost unknown passes on review; required cost unknown blocks on review
  const optCost = runPreflight(reviewPacket({ cost: { status: 'unknown', comparableCurrency: null, required: false } }));
  assert.equal(optCost.status, 0);
  assert.equal(parseReport(optCost).measures.find((m) => m.id === 'cost').status, 'unknown');

  const reqCost = runPreflight(reviewPacket({ cost: { status: 'unknown', comparableCurrency: null, required: true } }));
  assert.equal(reqCost.status, 1);
  assert.ok(parseReport(reqCost).blockers.some((b) => b.measure === 'cost'));
});

test('pilot quality and instrumentation blockers: disjointness, missing results, abstentions, ambiguous grading, unresolved claims, critical IDs, timing', () => {
  const cases = [
    ['non-disjoint practice set', { disjointFromEvaluation: false }, 'disjointness'],
    ['missing results', { completedSlots: 9, missingResults: 1 }, 'missing_results'],
    ['unaccounted slots', { completedSlots: 9, missingResults: 0, abstentions: 0 }, 'slot_accounting'],
    ['abstentions', { completedSlots: 9, abstentions: 1 }, 'abstentions'],
    ['ambiguous gradings', { ambiguousGradings: 1 }, 'ambiguous_gradings'],
    ['unresolved claims', { unresolvedClaims: 2 }, 'unresolved_claims'],
    ['no critical ID tracking', { criticalIdTracking: false }, 'critical_id_tracking'],
    ['invalid outputs', { completedSlots: 9, invalidOutputs: 1 }, 'output_shape'],
    ['slot span instead of interval union', { timingBasis: 'attempt_slot_span_ms' }, 'comparable_timing'],
    ['non-comparable timing', { timingBasis: 'mixed' }, 'comparable_timing'],
    ['zero scheduled slots', { scheduledSlots: 0, completedSlots: 0 }, 'slot_accounting']
  ];

  for (const [label, pilotPatch, expectedMeasure] of cases) {
    const res = runPreflight(reviewPacket({ pilot: pilotPatch }));
    assert.equal(res.status, 1, `${label}: expected exit 1`);
    const report = parseReport(res);
    assert.equal(report.status, 'blocked', label);
    assert.ok(
      report.blockers.some((b) => b.measure === expectedMeasure),
      `${label}: expected blocker for ${expectedMeasure}, got ${JSON.stringify(report.blockers)}`
    );
  }

  // Multiple simultaneous blockers are all reported together (no short-circuiting)
  const multi = runPreflight(
    reviewPacket({
      pilot: {
        disjointFromEvaluation: false,
        completedSlots: 8,
        missingResults: 1,
        abstentions: 1,
        ambiguousGradings: 2,
        unresolvedClaims: 3,
        criticalIdTracking: false,
        timingBasis: 'mixed'
      },
      measures: { defectOpportunities: 27, baselineDetections: 27, cleanControls: 0 }
    })
  );
  assert.equal(multi.status, 1);
  const jMulti = parseReport(multi);
  const blockerMeasures = new Set(jMulti.blockers.map((b) => b.measure));
  for (const id of [
    'disjointness',
    'missing_results',
    'abstentions',
    'ambiguous_gradings',
    'unresolved_claims',
    'critical_id_tracking',
    'comparable_timing',
    'detection_ceiling',
    'clean_controls'
  ]) {
    assert.ok(blockerMeasures.has(id), `Expected multi-blocker report to include ${id}`);
  }
  assert.ok(
    jMulti.nextSteps.some((s) => /disjoint/i.test(s) && /descriptive/i.test(s)),
    'Blocked report must mention new disjoint practice set or descriptive study'
  );
});

test('strict validation fails closed (exit 2) with empty stdout and no input echo', () => {
  const sentinel = 'SYNTHETIC_NO_ECHO_MARKER_999';
  const invalidPayloads = [
    ['unexpected CLI arg', reviewPacket(), ['--flag=' + sentinel]],
    ['empty stdin', '', []],
    ['whitespace stdin', '   \n\t  ', []],
    ['malformed JSON', `{"version":1,"sentinel":"${sentinel}"`, []],
    ['trailing token', JSON.stringify(reviewPacket()) + ' 123', []],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), []],
    ['UTF-8 BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(reviewPacket()), 'utf8')]), []],
    ['duplicate key literal', '{"version":1,"version":1,"mode":"review","pilot":{},"cost":{},"measures":{}}', []],
    ['duplicate key unicode escape', '{"version":1,"\\u0076ersion":1,"mode":"review","pilot":{},"cost":{},"measures":{}}', []],
    ['unknown top-level key', { ...reviewPacket(), [sentinel]: 1 }, []],
    ['unknown pilot key', reviewPacket({ pilot: { [sentinel]: true } }), []],
    ['unknown cost key', reviewPacket({ cost: { [sentinel]: true } }), []],
    ['unknown measures key', reviewPacket({ measures: { [sentinel]: 1 } }), []],
    ['unknown version 2', { ...reviewPacket(), version: 2 }, []],
    ['unknown mode', { ...reviewPacket(), mode: sentinel }, []],
    ['preference on review mode', { ...reviewPacket(), preference: 'Speed' }, []],
    ['missing preference on preference mode', { version: 1, mode: 'preference', pilot: basePilot(), cost: baseCost(), measures: { baselineMedianDurationMsX2: 200, baselineMedianActualCostMicrosX2: null, baselineFailedOrRejected: 0, correctnessLosses: 0 } }, []],
    ['non-canonical float 1.0', JSON.stringify(reviewPacket()).replace('"version":1', '"version":1.0'), []],
    ['non-canonical exponent 1e1', JSON.stringify(reviewPacket()).replace('"cleanControls":1', '"cleanControls":1e0'), []],
    ['negative integer', reviewPacket({ measures: { cleanControls: -1 } }), []],
    ['clean alerts above controls', reviewPacket({ measures: { baselineCleanAlerts: 2 } }), []],
    ['baselineDetections > defectOpportunities', reviewPacket({ measures: { defectOpportunities: 5, baselineDetections: 6 } }), []],
    ['slot overflow', reviewPacket({ pilot: { scheduledSlots: 10, completedSlots: 9, missingResults: 1, abstentions: 1 } }), []],
    ['failed > completed in preference', preferencePacket('Quality', { pilot: { scheduledSlots: 5, completedSlots: 5 }, measures: { baselineFailedOrRejected: 6 } }), []],
    ['unknown cost with non-null currency', reviewPacket({ cost: { status: 'unknown', comparableCurrency: true, required: false } }), []],
    ['actual cost with null currency', reviewPacket({ cost: { status: 'actual', comparableCurrency: null, required: false } }), []],
    ['unknown cost with numeric actual cost in preference', preferencePacket('Speed', { cost: { status: 'unknown', comparableCurrency: null, required: false }, measures: { baselineMedianActualCostMicrosX2: 1000 } }), []]
  ];

  for (const [label, payload, args] of invalidPayloads) {
    const res = runPreflight(payload, { args });
    assert.equal(res.status, 2, `${label}: expected exit 2, got ${res.status}`);
    assert.equal(res.stdout, '', `${label}: stdout must be empty on exit 2`);
    assert.ok(res.stderr.trim().length > 0, `${label}: stderr must report generic diagnostic`);
    assert.equal(res.stderr.includes(sentinel), false, `${label}: stderr must never echo input`);
  }

  // Exact 65536-byte boundary passes; 65537 bytes fails closed with exit 2
  const compact = JSON.stringify(reviewPacket());
  const exact64k = compact + ' '.repeat(65536 - Buffer.byteLength(compact, 'utf8'));
  assert.equal(Buffer.byteLength(exact64k, 'utf8'), 65536);
  assert.equal(runPreflight(exact64k).status, 0);

  const over64k = exact64k + ' ';
  assert.equal(Buffer.byteLength(over64k, 'utf8'), 65537);
  const resOver = runPreflight(over64k);
  assert.equal(resOver.status, 2);
  assert.equal(resOver.stdout, '');
});

test('no external clients or disk writes during preflight execution', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-10a-no-side-effects-'));
  try {
    const fakeBin = path.join(scratch, 'bin');
    const fakeHome = path.join(scratch, 'home');
    const clientLog = path.join(scratch, 'clients.log');
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    for (const cli of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(
        path.join(fakeBin, cli),
        `#!/usr/bin/env bash\necho "${cli} $*" >> "${clientLog}"\nexit 99\n`,
        { mode: 0o755 }
      );
    }
    const res = runPreflight(reviewPacket(), {
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, PATH: `${fakeBin}:${process.env.PATH ?? ''}` }
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.existsSync(clientLog), false, 'preflight must never launch external clients');
    assert.deepEqual(fs.readdirSync(fakeHome), [], 'preflight must write nothing under HOME');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('integration: references/preflight.md runnable example succeeds from a standalone skill copy and stays host-neutral', () => {
  const refPath = path.join(BENCH_SKILL, 'references/preflight.md');
  assert.equal(fs.existsSync(refPath), true, 'references/preflight.md must exist');
  const refDoc = fs.readFileSync(refPath, 'utf8');
  assert.doesNotMatch(
    refDoc,
    /\b(AskUserQuestion|ask_question|run_command|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/,
    'references/preflight.md must stay host-neutral'
  );
  assert.match(refDoc, /preflight-prompts/);
  assert.match(refDoc, /declared_unverified/);
  assert.match(refDoc, /descriptive study/i);
  assert.match(refDoc, /rollback/i);

  const exIdx = refDoc.indexOf('## Runnable example');
  assert.ok(exIdx >= 0, 'references/preflight.md must include ## Runnable example');
  const bashBlocks = [...refDoc.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable example must include a bash block');

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-10a-standalone-'));
  try {
    const standaloneSkill = path.join(scratch, 'standalone-mstack-benchmark');
    fs.cpSync(BENCH_SKILL, standaloneSkill, { recursive: true });
    const runScript = bashBlocks[0].replace('<skill-folder>', standaloneSkill);
    const syn = spawnSync('bash', ['-n'], { input: runScript, encoding: 'utf8' });
    assert.equal(syn.status, 0, `Runnable example failed bash -n: ${syn.stderr}`);

    const execRes = spawnSync('bash', ['-eu'], {
      input: runScript,
      cwd: scratch,
      encoding: 'utf8'
    });
    assert.equal(execRes.status, 0, `Runnable example failed from standalone copy: ${execRes.stderr}`);
    assert.match(execRes.stdout, /"status": "measurable"/);
    assert.match(execRes.stdout, /"status": "blocked"/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('routing, SKILL.md budgets, and docs for 10A', () => {
  const benchSkill = fs.readFileSync(path.join(BENCH_SKILL, 'SKILL.md'), 'utf8');
  const benchMatch = benchSkill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(benchMatch, 'mstack-benchmark SKILL.md must have frontmatter');
  const desc = benchMatch[1].split('\n').find((l) => l.startsWith('description:')).slice('description:'.length).trim();
  assert.ok(desc.length <= 1024, `mstack-benchmark description exceeds 1024 chars (${desc.length})`);
  const bodyBytes = Buffer.byteLength(benchMatch[2], 'utf8');
  assert.ok(bodyBytes <= 23956, `mstack-benchmark SKILL.md body exceeds 23956 bytes (${bodyBytes})`);
  const scope = benchMatch[2].split('## Ground rules')[1].split('\n2. ')[0];
  assert.match(scope, /eight explicit modes/i);
  assert.match(scope, /matched [^.\n]*offline pilot preflight/i);
  assert.match(benchMatch[2], /references\/preflight\.md/);
  assert.match(benchMatch[2], /scripts\/preflight\.mjs/);
  assert.match(benchMatch[2], /preflight-prompts/);

  const autoSkill = fs.readFileSync(
    path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'),
    'utf8'
  );
  const autoMatch = autoSkill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(Buffer.byteLength(autoMatch[2], 'utf8') <= 24000, 'mstack-auto SKILL.md body exceeds 24000 bytes');
  const routingSec = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const benchRow = routingSec.split('\n').find((l) => l.includes('`mstack-benchmark`'));
  assert.ok(benchRow, 'mstack-auto must contain mstack-benchmark row');
  assert.match(benchRow, /pilot preflight|calibration check/i);
});

test('a symlinked skill reports both measurable and blocked pilots from an unrelated directory', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot install '));
  try {
    const linked = path.join(cwd, 'linked skill');
    fs.symlinkSync(BENCH_SKILL, linked, 'junction');
    for (const hits of [5, 6]) {
      const packet = reviewPacket({ measures: { baselineDetections: hits } });
      const result = spawnSync(process.execPath, [path.join(linked, 'scripts/preflight.mjs')], {
        cwd, input: JSON.stringify(packet), encoding: 'utf8'
      });
      assert.equal(result.status, hits === 5 ? 0 : 1);
      assert.equal(parseReport(result).feasible, hits === 5);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
