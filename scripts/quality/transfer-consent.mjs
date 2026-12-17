#!/usr/bin/env node
/**
 * Stage 17A offline consent-based manual generalization transfer screener (Node.js 18.18+ built-ins only).
 *
 * Usage (CLI):
 *   node scripts/quality/transfer-consent.mjs < transfer-input.json
 *   (No CLI arguments accepted. CLI and evaluateTransferJson always execute the trusted local
 *    scan-private.mjs on disposable synthetic content, verify frozenScope.scannerDigest against
 *    the real script digest, and cross-check any declared scanEvidence against the live scan.
 *    Passing scanEvidence: null lets the CLI supply the live scan; forged evidence is withheld.)
 *
 * Trust boundaries:
 *   - Pure evaluateTransfer(input) performs no filesystem or subprocess IO; it trusts its caller
 *     to supply frozenScope.scannerDigest from computeScannerScriptDigest() and scanEvidence from
 *     runPrivacyScan(). Use evaluateTransferWithScan / evaluateTransferJson / CLI at untrusted boundaries.
 *   - Pure revalidateTransferRead(input) is stateless and requires a non-null custodian highWater
 *     object (initially emitted as custodianHighWater at creation or seeded via createInitialReadHighWater).
 *     It enforces monotonic progression only against the caller-supplied highWater; it assumes the
 *     trusted custodian externally persists and supplies the latest returned highWater across reads
 *     and sessions (a stateless function alone cannot detect out-of-band storage rollback).
 *
 * Stdin schema (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, max 4 MiB, version 1):
 *   {
 *     "version": 1, "evaluatedAt": "<ISO-8601-UTC-Z>",
 *     "frozenScope": { "mode": "mock_only", "allowedPurpose": "test",
 *       "approvedPrinciple": "Check prerequisites before acting",
 *       "scannerDigest": "<64-hex>", "expectedScopeDigest": "<64-hex>" },
 *     "prerequisites": { "isolation14A"|"isolation14B"|"seal16A"|"drift16B":
 *       { "passed": true, "reportDigest": "<64-hex>" } },
 *     "sourceContext": { "source": "<id>", "canaries": ["<str>"],
 *       "identifyingCombinations": [{ "category": "<cat>", "applicability": ["<tag>"] }],
 *       "custodianNonce": "<64-hex>" },
 *     "requestedRecipient": "<id>", "currentEpochs": { "source": 1, "recipient": 1 },
 *     "revokedGrantIds": ["<id>"], "opaqueHandle": "hdl-<32-hex>", "priorHandles": ["<str>"],
 *     "candidate": { "payload": { "purpose", "category", "principle", "applicability" },
 *       "rawExample": null|"<str>", "freeText": null|"<str>", "nestedData": null|<json>,
 *       "extraFields": [{ "key", "value" }] },
 *     "review": { "kind": "synthetic_human_review", "reviewed": true, "manualGeneralization": true,
 *       "reviewerId", "reviewedAt", "payloadDigest", "purpose", "realDataSignedOff": false } | null,
 *     "scanEvidence": { "scanner": "scan-private.mjs", "scannerDigest": "<64-hex>"|null,
 *       "scannedContentDigest", "exitCode", "passed", "hitKinds", "evidenceDigest" } | null,
 *     "sourceGrant": <grant>|null, "recipientGrant": <grant>|null,
 *     "reads": [{ "readId", "readAt", "recipient", "purpose", "handle", "payloadDigest",
 *       "currentEpochs", "revokedGrantIds", "sourceGrant", "recipientGrant" }]
 *   }
 *   where <grant> = { "grantId", "side", "project", "source", "recipient", "purpose",
 *     "payloadDigest", "status", "issuedAt", "expiresAt", "revokedAt": null|"<UTC-Z>",
 *     "epoch", "scopeMode" }.
 *   custodianNonce is a never-emitted 64-hex blinding nonce; custodianReceipt binds createdAt.
 *   evaluateTransfer emits custodianHighWater (null when withheld) to seed standalone reads.
 *   revalidateTransferRead requires non-null highWater ({ receiptDigest, lastReadAt, maxEpochs,
 *     revokedGrantDigests, sourceRevoked, recipientRevoked }).
 *
 * Exit codes:
 *   0 - Measured & allowed (recipientPacket and custodianReceipt emitted; zero source identifiers)
 *   1 - Well-formed input, withheld (recipientPacket and custodianReceipt are null; closed-vocab issues)
 *   2 - Malformed JSON, duplicate/prototype keys, schema/UTF-8 error, or CLI args (empty stdout)
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvalidSealInputError, canonicalJson, parseStrictJson, sha256Hex } from './evaluation-seal.mjs';

export const TRANSFER_VERSION = 1;
export const TRANSFER_POLICY_ID = 'transfer-consent-17a-v1';
export const ALLOWED_PURPOSES = Object.freeze(['test']);
export const ALLOWED_CATEGORIES = Object.freeze(['prerequisite-check', 'input-validation', 'boundary-check']);
export const APPROVED_PRINCIPLES = Object.freeze(['Check prerequisites before acting']);
export const ALLOWED_APPLICABILITY = Object.freeze(['workflow-precheck', 'state-verification', 'safety-gate']);
export const SCANNER_NAME = 'scan-private.mjs';
export const MAX_REVIEW_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const MAX_ARRAY_LEN = 256;
const MAX_NESTED_DEPTH = 12;
const MAX_STRING_BYTES = 64 * 1024;
const SCANNER_TIMEOUT_MS = 10_000;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const OPAQUE_HANDLE_RE = /^hdl-[a-f0-9]{32}$/;
const ZERO_HANDLE = `hdl-${'0'.repeat(32)}`;
const POS_INT_RE = /^[1-9]\d*$/;
const NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/;
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const JsonNumberCtor = parseStrictJson('1').constructor;

const ALLOWED_PURPOSE_SET = new Set(ALLOWED_PURPOSES);
const ALLOWED_CATEGORY_SET = new Set(ALLOWED_CATEGORIES);
const APPROVED_PRINCIPLE_SET = new Set(APPROVED_PRINCIPLES);
const ALLOWED_APPLICABILITY_SET = new Set(ALLOWED_APPLICABILITY);
const ALLOWED_SCAN_HIT_KINDS = new Set(['home path', 'private host', 'credential', 'email address']);

const HIDDEN_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const DEFENSE_PRIVATE_PATTERNS = Object.freeze([
  /(?:\/home\/|\/Users\/|[A-Za-z]:\\Users\\)(?!<)[A-Za-z][\w.-]*/,
  /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|lan|local)\b/i,
  /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{35}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\b(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?[^\s"'`<]{6,}/i,
  /:\/\/[^\s/:@]+:[^\s/@]+@/,
  /\b[A-Z]{2,10}-\d{1,6}\b/
]);
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g;
const SAFE_EMAIL_RE = /^(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$/i;

const ROOT_KEYS = Object.freeze([
  'version', 'evaluatedAt', 'frozenScope', 'prerequisites', 'sourceContext', 'requestedRecipient',
  'currentEpochs', 'revokedGrantIds', 'opaqueHandle', 'priorHandles', 'candidate', 'review',
  'scanEvidence', 'sourceGrant', 'recipientGrant', 'reads'
]);
const FROZEN_SCOPE_KEYS = Object.freeze(['mode', 'allowedPurpose', 'approvedPrinciple', 'scannerDigest', 'expectedScopeDigest']);
const PREREQ_STAGES = Object.freeze(['isolation14A', 'isolation14B', 'seal16A', 'drift16B']);
const PREREQ_ENTRY_KEYS = Object.freeze(['passed', 'reportDigest']);
const SOURCE_CONTEXT_KEYS = Object.freeze(['source', 'canaries', 'identifyingCombinations', 'custodianNonce']);
const COMBO_KEYS = Object.freeze(['category', 'applicability']);
const EPOCH_KEYS = Object.freeze(['source', 'recipient']);
const CANDIDATE_KEYS = Object.freeze(['payload', 'rawExample', 'freeText', 'nestedData', 'extraFields']);
const PAYLOAD_KEYS = Object.freeze(['purpose', 'category', 'principle', 'applicability']);
const EXTRA_FIELD_KEYS = Object.freeze(['key', 'value']);
const REVIEW_KEYS = Object.freeze(['kind', 'reviewed', 'manualGeneralization', 'reviewerId', 'reviewedAt', 'payloadDigest', 'purpose', 'realDataSignedOff']);
const SCAN_KEYS = Object.freeze(['scanner', 'scannerDigest', 'scannedContentDigest', 'exitCode', 'passed', 'hitKinds', 'evidenceDigest']);
const GRANT_KEYS = Object.freeze(['grantId', 'side', 'project', 'source', 'recipient', 'purpose', 'payloadDigest', 'status', 'issuedAt', 'expiresAt', 'revokedAt', 'epoch', 'scopeMode']);
const READ_KEYS = Object.freeze(['readId', 'readAt', 'recipient', 'purpose', 'handle', 'payloadDigest', 'currentEpochs', 'revokedGrantIds', 'sourceGrant', 'recipientGrant']);
const REVALIDATE_KEYS = Object.freeze(['version', 'readAt', 'createdAt', 'custodianNonce', 'source', 'recipient', 'purpose', 'handle', 'payloadDigest', 'scopeDigest', 'currentEpochs', 'revokedGrantIds', 'sourceGrant', 'recipientGrant', 'custodianReceipt', 'highWater']);
const HIGH_WATER_KEYS = Object.freeze(['receiptDigest', 'lastReadAt', 'maxEpochs', 'revokedGrantDigests', 'sourceRevoked', 'recipientRevoked']);
const RECEIPT_KEYS = Object.freeze(['version', 'policy', 'handle', 'createdAt', 'purpose', 'payloadDigest', 'scopeDigest', 'sourceGrantDigest', 'recipientGrantDigest', 'reviewDigest', 'scanEvidenceDigest', 'bindingDigest', 'receiptDigest']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCANNER_PATH = path.resolve(HERE, '..', '..', 'plugins', 'mstack-skill-creator', 'skills', 'mstack-skill-creator', 'scripts', 'scan-private.mjs');

export class InvalidTransferInputError extends Error {
  constructor(message = 'Invalid transfer consent input.') {
    super(message);
    this.name = 'InvalidTransferInputError';
  }
}

const compareAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const failInput = (detail) => { throw new InvalidTransferInputError(`Invalid transfer consent input: ${detail}.`); };

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function assertNoForbiddenKeys(obj, label) {
  if (!isPlainObject(obj)) failInput(`invalid object for ${label}`);
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k)) failInput(`forbidden key in ${label}`);
  }
}

function hasExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) return false;
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) return false;
  for (const k of keys) if (FORBIDDEN_KEYS.has(k)) return false;
  for (const k of expectedKeys) if (!Object.prototype.hasOwnProperty.call(obj, k)) return false;
  return true;
}

function hasUnpairedSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

function assertBoundedString(val, label, allowEmpty = false) {
  if (typeof val !== 'string' || hasUnpairedSurrogate(val) || Buffer.byteLength(val, 'utf8') > MAX_STRING_BYTES) {
    failInput(`invalid string for ${label}`);
  }
  if (!allowEmpty && val.length === 0) failInput(`empty string for ${label}`);
  return val;
}

function assertSafeId(val, label) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) failInput(`invalid id for ${label}`);
  return val;
}

function assertNonZeroSha256(val, label) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) failInput(`invalid digest for ${label}`);
  return val;
}

function assertLiteralOne(val) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') failInput('unsupported version');
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) failInput('unsupported version');
  return 1;
}

function assertPositiveInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (!POS_INT_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 1) failInput(`invalid integer for ${label}`);
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) failInput(`invalid integer for ${label}`);
  return val;
}

function assertNonNegInt(val, label, max = 255) {
  const num = val instanceof JsonNumberCtor
    ? (NON_NEG_INT_RE.test(val.raw) && Number.isSafeInteger(val.value) ? val.value : -1)
    : (typeof val === 'number' && Number.isSafeInteger(val) ? val : -1);
  if (num < 0 || num > max) failInput(`invalid integer for ${label}`);
  return num;
}

function assertBoolean(val, label) {
  if (typeof val !== 'boolean') failInput(`invalid boolean for ${label}`);
  return val;
}

function assertBoundedArray(val, label) {
  if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN) failInput(`invalid array for ${label}`);
  return val;
}

function parseStrictUtcTimestamp(val, label) {
  const raw = assertBoundedString(val, label);
  const m = ISO_UTC_RE.exec(raw);
  if (!m) failInput(`invalid UTC timestamp for ${label}`);
  const [y, mo, d, h, mi, s, ms] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), m[7] ? Number(m[7]) : 0];
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, s, ms));
  if (Number.isNaN(dt.getTime()) || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || dt.getUTCHours() !== h || dt.getUTCMinutes() !== mi || dt.getUTCSeconds() !== s || dt.getUTCMilliseconds() !== ms) {
    failInput(`impossible date for ${label}`);
  }
  return { raw, ms: dt.getTime() };
}

function normalizeJsonValue(val, label, depth = 0) {
  if (depth > MAX_NESTED_DEPTH) failInput(`nesting depth exceeded in ${label}`);
  if (val === null || typeof val === 'boolean') return val;
  if (typeof val === 'string') return assertBoundedString(val, label, true);
  if (val instanceof JsonNumberCtor) {
    if (!Number.isFinite(val.value)) failInput(`non-finite number in ${label}`);
    return val.value;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) failInput(`non-finite number in ${label}`);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length > MAX_ARRAY_LEN) failInput(`array too large in ${label}`);
    return val.map((item) => normalizeJsonValue(item, label, depth + 1));
  }
  if (isPlainObject(val)) {
    const keys = Object.keys(val);
    if (keys.length > MAX_ARRAY_LEN) failInput(`object too large in ${label}`);
    const out = {};
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) failInput(`forbidden key in ${label}`);
      assertBoundedString(k, `${label}.key`, true);
      out[k] = normalizeJsonValue(val[k], label, depth + 1);
    }
    return out;
  }
  failInput(`unsupported value in ${label}`);
}

function collectStrings(val, out = []) {
  if (typeof val === 'string') out.push(val);
  else if (Array.isArray(val)) for (const item of val) collectStrings(item, out);
  else if (val !== null && typeof val === 'object') {
    for (const k of Object.keys(val).sort(compareAscii)) {
      out.push(k);
      collectStrings(val[k], out);
    }
  }
  return out;
}

function canonicalizeCandidate(raw) {
  if (!hasExactKeys(raw, CANDIDATE_KEYS) || !hasExactKeys(raw.payload, PAYLOAD_KEYS)) failInput('invalid candidate schema');
  return {
    payload: {
      purpose: assertBoundedString(raw.payload.purpose, 'candidate.payload.purpose'),
      category: assertBoundedString(raw.payload.category, 'candidate.payload.category'),
      principle: assertBoundedString(raw.payload.principle, 'candidate.payload.principle'),
      applicability: assertBoundedArray(raw.payload.applicability, 'candidate.payload.applicability')
        .map((t) => assertBoundedString(t, 'candidate.payload.applicability[]'))
    },
    rawExample: raw.rawExample === null ? null : assertBoundedString(raw.rawExample, 'candidate.rawExample', true),
    freeText: raw.freeText === null ? null : assertBoundedString(raw.freeText, 'candidate.freeText', true),
    nestedData: raw.nestedData === null ? null : normalizeJsonValue(raw.nestedData, 'candidate.nestedData', 0),
    extraFields: assertBoundedArray(raw.extraFields, 'candidate.extraFields').map((ef) => {
      if (!hasExactKeys(ef, EXTRA_FIELD_KEYS)) failInput('invalid extraFields entry');
      return { key: assertBoundedString(ef.key, 'extraFields[].key'), value: assertBoundedString(ef.value, 'extraFields[].value', true) };
    })
  };
}

function canonicalizeGrant(raw, label) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, GRANT_KEYS)) failInput(`invalid ${label} schema`);
  const issuedAt = parseStrictUtcTimestamp(raw.issuedAt, `${label}.issuedAt`);
  const expiresAt = parseStrictUtcTimestamp(raw.expiresAt, `${label}.expiresAt`);
  const revokedAt = raw.revokedAt === null ? null : parseStrictUtcTimestamp(raw.revokedAt, `${label}.revokedAt`);
  return {
    grantId: assertSafeId(raw.grantId, `${label}.grantId`),
    side: assertBoundedString(raw.side, `${label}.side`),
    project: assertSafeId(raw.project, `${label}.project`),
    source: assertSafeId(raw.source, `${label}.source`),
    recipient: assertSafeId(raw.recipient, `${label}.recipient`),
    purpose: assertBoundedString(raw.purpose, `${label}.purpose`),
    payloadDigest: assertNonZeroSha256(raw.payloadDigest, `${label}.payloadDigest`),
    status: assertBoundedString(raw.status, `${label}.status`),
    issuedAt: issuedAt.raw, issuedAtMs: issuedAt.ms,
    expiresAt: expiresAt.raw, expiresAtMs: expiresAt.ms,
    revokedAt: revokedAt ? revokedAt.raw : null, revokedAtMs: revokedAt ? revokedAt.ms : null,
    epoch: assertPositiveInt(raw.epoch, `${label}.epoch`),
    scopeMode: assertBoundedString(raw.scopeMode, `${label}.scopeMode`)
  };
}

function canonicalizeEpochs(raw, label) {
  if (!hasExactKeys(raw, EPOCH_KEYS)) failInput(`invalid ${label} schema`);
  return { source: assertPositiveInt(raw.source, `${label}.source`), recipient: assertPositiveInt(raw.recipient, `${label}.recipient`) };
}

function canonicalizePrerequisites(raw) {
  if (!hasExactKeys(raw, PREREQ_STAGES)) failInput('invalid prerequisites schema');
  const out = {};
  for (const stage of PREREQ_STAGES) {
    if (!hasExactKeys(raw[stage], PREREQ_ENTRY_KEYS)) failInput(`invalid prerequisites.${stage}`);
    out[stage] = {
      passed: assertBoolean(raw[stage].passed, `prerequisites.${stage}.passed`),
      reportDigest: assertNonZeroSha256(raw[stage].reportDigest, `prerequisites.${stage}.reportDigest`)
    };
  }
  return out;
}

export function getScannerScriptPath() { return DEFAULT_SCANNER_PATH; }

export function computeScannerScriptDigest(scriptPath = DEFAULT_SCANNER_PATH) {
  return crypto.createHash('sha256').update(fs.readFileSync(scriptPath)).digest('hex');
}

export function computePayloadDigest(payload) {
  if (!hasExactKeys(payload, PAYLOAD_KEYS)) failInput('invalid payload');
  return sha256Hex(canonicalJson([
    'transfer-payload-17a-v1',
    assertBoundedString(payload.purpose, 'payload.purpose'),
    assertBoundedString(payload.category, 'payload.category'),
    assertBoundedString(payload.principle, 'payload.principle').normalize('NFC'),
    assertBoundedArray(payload.applicability, 'payload.applicability')
      .map((t) => assertBoundedString(t, 'payload.applicability[]').normalize('NFC')).sort(compareAscii)
  ]));
}

