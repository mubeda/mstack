#!/usr/bin/env node
// Deterministic offline matched correction and simplification comparison CLI (increments 7C and 7D).
// Usage:
//   node "<skill-folder>/scripts/correction-comparison.mjs" freeze < freeze.json
//   node "<skill-folder>/scripts/correction-comparison.mjs" bind "<prior-case-set-digest>" < bind.json
//   node "<skill-folder>/scripts/correction-comparison.mjs" compare "<prior-terms-digest>" < compare.json
//   node "<skill-folder>/scripts/correction-comparison.mjs" simplify-freeze < simplify-freeze.json
//   node "<skill-folder>/scripts/correction-comparison.mjs" simplify-bind "<prior-case-set-digest>" < simplify-bind.json
//   node "<skill-folder>/scripts/correction-comparison.mjs" simplify-preview "<prior-terms-digest>" < simplify-preview.json
//   node "<skill-folder>/scripts/correction-comparison.mjs" simplify-compare "<prior-terms-digest>" < simplify-compare.json
// Standalone Node.js 18+ built-ins plus guarded local dynamic imports of
// ./acceptance-comparison.mjs and ./schedule.mjs. Read-only: zero writes, installs, or dispatch.
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';

let acceptanceMod = null;
try {
  acceptanceMod = await import('./acceptance-comparison.mjs');
} catch {
  acceptanceMod = null;
}

let scheduleMod = null;
try {
  scheduleMod = await import('./schedule.mjs');
} catch {
  scheduleMod = null;
}

let RAW_JSON_NUMBER_PROTO = null;
if (acceptanceMod !== null && typeof acceptanceMod.parseStrictJson === 'function') {
  try {
    RAW_JSON_NUMBER_PROTO = Object.getPrototypeOf(acceptanceMod.parseStrictJson('1'));
  } catch {
    RAW_JSON_NUMBER_PROTO = null;
  }
}

const HAS_DEPS =
  acceptanceMod !== null &&
  typeof acceptanceMod.parseStrictJson === 'function' &&
  RAW_JSON_NUMBER_PROTO !== null &&
  RAW_JSON_NUMBER_PROTO !== Object.prototype &&
  scheduleMod !== null &&
  typeof scheduleMod.canonicalJson === 'function' &&
  typeof scheduleMod.sha256Hex === 'function';

const MAX_STDIN_BYTES = 1024 * 1024;
const STANDARD_CASE_COUNT = 10;
const REPS_PER_CASE = 3;
const STANDARD_PAIR_COUNT = STANDARD_CASE_COUNT * REPS_PER_CASE;
const MAX_ASSERTIONS = 64;
const MAX_SLUG_LEN = 64;
const MAX_OPEN_FINDINGS = 1_000_000;
const MAX_INSTRUCTION_BYTES = 33554432;

const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const CANONICAL_UINT_RE = /^(?:0|[1-9][0-9]*)$/;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const UTC_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

const FREEZE_KEYS = ['version', 'skill', 'baseline', 'conditions', 'method', 'cases', 'proof', 'check'];
const BIND_KEYS = ['version', 'frozen', 'caseSetDigest', 'author', 'candidate'];
const COMPARE_KEYS = ['version', 'terms', 'pairs', 'review'];
const SIMPLIFY_FREEZE_KEYS = ['version', 'skill', 'baseline', 'conditions', 'method', 'cases', 'basis', 'check'];
const BASIS_KEYS = ['kind', 'evidenceDigest', 'baselineBytes', 'attested', 'defect'];
const SIMPLIFY_BIND_KEYS = ['version', 'frozen', 'caseSetDigest', 'author', 'candidate', 'edit'];
const EDIT_KEYS = ['candidateBytes', 'addedLines', 'removedLines', 'diffDigest', 'justified'];
const REVIEW_KEYS = ['comparisonDigest', 'author', 'reviewer', 'independent', 'complete', 'open', 'findingsDigest'];
const PAIR_KEYS = ['id', 'rep', 'before', 'after'];
const CELL_KEYS = ['conditions', 'method', 'receipt', 'passed', 'confirmed'];
const CASE_KEYS = ['id', 'caseDigest', 'assertions', 'contract'];
const CHECK_KEYS = ['reviewer', 'attestedAt'];
const RECEIPT_KEYS = [
  'version',
  'status',
  'skill',
  'termsDigest',
  'caseDigest',
  'snapshotDigest',
  'gradingDigest',
  'failed',
  'confirmation',
  'developmentAuthorized',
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

function parseStrictStdinJson() {
  const rawBytes = readStdinBounded();
  if (rawBytes.length === 0 || rawBytes.length > MAX_STDIN_BYTES) {
    throw new CliError(2, 'invalid');
  }
  if (rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf) {
    throw new CliError(2, 'invalid');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawBytes);
  } catch {
    throw new CliError(2, 'invalid');
  }
  if (hasLoneSurrogate(text)) {
    throw new CliError(2, 'invalid');
  }
  try {
    return acceptanceMod.parseStrictJson(text);
  } catch {
    throw new CliError(2, 'invalid');
  }
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function isJsonNumber(val) {
  return (
    HAS_DEPS &&
    val !== null &&
    typeof val === 'object' &&
    Object.getPrototypeOf(val) === RAW_JSON_NUMBER_PROTO
  );
}

function checkVersionFieldBeforeShape(obj) {
  if (!isPlainObject(obj) || !Object.prototype.hasOwnProperty.call(obj, 'version')) return;
  const v = obj.version;
  if (isJsonNumber(v) && typeof v.raw === 'string' && CANONICAL_INT_RE.test(v.raw)) {
    if (v.raw !== '1') {
      throw new CliError(3, 'unsupported version');
    }
  }
}

function assertExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) throw new CliError(2, 'invalid');
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) throw new CliError(2, 'invalid');
  for (const k of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) throw new CliError(2, 'invalid');
  }
}

