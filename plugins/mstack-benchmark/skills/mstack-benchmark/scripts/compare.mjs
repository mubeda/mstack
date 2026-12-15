import { cleanControlRate } from './clean-control.mjs';
import { serializeScoreJson } from './team-scoring.mjs';
import { InputError } from './validate-input.mjs';
import {
  WORKSPACE_DISCLOSURE,
  buildReviewModeEligibilityPolicy,
  canonicalJson,
  sha256Hex,
  validateSpecializedFocusMap
} from './schedule.mjs';
import { IncompatibleFormatError } from './history.mjs';
import { reconstructFrozenTermsFromRun } from './attempts.mjs';
import {
  LIVE_FAILURE_EXIT_CATEGORIES,
  LIVE_SUCCESS_EXIT_CATEGORIES
} from './submit.mjs';

const REVIEW_MODE_MEASUREMENT_DISCLOSURE =
  'Only initial reviewer reports are measured; prompt verification on disk checks required guidance text and cannot establish model compliance.';

const SUBMITTED_STATES = new Set(['complete', 'partial', 'failed']);
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function computeSpread(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) {
    return { min: null, median: null, max: null };
  }
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return {
    min: nums[0],
    median,
    max: nums[nums.length - 1]
  };
}

function deriveAsOf(run) {
  let latest = typeof run.createdAt === 'string' ? run.createdAt : '';
  for (const att of run.attempts) {
    if (typeof att.startedAt === 'string' && compareAscii(att.startedAt, latest) > 0) {
      latest = att.startedAt;
    }
    if (typeof att.finishedAt === 'string' && compareAscii(att.finishedAt, latest) > 0) {
      latest = att.finishedAt;
    }
  }
  return latest;
}

function criticalHitsForAttempt(attempt, caseSummary) {
  const critTotal = caseSummary.severityTotals.critical;
  if (critTotal === 0) {
    return 0;
  }
  const recall = attempt.result?.team?.rates?.criticalRecall;
  if (typeof recall !== 'number' || !Number.isFinite(recall)) {
    return null;
  }
  return Math.round(recall * critTotal);
}

function emptyStateCounts() {
  return {
    queued: 0,
    active: 0,
    complete: 0,
    partial: 0,
    failed: 0,
    incomplete: 0
  };
}

function isSafeNonNegInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function computeAttemptIntervalUnionMs(attempt, expectedRosterSize) {
  const m = attempt?.measurements;
  if (!m || !Array.isArray(m.reviewers) || m.reviewers.length !== expectedRosterSize) {
    return { value: null, unsafe: false };
  }
  const intervals = [];
  for (const rm of m.reviewers) {
    if (
      typeof rm?.startUtc !== 'string' ||
      !ISO_UTC_RE.test(rm.startUtc) ||
      typeof rm?.endUtc !== 'string' ||
      !ISO_UTC_RE.test(rm.endUtc) ||
      rm.elapsedMs === null ||
      rm.elapsedMs === undefined
    ) {
      return { value: null, unsafe: false };
    }
    const startMs = Date.parse(rm.startUtc);
    const endMs = Date.parse(rm.endUtc);
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs < startMs) {
      return { value: null, unsafe: true };
    }
    const diff = endMs - startMs;
    if (!isSafeNonNegInt(diff) || !isSafeNonNegInt(rm.elapsedMs) || rm.elapsedMs !== diff) {
      return { value: null, unsafe: true };
    }
    intervals.push([startMs, endMs]);
  }
  if (intervals.length === 0) {
    return { value: null, unsafe: false };
  }
  intervals.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  let curStart = intervals[0][0];
  let curEnd = intervals[0][1];
  let total = 0n;
  for (let i = 1; i < intervals.length; i += 1) {
    const [s, e] = intervals[i];
    if (s <= curEnd) {
      if (e > curEnd) {
        curEnd = e;
      }
    } else {
      total += BigInt(curEnd - curStart);
      curStart = s;
      curEnd = e;
    }
  }
  total += BigInt(curEnd - curStart);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { value: null, unsafe: true };
  }
  return { value: Number(total), unsafe: false };
}

function verifyConfigurationPairIntegrity(run, options = {}) {
  const [cfgA, cfgB] = run.configurations;
  const isV2 = run.schemaVersion === 2;
  if (!cfgA || !cfgB || cfgA.id === cfgB.id) {
    return false;
  }
  if (
    cfgA.scheduledAttemptCount !== run.settings.scheduledAttemptsPerConfig ||
    cfgB.scheduledAttemptCount !== run.settings.scheduledAttemptsPerConfig
  ) {
    return false;
  }
  if (canonicalJson(cfgA.budget) !== canonicalJson(cfgB.budget)) {
    return false;
  }
  if (
    canonicalJson(cfgA.skillVersions) !== canonicalJson(run.settings.skillVersions) ||
    canonicalJson(cfgB.skillVersions) !== canonicalJson(run.settings.skillVersions)
  ) {
    return false;
  }
  const minRoster = isV2 ? 2 : 1;
  if (
    !Array.isArray(cfgA.roster) ||
    !Array.isArray(cfgB.roster) ||
    cfgA.roster.length < minRoster ||
    cfgA.roster.length > 3 ||
    cfgA.roster.length !== cfgB.roster.length
  ) {
    return false;
  }

  for (const cfg of [cfgA, cfgB]) {
    const seenSlots = new Set();
    const seenVendors = new Set();
    for (const row of cfg.roster) {
      if (seenSlots.has(row.slot) || seenVendors.has(row.vendor)) {
        return false;
      }
      seenSlots.add(row.slot);
      seenVendors.add(row.vendor);
      if (row.vendor === 'antigravity') {
        if (row.modelVersion !== `${row.baseModel}-${row.effort}`) {
          return false;
        }
      } else if (row.baseModel !== row.modelVersion) {
        return false;
      }
    }
  }

  if (isV2) {
    if (run.settings.factor !== 'review mode' || run.settings.variedSlot !== null) {
      return false;
    }
    if (cfgA.reviewMode !== 'general' || cfgB.reviewMode !== 'specialized') {
      return false;
    }
    if (
      run.settings.evidenceRequirements?.requireTokens !== true ||
      run.settings.evidenceRequirements?.requireElapsedMs !== true
    ) {
      return false;
    }
    const expectedPolicy = buildReviewModeEligibilityPolicy(run.settings.evidenceRequirements);
    if (canonicalJson(run.settings.eligibilityPolicy) !== canonicalJson(expectedPolicy)) {
      return false;
    }
    for (let i = 0; i < cfgA.roster.length; i += 1) {
      const rowA = cfgA.roster[i];
      const rowB = cfgB.roster[i];
      if (
        rowA.slot !== rowB.slot ||
        rowA.role !== rowB.role ||
        rowA.vendor !== rowB.vendor ||
        rowA.modelVersion !== rowB.modelVersion ||
        rowA.baseModel !== rowB.baseModel ||
        rowA.effort !== rowB.effort
      ) {
        return false;
      }
    }
    const rosterSlots = cfgA.roster.map((row) => row.slot);
    for (const c of run.cases) {
      if (
        !Array.isArray(c.defectIds) ||
        !Array.isArray(c.criticalDefectIds) ||
        c.defectCount !== c.defectIds.length ||
        c.isCleanControl !== (c.defectIds.length === 0) ||
        c.criticalDefectIds.length !== c.severityTotals?.critical
      ) {
        return false;
      }
      const defectSet = new Set(c.defectIds);
      const seenCrit = new Set();
      for (let k = 0; k < c.criticalDefectIds.length; k += 1) {
        const cid = c.criticalDefectIds[k];
        if (!defectSet.has(cid) || seenCrit.has(cid)) {
          return false;
        }
        if (k > 0 && c.criticalDefectIds[k - 1] >= cid) {
          return false;
        }
        seenCrit.add(cid);
      }
      try {
        validateSpecializedFocusMap(c.specializedFocus, rosterSlots, 'specializedFocus');
      } catch {
        return false;
      }
    }
    if (typeof run.settings.termsDigest !== 'string' || !SHA256_RE.test(run.settings.termsDigest)) {
      return false;
    }
    if (typeof options.project === 'string' && options.project.trim().length > 0) {
      const recomputed = sha256Hex(canonicalJson(reconstructFrozenTermsFromRun(run, options.project)));
      if (recomputed !== run.settings.termsDigest) {
        return false;
      }
    }
    return true;
  }

  let variedSlot = null;
  for (let i = 0; i < cfgA.roster.length; i += 1) {
    const rowA = cfgA.roster[i];
    const rowB = cfgB.roster[i];
    if (rowA.slot !== rowB.slot || rowA.role !== rowB.role) {
      return false;
    }
    const sameVendor = rowA.vendor === rowB.vendor;
    const sameEffort = rowA.effort === rowB.effort;
    const sameBaseModel = rowA.baseModel === rowB.baseModel;
    const sameModelVersion = rowA.modelVersion === rowB.modelVersion;
    if (sameVendor && sameEffort && sameModelVersion) {
      continue;
    }
    if (variedSlot !== null) {
      return false;
    }
    variedSlot = rowA.slot;

    if (run.settings.factor === 'model') {
      if (!sameVendor || !sameEffort || sameBaseModel) {
        return false;
      }
    } else if (run.settings.factor === 'effort') {
      if (!sameVendor || sameEffort) {
        return false;
      }
      if (rowA.vendor === 'antigravity') {
        if (!sameBaseModel || sameModelVersion) {
          return false;
        }
      } else if (!sameModelVersion) {
        return false;
      }
    } else if (run.settings.factor === 'vendor configuration') {
      if (sameVendor || !sameEffort) {
        return false;
      }
    } else {
      return false;
    }
  }

  return variedSlot !== null && variedSlot === run.settings.variedSlot;
}

