import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BUILTIN_CASES_ROOT,
  BUILTIN_HISTORICAL_ROOT,
  loadCase
} from '../skills/mstack-benchmark/scripts/case-pack.mjs';
import { InputError } from '../skills/mstack-benchmark/scripts/validate-input.mjs';
import {
  WORKSPACE_DISCLOSURE,
  computePreview,
  freeze,
  loadRequestCases
} from '../skills/mstack-benchmark/scripts/schedule.mjs';

const ORIGINAL_IDS = [
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
];

const HISTORICAL_IDS = [
  '06-pool',
  '07-round',
  '08-inventory',
  '09-copy',
  '10-phase'
];

function createTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function writeLocalCase(rootDir, caseId, variantIndex, options = {}) {
  const caseDir = path.join(rootDir, caseId);
  fs.mkdirSync(path.join(caseDir, 'before'), { recursive: true });

  const clean = Boolean(options.clean);
  const beforeSource =
    options.beforeSource ??
    `export function compute_${variantIndex}(value) {\n  return value + ${variantIndex};\n}\n`;
  const diffSource =
    options.diffSource ??
    [
      'diff --git before/index.mjs after/index.mjs',
      'index 1111111..2222222 100644',
      '--- before/index.mjs',
      '+++ after/index.mjs',
      '@@ -1,3 +1,3 @@',
      ` export function compute_${variantIndex}(value) {`,
      `-  return value + ${variantIndex};`,
      `+  return value + ${variantIndex + 100};`,
      ' }',
      ''
    ].join('\n');

  const caseJson = {
    schemaVersion: 1,
    caseId,
    caseVersion: 1,
    title: `Local case ${caseId}`,
    task: 'Review change.diff against before/index.mjs for regressions.'
  };

  const referenceJson = {
    schemaVersion: 1,
    caseId,
    caseVersion: 1,
    defects: clean
      ? []
      : [
          {
            id: 'D1',
            severity: variantIndex % 3 === 0 ? 'critical' : 'high',
            location: 'index.mjs:2',
            trigger: `input ${variantIndex}`,
            expected: `value + ${variantIndex}`,
            observed: `value + ${variantIndex + 100}`
          }
        ]
  };

  fs.writeFileSync(path.join(caseDir, 'case.json'), `${JSON.stringify(caseJson, null, 2)}\n`);
  fs.writeFileSync(path.join(caseDir, 'before', 'index.mjs'), beforeSource);
  fs.writeFileSync(path.join(caseDir, 'change.diff'), diffSource);
  fs.writeFileSync(
    path.join(caseDir, 'reference.json'),
    `${JSON.stringify(referenceJson, null, 2)}\n`
  );
  return caseDir;
}

function makeDifficultyMap(caseSpecs) {
  const labels = {};
  for (let i = 0; i < caseSpecs.length; i += 1) {
    labels[caseSpecs[i].id] = i % 2 === 0 ? 'medium' : 'hard';
  }
  return labels;
}

function makeStandardCaseSpecs() {
  return [
    ...ORIGINAL_IDS.map((id) => ({ origin: 'builtin', id })),
    ...HISTORICAL_IDS.map((id) => ({ origin: 'historical', id }))
  ];
}

function makeQuickCaseSpecs() {
  return ORIGINAL_IDS.map((id) => ({ origin: 'builtin', id }));
}

function makeBaseRequest(overrides = {}) {
  const cases = overrides.cases ?? makeStandardCaseSpecs();
  return {
    schemaVersion: 1,
    project: 'proj-alpha',
    preset: 'Standard',
    explicitFull: false,
    source: 'replay',
    factor: 'model',
    configurations: [
      {
        id: 'cfg-a',
        label: 'Baseline',
        budget: { maxCalls: 60, maxElapsedMs: 600000, maxTokens: null, maxCost: null },
        roster: [
          {
            slot: 'r1',
            role: 'general',
            vendor: 'claude',
            modelVersion: 'model-a-1',
            effort: 'medium'
          },
          {
            slot: 'r2',
            role: 'general',
            vendor: 'codex',
            modelVersion: 'model-shared-1',
            effort: 'medium'
          }
        ]
      },
      {
        id: 'cfg-b',
        label: 'Candidate',
        budget: { maxCalls: 60, maxElapsedMs: 600000, maxTokens: null, maxCost: null },
        roster: [
          {
            slot: 'r1',
            role: 'general',
            vendor: 'claude',
            modelVersion: 'model-b-2',
            effort: 'medium'
          },
          {
            slot: 'r2',
            role: 'general',
            vendor: 'codex',
            modelVersion: 'model-shared-1',
            effort: 'medium'
          }
        ]
      }
    ],
    cases,
    environment: 'linux-node26',
    executionLayout: 'sequential',
    budget: { maxCalls: 120, maxElapsedMs: 1200000, maxTokens: null, maxCost: null },
    difficultyLabels: makeDifficultyMap(cases),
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
    skillVersions: {
      'mstack-benchmark': '1.1.0',
      'mstack-vendors': '1.0.0'
    },
    ...overrides
  };
}

