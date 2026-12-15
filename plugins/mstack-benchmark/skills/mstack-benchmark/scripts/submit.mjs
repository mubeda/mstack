import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InputError, validateInput } from './validate-input.mjs';
import { scoreTeam, serializeScoreJson } from './team-scoring.mjs';
import { cleanControlRate } from './clean-control.mjs';
import {
  EFFORTS,
  EXECUTION_LAYOUTS,
  VENDORS,
  WORKSPACE_DISCLOSURE,
  loadRequestCases,
  sha256Hex
} from './schedule.mjs';
import {
  BlockedError,
  ConflictError,
  IncompatibleFormatError,
  PostPublishCleanupError,
  read,
  update
} from './history.mjs';
import {
  readRequestJsonFile,
  removeAttemptScratch,
  verifyLiveAttemptScratch,
  verifyRequestAgainstRun
} from './attempts.mjs';
import { replay } from './replay.mjs';

const NON_NEG_INT_RE = /^\d+$/;
const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MODEL_RE = /^[A-Za-z0-9._-]{1,128}$/;

const RESULT_INPUT_KEYS = new Set(['key', 'source', 'submission', 'measurements', 'interventions']);
const MEAS_INPUT_KEYS = new Set([
  'slotStartUtc',
  'slotEndUtc',
  'slotElapsedMs',
  'executionLayout',
  'totalTokens',
  'totalCost',
  'costBasis',
  'unavailableReasons',
  'reviewers'
]);
const REV_MEAS_INPUT_KEYS = new Set([
  'id',
  'receipt',
  'startUtc',
  'endUtc',
  'elapsedMs',
  'tokens',
  'cost',
  'costBasis',
  'measurementSource',
  'unavailableReasons'
]);
const REPLAY_RECEIPT_KEYS = new Set([
  'type',
  'marker',
  'caseDigest',
  'key',
  'slot',
  'workspaceDisclosure'
]);
const LIVE_RECEIPT_KEYS = new Set([
  'type',
  'vendor',
  'modelVersion',
  'effort',
  'role',
  'slot',
  'caseDigest',
  'record',
  'startUtc',
  'endUtc',
  'exitCategory',
  'outputDigest',
  'workspaceDisclosure'
]);

const FAILURE_CODES = new Set(['timeout', 'unavailable', 'invalid', 'interrupted']);
export const LIVE_SUCCESS_EXIT_CATEGORIES = new Set(['ok']);
export const LIVE_FAILURE_EXIT_CATEGORIES = new Set([
  'timeout',
  'error',
  'unavailable',
  'unapproved',
  'empty',
  'model_mismatch',
  'permission_denied',
  'interrupted',
  'invalid'
]);
export const LIVE_EXIT_CATEGORIES = new Set([
  ...LIVE_SUCCESS_EXIT_CATEGORIES,
  ...LIVE_FAILURE_EXIT_CATEGORIES
]);
const LIVE_RECORD_VALUES = new Set([
  'cross-vendor',
  'same-vendor',
  'writer unknown',
  'reviewer unknown',
  '-'
]);
const COST_BASES = new Set([
  'measured',
  'subscription',
  'equivalent_estimate',
  'incremental',
  'unknown',
  'mixed-basis'
]);
const UNAVAILABLE_REASONS = new Set(['unavailable', 'unsupported', 'mixed-basis']);
const LIVE_MEASUREMENT_SOURCES = new Set(['client_reported', 'session_timed', 'unavailable']);
const VENDOR_SET = new Set(VENDORS);
const EFFORT_SET = new Set(EFFORTS);
const LAYOUT_SET = new Set(EXECUTION_LAYOUTS);

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertPlainObject(value, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InputError(`${label} must be an object`);
  }
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new InputError(`${label} has unknown field "${key}"`);
    }
  }
}

function parseNonNegInt(raw, label) {
  if (typeof raw !== 'string' || !NON_NEG_INT_RE.test(raw)) {
    throw new InputError(`${label} must be a nonnegative integer`);
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new InputError(`${label} must be a safe nonnegative integer`);
  }
  return num;
}

function assertAsciiId(raw, label) {
  if (typeof raw !== 'string' || !ASCII_ID_RE.test(raw)) {
    throw new InputError(`${label} must be a valid ASCII ID`);
  }
  return raw;
}

export function sanitizeFailureReason(rawReason) {
  if (typeof rawReason !== 'string' || rawReason.trim().length === 0) {
    return 'invalid';
  }
  const trimmed = rawReason.trim();
  if (FAILURE_CODES.has(trimmed)) {
    return trimmed;
  }
  if (/timeout|timed\s*out|deadline|time\s*limit/i.test(trimmed)) {
    return 'timeout';
  }
  if (/interrupt|cancel|abort|sigint|sigterm|kill/i.test(trimmed)) {
    return 'interrupted';
  }
  if (/unavail|not\s*signed|sign\s*in|auth|not\s*approved|sandbox|network|offline|missing\s*client|denied/i.test(trimmed)) {
    return 'unavailable';
  }
  return 'invalid';
}

