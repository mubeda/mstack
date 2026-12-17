import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { evaluateReplay, evaluateReplayJson } from '../quality/schedule-replay.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(HERE, '..', 'quality', 'schedule-replay.mjs');

const PHASE_COUNTS = Object.freeze([
  ['A', 3],
  ['B', 4],
  ['C', 2],
  ['D', 2],
  ['E', 4],
  ['F', 4],
]);

function sha256Hex(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function makeSyntheticStudy({
  capacity = 2,
  budgetMs = 500_000,
  phaseDeps = {
    A: [],
    B: [],
    C: ['A3'],
    D: ['B4'],
    E: ['C2'],
    F: ['D2'],
  },
  phaseWrites = {
    A: ['src/phase-a.mjs'],
    B: ['src/phase-b.mjs'],
    C: ['src/phase-c.mjs'],
    D: ['src/phase-d.mjs'],
    E: ['src/phase-e.mjs'],
    F: ['src/phase-f.mjs'],
  },
  durationFn = (phase, attempt) => (phase.charCodeAt(0) - 64) * 100 + attempt * 50,
  reviewFn = () => 100,
  dispatchFn = () => 10,
  reservationFn = (dev, rev, disp) => dev + rev + disp * 2 + 50,
  developerFn = (phase) => `dev-${phase.toLowerCase()}`,
  reviewerFn = () => 'rev-shared',
  mutateLedgerAttempt = null,
  mutateAssumptionsAttempt = null,
  mutateLedgerObj = null,
  mutateAssumptionsObj = null,
} = {}) {
  const ledgerAttempts = [];
  const assumptionsAttempts = [];

  for (const [phase, count] of PHASE_COUNTS) {
    for (let attempt = 1; attempt <= count; attempt += 1) {
      const id = `${phase}${attempt}`;
      const durationMs = durationFn(phase, attempt);
      const reviewMs = reviewFn(phase, attempt);
      const dispatchMs = dispatchFn(phase, attempt);
      const reservationMs = reservationFn(durationMs, reviewMs, dispatchMs, phase, attempt);

      const ledgerItem = {
        phase,
        taskIndex: 1,
        attempt,
        roster: [
          {
            vendor: 'antigravity',
            model: 'synth-dev-model',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
        ],
        durationMs,
        outcome: attempt === count ? 'passed' : 'rejected',
        cost: 'unknown',
      };
      if (mutateLedgerAttempt) mutateLedgerAttempt(ledgerItem, id);
      ledgerAttempts.push(ledgerItem);

      const assumptionsItem = {
        id,
        dependsOn: attempt === 1 ? (phaseDeps[phase] ?? []).slice() : [],
        repairOf: attempt === 1 ? null : `${phase}${attempt - 1}`,
        writes: (phaseWrites[phase] ?? [`src/${phase.toLowerCase()}.mjs`]).slice(),
        approved: true,
        evidence: true,
        developer: developerFn(phase, attempt),
        reviewer: reviewerFn(phase, attempt),
        reservationMs,
        dispatchMs,
        reviewMs,
      };
      if (mutateAssumptionsAttempt) mutateAssumptionsAttempt(assumptionsItem, id);
      assumptionsAttempts.push(assumptionsItem);
    }
  }

  const ledgerObj = {
    version: 1,
    kind: 'descriptive-attempts',
    attempts: ledgerAttempts,
  };
  if (mutateLedgerObj) mutateLedgerObj(ledgerObj);
  const ledgerJson = JSON.stringify(ledgerObj);
  const ledgerSha256 = sha256Hex(ledgerJson);

  const assumptionsObj = {
    version: 1,
    ledgerSha256,
    capacity,
    budgetMs,
    attempts: assumptionsAttempts,
  };
  if (mutateAssumptionsObj) mutateAssumptionsObj(assumptionsObj);
  const assumptionsJson = JSON.stringify(assumptionsObj);
  const assumptionsSha256 = sha256Hex(assumptionsJson);

  return {
    version: 1,
    assumptions: assumptionsJson,
    assumptionsSha256,
    ledger: ledgerJson,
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

function assertNoTimingExposure(out) {
  assert.equal(out.serial, null);
  assert.equal(out.scheduled, null);
  assert.equal(out.zero, null);
  assert.equal(out.doubled, null);
  assert.equal(out.overhead, null);
  assert.equal(out.comparison, null);
}

// --- R2-S1: Parallelizable graph, serial chain, overhead, determinism ---

test('R2-S1: parallelizable 19-attempt study produces strict simulated win, exact accounting, and preserves repair order', () => {
  const input = makeSyntheticStudy({ capacity: 2 });
  const out = evaluateReplay(input);

  assert.equal(out.status, 'measured');
  assert.equal(out.version, 1);
  assert.equal(out.assumptionsSha256, input.assumptionsSha256);
  assert.equal(out.ledgerSha256, sha256Hex(input.ledger));
  assert.equal(out.reason, null);
  assert.deepEqual(out.reasons, []);
  assert.equal(out.firstDivergentId, null);
  assert.equal(Object.hasOwn(out, 'divergentRun'), false);

  for (const runName of ['serial', 'scheduled', 'zero', 'doubled']) {
    const run = out[runName];
    assert.ok(run !== null, `${runName} should be present`);
    assert.equal(run.attempts, 19);
    assert.equal(run.retries, 13);
    assert.equal(run.events.length, 19);
    assert.equal(run.spentMs, run.dispatchMs + run.developerMs + run.reviewMs);
    assert.equal(run.capacity * run.makespanMs, run.spentMs + run.idleMs);

    const byId = new Map(run.events.map((e) => [e.id, e]));
    assert.equal(byId.size, 19);
    for (const [phase, count] of PHASE_COUNTS) {
      for (let k = 1; k <= count; k += 1) {
        const ev = byId.get(`${phase}${k}`);
        assert.ok(ev, `missing event ${phase}${k}`);
        assert.equal(ev.endMs - ev.startMs, ev.dispatchMs + ev.developerMs + ev.reviewMs);
        assert.equal(ev.chargedMs, ev.endMs - ev.startMs);
        assert.equal(ev.outcome, k === count ? 'passed' : 'rejected');
        if (k > 1) {
          const prev = byId.get(`${phase}${k - 1}`);
          assert.ok(prev.endMs <= ev.startMs, `${phase}${k} must start after ${phase}${k - 1}`);
        }
      }
    }
    assert.ok(byId.get('A3').endMs <= byId.get('C1').startMs);
    assert.ok(byId.get('B4').endMs <= byId.get('D1').startMs);
    assert.ok(byId.get('C2').endMs <= byId.get('E1').startMs);
    assert.ok(byId.get('D2').endMs <= byId.get('F1').startMs);
  }

  assert.equal(out.serial.capacity, 1);
  assert.equal(out.serial.idleMs, 0);
  assert.equal(out.scheduled.capacity, 2);
  assert.equal(out.zero.dispatchMs, 0);
  assert.equal(out.doubled.dispatchMs, out.scheduled.dispatchMs * 2);
  assert.ok(out.zero.makespanMs < out.scheduled.makespanMs);
  assert.ok(out.scheduled.makespanMs < out.doubled.makespanMs);
  assert.ok(out.scheduled.makespanMs < out.serial.makespanMs);

  // Synthetic per-lane reviewer concurrency: A1 and B1 share rev-shared and start together at t=0.
  const schedById = new Map(out.scheduled.events.map((e) => [e.id, e]));
  assert.equal(schedById.get('A1').startMs, 0);
  assert.equal(schedById.get('B1').startMs, 0);

  assert.equal(out.overhead.numeratorMs, out.scheduled.makespanMs - out.zero.makespanMs);
  assert.equal(out.overhead.denominatorMs, out.zero.makespanMs);
  assert.equal(out.overhead.exceedsFivePercent, false);
  assert.equal(out.comparison.strictWin, true);
  assert.equal(out.comparison.hold, false);
  assert.deepEqual(out.comparison.holdReasons, []);
  assert.equal(out.comparison.recommendNextTest, true);
  assert.equal(out.comparison.recommendation, 'justify_next_test');
  assert.equal(out.comparison.launchAuthorized, false);
  assert.equal(out.limitations.simulationOnly, true);
  assert.equal(out.limitations.monetaryClaims, 'unavailable');
  assert.equal(out.limitations.costData, 'unknown');
  assert.equal(out.limitations.launchAuthorized, false);
});

test('R2-S1: fully serial chain ties serial control under capacity > 1 with no recommendation', () => {
  const input = makeSyntheticStudy({
    capacity: 3,
    phaseDeps: {
      A: [],
      B: ['A3'],
      C: ['B4'],
      D: ['C2'],
      E: ['D2'],
      F: ['E4'],
    },
  });
  const out = evaluateReplay(input);

  assert.equal(out.status, 'measured');
  assert.equal(out.scheduled.makespanMs, out.serial.makespanMs);
  assert.equal(out.serial.idleMs, 0);
  assert.equal(out.scheduled.idleMs, out.scheduled.makespanMs * 2);
  assert.equal(out.comparison.strictWin, false);
  assert.equal(out.comparison.hold, false);
  assert.equal(out.comparison.recommendNextTest, false);
  assert.equal(out.comparison.recommendation, 'no_recommendation');
  assert.equal(out.comparison.launchAuthorized, false);
});

test('R2-S1: exact >5% overhead hold distinguishes exact 5% from >5%', () => {
  // With capacity 2, chains A->C->E (9 attempts) and B->D->F (10 attempts) run in parallel.
  // Uniform 900ms dev + 100ms rev = 1000ms per attempt gives a B->D->F zero-delay makespan of 10000ms.
  // Exact 5% dispatch (50ms per attempt) gives 10500ms -> 500 / 10000 = 0.05 exactly.
  const exactFive = makeSyntheticStudy({
    capacity: 2,
    phaseDeps: {
      A: [],
      B: [],
      C: ['A3'],
      D: ['B4'],
      E: ['C2'],
      F: ['D2'],
    },
    durationFn: () => 900,
    reviewFn: () => 100,
    dispatchFn: () => 50,
  });
  const outExact = evaluateReplay(exactFive);
  assert.equal(outExact.status, 'measured');
  assert.equal(outExact.zero.makespanMs, 10000);
  assert.equal(outExact.scheduled.makespanMs, 10500);
  assert.equal(outExact.overhead.fraction, 0.05);
  assert.equal(outExact.overhead.exceedsFivePercent, false);
  assert.equal(outExact.comparison.hold, false);
  assert.equal(outExact.comparison.recommendNextTest, true);

  // Just over 5%: add 1ms dispatch on B1 (on the 10-attempt B->D->F critical path) -> 10501ms.
  const overFive = makeSyntheticStudy({
    capacity: 2,
    phaseDeps: {
      A: [],
      B: [],
      C: ['A3'],
      D: ['B4'],
      E: ['C2'],
      F: ['D2'],
    },
    durationFn: () => 900,
    reviewFn: () => 100,
    dispatchFn: (phase, attempt) => (phase === 'B' && attempt === 1 ? 51 : 50),
  });
  const outOver = evaluateReplay(overFive);
  assert.equal(outOver.status, 'measured');
  assert.equal(outOver.zero.makespanMs, 10000);
  assert.equal(outOver.scheduled.makespanMs, 10501);
  assert.equal(outOver.overhead.exceedsFivePercent, true);
  assert.equal(outOver.comparison.strictWin, true);
  assert.equal(outOver.comparison.hold, true);
  assert.deepEqual(outOver.comparison.holdReasons, ['overhead_exceeds_5_percent']);
  assert.equal(outOver.comparison.recommendNextTest, false);
  assert.equal(outOver.comparison.recommendation, 'hold');
});

test('R2-S1: two full replays emit byte-identical output on API and CLI, and output is invariant across attempt permutations', () => {
  const input = makeSyntheticStudy({ capacity: 2 });
  const rawEnvelope = JSON.stringify(input);

  const run1 = evaluateReplay(input);
  const run2 = evaluateReplay(input);
  assert.equal(run1.status, 'measured');
  assert.equal(JSON.stringify(run1), JSON.stringify(run2));

  const cli1 = runCli(rawEnvelope);
  const cli2 = runCli(rawEnvelope);
  assert.equal(cli1.status, 0);
  assert.equal(cli2.status, 0);
  assert.equal(cli1.stderr, '');
  assert.equal(cli1.stdout, cli2.stdout);

  // Permute both ledger.attempts and assumptions.attempts and re-seal.
  const permuted = makeSyntheticStudy({
    capacity: 2,
    mutateLedgerObj: (obj) => {
      obj.attempts.reverse();
    },
    mutateAssumptionsObj: (obj) => {
      obj.attempts.reverse();
    },
  });
  const permOut = evaluateReplay(permuted);
  assert.equal(permOut.status, 'measured');
  assert.notEqual(permOut.assumptionsSha256, run1.assumptionsSha256);
  assert.notEqual(permOut.ledgerSha256, run1.ledgerSha256);
  const stripDigests = ({ assumptionsSha256: _a, ledgerSha256: _l, ...rest }) => rest;
  assert.equal(JSON.stringify(stripDigests(permOut)), JSON.stringify(stripDigests(run1)));
});

test('R2-S1: enforces write-path exclusivity and settles tied completions before dispatching joint dependents', () => {
  // A and B overlap on write paths so they cannot run concurrently even at capacity 2.
  const conflictStudy = makeSyntheticStudy({
    capacity: 2,
    phaseDeps: { A: [], B: [], C: ['A3'], D: ['B4'], E: ['C2'], F: ['D2'] },
    phaseWrites: {
      A: ['src/shared/file.mjs'],
      B: ['src/shared'],
      C: ['src/c.mjs'],
      D: ['src/d.mjs'],
      E: ['src/e.mjs'],
      F: ['src/f.mjs'],
    },
  });
  const conflictOut = evaluateReplay(conflictStudy);
  assert.equal(conflictOut.status, 'measured');
  const cById = new Map(conflictOut.scheduled.events.map((e) => [e.id, e]));
  for (const aId of ['A1', 'A2', 'A3']) {
    for (const bId of ['B1', 'B2', 'B3', 'B4']) {
      const aEv = cById.get(aId);
      const bEv = cById.get(bId);
      assert.ok(aEv.endMs <= bEv.startMs || bEv.endMs <= aEv.startMs, `${aId} and ${bId} must not overlap`);
    }
  }

  // Tied completions: A (3 attempts * 400ms = 1200ms) and B (4 attempts * 300ms = 1200ms) finish at exact t=1200.
  // C1 depends on BOTH A3 and B4 and should start immediately at t=1200.
  const tiedStudy = makeSyntheticStudy({
    capacity: 2,
    phaseDeps: { A: [], B: [], C: ['A3', 'B4'], D: ['A3', 'B4'], E: ['C2'], F: ['D2'] },
    durationFn: (phase) => (phase === 'A' ? 290 : phase === 'B' ? 190 : 100),
    reviewFn: () => 100,
    dispatchFn: () => 10,
  });
  const tiedOut = evaluateReplay(tiedStudy);
  assert.equal(tiedOut.status, 'measured');
  const tById = new Map(tiedOut.scheduled.events.map((e) => [e.id, e]));
  assert.equal(tById.get('A3').endMs, 1200);
  assert.equal(tById.get('B4').endMs, 1200);
  assert.equal(tById.get('C1').startMs, 1200);
  assert.equal(tById.get('D1').startMs, 1200);
});

// --- R2-S2: Withheld invalid studies & denied tasks ---

test('R2-S2: denied task (approved: false) withholds with unapproved and identifies first divergent ID', () => {
  const input = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'C1') item.approved = false;
    },
  });
  const cli = runCli(JSON.stringify(input));
  assert.equal(cli.status, 1);
  assert.equal(cli.json.status, 'withheld');
  assert.equal(cli.json.reason, 'unapproved');
  assert.equal(cli.json.firstDivergentId, 'C1');
  assert.equal(cli.json.divergentRun, 'serial');
  assertNoTimingExposure(cli.json);
});

