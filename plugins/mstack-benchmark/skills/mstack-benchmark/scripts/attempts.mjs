import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewFiles } from './case-pack.mjs';
import { assignFocus } from './focus-map.mjs';
import { InputError } from './validate-input.mjs';
import {
  WORKSPACE_DISCLOSURE,
  canonicalJson,
  computePreview,
  sha256Hex,
  validateSpecializedFocusMap
} from './schedule.mjs';
import {
  BlockedError,
  ConflictError,
  resolveProjectPaths,
  verifyOwnerExited
} from './history.mjs';

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_PROMPT_BYTES = 2 * 1024 * 1024;
const MAX_OWNER_BYTES = 64 * 1024;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const GENERAL_PASS_INSTRUCTION =
  'Perform a complete general code review across the whole change, reporting any defect found anywhere in the change.';
export const FOCUS_DESCRIPTIONS = Object.freeze({
  C: 'correctness, requirements and edge cases',
  A: 'architecture, maintainability and side effects',
  R: 'reliability, concurrency, performance and tests'
});
export const REVIEW_MODE_GUIDANCE_BEGIN = '--- BEGIN REVIEW MODE GUIDANCE ---';
export const REVIEW_MODE_GUIDANCE_END = '--- END REVIEW MODE GUIDANCE ---';
export const UNTRUSTED_DIFF_BEGIN = '--- BEGIN UNTRUSTED CHANGE DIFF ---';

export function buildModeInstruction(reviewMode, focusCodes = []) {
  if (reviewMode === 'general') {
    if (!Array.isArray(focusCodes) || focusCodes.length !== 0) {
      throw new InputError('General review mode must have empty focus codes');
    }
    return GENERAL_PASS_INSTRUCTION;
  }
  if (reviewMode === 'specialized') {
    if (!Array.isArray(focusCodes) || focusCodes.length === 0) {
      throw new InputError('Specialized review mode requires at least one assigned focus code');
    }
    const lines = [GENERAL_PASS_INSTRUCTION];
    for (const code of focusCodes) {
      if (typeof code !== 'string' || !Object.hasOwn(FOCUS_DESCRIPTIONS, code)) {
        throw new InputError(`Unknown focus code "${String(code)}"`);
      }
      lines.push(`Focus on ${FOCUS_DESCRIPTIONS[code]}.`);
    }
    return lines.join('\n');
  }
  throw new InputError(`Unsupported reviewMode "${String(reviewMode)}"`);
}

export function formatModeGuidanceBlock(modeInstruction) {
  return `${REVIEW_MODE_GUIDANCE_BEGIN}\n${modeInstruction}\n${REVIEW_MODE_GUIDANCE_END}`;
}

function readVerifiedPromptFile(filePath, slot) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return null;
    }
    throw new ConflictError(
      `Cannot read prompt file "outputs/${slot}.prompt.txt": ${error instanceof Error ? error.message : String(error)}`
    );
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink > 1) {
      throw new ConflictError(
        `Prompt file "outputs/${slot}.prompt.txt" must be a regular non-linked file`
      );
    }
    if (st.size > MAX_PROMPT_BYTES) {
      throw new ConflictError(
        `Prompt file "outputs/${slot}.prompt.txt" exceeds ${MAX_PROMPT_BYTES} bytes`
      );
    }
    const buf = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = fs.readSync(fd, buf, offset, st.size - offset, offset);
      if (n === 0) {
        break;
      }
      offset += n;
    }
    const slice = buf.subarray(0, offset);
    try {
      return {
        text: UTF8_DECODER.decode(slice),
        sha256: sha256Hex(slice)
      };
    } catch {
      throw new ConflictError(`Prompt file "outputs/${slot}.prompt.txt" is not valid UTF-8`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function verifyPromptGuidanceText(promptText, expectedModeInstruction, diffBytes, slot) {
  if (typeof promptText !== 'string' || promptText.length === 0) {
    throw new ConflictError(`Prompt file "outputs/${slot}.prompt.txt" is empty`);
  }
  const normalized = promptText.replace(/\r\n/g, '\n');

  let headerPart = normalized;
  const diffMarker = `\n${UNTRUSTED_DIFF_BEGIN}\n`;
  const diffIdx = normalized.indexOf(diffMarker);
  if (diffIdx !== -1) {
    if (!Buffer.isBuffer(diffBytes)) {
      throw new InputError('diffBytes Buffer is required to verify embedded untrusted diff section');
    }
    headerPart = normalized.slice(0, diffIdx);
    const trailing = normalized.slice(diffIdx + diffMarker.length);
    const expectedDiff = diffBytes.toString('utf8').replace(/\r\n/g, '\n');
    if (trailing !== expectedDiff && trailing !== `${expectedDiff}\n`) {
      throw new ConflictError(
        `Prompt file "outputs/${slot}.prompt.txt" untrusted diff section does not match exact case change.diff bytes`
      );
    }
  }

  const beginIdx = headerPart.indexOf(REVIEW_MODE_GUIDANCE_BEGIN);
  if (beginIdx === -1) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" is missing required "${REVIEW_MODE_GUIDANCE_BEGIN}" block in the instruction header`
    );
  }
  if (headerPart.indexOf(REVIEW_MODE_GUIDANCE_BEGIN, beginIdx + 1) !== -1) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" contains duplicate "${REVIEW_MODE_GUIDANCE_BEGIN}" markers`
    );
  }
  const endIdx = headerPart.indexOf(REVIEW_MODE_GUIDANCE_END);
  if (endIdx === -1 || endIdx <= beginIdx) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" is missing matching "${REVIEW_MODE_GUIDANCE_END}" marker`
    );
  }
  if (headerPart.indexOf(REVIEW_MODE_GUIDANCE_END, endIdx + 1) !== -1) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" contains duplicate "${REVIEW_MODE_GUIDANCE_END}" markers`
    );
  }

  const prefix = headerPart.slice(0, beginIdx);
  if (prefix.trim().length === 0) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" must keep a non-empty review prefix and workspace notice before the guidance block`
    );
  }
  if (!prefix.endsWith('\n')) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" must place "${REVIEW_MODE_GUIDANCE_BEGIN}" on its own line`
    );
  }
  if (
    prefix.includes(GENERAL_PASS_INSTRUCTION) ||
    /\bfocus on\b/i.test(prefix) ||
    Object.values(FOCUS_DESCRIPTIONS).some((desc) => prefix.includes(desc))
  ) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" contains extra review-mode or focus guidance outside the required guidance block`
    );
  }

  const innerRaw = headerPart.slice(beginIdx + REVIEW_MODE_GUIDANCE_BEGIN.length, endIdx);
  if (!innerRaw.startsWith('\n') || !innerRaw.endsWith('\n')) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" guidance markers must sit on separate lines around the exact modeInstruction`
    );
  }
  const actualInstruction = innerRaw.slice(1, -1);
  if (actualInstruction !== expectedModeInstruction) {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" review-mode guidance does not match frozen v2 modeInstruction for slot "${slot}"`
    );
  }

  const suffix = headerPart.slice(endIdx + REVIEW_MODE_GUIDANCE_END.length);
  if (suffix !== '' && suffix !== '\n') {
    throw new ConflictError(
      `Prompt file "outputs/${slot}.prompt.txt" contains unexpected extra text after "${REVIEW_MODE_GUIDANCE_END}"`
    );
  }
}

