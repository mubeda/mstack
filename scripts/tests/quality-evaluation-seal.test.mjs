// Tests and reusable synthetic fixtures for Stage 16A evaluation set seal validator.
// Exports createSyntheticSealInput, createSyntheticSealFixture, and DEV_FIXTURE_DESCRIPTION
// without registering tests when imported by downstream test modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidSealInputError,
  KAPPA_THRESHOLD,
  MIN_CASES_PER_POOL,
  REQUIRED_HISTORY_SOURCES,
  REQUIRED_POOLS,
  SEAL_POLICY_ID,
  SEAL_VERSION,
  computeCohenKappa,
  evaluateSeal,
  evaluateSealJson,
  normalizeContent,
  parseStrictJson
} from '../quality/evaluation-seal.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'evaluation-seal.mjs');

function localSha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export const DEV_FIXTURE_DESCRIPTION = Object.freeze({
  purpose: 'Synthetic Phase 1 (16A) development and test fixture generated from scratch.',
  excludeFromUnseen: true,
  idPrefix: 'syn-',
  roleIds: Object.freeze({
    author: 'syn-author-1',
    writer: 'syn-writer-1',
    developer: 'syn-dev-1',
    custodian: 'syn-custodian-1'
  }),
  labelReviewerIds: Object.freeze(['syn-labeler-1', 'syn-labeler-2']),
  fallbackAuditorIds: Object.freeze(['syn-auditor-1', 'syn-auditor-2']),
  humanAuditorIds: Object.freeze(['syn-human-auditor-1']),
  pools: REQUIRED_POOLS,
  defaultCasesPerPool: MIN_CASES_PER_POOL,
  caseIdPattern: 'syn-<pool>-case-<01..NN>',
  historySources: REQUIRED_HISTORY_SOURCES,
  historyIdPattern: 'syn-hist-<source>-<01..02>',
  textPrefix: 'Synthetic ',
  keyDigestSeed: 'synthetic-dev-seal-key-v1'
});

export function createSyntheticSealInput(options = {}) {
  const casesPerPool = options.casesPerPool ?? MIN_CASES_PER_POOL;
  const auditMode = options.auditMode ?? 'machine_only_fallback';
  const padWidth = Math.max(2, String(casesPerPool).length);

  const history = REQUIRED_HISTORY_SOURCES.map((source) => ({
    source,
    digest: localSha256(`synthetic-hist-source:${source}:v1`),
    entries: [1, 2].map((num) => {
      const idx = String(num).padStart(2, '0');
      return {
        id: `syn-hist-${source}-${idx}`,
        task: `Synthetic historical ${source} entry ${idx} task specification fixture v1.`,
        patch: `Synthetic historical ${source} entry ${idx} unified patch diff fixture v1.`,
        check: `Synthetic historical ${source} entry ${idx} witness verification check fixture v1.`
      };
    })
  }));

  const cases = [];
  const truth = [];
  const labelValuesA = [];
  const labelValuesB = [];

  for (const pool of REQUIRED_POOLS) {
    for (let i = 1; i <= casesPerPool; i += 1) {
      const idx = String(i).padStart(padWidth, '0');
      const id = `syn-${pool}-case-${idx}`;
      const fault = i % 2 === 1;
      cases.push({
        id,
        pool,
        task: `Synthetic task specification for ${pool} case ${idx}: verify state transition rule_${pool}_${idx}.`,
        patch: `Synthetic unified patch for ${pool} case ${idx}: update transition guard_${pool}_${idx} in module_${idx}.`,
        check: `Synthetic witness check for ${pool} case ${idx}: assert invariant_${pool}_${idx} on clean and faulty runs.`,
        budget: 10 + (i % 5),
        retired: false,
        witness: [true, true]
      });
      truth.push({ id, fault });
      labelValuesA.push({ id, fault });
      labelValuesB.push({ id, fault });
    }
  }

  const audit =
    auditMode === 'human'
      ? {
          mode: 'human',
          reports: [
            {
              reviewer: 'syn-human-auditor-1',
              digest: localSha256('synthetic-human-audit-report-1:v1'),
              hits: []
            }
          ]
        }
      : {
          mode: 'machine_only_fallback',
          reports: [
            {
              reviewer: 'syn-auditor-1',
              digest: localSha256('synthetic-fallback-audit-report-1:v1'),
              hits: []
            },
            {
              reviewer: 'syn-auditor-2',
              digest: localSha256('synthetic-fallback-audit-report-2:v1'),
              hits: []
            }
          ]
        };

  return {
    version: SEAL_VERSION,
    roles: {
      author: 'syn-author-1',
      writer: 'syn-writer-1',
      developer: 'syn-dev-1',
      custodian: 'syn-custodian-1'
    },
    keyDigest: localSha256(DEV_FIXTURE_DESCRIPTION.keyDigestSeed),
    splitApproved: true,
    audit,
    history,
    cases,
    labels: [
      { reviewer: 'syn-labeler-1', values: labelValuesA },
      { reviewer: 'syn-labeler-2', values: labelValuesB }
    ],
    truth
  };
}

export function createSyntheticSealFixture(options = {}) {
  const input = createSyntheticSealInput(options);
  const receipt = evaluateSeal(input);
  return { input, receipt };
}

function runCli(stdinText, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      input: stdinText,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? ''
    };
  }
}

