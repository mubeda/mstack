import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  StrictJsonError,
  parseStrictJson,
  selectReadyWork,
  selectReadyWorkJson,
} from '../quality/ready-work.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(HERE, '..', 'quality', 'ready-work.mjs');

function makeTask(overrides = {}) {
  return {
    id: 'T1',
    dependsOn: [],
    repairOf: null,
    writes: ['src/t1.mjs'],
    approved: true,
    evidence: true,
    developer: 'dev-a',
    reviewer: 'rev-a',
    reservationMs: 100,
    state: 'waiting',
    ...overrides,
  };
}

function makeInput(overrides = {}) {
  return {
    version: 1,
    capacity: 2,
    budgetMs: 1000,
    spentMs: 0,
    tasks: [],
    ...overrides,
  };
}

function runCli(stdinPayload, args = []) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    input: stdinPayload,
    encoding: 'utf8',
  });
  assert.equal(res.error, undefined);
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.stdout.trim().length > 0 ? JSON.parse(res.stdout) : null,
  };
}

// --- R1-S1: Select eligible work ---

test('R1-S1: selects eligible independent tasks in critical-path descending order with explicit deferral reasons', () => {
  const input = makeInput({
    capacity: 2,
    budgetMs: 1000,
    spentMs: 0,
    tasks: [
      makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: 250 }),
      makeTask({ id: 'B', writes: ['src/b.mjs'], reservationMs: 100 }),
      makeTask({ id: 'C', dependsOn: ['B'], writes: ['src/c.mjs'], reservationMs: 300 }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.equal(out.complete, false);
  assert.deepEqual(out.selected, ['B', 'A']);
  assert.deepEqual(out.deferred, [{ id: 'C', reason: 'unmet_dependency' }]);
  assert.deepEqual(out.reasons, []);
  assert.deepEqual(out.criticalPathMs, { A: 250, B: 400, C: 300 });
  assert.equal(out.summary.occupiedLanes, 0);
  assert.equal(out.summary.selectedLanes, 2);
  assert.equal(out.summary.selectedReservedMs, 350);
  assert.equal(out.summary.committedMs, 350);
  assert.equal(out.summary.remainingBudgetMs, 650);
  assert.equal(out.summary.monetaryLimits, 'unavailable');
});

test('R1-S1: breaks equal critical-path ties by ASCII task ID ascending', () => {
  const input = makeInput({
    capacity: 3,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'task-b', writes: ['src/b.mjs'], reservationMs: 200 }),
      makeTask({ id: 'Task-Z', writes: ['src/z.mjs'], reservationMs: 200 }),
      makeTask({ id: 'task-a', writes: ['src/a.mjs'], reservationMs: 200 }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  // ASCII: 'T' (0x54) < 't' (0x74), then 'task-a' < 'task-b'
  assert.deepEqual(out.selected, ['Task-Z', 'task-a', 'task-b']);
  assert.deepEqual(out.deferred, []);
});

test('R1-S1: numeric IDs "9" and "10" keep ASCII selection order and documented JSON object key order', () => {
  const inputA = makeInput({
    capacity: 2,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: '9', writes: ['src/9.mjs'], reservationMs: 100 }),
      makeTask({ id: '10', writes: ['src/10.mjs'], reservationMs: 100 }),
    ],
  });
  const inputB = makeInput({
    capacity: 2,
    budgetMs: 1000,
    tasks: inputA.tasks.slice().reverse(),
  });

  const outA = selectReadyWork(inputA);
  const outB = selectReadyWork(inputB);
  assert.equal(outA.status, 'measured');
  assert.deepEqual(outA.selected, ['10', '9']);
  assert.deepEqual(Object.keys(outA.criticalPathMs), ['9', '10']);
  assert.equal(JSON.stringify(outA.criticalPathMs), '{"9":100,"10":100}');
  assert.equal(JSON.stringify(outA), JSON.stringify(outB));
});

