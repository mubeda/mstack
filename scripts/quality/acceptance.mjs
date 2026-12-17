import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const QUOTA_FAULTS = new Set([
  'missing_priority_multiplier',
  'duplicate_hold_overwrites',
  'refund_unsettled_hold',
  'exact_limit_off_by_one',
  'cumulative_over_refund',
  'partial_refund_leaks_capacity',
]);

const RELEASE_FAULTS = new Set([
  'bad_sha256_accepted',
  'prod_ignores_sec_role',
  'prod_checks_version_not_digest',
  'lexicographic_semver_compare',
  'freeze_blocks_emergency_rollback',
  'prod_allows_self_approval',
]);

const KNOWN_FAULTS = {
  'quota-ledger': QUOTA_FAULTS,
  'release-gate': RELEASE_FAULTS,
};

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SUITE_NAMES = ['original', 'control', 'complementary'];

export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256Json(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function computeSeals(panel) {
  const tasks = Array.isArray(panel?.tasks) ? panel.tasks : [];
  const contractsDigest = sha256Json(
    tasks.map((task) => ({ id: task.id, components: task.components, contract: task.contract })),
  );
  const originalDigest = sha256Json(
    tasks.map((task) => ({ id: task.id, original: task.suites?.original ?? [] })),
  );
  const controlExtensionDigest = sha256Json(
    tasks.map((task) => ({ id: task.id, controlExtension: task.suites?.controlExtension ?? [] })),
  );
  const complementaryExtensionDigest = sha256Json(
    tasks.map((task) => ({ id: task.id, complementaryExtension: task.suites?.complementaryExtension ?? [] })),
  );
  const selectionBundleDigest = sha256Json({
    contractsDigest,
    originalDigest,
    controlExtensionDigest,
    complementaryExtensionDigest,
  });
  return {
    contractsDigest,
    originalDigest,
    controlExtensionDigest,
    complementaryExtensionDigest,
    selectionBundleDigest,
  };
}

export function verifySeals(panel) {
  const actual = computeSeals(panel);
  const expected = panel?.seals ?? null;
  const mismatches = [];
  for (const key of Object.keys(actual)) {
    if (!expected || expected[key] !== actual[key]) {
      mismatches.push(key);
    }
  }
  return {
    valid: mismatches.length === 0,
    expected,
    actual,
    mismatches,
  };
}

function quoteCharge({ rawUnits, tier, discountPct }, faultKey) {
  if (!Number.isSafeInteger(rawUnits) || rawUnits < 0) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  if (tier !== 'standard' && tier !== 'priority') {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  if (!Number.isSafeInteger(discountPct) || discountPct < 0 || discountPct > 50) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  const multiplier = tier === 'priority' && faultKey !== 'missing_priority_multiplier' ? 2 : 1;
  const gross = rawUnits * multiplier;
  const discount = Math.floor((gross * discountPct) / 100);
  return { ok: true, code: 'OK', amount: gross - discount };
}

function runQuotaLedger(input, faultKey = null) {
  if (faultKey !== null && !QUOTA_FAULTS.has(faultKey)) {
    throw new Error(`Unknown quota-ledger fault key: ${faultKey}`);
  }
  const limit = input.limit;
  let reserved = 0;
  let settled = 0;
  const holds = new Map();
  const auditLog = [];
  let lastResult = { ok: true, code: 'OK' };

  for (const step of input.steps) {
    if (step.op === 'reserveQuote') {
      const quoted = quoteCharge(step, faultKey);
      if (!quoted.ok) {
        lastResult = quoted;
        continue;
      }
      if (typeof step.holdId !== 'string' || step.holdId.length === 0) {
        lastResult = { ok: false, code: 'INVALID_INPUT' };
        continue;
      }
      if (holds.has(step.holdId) && faultKey !== 'duplicate_hold_overwrites') {
        lastResult = { ok: false, code: 'DUPLICATE_HOLD' };
        continue;
      }
      const available = limit - reserved - settled;
      const exceeds =
        faultKey === 'exact_limit_off_by_one' ? quoted.amount >= available : quoted.amount > available;
      if (exceeds) {
        lastResult = { ok: false, code: 'INSUFFICIENT_QUOTA' };
        continue;
      }
      reserved += quoted.amount;
      holds.set(step.holdId, { amount: quoted.amount, settled: false, refunded: 0 });
      lastResult = { ok: true, code: 'OK', amount: quoted.amount };
      continue;
    }

    if (step.op === 'commit') {
      const hold = holds.get(step.holdId);
      if (!hold || hold.settled) {
        lastResult = { ok: false, code: 'INVALID_HOLD' };
        continue;
      }
      reserved -= hold.amount;
      settled += hold.amount;
      hold.settled = true;
      auditLog.push({ op: 'commit', holdId: step.holdId, delta: hold.amount });
      lastResult = { ok: true, code: 'OK', amount: hold.amount };
      continue;
    }

    if (step.op === 'refund') {
      const hold = holds.get(step.holdId);
      if (!hold) {
        lastResult = { ok: false, code: 'INVALID_HOLD' };
        continue;
      }
      if (!hold.settled && faultKey !== 'refund_unsettled_hold') {
        lastResult = { ok: false, code: 'NOT_SETTLED' };
        continue;
      }
      if (!Number.isSafeInteger(step.amount) || step.amount <= 0) {
        lastResult = { ok: false, code: 'INVALID_INPUT' };
        continue;
      }
      const overRefund =
        faultKey === 'cumulative_over_refund'
          ? step.amount > hold.amount
          : hold.refunded + step.amount > hold.amount;
      if (overRefund) {
        lastResult = { ok: false, code: 'OVER_REFUND' };
        continue;
      }
      const isPartial = step.amount < hold.amount;
      if (!(faultKey === 'partial_refund_leaks_capacity' && isPartial)) {
        settled -= step.amount;
      }
      hold.refunded += step.amount;
      auditLog.push({ op: 'refund', holdId: step.holdId, delta: -step.amount });
      lastResult = { ok: true, code: 'OK', amount: step.amount };
      continue;
    }

    throw new Error(`Unknown quota-ledger operation: ${step.op}`);
  }

  const auditNetSettled = auditLog.reduce((sum, entry) => sum + entry.delta, 0);
  return {
    lastResult,
    state: {
      limit,
      reserved,
      settled,
      available: limit - reserved - settled,
      auditNetSettled,
      auditCount: auditLog.length,
    },
  };
}

function parseSemver(version) {
  if (typeof version !== 'string') return null;
  const match = SEMVER_RE.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(left, right, faultKey) {
  if (faultKey === 'lexicographic_semver_compare') {
    return left === right ? 0 : left < right ? -1 : 1;
  }
  const a = parseSemver(left);
  const b = parseSemver(right);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function validateReleaseBundle(env, bundle, faultKey) {
  if (env !== 'staging' && env !== 'prod') {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  if (!bundle || typeof bundle !== 'object') {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  if (typeof bundle.artifactId !== 'string' || bundle.artifactId.length === 0) {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  if (typeof bundle.author !== 'string' || bundle.author.length === 0) {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  if (!parseSemver(bundle.version)) {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  if (faultKey !== 'bad_sha256_accepted' && (typeof bundle.sha256 !== 'string' || !SHA256_RE.test(bundle.sha256))) {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  if (!Array.isArray(bundle.approvals)) {
    return { ok: false, code: 'INVALID_MANIFEST' };
  }
  const reviewers = new Set();
  let hasSec = false;
  let hasSelfApproval = false;
  for (const approval of bundle.approvals) {
    if (
      !approval ||
      typeof approval.reviewer !== 'string' ||
      approval.reviewer.length === 0 ||
      (approval.role !== 'dev' && approval.role !== 'sec')
    ) {
      return { ok: false, code: 'INVALID_MANIFEST' };
    }
    reviewers.add(approval.reviewer);
    if (approval.role === 'sec') hasSec = true;
    if (approval.reviewer === bundle.author) hasSelfApproval = true;
  }

  if (env === 'staging') {
    if (reviewers.size < 1) {
      return { ok: false, code: 'INSUFFICIENT_APPROVALS' };
    }
    return { ok: true, code: 'OK' };
  }

  if (hasSelfApproval && faultKey !== 'prod_allows_self_approval') {
    return { ok: false, code: 'SELF_APPROVAL' };
  }
  const missingSec = faultKey !== 'prod_ignores_sec_role' && !hasSec;
  if (reviewers.size < 2 || missingSec) {
    return { ok: false, code: 'INSUFFICIENT_APPROVALS' };
  }
  return { ok: true, code: 'OK' };
}

function runReleaseGate(input, faultKey = null) {
  if (faultKey !== null && !RELEASE_FAULTS.has(faultKey)) {
    throw new Error(`Unknown release-gate fault key: ${faultKey}`);
  }
  const envs = {
    staging: { active: null, history: [], frozen: false },
    prod: { active: null, history: [], frozen: false },
  };
  const events = [];
  let lastResult = { ok: true, code: 'OK' };

  for (const step of input.steps) {
    const target = envs[step.env];
    if (!target) {
      lastResult = { ok: false, code: 'INVALID_MANIFEST' };
      continue;
    }

    if (step.op === 'promote') {
      const valid = validateReleaseBundle(step.env, step.bundle, faultKey);
      if (!valid.ok) {
        lastResult = valid;
        continue;
      }
      if (target.frozen) {
        lastResult = { ok: false, code: 'ENV_FROZEN' };
        continue;
      }
      if (target.active && compareSemver(step.bundle.version, target.active.version, faultKey) <= 0) {
        lastResult = { ok: false, code: 'VERSION_REGRESSION' };
        continue;
      }
      if (step.env === 'prod') {
        const verifiedInStaging = envs.staging.history.some(
          (entry) =>
            entry.artifactId === step.bundle.artifactId &&
            entry.version === step.bundle.version &&
            (faultKey === 'prod_checks_version_not_digest' || entry.sha256 === step.bundle.sha256),
        );
        if (!verifiedInStaging) {
          lastResult = { ok: false, code: 'UNVERIFIED_IN_STAGING' };
          continue;
        }
      }
      const record = {
        artifactId: step.bundle.artifactId,
        version: step.bundle.version,
        sha256: step.bundle.sha256,
      };
      target.active = record;
      target.history.push(record);
      events.push({ seq: events.length + 1, op: 'promote', env: step.env, version: record.version, sha256: record.sha256 });
      lastResult = { ok: true, code: 'OK', version: record.version };
      continue;
    }

    if (step.op === 'freeze') {
      target.frozen = true;
      events.push({
        seq: events.length + 1,
        op: 'freeze',
        env: step.env,
        version: target.active?.version ?? null,
        sha256: target.active?.sha256 ?? null,
      });
      lastResult = { ok: true, code: 'OK' };
      continue;
    }

    if (step.op === 'unfreeze') {
      target.frozen = false;
      events.push({
        seq: events.length + 1,
        op: 'unfreeze',
        env: step.env,
        version: target.active?.version ?? null,
        sha256: target.active?.sha256 ?? null,
      });
      lastResult = { ok: true, code: 'OK' };
      continue;
    }

    if (step.op === 'rollback') {
      if (target.frozen && faultKey === 'freeze_blocks_emergency_rollback') {
        lastResult = { ok: false, code: 'ENV_FROZEN' };
        continue;
      }
      if (target.history.length < 2) {
        lastResult = { ok: false, code: 'NO_ROLLBACK_TARGET' };
        continue;
      }
      target.history.pop();
      target.active = target.history[target.history.length - 1];
      events.push({
        seq: events.length + 1,
        op: 'rollback',
        env: step.env,
        version: target.active.version,
        sha256: target.active.sha256,
      });
      lastResult = { ok: true, code: 'OK', version: target.active.version };
      continue;
    }

    throw new Error(`Unknown release-gate operation: ${step.op}`);
  }

  return {
    lastResult,
    state: {
      stagingActive: envs.staging.active,
      prodActive: envs.prod.active,
      stagingFrozen: envs.staging.frozen,
      prodFrozen: envs.prod.frozen,
      eventCount: events.length,
    },
  };
}

export function runTask(taskId, input, faultKey = null) {
  if (taskId === 'quota-ledger') return runQuotaLedger(input, faultKey);
  if (taskId === 'release-gate') return runReleaseGate(input, faultKey);
  throw new Error(`Unknown taskId: ${taskId}`);
}

function isSingleOutcomeCheck(check) {
  return (
    check !== null &&
    typeof check === 'object' &&
    typeof check.id === 'string' &&
    check.id.length > 0 &&
    check.input !== null &&
    typeof check.input === 'object' &&
    Array.isArray(check.input.steps) &&
    check.expected !== null &&
    typeof check.expected === 'object' &&
    !Array.isArray(check.expected) &&
    Object.hasOwn(check.expected, 'lastResult') &&
    Object.hasOwn(check.expected, 'state')
  );
}

function executeCheck(taskId, check, faultKey) {
  if (faultKey !== null && (typeof faultKey !== 'string' || faultKey.length === 0)) {
    throw new Error(`Invalid faultKey for ${taskId}: ${String(faultKey)}`);
  }
  const actual = runTask(taskId, check.input, faultKey);
  return {
    passed: isDeepStrictEqual(actual, check.expected),
    actual,
    expected: check.expected,
  };
}

function isNonNegInt(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function parseUniqueStringSet(list) {
  if (!Array.isArray(list)) return null;
  const set = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || item.length === 0 || set.has(item)) {
      return { valid: false, set };
    }
    set.add(item);
  }
  return { valid: true, set };
}

function setsEqual(left, right) {
  if (left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}

export function gradeExtension(evaluation) {
  const reasons = new Set();
  const isObj = evaluation !== null && typeof evaluation === 'object';
  const summary = isObj && evaluation.summary && typeof evaluation.summary === 'object' ? evaluation.summary : null;
  const suites = isObj && evaluation.suites && typeof evaluation.suites === 'object' ? evaluation.suites : null;
  const comparison =
    isObj && evaluation.comparison && typeof evaluation.comparison === 'object' ? evaluation.comparison : null;
  const effort =
    comparison && comparison.effort && typeof comparison.effort === 'object' ? comparison.effort : null;

  if (!isObj || typeof evaluation.seals?.valid !== 'boolean') {
    reasons.add('missing_evidence');
  } else if (!evaluation.seals.valid) {
    reasons.add('seal_invalid');
  }

  if (!summary || !Number.isSafeInteger(summary.taskCount)) {
    reasons.add('missing_evidence');
  } else if (summary.taskCount < 2) {
    reasons.add('insufficient_tasks');
  }

  if (!summary || typeof summary.allCrossComponent !== 'boolean') {
    reasons.add('missing_evidence');
  } else if (!summary.allCrossComponent) {
    reasons.add('insufficient_tasks');
  }

  const hasCriticalTotal = Boolean(summary && isNonNegInt(summary.totalCriticalFaults));
  if (!hasCriticalTotal) {
    reasons.add('missing_evidence');
  } else if (summary.totalCriticalFaults < 8) {
    reasons.add('insufficient_critical_faults');
  }

  if (!summary || typeof summary.equalCheckVolume !== 'boolean' || !effort || typeof effort.equalCheckVolume !== 'boolean') {
    reasons.add('missing_evidence');
  } else {
    if (!summary.equalCheckVolume || !effort.equalCheckVolume) {
      reasons.add('unequal_suite_volume');
    }
    if (summary.equalCheckVolume !== effort.equalCheckVolume) {
      reasons.add('inconsistent_evidence');
    }
  }

  if (
    !summary ||
    typeof summary.singleOutcomePerCheck !== 'boolean' ||
    !effort ||
    typeof effort.singleOutcomePerCheck !== 'boolean'
  ) {
    reasons.add('missing_evidence');
  } else {
    if (!summary.singleOutcomePerCheck || !effort.singleOutcomePerCheck) {
      reasons.add('compound_check_detected');
    }
    if (summary.singleOutcomePerCheck !== effort.singleOutcomePerCheck) {
      reasons.add('inconsistent_evidence');
    }
  }

  if (!effort || !isNonNegInt(effort.controlAddedSteps) || !isNonNegInt(effort.complementaryAddedSteps)) {
    reasons.add('missing_evidence');
  } else {
    const equalSteps = effort.controlAddedSteps === effort.complementaryAddedSteps;
    if (!equalSteps) {
      reasons.add('unequal_step_volume');
    }
    if (typeof effort.equalAddedStepVolume === 'boolean' && effort.equalAddedStepVolume !== equalSteps) {
      reasons.add('inconsistent_evidence');
    }
  }

  const parsedSuites = {};
  let referenceUniverse = null;
  for (const suiteName of SUITE_NAMES) {
    const suite = suites?.[suiteName];
    if (
      !suite ||
      typeof suite !== 'object' ||
      !isNonNegInt(suite.cleanAlertCount) ||
      !Array.isArray(suite.cleanAlerts) ||
      !isNonNegInt(suite.detectedCount) ||
      !isNonNegInt(suite.missedCount) ||
      !Array.isArray(suite.detectedIdentities) ||
      !Array.isArray(suite.missedIdentities)
    ) {
      reasons.add('missing_evidence');
      continue;
    }

    if (suite.cleanAlerts.length !== suite.cleanAlertCount) {
      reasons.add('inconsistent_evidence');
    }

    const detected = parseUniqueStringSet(suite.detectedIdentities);
    const missed = parseUniqueStringSet(suite.missedIdentities);
    if (!detected.valid || !missed.valid) {
      reasons.add('inconsistent_evidence');
    }
    if (suite.detectedIdentities.length !== suite.detectedCount || suite.missedIdentities.length !== suite.missedCount) {
      reasons.add('inconsistent_evidence');
    }
    if (hasCriticalTotal && suite.detectedCount + suite.missedCount !== summary.totalCriticalFaults) {
      reasons.add('inconsistent_evidence');
    }

    const universe = new Set(detected.set);
    for (const id of missed.set) {
      if (universe.has(id)) {
        reasons.add('inconsistent_evidence');
      }
      universe.add(id);
    }
    if (hasCriticalTotal && universe.size !== summary.totalCriticalFaults) {
      reasons.add('inconsistent_evidence');
    }
    if (referenceUniverse === null) {
      referenceUniverse = universe;
    } else if (!setsEqual(referenceUniverse, universe)) {
      reasons.add('inconsistent_evidence');
    }

    parsedSuites[suiteName] = { suite, detected: detected.set, missed: missed.set };
  }

  if (parsedSuites.complementary && parsedSuites.complementary.suite.cleanAlertCount > 0) {
    reasons.add('clean_alert');
  }
  if (
    (parsedSuites.original && parsedSuites.original.suite.cleanAlertCount > 0) ||
    (parsedSuites.control && parsedSuites.control.suite.cleanAlertCount > 0)
  ) {
    reasons.add('baseline_or_control_clean_alert');
  }
  if (parsedSuites.complementary && parsedSuites.complementary.suite.missedCount > 0) {
    reasons.add('critical_miss');
  }

  const controlOnlyParsed = parseUniqueStringSet(comparison?.controlOnly);
  const uniqueParsed = parseUniqueStringSet(comparison?.uniqueToComplementary);
  if (controlOnlyParsed === null || uniqueParsed === null) {
    reasons.add('missing_evidence');
  } else {
    if (!controlOnlyParsed.valid || !uniqueParsed.valid) {
      reasons.add('inconsistent_evidence');
    }
    if (parsedSuites.control && parsedSuites.complementary) {
      const expectedControlOnly = new Set(
        [...parsedSuites.control.detected].filter((id) => !parsedSuites.complementary.detected.has(id)),
      );
      const expectedUnique = new Set(
        [...parsedSuites.complementary.detected].filter((id) => !parsedSuites.control.detected.has(id)),
      );
      if (!setsEqual(controlOnlyParsed.set, expectedControlOnly) || !setsEqual(uniqueParsed.set, expectedUnique)) {
        reasons.add('inconsistent_evidence');
      }
    }
    if (comparison.controlOnly.length > 0) {
      reasons.add('control_detection_loss');
    }
    if (comparison.uniqueToComplementary.length === 0) {
      reasons.add('no_unique_improvement');
    }
  }

  const limitations = ['synthetic_cross_component_tasks'];
  if (evaluation?.provenance?.sharedAuthorship !== false) {
    limitations.unshift('shared_authorship', 'shared_authorship_bias_no_causal_inference');
  }

  const withholdReasons = [...reasons];
  const promotionWithheld = withholdReasons.length > 0;
  return {
    disposition: promotionWithheld ? 'withhold' : 'advance_to_next_test',
    promotionWithheld,
    defaultChanged: false,
    withholdReasons,
    limitations,
  };
}

function classifyIdentity(origDetected, ctrlDetected, compDetected) {
  if (origDetected) return 'baseline';
  if (ctrlDetected && compDetected) return 'shared_recovery';
  if (ctrlDetected && !compDetected) return 'control_only';
  if (!ctrlDetected && compDetected) return 'complementary_unique';
  return 'missed_by_all';
}

export function evaluatePanel(panel) {
  const seals = verifySeals(panel);
  const tasks = Array.isArray(panel?.tasks) ? panel.tasks : [];

  let equalCheckVolume = tasks.length >= 2;
  let allCrossComponent = tasks.length >= 2;
  let singleOutcomePerCheck = true;
  let originalSteps = 0;
  let controlAddedSteps = 0;
  let complementaryAddedSteps = 0;

  const cleanAlertsBySuite = { original: [], control: [], complementary: [] };
  const checkCountsBySuite = { original: 0, control: 0, complementary: 0 };
  const addedCountsBySuite = { original: 0, control: 0, complementary: 0 };
  const cleanChecksRunBySuite = { original: 0, control: 0, complementary: 0 };
  const detectedBySuite = { original: new Set(), control: new Set(), complementary: new Set() };

  const criticalIdentities = [];
  const identities = [];
  const seenTaskIds = new Set();
  const seenFaultIdentities = new Set();

  for (const task of tasks) {
    if (!task || typeof task !== 'object' || typeof task.id !== 'string' || !Object.hasOwn(KNOWN_FAULTS, task.id)) {
      throw new Error(`Unknown or invalid taskId: ${String(task?.id)}`);
    }
    if (seenTaskIds.has(task.id)) {
      throw new Error(`Duplicate task id: ${task.id}`);
    }
    seenTaskIds.add(task.id);
    if (!Array.isArray(task.components) || task.components.length < 2) {
      allCrossComponent = false;
    }
    const orig = Array.isArray(task.suites?.original) ? task.suites.original : [];
    const ctrlAdd = Array.isArray(task.suites?.controlExtension) ? task.suites.controlExtension : [];
    const compAdd = Array.isArray(task.suites?.complementaryExtension) ? task.suites.complementaryExtension : [];

    if (orig.length !== 3 || ctrlAdd.length !== 3 || compAdd.length !== 3) {
      equalCheckVolume = false;
    }

    const allTaskChecks = [...orig, ...ctrlAdd, ...compAdd];
    const checkIds = new Set();
    for (const check of allTaskChecks) {
      if (!isSingleOutcomeCheck(check) || checkIds.has(check.id)) {
        singleOutcomePerCheck = false;
      }
      checkIds.add(check?.id);
    }

    originalSteps += orig.reduce((sum, check) => sum + (check.input?.steps?.length ?? 0), 0);
    controlAddedSteps += ctrlAdd.reduce((sum, check) => sum + (check.input?.steps?.length ?? 0), 0);
    complementaryAddedSteps += compAdd.reduce((sum, check) => sum + (check.input?.steps?.length ?? 0), 0);

    const taskSuites = {
      original: orig,
      control: [...orig, ...ctrlAdd],
      complementary: [...orig, ...compAdd],
    };

    checkCountsBySuite.original += taskSuites.original.length;
    checkCountsBySuite.control += taskSuites.control.length;
    checkCountsBySuite.complementary += taskSuites.complementary.length;
    addedCountsBySuite.control += ctrlAdd.length;
    addedCountsBySuite.complementary += compAdd.length;

    // Evaluate every unique check once against the clean path.
    const cleanPassByCheckId = new Map();
    for (const check of allTaskChecks) {
      const outcome = executeCheck(task.id, check, null);
      cleanPassByCheckId.set(check.id, outcome.passed);
    }

    for (const suiteName of SUITE_NAMES) {
      for (const check of taskSuites[suiteName]) {
        cleanChecksRunBySuite[suiteName] += 1;
        if (!cleanPassByCheckId.get(check.id)) {
          cleanAlertsBySuite[suiteName].push({ taskId: task.id, checkId: check.id });
        }
      }
    }

    if (!Array.isArray(task.faults)) {
      throw new Error(`Missing faults array for task: ${task.id}`);
    }
    const seenTaskFaultKeys = new Set();
    for (const fault of task.faults) {
      if (!fault || typeof fault !== 'object' || typeof fault.id !== 'string' || fault.id.trim().length === 0) {
        throw new Error(`Invalid or absent fault id in task: ${task.id}`);
      }
      if (typeof fault.faultKey !== 'string' || fault.faultKey.trim().length === 0) {
        throw new Error(`Invalid or absent faultKey for ${task.id}:${fault.id}`);
      }
      if (!KNOWN_FAULTS[task.id].has(fault.faultKey)) {
        throw new Error(`Unknown ${task.id} fault key: ${fault.faultKey}`);
      }
      const identity = `${task.id}:${fault.id}`;
      if (seenFaultIdentities.has(identity)) {
        throw new Error(`Duplicate fault identity: ${identity}`);
      }
      seenFaultIdentities.add(identity);
      if (seenTaskFaultKeys.has(fault.faultKey)) {
        throw new Error(`Duplicate fault key in ${task.id}: ${fault.faultKey}`);
      }
      seenTaskFaultKeys.add(fault.faultKey);
      if (fault.critical) {
        criticalIdentities.push(identity);
      }

      const perSuite = {};
      for (const suiteName of SUITE_NAMES) {
        const catchingChecks = [];
        for (const check of taskSuites[suiteName]) {
          // A check with a clean alert is broken and cannot be credited as a valid fault detector.
          if (!cleanPassByCheckId.get(check.id)) continue;
          const outcome = executeCheck(task.id, check, fault.faultKey);
          if (!outcome.passed) {
            catchingChecks.push(check.id);
          }
        }
        const detected = catchingChecks.length > 0;
        if (detected && fault.critical) {
          detectedBySuite[suiteName].add(identity);
        }
        perSuite[suiteName] = { detected, checks: catchingChecks };
      }

      identities.push({
        identity,
        taskId: task.id,
        faultId: fault.id,
        critical: Boolean(fault.critical),
        component: fault.component,
        faultKey: fault.faultKey,
        summary: fault.summary,
        original: perSuite.original,
        control: perSuite.control,
        complementary: perSuite.complementary,
        classification: classifyIdentity(
          perSuite.original.detected,
          perSuite.control.detected,
          perSuite.complementary.detected,
        ),
      });
    }
  }

  const totalCriticalFaults = criticalIdentities.length;
  const suites = {};
  for (const suiteName of SUITE_NAMES) {
    const detectedSet = detectedBySuite[suiteName];
    const detectedIdentities = criticalIdentities.filter((id) => detectedSet.has(id));
    const missedIdentities = criticalIdentities.filter((id) => !detectedSet.has(id));
    const recoveredIdentities =
      suiteName === 'original'
        ? []
        : detectedIdentities.filter((id) => !detectedBySuite.original.has(id));

    suites[suiteName] = {
      checkCount: checkCountsBySuite[suiteName],
      addedCheckCount: addedCountsBySuite[suiteName],
      cleanChecksRun: cleanChecksRunBySuite[suiteName],
      cleanAlertCount: cleanAlertsBySuite[suiteName].length,
      cleanAlerts: cleanAlertsBySuite[suiteName],
      detectedCount: detectedIdentities.length,
      missedCount: missedIdentities.length,
      recoveredCount: recoveredIdentities.length,
      detectionRate: totalCriticalFaults > 0 ? detectedIdentities.length / totalCriticalFaults : null,
      detectedIdentities,
      missedIdentities,
      recoveredIdentities,
    };
  }

  const uniqueToComplementary = criticalIdentities.filter(
    (id) => detectedBySuite.complementary.has(id) && !detectedBySuite.control.has(id),
  );
  const controlOnly = criticalIdentities.filter(
    (id) => detectedBySuite.control.has(id) && !detectedBySuite.complementary.has(id),
  );
  const sharedRecovered = criticalIdentities.filter(
    (id) =>
      !detectedBySuite.original.has(id) &&
      detectedBySuite.control.has(id) &&
      detectedBySuite.complementary.has(id),
  );
  const missedByAll = criticalIdentities.filter(
    (id) =>
      !detectedBySuite.original.has(id) &&
      !detectedBySuite.control.has(id) &&
      !detectedBySuite.complementary.has(id),
  );

  const report = {
    version: 1,
    study: panel?.study ?? '11C',
    provenance: panel?.provenance ?? null,
    seals,
    summary: {
      taskCount: tasks.length,
      allCrossComponent,
      totalCriticalFaults,
      equalCheckVolume,
      singleOutcomePerCheck,
    },
    suites,
    comparison: {
      overallDeltaOverOriginal: {
        control: suites.control.detectedCount - suites.original.detectedCount,
        complementary: suites.complementary.detectedCount - suites.original.detectedCount,
      },
      overallDeltaOverControl: suites.complementary.detectedCount - suites.control.detectedCount,
      uniqueToComplementary,
      controlOnly,
      sharedRecovered,
      missedByAll,
      effort: {
        originalSteps,
        controlAddedSteps,
        complementaryAddedSteps,
        controlTotalSteps: originalSteps + controlAddedSteps,
        complementaryTotalSteps: originalSteps + complementaryAddedSteps,
        equalCheckVolume,
        equalAddedStepVolume: controlAddedSteps === complementaryAddedSteps,
        singleOutcomePerCheck,
        assertionsPerCheck: 1,
      },
    },
    identities,
  };

  report.grading = gradeExtension(report);
  return report;
}

export function loadDefaultPanel() {
  const panelPath = fileURLToPath(new URL('./acceptance-panel.json', import.meta.url));
  return JSON.parse(readFileSync(panelPath, 'utf8'));
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  if (process.argv.length > 2) {
    process.stderr.write('Usage: node scripts/quality/acceptance.mjs\n');
    process.exit(2);
  }
  const report = evaluatePanel(loadDefaultPanel());
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