function assertNoSensitiveLeak(receipt, input, secretSentinels = []) {
  const text = JSON.stringify(receipt);
  assert.equal(/"fault"\s*:\s*(true|false)/.test(text), false, 'Receipt must not expose individual fault labels.');
  assert.equal(text.includes(input.cases[0].task), false, 'Receipt must not expose raw case task text.');
  assert.equal(text.includes(input.cases[0].patch), false, 'Receipt must not expose raw case patch text.');
  assert.equal(text.includes(input.cases[0].check), false, 'Receipt must not expose raw case check text.');
  assert.equal(text.includes(input.history[0].entries[0].task), false, 'Receipt must not expose historical raw text.');
  for (const sentinel of secretSentinels) {
    assert.equal(text.includes(sentinel), false, 'Receipt must not leak sentinel secret text.');
  }
  if (!receipt.sealed) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(receipt, 'commitments'),
      false,
      'Withheld receipt must not expose commitments.'
    );
    for (const pool of Object.values(receipt.pools ?? {})) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(pool, 'faultCount'),
        false,
        'Withheld receipt must not expose pool faultCount.'
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(pool, 'cleanCount'),
        false,
        'Withheld receipt must not expose pool cleanCount.'
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(pool, 'truthMismatchCount'),
        false,
        'Withheld receipt must not expose pool truthMismatchCount.'
      );
    }
  }
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

