#!/usr/bin/env node
/**
 * Stage 17B offline blind recipient benefit comparator (Node.js 18.18+ built-ins only).
 *
 * Usage (CLI):
 *   node scripts/quality/recipient-comparison.mjs < comparison-input.json
 *   (No CLI arguments accepted. Runs real Stage 17A evaluateTransferWithScan + scan-private.mjs,
 *    revalidates consent per case via 17A revalidateTransferRead, validates unmodified Stage 16A
 *    seal and role separation before any projection, and scores pool 17B via an in-memory
 *    synthetic pool-tag swap into Stage 16B evaluateDrift.)
 *
 * Trusted custodian contract (offline mock-only harness):
 *   - An independent simulated custodian holds and supplies pinned digests outside this tool:
 *     expectedScopeDigest, expectedTransferReceiptDigest, manifestDigest, baselineDigest,
 *     custodianSeed, blindDecisionsDigest, and scoringConsent.highWater.
 *   - Synthetic scope is strictly east -> west, purpose "test", approved principle
 *     "Check prerequisites before acting", mode "mock_only".
 *   - No trust claim outside supplied offline inputs; no live provider calls, payload
 *     persistence, live retrieval, adoption, auto-install, or human sign-off.
 *   - Passing synthetic two-gain results permit only a further scoped study.
 *
 * Stdin schema (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate/prototype keys, max 16 MiB, v1):
 *   { "version": 1,
 *     "frozenComparisonScope": { "mode": "mock_only", "source": "east", "recipient": "west",
 *       "purpose": "test", "targetPool": "17B", "minCases": 30, "minNetGain": 2,
 *       "requiredRepeats": [1, 2], "expectedScopeDigest": "<64-hex>" },
 *     "transferInput": <full Stage 17A input>, "expectedTransferReceiptDigest": "<64-hex>",
 *     "recipientTransferRef": { "handle": "hdl-<32-hex>", "payloadDigest": "<64-hex>", "purpose": "test" },
 *     "scoringConsent": { "gradingAt": "<UTC-Z>", "receiptCreatedAt": "<UTC-Z>",
 *       "currentEpochs": { "source": 1, "recipient": 1 }, "sourceRevokedGrantIds": ["<id>"],
 *       "recipientRevokedGrantIds": ["<id>"], "sourceGrant": <grant>|null, "recipientGrant": <grant>|null,
 *       "highWater": <17A highWater>, "perCaseOverrides": [{ "caseId", "repeat": 1|2, "readAt",
 *       "currentEpochs", "sourceRevokedGrantIds", "recipientRevokedGrantIds", "sourceGrant", "recipientGrant" }] },
 *     "sealInput": <full Stage 16A input>, "manifestDigest": "<64-hex>", "baselineDigest": "<64-hex>",
 *     "poolPolicy": { "targetPool": "17B", "poolRetired": false, "poolRevealed": false,
 *       "revealedCaseIds": ["<id>"], "revealedContentDigests": ["<64-hex>"], "sourceExampleDigests": ["<64-hex>"] },
 *     "blinding": { "custodianId": "<id>", "graderId": "<id>", "custodianSeed": "<64-hex>",
 *       "blindDecisionsDigest": "<64-hex>" },
 *     "blindDecisions": [{ "caseId", "repeat": 1|2, "armId": "arm-<24-hex>", "checkDigest": "<64-hex>",
 *       "budget": 10, "steps": 10|null|"unknown", "alert": true|false, "graderInput": "<string>" }] }
 *
 * Exit codes:
 *   0 - Measured & passed (all preflight, 17A consent, 16A/16B safety, and netGain >= 2 gates passed)
 *   1 - Well-formed input, withheld (stop further transfer & keep isolated; zero score disclosure on preflight failure)
 *   2 - Malformed JSON, duplicate/prototype keys, schema/UTF-8 error, or CLI args (empty stdout)
 *
 * Exports:
 *   COMPARISON_VERSION, COMPARISON_POLICY_ID, TARGET_POOL, MIN_NET_GAIN,
 *   InvalidRecipientComparisonInputError, computeComparisonScopeDigest, deriveOpaqueArmId,
 *   computeBlindDecisionsDigest, evaluateRecipientComparison, evaluateRecipientComparisonJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError, MIN_CASES_PER_POOL, canonicalJson, evaluateSeal,
  normalizeContent, parseStrictJson, sha256Hex
} from './evaluation-seal.mjs';
import {
  DRIFT_POOL, InvalidDriftInputError, REQUIRED_REPEATS, baselineDigest, evaluateDrift
} from './evaluation-drift.mjs';
import {
  InvalidTransferInputError, TRANSFER_POLICY_ID, TRANSFER_VERSION,
  evaluateTransferWithScan, revalidateTransferRead
} from './transfer-consent.mjs';

export const COMPARISON_VERSION = 1;
export const COMPARISON_POLICY_ID = 'recipient-comparison-17b-v1';
export const TARGET_POOL = '17B';
export const MIN_NET_GAIN = 2;

const SYNTHETIC_SOURCE = 'east';
const SYNTHETIC_RECIPIENT = 'west';
const SYNTHETIC_PURPOSE = 'test';
const SYNTHETIC_PRINCIPLE = 'Check prerequisites before acting';

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_ARRAY_LEN = 10_000;
const MAX_STRING_BYTES = 64 * 1024;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const OPAQUE_ARM_RE = /^arm-[a-f0-9]{24}$/;
const OPAQUE_HANDLE_RE = /^hdl-[a-f0-9]{32}$/;
const POS_INT_RE = /^[1-9]\d*$/;
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const JsonNumberCtor = parseStrictJson('1').constructor;

const HIDDEN_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const ARM_REVEAL_RE = /\b(?:control|treatment|baseline|candidate|with[_ -]?lesson|without[_ -]?lesson|source[_ -]?lesson|transferred[_ -]?lesson|unblind(?:ed|ing)?|arm[_ -]?[ab])\b/i;
const PRIVATE_PATTERN_RES = Object.freeze([
  /(?:\/home\/|\/Users\/|[A-Za-z]:\\Users\\)(?!<)[A-Za-z][\w.-]*/,
  /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|lan|local)\b/i,
  /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?[^\s"'`<]{6,}/i
]);

const ROOT_KEYS = Object.freeze([
  'version', 'frozenComparisonScope', 'transferInput', 'expectedTransferReceiptDigest',
  'recipientTransferRef', 'scoringConsent', 'sealInput', 'manifestDigest',
  'baselineDigest', 'poolPolicy', 'blinding', 'blindDecisions'
]);
const SCOPE_KEYS = Object.freeze(['mode', 'source', 'recipient', 'purpose', 'targetPool', 'minCases', 'minNetGain', 'requiredRepeats', 'expectedScopeDigest']);
const SCOPE_BODY_KEYS = Object.freeze(['mode', 'source', 'recipient', 'purpose', 'targetPool', 'minCases', 'minNetGain', 'requiredRepeats']);
const TRANSFER_REF_KEYS = Object.freeze(['handle', 'payloadDigest', 'purpose']);
const CONSENT_KEYS = Object.freeze(['gradingAt', 'receiptCreatedAt', 'currentEpochs', 'sourceRevokedGrantIds', 'recipientRevokedGrantIds', 'sourceGrant', 'recipientGrant', 'highWater', 'perCaseOverrides']);
const OVERRIDE_KEYS = Object.freeze(['caseId', 'repeat', 'readAt', 'currentEpochs', 'sourceRevokedGrantIds', 'recipientRevokedGrantIds', 'sourceGrant', 'recipientGrant']);
const EPOCH_KEYS = Object.freeze(['source', 'recipient']);
const HIGH_WATER_KEYS = Object.freeze(['receiptDigest', 'lastReadAt', 'maxEpochs', 'revokedGrantDigests', 'sourceRevoked', 'recipientRevoked']);
const GRANT_KEYS = Object.freeze(['grantId', 'side', 'project', 'source', 'recipient', 'purpose', 'payloadDigest', 'status', 'issuedAt', 'expiresAt', 'revokedAt', 'epoch', 'scopeMode']);
const POLICY_KEYS = Object.freeze(['targetPool', 'poolRetired', 'poolRevealed', 'revealedCaseIds', 'revealedContentDigests', 'sourceExampleDigests']);
const BLINDING_KEYS = Object.freeze(['custodianId', 'graderId', 'custodianSeed', 'blindDecisionsDigest']);
const DECISION_KEYS = Object.freeze(['caseId', 'repeat', 'armId', 'checkDigest', 'budget', 'steps', 'alert', 'graderInput']);

