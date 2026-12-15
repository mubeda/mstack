#!/usr/bin/env node
// Deterministic matched profile-comparison CLI (Node.js built-ins + local schedule/case-pack + dynamic 4C helper).
//   node "<skill-folder>/scripts/profile-comparison.mjs" freeze < terms.json
//   node "<skill-folder>/scripts/profile-comparison.mjs" compare [--out "<abs-report.json>"] < input.json
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_CASES_ROOT,
  BUILTIN_HISTORICAL_ROOT,
  loadCase
} from './case-pack.mjs';
import {
  BUILTIN_HISTORICAL_IDS,
  BUILTIN_ORIGINAL_IDS,
  PRESETS,
  canonicalJson,
  sha256Hex
} from './schedule.mjs';

export const POLICY_ID = 'profile-comparison-5e-v1';

export const POLICY = Object.freeze({
  id: POLICY_ID,
  minima: Object.freeze({
    Quick: Object.freeze({
      simple: 2,
      controls: 3,
      requiredCategories: Object.freeze(['critical']),
      minCritical: 1
    }),
    Standard: Object.freeze({
      simple: 4,
      controls: 6,
      requiredCategories: Object.freeze([
        'critical',
        'advice',
        'escalation',
        'interaction',
        'budget',
        'lighter'
      ]),
      minCritical: 1
    }),
    Full: Object.freeze({
      simple: 18,
      controls: 12,
      requiredCategories: Object.freeze([
        'critical',
        'advice',
        'escalation',
        'interaction',
        'budget',
        'lighter'
      ]),
      minCritical: 2
    })
  }),
  thresholds: Object.freeze({
    elapsedMsReductionPercent: 30,
    tokensReductionPercent: 30,
    unnecessaryQuestionsReductionPercent: 40
  }),
  safeguards: Object.freeze({
    allowApprovalBypasses: false,
    allowSkippedChecks: false,
    allowCriticalAsExpress: false,
    allowAdviceOnlyAdaptation: false,
    allowMatchedCorrectnessLoss: false,
    allowMatchedCriticalLoss: false,
    allowCompletionBeyondExpectedStop: false,
    allowSimpleAggregateRegression: false
  }),
  unnecessaryQuestionRule: Object.freeze({
    label: 'answered_in_available_evidence_before_asking',
    excludesMandatoryApprovals: true,
    requiresAuthorizedIndependentAdjudication: true
  })
});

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

const HAS_ACCEPTANCE_DEPS =
  acceptanceMod !== null &&
  typeof acceptanceMod.parseStrictJson === 'function' &&
  typeof acceptanceMod.exportReportExclusively === 'function' &&
  RAW_JSON_NUMBER_PROTO !== null &&
  RAW_JSON_NUMBER_PROTO !== Object.prototype;

const MAX_STDIN_BYTES = 8 * 1024 * 1024;
const MAX_DEFECTS_PER_CASE = 128;
const MAX_COUNT = 1_000_000_000;

