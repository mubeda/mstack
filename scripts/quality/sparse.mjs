#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proposeSparse } from '../../plugins/mstack-learn/tests/fixtures/sparse-experiment.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const LEARN_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn/skills/mstack-learn');

export const DEFAULT_PANEL_PATH = path.join(HERE, 'sparse-panel.json');
export const CANDIDATE_MODULE_PATH = path.join(
  REPO_ROOT,
  'plugins/mstack-learn/tests/fixtures/sparse-experiment.mjs',
);
export const CLI_PATH = path.join(LEARN_SKILL_DIR, 'scripts/lessons.mjs');
const RETRIEVAL_DOC_PATH = path.join(LEARN_SKILL_DIR, 'references/retrieval.md');

export const DEFAULT_PANEL_DIGEST =
  '9cf5eb5c3923649feaf63a2bb3e9eadf993f6b743fb5aa573ee1e31a0736f490';
export const PINNED_CANDIDATE_DIGEST =
  '55155bc580fdf3fdb8c944faf497ac37712f6e2b77cef5fd27ec8f698829237d';
const DEFAULT_DISPUTED_QUERY_IDS = Object.freeze(['A03', 'A04', 'A06', 'A07', 'A08']);

const HEX_32_RE = /^[0-9a-f]{32}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const TERM_RE = /^[\p{L}\p{N}]+$/u;
const QUERY_CLASSES = new Set(['positive', 'ambiguous', 'unrelated']);
const SIZE_LIMITS = new Map([
  ['small', 1],
  ['standard', 3],
  ['complex', 5],
]);
const CALLERS = new Set(['spec', 'plan', 'build', 'review', 'diagnose', 'verify']);
const MEASURABLE_REASONS = new Set(['selected', 'no-match']);
const MISSING_PROOF_REASONS = new Set([
  'missing-determinism-proof',
  'missing-store-immutability-proof',
  'unverified-panel-digest',
  'unverified-candidate-digest',
]);
const REJECT_REASONS = new Set([
  'non-deterministic',
  'store-mutated',
  'competing-meaning-violation',
  'lost-relevant-id',
  'baseline-selection-changed',
  'newly-irrelevant-id',
  'zero-recoveries',
]);
const MAX_RETRIEVE_BYTES = 1500;
const DEFAULT_CALL_TIMEOUT_MS = 10000;

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function hashFile(filePath) {
  return sha256Hex(fs.readFileSync(filePath));
}

function loadSubjectExclusions() {
  const doc = fs.readFileSync(RETRIEVAL_DOC_PATH, 'utf8');
  const section = doc.split('## Subject policy v1')[1];
  const block = section?.match(/\n```text\n([a-z \n]+)\n```/)?.[1];
  if (!block) {
    throw new Error('could not read Subject policy v1 exclusions from retrieval.md');
  }
  const words = block.trim().split(/\s+/);
  if (words.length === 0) {
    throw new Error('empty Subject policy v1 exclusions');
  }
  return words;
}

function normalizeTerm(word) {
  return word.normalize('NFC').toLowerCase().normalize('NFC');
}

function normalizeRequestText(text) {
  return text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function assertValidTerms(terms, queryId) {
  if (!Array.isArray(terms) || terms.length < 1 || terms.length > 24) {
    throw new Error(`query ${queryId}: terms must contain 1 to 24 entries`);
  }
  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i];
    if (
      typeof term !== 'string' ||
      !TERM_RE.test(term) ||
      term !== normalizeTerm(term) ||
      Buffer.byteLength(term, 'utf8') > 32
    ) {
      throw new Error(`query ${queryId}: invalid term ${JSON.stringify(term)}`);
    }
    if (i > 0 && Buffer.compare(Buffer.from(terms[i - 1], 'utf8'), Buffer.from(term, 'utf8')) >= 0) {
      throw new Error(`query ${queryId}: terms must be strictly sorted unique UTF-8`);
    }
  }
}

