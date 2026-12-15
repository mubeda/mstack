import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError } from './validate-input.mjs';
import {
  EFFORTS,
  EXECUTION_LAYOUTS,
  FACTORS,
  HOLDOUT_REUSE_DISCLOSURE,
  LEGACY_FACTORS,
  PRESETS,
  SOURCES,
  VENDORS,
  WORKSPACE_DISCLOSURE,
  buildReviewModeEligibilityPolicy,
  canonicalJson,
  sha256Hex,
  validateSpecializedFocusMap
} from './schedule.mjs';

const SKILL_ROOT = fs.realpathSync(
  path.resolve(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))), '..')
);

const PROJECT_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const OPAQUE_LABEL_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MODEL_RE = /^[A-Za-z0-9._-]{1,128}$/;
const VERSION_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const DIFFICULTY_RE = /^[A-Za-z0-9_-]{1,32}$/;

export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const MAX_LOCK_BYTES = 64 * 1024;

const PROJECT_KEYS = new Set(['schemaVersion', 'project', 'revision', 'runs']);
const RUN_KEYS = new Set([
  'schemaVersion',
  'id',
  'createdAt',
  'source',
  'settings',
  'cases',
  'configurations',
  'attempts'
]);
const SETTINGS_KEYS = new Set([
  'preset',
  'explicitFull',
  'factor',
  'variedSlot',
  'repetitions',
  'independentCaseCount',
  'scheduledAttemptsPerConfig',
  'totalScheduledAttempts',
  'projectedReviewerCalls',
  'projectedReviewerCallsPerConfig',
  'executionLayout',
  'environment',
  'budget',
  'budgetCoverage',
  'evidenceRequirements',
  'skillVersions',
  'holdoutAttestation',
  'workspaceDisclosure',
  'termsDigest'
]);
const SETTINGS_KEYS_V2 = new Set([...SETTINGS_KEYS, 'eligibilityPolicy']);
const BUDGET_KEYS = new Set(['maxCalls', 'maxElapsedMs', 'maxTokens', 'maxCost']);
const BUDGET_COVERAGE_KEYS = new Set([
  'scope',
  'completeScheduleCovered',
  'authorizedMaxCalls',
  'authorizedMaxCallsPerConfig',
  'projectedCalls',
  'projectedCallsPerConfig'
]);
const BUDGET_SCOPES = new Set(['full_schedule', 'single_slot_host_proof']);
const LIVE_RECORD_VALUES = new Set([
  'cross-vendor',
  'same-vendor',
  'writer unknown',
  'reviewer unknown',
  '-'
]);
const EVIDENCE_KEYS = new Set([
  'requireTokens',
  'requireCost',
  'requireElapsedMs',
  'requireConfinement',
  'minCleanControls',
  'minDefectiveCases'
]);
const ATTESTATION_KEYS = new Set(['attestedUnseen', 'fixedBeforeTuning', 'attestedAt']);
const CASE_SUMMARY_KEYS = new Set([
  'caseId',
  'caseVersion',
  'origin',
  'split',
  'difficulty',
  'digest',
  'reviewDigest',
  'isCleanControl',
  'defectCount',
  'severityTotals',
  'defectIds'
]);
const CASE_SUMMARY_KEYS_V2 = new Set([...CASE_SUMMARY_KEYS, 'criticalDefectIds', 'specializedFocus']);
const SEVERITY_KEYS = new Set(['critical', 'high', 'medium', 'low']);
const CONFIG_KEYS = new Set([
  'id',
  'label',
  'budget',
  'skillVersions',
  'scheduledAttemptCount',
  'roster'
]);
const CONFIG_KEYS_V2 = new Set([...CONFIG_KEYS, 'reviewMode']);
const ROSTER_KEYS = new Set(['slot', 'role', 'vendor', 'modelVersion', 'baseModel', 'effort']);
const ATTEMPT_KEYS = new Set([
  'key',
  'orderIndex',
  'configurationId',
  'caseId',
  'caseVersion',
  'caseDigest',
  'reviewDigest',
  'repetition',
  'state',
  'nonce',
  'startedAt',
  'finishedAt',
  'result',
  'measurements',
  'interventions',
  'scoreDigests'
]);
const SCORE_DIGESTS_KEYS = new Set(['first', 'second', 'equal']);
const RESULT_KEYS = new Set([
  'schemaVersion',
  'caseId',
  'caseVersion',
  'status',
  'reviewers',
  'team',
  'uniqueByReviewer',
  'duplicates',
  'failures',
  'pending',
  'cleanControl'
]);
const REVIEWER_METRICS_KEYS = new Set([
  'confirmedIds',
  'missedIds',
  'falseClaimIds',
  'tp',
  'fp',
  'fn',
  'rates'
]);
const RATES_KEYS = new Set(['precision', 'recall', 'f1', 'criticalRecall']);
const CLEAN_CONTROL_KEYS = new Set(['flagged', 'eligible', 'rate']);
const MEASUREMENTS_KEYS = new Set([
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
const REVIEWER_MEASUREMENT_KEYS = new Set([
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
const LOCK_KEYS = new Set(['schemaVersion', 'lockId', 'createdAt', 'owner']);
const OWNER_KEYS = new Set([
  'platform',
  'hostFingerprint',
  'pid',
  'pidNamespace',
  'bootId',
  'startTimeTicks'
]);

const ATTEMPT_STATES = new Set(['queued', 'active', 'complete', 'partial', 'failed', 'incomplete']);
const TERMINAL_ATTEMPT_STATES = new Set(['complete', 'partial', 'failed', 'incomplete']);
const FAILURE_CODES = new Set(['timeout', 'unavailable', 'invalid', 'interrupted']);
const COST_BASES = new Set([
  'measured',
  'subscription',
  'equivalent_estimate',
  'incremental',
  'unknown',
  'mixed-basis'
]);
const UNAVAILABLE_REASONS = new Set(['unavailable', 'unsupported', 'mixed-basis']);
const MEASUREMENT_SOURCES = new Set(['replay', 'client_reported', 'session_timed', 'unavailable']);
const VENDOR_SET = new Set(VENDORS);
const EFFORT_SET = new Set(EFFORTS);
const LEGACY_FACTOR_SET = new Set(LEGACY_FACTORS);
const FACTOR_SET = new Set(FACTORS);
const SOURCE_SET = new Set(SOURCES);
const LAYOUT_SET = new Set(EXECUTION_LAYOUTS);
const ORIGIN_SET = new Set(['builtin', 'historical', 'local']);

export class ConflictError extends Error {
  constructor(message, lockId = null) {
    super(message);
    this.name = 'ConflictError';
    this.code = 'CONFLICT';
    this.exitCode = 2;
    this.lockId = lockId;
  }
}

export class IncompatibleFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IncompatibleFormatError';
    this.code = 'INCOMPATIBLE_FORMAT';
    this.exitCode = 2;
  }
}

export class BlockedError extends Error {
  constructor(message, code = 'STORAGE_NOT_WRITABLE') {
    super(message);
    this.name = 'BlockedError';
    this.code = code;
    this.exitCode = 1;
  }
}

export class PostPublishCleanupError extends Error {
  constructor(message, published) {
    super(message);
    this.name = 'PostPublishCleanupError';
    this.code = 'CLEANUP_FAILED_AFTER_PUBLISH';
    this.exitCode = 1;
    this.published = published;
  }
}

function isWriteDeniedError(error) {
  const code = error && typeof error === 'object' ? error.code : null;
  return code === 'EACCES' || code === 'EPERM' || code === 'EROFS';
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

function assertFiniteNonNeg(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InputError(`${label} must be a finite nonnegative number`);
  }
}

function assertFiniteNonNegOrNull(value, label) {
  if (value === null) {
    return;
  }
  assertFiniteNonNeg(value, label);
}

function assertNonNegInt(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new InputError(`${label} must be a nonnegative integer`);
  }
}

function assertIdList(list, label) {
  if (!Array.isArray(list)) {
    throw new InputError(`${label} must be an array`);
  }
  for (const item of list) {
    if (typeof item !== 'string' || !ASCII_ID_RE.test(item)) {
      throw new InputError(`${label} entries must be ASCII IDs`);
    }
  }
}

function assertProjectKey(project) {
  if (typeof project !== 'string' || !PROJECT_KEY_RE.test(project)) {
    throw new InputError('Project key must be 1-64 ASCII letters, digits, underscores or hyphens');
  }
}

function findEnclosingGitRoot(startDir) {
  let current = startDir;
  while (true) {
    try {
      fs.lstatSync(path.join(current, '.git'));
      return current;
    } catch {
      // Not a git root at this level.
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function isPathInsideOrEqual(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertNoSymlinkAncestors(absPath, label) {
  const { root: fsRoot } = path.parse(absPath);
  const relative = path.relative(fsRoot, absPath);
  const segments = relative ? relative.split(path.sep).filter(Boolean) : [];
  let current = fsRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    let lst;
    try {
      lst = fs.lstatSync(current);
    } catch (error) {
      throw new InputError(
        `Cannot inspect ${label}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (lst.isSymbolicLink()) {
      throw new InputError(`${label} must not contain a symbolic link`);
    }
    if (!lst.isDirectory()) {
      throw new InputError(`${label} must be a directory`);
    }
  }
}

function assertOutsideCheckouts(paths) {
  if (findEnclosingGitRoot(paths.projectDir) !== null) {
    throw new InputError('Benchmark storage must stay outside any Git checkout or worktree');
  }
  const cwdReal = (() => {
    try {
      return fs.realpathSync(process.cwd());
    } catch {
      return path.resolve(process.cwd());
    }
  })();
  const skillGit = findEnclosingGitRoot(SKILL_ROOT);
  const cwdGit = findEnclosingGitRoot(cwdReal);
  const forbiddenRoots = [SKILL_ROOT, skillGit, cwdGit].filter(Boolean);
  for (const root of forbiddenRoots) {
    if (isPathInsideOrEqual(paths.projectDir, root) || isPathInsideOrEqual(paths.baseDir, root)) {
      throw new InputError('Benchmark storage overlaps repository checkout');
    }
  }
}

export function resolveProjectPaths(project, options = {}) {
  assertProjectKey(project);
  const rawHome = options.homeDir ?? process.env.HOME ?? os.homedir();
  if (typeof rawHome !== 'string' || rawHome.trim().length === 0 || rawHome.includes('\0')) {
    throw new InputError('Home directory must be a nonblank absolute path');
  }
  if (!path.isAbsolute(rawHome)) {
    throw new InputError('Home directory must be an absolute path');
  }
  const absHome = path.resolve(rawHome);
  assertNoSymlinkAncestors(absHome, 'Home directory');
  const realHome = fs.realpathSync(absHome);
  if (realHome !== absHome) {
    throw new InputError('Home directory must be a canonical path without symbolic links');
  }

  const mstackDir = path.join(realHome, '.mstack');
  const benchmarkDir = path.join(mstackDir, 'benchmark');
  const v1Dir = path.join(benchmarkDir, 'v1');
  const projectDir = path.join(v1Dir, project);

  if (!isPathInsideOrEqual(projectDir, v1Dir) || projectDir === v1Dir) {
    throw new InputError('Project path escaped storage root');
  }

  const paths = {
    homeDir: realHome,
    segments: [mstackDir, benchmarkDir, v1Dir, projectDir],
    baseDir: v1Dir,
    projectDir,
    snapshotPath: path.join(projectDir, 'project.json'),
    lockPath: path.join(projectDir, '.lock.json'),
    guardPath: path.join(projectDir, '.lock.guard')
  };

  assertOutsideCheckouts(paths);
  return paths;
}

function inspectExistingDirectories(paths) {
  for (const dir of paths.segments) {
    let lst;
    try {
      lst = fs.lstatSync(dir);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        return false;
      }
      throw new InputError(
        `Cannot inspect storage directory: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (lst.isSymbolicLink()) {
      throw new InputError('Benchmark storage directory must not be a symbolic link');
    }
    if (!lst.isDirectory()) {
      throw new InputError('Benchmark storage path component is not a directory');
    }
    try {
      fs.lstatSync(path.join(dir, '.git'));
      throw new InputError('Benchmark storage overlaps a Git checkout');
    } catch (error) {
      if (error instanceof InputError) {
        throw error;
      }
    }
  }
  return true;
}

function ensurePrivateDirectories(paths) {
  const createdDirs = [];
  for (const dir of paths.segments) {
    let lst = null;
    try {
      lst = fs.lstatSync(dir);
    } catch (error) {
      if (!(error && typeof error === 'object' && error.code === 'ENOENT')) {
        if (isWriteDeniedError(error)) {
          throw new BlockedError('blocked: storage not writable');
        }
        throw new InputError(
          `Cannot inspect storage directory: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    if (lst !== null) {
      if (lst.isSymbolicLink()) {
        throw new InputError('Benchmark storage directory must not be a symbolic link');
      }
      if (!lst.isDirectory()) {
        throw new InputError('Benchmark storage path component is not a directory');
      }
      continue;
    }

    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      createdDirs.push(dir);
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // Ignore chmod failure when platform restricts chmod after mkdir.
      }
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'EEXIST') {
        const raced = fs.lstatSync(dir);
        if (raced.isSymbolicLink() || !raced.isDirectory()) {
          throw new InputError('Benchmark storage directory must not be a symbolic link');
        }
        continue;
      }
      cleanupEmptyDirs(createdDirs);
      if (isWriteDeniedError(error)) {
        throw new BlockedError('blocked: storage not writable');
      }
      throw error;
    }
  }
  return createdDirs;
}

function cleanupEmptyDirs(createdDirs) {
  for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
    try {
      fs.rmdirSync(createdDirs[i]);
    } catch {
      // Stop if non-empty (e.g., concurrent writer created files) or already absent.
    }
  }
}

function readSafeRegularFile(filePath, maxBytes, label) {
  let lst;
  try {
    lst = fs.lstatSync(filePath);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return null;
    }
    throw new InputError(
      `Cannot inspect ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (lst.isSymbolicLink()) {
    throw new InputError(`${label} must not be a symbolic link`);
  }
  if (!lst.isFile()) {
    throw new InputError(`${label} must be a regular file`);
  }
  if (lst.nlink > 1) {
    throw new InputError(`${label} must not be hard-linked`);
  }
  if (lst.size > maxBytes) {
    throw new InputError(`${label} exceeds size limit`);
  }

  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = fs.openSync(filePath, openFlags);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return null;
    }
    throw new InputError(
      `Cannot open ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink > 1 || st.size > maxBytes) {
      throw new InputError(`${label} failed regular-file verification`);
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
    return buf.subarray(0, offset).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function parseLinuxStartTimeTicks(statText) {
  const closeParen = statText.lastIndexOf(')');
  if (closeParen === -1) {
    return null;
  }
  const rest = statText.slice(closeParen + 1).trim();
  const fields = rest.split(/\s+/);
  // Field 3 (state) is index 0; field 22 (starttime) is index 19.
  if (fields.length <= 19) {
    return null;
  }
  const startTicks = fields[19];
  return /^\d+$/.test(startTicks) ? startTicks : null;
}

function captureOwnerIdentity() {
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

export function verifyOwnerExited(lockOwner, probeOptions = null) {
  if (typeof lockOwner !== 'object' || lockOwner === null || Array.isArray(lockOwner)) {
    return 'uncertain';
  }
  const current = probeOptions?.currentIdentity ?? captureOwnerIdentity();
  const killProbe = probeOptions?.killProbe ?? ((pid) => process.kill(pid, 0));
  const readStatTicks =
    probeOptions?.readStatTicks ??
    ((pid) => parseLinuxStartTimeTicks(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')));

  if (
    typeof lockOwner.platform !== 'string' ||
    typeof lockOwner.hostFingerprint !== 'string' ||
    !SHA256_RE.test(lockOwner.hostFingerprint) ||
    typeof lockOwner.pid !== 'number' ||
    !Number.isInteger(lockOwner.pid) ||
    lockOwner.pid <= 0
  ) {
    return 'uncertain';
  }
  if (
    lockOwner.platform !== current.platform ||
    lockOwner.hostFingerprint !== current.hostFingerprint
  ) {
    return 'uncertain';
  }

  if (current.platform !== 'linux') {
    if (lockOwner.pidNamespace !== null) {
      return 'uncertain';
    }
    try {
      killProbe(lockOwner.pid);
      return 'live';
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ESRCH') {
        return 'exited';
      }
      return 'uncertain';
    }
  }

  if (
    typeof lockOwner.pidNamespace !== 'string' ||
    !SHA256_RE.test(lockOwner.pidNamespace) ||
    typeof lockOwner.bootId !== 'string' ||
    !SHA256_RE.test(lockOwner.bootId) ||
    typeof lockOwner.startTimeTicks !== 'string' ||
    !/^\d+$/.test(lockOwner.startTimeTicks) ||
    current.pidNamespace === null ||
    current.bootId === null
  ) {
    return 'uncertain';
  }

  if (
    lockOwner.pidNamespace !== current.pidNamespace ||
    lockOwner.bootId !== current.bootId
  ) {
    return 'uncertain';
  }

  try {
    killProbe(lockOwner.pid);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ESRCH') {
      return 'exited';
    }
    if (error && typeof error === 'object' && error.code !== 'EPERM') {
      return 'uncertain';
    }
  }

  // PID exists in the same host, boot, and PID namespace; check starttime for reuse.
  try {
    const observedTicks = readStatTicks(lockOwner.pid);
    if (observedTicks === null) {
      return 'uncertain';
    }
    if (observedTicks !== lockOwner.startTimeTicks) {
      return 'exited';
    }
    return 'live';
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      try {
        killProbe(lockOwner.pid);
        return 'uncertain';
      } catch (recheckError) {
        if (recheckError && typeof recheckError === 'object' && recheckError.code === 'ESRCH') {
          return 'exited';
        }
        return 'uncertain';
      }
    }
    return 'uncertain';
  }
}

function writeExclusiveFile(filePath, content) {
  const flags =
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    fs.constants.O_WRONLY |
    (fs.constants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = fs.openSync(filePath, flags, 0o600);
  } catch (error) {
    if (isWriteDeniedError(error)) {
      throw new BlockedError('blocked: storage not writable');
    }
    throw error;
  }
  let wrote = false;
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    wrote = true;
  } catch (error) {
    if (isWriteDeniedError(error)) {
      throw new BlockedError('blocked: storage not writable');
    }
    throw error;
  } finally {
    try {
      fs.closeSync(fd);
    } finally {
      if (!wrote) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // Best-effort cleanup of the file this call exclusively created.
        }
      }
    }
  }
}

function parseLockRecord(raw, label) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConflictError(`${label} is corrupted`);
  }
  assertPlainObject(parsed, label);
  assertAllowedKeys(parsed, LOCK_KEYS, label);
  if (!Object.hasOwn(parsed, 'schemaVersion')) {
    throw new ConflictError(`${label} is corrupted`);
  }
  if (parsed.schemaVersion !== 1) {
    throw new IncompatibleFormatError(`Unsupported ${label} schemaVersion "${String(parsed.schemaVersion)}"`);
  }
  if (typeof parsed.lockId !== 'string' || !ASCII_ID_RE.test(parsed.lockId)) {
    throw new ConflictError(`${label} has invalid lockId`);
  }
  if (typeof parsed.createdAt !== 'string' || !ISO_UTC_RE.test(parsed.createdAt)) {
    throw new ConflictError(`${label} has invalid createdAt`);
  }
  assertPlainObject(parsed.owner, `${label}.owner`);
  assertAllowedKeys(parsed.owner, OWNER_KEYS, `${label}.owner`);
  return parsed;
}

// Manual recovery for uncertain/corrupted locks or stranded guards is never automated.
function buildManualRecoveryMessage(project, kind) {
  const relDir = `.mstack/benchmark/v1/${project}`;
  if (kind === 'guard_and_lock_unreadable') {
    return (
      `Project "${project}" lock guard is stranded and lock file is unreadable, so neither is auto-cleared. ` +
      `Verify no active writer or unlock process is running, export the intact revision with ` +
      `"manage.mjs ${project} export", then manually inspect and remove only "${relDir}/.lock.guard" ` +
      `and "${relDir}/.lock.json" under your home directory without modifying "project.json".`
    );
  }
  if (kind === 'guard_stranded') {
    return (
      `Project "${project}" lock guard is active or stranded and is never auto-cleared. ` +
      `Verify no active writer or unlock process is running, export the intact revision with ` +
      `"manage.mjs ${project} export", then manually inspect and remove only "${relDir}/.lock.guard" ` +
      `under your home directory without modifying "project.json".`
    );
  }
  return (
    `Project "${project}" lock file is unreadable and cannot be cleared with unlock. ` +
    `Verify no active writer is running, export the intact revision with ` +
    `"manage.mjs ${project} export", then manually inspect and remove only "${relDir}/.lock.json" ` +
    `under your home directory without modifying "project.json".`
  );
}

const RELEASE_GUARD_RETRY_MS = 500;
const RELEASE_GUARD_STEP_MS = 10;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms) {
  if (ms > 0) {
    Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
  }
}

function acquireGuard(paths, project, options = {}) {
  const retryMs = options.retryMs ?? 0;
  const deadline = retryMs > 0 ? Date.now() + retryMs : 0;
  const guardId = `guard-${crypto.randomBytes(12).toString('hex')}`;
  const payload = JSON.stringify(
    {
      schemaVersion: 1,
      guardId,
      createdAt: new Date().toISOString(),
      owner: captureOwnerIdentity()
    },
    null,
    2
  ) + '\n';
  while (true) {
    try {
      writeExclusiveFile(paths.guardPath, payload);
      return guardId;
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'EEXIST') {
        if (retryMs > 0) {
          const remaining = deadline - Date.now();
          if (remaining > 0) {
            sleepSyncMs(Math.min(RELEASE_GUARD_STEP_MS, remaining));
            continue;
          }
        }
        throw new ConflictError(buildManualRecoveryMessage(project, 'guard_stranded'));
      }
      throw error;
    }
  }
}

function releaseGuard(paths, expectedGuardId) {
  const raw = readSafeRegularFile(paths.guardPath, MAX_LOCK_BYTES, 'lock guard');
  if (raw === null) {
    throw new Error('Owned lock guard disappeared before release');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Owned lock guard corrupted before release');
  }
  if (!parsed || parsed.guardId !== expectedGuardId) {
    throw new Error('Lock guard ownership mismatch before release');
  }
  fs.unlinkSync(paths.guardPath);
}

function buildLockConflictMessage(project, lockId) {
  if (lockId === null) {
    return buildManualRecoveryMessage(project, 'lock_unreadable');
  }
  return (
    `Project "${project}" is locked (lockId: ${lockId}). ` +
    `Verify no active writer is running, export the intact revision with ` +
    `"manage.mjs ${project} export", and clear only a verified abandoned lock with ` +
    `"manage.mjs ${project} unlock ${lockId} <rev> ${lockId}".`
  );
}

function acquireMainLock(paths, project) {
  const guardId = acquireGuard(paths, project);
  try {
    const lockId = `lock-${crypto.randomBytes(12).toString('hex')}`;
    const payload = JSON.stringify(
      {
        schemaVersion: 1,
        lockId,
        createdAt: new Date().toISOString(),
        owner: captureOwnerIdentity()
      },
      null,
      2
    ) + '\n';

    try {
      writeExclusiveFile(paths.lockPath, payload);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'EEXIST') {
        let existingLockId = null;
        try {
          const existingRaw = readSafeRegularFile(paths.lockPath, MAX_LOCK_BYTES, 'project lock');
          if (existingRaw !== null) {
            const existing = parseLockRecord(existingRaw, 'project lock');
            existingLockId = existing.lockId;
          }
        } catch {
          existingLockId = null;
        }
        throw new ConflictError(buildLockConflictMessage(project, existingLockId), existingLockId);
      }
      throw error;
    }

    return lockId;
  } finally {
    releaseGuard(paths, guardId);
  }
}

function releaseMainLock(paths, project, expectedLockId) {
  const guardId = acquireGuard(paths, project, { retryMs: RELEASE_GUARD_RETRY_MS });
  try {
    const raw = readSafeRegularFile(paths.lockPath, MAX_LOCK_BYTES, 'project lock');
    if (raw === null) {
      throw new Error('Owned project lock disappeared before release');
    }
    const parsed = parseLockRecord(raw, 'project lock');
    if (parsed.lockId !== expectedLockId) {
      throw new Error('Project lock ownership mismatch before release');
    }
    fs.unlinkSync(paths.lockPath);
  } finally {
    releaseGuard(paths, guardId);
  }
}

function validateBudgetObj(budget, label) {
  assertPlainObject(budget, label);
  assertAllowedKeys(budget, BUDGET_KEYS, label);
  if (typeof budget.maxCalls !== 'number' || !Number.isInteger(budget.maxCalls) || budget.maxCalls < 1) {
    throw new InputError(`${label}.maxCalls must be a positive integer`);
  }
  assertFiniteNonNegOrNull(budget.maxElapsedMs, `${label}.maxElapsedMs`);
  assertFiniteNonNegOrNull(budget.maxTokens, `${label}.maxTokens`);
  assertFiniteNonNegOrNull(budget.maxCost, `${label}.maxCost`);
}

function validateRatesObj(rates, label) {
  assertPlainObject(rates, label);
  assertAllowedKeys(rates, RATES_KEYS, label);
  for (const key of RATES_KEYS) {
    assertFiniteNonNegOrNull(rates[key], `${label}.${key}`);
  }
}

function validateAttemptResult(result, label) {
  if (result === null) {
    return;
  }
  assertPlainObject(result, label);
  assertAllowedKeys(result, RESULT_KEYS, label);
  if (result.schemaVersion !== 1) {
    throw new IncompatibleFormatError(`Unsupported result schemaVersion "${String(result.schemaVersion)}"`);
  }
  if (typeof result.caseId !== 'string' || !ASCII_ID_RE.test(result.caseId)) {
    throw new InputError(`${label}.caseId must be an ASCII ID`);
  }
  if (result.caseVersion !== 1) {
    throw new InputError(`${label}.caseVersion must be 1`);
  }
  if (result.status !== 'complete' && result.status !== 'partial' && result.status !== 'failed') {
    throw new InputError(`${label}.status is invalid`);
  }
  if (!Array.isArray(result.reviewers)) {
    throw new InputError(`${label}.reviewers must be an array`);
  }
  for (let i = 0; i < result.reviewers.length; i += 1) {
    const r = result.reviewers[i];
    const rl = `${label}.reviewers[${i}]`;
    assertPlainObject(r, rl);
    if (typeof r.id !== 'string' || !ASCII_ID_RE.test(r.id)) {
      throw new InputError(`${rl}.id must be an ASCII ID`);
    }
    if (r.status === 'failed') {
      assertAllowedKeys(r, new Set(['id', 'status', 'reason']), rl);
      if (typeof r.reason !== 'string' || !FAILURE_CODES.has(r.reason)) {
        throw new InputError(`${rl}.reason must be a fixed failure code`);
      }
    } else if (r.status === 'pending') {
      assertAllowedKeys(r, new Set(['id', 'status', 'confirmedIds', 'falseClaimIds']), rl);
      assertIdList(r.confirmedIds, `${rl}.confirmedIds`);
      assertIdList(r.falseClaimIds, `${rl}.falseClaimIds`);
    } else if (r.status === 'completed') {
      assertAllowedKeys(r, new Set(['id', 'status', 'metrics']), rl);
      assertPlainObject(r.metrics, `${rl}.metrics`);
      assertAllowedKeys(r.metrics, REVIEWER_METRICS_KEYS, `${rl}.metrics`);
      assertIdList(r.metrics.confirmedIds, `${rl}.metrics.confirmedIds`);
      assertIdList(r.metrics.missedIds, `${rl}.metrics.missedIds`);
      assertIdList(r.metrics.falseClaimIds, `${rl}.metrics.falseClaimIds`);
      assertNonNegInt(r.metrics.tp, `${rl}.metrics.tp`);
      assertNonNegInt(r.metrics.fp, `${rl}.metrics.fp`);
      assertNonNegInt(r.metrics.fn, `${rl}.metrics.fn`);
      validateRatesObj(r.metrics.rates, `${rl}.metrics.rates`);
    } else {
      throw new InputError(`${rl}.status is invalid`);
    }
  }

  if (result.team !== null) {
    assertPlainObject(result.team, `${label}.team`);
    assertAllowedKeys(result.team, REVIEWER_METRICS_KEYS, `${label}.team`);
    assertIdList(result.team.confirmedIds, `${label}.team.confirmedIds`);
    if (result.team.missedIds !== null) {
      assertIdList(result.team.missedIds, `${label}.team.missedIds`);
    }
    assertIdList(result.team.falseClaimIds, `${label}.team.falseClaimIds`);
    if (result.team.tp !== null) assertNonNegInt(result.team.tp, `${label}.team.tp`);
    if (result.team.fp !== null) assertNonNegInt(result.team.fp, `${label}.team.fp`);
    if (result.team.fn !== null) assertNonNegInt(result.team.fn, `${label}.team.fn`);
    validateRatesObj(result.team.rates, `${label}.team.rates`);
  }

  if (result.uniqueByReviewer !== null) {
    assertPlainObject(result.uniqueByReviewer, `${label}.uniqueByReviewer`);
    for (const [revId, defectIds] of Object.entries(result.uniqueByReviewer)) {
      if (!ASCII_ID_RE.test(revId)) {
        throw new InputError(`${label}.uniqueByReviewer key must be an ASCII ID`);
      }
      assertIdList(defectIds, `${label}.uniqueByReviewer["${revId}"]`);
    }
  }

  if (result.duplicates !== null) {
    assertNonNegInt(result.duplicates, `${label}.duplicates`);
  }

  if (!Array.isArray(result.failures)) {
    throw new InputError(`${label}.failures must be an array`);
  }
  for (const f of result.failures) {
    assertPlainObject(f, `${label}.failures[]`);
    assertAllowedKeys(f, new Set(['id', 'reason']), `${label}.failures[]`);
    if (typeof f.id !== 'string' || !ASCII_ID_RE.test(f.id)) {
      throw new InputError(`${label}.failures[].id must be an ASCII ID`);
    }
    if (typeof f.reason !== 'string' || !FAILURE_CODES.has(f.reason)) {
      throw new InputError(`${label}.failures[].reason must be a fixed failure code`);
    }
  }

  if (!Array.isArray(result.pending)) {
    throw new InputError(`${label}.pending must be an array`);
  }
  for (const p of result.pending) {
    assertPlainObject(p, `${label}.pending[]`);
    assertAllowedKeys(p, new Set(['reviewerId', 'findingId', 'claimId']), `${label}.pending[]`);
    if (
      typeof p.reviewerId !== 'string' || !ASCII_ID_RE.test(p.reviewerId) ||
      typeof p.findingId !== 'string' || !ASCII_ID_RE.test(p.findingId) ||
      typeof p.claimId !== 'string' || !ASCII_ID_RE.test(p.claimId)
    ) {
      throw new InputError(`${label}.pending[] entries must contain ASCII IDs`);
    }
  }

  if (result.cleanControl !== null) {
    assertPlainObject(result.cleanControl, `${label}.cleanControl`);
    assertAllowedKeys(result.cleanControl, CLEAN_CONTROL_KEYS, `${label}.cleanControl`);
    assertNonNegInt(result.cleanControl.flagged, `${label}.cleanControl.flagged`);
    assertNonNegInt(result.cleanControl.eligible, `${label}.cleanControl.eligible`);
    assertFiniteNonNegOrNull(result.cleanControl.rate, `${label}.cleanControl.rate`);
  }
}

function validateUnavailableReasons(obj, label) {
  assertPlainObject(obj, label);
  for (const [k, v] of Object.entries(obj)) {
    if (!ASCII_ID_RE.test(k)) {
      throw new InputError(`${label} key must be an ASCII ID`);
    }
    if (typeof v !== 'string' || !UNAVAILABLE_REASONS.has(v)) {
      throw new InputError(`${label}["${k}"] must be a fixed unavailable reason`);
    }
  }
}

function validateReceipt(receipt, label) {
  assertPlainObject(receipt, label);
  if (receipt.type === 'replay') {
    assertAllowedKeys(receipt, REPLAY_RECEIPT_KEYS, label);
    if (receipt.marker !== 'replay-stand-in') {
      throw new InputError(`${label}.marker must be "replay-stand-in"`);
    }
    if (typeof receipt.caseDigest !== 'string' || !SHA256_RE.test(receipt.caseDigest)) {
      throw new InputError(`${label}.caseDigest must be a SHA-256 hex digest`);
    }
    if (typeof receipt.key !== 'string' || !ASCII_ID_RE.test(receipt.key)) {
      throw new InputError(`${label}.key must be an ASCII ID`);
    }
    if (typeof receipt.slot !== 'string' || !ASCII_ID_RE.test(receipt.slot)) {
      throw new InputError(`${label}.slot must be an ASCII ID`);
    }
    if (receipt.workspaceDisclosure !== WORKSPACE_DISCLOSURE) {
      throw new InputError(`${label}.workspaceDisclosure must match the pinned disclosure`);
    }
    return;
  }

  if (receipt.type === 'live') {
    assertAllowedKeys(receipt, LIVE_RECEIPT_KEYS, label);
    if (!VENDOR_SET.has(receipt.vendor)) {
      throw new InputError(`${label}.vendor is invalid`);
    }
    if (
      typeof receipt.modelVersion !== 'string' ||
      !MODEL_RE.test(receipt.modelVersion) ||
      receipt.modelVersion.includes('..')
    ) {
      throw new InputError(`${label}.modelVersion is invalid`);
    }
    if (!EFFORT_SET.has(receipt.effort)) {
      throw new InputError(`${label}.effort is invalid`);
    }
    if (typeof receipt.role !== 'string' || !ASCII_ID_RE.test(receipt.role)) {
      throw new InputError(`${label}.role is invalid`);
    }
    if (typeof receipt.slot !== 'string' || !ASCII_ID_RE.test(receipt.slot)) {
      throw new InputError(`${label}.slot is invalid`);
    }
    if (typeof receipt.caseDigest !== 'string' || !SHA256_RE.test(receipt.caseDigest)) {
      throw new InputError(`${label}.caseDigest is invalid`);
    }
    if (typeof receipt.record !== 'string' || !LIVE_RECORD_VALUES.has(receipt.record)) {
      throw new InputError(`${label}.record is invalid`);
    }
    if (typeof receipt.startUtc !== 'string' || !ISO_UTC_RE.test(receipt.startUtc)) {
      throw new InputError(`${label}.startUtc must be UTC ISO-8601`);
    }
    if (typeof receipt.endUtc !== 'string' || !ISO_UTC_RE.test(receipt.endUtc)) {
      throw new InputError(`${label}.endUtc must be UTC ISO-8601`);
    }
    if (typeof receipt.exitCategory !== 'string' || !ASCII_ID_RE.test(receipt.exitCategory)) {
      throw new InputError(`${label}.exitCategory must be an ASCII code`);
    }
    if (
      receipt.outputDigest !== null &&
      (typeof receipt.outputDigest !== 'string' || !SHA256_RE.test(receipt.outputDigest))
    ) {
      throw new InputError(`${label}.outputDigest must be a SHA-256 hex digest or null`);
    }
    if (receipt.workspaceDisclosure !== WORKSPACE_DISCLOSURE) {
      throw new InputError(`${label}.workspaceDisclosure must match the pinned disclosure`);
    }
    return;
  }

  throw new InputError(`${label}.type must be "replay" or "live"`);
}

function validateMeasurements(measurements, label, requireSafeIntTokens = false) {
  if (measurements === null) {
    return;
  }
  assertPlainObject(measurements, label);
  assertAllowedKeys(measurements, MEASUREMENTS_KEYS, label);
  if (measurements.slotStartUtc !== null && (typeof measurements.slotStartUtc !== 'string' || !ISO_UTC_RE.test(measurements.slotStartUtc))) {
    throw new InputError(`${label}.slotStartUtc must be UTC ISO-8601 or null`);
  }
  if (measurements.slotEndUtc !== null && (typeof measurements.slotEndUtc !== 'string' || !ISO_UTC_RE.test(measurements.slotEndUtc))) {
    throw new InputError(`${label}.slotEndUtc must be UTC ISO-8601 or null`);
  }
  assertFiniteNonNegOrNull(measurements.slotElapsedMs, `${label}.slotElapsedMs`);
  if (!LAYOUT_SET.has(measurements.executionLayout)) {
    throw new InputError(`${label}.executionLayout is invalid`);
  }
  if (requireSafeIntTokens && measurements.totalTokens !== null) {
    if (
      typeof measurements.totalTokens !== 'number' ||
      !Number.isSafeInteger(measurements.totalTokens) ||
      measurements.totalTokens < 0
    ) {
      throw new InputError(`${label}.totalTokens must be a safe nonnegative integer or null`);
    }
  } else {
    assertFiniteNonNegOrNull(measurements.totalTokens, `${label}.totalTokens`);
  }
  assertFiniteNonNegOrNull(measurements.totalCost, `${label}.totalCost`);
  if (measurements.costBasis !== null && !COST_BASES.has(measurements.costBasis)) {
    throw new InputError(`${label}.costBasis is invalid`);
  }
  validateUnavailableReasons(measurements.unavailableReasons, `${label}.unavailableReasons`);

  if (!Array.isArray(measurements.reviewers) || measurements.reviewers.length < 1 || measurements.reviewers.length > 3) {
    throw new InputError(`${label}.reviewers must contain 1-3 rows`);
  }
  for (let i = 0; i < measurements.reviewers.length; i += 1) {
    const row = measurements.reviewers[i];
    const rl = `${label}.reviewers[${i}]`;
    assertPlainObject(row, rl);
    assertAllowedKeys(row, REVIEWER_MEASUREMENT_KEYS, rl);
    if (typeof row.id !== 'string' || !ASCII_ID_RE.test(row.id)) {
      throw new InputError(`${rl}.id must be an ASCII ID`);
    }
    validateReceipt(row.receipt, `${rl}.receipt`);
    if (row.startUtc !== null && (typeof row.startUtc !== 'string' || !ISO_UTC_RE.test(row.startUtc))) {
      throw new InputError(`${rl}.startUtc must be UTC ISO-8601 or null`);
    }
    if (row.endUtc !== null && (typeof row.endUtc !== 'string' || !ISO_UTC_RE.test(row.endUtc))) {
      throw new InputError(`${rl}.endUtc must be UTC ISO-8601 or null`);
    }
    assertFiniteNonNegOrNull(row.elapsedMs, `${rl}.elapsedMs`);
    if (requireSafeIntTokens && row.tokens !== null) {
      if (typeof row.tokens !== 'number' || !Number.isSafeInteger(row.tokens) || row.tokens < 0) {
        throw new InputError(`${rl}.tokens must be a safe nonnegative integer or null`);
      }
    } else {
      assertFiniteNonNegOrNull(row.tokens, `${rl}.tokens`);
    }
    assertFiniteNonNegOrNull(row.cost, `${rl}.cost`);
    if (row.costBasis !== null && !COST_BASES.has(row.costBasis)) {
      throw new InputError(`${rl}.costBasis is invalid`);
    }
    if (!MEASUREMENT_SOURCES.has(row.measurementSource)) {
      throw new InputError(`${rl}.measurementSource is invalid`);
    }
    validateUnavailableReasons(row.unavailableReasons, `${rl}.unavailableReasons`);
  }
}

function validateRunSchema(run, index) {
  const label = `runs[${index}]`;
  assertPlainObject(run, label);
  if (run.schemaVersion !== 1 && run.schemaVersion !== 2) {
    throw new IncompatibleFormatError(
      `Unsupported run schemaVersion "${String(run.schemaVersion)}" at ${label}`
    );
  }
  const isV2 = run.schemaVersion === 2;
  if (isV2 && run.settings?.factor !== 'review mode') {
    throw new IncompatibleFormatError(
      `Unsupported run schemaVersion 2 for factor "${String(run.settings?.factor)}" at ${label}`
    );
  }
  assertAllowedKeys(run, RUN_KEYS, label);
  if (typeof run.id !== 'string' || !ASCII_ID_RE.test(run.id)) {
    throw new InputError(`${label}.id must be an ASCII ID`);
  }
  if (typeof run.createdAt !== 'string' || !ISO_UTC_RE.test(run.createdAt)) {
    throw new InputError(`${label}.createdAt must be a UTC ISO-8601 timestamp`);
  }
  if (!SOURCE_SET.has(run.source)) {
    throw new InputError(`${label}.source must be "replay" or "live"`);
  }

  assertPlainObject(run.settings, `${label}.settings`);
  assertAllowedKeys(run.settings, isV2 ? SETTINGS_KEYS_V2 : SETTINGS_KEYS, `${label}.settings`);
  if (typeof run.settings.preset !== 'string' || !Object.hasOwn(PRESETS, run.settings.preset)) {
    throw new InputError(`${label}.settings.preset is invalid`);
  }
  if (typeof run.settings.explicitFull !== 'boolean') {
    throw new InputError(`${label}.settings.explicitFull must be boolean`);
  }
  if (!FACTOR_SET.has(run.settings.factor)) {
    throw new InputError(`${label}.settings.factor is invalid`);
  }
  if (!isV2 && !LEGACY_FACTOR_SET.has(run.settings.factor)) {
    throw new InputError(`${label}.settings.factor "${run.settings.factor}" requires run schemaVersion 2`);
  }
  if (isV2) {
    if (run.settings.variedSlot !== null) {
      throw new InputError(`${label}.settings.variedSlot must be null for factor "review mode"`);
    }
  } else if (typeof run.settings.variedSlot !== 'string' || !ASCII_ID_RE.test(run.settings.variedSlot)) {
    throw new InputError(`${label}.settings.variedSlot must be an ASCII ID`);
  }
  assertNonNegInt(run.settings.repetitions, `${label}.settings.repetitions`);
  assertNonNegInt(run.settings.independentCaseCount, `${label}.settings.independentCaseCount`);
  assertNonNegInt(run.settings.scheduledAttemptsPerConfig, `${label}.settings.scheduledAttemptsPerConfig`);
  assertNonNegInt(run.settings.totalScheduledAttempts, `${label}.settings.totalScheduledAttempts`);
  assertNonNegInt(run.settings.projectedReviewerCalls, `${label}.settings.projectedReviewerCalls`);
  assertNonNegInt(run.settings.projectedReviewerCallsPerConfig, `${label}.settings.projectedReviewerCallsPerConfig`);
  if (!LAYOUT_SET.has(run.settings.executionLayout)) {
    throw new InputError(`${label}.settings.executionLayout is invalid`);
  }
  if (typeof run.settings.environment !== 'string' || !OPAQUE_LABEL_RE.test(run.settings.environment)) {
    throw new InputError(`${label}.settings.environment must be a 1-64 character opaque ASCII token`);
  }
  validateBudgetObj(run.settings.budget, `${label}.settings.budget`);
  assertPlainObject(run.settings.budgetCoverage, `${label}.settings.budgetCoverage`);
  assertAllowedKeys(run.settings.budgetCoverage, BUDGET_COVERAGE_KEYS, `${label}.settings.budgetCoverage`);
  if (!BUDGET_SCOPES.has(run.settings.budgetCoverage.scope)) {
    throw new InputError(`${label}.settings.budgetCoverage.scope is invalid`);
  }
  if (typeof run.settings.budgetCoverage.completeScheduleCovered !== 'boolean') {
    throw new InputError(`${label}.settings.budgetCoverage.completeScheduleCovered must be boolean`);
  }
  assertNonNegInt(
    run.settings.budgetCoverage.authorizedMaxCalls,
    `${label}.settings.budgetCoverage.authorizedMaxCalls`
  );
  assertNonNegInt(
    run.settings.budgetCoverage.authorizedMaxCallsPerConfig,
    `${label}.settings.budgetCoverage.authorizedMaxCallsPerConfig`
  );
  assertNonNegInt(
    run.settings.budgetCoverage.projectedCalls,
    `${label}.settings.budgetCoverage.projectedCalls`
  );
  assertNonNegInt(
    run.settings.budgetCoverage.projectedCallsPerConfig,
    `${label}.settings.budgetCoverage.projectedCallsPerConfig`
  );
  assertPlainObject(run.settings.evidenceRequirements, `${label}.settings.evidenceRequirements`);
  assertAllowedKeys(run.settings.evidenceRequirements, EVIDENCE_KEYS, `${label}.settings.evidenceRequirements`);
  for (const bk of ['requireTokens', 'requireCost', 'requireElapsedMs', 'requireConfinement']) {
    if (typeof run.settings.evidenceRequirements[bk] !== 'boolean') {
      throw new InputError(`${label}.settings.evidenceRequirements.${bk} must be boolean`);
    }
  }
  assertNonNegInt(
    run.settings.evidenceRequirements.minCleanControls,
    `${label}.settings.evidenceRequirements.minCleanControls`
  );
  assertNonNegInt(
    run.settings.evidenceRequirements.minDefectiveCases,
    `${label}.settings.evidenceRequirements.minDefectiveCases`
  );
  if (isV2) {
    if (
      run.settings.evidenceRequirements.requireTokens !== true ||
      run.settings.evidenceRequirements.requireElapsedMs !== true
    ) {
      throw new InputError(
        `${label}.settings.evidenceRequirements must require tokens and elapsedMs for factor "review mode"`
      );
    }
    const expectedPolicy = buildReviewModeEligibilityPolicy(run.settings.evidenceRequirements);
    if (canonicalJson(run.settings.eligibilityPolicy) !== canonicalJson(expectedPolicy)) {
      throw new InputError(`${label}.settings.eligibilityPolicy does not match frozen 2B policy`);
    }
  }
  assertPlainObject(run.settings.skillVersions, `${label}.settings.skillVersions`);
  for (const [k, v] of Object.entries(run.settings.skillVersions)) {
    if (!ASCII_ID_RE.test(k) || typeof v !== 'string' || !VERSION_RE.test(v) || v.includes('..')) {
      throw new InputError(`${label}.settings.skillVersions entry invalid`);
    }
  }
  if (run.settings.holdoutAttestation !== null) {
    assertPlainObject(run.settings.holdoutAttestation, `${label}.settings.holdoutAttestation`);
    assertAllowedKeys(run.settings.holdoutAttestation, ATTESTATION_KEYS, `${label}.settings.holdoutAttestation`);
    if (
      typeof run.settings.holdoutAttestation.attestedUnseen !== 'boolean' ||
      typeof run.settings.holdoutAttestation.fixedBeforeTuning !== 'boolean'
    ) {
      throw new InputError(`${label}.settings.holdoutAttestation flags must be boolean`);
    }
    if (
      run.settings.holdoutAttestation.attestedAt !== null &&
      (typeof run.settings.holdoutAttestation.attestedAt !== 'string' ||
        !ISO_UTC_RE.test(run.settings.holdoutAttestation.attestedAt))
    ) {
      throw new InputError(`${label}.settings.holdoutAttestation.attestedAt must be UTC ISO-8601 or null`);
    }
  }
  if (run.settings.workspaceDisclosure !== WORKSPACE_DISCLOSURE) {
    throw new InputError(`${label}.settings.workspaceDisclosure must match the pinned disclosure`);
  }
  if (typeof run.settings.termsDigest !== 'string' || !SHA256_RE.test(run.settings.termsDigest)) {
    throw new InputError(`${label}.settings.termsDigest must be a SHA-256 hex digest`);
  }

  if (!Array.isArray(run.configurations) || run.configurations.length !== 2) {
    throw new InputError(`${label}.configurations must contain 2 entries`);
  }
  const configIds = new Set();
  for (let i = 0; i < run.configurations.length; i += 1) {
    const cfg = run.configurations[i];
    const cl = `${label}.configurations[${i}]`;
    assertPlainObject(cfg, cl);
    assertAllowedKeys(cfg, isV2 ? CONFIG_KEYS_V2 : CONFIG_KEYS, cl);
    if (typeof cfg.id !== 'string' || !ASCII_ID_RE.test(cfg.id)) {
      throw new InputError(`${cl}.id is invalid`);
    }
    configIds.add(cfg.id);
    if (typeof cfg.label !== 'string' || !OPAQUE_LABEL_RE.test(cfg.label)) {
      throw new InputError(`${cl}.label must be a 1-64 character opaque ASCII token`);
    }
    if (isV2) {
      const expectedMode = i === 0 ? 'general' : 'specialized';
      if (cfg.reviewMode !== expectedMode) {
        throw new InputError(`${cl}.reviewMode must be "${expectedMode}"`);
      }
    }
    if (cfg.budget !== null) {
      validateBudgetObj(cfg.budget, `${cl}.budget`);
    }
    assertPlainObject(cfg.skillVersions, `${cl}.skillVersions`);
    for (const [k, v] of Object.entries(cfg.skillVersions)) {
      if (!ASCII_ID_RE.test(k) || typeof v !== 'string' || !VERSION_RE.test(v) || v.includes('..')) {
        throw new InputError(`${cl}.skillVersions entry invalid`);
      }
    }
    assertNonNegInt(cfg.scheduledAttemptCount, `${cl}.scheduledAttemptCount`);
    const minRoster = isV2 ? 2 : 1;
    if (!Array.isArray(cfg.roster) || cfg.roster.length < minRoster || cfg.roster.length > 3) {
      throw new InputError(`${cl}.roster must contain ${minRoster}-3 rows`);
    }
    for (let r = 0; r < cfg.roster.length; r += 1) {
      const row = cfg.roster[r];
      const rl = `${cl}.roster[${r}]`;
      assertPlainObject(row, rl);
      assertAllowedKeys(row, ROSTER_KEYS, rl);
      if (typeof row.slot !== 'string' || !ASCII_ID_RE.test(row.slot)) {
        throw new InputError(`${rl}.slot is invalid`);
      }
      if (typeof row.role !== 'string' || !ASCII_ID_RE.test(row.role)) {
        throw new InputError(`${rl}.role is invalid`);
      }
      if (!VENDOR_SET.has(row.vendor)) {
        throw new InputError(`${rl}.vendor is invalid`);
      }
      if (
        typeof row.modelVersion !== 'string' ||
        !MODEL_RE.test(row.modelVersion) ||
        row.modelVersion.includes('..')
      ) {
        throw new InputError(`${rl}.modelVersion is invalid`);
      }
      if (
        typeof row.baseModel !== 'string' ||
        !MODEL_RE.test(row.baseModel) ||
        row.baseModel.includes('..')
      ) {
        throw new InputError(`${rl}.baseModel is invalid`);
      }
      if (!EFFORT_SET.has(row.effort)) {
        throw new InputError(`${rl}.effort is invalid`);
      }
    }
  }

  const v2RosterSlots = isV2 ? run.configurations[0].roster.map((row) => row.slot) : null;
  if (!Array.isArray(run.cases) || run.cases.length === 0) {
    throw new InputError(`${label}.cases must be a non-empty array`);
  }
  for (let i = 0; i < run.cases.length; i += 1) {
    const c = run.cases[i];
    const cl = `${label}.cases[${i}]`;
    assertPlainObject(c, cl);
    assertAllowedKeys(c, isV2 ? CASE_SUMMARY_KEYS_V2 : CASE_SUMMARY_KEYS, cl);
    if (typeof c.caseId !== 'string' || !ASCII_ID_RE.test(c.caseId)) {
      throw new InputError(`${cl}.caseId is invalid`);
    }
    if (c.caseVersion !== 1) {
      throw new InputError(`${cl}.caseVersion must be 1`);
    }
    if (!ORIGIN_SET.has(c.origin)) {
      throw new InputError(`${cl}.origin is invalid`);
    }
    if (c.split !== 'tuning' && c.split !== 'holdout') {
      throw new InputError(`${cl}.split is invalid`);
    }
    if (typeof c.difficulty !== 'string' || !DIFFICULTY_RE.test(c.difficulty)) {
      throw new InputError(`${cl}.difficulty is invalid`);
    }
    if (typeof c.digest !== 'string' || !SHA256_RE.test(c.digest)) {
      throw new InputError(`${cl}.digest is invalid`);
    }
    if (typeof c.reviewDigest !== 'string' || !SHA256_RE.test(c.reviewDigest)) {
      throw new InputError(`${cl}.reviewDigest is invalid`);
    }
    if (typeof c.isCleanControl !== 'boolean') {
      throw new InputError(`${cl}.isCleanControl must be boolean`);
    }
    assertNonNegInt(c.defectCount, `${cl}.defectCount`);
    assertPlainObject(c.severityTotals, `${cl}.severityTotals`);
    assertAllowedKeys(c.severityTotals, SEVERITY_KEYS, `${cl}.severityTotals`);
    for (const sev of SEVERITY_KEYS) {
      assertNonNegInt(c.severityTotals[sev], `${cl}.severityTotals.${sev}`);
    }
    assertIdList(c.defectIds, `${cl}.defectIds`);
    if (isV2) {
      assertIdList(c.criticalDefectIds, `${cl}.criticalDefectIds`);
      const defectSet = new Set(c.defectIds);
      const seenCrit = new Set();
      for (let k = 0; k < c.criticalDefectIds.length; k += 1) {
        const cid = c.criticalDefectIds[k];
        if (!defectSet.has(cid) || seenCrit.has(cid)) {
          throw new InputError(`${cl}.criticalDefectIds must contain unique entries from defectIds`);
        }
        if (k > 0 && c.criticalDefectIds[k - 1] >= cid) {
          throw new InputError(`${cl}.criticalDefectIds must be sorted in ASCII order`);
        }
        seenCrit.add(cid);
      }
      if (c.criticalDefectIds.length !== c.severityTotals.critical) {
        throw new InputError(`${cl}.criticalDefectIds length must match severityTotals.critical`);
      }
      validateSpecializedFocusMap(c.specializedFocus, v2RosterSlots, `${cl}.specializedFocus`);
    }
  }

  if (!Array.isArray(run.attempts) || run.attempts.length === 0) {
    throw new InputError(`${label}.attempts must be a non-empty array`);
  }
  const seenKeys = new Set();
  for (let i = 0; i < run.attempts.length; i += 1) {
    const a = run.attempts[i];
    const al = `${label}.attempts[${i}]`;
    assertPlainObject(a, al);
    assertAllowedKeys(a, ATTEMPT_KEYS, al);
    if (typeof a.key !== 'string' || !ASCII_ID_RE.test(a.key)) {
      throw new InputError(`${al}.key is invalid`);
    }
    if (seenKeys.has(a.key)) {
      throw new InputError(`${al}.key "${a.key}" is duplicated`);
    }
    seenKeys.add(a.key);
    assertNonNegInt(a.orderIndex, `${al}.orderIndex`);
    if (!configIds.has(a.configurationId)) {
      throw new InputError(`${al}.configurationId "${String(a.configurationId)}" is unknown`);
    }
    if (typeof a.caseId !== 'string' || !ASCII_ID_RE.test(a.caseId)) {
      throw new InputError(`${al}.caseId is invalid`);
    }
    if (a.caseVersion !== 1) {
      throw new InputError(`${al}.caseVersion must be 1`);
    }
    if (typeof a.caseDigest !== 'string' || !SHA256_RE.test(a.caseDigest)) {
      throw new InputError(`${al}.caseDigest is invalid`);
    }
    if (typeof a.reviewDigest !== 'string' || !SHA256_RE.test(a.reviewDigest)) {
      throw new InputError(`${al}.reviewDigest is invalid`);
    }
    if (typeof a.repetition !== 'number' || !Number.isInteger(a.repetition) || a.repetition < 1) {
      throw new InputError(`${al}.repetition must be a positive integer`);
    }
    if (!ATTEMPT_STATES.has(a.state)) {
      throw new InputError(`${al}.state "${String(a.state)}" is invalid`);
    }
    if (a.nonce !== null && (typeof a.nonce !== 'string' || !ASCII_ID_RE.test(a.nonce))) {
      throw new InputError(`${al}.nonce must be an ASCII ID or null`);
    }
    if (a.startedAt !== null && (typeof a.startedAt !== 'string' || !ISO_UTC_RE.test(a.startedAt))) {
      throw new InputError(`${al}.startedAt must be UTC ISO-8601 or null`);
    }
    if (a.finishedAt !== null && (typeof a.finishedAt !== 'string' || !ISO_UTC_RE.test(a.finishedAt))) {
      throw new InputError(`${al}.finishedAt must be UTC ISO-8601 or null`);
    }
    validateAttemptResult(a.result, `${al}.result`);
    validateMeasurements(a.measurements, `${al}.measurements`, isV2);
    if (a.interventions !== null) {
      assertNonNegInt(a.interventions, `${al}.interventions`);
    }
    if (a.scoreDigests !== null) {
      assertPlainObject(a.scoreDigests, `${al}.scoreDigests`);
      assertAllowedKeys(a.scoreDigests, SCORE_DIGESTS_KEYS, `${al}.scoreDigests`);
      if (typeof a.scoreDigests.first !== 'string' || !SHA256_RE.test(a.scoreDigests.first)) {
        throw new InputError(`${al}.scoreDigests.first must be SHA-256 hex`);
      }
      if (typeof a.scoreDigests.second !== 'string' || !SHA256_RE.test(a.scoreDigests.second)) {
        throw new InputError(`${al}.scoreDigests.second must be SHA-256 hex`);
      }
      if (typeof a.scoreDigests.equal !== 'boolean') {
        throw new InputError(`${al}.scoreDigests.equal must be boolean`);
      }
    }
  }
}

export function validateProjectSchema(projectObj, expectedProject = null) {
  assertPlainObject(projectObj, 'project snapshot');
  if (projectObj.schemaVersion !== 1) {
    throw new IncompatibleFormatError(
      `Unsupported project schemaVersion "${String(projectObj.schemaVersion)}"`
    );
  }
  assertAllowedKeys(projectObj, PROJECT_KEYS, 'project snapshot');
  assertProjectKey(projectObj.project);
  if (expectedProject !== null && projectObj.project !== expectedProject) {
    throw new InputError(
      `Project mismatch: expected "${expectedProject}", got "${projectObj.project}"`
    );
  }
  assertNonNegInt(projectObj.revision, 'project revision');
  if (!Array.isArray(projectObj.runs)) {
    throw new InputError('project runs must be an array');
  }
  const seenRunIds = new Set();
  for (let i = 0; i < projectObj.runs.length; i += 1) {
    validateRunSchema(projectObj.runs[i], i);
    if (seenRunIds.has(projectObj.runs[i].id)) {
      throw new InputError(`Duplicate run id "${projectObj.runs[i].id}"`);
    }
    seenRunIds.add(projectObj.runs[i].id);
  }
  return projectObj;
}

function readSnapshotAtPaths(paths, project) {
  const raw = readSafeRegularFile(paths.snapshotPath, MAX_SNAPSHOT_BYTES, 'project snapshot');
  if (raw === null) {
    return {
      schemaVersion: 1,
      project,
      revision: 0,
      runs: []
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConflictError(
      `Corrupted project snapshot JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return validateProjectSchema(parsed, project);
}

export function read(project, options = {}) {
  const paths = resolveProjectPaths(project, options);
  const exists = inspectExistingDirectories(paths);
  if (!exists) {
    return {
      schemaVersion: 1,
      project,
      revision: 0,
      runs: []
    };
  }
  return readSnapshotAtPaths(paths, project);
}

export function inspectLock(project, options = {}) {
  const paths = resolveProjectPaths(project, options);
  const exists = inspectExistingDirectories(paths);
  if (!exists) {
    return null;
  }

  let guardPresent = false;
  try {
    const glst = fs.lstatSync(paths.guardPath);
    if (glst.isSymbolicLink() || !glst.isFile()) {
      throw new InputError('Project lock guard must be a regular file');
    }
    guardPresent = true;
  } catch (error) {
    if (error instanceof InputError) {
      throw error;
    }
  }

  const rawLock = readSafeRegularFile(paths.lockPath, MAX_LOCK_BYTES, 'project lock');
  if (rawLock === null) {
    if (guardPresent) {
      return {
        state: 'guard_stranded',
        lockId: null,
        ownerStatus: 'uncertain',
        recovery: buildManualRecoveryMessage(project, 'guard_stranded')
      };
    }
    return null;
  }

  let parsed;
  try {
    parsed = parseLockRecord(rawLock, 'project lock');
  } catch (error) {
    if (error instanceof IncompatibleFormatError) {
      throw error;
    }
    const kind = guardPresent ? 'guard_and_lock_unreadable' : 'lock_unreadable';
    return {
      state: guardPresent ? 'guard_stranded_and_lock_unreadable' : 'unreadable',
      lockId: null,
      ownerStatus: 'uncertain',
      recovery: buildManualRecoveryMessage(project, kind)
    };
  }
  return {
    state: guardPresent ? 'guard_stranded' : 'locked',
    lockId: parsed.lockId,
    createdAt: parsed.createdAt,
    ownerStatus: verifyOwnerExited(parsed.owner),
    ...(guardPresent ? { recovery: buildManualRecoveryMessage(project, 'guard_stranded') } : {})
  };
}

export function update(project, expectedRevision, change, options = {}) {
  assertProjectKey(project);
  assertNonNegInt(expectedRevision, 'expectedRevision');
  if (typeof change !== 'function') {
    throw new InputError('change must be a function');
  }

  const paths = resolveProjectPaths(project, options);
  // Inspect existing storage first so read-only unknown-version checks fail cleanly.
  const dirsExisted = inspectExistingDirectories(paths);
  if (dirsExisted) {
    readSnapshotAtPaths(paths, project);
  }

  const createdDirs = ensurePrivateDirectories(paths);
  let lockId;
  try {
    lockId = acquireMainLock(paths, project);
  } catch (lockError) {
    cleanupEmptyDirs(createdDirs);
    throw lockError;
  }

  let published = false;
  let tmpPath = null;
  let nextProject = null;

  try {
    const current = readSnapshotAtPaths(paths, project);
    if (current.revision !== expectedRevision) {
      throw new ConflictError(
        `Stale revision for project "${project}": expected ${expectedRevision}, found ${current.revision}`
      );
    }

    const inputClone = structuredClone(current);
    const proposed = change(inputClone);
    assertPlainObject(proposed, 'updated project');
    if (proposed.schemaVersion !== 1) {
      throw new IncompatibleFormatError(
        `Unsupported project schemaVersion "${String(proposed.schemaVersion)}"`
      );
    }
    if (proposed.project !== project) {
      throw new InputError('Cannot change project key during update');
    }
    if (
      proposed.revision !== expectedRevision &&
      proposed.revision !== expectedRevision + 1
    ) {
      throw new InputError(
        `Invalid revision transition from ${expectedRevision} to ${String(proposed.revision)}`
      );
    }

    const priorSourceById = new Map(current.runs.map((r) => [r.id, r.source]));
    nextProject = {
      schemaVersion: 1,
      project,
      revision: expectedRevision + 1,
      runs: structuredClone(proposed.runs)
    };
    validateProjectSchema(nextProject, project);

    for (const run of nextProject.runs) {
      const priorSource = priorSourceById.get(run.id);
      if (priorSource !== undefined && priorSource !== run.source) {
        throw new InputError(`Run "${run.id}" source is immutable and cannot change`);
      }
    }

    const serialized = `${JSON.stringify(nextProject, null, 2)}\n`;
    const serializedBytes = Buffer.byteLength(serialized, 'utf8');
    if (serializedBytes > MAX_SNAPSHOT_BYTES) {
      throw new InputError(
        `Project snapshot size (${serializedBytes} bytes) exceeds maximum of ${MAX_SNAPSHOT_BYTES} bytes`
      );
    }

    tmpPath = path.join(paths.projectDir, `.project.json.tmp.${crypto.randomBytes(12).toString('hex')}`);
    writeExclusiveFile(tmpPath, serialized);

    if (typeof options.beforePublish === 'function') {
      options.beforePublish({
        project,
        expectedRevision,
        nextRevision: nextProject.revision,
        lockId,
        tmpPath,
        projectDir: paths.projectDir
      });
    }

    try {
      fs.renameSync(tmpPath, paths.snapshotPath);
    } catch (error) {
      if (isWriteDeniedError(error)) {
        throw new BlockedError('blocked: storage not writable');
      }
      throw error;
    }

    published = true;
    tmpPath = null;

    // Best-effort directory fsync for crash durability.
    try {
      const dirFd = fs.openSync(paths.projectDir, fs.constants.O_RDONLY);
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is not supported on every filesystem.
    }

    return structuredClone(nextProject);
  } finally {
    if (!published && tmpPath) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort temp cleanup before publication.
      }
    }

    try {
      releaseMainLock(paths, project, lockId);
    } catch (cleanupError) {
      if (published) {
        throw new PostPublishCleanupError(
          `Revision ${nextProject.revision} published, but lock cleanup failed: ${
            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
          }`,
          structuredClone(nextProject)
        );
      }
      // If an earlier error is already propagating, do not mask it.
    }

    if (!published && createdDirs.length > 0) {
      cleanupEmptyDirs(createdDirs);
    }
  }
}

export function unlockProject(project, lockId, expectedRevision, confirm, options = {}) {
  assertProjectKey(project);
  if (typeof lockId !== 'string' || !ASCII_ID_RE.test(lockId)) {
    throw new InputError('lockId must be an ASCII ID');
  }
  assertNonNegInt(expectedRevision, 'expectedRevision');
  if (typeof confirm !== 'string' || confirm !== lockId) {
    throw new InputError('Unlock confirmation must exactly echo lockId');
  }

  const paths = resolveProjectPaths(project, options);
  const exists = inspectExistingDirectories(paths);
  if (!exists) {
    throw new ConflictError(`Project "${project}" has no storage directory or lock to clear`);
  }

  if (typeof options.beforeGuard === 'function') {
    options.beforeGuard({ project, lockId, expectedRevision });
  }

  const guardId = acquireGuard(paths, project);
  try {
    if (typeof options.afterGuard === 'function') {
      options.afterGuard({ project, lockId, expectedRevision, guardId });
    }

    const current = readSnapshotAtPaths(paths, project);
    if (current.revision !== expectedRevision) {
      throw new ConflictError(
        `Revision changed for project "${project}": expected ${expectedRevision}, found ${current.revision}`
      );
    }

    const rawLock = readSafeRegularFile(paths.lockPath, MAX_LOCK_BYTES, 'project lock');
    if (rawLock === null) {
      throw new ConflictError(`No active lock found for project "${project}"`);
    }
    let parsedLock;
    try {
      parsedLock = parseLockRecord(rawLock, 'project lock');
    } catch (error) {
      if (error instanceof IncompatibleFormatError) {
        throw error;
      }
      throw new ConflictError(buildManualRecoveryMessage(project, 'lock_unreadable'));
    }
    if (parsedLock.lockId !== lockId) {
      throw new ConflictError(
        `Lock identity mismatch: expected "${lockId}", found "${parsedLock.lockId}"`,
        parsedLock.lockId
      );
    }

    const ownerStatus = verifyOwnerExited(parsedLock.owner);
    if (ownerStatus === 'live') {
      throw new ConflictError(
        `Refusing unlock: owner process for lock "${lockId}" is still active`,
        lockId
      );
    }
    if (ownerStatus !== 'exited') {
      throw new BlockedError(
        `blocked: process identity uncertain for lock "${lockId}"; refusing recovery`,
        'PROCESS_IDENTITY_UNCERTAIN'
      );
    }

    try {
      fs.unlinkSync(paths.lockPath);
    } catch (error) {
      if (isWriteDeniedError(error)) {
        throw new BlockedError('blocked: storage not writable');
      }
      throw error;
    }

    return {
      project,
      revision: current.revision,
      clearedLockId: lockId
    };
  } finally {
    releaseGuard(paths, guardId);
  }
}

export function assertNoHoldoutDigestReuse(existingRuns, candidateRun) {
  if (candidateRun?.settings?.factor !== 'review mode') {
    return;
  }
  const retainedDigests = new Set();
  for (const prior of existingRuns ?? []) {
    for (const c of prior?.cases ?? []) {
      if (typeof c?.digest === 'string') {
        retainedDigests.add(c.digest);
      }
      if (typeof c?.reviewDigest === 'string') {
        retainedDigests.add(c.reviewDigest);
      }
    }
    for (const att of prior?.attempts ?? []) {
      if (typeof att?.caseDigest === 'string') {
        retainedDigests.add(att.caseDigest);
      }
      if (typeof att?.reviewDigest === 'string') {
        retainedDigests.add(att.reviewDigest);
      }
    }
  }

  for (const c of candidateRun?.cases ?? []) {
    if (c.split !== 'holdout') {
      continue;
    }
    if (retainedDigests.has(c.digest) || retainedDigests.has(c.reviewDigest)) {
      throw new ConflictError(
        `Holdout case "${c.caseId}" reuses a digest or reviewDigest already present in retained runs for this project. ${HOLDOUT_REUSE_DISCLOSURE}`
      );
    }
  }
}

export function isRunFinished(run) {
  return (
    Array.isArray(run?.attempts) &&
    run.attempts.length > 0 &&
    run.attempts.every((a) => TERMINAL_ATTEMPT_STATES.has(a.state))
  );
}

export function getRunStatus(run) {
  if (!Array.isArray(run?.attempts) || run.attempts.length === 0) {
    return 'unknown';
  }
  const counts = {
    queued: 0,
    active: 0,
    complete: 0,
    partial: 0,
    failed: 0,
    incomplete: 0
  };
  for (const a of run.attempts) {
    if (Object.hasOwn(counts, a.state)) {
      counts[a.state] += 1;
    }
  }
  if (counts.active > 0) {
    return 'active';
  }
  if (counts.queued === run.attempts.length) {
    return 'queued';
  }
  if (counts.queued > 0) {
    return 'in_progress';
  }
  if (counts.complete === run.attempts.length) {
    return 'complete';
  }
  if (counts.failed === run.attempts.length) {
    return 'failed';
  }
  if (counts.incomplete > 0) {
    return 'incomplete';
  }
  return 'partial';
}