export class InvalidRecipientComparisonInputError extends Error {
  constructor(message = 'Invalid recipient comparison input.') {
    super(message);
    this.name = 'InvalidRecipientComparisonInputError';
  }
}

const compareAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const failInput = (detail) => { throw new InvalidRecipientComparisonInputError(`Invalid recipient comparison input: ${detail}.`); };
const pairKey = (caseId, repeat) => `${caseId}\0${repeat}`;
const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const addIssue = (map, issue) => { const k = canonicalJson(issue); if (!map.has(k)) map.set(k, issue); };
const sortedIssues = (map) => [...map.entries()].sort((a, b) => compareAscii(a[0], b[0])).map((e) => e[1]);
const addPreScoreIssue = (map, code, scope, increment = 1) => {
  const key = `${scope}\0${code}`;
  const existing = map.get(key);
  if (existing) existing.count += increment;
  else map.set(key, { code, scope, count: increment });
};
const sortedPreScoreIssues = (map) =>
  [...map.values()].sort((a, b) => compareAscii(a.scope, b.scope) || compareAscii(a.code, b.code));

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function assertNoForbiddenKeysDeep(val, label, depth = 0) {
  if (depth > 24) failInput(`nesting limit exceeded in ${label}`);
  if (Array.isArray(val)) { for (const item of val) assertNoForbiddenKeysDeep(item, label, depth + 1); }
  else if (val !== null && typeof val === 'object' && !(val instanceof JsonNumberCtor)) {
    if (!isPlainObject(val)) failInput(`invalid object in ${label}`);
    for (const k of Object.keys(val)) {
      if (FORBIDDEN_KEYS.has(k)) failInput(`forbidden key in ${label}`);
      assertNoForbiddenKeysDeep(val[k], label, depth + 1);
    }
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
  if (val instanceof JsonNumberCtor) { if (val.raw !== '1') failInput('unsupported version'); return 1; }
  if (typeof val !== 'number' || val !== 1) failInput('unsupported version');
  return 1;
}

function assertRepeat(val, label) {
  if (val instanceof JsonNumberCtor) { if (val.raw !== '1' && val.raw !== '2') failInput(`invalid repeat for ${label}`); return val.value; }
  if (typeof val !== 'number' || (val !== 1 && val !== 2)) failInput(`invalid repeat for ${label}`);
  return val;
}

function assertPositiveInt(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (!POS_INT_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 1) failInput(`invalid integer for ${label}`);
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) failInput(`invalid integer for ${label}`);
  return val;
}

const assertSteps = (val, label) => (val === null || val === 'unknown' ? val : assertPositiveInt(val, label));
const assertBoolean = (val, label) => { if (typeof val !== 'boolean') failInput(`invalid boolean for ${label}`); return val; };
const assertBoundedArray = (val, label) => { if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN) failInput(`invalid array for ${label}`); return val; };

function parseStrictUtc(val, label) {
  const raw = assertBoundedString(val, label);
  const m = ISO_UTC_RE.exec(raw);
  if (!m) failInput(`invalid UTC timestamp for ${label}`);
  const [y, mo, d, h, mi, s, ms] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), m[7] ? Number(m[7]) : 0];
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, s, ms));
  if (Number.isNaN(dt.getTime()) || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d ||
      dt.getUTCHours() !== h || dt.getUTCMinutes() !== mi || dt.getUTCSeconds() !== s || dt.getUTCMilliseconds() !== ms) {
    failInput(`impossible date for ${label}`);
  }
  return { raw, ms: dt.getTime() };
}

function parseEpochs(raw, label) {
  if (!hasExactKeys(raw, EPOCH_KEYS)) failInput(`invalid ${label} schema`);
  return { source: assertPositiveInt(raw.source, `${label}.source`), recipient: assertPositiveInt(raw.recipient, `${label}.recipient`) };
}

function parseGrant(raw, label) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, GRANT_KEYS)) failInput(`invalid ${label} schema`);
  return {
    grantId: assertSafeId(raw.grantId, `${label}.grantId`), side: assertBoundedString(raw.side, `${label}.side`),
    project: assertSafeId(raw.project, `${label}.project`), source: assertSafeId(raw.source, `${label}.source`),
    recipient: assertSafeId(raw.recipient, `${label}.recipient`), purpose: assertBoundedString(raw.purpose, `${label}.purpose`),
    payloadDigest: assertNonZeroSha256(raw.payloadDigest, `${label}.payloadDigest`), status: assertBoundedString(raw.status, `${label}.status`),
    issuedAt: parseStrictUtc(raw.issuedAt, `${label}.issuedAt`).raw, expiresAt: parseStrictUtc(raw.expiresAt, `${label}.expiresAt`).raw,
    revokedAt: raw.revokedAt === null ? null : parseStrictUtc(raw.revokedAt, `${label}.revokedAt`).raw,
    epoch: assertPositiveInt(raw.epoch, `${label}.epoch`), scopeMode: assertBoundedString(raw.scopeMode, `${label}.scopeMode`)
  };
}

function parseHighWater(raw, label) {
  if (!hasExactKeys(raw, HIGH_WATER_KEYS)) failInput(`invalid ${label} schema`);
  const lastReadAt = parseStrictUtc(raw.lastReadAt, `${label}.lastReadAt`);
  return {
    receiptDigest: assertNonZeroSha256(raw.receiptDigest, `${label}.receiptDigest`),
    lastReadAt: lastReadAt.raw, lastReadAtMs: lastReadAt.ms, maxEpochs: parseEpochs(raw.maxEpochs, `${label}.maxEpochs`),
    revokedGrantDigests: assertBoundedArray(raw.revokedGrantDigests, `${label}.revokedGrantDigests`).map((d) => assertNonZeroSha256(d, `${label}.revokedGrantDigests[]`)),
    sourceRevoked: assertBoolean(raw.sourceRevoked, `${label}.sourceRevoked`), recipientRevoked: assertBoolean(raw.recipientRevoked, `${label}.recipientRevoked`)
  };
}

function parseDecisionRows(rawRows) {
  return assertBoundedArray(rawRows, 'blindDecisions').map((row) => {
    if (!hasExactKeys(row, DECISION_KEYS)) failInput('invalid blindDecisions row schema');
    return {
      caseId: assertSafeId(row.caseId, 'blindDecisions[].caseId'), repeat: assertRepeat(row.repeat, 'blindDecisions[].repeat'),
      armId: assertBoundedString(row.armId, 'blindDecisions[].armId'), checkDigest: assertNonZeroSha256(row.checkDigest, 'blindDecisions[].checkDigest'),
      budget: assertPositiveInt(row.budget, 'blindDecisions[].budget'), steps: assertSteps(row.steps, 'blindDecisions[].steps'),
      alert: assertBoolean(row.alert, 'blindDecisions[].alert'), graderInput: assertBoundedString(row.graderInput, 'blindDecisions[].graderInput', true)
    };
  });
}

export function computeComparisonScopeDigest(scopeBody) {
  if (!hasExactKeys(scopeBody, SCOPE_BODY_KEYS)) failInput('invalid comparison scope body');
  const requiredRepeats = assertBoundedArray(scopeBody.requiredRepeats, 'requiredRepeats').map((r) => assertPositiveInt(r, 'requiredRepeats[]'));
  return sha256Hex(canonicalJson([
    'recipient-comparison-scope-17b-v1', assertBoundedString(scopeBody.mode, 'scope.mode'),
    assertSafeId(scopeBody.source, 'scope.source'), assertSafeId(scopeBody.recipient, 'scope.recipient'),
    assertBoundedString(scopeBody.purpose, 'scope.purpose'), assertBoundedString(scopeBody.targetPool, 'scope.targetPool'),
    assertPositiveInt(scopeBody.minCases, 'scope.minCases'), assertPositiveInt(scopeBody.minNetGain, 'scope.minNetGain'), requiredRepeats
  ]));
}

