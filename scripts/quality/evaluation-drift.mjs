#!/usr/bin/env node
/**
 * Stage 16B offline paired evaluation drift monitor (Node.js 18.18+ built-ins only).
 *
 * Usage (CLI):
 *   node scripts/quality/evaluation-drift.mjs < drift-input.json
 *   (No CLI arguments are accepted; the CLI provides no capability to create a new baseline.)
 *
 * Stdin format (strict RFC 8259 UTF-8 JSON, no BOM, no duplicate keys, max 16 MiB, version 1):
 *   Form 1 - Explicit upstream withheld receipt refusal (no case data requested or consumed):
 *   {
 *     "version": 1,
 *     "status": "withheld",
 *     "receiptDigest": "<nonzero-64-hex-sha256>"
 *   }
 *
 *   Form 2 - Paired baseline/candidate drift evaluation on pool 16B:
 *   {
 *     "version": 1,
 *     "sealInput": { ... full Stage 16A custodian input covering all pools ... },
 *     "manifestDigest": "<nonzero-64-hex-sha256>",
 *     "baselineDigest": "<nonzero-64-hex-sha256>",
 *     "baseline": [
 *       {
 *         "id": "<caseId>",
 *         "checkDigest": "<sha256-of-exact-raw-check>",
 *         "repeat": 1 | 2,
 *         "budget": 10,
 *         "steps": 10 | null | "unknown",
 *         "alert": true | false
 *       }
 *     ],
 *     "candidate": [ ... same row schema ... ]
 *   }
 *
 * External custodian pinning assumption:
 *   An independent trusted custodian holds the immutable manifestDigest and baselineDigest
 *   outside this tool. The monitor verifies sealInput via Stage 16A evaluateSeal once and checks
 *   exact digest bindings, but cannot independently authenticate the external custodian.
 *
 * Released preflight note:
 *   None of the five released mstack-benchmark preflight.mjs modes (review, acceptance, profile,
 *   lesson, preference) fit a paired detection/effort drift monitor against an immutable baseline,
 *   so preflight is not applied here.
 *
 * Exit codes:
 *   0 - Measured (all 16A seal, binding, identity, clean-control, stability, and <=10% effort checks passed)
 *   1 - Withheld (well-formed input; explicit upstream refusal or one or more gate failures with IDs/reasons)
 *   2 - Malformed JSON, duplicate keys, schema violation, invalid UTF-8, or CLI arguments (empty stdout)
 *
 * Exports:
 *   DRIFT_VERSION, DRIFT_POLICY_ID, DRIFT_POOL, REQUIRED_REPEATS, EFFORT_DEVIATION_THRESHOLD,
 *   InvalidDriftInputError, baselineDigest, evaluateDrift, evaluateDriftJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError,
  canonicalJson,
  evaluateSeal,
  parseStrictJson,
  sha256Hex
} from './evaluation-seal.mjs';

export const DRIFT_VERSION = 1;
export const DRIFT_POLICY_ID = 'evaluation-drift-16b-v1';
export const DRIFT_POOL = '16B';
export const REQUIRED_REPEATS = Object.freeze([1, 2]);
export const EFFORT_DEVIATION_THRESHOLD = 0.1;

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_ARRAY_LEN = 10_000;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const POS_INT_LITERAL_RE = /^[1-9]\d*$/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Capture the exact private JsonNumber class produced by 16A parseStrictJson without modifying 16A.
const JsonNumberCtor = parseStrictJson('1').constructor;

const WITHHELD_KEYS = Object.freeze(['version', 'status', 'receiptDigest']);
const EVAL_KEYS = Object.freeze([
  'version',
  'sealInput',
  'manifestDigest',
  'baselineDigest',
  'baseline',
  'candidate'
]);
const ROW_KEYS = Object.freeze(['id', 'checkDigest', 'repeat', 'budget', 'steps', 'alert']);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export class InvalidDriftInputError extends Error {
  constructor(message = 'Invalid evaluation drift input.') {
    super(message);
    this.name = 'InvalidDriftInputError';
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
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) return false;
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
  }
  return true;
}

function assertSafeId(val, fieldLabel) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) {
    throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid identifier for ${fieldLabel}.`);
  }
  return val;
}

function assertNonZeroSha256(val, fieldLabel) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) {
    throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid SHA-256 digest for ${fieldLabel}.`);
  }
  return val;
}

function assertLiteralOne(val) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1') {
      throw new InvalidDriftInputError('Invalid evaluation drift input: unsupported version.');
    }
    return 1;
  }
  if (typeof val !== 'number' || val !== 1) {
    throw new InvalidDriftInputError('Invalid evaluation drift input: unsupported version.');
  }
  return 1;
}

function assertRepeat(val, fieldLabel) {
  if (val instanceof JsonNumberCtor) {
    if (val.raw !== '1' && val.raw !== '2') {
      throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid repeat for ${fieldLabel}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || (val !== 1 && val !== 2)) {
    throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid repeat for ${fieldLabel}.`);
  }
  return val;
}

function assertPositiveSafeInt(val, fieldLabel) {
  if (val instanceof JsonNumberCtor) {
    if (!POS_INT_LITERAL_RE.test(val.raw) || !Number.isSafeInteger(val.value) || val.value < 1) {
      throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid positive integer for ${fieldLabel}.`);
    }
    return val.value;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
    throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid positive integer for ${fieldLabel}.`);
  }
  return val;
}

function parseRowSteps(val, fieldLabel, allowUnknown) {
  if (allowUnknown && (val === null || val === 'unknown')) {
    return val;
  }
  return assertPositiveSafeInt(val, fieldLabel);
}

function assertBoolean(val, fieldLabel) {
  if (typeof val !== 'boolean') {
    throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid boolean for ${fieldLabel}.`);
  }
  return val;
}

function assertBoundedArray(val, fieldLabel) {
  if (!Array.isArray(val) || val.length > MAX_ARRAY_LEN) {
    throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid array for ${fieldLabel}.`);
  }
  return val;
}

function parseRows(rawRows, armLabel, allowUnknownSteps) {
  const arr = assertBoundedArray(rawRows, armLabel);
  return arr.map((row) => {
    if (!hasExactKeys(row, ROW_KEYS)) {
      throw new InvalidDriftInputError(`Invalid evaluation drift input: invalid row schema in ${armLabel}.`);
    }
    const id = assertSafeId(row.id, `${armLabel}.id`);
    const checkDigest = assertNonZeroSha256(row.checkDigest, `${armLabel}.checkDigest`);
    const repeat = assertRepeat(row.repeat, `${armLabel}.repeat`);
    const budget = assertPositiveSafeInt(row.budget, `${armLabel}.budget`);
    const steps = parseRowSteps(row.steps, `${armLabel}.steps`, allowUnknownSteps);
    const alert = assertBoolean(row.alert, `${armLabel}.alert`);
    return { id, checkDigest, repeat, budget, steps, alert };
  });
}

function sortCanonicalRows(rows) {
  return rows
    .map((r) => ({
      alert: r.alert,
      budget: r.budget,
      checkDigest: r.checkDigest,
      id: r.id,
      repeat: r.repeat,
      steps: r.steps
    }))
    .sort((a, b) => compareAscii(canonicalJson(a), canonicalJson(b)));
}

function hashBaselineRows(canonicalRows) {
  return sha256Hex(
    canonicalJson({
      domain: `${DRIFT_POLICY_ID}:baseline`,
      version: DRIFT_VERSION,
      rows: canonicalRows
    })
  );
}

function addIssue(issueMap, issue) {
  const key = canonicalJson(issue);
  if (!issueMap.has(key)) {
    issueMap.set(key, issue);
  }
}

function toSafeIntOrString(bigVal) {
  const abs = bigVal < 0n ? -bigVal : bigVal;
  return abs <= MAX_SAFE_BIGINT ? Number(bigVal) : bigVal.toString();
}

function pairKey(caseId, repeat) {
  return `${caseId}\0${repeat}`;
}

export function baselineDigest(rows) {
  const parsed = parseRows(rows, 'baseline', false);
  for (const row of parsed) {
    if (row.steps > row.budget) {
      throw new InvalidDriftInputError('Invalid evaluation drift input: baseline row steps exceed budget.');
    }
  }
  return hashBaselineRows(sortCanonicalRows(parsed));
}

export function evaluateDrift(rawInput) {
  if (!isPlainObject(rawInput)) {
    throw new InvalidDriftInputError('Invalid evaluation drift input: root must be a JSON object.');
  }

  // Form 1: Explicit withheld upstream receipt refusal (no case data requested or consumed).
  if (hasExactKeys(rawInput, WITHHELD_KEYS)) {
    const version = assertLiteralOne(rawInput.version);
    if (rawInput.status !== 'withheld') {
      throw new InvalidDriftInputError('Invalid evaluation drift input: unsupported withheld status.');
    }
    const receiptDigest = assertNonZeroSha256(rawInput.receiptDigest, 'receiptDigest');
    return {
      version,
      policy: DRIFT_POLICY_ID,
      status: 'withheld',
      passed: false,
      adoptionAuthorized: false,
      receiptDigest,
      reason: 'upstream_seal_withheld',
      issues: [{ code: 'upstream_seal_withheld', receiptDigest }]
    };
  }

  // Form 2: Paired baseline/candidate drift evaluation.
  if (!hasExactKeys(rawInput, EVAL_KEYS)) {
    throw new InvalidDriftInputError('Invalid evaluation drift input: invalid top-level schema.');
  }

  const version = assertLiteralOne(rawInput.version);
  if (!isPlainObject(rawInput.sealInput)) {
    throw new InvalidDriftInputError('Invalid evaluation drift input: sealInput must be an object.');
  }
  const expectedManifestDigest = assertNonZeroSha256(rawInput.manifestDigest, 'manifestDigest');
  const expectedBaselineDigest = assertNonZeroSha256(rawInput.baselineDigest, 'baselineDigest');
  const baselineRows = parseRows(rawInput.baseline, 'baseline', true);
  const candidateRows = parseRows(rawInput.candidate, 'candidate', true);

  let sealReceipt;
  try {
    sealReceipt = evaluateSeal(rawInput.sealInput);
  } catch (err) {
    if (err instanceof InvalidSealInputError) {
      throw new InvalidDriftInputError('Invalid evaluation drift input: invalid sealInput.');
    }
    throw err;
  }

  const canonicalBaseline = sortCanonicalRows(baselineRows);
  const canonicalCandidate = sortCanonicalRows(candidateRows);
  const baselineValidForPin = baselineRows.every(
    (r) => typeof r.steps === 'number' && r.steps <= r.budget
  );
  const actualBaselineDigest = baselineValidForPin ? hashBaselineRows(canonicalBaseline) : null;
  const baselineDigestMatched =
    actualBaselineDigest !== null && actualBaselineDigest === expectedBaselineDigest;

  const observationsDigest = sha256Hex(
    canonicalJson({
      domain: `${DRIFT_POLICY_ID}:observations`,
      version,
      manifestDigest: expectedManifestDigest,
      baselineDigest: expectedBaselineDigest,
      baseline: canonicalBaseline,
      candidate: canonicalCandidate
    })
  );

  const manifestDigestMatched =
    sealReceipt.sealed && sealReceipt.manifestDigest === expectedManifestDigest;
  const trustedForScoring = manifestDigestMatched && baselineDigestMatched;

  const sealSummary = {
    policy: sealReceipt.policy,
    status: sealReceipt.status,
    sealed: sealReceipt.sealed,
    expectedManifestDigest,
    actualManifestDigest: manifestDigestMatched ? sealReceipt.manifestDigest : null,
    manifestDigestMatched,
    pool: DRIFT_POOL,
    poolDigest:
      manifestDigestMatched && sealReceipt.poolDigests ? sealReceipt.poolDigests[DRIFT_POOL] : null,
    roles: sealReceipt.roles,
    reviewers: sealReceipt.reviewers,
    commitments: trustedForScoring ? sealReceipt.commitments : null,
    human_near_duplicate_audit: sealReceipt.human_near_duplicate_audit,
    near_duplicate_audit: sealReceipt.near_duplicate_audit,
    issueCount: sealReceipt.issues.length,
    issues: sealReceipt.issues
  };

  const baselineSummary = {
    expectedBaselineDigest,
    actualBaselineDigest,
    digestMatched: baselineDigestMatched,
    rowCount: baselineRows.length
  };

  const preflight = {
    applied: false,
    reason: 'released_preflight_modes_do_not_fit_paired_drift_monitor'
  };

  const issueMap = new Map();
  if (!baselineDigestMatched) {
    addIssue(issueMap, { code: 'baseline_digest_mismatch' });
  }

  // Stop before reading sealInput cases or truth if 16A withheld or manifestDigest failed its pin.
  if (!sealReceipt.sealed || !manifestDigestMatched) {
    if (!sealReceipt.sealed) {
      addIssue(issueMap, { code: 'unsafe_seal', sealIssueCount: sealReceipt.issues.length });
    } else {
      addIssue(issueMap, { code: 'manifest_digest_mismatch' });
    }
    const issues = [...issueMap.entries()]
      .sort((a, b) => compareAscii(a[0], b[0]))
      .map((entry) => entry[1]);
    return {
      version,
      policy: DRIFT_POLICY_ID,
      status: 'withheld',
      passed: false,
      adoptionAuthorized: false,
      roleAuthentication: sealReceipt.roleAuthentication,
      custodianPinning: 'external_custodian_assumed_unverified',
      preflight,
      seal: sealSummary,
      baseline: baselineSummary,
      observationsDigest,
      issues
    };
  }

  // Extract trusted manifest case bindings (raw check SHA-256, budget, pool) without reading truth.
  const allCasesById = new Map();
  const checkDigestToCase = new Map();
  const pool16BById = new Map();
  const pool16BCases = [];

  for (const c of rawInput.sealInput.cases) {
    const budget = assertPositiveSafeInt(c.budget, 'sealInput.cases.budget');
    const rawCheckDigest = sha256Hex(c.check);
    const entry = {
      id: c.id,
      pool: c.pool,
      budget,
      rawCheckDigest
    };
    allCasesById.set(entry.id, entry);
    checkDigestToCase.set(entry.rawCheckDigest, entry);
    if (entry.pool === DRIFT_POOL) {
      pool16BById.set(entry.id, entry);
      pool16BCases.push(entry);
    }
  }
  pool16BCases.sort((a, b) => compareAscii(a.id, b.id));

  // Validate rows per arm, flag reserved-pool exposures on ID or checkDigest, and index 16B rows.
  const exposedReservedPoolsSet = new Set();
  const recordReservedPoolExposure = (pool) => {
    if (pool && pool !== DRIFT_POOL) {
      exposedReservedPoolsSet.add(pool);
      addIssue(issueMap, { code: 'reserved_pool_exposure', pool, retirementRequired: true });
    }
  };

  const armMaps = {
    baseline: new Map(),
    candidate: new Map()
  };

  for (const [arm, rows] of [
    ['baseline', baselineRows],
    ['candidate', candidateRows]
  ]) {
    const byKey = armMaps[arm];
    for (const row of rows) {
      const idCase = allCasesById.get(row.id);
      const digestCase = checkDigestToCase.get(row.checkDigest);
      if (idCase) recordReservedPoolExposure(idCase.pool);
      if (digestCase) recordReservedPoolExposure(digestCase.pool);

      const sealedCase = pool16BById.get(row.id);
      if (!sealedCase) {
        if (idCase) {
          addIssue(issueMap, {
            code: 'out_of_pool_case',
            arm,
            caseId: row.id,
            repeat: row.repeat,
            pool: idCase.pool
          });
        } else {
          addIssue(issueMap, {
            code: 'unknown_case',
            arm,
            caseId: row.id,
            repeat: row.repeat
          });
        }
        if (digestCase && digestCase.id !== row.id) {
          addIssue(issueMap, {
            code: 'swapped_case_id',
            arm,
            caseId: row.id,
            matchedCaseId: digestCase.id,
            repeat: row.repeat
          });
        } else if (idCase && row.checkDigest !== idCase.rawCheckDigest) {
          addIssue(issueMap, {
            code: 'check_digest_mismatch',
            arm,
            caseId: row.id,
            repeat: row.repeat
          });
        }
        if (row.steps === null || row.steps === 'unknown') {
          addIssue(issueMap, {
            code: 'missing_or_unknown_effort',
            arm,
            caseId: row.id,
            repeat: row.repeat
          });
        } else if (row.steps > row.budget) {
          addIssue(issueMap, {
            code: 'steps_exceed_budget',
            arm,
            caseId: row.id,
            repeat: row.repeat,
            budget: row.budget,
            steps: row.steps
          });
        }
        continue;
      }

      const key = pairKey(row.id, row.repeat);
      const list = byKey.get(key) ?? [];
      list.push(row);
      byKey.set(key, list);

      const checkMatched = row.checkDigest === sealedCase.rawCheckDigest;
      if (!checkMatched) {
        if (digestCase) {
          addIssue(issueMap, {
            code: 'swapped_case_id',
            arm,
            caseId: row.id,
            matchedCaseId: digestCase.id,
            repeat: row.repeat
          });
        } else {
          addIssue(issueMap, {
            code: 'check_digest_mismatch',
            arm,
            caseId: row.id,
            repeat: row.repeat
          });
        }
      }

      if (row.budget !== sealedCase.budget) {
        addIssue(issueMap, {
          code: 'budget_mismatch',
          arm,
          caseId: row.id,
          repeat: row.repeat,
          expectedBudget: sealedCase.budget,
          actualBudget: row.budget
        });
      }

      if (row.steps === null || row.steps === 'unknown') {
        addIssue(issueMap, {
          code: 'missing_or_unknown_effort',
          arm,
          caseId: row.id,
          repeat: row.repeat
        });
      } else if (row.steps > sealedCase.budget || row.steps > row.budget) {
        addIssue(issueMap, {
          code: 'steps_exceed_budget',
          arm,
          caseId: row.id,
          repeat: row.repeat,
          budget: sealedCase.budget,
          steps: row.steps
        });
      }
    }

    for (const list of byKey.values()) {
      if (list.length > 1) {
        addIssue(issueMap, {
          code: 'duplicate_observation',
          arm,
          caseId: list[0].id,
          repeat: list[0].repeat,
          count: list.length
        });
      }
    }
  }

  // Record missing and orphan observations independently of truth scoring.
  for (const repeat of REQUIRED_REPEATS) {
    for (const sealedCase of pool16BCases) {
      const key = pairKey(sealedCase.id, repeat);
      const baseList = armMaps.baseline.get(key) ?? [];
      const candList = armMaps.candidate.get(key) ?? [];
      if (baseList.length === 0 && candList.length === 0) {
        addIssue(issueMap, { code: 'missing_observation', arm: 'baseline', caseId: sealedCase.id, repeat });
        addIssue(issueMap, { code: 'missing_observation', arm: 'candidate', caseId: sealedCase.id, repeat });
      } else if (baseList.length === 0 && candList.length > 0) {
        addIssue(issueMap, {
          code: 'orphan_observation',
          arm: 'candidate',
          missingArm: 'baseline',
          caseId: sealedCase.id,
          repeat
        });
      } else if (baseList.length > 0 && candList.length === 0) {
        addIssue(issueMap, {
          code: 'orphan_observation',
          arm: 'baseline',
          missingArm: 'candidate',
          caseId: sealedCase.id,
          repeat
        });
      }
    }
  }

  const exposedReservedPools = [...exposedReservedPoolsSet].sort(compareAscii);

  // If baselineDigest failed its pin, withhold truth-derived scoring and commitments while keeping structural issues.
  if (!trustedForScoring) {
    const issues = [...issueMap.entries()]
      .sort((a, b) => compareAscii(a[0], b[0]))
      .map((entry) => entry[1]);
    return {
      version,
      policy: DRIFT_POLICY_ID,
      status: 'withheld',
      passed: false,
      adoptionAuthorized: false,
      roleAuthentication: sealReceipt.roleAuthentication,
      custodianPinning: 'external_custodian_assumed_unverified',
      preflight,
      seal: sealSummary,
      baseline: baselineSummary,
      observationsDigest,
      exposedReservedPools,
      issues
    };
  }

  // Both manifest and baseline pins succeeded; now load truth and evaluate each repeat independently.
  const truthById = new Map();
  for (const t of rawInput.sealInput.truth) {
    truthById.set(t.id, t.fault);
  }

  const repeats = {};
  const allLostSet = new Set();
  const allGainedSet = new Set();
  const allBaselineCleanSet = new Set();
  const allCandidateCleanSet = new Set();
  const retainedByRepeat = new Map();

  let faultCasesCount = 0;
  let cleanCasesCount = 0;
  for (const c of pool16BCases) {
    if (truthById.get(c.id)) faultCasesCount += 1;
    else cleanCasesCount += 1;
  }

  for (const repeat of REQUIRED_REPEATS) {
    const retainedIds = [];
    const lostIds = [];
    const gainedIds = [];
    const undetectedIds = [];
    const baselineCleanAlertSet = new Set();
    const candidateCleanAlertSet = new Set();

    let pairedCases = 0;
    let pairedEffortCases = 0;
    let baselineTotalSteps = 0n;
    let candidateTotalSteps = 0n;

    for (const sealedCase of pool16BCases) {
      const fault = truthById.get(sealedCase.id);
      const key = pairKey(sealedCase.id, repeat);
      const baseList = armMaps.baseline.get(key) ?? [];
      const candList = armMaps.candidate.get(key) ?? [];

      if (!fault) {
        if (baseList.some((r) => r.checkDigest === sealedCase.rawCheckDigest && r.alert === true)) {
          baselineCleanAlertSet.add(sealedCase.id);
          allBaselineCleanSet.add(sealedCase.id);
          addIssue(issueMap, { code: 'clean_alert', arm: 'baseline', caseId: sealedCase.id, repeat });
        }
        if (candList.some((r) => r.checkDigest === sealedCase.rawCheckDigest && r.alert === true)) {
          candidateCleanAlertSet.add(sealedCase.id);
          allCandidateCleanSet.add(sealedCase.id);
          addIssue(issueMap, { code: 'clean_alert', arm: 'candidate', caseId: sealedCase.id, repeat });
        }
      }

      if (baseList.length !== 1 || candList.length !== 1) {
        continue;
      }

      const baseRow = baseList[0];
      const candRow = candList[0];
      if (
        baseRow.checkDigest !== sealedCase.rawCheckDigest ||
        candRow.checkDigest !== sealedCase.rawCheckDigest
      ) {
        continue;
      }

      pairedCases += 1;
      if (fault) {
        if (baseRow.alert && candRow.alert) {
          retainedIds.push(sealedCase.id);
        } else if (baseRow.alert && !candRow.alert) {
          lostIds.push(sealedCase.id);
          allLostSet.add(sealedCase.id);
          addIssue(issueMap, { code: 'critical_detection_loss', caseId: sealedCase.id, repeat });
        } else if (!baseRow.alert && candRow.alert) {
          gainedIds.push(sealedCase.id);
          allGainedSet.add(sealedCase.id);
        } else {
          undetectedIds.push(sealedCase.id);
        }
      }

      if (typeof baseRow.steps === 'number' && typeof candRow.steps === 'number') {
        pairedEffortCases += 1;
        baselineTotalSteps += BigInt(baseRow.steps);
        candidateTotalSteps += BigInt(candRow.steps);
      }
    }

    retainedByRepeat.set(repeat, new Set(retainedIds));
    const baselineCleanAlertIds = [...baselineCleanAlertSet].sort(compareAscii);
    const candidateCleanAlertIds = [...candidateCleanAlertSet].sort(compareAscii);

    const comparable = pairedEffortCases === pool16BCases.length && baselineTotalSteps > 0n;
    let effort;
    if (comparable) {
      const signedDiff = candidateTotalSteps - baselineTotalSteps;
      const absDiff = signedDiff < 0n ? -signedDiff : signedDiff;
      const exceedsThreshold = absDiff * 10n > baselineTotalSteps;
      if (exceedsThreshold) {
        addIssue(issueMap, {
          code: 'effort_deviation_exceeded',
          repeat,
          baselineTotalSteps: toSafeIntOrString(baselineTotalSteps),
          candidateTotalSteps: toSafeIntOrString(candidateTotalSteps),
          absDiffSteps: toSafeIntOrString(absDiff)
        });
      }
      effort = {
        comparable: true,
        pairedEffortCases,
        baselineTotalSteps: toSafeIntOrString(baselineTotalSteps),
        candidateTotalSteps: toSafeIntOrString(candidateTotalSteps),
        signedDiffSteps: toSafeIntOrString(signedDiff),
        absDiffSteps: toSafeIntOrString(absDiff),
        deviationRatio: Number(absDiff) / Number(baselineTotalSteps),
        deviationRational: {
          numerator: absDiff.toString(),
          denominator: baselineTotalSteps.toString()
        },
        threshold: EFFORT_DEVIATION_THRESHOLD,
        thresholdRational: { numerator: '1', denominator: '10' },
        exceedsThreshold
      };
    } else {
      effort = {
        comparable: false,
        pairedEffortCases,
        baselineTotalSteps: null,
        candidateTotalSteps: null,
        signedDiffSteps: null,
        absDiffSteps: null,
        deviationRatio: null,
        deviationRational: null,
        threshold: EFFORT_DEVIATION_THRESHOLD,
        thresholdRational: { numerator: '1', denominator: '10' },
        exceedsThreshold: null
      };
    }

    repeats[String(repeat)] = {
      repeat,
      expectedCases: pool16BCases.length,
      pairedCases,
      faultCases: faultCasesCount,
      cleanCases: cleanCasesCount,
      identities: {
        retainedIds,
        lostIds,
        gainedIds,
        undetectedIds,
        baselineCleanAlertIds,
        candidateCleanAlertIds
      },
      counts: {
        retained: retainedIds.length,
        lost: lostIds.length,
        gained: gainedIds.length,
        undetected: undetectedIds.length,
        baselineDetections: retainedIds.length + lostIds.length,
        candidateDetections: retainedIds.length + gainedIds.length,
        baselineCleanAlerts: baselineCleanAlertIds.length,
        candidateCleanAlerts: candidateCleanAlertIds.length
      },
      effort
    };
  }

  // Cross-repeat stability check per arm per case.
  const unstableBaselineIds = [];
  const unstableCandidateIds = [];
  for (const sealedCase of pool16BCases) {
    for (const [arm, targetList] of [
      ['baseline', unstableBaselineIds],
      ['candidate', unstableCandidateIds]
    ]) {
      const r1 = armMaps[arm].get(pairKey(sealedCase.id, 1)) ?? [];
      const r2 = armMaps[arm].get(pairKey(sealedCase.id, 2)) ?? [];
      if (
        r1.length === 1 &&
        r2.length === 1 &&
        r1[0].checkDigest === sealedCase.rawCheckDigest &&
        r2[0].checkDigest === sealedCase.rawCheckDigest &&
        r1[0].alert !== r2[0].alert
      ) {
        targetList.push(sealedCase.id);
        addIssue(issueMap, { code: 'repeat_instability', arm, caseId: sealedCase.id });
      }
    }
  }

  const r1Retained = retainedByRepeat.get(1);
  const r2Retained = retainedByRepeat.get(2);
  const retainedAllRepeatsIds = [...r1Retained]
    .filter((id) => r2Retained.has(id))
    .sort(compareAscii);

  const identities = {
    retainedAllRepeatsIds,
    lostIds: [...allLostSet].sort(compareAscii),
    gainedIds: [...allGainedSet].sort(compareAscii),
    baselineCleanAlertIds: [...allBaselineCleanSet].sort(compareAscii),
    candidateCleanAlertIds: [...allCandidateCleanSet].sort(compareAscii),
    unstableBaselineIds,
    unstableCandidateIds
  };

  const issues = [...issueMap.entries()]
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map((entry) => entry[1]);
  const passed = issues.length === 0;

  return {
    version,
    policy: DRIFT_POLICY_ID,
    status: passed ? 'measured' : 'withheld',
    passed,
    adoptionAuthorized: false,
    roleAuthentication: sealReceipt.roleAuthentication,
    custodianPinning: 'external_custodian_assumed_unverified',
    preflight,
    seal: sealSummary,
    baseline: baselineSummary,
    observationsDigest,
    exposedReservedPools,
    summary: {
      pool: DRIFT_POOL,
      sealedPoolCases: pool16BCases.length,
      faultCases: faultCasesCount,
      cleanCases: cleanCasesCount,
      baselineRows: baselineRows.length,
      candidateRows: candidateRows.length,
      lostCount: identities.lostIds.length,
      gainedCount: identities.gainedIds.length,
      baselineCleanAlertCount: identities.baselineCleanAlertIds.length,
      candidateCleanAlertCount: identities.candidateCleanAlertIds.length,
      unstableBaselineCount: identities.unstableBaselineIds.length,
      unstableCandidateCount: identities.unstableCandidateIds.length,
      issueCount: issues.length
    },
    identities,
    repeats,
    issues
  };
}

export function evaluateDriftJson(text) {
  let parsed;
  try {
    parsed = parseStrictJson(text);
  } catch (err) {
    if (err instanceof InvalidSealInputError) {
      throw new InvalidDriftInputError('Invalid evaluation drift input: malformed JSON.');
    }
    throw err;
  }
  return evaluateDrift(parsed);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) {
      throw new InvalidDriftInputError('Invalid evaluation drift input: input size limit exceeded.');
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks, total);
  if (combined.length === 0) {
    throw new InvalidDriftInputError('Invalid evaluation drift input: empty stdin.');
  }
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) {
    throw new InvalidDriftInputError('Invalid evaluation drift input: UTF-8 BOM is not allowed.');
  }
  try {
    return UTF8_DECODER.decode(combined);
  } catch {
    throw new InvalidDriftInputError('Invalid evaluation drift input: invalid UTF-8.');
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
      process.stderr.write('Invalid evaluation drift input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const text = await readBoundedStdin();
      const report = evaluateDriftJson(text);
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.passed ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidDriftInputError) {
        process.stderr.write('Invalid evaluation drift input.\n');
        process.exitCode = 2;
        return;
      }
      process.stderr.write('Evaluation drift failed.\n');
      process.exitCode = 2;
    }
  })();
}
