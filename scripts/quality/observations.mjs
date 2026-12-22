#!/usr/bin/env node
// Local read-only reporting tool for Stage 11E delivery observations.
//
// Summarizes complete 21-field V1 observations (delegating schema validation to
// plugins/mstack-best-model-for/skills/mstack-best-model-for/scripts/observations.mjs
// inside a per-invocation mode-0700 temporary directory) and a separate restricted
// descriptive attempts ledger. Never writes to any private store or HOME, never
// deletes unrelated scratch directories, and never grants model selection permission.
//
// Interruption limitation:
//   The released observations.mjs inspect CLI requires a mode-0700 directory and
//   mode-0600 file on disk. This tool creates a per-invocation temp directory under
//   TMPDIR and removes it deterministically in a finally block. An uncatchable
//   abnormal termination (such as SIGKILL or power loss) during spawnSync can leave
//   that single temp directory behind in TMPDIR for manual cleanup.
//
// Usage:
//   node scripts/quality/observations.mjs --observations <v1-store.json> [--attempts <descriptive.json>] [--evaluation <eval-set.json>]
//   node scripts/quality/observations.mjs --attempts <descriptive.json> [--evaluation <eval-set.json>]
//   node scripts/quality/observations.mjs <v1-store-or-descriptive.json>
//   node scripts/quality/observations.mjs --stdin
//
// Exit codes:
//   0  success (JSON report written to stdout, empty stderr)
//   2  invalid arguments, malformed/non-strict JSON, disallowed/mixed fields, or schema violation
//   3  unsupported schema version
//   4  I/O or runtime error
//
// Example input (restricted descriptive ledger for --attempts; roster.model must match an exact public id for its vendor in model-table.md):
//   {
//     "version": 1,
//     "kind": "descriptive-attempts",
//     "attempts": [
//       {
//         "phase": "E",
//         "taskIndex": 1,
//         "attempt": 1,
//         "roster": [
//           {
//             "vendor": "antigravity",
//             "model": "gemini-4-neon-high",
//             "tier": "most_capable",
//             "effort": "high",
//             "role": "developer"
//           }
//         ],
//         "durationMs": 42000,
//         "outcome": "passed",
//         "cost": "unknown"
//       }
//     ]
//   }
//
// Example input (separate evaluation set for --evaluation):
//   {
//     "version": 1,
//     "kind": "evaluation-set",
//     "assignments": ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]
//   }

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_JSON_DEPTH = 12;
const MAX_FRESH_AGE_DAYS = 90;
const MIN_MATCHED_ASSIGNMENTS = 30;

const HEX_32_RE = /^[0-9a-f]{32}$/;
const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const DATE_YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const PHASES = new Set(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
const VENDORS = new Set(['claude', 'codex', 'antigravity']);
const TIERS = new Set(['cheap', 'standard', 'most_capable']);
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
const ALLOWED_TEAM_PAIRINGS = [
  ['developer', 'reviewer'],
  ['planner', 'developer'],
  ['developer', 'designer'],
];
const TEAM_REVIEW_ROLES = new Set(['reviewer', 'specialist']);

const V1_STORE_KEYS = ['version', 'project', 'observations'];
const DESCRIPTIVE_LEDGER_KEYS = ['version', 'kind', 'attempts'];
const DESCRIPTIVE_ATTEMPT_KEYS = [
  'phase',
  'taskIndex',
  'attempt',
  'roster',
  'durationMs',
  'outcome',
  'cost',
];
const ROSTER_SLOT_KEYS = ['vendor', 'model', 'tier', 'effort', 'role'];
const EVAL_SET_KEYS = ['version', 'kind', 'assignments'];

const here = path.dirname(fileURLToPath(import.meta.url));
const RELEASED_OBSERVATIONS_CLI = path.resolve(
  here,
  '..',
  '..',
  'plugins',
  'mstack-best-model-for',
  'skills',
  'mstack-best-model-for',
  'scripts',
  'observations.mjs',
);
const MODEL_TABLE_PATH = path.resolve(
  here,
  '..',
  '..',
  'plugins',
  'mstack-best-model-for',
  'skills',
  'mstack-best-model-for',
  'references',
  'model-table.md',
);

const DENOMINATOR_EXPLANATION =
  'Independent eligibility counts each distinct non-overlapping matched assignment once per intact configuration pair at matching source, task, skill, profile, difficulty, and ordered roles. Repeats, repair attempts, unmatched trials, blocked runs, stale observations, and descriptive attempts are excluded from this denominator.';

const DESCRIPTIVE_INELIGIBILITY_REASON =
  'Incomplete local study attempts lack full V1 provenance, provider revisions, pricing, and disjoint evaluation binding; kept strictly descriptive and excluded from eligibility.';

const TEAM_ATTRIBUTION_NOTE =
  'Applies to the intact team configuration only; no outcome is attributed to an individual member.';

const SOLO_ATTRIBUTION_NOTE =
  'Applies to this exact solo configuration only.';

class CliError extends Error {
  constructor(exitCode, diagnostic) {
    super(diagnostic);
    this.exitCode = exitCode;
    this.diagnostic = diagnostic;
  }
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

// Validates RFC 8259 text already accepted by JSON.parse for rules JSON.parse skips:
// depth <= MAX_JSON_DEPTH, no duplicate object keys (including Unicode escapes),
// no escaped lone surrogates, and canonical safe integers for v1 numeric tokens.
function inspectStrictJsonTokens(text) {
  const len = text.length;
  const stack = [];
  let i = 0;
  let versionRaw = null;
  let hasNonCanonicalInt = false;

  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0x2c || ch === 0x3a) {
      i += 1;
      continue;
    }
    if (ch === 0x7b) {
      stack.push({ type: '{', keys: new Set(), lastKey: null });
      if (stack.length > MAX_JSON_DEPTH) throw new CliError(2, 'invalid');
      i += 1;
      continue;
    }
    if (ch === 0x5b) {
      stack.push({ type: '[' });
      if (stack.length > MAX_JSON_DEPTH) throw new CliError(2, 'invalid');
      i += 1;
      continue;
    }
    if (ch === 0x7d || ch === 0x5d) {
      stack.pop();
      i += 1;
      continue;
    }
    if (ch === 0x22) {
      const start = i;
      i += 1;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === 0x5c) {
          i += 2;
          continue;
        }
        if (c === 0x22) {
          i += 1;
          break;
        }
        i += 1;
      }
      const decoded = JSON.parse(text.slice(start, i));
      if (hasLoneSurrogate(decoded)) throw new CliError(2, 'invalid');
      const top = stack[stack.length - 1];
      if (top && top.type === '{') {
        let j = i;
        while (j < len) {
          const w = text.charCodeAt(j);
          if (w === 0x20 || w === 0x09 || w === 0x0a || w === 0x0d) j += 1;
          else break;
        }
        if (j < len && text.charCodeAt(j) === 0x3a) {
          if (top.keys.has(decoded)) throw new CliError(2, 'invalid');
          top.keys.add(decoded);
          top.lastKey = decoded;
        } else {
          top.lastKey = null;
        }
      }
      continue;
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const start = i;
      i += 1;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (
          (c >= 0x30 && c <= 0x39) ||
          c === 0x2e ||
          c === 0x65 ||
          c === 0x45 ||
          c === 0x2b ||
          c === 0x2d
        ) {
          i += 1;
        } else {
          break;
        }
      }
      const raw = text.slice(start, i);
      const num = Number(raw);
      const isCanonicalInt =
        raw !== '-0' &&
        CANONICAL_INT_RE.test(raw) &&
        Number.isSafeInteger(num) &&
        String(num) === raw;
      if (!isCanonicalInt) hasNonCanonicalInt = true;
      const top = stack[stack.length - 1];
      if (stack.length === 1 && top && top.type === '{' && top.lastKey === 'version') {
        versionRaw = raw;
      }
      if (top && top.type === '{') top.lastKey = null;
      continue;
    }
    while (i < len && text.charCodeAt(i) >= 0x61 && text.charCodeAt(i) <= 0x7a) i += 1;
    const top = stack[stack.length - 1];
    if (top && top.type === '{') top.lastKey = null;
  }

  return { versionRaw, hasNonCanonicalInt };
}

