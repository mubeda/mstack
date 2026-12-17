#!/usr/bin/env node
/**
 * Stage 12A offline dependency-aware ready-work selector (Node.js 18.18+ built-ins only).
 *
 * Usage (CLI):
 *   node scripts/quality/ready-work.mjs < input.json
 *
 * Input schema (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate decoded keys,
 * canonical safe integers only, max 4 MiB, version 1):
 * {
 *   "version": 1,
 *   "capacity": <safe integer >= 1>,
 *   "budgetMs": <safe integer >= 0 | null>,
 *   "spentMs": <safe integer >= 0 | null>,
 *   "tasks": [
 *     {
 *       "id": "<ASCII safe ID>",
 *       "dependsOn": ["<task ID>"],
 *       "repairOf": "<task ID>" | null,
 *       "writes": ["<repo-relative ASCII path>", ...], // non-empty
 *       "approved": true | false | null,
 *       "evidence": true | false | null,
 *       "developer": "<actor ID>" | null,
 *       "reviewer": "<actor ID>" | null,
 *       "reservationMs": <safe integer > 0>,
 *       "state": "waiting" | "active" | "review" | "accepted" | "rejected"
 *     }
 *   ]
 * }
 *
 * Path grammar (simulated only, no filesystem access):
 *   Each task must declare at least one write path (empty writes is malformed;
 *   there is no read-only variant). Each path is slash-separated ASCII segments
 *   matching /^[A-Za-z0-9._-]+$/, max 256 chars. Rejects empty strings,
 *   leading/trailing/double slashes, ".", "..", segments ending with ".",
 *   backslashes, drive prefixes, globs, spaces, and non-ASCII. Conflicts compare
 *   case-folded full path components including parent/child paths.
 *
 * Decision semantics:
 *   - "measured" (exit 0): valid non-empty selection or complete graph.
 *   - "withheld" (exit 1): valid schema, fail closed or blocked with no selection
 *     (invalid graph, inconsistent history/snapshot, unknown meter, overrun, overflow,
 *     unresolved rejection, or all waiting work deferred).
 *   - "malformed" (exit 2): invalid CLI args, strict JSON error, or schema error.
 *   - Evidence gate: "evidence" denotes required entry/approval evidence for each
 *     attempt, independent of "approved" and of review pass/fail. Waiting tasks
 *     require evidence === true to dispatch; all non-waiting states (active, review,
 *     accepted, rejected) fail closed if evidence !== true. A rejected review state
 *     remains independent of entry evidence.
 *   - Dependencies: normal dependsOn edges use exact-node matching and require the
 *     named node's own state to be "accepted". A dependency on a rejected node stays
 *     "dependency_rejected" even when a repair node for it is accepted.
 *   - Ordering: selected by criticalPathMs descending (self plus longest downstream
 *     sum including repair edges) then ASCII ID ascending; deferred by ASCII ID
 *     ascending; reasons by ASCII ascending. criticalPathMs is a JSON object whose
 *     key enumeration follows ECMAScript property order (array-index numeric IDs
 *     such as "9" and "10" in ascending numeric order before non-index keys in
 *     ASCII order), while selection and deferral remain strict ASCII order.
 *   - Review occupies a lane, its write paths, and its reservation until resolved.
 *   - No prices are accepted or inferred; monetary limits remain unavailable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_JSON_DEPTH = 32;
const MAX_TASKS = 10_000;
const MAX_PATH_LENGTH = 256;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const TOP_LEVEL_KEYS = Object.freeze([
  'version',
  'capacity',
  'budgetMs',
  'spentMs',
  'tasks',
]);
const TOP_LEVEL_KEY_SET = new Set(TOP_LEVEL_KEYS);

const TASK_KEYS = Object.freeze([
  'id',
  'dependsOn',
  'repairOf',
  'writes',
  'approved',
  'evidence',
  'developer',
  'reviewer',
  'reservationMs',
  'state',
]);
const TASK_KEY_SET = new Set(TASK_KEYS);

const VALID_STATES = new Set([
  'waiting',
  'active',
  'review',
  'accepted',
  'rejected',
]);

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class StrictJsonError extends SyntaxError {
  constructor(message) {
    super(message);
    this.name = 'StrictJsonError';
  }
}

function compareAscii(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
}

/**
 * Strict RFC 8259 JSON parser for UTF-8 buffers or strings.
 * Rejects invalid UTF-8, UTF-8 BOM, lone surrogates, unescaped control chars,
 * duplicate decoded object keys, trailing tokens, excessive depth/size,
 * prototype pollution, and unsafe integer literals (plus non-canonical ints
 * when options.canonicalIntegers is true).
 */