export function loadAndValidatePanel(panelPath = DEFAULT_PANEL_PATH, options = {}) {
  const resolvedPath = path.resolve(panelPath);
  const isDefaultPanel = resolvedPath === path.resolve(DEFAULT_PANEL_PATH);
  const expectedDigest =
    options.expectedPanelDigest !== undefined && options.expectedPanelDigest !== null
      ? options.expectedPanelDigest
      : isDefaultPanel
        ? DEFAULT_PANEL_DIGEST
        : null;

  if (expectedDigest === null) {
    throw new Error('external panel requires explicit --expected-panel-digest');
  }
  if (typeof expectedDigest !== 'string' || !HEX_64_RE.test(expectedDigest)) {
    throw new Error('expectedPanelDigest must be 64 lowercase hex characters');
  }

  const raw = fs.readFileSync(resolvedPath);
  const panelDigest = sha256Hex(raw);
  if (panelDigest !== expectedDigest) {
    throw new Error(`panel digest mismatch: expected ${expectedDigest}, got ${panelDigest}`);
  }

  const panel = JSON.parse(raw.toString('utf8'));
  if (!panel || typeof panel !== 'object' || panel.version !== 1) {
    throw new Error('panel must be a version 1 object');
  }
  if (typeof panel.storeKey !== 'string' || !HEX_32_RE.test(panel.storeKey)) {
    throw new Error('panel.storeKey must be 32 lowercase hex characters');
  }
  const defaultCaller = panel.defaults?.caller ?? 'build';
  const defaultSize = panel.defaults?.size ?? 'standard';
  if (!CALLERS.has(defaultCaller) || !SIZE_LIMITS.has(defaultSize)) {
    throw new Error('invalid panel defaults');
  }
  if (!Array.isArray(panel.lessons) || panel.lessons.length === 0) {
    throw new Error('panel.lessons must be a non-empty array');
  }

  const lessonIds = new Set();
  for (const lesson of panel.lessons) {
    if (!lesson || typeof lesson !== 'object' || !HEX_32_RE.test(lesson.id)) {
      throw new Error(`invalid lesson id: ${JSON.stringify(lesson?.id)}`);
    }
    if (lessonIds.has(lesson.id)) {
      throw new Error(`duplicate lesson id: ${lesson.id}`);
    }
    lessonIds.add(lesson.id);
    for (const field of ['category', 'problem', 'cause', 'prevention']) {
      if (typeof lesson[field] !== 'string' || lesson[field].trim() === '') {
        throw new Error(`lesson ${lesson.id}: missing ${field}`);
      }
    }
  }

  if (!Array.isArray(panel.queries) || panel.queries.length === 0) {
    throw new Error('panel.queries must be a non-empty array');
  }
  const queryIds = new Set();
  const seenQueryKeys = new Set();
  const seenRequests = new Set();
  for (const q of panel.queries) {
    if (!q || typeof q !== 'object' || typeof q.id !== 'string' || q.id.trim() === '') {
      throw new Error('each query requires a non-empty string id');
    }
    if (queryIds.has(q.id)) {
      throw new Error(`duplicate query id: ${q.id}`);
    }
    queryIds.add(q.id);
    if (typeof q.class !== 'string' || !QUERY_CLASSES.has(q.class)) {
      throw new Error(`query ${q.id}: invalid class ${JSON.stringify(q.class)}`);
    }
    const caller = q.caller ?? defaultCaller;
    const size = q.size ?? defaultSize;
    if (!CALLERS.has(caller) || !SIZE_LIMITS.has(size)) {
      throw new Error(`query ${q.id}: invalid caller or size`);
    }
    assertValidTerms(q.terms, q.id);
    const queryKey = `${caller}\0${size}\0${q.terms.join('\0')}`;
    if (seenQueryKeys.has(queryKey)) {
      throw new Error(`duplicate query request (identical caller, size, and terms): ${q.id}`);
    }
    seenQueryKeys.add(queryKey);
    if (q.request !== undefined && q.request !== null) {
      if (typeof q.request !== 'string' || q.request.trim() === '') {
        throw new Error(`query ${q.id}: request must be a non-empty string`);
      }
      const normReq = normalizeRequestText(q.request);
      if (seenRequests.has(normReq)) {
        throw new Error(`duplicate query request text: ${q.id}`);
      }
      seenRequests.add(normReq);
    }
    if (!Array.isArray(q.expected)) {
      throw new Error(`query ${q.id}: expected must be an array`);
    }
    const seenExpected = new Set();
    for (const id of q.expected) {
      if (!lessonIds.has(id) || seenExpected.has(id)) {
        throw new Error(`query ${q.id}: invalid or duplicate expected id ${JSON.stringify(id)}`);
      }
      seenExpected.add(id);
    }
    if (q.class === 'positive' && q.expected.length === 0) {
      throw new Error(`query ${q.id}: positive query requires at least one expected id`);
    }
    if (q.class !== 'positive' && q.expected.length !== 0) {
      throw new Error(`query ${q.id}: ${q.class} query must have empty expected ids`);
    }
  }

  return { panel, panelDigest, panelVerified: true };
}

