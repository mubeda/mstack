#!/usr/bin/env node
// Deterministic matched acceptance-comparison CLI (Node.js built-ins + local schedule/case-pack).
//   node <skill-folder>/scripts/acceptance-comparison.mjs freeze < terms.json
//   node <skill-folder>/scripts/acceptance-comparison.mjs compare [--out <report.json>] < input.json
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path, { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_CASES_ROOT,
  BUILTIN_HISTORICAL_ROOT,
  loadCase
} from './case-pack.mjs';
import {
  BUILTIN_HISTORICAL_IDS,
  BUILTIN_ORIGINAL_IDS,
  PRESETS,
  canonicalJson,
  sha256Hex
} from './schedule.mjs';

export const POLICY_ID = 'acceptance-comparison-4c-v1';

const MAX_STDIN_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 16;
const MAX_ARRAY_LEN = 128;
const MAX_STRING_BYTES = 256;
const MAX_COUNT = 1_000_000_000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const SAFE_LABEL_RE = /^[A-Za-z0-9._-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SCENARIO_RE = /^R([1-9]\d*)-S([1-9]\d*)$/;

const TERMS_KEYS = [
  'version',
  'date',
  'preset',
  'explicitFull',
  'source',
  'unseen',
  'independent',
  'fixedBeforeTuning',
  'settingsDigest',
  'developer',
  'designer',
  'cases'
];
const ROLE_KEYS = ['vendor', 'model', 'effort', 'skillVersion'];
const CASE_KEYS = ['id', 'caseDigest', 'defectVersion', 'scenarios', 'defects'];
const DEFECT_KEYS = ['id', 'critical'];
const COMPARE_KEYS = ['terms', 'termsDigest', 'attempts'];
const ATTEMPT_KEYS = [
  'caseId',
  'repetition',
  'termsDigest',
  'defectVersion',
  'attemptDigest',
  'baseline',
  'candidate'
];
const ARM_KEYS = [
  'state',
  'accounted',
  'detected',
  'falseFindings',
  'addedObligations',
  'unsupportedPasses',
  'tokens',
  'elapsedMs'
];

const SOURCES = new Set(['observed', 'replay']);
const ARM_STATES = new Set(['completed', 'failed', 'incomplete']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

let cachedBuiltins = null;

class InvalidInputError extends Error {
  constructor() {
    super('INVALID');
  }
}

class ExportError extends Error {
  constructor() {
    super('EXPORT_FAILED');
  }
}

class JsonNumber {
  constructor(raw, value) {
    this.raw = raw;
    this.value = value;
  }
}

function getBuiltinCatalog() {
  if (!cachedBuiltins) {
    const ids = new Set([...BUILTIN_ORIGINAL_IDS, ...BUILTIN_HISTORICAL_IDS]);
    const digests = new Set();
    for (const id of BUILTIN_ORIGINAL_IDS) {
      const loaded = loadCase(BUILTIN_CASES_ROOT, id);
      digests.add(loaded.digest);
      digests.add(loaded.reviewDigest);
    }
    for (const id of BUILTIN_HISTORICAL_IDS) {
      const loaded = loadCase(BUILTIN_HISTORICAL_ROOT, id);
      digests.add(loaded.digest);
      digests.add(loaded.reviewDigest);
    }
    cachedBuiltins = { ids, digests };
  }
  return cachedBuiltins;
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

function isLiteralOne(val) {
  if (val instanceof JsonNumber) return val.raw === '1';
  return typeof val === 'number' && val === 1;
}

function extractBoundedInt(val, min = 0, max = MAX_COUNT) {
  const num = val instanceof JsonNumber ? val.value : val;
  if (typeof num !== 'number' || !Number.isSafeInteger(num)) {
    throw new InvalidInputError();
  }
  if (val instanceof JsonNumber && /[.eE]/.test(val.raw)) {
    throw new InvalidInputError();
  }
  if (num < min || num > max) {
    throw new InvalidInputError();
  }
  return num;
}

function assertSafeLabel(val) {
  if (typeof val !== 'string' || !SAFE_LABEL_RE.test(val) || val === '.' || val.includes('..')) {
    throw new InvalidInputError();
  }
  return val;
}

function assertSha256(val) {
  if (typeof val !== 'string' || !SHA256_RE.test(val)) {
    throw new InvalidInputError();
  }
  return val;
}

function assertScenarioId(val) {
  if (typeof val !== 'string') throw new InvalidInputError();
  const match = val.match(SCENARIO_RE);
  if (!match) throw new InvalidInputError();
  if (BigInt(match[1]) > MAX_SAFE || BigInt(match[2]) > MAX_SAFE) {
    throw new InvalidInputError();
  }
  return val;
}

function assertCalendarDateNotFutureUtc(val) {
  if (typeof val !== 'string') throw new InvalidInputError();
  const match = val.match(DATE_RE);
  if (!match) throw new InvalidInputError();
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new InvalidInputError();
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new InvalidInputError();
  }
  const utcToday = new Date().toISOString().slice(0, 10);
  if (val > utcToday) {
    throw new InvalidInputError();
  }
  return val;
}

function digestsEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

// Local strict RFC 8259 JSON parser rejecting duplicate keys (including escaped equivalents),
// deep nesting, oversized arrays or strings, invalid surrogates, and trailing tokens.
export function parseStrictJson(text) {
  if (typeof text !== 'string') throw new InvalidInputError();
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
    if (pos + 4 > len) throw new InvalidInputError();
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = text.charCodeAt(pos + i);
      let d;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else throw new InvalidInputError();
      code = (code << 4) | d;
    }
    pos += 4;
    return code;
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) throw new InvalidInputError();
    pos += 1;
    let out = '';
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        if (Buffer.byteLength(out, 'utf8') > MAX_STRING_BYTES) throw new InvalidInputError();
        return out;
      }
      if (c < 0x20) throw new InvalidInputError();
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) throw new InvalidInputError();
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
                throw new InvalidInputError();
              }
              pos += 2;
              const low = parseHex4();
              if (low < 0xdc00 || low > 0xdfff) throw new InvalidInputError();
              out += String.fromCharCode(unit, low);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              throw new InvalidInputError();
            } else {
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            throw new InvalidInputError();
        }
      } else {
        out += text[pos];
        pos += 1;
      }
      if (out.length > MAX_STRING_BYTES) throw new InvalidInputError();
    }
    throw new InvalidInputError();
  }

  function parseNumber() {
    const start = pos;
    if (text.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) throw new InvalidInputError();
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
      throw new InvalidInputError();
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len) throw new InvalidInputError();
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) throw new InvalidInputError();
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
      if (pos >= len) throw new InvalidInputError();
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) throw new InvalidInputError();
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    }
    const rawSlice = text.slice(start, pos);
    const num = Number(rawSlice);
    if (!Number.isFinite(num)) throw new InvalidInputError();
    return new JsonNumber(rawSlice, num);
  }

  function parseArray() {
    pos += 1;
    depth += 1;
    if (depth > MAX_DEPTH) throw new InvalidInputError();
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
      if (arr.length > MAX_ARRAY_LEN) throw new InvalidInputError();
      skipWs();
      if (pos >= len) throw new InvalidInputError();
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x5d) {
        pos += 1;
        depth -= 1;
        return arr;
      } else {
        throw new InvalidInputError();
      }
    }
  }

  function parseObject() {
    pos += 1;
    depth += 1;
    if (depth > MAX_DEPTH) throw new InvalidInputError();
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
      if (pos >= len || text.charCodeAt(pos) !== 0x22) throw new InvalidInputError();
      const key = parseString();
      if (seen.has(key)) throw new InvalidInputError();
      seen.add(key);
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) throw new InvalidInputError();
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
      if (pos >= len) throw new InvalidInputError();
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x7d) {
        pos += 1;
        depth -= 1;
        return obj;
      } else {
        throw new InvalidInputError();
      }
    }
  }

  function parseValue() {
    if (pos >= len) throw new InvalidInputError();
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
    throw new InvalidInputError();
  }

  skipWs();
  const root = parseValue();
  skipWs();
  if (pos !== len) throw new InvalidInputError();
  return root;
}

