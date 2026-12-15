#!/usr/bin/env node
// Deterministic offline benchmark pilot preflight & calibration CLI (10A, schema v1).
// Usage: node "<skill-folder>/scripts/preflight.mjs" < pilot.json
// Node.js 18+ built-ins + local strict JSON parser. Zero file writes, zero network, zero clients.
// Exit codes: 0 measurable, 1 blocked, 2 invalid (empty stdout, generic stderr).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const POLICY_ID = 'benchmark-preflight-10a-v1';

const MAX_STDIN_BYTES = 65536;
const MAX_INT = 1_000_000_000_000; // 1e12: safe under 13n * BigInt(n) -> Number
const CANONICAL_UINT_RE = /^(?:0|[1-9]\d*)$/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

let acceptanceMod = null;
try {
  acceptanceMod = await import('./acceptance-comparison.mjs');
} catch {
  acceptanceMod = null;
}

const RAW_JSON_NUMBER_PROTO =
  acceptanceMod !== null && typeof acceptanceMod.parseStrictJson === 'function'
    ? Object.getPrototypeOf(acceptanceMod.parseStrictJson('1'))
    : null;

const HAS_STRICT_JSON =
  acceptanceMod !== null &&
  typeof acceptanceMod.parseStrictJson === 'function' &&
  RAW_JSON_NUMBER_PROTO !== null &&
  RAW_JSON_NUMBER_PROTO !== Object.prototype;

const MODES = new Set(['review', 'acceptance', 'profile', 'lesson', 'preference']);
const PREFERENCES = new Set(['Balanced', 'Quality', 'Speed', 'Economy']);
const COST_STATUSES = new Set(['unknown', 'actual', 'estimated', 'subscription', 'quota']);

const BASE_TOP_KEYS = ['version', 'mode', 'pilot', 'cost', 'measures'];
const PREF_TOP_KEYS = ['version', 'mode', 'preference', 'pilot', 'cost', 'measures'];

const PILOT_KEYS = [
  'disjointFromEvaluation',
  'scheduledSlots',
  'completedSlots',
  'missingResults',
  'abstentions',
  'ambiguousGradings',
  'unresolvedClaims',
  'criticalIdTracking',
  'invalidOutputs', 'timingBasis'
];

const COST_KEYS = ['status', 'comparableCurrency', 'required'];

const MODE_MEASURE_KEYS = Object.freeze({
  review: ['defectOpportunities', 'baselineDetections', 'cleanControls', 'baselineCleanAlerts', 'baselineTokens', 'baselineElapsedMs'],
  acceptance: ['defectOpportunities', 'baselineDetections', 'cleanControls', 'baselineTokens', 'baselineElapsedMs',
    'baselineMedianTokensX2', 'baselineMedianElapsedMsX2'],
  profile: [
    'baselineMedianElapsedMsX2',
    'baselineMedianTokensX2',
    'baselineUnnecessaryQuestions',
    'approvalBypasses',
    'criticalClassifiedExpress',
    'correctnessLosses',
    'criticalDetectionLosses'
  ],
  lesson: [
    'baselineRecurrences',
    'baselineDiagnosisMs',
    'retrievedLessons',
    'baselineContextTokens'
  ],
  preference: [
    'baselineMedianDurationMsX2',
    'baselineMedianActualCostMicrosX2',
    'baselineFailedOrRejected',
    'correctnessLosses'
  ]
});

