#!/usr/bin/env node
// Freeze a sanitized regression case and current skill snapshot, and verify baseline run receipts (increment 7B).
// Usage:
//   node regression-receipt.mjs freeze <case-dir> <snapshot-dir> < freeze.json
//   node regression-receipt.mjs verify <case-dir> <snapshot-dir> <retained-terms-digest> < verify.json
// Standalone Node.js 18+ built-ins only. Read-only: performs no writes, installs, execution, extraction, or dispatch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_JSON_DEPTH = 16;
const MAX_TREE_DEPTH = 16;
const MAX_TREE_ENTRIES = 4096;
const MAX_REL_PATH_BYTES = 1024;
const MAX_TREE_BYTES = 32 * 1024 * 1024;
const MAX_ASSERTIONS = 64;
const MAX_SKILL_LEN = 64;
const MAX_GRADER_BODY_BYTES = 2048;
const MAX_EVIDENCE_BYTES = 2048;
const PASS_RATE_TOLERANCE = 1e-9;

const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ASSERTION_ID_RE = /^a[0-9]{2}$/;
const GRADER_FILE_RE = /^([0-9]{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const EXCLUDED_DIR_NAMES = new Set(['.git', 'node_modules']);

const FREEZE_KEYS = ['version', 'skill', 'contract', 'assertions', 'authorized', 'sanitized', 'reviewed'];
const VERIFY_KEYS = ['version', 'terms', 'termsDigest', 'run'];
const TERMS_KEYS = ['version', 'skill', 'assertions', 'contract', 'caseDigest', 'snapshotDigest'];
const RUN_KEYS = ['version', 'caseDigest', 'snapshotDigest', 'termsDigest', 'confirmed', 'method', 'grading'];
const GRADING_KEYS = ['expectations', 'summary'];
const EXPECTATION_KEYS = ['text', 'passed', 'evidence'];
const SUMMARY_KEYS = ['passed', 'failed', 'total', 'pass_rate'];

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

function utf8Compare(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort(utf8Compare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function computeTermsDigest(terms) {
  return sha256Hex(Buffer.from(canonicalJson(['mstack-regression-7b-v1', terms]), 'utf8'));
}

function computeGradingDigest(method, grading) {
  return sha256Hex(Buffer.from(canonicalJson(['mstack-regression-grading-7b-v1', method, grading]), 'utf8'));
}

function assertCanonicalNonNegInt(obj, key, numberMeta) {
  const raw = getRawNumber(numberMeta, obj, key);
  const val = obj[key];
  if (typeof raw !== 'string' || !CANONICAL_INT_RE.test(raw) || !Number.isSafeInteger(val) || val < 0) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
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
    throw new CliError(3, 'blocked');
  }
  return Buffer.concat(chunks, total);
}

function parseStrictJson(rawBytes) {
  if (rawBytes.length === 0 || rawBytes.length > MAX_STDIN_BYTES) {
    throw new CliError(2, 'invalid');
  }
  if (rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf) {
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
      if (ch < 0x20) throw new CliError(2, 'invalid');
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
              if (u2 < 0xdc00 || u2 > 0xdfff) throw new CliError(2, 'invalid');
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
      const parsed = parseValue(depth + 1);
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
      const parsed = parseValue(depth + 1);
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
    if (pos >= len) throw new CliError(2, 'invalid');
    const ch = text.charCodeAt(pos);
    if (ch === 0x7b) return { value: parseObject(depth), rawNumber: null };
    if (ch === 0x5b) return { value: parseArray(depth), rawNumber: null };
    if (ch === 0x22) return { value: parseString(), rawNumber: null };
    if (ch === 0x74) {
      if (text.slice(pos, pos + 4) !== 'true') throw new CliError(2, 'invalid');
      pos += 4;
      return { value: true, rawNumber: null };
    }
    if (ch === 0x66) {
      if (text.slice(pos, pos + 5) !== 'false') throw new CliError(2, 'invalid');
      pos += 5;
      return { value: false, rawNumber: null };
    }
    if (ch === 0x6e) {
      if (text.slice(pos, pos + 4) !== 'null') throw new CliError(2, 'invalid');
      pos += 4;
      return { value: null, rawNumber: null };
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const n = parseNumber();
      return { value: n.value, rawNumber: n.raw };
    }
    throw new CliError(2, 'invalid');
  }

  skipWs();
  const root = parseValue(0);
  skipWs();
  if (pos !== len) throw new CliError(2, 'invalid');
  return { value: root.value, numberMeta };
}

function getRawNumber(numberMeta, container, key) {
  const m = numberMeta.get(container);
  return m ? m.get(key) : undefined;
}

function checkVersionFieldBeforeShape(obj, numberMeta) {
  if (!isPlainObject(obj) || !Object.hasOwn(obj, 'version')) return;
  const raw = getRawNumber(numberMeta, obj, 'version');
  if (typeof raw === 'string' && CANONICAL_INT_RE.test(raw)) {
    if (raw !== '1') {
      throw new CliError(3, 'unsupported version');
    }
  }
}

function assertCanonicalVersion1(obj, numberMeta) {
  if (!Object.hasOwn(obj, 'version')) throw new CliError(2, 'invalid');
  const raw = getRawNumber(numberMeta, obj, 'version');
  if (typeof raw !== 'string' || !CANONICAL_INT_RE.test(raw)) {
    throw new CliError(2, 'invalid');
  }
  if (raw !== '1' || obj.version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
}

function assertExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) throw new CliError(2, 'invalid');
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) throw new CliError(2, 'invalid');
  for (const k of expectedKeys) {
    if (!Object.hasOwn(obj, k)) throw new CliError(2, 'invalid');
  }
}

function validateSkillName(skill) {
  if (typeof skill !== 'string' || skill.length === 0 || skill.length > MAX_SKILL_LEN || !SKILL_NAME_RE.test(skill)) {
    throw new CliError(2, 'invalid');
  }
}

function validateAssertionsAndContract(assertions, contract) {
  if (!Array.isArray(assertions) || assertions.length < 1 || assertions.length > MAX_ASSERTIONS) {
    throw new CliError(2, 'invalid');
  }
  const seenA = new Set();
  for (const id of assertions) {
    if (typeof id !== 'string' || !ASSERTION_ID_RE.test(id) || seenA.has(id)) {
      throw new CliError(2, 'invalid');
    }
    seenA.add(id);
  }
  if (!Array.isArray(contract) || contract.length < 1 || contract.length > assertions.length) {
    throw new CliError(2, 'invalid');
  }
  const seenC = new Set();
  for (const id of contract) {
    if (typeof id !== 'string' || !seenA.has(id) || seenC.has(id)) {
      throw new CliError(2, 'invalid');
    }
    seenC.add(id);
  }
}

function statsMatch(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function dirStatsMatch(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function isUnavailableErr(err) {
  return (
    err &&
    (err.code === 'ENOENT' ||
      err.code === 'ENOTDIR' ||
      err.code === 'EACCES' ||
      err.code === 'EPERM')
  );
}

function normalizeRootArg(dirArg) {
  if (typeof dirArg !== 'string' || dirArg.length === 0 || dirArg.includes('\0')) {
    throw new CliError(2, 'invalid');
  }
  const parsedRoot = path.parse(dirArg).root;
  let cur = dirArg;
  while (true) {
    let end = cur.length;
    while (end > parsedRoot.length && (cur[end - 1] === '/' || (path.sep === '\\' && cur[end - 1] === '\\'))) {
      end -= 1;
    }
    cur = cur.slice(0, end);
    if (
      cur.length > parsedRoot.length + 2 &&
      (cur.endsWith('/.') || (path.sep === '\\' && cur.endsWith('\\.')))
    ) {
      cur = cur.slice(0, -2);
      continue;
    }
    break;
  }
  return cur;
}

function resolveRootDir(dirArg) {
  const normalizedArg = normalizeRootArg(dirArg);
  let lst;
  try {
    lst = fs.lstatSync(normalizedArg, { bigint: true });
  } catch (err) {
    if (isUnavailableErr(err)) throw new CliError(3, 'blocked');
    throw new CliError(2, 'invalid');
  }
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new CliError(2, 'invalid');
  }
  let realDir;
  try {
    realDir = fs.realpathSync(normalizedArg);
  } catch (err) {
    if (isUnavailableErr(err)) throw new CliError(3, 'blocked');
    throw new CliError(2, 'invalid');
  }
  let realStat;
  try {
    realStat = fs.lstatSync(realDir, { bigint: true });
  } catch (err) {
    if (isUnavailableErr(err)) throw new CliError(3, 'blocked');
    throw new CliError(2, 'invalid');
  }
  if (!realStat.isDirectory() || realStat.dev !== lst.dev || realStat.ino !== lst.ino) {
    throw new CliError(2, 'invalid');
  }
  return { dirArg, normalizedArg, argStat: lst, realDir, rootStat: realStat };
}

function isSameOrInside(parentReal, childReal) {
  const rel = path.relative(parentReal, childReal);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  return parts[0] !== '..';
}

function isStrictlyInside(parentReal, childPath) {
  const rel = path.relative(parentReal, childPath);
  if (rel === '' || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  return !parts.some((seg) => seg === '' || seg === '.' || seg === '..');
}

function assertDisjoint(realA, realB) {
  if (isSameOrInside(realA, realB) || isSameOrInside(realB, realA)) {
    throw new CliError(2, 'invalid');
  }
}

function readDirEntriesStrictUtf8(absDir, unavailableAsBlocked = false) {
  let rawEntries;
  try {
    rawEntries = fs.readdirSync(absDir, { encoding: 'buffer' });
  } catch (err) {
    if (unavailableAsBlocked && isUnavailableErr(err)) throw new CliError(3, 'blocked');
    throw new CliError(2, 'invalid');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const entries = [];
  const seenNames = new Set();
  for (const item of rawEntries) {
    const rawBuf = Buffer.isBuffer(item) ? item : Buffer.from(item, 'utf8');
    if (rawBuf.length === 0 || rawBuf.includes(0)) {
      throw new CliError(2, 'invalid');
    }
    let name;
    try {
      name = decoder.decode(rawBuf);
    } catch {
      throw new CliError(2, 'invalid');
    }
    if (hasLoneSurrogate(name) || Buffer.compare(Buffer.from(name, 'utf8'), rawBuf) !== 0 || seenNames.has(name)) {
      throw new CliError(2, 'invalid');
    }
    seenNames.add(name);
    entries.push({ name, rawBuf });
  }
  entries.sort((a, b) => Buffer.compare(a.rawBuf, b.rawBuf));
  return entries;
}

function hashDirectoryTree(rootInfo, options = {}) {
  const { realDir } = rootInfo;
  const rejectExcluded = options.rejectExcluded !== false;
  const requireValidUtf8Text = options.requireValidUtf8Text === true;
  const dirRecords = [];
  const fileRecords = [];
  const tuples = [];
  const fileContents = new Map();
  const relDirs = new Set();
  let entryCount = 0;
  let totalBytes = 0;
  const openFlags = fs.constants.O_RDONLY | (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);

  function walk(absDir, relPrefix, depth) {
    let preDirStat;
    try {
      preDirStat = fs.lstatSync(absDir, { bigint: true });
    } catch (err) {
      if (depth === 0 && isUnavailableErr(err)) throw new CliError(3, 'blocked');
      throw new CliError(2, 'invalid');
    }
    if (preDirStat.isSymbolicLink() || !preDirStat.isDirectory()) {
      throw new CliError(2, 'invalid');
    }
    if (relPrefix) relDirs.add(relPrefix);

    const entries = readDirEntriesStrictUtf8(absDir, true);
    dirRecords.push({ absDir, preDirStat, entries });

    for (const { name } of entries) {
      if (
        name.length === 0 ||
        name === '.' ||
        name === '..' ||
        name.includes('/') ||
        name.includes('\\') ||
        name.includes('\0') ||
        (rejectExcluded && EXCLUDED_DIR_NAMES.has(name))
      ) {
        throw new CliError(2, 'invalid');
      }
      const nextDepth = depth + 1;
      if (nextDepth > MAX_TREE_DEPTH) {
        throw new CliError(2, 'invalid');
      }
      entryCount += 1;
      if (entryCount > MAX_TREE_ENTRIES) {
        throw new CliError(2, 'invalid');
      }
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
      if (Buffer.byteLength(relPosix, 'utf8') > MAX_REL_PATH_BYTES) {
        throw new CliError(2, 'invalid');
      }
      const absChild = path.join(absDir, name);
      if (!isStrictlyInside(realDir, absChild)) {
        throw new CliError(2, 'invalid');
      }

      let preLstat;
      try {
        preLstat = fs.lstatSync(absChild, { bigint: true });
      } catch (err) {
        if (err && (err.code === 'EACCES' || err.code === 'EPERM')) throw new CliError(3, 'blocked');
        throw new CliError(2, 'invalid');
      }
      if (preLstat.isSymbolicLink()) {
        throw new CliError(2, 'invalid');
      }
      if (preLstat.isDirectory()) {
        walk(absChild, relPosix, nextDepth);
        continue;
      }
      if (!preLstat.isFile()) {
        throw new CliError(2, 'invalid');
      }

      let fd = -1;
      try {
        try {
          fd = fs.openSync(absChild, openFlags);
        } catch (err) {
          if (err && (err.code === 'EACCES' || err.code === 'EPERM')) throw new CliError(3, 'blocked');
          throw new CliError(2, 'invalid');
        }
        const preFstat = fs.fstatSync(fd, { bigint: true });
        if (!preFstat.isFile() || !statsMatch(preLstat, preFstat)) {
          throw new CliError(2, 'invalid');
        }
        if (preFstat.size < 0n || preFstat.size > BigInt(MAX_TREE_BYTES - totalBytes)) {
          throw new CliError(2, 'invalid');
        }

        const expectedSize = Number(preFstat.size);
        const chunks = [];
        const readBuf = Buffer.allocUnsafe(Math.min(Math.max(expectedSize, 1), 65536));
        let fileBytesRead = 0;
        while (true) {
          const n = fs.readSync(fd, readBuf, 0, readBuf.length, null);
          if (n === 0) break;
          fileBytesRead += n;
          if (totalBytes + fileBytesRead > MAX_TREE_BYTES) {
            throw new CliError(2, 'invalid');
          }
          chunks.push(Buffer.from(readBuf.subarray(0, n)));
        }
        const postFstat = fs.fstatSync(fd, { bigint: true });
        const postLstat = fs.lstatSync(absChild, { bigint: true });
        if (
          fileBytesRead !== expectedSize ||
          !postFstat.isFile() ||
          !postLstat.isFile() ||
          !statsMatch(preFstat, postFstat) ||
          !statsMatch(preFstat, postLstat)
        ) {
          throw new CliError(2, 'invalid');
        }
        totalBytes += fileBytesRead;
        const raw = Buffer.concat(chunks, fileBytesRead);
        if (requireValidUtf8Text) {
          if (raw.includes(0)) throw new CliError(2, 'invalid');
          try {
            new TextDecoder('utf-8', { fatal: true }).decode(raw);
          } catch {
            throw new CliError(2, 'invalid');
          }
        }
        const fileHash = sha256Hex(raw);
        tuples.push([relPosix, fileHash]);
        fileContents.set(relPosix, raw);
        fileRecords.push({ absChild, preFstat });
      } catch (err) {
        if (err instanceof CliError) throw err;
        if (err && (err.code === 'EACCES' || err.code === 'EPERM')) throw new CliError(3, 'blocked');
        throw new CliError(2, 'invalid');
      } finally {
        if (fd !== -1) {
          try { fs.closeSync(fd); } catch {}
        }
      }
    }
  }

  walk(realDir, '', 0);

  if (tuples.length === 0) {
    throw new CliError(2, 'invalid');
  }

  tuples.sort((a, b) => utf8Compare(a[0], b[0]));
  const digest = sha256Hex(Buffer.from(JSON.stringify(tuples), 'utf8'));
  return { rootInfo, digest, tuples, fileContents, relDirs, dirRecords, fileRecords };
}

function verifyTreesUnchanged(trees) {
  for (const tree of trees) {
    const { normalizedArg, argStat, realDir, rootStat } = tree.rootInfo;
    let curArgStat;
    let curRealDir;
    let curRootStat;
    try {
      curArgStat = fs.lstatSync(normalizedArg, { bigint: true });
      curRealDir = fs.realpathSync(normalizedArg);
      curRootStat = fs.lstatSync(realDir, { bigint: true });
    } catch {
      throw new CliError(2, 'invalid');
    }
    if (
      curArgStat.isSymbolicLink() ||
      !curArgStat.isDirectory() ||
      !dirStatsMatch(argStat, curArgStat) ||
      curRealDir !== realDir ||
      curRootStat.isSymbolicLink() ||
      !curRootStat.isDirectory() ||
      !dirStatsMatch(rootStat, curRootStat) ||
      curRootStat.dev !== curArgStat.dev ||
      curRootStat.ino !== curArgStat.ino
    ) {
      throw new CliError(2, 'invalid');
    }
  }
  if (trees.length === 2) {
    assertDisjoint(trees[0].rootInfo.realDir, trees[1].rootInfo.realDir);
  }
  for (const tree of trees) {
    for (const rec of tree.dirRecords) {
      let curStat;
      try {
        curStat = fs.lstatSync(rec.absDir, { bigint: true });
      } catch {
        throw new CliError(2, 'invalid');
      }
      if (curStat.isSymbolicLink() || !curStat.isDirectory() || !dirStatsMatch(rec.preDirStat, curStat)) {
        throw new CliError(2, 'invalid');
      }
      const curEntries = readDirEntriesStrictUtf8(rec.absDir, false);
      if (curEntries.length !== rec.entries.length) {
        throw new CliError(2, 'invalid');
      }
      for (let i = 0; i < curEntries.length; i += 1) {
        if (Buffer.compare(curEntries[i].rawBuf, rec.entries[i].rawBuf) !== 0) {
          throw new CliError(2, 'invalid');
        }
      }
    }
    for (const rec of tree.fileRecords) {
      let curStat;
      try {
        curStat = fs.lstatSync(rec.absChild, { bigint: true });
      } catch {
        throw new CliError(2, 'invalid');
      }
      if (curStat.isSymbolicLink() || !curStat.isFile() || !statsMatch(rec.preFstat, curStat)) {
        throw new CliError(2, 'invalid');
      }
    }
  }
}

function decodeStrictUtf8NoNul(buf) {
  if (!buf || buf.includes(0)) throw new CliError(2, 'invalid');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new CliError(2, 'invalid');
  }
}

function parseFrontmatterBlock(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) throw new CliError(2, 'invalid');
  return { fmRaw: m[1], body: text.slice(m[0].length) };
}

function validateSnapshotBinding(snapTree, expectedSkill) {
  const rawSkill = snapTree.fileContents.get('SKILL.md');
  if (!rawSkill) throw new CliError(2, 'invalid');
  const text = decodeStrictUtf8NoNul(rawSkill);
  const { fmRaw } = parseFrontmatterBlock(text);
  const lines = fmRaw.split(/\r?\n/);
  let foundName = null;
  for (const line of lines) {
    const m = line.match(/^([A-Za-z][\w-]*):[ \t]*(.*)$/);
    if (!m) continue;
    if (m[1] !== 'name') continue;
    if (foundName !== null) throw new CliError(2, 'invalid');
    let val = m[2].trim();
    if (/^(["']).*\1$/.test(val) && val.length >= 2) {
      val = val.slice(1, -1);
    } else if (/: |\s#/.test(val)) {
      throw new CliError(2, 'invalid');
    }
    foundName = val;
  }
  if (foundName !== expectedSkill) {
    throw new CliError(2, 'invalid');
  }
}

function validateCaseBinding(caseTree, caseRealDir, assertions) {
  const slug = path.basename(caseRealDir);
  if (!slug || slug.length > MAX_SKILL_LEN || !SKILL_NAME_RE.test(slug)) {
    throw new CliError(2, 'invalid');
  }

  // Exact ordered case.yaml grammar.
  const rawYaml = caseTree.fileContents.get('case.yaml');
  if (!rawYaml) throw new CliError(2, 'invalid');
  let yamlText = decodeStrictUtf8NoNul(rawYaml);
  if (yamlText.startsWith('\uFEFF')) throw new CliError(2, 'invalid');
  if (yamlText.endsWith('\r\n')) yamlText = yamlText.slice(0, -2);
  else if (yamlText.endsWith('\n')) yamlText = yamlText.slice(0, -1);
  const yamlLines = yamlText.split(/\r?\n/);
  if (yamlLines.length < 6) throw new CliError(2, 'invalid');
  if (yamlLines[0] !== 'schema_version: "1.1"') throw new CliError(2, 'invalid');
  if (yamlLines[1] !== `name: ${slug}`) throw new CliError(2, 'invalid');
  if (yamlLines[2] !== 'expected_outcome: |') throw new CliError(2, 'invalid');
  if (yamlLines[yamlLines.length - 2] !== 'context:') throw new CliError(2, 'invalid');
  if (yamlLines[yamlLines.length - 1] !== '  scaffold_script: place-files.sh') throw new CliError(2, 'invalid');
  for (let i = 3; i <= yamlLines.length - 3; i += 1) {
    const line = yamlLines[i];
    if (!line.startsWith('  ') || line.slice(2).trim().length === 0) {
      throw new CliError(2, 'invalid');
    }
  }

  // Nonempty prompt.md and place-files.sh.
  const rawPrompt = caseTree.fileContents.get('prompt.md');
  if (!rawPrompt || decodeStrictUtf8NoNul(rawPrompt).trim().length === 0) {
    throw new CliError(2, 'invalid');
  }
  const rawPlace = caseTree.fileContents.get('place-files.sh');
  if (!rawPlace || decodeStrictUtf8NoNul(rawPlace).trim().length === 0) {
    throw new CliError(2, 'invalid');
  }

  // graders/ directory with contiguous 01..NN-slug.md files, no nested subdirectories.
  if (!caseTree.relDirs.has('graders')) throw new CliError(2, 'invalid');
  for (const relDir of caseTree.relDirs) {
    if (relDir.startsWith('graders/')) throw new CliError(2, 'invalid');
  }

  const graders = [];
  const seenOrdinals = new Set();
  for (const [relPath, raw] of caseTree.fileContents.entries()) {
    if (!relPath.startsWith('graders/')) continue;
    const fileName = relPath.slice('graders/'.length);
    if (fileName.includes('/')) throw new CliError(2, 'invalid');
    const m = fileName.match(GRADER_FILE_RE);
    if (!m) throw new CliError(2, 'invalid');
    const ordinal = Number.parseInt(m[1], 10);
    if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > MAX_ASSERTIONS || seenOrdinals.has(ordinal)) {
      throw new CliError(2, 'invalid');
    }
    seenOrdinals.add(ordinal);
    graders.push({ ordinal, raw });
  }

  if (graders.length < 1 || graders.length > MAX_ASSERTIONS) {
    throw new CliError(2, 'invalid');
  }
  graders.sort((a, b) => a.ordinal - b.ordinal);
  if (assertions.length !== graders.length) {
    throw new CliError(2, 'invalid');
  }

  const graderTexts = [];
  const seenBodies = new Set();
  for (let i = 0; i < graders.length; i += 1) {
    const expectedOrdinal = i + 1;
    if (graders[i].ordinal !== expectedOrdinal) {
      throw new CliError(2, 'invalid');
    }
    const expectedId = `a${String(expectedOrdinal).padStart(2, '0')}`;
    if (assertions[i] !== expectedId) {
      throw new CliError(2, 'invalid');
    }
    const text = decodeStrictUtf8NoNul(graders[i].raw);
    const { fmRaw, body } = parseFrontmatterBlock(text);
    if (fmRaw.trim().length === 0) throw new CliError(2, 'invalid');
    const trimmed = body.trim();
    if (trimmed.length === 0 || Buffer.byteLength(trimmed, 'utf8') > MAX_GRADER_BODY_BYTES) {
      throw new CliError(2, 'invalid');
    }
    if (seenBodies.has(trimmed)) {
      throw new CliError(2, 'invalid');
    }
    seenBodies.add(trimmed);
    graderTexts.push(trimmed);
  }
  return graderTexts;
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

function emitStdoutJson(obj) {
  const payload = Buffer.from(`${JSON.stringify(obj)}\n`, 'utf8');
  try {
    writeAllSync(1, payload);
  } catch {
    try {
      writeAllSync(2, Buffer.from('output failure\n', 'utf8'));
    } catch {}
    process.exit(4);
  }
}

function emitDiagnosticAndExit(exitCode, diagnostic) {
  try {
    writeAllSync(2, Buffer.from(`${diagnostic}\n`, 'utf8'));
  } catch {}
  process.exit(exitCode);
}

function handleFreeze(caseDirArg, snapshotDirArg) {
  const rawStdin = readStdinBounded();
  const { value: input, numberMeta } = parseStrictJson(rawStdin);
  if (!isPlainObject(input)) throw new CliError(2, 'invalid');

  // Precedence: check unsupported canonical integer version before shape validation.
  checkVersionFieldBeforeShape(input, numberMeta);
  assertExactKeys(input, FREEZE_KEYS);
  assertCanonicalVersion1(input, numberMeta);

  validateSkillName(input.skill);
  validateAssertionsAndContract(input.assertions, input.contract);

  if (
    typeof input.authorized !== 'boolean' ||
    typeof input.sanitized !== 'boolean' ||
    typeof input.reviewed !== 'boolean'
  ) {
    throw new CliError(2, 'invalid');
  }

  const caseRoot = resolveRootDir(caseDirArg);
  const snapRoot = resolveRootDir(snapshotDirArg);
  assertDisjoint(caseRoot.realDir, snapRoot.realDir);

  const caseTree = hashDirectoryTree(caseRoot, { rejectExcluded: true, requireValidUtf8Text: true });
  const snapTree = hashDirectoryTree(snapRoot, { rejectExcluded: true, requireValidUtf8Text: false });

  validateSnapshotBinding(snapTree, input.skill);
  validateCaseBinding(caseTree, caseRoot.realDir, input.assertions);
  verifyTreesUnchanged([caseTree, snapTree]);

  if (!input.authorized || !input.sanitized || !input.reviewed) {
    throw new CliError(3, 'blocked');
  }

  const terms = {
    version: 1,
    skill: input.skill,
    assertions: input.assertions,
    contract: input.contract,
    caseDigest: caseTree.digest,
    snapshotDigest: snapTree.digest,
  };
  const termsDigest = computeTermsDigest(terms);
  emitStdoutJson({
    version: 1,
    status: 'frozen',
    terms,
    termsDigest,
  });
  process.exit(0);
}

function handleVerify(caseDirArg, snapshotDirArg, retainedTermsDigestArg) {
  const rawStdin = readStdinBounded();
  const { value: input, numberMeta } = parseStrictJson(rawStdin);
  if (!isPlainObject(input)) throw new CliError(2, 'invalid');

  // Precedence: check unsupported canonical integer version in envelope, terms, and non-null run BEFORE shape validation.
  checkVersionFieldBeforeShape(input, numberMeta);
  if (isPlainObject(input.terms)) {
    checkVersionFieldBeforeShape(input.terms, numberMeta);
  }
  if (input.run !== null && isPlainObject(input.run)) {
    checkVersionFieldBeforeShape(input.run, numberMeta);
  }

  if (typeof retainedTermsDigestArg !== 'string' || !HEX_64_RE.test(retainedTermsDigestArg)) {
    throw new CliError(2, 'invalid');
  }

  assertExactKeys(input, VERIFY_KEYS);
  assertCanonicalVersion1(input, numberMeta);
  if (typeof input.termsDigest !== 'string' || !HEX_64_RE.test(input.termsDigest)) {
    throw new CliError(2, 'invalid');
  }

  const terms = input.terms;
  assertExactKeys(terms, TERMS_KEYS);
  assertCanonicalVersion1(terms, numberMeta);
  validateSkillName(terms.skill);
  validateAssertionsAndContract(terms.assertions, terms.contract);
  if (
    typeof terms.caseDigest !== 'string' ||
    !HEX_64_RE.test(terms.caseDigest) ||
    typeof terms.snapshotDigest !== 'string' ||
    !HEX_64_RE.test(terms.snapshotDigest)
  ) {
    throw new CliError(2, 'invalid');
  }

  const computedTermsDigest = computeTermsDigest(terms);
  if (computedTermsDigest !== input.termsDigest || computedTermsDigest !== retainedTermsDigestArg) {
    throw new CliError(2, 'invalid');
  }

  const run = input.run;
  if (run !== null) {
    assertExactKeys(run, RUN_KEYS);
    assertCanonicalVersion1(run, numberMeta);
    if (
      typeof run.caseDigest !== 'string' ||
      !HEX_64_RE.test(run.caseDigest) ||
      typeof run.snapshotDigest !== 'string' ||
      !HEX_64_RE.test(run.snapshotDigest) ||
      typeof run.termsDigest !== 'string' ||
      !HEX_64_RE.test(run.termsDigest)
    ) {
      throw new CliError(2, 'invalid');
    }
    if (
      run.caseDigest !== terms.caseDigest ||
      run.snapshotDigest !== terms.snapshotDigest ||
      run.termsDigest !== computedTermsDigest
    ) {
      throw new CliError(2, 'invalid');
    }
    if (typeof run.confirmed !== 'boolean') {
      throw new CliError(2, 'invalid');
    }
    const methodVal = assertCanonicalNonNegInt(run, 'method', numberMeta);
    if (methodVal !== 1 && methodVal !== 2 && methodVal !== 3) {
      throw new CliError(2, 'invalid');
    }

    const grading = run.grading;
    assertExactKeys(grading, GRADING_KEYS);
    if (!Array.isArray(grading.expectations) || grading.expectations.length !== terms.assertions.length) {
      throw new CliError(2, 'invalid');
    }
    let actualPassed = 0;
    let actualFailed = 0;
    for (const exp of grading.expectations) {
      assertExactKeys(exp, EXPECTATION_KEYS);
      if (typeof exp.text !== 'string' || typeof exp.passed !== 'boolean' || typeof exp.evidence !== 'string') {
        throw new CliError(2, 'invalid');
      }
      if (exp.evidence.trim().length === 0 || Buffer.byteLength(exp.evidence, 'utf8') > MAX_EVIDENCE_BYTES) {
        throw new CliError(2, 'invalid');
      }
      if (exp.passed) actualPassed += 1;
      else actualFailed += 1;
    }

    const summary = grading.summary;
    assertExactKeys(summary, SUMMARY_KEYS);
    const sPassed = assertCanonicalNonNegInt(summary, 'passed', numberMeta);
    const sFailed = assertCanonicalNonNegInt(summary, 'failed', numberMeta);
    const sTotal = assertCanonicalNonNegInt(summary, 'total', numberMeta);
    const actualTotal = grading.expectations.length;
    if (sPassed !== actualPassed || sFailed !== actualFailed || sTotal !== actualTotal || sPassed + sFailed !== sTotal) {
      throw new CliError(2, 'invalid');
    }
    if (
      typeof summary.pass_rate !== 'number' ||
      !Number.isFinite(summary.pass_rate) ||
      summary.pass_rate < 0 ||
      summary.pass_rate > 1 ||
      Math.abs(summary.pass_rate - actualPassed / actualTotal) > PASS_RATE_TOLERANCE
    ) {
      throw new CliError(2, 'invalid');
    }
  }

  const caseRoot = resolveRootDir(caseDirArg);
  const snapRoot = resolveRootDir(snapshotDirArg);
  assertDisjoint(caseRoot.realDir, snapRoot.realDir);

  const caseTree = hashDirectoryTree(caseRoot, { rejectExcluded: true, requireValidUtf8Text: true });
  const snapTree = hashDirectoryTree(snapRoot, { rejectExcluded: true, requireValidUtf8Text: false });

  validateSnapshotBinding(snapTree, terms.skill);
  const graderTexts = validateCaseBinding(caseTree, caseRoot.realDir, terms.assertions);
  verifyTreesUnchanged([caseTree, snapTree]);

  if (caseTree.digest !== terms.caseDigest || snapTree.digest !== terms.snapshotDigest) {
    throw new CliError(2, 'invalid');
  }

  if (run !== null) {
    for (let i = 0; i < graderTexts.length; i += 1) {
      if (run.grading.expectations[i].text !== graderTexts[i]) {
        throw new CliError(2, 'invalid');
      }
    }
  }

  if (run === null || !run.confirmed) {
    throw new CliError(5, 'unconfirmed');
  }

  const failed = [];
  for (let i = 0; i < terms.assertions.length; i += 1) {
    if (!run.grading.expectations[i].passed) {
      failed.push(terms.assertions[i]);
    }
  }
  const contractSet = new Set(terms.contract);
  let contractFailedCount = 0;
  let nonContractFailedCount = 0;
  for (const id of failed) {
    if (contractSet.has(id)) contractFailedCount += 1;
    else nonContractFailedCount += 1;
  }

  let status;
  let exitCode;
  if (contractFailedCount === contractSet.size && nonContractFailedCount === 0) {
    status = 'reproduced';
    exitCode = 0;
  } else if (contractFailedCount === 0 && nonContractFailedCount > 0) {
    status = 'unrelated';
    exitCode = 6;
  } else {
    status = 'insufficient';
    exitCode = 7;
  }

  const gradingDigest = computeGradingDigest(run.method, run.grading);
  emitStdoutJson({
    version: 1,
    status,
    skill: terms.skill,
    termsDigest: computedTermsDigest,
    caseDigest: caseTree.digest,
    snapshotDigest: snapTree.digest,
    gradingDigest,
    failed,
    confirmation: 'caller-asserted',
    developmentAuthorized: false,
  });
  process.exit(exitCode);
}

function main() {
  try {
    const args = process.argv.slice(2);
    if (args.length === 0) throw new CliError(2, 'invalid');
    const cmd = args[0];
    if (cmd === 'freeze') {
      if (args.length !== 3) throw new CliError(2, 'invalid');
      handleFreeze(args[1], args[2]);
    } else if (cmd === 'verify') {
      if (args.length !== 4) throw new CliError(2, 'invalid');
      handleVerify(args[1], args[2], args[3]);
    } else {
      throw new CliError(2, 'invalid');
    }
  } catch (err) {
    if (err instanceof CliError) {
      emitDiagnosticAndExit(err.exitCode, err.diagnostic);
    }
    emitDiagnosticAndExit(2, 'invalid');
  }
}

main();