function validateRole(raw) {
  if (!hasExactKeys(raw, ROLE_KEYS)) throw new InvalidInputError();
  return {
    vendor: assertSafeLabel(raw.vendor),
    model: assertSafeLabel(raw.model),
    effort: assertSafeLabel(raw.effort),
    skillVersion: assertSafeLabel(raw.skillVersion)
  };
}

export function validateAndFreezeTerms(raw) {
  if (!hasExactKeys(raw, TERMS_KEYS)) throw new InvalidInputError();
  if (!isLiteralOne(raw.version)) throw new InvalidInputError();

  const date = assertCalendarDateNotFutureUtc(raw.date);
  if (typeof raw.preset !== 'string' || !Object.hasOwn(PRESETS, raw.preset)) {
    throw new InvalidInputError();
  }
  const presetSpec = PRESETS[raw.preset];

  if (typeof raw.explicitFull !== 'boolean') throw new InvalidInputError();
  if (raw.preset === 'Full' && raw.explicitFull !== true) throw new InvalidInputError();
  if (raw.preset !== 'Full' && raw.explicitFull !== false) throw new InvalidInputError();

  if (typeof raw.source !== 'string' || !SOURCES.has(raw.source)) {
    throw new InvalidInputError();
  }
  if (typeof raw.unseen !== 'boolean') throw new InvalidInputError();
  if (typeof raw.independent !== 'boolean') throw new InvalidInputError();
  if (typeof raw.fixedBeforeTuning !== 'boolean') throw new InvalidInputError();

  const settingsDigest = assertSha256(raw.settingsDigest);
  const developer = validateRole(raw.developer);
  const designer = validateRole(raw.designer);

  if (!Array.isArray(raw.cases) || raw.cases.length !== presetSpec.cases) {
    throw new InvalidInputError();
  }

  const builtins = raw.unseen ? getBuiltinCatalog() : null;
  const seenCaseIds = new Set();
  const seenCaseDigests = new Set();
  let cleanCount = 0;
  let plantedCount = 0;
  const cases = [];

  for (const rawCase of raw.cases) {
    if (!hasExactKeys(rawCase, CASE_KEYS)) throw new InvalidInputError();
    const id = assertSafeLabel(rawCase.id);
    const caseDigest = assertSha256(rawCase.caseDigest);
    const defectVersion = assertSafeLabel(rawCase.defectVersion);

    if (seenCaseIds.has(id) || seenCaseDigests.has(caseDigest)) {
      throw new InvalidInputError();
    }
    if (builtins && (builtins.ids.has(id) || builtins.digests.has(caseDigest))) {
      throw new InvalidInputError();
    }
    seenCaseIds.add(id);
    seenCaseDigests.add(caseDigest);

    if (
      !Array.isArray(rawCase.scenarios) ||
      rawCase.scenarios.length < 1 ||
      rawCase.scenarios.length > MAX_ARRAY_LEN
    ) {
      throw new InvalidInputError();
    }
    const seenScenarios = new Set();
    const scenarios = [];
    for (const s of rawCase.scenarios) {
      const sid = assertScenarioId(s);
      if (seenScenarios.has(sid)) throw new InvalidInputError();
      seenScenarios.add(sid);
      scenarios.push(sid);
    }

    if (!Array.isArray(rawCase.defects) || rawCase.defects.length > MAX_ARRAY_LEN) {
      throw new InvalidInputError();
    }
    const seenDefects = new Set();
    const defects = [];
    for (const rawDef of rawCase.defects) {
      if (!hasExactKeys(rawDef, DEFECT_KEYS)) throw new InvalidInputError();
      const defId = assertSafeLabel(rawDef.id);
      if (typeof rawDef.critical !== 'boolean') throw new InvalidInputError();
      if (seenDefects.has(defId)) throw new InvalidInputError();
      seenDefects.add(defId);
      defects.push({ id: defId, critical: rawDef.critical });
    }

    if (defects.length === 0) {
      cleanCount += 1;
    } else {
      plantedCount += 1;
    }

    cases.push({
      id,
      caseDigest,
      defectVersion,
      scenarios,
      defects
    });
  }

  if (cleanCount < 1 || plantedCount < 1) {
    throw new InvalidInputError();
  }

  const terms = {
    version: 1,
    date,
    preset: raw.preset,
    explicitFull: raw.explicitFull,
    source: raw.source,
    unseen: raw.unseen,
    independent: raw.independent,
    fixedBeforeTuning: raw.fixedBeforeTuning,
    settingsDigest,
    developer,
    designer,
    cases
  };

  const termsDigest = sha256Hex(canonicalJson({ policy: POLICY_ID, terms }));
  const slotsPerArm = presetSpec.cases * presetSpec.repetitions;
  return { termsDigest, terms, slotsPerArm };
}

