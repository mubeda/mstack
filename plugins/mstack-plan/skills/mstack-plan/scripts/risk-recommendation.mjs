#!/usr/bin/env node
// Deterministic task risk classifier and profile advisor (Node.js built-ins, stdin only).
//   node <skill-folder>/scripts/risk-recommendation.mjs < task.json
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_STDIN_BYTES = 64 * 1024;
const MAX_DEPTH = 16;
const INVALID_MSG = 'Invalid input.\n';

export const FACTOR_NAMES = Object.freeze([
  'ambiguity',
  'components',
  'dependencies',
  'reversibility',
  'consequences',
  'coverage',
  'persistence',
  'compatibility',
  'concurrency',
  'distributed',
]);

const FACTOR_SET = new Set(FACTOR_NAMES);
const VALID_LEVELS = new Set(['low', 'elevated', 'high', 'unknown']);
const ENVELOPE_KEYS = new Set(['version', 'disjoint', 'factors']);

const PROFILE_GUIDANCE = Object.freeze({
  Express: Object.freeze({
    review: 'Independent review with focused inspection and concise reports. Retain mandatory, fallback and approval rules and omit only optional documents or agents.',
    verification: 'Focused inspection, acceptance criteria and focused tests. Reuse current facts and settled choices and retain all mandatory requirements.',
  }),
  Standard: Object.freeze({
    review: 'Independent review. Optional specification, plan and review specialization when selected or otherwise required, preserving fallback and approval rules.',
    verification: 'Inspection, acceptance criteria and focused tests. Optional independent acceptance tests when selected or otherwise required, retaining all mandatory requirements.',
  }),
  Rigorous: Object.freeze({
    review: 'Independent review with required specification, plan and review specialization. Disclose gaps and preserve fallback and approval rules.',
    verification: 'Inspection, acceptance criteria, focused tests, extended regression and failure/recovery analysis. Recommend independent acceptance tests and retain all mandatory requirements.',
  }),
  Critical: Object.freeze({
    review: 'Independent review with required specification, plan and review specialization. Disclose gaps, block any unmet required check and preserve fallback and approval rules.',
    verification: 'Inspection, acceptance criteria, focused tests, extended regression and failure/recovery analysis. Require independent acceptance tests when explicitly enabled and available, disclose gaps, block any unmet required check and retain all mandatory requirements.',
  }),
});

class InputError extends Error {
  constructor() {
    super('Invalid input');
  }
}

class JsonNumber {
  constructor(raw, value) {
    this.raw = raw;
    this.value = value;
  }
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

// Strict RFC 8259 JSON parser enforcing max depth, unique object keys (including
// equivalent Unicode escapes), valid Unicode scalar values, and raw number tokens.
function parseStrictJson(text) {
  if (typeof text !== 'string') throw new InputError();
  const len = text.length;
  let pos = 0;
  let depth = 0;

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
    if (pos + 4 > len) throw new InputError();
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = text.charCodeAt(pos + i);
      let d;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else throw new InputError();
      code = (code << 4) | d;
    }
    pos += 4;
    return code;
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) throw new InputError();
    pos += 1;
    let out = '';
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return out;
      }
      if (c < 0x20) throw new InputError();
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) throw new InputError();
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
                throw new InputError();
              }
              pos += 2;
              const low = parseHex4();
              if (low < 0xdc00 || low > 0xdfff) throw new InputError();
              out += String.fromCharCode(unit, low);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              throw new InputError();
            } else {
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            throw new InputError();
        }
      } else {
        out += text[pos];
        pos += 1;
      }
    }
    throw new InputError();
  }

  function parseNumber() {
    const start = pos;
    if (text.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) throw new InputError();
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
      throw new InputError();
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len) throw new InputError();
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) throw new InputError();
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
      if (pos >= len) throw new InputError();
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) throw new InputError();
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    }
    const rawSlice = text.slice(start, pos);
    const num = Number(rawSlice);
    if (!Number.isFinite(num)) throw new InputError();
    return new JsonNumber(rawSlice, num);
  }

  function parseArray() {
    pos += 1;
    depth += 1;
    if (depth > MAX_DEPTH) throw new InputError();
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
      skipWs();
      if (pos >= len) throw new InputError();
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x5d) {
        pos += 1;
        depth -= 1;
        return arr;
      } else {
        throw new InputError();
      }
    }
  }

  function parseObject() {
    pos += 1;
    depth += 1;
    if (depth > MAX_DEPTH) throw new InputError();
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
      if (pos >= len || text.charCodeAt(pos) !== 0x22) throw new InputError();
      const key = parseString();
      if (seen.has(key)) throw new InputError();
      seen.add(key);
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) throw new InputError();
      pos += 1;
      skipWs();
      obj[key] = parseValue();
      skipWs();
      if (pos >= len) throw new InputError();
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x7d) {
        pos += 1;
        depth -= 1;
        return obj;
      } else {
        throw new InputError();
      }
    }
  }

  function parseValue() {
    skipWs();
    if (pos >= len) throw new InputError();
    const c = text.charCodeAt(pos);
    if (c === 0x7b) return parseObject();
    if (c === 0x5b) return parseArray();
    if (c === 0x22) return parseString();
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) return parseNumber();
    if (text.startsWith('true', pos)) { pos += 4; return true; }
    if (text.startsWith('false', pos)) { pos += 5; return false; }
    if (text.startsWith('null', pos)) { pos += 4; return null; }
    throw new InputError();
  }

  skipWs();
  const value = parseValue();
  skipWs();
  if (pos !== len) throw new InputError();
  return value;
}