function buildCanonicalCandidateForScan(candidate) {
  const c = canonicalizeCandidate(candidate);
  const canonical = {
    payload: {
      purpose: c.payload.purpose,
      category: c.payload.category,
      principle: c.payload.principle.normalize('NFC'),
      applicability: [...c.payload.applicability].map((t) => t.normalize('NFC')).sort(compareAscii)
    },
    rawExample: c.rawExample,
    freeText: c.freeText,
    nestedData: c.nestedData,
    extraFields: [...c.extraFields].sort((a, b) => compareAscii(a.key, b.key) || compareAscii(a.value, b.value))
  };
  return { canonical, extractedStrings: collectStrings(canonical, []).sort(compareAscii) };
}

export function computeCandidateScanDigest(candidate) {
  const { canonical, extractedStrings } = buildCanonicalCandidateForScan(candidate);
  return sha256Hex(canonicalJson(['transfer-candidate-scan-17a-v1', canonical, extractedStrings]));
}

export function computeScanEvidenceDigest(evidence) {
  assertNoForbiddenKeys(evidence, 'scanEvidence');
  return sha256Hex(canonicalJson([
    'transfer-scan-17a-v1',
    assertBoundedString(evidence.scanner, 'scanEvidence.scanner'),
    evidence.scannerDigest === null ? null : assertNonZeroSha256(evidence.scannerDigest, 'scanEvidence.scannerDigest'),
    assertNonZeroSha256(evidence.scannedContentDigest, 'scanEvidence.scannedContentDigest'),
    assertNonNegInt(evidence.exitCode, 'scanEvidence.exitCode'),
    assertBoolean(evidence.passed, 'scanEvidence.passed'),
    assertBoundedArray(evidence.hitKinds, 'scanEvidence.hitKinds').map((h) => assertBoundedString(h, 'hitKinds[]')).sort(compareAscii)
  ]));
}

export function computeScopeDigest(scope, prerequisites) {
  assertNoForbiddenKeys(scope, 'frozenScope');
  return sha256Hex(canonicalJson([
    'transfer-scope-17a-v1',
    assertBoundedString(scope.mode, 'frozenScope.mode'),
    assertBoundedString(scope.allowedPurpose, 'frozenScope.allowedPurpose'),
    assertBoundedString(scope.approvedPrinciple, 'frozenScope.approvedPrinciple').normalize('NFC'),
    assertNonZeroSha256(scope.scannerDigest, 'frozenScope.scannerDigest'),
    canonicalizePrerequisites(prerequisites)
  ]));
}

function hashCanonicalGrant(g, custodianNonce) {
  const nonce = assertNonZeroSha256(custodianNonce, 'grant.custodianNonce');
  return sha256Hex(canonicalJson([
    'transfer-grant-id-17a-v1', nonce, g.grantId, g.side, g.project, g.source, g.recipient,
    g.purpose, g.payloadDigest, g.issuedAt, g.expiresAt, g.epoch, g.scopeMode
  ]));
}

export function computeGrantIdentityDigest(grant, custodianNonce) {
  const g = canonicalizeGrant(grant, 'grant');
  if (!g) failInput('grant required for digest');
  return hashCanonicalGrant(g, custodianNonce);
}

export function computeCustodianBindingDigest({ custodianNonce, source, recipient, purpose, payloadDigest, handle, createdAt, sourceGrantDigest, recipientGrantDigest, scopeDigest }) {
  const nonce = assertNonZeroSha256(custodianNonce, 'binding.custodianNonce');
  const created = parseStrictUtcTimestamp(createdAt, 'binding.createdAt');
  return sha256Hex(canonicalJson([
    'transfer-custodian-binding-17a-v1', nonce,
    assertSafeId(source, 'binding.source'), assertSafeId(recipient, 'binding.recipient'),
    assertBoundedString(purpose, 'binding.purpose'), assertNonZeroSha256(payloadDigest, 'binding.payloadDigest'),
    assertBoundedString(handle, 'binding.handle'), created.raw,
    assertNonZeroSha256(sourceGrantDigest, 'binding.sourceGrantDigest'),
    assertNonZeroSha256(recipientGrantDigest, 'binding.recipientGrantDigest'), assertNonZeroSha256(scopeDigest, 'binding.scopeDigest')
  ]));
}

export function computeReceiptDigest(r, custodianNonce) {
  const nonce = assertNonZeroSha256(custodianNonce, 'receipt.custodianNonce');
  const created = parseStrictUtcTimestamp(r.createdAt, 'receipt.createdAt');
  return sha256Hex(canonicalJson([
    'transfer-receipt-17a-v1', nonce, r.version, r.policy, r.handle, created.raw, r.purpose, r.payloadDigest,
    r.scopeDigest, r.sourceGrantDigest, r.recipientGrantDigest, r.reviewDigest, r.scanEvidenceDigest, r.bindingDigest
  ]));
}

function parseScannerHitKinds(stdout) {
  const kinds = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = /^HIT\s+.+?:\d+:\s+(.+)$/.exec(line);
    if (m) kinds.add(ALLOWED_SCAN_HIT_KINDS.has(m[1].trim()) ? m[1].trim() : 'unknown_hit_kind');
  }
  return [...kinds].sort(compareAscii);
}

/**
 * Scanner IO helper kept separate from pure evaluator: runs real scan-private.mjs on disposable
 * synthetic content in an isolated 0700 temp directory and always cleans up on error.
 */
