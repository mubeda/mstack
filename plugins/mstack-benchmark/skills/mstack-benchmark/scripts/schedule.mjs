import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_CASES_ROOT,
  BUILTIN_HISTORICAL_ROOT,
  loadCase,
  reviewFiles
} from './case-pack.mjs';
import { assignFocus } from './focus-map.mjs';
import { InputError } from './validate-input.mjs';

export const PRESETS = Object.freeze({
  Quick: Object.freeze({ cases: 5, repetitions: 1 }),
  Standard: Object.freeze({ cases: 10, repetitions: 3 }),
  Full: Object.freeze({ cases: 30, repetitions: 3 })
});

export const BUILTIN_ORIGINAL_IDS = Object.freeze([
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
]);

export const BUILTIN_HISTORICAL_IDS = Object.freeze([
  '06-pool',
  '07-round',
  '08-inventory',
  '09-copy',
  '10-phase'
]);

export const DEFAULT_QUICK_CASES = Object.freeze(
  BUILTIN_ORIGINAL_IDS.map((id) => Object.freeze({ origin: 'builtin', id }))
);

export const DEFAULT_STANDARD_CASES = Object.freeze([
  ...BUILTIN_ORIGINAL_IDS.map((id) => Object.freeze({ origin: 'builtin', id })),
  ...BUILTIN_HISTORICAL_IDS.map((id) => Object.freeze({ origin: 'historical', id }))
]);

export const VENDORS = Object.freeze(['claude', 'codex', 'antigravity']);
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const LEGACY_FACTORS = Object.freeze(['model', 'effort', 'vendor configuration']);
export const FACTORS = Object.freeze([...LEGACY_FACTORS, 'review mode']);
export const REVIEW_MODES = Object.freeze(['general', 'specialized']);
export const FOCUS_CODES = Object.freeze(['C', 'A', 'R']);
export const SOURCES = Object.freeze(['replay', 'live']);
export const EXECUTION_LAYOUTS = Object.freeze(['sequential', 'parallel']);
export const WORKSPACE_DISCLOSURE =
  'Workspace is scoped to before/index.mjs and change.diff, but reads outside the workspace may still be possible.';
export const MIXED_PROJECT_COMPATIBILITY_WARNING =
  'Starting a review-mode comparison writes a schemaVersion 2 run into this project snapshot. Older mstack-benchmark installs will reject the entire mixed project snapshot with IncompatibleFormatError and cannot inspect, export, delete, or prune runs in that project.';
export const HOLDOUT_REUSE_DISCLOSURE =
  'Holdout digest reuse is checked only against retained runs in this project; pruning, deletion, different project scopes, or edited case content limit detection.';

const BUILTIN_ORIGINAL_SET = new Set(BUILTIN_ORIGINAL_IDS);
const BUILTIN_HISTORICAL_SET = new Set(BUILTIN_HISTORICAL_IDS);
const VENDOR_SET = new Set(VENDORS);
const EFFORT_SET = new Set(EFFORTS);
const FACTOR_SET = new Set(FACTORS);
const SOURCE_SET = new Set(SOURCES);
const LAYOUT_SET = new Set(EXECUTION_LAYOUTS);
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);

const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const OPAQUE_LABEL_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DIFFICULTY_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MODEL_RE = /^[A-Za-z0-9._-]{1,128}$/;
const VERSION_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const REQUEST_KEYS = new Set([
  'schemaVersion',
  'project',
  'preset',
  'explicitFull',
  'source',
  'factor',
  'configurations',
  'cases',
  'environment',
  'executionLayout',
  'budget',
  'difficultyLabels',
  'holdoutDigests',
  'tuningDigests',
  'holdoutAttestation',
  'evidenceRequirements',
  'skillVersions'
]);

const CONFIG_KEYS = new Set(['id', 'label', 'budget', 'roster']);
const CONFIG_KEYS_REVIEW_MODE = new Set(['id', 'label', 'budget', 'roster', 'reviewMode']);
const FOCUS_CODE_SET = new Set(FOCUS_CODES);
const ROSTER_ROW_KEYS = new Set(['slot', 'role', 'vendor', 'modelVersion', 'effort']);
const CASE_SPEC_KEYS = new Set(['origin', 'id', 'root', 'split']);
const BUDGET_KEYS = new Set(['maxCalls', 'maxElapsedMs', 'maxTokens', 'maxCost']);
const EVIDENCE_KEYS = new Set([
  'requireTokens',
  'requireCost',
  'requireElapsedMs',
  'requireConfinement',
  'minCleanControls',
  'minDefectiveCases'
]);
const ATTESTATION_KEYS = new Set(['attestedUnseen', 'fixedBeforeTuning', 'attestedAt']);