test('R2-S2: missing entry evidence (evidence: false) withholds with missing_evidence', () => {
  const input = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'D1') item.evidence = false;
    },
  });
  const out = evaluateReplay(input);
  assert.equal(out.status, 'withheld');
  assert.equal(out.reason, 'missing_evidence');
  assert.equal(out.firstDivergentId, 'D1');
  assertNoTimingExposure(out);
});

test('R2-S2: changed ledger digest and changed assumptions digest withhold with exit 1', () => {
  const base = makeSyntheticStudy();

  const tamperedLedger = { ...base, ledger: `${base.ledger} ` };
  const cliLedger = runCli(JSON.stringify(tamperedLedger));
  assert.equal(cliLedger.status, 1);
  assert.equal(cliLedger.json.status, 'withheld');
  assert.equal(cliLedger.json.reason, 'ledger_digest_mismatch');
  assertNoTimingExposure(cliLedger.json);

  const tamperedAssumptions = { ...base, assumptions: `${base.assumptions} ` };
  const cliAssumptions = runCli(JSON.stringify(tamperedAssumptions));
  assert.equal(cliAssumptions.status, 1);
  assert.equal(cliAssumptions.json.status, 'withheld');
  assert.equal(cliAssumptions.json.reason, 'assumptions_digest_mismatch');
  assertNoTimingExposure(cliAssumptions.json);
});