test('R1-S1: enforces single permitted lane and defers remaining eligible work with capacity_exhausted', () => {
  const input = makeInput({
    capacity: 1,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: 150 }),
      makeTask({ id: 'B', writes: ['src/b.mjs'], reservationMs: 300 }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.deepEqual(out.selected, ['B']);
  assert.deepEqual(out.deferred, [{ id: 'A', reason: 'capacity_exhausted' }]);
  assert.equal(out.summary.selectedLanes, 1);
});

test('R1-S1: permits selection when spent plus active plus newly selected reservations equals budgetMs exactly', () => {
  const input = makeInput({
    capacity: 2,
    budgetMs: 500,
    spentMs: 150,
    tasks: [
      makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: 150, state: 'active' }),
      makeTask({ id: 'B', writes: ['src/b.mjs'], reservationMs: 200, state: 'waiting' }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.deepEqual(out.selected, ['B']);
  assert.deepEqual(out.deferred, []);
  assert.equal(out.summary.occupiedReservedMs, 150);
  assert.equal(out.summary.selectedReservedMs, 200);
  assert.equal(out.summary.committedMs, 500);
  assert.equal(out.summary.remainingBudgetMs, 0);
});

test('R1-S1: includes repair edges in critical path and selects repair node only when immediate prior node is rejected', () => {
  const input = makeInput({
    capacity: 2,
    budgetMs: 2000,
    spentMs: 200,
    tasks: [
      makeTask({ id: 'U', writes: ['src/u.mjs'], reservationMs: 100, state: 'accepted', evidence: true }),
      makeTask({ id: 'A', dependsOn: ['U'], writes: ['src/a.mjs'], reservationMs: 100, state: 'rejected', evidence: true }),
      makeTask({ id: 'A-r1', dependsOn: [], repairOf: 'A', writes: ['src/a.mjs'], reservationMs: 150, state: 'waiting' }),
      makeTask({ id: 'A-r2', dependsOn: [], repairOf: 'A-r1', writes: ['src/a.mjs'], reservationMs: 250, state: 'waiting' }),
      makeTask({ id: 'B', writes: ['src/b.mjs'], reservationMs: 300, state: 'waiting' }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  // A-r1 critical path = 150 + 250 = 400 > B critical path = 300
  assert.deepEqual(out.selected, ['A-r1', 'B']);
  assert.deepEqual(out.deferred, [{ id: 'A-r2', reason: 'repair_target_not_rejected' }]);
  assert.equal(out.criticalPathMs['A-r1'], 400);
  assert.equal(out.criticalPathMs.A, 500);
  assert.equal(out.criticalPathMs.U, 600);
});

test('R1-S1: repair node never bypasses its own or inherited upstream normal dependencies', () => {
  const input = makeInput({
    capacity: 2,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'U', writes: ['src/u.mjs'], reservationMs: 100, state: 'accepted', evidence: true }),
      makeTask({ id: 'V', writes: ['src/v.mjs'], reservationMs: 100, state: 'waiting' }),
      makeTask({ id: 'A', dependsOn: ['U'], writes: ['src/a.mjs'], reservationMs: 100, state: 'rejected', evidence: true }),
      makeTask({ id: 'A-r1', dependsOn: ['V'], repairOf: 'A', writes: ['src/a.mjs'], reservationMs: 150, state: 'waiting' }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.deepEqual(out.selected, ['V']);
  assert.deepEqual(out.deferred, [{ id: 'A-r1', reason: 'unmet_dependency' }]);
});

test('R1-S1: waiting work lacking approval, evidence, developer, reviewer, or independent roles defers while eligible work proceeds', () => {
  const input = makeInput({
    capacity: 4,
    budgetMs: 2000,
    tasks: [
      makeTask({ id: 'ok', writes: ['src/ok.mjs'], reservationMs: 100 }),
      makeTask({ id: 'no-approval', writes: ['src/1.mjs'], approved: false }),
      makeTask({ id: 'unknown-approval', writes: ['src/2.mjs'], approved: null }),
      makeTask({ id: 'no-evidence', writes: ['src/6.mjs'], approved: true, evidence: false }),
      makeTask({ id: 'unknown-evidence', writes: ['src/7.mjs'], approved: true, evidence: null }),
      makeTask({ id: 'no-dev', writes: ['src/3.mjs'], developer: null }),
      makeTask({ id: 'no-rev', writes: ['src/4.mjs'], reviewer: null }),
      makeTask({ id: 'self-rev', writes: ['src/5.mjs'], developer: 'AgentA', reviewer: 'agenta' }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.deepEqual(out.selected, ['ok']);
  assert.deepEqual(out.deferred, [
    { id: 'no-approval', reason: 'unapproved' },
    { id: 'no-dev', reason: 'missing_developer' },
    { id: 'no-evidence', reason: 'missing_evidence' },
    { id: 'no-rev', reason: 'missing_reviewer' },
    { id: 'self-rev', reason: 'self_review_forbidden' },
    { id: 'unknown-approval', reason: 'approval_unknown' },
    { id: 'unknown-evidence', reason: 'evidence_unknown' },
  ]);
});

test('R1-S1: completed graph (including rejected node superseded by accepted repair) returns measured and complete', () => {
  const input = makeInput({
    capacity: 2,
    budgetMs: 500,
    spentMs: 500,
    tasks: [
      makeTask({ id: 'A', writes: ['src/a.mjs'], state: 'rejected', evidence: true }),
      makeTask({ id: 'A-r1', repairOf: 'A', writes: ['src/a.mjs'], state: 'accepted', evidence: true }),
      makeTask({ id: 'B', dependsOn: ['A-r1'], writes: ['src/b.mjs'], state: 'accepted', evidence: true }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.equal(out.complete, true);
  assert.deepEqual(out.selected, []);
  assert.deepEqual(out.deferred, []);
  assert.deepEqual(out.reasons, []);
});

test('R1-S1: permutation invariance across reversed and rotated task, dependency, and write orders', () => {
  const baseTasks = [
    makeTask({ id: 'P0', writes: ['src/p0.mjs'], state: 'accepted', evidence: true, reservationMs: 50 }),
    makeTask({ id: 'P1', writes: ['src/p1.mjs'], state: 'accepted', evidence: true, reservationMs: 50 }),
    makeTask({ id: 'T-a', dependsOn: ['P0', 'P1'], writes: ['src/dir', 'src/shared/x.mjs'], reservationMs: 200 }),
    makeTask({ id: 'T-b', dependsOn: ['P1', 'P0'], writes: ['src/DIR/sub/b.mjs'], reservationMs: 150 }),
    makeTask({ id: 'T-c', dependsOn: ['P0'], writes: ['src/other/c.mjs'], reservationMs: 200 }),
    makeTask({ id: 'T-d', dependsOn: ['T-c'], writes: ['src/other/d.mjs'], reservationMs: 100 }),
    makeTask({ id: 'T-e', dependsOn: ['P0'], writes: ['src/extra/e.mjs'], reservationMs: 180, approved: null }),
    makeTask({ id: 'T-f', dependsOn: ['P0'], writes: ['src/extra/f.mjs'], reservationMs: 120 }),
  ];

  const baselineObj = selectReadyWork(makeInput({ capacity: 2, budgetMs: 1000, tasks: baseTasks }));
  assert.equal(baselineObj.status, 'measured');
  assert.deepEqual(baselineObj.selected, ['T-c', 'T-a']);
  assert.deepEqual(baselineObj.deferred, [
    { id: 'T-b', reason: 'write_path_conflict' },
    { id: 'T-d', reason: 'unmet_dependency' },
    { id: 'T-e', reason: 'approval_unknown' },
    { id: 'T-f', reason: 'capacity_exhausted' },
  ]);
  const baseline = JSON.stringify(baselineObj);

  const reversed = baseTasks
    .slice()
    .reverse()
    .map((t) => ({
      ...t,
      dependsOn: t.dependsOn.slice().reverse(),
      writes: t.writes.slice().reverse(),
    }));
  const rotated = [...baseTasks.slice(3), ...baseTasks.slice(0, 3)].map((t) => ({
    ...t,
    dependsOn: t.dependsOn.slice().reverse(),
    writes: t.writes.slice().reverse(),
  }));

  assert.equal(
    JSON.stringify(selectReadyWork(makeInput({ capacity: 2, budgetMs: 1000, tasks: reversed }))),
    baseline,
  );
  assert.equal(
    JSON.stringify(selectReadyWork(makeInput({ capacity: 2, budgetMs: 1000, tasks: rotated }))),
    baseline,
  );
});

// --- R1-S2: Withhold unsafe results & refuse invalid graphs ---

test('R1-S2: refuses invalid graphs (cycles, missing dependencies, branching repairs, duplicate IDs)', () => {
  const cases = [
    [
      'direct dependsOn cycle',
      makeInput({
        tasks: [
          makeTask({ id: 'A', dependsOn: ['B'], writes: ['src/a.mjs'] }),
          makeTask({ id: 'B', dependsOn: ['A'], writes: ['src/b.mjs'] }),
        ],
      }),
      'dependency_cycle',
    ],
    [
      'mixed dependsOn and repairOf cycle',
      makeInput({
        tasks: [
          makeTask({ id: 'A', dependsOn: ['B'], writes: ['src/a.mjs'] }),
          makeTask({ id: 'B', repairOf: 'A', writes: ['src/b.mjs'] }),
        ],
      }),
      'dependency_cycle',
    ],
    [
      'self dependency',
      makeInput({
        tasks: [makeTask({ id: 'A', dependsOn: ['A'], writes: ['src/a.mjs'] })],
      }),
      'self_dependency',
    ],
    [
      'missing dependency',
      makeInput({
        tasks: [makeTask({ id: 'A', dependsOn: ['MISSING'], writes: ['src/a.mjs'] })],
      }),
      'missing_dependency',
    ],
    [
      'missing repairOf target',
      makeInput({
        tasks: [makeTask({ id: 'A', repairOf: 'MISSING', writes: ['src/a.mjs'] })],
      }),
      'missing_repair_target',
    ],
    [
      'branching repairs on one target',
      makeInput({
        tasks: [
          makeTask({ id: 'A', writes: ['src/a.mjs'], state: 'rejected', evidence: true }),
          makeTask({ id: 'A-r1', repairOf: 'A', writes: ['src/a.mjs'] }),
          makeTask({ id: 'A-r2', repairOf: 'A', writes: ['src/a.mjs'] }),
        ],
      }),
      'branching_repair',
    ],
    [
      'repair target also listed in dependsOn',
      makeInput({
        tasks: [
          makeTask({ id: 'A', writes: ['src/a.mjs'], state: 'rejected', evidence: true }),
          makeTask({ id: 'A-r1', dependsOn: ['A'], repairOf: 'A', writes: ['src/a.mjs'] }),
        ],
      }),
      'repair_in_depends_on',
    ],
    [
      'duplicate task IDs',
      makeInput({
        tasks: [
          makeTask({ id: 'A', writes: ['src/a.mjs'] }),
          makeTask({ id: 'A', writes: ['src/b.mjs'] }),
        ],
      }),
      'duplicate_task_id',
    ],
    [
      'duplicate dependency entry',
      makeInput({
        tasks: [
          makeTask({ id: 'A', writes: ['src/a.mjs'], state: 'accepted', evidence: true }),
          makeTask({ id: 'B', dependsOn: ['A', 'A'], writes: ['src/b.mjs'] }),
        ],
      }),
      'duplicate_dependency',
    ],
  ];

  for (const [label, input, expectedReason] of cases) {
    const out = selectReadyWork(input);
    assert.equal(out.status, 'withheld', label);
    assert.deepEqual(out.selected, [], label);
    assert.ok(out.reasons.includes(expectedReason), `${label}: got ${JSON.stringify(out.reasons)}`);
  }
});

test('R1-S2: fails closed on inconsistent history with exact reason codes across all non-waiting states', () => {
  const cases = [
    [
      'accepted without approval',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'accepted', approved: false, evidence: true })] }),
      'inconsistent_approval',
    ],
    [
      'accepted without evidence',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'accepted', approved: true, evidence: false })] }),
      'inconsistent_evidence',
    ],
    [
      'accepted with unknown evidence',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'accepted', approved: true, evidence: null })] }),
      'inconsistent_evidence',
    ],
    [
      'active without evidence',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'active', approved: true, evidence: false })] }),
      'inconsistent_evidence',
    ],
    [
      'active with unknown evidence',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'active', approved: true, evidence: null })] }),
      'inconsistent_evidence',
    ],
    [
      'review without evidence',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'review', approved: true, evidence: false })] }),
      'inconsistent_evidence',
    ],
    [
      'rejected predecessor without evidence blocks unsupported repair',
      makeInput({
        tasks: [
          makeTask({ id: 'A', state: 'rejected', approved: true, evidence: false, writes: ['src/a.mjs'] }),
          makeTask({ id: 'A-r1', repairOf: 'A', state: 'waiting', approved: true, evidence: true, writes: ['src/a.mjs'] }),
        ],
      }),
      'inconsistent_evidence',
    ],
    [
      'rejected with unknown evidence',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'rejected', approved: true, evidence: null })] }),
      'inconsistent_evidence',
    ],
    [
      'accepted with self-review',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'accepted', approved: true, evidence: true, developer: 'Dev', reviewer: 'dev' })] }),
      'inconsistent_self_review',
    ],
    [
      'accepted without reviewer',
      makeInput({ tasks: [makeTask({ id: 'A', state: 'accepted', approved: true, evidence: true, reviewer: null })] }),
      'inconsistent_roles',
    ],
    [
      'accepted with unaccepted prerequisite',
      makeInput({
        tasks: [
          makeTask({ id: 'A', state: 'waiting', writes: ['src/a.mjs'] }),
          makeTask({ id: 'B', dependsOn: ['A'], state: 'accepted', evidence: true, writes: ['src/b.mjs'] }),
        ],
      }),
      'inconsistent_prerequisite_state',
    ],
    [
      'accepted repair whose prior node is not rejected',
      makeInput({
        tasks: [
          makeTask({ id: 'A', state: 'accepted', evidence: true, writes: ['src/a.mjs'] }),
          makeTask({ id: 'A-r1', repairOf: 'A', state: 'accepted', evidence: true, writes: ['src/a.mjs'] }),
        ],
      }),
      'inconsistent_repair_prerequisite',
    ],
    [
      'rejected task with unaccepted upstream dependency',
      makeInput({
        tasks: [
          makeTask({ id: 'U', state: 'waiting', writes: ['src/u.mjs'] }),
          makeTask({ id: 'A', dependsOn: ['U'], state: 'rejected', evidence: true, writes: ['src/a.mjs'] }),
        ],
      }),
      'inconsistent_prerequisite_state',
    ],
  ];

  for (const [label, input, expectedReason] of cases) {
    const out = selectReadyWork(input);
    assert.equal(out.status, 'withheld', label);
    assert.deepEqual(out.selected, [], label);
    assert.deepEqual(out.reasons, [expectedReason], label);
  }
});

