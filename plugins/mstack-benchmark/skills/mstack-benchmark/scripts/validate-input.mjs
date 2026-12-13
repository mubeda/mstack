const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);
const DISPOSITIONS = new Set(['matched', 'false', 'pending']);
const REFERENCE_KEYS = new Set(['schemaVersion', 'caseId', 'caseVersion', 'defects']);
const DEFECT_KEYS = new Set(['id', 'severity', 'location', 'trigger', 'expected', 'observed']);
const SUBMISSION_KEYS = new Set([
  'schemaVersion',
  'caseId',
  'caseVersion',
  'expectedReviewers',
  'reviewers'
]);
const REVIEWER_KEYS = new Set(['id', 'status', 'findings', 'reason']);
const FINDING_KEYS = new Set(['id', 'claimId', 'disposition', 'defectId']);

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
    this.code = 'INVALID_INPUT';
  }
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

function assertId(value, label) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new InputError(`${label} must be a valid ASCII ID`);
  }
}

function assertNonBlankString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InputError(`${label} must be a nonblank string`);
  }
}

export function validateInput(reference, submission) {
  assertPlainObject(reference, 'reference');
  assertAllowedKeys(reference, REFERENCE_KEYS, 'reference');

  if (reference.schemaVersion !== 1) {
    throw new InputError(`Unsupported reference schemaVersion "${String(reference.schemaVersion)}"`);
  }
  assertId(reference.caseId, 'reference caseId');
  if (reference.caseVersion !== 1) {
    throw new InputError(`Unsupported reference caseVersion "${String(reference.caseVersion)}"`);
  }
  if (!Array.isArray(reference.defects)) {
    throw new InputError('reference defects must be an array');
  }

  const knownDefects = new Set();
  for (const defect of reference.defects) {
    assertPlainObject(defect, 'reference defect');
    assertAllowedKeys(defect, DEFECT_KEYS, 'reference defect');
    assertId(defect.id, 'reference defect id');
    if (knownDefects.has(defect.id)) {
      throw new InputError(`Duplicate defect ID "${defect.id}"`);
    }
    knownDefects.add(defect.id);
    if (typeof defect.severity !== 'string' || !SEVERITIES.has(defect.severity)) {
      throw new InputError(`Unsupported defect severity "${String(defect.severity)}"`);
    }
    assertNonBlankString(defect.location, `defect "${defect.id}" location`);
    assertNonBlankString(defect.trigger, `defect "${defect.id}" trigger`);
    assertNonBlankString(defect.expected, `defect "${defect.id}" expected`);
    assertNonBlankString(defect.observed, `defect "${defect.id}" observed`);
  }

  assertPlainObject(submission, 'submission');
  assertAllowedKeys(submission, SUBMISSION_KEYS, 'submission');

  if (submission.schemaVersion !== 1) {
    throw new InputError(`Unsupported submission schemaVersion "${String(submission.schemaVersion)}"`);
  }
  assertId(submission.caseId, 'submission caseId');
  if (submission.caseVersion !== 1) {
    throw new InputError(`Unsupported submission caseVersion "${String(submission.caseVersion)}"`);
  }
  if (submission.caseId !== reference.caseId) {
    throw new InputError(
      `Mismatched caseId: expected "${reference.caseId}", got "${submission.caseId}"`
    );
  }
  if (submission.caseVersion !== reference.caseVersion) {
    throw new InputError(
      `Mismatched caseVersion: expected ${reference.caseVersion}, got ${submission.caseVersion}`
    );
  }

  if (!Array.isArray(submission.expectedReviewers)) {
    throw new InputError('expectedReviewers must be an array');
  }
  if (submission.expectedReviewers.length < 1 || submission.expectedReviewers.length > 3) {
    throw new InputError('expectedReviewers must contain between 1 and 3 reviewers');
  }

  const expectedSet = new Set();
  for (const reviewerId of submission.expectedReviewers) {
    assertId(reviewerId, 'expectedReviewers entry');
    if (expectedSet.has(reviewerId)) {
      throw new InputError(`Duplicate expected reviewer "${reviewerId}"`);
    }
    expectedSet.add(reviewerId);
  }

  if (!Array.isArray(submission.reviewers)) {
    throw new InputError('reviewers must be an array');
  }

  const seenReviewers = new Set();
  const claimDispositions = new Map();
  const validatedReviewers = [];

  for (const reviewer of submission.reviewers) {
    assertPlainObject(reviewer, 'reviewer');
    assertAllowedKeys(reviewer, REVIEWER_KEYS, 'reviewer');
    assertId(reviewer.id, 'reviewer id');

    if (seenReviewers.has(reviewer.id)) {
      throw new InputError(`Duplicate reviewer "${reviewer.id}"`);
    }
    if (!expectedSet.has(reviewer.id)) {
      throw new InputError(`Unexpected reviewer "${reviewer.id}"`);
    }
    seenReviewers.add(reviewer.id);

    if (reviewer.status !== 'completed' && reviewer.status !== 'failed') {
      throw new InputError(`Unsupported reviewer status "${String(reviewer.status)}"`);
    }
    if (!Array.isArray(reviewer.findings)) {
      throw new InputError(`Reviewer "${reviewer.id}" findings must be an array`);
    }

    if (reviewer.status === 'failed') {
      assertNonBlankString(reviewer.reason, `failed reviewer "${reviewer.id}" reason`);
      if (reviewer.findings.length !== 0) {
        throw new InputError(`Failed reviewer "${reviewer.id}" must have empty findings`);
      }
      validatedReviewers.push({
        id: reviewer.id,
        status: 'failed',
        reason: reviewer.reason,
        findings: []
      });
      continue;
    }

    if (Object.hasOwn(reviewer, 'reason')) {
      throw new InputError(`Completed reviewer "${reviewer.id}" must not include reason`);
    }

    const seenFindingIds = new Set();
    const validatedFindings = [];

    for (const finding of reviewer.findings) {
      assertPlainObject(finding, 'finding');
      assertAllowedKeys(finding, FINDING_KEYS, 'finding');
      assertId(finding.id, 'finding id');
      if (seenFindingIds.has(finding.id)) {
        throw new InputError(`Duplicate finding ID "${finding.id}" in reviewer "${reviewer.id}"`);
      }
      seenFindingIds.add(finding.id);

      assertId(finding.claimId, 'finding claimId');
      if (typeof finding.disposition !== 'string' || !DISPOSITIONS.has(finding.disposition)) {
        throw new InputError(`Unsupported finding disposition "${String(finding.disposition)}"`);
      }

      let normalizedFinding;
      if (finding.disposition === 'matched') {
        assertId(finding.defectId, 'finding defectId');
        if (!knownDefects.has(finding.defectId)) {
          throw new InputError(`Unknown defect ID "${finding.defectId}"`);
        }
        normalizedFinding = {
          id: finding.id,
          claimId: finding.claimId,
          disposition: 'matched',
          defectId: finding.defectId
        };
      } else {
        if (Object.hasOwn(finding, 'defectId')) {
          throw new InputError(
            `Finding "${finding.id}" with disposition "${finding.disposition}" must omit defectId`
          );
        }
        normalizedFinding = {
          id: finding.id,
          claimId: finding.claimId,
          disposition: finding.disposition
        };
      }

      const existing = claimDispositions.get(finding.claimId);
      if (existing) {
        if (
          existing.disposition !== normalizedFinding.disposition ||
          existing.defectId !== normalizedFinding.defectId
        ) {
          throw new InputError(
            `Conflicting disposition or defectId for claimId "${finding.claimId}"`
          );
        }
      } else {
        claimDispositions.set(finding.claimId, {
          disposition: normalizedFinding.disposition,
          defectId: normalizedFinding.defectId
        });
      }

      validatedFindings.push(normalizedFinding);
    }

    validatedReviewers.push({
      id: reviewer.id,
      status: 'completed',
      findings: validatedFindings
    });
  }

  for (const reviewerId of expectedSet) {
    if (!seenReviewers.has(reviewerId)) {
      throw new InputError(`Missing reviewer result for "${reviewerId}"`);
    }
  }

  return {
    schemaVersion: submission.schemaVersion,
    caseId: submission.caseId,
    caseVersion: submission.caseVersion,
    expectedReviewers: [...submission.expectedReviewers],
    reviewers: validatedReviewers
  };
}
