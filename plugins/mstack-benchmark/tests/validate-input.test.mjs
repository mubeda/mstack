import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInput } from '../skills/mstack-benchmark/scripts/validate-input.mjs';

function makeReference(overrides = {}) {
  return {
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
      }
    ],
    ...overrides
  };
}

function makeSubmission(overrides = {}) {
  return {
    schemaVersion: 1,
    caseId: '01-boundary-conditions',
    caseVersion: 1,
    expectedReviewers: ['A', 'B'],
    reviewers: [
      {
        id: 'A',
        status: 'completed',
        findings: [
          { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }
        ]
      },
      {
        id: 'B',
        status: 'completed',
        findings: []
      }
    ],
    ...overrides
  };
}

function assertInvalid(reference, submission, pattern) {
  const refBefore = JSON.stringify(reference);
  const subBefore = JSON.stringify(submission);
  assert.throws(() => validateInput(reference, submission), pattern);
  assert.equal(JSON.stringify(reference), refBefore);
  assert.equal(JSON.stringify(submission), subBefore);
}

test('Validate supplied results', () => {
  const reference = makeReference();
  const submission = makeSubmission({
    expectedReviewers: ['A', 'B', 'C'],
    reviewers: [
      {
        id: 'A',
        status: 'completed',
        findings: [
          { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
          { id: 'F2', claimId: 'C_PENDING', disposition: 'pending' }
        ]
      },
      {
        id: 'B',
        status: 'failed',
        reason: 'timed out after 60s',
        findings: []
      },
      {
        id: 'C',
        status: 'completed',
        findings: []
      }
    ]
  });

  const refBefore = JSON.stringify(reference);
  const subBefore = JSON.stringify(submission);
  const validated = validateInput(reference, submission);

  assert.equal(JSON.stringify(reference), refBefore);
  assert.equal(JSON.stringify(submission), subBefore);
  assert.deepEqual(validated, submission);
  assert.notEqual(validated, submission);
  assert.deepEqual(validated.reviewers[1], {
    id: 'B',
    status: 'failed',
    reason: 'timed out after 60s',
    findings: []
  });
  assert.equal(validated.reviewers[0].status, 'completed');
  assert.equal(validated.reviewers[0].findings[1].disposition, 'pending');
  assert.deepEqual(validated.reviewers[2].findings, []);

  // Same finding ID across different reviewers and consistent repeated claimId are valid.
  const sharedClaimSubmission = makeSubmission({
    reviewers: [
      {
        id: 'A',
        status: 'completed',
        findings: [
          { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
          { id: 'F2', claimId: 'C_FALSE', disposition: 'false' }
        ]
      },
      {
        id: 'B',
        status: 'completed',
        findings: [
          { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
          { id: 'F2', claimId: 'C_FALSE', disposition: 'false' }
        ]
      }
    ]
  });
  assert.deepEqual(validateInput(reference, sharedClaimSubmission), sharedClaimSubmission);

  // Clean control reference with zero defects is valid.
  const cleanRef = makeReference({ caseId: '05-clean-control', defects: [] });
  const cleanSub = makeSubmission({
    caseId: '05-clean-control',
    expectedReviewers: ['A'],
    reviewers: [{ id: 'A', status: 'completed', findings: [] }]
  });
  assert.deepEqual(validateInput(cleanRef, cleanSub), cleanSub);

  // Digit-only and Object.prototype-named IDs are valid ASCII IDs and preserved unchanged.
  const specialRef = makeReference({
    caseId: '10',
    defects: [
      { ...reference.defects[0], id: '__proto__' },
      { ...reference.defects[1], id: '9' }
    ]
  });
  const specialSub = makeSubmission({
    caseId: '10',
    expectedReviewers: ['__proto__', '9', '10'],
    reviewers: [
      {
        id: '__proto__',
        status: 'completed',
        findings: [
          { id: '__proto__', claimId: '__proto__', disposition: 'matched', defectId: '__proto__' }
        ]
      },
      {
        id: '9',
        status: 'completed',
        findings: [
          { id: 'constructor', claimId: 'constructor', disposition: 'matched', defectId: '9' }
        ]
      },
      {
        id: '10',
        status: 'failed',
        reason: 'timed out',
        findings: []
      }
    ]
  });
  assert.deepEqual(validateInput(specialRef, specialSub), specialSub);
});

test('Validate supplied results rejects malformed shapes, unknown fields and invalid versions', () => {
  const ref = makeReference();
  const sub = makeSubmission();

  // Malformed shapes
  assertInvalid(null, sub, /reference/i);
  assertInvalid([], sub, /reference/i);
  assertInvalid(ref, null, /submission/i);
  assertInvalid(ref, [], /submission/i);
  assertInvalid(makeReference({ defects: 'none' }), sub, /defects/i);
  assertInvalid(makeReference({ defects: [null] }), sub, /defect/i);
  assertInvalid(ref, makeSubmission({ expectedReviewers: 'A' }), /expectedReviewers/i);
  assertInvalid(ref, makeSubmission({ reviewers: {} }), /reviewers/i);
  assertInvalid(ref, makeSubmission({ reviewers: ['A', 'B'] }), /reviewer/i);
  assertInvalid(
    ref,
    makeSubmission({
      reviewers: [
        { id: 'A', status: 'completed', findings: 'not-an-array' },
        { id: 'B', status: 'completed', findings: [] }
      ]
    }),
    /findings/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      reviewers: [
        { id: 'A', status: 'completed', findings: ['bad'] },
        { id: 'B', status: 'completed', findings: [] }
      ]
    }),
    /finding/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      reviewers: [
        { id: 'A', status: 'completed', findings: [] },
        { id: 'B', status: 'failed', reason: 'timeout', findings: null }
      ]
    }),
    /findings/i
  );

  // Unknown fields (including own __proto__ parsed from JSON)
  assertInvalid({ ...ref, extra: 1 }, sub, /unknown field/i);
  assertInvalid(
    ref,
    JSON.parse(JSON.stringify(sub).replace(/\}$/, ',"__proto__":1}')),
    /unknown field/i
  );
  assertInvalid(
    makeReference({ defects: [{ ...ref.defects[0], extra: true }] }),
    sub,
    /unknown field/i
  );
  assertInvalid(ref, { ...sub, extra: 1 }, /unknown field/i);
  assertInvalid(
    ref,
    makeSubmission({
      reviewers: [
        { id: 'A', status: 'completed', findings: [], extra: 1 },
        { id: 'B', status: 'completed', findings: [] }
      ]
    }),
    /unknown field/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'false', extra: 1 }]
        },
        { id: 'B', status: 'completed', findings: [] }
      ]
    }),
    /unknown field/i
  );

  // Unknown versions and mismatches
  assertInvalid(makeReference({ schemaVersion: 2 }), makeSubmission({ schemaVersion: 2 }), /schemaVersion/i);
  assertInvalid(ref, makeSubmission({ schemaVersion: 2 }), /schemaVersion/i);
  assertInvalid(ref, makeSubmission({ schemaVersion: '1' }), /schemaVersion/i);
  assertInvalid(makeReference({ caseVersion: 2 }), makeSubmission({ caseVersion: 2 }), /caseVersion/i);
  assertInvalid(ref, makeSubmission({ caseVersion: 2 }), /caseVersion/i);
  assertInvalid(ref, makeSubmission({ caseId: '02-data-consistency' }), /caseId/i);

  // Unknown severity and missing defect properties
  assertInvalid(
    makeReference({ defects: [{ ...ref.defects[0], severity: 'blocker' }] }),
    sub,
    /severity/i
  );
  assertInvalid(
    makeReference({ defects: [{ ...ref.defects[0], severity: 'CRITICAL' }] }),
    sub,
    /severity/i
  );
  assertInvalid(
    makeReference({ defects: [{ ...ref.defects[0], location: '' }] }),
    sub,
    /location/i
  );
});