test('R1-S2: review occupies lane, normalized parent/child paths, and reservation until resolved', () => {
  // Pending review occupies lane 1/2, path src/dir (case-folded), and 300ms reservation.
  const blocked = makeInput({
    capacity: 2,
    budgetMs: 500,
    spentMs: 100,
    tasks: [
      makeTask({ id: 'R', state: 'review', writes: ['Src/Dir'], reservationMs: 300 }),
      makeTask({ id: 'W-conflict', state: 'waiting', writes: ['src/dir/child.mjs'], reservationMs: 50 }),
      makeTask({ id: 'W-dep', dependsOn: ['R'], state: 'waiting', writes: ['src/dep.mjs'], reservationMs: 50 }),
      makeTask({ id: 'W-budget', state: 'waiting', writes: ['src/other.mjs'], reservationMs: 101 }),
    ],
  });

  const out = selectReadyWork(blocked);
  assert.equal(out.status, 'withheld');
  assert.deepEqual(out.selected, []);
  assert.deepEqual(out.deferred, [
    { id: 'W-budget', reason: 'budget_insufficient' },
    { id: 'W-conflict', reason: 'write_path_conflict' },
    { id: 'W-dep', reason: 'pending_review' },
  ]);
  assert.equal(out.summary.occupiedLanes, 1);
  assert.equal(out.summary.occupiedReservedMs, 300);
});