function verifySubmittedAttemptIntegrity(run, att, cfg, caseSummary) {
  if (!cfg || !caseSummary) {
    return { layoutOk: false, receiptOk: false };
  }
  if (
    att.caseId !== caseSummary.caseId ||
    att.caseVersion !== caseSummary.caseVersion ||
    att.reviewDigest !== caseSummary.reviewDigest
  ) {
    return { layoutOk: false, receiptOk: false };
  }

  if (
    !att.result ||
    att.result.schemaVersion !== 1 ||
    att.result.caseId !== att.caseId ||
    att.result.caseVersion !== att.caseVersion ||
    att.result.status !== att.state ||
    !Array.isArray(att.result.reviewers) ||
    att.result.reviewers.length !== cfg.roster.length
  ) {
    return { layoutOk: true, receiptOk: false };
  }

  const rosterBySlot = new Map(cfg.roster.map((row) => [row.slot, row]));
  const resultRevBySlot = new Map();
  for (const rr of att.result.reviewers) {
    if (!rosterBySlot.has(rr.id) || resultRevBySlot.has(rr.id)) {
      return { layoutOk: true, receiptOk: false };
    }
    resultRevBySlot.set(rr.id, rr);
  }
  if (resultRevBySlot.size !== cfg.roster.length) {
    return { layoutOk: true, receiptOk: false };
  }

  if (!att.measurements || typeof att.measurements !== 'object') {
    return { layoutOk: false, receiptOk: false };
  }

  let layoutOk = att.measurements.executionLayout === run.settings.executionLayout;
  if (!Array.isArray(att.measurements.reviewers) || att.measurements.reviewers.length !== cfg.roster.length) {
    return { layoutOk, receiptOk: false };
  }

  const seenMeasSlots = new Set();
  const liveIntervals = [];
  const isV2 = run.schemaVersion === 2;
  let allTokensPresent = true;
  let tokenSumBig = 0n;
  for (const rm of att.measurements.reviewers) {
    const row = rosterBySlot.get(rm.id);
    if (!row || seenMeasSlots.has(rm.id)) {
      return { layoutOk, receiptOk: false };
    }
    seenMeasSlots.add(rm.id);

    if (isV2 && rm.tokens !== null && rm.tokens !== undefined) {
      if (!isSafeNonNegInt(rm.tokens)) {
        return { layoutOk, receiptOk: false };
      }
      tokenSumBig += BigInt(rm.tokens);
    } else {
      allTokensPresent = false;
    }

    const rr = resultRevBySlot.get(rm.id);
    const receipt = rm.receipt;
    if (!receipt || typeof receipt !== 'object' || receipt.type !== run.source) {
      return { layoutOk, receiptOk: false };
    }
    if (receipt.workspaceDisclosure !== WORKSPACE_DISCLOSURE) {
      return { layoutOk, receiptOk: false };
    }

    if (run.source === 'replay') {
      if (
        receipt.marker !== 'replay-stand-in' ||
        receipt.caseDigest !== att.caseDigest ||
        receipt.key !== att.key ||
        receipt.slot !== row.slot ||
        rm.measurementSource !== 'replay'
      ) {
        return { layoutOk, receiptOk: false };
      }
    } else {
      if (
        receipt.vendor !== row.vendor ||
        receipt.modelVersion !== row.modelVersion ||
        receipt.effort !== row.effort ||
        receipt.role !== row.role ||
        receipt.slot !== row.slot ||
        receipt.caseDigest !== att.caseDigest
      ) {
        return { layoutOk, receiptOk: false };
      }
      if (row.vendor === 'antigravity' && receipt.modelVersion !== `${row.baseModel}-${row.effort}`) {
        return { layoutOk, receiptOk: false };
      }
      if (
        typeof receipt.startUtc !== 'string' ||
        !ISO_UTC_RE.test(receipt.startUtc) ||
        typeof receipt.endUtc !== 'string' ||
        !ISO_UTC_RE.test(receipt.endUtc) ||
        receipt.startUtc !== rm.startUtc ||
        receipt.endUtc !== rm.endUtc
      ) {
        return { layoutOk, receiptOk: false };
      }
      const startMs = Date.parse(receipt.startUtc);
      const endMs = Date.parse(receipt.endUtc);
      if (endMs < startMs) {
        return { layoutOk, receiptOk: false };
      }
      if (rm.elapsedMs !== null && rm.elapsedMs !== endMs - startMs) {
        return { layoutOk, receiptOk: false };
      }
      liveIntervals.push({ startMs, endMs });

      if (rr.status === 'failed') {
        if (!LIVE_FAILURE_EXIT_CATEGORIES.has(receipt.exitCategory)) {
          return { layoutOk, receiptOk: false };
        }
      } else {
        if (
          !LIVE_SUCCESS_EXIT_CATEGORIES.has(receipt.exitCategory) ||
          typeof receipt.outputDigest !== 'string' ||
          !SHA256_RE.test(receipt.outputDigest)
        ) {
          return { layoutOk, receiptOk: false };
        }
      }
    }
  }

  if (run.source === 'live' && run.settings.executionLayout === 'sequential' && liveIntervals.length > 1) {
    liveIntervals.sort((a, b) => a.startMs - b.startMs);
    for (let i = 1; i < liveIntervals.length; i += 1) {
      if (liveIntervals[i].startMs < liveIntervals[i - 1].endMs) {
        layoutOk = false;
      }
    }
  }

  if (isV2) {
    if (att.measurements.totalTokens !== null && att.measurements.totalTokens !== undefined) {
      if (!isSafeNonNegInt(att.measurements.totalTokens)) {
        return { layoutOk, receiptOk: false };
      }
      if (!allTokensPresent || BigInt(att.measurements.totalTokens) !== tokenSumBig) {
        return { layoutOk, receiptOk: false };
      }
    } else if (allTokensPresent && seenMeasSlots.size === cfg.roster.length) {
      return { layoutOk, receiptOk: false };
    }

    if (att.state === 'complete') {
      const team = att.result.team;
      if (
        !team ||
        typeof team !== 'object' ||
        !Array.isArray(team.confirmedIds) ||
        !Array.isArray(team.falseClaimIds) ||
        !Array.isArray(caseSummary.defectIds)
      ) {
        return { layoutOk, receiptOk: false };
      }
      const allowedDefects = new Set(caseSummary.defectIds);
      const revConfirmed = new Set();
      const revFalse = new Set();
      for (const rr of att.result.reviewers) {
        if (
          rr.status !== 'completed' ||
          !rr.metrics ||
          !Array.isArray(rr.metrics.confirmedIds) ||
          !Array.isArray(rr.metrics.falseClaimIds)
        ) {
          return { layoutOk, receiptOk: false };
        }
        for (const id of rr.metrics.confirmedIds) {
          if (typeof id !== 'string' || !allowedDefects.has(id)) {
            return { layoutOk, receiptOk: false };
          }
          revConfirmed.add(id);
        }
        for (const cid of rr.metrics.falseClaimIds) {
          if (typeof cid !== 'string') {
            return { layoutOk, receiptOk: false };
          }
          revFalse.add(cid);
        }
      }
      const expectedConfirmed = [...revConfirmed].sort(compareAscii);
      const expectedFalse = [...revFalse].sort(compareAscii);
      if (
        team.confirmedIds.length !== expectedConfirmed.length ||
        team.confirmedIds.some((id, idx) => id !== expectedConfirmed[idx]) ||
        team.falseClaimIds.length !== expectedFalse.length ||
        team.falseClaimIds.some((id, idx) => id !== expectedFalse[idx]) ||
        team.tp !== expectedConfirmed.length ||
        team.fn !== caseSummary.defectIds.length - expectedConfirmed.length
      ) {
        return { layoutOk, receiptOk: false };
      }
    }
  }

  return { layoutOk, receiptOk: seenMeasSlots.size === cfg.roster.length };
}