function getExpectedReviewModeInstructions(run, attempt, cfg, caseData) {
  const frozenCase = run.cases.find(
    (c) => c.caseId === attempt.caseId && c.digest === attempt.caseDigest
  );
  if (!frozenCase) {
    throw new ConflictError(`Frozen case "${attempt.caseId}" not found in run "${run.id}"`);
  }
  const rosterSlots = cfg.roster.map((row) => row.slot);
  validateSpecializedFocusMap(
    frozenCase.specializedFocus,
    rosterSlots,
    `cases["${frozenCase.caseId}"].specializedFocus`
  );

  const filesMap = reviewFiles(caseData);
  const diffBytes = filesMap.get('change.diff');
  const assigned = assignFocus(
    diffBytes,
    cfg.roster.map((row) => row.vendor)
  );
  if (!assigned || assigned.mode !== 'specialized') {
    throw new ConflictError(`Focus helper failed to produce specialized assignments for "${attempt.caseId}"`);
  }
  const focusByVendor = new Map(assigned.assignments.map((entry) => [entry.vendor, entry.focus]));
  const expectedBySlot = new Map();
  for (const row of cfg.roster) {
    const recomputedFocus = focusByVendor.get(row.vendor);
    const frozenFocus = frozenCase.specializedFocus[row.slot];
    if (canonicalJson(recomputedFocus) !== canonicalJson(frozenFocus)) {
      throw new ConflictError(
        `Frozen specializedFocus for slot "${row.slot}" drifted from focus-map.mjs on "${attempt.caseId}"`
      );
    }
    const focus = cfg.reviewMode === 'specialized' ? [...frozenFocus] : [];
    expectedBySlot.set(row.slot, {
      reviewMode: cfg.reviewMode,
      focus,
      modeInstruction: buildModeInstruction(cfg.reviewMode, focus)
    });
  }
  return { expectedBySlot, diffBytes };
}
const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONCRETE_COST_BASES = new Set([
  'measured',
  'subscription',
  'equivalent_estimate',
  'incremental'
]);
const OWNER_FILE_KEYS = new Set([
  'schemaVersion',
  'project',
  'runId',
  'key',
  'keyHash',
  'nonce',
  'source',
  'createdAt',
  'owner',
  'clients',
  'terminationAttestation',
  'promptPreflight'
]);
const ATTESTATION_KEYS = new Set([
  'attested',
  'attestedAt',
  'attestedBy',
  'allClientsTerminated',
  'observedClientCount'
]);
const PROMPT_PREFLIGHT_KEYS = new Set([
  'attested',
  'preflightAt',
  'attestedBy',
  'promptDigests'
]);

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isWriteDeniedError(error) {
  const code = error && typeof error === 'object' ? error.code : null;
  return code === 'EACCES' || code === 'EPERM' || code === 'EROFS';
}

function parseLinuxStartTimeTicks(statText) {
  const closeParen = statText.lastIndexOf(')');
  if (closeParen === -1) {
    return null;
  }
  const fields = statText.slice(closeParen + 1).trim().split(/\s+/);
  if (fields.length <= 19) {
    return null;
  }
  const startTicks = fields[19];
  return /^\d+$/.test(startTicks) ? startTicks : null;
}

export function captureProcessIdentity() {
  const platform = os.platform();
  const hostFingerprint = sha256Hex(JSON.stringify([os.hostname(), platform, os.arch()]));
  let pidNamespace = null;
  let bootId = null;
  let startTimeTicks = null;

  if (platform === 'linux') {
    try {
      pidNamespace = sha256Hex(fs.readlinkSync('/proc/self/ns/pid'));
    } catch {
      pidNamespace = null;
    }
    try {
      bootId = sha256Hex(fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim());
    } catch {
      bootId = null;
    }
    try {
      startTimeTicks = parseLinuxStartTimeTicks(fs.readFileSync('/proc/self/stat', 'utf8'));
    } catch {
      startTimeTicks = null;
    }
  }

  return {
    platform,
    hostFingerprint,
    pid: process.pid,
    pidNamespace,
    bootId,
    startTimeTicks
  };
}

function verifyPidExited(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return 'uncertain';
  }
  try {
    process.kill(pid, 0);
    return 'live';
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ESRCH') {
      return 'exited';
    }
    if (error && typeof error === 'object' && error.code === 'EPERM') {
      return 'live';
    }
    return 'uncertain';
  }
}

function assertRunObject(run) {
  if (
    typeof run !== 'object' ||
    run === null ||
    Array.isArray(run) ||
    !Array.isArray(run.attempts) ||
    !Array.isArray(run.configurations) ||
    !Array.isArray(run.cases) ||
    !run.settings
  ) {
    throw new InputError('Invalid run object');
  }
}

export function assertConfinementSupported(run) {
  assertRunObject(run);
  if (run.settings.evidenceRequirements?.requireConfinement === true) {
    throw new BlockedError(
      'blocked: actual read confinement is required and cannot be provided by workspace scoping alone',
      'CONFINEMENT_UNAVAILABLE'
    );
  }
}