test('R1-S2: write conflict compares full path components including parent without false prefix matches', () => {
  const input = makeInput({
    capacity: 4,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'A', writes: ['src/app'], reservationMs: 400 }),
      makeTask({ id: 'B-child', writes: ['SRC/APP/index.mjs'], reservationMs: 300 }),
      makeTask({ id: 'C-sibling', writes: ['src/app2/index.mjs'], reservationMs: 200 }),
      makeTask({ id: 'D-parent', writes: ['src'], reservationMs: 100 }),
    ],
  });

  const out = selectReadyWork(input);
  assert.equal(out.status, 'measured');
  assert.deepEqual(out.selected, ['A', 'C-sibling']);
  assert.deepEqual(out.deferred, [
    { id: 'B-child', reason: 'write_path_conflict' },
    { id: 'D-parent', reason: 'write_path_conflict' },
  ]);
});

test('R1-S2: fails closed on inconsistent active/review snapshots (over capacity, overlapping paths, over budget)', () => {
  const overCap = makeInput({
    capacity: 1,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'A', state: 'active', writes: ['src/a.mjs'], reservationMs: 100 }),
      makeTask({ id: 'B', state: 'review', writes: ['src/b.mjs'], reservationMs: 100 }),
      makeTask({ id: 'C', state: 'waiting', writes: ['src/c.mjs'], reservationMs: 100 }),
    ],
  });
  const outCap = selectReadyWork(overCap);
  assert.equal(outCap.status, 'withheld');
  assert.deepEqual(outCap.selected, []);
  assert.ok(outCap.reasons.includes('active_capacity_exceeded'));

  const overlapActive = makeInput({
    capacity: 3,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'A', state: 'active', writes: ['src/pkg'], reservationMs: 100 }),
      makeTask({ id: 'B', state: 'review', writes: ['SRC/PKG/index.mjs'], reservationMs: 100 }),
      makeTask({ id: 'C', state: 'waiting', writes: ['src/c.mjs'], reservationMs: 100 }),
    ],
  });
  const outOverlap = selectReadyWork(overlapActive);
  assert.equal(outOverlap.status, 'withheld');
  assert.deepEqual(outOverlap.selected, []);
  assert.ok(outOverlap.reasons.includes('active_write_path_conflict'));

  const overBudget = makeInput({
    capacity: 3,
    budgetMs: 250,
    spentMs: 100,
    tasks: [
      makeTask({ id: 'A', state: 'active', writes: ['src/a.mjs'], reservationMs: 100 }),
      makeTask({ id: 'B', state: 'review', writes: ['src/b.mjs'], reservationMs: 100 }),
    ],
  });
  const outBudget = selectReadyWork(overBudget);
  assert.equal(outBudget.status, 'withheld');
  assert.deepEqual(outBudget.selected, []);
  assert.ok(outBudget.reasons.includes('active_reservations_exceed_budget'));

  const badActiveGate = selectReadyWork(
    makeInput({
      tasks: [makeTask({ id: 'A', state: 'active', approved: false })],
    }),
  );
  assert.equal(badActiveGate.status, 'withheld');
  assert.ok(badActiveGate.reasons.includes('inconsistent_approval'));

  const badReviewSelf = selectReadyWork(
    makeInput({
      tasks: [makeTask({ id: 'A', state: 'review', developer: 'Dev', reviewer: 'dev' })],
    }),
  );
  assert.equal(badReviewSelf.status, 'withheld');
  assert.ok(badReviewSelf.reasons.includes('inconsistent_self_review'));
});