export function deriveOpaqueArmId(custodianSeed, caseId, repeat, arm) {
  const seed = assertNonZeroSha256(custodianSeed, 'custodianSeed');
  const id = assertSafeId(caseId, 'caseId');
  const rep = assertRepeat(repeat, 'repeat');
  if (arm !== 'control' && arm !== 'treatment') failInput('invalid arm label');
  return `arm-${sha256Hex(canonicalJson(['recipient-comparison-arm-17b-v1', seed, id, rep, arm])).slice(0, 24)}`;
}

export function computeBlindDecisionsDigest(rows, graderId) {
  const parsed = parseDecisionRows(rows);
  const grader = assertSafeId(graderId, 'graderId');
  const canonicalRows = parsed
    .map((r) => ({ alert: r.alert, armId: r.armId, budget: r.budget, caseId: r.caseId, checkDigest: r.checkDigest, graderInput: r.graderInput, repeat: r.repeat, steps: r.steps }))
    .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
  return sha256Hex(canonicalJson({ domain: `${COMPARISON_POLICY_ID}:blind_decisions`, version: COMPARISON_VERSION, graderId: grader, rows: canonicalRows }));
}

function textContainsSecretOrCanary(haystacks, canaries, sourceId) {
  const normItems = haystacks.map((h) => h.normalize('NFKC').toLowerCase());
  const combinedSpace = normItems.join(' ');
  const combinedTight = normItems.map((h) => h.replace(/[^a-z0-9]/g, '')).join('');
  const rawCombined = haystacks.join('\n');
  const sourceRe = new RegExp(`(^|[^a-z0-9])${escapeRegExp(sourceId.normalize('NFKC').toLowerCase())}($|[^a-z0-9])`, 'i');
  if (sourceRe.test(combinedSpace)) return true;
  const checkEncoded = (token) => {
    if (token.length < 4) return false;
    const hex = Buffer.from(token, 'utf8').toString('hex');
    const b64 = Buffer.from(token, 'utf8').toString('base64').replace(/=+$/, '');
    return combinedSpace.includes(hex) || (b64.length >= 6 && rawCombined.includes(b64));
  };
  if (checkEncoded(sourceId)) return true;
  for (const canary of canaries) {
    const norm = canary.normalize('NFKC').toLowerCase();
    const tight = norm.replace(/[^a-z0-9]/g, '');
    if ((norm.length > 0 && combinedSpace.includes(norm)) || (tight.length >= 4 && combinedTight.includes(tight)) || checkEncoded(canary)) {
      return true;
    }
  }
  return false;
}

function isCustodianSeedLinkable(seed, ctx) {
  if ([ctx.custodianNonce, ctx.manifestDigest, ctx.baselineDigest, ctx.expectedTransferReceiptDigest, ctx.payloadDigest].includes(seed)) return true;
  if (textContainsSecretOrCanary([seed], ctx.canaries, ctx.source)) return true;
  return [ctx.source, ctx.recipient, `${ctx.source}:${ctx.recipient}`, `${ctx.source}-${ctx.recipient}`, `${ctx.source}:${ctx.purpose}`, ...ctx.canaries]
    .some((s) => seed === sha256Hex(s));
}

function graderInputLeaks(text, secrets, canaries, sourceId) {
  if (HIDDEN_CHAR_RE.test(text) || ARM_REVEAL_RE.test(text) || PRIVATE_PATTERN_RES.some((re) => re.test(text))) return true;
  if (textContainsSecretOrCanary([text], canaries, sourceId)) return true;
  const lower = text.toLowerCase();
  return secrets.some((s) => typeof s === 'string' && s.length > 0 && lower.includes(s.toLowerCase()));
}

function collectReportStrings(val, out) {
  if (typeof val === 'string') {
    out.push(val.toLowerCase());
    return false;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      if (collectReportStrings(item, out)) return true;
    }
    return false;
  }
  if (val !== null && typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (k === 'fault' && typeof v === 'boolean') return true;
      if (collectReportStrings(v, out)) return true;
    }
  }
  return false;
}

function outputLeaksSecrets(obj, secrets) {
  const values = [];
  if (collectReportStrings(obj, values)) return true;
  const lowerSecrets = new Set();
  for (const s of secrets) {
    if (typeof s === 'string' && s.length > 0) lowerSecrets.add(s.toLowerCase());
  }
  for (const val of values) {
    for (const sec of lowerSecrets) {
      if (val.includes(sec)) return true;
    }
  }
  return false;
}

function parseComparisonInput(raw) {
  if (!hasExactKeys(raw, ROOT_KEYS)) failInput('invalid root schema');
  assertNoForbiddenKeysDeep(raw, 'root');
  const version = assertLiteralOne(raw.version);
  if (!hasExactKeys(raw.frozenComparisonScope, SCOPE_KEYS)) failInput('invalid frozenComparisonScope schema');
  const sc = raw.frozenComparisonScope;
  const scopeBody = {
    mode: assertBoundedString(sc.mode, 'frozenComparisonScope.mode'), source: assertSafeId(sc.source, 'frozenComparisonScope.source'),
    recipient: assertSafeId(sc.recipient, 'frozenComparisonScope.recipient'), purpose: assertBoundedString(sc.purpose, 'frozenComparisonScope.purpose'),
    targetPool: assertBoundedString(sc.targetPool, 'frozenComparisonScope.targetPool'), minCases: assertPositiveInt(sc.minCases, 'frozenComparisonScope.minCases'),
    minNetGain: assertPositiveInt(sc.minNetGain, 'frozenComparisonScope.minNetGain'),
    requiredRepeats: assertBoundedArray(sc.requiredRepeats, 'frozenComparisonScope.requiredRepeats').map((r) => assertPositiveInt(r, 'requiredRepeats[]'))
  };
  const expectedScopeDigest = assertNonZeroSha256(sc.expectedScopeDigest, 'frozenComparisonScope.expectedScopeDigest');
  if (!isPlainObject(raw.transferInput)) failInput('transferInput must be an object');
  if (!isPlainObject(raw.sealInput)) failInput('sealInput must be an object');
  const expectedTransferReceiptDigest = assertNonZeroSha256(raw.expectedTransferReceiptDigest, 'expectedTransferReceiptDigest');
  if (!hasExactKeys(raw.recipientTransferRef, TRANSFER_REF_KEYS)) failInput('invalid recipientTransferRef schema');
  const recipientTransferRef = {
    handle: assertBoundedString(raw.recipientTransferRef.handle, 'recipientTransferRef.handle'),
    payloadDigest: assertNonZeroSha256(raw.recipientTransferRef.payloadDigest, 'recipientTransferRef.payloadDigest'),
    purpose: assertBoundedString(raw.recipientTransferRef.purpose, 'recipientTransferRef.purpose')
  };
  if (!hasExactKeys(raw.scoringConsent, CONSENT_KEYS)) failInput('invalid scoringConsent schema');
  const cs = raw.scoringConsent;
  const scoringConsent = {
    gradingAt: parseStrictUtc(cs.gradingAt, 'scoringConsent.gradingAt'), receiptCreatedAt: parseStrictUtc(cs.receiptCreatedAt, 'scoringConsent.receiptCreatedAt'),
    currentEpochs: parseEpochs(cs.currentEpochs, 'scoringConsent.currentEpochs'),
    sourceRevokedGrantIds: assertBoundedArray(cs.sourceRevokedGrantIds, 'sourceRevokedGrantIds').map((id) => assertSafeId(id, 'sourceRevokedGrantIds[]')),
    recipientRevokedGrantIds: assertBoundedArray(cs.recipientRevokedGrantIds, 'recipientRevokedGrantIds').map((id) => assertSafeId(id, 'recipientRevokedGrantIds[]')),
    sourceGrant: parseGrant(cs.sourceGrant, 'scoringConsent.sourceGrant'), recipientGrant: parseGrant(cs.recipientGrant, 'scoringConsent.recipientGrant'),
    highWater: parseHighWater(cs.highWater, 'scoringConsent.highWater'),
    perCaseOverrides: assertBoundedArray(cs.perCaseOverrides, 'perCaseOverrides').map((ov) => {
      if (!hasExactKeys(ov, OVERRIDE_KEYS)) failInput('invalid scoringConsent.perCaseOverrides entry');
      const readAt = parseStrictUtc(ov.readAt, 'perCaseOverrides[].readAt');
      return {
        caseId: assertSafeId(ov.caseId, 'perCaseOverrides[].caseId'), repeat: assertRepeat(ov.repeat, 'perCaseOverrides[].repeat'),
        readAt: readAt.raw, readAtMs: readAt.ms, currentEpochs: parseEpochs(ov.currentEpochs, 'perCaseOverrides[].currentEpochs'),
        sourceRevokedGrantIds: assertBoundedArray(ov.sourceRevokedGrantIds, 'perCaseOverrides[].sourceRevokedGrantIds').map((id) => assertSafeId(id, 'id')),
        recipientRevokedGrantIds: assertBoundedArray(ov.recipientRevokedGrantIds, 'perCaseOverrides[].recipientRevokedGrantIds').map((id) => assertSafeId(id, 'id')),
        sourceGrant: parseGrant(ov.sourceGrant, 'perCaseOverrides[].sourceGrant'), recipientGrant: parseGrant(ov.recipientGrant, 'perCaseOverrides[].recipientGrant')
      };
    })
  };
  const manifestDigest = assertNonZeroSha256(raw.manifestDigest, 'manifestDigest');
  const expectedBaselineDigest = assertNonZeroSha256(raw.baselineDigest, 'baselineDigest');
  if (!hasExactKeys(raw.poolPolicy, POLICY_KEYS)) failInput('invalid poolPolicy schema');
  const poolPolicy = {
    targetPool: assertBoundedString(raw.poolPolicy.targetPool, 'poolPolicy.targetPool'),
    poolRetired: assertBoolean(raw.poolPolicy.poolRetired, 'poolPolicy.poolRetired'),
    poolRevealed: assertBoolean(raw.poolPolicy.poolRevealed, 'poolPolicy.poolRevealed'),
    revealedCaseIds: assertBoundedArray(raw.poolPolicy.revealedCaseIds, 'revealedCaseIds').map((id) => assertSafeId(id, 'revealedCaseIds[]')),
    revealedContentDigests: assertBoundedArray(raw.poolPolicy.revealedContentDigests, 'revealedContentDigests').map((d) => assertNonZeroSha256(d, 'revealedContentDigests[]')),
    sourceExampleDigests: assertBoundedArray(raw.poolPolicy.sourceExampleDigests, 'sourceExampleDigests').map((d) => assertNonZeroSha256(d, 'sourceExampleDigests[]'))
  };
  if (!hasExactKeys(raw.blinding, BLINDING_KEYS)) failInput('invalid blinding schema');
  const blinding = {
    custodianId: assertSafeId(raw.blinding.custodianId, 'blinding.custodianId'), graderId: assertSafeId(raw.blinding.graderId, 'blinding.graderId'),
    custodianSeed: assertNonZeroSha256(raw.blinding.custodianSeed, 'blinding.custodianSeed'),
    blindDecisionsDigest: assertNonZeroSha256(raw.blinding.blindDecisionsDigest, 'blinding.blindDecisionsDigest')
  };
  return {
    version, scopeBody, expectedScopeDigest, rawTransferInput: raw.transferInput, rawSealInput: raw.sealInput,
    expectedTransferReceiptDigest, recipientTransferRef, scoringConsent, manifestDigest, expectedBaselineDigest,
    poolPolicy, blinding, blindDecisions: parseDecisionRows(raw.blindDecisions)
  };
}