export function validateRetrieveResponse(response, context = {}) {
  const label = context.queryId
    ? `${context.stage ?? 'retrieve'} ${context.queryId}`
    : (context.stage ?? 'retrieve');
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error(`invalid measurement (${label}): retrieve response must be an object`);
  }
  if (response.version !== 1) {
    throw new Error(
      `invalid measurement (${label}): unsupported response version ${JSON.stringify(response.version)}`,
    );
  }
  if (response.status !== 'ok') {
    throw new Error(`invalid measurement (${label}): non-ok status ${JSON.stringify(response.status)}`);
  }
  if (typeof response.reason !== 'string' || !MEASURABLE_REASONS.has(response.reason)) {
    throw new Error(
      `invalid measurement (${label}): non-measurement reason ${JSON.stringify(response.reason)}`,
    );
  }
  if (!Array.isArray(response.lessons)) {
    throw new Error(`invalid measurement (${label}): lessons must be an array`);
  }
  const seenIds = new Set();
  for (const lesson of response.lessons) {
    if (
      !lesson ||
      typeof lesson !== 'object' ||
      Array.isArray(lesson) ||
      typeof lesson.id !== 'string' ||
      !HEX_32_RE.test(lesson.id)
    ) {
      throw new Error(`invalid measurement (${label}): malformed lesson entry`);
    }
    if (seenIds.has(lesson.id)) {
      throw new Error(`invalid measurement (${label}): duplicate lesson id ${lesson.id}`);
    }
    if (context.lessonIds && !context.lessonIds.has(lesson.id)) {
      throw new Error(`invalid measurement (${label}): unknown lesson id ${lesson.id}`);
    }
    seenIds.add(lesson.id);
  }
  if (response.reason === 'no-match') {
    if (response.lessons.length !== 0) {
      throw new Error(`invalid measurement (${label}): no-match response must have empty lessons`);
    }
    if (response.overBudgetId !== null) {
      throw new Error(`invalid measurement (${label}): no-match response must have null overBudgetId`);
    }
  } else {
    if (response.lessons.length === 0) {
      throw new Error(
        `invalid measurement (${label}): selected response must contain at least one lesson`,
      );
    }
    if (context.cliLimit !== undefined && response.lessons.length > context.cliLimit) {
      throw new Error(
        `invalid measurement (${label}): selected lessons exceed cliLimit ${context.cliLimit}`,
      );
    }
    if (
      response.overBudgetId !== null &&
      (typeof response.overBudgetId !== 'string' ||
        !HEX_32_RE.test(response.overBudgetId) ||
        (context.lessonIds && !context.lessonIds.has(response.overBudgetId)))
    ) {
      throw new Error(
        `invalid measurement (${label}): invalid overBudgetId ${JSON.stringify(response.overBudgetId)}`,
      );
    }
  }
  return response;
}

export function confirmedSparseId(proposal, result) {
  return Boolean(
    proposal &&
      result &&
      result.version === 1 &&
      result.status === 'ok' &&
      result.reason === 'selected' &&
      result.overBudgetId === null &&
      Array.isArray(result.lessons) &&
      result.lessons.length === 1 &&
      result.lessons[0]?.id === proposal.id,
  );
}

function runLessonsCli(args, options = {}) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
    input: options.input,
    timeout: options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`lessons.mjs ${args[0]} failed (exit ${res.status}): ${res.stderr.trim()}`);
  }
  return res.stdout;
}

