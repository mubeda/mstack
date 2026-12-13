import test from 'node:test';
import assert from 'node:assert/strict';
import { ratios, scoreReviewer } from '../skills/mstack-benchmark/scripts/scoring.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
  return value;
}

function makeReference(defects) {
  return {
    schemaVersion: 1,
    caseId: '01-boundary-conditions',
    caseVersion: 1,
    defects
  };
}

const THREE_DEFECTS = [
  {
    id: 'D1',
    severity: 'critical',
    location: 'index.mjs:10',
    trigger: 'value above cap',
    expected: '100',
    observed: '101'
  },
  {
    id: 'D2',
    severity: 'medium',
    location: 'index.mjs:18',
    trigger: 'fractional rounding',
    expected: '3',
    observed: '2'
  },
  {
    id: 'D3',
    severity: 'low',
    location: 'index.mjs:25',
    trigger: 'empty list',
    expected: '0',
    observed: '1'
  }
];

test('Individual scoring', () => {
  const reference = deepFreeze(makeReference(THREE_DEFECTS));
  const reviewer = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [
      { id: 'R1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
      { id: 'R2', claimId: 'C2', disposition: 'matched', defectId: 'D2' },
      { id: 'R3', claimId: 'F1', disposition: 'false' }
    ]
  });

  const result = scoreReviewer(reference, reviewer);

  assert.deepEqual(result, {
    confirmedIds: ['D1', 'D2'],
    missedIds: ['D3'],
    falseClaimIds: ['F1'],
    tp: 2,
    fp: 1,
    fn: 1,
    rates: {
      precision: 2 / 3,
      recall: 2 / 3,
      f1: 2 / 3,
      criticalRecall: 1
    }
  });
  assert.deepEqual(Object.keys(result), [
    'confirmedIds',
    'missedIds',
    'falseClaimIds',
    'tp',
    'fp',
    'fn',
    'rates'
  ]);
  assert.deepEqual(Object.keys(result.rates), [
    'precision',
    'recall',
    'f1',
    'criticalRecall'
  ]);

  const reversedReference = deepFreeze(makeReference([...THREE_DEFECTS].reverse()));
  const reversedReviewer = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [...reviewer.findings].reverse()
  });
  assert.deepEqual(scoreReviewer(reversedReference, reversedReviewer), result);
});

test('Individual scoring gives no duplicate credit for repeated defect or false claim', () => {
  const reference = deepFreeze(makeReference(THREE_DEFECTS));
  const reviewer = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [
      { id: 'R1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
      { id: 'R2', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
      { id: 'R3', claimId: 'C2', disposition: 'matched', defectId: 'D2' },
      { id: 'R4', claimId: 'F1', disposition: 'false' },
      { id: 'R5', claimId: 'F1', disposition: 'false' }
    ]
  });

  const result = scoreReviewer(reference, reviewer);

  assert.deepEqual(result.confirmedIds, ['D1', 'D2']);
  assert.deepEqual(result.missedIds, ['D3']);
  assert.deepEqual(result.falseClaimIds, ['F1']);
  assert.equal(result.tp, 2);
  assert.equal(result.fp, 1);
  assert.equal(result.fn, 1);
  assert.equal(result.rates.precision, 2 / 3);
  assert.equal(result.rates.recall, 2 / 3);
  assert.equal(result.rates.f1, 2 / 3);
  assert.equal(result.rates.criticalRecall, 1);
});

test('Individual scoring handles zero denominators and clean cases', () => {
  const cleanReference = deepFreeze(makeReference([]));
  const emptyReviewer = deepFreeze({ id: 'A', status: 'completed', findings: [] });

  assert.deepEqual(scoreReviewer(cleanReference, emptyReviewer), {
    confirmedIds: [],
    missedIds: [],
    falseClaimIds: [],
    tp: 0,
    fp: 0,
    fn: 0,
    rates: {
      precision: null,
      recall: null,
      f1: null,
      criticalRecall: null
    }
  });

  const falseAlertReviewer = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [{ id: 'R1', claimId: 'F1', disposition: 'false' }]
  });
  assert.deepEqual(scoreReviewer(cleanReference, falseAlertReviewer), {
    confirmedIds: [],
    missedIds: [],
    falseClaimIds: ['F1'],
    tp: 0,
    fp: 1,
    fn: 0,
    rates: {
      precision: 0,
      recall: null,
      f1: 0,
      criticalRecall: null
    }
  });

  const reference = deepFreeze(makeReference(THREE_DEFECTS));
  const zeroFindingsReviewer = deepFreeze({ id: 'A', status: 'completed', findings: [] });
  assert.deepEqual(scoreReviewer(reference, zeroFindingsReviewer).rates, {
    precision: null,
    recall: 0,
    f1: 0,
    criticalRecall: 0
  });

  const noCriticalReference = deepFreeze(makeReference(THREE_DEFECTS.slice(1)));
  const hitOneReviewer = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [{ id: 'R1', claimId: 'C2', disposition: 'matched', defectId: 'D2' }]
  });
  assert.deepEqual(scoreReviewer(noCriticalReference, hitOneReviewer).rates, {
    precision: 1,
    recall: 0.5,
    f1: 2 / 3,
    criticalRecall: null
  });

  assert.deepEqual(ratios(0, 0, 0, 0, 0), {
    precision: null,
    recall: null,
    f1: null,
    criticalRecall: null
  });
});

test('Individual scoring sorts IDs in ASCII order', () => {
  const reference = deepFreeze(makeReference([
    { ...THREE_DEFECTS[0], id: 'd1' },
    { ...THREE_DEFECTS[1], id: 'D2' },
    { ...THREE_DEFECTS[2], id: 'D10' }
  ]));
  const reviewer = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [
      { id: 'R1', claimId: 'c2', disposition: 'false' },
      { id: 'R2', claimId: 'C10', disposition: 'false' },
      { id: 'R3', claimId: 'C2', disposition: 'false' },
      { id: 'R4', claimId: 'M1', disposition: 'matched', defectId: 'd1' },
      { id: 'R5', claimId: 'M2', disposition: 'matched', defectId: 'D10' }
    ]
  });

  const result = scoreReviewer(reference, reviewer);
  assert.deepEqual(result.confirmedIds, ['D10', 'd1']);
  assert.deepEqual(result.missedIds, ['D2']);
  assert.deepEqual(result.falseClaimIds, ['C10', 'C2', 'c2']);
});

test('Individual scoring handles digit-only and Object.prototype IDs in ASCII order', () => {
  const reference = deepFreeze(makeReference([
    { ...THREE_DEFECTS[0], id: '9' },
    { ...THREE_DEFECTS[1], id: '10' },
    { ...THREE_DEFECTS[2], id: '__proto__' }
  ]));
  const reviewer = deepFreeze({
    id: '__proto__',
    status: 'completed',
    findings: [
      { id: '9', claimId: '9', disposition: 'false' },
      { id: '10', claimId: '10', disposition: 'false' },
      { id: 'constructor', claimId: '__proto__', disposition: 'false' },
      { id: 'M1', claimId: 'M9', disposition: 'matched', defectId: '9' },
      { id: 'M2', claimId: 'M10', disposition: 'matched', defectId: '10' }
    ]
  });

  const result = scoreReviewer(reference, reviewer);
  assert.deepEqual(result.confirmedIds, ['10', '9']);
  assert.deepEqual(result.missedIds, ['__proto__']);
  assert.deepEqual(result.falseClaimIds, ['10', '9', '__proto__']);
  assert.equal(result.tp, 2);
  assert.equal(result.fp, 3);
  assert.equal(result.fn, 1);
});