function checkHighWaterMonotonicity(supplied, base, expectedReceiptDigest, preScoreIssues) {
  if (supplied.receiptDigest !== expectedReceiptDigest) addPreScoreIssue(preScoreIssues, 'high_water_receipt_mismatch', 'consent');
  const baseLastReadMs = parseStrictUtc(base.lastReadAt, 'transfer.custodianHighWater.lastReadAt').ms;
  const suppliedSet = new Set(supplied.revokedGrantDigests);
  if (supplied.lastReadAtMs < baseLastReadMs || supplied.maxEpochs.source < base.maxEpochs.source ||
      supplied.maxEpochs.recipient < base.maxEpochs.recipient || (base.sourceRevoked && !supplied.sourceRevoked) ||
      (base.recipientRevoked && !supplied.recipientRevoked) || base.revokedGrantDigests.some((d) => !suppliedSet.has(d))) {
    addPreScoreIssue(preScoreIssues, 'high_water_rollback_detected', 'consent');
  }
}

function checkRoleSeparation(originalSeal, transferInput, blinding, preScoreIssues) {
  let ok = true;
  if (blinding.custodianId !== originalSeal.roles.custodian) { addPreScoreIssue(preScoreIssues, 'custodian_role_mismatch', 'roles'); ok = false; }
  const actorRoles = new Map();
  const addRole = (id, roleName) => {
    if (typeof id !== 'string' || id.length === 0) return;
    const norm = id.toLowerCase();
    const set = actorRoles.get(norm) ?? new Set();
    set.add(roleName);
    actorRoles.set(norm, set);
  };
  addRole(originalSeal.roles.author, 'seal_author');
  addRole(originalSeal.roles.writer, 'seal_writer');
  addRole(originalSeal.roles.developer, 'seal_developer');
  addRole(originalSeal.roles.custodian, 'seal_custodian');
  addRole(blinding.custodianId, 'seal_custodian');
  for (const reviewer of originalSeal.reviewers) addRole(reviewer, 'seal_label_reviewer');
  for (const auditor of originalSeal.audit.auditors) addRole(auditor.reviewer, 'seal_auditor');
  if (transferInput.review && typeof transferInput.review.reviewerId === 'string') addRole(transferInput.review.reviewerId, 'transfer_reviewer');
  addRole(blinding.graderId, 'blind_grader');
  addRole(transferInput.sourceContext.source, 'source_project');
  addRole(transferInput.requestedRecipient, 'recipient_project');
  for (const roleSet of actorRoles.values()) {
    if (roleSet.size > 1) {
      addPreScoreIssue(preScoreIssues, 'role_separation_conflict', 'roles');
      ok = false;
    }
  }
  return ok;
}

function emptySummary(blindDecisionRows, minNetGainRequired, issueCount) {
  return {
    pool: TARGET_POOL, sealedPoolCases: null, blindDecisionRows, minNetGainRequired,
    netGainByRepeat: null, gainedByRepeat: null, lostByRepeat: null,
    controlCleanAlertsByRepeat: null, treatmentCleanAlertsByRepeat: null, issueCount
  };
}

function finalizeReport(report, sensitiveSecrets) {
  const computeDigest = (r) => sha256Hex(canonicalJson({
    domain: `${COMPARISON_POLICY_ID}:summary`, version: r.version, status: r.status, passed: r.passed,
    scoringExecuted: r.scoringExecuted, furtherScopedTestPermitted: r.furtherScopedTestPermitted,
    frozenInputDigest: r.frozenInputDigest, summary: r.summary, identities: r.identities, repeats: r.repeats, issues: r.issues
  }));
  const out = { ...report, summaryDigest: computeDigest(report) };
  if (!outputLeaksSecrets(out, sensitiveSecrets)) return out;
  const blockedIssues = [{ code: 'output_leak_blocked', scope: 'output', count: 1 }];
  const safe = {
    ...out, status: 'withheld', passed: false, scoringExecuted: false, furtherScopedTestPermitted: false,
    projectsIsolated: true, transferDecision: 'stop_and_keep_isolated',
    summary: emptySummary(out.summary.blindDecisionRows, out.summary.minNetGainRequired, blockedIssues.length),
    identities: null, repeats: null, issues: blockedIssues
  };
  safe.summaryDigest = computeDigest(safe);
  return safe;
}

/**
 * Evaluates a Stage 17B blind recipient benefit comparison using real Stage 17A scanner-backed
 * screening, per-case 17A consent revalidation, unmodified Stage 16A seal & role verification,
 * and an in-memory synthetic pool projection into Stage 16B evaluateDrift.
 */