function validateArm(rawArm, caseDef) {
  if (rawArm === null) {
    return null;
  }
  if (!hasExactKeys(rawArm, ARM_KEYS)) throw new InvalidInputError();
  if (typeof rawArm.state !== 'string' || !ARM_STATES.has(rawArm.state)) {
    throw new InvalidInputError();
  }
  const scenarioSet = new Set(caseDef.scenarios);
  if (!Array.isArray(rawArm.accounted) || rawArm.accounted.length > MAX_ARRAY_LEN) {
    throw new InvalidInputError();
  }
  const seenAccounted = new Set();
  for (const s of rawArm.accounted) {
    const sid = assertScenarioId(s);
    if (!scenarioSet.has(sid) || seenAccounted.has(sid)) {
      throw new InvalidInputError();
    }
    seenAccounted.add(sid);
  }
  if (rawArm.state === 'completed' && seenAccounted.size !== scenarioSet.size) {
    throw new InvalidInputError();
  }
  const accounted = caseDef.scenarios.filter((sid) => seenAccounted.has(sid));

  const defectSet = new Set(caseDef.defects.map((d) => d.id));
  if (!Array.isArray(rawArm.detected) || rawArm.detected.length > MAX_ARRAY_LEN) {
    throw new InvalidInputError();
  }
  const seenDetected = new Set();
  for (const d of rawArm.detected) {
    const defId = assertSafeLabel(d);
    if (!defectSet.has(defId)) {
      throw new InvalidInputError();
    }
    seenDetected.add(defId);
  }
  // Collapse duplicates while preserving frozen case defect order.
  const detected = caseDef.defects.map((d) => d.id).filter((id) => seenDetected.has(id));

  const falseFindings = extractBoundedInt(rawArm.falseFindings, 0, MAX_COUNT);
  const addedObligations = extractBoundedInt(rawArm.addedObligations, 0, MAX_COUNT);
  const unsupportedPasses = extractBoundedInt(rawArm.unsupportedPasses, 0, MAX_COUNT);
  const tokens = rawArm.tokens === null ? null : extractBoundedInt(rawArm.tokens, 0, MAX_COUNT);
  const elapsedMs = rawArm.elapsedMs === null ? null : extractBoundedInt(rawArm.elapsedMs, 0, MAX_COUNT);

  return {
    state: rawArm.state,
    accounted,
    detected,
    falseFindings,
    addedObligations,
    unsupportedPasses,
    tokens,
    elapsedMs
  };
}

function normalizeSlotArm(arm, caseDef, isBaseline) {
  const allDefectIds = caseDef.defects.map((d) => d.id);
  if (arm === null) {
    return {
      state: 'missing',
      accounted: [],
      detected: [],
      missed: isBaseline ? null : allDefectIds,
      falseFindings: null,
      addedObligations: null,
      unsupportedPasses: null,
      tokens: null,
      elapsedMs: null
    };
  }
  const isCompleted = arm.state === 'completed';
  const detectedSet = new Set(isCompleted ? arm.detected : []);
  const missed = isCompleted
    ? allDefectIds.filter((id) => !detectedSet.has(id))
    : isBaseline
      ? null
      : allDefectIds;
  return {
    state: arm.state,
    accounted: arm.accounted,
    detected: arm.detected,
    missed,
    falseFindings: arm.falseFindings,
    addedObligations: arm.addedObligations,
    unsupportedPasses: arm.unsupportedPasses,
    tokens: arm.tokens,
    elapsedMs: arm.elapsedMs
  };
}