function summarizeConfiguration(cfg, attempts, caseByDigest, repetitions, isV2 = false) {
  const stateCounts = emptyStateCounts();
  const rosterSize = cfg.roster.length;
  const expectedAttempts = cfg.scheduledAttemptCount;
  const expectedReviewerAttempts = expectedAttempts * rosterSize;

  let failedReviewerAttempts = 0;
  let incompleteReviewerAttempts = 0;
  let interventionsTotal = 0;
  let interventionsKnown = 0;
  let interventionsMissing = 0;

  let completeAttempts = 0;
  let excludedNonCompleteAttempts = 0;
  let distinctHits = 0;
  let knownDefects = 0;
  let misses = 0;
  let falseClaims = 0;
  let duplicates = 0;
  let criticalHits = 0;
  let criticalTotal = 0;

  const attribution = {};
  const reviewerElapsedValues = {};
  for (const row of cfg.roster) {
    attribution[row.slot] = 0;
    reviewerElapsedValues[row.slot] = { values: [], unavailableCount: 0 };
  }

  const repStats = new Map();
  for (let rep = 1; rep <= repetitions; rep += 1) {
    repStats.set(rep, { hits: 0, known: 0 });
  }

  const cleanAttemptResults = [];
  const elapsedValues = [];
  const elapsedReasons = new Set();
  const gateElapsedValues = [];
  const gateElapsedReasons = new Set();
  const tokenValues = [];
  const tokenReasons = new Set();
  const costValues = [];
  const costReasons = new Set();
  const costByBasis = {};
  const distinctCostBases = new Set();

  for (const att of attempts) {
    if (Object.hasOwn(stateCounts, att.state)) {
      stateCounts[att.state] += 1;
    }

    const caseSummary = caseByDigest.get(att.caseDigest);
    if (att.state === 'incomplete') {
      incompleteReviewerAttempts += rosterSize;
    }
    if (att.result && Array.isArray(att.result.failures)) {
      failedReviewerAttempts += att.result.failures.length;
    }

    if (SUBMITTED_STATES.has(att.state)) {
      if (typeof att.interventions === 'number') {
        interventionsTotal += att.interventions;
        interventionsKnown += 1;
      } else {
        interventionsMissing += 1;
      }
    }

    if (caseSummary && caseSummary.isCleanControl) {
      cleanAttemptResults.push({
        status: att.result ? att.result.status : att.state,
        team: att.result ? att.result.team : null
      });
    }

    if (att.state === 'complete' && att.result && att.result.team && caseSummary) {
      completeAttempts += 1;
      falseClaims += att.result.team.fp ?? 0;
      duplicates += att.result.duplicates ?? 0;

      if (!caseSummary.isCleanControl) {
        const hits = att.result.team.tp ?? 0;
        const miss = att.result.team.fn ?? 0;
        distinctHits += hits;
        knownDefects += caseSummary.defectCount;
        misses += miss;

        const cHits = criticalHitsForAttempt(att, caseSummary);
        if (cHits !== null) {
          criticalHits += cHits;
          criticalTotal += caseSummary.severityTotals.critical;
        }

        const repBucket = repStats.get(att.repetition);
        if (repBucket) {
          repBucket.hits += hits;
          repBucket.known += caseSummary.defectCount;
        }
      }

      if (att.result.uniqueByReviewer) {
        for (const row of cfg.roster) {
          const uniq = att.result.uniqueByReviewer[row.slot];
          if (Array.isArray(uniq)) {
            attribution[row.slot] += uniq.length;
          }
        }
      }
    } else {
      excludedNonCompleteAttempts += 1;
    }

    const m = att.measurements;
    if (m && typeof m.slotElapsedMs === 'number') {
      elapsedValues.push(m.slotElapsedMs);
    } else if (m?.unavailableReasons?.slotElapsedMs) {
      elapsedReasons.add(m.unavailableReasons.slotElapsedMs);
    } else {
      elapsedReasons.add('unavailable');
    }

    if (isV2) {
      const unionRes = computeAttemptIntervalUnionMs(att, rosterSize);
      if (unionRes.value !== null && !unionRes.unsafe) {
        gateElapsedValues.push(unionRes.value);
      } else if (m?.unavailableReasons?.slotElapsedMs) {
        gateElapsedReasons.add(m.unavailableReasons.slotElapsedMs);
      } else {
        gateElapsedReasons.add('unavailable');
      }
    }

    if (m && Array.isArray(m.reviewers)) {
      for (const rm of m.reviewers) {
        const bucket = reviewerElapsedValues[rm.id];
        if (bucket) {
          if (typeof rm.elapsedMs === 'number') {
            bucket.values.push(rm.elapsedMs);
          } else {
            bucket.unavailableCount += 1;
          }
        }
      }
    } else {
      for (const row of cfg.roster) {
        reviewerElapsedValues[row.slot].unavailableCount += 1;
      }
    }

    if (m && typeof m.totalTokens === 'number') {
      tokenValues.push(m.totalTokens);
    } else if (m?.unavailableReasons?.totalTokens) {
      tokenReasons.add(m.unavailableReasons.totalTokens);
    } else {
      tokenReasons.add('unavailable');
    }

    if (
      m &&
      typeof m.totalCost === 'number' &&
      m.costBasis &&
      m.costBasis !== 'mixed-basis' &&
      m.costBasis !== 'unknown'
    ) {
      costValues.push(m.totalCost);
      distinctCostBases.add(m.costBasis);
      if (!Object.hasOwn(costByBasis, m.costBasis)) {
        costByBasis[m.costBasis] = { total: 0, count: 0 };
      }
      costByBasis[m.costBasis].total += m.totalCost;
      costByBasis[m.costBasis].count += 1;
    } else {
      if (m?.costBasis === 'mixed-basis') {
        distinctCostBases.add('mixed-basis');
        costReasons.add('mixed-basis');
      } else if (m?.unavailableReasons?.totalCost) {
        costReasons.add(m.unavailableReasons.totalCost);
      } else {
        costReasons.add('unavailable');
      }
    }
  }

  const cleanRaw = cleanControlRate(cleanAttemptResults);
  const cleanControl = {
    flagged: cleanRaw.flagged,
    eligible: cleanRaw.eligible,
    excluded: cleanAttemptResults.length - cleanRaw.eligible,
    rate: cleanRaw.rate
  };

  const repRates = [];
  for (let rep = 1; rep <= repetitions; rep += 1) {
    const b = repStats.get(rep);
    if (b && b.known > 0) {
      repRates.push(b.hits / b.known);
    }
  }
  const repSpread = computeSpread(repRates);

  const elapsedSpread = computeSpread(elapsedValues);
  const elapsedAvailable = elapsedValues.length;
  const elapsedTotal =
    expectedAttempts > 0 && elapsedAvailable === expectedAttempts
      ? elapsedValues.reduce((a, b) => a + b, 0)
      : null;

  const gateElapsedSpread = computeSpread(gateElapsedValues);
  const gateElapsedAvailable = gateElapsedValues.length;
  const gateElapsedTotal = (() => {
    if (!isV2 || expectedAttempts <= 0 || gateElapsedAvailable !== expectedAttempts) {
      return null;
    }
    let sum = 0n;
    for (const v of gateElapsedValues) {
      sum += BigInt(v);
    }
    return sum <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(sum) : null;
  })();

  const reviewerElapsedMs = {};
  for (const row of cfg.roster) {
    const bucket = reviewerElapsedValues[row.slot];
    const sp = computeSpread(bucket.values);
    reviewerElapsedMs[row.slot] = {
      ...sp,
      availableCount: bucket.values.length,
      unavailableCount: bucket.unavailableCount
    };
  }

  const tokenSpread = computeSpread(tokenValues);
  const tokenAvailable = tokenValues.length;
  const tokenTotal =
    expectedAttempts > 0 && tokenAvailable === expectedAttempts
      ? tokenValues.reduce((a, b) => a + b, 0)
      : null;

  let costBasis = null;
  let costTotal = null;
  let costSpread = { min: null, median: null, max: null };
  const costAvailable = costValues.length;
  if (distinctCostBases.has('mixed-basis') || distinctCostBases.size > 1) {
    costBasis = 'mixed-basis';
    costTotal = null;
    costReasons.add('mixed-basis');
  } else if (distinctCostBases.size === 1) {
    costBasis = [...distinctCostBases][0];
    costSpread = computeSpread(costValues);
    costTotal =
      expectedAttempts > 0 && costAvailable === expectedAttempts
        ? costValues.reduce((a, b) => a + b, 0)
        : null;
  }

  const sortedByBasis = {};
  for (const k of Object.keys(costByBasis).sort(compareAscii)) {
    sortedByBasis[k] = costByBasis[k];
  }

  return {
    id: cfg.id,
    label: cfg.label,
    ...(isV2 ? { reviewMode: cfg.reviewMode } : {}),
    budget: cfg.budget,
    skillVersions: cfg.skillVersions,
    scheduledAttemptCount: expectedAttempts,
    roster: cfg.roster,
    stateCounts,
    reliability: {
      completionRate: expectedAttempts === 0 ? null : stateCounts.complete / expectedAttempts,
      expectedReviewerAttempts,
      failedReviewerAttempts,
      incompleteReviewerAttempts,
      reviewerFailureRate:
        expectedReviewerAttempts === 0 ? null : failedReviewerAttempts / expectedReviewerAttempts,
      interventions: {
        total:
          expectedAttempts > 0 && interventionsKnown === expectedAttempts && interventionsMissing === 0
            ? interventionsTotal
            : null,
        knownCount: interventionsKnown,
        missingCount: expectedAttempts - interventionsKnown,
        expectedCount: expectedAttempts
      }
    },
    quality: {
      completeAttempts,
      excludedNonCompleteAttempts,
      distinctHits,
      knownDefects,
      misses,
      falseClaims,
      duplicates,
      detectionRate: knownDefects === 0 ? null : distinctHits / knownDefects,
      criticalHits,
      criticalTotal,
      criticalDetectionRate: criticalTotal === 0 ? null : criticalHits / criticalTotal,
      attribution,
      repetitionDetectionSpread: {
        ...repSpread,
        values: repRates
      },
      cleanControl
    },
    efficiency: {
      elapsedMs: {
        total: elapsedTotal,
        ...elapsedSpread,
        availableCount: elapsedAvailable,
        unavailableCount: expectedAttempts - elapsedAvailable,
        expectedCount: expectedAttempts,
        unavailableReasons: [...elapsedReasons].sort(compareAscii)
      },
      ...(isV2
        ? {
            gateElapsedMs: {
              basis: 'attempt_reviewer_interval_union_sum',
              total: gateElapsedTotal,
              ...gateElapsedSpread,
              availableCount: gateElapsedAvailable,
              unavailableCount: expectedAttempts - gateElapsedAvailable,
              expectedCount: expectedAttempts,
              unavailableReasons: [...gateElapsedReasons].sort(compareAscii)
            }
          }
        : {}),
      reviewerElapsedMs,
      tokens: {
        total: tokenTotal,
        ...tokenSpread,
        availableCount: tokenAvailable,
        unavailableCount: expectedAttempts - tokenAvailable,
        expectedCount: expectedAttempts,
        unavailableReasons: [...tokenReasons].sort(compareAscii)
      },
      cost: {
        total: costTotal,
        basis: costBasis,
        byBasis: sortedByBasis,
        ...costSpread,
        availableCount: costAvailable,
        unavailableCount: expectedAttempts - costAvailable,
        expectedCount: expectedAttempts,
        unavailableReasons: [...costReasons].sort(compareAscii)
      }
    }
  };
}

function computeReviewModePairMetrics(attemptsA, attemptsB, caseByDigest, allowedSplits, rosterSize) {
  const bySlotA = new Map();
  const bySlotB = new Map();
  for (const a of attemptsA) {
    const cs = caseByDigest.get(a.caseDigest);
    if (cs && allowedSplits.has(cs.split)) {
      bySlotA.set(`${a.caseDigest}::${a.repetition}`, a);
    }
  }
  for (const b of attemptsB) {
    const cs = caseByDigest.get(b.caseDigest);
    if (cs && allowedSplits.has(cs.split)) {
      bySlotB.set(`${b.caseDigest}::${b.repetition}`, b);
    }
  }

  let matchedDefectivePairs = 0;
  let hitsA = 0;
  let hitsB = 0;
  let knownDefects = 0;
  let critHitsA = 0;
  let critHitsB = 0;
  let critTotal = 0;
  const criticalLosses = [];
  const baselineDetectedCases = new Set();
  const baselineDetectedDefects = new Set();

  const matchedCleanA = [];
  const matchedCleanB = [];

  let matchedTokenPairs = 0;
  let tokensABig = 0n;
  let tokensBBig = 0n;
  let matchedGateElapsedPairs = 0;
  let gateElapsedABig = 0n;
  let gateElapsedBBig = 0n;
  let totalScheduledPairs = 0;
  let unsafeNumericInput = false;

  for (const [slotId, attA] of bySlotA.entries()) {
    const attB = bySlotB.get(slotId);
    if (!attB) {
      continue;
    }
    const cs = caseByDigest.get(attA.caseDigest);
    if (!cs) {
      continue;
    }
    totalScheduledPairs += 1;

    // Matched tokens (safe nonnegative integers only).
    const tokA = attA.measurements?.totalTokens ?? null;
    const tokB = attB.measurements?.totalTokens ?? null;
    if (tokA !== null && !isSafeNonNegInt(tokA)) {
      unsafeNumericInput = true;
    }
    if (tokB !== null && !isSafeNonNegInt(tokB)) {
      unsafeNumericInput = true;
    }
    if (isSafeNonNegInt(tokA) && isSafeNonNegInt(tokB)) {
      matchedTokenPairs += 1;
      tokensABig += BigInt(tokA);
      tokensBBig += BigInt(tokB);
    }

    // Matched gate elapsed (union of reviewer intervals per attempt, excluding idle gaps).
    const unionA = computeAttemptIntervalUnionMs(attA, rosterSize);
    const unionB = computeAttemptIntervalUnionMs(attB, rosterSize);
    if (unionA.unsafe || unionB.unsafe) {
      unsafeNumericInput = true;
    }
    if (unionA.value !== null && unionB.value !== null && !unionA.unsafe && !unionB.unsafe) {
      matchedGateElapsedPairs += 1;
      gateElapsedABig += BigInt(unionA.value);
      gateElapsedBBig += BigInt(unionB.value);
    }

    if (cs.isCleanControl) {
      const entryA = {
        status: attA.result ? attA.result.status : attA.state,
        team: attA.result ? attA.result.team : null
      };
      const entryB = {
        status: attB.result ? attB.result.status : attB.state,
        team: attB.result ? attB.result.team : null
      };
      if (cleanControlRate([entryA]).eligible === 1 && cleanControlRate([entryB]).eligible === 1) {
        matchedCleanA.push(entryA);
        matchedCleanB.push(entryB);
      }
      continue;
    }

    if (attA.state === 'complete' && attB.state === 'complete' && attA.result?.team && attB.result?.team) {
      matchedDefectivePairs += 1;
      const validDefectSet = new Set(cs.defectIds);
      const confirmedA = new Set(
        (attA.result.team.confirmedIds ?? []).filter((id) => validDefectSet.has(id))
      );
      const confirmedB = new Set(
        (attB.result.team.confirmedIds ?? []).filter((id) => validDefectSet.has(id))
      );
      hitsA += confirmedA.size;
      hitsB += confirmedB.size;
      knownDefects += cs.defectCount;

      if (confirmedA.size > 0) {
        baselineDetectedCases.add(cs.caseId);
        for (const dId of confirmedA) {
          baselineDetectedDefects.add(`${cs.caseId}::${dId}`);
        }
      }

      for (const critId of cs.criticalDefectIds ?? []) {
        critTotal += 1;
        const foundA = confirmedA.has(critId);
        const foundB = confirmedB.has(critId);
        if (foundA) critHitsA += 1;
        if (foundB) critHitsB += 1;
        if (foundA && !foundB) {
          criticalLosses.push({
            caseId: cs.caseId,
            repetition: attA.repetition,
            defectId: critId
          });
        }
      }
    }
  }

  criticalLosses.sort((x, y) => {
    const cOrd = compareAscii(x.caseId, y.caseId);
    if (cOrd !== 0) return cOrd;
    if (x.repetition !== y.repetition) return x.repetition - y.repetition;
    return compareAscii(x.defectId, y.defectId);
  });

  if (
    tokensABig > BigInt(Number.MAX_SAFE_INTEGER) ||
    tokensBBig > BigInt(Number.MAX_SAFE_INTEGER) ||
    gateElapsedABig > BigInt(Number.MAX_SAFE_INTEGER) ||
    gateElapsedBBig > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    unsafeNumericInput = true;
  }

  const allTokensMatched =
    totalScheduledPairs > 0 && matchedTokenPairs === totalScheduledPairs && !unsafeNumericInput;
  const allGateElapsedMatched =
    totalScheduledPairs > 0 && matchedGateElapsedPairs === totalScheduledPairs && !unsafeNumericInput;

  const cleanRateA = cleanControlRate(matchedCleanA);
  const cleanRateB = cleanControlRate(matchedCleanB);

  return {
    totalScheduledPairs,
    matchedDefectivePairs,
    hitsA,
    hitsB,
    knownDefects,
    detectionA: knownDefects === 0 ? null : hitsA / knownDefects,
    detectionB: knownDefects === 0 ? null : hitsB / knownDefects,
    critHitsA,
    critHitsB,
    critTotal,
    critRateA: critTotal === 0 ? null : critHitsA / critTotal,
    critRateB: critTotal === 0 ? null : critHitsB / critTotal,
    criticalLosses,
    baselineDetectedCasesCount: baselineDetectedCases.size,
    baselineDetectedDefectsCount: baselineDetectedDefects.size,
    cleanRateA,
    cleanRateB,
    tokensA: allTokensMatched ? Number(tokensABig) : null,
    tokensB: allTokensMatched ? Number(tokensBBig) : null,
    gateElapsedA: allGateElapsedMatched ? Number(gateElapsedABig) : null,
    gateElapsedB: allGateElapsedMatched ? Number(gateElapsedBBig) : null,
    unsafeNumericInput
  };
}