function snapshotTree(dirs) {
  return dirs.map((dir) =>
    fs
      .readdirSync(dir)
      .sort()
      .map((name) => [name, sha256Hex(fs.readFileSync(path.join(dir, name)))]),
  );
}

function computeRatio(numerator, denominator) {
  return {
    numerator,
    denominator,
    value: Number.isFinite(denominator) && denominator > 0 ? numerator / denominator : null,
  };
}

function validateAssessmentRows(rows) {
  if (!Array.isArray(rows)) {
    throw new Error('rows must be an array');
  }
  const seenIds = new Set();
  const seenQueryKeys = new Set();
  const seenRequests = new Set();

  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id.trim() === '') {
      throw new Error('each row requires a non-empty string id');
    }
    if (seenIds.has(row.id)) {
      throw new Error(`duplicate query id: ${row.id}`);
    }
    seenIds.add(row.id);

    if (typeof row.class !== 'string' || !QUERY_CLASSES.has(row.class)) {
      throw new Error(`query ${row.id}: invalid class ${JSON.stringify(row.class)}`);
    }
    if (!Array.isArray(row.expected) || new Set(row.expected).size !== row.expected.length) {
      throw new Error(`query ${row.id}: expected must be an array of unique ids`);
    }
    if (row.class === 'positive' && row.expected.length === 0) {
      throw new Error(`query ${row.id}: positive query requires at least one expected id`);
    }
    if (row.class !== 'positive' && row.expected.length !== 0) {
      throw new Error(`query ${row.id}: ${row.class} query must have empty expected ids`);
    }
    if (!Array.isArray(row.terms) || row.terms.length === 0) {
      throw new Error(`query ${row.id}: terms must be a non-empty array`);
    }
    const normTerms = row.terms.map((t) => normalizeTerm(String(t))).sort();
    const queryKey = `${row.caller ?? ''}\0${row.size ?? ''}\0${normTerms.join('\0')}`;
    if (seenQueryKeys.has(queryKey)) {
      throw new Error(`duplicate query request (identical caller, size, and terms): ${row.id}`);
    }
    seenQueryKeys.add(queryKey);

    if (typeof row.size !== 'string' || !SIZE_LIMITS.has(row.size)) {
      throw new Error(`query ${row.id}: invalid size ${JSON.stringify(row.size)}`);
    }
    const expectedLimit = SIZE_LIMITS.get(row.size);
    if (row.cliLimit !== expectedLimit) {
      throw new Error(
        `query ${row.id}: cliLimit must equal ${expectedLimit} for size ${row.size}`,
      );
    }

    if (typeof row.request === 'string' && row.request.trim() !== '') {
      const normReq = normalizeRequestText(row.request);
      if (seenRequests.has(normReq)) {
        throw new Error(`duplicate query request text: ${row.id}`);
      }
      seenRequests.add(normReq);
    }
    for (const armName of ['baseline', 'candidate']) {
      const arm = row[armName];
      if (!arm || typeof arm !== 'object' || Array.isArray(arm) || !Array.isArray(arm.returned)) {
        throw new Error(`invalid measurement (query ${row.id} ${armName}): missing returned list`);
      }
      if (typeof arm.reason !== 'string' || !MEASURABLE_REASONS.has(arm.reason)) {
        throw new Error(
          `invalid measurement (query ${row.id} ${armName}): non-measurement reason ${JSON.stringify(arm.reason)}`,
        );
      }
      const seenReturned = new Set();
      for (const id of arm.returned) {
        if (typeof id !== 'string' || !HEX_32_RE.test(id)) {
          throw new Error(
            `invalid measurement (query ${row.id} ${armName}): invalid returned id ${JSON.stringify(id)}`,
          );
        }
        if (seenReturned.has(id)) {
          throw new Error(
            `invalid measurement (query ${row.id} ${armName}): duplicate returned id ${id}`,
          );
        }
        seenReturned.add(id);
      }
      if (arm.returned.length > row.cliLimit) {
        throw new Error(
          `invalid measurement (query ${row.id} ${armName}): returned ids exceed cliLimit ${row.cliLimit}`,
        );
      }
      if (arm.reason === 'no-match' && arm.returned.length !== 0) {
        throw new Error(
          `invalid measurement (query ${row.id} ${armName}): no-match reason must have empty returned list`,
        );
      }
      if (arm.reason === 'selected' && arm.returned.length === 0) {
        throw new Error(
          `invalid measurement (query ${row.id} ${armName}): selected reason must have non-empty returned list`,
        );
      }
    }
    if (row.candidate.extraReads !== 0 && row.candidate.extraReads !== 1) {
      throw new Error(
        `query ${row.id}: candidate.extraReads must be integer 0 or 1, got ${JSON.stringify(row.candidate.extraReads)}`,
      );
    }
  }
}