function extractVersion1(val) {
  if (!isJsonNumber(val) || typeof val.raw !== 'string' || !CANONICAL_INT_RE.test(val.raw)) {
    throw new CliError(2, 'invalid');
  }
  if (val.raw !== '1' || val.value !== 1) {
    throw new CliError(3, 'unsupported version');
  }
  return 1;
}

function extractBoundedUint(val, min, max) {
  if (
    !isJsonNumber(val) ||
    typeof val.raw !== 'string' ||
    !CANONICAL_UINT_RE.test(val.raw) ||
    typeof val.value !== 'number' ||
    !Number.isSafeInteger(val.value) ||
    String(val.value) !== val.raw
  ) {
    throw new CliError(2, 'invalid');
  }
  if (val.value < min || val.value > max) {
    throw new CliError(2, 'invalid');
  }
  return val.value;
}

function assertSlug(val) {
  if (typeof val !== 'string' || val.length === 0 || val.length > MAX_SLUG_LEN || !SLUG_RE.test(val)) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function assertHex64(val) {
  if (typeof val !== 'string' || !HEX_64_RE.test(val)) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function digestsEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function assertUtcIsoTimestamp(val) {
  if (typeof val !== 'string') throw new CliError(2, 'invalid');
  const m = val.match(UTC_ISO_RE);
  if (!m) throw new CliError(2, 'invalid');
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new CliError(2, 'invalid');
  }
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day ||
    dt.getUTCHours() !== hour ||
    dt.getUTCMinutes() !== minute ||
    dt.getUTCSeconds() !== second
  ) {
    throw new CliError(2, 'invalid');
  }
  return val;
}

