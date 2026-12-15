import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BUILTIN_CASES_ROOT, loadCase } from '../skills/mstack-benchmark/scripts/case-pack.mjs';
import {
  WORKSPACE_DISCLOSURE,
  freeze,
  loadRequestCases,
  sha256Hex
} from '../skills/mstack-benchmark/scripts/schedule.mjs';
import { ConflictError, read, update } from '../skills/mstack-benchmark/scripts/history.mjs';
import { InputError } from '../skills/mstack-benchmark/scripts/validate-input.mjs';
import { claim, measuredSlotElapsed } from '../skills/mstack-benchmark/scripts/attempts.mjs';
import { replay } from '../skills/mstack-benchmark/scripts/replay.mjs';
import { finish } from '../skills/mstack-benchmark/scripts/submit.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const SKILL_DIR = fs.realpathSync(path.resolve(HERE, '../skills/mstack-benchmark'));
const RUN_SCRIPT = path.join(SKILL_DIR, 'scripts', 'run.mjs');
const DISPATCH_SCRIPT = path.join(SKILL_DIR, 'scripts', 'dispatch.mjs');
const SUBMIT_SCRIPT = path.join(SKILL_DIR, 'scripts', 'submit.mjs');
const EXECUTION_DOC = path.join(SKILL_DIR, 'references', 'execution.md');
const SCORING_DOC = path.join(SKILL_DIR, 'references', 'scoring.md');

const QUICK_IDS = [
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
];

function createTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function runCli(script, args, homeDir) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: SKILL_DIR,
    env: { ...process.env, HOME: homeDir },
    encoding: 'utf8'
  });
}