if (isDirectRun(import.meta.url)) {
  test('R1-S1: seals fresh 90-case evaluation set in machine_only_fallback mode and CLI matches pure function', () => {
    const input = createSyntheticSealInput({ auditMode: 'machine_only_fallback' });
    const receipt = evaluateSeal(input);

    assert.equal(receipt.version, 1);
    assert.equal(receipt.policy, SEAL_POLICY_ID);
    assert.equal(receipt.sealed, true);
    assert.equal(receipt.status, 'sealed');
    assert.equal(receipt.adoptionAuthorized, false);
    assert.equal(receipt.roleAuthentication, 'custodian_asserted_unverified');
    assert.equal(receipt.human_near_duplicate_audit, 'not_performed');
    assert.equal(receipt.near_duplicate_audit, 'machine_only_fallback');
    assert.match(receipt.manifestDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(receipt.manifestDigest, '0'.repeat(64));
    assert.deepEqual(receipt.issues, []);

    assert.equal(receipt.audit.auditors.length, 2);
    assert.deepEqual(
      receipt.audit.auditors.map((a) => a.reviewer),
      ['syn-auditor-1', 'syn-auditor-2']
    );
    assert.equal(receipt.audit.auditors[0].digest, input.audit.reports[0].digest);
    assert.equal(receipt.audit.auditors[1].digest, input.audit.reports[1].digest);

    assert.equal(receipt.summary.totalCases, 90);
    for (const pool of REQUIRED_POOLS) {
      const p = receipt.pools[pool];
      assert.ok(p, `Expected pool ${pool} in receipt`);
      assert.equal(p.caseCount, 30);
      assert.equal(p.faultCount, 15);
      assert.equal(p.cleanCount, 15);
      assert.equal(p.pairedLabelCount, 30);
      assert.equal(p.disagreementCount, 0);
      assert.equal(p.truthMismatchCount, 0);
      assert.equal(p.defined, true);
      assert.equal(p.kappa, 1);
      assert.equal(p.threshold, KAPPA_THRESHOLD);
      assert.equal(p.meetsThreshold, true);
      assert.match(receipt.poolDigests[pool], /^[a-f0-9]{64}$/);
    }

    assertNoSensitiveLeak(receipt, input);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), receipt);
  });

  test('R1-S1: seals fresh 90-case evaluation set in human audit mode with separate human report', () => {
    const input = createSyntheticSealInput({ auditMode: 'human' });
    const receipt = evaluateSeal(input);

    assert.equal(receipt.sealed, true);
    assert.equal(receipt.status, 'sealed');
    assert.equal(receipt.adoptionAuthorized, false);
    assert.equal(receipt.human_near_duplicate_audit, 'performed');
    assert.equal(receipt.near_duplicate_audit, 'human');
    assert.deepEqual(receipt.issues, []);
    assert.equal(receipt.audit.auditors.length, 1);
    assert.equal(receipt.audit.auditors[0].reviewer, 'syn-human-auditor-1');
    assert.match(receipt.manifestDigest, /^[a-f0-9]{64}$/);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.deepEqual(JSON.parse(cli.stdout), receipt);
  });

  test('R1-S1: manifestDigest and full receipt are invariant to case, label, truth, history, and audit ordering', () => {
    const original = createSyntheticSealInput();
    const reordered = createSyntheticSealInput();

    reordered.cases.reverse();
    reordered.truth.reverse();
    reordered.labels.reverse();
    reordered.labels[0].values.reverse();
    reordered.labels[1].values.reverse();
    reordered.history.reverse();
    for (const h of reordered.history) h.entries.reverse();
    reordered.audit.reports.reverse();

    const r1 = evaluateSeal(original);
    const r2 = evaluateSeal(reordered);

    assert.equal(r1.sealed, true);
    assert.equal(r2.sealed, true);
    assert.equal(r1.manifestDigest, r2.manifestDigest);
    assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  });

  test('R1-S1: manifestDigest binds keyDigest, roles, audit, history, cases, witness, labels, and truth', () => {
    const base = evaluateSeal(createSyntheticSealInput());
    assert.equal(base.sealed, true);

    const mutateKey = createSyntheticSealInput();
    mutateKey.keyDigest = localSha256('different-key-seed');
    assert.notEqual(evaluateSeal(mutateKey).manifestDigest, base.manifestDigest);

    const mutateRole = createSyntheticSealInput();
    mutateRole.roles.custodian = 'syn-custodian-2';
    assert.notEqual(evaluateSeal(mutateRole).manifestDigest, base.manifestDigest);

    const mutateAuditDigest = createSyntheticSealInput();
    mutateAuditDigest.audit.reports[0].digest = localSha256('different-audit-digest');
    assert.notEqual(evaluateSeal(mutateAuditDigest).manifestDigest, base.manifestDigest);

    const mutateHistoryDigest = createSyntheticSealInput();
    mutateHistoryDigest.history[0].digest = localSha256('different-history-digest');
    assert.notEqual(evaluateSeal(mutateHistoryDigest).manifestDigest, base.manifestDigest);

    const mutateBudget = createSyntheticSealInput();
    mutateBudget.cases[0].budget += 1;
    assert.notEqual(evaluateSeal(mutateBudget).manifestDigest, base.manifestDigest);

    const mutateCaseText = createSyntheticSealInput();
    mutateCaseText.cases[0].task = `${mutateCaseText.cases[0].task} Extra.`;
    assert.notEqual(evaluateSeal(mutateCaseText).manifestDigest, base.manifestDigest);

    const mutateLabelAndTruth = createSyntheticSealInput();
    const targetId = mutateLabelAndTruth.cases[0].id;
    const flipped = !mutateLabelAndTruth.truth[0].fault;
    mutateLabelAndTruth.truth.find((t) => t.id === targetId).fault = flipped;
    mutateLabelAndTruth.labels[0].values.find((v) => v.id === targetId).fault = flipped;
    mutateLabelAndTruth.labels[1].values.find((v) => v.id === targetId).fault = flipped;
    const mutatedReceipt = evaluateSeal(mutateLabelAndTruth);
    assert.equal(mutatedReceipt.sealed, true);
    assert.notEqual(mutatedReceipt.manifestDigest, base.manifestDigest);
    assert.notEqual(mutatedReceipt.commitments.labelEvidenceDigest, base.commitments.labelEvidenceDigest);

    const mutateWitness = createSyntheticSealInput();
    mutateWitness.cases[0].witness = [true, false];
    const witnessReceipt = evaluateSeal(mutateWitness);
    assert.equal(witnessReceipt.sealed, false);
    assert.equal(witnessReceipt.manifestDigest, null);
    assert.equal(Object.prototype.hasOwnProperty.call(witnessReceipt, 'commitments'), false);
    assert.ok(witnessReceipt.issues.some((i) => i.code === 'invalid_witness' && i.caseId === mutateWitness.cases[0].id));
    assert.match(base.commitments.witnessDigest, /^[a-f0-9]{64}$/);
  });

  test('R1-S1: handles >128 cases and >256-byte task/patch/check payloads via strict CLI JSON parser', () => {
    const input = createSyntheticSealInput({ casesPerPool: 50 }); // 150 cases total
    input.cases[0].task = `${input.cases[0].task} ${'long-specification-segment '.repeat(20)}`;
    input.cases[0].patch = `${input.cases[0].patch} ${'long-patch-segment '.repeat(20)}`;
    input.cases[0].check = `${input.cases[0].check} ${'long-check-segment '.repeat(20)}`;

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    const receipt = JSON.parse(cli.stdout);
    assert.equal(receipt.sealed, true);
    assert.equal(receipt.summary.totalCases, 150);
  });

  test('R1-S2: withholds on historical content overlap across Unicode NFKC, case, whitespace, and cross-field match', () => {
    const input = createSyntheticSealInput();
    // Case 0 task matches historical 11D entry 0 patch with NFKC fullwidth + uppercase + extra whitespace
    const histPatch = input.history.find((h) => h.source === '11D').entries[0].patch;
    input.cases[0].task = `  \n\t${histPatch.toUpperCase().replace(/ /g, '   \n\t  ').replace('S', '\uFF33')}  `;
    // Case 1 check uses decomposed accent matching historical 11B-independent task with composed accent
    input.history.find((h) => h.source === '11B-independent').entries[0].task = 'Synthetic caf\u00E9 validation probe 99';
    input.cases[1].check = 'SYNTHETIC CAFE\u0301   VALIDATION\nPROBE\t99';

    const receipt = evaluateSeal(input);
    assert.equal(receipt.sealed, false);
    assert.equal(receipt.manifestDigest, null);
    assert.equal(receipt.poolDigests, null);
    assert.ok(
      receipt.issues.some(
        (i) => i.code === 'historical_content_overlap' && i.caseId === input.cases[0].id && i.source === '11D'
      )
    );
    assert.ok(
      receipt.issues.some(
        (i) =>
          i.code === 'historical_content_overlap' &&
          i.caseId === input.cases[1].id &&
          i.source === '11B-independent'
      )
    );
    assert.equal(receipt.pools['16B'].kappa, 1);
    assertNoSensitiveLeak(receipt, input);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 1);
    assert.deepEqual(JSON.parse(cli.stdout), receipt);
  });

  test('R1-S2: withholds on peer content overlap (same field and cross-field), self-field overlap, and ID reuse', () => {
    const input = createSyntheticSealInput();
    // Cross-pool, cross-field peer overlap: pool 13B case check matches pool 16B case patch
    input.cases[30].check = input.cases[2].patch.toUpperCase();
    // Self-field overlap within one case
    input.cases[3].patch = input.cases[3].task;
    // Historical ID reuse (case-insensitive)
    const reusedHistId = input.history.find((h) => h.source === '11C').entries[0].id.toUpperCase();
    input.cases[4].id = reusedHistId;
    input.truth[4].id = reusedHistId;
    input.labels[0].values[4].id = reusedHistId;
    input.labels[1].values[4].id = reusedHistId;

    const receipt = evaluateSeal(input);
    assert.equal(receipt.sealed, false);
    assert.equal(receipt.manifestDigest, null);
    assert.ok(receipt.issues.some((i) => i.code === 'peer_content_overlap' && i.caseId === input.cases[30].id));
    assert.ok(receipt.issues.some((i) => i.code === 'peer_content_overlap' && i.caseId === input.cases[2].id));
    assert.ok(receipt.issues.some((i) => i.code === 'self_field_content_overlap' && i.caseId === input.cases[3].id));
    assert.ok(receipt.issues.some((i) => i.code === 'historical_id_reuse' && i.caseId === reusedHistId));
    assertNoSensitiveLeak(receipt, input);
  });

  test('R1-S2: withholds on shared roles or non-distinct reviewers/auditors (including case-only spoof)', () => {
    const sharedAuthorWriter = createSyntheticSealInput();
    sharedAuthorWriter.roles.writer = sharedAuthorWriter.roles.author;
    const r1 = evaluateSeal(sharedAuthorWriter);
    assert.equal(r1.sealed, false);
    assert.equal(r1.manifestDigest, null);
    assert.ok(r1.issues.some((i) => i.code === 'non_distinct_actor_id'));

    const labelerEqualsDev = createSyntheticSealInput();
    labelerEqualsDev.labels[0].reviewer = labelerEqualsDev.roles.developer.toUpperCase();
    const r2 = evaluateSeal(labelerEqualsDev);
    assert.equal(r2.sealed, false);
    assert.ok(r2.issues.some((i) => i.code === 'non_distinct_actor_id'));

    const humanAuditorEqualsCustodian = createSyntheticSealInput({ auditMode: 'human' });
    humanAuditorEqualsCustodian.audit.reports[0].reviewer = humanAuditorEqualsCustodian.roles.custodian;
    const r3 = evaluateSeal(humanAuditorEqualsCustodian);
    assert.equal(r3.sealed, false);
    assert.equal(r3.human_near_duplicate_audit, 'not_performed');
    assert.ok(r3.issues.some((i) => i.code === 'non_distinct_actor_id'));
  });

  test('R1-S2: withholds on invalid witness, retired case exposure, splitApproved false, and audit hit or missing proof', () => {
    const badWitness = createSyntheticSealInput();
    badWitness.cases[5].witness = [true, false];
    const rWitness = evaluateSeal(badWitness);
    assert.equal(rWitness.sealed, false);
    assert.equal(rWitness.manifestDigest, null);
    assert.ok(rWitness.issues.some((i) => i.code === 'invalid_witness' && i.caseId === badWitness.cases[5].id));

    const retired = createSyntheticSealInput();
    retired.cases[6].retired = true;
    const rRetired = evaluateSeal(retired);
    assert.equal(rRetired.sealed, false);
    assert.ok(rRetired.issues.some((i) => i.code === 'retired_case_exposure' && i.caseId === retired.cases[6].id));

    const unapprovedSplit = createSyntheticSealInput();
    unapprovedSplit.splitApproved = false;
    const rSplit = evaluateSeal(unapprovedSplit);
    assert.equal(rSplit.sealed, false);
    assert.ok(rSplit.issues.some((i) => i.code === 'split_not_approved'));

    const auditHit = createSyntheticSealInput();
    auditHit.audit.reports[1].hits = [auditHit.cases[7].id];
    const rHit = evaluateSeal(auditHit);
    assert.equal(rHit.sealed, false);
    assert.ok(rHit.issues.some((i) => i.code === 'near_duplicate_audit_hit' && i.caseId === auditHit.cases[7].id));

    const singleFallbackAuditor = createSyntheticSealInput({ auditMode: 'machine_only_fallback' });
    singleFallbackAuditor.audit.reports.pop();
    const rSingleAudit = evaluateSeal(singleFallbackAuditor);
    assert.equal(rSingleAudit.sealed, false);
    assert.ok(rSingleAudit.issues.some((i) => i.code === 'audit_report_count_invalid'));

    const missingHumanReport = createSyntheticSealInput({ auditMode: 'human' });
    missingHumanReport.audit.reports = [];
    const rNoHuman = evaluateSeal(missingHumanReport);
    assert.equal(rNoHuman.sealed, false);
    assert.equal(rNoHuman.human_near_duplicate_audit, 'not_performed');
    assert.ok(rNoHuman.issues.some((i) => i.code === 'missing_audit_proof'));
  });

  test('R1-S2: withholds on absent, empty, duplicate, or unexpected historical sources', () => {
    const missingPanel = createSyntheticSealInput();
    missingPanel.history = missingPanel.history.filter((h) => h.source !== '11B-independent');
    const rMissing = evaluateSeal(missingPanel);
    assert.equal(rMissing.sealed, false);
    assert.equal(rMissing.manifestDigest, null);
    assert.ok(rMissing.issues.some((i) => i.code === 'missing_history_source' && i.source === '11B-independent'));

    const emptyPanel = createSyntheticSealInput();
    emptyPanel.history.find((h) => h.source === 'dev').entries = [];
    const rEmpty = evaluateSeal(emptyPanel);
    assert.equal(rEmpty.sealed, false);
    assert.ok(rEmpty.issues.some((i) => i.code === 'empty_history_source' && i.source === 'dev'));

    const extraPanel = createSyntheticSealInput();
    extraPanel.history.push({
      source: '11Z',
      digest: localSha256('extra-hist-source'),
      entries: [{ id: 'extra-1', task: 'extra task', patch: 'extra patch', check: 'extra check' }]
    });
    const rExtra = evaluateSeal(extraPanel);
    assert.equal(rExtra.sealed, false);
    assert.ok(rExtra.issues.some((i) => i.code === 'unexpected_history_source' && i.source === '11Z'));
  });

  test('R1-S2: withholds on single disagreement, truth mismatch, constant labels (undefined kappa), low kappa, and incomplete bijection, while still reporting agreement without leaking labels', () => {
    // 1) Single disagreement (kappa > 0.6, still must withhold; no truth_mismatch or per-reviewer truth)
    const disputed = createSyntheticSealInput();
    const targetId = disputed.cases[0].id;
    disputed.labels[1].values[0].fault = !disputed.labels[1].values[0].fault;
    const rDisputed = evaluateSeal(disputed);
    assert.equal(rDisputed.sealed, false);
    assert.equal(rDisputed.manifestDigest, null);
    assert.equal(rDisputed.pools['16B'].defined, true);
    assert.equal(rDisputed.pools['16B'].meetsThreshold, true);
    assert.equal(rDisputed.pools['16B'].disagreementCount, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(rDisputed.pools['16B'], 'truthMismatchCount'), false);
    assert.ok(rDisputed.issues.some((i) => i.code === 'label_disagreement' && i.caseId === targetId));
    assert.equal(
      rDisputed.issues.some((i) => i.code === 'truth_mismatch' && i.caseId === targetId),
      false,
      'Disputed case must not emit truth_mismatch'
    );
    assert.equal(
      rDisputed.issues.some((i) => i.code === 'truth_mismatch' && Object.prototype.hasOwnProperty.call(i, 'reviewer')),
      false,
      'No issue may pair a reviewer with a truth comparison'
    );
    assertNoSensitiveLeak(rDisputed, disputed);

    // 2) Both reviewers agree with each other (kappa=1), but both differ from truth
    const bothWrong = createSyntheticSealInput();
    bothWrong.labels[0].values[1].fault = !bothWrong.truth[1].fault;
    bothWrong.labels[1].values[1].fault = !bothWrong.truth[1].fault;
    const rBothWrong = evaluateSeal(bothWrong);
    assert.equal(rBothWrong.sealed, false);
    assert.equal(rBothWrong.pools['16B'].kappa, 1);
    assert.equal(rBothWrong.pools['16B'].disagreementCount, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(rBothWrong.pools['16B'], 'truthMismatchCount'), false);
    const truthMismatchIssues = rBothWrong.issues.filter(
      (i) => i.code === 'truth_mismatch' && i.caseId === bothWrong.cases[1].id
    );
    assert.equal(truthMismatchIssues.length, 1, 'Agreed truth mismatch must be reported once per affected case');
    assert.equal(
      Object.prototype.hasOwnProperty.call(truthMismatchIssues[0], 'reviewer'),
      false,
      'truth_mismatch issue must not name a reviewer'
    );
    assertNoSensitiveLeak(rBothWrong, bothWrong);

    // 3) Constant labels in pool 16B -> undefined kappa + missing clean cases
    const constantPool = createSyntheticSealInput();
    for (let i = 0; i < 30; i += 1) {
      constantPool.truth[i].fault = true;
      constantPool.labels[0].values[i].fault = true;
      constantPool.labels[1].values[i].fault = true;
    }
    const rConst = evaluateSeal(constantPool);
    assert.equal(rConst.sealed, false);
    assert.equal(rConst.pools['16B'].defined, false);
    assert.equal(rConst.pools['16B'].kappa, null);
    assert.equal(rConst.pools['16B'].meetsThreshold, false);
    assert.ok(rConst.issues.some((i) => i.code === 'undefined_kappa' && i.pool === '16B'));
    assert.ok(rConst.issues.some((i) => i.code === 'pool_missing_clean_cases' && i.pool === '16B'));
    assertNoSensitiveLeak(rConst, constantPool);

    const constantCleanPool = createSyntheticSealInput();
    for (let i = 0; i < 30; i += 1) {
      constantCleanPool.truth[i].fault = false;
      constantCleanPool.labels[0].values[i].fault = false;
      constantCleanPool.labels[1].values[i].fault = false;
    }
    const rConstClean = evaluateSeal(constantCleanPool);
    assert.equal(rConstClean.sealed, false);
    assert.ok(rConstClean.issues.some((i) => i.code === 'undefined_kappa' && i.pool === '16B'));
    assert.ok(rConstClean.issues.some((i) => i.code === 'pool_missing_fault_cases' && i.pool === '16B'));
    assertNoSensitiveLeak(rConstClean, constantCleanPool);

    // 4) Low kappa (< 0.6) in pool 13B -> kappa_below_threshold while reporting exact kappa
    const lowKappa = createSyntheticSealInput();
    for (let i = 30; i < 40; i += 1) {
      lowKappa.labels[1].values[i].fault = !lowKappa.labels[1].values[i].fault;
    }
    const rLow = evaluateSeal(lowKappa);
    assert.equal(rLow.sealed, false);
    assert.equal(rLow.pools['13B'].defined, true);
    assert.equal(rLow.pools['13B'].meetsThreshold, false);
    assert.ok(rLow.pools['13B'].kappa < 0.6);
    assert.ok(rLow.issues.some((i) => i.code === 'kappa_below_threshold' && i.pool === '13B'));
    assertNoSensitiveLeak(rLow, lowKappa);

    // 5) Missing label case breaks bijection and does not emit single-reviewer truth_mismatch
    const missingLabel = createSyntheticSealInput();
    const removed = missingLabel.labels[0].values.pop();
    const peerEntry = missingLabel.labels[1].values.find((v) => v.id === removed.id);
    peerEntry.fault = !peerEntry.fault;
    const rMissingLabel = evaluateSeal(missingLabel);
    assert.equal(rMissingLabel.sealed, false);
    assert.ok(rMissingLabel.issues.some((i) => i.code === 'missing_label_case' && i.caseId === removed.id));
    assert.equal(
      rMissingLabel.issues.some((i) => i.code === 'truth_mismatch' && i.caseId === removed.id),
      false,
      'Unpaired missing-label case must not emit truth_mismatch'
    );
  });

  test('R1-S2: withholds on under-minimum pool (<30) or unexpected pool name', () => {
    const underMin = createSyntheticSealInput({ casesPerPool: 29 });
    const rUnder = evaluateSeal(underMin);
    assert.equal(rUnder.sealed, false);
    assert.equal(rUnder.manifestDigest, null);
    for (const pool of REQUIRED_POOLS) {
      assert.ok(rUnder.issues.some((i) => i.code === 'pool_under_minimum' && i.pool === pool));
    }

    const badPool = createSyntheticSealInput();
    badPool.cases[0].pool = '19B';
    const rBadPool = evaluateSeal(badPool);
    assert.equal(rBadPool.sealed, false);
    assert.ok(rBadPool.issues.some((i) => i.code === 'unexpected_pool' && i.caseId === badPool.cases[0].id));
  });

  test('Malformed JSON and schema inputs throw InvalidSealInputError and CLI exits 2 without leaking data', () => {
    const secretSentinel = 'SECRET_LEAK_CANARY_987654321';

    // Duplicate plain JSON key
    const dupPlain = JSON.stringify(createSyntheticSealInput()).replace('"version":1', '"version":1,"version":1');
    assert.throws(() => parseStrictJson(dupPlain), InvalidSealInputError);
    assert.throws(() => evaluateSealJson(dupPlain), InvalidSealInputError);
    const cliDupPlain = runCli(dupPlain);
    assert.equal(cliDupPlain.status, 2);
    assert.equal(cliDupPlain.stdout, '');

    // Duplicate escaped JSON key (\u0076ersion === version)
    const dupEscaped = JSON.stringify(createSyntheticSealInput()).replace(
      '"version":1',
      '"version":1,"\\u0076ersion":1'
    );
    assert.throws(() => parseStrictJson(dupEscaped), InvalidSealInputError);
    const cliDupEscaped = runCli(dupEscaped);
    assert.equal(cliDupEscaped.status, 2);
    assert.equal(cliDupEscaped.stdout, '');

    // UTF-8 BOM rejected
    const withBom = `\uFEFF${JSON.stringify(createSyntheticSealInput())}`;
    const cliBom = runCli(withBom);
    assert.equal(cliBom.status, 2);
    assert.equal(cliBom.stdout, '');

    // Non-canonical integer literal (1.0 for version, 10.0 for budget)
    const floatVersion = JSON.stringify(createSyntheticSealInput()).replace('"version":1', '"version":1.0');
    assert.throws(() => evaluateSealJson(floatVersion), InvalidSealInputError);
    const floatBudget = JSON.stringify(createSyntheticSealInput()).replace('"budget":11', '"budget":11.0');
    assert.throws(() => evaluateSealJson(floatBudget), InvalidSealInputError);

    // All-zero keyDigest rejected
    const zeroDigest = createSyntheticSealInput();
    zeroDigest.keyDigest = '0'.repeat(64);
    assert.throws(() => evaluateSeal(zeroDigest), InvalidSealInputError);

    // Extra field rejected
    const extraField = createSyntheticSealInput();
    extraField.unexpected = true;
    assert.throws(() => evaluateSeal(extraField), InvalidSealInputError);

    // Non-positive budget rejected
    const zeroBudget = createSyntheticSealInput();
    zeroBudget.cases[0].budget = 0;
    assert.throws(() => evaluateSeal(zeroBudget), InvalidSealInputError);

    // Whitespace-only task rejected
    const blankTask = createSyntheticSealInput();
    blankTask.cases[0].task = '   \n\t  ';
    assert.throws(() => evaluateSeal(blankTask), InvalidSealInputError);

    // Secret sentinel in invalid field must not leak into thrown Error or CLI stderr
    const badKeyWithSecret = createSyntheticSealInput();
    badKeyWithSecret.keyDigest = secretSentinel;
    assert.throws(
      () => evaluateSeal(badKeyWithSecret),
      (err) => err instanceof InvalidSealInputError && !err.message.includes(secretSentinel)
    );
    const cliSecret = runCli(JSON.stringify(badKeyWithSecret));
    assert.equal(cliSecret.status, 2);
    assert.equal(cliSecret.stdout, '');
    assert.equal(cliSecret.stderr.includes(secretSentinel), false);

    // Extra CLI args rejected with exit 2
    const cliExtraArg = runCli(JSON.stringify(createSyntheticSealInput()), ['--unexpected']);
    assert.equal(cliExtraArg.status, 2);
    assert.equal(cliExtraArg.stdout, '');

    // Empty stdin rejected with exit 2
    const cliEmpty = runCli('');
    assert.equal(cliEmpty.status, 2);
    assert.equal(cliEmpty.stdout, '');

    // Invalid UTF-8 bytes rejected with exit 2
    let invalidUtf8Status = 0;
    let invalidUtf8Stdout = '';
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        cwd: REPO_ROOT,
        input: Buffer.from([0x7b, 0xff, 0x7d]),
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err) {
      invalidUtf8Status = err.status ?? 1;
      invalidUtf8Stdout = err.stdout ? err.stdout.toString('utf8') : '';
    }
    assert.equal(invalidUtf8Status, 2);
    assert.equal(invalidUtf8Stdout, '');
  });

  test('R1-S2: withholds on duplicate case/truth/label IDs, unknown truth/label IDs, duplicate history source, wrong labeler count, and empty cases', () => {
    const dupCase = createSyntheticSealInput();
    dupCase.cases[1].id = dupCase.cases[0].id;
    const rDupCase = evaluateSeal(dupCase);
    assert.equal(rDupCase.sealed, false);
    assert.equal(rDupCase.manifestDigest, null);
    assert.ok(rDupCase.issues.some((i) => i.code === 'duplicate_case_id' && i.caseId === dupCase.cases[0].id));

    const badTruthAndLabels = createSyntheticSealInput();
    badTruthAndLabels.truth.push({ id: badTruthAndLabels.truth[0].id, fault: true });
    badTruthAndLabels.truth.push({ id: 'syn-unknown-truth', fault: false });
    badTruthAndLabels.labels[0].values.push({ id: badTruthAndLabels.cases[0].id, fault: true });
    badTruthAndLabels.labels[0].values.push({ id: 'syn-unknown-label', fault: false });
    const rBadTL = evaluateSeal(badTruthAndLabels);
    assert.equal(rBadTL.sealed, false);
    assert.ok(rBadTL.issues.some((i) => i.code === 'duplicate_truth_id'));
    assert.ok(rBadTL.issues.some((i) => i.code === 'unknown_truth_case' && i.caseId === 'syn-unknown-truth'));
    assert.ok(rBadTL.issues.some((i) => i.code === 'duplicate_label_id'));
    assert.ok(rBadTL.issues.some((i) => i.code === 'unknown_label_case' && i.caseId === 'syn-unknown-label'));
    assertNoSensitiveLeak(rBadTL, badTruthAndLabels);

    const dupHist = createSyntheticSealInput();
    dupHist.history.push(structuredClone(dupHist.history[0]));
    const rDupHist = evaluateSeal(dupHist);
    assert.equal(rDupHist.sealed, false);
    assert.ok(rDupHist.issues.some((i) => i.code === 'duplicate_history_source' && i.source === dupHist.history[0].source));

    const oneLabeler = createSyntheticSealInput();
    oneLabeler.labels.pop();
    const rOneLabeler = evaluateSeal(oneLabeler);
    assert.equal(rOneLabeler.sealed, false);
    assert.ok(rOneLabeler.issues.some((i) => i.code === 'label_reviewer_count_invalid'));
    assert.equal(rOneLabeler.pools['16B'].defined, false);

    const emptyCases = createSyntheticSealInput();
    emptyCases.cases = [];
    emptyCases.truth = [];
    emptyCases.labels[0].values = [];
    emptyCases.labels[1].values = [];
    const rEmpty = evaluateSeal(emptyCases);
    assert.equal(rEmpty.sealed, false);
    assert.equal(rEmpty.manifestDigest, null);
    assert.equal(rEmpty.pools['16B'].caseCount, 0);
  });

  test('Reusable fixture exports do not register tests or pollute when imported by another module', () => {
    const script = [
      "import { createSyntheticSealFixture, DEV_FIXTURE_DESCRIPTION } from './scripts/tests/quality-evaluation-seal.test.mjs';",
      'const fx = createSyntheticSealFixture();',
      'process.stdout.write(JSON.stringify({ sealed: fx.receipt.sealed, total: fx.receipt.summary.totalCases, prefix: DEV_FIXTURE_DESCRIPTION.idPrefix }));'
    ].join('\n');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    assert.deepEqual(JSON.parse(out), { sealed: true, total: 90, prefix: 'syn-' });
  });

  test('API/CLI parity: rejects unpaired UTF-16 surrogates in cases and history while preserving valid surrogate pairs and U+FFFD', () => {
    const unpairedVariants = ['\uD800', '\uD801', '\uDC00', '\uDC00\uD800', 'prefix\uD800suffix'];
    for (const bad of unpairedVariants) {
      assert.throws(() => normalizeContent(bad), InvalidSealInputError);

      for (const field of ['task', 'patch', 'check']) {
        const badCaseInput = createSyntheticSealInput();
        badCaseInput.cases[0][field] = bad;
        assert.throws(
          () => evaluateSeal(badCaseInput),
          InvalidSealInputError,
          `evaluateSeal must reject unpaired surrogate in cases[0].${field}`
        );

        const badHistInput = createSyntheticSealInput();
        badHistInput.history[0].entries[0][field] = bad;
        assert.throws(
          () => evaluateSeal(badHistInput),
          InvalidSealInputError,
          `evaluateSeal must reject unpaired surrogate in history[0].entries[0].${field}`
        );
      }
    }

    // CLI also rejects escaped lone surrogates with exit 2 (parity with evaluateSeal)
    const baseJson = JSON.stringify(createSyntheticSealInput());
    const firstTaskLiteral = JSON.stringify(createSyntheticSealInput().cases[0].task);
    const cliBadSurrogate = runCli(baseJson.replace(firstTaskLiteral, '"\\ud800"'));
    assert.equal(cliBadSurrogate.status, 2);
    assert.equal(cliBadSurrogate.stdout, '');

    // Genuine U+FFFD and valid surrogate pairs remain valid and produce distinct digests in API and CLI
    const withReplacement = createSyntheticSealInput();
    withReplacement.cases[0].task = 'Synthetic replacement char \uFFFD check.';
    const withValidPair = createSyntheticSealInput();
    withValidPair.cases[0].task = 'Synthetic valid surrogate pair \uD83D\uDE00 check.';

    const rReplacement = evaluateSeal(withReplacement);
    const rValidPair = evaluateSeal(withValidPair);
    assert.equal(rReplacement.sealed, true);
    assert.equal(rValidPair.sealed, true);
    assert.notEqual(rReplacement.manifestDigest, rValidPair.manifestDigest);

    const cliReplacement = runCli(JSON.stringify(withReplacement));
    assert.equal(cliReplacement.status, 0);
    assert.deepEqual(JSON.parse(cliReplacement.stdout), rReplacement);

    const cliValidPair = runCli(JSON.stringify(withValidPair));
    assert.equal(cliValidPair.status, 0);
    assert.deepEqual(JSON.parse(cliValidPair.stdout), rValidPair);
  });

  test('R1-S2: detects Unicode case-folding overlap such as Strasse/Straße across history and peers', () => {
    const histOverlap = createSyntheticSealInput();
    histOverlap.history.find((h) => h.source === '11C').entries[0].task = 'Synthetic Straße boundary check 42';
    histOverlap.cases[0].task = 'SYNTHETIC STRASSE BOUNDARY CHECK 42';
    const rHist = evaluateSeal(histOverlap);
    assert.equal(rHist.sealed, false);
    assert.equal(rHist.manifestDigest, null);
    assert.ok(
      rHist.issues.some(
        (i) => i.code === 'historical_content_overlap' && i.caseId === histOverlap.cases[0].id && i.source === '11C'
      )
    );

    const peerOverlap = createSyntheticSealInput();
    peerOverlap.cases[0].patch = 'Synthetic Straße guard 99';
    peerOverlap.cases[31].patch = 'synthetic strasse   guard 99';
    const rPeer = evaluateSeal(peerOverlap);
    assert.equal(rPeer.sealed, false);
    assert.ok(rPeer.issues.some((i) => i.code === 'peer_content_overlap' && i.caseId === peerOverlap.cases[0].id));
    assert.ok(rPeer.issues.some((i) => i.code === 'peer_content_overlap' && i.caseId === peerOverlap.cases[31].id));
  });

  test('R1-S2: withheld receipts for disputed cases are byte-identical across opposite truths and keyDigests in API and CLI', () => {
    const disputedTruthFault = createSyntheticSealInput();
    disputedTruthFault.labels[1].values[0].fault = !disputedTruthFault.labels[1].values[0].fault;
    disputedTruthFault.truth[0].fault = true;
    disputedTruthFault.keyDigest = localSha256('disputed-key-alpha');

    const disputedTruthClean = createSyntheticSealInput();
    disputedTruthClean.labels[1].values[0].fault = !disputedTruthClean.labels[1].values[0].fault;
    disputedTruthClean.truth[0].fault = false;
    disputedTruthClean.keyDigest = localSha256('disputed-key-beta');

    const rFault = evaluateSeal(disputedTruthFault);
    const rClean = evaluateSeal(disputedTruthClean);

    assert.equal(rFault.sealed, false);
    assert.equal(rFault.status, 'withheld');
    assert.equal(rFault.manifestDigest, null);
    assert.equal(rFault.poolDigests, null);
    assert.deepEqual(rFault, rClean);
    assert.equal(JSON.stringify(rFault), JSON.stringify(rClean));
    assertNoSensitiveLeak(rFault, disputedTruthFault);
    assertNoSensitiveLeak(rClean, disputedTruthClean);

    // Retains useful reasons without reviewer-to-truth attribution, pool agreement, and audit info
    assert.deepEqual(rFault.issues, [
      { code: 'label_disagreement', pool: '16B', caseId: disputedTruthFault.cases[0].id }
    ]);
    assert.equal(rFault.pools['16B'].caseCount, 30);
    assert.equal(rFault.pools['16B'].pairedLabelCount, 30);
    assert.equal(rFault.pools['16B'].agreementCount, 29);
    assert.equal(rFault.pools['16B'].disagreementCount, 1);
    assert.equal(rFault.pools['16B'].defined, true);
    assert.equal(rFault.pools['16B'].meetsThreshold, true);
    assert.equal(rFault.audit.mode, 'machine_only_fallback');
    assert.equal(rFault.audit.auditors.length, 2);

    const cliFault = runCli(JSON.stringify(disputedTruthFault));
    const cliClean = runCli(JSON.stringify(disputedTruthClean));
    assert.equal(cliFault.status, 1);
    assert.equal(cliClean.status, 1);
    assert.equal(cliFault.stderr, '');
    assert.equal(cliClean.stderr, '');
    assert.equal(cliFault.stdout, cliClean.stdout);
    assert.deepEqual(JSON.parse(cliFault.stdout), rFault);

    // Multiple disputed cases in a pool also reveal nothing about how many disputed cases are faults
    const multiDisputeAllFault = createSyntheticSealInput();
    const multiDisputeAllClean = createSyntheticSealInput();
    for (let i = 0; i < 3; i += 1) {
      multiDisputeAllFault.labels[1].values[i].fault = !multiDisputeAllFault.labels[1].values[i].fault;
      multiDisputeAllClean.labels[1].values[i].fault = !multiDisputeAllClean.labels[1].values[i].fault;
      multiDisputeAllFault.truth[i].fault = true;
      multiDisputeAllClean.truth[i].fault = false;
    }
    multiDisputeAllFault.keyDigest = localSha256('multi-disputed-key-1');
    multiDisputeAllClean.keyDigest = localSha256('multi-disputed-key-2');

    const rMultiFault = evaluateSeal(multiDisputeAllFault);
    const rMultiClean = evaluateSeal(multiDisputeAllClean);
    assert.equal(rMultiFault.sealed, false);
    assert.deepEqual(rMultiFault, rMultiClean);
    assert.equal(JSON.stringify(rMultiFault), JSON.stringify(rMultiClean));
    assertNoSensitiveLeak(rMultiFault, multiDisputeAllFault);

    const cliMultiFault = runCli(JSON.stringify(multiDisputeAllFault));
    const cliMultiClean = runCli(JSON.stringify(multiDisputeAllClean));
    assert.equal(cliMultiFault.status, 1);
    assert.equal(cliMultiClean.status, 1);
    assert.equal(cliMultiFault.stdout, cliMultiClean.stdout);
  });

  test('Unit helpers: normalizeContent and computeCohenKappa exact threshold boundary', () => {
    assert.equal(normalizeContent('  Caf\u00E9 \n\t A '), normalizeContent('CAFE\u0301\uFF21'));
    assert.equal(normalizeContent('Stra\u00DFe'), normalizeContent('STRASSE'));
    // Above 0.6 threshold: 5 cases, 4 agree (2 TT, 2 FF), 1 disagree (1 TF, 0 FT)
    // a=2, b=1, c=0, d=2 => num = 2*(4-0) = 8, den = 3*3 + 2*2 = 13 => 8/13 = 0.61538 >= 0.6
    const above = computeCohenKappa([true, true, true, false, false], [true, true, false, false, false]);
    assert.equal(above.defined, true);
    assert.equal(above.meetsThreshold, true);
    // Exact 0.6 boundary: a=4, b=1, c=1, d=4 => num = 2*(16-1) = 30, den = 5*5 + 5*5 = 50 => 30/50 = 0.6
    const exact = computeCohenKappa(
      [true, true, true, true, true, false, false, false, false, false],
      [true, true, true, true, false, true, false, false, false, false]
    );
    assert.equal(exact.defined, true);
    assert.equal(exact.kappa, 0.6);
    assert.equal(exact.meetsThreshold, true);
    // Just below 0.6 boundary: a=11, b=2, c=3, d=9 => num = 186, den = 311 => 186/311 < 0.6 (5*186=930 < 3*311=933)
    const below = computeCohenKappa(
      [...Array(11).fill(true), true, true, false, false, false, ...Array(9).fill(false)],
      [...Array(11).fill(true), false, false, true, true, true, ...Array(9).fill(false)]
    );
    assert.equal(below.defined, true);
    assert.equal(below.meetsThreshold, false);
    // Undefined constant labels
    const undef = computeCohenKappa([false, false, false], [false, false, false]);
    assert.equal(undef.defined, false);
    assert.equal(undef.kappa, null);
    assert.equal(undef.meetsThreshold, false);
  });
}