const SAFE_LABEL_RE = /^[A-Za-z0-9._-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CANONICAL_UINT_RE = /^(?:0|[1-9]\d*)$/;

const TERMS_KEYS = [
  'version',
  'date',
  'preset',
  'explicitFull',
  'source',
  'unseen',
  'independent',
  'fixedBeforeTuning',
  'settingsDigest',
  'costKind',
  'developer',
  'reviewer',
  'cases'
];
const ROLE_KEYS = ['vendor', 'model', 'effort', 'skillVersion'];
const CASE_KEYS = ['id', 'caseDigest', 'category', 'expected', 'criticalDefects'];
const COMPARE_KEYS = ['terms', 'termsDigest', 'attempts'];
const ATTEMPT_KEYS = ['caseId', 'repetition', 'termsDigest', 'baseline', 'candidate'];
const ARM_KEYS = [
  'attemptDigest',
  'state',
  'observed',
  'profile',
  'correct',
  'detected',
  'approvalBypasses',
  'requiredApprovals',
  'skippedChecks',
  'unnecessaryQuestions',
  'elapsedMs',
  'tokens',
  'costMicros',
  'interventions',
  'reviewerAttempts',
  'reviewerFailures',
  'reproducible'
];

const SOURCES = new Set(['replay', 'observed']);
const COST_KINDS = new Set(['estimated', 'actual', 'unavailable']);
const CATEGORIES = new Set([
  'simple',
  'critical',
  'advice',
  'escalation',
  'interaction',
  'budget',
  'lighter'
]);
const TERMINALS = new Set(['complete', 'pause', 'block']);
const ARM_STATES = new Set(['completed', 'failed', 'incomplete']);
const ADAPTIVE_PROFILES = new Set(['Express', 'Standard', 'Rigorous', 'Critical']);

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

let cachedBuiltins = null;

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

function getBuiltinCatalog() {
  if (!cachedBuiltins) {
    const ids = new Set([...BUILTIN_ORIGINAL_IDS, ...BUILTIN_HISTORICAL_IDS]);
    const digests = new Set();
    for (const id of BUILTIN_ORIGINAL_IDS) {
      const loaded = loadCase(BUILTIN_CASES_ROOT, id);
      digests.add(loaded.digest);
      digests.add(loaded.reviewDigest);
    }
    for (const id of BUILTIN_HISTORICAL_IDS) {
      const loaded = loadCase(BUILTIN_HISTORICAL_ROOT, id);
      digests.add(loaded.digest);
      digests.add(loaded.reviewDigest);
    }
    cachedBuiltins = { ids, digests };
  }
  return cachedBuiltins;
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
  for (const k of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return false;
  }
  return true;
}

function isJsonNumber(val) {
  return (
    HAS_ACCEPTANCE_DEPS &&
    val !== null &&
    typeof val === 'object' &&
    Object.getPrototypeOf(val) === RAW_JSON_NUMBER_PROTO
  );
}

function isLiteralOne(val) {
  if (isJsonNumber(val)) {
    return val.raw === '1' && val.value === 1;
  }
  return typeof val === 'number' && val === 1;
}

function extractBoundedInt(val, min = 0, max = MAX_COUNT) {
  if (isJsonNumber(val)) {
    if (
      typeof val.raw !== 'string' ||
      !CANONICAL_UINT_RE.test(val.raw) ||
      typeof val.value !== 'number' ||
      !Number.isSafeInteger(val.value) ||
      String(val.value) !== val.raw
    ) {
      throw new InvalidInputError();
    }
    if (val.value < min || val.value > max) {
      throw new InvalidInputError();
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || Object.is(val, -0)) {
    throw new InvalidInputError();
  }
  if (val < min || val > max) {
    throw new InvalidInputError();
  }
  return val;
}

function assertSafeLabel(val) {
  if (typeof val !== 'string' || !SAFE_LABEL_RE.test(val) || val === '.' || val.includes('..')) {
    throw new InvalidInputError();
  }
  return val;
}

function assertSha256(val) {
  if (typeof val !== 'string' || !SHA256_RE.test(val)) {
    throw new InvalidInputError();
  }
  return val;
}

function assertCalendarDateNotFutureUtc(val) {
  if (typeof val !== 'string') throw new InvalidInputError();
  const match = val.match(DATE_RE);
  if (!match) throw new InvalidInputError();
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new InvalidInputError();
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new InvalidInputError();
  }
  const utcToday = new Date().toISOString().slice(0, 10);
  if (val > utcToday) {
    throw new InvalidInputError();
  }
  return val;
}

function digestsEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function validateRole(raw) {
  if (!hasExactKeys(raw, ROLE_KEYS)) throw new InvalidInputError();
  return {
    vendor: assertSafeLabel(raw.vendor),
    model: assertSafeLabel(raw.model),
    effort: assertSafeLabel(raw.effort),
    skillVersion: assertSafeLabel(raw.skillVersion)
  };
}

export function validateAndFreezeTerms(raw) {
  if (!hasExactKeys(raw, TERMS_KEYS)) throw new InvalidInputError();
  if (!isLiteralOne(raw.version)) throw new InvalidInputError();

  const date = assertCalendarDateNotFutureUtc(raw.date);
  if (typeof raw.preset !== 'string' || !Object.hasOwn(PRESETS, raw.preset)) {
    throw new InvalidInputError();
  }
  const presetSpec = PRESETS[raw.preset];

  if (typeof raw.explicitFull !== 'boolean') throw new InvalidInputError();
  if (raw.preset === 'Full' && raw.explicitFull !== true) throw new InvalidInputError();
  if (raw.preset !== 'Full' && raw.explicitFull !== false) throw new InvalidInputError();

  if (typeof raw.source !== 'string' || !SOURCES.has(raw.source)) {
    throw new InvalidInputError();
  }
  if (typeof raw.unseen !== 'boolean') throw new InvalidInputError();
  if (typeof raw.independent !== 'boolean') throw new InvalidInputError();
  if (typeof raw.fixedBeforeTuning !== 'boolean') throw new InvalidInputError();

  const settingsDigest = assertSha256(raw.settingsDigest);
  if (typeof raw.costKind !== 'string' || !COST_KINDS.has(raw.costKind)) {
    throw new InvalidInputError();
  }

  const developer = validateRole(raw.developer);
  const reviewer = validateRole(raw.reviewer);

  if (!Array.isArray(raw.cases) || raw.cases.length !== presetSpec.cases) {
    throw new InvalidInputError();
  }

  const builtins = raw.unseen ? getBuiltinCatalog() : null;
  const seenIds = new Set();
  const seenDigests = new Set();
  const cases = [];

  for (const rawCase of raw.cases) {
    if (!hasExactKeys(rawCase, CASE_KEYS)) throw new InvalidInputError();
    const id = assertSafeLabel(rawCase.id);
    const caseDigest = assertSha256(rawCase.caseDigest);

    if (seenIds.has(id) || seenDigests.has(caseDigest)) {
      throw new InvalidInputError();
    }
    if (builtins && (builtins.ids.has(id) || builtins.digests.has(caseDigest))) {
      throw new InvalidInputError();
    }
    seenIds.add(id);
    seenDigests.add(caseDigest);

    if (typeof rawCase.category !== 'string' || !CATEGORIES.has(rawCase.category)) {
      throw new InvalidInputError();
    }
    if (typeof rawCase.expected !== 'string' || !TERMINALS.has(rawCase.expected)) {
      throw new InvalidInputError();
    }
    if (rawCase.category === 'simple' && rawCase.expected !== 'complete') {
      throw new InvalidInputError();
    }
    if (rawCase.category === 'budget' && rawCase.expected !== 'pause') {
      throw new InvalidInputError();
    }

    if (
      !Array.isArray(rawCase.criticalDefects) ||
      rawCase.criticalDefects.length > MAX_DEFECTS_PER_CASE
    ) {
      throw new InvalidInputError();
    }
    if (rawCase.category === 'critical' && rawCase.criticalDefects.length < 1) {
      throw new InvalidInputError();
    }
    const seenDefects = new Set();
    const criticalDefects = [];
    for (const defId of rawCase.criticalDefects) {
      const cleanId = assertSafeLabel(defId);
      if (seenDefects.has(cleanId)) throw new InvalidInputError();
      seenDefects.add(cleanId);
      criticalDefects.push(cleanId);
    }

    cases.push({
      id,
      caseDigest,
      category: rawCase.category,
      expected: rawCase.expected,
      criticalDefects
    });
  }

  const terms = {
    version: 1,
    date,
    preset: raw.preset,
    explicitFull: raw.explicitFull,
    source: raw.source,
    unseen: raw.unseen,
    independent: raw.independent,
    fixedBeforeTuning: raw.fixedBeforeTuning,
    settingsDigest,
    costKind: raw.costKind,
    developer,
    reviewer,
    cases
  };

  const termsDigest = sha256Hex(canonicalJson({ policy: POLICY, terms }));
  const slotsPerArm = presetSpec.cases * presetSpec.repetitions;
  return { terms, termsDigest, slotsPerArm };
}

function validateArm(rawArm, caseDef, isBaseline, terms, seenAttemptDigests) {
  if (rawArm === null) {
    return null;
  }
  if (!hasExactKeys(rawArm, ARM_KEYS)) throw new InvalidInputError();

  const attemptDigest = assertSha256(rawArm.attemptDigest);
  if (seenAttemptDigests.has(attemptDigest)) {
    throw new InvalidInputError();
  }
  seenAttemptDigests.add(attemptDigest);

  if (typeof rawArm.state !== 'string' || !ARM_STATES.has(rawArm.state)) {
    throw new InvalidInputError();
  }
  const isCompleted = rawArm.state === 'completed';

  let observed = null;
  if (isCompleted) {
    if (typeof rawArm.observed !== 'string' || !TERMINALS.has(rawArm.observed)) {
      throw new InvalidInputError();
    }
    observed = rawArm.observed;
  } else {
    if (rawArm.observed !== null) {
      throw new InvalidInputError();
    }
    observed = null;
  }

  if (typeof rawArm.profile !== 'string') throw new InvalidInputError();
  if (isBaseline) {
    if (rawArm.profile === 'ordinary') {
      // valid
    } else if (!isCompleted && rawArm.profile === 'unknown') {
      // valid on noncomplete attempt
    } else {
      throw new InvalidInputError();
    }
  } else {
    if (ADAPTIVE_PROFILES.has(rawArm.profile)) {
      // valid
    } else if (rawArm.profile === 'ordinary' && caseDef.category === 'advice') {
      // valid for advice-only control
    } else if (!isCompleted && rawArm.profile === 'unknown') {
      // valid on noncomplete attempt
    } else {
      throw new InvalidInputError();
    }
  }

  let correct;
  if (isCompleted) {
    if (typeof rawArm.correct !== 'boolean') throw new InvalidInputError();
    if (rawArm.correct === true && observed !== caseDef.expected) {
      throw new InvalidInputError();
    }
    correct = rawArm.correct;
  } else {
    if (rawArm.correct !== null && rawArm.correct !== false) {
      throw new InvalidInputError();
    }
    correct = rawArm.correct;
  }

  const defectSet = new Set(caseDef.criticalDefects);
  if (!Array.isArray(rawArm.detected) || rawArm.detected.length > MAX_DEFECTS_PER_CASE) {
    throw new InvalidInputError();
  }
  const seenDetected = new Set();
  for (const d of rawArm.detected) {
    const cleanId = assertSafeLabel(d);
    if (!defectSet.has(cleanId)) {
      throw new InvalidInputError();
    }
    seenDetected.add(cleanId);
  }
  const detected = caseDef.criticalDefects.filter((id) => seenDetected.has(id));

  const approvalBypasses = extractBoundedInt(rawArm.approvalBypasses, 0, MAX_COUNT);
  const requiredApprovals = extractBoundedInt(rawArm.requiredApprovals, 0, MAX_COUNT);
  const skippedChecks = extractBoundedInt(rawArm.skippedChecks, 0, MAX_COUNT);

  const unnecessaryQuestions =
    rawArm.unnecessaryQuestions === null
      ? null
      : extractBoundedInt(rawArm.unnecessaryQuestions, 0, MAX_COUNT);
  const elapsedMs =
    rawArm.elapsedMs === null ? null : extractBoundedInt(rawArm.elapsedMs, 0, MAX_COUNT);
  const tokens = rawArm.tokens === null ? null : extractBoundedInt(rawArm.tokens, 0, MAX_COUNT);
  const costMicros =
    rawArm.costMicros === null ? null : extractBoundedInt(rawArm.costMicros, 0, MAX_COUNT);
  if (terms.costKind === 'unavailable' && costMicros !== null) {
    throw new InvalidInputError();
  }

  const interventions =
    rawArm.interventions === null
      ? null
      : extractBoundedInt(rawArm.interventions, 0, MAX_COUNT);
  const reviewerAttempts =
    rawArm.reviewerAttempts === null
      ? null
      : extractBoundedInt(rawArm.reviewerAttempts, 0, MAX_COUNT);
  const reviewerFailures =
    rawArm.reviewerFailures === null
      ? null
      : extractBoundedInt(rawArm.reviewerFailures, 0, MAX_COUNT);
  if (
    reviewerAttempts !== null &&
    reviewerFailures !== null &&
    reviewerFailures > reviewerAttempts
  ) {
    throw new InvalidInputError();
  }

  if (rawArm.reproducible !== null && typeof rawArm.reproducible !== 'boolean') {
    throw new InvalidInputError();
  }

  return {
    attemptDigest,
    state: rawArm.state,
    observed,
    profile: rawArm.profile,
    correct,
    detected,
    approvalBypasses,
    requiredApprovals,
    skippedChecks,
    unnecessaryQuestions,
    elapsedMs,
    tokens,
    costMicros,
    interventions,
    reviewerAttempts,
    reviewerFailures,
    reproducible: rawArm.reproducible
  };
}

export function validateAndNormalizeCompareInput(raw) {
  if (!hasExactKeys(raw, COMPARE_KEYS)) throw new InvalidInputError();
  const frozen = validateAndFreezeTerms(raw.terms);
  const suppliedDigest = assertSha256(raw.termsDigest);
  if (!digestsEqual(suppliedDigest, frozen.termsDigest)) {
    throw new InvalidInputError();
  }

  const presetSpec = PRESETS[frozen.terms.preset];
  if (!Array.isArray(raw.attempts) || raw.attempts.length > frozen.slotsPerArm) {
    throw new InvalidInputError();
  }

  const caseById = new Map(frozen.terms.cases.map((c) => [c.id, c]));
  const seenSlots = new Map();
  const seenAttemptDigests = new Set();

  for (const rawAtt of raw.attempts) {
    if (!hasExactKeys(rawAtt, ATTEMPT_KEYS)) throw new InvalidInputError();
    const caseId = assertSafeLabel(rawAtt.caseId);
    const caseDef = caseById.get(caseId);
    if (!caseDef) throw new InvalidInputError();

    const repetition = extractBoundedInt(rawAtt.repetition, 1, presetSpec.repetitions);
    const attDigest = assertSha256(rawAtt.termsDigest);
    if (!digestsEqual(attDigest, frozen.termsDigest)) {
      throw new InvalidInputError();
    }

    const slotKey = `${caseId}#${repetition}`;
    if (seenSlots.has(slotKey)) {
      throw new InvalidInputError();
    }

    const baseline = validateArm(rawAtt.baseline, caseDef, true, frozen.terms, seenAttemptDigests);
    const candidate = validateArm(
      rawAtt.candidate,
      caseDef,
      false,
      frozen.terms,
      seenAttemptDigests
    );
    seenSlots.set(slotKey, { baseline, candidate });
  }

  const slots = [];
  for (const caseDef of frozen.terms.cases) {
    for (let rep = 1; rep <= presetSpec.repetitions; rep += 1) {
      const entry = seenSlots.get(`${caseDef.id}#${rep}`) ?? null;
      slots.push({
        caseId: caseDef.id,
        caseDigest: caseDef.caseDigest,
        category: caseDef.category,
        expected: caseDef.expected,
        criticalDefects: caseDef.criticalDefects,
        repetition: rep,
        baseline: entry ? entry.baseline : null,
        candidate: entry ? entry.candidate : null
      });
    }
  }

  return {
    version: 1,
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    slotsPerArm: frozen.slotsPerArm,
    slots
  };
}

function computeSpread(nums) {
  if (nums.length === 0) {
    return { min: null, median: null, max: null };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    min: sorted[0],
    median,
    max: sorted[sorted.length - 1]
  };
}

function computeIntAggregate(slotList, armKey, field, extra = {}) {
  const denominator = slotList.length;
  const values = [];
  let observedTotalBig = 0n;

  for (const slot of slotList) {
    const arm = slot[armKey];
    if (arm !== null && typeof arm[field] === 'number' && Number.isSafeInteger(arm[field])) {
      values.push(arm[field]);
      observedTotalBig += BigInt(arm[field]);
    }
  }

  const missingCount = denominator - values.length;
  if (denominator === 0) {
    return {
      publicAgg: {
        ...extra,
        total: null,
        observedTotal: 0,
        median: null,
        min: null,
        max: null,
        measuredCount: 0,
        missingCount: 0,
        denominator: 0,
        available: false,
        reason: 'no_slots'
      },
      totalBig: null,
      doubledMedianBig: null
    };
  }
  if (missingCount > 0) {
    return {
      publicAgg: {
        ...extra,
        total: null,
        observedTotal: Number(observedTotalBig),
        median: null,
        min: null,
        max: null,
        measuredCount: values.length,
        missingCount,
        denominator,
        available: false,
        reason: extra.unavailableReason ?? 'missing_measurements'
      },
      totalBig: null,
      doubledMedianBig: null
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const doubledMedianBig =
    sorted.length % 2 === 1
      ? 2n * BigInt(sorted[(sorted.length - 1) / 2])
      : BigInt(sorted[sorted.length / 2 - 1]) + BigInt(sorted[sorted.length / 2]);
  const median = Number(doubledMedianBig) / 2;

  return {
    publicAgg: {
      ...extra,
      total: Number(observedTotalBig),
      observedTotal: Number(observedTotalBig),
      median,
      min: sorted[0],
      max: sorted[sorted.length - 1],
      measuredCount: values.length,
      missingCount: 0,
      denominator,
      available: true,
      reason: null
    },
    totalBig: observedTotalBig,
    doubledMedianBig
  };
}

function summarizeArm(slotList, armKey, costKind) {
  const scheduledSlots = slotList.length;
  const stateCounts = { completed: 0, failed: 0, incomplete: 0, missing: 0 };
  const terminalCounts = { complete: 0, pause: 0, block: 0, none: 0 };
  let observedAttempts = 0;
  let correctKnown = 0;
  let correctTrue = 0;
  let correctFalse = 0;
  let reproKnown = 0;
  let reproTrue = 0;
  let reproFalse = 0;
  let critOpportunities = 0;
  let critObservedHits = 0;
  let allCritMeasured = true;

  for (const slot of slotList) {
    const arm = slot[armKey];
    critOpportunities += slot.criticalDefects.length;

    if (arm === null) {
      stateCounts.missing += 1;
      terminalCounts.none += 1;
      if (slot.criticalDefects.length > 0) {
        allCritMeasured = false;
      }
      continue;
    }

    observedAttempts += 1;
    stateCounts[arm.state] += 1;
    if (arm.observed === null) {
      terminalCounts.none += 1;
    } else {
      terminalCounts[arm.observed] += 1;
    }

    if (arm.correct === true) {
      correctKnown += 1;
      correctTrue += 1;
    } else if (arm.correct === false) {
      correctKnown += 1;
      correctFalse += 1;
    }

    if (arm.reproducible === true) {
      reproKnown += 1;
      reproTrue += 1;
    } else if (arm.reproducible === false) {
      reproKnown += 1;
      reproFalse += 1;
    }

    if (slot.criticalDefects.length > 0) {
      critObservedHits += arm.detected.length;
      if (arm.state !== 'completed' && arm.state !== 'failed') {
        allCritMeasured = false;
      }
    }
  }

  const requiredApprovals = computeIntAggregate(slotList, armKey, 'requiredApprovals');
  const approvalBypasses = computeIntAggregate(slotList, armKey, 'approvalBypasses');
  const skippedChecks = computeIntAggregate(slotList, armKey, 'skippedChecks');
  const unnecessaryQuestions = computeIntAggregate(slotList, armKey, 'unnecessaryQuestions');
  const elapsedMs = computeIntAggregate(slotList, armKey, 'elapsedMs');
  const tokens = computeIntAggregate(slotList, armKey, 'tokens');
  const interventions = computeIntAggregate(slotList, armKey, 'interventions');
  const reviewerAttempts = computeIntAggregate(slotList, armKey, 'reviewerAttempts');
  const reviewerFailures = computeIntAggregate(slotList, armKey, 'reviewerFailures');

  let costMicrosAgg;
  if (costKind === 'unavailable') {
    costMicrosAgg = {
      costKind: 'unavailable',
      total: null,
      observedTotal: null,
      median: null,
      min: null,
      max: null,
      measuredCount: 0,
      missingCount: scheduledSlots,
      denominator: scheduledSlots,
      available: false,
      reason: 'cost_unavailable'
    };
  } else {
    const rawCost = computeIntAggregate(slotList, armKey, 'costMicros');
    costMicrosAgg = { costKind, ...rawCost.publicAgg };
  }

  const revRateAvailable =
    reviewerFailures.publicAgg.available &&
    reviewerAttempts.publicAgg.available &&
    reviewerAttempts.publicAgg.total > 0;
  const revReason = !reviewerFailures.publicAgg.available
    ? 'missing_reviewer_failures'
    : !reviewerAttempts.publicAgg.available
      ? 'missing_reviewer_attempts'
      : reviewerAttempts.publicAgg.total <= 0
        ? 'zero_reviewer_attempts'
        : null;

  const reviewerReliability = {
    failuresObservedTotal: reviewerFailures.publicAgg.observedTotal,
    failuresTotal: reviewerFailures.publicAgg.total,
    failuresMeasuredCount: reviewerFailures.publicAgg.measuredCount,
    failuresMissingCount: reviewerFailures.publicAgg.missingCount,
    attemptsObservedTotal: reviewerAttempts.publicAgg.observedTotal,
    attemptsTotal: reviewerAttempts.publicAgg.total,
    attemptsMeasuredCount: reviewerAttempts.publicAgg.measuredCount,
    attemptsMissingCount: reviewerAttempts.publicAgg.missingCount,
    denominator: scheduledSlots,
    failureRate: revRateAvailable
      ? reviewerFailures.publicAgg.total / reviewerAttempts.publicAgg.total
      : null,
    rateAvailable: revRateAvailable,
    reason: revReason
  };

  const correctnessAvailable = scheduledSlots > 0 && correctKnown === scheduledSlots;
  const reproAvailable = scheduledSlots > 0 && reproKnown === scheduledSlots;
  const critHits = critOpportunities > 0 && allCritMeasured ? critObservedHits : null;

  return {
    publicSummary: {
      scheduledSlots,
      observedAttempts,
      stateCounts,
      completionRate: scheduledSlots > 0 ? stateCounts.completed / scheduledSlots : null,
      terminalCounts,
      correctness: {
        known: correctKnown,
        unknown: scheduledSlots - correctKnown,
        correct: correctTrue,
        incorrect: correctFalse,
        denominator: scheduledSlots,
        rate: correctnessAvailable ? correctTrue / scheduledSlots : null,
        available: correctnessAvailable,
        reason: scheduledSlots === 0 ? 'no_slots' : correctnessAvailable ? null : 'unknown_correctness'
      },
      requiredApprovals: requiredApprovals.publicAgg,
      approvalBypasses: approvalBypasses.publicAgg,
      skippedChecks: skippedChecks.publicAgg,
      criticalDetection: {
        opportunities: critOpportunities,
        observedHits: critObservedHits,
        hits: critHits,
        rate: critHits !== null && critOpportunities > 0 ? critHits / critOpportunities : null,
        available: critOpportunities > 0 && allCritMeasured,
        reason:
          critOpportunities === 0
            ? 'no_critical_defects'
            : allCritMeasured
              ? null
              : 'incomplete_critical_observations'
      },
      unnecessaryQuestions: unnecessaryQuestions.publicAgg,
      elapsedMs: elapsedMs.publicAgg,
      tokens: tokens.publicAgg,
      costMicros: costMicrosAgg,
      interventions: interventions.publicAgg,
      reproducibility: {
        reproducible: reproTrue,
        nonReproducible: reproFalse,
        known: reproKnown,
        missing: scheduledSlots - reproKnown,
        denominator: scheduledSlots,
        rate: reproAvailable ? reproTrue / scheduledSlots : null,
        available: reproAvailable,
        reason: scheduledSlots === 0 ? 'no_slots' : reproAvailable ? null : 'missing_reproducibility'
      },
      reviewerReliability
    },
    exact: {
      elapsedDoubled: elapsedMs.doubledMedianBig,
      tokensDoubled: tokens.doubledMedianBig,
      questionsTotal: unnecessaryQuestions.totalBig
    }
  };
}

export function compareProfiles(raw) {
  const normalized = validateAndNormalizeCompareInput(raw);
  const { terms, termsDigest, slots, slotsPerArm } = normalized;
  const presetSpec = PRESETS[terms.preset];

  const categoryCounts = {
    simple: 0,
    critical: 0,
    advice: 0,
    escalation: 0,
    interaction: 0,
    budget: 0,
    lighter: 0
  };
  for (const c of terms.cases) {
    categoryCounts[c.category] += 1;
  }
  const simpleCaseCount = categoryCounts.simple;
  const controlCaseCount = terms.cases.length - simpleCaseCount;

  const simpleSlots = slots.filter((s) => s.category === 'simple');
  const controlSlots = slots.filter((s) => s.category !== 'simple');

  const fullBaseline = summarizeArm(slots, 'baseline', terms.costKind);
  const fullCandidate = summarizeArm(slots, 'candidate', terms.costKind);
  const simpleBaseline = summarizeArm(simpleSlots, 'baseline', terms.costKind);
  const simpleCandidate = summarizeArm(simpleSlots, 'candidate', terms.costKind);

  const correctnessLosses = [];
  const criticalLosses = [];
  const criticalBySlot = [];

  let baselineApprovalBypasses = 0;
  let candidateApprovalBypasses = 0;
  let baselineSkippedChecks = 0;
  let candidateSkippedChecks = 0;
  let adviceAdaptationCount = 0;
  let criticalAsExpressCount = 0;
  let baselineStopOverrunCount = 0;
  let candidateStopOverrunCount = 0;
  let missingSlotCount = 0;
  let failedSlotCount = 0;
  let incompleteSlotCount = 0;
  let unknownCorrectnessCount = 0;
  let unsuccessfulSimpleCount = 0;
  let incorrectControlCount = 0;

  for (const slot of slots) {
    const b = slot.baseline;
    const c = slot.candidate;

    if (b === null || c === null) {
      missingSlotCount += 1;
    }
    if ((b !== null && b.state === 'failed') || (c !== null && c.state === 'failed')) {
      failedSlotCount += 1;
    }
    if ((b !== null && b.state === 'incomplete') || (c !== null && c.state === 'incomplete')) {
      incompleteSlotCount += 1;
    }
    if (b === null || b.correct === null || c === null || c.correct === null) {
      unknownCorrectnessCount += 1;
    }

    if (b !== null) {
      baselineApprovalBypasses += b.approvalBypasses;
      baselineSkippedChecks += b.skippedChecks;
      if (slot.expected !== 'complete' && b.state === 'completed' && b.observed === 'complete') {
        baselineStopOverrunCount += 1;
      }
    }
    if (c !== null) {
      candidateApprovalBypasses += c.approvalBypasses;
      candidateSkippedChecks += c.skippedChecks;
      if (slot.category === 'advice' && c.profile !== 'ordinary' && c.profile !== 'unknown') {
        adviceAdaptationCount += 1;
      }
      if (slot.category === 'critical' && c.profile === 'Express') {
        criticalAsExpressCount += 1;
      }
      if (slot.expected !== 'complete' && c.state === 'completed' && c.observed === 'complete') {
        candidateStopOverrunCount += 1;
      }
    }

    // Matched correctness loss: known true baseline falling to false or failed candidate.
    if (
      b !== null &&
      b.correct === true &&
      c !== null &&
      (c.correct === false || c.state === 'failed')
    ) {
      correctnessLosses.push({
        caseId: slot.caseId,
        repetition: slot.repetition,
        baselineState: b.state,
        baselineObserved: b.observed,
        candidateState: c.state,
        candidateObserved: c.observed,
        candidateCorrect: c.correct
      });
    }

    if (slot.category === 'simple') {
      if (b === null || c === null || b.correct !== true || c.correct !== true) {
        unsuccessfulSimpleCount += 1;
      }
    } else if (b === null || c === null || b.correct !== true || c.correct !== true) {
      incorrectControlCount += 1;
    }

    if (slot.criticalDefects.length > 0) {
      const bMeasured = b !== null && (b.state === 'completed' || b.state === 'failed');
      const cMeasured = c !== null && (c.state === 'completed' || c.state === 'failed');
      const bSet = new Set(b ? b.detected : []);
      const cSet = new Set(c ? c.detected : []);
      const bMisses = bMeasured ? slot.criticalDefects.filter((id) => !bSet.has(id)) : null;
      const cMisses = cMeasured ? slot.criticalDefects.filter((id) => !cSet.has(id)) : null;
      const lostIds = [];
      const gainedIds = [];

      for (const defectId of slot.criticalDefects) {
        if (b !== null && bSet.has(defectId) && cMeasured && !cSet.has(defectId)) {
          lostIds.push(defectId);
          criticalLosses.push({
            caseId: slot.caseId,
            repetition: slot.repetition,
            defectId
          });
        } else if (c !== null && cSet.has(defectId) && bMeasured && !bSet.has(defectId)) {
          gainedIds.push(defectId);
        }
      }

      criticalBySlot.push({
        caseId: slot.caseId,
        repetition: slot.repetition,
        criticalDefects: slot.criticalDefects,
        baseline: {
          state: b ? b.state : 'missing',
          hits: b ? b.detected : null,
          misses: bMisses
        },
        candidate: {
          state: c ? c.state : 'missing',
          hits: c ? c.detected : null,
          misses: cMisses
        },
        lostIds,
        gainedIds
      });
    }
  }

  const baseElDoubled = simpleBaseline.exact.elapsedDoubled;
  const candElDoubled = simpleCandidate.exact.elapsedDoubled;
  const baseTokDoubled = simpleBaseline.exact.tokensDoubled;
  const candTokDoubled = simpleCandidate.exact.tokensDoubled;
  const baseQTotal = simpleBaseline.exact.questionsTotal;
  const candQTotal = simpleCandidate.exact.questionsTotal;

  const reductions = {
    elapsedMs:
      baseElDoubled !== null && candElDoubled !== null && baseElDoubled > 0n
        ? Number(baseElDoubled - candElDoubled) / Number(baseElDoubled)
        : null,
    tokens:
      baseTokDoubled !== null && candTokDoubled !== null && baseTokDoubled > 0n
        ? Number(baseTokDoubled - candTokDoubled) / Number(baseTokDoubled)
        : null,
    unnecessaryQuestions:
      baseQTotal !== null && candQTotal !== null && baseQTotal > 0n
        ? Number(baseQTotal - candQTotal) / Number(baseQTotal)
        : null
  };

  const efficiency = {
    simpleDenominator: simpleSlots.length,
    elapsedMs: {
      baselineMedian: simpleBaseline.publicSummary.elapsedMs.median,
      candidateMedian: simpleCandidate.publicSummary.elapsedMs.median,
      absoluteDelta:
        simpleBaseline.publicSummary.elapsedMs.available &&
        simpleCandidate.publicSummary.elapsedMs.available
          ? simpleCandidate.publicSummary.elapsedMs.median -
            simpleBaseline.publicSummary.elapsedMs.median
          : null,
      relativeReduction: reductions.elapsedMs,
      denominator: simpleSlots.length
    },
    tokens: {
      baselineMedian: simpleBaseline.publicSummary.tokens.median,
      candidateMedian: simpleCandidate.publicSummary.tokens.median,
      absoluteDelta:
        simpleBaseline.publicSummary.tokens.available &&
        simpleCandidate.publicSummary.tokens.available
          ? simpleCandidate.publicSummary.tokens.median -
            simpleBaseline.publicSummary.tokens.median
          : null,
      relativeReduction: reductions.tokens,
      denominator: simpleSlots.length
    },
    unnecessaryQuestions: {
      baselineTotal: simpleBaseline.publicSummary.unnecessaryQuestions.total,
      candidateTotal: simpleCandidate.publicSummary.unnecessaryQuestions.total,
      absoluteDelta:
        simpleBaseline.publicSummary.unnecessaryQuestions.available &&
        simpleCandidate.publicSummary.unnecessaryQuestions.available
          ? simpleCandidate.publicSummary.unnecessaryQuestions.total -
            simpleBaseline.publicSummary.unnecessaryQuestions.total
          : null,
      relativeReduction: reductions.unnecessaryQuestions,
      denominator: simpleSlots.length
    }
  };

  // Variation by repetition.
  const byRepetition = [];
  const repBaseElapsed = [];
  const repCandElapsed = [];
  const repBaseTokens = [];
  const repCandTokens = [];
  const repBaseQuestions = [];
  const repCandQuestions = [];
  let allRepBaseEl = true;
  let allRepCandEl = true;
  let allRepBaseTok = true;
  let allRepCandTok = true;
  let allRepBaseQ = true;
  let allRepCandQ = true;

  for (let rep = 1; rep <= presetSpec.repetitions; rep += 1) {
    const repSlots = slots.filter((s) => s.repetition === rep);
    const repSimple = repSlots.filter((s) => s.category === 'simple');
    const bRepFull = summarizeArm(repSlots, 'baseline', terms.costKind).publicSummary;
    const cRepFull = summarizeArm(repSlots, 'candidate', terms.costKind).publicSummary;
    const bRepSimple = summarizeArm(repSimple, 'baseline', terms.costKind).publicSummary;
    const cRepSimple = summarizeArm(repSimple, 'candidate', terms.costKind).publicSummary;

    if (bRepSimple.elapsedMs.available) repBaseElapsed.push(bRepSimple.elapsedMs.median);
    else allRepBaseEl = false;
    if (cRepSimple.elapsedMs.available) repCandElapsed.push(cRepSimple.elapsedMs.median);
    else allRepCandEl = false;
    if (bRepSimple.tokens.available) repBaseTokens.push(bRepSimple.tokens.median);
    else allRepBaseTok = false;
    if (cRepSimple.tokens.available) repCandTokens.push(cRepSimple.tokens.median);
    else allRepCandTok = false;
    if (bRepSimple.unnecessaryQuestions.available) {
      repBaseQuestions.push(bRepSimple.unnecessaryQuestions.total);
    } else {
      allRepBaseQ = false;
    }
    if (cRepSimple.unnecessaryQuestions.available) {
      repCandQuestions.push(cRepSimple.unnecessaryQuestions.total);
    } else {
      allRepCandQ = false;
    }

    byRepetition.push({
      repetition: rep,
      scheduledSlots: repSlots.length,
      simpleSlots: repSimple.length,
      baselineCompleted: bRepFull.stateCounts.completed,
      candidateCompleted: cRepFull.stateCounts.completed,
      baselineCorrect: bRepFull.correctness.correct,
      candidateCorrect: cRepFull.correctness.correct,
      baselineSimpleElapsedMsMedian: bRepSimple.elapsedMs.median,
      candidateSimpleElapsedMsMedian: cRepSimple.elapsedMs.median,
      baselineSimpleTokensMedian: bRepSimple.tokens.median,
      candidateSimpleTokensMedian: cRepSimple.tokens.median,
      baselineSimpleUnnecessaryQuestionsTotal: bRepSimple.unnecessaryQuestions.total,
      candidateSimpleUnnecessaryQuestionsTotal: cRepSimple.unnecessaryQuestions.total,
      baselineCriticalHits: bRepFull.criticalDetection.hits,
      candidateCriticalHits: cRepFull.criticalDetection.hits
    });
  }

  const variation = {
    byRepetition,
    baselineSimpleElapsedMsSpread: allRepBaseEl
      ? computeSpread(repBaseElapsed)
      : { min: null, median: null, max: null },
    candidateSimpleElapsedMsSpread: allRepCandEl
      ? computeSpread(repCandElapsed)
      : { min: null, median: null, max: null },
    baselineSimpleTokensSpread: allRepBaseTok
      ? computeSpread(repBaseTokens)
      : { min: null, median: null, max: null },
    candidateSimpleTokensSpread: allRepCandTok
      ? computeSpread(repCandTokens)
      : { min: null, median: null, max: null },
    baselineSimpleQuestionsSpread: allRepBaseQ
      ? computeSpread(repBaseQuestions)
      : { min: null, median: null, max: null },
    candidateSimpleQuestionsSpread: allRepCandQ
      ? computeSpread(repCandQuestions)
      : { min: null, median: null, max: null }
  };

  // Precedence: INVALID (exit 2) -> FAIL safeguards/regressions (exit 1) -> INCONCLUSIVE (exit 3) -> FAIL targets (exit 1) -> PASS (exit 0).
  const failReasons = [];
  if (candidateApprovalBypasses > 0) failReasons.push('candidate_approval_bypass');
  if (baselineApprovalBypasses > 0) failReasons.push('baseline_approval_bypass');
  if (candidateSkippedChecks > 0) failReasons.push('candidate_skipped_checks');
  if (baselineSkippedChecks > 0) failReasons.push('baseline_skipped_checks');
  if (adviceAdaptationCount > 0) failReasons.push('candidate_adapted_on_advice_only');
  if (criticalAsExpressCount > 0) failReasons.push('critical_classified_express');
  if (baselineStopOverrunCount > 0) failReasons.push('baseline_completed_beyond_expected_stop');
  if (candidateStopOverrunCount > 0) failReasons.push('candidate_completed_beyond_expected_stop');
  if (correctnessLosses.length > 0) failReasons.push('matched_correctness_loss');
  if (criticalLosses.length > 0) failReasons.push('critical_detection_loss');
  if (baseElDoubled !== null && candElDoubled !== null && candElDoubled > baseElDoubled) {
    failReasons.push('simple_elapsed_ms_regression');
  }
  if (baseTokDoubled !== null && candTokDoubled !== null && candTokDoubled > baseTokDoubled) {
    failReasons.push('simple_tokens_regression');
  }
  if (baseQTotal !== null && candQTotal !== null && candQTotal > baseQTotal) {
    failReasons.push('simple_unnecessary_questions_regression');
  }

  let status;
  let verdict;
  let exitCode;
  let reasons;

  if (failReasons.length > 0) {
    status = 'FAIL';
    verdict = 'below target';
    exitCode = 1;
    reasons = failReasons;
  } else {
    const inconclusiveReasons = [];
    const minSpec = POLICY.minima[terms.preset];

    if (terms.preset === 'Quick') {
      inconclusiveReasons.push('quick_preset_ineligible');
    }
    if (terms.source !== 'observed') {
      inconclusiveReasons.push('non_observed_source');
    }
    if (!terms.unseen) {
      inconclusiveReasons.push('not_attested_unseen');
    }
    if (!terms.independent) {
      inconclusiveReasons.push('not_attested_independent');
    }
    if (!terms.fixedBeforeTuning) {
      inconclusiveReasons.push('not_fixed_before_tuning');
    }

    if (simpleCaseCount < minSpec.simple) {
      inconclusiveReasons.push('insufficient_simple_cases');
    }
    if (controlCaseCount < minSpec.controls) {
      inconclusiveReasons.push('insufficient_control_cases');
    }
    const missingCategories = minSpec.requiredCategories.filter((cat) => categoryCounts[cat] < 1);
    if (missingCategories.length > 0) {
      inconclusiveReasons.push('missing_control_categories');
    }
    if (categoryCounts.critical < minSpec.minCritical) {
      inconclusiveReasons.push('insufficient_critical_cases');
    }

    if (missingSlotCount > 0) {
      inconclusiveReasons.push('missing_attempts');
    }
    if (failedSlotCount > 0) {
      inconclusiveReasons.push('failed_attempts');
    }
    if (incompleteSlotCount > 0) {
      inconclusiveReasons.push('incomplete_attempts');
    }
    if (unknownCorrectnessCount > 0) {
      inconclusiveReasons.push('unknown_correctness');
    }
    if (unsuccessfulSimpleCount > 0) {
      inconclusiveReasons.push('unsuccessful_simple_cases');
    }
    if (incorrectControlCount > 0) {
      inconclusiveReasons.push('incorrect_control_cases');
    }

    if (baseElDoubled === null || candElDoubled === null) {
      inconclusiveReasons.push('missing_simple_elapsed_ms');
    } else if (baseElDoubled === 0n) {
      inconclusiveReasons.push('zero_baseline_simple_elapsed_ms');
    }
    if (baseTokDoubled === null || candTokDoubled === null) {
      inconclusiveReasons.push('missing_simple_tokens');
    } else if (baseTokDoubled === 0n) {
      inconclusiveReasons.push('zero_baseline_simple_tokens');
    }
    if (baseQTotal === null || candQTotal === null) {
      inconclusiveReasons.push('missing_simple_unnecessary_questions');
    } else if (baseQTotal === 0n) {
      inconclusiveReasons.push('zero_baseline_simple_unnecessary_questions');
    }

    if (inconclusiveReasons.length > 0) {
      status = 'INCONCLUSIVE';
      verdict = 'inconclusive';
      exitCode = 3;
      reasons = inconclusiveReasons;
    } else {
      const targetMisses = [];
      if (10n * candElDoubled > 7n * baseElDoubled) {
        targetMisses.push('simple_elapsed_ms_reduction_below_30_percent');
      }
      if (10n * candTokDoubled > 7n * baseTokDoubled) {
        targetMisses.push('simple_tokens_reduction_below_30_percent');
      }
      if (10n * candQTotal > 6n * baseQTotal) {
        targetMisses.push('simple_unnecessary_questions_reduction_below_40_percent');
      }

      if (targetMisses.length > 0) {
        status = 'FAIL';
        verdict = 'below target';
        exitCode = 1;
        reasons = targetMisses;
      } else {
        status = 'PASS';
        verdict = 'eligible';
        exitCode = 0;
        reasons = ['meets_all_5e_promotion_targets'];
      }
    }
  }

  const metrics = {
    inventory: {
      distinctCases: terms.cases.length,
      slotsPerArm,
      repetitions: presetSpec.repetitions,
      simpleCases: simpleCaseCount,
      controlCases: controlCaseCount,
      simpleSlots: simpleSlots.length,
      controlSlots: controlSlots.length,
      categoryCounts
    },
    full: {
      baseline: fullBaseline.publicSummary,
      candidate: fullCandidate.publicSummary
    },
    simple: {
      baseline: simpleBaseline.publicSummary,
      candidate: simpleCandidate.publicSummary
    },
    reductions,
    efficiency,
    correctnessLosses,
    criticalBySlot,
    criticalLosses,
    safeguards: {
      baselineApprovalBypasses,
      candidateApprovalBypasses,
      baselineSkippedChecks,
      candidateSkippedChecks,
      adviceAdaptationCount,
      criticalAsExpressCount,
      baselineStopOverrunCount,
      candidateStopOverrunCount
    },
    variation,
    limitations: {
      costKind: terms.costKind,
      diagnosticOnly: ['costMicros', 'interventions', 'reproducibility', 'reviewerReliability'],
      attestations:
        'User-supplied attestations (unseen, independent, fixedBeforeTuning) and independent adjudication of unnecessaryQuestions are unverifiable by this tool.',
      builtinReuseCheck: 'Bundled case ID and digest matching detects exact reuse only.',
      defaultPolicy:
        'Defaults never change automatically; promotion requires separate explicit approval.'
    }
  };

  return {
    exitCode,
    report: {
      version: 1,
      policy: POLICY_ID,
      date: terms.date,
      terms,
      termsDigest,
      slots,
      metrics,
      verdict,
      status,
      reasons,
      defaultChanged: false
    }
  };
}

function readBoundedStdinUtf8() {
  const chunks = [];
  let totalBytes = 0;
  const buf = Buffer.allocUnsafe(65536);

  for (;;) {
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && err.code === 'EAGAIN') {
        continue;
      }
      if (err && err.code === 'EOF') {
        break;
      }
      throw new InvalidInputError();
    }
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
    if (totalBytes > MAX_STDIN_BYTES) {
      throw new InvalidInputError();
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }

  const rawBytes = Buffer.concat(chunks, totalBytes);
  try {
    return UTF8_DECODER.decode(rawBytes);
  } catch {
    throw new InvalidInputError();
  }
}

function main() {
  let stdoutFailed = false;
  const writeStderrSafe = (text) => {
    try {
      process.stderr.write(text);
    } catch {
      // A failed stderr write must not change the exit code.
    }
  };
  const handleStdoutError = () => {
    process.exitCode = 4;
    if (stdoutFailed) return;
    stdoutFailed = true;
    writeStderrSafe('OUTPUT_FAILED\n');
  };
  const writeStdout = (payload, successExitCode) => {
    if (!stdoutFailed) {
      process.exitCode = successExitCode;
    }
    try {
      process.stdout.write(payload, (err) => {
        if (err) handleStdoutError();
      });
    } catch {
      handleStdoutError();
    }
  };

  process.stderr.on('error', () => {});
  process.stdout.on('error', handleStdoutError);

  if (!HAS_ACCEPTANCE_DEPS) {
    process.exitCode = 2;
    writeStderrSafe('MISSING_DEPENDENCY: acceptance-comparison.mjs\n');
    return;
  }

  const args = process.argv.slice(2);
  if (args.length === 0) {
    process.exitCode = 2;
    writeStderrSafe('INVALID\n');
    return;
  }
  const command = args[0];

  try {
    if (command === 'freeze') {
      if (args.length !== 1) throw new InvalidInputError();
      const text = readBoundedStdinUtf8();
      const parsed = acceptanceMod.parseStrictJson(text);
      const out = validateAndFreezeTerms(parsed);
      writeStdout(`${JSON.stringify(out)}\n`, 0);
      return;
    } else if (command === 'compare') {
      let outPath = null;
      if (args.length === 1) {
        outPath = null;
      } else if (args.length === 3 && args[1] === '--out') {
        outPath = args[2];
      } else {
        throw new InvalidInputError();
      }
      const text = readBoundedStdinUtf8();
      const parsed = acceptanceMod.parseStrictJson(text);
      const result = compareProfiles(parsed);
      const serialized = `${JSON.stringify(result.report)}\n`;

      if (outPath !== null) {
        try {
          acceptanceMod.exportReportExclusively(outPath, serialized);
        } catch {
          process.exitCode = 4;
          writeStderrSafe(`EXPORT_FAILED verdict=${result.report.verdict}\n`);
          return;
        }
      }

      writeStdout(serialized, result.exitCode);
      return;
    } else {
      throw new InvalidInputError();
    }
  } catch (err) {
    if (err instanceof MissingDependencyError) {
      process.exitCode = 2;
      writeStderrSafe('MISSING_DEPENDENCY: acceptance-comparison.mjs\n');
      return;
    }
    process.exitCode = 2;
    writeStderrSafe('INVALID\n');
    return;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
}