export const FIXED_POLICIES = Object.freeze({
  review: Object.freeze({
    detectionGain: Object.freeze({ target: '+20%', num: 6, den: 5, formula: '5 * candidate >= 6 * baseline' }),
    minCleanControls: 1,
    tokenOverheadCap: Object.freeze({ target: '<= +15%', num: 23, den: 20, formula: '20 * candidate <= 23 * baseline' }),
    elapsedOverheadCap: Object.freeze({ target: '<= +20%', num: 6, den: 5, formula: '5 * candidate <= 6 * baseline' }),
    costRequiredByPolicy: false
  }),
  acceptance: Object.freeze({
    detectionGain: Object.freeze({ target: '+30%', num: 13, den: 10, formula: '10 * candidate >= 13 * baseline' }),
    minCleanControls: 1,
    cleanAlertCap: Object.freeze({ target: '<= 5%', num: 1, den: 20, formula: '20 * alerts <= cleanControls' }),
    costRequiredByPolicy: false
  }),
  profile: Object.freeze({
    medianElapsedReduction: Object.freeze({ target: '-30%', num: 7, den: 10, formula: '10 * candidate <= 7 * baseline' }),
    medianTokensReduction: Object.freeze({ target: '-30%', num: 7, den: 10, formula: '10 * candidate <= 7 * baseline' }),
    unnecessaryQuestionsReduction: Object.freeze({ target: '-40%', num: 6, den: 10, formula: '10 * candidate <= 6 * baseline' }),
    guardrails: Object.freeze([
      'approvalBypasses === 0',
      'criticalClassifiedExpress === 0',
      'correctnessLosses === 0',
      'criticalDetectionLosses === 0'
    ]),
    costRequiredByPolicy: false
  }),
  lesson: Object.freeze({
    recurrenceReduction: Object.freeze({ target: '-30%', num: 7, den: 10, formula: '10 * candidate <= 7 * baseline' }),
    diagnosisReduction: Object.freeze({ target: '-25%', num: 3, den: 4, formula: '4 * candidate <= 3 * baseline' }),
    lessonRelevanceMin: Object.freeze({ target: '>= 80%', num: 4, den: 5, formula: '5 * relevant >= 4 * retrieved' }),
    contextGrowthCap: Object.freeze({ target: '<= +10%', num: 11, den: 10, formula: '10 * candidate <= 11 * baseline' }),
    costRequiredByPolicy: false
  }),
  preference: Object.freeze({
    Speed: Object.freeze({
      medianDurationReduction: Object.freeze({ target: '-20%', num: 4, den: 5, formula: '5 * candidate <= 4 * baseline' }),
      costRequiredByPolicy: false
    }),
    Economy: Object.freeze({
      medianActualCostReduction: Object.freeze({ target: '-20%', num: 4, den: 5, formula: '5 * candidate <= 4 * baseline' }),
      costRequiredByPolicy: true
    }),
    Quality: Object.freeze({
      failedOrRejectedReduction: Object.freeze({ target: '-15%', num: 17, den: 20, formula: '20 * candidate <= 17 * baseline' }),
      costRequiredByPolicy: false
    }),
    Balanced: Object.freeze({
      preservesCorrectness: true,
      requiresComparableDuration: true,
      requiresComparableFailureCount: true,
      costRequiredByPolicy: true
    })
  })
});

class InvalidInputError extends Error {
  constructor() {
    super('INVALID');
  }
}

class MissingDependencyError extends Error {
  constructor() {
    super('MISSING_DEPENDENCY: acceptance-comparison.mjs');
  }
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function hasExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) return false;
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) return false;
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
  }
  return true;
}

function isRawJsonNumber(val) {
  return val !== null && typeof val === 'object' && Object.getPrototypeOf(val) === RAW_JSON_NUMBER_PROTO;
}

function assertCanonicalUint(val) {
  if (!isRawJsonNumber(val)) throw new InvalidInputError();
  if (!CANONICAL_UINT_RE.test(val.raw)) throw new InvalidInputError();
  if (!Number.isSafeInteger(val.value) || val.value < 0 || val.value > MAX_INT) {
    throw new InvalidInputError();
  }
  return val.value;
}

function assertNullableCanonicalUint(val) {
  if (val === null) return null;
  return assertCanonicalUint(val);
}

function assertLiteralOne(val) {
  if (!isRawJsonNumber(val) || val.raw !== '1' || val.value !== 1) {
    throw new InvalidInputError();
  }
  return 1;
}

function assertBoolean(val) {
  if (typeof val !== 'boolean') throw new InvalidInputError();
  return val;
}

function ceilMulDiv(value, num, den) {
  const b = BigInt(value);
  const n = BigInt(num);
  const d = BigInt(den);
  return Number((b * n + d - 1n) / d);
}

function floorMulDiv(value, num, den) {
  const b = BigInt(value);
  const n = BigInt(num);
  const d = BigInt(den);
  return Number((b * n) / d);
}

function readBoundedStdin(maxBytes) {
  const chunks = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(8192);
  for (;;) {
    let bytesRead;
    try {
      bytesRead = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && err.code === 'EAGAIN') continue;
      throw new InvalidInputError();
    }
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) throw new InvalidInputError();
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, total);
}

function decodeStrictUtf8(buf) {
  if (buf.length === 0 || buf.length > MAX_STDIN_BYTES) throw new InvalidInputError();
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new InvalidInputError();
  }
  let text;
  try {
    text = UTF8_DECODER.decode(buf);
  } catch {
    throw new InvalidInputError();
  }
  if (text.trim().length === 0) throw new InvalidInputError();
  return text;
}