test('Validate supplied results rejects invalid IDs, duplicates and reviewer roster errors', () => {
  const ref = makeReference();

  // Duplicate reference IDs
  assertInvalid(
    makeReference({
      defects: [ref.defects[0], { ...ref.defects[1], id: 'D1' }]
    }),
    makeSubmission(),
    /duplicate defect/i
  );

  // Duplicate finding IDs within one reviewer
  assertInvalid(
    ref,
    makeSubmission({
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [
            { id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
            { id: 'F1', claimId: 'C2', disposition: 'matched', defectId: 'D2' }
          ]
        },
        { id: 'B', status: 'completed', findings: [] }
      ]
    }),
    /duplicate finding/i
  );

  // Invalid IDs: pipe, space, empty
  for (const badId of ['A|B', 'A B', '']) {
    assertInvalid(
      makeReference({ caseId: badId }),
      makeSubmission({ caseId: badId }),
      /caseId/i
    );
    assertInvalid(
      makeReference({ defects: [{ ...ref.defects[0], id: badId }] }),
      makeSubmission({ reviewers: [{ id: 'A', status: 'completed', findings: [] }, { id: 'B', status: 'completed', findings: [] }] }),
      /defect.*id/i
    );
    assertInvalid(
      ref,
      makeSubmission({
        expectedReviewers: [badId],
        reviewers: [{ id: badId, status: 'completed', findings: [] }]
      }),
      /reviewer.*id|expectedReviewers/i
    );
    assertInvalid(
      ref,
      makeSubmission({
        expectedReviewers: ['A'],
        reviewers: [
          {
            id: 'A',
            status: 'completed',
            findings: [{ id: badId, claimId: 'C1', disposition: 'false' }]
          }
        ]
      }),
      /finding.*id/i
    );
    assertInvalid(
      ref,
      makeSubmission({
        expectedReviewers: ['A'],
        reviewers: [
          {
            id: 'A',
            status: 'completed',
            findings: [{ id: 'F1', claimId: badId, disposition: 'false' }]
          }
        ]
      }),
      /claimId/i
    );
    assertInvalid(
      ref,
      makeSubmission({
        expectedReviewers: ['A'],
        reviewers: [
          {
            id: 'A',
            status: 'completed',
            findings: [{ id: 'F1', claimId: 'C1', disposition: 'matched', defectId: badId }]
          }
        ]
      }),
      /defectId/i
    );
  }

  // 0 or 4 expected reviewers, duplicate expected reviewers
  assertInvalid(ref, makeSubmission({ expectedReviewers: [], reviewers: [] }), /expectedReviewers/i);
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A', 'B', 'C', 'D'],
      reviewers: ['A', 'B', 'C', 'D'].map((id) => ({ id, status: 'completed', findings: [] }))
    }),
    /expectedReviewers/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A', 'A'],
      reviewers: [{ id: 'A', status: 'completed', findings: [] }]
    }),
    /duplicate.*expected/i
  );

  // Unexpected reviewer, duplicate reviewers, missing result entries
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        { id: 'A', status: 'completed', findings: [] },
        { id: 'B', status: 'completed', findings: [] }
      ]
    }),
    /unexpected reviewer/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A', 'B'],
      reviewers: [
        { id: 'A', status: 'completed', findings: [] },
        { id: 'A', status: 'completed', findings: [] }
      ]
    }),
    /duplicate reviewer/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A', 'B'],
      reviewers: [{ id: 'A', status: 'completed', findings: [] }]
    }),
    /missing reviewer/i
  );
});

