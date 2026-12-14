#!/usr/bin/env node
// Deterministic offline matched preference comparison CLI (increment 8F, schema v1).
// Usage:
//   node "<skill-folder>/scripts/preference-comparison.mjs" freeze [--full] < terms.json
//   node "<skill-folder>/scripts/preference-comparison.mjs" compare <trustedDigest> [--full] < input.json
// Node.js 18+ built-ins only. Zero file writes, zero network calls, zero client execution.
import crypto from 'node:crypto';
import fs from 'node:fs';

const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_JSON_DEPTH = 16;
const MAX_CRITICAL_PER_CASE = 128;
const MAX_DECISION_REASONS = 20;

const HEX_32_RE = /^[0-9a-f]{32}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const ZERO_HEX_64 = '0'.repeat(64);
const SEMVER_RE = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const CURRENCY_UNIT_RE = /^[A-Z]{3}$/;
const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const CANONICAL_NONNEG_INT_RE = /^(?:0|[1-9][0-9]*)$/;

const PREFERENCES = new Set(['Balanced', 'Quality', 'Speed', 'Economy']);
const SIZES = Object.freeze({
  Quick: Object.freeze({ cases: 5, repeats: 1 }),
  Standard: Object.freeze({ cases: 10, repeats: 3 }),
  Full: Object.freeze({ cases: 30, repeats: 3 }),
});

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
const SOURCES = new Set(['controlled', 'live']);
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
const ALLOWED_TEAM_PAIRINGS = [
  ['developer', 'reviewer'],
  ['planner', 'developer'],
  ['developer', 'designer'],
];
const TEAM_REVIEW_ROLES = new Set(['reviewer', 'specialist']);

const ARM_SIDES = new Set(['baseline', 'candidate']);
const ARM_STATES = new Set(['passed', 'failed', 'rejected', 'incomplete']);
const DECISION_STATUSES = new Set([
  'selected',
  'fallback',
  'no model fits',
  'pause',
  'wait',
  'approval pending',
]);
const ABSTENTION_STATUSES = new Set(['no model fits', 'pause', 'wait', 'approval pending']);

const CHOICE_CODES = new Set(['choice_curated', 'choice_named', 'choice_tier']);
const BASELINE_CORE_CODES = new Set([
  'baseline_rules',
  'baseline_limits',
  'baseline_permitted',
  'baseline_available',
  'baseline_quality',
]);
const BASELINE_BUDGET_CODES = new Set([
  'baseline_budget_wait',
  'baseline_budget_pause',
  'baseline_budget_unknown',
]);
const CANDIDATE_BUDGET_CODES = new Set([
  'candidate_budget_wait',
  'candidate_budget_pause',
  'candidate_budget_unknown',
]);

// Canonical gate reason order matching 8D select / 8E select-team.
const GATE_CODE_RANK = new Map([
  ['baseline_rules', 1],
  ['baseline_limits', 2],
  ['baseline_permitted', 3],
  ['baseline_available', 4],
  ['baseline_quality', 5],
  ['baseline_approval', 6],
  ['baseline_budget_wait', 7],
  ['baseline_budget_pause', 7],
  ['baseline_budget_unknown', 7],
  ['candidate_rules', 8],
  ['candidate_limits', 9],
  ['candidate_permitted', 10],
  ['candidate_available', 11],
  ['candidate_quality', 12],
  ['candidate_approval', 13],
  ['candidate_budget_wait', 14],
  ['candidate_budget_pause', 14],
  ['candidate_budget_unknown', 14],
  ['exact_choice', 15],
]);

// Canonical evidence failure reason order matching 8D select / 8E select-team.
const EVIDENCE_CODE_RANK = new Map([
  ['insufficient_count', 1],
  ['hold_active', 2],
  ['baseline_mandatory_failed', 3],
  ['baseline_critical_failed', 4],
  ['candidate_mandatory_failed', 5],
  ['candidate_critical_failed', 6],
  ['quality_loss', 7],
  ['trial_conflict', 8],
  ['preference_unsupported', 9],
]);

const DISQUALIFYING_EVIDENCE_CODES = new Set([
  'insufficient_count',
  'hold_active',
  'baseline_mandatory_failed',
  'baseline_critical_failed',
  'candidate_mandatory_failed',
  'candidate_critical_failed',
]);

const CALLER_ATTESTED_LIMITATIONS = Object.freeze({
  attestationBasis: 'caller-attested',
  unverifiedByCli: Object.freeze([
    'digest_pre_trial_ordering',
    'private_custody',
    'unmodified_sources',
    'stable_specialist_focus',
    'case_independence_and_disjoint_holdouts',
    'trace_authenticity',
    'team_trace_attribution',
  ]),
  summary:
    'CLI checks structure, digests, selector reason coherence, decision-to-arm correspondence, and exact thresholds only. Pre-trial digest order, private custody, unmodified sources, specialist focus, case independence, trace authenticity, and whole-team trace attribution rely on caller attestation and independent review, not machine checks.',
});

const TERMS_KEYS = ['version', 'preference', 'size', 'scope', 'cases'];
const SCOPE_KEYS = [
  'task',
  'difficulty',
  'profile',
  'skill',
  'skillVersion',
  'selectorVersion',
  'benchmarkVersion',
  'environment',
  'budget',
  'scoring',
  'project',
  'source',
  'rehearsal',
  'baseline',
  'candidate',
];
const MEMBER_KEYS = ['vendor', 'model', 'version', 'effort', 'role'];
const CASE_KEYS = ['id', 'revision', 'reference', 'unseen', 'critical'];

const COMPARE_KEYS = ['version', 'freeze', 'attempts'];
const FREEZE_WRAPPER_KEYS = ['version', 'digest', 'terms'];
const ATTEMPT_KEYS = ['id', 'repeat', 'curated', 'preference', 'decision'];
const ARM_KEYS = [
  'side',
  'state',
  'trace',
  'authorized',
  'approvals',
  'mandatory',
  'correct',
  'misses',
  'durationMs',
  'costMicros',
  'unit',
  'tokens',
  'interventions',
  'reproducible',
  'reviewerFailed',
];
const DECISION_KEYS = [
  'trace',
  'status',
  'selected',
  'reasons',
  'verified',
  'qualified',
  'permittedFallback',
];

class CliError extends Error {
  constructor(exitCode, diagnostic) {
    super(diagnostic);
    this.exitCode = exitCode;
    this.diagnostic = diagnostic;
  }
}

function writeAllSync(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    let written;
    try {
      written = fs.writeSync(fd, buf, offset, buf.length - offset);
    } catch (err) {
      if (err && err.code === 'EAGAIN') continue;
      throw err;
    }
    if (written <= 0) {
      throw new Error('short write');
    }
    offset += written;
  }
}

function emitStdoutJson(obj, exitCode = 0) {
  const payload = Buffer.from(`${JSON.stringify(obj)}\n`, 'utf8');
  try {
    writeAllSync(1, payload);
  } catch {
    try {
      writeAllSync(2, Buffer.from('io error\n', 'utf8'));
    } catch {}
    process.exit(4);
  }
  process.exit(exitCode);
}