function makeRequest(project, { source = 'live', rosterA, rosterB, factor = 'model', budget } = {}) {
  const cases = QUICK_IDS.map((id) => ({ origin: 'builtin', id }));
  const difficultyLabels = {};
  for (const c of cases) {
    difficultyLabels[c.id] = 'medium';
  }
  const rA = rosterA ?? [
    { slot: 'revA', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' },
    { slot: 'revB', role: 'general', vendor: 'codex', modelVersion: 'model-c-1', effort: 'medium' }
  ];
  const rB = rosterB ?? [
    { slot: 'revA', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' },
    { slot: 'revB', role: 'general', vendor: 'codex', modelVersion: 'model-c-1', effort: 'medium' }
  ];
  return {
    schemaVersion: 1,
    project,
    preset: 'Quick',
    explicitFull: false,
    source,
    factor,
    configurations: [
      { id: 'cfg-a', label: 'A', roster: rA },
      { id: 'cfg-b', label: 'B', roster: rB }
    ],
    cases,
    environment: 'linux-node26',
    executionLayout: 'sequential',
    budget: budget ?? { maxCalls: 10 * rA.length, maxElapsedMs: 600000, maxTokens: null, maxCost: null },
    difficultyLabels,
    holdoutDigests: [],
    tuningDigests: [],
    evidenceRequirements: {
      requireTokens: false,
      requireCost: false,
      requireElapsedMs: true,
      requireConfinement: false,
      minCleanControls: 1,
      minDefectiveCases: 1
    },
    skillVersions: { 'mstack-benchmark': '1.1.0' }
  };
}

function makeLiveReceipt(row, caseDigest, overrides = {}) {
  return {
    type: 'live',
    vendor: row.vendor,
    modelVersion: row.modelVersion,
    effort: row.effort,
    role: row.role,
    slot: row.slot,
    caseDigest,
    record: 'cross-vendor',
    startUtc: '2026-12-13T12:00:00.000Z',
    endUtc: '2026-12-13T12:00:05.000Z',
    exitCategory: 'ok',
    outputDigest: sha256Hex(`out-${row.slot}-${caseDigest}`),
    workspaceDisclosure: WORKSPACE_DISCLOSURE,
    ...overrides
  };
}

function makeLiveResult(run, key, caseData, reviewers, {
  measurementOverrides = {},
  receiptOverrides = {},
  interventions = 0
} = {}) {
  const attempt = run.attempts.find((a) => a.key === key);
  const cfg = run.configurations.find((c) => c.id === attempt.configurationId);
  const revMeas = cfg.roster.map((row, idx) => {
    const startSec = 10 * idx;
    const endSec = 10 * idx + 4;
    const startUtc = `2026-12-13T12:00:${String(startSec).padStart(2, '0')}.000Z`;
    const endUtc = `2026-12-13T12:00:${String(endSec).padStart(2, '0')}.000Z`;
    const receipt = makeLiveReceipt(row, caseData.digest, {
      startUtc,
      endUtc,
      ...(receiptOverrides[row.slot] ?? {})
    });
    return {
      id: row.slot,
      receipt,
      startUtc,
      endUtc,
      elapsedMs: 4000,
      tokens: 1200,
      cost: 0.05,
      costBasis: 'measured',
      measurementSource: 'client_reported',
      unavailableReasons: {},
      ...(measurementOverrides[row.slot] ?? {})
    };
  });

  return {
    key,
    source: 'live',
    submission: {
      schemaVersion: 1,
      caseId: caseData.caseId,
      caseVersion: 1,
      expectedReviewers: cfg.roster.map((r) => r.slot),
      reviewers
    },
    measurements: {
      executionLayout: run.settings.executionLayout,
      reviewers: revMeas
    },
    interventions
  };
}

test('Record independent reviews and score returns', () => {
  const homeDir = createTempDir('mstack-bench-32-home-');
  const reqDir = createTempDir('mstack-bench-32-req-');

  try {
    // Load case 01 (has 3 reference defects: D1, D2, D3) and case 05 (clean control).
    const case01 = loadCase(BUILTIN_CASES_ROOT, '01-boundary-conditions');
    const case05 = loadCase(BUILTIN_CASES_ROOT, '05-clean-control');
    assert.equal(case01.reference.defects.length, 3);
    const [d1, d2, d3] = case01.reference.defects.map((d) => d.id);

    const liveReq = makeRequest('proj-submit-32', { source: 'live' });
    const liveCases = loadRequestCases(liveReq);
    const baseRun = freeze(liveReq, liveCases);
    const key01A = baseRun.attempts.find(
      (a) => a.configurationId === 'cfg-a' && a.caseId === '01-boundary-conditions'
    ).key;
    const key05A = baseRun.attempts.find(
      (a) => a.configurationId === 'cfg-a' && a.caseId === '05-clean-control'
    ).key;

    // 1. R5-S1: Reference defects 1, 2, 3 -> A finds 1 and 2, B finds 1.
    // Score twice -> two confirmed, one missed, zero false, one unique to A; double-scoring digests match.
    const claimed1 = claim(baseRun, key01A, { nowUtc: '2026-12-13T12:00:00.000Z' });
    const r5s1Result = makeLiveResult(claimed1, key01A, case01, [
      {
        id: 'revA',
        status: 'completed',
        findings: [
          { id: 'free-text-finding-secret-1', claimId: 'secret-claim-1', disposition: 'matched', defectId: d1 },
          { id: 'free-text-finding-secret-2', claimId: 'secret-claim-2', disposition: 'matched', defectId: d2 }
        ]
      },
      {
        id: 'revB',
        status: 'completed',
        findings: [
          { id: 'other-finding-secret-3', claimId: 'secret-claim-1', disposition: 'matched', defectId: d1 }
        ]
      }
    ]);
    const done1 = finish(claimed1, key01A, case01, r5s1Result, { nowUtc: '2026-12-13T12:05:00.000Z' });
    const done1Again = finish(claimed1, key01A, case01, r5s1Result, { nowUtc: '2026-12-13T12:05:00.000Z' });
    const att1 = done1.attempts.find((a) => a.key === key01A);
    const att1Again = done1Again.attempts.find((a) => a.key === key01A);

    assert.equal(att1.state, 'complete');
    assert.deepEqual(att1.result.team.confirmedIds, [d1, d2].sort());
    assert.deepEqual(att1.result.team.missedIds, [d3]);
    assert.deepEqual(att1.result.team.falseClaimIds, []);
    assert.equal(att1.result.team.tp, 2);
    assert.equal(att1.result.team.fn, 1);
    assert.equal(att1.result.team.fp, 0);
    assert.deepEqual(att1.result.uniqueByReviewer, { revA: [d2], revB: [] });
    assert.equal(att1.result.duplicates, 1);
    assert.equal(att1.scoreDigests.equal, true);
    assert.equal(att1.scoreDigests.first, att1.scoreDigests.second);
    assert.equal(att1.scoreDigests.first, att1Again.scoreDigests.first);

    // Two four-second reviews exclude the six-second approval gap and later adjudication.
    assert.equal(att1.measurements.slotStartUtc, '2026-12-13T12:00:00.000Z');
    assert.equal(att1.measurements.slotEndUtc, '2026-12-13T12:00:14.000Z');
    assert.equal(att1.measurements.slotElapsedMs, 8000);
    assert.equal(measuredSlotElapsed({ ...att1.measurements, slotElapsedMs: 14000 }, 2), 8000);
    assert.equal(measuredSlotElapsed({ ...att1.measurements, slotElapsedMs: null }, 2), null);
    // Verify free-text finding/claim IDs never appear in persisted attempt JSON.
    const persistedStr = JSON.stringify(att1);
    assert.equal(persistedStr.includes('secret-finding'), false);
    assert.equal(persistedStr.includes('secret-claim'), false);

    // Duplicate submission on already finished attempt is rejected.
    assert.throws(() => finish(done1, key01A, case01, r5s1Result), ConflictError);

    // 2. Deliberately unequal second hash during double-scoring rejects without advancing.
    assert.throws(
      () =>
        finish(claimed1, key01A, case01, r5s1Result, {
          secondScoreFn: () => ({
            reviewers: [],
            team: null,
            uniqueByReviewer: null,
            duplicates: null,
            failures: [],
            pending: [],
            status: 'failed'
          })
        }),
      /score digest|rescor|determinis/i
    );

    // 3. R5-S2: Fail B with raw prose reason -> sanitized to fixed code, partial status, B gets no clean credit.
    const claimedFailB = claim(baseRun, key05A, { nowUtc: '2026-12-13T12:00:00.000Z' });
    const failBResult = makeLiveResult(
      claimedFailB,
      key05A,
      case05,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'failed', reason: 'Client exited after hitting 30m time limit', findings: [] }
      ],
      {
        receiptOverrides: { revB: { exitCategory: 'timeout', outputDigest: null } }
      }
    );
    const doneFailB = finish(claimedFailB, key05A, case05, failBResult);
    const attFailB = doneFailB.attempts.find((a) => a.key === key05A);
    assert.equal(attFailB.state, 'partial');
    assert.equal(attFailB.result.status, 'partial');
    assert.deepEqual(attFailB.result.failures, [{ id: 'revB', reason: 'timeout' }]);
    // Clean control with partial and zero false alerts must NOT get clean credit (eligible === 0).
    assert.deepEqual(attFailB.result.cleanControl, { flagged: 0, eligible: 0, rate: null });
    assert.equal(JSON.stringify(attFailB).includes('30m time limit'), false);

    // 4. Time out everyone -> status failed, cleanControl eligible 0.
    const allFailResult = makeLiveResult(
      claimedFailB,
      key05A,
      case05,
      [
        { id: 'revA', status: 'failed', reason: 'Timed out waiting for response', findings: [] },
        { id: 'revB', status: 'failed', reason: 'Not signed in: auth required', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { exitCategory: 'timeout', outputDigest: null },
          revB: { exitCategory: 'error', outputDigest: null }
        }
      }
    );
    const doneAllFail = finish(claimedFailB, key05A, case05, allFailResult);
    const attAllFail = doneAllFail.attempts.find((a) => a.key === key05A);
    assert.equal(attAllFail.state, 'failed');
    assert.equal(attAllFail.result.team, null);
    assert.deepEqual(attAllFail.result.failures, [
      { id: 'revA', reason: 'timeout' },
      { id: 'revB', reason: 'unavailable' }
    ]);
    assert.deepEqual(attAllFail.result.cleanControl, { flagged: 0, eligible: 0, rate: null });

    // 5. Empty completed success on clean control -> complete, cleanControl eligible 1, rate 0.
    const emptySuccessResult = makeLiveResult(claimedFailB, key05A, case05, [
      { id: 'revA', status: 'completed', findings: [] },
      { id: 'revB', status: 'completed', findings: [] }
    ]);
    const doneEmpty = finish(claimedFailB, key05A, case05, emptySuccessResult);
    const attEmpty = doneEmpty.attempts.find((a) => a.key === key05A);
    assert.equal(attEmpty.state, 'complete');
    assert.deepEqual(attEmpty.result.cleanControl, { flagged: 0, eligible: 1, rate: 0 });

    // 6. Pending claim -> partial, opaque IDs replace raw finding/claim IDs while preserving equivalence.
    const pendingResult = makeLiveResult(claimed1, key01A, case01, [
      {
        id: 'revA',
        status: 'completed',
        findings: [
          { id: 'raw-find-a', claimId: 'raw-pending-shared', disposition: 'pending' }
        ]
      },
      {
        id: 'revB',
        status: 'completed',
        findings: [
          { id: 'raw-find-b', claimId: 'raw-pending-shared', disposition: 'pending' }
        ]
      }
    ]);
    const donePending = finish(claimed1, key01A, case01, pendingResult);
    const attPending = donePending.attempts.find((a) => a.key === key01A);
    assert.equal(attPending.state, 'partial');
    assert.equal(attPending.result.pending.length, 2);
    assert.equal(attPending.result.pending[0].claimId, attPending.result.pending[1].claimId);
    assert.equal(JSON.stringify(attPending).includes('raw-pending-shared'), false);

    // 7. Conflicting disposition on a claimId -> rejected without advancing.
    const conflictClaimResult = makeLiveResult(claimed1, key01A, case01, [
      {
        id: 'revA',
        status: 'completed',
        findings: [{ id: 'f1', claimId: 'c-conflict', disposition: 'matched', defectId: d1 }]
      },
      {
        id: 'revB',
        status: 'completed',
        findings: [{ id: 'f2', claimId: 'c-conflict', disposition: 'false' }]
      }
    ]);
    assert.throws(() => finish(claimed1, key01A, case01, conflictClaimResult), InputError);

    // 8. Missing tokens with multiple reviewers & mixed cost basis -> totalTokens null, totalCost null (mixed-basis).
    const missingUsageResult = makeLiveResult(
      claimed1,
      key01A,
      case01,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      {
        measurementOverrides: {
          revA: { tokens: 900, cost: 0.04, costBasis: 'measured', measurementSource: 'client_reported' },
          revB: {
            tokens: null,
            cost: 0.02,
            costBasis: 'equivalent_estimate',
            measurementSource: 'session_timed',
            unavailableReasons: { tokens: 'unsupported' }
          }
        }
      }
    );
    const doneMissingUsage = finish(claimed1, key01A, case01, missingUsageResult);
    const attMU = doneMissingUsage.attempts.find((a) => a.key === key01A);
    assert.equal(attMU.measurements.totalTokens, null);
    assert.equal(attMU.measurements.unavailableReasons.totalTokens, 'unsupported');
    assert.equal(attMU.measurements.totalCost, null);
    assert.equal(attMU.measurements.costBasis, 'mixed-basis');
    assert.equal(attMU.measurements.unavailableReasons.totalCost, 'mixed-basis');

    // 9. One-reviewer and three-reviewer rosters work end-to-end.
    for (const count of [1, 3]) {
      const vendors = ['claude', 'codex', 'antigravity'].slice(0, count);
      const rosterA = vendors.map((v, i) => ({
        slot: `s${i + 1}`,
        role: 'general',
        vendor: v,
        modelVersion: v === 'antigravity' ? 'ag-model-medium' : `m-${v}-1`,
        effort: 'medium'
      }));
      const rosterB = rosterA.map((r, i) =>
        i === 0
          ? { ...r, modelVersion: r.vendor === 'antigravity' ? 'ag-model2-medium' : `m-${r.vendor}-2` }
          : { ...r }
      );
      const reqN = makeRequest(`proj-n-${count}`, { source: 'live', rosterA, rosterB });
      const runN = freeze(reqN, loadRequestCases(reqN));
      const kN = runN.attempts.find((a) => a.caseId === '01-boundary-conditions').key;
      const cN = claim(runN, kN);
      const resN = makeLiveResult(
        cN,
        kN,
        case01,
        rosterA.map((r) => ({ id: r.slot, status: 'completed', findings: [] }))
      );
      const doneN = finish(cN, kN, case01, resN);
      assert.equal(doneN.attempts.find((a) => a.key === kN).state, 'complete');
    }

    // 10. Negative validation controls: wrong key, wrong reviewer, missing/bad disclosure, bad effort suffix, missing live receipt.
    assert.throws(
      () => finish(claimed1, key01A, case01, { ...r5s1Result, key: 'wrong-key' }),
      InputError
    );
    const wrongReviewerRes = makeLiveResult(claimed1, key01A, case01, [
      { id: 'revA', status: 'completed', findings: [] },
      { id: 'revX', status: 'completed', findings: [] }
    ]);
    wrongReviewerRes.submission.expectedReviewers = ['revA', 'revX'];
    assert.throws(() => finish(claimed1, key01A, case01, wrongReviewerRes), InputError);

    const badDisclosureRes = makeLiveResult(
      claimed1,
      key01A,
      case01,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      { receiptOverrides: { revA: { workspaceDisclosure: 'tampered disclosure' } } }
    );
    assert.throws(() => finish(claimed1, key01A, case01, badDisclosureRes), InputError);

    const noReceiptRes = makeLiveResult(claimed1, key01A, case01, [
      { id: 'revA', status: 'completed', findings: [] },
      { id: 'revB', status: 'completed', findings: [] }
    ]);
    noReceiptRes.measurements.reviewers[0].receipt = null;
    assert.throws(() => finish(claimed1, key01A, case01, noReceiptRes), InputError);

    // Effort suffix mismatch on antigravity receipt fails.
    const agReq = makeRequest('proj-ag-32', {
      source: 'live',
      factor: 'effort',
      rosterA: [
        { slot: 'r1', role: 'general', vendor: 'antigravity', modelVersion: 'ag-neon-medium', effort: 'medium' }
      ],
      rosterB: [
        { slot: 'r1', role: 'general', vendor: 'antigravity', modelVersion: 'ag-neon-high', effort: 'high' }
      ]
    });
    const agRun = freeze(agReq, loadRequestCases(agReq));
    const agKey = agRun.attempts[0].key;
    const agClaimed = claim(agRun, agKey);
    const badSuffixRes = makeLiveResult(
      agClaimed,
      agKey,
      loadCase(BUILTIN_CASES_ROOT, agRun.attempts[0].caseId),
      [{ id: 'r1', status: 'completed', findings: [] }],
      { receiptOverrides: { r1: { modelVersion: 'ag-neon-low', effort: 'medium' } } }
    );
    assert.throws(
      () => finish(agClaimed, agKey, loadCase(BUILTIN_CASES_ROOT, agRun.attempts[0].caseId), badSuffixRes),
      InputError
    );

    // 11. Replay determinism: pin BOTH branches (even and odd first hash byte), clean control empty, null usage, replay marker.
    const replayReq = makeRequest('proj-replay-32', { source: 'replay' });
    const replayCases = loadRequestCases(replayReq);
    const replayRun = freeze(replayReq, replayCases);

    let sawEvenBranch = false;
    let sawOddBranch = false;
    for (const att of replayRun.attempts) {
      const cData = replayCases.find((c) => c.caseId === att.caseId);
      const repOut = replay(replayRun, att.key, cData);
      assert.equal(repOut.source, 'replay');
      assert.equal(repOut.measurements.slotElapsedMs, null);
      assert.equal(repOut.measurements.totalTokens, null);
      assert.equal(repOut.measurements.totalCost, null);
      assert.equal(repOut.interventions, null);

      const cfg = replayRun.configurations.find((c) => c.id === att.configurationId);
      for (let i = 0; i < cfg.roster.length; i += 1) {
        const slot = cfg.roster[i].slot;
        const hashByte = crypto
          .createHash('sha256')
          .update(`${JSON.stringify([cData.digest, att.key])}:${slot}`)
          .digest()[0];
        const revSub = repOut.submission.reviewers.find((r) => r.id === slot);
        const revMeas = repOut.measurements.reviewers.find((r) => r.id === slot);
        assert.equal(revMeas.receipt.type, 'replay');
        assert.equal(revMeas.receipt.marker, 'replay-stand-in');
        assert.equal(revMeas.receipt.workspaceDisclosure, WORKSPACE_DISCLOSURE);
        assert.equal(revMeas.measurementSource, 'replay');
        assert.equal(revMeas.tokens, null);
        assert.equal(revMeas.cost, null);
        assert.equal(revMeas.elapsedMs, null);

        if (cData.reference.defects.length === 0) {
          assert.deepEqual(revSub.findings, []);
        } else if (hashByte % 2 === 0) {
          sawEvenBranch = true;
          assert.equal(revSub.findings.length, 1);
          assert.equal(revSub.findings[0].disposition, 'matched');
          assert.equal(revSub.findings[0].defectId, cData.reference.defects[0].id);
        } else {
          sawOddBranch = true;
          assert.deepEqual(revSub.findings, []);
        }
      }
    }
    assert.ok(sawEvenBranch, 'Expected at least one even-byte replay branch');
    assert.ok(sawOddBranch, 'Expected at least one odd-byte replay branch');

    // Replay refuses live runs; finish refuses replay result in live run and live result in replay run.
    assert.throws(() => replay(baseRun, key01A, case01), InputError);
    const replayClaimed = claim(replayRun, replayRun.attempts[0].key);
    const fakeLiveOnReplay = makeLiveResult(
      replayClaimed,
      replayRun.attempts[0].key,
      replayCases.find((c) => c.caseId === replayRun.attempts[0].caseId),
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ]
    );
    assert.throws(
      () =>
        finish(
          replayClaimed,
          replayRun.attempts[0].key,
          replayCases.find((c) => c.caseId === replayRun.attempts[0].caseId),
          fakeLiveOnReplay
        ),
      InputError
    );

    // 12. End-to-end actual subprocess Quick rehearsal with private test HOME (zero clients).
    const e2eProj = 'proj-e2e-quick-replay';
    const e2eReq = makeRequest(e2eProj, { source: 'replay' });
    const e2eReqPath = path.join(reqDir, 'e2e-replay-request.json');
    fs.writeFileSync(e2eReqPath, `${JSON.stringify(e2eReq, null, 2)}\n`, 'utf8');

    const prevRes = runCli(RUN_SCRIPT, ['preview', e2eReqPath], homeDir);
    assert.equal(prevRes.status, 0, prevRes.stderr);
    const prevObj = JSON.parse(prevRes.stdout);
    const startRes = runCli(RUN_SCRIPT, ['start', e2eReqPath, prevObj.termsDigest], homeDir);
    assert.equal(startRes.status, 0, startRes.stderr);
    const startObj = JSON.parse(startRes.stdout);
    let rev = startObj.revision;
    const runId = startObj.runId;

    // Refuse a result file in replay mode.
    const firstDisp = runCli(DISPATCH_SCRIPT, [e2eProj, runId, String(rev), 'next', e2eReqPath], homeDir);
    assert.equal(firstDisp.status, 0, firstDisp.stderr);
    const fd = JSON.parse(firstDisp.stdout);
    rev = fd.revision;

    const dummyFile = path.join(reqDir, 'dummy-result.json');
    fs.writeFileSync(dummyFile, '{}\n', 'utf8');
    const badFileInReplay = runCli(
      SUBMIT_SCRIPT,
      [e2eProj, runId, String(rev), fd.key, e2eReqPath, dummyFile],
      homeDir
    );
    assert.equal(badFileInReplay.status, 2);

    // Submit first attempt with literal REPLAY.
    const firstSub = runCli(
      SUBMIT_SCRIPT,
      [e2eProj, runId, String(rev), fd.key, e2eReqPath, 'REPLAY'],
      homeDir
    );
    assert.equal(firstSub.status, 0, firstSub.stderr);
    const fs1 = JSON.parse(firstSub.stdout);
    assert.equal(fs1.state, 'complete');
    assert.equal(fs1.scoreDigests.equal, true);
    assert.equal(fs.existsSync(fd.scratchDir), false, 'Scratch cleaned after submit');
    rev = fs1.revision;

    // Complete remaining 9 slots via subprocesses.
    for (let i = 1; i < 10; i += 1) {
      const dRes = runCli(DISPATCH_SCRIPT, [e2eProj, runId, String(rev), 'next', e2eReqPath], homeDir);
      assert.equal(dRes.status, 0, dRes.stderr);
      const dObj = JSON.parse(dRes.stdout);
      rev = dObj.revision;

      const sRes = runCli(
        SUBMIT_SCRIPT,
        [e2eProj, runId, String(rev), dObj.key, e2eReqPath, 'REPLAY'],
        homeDir
      );
      assert.equal(sRes.status, 0, sRes.stderr);
      const sObj = JSON.parse(sRes.stdout);
      assert.equal(sObj.state, 'complete');
      assert.equal(fs.existsSync(dObj.scratchDir), false);
      rev = sObj.revision;
    }

    // Refuse REPLAY literal in live mode via CLI.
    const liveProjCli = 'proj-live-cli-32';
    const liveReqCli = makeRequest(liveProjCli, { source: 'live' });
    const liveReqCliPath = path.join(reqDir, 'live-cli-request.json');
    fs.writeFileSync(liveReqCliPath, `${JSON.stringify(liveReqCli, null, 2)}\n`, 'utf8');
    const lp = JSON.parse(runCli(RUN_SCRIPT, ['preview', liveReqCliPath], homeDir).stdout);
    const ls = JSON.parse(runCli(RUN_SCRIPT, ['start', liveReqCliPath, lp.termsDigest], homeDir).stdout);
    const ld = JSON.parse(
      runCli(DISPATCH_SCRIPT, [liveProjCli, ls.runId, String(ls.revision), 'next', liveReqCliPath], homeDir).stdout
    );
    const badReplayInLive = runCli(
      SUBMIT_SCRIPT,
      [liveProjCli, ls.runId, String(ld.revision), ld.key, liveReqCliPath, 'REPLAY'],
      homeDir
    );
    assert.equal(badReplayInLive.status, 2);

    // Final snapshot check: all 10 replay attempts complete and source remains replay.
    const finalProj = read(e2eProj, { homeDir });
    assert.equal(finalProj.runs[0].source, 'replay');
    assert.equal(finalProj.runs[0].attempts.filter((a) => a.state === 'complete').length, 10);

    // 13. Verify references/execution.md exists, references helper skills by name only, and embeds no commands or cross-plugin paths.
    const execText = fs.readFileSync(EXECUTION_DOC, 'utf8');
    assert.match(execText, /mstack-vendors/);
    assert.match(execText, /mstack-best-model-for/);
    assert.match(execText, /Workspace:/);
    assert.match(execText, /Called by: mstack-benchmark/);
    assert.match(execText, /reads outside the workspace may still be possible/i);
    assert.equal(execText.includes('plugins/mstack-vendors'), false);
    assert.equal(execText.includes('../mstack-vendors'), false);
    assert.equal(execText.includes('claude -p'), false);
    assert.equal(execText.includes('codex exec'), false);
    assert.equal(execText.includes('agy -p'), false);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
});