test('Validate supplied results rejects status, finding target and claim conflict errors', () => {
  const ref = makeReference();

  // Completed with reason
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'completed', reason: 'not allowed', findings: [] }]
    }),
    /reason/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'completed', reason: undefined, findings: [] }]
    }),
    /reason/i
  );

  // Failed with blank/missing reason or with findings
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'failed', reason: '   ', findings: [] }]
    }),
    /reason/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'failed', findings: [] }]
    }),
    /reason/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'failed',
          reason: 'timeout',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'false' }]
        }
      ]
    }),
    /failed.*findings|empty/i
  );

  // Unsupported reviewer status (pending is output-only)
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'pending', findings: [] }]
    }),
    /status/i
  );

  // Unknown matched defect ID, missing defectId, defectId on false/pending, non-string disposition
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D99' }]
        }
      ]
    }),
    /unknown defect/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'matched' }]
        }
      ]
    }),
    /defectId/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'false', defectId: 'D1' }]
        }
      ]
    }),
    /defectId/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'pending', defectId: 'D1' }]
        }
      ]
    }),
    /defectId/i
  );
  assertInvalid(
    ref,
    makeSubmission({
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: false }]
        }
      ]
    }),
    /disposition/i
  );

  // Conflicting claim dispositions: pending vs matched, pending vs false, matched vs false, two matched targets
  const conflicts = [
    [
      { id: 'F1', claimId: 'C_CONFLICT', disposition: 'pending' },
      { id: 'F2', claimId: 'C_CONFLICT', disposition: 'matched', defectId: 'D1' }
    ],
    [
      { id: 'F1', claimId: 'C_CONFLICT', disposition: 'pending' },
      { id: 'F2', claimId: 'C_CONFLICT', disposition: 'false' }
    ],
    [
      { id: 'F1', claimId: 'C_CONFLICT', disposition: 'matched', defectId: 'D1' },
      { id: 'F2', claimId: 'C_CONFLICT', disposition: 'false' }
    ],
    [
      { id: 'F1', claimId: 'C_CONFLICT', disposition: 'matched', defectId: 'D1' },
      { id: 'F2', claimId: 'C_CONFLICT', disposition: 'matched', defectId: 'D2' }
    ]
  ];

  for (const [first, second] of conflicts) {
    // Conflict within one reviewer
    assertInvalid(
      ref,
      makeSubmission({
        expectedReviewers: ['A'],
        reviewers: [{ id: 'A', status: 'completed', findings: [first, second] }]
      }),
      /conflict/i
    );
    // Conflict across two reviewers
    assertInvalid(
      ref,
      makeSubmission({
        expectedReviewers: ['A', 'B'],
        reviewers: [
          { id: 'A', status: 'completed', findings: [first] },
          { id: 'B', status: 'completed', findings: [second] }
        ]
      }),
      /conflict/i
    );
  }
});