export function validateAndNormalizeCompareInput(raw) {
  if (!hasExactKeys(raw, COMPARE_KEYS)) throw new InvalidInputError();
  const frozen = validateAndFreezeTerms(raw.terms);
  const suppliedDigest = assertSha256(raw.termsDigest);
  if (!digestsEqual(suppliedDigest, frozen.termsDigest)) {
    throw new InvalidInputError();
  }

  const presetSpec = PRESETS[frozen.terms.preset];
  if (!Array.isArray(raw.attempts) || raw.attempts.length > frozen.slotsPerArm) {
    throw new InvalidInputError();
  }

  const caseById = new Map(frozen.terms.cases.map((c) => [c.id, c]));
  const seenSlots = new Map();
  const seenAttemptDigests = new Set();

  for (const rawAtt of raw.attempts) {
    if (!hasExactKeys(rawAtt, ATTEMPT_KEYS)) throw new InvalidInputError();
    const caseId = assertSafeLabel(rawAtt.caseId);
    const caseDef = caseById.get(caseId);
    if (!caseDef) throw new InvalidInputError();

    const repetition = extractBoundedInt(rawAtt.repetition, 1, presetSpec.repetitions);
    const attTermsDigest = assertSha256(rawAtt.termsDigest);
    if (!digestsEqual(attTermsDigest, frozen.termsDigest)) {
      throw new InvalidInputError();
    }

    const defectVersion = assertSafeLabel(rawAtt.defectVersion);
    if (defectVersion !== caseDef.defectVersion) {
      throw new InvalidInputError();
    }

    const attemptDigest = assertSha256(rawAtt.attemptDigest);
    if (seenAttemptDigests.has(attemptDigest)) {
      throw new InvalidInputError();
    }
    seenAttemptDigests.add(attemptDigest);

    const slotKey = `${caseId}#${repetition}`;
    if (seenSlots.has(slotKey)) {
      throw new InvalidInputError();
    }

    const baseline = validateArm(rawAtt.baseline, caseDef);
    const candidate = validateArm(rawAtt.candidate, caseDef);
    seenSlots.set(slotKey, { attemptDigest, baseline, candidate });
  }

  // Normalize full caseId x repetition grid preserving supplied case order.
  const slots = [];
  for (const caseDef of frozen.terms.cases) {
    for (let rep = 1; rep <= presetSpec.repetitions; rep += 1) {
      const entry = seenSlots.get(`${caseDef.id}#${rep}`) ?? null;
      const baseline = normalizeSlotArm(entry ? entry.baseline : null, caseDef, true);
      const candidate = normalizeSlotArm(entry ? entry.candidate : null, caseDef, false);
      const jointlyCompleted = baseline.state === 'completed' && candidate.state === 'completed';
      const lostDefects = [];
      const gainedDefects = [];
      if (jointlyCompleted && caseDef.defects.length > 0) {
        const bSet = new Set(baseline.detected);
        const cSet = new Set(candidate.detected);
        for (const d of caseDef.defects) {
          if (bSet.has(d.id) && !cSet.has(d.id)) {
            lostDefects.push({ defect: d.id, critical: d.critical });
          } else if (!bSet.has(d.id) && cSet.has(d.id)) {
            gainedDefects.push({ defect: d.id, critical: d.critical });
          }
        }
      }
      slots.push({
        caseId: caseDef.id,
        caseDigest: caseDef.caseDigest,
        defectVersion: caseDef.defectVersion,
        repetition: rep,
        isCleanControl: caseDef.defects.length === 0,
        attemptDigest: entry ? entry.attemptDigest : null,
        jointlyCompleted,
        baseline,
        candidate,
        lostDefects,
        gainedDefects
      });
    }
  }

  return {
    termsDigest: frozen.termsDigest,
    terms: frozen.terms,
    slotsPerArm: frozen.slotsPerArm,
    slots
  };
}