test('Regression: submit frozen-data check, exitCategory whitelist, receipt/layout consistency, live attestation and execution.md schema', () => {
  const homeDir = createTempDir('mstack-bench-32-reg-home-');
  const reqDir = createTempDir('mstack-bench-32-reg-req-');

  try {
    const case01 = loadCase(BUILTIN_CASES_ROOT, '01-boundary-conditions');
    const case05 = loadCase(BUILTIN_CASES_ROOT, '05-clean-control');
    const liveReq = makeRequest('proj-submit-reg-32', { source: 'live' });
    const liveCases = loadRequestCases(liveReq);
    const baseRun = freeze(liveReq, liveCases);
    const key05A = baseRun.attempts.find(
      (a) => a.configurationId === 'cfg-a' && a.caseId === '05-clean-control'
    ).key;
    const claimed = claim(baseRun, key05A, { nowUtc: '2026-12-13T12:00:00.000Z' });

    // 1. Codex 3: Completed reviewer with non-ok exitCategory (timeout, unavailable, empty, error, unknown) must fail!
    for (const badCategory of ['timeout', 'unavailable', 'empty', 'error', 'model_mismatch', 'permission_denied', 'unknown_cat']) {
      const badRes = makeLiveResult(
        claimed,
        key05A,
        case05,
        [
          { id: 'revA', status: 'completed', findings: [] },
          { id: 'revB', status: 'completed', findings: [] }
        ],
        { receiptOverrides: { revB: { exitCategory: badCategory } } }
      );
      assert.throws(
        () => finish(claimed, key05A, case05, badRes),
        InputError,
        `Completed reviewer with exitCategory "${badCategory}" must be rejected`
      );
    }

    // Failed reviewer with exitCategory "ok" or unknown category must fail!
    for (const badFailCat of ['ok', 'mystery_code']) {
      const badFailRes = makeLiveResult(
        claimed,
        key05A,
        case05,
        [
          { id: 'revA', status: 'completed', findings: [] },
          { id: 'revB', status: 'failed', reason: 'timeout', findings: [] }
        ],
        { receiptOverrides: { revB: { exitCategory: badFailCat, outputDigest: null } } }
      );
      assert.throws(
        () => finish(claimed, key05A, case05, badFailRes),
        InputError,
        `Failed reviewer with exitCategory "${badFailCat}" must be rejected`
      );
    }

    // Overlapping timestamps under executionLayout: "sequential" must fail!
    const overlapRes = makeLiveResult(
      claimed,
      key05A,
      case05,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { startUtc: '2026-12-13T12:00:00.000Z', endUtc: '2026-12-13T12:00:10.000Z' },
          revB: { startUtc: '2026-12-13T12:00:05.000Z', endUtc: '2026-12-13T12:00:12.000Z' }
        },
        measurementOverrides: {
          revA: { startUtc: '2026-12-13T12:00:00.000Z', endUtc: '2026-12-13T12:00:10.000Z', elapsedMs: 10000 },
          revB: { startUtc: '2026-12-13T12:00:05.000Z', endUtc: '2026-12-13T12:00:12.000Z', elapsedMs: 7000 }
        }
      }
    );
    assert.throws(() => finish(claimed, key05A, case05, overlapRes), InputError);

    // Caller-supplied inconsistent top-level slotElapsedMs or totalTokens must fail!
    const badTotalsRes = makeLiveResult(claimed, key05A, case05, [
      { id: 'revA', status: 'completed', findings: [] },
      { id: 'revB', status: 'completed', findings: [] }
    ]);
    badTotalsRes.measurements.slotElapsedMs = 999999;
    assert.throws(() => finish(claimed, key05A, case05, badTotalsRes), InputError);

    const badUnavailableRes = makeLiveResult(
      claimed,
      key05A,
      case05,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      {
        measurementOverrides: {
          revA: { tokens: 500, unavailableReasons: { tokens: 'unavailable' } }
        }
      }
    );
    assert.throws(() => finish(claimed, key05A, case05, badUnavailableRes), InputError);

    // 2. Codex 1 + Codex 5 on submit.mjs CLI:
    // Live submit without attest-terminated publishes result but refuses scratch removal (exit 1);
    // live submit after attest-terminated exits 0 and removes scratch;
    // mutated stored frozen roster rejects submit with exit 2.
    const cliProj = 'proj-submit-cli-reg';
    const cliReq = makeRequest(cliProj, { source: 'live' });
    const cliReqPath = path.join(reqDir, 'cli-live-req.json');
    fs.writeFileSync(cliReqPath, `${JSON.stringify(cliReq, null, 2)}\n`, 'utf8');
    const prev = JSON.parse(runCli(RUN_SCRIPT, ['preview', cliReqPath], homeDir).stdout);
    const started = JSON.parse(runCli(RUN_SCRIPT, ['start', cliReqPath, prev.termsDigest], homeDir).stdout);

    const d1 = JSON.parse(
      runCli(DISPATCH_SCRIPT, [cliProj, started.runId, '1', 'next', cliReqPath], homeDir).stdout
    );
    const liveRun1 = read(cliProj, { homeDir }).runs[0];
    const c1Data = loadCase(BUILTIN_CASES_ROOT, d1.caseId);
    const d1Overrides = {};
    for (const rev of d1.reviewers) {
      const content = `observed output for ${rev.slot} on ${d1.key}\n`;
      fs.writeFileSync(rev.outputPath, content, { encoding: 'utf8', mode: 0o600 });
      d1Overrides[rev.slot] = { outputDigest: sha256Hex(content) };
    }
    const res1 = makeLiveResult(
      liveRun1,
      d1.key,
      c1Data,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      { receiptOverrides: d1Overrides }
    );
    const res1Path = path.join(reqDir, 'res1.json');
    fs.writeFileSync(res1Path, `${JSON.stringify(res1, null, 2)}\n`, 'utf8');

    // Submit WITHOUT attest-terminated -> publishes durably (rev 3) but blocks scratch removal (exit 1).
    const subUnattested = runCli(
      SUBMIT_SCRIPT,
      [cliProj, started.runId, '2', d1.key, cliReqPath, res1Path],
      homeDir
    );
    assert.equal(subUnattested.status, 1);
    const suOut = JSON.parse(subUnattested.stdout);
    assert.equal(suOut.revision, 3);
    assert.equal(suOut.state, 'complete');
    assert.equal(suOut.scratchRemoved, false);
    assert.equal(fs.existsSync(d1.scratchDir), true);

    // Attest termination for d1, then next reconciles d1 scratch and claims d2.
    const att1 = runCli(
      DISPATCH_SCRIPT,
      [cliProj, started.runId, '3', 'attest-terminated', d1.key, d1.nonce],
      homeDir
    );
    assert.equal(att1.status, 0, att1.stderr);

    const d2Res = runCli(DISPATCH_SCRIPT, [cliProj, started.runId, '3', 'next', cliReqPath], homeDir);
    assert.equal(d2Res.status, 0, d2Res.stderr);
    const d2 = JSON.parse(d2Res.stdout);
    assert.equal(fs.existsSync(d1.scratchDir), false);

    // Attest termination BEFORE submit -> submit exits 0 and removes scratch immediately.
    const att2 = runCli(
      DISPATCH_SCRIPT,
      [cliProj, started.runId, '4', 'attest-terminated', d2.key, d2.nonce],
      homeDir
    );
    assert.equal(att2.status, 0, att2.stderr);
    const liveRun2 = read(cliProj, { homeDir }).runs[0];
    const c2Data = loadCase(BUILTIN_CASES_ROOT, d2.caseId);
    const d2Overrides = {};
    for (const rev of d2.reviewers) {
      const content = `observed output for ${rev.slot} on ${d2.key}\n`;
      fs.writeFileSync(rev.outputPath, content, { encoding: 'utf8', mode: 0o600 });
      d2Overrides[rev.slot] = { outputDigest: sha256Hex(content) };
    }
    const res2 = makeLiveResult(
      liveRun2,
      d2.key,
      c2Data,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      { receiptOverrides: d2Overrides }
    );
    const res2Path = path.join(reqDir, 'res2.json');
    fs.writeFileSync(res2Path, `${JSON.stringify(res2, null, 2)}\n`, 'utf8');
    const subAttested = runCli(
      SUBMIT_SCRIPT,
      [cliProj, started.runId, '4', d2.key, cliReqPath, res2Path],
      homeDir
    );
    assert.equal(subAttested.status, 0, subAttested.stderr);
    assert.equal(JSON.parse(subAttested.stdout).scratchRemoved, true);
    assert.equal(fs.existsSync(d2.scratchDir), false);

    // Claim d3, then tamper stored roster in project.json while leaving termsDigest unchanged -> submit rejects exit 2.
    const d3 = JSON.parse(
      runCli(DISPATCH_SCRIPT, [cliProj, started.runId, '5', 'next', cliReqPath], homeDir).stdout
    );
    update(cliProj, 6, (proj) => {
      proj.runs[0].configurations[0].roster[0].modelVersion = 'tampered-model';
      return proj;
    }, { homeDir });
    const c3Data = loadCase(BUILTIN_CASES_ROOT, d3.caseId);
    const res3 = makeLiveResult(read(cliProj, { homeDir }).runs[0], d3.key, c3Data, [
      { id: 'revA', status: 'completed', findings: [] },
      { id: 'revB', status: 'completed', findings: [] }
    ]);
    const res3Path = path.join(reqDir, 'res3.json');
    fs.writeFileSync(res3Path, `${JSON.stringify(res3, null, 2)}\n`, 'utf8');
    const subTampered = runCli(
      SUBMIT_SCRIPT,
      [cliProj, started.runId, '7', d3.key, cliReqPath, res3Path],
      homeDir
    );
    assert.equal(subTampered.status, 2);
    assert.match(subTampered.stderr, /frozen|drift|mismatch|terms/i);

    // 3. Claude 5 + Codex 5: execution.md documents full Result JSON shape, allowed enums, attest-terminated, known writers, budgets and manual recovery.
    const execText = fs.readFileSync(EXECUTION_DOC, 'utf8');
    assert.match(execText, /"submission"/);
    assert.match(execText, /"measurements"/);
    assert.match(execText, /"interventions"/);
    assert.match(execText, /client_reported/);
    assert.match(execText, /session_timed/);
    assert.match(execText, /equivalent_estimate/);
    assert.match(execText, /attest-terminated/);
    assert.match(execText, /endUtc minus startUtc|endUtc - startUtc/i);
    assert.match(execText, /Writers: <vendor>/);
    assert.match(execText, /manual/i);
    assert.equal(case01.caseId, '01-boundary-conditions');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
});