function sanitizeSubmissionForPersistence(validated) {
  const claimIds = new Set();
  for (const rev of validated.reviewers) {
    if (rev.status === 'completed') {
      for (const f of rev.findings) {
        claimIds.add(f.claimId);
      }
    }
  }
  const sortedClaims = [...claimIds].sort(compareAscii);
  const claimMap = new Map();
  for (let i = 0; i < sortedClaims.length; i += 1) {
    claimMap.set(sortedClaims[i], `c${i + 1}`);
  }

  const sanitizedReviewers = validated.reviewers.map((rev) => {
    if (rev.status === 'failed') {
      return {
        id: rev.id,
        status: 'failed',
        reason: sanitizeFailureReason(rev.reason),
        findings: []
      };
    }
    const sortedFindings = [...rev.findings].sort((a, b) => compareAscii(a.id, b.id));
    const findings = sortedFindings.map((f, idx) => {
      const base = {
        id: `f${idx + 1}`,
        claimId: claimMap.get(f.claimId),
        disposition: f.disposition
      };
      if (f.disposition === 'matched') {
        base.defectId = f.defectId;
      }
      return base;
    });
    return {
      id: rev.id,
      status: 'completed',
      findings
    };
  });

  return {
    schemaVersion: validated.schemaVersion,
    caseId: validated.caseId,
    caseVersion: validated.caseVersion,
    expectedReviewers: [...validated.expectedReviewers],
    reviewers: sanitizedReviewers
  };
}

function buildScoredResult(reference, scored) {
  const cleanControl =
    reference.defects.length === 0
      ? cleanControlRate([{ status: scored.status, team: scored.team }])
      : null;

  return {
    schemaVersion: reference.schemaVersion,
    caseId: reference.caseId,
    caseVersion: reference.caseVersion,
    status: scored.status,
    reviewers: scored.reviewers,
    team: scored.team,
    uniqueByReviewer: scored.uniqueByReviewer,
    duplicates: scored.duplicates,
    failures: scored.failures,
    pending: scored.pending,
    cleanControl
  };
}

function validateUnavailableReasonsMap(raw, label) {
  if (raw === undefined) {
    return {};
  }
  assertPlainObject(raw, label);
  const normalized = {};
  for (const key of Object.keys(raw).sort(compareAscii)) {
    if (!ASCII_ID_RE.test(key)) {
      throw new InputError(`${label} key "${key}" must be an ASCII ID`);
    }
    const val = raw[key];
    if (typeof val !== 'string' || !UNAVAILABLE_REASONS.has(val)) {
      throw new InputError(`${label}["${key}"] must be unavailable, unsupported or mixed-basis`);
    }
    normalized[key] = val;
  }
  return normalized;
}

function validateSafeNonNegIntOrNull(value, label) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new InputError(`${label} must be a safe nonnegative integer or null`);
  }
  return value;
}

function validateFiniteNonNegOrNull(value, label) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InputError(`${label} must be a finite nonnegative number or null`);
  }
  return value;
}