export function parseStrictJson(rawInput, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const maxBytes =
    isSafeInt(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : MAX_INPUT_BYTES;
  const maxDepth =
    isSafeInt(opts.maxDepth) && opts.maxDepth > 0 ? opts.maxDepth : MAX_JSON_DEPTH;
  const canonicalIntegers = opts.canonicalIntegers === true;

  let text;
  if (Buffer.isBuffer(rawInput) || rawInput instanceof Uint8Array) {
    if (rawInput.byteLength === 0) {
      throw new StrictJsonError('Empty JSON input.');
    }
    if (rawInput.byteLength > maxBytes) {
      throw new StrictJsonError('JSON input exceeds size limit.');
    }
    if (
      rawInput.byteLength >= 3 &&
      rawInput[0] === 0xef &&
      rawInput[1] === 0xbb &&
      rawInput[2] === 0xbf
    ) {
      throw new StrictJsonError('UTF-8 BOM is not allowed.');
    }
    try {
      text = UTF8_DECODER.decode(rawInput);
    } catch {
      throw new StrictJsonError('Invalid UTF-8 byte sequence.');
    }
  } else if (typeof rawInput === 'string') {
    if (rawInput.length === 0) {
      throw new StrictJsonError('Empty JSON input.');
    }
    if (Buffer.byteLength(rawInput, 'utf8') > maxBytes) {
      throw new StrictJsonError('JSON input exceeds size limit.');
    }
    if (rawInput.charCodeAt(0) === 0xfeff) {
      throw new StrictJsonError('UTF-8 BOM is not allowed.');
    }
    text = rawInput;
  } else {
    throw new StrictJsonError('JSON input must be a string or Uint8Array.');
  }

  const len = text.length;
  let pos = 0;
  let depth = 0;

  function fail(msg = 'Malformed JSON.') {
    throw new StrictJsonError(msg);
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
    if (pos + 4 > len) fail('Incomplete unicode escape.');
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = text.charCodeAt(pos + i);
      let digit;
      if (c >= 0x30 && c <= 0x39) digit = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) digit = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) digit = c - 0x61 + 10;
      else fail('Invalid unicode escape.');
      code = (code << 4) | digit;
    }
    pos += 4;
    return code;
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) fail('Expected string.');
    pos += 1;
    let out = '';
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return out;
      }
      if (c < 0x20) fail('Unescaped control character in string.');
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) fail('Unterminated escape sequence.');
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
              if (
                pos + 2 > len ||
                text.charCodeAt(pos) !== 0x5c ||
                text.charCodeAt(pos + 1) !== 0x75
              ) {
                fail('Lone high surrogate escape.');
              }
              pos += 2;
              const low = parseHex4();
              if (low < 0xdc00 || low > 0xdfff) fail('Invalid surrogate pair.');
              out += String.fromCharCode(unit, low);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              fail('Lone low surrogate escape.');
            } else {
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            fail('Invalid escape character.');
        }
      } else if (c >= 0xd800 && c <= 0xdbff) {
        if (pos + 1 >= len) fail('Lone high surrogate.');
        const next = text.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) fail('Lone high surrogate.');
        out += text.slice(pos, pos + 2);
        pos += 2;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        fail('Lone low surrogate.');
      } else {
        out += text[pos];
        pos += 1;
      }
    }
    fail('Unterminated string.');
  }

  function parseNumber() {
    const start = pos;
    let hasDot = false;
    let hasExp = false;

    if (text.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) fail('Invalid number.');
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
      fail('Invalid number.');
    }

    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      hasDot = true;
      pos += 1;
      if (pos >= len) fail('Invalid fraction.');
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) fail('Invalid fraction.');
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    }

    if (pos < len && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
      hasExp = true;
      pos += 1;
      if (pos < len && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) {
        pos += 1;
      }
      if (pos >= len) fail('Invalid exponent.');
      const d = text.charCodeAt(pos);
      if (d < 0x30 || d > 0x39) fail('Invalid exponent.');
      pos += 1;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    }

    const raw = text.slice(start, pos);
    const num = Number(raw);
    if (!Number.isFinite(num)) fail('Non-finite number.');

    if (canonicalIntegers) {
      if (hasDot || hasExp || raw === '-0' || !Number.isSafeInteger(num) || String(num) !== raw) {
        fail('Non-canonical integer literal.');
      }
    } else if (!hasDot && !hasExp && raw !== '-0') {
      if (!Number.isSafeInteger(num) || String(num) !== raw) {
        fail('Unsafe integer literal.');
      }
    }
    return num;
  }

  function parseArray() {
    pos += 1;
    depth += 1;
    if (depth > maxDepth) fail('Maximum JSON depth exceeded.');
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
      if (pos >= len) fail('Unterminated array.');
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x5d) {
        pos += 1;
        depth -= 1;
        return arr;
      } else {
        fail('Expected comma or closing bracket.');
      }
    }
  }

  function parseObject() {
    pos += 1;
    depth += 1;
    if (depth > maxDepth) fail('Maximum JSON depth exceeded.');
    const obj = {};
    const seen = new Set();
    skipWs();
    if (pos < len && text.charCodeAt(pos) === 0x7d) {
      pos += 1;
      depth -= 1;
      return obj;
    }
    for (;;) {
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x22) fail('Expected object key.');
      const key = parseString();
      if (seen.has(key)) fail('Duplicate object key.');
      seen.add(key);
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) fail('Expected colon.');
      pos += 1;
      skipWs();
      const val = parseValue();
      Object.defineProperty(obj, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipWs();
      if (pos >= len) fail('Unterminated object.');
      const sep = text.charCodeAt(pos);
      if (sep === 0x2c) {
        pos += 1;
      } else if (sep === 0x7d) {
        pos += 1;
        depth -= 1;
        return obj;
      } else {
        fail('Expected comma or closing brace.');
      }
    }
  }

  function parseValue() {
    skipWs();
    if (pos >= len) fail('Unexpected end of JSON.');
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
    fail('Unexpected token.');
  }

  const result = parseValue();
  skipWs();
  if (pos !== len) fail('Trailing characters after JSON value.');
  return result;
}

function parseSimulatedPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > MAX_PATH_LENGTH) {
    return null;
  }
  const segments = rawPath.split('/');
  const normalized = [];
  for (const seg of segments) {
    if (
      seg.length === 0 ||
      seg === '.' ||
      seg === '..' ||
      seg.endsWith('.') ||
      !PATH_SEGMENT_RE.test(seg)
    ) {
      return null;
    }
    normalized.push(seg.toLowerCase());
  }
  return normalized;
}

function pathsConflict(aSegments, bSegments) {
  const minLen = Math.min(aSegments.length, bSegments.length);
  for (let i = 0; i < minLen; i += 1) {
    if (aSegments[i] !== bSegments[i]) return false;
  }
  return true;
}

function taskWritesConflictWithSet(candidatePaths, occupiedPaths) {
  for (const cand of candidatePaths) {
    for (const occ of occupiedPaths) {
      if (pathsConflict(cand, occ)) return true;
    }
  }
  return false;
}

function makeSummary(overrides = {}) {
  return {
    capacity: null,
    occupiedLanes: null,
    selectedLanes: null,
    budgetMs: null,
    spentMs: null,
    occupiedReservedMs: null,
    selectedReservedMs: null,
    committedMs: null,
    remainingBudgetMs: null,
    monetaryLimits: 'unavailable',
    ...overrides,
  };
}