test('R2-S2: missing attempt in ledger or assumptions withholds and identifies the missing attempt ID', () => {
  const missingLedger = makeSyntheticStudy({
    mutateLedgerObj: (obj) => {
      obj.attempts = obj.attempts.filter((a) => !(a.phase === 'B' && a.attempt === 2));
    },
  });
  const outL = evaluateReplay(missingLedger);
  assert.equal(outL.status, 'withheld');
  assert.equal(outL.reason, 'missing_ledger_attempt');
  assert.equal(outL.firstDivergentId, 'B2');
  assertNoTimingExposure(outL);

  const missingAssumptions = makeSyntheticStudy({
    mutateAssumptionsObj: (obj) => {
      obj.attempts = obj.attempts.filter((a) => a.id !== 'E3');
    },
  });
  const outA = evaluateReplay(missingAssumptions);
  assert.equal(outA.status, 'withheld');
  assert.equal(outA.reason, 'missing_assumptions_attempt');
  assert.equal(outA.firstDivergentId, 'E3');
  assertNoTimingExposure(outA);
});

test('R2-S2: undeclared, null, or negative dispatch cost withholds with exit 1 and first divergent ID', () => {
  const missingDispatch = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'C2') delete item.dispatchMs;
    },
  });
  const cli = runCli(JSON.stringify(missingDispatch));
  assert.equal(cli.status, 1);
  assert.equal(cli.json.status, 'withheld');
  assert.equal(cli.json.reason, 'missing_dispatch_ms');
  assert.equal(cli.json.firstDivergentId, 'C2');
  assert.equal(cli.json.divergentRun, null);
  assertNoTimingExposure(cli.json);

  const negativeDispatch = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'B1') item.dispatchMs = -5;
    },
  });
  const outNeg = evaluateReplay(negativeDispatch);
  assert.equal(outNeg.status, 'withheld');
  assert.equal(outNeg.reason, 'invalid_dispatch_ms');
  assert.equal(outNeg.firstDivergentId, 'B1');
  assertNoTimingExposure(outNeg);
});

