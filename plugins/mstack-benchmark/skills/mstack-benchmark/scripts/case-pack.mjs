import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError, validateInput } from './validate-input.mjs';

const SKILL_ROOT = fs.realpathSync(
  path.resolve(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))), '..')
);
export const BUILTIN_CASES_ROOT = path.join(SKILL_ROOT, 'cases');
export const BUILTIN_HISTORICAL_ROOT = path.join(SKILL_ROOT, 'historical');

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_FILE_BYTES = 1024 * 1024;
const CASE_META_KEYS = new Set(['schemaVersion', 'caseId', 'caseVersion', 'title', 'task']);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const REVIEW_SNAPSHOTS = new WeakMap();

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function computeCanonicalDigest(entries) {
  const pairs = [...entries]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([relPath, bytes]) => [relPath, sha256Hex(bytes)]);
  return sha256Hex(JSON.stringify(pairs));
}

function assertPlainObject(value, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InputError(`${label} must be an object`);
  }
}

function assertNonBlankString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InputError(`${label} must be a nonblank string`);
  }
}

function assertAsciiId(value, label) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new InputError(`${label} must be a valid ASCII ID`);
  }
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

function resolveApprovedRoot(root) {
  if (typeof root !== 'string' || root.trim().length === 0 || root.includes('\0')) {
    throw new InputError('Case root must be a nonblank path');
  }
  const absRoot = path.resolve(root);
  assertNoSymlinkAncestors(absRoot, 'Case root');

  let rootLstat;
  try {
    rootLstat = fs.lstatSync(absRoot);
  } catch (error) {
    throw new InputError(
      `Cannot inspect case root: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (rootLstat.isSymbolicLink()) {
    throw new InputError('Case root must not be a symbolic link');
  }
  if (!rootLstat.isDirectory()) {
    throw new InputError('Case root must be a directory');
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(absRoot);
  } catch (error) {
    throw new InputError(
      `Cannot resolve case root: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  assertNoSymlinkAncestors(absRoot, 'Case root');

  let realStat;
  try {
    realStat = fs.lstatSync(realRoot);
  } catch (error) {
    throw new InputError(
      `Cannot verify real case root: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (
    realStat.isSymbolicLink() ||
    !realStat.isDirectory() ||
    realStat.dev !== rootLstat.dev ||
    realStat.ino !== rootLstat.ino
  ) {
    throw new InputError('Case root identity changed during resolution');
  }

  return { path: realRoot, dev: realStat.dev, ino: realStat.ino };
}

function walkDirectory(parentDir, segment, label) {
  const nextPath = path.join(parentDir.path, segment);
  let lst;
  try {
    lst = fs.lstatSync(nextPath);
  } catch (error) {
    throw new InputError(
      `Cannot inspect ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (lst.isSymbolicLink()) {
    throw new InputError(`${label} must not be a symbolic link`);
  }
  if (!lst.isDirectory()) {
    throw new InputError(`${label} must be a directory`);
  }

  let realNext;
  try {
    realNext = fs.realpathSync(nextPath);
  } catch (error) {
    throw new InputError(
      `Cannot resolve ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (realNext !== nextPath) {
    throw new InputError(`${label} resolved outside approved root`);
  }

  return { path: realNext, dev: lst.dev, ino: lst.ino };
}

function readBoundedRegularFile(parentDir, fileName, label) {
  const filePath = path.join(parentDir.path, fileName);
  let preLst;
  try {
    preLst = fs.lstatSync(filePath);
  } catch (error) {
    throw new InputError(
      `Cannot inspect ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (preLst.isSymbolicLink()) {
    throw new InputError(`${label} must not be a symbolic link`);
  }
  if (!preLst.isFile()) {
    throw new InputError(`${label} must be a regular file`);
  }
  if (preLst.nlink > 1) {
    throw new InputError(`${label} must not be hard-linked`);
  }

  const openFlags =
    fs.constants.O_RDONLY |
    (fs.constants.O_NOFOLLOW ?? 0) |
    (fs.constants.O_NONBLOCK ?? 0);

  let fd;
  try {
    fd = fs.openSync(filePath, openFlags);
  } catch (error) {
    throw new InputError(
      `Cannot open ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  try {
    const openStat = fs.fstatSync(fd);
    if (!openStat.isFile()) {
      throw new InputError(`${label} must be a regular file`);
    }
    if (openStat.nlink > 1) {
      throw new InputError(`${label} must not be hard-linked`);
    }
    if (openStat.dev !== preLst.dev || openStat.ino !== preLst.ino) {
      throw new InputError(`${label} changed identity before read`);
    }
    if (openStat.size > MAX_FILE_BYTES) {
      throw new InputError(`${label} exceeds maximum size of ${MAX_FILE_BYTES} bytes`);
    }

    const chunks = [];
    let totalBytes = 0;
    const scratch = Buffer.allocUnsafe(65536);

    while (true) {
      const remaining = MAX_FILE_BYTES + 1 - totalBytes;
      const bytesToRead = Math.min(scratch.length, remaining);
      const bytesRead = fs.readSync(fd, scratch, 0, bytesToRead, null);
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > MAX_FILE_BYTES) {
        throw new InputError(`${label} exceeds maximum size of ${MAX_FILE_BYTES} bytes`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }

    const postStat = fs.fstatSync(fd);
    if (
      postStat.dev !== openStat.dev ||
      postStat.ino !== openStat.ino ||
      postStat.nlink > 1 ||
      postStat.size !== totalBytes ||
      postStat.mtimeMs !== openStat.mtimeMs
    ) {
      throw new InputError(`${label} changed while reading`);
    }

    let postLst;
    try {
      postLst = fs.lstatSync(filePath);
    } catch {
      throw new InputError(`${label} disappeared while reading`);
    }
    if (
      postLst.isSymbolicLink() ||
      !postLst.isFile() ||
      postLst.nlink > 1 ||
      postLst.dev !== openStat.dev ||
      postLst.ino !== openStat.ino
    ) {
      throw new InputError(`${label} changed identity while reading`);
    }

    let postParentLst;
    try {
      postParentLst = fs.lstatSync(parentDir.path);
    } catch {
      throw new InputError(`${label} parent directory disappeared while reading`);
    }
    if (
      postParentLst.isSymbolicLink() ||
      !postParentLst.isDirectory() ||
      postParentLst.dev !== parentDir.dev ||
      postParentLst.ino !== parentDir.ino
    ) {
      throw new InputError(`${label} parent directory changed while reading`);
    }

    return Buffer.concat(chunks, totalBytes);
  } finally {
    fs.closeSync(fd);
  }
}

function decodeUtf8Text(buffer, label) {
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (
      byte === 0x00 ||
      byte === 0x7f ||
      (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)
    ) {
      throw new InputError(`${label} contains binary or control bytes`);
    }
  }
  try {
    return UTF8_DECODER.decode(buffer);
  } catch {
    throw new InputError(`${label} is not valid UTF-8`);
  }
}

function parseJsonSnapshot(buffer, label) {
  const text = decodeUtf8Text(buffer, label);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InputError(
      `Malformed JSON in ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function validateCaseMetadata(caseMeta, expectedId) {
  assertPlainObject(caseMeta, 'case.json');
  for (const key of Object.keys(caseMeta)) {
    if (!CASE_META_KEYS.has(key)) {
      throw new InputError(`case.json has unknown field "${key}"`);
    }
  }
  if (caseMeta.schemaVersion !== 1) {
    throw new InputError(`Unsupported case.json schemaVersion "${String(caseMeta.schemaVersion)}"`);
  }
  assertAsciiId(caseMeta.caseId, 'case.json caseId');
  if (caseMeta.caseId !== expectedId) {
    throw new InputError(
      `Mismatched case.json caseId: expected "${expectedId}", got "${caseMeta.caseId}"`
    );
  }
  if (caseMeta.caseVersion !== 1) {
    throw new InputError(`Unsupported case.json caseVersion "${String(caseMeta.caseVersion)}"`);
  }
  assertNonBlankString(caseMeta.title, 'case.json title');
  assertNonBlankString(caseMeta.task, 'case.json task');
}

function validateCaseReference(reference, expectedId) {
  validateInput(reference, {
    schemaVersion: 1,
    caseId: reference?.caseId,
    caseVersion: 1,
    expectedReviewers: ['_'],
    reviewers: [{ id: '_', status: 'completed', findings: [] }]
  });
  if (reference.caseId !== expectedId) {
    throw new InputError(
      `Mismatched reference.json caseId: expected "${expectedId}", got "${reference.caseId}"`
    );
  }
}

function cloneReference(reference) {
  return {
    schemaVersion: reference.schemaVersion,
    caseId: reference.caseId,
    caseVersion: reference.caseVersion,
    defects: reference.defects.map((defect) => ({
      id: defect.id,
      severity: defect.severity,
      location: defect.location,
      trigger: defect.trigger,
      expected: defect.expected,
      observed: defect.observed
    }))
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function verifyDirectoryUnchanged(dirInfo, label) {
  let lst;
  try {
    lst = fs.lstatSync(dirInfo.path);
  } catch {
    throw new InputError(`${label} disappeared while reading`);
  }
  if (
    lst.isSymbolicLink() ||
    !lst.isDirectory() ||
    lst.dev !== dirInfo.dev ||
    lst.ino !== dirInfo.ino
  ) {
    throw new InputError(`${label} changed identity while reading`);
  }
}

export function loadCase(root, id) {
  assertAsciiId(id, 'case id');
  const rootDir = resolveApprovedRoot(root);
  const caseDir = walkDirectory(rootDir, id, `case directory "${id}"`);
  const beforeDir = walkDirectory(caseDir, 'before', `case "${id}" before directory`);

  const caseJsonBytes = readBoundedRegularFile(caseDir, 'case.json', `${id}/case.json`);
  const beforeBytes = readBoundedRegularFile(beforeDir, 'index.mjs', `${id}/before/index.mjs`);
  const diffBytes = readBoundedRegularFile(caseDir, 'change.diff', `${id}/change.diff`);
  const referenceBytes = readBoundedRegularFile(caseDir, 'reference.json', `${id}/reference.json`);

  verifyDirectoryUnchanged(beforeDir, `case "${id}" before directory`);
  verifyDirectoryUnchanged(caseDir, `case directory "${id}"`);
  assertNoSymlinkAncestors(rootDir.path, 'Case root');
  verifyDirectoryUnchanged(rootDir, 'case root');

  decodeUtf8Text(beforeBytes, `${id}/before/index.mjs`);
  decodeUtf8Text(diffBytes, `${id}/change.diff`);

  const caseMeta = parseJsonSnapshot(caseJsonBytes, `${id}/case.json`);
  validateCaseMetadata(caseMeta, id);

  const reference = parseJsonSnapshot(referenceBytes, `${id}/reference.json`);
  validateCaseReference(reference, id);

  const digest = computeCanonicalDigest([
    ['before/index.mjs', beforeBytes],
    ['case.json', caseJsonBytes],
    ['change.diff', diffBytes],
    ['reference.json', referenceBytes]
  ]);

  const reviewDigest = computeCanonicalDigest([
    ['before/index.mjs', beforeBytes],
    ['change.diff', diffBytes]
  ]);

  const caseRecord = deepFreeze({
    schemaVersion: caseMeta.schemaVersion,
    caseId: caseMeta.caseId,
    caseVersion: caseMeta.caseVersion,
    title: caseMeta.title,
    task: caseMeta.task,
    digest,
    reviewDigest,
    reference: cloneReference(reference)
  });

  REVIEW_SNAPSHOTS.set(caseRecord, {
    'before/index.mjs': Buffer.from(beforeBytes),
    'change.diff': Buffer.from(diffBytes)
  });

  return caseRecord;
}

export function reviewFiles(caseData) {
  const snapshot =
    caseData && typeof caseData === 'object' ? REVIEW_SNAPSHOTS.get(caseData) : undefined;
  if (!snapshot) {
    throw new InputError('reviewFiles requires a validated Case returned by loadCase');
  }
  return new Map([
    ['before/index.mjs', Buffer.from(snapshot['before/index.mjs'])],
    ['change.diff', Buffer.from(snapshot['change.diff'])]
  ]);
}
