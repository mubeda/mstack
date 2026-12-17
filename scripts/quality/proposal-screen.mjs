#!/usr/bin/env node
/**
 * Stage 13B offline controlled correction screener (Node.js 18.18+ built-ins only).
 *
 * Offline development harness only: formal studies are unavailable, zero external Git/network
 * calls, no private stores or installed skills touched, adoptionAuthorized is always false.
 *
 * Usage (CLI):
 *   node scripts/quality/proposal-screen.mjs < screen-input.json
 *   (No CLI arguments accepted; extra arguments exit 2 with empty stdout.)
 *
 * Stdin schema (strict RFC 8259 UTF-8 JSON, no BOM/duplicate/prototype keys, max 16 MiB, v1):
 *   Form 1 (explicit upstream withheld refusal, consumes no case data):
 *     { "version": 1, "status": "withheld", "receiptDigest": "<nonzero-64-hex>" }
 *
 *   Form 2 (controlled 13B candidate screen):
 *     {
 *       "version": 1,
 *       "commitmentDigest": "<sha256-of-canonical-commitment>",
 *       "commitment": {
 *         "version": 1, "scopeRef": "<id>", "scopeAuthorizedOn": "YYYY-MM-DD",
 *         "frozenOn": "YYYY-MM-DD", "epoch": 1, "proposalId": "<id>",
 *         "proposalDigest": "<64-hex>", "targetSkillSubtree": "<rel-posix-path>",
 *         "baselineSnapshotDigest": "<64-hex>", "candidateSnapshotDigest": "<64-hex>",
 *         "installedSkillsDigest": "<64-hex>", "inventoryReconciliationDigest": "<64-hex>",
 *         "manifestDigest": "<64-hex-original-16A>", "pool": "13B", "poolDigest": "<64-hex>",
 *         "baselineDigest": "<64-hex-13B-baseline>",
 *         "roles": { "proposalAuthor", "candidateDeveloper", "holdoutAuthor", "witnessAuthor", "custodian" },
 *         "priorRegressionIds": ["lesson-subject-matching", "timing-basis-label"],
 *         "holdoutCases": [{ "id": "<caseId>", "checkDigest": "<64-hex>", "repeats": [1, 2] }],
 *         "targetFailure": { "caseId", "witnessId", "witnessDigest", "expectedFailureReason",
 *                            "expectedPassReason", "targetAssertionIds", "invariantAssertionIds" }
 *       },
 *       "externalScope": {
 *         "mode": "offline-synthetic-only", "authorized": true, "scopeRef": "<id>",
 *         "authorizedOn": "YYYY-MM-DD", "minEpoch": 1, "allowedPool": "13B",
 *         "commitmentDigest": "<64-hex>", "inventoryReconciliationDigest": "<64-hex>",
 *         "manifestDigest": "<64-hex>", "poolDigest": "<64-hex>", "baselineDigest": "<64-hex>",
 *         "revealedPools": ["16B"], "revealedPoolDigests": [], "revealedCaseIds": [],
 *         "revealedCheckDigests": [], "revealedWitnessDigests": []
 *       },
 *       "inventoryInput": { ... Stage 13A input ... },
 *       "sealInput": { ... Stage 16A input ... },
 *       "baseline": [ ... 16B row schema for pool 13B only ... ],
 *       "candidate": [ ... 16B row schema for pool 13B only ... ],
 *       "candidateRun": {
 *         "proposalId", "proposalDigest", "targetSkillSubtree", "baselineSnapshotDigest",
 *         "candidateSnapshotDigest", "installedSkillsDigestBefore", "installedSkillsDigestAfter",
 *         "author", "developer", "evaluatedOn", "epoch",
 *         "priorRegressions": [{ "proposalId", "bindingDigest", "witnessId", "witnessDigest",
 *                                "candidateSnapshotDigest", "status", "probe" }],
 *         "targetWitness": { "caseId", "witnessId", "witnessDigest", "author",
 *                            "baseline": { "snapshotDigest", "status", "exitCode", "crashed",
 *                                          "failureReason", "passReason", "assertions" },
 *                            "candidate": { ... same run schema ... } }
 *       }
 *     }
 *
 * External pinning & in-memory projection:
 *   An independent custodian pins commitmentDigest, externalScope, 13A inventory, original 16A
 *   manifestDigest, and 13B baselineDigest outside this tool. By default (including all CLI runs,
 *   which accept no arguments), externalScope must match APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST
 *   (the screenExternalScopeDigest of the approved default synthetic v1 positive fixture whose
 *   sha256(canonicalJson(externalScope)) is ffccc31a6e0699ed38deb6b50f5c4fdd25dd507a9c0d05441cfda73606ff41dd);
 *   any unpinned or rewritten scope fails closed as withheld (exit 1). Programmatic callers may pass
 *   a trusted second argument `{ expectedExternalScopeDigest }` (outside the stdin payload) to verify
 *   alternate independently pinned synthetic examples (e.g. altered baselines). This screener runs
 *   13A via evaluateProposalInventory and original 16A via evaluateSeal first without mutating inputs.
 *   Only after 13A readiness, original 16A seal/manifest/baseline pins, scope pin, role separation,
 *   unseen-evidence, 13B-only pool isolation, exact 13B row ID/checkDigest/budget bindings, and
 *   complete duplicate-free 13B case x repeat coverage on both arms pass, an ephemeral in-memory
 *   clone swaps pool tags 13B<->16B solely for Stage 16B evaluateDrift; original 16A/13B pins stay
 *   authoritative.
 *
 * Status, decision, and exit-code contract (Coordinator decision on 13B review point 3):
 *   `status` and CLI exit code describe advancement eligibility, consistent with Stage 16B:
 *   - `propose-advisory`: `status: "measured"`, `passed: true`, non-null `advisoryProposalDigest` &
 *     `resultDigest`, exit 0 (`adoptionAuthorized` remains false).
 *   - `reject-advancement`: measured candidate/holdout rejection still withholds advancement —
 *     `status: "withheld"`, `passed: false`, `advisoryProposalDigest: null`, non-null `resultDigest`,
 *     exit 1.
 *   - `withheld`: prerequisite, pinning, role, pool, or incomplete/duplicate evidence block —
 *     `status: "withheld"`, `passed: false`, `advisoryProposalDigest: null`, `resultDigest: null`,
 *     `holdout.scored: false` (no score detail disclosed), exit 1.
 *
 * Exit codes:
 *   0 - Advancement-eligible advisory proposal (`decision: "propose-advisory"`, `status: "measured"`)
 *   1 - Advancement withheld (`decision: "reject-advancement"` or `"withheld"`, upstream refusal, or internal error)
 *   2 - Malformed JSON, duplicate/prototype keys, schema violation, bad UTF-8, or CLI args
 *
 * Exports:
 *   SCREEN_VERSION, SCREEN_POLICY_ID, SCREEN_POOL, ALLOWED_SCOPE_MODE,
 *   APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST, InvalidScreenInputError,
 *   screenCommitmentDigest, screenExternalScopeDigest,
 *   evaluateProposalScreen, evaluateProposalScreenJson
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError, canonicalJson, evaluateSeal, parseStrictJson, sha256Hex,
} from './evaluation-seal.mjs';
import {
  InvalidDriftInputError, REQUIRED_REPEATS, baselineDigest, evaluateDrift,
} from './evaluation-drift.mjs';
import {
  InvalidInventoryInputError, REFERENCE_INVENTORY_V1, REFERENCE_INVENTORY_V1_DIGEST,
  evaluateProposalInventory,
} from './proposal-inventory.mjs';

export const SCREEN_VERSION = 1;
export const SCREEN_POLICY_ID = 'proposal-screen-13b-v1';
export const SCREEN_POOL = '13B';
export const ALLOWED_SCOPE_MODE = 'offline-synthetic-only';
export const APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST =
  'c0af719ec2f0bc0faa79215aa1cc990b24f2fc88c2d6291bd972acf176983ed7';

const MAX_STDIN_BYTES = 16 * 1024 * 1024;
const MAX_ARRAY_LEN = 10_000;
const MAX_DEPTH = 24;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = '0'.repeat(64);
const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const REL_SUBTREE_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const POS_INT_RE = /^[1-9]\d*$/;
const NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const JsonNumberCtor = parseStrictJson('1').constructor;
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const EXPECTED_ALL_13A_IDS = Object.freeze(['declined', 'lesson-subject-matching', 'timing-basis-label', 'unavailable']);
const EXPECTED_ELIGIBLE_13A_IDS = Object.freeze(['lesson-subject-matching', 'timing-basis-label']);
const EXPECTED_EXCLUDED_13A_IDS = Object.freeze(['declined', 'unavailable']);
const ANCHOR_WITNESS_IDS = new Set(
  REFERENCE_INVENTORY_V1.entries.filter((e) => e.expectedWitnessId).map((e) => e.expectedWitnessId.toLowerCase()),
);
const ANCHOR_WITNESS_DIGESTS = new Set(
  REFERENCE_INVENTORY_V1.entries.filter((e) => e.expectedWitnessDigest).map((e) => e.expectedWitnessDigest),
);

const WITHHELD_KEYS = ['version', 'status', 'receiptDigest'];
const ROOT_KEYS = ['version', 'commitmentDigest', 'commitment', 'externalScope', 'inventoryInput', 'sealInput', 'baseline', 'candidate', 'candidateRun'];
const COMMITMENT_KEYS = [
  'version', 'scopeRef', 'scopeAuthorizedOn', 'frozenOn', 'epoch', 'proposalId', 'proposalDigest',
  'targetSkillSubtree', 'baselineSnapshotDigest', 'candidateSnapshotDigest', 'installedSkillsDigest',
  'inventoryReconciliationDigest', 'manifestDigest', 'pool', 'poolDigest', 'baselineDigest',
  'roles', 'priorRegressionIds', 'holdoutCases', 'targetFailure',
];
const COMMITMENT_ROLE_KEYS = ['proposalAuthor', 'candidateDeveloper', 'holdoutAuthor', 'witnessAuthor', 'custodian'];
const HOLDOUT_CASE_KEYS = ['id', 'checkDigest', 'repeats'];
const TARGET_FAILURE_KEYS = ['caseId', 'witnessId', 'witnessDigest', 'expectedFailureReason', 'expectedPassReason', 'targetAssertionIds', 'invariantAssertionIds'];
const EXTERNAL_SCOPE_KEYS = [
  'mode', 'authorized', 'scopeRef', 'authorizedOn', 'minEpoch', 'allowedPool',
  'commitmentDigest', 'inventoryReconciliationDigest', 'manifestDigest', 'poolDigest', 'baselineDigest',
  'revealedPools', 'revealedPoolDigests', 'revealedCaseIds', 'revealedCheckDigests', 'revealedWitnessDigests',
];
const ROW_KEYS = ['id', 'checkDigest', 'repeat', 'budget', 'steps', 'alert'];
const CANDIDATE_RUN_KEYS = ['proposalId', 'proposalDigest', 'targetSkillSubtree', 'baselineSnapshotDigest', 'candidateSnapshotDigest', 'installedSkillsDigestBefore', 'installedSkillsDigestAfter', 'author', 'developer', 'evaluatedOn', 'epoch', 'priorRegressions', 'targetWitness'];
const PRIOR_REG_KEYS = ['proposalId', 'bindingDigest', 'witnessId', 'witnessDigest', 'candidateSnapshotDigest', 'status', 'probe'];
const PROBE_KEYS = ['status', 'reason', 'exitCode', 'observed'];
const TIMING_OBS_KEYS = ['schemaVersion', 'verdict', 'elapsedMs', 'gateElapsedMs'];
const TIMING_ELAPSED_KEYS = ['basis', 'absoluteA', 'absoluteB', 'unavailableReason'];
const TIMING_GATE_KEYS = ['basis', 'absoluteA', 'absoluteB'];
const LESSON_OBS_KEYS = ['subjectQuery', 'adviceOnlyQuery'];
const LESSON_QUERY_KEYS = ['status', 'reason', 'overBudgetId', 'lessonIds'];
const TARGET_WITNESS_KEYS = ['caseId', 'witnessId', 'witnessDigest', 'author', 'baseline', 'candidate'];
const TARGET_RUN_KEYS = ['snapshotDigest', 'status', 'exitCode', 'crashed', 'failureReason', 'passReason', 'assertions'];
const ASSERTION_KEYS = ['id', 'passed', 'reason'];

const RUN_STATUSES = new Set(['completed', 'pending', 'inconclusive']);
const PROBE_STATUSES = new Set(['expected-failure', 'pass', 'inconclusive']);
const TIMING_UNION_A = 300000;
const TIMING_UNION_B = 360000;
const TIMING_FIXED_BASIS = 'attempt_reviewer_interval_union_sum';
const TIMING_REGRESSION_BASIS = 'attempt_slot_span_ms';
const LESSON_EXPECTED_ID = '00000000000000000000000000000001';

export class InvalidScreenInputError extends Error {
  constructor(message = 'Invalid proposal screen input.') {
    super(message);
    this.name = 'InvalidScreenInputError';
  }
}

const compareAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const arraysEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const failInput = (detail) => { throw new InvalidScreenInputError(`Invalid proposal screen input: ${detail}.`); };
const swapPoolTag = (pool) => (pool === '13B' ? '16B' : pool === '16B' ? '13B' : pool);

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function assertNoPrototypeKeys(val, depth = 0) {
  if (depth > MAX_DEPTH) failInput('nesting limit exceeded');
  if (val === null || typeof val !== 'object' || val instanceof JsonNumberCtor) return;
  if (Array.isArray(val)) {
    for (const item of val) assertNoPrototypeKeys(item, depth + 1);
    return;
  }
  if (!isPlainObject(val)) failInput('non-plain object');
  for (const key of Reflect.ownKeys(val)) {
    if (typeof key !== 'string' || PROTO_KEYS.has(key)) failInput('forbidden key');
    assertNoPrototypeKeys(val[key], depth + 1);
  }
}

function hasExactKeys(obj, keys) {
  if (!isPlainObject(obj)) return false;
  const own = Reflect.ownKeys(obj);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function assertSafeId(val, label) {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) failInput(`invalid ${label}`);
  return val;
}
const assertNullableSafeId = (val, label) => (val === null ? null : assertSafeId(val, label));

function assertSha256(val, label) {
  if (typeof val !== 'string' || !SHA256_RE.test(val) || val === ZERO_SHA256) failInput(`invalid SHA-256 ${label}`);
  return val;
}

function assertDate(val, label) {
  const m = typeof val === 'string' ? CALENDAR_DATE_RE.exec(val) : null;
  if (!m) failInput(`invalid date ${label}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) failInput(`invalid date ${label}`);
  return val;
}

function assertSubtree(val, label) {
  if (typeof val !== 'string' || val.length === 0 || val.length > 256 || !REL_SUBTREE_RE.test(val)) failInput(`invalid ${label}`);
  if (val.split('/').some((seg) => seg === '.' || seg === '..' || seg.length === 0)) failInput(`invalid ${label}`);
  return val;
}

function assertInt(val, label, { min = 1, max = Number.MAX_SAFE_INTEGER, nullable = false } = {}) {
  if (nullable && val === null) return null;
  const re = min >= 1 ? POS_INT_RE : NON_NEG_INT_RE;
  const num = val instanceof JsonNumberCtor ? (re.test(val.raw) ? val.value : NaN) : typeof val === 'number' ? val : NaN;
  if (!Number.isSafeInteger(num) || num < min || num > max) failInput(`invalid integer ${label}`);
  return num;
}

const assertBool = (val, label) => (typeof val === 'boolean' ? val : failInput(`invalid boolean ${label}`));
const assertArray = (val, label) => (Array.isArray(val) && val.length <= MAX_ARRAY_LEN ? val : failInput(`invalid array ${label}`));

function parseRows(rawRows, label) {
  return assertArray(rawRows, label).map((row) => {
    if (!hasExactKeys(row, ROW_KEYS)) failInput(`invalid row in ${label}`);
    const steps = row.steps === null || row.steps === 'unknown' ? row.steps : assertInt(row.steps, `${label}.steps`);
    return {
      id: assertSafeId(row.id, `${label}.id`),
      checkDigest: assertSha256(row.checkDigest, `${label}.checkDigest`),
      repeat: assertInt(row.repeat, `${label}.repeat`, { min: 1, max: 2 }),
      budget: assertInt(row.budget, `${label}.budget`),
      steps,
      alert: assertBool(row.alert, `${label}.alert`),
    };
  });
}

function parseLessonQuery(raw, label) {
  if (raw === null) return null;
  if (!hasExactKeys(raw, LESSON_QUERY_KEYS)) failInput(`invalid ${label}`);
  return {
    status: assertNullableSafeId(raw.status, `${label}.status`),
    reason: assertNullableSafeId(raw.reason, `${label}.reason`),
    overBudgetId: assertNullableSafeId(raw.overBudgetId, `${label}.overBudgetId`),
    lessonIds: raw.lessonIds === null ? null : assertArray(raw.lessonIds, `${label}.lessonIds`).map((x) => assertNullableSafeId(x, `${label}.lessonIds`)),
  };
}

function parseObserved(raw, label) {
  if (raw === null) return null;
  if (!isPlainObject(raw)) failInput(`invalid ${label}`);
  if (hasExactKeys(raw, TIMING_OBS_KEYS)) {
    if (!hasExactKeys(raw.elapsedMs, TIMING_ELAPSED_KEYS) || !hasExactKeys(raw.gateElapsedMs, TIMING_GATE_KEYS)) failInput(`invalid ${label}`);
    return {
      kind: 'timing',
      value: {
        schemaVersion: assertInt(raw.schemaVersion, `${label}.schemaVersion`, { min: 0, nullable: true }),
        verdict: assertNullableSafeId(raw.verdict, `${label}.verdict`),
        elapsedMs: {
          basis: assertNullableSafeId(raw.elapsedMs.basis, `${label}.elapsedMs.basis`),
          absoluteA: assertInt(raw.elapsedMs.absoluteA, `${label}.elapsedMs.absoluteA`, { min: 0, nullable: true }),
          absoluteB: assertInt(raw.elapsedMs.absoluteB, `${label}.elapsedMs.absoluteB`, { min: 0, nullable: true }),
          unavailableReason: assertNullableSafeId(raw.elapsedMs.unavailableReason, `${label}.elapsedMs.unavailableReason`),
        },
        gateElapsedMs: {
          basis: assertNullableSafeId(raw.gateElapsedMs.basis, `${label}.gateElapsedMs.basis`),
          absoluteA: assertInt(raw.gateElapsedMs.absoluteA, `${label}.gateElapsedMs.absoluteA`, { min: 0, nullable: true }),
          absoluteB: assertInt(raw.gateElapsedMs.absoluteB, `${label}.gateElapsedMs.absoluteB`, { min: 0, nullable: true }),
        },
      },
    };
  }
  if (hasExactKeys(raw, LESSON_OBS_KEYS)) {
    return {
      kind: 'lessons',
      value: {
        subjectQuery: parseLessonQuery(raw.subjectQuery, `${label}.subjectQuery`),
        adviceOnlyQuery: parseLessonQuery(raw.adviceOnlyQuery, `${label}.adviceOnlyQuery`),
      },
    };
  }
  failInput(`unrecognized ${label}`);
}

function validateCommitment(raw) {
  if (!hasExactKeys(raw, COMMITMENT_KEYS) || !hasExactKeys(raw.roles, COMMITMENT_ROLE_KEYS) || !hasExactKeys(raw.targetFailure, TARGET_FAILURE_KEYS)) {
    failInput('invalid commitment schema');
  }
  const holdoutCases = assertArray(raw.holdoutCases, 'commitment.holdoutCases').map((hc) => {
    if (!hasExactKeys(hc, HOLDOUT_CASE_KEYS)) failInput('invalid commitment.holdoutCases item');
    return {
      id: assertSafeId(hc.id, 'commitment.holdoutCases.id'),
      checkDigest: assertSha256(hc.checkDigest, 'commitment.holdoutCases.checkDigest'),
      repeats: assertArray(hc.repeats, 'commitment.holdoutCases.repeats').map((r) => assertInt(r, 'commitment.holdoutCases.repeats', { min: 1, max: 2 })),
    };
  });
  return {
    version: assertInt(raw.version, 'commitment.version', { min: 1, max: 1 }),
    scopeRef: assertSafeId(raw.scopeRef, 'commitment.scopeRef'),
    scopeAuthorizedOn: assertDate(raw.scopeAuthorizedOn, 'commitment.scopeAuthorizedOn'),
    frozenOn: assertDate(raw.frozenOn, 'commitment.frozenOn'),
    epoch: assertInt(raw.epoch, 'commitment.epoch'),
    proposalId: assertSafeId(raw.proposalId, 'commitment.proposalId'),
    proposalDigest: assertSha256(raw.proposalDigest, 'commitment.proposalDigest'),
    targetSkillSubtree: assertSubtree(raw.targetSkillSubtree, 'commitment.targetSkillSubtree'),
    baselineSnapshotDigest: assertSha256(raw.baselineSnapshotDigest, 'commitment.baselineSnapshotDigest'),
    candidateSnapshotDigest: assertSha256(raw.candidateSnapshotDigest, 'commitment.candidateSnapshotDigest'),
    installedSkillsDigest: assertSha256(raw.installedSkillsDigest, 'commitment.installedSkillsDigest'),
    inventoryReconciliationDigest: assertSha256(raw.inventoryReconciliationDigest, 'commitment.inventoryReconciliationDigest'),
    manifestDigest: assertSha256(raw.manifestDigest, 'commitment.manifestDigest'),
    pool: assertSafeId(raw.pool, 'commitment.pool'),
    poolDigest: assertSha256(raw.poolDigest, 'commitment.poolDigest'),
    baselineDigest: assertSha256(raw.baselineDigest, 'commitment.baselineDigest'),
    roles: {
      proposalAuthor: assertSafeId(raw.roles.proposalAuthor, 'commitment.roles.proposalAuthor'),
      candidateDeveloper: assertSafeId(raw.roles.candidateDeveloper, 'commitment.roles.candidateDeveloper'),
      holdoutAuthor: assertSafeId(raw.roles.holdoutAuthor, 'commitment.roles.holdoutAuthor'),
      witnessAuthor: assertSafeId(raw.roles.witnessAuthor, 'commitment.roles.witnessAuthor'),
      custodian: assertSafeId(raw.roles.custodian, 'commitment.roles.custodian'),
    },
    priorRegressionIds: assertArray(raw.priorRegressionIds, 'commitment.priorRegressionIds').map((id) => assertSafeId(id, 'commitment.priorRegressionIds')),
    holdoutCases,
    targetFailure: {
      caseId: assertSafeId(raw.targetFailure.caseId, 'commitment.targetFailure.caseId'),
      witnessId: assertSafeId(raw.targetFailure.witnessId, 'commitment.targetFailure.witnessId'),
      witnessDigest: assertSha256(raw.targetFailure.witnessDigest, 'commitment.targetFailure.witnessDigest'),
      expectedFailureReason: assertSafeId(raw.targetFailure.expectedFailureReason, 'commitment.targetFailure.expectedFailureReason'),
      expectedPassReason: assertSafeId(raw.targetFailure.expectedPassReason, 'commitment.targetFailure.expectedPassReason'),
      targetAssertionIds: assertArray(raw.targetFailure.targetAssertionIds, 'commitment.targetFailure.targetAssertionIds').map((id) => assertSafeId(id, 'targetAssertionIds')),
      invariantAssertionIds: assertArray(raw.targetFailure.invariantAssertionIds, 'commitment.targetFailure.invariantAssertionIds').map((id) => assertSafeId(id, 'invariantAssertionIds')),
    },
  };
}

function canonicalizeCommitment(c) {
  return {
    ...c,
    priorRegressionIds: [...c.priorRegressionIds].sort(compareAscii),
    holdoutCases: c.holdoutCases
      .map((hc) => ({ id: hc.id, checkDigest: hc.checkDigest, repeats: [...hc.repeats].sort((a, b) => a - b) }))
      .sort((a, b) => compareAscii(a.id, b.id) || compareAscii(canonicalJson(a), canonicalJson(b))),
    targetFailure: {
      ...c.targetFailure,
      targetAssertionIds: [...c.targetFailure.targetAssertionIds].sort(compareAscii),
      invariantAssertionIds: [...c.targetFailure.invariantAssertionIds].sort(compareAscii),
    },
  };
}

const computeCommitmentDigest = (validated) =>
  sha256Hex(canonicalJson({ domain: `${SCREEN_POLICY_ID}:commitment`, version: SCREEN_VERSION, commitment: canonicalizeCommitment(validated) }));

export function screenCommitmentDigest(rawCommitment) {
  assertNoPrototypeKeys(rawCommitment);
  return computeCommitmentDigest(validateCommitment(rawCommitment));
}

function parseExternalScope(raw) {
  if (!hasExactKeys(raw, EXTERNAL_SCOPE_KEYS)) failInput('invalid externalScope schema');
  return {
    mode: assertSafeId(raw.mode, 'externalScope.mode'),
    authorized: assertBool(raw.authorized, 'externalScope.authorized'),
    scopeRef: assertSafeId(raw.scopeRef, 'externalScope.scopeRef'),
    authorizedOn: assertDate(raw.authorizedOn, 'externalScope.authorizedOn'),
    minEpoch: assertInt(raw.minEpoch, 'externalScope.minEpoch'),
    allowedPool: assertSafeId(raw.allowedPool, 'externalScope.allowedPool'),
    commitmentDigest: assertSha256(raw.commitmentDigest, 'externalScope.commitmentDigest'),
    inventoryReconciliationDigest: assertSha256(raw.inventoryReconciliationDigest, 'externalScope.inventoryReconciliationDigest'),
    manifestDigest: assertSha256(raw.manifestDigest, 'externalScope.manifestDigest'),
    poolDigest: assertSha256(raw.poolDigest, 'externalScope.poolDigest'),
    baselineDigest: assertSha256(raw.baselineDigest, 'externalScope.baselineDigest'),
    revealedPools: assertArray(raw.revealedPools, 'externalScope.revealedPools').map((p) => assertSafeId(p, 'revealedPools')),
    revealedPoolDigests: assertArray(raw.revealedPoolDigests, 'externalScope.revealedPoolDigests').map((d) => assertSha256(d, 'revealedPoolDigests')),
    revealedCaseIds: assertArray(raw.revealedCaseIds, 'externalScope.revealedCaseIds').map((id) => assertSafeId(id, 'revealedCaseIds')),
    revealedCheckDigests: assertArray(raw.revealedCheckDigests, 'externalScope.revealedCheckDigests').map((d) => assertSha256(d, 'revealedCheckDigests')),
    revealedWitnessDigests: assertArray(raw.revealedWitnessDigests, 'externalScope.revealedWitnessDigests').map((d) => assertSha256(d, 'revealedWitnessDigests')),
  };
}

function canonicalizeExternalScope(s) {
  return {
    ...s,
    revealedPools: [...s.revealedPools].sort(compareAscii),
    revealedPoolDigests: [...s.revealedPoolDigests].sort(compareAscii),
    revealedCaseIds: [...s.revealedCaseIds].sort(compareAscii),
    revealedCheckDigests: [...s.revealedCheckDigests].sort(compareAscii),
    revealedWitnessDigests: [...s.revealedWitnessDigests].sort(compareAscii),
  };
}

const computeExternalScopeDigest = (validated) =>
  sha256Hex(canonicalJson({ domain: `${SCREEN_POLICY_ID}:external-scope`, version: SCREEN_VERSION, scope: canonicalizeExternalScope(validated) }));

export function screenExternalScopeDigest(rawExternalScope) {
  assertNoPrototypeKeys(rawExternalScope);
  return computeExternalScopeDigest(parseExternalScope(rawExternalScope));
}

function parseEvaluateOptions(options) {
  if (options === undefined) return { expectedExternalScopeDigest: null };
  assertNoPrototypeKeys(options);
  if (!isPlainObject(options)) failInput('invalid evaluator options');
  const own = Reflect.ownKeys(options);
  if (own.length > 1 || (own.length === 1 && own[0] !== 'expectedExternalScopeDigest')) {
    failInput('invalid evaluator options');
  }
  if (own.length === 0 || options.expectedExternalScopeDigest === undefined) {
    return { expectedExternalScopeDigest: null };
  }
  return {
    expectedExternalScopeDigest: assertSha256(options.expectedExternalScopeDigest, 'options.expectedExternalScopeDigest'),
  };
}

function parseTargetRun(raw, label) {
  if (!hasExactKeys(raw, TARGET_RUN_KEYS) || !RUN_STATUSES.has(raw.status)) failInput(`invalid ${label}`);
  return {
    snapshotDigest: assertSha256(raw.snapshotDigest, `${label}.snapshotDigest`),
    status: raw.status,
    exitCode: assertInt(raw.exitCode, `${label}.exitCode`, { min: 0, nullable: true }),
    crashed: assertBool(raw.crashed, `${label}.crashed`),
    failureReason: assertNullableSafeId(raw.failureReason, `${label}.failureReason`),
    passReason: assertNullableSafeId(raw.passReason, `${label}.passReason`),
    assertions: assertArray(raw.assertions, `${label}.assertions`).map((a) => {
      if (!hasExactKeys(a, ASSERTION_KEYS)) failInput(`invalid assertion in ${label}`);
      return { id: assertSafeId(a.id, `${label}.assertions.id`), passed: assertBool(a.passed, `${label}.assertions.passed`), reason: assertSafeId(a.reason, `${label}.assertions.reason`) };
    }),
  };
}

function parseCandidateRun(raw) {
  if (!hasExactKeys(raw, CANDIDATE_RUN_KEYS) || !hasExactKeys(raw.targetWitness, TARGET_WITNESS_KEYS)) failInput('invalid candidateRun schema');
  const priorRegressions = assertArray(raw.priorRegressions, 'candidateRun.priorRegressions').map((reg) => {
    if (!hasExactKeys(reg, PRIOR_REG_KEYS) || !RUN_STATUSES.has(reg.status) || !hasExactKeys(reg.probe, PROBE_KEYS) || !PROBE_STATUSES.has(reg.probe.status)) {
      failInput('invalid priorRegressions item');
    }
    return {
      proposalId: assertSafeId(reg.proposalId, 'priorRegressions.proposalId'),
      bindingDigest: assertSha256(reg.bindingDigest, 'priorRegressions.bindingDigest'),
      witnessId: assertSafeId(reg.witnessId, 'priorRegressions.witnessId'),
      witnessDigest: assertSha256(reg.witnessDigest, 'priorRegressions.witnessDigest'),
      candidateSnapshotDigest: assertSha256(reg.candidateSnapshotDigest, 'priorRegressions.candidateSnapshotDigest'),
      status: reg.status,
      probe: {
        status: reg.probe.status,
        reason: assertSafeId(reg.probe.reason, 'priorRegressions.probe.reason'),
        exitCode: assertInt(reg.probe.exitCode, 'priorRegressions.probe.exitCode', { min: 0, nullable: true }),
        observed: parseObserved(reg.probe.observed, 'priorRegressions.probe.observed'),
      },
    };
  });
  return {
    proposalId: assertSafeId(raw.proposalId, 'candidateRun.proposalId'),
    proposalDigest: assertSha256(raw.proposalDigest, 'candidateRun.proposalDigest'),
    targetSkillSubtree: assertSubtree(raw.targetSkillSubtree, 'candidateRun.targetSkillSubtree'),
    baselineSnapshotDigest: assertSha256(raw.baselineSnapshotDigest, 'candidateRun.baselineSnapshotDigest'),
    candidateSnapshotDigest: assertSha256(raw.candidateSnapshotDigest, 'candidateRun.candidateSnapshotDigest'),
    installedSkillsDigestBefore: assertSha256(raw.installedSkillsDigestBefore, 'candidateRun.installedSkillsDigestBefore'),
    installedSkillsDigestAfter: assertSha256(raw.installedSkillsDigestAfter, 'candidateRun.installedSkillsDigestAfter'),
    author: assertSafeId(raw.author, 'candidateRun.author'),
    developer: assertSafeId(raw.developer, 'candidateRun.developer'),
    evaluatedOn: assertDate(raw.evaluatedOn, 'candidateRun.evaluatedOn'),
    epoch: assertInt(raw.epoch, 'candidateRun.epoch'),
    priorRegressions,
    targetWitness: {
      caseId: assertSafeId(raw.targetWitness.caseId, 'targetWitness.caseId'),
      witnessId: assertSafeId(raw.targetWitness.witnessId, 'targetWitness.witnessId'),
      witnessDigest: assertSha256(raw.targetWitness.witnessDigest, 'targetWitness.witnessDigest'),
      author: assertSafeId(raw.targetWitness.author, 'targetWitness.author'),
      baseline: parseTargetRun(raw.targetWitness.baseline, 'targetWitness.baseline'),
      candidate: parseTargetRun(raw.targetWitness.candidate, 'targetWitness.candidate'),
    },
  };
}

function addIssue(issueMap, issue) {
  const key = canonicalJson(issue);
  if (!issueMap.has(key)) issueMap.set(key, issue);
}

// Independently derive 11F historical anchor probe outcome from observed invariants (never trust caller flags).
function evaluateAnchorProbe(anchorId, probe) {
  if (probe.exitCode !== 0) {
    return { derivedStatus: 'inconclusive', derivedReason: 'process-error', crashed: true, claimMismatch: probe.status !== 'inconclusive' };
  }
  if (probe.observed === null || probe.status === 'inconclusive') {
    const crashed = probe.reason === 'process-error' || probe.reason === 'crash' || probe.reason === 'timeout';
    return { derivedStatus: 'inconclusive', derivedReason: probe.reason, crashed, claimMismatch: probe.observed === null && probe.status !== 'inconclusive' };
  }
  if (anchorId === 'timing-basis-label' && probe.observed.kind === 'timing') {
    const o = probe.observed.value;
    const ok = o.schemaVersion === 2 && o.verdict === 'eligible' && o.elapsedMs.absoluteA === TIMING_UNION_A
      && o.elapsedMs.absoluteB === TIMING_UNION_B && o.elapsedMs.unavailableReason === null
      && o.gateElapsedMs.absoluteA === TIMING_UNION_A && o.gateElapsedMs.absoluteB === TIMING_UNION_B
      && o.gateElapsedMs.basis === TIMING_FIXED_BASIS;
    if (ok && o.elapsedMs.basis === TIMING_FIXED_BASIS) {
      return { derivedStatus: 'pass', derivedReason: 'matched-repaired-behavior', crashed: false, claimMismatch: probe.status !== 'pass' || probe.reason !== 'matched-repaired-behavior' };
    }
    if (ok && o.elapsedMs.basis === TIMING_REGRESSION_BASIS) {
      return { derivedStatus: 'expected-failure', derivedReason: 'reproduced-expected-regression', crashed: false, claimMismatch: probe.status !== 'expected-failure' || probe.reason !== 'reproduced-expected-regression' };
    }
  }
  if (anchorId === 'lesson-subject-matching' && probe.observed.kind === 'lessons') {
    const { subjectQuery: sq, adviceOnlyQuery: aq } = probe.observed.value;
    const subjOk = sq && sq.status === 'ok' && sq.reason === 'selected' && sq.overBudgetId === null
      && Array.isArray(sq.lessonIds) && sq.lessonIds.length === 1 && sq.lessonIds[0] === LESSON_EXPECTED_ID;
    if (subjOk && aq && aq.status === 'ok' && aq.overBudgetId === null && Array.isArray(aq.lessonIds)) {
      if (aq.reason === 'no-match' && aq.lessonIds.length === 0) {
        return { derivedStatus: 'pass', derivedReason: 'matched-repaired-behavior', crashed: false, claimMismatch: probe.status !== 'pass' || probe.reason !== 'matched-repaired-behavior' };
      }
      if (aq.reason === 'selected' && aq.lessonIds.length === 1 && aq.lessonIds[0] === LESSON_EXPECTED_ID) {
        return { derivedStatus: 'expected-failure', derivedReason: 'reproduced-expected-regression', crashed: false, claimMismatch: probe.status !== 'expected-failure' || probe.reason !== 'reproduced-expected-regression' };
      }
    }
  }
  return { derivedStatus: 'inconclusive', derivedReason: 'unexpected-behavior', crashed: false, claimMismatch: true };
}

const SELF_REPORTED_RUN_FIELDS = Object.freeze([
  'candidateRun.priorRegressions[].candidateSnapshotDigest',
  'candidateRun.targetWitness.baseline.assertions',
  'candidateRun.targetWitness.baseline.crashed',
  'candidateRun.targetWitness.candidate.assertions',
  'candidateRun.targetWitness.candidate.crashed',
]);

const buildLimitations = (installedSkillsModified, externalPinning = 'default_synthetic_v1_pinned_scope_digest') => ({
  syntheticOfflineHarnessOnly: true,
  empiricalStudyResult: false,
  formalStudiesAvailable: false,
  externalPinning,
  executedVerification: false,
  selfReportedRunFields: [...SELF_REPORTED_RUN_FIELDS],
  installedSkillsModified,
  externalGitInvoked: false,
  networkInvoked: false,
});

function verifyInventoryReadiness(invReport, commitment, externalScope, issueMap) {
  const byId = new Map(invReport.proposals.map((p) => [p.id, p]));
  const ids = invReport.identities;
  const exactIds =
    arraysEqual(ids.allIds, EXPECTED_ALL_13A_IDS) &&
    arraysEqual(ids.eligibleIds, EXPECTED_ELIGIBLE_13A_IDS) &&
    arraysEqual(ids.excludedIds, EXPECTED_EXCLUDED_13A_IDS) &&
    arraysEqual(ids.creditedRepairIds, EXPECTED_ELIGIBLE_13A_IDS) &&
    [ids.incompleteIds, ids.notFixedIds, ids.withdrawnCreditIds, ids.missingReceiptIds, ids.duplicateReceiptIds, ids.unexpectedReceiptIds].every((a) => a.length === 0);
  const bothCredited = EXPECTED_ELIGIBLE_13A_IDS.every((id) => {
    const p = byId.get(id);
    return p && p.status === 'credited-repair' && p.credited && !p.creditWithdrawn
      && typeof p.bindingDigest === 'string' && p.witnessBinding?.witnessIdentityMatched === true;
  });
  const g = invReport.gates;
  const gatesOk = invReport.status === 'measured' && invReport.passed && invReport.issues.length === 0
    && g.readyFor13B && g.inventorySnapshotVerified && g.inventoryIdSetComplete
    && g.sourcesVerified && g.regressionSuiteVerified && g.eligibleEvidenceComplete && g.completeInventoryClaimAllowed
    && invReport.inventory.inventoryDigestPinned && invReport.inventory.actualInventoryDigest === REFERENCE_INVENTORY_V1_DIGEST;
  const commitmentRecMatched = invReport.reconciliationDigest !== null && invReport.reconciliationDigest === commitment.inventoryReconciliationDigest;
  const externalRecMatched = invReport.reconciliationDigest !== null
    && commitment.inventoryReconciliationDigest === externalScope.inventoryReconciliationDigest
    && invReport.reconciliationDigest === externalScope.inventoryReconciliationDigest;
  const reconciliationDigestMatched = commitmentRecMatched && externalRecMatched;

  if (!gatesOk || !exactIds || !bothCredited) {
    addIssue(issueMap, { code: 'inventory_not_ready_for_13b', inventoryIssueCount: invReport.issues.length });
  } else {
    if (!commitmentRecMatched) addIssue(issueMap, { code: 'inventory_reconciliation_digest_mismatch' });
    if (!externalRecMatched) addIssue(issueMap, { code: 'external_reconciliation_digest_mismatch' });
  }
  const uniqRegIds = [...new Set(commitment.priorRegressionIds)].sort(compareAscii);
  const regIdsOk = uniqRegIds.length === commitment.priorRegressionIds.length && arraysEqual(uniqRegIds, EXPECTED_ELIGIBLE_13A_IDS);
  if (!regIdsOk) addIssue(issueMap, { code: 'commitment_prior_regression_set_mismatch' });

  return { byId, reconciliationDigestMatched, ready: gatesOk && exactIds && bothCredited && reconciliationDigestMatched && regIdsOk };
}

function verifyPriorRegressions(candidateRun, commitment, invProposalsById, issueMap) {
  const regByExactId = new Map();
  const seenLower = new Set();
  const dupIds = new Set();
  let hasUnexpected = false;
  for (const reg of candidateRun.priorRegressions) {
    const norm = reg.proposalId.toLowerCase();
    if (seenLower.has(norm)) {
      dupIds.add(reg.proposalId);
      addIssue(issueMap, { code: 'duplicate_prior_regression', proposalId: reg.proposalId });
    } else {
      seenLower.add(norm);
    }
    if (!EXPECTED_ELIGIBLE_13A_IDS.includes(reg.proposalId)) {
      hasUnexpected = true;
      addIssue(issueMap, { code: 'unexpected_prior_regression', proposalId: reg.proposalId });
    } else if (!regByExactId.has(reg.proposalId)) {
      regByExactId.set(reg.proposalId, reg);
    }
  }
  const results = [];
  let passedCount = 0;
  let lossCount = 0;
  let allOk = !hasUnexpected && dupIds.size === 0 && candidateRun.priorRegressions.length === EXPECTED_ELIGIBLE_13A_IDS.length;
  let evidenceValid = allOk;

  for (const id of EXPECTED_ELIGIBLE_13A_IDS) {
    const reg = regByExactId.get(id) ?? null;
    const invP = invProposalsById.get(id) ?? null;
    if (!reg) {
      allOk = false;
      evidenceValid = false;
      addIssue(issueMap, { code: 'missing_prior_regression', proposalId: id });
      results.push({ proposalId: id, status: 'missing', passed: false });
      continue;
    }
    let ok = true;
    let rowEvidenceValid = true;
    if (reg.candidateSnapshotDigest !== commitment.candidateSnapshotDigest) {
      ok = false;
      rowEvidenceValid = false;
      addIssue(issueMap, { code: 'regression_candidate_binding_mismatch', proposalId: id });
    }
    if (!invP || !invP.bindingDigest || reg.bindingDigest !== invP.bindingDigest
      || reg.witnessId !== invP.witnessBinding?.witnessId || reg.witnessDigest !== invP.witnessBinding?.witnessDigest) {
      ok = false;
      rowEvidenceValid = false;
      addIssue(issueMap, { code: 'prior_regression_binding_mismatch', proposalId: id });
    }
    if (reg.status === 'pending') { ok = false; rowEvidenceValid = false; addIssue(issueMap, { code: 'pending_regression_evidence', proposalId: id }); }
    else if (reg.status === 'inconclusive') { ok = false; rowEvidenceValid = false; addIssue(issueMap, { code: 'inconclusive_regression_evidence', proposalId: id }); }

    const pe = evaluateAnchorProbe(id, reg.probe);
    if (pe.crashed) { ok = false; rowEvidenceValid = false; addIssue(issueMap, { code: 'regression_probe_crash', proposalId: id }); }
    else if (pe.derivedStatus === 'expected-failure') { ok = false; lossCount += 1; addIssue(issueMap, { code: 'prior_regression_loss', proposalId: id }); }
    else if (pe.derivedStatus !== 'pass') { ok = false; rowEvidenceValid = false; addIssue(issueMap, { code: 'inconclusive_regression_evidence', proposalId: id }); }
    if (pe.claimMismatch) {
      ok = false;
      if (pe.derivedStatus !== 'expected-failure') rowEvidenceValid = false;
      addIssue(issueMap, { code: 'regression_claim_mismatch', proposalId: id });
    }

    if (!rowEvidenceValid) evidenceValid = false;
    if (ok) passedCount += 1;
    else allOk = false;
    results.push({ proposalId: id, status: reg.status, derivedStatus: pe.derivedStatus, passed: ok });
  }
  return {
    allOk,
    evidenceValid,
    measuredNegative: evidenceValid && lossCount > 0,
    passedCount,
    lossCount,
    results,
  };
}

function verifyTargetWitness(candidateRun, commitment, revealed, issueMap) {
  const tf = commitment.targetFailure;
  const tw = candidateRun.targetWitness;
  let witnessOk = true;
  let unseenOk = true;

  if (tw.caseId !== tf.caseId || tw.witnessId !== tf.witnessId || tw.witnessDigest !== tf.witnessDigest) {
    witnessOk = false;
    addIssue(issueMap, { code: 'target_witness_binding_mismatch' });
  }
  if (ANCHOR_WITNESS_IDS.has(tw.witnessId.toLowerCase()) || ANCHOR_WITNESS_DIGESTS.has(tw.witnessDigest)) {
    witnessOk = false;
    addIssue(issueMap, { code: 'reused_historical_anchor_witness' });
  }
  if (revealed.witnessDigests.has(tw.witnessDigest) || revealed.checkDigests.has(tw.witnessDigest)
    || revealed.caseIds.has(tw.caseId.toLowerCase()) || revealed.caseIds.has(tw.witnessId.toLowerCase())) {
    witnessOk = false;
    unseenOk = false;
    addIssue(issueMap, { code: 'reused_revealed_witness', caseId: tw.caseId });
  }

  const targetIds = new Set(tf.targetAssertionIds);
  const invariantIds = new Set(tf.invariantAssertionIds);
  const expectedIds = [...new Set([...tf.targetAssertionIds, ...tf.invariantAssertionIds])].sort(compareAscii);
  if (tf.targetAssertionIds.length === 0 || targetIds.size !== tf.targetAssertionIds.length
    || invariantIds.size !== tf.invariantAssertionIds.length || tf.invariantAssertionIds.some((id) => targetIds.has(id))) {
    witnessOk = false;
    addIssue(issueMap, { code: 'invalid_target_assertion_contract' });
  }

  const checkRun = (run, snap, slot) => {
    let valid = true;
    if (run.snapshotDigest !== snap) { valid = false; addIssue(issueMap, { code: 'target_witness_snapshot_mismatch', slot }); }
    if (run.status === 'pending') { valid = false; addIssue(issueMap, { code: 'pending_target_evidence', slot }); }
    else if (run.status === 'inconclusive') { valid = false; addIssue(issueMap, { code: 'inconclusive_target_evidence', slot }); }
    if (run.crashed || run.exitCode !== 0) { valid = false; addIssue(issueMap, { code: 'target_witness_crash', slot }); }
    const byId = new Map();
    for (const a of run.assertions) {
      if (byId.has(a.id)) { valid = false; addIssue(issueMap, { code: 'duplicate_target_assertion', slot, assertionId: a.id }); }
      else byId.set(a.id, a);
    }
    if (!arraysEqual([...byId.keys()].sort(compareAscii), expectedIds)) {
      valid = false;
      addIssue(issueMap, { code: 'target_assertion_set_mismatch', slot });
    }
    return { valid, byId };
  };

  const base = checkRun(tw.baseline, commitment.baselineSnapshotDigest, 'baseline');
  const cand = checkRun(tw.candidate, commitment.candidateSnapshotDigest, 'candidate');

  let baseRepro = base.valid;
  if (base.valid) {
    for (const id of invariantIds) {
      if (!base.byId.get(id)?.passed) { baseRepro = false; addIssue(issueMap, { code: 'baseline_invariant_failure', assertionId: id }); }
    }
    for (const id of targetIds) {
      const a = base.byId.get(id);
      if (!a) baseRepro = false;
      else if (a.passed) { baseRepro = false; addIssue(issueMap, { code: 'passing_baseline_target_witness', assertionId: id }); }
      else if (a.reason !== tf.expectedFailureReason) { baseRepro = false; addIssue(issueMap, { code: 'wrong_baseline_failure_reason', assertionId: id }); }
    }
    if (tw.baseline.failureReason !== tf.expectedFailureReason || tw.baseline.passReason !== null) {
      baseRepro = false;
      if (![...issueMap.values()].some((i) => i.code === 'passing_baseline_target_witness')) addIssue(issueMap, { code: 'wrong_baseline_failure_reason' });
    }
  }

  let candPass = cand.valid;
  if (cand.valid) {
    for (const id of invariantIds) {
      if (!cand.byId.get(id)?.passed) { candPass = false; addIssue(issueMap, { code: 'target_invariant_regression', assertionId: id }); }
    }
    for (const id of targetIds) {
      const a = cand.byId.get(id);
      if (!a || !a.passed) { candPass = false; addIssue(issueMap, { code: 'target_failure_not_repaired', assertionId: id }); }
      else if (a.reason !== tf.expectedPassReason) { candPass = false; addIssue(issueMap, { code: 'wrong_candidate_pass_reason', assertionId: id }); }
    }
    if (tw.candidate.failureReason !== null || tw.candidate.passReason !== tf.expectedPassReason) {
      candPass = false;
      if (![...issueMap.values()].some((i) => i.code === 'target_failure_not_repaired')) addIssue(issueMap, { code: 'wrong_candidate_pass_reason' });
    }
  }

  if (base.valid && cand.valid && baseRepro && !candPass) {
    const canonicalBehavior = (run) => canonicalJson({
      status: run.status,
      exitCode: run.exitCode,
      crashed: run.crashed,
      failureReason: run.failureReason,
      passReason: run.passReason,
      assertions: [...run.assertions].sort((a, b) => compareAscii(a.id, b.id)),
    });
    if (canonicalBehavior(tw.baseline) === canonicalBehavior(tw.candidate)) {
      addIssue(issueMap, { code: 'equivalent_candidate_result' });
    }
  }

  const evidenceValid = witnessOk && baseRepro && cand.valid;
  return {
    baselineReproducedFailure: baseRepro,
    candidatePassedTarget: candPass,
    repaired: witnessOk && baseRepro && candPass,
    unseenOk,
    evidenceValid,
    measuredNegative: evidenceValid && !candPass,
  };
}

export function evaluateProposalScreen(rawInput, options = undefined) {
  const { expectedExternalScopeDigest } = parseEvaluateOptions(options);
  assertNoPrototypeKeys(rawInput);
  if (!isPlainObject(rawInput)) failInput('root must be a JSON object');

  // Form 1: Explicit upstream withheld receipt refusal.
  if (hasExactKeys(rawInput, WITHHELD_KEYS)) {
    const version = assertInt(rawInput.version, 'version', { min: 1, max: 1 });
    if (rawInput.status !== 'withheld') failInput('unsupported withheld status');
    const receiptDigest = assertSha256(rawInput.receiptDigest, 'receiptDigest');
    return {
      version, policy: SCREEN_POLICY_ID, status: 'withheld', passed: false, decision: 'withheld',
      advisoryProposal: false, adoptionAuthorized: false, receiptDigest,
      reason: 'upstream_receipt_withheld', limitations: buildLimitations(false, 'not_applicable_upstream_withheld'),
      issues: [{ code: 'upstream_receipt_withheld', receiptDigest }],
    };
  }

  // Form 2: Controlled 13B candidate screen.
  if (!hasExactKeys(rawInput, ROOT_KEYS)) failInput('invalid top-level schema');
  const version = assertInt(rawInput.version, 'version', { min: 1, max: 1 });
  const expectedCommitmentDigest = assertSha256(rawInput.commitmentDigest, 'commitmentDigest');
  const commitment = validateCommitment(rawInput.commitment);
  const externalScope = parseExternalScope(rawInput.externalScope);
  if (!isPlainObject(rawInput.inventoryInput) || !isPlainObject(rawInput.sealInput)) failInput('inventoryInput and sealInput must be objects');
  const baselineRows = parseRows(rawInput.baseline, 'baseline');
  const candidateRows = parseRows(rawInput.candidate, 'candidate');
  const candidateRun = parseCandidateRun(rawInput.candidateRun);

  let invReport;
  try { invReport = evaluateProposalInventory(rawInput.inventoryInput); }
  catch (err) { if (err instanceof InvalidInventoryInputError) failInput('invalid inventoryInput'); throw err; }

  let originalSeal;
  try { originalSeal = evaluateSeal(rawInput.sealInput); }
  catch (err) { if (err instanceof InvalidSealInputError) failInput('invalid sealInput'); throw err; }

  const issueMap = new Map();

  // 1. Commitment digest pin (both payload commitmentDigest and externalScope freeze).
  const actualCommitmentDigest = computeCommitmentDigest(commitment);
  const payloadCommitmentMatched = actualCommitmentDigest === expectedCommitmentDigest;
  const externalCommitmentMatched = expectedCommitmentDigest === externalScope.commitmentDigest
    && actualCommitmentDigest === externalScope.commitmentDigest;
  const commitmentDigestMatched = payloadCommitmentMatched && externalCommitmentMatched;
  if (!payloadCommitmentMatched) addIssue(issueMap, { code: 'commitment_digest_mismatch' });
  if (!externalCommitmentMatched) addIssue(issueMap, { code: 'external_commitment_digest_mismatch' });

  // 2. External scope & date/epoch checks (pinned by default to approved synthetic v1 digest; fail closed on mismatch).
  const externalScopeDigest = computeExternalScopeDigest(externalScope);
  const usingExplicitPin = expectedExternalScopeDigest !== null;
  const activeExternalScopePin = usingExplicitPin
    ? expectedExternalScopeDigest
    : APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST;
  let externalPinning;
  let scopeAuthorized = true;
  if (externalScopeDigest === activeExternalScopePin) {
    externalPinning = usingExplicitPin
      ? 'coordinator_pinned_external_scope_digest'
      : 'default_synthetic_v1_pinned_scope_digest';
  } else {
    externalPinning = usingExplicitPin
      ? 'coordinator_pin_mismatch'
      : 'default_synthetic_v1_pin_mismatch';
    scopeAuthorized = false;
    addIssue(issueMap, { code: 'external_scope_pin_mismatch' });
  }
  if (externalScope.mode !== ALLOWED_SCOPE_MODE) { scopeAuthorized = false; addIssue(issueMap, { code: 'unsupported_scope_mode', mode: externalScope.mode }); }
  if (!externalScope.authorized) { scopeAuthorized = false; addIssue(issueMap, { code: 'scope_not_authorized' }); }
  if (externalScope.allowedPool !== SCREEN_POOL || commitment.pool !== SCREEN_POOL) { scopeAuthorized = false; addIssue(issueMap, { code: 'disallowed_scope_pool', pool: commitment.pool }); }
  if (commitment.scopeRef !== externalScope.scopeRef || commitment.scopeAuthorizedOn !== externalScope.authorizedOn) { scopeAuthorized = false; addIssue(issueMap, { code: 'scope_binding_mismatch' }); }
  if (commitment.epoch < externalScope.minEpoch) { scopeAuthorized = false; addIssue(issueMap, { code: 'stale_commitment_epoch' }); }
  if (commitment.frozenOn < externalScope.authorizedOn) { scopeAuthorized = false; addIssue(issueMap, { code: 'stale_commitment_date' }); }
  if (commitment.frozenOn < invReport.inventory.approvedOn) { scopeAuthorized = false; addIssue(issueMap, { code: 'commitment_predates_inventory' }); }
  if (candidateRun.epoch !== commitment.epoch) addIssue(issueMap, { code: 'stale_candidate_epoch' });
  if (candidateRun.evaluatedOn < commitment.frozenOn) addIssue(issueMap, { code: 'stale_candidate_date' });

  // 3. Stage 13A readiness (gates.readyFor13B, exact identities, credited repairs, externally pinned digest).
  const invCheck = verifyInventoryReadiness(invReport, commitment, externalScope, issueMap);

  // 4. Original Stage 16A seal & baseline pinning (commitment + externalScope; never read cases/truth if unsealed or unpinned).
  const commitmentManifestMatched = originalSeal.sealed && originalSeal.manifestDigest === commitment.manifestDigest;
  const externalManifestMatched = originalSeal.sealed
    && commitment.manifestDigest === externalScope.manifestDigest
    && originalSeal.manifestDigest === externalScope.manifestDigest;
  const manifestDigestMatched = commitmentManifestMatched && externalManifestMatched;
  const commitmentPoolMatched = manifestDigestMatched && originalSeal.poolDigests?.[SCREEN_POOL] === commitment.poolDigest;
  const externalPoolMatched = manifestDigestMatched
    && commitment.poolDigest === externalScope.poolDigest
    && originalSeal.poolDigests?.[SCREEN_POOL] === externalScope.poolDigest;
  const poolDigestMatched = commitmentPoolMatched && externalPoolMatched;
  if (!originalSeal.sealed) {
    addIssue(issueMap, { code: 'unsafe_seal', sealIssueCount: originalSeal.issues.length });
  } else {
    if (!commitmentManifestMatched) addIssue(issueMap, { code: 'manifest_digest_mismatch' });
    if (!externalManifestMatched) addIssue(issueMap, { code: 'external_manifest_digest_mismatch' });
    if (manifestDigestMatched) {
      if (!commitmentPoolMatched) addIssue(issueMap, { code: 'pool_digest_mismatch', pool: SCREEN_POOL });
      if (!externalPoolMatched) addIssue(issueMap, { code: 'external_pool_digest_mismatch', pool: SCREEN_POOL });
    }
  }

  let actualBaselineDigest = null;
  if (baselineRows.every((r) => typeof r.steps === 'number' && r.steps <= r.budget)) {
    try { actualBaselineDigest = baselineDigest(baselineRows); } catch { actualBaselineDigest = null; }
  }
  const commitmentBaselineMatched = actualBaselineDigest !== null && actualBaselineDigest === commitment.baselineDigest;
  const externalBaselineMatched = actualBaselineDigest !== null
    && commitment.baselineDigest === externalScope.baselineDigest
    && actualBaselineDigest === externalScope.baselineDigest;
  const baselineDigestMatched = commitmentBaselineMatched && externalBaselineMatched;
  if (!commitmentBaselineMatched) addIssue(issueMap, { code: 'baseline_digest_mismatch' });
  if (!externalBaselineMatched) addIssue(issueMap, { code: 'external_baseline_digest_mismatch' });
  const sealVerified = originalSeal.sealed && manifestDigestMatched && poolDigestMatched && baselineDigestMatched;

  // 5. Role separation (holdout author, checker/writer, label reviewers, auditors, custodian, witness author).
  let rolesSeparated = true;
  const proposalActors = [
    commitment.roles.proposalAuthor,
    commitment.roles.candidateDeveloper,
    candidateRun.author,
    candidateRun.developer,
  ].map((s) => s.toLowerCase());
  const witnessAuthors = [
    commitment.roles.witnessAuthor,
    candidateRun.targetWitness.author,
  ].map((s) => s.toLowerCase());
  const sealRoles = isPlainObject(originalSeal.roles) ? originalSeal.roles : null;
  const sealAuthor = typeof sealRoles?.author === 'string' ? sealRoles.author : null;
  const sealWriter = typeof sealRoles?.writer === 'string' ? sealRoles.writer : null;
  const sealCustodian = typeof sealRoles?.custodian === 'string' ? sealRoles.custodian : null;
  const sealDeveloperRaw = typeof sealRoles?.developer === 'string' ? sealRoles.developer : null;
  if (!sealAuthor || !sealWriter || !sealCustodian || !sealDeveloperRaw
    || commitment.roles.holdoutAuthor !== sealAuthor || commitment.roles.custodian !== sealCustodian
    || candidateRun.author !== commitment.roles.proposalAuthor || candidateRun.developer !== commitment.roles.candidateDeveloper
    || candidateRun.targetWitness.author !== commitment.roles.witnessAuthor) {
    rolesSeparated = false;
    addIssue(issueMap, { code: 'role_binding_mismatch' });
  }
  const holdoutAuthors = new Set(
    [sealAuthor, commitment.roles.holdoutAuthor].filter((v) => typeof v === 'string').map((v) => v.toLowerCase()),
  );
  const sealLabelReviewers = (Array.isArray(originalSeal.reviewers) ? originalSeal.reviewers : [])
    .filter((r) => typeof r === 'string')
    .map((r) => r.toLowerCase());
  const sealAuditors = (Array.isArray(originalSeal.audit?.auditors) ? originalSeal.audit.auditors : [])
    .filter((a) => typeof a?.reviewer === 'string')
    .map((a) => a.reviewer.toLowerCase());
  const sealWriters = sealWriter ? [sealWriter.toLowerCase()] : [];
  const sealCustodians = [sealCustodian, commitment.roles.custodian]
    .filter((v) => typeof v === 'string')
    .map((v) => v.toLowerCase());
  const sealDeveloper = sealDeveloperRaw ? sealDeveloperRaw.toLowerCase() : null;

  if (proposalActors.some((a) => holdoutAuthors.has(a))) {
    rolesSeparated = false;
    addIssue(issueMap, { code: 'shared_holdout_author' });
  }
  if (proposalActors.some((a) => witnessAuthors.includes(a)) || (sealDeveloper !== null && witnessAuthors.some((a) => a === sealDeveloper))) {
    rolesSeparated = false;
    addIssue(issueMap, { code: 'shared_witness_author' });
  }
  const sealProtectedForProposal = new Set([...sealWriters, ...sealCustodians, ...sealLabelReviewers, ...sealAuditors]);
  const sealProtectedForWitness = new Set([...holdoutAuthors, ...sealWriters, ...sealCustodians, ...sealLabelReviewers, ...sealAuditors]);
  if (proposalActors.some((a) => sealProtectedForProposal.has(a)) || witnessAuthors.some((a) => sealProtectedForWitness.has(a))) {
    rolesSeparated = false;
    addIssue(issueMap, { code: 'role_separation_violation' });
  }

  // 6. Candidate binding & installed-skills integrity.
  let candidateBound = candidateRun.epoch === commitment.epoch && candidateRun.evaluatedOn >= commitment.frozenOn;
  if (candidateRun.proposalId !== commitment.proposalId || candidateRun.proposalDigest !== commitment.proposalDigest || candidateRun.targetSkillSubtree !== commitment.targetSkillSubtree) {
    candidateBound = false;
    addIssue(issueMap, { code: 'proposal_binding_mismatch' });
  }
  if (candidateRun.baselineSnapshotDigest !== commitment.baselineSnapshotDigest) { candidateBound = false; addIssue(issueMap, { code: 'baseline_snapshot_mismatch' }); }
  if (candidateRun.candidateSnapshotDigest !== commitment.candidateSnapshotDigest) { candidateBound = false; addIssue(issueMap, { code: 'changed_candidate' }); }
  if (commitment.candidateSnapshotDigest === commitment.baselineSnapshotDigest) { candidateBound = false; addIssue(issueMap, { code: 'candidate_unchanged_snapshot' }); }
  const installedSkillsModified = candidateRun.installedSkillsDigestBefore !== commitment.installedSkillsDigest
    || candidateRun.installedSkillsDigestAfter !== commitment.installedSkillsDigest;
  if (installedSkillsModified) { candidateBound = false; addIssue(issueMap, { code: 'installed_skills_modified' }); }

  // 7. Exact prior regression suite & fresh executable target witness.
  const regCheck = verifyPriorRegressions(candidateRun, commitment, invCheck.byId, issueMap);
  const revealed = {
    pools: new Set(externalScope.revealedPools.map((p) => p.toLowerCase())),
    poolDigests: new Set(externalScope.revealedPoolDigests),
    caseIds: new Set(externalScope.revealedCaseIds.map((id) => id.toLowerCase())),
    checkDigests: new Set(externalScope.revealedCheckDigests),
    witnessDigests: new Set(externalScope.revealedWitnessDigests),
  };
  const twCheck = verifyTargetWitness(candidateRun, commitment, revealed, issueMap);
  let targetWitnessRepaired = twCheck.repaired;
  let unseenEvidenceVerified = twCheck.unseenOk;

  // 8. Pool 13B isolation, pending-evidence checks, unseen-case checks, commitment case binding & in-memory 16B projection.
  let poolIsolated = true;
  let holdoutCasesBound = false;
  let hasPendingHoldoutEvidence = false;
  let hasInvalidHoldoutRow = false;
  let hasIncompleteOrDuplicateHoldout = false;
  const exposedReservedPoolsSet = new Set();
  let hasOutOfPoolRow = false;
  let driftReport = null;

  for (const [arm, rows] of [['baseline', baselineRows], ['candidate', candidateRows]]) {
    for (const row of rows) {
      if (row.steps === null || row.steps === 'unknown') {
        hasPendingHoldoutEvidence = true;
        addIssue(issueMap, { code: 'pending_holdout_evidence', arm, caseId: row.id, repeat: row.repeat });
      }
    }
  }

  if (originalSeal.sealed && manifestDigestMatched) {
    const allCasesById = new Map();
    const allCasesByLowerId = new Map();
    const checkDigestToCase = new Map();
    const pool13BById = new Map();
    const pool13BCases = [];
    for (const c of rawInput.sealInput.cases) {
      const entry = {
        id: c.id,
        pool: c.pool,
        budget: assertInt(c.budget, 'sealInput.cases.budget'),
        rawCheckDigest: sha256Hex(c.check),
      };
      allCasesById.set(entry.id, entry);
      allCasesByLowerId.set(entry.id.toLowerCase(), entry);
      checkDigestToCase.set(entry.rawCheckDigest, entry);
      if (entry.pool === SCREEN_POOL) {
        pool13BById.set(entry.id, entry);
        pool13BCases.push(entry);
      }
    }
    pool13BCases.sort((a, b) => compareAscii(a.id, b.id));

    const tw = candidateRun.targetWitness;
    if (allCasesByLowerId.has(tw.caseId.toLowerCase()) || checkDigestToCase.has(tw.witnessDigest)) {
      unseenEvidenceVerified = false;
      targetWitnessRepaired = false;
      addIssue(issueMap, { code: 'target_witness_overlaps_holdout_pool', caseId: tw.caseId });
    }
    if (revealed.pools.has(SCREEN_POOL.toLowerCase()) || (originalSeal.poolDigests?.[SCREEN_POOL] && revealed.poolDigests.has(originalSeal.poolDigests[SCREEN_POOL]))) {
      unseenEvidenceVerified = false;
      addIssue(issueMap, { code: 'reused_revealed_pool', pool: SCREEN_POOL });
    }
    for (const c of pool13BCases) {
      if (revealed.caseIds.has(c.id.toLowerCase()) || revealed.checkDigests.has(c.rawCheckDigest)) {
        unseenEvidenceVerified = false;
        addIssue(issueMap, { code: 'reused_revealed_case', caseId: c.id });
      }
    }

    const expectedHoldout = pool13BCases.map((c) => ({ id: c.id, checkDigest: c.rawCheckDigest, repeats: [...REQUIRED_REPEATS] }));
    holdoutCasesBound = canonicalJson(expectedHoldout) === canonicalJson(canonicalizeCommitment(commitment).holdoutCases);
    if (!holdoutCasesBound) addIssue(issueMap, { code: 'holdout_case_binding_mismatch', pool: SCREEN_POOL });

    const armMaps = {
      baseline: new Map(),
      candidate: new Map(),
    };
    const pairKey = (id, repeat) => `${id}\0${repeat}`;

    for (const [arm, rows] of [['baseline', baselineRows], ['candidate', candidateRows]]) {
      const byKey = armMaps[arm];
      for (const row of rows) {
        const exactIdCase = allCasesById.get(row.id) ?? null;
        const idCase = exactIdCase ?? allCasesByLowerId.get(row.id.toLowerCase()) ?? null;
        const digCase = checkDigestToCase.get(row.checkDigest) ?? null;
        let rowOutOfPool = false;
        if (idCase && idCase.pool !== SCREEN_POOL) {
          rowOutOfPool = true;
          poolIsolated = false; hasOutOfPoolRow = true; exposedReservedPoolsSet.add(idCase.pool);
          addIssue(issueMap, { code: 'reserved_pool_exposure', pool: idCase.pool, retirementRequired: true });
          addIssue(issueMap, { code: 'out_of_pool_case', arm, caseId: row.id, repeat: row.repeat, pool: idCase.pool });
        }
        if (digCase && digCase.pool !== SCREEN_POOL) {
          rowOutOfPool = true;
          poolIsolated = false; hasOutOfPoolRow = true; exposedReservedPoolsSet.add(digCase.pool);
          addIssue(issueMap, { code: 'reserved_pool_exposure', pool: digCase.pool, retirementRequired: true });
          if (!idCase || idCase.pool === SCREEN_POOL || digCase.pool !== idCase.pool) {
            addIssue(issueMap, { code: 'out_of_pool_case', arm, caseId: row.id, repeat: row.repeat, pool: digCase.pool });
          }
        }
        if (!rowOutOfPool) {
          const sealedCase = pool13BById.get(row.id) ?? null;
          if (!sealedCase) {
            hasInvalidHoldoutRow = true;
            addIssue(issueMap, { code: 'unknown_case', arm, caseId: row.id, repeat: row.repeat });
            if (digCase && digCase.pool === SCREEN_POOL && digCase.id !== row.id) {
              addIssue(issueMap, { code: 'swapped_case_id', arm, caseId: row.id, matchedCaseId: digCase.id, repeat: row.repeat });
            }
          } else {
            const key = pairKey(row.id, row.repeat);
            const list = byKey.get(key) ?? [];
            list.push(row);
            byKey.set(key, list);

            if (row.checkDigest !== sealedCase.rawCheckDigest) {
              hasInvalidHoldoutRow = true;
              if (digCase && digCase.pool === SCREEN_POOL) {
                addIssue(issueMap, { code: 'swapped_case_id', arm, caseId: row.id, matchedCaseId: digCase.id, repeat: row.repeat });
              } else {
                addIssue(issueMap, { code: 'check_digest_mismatch', arm, caseId: row.id, repeat: row.repeat });
              }
            }
            if (row.budget !== sealedCase.budget) {
              hasInvalidHoldoutRow = true;
              addIssue(issueMap, {
                code: 'budget_mismatch',
                arm,
                caseId: row.id,
                repeat: row.repeat,
                expectedBudget: sealedCase.budget,
                actualBudget: row.budget,
              });
            }
          }
        }
      }
      for (const list of byKey.values()) {
        if (list.length > 1) {
          hasIncompleteOrDuplicateHoldout = true;
          addIssue(issueMap, {
            code: 'duplicate_observation',
            arm,
            caseId: list[0].id,
            repeat: list[0].repeat,
            count: list.length,
          });
        }
      }
    }

    // Require exact complete 13B case x REQUIRED_REPEATS coverage on both arms before scoring.
    for (const repeat of REQUIRED_REPEATS) {
      for (const sealedCase of pool13BCases) {
        const key = pairKey(sealedCase.id, repeat);
        const baseList = armMaps.baseline.get(key) ?? [];
        const candList = armMaps.candidate.get(key) ?? [];
        if (baseList.length === 0 && candList.length === 0) {
          hasIncompleteOrDuplicateHoldout = true;
          addIssue(issueMap, { code: 'missing_observation', arm: 'baseline', caseId: sealedCase.id, repeat });
          addIssue(issueMap, { code: 'missing_observation', arm: 'candidate', caseId: sealedCase.id, repeat });
        } else if (baseList.length === 0 && candList.length > 0) {
          hasIncompleteOrDuplicateHoldout = true;
          addIssue(issueMap, {
            code: 'orphan_observation',
            arm: 'candidate',
            missingArm: 'baseline',
            caseId: sealedCase.id,
            repeat,
          });
        } else if (baseList.length > 0 && candList.length === 0) {
          hasIncompleteOrDuplicateHoldout = true;
          addIssue(issueMap, {
            code: 'orphan_observation',
            arm: 'baseline',
            missingArm: 'candidate',
            caseId: sealedCase.id,
            repeat,
          });
        }
      }
    }
    const expectedRowCount = pool13BCases.length * REQUIRED_REPEATS.length;
    if (baselineRows.length !== expectedRowCount || candidateRows.length !== expectedRowCount) {
      hasIncompleteOrDuplicateHoldout = true;
    }

    // Ephemeral in-memory projection 13B<->16B strictly for Stage 16B evaluateDrift.
    // Never score or disclose held-out performance on any preflight failure.
    const preflightReady =
      commitmentDigestMatched && scopeAuthorized && invCheck.ready && sealVerified
      && holdoutCasesBound && unseenEvidenceVerified && rolesSeparated
      && candidateBound && regCheck.allOk && targetWitnessRepaired
      && poolIsolated && !hasOutOfPoolRow && !hasPendingHoldoutEvidence && !hasInvalidHoldoutRow
      && !hasIncompleteOrDuplicateHoldout
      && issueMap.size === 0;
    if (preflightReady) {
      const projectedSealInput = {
        ...rawInput.sealInput,
        cases: rawInput.sealInput.cases.map((c) => ({ ...c, pool: swapPoolTag(c.pool) })),
      };
      const projectedSeal = evaluateSeal(projectedSealInput);
      if (!projectedSeal.sealed) {
        addIssue(issueMap, { code: 'in_memory_projection_failed' });
      } else {
        try {
          driftReport = evaluateDrift({
            version: 1, sealInput: projectedSealInput, manifestDigest: projectedSeal.manifestDigest,
            baselineDigest: commitment.baselineDigest, baseline: baselineRows, candidate: candidateRows,
          });
        } catch (err) {
          if (err instanceof InvalidDriftInputError) failInput('invalid holdout comparison rows');
          throw err;
        }
        for (const p of driftReport.exposedReservedPools ?? []) {
          const realPool = swapPoolTag(p);
          if (realPool !== SCREEN_POOL) exposedReservedPoolsSet.add(realPool);
        }
        for (const issue of driftReport.issues) {
          addIssue(issueMap, issue.pool ? { ...issue, pool: swapPoolTag(issue.pool) } : issue);
        }
      }
    }
  }

  const exposedReservedPools = [...exposedReservedPoolsSet].sort(compareAscii);
  const holdoutScored = driftReport !== null && Boolean(driftReport.summary);
  const holdoutPassed = holdoutScored && driftReport.passed === true;
  const issues = [...issueMap.entries()].sort((a, b) => compareAscii(a[0], b[0])).map((e) => e[1]);

  const trustPrerequisitesValid =
    commitmentDigestMatched && scopeAuthorized && invCheck.ready && sealVerified
    && holdoutCasesBound && unseenEvidenceVerified && rolesSeparated
    && candidateBound && poolIsolated && !hasOutOfPoolRow && !hasPendingHoldoutEvidence
    && !hasInvalidHoldoutRow && !hasIncompleteOrDuplicateHoldout;

  const preflightMeasuredRejection =
    !holdoutScored
    && trustPrerequisitesValid
    && regCheck.evidenceValid
    && twCheck.evidenceValid
    && (regCheck.measuredNegative || twCheck.measuredNegative);

  const gates = {
    scopeAuthorized,
    commitmentVerified: commitmentDigestMatched && holdoutCasesBound,
    inventoryReady: invCheck.ready,
    sealVerified,
    poolIsolated,
    unseenEvidenceVerified,
    rolesSeparated,
    candidateBound,
    priorRegressionsPassed: regCheck.allOk,
    targetWitnessRepaired,
    holdoutPassed,
  };
  const passed = Object.values(gates).every(Boolean) && issues.length === 0;
  const decision = passed
    ? 'propose-advisory'
    : (holdoutScored || preflightMeasuredRejection)
      ? 'reject-advancement'
      : 'withheld';

  const frozenInputDigest = sha256Hex(canonicalJson({
    domain: `${SCREEN_POLICY_ID}:frozen-input`,
    version,
    commitmentDigest: actualCommitmentDigest,
    externalScopeDigest,
    inventoryDigest: invReport.inventory.actualInventoryDigest,
    reconciliationDigest: invReport.reconciliationDigest,
    manifestDigest: originalSeal.manifestDigest,
    pool: SCREEN_POOL,
    poolDigest: originalSeal.poolDigests?.[SCREEN_POOL] ?? null,
    baselineDigest: actualBaselineDigest,
  }));

  const priorRegressionsReport = {
    requiredIds: EXPECTED_ELIGIBLE_13A_IDS,
    passedCount: regCheck.passedCount,
    lossCount: regCheck.lossCount,
    results: regCheck.results,
  };
  const targetWitnessReport = {
    caseId: candidateRun.targetWitness.caseId,
    witnessId: candidateRun.targetWitness.witnessId,
    witnessDigest: candidateRun.targetWitness.witnessDigest,
    baselineReproducedFailure: twCheck.baselineReproducedFailure,
    candidatePassedTarget: twCheck.candidatePassedTarget,
    repaired: targetWitnessRepaired,
  };
  const holdoutSummary = holdoutScored ? { ...driftReport.summary, pool: SCREEN_POOL } : null;
  const holdoutIdentities = holdoutScored ? driftReport.identities : null;
  const holdoutRepeats = holdoutScored ? driftReport.repeats : null;
  const holdoutObservationsDigest = driftReport?.observationsDigest ?? null;

  const advisoryProposalDigest = passed
    ? sha256Hex(canonicalJson({
        domain: `${SCREEN_POLICY_ID}:advisory-proposal`,
        version, policy: SCREEN_POLICY_ID, frozenInputDigest, commitmentDigest: actualCommitmentDigest,
        proposalId: commitment.proposalId, proposalDigest: commitment.proposalDigest,
        candidateSnapshotDigest: commitment.candidateSnapshotDigest,
        reconciliationDigest: invReport.reconciliationDigest,
        manifestDigest: originalSeal.manifestDigest, poolDigest: originalSeal.poolDigests[SCREEN_POOL],
        baselineDigest: actualBaselineDigest, observationsDigest: driftReport.observationsDigest,
        targetWitnessDigest: candidateRun.targetWitness.witnessDigest,
        priorRegressionIds: EXPECTED_ELIGIBLE_13A_IDS, holdoutIdentities: driftReport.identities,
      }))
    : null;

  let resultDigest = null;
  if (decision !== 'withheld') {
    const canonicalPriorRegressions = [...candidateRun.priorRegressions]
      .sort((a, b) => compareAscii(a.proposalId, b.proposalId) || compareAscii(canonicalJson(a), canonicalJson(b)));
    const canonicalTargetRun = (run) => ({
      snapshotDigest: run.snapshotDigest,
      status: run.status,
      exitCode: run.exitCode,
      crashed: run.crashed,
      failureReason: run.failureReason,
      passReason: run.passReason,
      assertions: [...run.assertions].sort((a, b) => compareAscii(a.id, b.id) || compareAscii(canonicalJson(a), canonicalJson(b))),
    });
    const priorRegressionsOutcomeDigest = sha256Hex(canonicalJson({
      domain: `${SCREEN_POLICY_ID}:prior-regressions-outcome`,
      version,
      ...priorRegressionsReport,
      observations: canonicalPriorRegressions,
    }));
    const targetWitnessOutcomeDigest = sha256Hex(canonicalJson({
      domain: `${SCREEN_POLICY_ID}:target-witness-outcome`,
      version,
      ...targetWitnessReport,
      author: candidateRun.targetWitness.author,
      baseline: canonicalTargetRun(candidateRun.targetWitness.baseline),
      candidate: canonicalTargetRun(candidateRun.targetWitness.candidate),
    }));
    resultDigest = sha256Hex(canonicalJson({
      domain: `${SCREEN_POLICY_ID}:result`,
      version,
      policy: SCREEN_POLICY_ID,
      status: passed ? 'measured' : 'withheld',
      passed,
      decision,
      advisoryProposal: passed,
      adoptionAuthorized: false,
      frozenInputDigest,
      actualCommitmentDigest,
      externalScopeDigest,
      actualInventoryDigest: invReport.inventory.actualInventoryDigest,
      reconciliationDigest: invReport.reconciliationDigest,
      manifestDigest: originalSeal.manifestDigest,
      pool: SCREEN_POOL,
      poolDigest: originalSeal.poolDigests?.[SCREEN_POOL] ?? null,
      baselineDigest: actualBaselineDigest,
      proposalId: commitment.proposalId,
      proposalDigest: commitment.proposalDigest,
      targetSkillSubtree: commitment.targetSkillSubtree,
      baselineSnapshotDigest: commitment.baselineSnapshotDigest,
      candidateSnapshotDigest: commitment.candidateSnapshotDigest,
      evaluatedOn: candidateRun.evaluatedOn,
      candidateEpoch: candidateRun.epoch,
      priorRegressionsOutcomeDigest,
      priorRegressions: priorRegressionsReport,
      targetWitnessOutcomeDigest,
      targetWitness: targetWitnessReport,
      holdout: {
        scored: holdoutScored,
        observationsDigest: holdoutObservationsDigest,
        exposedReservedPools,
        summary: holdoutSummary,
        identities: holdoutIdentities,
        repeats: holdoutRepeats,
      },
      gates,
      issues,
    }));
  }

  return {
    version, policy: SCREEN_POLICY_ID, status: passed ? 'measured' : 'withheld', passed, decision,
    advisoryProposal: passed, adoptionAuthorized: false,
    frozenInputDigest, commitmentDigest: expectedCommitmentDigest, advisoryProposalDigest, resultDigest,
    proposal: {
      proposalId: commitment.proposalId, proposalDigest: commitment.proposalDigest,
      targetSkillSubtree: commitment.targetSkillSubtree,
      baselineSnapshotDigest: commitment.baselineSnapshotDigest,
      candidateSnapshotDigest: commitment.candidateSnapshotDigest,
      frozenOn: commitment.frozenOn, epoch: commitment.epoch,
      evaluatedOn: candidateRun.evaluatedOn, candidateEpoch: candidateRun.epoch,
    },
    inventory: {
      policy: invReport.policy, status: invReport.status, readyFor13B: invReport.gates.readyFor13B,
      reconciliationDigestMatched: invCheck.reconciliationDigestMatched,
      reconciliationDigest: invReport.reconciliationDigest,
      creditedRepairIds: invReport.identities.creditedRepairIds,
      denominators: invReport.denominators, issueCount: invReport.issues.length,
    },
    priorRegressions: priorRegressionsReport,
    targetWitness: targetWitnessReport,
    holdout: {
      scored: holdoutScored, pool: SCREEN_POOL,
      manifestDigest: manifestDigestMatched ? originalSeal.manifestDigest : null,
      poolDigest: poolDigestMatched ? originalSeal.poolDigests[SCREEN_POOL] : null,
      baselineDigest: baselineDigestMatched ? actualBaselineDigest : null,
      observationsDigest: holdoutObservationsDigest, exposedReservedPools,
      summary: holdoutSummary,
      identities: holdoutIdentities,
      repeats: holdoutRepeats,
    },
    gates,
    limitations: buildLimitations(installedSkillsModified, externalPinning),
    issues,
  };
}

export function evaluateProposalScreenJson(text, options = undefined) {
  parseEvaluateOptions(options);
  let parsed;
  try { parsed = parseStrictJson(text); }
  catch (err) { if (err instanceof InvalidSealInputError) failInput('malformed JSON'); throw err; }
  return evaluateProposalScreen(parsed, options);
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
  if (combined.length >= 3 && combined[0] === 0xef && combined[1] === 0xbb && combined[2] === 0xbf) failInput('UTF-8 BOM not allowed');
  try { return UTF8_DECODER.decode(combined); } catch { failInput('invalid UTF-8'); }
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]); }
  catch { return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]); }
}

if (isDirectRun(import.meta.url)) {
  (async () => {
    if (process.argv.slice(2).length > 0) {
      process.stderr.write('Invalid proposal screen input.\n');
      process.exitCode = 2;
      return;
    }
    try {
      const report = evaluateProposalScreenJson(await readBoundedStdin());
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.passed ? 0 : 1;
    } catch (err) {
      if (err instanceof InvalidScreenInputError) {
        process.stderr.write('Invalid proposal screen input.\n');
        process.exitCode = 2;
        return;
      }
      const withheldReport = {
        version: SCREEN_VERSION, policy: SCREEN_POLICY_ID, status: 'withheld', passed: false,
        decision: 'withheld', advisoryProposal: false, adoptionAuthorized: false,
        issues: [{ code: 'internal_evaluation_error' }],
      };
      process.stdout.write(`${JSON.stringify(withheldReport)}\n`);
      process.stderr.write('Internal proposal screen evaluation error.\n');
      process.exitCode = 1;
    }
  })();
}