test('R2-S2: overspent reservation and budget overrun withhold with first divergent ID', () => {
  const overspent = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'B2') item.reservationMs = 10;
    },
  });
  const cli = runCli(JSON.stringify(overspent));
  assert.equal(cli.status, 1);
  assert.equal(cli.json.status, 'withheld');
  assert.equal(cli.json.reason, 'reservation_overspent');
  assert.equal(cli.json.firstDivergentId, 'B2');
  assert.equal(cli.json.divergentRun, 'serial');
  assertNoTimingExposure(cli.json);

  // Exact 1x reservations pass serial, scheduled, and zero, then overspend only in doubled.
  const doubledOverspent = makeSyntheticStudy({
    reservationFn: (dev, rev, disp) => dev + rev + disp,
  });
  const outDoubled = evaluateReplay(doubledOverspent);
  assert.equal(outDoubled.status, 'withheld');
  assert.equal(outDoubled.reason, 'reservation_overspent');
  assert.equal(outDoubled.firstDivergentId, 'A1');
  assert.equal(outDoubled.divergentRun, 'doubled');
  assertNoTimingExposure(outDoubled);

  const budgetTooSmall = makeSyntheticStudy({ budgetMs: 500 });
  const outBudget = evaluateReplay(budgetTooSmall);
  assert.equal(outBudget.status, 'withheld');
  assert.ok(outBudget.reason !== null);
  assertNoTimingExposure(outBudget);
});