function normalizeAndValidateMeasurements(run, attempt, cfg, validatedSubmission, rawMeasurements) {
  assertPlainObject(rawMeasurements, 'measurements');
  assertAllowedKeys(rawMeasurements, MEAS_INPUT_KEYS, 'measurements');

  const executionLayout = rawMeasurements.executionLayout ?? run.settings.executionLayout;
  if (typeof executionLayout !== 'string' || !LAYOUT_SET.has(executionLayout)) {
    throw new InputError(`measurements.executionLayout "${String(executionLayout)}" is invalid`);
  }
  if (executionLayout !== run.settings.executionLayout) {
    throw new InputError(
      `measurements.executionLayout "${executionLayout}" does not match frozen "${run.settings.executionLayout}"`
    );
  }

  if (!Array.isArray(rawMeasurements.reviewers) || rawMeasurements.reviewers.length !== cfg.roster.length) {
    throw new InputError(
      `measurements.reviewers must contain exactly ${cfg.roster.length} entries matching the frozen roster`
    );
  }

  const rosterBySlot = new Map(cfg.roster.map((row) => [row.slot, row]));
  const subReviewerById = new Map(validatedSubmission.reviewers.map((r) => [r.id, r]));
  const seenSlots = new Set();
  const normalizedRows = [];

  for (let i = 0; i < rawMeasurements.reviewers.length; i += 1) {
    const row = rawMeasurements.reviewers[i];
    const rl = `measurements.reviewers[${i}]`;
    assertPlainObject(row, rl);
    assertAllowedKeys(row, REV_MEAS_INPUT_KEYS, rl);
    assertAsciiId(row.id, `${rl}.id`);

    const expectedRosterRow = rosterBySlot.get(row.id);
    if (!expectedRosterRow) {
      throw new InputError(`${rl}.id "${row.id}" does not match any frozen roster slot`);
    }
    if (seenSlots.has(row.id)) {
      throw new InputError(`Duplicate measurement row for reviewer "${row.id}"`);
    }
    seenSlots.add(row.id);

    const subReviewer = subReviewerById.get(row.id);
    const receipt = row.receipt;
    assertPlainObject(receipt, `${rl}.receipt`);

    let normalizedReceipt;
    if (run.source === 'replay') {
      assertAllowedKeys(receipt, REPLAY_RECEIPT_KEYS, `${rl}.receipt`);
      if (receipt.type !== 'replay') {
        throw new InputError(`${rl}.receipt.type must be "replay" in replay mode`);
      }
      if (receipt.marker !== 'replay-stand-in') {
        throw new InputError(`${rl}.receipt.marker must be "replay-stand-in"`);
      }
      if (receipt.caseDigest !== attempt.caseDigest) {
        throw new InputError(`${rl}.receipt.caseDigest does not match frozen attempt`);
      }
      if (receipt.key !== attempt.key) {
        throw new InputError(`${rl}.receipt.key does not match active attempt key`);
      }
      if (receipt.slot !== expectedRosterRow.slot) {
        throw new InputError(`${rl}.receipt.slot does not match frozen slot`);
      }
      if (receipt.workspaceDisclosure !== WORKSPACE_DISCLOSURE) {
        throw new InputError(`${rl}.receipt.workspaceDisclosure must match pinned read-limit disclosure`);
      }
      normalizedReceipt = {
        type: 'replay',
        marker: 'replay-stand-in',
        caseDigest: receipt.caseDigest,
        key: receipt.key,
        slot: receipt.slot,
        workspaceDisclosure: WORKSPACE_DISCLOSURE
      };
    } else {
      assertAllowedKeys(receipt, LIVE_RECEIPT_KEYS, `${rl}.receipt`);
      if (receipt.type !== 'live') {
        throw new InputError(`${rl}.receipt.type must be "live" in live mode`);
      }
      if (!VENDOR_SET.has(receipt.vendor) || receipt.vendor !== expectedRosterRow.vendor) {
        throw new InputError(`${rl}.receipt.vendor does not match frozen configuration`);
      }
      if (
        typeof receipt.modelVersion !== 'string' ||
        !MODEL_RE.test(receipt.modelVersion) ||
        receipt.modelVersion !== expectedRosterRow.modelVersion
      ) {
        throw new InputError(`${rl}.receipt.modelVersion does not match frozen configuration`);
      }
      if (!EFFORT_SET.has(receipt.effort) || receipt.effort !== expectedRosterRow.effort) {
        throw new InputError(`${rl}.receipt.effort does not match frozen configuration`);
      }
      if (receipt.vendor === 'antigravity') {
        const expectedSuffix = `-${receipt.effort}`;
        if (
          !receipt.modelVersion.endsWith(expectedSuffix) ||
          receipt.modelVersion.slice(0, receipt.modelVersion.length - expectedSuffix.length) !==
            expectedRosterRow.baseModel
        ) {
          throw new InputError(
            `${rl}.receipt.modelVersion "${receipt.modelVersion}" does not match expected effort suffix "${expectedSuffix}"`
          );
        }
      }
      if (receipt.role !== expectedRosterRow.role) {
        throw new InputError(`${rl}.receipt.role does not match frozen configuration`);
      }
      if (receipt.slot !== expectedRosterRow.slot) {
        throw new InputError(`${rl}.receipt.slot does not match frozen configuration`);
      }
      if (receipt.caseDigest !== attempt.caseDigest) {
        throw new InputError(`${rl}.receipt.caseDigest does not match frozen attempt`);
      }
      if (typeof receipt.record !== 'string' || !LIVE_RECORD_VALUES.has(receipt.record)) {
        throw new InputError(`${rl}.receipt.record is invalid`);
      }
      if (typeof receipt.startUtc !== 'string' || !ISO_UTC_RE.test(receipt.startUtc)) {
        throw new InputError(`${rl}.receipt.startUtc must be UTC ISO-8601`);
      }
      if (typeof receipt.endUtc !== 'string' || !ISO_UTC_RE.test(receipt.endUtc)) {
        throw new InputError(`${rl}.receipt.endUtc must be UTC ISO-8601`);
      }
      if (Date.parse(receipt.endUtc) < Date.parse(receipt.startUtc)) {
        throw new InputError(`${rl}.receipt.endUtc cannot precede startUtc`);
      }
      if (typeof receipt.exitCategory !== 'string' || !LIVE_EXIT_CATEGORIES.has(receipt.exitCategory)) {
        throw new InputError(`${rl}.receipt.exitCategory "${String(receipt.exitCategory)}" is not an allowed exit category`);
      }
      if (subReviewer.status === 'completed') {
        if (!LIVE_SUCCESS_EXIT_CATEGORIES.has(receipt.exitCategory)) {
          throw new InputError(
            `${rl}.receipt.exitCategory "${receipt.exitCategory}" is inconsistent with completed reviewer "${row.id}" (expected "ok")`
          );
        }
        if (typeof receipt.outputDigest !== 'string' || !SHA256_RE.test(receipt.outputDigest)) {
          throw new InputError(`${rl}.receipt.outputDigest is required for a completed live reviewer`);
        }
      } else {
        if (!LIVE_FAILURE_EXIT_CATEGORIES.has(receipt.exitCategory)) {
          throw new InputError(
            `${rl}.receipt.exitCategory "${receipt.exitCategory}" is inconsistent with failed reviewer "${row.id}"`
          );
        }
        if (
          receipt.outputDigest !== null &&
          (typeof receipt.outputDigest !== 'string' || !SHA256_RE.test(receipt.outputDigest))
        ) {
          throw new InputError(`${rl}.receipt.outputDigest must be a SHA-256 hex digest or null`);
        }
      }
      if (receipt.workspaceDisclosure !== WORKSPACE_DISCLOSURE) {
        throw new InputError(`${rl}.receipt.workspaceDisclosure must match pinned read-limit disclosure`);
      }

      normalizedReceipt = {
        type: 'live',
        vendor: receipt.vendor,
        modelVersion: receipt.modelVersion,
        effort: receipt.effort,
        role: receipt.role,
        slot: receipt.slot,
        caseDigest: receipt.caseDigest,
        record: receipt.record,
        startUtc: receipt.startUtc,
        endUtc: receipt.endUtc,
        exitCategory: receipt.exitCategory,
        outputDigest: receipt.outputDigest,
        workspaceDisclosure: WORKSPACE_DISCLOSURE
      };
    }

    const rowUnavailable = validateUnavailableReasonsMap(
      row.unavailableReasons,
      `${rl}.unavailableReasons`
    );

    let startUtc = null;
    let endUtc = null;
    let elapsedMs = null;
    let tokens = null;
    let cost = null;
    let costBasis = null;
    let measurementSource;

    if (run.source === 'replay') {
      if (row.measurementSource !== 'replay') {
        throw new InputError(`${rl}.measurementSource must be "replay" in replay mode`);
      }
      if (
        row.startUtc !== null ||
        row.endUtc !== null ||
        row.elapsedMs !== null ||
        row.tokens !== null ||
        row.cost !== null
      ) {
        throw new InputError('Replay measurements must keep timestamps, elapsedMs, tokens and cost null');
      }
      measurementSource = 'replay';
      if (!rowUnavailable.elapsedMs) rowUnavailable.elapsedMs = 'unavailable';
      if (!rowUnavailable.tokens) rowUnavailable.tokens = 'unavailable';
      if (!rowUnavailable.cost) rowUnavailable.cost = 'unavailable';
    } else {
      if (
        typeof row.measurementSource !== 'string' ||
        !LIVE_MEASUREMENT_SOURCES.has(row.measurementSource)
      ) {
        throw new InputError(`${rl}.measurementSource is invalid for live mode`);
      }
      measurementSource = row.measurementSource;

      startUtc = row.startUtc ?? normalizedReceipt.startUtc;
      endUtc = row.endUtc ?? normalizedReceipt.endUtc;
      if (typeof startUtc !== 'string' || !ISO_UTC_RE.test(startUtc)) {
        throw new InputError(`${rl}.startUtc must be UTC ISO-8601`);
      }
      if (typeof endUtc !== 'string' || !ISO_UTC_RE.test(endUtc)) {
        throw new InputError(`${rl}.endUtc must be UTC ISO-8601`);
      }
      if (startUtc !== normalizedReceipt.startUtc || endUtc !== normalizedReceipt.endUtc) {
        throw new InputError(`${rl} timestamps must match receipt startUtc and endUtc`);
      }
      const computedElapsed = Date.parse(endUtc) - Date.parse(startUtc);
      if (computedElapsed < 0) {
        throw new InputError(`${rl}.endUtc cannot precede startUtc`);
      }
      elapsedMs =
        row.elapsedMs === undefined
          ? computedElapsed
          : validateFiniteNonNegOrNull(row.elapsedMs, `${rl}.elapsedMs`);
      if (elapsedMs === null) {
        if (!rowUnavailable.elapsedMs) rowUnavailable.elapsedMs = 'unavailable';
      } else {
        if (elapsedMs !== computedElapsed) {
          throw new InputError(
            `${rl}.elapsedMs (${elapsedMs}) must equal endUtc - startUtc (${computedElapsed})`
          );
        }
        if (Object.hasOwn(rowUnavailable, 'elapsedMs')) {
          throw new InputError(`${rl}.unavailableReasons.elapsedMs cannot be set when elapsedMs is present`);
        }
      }

      tokens =
        run.schemaVersion === 2
          ? validateSafeNonNegIntOrNull(row.tokens, `${rl}.tokens`)
          : validateFiniteNonNegOrNull(row.tokens, `${rl}.tokens`);
      if (tokens === null) {
        if (!rowUnavailable.tokens) rowUnavailable.tokens = 'unavailable';
      } else if (Object.hasOwn(rowUnavailable, 'tokens')) {
        throw new InputError(`${rl}.unavailableReasons.tokens cannot be set when tokens is present`);
      }

      cost = validateFiniteNonNegOrNull(row.cost, `${rl}.cost`);
      costBasis = row.costBasis ?? null;
      if (costBasis !== null && !COST_BASES.has(costBasis)) {
        throw new InputError(`${rl}.costBasis "${String(costBasis)}" is invalid`);
      }
      if (cost !== null && (costBasis === null || costBasis === 'unknown' || costBasis === 'mixed-basis')) {
        throw new InputError(`${rl}.costBasis must name a concrete basis when cost is provided`);
      }
      if (cost === null) {
        if (!rowUnavailable.cost) rowUnavailable.cost = 'unavailable';
      } else if (Object.hasOwn(rowUnavailable, 'cost')) {
        throw new InputError(`${rl}.unavailableReasons.cost cannot be set when cost is present`);
      }

      if (measurementSource === 'unavailable' && (tokens !== null || cost !== null)) {
        throw new InputError(`${rl}.measurementSource "unavailable" requires null tokens and cost`);
      }
    }

    normalizedRows.push({
      id: row.id,
      receipt: normalizedReceipt,
      startUtc,
      endUtc,
      elapsedMs,
      tokens,
      cost,
      costBasis,
      measurementSource,
      unavailableReasons: rowUnavailable
    });
  }

  // Order reviewer rows to match frozen roster order.
  const rowById = new Map(normalizedRows.map((r) => [r.id, r]));
  const orderedRows = cfg.roster.map((r) => rowById.get(r.slot));

  // Enforce non-overlapping timestamps under sequential execution layout on live runs.
  if (run.source === 'live' && executionLayout === 'sequential' && orderedRows.length > 1) {
    const byStart = [...orderedRows]
      .filter((r) => r.startUtc !== null && r.endUtc !== null)
      .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc));
    for (let i = 1; i < byStart.length; i += 1) {
      if (Date.parse(byStart[i].startUtc) < Date.parse(byStart[i - 1].endUtc)) {
        throw new InputError(
          `Reviewer timestamps overlap between "${byStart[i - 1].id}" and "${byStart[i].id}" under sequential executionLayout`
        );
      }
    }
  }

  const slotUnavailable = {};
  let slotStartUtc = null;
  let slotEndUtc = null;
  let slotElapsedMs = null;

  if (run.source === 'replay') {
    slotUnavailable.slotElapsedMs = 'unavailable';
  } else {
    const starts = orderedRows.map((r) => r.startUtc).filter((s) => s !== null).sort(compareAscii);
    const ends = orderedRows.map((r) => r.endUtc).filter((s) => s !== null).sort(compareAscii);
    if (starts.length === orderedRows.length && ends.length === orderedRows.length) {
      slotStartUtc = starts[0];
      slotEndUtc = ends[ends.length - 1];
      const computedSlotElapsed = Date.parse(slotEndUtc) - Date.parse(slotStartUtc);
      if (computedSlotElapsed < 0) {
        throw new InputError('Slot end timestamp precedes slot start timestamp');
      }
      slotElapsedMs = computedSlotElapsed;
    } else {
      slotUnavailable.slotElapsedMs = 'unavailable';
    }
  }

  // Tokens: sum only when every reviewer row has known tokens (safe nonnegative integer sum for v2).
  let totalTokens = null;
  const allTokensKnown = orderedRows.every((r) => r.tokens !== null);
  if (allTokensKnown) {
    if (run.schemaVersion === 2) {
      let sumBig = 0n;
      for (const r of orderedRows) {
        sumBig += BigInt(r.tokens);
      }
      if (sumBig > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new InputError('measurements.totalTokens exceeds MAX_SAFE_INTEGER');
      }
      totalTokens = Number(sumBig);
    } else {
      totalTokens = orderedRows.reduce((acc, r) => acc + r.tokens, 0);
    }
  } else {
    const missingReasons = new Set(
      orderedRows.filter((r) => r.tokens === null).map((r) => r.unavailableReasons.tokens ?? 'unavailable')
    );
    slotUnavailable.totalTokens = missingReasons.size === 1 ? [...missingReasons][0] : 'unavailable';
  }

  // Cost: sum only when every reviewer row has known cost on the exact same concrete basis.
  let totalCost = null;
  let costBasis = null;
  const nonNullBases = new Set(
    orderedRows.map((r) => r.costBasis).filter((b) => b !== null && b !== 'unknown')
  );
  const allCostsKnown = orderedRows.every((r) => r.cost !== null);
  if (nonNullBases.size > 1) {
    totalCost = null;
    costBasis = 'mixed-basis';
    slotUnavailable.totalCost = 'mixed-basis';
  } else if (allCostsKnown && nonNullBases.size === 1) {
    costBasis = [...nonNullBases][0];
    totalCost = orderedRows.reduce((acc, r) => acc + r.cost, 0);
  } else {
    totalCost = null;
    costBasis = nonNullBases.size === 1 ? [...nonNullBases][0] : null;
    const missingReasons = new Set(
      orderedRows.filter((r) => r.cost === null).map((r) => r.unavailableReasons.cost ?? 'unavailable')
    );
    slotUnavailable.totalCost = missingReasons.size === 1 ? [...missingReasons][0] : 'unavailable';
  }

  // Reject inconsistent caller-supplied top-level aggregates instead of silently overwriting them.
  if (Object.hasOwn(rawMeasurements, 'slotStartUtc') && rawMeasurements.slotStartUtc !== slotStartUtc) {
    throw new InputError(
      `measurements.slotStartUtc "${String(rawMeasurements.slotStartUtc)}" does not match derived "${String(slotStartUtc)}"`
    );
  }
  if (Object.hasOwn(rawMeasurements, 'slotEndUtc') && rawMeasurements.slotEndUtc !== slotEndUtc) {
    throw new InputError(
      `measurements.slotEndUtc "${String(rawMeasurements.slotEndUtc)}" does not match derived "${String(slotEndUtc)}"`
    );
  }
  if (Object.hasOwn(rawMeasurements, 'slotElapsedMs') && rawMeasurements.slotElapsedMs !== slotElapsedMs) {
    throw new InputError(
      `measurements.slotElapsedMs "${String(rawMeasurements.slotElapsedMs)}" does not match derived "${String(slotElapsedMs)}"`
    );
  }
  if (Object.hasOwn(rawMeasurements, 'totalTokens') && rawMeasurements.totalTokens !== totalTokens) {
    throw new InputError(
      `measurements.totalTokens "${String(rawMeasurements.totalTokens)}" does not match derived "${String(totalTokens)}"`
    );
  }
  if (Object.hasOwn(rawMeasurements, 'totalCost')) {
    const rawC = rawMeasurements.totalCost;
    const mismatch =
      (rawC === null) !== (totalCost === null) ||
      (typeof rawC === 'number' && typeof totalCost === 'number' && Math.abs(rawC - totalCost) > 1e-12) ||
      (rawC !== null && typeof rawC !== 'number');
    if (mismatch) {
      throw new InputError(
        `measurements.totalCost "${String(rawC)}" does not match derived "${String(totalCost)}"`
      );
    }
  }
  if (Object.hasOwn(rawMeasurements, 'costBasis') && rawMeasurements.costBasis !== costBasis) {
    throw new InputError(
      `measurements.costBasis "${String(rawMeasurements.costBasis)}" does not match derived "${String(costBasis)}"`
    );
  }
  if (Object.hasOwn(rawMeasurements, 'unavailableReasons')) {
    const rawUnavail = validateUnavailableReasonsMap(
      rawMeasurements.unavailableReasons,
      'measurements.unavailableReasons'
    );
    if (slotElapsedMs !== null && Object.hasOwn(rawUnavail, 'slotElapsedMs')) {
      throw new InputError('measurements.unavailableReasons.slotElapsedMs cannot be set when slotElapsedMs is present');
    }
    if (totalTokens !== null && Object.hasOwn(rawUnavail, 'totalTokens')) {
      throw new InputError('measurements.unavailableReasons.totalTokens cannot be set when totalTokens is present');
    }
    if (totalCost !== null && Object.hasOwn(rawUnavail, 'totalCost')) {
      throw new InputError('measurements.unavailableReasons.totalCost cannot be set when totalCost is present');
    }
  }

  return {
    slotStartUtc,
    slotEndUtc,
    slotElapsedMs,
    executionLayout,
    totalTokens,
    totalCost,
    costBasis,
    unavailableReasons: slotUnavailable,
    reviewers: orderedRows
  };
}

