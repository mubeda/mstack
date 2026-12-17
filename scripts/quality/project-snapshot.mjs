#!/usr/bin/env node
/**
 * Stage 14A offline project-scoped knowledge snapshot validator (Node.js 18.18+ built-ins only).
 *
 * Offline development harness only; formal studies remain unavailable and no shipped skill,
 * private store, network endpoint, or workflow default is accessed or modified.
 *
 * Usage (CLI):
 *   node scripts/quality/project-snapshot.mjs < snapshot-input.json
 *   (No CLI arguments are accepted.)
 *
 * Stdin format (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, no prototype keys,
 * canonical safe integers, max 16 MiB, version 1):
 * {
 *   "version": 1,
 *   "project": "<safe-id>",
 *   "fixedNow": "<YYYY-MM-DDTHH:MM:SSZ>",
 *   "priorSnapshot": null | {
 *     "schemaVersion": 1,
 *     "project": "<safe-id>",
 *     "projectActiveRevision": <safe-int >= 0>,
 *     "lastSeq": <safe-int >= 0>,
 *     "lastAt": "<YYYY-MM-DDTHH:MM:SSZ>" | null,
 *     "permission": {
 *       "granted": <boolean>,
 *       "revoked": <boolean>,
 *       "activeRevision": <safe-int >= 1> | null,
 *       "grantedAt": "<YYYY-MM-DDTHH:MM:SSZ>" | null,
 *       "expiresAt": "<YYYY-MM-DDTHH:MM:SSZ>" | null,
 *       "revokedAt": "<YYYY-MM-DDTHH:MM:SSZ>" | null
 *     },
 *     "sources": [
 *       {
 *         "sourceId": "<safe-id>",
 *         "latestRevision": <safe-int >= 1>,
 *         "latestDigest": "<nonzero-64-hex-sha256>",
 *         "revisions": [
 *           {
 *             "revision": <safe-int >= 1>,
 *             "sourceDigest": "<nonzero-64-hex-sha256>",
 *             "projectRevision": <safe-int >= 1>,
 *             "at": "<YYYY-MM-DDTHH:MM:SSZ>"
 *           }
 *         ]
 *       }
 *     ],
 *     "activeFacts": [ ... ],
 *     "lineage": [ ... ],
 *     "tombstoneDigests": ["<nonzero-64-hex-sha256>"],
 *     "deletedFactCount": <safe-int >= 0>,
 *     "appliedEvents": [{ "seq": <safe-int >= 1>, "digest": "<nonzero-64-hex-sha256>" }],
 *     "snapshotDigest": "<nonzero-64-hex-sha256>"
 *   },
 *   "events": [
 *     // All events carry envelope keys: seq (>=1), project, at (UTC ISO-8601), kind, schemaVersion (>=1).
 *     // schemaVersion > 1 withholds safely without exposing unknown payload fields.
 *     // v1 kinds:
 *     //   permission_grant: { ..., activeRevision, expiresAt }
 *     //   permission_revoke: { ... }
 *     //   source_revision: { ..., sourceId, revision, sourceDigest, projectRevision }
 *     //   fact_verify | fact_revalidate: {
 *     //     ..., recordId, sourceId, sourceDigest, verifiedRevision, verifiedOn, expiresAt,
 *     //     category, problem, cause, prevention, applicability
 *     //   }
 *     //   fact_revoke | fact_delete: { ..., recordId }
 *   ]
 * }
 *
 * Exit codes:
 *   0 - Measured (valid project-scoped snapshot with active permission; individual unsafe/foreign
 *       events are withheld per record/source without dropping unrelated valid local facts)
 *   1 - Withheld (project-level fail-closed: permission missing/revoked/expired/mismatch, corrupt
 *       or mismatched/unknown-schema priorSnapshot, unknown-schema local event, or out-of-order
 *       local permission event; activeFacts: [], lineage: [], replaySnapshot: null)
 *   2 - Malformed JSON, duplicate keys, prototype keys, schema error, invalid UTF-8, or CLI args
 *       (empty stdout, single fixed diagnostic line on stderr)
 *
 * Exports:
 *   SNAPSHOT_VERSION, SNAPSHOT_POLICY_ID, SUPPORTED_EVENT_SCHEMA_VERSION,
 *   ALLOWED_CATEGORIES, ALLOWED_APPLICABILITY, ALLOWED_EVENT_KINDS,
 *   InvalidProjectSnapshotInputError, computeReplaySnapshotDigest,
 *   evaluateProjectSnapshot, evaluateProjectSnapshotJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError,
  canonicalJson,
  parseStrictJson,
  sha256Hex
} from './evaluation-seal.mjs';

export const SNAPSHOT_VERSION = 1;
export const SNAPSHOT_POLICY_ID = 'project-snapshot-14a-v1';
export const SUPPORTED_EVENT_SCHEMA_VERSION = 1;

export const ALLOWED_CATEGORIES = Object.freeze([
  'finding',
  'diagnosis',
  'scenario',
  'ci',
  'correction',
  'solution',
  'decision',
  'benchmark'
]);
export const ALLOWED_APPLICABILITY = Object.freeze([
  'build',
  'diagnose',
  'plan',
  'review',
  'spec',
  'verify'
]);
export const ALLOWED_EVENT_KINDS = Object.freeze([
  'permission_grant',
  'permission_revoke',
  'source_revision',
  'fact_verify',
  'fact_revalidate',
  'fact_revoke',
  'fact_delete'
]);

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_DEPTH = 16;
const MAX_ARRAY_LEN = 10_000;
const MAX_LESSON_TEXT_CHARS = 512;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const POS_INT_LITERAL_RE = /^[1-9]\d*$/;
const NON_NEG_INT_LITERAL_RE = /^(?:0|[1-9]\d*)$/;
const UTC_TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const UTC_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F-\x9F\u2028\u2029]/;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CATEGORY_SET = new Set(ALLOWED_CATEGORIES);
const APPLICABILITY_SET = new Set(ALLOWED_APPLICABILITY);
const EVENT_KIND_SET = new Set(ALLOWED_EVENT_KINDS);
const LINEAGE_STATUS_SET = new Set(['active', 'invalidated', 'expired', 'revoked']);
const HISTORY_EVENT_KIND_SET = new Set(['fact_verify', 'fact_revalidate', 'fact_revoke']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Capture private JsonNumber class produced by evaluation-seal parseStrictJson.
const JsonNumberCtor = parseStrictJson('1').constructor;

const ROOT_KEYS = Object.freeze(['version', 'project', 'fixedNow', 'priorSnapshot', 'events']);
const EVENT_ENVELOPE_KEYS = Object.freeze(['seq', 'project', 'at', 'kind', 'schemaVersion']);
const PERMISSION_GRANT_KEYS = Object.freeze([
  ...EVENT_ENVELOPE_KEYS,
  'activeRevision',
  'expiresAt'
]);
const PERMISSION_REVOKE_KEYS = Object.freeze([...EVENT_ENVELOPE_KEYS]);
const SOURCE_REVISION_KEYS = Object.freeze([
  ...EVENT_ENVELOPE_KEYS,
  'sourceId',
  'revision',
  'sourceDigest',
  'projectRevision'
]);
const FACT_WRITE_KEYS = Object.freeze([
  ...EVENT_ENVELOPE_KEYS,
  'recordId',
  'sourceId',
  'sourceDigest',
  'verifiedRevision',
  'verifiedOn',
  'expiresAt',
  'category',
  'problem',
  'cause',
  'prevention',
  'applicability'
]);
const FACT_TARGET_KEYS = Object.freeze([...EVENT_ENVELOPE_KEYS, 'recordId']);

const PRIOR_SNAPSHOT_KEYS = Object.freeze([
  'schemaVersion',
  'project',
  'projectActiveRevision',
  'lastSeq',
  'lastAt',
  'permission',
  'sources',
  'activeFacts',
  'lineage',
  'tombstoneDigests',
  'deletedFactCount',
  'appliedEvents',
  'snapshotDigest'
]);
const APPLIED_EVENT_KEYS = Object.freeze(['seq', 'digest']);
const PRIOR_PERMISSION_KEYS = Object.freeze([
  'granted',
  'revoked',
  'activeRevision',
  'grantedAt',
  'expiresAt',
  'revokedAt'
]);
const PRIOR_SOURCE_KEYS = Object.freeze([
  'sourceId',
  'latestRevision',
  'latestDigest',
  'revisions'
]);
const PRIOR_SOURCE_REV_KEYS = Object.freeze([
  'revision',
  'sourceDigest',
  'projectRevision',
  'at'
]);
const ACTIVE_FACT_KEYS = Object.freeze([
  'project',
  'recordId',
  'sourceId',
  'sourceDigest',
  'verifiedRevision',
  'verifiedOn',
  'expiresAt',
  'revoked',
  'category',
  'problem',
  'cause',
  'prevention',
  'applicability',
  'lineage'
]);
const LINEAGE_RECORD_KEYS = Object.freeze([
  'recordId',
  'sourceId',
  'verifiedRevision',
  'latestSourceRevision',
  'sourceDigest',
  'verifiedOn',
  'expiresAt',
  'revoked',
  'status',
  'history'
]);
const LINEAGE_HISTORY_KEYS = Object.freeze([
  'seq',
  'eventKind',
  'sourceId',
  'verifiedRevision',
  'sourceDigest',
  'verifiedOn',
  'at'
]);

export class InvalidProjectSnapshotInputError extends Error {
  constructor(message = 'Invalid project snapshot input.') {
    super(message);
    this.name = 'InvalidProjectSnapshotInputError';
  }
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val) || val instanceof JsonNumberCtor) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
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

function assertSafeJsonValue(val, depth = 0) {
  if (depth > MAX_DEPTH) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: nesting depth exceeded.');
  }
  if (val === null || typeof val === 'boolean') return;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: non-finite number.');
    }
    return;
  }
  if (val instanceof JsonNumberCtor) {
    if (!Number.isFinite(val.value)) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: non-finite number.');
    }
    return;
  }
  if (typeof val === 'string') {
    if (hasUnpairedSurrogate(val) || Buffer.byteLength(val, 'utf8') > 1024 * 1024) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: invalid string.');
    }
    return;
  }
  if (Array.isArray(val)) {
    if (val.length > MAX_ARRAY_LEN) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: array too large.');
    }
    for (let i = 0; i < val.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(val, i)) {
        throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: sparse array.');
      }
      assertSafeJsonValue(val[i], depth + 1);
    }
    return;
  }
  if (!isPlainObject(val)) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: unsupported value type.');
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: symbol keys are forbidden.');
  }
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_KEYS.has(key) || hasUnpairedSurrogate(key)) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: forbidden object key.');
    }
    assertSafeJsonValue(val[key], depth + 1);
  }
}

function unwrapJsonNumbers(val) {
  if (val instanceof JsonNumberCtor) return val.value;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(unwrapJsonNumbers);
  const out = {};
  for (const key of Object.keys(val)) {
    out[key] = unwrapJsonNumbers(val[key]);
  }
  return out;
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

function assertLiteralOne(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
    }
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return 1;
}

function assertPositiveSafeInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (!POS_INT_LITERAL_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 1) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertNonNegativeSafeInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (!NON_NEG_INT_LITERAL_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 0) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertBoolean(val, label) {
  if (typeof val !== 'boolean') {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertSafeId(val, label) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertNonZeroSha256(val, label) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertUtcTimestamp(val, label) {
  if (typeof val !== 'string') {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const match = UTC_TS_RE.exec(val);
  if (!match) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day ||
    d.getUTCHours() !== hour ||
    d.getUTCMinutes() !== minute ||
    d.getUTCSeconds() !== second
  ) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertNullableUtcTimestamp(val, label) {
  if (val === null) return null;
  return assertUtcTimestamp(val, label);
}

function assertUtcDate(val, label) {
  if (typeof val !== 'string') {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const match = UTC_DATE_RE.exec(val);
  if (!match) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertLessonText(val, label) {
  if (
    typeof val !== 'string' ||
    val.length === 0 ||
    val.length > MAX_LESSON_TEXT_CHARS ||
    val.trim() !== val ||
    CONTROL_CHAR_RE.test(val) ||
    hasUnpairedSurrogate(val)
  ) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertCategory(val, label) {
  if (typeof val !== 'string' || !CATEGORY_SET.has(val)) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function assertApplicability(val, label) {
  if (!Array.isArray(val) || val.length === 0 || val.length > ALLOWED_APPLICABILITY.length) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const out = [];
  for (let i = 0; i < val.length; i += 1) {
    const tag = val[i];
    if (typeof tag !== 'string' || !APPLICABILITY_SET.has(tag)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
    }
    if (i > 0 && compareAscii(out[i - 1], tag) >= 0) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: unsorted or duplicate ${label}.`);
    }
    out.push(tag);
  }
  return out;
}

function assertBoundedArray(val, label) {
  if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  return val;
}

function tombstoneDigest(project, recordId) {
  return sha256Hex(canonicalJson([`${SNAPSHOT_POLICY_ID}:tombstone`, project, recordId]));
}

function eventDigest(parsedEvent) {
  return sha256Hex(canonicalJson([`${SNAPSHOT_POLICY_ID}:event`, parsedEvent]));
}

export function computeReplaySnapshotDigest(snapshot) {
  const { snapshotDigest: _ignored, ...body } = snapshot;
  return sha256Hex(
    canonicalJson({
      domain: `${SNAPSHOT_POLICY_ID}:replay`,
      body
    })
  );
}

function parseHistoryEntry(raw, label) {
  if (!hasExactKeys(raw, LINEAGE_HISTORY_KEYS)) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.`);
  }
  const eventKind = raw.eventKind;
  if (typeof eventKind !== 'string' || !HISTORY_EVENT_KIND_SET.has(eventKind)) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${label}.eventKind.`);
  }
  return {
    seq: assertPositiveSafeInt(raw.seq, `${label}.seq`),
    eventKind,
    sourceId: assertSafeId(raw.sourceId, `${label}.sourceId`),
    verifiedRevision: assertPositiveSafeInt(raw.verifiedRevision, `${label}.verifiedRevision`),
    sourceDigest: assertNonZeroSha256(raw.sourceDigest, `${label}.sourceDigest`),
    verifiedOn: assertUtcDate(raw.verifiedOn, `${label}.verifiedOn`),
    at: assertUtcTimestamp(raw.at, `${label}.at`)
  };
}

function parsePriorSnapshotSchema(rawPrior) {
  if (!isPlainObject(rawPrior)) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: priorSnapshot must be object or null.');
  }
  if (!Object.prototype.hasOwnProperty.call(rawPrior, 'schemaVersion')) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: priorSnapshot missing schemaVersion.');
  }
  const schemaVersion = assertPositiveSafeInt(rawPrior.schemaVersion, 'priorSnapshot.schemaVersion');
  if (schemaVersion !== SUPPORTED_EVENT_SCHEMA_VERSION) {
    return { unknownSchema: true, schemaVersion };
  }
  if (!hasExactKeys(rawPrior, PRIOR_SNAPSHOT_KEYS)) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: invalid priorSnapshot schema.');
  }
  const project = assertSafeId(rawPrior.project, 'priorSnapshot.project');
  const projectActiveRevision = assertNonNegativeSafeInt(
    rawPrior.projectActiveRevision,
    'priorSnapshot.projectActiveRevision'
  );
  const lastSeq = assertNonNegativeSafeInt(rawPrior.lastSeq, 'priorSnapshot.lastSeq');
  const lastAt = assertNullableUtcTimestamp(rawPrior.lastAt, 'priorSnapshot.lastAt');
  if ((lastSeq === 0 && lastAt !== null) || (lastSeq > 0 && lastAt === null)) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: inconsistent priorSnapshot clock.');
  }

  const rawPerm = rawPrior.permission;
  if (!hasExactKeys(rawPerm, PRIOR_PERMISSION_KEYS)) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: invalid priorSnapshot.permission.');
  }
  const permission = {
    granted: assertBoolean(rawPerm.granted, 'priorSnapshot.permission.granted'),
    revoked: assertBoolean(rawPerm.revoked, 'priorSnapshot.permission.revoked'),
    activeRevision:
      rawPerm.activeRevision === null
        ? null
        : assertPositiveSafeInt(rawPerm.activeRevision, 'priorSnapshot.permission.activeRevision'),
    grantedAt: assertNullableUtcTimestamp(rawPerm.grantedAt, 'priorSnapshot.permission.grantedAt'),
    expiresAt: assertNullableUtcTimestamp(rawPerm.expiresAt, 'priorSnapshot.permission.expiresAt'),
    revokedAt: assertNullableUtcTimestamp(rawPerm.revokedAt, 'priorSnapshot.permission.revokedAt')
  };

  const sources = assertBoundedArray(rawPrior.sources, 'priorSnapshot.sources').map((src, idx) => {
    if (!hasExactKeys(src, PRIOR_SOURCE_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid priorSnapshot.sources[${idx}].`);
    }
    const revisions = assertBoundedArray(src.revisions, `priorSnapshot.sources[${idx}].revisions`).map((rev, rIdx) => {
      if (!hasExactKeys(rev, PRIOR_SOURCE_REV_KEYS)) {
        throw new InvalidProjectSnapshotInputError(
          `Invalid project snapshot input: invalid priorSnapshot.sources[${idx}].revisions[${rIdx}].`
        );
      }
      return {
        revision: assertPositiveSafeInt(rev.revision, 'priorSnapshot.revision'),
        sourceDigest: assertNonZeroSha256(rev.sourceDigest, 'priorSnapshot.sourceDigest'),
        projectRevision: assertPositiveSafeInt(rev.projectRevision, 'priorSnapshot.projectRevision'),
        at: assertUtcTimestamp(rev.at, 'priorSnapshot.rev.at')
      };
    });
    if (revisions.length === 0) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: empty prior source revisions.');
    }
    return {
      sourceId: assertSafeId(src.sourceId, 'priorSnapshot.sourceId'),
      latestRevision: assertPositiveSafeInt(src.latestRevision, 'priorSnapshot.latestRevision'),
      latestDigest: assertNonZeroSha256(src.latestDigest, 'priorSnapshot.latestDigest'),
      revisions
    };
  });

  const activeFacts = assertBoundedArray(rawPrior.activeFacts, 'priorSnapshot.activeFacts').map((fact, idx) => {
    if (!hasExactKeys(fact, ACTIVE_FACT_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid priorSnapshot.activeFacts[${idx}].`);
    }
    const lineage = assertBoundedArray(fact.lineage, `priorSnapshot.activeFacts[${idx}].lineage`).map((h, hIdx) =>
      parseHistoryEntry(h, `priorSnapshot.activeFacts[${idx}].lineage[${hIdx}]`)
    );
    if (lineage.length === 0) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: empty activeFact lineage.');
    }
    return {
      project: assertSafeId(fact.project, 'priorSnapshot.activeFact.project'),
      recordId: assertSafeId(fact.recordId, 'priorSnapshot.activeFact.recordId'),
      sourceId: assertSafeId(fact.sourceId, 'priorSnapshot.activeFact.sourceId'),
      sourceDigest: assertNonZeroSha256(fact.sourceDigest, 'priorSnapshot.activeFact.sourceDigest'),
      verifiedRevision: assertPositiveSafeInt(fact.verifiedRevision, 'priorSnapshot.activeFact.verifiedRevision'),
      verifiedOn: assertUtcDate(fact.verifiedOn, 'priorSnapshot.activeFact.verifiedOn'),
      expiresAt: assertNullableUtcTimestamp(fact.expiresAt, 'priorSnapshot.activeFact.expiresAt'),
      revoked: assertBoolean(fact.revoked, 'priorSnapshot.activeFact.revoked'),
      category: assertCategory(fact.category, 'priorSnapshot.activeFact.category'),
      problem: assertLessonText(fact.problem, 'priorSnapshot.activeFact.problem'),
      cause: assertLessonText(fact.cause, 'priorSnapshot.activeFact.cause'),
      prevention: assertLessonText(fact.prevention, 'priorSnapshot.activeFact.prevention'),
      applicability: assertApplicability(fact.applicability, 'priorSnapshot.activeFact.applicability'),
      lineage
    };
  });

  const lineage = assertBoundedArray(rawPrior.lineage, 'priorSnapshot.lineage').map((entry, idx) => {
    if (!hasExactKeys(entry, LINEAGE_RECORD_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid priorSnapshot.lineage[${idx}].`);
    }
    if (typeof entry.status !== 'string' || !LINEAGE_STATUS_SET.has(entry.status)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid priorSnapshot.lineage[${idx}].status.`);
    }
    const history = assertBoundedArray(entry.history, `priorSnapshot.lineage[${idx}].history`).map((h, hIdx) =>
      parseHistoryEntry(h, `priorSnapshot.lineage[${idx}].history[${hIdx}]`)
    );
    if (history.length === 0) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: empty lineage history.');
    }
    return {
      recordId: assertSafeId(entry.recordId, 'priorSnapshot.lineage.recordId'),
      sourceId: assertSafeId(entry.sourceId, 'priorSnapshot.lineage.sourceId'),
      verifiedRevision: assertPositiveSafeInt(entry.verifiedRevision, 'priorSnapshot.lineage.verifiedRevision'),
      latestSourceRevision: assertPositiveSafeInt(
        entry.latestSourceRevision,
        'priorSnapshot.lineage.latestSourceRevision'
      ),
      sourceDigest: assertNonZeroSha256(entry.sourceDigest, 'priorSnapshot.lineage.sourceDigest'),
      verifiedOn: assertUtcDate(entry.verifiedOn, 'priorSnapshot.lineage.verifiedOn'),
      expiresAt: assertNullableUtcTimestamp(entry.expiresAt, 'priorSnapshot.lineage.expiresAt'),
      revoked: assertBoolean(entry.revoked, 'priorSnapshot.lineage.revoked'),
      status: entry.status,
      history
    };
  });

  const tombstoneDigests = assertBoundedArray(rawPrior.tombstoneDigests, 'priorSnapshot.tombstoneDigests').map(
    (d, idx) => assertNonZeroSha256(d, `priorSnapshot.tombstoneDigests[${idx}]`)
  );
  const deletedFactCount = assertNonNegativeSafeInt(rawPrior.deletedFactCount, 'priorSnapshot.deletedFactCount');
  const appliedEvents = assertBoundedArray(rawPrior.appliedEvents, 'priorSnapshot.appliedEvents').map((item, idx) => {
    if (!hasExactKeys(item, APPLIED_EVENT_KEYS)) {
      throw new InvalidProjectSnapshotInputError(
        `Invalid project snapshot input: invalid priorSnapshot.appliedEvents[${idx}].`
      );
    }
    return {
      seq: assertPositiveSafeInt(item.seq, `priorSnapshot.appliedEvents[${idx}].seq`),
      digest: assertNonZeroSha256(item.digest, `priorSnapshot.appliedEvents[${idx}].digest`)
    };
  });
  const snapshotDigest = assertNonZeroSha256(rawPrior.snapshotDigest, 'priorSnapshot.snapshotDigest');

  return {
    unknownSchema: false,
    snapshot: {
      schemaVersion: 1,
      project,
      projectActiveRevision,
      lastSeq,
      lastAt,
      permission,
      sources,
      activeFacts,
      lineage,
      tombstoneDigests,
      deletedFactCount,
      appliedEvents,
      snapshotDigest
    }
  };
}

function parseEventSchema(rawEvent, index) {
  if (!isPlainObject(rawEvent)) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: events[${index}] must be an object.`);
  }
  for (const key of EVENT_ENVELOPE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(rawEvent, key)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: events[${index}] missing ${key}.`);
    }
  }
  const seq = assertPositiveSafeInt(rawEvent.seq, `events[${index}].seq`);
  const project = assertSafeId(rawEvent.project, `events[${index}].project`);
  const at = assertUtcTimestamp(rawEvent.at, `events[${index}].at`);
  const kind = assertSafeId(rawEvent.kind, `events[${index}].kind`);
  const schemaVersion = assertPositiveSafeInt(rawEvent.schemaVersion, `events[${index}].schemaVersion`);

  if (schemaVersion !== SUPPORTED_EVENT_SCHEMA_VERSION) {
    const optionalRecordId =
      typeof rawEvent.recordId === 'string' && SAFE_ID_RE.test(rawEvent.recordId) && !rawEvent.recordId.includes('..')
        ? rawEvent.recordId
        : null;
    return {
      unknownSchema: true,
      seq,
      project,
      at,
      kind,
      schemaVersion,
      optionalRecordId
    };
  }

  if (!EVENT_KIND_SET.has(kind)) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid events[${index}].kind.`);
  }

  if (kind === 'permission_grant') {
    if (!hasExactKeys(rawEvent, PERMISSION_GRANT_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid permission_grant at events[${index}].`);
    }
    return {
      unknownSchema: false,
      seq,
      project,
      at,
      kind,
      schemaVersion,
      activeRevision: assertPositiveSafeInt(rawEvent.activeRevision, `events[${index}].activeRevision`),
      expiresAt: assertNullableUtcTimestamp(rawEvent.expiresAt, `events[${index}].expiresAt`)
    };
  }

  if (kind === 'permission_revoke') {
    if (!hasExactKeys(rawEvent, PERMISSION_REVOKE_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid permission_revoke at events[${index}].`);
    }
    return { unknownSchema: false, seq, project, at, kind, schemaVersion };
  }

  if (kind === 'source_revision') {
    if (!hasExactKeys(rawEvent, SOURCE_REVISION_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid source_revision at events[${index}].`);
    }
    return {
      unknownSchema: false,
      seq,
      project,
      at,
      kind,
      schemaVersion,
      sourceId: assertSafeId(rawEvent.sourceId, `events[${index}].sourceId`),
      revision: assertPositiveSafeInt(rawEvent.revision, `events[${index}].revision`),
      sourceDigest: assertNonZeroSha256(rawEvent.sourceDigest, `events[${index}].sourceDigest`),
      projectRevision: assertPositiveSafeInt(rawEvent.projectRevision, `events[${index}].projectRevision`)
    };
  }

  if (kind === 'fact_verify' || kind === 'fact_revalidate') {
    if (!hasExactKeys(rawEvent, FACT_WRITE_KEYS)) {
      throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${kind} at events[${index}].`);
    }
    return {
      unknownSchema: false,
      seq,
      project,
      at,
      kind,
      schemaVersion,
      recordId: assertSafeId(rawEvent.recordId, `events[${index}].recordId`),
      sourceId: assertSafeId(rawEvent.sourceId, `events[${index}].sourceId`),
      sourceDigest: assertNonZeroSha256(rawEvent.sourceDigest, `events[${index}].sourceDigest`),
      verifiedRevision: assertPositiveSafeInt(rawEvent.verifiedRevision, `events[${index}].verifiedRevision`),
      verifiedOn: assertUtcDate(rawEvent.verifiedOn, `events[${index}].verifiedOn`),
      expiresAt: assertNullableUtcTimestamp(rawEvent.expiresAt, `events[${index}].expiresAt`),
      category: assertCategory(rawEvent.category, `events[${index}].category`),
      problem: assertLessonText(rawEvent.problem, `events[${index}].problem`),
      cause: assertLessonText(rawEvent.cause, `events[${index}].cause`),
      prevention: assertLessonText(rawEvent.prevention, `events[${index}].prevention`),
      applicability: assertApplicability(rawEvent.applicability, `events[${index}].applicability`)
    };
  }

  // fact_revoke or fact_delete
  if (!hasExactKeys(rawEvent, FACT_TARGET_KEYS)) {
    throw new InvalidProjectSnapshotInputError(`Invalid project snapshot input: invalid ${kind} at events[${index}].`);
  }
  return {
    unknownSchema: false,
    seq,
    project,
    at,
    kind,
    schemaVersion,
    recordId: assertSafeId(rawEvent.recordId, `events[${index}].recordId`)
  };
}

function addIssue(issueCounts, code) {
  issueCounts.set(code, (issueCounts.get(code) ?? 0) + 1);
}

function emptyPermission() {
  return {
    granted: false,
    revoked: false,
    activeRevision: null,
    grantedAt: null,
    expiresAt: null,
    revokedAt: null
  };
}

function serializeSources(sourcesMap) {
  return [...sourcesMap.values()]
    .sort((a, b) => compareAscii(a.sourceId, b.sourceId))
    .map((src) => ({
      sourceId: src.sourceId,
      latestRevision: src.latestRevision,
      latestDigest: src.latestDigest,
      revisions: src.revisions.map((r) => ({
        revision: r.revision,
        sourceDigest: r.sourceDigest,
        projectRevision: r.projectRevision,
        at: r.at
      }))
    }));
}

function serializeActiveFacts(recordsMap) {
  return [...recordsMap.values()]
    .filter((rec) => rec.status === 'active' && rec.content !== null && !rec.revoked)
    .sort((a, b) => compareAscii(a.recordId, b.recordId))
    .map((rec) => ({
      project: rec.project,
      recordId: rec.recordId,
      sourceId: rec.sourceId,
      sourceDigest: rec.sourceDigest,
      verifiedRevision: rec.verifiedRevision,
      verifiedOn: rec.verifiedOn,
      expiresAt: rec.expiresAt,
      revoked: false,
      category: rec.content.category,
      problem: rec.content.problem,
      cause: rec.content.cause,
      prevention: rec.content.prevention,
      applicability: [...rec.content.applicability],
      lineage: rec.history.map((h) => ({ ...h }))
    }));
}

function serializeLineage(recordsMap, sourcesMap) {
  return [...recordsMap.values()]
    .sort((a, b) => compareAscii(a.recordId, b.recordId))
    .map((rec) => {
      const src = sourcesMap.get(rec.sourceId);
      return {
        recordId: rec.recordId,
        sourceId: rec.sourceId,
        verifiedRevision: rec.verifiedRevision,
        latestSourceRevision: src ? src.latestRevision : rec.verifiedRevision,
        sourceDigest: rec.sourceDigest,
        verifiedOn: rec.verifiedOn,
        expiresAt: rec.expiresAt,
        revoked: rec.revoked,
        status: rec.status,
        history: rec.history.map((h) => ({ ...h }))
      };
    });
}

function serializeAppliedEvents(appliedEventsMap) {
  return [...appliedEventsMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([seq, digest]) => ({ seq, digest }));
}

function isActiveAt(rec, at) {
  if (rec.status === 'active') {
    return rec.expiresAt === null || at < rec.expiresAt;
  }
  if (rec.status === 'expired') {
    return rec.expiresAt !== null && at < rec.expiresAt;
  }
  return false;
}

function expireRecordsAt(recordsMap, at) {
  for (const rec of recordsMap.values()) {
    if (rec.status === 'active' && rec.expiresAt !== null && at >= rec.expiresAt) {
      rec.status = 'expired';
      rec.content = null;
    }
  }
}

function invalidateRecordIfActiveAt(rec, at) {
  if (rec && at !== null && isActiveAt(rec, at)) {
    rec.status = 'invalidated';
    rec.content = null;
  }
}

function invalidateSourceActiveRecordsAt(recordsMap, sourceId, at, onlyBeforeRevision = null) {
  if (at === null) return;
  for (const rec of recordsMap.values()) {
    if (
      rec.sourceId === sourceId &&
      isActiveAt(rec, at) &&
      (onlyBeforeRevision === null || rec.verifiedRevision < onlyBeforeRevision)
    ) {
      rec.status = 'invalidated';
      rec.content = null;
    }
  }
}

function buildReplaySnapshot(fields) {
  const body = {
    schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
    project: fields.project,
    projectActiveRevision: fields.projectActiveRevision,
    lastSeq: fields.lastSeq,
    lastAt: fields.lastAt,
    permission: { ...fields.permission },
    sources: fields.sources,
    activeFacts: fields.activeFacts,
    lineage: fields.lineage,
    tombstoneDigests: fields.tombstoneDigests,
    deletedFactCount: fields.deletedFactCount,
    appliedEvents: fields.appliedEvents
  };
  return {
    ...body,
    snapshotDigest: computeReplaySnapshotDigest(body)
  };
}

export function evaluateProjectSnapshot(rawInput) {
  assertSafeJsonValue(rawInput, 0);
  if (!hasExactKeys(rawInput, ROOT_KEYS)) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: invalid root schema.');
  }

  const version = assertLiteralOne(rawInput.version, 'version');
  const project = assertSafeId(rawInput.project, 'project');
  const fixedNow = assertUtcTimestamp(rawInput.fixedNow, 'fixedNow');
  const fixedNowDate = fixedNow.slice(0, 10);

  const parsedPrior = rawInput.priorSnapshot === null ? null : parsePriorSnapshotSchema(rawInput.priorSnapshot);
  const rawEvents = assertBoundedArray(rawInput.events, 'events');
  const parsedEvents = rawEvents.map((ev, idx) => parseEventSchema(ev, idx));

  const inputDigest = sha256Hex(canonicalJson(unwrapJsonNumbers(rawInput)));

  const issueCounts = new Map();
  let projectActiveRevision = 0;
  let lastSeq = 0;
  let lastAt = null;
  let permission = emptyPermission();
  const sources = new Map();
  const records = new Map();
  const tombstoneDigests = new Set();
  const appliedEvents = new Map();
  let deletedFactCount = 0;
  let withheldEventCount = 0;
  let duplicateEventCount = 0;
  let priorSnapshotCorrupt = false;
  let projectWithheld = false;
  let restartedFromSnapshot = false;

  if (parsedPrior !== null) {
    if (parsedPrior.unknownSchema) {
      addIssue(issueCounts, 'unknown_schema');
      priorSnapshotCorrupt = true;
      projectWithheld = true;
    } else {
      const snap = parsedPrior.snapshot;
      if (snap.project !== project) {
        addIssue(issueCounts, 'project_mismatch');
        priorSnapshotCorrupt = true;
        projectWithheld = true;
      } else if (snap.snapshotDigest !== computeReplaySnapshotDigest(snap)) {
        addIssue(issueCounts, 'snapshot_digest_mismatch');
        priorSnapshotCorrupt = true;
        projectWithheld = true;
      } else if (snap.lastAt !== null && snap.lastAt > fixedNow) {
        addIssue(issueCounts, 'out_of_order_update');
        priorSnapshotCorrupt = true;
        projectWithheld = true;
      } else {
        // Verify internal invariants of supplied snapshot before restoring state.
        let invariantOk = true;
        let priorClockRegressed = false;
        const p = snap.permission;
        const permConsistent =
          (p.granted && !p.revoked && p.activeRevision !== null && p.grantedAt !== null && p.revokedAt === null) ||
          (!p.granted &&
            p.revoked &&
            p.activeRevision === null &&
            p.grantedAt === null &&
            p.expiresAt === null &&
            p.revokedAt !== null) ||
          (!p.granted &&
            !p.revoked &&
            p.activeRevision === null &&
            p.grantedAt === null &&
            p.expiresAt === null &&
            p.revokedAt === null);
        if (
          !permConsistent ||
          ((p.revoked || !p.granted) && snap.activeFacts.length > 0) ||
          (snap.sources.length === 0 && snap.projectActiveRevision > 0)
        ) {
          invariantOk = false;
        }
        if (invariantOk) {
          if (snap.lastSeq === 0 && snap.appliedEvents.length !== 0) {
            invariantOk = false;
          } else if (snap.lastSeq > 0) {
            if (snap.appliedEvents.length === 0) {
              invariantOk = false;
            } else {
              let prevAppliedSeq = 0;
              for (const item of snap.appliedEvents) {
                if (item.seq <= prevAppliedSeq || item.seq > snap.lastSeq) {
                  invariantOk = false;
                  break;
                }
                appliedEvents.set(item.seq, item.digest);
                prevAppliedSeq = item.seq;
              }
              if (invariantOk && prevAppliedSeq !== snap.lastSeq) {
                invariantOk = false;
              }
            }
          }
        }
        for (let i = 0; i < snap.tombstoneDigests.length && invariantOk; i += 1) {
          const d = snap.tombstoneDigests[i];
          if (i > 0 && compareAscii(snap.tombstoneDigests[i - 1], d) >= 0) {
            invariantOk = false;
            break;
          }
          tombstoneDigests.add(d);
        }
        for (const src of snap.sources) {
          if (!invariantOk) break;
          if (sources.has(src.sourceId)) {
            invariantOk = false;
            break;
          }
          let prevRev = 0;
          for (const rev of src.revisions) {
            if (rev.revision <= prevRev || rev.projectRevision > snap.projectActiveRevision) {
              invariantOk = false;
              break;
            }
            prevRev = rev.revision;
          }
          const lastRev = src.revisions[src.revisions.length - 1];
          if (!invariantOk || lastRev.revision !== src.latestRevision || lastRev.sourceDigest !== src.latestDigest) {
            invariantOk = false;
            break;
          }
          sources.set(src.sourceId, {
            sourceId: src.sourceId,
            latestRevision: src.latestRevision,
            latestDigest: src.latestDigest,
            revisions: src.revisions.map((r) => ({ ...r }))
          });
        }

        const activeFactById = new Map();
        if (invariantOk) {
          for (const fact of snap.activeFacts) {
            if (
              fact.project !== project ||
              fact.revoked !== false ||
              activeFactById.has(fact.recordId) ||
              tombstoneDigests.has(tombstoneDigest(project, fact.recordId))
            ) {
              invariantOk = false;
              break;
            }
            const src = sources.get(fact.sourceId);
            if (
              !src ||
              src.latestRevision !== fact.verifiedRevision ||
              src.latestDigest !== fact.sourceDigest ||
              (fact.expiresAt !== null && snap.lastAt !== null && snap.lastAt >= fact.expiresAt)
            ) {
              invariantOk = false;
              break;
            }
            activeFactById.set(fact.recordId, fact);
          }
        }

        if (invariantOk) {
          let revokedLineageCount = 0;
          for (const entry of snap.lineage) {
            if (records.has(entry.recordId)) {
              invariantOk = false;
              break;
            }
            const src = sources.get(entry.sourceId);
            if (!src || entry.latestSourceRevision !== src.latestRevision) {
              invariantOk = false;
              break;
            }
            let prevHistSeq = 0;
            let revokeHistoryIndex = -1;
            for (let hIdx = 0; hIdx < entry.history.length; hIdx += 1) {
              const h = entry.history[hIdx];
              if (h.seq <= prevHistSeq || h.seq > snap.lastSeq) {
                invariantOk = false;
                break;
              }
              if (h.eventKind === 'fact_revoke') {
                if (revokeHistoryIndex !== -1) {
                  invariantOk = false;
                  break;
                }
                revokeHistoryIndex = hIdx;
              }
              prevHistSeq = h.seq;
            }
            if (!invariantOk) break;
            const activeFact = activeFactById.get(entry.recordId) ?? null;
            if (entry.status === 'active' && activeFact === null) {
              invariantOk = false;
              break;
            }
            if (entry.status !== 'active' && activeFact !== null) {
              invariantOk = false;
              break;
            }
            if (
              activeFact !== null &&
              (activeFact.sourceId !== entry.sourceId ||
                activeFact.sourceDigest !== entry.sourceDigest ||
                activeFact.verifiedRevision !== entry.verifiedRevision ||
                activeFact.verifiedOn !== entry.verifiedOn ||
                activeFact.expiresAt !== entry.expiresAt)
            ) {
              invariantOk = false;
              break;
            }
            const entryTomb = tombstoneDigest(project, entry.recordId);
            const hasTombstone = tombstoneDigests.has(entryTomb);
            if (entry.status === 'revoked') {
              if (!entry.revoked || !hasTombstone || revokeHistoryIndex !== entry.history.length - 1) {
                invariantOk = false;
                break;
              }
              revokedLineageCount += 1;
            } else if (entry.revoked || hasTombstone || revokeHistoryIndex !== -1) {
              invariantOk = false;
              break;
            }
            if (entry.status === 'expired') {
              if (entry.expiresAt === null) {
                invariantOk = false;
                break;
              }
              if (fixedNow < entry.expiresAt) {
                priorClockRegressed = true;
              }
            }
            records.set(entry.recordId, {
              project,
              recordId: entry.recordId,
              sourceId: entry.sourceId,
              sourceDigest: entry.sourceDigest,
              verifiedRevision: entry.verifiedRevision,
              verifiedOn: entry.verifiedOn,
              expiresAt: entry.expiresAt,
              revoked: entry.revoked,
              status: entry.status,
              content:
                activeFact !== null
                  ? {
                      category: activeFact.category,
                      problem: activeFact.problem,
                      cause: activeFact.cause,
                      prevention: activeFact.prevention,
                      applicability: [...activeFact.applicability]
                    }
                  : null,
              history: entry.history.map((h) => ({ ...h }))
            });
          }
          if (invariantOk && snap.deletedFactCount + revokedLineageCount !== tombstoneDigests.size) {
            invariantOk = false;
          }
          if (invariantOk && activeFactById.size > 0) {
            for (const activeId of activeFactById.keys()) {
              if (!records.has(activeId)) {
                invariantOk = false;
                break;
              }
            }
          }
        }

        if (!invariantOk || priorClockRegressed) {
          sources.clear();
          records.clear();
          tombstoneDigests.clear();
          appliedEvents.clear();
          addIssue(issueCounts, invariantOk ? 'out_of_order_update' : 'conflicting_revision');
          priorSnapshotCorrupt = true;
          projectWithheld = true;
        } else {
          projectActiveRevision = snap.projectActiveRevision;
          lastSeq = snap.lastSeq;
          lastAt = snap.lastAt;
          permission = { ...snap.permission };
          deletedFactCount = snap.deletedFactCount;
          restartedFromSnapshot = true;
        }
      }
    }
  }

  // Replay bounded event sequence in supplied order (never silently reorder out-of-order events).
  if (!priorSnapshotCorrupt) {
    for (const ev of parsedEvents) {
      if (ev.unknownSchema) {
        addIssue(issueCounts, 'unknown_schema');
        withheldEventCount += 1;
        if (ev.project !== project) {
          addIssue(issueCounts, 'project_mismatch');
        } else {
          // Unknown-schema local events can hide revocation or project-wide invalidation; withhold project without tombstoning.
          projectWithheld = true;
        }
        continue;
      }

      if (ev.project !== project) {
        addIssue(issueCounts, 'project_mismatch');
        withheldEventCount += 1;
        continue;
      }

      const evDigest = eventDigest(ev);
      if (ev.seq <= lastSeq && appliedEvents.get(ev.seq) === evDigest) {
        duplicateEventCount += 1;
        continue;
      }

      if (ev.seq <= lastSeq || (lastAt !== null && ev.at < lastAt) || ev.at > fixedNow) {
        addIssue(issueCounts, 'out_of_order_update');
        withheldEventCount += 1;
        if (ev.kind === 'permission_revoke' || ev.kind === 'permission_grant') {
          projectWithheld = true;
        } else if (ev.kind === 'source_revision') {
          invalidateSourceActiveRecordsAt(records, ev.sourceId, lastAt);
        } else if (ev.recordId) {
          invalidateRecordIfActiveAt(records.get(ev.recordId), lastAt);
        }
        continue;
      }

      lastSeq = ev.seq;
      lastAt = ev.at;
      appliedEvents.set(ev.seq, evDigest);
      expireRecordsAt(records, ev.at);

      if (ev.kind === 'permission_grant') {
        permission = {
          granted: true,
          revoked: false,
          activeRevision: ev.activeRevision,
          grantedAt: ev.at,
          expiresAt: ev.expiresAt,
          revokedAt: null
        };
        continue;
      }

      if (ev.kind === 'permission_revoke') {
        permission = {
          granted: false,
          revoked: true,
          activeRevision: null,
          grantedAt: null,
          expiresAt: null,
          revokedAt: ev.at
        };
        // Invalidate every active record at event time so a later permission_grant cannot revive old facts without explicit revalidation.
        for (const rec of records.values()) {
          invalidateRecordIfActiveAt(rec, ev.at);
        }
        continue;
      }

      if (ev.kind === 'source_revision') {
        if (ev.projectRevision < projectActiveRevision) {
          addIssue(issueCounts, 'out_of_order_update');
          invalidateSourceActiveRecordsAt(records, ev.sourceId, ev.at);
          withheldEventCount += 1;
          continue;
        }
        const existingSource = sources.get(ev.sourceId);
        if (existingSource) {
          const sameRev = existingSource.revisions.find((r) => r.revision === ev.revision);
          if (sameRev) {
            if (sameRev.sourceDigest !== ev.sourceDigest || sameRev.projectRevision !== ev.projectRevision) {
              addIssue(issueCounts, 'conflicting_revision');
            } else {
              addIssue(issueCounts, 'out_of_order_update');
            }
            invalidateSourceActiveRecordsAt(records, ev.sourceId, ev.at);
            withheldEventCount += 1;
            continue;
          }
          if (ev.revision < existingSource.latestRevision) {
            addIssue(issueCounts, 'out_of_order_update');
            invalidateSourceActiveRecordsAt(records, ev.sourceId, ev.at);
            withheldEventCount += 1;
            continue;
          }
          existingSource.latestRevision = ev.revision;
          existingSource.latestDigest = ev.sourceDigest;
          existingSource.revisions.push({
            revision: ev.revision,
            sourceDigest: ev.sourceDigest,
            projectRevision: ev.projectRevision,
            at: ev.at
          });
          projectActiveRevision = Math.max(projectActiveRevision, ev.projectRevision);

          // Invalidate dependent facts active at event time for this source while retaining their lineage.
          invalidateSourceActiveRecordsAt(records, ev.sourceId, ev.at, ev.revision);
        } else {
          sources.set(ev.sourceId, {
            sourceId: ev.sourceId,
            latestRevision: ev.revision,
            latestDigest: ev.sourceDigest,
            revisions: [
              {
                revision: ev.revision,
                sourceDigest: ev.sourceDigest,
                projectRevision: ev.projectRevision,
                at: ev.at
              }
            ]
          });
          projectActiveRevision = Math.max(projectActiveRevision, ev.projectRevision);
        }
        continue;
      }

      if (ev.kind === 'fact_verify') {
        const tomb = tombstoneDigest(project, ev.recordId);
        if (tombstoneDigests.has(tomb)) {
          addIssue(issueCounts, 'revival_attempt');
          withheldEventCount += 1;
          continue;
        }
        const existing = records.get(ev.recordId);
        if (existing) {
          if (existing.sourceId === ev.sourceId && existing.verifiedRevision === ev.verifiedRevision) {
            addIssue(issueCounts, 'conflicting_revision');
          } else {
            addIssue(issueCounts, 'out_of_order_update');
          }
          invalidateRecordIfActiveAt(existing, ev.at);
          withheldEventCount += 1;
          continue;
        }
        const src = sources.get(ev.sourceId);
        const revEntry = src ? src.revisions.find((r) => r.revision === ev.verifiedRevision) : null;
        if (!src || !revEntry) {
          addIssue(issueCounts, 'missing_source');
          withheldEventCount += 1;
          continue;
        }
        if (revEntry.sourceDigest !== ev.sourceDigest) {
          addIssue(issueCounts, 'conflicting_revision');
          withheldEventCount += 1;
          continue;
        }
        if (ev.verifiedRevision < src.latestRevision || ev.verifiedOn > ev.at.slice(0, 10) || ev.verifiedOn > fixedNowDate) {
          addIssue(issueCounts, 'out_of_order_update');
          withheldEventCount += 1;
          continue;
        }

        const expiredAtEvent = ev.expiresAt !== null && ev.at >= ev.expiresAt;
        records.set(ev.recordId, {
          project,
          recordId: ev.recordId,
          sourceId: ev.sourceId,
          sourceDigest: ev.sourceDigest,
          verifiedRevision: ev.verifiedRevision,
          verifiedOn: ev.verifiedOn,
          expiresAt: ev.expiresAt,
          revoked: false,
          status: expiredAtEvent ? 'expired' : 'active',
          content: expiredAtEvent
            ? null
            : {
                category: ev.category,
                problem: ev.problem,
                cause: ev.cause,
                prevention: ev.prevention,
                applicability: [...ev.applicability]
              },
          history: [
            {
              seq: ev.seq,
              eventKind: 'fact_verify',
              sourceId: ev.sourceId,
              verifiedRevision: ev.verifiedRevision,
              sourceDigest: ev.sourceDigest,
              verifiedOn: ev.verifiedOn,
              at: ev.at
            }
          ]
        });
        continue;
      }

      if (ev.kind === 'fact_revalidate') {
        const tomb = tombstoneDigest(project, ev.recordId);
        if (tombstoneDigests.has(tomb)) {
          addIssue(issueCounts, 'revival_attempt');
          withheldEventCount += 1;
          continue;
        }
        const existing = records.get(ev.recordId);
        if (!existing) {
          addIssue(issueCounts, 'out_of_order_update');
          withheldEventCount += 1;
          continue;
        }
        if (existing.revoked || existing.status === 'revoked') {
          addIssue(issueCounts, 'revival_attempt');
          withheldEventCount += 1;
          continue;
        }
        if (existing.sourceId !== ev.sourceId) {
          addIssue(issueCounts, 'conflicting_revision');
          invalidateRecordIfActiveAt(existing, ev.at);
          withheldEventCount += 1;
          continue;
        }
        const src = sources.get(ev.sourceId);
        const revEntry = src ? src.revisions.find((r) => r.revision === ev.verifiedRevision) : null;
        if (!src || !revEntry) {
          addIssue(issueCounts, 'missing_source');
          invalidateRecordIfActiveAt(existing, ev.at);
          withheldEventCount += 1;
          continue;
        }
        if (revEntry.sourceDigest !== ev.sourceDigest) {
          addIssue(issueCounts, 'conflicting_revision');
          invalidateRecordIfActiveAt(existing, ev.at);
          withheldEventCount += 1;
          continue;
        }
        if (
          ev.verifiedRevision < existing.verifiedRevision ||
          ev.verifiedRevision < src.latestRevision ||
          ev.verifiedOn < existing.verifiedOn ||
          ev.verifiedOn > ev.at.slice(0, 10) ||
          ev.verifiedOn > fixedNowDate
        ) {
          addIssue(issueCounts, 'out_of_order_update');
          invalidateRecordIfActiveAt(existing, ev.at);
          withheldEventCount += 1;
          continue;
        }

        // Revalidation updates fact verification and lineage only; it never grants or extends permission.
        const expiredAtEvent = ev.expiresAt !== null && ev.at >= ev.expiresAt;
        existing.sourceDigest = ev.sourceDigest;
        existing.verifiedRevision = ev.verifiedRevision;
        existing.verifiedOn = ev.verifiedOn;
        existing.expiresAt = ev.expiresAt;
        existing.status = expiredAtEvent ? 'expired' : 'active';
        existing.content = expiredAtEvent
          ? null
          : {
              category: ev.category,
              problem: ev.problem,
              cause: ev.cause,
              prevention: ev.prevention,
              applicability: [...ev.applicability]
            };
        existing.history.push({
          seq: ev.seq,
          eventKind: 'fact_revalidate',
          sourceId: ev.sourceId,
          verifiedRevision: ev.verifiedRevision,
          sourceDigest: ev.sourceDigest,
          verifiedOn: ev.verifiedOn,
          at: ev.at
        });
        continue;
      }

      if (ev.kind === 'fact_revoke') {
        const tomb = tombstoneDigest(project, ev.recordId);
        if (tombstoneDigests.has(tomb)) {
          addIssue(issueCounts, 'revival_attempt');
          withheldEventCount += 1;
          continue;
        }
        const existing = records.get(ev.recordId);
        if (!existing) {
          addIssue(issueCounts, 'out_of_order_update');
          withheldEventCount += 1;
          continue;
        }
        existing.revoked = true;
        existing.status = 'revoked';
        existing.content = null;
        existing.history.push({
          seq: ev.seq,
          eventKind: 'fact_revoke',
          sourceId: existing.sourceId,
          verifiedRevision: existing.verifiedRevision,
          sourceDigest: existing.sourceDigest,
          verifiedOn: existing.verifiedOn,
          at: ev.at
        });
        tombstoneDigests.add(tomb);
        continue;
      }

      if (ev.kind === 'fact_delete') {
        const tomb = tombstoneDigest(project, ev.recordId);
        if (!records.has(ev.recordId)) {
          addIssue(issueCounts, 'out_of_order_update');
          withheldEventCount += 1;
          continue;
        }
        records.delete(ev.recordId);
        tombstoneDigests.add(tomb);
        deletedFactCount += 1;
      }
    }

    // Evaluate permission gate against fixedNow and projectActiveRevision.
    if (permission.revoked) {
      addIssue(issueCounts, 'permission_revoked');
      projectWithheld = true;
    } else if (!permission.granted) {
      addIssue(issueCounts, 'permission_missing');
      projectWithheld = true;
    } else {
      if (permission.expiresAt !== null && fixedNow >= permission.expiresAt) {
        addIssue(issueCounts, 'permission_expired');
        projectWithheld = true;
      }
      if (projectActiveRevision === 0 || permission.activeRevision !== projectActiveRevision) {
        addIssue(issueCounts, 'permission_revision_mismatch');
        projectWithheld = true;
      }
    }

    // Evaluate boundary expiry (fixedNow >= expiresAt) for the report view.
    expireRecordsAt(records, fixedNow);
  }

  const issues = [...issueCounts.entries()]
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map(([code, count]) => ({ code, count }));
  const passed = !projectWithheld;
  const sortedTombstones = [...tombstoneDigests].sort(compareAscii);

  const permissionValidForActiveRevision =
    !projectWithheld &&
    permission.granted &&
    !permission.revoked &&
    (permission.expiresAt === null || fixedNow < permission.expiresAt) &&
    projectActiveRevision > 0 &&
    permission.activeRevision === projectActiveRevision;

  if (passed) {
    const activeFacts = serializeActiveFacts(records);
    const lineage = serializeLineage(records, sources);
    const serializedSources = serializeSources(sources);
    const serializedAppliedEvents = serializeAppliedEvents(appliedEvents);
    const replaySnapshot = buildReplaySnapshot({
      project,
      projectActiveRevision,
      lastSeq,
      lastAt,
      permission,
      sources: serializedSources,
      activeFacts,
      lineage,
      tombstoneDigests: sortedTombstones,
      deletedFactCount,
      appliedEvents: serializedAppliedEvents
    });

    let invalidatedFactCount = 0;
    let expiredFactCount = 0;
    let revokedFactCount = 0;
    for (const rec of records.values()) {
      if (rec.status === 'invalidated') invalidatedFactCount += 1;
      else if (rec.status === 'expired') expiredFactCount += 1;
      else if (rec.status === 'revoked') revokedFactCount += 1;
    }

    return {
      version,
      policy: SNAPSHOT_POLICY_ID,
      status: 'measured',
      passed: true,
      adoptionAuthorized: false,
      project,
      fixedNow,
      inputDigest,
      snapshotDigest: replaySnapshot.snapshotDigest,
      projectActiveRevision,
      permission: {
        ...permission,
        validForActiveRevision: permissionValidForActiveRevision
      },
      summary: {
        eventsProcessed: parsedEvents.length,
        duplicateEventCount,
        restartedFromSnapshot,
        sourcesCount: serializedSources.length,
        activeFactCount: activeFacts.length,
        invalidatedFactCount,
        expiredFactCount,
        revokedFactCount,
        deletedFactCount,
        tombstoneCount: sortedTombstones.length,
        withheldEventCount,
        issueCount: issues.length
      },
      activeFacts,
      lineage,
      replaySnapshot,
      issues
    };
  }

  // Project-level withheld fail-closed output: expose zero fact content, zero withheld/foreign metadata,
  // and emit no reusable checkpoint (replaySnapshot: null) so untrustworthy or withheld state never fails open or loses lineage.
  return {
    version,
    policy: SNAPSHOT_POLICY_ID,
    status: 'withheld',
    passed: false,
    adoptionAuthorized: false,
    project,
    fixedNow,
    inputDigest,
    snapshotDigest: null,
    projectActiveRevision,
    permission: {
      ...permission,
      validForActiveRevision: false
    },
    summary: {
      eventsProcessed: parsedEvents.length,
      duplicateEventCount,
      restartedFromSnapshot,
      sourcesCount: 0,
      activeFactCount: 0,
      invalidatedFactCount: 0,
      expiredFactCount: 0,
      revokedFactCount: 0,
      deletedFactCount,
      tombstoneCount: sortedTombstones.length,
      withheldEventCount,
      issueCount: issues.length
    },
    activeFacts: [],
    lineage: [],
    replaySnapshot: null,
    issues
  };
}

export function evaluateProjectSnapshotJson(text) {
  let parsed;
  try {
    parsed = parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: malformed JSON.');
    }
    throw err;
  }
  return evaluateProjectSnapshot(parsed);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) {
      throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: input size limit exceeded.');
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: empty stdin.');
  }
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: UTF-8 BOM is not allowed.');
  }
  try {
    return UTF8_DECODER.decode(combined);
  } catch {
    throw new InvalidProjectSnapshotInputError('Invalid project snapshot input: invalid UTF-8.');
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
      process.stderr.write('Invalid project snapshot input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const text = await readBoundedStdin();
      const report = evaluateProjectSnapshotJson(text);
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.passed ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidProjectSnapshotInputError) {
        process.stderr.write('Invalid project snapshot input.\n');
        process.exitCode = 2;
        return;
      }
      process.stderr.write('Project snapshot validation failed.\n');
      process.exitCode = 2;
    }
  })();
}