test('R2-S2: rejects dependency shortcuts, repair chain breaks, cycles, self-review, nonpositive durations, and doubled delay overflow', () => {
  // Dependency shortcut: B1 depends on A2 (non-final attempt) instead of A3.
  const shortcut = makeSyntheticStudy({
    phaseDeps: { A: [], B: ['A2'], C: ['A3'], D: ['B4'], E: ['C2'], F: ['D2'] },
  });
  const outShortcut = evaluateReplay(shortcut);
  assert.equal(outShortcut.status, 'withheld');
  assert.equal(outShortcut.reason, 'dependency_shortcut');
  assert.equal(outShortcut.firstDivergentId, 'B1');
  assertNoTimingExposure(outShortcut);

  // Cross-phase dependency declared on repair attempt B2 instead of B1.
  const lateDep = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'B2') item.dependsOn = ['A3'];
    },
  });
  const outLateDep = evaluateReplay(lateDep);
  assert.equal(outLateDep.status, 'withheld');
  assert.equal(outLateDep.firstDivergentId, 'B2');
  assertNoTimingExposure(outLateDep);

  // Broken repairOf chain.
  const badRepair = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'A3') item.repairOf = 'A1';
    },
  });
  const outRepair = evaluateReplay(badRepair);
  assert.equal(outRepair.status, 'withheld');
  assert.equal(outRepair.reason, 'invalid_repair_of');
  assert.equal(outRepair.firstDivergentId, 'A3');
  assertNoTimingExposure(outRepair);

  // Dependency cycle across phases.
  const cycle = makeSyntheticStudy({
    phaseDeps: { A: ['B4'], B: ['A3'], C: [], D: [], E: [], F: [] },
  });
  const outCycle = evaluateReplay(cycle);
  assert.equal(outCycle.status, 'withheld');
  assert.equal(outCycle.reason, 'dependency_cycle');
  assertNoTimingExposure(outCycle);

  // Non-distinct roles (case-insensitive self-review).
  const selfRev = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'F1') {
        item.developer = 'ActorOne';
        item.reviewer = 'actorone';
      }
    },
  });
  const outSelf = evaluateReplay(selfRev);
  assert.equal(outSelf.status, 'withheld');
  assert.equal(outSelf.reason, 'self_review_forbidden');
  assert.equal(outSelf.firstDivergentId, 'F1');
  assertNoTimingExposure(outSelf);

  // Nonpositive developer duration and review time.
  const zeroDev = makeSyntheticStudy({
    mutateLedgerAttempt: (item, id) => {
      if (id === 'A2') item.durationMs = 0;
    },
  });
  const outZeroDev = evaluateReplay(zeroDev);
  assert.equal(outZeroDev.status, 'withheld');
  assert.equal(outZeroDev.firstDivergentId, 'A2');
  assertNoTimingExposure(outZeroDev);

  const zeroReview = makeSyntheticStudy({
    mutateAssumptionsAttempt: (item, id) => {
      if (id === 'D2') item.reviewMs = 0;
    },
  });
  const outZeroRev = evaluateReplay(zeroReview);
  assert.equal(outZeroRev.status, 'withheld');
  assert.equal(outZeroRev.firstDivergentId, 'D2');
  assertNoTimingExposure(outZeroRev);

  // Arithmetic overflow on doubled dispatch delay.
  const overflowDispatch = makeSyntheticStudy({
    dispatchFn: (phase, attempt) =>
      phase === 'A' && attempt === 1 ? Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1 : 10,
    reservationFn: () => Number.MAX_SAFE_INTEGER,
    budgetMs: Number.MAX_SAFE_INTEGER,
  });
  const outOverflow = evaluateReplay(overflowDispatch);
  assert.equal(outOverflow.status, 'withheld');
  assert.equal(outOverflow.reason, 'arithmetic_overflow');
  assert.equal(outOverflow.firstDivergentId, 'A1');
  assertNoTimingExposure(outOverflow);
});