export function finish(run, key, caseData, rawResult, options = {}) {
  if (
    typeof run !== 'object' ||
    run === null ||
    Array.isArray(run) ||
    !Array.isArray(run.attempts) ||
    !Array.isArray(run.configurations)
  ) {
    throw new InputError('Invalid run object');
  }
  assertAsciiId(key, 'key');

  const attemptIndex = run.attempts.findIndex((a) => a.key === key);
  if (attemptIndex === -1) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }
  const attempt = run.attempts[attemptIndex];
  if (attempt.state !== 'active') {
    throw new ConflictError(
      `Attempt "${key}" is in state "${attempt.state}" and cannot accept a submission`
    );
  }

  if (
    typeof caseData !== 'object' ||
    caseData === null ||
    caseData.caseId !== attempt.caseId ||
    caseData.caseVersion !== attempt.caseVersion ||
    caseData.digest !== attempt.caseDigest ||
    caseData.reviewDigest !== attempt.reviewDigest ||
    !caseData.reference
  ) {
    throw new InputError('Case data does not match the frozen attempt metadata and digests');
  }

  assertPlainObject(rawResult, 'result');
  assertAllowedKeys(rawResult, RESULT_INPUT_KEYS, 'result');
  if (rawResult.key !== key) {
    throw new InputError(`Result key "${String(rawResult.key)}" does not match active key "${key}"`);
  }
  if (rawResult.source !== run.source) {
    throw new InputError(
      `Result source "${String(rawResult.source)}" does not match immutable run source "${run.source}"`
    );
  }

  const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
  if (!cfg) {
    throw new InputError(`Configuration "${attempt.configurationId}" not found in run "${run.id}"`);
  }

  // 1. Validate raw submission with 1A validateInput before sanitizing.
  const validatedRaw = validateInput(caseData.reference, rawResult.submission);
  const expectedSlots = cfg.roster.map((r) => r.slot);
  const expectedSlotSet = new Set(expectedSlots);
  if (
    validatedRaw.expectedReviewers.length !== expectedSlots.length ||
    !validatedRaw.expectedReviewers.every((id) => expectedSlotSet.has(id))
  ) {
    throw new InputError(
      `Submission expectedReviewers [${validatedRaw.expectedReviewers.join(', ')}] does not match frozen roster [${expectedSlots.join(', ')}]`
    );
  }

  // 2. Sanitize failure reasons and free-text finding/claim IDs, then revalidate with 1A validateInput.
  const sanitizedSubmission = sanitizeSubmissionForPersistence(validatedRaw);
  const validatedSanitized = validateInput(caseData.reference, sanitizedSubmission);

  // 3. Validate and normalize measurements and receipts.
  const measurements = normalizeAndValidateMeasurements(
    run,
    attempt,
    cfg,
    validatedSanitized,
    rawResult.measurements
  );

  // 4. Validate interventions.
  const interventions = rawResult.interventions ?? null;
  if (interventions !== null) {
    if (typeof interventions !== 'number' || !Number.isInteger(interventions) || interventions < 0) {
      throw new InputError('interventions must be a nonnegative integer or null');
    }
  }
  if (run.source === 'replay' && interventions !== null) {
    throw new InputError('Replay interventions must be null');
  }

  // 5. Double-score the exact same validated inputs and verify byte-identical digests.
  const firstScoreFn = options.firstScoreFn ?? scoreTeam;
  const secondScoreFn = options.secondScoreFn ?? scoreTeam;
  const scored1 = firstScoreFn(caseData.reference, validatedSanitized.reviewers);
  const scored2 = secondScoreFn(caseData.reference, validatedSanitized.reviewers);

  const resultObj1 = buildScoredResult(caseData.reference, scored1);
  const resultObj2 = buildScoredResult(caseData.reference, scored2);

  const firstDigest = sha256Hex(serializeScoreJson(resultObj1, 0));
  const secondDigest = sha256Hex(serializeScoreJson(resultObj2, 0));
  const equal = firstDigest === secondDigest;

  if (!equal) {
    throw new ConflictError(
      `Non-deterministic rescoring detected for "${key}": first digest "${firstDigest}" !== second digest "${secondDigest}"`
    );
  }

  const nowUtc = options.nowUtc ?? new Date().toISOString();
  if (typeof nowUtc !== 'string' || !ISO_UTC_RE.test(nowUtc)) {
    throw new InputError('nowUtc must be a UTC ISO-8601 timestamp');
  }

  const cloned = structuredClone(run);
  cloned.attempts[attemptIndex] = {
    ...cloned.attempts[attemptIndex],
    state: resultObj1.status,
    finishedAt: nowUtc,
    result: resultObj1,
    measurements,
    interventions,
    scoreDigests: {
      first: firstDigest,
      second: secondDigest,
      equal: true
    }
  };

  return cloned;
}

