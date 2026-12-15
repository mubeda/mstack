#!/usr/bin/env node
// Inspect, manage, capture, and promote records in one authorized private local lesson store (schema v1).
// Usage:
//   node lessons.mjs <check|inspect|export> <dir> <scope> <key>
//   node lessons.mjs <disable|correct|delete> <dir> <scope> <key> <expected-digest> <id> confirm
//   node lessons.mjs capture-status <dir> project <key> <root>
//   node lessons.mjs capture-off-status <dir> project <key>
//   node lessons.mjs capture-on <dir> project <key> <root> <expected-consent-or-none> <expected-store-or-none> confirm
//   node lessons.mjs capture-off <dir> project <key> <expected-consent> confirm
//   node lessons.mjs capture <dir> project <key> <root> <expected-store-digest>
//   node lessons.mjs capture-proof <dir> project <key> <root> <expected-store-digest>
//   node lessons.mjs lesson-status <dir> project <key> <root> <id>
//   node lessons.mjs <verify-lesson|activate-lesson> <dir> project <key> <root> <expected-store-digest> <id> <advisory-digest> confirm
//   node lessons.mjs retrieval-status <dir> project <key> <root>
//   node lessons.mjs retrieval-off-status <dir> project <key>
//   node lessons.mjs retrieval-on <dir> project <key> <root> <expected-retrieval-or-none> <expected-store> confirm
//   node lessons.mjs retrieval-off <dir> project <key> <expected-retrieval> confirm
//   node lessons.mjs retrieve <dir> project <key> <root>
//   node lessons.mjs <mark-stale|reverify-lesson> <dir> project <key> <root> <expected-store-digest> <id> confirm
//   node lessons.mjs summary
//   node lessons.mjs classify <dir> project <key> <root> <expected-store-digest>
// Node.js 18+ built-ins and Git only. Emits one JSON line on stdout on success;
// on failure emits no stdout and one fixed diagnostic line on stderr.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_STORE_BYTES = 1024 * 1024;
const MAX_JSON_DEPTH = 12;
const MAX_TEXT_CHARS = 512;
const MAX_RETRIEVE_BYTES = 1500;
const MAX_RETRIEVE_TERMS = 24;
const MAX_TERM_BYTES = 32;

const UNICODE_WORD_EXACT_RE = /^[\p{L}\p{N}]+$/u;
const UNICODE_WORD_SCAN_RE = /[\p{L}\p{N}]+/gu;
const RETRIEVE_KEYS = ['version', 'caller', 'terms', 'size', 'context', 'currentSince'];
const RETRIEVE_SIZES = new Map([
  ['small', 1],
  ['standard', 3],
  ['complex', 5],
]);
const RETRIEVE_CONTEXTS = new Set(['current', 'unknown', 'stale', 'conflict']);

// These words still contribute to ranking after the problem establishes the subject.
const GENERIC_ANCHOR_TERMS = new Set([
  'a', 'add', 'after', 'all', 'an', 'and', 'any', 'apply', 'are', 'as', 'at', 'avoid', 'be',
  'before', 'by', 'can', 'change', 'check', 'do', 'does', 'each', 'ensure', 'fix', 'for',
  'from', 'get', 'handle', 'has', 'have', 'if', 'in', 'into', 'is', 'it', 'its', 'keep', 'make',
  'move', 'must', 'no', 'not', 'of', 'on', 'only', 'or', 'remove', 'replace', 'return', 'run',
  'set', 'should', 'that', 'the', 'then', 'this', 'to', 'under', 'update', 'use', 'when',
  'while', 'with', 'without',
]);

const HEX_32_RE = /^[0-9a-f]{32}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const DATE_YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const SCOPES = new Set(['project', 'personal', 'framework']);
const CATEGORIES = new Set([
  'finding',
  'diagnosis',
  'scenario',
  'ci',
  'correction',
  'solution',
  'decision',
  'benchmark',
]);
const APPLICABILITY_TAGS = new Set([
  'spec',
  'plan',
  'build',
  'review',
  'diagnose',
  'verify',
]);
const STATUSES = new Set([
  'Candidate',
  'Verified',
  'Active',
  'Stale',
  'Superseded',
]);