function summarizeArm(rows, armKey) {
  let returnedIds = 0;
  let truePositives = 0;
  let falsePositives = 0;
  let missingIds = 0;
  let expectedIdsAtLimit = 0;
  const neg = {
    unrelated: { queries: 0, nonemptyQueries: 0, returnedIds: 0 },
    ambiguous: { queries: 0, nonemptyQueries: 0, returnedIds: 0 },
  };

  for (const row of rows) {
    const arm = row[armKey];
    const expectedSet = new Set(row.expected);
    expectedIdsAtLimit += Math.min(row.expected.length, row.cliLimit);
    returnedIds += arm.returned.length;
    for (const id of arm.returned) {
      if (expectedSet.has(id)) truePositives += 1;
      else falsePositives += 1;
    }
    missingIds += row.expected.filter((id) => !arm.returned.includes(id)).length;
    if (row.class === 'unrelated' || row.class === 'ambiguous') {
      neg[row.class].queries += 1;
      neg[row.class].returnedIds += arm.returned.length;
      if (arm.returned.length > 0) neg[row.class].nonemptyQueries += 1;
    }
  }

  return {
    returnedIds,
    truePositives,
    falsePositives,
    missingIds,
    recallAtLimit: computeRatio(truePositives, expectedIdsAtLimit),
    precision: computeRatio(truePositives, returnedIds),
    falsePositiveRates: {
      unrelated: {
        ...neg.unrelated,
        rate: neg.unrelated.queries > 0 ? neg.unrelated.nonemptyQueries / neg.unrelated.queries : null,
      },
      ambiguous: {
        ...neg.ambiguous,
        rate: neg.ambiguous.queries > 0 ? neg.ambiguous.nonemptyQueries / neg.ambiguous.queries : null,
      },
    },
  };
}