function computeMedian(nums) {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeSpread(nums) {
  if (nums.length === 0) {
    return { min: null, median: null, max: null };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    min: sorted[0],
    median,
    max: sorted[sorted.length - 1]
  };
}

function computeMeasurementAggregate(slots, armKey, field) {
  const values = [];
  for (const slot of slots) {
    const val = slot[armKey][field];
    if (typeof val === 'number' && Number.isFinite(val)) {
      values.push(val);
    }
  }
  const missingCount = slots.length - values.length;
  if (missingCount > 0) {
    return {
      total: null,
      median: null,
      min: null,
      max: null,
      measuredCount: values.length,
      missingCount,
      available: false,
      reason: 'missing_measurements'
    };
  }
  let totalBig = 0n;
  for (const v of values) {
    totalBig += BigInt(v);
  }
  const spread = computeSpread(values);
  return {
    total: Number(totalBig),
    median: spread.median,
    min: spread.min,
    max: spread.max,
    measuredCount: values.length,
    missingCount: 0,
    available: true,
    reason: null
  };
}

function computeEfficiency(slots, field, baseAgg, candAgg) {
  if (!baseAgg.available || !candAgg.available) {
    return {
      totalDelta: null,
      totalRatio: null,
      totalOverhead: null,
      medianDelta: null,
      medianRatio: null,
      medianOverhead: null,
      pairedMedianRatio: null,
      reason: 'missing_measurements'
    };
  }
  const totalDelta = candAgg.total - baseAgg.total;
  const medianDelta = candAgg.median - baseAgg.median;
  const totalRatio = baseAgg.total > 0 ? candAgg.total / baseAgg.total : null;
  const totalOverhead = baseAgg.total > 0 ? totalDelta / baseAgg.total : null;
  const medianRatio = baseAgg.median > 0 ? candAgg.median / baseAgg.median : null;
  const medianOverhead = baseAgg.median > 0 ? medianDelta / baseAgg.median : null;

  let pairedMedianRatio = null;
  const pairedRatios = [];
  let allSlotsPositiveBaseline = true;
  for (const slot of slots) {
    const bVal = slot.baseline[field];
    const cVal = slot.candidate[field];
    if (!slot.jointlyCompleted || typeof bVal !== 'number' || typeof cVal !== 'number' || bVal <= 0) {
      allSlotsPositiveBaseline = false;
      break;
    }
    pairedRatios.push(cVal / bVal);
  }
  if (allSlotsPositiveBaseline && pairedRatios.length === slots.length) {
    pairedMedianRatio = computeMedian(pairedRatios);
  }

  let reason = null;
  if (baseAgg.total <= 0 || baseAgg.median <= 0) {
    reason = 'zero_baseline_denominator';
  } else if (pairedMedianRatio === null) {
    reason = 'incomplete_or_zero_slot_baseline';
  }

  return {
    totalDelta,
    totalRatio,
    totalOverhead,
    medianDelta,
    medianRatio,
    medianOverhead,
    pairedMedianRatio,
    reason
  };
}

function summarizeArm(slots, caseById, armKey, isBaseline, totalOpportunities, cleanControls) {
  const counts = { completed: 0, failed: 0, incomplete: 0, missing: 0 };
  let observedHits = 0;
  let observedOpportunities = 0;
  let hasPlantedGap = false;
  let rawFalseFindings = 0;
  let addedObligations = 0;
  let unsupportedPasses = 0;
  const alertedCleanCases = new Set();
  const detectedPlantedCases = new Set();

  for (const slot of slots) {
    const arm = slot[armKey];
    const caseDef = caseById.get(slot.caseId);
    counts[arm.state] += 1;

    if (arm.state !== 'missing') {
      rawFalseFindings += arm.falseFindings;
      addedObligations += arm.addedObligations;
      unsupportedPasses += arm.unsupportedPasses;
      if (slot.isCleanControl && arm.falseFindings > 0) {
        alertedCleanCases.add(slot.caseId);
      }
    }

    if (!slot.isCleanControl) {
      if (arm.state === 'completed') {
        observedHits += arm.detected.length;
        observedOpportunities += caseDef.defects.length;
        if (arm.detected.length > 0) {
          detectedPlantedCases.add(slot.caseId);
        }
      } else {
        hasPlantedGap = true;
      }
    }
  }

  const hits = isBaseline ? (hasPlantedGap ? null : observedHits) : observedHits;
  const detectionRate =
    hits !== null && totalOpportunities > 0 ? hits / totalOpportunities : null;
  const cleanAlerts = alertedCleanCases.size;
  const cleanFalsePositiveRate = cleanControls > 0 ? cleanAlerts / cleanControls : null;
  const tokens = computeMeasurementAggregate(slots, armKey, 'tokens');
  const elapsedMs = computeMeasurementAggregate(slots, armKey, 'elapsedMs');

  return {
    hits,
    observedHits,
    opportunities: totalOpportunities,
    observedOpportunities,
    detectionRate,
    distinctPlantedCasesDetected: detectedPlantedCases.size,
    cleanAlerts,
    cleanControls,
    cleanFalsePositiveRate,
    rawFalseFindings,
    addedObligations,
    unsupportedPasses,
    attempts: slots.length,
    completed: counts.completed,
    failed: counts.failed,
    incomplete: counts.incomplete,
    missing: counts.missing,
    tokens,
    elapsedMs
  };
}

export function compareAcceptance(raw) {
  const normalized = validateAndNormalizeCompareInput(raw);
  const { terms, termsDigest, slots } = normalized;
  const presetSpec = PRESETS[terms.preset];
  const caseById = new Map(terms.cases.map((c) => [c.id, c]));

  const plantedCases = terms.cases.filter((c) => c.defects.length > 0);
  const cleanCases = terms.cases.filter((c) => c.defects.length === 0);
  const cleanControls = cleanCases.length;
  const criticalReferenceCount = plantedCases.reduce(
    (sum, c) => sum + c.defects.filter((d) => d.critical).length,
    0
  );
  const perRepOpportunities = plantedCases.reduce((sum, c) => sum + c.defects.length, 0);
  const totalOpportunities = perRepOpportunities * presetSpec.repetitions;

  const baseline = summarizeArm(slots, caseById, 'baseline', true, totalOpportunities, cleanControls);
  const candidate = summarizeArm(slots, caseById, 'candidate', false, totalOpportunities, cleanControls);

  const criticalLosses = [];
  const nonCriticalLosses = [];
  let jointlyCompletedSlots = 0;
  let jointlyCompletedPlantedSlots = 0;
  let pairedBaselineHits = 0;
  let pairedCandidateHits = 0;
  let pairedOpportunities = 0;

  for (const slot of slots) {
    if (slot.jointlyCompleted) {
      jointlyCompletedSlots += 1;
      if (!slot.isCleanControl) {
        const caseDef = caseById.get(slot.caseId);
        jointlyCompletedPlantedSlots += 1;
        pairedBaselineHits += slot.baseline.detected.length;
        pairedCandidateHits += slot.candidate.detected.length;
        pairedOpportunities += caseDef.defects.length;
      }
      for (const loss of slot.lostDefects) {
        const row = { case: slot.caseId, repetition: slot.repetition, defect: loss.defect };
        if (loss.critical) {
          criticalLosses.push(row);
        } else {
          nonCriticalLosses.push(row);
        }
      }
    }
  }

  const allBaselineComplete = baseline.completed === slots.length;
  const relativeGain =
    allBaselineComplete && baseline.hits !== null && baseline.hits > 0
      ? (candidate.hits - baseline.hits) / baseline.hits
      : null;

  const efficiency = {
    tokens: computeEfficiency(slots, 'tokens', baseline.tokens, candidate.tokens),
    elapsedMs: computeEfficiency(slots, 'elapsedMs', baseline.elapsedMs, candidate.elapsedMs)
  };

  // Variation by repetition.
  const byRepetition = [];
  const baseRepHitsList = [];
  const candRepHitsList = [];
  let allBaseRepsComplete = true;
  for (let rep = 1; rep <= presetSpec.repetitions; rep += 1) {
    const repSlots = slots.filter((s) => s.repetition === rep);
    let repBaseHits = 0;
    let repCandHits = 0;
    let repBasePlantedGap = false;
    let repBaseCompleted = 0;
    let repCandCompleted = 0;
    for (const s of repSlots) {
      if (s.baseline.state === 'completed') repBaseCompleted += 1;
      if (s.candidate.state === 'completed') repCandCompleted += 1;
      if (!s.isCleanControl) {
        if (s.baseline.state === 'completed') {
          repBaseHits += s.baseline.detected.length;
        } else {
          repBasePlantedGap = true;
        }
        if (s.candidate.state === 'completed') {
          repCandHits += s.candidate.detected.length;
        }
      }
    }
    const baseTokensRep = computeMeasurementAggregate(repSlots, 'baseline', 'tokens');
    const candTokensRep = computeMeasurementAggregate(repSlots, 'candidate', 'tokens');
    const baseElapsedRep = computeMeasurementAggregate(repSlots, 'baseline', 'elapsedMs');
    const candElapsedRep = computeMeasurementAggregate(repSlots, 'candidate', 'elapsedMs');
    if (repBasePlantedGap) {
      allBaseRepsComplete = false;
    } else {
      baseRepHitsList.push(repBaseHits);
    }
    candRepHitsList.push(repCandHits);
    byRepetition.push({
      repetition: rep,
      opportunities: perRepOpportunities,
      baselineHits: repBasePlantedGap ? null : repBaseHits,
      candidateHits: repCandHits,
      baselineCompleted: repBaseCompleted,
      candidateCompleted: repCandCompleted,
      baselineTokensTotal: baseTokensRep.total,
      candidateTokensTotal: candTokensRep.total,
      baselineElapsedMsTotal: baseElapsedRep.total,
      candidateElapsedMsTotal: candElapsedRep.total
    });
  }

  const variation = {
    byRepetition,
    baselineHitsSpread: allBaseRepsComplete ? computeSpread(baseRepHitsList) : { min: null, median: null, max: null },
    candidateHitsSpread: computeSpread(candRepHitsList)
  };

  const limitations = {
    cost: { status: 'unavailable', reason: 'not_supplied' },
    interventions: { status: 'unavailable', reason: 'not_supplied' },
    reproducibility: { status: 'unavailable', reason: 'not_supplied' },
    attestations: 'User-supplied attestations (unseen, independent, fixedBeforeTuning) are unverifiable by this tool.',
    builtinReuseCheck: 'Bundled case ID and digest matching detects exact reuse only.',
    defaultPolicy: 'Defaults never change automatically; promotion requires separate explicit approval.'
  };

  const metrics = {
    baseline,
    candidate,
    paired: {
      jointlyCompletedSlots,
      jointlyCompletedPlantedSlots,
      baselineHits: pairedBaselineHits,
      candidateHits: pairedCandidateHits,
      opportunities: pairedOpportunities
    },
    sufficiency: {
      distinctPlantedCases: plantedCases.length,
      distinctBaselineDetectedCases: baseline.distinctPlantedCasesDetected,
      cleanControls,
      criticalReferences: criticalReferenceCount
    },
    relativeGain,
    criticalLosses,
    nonCriticalLosses,
    efficiency,
    variation,
    limitations
  };

  // Precedence: INVALID (already handled) -> FAIL (demonstrated) -> INCONCLUSIVE -> FAIL (<30% on sufficient) -> PASS.
  const failReasons = [];
  if (jointlyCompletedPlantedSlots > 0 && pairedCandidateHits < pairedBaselineHits) {
    failReasons.push('paired_detection_regression');
  }
  if (criticalLosses.length > 0) {
    failReasons.push('critical_detection_loss');
  }
  if (candidate.addedObligations > 0) {
    failReasons.push('candidate_added_obligations');
  }
  if (candidate.unsupportedPasses > 0) {
    failReasons.push('candidate_unsupported_passes');
  }
  if (20n * BigInt(candidate.cleanAlerts) > BigInt(cleanControls)) {
    failReasons.push('candidate_clean_false_positive_rate_exceeds_5_percent');
  }

  let status;
  let verdict;
  let exitCode;
  let reasons;

  if (failReasons.length > 0) {
    status = 'FAIL';
    verdict = 'below target';
    exitCode = 1;
    reasons = failReasons;
  } else {
    const inconclusiveReasons = [];
    if (terms.preset === 'Quick') {
      inconclusiveReasons.push('quick_preset_ineligible');
    }
    if (terms.source !== 'observed') {
      inconclusiveReasons.push('non_observed_source');
    }
    if (!terms.unseen) {
      inconclusiveReasons.push('not_attested_unseen');
    }
    if (!terms.independent) {
      inconclusiveReasons.push('not_attested_independent');
    }
    if (!terms.fixedBeforeTuning) {
      inconclusiveReasons.push('not_fixed_before_tuning');
    }
    if (baseline.completed !== slots.length || candidate.completed !== slots.length) {
      inconclusiveReasons.push('incomplete_attempt_grid');
    }
    if (baseline.addedObligations > 0) {
      inconclusiveReasons.push('baseline_added_obligations');
    }
    if (baseline.unsupportedPasses > 0) {
      inconclusiveReasons.push('baseline_unsupported_passes');
    }
    if (plantedCases.length < 5) {
      inconclusiveReasons.push('insufficient_distinct_planted_cases');
    }
    if (baseline.distinctPlantedCasesDetected < 5) {
      inconclusiveReasons.push('insufficient_baseline_detected_cases');
    }
    if (baseline.hits === null || baseline.hits === 0) {
      inconclusiveReasons.push('zero_or_unknown_baseline_detections');
    }
    if (cleanControls < 1) {
      inconclusiveReasons.push('insufficient_clean_controls');
    }
    if (criticalReferenceCount < 1) {
      inconclusiveReasons.push('insufficient_critical_references');
    }
    if (!baseline.tokens.available || !candidate.tokens.available) {
      inconclusiveReasons.push('missing_token_measurements');
    } else if (baseline.tokens.total <= 0 || baseline.tokens.median <= 0) {
      inconclusiveReasons.push('nonpositive_baseline_tokens');
    }
    if (!baseline.elapsedMs.available || !candidate.elapsedMs.available) {
      inconclusiveReasons.push('missing_elapsed_measurements');
    } else if (baseline.elapsedMs.total <= 0 || baseline.elapsedMs.median <= 0) {
      inconclusiveReasons.push('nonpositive_baseline_elapsed_ms');
    }

    if (inconclusiveReasons.length > 0) {
      status = 'INCONCLUSIVE';
      verdict = 'inconclusive';
      exitCode = 3;
      reasons = inconclusiveReasons;
    } else if (10n * BigInt(candidate.hits) < 13n * BigInt(baseline.hits)) {
      status = 'FAIL';
      verdict = 'below target';
      exitCode = 1;
      reasons = ['relative_detection_gain_below_30_percent'];
    } else {
      status = 'PASS';
      verdict = 'eligible';
      exitCode = 0;
      reasons = ['meets_all_4c_promotion_targets'];
    }
  }

  return {
    exitCode,
    report: {
      version: 1,
      policy: POLICY_ID,
      date: terms.date,
      termsDigest,
      terms,
      defaultChanged: false,
      slots,
      metrics,
      status,
      verdict,
      reasons
    }
  };
}

function readBoundedStdinUtf8() {
  const chunks = [];
  let totalBytes = 0;
  const buf = Buffer.allocUnsafe(65536);

  for (;;) {
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && err.code === 'EAGAIN') {
        continue;
      }
      if (err && err.code === 'EOF') {
        break;
      }
      throw new InvalidInputError();
    }
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
    if (totalBytes > MAX_STDIN_BYTES) {
      throw new InvalidInputError();
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }

  const rawBytes = Buffer.concat(chunks, totalBytes);
  try {
    return UTF8_DECODER.decode(rawBytes);
  } catch {
    throw new InvalidInputError();
  }
}

