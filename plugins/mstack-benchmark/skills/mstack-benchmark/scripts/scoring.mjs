export function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function ratios(tp, fp, fn, criticalHits, criticalTotal) {
  const precisionDenom = tp + fp;
  const recallDenom = tp + fn;
  const f1Denom = 2 * tp + fp + fn;
  return {
    precision: precisionDenom === 0 ? null : tp / precisionDenom,
    recall: recallDenom === 0 ? null : tp / recallDenom,
    f1: f1Denom === 0 ? null : (2 * tp) / f1Denom,
    criticalRecall: criticalTotal === 0 ? null : criticalHits / criticalTotal
  };
}

export function scoreReviewer(reference, reviewer) {
  if (reviewer.status !== 'completed') {
    throw new Error(`scoreReviewer requires a completed reviewer, got "${reviewer.status}"`);
  }

  const knownDefects = new Set(reference.defects.map((defect) => defect.id));
  const confirmedSet = new Set();
  const falseClaimSet = new Set();

  for (const finding of reviewer.findings) {
    if (finding.disposition === 'matched') {
      if (!knownDefects.has(finding.defectId)) {
        throw new Error(`Unknown defect ID "${finding.defectId}"`);
      }
      confirmedSet.add(finding.defectId);
    } else if (finding.disposition === 'false') {
      falseClaimSet.add(finding.claimId);
    } else {
      throw new Error(`scoreReviewer requires adjudicated findings, got "${finding.disposition}"`);
    }
  }

  const confirmedIds = [...confirmedSet].sort(compareAscii);
  const missedIds = [];
  let criticalTotal = 0;
  let criticalHits = 0;

  for (const defect of reference.defects) {
    const hit = confirmedSet.has(defect.id);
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
  const falseClaimIds = [...falseClaimSet].sort(compareAscii);

  const tp = confirmedIds.length;
  const fp = falseClaimIds.length;
  const fn = missedIds.length;

  return {
    confirmedIds,
    missedIds,
    falseClaimIds,
    tp,
    fp,
    fn,
    rates: ratios(tp, fp, fn, criticalHits, criticalTotal)
  };
}
