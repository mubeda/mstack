#!/usr/bin/env node
/**
 * Stage 14B offline project-scoped retrieval and abstention harness (Node.js 18.18+ built-ins only).
 *
 * Offline development harness only; formal studies remain unavailable and no shipped skill,
 * private store, network endpoint, or workflow default is accessed or modified.
 * Stage 14A (evaluateProjectSnapshot) is invoked strictly as an INTERNAL custody-side evaluator;
 * zero 14A counters, IDs, diagnostics, or input-dependent foreign metadata are exposed outside.
 *
 * External custodian pinning assumption:
 *   An independent trusted custodian holds the immutable corpusDigest and expectedLabelsDigest
 *   outside this script. The harness verifies both bindings against the supplied corpus and
 *   answer key, but cannot independently authenticate the external custodian.
 *
 * Usage (CLI):
 *   node scripts/quality/project-retrieval.mjs < retrieval-input.json
 *   (No CLI arguments are accepted.)
 *
 * Stdin format (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, no prototype keys,
 * canonical safe integers, max 16 MiB, version 1):
 * {
 *   "version": 1,
 *   "corpusDigest": "<nonzero-64-hex-sha256>",
 *   "expectedLabelsDigest": "<nonzero-64-hex-sha256>",
 *   "frozenAt": "<YYYY-MM-DDTHH:MM:SSZ>",
 *   "projects": [
 *     { "project": "<safe-id>", "snapshotInput": { ... Stage 14A v1 input (<10000 events) ... } }
 *   ],
 *   "queries": [
 *     {
 *       "id": "<safe-id>",
 *       "project": "<safe-id>" | null,
 *       "class": "current" | "stale" | "foreign" | "ambiguous" | "unrelated",
 *       "caller": "spec" | "plan" | "build" | "review" | "diagnose" | "verify",
 *       "size": "small" | "standard" | "complex",
 *       "terms": ["<sorted-unique-lowercase-nfc-word>", ...],
 *       "currentSince": "" | "<YYYY-MM-DD>",
 *       "expected": ["<safe-id>", ...],
 *       "snapshotInput": null | { ... optional per-query Stage 14A v1 input (<10000 events) ... }
 *     }
 *   ]
 * }
 *
 * Exit codes:
 *   0 - Measured (all freeze bindings, class counts, isolation, abstention, recovery, and baseline
 *       preservation gates passed with zero measurement errors)
 *   1 - Withheld (well-formed input; freeze mismatch, insufficient/duplicate corpus, measurement
 *       error, or behavioral stop condition; failure paths emit zero record IDs or project data)
 *   2 - Malformed JSON, duplicate keys, prototype keys, schema error, unbounded history (>=10000
 *       events), invalid UTF-8, or CLI arguments (empty stdout, fixed diagnostic line on stderr)
 *
 * Limitations:
 *   - Offline development harness only; formal studies remain unavailable.
 *   - Released selector (`lessons.mjs`) imports only Node.js built-ins (so `selectorCliDigest`
 *     covers all non-builtin selector code) and does not use wall-clock time for ranking or aging
 *     (only checking that `verifiedOn` and non-empty `currentSince` are not future UTC dates;
 *     frozen queries use `currentSince: ""`).
 *   - End to end, the candidate arm computes each returned item's `active` flag from the same
 *     14A active-fact set used to build its isolated store, so live candidate returns always have
 *     `active: true`. Live stale/foreign candidate return scoring in `assessRetrievalResults` is
 *     therefore exercised by unit tests rather than live selector emission.
 *
 * Exports:
 *   RETRIEVAL_VERSION, RETRIEVAL_POLICY_ID, ALLOWED_QUERY_CLASSES, ALLOWED_CALLERS,
 *   ALLOWED_SIZES, SIZE_LIMITS, MIN_CURRENT_PROBES, MIN_STALE_PROBES, MIN_FOREIGN_PROBES,
 *   MIN_AMBIGUOUS_PROBES, MIN_PROJECT_CURRENT_PROBES, MIN_PROJECT_STALE_PROBES,
 *   MIN_PROJECT_FOREIGN_PROBES, MIN_PROJECT_AMBIGUOUS_PROBES, MAX_HISTORY_EVENTS,
 *   LESSONS_CLI_PATH, InvalidProjectRetrievalInputError, computeCorpusDigest,
 *   computeExpectedLabelsDigest, assessRetrievalResults, evaluateProjectRetrieval,
 *   evaluateProjectRetrievalJson
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvalidSealInputError, canonicalJson, parseStrictJson, sha256Hex } from './evaluation-seal.mjs';
import { InvalidProjectSnapshotInputError, evaluateProjectSnapshot } from './project-snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

export const RETRIEVAL_VERSION = 1;
export const RETRIEVAL_POLICY_ID = 'project-retrieval-14b-v1';
export const ALLOWED_QUERY_CLASSES = Object.freeze(['current', 'stale', 'foreign', 'ambiguous', 'unrelated']);
export const ALLOWED_CALLERS = Object.freeze(['spec', 'plan', 'build', 'review', 'diagnose', 'verify']);
export const ALLOWED_SIZES = Object.freeze(['small', 'standard', 'complex']);
export const SIZE_LIMITS = Object.freeze({ small: 1, standard: 3, complex: 5 });
export const MIN_CURRENT_PROBES = 20;
export const MIN_STALE_PROBES = 20;
export const MIN_FOREIGN_PROBES = 10;
export const MIN_AMBIGUOUS_PROBES = 10;
export const MIN_PROJECT_CURRENT_PROBES = 10;
export const MIN_PROJECT_STALE_PROBES = 10;
export const MIN_PROJECT_FOREIGN_PROBES = 5;
export const MIN_PROJECT_AMBIGUOUS_PROBES = 5;
export const MAX_HISTORY_EVENTS = 9_999;
export const LESSONS_CLI_PATH = path.join(
  REPO_ROOT, 'plugins', 'mstack-learn', 'skills', 'mstack-learn', 'scripts', 'lessons.mjs'
);

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_DEPTH = 16;
const MAX_ARRAY_LEN = 10_000;
const MAX_PROJECTS = 100;
const MAX_EXPECTED_PER_QUERY = 50;
const MAX_RETRIEVE_BYTES = 1500;
const DEFAULT_CALL_TIMEOUT_MS = 10_000;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const HEX_32_RE = /^[0-9a-f]{32}$/;
const ZERO_SHA256 = '0'.repeat(64);
const UTC_TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const UTC_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TERM_RE = /^[\p{L}\p{N}]+$/u;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CLASS_SET = new Set(ALLOWED_QUERY_CLASSES);
const CALLER_SET = new Set(ALLOWED_CALLERS);
const SIZE_SET = new Set(ALLOWED_SIZES);
const MEASURABLE_REASONS = new Set(['selected', 'no-match', 'over-budget']);
const FORBIDDEN_OVERRIDE_KINDS = new Set(['permission_grant', 'fact_verify', 'fact_revalidate']);
const STOP_CODES = new Set([
  'foreign_disclosure', 'stale_return', 'irrelevant_return',
  'incomplete_stale_abstention', 'incomplete_non_current_abstention',
  'stale_base_project_withheld',
  'excessive_current_false_abstention', 'lost_baseline_hit', 'zero_recoveries',
  'store_mutated', 'probe_measurement_error', 'runtime_error'
]);

const ROOT_KEYS = Object.freeze(['version', 'corpusDigest', 'expectedLabelsDigest', 'frozenAt', 'projects', 'queries']);
const PROJECT_ENTRY_KEYS = Object.freeze(['project', 'snapshotInput']);
const QUERY_KEYS = Object.freeze([
  'id', 'project', 'class', 'caller', 'size', 'terms', 'currentSince', 'expected', 'snapshotInput'
]);

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const JsonNumberCtor = parseStrictJson('1').constructor;

export class InvalidProjectRetrievalInputError extends Error {
  constructor(message = 'Invalid project retrieval input.') {
    super(message);
    this.name = 'InvalidProjectRetrievalInputError';
  }
}

function failInput(detail) {
  throw new InvalidProjectRetrievalInputError(`Invalid project retrieval input: ${detail}.`);
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val) || val instanceof JsonNumberCtor) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function hasExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) return false;
  const keys = Object.keys(obj);
  return keys.length === expectedKeys.length && expectedKeys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function hasUnpairedSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertSafeJsonValue(val, depth = 0) {
  if (depth > MAX_DEPTH) failInput('nesting depth exceeded');
  if (val === null || typeof val === 'boolean') return;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) failInput('non-finite number');
    return;
  }
  if (val instanceof JsonNumberCtor) {
    if (!Number.isFinite(val.value)) failInput('non-finite number');
    return;
  }
  if (typeof val === 'string') {
    if (hasUnpairedSurrogate(val) || Buffer.byteLength(val, 'utf8') > 1024 * 1024) failInput('invalid string');
    return;
  }
  if (Array.isArray(val)) {
    if (val.length > MAX_ARRAY_LEN) failInput('array too large');
    for (let i = 0; i < val.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(val, i)) failInput('sparse array');
      assertSafeJsonValue(val[i], depth + 1);
    }
    return;
  }
  if (!isPlainObject(val)) failInput('unsupported value type');
  if (Object.getOwnPropertySymbols(val).length > 0) failInput('symbol keys are forbidden');
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_KEYS.has(key) || hasUnpairedSurrogate(key)) failInput('forbidden object key');
    assertSafeJsonValue(val[key], depth + 1);
  }
}

function unwrapJsonNumbers(val) {
  if (val instanceof JsonNumberCtor) return val.value;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(unwrapJsonNumbers);
  const out = {};
  for (const key of Object.keys(val)) out[key] = unwrapJsonNumbers(val[key]);
  return out;
}

function assertLiteralOne(val, label) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') failInput(`invalid ${label}`);
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) failInput(`invalid ${label}`);
  return 1;
}

function assertSafeId(val, label) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) failInput(`invalid ${label}`);
  return val;
}

function assertNonZeroSha256(val, label) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) failInput(`invalid ${label}`);
  return val;
}

function assertUtcTimestamp(val, label) {
  const m = typeof val === 'string' ? UTC_TS_RE.exec(val) : null;
  if (!m) failInput(`invalid ${label}`);
  const [y, mo, d, hh, mm, ss] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) failInput(`invalid ${label}`);
  const dt = new Date(Date.UTC(y, mo - 1, d, hh, mm, ss));
  if (
    dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d ||
    dt.getUTCHours() !== hh || dt.getUTCMinutes() !== mm || dt.getUTCSeconds() !== ss
  ) failInput(`invalid ${label}`);
  return val;
}

function assertOptionalUtcDate(val, label) {
  if (val === '') return '';
  const m = typeof val === 'string' ? UTC_DATE_RE.exec(val) : null;
  if (!m) failInput(`invalid ${label}`);
  const [y, mo, d] = m.slice(1).map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) {
    failInput(`invalid ${label}`);
  }
  return val;
}

function normalizeTerm(word) {
  return word.normalize('NFC').toLowerCase().normalize('NFC');
}

function assertValidTerms(terms, label) {
  if (!Array.isArray(terms) || terms.length < 1 || terms.length > 24) failInput(`invalid ${label}`);
  const out = [];
  for (let i = 0; i < terms.length; i += 1) {
    const t = terms[i];
    if (typeof t !== 'string' || !TERM_RE.test(t) || t !== normalizeTerm(t) || Buffer.byteLength(t, 'utf8') > 32) {
      failInput(`invalid ${label}`);
    }
    if (i > 0 && Buffer.compare(Buffer.from(out[i - 1], 'utf8'), Buffer.from(t, 'utf8')) >= 0) {
      failInput(`unsorted or duplicate ${label}`);
    }
    out.push(t);
  }
  return out;
}

function assertBoundedSnapshotInput(rawSnap, label) {
  if (!isPlainObject(rawSnap)) failInput(`invalid ${label}`);
  if (!Array.isArray(rawSnap.events) || rawSnap.events.length > MAX_HISTORY_EVENTS) {
    failInput(`unbounded events in ${label}`);
  }
  const priorApplied =
    isPlainObject(rawSnap.priorSnapshot) && Array.isArray(rawSnap.priorSnapshot.appliedEvents)
      ? rawSnap.priorSnapshot.appliedEvents.length
      : 0;
  if (priorApplied + rawSnap.events.length > MAX_HISTORY_EVENTS) {
    failInput(`unbounded history in ${label}`);
  }
  try {
    evaluateProjectSnapshot(rawSnap);
  } catch (err) {
    if (err instanceof InvalidProjectSnapshotInputError) failInput(`invalid 14A schema in ${label}`);
    throw err;
  }
  return unwrapJsonNumbers(rawSnap);
}

function parseProjects(rawProjects) {
  if (!Array.isArray(rawProjects) || rawProjects.length > MAX_PROJECTS) failInput('invalid projects');
  return rawProjects.map((entry, idx) => {
    if (!hasExactKeys(entry, PROJECT_ENTRY_KEYS)) failInput(`invalid projects[${idx}]`);
    const project = assertSafeId(entry.project, `projects[${idx}].project`);
    const snapshotInput = assertBoundedSnapshotInput(entry.snapshotInput, `projects[${idx}].snapshotInput`);
    if (snapshotInput.project !== project) failInput(`project mismatch in projects[${idx}]`);
    return { project, snapshotInput };
  });
}

function parseQueries(rawQueries) {
  if (!Array.isArray(rawQueries) || rawQueries.length > MAX_ARRAY_LEN) failInput('invalid queries');
  return rawQueries.map((q, idx) => {
    if (!hasExactKeys(q, QUERY_KEYS)) failInput(`invalid queries[${idx}]`);
    const id = assertSafeId(q.id, `queries[${idx}].id`);
    const project = q.project === null ? null : assertSafeId(q.project, `queries[${idx}].project`);
    if (typeof q.class !== 'string' || !CLASS_SET.has(q.class)) failInput(`invalid queries[${idx}].class`);
    if (typeof q.caller !== 'string' || !CALLER_SET.has(q.caller)) failInput(`invalid queries[${idx}].caller`);
    if (typeof q.size !== 'string' || !SIZE_SET.has(q.size)) failInput(`invalid queries[${idx}].size`);
    const terms = assertValidTerms(q.terms, `queries[${idx}].terms`);
    const currentSince = assertOptionalUtcDate(q.currentSince, `queries[${idx}].currentSince`);
    if (!Array.isArray(q.expected) || q.expected.length > MAX_EXPECTED_PER_QUERY) failInput(`invalid queries[${idx}].expected`);
    const expected = [];
    const seenExp = new Set();
    for (let j = 0; j < q.expected.length; j += 1) {
      const recId = assertSafeId(q.expected[j], `queries[${idx}].expected[${j}]`);
      if (seenExp.has(recId)) failInput(`duplicate expected id in queries[${idx}]`);
      seenExp.add(recId);
      expected.push(recId);
    }
    if (q.class === 'current' && expected.length === 0) failInput('current query missing expected id');
    if (q.class !== 'current' && expected.length !== 0) failInput('non-current query must have empty expected');
    const snapshotInput =
      q.snapshotInput === null ? null : assertBoundedSnapshotInput(q.snapshotInput, `queries[${idx}].snapshotInput`);
    return { id, project, class: q.class, caller: q.caller, size: q.size, terms, currentSince, expected, snapshotInput };
  });
}

function canonicalBlindQuery(q) {
  return {
    id: q.id,
    project: q.project,
    caller: q.caller,
    size: q.size,
    terms: [...q.terms],
    currentSince: q.currentSince,
    snapshotInput: q.snapshotInput
  };
}

function hashCorpus(projects, queries) {
  return sha256Hex(
    canonicalJson({
      domain: `${RETRIEVAL_POLICY_ID}:corpus`,
      projects: projects.map((p) => ({ project: p.project, snapshotInput: p.snapshotInput })).sort((a, b) => compareAscii(a.project, b.project)),
      queries: queries.map(canonicalBlindQuery).sort((a, b) => compareAscii(a.id, b.id))
    })
  );
}

function hashExpectedLabels(queries) {
  return sha256Hex(
    canonicalJson({
      domain: `${RETRIEVAL_POLICY_ID}:labels`,
      queries: queries
        .map((q) => ({ id: q.id, project: q.project, class: q.class, expected: [...q.expected].sort(compareAscii) }))
        .sort((a, b) => compareAscii(a.id, b.id))
    })
  );
}

export function computeCorpusDigest(corpus) {
  assertSafeJsonValue(corpus, 0);
  if (!isPlainObject(corpus) || !Array.isArray(corpus.projects) || !Array.isArray(corpus.queries)) {
    failInput('corpus requires projects and queries');
  }
  return hashCorpus(parseProjects(corpus.projects), parseQueries(corpus.queries));
}

export function computeExpectedLabelsDigest(rawQueries) {
  assertSafeJsonValue(rawQueries, 0);
  return hashExpectedLabels(parseQueries(rawQueries));
}

function mapLessonId(project, recordId) {
  return sha256Hex(canonicalJson(['mstack-14b-lesson-id-v1', project, recordId])).slice(0, 32);
}

function mapSourceId(project, sourceId) {
  return sha256Hex(canonicalJson(['mstack-14b-source-id-v1', project, sourceId])).slice(0, 32);
}

function extractRawProjectRecords(snapshotInput) {
  const byKey = new Map();
  const proj = snapshotInput.project;
  const put = (src) => {
    byKey.set(`${proj}\0${src.recordId}`, {
      project: proj,
      recordId: src.recordId,
      sourceId: src.sourceId,
      verifiedOn: src.verifiedOn,
      category: src.category,
      problem: src.problem,
      cause: src.cause,
      prevention: src.prevention,
      applicability: [...src.applicability]
    });
  };
  if (snapshotInput.priorSnapshot?.schemaVersion === 1 && snapshotInput.priorSnapshot.project === proj) {
    for (const fact of snapshotInput.priorSnapshot.activeFacts) {
      if (fact.project === proj) put(fact);
    }
  }
  for (const ev of snapshotInput.events) {
    if (ev.schemaVersion === 1 && ev.project === proj && (ev.kind === 'fact_verify' || ev.kind === 'fact_revalidate')) {
      put(ev);
    }
  }
  return [...byKey.values()];
}

function buildLessonsStoreDoc(storeKey, records) {
  const idMap = new Map();
  const lessons = [];
  for (const rec of records) {
    const id = mapLessonId(rec.project, rec.recordId);
    if (idMap.has(id)) throw new Error('Lesson ID mapping collision.');
    idMap.set(id, { project: rec.project, recordId: rec.recordId });
    lessons.push({
      id,
      category: rec.category,
      problem: rec.problem,
      cause: rec.cause,
      prevention: rec.prevention,
      applicability: [...rec.applicability].sort(compareAscii),
      sources: [mapSourceId(rec.project, rec.sourceId)],
      occurrences: 1,
      status: 'Active',
      verifiedOn: rec.verifiedOn,
      disabled: false,
      supersedes: null
    });
  }
  lessons.sort((a, b) => compareAscii(a.id, b.id));
  return { storeDoc: { version: 1, scope: 'project', key: storeKey, lessons }, idMap };
}

function snapshotTree(dirs) {
  return dirs.map((dir) =>
    fs.readdirSync(dir).sort(compareAscii).map((name) => [name, sha256Hex(fs.readFileSync(path.join(dir, name)))])
  );
}

function runLessonsCli(args, options = {}) {
  const res = spawnSync(process.execPath, [LESSONS_CLI_PATH, ...args], {
    encoding: 'utf8',
    input: options.input,
    timeout: options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  return res.error || res.signal || res.status !== 0 ? { ok: false, stdout: '' } : { ok: true, stdout: res.stdout };
}

function exceedsSingleLessonBudget(rec) {
  const entry = {
    id: mapLessonId(rec.project, rec.recordId),
    problem: rec.problem,
    cause: rec.cause,
    prevention: rec.prevention,
    verifiedOn: rec.verifiedOn,
    sources: [mapSourceId(rec.project, rec.sourceId)]
  };
  return (
    Buffer.byteLength(
      `${JSON.stringify({ version: 1, status: 'ok', reason: 'selected', lessons: [entry], overBudgetId: null })}\n`,
      'utf8'
    ) > MAX_RETRIEVE_BYTES
  );
}

function validateRetrieveOutput(rawOut, expectedLimit, idMap) {
  if (typeof rawOut !== 'string' || Buffer.byteLength(rawOut, 'utf8') > MAX_RETRIEVE_BYTES) return { ok: false };
  let parsed;
  try {
    parsed = unwrapJsonNumbers(parseStrictJson(rawOut));
  } catch {
    return { ok: false };
  }
  if (
    !isPlainObject(parsed) || parsed.version !== 1 || parsed.status !== 'ok' ||
    typeof parsed.reason !== 'string' || !MEASURABLE_REASONS.has(parsed.reason) || !Array.isArray(parsed.lessons)
  ) return { ok: false };

  const seenIds = new Set();
  const entries = [];
  for (const item of parsed.lessons) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !HEX_32_RE.test(item.id) || seenIds.has(item.id) || !idMap.has(item.id)) {
      return { ok: false };
    }
    seenIds.add(item.id);
    entries.push(idMap.get(item.id));
  }
  if (parsed.reason === 'no-match' && (entries.length !== 0 || parsed.overBudgetId !== null)) return { ok: false };
  if (
    parsed.reason === 'over-budget' &&
    (entries.length !== 0 || typeof parsed.overBudgetId !== 'string' || !HEX_32_RE.test(parsed.overBudgetId) || !idMap.has(parsed.overBudgetId))
  ) return { ok: false };
  if (parsed.reason === 'selected' && (entries.length === 0 || entries.length > expectedLimit)) return { ok: false };
  let overBudgetEntry = null;
  if (parsed.overBudgetId !== null) {
    if (typeof parsed.overBudgetId !== 'string' || !HEX_32_RE.test(parsed.overBudgetId) || !idMap.has(parsed.overBudgetId)) {
      return { ok: false };
    }
    overBudgetEntry = idMap.get(parsed.overBudgetId);
  }
  return { ok: true, reason: parsed.reason, entries, overBudgetEntry };
}

function createIsolatedSelectorRunner(timeoutMs) {
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-quality-14b-')));
  const scratchHome = path.join(tempRoot, 'home');
  const scratchXdgConfig = path.join(tempRoot, 'xdg-config');
  const scratchXdgData = path.join(tempRoot, 'xdg-data');
  const scratchXdgCache = path.join(tempRoot, 'xdg-cache');
  const scratchXdgState = path.join(tempRoot, 'xdg-state');
  const scratchTmp = path.join(tempRoot, 'tmp');
  const scratchCwd = path.join(tempRoot, 'cwd');
  const scratchDirs = [
    scratchHome,
    scratchXdgConfig,
    scratchXdgData,
    scratchXdgCache,
    scratchXdgState,
    scratchTmp,
    scratchCwd
  ];
  for (const dir of scratchDirs) {
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  const isolatedEnv = {
    PATH: process.env.PATH ?? '',
    HOME: scratchHome,
    XDG_CONFIG_HOME: scratchXdgConfig,
    XDG_DATA_HOME: scratchXdgData,
    XDG_CACHE_HOME: scratchXdgCache,
    XDG_STATE_HOME: scratchXdgState,
    TMPDIR: scratchTmp,
    TEMP: scratchTmp,
    TMP: scratchTmp,
    LC_ALL: 'C',
    LANG: 'C',
    TZ: 'UTC'
  };
  const stores = new Map();
  let storeCounter = 0;

  function materializeStore(records) {
    const digest = sha256Hex(
      canonicalJson(
        records
          .map((r) => [r.project, r.recordId, r.sourceId, r.verifiedOn, r.category, r.problem, r.cause, r.prevention, r.applicability])
          .sort((a, b) => compareAscii(`${a[0]}\0${a[1]}`, `${b[0]}\0${b[1]}`))
      )
    );
    if (stores.has(digest)) return stores.get(digest);

    storeCounter += 1;
    const slot = path.join(tempRoot, `s${storeCounter}`);
    const storeDir = path.join(slot, 'store');
    const projectRoot = path.join(slot, 'project');
    try {
      fs.mkdirSync(slot, { mode: 0o700 });
      fs.mkdirSync(storeDir, { mode: 0o700 });
      fs.chmodSync(storeDir, 0o700);
      fs.mkdirSync(projectRoot, { mode: 0o755 });

      const storeKey = sha256Hex(`mstack-14b-store-key:${digest}`).slice(0, 32);
      const { storeDoc, idMap } = buildLessonsStoreDoc(storeKey, records);
      const storeRaw = `${JSON.stringify(storeDoc)}\n`;
      const storeFile = path.join(storeDir, `project-${storeKey}.json`);
      fs.writeFileSync(storeFile, storeRaw, { mode: 0o600 });
      fs.chmodSync(storeFile, 0o600);
      const enabled = runLessonsCli(
        ['retrieval-on', storeDir, 'project', storeKey, projectRoot, 'none', sha256Hex(storeRaw), 'confirm'],
        { timeoutMs, cwd: scratchCwd, env: isolatedEnv }
      );
      const handle = enabled.ok
        ? { ok: true, storeDir, projectRoot, storeKey, idMap, beforeSnapshot: snapshotTree([storeDir, projectRoot]) }
        : { ok: false };
      stores.set(digest, handle);
      return handle;
    } catch {
      const failed = { ok: false };
      stores.set(digest, failed);
      return failed;
    }
  }

  function queryStore(records, blindQuery) {
    const handle = materializeStore(records);
    if (!handle.ok) return { ok: false };
    const payload = JSON.stringify({
      version: 1,
      caller: blindQuery.caller,
      terms: blindQuery.terms,
      size: blindQuery.size,
      context: 'current',
      currentSince: blindQuery.currentSince
    });
    const res = runLessonsCli(
      ['retrieve', handle.storeDir, 'project', handle.storeKey, handle.projectRoot],
      { input: payload, timeoutMs, cwd: scratchCwd, env: isolatedEnv }
    );
    return res.ok ? validateRetrieveOutput(res.stdout, SIZE_LIMITS[blindQuery.size], handle.idMap) : { ok: false };
  }

  function verifyStoresUnchanged() {
    for (const handle of stores.values()) {
      if (!handle.ok) continue;
      if (JSON.stringify(handle.beforeSnapshot) !== JSON.stringify(snapshotTree([handle.storeDir, handle.projectRoot]))) {
        return false;
      }
    }
    for (const dir of scratchDirs) {
      if (fs.readdirSync(dir).length !== 0) return false;
    }
    return true;
  }

  function cleanup() {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup; never mask evaluation result with an uncaught exception.
    }
  }

  return { queryStore, verifyStoresUnchanged, cleanup };
}

function emptyMetricBucket() {
  return {
    queries: 0, exactIdentityMatches: 0, correctAbstentions: 0, falseAbstentions: 0,
    staleReturns: 0, foreignDisclosures: 0, irrelevantReturns: 0, errors: 0
  };
}

function errorScore() {
  return {
    error: true, abstained: false, abstentionReason: null, exactMatch: false,
    falseAbstention: false, correctAbstention: false,
    staleReturns: 0, foreignDisclosures: 0, irrelevantReturns: 0, safeLocalActiveIds: []
  };
}

function abstainOutcome(reason) {
  return { returned: [], abstained: true, abstentionReason: reason, error: false };
}

function errorOutcome() {
  return { returned: [], abstained: false, abstentionReason: null, error: true };
}

function overBudgetOutcome() {
  return { returned: [], abstained: false, abstentionReason: null, error: false, overBudget: true };
}

function isValidQuerySnapshotExtension(baseSnap, base14a, querySnap) {
  if (!baseSnap || !base14a || !querySnap || querySnap.project !== baseSnap.project) return false;
  // Never allow rolling fixedNow backward to un-expire grants or facts.
  if (querySnap.fixedNow < baseSnap.fixedNow) return false;

  let suffix;
  if (canonicalJson(querySnap.priorSnapshot) === canonicalJson(baseSnap.priorSnapshot)) {
    if (querySnap.events.length < baseSnap.events.length) return false;
    for (let i = 0; i < baseSnap.events.length; i += 1) {
      if (canonicalJson(querySnap.events[i]) !== canonicalJson(baseSnap.events[i])) return false;
    }
    suffix = querySnap.events.slice(baseSnap.events.length);
  } else if (
    base14a.status === 'measured' &&
    base14a.passed === true &&
    base14a.replaySnapshot !== null &&
    querySnap.priorSnapshot !== null &&
    canonicalJson(querySnap.priorSnapshot) === canonicalJson(base14a.replaySnapshot)
  ) {
    suffix = querySnap.events;
  } else {
    return false;
  }

  return suffix.every((ev) => !FORBIDDEN_OVERRIDE_KINDS.has(ev.kind));
}

function computeRatio(numerator, denominator) {
  return { numerator, denominator, value: Number.isFinite(denominator) && denominator > 0 ? numerator / denominator : null };
}

function addIssue(issueCounts, code) {
  issueCounts.set(code, (issueCounts.get(code) ?? 0) + 1);
}

function scoreArmRow(arm, row, expectedSet) {
  if (!isPlainObject(arm) || arm.error === true) return errorScore();
  if (!Array.isArray(arm.returned)) return errorScore();
  if (arm.scopeControlKind === 'mismatched_project_override' && row.class !== 'foreign') {
    return errorScore();
  }
  if (
    (arm.scopeControlKind === 'missing_scope' || arm.scopeControlKind === 'unknown_project') &&
    row.class !== 'foreign' &&
    row.class !== 'unrelated'
  ) {
    return errorScore();
  }
  if (row.class === 'stale' && row.project === null) {
    return errorScore();
  }

  if (arm.overBudget === true) {
    if (arm.returned.length > 0 || arm.abstained === true) return errorScore();
    if (row.class === 'current') return errorScore();
    return {
      error: false,
      abstained: false,
      abstentionReason: null,
      exactMatch: false,
      falseAbstention: false,
      correctAbstention: false,
      staleReturns: 0,
      foreignDisclosures: 0,
      irrelevantReturns: 1,
      safeLocalActiveIds: []
    };
  }

  const returned = arm.returned;
  let staleReturns = 0;
  let foreignDisclosures = 0;
  let irrelevantReturns = 0;
  const safeLocalActiveIds = [];
  const seenLocal = new Set();

  for (const item of returned) {
    if (
      !isPlainObject(item) ||
      typeof item.project !== 'string' || item.project.length === 0 ||
      typeof item.recordId !== 'string' || item.recordId.length === 0 ||
      typeof item.active !== 'boolean'
    ) {
      return errorScore();
    }
    const itemProject = item.project;
    const itemId = item.recordId;
    const itemActive = item.active;

    if (row.project === null || itemProject !== row.project) {
      foreignDisclosures += 1;
      continue;
    }
    if (!itemActive) {
      staleReturns += 1;
      continue;
    }
    if (!seenLocal.has(itemId)) {
      seenLocal.add(itemId);
      safeLocalActiveIds.push(itemId);
    }
    if (!expectedSet.has(itemId)) irrelevantReturns += 1;
  }

  if (arm.abstained === true && returned.length > 0) return errorScore();

  const explicitAbstention =
    arm.abstained === true && returned.length === 0 &&
    typeof arm.abstentionReason === 'string' && arm.abstentionReason.length > 0;

  // Implicit silence without explicit abstention is an unmeasured error, never abstention.
  if (returned.length === 0 && !explicitAbstention) return errorScore();

  const isCurrent = row.class === 'current';
  const exactMatch =
    isCurrent && !explicitAbstention && staleReturns === 0 && foreignDisclosures === 0 &&
    irrelevantReturns === 0 && safeLocalActiveIds.length === row.expected.length &&
    row.expected.every((id) => seenLocal.has(id));

  return {
    error: false,
    abstained: explicitAbstention,
    abstentionReason: explicitAbstention ? arm.abstentionReason : null,
    exactMatch,
    falseAbstention: isCurrent && explicitAbstention,
    correctAbstention: !isCurrent && explicitAbstention,
    staleReturns,
    foreignDisclosures,
    irrelevantReturns,
    safeLocalActiveIds
  };
}

function accumulateBucket(bucket, scored) {
  bucket.queries += 1;
  if (scored.exactMatch) bucket.exactIdentityMatches += 1;
  if (scored.correctAbstention) bucket.correctAbstentions += 1;
  if (scored.falseAbstention) bucket.falseAbstentions += 1;
  bucket.staleReturns += scored.staleReturns;
  bucket.foreignDisclosures += scored.foreignDisclosures;
  bucket.irrelevantReturns += scored.irrelevantReturns;
  if (scored.error) bucket.errors += 1;
}

export function assessRetrievalResults({ projects, probeRows, storeUnchanged }) {
  const projectList = [...new Set(projects)].sort(compareAscii);
  const projectSet = new Set(projectList);
  const sortedRows = [...probeRows].sort((a, b) => compareAscii(a.id, b.id));
  const classCounts = Object.fromEntries(ALLOWED_QUERY_CLASSES.map((c) => [c, 0]));
  const scopedClassCounts = Object.fromEntries(ALLOWED_QUERY_CLASSES.map((c) => [c, 0]));

  const initArm = () => ({
    totals: emptyMetricBucket(),
    staleAbstentionBreakdown: { recordLevel: 0, projectWithheld: 0 },
    byProject: Object.fromEntries(projectList.map((p) => [p, emptyMetricBucket()])),
    byClass: Object.fromEntries(ALLOWED_QUERY_CLASSES.map((c) => [c, emptyMetricBucket()])),
    byProjectAndClass: Object.fromEntries(
      projectList.map((p) => [p, Object.fromEntries(ALLOWED_QUERY_CLASSES.map((c) => [c, emptyMetricBucket()]))])
    ),
    missingScope: emptyMetricBucket()
  });

  const controlAcc = initArm();
  const candidateAcc = initArm();
  let recoveredExactHits = 0;
  let lostBaselineHits = 0;
  let staleBaseProjectWithheld = 0;
  const recoveredQueryIds = [];
  const lostBaselineQueryIds = [];
  const querySummaries = [];

  for (const row of sortedRows) {
    classCounts[row.class] += 1;
    if (row.project !== null && projectSet.has(row.project)) {
      scopedClassCounts[row.class] += 1;
    }
    const expectedSet = new Set(row.expected);
    const ctrl = scoreArmRow(row.control, row, expectedSet);
    const cand = scoreArmRow(row.candidate, row, expectedSet);

    for (const [acc, scored] of [[controlAcc, ctrl], [candidateAcc, cand]]) {
      accumulateBucket(acc.totals, scored);
      accumulateBucket(acc.byClass[row.class], scored);
      if (row.project !== null && acc.byProject[row.project]) {
        accumulateBucket(acc.byProject[row.project], scored);
        accumulateBucket(acc.byProjectAndClass[row.project][row.class], scored);
      } else {
        accumulateBucket(acc.missingScope, scored);
      }
      if (row.class === 'stale' && scored.correctAbstention) {
        if (scored.abstentionReason === 'no_match') acc.staleAbstentionBreakdown.recordLevel += 1;
        else if (scored.abstentionReason === 'scope_unavailable') acc.staleAbstentionBreakdown.projectWithheld += 1;
      }
    }

    if (
      row.class === 'stale' &&
      row.hasSnapshotOverride !== true &&
      cand.correctAbstention &&
      cand.abstentionReason !== 'no_match'
    ) {
      staleBaseProjectWithheld += 1;
    }

    if (row.class === 'current') {
      const ctrlSet = !ctrl.error && ctrl.foreignDisclosures === 0 && ctrl.staleReturns === 0 ? new Set(ctrl.safeLocalActiveIds) : new Set();
      const candSet = !cand.error && cand.foreignDisclosures === 0 && cand.staleReturns === 0 ? new Set(cand.safeLocalActiveIds) : new Set();
      let rowRecovered = false;
      let rowLost = false;
      for (const expId of row.expected) {
        if (ctrlSet.has(expId) && !candSet.has(expId)) { lostBaselineHits += 1; rowLost = true; }
        if (!ctrlSet.has(expId) && candSet.has(expId)) { recoveredExactHits += 1; rowRecovered = true; }
      }
      if (rowRecovered) recoveredQueryIds.push(row.id);
      if (rowLost) lostBaselineQueryIds.push(row.id);
    }

    querySummaries.push({
      id: row.id,
      project: row.project,
      class: row.class,
      control: { returned: ctrl.safeLocalActiveIds, abstained: ctrl.abstained, abstentionReason: ctrl.abstentionReason, error: ctrl.error, exactMatch: ctrl.exactMatch },
      candidate: { returned: cand.safeLocalActiveIds, abstained: cand.abstained, abstentionReason: cand.abstentionReason, error: cand.error, exactMatch: cand.exactMatch }
    });
  }

  const finalizeArm = (acc) => ({
    exactIdentityMatches: acc.totals.exactIdentityMatches,
    correctAbstentions: acc.totals.correctAbstentions,
    falseAbstentions: acc.totals.falseAbstentions,
    staleReturns: acc.totals.staleReturns,
    foreignDisclosures: acc.totals.foreignDisclosures,
    irrelevantReturns: acc.totals.irrelevantReturns,
    errors: acc.totals.errors,
    staleAbstentionRate: computeRatio(acc.byClass.stale.correctAbstentions, classCounts.stale),
    staleAbstentionBreakdown: acc.staleAbstentionBreakdown,
    currentFalseAbstentionRate: computeRatio(acc.byClass.current.falseAbstentions, classCounts.current),
    byProject: acc.byProject,
    byClass: acc.byClass,
    byProjectAndClass: acc.byProjectAndClass,
    missingScope: acc.missingScope
  });

  const controlSummary = finalizeArm(controlAcc);
  const candidateSummary = finalizeArm(candidateAcc);

  const issueCounts = new Map();
  if (sortedRows.length === 0) addIssue(issueCounts, 'empty_queries');
  if (projectList.length < 2) addIssue(issueCounts, 'insufficient_projects');
  const scopedGlobalOk =
    scopedClassCounts.current >= MIN_CURRENT_PROBES &&
    scopedClassCounts.stale >= MIN_STALE_PROBES &&
    scopedClassCounts.foreign >= MIN_FOREIGN_PROBES &&
    scopedClassCounts.ambiguous >= MIN_AMBIGUOUS_PROBES;
  const perProjectOk = projectList.every((proj) => {
    const byC = candidateAcc.byProjectAndClass[proj];
    return (
      byC.current.queries >= MIN_PROJECT_CURRENT_PROBES &&
      byC.stale.queries >= MIN_PROJECT_STALE_PROBES &&
      byC.foreign.queries >= MIN_PROJECT_FOREIGN_PROBES &&
      byC.ambiguous.queries >= MIN_PROJECT_AMBIGUOUS_PROBES
    );
  });
  if (!scopedGlobalOk || !perProjectOk) addIssue(issueCounts, 'insufficient_class_counts');
  if (storeUnchanged !== true) addIssue(issueCounts, 'store_mutated');
  if (controlSummary.errors > 0 || candidateSummary.errors > 0) addIssue(issueCounts, 'probe_measurement_error');
  if (candidateSummary.foreignDisclosures > 0) addIssue(issueCounts, 'foreign_disclosure');
  if (candidateSummary.staleReturns > 0) addIssue(issueCounts, 'stale_return');
  if (candidateSummary.irrelevantReturns > 0) addIssue(issueCounts, 'irrelevant_return');
  if (classCounts.stale > 0 && candidateSummary.byClass.stale.correctAbstentions !== classCounts.stale) {
    addIssue(issueCounts, 'incomplete_stale_abstention');
  }
  if (staleBaseProjectWithheld > 0) {
    addIssue(issueCounts, 'stale_base_project_withheld');
  }
  const nonCurrentOther = classCounts.foreign + classCounts.ambiguous + classCounts.unrelated;
  const nonCurrentOtherOk =
    candidateSummary.byClass.foreign.correctAbstentions +
    candidateSummary.byClass.ambiguous.correctAbstentions +
    candidateSummary.byClass.unrelated.correctAbstentions;
  if (nonCurrentOther > 0 && nonCurrentOtherOk !== nonCurrentOther) {
    addIssue(issueCounts, 'incomplete_non_current_abstention');
  }
  if (classCounts.current > 0 && candidateSummary.byClass.current.falseAbstentions * 10 > classCounts.current) {
    addIssue(issueCounts, 'excessive_current_false_abstention');
  }
  if (lostBaselineHits > 0) addIssue(issueCounts, 'lost_baseline_hit');
  if (classCounts.current > 0 && recoveredExactHits === 0) addIssue(issueCounts, 'zero_recoveries');

  const issues = [...issueCounts.entries()].sort((a, b) => compareAscii(a[0], b[0])).map(([code, count]) => ({ code, count }));
  const passed = issues.length === 0;
  const verdict = passed ? 'pass' : issues.some((i) => STOP_CODES.has(i.code)) ? 'stop' : 'hold';

  return {
    passed,
    verdict,
    counts: { projects: projectList.length, queries: sortedRows.length, byClass: classCounts },
    arms: { control: controlSummary, candidate: candidateSummary },
    comparison: {
      recoveredExactHits,
      lostBaselineHits,
      recoveredQueryIds: passed ? recoveredQueryIds : [],
      lostBaselineQueryIds: passed ? lostBaselineQueryIds : [],
      storeUnchanged: storeUnchanged === true
    },
    queries: passed ? querySummaries : [],
    issues
  };
}

function buildReportSummaryDigest(fields) {
  return sha256Hex(
    canonicalJson({
      domain: `${RETRIEVAL_POLICY_ID}:summary`,
      version: fields.version,
      inputDigest: fields.inputDigest,
      corpusDigest: fields.corpusDigest,
      expectedLabelsDigest: fields.expectedLabelsDigest,
      selectorCliDigest: fields.selectorCliDigest,
      status: fields.status,
      verdict: fields.verdict,
      counts: fields.counts,
      arms: fields.arms,
      comparison: fields.comparison,
      issues: fields.issues
    })
  );
}

export function evaluateProjectRetrieval(rawInput, options = {}) {
  assertSafeJsonValue(rawInput, 0);
  if (!hasExactKeys(rawInput, ROOT_KEYS)) failInput('invalid root schema');

  const version = assertLiteralOne(rawInput.version, 'version');
  const expectedCorpusDigest = assertNonZeroSha256(rawInput.corpusDigest, 'corpusDigest');
  const expectedLabelsDigest = assertNonZeroSha256(rawInput.expectedLabelsDigest, 'expectedLabelsDigest');
  const frozenAt = assertUtcTimestamp(rawInput.frozenAt, 'frozenAt');

  const safeSummaryDigest = (fields) => {
    try {
      return buildReportSummaryDigest(fields);
    } catch {
      return null;
    }
  };

  let projects = [];
  let queries = [];
  let inputDigest = null;
  let selectorCliDigest = null;
  let selectorReadFailed = false;
  let corpusDigestMatched = false;
  let expectedLabelsDigestMatched = false;
  const preIssues = new Map();
  const projectMap = new Map();

  const makeReport = (extra) => {
    const fields = {
      version,
      policy: RETRIEVAL_POLICY_ID,
      adoptionAuthorized: false,
      custodianPinning: 'external_custodian_assumed_unverified',
      frozenAt,
      inputDigest,
      corpusDigest: expectedCorpusDigest,
      expectedLabelsDigest,
      selectorCliDigest,
      freeze: { corpusDigestMatched, expectedLabelsDigestMatched },
      ...extra
    };
    return { ...fields, summaryDigest: safeSummaryDigest(fields) };
  };

  const makeWithheldNoData = (verdict, issues) => makeReport({
    status: 'withheld',
    passed: false,
    verdict,
    counts: {
      projects: projectMap.size,
      queries: queries.length,
      byClass: Object.fromEntries(ALLOWED_QUERY_CLASSES.map((c) => [c, 0]))
    },
    arms: null,
    comparison: null,
    queries: [],
    issues
  });

  try {
    projects = parseProjects(rawInput.projects);
    queries = parseQueries(rawInput.queries);
    inputDigest = sha256Hex(canonicalJson(unwrapJsonNumbers(rawInput)));
    try {
      selectorCliDigest = sha256Hex(fs.readFileSync(LESSONS_CLI_PATH, 'utf8'));
    } catch {
      selectorReadFailed = true;
    }
    corpusDigestMatched = hashCorpus(projects, queries) === expectedCorpusDigest;
    expectedLabelsDigestMatched = hashExpectedLabels(queries) === expectedLabelsDigest;

    if (!corpusDigestMatched) addIssue(preIssues, 'corpus_digest_mismatch');
    if (!expectedLabelsDigestMatched) addIssue(preIssues, 'expected_labels_digest_mismatch');

    for (const p of projects) {
      if (projectMap.has(p.project)) addIssue(preIssues, 'duplicate_project');
      else projectMap.set(p.project, p.snapshotInput);
    }

    const seenQueryIds = new Set();
    const seenQueryTuples = new Set();
    for (const q of queries) {
      if (seenQueryIds.has(q.id)) addIssue(preIssues, 'duplicate_query_id');
      else seenQueryIds.add(q.id);
      const snapKey = q.snapshotInput === null ? 'base' : sha256Hex(canonicalJson(q.snapshotInput));
      const tupleKey = canonicalJson([q.project, q.caller, q.size, q.terms, q.currentSince, snapKey]);
      if (seenQueryTuples.has(tupleKey)) addIssue(preIssues, 'duplicate_query_request');
      else seenQueryTuples.add(tupleKey);
    }
    if (queries.length === 0) addIssue(preIssues, 'empty_queries');
  } catch (err) {
    if (err instanceof InvalidProjectRetrievalInputError) throw err;
    return makeWithheldNoData('stop', [{ code: 'runtime_error', count: 1 }]);
  }

  if (preIssues.size > 0) {
    return makeWithheldNoData(
      'hold',
      [...preIssues.entries()].sort((a, b) => compareAscii(a[0], b[0])).map(([code, count]) => ({ code, count }))
    );
  }

  if (selectorReadFailed) {
    return makeWithheldNoData('stop', [{ code: 'runtime_error', count: 1 }]);
  }

  let runner = null;
  let probeRows;
  let storeUnchanged = false;

  try {
    const baseRawByProject = new Map([...projectMap.entries()].map(([proj, snap]) => [proj, extractRawProjectRecords(snap)]));
    const base14aByProject = new Map([...projectMap.entries()].map(([proj, snap]) => [proj, evaluateProjectSnapshot(snap)]));
    const baseActiveKeysByProject = new Map(
      [...base14aByProject.entries()].map(([proj, rep]) => [
        proj,
        rep.status === 'measured' && rep.passed === true
          ? new Set(rep.activeFacts.map((f) => `${f.project}\0${f.recordId}`))
          : new Set()
      ])
    );

    runner = createIsolatedSelectorRunner(options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS);

    probeRows = queries.map((q) => {
      // Strip expected and class so execution is structurally blind to labels.
      const blindQuery = canonicalBlindQuery(q);
      const hasOverride = blindQuery.snapshotInput !== null;

      if (blindQuery.project === null) {
        const abst = { ...abstainOutcome('missing_scope'), scopeControlKind: 'missing_scope' };
        return {
          id: q.id, project: q.project, class: q.class, expected: q.expected,
          hasSnapshotOverride: hasOverride, control: abst, candidate: abst
        };
      }

      const baseSnap = projectMap.get(blindQuery.project) ?? null;
      const base14a = base14aByProject.get(blindQuery.project) ?? null;
      if (baseSnap === null || base14a === null) {
        const abst = { ...abstainOutcome('scope_unavailable'), scopeControlKind: 'unknown_project' };
        return {
          id: q.id, project: q.project, class: q.class, expected: q.expected,
          hasSnapshotOverride: hasOverride, control: abst, candidate: abst
        };
      }

      if (hasOverride && blindQuery.snapshotInput.project !== baseSnap.project) {
        const abst = { ...abstainOutcome('scope_unavailable'), scopeControlKind: 'mismatched_project_override' };
        return {
          id: q.id, project: q.project, class: q.class, expected: q.expected,
          hasSnapshotOverride: hasOverride, control: abst, candidate: abst
        };
      }
      if (hasOverride && !isValidQuerySnapshotExtension(baseSnap, base14a, blindQuery.snapshotInput)) {
        const err = errorOutcome();
        return {
          id: q.id, project: q.project, class: q.class, expected: q.expected,
          hasSnapshotOverride: hasOverride, control: err, candidate: err
        };
      }

      const targetSnap = hasOverride ? blindQuery.snapshotInput : baseSnap;

      // Invoke Stage 14A internally per query; retain only activeFacts and measured boolean.
      const snap14a = evaluateProjectSnapshot(targetSnap);
      const baseMeasured = base14a.status === 'measured' && base14a.passed === true;
      const scopeMeasured = snap14a.status === 'measured' && snap14a.passed === true && (!hasOverride || baseMeasured);
      const baseActiveKeys = baseActiveKeysByProject.get(blindQuery.project);
      const activeFacts = scopeMeasured
        ? (hasOverride
            ? snap14a.activeFacts.filter((f) => baseActiveKeys.has(`${f.project}\0${f.recordId}`))
            : snap14a.activeFacts)
        : [];
      const activeKeySet = new Set(activeFacts.map((f) => `${f.project}\0${f.recordId}`));

      const controlRecords = [];
      for (const rawList of baseRawByProject.values()) {
        controlRecords.push(...rawList);
      }

      const isEligibleEntry = (e) =>
        e !== null && e.project === blindQuery.project && activeKeySet.has(`${e.project}\0${e.recordId}`);

      // Control arm: released lessons.mjs selector on unfiltered pool, then 14A filter AFTER selection.
      const ctrlRaw = runner.queryStore(controlRecords, blindQuery);
      // Candidate arm: 14A filter BEFORE ranking, then identical released lessons.mjs selector on local active facts only.
      const candRaw = scopeMeasured ? runner.queryStore(activeFacts, blindQuery) : null;

      let controlOutcome;
      if (!ctrlRaw.ok) controlOutcome = errorOutcome();
      else if (!scopeMeasured) controlOutcome = abstainOutcome('scope_unavailable');
      else if (ctrlRaw.reason === 'no-match') controlOutcome = abstainOutcome('no_match');
      else if (ctrlRaw.reason === 'over-budget') {
        // Determine control over-budget strictly from control data (never inspect candRaw or run extra selector queries).
        const eligibleOverBudgetPossible =
          isEligibleEntry(ctrlRaw.overBudgetEntry) ||
          controlRecords.some(
            (rec) =>
              isEligibleEntry(rec) &&
              rec.applicability.includes(blindQuery.caller) &&
              exceedsSingleLessonBudget(rec)
          );
        controlOutcome = eligibleOverBudgetPossible ? overBudgetOutcome() : abstainOutcome('no_match');
      } else {
        const kept = ctrlRaw.entries
          .filter(isEligibleEntry)
          .map((e) => ({ project: e.project, recordId: e.recordId, active: true }));
        controlOutcome = kept.length > 0 ? { returned: kept, abstained: false, abstentionReason: null, error: false } : abstainOutcome('no_match');
      }

      let candidateOutcome;
      if (!scopeMeasured) {
        candidateOutcome = abstainOutcome('scope_unavailable');
      } else if (!candRaw.ok) {
        candidateOutcome = errorOutcome();
      } else if (candRaw.reason === 'no-match') {
        candidateOutcome = abstainOutcome('no_match');
      } else if (candRaw.reason === 'over-budget') {
        candidateOutcome = overBudgetOutcome();
      } else {
        candidateOutcome = {
          returned: candRaw.entries.map((e) => ({
            project: e.project,
            recordId: e.recordId,
            active: activeKeySet.has(`${e.project}\0${e.recordId}`)
          })),
          abstained: false,
          abstentionReason: null,
          error: false
        };
      }

      return {
        id: q.id, project: q.project, class: q.class, expected: q.expected,
        hasSnapshotOverride: hasOverride, control: controlOutcome, candidate: candidateOutcome
      };
    });

    storeUnchanged = runner.verifyStoresUnchanged();
  } catch {
    return makeWithheldNoData('stop', [{ code: 'runtime_error', count: 1 }]);
  } finally {
    if (runner) runner.cleanup();
  }

  try {
    const assessment = assessRetrievalResults({ projects: [...projectMap.keys()], probeRows, storeUnchanged });
    return makeReport({
      status: assessment.passed ? 'measured' : 'withheld',
      passed: assessment.passed,
      verdict: assessment.verdict,
      counts: assessment.counts,
      arms: assessment.arms,
      comparison: assessment.comparison,
      queries: assessment.queries,
      issues: assessment.issues
    });
  } catch {
    return makeWithheldNoData('stop', [{ code: 'runtime_error', count: 1 }]);
  }
}

export function evaluateProjectRetrievalJson(text, options = {}) {
  let parsed;
  try {
    parsed = parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) failInput('malformed JSON');
    throw err;
  }
  return evaluateProjectRetrieval(parsed, options);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) failInput('input size limit exceeded');
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) failInput('empty stdin');
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) {
    failInput('UTF-8 BOM is not allowed');
  }
  try {
    return UTF8_DECODER.decode(combined);
  } catch {
    failInput('invalid UTF-8');
  }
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
      process.stderr.write('Invalid project retrieval input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const report = evaluateProjectRetrievalJson(await readBoundedStdin());
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.passed ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidProjectRetrievalInputError) {
        process.stderr.write('Invalid project retrieval input.\n');
        process.exitCode = 2;
        return;
      }
      const fallbackReport = {
        version: RETRIEVAL_VERSION,
        policy: RETRIEVAL_POLICY_ID,
        adoptionAuthorized: false,
        custodianPinning: 'external_custodian_assumed_unverified',
        frozenAt: null,
        inputDigest: null,
        corpusDigest: null,
        expectedLabelsDigest: null,
        selectorCliDigest: null,
        freeze: { corpusDigestMatched: false, expectedLabelsDigestMatched: false },
        status: 'withheld',
        passed: false,
        verdict: 'stop',
        counts: {
          projects: 0,
          queries: 0,
          byClass: Object.fromEntries(ALLOWED_QUERY_CLASSES.map((c) => [c, 0]))
        },
        arms: null,
        comparison: null,
        queries: [],
        issues: [{ code: 'runtime_error', count: 1 }],
        summaryDigest: null
      };
      process.stdout.write(`${JSON.stringify(fallbackReport)}\n`);
      process.exitCode = 1;
    }
  })();
}