export function readRequestJsonFile(requestPath, label = 'REQUEST') {
  if (typeof requestPath !== 'string' || requestPath.trim().length === 0 || requestPath.includes('\0')) {
    throw new InputError(`${label} path must be a nonblank absolute path`);
  }
  if (!path.isAbsolute(requestPath)) {
    throw new InputError(`${label} path must be an absolute path`);
  }
  let lst;
  try {
    lst = fs.lstatSync(requestPath);
  } catch (error) {
    throw new InputError(
      `Cannot inspect ${label} JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new InputError(`${label} path must be a regular non-symlink file`);
  }
  if (lst.size > MAX_REQUEST_BYTES) {
    throw new InputError(`${label} file exceeds ${MAX_REQUEST_BYTES} bytes`);
  }
  let raw;
  try {
    raw = fs.readFileSync(requestPath, 'utf8');
  } catch (error) {
    throw new InputError(
      `Cannot read ${label} JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new InputError(
      `Malformed JSON in ${label} file: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export function reconstructFrozenTermsFromRun(run, project) {
  const s = run.settings;
  const isV2 = run.schemaVersion === 2;
  const perSlot =
    Array.isArray(run.configurations) && run.configurations[0] && Array.isArray(run.configurations[0].roster)
      ? run.configurations[0].roster.map((row) => ({
          slot: row.slot,
          role: row.role,
          calls: s.totalScheduledAttempts
        }))
      : [];

  const perVendorMap = new Map();
  for (const cfg of run.configurations) {
    if (!Array.isArray(cfg?.roster)) {
      continue;
    }
    for (const row of cfg.roster) {
      perVendorMap.set(row.vendor, (perVendorMap.get(row.vendor) ?? 0) + s.scheduledAttemptsPerConfig);
    }
  }
  const perVendor = {};
  for (const vendor of [...perVendorMap.keys()].sort(compareAscii)) {
    perVendor[vendor] = perVendorMap.get(vendor);
  }

  const attemptSchedule = run.attempts.map((a) => ({
    key: a.key,
    orderIndex: a.orderIndex,
    configurationId: a.configurationId,
    caseId: a.caseId,
    caseVersion: a.caseVersion,
    caseDigest: a.caseDigest,
    reviewDigest: a.reviewDigest,
    repetition: a.repetition
  }));

  return {
    schemaVersion: isV2 ? 2 : 1,
    project,
    source: run.source,
    preset: s.preset,
    explicitFull: s.explicitFull,
    factor: s.factor,
    variedSlot: s.variedSlot,
    repetitions: s.repetitions,
    independentCaseCount: s.independentCaseCount,
    scheduledAttemptsPerConfig: s.scheduledAttemptsPerConfig,
    totalScheduledAttempts: s.totalScheduledAttempts,
    projectedCalls: {
      total: s.projectedReviewerCalls,
      perConfiguration: s.projectedReviewerCallsPerConfig,
      perSlot,
      perVendor
    },
    executionLayout: s.executionLayout,
    environment: s.environment,
    budget: s.budget,
    budgetCoverage: s.budgetCoverage,
    evidenceRequirements: s.evidenceRequirements,
    skillVersions: s.skillVersions,
    holdoutAttestation: s.holdoutAttestation,
    workspaceDisclosure: s.workspaceDisclosure,
    ...(isV2 ? { eligibilityPolicy: s.eligibilityPolicy } : {}),
    cases: run.cases,
    configurations: run.configurations,
    attemptSchedule
  };
}

export function verifyRequestAgainstRun(run, request, cases) {
  assertRunObject(run);
  const preview = computePreview(request, cases);

  if (run.schemaVersion !== preview.terms.schemaVersion) {
    throw new ConflictError(
      `Run schemaVersion "${String(run.schemaVersion)}" does not match canonical request terms schemaVersion "${preview.terms.schemaVersion}"`
    );
  }
  if (request.source !== run.source) {
    throw new ConflictError(
      `Request source "${request.source}" does not match frozen run source "${run.source}"`
    );
  }
  if (preview.termsDigest !== run.settings.termsDigest) {
    throw new ConflictError(
      `Request termsDigest "${preview.termsDigest}" does not match frozen run termsDigest "${run.settings.termsDigest}"`
    );
  }

  // Recompute canonical frozen terms from the stored run (excluding mutable lifecycle fields)
  // so any mutation to stored settings, cases, rosters or grid fails closed even if termsDigest was untouched.
  const storedTerms = reconstructFrozenTermsFromRun(run, request.project);
  const storedCanonical = canonicalJson(storedTerms);
  const recomputedCanonical = canonicalJson(preview.terms);
  const storedDigest = sha256Hex(storedCanonical);

  if (storedDigest !== run.settings.termsDigest || storedCanonical !== recomputedCanonical) {
    throw new ConflictError(
      'Frozen run data drifted from canonical request terms (settings, cases, configurations or attempt grid mismatch)'
    );
  }

  const casesById = new Map();
  for (const loaded of cases) {
    casesById.set(loaded.caseId, loaded);
  }
  for (const frozenCase of run.cases) {
    const loaded = casesById.get(frozenCase.caseId);
    if (!loaded) {
      throw new ConflictError(`Frozen case "${frozenCase.caseId}" missing from reloaded cases`);
    }
    if (loaded.digest !== frozenCase.digest || loaded.reviewDigest !== frozenCase.reviewDigest) {
      throw new ConflictError(`Case "${frozenCase.caseId}" digest drifted from frozen run`);
    }
  }

  return { preview, casesById };
}

export function selectNextKey(run) {
  assertRunObject(run);
  const sorted = [...run.attempts].sort((a, b) => a.orderIndex - b.orderIndex);
  const active = sorted.find((a) => a.state === 'active') ?? null;
  if (active) {
    return { activeKey: active.key, nextKey: null };
  }
  const queued = sorted.find((a) => a.state === 'queued') ?? null;
  return { activeKey: null, nextKey: queued ? queued.key : null };
}

export function reviewerIntervalUnion(m, expectedRosterSize, requireElapsed = false) {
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
      (requireElapsed && rm.elapsedMs == null)
    ) {
      return { value: null, unsafe: false };
    }
    const startMs = Date.parse(rm.startUtc);
    const endMs = Date.parse(rm.endUtc);
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs < startMs) {
      return { value: null, unsafe: true };
    }
    const diff = endMs - startMs;
    if (!Number.isSafeInteger(diff) || (requireElapsed && rm.elapsedMs !== diff)) {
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

// Older snapshots stored the span including approval gaps. Keep unknowns unknown
// and use a recorded span only when complete interval evidence is unavailable.
export function measuredSlotElapsed(m, rosterSize) {
  return slotTiming(m, rosterSize).value;
}

export function slotTiming(m, rosterSize) {
  if (!Number.isFinite(m?.slotElapsedMs)) return { value: null, basis: null };
  const { value: union, unsafe } = reviewerIntervalUnion(m, rosterSize);
  if (unsafe) return { value: null, basis: null };
  return union === null
    ? { value: m.slotElapsedMs, basis: 'attempt_slot_span_ms' }
    : { value: union, basis: 'attempt_reviewer_interval_union_sum' };
}

function summarizeUsageForBudget(attempts, rosterSize) {
  let committedCalls = 0;
  let elapsedMs = 0;
  let tokens = 0;
  let cost = 0;
  let incompleteAttempts = 0;
  let unmeasuredElapsedAttempts = 0;
  let unmeasuredTokenAttempts = 0;
  let unmeasuredCostAttempts = 0;
  const costBases = new Set();
  let hasNonComparableCostBasis = false;

  for (const attempt of attempts) {
    if (attempt.state === 'queued') {
      continue;
    }
    committedCalls += rosterSize;

    if (attempt.state === 'incomplete' || attempt.state === 'active') {
      incompleteAttempts += 1;
      unmeasuredElapsedAttempts += 1;
      unmeasuredTokenAttempts += 1;
      unmeasuredCostAttempts += 1;
      continue;
    }

    const m = attempt.measurements;
    const measured = measuredSlotElapsed(m, rosterSize);
    if (measured !== null) {
      elapsedMs += measured;
    } else {
      unmeasuredElapsedAttempts += 1;
    }

    if (m && typeof m.totalTokens === 'number' && Number.isFinite(m.totalTokens)) {
      tokens += m.totalTokens;
    } else {
      unmeasuredTokenAttempts += 1;
    }

    if (
      m &&
      typeof m.totalCost === 'number' &&
      Number.isFinite(m.totalCost) &&
      typeof m.costBasis === 'string' &&
      CONCRETE_COST_BASES.has(m.costBasis)
    ) {
      cost += m.totalCost;
      costBases.add(m.costBasis);
    } else {
      unmeasuredCostAttempts += 1;
      if (m && (m.costBasis === 'mixed-basis' || m.costBasis === 'unknown')) {
        hasNonComparableCostBasis = true;
      }
    }
  }

  return {
    committedCalls,
    elapsedMs,
    tokens,
    cost,
    costBases: [...costBases].sort(compareAscii),
    hasNonComparableCostBasis,
    incompleteAttempts,
    unmeasuredElapsedAttempts,
    unmeasuredTokenAttempts,
    unmeasuredCostAttempts
  };
}

function enforceBudgetScope(budget, usage, rosterSize, source, scopeLabel) {
  if (usage.committedCalls + rosterSize > budget.maxCalls) {
    throw new BlockedError(
      `blocked: ${scopeLabel} maxCalls budget (${budget.maxCalls}) reached after ${usage.committedCalls} committed calls`,
      'BUDGET_EXHAUSTED'
    );
  }

  // Offline replay produces null live measurements by design; enforce maxCalls only on replay.
  if (source !== 'live') {
    return;
  }

  if (budget.maxElapsedMs !== null) {
    if (usage.incompleteAttempts > 0 || usage.unmeasuredElapsedAttempts > 0) {
      throw new BlockedError(
        `blocked: ${scopeLabel} maxElapsedMs budget (${budget.maxElapsedMs}) cannot be verified because earlier live attempts are incomplete or lack elapsed time`,
        'BUDGET_UNVERIFIABLE'
      );
    }
    if (usage.elapsedMs >= budget.maxElapsedMs) {
      throw new BlockedError(
        `blocked: ${scopeLabel} maxElapsedMs budget (${budget.maxElapsedMs}) reached (${usage.elapsedMs}ms used)`,
        'BUDGET_EXHAUSTED'
      );
    }
  }

  if (budget.maxTokens !== null) {
    if (usage.incompleteAttempts > 0 || usage.unmeasuredTokenAttempts > 0) {
      throw new BlockedError(
        `blocked: ${scopeLabel} maxTokens budget (${budget.maxTokens}) cannot be verified because earlier live attempts are incomplete or lack token counts`,
        'BUDGET_UNVERIFIABLE'
      );
    }
    if (usage.tokens >= budget.maxTokens) {
      throw new BlockedError(
        `blocked: ${scopeLabel} maxTokens budget (${budget.maxTokens}) reached (${usage.tokens} tokens used)`,
        'BUDGET_EXHAUSTED'
      );
    }
  }

  if (budget.maxCost !== null) {
    if (
      usage.incompleteAttempts > 0 ||
      usage.unmeasuredCostAttempts > 0 ||
      usage.hasNonComparableCostBasis ||
      usage.costBases.length > 1
    ) {
      throw new BlockedError(
        `blocked: ${scopeLabel} maxCost budget (${budget.maxCost}) cannot be verified because earlier live attempts are incomplete, lack cost, or mix cost bases`,
        'BUDGET_UNVERIFIABLE'
      );
    }
    if (usage.cost >= budget.maxCost) {
      throw new BlockedError(
        `blocked: ${scopeLabel} maxCost budget (${budget.maxCost}) reached (${usage.cost} used)`,
        'BUDGET_EXHAUSTED'
      );
    }
  }
}

export function checkBudgetAllowsClaim(run, key) {
  assertRunObject(run);
  const attempt = run.attempts.find((a) => a.key === key);
  if (!attempt) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }
  const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
  if (!cfg) {
    throw new InputError(`Configuration "${attempt.configurationId}" not found in run "${run.id}"`);
  }
  const rosterSize = cfg.roster.length;
  const globalUsage = summarizeUsageForBudget(run.attempts, rosterSize);
  const configAttempts = run.attempts.filter((a) => a.configurationId === cfg.id);
  const configUsage = summarizeUsageForBudget(configAttempts, rosterSize);

  enforceBudgetScope(run.settings.budget, globalUsage, rosterSize, run.source, 'global');
  if (cfg.budget !== null) {
    enforceBudgetScope(cfg.budget, configUsage, rosterSize, run.source, `configuration "${cfg.id}"`);
  }

  return {
    globalUsage,
    configUsage
  };
}

export function claim(run, key, options = {}) {
  assertRunObject(run);
  if (typeof key !== 'string' || !ASCII_ID_RE.test(key)) {
    throw new InputError('Attempt key must be a valid ASCII ID');
  }

  assertConfinementSupported(run);

  const activeExisting = run.attempts.find((a) => a.state === 'active');
  if (activeExisting) {
    throw new ConflictError(
      `Active attempt "${activeExisting.key}" is incomplete; submit its confirmed result or interrupt it before claiming "${key}"`
    );
  }

  const index = run.attempts.findIndex((a) => a.key === key);
  if (index === -1) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }

  const target = run.attempts[index];
  if (target.state !== 'queued') {
    throw new ConflictError(
      `Attempt "${key}" is in state "${target.state}" and cannot be claimed again`
    );
  }

  checkBudgetAllowsClaim(run, key);

  const nowUtc = options.nowUtc ?? new Date().toISOString();
  if (typeof nowUtc !== 'string' || !ISO_UTC_RE.test(nowUtc)) {
    throw new InputError('nowUtc must be a UTC ISO-8601 timestamp');
  }
  const nonce = options.nonce ?? `nonce-${crypto.randomBytes(12).toString('hex')}`;
  if (typeof nonce !== 'string' || !ASCII_ID_RE.test(nonce)) {
    throw new InputError('Attempt nonce must be a valid ASCII ID');
  }

  const cloned = structuredClone(run);
  cloned.attempts[index] = {
    ...cloned.attempts[index],
    state: 'active',
    nonce,
    startedAt: nowUtc,
    finishedAt: null
  };
  return cloned;
}

export function interrupt(run, key, options = {}) {
  assertRunObject(run);
  if (typeof key !== 'string' || !ASCII_ID_RE.test(key)) {
    throw new InputError('Attempt key must be a valid ASCII ID');
  }

  const index = run.attempts.findIndex((a) => a.key === key);
  if (index === -1) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }

  const target = run.attempts[index];
  if (target.state !== 'active') {
    throw new ConflictError(
      `Attempt "${key}" is in state "${target.state}" and cannot be interrupted`
    );
  }

  const nowUtc = options.nowUtc ?? new Date().toISOString();
  if (typeof nowUtc !== 'string' || !ISO_UTC_RE.test(nowUtc)) {
    throw new InputError('nowUtc must be a UTC ISO-8601 timestamp');
  }

  const cloned = structuredClone(run);
  cloned.attempts[index] = {
    ...cloned.attempts[index],
    state: 'incomplete',
    finishedAt: nowUtc
  };
  return cloned;
}

export function buildPickedReviewRequest(row, workspacePath, host = '<host>', writers = 'unknown') {
  return [
    'Called by: mstack-benchmark',
    `Host: ${host}`,
    `Workspace: ${workspacePath}`,
    '',
    'Job: code review',
    `Writers: ${writers}`,
    'Workflow: review',
    `Reviewers: ${row.vendor}`,
    `Models: ${row.vendor}=${row.modelVersion} ${row.effort}`
  ].join('\n');
}

function isInsideDir(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resolveAttemptScratchPaths(project, runId, key, nonce, options = {}) {
  if (typeof runId !== 'string' || !ASCII_ID_RE.test(runId)) {
    throw new InputError('runId must be a valid ASCII ID');
  }
  if (typeof key !== 'string' || !ASCII_ID_RE.test(key)) {
    throw new InputError('key must be a valid ASCII ID');
  }
  if (typeof nonce !== 'string' || !ASCII_ID_RE.test(nonce)) {
    throw new InputError('nonce must be a valid ASCII ID');
  }
  const projectPaths = resolveProjectPaths(project, options);
  const scratchRoot = path.join(projectPaths.projectDir, '.scratch');
  const keyHash = sha256Hex(key).slice(0, 24);
  const dirName = `${runId}--${keyHash}--${nonce}`;
  const attemptDir = path.join(scratchRoot, dirName);

  if (!isInsideDir(attemptDir, scratchRoot)) {
    throw new InputError('Attempt scratch path escaped scratch root');
  }

  return {
    projectDir: projectPaths.projectDir,
    scratchRoot,
    keyHash,
    dirName,
    attemptDir,
    ownerPath: path.join(attemptDir, 'owner.json'),
    outputsDir: path.join(attemptDir, 'outputs'),
    workspacesDir: path.join(attemptDir, 'workspaces')
  };
}

function writeOwnerFileAtomically(attemptDir, ownerRecord) {
  const tmpPath = path.join(attemptDir, `.owner.json.tmp.${crypto.randomBytes(12).toString('hex')}`);
  const finalPath = path.join(attemptDir, 'owner.json');
  const serialized = `${JSON.stringify(ownerRecord, null, 2)}\n`;
  const openFlags =
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    fs.constants.O_WRONLY |
    (fs.constants.O_NOFOLLOW ?? 0);
  let created = false;
  let renamed = false;

  try {
    const fd = fs.openSync(tmpPath, openFlags, 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, serialized, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, finalPath);
    renamed = true;
    try {
      const dirFd = fs.openSync(attemptDir, fs.constants.O_RDONLY);
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Best-effort directory fsync.
    }
  } finally {
    if (created && !renamed) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort temp file cleanup.
      }
    }
  }
}

function assertDirNoSymlinks(dirPath, label) {
  let lst;
  try {
    lst = fs.lstatSync(dirPath);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return false;
    }
    throw new BlockedError(
      `blocked: cannot inspect ${label}: ${error instanceof Error ? error.message : String(error)}`,
      'CLEANUP_BLOCKED'
    );
  }
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new BlockedError(`blocked: ${label} is a symbolic link or not a directory`, 'CLEANUP_BLOCKED');
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const childPath = path.join(dirPath, entry.name);
    const childStat = fs.lstatSync(childPath);
    if (childStat.isSymbolicLink()) {
      throw new BlockedError(
        `blocked: scratch cleanup refused because symbolic link detected inside ${label}`,
        'CLEANUP_BLOCKED'
      );
    }
    if (childStat.isDirectory()) {
      assertDirNoSymlinks(childPath, label);
    } else if (!childStat.isFile()) {
      throw new BlockedError(
        `blocked: scratch cleanup refused because non-regular entry detected inside ${label}`,
        'CLEANUP_BLOCKED'
      );
    }
  }
  return true;
}

function validateTerminationAttestationObject(att) {
  if (typeof att !== 'object' || att === null || Array.isArray(att)) {
    return false;
  }
  for (const k of Object.keys(att)) {
    if (!ATTESTATION_KEYS.has(k)) {
      return false;
    }
  }
  if (att.attested !== true || att.allClientsTerminated !== true) {
    return false;
  }
  if (typeof att.attestedAt !== 'string' || !ISO_UTC_RE.test(att.attestedAt)) {
    return false;
  }
  if (typeof att.attestedBy !== 'object' || att.attestedBy === null || Array.isArray(att.attestedBy)) {
    return false;
  }
  if (
    typeof att.observedClientCount !== 'number' ||
    !Number.isInteger(att.observedClientCount) ||
    att.observedClientCount < 0
  ) {
    return false;
  }
  return true;
}

function validatePromptPreflightObject(pf) {
  if (typeof pf !== 'object' || pf === null || Array.isArray(pf)) {
    return false;
  }
  for (const k of Object.keys(pf)) {
    if (!PROMPT_PREFLIGHT_KEYS.has(k)) {
      return false;
    }
  }
  if (pf.attested !== true) {
    return false;
  }
  if (typeof pf.preflightAt !== 'string' || !ISO_UTC_RE.test(pf.preflightAt)) {
    return false;
  }
  if (typeof pf.attestedBy !== 'object' || pf.attestedBy === null || Array.isArray(pf.attestedBy)) {
    return false;
  }
  if (typeof pf.promptDigests !== 'object' || pf.promptDigests === null || Array.isArray(pf.promptDigests)) {
    return false;
  }
  const slots = Object.keys(pf.promptDigests);
  if (slots.length === 0) {
    return false;
  }
  for (const slot of slots) {
    if (!ASCII_ID_RE.test(slot)) {
      return false;
    }
    const digest = pf.promptDigests[slot];
    if (typeof digest !== 'string' || !SHA256_RE.test(digest)) {
      return false;
    }
  }
  return true;
}

function readAndVerifyOwnerMarker(attemptDir, expected, { requireTerminationAttestation = true } = {}) {
  const ownerPath = path.join(attemptDir, 'owner.json');
  let lst;
  try {
    lst = fs.lstatSync(ownerPath);
  } catch {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to missing owner marker; follow manual scratch recovery after verifying no client is running',
      'CLEANUP_BLOCKED'
    );
  }
  if (lst.isSymbolicLink() || !lst.isFile() || lst.nlink > 1 || lst.size > MAX_OWNER_BYTES) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to invalid owner marker file; follow manual scratch recovery',
      'CLEANUP_BLOCKED'
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to corrupted owner marker; follow manual scratch recovery',
      'CLEANUP_BLOCKED'
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to malformed owner marker',
      'CLEANUP_BLOCKED'
    );
  }
  for (const k of Object.keys(parsed)) {
    if (!OWNER_FILE_KEYS.has(k)) {
      throw new BlockedError(
        'blocked: scratch cleanup refused due to unknown owner marker field',
        'CLEANUP_BLOCKED'
      );
    }
  }
  if (parsed.schemaVersion !== 1) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to unsupported owner marker version',
      'CLEANUP_BLOCKED'
    );
  }
  if (parsed.source !== 'live' && parsed.source !== 'replay') {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to invalid source in owner marker',
      'CLEANUP_BLOCKED'
    );
  }
  if (
    parsed.project !== expected.project ||
    typeof parsed.runId !== 'string' ||
    !ASCII_ID_RE.test(parsed.runId) ||
    typeof parsed.key !== 'string' ||
    !ASCII_ID_RE.test(parsed.key) ||
    typeof parsed.nonce !== 'string' ||
    !ASCII_ID_RE.test(parsed.nonce) ||
    parsed.keyHash !== sha256Hex(parsed.key).slice(0, 24)
  ) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to ambiguous ownership metadata',
      'CLEANUP_BLOCKED'
    );
  }
  if (expected.runId !== undefined && parsed.runId !== expected.runId) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to runId ownership mismatch',
      'CLEANUP_BLOCKED'
    );
  }
  if (expected.key !== undefined && parsed.key !== expected.key) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to attempt key ownership mismatch',
      'CLEANUP_BLOCKED'
    );
  }
  if (expected.nonce !== undefined && parsed.nonce !== expected.nonce) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to nonce ownership mismatch',
      'CLEANUP_BLOCKED'
    );
  }
  if (expected.source !== 'live' && expected.source !== 'replay') {
    throw new BlockedError(
      'blocked: scratch cleanup refused because expected run source was not supplied',
      'CLEANUP_BLOCKED'
    );
  }
  if (parsed.source !== expected.source) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to source mismatch in owner marker',
      'CLEANUP_BLOCKED'
    );
  }
  const expectedDirName = `${parsed.runId}--${parsed.keyHash}--${parsed.nonce}`;
  if (path.basename(attemptDir) !== expectedDirName) {
    throw new BlockedError(
      'blocked: scratch cleanup refused because directory name does not match owner marker',
      'CLEANUP_BLOCKED'
    );
  }
  if (!Array.isArray(parsed.clients)) {
    throw new BlockedError(
      'blocked: scratch cleanup refused due to invalid clients list in owner marker',
      'CLEANUP_BLOCKED'
    );
  }

  for (const client of parsed.clients) {
    const status = verifyOwnerExited(client);
    if (status === 'live') {
      throw new BlockedError(
        'blocked: scratch cleanup refused because a recorded client process is still live',
        'CLEANUP_BLOCKED'
      );
    }
    if (status !== 'exited') {
      throw new BlockedError(
        'blocked: scratch cleanup refused because client termination could not be verified',
        'CLEANUP_BLOCKED'
      );
    }
  }

  if (parsed.promptPreflight !== undefined && parsed.promptPreflight !== null) {
    if (!validatePromptPreflightObject(parsed.promptPreflight)) {
      throw new BlockedError(
        'blocked: scratch cleanup refused due to invalid prompt preflight record in owner marker',
        'CLEANUP_BLOCKED'
      );
    }
  }

  if (requireTerminationAttestation && parsed.source === 'live') {
    if (!validateTerminationAttestationObject(parsed.terminationAttestation)) {
      throw new BlockedError(
        `blocked: scratch cleanup refused because live client termination has not been attested; verify all clients exited and run "dispatch.mjs ${parsed.project} ${parsed.runId} <rev> attest-terminated ${parsed.key} ${parsed.nonce}"`,
        'TERMINATION_UNATTESTED'
      );
    }
  }

  return parsed;
}

function verifyAndRemoveVerifiedDir(scratchRoot, attemptDir, expected) {
  let rootStat;
  try {
    rootStat = fs.lstatSync(scratchRoot);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return false;
    }
    throw new BlockedError('blocked: cannot inspect scratch root', 'CLEANUP_BLOCKED');
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new BlockedError('blocked: scratch root is a symbolic link or not a directory', 'CLEANUP_BLOCKED');
  }

  let dirStat;
  try {
    dirStat = fs.lstatSync(attemptDir);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return false;
    }
    throw new BlockedError('blocked: cannot inspect attempt scratch directory', 'CLEANUP_BLOCKED');
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new BlockedError(
      'blocked: scratch cleanup refused because attempt scratch directory was swapped or symlinked',
      'CLEANUP_BLOCKED'
    );
  }

  const realRoot = fs.realpathSync(scratchRoot);
  const realAttempt = fs.realpathSync(attemptDir);
  if (realAttempt !== attemptDir || !isInsideDir(realAttempt, realRoot)) {
    throw new BlockedError(
      'blocked: scratch cleanup refused because attempt scratch path escaped containment',
      'CLEANUP_BLOCKED'
    );
  }

  readAndVerifyOwnerMarker(attemptDir, expected, { requireTerminationAttestation: true });
  assertDirNoSymlinks(attemptDir, 'attempt scratch directory');

  try {
    fs.rmSync(attemptDir, { recursive: true, force: false });
  } catch (error) {
    throw new BlockedError(
      `blocked: failed to remove verified scratch directory: ${error instanceof Error ? error.message : String(error)}`,
      'CLEANUP_BLOCKED'
    );
  }

  try {
    const remaining = fs.readdirSync(scratchRoot);
    if (remaining.length === 0) {
      fs.rmdirSync(scratchRoot);
    }
  } catch {
    // Best-effort removal of empty scratch root.
  }

  return true;
}

export function attestAttemptTerminated(project, run, key, nonce, options = {}) {
  assertRunObject(run);
  const attempt = run.attempts.find((a) => a.key === key);
  if (!attempt) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }
  if (attempt.nonce !== nonce) {
    throw new ConflictError(`Attempt "${key}" nonce does not match "${nonce}"`);
  }

  const clientPids = options.clientPids ?? [];
  if (!Array.isArray(clientPids)) {
    throw new InputError('clientPids must be an array');
  }
  for (const pid of clientPids) {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
      throw new InputError(`Invalid client PID "${String(pid)}"`);
    }
    const status = verifyPidExited(pid);
    if (status === 'live') {
      throw new BlockedError(
        `blocked: client process ${pid} is still live; refusing termination attestation`,
        'CLIENT_LIVE'
      );
    }
    if (status !== 'exited') {
      throw new BlockedError(
        `blocked: client process ${pid} exit state is uncertain; refusing termination attestation`,
        'CLIENT_UNCERTAIN'
      );
    }
  }

  const sp = resolveAttemptScratchPaths(project, run.id, key, nonce, options);
  let dirStat;
  try {
    dirStat = fs.lstatSync(sp.attemptDir);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new ConflictError(`Scratch directory for attempt "${key}" with nonce "${nonce}" does not exist`);
    }
    throw new BlockedError('blocked: cannot inspect attempt scratch directory', 'CLEANUP_BLOCKED');
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new BlockedError(
      'blocked: refusing termination attestation because attempt scratch directory is a symbolic link or swapped',
      'CLEANUP_BLOCKED'
    );
  }
  const realRoot = fs.realpathSync(sp.scratchRoot);
  const realAttempt = fs.realpathSync(sp.attemptDir);
  if (realAttempt !== sp.attemptDir || !isInsideDir(realAttempt, realRoot)) {
    throw new BlockedError(
      'blocked: refusing termination attestation because attempt scratch escaped containment',
      'CLEANUP_BLOCKED'
    );
  }

  assertDirNoSymlinks(sp.attemptDir, 'attempt scratch directory');
  const ownerRecord = readAndVerifyOwnerMarker(
    sp.attemptDir,
    { project, runId: run.id, key, nonce, source: run.source },
    { requireTerminationAttestation: false }
  );

  const nowUtc = options.nowUtc ?? new Date().toISOString();
  if (typeof nowUtc !== 'string' || !ISO_UTC_RE.test(nowUtc)) {
    throw new InputError('nowUtc must be a UTC ISO-8601 timestamp');
  }

  const updatedOwner = {
    ...ownerRecord,
    terminationAttestation: {
      attested: true,
      attestedAt: nowUtc,
      attestedBy: captureProcessIdentity(),
      allClientsTerminated: true,
      observedClientCount: clientPids.length
    }
  };
  try {
    writeOwnerFileAtomically(sp.attemptDir, updatedOwner);
  } catch (error) {
    if (isWriteDeniedError(error)) {
      throw new BlockedError('blocked: storage not writable');
    }
    throw new BlockedError(
      `blocked: failed to persist termination attestation: ${error instanceof Error ? error.message : String(error)}`,
      'CLEANUP_BLOCKED'
    );
  }

  return {
    project,
    runId: run.id,
    key,
    nonce,
    source: run.source,
    terminationAttestation: updatedOwner.terminationAttestation
  };
}

function hashVerifiedOutputFile(filePath, slot) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return null;
    }
    throw new ConflictError(
      `Cannot read observed output "outputs/${slot}.out": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink > 1) {
      throw new ConflictError(
        `Observed output "outputs/${slot}.out" must be a regular non-linked file`
      );
    }
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    while (true) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) {
        break;
      }
      size += n;
      hash.update(chunk.subarray(0, n));
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    fs.closeSync(fd);
  }
}