function validatePacket(raw) {
  if (!isPlainObject(raw)) throw new InvalidInputError();
  if (typeof raw.mode !== 'string' || !MODES.has(raw.mode)) throw new InvalidInputError();
  const mode = raw.mode;
  const expectedTop = mode === 'preference' ? PREF_TOP_KEYS : BASE_TOP_KEYS;
  if (!hasExactKeys(raw, expectedTop)) throw new InvalidInputError();

  assertLiteralOne(raw.version);

  let preference = null;
  if (mode === 'preference') {
    if (typeof raw.preference !== 'string' || !PREFERENCES.has(raw.preference)) {
      throw new InvalidInputError();
    }
    preference = raw.preference;
  }

  if (!hasExactKeys(raw.pilot, PILOT_KEYS)) throw new InvalidInputError();
  const pilot = {
    disjointFromEvaluation: assertBoolean(raw.pilot.disjointFromEvaluation),
    scheduledSlots: assertCanonicalUint(raw.pilot.scheduledSlots),
    completedSlots: assertCanonicalUint(raw.pilot.completedSlots),
    missingResults: assertCanonicalUint(raw.pilot.missingResults),
    abstentions: assertCanonicalUint(raw.pilot.abstentions),
    ambiguousGradings: assertCanonicalUint(raw.pilot.ambiguousGradings),
    unresolvedClaims: assertCanonicalUint(raw.pilot.unresolvedClaims),
    criticalIdTracking: assertBoolean(raw.pilot.criticalIdTracking),
    invalidOutputs: assertCanonicalUint(raw.pilot.invalidOutputs),
    timingBasis: raw.pilot.timingBasis
  };
  const bases = ['attempt_reviewer_interval_union_sum', 'attempt_slot_span_ms', 'matched', 'mixed', 'unknown'];
  if (!bases.includes(pilot.timingBasis)) throw new InvalidInputError();
  if (pilot.completedSlots + pilot.missingResults + pilot.abstentions + pilot.invalidOutputs > pilot.scheduledSlots) {
    throw new InvalidInputError();
  }

  if (!hasExactKeys(raw.cost, COST_KEYS)) throw new InvalidInputError();
  if (typeof raw.cost.status !== 'string' || !COST_STATUSES.has(raw.cost.status)) {
    throw new InvalidInputError();
  }
  const costStatus = raw.cost.status;
  const comparableCurrency = raw.cost.comparableCurrency;
  if (costStatus === 'unknown') {
    if (comparableCurrency !== null) throw new InvalidInputError();
  } else if (typeof comparableCurrency !== 'boolean') {
    throw new InvalidInputError();
  }
  const cost = {
    status: costStatus,
    comparableCurrency,
    required: assertBoolean(raw.cost.required)
  };

  const expectedMeasureKeys = MODE_MEASURE_KEYS[mode];
  if (!hasExactKeys(raw.measures, expectedMeasureKeys)) throw new InvalidInputError();

  const measures = {};
  for (const key of expectedMeasureKeys) {
    measures[key] = assertNullableCanonicalUint(raw.measures[key]);
  }
  if (mode === 'review' || mode === 'acceptance') {
    const { baselineDetections, defectOpportunities, cleanControls, baselineCleanAlerts } = measures;
    if (defectOpportunities === null || cleanControls === null ||
        baselineDetections > defectOpportunities || (mode === 'review' && baselineCleanAlerts > cleanControls)) {
      throw new InvalidInputError();
    }
  }
  if (mode === 'preference') {
    if (measures.baselineFailedOrRejected > pilot.completedSlots ||
        (cost.status === 'unknown' && measures.baselineMedianActualCostMicrosX2 !== null)) {
      throw new InvalidInputError();
    }
  }
  return { mode, preference, pilot, cost, measures };
}