function computePooledPairMetrics(attemptsA, attemptsB, caseByDigest, allowedSplits) {
  const bySlotA = new Map();
  const bySlotB = new Map();
  for (const a of attemptsA) {
    const cs = caseByDigest.get(a.caseDigest);
    if (cs && allowedSplits.has(cs.split)) {
      bySlotA.set(`${a.caseDigest}::${a.repetition}`, a);
    }
  }
  for (const b of attemptsB) {
    const cs = caseByDigest.get(b.caseDigest);
    if (cs && allowedSplits.has(cs.split)) {
      bySlotB.set(`${b.caseDigest}::${b.repetition}`, b);
    }
  }

  let matchedDefectivePairs = 0;
  let hitsA = 0;
  let hitsB = 0;
  let knownDefects = 0;
  let critHitsA = 0;
  let critHitsB = 0;
  let critTotal = 0;
  let anyMatchedCriticalLoss = false;

  const matchedCleanA = [];
  const matchedCleanB = [];

  for (const [slotId, attA] of bySlotA.entries()) {
    const attB = bySlotB.get(slotId);
    if (!attB) {
      continue;
    }
    const cs = caseByDigest.get(attA.caseDigest);
    if (!cs) {
      continue;
    }

    if (cs.isCleanControl) {
      const entryA = {
        status: attA.result ? attA.result.status : attA.state,
        team: attA.result ? attA.result.team : null
      };
      const entryB = {
        status: attB.result ? attB.result.status : attB.state,
        team: attB.result ? attB.result.team : null
      };
      // Include a clean pair in matched comparison denominators only when both sides are eligible
      // under 1A cleanControlRate (complete or partial with confirmed false alerts).
      if (cleanControlRate([entryA]).eligible === 1 && cleanControlRate([entryB]).eligible === 1) {
        matchedCleanA.push(entryA);
        matchedCleanB.push(entryB);
      }
      continue;
    }

    if (attA.state === 'complete' && attB.state === 'complete' && attA.result?.team && attB.result?.team) {
      matchedDefectivePairs += 1;
      hitsA += attA.result.team.tp ?? 0;
      hitsB += attB.result.team.tp ?? 0;
      knownDefects += cs.defectCount;

      const cA = criticalHitsForAttempt(attA, cs);
      const cB = criticalHitsForAttempt(attB, cs);
      if (cA !== null && cB !== null) {
        critHitsA += cA;
        critHitsB += cB;
        critTotal += cs.severityTotals.critical;
        if (cB < cA) {
          anyMatchedCriticalLoss = true;
        }
      }
    }
  }

  const cleanRateA = cleanControlRate(matchedCleanA);
  const cleanRateB = cleanControlRate(matchedCleanB);

  return {
    matchedDefectivePairs,
    hitsA,
    hitsB,
    knownDefects,
    detectionA: knownDefects === 0 ? null : hitsA / knownDefects,
    detectionB: knownDefects === 0 ? null : hitsB / knownDefects,
    critHitsA,
    critHitsB,
    critTotal,
    critRateA: critTotal === 0 ? null : critHitsA / critTotal,
    critRateB: critTotal === 0 ? null : critHitsB / critTotal,
    anyMatchedCriticalLoss,
    cleanRateA,
    cleanRateB
  };
}