test('R1-S2: defers repair on review/accepted target, defers normal dep on rejected target, and handles exhausted budget and empty graphs', () => {
  const repairOnReview = selectReadyWork(
    makeInput({
      capacity: 2,
      tasks: [
        makeTask({ id: 'A', state: 'review', writes: ['src/a.mjs'] }),
        makeTask({ id: 'A-r1', repairOf: 'A', state: 'waiting', writes: ['src/a.mjs'] }),
      ],
    }),
  );
  assert.equal(repairOnReview.status, 'withheld');
  assert.deepEqual(repairOnReview.deferred, [{ id: 'A-r1', reason: 'repair_target_in_review' }]);

  const repairOnAccepted = selectReadyWork(
    makeInput({
      tasks: [
        makeTask({ id: 'A', state: 'accepted', evidence: true, writes: ['src/a.mjs'] }),
        makeTask({ id: 'A-r1', repairOf: 'A', state: 'waiting', writes: ['src/a.mjs'] }),
      ],
    }),
  );
  assert.equal(repairOnAccepted.status, 'withheld');
  assert.deepEqual(repairOnAccepted.deferred, [{ id: 'A-r1', reason: 'repair_target_accepted' }]);

  const depRejected = selectReadyWork(
    makeInput({
      tasks: [
        makeTask({ id: 'A', state: 'rejected', evidence: true, writes: ['src/a.mjs'] }),
        makeTask({ id: 'B', dependsOn: ['A'], state: 'waiting', writes: ['src/b.mjs'] }),
      ],
    }),
  );
  assert.equal(depRejected.status, 'withheld');
  assert.deepEqual(depRejected.deferred, [{ id: 'B', reason: 'dependency_rejected' }]);

  // Exact-node dependency matching: depending on rejected A1 stays dependency_rejected even when repair A2 is accepted.
  const depRejectedEvenWithAcceptedRepair = selectReadyWork(
    makeInput({
      tasks: [
        makeTask({ id: 'A1', state: 'rejected', evidence: true, writes: ['src/a.mjs'] }),
        makeTask({ id: 'A2', repairOf: 'A1', state: 'accepted', evidence: true, writes: ['src/a.mjs'] }),
        makeTask({ id: 'B', dependsOn: ['A1'], state: 'waiting', writes: ['src/b.mjs'] }),
      ],
    }),
  );
  assert.equal(depRejectedEvenWithAcceptedRepair.status, 'withheld');
  assert.deepEqual(depRejectedEvenWithAcceptedRepair.selected, []);
  assert.deepEqual(depRejectedEvenWithAcceptedRepair.deferred, [{ id: 'B', reason: 'dependency_rejected' }]);

  const acceptedDepOnRejectedWithAcceptedRepair = selectReadyWork(
    makeInput({
      tasks: [
        makeTask({ id: 'A1', state: 'rejected', evidence: true, writes: ['src/a.mjs'] }),
        makeTask({ id: 'A2', repairOf: 'A1', state: 'accepted', evidence: true, writes: ['src/a.mjs'] }),
        makeTask({ id: 'B', dependsOn: ['A1'], state: 'accepted', evidence: true, writes: ['src/b.mjs'] }),
      ],
    }),
  );
  assert.equal(acceptedDepOnRejectedWithAcceptedRepair.status, 'withheld');
  assert.deepEqual(acceptedDepOnRejectedWithAcceptedRepair.reasons, ['inconsistent_prerequisite_state']);

  const exhausted = selectReadyWork(
    makeInput({
      budgetMs: 200,
      spentMs: 200,
      tasks: [makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: 10 })],
    }),
  );
  assert.equal(exhausted.status, 'withheld');
  assert.deepEqual(exhausted.deferred, [{ id: 'A', reason: 'budget_insufficient' }]);

  const emptyValid = selectReadyWork(makeInput({ tasks: [] }));
  assert.equal(emptyValid.status, 'measured');
  assert.equal(emptyValid.complete, true);

  const emptyUnknownMeter = selectReadyWork(makeInput({ budgetMs: null, tasks: [] }));
  assert.equal(emptyUnknownMeter.status, 'withheld');
  assert.ok(emptyUnknownMeter.reasons.includes('budget_meter_unavailable'));
});