function makeResult(status, fields = {}) {
  const reasons = [...new Set(fields.reasons ?? [])].sort(compareAscii);
  return {
    version: 1,
    status,
    complete: fields.complete === true,
    selected: fields.selected ?? [],
    deferred: fields.deferred ?? [],
    reasons,
    criticalPathMs: fields.criticalPathMs ?? null,
    summary: makeSummary(fields.summary),
  };
}

function validateSchema(input) {
  const errors = new Set();
  if (!isPlainObject(input)) {
    return { ok: false, reasons: ['invalid_root'] };
  }

  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEY_SET.has(key)) errors.add('unexpected_field');
  }
  for (const key of TOP_LEVEL_KEYS) {
    if (!Object.hasOwn(input, key)) errors.add(`missing_${key}`);
  }

  if (Object.hasOwn(input, 'version')) {
    if (!isSafeInt(input.version) || input.version !== 1) {
      errors.add('invalid_version');
    }
  }
  if (Object.hasOwn(input, 'capacity')) {
    if (!isSafeInt(input.capacity) || input.capacity < 1) {
      errors.add('invalid_capacity');
    }
  }
  if (Object.hasOwn(input, 'budgetMs')) {
    if (input.budgetMs !== null && (!isSafeInt(input.budgetMs) || input.budgetMs < 0)) {
      errors.add('invalid_budget_ms');
    }
  }
  if (Object.hasOwn(input, 'spentMs')) {
    if (input.spentMs !== null && (!isSafeInt(input.spentMs) || input.spentMs < 0)) {
      errors.add('invalid_spent_ms');
    }
  }

  const normalizedTasks = [];
  if (Object.hasOwn(input, 'tasks')) {
    if (!Array.isArray(input.tasks) || input.tasks.length > MAX_TASKS) {
      errors.add('invalid_tasks');
    } else {
      for (const rawTask of input.tasks) {
        if (!isPlainObject(rawTask)) {
          errors.add('invalid_task');
          continue;
        }
        for (const key of Object.keys(rawTask)) {
          if (!TASK_KEY_SET.has(key)) errors.add('unexpected_task_field');
        }
        for (const key of TASK_KEYS) {
          if (!Object.hasOwn(rawTask, key)) errors.add(`missing_task_${key}`);
        }

        if (typeof rawTask.id !== 'string' || !SAFE_ID_RE.test(rawTask.id)) {
          errors.add('invalid_task_id');
        }
        if (!Array.isArray(rawTask.dependsOn)) {
          errors.add('invalid_depends_on');
        } else {
          for (const dep of rawTask.dependsOn) {
            if (typeof dep !== 'string' || !SAFE_ID_RE.test(dep)) {
              errors.add('invalid_depends_on');
            }
          }
        }
        if (
          rawTask.repairOf !== null &&
          (typeof rawTask.repairOf !== 'string' || !SAFE_ID_RE.test(rawTask.repairOf))
        ) {
          errors.add('invalid_repair_of');
        }

        const normalizedWrites = [];
        if (!Array.isArray(rawTask.writes) || rawTask.writes.length === 0) {
          errors.add('invalid_writes');
        } else {
          for (const p of rawTask.writes) {
            const parsedPath = parseSimulatedPath(p);
            if (parsedPath === null) {
              errors.add('invalid_write_path');
            } else {
              normalizedWrites.push(parsedPath);
            }
          }
        }

        if (rawTask.approved !== true && rawTask.approved !== false && rawTask.approved !== null) {
          errors.add('invalid_approved');
        }
        if (rawTask.evidence !== true && rawTask.evidence !== false && rawTask.evidence !== null) {
          errors.add('invalid_evidence');
        }
        if (
          rawTask.developer !== null &&
          (typeof rawTask.developer !== 'string' || !ACTOR_ID_RE.test(rawTask.developer))
        ) {
          errors.add('invalid_developer');
        }
        if (
          rawTask.reviewer !== null &&
          (typeof rawTask.reviewer !== 'string' || !ACTOR_ID_RE.test(rawTask.reviewer))
        ) {
          errors.add('invalid_reviewer');
        }
        if (!isSafeInt(rawTask.reservationMs) || rawTask.reservationMs <= 0) {
          errors.add('invalid_reservation_ms');
        }
        if (typeof rawTask.state !== 'string' || !VALID_STATES.has(rawTask.state)) {
          errors.add('invalid_state');
        }

        if (errors.size === 0) {
          normalizedTasks.push({
            id: rawTask.id,
            dependsOn: rawTask.dependsOn.slice(),
            repairOf: rawTask.repairOf,
            normalizedWrites,
            approved: rawTask.approved,
            evidence: rawTask.evidence,
            developer: rawTask.developer,
            reviewer: rawTask.reviewer,
            reservationMs: rawTask.reservationMs,
            state: rawTask.state,
          });
        }
      }
    }
  }

  if (errors.size > 0) {
    return { ok: false, reasons: [...errors] };
  }
  return {
    ok: true,
    value: {
      capacity: input.capacity,
      budgetMs: input.budgetMs,
      spentMs: input.spentMs,
      tasks: normalizedTasks,
    },
  };
}