function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function main(argv) {
  if (!Array.isArray(argv) || argv.length !== 6) {
    throw new InputError('Usage: submit.mjs PROJECT RUN REV KEY REQUEST RESULT');
  }

  const project = argv[0];
  const runId = assertAsciiId(argv[1], 'RUN');
  const expectedRevision = parseNonNegInt(argv[2], 'REV');
  const key = assertAsciiId(argv[3], 'KEY');
  const requestPath = argv[4];
  const resultArg = argv[5];

  const request = readRequestJsonFile(requestPath, 'REQUEST');
  if (request.project !== project) {
    throw new InputError(
      `Request project "${String(request.project)}" does not match CLI project "${project}"`
    );
  }

  const currentProj = read(project);
  if (currentProj.revision !== expectedRevision) {
    throw new ConflictError(
      `Stale revision for project "${project}": expected ${expectedRevision}, found ${currentProj.revision}`
    );
  }
  const currentRun = currentProj.runs.find((r) => r.id === runId);
  if (!currentRun) {
    throw new InputError(`Run "${runId}" not found in project "${project}"`);
  }

  const cases = loadRequestCases(request);
  const { casesById } = verifyRequestAgainstRun(currentRun, request, cases);

  const currentAttempt = currentRun.attempts.find((a) => a.key === key);
  if (!currentAttempt) {
    throw new InputError(`Attempt "${key}" not found in run "${runId}"`);
  }
  if (currentAttempt.state !== 'active') {
    throw new ConflictError(
      `Attempt "${key}" is in state "${currentAttempt.state}" and cannot accept a submission`
    );
  }
  if (!currentAttempt.nonce) {
    throw new ConflictError(`Active attempt "${key}" is missing its nonce`);
  }
  const caseData = casesById.get(currentAttempt.caseId);
  if (!caseData) {
    throw new InputError(`Case "${currentAttempt.caseId}" not found in loaded request cases`);
  }

  let resultPayload;
  if (currentRun.source === 'replay') {
    if (resultArg !== 'REPLAY') {
      throw new InputError(
        'Replay runs require the literal REPLAY argument instead of a result file path'
      );
    }
    resultPayload = replay(currentRun, key, caseData);
  } else {
    if (resultArg === 'REPLAY') {
      throw new InputError(
        'Live runs cannot accept REPLAY; supply an absolute path to an observed live result JSON file'
      );
    }
    resultPayload = readRequestJsonFile(resultArg, 'RESULT');
    const validatedRun = finish(currentRun, key, caseData, resultPayload);
    const validatedAttempt = validatedRun.attempts.find((a) => a.key === key);
    const statusBySlot = new Map(
      resultPayload.submission.reviewers.map((r) => [r.id, r.status])
    );
    const expectedOutputs = validatedAttempt.measurements.reviewers.map((m) => ({
      slot: m.id,
      status: statusBySlot.get(m.id),
      outputDigest: m.receipt.outputDigest,
      startUtc: m.startUtc
    }));
    verifyLiveAttemptScratch(project, currentRun, key, expectedOutputs, {
      revision: currentProj.revision,
      caseData
    });
  }

  let finishedAttempt = null;
  let remainingQueued = 0;
  let updated = null;
  let cleanupError = null;
  try {
    updated = update(project, expectedRevision, (proj) => {
      const idx = proj.runs.findIndex((r) => r.id === runId);
      if (idx === -1) {
        throw new InputError(`Run "${runId}" not found in project "${project}"`);
      }
      const nextRun = finish(proj.runs[idx], key, caseData, resultPayload);
      finishedAttempt = nextRun.attempts.find((a) => a.key === key);
      remainingQueued = nextRun.attempts.filter((a) => a.state === 'queued').length;
      const nextRuns = [...proj.runs];
      nextRuns[idx] = nextRun;
      return { ...proj, runs: nextRuns };
    });
  } catch (error) {
    if (error instanceof PostPublishCleanupError) {
      updated = error.published;
      const pubRun = updated.runs.find((r) => r.id === runId);
      finishedAttempt = pubRun?.attempts.find((a) => a.key === key) ?? null;
      remainingQueued = pubRun ? pubRun.attempts.filter((a) => a.state === 'queued').length : 0;
      cleanupError = error;
    } else {
      throw error;
    }
  }

  let scratchRemoved = false;
  let scratchError = null;
  if (finishedAttempt && finishedAttempt.nonce) {
    try {
      scratchRemoved = removeAttemptScratch(
        project,
        runId,
        key,
        finishedAttempt.nonce,
        currentRun.source
      );
    } catch (error) {
      scratchError = error;
    }
  }

  emitJson({
    schemaVersion: 1,
    action: 'submit',
    project: updated.project,
    runId,
    previousRevision: expectedRevision,
    revision: updated.revision,
    key,
    nonce: finishedAttempt?.nonce ?? null,
    source: currentRun.source,
    state: finishedAttempt?.state ?? null,
    status: finishedAttempt?.result?.status ?? null,
    scoreDigests: finishedAttempt?.scoreDigests ?? null,
    scratchRemoved,
    remainingQueued
  });

  if (scratchError) {
    throw scratchError;
  }
  if (cleanupError) {
    throw cleanupError;
  }
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof BlockedError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    } else if (error instanceof PostPublishCleanupError) {
      process.stderr.write(`Post-publication cleanup warning: ${error.message}\n`);
      process.exitCode = 1;
    } else if (
      error instanceof InputError ||
      error instanceof ConflictError ||
      error instanceof IncompatibleFormatError
    ) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(
        `Runtime error: ${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 2;
    }
  }
}
