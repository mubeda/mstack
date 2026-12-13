import { compareAscii, ratios, scoreReviewer } from './scoring.mjs';

function comparePending(a, b) {
  return (
    compareAscii(a.reviewerId, b.reviewerId) ||
    compareAscii(a.findingId, b.findingId) ||
    compareAscii(a.claimId, b.claimId)
  );
}

function formatJsonValue(value, indent, depth, sortObjectKeys) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  const pad = indent > 0 ? ' '.repeat(indent * depth) : '';
  const childPad = indent > 0 ? ' '.repeat(indent * (depth + 1)) : '';
  const sep = indent > 0 ? ': ' : ':';

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    const items = value.map((item) => {
      const rendered =
        item === undefined ? 'null' : formatJsonValue(item, indent, depth + 1, false);
      return `${childPad}${rendered}`;
    });
    return indent > 0 ? `[\n${items.join(',\n')}\n${pad}]` : `[${items.join(',')}]`;
  }

  const keys = Object.keys(value);
  if (sortObjectKeys) {
    keys.sort(compareAscii);
  }
  const entries = [];
  for (const key of keys) {
    const entryValue = value[key];
    if (entryValue === undefined) {
      continue;
    }
    const rendered = formatJsonValue(entryValue, indent, depth + 1, key === 'uniqueByReviewer');
    entries.push(`${childPad}${JSON.stringify(key)}${sep}${rendered}`);
  }
  if (entries.length === 0) {
    return '{}';
  }
  return indent > 0 ? `{\n${entries.join(',\n')}\n${pad}}` : `{${entries.join(',')}}`;
}

export function serializeScoreJson(value, indent = 2) {
  return formatJsonValue(value, indent, 0, false);
}

export function scoreTeam(reference, reviewers) {
  const sortedReviewers = [...reviewers].sort((a, b) => compareAscii(a.id, b.id));
  const reviewerRows = [];
  const failures = [];
  const pending = [];
  const observedConfirmed = new Set();
  const observedFalse = new Set();
  const reportersByDefect = new Map();
  let matchedRowCount = 0;

  for (const reviewer of sortedReviewers) {
    if (reviewer.status === 'failed') {
      reviewerRows.push({ id: reviewer.id, status: 'failed', reason: reviewer.reason });
      failures.push({ id: reviewer.id, reason: reviewer.reason });
      continue;
    }

    if (reviewer.status !== 'completed') {
      throw new Error(`Unsupported reviewer status "${reviewer.status}"`);
    }

    const pendingFindings = reviewer.findings.filter((finding) => finding.disposition === 'pending');
    if (pendingFindings.length > 0) {
      const confirmedSet = new Set();
      const falseClaimSet = new Set();
      for (const finding of reviewer.findings) {
        if (finding.disposition === 'matched') {
          confirmedSet.add(finding.defectId);
          observedConfirmed.add(finding.defectId);
        } else if (finding.disposition === 'false') {
          falseClaimSet.add(finding.claimId);
          observedFalse.add(finding.claimId);
        } else if (finding.disposition === 'pending') {
          pending.push({
            reviewerId: reviewer.id,
            findingId: finding.id,
            claimId: finding.claimId
          });
        } else {
          throw new Error(`Unsupported finding disposition "${finding.disposition}"`);
        }
      }
      reviewerRows.push({
        id: reviewer.id,
        status: 'pending',
        confirmedIds: [...confirmedSet].sort(compareAscii),
        falseClaimIds: [...falseClaimSet].sort(compareAscii)
      });
      continue;
    }

    const metrics = scoreReviewer(reference, reviewer);
    reviewerRows.push({ id: reviewer.id, status: 'completed', metrics });

    for (const defectId of metrics.confirmedIds) {
      observedConfirmed.add(defectId);
      let reporters = reportersByDefect.get(defectId);
      if (!reporters) {
        reporters = new Set();
        reportersByDefect.set(defectId, reporters);
      }
      reporters.add(reviewer.id);
    }

    for (const claimId of metrics.falseClaimIds) {
      observedFalse.add(claimId);
    }

    for (const finding of reviewer.findings) {
      if (finding.disposition === 'matched') {
        matchedRowCount += 1;
      }
    }
  }

  pending.sort(comparePending);

  if (sortedReviewers.length > 0 && failures.length === sortedReviewers.length) {
    return {
      reviewers: reviewerRows,
      team: null,
      uniqueByReviewer: null,
      duplicates: null,
      failures,
      pending,
      status: 'failed'
    };
  }

  const confirmedIds = [...observedConfirmed].sort(compareAscii);
  const falseClaimIds = [...observedFalse].sort(compareAscii);

  if (failures.length > 0 || pending.length > 0) {
    return {
      reviewers: reviewerRows,
      team: {
        confirmedIds,
        missedIds: null,
        falseClaimIds,
        tp: null,
        fp: null,
        fn: null,
        rates: {
          precision: null,
          recall: null,
          f1: null,
          criticalRecall: null
        }
      },
      uniqueByReviewer: null,
      duplicates: null,
      failures,
      pending,
      status: 'partial'
    };
  }

  const missedIds = [];
  let criticalTotal = 0;
  let criticalHits = 0;

  for (const defect of reference.defects) {
    const hit = observedConfirmed.has(defect.id);
    if (!hit) {
      missedIds.push(defect.id);
    }
    if (defect.severity === 'critical') {
      criticalTotal += 1;
      if (hit) {
        criticalHits += 1;
      }
    }
  }

  missedIds.sort(compareAscii);

  const tp = confirmedIds.length;
  const fp = falseClaimIds.length;
  const fn = missedIds.length;

  const uniqueMap = new Map();
  for (const reviewer of sortedReviewers) {
    uniqueMap.set(reviewer.id, []);
  }
  for (const defectId of confirmedIds) {
    const reporters = reportersByDefect.get(defectId);
    if (reporters && reporters.size === 1) {
      const [soleReporter] = reporters;
      uniqueMap.get(soleReporter).push(defectId);
    }
  }
  const uniqueByReviewer = Object.fromEntries(uniqueMap);

  const duplicates = matchedRowCount - confirmedIds.length;

  return {
    reviewers: reviewerRows,
    team: {
      confirmedIds,
      missedIds,
      falseClaimIds,
      tp,
      fp,
      fn,
      rates: ratios(tp, fp, fn, criticalHits, criticalTotal)
    },
    uniqueByReviewer,
    duplicates,
    failures,
    pending,
    status: 'complete'
  };
}
