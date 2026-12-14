#!/usr/bin/env node
// Record, inspect, export, delete, qualify, advise, select, qualify-team, and select-team on authorized local model outcomes (schema v1).
// Usage:
//   node observations.mjs record <dir> <project> <expected> confirm < observation.json
//   node observations.mjs inspect <dir> <project>
//   node observations.mjs export <dir> <project>
//   node observations.mjs delete <dir> <project> <expected> <id> confirm
//   node observations.mjs qualify <dir> <project> <expected> confirm < query.json
//   node observations.mjs advise <dir> <project> <expected> confirm < advise.json
//   node observations.mjs select <dir> <project> <expected> confirm < select.json
//   node observations.mjs qualify-team <dir> <project> <expected> confirm < query.json
//   node observations.mjs select-team <dir> <project> <expected> confirm < select.json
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
const QUALIFY_QUERY_KEYS = [
  'version',
  'source',
  'task',
  'skill',
  'difficulty',
  'profile',
  'baseline',
  'candidate',
];
const QUALIFY_TEAM_QUERY_KEYS = [
  'version',
  'source',
  'task',
  'skill',
  'difficulty',
  'profile',
  'attribution',
  'baseline',
  'candidate',
];
const ALLOWED_TEAM_PAIRINGS = [
  ['developer', 'reviewer'],
  ['planner', 'developer'],
  ['developer', 'designer'],
];
const TEAM_REVIEW_ROLES = new Set(['reviewer', 'specialist']);
const ADVISE_ENVELOPE_KEYS = ['version', 'query', 'policy'];
const ADVISE_POLICY_KEYS = ['choice', 'baseline', 'candidate'];
const ADVISE_SIDE_KEYS = [
  'rules',
  'limits',
  'permitted',
  'available',
  'quality',
  'expensive',
  'approved',
];
const ADVISE_CHOICES = new Set(['curated', 'named', 'tier']);
const ADVISE_GATE_FIELDS = ['rules', 'limits', 'permitted', 'available', 'quality'];
const SELECT_ENVELOPE_KEYS = ['version', 'query', 'policy', 'optIn', 'preference', 'budget'];
const SELECT_PREFERENCES = new Set(['Balanced', 'Quality', 'Speed', 'Economy']);
const SELECT_BUDGET_KEYS = ['baseline', 'candidate'];
const SELECT_BUDGET_STATES = new Set(['off', 'FIT', 'WAIT', 'PAUSE', 'unknown']);
const SELECT_BUDGET_PASS = new Set(['off', 'FIT']);
const MAX_FRESH_AGE_DAYS = 90;

const HOLD_EXPLANATIONS = {
  critical_failed:
    'At least one fresh in-scope observation recorded critical: false (failed required critical detection).',
  critical_unverified:
    'At least one fresh in-scope observation recorded critical: null (unverified required critical detection).',
  incomplete_coverage:
    'At least one in-scope assignment had an unmatched fresh trial or blocked fresh outcome; affected assignments were excluded.',
  mandatory_failed:
    'At least one fresh in-scope observation recorded mandatory: false (failed mandatory compliance).',
  mandatory_unverified:
    'At least one fresh in-scope observation recorded mandatory: null (unverified mandatory compliance).',
};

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

function currentUtcDay() {
  return new Date().toISOString().slice(0, 10);
}