export function verifyLiveAttemptPrompts(project, run, key, caseData, options = {}) {
  assertRunObject(run);
  if (run.source !== 'live') {
    throw new InputError('verifyLiveAttemptPrompts only applies to live runs');
  }
  if (run.schemaVersion !== 2 || run.settings.factor !== 'review mode') {
    throw new InputError('verifyLiveAttemptPrompts only applies to schemaVersion 2 review-mode runs');
  }
  const attempt = run.attempts.find((a) => a.key === key);
  if (!attempt) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }
  if (attempt.state !== 'active' || !attempt.nonce) {
    throw new ConflictError(`Attempt "${key}" must be active with a nonce before prompt verification`);
  }
  const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
  if (!cfg) {
    throw new InputError(`Configuration "${attempt.configurationId}" not found in run "${run.id}"`);
  }
  if (
    !caseData ||
    caseData.caseId !== attempt.caseId ||
    caseData.digest !== attempt.caseDigest ||
    caseData.reviewDigest !== attempt.reviewDigest
  ) {
    throw new ConflictError(`Case "${attempt.caseId}" does not match frozen attempt digests`);
  }

  const sp = resolveAttemptScratchPaths(project, run.id, key, attempt.nonce, options);
  let rootStat;
  try {
    rootStat = fs.lstatSync(sp.scratchRoot);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new ConflictError(
        `Scratch directory for attempt "${key}" with nonce "${attempt.nonce}" does not exist`
      );
    }
    throw new BlockedError('blocked: cannot inspect attempt scratch root', 'CLEANUP_BLOCKED');
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new BlockedError(
      'blocked: refusing prompt preflight because scratch root is a symbolic link or not a directory',
      'CLEANUP_BLOCKED'
    );
  }
  let dirStat;
  try {
    dirStat = fs.lstatSync(sp.attemptDir);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new ConflictError(
        `Scratch directory for attempt "${key}" with nonce "${attempt.nonce}" does not exist`
      );
    }
    throw new BlockedError('blocked: cannot inspect attempt scratch directory', 'CLEANUP_BLOCKED');
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new BlockedError(
      'blocked: refusing prompt preflight because attempt scratch directory is a symbolic link or swapped',
      'CLEANUP_BLOCKED'
    );
  }
  const realRoot = fs.realpathSync(sp.scratchRoot);
  const realAttempt = fs.realpathSync(sp.attemptDir);
  if (realAttempt !== sp.attemptDir || !isInsideDir(realAttempt, realRoot)) {
    throw new BlockedError(
      'blocked: refusing prompt preflight because attempt scratch escaped containment',
      'CLEANUP_BLOCKED'
    );
  }

  assertDirNoSymlinks(sp.attemptDir, 'attempt scratch directory');
  const ownerRecord = readAndVerifyOwnerMarker(
    sp.attemptDir,
    { project, runId: run.id, key, nonce: attempt.nonce, source: 'live' },
    { requireTerminationAttestation: false }
  );

  if (ownerRecord.terminationAttestation !== null && ownerRecord.terminationAttestation !== undefined) {
    throw new ConflictError(
      `Refusing prompt preflight for "${key}" because termination attestation has already been recorded`
    );
  }

  let outDirStat;
  try {
    outDirStat = fs.lstatSync(sp.outputsDir);
  } catch {
    throw new ConflictError(`Outputs directory is missing for active attempt "${key}"`);
  }
  if (outDirStat.isSymbolicLink() || !outDirStat.isDirectory()) {
    throw new BlockedError(
      'blocked: refusing prompt preflight because outputs directory is invalid',
      'CLEANUP_BLOCKED'
    );
  }
  const realOutputs = fs.realpathSync(sp.outputsDir);
  if (realOutputs !== sp.outputsDir || !isInsideDir(realOutputs, realAttempt)) {
    throw new BlockedError(
      'blocked: refusing prompt preflight because outputs directory escaped containment',
      'CLEANUP_BLOCKED'
    );
  }

  const allowedPromptFiles = new Set(cfg.roster.map((row) => `${row.slot}.prompt.txt`));
  const existingOutEntries = fs.readdirSync(sp.outputsDir).sort(compareAscii);
  for (const entry of existingOutEntries) {
    if (!allowedPromptFiles.has(entry)) {
      throw new ConflictError(
        `Refusing prompt preflight for "${key}" because observed output or unexpected entry "outputs/${entry}" already exists`
      );
    }
  }

  const { expectedBySlot, diffBytes } = getExpectedReviewModeInstructions(run, attempt, cfg, caseData);
  const verifiedSlots = [];
  const digestsBySlot = new Map();
  for (const row of cfg.roster) {
    const promptPath = path.join(sp.outputsDir, `${row.slot}.prompt.txt`);
    if (!isInsideDir(promptPath, sp.outputsDir)) {
      throw new InputError(`Prompt path for slot "${row.slot}" escaped outputs directory`);
    }
    const promptFile = readVerifiedPromptFile(promptPath, row.slot);
    if (promptFile === null) {
      throw new ConflictError(
        `Missing prompt file "outputs/${row.slot}.prompt.txt" for slot "${row.slot}"`
      );
    }
    const expected = expectedBySlot.get(row.slot);
    verifyPromptGuidanceText(promptFile.text, expected.modeInstruction, diffBytes, row.slot);
    verifiedSlots.push(row.slot);
    digestsBySlot.set(row.slot, promptFile.sha256);
  }

  const nowUtc = options.nowUtc ?? new Date().toISOString();
  if (typeof nowUtc !== 'string' || !ISO_UTC_RE.test(nowUtc)) {
    throw new InputError('nowUtc must be a UTC ISO-8601 timestamp');
  }

  const promptDigests = {};
  for (const slot of [...verifiedSlots].sort(compareAscii)) {
    promptDigests[slot] = digestsBySlot.get(slot);
  }

  const updatedOwner = {
    ...ownerRecord,
    promptPreflight: {
      attested: true,
      preflightAt: nowUtc,
      attestedBy: captureProcessIdentity(),
      promptDigests
    }
  };
  try {
    writeOwnerFileAtomically(sp.attemptDir, updatedOwner);
  } catch (error) {
    if (isWriteDeniedError(error)) {
      throw new BlockedError('blocked: storage not writable');
    }
    throw new BlockedError(
      `blocked: failed to persist prompt preflight record: ${error instanceof Error ? error.message : String(error)}`,
      'CLEANUP_BLOCKED'
    );
  }

  return {
    verifiedSlots,
    nonce: attempt.nonce,
    preflightAt: nowUtc,
    promptDigests
  };
}