let cachedBuiltinDigests = null;

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort(compareAscii);
  const parts = [];
  for (const key of keys) {
    if (value[key] === undefined) {
      continue;
    }
    parts.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${parts.join(',')}}`;
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function assertPlainObject(value, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InputError(`${label} must be an object`);
  }
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new InputError(`${label} has unknown field "${key}"`);
    }
  }
}

function assertAsciiId(value, label) {
  if (typeof value !== 'string' || !ASCII_ID_RE.test(value)) {
    throw new InputError(`${label} must be a 1-64 character ASCII ID`);
  }
}

function setOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

function getOwn(target, key) {
  return Object.hasOwn(target, key) ? Object.getOwnPropertyDescriptor(target, key).value : undefined;
}

function assertOpaqueLabel(value, label) {
  if (typeof value !== 'string' || !OPAQUE_LABEL_RE.test(value)) {
    throw new InputError(
      `${label} must be a 1-64 character opaque ASCII token (letters, digits, underscores or hyphens)`
    );
  }
}

function assertNonNegativeFiniteOrNull(value, label) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InputError(`${label} must be a finite nonnegative number or null`);
  }
  return value;
}

function assertNonNegativeInt(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new InputError(`${label} must be a nonnegative integer`);
  }
  return value;
}

function assertDigestList(list, label) {
  if (!Array.isArray(list)) {
    throw new InputError(`${label} must be an array`);
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of list) {
    if (typeof entry !== 'string' || !SHA256_RE.test(entry)) {
      throw new InputError(`${label} entries must be 64-character lowercase SHA-256 hex strings`);
    }
    if (!seen.has(entry)) {
      seen.add(entry);
      normalized.push(entry);
    }
  }
  normalized.sort(compareAscii);
  return normalized;
}

function validateBudget(budget, label) {
  assertPlainObject(budget, label);
  assertAllowedKeys(budget, BUDGET_KEYS, label);
  if (
    typeof budget.maxCalls !== 'number' ||
    !Number.isInteger(budget.maxCalls) ||
    budget.maxCalls < 1
  ) {
    throw new InputError(`${label}.maxCalls must be a positive integer`);
  }
  return {
    maxCalls: budget.maxCalls,
    maxElapsedMs: assertNonNegativeFiniteOrNull(budget.maxElapsedMs, `${label}.maxElapsedMs`),
    maxTokens: assertNonNegativeFiniteOrNull(budget.maxTokens, `${label}.maxTokens`),
    maxCost: assertNonNegativeFiniteOrNull(budget.maxCost, `${label}.maxCost`)
  };
}

export function buildReviewModeEligibilityPolicy(evidenceRequirements) {
  return {
    policyId: 'review-mode-2b-v1',
    minRelativeDetectionGain: { num: 1, den: 5 },
    maxCriticalLosses: 0,
    maxCleanFalseAlertIncrease: 0,
    maxRelativeTokenOverhead: { num: 3, den: 20 },
    maxRelativeElapsedOverhead: { num: 1, den: 5 },
    requireAllCasesAttestedHoldouts: true,
    minDefectiveHoldoutCases: Math.max(5, evidenceRequirements.minDefectiveCases),
    minBaselineDetectedDistinctCases: 5,
    minCleanControls: Math.max(1, evidenceRequirements.minCleanControls),
    minCriticalReferences: 1,
    requirePositiveBaselineTokens: true,
    requirePositiveBaselineElapsedMs: true,
    requireTokens: true,
    requireElapsedMs: true,
    elapsedBasis: 'attempt_reviewer_interval_union_sum'
  };
}

export function validateSpecializedFocusMap(specializedFocus, rosterSlots, label) {
  assertPlainObject(specializedFocus, label);
  if (!Array.isArray(rosterSlots) || (rosterSlots.length !== 2 && rosterSlots.length !== 3)) {
    throw new InputError(`${label} requires 2 or 3 roster slots`);
  }
  const expectedSet = new Set(rosterSlots);
  const actualKeys = Object.keys(specializedFocus);
  if (actualKeys.length !== rosterSlots.length) {
    throw new InputError(`${label} must have exactly one entry per roster slot`);
  }
  const allCodes = new Set();
  const sizes = [];
  for (const key of actualKeys) {
    if (!expectedSet.has(key)) {
      throw new InputError(`${label} has unknown slot "${key}"`);
    }
    const codes = getOwn(specializedFocus, key);
    if (!Array.isArray(codes) || codes.length === 0) {
      throw new InputError(`${label}["${key}"] must be a non-empty array of focus codes`);
    }
    const seenInSlot = new Set();
    for (const code of codes) {
      if (typeof code !== 'string' || !FOCUS_CODE_SET.has(code)) {
        throw new InputError(`${label}["${key}"] has invalid focus code "${String(code)}"`);
      }
      if (seenInSlot.has(code)) {
        throw new InputError(`${label}["${key}"] has duplicate focus code "${code}"`);
      }
      if (allCodes.has(code)) {
        throw new InputError(`${label} duplicates focus code "${code}" across reviewers`);
      }
      seenInSlot.add(code);
      allCodes.add(code);
    }
    sizes.push(codes.length);
  }
  if (allCodes.size !== 3) {
    throw new InputError(`${label} must cover all three focus codes (C, A, R) exactly once`);
  }
  const sortedSizes = [...sizes].sort((a, b) => a - b);
  if (rosterSlots.length === 2) {
    if (sortedSizes[0] !== 1 || sortedSizes[1] !== 2) {
      throw new InputError(`${label} for 2 reviewers must split focus codes 1+2`);
    }
  } else if (sortedSizes[0] !== 1 || sortedSizes[1] !== 1 || sortedSizes[2] !== 1) {
    throw new InputError(`${label} for 3 reviewers must split focus codes 1+1+1`);
  }
}

function validateEvidenceRequirements(evidence, factor) {
  assertPlainObject(evidence, 'evidenceRequirements');
  assertAllowedKeys(evidence, EVIDENCE_KEYS, 'evidenceRequirements');
  const isReviewMode = factor === 'review mode';
  const boolOrDefault = (key, fallback) => {
    if (!Object.hasOwn(evidence, key)) {
      return fallback;
    }
    if (typeof evidence[key] !== 'boolean') {
      throw new InputError(`evidenceRequirements.${key} must be a boolean`);
    }
    return evidence[key];
  };
  const requireTokens = boolOrDefault('requireTokens', isReviewMode ? true : false);
  const requireElapsedMs = boolOrDefault('requireElapsedMs', true);
  if (isReviewMode && requireTokens === false) {
    throw new InputError('Factor "review mode" cannot set evidenceRequirements.requireTokens to false');
  }
  if (isReviewMode && requireElapsedMs === false) {
    throw new InputError('Factor "review mode" cannot set evidenceRequirements.requireElapsedMs to false');
  }
  return {
    requireTokens,
    requireCost: boolOrDefault('requireCost', false),
    requireElapsedMs,
    requireConfinement: boolOrDefault('requireConfinement', false),
    minCleanControls: Object.hasOwn(evidence, 'minCleanControls')
      ? assertNonNegativeInt(evidence.minCleanControls, 'evidenceRequirements.minCleanControls')
      : 1,
    minDefectiveCases: Object.hasOwn(evidence, 'minDefectiveCases')
      ? assertNonNegativeInt(evidence.minDefectiveCases, 'evidenceRequirements.minDefectiveCases')
      : 1
  };
}

function validateSkillVersions(skillVersions) {
  assertPlainObject(skillVersions, 'skillVersions');
  const keys = Object.keys(skillVersions).sort(compareAscii);
  if (keys.length === 0) {
    throw new InputError('skillVersions must contain at least one skill version');
  }
  const normalized = {};
  for (const key of keys) {
    assertAsciiId(key, 'skillVersions key');
    const val = getOwn(skillVersions, key);
    if (typeof val !== 'string' || !VERSION_RE.test(val) || val.includes('..')) {
      throw new InputError(`skillVersions["${key}"] must be a valid version string`);
    }
    setOwn(normalized, key, val);
  }
  return normalized;
}

function validateAttestation(attestation) {
  if (attestation === undefined || attestation === null) {
    return null;
  }
  assertPlainObject(attestation, 'holdoutAttestation');
  assertAllowedKeys(attestation, ATTESTATION_KEYS, 'holdoutAttestation');
  if (typeof attestation.attestedUnseen !== 'boolean') {
    throw new InputError('holdoutAttestation.attestedUnseen must be a boolean');
  }
  if (typeof attestation.fixedBeforeTuning !== 'boolean') {
    throw new InputError('holdoutAttestation.fixedBeforeTuning must be a boolean');
  }
  let attestedAt = null;
  if (Object.hasOwn(attestation, 'attestedAt') && attestation.attestedAt !== null) {
    if (typeof attestation.attestedAt !== 'string' || !ISO_UTC_RE.test(attestation.attestedAt)) {
      throw new InputError('holdoutAttestation.attestedAt must be a UTC ISO-8601 timestamp');
    }
    attestedAt = attestation.attestedAt;
  }
  return {
    attestedUnseen: attestation.attestedUnseen,
    fixedBeforeTuning: attestation.fixedBeforeTuning,
    attestedAt
  };
}

function extractBaseModel(vendor, modelVersion, effort, label) {
  if (vendor !== 'antigravity') {
    return modelVersion;
  }
  const suffix = `-${effort}`;
  if (!modelVersion.endsWith(suffix) || modelVersion.length <= suffix.length) {
    throw new InputError(
      `${label} modelVersion "${modelVersion}" must end with effort suffix "${suffix}"`
    );
  }
  return modelVersion.slice(0, modelVersion.length - suffix.length);
}

function validateConfiguration(config, index, factor) {
  const label = `configurations[${index}]`;
  const isReviewMode = factor === 'review mode';
  assertPlainObject(config, label);
  assertAllowedKeys(config, isReviewMode ? CONFIG_KEYS_REVIEW_MODE : CONFIG_KEYS, label);
  assertAsciiId(config.id, `${label}.id`);
  const displayLabel = Object.hasOwn(config, 'label') ? config.label : config.id;
  assertOpaqueLabel(displayLabel, `${label}.label`);
  const budget = Object.hasOwn(config, 'budget') && config.budget !== null
    ? validateBudget(config.budget, `${label}.budget`)
    : null;

  if (isReviewMode) {
    const expectedMode = index === 0 ? 'general' : 'specialized';
    if (config.reviewMode !== expectedMode) {
      throw new InputError(
        `${label}.reviewMode must be "${expectedMode}" for factor "review mode" (configurations[0] is general, configurations[1] is specialized)`
      );
    }
    if (!Array.isArray(config.roster) || config.roster.length < 2 || config.roster.length > 3) {
      throw new InputError(`${label}.roster must contain 2 or 3 reviewer rows for factor "review mode"`);
    }
  } else if (!Array.isArray(config.roster) || config.roster.length < 1 || config.roster.length > 3) {
    throw new InputError(`${label}.roster must contain between 1 and 3 reviewer rows`);
  }

  const seenSlots = new Set();
  const seenVendors = new Set();
  const roster = [];

  for (let i = 0; i < config.roster.length; i += 1) {
    const row = config.roster[i];
    const rowLabel = `${label}.roster[${i}]`;
    assertPlainObject(row, rowLabel);
    assertAllowedKeys(row, ROSTER_ROW_KEYS, rowLabel);
    assertAsciiId(row.slot, `${rowLabel}.slot`);
    assertAsciiId(row.role, `${rowLabel}.role`);
    if (typeof row.vendor !== 'string' || !VENDOR_SET.has(row.vendor)) {
      throw new InputError(`${rowLabel}.vendor "${String(row.vendor)}" is not supported`);
    }
    if (
      typeof row.modelVersion !== 'string' ||
      !MODEL_RE.test(row.modelVersion) ||
      row.modelVersion.includes('..')
    ) {
      throw new InputError(`${rowLabel}.modelVersion must be a valid model identifier`);
    }
    if (typeof row.effort !== 'string' || !EFFORT_SET.has(row.effort)) {
      throw new InputError(`${rowLabel}.effort "${String(row.effort)}" is not supported`);
    }
    if (seenSlots.has(row.slot)) {
      throw new InputError(`${label}.roster has duplicate slot "${row.slot}"`);
    }
    if (seenVendors.has(row.vendor)) {
      throw new InputError(`${label}.roster has duplicate vendor "${row.vendor}"`);
    }
    seenSlots.add(row.slot);
    seenVendors.add(row.vendor);

    const baseModel = extractBaseModel(row.vendor, row.modelVersion, row.effort, rowLabel);
    roster.push({
      slot: row.slot,
      role: row.role,
      vendor: row.vendor,
      modelVersion: row.modelVersion,
      baseModel,
      effort: row.effort
    });
  }

  const result = {
    id: config.id,
    label: displayLabel,
    budget,
    roster
  };
  if (isReviewMode) {
    result.reviewMode = config.reviewMode;
  }
  return result;
}

function validateMatchedPair(configA, configB, factor) {
  if (configA.id === configB.id) {
    throw new InputError('Configurations must have distinct ids');
  }
  if (canonicalJson(configA.budget) !== canonicalJson(configB.budget)) {
    throw new InputError('Configurations must have identical budgets');
  }
  if (configA.roster.length !== configB.roster.length) {
    throw new InputError('Configurations must have equal roster lengths');
  }

  if (factor === 'review mode') {
    if (configA.reviewMode !== 'general' || configB.reviewMode !== 'specialized') {
      throw new InputError(
        'Factor "review mode" requires configurations[0].reviewMode "general" and configurations[1].reviewMode "specialized"'
      );
    }
    if (configA.roster.length < 2 || configA.roster.length > 3) {
      throw new InputError('Factor "review mode" requires 2 or 3 matching reviewers');
    }
    for (let i = 0; i < configA.roster.length; i += 1) {
      const rowA = configA.roster[i];
      const rowB = configB.roster[i];
      if (rowA.slot !== rowB.slot) {
        throw new InputError(`Roster slot mismatch at index ${i}: "${rowA.slot}" vs "${rowB.slot}"`);
      }
      if (rowA.role !== rowB.role) {
        throw new InputError(`Roster role mismatch at slot "${rowA.slot}"`);
      }
      if (
        rowA.vendor !== rowB.vendor ||
        rowA.modelVersion !== rowB.modelVersion ||
        rowA.baseModel !== rowB.baseModel ||
        rowA.effort !== rowB.effort
      ) {
        throw new InputError(
          `Factor "review mode" requires identical ordered rosters (mismatch at slot "${rowA.slot}")`
        );
      }
    }
    return null;
  }

  let variedSlot = null;

  for (let i = 0; i < configA.roster.length; i += 1) {
    const rowA = configA.roster[i];
    const rowB = configB.roster[i];
    if (rowA.slot !== rowB.slot) {
      throw new InputError(`Roster slot mismatch at index ${i}: "${rowA.slot}" vs "${rowB.slot}"`);
    }
    if (rowA.role !== rowB.role) {
      throw new InputError(`Roster role mismatch at slot "${rowA.slot}"`);
    }

    const sameVendor = rowA.vendor === rowB.vendor;
    const sameEffort = rowA.effort === rowB.effort;
    const sameBaseModel = rowA.baseModel === rowB.baseModel;
    const sameModelVersion = rowA.modelVersion === rowB.modelVersion;

    if (sameVendor && sameEffort && sameModelVersion) {
      continue;
    }

    if (variedSlot !== null) {
      throw new InputError(
        `More than one slot differs between configurations ("${variedSlot}" and "${rowA.slot}")`
      );
    }
    variedSlot = rowA.slot;

    if (factor === 'model') {
      if (!sameVendor || !sameEffort || sameBaseModel) {
        throw new InputError(
          `Factor "model" at slot "${rowA.slot}" must vary only the model while keeping vendor and effort matched`
        );
      }
    } else if (factor === 'effort') {
      if (!sameVendor || sameEffort) {
        throw new InputError(
          `Factor "effort" at slot "${rowA.slot}" must vary only effort on the same vendor`
        );
      }
      if (rowA.vendor === 'antigravity') {
        if (!sameBaseModel || sameModelVersion) {
          throw new InputError(
            `Factor "effort" at slot "${rowA.slot}" must keep the base model identical while changing the effort suffix`
          );
        }
      } else if (!sameModelVersion) {
        throw new InputError(
          `Factor "effort" at slot "${rowA.slot}" must keep modelVersion identical`
        );
      }
    } else if (factor === 'vendor configuration') {
      if (sameVendor || !sameEffort) {
        throw new InputError(
          `Factor "vendor configuration" at slot "${rowA.slot}" must vary vendor and model as a unit with matched effort`
        );
      }
    }
  }

  if (variedSlot === null) {
    throw new InputError('Configurations are identical; one slot must vary on the selected factor');
  }

  return variedSlot;
}

export function assertCanonicalLocalRoot(root) {
  if (typeof root !== 'string' || root.trim().length === 0 || root.includes('\0')) {
    throw new InputError('Local case root must be a nonblank absolute path');
  }
  if (!path.isAbsolute(root)) {
    throw new InputError(`Local case root must be an absolute path: "${root}"`);
  }
  const normalized = path.resolve(root);
  if (normalized !== root) {
    throw new InputError(`Local case root must be canonical (no "..", "." or trailing slash): "${root}"`);
  }

  const { root: fsRoot } = path.parse(root);
  const relative = path.relative(fsRoot, root);
  const segments = relative ? relative.split(path.sep).filter(Boolean) : [];
  let current = fsRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    let lst;
    try {
      lst = fs.lstatSync(current);
    } catch (error) {
      throw new InputError(
        `Cannot inspect local case root: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (lst.isSymbolicLink()) {
      throw new InputError('Local case root must not contain symbolic links');
    }
    if (!lst.isDirectory()) {
      throw new InputError('Local case root must be a directory');
    }
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch (error) {
    throw new InputError(
      `Cannot resolve local case root: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (realRoot !== root) {
    throw new InputError('Local case root must already be its canonical realpath');
  }
  return realRoot;
}

function resolveCaseSpecs(request, preset) {
  let rawSpecs;
  if (request.cases === undefined) {
    if (preset === 'Quick') {
      rawSpecs = DEFAULT_QUICK_CASES;
    } else if (preset === 'Standard') {
      rawSpecs = DEFAULT_STANDARD_CASES;
    } else {
      throw new InputError('Full preset requires an explicit list of 30 validated cases');
    }
  } else {
    if (!Array.isArray(request.cases)) {
      throw new InputError('cases must be an array');
    }
    rawSpecs = request.cases;
  }

  const expectedCount = PRESETS[preset].cases;
  if (rawSpecs.length !== expectedCount) {
    throw new InputError(
      `Preset "${preset}" requires exactly ${expectedCount} cases, got ${rawSpecs.length}`
    );
  }

  const seenIds = new Set();
  const specs = [];
  for (let i = 0; i < rawSpecs.length; i += 1) {
    const spec = rawSpecs[i];
    const label = `cases[${i}]`;
    assertPlainObject(spec, label);
    assertAllowedKeys(spec, CASE_SPEC_KEYS, label);
    assertAsciiId(spec.id, `${label}.id`);
    if (seenIds.has(spec.id)) {
      throw new InputError(`Duplicate case id "${spec.id}"`);
    }
    seenIds.add(spec.id);

    if (spec.split !== undefined && spec.split !== 'tuning' && spec.split !== 'holdout') {
      throw new InputError(`${label}.split must be "tuning" or "holdout"`);
    }

    if (spec.origin === 'builtin') {
      if (!BUILTIN_ORIGINAL_SET.has(spec.id)) {
        throw new InputError(`Unknown built-in case "${spec.id}"`);
      }
      if (Object.hasOwn(spec, 'root')) {
        throw new InputError(`${label} with origin "builtin" must not include root`);
      }
      if (spec.split === 'holdout') {
        throw new InputError(`Built-in tuning case "${spec.id}" cannot be labelled holdout`);
      }
      specs.push({ origin: 'builtin', id: spec.id, split: 'tuning' });
    } else if (spec.origin === 'historical') {
      if (!BUILTIN_HISTORICAL_SET.has(spec.id)) {
        throw new InputError(`Unknown historical case "${spec.id}"`);
      }
      if (Object.hasOwn(spec, 'root')) {
        throw new InputError(`${label} with origin "historical" must not include root`);
      }
      if (spec.split === 'holdout') {
        throw new InputError(`Historical tuning case "${spec.id}" cannot be labelled holdout`);
      }
      specs.push({ origin: 'historical', id: spec.id, split: 'tuning' });
    } else if (spec.origin === 'local') {
      if (!Object.hasOwn(spec, 'root')) {
        throw new InputError(`${label} with origin "local" requires an approved canonical root`);
      }
      const canonicalRoot = assertCanonicalLocalRoot(spec.root);
      specs.push({
        origin: 'local',
        id: spec.id,
        root: canonicalRoot,
        split: spec.split
      });
    } else {
      throw new InputError(`${label}.origin "${String(spec.origin)}" is not supported`);
    }
  }

  return specs;
}

export function validateRequest(request) {
  assertPlainObject(request, 'request');
  assertAllowedKeys(request, REQUEST_KEYS, 'request');

  if (request.schemaVersion !== 1) {
    throw new InputError(`Unsupported request schemaVersion "${String(request.schemaVersion)}"`);
  }
  assertAsciiId(request.project, 'project');

  if (typeof request.preset !== 'string' || !Object.hasOwn(PRESETS, request.preset)) {
    throw new InputError(`Unsupported preset "${String(request.preset)}"`);
  }
  if (typeof request.explicitFull !== 'boolean') {
    throw new InputError('explicitFull must be a boolean');
  }
  if (request.preset === 'Full' && request.explicitFull !== true) {
    throw new InputError('Full preset requires explicitFull: true');
  }
  if (request.preset !== 'Full' && request.explicitFull === true) {
    throw new InputError(`Preset "${request.preset}" must set explicitFull: false`);
  }

  if (typeof request.source !== 'string' || !SOURCE_SET.has(request.source)) {
    throw new InputError(`Unsupported source "${String(request.source)}"`);
  }
  if (typeof request.factor !== 'string' || !FACTOR_SET.has(request.factor)) {
    throw new InputError(`Unsupported factor "${String(request.factor)}"`);
  }

  if (!Array.isArray(request.configurations) || request.configurations.length !== 2) {
    throw new InputError('configurations must contain exactly two configurations [A, B]');
  }
  const configA = validateConfiguration(request.configurations[0], 0, request.factor);
  const configB = validateConfiguration(request.configurations[1], 1, request.factor);
  const variedSlot = validateMatchedPair(configA, configB, request.factor);

  const caseSpecs = resolveCaseSpecs(request, request.preset);
  assertOpaqueLabel(request.environment, 'environment');

  const executionLayout = Object.hasOwn(request, 'executionLayout')
    ? request.executionLayout
    : 'sequential';
  if (typeof executionLayout !== 'string' || !LAYOUT_SET.has(executionLayout)) {
    throw new InputError(`Unsupported executionLayout "${String(executionLayout)}"`);
  }

  const budget = validateBudget(request.budget, 'budget');
  const presetSpec = PRESETS[request.preset];
  const rosterSize = configA.roster.length;
  const projectedCallsPerConfig = presetSpec.cases * presetSpec.repetitions * rosterSize;
  const projectedCallsTotal = projectedCallsPerConfig * 2;
  if (budget.maxCalls < rosterSize) {
    throw new InputError(
      `budget.maxCalls (${budget.maxCalls}) must allow at least one slot of ${rosterSize} reviewer calls`
    );
  }
  if (configA.budget !== null) {
    if (configA.budget.maxCalls < rosterSize) {
      throw new InputError(
        `Per-configuration budget.maxCalls (${configA.budget.maxCalls}) must allow at least one slot of ${rosterSize} reviewer calls`
      );
    }
    if (budget.maxCalls < configA.budget.maxCalls) {
      throw new InputError(
        `Global budget.maxCalls (${budget.maxCalls}) cannot be smaller than per-configuration budget.maxCalls (${configA.budget.maxCalls})`
      );
    }
  }
  const fullCovered =
    budget.maxCalls >= projectedCallsTotal &&
    (configA.budget === null || configA.budget.maxCalls >= projectedCallsPerConfig);
  const singleSlotHostProof =
    request.preset === 'Quick' &&
    budget.maxCalls === rosterSize &&
    (configA.budget === null || configA.budget.maxCalls === rosterSize);
  if (!fullCovered && !singleSlotHostProof) {
    throw new InputError(
      `Declared maxCalls budget (global=${budget.maxCalls}` +
        `${configA.budget ? `, perConfig=${configA.budget.maxCalls}` : ''}) ` +
        `is below projected reviewer calls (total=${projectedCallsTotal}, perConfig=${projectedCallsPerConfig}); ` +
        `partial budgets are allowed only for a Quick single-slot host proof (${rosterSize} calls)`
    );
  }
  const budgetCoverage = {
    scope: fullCovered ? 'full_schedule' : 'single_slot_host_proof',
    completeScheduleCovered: fullCovered,
    authorizedMaxCalls: budget.maxCalls,
    authorizedMaxCallsPerConfig: configA.budget ? configA.budget.maxCalls : budget.maxCalls,
    projectedCalls: projectedCallsTotal,
    projectedCallsPerConfig
  };

  assertPlainObject(request.difficultyLabels, 'difficultyLabels');
  const difficultyKeys = Object.keys(request.difficultyLabels);
  const specIdSet = new Set(caseSpecs.map((s) => s.id));
  if (difficultyKeys.length !== specIdSet.size) {
    throw new InputError('difficultyLabels must provide one label per scheduled case');
  }
  const difficultyLabels = {};
  for (const id of [...specIdSet].sort(compareAscii)) {
    if (!Object.hasOwn(request.difficultyLabels, id)) {
      throw new InputError(`Missing difficulty label for case "${id}"`);
    }
    const labelVal = getOwn(request.difficultyLabels, id);
    if (typeof labelVal !== 'string' || !DIFFICULTY_RE.test(labelVal)) {
      throw new InputError(`difficultyLabels["${id}"] must be a valid ASCII label`);
    }
    setOwn(difficultyLabels, id, labelVal);
  }

  const holdoutDigests = assertDigestList(request.holdoutDigests, 'holdoutDigests');
  const tuningDigests = assertDigestList(request.tuningDigests, 'tuningDigests');
  const tuningSet = new Set(tuningDigests);
  for (const digest of holdoutDigests) {
    if (tuningSet.has(digest)) {
      throw new InputError(`Digest "${digest}" cannot appear in both tuningDigests and holdoutDigests`);
    }
  }

  const holdoutAttestation = validateAttestation(request.holdoutAttestation);
  const evidenceRequirements = validateEvidenceRequirements(request.evidenceRequirements, request.factor);
  const skillVersions = validateSkillVersions(request.skillVersions);

  return {
    schemaVersion: 1,
    project: request.project,
    preset: request.preset,
    explicitFull: request.explicitFull,
    source: request.source,
    factor: request.factor,
    variedSlot,
    configurations: [configA, configB],
    caseSpecs,
    environment: request.environment,
    executionLayout,
    budget,
    budgetCoverage,
    difficultyLabels,
    holdoutDigests,
    tuningDigests,
    holdoutAttestation,
    evidenceRequirements,
    skillVersions
  };
}

function getBuiltinDigests() {
  if (!cachedBuiltinDigests) {
    const digests = new Set();
    const reviewDigests = new Set();
    for (const id of BUILTIN_ORIGINAL_IDS) {
      const loaded = loadCase(BUILTIN_CASES_ROOT, id);
      digests.add(loaded.digest);
      reviewDigests.add(loaded.reviewDigest);
    }
    for (const id of BUILTIN_HISTORICAL_IDS) {
      const loaded = loadCase(BUILTIN_HISTORICAL_ROOT, id);
      digests.add(loaded.digest);
      reviewDigests.add(loaded.reviewDigest);
    }
    cachedBuiltinDigests = { digests, reviewDigests };
  }
  return cachedBuiltinDigests;
}

export function loadRequestCases(request) {
  const validated = validateRequest(request);
  return validated.caseSpecs.map((spec) => {
    if (spec.origin === 'builtin') {
      return loadCase(BUILTIN_CASES_ROOT, spec.id);
    }
    if (spec.origin === 'historical') {
      return loadCase(BUILTIN_HISTORICAL_ROOT, spec.id);
    }
    return loadCase(spec.root, spec.id);
  });
}

function validateLoadedCase(caseData, expectedSpec, index) {
  const label = `cases[${index}]`;
  assertPlainObject(caseData, label);
  if (caseData.schemaVersion !== 1) {
    throw new InputError(`${label} has unsupported schemaVersion "${String(caseData.schemaVersion)}"`);
  }
  if (caseData.caseVersion !== 1) {
    throw new InputError(`${label} has unsupported caseVersion "${String(caseData.caseVersion)}"`);
  }
  assertAsciiId(caseData.caseId, `${label}.caseId`);
  if (caseData.caseId !== expectedSpec.id) {
    throw new InputError(
      `${label}.caseId mismatch: expected "${expectedSpec.id}", got "${caseData.caseId}"`
    );
  }
  if (typeof caseData.digest !== 'string' || !SHA256_RE.test(caseData.digest)) {
    throw new InputError(`${label}.digest must be a 64-character SHA-256 hex string`);
  }
  if (typeof caseData.reviewDigest !== 'string' || !SHA256_RE.test(caseData.reviewDigest)) {
    throw new InputError(`${label}.reviewDigest must be a 64-character SHA-256 hex string`);
  }
  assertPlainObject(caseData.reference, `${label}.reference`);
  if (!Array.isArray(caseData.reference.defects)) {
    throw new InputError(`${label}.reference.defects must be an array`);
  }

  const severityTotals = { critical: 0, high: 0, medium: 0, low: 0 };
  const defectIds = [];
  const criticalDefectIds = [];
  const seenDefects = new Set();
  for (const defect of caseData.reference.defects) {
    assertPlainObject(defect, `${label} defect`);
    assertAsciiId(defect.id, `${label} defect.id`);
    if (seenDefects.has(defect.id)) {
      throw new InputError(`${label} has duplicate defect id "${defect.id}"`);
    }
    seenDefects.add(defect.id);
    if (typeof defect.severity !== 'string' || !SEVERITIES.has(defect.severity)) {
      throw new InputError(`${label} defect "${defect.id}" has unsupported severity`);
    }
    severityTotals[defect.severity] += 1;
    defectIds.push(defect.id);
    if (defect.severity === 'critical') {
      criticalDefectIds.push(defect.id);
    }
  }
  defectIds.sort(compareAscii);
  criticalDefectIds.sort(compareAscii);

  return {
    caseId: caseData.caseId,
    caseVersion: caseData.caseVersion,
    digest: caseData.digest,
    reviewDigest: caseData.reviewDigest,
    isCleanControl: defectIds.length === 0,
    defectCount: defectIds.length,
    severityTotals,
    defectIds,
    criticalDefectIds
  };
}

function buildScheduleCore(request, cases) {
  const req = validateRequest(request);
  if (!Array.isArray(cases)) {
    throw new InputError('cases argument must be an array of validated Case objects');
  }
  const presetSpec = PRESETS[req.preset];
  if (cases.length !== presetSpec.cases || cases.length !== req.caseSpecs.length) {
    throw new InputError(
      `Expected ${presetSpec.cases} validated cases for preset "${req.preset}", got ${cases.length}`
    );
  }

  const holdoutSet = new Set(req.holdoutDigests);
  const tuningSet = new Set(req.tuningDigests);
  const builtinDigests = getBuiltinDigests();

  // Built-in or historical digests must never appear in holdoutDigests.
  for (const hd of holdoutSet) {
    if (builtinDigests.digests.has(hd) || builtinDigests.reviewDigests.has(hd)) {
      throw new InputError('A built-in tuning case digest cannot be labelled as holdout/unseen');
    }
  }

  const seenCaseIds = new Set();
  const seenDigests = new Set();
  const seenReviewDigests = new Set();
  const frozenCases = [];
  const originCounts = { builtin: 0, historical: 0, local: 0 };

  for (let i = 0; i < cases.length; i += 1) {
    const spec = req.caseSpecs[i];
    const parsed = validateLoadedCase(cases[i], spec, i);

    if (seenCaseIds.has(parsed.caseId)) {
      throw new InputError(`Duplicate caseId "${parsed.caseId}"`);
    }
    if (seenDigests.has(parsed.digest)) {
      throw new InputError(`Duplicate case digest for "${parsed.caseId}"`);
    }
    if (seenReviewDigests.has(parsed.reviewDigest)) {
      throw new InputError(
        `Duplicate review content detected for "${parsed.caseId}" (renamed copies are forbidden)`
      );
    }
    seenCaseIds.add(parsed.caseId);
    seenDigests.add(parsed.digest);
    seenReviewDigests.add(parsed.reviewDigest);

    const listedAsHoldout = holdoutSet.has(parsed.digest) || holdoutSet.has(parsed.reviewDigest);
    const listedAsTuning = tuningSet.has(parsed.digest) || tuningSet.has(parsed.reviewDigest);
    const isBuiltinOrigin = spec.origin === 'builtin' || spec.origin === 'historical';

    if (isBuiltinOrigin && (listedAsHoldout || spec.split === 'holdout')) {
      throw new InputError(`Tuning case "${parsed.caseId}" cannot be labelled unseen/holdout`);
    }
    if (listedAsHoldout && listedAsTuning) {
      throw new InputError(`Case "${parsed.caseId}" cannot be both tuning and unseen/holdout`);
    }
    if (spec.split === 'tuning' && listedAsHoldout) {
      throw new InputError(
        `Case "${parsed.caseId}" is declared split "tuning" and cannot be listed in holdoutDigests`
      );
    }
    if (spec.split === 'holdout' && listedAsTuning) {
      throw new InputError(
        `Case "${parsed.caseId}" is declared split "holdout" and cannot be listed in tuningDigests`
      );
    }

    const wantsHoldout = listedAsHoldout || spec.split === 'holdout';
    let split = 'tuning';
    if (wantsHoldout) {
      if (!listedAsHoldout) {
        throw new InputError(
          `Holdout case "${parsed.caseId}" must have its digest listed in holdoutDigests`
        );
      }
      if (
        builtinDigests.digests.has(parsed.digest) ||
        builtinDigests.reviewDigests.has(parsed.reviewDigest)
      ) {
        throw new InputError(
          `Local case "${parsed.caseId}" matches built-in tuning review content and cannot be holdout`
        );
      }
      if (
        !req.holdoutAttestation ||
        req.holdoutAttestation.attestedUnseen !== true ||
        req.holdoutAttestation.fixedBeforeTuning !== true
      ) {
        throw new InputError(
          'Holdout cases require holdoutAttestation with attestedUnseen: true and fixedBeforeTuning: true'
        );
      }
      split = 'holdout';
    }

    const isReviewMode = req.factor === 'review mode';
    originCounts[spec.origin] += 1;
    const frozenCase = {
      caseId: parsed.caseId,
      caseVersion: parsed.caseVersion,
      origin: spec.origin,
      split,
      difficulty: getOwn(req.difficultyLabels, parsed.caseId),
      digest: parsed.digest,
      reviewDigest: parsed.reviewDigest,
      isCleanControl: parsed.isCleanControl,
      defectCount: parsed.defectCount,
      severityTotals: parsed.severityTotals,
      defectIds: parsed.defectIds
    };
    if (isReviewMode) {
      const files = reviewFiles(cases[i]);
      const diffBytes = files.get('change.diff');
      const roster = req.configurations[0].roster;
      const vendors = roster.map((row) => row.vendor);
      let assigned;
      try {
        assigned = assignFocus(diffBytes, vendors);
      } catch (error) {
        throw new InputError(
          `Cannot compute specialized focus for "${parsed.caseId}": ${error instanceof Error ? error.message : String(error)}`
        );
      }
      if (!assigned || assigned.mode !== 'specialized' || !Array.isArray(assigned.assignments)) {
        throw new InputError(`Focus map did not return specialized assignments for "${parsed.caseId}"`);
      }
      const focusByVendor = new Map(assigned.assignments.map((entry) => [entry.vendor, entry.focus]));
      const specializedFocus = {};
      for (const row of roster) {
        const codes = focusByVendor.get(row.vendor);
        if (!Array.isArray(codes)) {
          throw new InputError(`Missing focus assignment for vendor "${row.vendor}" on case "${parsed.caseId}"`);
        }
        setOwn(specializedFocus, row.slot, [...codes]);
      }
      validateSpecializedFocusMap(
        specializedFocus,
        roster.map((row) => row.slot),
        `cases[${i}].specializedFocus`
      );
      frozenCase.criticalDefectIds = parsed.criticalDefectIds;
      frozenCase.specializedFocus = specializedFocus;
    }
    frozenCases.push(frozenCase);
  }

  const isReviewMode = req.factor === 'review mode';
  const runSchemaVersion = isReviewMode ? 2 : 1;
  const eligibilityPolicy = isReviewMode
    ? buildReviewModeEligibilityPolicy(req.evidenceRequirements)
    : null;

  const repetitions = presetSpec.repetitions;
  const independentCaseCount = frozenCases.length;
  const scheduledAttemptsPerConfig = independentCaseCount * repetitions;
  const totalScheduledAttempts = scheduledAttemptsPerConfig * 2;
  const rosterSize = req.configurations[0].roster.length;
  const projectedReviewerCallsPerConfig = scheduledAttemptsPerConfig * rosterSize;
  const projectedReviewerCalls = totalScheduledAttempts * rosterSize;

  const frozenConfigurations = req.configurations.map((cfg) => {
    const entry = {
      id: cfg.id,
      label: cfg.label,
      budget: cfg.budget,
      skillVersions: { ...req.skillVersions },
      scheduledAttemptCount: scheduledAttemptsPerConfig,
      roster: cfg.roster.map((row) => ({ ...row }))
    };
    if (isReviewMode) {
      entry.reviewMode = cfg.reviewMode;
    }
    return entry;
  });

  const attemptSchedule = [];
  let orderIndex = 0;
  for (let rep = 1; rep <= repetitions; rep += 1) {
    for (let c = 0; c < frozenCases.length; c += 1) {
      const caseEntry = frozenCases[c];
      const pairOrder =
        (c + (rep - 1)) % 2 === 0
          ? [frozenConfigurations[0], frozenConfigurations[1]]
          : [frozenConfigurations[1], frozenConfigurations[0]];

      for (const cfg of pairOrder) {
        const directKey = `${cfg.id}--${caseEntry.caseId}--${caseEntry.digest.slice(0, 12)}--r${rep}`;
        const key =
          directKey.length <= 128
            ? directKey
            : `${cfg.id.slice(0, 32)}--${caseEntry.caseId.slice(0, 32)}--${sha256Hex(
                canonicalJson([cfg.id, caseEntry.caseId, caseEntry.digest, rep])
              ).slice(0, 24)}--r${rep}`;
        attemptSchedule.push({
          key,
          orderIndex,
          configurationId: cfg.id,
          caseId: caseEntry.caseId,
          caseVersion: caseEntry.caseVersion,
          caseDigest: caseEntry.digest,
          reviewDigest: caseEntry.reviewDigest,
          repetition: rep
        });
        orderIndex += 1;
      }
    }
  }

  const perSlot = req.configurations[0].roster.map((row) => ({
    slot: row.slot,
    role: row.role,
    calls: totalScheduledAttempts
  }));

  const perVendorMap = new Map();
  for (const cfg of frozenConfigurations) {
    for (const row of cfg.roster) {
      perVendorMap.set(row.vendor, (perVendorMap.get(row.vendor) ?? 0) + scheduledAttemptsPerConfig);
    }
  }
  const perVendor = {};
  for (const vendor of [...perVendorMap.keys()].sort(compareAscii)) {
    setOwn(perVendor, vendor, perVendorMap.get(vendor));
  }

  const projectedCalls = {
    total: projectedReviewerCalls,
    perConfiguration: projectedReviewerCallsPerConfig,
    perSlot,
    perVendor
  };

  const canonicalTerms = {
    schemaVersion: runSchemaVersion,
    project: req.project,
    source: req.source,
    preset: req.preset,
    explicitFull: req.explicitFull,
    factor: req.factor,
    variedSlot: req.variedSlot,
    repetitions,
    independentCaseCount,
    scheduledAttemptsPerConfig,
    totalScheduledAttempts,
    projectedCalls,
    executionLayout: req.executionLayout,
    environment: req.environment,
    budget: req.budget,
    budgetCoverage: req.budgetCoverage,
    evidenceRequirements: req.evidenceRequirements,
    skillVersions: req.skillVersions,
    holdoutAttestation: req.holdoutAttestation,
    workspaceDisclosure: WORKSPACE_DISCLOSURE,
    ...(isReviewMode ? { eligibilityPolicy } : {}),
    cases: frozenCases,
    configurations: frozenConfigurations,
    attemptSchedule
  };

  const termsDigest = sha256Hex(canonicalJson(canonicalTerms));

  return {
    req,
    isReviewMode,
    runSchemaVersion,
    eligibilityPolicy,
    frozenCases,
    frozenConfigurations,
    attemptSchedule,
    projectedCalls,
    originCounts,
    canonicalTerms,
    termsDigest,
    repetitions,
    independentCaseCount,
    scheduledAttemptsPerConfig,
    totalScheduledAttempts,
    projectedReviewerCallsPerConfig,
    projectedReviewerCalls
  };
}

export function computePreview(request, cases) {
  const core = buildScheduleCore(request, cases);
  return deepFreeze({
    schemaVersion: 1,
    project: core.req.project,
    termsDigest: core.termsDigest,
    terms: core.canonicalTerms,
    projectedCalls: core.projectedCalls,
    budgetCoverage: core.req.budgetCoverage,
    caseOrigins: {
      builtin: core.originCounts.builtin,
      historical: core.originCounts.historical,
      local: core.originCounts.local,
      hasLocalCases: core.originCounts.local > 0,
      requiresLocalAuthorization: core.originCounts.local > 0
    },
    requiresExplicitFullConfirmation: core.req.preset === 'Full',
    storageScope: {
      project: core.req.project
    },
    ...(core.isReviewMode
      ? {
          compatibilityWarning: MIXED_PROJECT_COMPATIBILITY_WARNING,
          holdoutReuseDisclosure: HOLDOUT_REUSE_DISCLOSURE
        }
      : {})
  });
}

export function freeze(request, cases) {
  const core = buildScheduleCore(request, cases);
  const now = new Date();
  const createdAt = now.toISOString();
  const compactUtc = createdAt.replace(/[-:.]/g, '').slice(0, 15) + 'Z';
  const runId = `run-${compactUtc}-${crypto.randomBytes(4).toString('hex')}`;

  const attempts = core.attemptSchedule.map((slot) => ({
    key: slot.key,
    orderIndex: slot.orderIndex,
    configurationId: slot.configurationId,
    caseId: slot.caseId,
    caseVersion: slot.caseVersion,
    caseDigest: slot.caseDigest,
    reviewDigest: slot.reviewDigest,
    repetition: slot.repetition,
    state: 'queued',
    nonce: null,
    startedAt: null,
    finishedAt: null,
    result: null,
    measurements: null,
    interventions: null,
    scoreDigests: null
  }));

  return deepFreeze({
    schemaVersion: core.runSchemaVersion,
    id: runId,
    createdAt,
    source: core.req.source,
    settings: {
      preset: core.req.preset,
      explicitFull: core.req.explicitFull,
      factor: core.req.factor,
      variedSlot: core.req.variedSlot,
      repetitions: core.repetitions,
      independentCaseCount: core.independentCaseCount,
      scheduledAttemptsPerConfig: core.scheduledAttemptsPerConfig,
      totalScheduledAttempts: core.totalScheduledAttempts,
      projectedReviewerCalls: core.projectedReviewerCalls,
      projectedReviewerCallsPerConfig: core.projectedReviewerCallsPerConfig,
      executionLayout: core.req.executionLayout,
      environment: core.req.environment,
      budget: core.req.budget,
      budgetCoverage: core.req.budgetCoverage,
      evidenceRequirements: core.req.evidenceRequirements,
      skillVersions: core.req.skillVersions,
      holdoutAttestation: core.req.holdoutAttestation,
      workspaceDisclosure: WORKSPACE_DISCLOSURE,
      ...(core.isReviewMode ? { eligibilityPolicy: core.eligibilityPolicy } : {}),
      termsDigest: core.termsDigest
    },
    cases: core.frozenCases,
    configurations: core.frozenConfigurations,
    attempts
  });
}
