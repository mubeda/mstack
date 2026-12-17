#!/usr/bin/env node
/**
 * Stage 12B offline bounded schedule replay simulator (Node.js 18.18+ built-ins only).
 *
 * Reuses Stage 12A (`selectReadyWork` and `parseStrictJson` from `./ready-work.mjs`)
 * on each virtual-clock dispatch batch to compare serial (capacity 1) against
 * bounded parallel execution (declared capacity, zero dispatch delay, declared
 * dispatch delay, and doubled dispatch delay) over the 19-attempt study ledger.
 *
 * Usage (CLI):
 *   node scripts/quality/schedule-replay.mjs < envelope.json
 *
 * Input envelope (strict RFC 8259 UTF-8 JSON, canonical safe integers, max 4 MiB):
 * {
 *   "version": 1,
 *   "assumptions": "<raw UTF-8 JSON string>",
 *   "assumptionsSha256": "<64 lowercase hex sha256 of assumptions UTF-8 bytes>",
 *   "ledger": "<raw UTF-8 JSON string>"
 * }
 *
 * Embedded assumptions JSON (verified against assumptionsSha256 before parsing):
 * {
 *   "version": 1,
 *   "ledgerSha256": "<64 lowercase hex sha256 of ledger UTF-8 bytes>",
 *   "capacity": <safe integer >= 1>,
 *   "budgetMs": <safe integer >= 0>,
 *   "attempts": [
 *     {
 *       "id": "<phase><attempt>",
 *       "dependsOn": ["<passed endpoint ID>"],
 *       "repairOf": "<previous attempt ID>" | null,
 *       "writes": ["<repo-relative ASCII path>", ...],
 *       "approved": true | false | null,
 *       "evidence": true | false | null,
 *       "developer": "<actor ID>",
 *       "reviewer": "<actor ID>",
 *       "reservationMs": <safe integer > 0>,
 *       "dispatchMs": <safe integer >= 0>,
 *       "reviewMs": <safe integer > 0>
 *     }
 *   ]
 * }
 *
 * Embedded ledger JSON (verified against assumptions.ledgerSha256 before parsing):
 * {
 *   "version": 1,
 *   "kind": "descriptive-attempts",
 *   "attempts": [
 *     {
 *       "phase": "A" | "B" | "C" | "D" | "E" | "F",
 *       "taskIndex": 1,
 *       "attempt": <1..count(phase)>,
 *       "roster": [{ "vendor", "model", "tier", "effort", "role": "developer" }],
 *       "durationMs": <safe integer > 0>,
 *       "outcome": "rejected" | "passed",
 *       "cost": "unknown"
 *     }
 *   ]
 * }
 *
 * Exit codes and status semantics:
 *   - 0 ("measured"): valid study with serial, scheduled, zero, doubled, overhead,
 *     and comparison verdict. Overhead > 5% (exact BigInt) sets comparison.hold = true
 *     and recommendation = "hold"; strict makespan win without hold sets
 *     recommendation = "justify_next_test"; ties/no win set "no_recommendation".
 *   - 1 ("withheld"): broken digest seal, invalid study/schema/join/graph, denied or
 *     blocked attempt, missing/negative dispatch, overspent reservation, budget overrun,
 *     or arithmetic overflow. All timing comparison fields are null; withheld reports
 *     include `divergentRun` ("serial" | "scheduled" | "zero" | "doubled" | null).
 *   - 2 ("malformed"): unexpected CLI args, invalid strict JSON, or invalid envelope.
 *     Already-verified digests are preserved if embedded JSON fails strict parsing.
 *
 * Simulation limitations:
 *   - Offline virtual-millisecond simulation only; never measures real wall clock time.
 *   - Seal authority: because both `assumptions` bytes and `assumptionsSha256` arrive
 *     in one envelope, an arbitrary reseal provides no authorization; the custodian
 *     must independently authenticate the expected `assumptionsSha256` against the
 *     prior freeze.
 *   - Synthetic per-lane reviewer concurrency: distinct lanes may run reviewMs in
 *     parallel even when sharing a reviewer label; developer and reviewer must differ.
 *   - Lane, write paths, and reservation remain locked from dispatch through review;
 *     each attempt is charged once per simulation (effectiveDispatchMs + developerMs +
 *     reviewMs) on completion and never reclaimed on rejection, and each of the four
 *     runs (serial, scheduled, zero, doubled) starts with a fresh budget (spentMs = 0).
 *   - Prices are unknown ("cost": "unknown"); no monetary claims or launch authority.
 *   - Six study phases do not meet the 30-assignment empirical model-selection floor.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseStrictJson, selectReadyWork } from './ready-work.mjs';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_PATH_LENGTH = 256;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const ENVELOPE_KEYS = Object.freeze(['version', 'assumptions', 'assumptionsSha256', 'ledger']);
const ENVELOPE_KEY_SET = new Set(ENVELOPE_KEYS);

const ASSUMPTIONS_KEYS = Object.freeze([
  'version',
  'ledgerSha256',
  'capacity',
  'budgetMs',
  'attempts',
]);
const ASSUMPTIONS_KEY_SET = new Set(ASSUMPTIONS_KEYS);

const ASSUMPTION_ATTEMPT_KEYS = Object.freeze([
  'id',
  'dependsOn',
  'repairOf',
  'writes',
  'approved',
  'evidence',
  'developer',
  'reviewer',
  'reservationMs',
  'dispatchMs',
  'reviewMs',
]);
const ASSUMPTION_ATTEMPT_KEY_SET = new Set(ASSUMPTION_ATTEMPT_KEYS);

const LEDGER_KEYS = Object.freeze(['version', 'kind', 'attempts']);
const LEDGER_KEY_SET = new Set(LEDGER_KEYS);

const LEDGER_ATTEMPT_KEYS = Object.freeze([
  'phase',
  'taskIndex',
  'attempt',
  'roster',
  'durationMs',
  'outcome',
  'cost',
]);
const LEDGER_ATTEMPT_KEY_SET = new Set(LEDGER_ATTEMPT_KEYS);

const ROSTER_SLOT_KEYS = Object.freeze(['vendor', 'model', 'tier', 'effort', 'role']);
const ROSTER_SLOT_KEY_SET = new Set(ROSTER_SLOT_KEYS);

const VALID_VENDORS = new Set(['claude', 'codex', 'antigravity']);
const VALID_TIERS = new Set(['cheap', 'standard', 'most_capable']);
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

const PHASE_COUNTS = Object.freeze({
  A: 3,
  B: 4,
  C: 2,
  D: 2,
  E: 4,
  F: 4,
});
const PHASE_NAMES = Object.freeze(Object.keys(PHASE_COUNTS));
const STUDY_IDS = Object.freeze(
  PHASE_NAMES.flatMap((p) =>
    Array.from({ length: PHASE_COUNTS[p] }, (_, idx) => `${p}${idx + 1}`),
  ),
);
const STUDY_ID_SET = new Set(STUDY_IDS);
const STUDY_META = new Map(
  PHASE_NAMES.flatMap((phase) => {
    const count = PHASE_COUNTS[phase];
    return Array.from({ length: count }, (_, idx) => {
      const attempt = idx + 1;
      const id = `${phase}${attempt}`;
      return [
        id,
        {
          id,
          phase,
          attempt,
          isFinal: attempt === count,
          expectedRepairOf: attempt === 1 ? null : `${phase}${attempt - 1}`,
          expectedOutcome: attempt === count ? 'passed' : 'rejected',
        },
      ];
    });
  }),
);
const PASSED_ENDPOINTS = new Set(PHASE_NAMES.map((p) => `${p}${PHASE_COUNTS[p]}`));

const HARD_SCHEDULER_REASONS = new Set([
  'duplicate_task_id',
  'duplicate_dependency',
  'self_dependency',
  'missing_dependency',
  'self_repair',
  'missing_repair_target',
  'repair_in_depends_on',
  'branching_repair',
  'dependency_cycle',
  'arithmetic_overflow',
  'inconsistent_approval',
  'inconsistent_roles',
  'inconsistent_self_review',
  'inconsistent_evidence',
  'inconsistent_prerequisite_state',
  'inconsistent_repair_prerequisite',
  'active_capacity_exceeded',
  'active_write_path_conflict',
  'budget_meter_unavailable',
  'spent_meter_unavailable',
  'budget_overrun',
  'active_reservations_exceed_budget',
]);

const DIRECT_DEFERRAL_REASONS = new Set([
  'unapproved',
  'approval_unknown',
  'missing_evidence',
  'evidence_unknown',
  'missing_developer',
  'missing_reviewer',
  'self_review_forbidden',
  'budget_insufficient',
  'write_path_conflict',
]);

const LIMITATIONS = Object.freeze({
  simulationOnly: true,
  virtualClockMs: true,
  monetaryClaims: 'unavailable',
  costData: 'unknown',
  launchAuthorized: false,
  reviewerConcurrency: 'synthetic_per_lane',
  modelSelectionFloorMet: false,
});

function compareAscii(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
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

function sha256Utf8(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function isValidSimulatedPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > MAX_PATH_LENGTH) {
    return false;
  }
  for (const seg of rawPath.split('/')) {
    if (
      seg.length === 0 ||
      seg === '.' ||
      seg === '..' ||
      seg.endsWith('.') ||
      !PATH_SEGMENT_RE.test(seg)
    ) {
      return false;
    }
  }
  return true;
}

function makeReport(status, fields = {}) {
  const reasons = [...new Set(fields.reasons ?? (fields.reason ? [fields.reason] : []))].sort(
    compareAscii,
  );
  const reason = status === 'measured' ? null : (fields.reason ?? reasons[0] ?? null);
  const report = {
    version: 1,
    status,
    assumptionsSha256: fields.assumptionsSha256 ?? null,
    ledgerSha256: fields.ledgerSha256 ?? null,
    reason,
    reasons: status === 'measured' ? [] : reasons,
    firstDivergentId: status === 'measured' ? null : (fields.firstDivergentId ?? null),
  };
  if (status === 'withheld') {
    report.divergentRun = fields.divergentRun ?? null;
  }
  return {
    ...report,
    serial: status === 'measured' ? fields.serial : null,
    scheduled: status === 'measured' ? fields.scheduled : null,
    zero: status === 'measured' ? fields.zero : null,
    doubled: status === 'measured' ? fields.doubled : null,
    overhead: status === 'measured' ? fields.overhead : null,
    comparison: status === 'measured' ? fields.comparison : null,
    limitations: { ...LIMITATIONS },
  };
}

function validateEnvelope(input) {
  if (!isPlainObject(input)) {
    return { ok: false, reasons: ['invalid_envelope'] };
  }
  const reasons = [];
  for (const key of Object.keys(input)) {
    if (!ENVELOPE_KEY_SET.has(key)) reasons.push('unexpected_envelope_field');
  }
  for (const key of ENVELOPE_KEYS) {
    if (!Object.hasOwn(input, key)) reasons.push(`missing_${key}`);
  }
  if (Object.hasOwn(input, 'version') && (!isSafeInt(input.version) || input.version !== 1)) {
    reasons.push('invalid_envelope_version');
  }
  if (
    Object.hasOwn(input, 'assumptions') &&
    (typeof input.assumptions !== 'string' ||
      input.assumptions.length === 0 ||
      hasLoneSurrogate(input.assumptions) ||
      Buffer.byteLength(input.assumptions, 'utf8') > MAX_INPUT_BYTES)
  ) {
    reasons.push('invalid_assumptions_string');
  }
  if (
    Object.hasOwn(input, 'ledger') &&
    (typeof input.ledger !== 'string' ||
      input.ledger.length === 0 ||
      hasLoneSurrogate(input.ledger) ||
      Buffer.byteLength(input.ledger, 'utf8') > MAX_INPUT_BYTES)
  ) {
    reasons.push('invalid_ledger_string');
  }
  if (
    Object.hasOwn(input, 'assumptionsSha256') &&
    (typeof input.assumptionsSha256 !== 'string' || !SHA256_HEX_RE.test(input.assumptionsSha256))
  ) {
    reasons.push('invalid_assumptions_sha256');
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

function pickFirstIssue(issues) {
  issues.sort((a, b) => {
    const ka = a.id ?? '\uffff';
    const kb = b.id ?? '\uffff';
    const idCmp = compareAscii(ka, kb);
    if (idCmp !== 0) return idCmp;
    return compareAscii(a.reason, b.reason);
  });
  return {
    reason: issues[0].reason,
    reasons: issues.map((i) => i.reason),
    firstDivergentId: issues[0].id ?? null,
  };
}

function validateLedger(ledger) {
  if (!isPlainObject(ledger)) {
    return { ok: false, reason: 'invalid_ledger_root', reasons: ['invalid_ledger_root'], firstDivergentId: null };
  }
  const topReasons = [];
  for (const key of Object.keys(ledger)) {
    if (!LEDGER_KEY_SET.has(key)) topReasons.push('unexpected_ledger_field');
  }
  for (const key of LEDGER_KEYS) {
    if (!Object.hasOwn(ledger, key)) topReasons.push(`missing_ledger_${key}`);
  }
  if (Object.hasOwn(ledger, 'version') && (!isSafeInt(ledger.version) || ledger.version !== 1)) {
    topReasons.push('invalid_ledger_version');
  }
  if (Object.hasOwn(ledger, 'kind') && ledger.kind !== 'descriptive-attempts') {
    topReasons.push('invalid_ledger_kind');
  }
  if (Object.hasOwn(ledger, 'attempts') && !Array.isArray(ledger.attempts)) {
    topReasons.push('invalid_ledger_attempts');
  }
  if (topReasons.length > 0) {
    topReasons.sort(compareAscii);
    return { ok: false, reason: topReasons[0], reasons: topReasons, firstDivergentId: null };
  }

  const issues = [];
  const byId = new Map();

  for (const raw of ledger.attempts) {
    if (!isPlainObject(raw)) {
      issues.push({ id: null, reason: 'invalid_ledger_attempt' });
      continue;
    }
    const validPhase = typeof raw.phase === 'string' && Object.hasOwn(PHASE_COUNTS, raw.phase);
    const validAttempt =
      validPhase && isSafeInt(raw.attempt) && raw.attempt >= 1 && raw.attempt <= PHASE_COUNTS[raw.phase];
    const hasLabel =
      typeof raw.phase === 'string' &&
      /^[A-Z]$/.test(raw.phase) &&
      isSafeInt(raw.attempt) &&
      raw.attempt >= 1;
    const id = hasLabel ? `${raw.phase}${raw.attempt}` : null;

    let entryOk = true;
    const addErr = (reason) => {
      entryOk = false;
      issues.push({ id, reason });
    };

    for (const key of Object.keys(raw)) {
      if (!LEDGER_ATTEMPT_KEY_SET.has(key)) addErr('unexpected_ledger_attempt_field');
    }
    for (const key of LEDGER_ATTEMPT_KEYS) {
      if (!Object.hasOwn(raw, key)) addErr(`missing_ledger_attempt_${key}`);
    }
    if (!validPhase) addErr('invalid_ledger_phase');
    if (!isSafeInt(raw.taskIndex) || raw.taskIndex !== 1) addErr('invalid_ledger_task_index');
    if (validPhase && !validAttempt) addErr('invalid_ledger_attempt_ordinal');

    if (!Array.isArray(raw.roster) || raw.roster.length !== 1) {
      addErr('invalid_ledger_roster');
    } else {
      const slot = raw.roster[0];
      if (!isPlainObject(slot)) {
        addErr('invalid_ledger_roster');
      } else {
        for (const key of Object.keys(slot)) {
          if (!ROSTER_SLOT_KEY_SET.has(key)) addErr('unexpected_roster_field');
        }
        for (const key of ROSTER_SLOT_KEYS) {
          if (!Object.hasOwn(slot, key)) addErr(`missing_roster_${key}`);
        }
        if (typeof slot.vendor !== 'string' || !VALID_VENDORS.has(slot.vendor)) {
          addErr('invalid_roster_vendor');
        }
        if (typeof slot.model !== 'string' || !MODEL_ID_RE.test(slot.model)) {
          addErr('invalid_roster_model');
        }
        if (typeof slot.tier !== 'string' || !VALID_TIERS.has(slot.tier)) {
          addErr('invalid_roster_tier');
        }
        if (typeof slot.effort !== 'string' || !VALID_EFFORTS.has(slot.effort)) {
          addErr('invalid_roster_effort');
        }
        if (slot.role !== 'developer') {
          addErr('invalid_roster_role');
        }
      }
    }

    if (!isSafeInt(raw.durationMs) || raw.durationMs <= 0) {
      addErr('invalid_developer_duration');
    }
    if (raw.cost !== 'unknown') {
      addErr('invalid_cost_field');
    }
    if (validAttempt) {
      const meta = STUDY_META.get(id);
      if (raw.outcome !== meta.expectedOutcome) {
        addErr('invalid_ledger_outcome');
      }
      if (byId.has(id)) {
        addErr('duplicate_ledger_attempt');
      } else if (entryOk) {
        byId.set(id, {
          id,
          phase: raw.phase,
          attempt: raw.attempt,
          developerMs: raw.durationMs,
          outcome: raw.outcome,
          cost: 'unknown',
        });
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, ...pickFirstIssue(issues) };
  }

  for (const id of STUDY_IDS) {
    if (!byId.has(id)) {
      return {
        ok: false,
        reason: 'missing_ledger_attempt',
        reasons: ['missing_ledger_attempt'],
        firstDivergentId: id,
      };
    }
  }

  return { ok: true, byId };
}

function validateAssumptionsContent(assumptions) {
  const topReasons = [];
  for (const key of Object.keys(assumptions)) {
    if (!ASSUMPTIONS_KEY_SET.has(key)) topReasons.push('unexpected_assumptions_field');
  }
  for (const key of ASSUMPTIONS_KEYS) {
    if (!Object.hasOwn(assumptions, key)) topReasons.push(`missing_assumptions_${key}`);
  }
  if (Object.hasOwn(assumptions, 'capacity') && (!isSafeInt(assumptions.capacity) || assumptions.capacity < 1)) {
    topReasons.push('invalid_capacity');
  }
  if (Object.hasOwn(assumptions, 'budgetMs')) {
    if (assumptions.budgetMs === null) {
      topReasons.push('budget_meter_unavailable');
    } else if (!isSafeInt(assumptions.budgetMs) || assumptions.budgetMs < 0) {
      topReasons.push('invalid_budget_ms');
    }
  }
  if (Object.hasOwn(assumptions, 'attempts') && !Array.isArray(assumptions.attempts)) {
    topReasons.push('invalid_assumptions_attempts');
  }
  if (topReasons.length > 0) {
    topReasons.sort(compareAscii);
    return { ok: false, reason: topReasons[0], reasons: topReasons, firstDivergentId: null };
  }

  const issues = [];
  const byId = new Map();

  for (const raw of assumptions.attempts) {
    if (!isPlainObject(raw)) {
      issues.push({ id: null, reason: 'invalid_assumptions_attempt' });
      continue;
    }
    const id = typeof raw.id === 'string' && SAFE_ID_RE.test(raw.id) ? raw.id : null;
    let entryOk = true;
    const addErr = (reason) => {
      entryOk = false;
      issues.push({ id, reason });
    };

    if (id === null) {
      addErr('invalid_attempt_id');
    } else if (!STUDY_ID_SET.has(id)) {
      addErr('unknown_attempt_id');
    }

    if (!Object.hasOwn(raw, 'dispatchMs')) {
      addErr('missing_dispatch_ms');
    } else if (!isSafeInt(raw.dispatchMs) || raw.dispatchMs < 0) {
      addErr('invalid_dispatch_ms');
    } else if (BigInt(raw.dispatchMs) * 2n > MAX_SAFE_BIG) {
      addErr('arithmetic_overflow');
    }

    for (const key of Object.keys(raw)) {
      if (!ASSUMPTION_ATTEMPT_KEY_SET.has(key)) addErr('unexpected_attempt_field');
    }
    for (const key of ASSUMPTION_ATTEMPT_KEYS) {
      if (key === 'dispatchMs') continue;
      if (!Object.hasOwn(raw, key)) addErr(`missing_attempt_${key}`);
    }

    if (Object.hasOwn(raw, 'reviewMs') && (!isSafeInt(raw.reviewMs) || raw.reviewMs <= 0)) {
      addErr('invalid_review_ms');
    }
    if (
      Object.hasOwn(raw, 'reservationMs') &&
      (!isSafeInt(raw.reservationMs) || raw.reservationMs <= 0)
    ) {
      addErr('invalid_reservation_ms');
    }

    if (Object.hasOwn(raw, 'writes')) {
      if (!Array.isArray(raw.writes) || raw.writes.length === 0) {
        addErr('invalid_writes');
      } else {
        for (const p of raw.writes) {
          if (!isValidSimulatedPath(p)) {
            addErr('invalid_write_path');
            break;
          }
        }
      }
    }

    if (
      Object.hasOwn(raw, 'approved') &&
      raw.approved !== true &&
      raw.approved !== false &&
      raw.approved !== null
    ) {
      addErr('invalid_approved');
    }
    if (
      Object.hasOwn(raw, 'evidence') &&
      raw.evidence !== true &&
      raw.evidence !== false &&
      raw.evidence !== null
    ) {
      addErr('invalid_evidence');
    }

    let validDev = false;
    let validRev = false;
    if (Object.hasOwn(raw, 'developer')) {
      if (raw.developer === null) {
        addErr('missing_developer');
      } else if (typeof raw.developer !== 'string' || !ACTOR_ID_RE.test(raw.developer)) {
        addErr('invalid_developer');
      } else {
        validDev = true;
      }
    }
    if (Object.hasOwn(raw, 'reviewer')) {
      if (raw.reviewer === null) {
        addErr('missing_reviewer');
      } else if (typeof raw.reviewer !== 'string' || !ACTOR_ID_RE.test(raw.reviewer)) {
        addErr('invalid_reviewer');
      } else {
        validRev = true;
      }
    }
    if (validDev && validRev && raw.developer.toLowerCase() === raw.reviewer.toLowerCase()) {
      addErr('self_review_forbidden');
    }

    const meta = id !== null ? STUDY_META.get(id) : null;
    if (meta && Object.hasOwn(raw, 'repairOf') && raw.repairOf !== meta.expectedRepairOf) {
      addErr('invalid_repair_of');
    }

    let sortedDeps = [];
    if (Object.hasOwn(raw, 'dependsOn')) {
      if (!Array.isArray(raw.dependsOn)) {
        addErr('invalid_depends_on');
      } else {
        const seenDeps = new Set();
        for (const dep of raw.dependsOn) {
          if (typeof dep !== 'string' || !SAFE_ID_RE.test(dep)) {
            addErr('invalid_depends_on');
            continue;
          }
          if (seenDeps.has(dep)) {
            addErr('duplicate_dependency');
            continue;
          }
          seenDeps.add(dep);
          if (meta) {
            if (meta.attempt > 1) {
              addErr('dependency_on_repair_attempt');
            } else if (!STUDY_ID_SET.has(dep)) {
              addErr('missing_dependency');
            } else if (dep === id) {
              addErr('self_dependency');
            } else if (dep[0] === meta.phase) {
              addErr('same_phase_dependency');
            } else if (!PASSED_ENDPOINTS.has(dep)) {
              addErr('dependency_shortcut');
            }
          }
        }
        sortedDeps = [...seenDeps].sort(compareAscii);
      }
    }

    if (meta) {
      if (byId.has(id)) {
        addErr('duplicate_assumptions_attempt');
      } else if (entryOk) {
        byId.set(id, {
          id,
          phase: meta.phase,
          attempt: meta.attempt,
          dependsOn: sortedDeps,
          repairOf: raw.repairOf,
          writes: raw.writes.slice(),
          approved: raw.approved,
          evidence: raw.evidence,
          developer: raw.developer,
          reviewer: raw.reviewer,
          reservationMs: raw.reservationMs,
          dispatchMs: raw.dispatchMs,
          reviewMs: raw.reviewMs,
        });
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, ...pickFirstIssue(issues) };
  }

  for (const id of STUDY_IDS) {
    if (!byId.has(id)) {
      return {
        ok: false,
        reason: 'missing_assumptions_attempt',
        reasons: ['missing_assumptions_attempt'],
        firstDivergentId: id,
      };
    }
  }

  return {
    ok: true,
    capacity: assumptions.capacity,
    budgetMs: assumptions.budgetMs,
    byId,
  };
}

function pickBlockedDivergence(decision) {
  const deferred = Array.isArray(decision.deferred) ? decision.deferred : [];
  const direct = deferred.filter((d) => DIRECT_DEFERRAL_REASONS.has(d.reason));
  if (direct.length > 0) {
    direct.sort((a, b) => compareAscii(a.id, b.id));
    return {
      reason: direct[0].reason,
      reasons: decision.reasons.length > 0 ? decision.reasons : [direct[0].reason],
      firstDivergentId: direct[0].id,
    };
  }
  if (deferred.length > 0) {
    const sorted = deferred.slice().sort((a, b) => compareAscii(a.id, b.id));
    return {
      reason: sorted[0].reason,
      reasons: decision.reasons.length > 0 ? decision.reasons : [sorted[0].reason],
      firstDivergentId: sorted[0].id,
    };
  }
  const reasons = decision.reasons.length > 0 ? decision.reasons : ['scheduler_withheld'];
  return { reason: reasons[0], reasons, firstDivergentId: null };
}

function simulateRun(canonicalAttempts, { capacity, budgetMs, dispatchMultiplier }) {
  const byId = new Map(canonicalAttempts.map((a) => [a.id, a]));
  const stateById = new Map(canonicalAttempts.map((a) => [a.id, 'waiting']));
  const inFlight = new Map();
  const usedLanes = new Set();
  const events = [];

  const budgetBig = BigInt(budgetMs);
  const multBig = BigInt(dispatchMultiplier);

  let nowBig = 0n;
  let spentBig = 0n;
  let totalDispatchBig = 0n;
  let totalDevBig = 0n;
  let totalRevBig = 0n;

  function allocLane() {
    for (let lane = 1; lane <= capacity; lane += 1) {
      if (!usedLanes.has(lane)) {
        usedLanes.add(lane);
        return lane;
      }
    }
    return null;
  }

  for (;;) {
    const decision = selectReadyWork({
      version: 1,
      capacity,
      budgetMs,
      spentMs: Number(spentBig),
      tasks: canonicalAttempts.map((a) => ({
        id: a.id,
        dependsOn: a.dependsOn,
        repairOf: a.repairOf,
        writes: a.writes,
        approved: a.approved,
        evidence: a.evidence,
        developer: a.developer,
        reviewer: a.reviewer,
        reservationMs: a.reservationMs,
        state: stateById.get(a.id),
      })),
    });

    if (decision.status === 'malformed') {
      return {
        ok: false,
        reason: decision.reasons[0] ?? 'scheduler_malformed',
        reasons: decision.reasons.length > 0 ? decision.reasons : ['scheduler_malformed'],
        firstDivergentId: null,
      };
    }

    if (decision.status === 'measured' && decision.complete) {
      if (inFlight.size !== 0 || events.length !== STUDY_IDS.length) {
        return {
          ok: false,
          reason: 'incomplete_replay',
          reasons: ['incomplete_replay'],
          firstDivergentId: null,
        };
      }
      break;
    }

    if (decision.status === 'measured' && decision.selected.length > 0) {
      for (const id of decision.selected) {
        const a = byId.get(id);
        const dispatchBig = BigInt(a.dispatchMs) * multBig;
        const devBig = BigInt(a.developerMs);
        const revBig = BigInt(a.reviewMs);
        const totalBig = dispatchBig + devBig + revBig;
        const dispatchEndBig = nowBig + dispatchBig;
        const devEndBig = dispatchEndBig + devBig;
        const endBig = devEndBig + revBig;
        if (
          dispatchBig > MAX_SAFE_BIG ||
          totalBig > MAX_SAFE_BIG ||
          endBig > MAX_SAFE_BIG
        ) {
          return {
            ok: false,
            reason: 'arithmetic_overflow',
            reasons: ['arithmetic_overflow'],
            firstDivergentId: id,
          };
        }
        const lane = allocLane();
        if (lane === null) {
          return {
            ok: false,
            reason: 'active_capacity_exceeded',
            reasons: ['active_capacity_exceeded'],
            firstDivergentId: id,
          };
        }
        stateById.set(id, 'active');
        inFlight.set(id, {
          attempt: a,
          lane,
          startBig: nowBig,
          dispatchEndBig,
          devEndBig,
          endBig,
          dispatchBig,
          devBig,
          revBig,
          totalBig,
        });
      }
    } else {
      const hardReasons = decision.reasons.filter((r) => HARD_SCHEDULER_REASONS.has(r));
      if (hardReasons.length > 0) {
        return {
          ok: false,
          reason: hardReasons[0],
          reasons: decision.reasons,
          firstDivergentId: null,
        };
      }
      if (inFlight.size === 0) {
        return { ok: false, ...pickBlockedDivergence(decision) };
      }
    }

    // Advance virtual clock to the next completion and settle all tied completions together.
    let minEndBig = null;
    for (const entry of inFlight.values()) {
      if (minEndBig === null || entry.endBig < minEndBig) {
        minEndBig = entry.endBig;
      }
    }
    nowBig = minEndBig;

    const finishing = [...inFlight.values()]
      .filter((e) => e.endBig === minEndBig)
      .sort((a, b) => compareAscii(a.attempt.id, b.attempt.id));

    for (const entry of finishing) {
      const a = entry.attempt;
      inFlight.delete(a.id);
      usedLanes.delete(entry.lane);

      if (entry.totalBig > BigInt(a.reservationMs)) {
        return {
          ok: false,
          reason: 'reservation_overspent',
          reasons: ['reservation_overspent'],
          firstDivergentId: a.id,
        };
      }

      spentBig += entry.totalBig;
      totalDispatchBig += entry.dispatchBig;
      totalDevBig += entry.devBig;
      totalRevBig += entry.revBig;
      if (
        spentBig > MAX_SAFE_BIG ||
        totalDispatchBig > MAX_SAFE_BIG ||
        totalDevBig > MAX_SAFE_BIG ||
        totalRevBig > MAX_SAFE_BIG
      ) {
        return {
          ok: false,
          reason: 'arithmetic_overflow',
          reasons: ['arithmetic_overflow'],
          firstDivergentId: a.id,
        };
      }
      if (spentBig > budgetBig) {
        return {
          ok: false,
          reason: 'budget_overrun',
          reasons: ['budget_overrun'],
          firstDivergentId: a.id,
        };
      }

      const nextState = a.outcome === 'passed' ? 'accepted' : 'rejected';
      stateById.set(a.id, nextState);
      events.push({
        id: a.id,
        phase: a.phase,
        attempt: a.attempt,
        lane: entry.lane,
        startMs: Number(entry.startBig),
        dispatchEndMs: Number(entry.dispatchEndBig),
        developerEndMs: Number(entry.devEndBig),
        endMs: Number(entry.endBig),
        dispatchMs: Number(entry.dispatchBig),
        developerMs: Number(entry.devBig),
        reviewMs: Number(entry.revBig),
        reservationMs: a.reservationMs,
        chargedMs: Number(entry.totalBig),
        outcome: a.outcome,
        state: nextState,
      });
    }

    let activeReservedBig = 0n;
    for (const entry of inFlight.values()) {
      activeReservedBig += BigInt(entry.attempt.reservationMs);
      if (spentBig + activeReservedBig > MAX_SAFE_BIG) {
        return {
          ok: false,
          reason: 'arithmetic_overflow',
          reasons: ['arithmetic_overflow'],
          firstDivergentId: finishing[0].attempt.id,
        };
      }
    }
    if (spentBig + activeReservedBig > budgetBig) {
      return {
        ok: false,
        reason: 'active_reservations_exceed_budget',
        reasons: ['active_reservations_exceed_budget'],
        firstDivergentId: finishing[0].attempt.id,
      };
    }
  }

  const totalLaneMsBig = BigInt(capacity) * nowBig;
  const idleBig = totalLaneMsBig - spentBig;
  if (totalLaneMsBig > MAX_SAFE_BIG || idleBig < 0n || idleBig > MAX_SAFE_BIG) {
    return {
      ok: false,
      reason: 'arithmetic_overflow',
      reasons: ['arithmetic_overflow'],
      firstDivergentId: null,
    };
  }

  events.sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    if (a.endMs !== b.endMs) return a.endMs - b.endMs;
    return compareAscii(a.id, b.id);
  });

  const retries = events.reduce((acc, e) => acc + (e.attempt > 1 ? 1 : 0), 0);

  return {
    ok: true,
    run: {
      capacity,
      dispatchMultiplier,
      makespanMs: Number(nowBig),
      idleMs: Number(idleBig),
      dispatchMs: Number(totalDispatchBig),
      developerMs: Number(totalDevBig),
      reviewMs: Number(totalRevBig),
      spentMs: Number(spentBig),
      budgetMs,
      remainingBudgetMs: Number(budgetBig - spentBig),
      attempts: events.length,
      retries,
      events,
    },
  };
}

export function evaluateReplay(input) {
  const envCheck = validateEnvelope(input);
  if (!envCheck.ok) {
    return makeReport('malformed', { reasons: envCheck.reasons });
  }

  // Verify custodian-supplied assumptions digest before parsing untrusted assumptions bytes.
  const actualAssumptionsSha256 = sha256Utf8(input.assumptions);
  if (actualAssumptionsSha256 !== input.assumptionsSha256) {
    return makeReport('withheld', { reason: 'assumptions_digest_mismatch' });
  }

  let assumptions;
  try {
    assumptions = parseStrictJson(input.assumptions, { canonicalIntegers: true });
  } catch {
    return makeReport('malformed', {
      assumptionsSha256: actualAssumptionsSha256,
      reason: 'invalid_assumptions_json',
    });
  }

  if (!isPlainObject(assumptions)) {
    return makeReport('withheld', {
      assumptionsSha256: actualAssumptionsSha256,
      reason: 'invalid_assumptions_root',
    });
  }
  if (!Object.hasOwn(assumptions, 'version') || !isSafeInt(assumptions.version) || assumptions.version !== 1) {
    return makeReport('withheld', {
      assumptionsSha256: actualAssumptionsSha256,
      reason: 'invalid_assumptions_version',
    });
  }
  if (
    !Object.hasOwn(assumptions, 'ledgerSha256') ||
    typeof assumptions.ledgerSha256 !== 'string' ||
    !SHA256_HEX_RE.test(assumptions.ledgerSha256)
  ) {
    return makeReport('withheld', {
      assumptionsSha256: actualAssumptionsSha256,
      reason: 'invalid_ledger_sha256',
    });
  }

  // Verify ledger digest against sealed assumptions before parsing ledger bytes.
  const actualLedgerSha256 = sha256Utf8(input.ledger);
  if (actualLedgerSha256 !== assumptions.ledgerSha256) {
    return makeReport('withheld', {
      assumptionsSha256: actualAssumptionsSha256,
      reason: 'ledger_digest_mismatch',
    });
  }

  let ledger;
  try {
    ledger = parseStrictJson(input.ledger, { canonicalIntegers: true });
  } catch {
    return makeReport('malformed', {
      assumptionsSha256: actualAssumptionsSha256,
      ledgerSha256: actualLedgerSha256,
      reason: 'invalid_ledger_json',
    });
  }

  const verifiedDigests = {
    assumptionsSha256: actualAssumptionsSha256,
    ledgerSha256: actualLedgerSha256,
  };

  const ledgerCheck = validateLedger(ledger);
  if (!ledgerCheck.ok) {
    return makeReport('withheld', { ...verifiedDigests, ...ledgerCheck });
  }

  const assumptionsCheck = validateAssumptionsContent(assumptions);
  if (!assumptionsCheck.ok) {
    return makeReport('withheld', { ...verifiedDigests, ...assumptionsCheck });
  }

  const canonicalAttempts = STUDY_IDS.map((id) => {
    const a = assumptionsCheck.byId.get(id);
    const l = ledgerCheck.byId.get(id);
    return {
      ...a,
      developerMs: l.developerMs,
      outcome: l.outcome,
    };
  });

  const { capacity, budgetMs } = assumptionsCheck;

  const serialRes = simulateRun(canonicalAttempts, { capacity: 1, budgetMs, dispatchMultiplier: 1 });
  if (!serialRes.ok) {
    return makeReport('withheld', { ...verifiedDigests, ...serialRes, divergentRun: 'serial' });
  }
  const scheduledRes = simulateRun(canonicalAttempts, { capacity, budgetMs, dispatchMultiplier: 1 });
  if (!scheduledRes.ok) {
    return makeReport('withheld', { ...verifiedDigests, ...scheduledRes, divergentRun: 'scheduled' });
  }
  const zeroRes = simulateRun(canonicalAttempts, { capacity, budgetMs, dispatchMultiplier: 0 });
  if (!zeroRes.ok) {
    return makeReport('withheld', { ...verifiedDigests, ...zeroRes, divergentRun: 'zero' });
  }
  const doubledRes = simulateRun(canonicalAttempts, { capacity, budgetMs, dispatchMultiplier: 2 });
  if (!doubledRes.ok) {
    return makeReport('withheld', { ...verifiedDigests, ...doubledRes, divergentRun: 'doubled' });
  }

  const serial = serialRes.run;
  const scheduled = scheduledRes.run;
  const zero = zeroRes.run;
  const doubled = doubledRes.run;

  if (zero.makespanMs <= 0) {
    return makeReport('withheld', {
      ...verifiedDigests,
      divergentRun: 'zero',
      reason: 'zero_overhead_denominator',
    });
  }

  const numBig = BigInt(scheduled.makespanMs) - BigInt(zero.makespanMs);
  const denBig = BigInt(zero.makespanMs);
  const doubledNumBig = BigInt(doubled.makespanMs) - BigInt(zero.makespanMs);
  const exceedsFivePercent = numBig * 20n > denBig;
  const doubledExceedsFivePercent = doubledNumBig * 20n > denBig;

  const overhead = {
    numeratorMs: Number(numBig),
    denominatorMs: zero.makespanMs,
    fraction: Number(numBig) / zero.makespanMs,
    percent: (Number(numBig) * 100) / zero.makespanMs,
    thresholdPercent: 5,
    exceedsFivePercent,
    doubledNumeratorMs: Number(doubledNumBig),
    doubledFraction: Number(doubledNumBig) / zero.makespanMs,
    doubledPercent: (Number(doubledNumBig) * 100) / zero.makespanMs,
    doubledExceedsFivePercent,
  };

  const strictWin = scheduled.makespanMs < serial.makespanMs;
  const hold = exceedsFivePercent;
  const holdReasons = hold ? ['overhead_exceeds_5_percent'] : [];
  const recommendNextTest = !hold && strictWin;
  const recommendation = hold
    ? 'hold'
    : strictWin
      ? 'justify_next_test'
      : 'no_recommendation';

  const comparison = {
    serialMakespanMs: serial.makespanMs,
    scheduledMakespanMs: scheduled.makespanMs,
    zeroDelayMakespanMs: zero.makespanMs,
    doubledDelayMakespanMs: doubled.makespanMs,
    savedMs: serial.makespanMs - scheduled.makespanMs,
    strictWin,
    simulatedSpeedupRatio: serial.makespanMs / scheduled.makespanMs,
    hold,
    holdReasons,
    recommendNextTest,
    recommendation,
    launchAuthorized: false,
  };

  return makeReport('measured', {
    ...verifiedDigests,
    serial,
    scheduled,
    zero,
    doubled,
    overhead,
    comparison,
  });
}

export function evaluateReplayJson(rawInput) {
  let parsed;
  try {
    parsed = parseStrictJson(rawInput, { canonicalIntegers: true });
  } catch {
    return makeReport('malformed', { reason: 'invalid_json' });
  }
  return evaluateReplay(parsed);
}

async function readBoundedStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_INPUT_BYTES) {
      throw new Error('Input exceeds size limit.');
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
      const result = makeReport('malformed', { reason: 'unexpected_cli_arguments' });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exitCode = 2;
      return;
    }
    let result;
    try {
      const rawBytes = await readBoundedStdin();
      result = evaluateReplayJson(rawBytes);
    } catch {
      result = makeReport('malformed', { reason: 'invalid_json' });
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = exitCodeForStatus(result.status);
  })();
}
