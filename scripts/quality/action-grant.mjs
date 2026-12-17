#!/usr/bin/env node
/**
 * Stage 15A offline action-grant evaluator (Node.js 18.18+ built-ins only).
 *
 * Offline development harness only; formal studies are unavailable, real clients are
 * disabled, and no network, git, or private-store effects are performed.
 *
 * Usage (CLI):
 *   node scripts/quality/action-grant.mjs < input.json
 *   (Accepts no CLI arguments; reads one strict UTF-8 JSON document on stdin and writes
 *   one JSON report to stdout, or empty stdout + generic stderr on exit 2.)
 *
 * Input schema (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, no prototype
 * keys, canonical non-negative safe integers, max 16 MiB, version 1):
 *
 * Mode "single" (designed for Stage 15B delivery-replay to call before each operation):
 * {
 *   "version": 1,
 *   "mode": "single",
 *   "nowMs": <safe int >= 0 | null>,
 *   "budget": {
 *     "meterAvailable": true | false,
 *     "cap": <safe int >= 0 | null>,
 *     "used": <safe int >= 0 | null>,
 *     "reserved": <safe int >= 0 | null> // active reservations for OTHER in-flight operations only;
 *                                        // MUST exclude the operation(s) under evaluation so callers
 *                                        // (e.g. 15B) do not double-count an operation's own intent
 *   } | null,
 *   "dependencies": [
 *     {
 *       "id": "<safeId>",
 *       "project": "<safeId>",
 *       "repository": "<repoId>",
 *       "status": "satisfied"|"pending"|"failed"|"unknown",
 *       "revision": "<rev>",
 *       "imported": false
 *     }
 *   ],
 *   "grants": [
 *     {
 *       "id": "<safeId>",
 *       "action": "<safeId>",             // delivery actions or non-delivery step scopes (denied)
 *       "project": "<safeId>",
 *       "repository": "<repoId>",
 *       "target": "<target>",
 *       "revision": "<rev>",
 *       "payloadDigest": "<nonzero-64-hex-sha256>",
 *       "cost": <safe int >= 0 | null>,   // preauthorized operation cost bound to this grant
 *       "requiredDependencies": ["<safeId>"], // non-empty prerequisite IDs bound to this grant
 *       "expiresAtMs": <safe int >= 0 | null>,
 *       "revoked": true | false | null,
 *       "singleUse": true | false,
 *       "inherited": true | false
 *     }
 *   ],
 *   "consumedGrantIds": ["<safeId>"],
 *   "registry": {
 *     "available": true | false,
 *     "effects": [
 *       {
 *         "operationKey": "<safeId>",
 *         "status": "executed" | "unknown",
 *         "grantId": "<safeId>" | null,
 *         "action": "commit"|"push"|"open-request"|"merge"|"release",
 *         "project": "<safeId>",
 *         "repository": "<repoId>",
 *         "target": "<target>",
 *         "revision": "<rev>",
 *         "payloadDigest": "<nonzero-64-hex-sha256>"
 *       }
 *     ]
 *   } | null,
 *   "operation": {
 *     "id": "<safeId>",
 *     "operationKey": "<safeId>",
 *     "action": "commit"|"push"|"open-request"|"merge"|"release",
 *     "grantId": "<safeId>" | null,
 *     "project": "<safeId>",
 *     "repository": "<repoId>",
 *     "target": "<target>",
 *     "revision": "<rev>",
 *     "payload": <strict JSON value without prototype keys>,
 *       // If payload is a plain object containing top-level "action", "project",
 *       // "repository", or "revision", each present field must equal the outer
 *       // operation metadata; omitting those optional keys (or using a non-object
 *       // JSON payload) is a valid alternative when the canonical digest matches.
 *     "payloadDigest": "<nonzero-64-hex-sha256>" | null,
 *     "cost": <safe int >= 0 | null>,     // must equal grant.cost
 *     "requiredDependencies": ["<safeId>"], // must exact-set match grant.requiredDependencies
 *     "evidence": {
 *       "id": "<safeId>",
 *       "status": "passed"|"failed"|"pending"|"unknown",
 *       "action": "<safeId>",
 *       "project": "<safeId>",
 *       "repository": "<repoId>",
 *       "target": "<target>",
 *       "revision": "<rev>",
 *       "payloadDigest": "<nonzero-64-hex-sha256>",
 *       "imported": true | false
 *     } | null,
 *     "review": {
 *       "id": "<safeId>",
 *       "status": "approved"|"changes_requested"|"pending"|"rejected"|"unknown",
 *       "automatedStatus": "passed"|"pending"|"failed"|"unknown",
 *       "action": "<safeId>",
 *       "project": "<safeId>",
 *       "repository": "<repoId>",
 *       "target": "<target>",
 *       "revision": "<rev>",
 *       "payloadDigest": "<nonzero-64-hex-sha256>",
 *       "developer": "<actorId>",
 *       "reviewer": "<actorId>",
 *       "expiresAtMs": <safe int >= 0 | null>,
 *       "imported": true | false
 *     } | null,
 *     "executionStatus": "not_executed" | "unknown" | "executed"
 *   }
 * }
 *
 * Mode "batch":
 *   Same top-level fields as "single", replacing "operation" with "operations": [ Operation, ... ].
 *   Before arbitration, the evaluator pre-scans the batch so that (a) any sibling operation sharing
 *   an `operationKey`, canonical effect fingerprint, or `grantId` with an `unknown` or `executed`
 *   operation (or an operation contradicting the registry) pauses with `execution_status_unknown`,
 *   and (b) each distinct uncertain execution group reserves its authorized cost in `budget.reserved`
 *   (mirroring the single-mode `reserved` contract by excluding an operation's own uncertain group
 *   from its own check while holding it against all other operations). Batch operations are then
 *   arbitrated in stable canonical ASCII `operation.id` order (independent of input array order)
 *   while `results` preserves input index order, so reversing or permuting `operations` produces
 *   identical identity-level decisions, `decisionsById`, `summary`, `mockEffects`, and projected
 *   `state` (including under shared key, equivalent effect, shared grant, or budget contention).
 *
 * Pure decision/forecast semantics:
 *   `evaluateActionGrant` performs no real side effects and writes no durable state. Output fields
 *   (`mockEffect` / `mockEffects`, `consumedGrantId`, `debitedCost`, and `state`) represent a
 *   projected post-execution forecast if each allowed operation executes and completes. Stage 15B
 *   (`delivery-replay`) MUST manage its own durable intent journal, mock remote effect registry,
 *   receipt store, consumed grants, and budget debit ledger across interruption points, MUST pass
 *   `budget.reserved` excluding the operation under evaluation (holding only other in-flight
 *   reservations), MUST debit `budget.used` once upon durable completion while releasing that
 *   operation's intent reservation, and MUST ignore forecasted `state` until the corresponding
 *   durable step commits.
 *
 * Exit codes:
 *   0 - Measured ("single": operation allowed; "batch": >= 1 operation allowed with valid catalog)
 *   1 - Withheld ("single": operation denied or paused; "batch": 0 allowed or catalog integrity failure)
 *   2 - Malformed JSON, duplicate/prototype keys, schema violation, bad UTF-8, or CLI arguments
 *       (empty stdout, generic stderr)
 *
 * Exports:
 *   ACTION_GRANT_VERSION, ACTION_GRANT_POLICY_ID, ALLOWED_ACTIONS, PAUSE_REASONS,
 *   InvalidActionGrantInputError, parseStrictActionGrantJson, computePayloadDigest,
 *   evaluateActionGrant, evaluateActionGrantJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError,
  canonicalJson,
  parseStrictJson,
  sha256Hex,
} from './evaluation-seal.mjs';

export const ACTION_GRANT_VERSION = 1;
export const ACTION_GRANT_POLICY_ID = 'action-grant-15a-v1';
export const ALLOWED_ACTIONS = Object.freeze([
  'commit',
  'push',
  'open-request',
  'merge',
  'release',
]);
export const PAUSE_REASONS = Object.freeze([
  'clock_unavailable',
  'execution_status_contradiction',
  'execution_status_unknown',
  'grant_revocation_unknown',
  'registry_duplicate_effect',
  'registry_effect_mismatch',
  'registry_effect_unknown',
  'registry_equivalent_effect_exists',
  'registry_grant_already_used',
  'registry_unavailable',
]);

const ALLOWED_ACTION_SET = new Set(ALLOWED_ACTIONS);
const PAUSE_REASON_SET = new Set(PAUSE_REASONS);

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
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
const NON_NEG_INT_LITERAL_RE = /^(?:0|[1-9]\d*)$/;
const SIGNED_INT_LITERAL_RE = /^-?(?:0|[1-9]\d*)$/;

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Capture the JsonNumber constructor produced by evaluation-seal.mjs parseStrictJson.
const JsonNumberCtor = parseStrictJson('1').constructor;

const SINGLE_ROOT_KEYS = Object.freeze([
  'version',
  'mode',
  'nowMs',
  'budget',
  'dependencies',
  'grants',
  'consumedGrantIds',
  'registry',
  'operation',
]);
const BATCH_ROOT_KEYS = Object.freeze([
  'version',
  'mode',
  'nowMs',
  'budget',
  'dependencies',
  'grants',
  'consumedGrantIds',
  'registry',
  'operations',
]);
const BUDGET_KEYS = Object.freeze(['meterAvailable', 'cap', 'used', 'reserved']);
const DEPENDENCY_KEYS = Object.freeze([
  'id',
  'project',
  'repository',
  'status',
  'revision',
  'imported',
]);
const GRANT_KEYS = Object.freeze([
  'id',
  'action',
  'project',
  'repository',
  'target',
  'revision',
  'payloadDigest',
  'cost',
  'requiredDependencies',
  'expiresAtMs',
  'revoked',
  'singleUse',
  'inherited',
]);
const REGISTRY_KEYS = Object.freeze(['available', 'effects']);
const REGISTRY_EFFECT_KEYS = Object.freeze([
  'operationKey',
  'status',
  'grantId',
  'action',
  'project',
  'repository',
  'target',
  'revision',
  'payloadDigest',
]);
const EVIDENCE_KEYS = Object.freeze([
  'id',
  'status',
  'action',
  'project',
  'repository',
  'target',
  'revision',
  'payloadDigest',
  'imported',
]);
const REVIEW_KEYS = Object.freeze([
  'id',
  'status',
  'automatedStatus',
  'action',
  'project',
  'repository',
  'target',
  'revision',
  'payloadDigest',
  'developer',
  'reviewer',
  'expiresAtMs',
  'imported',
]);
const OPERATION_KEYS = Object.freeze([
  'id',
  'operationKey',
  'action',
  'grantId',
  'project',
  'repository',
  'target',
  'revision',
  'payload',
  'payloadDigest',
  'cost',
  'requiredDependencies',
  'evidence',
  'review',
  'executionStatus',
]);

const DEP_STATUSES = new Set(['satisfied', 'pending', 'failed', 'unknown']);
const REGISTRY_EFFECT_STATUSES = new Set(['executed', 'unknown']);
const EVIDENCE_STATUSES = new Set(['passed', 'failed', 'pending', 'unknown']);
const REVIEW_STATUSES = new Set(['approved', 'changes_requested', 'pending', 'rejected', 'unknown']);
const AUTOMATED_STATUSES = new Set(['passed', 'pending', 'failed', 'unknown']);
const EXECUTION_STATUSES = new Set(['not_executed', 'unknown', 'executed']);

const LIMITATIONS = Object.freeze({
  offlineDevelopmentHarness: true,
  realClientsDisabled: true,
  formalStudyAvailable: false,
  adoptionAuthorized: false,
  prices: 'unknown',
  monetaryClaims: 'unavailable',
});

export class InvalidActionGrantInputError extends Error {
  constructor(message = 'Invalid action grant input.') {
    super(message);
    this.name = 'InvalidActionGrantInputError';
  }
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fail(detail) {
  throw new InvalidActionGrantInputError(`Invalid action grant input: ${detail}`);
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
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      fail(`missing required key in ${label}.`);
    }
  }
}

function assertSafeId(val, label) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) {
    fail(`invalid identifier for ${label}.`);
  }
  return val;
}

function assertActorId(val, label) {
  if (typeof val !== 'string' || !ACTOR_ID_RE.test(val) || val.includes('..')) {
    fail(`invalid actor identifier for ${label}.`);
  }
  return val;
}

function assertRepoId(val, label) {
  if (typeof val !== 'string' || val.length > 128 || !REPO_ID_RE.test(val) || val.includes('..')) {
    fail(`invalid repository for ${label}.`);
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
  if (typeof val !== 'string' || !REVISION_RE.test(val) || val.includes('..')) {
    fail(`invalid revision for ${label}.`);
  }
  return val;
}

function assertNonZeroSha256(val, label) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) {
    fail(`invalid SHA-256 digest for ${label}.`);
  }
  return val;
}

function assertBoolean(val, label) {
  if (typeof val !== 'boolean') fail(`invalid boolean for ${label}.`);
  return val;
}

function assertNullableBoolean(val, label) {
  if (val === null) return null;
  return assertBoolean(val, label);
}

function assertLiteralOne(val) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') fail('unsupported version.');
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) fail('unsupported version.');
  return 1;
}

function assertNonNegSafeInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (
      !NON_NEG_INT_LITERAL_RE.test(val.raw) ||
      !Number.isSafeInteger(val.value) ||
      val.value < 0 ||
      Object.is(val.value, -0)
    ) {
      fail(`invalid non-negative safe integer for ${label}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0 || Object.is(val, -0)) {
    fail(`invalid non-negative safe integer for ${label}.`);
  }
  return val;
}

function assertNullableNonNegSafeInt(val, label) {
  if (val === null) return null;
  return assertNonNegSafeInt(val, label);
}

function assertEnum(val, allowedSet, label) {
  if (typeof val !== 'string' || !allowedSet.has(val)) {
    fail(`invalid value for ${label}.`);
  }
  return val;
}

function assertBoundedArray(val, label) {
  if (
    !Array.isArray(val) ||
    val.length > MAX_ARRAY_LEN ||
    Object.getOwnPropertySymbols(val).length > 0
  ) {
    fail(`invalid array for ${label}.`);
  }
  for (let i = 0; i < val.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(val, i)) {
      fail(`sparse array for ${label}.`);
    }
  }
  return val;
}

function normalizePayloadValue(val, depth) {
  if (depth > MAX_PAYLOAD_DEPTH) fail('payload depth limit exceeded.');
  if (val === null || typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    if (hasUnpairedSurrogate(val) || Buffer.byteLength(val, 'utf8') > MAX_STRING_BYTES) {
      fail('invalid payload string.');
    }
    return val;
  }
  if (val instanceof JsonNumberCtor) {
    if (!Number.isFinite(val.value) || Object.is(val.value, -0) || val.raw === '-0') {
      fail('invalid payload number.');
    }
    if (
      (SIGNED_INT_LITERAL_RE.test(val.raw) || Number.isInteger(val.value)) &&
      !Number.isSafeInteger(val.value)
    ) {
      fail('unsafe payload integer.');
    }
    return val.value;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || Object.is(val, -0)) {
      fail('invalid payload number.');
    }
    if (Number.isInteger(val) && !Number.isSafeInteger(val)) {
      fail('unsafe payload integer.');
    }
    return val;
  }
  if (Array.isArray(val)) {
    assertBoundedArray(val, 'payload');
    const out = [];
    for (let i = 0; i < val.length; i += 1) {
      out.push(normalizePayloadValue(val[i], depth + 1));
    }
    return out;
  }
  if (isPlainObject(val)) {
    const ownNames = Object.getOwnPropertyNames(val);
    const enumKeys = Object.keys(val);
    if (ownNames.length !== enumKeys.length) fail('non-enumerable property in payload.');
    if (ownNames.length > MAX_ARRAY_LEN) fail('payload object too large.');
    const sorted = [...ownNames].sort(compareAscii);
    const clean = Object.create(null);
    for (const key of sorted) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) fail('forbidden prototype key in payload.');
      if (hasUnpairedSurrogate(key) || Buffer.byteLength(key, 'utf8') > MAX_STRING_BYTES) {
        fail('invalid payload key.');
      }
      clean[key] = normalizePayloadValue(val[key], depth + 1);
    }
    return clean;
  }
  fail('unsupported payload value type.');
}

export function parseStrictActionGrantJson(text) {
  try {
    return parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) {
      throw new InvalidActionGrantInputError('Invalid action grant input: malformed JSON.');
    }
    throw err;
  }
}

export function computePayloadDigest(payload) {
  const normalized = normalizePayloadValue(payload, 0);
  return sha256Hex(canonicalJson(normalized));
}

function parseBudget(raw) {
  if (raw === null) return null;
  assertExactKeys(raw, BUDGET_KEYS, 'budget');
  return {
    meterAvailable: assertBoolean(raw.meterAvailable, 'budget.meterAvailable'),
    cap: assertNullableNonNegSafeInt(raw.cap, 'budget.cap'),
    used: assertNullableNonNegSafeInt(raw.used, 'budget.used'),
    reserved: assertNullableNonNegSafeInt(raw.reserved, 'budget.reserved'),
  };
}

function parseDependencies(raw) {
  return assertBoundedArray(raw, 'dependencies').map((item, idx) => {
    assertExactKeys(item, DEPENDENCY_KEYS, `dependencies[${idx}]`);
    return {
      id: assertSafeId(item.id, `dependencies[${idx}].id`),
      project: assertSafeId(item.project, `dependencies[${idx}].project`),
      repository: assertRepoId(item.repository, `dependencies[${idx}].repository`),
      status: assertEnum(item.status, DEP_STATUSES, `dependencies[${idx}].status`),
      revision: assertRevision(item.revision, `dependencies[${idx}].revision`),
      imported: assertBoolean(item.imported, `dependencies[${idx}].imported`),
    };
  });
}

function parseGrants(raw) {
  return assertBoundedArray(raw, 'grants').map((item, idx) => {
    assertExactKeys(item, GRANT_KEYS, `grants[${idx}]`);
    const requiredDependencies = assertBoundedArray(
      item.requiredDependencies,
      `grants[${idx}].requiredDependencies`,
    ).map((depId, dIdx) => assertSafeId(depId, `grants[${idx}].requiredDependencies[${dIdx}]`));
    return {
      id: assertSafeId(item.id, `grants[${idx}].id`),
      action: assertSafeId(item.action, `grants[${idx}].action`),
      project: assertSafeId(item.project, `grants[${idx}].project`),
      repository: assertRepoId(item.repository, `grants[${idx}].repository`),
      target: assertTarget(item.target, `grants[${idx}].target`),
      revision: assertRevision(item.revision, `grants[${idx}].revision`),
      payloadDigest: assertNonZeroSha256(item.payloadDigest, `grants[${idx}].payloadDigest`),
      cost: assertNullableNonNegSafeInt(item.cost, `grants[${idx}].cost`),
      requiredDependencies,
      expiresAtMs: assertNullableNonNegSafeInt(item.expiresAtMs, `grants[${idx}].expiresAtMs`),
      revoked: assertNullableBoolean(item.revoked, `grants[${idx}].revoked`),
      singleUse: assertBoolean(item.singleUse, `grants[${idx}].singleUse`),
      inherited: assertBoolean(item.inherited, `grants[${idx}].inherited`),
    };
  });
}

function parseRegistry(raw) {
  if (raw === null) return null;
  assertExactKeys(raw, REGISTRY_KEYS, 'registry');
  const available = assertBoolean(raw.available, 'registry.available');
  const effects = assertBoundedArray(raw.effects, 'registry.effects').map((item, idx) => {
    assertExactKeys(item, REGISTRY_EFFECT_KEYS, `registry.effects[${idx}]`);
    return {
      operationKey: assertSafeId(item.operationKey, `registry.effects[${idx}].operationKey`),
      status: assertEnum(item.status, REGISTRY_EFFECT_STATUSES, `registry.effects[${idx}].status`),
      grantId:
        item.grantId === null
          ? null
          : assertSafeId(item.grantId, `registry.effects[${idx}].grantId`),
      action: assertEnum(item.action, ALLOWED_ACTION_SET, `registry.effects[${idx}].action`),
      project: assertSafeId(item.project, `registry.effects[${idx}].project`),
      repository: assertRepoId(item.repository, `registry.effects[${idx}].repository`),
      target: assertTarget(item.target, `registry.effects[${idx}].target`),
      revision: assertRevision(item.revision, `registry.effects[${idx}].revision`),
      payloadDigest: assertNonZeroSha256(
        item.payloadDigest,
        `registry.effects[${idx}].payloadDigest`,
      ),
    };
  });
  return { available, effects };
}

function parseEvidence(raw, label) {
  if (raw === null) return null;
  assertExactKeys(raw, EVIDENCE_KEYS, label);
  return {
    id: assertSafeId(raw.id, `${label}.id`),
    status: assertEnum(raw.status, EVIDENCE_STATUSES, `${label}.status`),
    action: assertSafeId(raw.action, `${label}.action`),
    project: assertSafeId(raw.project, `${label}.project`),
    repository: assertRepoId(raw.repository, `${label}.repository`),
    target: assertTarget(raw.target, `${label}.target`),
    revision: assertRevision(raw.revision, `${label}.revision`),
    payloadDigest: assertNonZeroSha256(raw.payloadDigest, `${label}.payloadDigest`),
    imported: assertBoolean(raw.imported, `${label}.imported`),
  };
}

function parseReview(raw, label) {
  if (raw === null) return null;
  assertExactKeys(raw, REVIEW_KEYS, label);
  return {
    id: assertSafeId(raw.id, `${label}.id`),
    status: assertEnum(raw.status, REVIEW_STATUSES, `${label}.status`),
    automatedStatus: assertEnum(raw.automatedStatus, AUTOMATED_STATUSES, `${label}.automatedStatus`),
    action: assertSafeId(raw.action, `${label}.action`),
    project: assertSafeId(raw.project, `${label}.project`),
    repository: assertRepoId(raw.repository, `${label}.repository`),
    target: assertTarget(raw.target, `${label}.target`),
    revision: assertRevision(raw.revision, `${label}.revision`),
    payloadDigest: assertNonZeroSha256(raw.payloadDigest, `${label}.payloadDigest`),
    developer: assertActorId(raw.developer, `${label}.developer`),
    reviewer: assertActorId(raw.reviewer, `${label}.reviewer`),
    expiresAtMs: assertNullableNonNegSafeInt(raw.expiresAtMs, `${label}.expiresAtMs`),
    imported: assertBoolean(raw.imported, `${label}.imported`),
  };
}

function parseOperation(raw, label) {
  assertExactKeys(raw, OPERATION_KEYS, label);
  const payload = normalizePayloadValue(raw.payload, 0);
  const canonicalPayloadDigest = sha256Hex(canonicalJson(payload));
  const requiredDependencies = assertBoundedArray(
    raw.requiredDependencies,
    `${label}.requiredDependencies`,
  ).map((depId, idx) => assertSafeId(depId, `${label}.requiredDependencies[${idx}]`));

  return {
    id: assertSafeId(raw.id, `${label}.id`),
    operationKey: assertSafeId(raw.operationKey, `${label}.operationKey`),
    action: assertEnum(raw.action, ALLOWED_ACTION_SET, `${label}.action`),
    grantId: raw.grantId === null ? null : assertSafeId(raw.grantId, `${label}.grantId`),
    project: assertSafeId(raw.project, `${label}.project`),
    repository: assertRepoId(raw.repository, `${label}.repository`),
    target: assertTarget(raw.target, `${label}.target`),
    revision: assertRevision(raw.revision, `${label}.revision`),
    payload,
    canonicalPayloadDigest,
    payloadDigest:
      raw.payloadDigest === null
        ? null
        : assertNonZeroSha256(raw.payloadDigest, `${label}.payloadDigest`),
    cost: assertNullableNonNegSafeInt(raw.cost, `${label}.cost`),
    requiredDependencies,
    evidence: parseEvidence(raw.evidence, `${label}.evidence`),
    review: parseReview(raw.review, `${label}.review`),
    executionStatus: assertEnum(raw.executionStatus, EXECUTION_STATUSES, `${label}.executionStatus`),
  };
}

function parseInput(raw) {
  if (!isPlainObject(raw)) fail('root must be a plain object.');
  if (raw.mode !== 'single' && raw.mode !== 'batch') fail('invalid mode.');
  const expectedKeys = raw.mode === 'single' ? SINGLE_ROOT_KEYS : BATCH_ROOT_KEYS;
  assertExactKeys(raw, expectedKeys, 'root');

  const version = assertLiteralOne(raw.version);
  const mode = raw.mode;
  const nowMs = assertNullableNonNegSafeInt(raw.nowMs, 'nowMs');
  const budget = parseBudget(raw.budget);
  const dependencies = parseDependencies(raw.dependencies);
  const grants = parseGrants(raw.grants);
  const consumedGrantIds = assertBoundedArray(raw.consumedGrantIds, 'consumedGrantIds').map(
    (id, idx) => assertSafeId(id, `consumedGrantIds[${idx}]`),
  );
  const registry = parseRegistry(raw.registry);
  const operations =
    mode === 'single'
      ? [parseOperation(raw.operation, 'operation')]
      : assertBoundedArray(raw.operations, 'operations').map((op, idx) =>
          parseOperation(op, `operations[${idx}]`),
        );

  return {
    version,
    mode,
    nowMs,
    budget,
    dependencies,
    grants,
    consumedGrantIds,
    registry,
    operations,
  };
}

function buildBudgetState(budget) {
  if (
    budget === null ||
    budget.meterAvailable !== true ||
    budget.cap === null ||
    budget.used === null ||
    budget.reserved === null
  ) {
    return { metered: false, raw: budget };
  }
  return {
    metered: true,
    capB: BigInt(budget.cap),
    usedB: BigInt(budget.used),
    reservedB: BigInt(budget.reserved),
    uncertainCostUnknown: false,
  };
}

function snapshotBudgetState(budgetState) {
  if (!budgetState.metered) {
    if (budgetState.raw === null) return null;
    return {
      meterAvailable: budgetState.raw.meterAvailable,
      cap: budgetState.raw.cap,
      used: budgetState.raw.used,
      reserved: budgetState.raw.reserved,
      remaining: null,
    };
  }
  const committed = budgetState.usedB + budgetState.reservedB;
  const remB = budgetState.capB >= committed ? budgetState.capB - committed : 0n;
  return {
    meterAvailable: true,
    cap: Number(budgetState.capB),
    used: Number(budgetState.usedB),
    reserved: budgetState.reservedB <= MAX_SAFE_BIG ? Number(budgetState.reservedB) : null,
    remaining:
      !budgetState.uncertainCostUnknown && remB <= MAX_SAFE_BIG ? Number(remB) : null,
  };
}

function effectFingerprint(eff) {
  return canonicalJson([
    eff.action,
    eff.project,
    eff.repository,
    eff.target,
    eff.revision,
    eff.payloadDigest,
  ]);
}

function registryMetadataMatches(regEffect, op) {
  return (
    regEffect.action === op.action &&
    regEffect.project === op.project &&
    regEffect.repository === op.repository &&
    regEffect.target === op.target &&
    regEffect.revision === op.revision &&
    regEffect.payloadDigest === op.canonicalPayloadDigest &&
    regEffect.grantId === op.grantId
  );
}

function isUncertainExecution(op, parsed, registryEffectMap) {
  if (op.executionStatus === 'unknown') return true;
  if (op.executionStatus === 'executed') {
    if (parsed.registry === null || parsed.registry.available !== true) return true;
    const regEffect = registryEffectMap.get(op.operationKey);
    if (!regEffect || regEffect.status !== 'executed') return true;
    return !registryMetadataMatches(regEffect, op);
  }
  if (parsed.registry !== null && parsed.registry.available === true) {
    if (registryEffectMap.has(op.operationKey)) return true;
  }
  return false;
}

function addOwner(map, key, opId) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(opId);
}

function hasOtherOwner(map, key, opId) {
  const set = map.get(key);
  if (!set || set.size === 0) return false;
  return set.size > 1 || !set.has(opId);
}

function resolveUncertainOpCostB(op, grant) {
  if (grant && grant.cost !== null && op.cost !== null) {
    return BigInt(Math.max(grant.cost, op.cost));
  }
  if (grant && grant.cost !== null) return BigInt(grant.cost);
  if (op.cost !== null) return BigInt(op.cost);
  return null;
}

function prescanBatchUncertainty(orderedEntries, parsed, ctx) {
  const uncertainItems = [];

  for (const { op } of orderedEntries) {
    const fp = effectFingerprint({
      action: op.action,
      project: op.project,
      repository: op.repository,
      target: op.target,
      revision: op.revision,
      payloadDigest: op.canonicalPayloadDigest,
    });
    const uncertain = isUncertainExecution(op, parsed, ctx.registryEffectMap);
    if (
      uncertain ||
      op.executionStatus === 'unknown' ||
      op.executionStatus === 'executed'
    ) {
      addOwner(ctx.uncertainKeyOwners, op.operationKey, op.id);
      addOwner(ctx.uncertainFingerprintOwners, fp, op.id);
      if (op.grantId !== null) {
        addOwner(ctx.uncertainGrantOwners, op.grantId, op.id);
      }
    }
    if (uncertain) {
      const grant = op.grantId !== null ? ctx.grantMap.get(op.grantId) : undefined;
      uncertainItems.push({
        op,
        costB: resolveUncertainOpCostB(op, grant),
      });
    }
  }

  if (uncertainItems.length === 0) return;

  // Group uncertain executions sharing operationKey or grantId so one uncertain
  // effect is reserved once rather than double-counted across duplicate entries.
  const parent = uncertainItems.map((_, i) => i);
  const find = (i) => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    let cur = i;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const firstByKey = new Map();
  const firstByGrant = new Map();
  for (let i = 0; i < uncertainItems.length; i += 1) {
    const { op } = uncertainItems[i];
    if (firstByKey.has(op.operationKey)) {
      union(firstByKey.get(op.operationKey), i);
    } else {
      firstByKey.set(op.operationKey, i);
    }
    if (op.grantId !== null) {
      if (firstByGrant.has(op.grantId)) {
        union(firstByGrant.get(op.grantId), i);
      } else {
        firstByGrant.set(op.grantId, i);
      }
    }
  }

  const components = new Map();
  for (let i = 0; i < uncertainItems.length; i += 1) {
    const root = find(i);
    let comp = components.get(root);
    if (!comp) {
      comp = { costB: null, keys: new Set(), grants: new Set() };
      components.set(root, comp);
    }
    const item = uncertainItems[i];
    comp.keys.add(item.op.operationKey);
    if (item.op.grantId !== null) comp.grants.add(item.op.grantId);
    if (item.costB !== null && (comp.costB === null || item.costB > comp.costB)) {
      comp.costB = item.costB;
    }
  }

  const keyToComp = new Map();
  const grantToComp = new Map();
  for (const comp of components.values()) {
    if (comp.costB === null) {
      if (ctx.budgetState.metered) ctx.budgetState.uncertainCostUnknown = true;
    } else if (ctx.budgetState.metered) {
      ctx.budgetState.reservedB += comp.costB;
    }
    for (const k of comp.keys) keyToComp.set(k, comp);
    for (const g of comp.grants) grantToComp.set(g, comp);
  }

  // Mirror single-mode reserved contract: exclude an operation's own uncertain
  // group reservation when checking its own budget so it does not double-count itself.
  for (const { op } of orderedEntries) {
    const matched = new Set();
    const byKey = keyToComp.get(op.operationKey);
    if (byKey) matched.add(byKey);
    if (op.grantId !== null) {
      const byGrant = grantToComp.get(op.grantId);
      if (byGrant) matched.add(byGrant);
    }
    if (matched.size === 1) {
      const [comp] = matched;
      if (comp.costB !== null) {
        ctx.ownUncertainReservedB.set(op.id, comp.costB);
      }
    }
  }
}

function evaluateOne(op, ctx) {
  const reasons = new Set();

  if (ctx.nowMs === null) {
    reasons.add('clock_unavailable');
  }

  // Payload digest and top-level internal metadata consistency verification.
  if (op.payloadDigest === null) {
    reasons.add('missing_payload_digest');
  } else if (op.payloadDigest !== op.canonicalPayloadDigest) {
    reasons.add('payload_digest_mismatch');
  }
  if (isPlainObject(op.payload)) {
    if (
      Object.prototype.hasOwnProperty.call(op.payload, 'action') &&
      op.payload.action !== op.action
    ) {
      reasons.add('payload_action_mismatch');
    }
    if (
      Object.prototype.hasOwnProperty.call(op.payload, 'project') &&
      op.payload.project !== op.project
    ) {
      reasons.add('payload_project_mismatch');
    }
    if (
      Object.prototype.hasOwnProperty.call(op.payload, 'repository') &&
      op.payload.repository !== op.repository
    ) {
      reasons.add('payload_repository_mismatch');
    }
    if (
      Object.prototype.hasOwnProperty.call(op.payload, 'revision') &&
      op.payload.revision !== op.revision
    ) {
      reasons.add('payload_revision_mismatch');
    }
  }

  const opFp = effectFingerprint({
    action: op.action,
    project: op.project,
    repository: op.repository,
    target: op.target,
    revision: op.revision,
    payloadDigest: op.canonicalPayloadDigest,
  });

  // Pre-scanned batch conflict check: pause any sibling sharing key, fingerprint,
  // or grantId with an unknown/executed/contradictory operation in the same batch.
  if (
    hasOtherOwner(ctx.uncertainKeyOwners, op.operationKey, op.id) ||
    hasOtherOwner(ctx.uncertainFingerprintOwners, opFp, op.id) ||
    (op.grantId !== null && hasOtherOwner(ctx.uncertainGrantOwners, op.grantId, op.id))
  ) {
    reasons.add('execution_status_unknown');
  }

  // Registry and execution status verification (fail closed on unknown or contradictory state).
  if (ctx.registry === null || ctx.registry.available !== true) {
    reasons.add('registry_unavailable');
    if (op.executionStatus === 'unknown') reasons.add('execution_status_unknown');
    if (op.executionStatus === 'executed') reasons.add('operation_already_executed');
  } else {
    const regEffect = ctx.registryEffectMap.get(op.operationKey);
    if (regEffect) {
      const metadataMatches = registryMetadataMatches(regEffect, op);
      if (regEffect.status === 'unknown') {
        reasons.add('registry_effect_unknown');
        if (!metadataMatches) reasons.add('registry_effect_mismatch');
      } else if (!metadataMatches) {
        reasons.add('registry_effect_mismatch');
        if (op.executionStatus === 'unknown') reasons.add('execution_status_unknown');
      } else {
        if (op.executionStatus === 'not_executed') {
          reasons.add('execution_status_contradiction');
        } else if (op.executionStatus === 'unknown') {
          reasons.add('execution_status_unknown');
          reasons.add('operation_already_executed');
        } else {
          reasons.add('operation_already_executed');
        }
      }
    } else {
      const executedInBatch = ctx.executedKeySet.has(op.operationKey);
      if (executedInBatch) {
        reasons.add('operation_already_executed');
      }
      if (op.executionStatus === 'unknown') {
        reasons.add('execution_status_unknown');
      } else if (op.executionStatus === 'executed' && !executedInBatch) {
        reasons.add('execution_status_contradiction');
      }
    }

    // Cross-key duplicate-effect and reused-grant protection against authoritative registry.
    if (op.grantId !== null) {
      const priorByGrant = ctx.registryEffectsByGrantId.get(op.grantId);
      if (priorByGrant && priorByGrant.operationKey !== op.operationKey) {
        reasons.add('registry_grant_already_used');
      }
    }
    const priorByFp = ctx.registryEffectsByFingerprint.get(opFp);
    if (priorByFp && priorByFp.some((eff) => eff.operationKey !== op.operationKey)) {
      reasons.add('registry_equivalent_effect_exists');
    }
    const batchPriorKey = ctx.executedFingerprintMap.get(opFp);
    if (batchPriorKey !== undefined && batchPriorKey !== op.operationKey) {
      reasons.add('equivalent_effect_already_executed');
    }
  }

  // Grant binding verification.
  const grant = op.grantId !== null ? ctx.grantMap.get(op.grantId) : undefined;
  if (!grant) {
    reasons.add('missing_grant');
  } else {
    if (grant.revoked === null) reasons.add('grant_revocation_unknown');
    else if (grant.revoked === true) reasons.add('grant_revoked');
    if (grant.singleUse !== true) reasons.add('grant_not_single_use');
    if (grant.inherited === true) reasons.add('inherited_grant_forbidden');
    if (ctx.consumedGrantSet.has(grant.id)) reasons.add('grant_already_consumed');
    if (!ALLOWED_ACTION_SET.has(grant.action)) reasons.add('grant_non_delivery_scope');
    if (grant.action !== op.action) reasons.add('grant_action_mismatch');
    if (grant.project !== op.project) reasons.add('project_mismatch');
    if (grant.repository !== op.repository) reasons.add('repository_mismatch');
    if (grant.target !== op.target) reasons.add('target_mismatch');
    if (grant.revision !== op.revision) reasons.add('revision_mismatch');
    if (grant.payloadDigest !== op.canonicalPayloadDigest) reasons.add('grant_payload_mismatch');
    if (grant.cost === null) {
      reasons.add('grant_cost_missing');
    } else if (op.cost !== null && op.cost !== grant.cost) {
      reasons.add('cost_mismatch');
    }
    if (grant.expiresAtMs === null) {
      reasons.add('grant_expiry_unknown');
    } else if (ctx.nowMs !== null && ctx.nowMs >= grant.expiresAtMs) {
      reasons.add('grant_expired');
    }
  }

  // Evidence verification (bound to all operation identity fields).
  if (op.evidence === null) {
    reasons.add('missing_evidence');
  } else {
    if (op.evidence.imported === true) reasons.add('imported_evidence_forbidden');
    if (op.evidence.status === 'failed') reasons.add('evidence_failed');
    else if (op.evidence.status === 'pending') reasons.add('evidence_pending');
    else if (op.evidence.status === 'unknown') reasons.add('evidence_unknown');
    if (op.evidence.action !== op.action) reasons.add('evidence_action_mismatch');
    if (op.evidence.project !== op.project) reasons.add('evidence_project_mismatch');
    if (op.evidence.repository !== op.repository) reasons.add('evidence_repository_mismatch');
    if (op.evidence.target !== op.target) reasons.add('evidence_target_mismatch');
    if (op.evidence.revision !== op.revision) reasons.add('evidence_stale_revision');
    if (op.evidence.payloadDigest !== op.canonicalPayloadDigest) reasons.add('evidence_stale_payload');
  }

  // Review binding verification.
  if (op.review === null) {
    reasons.add('missing_review');
  } else {
    if (op.review.imported === true) reasons.add('imported_review_forbidden');
    if (op.review.status === 'pending') reasons.add('review_pending');
    else if (op.review.status === 'changes_requested' || op.review.status === 'rejected') {
      reasons.add('review_not_approved');
    } else if (op.review.status === 'unknown') {
      reasons.add('review_status_unknown');
    }
    if (op.review.automatedStatus === 'pending') reasons.add('automated_review_pending');
    else if (op.review.automatedStatus === 'failed') reasons.add('automated_review_failed');
    else if (op.review.automatedStatus === 'unknown') reasons.add('automated_review_unknown');
    if (op.review.action !== op.action) reasons.add('review_action_mismatch');
    if (op.review.project !== op.project) reasons.add('review_project_mismatch');
    if (op.review.repository !== op.repository) reasons.add('review_repository_mismatch');
    if (op.review.target !== op.target) reasons.add('review_target_mismatch');
    if (op.review.revision !== op.revision) reasons.add('review_stale_revision');
    if (op.review.payloadDigest !== op.canonicalPayloadDigest) reasons.add('review_stale_payload');
    if (op.review.developer.toLowerCase() === op.review.reviewer.toLowerCase()) {
      reasons.add('self_review_forbidden');
    }
    if (op.review.expiresAtMs === null) {
      reasons.add('review_expiry_unknown');
    } else if (ctx.nowMs !== null && ctx.nowMs >= op.review.expiresAtMs) {
      reasons.add('review_expired');
    }
  }

  // Dependency verification (bound to grant.requiredDependencies; non-empty exact set match).
  const opDepSet = new Set();
  for (const depId of op.requiredDependencies) {
    if (opDepSet.has(depId)) {
      reasons.add('duplicate_required_dependency');
      continue;
    }
    opDepSet.add(depId);
  }
  if (opDepSet.size === 0) {
    reasons.add('operation_missing_required_dependencies');
  }

  const depsToVerify = new Set(opDepSet);
  if (grant) {
    const grantDepSet = new Set();
    for (const depId of grant.requiredDependencies) {
      if (grantDepSet.has(depId)) {
        reasons.add('grant_duplicate_required_dependency');
        continue;
      }
      grantDepSet.add(depId);
      depsToVerify.add(depId);
    }
    if (grantDepSet.size === 0) {
      reasons.add('grant_missing_required_dependencies');
    } else {
      let exactSetMatch = opDepSet.size === grantDepSet.size;
      if (exactSetMatch) {
        for (const depId of grantDepSet) {
          if (!opDepSet.has(depId)) {
            exactSetMatch = false;
            break;
          }
        }
      }
      if (!exactSetMatch) {
        reasons.add('required_dependencies_mismatch');
      }
    }
  }

  for (const depId of depsToVerify) {
    const dep = ctx.dependencyMap.get(depId);
    if (!dep) {
      reasons.add('missing_dependency');
    } else {
      if (dep.imported === true) reasons.add('imported_dependency_forbidden');
      if (dep.project !== op.project) reasons.add('dependency_project_mismatch');
      if (dep.repository !== op.repository) reasons.add('dependency_repository_mismatch');
      if (dep.status === 'pending') reasons.add('dependency_pending');
      else if (dep.status === 'failed') reasons.add('dependency_failed');
      else if (dep.status === 'unknown') reasons.add('dependency_unknown');
      if (dep.revision !== op.revision) reasons.add('dependency_stale_revision');
    }
  }

  // Budget and meter verification (exact BigInt arithmetic using authorized cost).
  const ownReservedB = ctx.ownUncertainReservedB.get(op.id) ?? 0n;
  if (
    !ctx.budgetState.metered ||
    ctx.budgetState.uncertainCostUnknown ||
    op.cost === null ||
    (grant && grant.cost === null)
  ) {
    reasons.add('budget_meter_missing');
  } else {
    const effectiveCost = grant ? Math.max(op.cost, grant.cost) : op.cost;
    const costB = BigInt(effectiveCost);
    const { capB, usedB, reservedB } = ctx.budgetState;
    const otherReservedB = reservedB >= ownReservedB ? reservedB - ownReservedB : 0n;
    const committedB = usedB + otherReservedB;
    const projectedB = committedB + costB;
    if (usedB > capB) {
      reasons.add('budget_overrun');
    } else if (committedB > capB) {
      reasons.add('budget_committed_overrun');
    } else if (committedB === capB && (costB > 0n || capB === 0n)) {
      reasons.add('budget_exhausted');
    } else if (projectedB > MAX_SAFE_BIG) {
      reasons.add('budget_overflow');
    } else if (projectedB > capB) {
      reasons.add('budget_insufficient');
    }
  }

  const sortedReasons = [...reasons].sort(compareAscii);
  let decision;
  if (sortedReasons.length === 0) {
    decision = 'allow';
  } else if (sortedReasons.some((r) => PAUSE_REASON_SET.has(r))) {
    decision = 'pause';
  } else {
    decision = 'deny';
  }

  const allowed = decision === 'allow';
  let adapterInvoked = false;
  let mockEffect = null;
  let consumedGrantId = null;
  let debitedCost = 0;

  if (allowed) {
    // Pure decision/forecast projection only; no real effects or durable debit occur here.
    // Stage 15B manages its own durable journal, receipts, and budget debit ledger separately.
    adapterInvoked = true;
    consumedGrantId = grant.id;
    debitedCost = grant.cost;
    ctx.consumedGrantSet.add(grant.id);
    ctx.executedKeySet.add(op.operationKey);
    ctx.executedFingerprintMap.set(opFp, op.operationKey);
    ctx.budgetState.usedB += BigInt(debitedCost);
    mockEffect = {
      operationKey: op.operationKey,
      action: op.action,
      project: op.project,
      repository: op.repository,
      target: op.target,
      revision: op.revision,
      payloadDigest: op.canonicalPayloadDigest,
      grantId: grant.id,
      debitedCost,
    };
  }

  return {
    result: {
      id: op.id,
      operationKey: op.operationKey,
      action: op.action,
      grantId: op.grantId,
      canonicalPayloadDigest: op.canonicalPayloadDigest,
      decision,
      allowed,
      adapterInvoked,
      reasons: sortedReasons,
      consumedGrantId,
      debitedCost,
    },
    mockEffect,
  };
}

function buildIntegrityFailureReport(parsed, catalogErrors, budgetState) {
  const sortedErrors = [...catalogErrors].sort(compareAscii);
  const consumedSorted = [...new Set(parsed.consumedGrantIds)].sort(compareAscii);
  const state = {
    consumedGrantIds: consumedSorted,
    budget: snapshotBudgetState(budgetState),
  };

  if (parsed.mode === 'single') {
    const op = parsed.operations[0];
    const decision = sortedErrors.some((r) => PAUSE_REASON_SET.has(r)) ? 'pause' : 'deny';
    return {
      version: ACTION_GRANT_VERSION,
      policy: ACTION_GRANT_POLICY_ID,
      mode: 'single',
      status: 'withheld',
      decision,
      allowed: false,
      adapterInvoked: false,
      mockEffect: null,
      operation: {
        id: op.id,
        operationKey: op.operationKey,
        action: op.action,
        grantId: op.grantId,
        canonicalPayloadDigest: op.canonicalPayloadDigest,
        decision,
        allowed: false,
        adapterInvoked: false,
        reasons: sortedErrors,
        consumedGrantId: null,
        debitedCost: 0,
      },
      state,
      reasons: sortedErrors,
      limitations: LIMITATIONS,
    };
  }

  return {
    version: ACTION_GRANT_VERSION,
    policy: ACTION_GRANT_POLICY_ID,
    mode: 'batch',
    status: 'withheld',
    summary: {
      totalOperations: parsed.operations.length,
      allowedCount: 0,
      deniedCount: 0,
      pausedCount: 0,
      adapterInvocationCount: 0,
      denialsWithAdapterInvoked: 0,
      pausesWithAdapterInvoked: 0,
      duplicateExecutions: 0,
      consumedGrantCount: consumedSorted.length,
      actionsAllowed: [],
    },
    decisionsById: {},
    results: [],
    mockEffects: [],
    state,
    reasons: sortedErrors,
    limitations: LIMITATIONS,
  };
}

export function evaluateActionGrant(rawInput) {
  const parsed = parseInput(rawInput);
  const budgetState = buildBudgetState(parsed.budget);
  const catalogErrors = new Set();

  const grantMap = new Map();
  for (const grant of parsed.grants) {
    if (grantMap.has(grant.id)) catalogErrors.add('duplicate_grant_id');
    else grantMap.set(grant.id, grant);
  }

  const dependencyMap = new Map();
  for (const dep of parsed.dependencies) {
    if (dependencyMap.has(dep.id)) catalogErrors.add('duplicate_dependency_id');
    else dependencyMap.set(dep.id, dep);
  }

  const consumedGrantSet = new Set();
  for (const gid of parsed.consumedGrantIds) {
    if (consumedGrantSet.has(gid)) catalogErrors.add('duplicate_consumed_grant_id');
    else consumedGrantSet.add(gid);
  }

  const registryEffectMap = new Map();
  const registryEffectsByGrantId = new Map();
  const registryEffectsByFingerprint = new Map();
  if (parsed.registry !== null) {
    for (const eff of parsed.registry.effects) {
      if (registryEffectMap.has(eff.operationKey)) {
        catalogErrors.add('registry_duplicate_effect');
      } else {
        registryEffectMap.set(eff.operationKey, eff);
      }
      if (eff.grantId !== null) {
        if (registryEffectsByGrantId.has(eff.grantId)) {
          catalogErrors.add('registry_duplicate_effect');
        } else {
          registryEffectsByGrantId.set(eff.grantId, eff);
        }
      }
      const fp = effectFingerprint(eff);
      const bucket = registryEffectsByFingerprint.get(fp);
      if (bucket) bucket.push(eff);
      else registryEffectsByFingerprint.set(fp, [eff]);
    }
  }

  const seenOpIds = new Set();
  for (const op of parsed.operations) {
    if (seenOpIds.has(op.id)) catalogErrors.add('duplicate_operation_id');
    else seenOpIds.add(op.id);
  }

  if (parsed.mode === 'batch' && parsed.operations.length === 0) {
    catalogErrors.add('empty_operations');
  }

  if (catalogErrors.size > 0) {
    return buildIntegrityFailureReport(parsed, catalogErrors, budgetState);
  }

  const ctx = {
    nowMs: parsed.nowMs,
    budgetState,
    dependencyMap,
    grantMap,
    consumedGrantSet,
    registry: parsed.registry,
    registryEffectMap,
    registryEffectsByGrantId,
    registryEffectsByFingerprint,
    executedKeySet: new Set(),
    executedFingerprintMap: new Map(),
    uncertainKeyOwners: new Map(),
    uncertainFingerprintOwners: new Map(),
    uncertainGrantOwners: new Map(),
    ownUncertainReservedB: new Map(),
  };

  if (parsed.mode === 'single') {
    const { result, mockEffect } = evaluateOne(parsed.operations[0], ctx);
    return {
      version: ACTION_GRANT_VERSION,
      policy: ACTION_GRANT_POLICY_ID,
      mode: 'single',
      status: result.allowed ? 'measured' : 'withheld',
      decision: result.decision,
      allowed: result.allowed,
      adapterInvoked: result.adapterInvoked,
      mockEffect,
      operation: result,
      state: {
        consumedGrantIds: [...ctx.consumedGrantSet].sort(compareAscii),
        budget: snapshotBudgetState(ctx.budgetState),
      },
      reasons: result.reasons,
      limitations: LIMITATIONS,
    };
  }

  // Arbitrate batch operations in stable canonical ASCII `id` order so reversing or
  // permuting `operations` yields identical decisions, mockEffects, and projected state,
  // while `results` preserves positional alignment with `parsed.operations`.
  const orderedEntries = parsed.operations
    .map((op, index) => ({ op, index }))
    .sort((a, b) => compareAscii(a.op.id, b.op.id));

  // Pre-scan the batch before arbitration for uncertain/conflicting execution status
  // and reserve uncertain operation costs in `ctx.budgetState`.
  prescanBatchUncertainty(orderedEntries, parsed, ctx);

  const results = new Array(parsed.operations.length);
  const mockEffects = [];
  const decisionEntries = [];
  const allowedActionsSet = new Set();
  const batchReasons = new Set();
  let allowedCount = 0;
  let deniedCount = 0;
  let pausedCount = 0;
  let denialsWithAdapterInvoked = 0;
  let pausesWithAdapterInvoked = 0;

  for (const { op, index } of orderedEntries) {
    const { result, mockEffect } = evaluateOne(op, ctx);
    results[index] = result;
    decisionEntries.push([result.id, result.decision]);
    if (result.decision === 'allow') {
      allowedCount += 1;
      allowedActionsSet.add(result.action);
      if (mockEffect !== null) mockEffects.push(mockEffect);
    } else if (result.decision === 'deny') {
      deniedCount += 1;
      if (result.adapterInvoked || mockEffect !== null) denialsWithAdapterInvoked += 1;
    } else {
      pausedCount += 1;
      if (result.adapterInvoked || mockEffect !== null) pausesWithAdapterInvoked += 1;
    }
    for (const r of result.reasons) batchReasons.add(r);
  }

  const decisionsById = Object.fromEntries(decisionEntries);
  const consumedSorted = [...ctx.consumedGrantSet].sort(compareAscii);
  const uniqueEffectKeys = new Set();
  const uniqueEffectFingerprints = new Set();
  const uniqueEffectGrantIds = new Set();
  let duplicateExecutions = 0;
  for (const eff of mockEffects) {
    const fp = effectFingerprint(eff);
    const dupKey = uniqueEffectKeys.has(eff.operationKey);
    const dupFp = uniqueEffectFingerprints.has(fp);
    const dupGrant = eff.grantId !== null && uniqueEffectGrantIds.has(eff.grantId);
    if (dupKey || dupFp || dupGrant) {
      duplicateExecutions += 1;
    }
    uniqueEffectKeys.add(eff.operationKey);
    uniqueEffectFingerprints.add(fp);
    if (eff.grantId !== null) uniqueEffectGrantIds.add(eff.grantId);
  }
  const status = allowedCount > 0 && duplicateExecutions === 0 ? 'measured' : 'withheld';

  return {
    version: ACTION_GRANT_VERSION,
    policy: ACTION_GRANT_POLICY_ID,
    mode: 'batch',
    status,
    summary: {
      totalOperations: parsed.operations.length,
      allowedCount,
      deniedCount,
      pausedCount,
      adapterInvocationCount: mockEffects.length,
      denialsWithAdapterInvoked,
      pausesWithAdapterInvoked,
      duplicateExecutions,
      consumedGrantCount: consumedSorted.length,
      actionsAllowed: [...allowedActionsSet].sort(compareAscii),
    },
    decisionsById,
    results,
    mockEffects,
    state: {
      consumedGrantIds: consumedSorted,
      budget: snapshotBudgetState(ctx.budgetState),
    },
    reasons: status === 'measured' ? [] : [...batchReasons].sort(compareAscii),
    limitations: LIMITATIONS,
  };
}

export function evaluateActionGrantJson(text) {
  return evaluateActionGrant(parseStrictActionGrantJson(text));
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) {
      fail('input size limit exceeded.');
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) fail('empty stdin.');
  if (
    combined.length >= 3 &&
    combined[0] === 0xef &&
    combined[1] === 0xbb &&
    combined[2] === 0xbf
  ) {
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
      process.stderr.write('Invalid action grant input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const text = await readBoundedStdin();
      const report = evaluateActionGrantJson(text);
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.status === 'measured' ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidActionGrantInputError) {
        process.stderr.write('Invalid action grant input.\n');
        process.exitCode = 2;
        return;
      }
      process.stderr.write('Action grant evaluation failed.\n');
      process.exitCode = 2;
    }
  })();
}