export function verifyLiveAttemptScratch(project, run, key, expectedOutputs, options = {}) {
  assertRunObject(run);
  if (run.source !== 'live') {
    throw new InputError('verifyLiveAttemptScratch only applies to live runs');
  }
  const attempt = run.attempts.find((a) => a.key === key);
  if (!attempt) {
    throw new InputError(`Attempt "${key}" not found in run "${run.id}"`);
  }
  if (attempt.state !== 'active' || !attempt.nonce) {
    throw new ConflictError(`Attempt "${key}" must be active with a nonce before live submission`);
  }
  if (!Array.isArray(expectedOutputs) || expectedOutputs.length === 0) {
    throw new InputError('expectedOutputs must be a non-empty array');
  }

  const revHint = options.revision !== undefined ? String(options.revision) : '<rev>';
  const interruptOnlyHint =
    `verify all clients exited and close the slot with "dispatch.mjs ${project} ${run.id} ${revHint} interrupt ${key}"`;
  const manualRecoveryHint =
    `follow manual scratch recovery after verifying no client is running, then close the slot with "dispatch.mjs ${project} ${run.id} ${revHint} interrupt ${key}"`;
  const attestAndInterruptHint =
    `verify all clients exited, run "dispatch.mjs ${project} ${run.id} ${revHint} attest-terminated ${key} ${attempt.nonce}", ` +
    `and close the slot with "dispatch.mjs ${project} ${run.id} ${revHint} interrupt ${key}"`;

  const sp = resolveAttemptScratchPaths(project, run.id, key, attempt.nonce, options);

  let rootStat;
  try {
    rootStat = fs.lstatSync(sp.scratchRoot);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new ConflictError(
        `Live attempt scratch directory for "${key}" (nonce: ${attempt.nonce}) is missing; ${interruptOnlyHint}`
      );
    }
    throw new ConflictError(
      `Cannot inspect live attempt scratch root for "${key}"; ${manualRecoveryHint}`
    );
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new ConflictError(
      `Live attempt scratch root is a symbolic link or not a directory; ${manualRecoveryHint}`
    );
  }

  let dirStat;
  try {
    dirStat = fs.lstatSync(sp.attemptDir);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new ConflictError(
        `Live attempt scratch directory for "${key}" (nonce: ${attempt.nonce}) is missing; ${interruptOnlyHint}`
      );
    }
    throw new ConflictError(
      `Cannot inspect live attempt scratch directory for "${key}"; ${manualRecoveryHint}`
    );
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new ConflictError(
      `Live attempt scratch directory for "${key}" was swapped or symlinked; ${manualRecoveryHint}`
    );
  }

  const realRoot = fs.realpathSync(sp.scratchRoot);
  const realAttempt = fs.realpathSync(sp.attemptDir);
  if (realAttempt !== sp.attemptDir || !isInsideDir(realAttempt, realRoot)) {
    throw new ConflictError(
      `Live attempt scratch directory for "${key}" escaped containment; ${manualRecoveryHint}`
    );
  }

  let ownerRecord;
  try {
    assertDirNoSymlinks(sp.attemptDir, 'attempt scratch directory');
    ownerRecord = readAndVerifyOwnerMarker(
      sp.attemptDir,
      { project, runId: run.id, key, nonce: attempt.nonce, source: 'live' },
      { requireTerminationAttestation: false }
    );
  } catch (error) {
    if (error instanceof BlockedError) {
      const detail = error.message
        .replace(/^blocked:\s*scratch cleanup refused\s+/i, '')
        .replace(/^blocked:\s*/i, '')
        .replace(/;\s*follow manual scratch recovery.*$/i, '');
      throw new ConflictError(
        `Live attempt scratch verification failed (${detail}); ${manualRecoveryHint}`
      );
    }
    throw error;
  }

  let outDirStat;
  try {
    outDirStat = fs.lstatSync(sp.outputsDir);
  } catch {
    throw new ConflictError(
      `Live attempt outputs directory is missing for "${key}" (nonce: ${attempt.nonce}); ${attestAndInterruptHint}`
    );
  }
  if (outDirStat.isSymbolicLink() || !outDirStat.isDirectory()) {
    throw new ConflictError(
      `Live attempt outputs directory for "${key}" is invalid; ${manualRecoveryHint}`
    );
  }
  const realOutputs = fs.realpathSync(sp.outputsDir);
  if (realOutputs !== sp.outputsDir || !isInsideDir(realOutputs, realAttempt)) {
    throw new ConflictError(
      `Live attempt outputs directory for "${key}" escaped containment; ${manualRecoveryHint}`
    );
  }

  for (const item of expectedOutputs) {
    if (typeof item?.slot !== 'string' || !ASCII_ID_RE.test(item.slot)) {
      throw new InputError('Invalid reviewer slot in expectedOutputs');
    }
    const outPath = path.join(sp.outputsDir, `${item.slot}.out`);
    if (!isInsideDir(outPath, sp.outputsDir)) {
      throw new InputError(`Output path for slot "${item.slot}" escaped outputs directory`);
    }
    const fileInfo = hashVerifiedOutputFile(outPath, item.slot);

    if (item.status === 'completed') {
      if (fileInfo === null) {
        throw new ConflictError(
          `Missing observed live output "outputs/${item.slot}.out" for completed reviewer "${item.slot}"; ${attestAndInterruptHint}`
        );
      }
      if (fileInfo.size === 0) {
        throw new ConflictError(
          `Observed live output "outputs/${item.slot}.out" for completed reviewer "${item.slot}" is empty (nonempty output required); ${attestAndInterruptHint}`
        );
      }
      if (fileInfo.sha256 !== item.outputDigest) {
        throw new ConflictError(
          `Observed live output "outputs/${item.slot}.out" SHA-256 digest mismatch for completed reviewer "${item.slot}"; ${attestAndInterruptHint}`
        );
      }
    } else if (item.status === 'failed') {
      if (item.outputDigest !== null) {
        if (fileInfo === null) {
          throw new ConflictError(
            `Missing observed live output "outputs/${item.slot}.out" claimed by failed reviewer "${item.slot}"; ${attestAndInterruptHint}`
          );
        }
        if (fileInfo.sha256 !== item.outputDigest) {
          throw new ConflictError(
            `Observed live output "outputs/${item.slot}.out" SHA-256 digest mismatch for failed reviewer "${item.slot}"; ${attestAndInterruptHint}`
          );
        }
      }
    } else {
      throw new InputError(`Unsupported reviewer status "${String(item.status)}"`);
    }
  }

  if (run.schemaVersion === 2 && run.settings.factor === 'review mode') {
    const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
    if (!cfg) {
      throw new InputError(`Configuration "${attempt.configurationId}" not found in run "${run.id}"`);
    }
    if (!options.caseData) {
      throw new InputError('caseData is required to verify live review-mode prompts at submission');
    }
    const pf = ownerRecord?.promptPreflight;
    if (!validatePromptPreflightObject(pf)) {
      throw new ConflictError(
        `Missing prompt preflight record for live review-mode attempt "${key}"; run preflight-prompts before launching reviewers or ${attestAndInterruptHint}`
      );
    }
    const pfSlots = Object.keys(pf.promptDigests).sort(compareAscii);
    const rosterSlotsSorted = cfg.roster.map((row) => row.slot).sort(compareAscii);
    if (
      pfSlots.length !== rosterSlotsSorted.length ||
      pfSlots.some((slot, idx) => slot !== rosterSlotsSorted[idx])
    ) {
      throw new ConflictError(
        `Prompt preflight record slots do not match frozen roster for "${key}"; ${attestAndInterruptHint}`
      );
    }
    const preflightMs = Date.parse(pf.preflightAt);
    const expectedOutputBySlot = new Map(expectedOutputs.map((item) => [item.slot, item]));
    for (const row of cfg.roster) {
      const outItem = expectedOutputBySlot.get(row.slot);
      if (!outItem || typeof outItem.startUtc !== 'string' || !ISO_UTC_RE.test(outItem.startUtc)) {
        throw new InputError(`Missing valid startUtc for reviewer "${row.slot}" in live review-mode verification`);
      }
      if (Date.parse(outItem.startUtc) < preflightMs) {
        throw new ConflictError(
          `Reviewer "${row.slot}" startUtc (${outItem.startUtc}) precedes prompt preflight timestamp (${pf.preflightAt}); ${attestAndInterruptHint}`
        );
      }
    }
    const { expectedBySlot, diffBytes } = getExpectedReviewModeInstructions(
      run,
      attempt,
      cfg,
      options.caseData
    );
    for (const row of cfg.roster) {
      const promptPath = path.join(sp.outputsDir, `${row.slot}.prompt.txt`);
      if (!isInsideDir(promptPath, sp.outputsDir)) {
        throw new InputError(`Prompt path for slot "${row.slot}" escaped outputs directory`);
      }
      const promptFile = readVerifiedPromptFile(promptPath, row.slot);
      if (promptFile === null) {
        throw new ConflictError(
          `Missing prompt file "outputs/${row.slot}.prompt.txt" for slot "${row.slot}"; ${attestAndInterruptHint}`
        );
      }
      if (promptFile.sha256 !== pf.promptDigests[row.slot]) {
        throw new ConflictError(
          `Prompt file "outputs/${row.slot}.prompt.txt" SHA-256 digest does not match preflight record for slot "${row.slot}"; ${attestAndInterruptHint}`
        );
      }
      const expected = expectedBySlot.get(row.slot);
      try {
        verifyPromptGuidanceText(promptFile.text, expected.modeInstruction, diffBytes, row.slot);
      } catch (error) {
        if (error instanceof ConflictError) {
          throw new ConflictError(`${error.message}; ${attestAndInterruptHint}`);
        }
        throw error;
      }
    }
  }

  return true;
}