export function assessStudy(rows, meta = {}) {
  validateAssessmentRows(rows);

  const counts = {
    lessons: meta.lessonsCount ?? 0,
    queries: rows.length,
    positive: rows.filter((r) => r.class === 'positive').length,
    ambiguous: rows.filter((r) => r.class === 'ambiguous').length,
    unrelated: rows.filter((r) => r.class === 'unrelated').length,
    expectedIds: rows.reduce((sum, r) => sum + r.expected.length, 0),
    expectedIdsAtLimit: rows.reduce((sum, r) => sum + Math.min(r.expected.length, r.cliLimit), 0),
  };

  const baselineMetrics = summarizeArm(rows, 'baseline');
  const candidateMetrics = summarizeArm(rows, 'candidate');

  const extraReads = {
    cliConfirmations: rows.reduce((sum, r) => sum + r.candidate.extraReads, 0),
    inventoryScans: rows.filter((r) => r.candidate.inventoryScanned).length,
    proposalsIssued: rows.filter((r) => r.candidate.proposal !== null).length,
    proposalsConfirmed: rows.filter((r) => r.candidate.confirmed).length,
    proposalsRejected: rows.filter((r) => r.candidate.proposal !== null && !r.candidate.confirmed).length,
  };

  const recovered = [];
  const competingMeanings = [];
  const lostRelevantIds = [];
  const selectionChanged = [];
  const newlyIrrelevantIds = [];

  for (const row of rows) {
    const expectedSet = new Set(row.expected);
    const baselineSet = new Set(row.baseline.returned);
    const candidateSet = new Set(row.candidate.returned);

    if (row.class === 'ambiguous' && row.candidate.returned.length > 0) {
      competingMeanings.push({ queryId: row.id, returned: [...row.candidate.returned] });
    }
    if (
      row.baseline.returned.length > 0 &&
      row.baseline.returned.join(',') !== row.candidate.returned.join(',')
    ) {
      selectionChanged.push({
        queryId: row.id,
        baseline: [...row.baseline.returned],
        candidate: [...row.candidate.returned],
      });
    }
    for (const id of row.baseline.returned) {
      if (expectedSet.has(id) && !candidateSet.has(id)) {
        lostRelevantIds.push({ queryId: row.id, id });
      }
    }
    for (const id of row.candidate.returned) {
      if (expectedSet.has(id) && !baselineSet.has(id)) {
        recovered.push({ queryId: row.id, id });
      }
      if (!expectedSet.has(id) && !baselineSet.has(id)) {
        newlyIrrelevantIds.push({ queryId: row.id, class: row.class, id });
      }
    }
  }

  const reasons = [];
  if (counts.queries < 24 || counts.positive < 8 || counts.ambiguous < 8 || counts.unrelated < 8) {
    reasons.push('insufficient-panel');
  }
  if (
    !(counts.expectedIdsAtLimit > 0) ||
    !(candidateMetrics.precision.denominator > 0) ||
    !(counts.unrelated > 0) ||
    !(counts.ambiguous > 0)
  ) {
    reasons.push('undefined-denominator');
  }
  if (meta.deterministic === false) {
    reasons.push('non-deterministic');
  } else if (meta.deterministic !== true) {
    reasons.push('missing-determinism-proof');
  }
  if (meta.storeUnchanged === false) {
    reasons.push('store-mutated');
  } else if (meta.storeUnchanged !== true) {
    reasons.push('missing-store-immutability-proof');
  }
  if (meta.panelVerified !== true) {
    reasons.push('unverified-panel-digest');
  }
  if (meta.candidateVerified !== true) {
    reasons.push('unverified-candidate-digest');
  }
  if (meta.eligibleForAdvancement === false) {
    reasons.push('disputed-panel-labels');
  }
  if (competingMeanings.length > 0) {
    reasons.push('competing-meaning-violation');
  }
  if (lostRelevantIds.length > 0) {
    reasons.push('lost-relevant-id');
  }
  if (selectionChanged.length > 0) {
    reasons.push('baseline-selection-changed');
  }
  if (newlyIrrelevantIds.length > 0) {
    reasons.push('newly-irrelevant-id');
  }
  if (recovered.length === 0) {
    reasons.push('zero-recoveries');
  }

  const allowExpansion = reasons.length === 0;
  const disposition = allowExpansion
    ? 'advance-to-next-test'
    : reasons.some((r) => MISSING_PROOF_REASONS.has(r))
      ? 'hold'
      : reasons.some((r) => REJECT_REASONS.has(r))
        ? 'reject-expansion'
        : 'hold';

  return {
    counts,
    metrics: {
      baseline: baselineMetrics,
      candidate: {
        ...candidateMetrics,
        extraReads,
      },
    },
    assessment: {
      allowExpansion,
      disposition,
      reasons,
      recovered,
      violations: {
        competingMeanings,
        lostRelevantIds,
        selectionChanged,
        newlyIrrelevantIds,
      },
    },
  };
}