const STORE_KEYS = ['version', 'scope', 'key', 'lessons'];
const CONSENT_KEYS = ['version', 'key', 'rootDigest', 'enabled'];
const CAPTURE_KEYS = [
  'version',
  'category',
  'problem',
  'cause',
  'prevention',
  'applicability',
  'verifiedOn',
  'boundaryDigest',
  'verifiedCause',
  'origin',
];
const CAPTURE_PROOF_KEYS = [
  'version',
  'category',
  'problem',
  'cause',
  'prevention',
  'applicability',
  'verifiedOn',
  'originProofId',
  'verifiedCause',
  'origin',
];
const EDIT_KEYS = ['category', 'problem', 'cause', 'prevention', 'applicability'];
const REVERIFY_KEYS = ['version', 'verifiedOn', 'proofDigest', 'current', 'verifiedCause'];
const SUMMARY_KEYS = ['version', 'scope', 'key', 'events'];
const SUMMARY_EVENT_KEYS = ['id', 'kind'];
const SUMMARY_KINDS = new Set(['applied', 'new', 'merged', 'stale', 'proposed']);
const MAX_CLASSIFY_CHECKED = 128;
const CLASSIFY_KEYS = [
  'version',
  'selector',
  'cause',
  'responsibleSkill',
  'trigger',
  'checked',
  'critical',
  'reproducible',
];
const CLASSIFY_TRIGGERS = new Set(['recurrence', 'critical', 'request']);
const CLASSIFY_CAUSE_ACTIONS = new Map([
  ['reasoning', 'recheck-reasoning'],
  ['instruction', 'clarify-instruction'],
  ['missing-check', 'propose-evaluation'],
  ['model', 'review-selection'],
  ['project', 'local-fix'],
  ['external', 'check-dependency'],
]);
const RESPONSIBLE_SKILL_RE = /^mstack-[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_RESPONSIBLE_SKILL_CHARS = 64;
const LESSON_KEYS = [
  'id',
  'category',
  'problem',
  'cause',
  'prevention',
  'applicability',
  'sources',
  'occurrences',
  'status',
  'verifiedOn',
  'disabled',
  'supersedes',
];

const CONTROL_CHAR_RE = /[\x00-\x1F\x7F-\x9F\u2028\u2029]/;
const SENSITIVE_PATTERNS = [
  // URLs and URIs
  /\b(?:https?|ftp|ftps|ssh|git|file|ws|wss|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|ldap|ldaps|s3|gs):\/\//i,
  /\b(?:mailto|data):[^\s]+/i,
  /\bwww\.[a-z0-9-]+\.[a-z]{2,}/i,
  // POSIX and Windows absolute paths and home-relative paths
  /(?:^|[\s"'(\[{=,:])\/(?:home|Users|root|etc|var|tmp|usr|opt|proc|sys|dev|mnt|media|srv|bin|sbin|lib|private|Volumes|Applications|Library|System)\b/,
  /(?:^|[\s"'(\[{=,:])\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+/,
  /(?:^|[\s"'(\[{=,:])~\/[A-Za-z0-9._-]/,
  /(?:^|[\s"'(\[{=,:])[A-Za-z]:[\\/][^\s"'`]+/,
  /(?:^|[\s"'(\[{=,:])\\\\[A-Za-z0-9._-]+\\[^\s"'`]+/,
  // Key blocks and common credential tokens
  /-----BEGIN [A-Z0-9 ]+-----/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b|\bAKIA[0-9A-Z]{16}\b|\bASIA[0-9A-Z]{16}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}\b|\bAIza[0-9A-Za-z_-]{35}\b|\bnpm_[A-Za-z0-9]{20,}\b|\bpypi-[A-Za-z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/,
  /\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}\b/i,
  /\b(?:password|passwd|pwd|secret|client_secret|access_token|refresh_token|auth_token|token|api[_-]?key|private[_-]?key|session[_-]?key|cookie|credential|aws_secret_access_key)["']?\s*[:=]\s*["']?[^\s"'`]{4,}/i,
  // Private hosts and email addresses
  /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|lan|local)\b/i,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/,
  // Raw transcript markers
  /^(?:User|Assistant|System|Human|AI|Developer|Tool|Agent)\s*:/i,
  /\b(?:User|Human)\s*:.*\b(?:Assistant|AI|Agent)\s*:/i,
  /\[(?:USER|ASSISTANT|SYSTEM|HUMAN|TOOL_USE|TOOL_RESULT)\]/i,
  /<(?:user_request|system|assistant|human|tool_call|tool_response|transcript)\b/i,
  /\b(?:BEGIN|START)\s+(?:RAW\s+)?TRANSCRIPT\b/i,
];

class CliError extends Error {
  constructor(exitCode, diagnostic) {
    super(diagnostic);
    this.exitCode = exitCode;
    this.diagnostic = diagnostic;
  }
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeRootDigest(canonicalRoot) {
  return sha256Hex(Buffer.from(JSON.stringify(['mstack-learn-root-v1', canonicalRoot]), 'utf8'));
}

function computeCauseFingerprint(category, cause) {
  return sha256Hex(
    Buffer.from(JSON.stringify(['mstack-learn-cause-v1', category, cause.normalize('NFC')]), 'utf8'),
  );
}

function computeSourceId(key, boundaryDigest, fingerprint) {
  return sha256Hex(
    Buffer.from(JSON.stringify(['mstack-learn-source-v1', key, boundaryDigest, fingerprint]), 'utf8'),
  ).slice(0, 32);
}

function computeAdvisoryDigest(key, lesson) {
  return sha256Hex(
    Buffer.from(
      JSON.stringify([
        'mstack-learn-advice-v1',
        'project',
        key,
        lesson.category,
        lesson.problem.normalize('NFC'),
        lesson.cause.normalize('NFC'),
        lesson.prevention.normalize('NFC'),
        lesson.applicability,
      ]),
      'utf8',
    ),
  );
}

function computeReverifyReceipt(key, id, expectedStoreDigest, verifiedOn, proofDigest) {
  return sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-reverify-v1', key, id, expectedStoreDigest, verifiedOn, proofDigest]),
      'utf8',
    ),
  );
}

function hasSameCauseAmbiguityOrConflict(store, target) {
  if (target.status === 'Superseded') return false;
  const targetFp = computeCauseFingerprint(target.category, target.cause);
  for (const other of store.lessons) {
    if (other.id === target.id || other.status === 'Superseded') continue;
    if (computeCauseFingerprint(other.category, other.cause) === targetFp) {
      return true;
    }
  }
  return false;
}

function computeLessonConflict(store, target) {
  if (target.status === 'Superseded') return false;
  const targetFp = computeCauseFingerprint(target.category, target.cause);
  const targetPrevNfc = target.prevention.normalize('NFC');
  for (const other of store.lessons) {
    if (other.id === target.id || other.status === 'Superseded') continue;
    if (computeCauseFingerprint(other.category, other.cause) !== targetFp) continue;
    if (
      other.prevention.normalize('NFC') !== targetPrevNfc ||
      !arraysEqual(other.applicability, target.applicability)
    ) {
      return true;
    }
  }
  return false;
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function assertSupportedPlatform() {
  if (
    process.platform === 'win32' ||
    typeof process.getuid !== 'function' ||
    typeof fs.constants.O_NOFOLLOW !== 'number'
  ) {
    throw new CliError(4, 'private store unsupported');
  }
  const uid = process.getuid();
  if (typeof uid !== 'number' || !Number.isInteger(uid) || uid < 0) {
    throw new CliError(4, 'private store unsupported');
  }
  return BigInt(uid);
}

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function parseStrictJson(rawBytes) {
  if (rawBytes.length === 0 || rawBytes.length > MAX_STORE_BYTES) {
    throw new CliError(2, 'invalid');
  }
  // Reject UTF-8 BOM
  if (
    rawBytes.length >= 3 &&
    rawBytes[0] === 0xef &&
    rawBytes[1] === 0xbb &&
    rawBytes[2] === 0xbf
  ) {
    throw new CliError(2, 'invalid');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(rawBytes);
  } catch {
    throw new CliError(2, 'invalid');
  }
  if (hasLoneSurrogate(text)) {
    throw new CliError(2, 'invalid');
  }

  let pos = 0;
  const len = text.length;
  const numberMeta = new WeakMap();

  function skipWs() {
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  }

  function parseHex4() {
    if (pos + 4 > len) throw new CliError(2, 'invalid');
    let val = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = text.charCodeAt(pos + i);
      let d;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else throw new CliError(2, 'invalid');
      val = (val << 4) | d;
    }
    pos += 4;
    return val;
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) throw new CliError(2, 'invalid');
    pos += 1;
    let out = '';
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return out;
      }
      if (ch < 0x20) {
        throw new CliError(2, 'invalid');
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) throw new CliError(2, 'invalid');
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
            const u1 = parseHex4();
            if (u1 >= 0xd800 && u1 <= 0xdbff) {
              if (pos + 2 > len || text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75) {
                throw new CliError(2, 'invalid');
              }
              pos += 2;
              const u2 = parseHex4();
              if (u2 < 0xdc00 || u2 > 0xdfff) {
                throw new CliError(2, 'invalid');
              }
              const cp = 0x10000 + ((u1 - 0xd800) << 10) + (u2 - 0xdc00);
              out += String.fromCodePoint(cp);
            } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
              throw new CliError(2, 'invalid');
            } else {
              out += String.fromCharCode(u1);
            }
            break;
          }
          default:
            throw new CliError(2, 'invalid');
        }
      } else {
        out += text[pos];
        pos += 1;
      }
    }
    throw new CliError(2, 'invalid');
  }

  function parseNumber() {
    const start = pos;
    if (text.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) throw new CliError(2, 'invalid');
    if (text.charCodeAt(pos) === 0x30) {
      pos += 1;
    } else if (text.charCodeAt(pos) >= 0x31 && text.charCodeAt(pos) <= 0x39) {
      pos += 1;
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos += 1;
    } else {
      throw new CliError(2, 'invalid');
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || text.charCodeAt(pos) < 0x30 || text.charCodeAt(pos) > 0x39) {
        throw new CliError(2, 'invalid');
      }
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos += 1;
    }
    if (pos < len && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) pos += 1;
      if (pos >= len || text.charCodeAt(pos) < 0x30 || text.charCodeAt(pos) > 0x39) {
        throw new CliError(2, 'invalid');
      }
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos += 1;
    }
    const raw = text.slice(start, pos);
    const num = Number(raw);
    if (!Number.isFinite(num)) throw new CliError(2, 'invalid');
    return { value: num, raw };
  }

  function parseObject(depth) {
    if (depth > MAX_JSON_DEPTH) throw new CliError(2, 'invalid');
    pos += 1; // '{'
    skipWs();
    const obj = {};
    const seen = new Set();
    const numMap = new Map();
    numberMeta.set(obj, numMap);
    if (pos < len && text.charCodeAt(pos) === 0x7d) {
      pos += 1;
      return obj;
    }
    while (true) {
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x22) throw new CliError(2, 'invalid');
      const key = parseString();
      if (seen.has(key)) throw new CliError(2, 'invalid');
      seen.add(key);
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) throw new CliError(2, 'invalid');
      pos += 1;
      skipWs();
      const parsed = parseValue(depth);
      if (parsed.rawNumber !== null) {
        numMap.set(key, parsed.rawNumber);
      }
      Object.defineProperty(obj, key, {
        value: parsed.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipWs();
      if (pos >= len) throw new CliError(2, 'invalid');
      const next = text.charCodeAt(pos);
      if (next === 0x7d) {
        pos += 1;
        return obj;
      }
      if (next !== 0x2c) throw new CliError(2, 'invalid');
      pos += 1;
    }
  }

  function parseArray(depth) {
    if (depth > MAX_JSON_DEPTH) throw new CliError(2, 'invalid');
    pos += 1; // '['
    skipWs();
    const arr = [];
    const numMap = new Map();
    numberMeta.set(arr, numMap);
    if (pos < len && text.charCodeAt(pos) === 0x5d) {
      pos += 1;
      return arr;
    }
    let idx = 0;
    while (true) {
      skipWs();
      const parsed = parseValue(depth);
      if (parsed.rawNumber !== null) {
        numMap.set(idx, parsed.rawNumber);
      }
      arr.push(parsed.value);
      idx += 1;
      skipWs();
      if (pos >= len) throw new CliError(2, 'invalid');
      const next = text.charCodeAt(pos);
      if (next === 0x5d) {
        pos += 1;
        return arr;
      }
      if (next !== 0x2c) throw new CliError(2, 'invalid');
      pos += 1;
    }
  }

  function parseValue(depth) {
    skipWs();
    if (pos >= len) throw new CliError(2, 'invalid');
    const ch = text.charCodeAt(pos);
    if (ch === 0x7b) return { value: parseObject(depth + 1), rawNumber: null };
    if (ch === 0x5b) return { value: parseArray(depth + 1), rawNumber: null };
    if (ch === 0x22) return { value: parseString(), rawNumber: null };
    if (ch === 0x74 && text.startsWith('true', pos)) {
      pos += 4;
      return { value: true, rawNumber: null };
    }
    if (ch === 0x66 && text.startsWith('false', pos)) {
      pos += 5;
      return { value: false, rawNumber: null };
    }
    if (ch === 0x6e && text.startsWith('null', pos)) {
      pos += 4;
      return { value: null, rawNumber: null };
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const n = parseNumber();
      return { value: n.value, rawNumber: n.raw };
    }
    throw new CliError(2, 'invalid');
  }

  const root = parseValue(0);
  skipWs();
  if (pos !== len) throw new CliError(2, 'invalid');
  return { value: root.value, numberMeta };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertExactKeys(obj, expectedKeys) {
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) {
    throw new CliError(2, 'invalid');
  }
  for (const k of expectedKeys) {
    if (!Object.hasOwn(obj, k)) {
      throw new CliError(2, 'invalid');
    }
  }
}

function assertCanonicalInteger(obj, prop, numberMeta) {
  if (!Object.hasOwn(obj, prop)) throw new CliError(2, 'invalid');
  const val = obj[prop];
  const raw = numberMeta.get(obj)?.get(prop);
  if (
    typeof val !== 'number' ||
    !Number.isSafeInteger(val) ||
    typeof raw !== 'string' ||
    raw === '-0' ||
    !CANONICAL_INT_RE.test(raw) ||
    String(val) !== raw
  ) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function isSensitiveText(str) {
  if (CONTROL_CHAR_RE.test(str)) return true;
  for (const re of SENSITIVE_PATTERNS) {
    if (re.test(str)) return true;
  }
  return false;
}

function validateLessonText(val) {
  if (typeof val !== 'string') throw new CliError(2, 'invalid');
  if (val.length === 0 || val.trim() !== val) throw new CliError(2, 'invalid');
  if (hasLoneSurrogate(val)) throw new CliError(2, 'invalid');
  if ([...val].length > MAX_TEXT_CHARS) throw new CliError(2, 'invalid');
  if (isSensitiveText(val)) throw new CliError(2, 'invalid');
}

function isValidUtcDateNotFuture(val) {
  if (typeof val !== 'string') return false;
  const m = DATE_YYYY_MM_DD_RE.exec(val);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return false;
  }
  const todayUtc = new Date().toISOString().slice(0, 10);
  return val <= todayUtc;
}

function validateUtcDateNotFuture(val) {
  if (!isValidUtcDateNotFuture(val)) {
    throw new CliError(2, 'invalid');
  }
}

function isValidUtcDateToday(val) {
  if (!isValidUtcDateNotFuture(val)) return false;
  const todayUtc = new Date().toISOString().slice(0, 10);
  return val === todayUtc;
}

function validateUtcDateToday(val) {
  if (!isValidUtcDateToday(val)) {
    throw new CliError(2, 'invalid');
  }
}

function validateApplicability(arr) {
  if (!Array.isArray(arr) || arr.length === 0) throw new CliError(2, 'invalid');
  for (let i = 0; i < arr.length; i += 1) {
    const tag = arr[i];
    if (typeof tag !== 'string' || !APPLICABILITY_TAGS.has(tag)) {
      throw new CliError(2, 'invalid');
    }
    if (i > 0 && !(arr[i - 1] < tag)) {
      throw new CliError(2, 'invalid');
    }
  }
}

function validateStoreDocument(doc, numberMeta, expectedScope, expectedKey) {
  if (!isPlainObject(doc)) throw new CliError(2, 'invalid');

  // Version check runs first after strict JSON parsing, before v1 key checks,
  // even when future fields are present.
  const version = assertCanonicalInteger(doc, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }

  assertExactKeys(doc, STORE_KEYS);

  if (typeof doc.scope !== 'string' || !SCOPES.has(doc.scope) || doc.scope !== expectedScope) {
    throw new CliError(2, 'invalid');
  }
  if (typeof doc.key !== 'string' || !HEX_32_RE.test(doc.key) || doc.key !== expectedKey) {
    throw new CliError(2, 'invalid');
  }
  if (!Array.isArray(doc.lessons)) {
    throw new CliError(2, 'invalid');
  }

  const ids = new Set();
  const supersedesMap = new Map();

  for (const lesson of doc.lessons) {
    if (!isPlainObject(lesson)) throw new CliError(2, 'invalid');
    assertExactKeys(lesson, LESSON_KEYS);

    if (typeof lesson.id !== 'string' || !HEX_32_RE.test(lesson.id)) {
      throw new CliError(2, 'invalid');
    }
    if (ids.has(lesson.id)) {
      throw new CliError(2, 'invalid');
    }
    ids.add(lesson.id);

    if (typeof lesson.category !== 'string' || !CATEGORIES.has(lesson.category)) {
      throw new CliError(2, 'invalid');
    }
    validateLessonText(lesson.problem);
    validateLessonText(lesson.cause);
    validateLessonText(lesson.prevention);
    validateApplicability(lesson.applicability);

    if (!Array.isArray(lesson.sources)) throw new CliError(2, 'invalid');
    const seenSources = new Set();
    for (const src of lesson.sources) {
      if (typeof src !== 'string' || !HEX_32_RE.test(src) || seenSources.has(src)) {
        throw new CliError(2, 'invalid');
      }
      seenSources.add(src);
    }

    const occurrences = assertCanonicalInteger(lesson, 'occurrences', numberMeta);
    if (occurrences < 0 || occurrences !== lesson.sources.length) {
      throw new CliError(2, 'invalid');
    }

    if (typeof lesson.status !== 'string' || !STATUSES.has(lesson.status)) {
      throw new CliError(2, 'invalid');
    }

    if (lesson.verifiedOn !== null) {
      validateUtcDateNotFuture(lesson.verifiedOn);
      if (lesson.sources.length === 0) {
        throw new CliError(2, 'invalid');
      }
    }

    if (lesson.status === 'Verified' || lesson.status === 'Active') {
      if (lesson.sources.length === 0 || lesson.verifiedOn === null) {
        throw new CliError(2, 'invalid');
      }
    }

    if (typeof lesson.disabled !== 'boolean') {
      throw new CliError(2, 'invalid');
    }

    if (lesson.supersedes !== null) {
      if (typeof lesson.supersedes !== 'string' || !HEX_32_RE.test(lesson.supersedes)) {
        throw new CliError(2, 'invalid');
      }
      if (lesson.supersedes === lesson.id) {
        throw new CliError(2, 'invalid');
      }
      supersedesMap.set(lesson.id, lesson.supersedes);
    }
  }

  // Reject any cycle in supersedes links; missing superseded prior IDs after deletion are allowed.
  const state = new Map(); // 1 = visiting, 2 = visited
  for (const id of ids) {
    if (state.get(id) === 2) continue;
    let cur = id;
    const trail = [];
    while (cur !== undefined && ids.has(cur)) {
      const s = state.get(cur);
      if (s === 1) throw new CliError(2, 'invalid');
      if (s === 2) break;
      state.set(cur, 1);
      trail.push(cur);
      cur = supersedesMap.get(cur);
    }
    for (const node of trail) {
      state.set(node, 2);
    }
  }

  return doc;
}

function validateConsentDocument(doc, numberMeta, expectedKey) {
  if (!isPlainObject(doc)) throw new CliError(2, 'invalid');

  // Version check runs first after strict JSON parsing, before v1 field checks.
  const version = assertCanonicalInteger(doc, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }

  assertExactKeys(doc, CONSENT_KEYS);

  if (typeof doc.key !== 'string' || !HEX_32_RE.test(doc.key) || doc.key !== expectedKey) {
    throw new CliError(2, 'invalid');
  }
  if (typeof doc.rootDigest !== 'string' || !HEX_64_RE.test(doc.rootDigest)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof doc.enabled !== 'boolean') {
    throw new CliError(2, 'invalid');
  }

  return doc;
}

function recheckOutputSensitivity(store) {
  for (const lesson of store.lessons) {
    validateLessonText(lesson.problem);
    validateLessonText(lesson.cause);
    validateLessonText(lesson.prevention);
  }
}

function assertOutsideGit(checkDir) {
  let cur = checkDir;
  while (true) {
    try {
      fs.lstatSync(path.join(cur, '.git'));
      throw new CliError(2, 'invalid');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (err && typeof err === 'object' && err.code !== 'ENOENT') {
        throw new CliError(4, 'io error');
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const sanitizedEnv = {
    PATH: process.env.PATH ?? '',
    LC_ALL: 'C',
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
  };

  const res = spawnSync(
    'git',
    ['-C', checkDir, 'rev-parse', '--is-inside-work-tree', '--is-inside-git-dir', '--is-bare-repository'],
    {
      env: sanitizedEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  if (res.error || res.signal) {
    throw new CliError(4, 'io error');
  }
  if (res.status === 0) {
    throw new CliError(2, 'invalid');
  }
  if (res.status === 128 && /not a git repository/i.test(res.stderr ?? '')) {
    return;
  }
  // Uncertain Git state fails closed.
  throw new CliError(2, 'invalid');
}

function validateCanonicalDirPath(dir) {
  if (
    typeof dir !== 'string' ||
    dir.length < 2 ||
    !dir.startsWith('/') ||
    dir.includes('\0') ||
    CONTROL_CHAR_RE.test(dir) ||
    dir.endsWith('/') ||
    path.posix.normalize(dir) !== dir
  ) {
    throw new CliError(2, 'invalid');
  }
}

function assertPrivateDirectory(dir, expectedUid) {
  validateCanonicalDirPath(dir);
  const parts = dir.split('/').filter(Boolean);
  let cur = '/';
  let deepestExisting = '/';
  let leafLst = null;

  for (let i = 0; i < parts.length; i += 1) {
    cur = cur === '/' ? `/${parts[i]}` : `${cur}/${parts[i]}`;
    let lst;
    try {
      lst = fs.lstatSync(cur, { bigint: true });
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'ENOENT') {
        assertOutsideGit(deepestExisting);
        throw new CliError(1, 'no store');
      }
      if (err && typeof err === 'object' && err.code === 'ENOTDIR') {
        throw new CliError(2, 'invalid');
      }
      if (err && typeof err === 'object' && (err.code === 'EOPNOTSUPP' || err.code === 'ENOSYS')) {
        throw new CliError(4, 'private store unsupported');
      }
      throw new CliError(4, 'io error');
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new CliError(2, 'invalid');
    }
    deepestExisting = cur;
    if (i === parts.length - 1) {
      leafLst = lst;
    }
  }

  let realDir;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    throw new CliError(4, 'io error');
  }
  if (realDir !== dir) {
    throw new CliError(2, 'invalid');
  }

  if (typeof leafLst.uid !== 'bigint' || typeof leafLst.mode !== 'bigint') {
    throw new CliError(4, 'private store unsupported');
  }

  const dirFlags =
    fs.constants.O_RDONLY |
    (fs.constants.O_DIRECTORY ?? 0) |
    fs.constants.O_NOFOLLOW;
  let dirFd;
  try {
    dirFd = fs.openSync(dir, dirFlags);
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    if (err && typeof err === 'object' && (err.code === 'ELOOP' || err.code === 'ENOTDIR')) {
      throw new CliError(2, 'invalid');
    }
    throw new CliError(4, 'io error');
  }

  try {
    const dirSt = fs.fstatSync(dirFd, { bigint: true });
    if (typeof dirSt.uid !== 'bigint' || typeof dirSt.mode !== 'bigint') {
      throw new CliError(4, 'private store unsupported');
    }
    if (dirSt.dev !== leafLst.dev || dirSt.ino !== leafLst.ino) {
      throw new CliError(3, 'conflict');
    }
    if (
      !dirSt.isDirectory() ||
      dirSt.uid !== expectedUid ||
      (Number(dirSt.mode) & 0o7777) !== 0o700
    ) {
      throw new CliError(2, 'invalid');
    }
  } finally {
    fs.closeSync(dirFd);
  }

  assertOutsideGit(dir);
}

function assertValidProjectRoot(root, storeDir) {
  validateCanonicalDirPath(root);
  const parts = root.split('/').filter(Boolean);
  let cur = '/';
  let leafLst = null;

  for (let i = 0; i < parts.length; i += 1) {
    cur = cur === '/' ? `/${parts[i]}` : `${cur}/${parts[i]}`;
    let lst;
    try {
      lst = fs.lstatSync(cur, { bigint: true });
    } catch (err) {
      if (err && typeof err === 'object' && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        throw new CliError(2, 'invalid');
      }
      if (err && typeof err === 'object' && (err.code === 'EOPNOTSUPP' || err.code === 'ENOSYS')) {
        throw new CliError(4, 'private store unsupported');
      }
      throw new CliError(4, 'io error');
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new CliError(2, 'invalid');
    }
    if (i === parts.length - 1) {
      leafLst = lst;
    }
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw new CliError(4, 'io error');
  }
  if (realRoot !== root) {
    throw new CliError(2, 'invalid');
  }

  const dirFlags =
    fs.constants.O_RDONLY |
    (fs.constants.O_DIRECTORY ?? 0) |
    fs.constants.O_NOFOLLOW;
  let dirFd;
  try {
    dirFd = fs.openSync(root, dirFlags);
  } catch (err) {
    if (err && typeof err === 'object' && (err.code === 'ENOENT' || err.code === 'ELOOP' || err.code === 'ENOTDIR')) {
      throw new CliError(2, 'invalid');
    }
    throw new CliError(4, 'io error');
  }

  try {
    const dirSt = fs.fstatSync(dirFd, { bigint: true });
    if (dirSt.dev !== leafLst.dev || dirSt.ino !== leafLst.ino) {
      throw new CliError(3, 'conflict');
    }
    if (!dirSt.isDirectory()) {
      throw new CliError(2, 'invalid');
    }
  } finally {
    fs.closeSync(dirFd);
  }

  // Store and project root must be strictly disjoint directories (neither equal nor nested in the other).
  if (storeDir === root || storeDir.startsWith(`${root}/`) || root.startsWith(`${storeDir}/`)) {
    throw new CliError(2, 'invalid');
  }
}

function assertNoWriterArtifacts(storePath) {
  for (const suffix of ['.lock', '.stage']) {
    const p = `${storePath}${suffix}`;
    try {
      fs.lstatSync(p, { bigint: true });
      throw new CliError(3, 'conflict');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (err && typeof err === 'object' && err.code === 'ENOENT') {
        continue;
      }
      throw new CliError(4, 'io error');
    }
  }
}

function readCommittedStoreBytes(storePath, expectedUid) {
  let lst;
  try {
    lst = fs.lstatSync(storePath, { bigint: true });
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    throw new CliError(4, 'io error');
  }
  if (typeof lst.uid !== 'bigint' || typeof lst.mode !== 'bigint') {
    throw new CliError(4, 'private store unsupported');
  }
  if (
    lst.isSymbolicLink() ||
    !lst.isFile() ||
    lst.nlink !== 1n ||
    lst.uid !== expectedUid ||
    (Number(lst.mode) & 0o7777) !== 0o600 ||
    lst.size > BigInt(MAX_STORE_BYTES)
  ) {
    throw new CliError(2, 'invalid');
  }

  let fd;
  try {
    fd = fs.openSync(storePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    if (err && typeof err === 'object' && err.code === 'ELOOP') {
      throw new CliError(2, 'invalid');
    }
    throw new CliError(4, 'io error');
  }

  try {
    const st = fs.fstatSync(fd, { bigint: true });
    if (typeof st.uid !== 'bigint' || typeof st.mode !== 'bigint') {
      throw new CliError(4, 'private store unsupported');
    }
    if (st.dev !== lst.dev || st.ino !== lst.ino) {
      throw new CliError(3, 'conflict');
    }
    if (
      !st.isFile() ||
      st.nlink !== 1n ||
      st.uid !== expectedUid ||
      (Number(st.mode) & 0o7777) !== 0o600 ||
      st.size > BigInt(MAX_STORE_BYTES)
    ) {
      throw new CliError(2, 'invalid');
    }

    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(65536);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > MAX_STORE_BYTES) {
        throw new CliError(2, 'invalid');
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    const bytes = Buffer.concat(chunks, total);
    return { bytes, stat: st, digest: sha256Hex(bytes) };
  } finally {
    fs.closeSync(fd);
  }
}

function verifyUnchangedAfterRead(storePath, beforeStat, byteLen) {
  assertNoWriterArtifacts(storePath);
  let after;
  try {
    after = fs.lstatSync(storePath, { bigint: true });
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(3, 'conflict');
    }
    throw new CliError(4, 'io error');
  }
  if (
    after.dev !== beforeStat.dev ||
    after.ino !== beforeStat.ino ||
    after.size !== BigInt(byteLen) ||
    after.mtimeNs !== beforeStat.mtimeNs
  ) {
    throw new CliError(3, 'conflict');
  }
}

function handleReadOperation(operation, dir, scope, key, expectedUid) {
  if (!SCOPES.has(scope) || !HEX_32_RE.test(key)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  const storePath = path.posix.join(dir, `${scope}-${key}.json`);

  assertNoWriterArtifacts(storePath);
  const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
  const { value, numberMeta } = parseStrictJson(bytes);
  const store = validateStoreDocument(value, numberMeta, scope, key);
  recheckOutputSensitivity(store);
  verifyUnchangedAfterRead(storePath, stat, bytes.length);

  if (operation === 'check') {
    return { status: 'ok', digest, count: store.lessons.length };
  }
  return { status: 'ok', digest, store };
}

function readOptionalPrivateBytes(filePath, expectedUid) {
  try {
    return readCommittedStoreBytes(filePath, expectedUid);
  } catch (err) {
    if (err instanceof CliError && err.exitCode === 1 && err.diagnostic === 'no store') {
      return null;
    }
    throw err;
  }
}

function readOptionalConsent(consentPath, key, expectedUid) {
  const raw = readOptionalPrivateBytes(consentPath, expectedUid);
  if (raw === null) return null;
  const { value, numberMeta } = parseStrictJson(raw.bytes);
  const doc = validateConsentDocument(value, numberMeta, key);
  return { ...raw, doc };
}

function readOptionalStore(storePath, scope, key, expectedUid) {
  const raw = readOptionalPrivateBytes(storePath, expectedUid);
  if (raw === null) return null;
  const { value, numberMeta } = parseStrictJson(raw.bytes);
  const doc = validateStoreDocument(value, numberMeta, scope, key);
  recheckOutputSensitivity(doc);
  return { ...raw, doc };
}

function verifyOptionalUnchangedAfterRead(filePath, beforeState) {
  if (beforeState === null) {
    try {
      fs.lstatSync(filePath, { bigint: true });
      throw new CliError(3, 'conflict');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (err && typeof err === 'object' && err.code === 'ENOENT') {
        return;
      }
      throw new CliError(4, 'io error');
    }
  }
  let after;
  try {
    after = fs.lstatSync(filePath, { bigint: true });
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(3, 'conflict');
    }
    throw new CliError(4, 'io error');
  }
  if (
    after.dev !== beforeState.stat.dev ||
    after.ino !== beforeState.stat.ino ||
    after.size !== BigInt(beforeState.bytes.length) ||
    after.mtimeNs !== beforeState.stat.mtimeNs
  ) {
    throw new CliError(3, 'conflict');
  }
}

function assertStageAbsentUnderLock(stagePath) {
  try {
    fs.lstatSync(stagePath, { bigint: true });
    throw new CliError(3, 'conflict');
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
      throw new CliError(4, 'io error');
    }
  }
}

function publishUnderLock(dir, targetPath, stagePath, lockPath, state, payloadBytes, beforeStateOrNull, expectedUid) {
  assertStageAbsentUnderLock(stagePath);
  state.stageIdentity = writeExclusiveStage(stagePath, payloadBytes, expectedUid);

  // Immediately before atomic rename, re-verify lock, stage, and target state (or absence on first publication).
  let lockNow;
  let stageNow;
  try {
    lockNow = fs.lstatSync(lockPath, { bigint: true });
    stageNow = fs.lstatSync(stagePath, { bigint: true });
  } catch {
    throw new CliError(3, 'conflict');
  }
  if (!sameIdentity(lockNow, state.lockIdentity)) {
    state.lockIdentity = null;
    throw new CliError(3, 'conflict');
  }
  if (!sameIdentity(stageNow, state.stageIdentity)) {
    state.stageIdentity = null;
    throw new CliError(3, 'conflict');
  }

  if (beforeStateOrNull === null) {
    try {
      fs.lstatSync(targetPath, { bigint: true });
      throw new CliError(3, 'conflict');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
        throw new CliError(4, 'io error');
      }
    }
  } else {
    let targetNow;
    try {
      targetNow = fs.lstatSync(targetPath, { bigint: true });
    } catch {
      throw new CliError(3, 'conflict');
    }
    if (
      targetNow.isSymbolicLink() ||
      targetNow.dev !== beforeStateOrNull.stat.dev ||
      targetNow.ino !== beforeStateOrNull.stat.ino ||
      targetNow.size !== BigInt(beforeStateOrNull.bytes.length) ||
      targetNow.mtimeNs !== beforeStateOrNull.stat.mtimeNs
    ) {
      throw new CliError(3, 'conflict');
    }
  }

  state.ambiguous = true;
  try {
    fs.renameSync(stagePath, targetPath);
  } catch {
    throw new CliError(4, 'io error');
  }
  state.stageIdentity = null;
  fsyncDirectory(dir);
  state.ambiguous = false;
  return sha256Hex(payloadBytes);
}

function releaseOwnedLock(lockPath, state) {
  state.ambiguous = true;
  try {
    const lockAfter = fs.lstatSync(lockPath, { bigint: true });
    if (!sameIdentity(lockAfter, state.lockIdentity)) {
      state.lockIdentity = null;
      throw new CliError(4, 'io error');
    }
    fs.unlinkSync(lockPath);
    state.lockIdentity = null;
    state.ambiguous = false;
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(4, 'io error');
  }
}

function isDigestOrNone(value) {
  return value === 'none' || HEX_64_RE.test(value);
}

function handleCaptureStatus(dir, scope, key, root, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const consentState = readOptionalConsent(consentPath, key, expectedUid);
  if (consentState !== null && consentState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
  if (retrievalState !== null && retrievalState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  const storeState = readOptionalStore(storePath, 'project', key, expectedUid);

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(consentPath, consentState);
  verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);
  verifyOptionalUnchangedAfterRead(storePath, storeState);

  const enabled = Boolean(consentState !== null && consentState.doc.enabled === true && storeState !== null);
  return {
    status: 'ok',
    enabled,
    consentDigest: consentState ? consentState.digest : null,
    storeDigest: storeState ? storeState.digest : null,
  };
}

function handleCaptureOffStatus(dir, scope, key, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  assertNoWriterArtifacts(storePath);

  const consentState = readOptionalConsent(consentPath, key, expectedUid);
  if (consentState === null) {
    throw new CliError(3, 'capture unavailable');
  }

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(consentPath, consentState);

  return {
    status: 'ok',
    consentDigest: consentState.digest,
  };
}

function handleCaptureOn(dir, scope, key, root, expectedConsent, expectedStore, confirmToken, expectedUid) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !isDigestOrNone(expectedConsent) ||
    !isDigestOrNone(expectedStore) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);

    const consentState = readOptionalConsent(consentPath, key, expectedUid);
    if (consentState !== null && consentState.doc.rootDigest !== expectedRootDigest) {
      throw new CliError(3, 'scope mismatch');
    }
    const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
    if (retrievalState !== null && retrievalState.doc.rootDigest !== expectedRootDigest) {
      throw new CliError(3, 'scope mismatch');
    }
    const storeState = readOptionalStore(storePath, 'project', key, expectedUid);

    if (consentState === null) {
      if (expectedConsent !== 'none') {
        throw new CliError(3, 'stale digest');
      }
    } else if (expectedConsent !== consentState.digest) {
      throw new CliError(3, 'stale digest');
    }

    if (storeState === null) {
      if (consentState !== null) {
        throw new CliError(1, 'no store');
      }
      if (expectedStore !== 'none') {
        throw new CliError(3, 'stale digest');
      }
    } else if (expectedStore !== storeState.digest) {
      throw new CliError(3, 'stale digest');
    }

    let finalStoreDigest = storeState ? storeState.digest : null;

    // Publish empty v1 store before consent sidecar so an interruption never grants permission prematurely.
    if (storeState === null) {
      const emptyStore = {
        version: 1,
        scope: 'project',
        key,
        lessons: [],
      };
      const emptyStoreBytes = Buffer.from(`${JSON.stringify(emptyStore)}\n`, 'utf8');
      const reParsedStore = parseStrictJson(emptyStoreBytes);
      validateStoreDocument(reParsedStore.value, reParsedStore.numberMeta, 'project', key);
      finalStoreDigest = publishUnderLock(
        dir,
        storePath,
        stagePath,
        lockPath,
        state,
        emptyStoreBytes,
        null,
        expectedUid,
      );
    }

    let finalConsentDigest = consentState ? consentState.digest : null;
    if (consentState === null || consentState.doc.enabled !== true) {
      const nextConsent = {
        version: 1,
        key,
        rootDigest: expectedRootDigest,
        enabled: true,
      };
      const consentBytes = Buffer.from(`${JSON.stringify(nextConsent)}\n`, 'utf8');
      const reParsedConsent = parseStrictJson(consentBytes);
      validateConsentDocument(reParsedConsent.value, reParsedConsent.numberMeta, key);
      finalConsentDigest = publishUnderLock(
        dir,
        consentPath,
        stagePath,
        lockPath,
        state,
        consentBytes,
        consentState,
        expectedUid,
      );
    }

    releaseOwnedLock(lockPath, state);
    return {
      status: 'ok',
      enabled: true,
      consentDigest: finalConsentDigest,
      storeDigest: finalStoreDigest,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function handleCaptureOff(dir, scope, key, expectedConsent, confirmToken, expectedUid) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !HEX_64_RE.test(expectedConsent) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);

    const consentState = readOptionalConsent(consentPath, key, expectedUid);
    if (consentState === null) {
      throw new CliError(3, 'capture unavailable');
    }
    if (consentState.digest !== expectedConsent) {
      throw new CliError(3, 'stale digest');
    }

    let finalConsentDigest = consentState.digest;
    if (consentState.doc.enabled !== false) {
      const nextConsent = {
        version: 1,
        key: consentState.doc.key,
        rootDigest: consentState.doc.rootDigest,
        enabled: false,
      };
      const consentBytes = Buffer.from(`${JSON.stringify(nextConsent)}\n`, 'utf8');
      const reParsedConsent = parseStrictJson(consentBytes);
      validateConsentDocument(reParsedConsent.value, reParsedConsent.numberMeta, key);
      finalConsentDigest = publishUnderLock(
        dir,
        consentPath,
        stagePath,
        lockPath,
        state,
        consentBytes,
        consentState,
        expectedUid,
      );
    }

    // Best-effort read of store digest without failing disablement if lessons are unavailable.
    let storeDigest = null;
    try {
      const storeState = readOptionalStore(storePath, 'project', key, expectedUid);
      if (storeState !== null) {
        storeDigest = storeState.digest;
      }
    } catch {
      storeDigest = null;
    }

    releaseOwnedLock(lockPath, state);
    return {
      status: 'ok',
      enabled: false,
      consentDigest: finalConsentDigest,
      storeDigest,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function handleRetrievalStatus(dir, scope, key, root, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  const capturePath = path.posix.join(dir, `project-${key}.capture.json`);
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
  if (retrievalState !== null && retrievalState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  const captureState = readOptionalConsent(capturePath, key, expectedUid);
  if (captureState !== null && captureState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  const storeState = readOptionalStore(storePath, 'project', key, expectedUid);

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);
  verifyOptionalUnchangedAfterRead(capturePath, captureState);
  verifyOptionalUnchangedAfterRead(storePath, storeState);

  const enabled = Boolean(retrievalState !== null && retrievalState.doc.enabled === true && storeState !== null);
  return {
    status: 'ok',
    enabled,
    consentDigest: retrievalState ? retrievalState.digest : null,
    storeDigest: storeState ? storeState.digest : null,
  };
}

function handleRetrievalOffStatus(dir, scope, key, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  assertNoWriterArtifacts(storePath);

  const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
  if (retrievalState === null) {
    throw new CliError(3, 'retrieval unavailable');
  }

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);

  return {
    status: 'ok',
    consentDigest: retrievalState.digest,
  };
}

function handleRetrievalOn(dir, scope, key, root, expectedRetrieval, expectedStore, confirmToken, expectedUid) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !isDigestOrNone(expectedRetrieval) ||
    !HEX_64_RE.test(expectedStore) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  const capturePath = path.posix.join(dir, `project-${key}.capture.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);

    const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
    if (retrievalState !== null && retrievalState.doc.rootDigest !== expectedRootDigest) {
      throw new CliError(3, 'scope mismatch');
    }
    const captureState = readOptionalConsent(capturePath, key, expectedUid);
    if (captureState !== null && captureState.doc.rootDigest !== expectedRootDigest) {
      throw new CliError(3, 'scope mismatch');
    }
    const storeState = readOptionalStore(storePath, 'project', key, expectedUid);
    if (storeState === null) {
      throw new CliError(1, 'no store');
    }

    if (retrievalState === null) {
      if (expectedRetrieval !== 'none') {
        throw new CliError(3, 'stale digest');
      }
    } else if (expectedRetrieval !== retrievalState.digest) {
      throw new CliError(3, 'stale digest');
    }

    if (expectedStore !== storeState.digest) {
      throw new CliError(3, 'stale digest');
    }

    let finalConsentDigest = retrievalState ? retrievalState.digest : null;
    if (retrievalState === null || retrievalState.doc.enabled !== true) {
      const nextConsent = {
        version: 1,
        key,
        rootDigest: expectedRootDigest,
        enabled: true,
      };
      const consentBytes = Buffer.from(`${JSON.stringify(nextConsent)}\n`, 'utf8');
      const reParsedConsent = parseStrictJson(consentBytes);
      validateConsentDocument(reParsedConsent.value, reParsedConsent.numberMeta, key);
      finalConsentDigest = publishUnderLock(
        dir,
        retrievalPath,
        stagePath,
        lockPath,
        state,
        consentBytes,
        retrievalState,
        expectedUid,
      );
    }

    releaseOwnedLock(lockPath, state);
    return {
      status: 'ok',
      enabled: true,
      consentDigest: finalConsentDigest,
      storeDigest: storeState.digest,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function handleRetrievalOff(dir, scope, key, expectedRetrieval, confirmToken, expectedUid) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !HEX_64_RE.test(expectedRetrieval) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);

    const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
    if (retrievalState === null) {
      throw new CliError(3, 'retrieval unavailable');
    }
    if (retrievalState.digest !== expectedRetrieval) {
      throw new CliError(3, 'stale digest');
    }

    let finalConsentDigest = retrievalState.digest;
    if (retrievalState.doc.enabled !== false) {
      const nextConsent = {
        version: 1,
        key: retrievalState.doc.key,
        rootDigest: retrievalState.doc.rootDigest,
        enabled: false,
      };
      const consentBytes = Buffer.from(`${JSON.stringify(nextConsent)}\n`, 'utf8');
      const reParsedConsent = parseStrictJson(consentBytes);
      validateConsentDocument(reParsedConsent.value, reParsedConsent.numberMeta, key);
      finalConsentDigest = publishUnderLock(
        dir,
        retrievalPath,
        stagePath,
        lockPath,
        state,
        consentBytes,
        retrievalState,
        expectedUid,
      );
    }

    // Best-effort read of store digest without failing disablement if lessons are unavailable.
    let storeDigest = null;
    try {
      const storeState = readOptionalStore(storePath, 'project', key, expectedUid);
      if (storeState !== null) {
        storeDigest = storeState.digest;
      }
    } catch {
      storeDigest = null;
    }

    releaseOwnedLock(lockPath, state);
    return {
      status: 'ok',
      enabled: false,
      consentDigest: finalConsentDigest,
      storeDigest,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function parseRetrieveRequest(rawBytes) {
  const { value, numberMeta } = parseStrictJson(rawBytes);
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  const version = assertCanonicalInteger(value, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  assertExactKeys(value, RETRIEVE_KEYS);
  if (typeof value.caller !== 'string' || !APPLICABILITY_TAGS.has(value.caller)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof value.size !== 'string' || !RETRIEVE_SIZES.has(value.size)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof value.context !== 'string' || !RETRIEVE_CONTEXTS.has(value.context)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof value.currentSince !== 'string' || hasLoneSurrogate(value.currentSince)) {
    throw new CliError(2, 'invalid');
  }
  if (
    !Array.isArray(value.terms) ||
    value.terms.length < 1 ||
    value.terms.length > MAX_RETRIEVE_TERMS
  ) {
    throw new CliError(2, 'invalid');
  }
  let prevBuf = null;
  const terms = [];
  for (const term of value.terms) {
    if (typeof term !== 'string' || hasLoneSurrogate(term)) {
      throw new CliError(2, 'invalid');
    }
    const buf = Buffer.from(term, 'utf8');
    if (buf.length < 1 || buf.length > MAX_TERM_BYTES) {
      throw new CliError(2, 'invalid');
    }
    const normalized = term.normalize('NFC').toLowerCase().normalize('NFC');
    if (term !== normalized || !UNICODE_WORD_EXACT_RE.test(term) || isSensitiveText(term)) {
      throw new CliError(2, 'invalid');
    }
    if (prevBuf !== null && Buffer.compare(prevBuf, buf) >= 0) {
      throw new CliError(2, 'invalid');
    }
    prevBuf = buf;
    terms.push(term);
  }
  return {
    caller: value.caller,
    terms,
    size: value.size,
    context: value.context,
    currentSince: value.currentSince,
  };
}

function extractNormalizedWords(text, outSet) {
  const normalized = text.normalize('NFC').toLowerCase().normalize('NFC');
  const matches = normalized.match(UNICODE_WORD_SCAN_RE);
  if (matches) {
    for (const word of matches) {
      outSet.add(word);
    }
  }
}

function measureRetrieveEnvelopeBytes(reason, lessons, overBudgetId) {
  return Buffer.byteLength(
    `${JSON.stringify({ version: 1, status: 'ok', reason, lessons, overBudgetId })}\n`,
    'utf8',
  );
}

function handleRetrieve(dir, scope, key, root, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key)) {
    throw new CliError(2, 'invalid');
  }
  const rawStdin = readStdinBounded();
  const req = parseRetrieveRequest(rawStdin);

  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  const capturePath = path.posix.join(dir, `project-${key}.capture.json`);
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
  const captureState = readOptionalConsent(capturePath, key, expectedUid);

  if (retrievalState === null || retrievalState.doc.enabled !== true) {
    assertNoWriterArtifacts(storePath);
    verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);
    verifyOptionalUnchangedAfterRead(capturePath, captureState);
    return { version: 1, status: 'ok', reason: 'disabled', lessons: [], overBudgetId: null };
  }

  if (
    retrievalState.doc.rootDigest !== expectedRootDigest ||
    (captureState !== null && captureState.doc.rootDigest !== expectedRootDigest)
  ) {
    assertNoWriterArtifacts(storePath);
    verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);
    verifyOptionalUnchangedAfterRead(capturePath, captureState);
    return { version: 1, status: 'ok', reason: 'unavailable', lessons: [], overBudgetId: null };
  }

  const { bytes, stat } = readCommittedStoreBytes(storePath, expectedUid);
  const { value, numberMeta } = parseStrictJson(bytes);
  const store = validateStoreDocument(value, numberMeta, 'project', key);
  recheckOutputSensitivity(store);

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);
  verifyOptionalUnchangedAfterRead(capturePath, captureState);
  verifyUnchangedAfterRead(storePath, stat, bytes.length);

  if (req.context !== 'current') {
    return { version: 1, status: 'ok', reason: 'context', lessons: [], overBudgetId: null };
  }
  if (req.currentSince !== '' && !isValidUtcDateNotFuture(req.currentSince)) {
    return { version: 1, status: 'ok', reason: 'context', lessons: [], overBudgetId: null };
  }

  const minScore = req.terms.length === 1 ? 1 : 2;
  const minProblemAnchors = req.terms.length >= 3 ? 2 : 1;
  const matched = [];

  for (const lesson of store.lessons) {
    if (lesson.status !== 'Active') continue;
    if (lesson.disabled === true) continue;
    if (!lesson.applicability.includes(req.caller)) continue;
    if (lesson.sources.length === 0 || lesson.verifiedOn === null) continue;
    if (req.currentSince !== '' && lesson.verifiedOn <= req.currentSince) continue;
    if (computeLessonConflict(store, lesson)) continue;

    const words = new Set();
    extractNormalizedWords(lesson.problem, words);
    let problemAnchors = 0;
    for (const term of req.terms) {
      if (words.has(term) && !GENERIC_ANCHOR_TERMS.has(term)) problemAnchors += 1;
    }
    if (problemAnchors < minProblemAnchors) continue;

    extractNormalizedWords(lesson.cause, words);
    extractNormalizedWords(lesson.prevention, words);

    let score = 0;
    for (const term of req.terms) {
      if (words.has(term)) score += 1;
    }
    if (score < minScore) continue;

    matched.push({ score, lesson });
  }

  if (matched.length === 0) {
    return { version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null };
  }

  matched.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.lesson.verifiedOn !== b.lesson.verifiedOn) {
      return a.lesson.verifiedOn < b.lesson.verifiedOn ? 1 : -1;
    }
    if (a.lesson.id !== b.lesson.id) {
      return a.lesson.id < b.lesson.id ? -1 : 1;
    }
    return 0;
  });

  const countCap = RETRIEVE_SIZES.get(req.size);
  const selected = [];
  let firstSkippedId = null;

  for (const candidate of matched) {
    if (selected.length >= countCap) {
      break;
    }
    const entry = {
      id: candidate.lesson.id,
      problem: candidate.lesson.problem,
      cause: candidate.lesson.cause,
      prevention: candidate.lesson.prevention,
      verifiedOn: candidate.lesson.verifiedOn,
      sources: [...candidate.lesson.sources],
    };
    const nextLessons = [...selected, entry];
    if (measureRetrieveEnvelopeBytes('selected', nextLessons, null) <= MAX_RETRIEVE_BYTES) {
      selected.push(entry);
    } else if (firstSkippedId === null) {
      firstSkippedId = candidate.lesson.id;
    }
  }

  if (selected.length === 0) {
    return {
      version: 1,
      status: 'ok',
      reason: 'over-budget',
      lessons: [],
      overBudgetId: firstSkippedId,
    };
  }

  let finalOverBudgetId = null;
  if (
    firstSkippedId !== null &&
    measureRetrieveEnvelopeBytes('selected', selected, firstSkippedId) <= MAX_RETRIEVE_BYTES
  ) {
    finalOverBudgetId = firstSkippedId;
  }

  return {
    version: 1,
    status: 'ok',
    reason: 'selected',
    lessons: selected,
    overBudgetId: finalOverBudgetId,
  };
}

function validateCaptureObject(value, numberMeta) {
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  const version = assertCanonicalInteger(value, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  assertExactKeys(value, CAPTURE_KEYS);
  if (typeof value.category !== 'string' || !CATEGORIES.has(value.category)) {
    throw new CliError(2, 'invalid');
  }
  validateLessonText(value.problem);
  validateLessonText(value.cause);
  validateLessonText(value.prevention);
  validateApplicability(value.applicability);
  validateUtcDateNotFuture(value.verifiedOn);
  if (typeof value.boundaryDigest !== 'string' || !HEX_64_RE.test(value.boundaryDigest)) {
    throw new CliError(2, 'invalid');
  }
  if (value.verifiedCause !== true) {
    throw new CliError(2, 'invalid');
  }
  if (value.origin !== 'host-evidence') {
    throw new CliError(2, 'invalid');
  }
  return {
    category: value.category,
    problem: value.problem,
    cause: value.cause,
    prevention: value.prevention,
    applicability: [...value.applicability],
    verifiedOn: value.verifiedOn,
    boundaryDigest: value.boundaryDigest,
  };
}

function parseCapturePayload(rawBytes) {
  const { value, numberMeta } = parseStrictJson(rawBytes);
  return validateCaptureObject(value, numberMeta);
}

function validateCaptureProofObject(value, numberMeta) {
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  const version = assertCanonicalInteger(value, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  assertExactKeys(value, CAPTURE_PROOF_KEYS);
  if (typeof value.category !== 'string' || !CATEGORIES.has(value.category)) {
    throw new CliError(2, 'invalid');
  }
  validateLessonText(value.problem);
  validateLessonText(value.cause);
  validateLessonText(value.prevention);
  validateApplicability(value.applicability);
  validateUtcDateNotFuture(value.verifiedOn);
  if (typeof value.originProofId !== 'string' || !HEX_64_RE.test(value.originProofId)) {
    throw new CliError(2, 'invalid');
  }
  if (value.verifiedCause !== true) {
    throw new CliError(2, 'invalid');
  }
  if (value.origin !== 'host-evidence') {
    throw new CliError(2, 'invalid');
  }
  const stableIncidentId = sha256Hex(Buffer.from(value.originProofId, 'utf8'));
  const boundaryDigest = sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-incident-v1', stableIncidentId, value.category, value.cause.normalize('NFC')]),
      'utf8',
    ),
  );
  return {
    category: value.category,
    problem: value.problem,
    cause: value.cause,
    prevention: value.prevention,
    applicability: [...value.applicability],
    verifiedOn: value.verifiedOn,
    boundaryDigest,
  };
}

function parseCaptureProofPayload(rawBytes) {
  const { value, numberMeta } = parseStrictJson(rawBytes);
  return validateCaptureProofObject(value, numberMeta);
}

function handleCapture(dir, scope, key, root, expectedStoreDigest, expectedUid, proofMode = false) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !HEX_64_RE.test(expectedStoreDigest)
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  // Check consent binding before reading any intake payload.
  const expectedRootDigest = computeRootDigest(root);
  const preConsent = readOptionalConsent(consentPath, key, expectedUid);
  if (preConsent === null) {
    throw new CliError(3, 'capture unavailable');
  }
  if (preConsent.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  if (preConsent.doc.enabled !== true) {
    throw new CliError(3, 'capture unavailable');
  }

  const rawStdin = readStdinBounded();
  const payload = proofMode ? parseCaptureProofPayload(rawStdin) : parseCapturePayload(rawStdin);

  // Confirm store file exists before creating a lock so missing stores leave no lock artifacts.
  try {
    const preLst = fs.lstatSync(storePath, { bigint: true });
    if (
      preLst.isSymbolicLink() ||
      !preLst.isFile() ||
      preLst.nlink !== 1n ||
      preLst.uid !== expectedUid ||
      (Number(preLst.mode) & 0o7777) !== 0o600 ||
      preLst.size > BigInt(MAX_STORE_BYTES)
    ) {
      throw new CliError(2, 'invalid');
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    throw new CliError(4, 'io error');
  }

  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);

    // Re-verify consent and bound root inside the shared writer lock.
    const consentState = readOptionalConsent(consentPath, key, expectedUid);
    if (consentState === null) {
      throw new CliError(3, 'capture unavailable');
    }
    if (consentState.doc.rootDigest !== expectedRootDigest) {
      throw new CliError(3, 'scope mismatch');
    }
    if (consentState.doc.enabled !== true) {
      throw new CliError(3, 'capture unavailable');
    }

    const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
    const { value, numberMeta } = parseStrictJson(bytes);
    const store = validateStoreDocument(value, numberMeta, 'project', key);
    recheckOutputSensitivity(store);

    if (digest !== expectedStoreDigest) {
      throw new CliError(3, 'stale digest');
    }

    const causeFingerprint = computeCauseFingerprint(payload.category, payload.cause);
    const sourceId = computeSourceId(key, payload.boundaryDigest, causeFingerprint);

    // Any source ID already present anywhere in this store is a replay (no mutation even of verifiedOn).
    for (const lesson of store.lessons) {
      if (lesson.sources.includes(sourceId)) {
        releaseOwnedLock(lockPath, state);
        return {
          status: 'ok',
          digest,
          count: store.lessons.length,
          outcome: 'replay',
        };
      }
    }

    const nextLessons = store.lessons.map((l) => ({
      ...l,
      applicability: [...l.applicability],
      sources: [...l.sources],
    }));

    const sameFpIndices = [];
    const exactIndices = [];
    for (let i = 0; i < nextLessons.length; i += 1) {
      const lesson = nextLessons[i];
      if (lesson.status === 'Superseded') continue;
      if (computeCauseFingerprint(lesson.category, lesson.cause) !== causeFingerprint) continue;
      sameFpIndices.push(i);
      if (
        lesson.prevention.normalize('NFC') === payload.prevention.normalize('NFC') &&
        arraysEqual(lesson.applicability, payload.applicability)
      ) {
        exactIndices.push(i);
      }
    }

    let outcome;
    if (exactIndices.length > 1) {
      throw new CliError(3, 'lesson conflict');
    } else if (exactIndices.length === 1) {
      const target = nextLessons[exactIndices[0]];
      if (target.disabled === true || target.status === 'Stale') {
        throw new CliError(3, 'lesson conflict');
      }
      if (target.status === 'Candidate' && target.supersedes !== null) {
        const allFiveMatch =
          target.category === payload.category &&
          target.problem.normalize('NFC') === payload.problem.normalize('NFC') &&
          target.cause.normalize('NFC') === payload.cause.normalize('NFC') &&
          target.prevention.normalize('NFC') === payload.prevention.normalize('NFC') &&
          arraysEqual(target.applicability, payload.applicability);
        if (!allFiveMatch) {
          throw new CliError(3, 'lesson conflict');
        }
      }
      target.sources.push(sourceId);
      target.occurrences = target.sources.length;
      if (target.verifiedOn === null || payload.verifiedOn > target.verifiedOn) {
        target.verifiedOn = payload.verifiedOn;
      }
      outcome = 'merged';
    } else {
      let newId = generateFreshId(store);
      while (newId === sourceId) {
        newId = generateFreshId(store);
      }
      nextLessons.push({
        id: newId,
        category: payload.category,
        problem: payload.problem,
        cause: payload.cause,
        prevention: payload.prevention,
        applicability: [...payload.applicability],
        sources: [sourceId],
        occurrences: 1,
        status: 'Candidate',
        verifiedOn: payload.verifiedOn,
        disabled: false,
        supersedes: null,
      });
      outcome = sameFpIndices.length > 0 ? 'conflict-candidate' : 'new';
    }

    const nextStore = {
      version: 1,
      scope: store.scope,
      key: store.key,
      lessons: nextLessons,
    };

    const payloadBytes = Buffer.from(`${JSON.stringify(nextStore)}\n`, 'utf8');
    if (payloadBytes.length > MAX_STORE_BYTES) {
      throw new CliError(2, 'invalid');
    }

    const reParsed = parseStrictJson(payloadBytes);
    const reValidated = validateStoreDocument(reParsed.value, reParsed.numberMeta, 'project', key);
    recheckOutputSensitivity(reValidated);

    const finalDigest = publishUnderLock(
      dir,
      storePath,
      stagePath,
      lockPath,
      state,
      payloadBytes,
      { stat, bytes },
      expectedUid,
    );
    releaseOwnedLock(lockPath, state);

    return {
      status: 'ok',
      digest: finalDigest,
      count: reValidated.lessons.length,
      outcome,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function handleLessonStatus(dir, scope, key, root, targetId, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key) || !HEX_32_RE.test(targetId)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const consentState = readOptionalConsent(consentPath, key, expectedUid);
  if (consentState === null) {
    throw new CliError(3, 'capture unavailable');
  }
  if (consentState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }

  const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
  const { value, numberMeta } = parseStrictJson(bytes);
  const store = validateStoreDocument(value, numberMeta, 'project', key);
  recheckOutputSensitivity(store);

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(consentPath, consentState);
  verifyUnchangedAfterRead(storePath, stat, bytes.length);

  const target = store.lessons.find((l) => l.id === targetId);
  if (!target) {
    throw new CliError(2, 'invalid');
  }

  return {
    status: 'ok',
    digest,
    advisoryDigest: computeAdvisoryDigest(key, target),
    conflict: computeLessonConflict(store, target),
    state: target.status,
  };
}

function handleLessonTransition(
  operation,
  dir,
  scope,
  key,
  root,
  expectedStoreDigest,
  targetId,
  expectedAdvisoryDigest,
  confirmToken,
  expectedUid,
) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !HEX_64_RE.test(expectedStoreDigest) ||
    !HEX_32_RE.test(targetId) ||
    !HEX_64_RE.test(expectedAdvisoryDigest) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const preConsent = readOptionalConsent(consentPath, key, expectedUid);
  if (preConsent === null) {
    throw new CliError(3, 'capture unavailable');
  }
  if (preConsent.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }

  try {
    const preLst = fs.lstatSync(storePath, { bigint: true });
    if (
      preLst.isSymbolicLink() ||
      !preLst.isFile() ||
      preLst.nlink !== 1n ||
      preLst.uid !== expectedUid ||
      (Number(preLst.mode) & 0o7777) !== 0o600 ||
      preLst.size > BigInt(MAX_STORE_BYTES)
    ) {
      throw new CliError(2, 'invalid');
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    throw new CliError(4, 'io error');
  }

  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);

    // Verify bound project consent under lock (independent of capture switch once bound).
    const consentState = readOptionalConsent(consentPath, key, expectedUid);
    if (consentState === null) {
      throw new CliError(3, 'capture unavailable');
    }
    if (consentState.doc.rootDigest !== expectedRootDigest) {
      throw new CliError(3, 'scope mismatch');
    }

    const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
    const { value, numberMeta } = parseStrictJson(bytes);
    const store = validateStoreDocument(value, numberMeta, 'project', key);
    recheckOutputSensitivity(store);

    if (digest !== expectedStoreDigest) {
      throw new CliError(3, 'stale digest');
    }

    const targetIndex = store.lessons.findIndex((l) => l.id === targetId);
    if (targetIndex === -1) {
      throw new CliError(2, 'invalid');
    }
    const target = store.lessons[targetIndex];
    if (computeAdvisoryDigest(key, target) !== expectedAdvisoryDigest) {
      throw new CliError(3, 'stale digest');
    }

    if (
      target.disabled === true ||
      target.sources.length === 0 ||
      target.verifiedOn === null ||
      computeLessonConflict(store, target)
    ) {
      throw new CliError(3, 'lesson conflict');
    }

    const nextLessons = store.lessons.map((l) => ({
      ...l,
      applicability: [...l.applicability],
      sources: [...l.sources],
    }));

    if (operation === 'verify-lesson') {
      if (target.status !== 'Candidate') {
        throw new CliError(3, 'lesson conflict');
      }
      nextLessons[targetIndex].status = 'Verified';
    } else if (operation === 'activate-lesson') {
      if (target.status !== 'Verified') {
        throw new CliError(3, 'lesson conflict');
      }
      nextLessons[targetIndex].status = 'Active';
    } else {
      throw new CliError(2, 'invalid');
    }

    const nextStore = {
      version: 1,
      scope: store.scope,
      key: store.key,
      lessons: nextLessons,
    };

    const payloadBytes = Buffer.from(`${JSON.stringify(nextStore)}\n`, 'utf8');
    if (payloadBytes.length > MAX_STORE_BYTES) {
      throw new CliError(2, 'invalid');
    }

    const reParsed = parseStrictJson(payloadBytes);
    const reValidated = validateStoreDocument(reParsed.value, reParsed.numberMeta, 'project', key);
    recheckOutputSensitivity(reValidated);

    const finalDigest = publishUnderLock(
      dir,
      storePath,
      stagePath,
      lockPath,
      state,
      payloadBytes,
      { stat, bytes },
      expectedUid,
    );
    releaseOwnedLock(lockPath, state);

    return {
      status: 'ok',
      digest: finalDigest,
      count: reValidated.lessons.length,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function parseReverifyPayload(rawBytes) {
  const { value, numberMeta } = parseStrictJson(rawBytes);
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  const version = assertCanonicalInteger(value, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  assertExactKeys(value, REVERIFY_KEYS);
  validateUtcDateToday(value.verifiedOn);
  if (typeof value.proofDigest !== 'string' || !HEX_64_RE.test(value.proofDigest)) {
    throw new CliError(2, 'invalid');
  }
  if (value.current !== true || value.verifiedCause !== true) {
    throw new CliError(2, 'invalid');
  }
  return {
    verifiedOn: value.verifiedOn,
    proofDigest: value.proofDigest,
  };
}

function assertProjectBindings(capturePath, retrievalPath, key, expectedRootDigest, expectedUid) {
  const captureState = readOptionalConsent(capturePath, key, expectedUid);
  const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
  if (captureState === null && retrievalState === null) {
    throw new CliError(3, 'capture unavailable');
  }
  if (captureState !== null && captureState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  if (retrievalState !== null && retrievalState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  return { captureState, retrievalState };
}

function handleLessonMaintenance(
  operation,
  dir,
  scope,
  key,
  root,
  expectedStoreDigest,
  targetId,
  confirmToken,
  expectedUid,
) {
  if (
    scope !== 'project' ||
    !HEX_32_RE.test(key) ||
    !HEX_64_RE.test(expectedStoreDigest) ||
    !HEX_32_RE.test(targetId) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const capturePath = path.posix.join(dir, `project-${key}.capture.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  assertProjectBindings(capturePath, retrievalPath, key, expectedRootDigest, expectedUid);

  let reverifyPayload = null;
  if (operation === 'reverify-lesson') {
    const rawStdin = readStdinBounded();
    reverifyPayload = parseReverifyPayload(rawStdin);
  }

  try {
    const preLst = fs.lstatSync(storePath, { bigint: true });
    if (
      preLst.isSymbolicLink() ||
      !preLst.isFile() ||
      preLst.nlink !== 1n ||
      preLst.uid !== expectedUid ||
      (Number(preLst.mode) & 0o7777) !== 0o600 ||
      preLst.size > BigInt(MAX_STORE_BYTES)
    ) {
      throw new CliError(2, 'invalid');
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    throw new CliError(4, 'io error');
  }

  const state = {
    lockIdentity: acquireExclusiveLock(lockPath, expectedUid),
    stageIdentity: null,
    ambiguous: false,
  };

  try {
    assertStageAbsentUnderLock(stagePath);
    assertProjectBindings(capturePath, retrievalPath, key, expectedRootDigest, expectedUid);

    const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
    const { value, numberMeta } = parseStrictJson(bytes);
    const store = validateStoreDocument(value, numberMeta, 'project', key);
    recheckOutputSensitivity(store);

    if (digest !== expectedStoreDigest) {
      throw new CliError(3, 'stale digest');
    }

    const targetIndex = store.lessons.findIndex((l) => l.id === targetId);
    if (targetIndex === -1) {
      throw new CliError(2, 'invalid');
    }
    const target = store.lessons[targetIndex];

    const nextLessons = store.lessons.map((l) => ({
      ...l,
      applicability: [...l.applicability],
      sources: [...l.sources],
    }));

    let nextState;
    let receipt = null;
    if (operation === 'mark-stale') {
      if (target.disabled === true || (target.status !== 'Active' && target.status !== 'Verified')) {
        throw new CliError(3, 'lesson conflict');
      }
      nextLessons[targetIndex].status = 'Stale';
      nextState = 'Stale';
    } else if (operation === 'reverify-lesson') {
      if (
        target.disabled === true ||
        target.status !== 'Stale' ||
        target.sources.length === 0 ||
        target.verifiedOn === null ||
        !isValidUtcDateNotFuture(target.verifiedOn) ||
        hasSameCauseAmbiguityOrConflict(store, target)
      ) {
        throw new CliError(3, 'lesson conflict');
      }
      const todayUtc = new Date().toISOString().slice(0, 10);
      if (reverifyPayload.verifiedOn !== todayUtc || reverifyPayload.verifiedOn < target.verifiedOn) {
        throw new CliError(2, 'invalid');
      }
      nextLessons[targetIndex].status = 'Verified';
      nextLessons[targetIndex].verifiedOn = reverifyPayload.verifiedOn;
      nextState = 'Verified';
      receipt = computeReverifyReceipt(
        key,
        targetId,
        expectedStoreDigest,
        reverifyPayload.verifiedOn,
        reverifyPayload.proofDigest,
      );
    } else {
      throw new CliError(2, 'invalid');
    }

    const nextStore = {
      version: 1,
      scope: store.scope,
      key: store.key,
      lessons: nextLessons,
    };

    const payloadBytes = Buffer.from(`${JSON.stringify(nextStore)}\n`, 'utf8');
    if (payloadBytes.length > MAX_STORE_BYTES) {
      throw new CliError(2, 'invalid');
    }

    const reParsed = parseStrictJson(payloadBytes);
    const reValidated = validateStoreDocument(reParsed.value, reParsed.numberMeta, 'project', key);
    recheckOutputSensitivity(reValidated);

    const finalDigest = publishUnderLock(
      dir,
      storePath,
      stagePath,
      lockPath,
      state,
      payloadBytes,
      { stat, bytes },
      expectedUid,
    );
    releaseOwnedLock(lockPath, state);

    return {
      status: 'ok',
      digest: finalDigest,
      state: nextState,
      receipt,
    };
  } catch (err) {
    if (!state.ambiguous) {
      unlinkIfOwned(stagePath, state.stageIdentity);
      unlinkIfOwned(lockPath, state.lockIdentity);
    }
    throw err;
  }
}

function handleSummary() {
  const rawStdin = readStdinBounded();
  const { value, numberMeta } = parseStrictJson(rawStdin);
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  const version = assertCanonicalInteger(value, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  assertExactKeys(value, SUMMARY_KEYS);
  if (
    value.scope !== 'project' ||
    typeof value.key !== 'string' ||
    !HEX_32_RE.test(value.key) ||
    !Array.isArray(value.events)
  ) {
    throw new CliError(2, 'invalid');
  }

  const seen = new Map();
  const counts = {
    applied: 0,
    new: 0,
    merged: 0,
    stale: 0,
    proposed: 0,
  };

  for (const ev of value.events) {
    if (!isPlainObject(ev)) throw new CliError(2, 'invalid');
    assertExactKeys(ev, SUMMARY_EVENT_KEYS);
    if (typeof ev.id !== 'string' || !HEX_32_RE.test(ev.id)) {
      throw new CliError(2, 'invalid');
    }
    if (typeof ev.kind !== 'string' || !SUMMARY_KINDS.has(ev.kind)) {
      throw new CliError(2, 'invalid');
    }
    if (seen.has(ev.id)) {
      if (seen.get(ev.id) !== ev.kind) {
        throw new CliError(2, 'invalid');
      }
      continue;
    }
    seen.set(ev.id, ev.kind);
    counts[ev.kind] += 1;
  }

  return {
    version: 1,
    applied: counts.applied,
    new: counts.new,
    merged: counts.merged,
    stale: counts.stale,
    proposed: counts.proposed,
    transferred: 0,
  };
}

function parseClassifyRef(ref) {
  if (!isPlainObject(ref)) throw new CliError(2, 'invalid');
  const keys = Object.keys(ref);
  if (keys.length !== 1) throw new CliError(2, 'invalid');
  const keyName = keys[0];
  if (keyName === 'boundaryDigest') {
    if (typeof ref.boundaryDigest !== 'string' || !HEX_64_RE.test(ref.boundaryDigest)) {
      throw new CliError(2, 'invalid');
    }
    return { kind: 'boundaryDigest', value: ref.boundaryDigest };
  }
  if (keyName === 'originProofId') {
    if (typeof ref.originProofId !== 'string' || !HEX_64_RE.test(ref.originProofId)) {
      throw new CliError(2, 'invalid');
    }
    return { kind: 'originProofId', value: ref.originProofId };
  }
  throw new CliError(2, 'invalid');
}

function deriveSourceIdFromRef(key, ref, category, cause, causeFingerprint) {
  if (ref.kind === 'boundaryDigest') {
    return computeSourceId(key, ref.value, causeFingerprint);
  }
  const stableIncidentId = sha256Hex(Buffer.from(ref.value, 'utf8'));
  const boundaryDigest = sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-incident-v1', stableIncidentId, category, cause.normalize('NFC')]),
      'utf8',
    ),
  );
  return computeSourceId(key, boundaryDigest, causeFingerprint);
}

function validateResponsibleSkill(cause, skill) {
  if (skill !== null) {
    if (
      typeof skill !== 'string' ||
      skill.length > MAX_RESPONSIBLE_SKILL_CHARS ||
      !RESPONSIBLE_SKILL_RE.test(skill)
    ) {
      throw new CliError(2, 'invalid');
    }
  }
  if (cause === 'instruction' || cause === 'missing-check') {
    if (skill === null) throw new CliError(2, 'invalid');
  } else if (cause === 'project' || cause === 'external') {
    if (skill !== null) throw new CliError(2, 'invalid');
  }
  return skill;
}

function parseClassifyRequest(rawBytes) {
  const { value, numberMeta } = parseStrictJson(rawBytes);
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  const version = assertCanonicalInteger(value, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  assertExactKeys(value, CLASSIFY_KEYS);

  if (!isPlainObject(value.selector)) throw new CliError(2, 'invalid');
  const selKeys = Object.keys(value.selector);
  if (selKeys.length !== 1) throw new CliError(2, 'invalid');
  let selector;
  if (selKeys[0] === 'id') {
    if (typeof value.selector.id !== 'string' || !HEX_32_RE.test(value.selector.id)) {
      throw new CliError(2, 'invalid');
    }
    selector = { kind: 'id', id: value.selector.id };
  } else if (selKeys[0] === 'capture') {
    selector = { kind: 'capture', payload: validateCaptureObject(value.selector.capture, numberMeta) };
  } else if (selKeys[0] === 'proof') {
    selector = { kind: 'proof', payload: validateCaptureProofObject(value.selector.proof, numberMeta) };
  } else {
    throw new CliError(2, 'invalid');
  }

  if (typeof value.cause !== 'string' || !CLASSIFY_CAUSE_ACTIONS.has(value.cause)) {
    throw new CliError(2, 'invalid');
  }
  const responsibleSkill = validateResponsibleSkill(value.cause, value.responsibleSkill);

  if (typeof value.trigger !== 'string' || !CLASSIFY_TRIGGERS.has(value.trigger)) {
    throw new CliError(2, 'invalid');
  }
  if (!Array.isArray(value.checked) || value.checked.length > MAX_CLASSIFY_CHECKED) {
    throw new CliError(2, 'invalid');
  }
  const checked = value.checked.map(parseClassifyRef);

  if (typeof value.reproducible !== 'boolean') {
    throw new CliError(2, 'invalid');
  }

  let critical = null;
  if (value.trigger === 'critical') {
    if (selector.kind === 'id' || value.critical === null) {
      throw new CliError(2, 'invalid');
    }
    critical = parseClassifyRef(value.critical);
  } else if (value.trigger === 'request') {
    if (selector.kind !== 'id' || value.critical !== null || value.reproducible !== false) {
      throw new CliError(2, 'invalid');
    }
  } else {
    // recurrence
    if (value.critical !== null || value.reproducible !== false) {
      throw new CliError(2, 'invalid');
    }
  }

  return {
    selector,
    cause: value.cause,
    responsibleSkill,
    trigger: value.trigger,
    checked,
    critical,
    reproducible: value.reproducible,
  };
}

function handleClassify(dir, scope, key, root, expectedStoreDigest, expectedUid) {
  if (scope !== 'project' || !HEX_32_RE.test(key) || !HEX_64_RE.test(expectedStoreDigest)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  assertValidProjectRoot(root, dir);

  const storePath = path.posix.join(dir, `project-${key}.json`);
  const consentPath = path.posix.join(dir, `project-${key}.capture.json`);
  const retrievalPath = path.posix.join(dir, `project-${key}.retrieval.json`);
  assertNoWriterArtifacts(storePath);

  const expectedRootDigest = computeRootDigest(root);
  const consentState = readOptionalConsent(consentPath, key, expectedUid);
  if (consentState === null) {
    throw new CliError(3, 'capture unavailable');
  }
  if (consentState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }
  const retrievalState = readOptionalConsent(retrievalPath, key, expectedUid);
  if (retrievalState !== null && retrievalState.doc.rootDigest !== expectedRootDigest) {
    throw new CliError(3, 'scope mismatch');
  }

  const rawStdin = readStdinBounded();
  const req = parseClassifyRequest(rawStdin);

  const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
  const { value, numberMeta } = parseStrictJson(bytes);
  const store = validateStoreDocument(value, numberMeta, 'project', key);
  recheckOutputSensitivity(store);

  assertNoWriterArtifacts(storePath);
  verifyOptionalUnchangedAfterRead(consentPath, consentState);
  verifyOptionalUnchangedAfterRead(retrievalPath, retrievalState);
  verifyUnchangedAfterRead(storePath, stat, bytes.length);

  if (digest !== expectedStoreDigest) {
    throw new CliError(3, 'stale digest');
  }

  let target = null;
  let selectedSourceId = null;
  if (req.selector.kind === 'id') {
    target = store.lessons.find((l) => l.id === req.selector.id) ?? null;
    if (!target) {
      throw new CliError(3, 'lesson conflict');
    }
  } else {
    const selectorFp = computeCauseFingerprint(req.selector.payload.category, req.selector.payload.cause);
    selectedSourceId = computeSourceId(key, req.selector.payload.boundaryDigest, selectorFp);
    const matches = store.lessons.filter((l) => l.sources.includes(selectedSourceId));
    if (matches.length !== 1) {
      throw new CliError(3, 'lesson conflict');
    }
    target = matches[0];
    if (computeCauseFingerprint(target.category, target.cause) !== selectorFp) {
      throw new CliError(3, 'lesson conflict');
    }
  }

  if (
    target.disabled === true ||
    (target.status !== 'Candidate' && target.status !== 'Verified' && target.status !== 'Active') ||
    target.verifiedOn === null ||
    target.sources.length === 0 ||
    hasSameCauseAmbiguityOrConflict(store, target)
  ) {
    throw new CliError(3, 'lesson conflict');
  }

  const targetSourceSet = new Set(target.sources);
  for (const other of store.lessons) {
    if (other.id === target.id) continue;
    for (const src of other.sources) {
      if (targetSourceSet.has(src)) {
        throw new CliError(3, 'lesson conflict');
      }
    }
  }

  const targetFp = computeCauseFingerprint(target.category, target.cause);
  const checkedSources = new Set();
  for (const ref of req.checked) {
    const srcId = deriveSourceIdFromRef(key, ref, target.category, target.cause, targetFp);
    if (!targetSourceSet.has(srcId)) {
      throw new CliError(3, 'lesson conflict');
    }
    checkedSources.add(srcId);
  }

  const occurrences = target.sources.length;
  const noneResult = {
    version: 1,
    status: 'ok',
    occurrences,
    trigger: 'none',
    cause: null,
    action: null,
    skill: null,
    evidence: [],
  };

  if (req.trigger === 'recurrence') {
    if (occurrences !== 3) {
      return noneResult;
    }
    if (req.selector.kind === 'id') {
      if (checkedSources.size !== 3) {
        return noneResult;
      }
    } else if (!checkedSources.has(selectedSourceId)) {
      return noneResult;
    }
    const evidence = [...target.sources].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return {
      version: 1,
      status: 'ok',
      occurrences,
      trigger: 'recurrence',
      cause: req.cause,
      action: CLASSIFY_CAUSE_ACTIONS.get(req.cause),
      skill: req.responsibleSkill,
      evidence,
    };
  }

  if (req.trigger === 'critical') {
    const criticalSourceId = deriveSourceIdFromRef(
      key,
      req.critical,
      target.category,
      target.cause,
      targetFp,
    );
    if (!targetSourceSet.has(criticalSourceId) || criticalSourceId !== selectedSourceId) {
      throw new CliError(3, 'lesson conflict');
    }
    if (req.reproducible !== true || !checkedSources.has(selectedSourceId)) {
      return noneResult;
    }
    return {
      version: 1,
      status: 'ok',
      occurrences,
      trigger: 'critical',
      cause: req.cause,
      action: CLASSIFY_CAUSE_ACTIONS.get(req.cause),
      skill: req.responsibleSkill,
      evidence: [selectedSourceId],
    };
  }

  if (req.trigger === 'request') {
    if (checkedSources.size === 0) {
      return noneResult;
    }
    const firstChecked = [...checkedSources].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
    return {
      version: 1,
      status: 'ok',
      occurrences,
      trigger: 'request',
      cause: req.cause,
      action: CLASSIFY_CAUSE_ACTIONS.get(req.cause),
      skill: req.responsibleSkill,
      evidence: [firstChecked],
    };
  }

  return noneResult;
}

function readStdinBounded() {
  const chunks = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(65536);
  while (true) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'EAGAIN') {
        continue;
      }
      throw new CliError(4, 'io error');
    }
    if (n === 0) break;
    total += n;
    if (total > MAX_STORE_BYTES) {
      throw new CliError(2, 'invalid');
    }
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks, total);
}

function parseCorrectPayload(rawBytes) {
  const { value } = parseStrictJson(rawBytes);
  if (!isPlainObject(value)) throw new CliError(2, 'invalid');
  assertExactKeys(value, EDIT_KEYS);
  if (typeof value.category !== 'string' || !CATEGORIES.has(value.category)) {
    throw new CliError(2, 'invalid');
  }
  validateLessonText(value.problem);
  validateLessonText(value.cause);
  validateLessonText(value.prevention);
  validateApplicability(value.applicability);
  return {
    category: value.category,
    problem: value.problem,
    cause: value.cause,
    prevention: value.prevention,
    applicability: [...value.applicability],
  };
}

function sameIdentity(stat, identity) {
  return Boolean(
    identity &&
    !stat.isSymbolicLink() &&
    stat.dev === identity.dev &&
    stat.ino === identity.ino,
  );
}

function unlinkIfOwned(filePath, identity) {
  if (!identity) return;
  try {
    const lst = fs.lstatSync(filePath, { bigint: true });
    if (sameIdentity(lst, identity)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup of proven owned artifact only.
  }
}

function acquireExclusiveLock(lockPath, expectedUid) {
  const flags =
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    fs.constants.O_WRONLY |
    fs.constants.O_NOFOLLOW;
  let fd;
  try {
    fd = fs.openSync(lockPath, flags, 0o600);
  } catch (err) {
    if (err && typeof err === 'object' && (err.code === 'EEXIST' || err.code === 'ELOOP')) {
      throw new CliError(3, 'conflict');
    }
    throw new CliError(4, 'io error');
  }
  let identity = null;
  try {
    let st = fs.fstatSync(fd, { bigint: true });
    if (st.isFile() && typeof st.dev === 'bigint' && typeof st.ino === 'bigint') {
      identity = { dev: st.dev, ino: st.ino };
    }
    if (typeof st.uid !== 'bigint' || typeof st.mode !== 'bigint') {
      throw new CliError(4, 'private store unsupported');
    }
    if ((Number(st.mode) & 0o7777) !== 0o600) {
      fs.fchmodSync(fd, 0o600);
      st = fs.fstatSync(fd, { bigint: true });
    }
    if (
      !identity ||
      st.dev !== identity.dev ||
      st.ino !== identity.ino ||
      !st.isFile() ||
      st.nlink !== 1n ||
      st.uid !== expectedUid ||
      (Number(st.mode) & 0o7777) !== 0o600
    ) {
      throw new CliError(2, 'invalid');
    }
    const meta = JSON.stringify({
      pid: process.pid,
      nonce: crypto.randomBytes(16).toString('hex'),
    }) + '\n';
    fs.writeFileSync(fd, meta, 'utf8');
    fs.fsyncSync(fd);
    const toClose = fd;
    fd = null;
    fs.closeSync(toClose);
    return identity;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error during failure cleanup.
      }
      fd = null;
    }
    unlinkIfOwned(lockPath, identity);
    if (err instanceof CliError) throw err;
    throw new CliError(4, 'io error');
  }
}

function writeExclusiveStage(stagePath, payloadBytes, expectedUid) {
  const flags =
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    fs.constants.O_WRONLY |
    fs.constants.O_NOFOLLOW;
  let fd;
  try {
    fd = fs.openSync(stagePath, flags, 0o600);
  } catch (err) {
    if (err && typeof err === 'object' && (err.code === 'EEXIST' || err.code === 'ELOOP')) {
      throw new CliError(3, 'conflict');
    }
    throw new CliError(4, 'io error');
  }
  let identity = null;
  try {
    let st = fs.fstatSync(fd, { bigint: true });
    if (st.isFile() && typeof st.dev === 'bigint' && typeof st.ino === 'bigint') {
      identity = { dev: st.dev, ino: st.ino };
    }
    if (typeof st.uid !== 'bigint' || typeof st.mode !== 'bigint') {
      throw new CliError(4, 'private store unsupported');
    }
    if ((Number(st.mode) & 0o7777) !== 0o600) {
      fs.fchmodSync(fd, 0o600);
      st = fs.fstatSync(fd, { bigint: true });
    }
    if (
      !identity ||
      st.dev !== identity.dev ||
      st.ino !== identity.ino ||
      !st.isFile() ||
      st.nlink !== 1n ||
      st.uid !== expectedUid ||
      (Number(st.mode) & 0o7777) !== 0o600
    ) {
      throw new CliError(2, 'invalid');
    }
    let offset = 0;
    while (offset < payloadBytes.length) {
      const written = fs.writeSync(fd, payloadBytes, offset, payloadBytes.length - offset);
      if (written <= 0) throw new CliError(4, 'io error');
      offset += written;
    }
    fs.fsyncSync(fd);
    const toClose = fd;
    fd = null;
    fs.closeSync(toClose);
    return identity;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error during failure cleanup.
      }
      fd = null;
    }
    unlinkIfOwned(stagePath, identity);
    if (err instanceof CliError) throw err;
    throw new CliError(4, 'io error');
  }
}

function fsyncDirectory(dir) {
  const flags =
    fs.constants.O_RDONLY |
    (fs.constants.O_DIRECTORY ?? 0) |
    fs.constants.O_NOFOLLOW;
  let fd;
  try {
    fd = fs.openSync(dir, flags);
  } catch {
    throw new CliError(4, 'io error');
  }
  try {
    fs.fsyncSync(fd);
  } catch {
    throw new CliError(4, 'io error');
  } finally {
    fs.closeSync(fd);
  }
}

function generateFreshId(store) {
  const used = new Set();
  for (const lesson of store.lessons) {
    used.add(lesson.id);
    if (lesson.supersedes !== null) used.add(lesson.supersedes);
    for (const src of lesson.sources) used.add(src);
  }
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const candidate = crypto.randomBytes(16).toString('hex');
    if (!used.has(candidate)) return candidate;
  }
  throw new CliError(4, 'io error');
}

function handleWriteOperation(operation, dir, scope, key, expectedDigest, targetId, confirmToken, expectedUid) {
  if (
    !SCOPES.has(scope) ||
    !HEX_32_RE.test(key) ||
    !HEX_64_RE.test(expectedDigest) ||
    !HEX_32_RE.test(targetId) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  let editPayload = null;
  if (operation === 'correct') {
    const rawStdin = readStdinBounded();
    editPayload = parseCorrectPayload(rawStdin);
  }

  assertPrivateDirectory(dir, expectedUid);
  const storePath = path.posix.join(dir, `${scope}-${key}.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;

  assertNoWriterArtifacts(storePath);

  // Confirm target exists before creating a lock so missing stores never leave lock artifacts.
  try {
    const preLst = fs.lstatSync(storePath, { bigint: true });
    if (
      preLst.isSymbolicLink() ||
      !preLst.isFile() ||
      preLst.nlink !== 1n ||
      preLst.uid !== expectedUid ||
      (Number(preLst.mode) & 0o7777) !== 0o600 ||
      preLst.size > BigInt(MAX_STORE_BYTES)
    ) {
      throw new CliError(2, 'invalid');
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    throw new CliError(4, 'io error');
  }

  let lockIdentity = acquireExclusiveLock(lockPath, expectedUid);
  let stageIdentity = null;
  let renamed = false;

  try {
    // Re-verify stage is absent under our lock.
    try {
      fs.lstatSync(stagePath, { bigint: true });
      throw new CliError(3, 'conflict');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
        throw new CliError(4, 'io error');
      }
    }

    const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
    const { value, numberMeta } = parseStrictJson(bytes);
    const store = validateStoreDocument(value, numberMeta, scope, key);

    if (digest !== expectedDigest) {
      throw new CliError(3, 'stale digest');
    }

    const targetIndex = store.lessons.findIndex((l) => l.id === targetId);
    if (targetIndex === -1) {
      throw new CliError(2, 'invalid');
    }
    const target = store.lessons[targetIndex];

    const nextLessons = store.lessons.map((l) => ({
      ...l,
      applicability: [...l.applicability],
      sources: [...l.sources],
    }));

    if (operation === 'disable') {
      nextLessons[targetIndex].disabled = true;
    } else if (operation === 'delete') {
      nextLessons.splice(targetIndex, 1);
    } else if (operation === 'correct') {
      if (target.status === 'Superseded') {
        throw new CliError(2, 'invalid');
      }
      const newId = generateFreshId(store);
      nextLessons[targetIndex].status = 'Superseded';
      nextLessons.push({
        id: newId,
        category: editPayload.category,
        problem: editPayload.problem,
        cause: editPayload.cause,
        prevention: editPayload.prevention,
        applicability: [...editPayload.applicability],
        sources: [],
        occurrences: 0,
        status: 'Candidate',
        verifiedOn: null,
        disabled: target.disabled,
        supersedes: target.id,
      });
    } else {
      throw new CliError(2, 'invalid');
    }

    const nextStore = {
      version: 1,
      scope: store.scope,
      key: store.key,
      lessons: nextLessons,
    };

    const payloadBytes = Buffer.from(`${JSON.stringify(nextStore)}\n`, 'utf8');
    if (payloadBytes.length > MAX_STORE_BYTES) {
      throw new CliError(2, 'invalid');
    }

    // Validate complete serialized payload before staging.
    const reParsed = parseStrictJson(payloadBytes);
    const reValidated = validateStoreDocument(reParsed.value, reParsed.numberMeta, scope, key);
    recheckOutputSensitivity(reValidated);

    stageIdentity = writeExclusiveStage(stagePath, payloadBytes, expectedUid);

    // Re-verify committed target, our lock, and our stage immediately before rename.
    let targetNow;
    let lockNow;
    let stageNow;
    try {
      targetNow = fs.lstatSync(storePath, { bigint: true });
      lockNow = fs.lstatSync(lockPath, { bigint: true });
      stageNow = fs.lstatSync(stagePath, { bigint: true });
    } catch {
      throw new CliError(3, 'conflict');
    }
    if (
      targetNow.isSymbolicLink() ||
      targetNow.dev !== stat.dev ||
      targetNow.ino !== stat.ino ||
      targetNow.size !== BigInt(bytes.length) ||
      targetNow.mtimeNs !== stat.mtimeNs
    ) {
      throw new CliError(3, 'conflict');
    }
    if (!sameIdentity(lockNow, lockIdentity)) {
      lockIdentity = null;
      throw new CliError(3, 'conflict');
    }
    if (!sameIdentity(stageNow, stageIdentity)) {
      stageIdentity = null;
      throw new CliError(3, 'conflict');
    }

    try {
      fs.renameSync(stagePath, storePath);
    } catch {
      throw new CliError(4, 'io error');
    }
    stageIdentity = null;
    renamed = true;

    // Post-rename directory fsync and owned lock release; stop cleanly on ambiguity.
    fsyncDirectory(dir);
    try {
      const lockAfter = fs.lstatSync(lockPath, { bigint: true });
      if (!sameIdentity(lockAfter, lockIdentity)) {
        lockIdentity = null;
        throw new CliError(4, 'io error');
      }
      fs.unlinkSync(lockPath);
      lockIdentity = null;
    } catch (err) {
      if (err instanceof CliError) throw err;
      throw new CliError(4, 'io error');
    }

    return {
      status: 'ok',
      digest: sha256Hex(payloadBytes),
      count: reValidated.lessons.length,
    };
  } catch (err) {
    if (!renamed) {
      unlinkIfOwned(stagePath, stageIdentity);
      unlinkIfOwned(lockPath, lockIdentity);
    }
    throw err;
  }
}

let stdoutFailed = false;

function writeStderrSafe(text) {
  try {
    process.stderr.write(text, 'utf8', () => {});
  } catch {
    // A failed stderr write must not alter the exit code.
  }
}

function handleStdoutError() {
  process.exitCode = 4;
  if (stdoutFailed) return;
  stdoutFailed = true;
  writeStderrSafe('io error\n');
}

function writeStdoutSafe(payload) {
  if (!stdoutFailed) {
    process.exitCode = 0;
  }
  try {
    process.stdout.write(payload, 'utf8', (err) => {
      if (err) handleStdoutError();
    });
  } catch {
    handleStdoutError();
  }
}

process.stderr.on('error', () => {});
process.stdout.on('error', handleStdoutError);

function main() {
  const expectedUid = assertSupportedPlatform();
  const argv = process.argv.slice(2);
  const operation = argv[0];

  if (operation === 'check' || operation === 'inspect' || operation === 'export') {
    if (argv.length !== 4) {
      throw new CliError(2, 'invalid');
    }
    const result = handleReadOperation(operation, argv[1], argv[2], argv[3], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'disable' || operation === 'correct' || operation === 'delete') {
    if (argv.length !== 7) {
      throw new CliError(2, 'invalid');
    }
    const result = handleWriteOperation(
      operation,
      argv[1],
      argv[2],
      argv[3],
      argv[4],
      argv[5],
      argv[6],
      expectedUid,
    );
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'capture-status') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleCaptureStatus(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'capture-off-status') {
    if (argv.length !== 4) {
      throw new CliError(2, 'invalid');
    }
    const result = handleCaptureOffStatus(argv[1], argv[2], argv[3], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'capture-on') {
    if (argv.length !== 8) {
      throw new CliError(2, 'invalid');
    }
    const result = handleCaptureOn(argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'capture-off') {
    if (argv.length !== 6) {
      throw new CliError(2, 'invalid');
    }
    const result = handleCaptureOff(argv[1], argv[2], argv[3], argv[4], argv[5], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'capture' || operation === 'capture-proof') {
    if (argv.length !== 6) {
      throw new CliError(2, 'invalid');
    }
    const result = handleCapture(argv[1], argv[2], argv[3], argv[4], argv[5], expectedUid, operation === 'capture-proof');
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'lesson-status') {
    if (argv.length !== 6) {
      throw new CliError(2, 'invalid');
    }
    const result = handleLessonStatus(argv[1], argv[2], argv[3], argv[4], argv[5], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'verify-lesson' || operation === 'activate-lesson') {
    if (argv.length !== 9) {
      throw new CliError(2, 'invalid');
    }
    const result = handleLessonTransition(
      operation,
      argv[1],
      argv[2],
      argv[3],
      argv[4],
      argv[5],
      argv[6],
      argv[7],
      argv[8],
      expectedUid,
    );
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'retrieval-status') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleRetrievalStatus(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'retrieval-off-status') {
    if (argv.length !== 4) {
      throw new CliError(2, 'invalid');
    }
    const result = handleRetrievalOffStatus(argv[1], argv[2], argv[3], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'retrieval-on') {
    if (argv.length !== 8) {
      throw new CliError(2, 'invalid');
    }
    const result = handleRetrievalOn(argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'retrieval-off') {
    if (argv.length !== 6) {
      throw new CliError(2, 'invalid');
    }
    const result = handleRetrievalOff(argv[1], argv[2], argv[3], argv[4], argv[5], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'retrieve') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleRetrieve(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'mark-stale' || operation === 'reverify-lesson') {
    if (argv.length !== 8) {
      throw new CliError(2, 'invalid');
    }
    const result = handleLessonMaintenance(
      operation,
      argv[1],
      argv[2],
      argv[3],
      argv[4],
      argv[5],
      argv[6],
      argv[7],
      expectedUid,
    );
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'summary') {
    if (argv.length !== 1) {
      throw new CliError(2, 'invalid');
    }
    const result = handleSummary();
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'classify') {
    if (argv.length !== 6) {
      throw new CliError(2, 'invalid');
    }
    const result = handleClassify(argv[1], argv[2], argv[3], argv[4], argv[5], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  throw new CliError(2, 'invalid');
}

try {
  main();
} catch (err) {
  if (err instanceof CliError) {
    process.exitCode = err.exitCode;
    writeStderrSafe(`${err.diagnostic}\n`);
  } else {
    process.exitCode = 4;
    writeStderrSafe('io error\n');
  }
}
