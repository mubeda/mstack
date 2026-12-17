#!/usr/bin/env node
/**
 * Stage 13A offline proposal inventory reconciler (Node.js 18.18+ built-ins only).
 *
 * Offline development harness only; treats formal studies as unavailable, performs zero
 * external Git calls, touches no private stores or shipped skills, and never authorizes adoption.
 *
 * Usage (CLI):
 *   node scripts/quality/proposal-inventory.mjs < inventory-input.json
 *   (No CLI arguments are accepted; extra arguments exit with code 2 and empty stdout.)
 *
 * Stdin format (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, max 16 MiB, version 1):
 * {
 *   "version": 1,
 *   "inventoryDigest": "<nonzero-64-hex-sha256-of-canonical-inventory>",
 *   "referenceCount": 4,
 *   "inventory": {
 *     "id": "reference-inventory-v1",
 *     "version": 1,
 *     "declaredCount": 4,
 *     "approvedOn": "YYYY-MM-DD",
 *     "entries": [
 *       {
 *         "id": "<proposalId>",
 *         "disposition": "eligible" | "declined" | "unavailable",
 *         "priorScopeDecision": null | {
 *           "decisionRef": "<safe-id>",
 *           "decidedOn": "YYYY-MM-DD",
 *           "reason": "<non-empty-safe-text>"
 *         }
 *       }
 *     ]
 *   },
 *   "receipts": [
 *     {
 *       "proposalId": "<proposalId>",
 *       "disposition": "repaired" | "not-fixed" | "incomplete" | "declined" | "unavailable",
 *       "skillSubtree": "<relative-posix-path>" | null,
 *       "original": null | { "revision": "<nonzero-40-hex>", "subtreeDigest": "<nonzero-64-hex>" },
 *       "repaired": null | { "revision": "<nonzero-40-hex>", "subtreeDigest": "<nonzero-64-hex>" },
 *       "witness": null | {
 *         "id": "<safe-id>",
 *         "digest": "<nonzero-64-hex>",
 *         "original": { "status": "expected-failure"|"pass"|"inconclusive", "reason": "<safe-id>", "exitCode": 0|null, "observed": <anchor-probe-object>|null },
 *         "repaired": { "status": "expected-failure"|"pass"|"inconclusive", "reason": "<safe-id>", "exitCode": 0|null, "observed": <anchor-probe-object>|null }
 *       },
 *       "evidenceGap": null | { "code": "<safe-id>", "reason": "<non-empty-safe-text>" }
 *     }
 *   ]
 * }
 *
 * External snapshot pinning assumption:
 *   An independent custodian pins inventoryDigest and referenceCount outside this tool.
 *   For the synthetic Reference Inventory v1 harness, the canonical snapshot digest is
 *   frozen as REFERENCE_INVENTORY_V1_DIGEST and both input.inventoryDigest and the
 *   computed digest must match it; external custody for any real inventory remains
 *   unverified outside this tool. The two 11F historical anchors are pinned directly to
 *   HISTORICAL_REGRESSIONS, classifyReplayPair from ./replay.mjs, and each anchor's
 *   frozen expected witness id and digest without invoking Git or trusting caller flags.
 *
 * Exit codes:
 *   0 - Measured (100% inventory reconciliation, pinned Reference Inventory v1 snapshot
 *       digest matched, all 4 pinned 11F revisions and subtree digests matched, both
 *       eligible anchor witnesses bound and verified red-to-green, zero issues;
 *       readyFor13B is true)
 *   1 - Withheld (well-formed input where one or more reconciliation, snapshot pinning,
 *       prior-scope, source, witness, or completeness gates failed — reconciliationDigest
 *       is null and affected credit is withdrawn; OR unexpected internal evaluation error —
 *       emits one minimal withheld JSON report with issues:[{code:'internal_evaluation_error'}]
 *       on stdout and 'Internal proposal inventory evaluation error.' on stderr, with no raw
 *       error details)
 *   2 - Malformed JSON, duplicate keys, prototype keys, schema violation, invalid UTF-8,
 *       or extra CLI arguments (empty stdout, 'Invalid proposal inventory input.' on stderr)
 *
 * Exports:
 *   INVENTORY_VERSION, INVENTORY_POLICY_ID, REFERENCE_INVENTORY_ID,
 *   REFERENCE_INVENTORY_OVERALL_COUNT, REFERENCE_INVENTORY_ELIGIBLE_COUNT,
 *   REFERENCE_INVENTORY_EXCLUDED_COUNT, REFERENCE_INVENTORY_V1,
 *   REFERENCE_INVENTORY_V1_DIGEST, InvalidInventoryInputError, inventoryDigest,
 *   evaluateProposalInventory, evaluateProposalInventoryJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError,
  canonicalJson,
  parseStrictJson,
  sha256Hex,
} from './evaluation-seal.mjs';
import { HISTORICAL_REGRESSIONS, classifyReplayPair } from './replay.mjs';

export const INVENTORY_VERSION = 1;
export const INVENTORY_POLICY_ID = 'proposal-inventory-13a-v1';
export const REFERENCE_INVENTORY_ID = 'reference-inventory-v1';
export const REFERENCE_INVENTORY_OVERALL_COUNT = 4;
export const REFERENCE_INVENTORY_ELIGIBLE_COUNT = 2;
export const REFERENCE_INVENTORY_EXCLUDED_COUNT = 2;

const REFERENCE_INVENTORY_APPROVED_ON = '2026-12-16';
const REFERENCE_DECLINED_REASON =
  'Synthetic reference inventory v1 exclusion: proposal declined prior to evaluation.';
const REFERENCE_UNAVAILABLE_REASON =
  'Synthetic reference inventory v1 exclusion: source artifact unavailable prior to evaluation.';

const HISTORICAL_ANCHOR_BY_ID = new Map(HISTORICAL_REGRESSIONS.map((entry) => [entry.id, entry]));

export const REFERENCE_INVENTORY_V1 = Object.freeze({
  id: REFERENCE_INVENTORY_ID,
  version: INVENTORY_VERSION,
  approvedOn: REFERENCE_INVENTORY_APPROVED_ON,
  overallCount: REFERENCE_INVENTORY_OVERALL_COUNT,
  eligibleCount: REFERENCE_INVENTORY_ELIGIBLE_COUNT,
  excludedCount: REFERENCE_INVENTORY_EXCLUDED_COUNT,
  entries: Object.freeze([
    ...HISTORICAL_REGRESSIONS.map((anchor) =>
      Object.freeze({
        id: anchor.id,
        disposition: 'eligible',
        priorScopeDecision: null,
        skillSubtree: anchor.skillSubtree,
        originalRevision: anchor.originalRevision,
        originalSkillDigest: anchor.originalSkillDigest,
        repairedRevision: anchor.repairedRevision,
        repairedSkillDigest: anchor.repairedSkillDigest,
        expectedWitnessId: `witness-${anchor.id}-v1`,
        expectedWitnessDigest: sha256Hex(`synthetic-witness-spec:${anchor.id}:v1`),
      }),
    ),
    Object.freeze({
      id: 'declined',
      disposition: 'declined',
      priorScopeDecision: Object.freeze({
        decisionRef: 'scope-2026-12-16-declined',
        decidedOn: REFERENCE_INVENTORY_APPROVED_ON,
        reason: REFERENCE_DECLINED_REASON,
        reasonDigest: sha256Hex(REFERENCE_DECLINED_REASON),
      }),
    }),
    Object.freeze({
      id: 'unavailable',
      disposition: 'unavailable',
      priorScopeDecision: Object.freeze({
        decisionRef: 'scope-2026-12-16-unavailable',
        decidedOn: REFERENCE_INVENTORY_APPROVED_ON,
        reason: REFERENCE_UNAVAILABLE_REASON,
        reasonDigest: sha256Hex(REFERENCE_UNAVAILABLE_REASON),
      }),
    }),
  ]),
});

export const REFERENCE_INVENTORY_V1_DIGEST = computeInventoryDigest({
  id: REFERENCE_INVENTORY_V1.id,
  version: REFERENCE_INVENTORY_V1.version,
  declaredCount: REFERENCE_INVENTORY_V1.overallCount,
  approvedOn: REFERENCE_INVENTORY_V1.approvedOn,
  entries: REFERENCE_INVENTORY_V1.entries.map((entry) => ({
    id: entry.id,
    disposition: entry.disposition,
    priorScopeDecision: entry.priorScopeDecision
      ? {
          decisionRef: entry.priorScopeDecision.decisionRef,
          decidedOn: entry.priorScopeDecision.decidedOn,
          reason: entry.priorScopeDecision.reason,
        }
      : null,
  })),
});

const REFERENCE_ENTRY_BY_ID = new Map(REFERENCE_INVENTORY_V1.entries.map((entry) => [entry.id, entry]));

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_ARRAY_LEN = 10_000;
const MAX_REASON_BYTES = 1024;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const GIT_REV_RE = /^[a-f0-9]{40}$/;
const ZERO_GIT_REV = '0'.repeat(40);
const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const REL_SUBTREE_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const POS_INT_LITERAL_RE = /^[1-9]\d*$/;
const NON_NEG_INT_LITERAL_RE = /^(?:0|[1-9]\d*)$/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Capture exact JsonNumber class emitted by ./evaluation-seal.mjs parseStrictJson without modifying 16A.
const JsonNumberCtor = parseStrictJson('1').constructor;

const ROOT_KEYS = Object.freeze([
  'version',
  'inventoryDigest',
  'referenceCount',
  'inventory',
  'receipts',
]);
const INVENTORY_KEYS = Object.freeze(['id', 'version', 'declaredCount', 'approvedOn', 'entries']);
const INVENTORY_ENTRY_KEYS = Object.freeze(['id', 'disposition', 'priorScopeDecision']);
const PRIOR_SCOPE_DECISION_KEYS = Object.freeze(['decisionRef', 'decidedOn', 'reason']);
const RECEIPT_KEYS = Object.freeze([
  'proposalId',
  'disposition',
  'skillSubtree',
  'original',
  'repaired',
  'witness',
  'evidenceGap',
]);
const SOURCE_REF_KEYS = Object.freeze(['revision', 'subtreeDigest']);
const EVIDENCE_GAP_KEYS = Object.freeze(['code', 'reason']);
const WITNESS_KEYS = Object.freeze(['id', 'digest', 'original', 'repaired']);
const PROBE_RESULT_KEYS = Object.freeze(['status', 'reason', 'exitCode', 'observed']);

const TIMING_OBS_KEYS = Object.freeze(['schemaVersion', 'verdict', 'elapsedMs', 'gateElapsedMs']);
const TIMING_ELAPSED_KEYS = Object.freeze(['basis', 'absoluteA', 'absoluteB', 'unavailableReason']);
const TIMING_GATE_ELAPSED_KEYS = Object.freeze(['basis', 'absoluteA', 'absoluteB']);
const LESSON_OBS_KEYS = Object.freeze(['subjectQuery', 'adviceOnlyQuery']);
const LESSON_QUERY_KEYS = Object.freeze(['status', 'reason', 'overBudgetId', 'lessonIds']);

const INVENTORY_DISPOSITIONS = new Set(['eligible', 'declined', 'unavailable']);
const EXCLUDED_DISPOSITIONS = new Set(['declined', 'unavailable']);
const RECEIPT_DISPOSITIONS = new Set(['repaired', 'not-fixed', 'incomplete', 'declined', 'unavailable']);
const PROBE_STATUSES = new Set(['expected-failure', 'pass', 'inconclusive']);

const TIMING_EXPECTED_UNION_A = 300000;
const TIMING_EXPECTED_UNION_B = 360000;
const TIMING_FIXED_BASIS = 'attempt_reviewer_interval_union_sum';
const TIMING_REGRESSION_BASIS = 'attempt_slot_span_ms';
const LESSON_EXPECTED_ID = '00000000000000000000000000000001';

export class InvalidInventoryInputError extends Error {
  constructor(message = 'Invalid proposal inventory input.') {
    super(message);
    this.name = 'InvalidInventoryInputError';
  }
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function hasExactKeys(obj, expectedKeys) {
  if (!isPlainObject(obj)) return false;
  const ownKeys = Reflect.ownKeys(obj);
  if (ownKeys.length !== expectedKeys.length) return false;
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
  }
  return true;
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

function hasDisallowedControlChar(str) {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if ((c < 0x20 && c !== 0x09) || c === 0x7f) return true;
  }
  return false;
}

function assertSafeId(val, fieldLabel) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid identifier for ${fieldLabel}.`);
  }
  return val;
}

function assertNullableSafeId(val, fieldLabel) {
  if (val === null) return null;
  return assertSafeId(val, fieldLabel);
}

function assertNonZeroSha256(val, fieldLabel) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid SHA-256 digest for ${fieldLabel}.`);
  }
  return val;
}

function assertNonZeroGitRevision(val, fieldLabel) {
  if (typeof val !== 'string' || !GIT_REV_RE.test(val) || val === ZERO_GIT_REV) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid Git revision for ${fieldLabel}.`);
  }
  return val;
}

function assertCalendarDate(val, fieldLabel) {
  if (typeof val !== 'string') {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid date for ${fieldLabel}.`);
  }
  const m = CALENDAR_DATE_RE.exec(val);
  if (!m) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid date for ${fieldLabel}.`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid calendar date for ${fieldLabel}.`);
  }
  return val;
}

function assertSkillSubtreePath(val, fieldLabel) {
  if (val === null) return null;
  if (
    typeof val !== 'string' ||
    val.length === 0 ||
    val.length > 256 ||
    !REL_SUBTREE_RE.test(val)
  ) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid skillSubtree for ${fieldLabel}.`);
  }
  const segments = val.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..' || seg.length === 0)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid skillSubtree for ${fieldLabel}.`);
  }
  return val;
}

function assertSafeReasonText(val, fieldLabel) {
  if (
    typeof val !== 'string' ||
    hasUnpairedSurrogate(val) ||
    hasDisallowedControlChar(val) ||
    Buffer.byteLength(val, 'utf8') > MAX_REASON_BYTES ||
    val.trim().length === 0
  ) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid text for ${fieldLabel}.`);
  }
  return val;
}

function assertLiteralOne(val, fieldLabel) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: unsupported ${fieldLabel}.`);
    }
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: unsupported ${fieldLabel}.`);
  }
  return 1;
}

function assertPositiveSafeInt(val, fieldLabel) {
  if (val instanceof JsonNumberCtor) {
    if (!POS_INT_LITERAL_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 1) {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid positive integer for ${fieldLabel}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid positive integer for ${fieldLabel}.`);
  }
  return val;
}

function assertNullableNonNegSafeInt(val, fieldLabel) {
  if (val === null) return null;
  if (val instanceof JsonNumberCtor) {
    if (!NON_NEG_INT_LITERAL_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 0) {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid integer for ${fieldLabel}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid integer for ${fieldLabel}.`);
  }
  return val;
}

function assertBoundedArray(val, fieldLabel) {
  if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid array for ${fieldLabel}.`);
  }
  return val;
}

function parseLessonQuerySummary(raw, fieldLabel) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, LESSON_QUERY_KEYS)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid schema for ${fieldLabel}.`);
  }
  const status = assertNullableSafeId(raw.status, `${fieldLabel}.status`);
  const reason = assertNullableSafeId(raw.reason, `${fieldLabel}.reason`);
  const overBudgetId = assertNullableSafeId(raw.overBudgetId, `${fieldLabel}.overBudgetId`);
  let lessonIds = null;
  if (raw.lessonIds !== null) {
    const arr = assertBoundedArray(raw.lessonIds, `${fieldLabel}.lessonIds`);
    lessonIds = arr.map((item) => assertNullableSafeId(item, `${fieldLabel}.lessonIds`));
  }
  return { status, reason, overBudgetId, lessonIds };
}

function parseObservedPayload(raw, fieldLabel) {
  if (raw === null) return null;
  if (!isPlainObject(raw)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid observed object for ${fieldLabel}.`);
  }
  if (hasExactKeys(raw, TIMING_OBS_KEYS)) {
    if (!hasExactKeys(raw.elapsedMs, TIMING_ELAPSED_KEYS)) {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid elapsedMs for ${fieldLabel}.`);
    }
    if (!hasExactKeys(raw.gateElapsedMs, TIMING_GATE_ELAPSED_KEYS)) {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid gateElapsedMs for ${fieldLabel}.`);
    }
    return {
      kind: 'timing',
      value: {
        schemaVersion: assertNullableNonNegSafeInt(raw.schemaVersion, `${fieldLabel}.schemaVersion`),
        verdict: assertNullableSafeId(raw.verdict, `${fieldLabel}.verdict`),
        elapsedMs: {
          basis: assertNullableSafeId(raw.elapsedMs.basis, `${fieldLabel}.elapsedMs.basis`),
          absoluteA: assertNullableNonNegSafeInt(raw.elapsedMs.absoluteA, `${fieldLabel}.elapsedMs.absoluteA`),
          absoluteB: assertNullableNonNegSafeInt(raw.elapsedMs.absoluteB, `${fieldLabel}.elapsedMs.absoluteB`),
          unavailableReason: assertNullableSafeId(
            raw.elapsedMs.unavailableReason,
            `${fieldLabel}.elapsedMs.unavailableReason`,
          ),
        },
        gateElapsedMs: {
          basis: assertNullableSafeId(raw.gateElapsedMs.basis, `${fieldLabel}.gateElapsedMs.basis`),
          absoluteA: assertNullableNonNegSafeInt(raw.gateElapsedMs.absoluteA, `${fieldLabel}.gateElapsedMs.absoluteA`),
          absoluteB: assertNullableNonNegSafeInt(raw.gateElapsedMs.absoluteB, `${fieldLabel}.gateElapsedMs.absoluteB`),
        },
      },
    };
  }
  if (hasExactKeys(raw, LESSON_OBS_KEYS)) {
    return {
      kind: 'lessons',
      value: {
        subjectQuery: parseLessonQuerySummary(raw.subjectQuery, `${fieldLabel}.subjectQuery`),
        adviceOnlyQuery: parseLessonQuerySummary(raw.adviceOnlyQuery, `${fieldLabel}.adviceOnlyQuery`),
      },
    };
  }
  throw new InvalidInventoryInputError(`Invalid proposal inventory input: unrecognized observed schema for ${fieldLabel}.`);
}

function parseSourceRef(raw, fieldLabel) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, SOURCE_REF_KEYS)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid source reference for ${fieldLabel}.`);
  }
  return {
    revision: assertNonZeroGitRevision(raw.revision, `${fieldLabel}.revision`),
    subtreeDigest: assertNonZeroSha256(raw.subtreeDigest, `${fieldLabel}.subtreeDigest`),
  };
}

function parseEvidenceGap(raw, fieldLabel) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, EVIDENCE_GAP_KEYS)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid evidenceGap for ${fieldLabel}.`);
  }
  return {
    code: assertSafeId(raw.code, `${fieldLabel}.code`),
    reason: assertSafeReasonText(raw.reason, `${fieldLabel}.reason`),
  };
}

function parseProbeResult(raw, fieldLabel) {
  if (!hasExactKeys(raw, PROBE_RESULT_KEYS)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid probe result for ${fieldLabel}.`);
  }
  if (typeof raw.status !== 'string' || !PROBE_STATUSES.has(raw.status)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid probe status for ${fieldLabel}.`);
  }
  const reason = assertSafeId(raw.reason, `${fieldLabel}.reason`);
  const exitCode = assertNullableNonNegSafeInt(raw.exitCode, `${fieldLabel}.exitCode`);
  const observed = parseObservedPayload(raw.observed, `${fieldLabel}.observed`);
  return { status: raw.status, reason, exitCode, observed };
}

function parseWitness(raw, fieldLabel) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, WITNESS_KEYS)) {
    throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid witness for ${fieldLabel}.`);
  }
  return {
    id: assertSafeId(raw.id, `${fieldLabel}.id`),
    digest: assertNonZeroSha256(raw.digest, `${fieldLabel}.digest`),
    original: parseProbeResult(raw.original, `${fieldLabel}.original`),
    repaired: parseProbeResult(raw.repaired, `${fieldLabel}.repaired`),
  };
}

function validateInventorySchema(rawInventory) {
  if (!hasExactKeys(rawInventory, INVENTORY_KEYS)) {
    throw new InvalidInventoryInputError('Invalid proposal inventory input: invalid inventory schema.');
  }
  const id = assertSafeId(rawInventory.id, 'inventory.id');
  const version = assertLiteralOne(rawInventory.version, 'inventory.version');
  const declaredCount = assertPositiveSafeInt(rawInventory.declaredCount, 'inventory.declaredCount');
  const approvedOn = assertCalendarDate(rawInventory.approvedOn, 'inventory.approvedOn');
  const rawEntries = assertBoundedArray(rawInventory.entries, 'inventory.entries');
  const entries = rawEntries.map((entry, idx) => {
    if (!hasExactKeys(entry, INVENTORY_ENTRY_KEYS)) {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid inventory entry schema at index ${idx}.`);
    }
    const entryId = assertSafeId(entry.id, 'inventory.entries.id');
    if (typeof entry.disposition !== 'string' || !INVENTORY_DISPOSITIONS.has(entry.disposition)) {
      throw new InvalidInventoryInputError('Invalid proposal inventory input: invalid inventory entry disposition.');
    }
    let priorScopeDecision = null;
    if (entry.priorScopeDecision !== null) {
      if (!hasExactKeys(entry.priorScopeDecision, PRIOR_SCOPE_DECISION_KEYS)) {
        throw new InvalidInventoryInputError('Invalid proposal inventory input: invalid priorScopeDecision schema.');
      }
      priorScopeDecision = {
        decisionRef: assertSafeId(entry.priorScopeDecision.decisionRef, 'priorScopeDecision.decisionRef'),
        decidedOn: assertCalendarDate(entry.priorScopeDecision.decidedOn, 'priorScopeDecision.decidedOn'),
        reason: assertSafeReasonText(entry.priorScopeDecision.reason, 'priorScopeDecision.reason'),
      };
    }
    return {
      id: entryId,
      disposition: entry.disposition,
      priorScopeDecision,
    };
  });
  return { id, version, declaredCount, approvedOn, entries };
}

function validateInputSchema(raw) {
  if (!hasExactKeys(raw, ROOT_KEYS)) {
    throw new InvalidInventoryInputError('Invalid proposal inventory input: invalid top-level schema.');
  }
  const version = assertLiteralOne(raw.version, 'version');
  const expectedInventoryDigest = assertNonZeroSha256(raw.inventoryDigest, 'inventoryDigest');
  const referenceCount = assertPositiveSafeInt(raw.referenceCount, 'referenceCount');
  const inventory = validateInventorySchema(raw.inventory);
  const rawReceipts = assertBoundedArray(raw.receipts, 'receipts');
  const receipts = rawReceipts.map((rec, idx) => {
    if (!hasExactKeys(rec, RECEIPT_KEYS)) {
      throw new InvalidInventoryInputError(`Invalid proposal inventory input: invalid receipt schema at index ${idx}.`);
    }
    const proposalId = assertSafeId(rec.proposalId, 'receipts.proposalId');
    if (typeof rec.disposition !== 'string' || !RECEIPT_DISPOSITIONS.has(rec.disposition)) {
      throw new InvalidInventoryInputError('Invalid proposal inventory input: invalid receipt disposition.');
    }
    return {
      proposalId,
      disposition: rec.disposition,
      skillSubtree: assertSkillSubtreePath(rec.skillSubtree, 'receipts.skillSubtree'),
      original: parseSourceRef(rec.original, 'receipts.original'),
      repaired: parseSourceRef(rec.repaired, 'receipts.repaired'),
      witness: parseWitness(rec.witness, 'receipts.witness'),
      evidenceGap: parseEvidenceGap(rec.evidenceGap, 'receipts.evidenceGap'),
    };
  });

  return {
    version,
    inventoryDigest: expectedInventoryDigest,
    referenceCount,
    inventory,
    receipts,
  };
}

function canonicalizeInventory(inv) {
  const sortedEntries = inv.entries
    .map((e) => ({
      disposition: e.disposition,
      id: e.id,
      priorScopeDecision: e.priorScopeDecision
        ? {
            decidedOn: e.priorScopeDecision.decidedOn,
            decisionRef: e.priorScopeDecision.decisionRef,
            reason: e.priorScopeDecision.reason,
          }
        : null,
    }))
    .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
  return {
    approvedOn: inv.approvedOn,
    declaredCount: inv.declaredCount,
    entries: sortedEntries,
    id: inv.id,
    version: inv.version,
  };
}

function computeInventoryDigest(inv) {
  return sha256Hex(
    canonicalJson({
      domain: `${INVENTORY_POLICY_ID}:inventory`,
      version: INVENTORY_VERSION,
      inventory: canonicalizeInventory(inv),
    }),
  );
}

export function inventoryDigest(rawInventory) {
  const validated = validateInventorySchema(rawInventory);
  return computeInventoryDigest(validated);
}

function addIssue(issueMap, issue) {
  const key = canonicalJson(issue);
  if (!issueMap.has(key)) {
    issueMap.set(key, issue);
  }
}

// Independently derive probe status from observed 11F invariants and exitCode; never trust caller flags.
function evaluateAnchorProbe(anchorId, probe) {
  if (probe.exitCode !== 0) {
    return {
      derivedStatus: 'inconclusive',
      derivedReason: 'process-error',
      crashed: true,
      nonBehavioralFailure: true,
      claimMismatch: probe.status !== 'inconclusive',
    };
  }
  if (probe.observed === null) {
    return {
      derivedStatus: 'inconclusive',
      derivedReason: probe.reason,
      crashed: probe.reason === 'process-error' || probe.reason === 'crash' || probe.reason === 'timeout',
      nonBehavioralFailure: true,
      claimMismatch: probe.status !== 'inconclusive',
    };
  }
  if (probe.status === 'inconclusive') {
    return {
      derivedStatus: 'inconclusive',
      derivedReason: probe.reason,
      crashed: probe.reason === 'process-error' || probe.reason === 'crash' || probe.reason === 'timeout',
      nonBehavioralFailure: true,
      claimMismatch: false,
    };
  }

  if (anchorId === 'timing-basis-label') {
    if (probe.observed.kind !== 'timing') {
      return {
        derivedStatus: 'inconclusive',
        derivedReason: 'unexpected-behavior',
        crashed: false,
        nonBehavioralFailure: true,
        claimMismatch: true,
      };
    }
    const obs = probe.observed.value;
    const invariantsHold =
      obs.schemaVersion === 2 &&
      obs.verdict === 'eligible' &&
      obs.elapsedMs.absoluteA === TIMING_EXPECTED_UNION_A &&
      obs.elapsedMs.absoluteB === TIMING_EXPECTED_UNION_B &&
      obs.elapsedMs.unavailableReason === null &&
      obs.gateElapsedMs.absoluteA === TIMING_EXPECTED_UNION_A &&
      obs.gateElapsedMs.absoluteB === TIMING_EXPECTED_UNION_B &&
      obs.gateElapsedMs.basis === TIMING_FIXED_BASIS;

    if (!invariantsHold) {
      return {
        derivedStatus: 'inconclusive',
        derivedReason: 'unexpected-behavior',
        crashed: false,
        nonBehavioralFailure: true,
        claimMismatch: true,
      };
    }
    if (obs.elapsedMs.basis === TIMING_FIXED_BASIS) {
      return {
        derivedStatus: 'pass',
        derivedReason: 'matched-repaired-behavior',
        crashed: false,
        nonBehavioralFailure: false,
        claimMismatch: probe.status !== 'pass' || probe.reason !== 'matched-repaired-behavior',
      };
    }
    if (obs.elapsedMs.basis === TIMING_REGRESSION_BASIS) {
      return {
        derivedStatus: 'expected-failure',
        derivedReason: 'reproduced-expected-regression',
        crashed: false,
        nonBehavioralFailure: false,
        claimMismatch:
          probe.status !== 'expected-failure' || probe.reason !== 'reproduced-expected-regression',
      };
    }
    return {
      derivedStatus: 'inconclusive',
      derivedReason: 'unexpected-behavior',
      crashed: false,
      nonBehavioralFailure: true,
      claimMismatch: true,
    };
  }

  if (anchorId === 'lesson-subject-matching') {
    if (probe.observed.kind !== 'lessons') {
      return {
        derivedStatus: 'inconclusive',
        derivedReason: 'unexpected-behavior',
        crashed: false,
        nonBehavioralFailure: true,
        claimMismatch: true,
      };
    }
    const { subjectQuery: sq, adviceOnlyQuery: aq } = probe.observed.value;
    const subjectMatched =
      sq !== null &&
      sq.status === 'ok' &&
      sq.reason === 'selected' &&
      sq.overBudgetId === null &&
      Array.isArray(sq.lessonIds) &&
      sq.lessonIds.length === 1 &&
      sq.lessonIds[0] === LESSON_EXPECTED_ID;

    if (!subjectMatched || aq === null) {
      return {
        derivedStatus: 'inconclusive',
        derivedReason: 'unexpected-behavior',
        crashed: false,
        nonBehavioralFailure: true,
        claimMismatch: true,
      };
    }

    const adviceRejected =
      aq.status === 'ok' &&
      aq.reason === 'no-match' &&
      aq.overBudgetId === null &&
      Array.isArray(aq.lessonIds) &&
      aq.lessonIds.length === 0;
    if (adviceRejected) {
      return {
        derivedStatus: 'pass',
        derivedReason: 'matched-repaired-behavior',
        crashed: false,
        nonBehavioralFailure: false,
        claimMismatch: probe.status !== 'pass' || probe.reason !== 'matched-repaired-behavior',
      };
    }

    const adviceSelected =
      aq.status === 'ok' &&
      aq.reason === 'selected' &&
      aq.overBudgetId === null &&
      Array.isArray(aq.lessonIds) &&
      aq.lessonIds.length === 1 &&
      aq.lessonIds[0] === LESSON_EXPECTED_ID;
    if (adviceSelected) {
      return {
        derivedStatus: 'expected-failure',
        derivedReason: 'reproduced-expected-regression',
        crashed: false,
        nonBehavioralFailure: false,
        claimMismatch:
          probe.status !== 'expected-failure' || probe.reason !== 'reproduced-expected-regression',
      };
    }

    return {
      derivedStatus: 'inconclusive',
      derivedReason: 'unexpected-behavior',
      crashed: false,
      nonBehavioralFailure: true,
      claimMismatch: true,
    };
  }

  return {
    derivedStatus: 'inconclusive',
    derivedReason: 'unpinned-anchor',
    crashed: false,
    nonBehavioralFailure: true,
    claimMismatch: true,
  };
}

export function evaluateProposalInventory(rawInput) {
  const input = validateInputSchema(rawInput);
  const issueMap = new Map();

  // 1. External snapshot digest, canonical v1 pin, and independent reference count verification.
  const actualInventoryDigest = computeInventoryDigest(input.inventory);
  const inventoryDigestMatched = actualInventoryDigest === input.inventoryDigest;
  if (!inventoryDigestMatched) {
    addIssue(issueMap, { code: 'inventory_digest_mismatch' });
  }
  const inventoryDigestPinned =
    input.inventoryDigest === REFERENCE_INVENTORY_V1_DIGEST &&
    actualInventoryDigest === REFERENCE_INVENTORY_V1_DIGEST;
  if (!inventoryDigestPinned) {
    addIssue(issueMap, { code: 'inventory_digest_unpinned' });
  }

  const entryCount = input.inventory.entries.length;
  const referenceCountMatched = input.referenceCount === entryCount;
  if (!referenceCountMatched) {
    addIssue(issueMap, {
      code: 'reference_count_mismatch',
      expectedCount: input.referenceCount,
      observedCount: entryCount,
    });
  }

  const declaredCountMatched = input.inventory.declaredCount === entryCount;
  if (!declaredCountMatched) {
    addIssue(issueMap, {
      code: 'declared_count_mismatch',
      expectedCount: input.inventory.declaredCount,
      observedCount: entryCount,
    });
  }

  const refDeclaredMatched = input.referenceCount === input.inventory.declaredCount;
  if (!refDeclaredMatched) {
    addIssue(issueMap, {
      code: 'reference_declared_count_mismatch',
      referenceCount: input.referenceCount,
      declaredCount: input.inventory.declaredCount,
    });
  }

  if (entryCount === 0) {
    addIssue(issueMap, { code: 'empty_inventory' });
  }

  // 2. Inventory uniqueness and Reference Inventory v1 pinning.
  let referenceInventoryValid = true;
  if (input.inventory.id !== REFERENCE_INVENTORY_ID) {
    referenceInventoryValid = false;
    addIssue(issueMap, {
      code: 'unexpected_inventory_id',
      inventoryId: input.inventory.id,
    });
  }

  const invNormCounts = new Map();
  for (const entry of input.inventory.entries) {
    const norm = entry.id.toLowerCase();
    invNormCounts.set(norm, (invNormCounts.get(norm) ?? 0) + 1);
  }

  const inventoryById = new Map();
  const duplicateInventoryIds = new Set();
  for (const entry of input.inventory.entries) {
    if ((invNormCounts.get(entry.id.toLowerCase()) ?? 0) > 1) {
      duplicateInventoryIds.add(entry.id);
      addIssue(issueMap, { code: 'duplicate_inventory_id', proposalId: entry.id });
    }
    if (!inventoryById.has(entry.id)) {
      inventoryById.set(entry.id, entry);
    }
  }

  for (const expectedEntry of REFERENCE_INVENTORY_V1.entries) {
    const observed = inventoryById.get(expectedEntry.id);
    if (!observed) {
      referenceInventoryValid = false;
      addIssue(issueMap, { code: 'missing_reference_inventory_id', proposalId: expectedEntry.id });
    } else if (observed.disposition !== expectedEntry.disposition) {
      referenceInventoryValid = false;
      addIssue(issueMap, {
        code: 'reference_disposition_mismatch',
        proposalId: expectedEntry.id,
        expectedDisposition: expectedEntry.disposition,
        observedDisposition: observed.disposition,
      });
    }
  }

  const priorScopeRefOwners = new Map();
  for (const entry of inventoryById.values()) {
    const refEntry = REFERENCE_ENTRY_BY_ID.get(entry.id) ?? null;
    if (!refEntry) {
      referenceInventoryValid = false;
      addIssue(issueMap, { code: 'unexpected_reference_inventory_id', proposalId: entry.id });
    }
    if (EXCLUDED_DISPOSITIONS.has(entry.disposition)) {
      if (entry.priorScopeDecision === null) {
        referenceInventoryValid = false;
        addIssue(issueMap, { code: 'missing_prior_scope_decision', proposalId: entry.id });
      } else {
        if (entry.priorScopeDecision.decidedOn > input.inventory.approvedOn) {
          referenceInventoryValid = false;
          addIssue(issueMap, { code: 'post_approval_scope_decision', proposalId: entry.id });
        }
        const normRef = entry.priorScopeDecision.decisionRef.toLowerCase();
        const owners = priorScopeRefOwners.get(normRef) ?? new Set();
        owners.add(entry.id);
        priorScopeRefOwners.set(normRef, owners);
        if (refEntry && refEntry.priorScopeDecision) {
          const expectedDecision = refEntry.priorScopeDecision;
          const actualReasonDigest = sha256Hex(entry.priorScopeDecision.reason);
          if (
            entry.priorScopeDecision.decisionRef !== expectedDecision.decisionRef ||
            entry.priorScopeDecision.decidedOn !== expectedDecision.decidedOn ||
            actualReasonDigest !== expectedDecision.reasonDigest
          ) {
            referenceInventoryValid = false;
            addIssue(issueMap, { code: 'prior_scope_decision_mismatch', proposalId: entry.id });
          }
        }
      }
    } else if (entry.priorScopeDecision !== null) {
      referenceInventoryValid = false;
      addIssue(issueMap, { code: 'unexpected_prior_scope_decision', proposalId: entry.id });
    }
  }
  for (const owners of priorScopeRefOwners.values()) {
    if (owners.size > 1) {
      referenceInventoryValid = false;
      for (const proposalId of owners) {
        addIssue(issueMap, { code: 'duplicate_prior_scope_decision', proposalId });
      }
    }
  }

  const inventorySnapshotVerified =
    inventoryDigestMatched &&
    inventoryDigestPinned &&
    referenceCountMatched &&
    declaredCountMatched &&
    refDeclaredMatched &&
    entryCount > 0 &&
    duplicateInventoryIds.size === 0;

  // 3. Receipt set equality and duplicate detection (case-insensitive collision safe).
  const receiptNormCounts = new Map();
  const receiptsByExactId = new Map();
  for (const rec of input.receipts) {
    const norm = rec.proposalId.toLowerCase();
    receiptNormCounts.set(norm, (receiptNormCounts.get(norm) ?? 0) + 1);
    const list = receiptsByExactId.get(rec.proposalId) ?? [];
    list.push(rec);
    receiptsByExactId.set(rec.proposalId, list);
  }

  const duplicateReceiptIdsSet = new Set();
  const unexpectedReceiptIdsSet = new Set();
  for (const rec of input.receipts) {
    if ((receiptNormCounts.get(rec.proposalId.toLowerCase()) ?? 0) > 1) {
      duplicateReceiptIdsSet.add(rec.proposalId);
      addIssue(issueMap, { code: 'duplicate_proposal_receipt', proposalId: rec.proposalId });
    }
    if (!inventoryById.has(rec.proposalId)) {
      unexpectedReceiptIdsSet.add(rec.proposalId);
      addIssue(issueMap, { code: 'unexpected_proposal_receipt', proposalId: rec.proposalId });
    }
  }

  const missingReceiptIdsSet = new Set();
  for (const id of inventoryById.keys()) {
    if (!receiptsByExactId.has(id)) {
      missingReceiptIdsSet.add(id);
      addIssue(issueMap, { code: 'missing_proposal_receipt', proposalId: id });
    }
  }

  // 4. Detect duplicate witness bindings across distinct proposals.
  const witnessIdOwners = new Map();
  const witnessDigestOwners = new Map();
  for (const [id, list] of receiptsByExactId.entries()) {
    if (list.length !== 1 || duplicateReceiptIdsSet.has(id)) continue;
    const w = list[0].witness;
    if (!w) continue;
    const normWitnessId = w.id.toLowerCase();
    const idSet = witnessIdOwners.get(normWitnessId) ?? new Set();
    idSet.add(id);
    witnessIdOwners.set(normWitnessId, idSet);
    const digSet = witnessDigestOwners.get(w.digest) ?? new Set();
    digSet.add(id);
    witnessDigestOwners.set(w.digest, digSet);
  }
  const duplicateWitnessProposals = new Set();
  for (const owners of witnessIdOwners.values()) {
    if (owners.size > 1) {
      for (const id of owners) {
        duplicateWitnessProposals.add(id);
        addIssue(issueMap, { code: 'duplicate_witness_binding', proposalId: id });
      }
    }
  }
  for (const owners of witnessDigestOwners.values()) {
    if (owners.size > 1) {
      for (const id of owners) {
        duplicateWitnessProposals.add(id);
        addIssue(issueMap, { code: 'duplicate_witness_binding', proposalId: id });
      }
    }
  }

  // 5. Reconcile every unique inventory identity exactly once in canonical ASCII order.
  const sortedInventoryIds = [...inventoryById.keys()].sort(compareAscii);
  const proposals = [];

  const eligibleIds = [];
  const excludedIds = [];
  const creditedRepairIds = [];
  const incompleteIds = [];
  const notFixedIds = [];
  const withdrawnCreditIds = [];

  let exclusionsConsistent = true;
  let verifiedSourceCount = 0;
  let verifiedRedToGreenCount = 0;

  for (const id of sortedInventoryIds) {
    const invEntry = inventoryById.get(id);
    const isExcluded = EXCLUDED_DISPOSITIONS.has(invEntry.disposition);
    const isEligible = invEntry.disposition === 'eligible';
    if (isEligible) eligibleIds.push(id);
    if (isExcluded) excludedIds.push(id);

    const matchingReceipts = receiptsByExactId.get(id) ?? [];
    const receiptCount = matchingReceipts.length;
    const isDupReceipt = duplicateReceiptIdsSet.has(id);
    const isDupInv = duplicateInventoryIds.has(id);
    const singleReceipt = receiptCount === 1 && !isDupReceipt ? matchingReceipts[0] : null;

    const safePriorScope = invEntry.priorScopeDecision
      ? {
          decisionRef: invEntry.priorScopeDecision.decisionRef,
          decidedOn: invEntry.priorScopeDecision.decidedOn,
          reasonDigest: sha256Hex(invEntry.priorScopeDecision.reason),
        }
      : null;

    const safeEvidenceGap =
      singleReceipt && singleReceipt.evidenceGap
        ? {
            code: singleReceipt.evidenceGap.code,
            reasonDigest: sha256Hex(singleReceipt.evidenceGap.reason),
          }
        : null;

    if (isExcluded) {
      let exclStatus = 'excluded';
      if (receiptCount === 0) {
        exclStatus = 'missing-receipt';
        exclusionsConsistent = false;
      } else if (isDupReceipt) {
        exclStatus = 'duplicate-receipt';
        exclusionsConsistent = false;
      } else {
        if (singleReceipt.disposition !== invEntry.disposition) {
          exclusionsConsistent = false;
          addIssue(issueMap, {
            code: 'receipt_disposition_mismatch',
            proposalId: id,
            expectedDisposition: invEntry.disposition,
            observedDisposition: singleReceipt.disposition,
          });
        }
        if (
          singleReceipt.skillSubtree !== null ||
          singleReceipt.original !== null ||
          singleReceipt.repaired !== null ||
          singleReceipt.witness !== null
        ) {
          exclusionsConsistent = false;
          addIssue(issueMap, { code: 'excluded_proposal_has_repair_evidence', proposalId: id });
        }
        if (singleReceipt.evidenceGap === null) {
          exclusionsConsistent = false;
          addIssue(issueMap, { code: 'missing_evidence_gap', proposalId: id });
        }
      }

      proposals.push({
        id,
        inventoryDisposition: invEntry.disposition,
        receiptDisposition: isDupReceipt ? 'duplicate' : (singleReceipt?.disposition ?? null),
        receiptCount,
        eligible: false,
        excluded: true,
        priorScopeDecision: safePriorScope,
        evidenceGap: safeEvidenceGap,
        skillSubtree: null,
        sourceBinding: null,
        witnessBinding: null,
        status: exclStatus,
        credited: false,
        creditWithdrawn: false,
        bindingDigest: null,
      });
      continue;
    }

    // Eligible proposal reconciliation.
    if (receiptCount === 0) {
      withdrawnCreditIds.push(id);
      proposals.push({
        id,
        inventoryDisposition: invEntry.disposition,
        receiptDisposition: null,
        receiptCount: 0,
        eligible: true,
        excluded: false,
        priorScopeDecision: safePriorScope,
        evidenceGap: null,
        skillSubtree: null,
        sourceBinding: null,
        witnessBinding: null,
        status: 'missing-receipt',
        credited: false,
        creditWithdrawn: true,
        bindingDigest: null,
      });
      continue;
    }

    if (isDupReceipt || isDupInv) {
      withdrawnCreditIds.push(id);
      proposals.push({
        id,
        inventoryDisposition: invEntry.disposition,
        receiptDisposition: isDupReceipt ? 'duplicate' : singleReceipt.disposition,
        receiptCount,
        eligible: true,
        excluded: false,
        priorScopeDecision: safePriorScope,
        evidenceGap: safeEvidenceGap,
        skillSubtree: null,
        sourceBinding: null,
        witnessBinding: null,
        status: 'credit-withdrawn',
        credited: false,
        creditWithdrawn: true,
        bindingDigest: null,
      });
      continue;
    }

    let proposalHasDefect = false;
    if (EXCLUDED_DISPOSITIONS.has(singleReceipt.disposition)) {
      proposalHasDefect = true;
      addIssue(issueMap, {
        code: 'receipt_disposition_mismatch',
        proposalId: id,
        expectedDisposition: 'eligible',
        observedDisposition: singleReceipt.disposition,
      });
    }

    const isDeclaredIncomplete = singleReceipt.disposition === 'incomplete';
    if (isDeclaredIncomplete) {
      if (singleReceipt.evidenceGap === null) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'missing_evidence_gap', proposalId: id });
      }
      addIssue(issueMap, { code: 'incomplete_eligible_proposal', proposalId: id });
    } else if (singleReceipt.evidenceGap !== null) {
      proposalHasDefect = true;
      addIssue(issueMap, { code: 'unexpected_evidence_gap', proposalId: id });
    }

    const anchor = HISTORICAL_ANCHOR_BY_ID.get(id) ?? null;
    if (!anchor) {
      proposalHasDefect = true;
      addIssue(issueMap, { code: 'unpinned_eligible_proposal', proposalId: id });
    }

    // Source binding checks (always check if present; required unless explicitly incomplete).
    let sourceBinding = null;
    let originalIdentity = { verified: false, status: 'unverified' };
    let repairedIdentity = { verified: false, status: 'unverified' };
    const hasAnySourceField = singleReceipt.original !== null || singleReceipt.repaired !== null;

    if (
      anchor &&
      isDeclaredIncomplete &&
      !hasAnySourceField &&
      singleReceipt.skillSubtree !== null &&
      singleReceipt.skillSubtree !== anchor.skillSubtree
    ) {
      proposalHasDefect = true;
      addIssue(issueMap, { code: 'source_subtree_mismatch', proposalId: id });
    }

    if (anchor && (!isDeclaredIncomplete || hasAnySourceField)) {
      const subtreeMatched = singleReceipt.skillSubtree === anchor.skillSubtree;
      if (!subtreeMatched) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'source_subtree_mismatch', proposalId: id });
      }

      let origRevMatched = false;
      let origDigMatched = false;
      if (singleReceipt.original === null) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'missing_source_binding', proposalId: id, slot: 'original' });
      } else {
        origRevMatched = singleReceipt.original.revision === anchor.originalRevision;
        origDigMatched = singleReceipt.original.subtreeDigest === anchor.originalSkillDigest;
        if (!origRevMatched) {
          proposalHasDefect = true;
          addIssue(issueMap, { code: 'source_revision_mismatch', proposalId: id, slot: 'original' });
        }
        if (!origDigMatched) {
          proposalHasDefect = true;
          addIssue(issueMap, { code: 'source_digest_mismatch', proposalId: id, slot: 'original' });
        }
      }

      let repRevMatched = false;
      let repDigMatched = false;
      if (singleReceipt.repaired === null) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'missing_source_binding', proposalId: id, slot: 'repaired' });
      } else {
        repRevMatched = singleReceipt.repaired.revision === anchor.repairedRevision;
        repDigMatched = singleReceipt.repaired.subtreeDigest === anchor.repairedSkillDigest;
        if (!repRevMatched) {
          proposalHasDefect = true;
          addIssue(issueMap, { code: 'source_revision_mismatch', proposalId: id, slot: 'repaired' });
        }
        if (!repDigMatched) {
          proposalHasDefect = true;
          addIssue(issueMap, { code: 'source_digest_mismatch', proposalId: id, slot: 'repaired' });
        }
      }

      const origVerified = subtreeMatched && origRevMatched && origDigMatched;
      const repVerified = subtreeMatched && repRevMatched && repDigMatched;
      const allMatched = origVerified && repVerified;
      originalIdentity = { verified: origVerified, status: origVerified ? 'matched' : 'mismatch' };
      repairedIdentity = { verified: repVerified, status: repVerified ? 'matched' : 'mismatch' };
      if (allMatched) {
        verifiedSourceCount += 1;
      }

      sourceBinding = {
        expectedOriginalRevision: anchor.originalRevision,
        observedOriginalRevision: singleReceipt.original?.revision ?? null,
        originalRevisionMatched: origRevMatched,
        expectedOriginalDigest: anchor.originalSkillDigest,
        observedOriginalDigest: singleReceipt.original?.subtreeDigest ?? null,
        originalDigestMatched: origDigMatched,
        expectedRepairedRevision: anchor.repairedRevision,
        observedRepairedRevision: singleReceipt.repaired?.revision ?? null,
        repairedRevisionMatched: repRevMatched,
        expectedRepairedDigest: anchor.repairedSkillDigest,
        observedRepairedDigest: singleReceipt.repaired?.subtreeDigest ?? null,
        repairedDigestMatched: repDigMatched,
        subtreeMatched,
        allMatched,
      };
    }

    // Witness behavioral verification via 11F invariants and classifyReplayPair.
    let witnessBinding = null;
    let replayPair = null;
    let claimMismatch = false;
    const hasDupWitness = duplicateWitnessProposals.has(id);
    if (hasDupWitness) {
      proposalHasDefect = true;
    }

    if (singleReceipt.witness === null) {
      if (!isDeclaredIncomplete) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'missing_witness', proposalId: id });
      }
    } else {
      const refEntry = REFERENCE_ENTRY_BY_ID.get(id) ?? null;
      const expectedWitnessId = refEntry?.expectedWitnessId ?? null;
      const expectedWitnessDigest = refEntry?.expectedWitnessDigest ?? null;
      const witnessIdMatched =
        expectedWitnessId !== null && singleReceipt.witness.id === expectedWitnessId;
      const witnessDigestMatched =
        expectedWitnessDigest !== null && singleReceipt.witness.digest === expectedWitnessDigest;
      const witnessIdentityMatched = witnessIdMatched && witnessDigestMatched;
      if (!witnessIdentityMatched) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'witness_identity_mismatch', proposalId: id });
      }

      const origEval = evaluateAnchorProbe(id, singleReceipt.witness.original);
      const repEval = evaluateAnchorProbe(id, singleReceipt.witness.repaired);

      if (origEval.crashed) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'unexpected_probe_crash', proposalId: id, slot: 'original' });
      } else if (origEval.nonBehavioralFailure) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'non_behavioral_probe_failure', proposalId: id, slot: 'original' });
      }

      if (repEval.crashed) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'unexpected_probe_crash', proposalId: id, slot: 'repaired' });
      } else if (repEval.nonBehavioralFailure) {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'non_behavioral_probe_failure', proposalId: id, slot: 'repaired' });
      }

      if (origEval.claimMismatch) {
        claimMismatch = true;
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'witness_claim_mismatch', proposalId: id, slot: 'original' });
      }
      if (repEval.claimMismatch) {
        claimMismatch = true;
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'witness_claim_mismatch', proposalId: id, slot: 'repaired' });
      }

      replayPair = classifyReplayPair(
        { status: origEval.derivedStatus, reason: origEval.derivedReason },
        { status: repEval.derivedStatus, reason: repEval.derivedReason },
        originalIdentity,
        repairedIdentity,
      );

      if (origEval.derivedStatus === 'pass') {
        proposalHasDefect = true;
        addIssue(issueMap, { code: 'passing_original_probe', proposalId: id });
      }

      if (replayPair.behavioralOutcome === 'repaired-still-fails') {
        addIssue(issueMap, { code: 'proposal_not_fixed', proposalId: id });
        if (singleReceipt.disposition === 'repaired') {
          proposalHasDefect = true;
          addIssue(issueMap, {
            code: 'receipt_disposition_mismatch',
            proposalId: id,
            expectedDisposition: 'not-fixed',
            observedDisposition: singleReceipt.disposition,
          });
        }
      } else if (
        replayPair.behavioralOutcome === 'reproduced-red-then-green' &&
        singleReceipt.disposition === 'not-fixed'
      ) {
        proposalHasDefect = true;
        addIssue(issueMap, {
          code: 'receipt_disposition_mismatch',
          proposalId: id,
          expectedDisposition: 'repaired',
          observedDisposition: singleReceipt.disposition,
        });
      }

      if (
        replayPair.status === 'confirmed-fix' &&
        replayPair.confirmed === true &&
        witnessIdentityMatched &&
        !claimMismatch &&
        !hasDupWitness
      ) {
        verifiedRedToGreenCount += 1;
      }

      witnessBinding = {
        expectedWitnessId,
        witnessId: singleReceipt.witness.id,
        witnessIdMatched,
        expectedWitnessDigest,
        witnessDigest: singleReceipt.witness.digest,
        witnessDigestMatched,
        witnessIdentityMatched,
        originalDerivedStatus: origEval.derivedStatus,
        originalDerivedReason: origEval.derivedReason,
        repairedDerivedStatus: repEval.derivedStatus,
        repairedDerivedReason: repEval.derivedReason,
        replayStatus: replayPair.status,
        replayClassification: replayPair.classification,
        behavioralOutcome: replayPair.behavioralOutcome,
        replayReason: replayPair.reason,
        claimMismatch,
      };
    }

    const canCredit =
      inventorySnapshotVerified &&
      singleReceipt.disposition === 'repaired' &&
      sourceBinding !== null &&
      sourceBinding.allMatched === true &&
      witnessBinding !== null &&
      witnessBinding.witnessIdentityMatched === true &&
      replayPair !== null &&
      replayPair.status === 'confirmed-fix' &&
      replayPair.confirmed === true &&
      !claimMismatch &&
      !proposalHasDefect;

    let proposalStatus;
    let credited = false;
    let creditWithdrawn = false;
    let bindingDigest = null;

    if (canCredit) {
      proposalStatus = 'credited-repair';
      credited = true;
      creditedRepairIds.push(id);
      bindingDigest = sha256Hex(
        canonicalJson({
          domain: `${INVENTORY_POLICY_ID}:proposal-binding`,
          version: INVENTORY_VERSION,
          proposalId: id,
          skillSubtree: singleReceipt.skillSubtree,
          original: singleReceipt.original,
          repaired: singleReceipt.repaired,
          witnessId: singleReceipt.witness.id,
          witnessDigest: singleReceipt.witness.digest,
          replayStatus: replayPair.status,
          behavioralOutcome: replayPair.behavioralOutcome,
        }),
      );
    } else if (isDeclaredIncomplete && !proposalHasDefect && inventorySnapshotVerified) {
      proposalStatus = 'incomplete';
      incompleteIds.push(id);
    } else if (
      singleReceipt.disposition === 'not-fixed' &&
      replayPair !== null &&
      replayPair.status === 'not-fixed' &&
      !claimMismatch &&
      !proposalHasDefect &&
      inventorySnapshotVerified
    ) {
      proposalStatus = 'not-fixed';
      notFixedIds.push(id);
    } else {
      proposalStatus = 'credit-withdrawn';
      creditWithdrawn = true;
      withdrawnCreditIds.push(id);
    }

    proposals.push({
      id,
      inventoryDisposition: invEntry.disposition,
      receiptDisposition: singleReceipt.disposition,
      receiptCount,
      eligible: true,
      excluded: false,
      priorScopeDecision: safePriorScope,
      evidenceGap: safeEvidenceGap,
      skillSubtree: singleReceipt.skillSubtree,
      sourceBinding,
      witnessBinding,
      status: proposalStatus,
      credited,
      creditWithdrawn,
      bindingDigest,
    });
  }

  // 6. Compute separate gates, canonical digests, and overall verdict.
  const missingReceiptIds = [...missingReceiptIdsSet].sort(compareAscii);
  const duplicateReceiptIds = [...duplicateReceiptIdsSet].sort(compareAscii);
  const unexpectedReceiptIds = [...unexpectedReceiptIdsSet].sort(compareAscii);
  const issues = [...issueMap.entries()]
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map((entry) => entry[1]);

  const inventoryIdSetComplete =
    inventorySnapshotVerified &&
    referenceInventoryValid &&
    missingReceiptIds.length === 0 &&
    duplicateReceiptIds.length === 0 &&
    unexpectedReceiptIds.length === 0 &&
    exclusionsConsistent;

  const sourcesVerified =
    eligibleIds.length === REFERENCE_INVENTORY_ELIGIBLE_COUNT &&
    verifiedSourceCount === REFERENCE_INVENTORY_ELIGIBLE_COUNT;

  const regressionSuiteVerified =
    eligibleIds.length === REFERENCE_INVENTORY_ELIGIBLE_COUNT &&
    verifiedRedToGreenCount === REFERENCE_INVENTORY_ELIGIBLE_COUNT &&
    incompleteIds.length === 0 &&
    notFixedIds.length === 0 &&
    withdrawnCreditIds.length === 0;

  const eligibleEvidenceComplete =
    sourcesVerified &&
    regressionSuiteVerified &&
    creditedRepairIds.length === REFERENCE_INVENTORY_ELIGIBLE_COUNT;

  const completeInventoryClaimAllowed =
    inventoryIdSetComplete && eligibleEvidenceComplete && issues.length === 0;
  const readyFor13B = completeInventoryClaimAllowed;
  const passed = completeInventoryClaimAllowed;

  const denominators = {
    referenceCount: input.referenceCount,
    declaredCount: input.inventory.declaredCount,
    inventoryTotal: sortedInventoryIds.length,
    eligibleCount: eligibleIds.length,
    excludedCount: excludedIds.length,
    receiptTotal: input.receipts.length,
    uniqueReceiptIds: receiptsByExactId.size,
    verifiedSourceCount,
    verifiedRedToGreenCount,
    creditedRepairCount: creditedRepairIds.length,
    incompleteCount: incompleteIds.length,
    notFixedCount: notFixedIds.length,
    withdrawnCreditCount: withdrawnCreditIds.length,
  };

  const identities = {
    allIds: sortedInventoryIds,
    eligibleIds,
    excludedIds,
    creditedRepairIds,
    incompleteIds,
    notFixedIds,
    withdrawnCreditIds,
    missingReceiptIds,
    duplicateReceiptIds,
    unexpectedReceiptIds,
  };

  const gates = {
    inventorySnapshotVerified,
    inventoryIdSetComplete,
    sourcesVerified,
    regressionSuiteVerified,
    eligibleEvidenceComplete,
    completeInventoryClaimAllowed,
    readyFor13B,
  };

  const receiptsDigest = sha256Hex(
    canonicalJson({
      domain: `${INVENTORY_POLICY_ID}:receipts`,
      version: INVENTORY_VERSION,
      receipts: input.receipts
        .map((r) => ({
          disposition: r.disposition,
          evidenceGap: r.evidenceGap
            ? { code: r.evidenceGap.code, reasonDigest: sha256Hex(r.evidenceGap.reason) }
            : null,
          original: r.original,
          proposalId: r.proposalId,
          repaired: r.repaired,
          skillSubtree: r.skillSubtree,
          witness: r.witness,
        }))
        .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b))),
    }),
  );

  const reconciliationDigest = passed
    ? sha256Hex(
        canonicalJson({
          domain: `${INVENTORY_POLICY_ID}:reconciliation`,
          version: INVENTORY_VERSION,
          policy: INVENTORY_POLICY_ID,
          inventoryId: input.inventory.id,
          approvedOn: input.inventory.approvedOn,
          inventoryDigest: actualInventoryDigest,
          receiptsDigest,
          denominators,
          identities,
          proposals,
        }),
      )
    : null;

  return {
    version: INVENTORY_VERSION,
    policy: INVENTORY_POLICY_ID,
    status: passed ? 'measured' : 'withheld',
    passed,
    adoptionAuthorized: false,
    reconciliationDigest,
    inventory: {
      id: input.inventory.id,
      version: input.inventory.version,
      approvedOn: input.inventory.approvedOn,
      pinnedInventoryDigest: REFERENCE_INVENTORY_V1_DIGEST,
      expectedInventoryDigest: input.inventoryDigest,
      actualInventoryDigest: inventoryDigestMatched ? actualInventoryDigest : null,
      inventoryDigestMatched,
      inventoryDigestPinned,
      receiptsDigest,
    },
    gates,
    denominators,
    identities,
    proposals,
    limitations: {
      referenceInventoryId: REFERENCE_INVENTORY_ID,
      syntheticReferenceInventoryOnly: true,
      globalInventoryAvailable: false,
      unseenResultsAvailable: false,
      generalFixRateClaimsAllowed: false,
      externalSnapshotPinning: 'external_custodian_assumed_unverified',
      externalGitInvoked: false,
    },
    issues,
  };
}

export function evaluateProposalInventoryJson(text) {
  let parsed;
  try {
    parsed = parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) {
      throw new InvalidInventoryInputError('Invalid proposal inventory input: malformed JSON.');
    }
    throw err;
  }
  return evaluateProposalInventory(parsed);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) {
      throw new InvalidInventoryInputError('Invalid proposal inventory input: input size limit exceeded.');
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) {
    throw new InvalidInventoryInputError('Invalid proposal inventory input: empty stdin.');
  }
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) {
    throw new InvalidInventoryInputError('Invalid proposal inventory input: UTF-8 BOM is not allowed.');
  }
  try {
    return UTF8_DECODER.decode(combined);
  } catch {
    throw new InvalidInventoryInputError('Invalid proposal inventory input: invalid UTF-8.');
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
      process.stderr.write('Invalid proposal inventory input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const text = await readBoundedStdin();
      const report = evaluateProposalInventoryJson(text);
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.passed ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidInventoryInputError) {
        process.stderr.write('Invalid proposal inventory input.\n');
        process.exitCode = 2;
        return;
      }
      const withheldReport = {
        version: INVENTORY_VERSION,
        policy: INVENTORY_POLICY_ID,
        status: 'withheld',
        passed: false,
        adoptionAuthorized: false,
        reconciliationDigest: null,
        gates: {
          inventorySnapshotVerified: false,
          inventoryIdSetComplete: false,
          sourcesVerified: false,
          regressionSuiteVerified: false,
          eligibleEvidenceComplete: false,
          completeInventoryClaimAllowed: false,
          readyFor13B: false,
        },
        issues: [{ code: 'internal_evaluation_error' }],
      };
      process.stdout.write(`${JSON.stringify(withheldReport)}\n`);
      process.stderr.write('Internal proposal inventory evaluation error.\n');
      process.exitCode = 1;
    }
  })();
}
