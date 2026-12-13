import { compareAscii } from './scoring.mjs';
import { serializeScoreJson } from './team-scoring.mjs';

function orderedResult(result) {
  return {
    schemaVersion: result.schemaVersion,
    caseId: result.caseId,
    caseVersion: result.caseVersion,
    status: result.status,
    reviewers: result.reviewers,
    team: result.team,
    uniqueByReviewer: result.uniqueByReviewer,
    duplicates: result.duplicates,
    failures: result.failures,
    pending: result.pending,
    cleanControl: result.cleanControl
  };
}

function escapeCell(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r\n|\r|\n/g, ' ');
}

function formatIds(ids) {
  if (ids === null || ids === undefined) {
    return 'N/A';
  }
  if (ids.length === 0) {
    return 'none';
  }
  return ids.map(escapeCell).join(', ');
}

function formatCount(value) {
  return value === null || value === undefined ? 'N/A' : String(value);
}

function formatRate(value) {
  return value === null || value === undefined ? 'N/A' : `${(value * 100).toFixed(2)}%`;
}

function comparePending(a, b) {
  return (
    compareAscii(a.reviewerId, b.reviewerId) ||
    compareAscii(a.findingId, b.findingId) ||
    compareAscii(a.claimId, b.claimId)
  );
}

function renderMarkdown(result) {
  const lines = [
    `# Benchmark score: ${escapeCell(result.caseId)}`,
    '',
    `- Schema version: ${result.schemaVersion}`,
    `- Case version: ${result.caseVersion}`,
    `- Status: ${result.status}`,
    `- Duplicates: ${formatCount(result.duplicates)}`,
    '',
    '## Team summary',
    '',
    '| Confirmed | Missed | False claims | TP | FP | FN | Precision | Recall | F1 | Critical recall |',
    '|---|---|---|---|---|---|---|---|---|---|'
  ];

  if (result.team === null) {
    lines.push('| N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |');
    lines.push('');
    lines.push('All expected reviewers failed. Team metrics are unavailable.');
  } else {
    lines.push(
      `| ${formatIds(result.team.confirmedIds)} | ${formatIds(result.team.missedIds)} | ${formatIds(result.team.falseClaimIds)} | ${formatCount(result.team.tp)} | ${formatCount(result.team.fp)} | ${formatCount(result.team.fn)} | ${formatRate(result.team.rates.precision)} | ${formatRate(result.team.rates.recall)} | ${formatRate(result.team.rates.f1)} | ${formatRate(result.team.rates.criticalRecall)} |`
    );
  }

  lines.push(
    '',
    '## Reviewers',
    '',
    '| Reviewer | Status | Confirmed | Missed | False claims | TP | FP | FN | Precision | Recall | F1 | Critical recall | Unique | Reason |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'
  );

  const sortedReviewers = [...result.reviewers].sort((a, b) => compareAscii(a.id, b.id));
  for (const reviewer of sortedReviewers) {
    const idCell = escapeCell(reviewer.id);
    const uniqueCell =
      result.uniqueByReviewer === null
        ? 'N/A'
        : Object.hasOwn(result.uniqueByReviewer, reviewer.id)
          ? formatIds(result.uniqueByReviewer[reviewer.id])
          : 'none';

    if (reviewer.status === 'completed') {
      const m = reviewer.metrics;
      lines.push(
        `| ${idCell} | completed | ${formatIds(m.confirmedIds)} | ${formatIds(m.missedIds)} | ${formatIds(m.falseClaimIds)} | ${formatCount(m.tp)} | ${formatCount(m.fp)} | ${formatCount(m.fn)} | ${formatRate(m.rates.precision)} | ${formatRate(m.rates.recall)} | ${formatRate(m.rates.f1)} | ${formatRate(m.rates.criticalRecall)} | ${uniqueCell} | - |`
      );
    } else if (reviewer.status === 'pending') {
      lines.push(
        `| ${idCell} | pending | ${formatIds(reviewer.confirmedIds)} | N/A | ${formatIds(reviewer.falseClaimIds)} | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | - |`
      );
    } else {
      lines.push(
        `| ${idCell} | failed | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | ${escapeCell(reviewer.reason)} |`
      );
    }
  }

  lines.push('', '## Failures', '');
  const sortedFailures = [...result.failures].sort((a, b) => compareAscii(a.id, b.id));
  if (sortedFailures.length === 0) {
    lines.push('None.');
  } else {
    lines.push('| Reviewer | Reason |', '|---|---|');
    for (const failure of sortedFailures) {
      lines.push(`| ${escapeCell(failure.id)} | ${escapeCell(failure.reason)} |`);
    }
  }

  lines.push('', '## Pending claims', '');
  const sortedPending = [...result.pending].sort(comparePending);
  if (sortedPending.length === 0) {
    lines.push('None.');
  } else {
    lines.push('| Reviewer | Finding | Claim |', '|---|---|---|');
    for (const item of sortedPending) {
      lines.push(
        `| ${escapeCell(item.reviewerId)} | ${escapeCell(item.findingId)} | ${escapeCell(item.claimId)} |`
      );
    }
  }

  lines.push('', '## Clean control', '');
  if (result.cleanControl === null) {
    lines.push('Not a clean control case (N/A).');
  } else {
    lines.push('| Flagged | Eligible | Rate |', '|---|---|---|');
    lines.push(
      `| ${result.cleanControl.flagged} | ${result.cleanControl.eligible} | ${formatRate(result.cleanControl.rate)} |`
    );
    if (result.cleanControl.eligible === 0) {
      lines.push('');
      if (result.status === 'failed') {
        lines.push('Excluded from clean-control rate because all expected reviewers failed.');
      } else if (result.status === 'partial') {
        lines.push(
          'Excluded from clean-control rate because the run is partial with no confirmed false alerts; incomplete results cannot establish a clean pass.'
        );
      } else {
        lines.push('Excluded from clean-control rate because no eligible clean cases were present.');
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

export function renderReport(result, format) {
  if (format === 'json') {
    return `${serializeScoreJson(orderedResult(result), 2)}\n`;
  }
  if (format === 'markdown') {
    return renderMarkdown(result);
  }
  throw new Error(`Unsupported report format "${String(format)}"`);
}