test('Regression: live submit binds to verified scratch ownership and matching nonempty outputs', () => {
  const homeDir = createTempDir('mstack-bench-32-f1-home-');
  const reqDir = createTempDir('mstack-bench-32-f1-req-');

  function writeObservedOutputs(dispatchObj, contentsBySlot) {
    const receiptOverrides = {};
    for (const rev of dispatchObj.reviewers) {
      if (Object.hasOwn(contentsBySlot, rev.slot) && contentsBySlot[rev.slot] !== null) {
        const text = contentsBySlot[rev.slot];
        fs.writeFileSync(rev.outputPath, text, { encoding: 'utf8', mode: 0o600 });
        receiptOverrides[rev.slot] = { outputDigest: sha256Hex(text) };
      }
    }
    return receiptOverrides;
  }

  try {
    const proj = 'proj-live-outputs-32';
    const req = makeRequest(proj, {
      source: 'live',
      budget: { maxCalls: 20, maxElapsedMs: null, maxTokens: null, maxCost: null }
    });
    const reqPath = path.join(reqDir, 'live-outputs-req.json');
    fs.writeFileSync(reqPath, `${JSON.stringify(req, null, 2)}\n`, 'utf8');
    const prev = JSON.parse(runCli(RUN_SCRIPT, ['preview', reqPath], homeDir).stdout);
    const started = JSON.parse(runCli(RUN_SCRIPT, ['start', reqPath, prev.termsDigest], homeDir).stdout);

    // Dispatch slot 1 (rev becomes 2).
    const d1Res = runCli(DISPATCH_SCRIPT, [proj, started.runId, '1', 'next', reqPath], homeDir);
    assert.equal(d1Res.status, 0, d1Res.stderr);
    const d1 = JSON.parse(d1Res.stdout);
    const c1 = loadCase(BUILTIN_CASES_ROOT, d1.caseId);
    const run1 = read(proj, { homeDir }).runs[0];

    // 1. Missing output file for completed reviewer -> exit 2, no mutation.
    const revAOnlyOverrides = writeObservedOutputs(d1, { revA: 'finding output A\n' });
    const missingOutRes = makeLiveResult(
      run1,
      d1.key,
      c1,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      { receiptOverrides: revAOnlyOverrides }
    );
    const missingOutPath = path.join(reqDir, 'missing-out.json');
    fs.writeFileSync(missingOutPath, `${JSON.stringify(missingOutRes, null, 2)}\n`, 'utf8');
    const subMissingOut = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, missingOutPath], homeDir);
    assert.equal(subMissingOut.status, 2, `Missing output must exit 2, got ${subMissingOut.status}`);
    assert.match(subMissingOut.stderr, /Missing observed live output/i);
    assert.match(
      subMissingOut.stderr,
      new RegExp(`attest-terminated ${d1.key} ${d1.nonce}`),
      'Intact scratch with missing output must hint attest-terminated'
    );
    assert.match(
      subMissingOut.stderr,
      new RegExp(`interrupt ${d1.key}`),
      'Intact scratch with missing output must hint interrupt'
    );
    assert.doesNotMatch(subMissingOut.stderr, /scratch cleanup refused/i);
    assert.equal(read(proj, { homeDir }).revision, 2, 'No mutation on missing output');
    assert.equal(read(proj, { homeDir }).runs[0].attempts.find((a) => a.key === d1.key).state, 'active');

    // 2. Empty (0-byte) output file for completed reviewer -> exit 2, no mutation.
    const emptyOverrides = writeObservedOutputs(d1, { revA: 'finding output A\n', revB: '' });
    const emptyOutRes = makeLiveResult(
      run1,
      d1.key,
      c1,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      { receiptOverrides: emptyOverrides }
    );
    const emptyOutPath = path.join(reqDir, 'empty-out.json');
    fs.writeFileSync(emptyOutPath, `${JSON.stringify(emptyOutRes, null, 2)}\n`, 'utf8');
    const subEmptyOut = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, emptyOutPath], homeDir);
    assert.equal(subEmptyOut.status, 2, `Empty output must exit 2, got ${subEmptyOut.status}`);
    assert.match(subEmptyOut.stderr, /empty|nonempty/i);
    assert.equal(read(proj, { homeDir }).revision, 2, 'No mutation on empty output');

    // 3. Mismatched SHA-256 digest -> exit 2, no mutation.
    writeObservedOutputs(d1, { revA: 'finding output A\n', revB: 'finding output B\n' });
    const mismatchRes = makeLiveResult(
      run1,
      d1.key,
      c1,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { outputDigest: sha256Hex('finding output A\n') },
          revB: { outputDigest: sha256Hex('different content\n') }
        }
      }
    );
    const mismatchPath = path.join(reqDir, 'mismatch-out.json');
    fs.writeFileSync(mismatchPath, `${JSON.stringify(mismatchRes, null, 2)}\n`, 'utf8');
    const subMismatch = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, mismatchPath], homeDir);
    assert.equal(subMismatch.status, 2, `Mismatched digest must exit 2, got ${subMismatch.status}`);
    assert.match(subMismatch.stderr, /digest|sha-?256|mismatch/i);
    assert.equal(read(proj, { homeDir }).revision, 2, 'No mutation on mismatched digest');

    // 4. Edited owner.json marker (source changed to "replay") -> exit 2, no mutation, scratch untouched.
    const ownerPath = path.join(d1.scratchDir, 'owner.json');
    const origOwnerRaw = fs.readFileSync(ownerPath, 'utf8');
    const editedOwner = JSON.parse(origOwnerRaw);
    editedOwner.source = 'replay';
    fs.writeFileSync(ownerPath, `${JSON.stringify(editedOwner, null, 2)}\n`, 'utf8');

    const validMatchingRes = makeLiveResult(
      run1,
      d1.key,
      c1,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { outputDigest: sha256Hex('finding output A\n') },
          revB: { outputDigest: sha256Hex('finding output B\n') }
        }
      }
    );
    const validMatchingPath = path.join(reqDir, 'valid-matching.json');
    fs.writeFileSync(validMatchingPath, `${JSON.stringify(validMatchingRes, null, 2)}\n`, 'utf8');
    const subEditedOwner = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, validMatchingPath], homeDir);
    assert.equal(subEditedOwner.status, 2, `Edited owner.json must exit 2, got ${subEditedOwner.status}`);
    assert.match(subEditedOwner.stderr, /source mismatch/i);
    assert.match(subEditedOwner.stderr, /owner marker/i);
    assert.match(
      subEditedOwner.stderr,
      /manual scratch recovery/i,
      'Owner-marker failure must direct to manual scratch recovery'
    );
    assert.doesNotMatch(
      subEditedOwner.stderr,
      /scratch cleanup refused/i,
      'Owner-marker failure on live submit must drop the "scratch cleanup refused" prefix'
    );
    assert.doesNotMatch(
      subEditedOwner.stderr,
      /attest-terminated/i,
      'Owner-marker failure on live submit must not direct to attest-terminated'
    );
    assert.equal(read(proj, { homeDir }).revision, 2, 'No mutation on edited owner.json');
    assert.equal(fs.existsSync(d1.scratchDir), true, 'Scratch must remain untouched on edited owner.json');

    // Exercise attest-terminated while owner.json has an edited source -> exits 1 without mutating state or scratch.
    const attEditedOwner = runCli(
      DISPATCH_SCRIPT,
      [proj, started.runId, '2', 'attest-terminated', d1.key, d1.nonce],
      homeDir
    );
    assert.equal(attEditedOwner.status, 1, `attest-terminated on edited owner.json must exit 1, got ${attEditedOwner.status}`);
    assert.match(attEditedOwner.stderr, /source mismatch/i);
    assert.equal(read(proj, { homeDir }).revision, 2);
    assert.equal(fs.existsSync(d1.scratchDir), true);

    // Missing owner.json also directs to manual scratch recovery without "scratch cleanup refused" or "attest-terminated".
    fs.unlinkSync(ownerPath);
    const subMissingOwner = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, validMatchingPath], homeDir);
    assert.equal(subMissingOwner.status, 2);
    assert.match(subMissingOwner.stderr, /missing owner marker/i);
    assert.match(subMissingOwner.stderr, /manual scratch recovery/i);
    assert.doesNotMatch(subMissingOwner.stderr, /scratch cleanup refused/i);
    assert.doesNotMatch(subMissingOwner.stderr, /attest-terminated/i);
    assert.equal(read(proj, { homeDir }).revision, 2);

    // Restore valid owner.json.
    fs.writeFileSync(ownerPath, origOwnerRaw, 'utf8');

    // 5. Failed reviewer claiming a non-null outputDigest that does not match outputs/<slot>.out -> exit 2, no mutation.
    fs.unlinkSync(d1.reviewers.find((r) => r.slot === 'revB').outputPath);
    const badFailDigestRes = makeLiveResult(
      run1,
      d1.key,
      c1,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'failed', reason: 'timeout', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { outputDigest: sha256Hex('finding output A\n') },
          revB: { exitCategory: 'timeout', outputDigest: sha256Hex('fabricated failed output') }
        }
      }
    );
    const badFailDigestPath = path.join(reqDir, 'bad-fail-digest.json');
    fs.writeFileSync(badFailDigestPath, `${JSON.stringify(badFailDigestRes, null, 2)}\n`, 'utf8');
    const subBadFailDigest = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, badFailDigestPath], homeDir);
    assert.equal(subBadFailDigest.status, 2, `Failed reviewer with missing non-null digest must exit 2`);
    assert.equal(read(proj, { homeDir }).revision, 2);

    // 6. Genuine failed reviewer with no output file and outputDigest: null succeeds after attest-terminated.
    const att1 = runCli(DISPATCH_SCRIPT, [proj, started.runId, '2', 'attest-terminated', d1.key, d1.nonce], homeDir);
    assert.equal(att1.status, 0, att1.stderr);
    const partialValidRes = makeLiveResult(
      run1,
      d1.key,
      c1,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'failed', reason: 'timeout', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { outputDigest: sha256Hex('finding output A\n') },
          revB: { exitCategory: 'timeout', outputDigest: null }
        }
      }
    );
    const partialValidPath = path.join(reqDir, 'partial-valid.json');
    fs.writeFileSync(partialValidPath, `${JSON.stringify(partialValidRes, null, 2)}\n`, 'utf8');
    const subPartialValid = runCli(SUBMIT_SCRIPT, [proj, started.runId, '2', d1.key, reqPath, partialValidPath], homeDir);
    assert.equal(subPartialValid.status, 0, subPartialValid.stderr);
    const spOut = JSON.parse(subPartialValid.stdout);
    assert.equal(spOut.state, 'partial');
    assert.equal(spOut.scratchRemoved, true);
    assert.equal(fs.existsSync(d1.scratchDir), false);

    // 7. Missing scratch directory completely -> exit 2, no mutation, points to interrupt.
    const d2Res = runCli(DISPATCH_SCRIPT, [proj, started.runId, '3', 'next', reqPath], homeDir);
    assert.equal(d2Res.status, 0, d2Res.stderr);
    const d2 = JSON.parse(d2Res.stdout);
    const c2 = loadCase(BUILTIN_CASES_ROOT, d2.caseId);
    const run2 = read(proj, { homeDir }).runs[0];

    fs.rmSync(d2.scratchDir, { recursive: true, force: true });
    const missingScratchRes = makeLiveResult(run2, d2.key, c2, [
      { id: 'revA', status: 'completed', findings: [] },
      { id: 'revB', status: 'completed', findings: [] }
    ]);
    const missingScratchPath = path.join(reqDir, 'missing-scratch.json');
    fs.writeFileSync(missingScratchPath, `${JSON.stringify(missingScratchRes, null, 2)}\n`, 'utf8');
    const subMissingScratch = runCli(
      SUBMIT_SCRIPT,
      [proj, started.runId, '4', d2.key, reqPath, missingScratchPath],
      homeDir
    );
    assert.equal(subMissingScratch.status, 2, `Missing scratch must exit 2, got ${subMissingScratch.status}`);
    assert.match(subMissingScratch.stderr, /scratch/i);
    assert.match(
      subMissingScratch.stderr,
      new RegExp(`dispatch\\.mjs ${proj} ${started.runId} 4 interrupt ${d2.key}`),
      'Missing scratch hint must direct to interrupt'
    );
    assert.doesNotMatch(
      subMissingScratch.stderr,
      /attest-terminated/i,
      'Missing scratch hint must not direct to attest-terminated'
    );
    assert.doesNotMatch(subMissingScratch.stderr, /scratch cleanup refused/i);
    assert.equal(read(proj, { homeDir }).revision, 4, 'No mutation when scratch is missing');
    assert.equal(read(proj, { homeDir }).runs[0].attempts.find((a) => a.key === d2.key).state, 'active');

    // Exercise attest-terminated with missing scratch -> exits 2 (cannot attest absent scratch), no mutation.
    const attMissingScratch = runCli(
      DISPATCH_SCRIPT,
      [proj, started.runId, '4', 'attest-terminated', d2.key, d2.nonce],
      homeDir
    );
    assert.equal(attMissingScratch.status, 2, `attest-terminated on missing scratch must exit 2, got ${attMissingScratch.status}`);
    assert.match(attMissingScratch.stderr, /does not exist/i);
    assert.equal(read(proj, { homeDir }).revision, 4);
    assert.equal(read(proj, { homeDir }).runs[0].attempts.find((a) => a.key === d2.key).state, 'active');

    // Close slot 2 via the hinted interrupt alone -> exits 0, state incomplete, scratchRemoved false.
    const int2 = runCli(DISPATCH_SCRIPT, [proj, started.runId, '4', 'interrupt', d2.key], homeDir);
    assert.equal(int2.status, 0, int2.stderr);
    const int2Out = JSON.parse(int2.stdout);
    assert.equal(int2Out.state, 'incomplete');
    assert.equal(int2Out.scratchRemoved, false);
    assert.equal(int2Out.revision, 5);

    const d3Res = runCli(DISPATCH_SCRIPT, [proj, started.runId, '5', 'next', reqPath], homeDir);
    assert.equal(d3Res.status, 0, d3Res.stderr);
    const d3 = JSON.parse(d3Res.stdout);
    const c3 = loadCase(BUILTIN_CASES_ROOT, d3.caseId);
    const run3 = read(proj, { homeDir }).runs[0];
    const att3 = runCli(DISPATCH_SCRIPT, [proj, started.runId, '6', 'attest-terminated', d3.key, d3.nonce], homeDir);
    assert.equal(att3.status, 0, att3.stderr);
    const allFailRes = makeLiveResult(
      run3,
      d3.key,
      c3,
      [
        { id: 'revA', status: 'failed', reason: 'timeout', findings: [] },
        { id: 'revB', status: 'failed', reason: 'unavailable', findings: [] }
      ],
      {
        receiptOverrides: {
          revA: { exitCategory: 'timeout', outputDigest: null },
          revB: { exitCategory: 'unavailable', outputDigest: null }
        }
      }
    );
    const allFailPath = path.join(reqDir, 'all-fail.json');
    fs.writeFileSync(allFailPath, `${JSON.stringify(allFailRes, null, 2)}\n`, 'utf8');
    const subAllFail = runCli(SUBMIT_SCRIPT, [proj, started.runId, '6', d3.key, reqPath, allFailPath], homeDir);
    assert.equal(subAllFail.status, 0, subAllFail.stderr);
    assert.equal(JSON.parse(subAllFail.stdout).state, 'failed');
    assert.equal(JSON.parse(subAllFail.stdout).scratchRemoved, true);
    assert.equal(fs.existsSync(d3.scratchDir), false);

    // 7b. Edited owner.json full recovery path: submit (exit 2, manual recovery hint) -> attest-terminated (exit 1) -> interrupt (exit 1, publishes incomplete, leaves scratch) -> manual removal -> next succeeds.
    const d4Res = runCli(DISPATCH_SCRIPT, [proj, started.runId, '7', 'next', reqPath], homeDir);
    assert.equal(d4Res.status, 0, d4Res.stderr);
    const d4 = JSON.parse(d4Res.stdout);
    const c4 = loadCase(BUILTIN_CASES_ROOT, d4.caseId);
    const run4 = read(proj, { homeDir }).runs[0];
    const d4Overrides = writeObservedOutputs(d4, { revA: 'out A4\n', revB: 'out B4\n' });
    const d4OwnerPath = path.join(d4.scratchDir, 'owner.json');
    const d4Owner = JSON.parse(fs.readFileSync(d4OwnerPath, 'utf8'));
    d4Owner.source = 'replay';
    fs.writeFileSync(d4OwnerPath, `${JSON.stringify(d4Owner, null, 2)}\n`, 'utf8');

    const d4ResObj = makeLiveResult(
      run4,
      d4.key,
      c4,
      [
        { id: 'revA', status: 'completed', findings: [] },
        { id: 'revB', status: 'completed', findings: [] }
      ],
      { receiptOverrides: d4Overrides }
    );
    const d4ResPath = path.join(reqDir, 'd4-edited-owner.json');
    fs.writeFileSync(d4ResPath, `${JSON.stringify(d4ResObj, null, 2)}\n`, 'utf8');
    const subD4Edited = runCli(SUBMIT_SCRIPT, [proj, started.runId, '8', d4.key, reqPath, d4ResPath], homeDir);
    assert.equal(subD4Edited.status, 2);
    assert.match(subD4Edited.stderr, /manual scratch recovery/i);
    assert.doesNotMatch(subD4Edited.stderr, /scratch cleanup refused/i);
    assert.doesNotMatch(subD4Edited.stderr, /attest-terminated/i);
    assert.equal(read(proj, { homeDir }).revision, 8);

    const attD4Edited = runCli(
      DISPATCH_SCRIPT,
      [proj, started.runId, '8', 'attest-terminated', d4.key, d4.nonce],
      homeDir
    );
    assert.equal(attD4Edited.status, 1);
    assert.match(attD4Edited.stderr, /source mismatch/i);
    assert.equal(read(proj, { homeDir }).revision, 8);

    const intD4Edited = runCli(DISPATCH_SCRIPT, [proj, started.runId, '8', 'interrupt', d4.key], homeDir);
    assert.equal(intD4Edited.status, 1);
    assert.match(intD4Edited.stderr, /source mismatch/i);
    const intD4Out = JSON.parse(intD4Edited.stdout);
    assert.equal(intD4Out.state, 'incomplete');
    assert.equal(intD4Out.scratchRemoved, false);
    assert.equal(intD4Out.revision, 9);
    assert.equal(fs.existsSync(d4.scratchDir), true, 'Unverified scratch must stay untouched on interrupt');

    // Manual scratch recovery (step 7) removes the unverified scratch directory so the next queued slot can proceed.
    fs.rmSync(d4.scratchDir, { recursive: true, force: true });
    const d5Res = runCli(DISPATCH_SCRIPT, [proj, started.runId, '9', 'next', reqPath], homeDir);
    assert.equal(d5Res.status, 0, d5Res.stderr);

    // 8. Finding 2 on submit.mjs: replay run with edited owner.json source ("live") blocks cleanup and leaves scratch intact.
    const repProj = 'proj-replay-src-32';
    const repReq = makeRequest(repProj, { source: 'replay' });
    const repReqPath = path.join(reqDir, 'rep-src-req.json');
    fs.writeFileSync(repReqPath, `${JSON.stringify(repReq, null, 2)}\n`, 'utf8');
    const rp = JSON.parse(runCli(RUN_SCRIPT, ['preview', repReqPath], homeDir).stdout);
    const rs = JSON.parse(runCli(RUN_SCRIPT, ['start', repReqPath, rp.termsDigest], homeDir).stdout);
    const rd = JSON.parse(runCli(DISPATCH_SCRIPT, [repProj, rs.runId, '1', 'next', repReqPath], homeDir).stdout);
    const repOwnerPath = path.join(rd.scratchDir, 'owner.json');
    const repOwner = JSON.parse(fs.readFileSync(repOwnerPath, 'utf8'));
    repOwner.source = 'live';
    fs.writeFileSync(repOwnerPath, `${JSON.stringify(repOwner, null, 2)}\n`, 'utf8');

    const subRepTampered = runCli(SUBMIT_SCRIPT, [repProj, rs.runId, '2', rd.key, repReqPath, 'REPLAY'], homeDir);
    assert.equal(subRepTampered.status, 1, `Edited replay owner.json must block cleanup with exit 1`);
    assert.match(subRepTampered.stderr, /source mismatch/i);
    assert.equal(JSON.parse(subRepTampered.stdout).scratchRemoved, false);
    assert.equal(fs.existsSync(rd.scratchDir), true, 'Tampered replay scratch must not be auto-deleted');

    // 9. execution.md documents nonempty outputs/<slot>.out verification, path override, origin-based reference lookup, case-specific recovery hints, and source-checked cleanup.
    const execText = fs.readFileSync(EXECUTION_DOC, 'utf8');
    assert.match(execText, /outputs\/<slot>\.out/);
    assert.match(execText, /nonempty/i);
    assert.match(execText, /exit(?:s|ed)? with code 2|exit code 2/i);
    assert.match(execText, /skip `attest-terminated`|directs the session to run `interrupt` only/i);
    assert.match(execText, /edited `owner\.json`/i);
    assert.match(execText, /`outputPath`[^\n]*as `<scratch file>`[^\n]*`stderrPath`/);
    assert.match(execText, /`promptPath`[^\n]*as `<prompt file>`/);
    assert.match(execText, /overrides the `mstack-vendors` step[^\n]*session scratch folder/i);
    assert.match(execText, /`cases\/<caseId>\/reference\.json`[^\n]*`builtin`/);
    assert.match(execText, /`historical\/<caseId>\/reference\.json`[^\n]*`historical`/);
    assert.match(execText, /`<root>\/<caseId>\/reference\.json`[^\n]*`local`/);

    const scoringText = fs.readFileSync(SCORING_DOC, 'utf8');
    assert.match(scoringText, /^4\.[^\n]*`reference\.json`[^\n]*`references\/execution\.md`/m);
    assert.doesNotMatch(scoringText, /^4\.[^\n]*cases\/<caseId>\/reference\.json/m);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
});
