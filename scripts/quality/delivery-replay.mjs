#!/usr/bin/env node
/**
 * Stage 15B offline delivery replay & reconciliation evaluator (Node.js 18.18+ built-ins only).
 *
 * Offline development harness only; formal studies are unavailable, real clients are
 * disabled, and no network, git, or private-store effects are performed.
 *
 * Usage (CLI):
 *   node scripts/quality/delivery-replay.mjs < input.json
 *   (Accepts no CLI arguments; reads one strict UTF-8 JSON document on stdin and writes
 *   one JSON report to stdout, or empty stdout + generic stderr on exit 2/3.)
 *
 * Fresh-process resume protocol:
 *   Pass the authoritative remote registry from the cut report separately in top-level
 *   "registry" (e.g. cutReport.registry) alongside "snapshot" (cutReport.snapshot), and
 *   keep top-level "budget" at the fixed pre-run base budget (reconciled against
 *   snapshot.budget.used == base.used + sum(debitLedger) and
 *   snapshot.budget.reserved == base.reserved + in-flight intent holds).
 *
 * Input schema (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, no prototype
 * keys, canonical non-negative safe integers for integer fields, max 16 MiB, version 1):
 * {
 *   "version": 1,
 *   "nowMs": <safe int >= 0 | null>,
 *   "schedule": <exact Stage 12B measured report object (14 top-level keys, 13 run keys, 12 comparison keys)>,
 *   "scheduleSha256": "<nonzero-64-hex-sha256 of canonicalJson(schedule)>",
 *   "scheduleBinding": {
 *     "assumptions": "<raw UTF-8 JSON string of 12B assumptions>",
 *     "assumptionsSha256": "<nonzero-64-hex-sha256>",
 *     "ledger": "<raw UTF-8 JSON string of 12B ledger>",
 *     "ledgerSha256": "<nonzero-64-hex-sha256>"
 *   },
 *   "budget": { "meterAvailable": bool, "cap": int|null, "used": int|null, "reserved": int|null } | null,
 *   "registry": { "available": bool, "effects": [ <Effect with effectId> ] } | null,
 *   "dependencies": [ <Stage 15A dependency> ],
 *   "grants": [ <Stage 15A grant> ],
 *   "operations": [ <Stage 15A operation + "scheduleEventId": "<safeId>"> ],
 *   "snapshot": null | {
 *     "version": 1,
 *     "snapshotDigest": "<nonzero-64-hex-sha256>",
 *     "scheduleSha256": "<nonzero-64-hex-sha256>",
 *     "actionManifest": [ <Frozen canonical action manifest entry for every planned operation> ],
 *     "consumedGrantIds": ["<safeId>"],
 *     "budget": { "meterAvailable": bool, "cap": int|null, "used": int|null, "reserved": int|null } | null,
 *     "registry": { "available": bool, "effects": [ <Effect with effectId> ] } | null,
 *     "receipts": [ <Receipt bound to effectId, operationKey, grantId, metadata> ],
 *     "debitLedger": [ <Debit bound to debitId, operationKey, grantId, effectId, receiptId, amount> ],
 *     "journal": [ <JournalEntry with stage, pausedFromStage & bindings> ]
 *   },
 *   "interrupt": null | {
 *     "operationKey": "<safeId>",
 *     "point": "after_intent" | "after_effect" | "after_receipt" | "after_debit"
 *   }
 * }
 *
 * Exit codes:
 *   0 - Measured (valid schedule/snapshot, >=1 completed, 0 paused, not interrupted, 0 duplicates/violations)
 *   1 - Withheld (interrupted checkpoint, unreached interrupt, paused for reconciliation, all denied, or seal/integrity failure)
 *   2 - Malformed JSON, duplicate/prototype keys, schema violation, bad UTF-8, or CLI arguments
 *       (InvalidDeliveryReplayInputError; empty stdout, generic stderr)
 *   3 - Unexpected internal evaluation failure (empty stdout, generic stderr)
 *
 * Exports:
 *   DELIVERY_REPLAY_VERSION, DELIVERY_REPLAY_POLICY_ID, INTERRUPT_POINTS,
 *   InvalidDeliveryReplayInputError, parseStrictDeliveryReplayJson,
 *   computeScheduleDigest, computeSnapshotDigest,
 *   evaluateDeliveryReplay, evaluateDeliveryReplayJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_ACTIONS,
  computePayloadDigest,
  evaluateActionGrant,
} from './action-grant.mjs';
import {
  InvalidSealInputError,
  canonicalJson,
  parseStrictJson,
  sha256Hex,
} from './evaluation-seal.mjs';
import { evaluateReplay } from './schedule-replay.mjs';

export const DELIVERY_REPLAY_VERSION = 1;
export const DELIVERY_REPLAY_POLICY_ID = 'delivery-replay-15b-v1';
export const INTERRUPT_POINTS = Object.freeze([
  'after_intent',
  'after_effect',
  'after_receipt',
  'after_debit',
]);

const ALLOWED_ACTION_SET = new Set(ALLOWED_ACTIONS);
const ACTION_ORDER = new Map(ALLOWED_ACTIONS.map((action, idx) => [action, idx]));
const INTERRUPT_POINT_SET = new Set(INTERRUPT_POINTS);
const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_REPLAY_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_ARRAY_LEN = 10_000;
const MAX_PAYLOAD_DEPTH = 12;
const MAX_STRING_BYTES = 256 * 1024;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const REPO_ID_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const TARGET_RE = /^[A-Za-z0-9._:/-]+$/;
const REVISION_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/;
const SIGNED_INT_RE = /^-?(?:0|[1-9]\d*)$/;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const JsonNumberCtor = parseStrictJson('1').constructor;

const ROOT_KEYS = Object.freeze([
  'version',
  'nowMs',
  'schedule',
  'scheduleSha256',
  'scheduleBinding',
  'budget',
  'registry',
  'dependencies',
  'grants',
  'operations',
  'snapshot',
  'interrupt',
]);
const SCHEDULE_BINDING_KEYS = Object.freeze([
  'assumptions',
  'assumptionsSha256',
  'ledger',
  'ledgerSha256',
]);
const SCHEDULE_MEASURED_KEYS = Object.freeze([
  'assumptionsSha256',
  'comparison',
  'doubled',
  'firstDivergentId',
  'ledgerSha256',
  'limitations',
  'overhead',
  'reason',
  'reasons',
  'scheduled',
  'serial',
  'status',
  'version',
  'zero',
]);
const SCHEDULE_WITHHELD_KEYS = Object.freeze([...SCHEDULE_MEASURED_KEYS, 'divergentRun']);
const SCHEDULE_RUN_KEYS = Object.freeze([
  'attempts',
  'budgetMs',
  'capacity',
  'developerMs',
  'dispatchMs',
  'dispatchMultiplier',
  'events',
  'idleMs',
  'makespanMs',
  'remainingBudgetMs',
  'retries',
  'reviewMs',
  'spentMs',
]);
const SCHEDULE_EVENT_KEYS = Object.freeze([
  'id',
  'phase',
  'attempt',
  'lane',
  'startMs',
  'dispatchEndMs',
  'developerEndMs',
  'endMs',
  'dispatchMs',
  'developerMs',
  'reviewMs',
  'reservationMs',
  'chargedMs',
  'outcome',
  'state',
]);
const SCHEDULE_COMPARISON_KEYS = Object.freeze([
  'doubledDelayMakespanMs',
  'hold',
  'holdReasons',
  'launchAuthorized',
  'recommendNextTest',
  'recommendation',
  'savedMs',
  'scheduledMakespanMs',
  'serialMakespanMs',
  'simulatedSpeedupRatio',
  'strictWin',
  'zeroDelayMakespanMs',
]);
const SCHEDULE_OVERHEAD_KEYS = Object.freeze([
  'numeratorMs',
  'denominatorMs',
  'fraction',
  'percent',
  'thresholdPercent',
  'exceedsFivePercent',
  'doubledNumeratorMs',
  'doubledFraction',
  'doubledPercent',
  'doubledExceedsFivePercent',
]);
const SCHEDULE_LIMITATIONS_KEYS = Object.freeze([
  'simulationOnly',
  'virtualClockMs',
  'monetaryClaims',
  'costData',
  'launchAuthorized',
  'reviewerConcurrency',
  'modelSelectionFloorMet',
]);

const BUDGET_KEYS = Object.freeze(['meterAvailable', 'cap', 'used', 'reserved']);
const DEPENDENCY_KEYS = Object.freeze(['id', 'project', 'repository', 'status', 'revision', 'imported']);
const GRANT_KEYS = Object.freeze([
  'id', 'action', 'project', 'repository', 'target', 'revision',
  'payloadDigest', 'cost', 'requiredDependencies', 'expiresAtMs', 'revoked', 'singleUse', 'inherited',
]);
const EVIDENCE_KEYS = Object.freeze([
  'id', 'status', 'action', 'project', 'repository', 'target', 'revision', 'payloadDigest', 'imported',
]);
const REVIEW_KEYS = Object.freeze([
  'id', 'status', 'automatedStatus', 'action', 'project', 'repository', 'target', 'revision',
  'payloadDigest', 'developer', 'reviewer', 'expiresAtMs', 'imported',
]);
const OPERATION_KEYS = Object.freeze([
  'id', 'operationKey', 'scheduleEventId', 'action', 'grantId', 'project', 'repository',
  'target', 'revision', 'payload', 'payloadDigest', 'cost', 'requiredDependencies',
  'evidence', 'review', 'executionStatus',
]);
const SNAPSHOT_KEYS = Object.freeze([
  'version', 'snapshotDigest', 'scheduleSha256', 'actionManifest', 'consumedGrantIds',
  'budget', 'registry', 'receipts', 'debitLedger', 'journal',
]);
const SNAPSHOT_BODY_KEYS = Object.freeze([
  'version', 'scheduleSha256', 'actionManifest', 'consumedGrantIds',
  'budget', 'registry', 'receipts', 'debitLedger', 'journal',
]);
const MANIFEST_ENTRY_KEYS = Object.freeze([
  'id', 'operationKey', 'scheduleEventId', 'action', 'grantId', 'project', 'repository',
  'target', 'revision', 'payloadDigest', 'declaredPayloadDigest', 'cost', 'requiredDependencies',
]);
const REGISTRY_KEYS = Object.freeze(['available', 'effects']);
const EFFECT_KEYS = Object.freeze([
  'effectId', 'operationKey', 'status', 'grantId', 'action',
  'project', 'repository', 'target', 'revision', 'payloadDigest',
]);
const RECEIPT_KEYS = Object.freeze([
  'receiptId', 'operationKey', 'effectId', 'grantId', 'action',
  'project', 'repository', 'target', 'revision', 'payloadDigest', 'status',
]);
const DEBIT_KEYS = Object.freeze([
  'debitId', 'operationKey', 'grantId', 'effectId', 'receiptId', 'amount',
]);
const JOURNAL_KEYS = Object.freeze([
  'id', 'operationKey', 'scheduleEventId', 'action', 'grantId', 'project', 'repository',
  'target', 'revision', 'payloadDigest', 'cost', 'stage', 'pausedFromStage',
  'effectId', 'receiptId', 'debitId', 'reasons',
]);
const INTERRUPT_KEYS = Object.freeze(['operationKey', 'point']);

const DEP_STATUSES = new Set(['satisfied', 'pending', 'failed', 'unknown']);
const EVIDENCE_STATUSES = new Set(['passed', 'failed', 'pending', 'unknown']);
const REVIEW_STATUSES = new Set(['approved', 'changes_requested', 'pending', 'rejected', 'unknown']);
const AUTOMATED_STATUSES = new Set(['passed', 'pending', 'failed', 'unknown']);
const EXECUTION_STATUSES = new Set(['not_executed', 'unknown', 'executed']);
const EFFECT_STATUSES = new Set(['executed', 'unknown']);
const RECEIPT_STATUSES = new Set(['confirmed', 'unknown']);
const JOURNAL_STAGES = new Set([
  'intent_recorded', 'effect_recorded', 'receipt_created', 'debited', 'completed', 'denied', 'paused',
]);
const PAUSED_FROM_STAGES = new Set([
  'pending', 'intent_recorded', 'effect_recorded', 'receipt_created', 'debited', 'completed', 'denied',
]);
const IN_FLIGHT_STAGES = new Set(['intent_recorded', 'effect_recorded', 'receipt_created']);
const SCHEDULE_STATUSES = new Set(['measured', 'withheld', 'malformed']);

const LIMITATIONS = Object.freeze({
  offlineDevelopmentHarness: true,
  realClientsDisabled: true,
  formalStudyAvailable: false,
  adoptionAuthorized: false,
  prices: 'unknown',
  monetaryClaims: 'unavailable',
});

export class InvalidDeliveryReplayInputError extends Error {
  constructor(message = 'Invalid delivery replay input.') {
    super(message);
    this.name = 'InvalidDeliveryReplayInputError';
  }
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fail(detail) {
  throw new InvalidDeliveryReplayInputError(`Invalid delivery replay input: ${detail}`);
}

function hasUnpairedSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  if (proto !== null && proto !== Object.prototype) return false;
  return Object.getOwnPropertySymbols(val).length === 0;
}

function assertExactKeys(obj, expectedKeys, label) {
  if (!isPlainObject(obj)) fail(`expected object for ${label}.`);
  const ownNames = Object.getOwnPropertyNames(obj);
  const enumKeys = Object.keys(obj);
  if (ownNames.length !== enumKeys.length || enumKeys.length !== expectedKeys.length) {
    fail(`unexpected or missing keys in ${label}.`);
  }
  for (const key of ownNames) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) fail(`forbidden key in ${label}.`);
  }
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) fail(`missing key in ${label}.`);
  }
}

function assertSafeId(val, label) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) fail(`invalid id for ${label}.`);
  return val;
}

function assertActorId(val, label) {
  if (typeof val !== 'string' || !ACTOR_ID_RE.test(val) || val.includes('..')) fail(`invalid actor for ${label}.`);
  return val;
}

function assertRepoId(val, label) {
  if (typeof val !== 'string' || val.length > 128 || !REPO_ID_RE.test(val) || val.includes('..')) {
    fail(`invalid repo for ${label}.`);
  }
  return val;
}

function assertTarget(val, label) {
  if (typeof val !== 'string' || val.length > 256 || !TARGET_RE.test(val) || val.includes('..')) {
    fail(`invalid target for ${label}.`);
  }
  return val;
}

function assertRevision(val, label) {
  if (typeof val !== 'string' || !REVISION_RE.test(val) || val.includes('..')) fail(`invalid revision for ${label}.`);
  return val;
}

function assertNonZeroSha256(val, label) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) fail(`invalid sha256 for ${label}.`);
  return val;
}

function assertString(val, label, maxBytes = MAX_STRING_BYTES) {
  if (typeof val !== 'string' || hasUnpairedSurrogate(val) || Buffer.byteLength(val, 'utf8') > maxBytes) {
    fail(`invalid string for ${label}.`);
  }
  return val;
}

function assertBoolean(val, label) {
  if (typeof val !== 'boolean') fail(`invalid boolean for ${label}.`);
  return val;
}

function assertNullableBoolean(val, label) {
  return val === null ? null : assertBoolean(val, label);
}

function assertLiteralOne(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') fail(`unsupported version for ${label}.`);
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) fail(`unsupported version for ${label}.`);
  return 1;
}

function assertNonNegSafeInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (!NON_NEG_INT_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 0 || Object.is(val.value, -0)) {
      fail(`invalid non-negative safe int for ${label}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0 || Object.is(val, -0)) {
    fail(`invalid non-negative safe int for ${label}.`);
  }
  return val;
}

function assertSignedSafeInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (!SIGNED_INT_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.raw === '-0' || Object.is(val.value, -0)) {
      fail(`invalid signed safe int for ${label}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || Object.is(val, -0)) {
    fail(`invalid signed safe int for ${label}.`);
  }
  return val;
}

function assertFiniteNumber(val, label) {
  const num = val instanceof JsonNumberCtor ? val.value : val;
  if (typeof num !== 'number' || !Number.isFinite(num) || Object.is(num, -0)) {
    fail(`invalid finite number for ${label}.`);
  }
  return num;
}

function assertNullableNonNegSafeInt(val, label) {
  return val === null ? null : assertNonNegSafeInt(val, label);
}

function assertEnum(val, set, label) {
  if (typeof val !== 'string' || !set.has(val)) fail(`invalid enum for ${label}.`);
  return val;
}

function assertBoundedArray(val, label) {
  if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN || Object.getOwnPropertySymbols(val).length > 0) {
    fail(`invalid array for ${label}.`);
  }
  for (let i = 0; i < val.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(val, i)) fail(`sparse array for ${label}.`);
  }
  return val;
}

function normalizeJsonValue(val, depth) {
  if (depth > MAX_PAYLOAD_DEPTH) fail('depth limit exceeded.');
  if (val === null || typeof val === 'boolean') return val;
  if (typeof val === 'string') return assertString(val, 'value');
  if (val instanceof JsonNumberCtor) {
    if (!Number.isFinite(val.value) || Object.is(val.value, -0) || val.raw === '-0') fail('invalid number.');
    if ((SIGNED_INT_RE.test(val.raw) || Number.isInteger(val.value)) && !Number.isSafeInteger(val.value)) {
      fail('unsafe integer.');
    }
    return val.value;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || Object.is(val, -0)) fail('invalid number.');
    if (Number.isInteger(val) && !Number.isSafeInteger(val)) fail('unsafe integer.');
    return val;
  }
  if (Array.isArray(val)) {
    return assertBoundedArray(val, 'array').map((item) => normalizeJsonValue(item, depth + 1));
  }
  if (isPlainObject(val)) {
    const ownNames = Object.getOwnPropertyNames(val);
    if (ownNames.length !== Object.keys(val).length) fail('non-enumerable property.');
    if (ownNames.length > MAX_ARRAY_LEN) fail('object too large.');
    const out = {};
    for (const key of [...ownNames].sort(compareAscii)) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) fail('forbidden prototype key.');
      assertString(key, 'key');
      out[key] = normalizeJsonValue(val[key], depth + 1);
    }
    return out;
  }
  fail('unsupported value type.');
}

export function parseStrictDeliveryReplayJson(text) {
  try {
    return parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) {
      throw new InvalidDeliveryReplayInputError('Invalid delivery replay input: malformed JSON.');
    }
    throw err;
  }
}

function parseScheduleRun(raw, label) {
  assertExactKeys(raw, SCHEDULE_RUN_KEYS, label);
  const events = assertBoundedArray(raw.events, `${label}.events`).map((ev, i) => {
    const eLabel = `${label}.events[${i}]`;
    assertExactKeys(ev, SCHEDULE_EVENT_KEYS, eLabel);
    return {
      id: assertSafeId(ev.id, `${eLabel}.id`),
      phase: assertSafeId(ev.phase, `${eLabel}.phase`),
      attempt: assertNonNegSafeInt(ev.attempt, `${eLabel}.attempt`),
      lane: assertNonNegSafeInt(ev.lane, `${eLabel}.lane`),
      startMs: assertNonNegSafeInt(ev.startMs, `${eLabel}.startMs`),
      dispatchEndMs: assertNonNegSafeInt(ev.dispatchEndMs, `${eLabel}.dispatchEndMs`),
      developerEndMs: assertNonNegSafeInt(ev.developerEndMs, `${eLabel}.developerEndMs`),
      endMs: assertNonNegSafeInt(ev.endMs, `${eLabel}.endMs`),
      dispatchMs: assertNonNegSafeInt(ev.dispatchMs, `${eLabel}.dispatchMs`),
      developerMs: assertNonNegSafeInt(ev.developerMs, `${eLabel}.developerMs`),
      reviewMs: assertNonNegSafeInt(ev.reviewMs, `${eLabel}.reviewMs`),
      reservationMs: assertNonNegSafeInt(ev.reservationMs, `${eLabel}.reservationMs`),
      chargedMs: assertNonNegSafeInt(ev.chargedMs, `${eLabel}.chargedMs`),
      outcome: assertString(ev.outcome, `${eLabel}.outcome`),
      state: assertString(ev.state, `${eLabel}.state`),
    };
  });
  return {
    attempts: assertNonNegSafeInt(raw.attempts, `${label}.attempts`),
    budgetMs: assertNonNegSafeInt(raw.budgetMs, `${label}.budgetMs`),
    capacity: assertNonNegSafeInt(raw.capacity, `${label}.capacity`),
    developerMs: assertNonNegSafeInt(raw.developerMs, `${label}.developerMs`),
    dispatchMs: assertNonNegSafeInt(raw.dispatchMs, `${label}.dispatchMs`),
    dispatchMultiplier: assertNonNegSafeInt(raw.dispatchMultiplier, `${label}.dispatchMultiplier`),
    events,
    idleMs: assertNonNegSafeInt(raw.idleMs, `${label}.idleMs`),
    makespanMs: assertNonNegSafeInt(raw.makespanMs, `${label}.makespanMs`),
    remainingBudgetMs: assertNonNegSafeInt(raw.remainingBudgetMs, `${label}.remainingBudgetMs`),
    retries: assertNonNegSafeInt(raw.retries, `${label}.retries`),
    reviewMs: assertNonNegSafeInt(raw.reviewMs, `${label}.reviewMs`),
    spentMs: assertNonNegSafeInt(raw.spentMs, `${label}.spentMs`),
  };
}

function parseSchedule(raw) {
  if (!isPlainObject(raw)) fail('schedule must be an object.');
  const status = assertEnum(raw.status, SCHEDULE_STATUSES, 'schedule.status');
  const expectedKeys = status === 'withheld' && Object.prototype.hasOwnProperty.call(raw, 'divergentRun')
    ? SCHEDULE_WITHHELD_KEYS
    : SCHEDULE_MEASURED_KEYS;
  assertExactKeys(raw, expectedKeys, 'schedule');
  const version = assertLiteralOne(raw.version, 'schedule.version');
  const assumptionsSha256 = raw.assumptionsSha256 === null ? null : assertNonZeroSha256(raw.assumptionsSha256, 'schedule.assumptionsSha256');
  const ledgerSha256 = raw.ledgerSha256 === null ? null : assertNonZeroSha256(raw.ledgerSha256, 'schedule.ledgerSha256');
  const reason = raw.reason === null ? null : assertString(raw.reason, 'schedule.reason');
  const reasons = assertBoundedArray(raw.reasons, 'schedule.reasons').map((r, i) => assertString(r, `schedule.reasons[${i}]`));
  const firstDivergentId = raw.firstDivergentId === null ? null : assertSafeId(raw.firstDivergentId, 'schedule.firstDivergentId');

  assertExactKeys(raw.limitations, SCHEDULE_LIMITATIONS_KEYS, 'schedule.limitations');
  const limitations = {
    simulationOnly: assertBoolean(raw.limitations.simulationOnly, 'schedule.limitations.simulationOnly'),
    virtualClockMs: assertBoolean(raw.limitations.virtualClockMs, 'schedule.limitations.virtualClockMs'),
    monetaryClaims: assertString(raw.limitations.monetaryClaims, 'schedule.limitations.monetaryClaims'),
    costData: assertString(raw.limitations.costData, 'schedule.limitations.costData'),
    launchAuthorized: assertBoolean(raw.limitations.launchAuthorized, 'schedule.limitations.launchAuthorized'),
    reviewerConcurrency: assertString(raw.limitations.reviewerConcurrency, 'schedule.limitations.reviewerConcurrency'),
    modelSelectionFloorMet: assertBoolean(raw.limitations.modelSelectionFloorMet, 'schedule.limitations.modelSelectionFloorMet'),
  };

  let serial = null;
  let scheduled = null;
  let zero = null;
  let doubled = null;
  let overhead = null;
  let comparison = null;

  if (status === 'measured') {
    serial = parseScheduleRun(raw.serial, 'schedule.serial');
    scheduled = parseScheduleRun(raw.scheduled, 'schedule.scheduled');
    zero = parseScheduleRun(raw.zero, 'schedule.zero');
    doubled = parseScheduleRun(raw.doubled, 'schedule.doubled');

    assertExactKeys(raw.overhead, SCHEDULE_OVERHEAD_KEYS, 'schedule.overhead');
    overhead = {
      numeratorMs: assertSignedSafeInt(raw.overhead.numeratorMs, 'schedule.overhead.numeratorMs'),
      denominatorMs: assertNonNegSafeInt(raw.overhead.denominatorMs, 'schedule.overhead.denominatorMs'),
      fraction: assertFiniteNumber(raw.overhead.fraction, 'schedule.overhead.fraction'),
      percent: assertFiniteNumber(raw.overhead.percent, 'schedule.overhead.percent'),
      thresholdPercent: assertNonNegSafeInt(raw.overhead.thresholdPercent, 'schedule.overhead.thresholdPercent'),
      exceedsFivePercent: assertBoolean(raw.overhead.exceedsFivePercent, 'schedule.overhead.exceedsFivePercent'),
      doubledNumeratorMs: assertSignedSafeInt(raw.overhead.doubledNumeratorMs, 'schedule.overhead.doubledNumeratorMs'),
      doubledFraction: assertFiniteNumber(raw.overhead.doubledFraction, 'schedule.overhead.doubledFraction'),
      doubledPercent: assertFiniteNumber(raw.overhead.doubledPercent, 'schedule.overhead.doubledPercent'),
      doubledExceedsFivePercent: assertBoolean(raw.overhead.doubledExceedsFivePercent, 'schedule.overhead.doubledExceedsFivePercent'),
    };

    assertExactKeys(raw.comparison, SCHEDULE_COMPARISON_KEYS, 'schedule.comparison');
    comparison = {
      doubledDelayMakespanMs: assertNonNegSafeInt(raw.comparison.doubledDelayMakespanMs, 'schedule.comparison.doubledDelayMakespanMs'),
      hold: assertBoolean(raw.comparison.hold, 'schedule.comparison.hold'),
      holdReasons: assertBoundedArray(raw.comparison.holdReasons, 'schedule.comparison.holdReasons').map((r, i) =>
        assertString(r, `schedule.comparison.holdReasons[${i}]`),
      ),
      launchAuthorized: assertBoolean(raw.comparison.launchAuthorized, 'schedule.comparison.launchAuthorized'),
      recommendNextTest: assertBoolean(raw.comparison.recommendNextTest, 'schedule.comparison.recommendNextTest'),
      recommendation: assertString(raw.comparison.recommendation, 'schedule.comparison.recommendation'),
      savedMs: assertSignedSafeInt(raw.comparison.savedMs, 'schedule.comparison.savedMs'),
      scheduledMakespanMs: assertNonNegSafeInt(raw.comparison.scheduledMakespanMs, 'schedule.comparison.scheduledMakespanMs'),
      serialMakespanMs: assertNonNegSafeInt(raw.comparison.serialMakespanMs, 'schedule.comparison.serialMakespanMs'),
      simulatedSpeedupRatio: assertFiniteNumber(raw.comparison.simulatedSpeedupRatio, 'schedule.comparison.simulatedSpeedupRatio'),
      strictWin: assertBoolean(raw.comparison.strictWin, 'schedule.comparison.strictWin'),
      zeroDelayMakespanMs: assertNonNegSafeInt(raw.comparison.zeroDelayMakespanMs, 'schedule.comparison.zeroDelayMakespanMs'),
    };
  } else {
    if (raw.serial !== null || raw.scheduled !== null || raw.zero !== null || raw.doubled !== null || raw.overhead !== null || raw.comparison !== null) {
      fail('non-measured schedule must have null run fields.');
    }
  }

  const out = {
    version,
    status,
    assumptionsSha256,
    ledgerSha256,
    reason,
    reasons,
    firstDivergentId,
    serial,
    scheduled,
    zero,
    doubled,
    overhead,
    comparison,
    limitations,
  };
  if (expectedKeys === SCHEDULE_WITHHELD_KEYS) {
    out.divergentRun = raw.divergentRun === null ? null : assertString(raw.divergentRun, 'schedule.divergentRun');
  }
  return out;
}

export function computeScheduleDigest(schedule) {
  const parsed = parseSchedule(schedule);
  return sha256Hex(canonicalJson(parsed));
}

function parseBudget(raw, label) {
  if (raw === null) return null;
  assertExactKeys(raw, BUDGET_KEYS, label);
  return {
    meterAvailable: assertBoolean(raw.meterAvailable, `${label}.meterAvailable`),
    cap: assertNullableNonNegSafeInt(raw.cap, `${label}.cap`),
    used: assertNullableNonNegSafeInt(raw.used, `${label}.used`),
    reserved: assertNullableNonNegSafeInt(raw.reserved, `${label}.reserved`),
  };
}

function parseRegistry(raw, label) {
  if (raw === null) return null;
  assertExactKeys(raw, REGISTRY_KEYS, label);
  return {
    available: assertBoolean(raw.available, `${label}.available`),
    effects: assertBoundedArray(raw.effects, `${label}.effects`).map((eff, i) => {
      const eLabel = `${label}.effects[${i}]`;
      assertExactKeys(eff, EFFECT_KEYS, eLabel);
      return {
        effectId: assertSafeId(eff.effectId, `${eLabel}.effectId`),
        operationKey: assertSafeId(eff.operationKey, `${eLabel}.operationKey`),
        status: assertEnum(eff.status, EFFECT_STATUSES, `${eLabel}.status`),
        grantId: eff.grantId === null ? null : assertSafeId(eff.grantId, `${eLabel}.grantId`),
        action: assertEnum(eff.action, ALLOWED_ACTION_SET, `${eLabel}.action`),
        project: assertSafeId(eff.project, `${eLabel}.project`),
        repository: assertRepoId(eff.repository, `${eLabel}.repository`),
        target: assertTarget(eff.target, `${eLabel}.target`),
        revision: assertRevision(eff.revision, `${eLabel}.revision`),
        payloadDigest: assertNonZeroSha256(eff.payloadDigest, `${eLabel}.payloadDigest`),
      };
    }),
  };
}

function parseSnapshotBody(raw, label, allowDigestKey) {
  assertExactKeys(raw, allowDigestKey ? SNAPSHOT_KEYS : SNAPSHOT_BODY_KEYS, label);
  return {
    version: assertLiteralOne(raw.version, `${label}.version`),
    scheduleSha256: assertNonZeroSha256(raw.scheduleSha256, `${label}.scheduleSha256`),
    actionManifest: assertBoundedArray(raw.actionManifest, `${label}.actionManifest`).map((m, i) => {
      const mLabel = `${label}.actionManifest[${i}]`;
      assertExactKeys(m, MANIFEST_ENTRY_KEYS, mLabel);
      return {
        id: assertSafeId(m.id, `${mLabel}.id`),
        operationKey: assertSafeId(m.operationKey, `${mLabel}.operationKey`),
        scheduleEventId: assertSafeId(m.scheduleEventId, `${mLabel}.scheduleEventId`),
        action: assertEnum(m.action, ALLOWED_ACTION_SET, `${mLabel}.action`),
        grantId: m.grantId === null ? null : assertSafeId(m.grantId, `${mLabel}.grantId`),
        project: assertSafeId(m.project, `${mLabel}.project`),
        repository: assertRepoId(m.repository, `${mLabel}.repository`),
        target: assertTarget(m.target, `${mLabel}.target`),
        revision: assertRevision(m.revision, `${mLabel}.revision`),
        payloadDigest: assertNonZeroSha256(m.payloadDigest, `${mLabel}.payloadDigest`),
        declaredPayloadDigest: m.declaredPayloadDigest === null
          ? null
          : assertNonZeroSha256(m.declaredPayloadDigest, `${mLabel}.declaredPayloadDigest`),
        cost: assertNullableNonNegSafeInt(m.cost, `${mLabel}.cost`),
        requiredDependencies: assertBoundedArray(m.requiredDependencies, `${mLabel}.requiredDependencies`).map(
          (depId, di) => assertSafeId(depId, `${mLabel}.requiredDependencies[${di}]`),
        ),
      };
    }),
    consumedGrantIds: assertBoundedArray(raw.consumedGrantIds, `${label}.consumedGrantIds`).map((g, i) =>
      assertSafeId(g, `${label}.consumedGrantIds[${i}]`),
    ),
    budget: parseBudget(raw.budget, `${label}.budget`),
    registry: parseRegistry(raw.registry, `${label}.registry`),
    receipts: assertBoundedArray(raw.receipts, `${label}.receipts`).map((r, i) => {
      const rLabel = `${label}.receipts[${i}]`;
      assertExactKeys(r, RECEIPT_KEYS, rLabel);
      return {
        receiptId: assertSafeId(r.receiptId, `${rLabel}.receiptId`),
        operationKey: assertSafeId(r.operationKey, `${rLabel}.operationKey`),
        effectId: assertSafeId(r.effectId, `${rLabel}.effectId`),
        grantId: r.grantId === null ? null : assertSafeId(r.grantId, `${rLabel}.grantId`),
        action: assertEnum(r.action, ALLOWED_ACTION_SET, `${rLabel}.action`),
        project: assertSafeId(r.project, `${rLabel}.project`),
        repository: assertRepoId(r.repository, `${rLabel}.repository`),
        target: assertTarget(r.target, `${rLabel}.target`),
        revision: assertRevision(r.revision, `${rLabel}.revision`),
        payloadDigest: assertNonZeroSha256(r.payloadDigest, `${rLabel}.payloadDigest`),
        status: assertEnum(r.status, RECEIPT_STATUSES, `${rLabel}.status`),
      };
    }),
    debitLedger: assertBoundedArray(raw.debitLedger, `${label}.debitLedger`).map((d, i) => {
      const dLabel = `${label}.debitLedger[${i}]`;
      assertExactKeys(d, DEBIT_KEYS, dLabel);
      return {
        debitId: assertSafeId(d.debitId, `${dLabel}.debitId`),
        operationKey: assertSafeId(d.operationKey, `${dLabel}.operationKey`),
        grantId: assertSafeId(d.grantId, `${dLabel}.grantId`),
        effectId: assertSafeId(d.effectId, `${dLabel}.effectId`),
        receiptId: assertSafeId(d.receiptId, `${dLabel}.receiptId`),
        amount: assertNonNegSafeInt(d.amount, `${dLabel}.amount`),
      };
    }),
    journal: assertBoundedArray(raw.journal, `${label}.journal`).map((j, i) => {
      const jLabel = `${label}.journal[${i}]`;
      assertExactKeys(j, JOURNAL_KEYS, jLabel);
      return {
        id: assertSafeId(j.id, `${jLabel}.id`),
        operationKey: assertSafeId(j.operationKey, `${jLabel}.operationKey`),
        scheduleEventId: assertSafeId(j.scheduleEventId, `${jLabel}.scheduleEventId`),
        action: assertEnum(j.action, ALLOWED_ACTION_SET, `${jLabel}.action`),
        grantId: j.grantId === null ? null : assertSafeId(j.grantId, `${jLabel}.grantId`),
        project: assertSafeId(j.project, `${jLabel}.project`),
        repository: assertRepoId(j.repository, `${jLabel}.repository`),
        target: assertTarget(j.target, `${jLabel}.target`),
        revision: assertRevision(j.revision, `${jLabel}.revision`),
        payloadDigest: assertNonZeroSha256(j.payloadDigest, `${jLabel}.payloadDigest`),
        cost: assertNullableNonNegSafeInt(j.cost, `${jLabel}.cost`),
        stage: assertEnum(j.stage, JOURNAL_STAGES, `${jLabel}.stage`),
        pausedFromStage: j.pausedFromStage === null ? null : assertEnum(j.pausedFromStage, PAUSED_FROM_STAGES, `${jLabel}.pausedFromStage`),
        effectId: j.effectId === null ? null : assertSafeId(j.effectId, `${jLabel}.effectId`),
        receiptId: j.receiptId === null ? null : assertSafeId(j.receiptId, `${jLabel}.receiptId`),
        debitId: j.debitId === null ? null : assertSafeId(j.debitId, `${jLabel}.debitId`),
        reasons: assertBoundedArray(j.reasons, `${jLabel}.reasons`).map((r, ri) =>
          assertString(r, `${jLabel}.reasons[${ri}]`),
        ),
      };
    }),
  };
}

export function computeSnapshotDigest(snapshot) {
  if (!isPlainObject(snapshot)) fail('snapshot must be an object.');
  const hasDigest = Object.prototype.hasOwnProperty.call(snapshot, 'snapshotDigest');
  const body = parseSnapshotBody(snapshot, 'snapshot', hasDigest);
  return sha256Hex(canonicalJson(body));
}

function parseInput(raw) {
  assertExactKeys(raw, ROOT_KEYS, 'root');
  const version = assertLiteralOne(raw.version, 'version');
  const nowMs = assertNullableNonNegSafeInt(raw.nowMs, 'nowMs');
  const schedule = parseSchedule(raw.schedule);
  const scheduleSha256 = assertNonZeroSha256(raw.scheduleSha256, 'scheduleSha256');

  assertExactKeys(raw.scheduleBinding, SCHEDULE_BINDING_KEYS, 'scheduleBinding');
  const scheduleBinding = {
    assumptions: assertString(
      raw.scheduleBinding.assumptions,
      'scheduleBinding.assumptions',
      MAX_REPLAY_TEXT_BYTES,
    ),
    assumptionsSha256: assertNonZeroSha256(
      raw.scheduleBinding.assumptionsSha256,
      'scheduleBinding.assumptionsSha256',
    ),
    ledger: assertString(
      raw.scheduleBinding.ledger,
      'scheduleBinding.ledger',
      MAX_REPLAY_TEXT_BYTES,
    ),
    ledgerSha256: assertNonZeroSha256(
      raw.scheduleBinding.ledgerSha256,
      'scheduleBinding.ledgerSha256',
    ),
  };

  const budget = parseBudget(raw.budget, 'budget');
  const registry = parseRegistry(raw.registry, 'registry');
  const dependencies = assertBoundedArray(raw.dependencies, 'dependencies').map((d, i) => {
    const label = `dependencies[${i}]`;
    assertExactKeys(d, DEPENDENCY_KEYS, label);
    return {
      id: assertSafeId(d.id, `${label}.id`),
      project: assertSafeId(d.project, `${label}.project`),
      repository: assertRepoId(d.repository, `${label}.repository`),
      status: assertEnum(d.status, DEP_STATUSES, `${label}.status`),
      revision: assertRevision(d.revision, `${label}.revision`),
      imported: assertBoolean(d.imported, `${label}.imported`),
    };
  });

  const grants = assertBoundedArray(raw.grants, 'grants').map((g, i) => {
    const label = `grants[${i}]`;
    assertExactKeys(g, GRANT_KEYS, label);
    return {
      id: assertSafeId(g.id, `${label}.id`),
      action: assertSafeId(g.action, `${label}.action`),
      project: assertSafeId(g.project, `${label}.project`),
      repository: assertRepoId(g.repository, `${label}.repository`),
      target: assertTarget(g.target, `${label}.target`),
      revision: assertRevision(g.revision, `${label}.revision`),
      payloadDigest: assertNonZeroSha256(g.payloadDigest, `${label}.payloadDigest`),
      cost: assertNullableNonNegSafeInt(g.cost, `${label}.cost`),
      requiredDependencies: assertBoundedArray(g.requiredDependencies, `${label}.requiredDependencies`).map((id, di) =>
        assertSafeId(id, `${label}.requiredDependencies[${di}]`),
      ),
      expiresAtMs: assertNullableNonNegSafeInt(g.expiresAtMs, `${label}.expiresAtMs`),
      revoked: assertNullableBoolean(g.revoked, `${label}.revoked`),
      singleUse: assertBoolean(g.singleUse, `${label}.singleUse`),
      inherited: assertBoolean(g.inherited, `${label}.inherited`),
    };
  });

  const operations = assertBoundedArray(raw.operations, 'operations').map((op, i) => {
    const label = `operations[${i}]`;
    assertExactKeys(op, OPERATION_KEYS, label);
    const payload = normalizeJsonValue(op.payload, 0);
    const canonicalPayloadDigest = computePayloadDigest(payload);
    let evidence = null;
    if (op.evidence !== null) {
      assertExactKeys(op.evidence, EVIDENCE_KEYS, `${label}.evidence`);
      evidence = {
        id: assertSafeId(op.evidence.id, `${label}.evidence.id`),
        status: assertEnum(op.evidence.status, EVIDENCE_STATUSES, `${label}.evidence.status`),
        action: assertSafeId(op.evidence.action, `${label}.evidence.action`),
        project: assertSafeId(op.evidence.project, `${label}.evidence.project`),
        repository: assertRepoId(op.evidence.repository, `${label}.evidence.repository`),
        target: assertTarget(op.evidence.target, `${label}.evidence.target`),
        revision: assertRevision(op.evidence.revision, `${label}.evidence.revision`),
        payloadDigest: assertNonZeroSha256(op.evidence.payloadDigest, `${label}.evidence.payloadDigest`),
        imported: assertBoolean(op.evidence.imported, `${label}.evidence.imported`),
      };
    }
    let review = null;
    if (op.review !== null) {
      assertExactKeys(op.review, REVIEW_KEYS, `${label}.review`);
      review = {
        id: assertSafeId(op.review.id, `${label}.review.id`),
        status: assertEnum(op.review.status, REVIEW_STATUSES, `${label}.review.status`),
        automatedStatus: assertEnum(op.review.automatedStatus, AUTOMATED_STATUSES, `${label}.review.automatedStatus`),
        action: assertSafeId(op.review.action, `${label}.review.action`),
        project: assertSafeId(op.review.project, `${label}.review.project`),
        repository: assertRepoId(op.review.repository, `${label}.review.repository`),
        target: assertTarget(op.review.target, `${label}.review.target`),
        revision: assertRevision(op.review.revision, `${label}.review.revision`),
        payloadDigest: assertNonZeroSha256(op.review.payloadDigest, `${label}.review.payloadDigest`),
        developer: assertActorId(op.review.developer, `${label}.review.developer`),
        reviewer: assertActorId(op.review.reviewer, `${label}.review.reviewer`),
        expiresAtMs: assertNullableNonNegSafeInt(op.review.expiresAtMs, `${label}.review.expiresAtMs`),
        imported: assertBoolean(op.review.imported, `${label}.review.imported`),
      };
    }
    return {
      id: assertSafeId(op.id, `${label}.id`),
      operationKey: assertSafeId(op.operationKey, `${label}.operationKey`),
      scheduleEventId: assertSafeId(op.scheduleEventId, `${label}.scheduleEventId`),
      action: assertEnum(op.action, ALLOWED_ACTION_SET, `${label}.action`),
      grantId: op.grantId === null ? null : assertSafeId(op.grantId, `${label}.grantId`),
      project: assertSafeId(op.project, `${label}.project`),
      repository: assertRepoId(op.repository, `${label}.repository`),
      target: assertTarget(op.target, `${label}.target`),
      revision: assertRevision(op.revision, `${label}.revision`),
      payload,
      canonicalPayloadDigest,
      payloadDigest: op.payloadDigest === null ? null : assertNonZeroSha256(op.payloadDigest, `${label}.payloadDigest`),
      cost: assertNullableNonNegSafeInt(op.cost, `${label}.cost`),
      requiredDependencies: assertBoundedArray(op.requiredDependencies, `${label}.requiredDependencies`).map((id, di) =>
        assertSafeId(id, `${label}.requiredDependencies[${di}]`),
      ),
      evidence,
      review,
      executionStatus: assertEnum(op.executionStatus, EXECUTION_STATUSES, `${label}.executionStatus`),
    };
  });

  let snapshot = null;
  if (raw.snapshot !== null) {
    const body = parseSnapshotBody(raw.snapshot, 'snapshot', true);
    snapshot = {
      ...body,
      snapshotDigest: assertNonZeroSha256(raw.snapshot.snapshotDigest, 'snapshot.snapshotDigest'),
    };
  }

  let interrupt = null;
  if (raw.interrupt !== null) {
    assertExactKeys(raw.interrupt, INTERRUPT_KEYS, 'interrupt');
    interrupt = {
      operationKey: assertSafeId(raw.interrupt.operationKey, 'interrupt.operationKey'),
      point: assertEnum(raw.interrupt.point, INTERRUPT_POINT_SET, 'interrupt.point'),
    };
  }

  return {
    version,
    nowMs,
    schedule,
    scheduleSha256,
    scheduleBinding,
    budget,
    registry,
    dependencies,
    grants,
    operations,
    snapshot,
    interrupt,
  };
}

function effectFingerprint(rec) {
  return canonicalJson([
    rec.action,
    rec.project,
    rec.repository,
    rec.target,
    rec.revision,
    rec.payloadDigest,
  ]);
}

function deriveEffectId(op) {
  return `eff-${sha256Hex(canonicalJson([
    'effect-v1', op.operationKey, op.action, op.project, op.repository,
    op.target, op.revision, op.canonicalPayloadDigest, op.grantId,
  ])).slice(0, 24)}`;
}

function deriveReceiptId(effectId, op) {
  return `rcpt-${sha256Hex(canonicalJson([
    'receipt-v1', effectId, op.operationKey, op.grantId, op.canonicalPayloadDigest,
  ])).slice(0, 24)}`;
}

function deriveDebitId(op, effectId, receiptId, amount) {
  return `deb-${sha256Hex(canonicalJson([
    'debit-v1', op.operationKey, effectId, receiptId, op.grantId, amount,
  ])).slice(0, 24)}`;
}

function validateScheduleSeal(parsed) {
  const reasons = new Set();
  const s = parsed.schedule;
  const actualSha = sha256Hex(canonicalJson(s));
  if (actualSha !== parsed.scheduleSha256) reasons.add('schedule_digest_mismatch');
  if (s.status !== 'measured') {
    reasons.add('schedule_not_measured');
    return {
      ok: false,
      reasons: [...reasons].sort(compareAscii),
      acceptedEvents: new Set(),
      acceptedEventMeta: new Map(),
    };
  }
  if (s.reason !== null || s.reasons.length > 0 || s.firstDivergentId !== null) {
    reasons.add('schedule_not_measured');
  }
  const actualAssumptionsSha = sha256Hex(parsed.scheduleBinding.assumptions);
  const actualLedgerSha = sha256Hex(parsed.scheduleBinding.ledger);
  if (
    s.assumptionsSha256 !== parsed.scheduleBinding.assumptionsSha256 ||
    s.ledgerSha256 !== parsed.scheduleBinding.ledgerSha256 ||
    actualAssumptionsSha !== parsed.scheduleBinding.assumptionsSha256 ||
    actualLedgerSha !== parsed.scheduleBinding.ledgerSha256
  ) {
    reasons.add('schedule_binding_mismatch');
  }
  const replayEnvelope = {
    version: 1,
    assumptions: parsed.scheduleBinding.assumptions,
    assumptionsSha256: parsed.scheduleBinding.assumptionsSha256,
    ledger: parsed.scheduleBinding.ledger,
  };
  const replayed1 = evaluateReplay(replayEnvelope);
  const replayed2 = evaluateReplay(replayEnvelope);
  if (replayed1.status !== 'measured' || replayed2.status !== 'measured') {
    reasons.add('schedule_replay_failed');
  } else {
    const replayed1Canonical = canonicalJson(replayed1);
    const replayed2Canonical = canonicalJson(replayed2);
    if (replayed1Canonical !== replayed2Canonical) {
      reasons.add('schedule_replay_nondeterministic');
    } else if (replayed1Canonical !== canonicalJson(s)) {
      reasons.add('schedule_replay_mismatch');
    }
  }
  if (s.limitations.simulationOnly !== true || s.limitations.launchAuthorized !== false || s.comparison.launchAuthorized !== false) {
    reasons.add('schedule_launch_not_offline');
  }

  const runs = [
    ['serial', s.serial, 1, 1],
    ['scheduled', s.scheduled, null, 1],
    ['zero', s.zero, null, 0],
    ['doubled', s.doubled, null, 2],
  ];
  for (const [, run, reqCap, reqMult] of runs) {
    if (run.attempts === 0 || run.attempts !== run.events.length || run.capacity < 1) {
      reasons.add('schedule_accounting_invalid');
      continue;
    }
    if (reqCap !== null && run.capacity !== reqCap) reasons.add('schedule_accounting_invalid');
    if (run.dispatchMultiplier !== reqMult) reasons.add('schedule_accounting_invalid');
    if (BigInt(run.dispatchMs) + BigInt(run.developerMs) + BigInt(run.reviewMs) !== BigInt(run.spentMs)) {
      reasons.add('schedule_accounting_invalid');
    }
    if (BigInt(run.spentMs) + BigInt(run.remainingBudgetMs) !== BigInt(run.budgetMs)) {
      reasons.add('schedule_accounting_invalid');
    }
    if (BigInt(run.capacity) * BigInt(run.makespanMs) !== BigInt(run.spentMs) + BigInt(run.idleMs)) {
      reasons.add('schedule_accounting_invalid');
    }
  }
  if (s.zero.makespanMs <= 0) reasons.add('schedule_accounting_invalid');

  const numBig = BigInt(s.scheduled.makespanMs) - BigInt(s.zero.makespanMs);
  const denBig = BigInt(s.zero.makespanMs);
  const doubledNumBig = BigInt(s.doubled.makespanMs) - BigInt(s.zero.makespanMs);
  const exceeds5 = denBig > 0n ? numBig * 20n > denBig : true;
  const doubledExceeds5 = denBig > 0n ? doubledNumBig * 20n > denBig : true;
  if (
    s.overhead.numeratorMs !== Number(numBig) ||
    s.overhead.denominatorMs !== s.zero.makespanMs ||
    s.overhead.thresholdPercent !== 5 ||
    s.overhead.exceedsFivePercent !== exceeds5 ||
    s.overhead.doubledNumeratorMs !== Number(doubledNumBig) ||
    s.overhead.doubledExceedsFivePercent !== doubledExceeds5
  ) {
    reasons.add('schedule_comparison_mismatch');
  }
  if (s.comparison.hold || s.comparison.holdReasons.length > 0 || exceeds5) {
    reasons.add('schedule_comparison_hold');
  }
  if (
    s.comparison.serialMakespanMs !== s.serial.makespanMs ||
    s.comparison.scheduledMakespanMs !== s.scheduled.makespanMs ||
    s.comparison.zeroDelayMakespanMs !== s.zero.makespanMs ||
    s.comparison.doubledDelayMakespanMs !== s.doubled.makespanMs ||
    s.comparison.savedMs !== s.serial.makespanMs - s.scheduled.makespanMs
  ) {
    reasons.add('schedule_comparison_mismatch');
  }
  const actualStrictWin = s.scheduled.makespanMs < s.serial.makespanMs;
  if (s.comparison.strictWin !== actualStrictWin) {
    reasons.add('schedule_comparison_mismatch');
  }
  const expectedSpeedup = s.scheduled.makespanMs > 0 ? s.serial.makespanMs / s.scheduled.makespanMs : 0;
  if (
    s.scheduled.makespanMs <= 0 ||
    Math.abs(s.comparison.simulatedSpeedupRatio - expectedSpeedup) > 1e-12
  ) {
    reasons.add('schedule_comparison_mismatch');
  }
  if (!actualStrictWin || !s.comparison.recommendNextTest || s.comparison.recommendation !== 'justify_next_test') {
    reasons.add('schedule_comparison_unstable');
  }

  const acceptedEvents = new Set();
  const acceptedEventMeta = new Map();
  const seenEvents = new Set();
  for (const ev of s.scheduled.events) {
    if (seenEvents.has(ev.id)) reasons.add('schedule_duplicate_event');
    seenEvents.add(ev.id);
    if (ev.outcome === 'passed' && ev.state === 'accepted') {
      acceptedEvents.add(ev.id);
      if (!acceptedEventMeta.has(ev.id)) {
        acceptedEventMeta.set(ev.id, { id: ev.id, startMs: ev.startMs, endMs: ev.endMs });
      }
    } else if (!(ev.outcome === 'rejected' && ev.state === 'rejected')) {
      reasons.add('schedule_event_inconsistent');
    }
  }

  return {
    ok: reasons.size === 0,
    reasons: [...reasons].sort(compareAscii),
    acceptedEvents,
    acceptedEventMeta,
  };
}

function compareOperationsBySchedule(a, b, acceptedEventMeta) {
  const evA = acceptedEventMeta.get(a.scheduleEventId);
  const evB = acceptedEventMeta.get(b.scheduleEventId);
  if (evA && evB) {
    if (evA.startMs !== evB.startMs) return evA.startMs - evB.startMs;
    const idCmp = compareAscii(evA.id, evB.id);
    if (idCmp !== 0) return idCmp;
  } else if (evA && !evB) {
    return -1;
  } else if (!evA && evB) {
    return 1;
  }
  const evIdCmp = compareAscii(a.scheduleEventId, b.scheduleEventId);
  if (evIdCmp !== 0) return evIdCmp;
  const idCmp = compareAscii(a.id, b.id);
  if (idCmp !== 0) return idCmp;
  return compareAscii(a.operationKey, b.operationKey);
}

function toManifestEntry(op) {
  return {
    id: op.id,
    operationKey: op.operationKey,
    scheduleEventId: op.scheduleEventId,
    action: op.action,
    grantId: op.grantId,
    project: op.project,
    repository: op.repository,
    target: op.target,
    revision: op.revision,
    payloadDigest: op.canonicalPayloadDigest,
    declaredPayloadDigest: op.payloadDigest,
    cost: op.cost,
    requiredDependencies: [...op.requiredDependencies].sort(compareAscii),
  };
}

function manifestMatchesOp(m, op) {
  const mDeps = [...m.requiredDependencies].sort(compareAscii);
  const opDeps = [...op.requiredDependencies].sort(compareAscii);
  if (mDeps.length !== opDeps.length) return false;
  for (let i = 0; i < mDeps.length; i += 1) {
    if (mDeps[i] !== opDeps[i]) return false;
  }
  return (
    m.id === op.id &&
    m.operationKey === op.operationKey &&
    m.scheduleEventId === op.scheduleEventId &&
    m.action === op.action &&
    m.grantId === op.grantId &&
    m.project === op.project &&
    m.repository === op.repository &&
    m.target === op.target &&
    m.revision === op.revision &&
    m.payloadDigest === op.canonicalPayloadDigest &&
    m.declaredPayloadDigest === op.payloadDigest &&
    m.cost === op.cost
  );
}

function manifestMatchesJournal(m, j) {
  return (
    m.id === j.id &&
    m.operationKey === j.operationKey &&
    m.scheduleEventId === j.scheduleEventId &&
    m.action === j.action &&
    m.grantId === j.grantId &&
    m.project === j.project &&
    m.repository === j.repository &&
    m.target === j.target &&
    m.revision === j.revision &&
    m.payloadDigest === j.payloadDigest &&
    m.cost === j.cost
  );
}

function bindingMatchesOp(record, op) {
  return (
    op.payloadDigest !== null &&
    op.payloadDigest === op.canonicalPayloadDigest &&
    record.operationKey === op.operationKey &&
    record.action === op.action &&
    record.grantId === op.grantId &&
    record.project === op.project &&
    record.repository === op.repository &&
    record.target === op.target &&
    record.revision === op.revision &&
    record.payloadDigest === op.canonicalPayloadDigest
  );
}

function journalMatchesOp(jEntry, op) {
  return (
    jEntry.id === op.id &&
    jEntry.scheduleEventId === op.scheduleEventId &&
    jEntry.cost === op.cost &&
    bindingMatchesOp(jEntry, op)
  );
}

function receiptMatchesEffect(rcpt, eff) {
  return (
    rcpt.operationKey === eff.operationKey &&
    rcpt.effectId === eff.effectId &&
    rcpt.grantId === eff.grantId &&
    rcpt.action === eff.action &&
    rcpt.project === eff.project &&
    rcpt.repository === eff.repository &&
    rcpt.target === eff.target &&
    rcpt.revision === eff.revision &&
    rcpt.payloadDigest === eff.payloadDigest
  );
}

function toActionGrantOperation(op) {
  return {
    id: op.id,
    operationKey: op.operationKey,
    action: op.action,
    grantId: op.grantId,
    project: op.project,
    repository: op.repository,
    target: op.target,
    revision: op.revision,
    payload: op.payload,
    payloadDigest: op.payloadDigest,
    cost: op.cost,
    requiredDependencies: op.requiredDependencies,
    evidence: op.evidence,
    review: op.review,
    executionStatus: op.executionStatus,
  };
}

function toActionGrantRegistry(registry) {
  if (registry === null) return null;
  const effects = [...registry.effects.values()]
    .sort((a, b) => compareAscii(a.operationKey, b.operationKey))
    .map((e) => ({
      operationKey: e.operationKey,
      status: e.status,
      grantId: e.grantId,
      action: e.action,
      project: e.project,
      repository: e.repository,
      target: e.target,
      revision: e.revision,
      payloadDigest: e.payloadDigest,
    }));
  return { available: registry.available, effects };
}

function isInFlightJournalEntry(j) {
  if (IN_FLIGHT_STAGES.has(j.stage)) return true;
  if (j.stage === 'paused') {
    return j.pausedFromStage !== null && IN_FLIGHT_STAGES.has(j.pausedFromStage);
  }
  return false;
}

function computeInFlightReservedB(journalMap, debitMap, excludeOperationKey = null) {
  let total = 0n;
  let unknown = false;
  for (const j of journalMap.values()) {
    if (j.operationKey === excludeOperationKey) continue;
    if (!isInFlightJournalEntry(j)) continue;
    if (debitMap.has(j.operationKey)) continue;
    if (j.cost === null) {
      unknown = true;
    } else {
      total += BigInt(j.cost);
    }
  }
  return { total, unknown };
}

function exportBudget(budgetState, journalMap, debitMap) {
  if (!budgetState.metered) {
    if (budgetState.raw === null) return null;
    return {
      meterAvailable: budgetState.raw.meterAvailable,
      cap: budgetState.raw.cap,
      used: budgetState.raw.used,
      reserved: budgetState.raw.reserved,
    };
  }
  const inFlight = computeInFlightReservedB(journalMap, debitMap, null);
  const totalReservedB = budgetState.externalReservedB + inFlight.total;
  return {
    meterAvailable: true,
    cap: Number(budgetState.capB),
    used: Number(budgetState.usedB),
    reserved: !inFlight.unknown && totalReservedB <= MAX_SAFE_BIG ? Number(totalReservedB) : null,
  };
}

function exportRegistry(registry) {
  if (registry === null) return null;
  const effects = registry.effects instanceof Map
    ? [...registry.effects.values()]
    : [...registry.effects];
  return {
    available: registry.available,
    effects: effects.sort((a, b) => compareAscii(a.operationKey, b.operationKey)),
  };
}

function buildDurableSnapshot(scheduleSha256, state) {
  const body = {
    version: DELIVERY_REPLAY_VERSION,
    scheduleSha256,
    actionManifest: [...state.actionManifest.values()]
      .sort((a, b) => compareAscii(a.operationKey, b.operationKey))
      .map((m) => ({
        ...m,
        requiredDependencies: [...m.requiredDependencies].sort(compareAscii),
      })),
    consumedGrantIds: [...state.consumedGrantIds].sort(compareAscii),
    budget: exportBudget(state.budgetState, state.journal, state.debitLedger),
    registry: exportRegistry(state.registry),
    receipts: [...state.receipts.values()].sort((a, b) =>
      compareAscii(a.operationKey, b.operationKey),
    ),
    debitLedger: [...state.debitLedger.values()].sort((a, b) =>
      compareAscii(a.operationKey, b.operationKey),
    ),
    journal: [...state.journal.values()].sort((a, b) =>
      compareAscii(a.operationKey, b.operationKey),
    ),
  };
  return {
    ...body,
    snapshotDigest: sha256Hex(canonicalJson(body)),
  };
}

function buildReport({
  parsed,
  inputDigest,
  outcome,
  interrupted,
  interruptPoint,
  orderedOps,
  state,
  counters,
  reasons,
  preserveInputSnapshot = false,
}) {
  const sortedReasons = [...new Set(reasons)].sort(compareAscii);
  const durableSnap =
    preserveInputSnapshot || !state
      ? parsed.snapshot
      : buildDurableSnapshot(parsed.scheduleSha256, state);
  const reportRegistry =
    !preserveInputSnapshot && state !== null
      ? durableSnap.registry
      : exportRegistry(parsed.registry);

  let completedCount = 0;
  let deniedCount = 0;
  let pausedCount = 0;
  let incompleteCount = 0;
  const incompleteOperationKeys = [];
  const decisionEntries = [];
  const outcomeEntries = [];
  const resultsByOpId = new Map();

  for (const op of orderedOps) {
    const j = state ? state.journal.get(op.operationKey) : undefined;
    const stage = j ? j.stage : 'pending';
    const opReasons = j ? [...j.reasons].sort(compareAscii) : [];
    if (stage === 'completed') completedCount += 1;
    else if (stage === 'denied') deniedCount += 1;
    else if (stage === 'paused') {
      pausedCount += 1;
      incompleteCount += 1;
      incompleteOperationKeys.push(op.operationKey);
    } else {
      incompleteCount += 1;
      incompleteOperationKeys.push(op.operationKey);
    }
    decisionEntries.push([op.id, stage]);
    const row = {
      id: op.id,
      operationKey: op.operationKey,
      scheduleEventId: op.scheduleEventId,
      action: op.action,
      grantId: op.grantId,
      stage,
      pausedFromStage: j ? j.pausedFromStage : null,
      effectId: j ? j.effectId : null,
      receiptId: j ? j.receiptId : null,
      debitId: j ? j.debitId : null,
      reasons: opReasons,
    };
    outcomeEntries.push([op.operationKey, row]);
    resultsByOpId.set(op.id, row);
  }

  decisionEntries.sort((a, b) => compareAscii(a[0], b[0]));
  outcomeEntries.sort((a, b) => compareAscii(a[0], b[0]));
  const decisionsById = Object.fromEntries(decisionEntries);
  const outcomesByKey = Object.fromEntries(outcomeEntries);
  const results = parsed.operations.map((op) => resultsByOpId.get(op.id));

  const logicalState = durableSnap === null
    ? null
    : {
        scheduleSha256: parsed.scheduleSha256,
        consumedGrantIds: durableSnap.consumedGrantIds,
        budget: durableSnap.budget,
        effects: durableSnap.registry ? durableSnap.registry.effects : null,
        receipts: durableSnap.receipts,
        debitLedger: durableSnap.debitLedger,
        outcomesByKey,
      };
  const logicalStateDigest = logicalState === null ? null : sha256Hex(canonicalJson(logicalState));

  const measured =
    outcome === 'completed' &&
    !interrupted &&
    pausedCount === 0 &&
    completedCount > 0 &&
    sortedReasons.length === 0 &&
    counters.duplicateEffects === 0 &&
    counters.duplicateDebits === 0 &&
    counters.denialsWithAdapterInvoked === 0 &&
    counters.pausesWithAdapterInvoked === 0 &&
    counters.receiptGrantViolations === 0;

  return {
    version: DELIVERY_REPLAY_VERSION,
    policy: DELIVERY_REPLAY_POLICY_ID,
    status: measured ? 'measured' : 'withheld',
    outcome,
    interrupted,
    interruptPoint,
    inputDigest,
    scheduleSha256: parsed.scheduleSha256,
    assumptionsSha256: parsed.scheduleBinding.assumptionsSha256,
    ledgerSha256: parsed.scheduleBinding.ledgerSha256,
    logicalStateDigest,
    summary: {
      totalOperations: parsed.operations.length,
      completedCount,
      deniedCount,
      pausedCount,
      incompleteCount,
      dispatchedInThisRun: counters.dispatchedInThisRun,
      reconciledInThisRun: counters.reconciledInThisRun,
      debitedInThisRun: counters.debitedInThisRun,
      duplicateEffects: counters.duplicateEffects,
      duplicateDebits: counters.duplicateDebits,
      denialsWithAdapterInvoked: counters.denialsWithAdapterInvoked,
      pausesWithAdapterInvoked: counters.pausesWithAdapterInvoked,
      receiptGrantViolations: counters.receiptGrantViolations,
    },
    decisionsById,
    outcomesByKey,
    incompleteOperationKeys,
    results,
    registry: reportRegistry,
    snapshot: durableSnap,
    reasons: measured ? [] : sortedReasons,
    limitations: { ...LIMITATIONS },
  };
}

function indexRegistryEffects(rawRegistry, errors, counters) {
  const effects = new Map();
  const byId = new Map();
  const byGrantId = new Map();
  const byFingerprint = new Map();
  if (rawRegistry === null) {
    return { registry: null, byId, byGrantId, byFingerprint };
  }
  for (const eff of rawRegistry.effects) {
    if (effects.has(eff.operationKey) || byId.has(eff.effectId)) {
      errors.add('registry_duplicate_effect');
      counters.duplicateEffects += 1;
    } else {
      effects.set(eff.operationKey, { ...eff });
      byId.set(eff.effectId, eff);
    }
    if (eff.grantId !== null) {
      if (byGrantId.has(eff.grantId)) {
        errors.add('registry_duplicate_effect');
        counters.duplicateEffects += 1;
      } else {
        byGrantId.set(eff.grantId, eff);
      }
    }
    const fp = effectFingerprint(eff);
    if (byFingerprint.has(fp)) {
      errors.add('registry_duplicate_effect');
      counters.duplicateEffects += 1;
    } else {
      byFingerprint.set(fp, eff);
    }
  }
  return {
    registry: { available: rawRegistry.available, effects },
    byId,
    byGrantId,
    byFingerprint,
  };
}

function initDurableState(parsed, counters) {
  const errors = new Set();
  const liveIdx = indexRegistryEffects(parsed.registry, errors, counters);
  const state = {
    actionManifest: new Map(),
    consumedGrantIds: new Set(),
    registry: liveIdx.registry,
    effectsById: liveIdx.byId,
    effectsByGrantId: liveIdx.byGrantId,
    effectsByFingerprint: liveIdx.byFingerprint,
    receipts: new Map(),
    receiptsById: new Map(),
    receiptsByEffectId: new Map(),
    receiptsByGrantId: new Map(),
    debitLedger: new Map(),
    debitsById: new Map(),
    debitsByGrantId: new Map(),
    journal: new Map(),
    budgetState: { metered: false, raw: parsed.budget, capB: 0n, usedB: 0n, externalReservedB: 0n },
  };

  if (parsed.snapshot === null) {
    for (const op of parsed.operations) {
      state.actionManifest.set(op.operationKey, toManifestEntry(op));
    }
    if (
      parsed.budget !== null &&
      parsed.budget.meterAvailable === true &&
      parsed.budget.cap !== null &&
      parsed.budget.used !== null &&
      parsed.budget.reserved !== null
    ) {
      state.budgetState = {
        metered: true,
        raw: parsed.budget,
        capB: BigInt(parsed.budget.cap),
        usedB: BigInt(parsed.budget.used),
        externalReservedB: BigInt(parsed.budget.reserved),
      };
    }
    if (errors.size > 0) {
      return { ok: false, state: null, errors: [...errors].sort(compareAscii), snapRegistryUnavailable: false };
    }
    return { ok: true, state, errors: [], snapRegistryUnavailable: false };
  }

  const snap = parsed.snapshot;
  const expectedSnapDigest = computeSnapshotDigest(snap);
  if (snap.snapshotDigest !== expectedSnapDigest) {
    errors.add('snapshot_digest_mismatch');
    return { ok: false, state: null, errors: [...errors].sort(compareAscii), snapRegistryUnavailable: false };
  }
  if (snap.scheduleSha256 !== parsed.scheduleSha256) {
    errors.add('snapshot_schedule_mismatch');
    return { ok: false, state: null, errors: [...errors].sort(compareAscii), snapRegistryUnavailable: false };
  }

  if (snap.actionManifest.length === 0) {
    errors.add('empty_action_manifest');
  }
  const seenManifestIds = new Set();
  const seenManifestEvents = new Set();
  for (const m of snap.actionManifest) {
    if (seenManifestEvents.has(m.scheduleEventId)) {
      errors.add('duplicate_schedule_event');
    } else {
      seenManifestEvents.add(m.scheduleEventId);
    }
    if (state.actionManifest.has(m.operationKey) || seenManifestIds.has(m.id)) {
      errors.add('duplicate_manifest_entry');
    } else {
      state.actionManifest.set(m.operationKey, {
        ...m,
        requiredDependencies: [...m.requiredDependencies].sort(compareAscii),
      });
      seenManifestIds.add(m.id);
    }
  }

  for (const gid of snap.consumedGrantIds) {
    if (state.consumedGrantIds.has(gid)) errors.add('duplicate_consumed_grant_id');
    else state.consumedGrantIds.add(gid);
  }

  const snapRegCounters = { duplicateEffects: 0 };
  const snapIdx = indexRegistryEffects(snap.registry, errors, snapRegCounters);
  if (counters.duplicateEffects === 0 && snapRegCounters.duplicateEffects > 0) {
    counters.duplicateEffects += snapRegCounters.duplicateEffects;
  }
  const snapRegistryUnavailable = snap.registry === null || !snap.registry.available;

  const seenJournalIds = new Set();
  const seenJournalEvents = new Set();
  for (const j of snap.journal) {
    if ((j.stage === 'paused') !== (j.pausedFromStage !== null)) {
      errors.add('invalid_paused_stage');
    }
    if (seenJournalEvents.has(j.scheduleEventId)) {
      errors.add('duplicate_schedule_event');
    } else {
      seenJournalEvents.add(j.scheduleEventId);
    }
    const manifestEntry = state.actionManifest.get(j.operationKey);
    if (!manifestEntry || !manifestMatchesJournal(manifestEntry, j)) {
      errors.add('snapshot_manifest_journal_mismatch');
    }
    if (state.journal.has(j.operationKey) || seenJournalIds.has(j.id)) {
      errors.add('duplicate_journal_entry');
    } else {
      state.journal.set(j.operationKey, { ...j, reasons: [...j.reasons] });
      seenJournalIds.add(j.id);
    }
  }

  // Compare authoritative live registry against snapshot registry
  if (liveIdx.registry !== null && snapIdx.registry !== null) {
    if (liveIdx.registry.available && snapIdx.registry.available) {
      for (const snapEff of snapIdx.registry.effects.values()) {
        const liveEff = liveIdx.registry.effects.get(snapEff.operationKey);
        if (!liveEff || canonicalJson(liveEff) !== canonicalJson(snapEff)) {
          errors.add('registry_snapshot_mismatch');
        }
      }
      for (const liveEff of liveIdx.registry.effects.values()) {
        if (snapIdx.registry.effects.has(liveEff.operationKey)) continue;
        const jForEff = state.journal.get(liveEff.operationKey);
        if (!jForEff) continue; // Handled by pre-dispatch unjournaled-effect check
        if (jForEff.stage === 'intent_recorded' && jForEff.effectId === null && liveEff.status === 'executed') {
          if (
            liveEff.action !== jForEff.action ||
            liveEff.grantId !== jForEff.grantId ||
            liveEff.project !== jForEff.project ||
            liveEff.repository !== jForEff.repository ||
            liveEff.target !== jForEff.target ||
            liveEff.revision !== jForEff.revision ||
            liveEff.payloadDigest !== jForEff.payloadDigest
          ) {
            errors.add('registry_effect_mismatch');
          }
          continue; // Authoritative remote-ahead effect; reconciled in loop
        }
        if (liveEff.status !== 'executed') {
          errors.add('registry_effect_unknown');
        } else if (jForEff.stage === 'denied') {
          errors.add('contradictory_effect_for_denied_op');
        } else {
          errors.add('registry_snapshot_mismatch');
        }
      }
    } else {
      for (const snapEff of snapIdx.registry.effects.values()) {
        const liveEff = liveIdx.registry.effects.get(snapEff.operationKey);
        if (liveEff && canonicalJson(liveEff) !== canonicalJson(snapEff)) {
          errors.add('registry_snapshot_mismatch');
        }
      }
    }
  }

  const registriesToValidate = [liveIdx.registry, snapIdx.registry].filter((reg) => reg !== null);

  for (const r of snap.receipts) {
    if (!state.actionManifest.has(r.operationKey)) {
      errors.add('receipt_operation_not_in_manifest');
    }
    if (state.receipts.has(r.operationKey) || state.receiptsById.has(r.receiptId) || state.receiptsByEffectId.has(r.effectId)) {
      errors.add('duplicate_receipt_id');
      counters.receiptGrantViolations += 1;
    } else {
      state.receipts.set(r.operationKey, { ...r });
      state.receiptsById.set(r.receiptId, r);
      state.receiptsByEffectId.set(r.effectId, r);
    }
    if (r.grantId !== null) {
      if (state.receiptsByGrantId.has(r.grantId)) {
        errors.add('receipt_grant_reuse');
        counters.receiptGrantViolations += 1;
      } else {
        state.receiptsByGrantId.set(r.grantId, r);
      }
    }
    if (r.status !== 'confirmed') errors.add('receipt_status_unknown');
    const jForRcpt = state.journal.get(r.operationKey);
    if (jForRcpt && r.grantId !== jForRcpt.grantId) {
      errors.add('receipt_grant_reuse');
      counters.receiptGrantViolations += 1;
    }

    for (const reg of registriesToValidate) {
      const regEff = reg.effects.get(r.operationKey);
      if (!regEff) {
        if (reg.available) errors.add('receipt_without_registry_effect');
      } else if (regEff.status !== 'executed') {
        errors.add('registry_effect_unknown');
      } else if (!receiptMatchesEffect(r, regEff)) {
        errors.add('receipt_effect_mismatch');
        if (r.grantId !== regEff.grantId) {
          errors.add('receipt_grant_reuse');
          counters.receiptGrantViolations += 1;
        }
      }
    }
  }

  let sumDebitsB = 0n;
  for (const d of snap.debitLedger) {
    if (state.debitLedger.has(d.operationKey) || state.debitsById.has(d.debitId) || state.debitsByGrantId.has(d.grantId)) {
      errors.add('duplicate_debit');
      counters.duplicateDebits += 1;
    } else {
      state.debitLedger.set(d.operationKey, { ...d });
      state.debitsById.set(d.debitId, d);
      state.debitsByGrantId.set(d.grantId, d);
      sumDebitsB += BigInt(d.amount);
    }
    const rcpt = state.receipts.get(d.operationKey);
    if (!rcpt || rcpt.receiptId !== d.receiptId || rcpt.effectId !== d.effectId || rcpt.grantId !== d.grantId) {
      errors.add('debit_linkage_mismatch');
    }
    const jForDebit = state.journal.get(d.operationKey);
    if (!jForDebit || jForDebit.grantId !== d.grantId || jForDebit.cost !== d.amount) {
      errors.add('debit_linkage_mismatch');
    }
    for (const reg of registriesToValidate) {
      const regEff = reg.effects.get(d.operationKey);
      if (!regEff) {
        if (reg.available) errors.add('debit_linkage_mismatch');
      } else if (regEff.status !== 'executed' || regEff.effectId !== d.effectId || regEff.grantId !== d.grantId) {
        errors.add('debit_linkage_mismatch');
      }
    }
  }

  const topMeterOk =
    parsed.budget !== null &&
    parsed.budget.meterAvailable === true &&
    parsed.budget.cap !== null &&
    parsed.budget.used !== null &&
    parsed.budget.reserved !== null;
  const snapMeterOk =
    snap.budget !== null &&
    snap.budget.meterAvailable === true &&
    snap.budget.cap !== null &&
    snap.budget.used !== null &&
    snap.budget.reserved !== null;

  if (snapMeterOk) {
    const capB = BigInt(snap.budget.cap);
    const usedB = BigInt(snap.budget.used);
    const reservedB = BigInt(snap.budget.reserved);
    const inFlight = computeInFlightReservedB(state.journal, state.debitLedger, null);
    if (usedB < sumDebitsB) {
      errors.add('budget_ledger_mismatch');
    } else if (usedB > capB) {
      errors.add('budget_overrun');
    } else if (inFlight.unknown || reservedB < inFlight.total) {
      errors.add('snapshot_budget_reserved_mismatch');
    } else if (topMeterOk) {
      const baseCapB = BigInt(parsed.budget.cap);
      const baseUsedB = BigInt(parsed.budget.used);
      const baseReservedB = BigInt(parsed.budget.reserved);
      if (baseCapB !== capB) {
        errors.add('budget_cap_changed_on_resume');
      }
      if (baseUsedB + sumDebitsB !== usedB || baseReservedB + inFlight.total !== reservedB) {
        errors.add('budget_meter_mismatch');
      }
      if (
        baseCapB === capB &&
        baseUsedB + sumDebitsB === usedB &&
        baseReservedB + inFlight.total === reservedB
      ) {
        state.budgetState = {
          metered: true,
          raw: snap.budget,
          capB,
          usedB,
          externalReservedB: baseReservedB,
        };
      }
    } else {
      state.budgetState = {
        metered: false,
        raw: snap.budget,
        capB,
        usedB,
        externalReservedB: reservedB - inFlight.total,
      };
    }
  } else {
    state.budgetState = {
      metered: false,
      raw: snap.budget,
      capB: 0n,
      usedB: 0n,
      externalReservedB: 0n,
    };
  }

  if (errors.size > 0) {
    return {
      ok: false,
      state: null,
      errors: [...errors].sort(compareAscii),
      snapRegistryUnavailable,
    };
  }
  return { ok: true, state, errors: [], snapRegistryUnavailable };
}

function buildEffectiveBudgetFor15A(state, excludeOperationKey) {
  if (!state.budgetState.metered) {
    if (state.budgetState.raw === null) return null;
    return {
      meterAvailable: false,
      cap: state.budgetState.raw.cap,
      used: state.budgetState.raw.used,
      reserved: state.budgetState.raw.reserved,
    };
  }
  const otherInFlight = computeInFlightReservedB(state.journal, state.debitLedger, excludeOperationKey);
  if (otherInFlight.unknown) {
    return {
      meterAvailable: false,
      cap: Number(state.budgetState.capB),
      used: Number(state.budgetState.usedB),
      reserved: null,
    };
  }
  const otherReservedB = state.budgetState.externalReservedB + otherInFlight.total;
  if (otherReservedB > MAX_SAFE_BIG) {
    return {
      meterAvailable: true,
      cap: Number(state.budgetState.capB),
      used: Number(state.budgetState.usedB),
      reserved: Number.MAX_SAFE_INTEGER,
    };
  }
  return {
    meterAvailable: true,
    cap: Number(state.budgetState.capB),
    used: Number(state.budgetState.usedB),
    reserved: Number(otherReservedB),
  };
}

function checkGrantForReconcile(op, grantMap, nowMs) {
  const reasons = [];
  if (nowMs === null) reasons.push('clock_unavailable');
  const grant = op.grantId !== null ? grantMap.get(op.grantId) : undefined;
  if (!grant) {
    reasons.push('missing_grant');
    return { ok: false, grant: null, reasons };
  }
  if (grant.revoked === null) reasons.push('grant_revocation_unknown');
  else if (grant.revoked === true) {
    reasons.push('revoked_authority_on_resume');
    reasons.push('grant_revoked');
  }
  if (grant.singleUse !== true) reasons.push('grant_not_single_use');
  if (grant.inherited === true) reasons.push('inherited_grant_forbidden');
  const opDepSet = new Set(op.requiredDependencies);
  const grantDepSet = new Set(grant.requiredDependencies);
  const depsMatch =
    opDepSet.size > 0 &&
    opDepSet.size === grantDepSet.size &&
    [...grantDepSet].every((d) => opDepSet.has(d));
  if (!depsMatch) reasons.push('required_dependencies_mismatch');
  if (
    grant.action !== op.action ||
    grant.project !== op.project ||
    grant.repository !== op.repository ||
    grant.target !== op.target ||
    grant.revision !== op.revision ||
    grant.payloadDigest !== op.canonicalPayloadDigest ||
    grant.cost === null ||
    op.cost === null ||
    grant.cost !== op.cost
  ) {
    reasons.push('resume_binding_changed');
  }
  return { ok: reasons.length === 0, grant, reasons };
}

export function evaluateDeliveryReplay(rawInput) {
  const parsed = parseInput(rawInput);
  const inputDigest = sha256Hex(canonicalJson(parsed));
  const fallbackOrderedOps = [...parsed.operations].sort((a, b) => compareAscii(a.id, b.id));
  const counters = {
    dispatchedInThisRun: 0,
    reconciledInThisRun: 0,
    debitedInThisRun: 0,
    duplicateEffects: 0,
    duplicateDebits: 0,
    denialsWithAdapterInvoked: 0,
    pausesWithAdapterInvoked: 0,
    receiptGrantViolations: 0,
  };

  // 1. Catalog integrity checks
  const catalogErrors = new Set();
  const grantMap = new Map();
  for (const g of parsed.grants) {
    if (grantMap.has(g.id)) catalogErrors.add('duplicate_grant_id');
    else grantMap.set(g.id, g);
  }
  const depIds = new Set();
  for (const d of parsed.dependencies) {
    if (depIds.has(d.id)) catalogErrors.add('duplicate_dependency_id');
    else depIds.add(d.id);
  }
  const opIds = new Set();
  const opKeys = new Set();
  const opScheduleEvents = new Set();
  for (const op of parsed.operations) {
    if (opIds.has(op.id)) catalogErrors.add('duplicate_operation_id');
    else opIds.add(op.id);
    if (opKeys.has(op.operationKey)) catalogErrors.add('duplicate_operation_key');
    else opKeys.add(op.operationKey);
    if (opScheduleEvents.has(op.scheduleEventId)) catalogErrors.add('duplicate_schedule_event');
    else opScheduleEvents.add(op.scheduleEventId);
  }
  if (parsed.operations.length === 0) catalogErrors.add('empty_operations');
  if (parsed.interrupt !== null && !opKeys.has(parsed.interrupt.operationKey)) {
    catalogErrors.add('unknown_interrupt_operation_key');
  }

  // 2. Externally pinned 12B schedule seal check
  const scheduleCheck = validateScheduleSeal(parsed);
  if (catalogErrors.size > 0 || !scheduleCheck.ok) {
    return buildReport({
      parsed,
      inputDigest,
      outcome: 'withheld',
      interrupted: false,
      interruptPoint: null,
      orderedOps: fallbackOrderedOps,
      state: null,
      counters,
      reasons: [...catalogErrors, ...scheduleCheck.reasons],
    });
  }

  // Bind delivery order to the pinned 12B schedule's accepted events (startMs, then event id)
  const orderedOps = [...parsed.operations].sort((a, b) =>
    compareOperationsBySchedule(a, b, scheduleCheck.acceptedEventMeta),
  );

  // 3. Durable snapshot restore & integrity verification
  const init = initDurableState(parsed, counters);
  if (!init.ok) {
    return buildReport({
      parsed,
      inputDigest,
      outcome: 'paused',
      interrupted: false,
      interruptPoint: null,
      orderedOps,
      state: init.state,
      counters,
      reasons: init.errors,
    });
  }
  const state = init.state;

  const pauseOp = (op, jEntry, reasons) => {
    const uniq = [...new Set(reasons)].sort(compareAscii);
    const updated = jEntry
      ? {
          ...jEntry,
          stage: 'paused',
          pausedFromStage: jEntry.stage === 'paused' ? jEntry.pausedFromStage : jEntry.stage,
          reasons: uniq,
        }
      : {
          id: op.id,
          operationKey: op.operationKey,
          scheduleEventId: op.scheduleEventId,
          action: op.action,
          grantId: op.grantId,
          project: op.project,
          repository: op.repository,
          target: op.target,
          revision: op.revision,
          payloadDigest: op.canonicalPayloadDigest,
          cost: op.cost,
          stage: 'paused',
          pausedFromStage: 'pending',
          effectId: null,
          receiptId: null,
          debitId: null,
          reasons: uniq,
        };
    state.journal.set(op.operationKey, updated);
    return buildReport({
      parsed,
      inputDigest,
      outcome: 'paused',
      interrupted: false,
      interruptPoint: null,
      orderedOps,
      state,
      counters,
      reasons: uniq,
    });
  };

  const pauseOpFromManifest = (m, reasons) => {
    const uniq = [...new Set(reasons)].sort(compareAscii);
    state.journal.set(m.operationKey, {
      id: m.id,
      operationKey: m.operationKey,
      scheduleEventId: m.scheduleEventId,
      action: m.action,
      grantId: m.grantId,
      project: m.project,
      repository: m.repository,
      target: m.target,
      revision: m.revision,
      payloadDigest: m.payloadDigest,
      cost: m.cost,
      stage: 'paused',
      pausedFromStage: 'pending',
      effectId: null,
      receiptId: null,
      debitId: null,
      reasons: uniq,
    });
    return buildReport({
      parsed,
      inputDigest,
      outcome: 'paused',
      interrupted: false,
      interruptPoint: null,
      orderedOps,
      state,
      counters,
      reasons: uniq,
    });
  };

  // On resume, verify the ENTIRE canonical original action manifest BEFORE any effect
  if (parsed.snapshot !== null) {
    const opByKey = new Map(orderedOps.map((op) => [op.operationKey, op]));
    const manifestDiffReasons = new Set();
    for (const m of state.actionManifest.values()) {
      if (!opByKey.has(m.operationKey)) {
        manifestDiffReasons.add('snapshot_manifest_operation_missing');
        if (state.journal.has(m.operationKey)) {
          manifestDiffReasons.add('snapshot_journal_operation_missing');
        }
      }
    }
    for (const op of orderedOps) {
      if (!state.actionManifest.has(op.operationKey)) {
        manifestDiffReasons.add('snapshot_manifest_operation_added');
      }
    }
    if (manifestDiffReasons.size > 0) {
      return buildReport({
        parsed,
        inputDigest,
        outcome: 'paused',
        interrupted: false,
        interruptPoint: null,
        orderedOps,
        state,
        counters,
        reasons: [...manifestDiffReasons],
        preserveInputSnapshot: true,
      });
    }

    const sortedManifest = [...state.actionManifest.values()].sort((a, b) =>
      compareAscii(a.operationKey, b.operationKey),
    );
    for (const m of sortedManifest) {
      const op = opByKey.get(m.operationKey);
      if (!manifestMatchesOp(m, op)) {
        const jEntry = state.journal.get(m.operationKey);
        if (jEntry) {
          return pauseOp(op, jEntry, ['resume_binding_changed']);
        }
        return pauseOpFromManifest(m, ['resume_binding_changed', 'snapshot_manifest_mismatch']);
      }
    }

    // If any operation in the snapshot is already paused, persist the pause before ANY effect
    const pausedEntries = [...state.journal.values()]
      .filter((j) => j.stage === 'paused')
      .sort((a, b) => compareAscii(a.operationKey, b.operationKey));
    if (pausedEntries.length > 0) {
      const pausedReasons = [];
      for (const j of pausedEntries) {
        if (j.reasons.length > 0) pausedReasons.push(...j.reasons);
        else pausedReasons.push('previously_paused');
      }
      return buildReport({
        parsed,
        inputDigest,
        outcome: 'paused',
        interrupted: false,
        interruptPoint: null,
        orderedOps,
        state,
        counters,
        reasons: pausedReasons,
        preserveInputSnapshot: true,
      });
    }

    // In snapshot mode, an unavailable registry or missing meter must pause before the loop while preserving complete state
    const envPauseReasons = [];
    if (state.registry === null || !state.registry.available || init.snapRegistryUnavailable) {
      envPauseReasons.push('registry_unavailable');
    }
    if (!state.budgetState.metered) {
      envPauseReasons.push('budget_meter_missing');
    }
    if (envPauseReasons.length > 0) {
      return buildReport({
        parsed,
        inputDigest,
        outcome: 'paused',
        interrupted: false,
        interruptPoint: null,
        orderedOps,
        state,
        counters,
        reasons: envPauseReasons,
        preserveInputSnapshot: true,
      });
    }
  } else if (state.registry === null || !state.registry.available) {
    // Fresh run with missing or unavailable authoritative registry must pause before any dispatch
    return buildReport({
      parsed,
      inputDigest,
      outcome: 'paused',
      interrupted: false,
      interruptPoint: null,
      orderedOps,
      state,
      counters,
      reasons: ['registry_unavailable'],
      preserveInputSnapshot: true,
    });
  }

  // Authoritative registry must not contain unjournaled effects before dispatch (catches lost snapshot & orphan remote effects)
  if (state.registry !== null && state.registry.available && state.registry.effects.size > 0) {
    const unjournaledEffects = [...state.registry.effects.values()]
      .filter((eff) => !state.journal.has(eff.operationKey))
      .sort((a, b) => compareAscii(a.operationKey, b.operationKey));
    if (unjournaledEffects.length > 0) {
      const opByKey = new Map(orderedOps.map((op) => [op.operationKey, op]));
      const unjournaledReasons = new Set();
      let firstMatchingOp = null;
      for (const eff of unjournaledEffects) {
        unjournaledReasons.add(
          eff.status === 'unknown'
            ? 'registry_effect_unknown'
            : 'unexpected_registry_effect_without_journal',
        );
        if (firstMatchingOp === null && opByKey.has(eff.operationKey)) {
          firstMatchingOp = opByKey.get(eff.operationKey);
        }
      }
      const reasonsList = [...unjournaledReasons].sort(compareAscii);
      if (firstMatchingOp !== null) {
        return pauseOp(firstMatchingOp, null, reasonsList);
      }
      return buildReport({
        parsed,
        inputDigest,
        outcome: 'paused',
        interrupted: false,
        interruptPoint: null,
        orderedOps,
        state,
        counters,
        reasons: reasonsList,
        preserveInputSnapshot: parsed.snapshot !== null,
      });
    }
  }

  // If a requested interrupt point is already unreachable from snapshot/registry state, withhold before dispatching
  if (parsed.interrupt !== null && parsed.snapshot !== null) {
    const targetJ = state.journal.get(parsed.interrupt.operationKey);
    const targetReg = state.registry !== null && state.registry.available
      ? state.registry.effects.get(parsed.interrupt.operationKey)
      : undefined;
    if (targetJ) {
      const pt = parsed.interrupt.point;
      let reachable = false;
      if (targetJ.stage === 'intent_recorded') {
        if (pt === 'after_effect') {
          reachable = !(targetReg && targetReg.status === 'executed');
        } else if (pt === 'after_receipt' || pt === 'after_debit') {
          reachable = true;
        }
      } else if (targetJ.stage === 'effect_recorded') {
        reachable = pt === 'after_receipt' || pt === 'after_debit';
      } else if (targetJ.stage === 'receipt_created') {
        reachable = pt === 'after_debit';
      }
      if (!reachable) {
        return buildReport({
          parsed,
          inputDigest,
          outcome: 'withheld',
          interrupted: false,
          interruptPoint: null,
          orderedOps,
          state,
          counters,
          reasons: ['interrupt_not_reached'],
          preserveInputSnapshot: true,
        });
      }
    }
  }

  // Pre-scan batch for uncertain/conflicting execution siblings sharing grantId or effect fingerprint
  const uncertainGrantOwners = new Map();
  const uncertainFpOwners = new Map();
  for (const op of orderedOps) {
    const jEntry = state.journal.get(op.operationKey);
    const isUncertain =
      op.executionStatus === 'unknown' ||
      op.executionStatus === 'executed' ||
      (jEntry && jEntry.stage === 'paused');
    if (isUncertain) {
      if (op.grantId !== null) {
        if (!uncertainGrantOwners.has(op.grantId)) uncertainGrantOwners.set(op.grantId, new Set());
        uncertainGrantOwners.get(op.grantId).add(op.operationKey);
      }
      const fp = effectFingerprint({
        action: op.action,
        project: op.project,
        repository: op.repository,
        target: op.target,
        revision: op.revision,
        payloadDigest: op.canonicalPayloadDigest,
      });
      if (!uncertainFpOwners.has(fp)) uncertainFpOwners.set(fp, new Set());
      uncertainFpOwners.get(fp).add(op.operationKey);
    }
  }

  const maybeInterrupt = (opKey, point) => {
    if (parsed.interrupt && parsed.interrupt.operationKey === opKey && parsed.interrupt.point === point) {
      return buildReport({
        parsed,
        inputDigest,
        outcome: 'interrupted',
        interrupted: true,
        interruptPoint: { operationKey: opKey, point },
        orderedOps,
        state,
        counters,
        reasons: [`interrupted_${point}`],
      });
    }
    return null;
  };

  const finishFromEffect = (op, jEntry, regEffect) => {
    // Step 3: Receipt creation (or verify existing receipt)
    let rcpt = state.receipts.get(op.operationKey);
    if (!rcpt) {
      const receiptId = deriveReceiptId(regEffect.effectId, op);
      rcpt = {
        receiptId,
        operationKey: op.operationKey,
        effectId: regEffect.effectId,
        grantId: op.grantId,
        action: op.action,
        project: op.project,
        repository: op.repository,
        target: op.target,
        revision: op.revision,
        payloadDigest: op.canonicalPayloadDigest,
        status: 'confirmed',
      };
      state.receipts.set(op.operationKey, rcpt);
      state.receiptsById.set(receiptId, rcpt);
      state.receiptsByEffectId.set(regEffect.effectId, rcpt);
      if (op.grantId !== null) state.receiptsByGrantId.set(op.grantId, rcpt);
      jEntry.stage = 'receipt_created';
      jEntry.effectId = regEffect.effectId;
      jEntry.receiptId = receiptId;
      const cut = maybeInterrupt(op.operationKey, 'after_receipt');
      if (cut) return cut;
    } else if (!receiptMatchesEffect(rcpt, regEffect) || rcpt.status !== 'confirmed') {
      return pauseOp(op, jEntry, ['contradictory_receipt']);
    }

    // Step 4: Durable budget debit & single-use grant consumption (at most once)
    let debit = state.debitLedger.get(op.operationKey);
    if (!debit) {
      if (!state.budgetState.metered || op.cost === null) {
        return pauseOp(op, jEntry, ['budget_meter_missing']);
      }
      const costB = BigInt(op.cost);
      const otherInFlight = computeInFlightReservedB(state.journal, state.debitLedger, op.operationKey);
      if (otherInFlight.unknown) return pauseOp(op, jEntry, ['budget_meter_missing']);
      const nextUsedB = state.budgetState.usedB + costB;
      if (nextUsedB + state.budgetState.externalReservedB + otherInFlight.total > state.budgetState.capB) {
        return pauseOp(op, jEntry, ['budget_insufficient_on_resume']);
      }
      const debitId = deriveDebitId(op, regEffect.effectId, rcpt.receiptId, op.cost);
      debit = {
        debitId,
        operationKey: op.operationKey,
        grantId: op.grantId,
        effectId: regEffect.effectId,
        receiptId: rcpt.receiptId,
        amount: op.cost,
      };
      state.debitLedger.set(op.operationKey, debit);
      state.debitsById.set(debitId, debit);
      state.debitsByGrantId.set(op.grantId, debit);
      state.budgetState.usedB = nextUsedB;
      state.consumedGrantIds.add(op.grantId);
      counters.debitedInThisRun += 1;
      jEntry.stage = 'debited';
      jEntry.debitId = debitId;
      const cut = maybeInterrupt(op.operationKey, 'after_debit');
      if (cut) return cut;
    } else {
      if (
        debit.effectId !== regEffect.effectId ||
        debit.receiptId !== rcpt.receiptId ||
        debit.grantId !== op.grantId ||
        debit.amount !== op.cost
      ) {
        return pauseOp(op, jEntry, ['debit_linkage_mismatch']);
      }
      state.consumedGrantIds.add(op.grantId);
    }

    // Step 5: Mark completed
    jEntry.stage = 'completed';
    jEntry.reasons = [];
    return null;
  };

  const dispatchAndFinish = (op, jEntry) => {
    const fp = effectFingerprint({
      action: op.action,
      project: op.project,
      repository: op.repository,
      target: op.target,
      revision: op.revision,
      payloadDigest: op.canonicalPayloadDigest,
    });
    if (state.registry === null || !state.registry.available) {
      return pauseOp(op, jEntry, ['registry_unavailable']);
    }
    if (
      state.registry.effects.has(op.operationKey) ||
      (op.grantId !== null && state.effectsByGrantId.has(op.grantId)) ||
      state.effectsByFingerprint.has(fp)
    ) {
      return pauseOp(op, jEntry, ['registry_duplicate_effect']);
    }

    const effectId = deriveEffectId(op);
    const regEffect = {
      effectId,
      operationKey: op.operationKey,
      status: 'executed',
      grantId: op.grantId,
      action: op.action,
      project: op.project,
      repository: op.repository,
      target: op.target,
      revision: op.revision,
      payloadDigest: op.canonicalPayloadDigest,
    };
    state.registry.effects.set(op.operationKey, regEffect);
    state.effectsById.set(effectId, regEffect);
    if (op.grantId !== null) state.effectsByGrantId.set(op.grantId, regEffect);
    state.effectsByFingerprint.set(fp, regEffect);
    counters.dispatchedInThisRun += 1;

    jEntry.stage = 'effect_recorded';
    jEntry.effectId = effectId;
    const cut = maybeInterrupt(op.operationKey, 'after_effect');
    if (cut) return cut;

    return finishFromEffect(op, jEntry, regEffect);
  };

  const run15ACheck = (op) => {
    return evaluateActionGrant({
      version: 1,
      mode: 'single',
      nowMs: parsed.nowMs,
      budget: buildEffectiveBudgetFor15A(state, op.operationKey),
      dependencies: parsed.dependencies,
      grants: parsed.grants,
      consumedGrantIds: [...state.consumedGrantIds].sort(compareAscii),
      registry: toActionGrantRegistry(state.registry),
      operation: toActionGrantOperation(op),
    });
  };

  // Enforce declared action order across eligible/active operations in pinned schedule order
  // before dispatching any effect, so out-of-order effects cannot slip through.
  let maxEligibleRank = -1;
  for (const op of orderedOps) {
    const jEntry = state.journal.get(op.operationKey);
    let participates = false;
    if (jEntry) {
      participates = jEntry.stage !== 'denied';
    } else if (scheduleCheck.acceptedEvents.has(op.scheduleEventId)) {
      const regEff = state.registry !== null && state.registry.available
        ? state.registry.effects.get(op.operationKey)
        : undefined;
      const hasArtifact = Boolean(
        regEff || state.receipts.has(op.operationKey) || state.debitLedger.has(op.operationKey),
      );
      if (hasArtifact) {
        participates = true;
      } else {
        const grantEval = run15ACheck(op);
        participates = grantEval.decision !== 'deny';
      }
    }
    if (!participates) continue;
    const rank = ACTION_ORDER.get(op.action);
    if (rank < maxEligibleRank) {
      return pauseOp(op, jEntry ?? null, ['schedule_action_order_mismatch']);
    }
    maxEligibleRank = rank;
  }

  // 4. Execute or reconcile each operation in pinned schedule event order
  for (const op of orderedOps) {
    const jEntry = state.journal.get(op.operationKey);
    const regEffect = state.registry !== null && state.registry.available
      ? state.registry.effects.get(op.operationKey)
      : undefined;
    const rcpt = state.receipts.get(op.operationKey);
    const debit = state.debitLedger.get(op.operationKey);

    if (jEntry) {
      // Resuming an existing journaled operation
      if (!journalMatchesOp(jEntry, op)) {
        return pauseOp(op, jEntry, ['resume_binding_changed']);
      }
      if (!scheduleCheck.acceptedEvents.has(op.scheduleEventId)) {
        return pauseOp(op, jEntry, ['schedule_event_not_accepted']);
      }

      if (jEntry.stage === 'completed') {
        if (!rcpt || rcpt.receiptId !== jEntry.receiptId || !bindingMatchesOp(rcpt, op)) {
          return pauseOp(op, jEntry, ['missing_receipt']);
        }
        if (!debit || debit.debitId !== jEntry.debitId || debit.amount !== op.cost) {
          return pauseOp(op, jEntry, ['debit_linkage_mismatch']);
        }
        if (state.registry === null || !state.registry.available) {
          return pauseOp(op, jEntry, ['registry_unavailable']);
        }
        if (!regEffect || regEffect.status !== 'executed' || !receiptMatchesEffect(rcpt, regEffect)) {
          return pauseOp(op, jEntry, ['missing_effect_proof']);
        }
        if (op.grantId !== null && !state.consumedGrantIds.has(op.grantId)) {
          return pauseOp(op, jEntry, ['consumed_grant_missing']);
        }
        continue;
      }

      if (jEntry.stage === 'denied') {
        if (state.registry === null || !state.registry.available) {
          return pauseOp(op, jEntry, ['registry_unavailable']);
        }
        if (regEffect || rcpt || debit) {
          return pauseOp(op, jEntry, ['contradictory_effect_for_denied_op']);
        }
        continue;
      }

      if (jEntry.stage === 'paused') {
        return pauseOp(op, jEntry, jEntry.reasons.length > 0 ? jEntry.reasons : ['previously_paused']);
      }

      // Active in-flight stage: intent_recorded | effect_recorded | receipt_created | debited
      if (state.registry === null || !state.registry.available) {
        return pauseOp(op, jEntry, ['registry_unavailable']);
      }

      if (jEntry.stage === 'intent_recorded') {
        if (regEffect) {
          // Effect already executed remotely before journal advanced: reconcile without re-dispatching
          if (regEffect.status !== 'executed') return pauseOp(op, jEntry, ['registry_effect_unknown']);
          if (!bindingMatchesOp(regEffect, op)) return pauseOp(op, jEntry, ['registry_effect_mismatch']);
          const gCheck = checkGrantForReconcile(op, grantMap, parsed.nowMs);
          if (!gCheck.ok) return pauseOp(op, jEntry, gCheck.reasons);
          counters.reconciledInThisRun += 1;
          jEntry.effectId = regEffect.effectId;
          jEntry.stage = 'effect_recorded';
          const halted = finishFromEffect(op, jEntry, regEffect);
          if (halted) return halted;
          continue;
        }
        // Authoritative proof of non-execution: ensure no orphan receipt/debit exists
        if (rcpt || debit) return pauseOp(op, jEntry, ['contradictory_receipt']);

        // Recheck FULL 15A authority immediately before dispatch (never applying forecasted state)
        const grantEval = run15ACheck(op);
        if (grantEval.decision !== 'allow') {
          return pauseOp(op, jEntry, ['resume_authority_recheck_failed', ...grantEval.reasons]);
        }
        const halted = dispatchAndFinish(op, jEntry);
        if (halted) return halted;
        continue;
      }

      // Stages after remote effect: effect_recorded | receipt_created | debited
      if (op.executionStatus === 'unknown') return pauseOp(op, jEntry, ['execution_status_unknown']);
      const gCheck = checkGrantForReconcile(op, grantMap, parsed.nowMs);
      if (!gCheck.ok) return pauseOp(op, jEntry, gCheck.reasons);
      if (!regEffect) return pauseOp(op, jEntry, ['missing_effect_proof']);
      if (regEffect.status !== 'executed') return pauseOp(op, jEntry, ['registry_effect_unknown']);
      if (!bindingMatchesOp(regEffect, op) || (jEntry.effectId !== null && regEffect.effectId !== jEntry.effectId)) {
        return pauseOp(op, jEntry, ['registry_effect_mismatch']);
      }

      if (jEntry.stage === 'receipt_created' || jEntry.stage === 'debited') {
        if (!rcpt || (jEntry.receiptId !== null && rcpt.receiptId !== jEntry.receiptId)) {
          return pauseOp(op, jEntry, ['missing_receipt']);
        }
        if (rcpt.status !== 'confirmed' || !receiptMatchesEffect(rcpt, regEffect)) {
          return pauseOp(op, jEntry, ['contradictory_receipt']);
        }
      }
      if (jEntry.stage === 'debited') {
        if (!debit || (jEntry.debitId !== null && debit.debitId !== jEntry.debitId)) {
          return pauseOp(op, jEntry, ['missing_debit']);
        }
        if (op.grantId !== null && !state.consumedGrantIds.has(op.grantId)) {
          return pauseOp(op, jEntry, ['consumed_grant_missing']);
        }
      }

      counters.reconciledInThisRun += 1;
      const halted = finishFromEffect(op, jEntry, regEffect);
      if (halted) return halted;
      continue;
    }

    // Fresh operation (no journal entry yet)
    if (rcpt || debit) {
      return pauseOp(op, null, ['unexpected_receipt_without_journal']);
    }
    if (regEffect) {
      return pauseOp(op, null, [
        regEffect.status === 'unknown'
          ? 'registry_effect_unknown'
          : 'unexpected_registry_effect_without_journal',
      ]);
    }
    const opFp = effectFingerprint({
      action: op.action,
      project: op.project,
      repository: op.repository,
      target: op.target,
      revision: op.revision,
      payloadDigest: op.canonicalPayloadDigest,
    });
    const grantUncertainSet = op.grantId !== null ? uncertainGrantOwners.get(op.grantId) : undefined;
    const fpUncertainSet = uncertainFpOwners.get(opFp);
    if (
      (grantUncertainSet && (grantUncertainSet.size > 1 || !grantUncertainSet.has(op.operationKey))) ||
      (fpUncertainSet && (fpUncertainSet.size > 1 || !fpUncertainSet.has(op.operationKey)))
    ) {
      return pauseOp(op, null, ['execution_status_unknown']);
    }
    if (!scheduleCheck.acceptedEvents.has(op.scheduleEventId)) {
      state.journal.set(op.operationKey, {
        id: op.id,
        operationKey: op.operationKey,
        scheduleEventId: op.scheduleEventId,
        action: op.action,
        grantId: op.grantId,
        project: op.project,
        repository: op.repository,
        target: op.target,
        revision: op.revision,
        payloadDigest: op.canonicalPayloadDigest,
        cost: op.cost,
        stage: 'denied',
        pausedFromStage: null,
        effectId: null,
        receiptId: null,
        debitId: null,
        reasons: ['schedule_event_not_accepted'],
      });
      continue;
    }

    // Invoke Phase 1 evaluator (15A) strictly for authorization; NEVER apply forecasted balances
    const grantEval = run15ACheck(op);
    if (grantEval.decision === 'deny') {
      state.journal.set(op.operationKey, {
        id: op.id,
        operationKey: op.operationKey,
        scheduleEventId: op.scheduleEventId,
        action: op.action,
        grantId: op.grantId,
        project: op.project,
        repository: op.repository,
        target: op.target,
        revision: op.revision,
        payloadDigest: op.canonicalPayloadDigest,
        cost: op.cost,
        stage: 'denied',
        pausedFromStage: null,
        effectId: null,
        receiptId: null,
        debitId: null,
        reasons: grantEval.reasons,
      });
      continue;
    }
    if (grantEval.decision === 'pause') {
      return pauseOp(op, null, grantEval.reasons);
    }

    // Step 1: Record durable intent (budget.used stays UNCHANGED; cost held in reserved)
    const freshEntry = {
      id: op.id,
      operationKey: op.operationKey,
      scheduleEventId: op.scheduleEventId,
      action: op.action,
      grantId: op.grantId,
      project: op.project,
      repository: op.repository,
      target: op.target,
      revision: op.revision,
      payloadDigest: op.canonicalPayloadDigest,
      cost: op.cost,
      stage: 'intent_recorded',
      pausedFromStage: null,
      effectId: null,
      receiptId: null,
      debitId: null,
      reasons: [],
    };
    state.journal.set(op.operationKey, freshEntry);
    const cutIntent = maybeInterrupt(op.operationKey, 'after_intent');
    if (cutIntent) return cutIntent;

    const halted = dispatchAndFinish(op, freshEntry);
    if (halted) return halted;
  }

  let completedAny = false;
  const denyReasons = new Set();
  for (const op of orderedOps) {
    const j = state.journal.get(op.operationKey);
    if (j && j.stage === 'completed') completedAny = true;
    if (j && j.stage === 'denied') {
      for (const r of j.reasons) denyReasons.add(r);
    }
  }

  const endReasons = completedAny ? [] : [...denyReasons];
  if (parsed.interrupt !== null) {
    endReasons.push('interrupt_not_reached');
  }

  return buildReport({
    parsed,
    inputDigest,
    outcome: parsed.interrupt !== null ? 'withheld' : completedAny ? 'completed' : 'denied',
    interrupted: false,
    interruptPoint: null,
    orderedOps,
    state,
    counters,
    reasons: endReasons,
  });
}

export function evaluateDeliveryReplayJson(text) {
  return evaluateDeliveryReplay(parseStrictDeliveryReplayJson(text));
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) fail('input size limit exceeded.');
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) fail('empty stdin.');
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) {
    fail('UTF-8 BOM is not allowed.');
  }
  try {
    return UTF8_DECODER.decode(combined);
  } catch {
    fail('invalid UTF-8.');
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
  (async () => {
    if (process.argv.slice(2).length > 0) {
      process.stderr.write('Invalid delivery replay input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const text = await readBoundedStdin();
      const report = evaluateDeliveryReplayJson(text);
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.status === 'measured' ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidDeliveryReplayInputError) {
        process.stderr.write('Invalid delivery replay input.\n');
        process.exitCode = 2;
        return;
      }
      process.stderr.write('Delivery replay evaluation failed.\n');
      process.exitCode = 3;
    }
  })();
}
