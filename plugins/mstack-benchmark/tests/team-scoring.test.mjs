import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTeam, serializeScoreJson } from '../skills/mstack-benchmark/scripts/team-scoring.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
  return value;
}

const REFERENCE = deepFreeze({
  schemaVersion: 1,
  caseId: '01-boundary-conditions',
  caseVersion: 1,
  defects: [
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
  ]
});

const CLEAN_REFERENCE = deepFreeze({
  schemaVersion: 1,
  caseId: '05-clean-control',
  caseVersion: 1,
  defects: []
});

test('Team scoring and attribution', () => {
  const reviewers = deepFreeze([
    {
      id: 'A',
      status: 'completed',
      findings: [
        { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'A2', claimId: 'C2', disposition: 'matched', defectId: 'D2' }
      ]
    },
    {
      id: 'B',
      status: 'completed',
      findings: [
        { id: 'B1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
      ]
    }
  ]);

  const first = scoreTeam(REFERENCE, reviewers);
  const second = scoreTeam(REFERENCE, reviewers);
  assert.deepEqual(second, first);

  assert.equal(first.status, 'complete');
  assert.deepEqual(first.team, {
    confirmedIds: ['D1', 'D2'],
    missedIds: ['D3'],
    falseClaimIds: [],
    tp: 2,
    fp: 0,
    fn: 1,
    rates: {
      precision: 1,
      recall: 2 / 3,
      f1: 0.8,
      criticalRecall: 1
    }
  });
  assert.deepEqual(first.uniqueByReviewer, { A: ['D2'], B: [] });
  assert.equal(first.duplicates, 1);
  assert.deepEqual(first.failures, []);
  assert.deepEqual(first.pending, []);
  assert.equal(first.reviewers.length, 2);
  assert.equal(first.reviewers[0].id, 'A');
  assert.equal(first.reviewers[0].status, 'completed');
  assert.equal(first.reviewers[0].metrics.tp, 2);
  assert.equal(first.reviewers[1].id, 'B');
  assert.equal(first.reviewers[1].status, 'completed');
  assert.equal(first.reviewers[1].metrics.tp, 1);
});

test('Team scoring is order independent across three reviewers', () => {
  const a = deepFreeze({
    id: 'A',
    status: 'completed',
    findings: [
      { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
      { id: 'A2', claimId: 'C2', disposition: 'matched', defectId: 'D2' }
    ]
  });
  const b = deepFreeze({
    id: 'B',
    status: 'completed',
    findings: [
      { id: 'B1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
    ]
  });
  const c = deepFreeze({
    id: 'C',
    status: 'completed',
    findings: [
      { id: 'C1', claimId: 'C3', disposition: 'matched', defectId: 'D3' },
      { id: 'C2', claimId: 'F1', disposition: 'false' }
    ]
  });

  const permutations = [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a]
  ];

  const baseline = scoreTeam(REFERENCE, deepFreeze(permutations[0]));
  assert.equal(baseline.status, 'complete');
  assert.deepEqual(baseline.team.confirmedIds, ['D1', 'D2', 'D3']);
  assert.deepEqual(baseline.team.missedIds, []);
  assert.deepEqual(baseline.team.falseClaimIds, ['F1']);
  assert.equal(baseline.team.tp, 3);
  assert.equal(baseline.team.fp, 1);
  assert.equal(baseline.team.fn, 0);
  assert.deepEqual(baseline.uniqueByReviewer, { A: ['D2'], B: [], C: ['D3'] });
  assert.equal(baseline.duplicates, 1);

  for (const order of permutations.slice(1)) {
    assert.deepEqual(scoreTeam(REFERENCE, deepFreeze(order)), baseline);
  }
});

test('Team scoring matches both duplicate examples and excludes false claims from duplicates', () => {
  const soloRepeat = scoreTeam(REFERENCE, deepFreeze([
    {
      id: 'A',
      status: 'completed',
      findings: [
        { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'A2', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
      ]
    }
  ]));
  assert.equal(soloRepeat.status, 'complete');
  assert.equal(soloRepeat.team.tp, 1);
  assert.equal(soloRepeat.duplicates, 1);
  assert.deepEqual(soloRepeat.uniqueByReviewer, { A: ['D1'] });

  const twoReporters = scoreTeam(REFERENCE, deepFreeze([
    {
      id: 'A',
      status: 'completed',
      findings: [{ id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }]
    },
    {
      id: 'B',
      status: 'completed',
      findings: [{ id: 'B1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }]
    }
  ]));
  assert.equal(twoReporters.status, 'complete');
  assert.equal(twoReporters.team.tp, 1);
  assert.equal(twoReporters.duplicates, 1);
  assert.deepEqual(twoReporters.uniqueByReviewer, { A: [], B: [] });
});

test('Team scoring preserves equal team totals when reporters swap and deduplicates shared false claims', () => {
  const first = scoreTeam(REFERENCE, deepFreeze([
    {
      id: 'A',
      status: 'completed',
      findings: [
        { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'A2', claimId: 'C2', disposition: 'matched', defectId: 'D2' },
        { id: 'A3', claimId: 'F_SHARED', disposition: 'false' }
      ]
    },
    {
      id: 'B',
      status: 'completed',
      findings: [
        { id: 'B1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'B2', claimId: 'F_SHARED', disposition: 'false' }
      ]
    }
  ]));

  const swapped = scoreTeam(REFERENCE, deepFreeze([
    {
      id: 'A',
      status: 'completed',
      findings: [
        { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'A2', claimId: 'F_SHARED', disposition: 'false' }
      ]
    },
    {
      id: 'B',
      status: 'completed',
      findings: [
        { id: 'B1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'B2', claimId: 'C2', disposition: 'matched', defectId: 'D2' },
        { id: 'B3', claimId: 'F_SHARED', disposition: 'false' }
      ]
    }
  ]));

  assert.deepEqual(swapped.team, first.team);
  assert.equal(first.team.fp, 1);
  assert.deepEqual(first.team.falseClaimIds, ['F_SHARED']);
  assert.equal(first.duplicates, 1);
  assert.equal(swapped.duplicates, 1);
  assert.deepEqual(first.uniqueByReviewer, { A: ['D2'], B: [] });
  assert.deepEqual(swapped.uniqueByReviewer, { A: [], B: ['D2'] });
});

test('Team scoring withholds final scores for timed-out, pending-only and pending-plus-failed runs', () => {
  const timedOut = scoreTeam(REFERENCE, deepFreeze([
    {
      id: 'B',
      status: 'failed',
      reason: 'timed out',
      findings: []
    },
    {
      id: 'A',
      status: 'completed',
      findings: [
        { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'A2', claimId: 'F1', disposition: 'false' }
      ]
    }
  ]));

  assert.equal(timedOut.status, 'partial');
  assert.deepEqual(timedOut.reviewers, [
    {
      id: 'A',
      status: 'completed',
      metrics: {
        confirmedIds: ['D1'],
        missedIds: ['D2', 'D3'],
        falseClaimIds: ['F1'],
        tp: 1,
        fp: 1,
        fn: 2,
        rates: {
          precision: 0.5,
          recall: 1 / 3,
          f1: 0.4,
          criticalRecall: 1
        }
      }
    },
    {
      id: 'B',
      status: 'failed',
      reason: 'timed out'
    }
  ]);
  assert.deepEqual(timedOut.team, {
    confirmedIds: ['D1'],
    missedIds: null,
    falseClaimIds: ['F1'],
    tp: null,
    fp: null,
    fn: null,
    rates: {
      precision: null,
      recall: null,
      f1: null,
      criticalRecall: null
    }
  });
  assert.equal(timedOut.uniqueByReviewer, null);
  assert.equal(timedOut.duplicates, null);
  assert.deepEqual(timedOut.failures, [{ id: 'B', reason: 'timed out' }]);
  assert.deepEqual(timedOut.pending, []);

  const pendingSourceB = deepFreeze({
    id: 'B',
    status: 'completed',
    findings: [
      { id: 'B2', claimId: 'P1', disposition: 'pending' },
      { id: 'B1', claimId: 'C2', disposition: 'matched', defectId: 'D2' },
      { id: 'B3', claimId: 'F2', disposition: 'false' }
    ]
  });
  const pendingOnly = scoreTeam(REFERENCE, deepFreeze([
    pendingSourceB,
    {
      id: 'A',
      status: 'completed',
      findings: [{ id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }]
    }
  ]));

  assert.equal(pendingSourceB.status, 'completed');
  assert.equal(pendingOnly.status, 'partial');
  assert.equal(pendingOnly.reviewers[0].id, 'A');
  assert.equal(pendingOnly.reviewers[0].status, 'completed');
  assert.equal(pendingOnly.reviewers[0].metrics.tp, 1);
  assert.deepEqual(pendingOnly.reviewers[1], {
    id: 'B',
    status: 'pending',
    confirmedIds: ['D2'],
    falseClaimIds: ['F2']
  });
  assert.deepEqual(pendingOnly.team, {
    confirmedIds: ['D1', 'D2'],
    missedIds: null,
    falseClaimIds: ['F2'],
    tp: null,
    fp: null,
    fn: null,
    rates: {
      precision: null,
      recall: null,
      f1: null,
      criticalRecall: null
    }
  });
  assert.equal(pendingOnly.uniqueByReviewer, null);
  assert.equal(pendingOnly.duplicates, null);
  assert.deepEqual(pendingOnly.failures, []);
  assert.deepEqual(pendingOnly.pending, [
    { reviewerId: 'B', findingId: 'B2', claimId: 'P1' }
  ]);

  const pendingPlusFailed = scoreTeam(REFERENCE, deepFreeze([
    {
      id: 'C',
      status: 'failed',
      reason: 'process crashed',
      findings: []
    },
    {
      id: 'A',
      status: 'completed',
      findings: [
        { id: 'A2', claimId: 'P2', disposition: 'pending' },
        { id: 'A1', claimId: 'P1', disposition: 'pending' },
        { id: 'A3', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
      ]
    }
  ]));

  assert.equal(pendingPlusFailed.status, 'partial');
  assert.deepEqual(pendingPlusFailed.team, {
    confirmedIds: ['D1'],
    missedIds: null,
    falseClaimIds: [],
    tp: null,
    fp: null,
    fn: null,
    rates: {
      precision: null,
      recall: null,
      f1: null,
      criticalRecall: null
    }
  });
  assert.equal(pendingPlusFailed.uniqueByReviewer, null);
  assert.equal(pendingPlusFailed.duplicates, null);
  assert.deepEqual(pendingPlusFailed.failures, [{ id: 'C', reason: 'process crashed' }]);
  assert.deepEqual(pendingPlusFailed.pending, [
    { reviewerId: 'A', findingId: 'A1', claimId: 'P1' },
    { reviewerId: 'A', findingId: 'A2', claimId: 'P2' }
  ]);

  const cleanPartialWithFalseAlert = scoreTeam(CLEAN_REFERENCE, deepFreeze([
    {
      id: 'A',
      status: 'completed',
      findings: [{ id: 'A1', claimId: 'F1', disposition: 'false' }]
    },
    {
      id: 'B',
      status: 'failed',
      reason: 'timed out',
      findings: []
    }
  ]));
  assert.equal(cleanPartialWithFalseAlert.status, 'partial');
  assert.deepEqual(cleanPartialWithFalseAlert.team.falseClaimIds, ['F1']);
  assert.equal(cleanPartialWithFalseAlert.team.fp, null);
});

test('Team scoring handles all-failed and empty completed reviews', () => {
  const allFailed = scoreTeam(REFERENCE, deepFreeze([
    { id: 'B', status: 'failed', reason: 'quota exhausted', findings: [] },
    { id: 'A', status: 'failed', reason: 'timed out', findings: [] }
  ]));

  assert.deepEqual(allFailed, {
    reviewers: [
      { id: 'A', status: 'failed', reason: 'timed out' },
      { id: 'B', status: 'failed', reason: 'quota exhausted' }
    ],
    team: null,
    uniqueByReviewer: null,
    duplicates: null,
    failures: [
      { id: 'A', reason: 'timed out' },
      { id: 'B', reason: 'quota exhausted' }
    ],
    pending: [],
    status: 'failed'
  });

  const emptyCompleted = scoreTeam(REFERENCE, deepFreeze([
    { id: 'A', status: 'completed', findings: [] }
  ]));

  assert.equal(emptyCompleted.status, 'complete');
  assert.deepEqual(emptyCompleted.reviewers, [
    {
      id: 'A',
      status: 'completed',
      metrics: {
        confirmedIds: [],
        missedIds: ['D1', 'D2', 'D3'],
        falseClaimIds: [],
        tp: 0,
        fp: 0,
        fn: 3,
        rates: {
          precision: null,
          recall: 0,
          f1: 0,
          criticalRecall: 0
        }
      }
    }
  ]);
  assert.deepEqual(emptyCompleted.team, emptyCompleted.reviewers[0].metrics);
  assert.deepEqual(emptyCompleted.uniqueByReviewer, { A: [] });
  assert.equal(emptyCompleted.duplicates, 0);
  assert.deepEqual(emptyCompleted.failures, []);
  assert.deepEqual(emptyCompleted.pending, []);
});

test('Team scoring preserves __proto__ and Object.prototype keys in uniqueByReviewer across JSON round trips', () => {
  const withHit = scoreTeam(REFERENCE, deepFreeze([
    {
      id: '__proto__',
      status: 'completed',
      findings: [
        { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
      ]
    }
  ]));

  assert.equal(withHit.status, 'complete');
  assert.equal(withHit.team.tp, 1);
  assert.equal(Object.hasOwn(withHit.uniqueByReviewer, '__proto__'), true);
  assert.deepEqual(Object.keys(withHit.uniqueByReviewer), ['__proto__']);
  assert.deepEqual(withHit.uniqueByReviewer['__proto__'], ['D1']);
  assert.equal(JSON.stringify(withHit.uniqueByReviewer), '{"__proto__":["D1"]}');
  const parsedWithHit = JSON.parse(JSON.stringify(withHit.uniqueByReviewer));
  assert.equal(Object.hasOwn(parsedWithHit, '__proto__'), true);
  assert.deepEqual(parsedWithHit, withHit.uniqueByReviewer);

  const withoutHit = scoreTeam(REFERENCE, deepFreeze([
    {
      id: '__proto__',
      status: 'completed',
      findings: [
        { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
      ]
    },
    {
      id: 'constructor',
      status: 'completed',
      findings: [
        { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
        { id: 'F2', claimId: 'C2', disposition: 'matched', defectId: 'D2' }
      ]
    },
    {
      id: 'toString',
      status: 'completed',
      findings: []
    }
  ]));

  assert.equal(withoutHit.status, 'complete');
  assert.equal(Object.hasOwn(withoutHit.uniqueByReviewer, '__proto__'), true);
  assert.equal(Object.hasOwn(withoutHit.uniqueByReviewer, 'constructor'), true);
  assert.equal(Object.hasOwn(withoutHit.uniqueByReviewer, 'toString'), true);
  assert.deepEqual(Object.keys(withoutHit.uniqueByReviewer), [
    '__proto__',
    'constructor',
    'toString'
  ]);
  assert.equal(
    JSON.stringify(withoutHit.uniqueByReviewer),
    '{"__proto__":[],"constructor":["D2"],"toString":[]}'
  );
  const parsedWithoutHit = JSON.parse(JSON.stringify(withoutHit.uniqueByReviewer));
  assert.equal(Object.hasOwn(parsedWithoutHit, '__proto__'), true);
  assert.deepEqual(parsedWithoutHit, withoutHit.uniqueByReviewer);
});

test('serializeScoreJson orders digit-only reviewer IDs in ASCII order matching reviewers and preserves fixed key order', () => {
  const result = scoreTeam(REFERENCE, deepFreeze([
    {
      id: '9',
      status: 'completed',
      findings: [
        { id: 'F1', claimId: 'C2', disposition: 'matched', defectId: 'D2' }
      ]
    },
    {
      id: '10',
      status: 'completed',
      findings: [
        { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
      ]
    },
    {
      id: '__proto__',
      status: 'completed',
      findings: []
    }
  ]));

  assert.deepEqual(result.reviewers.map((reviewer) => reviewer.id), ['10', '9', '__proto__']);

  const compact = serializeScoreJson(result, 0);
  assert.ok(
    compact.includes('"uniqueByReviewer":{"10":["D1"],"9":["D2"],"__proto__":[]}'),
    `Expected ASCII order in compact uniqueByReviewer, got: ${compact}`
  );
  assert.deepEqual(JSON.parse(compact), result);

  const pretty = serializeScoreJson(result, 2);
  const expectedPrettyFragment = [
    '  "uniqueByReviewer": {',
    '    "10": [',
    '      "D1"',
    '    ],',
    '    "9": [',
    '      "D2"',
    '    ],',
    '    "__proto__": []',
    '  },'
  ].join('\n');
  assert.ok(
    pretty.includes(expectedPrettyFragment),
    `Expected ASCII order in pretty uniqueByReviewer, got:\n${pretty}`
  );
  assert.equal(pretty.includes('\r'), false);
  assert.deepEqual(JSON.parse(pretty), result);

  // Also verify Phase 2 report wrapper shape preserves fixed top-level key order and ASCII uniqueByReviewer order.
  const reportPayload = {
    schemaVersion: 1,
    caseId: REFERENCE.caseId,
    caseVersion: REFERENCE.caseVersion,
    status: result.status,
    reviewers: result.reviewers,
    team: result.team,
    uniqueByReviewer: result.uniqueByReviewer,
    duplicates: result.duplicates,
    failures: result.failures,
    pending: result.pending,
    cleanControl: null
  };
  const reportJson = serializeScoreJson(reportPayload, 2);
  assert.deepEqual(Object.keys(JSON.parse(reportJson)), [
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
  assert.ok(reportJson.includes(expectedPrettyFragment));

  // Non-digit keys match JSON.stringify byte-for-byte.
  const letterResult = scoreTeam(REFERENCE, deepFreeze([
    { id: 'B', status: 'completed', findings: [] },
    { id: 'A', status: 'completed', findings: [{ id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }] }
  ]));
  assert.equal(serializeScoreJson(letterResult, 2), JSON.stringify(letterResult, null, 2));
  assert.equal(serializeScoreJson(letterResult, 0), JSON.stringify(letterResult));

  // Partial and failed runs with null uniqueByReviewer serialize cleanly and sort failures/pending in ASCII order.
  const partialResult = scoreTeam(REFERENCE, deepFreeze([
    { id: '9', status: 'failed', reason: 'timeout', findings: [] },
    {
      id: '10',
      status: 'completed',
      findings: [
        { id: '9', claimId: '9', disposition: 'pending' },
        { id: '10', claimId: '10', disposition: 'pending' }
      ]
    },
    { id: '__proto__', status: 'failed', reason: 'crash', findings: [] }
  ]));
  assert.deepEqual(partialResult.reviewers.map((reviewer) => reviewer.id), ['10', '9', '__proto__']);
  assert.deepEqual(partialResult.failures.map((failure) => failure.id), ['9', '__proto__']);
  assert.deepEqual(partialResult.pending.map((item) => item.findingId), ['10', '9']);
  assert.equal(serializeScoreJson(partialResult, 2), JSON.stringify(partialResult, null, 2));
});