export function removeAttemptScratch(project, runId, key, nonce, source, options = {}) {
  if (source !== 'live' && source !== 'replay') {
    throw new InputError('source must be "live" or "replay"');
  }
  const sp = resolveAttemptScratchPaths(project, runId, key, nonce, options);
  return verifyAndRemoveVerifiedDir(sp.scratchRoot, sp.attemptDir, {
    project,
    runId,
    key,
    nonce,
    source
  });
}

export function materializeAttemptScratch(project, run, key, caseData, options = {}) {
  assertRunObject(run);
  const attempt = run.attempts.find((a) => a.key === key);
  if (!attempt || attempt.state !== 'active' || !attempt.nonce) {
    throw new ConflictError(`Attempt "${key}" must be active with a nonce before creating scratch`);
  }
  const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
  if (!cfg) {
    throw new InputError(`Configuration "${attempt.configurationId}" not found in run "${run.id}"`);
  }
  if (caseData.caseId !== attempt.caseId || caseData.digest !== attempt.caseDigest) {
    throw new ConflictError(`Case "${attempt.caseId}" does not match frozen attempt digest`);
  }

  const filesMap = reviewFiles(caseData);
  const beforeBytes = filesMap.get('before/index.mjs');
  const diffBytes = filesMap.get('change.diff');

  const sp = resolveAttemptScratchPaths(project, run.id, key, attempt.nonce, options);
  let ownerWritten = false;

  try {
    try {
      const rootStat = fs.lstatSync(sp.scratchRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new BlockedError('blocked: scratch root is a symbolic link or not a directory', 'CLEANUP_BLOCKED');
      }
    } catch (error) {
      if (error instanceof BlockedError) {
        throw error;
      }
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        fs.mkdirSync(sp.scratchRoot, { mode: 0o700 });
      } else {
        throw error;
      }
    }

    fs.mkdirSync(sp.attemptDir, { mode: 0o700 });
    fs.mkdirSync(sp.outputsDir, { mode: 0o700 });
    fs.mkdirSync(sp.workspacesDir, { mode: 0o700 });

    const ownerRecord = {
      schemaVersion: 1,
      project,
      runId: run.id,
      key,
      keyHash: sp.keyHash,
      nonce: attempt.nonce,
      source: run.source,
      createdAt: attempt.startedAt ?? new Date().toISOString(),
      owner: captureProcessIdentity(),
      clients: [],
      terminationAttestation: null
    };
    writeOwnerFileAtomically(sp.attemptDir, ownerRecord);
    ownerWritten = true;

    const isReviewMode = run.schemaVersion === 2 && run.settings.factor === 'review mode';
    const expectedModeBySlot = isReviewMode
      ? getExpectedReviewModeInstructions(run, attempt, cfg, caseData).expectedBySlot
      : null;

    const reviewers = [];
    for (const row of cfg.roster) {
      const wsDir = path.join(sp.workspacesDir, row.slot);
      const beforeDir = path.join(wsDir, 'before');
      fs.mkdirSync(wsDir, { mode: 0o700 });
      fs.mkdirSync(beforeDir, { mode: 0o700 });

      // Write exact bytes from reviewFiles(caseData); treat patch text strictly as data.
      fs.writeFileSync(path.join(beforeDir, 'index.mjs'), beforeBytes, { mode: 0o600 });
      fs.writeFileSync(path.join(wsDir, 'change.diff'), diffBytes, { mode: 0o600 });

      const promptPath = path.join(sp.outputsDir, `${row.slot}.prompt.txt`);
      const outputPath = path.join(sp.outputsDir, `${row.slot}.out`);
      const stderrPath = path.join(sp.outputsDir, `${row.slot}.out.err`);

      const reviewerEntry = {
        slot: row.slot,
        role: row.role,
        vendor: row.vendor,
        modelVersion: row.modelVersion,
        baseModel: row.baseModel,
        effort: row.effort,
        workspace: wsDir,
        promptPath,
        outputPath,
        stderrPath,
        pickedRequest: buildPickedReviewRequest(
          row,
          wsDir,
          options.host ?? '<host>',
          options.writers ?? 'unknown'
        )
      };
      if (expectedModeBySlot) {
        const modeInfo = expectedModeBySlot.get(row.slot);
        reviewerEntry.reviewMode = modeInfo.reviewMode;
        reviewerEntry.focus = modeInfo.focus;
        reviewerEntry.modeInstruction = modeInfo.modeInstruction;
      }
      reviewers.push(reviewerEntry);
    }

    return {
      scratchDir: sp.attemptDir,
      outputsDir: sp.outputsDir,
      reviewers
    };
  } catch (error) {
    if (ownerWritten && run.source === 'replay') {
      try {
        removeAttemptScratch(project, run.id, key, attempt.nonce, run.source, options);
      } catch {
        // Never remove unverified directories; leave verified error to surface on recovery.
      }
    }
    if (isWriteDeniedError(error)) {
      throw new BlockedError('blocked: storage not writable');
    }
    throw error;
  }
}

