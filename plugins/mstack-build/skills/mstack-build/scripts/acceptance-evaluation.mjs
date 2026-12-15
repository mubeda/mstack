#!/usr/bin/env node
// Deterministic acceptance-evaluation comparison and invalidation helper (Node.js built-ins, stdin only).
//   node <skill-folder>/scripts/acceptance-evaluation.mjs < eval.json
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVersionedJson, validateReturnPacket } from './acceptance-design.mjs';

const MAX_EVAL_STDIN_BYTES = 4 * 1024 * 1024;
const MAX_PACKET_COMPACT_BYTES = 1024 * 1024;
const MAX_OBSERVATIONS = 128;
const MAX_ACTUAL_BYTES = 8192;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const USAGE_MSG = 'Usage: node acceptance-evaluation.mjs\n';
const INVALID_MSG = 'Invalid input.\n';

const VALID_VALIDITIES = new Set(['valid', 'invented', 'ambiguous']);
const FINGERPRINT_KEYS = ['spec', 'source', 'tests', 'environment'];
const ROOT_ALLOWED_KEYS = new Set(['version', 'packet', 'observations', 'before', 'after']);

class InputError extends Error {
  constructor() {
    super('Invalid input');
  }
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

function isSha256Hex(val) {
  return typeof val === 'string' && /^[0-9a-f]{64}$/.test(val);
}

function isValidSnapshotMap(snapshot, approvedIds) {
  if (!isPlainObject(snapshot)) return false;
  const keys = Object.keys(snapshot);
  if (keys.length !== approvedIds.size) return false;
  for (const key of keys) {
    if (!approvedIds.has(key)) return false;
    const fp = snapshot[key];
    if (!hasExactKeys(fp, FINGERPRINT_KEYS)) return false;
    for (const field of FINGERPRINT_KEYS) {
      if (!isSha256Hex(fp[field])) return false;
    }
  }
  return true;
}

export function evaluateAcceptance(raw) {
  if (!isPlainObject(raw)) throw new InputError();
  const rootKeys = Object.keys(raw);
  for (const key of rootKeys) {
    if (!ROOT_ALLOWED_KEYS.has(key)) throw new InputError();
  }
  for (const reqKey of ['version', 'packet', 'observations']) {
    if (!Object.prototype.hasOwnProperty.call(raw, reqKey)) throw new InputError();
  }
  if (raw.version !== 1) throw new InputError();

  if (!isPlainObject(raw.packet)) throw new InputError();
  const compactPacketBytes = Buffer.byteLength(JSON.stringify(raw.packet), 'utf8');
  if (compactPacketBytes > MAX_PACKET_COMPACT_BYTES) throw new InputError();
  validateReturnPacket(raw.packet);

  const requestIds = raw.packet.request.scenarios.map((s) => s.id);
  const approvedIds = new Set(requestIds);
  const expectedById = new Map(raw.packet.result.cases.map((c) => [c.id, c.expected]));

  if (!Array.isArray(raw.observations) || raw.observations.length > MAX_OBSERVATIONS) {
    throw new InputError();
  }

  const obsById = new Map();
  for (const entry of raw.observations) {
    if (!hasExactKeys(entry, ['id', 'actual', 'validity'])) throw new InputError();
    if (!isCanonicalScenarioId(entry.id)) throw new InputError();
    if (!approvedIds.has(entry.id) || obsById.has(entry.id)) throw new InputError();
    if (typeof entry.validity !== 'string' || !VALID_VALIDITIES.has(entry.validity)) {
      throw new InputError();
    }
    if (entry.actual !== null) {
      if (typeof entry.actual !== 'string') throw new InputError();
      if (Buffer.byteLength(entry.actual, 'utf8') > MAX_ACTUAL_BYTES) throw new InputError();
    }
    obsById.set(entry.id, entry);
  }

  const rows = requestIds.map((id) => {
    const obs = obsById.get(id);
    if (!obs) return { id, status: 'missing' };
    if (obs.validity === 'invented') return { id, status: 'invented' };
    if (obs.validity === 'ambiguous') return { id, status: 'ambiguous' };
    if (obs.actual === null) return { id, status: 'missing' };
    return {
      id,
      status: obs.actual === expectedById.get(id) ? 'match' : 'mismatch',
    };
  });

  const beforeVal = Object.prototype.hasOwnProperty.call(raw, 'before') ? raw.before : null;
  const afterVal = Object.prototype.hasOwnProperty.call(raw, 'after') ? raw.after : null;

  let invalidated;
  if (!isValidSnapshotMap(beforeVal, approvedIds) || !isValidSnapshotMap(afterVal, approvedIds)) {
    invalidated = [...requestIds];
  } else {
    invalidated = [];
    for (const id of requestIds) {
      const b = beforeVal[id];
      const a = afterVal[id];
      if (
        b.spec !== a.spec ||
        b.source !== a.source ||
        b.tests !== a.tests ||
        b.environment !== a.environment
      ) {
        invalidated.push(id);
      }
    }
  }

  return {
    version: 1,
    rows,
    invalidated,
  };
}

async function readStdinBounded() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_EVAL_STDIN_BYTES) {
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
  if (argv.length !== 0) {
    process.stderr.write(USAGE_MSG);
    process.exitCode = 2;
    return;
  }

  try {
    const text = await readStdinBounded();
    const parsed = parseVersionedJson(text);
    const out = evaluateAcceptance(parsed);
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