function parseStrictV1Json(rawBytes) {
  if (!Buffer.isBuffer(rawBytes) || rawBytes.length === 0 || rawBytes.length > MAX_INPUT_BYTES) {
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

  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliError(2, 'invalid');
  }

  const { versionRaw, hasNonCanonicalInt } = inspectStrictJsonTokens(text);
  if (
    !isPlainObject(value) ||
    !Object.hasOwn(value, 'version') ||
    typeof value.version !== 'number' ||
    typeof versionRaw !== 'string' ||
    versionRaw === '-0' ||
    !CANONICAL_INT_RE.test(versionRaw) ||
    !Number.isSafeInteger(value.version) ||
    String(value.version) !== versionRaw
  ) {
    throw new CliError(2, 'invalid');
  }
  if (value.version !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  if (hasNonCanonicalInt) {
    throw new CliError(2, 'invalid');
  }
  return value;
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasExactKeys(obj, expectedKeys) {
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) return false;
  for (const k of expectedKeys) {
    if (!Object.hasOwn(obj, k)) return false;
  }
  return true;
}

function assertExactKeys(obj, expectedKeys) {
  if (!hasExactKeys(obj, expectedKeys)) throw new CliError(2, 'invalid');
}

function assertSafeInt(val, min = Number.MIN_SAFE_INTEGER) {
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < min) {
    throw new CliError(2, 'invalid');
  }
  return val;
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
  if (den === 0n) throw new RangeError('zero denominator');
  const sign = den < 0n ? -1n : 1n;
  const n = num * sign;
  const d = den * sign;
  const g = gcdBigInt(n, d);
  return { num: n / g, den: d / g };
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
  if (sorted.length % 2 === 1) return sorted[mid];
  return ratAvg(sorted[mid - 1], sorted[mid]);
}

function ratToOutput(r) {
  if (r === null) return null;
  return {
    numerator: r.num.toString(),
    denominator: r.den.toString(),
    value: Number(r.num) / Number(r.den),
  };
}

function currentUtcDay() {
  return new Date().toISOString().slice(0, 10);
}

function utcDayToEpochDay(dayStr) {
  const m = DATE_YYYY_MM_DD_RE.exec(dayStr);
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

function readFileBounded(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('\0')) {
    throw new CliError(2, 'invalid');
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new CliError(2, 'invalid');
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INPUT_BYTES) {
    throw new CliError(2, 'invalid');
  }
  try {
    return fs.readFileSync(filePath);
  } catch {
    throw new CliError(4, 'io error');
  }
}

function readStdinBounded() {
  const chunks = [];
  let total = 0;
  const buf = Buffer.alloc(65536);
  while (true) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'EAGAIN') continue;
      throw new CliError(4, 'io error');
    }
    if (n === 0) break;
    total += n;
    if (total > MAX_INPUT_BYTES) throw new CliError(2, 'invalid');
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  if (total === 0) throw new CliError(2, 'invalid');
  return Buffer.concat(chunks, total);
}

function validateEvaluationList(assignments) {
  if (!Array.isArray(assignments)) throw new CliError(2, 'invalid');
  const seen = new Set();
  for (const id of assignments) {
    if (typeof id !== 'string' || !HEX_32_RE.test(id) || seen.has(id)) {
      throw new CliError(2, 'invalid');
    }
    seen.add(id);
  }
  return assignments.slice();
}

function validateEvaluationFile(rawBytes) {
  const value = parseStrictV1Json(rawBytes);
  assertExactKeys(value, EVAL_SET_KEYS);
  if (value.kind !== 'evaluation-set') throw new CliError(2, 'invalid');
  return validateEvaluationList(value.assignments);
}