function compute7bTermsDigest(terms7b) {
  const canonical = scheduleMod.canonicalJson(['mstack-regression-7b-v1', terms7b]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function computeCaseSetDigest(frozenTerms) {
  const canonical = scheduleMod.canonicalJson(['mstack-correction-cases-7c-v1', frozenTerms]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function computeBindTermsDigest(bindTerms) {
  const canonical = scheduleMod.canonicalJson(['mstack-correction-7c-v1', bindTerms]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function computeComparisonDigest(termsDigest, pairs) {
  const canonical = scheduleMod.canonicalJson(['mstack-correction-result-7c-v1', termsDigest, pairs]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function computeSimplifyCaseSetDigest(frozenTerms) {
  const canonical = scheduleMod.canonicalJson(['mstack-simplify-cases-7d-v1', frozenTerms]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function computeSimplifyBindTermsDigest(bindTerms) {
  const canonical = scheduleMod.canonicalJson(['mstack-simplify-7d-v1', bindTerms]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function computeSimplifyComparisonDigest(termsDigest, pairs) {
  const canonical = scheduleMod.canonicalJson(['mstack-simplify-result-7d-v1', termsDigest, pairs]);
  return scheduleMod.sha256Hex(Buffer.from(canonical, 'utf8'));
}

function validateCases(rawCases) {
  if (!Array.isArray(rawCases) || rawCases.length !== STANDARD_CASE_COUNT) {
    throw new CliError(2, 'invalid');
  }
  const seenIds = new Set();
  const seenDigests = new Set();
  const cases = [];

  for (const rawCase of rawCases) {
    assertExactKeys(rawCase, CASE_KEYS);
    const id = assertSlug(rawCase.id);
    const caseDigest = assertHex64(rawCase.caseDigest);
    if (seenIds.has(id) || seenDigests.has(caseDigest)) {
      throw new CliError(2, 'invalid');
    }
    seenIds.add(id);
    seenDigests.add(caseDigest);

    if (
      !Array.isArray(rawCase.assertions) ||
      rawCase.assertions.length < 1 ||
      rawCase.assertions.length > MAX_ASSERTIONS
    ) {
      throw new CliError(2, 'invalid');
    }
    const assertions = [];
    const assertionSet = new Set();
    for (let i = 0; i < rawCase.assertions.length; i += 1) {
      const expectedId = `a${String(i + 1).padStart(2, '0')}`;
      const actualId = rawCase.assertions[i];
      if (typeof actualId !== 'string' || actualId !== expectedId) {
        throw new CliError(2, 'invalid');
      }
      assertions.push(actualId);
      assertionSet.add(actualId);
    }

    if (
      !Array.isArray(rawCase.contract) ||
      rawCase.contract.length < 1 ||
      rawCase.contract.length > assertions.length
    ) {
      throw new CliError(2, 'invalid');
    }
    const contract = [];
    const seenContract = new Set();
    for (const cid of rawCase.contract) {
      if (typeof cid !== 'string' || !assertionSet.has(cid) || seenContract.has(cid)) {
        throw new CliError(2, 'invalid');
      }
      seenContract.add(cid);
      contract.push(cid);
    }

    cases.push({ id, caseDigest, assertions, contract });
  }

  return cases;
}

function validateOriginalProof(rawProof, skill, baseline, origCase) {
  assertExactKeys(rawProof, RECEIPT_KEYS);
  const version = extractVersion1(rawProof.version);
  if (rawProof.status !== 'reproduced') {
    throw new CliError(2, 'invalid');
  }
  if (rawProof.skill !== skill) {
    throw new CliError(2, 'invalid');
  }
  const caseDigest = assertHex64(rawProof.caseDigest);
  if (!digestsEqual(caseDigest, origCase.caseDigest)) {
    throw new CliError(2, 'invalid');
  }
  const snapshotDigest = assertHex64(rawProof.snapshotDigest);
  if (!digestsEqual(snapshotDigest, baseline)) {
    throw new CliError(2, 'invalid');
  }
  const gradingDigest = assertHex64(rawProof.gradingDigest);
  const termsDigest = assertHex64(rawProof.termsDigest);
  const expectedTermsDigest = compute7bTermsDigest({
    version: 1,
    skill,
    assertions: origCase.assertions,
    contract: origCase.contract,
    caseDigest: origCase.caseDigest,
    snapshotDigest: baseline,
  });
  if (!digestsEqual(termsDigest, expectedTermsDigest)) {
    throw new CliError(2, 'invalid');
  }

  const contractSet = new Set(origCase.contract);
  const expectedFailed = origCase.assertions.filter((id) => contractSet.has(id));
  if (!Array.isArray(rawProof.failed) || rawProof.failed.length !== expectedFailed.length) {
    throw new CliError(2, 'invalid');
  }
  const failed = [];
  for (let i = 0; i < expectedFailed.length; i += 1) {
    if (typeof rawProof.failed[i] !== 'string' || rawProof.failed[i] !== expectedFailed[i]) {
      throw new CliError(2, 'invalid');
    }
    failed.push(rawProof.failed[i]);
  }

  if (rawProof.confirmation !== 'caller-asserted') {
    throw new CliError(2, 'invalid');
  }
  if (rawProof.developmentAuthorized !== false) {
    throw new CliError(2, 'invalid');
  }

  return {
    version,
    status: 'reproduced',
    skill,
    termsDigest,
    caseDigest,
    snapshotDigest,
    gradingDigest,
    failed,
    confirmation: 'caller-asserted',
    developmentAuthorized: false,
  };
}

function checkFreezeVersions(raw) {
  checkVersionFieldBeforeShape(raw);
  if (isPlainObject(raw) && isPlainObject(raw.proof)) {
    checkVersionFieldBeforeShape(raw.proof);
  }
}

function validateFreezeInput(raw) {
  checkFreezeVersions(raw);
  assertExactKeys(raw, FREEZE_KEYS);
  const version = extractVersion1(raw.version);
  const skill = assertSlug(raw.skill);
  const baseline = assertHex64(raw.baseline);
  const conditions = assertHex64(raw.conditions);
  const method = extractBoundedUint(raw.method, 1, 3);
  const cases = validateCases(raw.cases);
  const proof = validateOriginalProof(raw.proof, skill, baseline, cases[0]);

  assertExactKeys(raw.check, CHECK_KEYS);
  const check = {
    reviewer: assertHex64(raw.check.reviewer),
    attestedAt: assertUtcIsoTimestamp(raw.check.attestedAt),
  };

  const terms = {
    version,
    skill,
    baseline,
    conditions,
    method,
    cases,
    proof,
    check,
  };
  const caseSetDigest = computeCaseSetDigest(terms);
  return { terms, caseSetDigest };
}

function checkBindVersions(raw) {
  checkVersionFieldBeforeShape(raw);
  if (isPlainObject(raw) && isPlainObject(raw.frozen)) {
    checkFreezeVersions(raw.frozen);
  }
}

function validateBindInput(raw, priorCaseSetDigestArg) {
  checkBindVersions(raw);
  assertExactKeys(raw, BIND_KEYS);
  const version = extractVersion1(raw.version);
  const { terms: frozen, caseSetDigest: recomputedCaseSetDigest } = validateFreezeInput(raw.frozen);
  const suppliedCaseSetDigest = assertHex64(raw.caseSetDigest);
  if (!digestsEqual(recomputedCaseSetDigest, suppliedCaseSetDigest)) {
    throw new CliError(2, 'invalid');
  }
  if (priorCaseSetDigestArg !== null) {
    const argDigest = assertHex64(priorCaseSetDigestArg);
    if (!digestsEqual(recomputedCaseSetDigest, argDigest)) {
      throw new CliError(2, 'invalid');
    }
  }
  const author = assertHex64(raw.author);
  if (digestsEqual(author, frozen.check.reviewer)) {
    throw new CliError(2, 'invalid');
  }
  const candidate = assertHex64(raw.candidate);
  if (digestsEqual(candidate, frozen.baseline)) {
    throw new CliError(2, 'invalid');
  }

  const terms = {
    version,
    frozen,
    caseSetDigest: recomputedCaseSetDigest,
    author,
    candidate,
  };
  const termsDigest = computeBindTermsDigest(terms);
  return { terms, termsDigest };
}

function checkCompareVersions(raw) {
  checkVersionFieldBeforeShape(raw);
  if (isPlainObject(raw)) {
    if (isPlainObject(raw.terms)) {
      checkBindVersions(raw.terms);
    }
    if (Array.isArray(raw.pairs)) {
      for (const pair of raw.pairs) {
        if (!isPlainObject(pair)) continue;
        if (isPlainObject(pair.before) && isPlainObject(pair.before.receipt)) {
          checkVersionFieldBeforeShape(pair.before.receipt);
        }
        if (isPlainObject(pair.after) && isPlainObject(pair.after.receipt)) {
          checkVersionFieldBeforeShape(pair.after.receipt);
        }
      }
    }
  }
}

function derive7bStatus(failed, contract) {
  const contractSet = new Set(contract);
  let contractFailed = 0;
  let nonContractFailed = 0;
  for (const id of failed) {
    if (contractSet.has(id)) contractFailed += 1;
    else nonContractFailed += 1;
  }
  if (contractFailed === contractSet.size && nonContractFailed === 0) return 'reproduced';
  if (contractFailed === 0 && nonContractFailed > 0) return 'unrelated';
  return 'insufficient';
}

function validateCell(rawCell, caseDef, skill, expectedSnapshot, expectedConditions, expectedMethod, seenGradingDigests) {
  if (rawCell === null) {
    return null;
  }
  assertExactKeys(rawCell, CELL_KEYS);
  const conditions = assertHex64(rawCell.conditions);
  if (!digestsEqual(conditions, expectedConditions)) {
    throw new CliError(2, 'invalid');
  }
  const method = extractBoundedUint(rawCell.method, 1, 3);
  if (method !== expectedMethod) {
    throw new CliError(2, 'invalid');
  }
  if (rawCell.confirmed !== true && rawCell.confirmed !== false && rawCell.confirmed !== null) {
    throw new CliError(2, 'invalid');
  }
  if (!Array.isArray(rawCell.passed) || rawCell.passed.length !== caseDef.assertions.length) {
    throw new CliError(2, 'invalid');
  }
  const passed = [];
  const derivedFailed = [];
  for (let i = 0; i < rawCell.passed.length; i += 1) {
    if (typeof rawCell.passed[i] !== 'boolean') {
      throw new CliError(2, 'invalid');
    }
    passed.push(rawCell.passed[i]);
    if (!rawCell.passed[i]) {
      derivedFailed.push(caseDef.assertions[i]);
    }
  }

  const rawReceipt = rawCell.receipt;
  assertExactKeys(rawReceipt, RECEIPT_KEYS);
  const version = extractVersion1(rawReceipt.version);
  if (rawReceipt.skill !== skill) {
    throw new CliError(2, 'invalid');
  }
  const caseDigest = assertHex64(rawReceipt.caseDigest);
  if (!digestsEqual(caseDigest, caseDef.caseDigest)) {
    throw new CliError(2, 'invalid');
  }
  const snapshotDigest = assertHex64(rawReceipt.snapshotDigest);
  if (!digestsEqual(snapshotDigest, expectedSnapshot)) {
    throw new CliError(2, 'invalid');
  }
  const gradingDigest = assertHex64(rawReceipt.gradingDigest);
  if (seenGradingDigests.has(gradingDigest)) {
    throw new CliError(2, 'invalid');
  }
  seenGradingDigests.add(gradingDigest);

  const termsDigest = assertHex64(rawReceipt.termsDigest);
  const expected7bTermsDigest = compute7bTermsDigest({
    version: 1,
    skill,
    assertions: caseDef.assertions,
    contract: caseDef.contract,
    caseDigest: caseDef.caseDigest,
    snapshotDigest: expectedSnapshot,
  });
  if (!digestsEqual(termsDigest, expected7bTermsDigest)) {
    throw new CliError(2, 'invalid');
  }

  if (!Array.isArray(rawReceipt.failed) || rawReceipt.failed.length !== derivedFailed.length) {
    throw new CliError(2, 'invalid');
  }
  const failed = [];
  for (let i = 0; i < derivedFailed.length; i += 1) {
    if (typeof rawReceipt.failed[i] !== 'string' || rawReceipt.failed[i] !== derivedFailed[i]) {
      throw new CliError(2, 'invalid');
    }
    failed.push(rawReceipt.failed[i]);
  }

  const expectedStatus = derive7bStatus(derivedFailed, caseDef.contract);
  if (rawReceipt.status !== expectedStatus) {
    throw new CliError(2, 'invalid');
  }
  if (rawReceipt.confirmation !== 'caller-asserted') {
    throw new CliError(2, 'invalid');
  }
  if (rawReceipt.developmentAuthorized !== false) {
    throw new CliError(2, 'invalid');
  }

  return {
    conditions,
    method,
    receipt: {
      version,
      status: expectedStatus,
      skill,
      termsDigest,
      caseDigest,
      snapshotDigest,
      gradingDigest,
      failed,
      confirmation: 'caller-asserted',
      developmentAuthorized: false,
    },
    passed,
    confirmed: rawCell.confirmed,
  };
}

function makeBucket() {
  return { compared: 0, gained: 0, lost: 0, beforeFailed: 0, afterFailed: 0 };
}

function addToBucket(bucket, gained, lost, beforeFailed, afterFailed) {
  bucket.compared += 1;
  bucket.gained += gained;
  bucket.lost += lost;
  bucket.beforeFailed += beforeFailed;
  bucket.afterFailed += afterFailed;
}

function validateReview(rawReview, comparisonDigest, bindAuthor) {
  if (rawReview === null) {
    return null;
  }
  assertExactKeys(rawReview, REVIEW_KEYS);
  const reviewCmpDigest = assertHex64(rawReview.comparisonDigest);
  if (!digestsEqual(reviewCmpDigest, comparisonDigest)) {
    throw new CliError(2, 'invalid');
  }
  const reviewAuthor = assertHex64(rawReview.author);
  if (!digestsEqual(reviewAuthor, bindAuthor)) {
    throw new CliError(2, 'invalid');
  }
  const reviewer = assertHex64(rawReview.reviewer);
  if (typeof rawReview.independent !== 'boolean' || typeof rawReview.complete !== 'boolean') {
    throw new CliError(2, 'invalid');
  }
  const open = extractBoundedUint(rawReview.open, 0, MAX_OPEN_FINDINGS);
  const findingsDigest = assertHex64(rawReview.findingsDigest);
  return {
    comparisonDigest: reviewCmpDigest,
    author: reviewAuthor,
    reviewer,
    independent: rawReview.independent,
    complete: rawReview.complete,
    open,
    findingsDigest,
  };
}

function handleCompare(args) {
  if (args.length !== 1) {
    throw new CliError(2, 'invalid');
  }
  const priorTermsDigest = assertHex64(args[0]);
  const raw = parseStrictStdinJson();
  checkCompareVersions(raw);
  assertExactKeys(raw, COMPARE_KEYS);
  extractVersion1(raw.version);

  const { terms, termsDigest } = validateBindInput(raw.terms, null);
  if (!digestsEqual(termsDigest, priorTermsDigest)) {
    throw new CliError(2, 'invalid');
  }

  if (!Array.isArray(raw.pairs) || raw.pairs.length !== STANDARD_PAIR_COUNT) {
    throw new CliError(2, 'invalid');
  }

  const seenGradingDigests = new Set([terms.frozen.proof.gradingDigest]);
  const normalizedPairs = [];
  for (let ci = 0; ci < STANDARD_CASE_COUNT; ci += 1) {
    const caseDef = terms.frozen.cases[ci];
    for (let rep = 1; rep <= REPS_PER_CASE; rep += 1) {
      const idx = ci * REPS_PER_CASE + (rep - 1);
      const rawPair = raw.pairs[idx];
      assertExactKeys(rawPair, PAIR_KEYS);
      if (rawPair.id !== caseDef.id) {
        throw new CliError(2, 'invalid');
      }
      const pairRep = extractBoundedUint(rawPair.rep, 1, REPS_PER_CASE);
      if (pairRep !== rep) {
        throw new CliError(2, 'invalid');
      }
      const before = validateCell(
        rawPair.before,
        caseDef,
        terms.frozen.skill,
        terms.frozen.baseline,
        terms.frozen.conditions,
        terms.frozen.method,
        seenGradingDigests,
      );
      const after = validateCell(
        rawPair.after,
        caseDef,
        terms.frozen.skill,
        terms.candidate,
        terms.frozen.conditions,
        terms.frozen.method,
        seenGradingDigests,
      );
      normalizedPairs.push({ id: caseDef.id, rep: pairRep, before, after });
    }
  }

  const comparisonDigest = computeComparisonDigest(termsDigest, normalizedPairs);
  const review = validateReview(raw.review, comparisonDigest, terms.author);

  const total = makeBucket();
  const original = makeBucket();
  const heldOut = makeBucket();
  const reps = [makeBucket(), makeBucket(), makeBucket()];
  let missing = 0;
  let originalBaselineNotReproduced = false;

  for (let ci = 0; ci < STANDARD_CASE_COUNT; ci += 1) {
    for (let rep = 1; rep <= REPS_PER_CASE; rep += 1) {
      const pair = normalizedPairs[ci * REPS_PER_CASE + (rep - 1)];
      const bConf = pair.before !== null && pair.before.confirmed === true;
      const aConf = pair.after !== null && pair.after.confirmed === true;
      if (!bConf) missing += 1;
      if (!aConf) missing += 1;
      if (ci === 0 && bConf && pair.before.receipt.status !== 'reproduced') {
        originalBaselineNotReproduced = true;
      }
      if (bConf && aConf) {
        const splitBucket = ci === 0 ? original : heldOut;
        const repBucket = reps[rep - 1];
        for (let i = 0; i < pair.before.passed.length; i += 1) {
          const b = pair.before.passed[i];
          const a = pair.after.passed[i];
          const gained = !b && a ? 1 : 0;
          const lost = b && !a ? 1 : 0;
          const bf = !b ? 1 : 0;
          const af = !a ? 1 : 0;
          addToBucket(total, gained, lost, bf, af);
          addToBucket(splitBucket, gained, lost, bf, af);
          addToBucket(repBucket, gained, lost, bf, af);
        }
      }
    }
  }

  let result;
  let exitCode;
  if (heldOut.lost > 0) {
    result = 'regressed';
    exitCode = 8;
  } else if (missing > 0 || originalBaselineNotReproduced || total.beforeFailed === 0) {
    result = 'inconclusive';
    exitCode = 9;
  } else if (original.afterFailed > 0) {
    result = 'not-improved';
    exitCode = 7;
  } else {
    result = 'improved';
    exitCode = 0;
  }

  const reduction =
    missing > 0 || heldOut.beforeFailed === 0
      ? null
      : (heldOut.beforeFailed - heldOut.afterFailed) / heldOut.beforeFailed;
  const relativeStatus = reduction === null ? 'inconclusive' : 'measured';
  let range = null;
  if (missing === 0) {
    const nets = reps.map((r) => r.gained - r.lost);
    range = [Math.min(...nets), Math.max(...nets)];
  }

  const eligibleForReview =
    result === 'improved' &&
    review !== null &&
    review.independent === true &&
    review.complete === true &&
    !digestsEqual(review.reviewer, terms.author) &&
    review.open === 0;

  emitStdoutJson({
    version: 1,
    termsDigest,
    comparisonDigest,
    result,
    compared: total.compared,
    gained: total.gained,
    lost: total.lost,
    missing,
    beforeFailed: total.beforeFailed,
    afterFailed: total.afterFailed,
    original,
    heldOut,
    reduction,
    relativeStatus,
    reps,
    range,
    confirmation: 'caller-asserted',
    eligibleForReview,
    releaseAuthorized: false,
  });
  process.exit(exitCode);
}

function handleFreeze(args) {
  if (args.length !== 0) {
    throw new CliError(2, 'invalid');
  }
  const raw = parseStrictStdinJson();
  const { caseSetDigest } = validateFreezeInput(raw);
  emitStdoutJson({ version: 1, caseSetDigest });
  process.exit(0);
}

function handleBind(args) {
  if (args.length !== 1) {
    throw new CliError(2, 'invalid');
  }
  const priorCaseSetDigest = assertHex64(args[0]);
  const raw = parseStrictStdinJson();
  const { termsDigest } = validateBindInput(raw, priorCaseSetDigest);
  emitStdoutJson({ version: 1, termsDigest });
  process.exit(0);
}

function validateSimplifyCases(rawCases) {
  const cases = validateCases(rawCases);
  for (const c of cases) {
    if (c.contract.length !== c.assertions.length) {
      throw new CliError(2, 'invalid');
    }
    for (let i = 0; i < c.assertions.length; i += 1) {
      if (c.contract[i] !== c.assertions[i]) {
        throw new CliError(2, 'invalid');
      }
    }
  }
  return cases;
}

function validateBasis(rawBasis) {
  assertExactKeys(rawBasis, BASIS_KEYS);
  if (rawBasis.kind !== 'duplicate' && rawBasis.kind !== 'waste') {
    throw new CliError(2, 'invalid');
  }
  const evidenceDigest = assertHex64(rawBasis.evidenceDigest);
  const baselineBytes = extractBoundedUint(rawBasis.baselineBytes, 1, MAX_INSTRUCTION_BYTES);
  if (rawBasis.attested !== true || rawBasis.defect !== false) {
    throw new CliError(2, 'invalid');
  }
  return {
    kind: rawBasis.kind,
    evidenceDigest,
    baselineBytes,
    attested: true,
    defect: false,
  };
}

function validateEdit(rawEdit, baselineBytes) {
  assertExactKeys(rawEdit, EDIT_KEYS);
  const candidateBytes = extractBoundedUint(rawEdit.candidateBytes, 1, MAX_INSTRUCTION_BYTES);
  if (candidateBytes >= baselineBytes) {
    throw new CliError(2, 'invalid');
  }
  const addedLines = extractBoundedUint(rawEdit.addedLines, 0, candidateBytes);
  const removedLines = extractBoundedUint(rawEdit.removedLines, 1, baselineBytes);
  const diffDigest = assertHex64(rawEdit.diffDigest);
  if (rawEdit.justified !== true) {
    throw new CliError(2, 'invalid');
  }
  return {
    candidateBytes,
    addedLines,
    removedLines,
    diffDigest,
    justified: true,
  };
}

function checkSimplifyFreezeVersions(raw) {
  checkVersionFieldBeforeShape(raw);
}

function validateSimplifyFreezeInput(raw) {
  checkSimplifyFreezeVersions(raw);
  assertExactKeys(raw, SIMPLIFY_FREEZE_KEYS);
  const version = extractVersion1(raw.version);
  const skill = assertSlug(raw.skill);
  const baseline = assertHex64(raw.baseline);
  const conditions = assertHex64(raw.conditions);
  const method = extractBoundedUint(raw.method, 1, 3);
  const cases = validateSimplifyCases(raw.cases);
  const basis = validateBasis(raw.basis);

  assertExactKeys(raw.check, CHECK_KEYS);
  const check = {
    reviewer: assertHex64(raw.check.reviewer),
    attestedAt: assertUtcIsoTimestamp(raw.check.attestedAt),
  };

  const terms = {
    version,
    skill,
    baseline,
    conditions,
    method,
    cases,
    basis,
    check,
  };
  const caseSetDigest = computeSimplifyCaseSetDigest(terms);
  return { terms, caseSetDigest };
}

function checkSimplifyBindVersions(raw) {
  checkVersionFieldBeforeShape(raw);
  if (isPlainObject(raw) && isPlainObject(raw.frozen)) {
    checkSimplifyFreezeVersions(raw.frozen);
  }
}

function validateSimplifyBindInput(raw, priorCaseSetDigestArg) {
  checkSimplifyBindVersions(raw);
  assertExactKeys(raw, SIMPLIFY_BIND_KEYS);
  const version = extractVersion1(raw.version);
  const { terms: frozen, caseSetDigest: recomputedCaseSetDigest } = validateSimplifyFreezeInput(raw.frozen);
  const suppliedCaseSetDigest = assertHex64(raw.caseSetDigest);
  if (!digestsEqual(recomputedCaseSetDigest, suppliedCaseSetDigest)) {
    throw new CliError(2, 'invalid');
  }
  if (priorCaseSetDigestArg !== null) {
    const argDigest = assertHex64(priorCaseSetDigestArg);
    if (!digestsEqual(recomputedCaseSetDigest, argDigest)) {
      throw new CliError(2, 'invalid');
    }
  }
  const author = assertHex64(raw.author);
  if (digestsEqual(author, frozen.check.reviewer)) {
    throw new CliError(2, 'invalid');
  }
  const candidate = assertHex64(raw.candidate);
  if (digestsEqual(candidate, frozen.baseline)) {
    throw new CliError(2, 'invalid');
  }
  const edit = validateEdit(raw.edit, frozen.basis.baselineBytes);

  const terms = {
    version,
    frozen,
    caseSetDigest: recomputedCaseSetDigest,
    author,
    candidate,
    edit,
  };
  const termsDigest = computeSimplifyBindTermsDigest(terms);
  return { terms, termsDigest };
}

function handleSimplifyFreeze(args) {
  if (args.length !== 0) {
    throw new CliError(2, 'invalid');
  }
  const raw = parseStrictStdinJson();
  const { caseSetDigest } = validateSimplifyFreezeInput(raw);
  emitStdoutJson({ version: 1, caseSetDigest });
  process.exit(0);
}

function handleSimplifyBind(args) {
  if (args.length !== 1) {
    throw new CliError(2, 'invalid');
  }
  const priorCaseSetDigest = assertHex64(args[0]);
  const raw = parseStrictStdinJson();
  const { termsDigest } = validateSimplifyBindInput(raw, priorCaseSetDigest);
  emitStdoutJson({ version: 1, termsDigest });
  process.exit(0);
}

function checkSimplifyCompareVersions(raw) {
  checkVersionFieldBeforeShape(raw);
  if (isPlainObject(raw)) {
    if (isPlainObject(raw.terms)) {
      checkSimplifyBindVersions(raw.terms);
    }
    if (Array.isArray(raw.pairs)) {
      for (const pair of raw.pairs) {
        if (!isPlainObject(pair)) continue;
        if (isPlainObject(pair.before) && isPlainObject(pair.before.receipt)) {
          checkVersionFieldBeforeShape(pair.before.receipt);
        }
        if (isPlainObject(pair.after) && isPlainObject(pair.after.receipt)) {
          checkVersionFieldBeforeShape(pair.after.receipt);
        }
      }
    }
  }
}

function handleSimplifyCompare(args, isPreview) {
  if (args.length !== 1) {
    throw new CliError(2, 'invalid');
  }
  const priorTermsDigest = assertHex64(args[0]);
  const raw = parseStrictStdinJson();
  checkSimplifyCompareVersions(raw);
  assertExactKeys(raw, COMPARE_KEYS);
  extractVersion1(raw.version);

  const { terms, termsDigest } = validateSimplifyBindInput(raw.terms, null);
  if (!digestsEqual(termsDigest, priorTermsDigest)) {
    throw new CliError(2, 'invalid');
  }

  if (!Array.isArray(raw.pairs) || raw.pairs.length !== STANDARD_PAIR_COUNT) {
    throw new CliError(2, 'invalid');
  }

  const seenGradingDigests = new Set();
  const normalizedPairs = [];
  for (let ci = 0; ci < STANDARD_CASE_COUNT; ci += 1) {
    const caseDef = terms.frozen.cases[ci];
    for (let rep = 1; rep <= REPS_PER_CASE; rep += 1) {
      const idx = ci * REPS_PER_CASE + (rep - 1);
      const rawPair = raw.pairs[idx];
      assertExactKeys(rawPair, PAIR_KEYS);
      if (rawPair.id !== caseDef.id) {
        throw new CliError(2, 'invalid');
      }
      const pairRep = extractBoundedUint(rawPair.rep, 1, REPS_PER_CASE);
      if (pairRep !== rep) {
        throw new CliError(2, 'invalid');
      }
      const before = validateCell(
        rawPair.before,
        caseDef,
        terms.frozen.skill,
        terms.frozen.baseline,
        terms.frozen.conditions,
        terms.frozen.method,
        seenGradingDigests,
      );
      const after = validateCell(
        rawPair.after,
        caseDef,
        terms.frozen.skill,
        terms.candidate,
        terms.frozen.conditions,
        terms.frozen.method,
        seenGradingDigests,
      );
      normalizedPairs.push({ id: caseDef.id, rep: pairRep, before, after });
    }
  }

  const comparisonDigest = computeSimplifyComparisonDigest(termsDigest, normalizedPairs);
  let review = null;
  if (isPreview) {
    if (raw.review !== null) {
      throw new CliError(2, 'invalid');
    }
  } else {
    if (raw.review === null) {
      throw new CliError(2, 'invalid');
    }
    review = validateReview(raw.review, comparisonDigest, terms.author);
    if (review.independent !== true || review.complete !== true || digestsEqual(review.reviewer, terms.author)) {
      throw new CliError(2, 'invalid');
    }
  }

  const total = makeBucket();
  const reps = [makeBucket(), makeBucket(), makeBucket()];
  let missing = 0;

  for (let ci = 0; ci < STANDARD_CASE_COUNT; ci += 1) {
    for (let rep = 1; rep <= REPS_PER_CASE; rep += 1) {
      const pair = normalizedPairs[ci * REPS_PER_CASE + (rep - 1)];
      const bConf = pair.before !== null && pair.before.confirmed === true;
      const aConf = pair.after !== null && pair.after.confirmed === true;
      if (!bConf) missing += 1;
      if (!aConf) missing += 1;
      if (bConf && aConf) {
        const repBucket = reps[rep - 1];
        for (let i = 0; i < pair.before.passed.length; i += 1) {
          const b = pair.before.passed[i];
          const a = pair.after.passed[i];
          const gained = !b && a ? 1 : 0;
          const lost = b && !a ? 1 : 0;
          const bf = !b ? 1 : 0;
          const af = !a ? 1 : 0;
          addToBucket(total, gained, lost, bf, af);
          addToBucket(repBucket, gained, lost, bf, af);
        }
      }
    }
  }

  let result;
  let exitCode;
  if (total.lost > 0) {
    result = 'regressed';
    exitCode = 8;
  } else if (missing > 0 || total.beforeFailed > 0) {
    result = 'inconclusive';
    exitCode = 9;
  } else {
    result = 'preserved';
    exitCode = 0;
  }

  const baselineBytes = terms.frozen.basis.baselineBytes;
  const candidateBytes = terms.edit.candidateBytes;
  const savedBytes = baselineBytes - candidateBytes;
  const saving = savedBytes / baselineBytes;

  const eligibleForReview =
    !isPreview &&
    result === 'preserved' &&
    review !== null &&
    review.independent === true &&
    review.complete === true &&
    !digestsEqual(review.reviewer, terms.author) &&
    review.open === 0;

  emitStdoutJson({
    version: 1,
    termsDigest,
    comparisonDigest,
    result,
    compared: total.compared,
    lost: total.lost,
    missing,
    beforeFailed: total.beforeFailed,
    afterFailed: total.afterFailed,
    reps,
    baselineBytes,
    candidateBytes,
    savedBytes,
    saving,
    addedLines: terms.edit.addedLines,
    removedLines: terms.edit.removedLines,
    eligibleForReview,
    releaseAuthorized: false,
    confirmation: 'caller-asserted',
  });
  process.exit(exitCode);
}

function main() {
  try {
    if (!HAS_DEPS) {
      throw new CliError(3, 'blocked');
    }
    const args = process.argv.slice(2);
    if (args.length === 0) {
      throw new CliError(2, 'invalid');
    }
    const cmd = args[0];
    if (cmd === 'freeze') {
      handleFreeze(args.slice(1));
    } else if (cmd === 'bind') {
      handleBind(args.slice(1));
    } else if (cmd === 'compare') {
      handleCompare(args.slice(1));
    } else if (cmd === 'simplify-freeze') {
      handleSimplifyFreeze(args.slice(1));
    } else if (cmd === 'simplify-bind') {
      handleSimplifyBind(args.slice(1));
    } else if (cmd === 'simplify-preview') {
      handleSimplifyCompare(args.slice(1), true);
    } else if (cmd === 'simplify-compare') {
      handleSimplifyCompare(args.slice(1), false);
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