test('R1-S2: fails closed on unknown budget meter, unknown spent meter, overrun, and arithmetic overflow', () => {
  const unknownBudget = selectReadyWork(
    makeInput({
      budgetMs: null,
      spentMs: 0,
      tasks: [makeTask({ id: 'A', writes: ['src/a.mjs'] })],
    }),
  );
  assert.equal(unknownBudget.status, 'withheld');
  assert.deepEqual(unknownBudget.selected, []);
  assert.ok(unknownBudget.reasons.includes('budget_meter_unavailable'));

  const unknownSpent = selectReadyWork(
    makeInput({
      budgetMs: 1000,
      spentMs: null,
      tasks: [makeTask({ id: 'A', writes: ['src/a.mjs'] })],
    }),
  );
  assert.equal(unknownSpent.status, 'withheld');
  assert.deepEqual(unknownSpent.selected, []);
  assert.ok(unknownSpent.reasons.includes('spent_meter_unavailable'));

  const overrun = selectReadyWork(
    makeInput({
      budgetMs: 100,
      spentMs: 150,
      tasks: [makeTask({ id: 'A', writes: ['src/a.mjs'] })],
    }),
  );
  assert.equal(overrun.status, 'withheld');
  assert.deepEqual(overrun.selected, []);
  assert.ok(overrun.reasons.includes('budget_overrun'));

  const cpOverflow = selectReadyWork(
    makeInput({
      budgetMs: Number.MAX_SAFE_INTEGER,
      spentMs: 0,
      tasks: [
        makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: Number.MAX_SAFE_INTEGER }),
        makeTask({ id: 'B', dependsOn: ['A'], writes: ['src/b.mjs'], reservationMs: 1 }),
      ],
    }),
  );
  assert.equal(cpOverflow.status, 'withheld');
  assert.deepEqual(cpOverflow.selected, []);
  assert.ok(cpOverflow.reasons.includes('arithmetic_overflow'));

  const budgetOverflow = selectReadyWork(
    makeInput({
      budgetMs: Number.MAX_SAFE_INTEGER,
      spentMs: Number.MAX_SAFE_INTEGER,
      tasks: [makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: 10 })],
    }),
  );
  assert.equal(budgetOverflow.status, 'withheld');
  assert.deepEqual(budgetOverflow.selected, []);
  assert.ok(budgetOverflow.reasons.includes('arithmetic_overflow'));
});

test('R1-S2: unresolved rejected task with no waiting repair is withheld, not complete', () => {
  const out = selectReadyWork(
    makeInput({
      tasks: [makeTask({ id: 'A', state: 'rejected', evidence: true })],
    }),
  );
  assert.equal(out.status, 'withheld');
  assert.equal(out.complete, false);
  assert.deepEqual(out.selected, []);
  assert.ok(out.reasons.includes('unresolved_rejected_task'));
});

// --- Strict JSON parser & malformed schema checks ---