export function reconcileScratch(project, run, options = {}) {
  assertRunObject(run);
  const projectPaths = resolveProjectPaths(project, options);
  const scratchRoot = path.join(projectPaths.projectDir, '.scratch');

  let rootStat;
  try {
    rootStat = fs.lstatSync(scratchRoot);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return { cleaned: [], activeScratch: [] };
    }
    throw new BlockedError('blocked: cannot inspect scratch root', 'CLEANUP_BLOCKED');
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new BlockedError('blocked: scratch root is a symbolic link or not a directory', 'CLEANUP_BLOCKED');
  }

  const prefix = `${run.id}--`;
  const attemptsByKey = new Map(run.attempts.map((a) => [a.key, a]));
  const entries = fs.readdirSync(scratchRoot);
  const cleaned = [];
  const activeScratch = [];

  for (const name of entries) {
    const entryPath = path.join(scratchRoot, name);
    const lst = fs.lstatSync(entryPath);

    if (name.startsWith(prefix)) {
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new BlockedError(
          `blocked: scratch entry "${name}" is a symbolic link or swapped file`,
          'CLEANUP_BLOCKED'
        );
      }
      const owner = readAndVerifyOwnerMarker(
        entryPath,
        { project, runId: run.id, source: run.source },
        { requireTerminationAttestation: false }
      );
      const attempt = attemptsByKey.get(owner.key);
      if (!attempt || attempt.nonce !== owner.nonce) {
        throw new BlockedError(
          `blocked: scratch entry "${name}" does not match any recorded attempt nonce`,
          'CLEANUP_BLOCKED'
        );
      }
      if (attempt.state === 'active') {
        activeScratch.push({ key: attempt.key, nonce: attempt.nonce, scratchDir: entryPath });
      } else if (
        attempt.state === 'complete' ||
        attempt.state === 'partial' ||
        attempt.state === 'failed' ||
        attempt.state === 'incomplete'
      ) {
        verifyAndRemoveVerifiedDir(scratchRoot, entryPath, {
          project,
          runId: run.id,
          key: attempt.key,
          nonce: attempt.nonce,
          source: run.source
        });
        cleaned.push({ key: attempt.key, nonce: attempt.nonce });
      } else {
        throw new BlockedError(
          `blocked: scratch entry "${name}" belongs to queued attempt "${attempt.key}"`,
          'CLEANUP_BLOCKED'
        );
      }
    } else if (lst.isSymbolicLink()) {
      throw new BlockedError(
        `blocked: unexpected symbolic link "${name}" found inside scratch root`,
        'CLEANUP_BLOCKED'
      );
    }
  }

  return { cleaned, activeScratch };
}