test('R2-S2: rejects wrong outcomes, duplicate attempts, and wrong ledger metadata', () => {
  const earlyPass = makeSyntheticStudy({
    mutateLedgerAttempt: (item, id) => {
      if (id === 'A1') item.outcome = 'passed';
    },
  });
  const outEarly = evaluateReplay(earlyPass);
  assert.equal(outEarly.status, 'withheld');
  assert.equal(outEarly.firstDivergentId, 'A1');
  assertNoTimingExposure(outEarly);

  const duplicateLedger = makeSyntheticStudy({
    mutateLedgerObj: (obj) => {
      obj.attempts.push({ ...obj.attempts[0] });
    },
  });
  const outDup = evaluateReplay(duplicateLedger);
  assert.equal(outDup.status, 'withheld');
  assert.equal(outDup.firstDivergentId, 'A1');
  assertNoTimingExposure(outDup);

  const wrongCost = makeSyntheticStudy({
    mutateLedgerAttempt: (item, id) => {
      if (id === 'E1') item.cost = '1.00';
    },
  });
  const outCost = evaluateReplay(wrongCost);
  assert.equal(outCost.status, 'withheld');
  assert.equal(outCost.firstDivergentId, 'E1');
  assertNoTimingExposure(outCost);

  const wrongRole = makeSyntheticStudy({
    mutateLedgerAttempt: (item, id) => {
      if (id === 'C1') item.roster[0].role = 'reviewer';
    },
  });
  const outRole = evaluateReplay(wrongRole);
  assert.equal(outRole.status, 'withheld');
  assert.equal(outRole.firstDivergentId, 'C1');
  assertNoTimingExposure(outRole);
});