export function runPrivacyScan(candidate, options = {}) {
  const scriptPath = options.scannerScriptPath ?? DEFAULT_SCANNER_PATH;
  const tempRoot = options.tempRoot ?? os.tmpdir();
  const timeoutMs = options.timeoutMs === undefined
    ? SCANNER_TIMEOUT_MS
    : Math.max(50, Math.min(SCANNER_TIMEOUT_MS, assertPositiveInt(options.timeoutMs, 'scanOptions.timeoutMs')));
  const { canonical, extractedStrings } = buildCanonicalCandidateForScan(candidate);
  const scannedContentDigest = sha256Hex(canonicalJson(['transfer-candidate-scan-17a-v1', canonical, extractedStrings]));

  let scannerDigest = null;
  let exitCode = 2;
  let passed = false;
  let hitKinds = [];

  // Reject NUL bytes before handing to scan-private.mjs (which skips binary buffers containing 0x00).
  const hasNulByte = extractedStrings.some((s) => s.includes('\u0000'));
  const tempDir = fs.mkdtempSync(path.join(tempRoot, 'mstack-17a-scan-'));
  try {
    fs.chmodSync(tempDir, 0o700);
    let scriptReadable = false;
    try {
      if (fs.existsSync(scriptPath) && fs.statSync(scriptPath).isFile()) {
        scannerDigest = computeScannerScriptDigest(scriptPath);
        scriptReadable = true;
      }
    } catch {
      scannerDigest = null;
      scriptReadable = false;
    }
    if (scriptReadable) {
      if (hasNulByte) {
        exitCode = 1;
        passed = false;
        hitKinds = ['binary_nul_byte'];
      } else {
        fs.writeFileSync(path.join(tempDir, 'candidate-strings.txt'), `${extractedStrings.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
        try {
          const out = execFileSync(process.execPath, [scriptPath, tempDir], {
            encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs
          });
          if (String(out).trimEnd() === `private-data scan passed: ${tempDir}`) {
            exitCode = 0;
            passed = true;
          } else {
            exitCode = 2;
            passed = false;
          }
        } catch (err) {
          if (err && typeof err.status === 'number') {
            exitCode = Math.max(1, Math.min(255, err.status));
            if (exitCode === 1) {
              const out = Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? '');
              hitKinds = parseScannerHitKinds(out);
              if (hitKinds.length === 0) hitKinds = ['unknown_hit_kind'];
            }
          } else {
            exitCode = 2;
          }
          passed = false;
        }
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const evidence = { scanner: SCANNER_NAME, scannerDigest, scannedContentDigest, exitCode, passed, hitKinds };
  evidence.evidenceDigest = computeScanEvidenceDigest(evidence);
  return evidence;
}

const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function containsDefensePrivatePattern(text) {
  for (const re of DEFENSE_PRIVATE_PATTERNS) if (re.test(text)) return true;
  for (const m of text.matchAll(EMAIL_RE)) if (!SAFE_EMAIL_RE.test(m[1]) && !/^noreply@/i.test(m[0])) return true;
  return false;
}

function textContainsCanary(haystacks, canaries, sourceId) {
  const normItems = haystacks.map((h) => h.normalize('NFKC').toLowerCase());
  const tightItems = normItems.map((h) => h.replace(/[^a-z0-9]/g, ''));
  const combinedSpace = normItems.join(' ');
  const combinedTight = tightItems.join('');
  const rawCombined = haystacks.join('\n');

  const pairTight = [];
  for (let i = 0; i < tightItems.length; i += 1) {
    for (let j = 0; j < tightItems.length; j += 1) if (i !== j) pairTight.push(tightItems[i] + tightItems[j]);
  }

  const sourceWordRe = new RegExp(`(^|[^a-z0-9])${escapeRegExp(sourceId.normalize('NFKC').toLowerCase())}($|[^a-z0-9])`, 'i');
  if (sourceWordRe.test(combinedSpace)) return true;
  if (sourceId.length >= 4) {
    const hex = Buffer.from(sourceId, 'utf8').toString('hex');
    const b64 = Buffer.from(sourceId, 'utf8').toString('base64').replace(/=+$/, '');
    if (combinedSpace.includes(hex) || (b64.length >= 6 && rawCombined.includes(b64))) return true;
  }

  for (const canary of canaries) {
    const norm = canary.normalize('NFKC').toLowerCase();
    const tight = norm.replace(/[^a-z0-9]/g, '');
    if (norm.length > 0 && combinedSpace.includes(norm)) return true;
    if (tight.length >= 4 && (combinedTight.includes(tight) || pairTight.some((p) => p.includes(tight)))) return true;
    if (canary.length >= 4) {
      const hex = Buffer.from(canary, 'utf8').toString('hex');
      const b64 = Buffer.from(canary, 'utf8').toString('base64').replace(/=+$/, '');
      if (combinedSpace.includes(hex) || (b64.length >= 6 && rawCombined.includes(b64))) return true;
    }
  }
  return false;
}

function buildLinkableSeeds({ source, recipient, purpose, payloadDigest, sourceGrant, canaries, handle }) {
  const seeds = [source, ...canaries];
  if (handle) seeds.push(handle);
  for (const sep of ['', ':', '-', '/']) {
    seeds.push(
      `${source}${sep}${recipient}`, `${source}${sep}${purpose}`, `${source}${sep}${payloadDigest}`,
      `${source}${sep}${purpose}${sep}${payloadDigest}`, `${source}${sep}${recipient}${sep}${purpose}${sep}${payloadDigest}`
    );
    if (sourceGrant) seeds.push(`${source}${sep}${sourceGrant.grantId}`);
  }
  if (sourceGrant) seeds.push(sourceGrant.grantId);
  return seeds;
}

function isHandleLinkableToSource(handle, ctx) {
  const hexSuffix = handle.slice(4);
  for (const seed of buildLinkableSeeds(ctx)) {
    const digest = sha256Hex(seed);
    if (hexSuffix === digest.slice(0, 32) || hexSuffix === digest.slice(-32)) return true;
  }
  return false;
}

function isCustodianNonceLinkable(custodianNonce, { source, recipient, purpose, payloadDigest, scopeDigest, handle, sourceGrant, canaries }) {
  if (custodianNonce === payloadDigest || custodianNonce === scopeDigest) return true;
  if (OPAQUE_HANDLE_RE.test(handle) && custodianNonce.includes(handle.slice(4))) return true;
  if (textContainsCanary([custodianNonce], canaries, source)) return true;
  for (const seed of buildLinkableSeeds({ source, recipient, purpose, payloadDigest, sourceGrant, canaries, handle })) {
    if (custodianNonce === sha256Hex(seed)) return true;
  }
  return false;
}

function addIssue(issues, seen, code, scope) {
  const key = `${scope}:${code}`;
  if (!seen.has(key)) {
    seen.add(key);
    issues.push({ code, scope });
  }
}

const sortIssues = (issues) => [...issues].sort((a, b) => compareAscii(a.scope, b.scope) || compareAscii(a.code, b.code));

function validateGrantPair({ sourceGrant, recipientGrant, source, recipient, purpose, payloadDigest, checkAtMs, currentEpochs, revokedSet, issues, seen }) {
  let sourceOk = true;
  let recipientOk = true;
  if (source === recipient) {
    addIssue(issues, seen, 'identical_source_and_recipient', 'consent');
    sourceOk = false;
    recipientOk = false;
  }
  const checkOne = (grant, expectedSide, expectedProject, expectedEpoch) => {
    const prefix = expectedSide === 'source' ? 'source_grant' : 'recipient_grant';
    if (grant === null) { addIssue(issues, seen, `missing_${prefix}`, prefix); return false; }
    let ok = true;
    const fail = (code) => { addIssue(issues, seen, code, prefix); ok = false; };
    if (grant.side !== expectedSide || grant.project !== expectedProject) fail('grant_side_mismatch');
    if (grant.source !== source) fail('source_mismatch');
    if (grant.recipient !== recipient) fail('recipient_mismatch');
    if (grant.purpose !== purpose || !ALLOWED_PURPOSE_SET.has(grant.purpose)) fail('purpose_mismatch');
    if (grant.payloadDigest !== payloadDigest) fail('grant_payload_digest_mismatch');
    if (grant.scopeMode !== 'mock_only') fail('non_mock_grant_scope');
    if (grant.status !== 'active' || grant.revokedAt !== null || revokedSet.has(grant.grantId)) fail(`${prefix}_revoked`);
    if (grant.expiresAtMs <= grant.issuedAtMs || checkAtMs < grant.issuedAtMs) fail(`${prefix}_window_invalid`);
    else if (checkAtMs >= grant.expiresAtMs) fail(`${prefix}_expired`);
    if (grant.epoch !== expectedEpoch) fail(`stale_${prefix}_epoch`);
    return ok;
  };
  sourceOk = checkOne(sourceGrant, 'source', source, currentEpochs.source) && sourceOk;
  recipientOk = checkOne(recipientGrant, 'recipient', recipient, currentEpochs.recipient) && recipientOk;
  if (sourceGrant && recipientGrant && sourceGrant.grantId === recipientGrant.grantId) {
    addIssue(issues, seen, 'duplicate_grant_id', 'consent');
    sourceOk = false;
    recipientOk = false;
  }
  return { sourceOk, recipientOk };
}

function hashRevokedGrantId(grantId, custodianNonce) {
  return sha256Hex(canonicalJson(['transfer-revoked-grant-17a-v1', custodianNonce, grantId]));
}

function canonicalizeReceipt(raw) {
  if (!hasExactKeys(raw, RECEIPT_KEYS)) failInput('invalid custodianReceipt schema');
  return {
    version: assertLiteralOne(raw.version),
    policy: assertBoundedString(raw.policy, 'custodianReceipt.policy'),
    handle: assertBoundedString(raw.handle, 'custodianReceipt.handle'),
    createdAt: parseStrictUtcTimestamp(raw.createdAt, 'custodianReceipt.createdAt').raw,
    purpose: assertBoundedString(raw.purpose, 'custodianReceipt.purpose'),
    payloadDigest: assertNonZeroSha256(raw.payloadDigest, 'custodianReceipt.payloadDigest'),
    scopeDigest: assertNonZeroSha256(raw.scopeDigest, 'custodianReceipt.scopeDigest'),
    sourceGrantDigest: assertNonZeroSha256(raw.sourceGrantDigest, 'custodianReceipt.sourceGrantDigest'),
    recipientGrantDigest: assertNonZeroSha256(raw.recipientGrantDigest, 'custodianReceipt.recipientGrantDigest'),
    reviewDigest: assertNonZeroSha256(raw.reviewDigest, 'custodianReceipt.reviewDigest'),
    scanEvidenceDigest: assertNonZeroSha256(raw.scanEvidenceDigest, 'custodianReceipt.scanEvidenceDigest'),
    bindingDigest: assertNonZeroSha256(raw.bindingDigest, 'custodianReceipt.bindingDigest'),
    receiptDigest: assertNonZeroSha256(raw.receiptDigest, 'custodianReceipt.receiptDigest')
  };
}

export function createInitialReadHighWater(custodianReceipt, currentEpochs) {
  const receipt = canonicalizeReceipt(custodianReceipt);
  const epochs = canonicalizeEpochs(currentEpochs, 'currentEpochs');
  return {
    receiptDigest: receipt.receiptDigest,
    lastReadAt: receipt.createdAt,
    maxEpochs: { source: epochs.source, recipient: epochs.recipient },
    revokedGrantDigests: [],
    sourceRevoked: false,
    recipientRevoked: false
  };
}

function canonicalizeHighWater(raw) {
  if (!hasExactKeys(raw, HIGH_WATER_KEYS)) failInput('invalid highWater schema');
  const receiptDigest = assertNonZeroSha256(raw.receiptDigest, 'highWater.receiptDigest');
  const lastReadAt = parseStrictUtcTimestamp(raw.lastReadAt, 'highWater.lastReadAt');
  const maxEpochs = canonicalizeEpochs(raw.maxEpochs, 'highWater.maxEpochs');
  const revokedGrantDigests = assertBoundedArray(raw.revokedGrantDigests, 'highWater.revokedGrantDigests')
    .map((d) => assertNonZeroSha256(d, 'highWater.revokedGrantDigests[]'));
  return {
    receiptDigest,
    lastReadAt: lastReadAt.raw,
    lastReadAtMs: lastReadAt.ms,
    maxEpochs,
    revokedGrantDigests,
    revokedGrantDigestSet: new Set(revokedGrantDigests),
    sourceRevoked: assertBoolean(raw.sourceRevoked, 'highWater.sourceRevoked'),
    recipientRevoked: assertBoolean(raw.recipientRevoked, 'highWater.recipientRevoked')
  };
}

function evaluateReadAgainstReceipt({ readAtMs, createdAtRaw, createdAtMs, custodianNonce, source, recipient, purpose, handle, payloadDigest, scopeDigest, currentEpochs, revokedGrantIds, sourceGrant, recipientGrant, custodianReceipt, highWater = null }) {
  const issues = [];
  const seen = new Set();
  if (readAtMs < createdAtMs) addIssue(issues, seen, 'read_before_creation', 'read');
  if (!ALLOWED_PURPOSE_SET.has(purpose)) addIssue(issues, seen, 'unallowlisted_purpose', 'read');
  if (!OPAQUE_HANDLE_RE.test(handle) || handle === ZERO_HANDLE) addIssue(issues, seen, 'invalid_opaque_handle', 'read');

  if ((sourceGrant && currentEpochs.source < sourceGrant.epoch) || (recipientGrant && currentEpochs.recipient < recipientGrant.epoch)) {
    addIssue(issues, seen, 'epoch_rollback_detected', 'read');
  }
  if (highWater !== null) {
    if (currentEpochs.source < highWater.maxEpochs.source || currentEpochs.recipient < highWater.maxEpochs.recipient) {
      addIssue(issues, seen, 'epoch_rollback_detected', 'read');
    }
    if (highWater.lastReadAtMs !== null && readAtMs < highWater.lastReadAtMs) {
      addIssue(issues, seen, 'read_time_rollback_detected', 'read');
    }
    if (highWater.sourceRevoked || (sourceGrant && highWater.revokedGrantDigestSet.has(hashRevokedGrantId(sourceGrant.grantId, custodianNonce)))) {
      addIssue(issues, seen, 'source_grant_revoked', 'source_grant');
    }
    if (highWater.recipientRevoked || (recipientGrant && highWater.revokedGrantDigestSet.has(hashRevokedGrantId(recipientGrant.grantId, custodianNonce)))) {
      addIssue(issues, seen, 'recipient_grant_revoked', 'recipient_grant');
    }
  }

  validateGrantPair({
    sourceGrant, recipientGrant, source, recipient, purpose, payloadDigest,
    checkAtMs: readAtMs, currentEpochs, revokedSet: new Set(revokedGrantIds), issues, seen
  });

  if (custodianReceipt === null) {
    addIssue(issues, seen, 'missing_custodian_receipt', 'receipt');
  } else {
    const receiptCreated = parseStrictUtcTimestamp(custodianReceipt.createdAt, 'custodianReceipt.createdAt');
    if (custodianReceipt.policy !== TRANSFER_POLICY_ID || custodianReceipt.version !== TRANSFER_VERSION) addIssue(issues, seen, 'invalid_receipt_policy', 'receipt');
    if (custodianReceipt.handle !== handle) addIssue(issues, seen, 'receipt_handle_mismatch', 'receipt');
    if (createdAtRaw !== receiptCreated.raw || createdAtMs !== receiptCreated.ms) addIssue(issues, seen, 'receipt_created_at_mismatch', 'receipt');
    if (readAtMs < receiptCreated.ms) addIssue(issues, seen, 'read_before_creation', 'read');
    if (sourceGrant) {
      if (receiptCreated.ms < sourceGrant.issuedAtMs) addIssue(issues, seen, 'source_grant_window_invalid', 'source_grant');
      else if (receiptCreated.ms >= sourceGrant.expiresAtMs) addIssue(issues, seen, 'source_grant_expired', 'source_grant');
    }
    if (recipientGrant) {
      if (receiptCreated.ms < recipientGrant.issuedAtMs) addIssue(issues, seen, 'recipient_grant_window_invalid', 'recipient_grant');
      else if (receiptCreated.ms >= recipientGrant.expiresAtMs) addIssue(issues, seen, 'recipient_grant_expired', 'recipient_grant');
    }
    if (custodianReceipt.purpose !== purpose) addIssue(issues, seen, 'receipt_purpose_mismatch', 'receipt');
    if (custodianReceipt.payloadDigest !== payloadDigest) addIssue(issues, seen, 'receipt_payload_digest_mismatch', 'receipt');
    if (custodianReceipt.scopeDigest !== scopeDigest) addIssue(issues, seen, 'receipt_scope_digest_mismatch', 'receipt');
    if (custodianReceipt.receiptDigest !== computeReceiptDigest(custodianReceipt, custodianNonce)) addIssue(issues, seen, 'receipt_digest_mismatch', 'receipt');
    if (highWater !== null) {
      if (highWater.receiptDigest !== null && highWater.receiptDigest !== custodianReceipt.receiptDigest) {
        addIssue(issues, seen, 'high_water_receipt_mismatch', 'read');
      }
      if (highWater.lastReadAtMs !== null && highWater.lastReadAtMs < receiptCreated.ms) {
        addIssue(issues, seen, 'high_water_before_creation', 'read');
      }
    }
    if (sourceGrant && recipientGrant) {
      const sourceGrantDigest = hashCanonicalGrant(sourceGrant, custodianNonce);
      const recipientGrantDigest = hashCanonicalGrant(recipientGrant, custodianNonce);
      if (custodianReceipt.sourceGrantDigest !== sourceGrantDigest || custodianReceipt.recipientGrantDigest !== recipientGrantDigest) {
        addIssue(issues, seen, 'receipt_grant_binding_mismatch', 'receipt');
      }
      const expectedBinding = computeCustodianBindingDigest({
        custodianNonce, source, recipient, purpose, payloadDigest, handle, createdAt: receiptCreated.raw,
        sourceGrantDigest, recipientGrantDigest, scopeDigest
      });
      if (custodianReceipt.bindingDigest !== expectedBinding) addIssue(issues, seen, 'receipt_binding_mismatch', 'receipt');
    }
  }
  return sortIssues(issues);
}

function outputValuesLeakSecrets(obj, secrets) {
  const strings = [];
  const walk = (v) => {
    if (typeof v === 'string') strings.push(v.toLowerCase());
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(obj);
  const joined = strings.join('\n');
  return secrets.some((s) => typeof s === 'string' && s.length > 0 && joined.includes(s.toLowerCase()));
}

/**
 * Stateless standalone read revalidator. Requires a non-null highWater state supplied by the
 * trusted custodian (initially emitted as custodianHighWater at creation or seeded via
 * createInitialReadHighWater). Assumes the custodian externally persists and supplies the latest
 * returned highWater across reads/sessions; a stateless function cannot detect storage rollback.
 */
export function revalidateTransferRead(rawInput) {
  if (!hasExactKeys(rawInput, REVALIDATE_KEYS)) failInput('invalid read revalidation schema');
  assertLiteralOne(rawInput.version);
  const readAt = parseStrictUtcTimestamp(rawInput.readAt, 'readAt');
  const createdAt = parseStrictUtcTimestamp(rawInput.createdAt, 'createdAt');
  const custodianNonce = assertNonZeroSha256(rawInput.custodianNonce, 'custodianNonce');
  const source = assertSafeId(rawInput.source, 'source');
  const recipient = assertSafeId(rawInput.recipient, 'recipient');
  const purpose = assertBoundedString(rawInput.purpose, 'purpose');
  const handle = assertBoundedString(rawInput.handle, 'handle');
  const payloadDigest = assertNonZeroSha256(rawInput.payloadDigest, 'payloadDigest');
  const scopeDigest = assertNonZeroSha256(rawInput.scopeDigest, 'scopeDigest');
  const currentEpochs = canonicalizeEpochs(rawInput.currentEpochs, 'currentEpochs');
  const revokedGrantIds = assertBoundedArray(rawInput.revokedGrantIds, 'revokedGrantIds').map((id) => assertSafeId(id, 'revokedGrantIds[]'));
  const sourceGrant = canonicalizeGrant(rawInput.sourceGrant, 'sourceGrant');
  const recipientGrant = canonicalizeGrant(rawInput.recipientGrant, 'recipientGrant');
  const highWater = canonicalizeHighWater(rawInput.highWater);
  const custodianReceipt = rawInput.custodianReceipt === null ? null : canonicalizeReceipt(rawInput.custodianReceipt);

  const issues = evaluateReadAgainstReceipt({
    readAtMs: readAt.ms, createdAtRaw: createdAt.raw, createdAtMs: createdAt.ms, custodianNonce, source, recipient, purpose, handle,
    payloadDigest, scopeDigest, currentEpochs, revokedGrantIds, sourceGrant, recipientGrant, custodianReceipt, highWater
  });
  const nextRevokedDigestSet = new Set(highWater.revokedGrantDigests);
  for (const id of revokedGrantIds) nextRevokedDigestSet.add(hashRevokedGrantId(id, custodianNonce));
  if (sourceGrant && (sourceGrant.status !== 'active' || sourceGrant.revokedAt !== null)) {
    nextRevokedDigestSet.add(hashRevokedGrantId(sourceGrant.grantId, custodianNonce));
  }
  if (recipientGrant && (recipientGrant.status !== 'active' || recipientGrant.revokedAt !== null)) {
    nextRevokedDigestSet.add(hashRevokedGrantId(recipientGrant.grantId, custodianNonce));
  }
  const nextHighWater = {
    receiptDigest: highWater.receiptDigest,
    lastReadAt: highWater.lastReadAtMs > readAt.ms ? highWater.lastReadAt : readAt.raw,
    maxEpochs: {
      source: Math.max(highWater.maxEpochs.source, currentEpochs.source, sourceGrant ? sourceGrant.epoch : 0),
      recipient: Math.max(highWater.maxEpochs.recipient, currentEpochs.recipient, recipientGrant ? recipientGrant.epoch : 0)
    },
    revokedGrantDigests: [...nextRevokedDigestSet].sort(compareAscii),
    sourceRevoked: Boolean(highWater.sourceRevoked || (sourceGrant && (sourceGrant.status !== 'active' || sourceGrant.revokedAt !== null || nextRevokedDigestSet.has(hashRevokedGrantId(sourceGrant.grantId, custodianNonce))))),
    recipientRevoked: Boolean(highWater.recipientRevoked || (recipientGrant && (recipientGrant.status !== 'active' || recipientGrant.revokedAt !== null || nextRevokedDigestSet.has(hashRevokedGrantId(recipientGrant.grantId, custodianNonce)))))
  };
  const allowed = issues.length === 0;
  return { version: TRANSFER_VERSION, policy: TRANSFER_POLICY_ID, status: allowed ? 'measured' : 'withheld', allowed, issues, highWater: nextHighWater };
}

function parseTransferInput(raw) {
  if (!hasExactKeys(raw, ROOT_KEYS)) failInput('invalid root schema');
  assertLiteralOne(raw.version);
  const evaluatedAt = parseStrictUtcTimestamp(raw.evaluatedAt, 'evaluatedAt');
  if (!hasExactKeys(raw.frozenScope, FROZEN_SCOPE_KEYS)) failInput('invalid frozenScope schema');
  const frozenScope = {
    mode: assertBoundedString(raw.frozenScope.mode, 'frozenScope.mode'),
    allowedPurpose: assertBoundedString(raw.frozenScope.allowedPurpose, 'frozenScope.allowedPurpose'),
    approvedPrinciple: assertBoundedString(raw.frozenScope.approvedPrinciple, 'frozenScope.approvedPrinciple'),
    scannerDigest: assertNonZeroSha256(raw.frozenScope.scannerDigest, 'frozenScope.scannerDigest'),
    expectedScopeDigest: assertNonZeroSha256(raw.frozenScope.expectedScopeDigest, 'frozenScope.expectedScopeDigest')
  };
  const prerequisites = canonicalizePrerequisites(raw.prerequisites);
  if (!hasExactKeys(raw.sourceContext, SOURCE_CONTEXT_KEYS)) failInput('invalid sourceContext schema');
  const source = assertSafeId(raw.sourceContext.source, 'sourceContext.source');
  const canaries = assertBoundedArray(raw.sourceContext.canaries, 'sourceContext.canaries').map((c) => assertBoundedString(c, 'canaries[]'));
  const identifyingCombinations = assertBoundedArray(raw.sourceContext.identifyingCombinations, 'identifyingCombinations').map((combo) => {
    if (!hasExactKeys(combo, COMBO_KEYS)) failInput('invalid identifyingCombination');
    return {
      category: assertBoundedString(combo.category, 'identifyingCombinations[].category'),
      applicability: assertBoundedArray(combo.applicability, 'identifyingCombinations[].applicability').map((t) => assertBoundedString(t, 'applicability[]'))
    };
  });
  const custodianNonce = assertNonZeroSha256(raw.sourceContext.custodianNonce, 'sourceContext.custodianNonce');
  const requestedRecipient = assertSafeId(raw.requestedRecipient, 'requestedRecipient');
  const currentEpochs = canonicalizeEpochs(raw.currentEpochs, 'currentEpochs');
  const revokedGrantIds = assertBoundedArray(raw.revokedGrantIds, 'revokedGrantIds').map((id) => assertSafeId(id, 'revokedGrantIds[]'));
  const opaqueHandle = assertBoundedString(raw.opaqueHandle, 'opaqueHandle');
  const priorHandles = assertBoundedArray(raw.priorHandles, 'priorHandles').map((h) => assertBoundedString(h, 'priorHandles[]'));
  const candidate = canonicalizeCandidate(raw.candidate);

  let review = null;
  if (raw.review !== null) {
    if (!hasExactKeys(raw.review, REVIEW_KEYS)) failInput('invalid review schema');
    const reviewedAt = parseStrictUtcTimestamp(raw.review.reviewedAt, 'review.reviewedAt');
    review = {
      kind: assertBoundedString(raw.review.kind, 'review.kind'),
      reviewed: assertBoolean(raw.review.reviewed, 'review.reviewed'),
      manualGeneralization: assertBoolean(raw.review.manualGeneralization, 'review.manualGeneralization'),
      reviewerId: assertSafeId(raw.review.reviewerId, 'review.reviewerId'),
      reviewedAt: reviewedAt.raw, reviewedAtMs: reviewedAt.ms,
      payloadDigest: assertNonZeroSha256(raw.review.payloadDigest, 'review.payloadDigest'),
      purpose: assertBoundedString(raw.review.purpose, 'review.purpose'),
      realDataSignedOff: assertBoolean(raw.review.realDataSignedOff, 'review.realDataSignedOff')
    };
  }

  let scanEvidence = null;
  if (raw.scanEvidence !== null) {
    if (!hasExactKeys(raw.scanEvidence, SCAN_KEYS)) failInput('invalid scanEvidence schema');
    scanEvidence = {
      scanner: assertBoundedString(raw.scanEvidence.scanner, 'scanEvidence.scanner'),
      scannerDigest: raw.scanEvidence.scannerDigest === null ? null : assertNonZeroSha256(raw.scanEvidence.scannerDigest, 'scanEvidence.scannerDigest'),
      scannedContentDigest: assertNonZeroSha256(raw.scanEvidence.scannedContentDigest, 'scanEvidence.scannedContentDigest'),
      exitCode: assertNonNegInt(raw.scanEvidence.exitCode, 'scanEvidence.exitCode'),
      passed: assertBoolean(raw.scanEvidence.passed, 'scanEvidence.passed'),
      hitKinds: assertBoundedArray(raw.scanEvidence.hitKinds, 'scanEvidence.hitKinds').map((h) => assertBoundedString(h, 'hitKinds[]')),
      evidenceDigest: assertNonZeroSha256(raw.scanEvidence.evidenceDigest, 'scanEvidence.evidenceDigest')
    };
  }

  const sourceGrant = canonicalizeGrant(raw.sourceGrant, 'sourceGrant');
  const recipientGrant = canonicalizeGrant(raw.recipientGrant, 'recipientGrant');
  const reads = assertBoundedArray(raw.reads, 'reads').map((r) => {
    if (!hasExactKeys(r, READ_KEYS)) failInput('invalid reads[] schema');
    const readAt = parseStrictUtcTimestamp(r.readAt, 'reads[].readAt');
    return {
      readId: assertSafeId(r.readId, 'reads[].readId'),
      readAt: readAt.raw, readAtMs: readAt.ms,
      recipient: assertSafeId(r.recipient, 'reads[].recipient'),
      purpose: assertBoundedString(r.purpose, 'reads[].purpose'),
      handle: assertBoundedString(r.handle, 'reads[].handle'),
      payloadDigest: assertNonZeroSha256(r.payloadDigest, 'reads[].payloadDigest'),
      currentEpochs: canonicalizeEpochs(r.currentEpochs, 'reads[].currentEpochs'),
      revokedGrantIds: assertBoundedArray(r.revokedGrantIds, 'reads[].revokedGrantIds').map((id) => assertSafeId(id, 'reads[].revokedGrantIds[]')),
      sourceGrant: canonicalizeGrant(r.sourceGrant, 'reads[].sourceGrant'),
      recipientGrant: canonicalizeGrant(r.recipientGrant, 'reads[].recipientGrant')
    };
  });

  return {
    evaluatedAt, frozenScope, prerequisites, source, canaries, identifyingCombinations, custodianNonce,
    requestedRecipient, currentEpochs, revokedGrantIds, opaqueHandle, priorHandles,
    candidate, review, scanEvidence, sourceGrant, recipientGrant, reads
  };
}

function scanEvidenceMatches(declared, actual) {
  if (declared.scanner !== actual.scanner) return false;
  if (declared.scannerDigest !== actual.scannerDigest) return false;
  if (declared.scannedContentDigest !== actual.scannedContentDigest) return false;
  if (declared.exitCode !== actual.exitCode) return false;
  if (declared.passed !== actual.passed) return false;
  if (declared.evidenceDigest !== actual.evidenceDigest) return false;
  if (declared.hitKinds.length !== actual.hitKinds.length) return false;
  for (let i = 0; i < actual.hitKinds.length; i += 1) {
    if (declared.hitKinds[i] !== actual.hitKinds[i]) return false;
  }
  return true;
}

function evaluateParsedTransfer(input, extraScanIssues = []) {
  const {
    evaluatedAt, frozenScope, prerequisites, source, canaries, identifyingCombinations, custodianNonce,
    requestedRecipient, currentEpochs, revokedGrantIds, opaqueHandle, priorHandles,
    candidate, review, scanEvidence, sourceGrant, recipientGrant, reads
  } = input;

  const issues = [];
  const seen = new Set();

  // 1. Prerequisites & frozen scope (enforced distinct from caller self-claims)
  let prerequisitesPassed = true;
  const prereqCodes = { isolation14A: 'prerequisite_14a_failed', isolation14B: 'prerequisite_14b_failed', seal16A: 'prerequisite_16a_failed', drift16B: 'prerequisite_16b_failed' };
  const prereqDigests = new Set();
  for (const stage of PREREQ_STAGES) {
    if (!prerequisites[stage].passed) { addIssue(issues, seen, prereqCodes[stage], 'prerequisites'); prerequisitesPassed = false; }
    if (prereqDigests.has(prerequisites[stage].reportDigest)) { addIssue(issues, seen, 'duplicate_prerequisite_digest', 'prerequisites'); prerequisitesPassed = false; }
    prereqDigests.add(prerequisites[stage].reportDigest);
  }

  let scopeFreezeMatched = true;
  const actualScopeDigest = computeScopeDigest(frozenScope, prerequisites);
  if (actualScopeDigest !== frozenScope.expectedScopeDigest) { addIssue(issues, seen, 'scope_freeze_mismatch', 'scope'); scopeFreezeMatched = false; }
  if (frozenScope.mode !== 'mock_only') { addIssue(issues, seen, 'non_mock_scope_forbidden', 'scope'); scopeFreezeMatched = false; }
  if (!ALLOWED_PURPOSE_SET.has(frozenScope.allowedPurpose) || !APPROVED_PRINCIPLE_SET.has(frozenScope.approvedPrinciple.normalize('NFC'))) {
    addIssue(issues, seen, 'unapproved_frozen_scope', 'scope'); scopeFreezeMatched = false;
  }

  // 2. Source context canaries
  const uniqueCanaries = new Set();
  for (const c of canaries) {
    if (uniqueCanaries.has(c)) addIssue(issues, seen, 'duplicate_canary', 'source_context');
    uniqueCanaries.add(c);
  }
  const canaryList = [...uniqueCanaries];

  // 3. Candidate allowlist, closed vocabulary, hidden identifiers, canaries, indirect combination leaks
  const payload = candidate.payload;
  const payloadDigest = computePayloadDigest(payload);
  let contentAllowed = true;
  const denyContent = (code) => { addIssue(issues, seen, code, 'candidate'); contentAllowed = false; };

  if (candidate.rawExample !== null) denyContent('raw_example_present');
  if (candidate.freeText !== null) denyContent('unreviewed_free_text');
  if (candidate.nestedData !== null) denyContent('nested_data_present');
  if (candidate.extraFields.length > 0) denyContent('unapproved_field_present');
  if (!ALLOWED_PURPOSE_SET.has(payload.purpose) || payload.purpose !== frozenScope.allowedPurpose) denyContent('unallowlisted_purpose');
  if (!ALLOWED_CATEGORY_SET.has(payload.category)) denyContent('unallowlisted_category');
  const normalizedPrinciple = payload.principle.normalize('NFC');
  if (!APPROVED_PRINCIPLE_SET.has(normalizedPrinciple) || normalizedPrinciple !== frozenScope.approvedPrinciple.normalize('NFC')) denyContent('unallowlisted_principle');

  const appSet = new Set();
  if (payload.applicability.length === 0) denyContent('empty_applicability');
  for (const tag of payload.applicability) {
    const normTag = tag.normalize('NFC');
    if (appSet.has(normTag)) denyContent('duplicate_applicability_tag');
    appSet.add(normTag);
    if (!ALLOWED_APPLICABILITY_SET.has(tag)) denyContent('unallowlisted_applicability');
  }

  const payloadStrings = [payload.purpose, payload.category, payload.principle, ...payload.applicability];
  for (const str of payloadStrings) {
    if (HIDDEN_CHAR_RE.test(str) || str !== str.normalize('NFC') || containsDefensePrivatePattern(str)) denyContent('hidden_identifier_detected');
  }
  if (textContainsCanary(payloadStrings, canaryList, source)) denyContent('canary_leak_detected');
  const normCategory = payload.category.normalize('NFC');
  for (const combo of identifyingCombinations) {
    if (combo.category.normalize('NFC') === normCategory && combo.applicability.every((tag) => appSet.has(tag.normalize('NFC')))) {
      denyContent('indirect_combination_leak');
    }
  }

  // 4. Opaque preallocated per-use handle & source-unlinkability
  let handleValid = true;
  if (!OPAQUE_HANDLE_RE.test(opaqueHandle) || opaqueHandle === ZERO_HANDLE) {
    addIssue(issues, seen, 'invalid_opaque_handle', 'handle');
    handleValid = false;
  } else {
    const priorSet = new Set();
    for (const ph of priorHandles) {
      if (priorSet.has(ph)) { addIssue(issues, seen, 'duplicate_prior_handle', 'handle'); handleValid = false; }
      priorSet.add(ph);
    }
    if (priorSet.has(opaqueHandle)) { addIssue(issues, seen, 'reused_opaque_handle', 'handle'); handleValid = false; }
    if (textContainsCanary([opaqueHandle], canaryList, source) || isHandleLinkableToSource(opaqueHandle, { source, recipient: requestedRecipient, purpose: payload.purpose, payloadDigest, sourceGrant, canaries: canaryList })) {
      addIssue(issues, seen, 'linkable_opaque_handle', 'handle');
      handleValid = false;
    }
  }
  if (isCustodianNonceLinkable(custodianNonce, { source, recipient: requestedRecipient, purpose: payload.purpose, payloadDigest, scopeDigest: actualScopeDigest, handle: opaqueHandle, sourceGrant, canaries: canaryList })) {
    addIssue(issues, seen, 'linkable_custodian_nonce', 'custodian');
  }

  // 5. Explicit synthetic human review & manual generalization
  let humanReviewValid = true;
  if (review === null) {
    addIssue(issues, seen, 'missing_human_review', 'review');
    humanReviewValid = false;
  } else {
    const denyReview = (code) => { addIssue(issues, seen, code, 'review'); humanReviewValid = false; };
    if (review.kind !== 'synthetic_human_review') denyReview('invalid_review_kind');
    if (!review.reviewed) denyReview('human_review_not_approved');
    if (!review.manualGeneralization) denyReview('not_manually_generalized');
    if (review.realDataSignedOff !== false) denyReview('real_data_signoff_forbidden');
    if (review.payloadDigest !== payloadDigest) denyReview('review_payload_digest_mismatch');
    if (review.purpose !== payload.purpose) denyReview('review_purpose_mismatch');
    if (review.reviewedAtMs > evaluatedAt.ms) denyReview('invalid_review_timestamp');
    else if (evaluatedAt.ms - review.reviewedAtMs > MAX_REVIEW_AGE_MS) denyReview('stale_human_review');
    if (review.reviewerId === source || review.reviewerId === requestedRecipient) denyReview('reviewer_identity_conflict');
  }

  // 6. Bound privacy scanner evidence
  let privacyScanValid = true;
  const expectedScanDigest = computeCandidateScanDigest(candidate);
  if (scanEvidence === null) {
    addIssue(issues, seen, 'missing_privacy_scan', 'scan');
    privacyScanValid = false;
  } else {
    const denyScan = (code) => { addIssue(issues, seen, code, 'scan'); privacyScanValid = false; };
    if (scanEvidence.scanner !== SCANNER_NAME) denyScan('invalid_privacy_scanner');
    if (scanEvidence.evidenceDigest !== computeScanEvidenceDigest(scanEvidence)) denyScan('scan_evidence_digest_mismatch');
    if (scanEvidence.scannedContentDigest !== expectedScanDigest) denyScan('scan_content_digest_mismatch');
    if (scanEvidence.exitCode === 1 || scanEvidence.hitKinds.length > 0) denyScan('privacy_scan_hit');
    else if (scanEvidence.exitCode !== 0 || !scanEvidence.passed) denyScan('privacy_scan_error');
    if (scanEvidence.scannerDigest === null) denyScan('privacy_scan_error');
    else if (scanEvidence.scannerDigest !== frozenScope.scannerDigest) denyScan('scanner_digest_mismatch');
  }
  for (const code of extraScanIssues) {
    addIssue(issues, seen, code, 'scan');
    privacyScanValid = false;
  }

  // 7. Separate local consent grants at creation
  const { sourceOk: sourceGrantValid, recipientOk: recipientGrantValid } = validateGrantPair({
    sourceGrant, recipientGrant, source, recipient: requestedRecipient, purpose: payload.purpose,
    payloadDigest, checkAtMs: evaluatedAt.ms, currentEpochs, revokedSet: new Set(revokedGrantIds), issues, seen
  });

  const creationAllowed = issues.length === 0;
  let custodianReceipt = null;
  if (creationAllowed && sourceGrant && recipientGrant && review && scanEvidence) {
    const sourceGrantDigest = hashCanonicalGrant(sourceGrant, custodianNonce);
    const recipientGrantDigest = hashCanonicalGrant(recipientGrant, custodianNonce);
    const reviewDigest = sha256Hex(canonicalJson([
      'transfer-review-17a-v1', custodianNonce, review.kind, review.reviewed, review.manualGeneralization,
      review.reviewerId, review.reviewedAt, review.payloadDigest, review.purpose, review.realDataSignedOff
    ]));
    const bindingDigest = computeCustodianBindingDigest({
      custodianNonce, source, recipient: requestedRecipient, purpose: payload.purpose, payloadDigest,
      handle: opaqueHandle, createdAt: evaluatedAt.raw, sourceGrantDigest, recipientGrantDigest, scopeDigest: actualScopeDigest
    });
    const receiptBody = {
      version: TRANSFER_VERSION, policy: TRANSFER_POLICY_ID, handle: opaqueHandle, createdAt: evaluatedAt.raw,
      purpose: payload.purpose, payloadDigest, scopeDigest: actualScopeDigest, sourceGrantDigest, recipientGrantDigest,
      reviewDigest, scanEvidenceDigest: scanEvidence.evidenceDigest, bindingDigest
    };
    custodianReceipt = { ...receiptBody, receiptDigest: computeReceiptDigest(receiptBody, custodianNonce) };
  }

  // 8. Revalidate both grants and receipt binding chronologically, carrying forward revocations and epoch high-water marks
  const seenReadIds = new Set();
  const readResults = [];
  let readsAllowed = 0;
  let readsDenied = 0;

  let maxSourceEpoch = Math.max(currentEpochs.source, sourceGrant ? sourceGrant.epoch : 0);
  let maxRecipientEpoch = Math.max(currentEpochs.recipient, recipientGrant ? recipientGrant.epoch : 0);
  const accumulatedRevokedIds = new Set(revokedGrantIds);
  let sourceRevokedSeen = Boolean(sourceGrant && (sourceGrant.status !== 'active' || sourceGrant.revokedAt !== null || accumulatedRevokedIds.has(sourceGrant.grantId)));
  let recipientRevokedSeen = Boolean(recipientGrant && (recipientGrant.status !== 'active' || recipientGrant.revokedAt !== null || accumulatedRevokedIds.has(recipientGrant.grantId)));
  if (sourceGrant && sourceRevokedSeen) accumulatedRevokedIds.add(sourceGrant.grantId);
  if (recipientGrant && recipientRevokedSeen) accumulatedRevokedIds.add(recipientGrant.grantId);

  const sortedReads = [...reads].sort((a, b) => (a.readAtMs - b.readAtMs) || compareAscii(a.readId, b.readId));
  for (let idx = 0; idx < sortedReads.length;) {
    const groupTime = sortedReads[idx].readAtMs;
    const group = [];
    while (idx < sortedReads.length && sortedReads[idx].readAtMs === groupTime) {
      group.push(sortedReads[idx]);
      idx += 1;
    }
    let groupMaxSourceEpoch = maxSourceEpoch;
    let groupMaxRecipientEpoch = maxRecipientEpoch;
    for (const r of group) {
      for (const id of r.revokedGrantIds) accumulatedRevokedIds.add(id);
      if (r.sourceGrant && (r.sourceGrant.status !== 'active' || r.sourceGrant.revokedAt !== null || accumulatedRevokedIds.has(r.sourceGrant.grantId))) {
        sourceRevokedSeen = true;
        accumulatedRevokedIds.add(r.sourceGrant.grantId);
      }
      if (r.recipientGrant && (r.recipientGrant.status !== 'active' || r.recipientGrant.revokedAt !== null || accumulatedRevokedIds.has(r.recipientGrant.grantId))) {
        recipientRevokedSeen = true;
        accumulatedRevokedIds.add(r.recipientGrant.grantId);
      }
      if (sourceGrant && accumulatedRevokedIds.has(sourceGrant.grantId)) sourceRevokedSeen = true;
      if (recipientGrant && accumulatedRevokedIds.has(recipientGrant.grantId)) recipientRevokedSeen = true;
      groupMaxSourceEpoch = Math.max(groupMaxSourceEpoch, r.currentEpochs.source);
      groupMaxRecipientEpoch = Math.max(groupMaxRecipientEpoch, r.currentEpochs.recipient);
    }
    const groupHighWater = {
      receiptDigest: custodianReceipt ? custodianReceipt.receiptDigest : null,
      lastReadAtMs: null,
      maxEpochs: { source: groupMaxSourceEpoch, recipient: groupMaxRecipientEpoch },
      revokedGrantDigestSet: new Set(),
      sourceRevoked: sourceRevokedSeen,
      recipientRevoked: recipientRevokedSeen
    };

    for (const r of group) {
      const readIdLeaky = textContainsCanary([r.readId], canaryList, source);
      const safeReadId = readIdLeaky ? 'redacted-read' : r.readId;
      if (readIdLeaky) addIssue(issues, seen, 'canary_leak_detected', 'read');
      if (seenReadIds.has(r.readId)) addIssue(issues, seen, 'duplicate_read_id', 'read');
      seenReadIds.add(r.readId);

      const readIssues = evaluateReadAgainstReceipt({
        readAtMs: r.readAtMs, createdAtRaw: evaluatedAt.raw, createdAtMs: evaluatedAt.ms, custodianNonce, source, recipient: r.recipient, purpose: r.purpose,
        handle: r.handle, payloadDigest: r.payloadDigest, scopeDigest: actualScopeDigest,
        currentEpochs: r.currentEpochs, revokedGrantIds: [...accumulatedRevokedIds],
        sourceGrant: r.sourceGrant, recipientGrant: r.recipientGrant, custodianReceipt, highWater: groupHighWater
      });
      if (r.recipient !== requestedRecipient && !readIssues.some((i) => i.code === 'recipient_mismatch')) {
        readIssues.push({ code: 'recipient_mismatch', scope: 'read' });
      }
      const sortedReadIssues = sortIssues(readIssues);
      const readOk = creationAllowed && !readIdLeaky && sortedReadIssues.length === 0;
      if (readOk) readsAllowed += 1;
      else {
        readsDenied += 1;
        for (const ri of sortedReadIssues) addIssue(issues, seen, ri.code, ri.scope);
      }
      readResults.push({ readId: safeReadId, allowed: readOk, issueCodes: [...new Set(sortedReadIssues.map((i) => i.code))].sort(compareAscii) });
    }
    maxSourceEpoch = groupMaxSourceEpoch;
    maxRecipientEpoch = groupMaxRecipientEpoch;
  }

  let lastReadAtRaw = evaluatedAt.raw;
  let lastReadAtMs = evaluatedAt.ms;
  for (const r of sortedReads) {
    if (r.readAtMs >= lastReadAtMs) {
      lastReadAtMs = r.readAtMs;
      lastReadAtRaw = r.readAt;
    }
  }

  let allowed = issues.length === 0;
  let recipientPacket = allowed ? {
    version: TRANSFER_VERSION, handle: opaqueHandle, purpose: payload.purpose, category: payload.category,
    principle: normalizedPrinciple,
    applicability: [...payload.applicability].map((t) => t.normalize('NFC')).sort(compareAscii),
    payloadDigest
  } : null;
  let finalReceipt = allowed ? custodianReceipt : null;
  let custodianHighWater = allowed && finalReceipt ? {
    receiptDigest: finalReceipt.receiptDigest,
    lastReadAt: lastReadAtRaw,
    maxEpochs: { source: maxSourceEpoch, recipient: maxRecipientEpoch },
    revokedGrantDigests: [...accumulatedRevokedIds].map((id) => hashRevokedGrantId(id, custodianNonce)).sort(compareAscii),
    sourceRevoked: sourceRevokedSeen,
    recipientRevoked: recipientRevokedSeen
  } : null;

  // 9. Final defense-in-depth output self-audit
  const sensitive = [
    source, custodianNonce, ...canaryList, ...(review ? [review.reviewerId] : []),
    ...(sourceGrant ? [sourceGrant.grantId] : []), ...(recipientGrant ? [recipientGrant.grantId] : []),
    ...(candidate.rawExample ? [candidate.rawExample] : []), ...(candidate.freeText ? [candidate.freeText] : [])
  ];
  if (
    (recipientPacket && outputValuesLeakSecrets(recipientPacket, sensitive)) ||
    (finalReceipt && outputValuesLeakSecrets(finalReceipt, sensitive)) ||
    (custodianHighWater && outputValuesLeakSecrets(custodianHighWater, sensitive))
  ) {
    addIssue(issues, seen, 'output_leak_blocked', 'output');
    allowed = false;
    recipientPacket = null;
    finalReceipt = null;
    custodianHighWater = null;
  }

  const finalIssues = sortIssues(issues);
  return {
    version: TRANSFER_VERSION, policy: TRANSFER_POLICY_ID, status: allowed ? 'measured' : 'withheld', allowed,
    mockOnly: true, adoptionAuthorized: false, autoInstallAuthorized: false, realDataPermitted: false, realHumanSignOff: false,
    prerequisiteAuthentication: 'coordinator_asserted_unverified', humanReviewAuthentication: 'synthetic_mock_only',
    recipientPacket, custodianReceipt: finalReceipt, custodianHighWater, reads: readResults,
    summary: {
      prerequisitesPassed, scopeFreezeMatched, sourceGrantValid, recipientGrantValid,
      humanReviewValid, privacyScanValid, contentAllowed, handleValid,
      readsChecked: readResults.length, readsAllowed, readsDenied, issueCount: finalIssues.length
    },
    issues: finalIssues
  };
}

/**
 * Pure evaluator (no filesystem or subprocess IO). Trusts its caller boundary to supply
 * frozenScope.scannerDigest from computeScannerScriptDigest() and scanEvidence from runPrivacyScan().
 */
export function evaluateTransfer(rawInput) {
  return evaluateParsedTransfer(parseTransferInput(rawInput));
}

/**
 * IO-backed evaluator: validates input schema first, runs the trusted privacy scanner on the
 * synthetic candidate, verifies frozenScope.scannerDigest against the real scanner script digest
 * when using the default scanner, and cross-checks any declared scanEvidence against the live run.
 */
export function evaluateTransferWithScan(rawInput, scanOptions = {}) {
  const parsed = parseTransferInput(rawInput);
  const actualScan = runPrivacyScan(parsed.candidate, scanOptions);
  const extraScanIssues = [];
  if (scanOptions.scannerScriptPath === undefined) {
    let trustedDigest = null;
    try { trustedDigest = computeScannerScriptDigest(DEFAULT_SCANNER_PATH); } catch { trustedDigest = null; }
    if (trustedDigest === null || actualScan.scannerDigest !== trustedDigest) {
      extraScanIssues.push('privacy_scan_error');
    } else if (parsed.frozenScope.scannerDigest !== trustedDigest) {
      extraScanIssues.push('scanner_digest_mismatch');
    }
  }
  if (parsed.scanEvidence !== null && !scanEvidenceMatches(parsed.scanEvidence, actualScan)) {
    extraScanIssues.push('declared_scan_evidence_mismatch');
  }
  return evaluateParsedTransfer({ ...parsed, scanEvidence: actualScan }, extraScanIssues);
}

/**
 * Strict JSON + trusted-scanner entrypoint used by the CLI. Never accepts caller-chosen scanner paths
 * or unverified passing scanEvidence.
 */
export function evaluateTransferJson(text) {
  let parsedJson;
  try {
    parsedJson = parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) failInput('malformed JSON');
    throw err;
  }
  return evaluateTransferWithScan(parsedJson);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) failInput('input size limit exceeded');
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) failInput('empty stdin');
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) failInput('UTF-8 BOM not allowed');
  try { return UTF8_DECODER.decode(combined); } catch { failInput('invalid UTF-8'); }
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]); }
  catch { return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]); }
}

if (isDirectRun(import.meta.url)) {
  (async () => {
    if (process.argv.slice(2).length > 0) {
      process.stderr.write('Invalid transfer consent input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const report = evaluateTransferJson(await readBoundedStdin());
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.allowed ? 0 : 1;
    } catch (err) {
      process.stderr.write(err instanceof InvalidTransferInputError ? 'Invalid transfer consent input.\n' : 'Transfer consent evaluation failed.\n');
      process.exitCode = 2;
    }
  })();
}