let cachedModelAllowlist = null;

function extractSectionLines(text, heading) {
  const lines = text.split(/\r?\n/);
  const target = `## ${heading}`;
  const start = lines.findIndex((line) => line.trim() === target);
  if (start === -1) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out;
}

function extractBackticks(line) {
  const ids = [];
  for (const m of line.matchAll(/`([^`]+)`/g)) {
    ids.push(m[1]);
  }
  return ids;
}

// Ids that left model-table.md. Ledgers written before that still hold them, so they stay readable.
const RETIRED_MODELS = {
  claude: ['claude-opus-5-5', 'claude-sonnet-5-5'],
  antigravity: ['gemini-3.8-flash', 'gemini-4-argon'],
};

function loadPublicModelAllowlist() {
  if (cachedModelAllowlist !== null) return cachedModelAllowlist;

  let text;
  try {
    text = fs.readFileSync(MODEL_TABLE_PATH, 'utf8');
  } catch {
    throw new CliError(4, 'io error');
  }

  const byVendor = {
    claude: new Set(),
    codex: new Set(),
    antigravity: new Set(),
  };
  const antigravityEffortByModel = new Map();

  for (const line of extractSectionLines(text, 'Capability order')) {
    if (line.startsWith('- Claude, lowest to highest:')) {
      for (const id of extractBackticks(line)) byVendor.claude.add(id);
    } else if (line.startsWith('- Codex, lowest to highest:')) {
      for (const id of extractBackticks(line)) byVendor.codex.add(id);
    }
  }

  // Full headless ids stand in the tiers table and, for a model in no tier, under "How to set it".
  for (const m of text.matchAll(/`(claude-[a-z]+-\d[\d-]*)`/g)) byVendor.claude.add(m[1]);

  for (const line of extractSectionLines(text, 'Efforts each model accepts')) {
    const m = /^- Antigravity `([^`]+)`:\s*(.+)$/.exec(line);
    if (!m) continue;
    const family = m[1];
    for (const eff of extractBackticks(m[2])) {
      if (!EFFORTS.has(eff)) continue;
      const fullId = `${family}-${eff}`;
      byVendor.antigravity.add(fullId);
      antigravityEffortByModel.set(fullId, eff);
    }
  }

  if (byVendor.claude.size === 0 || byVendor.codex.size === 0 || byVendor.antigravity.size === 0) {
    throw new CliError(4, 'io error');
  }

  for (const id of RETIRED_MODELS.claude) byVendor.claude.add(id);
  for (const family of RETIRED_MODELS.antigravity) {
    for (const eff of ['low', 'medium', 'high']) {
      byVendor.antigravity.add(`${family}-${eff}`);
      antigravityEffortByModel.set(`${family}-${eff}`, eff);
    }
  }

  cachedModelAllowlist = { byVendor, antigravityEffortByModel };
  return cachedModelAllowlist;
}

function rosterSlotKey(slot) {
  return `${slot.vendor}:${slot.model}:${slot.tier}:${slot.effort}:${slot.role}`;
}

function rosterKey(roster) {
  return JSON.stringify(
    roster.map((slot) => [slot.vendor, slot.model, slot.tier, slot.effort, slot.role]),
  );
}

function rosterConfigurationKey(roster) {
  return roster.map(rosterSlotKey).join('|');
}

function validateDescriptiveAttemptsArray(attempts) {
  if (!Array.isArray(attempts)) throw new CliError(2, 'invalid');
  const allowlist = loadPublicModelAllowlist();
  const seenTuples = new Set();
  const validated = [];

  for (const item of attempts) {
    if (!isPlainObject(item)) throw new CliError(2, 'invalid');
    assertExactKeys(item, DESCRIPTIVE_ATTEMPT_KEYS);

    if (typeof item.phase !== 'string' || !PHASES.has(item.phase)) {
      throw new CliError(2, 'invalid');
    }
    const taskIndex = assertSafeInt(item.taskIndex, 1);
    const attempt = assertSafeInt(item.attempt, 1);

    if (!Array.isArray(item.roster) || item.roster.length < 1 || item.roster.length > 6) {
      throw new CliError(2, 'invalid');
    }
    const roster = item.roster.map((slot) => {
      if (!isPlainObject(slot)) throw new CliError(2, 'invalid');
      assertExactKeys(slot, ROSTER_SLOT_KEYS);
      if (typeof slot.vendor !== 'string' || !VENDORS.has(slot.vendor)) throw new CliError(2, 'invalid');
      if (typeof slot.tier !== 'string' || !TIERS.has(slot.tier)) throw new CliError(2, 'invalid');
      if (typeof slot.effort !== 'string' || !EFFORTS.has(slot.effort)) throw new CliError(2, 'invalid');
      if (typeof slot.role !== 'string' || !ROLES.has(slot.role)) throw new CliError(2, 'invalid');
      if (typeof slot.model !== 'string' || !allowlist.byVendor[slot.vendor].has(slot.model)) {
        throw new CliError(2, 'invalid');
      }
      if (
        slot.vendor === 'antigravity' &&
        allowlist.antigravityEffortByModel.get(slot.model) !== slot.effort
      ) {
        throw new CliError(2, 'invalid');
      }
      return {
        vendor: slot.vendor,
        model: slot.model,
        tier: slot.tier,
        effort: slot.effort,
        role: slot.role,
      };
    });

    const durationMs = item.durationMs === null ? null : assertSafeInt(item.durationMs, 0);

    if (typeof item.outcome !== 'string' || !OUTCOMES.has(item.outcome)) {
      throw new CliError(2, 'invalid');
    }
    if (item.cost !== 'unknown') {
      throw new CliError(2, 'invalid');
    }

    const tupleKey = `${item.phase}|${taskIndex}|${attempt}|${rosterKey(roster)}`;
    if (seenTuples.has(tupleKey)) {
      throw new CliError(2, 'invalid');
    }
    seenTuples.add(tupleKey);

    validated.push({
      phase: item.phase,
      taskIndex,
      attempt,
      roster,
      durationMs,
      outcome: item.outcome,
      cost: 'unknown',
    });
  }

  return validated;
}

function validateDescriptiveFile(rawBytes) {
  const value = parseStrictV1Json(rawBytes);
  assertExactKeys(value, DESCRIPTIVE_LEDGER_KEYS);
  if (value.kind !== 'descriptive-attempts') throw new CliError(2, 'invalid');
  return validateDescriptiveAttemptsArray(value.attempts);
}

function assertUsableTempBase(baseTmp) {
  if (
    typeof baseTmp !== 'string' ||
    baseTmp.length < 2 ||
    !baseTmp.startsWith('/') ||
    baseTmp.includes('\0') ||
    /[\x00-\x1f\x7f]/.test(baseTmp)
  ) {
    throw new CliError(4, 'io error');
  }

  let cur = baseTmp;
  while (true) {
    try {
      fs.lstatSync(path.join(cur, '.git'));
      throw new CliError(4, 'io error');
    } catch (err) {
      if (err instanceof CliError) throw err;
      if (!err || typeof err !== 'object' || err.code !== 'ENOENT') {
        throw new CliError(4, 'io error');
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const gitCheck = spawnSync(
    'git',
    ['-C', baseTmp, 'rev-parse', '--is-inside-work-tree', '--is-inside-git-dir', '--is-bare-repository'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        LC_ALL: 'C',
        LANG: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
      },
    },
  );
  if (
    gitCheck.error ||
    gitCheck.signal ||
    gitCheck.status !== 128 ||
    !/not a git repository/i.test(gitCheck.stderr ?? '')
  ) {
    throw new CliError(4, 'io error');
  }
}

function delegateV1Validation(project, rawStoreBytes) {
  if (typeof project !== 'string' || !HEX_32_RE.test(project)) {
    throw new CliError(2, 'invalid');
  }
  if (!Buffer.isBuffer(rawStoreBytes) || rawStoreBytes.length === 0 || rawStoreBytes.length > MAX_INPUT_BYTES) {
    throw new CliError(2, 'invalid');
  }

  let tempDir = null;
  try {
    let baseTmp;
    try {
      baseTmp = fs.realpathSync(os.tmpdir());
    } catch {
      throw new CliError(4, 'io error');
    }
    assertUsableTempBase(baseTmp);

    tempDir = fs.mkdtempSync(path.join(baseTmp, 'mstack-11e-val-'));
    fs.chmodSync(tempDir, 0o700);
    const storePath = path.join(tempDir, `observations-${project}.json`);
    fs.writeFileSync(storePath, rawStoreBytes, { mode: 0o600, flag: 'wx' });
    if (
      (fs.lstatSync(tempDir).mode & 0o7777) !== 0o700 ||
      (fs.lstatSync(storePath).mode & 0o7777) !== 0o600
    ) {
      throw new CliError(4, 'io error');
    }

    const res = spawnSync(
      process.execPath,
      [RELEASED_OBSERVATIONS_CLI, 'inspect', tempDir, project],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          LC_ALL: 'C',
          LANG: 'C',
        },
        maxBuffer: 16 * 1024 * 1024,
      },
    );

    if (res.error || res.signal) {
      throw new CliError(4, 'io error');
    }
    if (res.status === 5) {
      throw new CliError(3, 'unsupported version');
    }
    if (res.status === 2) {
      throw new CliError(2, 'invalid');
    }
    if (res.status !== 0) {
      throw new CliError(4, 'io error');
    }

    const parsed = JSON.parse(res.stdout);
    return {
      digest: parsed.digest,
      observations: parsed.store.observations,
    };
  } finally {
    if (tempDir !== null) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

function memberKey(m) {
  return `${m.vendor}:${m.model}:${m.version}:${m.effort}:${m.role}`;
}

function teamConfigKey(team) {
  return JSON.stringify(team.map(memberKey));
}

function sortedTeamConfigKey(team) {
  return JSON.stringify(team.map(memberKey).sort());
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

function isGeneralReviewerPermutation(cfgA, cfgB) {
  if (cfgA.length < 2 || cfgA.length !== cfgB.length) return false;
  const rolesA = cfgA.map((m) => m.role);
  if (!rolesA.every((r) => TEAM_REVIEW_ROLES.has(r))) return false;
  const specialistsIdentical = rolesA.every(
    (r, idx) => r !== 'specialist' || memberKey(cfgA[idx]) === memberKey(cfgB[idx]),
  );
  if (!specialistsIdentical) return false;
  const revA = cfgA.filter((_, idx) => rolesA[idx] === 'reviewer');
  const revB = cfgB.filter((_, idx) => rolesA[idx] === 'reviewer');
  return sortedTeamConfigKey(revA) === sortedTeamConfigKey(revB);
}

function stratumKey(obs) {
  return JSON.stringify([
    obs.source,
    obs.task,
    obs.skill,
    obs.profile,
    obs.difficulty,
    obs.team.map((m) => m.role),
  ]);
}

function recordComplianceHolds(obs, holdSet) {
  if (obs.mandatory === false) holdSet.add('mandatory_failed');
  else if (obs.mandatory === null) holdSet.add('mandatory_unverified');
  if (obs.critical === false) holdSet.add('critical_failed');
  else if (obs.critical === null) holdSet.add('critical_unverified');
}

function summarizeV1Observations(observations, evaluationSet, asOfDay) {
  const asOfEpoch = utcDayToEpochDay(asOfDay);
  const evalIdSet = evaluationSet === null ? new Set() : new Set(evaluationSet);
  const seenAssignments = new Set();
  const overlapAssignmentIds = new Set();
  let overlapObservations = 0;

  for (const obs of observations) {
    seenAssignments.add(obs.assignment);
    if (evalIdSet.has(obs.assignment)) {
      overlapAssignmentIds.add(obs.assignment);
      overlapObservations += 1;
    }
  }

  let disjointEvaluationCount = 0;
  for (const evalId of evalIdSet) {
    if (!seenAssignments.has(evalId)) disjointEvaluationCount += 1;
  }
  const hasDisjointEvaluationSet = evaluationSet !== null && disjointEvaluationCount > 0;

  const strataMap = new Map();
  for (const obs of observations) {
    const sKey = stratumKey(obs);
    let stratumEntry = strataMap.get(sKey);
    if (!stratumEntry) {
      stratumEntry = {
        stratum: {
          source: obs.source,
          task: obs.task,
          skill: obs.skill,
          profile: obs.profile,
          difficulty: obs.difficulty,
          roles: obs.team.map((m) => m.role),
        },
        configs: new Map(),
      };
      strataMap.set(sKey, stratumEntry);
    }

    const cKey = teamConfigKey(obs.team);
    let cfgEntry = stratumEntry.configs.get(cKey);
    if (!cfgEntry) {
      cfgEntry = {
        team: obs.team.map((m) => ({ ...m })),
        observations: [],
        assignments: new Map(),
      };
      stratumEntry.configs.set(cKey, cfgEntry);
    }
    cfgEntry.observations.push(obs);

    let assignTrials = cfgEntry.assignments.get(obs.assignment);
    if (!assignTrials) {
      assignTrials = new Map();
      cfgEntry.assignments.set(obs.assignment, assignTrials);
    }
    assignTrials.set(obs.trial, obs);
  }

  const configurations = [];
  const matchedPairs = [];
  let excludedDisallowedTeamStrata = 0;

  for (const sKey of [...strataMap.keys()].sort()) {
    const stratumEntry = strataMap.get(sKey);
    const configKeys = [...stratumEntry.configs.keys()].sort();

    for (const cKey of configKeys) {
      const cfg = stratumEntry.configs.get(cKey);
      const isTeam = cfg.team.length > 1;
      const outcomes = { passed: 0, failed: 0, rejected: 0, blocked: 0 };
      let cfgOverlapObs = 0;
      let cfgStaleObs = 0;
      let costMeasured = 0;
      let costUnknown = 0;
      const costUnits = new Set();

      for (const obs of cfg.observations) {
        outcomes[obs.outcome] += 1;
        if (evalIdSet.has(obs.assignment)) cfgOverlapObs += 1;
        if (asOfEpoch - utcDayToEpochDay(obs.day) > MAX_FRESH_AGE_DAYS) cfgStaleObs += 1;
        if (obs.costMicros === null) {
          costUnknown += 1;
        } else {
          costMeasured += 1;
          costUnits.add(obs.unit);
        }
      }

      const assignmentOutcomes = {
        passedClean: 0,
        corrected: 0,
        failedOrRejected: 0,
        blocked: 0,
      };
      const assignDurationMedians = [];
      let missingDurationAssignments = 0;
      const assignCostMedians = [];
      let anyMissingCostAssignment = false;

      for (const [, trialsMap] of cfg.assignments) {
        const trials = [...trialsMap.values()];
        let anyFail = false;
        let anyBlocked = false;
        let anyCorrected = false;
        let anyMissingDuration = false;
        let anyMissingCost = false;
        const durRats = [];
        const costRats = [];

        for (const t of trials) {
          if (t.outcome === 'failed' || t.outcome === 'rejected') anyFail = true;
          if (t.outcome === 'blocked') anyBlocked = true;
          if (t.corrections > 0) anyCorrected = true;
          if (t.durationMs === null) anyMissingDuration = true;
          else durRats.push(makeRat(BigInt(t.durationMs), 1n));
          if (t.costMicros === null) anyMissingCost = true;
          else costRats.push(makeRat(BigInt(t.costMicros), 1n));
        }

        if (anyFail) assignmentOutcomes.failedOrRejected += 1;
        if (anyBlocked) assignmentOutcomes.blocked += 1;
        if (anyCorrected) assignmentOutcomes.corrected += 1;
        if (!anyFail && !anyBlocked && !anyCorrected) assignmentOutcomes.passedClean += 1;

        if (anyMissingDuration || durRats.length === 0) {
          missingDurationAssignments += 1;
        } else {
          assignDurationMedians.push(medianRational(durRats));
        }

        if (anyMissingCost || costRats.length === 0) {
          anyMissingCostAssignment = true;
        } else {
          assignCostMedians.push(medianRational(costRats));
        }
      }

      let costStatus = 'unknown';
      let costUnit = null;
      let medianCostMicros = null;
      if (
        costMeasured > 0 &&
        costUnknown === 0 &&
        !anyMissingCostAssignment &&
        costUnits.size === 1 &&
        assignCostMedians.length > 0
      ) {
        costStatus = 'measured';
        costUnit = [...costUnits][0];
        medianCostMicros = ratToOutput(medianRational(assignCostMedians));
      } else if (costMeasured > 0) {
        costStatus = costUnits.size > 1 ? 'mixed_units' : 'partial';
      }

      const distinctAssignCount = cfg.assignments.size;
      configurations.push({
        stratum: stratumEntry.stratum,
        attribution: isTeam ? 'team' : 'solo',
        individualCreditAllowed: !isTeam,
        attributionNote: isTeam ? TEAM_ATTRIBUTION_NOTE : SOLO_ATTRIBUTION_NOTE,
        team: cfg.team,
        counts: {
          totalObservations: cfg.observations.length,
          distinctAssignments: distinctAssignCount,
          repeatObservations: cfg.observations.length - distinctAssignCount,
          evaluationOverlapObservations: cfgOverlapObs,
          staleObservations: cfgStaleObs,
        },
        outcomes,
        assignmentOutcomes,
        duration: {
          unit: 'ms',
          denominatorKind: 'complete_measured_assignments',
          measuredAssignments: assignDurationMedians.length,
          missingAssignments: missingDurationAssignments,
          denominator: assignDurationMedians.length,
          medianMs: assignDurationMedians.length > 0 ? ratToOutput(medianRational(assignDurationMedians)) : null,
        },
        cost: {
          status: costStatus,
          unit: costUnit,
          measuredObservations: costMeasured,
          unknownObservations: costUnknown,
          medianCostMicros,
        },
      });
    }

    if (
      stratumEntry.stratum.roles.length > 1 &&
      !isAllowedTeamRoleSequence(stratumEntry.stratum.roles)
    ) {
      if (configKeys.length >= 2) excludedDisallowedTeamStrata += 1;
      continue;
    }

    for (let i = 0; i < configKeys.length; i += 1) {
      for (let j = i + 1; j < configKeys.length; j += 1) {
        const cfgA = stratumEntry.configs.get(configKeys[i]);
        const cfgB = stratumEntry.configs.get(configKeys[j]);
        if (isGeneralReviewerPermutation(cfgA.team, cfgB.team)) continue;

        const allPairAssignments = new Set([
          ...cfgA.assignments.keys(),
          ...cfgB.assignments.keys(),
        ]);

        let matchedAssignments = 0;
        let matchedTrials = 0;
        let repeatTrialsExcluded = 0;
        const excluded = {
          evaluationOverlap: 0,
          stale: 0,
          unmatched: 0,
          blocked: 0,
          incompleteCoverage: 0,
        };
        const complianceHolds = new Set();

        for (const assignId of [...allPairAssignments].sort()) {
          if (evalIdSet.has(assignId)) {
            excluded.evaluationOverlap += 1;
            continue;
          }
          const trialsA = cfgA.assignments.get(assignId) ?? new Map();
          const trialsB = cfgB.assignments.get(assignId) ?? new Map();
          const allTrials = new Set([...trialsA.keys(), ...trialsB.keys()]);

          let incomplete = false;
          let freshCompleteCount = 0;
          let freshBlockedCount = 0;
          let freshUnmatchedCount = 0;

          for (const trialId of [...allTrials].sort()) {
            const obsA = trialsA.get(trialId) ?? null;
            const obsB = trialsB.get(trialId) ?? null;
            if (obsA && obsB) {
              const ageA = asOfEpoch - utcDayToEpochDay(obsA.day);
              const ageB = asOfEpoch - utcDayToEpochDay(obsB.day);
              if (ageA > MAX_FRESH_AGE_DAYS || ageB > MAX_FRESH_AGE_DAYS) {
                excluded.stale += 2;
                continue;
              }
              recordComplianceHolds(obsA, complianceHolds);
              recordComplianceHolds(obsB, complianceHolds);
              if (obsA.outcome === 'blocked' || obsB.outcome === 'blocked') {
                incomplete = true;
                freshBlockedCount += 1;
              } else {
                freshCompleteCount += 1;
              }
            } else {
              const solo = obsA ?? obsB;
              const age = asOfEpoch - utcDayToEpochDay(solo.day);
              if (age > MAX_FRESH_AGE_DAYS) {
                excluded.stale += 1;
                continue;
              }
              recordComplianceHolds(solo, complianceHolds);
              incomplete = true;
              freshUnmatchedCount += 1;
            }
          }

          if (incomplete) {
            complianceHolds.add('incomplete_coverage');
            excluded.incompleteCoverage += 1;
            excluded.blocked += freshBlockedCount * 2;
            excluded.unmatched += freshUnmatchedCount;
          } else if (freshCompleteCount > 0) {
            matchedAssignments += 1;
            matchedTrials += freshCompleteCount;
            repeatTrialsExcluded += freshCompleteCount - 1;
          }
        }

        const sortedHolds = [...complianceHolds].sort();
        const meetsCountThreshold = matchedAssignments >= MIN_MATCHED_ASSIGNMENTS;
        const meetsProvisionalPrerequisites =
          meetsCountThreshold && hasDisjointEvaluationSet && sortedHolds.length === 0;

        const holdReasons = [];
        if (!meetsCountThreshold) holdReasons.push('insufficient_matched_assignments');
        if (!hasDisjointEvaluationSet) holdReasons.push('no_disjoint_evaluation_set');
        if (excluded.evaluationOverlap > 0) holdReasons.push('evaluation_overlap_excluded');
        for (const h of sortedHolds) holdReasons.push(h);
        holdReasons.push('selection_permission_never_granted_by_study_report');

        const isTeam = cfgA.team.length > 1;
        matchedPairs.push({
          stratum: stratumEntry.stratum,
          attribution: isTeam ? 'team' : 'solo',
          individualCreditAllowed: !isTeam,
          configurations: [cfgA.team, cfgB.team],
          matchedAssignments,
          matchedTrials,
          repeatTrialsExcludedFromIndependentCount: repeatTrialsExcluded,
          excluded,
          complianceHolds: sortedHolds,
          meetsCountThreshold,
          meetsDisjointEvaluation: hasDisjointEvaluationSet,
          meetsProvisionalPrerequisites,
          selectionAuthorized: false,
          holdReasons,
        });
      }
    }
  }

  const totalRepeatObservations = configurations.reduce(
    (sum, cfg) => sum + cfg.counts.repeatObservations,
    0,
  );

  return {
    summary: {
      totalObservations: observations.length,
      distinctAssignments: seenAssignments.size,
      repeatObservations: totalRepeatObservations,
      excludedEvaluationOverlap: overlapObservations,
      configurations,
      matchedPairs,
    },
    evaluationMeta: {
      hasDisjointEvaluationSet,
      disjointEvaluationCount,
      overlapAssignmentCount: overlapAssignmentIds.size,
      overlapObservationCount: overlapObservations,
      excludedDisallowedTeamStrata,
    },
  };
}

function summarizeDescriptiveAttempts(attempts) {
  const byRoster = new Map();
  const allPhases = new Set();
  const allTasks = new Set();
  let totalRepeatAttempts = 0;

  for (const a of attempts) {
    const tKey = `${a.phase}:${a.taskIndex}`;
    allPhases.add(a.phase);
    allTasks.add(tKey);
    if (a.attempt > 1) totalRepeatAttempts += 1;

    const key = rosterKey(a.roster);
    let entry = byRoster.get(key);
    if (!entry) {
      entry = {
        roster: a.roster,
        attempts: [],
        phases: new Set(),
        byTask: new Map(),
      };
      byRoster.set(key, entry);
    }
    entry.attempts.push(a);
    entry.phases.add(a.phase);

    let taskEntry = entry.byTask.get(tKey);
    if (!taskEntry) {
      taskEntry = {
        phase: a.phase,
        taskIndex: a.taskIndex,
        attempts: [],
      };
      entry.byTask.set(tKey, taskEntry);
    }
    taskEntry.attempts.push(a);
  }

  const configurations = [];
  for (const key of [...byRoster.keys()].sort()) {
    const entry = byRoster.get(key);
    const isTeam = entry.roster.length > 1;
    const outcomes = { passed: 0, failed: 0, rejected: 0, blocked: 0 };
    const durRats = [];
    let missingAttempts = 0;
    let initialAttempts = 0;
    let repeatAttempts = 0;

    for (const a of entry.attempts) {
      outcomes[a.outcome] += 1;
      if (a.attempt === 1) initialAttempts += 1;
      else repeatAttempts += 1;
      if (a.durationMs === null) missingAttempts += 1;
      else durRats.push(makeRat(BigInt(a.durationMs), 1n));
    }

    const taskOutcomes = {
      passedFirstAttempt: 0,
      passedAfterRepair: 0,
      anyFailedOrRejected: 0,
      unresolvedFailedOrRejected: 0,
      blocked: 0,
    };

    const sortedPhases = [...entry.phases].sort();
    const sortedTaskEntries = [...entry.byTask.values()].sort((x, y) =>
      x.phase < y.phase ? -1 : x.phase > y.phase ? 1 : x.taskIndex - y.taskIndex,
    );

    for (const t of sortedTaskEntries) {
      const list = t.attempts.slice().sort((x, y) => x.attempt - y.attempt);
      const anyFailOrRej = list.some((x) => x.outcome === 'failed' || x.outcome === 'rejected');
      const anyBlocked = list.some((x) => x.outcome === 'blocked');
      const latest = list[list.length - 1];
      const first = list[0];

      if (anyFailOrRej) taskOutcomes.anyFailedOrRejected += 1;
      if (anyBlocked) taskOutcomes.blocked += 1;

      if (first.attempt === 1 && first.outcome === 'passed' && !anyFailOrRej && !anyBlocked) {
        taskOutcomes.passedFirstAttempt += 1;
      } else if (latest.outcome === 'passed' && list.some((x) => x.attempt > 1)) {
        taskOutcomes.passedAfterRepair += 1;
      } else if (latest.outcome === 'failed' || latest.outcome === 'rejected') {
        taskOutcomes.unresolvedFailedOrRejected += 1;
      }
    }

    configurations.push({
      configurationKey: rosterConfigurationKey(entry.roster),
      attribution: isTeam ? 'team' : 'solo',
      individualCreditAllowed: !isTeam,
      attributionNote: isTeam ? TEAM_ATTRIBUTION_NOTE : SOLO_ATTRIBUTION_NOTE,
      roster: entry.roster,
      counts: {
        totalAttempts: entry.attempts.length,
        distinctPhases: sortedPhases.length,
        distinctTasks: sortedTaskEntries.length,
        initialAttempts,
        repeatAttempts,
      },
      phases: sortedPhases,
      tasks: sortedTaskEntries.map((t) => ({ phase: t.phase, taskIndex: t.taskIndex })),
      outcomes,
      taskOutcomes,
      duration: {
        unit: 'ms',
        denominatorKind: 'measured_attempts',
        measuredAttempts: durRats.length,
        missingAttempts,
        denominator: durRats.length,
        medianMs: durRats.length > 0 ? ratToOutput(medianRational(durRats)) : null,
      },
      cost: {
        status: 'unknown',
        unknownAttempts: entry.attempts.length,
      },
    });
  }

  return {
    eligibleForSelection: false,
    ineligibilityReason: DESCRIPTIVE_INELIGIBILITY_REASON,
    totalAttempts: attempts.length,
    distinctPhases: allPhases.size,
    distinctTasks: allTasks.size,
    repeatAttempts: totalRepeatAttempts,
    configurations,
  };
}

function parseCliArgs(argv) {
  const opts = {
    observationsPath: null,
    attemptsPath: null,
    evaluationPath: null,
    positionalPath: null,
    stdin: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--stdin') {
      if (opts.stdin) throw new CliError(2, 'invalid');
      opts.stdin = true;
    } else if (arg === '--observations') {
      if (opts.observationsPath !== null || i + 1 >= argv.length) throw new CliError(2, 'invalid');
      opts.observationsPath = argv[++i];
    } else if (arg === '--attempts') {
      if (opts.attemptsPath !== null || i + 1 >= argv.length) throw new CliError(2, 'invalid');
      opts.attemptsPath = argv[++i];
    } else if (arg === '--evaluation') {
      if (opts.evaluationPath !== null || i + 1 >= argv.length) throw new CliError(2, 'invalid');
      opts.evaluationPath = argv[++i];
    } else if (arg.startsWith('-')) {
      throw new CliError(2, 'invalid');
    } else {
      if (opts.positionalPath !== null) throw new CliError(2, 'invalid');
      opts.positionalPath = arg;
    }
  }

  if (
    opts.stdin &&
    (opts.positionalPath !== null ||
      opts.observationsPath !== null ||
      opts.attemptsPath !== null ||
      opts.evaluationPath !== null)
  ) {
    throw new CliError(2, 'invalid');
  }
  if (opts.positionalPath !== null && opts.observationsPath !== null) {
    throw new CliError(2, 'invalid');
  }
  if (
    !opts.stdin &&
    opts.positionalPath === null &&
    opts.observationsPath === null &&
    opts.attemptsPath === null
  ) {
    throw new CliError(2, 'invalid');
  }
  return opts;
}

function loadPrimaryDocument(rawBytes, { v1Only = false } = {}) {
  const value = parseStrictV1Json(rawBytes);

  if (hasExactKeys(value, V1_STORE_KEYS)) {
    const validated = delegateV1Validation(value.project, rawBytes);
    return {
      v1Delegated: true,
      v1StoreDigest: validated.digest,
      observations: validated.observations,
      descriptiveAttempts: null,
    };
  }

  if (v1Only) {
    throw new CliError(2, 'invalid');
  }

  if (hasExactKeys(value, DESCRIPTIVE_LEDGER_KEYS)) {
    if (value.kind !== 'descriptive-attempts') throw new CliError(2, 'invalid');
    return {
      v1Delegated: false,
      v1StoreDigest: null,
      observations: [],
      descriptiveAttempts: validateDescriptiveAttemptsArray(value.attempts),
    };
  }

  throw new CliError(2, 'invalid');
}

function buildReport({ v1Delegated, v1StoreDigest, observations, descriptiveAttempts, evaluationAssignments }) {
  const asOfDay = currentUtcDay();
  const { summary: v1Summary, evaluationMeta } = summarizeV1Observations(
    observations,
    evaluationAssignments,
    asOfDay,
  );
  const descriptiveSummary = summarizeDescriptiveAttempts(descriptiveAttempts);

  const maxPairMatchedAssignments = v1Summary.matchedPairs.reduce(
    (max, pair) => (pair.matchedAssignments > max ? pair.matchedAssignments : max),
    0,
  );
  const meetsProvisionalPrerequisites = v1Summary.matchedPairs.some(
    (pair) => pair.meetsProvisionalPrerequisites,
  );

  const holdReasonsSet = new Set();
  if (v1Summary.totalObservations === 0) holdReasonsSet.add('no_v1_observations');
  if (descriptiveSummary.totalAttempts > 0) holdReasonsSet.add('descriptive_attempts_ineligible');
  if (v1Summary.matchedPairs.length === 0) holdReasonsSet.add('no_matched_configuration_pairs');
  if (evaluationMeta.excludedDisallowedTeamStrata > 0) {
    holdReasonsSet.add('disallowed_team_role_sequence');
  }
  if (maxPairMatchedAssignments < MIN_MATCHED_ASSIGNMENTS) {
    holdReasonsSet.add('insufficient_matched_assignments');
  }
  if (!evaluationMeta.hasDisjointEvaluationSet) {
    holdReasonsSet.add('no_disjoint_evaluation_set');
  }
  if (evaluationMeta.overlapAssignmentCount > 0) {
    holdReasonsSet.add('evaluation_overlap_excluded');
  }
  for (const pair of v1Summary.matchedPairs) {
    for (const h of pair.complianceHolds) holdReasonsSet.add(h);
  }
  holdReasonsSet.add('selection_permission_never_granted_by_study_report');

  return {
    version: 1,
    study: '11E',
    disposition: meetsProvisionalPrerequisites
      ? 'provisional_threshold_met_selection_withheld'
      : 'descriptive_only',
    selectionAuthorized: false,
    curatedSelectionRetained: true,
    defaultChanged: false,
    validation: {
      v1Delegated,
      v1StoreDigest,
    },
    eligibility: {
      thresholdMatchedAssignments: MIN_MATCHED_ASSIGNMENTS,
      meetsProvisionalPrerequisites,
      disjointEvaluationSet: evaluationMeta.hasDisjointEvaluationSet,
      disjointEvaluationCount: evaluationMeta.disjointEvaluationCount,
      evaluationOverlapAssignments: evaluationMeta.overlapAssignmentCount,
      evaluationOverlapObservations: evaluationMeta.overlapObservationCount,
      maxPairMatchedAssignments,
      holdReasons: [...holdReasonsSet],
      denominatorExplanation: DENOMINATOR_EXPLANATION,
    },
    v1Summary,
    descriptiveSummary,
  };
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  let v1Delegated = false;
  let v1StoreDigest = null;
  let observations = [];
  let descriptiveAttempts = null;
  let evaluationAssignments = null;

  if (opts.stdin) {
    const primary = loadPrimaryDocument(readStdinBounded());
    ({ v1Delegated, v1StoreDigest, observations, descriptiveAttempts } = primary);
  } else {
    const primaryPath = opts.observationsPath ?? opts.positionalPath;
    if (primaryPath !== null) {
      const primary = loadPrimaryDocument(readFileBounded(primaryPath), {
        v1Only: opts.observationsPath !== null,
      });
      ({ v1Delegated, v1StoreDigest, observations, descriptiveAttempts } = primary);
    }
    if (opts.attemptsPath !== null) {
      if (descriptiveAttempts !== null) throw new CliError(2, 'invalid');
      descriptiveAttempts = validateDescriptiveFile(readFileBounded(opts.attemptsPath));
    }
    if (opts.evaluationPath !== null) {
      evaluationAssignments = validateEvaluationFile(readFileBounded(opts.evaluationPath));
    }
  }

  const report = buildReport({
    v1Delegated,
    v1StoreDigest,
    observations,
    descriptiveAttempts: descriptiveAttempts ?? [],
    evaluationAssignments,
  });

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

try {
  main();
} catch (err) {
  if (err instanceof CliError) {
    process.exitCode = err.exitCode;
    process.stderr.write(`${err.diagnostic}\n`);
  } else {
    process.exitCode = 4;
    process.stderr.write('io error\n');
  }
}
