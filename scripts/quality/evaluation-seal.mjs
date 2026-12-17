#!/usr/bin/env node
/**
 * Stage 16A offline evaluation set seal validator (Node.js 18.18+ built-ins only).
 *
 * Usage (CLI):
 *   node scripts/quality/evaluation-seal.mjs < manifest-input.json
 *
 * Stdin format (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, max 16 MiB, version 1):
 * {
 *   "version": 1,
 *   "roles": { "author": "<id>", "writer": "<id>", "developer": "<id>", "custodian": "<id>" },
 *   "keyDigest": "<nonzero-64-hex-sha256>",
 *   "splitApproved": true,
 *   "audit": {
 *     "mode": "machine_only_fallback" | "human",
 *     "reports": [{ "reviewer": "<id>", "digest": "<nonzero-64-hex-sha256>", "hits": ["<caseId>"] }]
 *   },
 *   "history": [
 *     {
 *       "source": "11B" | "11B-independent" | "11C" | "11D" | "dev",
 *       "digest": "<nonzero-64-hex-sha256>",
 *       "entries": [{ "id": "<id>", "task": "<text>", "patch": "<text>", "check": "<text>" }]
 *     }
 *   ],
 *   "cases": [
 *     {
 *       "id": "<id>",
 *       "pool": "16B" | "13B" | "17B",
 *       "task": "<text>",
 *       "patch": "<text>",
 *       "check": "<text>",
 *       "budget": 10,
 *       "retired": false,
 *       "witness": [true, true]
 *     }
 *   ],
 *   "labels": [
 *     { "reviewer": "<id>", "values": [{ "id": "<caseId>", "fault": true }] }
 *   ],
 *   "truth": [
 *     { "id": "<caseId>", "fault": true }
 *   ]
 * }
 *
 * Exit codes:
 *   0 - Sealed (all structural and gate requirements passed; manifestDigest is populated)
 *   1 - Well-formed input, withheld (manifestDigest is null; issues list safe IDs and reason codes)
 *   2 - Malformed JSON, duplicate JSON keys, schema violation, or extra CLI arguments (empty stdout)
 *
 * Exports:
 *   SEAL_VERSION, SEAL_POLICY_ID, REQUIRED_POOLS, REQUIRED_HISTORY_SOURCES,
 *   MIN_CASES_PER_POOL, KAPPA_THRESHOLD, InvalidSealInputError, parseStrictJson,
 *   normalizeContent, canonicalJson, sha256Hex, computeCohenKappa,
 *   evaluateSeal, evaluateSealJson
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEAL_VERSION = 1;
export const SEAL_POLICY_ID = 'evaluation-seal-16a-v1';
export const REQUIRED_POOLS = Object.freeze(['16B', '13B', '17B']);
export const REQUIRED_HISTORY_SOURCES = Object.freeze([
  '11B',
  '11B-independent',
  '11C',
  '11D',
  'dev'
]);
export const MIN_CASES_PER_POOL = 30;
export const KAPPA_THRESHOLD = 0.6;

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_DEPTH = 16;
const MAX_ARRAY_LEN = 10_000;
const MAX_STRING_BYTES = 1024 * 1024;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const POS_INT_LITERAL_RE = /^[1-9]\d*$/;

const ROOT_KEYS = Object.freeze([
  'version',
  'roles',
  'keyDigest',
  'splitApproved',
  'audit',
  'history',
  'cases',
  'labels',
  'truth'
]);
const ROLE_KEYS = Object.freeze(['author', 'writer', 'developer', 'custodian']);
const AUDIT_KEYS = Object.freeze(['mode', 'reports']);
const AUDIT_REPORT_KEYS = Object.freeze(['reviewer', 'digest', 'hits']);
const HISTORY_KEYS = Object.freeze(['source', 'digest', 'entries']);
const HISTORY_ENTRY_KEYS = Object.freeze(['id', 'task', 'patch', 'check']);
const CASE_KEYS = Object.freeze([
  'id',
  'pool',
  'task',
  'patch',
  'check',
  'budget',
  'retired',
  'witness'
]);
const LABEL_VECTOR_KEYS = Object.freeze(['reviewer', 'values']);
const LABEL_VALUE_KEYS = Object.freeze(['id', 'fault']);

const AUDIT_MODES = new Set(['machine_only_fallback', 'human']);
const REQUIRED_POOL_SET = new Set(REQUIRED_POOLS);
const REQUIRED_HISTORY_SET = new Set(REQUIRED_HISTORY_SOURCES);
const CONTENT_FIELDS = Object.freeze(['task', 'patch', 'check']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class InvalidSealInputError extends Error {
  constructor(message = 'Invalid evaluation seal input.') {
    super(message);
    this.name = 'InvalidSealInputError';
  }
}

class JsonNumber {
  constructor(raw, value) {
    this.raw = raw;
    this.value = value;
  }
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

function assertSafeId(val, fieldLabel) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) {
    throw new InvalidSealInputError(`Invalid evaluation seal input: invalid identifier for ${fieldLabel}.`);
  }
  return val;
}

function assertNonZeroSha256(val, fieldLabel) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) {
    throw new InvalidSealInputError(`Invalid evaluation seal input: invalid SHA-256 digest for ${fieldLabel}.`);
  }
  return val;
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

function assertNonEmptyText(val, fieldLabel) {
  if (typeof val !== 'string' || hasUnpairedSurrogate(val) || Buffer.byteLength(val, 'utf8') > MAX_STRING_BYTES) {
    throw new InvalidSealInputError(`Invalid evaluation seal input: invalid text for ${fieldLabel}.`);
  }
  const normalized = normalizeContent(val);
  if (normalized.length === 0) {
    throw new InvalidSealInputError(`Invalid evaluation seal input: empty text for ${fieldLabel}.`);
  }
  return { raw: val, normalized };
}

function assertLiteralOne(val) {
  if (val instanceof JsonNumber) {
    if (val.raw !== '1') {
      throw new InvalidSealInputError('Invalid evaluation seal input: unsupported version.');
    }
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) {
    throw new InvalidSealInputError('Invalid evaluation seal input: unsupported version.');
  }
  return 1;
}

function assertPositiveSafeInt(val, fieldLabel) {
  if (val instanceof JsonNumber) {
    if (!POS_INT_LITERAL_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 1) {
      throw new InvalidSealInputError(`Invalid evaluation seal input: invalid positive integer for ${fieldLabel}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
    throw new InvalidSealInputError(`Invalid evaluation seal input: invalid positive integer for ${fieldLabel}.`);
  }
  return val;
}

function assertBoolean(val, fieldLabel) {
  if (typeof val !== 'boolean') {
    throw new InvalidSealInputError(`Invalid evaluation seal input: invalid boolean for ${fieldLabel}.`);
  }
  return val;
}

function assertBoundedArray(val, fieldLabel) {
  if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN) {
    throw new InvalidSealInputError(`Invalid evaluation seal input: invalid array for ${fieldLabel}.`);
  }
  return val;
}

// Strict RFC 8259 JSON parser rejecting BOM, duplicate keys (including escaped forms),
// lone surrogates, unescaped control chars, excessive nesting/size, and trailing tokens.
export function parseStrictJson(text) {
  if (typeof text !== 'string') {
    throw new InvalidSealInputError('Invalid evaluation seal input: malformed JSON.');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_STDIN_BYTES) {
    throw new InvalidSealInputError('Invalid evaluation seal input: input size limit exceeded.');
  }
  if (text.length === 0 || text.charCodeAt(0) === 0xfeff) {
    throw new InvalidSealInputError('Invalid evaluation seal input: malformed JSON.');
  }

  const len = text.length;
  let pos = 0;
  let depth = 0;

  function fail() {
    throw new InvalidSealInputError('Invalid evaluation seal input: malformed JSON.');
  }

  function skipWs() {
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  }

  function parseHex4() {
    if (pos + 4 > len) fail();
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = text.charCodeAt(pos + i);
      let d;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else fail();
      code = (code << 4) | d;
    }
    pos += 4;
    return code;
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) fail();
    pos += 1;
    let out = '';
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        if (Buffer.byteLength(out, 'utf8') > MAX_STRING_BYTES) fail();
        return out;
      }
      if (c < 0x20) fail();
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) fail();
        const esc = text.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22: out += '"'; break;
          case 0x5c: out += '\\'; break;
          case 0x2f: out += '/'; break;
          case 0x62: out += '\b'; break;
          case 0x66: out += '\f'; break;
          case 0x6e: out += '\n'; break;
          case 0x72: out += '\r'; break;
          case 0x74: out += '\t'; break;
          case 0x75: {
            const unit = parseHex4();
            if (unit >= 0xd800 && unit <= 0xdbff) {
              if (pos + 2 > len || text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75) {
                fail();
              }
              pos += 2;
              const low = parseHex4();
              if (low < 0xdc00 || low > 0xdfff) fail();
              out += String.fromCharCode(unit, low);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              fail();
            } else {
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            fail();
        }
      } else if (c >= 0xd800 && c <= 0xdbff) {
        if (pos + 1 >= len) fail();
        const next = text.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) fail();
        out += text.slice(pos, pos + 2);
        pos += 2;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        fail();
      } else {
        out += text[pos];
        pos += 1;
      }
      if (out.length > MAX_STRING_BYTES) fail();
    }
    fail();
  }

  function parseNumber() {
    const start = pos;
    if (text.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) fail();
    const first = text.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    } else {
      fail();
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len) fail();
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) fail();
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    }
    if (pos < len && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) pos += 1;
      if (pos >= len) fail();
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) fail();
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    }
    const rawSlice = text.slice(start, pos);
    const num = Number(rawSlice);
    if (!Number.isFinite(num)) fail();
    return new JsonNumber(rawSlice, num);
  }

  function parseArray() {
    pos += 1;
    depth += 1;
    if (depth > MAX_DEPTH) fail();
    const arr = [];
    skipWs();
    if (pos < len && text.charCodeAt(pos) === 0x5d) {
      pos += 1;
      depth -= 1;
      return arr;
    }
    for (;;) {
      skipWs();
      arr.push(parseValue());
      if (arr.length > MAX_ARRAY_LEN) fail();
      skipWs();
      if (pos >= len) fail();
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x5d) {
        pos += 1;
        depth -= 1;
        return arr;
      } else {
        fail();
      }
    }
  }

  function parseObject() {
    pos += 1;
    depth += 1;
    if (depth > MAX_DEPTH) fail();
    const obj = Object.create(null);
    const seen = new Set();
    skipWs();
    if (pos < len && text.charCodeAt(pos) === 0x7d) {
      pos += 1;
      depth -= 1;
      return obj;
    }
    for (;;) {
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x22) fail();
      const key = parseString();
      if (seen.has(key)) fail();
      seen.add(key);
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) fail();
      pos += 1;
      skipWs();
      const val = parseValue();
      Object.defineProperty(obj, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true
      });
      skipWs();
      if (pos >= len) fail();
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x7d) {
        pos += 1;
        depth -= 1;
        return obj;
      } else {
        fail();
      }
    }
  }

  function parseValue() {
    if (pos >= len) fail();
    const c = text.charCodeAt(pos);
    if (c === 0x7b) return parseObject();
    if (c === 0x5b) return parseArray();
    if (c === 0x22) return parseString();
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) return parseNumber();
    if (text.startsWith('true', pos)) {
      pos += 4;
      return true;
    }
    if (text.startsWith('false', pos)) {
      pos += 5;
      return false;
    }
    if (text.startsWith('null', pos)) {
      pos += 4;
      return null;
    }
    fail();
  }

  skipWs();
  const root = parseValue();
  skipWs();
  if (pos !== len) fail();
  return root;
}

// Applies NFKC + upper/lower/NFKC folding + whitespace removal (Node 18.18+ built-ins only).
// Covers multi-character case expansions such as Strasse/Straße and Greek final sigma; narrower
// than full Unicode NFKC_Casefold for Turkic dotted-I (U+0130), default-ignorable code points,
// and rare CaseFolding.txt mappings that do not round-trip through JS toUpperCase/toLowerCase.
export function normalizeContent(text) {
  if (typeof text !== 'string' || hasUnpairedSurrogate(text)) {
    throw new InvalidSealInputError('Invalid evaluation seal input: invalid text.');
  }
  return text.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC').replace(/\s+/gu, '');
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
    if (value[key] === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${parts.join(',')}}`;
}

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function computeCohenKappa(firstDecisions, secondDecisions) {
  if (!Array.isArray(firstDecisions) || !Array.isArray(secondDecisions)) {
    throw new InvalidSealInputError('Invalid evaluation seal input: kappa decisions must be arrays.');
  }
  if (firstDecisions.length !== secondDecisions.length) {
    throw new InvalidSealInputError('Invalid evaluation seal input: kappa decision lengths must match.');
  }

  let a = 0n;
  let b = 0n;
  let c = 0n;
  let d = 0n;
  for (let i = 0; i < firstDecisions.length; i += 1) {
    const v1 = Boolean(firstDecisions[i]);
    const v2 = Boolean(secondDecisions[i]);
    if (v1 && v2) a += 1n;
    else if (v1 && !v2) b += 1n;
    else if (!v1 && v2) c += 1n;
    else d += 1n;
  }

  const n = a + b + c + d;
  if (n === 0n) {
    return {
      method: 'unweighted_cohen_kappa',
      items: 0,
      observedAgreement: null,
      expectedAgreement: null,
      kappa: null,
      kappaRational: null,
      defined: false,
      threshold: KAPPA_THRESHOLD,
      meetsThreshold: false
    };
  }

  const num = 2n * (a * d - b * c);
  const den = (a + b) * (b + d) + (c + d) * (a + c);
  const nNum = Number(n);
  const po = Number(a + d) / nNum;
  const pe = Number((a + b) * (a + c) + (c + d) * (b + d)) / (nNum * nNum);

  if (den === 0n) {
    return {
      method: 'unweighted_cohen_kappa',
      items: nNum,
      observedAgreement: po,
      expectedAgreement: pe,
      kappa: null,
      kappaRational: null,
      defined: false,
      threshold: KAPPA_THRESHOLD,
      meetsThreshold: false
    };
  }

  return {
    method: 'unweighted_cohen_kappa',
    items: nNum,
    observedAgreement: po,
    expectedAgreement: pe,
    kappa: Number(num) / Number(den),
    kappaRational: { numerator: num.toString(), denominator: den.toString() },
    defined: true,
    threshold: KAPPA_THRESHOLD,
    meetsThreshold: 5n * num >= 3n * den
  };
}

function validateInputSchema(raw) {
  if (!hasExactKeys(raw, ROOT_KEYS)) {
    throw new InvalidSealInputError('Invalid evaluation seal input: invalid top-level schema.');
  }
  const version = assertLiteralOne(raw.version);

  if (!hasExactKeys(raw.roles, ROLE_KEYS)) {
    throw new InvalidSealInputError('Invalid evaluation seal input: invalid roles schema.');
  }
  const roles = {
    author: assertSafeId(raw.roles.author, 'roles.author'),
    writer: assertSafeId(raw.roles.writer, 'roles.writer'),
    developer: assertSafeId(raw.roles.developer, 'roles.developer'),
    custodian: assertSafeId(raw.roles.custodian, 'roles.custodian')
  };

  const keyDigest = assertNonZeroSha256(raw.keyDigest, 'keyDigest');
  const splitApproved = assertBoolean(raw.splitApproved, 'splitApproved');

  if (!hasExactKeys(raw.audit, AUDIT_KEYS)) {
    throw new InvalidSealInputError('Invalid evaluation seal input: invalid audit schema.');
  }
  if (typeof raw.audit.mode !== 'string' || !AUDIT_MODES.has(raw.audit.mode)) {
    throw new InvalidSealInputError('Invalid evaluation seal input: invalid audit.mode.');
  }
  const rawReports = assertBoundedArray(raw.audit.reports, 'audit.reports');
  const reports = rawReports.map((rep) => {
    if (!hasExactKeys(rep, AUDIT_REPORT_KEYS)) {
      throw new InvalidSealInputError('Invalid evaluation seal input: invalid audit report schema.');
    }
    const reviewer = assertSafeId(rep.reviewer, 'audit.reports.reviewer');
    const digest = assertNonZeroSha256(rep.digest, 'audit.reports.digest');
    const rawHits = assertBoundedArray(rep.hits, 'audit.reports.hits');
    const hits = rawHits.map((h) => assertSafeId(h, 'audit.reports.hits'));
    return { reviewer, digest, hits };
  });

  const rawHistory = assertBoundedArray(raw.history, 'history');
  const history = rawHistory.map((src) => {
    if (!hasExactKeys(src, HISTORY_KEYS)) {
      throw new InvalidSealInputError('Invalid evaluation seal input: invalid history schema.');
    }
    const source = assertSafeId(src.source, 'history.source');
    const digest = assertNonZeroSha256(src.digest, 'history.digest');
    const rawEntries = assertBoundedArray(src.entries, 'history.entries');
    const entries = rawEntries.map((entry) => {
      if (!hasExactKeys(entry, HISTORY_ENTRY_KEYS)) {
        throw new InvalidSealInputError('Invalid evaluation seal input: invalid history entry schema.');
      }
      const id = assertSafeId(entry.id, 'history.entries.id');
      const task = assertNonEmptyText(entry.task, 'history.entries.task');
      const patch = assertNonEmptyText(entry.patch, 'history.entries.patch');
      const check = assertNonEmptyText(entry.check, 'history.entries.check');
      return {
        id,
        taskDigest: sha256Hex(task.normalized),
        patchDigest: sha256Hex(patch.normalized),
        checkDigest: sha256Hex(check.normalized),
        rawTaskDigest: sha256Hex(task.raw),
        rawPatchDigest: sha256Hex(patch.raw),
        rawCheckDigest: sha256Hex(check.raw)
      };
    });
    return { source, digest, entries };
  });

  const rawCases = assertBoundedArray(raw.cases, 'cases');
  const cases = rawCases.map((c) => {
    if (!hasExactKeys(c, CASE_KEYS)) {
      throw new InvalidSealInputError('Invalid evaluation seal input: invalid case schema.');
    }
    const id = assertSafeId(c.id, 'cases.id');
    const pool = assertSafeId(c.pool, 'cases.pool');
    const task = assertNonEmptyText(c.task, 'cases.task');
    const patch = assertNonEmptyText(c.patch, 'cases.patch');
    const check = assertNonEmptyText(c.check, 'cases.check');
    const budget = assertPositiveSafeInt(c.budget, 'cases.budget');
    const retired = assertBoolean(c.retired, 'cases.retired');
    const rawWitness = assertBoundedArray(c.witness, 'cases.witness');
    const witness = rawWitness.map((w) => assertBoolean(w, 'cases.witness'));
    return {
      id,
      pool,
      budget,
      retired,
      witness,
      taskDigest: sha256Hex(task.normalized),
      patchDigest: sha256Hex(patch.normalized),
      checkDigest: sha256Hex(check.normalized),
      rawTaskDigest: sha256Hex(task.raw),
      rawPatchDigest: sha256Hex(patch.raw),
      rawCheckDigest: sha256Hex(check.raw)
    };
  });

  const rawLabels = assertBoundedArray(raw.labels, 'labels');
  const labels = rawLabels.map((vec) => {
    if (!hasExactKeys(vec, LABEL_VECTOR_KEYS)) {
      throw new InvalidSealInputError('Invalid evaluation seal input: invalid label vector schema.');
    }
    const reviewer = assertSafeId(vec.reviewer, 'labels.reviewer');
    const rawValues = assertBoundedArray(vec.values, 'labels.values');
    const values = rawValues.map((v) => {
      if (!hasExactKeys(v, LABEL_VALUE_KEYS)) {
        throw new InvalidSealInputError('Invalid evaluation seal input: invalid label value schema.');
      }
      return {
        id: assertSafeId(v.id, 'labels.values.id'),
        fault: assertBoolean(v.fault, 'labels.values.fault')
      };
    });
    return { reviewer, values };
  });

  const rawTruth = assertBoundedArray(raw.truth, 'truth');
  const truth = rawTruth.map((t) => {
    if (!hasExactKeys(t, LABEL_VALUE_KEYS)) {
      throw new InvalidSealInputError('Invalid evaluation seal input: invalid truth entry schema.');
    }
    return {
      id: assertSafeId(t.id, 'truth.id'),
      fault: assertBoolean(t.fault, 'truth.fault')
    };
  });

  return {
    version,
    roles,
    keyDigest,
    splitApproved,
    audit: { mode: raw.audit.mode, reports },
    history,
    cases,
    labels,
    truth
  };
}

function addIssue(issueMap, issue) {
  const key = canonicalJson(issue);
  if (!issueMap.has(key)) {
    issueMap.set(key, issue);
  }
}

export function evaluateSeal(rawInput) {
  const input = validateInputSchema(rawInput);
  const issueMap = new Map();

  if (!input.splitApproved) {
    addIssue(issueMap, { code: 'split_not_approved' });
  }

  // 1. Role, label reviewer, and auditor distinctness (case-insensitive to block spoofing)
  const actorUses = new Map();
  const recordActor = (id, roleName) => {
    const norm = id.toLowerCase();
    const list = actorUses.get(norm) ?? [];
    list.push({ id, role: roleName });
    actorUses.set(norm, list);
  };
  recordActor(input.roles.author, 'author');
  recordActor(input.roles.writer, 'writer');
  recordActor(input.roles.developer, 'developer');
  recordActor(input.roles.custodian, 'custodian');
  for (const vec of input.labels) {
    recordActor(vec.reviewer, 'label_reviewer');
  }
  for (const rep of input.audit.reports) {
    recordActor(rep.reviewer, 'auditor');
  }

  let auditorHasRoleConflict = false;
  for (const uses of actorUses.values()) {
    if (uses.length > 1) {
      const canonicalId = uses.map((u) => u.id).sort(compareAscii)[0];
      const roleList = [...new Set(uses.map((u) => u.role))].sort(compareAscii);
      if (roleList.includes('auditor')) {
        auditorHasRoleConflict = true;
      }
      addIssue(issueMap, {
        code: 'non_distinct_actor_id',
        actorId: canonicalId,
        roles: roleList
      });
    }
  }

  // 2. Near-duplicate audit gates and required labels
  const nearDuplicateAudit = input.audit.mode;
  let humanNearDuplicateAudit = 'not_performed';
  if (input.audit.mode === 'machine_only_fallback') {
    humanNearDuplicateAudit = 'not_performed';
    if (input.audit.reports.length !== 2) {
      addIssue(issueMap, {
        code: 'audit_report_count_invalid',
        mode: input.audit.mode
      });
    }
  } else {
    if (input.audit.reports.length < 1) {
      addIssue(issueMap, {
        code: 'missing_audit_proof',
        mode: input.audit.mode
      });
    } else if (!auditorHasRoleConflict) {
      humanNearDuplicateAudit = 'performed';
    }
  }

  for (const rep of input.audit.reports) {
    for (const hitCaseId of rep.hits) {
      addIssue(issueMap, {
        code: 'near_duplicate_audit_hit',
        reviewer: rep.reviewer,
        caseId: hitCaseId
      });
    }
  }

  // 3. Historical panels: exact set 11B, 11B-independent, 11C, 11D, dev, one each, nonempty
  const historySourceCounts = new Map();
  const historyIds = new Map();
  const historyDigests = new Map();

  for (const src of input.history) {
    historySourceCounts.set(src.source, (historySourceCounts.get(src.source) ?? 0) + 1);
    if (!REQUIRED_HISTORY_SET.has(src.source)) {
      addIssue(issueMap, { code: 'unexpected_history_source', source: src.source });
    }
    if (src.entries.length === 0) {
      addIssue(issueMap, { code: 'empty_history_source', source: src.source });
    }
    for (const entry of src.entries) {
      const normId = entry.id.toLowerCase();
      const idMatches = historyIds.get(normId) ?? [];
      idMatches.push(src.source);
      historyIds.set(normId, idMatches);

      for (const field of CONTENT_FIELDS) {
        const digest = entry[`${field}Digest`];
        const list = historyDigests.get(digest) ?? [];
        list.push(src.source);
        historyDigests.set(digest, list);
      }
    }
  }

  for (const reqSource of REQUIRED_HISTORY_SOURCES) {
    const count = historySourceCounts.get(reqSource) ?? 0;
    if (count === 0) {
      addIssue(issueMap, { code: 'missing_history_source', source: reqSource });
    }
  }
  for (const [source, count] of historySourceCounts.entries()) {
    if (count > 1) {
      addIssue(issueMap, { code: 'duplicate_history_source', source });
    }
  }

  // 4. Cases: ID uniqueness, historical ID reuse, pools, witness, retired, normalized content overlap
  const caseIdNormCounts = new Map();
  const caseByExactId = new Map();
  const duplicateExactCaseIds = new Set();
  const caseDigestIndex = new Map();

  let witnessPassCount = 0;
  let witnessFailCount = 0;
  let retiredCount = 0;

  for (let idx = 0; idx < input.cases.length; idx += 1) {
    const c = input.cases[idx];
    const normId = c.id.toLowerCase();
    caseIdNormCounts.set(normId, (caseIdNormCounts.get(normId) ?? 0) + 1);

    if (caseByExactId.has(c.id)) {
      duplicateExactCaseIds.add(c.id);
    } else {
      caseByExactId.set(c.id, c);
    }

    if (historyIds.has(normId)) {
      for (const source of new Set(historyIds.get(normId))) {
        addIssue(issueMap, { code: 'historical_id_reuse', caseId: c.id, source });
      }
    }

    if (!REQUIRED_POOL_SET.has(c.pool)) {
      addIssue(issueMap, { code: 'unexpected_pool', caseId: c.id, pool: c.pool });
    }

    if (c.retired !== false) {
      retiredCount += 1;
      addIssue(issueMap, { code: 'retired_case_exposure', caseId: c.id, pool: c.pool });
    }

    const witnessOk = c.witness.length === 2 && c.witness[0] === true && c.witness[1] === true;
    if (witnessOk) {
      witnessPassCount += 1;
    } else {
      witnessFailCount += 1;
      addIssue(issueMap, { code: 'invalid_witness', caseId: c.id, pool: c.pool });
    }

    for (const field of CONTENT_FIELDS) {
      const digest = c[`${field}Digest`];
      if (historyDigests.has(digest)) {
        for (const source of new Set(historyDigests.get(digest))) {
          addIssue(issueMap, {
            code: 'historical_content_overlap',
            caseId: c.id,
            pool: c.pool,
            field,
            source
          });
        }
      }
      const list = caseDigestIndex.get(digest) ?? [];
      list.push({ idx, caseId: c.id, pool: c.pool, field });
      caseDigestIndex.set(digest, list);
    }
  }

  for (const c of input.cases) {
    if ((caseIdNormCounts.get(c.id.toLowerCase()) ?? 0) > 1) {
      addIssue(issueMap, { code: 'duplicate_case_id', caseId: c.id });
    }
  }

  for (const entries of caseDigestIndex.values()) {
    if (entries.length < 2) continue;
    const distinctCaseIndices = new Set(entries.map((e) => e.idx));
    if (distinctCaseIndices.size > 1) {
      for (const entry of entries) {
        addIssue(issueMap, {
          code: 'peer_content_overlap',
          caseId: entry.caseId,
          pool: entry.pool,
          field: entry.field
        });
      }
    } else {
      for (const entry of entries) {
        addIssue(issueMap, {
          code: 'self_field_content_overlap',
          caseId: entry.caseId,
          pool: entry.pool,
          field: entry.field
        });
      }
    }
  }

  // Unique unambiguous cases (excluding duplicate exact IDs from pairing)
  const uniqueCases = [...caseByExactId.values()]
    .filter((c) => !duplicateExactCaseIds.has(c.id))
    .sort((a, b) => compareAscii(a.id, b.id));

  // 5. Truth bijection
  const truthMap = new Map();
  const duplicateTruthIds = new Set();
  for (const t of input.truth) {
    if (truthMap.has(t.id)) {
      duplicateTruthIds.add(t.id);
      addIssue(issueMap, { code: 'duplicate_truth_id', caseId: t.id });
    } else {
      truthMap.set(t.id, t.fault);
    }
    if (!caseByExactId.has(t.id)) {
      addIssue(issueMap, { code: 'unknown_truth_case', caseId: t.id });
    }
  }
  for (const dupId of duplicateTruthIds) {
    truthMap.delete(dupId);
  }
  for (const c of uniqueCases) {
    if (!truthMap.has(c.id) && !duplicateTruthIds.has(c.id)) {
      addIssue(issueMap, { code: 'missing_truth_case', caseId: c.id, pool: c.pool });
    }
  }

  // 6. Labels bijection, truth matching, and per-pool kappa
  if (input.labels.length !== 2) {
    addIssue(issueMap, { code: 'label_reviewer_count_invalid' });
  }

  const normalizedLabelVectors = input.labels.map((vec) => {
    const valMap = new Map();
    const dupIds = new Set();
    for (const v of vec.values) {
      if (valMap.has(v.id)) {
        dupIds.add(v.id);
        addIssue(issueMap, { code: 'duplicate_label_id', reviewer: vec.reviewer, caseId: v.id });
      } else {
        valMap.set(v.id, v.fault);
      }
      if (!caseByExactId.has(v.id)) {
        addIssue(issueMap, { code: 'unknown_label_case', reviewer: vec.reviewer, caseId: v.id });
      }
    }
    for (const dupId of dupIds) {
      valMap.delete(dupId);
    }
    for (const c of uniqueCases) {
      if (!valMap.has(c.id) && !dupIds.has(c.id)) {
        addIssue(issueMap, {
          code: 'missing_label_case',
          reviewer: vec.reviewer,
          caseId: c.id,
          pool: c.pool
        });
      }
    }

    const sortedValues = [...vec.values].sort((a, b) => {
      const idCmp = compareAscii(a.id, b.id);
      if (idCmp !== 0) return idCmp;
      return Number(a.fault) - Number(b.fault);
    });
    return {
      reviewer: vec.reviewer,
      valMap,
      sortedValues,
      sortKey: `${vec.reviewer}\0${canonicalJson(sortedValues)}`
    };
  });

  normalizedLabelVectors.sort((a, b) => compareAscii(a.sortKey, b.sortKey));

  const pools = {};
  for (const pool of REQUIRED_POOLS) {
    const poolCases = uniqueCases.filter((c) => c.pool === pool);
    let faultCount = 0;
    let cleanCount = 0;
    for (const c of poolCases) {
      if (truthMap.has(c.id)) {
        if (truthMap.get(c.id)) faultCount += 1;
        else cleanCount += 1;
      }
    }

    if (poolCases.length < MIN_CASES_PER_POOL) {
      addIssue(issueMap, { code: 'pool_under_minimum', pool });
    }
    if (faultCount < 1) {
      addIssue(issueMap, { code: 'pool_missing_fault_cases', pool });
    }
    if (cleanCount < 1) {
      addIssue(issueMap, { code: 'pool_missing_clean_cases', pool });
    }

    let truthMismatchCount = 0;
    let pairedLabelCount = 0;
    let agreementCount = 0;
    let disagreementCount = 0;
    let kappaResult = computeCohenKappa([], []);

    if (normalizedLabelVectors.length === 2) {
      const [v1, v2] = normalizedLabelVectors;
      const d1 = [];
      const d2 = [];
      for (const c of poolCases) {
        if (v1.valMap.has(c.id) && v2.valMap.has(c.id)) {
          const b1 = v1.valMap.get(c.id);
          const b2 = v2.valMap.get(c.id);
          d1.push(b1);
          d2.push(b2);
          pairedLabelCount += 1;
          if (b1 === b2) {
            agreementCount += 1;
            if (truthMap.has(c.id) && b1 !== truthMap.get(c.id)) {
              truthMismatchCount += 1;
              addIssue(issueMap, { code: 'truth_mismatch', pool, caseId: c.id });
            }
          } else {
            disagreementCount += 1;
            addIssue(issueMap, { code: 'label_disagreement', pool, caseId: c.id });
          }
        }
      }
      kappaResult = computeCohenKappa(d1, d2);
      if (!kappaResult.defined) {
        addIssue(issueMap, { code: 'undefined_kappa', pool });
      } else if (!kappaResult.meetsThreshold) {
        addIssue(issueMap, { code: 'kappa_below_threshold', pool });
      }
    }

    pools[pool] = {
      caseCount: poolCases.length,
      faultCount,
      cleanCount,
      pairedLabelCount,
      agreementCount,
      disagreementCount,
      truthMismatchCount,
      observedAgreement: kappaResult.observedAgreement,
      expectedAgreement: kappaResult.expectedAgreement,
      kappa: kappaResult.kappa,
      kappaRational: kappaResult.kappaRational,
      defined: kappaResult.defined,
      threshold: KAPPA_THRESHOLD,
      meetsThreshold: kappaResult.meetsThreshold
    };
  }

  // 7. Canonical order-independent audit/history summaries and sealed-only commitments
  const canonicalRoles = {
    author: input.roles.author,
    custodian: input.roles.custodian,
    developer: input.roles.developer,
    writer: input.roles.writer
  };

  const canonicalAuditReports = input.audit.reports
    .map((rep) => ({
      reviewer: rep.reviewer,
      digest: rep.digest,
      hits: [...rep.hits].sort(compareAscii)
    }))
    .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));

  const canonicalHistory = input.history
    .map((src) => {
      const sortedEntries = src.entries
        .map((e) => ({
          id: e.id,
          taskDigest: e.taskDigest,
          patchDigest: e.patchDigest,
          checkDigest: e.checkDigest,
          rawTaskDigest: e.rawTaskDigest,
          rawPatchDigest: e.rawPatchDigest,
          rawCheckDigest: e.rawCheckDigest
        }))
        .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
      return {
        source: src.source,
        digest: src.digest,
        entryCount: sortedEntries.length,
        entriesDigest: sha256Hex(canonicalJson(sortedEntries))
      };
    })
    .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));

  const issues = [...issueMap.entries()]
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map((entry) => entry[1]);

  const sealed = issues.length === 0;

  let commitments = null;
  let poolDigests = null;
  let manifestDigest = null;
  if (sealed) {
    const rolesDigest = sha256Hex(
      canonicalJson({ domain: `${SEAL_POLICY_ID}:roles`, roles: canonicalRoles })
    );
    const auditDigest = sha256Hex(
      canonicalJson({
        domain: `${SEAL_POLICY_ID}:audit`,
        mode: input.audit.mode,
        near_duplicate_audit: nearDuplicateAudit,
        human_near_duplicate_audit: humanNearDuplicateAudit,
        reports: canonicalAuditReports
      })
    );
    const historyDigest = sha256Hex(
      canonicalJson({ domain: `${SEAL_POLICY_ID}:history`, sources: canonicalHistory })
    );

    const canonicalCases = input.cases
      .map((c) => ({
        id: c.id,
        pool: c.pool,
        budget: c.budget,
        retired: c.retired,
        taskDigest: c.taskDigest,
        patchDigest: c.patchDigest,
        checkDigest: c.checkDigest,
        rawTaskDigest: c.rawTaskDigest,
        rawPatchDigest: c.rawPatchDigest,
        rawCheckDigest: c.rawCheckDigest
      }))
      .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
    const casesDigest = sha256Hex(
      canonicalJson({ domain: `${SEAL_POLICY_ID}:cases`, cases: canonicalCases })
    );

    const canonicalWitnesses = input.cases
      .map((c) => ({ id: c.id, pool: c.pool, passes: c.witness }))
      .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
    const witnessDigest = sha256Hex(
      canonicalJson({ domain: `${SEAL_POLICY_ID}:witness`, witnesses: canonicalWitnesses })
    );

    const canonicalTruth = [...input.truth].sort((a, b) => {
      const idCmp = compareAscii(a.id, b.id);
      if (idCmp !== 0) return idCmp;
      return Number(a.fault) - Number(b.fault);
    });
    const labelEvidenceDigest = sha256Hex(
      canonicalJson({
        domain: `${SEAL_POLICY_ID}:labels`,
        keyDigest: input.keyDigest,
        reviewers: normalizedLabelVectors.map((v) => ({
          reviewer: v.reviewer,
          values: v.sortedValues
        })),
        truth: canonicalTruth
      })
    );

    commitments = {
      keyDigest: input.keyDigest,
      rolesDigest,
      auditDigest,
      historyDigest,
      casesDigest,
      witnessDigest,
      labelEvidenceDigest
    };

    poolDigests = {};
    for (const pool of REQUIRED_POOLS) {
      const poolCaseRecords = canonicalCases.filter((c) => c.pool === pool);
      const poolWitnessRecords = canonicalWitnesses.filter((w) => w.pool === pool);
      poolDigests[pool] = sha256Hex(
        canonicalJson({
          domain: `${SEAL_POLICY_ID}:pool`,
          pool,
          keyDigest: input.keyDigest,
          cases: poolCaseRecords,
          witnesses: poolWitnessRecords
        })
      );
    }
    manifestDigest = sha256Hex(
      canonicalJson({
        policy: SEAL_POLICY_ID,
        version: SEAL_VERSION,
        sealed: true,
        splitApproved: true,
        adoptionAuthorized: false,
        roleAuthentication: 'custodian_asserted_unverified',
        near_duplicate_audit: nearDuplicateAudit,
        human_near_duplicate_audit: humanNearDuplicateAudit,
        commitments,
        poolDigests,
        pools
      })
    );
  }

  const outputPools = sealed
    ? pools
    : Object.fromEntries(
        REQUIRED_POOLS.map((pool) => {
          const { faultCount: _f, cleanCount: _c, truthMismatchCount: _t, ...safePool } = pools[pool];
          return [pool, safePool];
        })
      );

  const receipt = {
    version: SEAL_VERSION,
    policy: SEAL_POLICY_ID,
    status: sealed ? 'sealed' : 'withheld',
    sealed,
    adoptionAuthorized: false,
    roleAuthentication: 'custodian_asserted_unverified',
    human_near_duplicate_audit: humanNearDuplicateAudit,
    near_duplicate_audit: nearDuplicateAudit,
    manifestDigest,
    poolDigests,
    roles: canonicalRoles,
    reviewers: normalizedLabelVectors.map((v) => v.reviewer),
    audit: {
      mode: input.audit.mode,
      near_duplicate_audit: nearDuplicateAudit,
      human_near_duplicate_audit: humanNearDuplicateAudit,
      auditors: canonicalAuditReports.map((r) => ({
        reviewer: r.reviewer,
        digest: r.digest,
        hitCount: r.hits.length
      }))
    },
    history: canonicalHistory.map((h) => ({
      source: h.source,
      digest: h.digest,
      entryCount: h.entryCount
    }))
  };
  if (sealed) {
    receipt.commitments = commitments;
  }
  receipt.summary = {
    totalCases: input.cases.length,
    uniqueCases: uniqueCases.length,
    requiredPoolCount: REQUIRED_POOLS.length,
    witnessPassCount,
    witnessFailCount,
    retiredCount,
    issueCount: issues.length
  };
  receipt.pools = outputPools;
  receipt.issues = issues;
  return receipt;
}

export function evaluateSealJson(text) {
  return evaluateSeal(parseStrictJson(text));
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) {
      throw new InvalidSealInputError('Invalid evaluation seal input: input size limit exceeded.');
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) {
    throw new InvalidSealInputError('Invalid evaluation seal input: empty stdin.');
  }
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) {
    throw new InvalidSealInputError('Invalid evaluation seal input: UTF-8 BOM is not allowed.');
  }
  try {
    return UTF8_DECODER.decode(combined);
  } catch {
    throw new InvalidSealInputError('Invalid evaluation seal input: invalid UTF-8.');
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
      process.stderr.write('Invalid evaluation seal input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const text = await readBoundedStdin();
      const receipt = evaluateSealJson(text);
      process.stdout.write(`${JSON.stringify(receipt)}\n`);
      process.exitCode = receipt.sealed ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidSealInputError) {
        process.stderr.write('Invalid evaluation seal input.\n');
        process.exitCode = 2;
        return;
      }
      process.stderr.write('Evaluation seal failed.\n');
      process.exitCode = 2;
    }
  })();
}