export function evaluatePreflightText(rawText) {
  if (!HAS_STRICT_JSON) throw new MissingDependencyError();
  let parsed;
  try {
    parsed = acceptanceMod.parseStrictJson(rawText);
  } catch {
    throw new InvalidInputError();
  }
  const input = validatePacket(parsed);
  const { mode, preference, pilot, cost, measures } = input;

  const measureResults = [];
  const blockers = [];

  const policyTargets = preference ? FIXED_POLICIES.preference[preference] : FIXED_POLICIES[mode];

  function record(id, label, observed, threshold, reason, code = null, action = null, options = {}) {
    const required = options.required ?? true;
    const blocking = required && code !== null;
    const status = options.status ?? (blocking ? 'blocked' : 'ok');
    measureResults.push({ id, label, required, status, blocking, observed, threshold, reason });
    if (blocking) blockers.push({ measure: id, code, reason, action });
  }

  function zero(id, label, observed, violation, action) {
    const code = observed === null ? 'missing_guardrail' : observed === 0 ? null : violation;
    const reason = observed === null ? label + ' were not measured.' : label + ': ' + observed + '. Must be zero.';
    record(id, label, observed, { maxAllowed: 0 }, reason, code, action);
  }

  // Use integer units throughout. Even-sized samples can have a half-unit median,
  // so take the floor in doubled units and divide only when displaying the bound.
  function bound(id, label, key, rule) {
    const value = measures[key];
    const scale = key.endsWith('X2') ? 2 : 1;
    const observed = value === null ? null : value / scale;
    const threshold = rule ? { target: rule.target, formula: rule.formula } : { minBaseline: 1 / scale };
    if (value === null || value === 0) {
      const missing = value === null;
      record(id, label, observed, threshold, missing ? label + ' is unavailable.' : label + ' has a zero denominator.',
        missing ? 'missing_measure' : 'zero_denominator',
        missing ? 'Collect the measure across every required slot.' : 'Use a fresh disjoint pilot or report absolute values.');
      return;
    }
    let reason = 'Positive baseline available for overhead reporting.';
    if (rule === policyTargets.lessonRelevanceMin && rule) {
      threshold.minRelevant = ceilMulDiv(value, rule.num, rule.den);
      reason = 'At least ' + threshold.minRelevant + ' of ' + value + ' retrieved lessons must be relevant.';
    } else if (rule) {
      threshold.maxCandidate = floorMulDiv(value, rule.num, rule.den) / scale;
      reason = 'With baseline ' + observed + ', the candidate must be at most ' + threshold.maxCandidate + '.';
    }
    record(id, label, observed, threshold, reason);
  }

  const disjointness = {
    declared: pilot.disjointFromEvaluation,
    status: pilot.disjointFromEvaluation ? 'declared_unverified' : 'not_disjoint',
    note: 'An aggregate report cannot verify independence.'
  };
  record('disjointness', 'Disjoint practice set', disjointness.declared, { required: true },
    disjointness.declared ? disjointness.note : 'Independent practice cases were not confirmed.',
    disjointness.declared ? null : 'not_disjoint', 'Prepare a separate practice set.',
    { status: disjointness.declared ? disjointness.status : 'blocked' });

  const { scheduledSlots, completedSlots, missingResults, abstentions, invalidOutputs } = pilot;
  const unaccountedSlots = scheduledSlots - completedSlots - missingResults - abstentions - invalidOutputs;
  const accounting = { scheduledSlots, completedSlots, missingResults, abstentions, invalidOutputs, unaccountedSlots };
  record('slot_accounting', 'Scheduled slot accounting', accounting, { minScheduledSlots: 1, maxUnaccountedSlots: 0 },
    scheduledSlots ? unaccountedSlots + ' scheduled slots unaccounted for.' : 'No pilot observations scheduled.',
    !scheduledSlots ? 'zero_scheduled_slots' : unaccountedSlots ? 'unaccounted_slots' : null,
    'Account for each scheduled attempt exactly once.');
  zero('missing_results', 'Missing results', missingResults, 'missing_results', 'Check collection and retain failures.');
  zero('abstentions', 'Abstentions', abstentions, 'abstentions_present', 'Check why the pilot could not answer.');
  zero('output_shape', 'Invalid outputs', invalidOutputs, 'invalid_output_shape', 'Check raw replies against the required schema.');
  zero('ambiguous_gradings', 'Ambiguous gradings', pilot.ambiguousGradings, 'ambiguous_grading', 'Clarify the grading rubric.');
  zero('unresolved_claims', 'Unresolved claims', pilot.unresolvedClaims, 'unresolved_claims', 'Adjudicate unexpected claims.');
  record('critical_id_tracking', 'Critical identities', pilot.criticalIdTracking, { required: true },
    pilot.criticalIdTracking ? 'Identity tracking declared.' : 'Counts alone cannot show a lost critical detection.',
    pilot.criticalIdTracking ? null : 'missing_critical_id_tracking', 'Track critical IDs per case and repetition.');
  const requiredBasis = mode === 'review' ? 'attempt_reviewer_interval_union_sum' : 'matched';
  const comparable = pilot.timingBasis === requiredBasis;
  record('comparable_timing', 'Timing basis', pilot.timingBasis, { requiredBasis },
    comparable ? 'Comparable timing declared.' : 'Timing must use ' + requiredBasis + '.',
    comparable ? null : 'incomparable_timing', 'Use the comparison timing rule on both arms.');

  const costRequired = policyTargets.costRequiredByPolicy || cost.required;
  const priced = cost.status === 'actual' && cost.comparableCurrency === true;
  const hasAmount = mode !== 'preference' || measures.baselineMedianActualCostMicrosX2 !== null;
  const costKnown = priced && hasAmount;
  const costCode = cost.status === 'unknown' ? 'cost_unknown' :
    cost.status !== 'actual' ? 'cost_not_actual' : !priced ? 'cost_incomparable_currency' : 'missing_measure';
  record('cost', 'Actual incremental cost', { status: cost.status, comparableCurrency: cost.comparableCurrency },
    { required: costRequired, status: 'actual', comparableCurrency: true },
    costKnown ? 'Actual prices in one currency declared.' : 'Comparable incremental cost is unknown.',
    costKnown ? null : costCode, 'Supply actual incremental prices in a single currency.',
    { required: costRequired, status: costKnown ? 'ok' : costRequired ? 'blocked' : 'unknown' });

  if (mode === 'review' || mode === 'acceptance') {
    const { baselineDetections: hits, defectOpportunities: total, cleanControls, baselineCleanAlerts } = measures;
    const { target, formula, num, den } = policyTargets.detectionGain;
    const threshold = { target, formula };
    let code = hits === null ? 'missing_measure' : 'zero_denominator';
    let reason = hits === null ? 'Missing baseline detections.' : 'Relative gain requires a positive baseline.';
    if (hits > 0) {
      const needed = ceilMulDiv(hits, num, den);
      threshold.minCandidateDetections = needed;
      if (needed > total) threshold.shortfall = needed - total;
      else threshold.headroom = total - needed;
      reason = hits + '/' + total + ' needs ' + needed + ' detections from ' + total + ' opportunities for ' + target + '.';
      code = needed > total ? 'detection_ceiling_exceeded' : null;
    }
    record('detection_ceiling', 'Detection gain', { baselineDetections: hits, defectOpportunities: total },
      threshold, reason, code, 'Use a different disjoint practice set or report descriptive results.');
    const review = mode === 'review';
    const cleanThreshold = { minCleanControls: policyTargets.minCleanControls };
    if (review) cleanThreshold.maxCleanAlerts = baselineCleanAlerts;
    else {
      const cap = policyTargets.cleanAlertCap;
      cleanThreshold.cleanAlertCap = cap.target;
      cleanThreshold.maxCleanAlertsFor5Pct = floorMulDiv(cleanControls, cap.num, cap.den);
    }
    const cleanCode = !cleanControls ? 'missing_clean_controls' :
      review && baselineCleanAlerts === null ? 'missing_measure' : null;
    record('clean_controls', 'Clean controls', cleanControls, cleanThreshold,
      cleanCode ? 'Clean-control evidence is incomplete.' : review ? 'False-alert rate cannot rise.' : 'At most 5% may trigger an alert.',
      cleanCode, 'Include clean controls and grade false alerts.');
    bound('baseline_tokens', 'Baseline tokens', 'baselineTokens', policyTargets.tokenOverheadCap);
    bound('baseline_elapsed_ms', 'Baseline elapsed time (ms)', 'baselineElapsedMs', policyTargets.elapsedOverheadCap);
    if (!review) {
      bound('median_elapsed_ms', 'Median elapsed time (ms)', 'baselineMedianElapsedMsX2');
      bound('median_tokens', 'Median tokens', 'baselineMedianTokensX2');
    }
  } else if (mode === 'profile') {
    bound('median_elapsed_ms', 'Median elapsed time (ms)', 'baselineMedianElapsedMsX2', policyTargets.medianElapsedReduction);
    bound('median_tokens', 'Median tokens', 'baselineMedianTokensX2', policyTargets.medianTokensReduction);
    bound('unnecessary_questions', 'Unnecessary questions', 'baselineUnnecessaryQuestions', policyTargets.unnecessaryQuestionsReduction);
    zero('approval_bypasses', 'Approval bypasses', measures.approvalBypasses, 'guardrail_violation', 'Restore approval checks.');
    zero('critical_classified_express', 'Critical cases classified Express', measures.criticalClassifiedExpress,
      'guardrail_violation', 'Correct the profile classification.');
    zero('correctness_losses', 'Correctness losses', measures.correctnessLosses, 'guardrail_violation', 'Check paired correctness.');
    zero('critical_detection_losses', 'Critical losses', measures.criticalDetectionLosses, 'guardrail_violation', 'Check critical identities.');
  } else if (mode === 'lesson') {
    bound('recurrence_reduction', 'Recurrences', 'baselineRecurrences', policyTargets.recurrenceReduction);
    bound('diagnosis_reduction', 'Diagnosis time (ms)', 'baselineDiagnosisMs', policyTargets.diagnosisReduction);
    bound('lesson_relevance', 'Retrieved lessons', 'retrievedLessons', policyTargets.lessonRelevanceMin);
    bound('context_growth', 'Context tokens', 'baselineContextTokens', policyTargets.contextGrowthCap);
  } else {
    const balanced = preference === 'Balanced';
    zero(balanced ? 'balanced_correctness' : 'correctness_losses', 'Correctness losses',
      measures.correctnessLosses, 'correctness_loss', 'Grade paired outcomes and resolve correctness losses.');
    if (preference === 'Speed') {
      bound('speed_duration', 'Median duration (ms)', 'baselineMedianDurationMsX2', policyTargets.medianDurationReduction);
    } else if (preference === 'Quality') {
      bound('quality_failure_rate', 'Failed or rejected attempts', 'baselineFailedOrRejected', policyTargets.failedOrRejectedReduction);
    } else if (preference === 'Economy') {
      if (priced) bound('economy_actual_cost', 'Median cost (micros)', 'baselineMedianActualCostMicrosX2', policyTargets.medianActualCostReduction);
      else record('economy_actual_cost', 'Median cost (micros)', null, policyTargets.medianActualCostReduction,
        'No comparable cost baseline.', 'cost_not_comparable_actual', 'Measure incremental prices.');
    } else {
      for (const [id, label, key] of [
        ['balanced_duration', 'Median duration (ms)', 'baselineMedianDurationMsX2'],
        ['balanced_actual_cost', 'Median cost (micros)', 'baselineMedianActualCostMicrosX2'],
        ['balanced_failures', 'Failed or rejected attempts', 'baselineFailedOrRejected']
      ]) {
        const missing = measures[key] === null || (id === 'balanced_actual_cost' && !priced);
        const value = missing ? null : measures[key] / (key.endsWith('X2') ? 2 : 1);
        record(id, label, value, { minObserved: 0 }, missing ? 'Missing comparable evidence.' : 'Baseline available.',
          missing ? 'missing_measure' : null, 'Record comparable ' + label + ' for both arms.');
      }
    }
  }

  const feasible = blockers.length === 0;
  const nextSteps = feasible
    ? [
        'Freeze a fresh, disjoint evaluation set (never reuse practice pilot cases for promotion evidence).',
        'Preserve all observations once evaluation collection starts; never drop failures or tune on evaluation cases.',
        'A measurable pilot does not establish promotion eligibility; run the matched comparison under separate explicit authorization.'
      ]
    : [
        'Address the listed calibration or instrumentation blockers and run a new disjoint practice pilot, or switch to a descriptive study with no promotion claim.',
        'Preserve all observations once collection starts; never modify frozen terms or drop failed slots.'
      ];

  return {
    version: 1,
    policy: POLICY_ID,
    mode,
    preference,
    status: feasible ? 'measurable' : 'blocked',
    feasible,
    promotionEligible: false,
    defaultChanged: false,
    disjointness,
    policyTargets,
    measures: measureResults,
    blockers,
    nextSteps,
    limitations: [
      'Self-reported aggregate pilot data cannot verify disjointness, calibration, or future statistical power.',
      'A measurable pilot cannot establish promotion eligibility and changes no defaults.',
      'Runs offline with zero external calls, zero file writes, and zero benchmark history changes.'
    ]
  };
}

function main() {
  if (process.argv.length > 2) {
    process.stderr.write('INVALID\n');
    process.exit(2);
  }
  try {
    const buf = readBoundedStdin(MAX_STDIN_BYTES);
    const text = decodeStrictUtf8(buf);
    const report = evaluatePreflightText(text);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.feasible ? 0 : 1;
  } catch (err) {
    if (err instanceof MissingDependencyError) {
      process.stderr.write(`${err.message}\n`);
    } else {
      process.stderr.write('INVALID\n');
    }
    process.exit(2);
  }
}

const isMain =
  process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