test('Freeze matched configurations and limits', () => {
  const tmpDir = createTempDir('mstack-schedule-test-');

  try {
    // 1. Standard run: two configurations with 30 slots each (60 total), 10 independent cases.
    const stdReq = makeBaseRequest();
    const stdCases = loadRequestCases(stdReq);
    assert.equal(stdCases.length, 10);

    const stdRun = freeze(stdReq, stdCases);
    assert.equal(stdRun.schemaVersion, 1);
    assert.equal(stdRun.source, 'replay');
    assert.match(stdRun.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(stdRun.settings.preset, 'Standard');
    assert.equal(stdRun.settings.repetitions, 3);
    assert.equal(stdRun.settings.independentCaseCount, 10);
    assert.equal(stdRun.settings.scheduledAttemptsPerConfig, 30);
    assert.equal(stdRun.settings.totalScheduledAttempts, 60);
    assert.equal(stdRun.settings.projectedReviewerCalls, 120);
    assert.equal(stdRun.settings.variedSlot, 'r1');
    assert.deepEqual(stdRun.settings.skillVersions, {
      'mstack-benchmark': '1.1.0',
      'mstack-vendors': '1.0.0'
    });
    assert.equal(stdRun.cases.length, 10);
    assert.equal(stdRun.configurations.length, 2);
    assert.equal(stdRun.attempts.length, 60);

    const cfgASlots = stdRun.attempts.filter((a) => a.configurationId === 'cfg-a');
    const cfgBSlots = stdRun.attempts.filter((a) => a.configurationId === 'cfg-b');
    assert.equal(cfgASlots.length, 30);
    assert.equal(cfgBSlots.length, 30);

    // Every slot initialized before dispatch with case version, digests, repetition, and queued state.
    const keys = new Set();
    for (const slot of stdRun.attempts) {
      assert.equal(slot.caseVersion, 1);
      assert.equal(slot.state, 'queued');
      assert.equal(slot.result, null);
      assert.equal(slot.measurements, null);
      assert.equal(slot.interventions, null);
      assert.equal(slot.nonce, null);
      assert.match(slot.caseDigest, /^[a-f0-9]{64}$/);
      assert.match(slot.reviewDigest, /^[a-f0-9]{64}$/);
      assert.ok(!keys.has(slot.key), `Duplicate attempt key ${slot.key}`);
      keys.add(slot.key);
    }

    // Separate per-configuration records hold models, effort, skill versions, and scheduled count.
    for (const cfg of stdRun.configurations) {
      assert.equal(cfg.scheduledAttemptCount, 30);
      assert.deepEqual(cfg.skillVersions, {
        'mstack-benchmark': '1.1.0',
        'mstack-vendors': '1.0.0'
      });
      assert.equal(cfg.roster.length, 2);
      assert.ok(cfg.roster[0].modelVersion);
      assert.equal(cfg.roster[0].effort, 'medium');
    }

    // Verify A/B order alternates per case and repetition.
    const pairFirstConfig = [];
    for (let i = 0; i < stdRun.attempts.length; i += 2) {
      assert.equal(stdRun.attempts[i].caseId, stdRun.attempts[i + 1].caseId);
      assert.equal(stdRun.attempts[i].repetition, stdRun.attempts[i + 1].repetition);
      assert.notEqual(
        stdRun.attempts[i].configurationId,
        stdRun.attempts[i + 1].configurationId
      );
      pairFirstConfig.push(stdRun.attempts[i].configurationId);
    }
    const aFirstCount = pairFirstConfig.filter((id) => id === 'cfg-a').length;
    const bFirstCount = pairFirstConfig.filter((id) => id === 'cfg-b').length;
    assert.equal(aFirstCount, 15);
    assert.equal(bFirstCount, 15);
    // For case 0: rep 1 starts cfg-a, rep 2 starts cfg-b, rep 3 starts cfg-a.
    const case0Pairs = [];
    for (let i = 0; i < stdRun.attempts.length; i += 2) {
      if (stdRun.attempts[i].caseId === ORIGINAL_IDS[0]) {
        case0Pairs.push(stdRun.attempts[i].configurationId);
      }
    }
    assert.deepEqual(case0Pairs, ['cfg-a', 'cfg-b', 'cfg-a']);

    // Verify no raw case metadata (title, task, defect prose, or local root paths) is retained.
    const serializedStd = JSON.stringify(stdRun);
    assert.ok(!serializedStd.includes(BUILTIN_CASES_ROOT));
    assert.ok(!serializedStd.includes(BUILTIN_HISTORICAL_ROOT));
    for (const frozenCase of stdRun.cases) {
      assert.equal(Object.hasOwn(frozenCase, 'title'), false);
      assert.equal(Object.hasOwn(frozenCase, 'task'), false);
      assert.equal(Object.hasOwn(frozenCase, 'root'), false);
      assert.equal(Object.hasOwn(frozenCase, 'reference'), false);
      assert.equal(frozenCase.split, 'tuning');
    }

    // 2. Quick runs 5 cases once (10 slots total across pair, 5 per config) and keeps live distinct.
    const quickCasesSpec = makeQuickCaseSpecs();
    const quickReq = makeBaseRequest({
      preset: 'Quick',
      source: 'live',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec)
    });
    const quickCases = loadRequestCases(quickReq);
    const quickRun = freeze(quickReq, quickCases);
    assert.equal(quickRun.source, 'live');
    assert.equal(quickRun.settings.preset, 'Quick');
    assert.equal(quickRun.settings.repetitions, 1);
    assert.equal(quickRun.settings.independentCaseCount, 5);
    assert.equal(quickRun.settings.scheduledAttemptsPerConfig, 5);
    assert.equal(quickRun.settings.totalScheduledAttempts, 10);
    assert.equal(quickRun.attempts.length, 10);
    assert.equal(quickRun.attempts.filter((a) => a.configurationId === 'cfg-a').length, 5);
    assert.equal(quickRun.attempts.filter((a) => a.configurationId === 'cfg-b').length, 5);

    // 3. Explicit Full on 30 distinct validated cases three times each (180 slots across pair).
    const fullRoot = path.join(tmpDir, 'full-pack');
    fs.mkdirSync(fullRoot, { recursive: true });
    const fullSpecs = [];
    for (let i = 1; i <= 30; i += 1) {
      const id = `local-case-${String(i).padStart(2, '0')}`;
      writeLocalCase(fullRoot, id, i, { clean: i === 30 });
      fullSpecs.push({ origin: 'local', id, root: fullRoot });
    }
    const fullReq = makeBaseRequest({
      preset: 'Full',
      explicitFull: true,
      cases: fullSpecs,
      difficultyLabels: makeDifficultyMap(fullSpecs),
      budget: { maxCalls: 360, maxElapsedMs: 1200000, maxTokens: null, maxCost: null },
      configurations: makeBaseRequest().configurations.map((cfg) => ({
        ...cfg,
        budget: { maxCalls: 180, maxElapsedMs: 600000, maxTokens: null, maxCost: null }
      }))
    });
    const fullCases = loadRequestCases(fullReq);
    const fullRun = freeze(fullReq, fullCases);
    assert.equal(fullRun.settings.preset, 'Full');
    assert.equal(fullRun.settings.explicitFull, true);
    assert.equal(fullRun.settings.repetitions, 3);
    assert.equal(fullRun.settings.independentCaseCount, 30);
    assert.equal(fullRun.settings.scheduledAttemptsPerConfig, 90);
    assert.equal(fullRun.settings.totalScheduledAttempts, 180);
    assert.equal(fullRun.attempts.length, 180);
    assert.equal(fullRun.attempts.filter((a) => a.configurationId === 'cfg-a').length, 90);
    assert.equal(fullRun.attempts.filter((a) => a.configurationId === 'cfg-b').length, 90);
    assert.ok(!JSON.stringify(fullRun).includes(fullRoot), 'Local root path must not persist');

    // 4. Refuse implied Full (explicitFull false or missing).
    const impliedFullReq = makeBaseRequest({
      preset: 'Full',
      explicitFull: false,
      cases: fullSpecs,
      difficultyLabels: makeDifficultyMap(fullSpecs)
    });
    assert.throws(() => freeze(impliedFullReq, fullCases), InputError);

    // 5. Refuse wrong counts for Quick, Standard, and Full.
    const wrongQuickSpecs = quickCasesSpec.slice(0, 4);
    const wrongQuickReq = makeBaseRequest({
      preset: 'Quick',
      cases: wrongQuickSpecs,
      difficultyLabels: makeDifficultyMap(wrongQuickSpecs)
    });
    assert.throws(
      () => freeze(wrongQuickReq, quickCases.slice(0, 4)),
      InputError
    );

    const wrongStdSpecs = makeStandardCaseSpecs().slice(0, 9);
    const wrongStdReq = makeBaseRequest({
      preset: 'Standard',
      cases: wrongStdSpecs,
      difficultyLabels: makeDifficultyMap(wrongStdSpecs)
    });
    assert.throws(
      () => freeze(wrongStdReq, stdCases.slice(0, 9)),
      InputError
    );

    const wrongFullSpecs = fullSpecs.slice(0, 29);
    const wrongFullReq = makeBaseRequest({
      preset: 'Full',
      explicitFull: true,
      cases: wrongFullSpecs,
      difficultyLabels: makeDifficultyMap(wrongFullSpecs)
    });
    assert.throws(
      () => freeze(wrongFullReq, fullCases.slice(0, 29)),
      InputError
    );

    // 6. Refuse duplicate case IDs.
    const dupSpecs = [
      quickCasesSpec[0],
      quickCasesSpec[1],
      quickCasesSpec[2],
      quickCasesSpec[3],
      quickCasesSpec[0]
    ];
    const dupReq = makeBaseRequest({
      preset: 'Quick',
      cases: dupSpecs,
      difficultyLabels: makeDifficultyMap(quickCasesSpec.slice(0, 4))
    });
    assert.throws(
      () =>
        freeze(dupReq, [
          quickCases[0],
          quickCases[1],
          quickCases[2],
          quickCases[3],
          quickCases[0]
        ]),
      InputError
    );

    // 7. Refuse padding by renamed copies (distinct caseId/case.json, identical review files).
    const padRoot = path.join(tmpDir, 'pad-pack');
    fs.mkdirSync(padRoot, { recursive: true });
    writeLocalCase(padRoot, 'pad-1', 501);
    writeLocalCase(padRoot, 'pad-2', 502);
    writeLocalCase(padRoot, 'pad-3', 503);
    writeLocalCase(padRoot, 'pad-4', 504);
    const sharedBefore = fs.readFileSync(path.join(padRoot, 'pad-1', 'before', 'index.mjs'), 'utf8');
    const sharedDiff = fs.readFileSync(path.join(padRoot, 'pad-1', 'change.diff'), 'utf8');
    writeLocalCase(padRoot, 'pad-1-renamed-copy', 505, {
      beforeSource: sharedBefore,
      diffSource: sharedDiff
    });
    const padSpecs = ['pad-1', 'pad-2', 'pad-3', 'pad-4', 'pad-1-renamed-copy'].map((id) => ({
      origin: 'local',
      id,
      root: padRoot
    }));
    const padReq = makeBaseRequest({
      preset: 'Quick',
      cases: padSpecs,
      difficultyLabels: makeDifficultyMap(padSpecs)
    });
    const padCases = loadRequestCases(padReq);
    assert.throws(() => freeze(padReq, padCases), InputError);

    // 8. Refuse two changed factors (model + effort, or two slots changed).
    const twoFactorReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      factor: 'model',
      configurations: [
        {
          id: 'cfg-a',
          label: 'A',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'low' }
          ]
        },
        {
          id: 'cfg-b',
          label: 'B',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'high' }
          ]
        }
      ]
    });
    assert.throws(() => freeze(twoFactorReq, quickCases), InputError);

    const twoSlotsReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      factor: 'model',
      configurations: [
        {
          id: 'cfg-a',
          label: 'A',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' },
            { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-c-1', effort: 'medium' }
          ]
        },
        {
          id: 'cfg-b',
          label: 'B',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' },
            { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-d-2', effort: 'medium' }
          ]
        }
      ]
    });
    assert.throws(() => freeze(twoSlotsReq, quickCases), InputError);

    // 9. Refuse unequal budgets across configurations.
    const unequalBudgetReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      configurations: [
        {
          id: 'cfg-a',
          label: 'A',
          budget: { maxCalls: 5, maxElapsedMs: 10000, maxTokens: null, maxCost: null },
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' }
          ]
        },
        {
          id: 'cfg-b',
          label: 'B',
          budget: { maxCalls: 10, maxElapsedMs: 10000, maxTokens: null, maxCost: null },
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' }
          ]
        }
      ]
    });
    assert.throws(() => freeze(unequalBudgetReq, quickCases), InputError);

    // 10. Refuse a tuning case labelled unseen (built-in or overlapping tuning/holdout digest).
    const builtinAsHoldoutReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      holdoutDigests: [quickCases[0].digest],
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    assert.throws(() => freeze(builtinAsHoldoutReq, quickCases), InputError);

    // Local case listed in both tuningDigests and holdoutDigests must fail.
    const localFiveSpecs = fullSpecs.slice(0, 5);
    const localFiveCases = fullCases.slice(0, 5);
    const overlapTuningHoldoutReq = makeBaseRequest({
      preset: 'Quick',
      cases: localFiveSpecs,
      difficultyLabels: makeDifficultyMap(localFiveSpecs),
      tuningDigests: [localFiveCases[0].reviewDigest],
      holdoutDigests: [localFiveCases[0].reviewDigest],
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    assert.throws(() => freeze(overlapTuningHoldoutReq, localFiveCases), InputError);

    // Local copy of a built-in case's review files labelled holdout must fail.
    const leakRoot = path.join(tmpDir, 'leak-pack');
    fs.mkdirSync(leakRoot, { recursive: true });
    const builtinBefore = fs.readFileSync(
      path.join(BUILTIN_CASES_ROOT, ORIGINAL_IDS[0], 'before', 'index.mjs'),
      'utf8'
    );
    const builtinDiff = fs.readFileSync(
      path.join(BUILTIN_CASES_ROOT, ORIGINAL_IDS[0], 'change.diff'),
      'utf8'
    );
    writeLocalCase(leakRoot, 'leaked-builtin', 601, {
      beforeSource: builtinBefore,
      diffSource: builtinDiff
    });
    const leakedCase = loadCase(leakRoot, 'leaked-builtin');
    const leakSpecs = [
      { origin: 'local', id: 'leaked-builtin', root: leakRoot },
      ...localFiveSpecs.slice(1)
    ];
    const leakReq = makeBaseRequest({
      preset: 'Quick',
      cases: leakSpecs,
      difficultyLabels: makeDifficultyMap(leakSpecs),
      holdoutDigests: [leakedCase.reviewDigest],
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    assert.throws(() => freeze(leakReq, [leakedCase, ...localFiveCases.slice(1)]), InputError);

    // Valid attested disjoint local holdout succeeds.
    const validHoldoutReq = makeBaseRequest({
      preset: 'Quick',
      cases: localFiveSpecs,
      difficultyLabels: makeDifficultyMap(localFiveSpecs),
      holdoutDigests: localFiveCases.map((c) => c.reviewDigest),
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    const holdoutRun = freeze(validHoldoutReq, localFiveCases);
    assert.ok(holdoutRun.cases.every((c) => c.split === 'holdout'));

    // Regression (Finding 4): Refuse explicit split: "tuning" listed in holdoutDigests (by reviewDigest or digest),
    // and refuse explicit split: "holdout" listed in tuningDigests.
    const tuningSpecsInHoldoutByReview = localFiveSpecs.map((s) => ({ ...s, split: 'tuning' }));
    const tuningInHoldoutByReviewReq = makeBaseRequest({
      preset: 'Quick',
      cases: tuningSpecsInHoldoutByReview,
      difficultyLabels: makeDifficultyMap(tuningSpecsInHoldoutByReview),
      holdoutDigests: localFiveCases.map((c) => c.reviewDigest),
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    assert.throws(
      () => freeze(tuningInHoldoutByReviewReq, localFiveCases),
      InputError,
      'Local case declared split: "tuning" listed by reviewDigest in holdoutDigests must fail'
    );

    const tuningInHoldoutByDigestReq = makeBaseRequest({
      preset: 'Quick',
      cases: tuningSpecsInHoldoutByReview,
      difficultyLabels: makeDifficultyMap(tuningSpecsInHoldoutByReview),
      holdoutDigests: localFiveCases.map((c) => c.digest),
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    assert.throws(
      () => freeze(tuningInHoldoutByDigestReq, localFiveCases),
      InputError,
      'Local case declared split: "tuning" listed by full digest in holdoutDigests must fail'
    );

    const holdoutSpecsInTuning = localFiveSpecs.map((s) => ({ ...s, split: 'holdout' }));
    const holdoutInTuningReq = makeBaseRequest({
      preset: 'Quick',
      cases: holdoutSpecsInTuning,
      difficultyLabels: makeDifficultyMap(holdoutSpecsInTuning),
      tuningDigests: localFiveCases.map((c) => c.reviewDigest),
      holdoutAttestation: { attestedUnseen: true, fixedBeforeTuning: true }
    });
    assert.throws(
      () => freeze(holdoutInTuningReq, localFiveCases),
      InputError,
      'Local case declared split: "holdout" listed in tuningDigests must fail'
    );

    // 11. Effort experiment with effort-encoded model IDs strips validated suffix, preserves launch IDs.
    const effortReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      factor: 'effort',
      configurations: [
        {
          id: 'cfg-low',
          label: 'Low-effort',
          roster: [
            {
              slot: 'r1',
              role: 'general',
              vendor: 'antigravity',
              modelVersion: 'family-x-low',
              effort: 'low'
            }
          ]
        },
        {
          id: 'cfg-high',
          label: 'High-effort',
          roster: [
            {
              slot: 'r1',
              role: 'general',
              vendor: 'antigravity',
              modelVersion: 'family-x-high',
              effort: 'high'
            }
          ]
        }
      ]
    });
    const effortRun = freeze(effortReq, quickCases);
    assert.equal(effortRun.configurations[0].roster[0].modelVersion, 'family-x-low');
    assert.equal(effortRun.configurations[0].roster[0].baseModel, 'family-x');
    assert.equal(effortRun.configurations[1].roster[0].modelVersion, 'family-x-high');
    assert.equal(effortRun.configurations[1].roster[0].baseModel, 'family-x');

    // Mismatched effort suffix on effort-encoded vendor fails.
    const badSuffixReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      factor: 'effort',
      configurations: [
        {
          id: 'cfg-low',
          label: 'Low',
          roster: [
            {
              slot: 'r1',
              role: 'general',
              vendor: 'antigravity',
              modelVersion: 'family-x-medium',
              effort: 'low'
            }
          ]
        },
        {
          id: 'cfg-high',
          label: 'High',
          roster: [
            {
              slot: 'r1',
              role: 'general',
              vendor: 'antigravity',
              modelVersion: 'family-x-high',
              effort: 'high'
            }
          ]
        }
      ]
    });
    assert.throws(() => freeze(badSuffixReq, quickCases), InputError);

    // 12. Vendor configuration varies vendor and model as a unit while keeping effort matched.
    const vendorCfgReq = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      factor: 'vendor configuration',
      configurations: [
        {
          id: 'cfg-claude',
          label: 'Claude',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-c-1', effort: 'medium' }
          ]
        },
        {
          id: 'cfg-codex',
          label: 'Codex',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'codex', modelVersion: 'model-x-1', effort: 'medium' }
          ]
        }
      ]
    });
    const vendorCfgRun = freeze(vendorCfgReq, quickCases);
    assert.equal(vendorCfgRun.settings.factor, 'vendor configuration');

    // 13. Symlinked or non-canonical local root is rejected (never silently resolved).
    const symlinkRoot = path.join(tmpDir, 'symlink-pack');
    fs.symlinkSync(fullRoot, symlinkRoot);
    const symlinkSpecs = fullSpecs.slice(0, 5).map((s) => ({ ...s, root: symlinkRoot }));
    const symlinkReq = makeBaseRequest({
      preset: 'Quick',
      cases: symlinkSpecs,
      difficultyLabels: makeDifficultyMap(symlinkSpecs)
    });
    assert.throws(() => loadRequestCases(symlinkReq), InputError);

    const relativeSpecs = fullSpecs.slice(0, 5).map((s) => ({ ...s, root: './relative-pack' }));
    const relativeReq = makeBaseRequest({
      preset: 'Quick',
      cases: relativeSpecs,
      difficultyLabels: makeDifficultyMap(relativeSpecs)
    });
    assert.throws(() => loadRequestCases(relativeReq), InputError);

    // 14. Regression (Claude 4): 64-character config IDs and 64-character local case IDs produce bounded <=128-char keys.
    const longRoot = path.join(tmpDir, 'long-id-pack');
    fs.mkdirSync(longRoot, { recursive: true });
    const longSpecs = [];
    for (let i = 1; i <= 5; i += 1) {
      const longCaseId = `${'c'.repeat(57)}-case-${i}`;
      assert.equal(longCaseId.length, 64);
      writeLocalCase(longRoot, longCaseId, 700 + i);
      longSpecs.push({ origin: 'local', id: longCaseId, root: longRoot });
    }
    const longCfgA = `${'a'.repeat(58)}-cfg-a`;
    const longCfgB = `${'b'.repeat(58)}-cfg-b`;
    assert.equal(longCfgA.length, 64);
    assert.equal(longCfgB.length, 64);
    const longReq = makeBaseRequest({
      preset: 'Quick',
      cases: longSpecs,
      difficultyLabels: makeDifficultyMap(longSpecs),
      configurations: [
        {
          id: longCfgA,
          label: 'LongA',
          roster: [{ slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' }]
        },
        {
          id: longCfgB,
          label: 'LongB',
          roster: [{ slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' }]
        }
      ]
    });
    const longCases = loadRequestCases(longReq);
    const longPreview = computePreview(longReq, longCases);
    const longRun = freeze(longReq, longCases);
    assert.equal(longRun.settings.termsDigest, longPreview.termsDigest);
    const longKeys = new Set();
    for (const attempt of longRun.attempts) {
      assert.ok(attempt.key.length <= 128, `Attempt key exceeded 128 chars: ${attempt.key.length}`);
      assert.match(attempt.key, /^[A-Za-z0-9_-]{1,128}$/);
      assert.ok(!longKeys.has(attempt.key));
      longKeys.add(attempt.key);
    }

    // 15. Regression (Codex B): Reject paths, URIs, emails and free prose in environment and config labels; preserve disclosure.
    const badLabels = [
      '/etc/passwd',
      'dir/sub',
      'C:\\Users\\demo',
      'https://example.com/path',
      'user@example.com',
      'free prose with spaces'
    ];
    for (const bad of badLabels) {
      const badEnvReq = makeBaseRequest({
        preset: 'Quick',
        cases: quickCasesSpec,
        difficultyLabels: makeDifficultyMap(quickCasesSpec),
        environment: bad
      });
      assert.throws(() => freeze(badEnvReq, quickCases), InputError, `environment "${bad}" must fail`);

      const badCfgLabelReq = makeBaseRequest({
        preset: 'Quick',
        cases: quickCasesSpec,
        difficultyLabels: makeDifficultyMap(quickCasesSpec),
        configurations: makeBaseRequest().configurations.map((cfg, idx) =>
          idx === 0 ? { ...cfg, label: bad } : cfg
        )
      });
      assert.throws(
        () => freeze(badCfgLabelReq, quickCases),
        InputError,
        `config label "${bad}" must fail`
      );
    }
    assert.equal(stdRun.settings.workspaceDisclosure, WORKSPACE_DISCLOSURE);

    // 16. Regression (Codex C): Preserve __proto__, constructor, toString alongside normal keys in skillVersions & difficultyLabels.
    const protoRoot = path.join(tmpDir, 'proto-pack');
    fs.mkdirSync(protoRoot, { recursive: true });
    const protoIds = ['__proto__', 'constructor', 'toString', 'normal-1', 'normal-2'];
    const protoSpecs = protoIds.map((id, idx) => {
      writeLocalCase(protoRoot, id, 800 + idx);
      return { origin: 'local', id, root: protoRoot };
    });
    const protoDifficulty = {};
    for (const id of protoIds) {
      Object.defineProperty(protoDifficulty, id, {
        value: id === '__proto__' ? 'hard' : 'medium',
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    const protoSkills = {};
    Object.defineProperty(protoSkills, '__proto__', {
      value: '9.9.9',
      enumerable: true,
      writable: true,
      configurable: true
    });
    Object.defineProperty(protoSkills, 'constructor', {
      value: '2.0.0',
      enumerable: true,
      writable: true,
      configurable: true
    });
    Object.defineProperty(protoSkills, 'mstack-benchmark', {
      value: '1.1.0',
      enumerable: true,
      writable: true,
      configurable: true
    });
    const protoReq = makeBaseRequest({
      preset: 'Quick',
      cases: protoSpecs,
      difficultyLabels: protoDifficulty,
      skillVersions: protoSkills
    });
    const protoCases = loadRequestCases(protoReq);
    const protoRun = freeze(protoReq, protoCases);
    assert.equal(Object.hasOwn(protoRun.settings.skillVersions, '__proto__'), true);
    assert.equal(
      Object.getOwnPropertyDescriptor(protoRun.settings.skillVersions, '__proto__')?.value,
      '9.9.9'
    );
    assert.equal(Object.hasOwn(protoRun.settings.skillVersions, 'constructor'), true);
    assert.equal(protoRun.settings.skillVersions['mstack-benchmark'], '1.1.0');
    assert.equal(Object.hasOwn(protoRun.configurations[0].skillVersions, '__proto__'), true);
    assert.equal(
      protoRun.cases.find((c) => c.caseId === '__proto__')?.difficulty,
      'hard'
    );

    // 17. Regression (Codex D): Enforce maxCalls budget before dispatch; allow partial budget only for Quick single-slot host proof.
    const underBudgetFull = makeBaseRequest({
      preset: 'Full',
      explicitFull: true,
      cases: fullSpecs,
      difficultyLabels: makeDifficultyMap(fullSpecs),
      budget: { maxCalls: 120, maxElapsedMs: 1200000, maxTokens: null, maxCost: null },
      configurations: makeBaseRequest().configurations.map((cfg) => ({
        ...cfg,
        budget: { maxCalls: 180, maxElapsedMs: 600000, maxTokens: null, maxCost: null }
      }))
    });
    assert.throws(() => freeze(underBudgetFull, fullCases), InputError);

    const underPerConfigStd = makeBaseRequest({
      budget: { maxCalls: 120, maxElapsedMs: 1200000, maxTokens: null, maxCost: null },
      configurations: makeBaseRequest().configurations.map((cfg) => ({
        ...cfg,
        budget: { maxCalls: 30, maxElapsedMs: 600000, maxTokens: null, maxCost: null }
      }))
    });
    assert.throws(() => freeze(underPerConfigStd, stdCases), InputError);

    const underPartialQuick = makeBaseRequest({
      preset: 'Quick',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      budget: { maxCalls: 4, maxElapsedMs: 60000, maxTokens: null, maxCost: null },
      configurations: makeBaseRequest().configurations.map((cfg) => ({
        ...cfg,
        budget: { maxCalls: 4, maxElapsedMs: 60000, maxTokens: null, maxCost: null }
      }))
    });
    assert.throws(() => freeze(underPartialQuick, quickCases), InputError);

    // Single-slot proof is forbidden on Standard (Quick only).
    const singleSlotStd = makeBaseRequest({
      budget: { maxCalls: 2, maxElapsedMs: 60000, maxTokens: null, maxCost: null },
      configurations: makeBaseRequest().configurations.map((cfg) => ({
        ...cfg,
        budget: { maxCalls: 2, maxElapsedMs: 60000, maxTokens: null, maxCost: null }
      }))
    });
    assert.throws(() => freeze(singleSlotStd, stdCases), InputError);

    // Authorized Quick single-slot host proof (maxCalls === roster.length === 2) is allowed and honestly tagged.
    const singleSlotQuickReq = makeBaseRequest({
      preset: 'Quick',
      source: 'live',
      cases: quickCasesSpec,
      difficultyLabels: makeDifficultyMap(quickCasesSpec),
      budget: { maxCalls: 2, maxElapsedMs: 60000, maxTokens: null, maxCost: null },
      configurations: makeBaseRequest().configurations.map((cfg) => ({
        ...cfg,
        budget: { maxCalls: 2, maxElapsedMs: 60000, maxTokens: null, maxCost: null }
      }))
    });
    const singleSlotPreview = computePreview(singleSlotQuickReq, quickCases);
    const singleSlotRun = freeze(singleSlotQuickReq, quickCases);
    assert.equal(singleSlotPreview.budgetCoverage.scope, 'single_slot_host_proof');
    assert.equal(singleSlotPreview.budgetCoverage.completeScheduleCovered, false);
    assert.equal(singleSlotPreview.budgetCoverage.authorizedMaxCalls, 2);
    assert.equal(singleSlotPreview.budgetCoverage.projectedCalls, 20);
    assert.equal(singleSlotRun.settings.budgetCoverage.scope, 'single_slot_host_proof');
    assert.equal(stdRun.settings.budgetCoverage.scope, 'full_schedule');
    assert.equal(stdRun.settings.budgetCoverage.completeScheduleCovered, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