function checkNoGitEntry(dirPath) {
  try {
    fs.lstatSync(path.join(dirPath, '.git'));
    throw new ExportError();
  } catch (err) {
    if (err instanceof ExportError) throw err;
    if (!err || err.code !== 'ENOENT') throw new ExportError();
  }
}

function foldReservedToken(token) {
  return token.normalize('NFKC').toUpperCase().toLowerCase();
}

function hasReservedHistoryPath(outPath) {
  const { root } = path.parse(outPath);
  const rel = path.relative(root, outPath);
  const segments = rel ? rel.split(path.sep).filter(Boolean).map(foldReservedToken) : [];
  for (let i = 0; i + 2 < segments.length; i += 1) {
    if (
      segments[i] === '.mstack' &&
      segments[i + 1] === 'benchmark' &&
      segments[i + 2] === 'v1'
    ) {
      return true;
    }
  }
  return false;
}

export function exportReportExclusively(outPath, payloadText) {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') {
    throw new ExportError();
  }
  if (typeof outPath !== 'string' || outPath.length === 0 || outPath.includes('\0')) {
    throw new ExportError();
  }
  if (!path.isAbsolute(outPath) || path.resolve(outPath) !== outPath) {
    throw new ExportError();
  }
  const baseName = path.basename(outPath);
  const foldedBase = foldReservedToken(baseName);
  if (
    !baseName ||
    baseName === '.' ||
    baseName === '..' ||
    foldedBase === '.git' ||
    foldedBase === '.lock.json' ||
    foldedBase === '.lock.guard'
  ) {
    throw new ExportError();
  }
  if (hasReservedHistoryPath(outPath)) {
    throw new ExportError();
  }

  const parentDir = path.dirname(outPath);
  const { root: fsRoot } = path.parse(parentDir);
  checkNoGitEntry(fsRoot);

  const rel = path.relative(fsRoot, parentDir);
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let current = fsRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    let lst;
    try {
      lst = fs.lstatSync(current);
    } catch {
      throw new ExportError();
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new ExportError();
    }
    checkNoGitEntry(current);
  }

  let parentStat;
  try {
    parentStat = fs.lstatSync(parentDir);
  } catch {
    throw new ExportError();
  }
  if (
    parentStat.isSymbolicLink() ||
    !parentStat.isDirectory() ||
    parentStat.uid !== process.getuid() ||
    (parentStat.mode & 0o077) !== 0
  ) {
    throw new ExportError();
  }
  let realParent;
  try {
    realParent = fs.realpathSync(parentDir);
  } catch {
    throw new ExportError();
  }
  if (realParent !== parentDir) {
    throw new ExportError();
  }

  // Target must not already exist (regular file, symlink, directory, or unknown report).
  try {
    fs.lstatSync(outPath);
    throw new ExportError();
  } catch (err) {
    if (err instanceof ExportError) throw err;
    if (!err || err.code !== 'ENOENT') throw new ExportError();
  }

  const tmpName = `.acceptance-report.tmp.${process.pid}.${randomBytes(8).toString('hex')}`;
  const tmpPath = path.join(parentDir, tmpName);
  const openFlags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW ?? 0);

  const payloadBuf = Buffer.from(payloadText, 'utf8');
  let fd = null;
  let tmpCreated = false;

  try {
    fd = fs.openSync(tmpPath, openFlags, 0o600);
    tmpCreated = true;

    let offset = 0;
    while (offset < payloadBuf.length) {
      const written = fs.writeSync(fd, payloadBuf, offset, payloadBuf.length - offset, null);
      if (written <= 0) throw new ExportError();
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    // Re-verify parent identity and privacy right before exclusive publication.
    const postParent = fs.lstatSync(parentDir);
    if (
      postParent.isSymbolicLink() ||
      !postParent.isDirectory() ||
      postParent.dev !== parentStat.dev ||
      postParent.ino !== parentStat.ino ||
      postParent.uid !== process.getuid() ||
      (postParent.mode & 0o077) !== 0
    ) {
      throw new ExportError();
    }

    // Exclusive hard link fails atomically with EEXIST if another writer won the race.
    fs.linkSync(tmpPath, outPath);
  } catch {
    throw new ExportError();
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // best-effort close
      }
    }
    if (tmpCreated) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup of owned temp file
      }
    }
  }
}

