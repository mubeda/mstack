import crypto from 'node:crypto';
import { InputError } from './validate-input.mjs';
import { WORKSPACE_DISCLOSURE } from './schedule.mjs';

export function replay(run, key, caseData) {
  if (
    typeof run !== 'object' ||
    run === null ||
    Array.isArray(run) ||
    !Array.isArray(run.attempts) ||
    !Array.isArray(run.configurations)
  ) {
    throw new InputError('Invalid run object for replay');
  }
  if (run.source !== 'replay') {
    throw new InputError(`replay() requires run.source "replay", got "${String(run.source)}"`);
  }

  const attempt = run.attempts.find((a) => a.key === key);
  if (!attempt) {
    throw new InputError(`Attempt "${String(key)}" not found in run "${run.id}"`);
  }
  const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
  if (!cfg) {
    throw new InputError(`Configuration "${attempt.configurationId}" not found in run "${run.id}"`);
  }

  if (
    typeof caseData !== 'object' ||
    caseData === null ||
    caseData.caseId !== attempt.caseId ||
    caseData.caseVersion !== attempt.caseVersion ||
    caseData.digest !== attempt.caseDigest ||
    caseData.reviewDigest !== attempt.reviewDigest ||
    !caseData.reference ||
    !Array.isArray(caseData.reference.defects)
  ) {
    throw new InputError('Case data does not match the frozen attempt metadata and digests');
  }

  const firstDefect = caseData.reference.defects.length > 0 ? caseData.reference.defects[0] : null;
  const expectedReviewers = cfg.roster.map((row) => row.slot);
  const reviewers = [];
  const reviewerMeasurements = [];

  for (const row of cfg.roster) {
    const hashInput = `${JSON.stringify([caseData.digest, key])}:${row.slot}`;
    const firstByte = crypto.createHash('sha256').update(hashInput).digest()[0];

    let findings = [];
    if (firstDefect !== null && firstByte % 2 === 0) {
      findings = [
        {
          id: `replay-f-${row.slot}-1`,
          claimId: `replay-c-${firstDefect.id}`,
          disposition: 'matched',
          defectId: firstDefect.id
        }
      ];
    }

    reviewers.push({
      id: row.slot,
      status: 'completed',
      findings
    });

    reviewerMeasurements.push({
      id: row.slot,
      receipt: {
        type: 'replay',
        marker: 'replay-stand-in',
        caseDigest: caseData.digest,
        key,
        slot: row.slot,
        workspaceDisclosure: WORKSPACE_DISCLOSURE
      },
      startUtc: null,
      endUtc: null,
      elapsedMs: null,
      tokens: null,
      cost: null,
      costBasis: null,
      measurementSource: 'replay',
      unavailableReasons: {
        elapsedMs: 'unavailable',
        tokens: 'unavailable',
        cost: 'unavailable'
      }
    });
  }

  return {
    key,
    source: 'replay',
    submission: {
      schemaVersion: 1,
      caseId: caseData.caseId,
      caseVersion: caseData.caseVersion,
      expectedReviewers,
      reviewers
    },
    measurements: {
      slotStartUtc: null,
      slotEndUtc: null,
      slotElapsedMs: null,
      executionLayout: run.settings.executionLayout,
      totalTokens: null,
      totalCost: null,
      costBasis: null,
      unavailableReasons: {
        slotElapsedMs: 'unavailable',
        totalTokens: 'unavailable',
        totalCost: 'unavailable'
      },
      reviewers: reviewerMeasurements
    },
    interventions: null
  };
}