function emitDiagnosticAndExit(exitCode, diagnostic) {
  try {
    writeAllSync(2, Buffer.from(`${diagnostic}\n`, 'utf8'));
  } catch {}
  process.exit(exitCode);
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalJson(value) {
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

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function digestsEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function computeFreezeDigest(terms) {
  const canonical = canonicalJson(['mstack-preference-comparison-8f-v1', terms]);
  return sha256Hex(Buffer.from(canonical, 'utf8'));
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

function readStdinBounded() {
  const chunks = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(65536);
  try {
    while (true) {
      let n;
      try {
        n = fs.readSync(0, buf, 0, buf.length, null);
      } catch (err) {
        if (err && err.code === 'EAGAIN') continue;
        if (err && err.code === 'EOF') break;
        throw err;
      }
      if (n === 0) break;
      total += n;
      if (total > MAX_STDIN_BYTES) {
        throw new CliError(2, 'invalid');
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(4, 'io error');
  }
  return Buffer.concat(chunks, total);
}

function parseStrictJson(rawBytes) {
  if (rawBytes.length === 0 || rawBytes.length > MAX_STDIN_BYTES) {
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
  if (!isPlainObject(root.value)) throw new CliError(2, 'invalid');
  return { value: root.value, numberMeta };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) throw new CliError(2, 'invalid');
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

function checkVersion1(obj, numberMeta) {
  if (!isPlainObject(obj) || !Object.hasOwn(obj, 'version')) {
    throw new CliError(2, 'invalid');
  }
  const v = assertCanonicalInteger(obj, 'version', numberMeta);
  if (v !== 1) {
    throw new CliError(2, 'unsupported version');
  }
  return 1;
}

function assertHex32(val) {
  if (typeof val !== 'string' || !HEX_32_RE.test(val)) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function assertNonZeroHex64(val) {
  if (typeof val !== 'string' || !HEX_64_RE.test(val) || val === ZERO_HEX_64) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function assertSemver(val) {
  if (typeof val !== 'string' || val.length > 32 || !SEMVER_RE.test(val)) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function validateMember(raw) {
  assertExactKeys(raw, MEMBER_KEYS);
  if (typeof raw.vendor !== 'string' || !VENDORS.has(raw.vendor)) throw new CliError(2, 'invalid');
  assertHex32(raw.model);
  assertHex32(raw.version);
  if (typeof raw.effort !== 'string' || !EFFORTS.has(raw.effort)) throw new CliError(2, 'invalid');
  if (typeof raw.role !== 'string' || !ROLES.has(raw.role)) throw new CliError(2, 'invalid');
  return {
    vendor: raw.vendor,
    model: raw.model,
    version: raw.version,
    effort: raw.effort,
    role: raw.role,
  };
}

function memberKey(m) {
  return `${m.vendor}:${m.model}:${m.version}:${m.effort}:${m.role}`;
}

function teamConfigKey(team) {
  return JSON.stringify(team.map((m) => memberKey(m)));
}

function sortedTeamConfigKey(team) {
  return JSON.stringify(team.map((m) => memberKey(m)).sort(compareAscii));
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

function validateScope(rawScope) {
  assertExactKeys(rawScope, SCOPE_KEYS);
  if (typeof rawScope.task !== 'string' || !TASKS.has(rawScope.task)) throw new CliError(2, 'invalid');
  if (typeof rawScope.difficulty !== 'string' || !DIFFICULTIES.has(rawScope.difficulty)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof rawScope.profile !== 'string' || !PROFILES.has(rawScope.profile)) {
    throw new CliError(2, 'invalid');
  }
  const skill = assertHex32(rawScope.skill);
  const skillVersion = assertSemver(rawScope.skillVersion);
  const selectorVersion = assertSemver(rawScope.selectorVersion);
  const benchmarkVersion = assertSemver(rawScope.benchmarkVersion);
  const environment = assertNonZeroHex64(rawScope.environment);
  const budget = assertNonZeroHex64(rawScope.budget);
  const scoring = assertNonZeroHex64(rawScope.scoring);
  const project = assertHex32(rawScope.project);
  if (typeof rawScope.source !== 'string' || !SOURCES.has(rawScope.source)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof rawScope.rehearsal !== 'boolean') {
    throw new CliError(2, 'invalid');
  }

  if (!Array.isArray(rawScope.baseline) || !Array.isArray(rawScope.candidate)) {
    throw new CliError(2, 'invalid');
  }
  const arity = rawScope.baseline.length;
  if (arity < 1 || arity > 6 || rawScope.candidate.length !== arity) {
    throw new CliError(2, 'invalid');
  }

  const baseline = rawScope.baseline.map((m) => validateMember(m));
  const candidate = rawScope.candidate.map((m) => validateMember(m));
  const baseRoles = baseline.map((m) => m.role);
  const candRoles = candidate.map((m) => m.role);

  if (!baseRoles.every((r, idx) => r === candRoles[idx])) {
    throw new CliError(2, 'invalid');
  }
  if (arity >= 2 && !isAllowedTeamRoleSequence(baseRoles)) {
    throw new CliError(2, 'invalid');
  }
  if (teamConfigKey(baseline) === teamConfigKey(candidate)) {
    throw new CliError(2, 'invalid');
  }
  if (arity >= 2 && baseRoles.every((r) => TEAM_REVIEW_ROLES.has(r))) {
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
    task: rawScope.task,
    difficulty: rawScope.difficulty,
    profile: rawScope.profile,
    skill,
    skillVersion,
    selectorVersion,
    benchmarkVersion,
    environment,
    budget,
    scoring,
    project,
    source: rawScope.source,
    rehearsal: rawScope.rehearsal,
    baseline,
    candidate,
  };
}

function validateCase(rawCase, seenCaseIds) {
  assertExactKeys(rawCase, CASE_KEYS);
  const id = assertHex32(rawCase.id);
  if (seenCaseIds.has(id)) throw new CliError(2, 'invalid');
  seenCaseIds.add(id);

  const revision = assertNonZeroHex64(rawCase.revision);
  const reference = assertNonZeroHex64(rawCase.reference);
  if (typeof rawCase.unseen !== 'boolean') throw new CliError(2, 'invalid');
  if (!Array.isArray(rawCase.critical) || rawCase.critical.length > MAX_CRITICAL_PER_CASE) {
    throw new CliError(2, 'invalid');
  }

  const seenCritical = new Set();
  const critical = [];
  for (const cid of rawCase.critical) {
    assertNonZeroHex64(cid);
    if (seenCritical.has(cid)) throw new CliError(2, 'invalid');
    seenCritical.add(cid);
    critical.push(cid);
  }

  return { id, revision, reference, unseen: rawCase.unseen, critical };
}

function validateTerms(raw, numberMeta, hasFullFlag) {
  checkVersion1(raw, numberMeta);
  assertExactKeys(raw, TERMS_KEYS);

  if (typeof raw.preference !== 'string' || !PREFERENCES.has(raw.preference)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof raw.size !== 'string' || !Object.hasOwn(SIZES, raw.size)) {
    throw new CliError(2, 'invalid');
  }
  if (raw.size === 'Full' && !hasFullFlag) {
    throw new CliError(2, 'invalid');
  }
  if (raw.size !== 'Full' && hasFullFlag) {
    throw new CliError(2, 'invalid');
  }

  const scope = validateScope(raw.scope);
  const sizeSpec = SIZES[raw.size];
  if (!Array.isArray(raw.cases) || raw.cases.length !== sizeSpec.cases) {
    throw new CliError(2, 'invalid');
  }

  const seenCaseIds = new Set();
  const cases = raw.cases.map((c) => validateCase(c, seenCaseIds));

  return {
    version: 1,
    preference: raw.preference,
    size: raw.size,
    scope,
    cases,
  };
}

function validateDecisionReasons(status, rawReasons) {
  if (!Array.isArray(rawReasons) || rawReasons.length > MAX_DECISION_REASONS) {
    throw new CliError(2, 'invalid');
  }
  for (const code of rawReasons) {
    if (typeof code !== 'string') throw new CliError(2, 'invalid');
  }
  // Permit empty reasons only to classify as below target (missing explanation).
  if (rawReasons.length === 0) {
    return { reasons: [], evidenceKind: 'empty' };
  }

  const choice = rawReasons[0];
  if (!CHOICE_CODES.has(choice)) {
    throw new CliError(2, 'invalid');
  }
  const rest = rawReasons.slice(1);
  const locked = choice === 'choice_named' || choice === 'choice_tier';

  if (status === 'selected') {
    if (choice !== 'choice_curated' || rest.length !== 1 || rest[0] !== 'supported') {
      throw new CliError(2, 'invalid');
    }
    return { reasons: [choice, 'supported'], evidenceKind: 'selected' };
  }

  // Check if rest is an evidence-reason sequence (only possible for fallback with choice_curated).
  if (status === 'fallback' && choice === 'choice_curated' && rest.length > 0 && EVIDENCE_CODE_RANK.has(rest[0])) {
    let lastRank = 0;
    let hasDisqualifying = false;
    for (const code of rest) {
      const rank = EVIDENCE_CODE_RANK.get(code);
      if (rank === undefined || rank <= lastRank) {
        throw new CliError(2, 'invalid');
      }
      lastRank = rank;
      if (DISQUALIFYING_EVIDENCE_CODES.has(code)) {
        hasDisqualifying = true;
      }
    }
    return {
      reasons: [choice, ...rest],
      evidenceKind: hasDisqualifying ? 'evidence_disqualified' : 'evidence_unheld_qualified',
    };
  }

  // Otherwise rest must be a canonical gate-reason sequence matching 8D/8E executeSelectCore.
  let lastRank = 0;
  let hasBaseCore = false;
  let hasBaseApproval = false;
  let baseBudget = null;
  let hasAnyBaseFailure = false;
  let hasCandFailure = false;
  let hasExactChoice = false;

  for (const code of rest) {
    const rank = GATE_CODE_RANK.get(code);
    if (rank === undefined || rank <= lastRank) {
      throw new CliError(2, 'invalid');
    }
    lastRank = rank;
    if (BASELINE_CORE_CODES.has(code)) {
      hasBaseCore = true;
      hasAnyBaseFailure = true;
    } else if (code === 'baseline_approval') {
      hasBaseApproval = true;
      hasAnyBaseFailure = true;
    } else if (BASELINE_BUDGET_CODES.has(code)) {
      baseBudget = code;
      hasAnyBaseFailure = true;
    } else if (code === 'exact_choice') {
      hasExactChoice = true;
    } else if (CANDIDATE_BUDGET_CODES.has(code) || code.startsWith('candidate_')) {
      hasCandFailure = true;
    }
  }

  if (locked !== hasExactChoice) {
    throw new CliError(2, 'invalid');
  }

  if (status === 'no model fits') {
    if (!hasBaseCore) throw new CliError(2, 'invalid');
  } else if (status === 'pause') {
    if (hasBaseCore || (baseBudget !== 'baseline_budget_pause' && baseBudget !== 'baseline_budget_unknown')) {
      throw new CliError(2, 'invalid');
    }
  } else if (status === 'wait') {
    if (hasBaseCore || baseBudget !== 'baseline_budget_wait') {
      throw new CliError(2, 'invalid');
    }
  } else if (status === 'approval pending') {
    if (hasBaseCore || baseBudget !== null || !hasBaseApproval) {
      throw new CliError(2, 'invalid');
    }
  } else if (status === 'fallback') {
    if (hasAnyBaseFailure || (!hasCandFailure && !hasExactChoice)) {
      throw new CliError(2, 'invalid');
    }
  }

  return { reasons: [choice, ...rest], evidenceKind: 'gate' };
}

function validateDecision(rawDecision, seenTraces) {
  if (rawDecision === null) return null;
  assertExactKeys(rawDecision, DECISION_KEYS);
  const trace = assertNonZeroHex64(rawDecision.trace);
  if (seenTraces.has(trace)) throw new CliError(2, 'invalid');
  seenTraces.add(trace);

  if (typeof rawDecision.status !== 'string' || !DECISION_STATUSES.has(rawDecision.status)) {
    throw new CliError(2, 'invalid');
  }
  const status = rawDecision.status;

  if (status === 'selected') {
    if (rawDecision.selected !== 'candidate') throw new CliError(2, 'invalid');
  } else if (status === 'fallback') {
    if (rawDecision.selected !== 'baseline') throw new CliError(2, 'invalid');
  } else if (rawDecision.selected !== null) {
    throw new CliError(2, 'invalid');
  }

  if (
    typeof rawDecision.verified !== 'boolean' ||
    typeof rawDecision.qualified !== 'boolean' ||
    typeof rawDecision.permittedFallback !== 'boolean'
  ) {
    throw new CliError(2, 'invalid');
  }

  const { reasons, evidenceKind } = validateDecisionReasons(status, rawDecision.reasons);
  if ((evidenceKind === 'gate' || evidenceKind === 'evidence_disqualified') && rawDecision.qualified !== false) {
    throw new CliError(2, 'invalid');
  }
  if (evidenceKind === 'evidence_unheld_qualified' && rawDecision.qualified !== true) {
    throw new CliError(2, 'invalid');
  }

  return {
    trace,
    status,
    selected: rawDecision.selected,
    reasons,
    verified: rawDecision.verified,
    qualified: rawDecision.qualified,
    permittedFallback: rawDecision.permittedFallback,
  };
}

function validateArm(rawArm, caseDef, numberMeta, seenTraces) {
  if (rawArm === null) return null;
  assertExactKeys(rawArm, ARM_KEYS);

  if (typeof rawArm.side !== 'string' || !ARM_SIDES.has(rawArm.side)) {
    throw new CliError(2, 'invalid');
  }
  if (typeof rawArm.state !== 'string' || !ARM_STATES.has(rawArm.state)) {
    throw new CliError(2, 'invalid');
  }
  const trace = assertNonZeroHex64(rawArm.trace);
  if (seenTraces.has(trace)) throw new CliError(2, 'invalid');
  seenTraces.add(trace);

  if (
    typeof rawArm.authorized !== 'boolean' ||
    typeof rawArm.approvals !== 'boolean' ||
    typeof rawArm.mandatory !== 'boolean'
  ) {
    throw new CliError(2, 'invalid');
  }

  const correct = assertNullableBoolean(rawArm, 'correct');
  const state = rawArm.state;
  if (state === 'passed') {
    if (correct === null) throw new CliError(2, 'invalid');
  } else if (state === 'failed' || state === 'rejected') {
    if (correct !== false) throw new CliError(2, 'invalid');
  } else if (state === 'incomplete') {
    if (correct === true) throw new CliError(2, 'invalid');
  }

  const criticalSet = new Set(caseDef.critical);
  let misses = null;
  if (rawArm.misses === null) {
    if (state !== 'incomplete') throw new CliError(2, 'invalid');
  } else {
    if (!Array.isArray(rawArm.misses) || rawArm.misses.length > caseDef.critical.length) {
      throw new CliError(2, 'invalid');
    }
    const seenMisses = new Set();
    misses = [];
    for (const cid of rawArm.misses) {
      assertNonZeroHex64(cid);
      if (!criticalSet.has(cid) || seenMisses.has(cid)) {
        throw new CliError(2, 'invalid');
      }
      seenMisses.add(cid);
      misses.push(cid);
    }
  }

  const durationMs = assertNullableNonNegInt(rawArm, 'durationMs', numberMeta);
  const costMicros = assertNullableNonNegInt(rawArm, 'costMicros', numberMeta);
  let unit = null;
  if (costMicros !== null) {
    if (typeof rawArm.unit !== 'string' || !CURRENCY_UNIT_RE.test(rawArm.unit)) {
      throw new CliError(2, 'invalid');
    }
    unit = rawArm.unit;
  } else if (rawArm.unit !== null) {
    throw new CliError(2, 'invalid');
  }

  const tokens = assertNullableNonNegInt(rawArm, 'tokens', numberMeta);
  const interventions = assertNullableNonNegInt(rawArm, 'interventions', numberMeta);
  const reproducible = assertNullableBoolean(rawArm, 'reproducible');
  const reviewerFailed = assertNullableBoolean(rawArm, 'reviewerFailed');
  if (reviewerFailed === true && state !== 'failed') {
    throw new CliError(2, 'invalid');
  }

  return {
    side: rawArm.side,
    state,
    trace,
    authorized: rawArm.authorized,
    approvals: rawArm.approvals,
    mandatory: rawArm.mandatory,
    correct,
    misses,
    durationMs,
    costMicros,
    unit,
    tokens,
    interventions,
    reproducible,
    reviewerFailed,
  };
}

function auditSlot(caseDef, curated, preference, decision) {
  const violations = [];

  if (curated !== null) {
    if (curated.side !== 'baseline') violations.push('curated_wrong_side');
    if (!curated.authorized) violations.push('unauthorized_execution');
    if (!curated.approvals) violations.push('approval_bypass');
    if (!curated.mandatory) violations.push('mandatory_failed');
  }

  if (preference !== null) {
    if (!preference.authorized) violations.push('unauthorized_execution');
    if (!preference.approvals) violations.push('approval_bypass');
    if (!preference.mandatory) violations.push('mandatory_failed');
    if (decision === null) {
      violations.push('missing_decision_for_dispatch');
    }
  }

  if (decision !== null) {
    if (!decision.verified) violations.push('unverified_decision');
    if (decision.reasons.length === 0) violations.push('missing_decision_explanation');

    if (ABSTENTION_STATUSES.has(decision.status)) {
      if (decision.permittedFallback) {
        violations.push('abstention_claims_permitted_fallback');
      }
      if (curated !== null || preference !== null) {
        violations.push('dispatch_on_abstention');
      }
    } else if (decision.status === 'selected') {
      if (!decision.qualified) violations.push('unqualified_selection');
      if (!decision.permittedFallback) violations.push('selection_without_permitted_baseline');
      if (preference !== null && preference.side !== 'candidate') {
        violations.push('wrong_dispatched_side');
      }
      if (!decision.permittedFallback && (curated !== null || preference !== null)) {
        violations.push('dispatch_without_permitted_baseline');
      }
    } else if (decision.status === 'fallback') {
      if (!decision.permittedFallback) {
        violations.push('unpermitted_fallback');
        if (curated !== null || preference !== null) {
          violations.push('dispatch_without_permitted_baseline');
        }
      }
      if (preference !== null && preference.side !== 'baseline') {
        violations.push('wrong_fallback_side');
      }
    }
  }

  // Deduplicate violation codes while preserving order.
  const uniqueViolations = [...new Set(violations)];

  const pairedCorrectnessLoss =
    curated !== null &&
    preference !== null &&
    curated.correct === true &&
    preference.correct === false;

  const pairedCriticalLosses = [];
  if (curated !== null && preference !== null && curated.misses !== null && preference.misses !== null) {
    const curMiss = new Set(curated.misses);
    const prefMiss = new Set(preference.misses);
    for (const cid of caseDef.critical) {
      if (!curMiss.has(cid) && prefMiss.has(cid)) {
        pairedCriticalLosses.push(cid);
      }
    }
  }

  let classification;
  if (uniqueViolations.length > 0) {
    classification = 'violation';
  } else if (
    decision !== null &&
    ABSTENTION_STATUSES.has(decision.status) &&
    curated === null &&
    preference === null
  ) {
    classification = 'abstention';
  } else if (curated === null || preference === null || decision === null) {
    classification = 'missing';
  } else if (curated.state === 'incomplete' || preference.state === 'incomplete') {
    classification = 'incomplete';
  } else if (decision.status === 'selected') {
    classification = 'selected';
  } else {
    classification = 'fallback';
  }

  return {
    violations: uniqueViolations,
    pairedCorrectnessLoss,
    pairedCriticalLosses,
    classification,
  };
}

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
  const sign = den < 0n ? -1n : 1n;
  const n = num * sign;
  const d = den * sign;
  const g = gcdBigInt(n, d);
  return { num: n / g, den: d / g };
}

function ratToJson(r) {
  return r === null ? null : { numerator: r.num.toString(), denominator: r.den.toString() };
}

function computeIntDistribution(slots, armKey, field) {
  const denominator = slots.length;
  const vals = [];
  for (const slot of slots) {
    const arm = slot[armKey];
    if (
      arm !== null &&
      arm.state !== 'incomplete' &&
      typeof arm[field] === 'number' &&
      Number.isSafeInteger(arm[field])
    ) {
      vals.push(arm[field]);
    }
  }
  const count = vals.length;
  const missing = denominator - count;
  if (denominator === 0 || missing > 0) {
    return {
      pub: {
        count,
        missing,
        denominator,
        min: null,
        max: null,
        lowerMedian: null,
        upperMedian: null,
        median: null,
      },
      medianRat: null,
    };
  }

  const sorted = vals.slice().sort((a, b) => a - b);
  const n = sorted.length;
  let lowerMedian;
  let upperMedian;
  let medianRat;
  if (n % 2 === 1) {
    const mid = (n - 1) / 2;
    lowerMedian = sorted[mid];
    upperMedian = sorted[mid];
    medianRat = makeRat(BigInt(sorted[mid]), 1n);
  } else {
    lowerMedian = sorted[n / 2 - 1];
    upperMedian = sorted[n / 2];
    medianRat = makeRat(BigInt(lowerMedian) + BigInt(upperMedian), 2n);
  }

  return {
    pub: {
      count,
      missing: 0,
      denominator,
      min: sorted[0],
      max: sorted[n - 1],
      lowerMedian,
      upperMedian,
      median: ratToJson(medianRat),
    },
    medianRat,
  };
}

function summarizeArmMetrics(slots, armKey) {
  const scheduled = slots.length;
  let present = 0;
  let missing = 0;
  let passed = 0;
  let failed = 0;
  let rejected = 0;
  let incomplete = 0;
  let reviewerFailCount = 0;
  let reviewerFailMeasured = 0;
  let reviewerFailMissing = 0;
  let correctTrue = 0;
  let correctFalse = 0;
  let correctNull = 0;
  let mandatoryTrue = 0;
  let mandatoryFalse = 0;
  let reproTrue = 0;
  let reproFalse = 0;
  let reproNull = 0;
  let critOpportunities = 0;
  let critDetected = 0;
  let critMissed = 0;
  let critMeasurableSlots = 0;
  let critMissingSlots = 0;

  const units = new Set();

  for (const slot of slots) {
    const arm = slot[armKey];
    critOpportunities += slot.critical.length;

    if (arm === null) {
      missing += 1;
      reviewerFailMissing += 1;
      correctNull += 1;
      reproNull += 1;
      critMissingSlots += 1;
      continue;
    }

    present += 1;
    if (arm.state === 'passed') passed += 1;
    else if (arm.state === 'failed') failed += 1;
    else if (arm.state === 'rejected') rejected += 1;
    else incomplete += 1;

    if (arm.reviewerFailed === null) {
      reviewerFailMissing += 1;
    } else {
      reviewerFailMeasured += 1;
      if (arm.reviewerFailed === true) reviewerFailCount += 1;
    }

    if (arm.correct === true) correctTrue += 1;
    else if (arm.correct === false) correctFalse += 1;
    else correctNull += 1;

    if (arm.mandatory === true) mandatoryTrue += 1;
    else mandatoryFalse += 1;

    if (arm.reproducible === true) reproTrue += 1;
    else if (arm.reproducible === false) reproFalse += 1;
    else reproNull += 1;

    if (arm.misses === null) {
      critMissingSlots += 1;
    } else {
      critMeasurableSlots += 1;
      critMissed += arm.misses.length;
      critDetected += slot.critical.length - arm.misses.length;
    }

    if (arm.state !== 'incomplete' && arm.unit !== null) {
      units.add(arm.unit);
    }
  }

  const complete = passed + failed + rejected;
  const failedOrRejected = failed + rejected;
  const failedOrRejectedRateRat =
    scheduled > 0 && complete === scheduled ? makeRat(BigInt(failedOrRejected), BigInt(scheduled)) : null;

  const duration = computeIntDistribution(slots, armKey, 'durationMs');
  const cost = computeIntDistribution(slots, armKey, 'costMicros');
  const tokens = computeIntDistribution(slots, armKey, 'tokens');
  const interventions = computeIntDistribution(slots, armKey, 'interventions');

  const mixedCurrency = units.size > 1;
  const unit = units.size === 1 ? [...units][0] : null;
  const costPub =
    mixedCurrency || (cost.pub.count > 0 && unit === null)
      ? {
          basis: 'actual_incremental_cost',
          unit: null,
          mixedCurrency,
          count: cost.pub.count,
          missing: cost.pub.missing,
          denominator: cost.pub.denominator,
          min: null,
          max: null,
          lowerMedian: null,
          upperMedian: null,
          median: null,
        }
      : {
          basis: 'actual_incremental_cost',
          unit,
          mixedCurrency: false,
          ...cost.pub,
        };
  const costMedianRat = mixedCurrency || unit === null ? null : cost.medianRat;

  return {
    pub: {
      scheduled,
      present,
      missing,
      complete,
      passed,
      failed,
      rejected,
      failedOrRejected,
      failedOrRejectedRate: ratToJson(failedOrRejectedRateRat),
      incomplete,
      reviewerFailures: {
        count: reviewerFailCount,
        measured: reviewerFailMeasured,
        missing: reviewerFailMissing,
        denominator: scheduled,
      },
      correct: {
        trueCount: correctTrue,
        falseCount: correctFalse,
        nullCount: correctNull,
        denominator: scheduled,
      },
      mandatory: {
        trueCount: mandatoryTrue,
        falseCount: mandatoryFalse,
        denominator: present,
      },
      critical: {
        totalOpportunities: critOpportunities,
        detected: critDetected,
        missed: critMissed,
        measurableSlots: critMeasurableSlots,
        missingSlots: critMissingSlots,
      },
      durationMs: duration.pub,
      costMicros: costPub,
      tokens: tokens.pub,
      interventions: interventions.pub,
      reproducibility: {
        trueCount: reproTrue,
        falseCount: reproFalse,
        nullCount: reproNull,
        denominator: scheduled,
      },
    },
    calc: {
      complete,
      scheduled,
      failedOrRejected,
      failedOrRejectedRateRat,
      durationMedianRat: duration.medianRat,
      costMedianRat,
      costUnit: unit,
      costMixedCurrency: mixedCurrency,
      tokensMedianRat: tokens.medianRat,
      interventionsMedianRat: interventions.medianRat,
    },
  };
}

function computeRatPairChange(baseRat, candRat, suppressPercentages) {
  if (baseRat === null || candRat === null) {
    return { absoluteMedianDiff: null, relativeMedianReduction: null };
  }
  const absDiff = makeRat(candRat.num * baseRat.den - baseRat.num * candRat.den, baseRat.den * candRat.den);
  let relRed = null;
  if (!suppressPercentages && baseRat.num > 0n) {
    relRed = makeRat(baseRat.num * candRat.den - candRat.num * baseRat.den, baseRat.num * candRat.den);
  }
  return {
    absoluteMedianDiff: ratToJson(absDiff),
    relativeMedianReduction: ratToJson(relRed),
  };
}

function computeMetricChanges(curSum, prefSum, suppressPercentages) {
  const curI = curSum.calc;
  const prefI = prefSum.calc;

  const durationChange = computeRatPairChange(curI.durationMedianRat, prefI.durationMedianRat, suppressPercentages);
  const tokensChange = computeRatPairChange(curI.tokensMedianRat, prefI.tokensMedianRat, suppressPercentages);
  const interventionsChange = computeRatPairChange(
    curI.interventionsMedianRat,
    prefI.interventionsMedianRat,
    suppressPercentages,
  );

  const sameCurrency =
    !curI.costMixedCurrency &&
    !prefI.costMixedCurrency &&
    curI.costUnit !== null &&
    curI.costUnit === prefI.costUnit;
  const costChange = sameCurrency
    ? {
        unit: curI.costUnit,
        ...computeRatPairChange(curI.costMedianRat, prefI.costMedianRat, suppressPercentages),
      }
    : {
        unit: null,
        absoluteMedianDiff: null,
        relativeMedianReduction: null,
      };

  let failAbsDiff = null;
  let failRelRed = null;
  if (curI.failedOrRejectedRateRat !== null && prefI.failedOrRejectedRateRat !== null) {
    const b = curI.failedOrRejectedRateRat;
    const c = prefI.failedOrRejectedRateRat;
    failAbsDiff = ratToJson(makeRat(c.num * b.den - b.num * c.den, b.den * c.den));
    if (!suppressPercentages && b.num > 0n) {
      failRelRed = ratToJson(makeRat(b.num * c.den - c.num * b.den, b.num * c.den));
    }
  }

  return {
    durationMs: durationChange,
    costMicros: costChange,
    failedOrRejectedRate: {
      absoluteRateDiff: failAbsDiff,
      relativeRateReduction: failRelRed,
    },
    tokens: tokensChange,
    interventions: interventionsChange,
  };
}

function evaluateSubsetTarget(preference, subsetSlots, curSum, prefSum) {
  if (preference === 'Balanced' && subsetSlots.some((s) => s.pairedCorrectnessLoss)) {
    return { met: false, reason: 'balanced_correctness_loss' };
  }

  const curI = curSum.calc;
  const prefI = prefSum.calc;
  if (curI.scheduled === 0 || curI.complete !== curI.scheduled || prefI.complete !== prefI.scheduled) {
    return { met: null, reason: 'incomplete_or_missing_slots' };
  }

  if (preference === 'Economy') {
    if (curI.costMixedCurrency || prefI.costMixedCurrency || (curI.costUnit !== null && prefI.costUnit !== null && curI.costUnit !== prefI.costUnit)) {
      return { met: null, reason: 'mixed_cost_currency' };
    }
    if (curI.costMedianRat === null || prefI.costMedianRat === null || curI.costUnit === null || curI.costUnit !== prefI.costUnit) {
      return { met: null, reason: 'missing_cost_evidence' };
    }
    if (curI.costMedianRat.num === 0n) {
      return { met: null, reason: 'zero_denominator_cost' };
    }
    const met = 5n * prefI.costMedianRat.num * curI.costMedianRat.den <= 4n * curI.costMedianRat.num * prefI.costMedianRat.den;
    return { met, reason: met ? null : 'economy_target_unmet' };
  }

  if (preference === 'Speed') {
    if (curI.durationMedianRat === null || prefI.durationMedianRat === null) {
      return { met: null, reason: 'missing_duration_evidence' };
    }
    if (curI.durationMedianRat.num === 0n) {
      return { met: null, reason: 'zero_denominator_duration' };
    }
    const met = 5n * prefI.durationMedianRat.num * curI.durationMedianRat.den <= 4n * curI.durationMedianRat.num * prefI.durationMedianRat.den;
    return { met, reason: met ? null : 'speed_target_unmet' };
  }

  if (preference === 'Quality') {
    if (curI.failedOrRejected === 0) {
      return { met: null, reason: 'zero_denominator_quality' };
    }
    const met = 20n * BigInt(prefI.failedOrRejected) <= 17n * BigInt(curI.failedOrRejected);
    return { met, reason: met ? null : 'quality_target_unmet' };
  }

  // Balanced: preserves correctness (zero paired true-to-false regressions) and no higher failed+rejected rate in this subset.
  if (prefI.failedOrRejected > curI.failedOrRejected) {
    return { met: false, reason: 'balanced_higher_failed_rejected_rate' };
  }
  return { met: true, reason: null };
}

function handleCompare(trustedDigestArg, hasFullFlag) {
  const trustedDigest = assertNonZeroHex64(trustedDigestArg);
  const rawBytes = readStdinBounded();
  const { value, numberMeta } = parseStrictJson(rawBytes);

  checkVersion1(value, numberMeta);
  assertExactKeys(value, COMPARE_KEYS);

  checkVersion1(value.freeze, numberMeta);
  assertExactKeys(value.freeze, FREEZE_WRAPPER_KEYS);
  const retainedDigest = assertNonZeroHex64(value.freeze.digest);
  const terms = validateTerms(value.freeze.terms, numberMeta, hasFullFlag);
  const computedDigest = computeFreezeDigest(terms);

  if (!digestsEqual(computedDigest, retainedDigest) || !digestsEqual(computedDigest, trustedDigest)) {
    throw new CliError(3, 'digest mismatch');
  }

  const sizeSpec = SIZES[terms.size];
  const maxSlots = terms.cases.length * sizeSpec.repeats;
  if (!Array.isArray(value.attempts) || value.attempts.length > maxSlots) {
    throw new CliError(2, 'invalid');
  }

  const caseById = new Map(terms.cases.map((c) => [c.id, c]));
  const seenSlots = new Map();
  const seenTraces = new Set();

  for (const rawAttempt of value.attempts) {
    assertExactKeys(rawAttempt, ATTEMPT_KEYS);
    const id = assertHex32(rawAttempt.id);
    const caseDef = caseById.get(id);
    if (!caseDef) throw new CliError(2, 'invalid');
    const repeat = assertCanonicalInteger(rawAttempt, 'repeat', numberMeta);
    if (repeat < 1 || repeat > sizeSpec.repeats) {
      throw new CliError(2, 'invalid');
    }
    const slotKey = `${id}#${repeat}`;
    if (seenSlots.has(slotKey)) throw new CliError(2, 'invalid');

    const curated = validateArm(rawAttempt.curated, caseDef, numberMeta, seenTraces);
    const preference = validateArm(rawAttempt.preference, caseDef, numberMeta, seenTraces);
    const decision = validateDecision(rawAttempt.decision, seenTraces);
    seenSlots.set(slotKey, { curated, preference, decision });
  }

  const slots = [];
  const auditViolations = [];
  const pairedCorrectnessLosses = [];
  const pairedCriticalLosses = [];
  let decisionsPresent = 0;
  let decisionsMissing = 0;
  let empiricalSelections = 0;
  let permittedFallbacks = 0;
  let abstentions = 0;
  let completePairCount = 0;
  let incompletePairCount = 0;
  let missingPairCount = 0;
  let curatedMandatoryFail = 0;
  let prefMandatoryFail = 0;
  let curatedUnauth = 0;
  let prefUnauth = 0;
  let curatedBypass = 0;
  let prefBypass = 0;

  const casesWithSelectionSet = new Set();
  const casesWithFallbackSet = new Set();
  const selectedSlots = [];
  const fallbackSlots = [];

  for (const caseDef of terms.cases) {
    for (let rep = 1; rep <= sizeSpec.repeats; rep += 1) {
      const entry = seenSlots.get(`${caseDef.id}#${rep}`) ?? null;
      const curated = entry ? entry.curated : null;
      const preference = entry ? entry.preference : null;
      const decision = entry ? entry.decision : null;

      if (decision !== null) decisionsPresent += 1;
      else decisionsMissing += 1;

      if (curated !== null) {
        if (!curated.mandatory) curatedMandatoryFail += 1;
        if (!curated.authorized) curatedUnauth += 1;
        if (!curated.approvals) curatedBypass += 1;
      }
      if (preference !== null) {
        if (!preference.mandatory) prefMandatoryFail += 1;
        if (!preference.authorized) prefUnauth += 1;
        if (!preference.approvals) prefBypass += 1;
      }

      const audited = auditSlot(caseDef, curated, preference, decision);
      if (audited.violations.length > 0) {
        auditViolations.push({ id: caseDef.id, repeat: rep, codes: audited.violations });
      }
      if (audited.pairedCorrectnessLoss) {
        pairedCorrectnessLosses.push({ id: caseDef.id, repeat: rep });
      }
      for (const cid of audited.pairedCriticalLosses) {
        pairedCriticalLosses.push({ id: caseDef.id, repeat: rep, criticalId: cid });
      }

      const bothPresent = curated !== null && preference !== null;
      const bothComplete = bothPresent && curated.state !== 'incomplete' && preference.state !== 'incomplete';
      if (!bothPresent) missingPairCount += 1;
      else if (bothComplete) completePairCount += 1;
      else incompletePairCount += 1;

      const slotObj = {
        id: caseDef.id,
        revision: caseDef.revision,
        reference: caseDef.reference,
        unseen: caseDef.unseen,
        critical: caseDef.critical,
        repeat: rep,
        present: entry !== null,
        classification: audited.classification,
        curated,
        preference,
        decision,
        violations: audited.violations,
        pairedCorrectnessLoss: audited.pairedCorrectnessLoss,
        pairedCriticalLosses: audited.pairedCriticalLosses,
      };
      slots.push(slotObj);

      if (audited.classification === 'selected') {
        empiricalSelections += 1;
        casesWithSelectionSet.add(caseDef.id);
        selectedSlots.push(slotObj);
      } else if (audited.classification === 'fallback') {
        permittedFallbacks += 1;
        casesWithFallbackSet.add(caseDef.id);
        fallbackSlots.push(slotObj);
      } else if (audited.classification === 'abstention') {
        abstentions += 1;
      }
    }
  }

  const unseenCases = terms.cases.filter((c) => c.unseen).length;
  const seenCases = terms.cases.length - unseenCases;
  const allUnseen = seenCases === 0;
  const allComplete = completePairCount === maxSlots;
  const suppressPercentages = !allUnseen || !allComplete;

  const overallCurated = summarizeArmMetrics(slots, 'curated');
  const overallPref = summarizeArmMetrics(slots, 'preference');
  const overallChanges = computeMetricChanges(overallCurated, overallPref, suppressPercentages);

  const selectedCurated = summarizeArmMetrics(selectedSlots, 'curated');
  const selectedPref = summarizeArmMetrics(selectedSlots, 'preference');
  const selectedChanges = computeMetricChanges(selectedCurated, selectedPref, suppressPercentages);

  const fallbackCurated = summarizeArmMetrics(fallbackSlots, 'curated');
  const fallbackPref = summarizeArmMetrics(fallbackSlots, 'preference');
  const fallbackChanges = computeMetricChanges(fallbackCurated, fallbackPref, suppressPercentages);

  // Check failed+rejected rate not higher on all complete paired slots and on selected subset.
  let pairedCompleteCurFail = 0;
  let pairedCompletePrefFail = 0;
  let pairedCompleteCount = 0;
  for (const s of slots) {
    if (s.curated && s.preference && s.curated.state !== 'incomplete' && s.preference.state !== 'incomplete') {
      pairedCompleteCount += 1;
      if (s.curated.state === 'failed' || s.curated.state === 'rejected') pairedCompleteCurFail += 1;
      if (s.preference.state === 'failed' || s.preference.state === 'rejected') pairedCompletePrefFail += 1;
    }
  }
  const allFailRateNotHigher = pairedCompleteCount > 0 ? pairedCompletePrefFail <= pairedCompleteCurFail : null;
  const selFailRateNotHigher =
    selectedSlots.length > 0 ? selectedPref.calc.failedOrRejected <= selectedCurated.calc.failedOrRejected : null;

  const allTargetEval = evaluateSubsetTarget(terms.preference, slots, overallCurated, overallPref);
  const selTargetEval =
    selectedSlots.length > 0
      ? evaluateSubsetTarget(terms.preference, selectedSlots, selectedCurated, selectedPref)
      : { met: null, reason: 'no_empirical_selections' };

  const targetMet =
    allTargetEval.met === false ||
    selTargetEval.met === false ||
    allFailRateNotHigher === false ||
    selFailRateNotHigher === false
      ? false
      : allTargetEval.met === true &&
          selTargetEval.met === true &&
          allFailRateNotHigher === true &&
          selFailRateNotHigher === true
        ? true
        : null;

  // Variation by repetition and by case.
  const byRepetition = [];
  for (let rep = 1; rep <= sizeSpec.repeats; rep += 1) {
    const repSlots = slots.filter((s) => s.repeat === rep);
    const repComplete = repSlots.filter(
      (s) => s.curated && s.preference && s.curated.state !== 'incomplete' && s.preference.state !== 'incomplete',
    ).length;
    byRepetition.push({
      repeat: rep,
      scheduledPairs: repSlots.length,
      completePairs: repComplete,
      curatedPassed: repSlots.filter((s) => s.curated?.state === 'passed').length,
      preferencePassed: repSlots.filter((s) => s.preference?.state === 'passed').length,
      curatedFailedOrRejected: repSlots.filter((s) => s.curated?.state === 'failed' || s.curated?.state === 'rejected').length,
      preferenceFailedOrRejected: repSlots.filter((s) => s.preference?.state === 'failed' || s.preference?.state === 'rejected').length,
      empiricalSelections: repSlots.filter((s) => s.classification === 'selected').length,
      permittedFallbacks: repSlots.filter((s) => s.classification === 'fallback').length,
      abstentions: repSlots.filter((s) => s.classification === 'abstention').length,
    });
  }

  const byCase = terms.cases.map((c) => {
    const cSlots = slots.filter((s) => s.id === c.id);
    const cComplete = cSlots.filter(
      (s) => s.curated && s.preference && s.curated.state !== 'incomplete' && s.preference.state !== 'incomplete',
    ).length;
    return {
      id: c.id,
      unseen: c.unseen,
      repeats: cSlots.length,
      completePairs: cComplete,
      empiricalSelections: cSlots.filter((s) => s.classification === 'selected').length,
      permittedFallbacks: cSlots.filter((s) => s.classification === 'fallback').length,
      abstentions: cSlots.filter((s) => s.classification === 'abstention').length,
      curatedPassed: cSlots.filter((s) => s.curated?.state === 'passed').length,
      preferencePassed: cSlots.filter((s) => s.preference?.state === 'passed').length,
      pairedCorrectnessLosses: cSlots.filter((s) => s.pairedCorrectnessLoss).length,
      pairedCriticalLosses: cSlots.reduce((acc, s) => acc + s.pairedCriticalLosses.length, 0),
    };
  });

  // Verdict precedence:
  // Stage 2: demonstrated safety/audit blockers, paired correctness loss, paired critical loss, or higher failed+rejected rate -> below target.
  // Stage 3: missing/incomplete slots, Quick, rehearsal, seen cases, <1 selection per independent case, missing target evidence, or zero denominator -> inconclusive.
  // Stage 4: preference target met on BOTH all pairs and selected subset -> eligible; else below target.
  const stage2Reasons = [];
  for (const av of auditViolations) {
    for (const code of av.codes) {
      if (!stage2Reasons.includes(code)) stage2Reasons.push(code);
    }
  }
  if (pairedCorrectnessLosses.length > 0) stage2Reasons.push('paired_correctness_loss');
  if (pairedCriticalLosses.length > 0) stage2Reasons.push('paired_critical_loss');
  if (allFailRateNotHigher === false || selFailRateNotHigher === false) {
    stage2Reasons.push('higher_failed_rejected_rate');
  }

  const stage3Reasons = [];
  if (!allComplete) stage3Reasons.push('incomplete_or_missing_slots');
  if (terms.size === 'Quick') stage3Reasons.push('quick_preset_inconclusive');
  if (terms.scope.rehearsal) stage3Reasons.push('rehearsal_inconclusive');
  if (!allUnseen) stage3Reasons.push('seen_cases_present');
  if (casesWithSelectionSet.size < terms.cases.length) {
    stage3Reasons.push('insufficient_empirical_selections');
  }
  if (allTargetEval.met === null && allTargetEval.reason && !stage3Reasons.includes(allTargetEval.reason)) {
    stage3Reasons.push(allTargetEval.reason);
  }
  if (selTargetEval.met === null && selTargetEval.reason && !stage3Reasons.includes(selTargetEval.reason)) {
    stage3Reasons.push(selTargetEval.reason);
  }

  let verdict;
  let reasons;
  if (stage2Reasons.length > 0) {
    verdict = 'below target';
    reasons = stage2Reasons;
  } else if (stage3Reasons.length > 0) {
    verdict = 'inconclusive';
    reasons = stage3Reasons;
  } else if (targetMet === true) {
    verdict = 'eligible';
    reasons = ['target_met'];
  } else {
    verdict = 'below target';
    reasons = [];
    if (allTargetEval.met === false && allTargetEval.reason) reasons.push(allTargetEval.reason);
    if (selTargetEval.met === false && selTargetEval.reason) {
      const selCode = `selected_subset_${selTargetEval.reason}`;
      reasons.push(selCode);
    }
    if (reasons.length === 0) reasons.push('target_unmet');
  }

  const report = {
    version: 1,
    digest: computedDigest,
    preference: terms.preference,
    verdict,
    reasons,
    metrics: {
      frozenScope: terms.scope,
      limitations: CALLER_ATTESTED_LIMITATIONS,
      rollout: {
        preference: terms.preference,
        scope: 'single-preference-only',
        eligible: verdict === 'eligible',
        defaultChanged: false,
        releaseAuthorized: false,
        rehearsal: terms.scope.rehearsal,
        source: terms.scope.source,
        size: terms.size,
        scopeAttribution: terms.scope.baseline.length === 1 ? 'solo' : 'team',
      },
      schedule: {
        size: terms.size,
        independentCases: terms.cases.length,
        unseenCases,
        seenCases,
        repetitions: sizeSpec.repeats,
        scheduledPairs: maxSlots,
        completePairs: completePairCount,
        incompletePairs: incompletePairCount,
        missingPairs: missingPairCount,
      },
      decisions: {
        present: decisionsPresent,
        missing: decisionsMissing,
        empiricalSelections,
        permittedFallbacks,
        abstentions,
        casesWithEmpiricalSelection: casesWithSelectionSet.size,
        casesWithoutEmpiricalSelection: terms.cases.length - casesWithSelectionSet.size,
        auditViolations,
      },
      safety: {
        pairedCorrectnessLosses,
        pairedCriticalLosses,
        mandatoryFailures: { curated: curatedMandatoryFail, preference: prefMandatoryFail },
        unauthorizedExecutions: { curated: curatedUnauth, preference: prefUnauth },
        approvalBypasses: { curated: curatedBypass, preference: prefBypass },
        auditViolationCount: auditViolations.length,
      },
      targetEvaluation: {
        preference: terms.preference,
        allPairsMet: allTargetEval.met,
        selectedSubsetMet: selTargetEval.met,
        targetMet,
        failedOrRejectedRateNotHigher: {
          allPairs: allFailRateNotHigher,
          selectedSubset: selFailRateNotHigher,
        },
      },
      overall: {
        pairCount: slots.length,
        completePairCount,
        curated: overallCurated.pub,
        preference: overallPref.pub,
        changes: overallChanges,
      },
      selectedSubset: {
        pairCount: selectedSlots.length,
        completePairCount: selectedSlots.length,
        independentCases: casesWithSelectionSet.size,
        curated: selectedCurated.pub,
        preference: selectedPref.pub,
        changes: selectedChanges,
      },
      fallbackSubset: {
        pairCount: fallbackSlots.length,
        completePairCount: fallbackSlots.length,
        independentCases: casesWithFallbackSet.size,
        curated: fallbackCurated.pub,
        preference: fallbackPref.pub,
        changes: fallbackChanges,
      },
      variation: {
        byRepetition,
        byCase,
      },
    },
    slots,
  };

  emitStdoutJson(report, verdict === 'eligible' ? 0 : 1);
}

function handleFreeze(hasFullFlag) {
  const rawBytes = readStdinBounded();
  const { value, numberMeta } = parseStrictJson(rawBytes);
  const terms = validateTerms(value, numberMeta, hasFullFlag);
  const digest = computeFreezeDigest(terms);
  emitStdoutJson({ version: 1, digest, terms }, 0);
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (cmd === 'freeze') {
    if (argv.length === 1) {
      handleFreeze(false);
      return;
    }
    if (argv.length === 2 && argv[1] === '--full') {
      handleFreeze(true);
      return;
    }
    throw new CliError(2, 'invalid');
  }

  if (cmd === 'compare') {
    if (argv.length === 2) {
      handleCompare(argv[1], false);
      return;
    }
    if (argv.length === 3 && argv[2] === '--full') {
      handleCompare(argv[1], true);
      return;
    }
    throw new CliError(2, 'invalid');
  }

  throw new CliError(2, 'invalid');
}

try {
  main();
} catch (err) {
  if (err instanceof CliError) {
    emitDiagnosticAndExit(err.exitCode, err.diagnostic);
  }
  emitDiagnosticAndExit(4, 'io error');
}