// --- Malformed inputs & CLI exit 2 ---

test('CLI and API return malformed (exit 2) for bad args, malformed JSON, wrong envelope, or malformed embedded JSON', () => {
  const valid = makeSyntheticStudy();

  // Unexpected CLI argument.
  const cliArgs = runCli(JSON.stringify(valid), ['--extra']);
  assert.equal(cliArgs.status, 2);
  assert.equal(cliArgs.json.status, 'malformed');
  assertNoTimingExposure(cliArgs.json);

  // Malformed outer JSON.
  const cliBadJson = runCli('{bad');
  assert.equal(cliBadJson.status, 2);
  assert.equal(cliBadJson.json.status, 'malformed');

  // Duplicate keys in outer JSON.
  const cliDupKey = runCli('{"version":1,"version":1,"assumptions":"{}","assumptionsSha256":"' + 'a'.repeat(64) + '","ledger":"{}"}');
  assert.equal(cliDupKey.status, 2);
  assert.equal(cliDupKey.json.status, 'malformed');

  // Wrong envelope: extra field, uppercase hex digest, wrong version.
  const extraField = { ...valid, extra: true };
  assert.equal(evaluateReplay(extraField).status, 'malformed');

  const upperHex = { ...valid, assumptionsSha256: valid.assumptionsSha256.toUpperCase() };
  assert.equal(evaluateReplay(upperHex).status, 'malformed');

  const wrongVer = { ...valid, version: 2 };
  const cliWrongVer = runCli(JSON.stringify(wrongVer));
  assert.equal(cliWrongVer.status, 2);
  assert.equal(cliWrongVer.json.status, 'malformed');

  // Malformed embedded assumptions JSON (with valid sha256 preserves verified digest).
  const badInnerAssumptions = '{bad-assumptions';
  const badAssumpEnv = {
    version: 1,
    assumptions: badInnerAssumptions,
    assumptionsSha256: sha256Hex(badInnerAssumptions),
    ledger: valid.ledger,
  };
  const cliBadAssump = runCli(JSON.stringify(badAssumpEnv));
  assert.equal(cliBadAssump.status, 2);
  assert.equal(cliBadAssump.json.status, 'malformed');
  assert.equal(cliBadAssump.json.assumptionsSha256, badAssumpEnv.assumptionsSha256);
  assert.equal(cliBadAssump.json.ledgerSha256, null);

  // Malformed embedded ledger JSON (with matching digests preserves both verified digests).
  const badInnerLedger = '{"version":1,"version":1}';
  const assumpForBadLedger = JSON.stringify({
    version: 1,
    ledgerSha256: sha256Hex(badInnerLedger),
    capacity: 2,
    budgetMs: 1000,
    attempts: [],
  });
  const badLedgerEnv = {
    version: 1,
    assumptions: assumpForBadLedger,
    assumptionsSha256: sha256Hex(assumpForBadLedger),
    ledger: badInnerLedger,
  };
  const cliBadLedger = runCli(JSON.stringify(badLedgerEnv));
  assert.equal(cliBadLedger.status, 2);
  assert.equal(cliBadLedger.json.status, 'malformed');
  assert.equal(cliBadLedger.json.assumptionsSha256, badLedgerEnv.assumptionsSha256);
  assert.equal(cliBadLedger.json.ledgerSha256, sha256Hex(badInnerLedger));
  const outBadLedger = evaluateReplayJson(JSON.stringify(badLedgerEnv));
  assert.equal(outBadLedger.status, 'malformed');
  assert.equal(outBadLedger.assumptionsSha256, badLedgerEnv.assumptionsSha256);
  assert.equal(outBadLedger.ledgerSha256, sha256Hex(badInnerLedger));
  assertNoTimingExposure(outBadLedger);
});