export function compare(run, options = {}) {
  if (
    typeof run !== 'object' ||
    run === null ||
    Array.isArray(run) ||
    !Array.isArray(run.configurations) ||
    run.configurations.length !== 2 ||
    !Array.isArray(run.cases) ||
    !Array.isArray(run.attempts) ||
    !run.settings
  ) {
    throw new InputError('Invalid Run object for comparison');
  }
  if (run.schemaVersion !== 1 && run.schemaVersion !== 2) {
    throw new IncompatibleFormatError(
      `Unsupported run schemaVersion "${String(run.schemaVersion)}" for comparison`
    );
  }
  const isV2 = run.schemaVersion === 2;
  if (isV2 && run.settings.factor !== 'review mode') {
    throw new IncompatibleFormatError(
      `Unsupported run schemaVersion 2 for factor "${String(run.settings.factor)}"`
    );
  }
  if (!isV2 && run.settings.factor === 'review mode') {
    throw new InputError('Factor "review mode" requires run schemaVersion 2');
  }

  const [cfgA, cfgB] = run.configurations;
  const configById = new Map([
    [cfgA.id, cfgA],
    [cfgB.id, cfgB]
  ]);
  const caseByDigest = new Map(run.cases.map((c) => [c.digest, c]));
  const repetitions = run.settings.repetitions;
  const expectedSlots = run.settings.totalScheduledAttempts;
  const observedSlots = run.attempts.length;

  const configIntegrityOk = verifyConfigurationPairIntegrity(run, options);

  // 1. Reconcile exact (configurationId, caseDigest, repetition) grid and check hard invariants.
  const expectedGrid = new Set();
  for (const cfg of run.configurations) {
    for (const c of run.cases) {
      for (let rep = 1; rep <= repetitions; rep += 1) {
        expectedGrid.add(`${cfg.id}::${c.digest}::${rep}`);
      }
    }
  }

  const seenKeys = new Set();
  const seenGrid = new Set();
  let duplicateSlots = 0;
  let unexpectedSlots = 0;
  const overallStateCounts = emptyStateCounts();
  const failedRows = [];

  let rescoringChecked = 0;
  let rescoringIdentical = 0;
  let rescoringMismatched = 0;
  let rescoringMissing = 0;
  let layoutMatched = true;
  let receiptIntegrityOk = run.settings.workspaceDisclosure === WORKSPACE_DISCLOSURE;

  const attemptsA = [];
  const attemptsB = [];

  for (const att of run.attempts) {
    if (Object.hasOwn(overallStateCounts, att.state)) {
      overallStateCounts[att.state] += 1;
    }

    const gridId = `${att.configurationId}::${att.caseDigest}::${att.repetition}`;
    if (seenKeys.has(att.key) || seenGrid.has(gridId)) {
      duplicateSlots += 1;
    }
    seenKeys.add(att.key);
    seenGrid.add(gridId);

    const cfg = configById.get(att.configurationId);
    const caseSummary = caseByDigest.get(att.caseDigest);
    if (!expectedGrid.has(gridId) || !cfg || !caseSummary) {
      unexpectedSlots += 1;
    }

    if (att.configurationId === cfgA.id) {
      attemptsA.push(att);
    } else if (att.configurationId === cfgB.id) {
      attemptsB.push(att);
    }

    if (att.state !== 'complete') {
      failedRows.push({
        key: att.key,
        configurationId: att.configurationId,
        caseId: att.caseId,
        caseDigest: att.caseDigest,
        repetition: att.repetition,
        state: att.state,
        failures: att.result?.failures ?? [],
        pendingCount: att.result?.pending?.length ?? 0
      });
    }

    if (SUBMITTED_STATES.has(att.state)) {
      rescoringChecked += 1;
      if (
        !att.scoreDigests ||
        typeof att.scoreDigests.first !== 'string' ||
        typeof att.scoreDigests.second !== 'string'
      ) {
        rescoringMissing += 1;
      } else if (isV2) {
        let recomputedDigest = null;
        if (att.result && typeof att.result === 'object' && !Array.isArray(att.result)) {
          try {
            recomputedDigest = sha256Hex(serializeScoreJson(att.result, 0));
          } catch {
            recomputedDigest = null;
          }
        }
        if (
          att.scoreDigests.first === att.scoreDigests.second &&
          att.scoreDigests.equal === true &&
          recomputedDigest !== null &&
          att.scoreDigests.first === recomputedDigest &&
          att.scoreDigests.second === recomputedDigest
        ) {
          rescoringIdentical += 1;
        } else {
          rescoringMismatched += 1;
        }
      } else if (
        att.scoreDigests.first === att.scoreDigests.second &&
        att.scoreDigests.equal === true
      ) {
        rescoringIdentical += 1;
      } else {
        rescoringMismatched += 1;
      }

      const integrity = verifySubmittedAttemptIntegrity(run, att, cfg, caseSummary);
      if (!integrity.layoutOk) {
        layoutMatched = false;
      }
      if (!integrity.receiptOk) {
        receiptIntegrityOk = false;
      }
    }
  }

  let missingSlots = 0;
  for (const slot of expectedGrid) {
    if (!seenGrid.has(slot)) {
      missingSlots += 1;
    }
  }

  const gridReconciled =
    run.cases.length === run.settings.independentCaseCount &&
    expectedSlots === expectedGrid.size &&
    observedSlots === expectedSlots &&
    duplicateSlots === 0 &&
    missingSlots === 0 &&
    unexpectedSlots === 0;

  const rescoringAllIdentical = rescoringMismatched === 0 && rescoringMissing === 0;

  // 2. Summarize each configuration independently.
  const summaryA = summarizeConfiguration(cfgA, attemptsA, caseByDigest, repetitions, isV2);
  const summaryB = summarizeConfiguration(cfgB, attemptsB, caseByDigest, repetitions, isV2);

  // 3. Classify cases by split and clean vs defective.
  const holdoutCases = run.cases.filter((c) => c.split === 'holdout');
  const tuningCases = run.cases.filter((c) => c.split === 'tuning');
  const holdoutCleanCount = holdoutCases.filter((c) => c.isCleanControl).length;
  const holdoutDefectiveCount = holdoutCases.filter((c) => !c.isCleanControl).length;
  const hasHoldouts = holdoutCases.length > 0;

  if (isV2) {
    const rosterSize = cfgA.roster.length;
    const holdoutCriticalRefCount = holdoutCases.reduce(
      (acc, c) => acc + (Array.isArray(c.criticalDefectIds) ? c.criticalDefectIds.length : 0),
      0
    );
    const pooledHoldout = computeReviewModePairMetrics(
      attemptsA,
      attemptsB,
      caseByDigest,
      new Set(['holdout']),
      rosterSize
    );
    const pooledAll = computeReviewModePairMetrics(
      attemptsA,
      attemptsB,
      caseByDigest,
      new Set(['holdout', 'tuning']),
      rosterSize
    );

    const hardFailureReasons = [];
    if (!configIntegrityOk) {
      hardFailureReasons.push(
        'Frozen v2 review-mode configuration pair, eligibility policy, focus map, critical IDs, or termsDigest violates invariants.'
      );
    }
    if (!gridReconciled) {
      hardFailureReasons.push(
        `Grid reconciliation failed (expected=${expectedSlots}, observed=${observedSlots}, missing=${missingSlots}, duplicates=${duplicateSlots}, unexpected=${unexpectedSlots}).`
      );
    }
    if (!rescoringAllIdentical) {
      hardFailureReasons.push(
        `Recorded rescoring hash check failed (mismatched=${rescoringMismatched}, missing=${rescoringMissing}).`
      );
    }
    if (!layoutMatched) {
      hardFailureReasons.push(
        `Execution layout mismatch detected against frozen "${run.settings.executionLayout}".`
      );
    }
    if (!receiptIntegrityOk) {
      hardFailureReasons.push(
        'Missing or mismatched roster, status, receipt identity, token integer safety, exit category, or workspace read-limit disclosure.'
      );
    }
    if (pooledHoldout.unsafeNumericInput || pooledAll.unsafeNumericInput) {
      hardFailureReasons.push(
        'Unsafe or non-integer token or elapsed measurement detected; exact 2B threshold evaluation cannot proceed.'
      );
    }
    if (run.settings.evidenceRequirements?.requireConfinement === true) {
      hardFailureReasons.push(
        'Actual read confinement was required and cannot be provided by workspace scoping alone.'
      );
    }

    const reqEv = run.settings.evidenceRequirements;
    const minDefRequired = Math.max(5, reqEv.minDefectiveCases ?? 1);
    const minCleanRequired = Math.max(1, reqEv.minCleanControls ?? 1);
    const minBaselineDistinctCases = 5;
    const minCriticalRefs = 1;
    const att = run.settings.holdoutAttestation;
    const allCasesAttestedHoldouts =
      tuningCases.length === 0 &&
      holdoutCases.length === run.cases.length &&
      att !== null &&
      att !== undefined &&
      att.attestedUnseen === true &&
      att.fixedBeforeTuning === true;

    const guardPool = hasHoldouts ? pooledHoldout : pooledAll;
    const regressionReasons = [];
    const criticalLossDetected = run.source === 'live' && guardPool.criticalLosses.length > 0;
    const cleanFprIncreased =
      run.source === 'live' &&
      guardPool.cleanRateA.eligible > 0 &&
      guardPool.cleanRateB.eligible > 0 &&
      BigInt(guardPool.cleanRateB.flagged) * BigInt(guardPool.cleanRateA.eligible) >
        BigInt(guardPool.cleanRateA.flagged) * BigInt(guardPool.cleanRateB.eligible);
    const detectionRegressed =
      run.source === 'live' &&
      guardPool.knownDefects > 0 &&
      guardPool.hitsB < guardPool.hitsA;

    if (detectionRegressed) {
      regressionReasons.push(
        `Demonstrated team detection regression on matched inputs (A=${guardPool.hitsA}/${guardPool.knownDefects}, B=${guardPool.hitsB}/${guardPool.knownDefects}).`
      );
    }
    if (criticalLossDetected) {
      regressionReasons.push(
        `Demonstrated matched critical defect loss by identity (${guardPool.criticalLosses.length} loss(es): ${guardPool.criticalLosses.map((l) => `${l.caseId}@r${l.repetition}:${l.defectId}`).join(', ')}).`
      );
    }
    if (cleanFprIncreased) {
      regressionReasons.push(
        `Demonstrated clean-control false-alert rate increase (A=${guardPool.cleanRateA.flagged}/${guardPool.cleanRateA.eligible}, B=${guardPool.cleanRateB.flagged}/${guardPool.cleanRateB.eligible}).`
      );
    }

    const hasProjectContext = typeof options?.project === 'string' && options.project.trim().length > 0;
    const termsDigestVerified = hasProjectContext && configIntegrityOk;
    const insufficiencyReasons = [];
    if (!hasProjectContext) {
      insufficiencyReasons.push(
        'Project context (options.project) is required to verify v2 frozen termsDigest; 2B eligibility is unavailable without project context.'
      );
    }
    if (run.source !== 'live') {
      insufficiencyReasons.push('Replay rehearsal is permanently ineligible as live 2B promotion evidence.');
    }
    if (
      run.settings.preset !== 'Standard' &&
      !(run.settings.preset === 'Full' && run.settings.explicitFull === true)
    ) {
      insufficiencyReasons.push(
        `Preset "${run.settings.preset}" is insufficient for 2B promotion eligibility (requires Standard or explicit Full).`
      );
    }
    if (overallStateCounts.complete !== expectedSlots) {
      insufficiencyReasons.push(
        `Incomplete execution: ${overallStateCounts.complete} of ${expectedSlots} scheduled attempts completed.`
      );
    }
    if (!allCasesAttestedHoldouts) {
      if (!hasHoldouts) {
        insufficiencyReasons.push(
          'Tuning-only case set cannot establish 2B holdout eligibility or relative promotion claims.'
        );
      } else if (tuningCases.length > 0) {
        insufficiencyReasons.push(
          `Mixed tuning and holdout case set (${tuningCases.length} tuning, ${holdoutCases.length} holdout): 2B eligibility requires all cases to be attested holdouts.`
        );
      } else {
        insufficiencyReasons.push('Missing holdout attestation (attestedUnseen and fixedBeforeTuning).');
      }
    }
    if (holdoutDefectiveCount < minDefRequired) {
      insufficiencyReasons.push(
        `Holdout set has ${holdoutDefectiveCount} distinct defective cases, fewer than required ${minDefRequired}.`
      );
    }
    if (holdoutCleanCount < minCleanRequired) {
      insufficiencyReasons.push(
        `Holdout set has ${holdoutCleanCount} clean control cases, fewer than required ${minCleanRequired}.`
      );
    }
    if (holdoutCriticalRefCount < minCriticalRefs) {
      insufficiencyReasons.push(
        `Holdout set has ${holdoutCriticalRefCount} critical reference defects, fewer than required ${minCriticalRefs}.`
      );
    }
    if (pooledHoldout.knownDefects === 0) {
      insufficiencyReasons.push('No matched holdout defective denominator is available.');
    } else if (pooledHoldout.hitsA === 0) {
      insufficiencyReasons.push(
        'Zero baseline team detection on matched holdouts; relative detection gain is undefined.'
      );
    } else if (
      pooledHoldout.baselineDetectedCasesCount < minBaselineDistinctCases ||
      pooledHoldout.baselineDetectedDefectsCount < minBaselineDistinctCases
    ) {
      insufficiencyReasons.push(
        `Baseline detected defects on ${pooledHoldout.baselineDetectedCasesCount} distinct holdout cases (${pooledHoldout.baselineDetectedDefectsCount} distinct case+defect pairs), fewer than required ${minBaselineDistinctCases}.`
      );
    }
    if (pooledHoldout.cleanRateA.eligible === 0 || pooledHoldout.cleanRateB.eligible === 0) {
      insufficiencyReasons.push('No matched eligible clean-control holdout denominator is available.');
    }
    if (pooledHoldout.tokensA === null || pooledHoldout.tokensB === null) {
      insufficiencyReasons.push('Required matched token measurements are unavailable for one or more attempts.');
    } else if (pooledHoldout.tokensA === 0) {
      insufficiencyReasons.push('Zero baseline token total on matched holdouts; relative token overhead is undefined.');
    }
    if (pooledHoldout.gateElapsedA === null || pooledHoldout.gateElapsedB === null) {
      insufficiencyReasons.push(
        'Required matched reviewer interval elapsed measurements are unavailable for one or more attempts.'
      );
    } else if (pooledHoldout.gateElapsedA === 0) {
      insufficiencyReasons.push(
        'Zero baseline gate elapsed total on matched holdouts; relative elapsed overhead is undefined.'
      );
    }
    if (
      reqEv.requireCost &&
      (summaryA.efficiency.cost.total === null ||
        summaryB.efficiency.cost.total === null ||
        summaryA.efficiency.cost.basis !== summaryB.efficiency.cost.basis ||
        summaryA.efficiency.cost.basis === 'mixed-basis' ||
        summaryA.efficiency.cost.basis === 'unknown' ||
        summaryA.efficiency.cost.basis === null)
    ) {
      insufficiencyReasons.push('Required same-basis cost measurements are unavailable.');
    }

    const sufficientEvidence = hardFailureReasons.length === 0 && insufficiencyReasons.length === 0;

    // Exact integer threshold evaluation for 2B gate.
    let detectionGainStatus = 'unavailable';
    let criticalLossStatus = 'unavailable';
    let cleanFprStatus = 'unavailable';
    let tokenOverheadStatus = 'unavailable';
    let elapsedOverheadStatus = 'unavailable';
    const targetMissReasons = [];

    if (hardFailureReasons.length === 0 && run.source === 'live') {
      if (criticalLossDetected) {
        criticalLossStatus = 'fail';
      } else if (sufficientEvidence && holdoutCriticalRefCount >= minCriticalRefs) {
        criticalLossStatus = 'pass';
      }

      if (cleanFprIncreased) {
        cleanFprStatus = 'fail';
      } else if (sufficientEvidence) {
        cleanFprStatus = 'pass';
      }

      if (detectionRegressed) {
        detectionGainStatus = 'fail';
      } else if (sufficientEvidence) {
        const passDet = 5n * BigInt(pooledHoldout.hitsB) >= 6n * BigInt(pooledHoldout.hitsA);
        detectionGainStatus = passDet ? 'pass' : 'fail';
        if (!passDet) {
          const pct = (((pooledHoldout.hitsB - pooledHoldout.hitsA) / pooledHoldout.hitsA) * 100).toFixed(2);
          targetMissReasons.push(
            `Team detection gain (${pct}%, A=${pooledHoldout.hitsA} vs B=${pooledHoldout.hitsB} of ${pooledHoldout.knownDefects}) is below the 20% relative improvement threshold.`
          );
        }
      }

      if (sufficientEvidence) {
        const passTok = 20n * BigInt(pooledHoldout.tokensB) <= 23n * BigInt(pooledHoldout.tokensA);
        tokenOverheadStatus = passTok ? 'pass' : 'fail';
        if (!passTok) {
          const pct = (((pooledHoldout.tokensB - pooledHoldout.tokensA) / pooledHoldout.tokensA) * 100).toFixed(2);
          targetMissReasons.push(
            `Token overhead (${pct}%, A=${pooledHoldout.tokensA} vs B=${pooledHoldout.tokensB}) exceeds the 15% overhead limit.`
          );
        }

        const passElap =
          5n * BigInt(pooledHoldout.gateElapsedB) <= 6n * BigInt(pooledHoldout.gateElapsedA);
        elapsedOverheadStatus = passElap ? 'pass' : 'fail';
        if (!passElap) {
          const pct = (
            ((pooledHoldout.gateElapsedB - pooledHoldout.gateElapsedA) / pooledHoldout.gateElapsedA) *
            100
          ).toFixed(2);
          targetMissReasons.push(
            `Gate elapsed overhead (${pct}%, interval union A=${pooledHoldout.gateElapsedA}ms vs B=${pooledHoldout.gateElapsedB}ms) exceeds the 20% overhead limit.`
          );
        }
      }
    }

    let verdict;
    const reasons = [];
    if (hardFailureReasons.length > 0 || regressionReasons.length > 0 || targetMissReasons.length > 0) {
      verdict = 'below target';
      reasons.push(...hardFailureReasons, ...regressionReasons, ...targetMissReasons, ...insufficiencyReasons);
    } else if (insufficiencyReasons.length > 0) {
      verdict = 'inconclusive';
      reasons.push(...insufficiencyReasons);
    } else {
      verdict = 'eligible';
      reasons.push(
        'Eligible for 2B review-mode promotion checkpoint; default remains general until explicit user approval.'
      );
    }
    reasons.push(WORKSPACE_DISCLOSURE);
    reasons.push(REVIEW_MODE_MEASUREMENT_DISCLOSURE);

    const metricPool = allCasesAttestedHoldouts ? pooledHoldout : hasHoldouts ? pooledHoldout : pooledAll;
    const unavailReason =
      hardFailureReasons.length > 0
        ? 'hard_check_failed'
        : !hasProjectContext
          ? 'missing_project_context'
          : run.source !== 'live'
            ? 'replay_source'
            : !hasHoldouts
              ? 'tuning_only'
              : tuningCases.length > 0
                ? 'mixed_tuning_holdout'
                : 'insufficient_data';

    let detRelative = null;
    let detRelativeUnavailableReason = null;
    if (sufficientEvidence && pooledHoldout.hitsA > 0) {
      detRelative = (pooledHoldout.hitsB - pooledHoldout.hitsA) / pooledHoldout.hitsA;
    } else if (!hasProjectContext) {
      detRelativeUnavailableReason = 'missing_project_context';
    } else if (metricPool.detectionA === null || metricPool.detectionB === null) {
      detRelativeUnavailableReason = 'missing_denominator';
    } else if (metricPool.hitsA === 0) {
      detRelativeUnavailableReason = 'zero_baseline';
    } else {
      detRelativeUnavailableReason = unavailReason;
    }

    const detDelta =
      allCasesAttestedHoldouts &&
      termsDigestVerified &&
      hardFailureReasons.length === 0 &&
      metricPool.detectionA !== null &&
      metricPool.detectionB !== null
        ? metricPool.detectionB - metricPool.detectionA
        : null;

    const critDelta =
      allCasesAttestedHoldouts &&
      termsDigestVerified &&
      hardFailureReasons.length === 0 &&
      metricPool.critRateA !== null &&
      metricPool.critRateB !== null
        ? metricPool.critRateB - metricPool.critRateA
        : null;

    const cleanDelta =
      allCasesAttestedHoldouts &&
      termsDigestVerified &&
      hardFailureReasons.length === 0 &&
      metricPool.cleanRateA.rate !== null &&
      metricPool.cleanRateB.rate !== null
        ? metricPool.cleanRateB.rate - metricPool.cleanRateA.rate
        : null;

    const pairedV2Efficiency = (valA, valB, basis = null) => {
      if (valA === null || valB === null) {
        return {
          absolute: { a: valA, b: valB },
          delta: null,
          relative: null,
          ...(basis !== null ? { basis } : {}),
          unavailableReason: 'unavailable'
        };
      }
      const delta = valB - valA;
      if (!sufficientEvidence) {
        return {
          absolute: { a: valA, b: valB },
          delta: null,
          relative: null,
          ...(basis !== null ? { basis } : {}),
          unavailableReason: unavailReason
        };
      }
      if (valA === 0) {
        return {
          absolute: { a: valA, b: valB },
          delta,
          relative: null,
          ...(basis !== null ? { basis } : {}),
          unavailableReason: 'zero_baseline'
        };
      }
      return {
        absolute: { a: valA, b: valB },
        delta,
        relative: delta / valA,
        ...(basis !== null ? { basis } : {}),
        unavailableReason: null
      };
    };

    const sameCostBasis =
      summaryA.efficiency.cost.basis !== null &&
      summaryA.efficiency.cost.basis === summaryB.efficiency.cost.basis &&
      summaryA.efficiency.cost.basis !== 'mixed-basis' &&
      summaryA.efficiency.cost.basis !== 'unknown';

    const costMetric = sameCostBasis
      ? pairedV2Efficiency(
          summaryA.efficiency.cost.total,
          summaryB.efficiency.cost.total,
          summaryA.efficiency.cost.basis
        )
      : {
          absolute: { a: summaryA.efficiency.cost.total, b: summaryB.efficiency.cost.total },
          delta: null,
          relative: null,
          basis:
            summaryA.efficiency.cost.basis !== summaryB.efficiency.cost.basis
              ? 'mixed-basis'
              : summaryA.efficiency.cost.basis,
          unavailableReason:
            summaryA.efficiency.cost.basis &&
            summaryB.efficiency.cost.basis &&
            summaryA.efficiency.cost.basis !== summaryB.efficiency.cost.basis
              ? 'mixed-basis'
              : 'unavailable'
        };

    const tokensMetric = pairedV2Efficiency(metricPool.tokensA, metricPool.tokensB);
    const gateElapsedMetric = pairedV2Efficiency(
      metricPool.gateElapsedA,
      metricPool.gateElapsedB,
      'attempt_reviewer_interval_union_sum'
    );
    const slotElapsedMetric = pairedV2Efficiency(
      summaryA.efficiency.elapsedMs.total,
      summaryB.efficiency.elapsedMs.total,
      'attempt_slot_span_ms'
    );

    return {
      schemaVersion: 2,
      source: run.source,
      asOf: deriveAsOf(run),
      configurations: [summaryA, summaryB],
      coverage: {
        runId: run.id,
        preset: run.settings.preset,
        factor: run.settings.factor,
        variedSlot: null,
        executionLayout: run.settings.executionLayout,
        environment: run.settings.environment,
        termsDigest: run.settings.termsDigest,
        expectedSlots,
        observedSlots,
        missingSlots,
        duplicateSlots,
        unexpectedSlots,
        gridReconciled,
        configIntegrityOk,
        termsDigestVerified,
        layoutMatched,
        receiptIntegrityOk,
        repetitions,
        independentCases: {
          total: run.cases.length,
          holdout: holdoutCases.length,
          tuning: tuningCases.length,
          holdoutCleanControls: holdoutCleanCount,
          holdoutDefectiveCases: holdoutDefectiveCount,
          holdoutCriticalReferences: holdoutCriticalRefCount
        },
        stateCounts: overallStateCounts,
        rescoring: {
          checked: rescoringChecked,
          identical: rescoringIdentical,
          mismatched: rescoringMismatched,
          missing: rescoringMissing,
          allIdentical: rescoringAllIdentical
        },
        failedRows
      },
      metrics: {
        scope: allCasesAttestedHoldouts
          ? 'matched_holdout'
          : hasHoldouts
            ? 'mixed_tuning_holdout'
            : 'matched_tuning',
        detection: {
          absolute: { a: metricPool.detectionA, b: metricPool.detectionB },
          hits: { a: metricPool.hitsA, b: metricPool.hitsB },
          knownDefects: metricPool.knownDefects,
          delta: detDelta,
          relative: detRelative,
          relativeUnavailableReason: detRelativeUnavailableReason
        },
        criticalDetection: {
          absolute: { a: metricPool.critRateA, b: metricPool.critRateB },
          hits: { a: metricPool.critHitsA, b: metricPool.critHitsB },
          total: metricPool.critTotal,
          delta: critDelta
        },
        cleanFalseAlertRate: {
          absolute: { a: metricPool.cleanRateA.rate, b: metricPool.cleanRateB.rate },
          flagged: { a: metricPool.cleanRateA.flagged, b: metricPool.cleanRateB.flagged },
          eligible: { a: metricPool.cleanRateA.eligible, b: metricPool.cleanRateB.eligible },
          delta: cleanDelta
        },
        elapsedMs: slotElapsedMetric,
        gateElapsedMs: gateElapsedMetric,
        tokens: tokensMetric,
        cost: costMetric
      },
      gate: {
        policyId: 'review-mode-2b-v1',
        thresholds: {
          detectionGain: {
            status: detectionGainStatus,
            target: '>= 20%',
            hitsA: metricPool.hitsA,
            hitsB: metricPool.hitsB,
            knownDefects: metricPool.knownDefects,
            relative: detRelative
          },
          criticalLoss: {
            status: criticalLossStatus,
            target: '0 matched critical losses by identity',
            lossCount: guardPool.criticalLosses.length,
            criticalReferenceCount: holdoutCriticalRefCount
          },
          cleanFalseAlertRate: {
            status: cleanFprStatus,
            target: '<= baseline clean false-alert rate',
            flaggedA: metricPool.cleanRateA.flagged,
            eligibleA: metricPool.cleanRateA.eligible,
            flaggedB: metricPool.cleanRateB.flagged,
            eligibleB: metricPool.cleanRateB.eligible
          },
          tokenOverhead: {
            status: tokenOverheadStatus,
            target: '<= 15%',
            tokensA: metricPool.tokensA,
            tokensB: metricPool.tokensB,
            relative: tokensMetric.relative
          },
          elapsedOverhead: {
            status: elapsedOverheadStatus,
            target: '<= 20%',
            basis: 'attempt_reviewer_interval_union_sum',
            elapsedMsA: metricPool.gateElapsedA,
            elapsedMsB: metricPool.gateElapsedB,
            relative: gateElapsedMetric.relative
          }
        },
        criticalLosses: guardPool.criticalLosses,
        floors: {
          allCasesAttestedHoldouts,
          defectiveHoldoutCases: { observed: holdoutDefectiveCount, required: minDefRequired },
          baselineDetectedDistinctCases: {
            observed: pooledHoldout.baselineDetectedCasesCount,
            required: minBaselineDistinctCases
          },
          baselineDetectedDistinctDefects: {
            observed: pooledHoldout.baselineDetectedDefectsCount,
            required: minBaselineDistinctCases
          },
          cleanControls: { observed: holdoutCleanCount, required: minCleanRequired },
          criticalReferences: { observed: holdoutCriticalRefCount, required: minCriticalRefs }
        }
      },
      verdict,
      reasons
    };
  }

  const pooledHoldout = computePooledPairMetrics(
    attemptsA,
    attemptsB,
    caseByDigest,
    new Set(['holdout'])
  );
  const pooledAll = computePooledPairMetrics(
    attemptsA,
    attemptsB,
    caseByDigest,
    new Set(['holdout', 'tuning'])
  );

  // 4. Evaluate hard checks, demonstrated regression guards (before insufficiency), then sufficiency.
  const hardFailureReasons = [];
  if (!configIntegrityOk) {
    hardFailureReasons.push(
      'Frozen configuration pair violates matched-factor, roster, budget, or skill-version invariants.'
    );
  }
  if (!gridReconciled) {
    hardFailureReasons.push(
      `Grid reconciliation failed (expected=${expectedSlots}, observed=${observedSlots}, missing=${missingSlots}, duplicates=${duplicateSlots}, unexpected=${unexpectedSlots}).`
    );
  }
  if (!rescoringAllIdentical) {
    hardFailureReasons.push(
      `Recorded rescoring hash check failed (mismatched=${rescoringMismatched}, missing=${rescoringMissing}).`
    );
  }
  if (!layoutMatched) {
    hardFailureReasons.push(
      `Execution layout mismatch detected against frozen "${run.settings.executionLayout}".`
    );
  }
  if (!receiptIntegrityOk) {
    hardFailureReasons.push(
      'Missing or mismatched roster, status, receipt identity, exit category, or workspace read-limit disclosure.'
    );
  }
  if (run.settings.evidenceRequirements?.requireConfinement === true) {
    hardFailureReasons.push(
      'Actual read confinement was required and cannot be provided by workspace scoping alone.'
    );
  }

  const guardPool = hasHoldouts ? pooledHoldout : pooledAll;
  const regressionReasons = [];
  if (run.source === 'live') {
    if (
      guardPool.detectionA !== null &&
      guardPool.detectionB !== null &&
      guardPool.detectionB < guardPool.detectionA
    ) {
      regressionReasons.push(
        `Demonstrated detection regression on matched inputs (A=${guardPool.detectionA.toFixed(4)}, B=${guardPool.detectionB.toFixed(4)}).`
      );
    }
    if (guardPool.anyMatchedCriticalLoss || guardPool.critHitsB < guardPool.critHitsA) {
      regressionReasons.push(
        `Demonstrated critical defect detection loss on matched inputs (A=${guardPool.critHitsA}, B=${guardPool.critHitsB}).`
      );
    }
    if (
      guardPool.cleanRateA.rate !== null &&
      guardPool.cleanRateB.rate !== null &&
      guardPool.cleanRateB.rate > guardPool.cleanRateA.rate
    ) {
      regressionReasons.push(
        `Demonstrated clean-control false-alert rate regression (A=${guardPool.cleanRateA.rate.toFixed(4)}, B=${guardPool.cleanRateB.rate.toFixed(4)}).`
      );
    }
  }

  const insufficiencyReasons = [];
  const reqEv = run.settings.evidenceRequirements;
  if (run.source !== 'live') {
    insufficiencyReasons.push('Replay rehearsal is permanently ineligible as live promotion evidence.');
  }
  if (
    run.settings.preset !== 'Standard' &&
    !(run.settings.preset === 'Full' && run.settings.explicitFull === true)
  ) {
    insufficiencyReasons.push(
      `Preset "${run.settings.preset}" is insufficient for promotion eligibility (requires Standard or explicit Full).`
    );
  }
  if (overallStateCounts.complete !== expectedSlots) {
    insufficiencyReasons.push(
      `Incomplete execution: ${overallStateCounts.complete} of ${expectedSlots} scheduled attempts completed.`
    );
  }
  if (!hasHoldouts) {
    insufficiencyReasons.push(
      'Tuning-only case set cannot establish holdout eligibility or relative promotion claims.'
    );
  } else {
    const att = run.settings.holdoutAttestation;
    if (!att || att.attestedUnseen !== true || att.fixedBeforeTuning !== true) {
      insufficiencyReasons.push('Missing holdout attestation (attestedUnseen and fixedBeforeTuning).');
    }
    const minDef = Math.max(1, reqEv.minDefectiveCases ?? 1);
    const minClean = Math.max(1, reqEv.minCleanControls ?? 1);
    if (holdoutDefectiveCount < minDef) {
      insufficiencyReasons.push(
        `Holdout set has ${holdoutDefectiveCount} defective cases, fewer than required ${minDef}.`
      );
    }
    if (holdoutCleanCount < minClean) {
      insufficiencyReasons.push(
        `Holdout set has ${holdoutCleanCount} clean control cases, fewer than required ${minClean}.`
      );
    }
    if (pooledHoldout.knownDefects === 0) {
      insufficiencyReasons.push('No matched holdout defective denominator is available.');
    } else if (pooledHoldout.hitsA === 0) {
      insufficiencyReasons.push(
        'Zero baseline detection on matched holdouts; relative detection gain is undefined.'
      );
    }
    if (pooledHoldout.cleanRateA.eligible === 0 || pooledHoldout.cleanRateB.eligible === 0) {
      insufficiencyReasons.push('No matched eligible clean-control holdout denominator is available.');
    }
  }

  if (
    reqEv.requireElapsedMs &&
    (summaryA.efficiency.elapsedMs.total === null || summaryB.efficiency.elapsedMs.total === null)
  ) {
    insufficiencyReasons.push('Required elapsed time measurements are unavailable for one or more attempts.');
  }
  if (
    reqEv.requireTokens &&
    (summaryA.efficiency.tokens.total === null || summaryB.efficiency.tokens.total === null)
  ) {
    insufficiencyReasons.push('Required token measurements are unavailable for one or more attempts.');
  }
  if (
    reqEv.requireCost &&
    (summaryA.efficiency.cost.total === null ||
      summaryB.efficiency.cost.total === null ||
      summaryA.efficiency.cost.basis !== summaryB.efficiency.cost.basis ||
      summaryA.efficiency.cost.basis === 'mixed-basis' ||
      summaryA.efficiency.cost.basis === 'unknown' ||
      summaryA.efficiency.cost.basis === null)
  ) {
    insufficiencyReasons.push('Required same-basis cost measurements are unavailable.');
  }

  let verdict;
  const reasons = [];
  if (hardFailureReasons.length > 0 || regressionReasons.length > 0) {
    verdict = 'below target';
    reasons.push(...hardFailureReasons, ...regressionReasons, ...insufficiencyReasons);
  } else if (insufficiencyReasons.length > 0) {
    verdict = 'inconclusive';
    reasons.push(...insufficiencyReasons);
  } else {
    verdict = 'eligible';
    reasons.push('Eligible for 1B checkpoint only; default unchanged and no 2B promotion claim is made.');
  }
  reasons.push(WORKSPACE_DISCLOSURE);

  // 5. Build paired metrics: show absolute always; suppress ALL relative gains whenever proof is insufficient or hard checks fail.
  const metricPool = hasHoldouts ? pooledHoldout : pooledAll;
  const sufficientForRelative =
    hardFailureReasons.length === 0 && insufficiencyReasons.length === 0;

  let detRelative = null;
  let detRelativeUnavailableReason = null;
  if (run.source !== 'live') {
    detRelativeUnavailableReason = 'replay_source';
  } else if (!hasHoldouts) {
    detRelativeUnavailableReason = 'tuning_only';
  } else if (metricPool.detectionA === null || metricPool.detectionB === null) {
    detRelativeUnavailableReason = 'missing_denominator';
  } else if (metricPool.detectionA === 0) {
    detRelativeUnavailableReason = 'zero_baseline';
  } else if (hardFailureReasons.length > 0) {
    detRelativeUnavailableReason = 'hard_check_failed';
  } else if (!sufficientForRelative) {
    detRelativeUnavailableReason = 'insufficient_data';
  } else {
    detRelative = (metricPool.detectionB - metricPool.detectionA) / metricPool.detectionA;
  }

  const detDelta =
    hasHoldouts &&
    hardFailureReasons.length === 0 &&
    metricPool.detectionA !== null &&
    metricPool.detectionB !== null
      ? metricPool.detectionB - metricPool.detectionA
      : null;

  const critDelta =
    hasHoldouts &&
    hardFailureReasons.length === 0 &&
    metricPool.critRateA !== null &&
    metricPool.critRateB !== null
      ? metricPool.critRateB - metricPool.critRateA
      : null;

  const cleanDelta =
    hasHoldouts &&
    hardFailureReasons.length === 0 &&
    metricPool.cleanRateA.rate !== null &&
    metricPool.cleanRateB.rate !== null
      ? metricPool.cleanRateB.rate - metricPool.cleanRateA.rate
      : null;

  const pairedEfficiency = (valA, valB, basis = null) => {
    if (valA === null || valB === null) {
      return {
        absolute: { a: valA, b: valB },
        delta: null,
        relative: null,
        ...(basis !== null ? { basis } : {}),
        unavailableReason: 'unavailable'
      };
    }
    const delta = valB - valA;
    if (!sufficientForRelative) {
      return {
        absolute: { a: valA, b: valB },
        delta: null,
        relative: null,
        ...(basis !== null ? { basis } : {}),
        unavailableReason:
          run.source !== 'live'
            ? 'replay_source'
            : !hasHoldouts
              ? 'tuning_only'
              : hardFailureReasons.length > 0
                ? 'hard_check_failed'
                : 'insufficient_data'
      };
    }
    if (valA === 0) {
      return {
        absolute: { a: valA, b: valB },
        delta,
        relative: null,
        ...(basis !== null ? { basis } : {}),
        unavailableReason: 'zero_baseline'
      };
    }
    return {
      absolute: { a: valA, b: valB },
      delta,
      relative: delta / valA,
      ...(basis !== null ? { basis } : {}),
      unavailableReason: null
    };
  };

  const sameCostBasis =
    summaryA.efficiency.cost.basis !== null &&
    summaryA.efficiency.cost.basis === summaryB.efficiency.cost.basis &&
    summaryA.efficiency.cost.basis !== 'mixed-basis' &&
    summaryA.efficiency.cost.basis !== 'unknown';

  const costMetric = sameCostBasis
    ? pairedEfficiency(
        summaryA.efficiency.cost.total,
        summaryB.efficiency.cost.total,
        summaryA.efficiency.cost.basis
      )
    : {
        absolute: { a: summaryA.efficiency.cost.total, b: summaryB.efficiency.cost.total },
        delta: null,
        relative: null,
        basis:
          summaryA.efficiency.cost.basis !== summaryB.efficiency.cost.basis
            ? 'mixed-basis'
            : summaryA.efficiency.cost.basis,
        unavailableReason:
          summaryA.efficiency.cost.basis &&
          summaryB.efficiency.cost.basis &&
          summaryA.efficiency.cost.basis !== summaryB.efficiency.cost.basis
            ? 'mixed-basis'
            : 'unavailable'
      };

  return {
    schemaVersion: 1,
    source: run.source,
    asOf: deriveAsOf(run),
    configurations: [summaryA, summaryB],
    coverage: {
      runId: run.id,
      preset: run.settings.preset,
      factor: run.settings.factor,
      variedSlot: run.settings.variedSlot,
      executionLayout: run.settings.executionLayout,
      environment: run.settings.environment,
      termsDigest: run.settings.termsDigest,
      expectedSlots,
      observedSlots,
      missingSlots,
      duplicateSlots,
      unexpectedSlots,
      gridReconciled,
      configIntegrityOk,
      layoutMatched,
      receiptIntegrityOk,
      repetitions,
      independentCases: {
        total: run.cases.length,
        holdout: holdoutCases.length,
        tuning: tuningCases.length,
        holdoutCleanControls: holdoutCleanCount,
        holdoutDefectiveCases: holdoutDefectiveCount
      },
      stateCounts: overallStateCounts,
      rescoring: {
        checked: rescoringChecked,
        identical: rescoringIdentical,
        mismatched: rescoringMismatched,
        missing: rescoringMissing,
        allIdentical: rescoringAllIdentical
      },
      failedRows
    },
    metrics: {
      scope: hasHoldouts ? 'matched_holdout' : 'matched_tuning',
      detection: {
        absolute: { a: metricPool.detectionA, b: metricPool.detectionB },
        hits: { a: metricPool.hitsA, b: metricPool.hitsB },
        knownDefects: metricPool.knownDefects,
        delta: detDelta,
        relative: detRelative,
        relativeUnavailableReason: detRelativeUnavailableReason
      },
      criticalDetection: {
        absolute: { a: metricPool.critRateA, b: metricPool.critRateB },
        hits: { a: metricPool.critHitsA, b: metricPool.critHitsB },
        total: metricPool.critTotal,
        delta: critDelta
      },
      cleanFalseAlertRate: {
        absolute: { a: metricPool.cleanRateA.rate, b: metricPool.cleanRateB.rate },
        flagged: { a: metricPool.cleanRateA.flagged, b: metricPool.cleanRateB.flagged },
        eligible: { a: metricPool.cleanRateA.eligible, b: metricPool.cleanRateB.eligible },
        delta: cleanDelta
      },
      elapsedMs: pairedEfficiency(
        summaryA.efficiency.elapsedMs.total,
        summaryB.efficiency.elapsedMs.total
      ),
      tokens: pairedEfficiency(
        summaryA.efficiency.tokens.total,
        summaryB.efficiency.tokens.total
      ),
      cost: costMetric
    },
    verdict,
    reasons
  };
}

