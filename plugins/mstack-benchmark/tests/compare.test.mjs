import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  WORKSPACE_DISCLOSURE,
  freeze,
  loadRequestCases,
  sha256Hex
} from '../skills/mstack-benchmark/scripts/schedule.mjs';
import { update } from '../skills/mstack-benchmark/scripts/history.mjs';
import { claim } from '../skills/mstack-benchmark/scripts/attempts.mjs';
import { replay } from '../skills/mstack-benchmark/scripts/replay.mjs';
import { finish } from '../skills/mstack-benchmark/scripts/submit.mjs';
import { compare, renderComparisonMarkdown } from '../skills/mstack-benchmark/scripts/compare.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const SKILL_DIR = fs.realpathSync(path.resolve(HERE, '../skills/mstack-benchmark'));
const MANAGE_SCRIPT = path.join(SKILL_DIR, 'scripts', 'manage.mjs');
const COMPARE_CLI = path.join(SKILL_DIR, 'scripts', 'compare-cli.mjs');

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

// Test-only builder for a controlled live-shaped Standard run in memory (no import or relabelling path).
function buildControlledLiveStandardRun({
  split = 'holdout',
  preset = 'Standard',
  caseCount = 10,
  repetitions = 3,
  cleanCount = 2,
  rosterSize = 2,
  requireTokens = true,
  requireCost = true,
  requireElapsedMs = true,
  requireConfinement = false,
  behaviorFn = null
} = {}) {
  const cases = [];
  for (let i = 1; i <= caseCount; i += 1) {
    const isClean = i > caseCount - cleanCount;
    const caseId = `holdout-${String(i).padStart(2, '0')}`;
    const digest = sha256Hex(`controlled-case-${caseId}`);
    const reviewDigest = sha256Hex(`controlled-review-${caseId}`);
    const defects = isClean
      ? []
      : [
          {
            id: 'D1',
            severity: 'critical',
            location: 'index.mjs:1',
            trigger: 't1',
            expected: 'e1',
            observed: 'o1'
          },
          {
            id: 'D2',
            severity: 'high',
            location: 'index.mjs:2',
            trigger: 't2',
            expected: 'e2',
            observed: 'o2'
          }
        ];
    cases.push({
      caseId,
      caseVersion: 1,
      origin: 'local',
      split,
      difficulty: 'medium',
      digest,
      reviewDigest,
      isCleanControl: isClean,
      defectCount: defects.length,
      severityTotals: {
        critical: isClean ? 0 : 1,
        high: isClean ? 0 : 1,
        medium: 0,
        low: 0
      },
      defectIds: defects.map((d) => d.id),
      reference: {
        schemaVersion: 1,
        caseId,
        caseVersion: 1,
        defects
      }
    });
  }

  const rosterA = Array.from({ length: rosterSize }, (_, idx) => ({
    slot: `r${idx + 1}`,
    role: 'general',
    vendor: idx === 0 ? 'claude' : 'codex',
    modelVersion: idx === 0 ? 'model-a-1' : 'model-c-1',
    baseModel: idx === 0 ? 'model-a-1' : 'model-c-1',
    effort: 'medium'
  }));
  const rosterB = rosterA.map((row, idx) =>
    idx === 0
      ? { ...row, modelVersion: 'model-b-2', baseModel: 'model-b-2' }
      : { ...row }
  );

  const scheduledPerConfig = caseCount * repetitions;
  const totalScheduled = scheduledPerConfig * 2;
  const projectedCallsPerConfig = scheduledPerConfig * rosterSize;
  const projectedCalls = totalScheduled * rosterSize;

  const configurations = [
    {
      id: 'cfg-a',
      label: 'A',
      budget: null,
      skillVersions: { 'mstack-benchmark': '1.1.0' },
      scheduledAttemptCount: scheduledPerConfig,
      roster: rosterA
    },
    {
      id: 'cfg-b',
      label: 'B',
      budget: null,
      skillVersions: { 'mstack-benchmark': '1.1.0' },
      scheduledAttemptCount: scheduledPerConfig,
      roster: rosterB
    }
  ];

  let run = {
    schemaVersion: 1,
    id: 'run-20261213T120000Z-aaaa1111',
    createdAt: '2026-12-13T12:00:00.000Z',
    source: 'live',
    settings: {
      preset,
      explicitFull: preset === 'Full',
      factor: 'model',
      variedSlot: 'r1',
      repetitions,
      independentCaseCount: caseCount,
      scheduledAttemptsPerConfig: scheduledPerConfig,
      totalScheduledAttempts: totalScheduled,
      projectedReviewerCalls: projectedCalls,
      projectedReviewerCallsPerConfig: projectedCallsPerConfig,
      executionLayout: 'sequential',
      environment: 'linux-node26',
      budget: { maxCalls: projectedCalls, maxElapsedMs: null, maxTokens: null, maxCost: null },
      budgetCoverage: {
        scope: 'full_schedule',
        completeScheduleCovered: true,
        authorizedMaxCalls: projectedCalls,
        authorizedMaxCallsPerConfig: projectedCallsPerConfig,
        projectedCalls,
        projectedCallsPerConfig
      },
      evidenceRequirements: {
        requireTokens,
        requireCost,
        requireElapsedMs,
        requireConfinement,
        minCleanControls: 1,
        minDefectiveCases: 1
      },
      skillVersions: { 'mstack-benchmark': '1.1.0' },
      holdoutAttestation:
        split === 'holdout'
          ? {
              attestedUnseen: true,
              fixedBeforeTuning: true,
              attestedAt: '2026-12-13T11:00:00.000Z'
            }
          : null,
      workspaceDisclosure: WORKSPACE_DISCLOSURE,
      termsDigest: sha256Hex(`terms-${split}-${preset}-${caseCount}-${repetitions}`)
    },
    cases: cases.map(({ reference: _ref, ...summary }) => summary),
    configurations,
    attempts: []
  };

  let orderIndex = 0;
  for (let rep = 1; rep <= repetitions; rep += 1) {
    for (let c = 0; c < cases.length; c += 1) {
      const cObj = cases[c];
      for (const cfg of configurations) {
        const key = `${cfg.id}--${cObj.caseId}--${cObj.digest.slice(0, 12)}--r${rep}`;
        run.attempts.push({
          key,
          orderIndex,
          configurationId: cfg.id,
          caseId: cObj.caseId,
          caseVersion: 1,
          caseDigest: cObj.digest,
          reviewDigest: cObj.reviewDigest,
          repetition: rep,
          state: 'queued',
          nonce: null,
          startedAt: null,
          finishedAt: null,
          result: null,
          measurements: null,
          interventions: null,
          scoreDigests: null
        });
        orderIndex += 1;
      }
    }
  }

  const caseById = new Map(cases.map((c) => [c.caseId, c]));
  let tick = 1;
  for (const att of [...run.attempts]) {
    const cObj = caseById.get(att.caseId);
    const cfg = configurations.find((x) => x.id === att.configurationId);
    const startMs = Date.parse('2026-12-13T12:00:00.000Z') + tick * 20000;
    tick += 1;
    const startIso = new Date(startMs).toISOString();

    const custom = behaviorFn ? behaviorFn({ attempt: att, caseObj: cObj, config: cfg }) : null;
    if (custom?.leaveState === 'queued') {
      continue;
    }
    run = claim(run, att.key, { nowUtc: startIso });
    if (custom?.leaveState === 'active') {
      continue;
    }
    if (custom?.leaveState === 'incomplete') {
      const idx = run.attempts.findIndex((a) => a.key === att.key);
      run.attempts[idx].state = 'incomplete';
      run.attempts[idx].finishedAt = new Date(startMs + 1000).toISOString();
      continue;
    }

    const defaultReviewers = cfg.roster.map((row, rIdx) => {
      if (cObj.isCleanControl) {
        return { id: row.slot, status: 'completed', findings: [] };
      }
      if (cfg.id === 'cfg-a') {
        return {
          id: row.slot,
          status: 'completed',
          findings:
            rIdx === 0
              ? [{ id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' }]
              : []
        };
      }
      // cfg-b finds both D1 and D2 (higher detection, no critical loss).
      return {
        id: row.slot,
        status: 'completed',
        findings:
          rIdx === 0
            ? [
                { id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' },
                { id: 'f2', claimId: 'c2', disposition: 'matched', defectId: 'D2' }
              ]
            : [{ id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' }]
      };
    });

    const reviewers = custom?.reviewers ?? defaultReviewers;
    const revMeas = cfg.roster.map((row, rIdx) => {
      const rStart = new Date(startMs + rIdx * 3000).toISOString();
      const rEnd = new Date(startMs + rIdx * 3000 + 2000).toISOString();
      const subRev = reviewers.find((x) => x.id === row.slot);
      const customMeas = custom?.measurementsBySlot?.[row.slot] ?? {};
      return {
        id: row.slot,
        receipt: {
          type: 'live',
          vendor: row.vendor,
          modelVersion: row.modelVersion,
          effort: row.effort,
          role: row.role,
          slot: row.slot,
          caseDigest: cObj.digest,
          record: 'cross-vendor',
          startUtc: rStart,
          endUtc: rEnd,
          exitCategory: subRev.status === 'failed' ? 'timeout' : 'ok',
          outputDigest: subRev.status === 'failed' ? null : sha256Hex(`${att.key}-${row.slot}`),
          workspaceDisclosure: WORKSPACE_DISCLOSURE
        },
        startUtc: rStart,
        endUtc: rEnd,
        elapsedMs: 2000,
        tokens: 1000,
        cost: 0.02,
        costBasis: 'measured',
        measurementSource: 'client_reported',
        unavailableReasons: {},
        ...customMeas
      };
    });

    const resultPayload = {
      key: att.key,
      source: 'live',
      submission: {
        schemaVersion: 1,
        caseId: cObj.caseId,
        caseVersion: 1,
        expectedReviewers: cfg.roster.map((r) => r.slot),
        reviewers
      },
      measurements: {
        executionLayout: 'sequential',
        reviewers: revMeas
      },
      interventions: custom?.interventions ?? 0
    };

    run = finish(run, att.key, cObj, resultPayload, {
      nowUtc: new Date(startMs + 10000).toISOString()
    });
  }

  return run;
}

test('Compare only comparable evidence', () => {
  const homeDir = createTempDir('mstack-bench-33-home-');

  try {
    // 1. R4-S1: Approved live Standard holdout passes -> eligible (checkpoint only, unchanged default),
    // absolute + relative values present, schemaVersion 1, read-limit disclosure in reasons.
    const eligibleRun = buildControlledLiveStandardRun();
    const eligibleCmp = compare(eligibleRun);
    assert.equal(eligibleCmp.schemaVersion, 1);
    assert.equal(eligibleCmp.source, 'live');
    assert.equal(eligibleCmp.verdict, 'eligible');
    assert.ok(eligibleCmp.reasons.includes(WORKSPACE_DISCLOSURE));
    assert.ok(
      eligibleCmp.reasons.some((r) => /default unchanged|checkpoint only/i.test(r)),
      'Eligible verdict must disclose unchanged default and checkpoint-only scope'
    );
    assert.equal(eligibleCmp.coverage.expectedSlots, 60);
    assert.equal(eligibleCmp.coverage.observedSlots, 60);
    assert.equal(eligibleCmp.coverage.gridReconciled, true);
    assert.equal(eligibleCmp.coverage.rescoring.allIdentical, true);
    assert.equal(eligibleCmp.coverage.rescoring.checked, 60);
    assert.equal(eligibleCmp.configurations[0].scheduledAttemptCount, 30);
    assert.equal(eligibleCmp.configurations[1].scheduledAttemptCount, 30);

    // Detection: A found 1/2 per defective attempt (24/48 = 0.5), B found 2/2 (48/48 = 1.0).
    assert.equal(eligibleCmp.metrics.detection.absolute.a, 0.5);
    assert.equal(eligibleCmp.metrics.detection.absolute.b, 1.0);
    assert.equal(eligibleCmp.metrics.detection.delta, 0.5);
    assert.equal(eligibleCmp.metrics.detection.relative, 1.0);
    assert.equal(eligibleCmp.metrics.cleanFalseAlertRate.absolute.a, 0);
    assert.equal(eligibleCmp.metrics.cleanFalseAlertRate.absolute.b, 0);

    // Markdown output is deterministic and includes schemaVersion, disclosure, and relative gain.
    const md1 = renderComparisonMarkdown(eligibleCmp);
    const md2 = renderComparisonMarkdown(compare(eligibleRun));
    assert.equal(md1, md2);
    assert.match(md1, /Schema version: 1/);
    assert.match(md1, /eligible/i);
    assert.match(md1, /reads outside the workspace may still be possible/i);
    assert.match(md1, /100\.00%/);

    // 2. R4-S2: Zero baseline (A finds 0 defects) -> inconclusive, relative is null, no percentage claim.
    const zeroBaseRun = buildControlledLiveStandardRun({
      behaviorFn: ({ config, caseObj }) => {
        if (caseObj.isCleanControl) return null;
        if (config.id === 'cfg-a') {
          return {
            reviewers: config.roster.map((r) => ({ id: r.slot, status: 'completed', findings: [] }))
          };
        }
        return null;
      }
    });
    const zeroBaseCmp = compare(zeroBaseRun);
    assert.equal(zeroBaseCmp.verdict, 'inconclusive');
    assert.equal(zeroBaseCmp.metrics.detection.absolute.a, 0);
    assert.equal(zeroBaseCmp.metrics.detection.absolute.b, 1.0);
    assert.equal(zeroBaseCmp.metrics.detection.relative, null);
    assert.equal(zeroBaseCmp.metrics.detection.relativeUnavailableReason, 'zero_baseline');
    const zeroBaseMd = renderComparisonMarkdown(zeroBaseCmp);
    assert.match(zeroBaseMd, /unavailable|N\/A/i);
    assert.doesNotMatch(zeroBaseMd, /Relative detection gain:.*%/i);

    // 3. R4-S2: Tuning-only set -> inconclusive, relative is null, no percentage claim.
    const tuningOnlyRun = buildControlledLiveStandardRun({ split: 'tuning' });
    const tuningCmp = compare(tuningOnlyRun);
    assert.equal(tuningCmp.verdict, 'inconclusive');
    assert.equal(tuningCmp.metrics.detection.relative, null);
    assert.ok(tuningCmp.reasons.includes(WORKSPACE_DISCLOSURE));

    // 4. Missing required measures (requireTokens: true, tokens null) -> inconclusive, null + unavailable.
    const missingTokRun = buildControlledLiveStandardRun({
      requireTokens: true,
      behaviorFn: ({ config }) => ({
        measurementsBySlot: {
          [config.roster[0].slot]: {
            tokens: null,
            unavailableReasons: { tokens: 'unsupported' }
          }
        }
      })
    });
    const missingTokCmp = compare(missingTokRun);
    assert.equal(missingTokCmp.verdict, 'inconclusive');
    assert.equal(missingTokCmp.configurations[0].efficiency.tokens.total, null);
    assert.equal(missingTokCmp.configurations[0].efficiency.tokens.unavailableCount, 30);
    assert.ok(missingTokCmp.reasons.some((r) => /token/i.test(r)));

    // 5. R6-S2: Quick replay with 5 attempts per side and no tokens -> inconclusive, 5 per side, null tokens, disclosure present.
    const quickReq = {
      schemaVersion: 1,
      project: 'proj-quick-cmp',
      preset: 'Quick',
      explicitFull: false,
      source: 'replay',
      factor: 'model',
      configurations: [
        {
          id: 'cfg-a',
          label: 'A',
          roster: [{ slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'm-a', effort: 'medium' }]
        },
        {
          id: 'cfg-b',
          label: 'B',
          roster: [{ slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'm-b', effort: 'medium' }]
        }
      ],
      cases: QUICK_IDS.map((id) => ({ origin: 'builtin', id })),
      environment: 'linux-node26',
      executionLayout: 'sequential',
      budget: { maxCalls: 10, maxElapsedMs: null, maxTokens: null, maxCost: null },
      difficultyLabels: Object.fromEntries(QUICK_IDS.map((id) => [id, 'medium'])),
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
    const qCases = loadRequestCases(quickReq);
    let qRun = freeze(quickReq, qCases);
    for (const att of [...qRun.attempts]) {
      const cData = qCases.find((c) => c.caseId === att.caseId);
      qRun = claim(qRun, att.key);
      qRun = finish(qRun, att.key, cData, replay(qRun, att.key, cData));
    }
    const qCmp = compare(qRun);
    assert.equal(qCmp.schemaVersion, 1);
    assert.equal(qCmp.source, 'replay');
    assert.equal(qCmp.verdict, 'inconclusive');
    assert.equal(qCmp.configurations[0].scheduledAttemptCount, 5);
    assert.equal(qCmp.configurations[1].scheduledAttemptCount, 5);
    assert.equal(qCmp.configurations[0].efficiency.tokens.total, null);
    assert.equal(qCmp.configurations[1].efficiency.tokens.total, null);
    assert.ok(qCmp.reasons.includes(WORKSPACE_DISCLOSURE));

    // 6. Mixed failures (partial, failed, incomplete) remain visible, never erased by filtering.
    const mixedFailRun = buildControlledLiveStandardRun({
      behaviorFn: ({ attempt, config }) => {
        if (attempt.repetition === 1 && attempt.caseId === 'holdout-01' && config.id === 'cfg-b') {
          return {
            reviewers: [
              { id: 'r1', status: 'completed', findings: [] },
              { id: 'r2', status: 'failed', reason: 'timeout', findings: [] }
            ]
          };
        }
        if (attempt.repetition === 2 && attempt.caseId === 'holdout-02' && config.id === 'cfg-b') {
          return {
            reviewers: [
              { id: 'r1', status: 'failed', reason: 'timeout', findings: [] },
              { id: 'r2', status: 'failed', reason: 'unavailable', findings: [] }
            ]
          };
        }
        if (attempt.repetition === 3 && attempt.caseId === 'holdout-03' && config.id === 'cfg-a') {
          return { leaveState: 'incomplete' };
        }
        return null;
      }
    });
    const mixedCmp = compare(mixedFailRun);
    assert.equal(mixedCmp.verdict, 'inconclusive');
    assert.equal(mixedCmp.coverage.stateCounts.partial, 1);
    assert.equal(mixedCmp.coverage.stateCounts.failed, 1);
    assert.equal(mixedCmp.coverage.stateCounts.incomplete, 1);
    assert.equal(mixedCmp.coverage.failedRows.length, 3);
    assert.ok(mixedCmp.configurations[1].reliability.reviewerFailureRate > 0);
    assert.ok(mixedCmp.configurations[1].reliability.completionRate < 1);

    // 7. Changed settings (mismatched executionLayout) -> hard failure (below target).
    const changedLayoutRun = structuredClone(eligibleRun);
    changedLayoutRun.attempts[0].measurements.executionLayout = 'parallel';
    const changedLayoutCmp = compare(changedLayoutRun);
    assert.equal(changedLayoutCmp.verdict, 'below target');
    assert.equal(changedLayoutCmp.coverage.layoutMatched, false);

    // 8. Duplicate slot in grid -> grid reconciliation fails (below target).
    const dupGridRun = structuredClone(eligibleRun);
    dupGridRun.attempts[1] = structuredClone(dupGridRun.attempts[0]);
    const dupGridCmp = compare(dupGridRun);
    assert.equal(dupGridCmp.verdict, 'below target');
    assert.equal(dupGridCmp.coverage.gridReconciled, false);

    // 9. Identical rescoring check without reopening case packs: unequal recorded digests -> below target.
    const badRescoreRun = structuredClone(eligibleRun);
    badRescoreRun.attempts[0].scoreDigests = {
      first: sha256Hex('digest-a'),
      second: sha256Hex('digest-b'),
      equal: true // Even if flag is tampered, comparing first vs second catches it!
    };
    const badRescoreCmp = compare(badRescoreRun);
    assert.equal(badRescoreCmp.verdict, 'below target');
    assert.equal(badRescoreCmp.coverage.rescoring.allIdentical, false);
    assert.equal(badRescoreCmp.coverage.rescoring.mismatched, 1);

    // 10. Partial false alerts on clean control -> demonstrated regression (below target), applied before insufficiency!
    const partialFalseAlertRun = buildControlledLiveStandardRun({
      requireTokens: true,
      behaviorFn: ({ attempt, config, caseObj }) => {
        if (caseObj.isCleanControl && config.id === 'cfg-b' && attempt.repetition === 1) {
          return {
            reviewers: [
              {
                id: 'r1',
                status: 'completed',
                findings: [{ id: 'f1', claimId: 'fp-1', disposition: 'false' }]
              },
              { id: 'r2', status: 'failed', reason: 'timeout', findings: [] }
            ],
            measurementsBySlot: {
              r1: { tokens: null, unavailableReasons: { tokens: 'unavailable' } }
            }
          };
        }
        return null;
      }
    });
    const pfaCmp = compare(partialFalseAlertRun);
    assert.equal(pfaCmp.verdict, 'below target');
    assert.ok(pfaCmp.configurations[1].quality.cleanControl.flagged >= 1);
    assert.ok(pfaCmp.metrics.cleanFalseAlertRate.absolute.b > pfaCmp.metrics.cleanFalseAlertRate.absolute.a);

    // 11. Unequal critical detection (B loses a critical hit even with missing tokens) -> below target!
    const critLossRun = buildControlledLiveStandardRun({
      requireTokens: true,
      behaviorFn: ({ attempt, config, caseObj }) => {
        if (!caseObj.isCleanControl && config.id === 'cfg-b' && attempt.caseId === 'holdout-01') {
          return {
            reviewers: [
              {
                id: 'r1',
                status: 'completed',
                // Misses D1 (critical), finds only D2 (high).
                findings: [{ id: 'f1', claimId: 'c2', disposition: 'matched', defectId: 'D2' }]
              },
              { id: 'r2', status: 'completed', findings: [] }
            ],
            measurementsBySlot: {
              r1: { tokens: null, unavailableReasons: { tokens: 'unavailable' } }
            }
          };
        }
        return null;
      }
    });
    const critLossCmp = compare(critLossRun);
    assert.equal(critLossCmp.verdict, 'below target');
    assert.ok(critLossCmp.reasons.some((r) => /critical/i.test(r)));

    // 12. Two shared hits split between reviewers give zero team gain (0% relative gain).
    const splitTeamRun = buildControlledLiveStandardRun({
      behaviorFn: ({ config, caseObj }) => {
        if (caseObj.isCleanControl) return null;
        if (config.id === 'cfg-a') {
          // Both R1 and R2 find D1 and D2 -> team hits = 2, uniqueByReviewer = { r1: [], r2: [] }.
          return {
            reviewers: [
              {
                id: 'r1',
                status: 'completed',
                findings: [
                  { id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' },
                  { id: 'f2', claimId: 'c2', disposition: 'matched', defectId: 'D2' }
                ]
              },
              {
                id: 'r2',
                status: 'completed',
                findings: [
                  { id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' },
                  { id: 'f2', claimId: 'c2', disposition: 'matched', defectId: 'D2' }
                ]
              }
            ]
          };
        }
        // In B, R1 finds D1 and R2 finds D2 -> team hits STILL = 2, uniqueByReviewer = { r1: ['D1'], r2: ['D2'] }.
        return {
          reviewers: [
            {
              id: 'r1',
              status: 'completed',
              findings: [{ id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'D1' }]
            },
            {
              id: 'r2',
              status: 'completed',
              findings: [{ id: 'f1', claimId: 'c2', disposition: 'matched', defectId: 'D2' }]
            }
          ]
        };
      }
    });
    const splitCmp = compare(splitTeamRun);
    assert.equal(splitCmp.verdict, 'eligible');
    assert.equal(splitCmp.metrics.detection.delta, 0);
    assert.equal(splitCmp.metrics.detection.relative, 0);
    assert.equal(splitCmp.configurations[0].quality.attribution.r1, 0);
    assert.equal(splitCmp.configurations[1].quality.attribution.r1, 24);
    assert.equal(splitCmp.configurations[1].quality.attribution.r2, 24);

    // 13. CLI: compare-cli.mjs renders JSON (exit 0 for eligible, exit 1 for incomplete/inconclusive),
    // renders Markdown, and rejects lookup of a run deleted via manage.mjs (exit 2).
    const proj = 'proj-compare-cli-33';
    update(proj, 0, (p) => ({ ...p, runs: [eligibleRun, qRun] }), { homeDir });

    const cliJsonEligible = runCli(COMPARE_CLI, [proj, eligibleRun.id, 'json'], homeDir);
    assert.equal(cliJsonEligible.status, 0, cliJsonEligible.stderr);
    const parsedCli = JSON.parse(cliJsonEligible.stdout);
    assert.equal(parsedCli.schemaVersion, 1);
    assert.equal(parsedCli.verdict, 'eligible');
    assert.ok(parsedCli.reasons.includes(WORKSPACE_DISCLOSURE));

    const cliMdReplay = runCli(COMPARE_CLI, [proj, qRun.id, 'markdown'], homeDir);
    assert.equal(cliMdReplay.status, 1, 'Incomplete/inconclusive comparison exits 1 with full report on stdout');
    assert.match(cliMdReplay.stdout, /Schema version: 1/);
    assert.match(cliMdReplay.stdout, /inconclusive/i);
    assert.match(cliMdReplay.stdout, /reads outside the workspace may still be possible/i);

    // Delete qRun via manage.mjs and confirm compare-cli rejects lookup with exit 2.
    const delRes = runCli(MANAGE_SCRIPT, [proj, 'delete', qRun.id, '1', qRun.id], homeDir);
    assert.equal(delRes.status, 0, delRes.stderr);

    const lookupDeleted = runCli(COMPARE_CLI, [proj, qRun.id, 'json'], homeDir);
    assert.equal(lookupDeleted.status, 2);
    assert.equal(lookupDeleted.stdout, '');
    assert.match(lookupDeleted.stderr, /not found/i);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('Regression: compare enforces roster/receipt identity, suppresses relative gains on insufficient proof, and matches clean denominators', () => {
  const eligibleRun = buildControlledLiveStandardRun();

  // 1. Codex 4: Mutating stored model in configurations so A and B no longer form a valid matched pair -> below target.
  const badPairRun = structuredClone(eligibleRun);
  badPairRun.configurations[1].roster[0].modelVersion = badPairRun.configurations[0].roster[0].modelVersion;
  badPairRun.configurations[1].roster[0].baseModel = badPairRun.configurations[0].roster[0].baseModel;
  const badPairCmp = compare(badPairRun);
  assert.equal(badPairCmp.verdict, 'below target');
  assert.equal(badPairCmp.metrics.detection.relative, null);

  // 2. Codex 4: Emptying attempt.measurements.reviewers -> below target.
  const emptyMeasRevRun = structuredClone(eligibleRun);
  emptyMeasRevRun.attempts[0].measurements.reviewers = [];
  const emptyMeasRevCmp = compare(emptyMeasRevRun);
  assert.equal(emptyMeasRevCmp.verdict, 'below target');
  assert.equal(emptyMeasRevCmp.coverage.receiptIntegrityOk, false);

  // 3. Codex 4: Changing a live receipt's modelVersion, vendor, role, effort, slot, caseDigest, or exitCategory -> below target.
  const receiptMutations = [
    (r) => { r.modelVersion = 'wrong-model-9'; },
    (r) => { r.vendor = 'antigravity'; },
    (r) => { r.role = 'specialist'; },
    (r) => { r.effort = 'high'; },
    (r) => { r.slot = 'r9'; },
    (r) => { r.caseDigest = sha256Hex('other-case'); },
    (r) => { r.exitCategory = 'timeout'; }
  ];
  for (const mutate of receiptMutations) {
    const mutatedRun = structuredClone(eligibleRun);
    mutate(mutatedRun.attempts[0].measurements.reviewers[0].receipt);
    const cmp = compare(mutatedRun);
    assert.equal(cmp.verdict, 'below target');
    assert.equal(cmp.coverage.receiptIntegrityOk, false);
    assert.equal(cmp.metrics.detection.relative, null);
  }

  // 4. Codex 4: Mismatched attempt.state vs attempt.result.status -> below target.
  const badStatusRun = structuredClone(eligibleRun);
  badStatusRun.attempts[0].result.status = 'partial';
  assert.equal(compare(badStatusRun).verdict, 'below target');

  // 5. Codex 4: When required tokens are missing, verdict is inconclusive AND EVERY relative gain is suppressed (null)!
  const missingTokRun = buildControlledLiveStandardRun({
    requireTokens: true,
    behaviorFn: ({ config }) => ({
      measurementsBySlot: {
        [config.roster[0].slot]: {
          tokens: null,
          unavailableReasons: { tokens: 'unsupported' }
        }
      }
    })
  });
  const missingTokCmp = compare(missingTokRun);
  assert.equal(missingTokCmp.verdict, 'inconclusive');
  assert.equal(missingTokCmp.metrics.detection.relative, null, 'Detection relative gain must be null on insufficient proof');
  assert.equal(missingTokCmp.metrics.elapsedMs.relative, null);
  assert.equal(missingTokCmp.metrics.tokens.relative, null);
  assert.equal(missingTokCmp.metrics.cost.relative, null);

  // Proven regression keeps below target precedence even when tokens are missing, while suppressing relative gains.
  const critLossMissingTok = buildControlledLiveStandardRun({
    requireTokens: true,
    behaviorFn: ({ attempt, config, caseObj }) => {
      if (!caseObj.isCleanControl && config.id === 'cfg-b' && attempt.caseId === 'holdout-01') {
        return {
          reviewers: [
            { id: 'r1', status: 'completed', findings: [{ id: 'f1', claimId: 'c2', disposition: 'matched', defectId: 'D2' }] },
            { id: 'r2', status: 'completed', findings: [] }
          ],
          measurementsBySlot: { r1: { tokens: null, unavailableReasons: { tokens: 'unavailable' } } }
        };
      }
      return null;
    }
  });
  const critMissingCmp = compare(critLossMissingTok);
  assert.equal(critMissingCmp.verdict, 'below target');
  assert.equal(critMissingCmp.metrics.detection.relative, null);

  // 6. Codex 4: Matched clean comparison denominators while independent observations remain visible.
  const unmatchedCleanRun = buildControlledLiveStandardRun({
    repetitions: 1,
    cleanCount: 3,
    caseCount: 5,
    preset: 'Quick',
    behaviorFn: ({ attempt, config }) => {
      // holdout-03 (clean): A complete clean, B all-failed (excluded).
      if (attempt.caseId === 'holdout-03' && config.id === 'cfg-b') {
        return {
          reviewers: [
            { id: 'r1', status: 'failed', reason: 'timeout', findings: [] },
            { id: 'r2', status: 'failed', reason: 'timeout', findings: [] }
          ]
        };
      }
      // holdout-04 (clean): A all-failed (excluded), B complete with 1 false alert (flagged).
      if (attempt.caseId === 'holdout-04' && config.id === 'cfg-a') {
        return {
          reviewers: [
            { id: 'r1', status: 'failed', reason: 'timeout', findings: [] },
            { id: 'r2', status: 'failed', reason: 'timeout', findings: [] }
          ]
        };
      }
      if (attempt.caseId === 'holdout-04' && config.id === 'cfg-b') {
        return {
          reviewers: [
            { id: 'r1', status: 'completed', findings: [{ id: 'f1', claimId: 'fp1', disposition: 'false' }] },
            { id: 'r2', status: 'completed', findings: [] }
          ]
        };
      }
      // holdout-05 (clean): BOTH A and B complete clean (the ONLY matched clean pair!).
      return null;
    }
  });
  const uCmp = compare(unmatchedCleanRun);
  // Independent configuration observations stay visible (each has 2 eligible clean attempts; B has 1 flagged).
  assert.equal(uCmp.configurations[0].quality.cleanControl.eligible, 2);
  assert.equal(uCmp.configurations[0].quality.cleanControl.flagged, 0);
  assert.equal(uCmp.configurations[1].quality.cleanControl.eligible, 2);
  assert.equal(uCmp.configurations[1].quality.cleanControl.flagged, 1);
  // Paired comparison uses strictly matched clean denominators (only holdout-05 is eligible on both sides).
  assert.equal(uCmp.metrics.cleanFalseAlertRate.eligible.a, 1);
  assert.equal(uCmp.metrics.cleanFalseAlertRate.eligible.b, 1);
  assert.equal(uCmp.metrics.cleanFalseAlertRate.flagged.a, 0);
  assert.equal(uCmp.metrics.cleanFalseAlertRate.flagged.b, 0);
  assert.equal(uCmp.metrics.cleanFalseAlertRate.absolute.a, 0);
  assert.equal(uCmp.metrics.cleanFalseAlertRate.absolute.b, 0);
});