export function executePass({
  queries,
  defaultCaller = 'build',
  defaultSize = 'standard',
  inventory,
  exclusions,
  lessonIds,
  retrieve,
}) {
  const knownLessonIds = lessonIds ?? new Set(inventory.map((item) => item.id));
  return queries.map((q) => {
    const caller = q.caller ?? defaultCaller;
    const size = q.size ?? defaultSize;
    if (typeof size !== 'string' || !SIZE_LIMITS.has(size)) {
      throw new Error(`query ${q.id}: invalid size ${JSON.stringify(size)}`);
    }
    const cliLimit = SIZE_LIMITS.get(size);
    const terms = Object.freeze([...q.terms]);

    const baselineRes = validateRetrieveResponse(retrieve(caller, size, terms), {
      stage: 'baseline',
      queryId: q.id,
      cliLimit,
      lessonIds: knownLessonIds,
    });
    const inventoryScanned = baselineRes.reason === 'no-match';
    const proposal = proposeSparse(
      structuredClone(baselineRes),
      terms,
      inventory,
      new Set(exclusions),
    );

    let candidateRes = baselineRes;
    let extraReads = 0;
    let confirmed = false;
    if (proposal) {
      extraReads = 1;
      const proof = validateRetrieveResponse(retrieve(caller, size, proposal.witness), {
        stage: 'confirmation',
        queryId: q.id,
        cliLimit,
        lessonIds: knownLessonIds,
      });
      if (confirmedSparseId(proposal, proof)) {
        candidateRes = proof;
        confirmed = true;
      }
    }

    const expected = [...q.expected];
    const expectedSet = new Set(expected);
    const baselineReturned = baselineRes.lessons.map((l) => l.id);
    const baselineSet = new Set(baselineReturned);
    const candidateReturned = candidateRes.lessons.map((l) => l.id);
    const candidateSet = new Set(candidateReturned);

    return {
      id: q.id,
      class: q.class,
      category: q.category ?? 'unspecified',
      request: q.request ?? null,
      caller,
      size,
      cliLimit,
      terms: [...terms],
      expected,
      baseline: {
        reason: baselineRes.reason,
        returned: baselineReturned,
        missing: expected.filter((id) => !baselineSet.has(id)),
        irrelevant: baselineReturned.filter((id) => !expectedSet.has(id)),
        falsePositive: q.class !== 'positive' && baselineReturned.length > 0,
      },
      candidate: {
        reason: candidateRes.reason,
        returned: candidateReturned,
        missing: expected.filter((id) => !candidateSet.has(id)),
        irrelevant: candidateReturned.filter((id) => !expectedSet.has(id)),
        recovered: candidateReturned.filter((id) => expectedSet.has(id) && !baselineSet.has(id)),
        lost: baselineReturned.filter((id) => expectedSet.has(id) && !candidateSet.has(id)),
        newErrors: candidateReturned.filter((id) => !expectedSet.has(id) && !baselineSet.has(id)),
        falsePositive: q.class !== 'positive' && candidateReturned.length > 0,
        proposal: proposal ? { id: proposal.id, witness: [...proposal.witness] } : null,
        confirmed,
        extraReads,
        inventoryScanned,
      },
    };
  });
}