function fmtNum(val) {
  return val === null || val === undefined ? 'unavailable' : String(val);
}

function fmtPct(val) {
  return val === null || val === undefined ? 'unavailable' : `${(val * 100).toFixed(2)}%`;
}

function fmtSpread(sp) {
  if (!sp || sp.min === null) {
    return 'unavailable';
  }
  return `${sp.min} / ${sp.median} / ${sp.max}`;
}

export function renderComparisonMarkdown(comparison) {
  const [cfgA, cfgB] = comparison.configurations;
  const cov = comparison.coverage;
  const m = comparison.metrics;
  const factorLine = comparison.gate
    ? `- Factor: ${cov.factor} (A: ${cfgA.reviewMode} vs B: ${cfgB.reviewMode})`
    : `- Factor: ${cov.factor} (varied slot ${cov.variedSlot})`;
  const lines = [
    `# Benchmark comparison: ${cov.runId}`,
    '',
    `- Schema version: ${comparison.schemaVersion}`,
    `- Source: ${comparison.source}`,
    `- As of: ${comparison.asOf}`,
    `- Preset: ${cov.preset}`,
    factorLine,
    `- Verdict: ${comparison.verdict}`,
    `- Grid reconciled: ${cov.gridReconciled} (${cov.observedSlots}/${cov.expectedSlots} slots)`,
    `- Rescoring identical: ${cov.rescoring.allIdentical} (${cov.rescoring.identical}/${cov.rescoring.checked} checked)`,
    '',
    '## Reasons and disclosures',
    ''
  ];

  for (const reason of comparison.reasons) {
    lines.push(`- ${reason}`);
  }

  lines.push(
    '',
    '## Configuration summary',
    '',
    '| Config | Scheduled | Complete | Partial | Failed | Incomplete | Completion | Reviewer failure | Detection | Critical | Clean FPR | Elapsed total (ms) | Tokens total | Cost total (basis) |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'
  );

  for (const cfg of [cfgA, cfgB]) {
    const costCell =
      cfg.efficiency.cost.total === null
        ? `unavailable (${cfg.efficiency.cost.basis ?? 'none'})`
        : `${cfg.efficiency.cost.total} (${cfg.efficiency.cost.basis})`;
    lines.push(
      `| ${cfg.id} | ${cfg.scheduledAttemptCount} | ${cfg.stateCounts.complete} | ${cfg.stateCounts.partial} | ${cfg.stateCounts.failed} | ${cfg.stateCounts.incomplete} | ${fmtPct(cfg.reliability.completionRate)} | ${fmtPct(cfg.reliability.reviewerFailureRate)} | ${fmtPct(cfg.quality.detectionRate)} | ${fmtPct(cfg.quality.criticalDetectionRate)} | ${fmtPct(cfg.quality.cleanControl.rate)} | ${fmtNum(cfg.efficiency.elapsedMs.total)} | ${fmtNum(cfg.efficiency.tokens.total)} | ${costCell} |`
    );
  }

  lines.push(
    '',
    '## Paired comparison',
    '',
    `- Scope: ${m.scope}`,
    `- Detection (A vs B): ${fmtPct(m.detection.absolute.a)} vs ${fmtPct(m.detection.absolute.b)} (hits ${m.detection.hits.a} vs ${m.detection.hits.b} of ${m.detection.knownDefects})`,
    `- Detection delta (B minus A): ${m.detection.delta === null ? 'unavailable' : m.detection.delta.toFixed(4)}`,
    `- Relative detection gain: ${m.detection.relative === null ? `unavailable (${m.detection.relativeUnavailableReason})` : fmtPct(m.detection.relative)}`,
    `- Critical detection (A vs B): ${fmtPct(m.criticalDetection.absolute.a)} vs ${fmtPct(m.criticalDetection.absolute.b)} (hits ${m.criticalDetection.hits.a} vs ${m.criticalDetection.hits.b} of ${m.criticalDetection.total})`,
    `- Clean false-alert rate (A vs B): ${fmtPct(m.cleanFalseAlertRate.absolute.a)} vs ${fmtPct(m.cleanFalseAlertRate.absolute.b)} (flagged ${m.cleanFalseAlertRate.flagged.a}/${m.cleanFalseAlertRate.eligible.a} vs ${m.cleanFalseAlertRate.flagged.b}/${m.cleanFalseAlertRate.eligible.b})`
  );

  if (comparison.gate) {
    const g = comparison.gate;
    const t = g.thresholds;
    lines.push(
      `- Tokens (A vs B): ${fmtNum(m.tokens.absolute.a)} vs ${fmtNum(m.tokens.absolute.b)} (relative: ${m.tokens.relative === null ? `unavailable (${m.tokens.unavailableReason})` : fmtPct(m.tokens.relative)})`,
      `- 1B slot elapsed ms (A vs B): ${fmtNum(m.elapsedMs.absolute.a)} vs ${fmtNum(m.elapsedMs.absolute.b)} (relative: ${m.elapsedMs.relative === null ? `unavailable (${m.elapsedMs.unavailableReason})` : fmtPct(m.elapsedMs.relative)})`,
      `- 2B gate elapsed ms (interval union, A vs B): ${fmtNum(m.gateElapsedMs.absolute.a)} vs ${fmtNum(m.gateElapsedMs.absolute.b)} (relative: ${m.gateElapsedMs.relative === null ? `unavailable (${m.gateElapsedMs.unavailableReason})` : fmtPct(m.gateElapsedMs.relative)})`,
      '',
      '## 2B promotion gate',
      '',
      `- Policy: ${g.policyId}`,
      `- Detection gain (>= 20%): ${t.detectionGain.status} (A=${t.detectionGain.hitsA}, B=${t.detectionGain.hitsB}, known=${t.detectionGain.knownDefects}, relative=${t.detectionGain.relative === null ? 'unavailable' : fmtPct(t.detectionGain.relative)})`,
      `- Critical loss by identity (0 losses): ${t.criticalLoss.status} (losses=${t.criticalLoss.lossCount}, critical refs=${t.criticalLoss.criticalReferenceCount})`,
      `- Clean false-alert rate (no increase): ${t.cleanFalseAlertRate.status} (A=${t.cleanFalseAlertRate.flaggedA}/${t.cleanFalseAlertRate.eligibleA}, B=${t.cleanFalseAlertRate.flaggedB}/${t.cleanFalseAlertRate.eligibleB})`,
      `- Token overhead (<= 15%): ${t.tokenOverhead.status} (A=${fmtNum(t.tokenOverhead.tokensA)}, B=${fmtNum(t.tokenOverhead.tokensB)}, relative=${t.tokenOverhead.relative === null ? 'unavailable' : fmtPct(t.tokenOverhead.relative)})`,
      `- Gate elapsed overhead (<= 20%, interval union): ${t.elapsedOverhead.status} (A=${fmtNum(t.elapsedOverhead.elapsedMsA)}ms, B=${fmtNum(t.elapsedOverhead.elapsedMsB)}ms, relative=${t.elapsedOverhead.relative === null ? 'unavailable' : fmtPct(t.elapsedOverhead.relative)})`,
      `- Floors: allCasesAttestedHoldouts=${g.floors.allCasesAttestedHoldouts}, defectiveHoldoutCases=${g.floors.defectiveHoldoutCases.observed}/${g.floors.defectiveHoldoutCases.required}, baselineDetectedDistinctCases=${g.floors.baselineDetectedDistinctCases.observed}/${g.floors.baselineDetectedDistinctCases.required}, cleanControls=${g.floors.cleanControls.observed}/${g.floors.cleanControls.required}, criticalReferences=${g.floors.criticalReferences.observed}/${g.floors.criticalReferences.required}`,
      `- Critical losses by identity: ${g.criticalLosses.length === 0 ? 'None.' : g.criticalLosses.map((l) => `${l.caseId}@r${l.repetition}:${l.defectId}`).join(', ')}`
    );
  }

  lines.push(
    '',
    '## Variation across repetitions and attempts',
    '',
    `- ${cfgA.id} repetition detection (min / median / max): ${fmtSpread(cfgA.quality.repetitionDetectionSpread)}`,
    `- ${cfgB.id} repetition detection (min / median / max): ${fmtSpread(cfgB.quality.repetitionDetectionSpread)}`,
    `- ${cfgA.id} elapsed ms (min / median / max): ${fmtSpread(cfgA.efficiency.elapsedMs)}`,
    `- ${cfgB.id} elapsed ms (min / median / max): ${fmtSpread(cfgB.efficiency.elapsedMs)}`,
    '',
    '## Non-complete rows',
    ''
  );

  if (cov.failedRows.length === 0) {
    lines.push('None.');
  } else {
    lines.push('| Key | Config | Case | Repetition | State | Failures | Pending |', '|---|---|---|---|---|---|---|');
    for (const row of cov.failedRows) {
      const fStr =
        row.failures.length === 0
          ? 'none'
          : row.failures.map((f) => `${f.id}:${f.reason}`).join(', ');
      lines.push(
        `| ${row.key} | ${row.configurationId} | ${row.caseId} | ${row.repetition} | ${row.state} | ${fStr} | ${row.pendingCount} |`
      );
    }
  }

  return `${lines.join('\n')}\n`;
}
