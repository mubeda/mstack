#!/usr/bin/env node
// Record, inspect, export, and delete authorized local model outcomes (schema v1).
// Usage:
//   node observations.mjs record <dir> <project> <expected> confirm < observation.json
//   node observations.mjs inspect <dir> <project>
//   node observations.mjs export <dir> <project>
//   node observations.mjs delete <dir> <project> <expected> <id> confirm
// Node.js 18+ built-ins and Git only. Emits one JSON line on stdout on success;
// on failure emits no stdout and one fixed diagnostic line on stderr.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_INPUT_BYTES = 16 * 1024;
const MAX_JSON_DEPTH = 12;

const HEX_32_RE = /^[0-9a-f]{32}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const CANONICAL_NONNEG_INT_RE = /^(?:0|[1-9][0-9]*)$/;
const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const DATE_YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CURRENCY_UNIT_RE = /^[A-Z]{3}$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F-\x9F\u2028\u2029]/;

const SOURCES = new Set(['controlled', 'live']);
const TASKS = new Set([
  'discovery',
  'research',
  'specification',
  'planning',
  'development',
  'diagnosis',
  'review',
  'verification',
]);
const DIFFICULTIES = new Set(['low', 'medium', 'high']);
const PROFILES = new Set(['Express', 'Standard', 'Rigorous', 'Critical', 'none']);
const VENDORS = new Set(['claude', 'codex', 'antigravity']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const ROLES = new Set([
  'general',
  'developer',
  'planner',
  'reviewer',
  'designer',
  'researcher',
  'verifier',
  'specialist',
]);
const OUTCOMES = new Set(['passed', 'failed', 'rejected', 'blocked']);

const STORE_KEYS = ['version', 'project', 'observations'];
const OBSERVATION_KEYS = [
  'id',
  'source',
  'day',
  'task',
  'skill',
  'assignment',
  'trial',
  'difficulty',
  'profile',
  'team',
  'outcome',
  'corrections',
  'mandatory',
  'critical',
  'durationMs',
  'tokens',
  'subscription',
  'estimateMicros',
  'costMicros',
  'unit',
  'quota',
];
const MEMBER_KEYS = ['vendor', 'model', 'version', 'effort', 'role'];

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

function parseStrictJson(rawBytes, maxBytes) {
  if (rawBytes.length === 0 || rawBytes.length > maxBytes) {
    throw new CliError(2, 'invalid');
  }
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
              out += String.fromCodePoint(0x10000 + ((u1 - 0xd800) << 10) + (u2 - 0xdc00));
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
    pos += 1;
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
    pos += 1;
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

function assertCanonicalNonNegInt(obj, prop, numberMeta) {
  const val = assertCanonicalInteger(obj, prop, numberMeta);
  const raw = numberMeta.get(obj)?.get(prop);
  if (val < 0 || !CANONICAL_NONNEG_INT_RE.test(raw)) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function assertNullableNonNegInt(obj, prop, numberMeta) {
  if (!Object.hasOwn(obj, prop)) throw new CliError(2, 'invalid');
  if (obj[prop] === null) return null;
  return assertCanonicalNonNegInt(obj, prop, numberMeta);
}

function assertNullableBoolean(obj, prop) {
  if (!Object.hasOwn(obj, prop)) throw new CliError(2, 'invalid');
  const v = obj[prop];
  if (v !== null && typeof v !== 'boolean') {
    throw new CliError(2, 'invalid');
  }
  return v;
}

function assertHex32(val) {
  if (typeof val !== 'string' || !HEX_32_RE.test(val)) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function validateUtcDayNotFuture(val) {
  if (typeof val !== 'string') throw new CliError(2, 'invalid');
  const m = DATE_YYYY_MM_DD_RE.exec(val);
  if (!m) throw new CliError(2, 'invalid');
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new CliError(2, 'invalid');
  }
  const todayUtc = new Date().toISOString().slice(0, 10);
  if (val > todayUtc) {
    throw new CliError(2, 'invalid');
  }
}

function validateObservation(obs, numberMeta) {
  if (!isPlainObject(obs)) throw new CliError(2, 'invalid');
  assertExactKeys(obs, OBSERVATION_KEYS);

  assertHex32(obs.id);
  if (typeof obs.source !== 'string' || !SOURCES.has(obs.source)) throw new CliError(2, 'invalid');
  validateUtcDayNotFuture(obs.day);
  if (typeof obs.task !== 'string' || !TASKS.has(obs.task)) throw new CliError(2, 'invalid');
  assertHex32(obs.skill);
  assertHex32(obs.assignment);
  assertHex32(obs.trial);
  if (typeof obs.difficulty !== 'string' || !DIFFICULTIES.has(obs.difficulty)) throw new CliError(2, 'invalid');
  if (typeof obs.profile !== 'string' || !PROFILES.has(obs.profile)) throw new CliError(2, 'invalid');

  if (!Array.isArray(obs.team) || obs.team.length < 1 || obs.team.length > 6) {
    throw new CliError(2, 'invalid');
  }
  for (const member of obs.team) {
    if (!isPlainObject(member)) throw new CliError(2, 'invalid');
    assertExactKeys(member, MEMBER_KEYS);
    if (typeof member.vendor !== 'string' || !VENDORS.has(member.vendor)) throw new CliError(2, 'invalid');
    assertHex32(member.model);
    assertHex32(member.version);
    if (typeof member.effort !== 'string' || !EFFORTS.has(member.effort)) throw new CliError(2, 'invalid');
    if (typeof member.role !== 'string' || !ROLES.has(member.role)) throw new CliError(2, 'invalid');
  }

  if (typeof obs.outcome !== 'string' || !OUTCOMES.has(obs.outcome)) throw new CliError(2, 'invalid');
  assertCanonicalNonNegInt(obs, 'corrections', numberMeta);
  assertNullableBoolean(obs, 'mandatory');
  assertNullableBoolean(obs, 'critical');
  assertNullableNonNegInt(obs, 'durationMs', numberMeta);
  assertNullableNonNegInt(obs, 'tokens', numberMeta);
  assertNullableBoolean(obs, 'subscription');
  const estimateMicros = assertNullableNonNegInt(obs, 'estimateMicros', numberMeta);
  const costMicros = assertNullableNonNegInt(obs, 'costMicros', numberMeta);

  if (estimateMicros !== null || costMicros !== null) {
    if (typeof obs.unit !== 'string' || !CURRENCY_UNIT_RE.test(obs.unit)) {
      throw new CliError(2, 'invalid');
    }
  } else if (obs.unit !== null) {
    throw new CliError(2, 'invalid');
  }

  assertNullableNonNegInt(obs, 'quota', numberMeta);
  return obs;
}

function teamIdentityTuple(obs) {
  return JSON.stringify([
    obs.source,
    obs.assignment,
    obs.trial,
    obs.team.map((m) => [m.vendor, m.model, m.version, m.effort, m.role]),
  ]);
}

function validateStoreDocument(doc, numberMeta, expectedProject) {
  if (!isPlainObject(doc)) throw new CliError(2, 'invalid');

  // Version check runs first after strict JSON parsing, before v1 key checks,
  // even when future fields are present.
  const version = assertCanonicalInteger(doc, 'version', numberMeta);
  if (version !== 1) {
    throw new CliError(5, 'unsupported version');
  }

  assertExactKeys(doc, STORE_KEYS);
  if (typeof doc.project !== 'string' || !HEX_32_RE.test(doc.project) || doc.project !== expectedProject) {
    throw new CliError(2, 'invalid');
  }
  if (!Array.isArray(doc.observations)) {
    throw new CliError(2, 'invalid');
  }

  const seenIds = new Set();
  const seenTuples = new Set();
  const assignmentContext = new Map();

  for (const obs of doc.observations) {
    validateObservation(obs, numberMeta);
    if (seenIds.has(obs.id)) {
      throw new CliError(2, 'invalid');
    }
    seenIds.add(obs.id);

    const tupleKey = teamIdentityTuple(obs);
    if (seenTuples.has(tupleKey)) {
      throw new CliError(2, 'invalid');
    }
    seenTuples.add(tupleKey);

    const scopeKey = `${obs.source}:${obs.assignment}`;
    const prev = assignmentContext.get(scopeKey);
    if (prev) {
      if (
        prev.task !== obs.task ||
        prev.skill !== obs.skill ||
        prev.profile !== obs.profile ||
        prev.difficulty !== obs.difficulty
      ) {
        throw new CliError(2, 'invalid');
      }
    } else {
      assignmentContext.set(scopeKey, {
        task: obs.task,
        skill: obs.skill,
        profile: obs.profile,
        difficulty: obs.difficulty,
      });
    }
  }

  return doc;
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
        throw new CliError(6, 'io error');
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
    throw new CliError(6, 'io error');
  }
  if (res.status === 0) {
    throw new CliError(2, 'invalid');
  }
  if (res.status === 128 && /not a git repository/i.test(res.stderr ?? '')) {
    return;
  }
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
      throw new CliError(6, 'io error');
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
    throw new CliError(6, 'io error');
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
    throw new CliError(6, 'io error');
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

function readCommittedStoreBytes(storePath, expectedUid) {
  let lst;
  try {
    lst = fs.lstatSync(storePath, { bigint: true });
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new CliError(1, 'no store');
    }
    throw new CliError(6, 'io error');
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
    throw new CliError(6, 'io error');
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

function readStdinBounded(maxBytes) {
  const chunks = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(Math.min(maxBytes + 1, 65536));
  while (true) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'EAGAIN') {
        continue;
      }
      throw new CliError(6, 'io error');
    }
    if (n === 0) break;
    total += n;
    if (total > maxBytes) {
      throw new CliError(2, 'invalid');
    }
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks, total);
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
    throw new CliError(6, 'io error');
  }
  try {
    fs.fsyncSync(fd);
  } catch {
    throw new CliError(6, 'io error');
  } finally {
    fs.closeSync(fd);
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
      throw new CliError(6, 'io error');
    }
  }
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
    throw new CliError(6, 'io error');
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
    const meta = `${JSON.stringify({ pid: process.pid, nonce: crypto.randomBytes(16).toString('hex') })}\n`;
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
        // Ignore close failure during error cleanup.
      }
      fd = null;
    }
    unlinkIfOwned(lockPath, identity);
    if (err instanceof CliError) throw err;
    throw new CliError(6, 'io error');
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
    throw new CliError(6, 'io error');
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
      const n = fs.writeSync(fd, payloadBytes, offset, payloadBytes.length - offset);
      if (n <= 0) throw new CliError(6, 'io error');
      offset += n;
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
        // Ignore close failure during error cleanup.
      }
      fd = null;
    }
    unlinkIfOwned(stagePath, identity);
    if (err instanceof CliError) throw err;
    throw new CliError(6, 'io error');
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
    throw new CliError(6, 'io error');
  }
  if (
    after.isSymbolicLink() ||
    after.dev !== beforeStat.dev ||
    after.ino !== beforeStat.ino ||
    after.size !== BigInt(byteLen) ||
    after.mtimeNs !== beforeStat.mtimeNs
  ) {
    throw new CliError(3, 'conflict');
  }
}