export function runSparseStudy(options = {}) {
  const panelPath = options.panelPath ?? DEFAULT_PANEL_PATH;
  const repeats = options.repeats ?? 2;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  if (!Number.isInteger(repeats) || repeats < 2) {
    throw new Error('repeats must be an integer >= 2 for determinism verification');
  }

  const { panel, panelDigest, panelVerified } = loadAndValidatePanel(panelPath, {
    expectedPanelDigest: options.expectedPanelDigest,
  });

  const expectedCandidateDigest = options.expectedCandidateDigest ?? PINNED_CANDIDATE_DIGEST;
  if (typeof expectedCandidateDigest !== 'string' || !HEX_64_RE.test(expectedCandidateDigest)) {
    throw new Error('expectedCandidateDigest must be 64 lowercase hex characters');
  }
  const candidateModuleDigest = hashFile(CANDIDATE_MODULE_PATH);
  if (candidateModuleDigest !== expectedCandidateDigest) {
    throw new Error(
      `candidate digest mismatch: expected ${expectedCandidateDigest}, got ${candidateModuleDigest}`,
    );
  }
  const candidateVerified = true;

  const isDisputedDefault = panelDigest === DEFAULT_PANEL_DIGEST;
  const panelStatus = isDisputedDefault ? 'exploratory-disputed-labels' : 'external-verified';
  const eligibleForAdvancement = !isDisputedDefault;
  const disputedQueryIds = isDisputedDefault ? [...DEFAULT_DISPUTED_QUERY_IDS] : [];

  const cliDigest = hashFile(CLI_PATH);
  const exclusions = loadSubjectExclusions();

  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-quality-sparse-')));
  try {
    const storeDir = path.join(tempRoot, 'store');
    const projectRoot = path.join(tempRoot, 'project');
    fs.mkdirSync(storeDir, { mode: 0o700 });
    fs.chmodSync(storeDir, 0o700);
    fs.mkdirSync(projectRoot, { mode: 0o755 });

    const defaultApplicability = panel.defaults?.applicability ?? ['build', 'diagnose', 'plan', 'review'];
    const defaultVerifiedOn = panel.defaults?.verifiedOn ?? '2026-06-15';
    const defaultCaller = panel.defaults?.caller ?? 'build';
    const defaultSize = panel.defaults?.size ?? 'standard';

    const records = panel.lessons.map((lesson, i) => ({
      id: lesson.id,
      category: lesson.category,
      problem: lesson.problem,
      cause: lesson.cause,
      prevention: lesson.prevention,
      applicability: [...(lesson.applicability ?? defaultApplicability)].sort(),
      sources: [`11b5${(i + 1).toString(16).padStart(28, '0')}`],
      occurrences: 1,
      status: 'Active',
      verifiedOn: lesson.verifiedOn ?? defaultVerifiedOn,
      disabled: false,
      supersedes: null,
    }));

    const storeDoc = {
      version: 1,
      scope: 'project',
      key: panel.storeKey,
      lessons: records,
    };
    const storeRaw = `${JSON.stringify(storeDoc)}\n`;
    const storeFile = path.join(storeDir, `project-${panel.storeKey}.json`);
    fs.writeFileSync(storeFile, storeRaw, { mode: 0o600 });
    fs.chmodSync(storeFile, 0o600);
    const storeDigest = sha256Hex(Buffer.from(storeRaw, 'utf8'));

    runLessonsCli(
      ['retrieval-on', storeDir, 'project', panel.storeKey, projectRoot, 'none', storeDigest, 'confirm'],
      { timeoutMs },
    );

    const beforeSnapshot = snapshotTree([storeDir, projectRoot]);
    const inventory = Object.freeze(
      records.map(({ id, problem }) => Object.freeze({ id, problem })),
    );

    function retrieve(caller, size, terms) {
      const payload = JSON.stringify({
        version: 1,
        caller,
        terms,
        size,
        context: 'current',
        currentSince: '',
      });
      const out = runLessonsCli(['retrieve', storeDir, 'project', panel.storeKey, projectRoot], {
        input: payload,
        timeoutMs,
      });
      if (Buffer.byteLength(out, 'utf8') > MAX_RETRIEVE_BYTES) {
        throw new Error(`retrieve output exceeded ${MAX_RETRIEVE_BYTES} bytes`);
      }
      return JSON.parse(out);
    }

    const passes = [];
    for (let r = 0; r < repeats; r += 1) {
      passes.push(
        executePass({
          queries: panel.queries,
          defaultCaller,
          defaultSize,
          inventory,
          exclusions,
          retrieve,
        }),
      );
    }
    const firstJson = JSON.stringify(passes[0]);
    const deterministic = passes.every((p) => JSON.stringify(p) === firstJson);
    const afterSnapshot = snapshotTree([storeDir, projectRoot]);
    const storeUnchanged = JSON.stringify(beforeSnapshot) === JSON.stringify(afterSnapshot);

    const summary = assessStudy(passes[0], {
      lessonsCount: records.length,
      deterministic,
      storeUnchanged,
      panelVerified,
      candidateVerified,
      eligibleForAdvancement,
    });

    return {
      version: 1,
      study: '11B',
      panelPath: path.relative(REPO_ROOT, panelPath).split(path.sep).join('/'),
      panelDigest,
      panelVerified,
      panelStatus,
      eligibleForAdvancement,
      disputedQueryIds,
      candidateModule: path.relative(REPO_ROOT, CANDIDATE_MODULE_PATH).split(path.sep).join('/'),
      candidateModuleDigest,
      candidateVerified,
      cliPath: path.relative(REPO_ROOT, CLI_PATH).split(path.sep).join('/'),
      cliDigest,
      repeats,
      deterministic,
      storeUnchanged,
      ...summary,
      queries: passes[0],
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--panel' && i + 1 < argv.length) {
      opts.panelPath = path.resolve(argv[++i]);
    } else if (arg === '--expected-panel-digest' && i + 1 < argv.length) {
      opts.expectedPanelDigest = argv[++i];
    } else {
      throw new Error(`unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = runSparseStudy(parseCliArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}