function main() {
  let stdoutFailed = false;
  const writeStderrSafe = (text) => {
    try {
      process.stderr.write(text);
    } catch {
      // A failed stderr write must not change the exit code.
    }
  };
  const handleStdoutError = () => {
    process.exitCode = 4;
    if (stdoutFailed) return;
    stdoutFailed = true;
    writeStderrSafe('OUTPUT_FAILED\n');
  };
  const writeStdout = (payload, successExitCode) => {
    if (!stdoutFailed) {
      process.exitCode = successExitCode;
    }
    try {
      process.stdout.write(payload, (err) => {
        if (err) handleStdoutError();
      });
    } catch {
      handleStdoutError();
    }
  };

  process.stderr.on('error', () => {});
  process.stdout.on('error', handleStdoutError);

  const args = process.argv.slice(2);
  if (args.length === 0) {
    process.exitCode = 2;
    writeStderrSafe('INVALID\n');
    return;
  }
  const command = args[0];

  try {
    if (command === 'freeze') {
      if (args.length !== 1) throw new InvalidInputError();
      const text = readBoundedStdinUtf8();
      const parsed = parseStrictJson(text);
      const out = validateAndFreezeTerms(parsed);
      writeStdout(`${JSON.stringify(out)}\n`, 0);
      return;
    } else if (command === 'compare') {
      let outPath = null;
      if (args.length === 1) {
        outPath = null;
      } else if (args.length === 3 && args[1] === '--out') {
        outPath = args[2];
      } else {
        throw new InvalidInputError();
      }
      const text = readBoundedStdinUtf8();
      const parsed = parseStrictJson(text);
      const result = compareAcceptance(parsed);
      const serialized = `${JSON.stringify(result.report)}\n`;

      if (outPath !== null) {
        try {
          exportReportExclusively(outPath, serialized);
        } catch {
          process.exitCode = 4;
          writeStderrSafe(`EXPORT_FAILED verdict=${result.report.verdict}\n`);
          return;
        }
      }

      writeStdout(serialized, result.exitCode);
      return;
    } else {
      throw new InvalidInputError();
    }
  } catch (err) {
    if (err instanceof InvalidInputError) {
      process.exitCode = 2;
      writeStderrSafe('INVALID\n');
      return;
    }
    process.exitCode = 2;
    writeStderrSafe('INVALID\n');
    return;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
}