test('parseStrictJson rejects duplicate decoded keys, invalid UTF-8, BOM, lone surrogates, non-canonical ints, and __proto__ pollution', () => {
  assert.deepEqual(parseStrictJson('{"a":1,"b":[true,null,"ok"]}'), { a: 1, b: [true, null, 'ok'] });

  assert.throws(() => parseStrictJson('{"a":1,"a":2}'), StrictJsonError);
  assert.throws(() => parseStrictJson('{"a":1,"\\u0061":2}'), StrictJsonError);
  assert.throws(() => parseStrictJson(Buffer.from([0x7b, 0xff, 0x7d])), StrictJsonError);
  assert.throws(() => parseStrictJson(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')])), StrictJsonError);
  assert.throws(() => parseStrictJson('\ufeff{}'), StrictJsonError);
  assert.throws(() => parseStrictJson('{"s":"\\uD800"}'), StrictJsonError);
  assert.throws(() => parseStrictJson('{"n":9007199254740993}'), StrictJsonError);
  assert.throws(() => parseStrictJson('{"n":1.0}', { canonicalIntegers: true }), StrictJsonError);
  assert.throws(() => parseStrictJson('{"n":1e0}', { canonicalIntegers: true }), StrictJsonError);
  assert.throws(() => parseStrictJson('{"n":-0}', { canonicalIntegers: true }), StrictJsonError);
  assert.throws(() => parseStrictJson('{"a":1} trailing'), StrictJsonError);

  const protoObj = parseStrictJson('{"__proto__":{"polluted":true}}');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(protoObj, '__proto__'), true);
});

test('malformed: rejects non-strict types, numeric coercion, price fields, bad versions, and ambiguous write paths', () => {
  const malformedInputs = [
    ['null root', null],
    ['unsupported version', makeInput({ version: 2 })],
    ['string version coercion', makeInput({ version: '1' })],
    ['extra price field', { ...makeInput(), prices: { dev: 1 } }],
    ['capacity zero', makeInput({ capacity: 0 })],
    ['capacity float', makeInput({ capacity: 1.5 })],
    ['capacity string', makeInput({ capacity: '2' })],
    ['negative spentMs', makeInput({ spentMs: -1 })],
    ['negative zero budgetMs', makeInput({ budgetMs: -0 })],
    ['reservationMs zero', makeInput({ tasks: [makeTask({ reservationMs: 0 })] })],
    ['boolean coercion on approved', makeInput({ tasks: [makeTask({ approved: 1 })] })],
    ['boolean coercion on evidence', makeInput({ tasks: [makeTask({ evidence: 'true' })] })],
    ['invalid state enum', makeInput({ tasks: [makeTask({ state: 'running' })] })],
    ['extra task price field', makeInput({ tasks: [{ ...makeTask(), costUsd: 5 }] })],
    ['empty writes array', makeInput({ tasks: [makeTask({ writes: [] })] })],
  ];

  for (const [label, input] of malformedInputs) {
    const out = selectReadyWork(input);
    assert.equal(out.status, 'malformed', label);
    assert.deepEqual(out.selected, [], label);
    assert.ok(out.reasons.length > 0, label);
  }

  const emptyWritesOut = selectReadyWork(makeInput({ tasks: [makeTask({ writes: [] })] }));
  assert.equal(emptyWritesOut.status, 'malformed');
  assert.deepEqual(emptyWritesOut.reasons, ['invalid_writes']);

  const badPaths = [
    '',
    '.',
    '..',
    './src/a.mjs',
    'src/../a.mjs',
    'src/./a.mjs',
    '/abs/path.mjs',
    'src/dir/',
    'src//a.mjs',
    'src\\a.mjs',
    'C:/src/a.mjs',
    'src/*.mjs',
    'src/{a,b}.mjs',
    'src/a b.mjs',
    'src/caf\u00e9.mjs',
    'src/trailing.',
  ];
  for (const badPath of badPaths) {
    const out = selectReadyWork(makeInput({ tasks: [makeTask({ writes: [badPath] })] }));
    assert.equal(out.status, 'malformed', `path ${JSON.stringify(badPath)}`);
    assert.ok(out.reasons.includes('invalid_write_path'), `path ${JSON.stringify(badPath)}`);
  }

  const nonCanonicalJson = selectReadyWorkJson(
    '{"version":1.0,"capacity":1,"budgetMs":100,"spentMs":0,"tasks":[]}',
  );
  assert.equal(nonCanonicalJson.status, 'malformed');
});

// --- CLI contract (exit 0 / 1 / 2 and identical JSON report on stdout) ---

test('CLI: exits 0 for measured, 1 for withheld, 2 for malformed with matching JSON on stdout', () => {
  const measuredInput = makeInput({
    capacity: 2,
    budgetMs: 1000,
    tasks: [
      makeTask({ id: 'A', writes: ['src/a.mjs'], reservationMs: 100 }),
      makeTask({ id: 'B', dependsOn: ['A'], writes: ['src/b.mjs'], reservationMs: 200 }),
    ],
  });
  const r0 = runCli(JSON.stringify(measuredInput));
  assert.equal(r0.status, 0);
  assert.equal(r0.stderr, '');
  assert.deepEqual(r0.json, selectReadyWork(measuredInput));

  const withheldInput = makeInput({
    capacity: 1,
    budgetMs: null,
    tasks: [makeTask({ id: 'A', writes: ['src/a.mjs'] })],
  });
  const r1 = runCli(JSON.stringify(withheldInput));
  assert.equal(r1.status, 1);
  assert.equal(r1.stderr, '');
  assert.deepEqual(r1.json, selectReadyWork(withheldInput));

  const dupKeyPayload = '{"version":1,"\\u0076ersion":1,"capacity":1,"budgetMs":100,"spentMs":0,"tasks":[]}';
  const r2Dup = runCli(dupKeyPayload);
  assert.equal(r2Dup.status, 2);
  assert.equal(r2Dup.json.status, 'malformed');

  const r2Utf8 = runCli(Buffer.from([0x7b, 0xff, 0x7d]));
  assert.equal(r2Utf8.status, 2);
  assert.equal(r2Utf8.json.status, 'malformed');

  const r2Args = runCli(JSON.stringify(measuredInput), ['--unexpected']);
  assert.equal(r2Args.status, 2);
  assert.equal(r2Args.json.status, 'malformed');
});

test('P1 parseStrictJson counts UTF-8 bytes including quotes for multibyte string inputs', () => {
  const cases = [
    ['"\u00e9"', '\u00e9', 4],
    ['"\u20ac"', '\u20ac', 5],
    ['"\u{1f600}"', '\u{1f600}', 6],
    ['{"c":"\u20ac"}', { c: '\u20ac' }, 11],
  ];

  for (const [json, expected, utf8Bytes] of cases) {
    assert.equal(Buffer.byteLength(json, 'utf8'), utf8Bytes);
    assert.deepEqual(parseStrictJson(json, { maxBytes: utf8Bytes }), expected);
    assert.throws(() => parseStrictJson(json, { maxBytes: utf8Bytes - 1 }), StrictJsonError);
  }
});

test('P1 parseStrictJson enforces custom maxBytes on multibyte Buffer inputs', () => {
  const cases = [
    ['"\u00e9"', '\u00e9', 4],
    ['"\u20ac"', '\u20ac', 5],
    ['"\u{1f600}"', '\u{1f600}', 6],
    ['{"c":"\u20ac"}', { c: '\u20ac' }, 11],
  ];

  for (const [json, expected, utf8Bytes] of cases) {
    const buf = Buffer.from(json, 'utf8');
    assert.equal(buf.byteLength, utf8Bytes);
    assert.deepEqual(parseStrictJson(buf, { maxBytes: utf8Bytes }), expected);
    assert.throws(() => parseStrictJson(buf, { maxBytes: utf8Bytes - 1 }), StrictJsonError);
  }
});

test('P1 parseStrictJson enforces custom maxBytes on multibyte Uint8Array inputs', () => {
  const encoder = new TextEncoder();
  const cases = [
    ['"\u00e9"', '\u00e9', 4],
    ['"\u20ac"', '\u20ac', 5],
    ['"\u{1f600}"', '\u{1f600}', 6],
    ['{"c":"\u20ac"}', { c: '\u20ac' }, 11],
  ];

  for (const [json, expected, utf8Bytes] of cases) {
    const bytes = encoder.encode(json);
    assert.equal(Buffer.isBuffer(bytes), false);
    assert.equal(bytes.byteLength, utf8Bytes);
    assert.deepEqual(parseStrictJson(bytes, { maxBytes: utf8Bytes }), expected);
    assert.throws(() => parseStrictJson(bytes, { maxBytes: utf8Bytes - 1 }), StrictJsonError);

    const padded = new Uint8Array(utf8Bytes + 2);
    padded.set(bytes, 1);
    const view = padded.subarray(1, 1 + utf8Bytes);
    assert.equal(Buffer.isBuffer(view), false);
    assert.deepEqual(parseStrictJson(view, { maxBytes: utf8Bytes }), expected);
    assert.throws(() => parseStrictJson(view, { maxBytes: utf8Bytes - 1 }), StrictJsonError);
  }
});

test('P2 parseStrictJson allows two nonempty sibling objects in an array at custom maxDepth 2', () => {
  const parsed = parseStrictJson('[{"a":1,"ok":true},{"b":"two","none":null}]', { maxDepth: 2 });
  assert.deepEqual(parsed, [
    { a: 1, ok: true },
    { b: 'two', none: null },
  ]);
});

test('P2 parseStrictJson rejects a child array beyond custom maxDepth 2 with StrictJsonError', () => {
  assert.throws(() => parseStrictJson('[{"a":1},{"b":[2]}]', { maxDepth: 2 }), StrictJsonError);
  assert.throws(() => parseStrictJson('[{"a":[1]}]', { maxDepth: 2 }), StrictJsonError);
  assert.throws(() => parseStrictJson('[{"a":[]}]', { maxDepth: 2 }), StrictJsonError);
  assert.deepEqual(parseStrictJson('[{"a":1},{"b":[2]}]', { maxDepth: 3 }), [{ a: 1 }, { b: [2] }]);
});

test('S1 selects single waiting task with 256-character two-component write path', () => {
  const writePath = `${'a'.repeat(128)}/${'b'.repeat(127)}`;
  assert.equal(writePath.length, 256);

  const out = selectReadyWork(
    makeInput({
      tasks: [makeTask({ id: 'T1', writes: [writePath] })],
    }),
  );
  assert.equal(out.status, 'measured');
  assert.deepEqual(out.selected, ['T1']);
  assert.deepEqual(out.reasons, []);
});

test('S1 rejects 257-character two-component write path when each component is shorter than 256', () => {
  const writePath = `${'a'.repeat(128)}/${'b'.repeat(128)}`;
  assert.equal(writePath.length, 257);

  const out = selectReadyWork(
    makeInput({
      tasks: [makeTask({ id: 'T1', writes: [writePath] })],
    }),
  );
  assert.equal(out.status, 'malformed');
  assert.deepEqual(out.selected, []);
  assert.deepEqual(out.reasons, ['invalid_write_path']);
});

test('S2 active reservation plus spent at exact MAX_SAFE_INTEGER and full budget reports active_work_in_progress', () => {
  const out = selectReadyWork(
    makeInput({
      budgetMs: Number.MAX_SAFE_INTEGER,
      spentMs: Number.MAX_SAFE_INTEGER - 100,
      tasks: [makeTask({ id: 'A', state: 'active', writes: ['src/a.mjs'], reservationMs: 100 })],
    }),
  );
  assert.equal(out.status, 'withheld');
  assert.equal(out.complete, false);
  assert.deepEqual(out.selected, []);
  assert.deepEqual(out.deferred, []);
  assert.deepEqual(out.reasons, ['active_work_in_progress']);
  assert.equal(out.summary.committedMs, Number.MAX_SAFE_INTEGER);
  assert.equal(out.summary.remainingBudgetMs, 0);
});

test('S2 active reservation plus spent one over budget within safe range reports active_reservations_exceed_budget', () => {
  const out = selectReadyWork(
    makeInput({
      budgetMs: Number.MAX_SAFE_INTEGER - 1,
      spentMs: Number.MAX_SAFE_INTEGER - 100,
      tasks: [makeTask({ id: 'A', state: 'active', writes: ['src/a.mjs'], reservationMs: 100 })],
    }),
  );
  assert.equal(out.status, 'withheld');
  assert.equal(out.complete, false);
  assert.deepEqual(out.selected, []);
  assert.deepEqual(out.deferred, []);
  assert.deepEqual(out.reasons, ['active_reservations_exceed_budget']);
});

test('S2 active reservation plus spent one above MAX_SAFE_INTEGER reports arithmetic_overflow', () => {
  const out = selectReadyWork(
    makeInput({
      budgetMs: Number.MAX_SAFE_INTEGER,
      spentMs: Number.MAX_SAFE_INTEGER - 99,
      tasks: [makeTask({ id: 'A', state: 'active', writes: ['src/a.mjs'], reservationMs: 100 })],
    }),
  );
  assert.equal(out.status, 'withheld');
  assert.equal(out.complete, false);
  assert.deepEqual(out.selected, []);
  assert.deepEqual(out.deferred, []);
  assert.deepEqual(out.reasons, ['arithmetic_overflow']);
});