function utcDayToEpochDay(dayStr) {
  const m = DATE_YYYY_MM_DD_RE.exec(dayStr);
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

function validateUtcDayNotFuture(val, todayUtc = currentUtcDay()) {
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
  if (val > todayUtc) {
    throw new CliError(2, 'invalid');
  }
}

function validateTeamMember(member) {
  if (!isPlainObject(member)) throw new CliError(2, 'invalid');
  assertExactKeys(member, MEMBER_KEYS);
  if (typeof member.vendor !== 'string' || !VENDORS.has(member.vendor)) throw new CliError(2, 'invalid');
  assertHex32(member.model);
  assertHex32(member.version);
  if (typeof member.effort !== 'string' || !EFFORTS.has(member.effort)) throw new CliError(2, 'invalid');
  if (typeof member.role !== 'string' || !ROLES.has(member.role)) throw new CliError(2, 'invalid');
  return member;
}

function memberKey(member) {
  return `${member.vendor}:${member.model}:${member.version}:${member.effort}:${member.role}`;
}

function teamConfigKey(team) {
  return JSON.stringify(team.map((m) => memberKey(m)));
}

function sortedTeamConfigKey(team) {
  return JSON.stringify(team.map((m) => memberKey(m)).sort());
}

function isAllowedTeamRoleSequence(roles) {
  if (roles.length < 2 || roles.length > 6) return false;
  if (
    roles.length === 2 &&
    ALLOWED_TEAM_PAIRINGS.some(([r0, r1]) => roles[0] === r0 && roles[1] === r1)
  ) {
    return true;
  }
  return roles.every((r) => TEAM_REVIEW_ROLES.has(r));
}

function validateObservation(obs, numberMeta, todayUtc = currentUtcDay()) {
  if (!isPlainObject(obs)) throw new CliError(2, 'invalid');
  assertExactKeys(obs, OBSERVATION_KEYS);

  assertHex32(obs.id);
  if (typeof obs.source !== 'string' || !SOURCES.has(obs.source)) throw new CliError(2, 'invalid');
  validateUtcDayNotFuture(obs.day, todayUtc);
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
    validateTeamMember(member);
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

function validateStoreDocument(doc, numberMeta, expectedProject, todayUtc = currentUtcDay()) {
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
    validateObservation(obs, numberMeta, todayUtc);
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

function validateQualifyQuery(q, numberMeta) {
  if (!isPlainObject(q)) throw new CliError(2, 'invalid');
  assertExactKeys(q, QUALIFY_QUERY_KEYS);

  const version = assertCanonicalInteger(q, 'version', numberMeta);
  if (version !== 1) throw new CliError(2, 'invalid');
  if (typeof q.source !== 'string' || !SOURCES.has(q.source)) throw new CliError(2, 'invalid');
  if (typeof q.task !== 'string' || !TASKS.has(q.task)) throw new CliError(2, 'invalid');
  assertHex32(q.skill);
  if (typeof q.difficulty !== 'string' || !DIFFICULTIES.has(q.difficulty)) throw new CliError(2, 'invalid');
  if (typeof q.profile !== 'string' || !PROFILES.has(q.profile)) throw new CliError(2, 'invalid');

  if (!Array.isArray(q.baseline) || q.baseline.length !== 1) throw new CliError(2, 'invalid');
  if (!Array.isArray(q.candidate) || q.candidate.length !== 1) throw new CliError(2, 'invalid');
  const b = validateTeamMember(q.baseline[0]);
  const c = validateTeamMember(q.candidate[0]);
  if (b.role !== c.role) throw new CliError(2, 'invalid');
  if (memberKey(b) === memberKey(c)) throw new CliError(2, 'invalid');

  return {
    version: 1,
    source: q.source,
    task: q.task,
    skill: q.skill,
    difficulty: q.difficulty,
    profile: q.profile,
    baseline: [{ ...b }],
    candidate: [{ ...c }],
  };
}

function validateQualifyTeamQuery(q, numberMeta) {
  if (!isPlainObject(q)) throw new CliError(2, 'invalid');
  assertExactKeys(q, QUALIFY_TEAM_QUERY_KEYS);

  const version = assertCanonicalInteger(q, 'version', numberMeta);
  if (version !== 1) throw new CliError(2, 'invalid');
  if (typeof q.source !== 'string' || !SOURCES.has(q.source)) throw new CliError(2, 'invalid');
  if (typeof q.task !== 'string' || !TASKS.has(q.task)) throw new CliError(2, 'invalid');
  assertHex32(q.skill);
  if (typeof q.difficulty !== 'string' || !DIFFICULTIES.has(q.difficulty)) throw new CliError(2, 'invalid');
  if (typeof q.profile !== 'string' || !PROFILES.has(q.profile)) throw new CliError(2, 'invalid');
  if (q.attribution !== 'team') throw new CliError(2, 'invalid');

  if (!Array.isArray(q.baseline) || !Array.isArray(q.candidate)) throw new CliError(2, 'invalid');
  if (q.baseline.length < 2 || q.baseline.length > 6 || q.baseline.length !== q.candidate.length) {
    throw new CliError(2, 'invalid');
  }

  const baseline = q.baseline.map((m) => ({ ...validateTeamMember(m) }));
  const candidate = q.candidate.map((m) => ({ ...validateTeamMember(m) }));
  const baseRoles = baseline.map((m) => m.role);
  const candRoles = candidate.map((m) => m.role);

  if (!baseRoles.every((r, idx) => r === candRoles[idx])) {
    throw new CliError(2, 'invalid');
  }
  if (!isAllowedTeamRoleSequence(baseRoles)) {
    throw new CliError(2, 'invalid');
  }
  if (teamConfigKey(baseline) === teamConfigKey(candidate)) {
    throw new CliError(2, 'invalid');
  }
  if (baseRoles.every((r) => TEAM_REVIEW_ROLES.has(r))) {
    const specialistsIdentical = baseRoles.every(
      (r, idx) => r !== 'specialist' || memberKey(baseline[idx]) === memberKey(candidate[idx]),
    );
    if (specialistsIdentical) {
      const baseReviewers = baseline.filter((_, idx) => baseRoles[idx] === 'reviewer');
      const candReviewers = candidate.filter((_, idx) => baseRoles[idx] === 'reviewer');
      if (sortedTeamConfigKey(baseReviewers) === sortedTeamConfigKey(candReviewers)) {
        throw new CliError(2, 'invalid');
      }
    }
  }

  return {
    version: 1,
    source: q.source,
    task: q.task,
    skill: q.skill,
    difficulty: q.difficulty,
    profile: q.profile,
    attribution: 'team',
    baseline,
    candidate,
  };
}

function classifyBand(count) {
  if (count < 10) {
    return {
      name: 'curated',
      minCount: 0,
      maxCount: 9,
      explanation: 'Fewer than 10 independent matched fresh assignments; curated defaults apply only.',
    };
  }
  if (count < 30) {
    return {
      name: 'advisory',
      minCount: 10,
      maxCount: 29,
      explanation: '10 to 29 independent matched fresh assignments; advisory evidence only, not qualified for empirical selection.',
    };
  }
  if (count < 100) {
    return {
      name: 'qualified',
      minCount: 30,
      maxCount: 99,
      explanation: '30 to 99 independent matched fresh assignments; meets provisional count band subject to holds, freshness, and directional checks, with no model selected.',
    };
  }
  return {
    name: 'fine',
    minCount: 100,
    maxCount: null,
    explanation: '100 or more independent matched fresh assignments; meets provisional count band for finer analysis subject to holds, freshness, and directional checks, with no model selected.',
  };
}

function recordFreshComplianceHolds(obs, holdCodes) {
  if (obs.mandatory === null) holdCodes.add('mandatory_unverified');
  else if (obs.mandatory === false) holdCodes.add('mandatory_failed');
  if (obs.critical === null) holdCodes.add('critical_unverified');
  else if (obs.critical === false) holdCodes.add('critical_failed');
}

const METRICS_METHODOLOGY =
  'Provisional reproducible filters only, not statistical confidence. Evidence-only descriptive summary; no model is recommended or selected.';

function gcdBigInt(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function makeRat(num, den = 1n) {
  if (den === 0n) throw new RangeError('zero denominator');
  const sign = den < 0n ? -1n : 1n;
  const n = num * sign;
  const d = den * sign;
  const g = gcdBigInt(n, d);
  return { num: n / g, den: d / g };
}

function ratToJson(r) {
  return { numerator: r.num.toString(), denominator: r.den.toString() };
}

function jsonToRat(r) {
  return { num: BigInt(r.numerator), den: BigInt(r.denominator) };
}

function ratCmp(a, b) {
  const lhs = a.num * b.den;
  const rhs = b.num * a.den;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function ratAvg(a, b) {
  return makeRat(a.num * b.den + b.num * a.den, 2n * a.den * b.den);
}

function medianRational(rats) {
  const sorted = rats.slice().sort(ratCmp);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return ratAvg(sorted[mid - 1], sorted[mid]);
}

function finalizeSignal({ aggLeader, meetsAggregate, wins, losses, reversalAssignments, holds, count }) {
  const reasons = [];
  const nonTied = wins + losses;
  const leaderWins = aggLeader === 'candidate' ? wins : aggLeader === 'baseline' ? losses : 0;
  const oppositeWins = aggLeader === 'candidate' ? losses : aggLeader === 'baseline' ? wins : 0;
  const meetsSupport =
    aggLeader !== 'none' &&
    leaderWins >= 5 &&
    nonTied > 0 &&
    3n * BigInt(leaderWins) >= 2n * BigInt(nonTied);

  if (!meetsAggregate) {
    reasons.push('below_meaningful_threshold');
  }
  if (aggLeader !== 'none' && oppositeWins > leaderWins) {
    reasons.push('conflicting_direction');
  }
  if (!meetsSupport) {
    reasons.push('insufficient_support');
  }
  if (reversalAssignments > 0) {
    reasons.push('trial_direction_reversal');
  }
  if (holds.length > 0) {
    reasons.push('hold_active');
  }
  if (count < 10) {
    reasons.push('curated_band');
  }

  if (reasons.length === 0 && aggLeader !== 'none') {
    return { status: 'directional', signal: aggLeader, reasons: ['provisional_filter_met'] };
  }
  return { status: 'no_signal', signal: 'none', reasons };
}

function isFailedOrRejected(obs) {
  return obs.outcome === 'failed' || obs.outcome === 'rejected';
}

function isCorrected(obs) {
  return obs.corrections > 0;
}

function isUnacceptable(obs) {
  return isFailedOrRejected(obs) || isCorrected(obs);
}

function computeQualityMetric(eligibleAssignments, holds, count) {
  if (count === 0) {
    const reasons = ['no_eligible_assignments', 'curated_band'];
    if (holds.length > 0) reasons.push('hold_active');
    return {
      status: 'inconclusive',
      baseline: {
        unacceptableRate: null,
        unacceptableAssignments: 0,
        failedOrRejectedAssignments: 0,
        correctedAssignments: 0,
        failedOrRejectedTrials: 0,
        correctedTrials: 0,
      },
      candidate: {
        unacceptableRate: null,
        unacceptableAssignments: 0,
        failedOrRejectedAssignments: 0,
        correctedAssignments: 0,
        failedOrRejectedTrials: 0,
        correctedTrials: 0,
      },
      absoluteDifferencePoints: null,
      wins: 0,
      ties: 0,
      losses: 0,
      signal: 'none',
      reasons,
      variation: {
        multiTrialAssignments: 0,
        reversalAssignments: 0,
        baselineInconsistentAssignments: 0,
        candidateInconsistentAssignments: 0,
      },
    };
  }

  let baseUnaccAssign = 0;
  let baseFailAssign = 0;
  let baseCorrAssign = 0;
  let baseFailTrials = 0;
  let baseCorrTrials = 0;

  let candUnaccAssign = 0;
  let candFailAssign = 0;
  let candCorrAssign = 0;
  let candFailTrials = 0;
  let candCorrTrials = 0;

  let wins = 0;
  let ties = 0;
  let losses = 0;
  let multiTrialAssignments = 0;
  let reversalAssignments = 0;
  let baselineInconsistentAssignments = 0;
  let candidateInconsistentAssignments = 0;

  for (const entry of eligibleAssignments) {
    if (entry.trials.length > 1) multiTrialAssignments += 1;

    let bAnyUnacc = false;
    let bAnyAcc = false;
    let bAnyFail = false;
    let bAnyCorr = false;

    let cAnyUnacc = false;
    let cAnyAcc = false;
    let cAnyFail = false;
    let cAnyCorr = false;

    let trialCandBetter = false;
    let trialBaseBetter = false;

    for (const t of entry.trials) {
      const bf = isFailedOrRejected(t.baseline);
      const bc = isCorrected(t.baseline);
      const bu = bf || bc;
      if (bf) {
        bAnyFail = true;
        baseFailTrials += 1;
      }
      if (bc) {
        bAnyCorr = true;
        baseCorrTrials += 1;
      }
      if (bu) bAnyUnacc = true;
      else bAnyAcc = true;

      const cf = isFailedOrRejected(t.candidate);
      const cc = isCorrected(t.candidate);
      const cu = cf || cc;
      if (cf) {
        cAnyFail = true;
        candFailTrials += 1;
      }
      if (cc) {
        cAnyCorr = true;
        candCorrTrials += 1;
      }
      if (cu) cAnyUnacc = true;
      else cAnyAcc = true;

      if (!cu && bu) trialCandBetter = true;
      else if (!bu && cu) trialBaseBetter = true;
    }

    if (bAnyUnacc) baseUnaccAssign += 1;
    if (bAnyFail) baseFailAssign += 1;
    if (bAnyCorr) baseCorrAssign += 1;
    if (bAnyUnacc && bAnyAcc) baselineInconsistentAssignments += 1;

    if (cAnyUnacc) candUnaccAssign += 1;
    if (cAnyFail) candFailAssign += 1;
    if (cAnyCorr) candCorrAssign += 1;
    if (cAnyUnacc && cAnyAcc) candidateInconsistentAssignments += 1;

    if (trialCandBetter && trialBaseBetter) reversalAssignments += 1;

    if (!cAnyUnacc && bAnyUnacc) wins += 1;
    else if (!bAnyUnacc && cAnyUnacc) losses += 1;
    else ties += 1;
  }

  const nBig = BigInt(count);
  const bBig = BigInt(baseUnaccAssign);
  const cBig = BigInt(candUnaccAssign);
  const diffBig = bBig >= cBig ? bBig - cBig : cBig - bBig;
  const aggLeader = cBig < bBig ? 'candidate' : bBig < cBig ? 'baseline' : 'none';
  const meetsAggregate = aggLeader !== 'none' && 20n * diffBig >= nBig;

  const decision = finalizeSignal({
    aggLeader,
    meetsAggregate,
    wins,
    losses,
    reversalAssignments,
    holds,
    count,
  });

  return {
    status: decision.status,
    baseline: {
      unacceptableRate: ratToJson(makeRat(bBig, nBig)),
      unacceptableAssignments: baseUnaccAssign,
      failedOrRejectedAssignments: baseFailAssign,
      correctedAssignments: baseCorrAssign,
      failedOrRejectedTrials: baseFailTrials,
      correctedTrials: baseCorrTrials,
    },
    candidate: {
      unacceptableRate: ratToJson(makeRat(cBig, nBig)),
      unacceptableAssignments: candUnaccAssign,
      failedOrRejectedAssignments: candFailAssign,
      correctedAssignments: candCorrAssign,
      failedOrRejectedTrials: candFailTrials,
      correctedTrials: candCorrTrials,
    },
    absoluteDifferencePoints: ratToJson(makeRat(100n * diffBig, nBig)),
    wins,
    ties,
    losses,
    signal: decision.signal,
    reasons: decision.reasons,
    variation: {
      multiTrialAssignments,
      reversalAssignments,
      baselineInconsistentAssignments,
      candidateInconsistentAssignments,
    },
  };
}

function computeScalarMedianMetric(
  eligibleAssignments,
  holds,
  count,
  { readValue, valueKey, extraFields, requireCommonUnit },
) {
  const emptyResult = (reasonList, unitValue = extraFields.unit ?? null) => ({
    status: 'inconclusive',
    ...extraFields,
    unit: unitValue,
    baseline: { [valueKey]: null },
    candidate: { [valueKey]: null },
    relativeDifferencePercent: null,
    wins: 0,
    ties: 0,
    losses: 0,
    signal: 'none',
    reasons: reasonList,
    variation: {
      multiTrialAssignments: 0,
      reversalAssignments: 0,
      baselineMaxTrialSpread: null,
      candidateMaxTrialSpread: null,
      baselineAssignmentRange: null,
      candidateAssignmentRange: null,
    },
  });

  if (count === 0) {
    const reasons = ['no_eligible_assignments', 'curated_band'];
    if (holds.length > 0) reasons.push('hold_active');
    return emptyResult(reasons, requireCommonUnit ? null : extraFields.unit);
  }

  let missingMeasure = false;
  const observedUnits = new Set();

  for (const entry of eligibleAssignments) {
    for (const t of entry.trials) {
      const bv = readValue(t.baseline);
      const cv = readValue(t.candidate);
      if (bv === null || cv === null) {
        missingMeasure = true;
      }
      if (requireCommonUnit) {
        observedUnits.add(t.baseline.unit);
        observedUnits.add(t.candidate.unit);
      }
    }
  }

  if (missingMeasure) {
    const reasons = ['missing_measure'];
    if (holds.length > 0) reasons.push('hold_active');
    if (count < 10) reasons.push('curated_band');
    return emptyResult(reasons, requireCommonUnit ? null : extraFields.unit);
  }

  let resolvedUnit = extraFields.unit ?? null;
  if (requireCommonUnit) {
    if (observedUnits.size !== 1 || observedUnits.has(null)) {
      const reasons = [observedUnits.has(null) ? 'missing_measure' : 'mixed_units'];
      if (holds.length > 0) reasons.push('hold_active');
      if (count < 10) reasons.push('curated_band');
      return emptyResult(reasons, null);
    }
    resolvedUnit = [...observedUnits][0];
  }

  const baseAssignMeds = [];
  const candAssignMeds = [];
  let wins = 0;
  let ties = 0;
  let losses = 0;
  let multiTrialAssignments = 0;
  let reversalAssignments = 0;
  let baseMaxSpread = 0n;
  let candMaxSpread = 0n;

  for (const entry of eligibleAssignments) {
    if (entry.trials.length > 1) multiTrialAssignments += 1;

    const bVals = [];
    const cVals = [];
    let bMin = null;
    let bMax = null;
    let cMin = null;
    let cMax = null;
    let trialCandBetter = false;
    let trialBaseBetter = false;

    for (const t of entry.trials) {
      const bv = BigInt(readValue(t.baseline));
      const cv = BigInt(readValue(t.candidate));
      bVals.push(makeRat(bv, 1n));
      cVals.push(makeRat(cv, 1n));
      if (bMin === null || bv < bMin) bMin = bv;
      if (bMax === null || bv > bMax) bMax = bv;
      if (cMin === null || cv < cMin) cMin = cv;
      if (cMax === null || cv > cMax) cMax = cv;
      if (cv < bv) trialCandBetter = true;
      else if (bv < cv) trialBaseBetter = true;
    }

    const bSpread = bMax - bMin;
    const cSpread = cMax - cMin;
    if (bSpread > baseMaxSpread) baseMaxSpread = bSpread;
    if (cSpread > candMaxSpread) candMaxSpread = cSpread;
    if (trialCandBetter && trialBaseBetter) reversalAssignments += 1;

    const bMed = medianRational(bVals);
    const cMed = medianRational(cVals);
    baseAssignMeds.push(bMed);
    candAssignMeds.push(cMed);

    const cmp = ratCmp(cMed, bMed);
    if (cmp < 0) wins += 1;
    else if (cmp > 0) losses += 1;
    else ties += 1;
  }

  const baseSorted = baseAssignMeds.slice().sort(ratCmp);
  const candSorted = candAssignMeds.slice().sort(ratCmp);
  const baseOverall = medianRational(baseSorted);
  const candOverall = medianRational(candSorted);

  const variation = {
    multiTrialAssignments,
    reversalAssignments,
    baselineMaxTrialSpread: Number(baseMaxSpread),
    candidateMaxTrialSpread: Number(candMaxSpread),
    baselineAssignmentRange: {
      min: ratToJson(baseSorted[0]),
      max: ratToJson(baseSorted[baseSorted.length - 1]),
    },
    candidateAssignmentRange: {
      min: ratToJson(candSorted[0]),
      max: ratToJson(candSorted[candSorted.length - 1]),
    },
  };

  const cmpOverall = ratCmp(candOverall, baseOverall);
  const larger = cmpOverall <= 0 ? baseOverall : candOverall;
  const smaller = cmpOverall <= 0 ? candOverall : baseOverall;

  if (larger.num === 0n) {
    const reasons = ['zero_denominator'];
    if (reversalAssignments > 0) reasons.push('trial_direction_reversal');
    if (holds.length > 0) reasons.push('hold_active');
    if (count < 10) reasons.push('curated_band');
    return {
      status: 'inconclusive',
      ...extraFields,
      unit: resolvedUnit,
      baseline: { [valueKey]: ratToJson(baseOverall) },
      candidate: { [valueKey]: ratToJson(candOverall) },
      relativeDifferencePercent: null,
      wins,
      ties,
      losses,
      signal: 'none',
      reasons,
      variation,
    };
  }

  const diff = makeRat(larger.num * smaller.den - smaller.num * larger.den, larger.den * smaller.den);
  const relPct = makeRat(100n * diff.num * larger.den, diff.den * larger.num);
  const aggLeader = cmpOverall < 0 ? 'candidate' : cmpOverall > 0 ? 'baseline' : 'none';
  const meetsAggregate = aggLeader !== 'none' && 20n * diff.num * larger.den >= diff.den * larger.num;

  const decision = finalizeSignal({
    aggLeader,
    meetsAggregate,
    wins,
    losses,
    reversalAssignments,
    holds,
    count,
  });

  return {
    status: decision.status,
    ...extraFields,
    unit: resolvedUnit,
    baseline: { [valueKey]: ratToJson(baseOverall) },
    candidate: { [valueKey]: ratToJson(candOverall) },
    relativeDifferencePercent: ratToJson(relPct),
    wins,
    ties,
    losses,
    signal: decision.signal,
    reasons: decision.reasons,
    variation,
  };
}

function readActualCostMicros(obs) {
  return obs.costMicros;
}

function computeQualifyMetrics(eligibleAssignments, holds, count) {
  return {
    methodology: METRICS_METHODOLOGY,
    quality: computeQualityMetric(eligibleAssignments, holds, count),
    speed: computeScalarMedianMetric(eligibleAssignments, holds, count, {
      readValue: (obs) => obs.durationMs,
      valueKey: 'medianMs',
      extraFields: { unit: 'ms' },
      requireCommonUnit: false,
    }),
    economy: computeScalarMedianMetric(eligibleAssignments, holds, count, {
      readValue: readActualCostMicros,
      valueKey: 'medianCostMicros',
      extraFields: { basis: 'actual_cost_micros', unit: null },
      requireCommonUnit: true,
    }),
  };
}

function qualifyStoreDetailed(dir, project, expected, query, expectedUid, { isTeam = false } = {}) {
  const asOfStart = currentUtcDay();
  assertPrivateDirectory(dir, expectedUid);
  const storePath = path.posix.join(dir, `observations-${project}.json`);

  assertNoWriterArtifacts(storePath);
  const { bytes, stat, digest } = readCommittedStoreBytes(storePath, expectedUid);
  const { value, numberMeta } = parseStrictJson(bytes, MAX_STORE_BYTES);
  const store = validateStoreDocument(value, numberMeta, project, asOfStart);
  verifyUnchangedAfterRead(storePath, stat, bytes.length);

  if (digest !== expected) {
    throw new CliError(3, 'conflict');
  }

  const baseMember = isTeam ? null : query.baseline[0];
  const candMember = isTeam ? null : query.candidate[0];
  const baseKey = isTeam ? teamConfigKey(query.baseline) : memberKey(baseMember);
  const candKey = isTeam ? teamConfigKey(query.candidate) : memberKey(candMember);
  const asOfEpoch = utcDayToEpochDay(asOfStart);

  const exclusions = {
    total: 0,
    source: 0,
    context: 0,
    skillRevision: 0,
    team: 0,
    role: 0,
    modelVersion: 0,
    effort: 0,
    stale: 0,
    unmatched: 0,
    blocked: 0,
    incompleteAssignment: 0,
  };
  const addExclusion = (reason, n = 1) => {
    exclusions[reason] += n;
    exclusions.total += n;
  };

  // Group in-scope exact configuration observations by assignment -> trial before applying freshness.
  const assignments = new Map();

  for (const obs of store.observations) {
    if (obs.source !== query.source) {
      addExclusion('source');
      continue;
    }
    if (
      obs.task !== query.task ||
      obs.difficulty !== query.difficulty ||
      obs.profile !== query.profile
    ) {
      addExclusion('context');
      continue;
    }
    if (obs.skill !== query.skill) {
      addExclusion('skillRevision');
      continue;
    }

    let side = null;
    if (isTeam) {
      if (obs.team.length !== query.baseline.length) {
        addExclusion('team');
        continue;
      }
      const tk = teamConfigKey(obs.team);
      if (tk === baseKey) {
        side = 'baseline';
      } else if (tk === candKey) {
        side = 'candidate';
      } else {
        const sides = [query.baseline, query.candidate];
        const roleMatches = sides.filter((cfg) =>
          cfg.every((slot, idx) => obs.team[idx].role === slot.role),
        );
        if (roleMatches.length === 0) {
          addExclusion('role');
        } else {
          const vmMatches = roleMatches.filter((cfg) =>
            cfg.every((slot, idx) => obs.team[idx].vendor === slot.vendor && obs.team[idx].model === slot.model),
          );
          if (vmMatches.length === 0) {
            addExclusion('team');
          } else {
            const verMatches = vmMatches.filter((cfg) =>
              cfg.every((slot, idx) => obs.team[idx].version === slot.version),
            );
            if (verMatches.length === 0) {
              addExclusion('modelVersion');
            } else {
              addExclusion('effort');
            }
          }
        }
        continue;
      }
    } else {
      if (obs.team.length !== 1) {
        addExclusion('team');
        continue;
      }

      const m = obs.team[0];
      const mk = memberKey(m);
      if (mk === baseKey) {
        side = 'baseline';
      } else if (mk === candKey) {
        side = 'candidate';
      } else {
        if (m.role !== baseMember.role) {
          addExclusion('role');
        } else {
          const matchesVendorModel =
            (m.vendor === baseMember.vendor && m.model === baseMember.model) ||
            (m.vendor === candMember.vendor && m.model === candMember.model);
          if (!matchesVendorModel) {
            addExclusion('team');
          } else {
            const matchesVersion =
              (m.vendor === baseMember.vendor && m.model === baseMember.model && m.version === baseMember.version) ||
              (m.vendor === candMember.vendor && m.model === candMember.model && m.version === candMember.version);
            if (!matchesVersion) {
              addExclusion('modelVersion');
            } else {
              addExclusion('effort');
            }
          }
        }
        continue;
      }
    }

    let trialsMap = assignments.get(obs.assignment);
    if (!trialsMap) {
      trialsMap = new Map();
      assignments.set(obs.assignment, trialsMap);
    }
    let pair = trialsMap.get(obs.trial);
    if (!pair) {
      pair = { baseline: null, candidate: null };
      trialsMap.set(obs.trial, pair);
    }
    pair[side] = obs;
  }

  const holdCodes = new Set();
  const sideCompliance = {
    baselineMandatoryFailed: false,
    baselineCriticalFailed: false,
    candidateMandatoryFailed: false,
    candidateCriticalFailed: false,
  };
  const eligibleAssignments = [];

  const sortedAssignmentIds = [...assignments.keys()].sort();
  for (const assignmentId of sortedAssignmentIds) {
    const trialsMap = assignments.get(assignmentId);
    const sortedTrialIds = [...trialsMap.keys()].sort();

    let assignmentIncomplete = false;
    const freshCompleteTrials = [];
    const freshBlockedTrials = [];
    const freshUnmatchedObs = [];

    for (const trialId of sortedTrialIds) {
      const { baseline, candidate } = trialsMap.get(trialId);
      if (baseline && candidate) {
        const bAge = asOfEpoch - utcDayToEpochDay(baseline.day);
        const cAge = asOfEpoch - utcDayToEpochDay(candidate.day);
        if (bAge > MAX_FRESH_AGE_DAYS || cAge > MAX_FRESH_AGE_DAYS) {
          // Exclude both sides of expired or split-age 90/91 pairs together as stale; carry no status forward.
          addExclusion('stale', 2);
          continue;
        }
        recordFreshComplianceHolds(baseline, holdCodes);
        if (baseline.mandatory === false) sideCompliance.baselineMandatoryFailed = true;
        if (baseline.critical === false) sideCompliance.baselineCriticalFailed = true;
        recordFreshComplianceHolds(candidate, holdCodes);
        if (candidate.mandatory === false) sideCompliance.candidateMandatoryFailed = true;
        if (candidate.critical === false) sideCompliance.candidateCriticalFailed = true;
        if (baseline.outcome === 'blocked' || candidate.outcome === 'blocked') {
          assignmentIncomplete = true;
          freshBlockedTrials.push({ trial: trialId, baseline, candidate });
        } else {
          freshCompleteTrials.push({ trial: trialId, baseline, candidate });
        }
      } else {
        const solo = baseline ?? candidate;
        const soloAge = asOfEpoch - utcDayToEpochDay(solo.day);
        if (soloAge > MAX_FRESH_AGE_DAYS) {
          addExclusion('stale', 1);
          continue;
        }
        recordFreshComplianceHolds(solo, holdCodes);
        if (baseline) {
          if (solo.mandatory === false) sideCompliance.baselineMandatoryFailed = true;
          if (solo.critical === false) sideCompliance.baselineCriticalFailed = true;
        } else {
          if (solo.mandatory === false) sideCompliance.candidateMandatoryFailed = true;
          if (solo.critical === false) sideCompliance.candidateCriticalFailed = true;
        }
        assignmentIncomplete = true;
        freshUnmatchedObs.push(solo);
      }
    }

    if (assignmentIncomplete) {
      holdCodes.add('incomplete_coverage');
      if (freshBlockedTrials.length > 0) {
        addExclusion('blocked', freshBlockedTrials.length * 2);
      }
      if (freshUnmatchedObs.length > 0) {
        for (const solo of freshUnmatchedObs) {
          addExclusion(solo.outcome === 'blocked' ? 'blocked' : 'unmatched', 1);
        }
      }
      if (freshCompleteTrials.length > 0) {
        addExclusion('incompleteAssignment', freshCompleteTrials.length * 2);
      }
      continue;
    }

    if (freshCompleteTrials.length > 0) {
      eligibleAssignments.push({
        assignment: assignmentId,
        trials: freshCompleteTrials,
      });
    }
  }

  const pairs = eligibleAssignments.map((entry) => ({
    assignment: entry.assignment,
    trials: entry.trials.map((t) => ({
      trial: t.trial,
      baselineId: t.baseline.id,
      candidateId: t.candidate.id,
    })),
  }));

  const count = pairs.length;
  const band = classifyBand(count);
  const holds = [...holdCodes].sort().map((code) => ({
    code,
    explanation: HOLD_EXPLANATIONS[code],
  }));
  const metrics = computeQualifyMetrics(eligibleAssignments, holds, count);

  verifyUnchangedAfterRead(storePath, stat, bytes.length);
  if (currentUtcDay() !== asOfStart) {
    throw new CliError(3, 'conflict');
  }

  const evidence = isTeam
    ? {
        version: 1,
        attribution: 'team',
        project,
        digest,
        asOf: asOfStart,
        query,
        count,
        band,
        exclusions,
        pairs,
        holds,
        metrics,
      }
    : {
        version: 1,
        project,
        digest,
        asOf: asOfStart,
        query,
        count,
        band,
        exclusions,
        pairs,
        holds,
        metrics,
      };

  return {
    evidence,
    sideCompliance,
  };
}

function qualifyStore(dir, project, expected, query, expectedUid) {
  return qualifyStoreDetailed(dir, project, expected, query, expectedUid).evidence;
}

function handleQualify(dir, project, expected, confirmToken, expectedUid) {
  if (
    !HEX_32_RE.test(project) ||
    !HEX_64_RE.test(expected) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  const rawStdin = readStdinBounded(MAX_INPUT_BYTES);
  const parsedQuery = parseStrictJson(rawStdin, MAX_INPUT_BYTES);
  const query = validateQualifyQuery(parsedQuery.value, parsedQuery.numberMeta);

  return qualifyStore(dir, project, expected, query, expectedUid);
}

function handleQualifyTeam(dir, project, expected, confirmToken, expectedUid) {
  validateCanonicalDirPath(dir);
  if (
    !HEX_32_RE.test(project) ||
    !HEX_64_RE.test(expected) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  const rawStdin = readStdinBounded(MAX_INPUT_BYTES);
  const parsedQuery = parseStrictJson(rawStdin, MAX_INPUT_BYTES);
  const query = validateQualifyTeamQuery(parsedQuery.value, parsedQuery.numberMeta);

  return qualifyStoreDetailed(dir, project, expected, query, expectedUid, { isTeam: true }).evidence;
}

function validateAdviseSide(side) {
  if (!isPlainObject(side)) throw new CliError(2, 'invalid');
  assertExactKeys(side, ADVISE_SIDE_KEYS);
  for (const key of ADVISE_SIDE_KEYS) {
    if (typeof side[key] !== 'boolean') {
      throw new CliError(2, 'invalid');
    }
  }
  return {
    rules: side.rules,
    limits: side.limits,
    permitted: side.permitted,
    available: side.available,
    quality: side.quality,
    expensive: side.expensive,
    approved: side.approved,
  };
}

function validateAdvisePolicy(policy) {
  if (!isPlainObject(policy)) throw new CliError(2, 'invalid');
  assertExactKeys(policy, ADVISE_POLICY_KEYS);
  if (typeof policy.choice !== 'string' || !ADVISE_CHOICES.has(policy.choice)) {
    throw new CliError(2, 'invalid');
  }
  return {
    choice: policy.choice,
    baseline: validateAdviseSide(policy.baseline),
    candidate: validateAdviseSide(policy.candidate),
  };
}

function validateAdviseEnvelope(envelope, numberMeta) {
  if (!isPlainObject(envelope)) throw new CliError(2, 'invalid');
  assertExactKeys(envelope, ADVISE_ENVELOPE_KEYS);
  const version = assertCanonicalInteger(envelope, 'version', numberMeta);
  if (version !== 1) throw new CliError(2, 'invalid');
  const query = validateQualifyQuery(envelope.query, numberMeta);
  const policy = validateAdvisePolicy(envelope.policy);
  return { version: 1, query, policy };
}

function handleAdvise(dir, project, expected, confirmToken, expectedUid) {
  validateCanonicalDirPath(dir);
  if (
    !HEX_32_RE.test(project) ||
    !HEX_64_RE.test(expected) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  const rawStdin = readStdinBounded(MAX_INPUT_BYTES);
  const parsed = parseStrictJson(rawStdin, MAX_INPUT_BYTES);
  const { query, policy } = validateAdviseEnvelope(parsed.value, parsed.numberMeta);

  const choiceCode = `choice_${policy.choice}`;
  const baselineFailures = [];
  for (const field of ADVISE_GATE_FIELDS) {
    if (!policy.baseline[field]) {
      baselineFailures.push(`baseline_${field}`);
    }
  }
  const candidateFailures = [];
  for (const field of ADVISE_GATE_FIELDS) {
    if (!policy.candidate[field]) {
      candidateFailures.push(`candidate_${field}`);
    }
  }
  if (policy.candidate.expensive && !policy.candidate.approved) {
    candidateFailures.push('candidate_approval');
  }

  if (baselineFailures.length > 0) {
    return {
      version: 1,
      status: 'no model fits',
      active: null,
      alternative: null,
      reasons: [choiceCode, ...baselineFailures, ...candidateFailures],
      evidence: null,
    };
  }
  if (candidateFailures.length > 0) {
    return {
      version: 1,
      status: 'fallback',
      active: 'baseline',
      alternative: null,
      reasons: [choiceCode, ...candidateFailures],
      evidence: null,
    };
  }

  const evidence = qualifyStore(dir, project, expected, query, expectedUid);

  const evidenceReasons = [];
  if (
    evidence.count === 0 &&
    evidence.exclusions.stale > 0 &&
    evidence.exclusions.unmatched +
      evidence.exclusions.blocked +
      evidence.exclusions.incompleteAssignment ===
      0
  ) {
    evidenceReasons.push('stale_only');
  }
  if (evidence.count < 10) {
    evidenceReasons.push('curated_band');
  }
  if (evidence.holds.length > 0) {
    evidenceReasons.push('hold_active');
  }
  if (evidence.metrics.quality.signal !== 'candidate') {
    evidenceReasons.push('quality_unsupported');
  }
  if (
    evidence.metrics.speed.signal === 'baseline' ||
    evidence.metrics.economy.signal === 'baseline'
  ) {
    evidenceReasons.push('conflicting_direction');
  }
  if (
    evidence.metrics.quality.candidate.failedOrRejectedAssignments >
    evidence.metrics.quality.baseline.failedOrRejectedAssignments
  ) {
    evidenceReasons.push('more_failures');
  }

  if (evidenceReasons.length === 0) {
    return {
      version: 1,
      status: 'advisory',
      active: 'baseline',
      alternative: 'candidate',
      reasons: [choiceCode, 'supported'],
      evidence,
    };
  }

  return {
    version: 1,
    status: 'fallback',
    active: 'baseline',
    alternative: null,
    reasons: [choiceCode, ...evidenceReasons],
    evidence,
  };
}

function validateSelectBudget(budget) {
  if (!isPlainObject(budget)) throw new CliError(2, 'invalid');
  assertExactKeys(budget, SELECT_BUDGET_KEYS);
  if (
    typeof budget.baseline !== 'string' ||
    !SELECT_BUDGET_STATES.has(budget.baseline) ||
    typeof budget.candidate !== 'string' ||
    !SELECT_BUDGET_STATES.has(budget.candidate)
  ) {
    throw new CliError(2, 'invalid');
  }
  return { baseline: budget.baseline, candidate: budget.candidate };
}

function validateSelectEnvelope(envelope, numberMeta) {
  if (!isPlainObject(envelope)) throw new CliError(2, 'invalid');
  assertExactKeys(envelope, SELECT_ENVELOPE_KEYS);
  const version = assertCanonicalInteger(envelope, 'version', numberMeta);
  if (version !== 1) throw new CliError(2, 'invalid');
  if (envelope.optIn !== true) throw new CliError(2, 'invalid');
  let effectivePreference;
  if (envelope.preference === null) {
    effectivePreference = 'Balanced';
  } else if (typeof envelope.preference === 'string' && SELECT_PREFERENCES.has(envelope.preference)) {
    effectivePreference = envelope.preference;
  } else {
    throw new CliError(2, 'invalid');
  }
  const query = validateQualifyQuery(envelope.query, numberMeta);
  const policy = validateAdvisePolicy(envelope.policy);
  const budget = validateSelectBudget(envelope.budget);
  return { version: 1, query, policy, optIn: true, preference: effectivePreference, budget };
}

function validateTeamSidePolicyArray(slots, expectedLength) {
  if (!Array.isArray(slots) || slots.length !== expectedLength) {
    throw new CliError(2, 'invalid');
  }
  return slots.map((slot) => validateAdviseSide(slot));
}

function collapseTeamSidePolicy(slots) {
  const collapsed = {};
  for (const field of ADVISE_GATE_FIELDS) {
    collapsed[field] = slots.every((slot) => slot[field] === true);
  }
  const expensive = slots.some((slot) => slot.expensive === true);
  const approved = expensive
    ? slots.every((slot) => !slot.expensive || slot.approved === true)
    : false;
  return { ...collapsed, expensive, approved };
}

function validateSelectTeamEnvelope(envelope, numberMeta) {
  if (!isPlainObject(envelope)) throw new CliError(2, 'invalid');
  assertExactKeys(envelope, SELECT_ENVELOPE_KEYS);
  const version = assertCanonicalInteger(envelope, 'version', numberMeta);
  if (version !== 1) throw new CliError(2, 'invalid');
  if (envelope.optIn !== true) throw new CliError(2, 'invalid');
  let effectivePreference;
  if (envelope.preference === null) {
    effectivePreference = 'Balanced';
  } else if (typeof envelope.preference === 'string' && SELECT_PREFERENCES.has(envelope.preference)) {
    effectivePreference = envelope.preference;
  } else {
    throw new CliError(2, 'invalid');
  }
  const query = validateQualifyTeamQuery(envelope.query, numberMeta);
  if (!isPlainObject(envelope.policy)) throw new CliError(2, 'invalid');
  assertExactKeys(envelope.policy, ADVISE_POLICY_KEYS);
  if (typeof envelope.policy.choice !== 'string' || !ADVISE_CHOICES.has(envelope.policy.choice)) {
    throw new CliError(2, 'invalid');
  }
  const arity = query.baseline.length;
  const baselineSlots = validateTeamSidePolicyArray(envelope.policy.baseline, arity);
  const candidateSlots = validateTeamSidePolicyArray(envelope.policy.candidate, arity);
  const policy = {
    choice: envelope.policy.choice,
    baseline: collapseTeamSidePolicy(baselineSlots),
    candidate: collapseTeamSidePolicy(candidateSlots),
  };
  const budget = validateSelectBudget(envelope.budget);
  if ((budget.baseline === 'off') !== (budget.candidate === 'off')) {
    throw new CliError(2, 'invalid');
  }
  return { version: 1, query, policy, optIn: true, preference: effectivePreference, budget };
}

function collectSelectSideFailures(sideName, sidePolicy, sideBudget) {
  const failures = [];
  for (const field of ADVISE_GATE_FIELDS) {
    if (!sidePolicy[field]) {
      failures.push(`${sideName}_${field}`);
    }
  }
  if (sidePolicy.expensive && !sidePolicy.approved) {
    failures.push(`${sideName}_approval`);
  }
  if (!SELECT_BUDGET_PASS.has(sideBudget)) {
    failures.push(`${sideName}_budget_${sideBudget.toLowerCase()}`);
  }
  return failures;
}

function executeSelectCore({ dir, project, expected, expectedUid, query, policy, preference, budget, isTeam }) {
  const wrap = (payload) => (isTeam ? { version: 1, attribution: 'team', ...payload } : { version: 1, ...payload });
  const choiceCode = `choice_${policy.choice}`;
  const locked = policy.choice === 'named' || policy.choice === 'tier';
  const baselineFailures = collectSelectSideFailures('baseline', policy.baseline, budget.baseline);
  const candidateFailures = collectSelectSideFailures('candidate', policy.candidate, budget.candidate);
  const lockCodes = locked ? ['exact_choice'] : [];

  const baselineCoreFailed = ADVISE_GATE_FIELDS.some((field) => !policy.baseline[field]);
  const baselinePause = budget.baseline === 'PAUSE' || budget.baseline === 'unknown';
  const baselineWait = budget.baseline === 'WAIT';
  const baselineApprovalPending = policy.baseline.expensive && !policy.baseline.approved;

  if (baselineCoreFailed) {
    return wrap({
      preference,
      status: 'no model fits',
      selected: null,
      reasons: [choiceCode, ...baselineFailures, ...candidateFailures, ...lockCodes],
      evidence: null,
    });
  }
  if (baselinePause) {
    return wrap({
      preference,
      status: 'pause',
      selected: null,
      reasons: [choiceCode, ...baselineFailures, ...candidateFailures, ...lockCodes],
      evidence: null,
    });
  }
  if (baselineWait) {
    return wrap({
      preference,
      status: 'wait',
      selected: null,
      reasons: [choiceCode, ...baselineFailures, ...candidateFailures, ...lockCodes],
      evidence: null,
    });
  }
  if (baselineApprovalPending) {
    return wrap({
      preference,
      status: 'approval pending',
      selected: null,
      reasons: [choiceCode, ...baselineFailures, ...candidateFailures, ...lockCodes],
      evidence: null,
    });
  }
  if (candidateFailures.length > 0 || locked) {
    return wrap({
      preference,
      status: 'fallback',
      selected: 'baseline',
      reasons: [choiceCode, ...candidateFailures, ...lockCodes],
      evidence: null,
    });
  }

  const { evidence, sideCompliance } = qualifyStoreDetailed(dir, project, expected, query, expectedUid, { isTeam });
  const evidenceReasons = evaluateSelectEvidenceReasons(preference, evidence, sideCompliance);

  if (evidenceReasons.length === 0) {
    return wrap({
      preference,
      status: 'selected',
      selected: 'candidate',
      reasons: [choiceCode, 'supported'],
      evidence,
    });
  }

  return wrap({
    preference,
    status: 'fallback',
    selected: 'baseline',
    reasons: [choiceCode, ...evidenceReasons],
    evidence,
  });
}

function handleSelect(dir, project, expected, confirmToken, expectedUid) {
  validateCanonicalDirPath(dir);
  if (
    !HEX_32_RE.test(project) ||
    !HEX_64_RE.test(expected) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  const rawStdin = readStdinBounded(MAX_INPUT_BYTES);
  const parsed = parseStrictJson(rawStdin, MAX_INPUT_BYTES);
  const { query, policy, preference, budget } = validateSelectEnvelope(parsed.value, parsed.numberMeta);
  return executeSelectCore({ dir, project, expected, expectedUid, query, policy, preference, budget, isTeam: false });
}

function handleSelectTeam(dir, project, expected, confirmToken, expectedUid) {
  validateCanonicalDirPath(dir);
  if (
    !HEX_32_RE.test(project) ||
    !HEX_64_RE.test(expected) ||
    confirmToken !== 'confirm'
  ) {
    throw new CliError(2, 'invalid');
  }

  const rawStdin = readStdinBounded(MAX_INPUT_BYTES);
  const parsed = parseStrictJson(rawStdin, MAX_INPUT_BYTES);
  const { query, policy, preference, budget } = validateSelectTeamEnvelope(parsed.value, parsed.numberMeta);
  return executeSelectCore({ dir, project, expected, expectedUid, query, policy, preference, budget, isTeam: true });
}

function evaluateSelectEvidenceReasons(preference, evidence, sideCompliance) {
  const reasons = [];
  const { quality, speed, economy } = evidence.metrics;

  if (evidence.count < 30 || (evidence.band.name !== 'qualified' && evidence.band.name !== 'fine')) {
    reasons.push('insufficient_count');
  }
  if (evidence.holds.length > 0) {
    reasons.push('hold_active');
  }
  if (sideCompliance.baselineMandatoryFailed) {
    reasons.push('baseline_mandatory_failed');
  }
  if (sideCompliance.baselineCriticalFailed) {
    reasons.push('baseline_critical_failed');
  }
  if (sideCompliance.candidateMandatoryFailed) {
    reasons.push('candidate_mandatory_failed');
  }
  if (sideCompliance.candidateCriticalFailed) {
    reasons.push('candidate_critical_failed');
  }
  if (
    evidence.count > 0 &&
    (quality.candidate.unacceptableAssignments > quality.baseline.unacceptableAssignments ||
      quality.candidate.failedOrRejectedAssignments > quality.baseline.failedOrRejectedAssignments)
  ) {
    reasons.push('quality_loss');
  }

  const hasTrialConflict =
    quality.variation.reversalAssignments > 0 ||
    ((preference === 'Speed' || preference === 'Balanced') && speed.variation.reversalAssignments > 0) ||
    ((preference === 'Economy' || preference === 'Balanced') && economy.variation.reversalAssignments > 0);
  if (hasTrialConflict) {
    reasons.push('trial_conflict');
  }

  let preferenceSupported = false;
  if (evidence.count > 0) {
    if (preference === 'Quality') {
      preferenceSupported = quality.signal === 'candidate';
    } else if (preference === 'Speed') {
      preferenceSupported = speed.signal === 'candidate';
    } else if (preference === 'Economy') {
      preferenceSupported = economy.signal === 'candidate';
    } else {
      const hasImprovement =
        quality.signal === 'candidate' || speed.signal === 'candidate' || economy.signal === 'candidate';
      const hasOpposition =
        quality.signal === 'baseline' || speed.signal === 'baseline' || economy.signal === 'baseline';
      const speedComplete = speed.baseline.medianMs !== null && speed.candidate.medianMs !== null;
      const economyComplete =
        economy.basis === 'actual_cost_micros' &&
        economy.unit !== null &&
        economy.baseline.medianCostMicros !== null &&
        economy.candidate.medianCostMicros !== null;
      const speedNotHigher =
        speedComplete && ratCmp(jsonToRat(speed.candidate.medianMs), jsonToRat(speed.baseline.medianMs)) <= 0;
      const economyNotHigher =
        economyComplete &&
        ratCmp(jsonToRat(economy.candidate.medianCostMicros), jsonToRat(economy.baseline.medianCostMicros)) <= 0;
      preferenceSupported = hasImprovement && !hasOpposition && speedNotHigher && economyNotHigher;
    }
  }
  if (!preferenceSupported) {
    reasons.push('preference_unsupported');
  }

  return reasons;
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

  if (operation === 'qualify') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleQualify(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'qualify-team') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleQualifyTeam(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'advise') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleAdvise(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'select') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleSelect(argv[1], argv[2], argv[3], argv[4], expectedUid);
    writeStdoutSafe(`${JSON.stringify(result)}\n`);
    return;
  }

  if (operation === 'select-team') {
    if (argv.length !== 5) {
      throw new CliError(2, 'invalid');
    }
    const result = handleSelectTeam(argv[1], argv[2], argv[3], argv[4], expectedUid);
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