export function selectReadyWork(input) {
  const schema = validateSchema(input);
  if (!schema.ok) {
    return makeResult('malformed', { reasons: schema.reasons });
  }

  const { capacity, budgetMs, spentMs, tasks: rawTasks } = schema.value;
  const baseSummary = { capacity, budgetMs, spentMs };

  // 1. Validate task graph structure (IDs, edges, repair uniqueness, acyclicity).
  const graphReasons = new Set();
  const taskById = new Map();
  for (const task of rawTasks) {
    if (taskById.has(task.id)) {
      graphReasons.add('duplicate_task_id');
    } else {
      taskById.set(task.id, task);
    }
  }
  if (graphReasons.size > 0) {
    return makeResult('withheld', { reasons: [...graphReasons], summary: baseSummary });
  }

  const tasks = [...taskById.values()].sort((a, b) => compareAscii(a.id, b.id));
  const childrenById = new Map(tasks.map((t) => [t.id, new Set()]));
  const inDegree = new Map(tasks.map((t) => [t.id, 0]));
  const repairChildByTarget = new Map();

  for (const task of tasks) {
    const seenDeps = new Set();
    for (const depId of task.dependsOn) {
      if (seenDeps.has(depId)) {
        graphReasons.add('duplicate_dependency');
        continue;
      }
      seenDeps.add(depId);
      if (depId === task.id) {
        graphReasons.add('self_dependency');
        continue;
      }
      if (!taskById.has(depId)) {
        graphReasons.add('missing_dependency');
        continue;
      }
      if (!childrenById.get(depId).has(task.id)) {
        childrenById.get(depId).add(task.id);
        inDegree.set(task.id, inDegree.get(task.id) + 1);
      }
    }

    if (task.repairOf !== null) {
      if (task.repairOf === task.id) {
        graphReasons.add('self_repair');
      } else if (!taskById.has(task.repairOf)) {
        graphReasons.add('missing_repair_target');
      } else {
        if (seenDeps.has(task.repairOf)) {
          graphReasons.add('repair_in_depends_on');
        }
        if (repairChildByTarget.has(task.repairOf)) {
          graphReasons.add('branching_repair');
        } else {
          repairChildByTarget.set(task.repairOf, task.id);
        }
        if (!childrenById.get(task.repairOf).has(task.id)) {
          childrenById.get(task.repairOf).add(task.id);
          inDegree.set(task.id, inDegree.get(task.id) + 1);
        }
      }
    }
  }

  if (graphReasons.size > 0) {
    return makeResult('withheld', { reasons: [...graphReasons], summary: baseSummary });
  }

  // Kahn's topological sort for deterministic cycle detection.
  const queue = tasks.filter((t) => inDegree.get(t.id) === 0).map((t) => t.id);
  const topo = [];
  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head];
    topo.push(id);
    const children = [...childrenById.get(id)].sort(compareAscii);
    for (const childId of children) {
      const nextDeg = inDegree.get(childId) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg === 0) queue.push(childId);
    }
  }
  if (topo.length !== tasks.length) {
    return makeResult('withheld', { reasons: ['dependency_cycle'], summary: baseSummary });
  }

  // 2. Inherited upstream normal dependencies along repair chains, plus critical path.
  const effectiveNormalDeps = new Map();
  for (const id of topo) {
    const task = taskById.get(id);
    const deps = new Set(task.dependsOn);
    if (task.repairOf !== null) {
      for (const inherited of effectiveNormalDeps.get(task.repairOf)) {
        deps.add(inherited);
      }
    }
    effectiveNormalDeps.set(id, [...deps].sort(compareAscii));
  }

  const cpBigMap = new Map();
  for (let i = topo.length - 1; i >= 0; i -= 1) {
    const id = topo[i];
    const task = taskById.get(id);
    let maxChild = 0n;
    for (const childId of childrenById.get(id)) {
      const childCp = cpBigMap.get(childId);
      if (childCp > maxChild) maxChild = childCp;
    }
    const total = BigInt(task.reservationMs) + maxChild;
    if (total > MAX_SAFE_BIG) {
      return makeResult('withheld', { reasons: ['arithmetic_overflow'], summary: baseSummary });
    }
    cpBigMap.set(id, total);
  }

  const criticalPathMs = {};
  for (const task of tasks) {
    criticalPathMs[task.id] = Number(cpBigMap.get(task.id));
  }

  // 3. Validate history consistency, active/review snapshots, and budget meters.
  const failReasons = new Set();
  const occupiedTasks = [];
  for (const task of tasks) {
    if (task.state === 'active' || task.state === 'review') {
      occupiedTasks.push(task);
    }
    if (task.state !== 'waiting') {
      if (task.approved !== true) {
        failReasons.add('inconsistent_approval');
      }
      if (task.developer === null || task.reviewer === null) {
        failReasons.add('inconsistent_roles');
      } else if (task.developer.toLowerCase() === task.reviewer.toLowerCase()) {
        failReasons.add('inconsistent_self_review');
      }
      if (task.evidence !== true) {
        failReasons.add('inconsistent_evidence');
      }
      for (const depId of effectiveNormalDeps.get(task.id)) {
        if (taskById.get(depId).state !== 'accepted') {
          failReasons.add('inconsistent_prerequisite_state');
        }
      }
      if (task.repairOf !== null && taskById.get(task.repairOf).state !== 'rejected') {
        failReasons.add('inconsistent_repair_prerequisite');
      }
    }
  }

  if (occupiedTasks.length > capacity) {
    failReasons.add('active_capacity_exceeded');
  }

  let occupiedReservedBig = 0n;
  const occupiedPaths = [];
  for (const task of occupiedTasks) {
    if (taskWritesConflictWithSet(task.normalizedWrites, occupiedPaths)) {
      failReasons.add('active_write_path_conflict');
    }
    occupiedPaths.push(...task.normalizedWrites);
    occupiedReservedBig += BigInt(task.reservationMs);
    if (occupiedReservedBig > MAX_SAFE_BIG) {
      failReasons.add('arithmetic_overflow');
    }
  }

  if (budgetMs === null) {
    failReasons.add('budget_meter_unavailable');
  }
  if (spentMs === null) {
    failReasons.add('spent_meter_unavailable');
  }

  const occupiedReservedSafe =
    occupiedReservedBig <= MAX_SAFE_BIG ? Number(occupiedReservedBig) : null;
  let spentBig = null;
  let budgetBig = null;
  if (budgetMs !== null && spentMs !== null) {
    spentBig = BigInt(spentMs);
    budgetBig = BigInt(budgetMs);
    if (spentBig > budgetBig) {
      failReasons.add('budget_overrun');
    }
    if (occupiedReservedBig <= MAX_SAFE_BIG) {
      const activeCommittedBig = spentBig + occupiedReservedBig;
      if (activeCommittedBig > MAX_SAFE_BIG) {
        failReasons.add('arithmetic_overflow');
      } else if (activeCommittedBig > budgetBig) {
        failReasons.add('active_reservations_exceed_budget');
      }
    }
  }

  if (failReasons.size > 0) {
    return makeResult('withheld', {
      reasons: [...failReasons],
      criticalPathMs,
      summary: {
        ...baseSummary,
        occupiedLanes: occupiedTasks.length,
        selectedLanes: 0,
        occupiedReservedMs: occupiedReservedSafe,
        selectedReservedMs: 0,
      },
    });
  }

  // 4. Greedy deterministic selection over waiting tasks: criticalPathMs DESC, ASCII ID ASC.
  const waitingTasks = tasks
    .filter((t) => t.state === 'waiting')
    .sort((a, b) => {
      const diff = criticalPathMs[b.id] - criticalPathMs[a.id];
      if (diff !== 0) return diff;
      return compareAscii(a.id, b.id);
    });

  const selected = [];
  const deferred = [];
  let committedReservedBig = occupiedReservedBig;
  let selectedReservedBig = 0n;

  for (const task of waitingTasks) {
    // Normal dependencies (including inherited upstream deps for repair nodes).
    let depBlockReason = null;
    for (const depId of effectiveNormalDeps.get(task.id)) {
      const depState = taskById.get(depId).state;
      if (depState !== 'accepted') {
        if (depState === 'review') {
          depBlockReason = 'pending_review';
          break;
        }
        if (depState === 'rejected') {
          depBlockReason = 'dependency_rejected';
        } else if (depBlockReason === null) {
          depBlockReason = 'unmet_dependency';
        }
      }
    }
    if (depBlockReason !== null) {
      deferred.push({ id: task.id, reason: depBlockReason });
      continue;
    }

    // Immediate repair prerequisite.
    if (task.repairOf !== null) {
      const priorState = taskById.get(task.repairOf).state;
      if (priorState !== 'rejected') {
        const reason =
          priorState === 'review'
            ? 'repair_target_in_review'
            : priorState === 'accepted'
              ? 'repair_target_accepted'
              : 'repair_target_not_rejected';
        deferred.push({ id: task.id, reason });
        continue;
      }
    }

    // Explicit approval, entry evidence, and independent role gates.
    if (task.approved === null) {
      deferred.push({ id: task.id, reason: 'approval_unknown' });
      continue;
    }
    if (task.approved === false) {
      deferred.push({ id: task.id, reason: 'unapproved' });
      continue;
    }
    if (task.evidence === null) {
      deferred.push({ id: task.id, reason: 'evidence_unknown' });
      continue;
    }
    if (task.evidence === false) {
      deferred.push({ id: task.id, reason: 'missing_evidence' });
      continue;
    }
    if (task.developer === null) {
      deferred.push({ id: task.id, reason: 'missing_developer' });
      continue;
    }
    if (task.reviewer === null) {
      deferred.push({ id: task.id, reason: 'missing_reviewer' });
      continue;
    }
    if (task.developer.toLowerCase() === task.reviewer.toLowerCase()) {
      deferred.push({ id: task.id, reason: 'self_review_forbidden' });
      continue;
    }

    // Write path exclusivity, lane capacity, and budget reservation.
    if (taskWritesConflictWithSet(task.normalizedWrites, occupiedPaths)) {
      deferred.push({ id: task.id, reason: 'write_path_conflict' });
      continue;
    }
    if (occupiedTasks.length + selected.length >= capacity) {
      deferred.push({ id: task.id, reason: 'capacity_exhausted' });
      continue;
    }

    const nextCommittedBig = spentBig + committedReservedBig + BigInt(task.reservationMs);
    if (nextCommittedBig > MAX_SAFE_BIG) {
      return makeResult('withheld', {
        reasons: ['arithmetic_overflow'],
        criticalPathMs,
        summary: {
          ...baseSummary,
          occupiedLanes: occupiedTasks.length,
          selectedLanes: 0,
          occupiedReservedMs: occupiedReservedSafe,
          selectedReservedMs: 0,
        },
      });
    }
    if (nextCommittedBig > budgetBig) {
      deferred.push({ id: task.id, reason: 'budget_insufficient' });
      continue;
    }

    selected.push(task.id);
    committedReservedBig += BigInt(task.reservationMs);
    selectedReservedBig += BigInt(task.reservationMs);
    occupiedPaths.push(...task.normalizedWrites);
  }

  deferred.sort((a, b) => compareAscii(a.id, b.id));

  const committedBig = spentBig + committedReservedBig;
  const remainingBig = budgetBig - committedBig;
  const finalSummary = {
    ...baseSummary,
    occupiedLanes: occupiedTasks.length,
    selectedLanes: selected.length,
    occupiedReservedMs: Number(occupiedReservedBig),
    selectedReservedMs: Number(selectedReservedBig),
    committedMs: Number(committedBig),
    remainingBudgetMs: Number(remainingBig),
  };

  if (selected.length > 0) {
    return makeResult('measured', {
      complete: false,
      selected,
      deferred,
      reasons: [],
      criticalPathMs,
      summary: finalSummary,
    });
  }

  // No selection: check whether all work is cleanly complete.
  let hasUnresolvedRejected = false;
  for (const task of tasks) {
    if (task.state === 'rejected') {
      let cursor = task.id;
      let resolved = false;
      while (repairChildByTarget.has(cursor)) {
        cursor = repairChildByTarget.get(cursor);
        if (taskById.get(cursor).state === 'accepted') {
          resolved = true;
          break;
        }
      }
      if (!resolved) {
        hasUnresolvedRejected = true;
        break;
      }
    }
  }

  const isComplete =
    waitingTasks.length === 0 && occupiedTasks.length === 0 && !hasUnresolvedRejected;
  if (isComplete) {
    return makeResult('measured', {
      complete: true,
      selected: [],
      deferred: [],
      reasons: [],
      criticalPathMs,
      summary: finalSummary,
    });
  }

  const withholdReasons = new Set(deferred.map((d) => d.reason));
  if (withholdReasons.size === 0) {
    if (occupiedTasks.some((t) => t.state === 'review')) {
      withholdReasons.add('pending_review');
    }
    if (occupiedTasks.some((t) => t.state === 'active')) {
      withholdReasons.add('active_work_in_progress');
    }
    if (hasUnresolvedRejected) {
      withholdReasons.add('unresolved_rejected_task');
    }
  }

  return makeResult('withheld', {
    complete: false,
    selected: [],
    deferred,
    reasons: [...withholdReasons],
    criticalPathMs,
    summary: finalSummary,
  });
}

export function selectReadyWorkJson(rawInput) {
  let parsed;
  try {
    parsed = parseStrictJson(rawInput, { canonicalIntegers: true });
  } catch {
    return makeResult('malformed', { reasons: ['invalid_json'] });
  }
  return selectReadyWork(parsed);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_INPUT_BYTES) {
      throw new StrictJsonError('Input exceeds size limit.');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function exitCodeForStatus(status) {
  if (status === 'measured') return 0;
  if (status === 'withheld') return 1;
  return 2;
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
      const result = makeResult('malformed', { reasons: ['unexpected_cli_arguments'] });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exitCode = 2;
      return;
    }
    let result;
    try {
      const rawBytes = await readBoundedStdin();
      result = selectReadyWorkJson(rawBytes);
    } catch {
      result = makeResult('malformed', { reasons: ['invalid_json'] });
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = exitCodeForStatus(result.status);
  })();
}