export function classifyTask(raw) {
  if (!isPlainObject(raw)) throw new InputError();
  const topKeys = Object.keys(raw);
  if (topKeys.length !== ENVELOPE_KEYS.size) throw new InputError();
  for (const key of topKeys) {
    if (!ENVELOPE_KEYS.has(key)) throw new InputError();
  }

  const versionOk = raw.version instanceof JsonNumber
    ? raw.version.raw === '1'
    : typeof raw.version === 'number' && raw.version === 1;
  if (!versionOk) throw new InputError();
  if (typeof raw.disjoint !== 'boolean') throw new InputError();
  if (!isPlainObject(raw.factors)) throw new InputError();

  for (const key of Object.keys(raw.factors)) {
    if (!FACTOR_SET.has(key)) throw new InputError();
  }

  const factors = {};
  for (const name of FACTOR_NAMES) {
    const val = Object.prototype.hasOwnProperty.call(raw.factors, name) ? raw.factors[name] : undefined;
    factors[name] = typeof val === 'string' && VALID_LEVELS.has(val) ? val : 'unknown';
  }

  let profile;
  let deciding;

  const critRevCons = factors.reversibility === 'high' && factors.consequences === 'high';
  const compElevated = factors.components !== 'low';
  const distElevated = factors.distributed !== 'low';
  const critPersist = factors.persistence === 'high' && (compElevated || distElevated);

  if (critRevCons || critPersist) {
    profile = 'Critical';
    const matched = new Set();
    if (critRevCons) {
      matched.add('reversibility');
      matched.add('consequences');
    }
    if (critPersist) {
      matched.add('persistence');
      if (compElevated) matched.add('components');
      if (distElevated) matched.add('distributed');
    }
    deciding = FACTOR_NAMES.filter((name) => matched.has(name));
  } else if (
    FACTOR_NAMES.some((name) => factors[name] === 'high')
    || factors.reversibility === 'unknown'
    || factors.consequences === 'unknown'
  ) {
    profile = 'Rigorous';
    deciding = FACTOR_NAMES.filter(
      (name) => factors[name] === 'high'
        || ((name === 'reversibility' || name === 'consequences') && factors[name] === 'unknown'),
    );
  } else if (FACTOR_NAMES.some((name) => factors[name] === 'elevated' || factors[name] === 'unknown')) {
    profile = 'Standard';
    deciding = FACTOR_NAMES.filter((name) => factors[name] === 'elevated' || factors[name] === 'unknown');
  } else {
    profile = 'Express';
    deciding = [...FACTOR_NAMES];
  }

  const layout = raw.disjoint ? 'Workflow' : 'Single';
  const guidance = PROFILE_GUIDANCE[profile];

  return {
    version: 1,
    profile,
    layout,
    factors,
    deciding,
    review: guidance.review,
    verification: guidance.verification,
  };
}

async function readStdinBounded() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) throw new InputError();
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(combined);
  } catch {
    throw new InputError();
  }
}

async function runCli() {
  if (process.argv.slice(2).length !== 0) {
    process.stderr.write(INVALID_MSG);
    process.exitCode = 2;
    return;
  }
  try {
    const text = await readStdinBounded();
    const parsed = parseStrictJson(text);
    const result = classifyTask(parsed);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = 0;
  } catch {
    process.stderr.write(INVALID_MSG);
    process.exitCode = 2;
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isMain()) {
  runCli();
}
