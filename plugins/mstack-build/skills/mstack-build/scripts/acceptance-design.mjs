#!/usr/bin/env node
// Deterministic acceptance-design packet validator and digester (Node.js built-ins, stdin only).
//   node <skill-folder>/scripts/acceptance-design.mjs request < request.json
//   node <skill-folder>/scripts/acceptance-design.mjs return < return.json
import { createHash, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_DEPTH = 16;
const MAX_ARRAY_LEN = 128;
const MAX_STRING_BYTES = 8192;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const USAGE_MSG = 'Usage: node acceptance-design.mjs <request|return>\n';
const INVALID_MSG = 'Invalid input.\n';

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

function isLiteralVersionOne(val) {
  if (val instanceof JsonNumber) return val.raw === '1';
  return typeof val === 'number' && val === 1;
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
  for (const k of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return false;
  }
  return true;
}

function isCanonicalPositiveInt(str) {
  if (!/^[1-9]\d*$/.test(str)) return false;
  return BigInt(str) <= MAX_SAFE;
}

function isCanonicalScenarioId(val) {
  if (typeof val !== 'string') return false;
  const match = val.match(/^R([1-9]\d*)-S([1-9]\d*)$/);
  if (!match) return false;
  return isCanonicalPositiveInt(match[1]) && isCanonicalPositiveInt(match[2]);
}

function isNonblankBoundedString(val) {
  if (typeof val !== 'string') return false;
  if (val.trim().length === 0) return false;
  return Buffer.byteLength(val, 'utf8') <= MAX_STRING_BYTES;
}

// Strict RFC 8259 JSON parser enforcing max depth, max array length, max UTF-8 string bytes,
// unique object keys (including equivalent Unicode escapes), and valid Unicode scalar values.
// numberMode: 'ordinary' (plain JS numbers), 'raw' (JsonNumber tokens), or 'version1' (literal raw 1 only, yielding JS number 1).
function parseStrictJsonInternal(text, numberMode) {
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
        if (Buffer.byteLength(out, 'utf8') > MAX_STRING_BYTES) throw new InputError();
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
      if (out.length > MAX_STRING_BYTES) throw new InputError();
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
    if (numberMode === 'version1') {
      if (rawSlice !== '1') throw new InputError();
      return 1;
    }
    return numberMode === 'raw' ? new JsonNumber(rawSlice, num) : num;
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
      if (arr.length > MAX_ARRAY_LEN) throw new InputError();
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

export function parseStrictJson(text) {
  return parseStrictJsonInternal(text, 'ordinary');
}

export function parseVersionedJson(text) {
  return parseStrictJsonInternal(text, 'version1');
}

export function validateRequestPacket(raw) {
  if (!hasExactKeys(raw, ['version', 'scenarios', 'interfaces', 'environment'])) {
    throw new InputError();
  }
  if (!isLiteralVersionOne(raw.version)) throw new InputError();
  if (!Array.isArray(raw.scenarios) || raw.scenarios.length < 1 || raw.scenarios.length > MAX_ARRAY_LEN) {
    throw new InputError();
  }
  if (!Array.isArray(raw.interfaces) || raw.interfaces.length > MAX_ARRAY_LEN) {
    throw new InputError();
  }
  if (!Array.isArray(raw.environment) || raw.environment.length > MAX_ARRAY_LEN) {
    throw new InputError();
  }

  const seenIds = new Set();
  const scenarios = [];
  for (const item of raw.scenarios) {
    if (!hasExactKeys(item, ['id', 'text'])) throw new InputError();
    if (!isCanonicalScenarioId(item.id)) throw new InputError();
    if (seenIds.has(item.id)) throw new InputError();
    if (!isNonblankBoundedString(item.text)) throw new InputError();
    seenIds.add(item.id);
    scenarios.push({ id: item.id, text: item.text });
  }

  const interfaces = [];
  for (const entry of raw.interfaces) {
    if (!isNonblankBoundedString(entry)) throw new InputError();
    interfaces.push(entry);
  }

  const environment = [];
  for (const entry of raw.environment) {
    if (!isNonblankBoundedString(entry)) throw new InputError();
    environment.push(entry);
  }

  const request = {
    version: 1,
    scenarios,
    interfaces,
    environment,
  };
  const compact = JSON.stringify(request);
  const digest = createHash('sha256').update(compact, 'utf8').digest('hex');
  const minResult = {
    version: 1,
    digest,
    cases: scenarios.map((s) => ({ id: s.id, input: 'x', expected: 'y' })),
  };
  const minCombinedBytes = Buffer.byteLength(JSON.stringify({ request, result: minResult }), 'utf8');
  if (minCombinedBytes > MAX_STDIN_BYTES) throw new InputError();
  return { digest, request };
}

export function validateReturnPacket(raw) {
  if (!hasExactKeys(raw, ['request', 'result'])) throw new InputError();
  const { digest: expectedDigest, request } = validateRequestPacket(raw.request);
  const res = raw.result;
  if (!hasExactKeys(res, ['version', 'digest', 'cases'])) throw new InputError();
  if (!isLiteralVersionOne(res.version)) throw new InputError();
  if (typeof res.digest !== 'string' || !/^[0-9a-f]{64}$/.test(res.digest)) throw new InputError();
  if (!timingSafeEqual(Buffer.from(res.digest, 'utf8'), Buffer.from(expectedDigest, 'utf8'))) {
    throw new InputError();
  }
  if (!Array.isArray(res.cases) || res.cases.length !== request.scenarios.length || res.cases.length > MAX_ARRAY_LEN) {
    throw new InputError();
  }

  const approvedIds = new Set(request.scenarios.map((s) => s.id));
  const seenCaseIds = new Set();
  for (const item of res.cases) {
    if (!hasExactKeys(item, ['id', 'input', 'expected'])) throw new InputError();
    if (!isCanonicalScenarioId(item.id)) throw new InputError();
    if (!approvedIds.has(item.id) || seenCaseIds.has(item.id)) throw new InputError();
    if (!isNonblankBoundedString(item.input)) throw new InputError();
    if (!isNonblankBoundedString(item.expected)) throw new InputError();
    seenCaseIds.add(item.id);
  }

  if (seenCaseIds.size !== approvedIds.size) throw new InputError();
  return { digest: expectedDigest, count: res.cases.length };
}

async function readStdinBounded() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) {
      throw new InputError();
    }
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
  const argv = process.argv.slice(2);
  if (argv.length !== 1 || (argv[0] !== 'request' && argv[0] !== 'return')) {
    process.stderr.write(USAGE_MSG);
    process.exitCode = 2;
    return;
  }

  try {
    const text = await readStdinBounded();
    const parsed = parseStrictJsonInternal(text, 'raw');
    const out = argv[0] === 'request'
      ? validateRequestPacket(parsed)
      : validateReturnPacket(parsed);
    process.stdout.write(`${JSON.stringify(out)}\n`);
    process.exitCode = 0;
  } catch {
    process.stderr.write(INVALID_MSG);
    process.exitCode = 1;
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