export function hasOutstandingScratchForRun(project, runId, options = {}) {
  const projectPaths = resolveProjectPaths(project, options);
  const scratchRoot = path.join(projectPaths.projectDir, '.scratch');

  let rootStat;
  try {
    rootStat = fs.lstatSync(scratchRoot);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return false;
    }
    throw new BlockedError('blocked: cannot inspect scratch root', 'CLEANUP_BLOCKED');
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new BlockedError('blocked: scratch root is a symbolic link or not a directory', 'CLEANUP_BLOCKED');
  }

  const prefix = `${runId}--`;
  const entries = fs.readdirSync(scratchRoot);
  for (const name of entries) {
    const entryPath = path.join(scratchRoot, name);
    const lst = fs.lstatSync(entryPath);
    if (name.startsWith(prefix)) {
      return true;
    }
    if (!lst.isSymbolicLink() && lst.isDirectory()) {
      const ownerPath = path.join(entryPath, 'owner.json');
      try {
        const olst = fs.lstatSync(ownerPath);
        if (!olst.isSymbolicLink() && olst.isFile() && olst.size <= MAX_OWNER_BYTES) {
          const parsed = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
          if (parsed && parsed.runId === runId) {
            return true;
          }
        }
      } catch {
        // Ignore unreadable unrelated entry here; reconcileScratch enforces full verification.
      }
    }
  }
  return false;
}