function handleReadOperation(dir, project, expectedUid) {
  if (!HEX_32_RE.test(project)) {
    throw new CliError(2, 'invalid');
  }
  assertPrivateDirectory(dir, expectedUid);
  const storePath = path.posix.join(dir, `observations-${project}.json`);

  assertNoWriterArtifacts(storePath);
  const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
  const { value, numberMeta } = parseStrictJson(bytes, MAX_STORE_BYTES);
  const store = validateStoreDocument(value, numberMeta, project);
  verifyUnchangedAfterRead(storePath, stat, bytes.length);

  return { status: 'ok', digest, store };
}

function commitStoreMutation({ dir, project, expected, expectedUid, mutate }) {
  assertPrivateDirectory(dir, expectedUid);
  const storePath = path.posix.join(dir, `observations-${project}.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;

  assertNoWriterArtifacts(storePath);

  if (expected === 'absent') {
    try {
      fs.lstatSync(storePath, { bigint: true });
      throw new CliError(3, 'conflict');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
        throw new CliError(6, 'io error');
      }
    }
  } else {
    try {
      const preLst = fs.lstatSync(storePath, { bigint: true });
      if (typeof preLst.uid !== 'bigint' || typeof preLst.mode !== 'bigint') {
        throw new CliError(4, 'private store unsupported');
      }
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
      throw new CliError(6, 'io error');
    }
  }

  let lockIdentity = acquireExclusiveLock(lockPath, expectedUid);
  let stageIdentity = null;
  let ambiguous = false;

  try {
    try {
      fs.lstatSync(stagePath, { bigint: true });
      throw new CliError(3, 'conflict');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
        throw new CliError(6, 'io error');
      }
    }

    let beforeState = null;
    let currentStore;
    if (expected === 'absent') {
      try {
        fs.lstatSync(storePath, { bigint: true });
        throw new CliError(3, 'conflict');
      } catch (err) {
        if (err instanceof CliError) throw err;
        if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
          throw new CliError(6, 'io error');
        }
      }
      currentStore = { version: 1, project, observations: [] };
    } else {
      beforeState = readCommittedStoreBytes(storePath, expectedUid);
      const parsedStore = parseStrictJson(beforeState.bytes, MAX_STORE_BYTES);
      currentStore = validateStoreDocument(parsedStore.value, parsedStore.numberMeta, project);
      if (beforeState.digest !== expected) {
        throw new CliError(3, 'conflict');
      }
    }

    const nextObservations = mutate(currentStore);
    const nextStore = {
      version: 1,
      project,
      observations: nextObservations,
    };
    const payloadBytes = Buffer.from(`${JSON.stringify(nextStore)}\n`, 'utf8');
    if (payloadBytes.length > MAX_STORE_BYTES) {
      throw new CliError(2, 'invalid');
    }
    const reParsed = parseStrictJson(payloadBytes, MAX_STORE_BYTES);
    const reValidated = validateStoreDocument(reParsed.value, reParsed.numberMeta, project);

    stageIdentity = writeExclusiveStage(stagePath, payloadBytes, expectedUid);

    let lockNow;
    let stageNow;
    try {
      lockNow = fs.lstatSync(lockPath, { bigint: true });
      stageNow = fs.lstatSync(stagePath, { bigint: true });
    } catch {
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

    if (beforeState === null) {
      try {
        fs.lstatSync(storePath, { bigint: true });
        throw new CliError(3, 'conflict');
      } catch (err) {
        if (err instanceof CliError) throw err;
        if (!(err && typeof err === 'object' && err.code === 'ENOENT')) {
          throw new CliError(6, 'io error');
        }
      }
    } else {
      let targetNow;
      try {
        targetNow = fs.lstatSync(storePath, { bigint: true });
      } catch {
        throw new CliError(3, 'conflict');
      }
      if (
        targetNow.isSymbolicLink() ||
        targetNow.dev !== beforeState.stat.dev ||
        targetNow.ino !== beforeState.stat.ino ||
        targetNow.size !== BigInt(beforeState.bytes.length) ||
        targetNow.mtimeNs !== beforeState.stat.mtimeNs
      ) {
        throw new CliError(3, 'conflict');
      }
    }

    ambiguous = true;
    try {
      fs.renameSync(stagePath, storePath);
    } catch {
      throw new CliError(6, 'io error');
    }
    stageIdentity = null;
    fsyncDirectory(dir);

    try {
      const lockAfter = fs.lstatSync(lockPath, { bigint: true });
      if (!sameIdentity(lockAfter, lockIdentity)) {
        lockIdentity = null;
        throw new CliError(6, 'io error');
      }
      fs.unlinkSync(lockPath);
      lockIdentity = null;
      ambiguous = false;
    } catch (err) {
      if (err instanceof CliError) throw err;
      throw new CliError(6, 'io error');
    }

    return {
      status: 'ok',
      digest: sha256Hex(payloadBytes),
      count: reValidated.observations.length,
    };
  } catch (err) {
    if (!ambiguous) {
      unlinkIfOwned(stagePath, stageIdentity);
      unlinkIfOwned(lockPath, lockIdentity);
    }
    throw err;
  }
}

function handleRecord(dir, project, expected, confirmToken, expectedUid) {
  if (
    !HEX_32_RE.test(project) ||
    (expected !== 'absent' && !HEX_64_RE.test(expected)) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  const rawStdin = readStdinBounded(MAX_INPUT_BYTES);
  const parsedObs = parseStrictJson(rawStdin, MAX_INPUT_BYTES);
  const obs = validateObservation(parsedObs.value, parsedObs.numberMeta);

  return commitStoreMutation({
    dir,
    project,
    expected,
    expectedUid,
    mutate: (store) => [...store.observations, obs],
  });
}

function handleDelete(dir, project, expected, targetId, confirmToken, expectedUid) {
  if (
    !HEX_32_RE.test(project) ||
    !HEX_64_RE.test(expected) ||
    !HEX_32_RE.test(targetId) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  return commitStoreMutation({
    dir,
    project,
    expected,
    expectedUid,
    mutate: (store) => {
      const idx = store.observations.findIndex((o) => o.id === targetId);
      if (idx === -1) {
        throw new CliError(2, 'invalid');
      }
      const next = store.observations.slice();
      next.splice(idx, 1);
      return next;
    },
  });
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
  process.exitCode = 6;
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

  if (operation === 'record') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleRecord(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'inspect' || operation === 'export') {
    if (argv.length !== 3) {
      throw new CliError(2, 'invalid');
    }
    const result = handleReadOperation(argv[1], argv[2], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'delete') {
    if (argv.length !== 6) {
      throw new CliError(2, 'invalid');
    }
    const result = handleDelete(argv[1], argv[2], argv[3], argv[4], argv[5], expectedUid);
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
    process.exitCode = 6;
    writeStderrSafe('io error\n');
  }
}