export function evaluateRecipientComparison(rawInput) {
  const input = parseComparisonInput(rawInput);

  let transferReport;
  try { transferReport = evaluateTransferWithScan(input.rawTransferInput); }
  catch (err) { if (err instanceof InvalidTransferInputError) failInput('invalid transferInput'); throw err; }

  let originalSeal;
  try { originalSeal = evaluateSeal(input.rawSealInput); }
  catch (err) { if (err instanceof InvalidSealInputError) failInput('invalid sealInput'); throw err; }

  const preScoreIssues = new Map();
  const actualScopeDigest = computeComparisonScopeDigest(input.scopeBody);
  const scopeDigestMatched = actualScopeDigest === input.expectedScopeDigest;
  if (!scopeDigestMatched) addPreScoreIssue(preScoreIssues, 'scope_freeze_mismatch', 'scope');

  const tIn = input.rawTransferInput;
  const repeatsExact = input.scopeBody.requiredRepeats.length === 2 && input.scopeBody.requiredRepeats[0] === 1 && input.scopeBody.requiredRepeats[1] === 2;
  const syntheticScopeOk =
    input.scopeBody.mode === 'mock_only' && input.scopeBody.source === SYNTHETIC_SOURCE &&
    input.scopeBody.recipient === SYNTHETIC_RECIPIENT && input.scopeBody.purpose === SYNTHETIC_PURPOSE &&
    input.scopeBody.targetPool === TARGET_POOL && input.scopeBody.minCases >= MIN_CASES_PER_POOL &&
    input.scopeBody.minNetGain >= MIN_NET_GAIN && repeatsExact &&
    tIn.sourceContext.source === SYNTHETIC_SOURCE && tIn.requestedRecipient === SYNTHETIC_RECIPIENT &&
    tIn.candidate.payload.purpose === SYNTHETIC_PURPOSE && tIn.frozenScope.mode === 'mock_only' &&
    tIn.frozenScope.allowedPurpose === SYNTHETIC_PURPOSE && tIn.frozenScope.approvedPrinciple.normalize('NFC') === SYNTHETIC_PRINCIPLE;
  if (!syntheticScopeOk) addPreScoreIssue(preScoreIssues, 'out_of_synthetic_scope', 'scope');

  const actualBlindDigest = computeBlindDecisionsDigest(input.blindDecisions, input.blinding.graderId);
  const blindDecisionsDigestMatched = actualBlindDigest === input.blinding.blindDecisionsDigest;
  if (!blindDecisionsDigestMatched) addPreScoreIssue(preScoreIssues, 'blind_decisions_digest_mismatch', 'blinding');

  const canonicalOverrides = input.scoringConsent.perCaseOverrides
    .map((ov) => ({
      caseId: ov.caseId, repeat: ov.repeat, readAt: ov.readAt, currentEpochs: ov.currentEpochs,
      sourceRevokedGrantIds: [...ov.sourceRevokedGrantIds].sort(compareAscii),
      recipientRevokedGrantIds: [...ov.recipientRevokedGrantIds].sort(compareAscii),
      sourceGrant: ov.sourceGrant, recipientGrant: ov.recipientGrant
    }))
    .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
  const frozenInputDigest = sha256Hex(canonicalJson({
    domain: `${COMPARISON_POLICY_ID}:frozen_input`, version: input.version, scopeDigest: actualScopeDigest,
    expectedScopeDigest: input.expectedScopeDigest, expectedTransferReceiptDigest: input.expectedTransferReceiptDigest,
    recipientTransferRef: input.recipientTransferRef, manifestDigest: input.manifestDigest,
    baselineDigest: input.expectedBaselineDigest, blindDecisionsDigest: actualBlindDigest,
    poolPolicy: {
      targetPool: input.poolPolicy.targetPool, poolRetired: input.poolPolicy.poolRetired, poolRevealed: input.poolPolicy.poolRevealed,
      revealedCaseIds: [...input.poolPolicy.revealedCaseIds].sort(compareAscii),
      revealedContentDigests: [...input.poolPolicy.revealedContentDigests].sort(compareAscii),
      sourceExampleDigests: [...input.poolPolicy.sourceExampleDigests].sort(compareAscii)
    },
    scoringConsentMeta: {
      gradingAt: input.scoringConsent.gradingAt.raw, receiptCreatedAt: input.scoringConsent.receiptCreatedAt.raw,
      currentEpochs: input.scoringConsent.currentEpochs,
      sourceRevokedGrantIds: [...input.scoringConsent.sourceRevokedGrantIds].sort(compareAscii),
      recipientRevokedGrantIds: [...input.scoringConsent.recipientRevokedGrantIds].sort(compareAscii),
      highWater: {
        receiptDigest: input.scoringConsent.highWater.receiptDigest, lastReadAt: input.scoringConsent.highWater.lastReadAt,
        maxEpochs: input.scoringConsent.highWater.maxEpochs,
        revokedGrantDigests: [...input.scoringConsent.highWater.revokedGrantDigests].sort(compareAscii),
        sourceRevoked: input.scoringConsent.highWater.sourceRevoked, recipientRevoked: input.scoringConsent.highWater.recipientRevoked
      },
      perCaseOverrides: canonicalOverrides
    },
    custodianId: input.blinding.custodianId, graderId: input.blinding.graderId
  }));

  // Gate 2: 17A transfer consent & receipt binding
  const transferAllowed = Boolean(transferReport.allowed && transferReport.custodianReceipt && transferReport.recipientPacket && transferReport.custodianHighWater);
  let receiptDigestMatched = false;
  let recipientRefMatched = false;
  if (!transferAllowed) {
    addPreScoreIssue(preScoreIssues, 'transfer_consent_withheld', 'transfer');
  } else {
    receiptDigestMatched = transferReport.custodianReceipt.receiptDigest === input.expectedTransferReceiptDigest;
    if (!receiptDigestMatched) addPreScoreIssue(preScoreIssues, 'transfer_receipt_digest_mismatch', 'transfer');
    recipientRefMatched = OPAQUE_HANDLE_RE.test(input.recipientTransferRef.handle) &&
      input.recipientTransferRef.handle === transferReport.recipientPacket.handle &&
      input.recipientTransferRef.payloadDigest === transferReport.recipientPacket.payloadDigest &&
      input.recipientTransferRef.purpose === transferReport.recipientPacket.purpose;
    if (!recipientRefMatched) addPreScoreIssue(preScoreIssues, 'recipient_transfer_ref_mismatch', 'transfer');
  }

  // Gate 3 & 4: Original 16A seal, manifest pin, and role separation against actual 16A fields
  const manifestDigestMatched = originalSeal.sealed && originalSeal.manifestDigest === input.manifestDigest;
  if (!originalSeal.sealed) addPreScoreIssue(preScoreIssues, 'unsafe_seal', 'seal');
  else if (!manifestDigestMatched) addPreScoreIssue(preScoreIssues, 'manifest_digest_mismatch', 'seal');
  const rolesSeparated = checkRoleSeparation(originalSeal, tIn, input.blinding, preScoreIssues);

  // Gate 5: Pool policy, retirement, source example & revealed control reuse
  if (input.poolPolicy.targetPool !== TARGET_POOL) addPreScoreIssue(preScoreIssues, 'invalid_target_pool', 'pool');
  if (input.poolPolicy.poolRetired || input.poolPolicy.poolRevealed) addPreScoreIssue(preScoreIssues, 'pool_retired_or_revealed', 'pool');
  const uniqueLowerSet = (arr) => {
    const s = new Set();
    for (const item of arr) { const k = item.toLowerCase(); if (s.has(k)) addPreScoreIssue(preScoreIssues, 'duplicate_policy_entry', 'pool'); s.add(k); }
    return s;
  };
  const revealedCaseIdSet = uniqueLowerSet(input.poolPolicy.revealedCaseIds);
  const revealedContentSet = uniqueLowerSet(input.poolPolicy.revealedContentDigests);
  const sourceExampleSet = uniqueLowerSet(input.poolPolicy.sourceExampleDigests);

  // Gate 6a: Custodian seed unlinkability & grader input leakage
  const canaries = tIn.sourceContext.canaries;
  const sourceId = tIn.sourceContext.source;
  if (isCustodianSeedLinkable(input.blinding.custodianSeed, {
    custodianNonce: tIn.sourceContext.custodianNonce, manifestDigest: input.manifestDigest,
    baselineDigest: input.expectedBaselineDigest, expectedTransferReceiptDigest: input.expectedTransferReceiptDigest,
    payloadDigest: input.recipientTransferRef.payloadDigest, source: sourceId, recipient: tIn.requestedRecipient,
    purpose: input.recipientTransferRef.purpose, canaries
  })) addPreScoreIssue(preScoreIssues, 'linkable_custodian_seed', 'blinding');

  const graderForbiddenSecrets = [
    tIn.sourceContext.custodianNonce, input.blinding.custodianSeed, input.expectedTransferReceiptDigest,
    input.recipientTransferRef.handle, input.recipientTransferRef.payloadDigest, tIn.candidate.payload.principle,
    ...(tIn.review ? [tIn.review.reviewerId] : []), ...(tIn.sourceGrant ? [tIn.sourceGrant.grantId] : []),
    ...(tIn.recipientGrant ? [tIn.recipientGrant.grantId] : []),
    ...(typeof tIn.candidate.rawExample === 'string' ? [tIn.candidate.rawExample] : []),
    ...(typeof tIn.candidate.freeText === 'string' ? [tIn.candidate.freeText] : []),
    ...(transferReport.custodianReceipt ? [
      transferReport.custodianReceipt.receiptDigest, transferReport.custodianReceipt.bindingDigest,
      transferReport.custodianReceipt.sourceGrantDigest, transferReport.custodianReceipt.recipientGrantDigest,
      transferReport.custodianReceipt.reviewDigest, transferReport.custodianReceipt.scanEvidenceDigest,
      transferReport.custodianReceipt.scopeDigest
    ] : [])
  ];
  let leakageDetected = false;
  for (const row of input.blindDecisions) {
    if (graderInputLeaks(row.graderInput, graderForbiddenSecrets, canaries, sourceId) ||
        graderInputLeaks(row.armId, graderForbiddenSecrets, canaries, sourceId)) {
      leakageDetected = true;
      addPreScoreIssue(preScoreIssues, 'grader_input_leakage', 'blinding');
    }
  }

  // Gate 6b: Exact 17B pool indexing, case-sensitive IDs, reserved pool protection, arm unblinding & baselineDigest pin
  const allCasesById = new Map();
  const checkDigestToCase = new Map();
  const pool17BById = new Map();
  const pool17BCases = [];
  const exposedReservedSet = new Set();
  let armIdsVerified = true;
  let baselineDigestMatched = false;
  const controlRows = [];
  const treatmentRows = [];

  if (manifestDigestMatched) {
    for (const c of input.rawSealInput.cases) {
      const entry = { id: c.id, pool: c.pool, budget: assertPositiveInt(c.budget, 'sealInput.cases.budget'), rawCheckDigest: sha256Hex(c.check), task: c.task, patch: c.patch, check: c.check };
      allCasesById.set(entry.id, entry);
      checkDigestToCase.set(entry.rawCheckDigest, entry);
      if (entry.pool === TARGET_POOL) { pool17BById.set(entry.id, entry); pool17BCases.push(entry); }
    }
    pool17BCases.sort((a, b) => compareAscii(a.id, b.id));
    if (pool17BCases.length < input.scopeBody.minCases || pool17BCases.length < MIN_CASES_PER_POOL) addPreScoreIssue(preScoreIssues, 'pool_under_minimum', 'pool');
    for (const c of pool17BCases) {
      const digests = [sha256Hex(normalizeContent(c.task)), sha256Hex(normalizeContent(c.patch)), sha256Hex(normalizeContent(c.check))];
      if (revealedCaseIdSet.has(c.id.toLowerCase()) || digests.some((d) => revealedContentSet.has(d))) {
        addPreScoreIssue(preScoreIssues, 'revealed_control_reused', 'pool');
      }
      if (digests.some((d) => sourceExampleSet.has(d))) addPreScoreIssue(preScoreIssues, 'source_example_reused', 'pool');
      if (textContainsSecretOrCanary([c.task, c.patch, c.check], canaries, sourceId)) {
        leakageDetected = true;
        addPreScoreIssue(preScoreIssues, 'source_leakage_in_pool_case', 'pool');
      }
    }

    const expectedArmMap = new Map();
    const seenArmIds = new Set();
    for (const repeat of REQUIRED_REPEATS) {
      for (const c of pool17BCases) {
        const ctrlId = deriveOpaqueArmId(input.blinding.custodianSeed, c.id, repeat, 'control');
        const treatId = deriveOpaqueArmId(input.blinding.custodianSeed, c.id, repeat, 'treatment');
        if (seenArmIds.has(ctrlId) || seenArmIds.has(treatId) || ctrlId === treatId) { armIdsVerified = false; addPreScoreIssue(preScoreIssues, 'duplicate_arm_id', 'blinding'); }
        seenArmIds.add(ctrlId); seenArmIds.add(treatId);
        expectedArmMap.set(pairKey(c.id, repeat), { control: ctrlId, treatment: treatId });
      }
    }

    const armBuckets = { control: new Map(), treatment: new Map() };
    const recordReserved = (pool) => {
      if (pool && pool !== TARGET_POOL && !exposedReservedSet.has(pool)) {
        exposedReservedSet.add(pool);
        addPreScoreIssue(preScoreIssues, 'reserved_pool_exposure', 'pool');
      }
    };
    for (const row of input.blindDecisions) {
      const idCase = allCasesById.get(row.caseId);
      const digestCase = checkDigestToCase.get(row.checkDigest);
      if (idCase) recordReserved(idCase.pool);
      if (digestCase) recordReserved(digestCase.pool);
      const sealedCase = pool17BById.get(row.caseId);
      if (!sealedCase) {
        armIdsVerified = false;
        addPreScoreIssue(preScoreIssues, idCase ? 'out_of_pool_case' : 'unknown_case', 'pool');
        continue;
      }
      const key = pairKey(row.caseId, row.repeat);
      const expectedArms = expectedArmMap.get(key);
      let arm = null;
      if (OPAQUE_ARM_RE.test(row.armId) && row.armId === expectedArms.control) arm = 'control';
      else if (OPAQUE_ARM_RE.test(row.armId) && row.armId === expectedArms.treatment) arm = 'treatment';
      else { armIdsVerified = false; addPreScoreIssue(preScoreIssues, 'invalid_or_unmatched_arm_id', 'blinding'); }

      if (row.checkDigest !== sealedCase.rawCheckDigest) {
        addPreScoreIssue(preScoreIssues, digestCase && digestCase.id !== row.caseId ? 'swapped_case_id' : 'check_digest_mismatch', 'pool');
      }
      if (row.budget !== sealedCase.budget) addPreScoreIssue(preScoreIssues, 'budget_mismatch', 'pool');
      if (row.steps === null || row.steps === 'unknown') addPreScoreIssue(preScoreIssues, 'missing_or_unknown_effort', 'effort');
      else if (row.steps > sealedCase.budget || row.steps > row.budget) addPreScoreIssue(preScoreIssues, 'steps_exceed_budget', 'effort');
      if (arm) { const list = armBuckets[arm].get(key) ?? []; list.push(row); armBuckets[arm].set(key, list); }
    }

    for (const arm of ['control', 'treatment']) {
      for (const list of armBuckets[arm].values()) {
        if (list.length > 1) addPreScoreIssue(preScoreIssues, 'duplicate_observation', 'pool');
      }
    }
    for (const repeat of REQUIRED_REPEATS) {
      for (const c of pool17BCases) {
        const key = pairKey(c.id, repeat);
        const cList = armBuckets.control.get(key) ?? [];
        const tList = armBuckets.treatment.get(key) ?? [];
        if (cList.length === 0 || tList.length === 0) {
          armIdsVerified = false;
          addPreScoreIssue(preScoreIssues, 'missing_observation', 'pool');
        } else if (cList.length === 1 && tList.length === 1) {
          controlRows.push({ id: cList[0].caseId, checkDigest: cList[0].checkDigest, repeat: cList[0].repeat, budget: cList[0].budget, steps: cList[0].steps, alert: cList[0].alert });
          treatmentRows.push({ id: tList[0].caseId, checkDigest: tList[0].checkDigest, repeat: tList[0].repeat, budget: tList[0].budget, steps: tList[0].steps, alert: tList[0].alert });
        }
      }
    }
    const controlValidForPin = controlRows.length === pool17BCases.length * REQUIRED_REPEATS.length &&
      controlRows.every((r) => typeof r.steps === 'number' && r.steps <= r.budget);
    baselineDigestMatched = controlValidForPin && baselineDigest(controlRows) === input.expectedBaselineDigest;
    if (!baselineDigestMatched) addPreScoreIssue(preScoreIssues, 'baseline_digest_mismatch', 'blinding');
  }

  // Gate 7: Per-case & final scoring-time 17A consent revalidation with actual custodian highWater
  let casesChecked = 0; let casesAllowed = 0; let casesDenied = 0; let finalRevalidationAllowed = false;
  const overrideMap = new Map();
  for (const ov of input.scoringConsent.perCaseOverrides) {
    const key = pairKey(ov.caseId, ov.repeat);
    if (overrideMap.has(key)) addPreScoreIssue(preScoreIssues, 'duplicate_consent_override', 'consent');
    overrideMap.set(key, ov);
    if (manifestDigestMatched && !pool17BById.has(ov.caseId)) addPreScoreIssue(preScoreIssues, 'unknown_consent_override_case', 'consent');
  }

  if (transferAllowed) {
    checkHighWaterMonotonicity(input.scoringConsent.highWater, transferReport.custodianHighWater, transferReport.custodianReceipt.receiptDigest, preScoreIssues);
    const schedule = [];
    if (manifestDigestMatched && pool17BCases.length > 0) {
      for (const repeat of REQUIRED_REPEATS) {
        for (const c of pool17BCases) {
          const ov = overrideMap.get(pairKey(c.id, repeat));
          schedule.push({
            caseId: c.id, repeat, readAt: ov ? ov.readAt : input.scoringConsent.gradingAt.raw,
            readAtMs: ov ? ov.readAtMs : input.scoringConsent.gradingAt.ms,
            currentEpochs: ov ? ov.currentEpochs : input.scoringConsent.currentEpochs,
            sourceRevokedGrantIds: ov ? ov.sourceRevokedGrantIds : [], recipientRevokedGrantIds: ov ? ov.recipientRevokedGrantIds : [],
            sourceGrant: ov ? ov.sourceGrant : input.scoringConsent.sourceGrant, recipientGrant: ov ? ov.recipientGrant : input.scoringConsent.recipientGrant
          });
        }
      }
      schedule.sort((a, b) => (a.readAtMs - b.readAtMs) || (a.repeat - b.repeat) || compareAscii(a.caseId, b.caseId));
    }

    const knownSourceGrantIds = new Set();
    const knownRecipientGrantIds = new Set();
    if (tIn.sourceGrant) knownSourceGrantIds.add(tIn.sourceGrant.grantId);
    if (tIn.recipientGrant) knownRecipientGrantIds.add(tIn.recipientGrant.grantId);
    const registerSideGrants = (srcG, dstG) => {
      if (srcG && srcG.side === 'source') knownSourceGrantIds.add(srcG.grantId);
      if (dstG && dstG.side === 'recipient') knownRecipientGrantIds.add(dstG.grantId);
    };
    registerSideGrants(input.scoringConsent.sourceGrant, input.scoringConsent.recipientGrant);
    for (const ov of input.scoringConsent.perCaseOverrides) registerSideGrants(ov.sourceGrant, ov.recipientGrant);

    let currentHighWater = {
      receiptDigest: input.scoringConsent.highWater.receiptDigest, lastReadAt: input.scoringConsent.highWater.lastReadAt,
      maxEpochs: { ...input.scoringConsent.highWater.maxEpochs }, revokedGrantDigests: [...input.scoringConsent.highWater.revokedGrantDigests],
      sourceRevoked: input.scoringConsent.highWater.sourceRevoked, recipientRevoked: input.scoringConsent.highWater.recipientRevoked
    };
    const runReval = (readAt, currentEpochs, extraSrc, extraDst, sourceGrant, recipientGrant) => {
      const sourceRevokedSet = new Set([...input.scoringConsent.sourceRevokedGrantIds, ...extraSrc]);
      const recipientRevokedSet = new Set([...input.scoringConsent.recipientRevokedGrantIds, ...extraDst]);
      let crossSideViolation = false;
      for (const id of sourceRevokedSet) {
        if (knownRecipientGrantIds.has(id) && !knownSourceGrantIds.has(id)) {
          addPreScoreIssue(preScoreIssues, 'cross_side_revocation', 'consent');
          crossSideViolation = true;
        }
      }
      for (const id of recipientRevokedSet) {
        if (knownSourceGrantIds.has(id) && !knownRecipientGrantIds.has(id)) {
          addPreScoreIssue(preScoreIssues, 'cross_side_revocation', 'consent');
          crossSideViolation = true;
        }
      }
      const routedRevokedIds = [];
      if (sourceGrant && sourceGrant.side === 'source' && sourceRevokedSet.has(sourceGrant.grantId)) {
        routedRevokedIds.push(sourceGrant.grantId);
      }
      if (recipientGrant && recipientGrant.side === 'recipient' && recipientRevokedSet.has(recipientGrant.grantId)) {
        routedRevokedIds.push(recipientGrant.grantId);
      }
      routedRevokedIds.sort(compareAscii);
      const res = revalidateTransferRead({
        version: TRANSFER_VERSION, readAt, createdAt: input.scoringConsent.receiptCreatedAt.raw,
        custodianNonce: tIn.sourceContext.custodianNonce, source: sourceId, recipient: tIn.requestedRecipient,
        purpose: input.recipientTransferRef.purpose, handle: input.recipientTransferRef.handle,
        payloadDigest: input.recipientTransferRef.payloadDigest, scopeDigest: transferReport.custodianReceipt.scopeDigest,
        currentEpochs, revokedGrantIds: routedRevokedIds, sourceGrant, recipientGrant, custodianReceipt: transferReport.custodianReceipt, highWater: currentHighWater
      });
      currentHighWater = res.highWater;
      for (const iss of res.issues) addPreScoreIssue(preScoreIssues, iss.code, iss.scope);
      return res.allowed && !crossSideViolation;
    };
    for (const item of schedule) {
      casesChecked += 1;
      if (runReval(item.readAt, item.currentEpochs, item.sourceRevokedGrantIds, item.recipientRevokedGrantIds, item.sourceGrant, item.recipientGrant)) casesAllowed += 1;
      else casesDenied += 1;
    }
    finalRevalidationAllowed = runReval(input.scoringConsent.gradingAt.raw, input.scoringConsent.currentEpochs, [], [], input.scoringConsent.sourceGrant, input.scoringConsent.recipientGrant);
  }

  const exposedReservedPools = [...exposedReservedSet].sort(compareAscii);
  const sensitiveSecrets = [
    sourceId, tIn.requestedRecipient, tIn.sourceContext.custodianNonce, input.blinding.custodianSeed, ...canaries,
    ...(tIn.review ? [tIn.review.reviewerId] : []), ...(tIn.sourceGrant ? [tIn.sourceGrant.grantId] : []),
    ...(tIn.recipientGrant ? [tIn.recipientGrant.grantId] : []),
    ...(typeof tIn.candidate.rawExample === 'string' ? [tIn.candidate.rawExample] : []),
    ...(typeof tIn.candidate.freeText === 'string' ? [tIn.candidate.freeText] : [])
  ];
  for (const c of input.rawSealInput.cases) sensitiveSecrets.push(c.task, c.patch, c.check);
  for (const h of input.rawSealInput.history) for (const e of h.entries) sensitiveSecrets.push(e.task, e.patch, e.check);

  const baseReport = {
    version: input.version, policy: COMPARISON_POLICY_ID, status: 'withheld', passed: false, scoringExecuted: false,
    furtherScopedTestPermitted: false, projectsIsolated: true, transferDecision: 'stop_and_keep_isolated',
    mockOnly: true, adoptionAuthorized: false, autoInstallAuthorized: false, liveRetrievalAuthorized: false,
    realHumanSignOff: false, actualRecipientBenefitAsserted: false,
    poolRetirementRequired: exposedReservedPools.length > 0, custodianTrustBoundary: 'external_custodian_offline_mock_only',
    frozenInputDigest,
    scope: {
      mode: input.scopeBody.mode === 'mock_only' ? 'mock_only' : null,
      targetPool: input.scopeBody.targetPool === TARGET_POOL ? TARGET_POOL : null,
      minCases: input.scopeBody.minCases,
      minNetGain: input.scopeBody.minNetGain,
      requiredRepeats: repeatsExact ? [...REQUIRED_REPEATS] : null,
      scopeDigestMatched
    },
    transfer: { policy: TRANSFER_POLICY_ID, allowed: transferAllowed, receiptDigestMatched, recipientRefMatched, casesChecked, casesAllowed, casesDenied, finalRevalidationAllowed, issueCount: transferReport.issues.length },
    seal: { policy: originalSeal.policy, sealed: originalSeal.sealed, manifestDigestMatched, expectedManifestDigest: input.manifestDigest, actualManifestDigest: manifestDigestMatched ? originalSeal.manifestDigest : null, pool: TARGET_POOL, poolDigest: manifestDigestMatched && originalSeal.poolDigests ? originalSeal.poolDigests[TARGET_POOL] : null, rolesSeparated, issueCount: originalSeal.issues.length },
    blinding: { blindDecisionsDigestMatched, baselineDigestMatched, armIdsVerified, leakageDetected, exposedReservedPools }
  };

  // Fail-closed preflight: NEVER project or disclose held-out scores/identities if any preflight gate failed.
  if (preScoreIssues.size > 0) {
    const preflightIssues = sortedPreScoreIssues(preScoreIssues);
    return finalizeReport({
      ...baseReport, summary: emptySummary(input.blindDecisions.length, input.scopeBody.minNetGain, preflightIssues.length),
      identities: null, repeats: null, issues: preflightIssues
    }, sensitiveSecrets);
  }

  // In-memory synthetic pool-tag projection (swap only 17B <-> 16B; originals untouched) into Stage 16B evaluateDrift.
  const projectedSealInput = {
    ...input.rawSealInput,
    cases: input.rawSealInput.cases.map((c) => ({ ...c, pool: c.pool === TARGET_POOL ? DRIFT_POOL : c.pool === DRIFT_POOL ? TARGET_POOL : c.pool }))
  };
  let driftReport;
  try {
    const projectedSeal = evaluateSeal(projectedSealInput);
    if (!projectedSeal.sealed) addPreScoreIssue(preScoreIssues, 'projection_seal_failed', 'seal');
    else driftReport = evaluateDrift({ version: COMPARISON_VERSION, sealInput: projectedSealInput, manifestDigest: projectedSeal.manifestDigest, baselineDigest: input.expectedBaselineDigest, baseline: controlRows, candidate: treatmentRows });
  } catch (err) {
    if (err instanceof InvalidSealInputError || err instanceof InvalidDriftInputError) failInput('invalid projection input');
    throw err;
  }

  if (!driftReport || !driftReport.repeats || !driftReport.identities) {
    addPreScoreIssue(preScoreIssues, 'drift_comparator_withheld', 'comparator');
    const issues = sortedPreScoreIssues(preScoreIssues);
    return finalizeReport({ ...baseReport, summary: emptySummary(input.blindDecisions.length, input.scopeBody.minNetGain, issues.length), identities: null, repeats: null, issues }, sensitiveSecrets);
  }

  const issueMap = new Map();
  for (const iss of driftReport.issues) {
    const normalized = { ...iss };
    if (normalized.arm === 'baseline') normalized.arm = 'control';
    else if (normalized.arm === 'candidate') normalized.arm = 'treatment';
    if (normalized.pool === DRIFT_POOL) normalized.pool = TARGET_POOL;
    else if (normalized.pool === TARGET_POOL) normalized.pool = DRIFT_POOL;
    addIssue(issueMap, normalized);
  }

  const repeats = {}; const netGainByRepeat = {}; const gainedByRepeat = {}; const lostByRepeat = {};
  const controlCleanAlertsByRepeat = {}; const treatmentCleanAlertsByRepeat = {};
  for (const r of REQUIRED_REPEATS) {
    const key = String(r);
    const rep = driftReport.repeats[key];
    const newlyCorrectIds = [...rep.identities.gainedIds];
    const lostIds = [...rep.identities.lostIds];
    const netGain = newlyCorrectIds.length - lostIds.length;
    if (netGain < input.scopeBody.minNetGain) addIssue(issueMap, { code: 'net_gain_below_threshold', scope: 'benefit', repeat: r, netGain, minNetGain: input.scopeBody.minNetGain });
    netGainByRepeat[key] = netGain; gainedByRepeat[key] = newlyCorrectIds.length; lostByRepeat[key] = lostIds.length;
    controlCleanAlertsByRepeat[key] = rep.counts.baselineCleanAlerts; treatmentCleanAlertsByRepeat[key] = rep.counts.candidateCleanAlerts;
    repeats[key] = {
      repeat: r, expectedCases: rep.expectedCases, pairedCases: rep.pairedCases, newlyCorrectIds, lostIds,
      retainedIds: [...rep.identities.retainedIds], undetectedIds: [...rep.identities.undetectedIds],
      controlCleanAlertIds: [...rep.identities.baselineCleanAlertIds], treatmentCleanAlertIds: [...rep.identities.candidateCleanAlertIds],
      counts: { newlyCorrect: newlyCorrectIds.length, lost: lostIds.length, netGain, retained: rep.counts.retained, undetected: rep.counts.undetected, controlCleanAlerts: rep.counts.baselineCleanAlerts, treatmentCleanAlerts: rep.counts.candidateCleanAlerts },
      effort: rep.effort
    };
  }

  const r1Gained = new Set(repeats['1'].newlyCorrectIds);
  const identities = {
    gainedAllRepeatsIds: repeats['2'].newlyCorrectIds.filter((id) => r1Gained.has(id)).sort(compareAscii),
    gainedAnyRepeatIds: [...driftReport.identities.gainedIds], lostIds: [...driftReport.identities.lostIds],
    controlCleanAlertIds: [...driftReport.identities.baselineCleanAlertIds], treatmentCleanAlertIds: [...driftReport.identities.candidateCleanAlertIds],
    unstableControlIds: [...driftReport.identities.unstableBaselineIds], unstableTreatmentIds: [...driftReport.identities.unstableCandidateIds]
  };
  const finalIssues = sortedIssues(issueMap);
  const passed = finalIssues.length === 0 && driftReport.passed === true;

  return finalizeReport({
    ...baseReport, status: passed ? 'measured' : 'withheld', passed, scoringExecuted: true,
    furtherScopedTestPermitted: passed, projectsIsolated: true,
    transferDecision: passed ? 'permit_further_scoped_test_only' : 'stop_and_keep_isolated',
    poolRetirementRequired: true,
    summary: {
      pool: TARGET_POOL, sealedPoolCases: pool17BCases.length, blindDecisionRows: input.blindDecisions.length,
      minNetGainRequired: input.scopeBody.minNetGain, netGainByRepeat, gainedByRepeat, lostByRepeat,
      controlCleanAlertsByRepeat, treatmentCleanAlertsByRepeat, issueCount: finalIssues.length
    },
    identities, repeats, issues: finalIssues
  }, sensitiveSecrets);
}

export function evaluateRecipientComparisonJson(text) {
  let parsed;
  try { parsed = parseStrictJson(text); }
  catch (err) { if (err instanceof InvalidSealInputError) failInput('malformed JSON'); throw err; }
  return evaluateRecipientComparison(parsed);
}

async function readBoundedStdin() {
  const chunks = []; let total = 0;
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
      process.stderr.write('Invalid recipient comparison input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const report = evaluateRecipientComparisonJson(await readBoundedStdin());
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.passed ? 0 : 1;
    } catch (err) {
      process.stderr.write(err instanceof InvalidRecipientComparisonInputError ? 'Invalid recipient comparison input.\n' : 'Recipient comparison evaluation failed.\n');
      process.exitCode = 2;
    }
  })();
}