test('R2-S1 & R2-S2: zero dispatch delay is valid, rejected attempts never reclaim spent time, and idle arithmetic overflow withholds', () => {
  // Zero dispatch delay across all attempts yields 0 overhead and valid strict win.
  const zeroDispatch = makeSyntheticStudy({
    capacity: 2,
    dispatchFn: () => 0,
  });
  const outZero = evaluateReplay(zeroDispatch);
  assert.equal(outZero.status, 'measured');
  assert.equal(outZero.overhead.numeratorMs, 0);
  assert.equal(outZero.overhead.fraction, 0);
  assert.equal(outZero.overhead.exceedsFivePercent, false);
  assert.equal(outZero.scheduled.makespanMs, outZero.zero.makespanMs);
  assert.equal(outZero.doubled.makespanMs, outZero.zero.makespanMs);
  assert.equal(outZero.comparison.recommendNextTest, true);

  // Never reclaim spent time on rejected attempts:
  // 19 attempts * 160ms = 3040ms (6 passed = 960ms). Budget 2000ms covers passed alone
  // with plenty to spare, but must withhold because all 13 rejected attempts stay charged.
  const noReclaim = makeSyntheticStudy({
    capacity: 2,
    durationFn: () => 100,
    reviewFn: () => 50,
    dispatchFn: () => 10,
    reservationFn: () => 200,
    budgetMs: 2000,
  });
  const outNoReclaim = evaluateReplay(noReclaim);
  assert.equal(outNoReclaim.status, 'withheld');
  assert.equal(outNoReclaim.reason, 'budget_insufficient');
  assert.ok(outNoReclaim.firstDivergentId !== null);
  assertNoTimingExposure(outNoReclaim);

  // Idle lane-ms overflow when capacity * makespanMs > Number.MAX_SAFE_INTEGER.
  const hugeCap = makeSyntheticStudy({
    capacity: Number.MAX_SAFE_INTEGER,
  });
  const outHugeCap = evaluateReplay(hugeCap);
  assert.equal(outHugeCap.status, 'withheld');
  assert.equal(outHugeCap.reason, 'arithmetic_overflow');
  assert.equal(outHugeCap.divergentRun, 'scheduled');
  assertNoTimingExposure(outHugeCap);
});
