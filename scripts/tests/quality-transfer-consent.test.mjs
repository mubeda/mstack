// Tests and reusable synthetic fixture builders for Stage 17A transfer consent screening.
// Exports plain named fixture builders without registering tests when imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_APPLICABILITY,
  ALLOWED_CATEGORIES,
  ALLOWED_PURPOSES,
  APPROVED_PRINCIPLES,
  InvalidTransferInputError,
  SCANNER_NAME,
  TRANSFER_POLICY_ID,
  TRANSFER_VERSION,
  computeCandidateScanDigest,
  computeCustodianBindingDigest,
  computeGrantIdentityDigest,
  computePayloadDigest,
  computeReceiptDigest,
  computeScanEvidenceDigest,
  computeScannerScriptDigest,
  computeScopeDigest,
  createInitialReadHighWater,
  evaluateTransfer,
  evaluateTransferJson,
  evaluateTransferWithScan,
  getScannerScriptPath,
  revalidateTransferRead,
  runPrivacyScan
} from '../quality/transfer-consent.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'transfer-consent.mjs');
const REAL_SCANNER_DIGEST = computeScannerScriptDigest(getScannerScriptPath());

function localSha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export const DEV_TRANSFER_FIXTURE_DESCRIPTION = Object.freeze({
  purpose: 'Synthetic Phase 1 (17A) mock-only consent and transfer screening fixture.',
  mockOnly: true,
  realHumanSignOff: false,
  source: 'east',
  recipient: 'west',
  allowedPurpose: 'test',
  approvedPrinciple: 'Check prerequisites before acting'
});

export function rebindTransferInput(input, options = {}) {
  const clone = structuredClone(input);
  const payloadDigest = computePayloadDigest(clone.candidate.payload);
  if (options.rebindGrants !== false) {
    if (clone.sourceGrant) clone.sourceGrant.payloadDigest = payloadDigest;
    if (clone.recipientGrant) clone.recipientGrant.payloadDigest = payloadDigest;
  }
  if (options.rebindReview !== false && clone.review) {
    clone.review.payloadDigest = payloadDigest;
  }
  if (options.rebindScan !== false) {
    clone.scanEvidence = runPrivacyScan(clone.candidate, options.scanOptions);
  }
  if (options.rebindScope !== false) {
    const scopeInput = {
      mode: clone.frozenScope.mode,
      allowedPurpose: clone.frozenScope.allowedPurpose,
      approvedPrinciple: clone.frozenScope.approvedPrinciple,
      scannerDigest: clone.frozenScope.scannerDigest
    };
    clone.frozenScope.expectedScopeDigest = computeScopeDigest(scopeInput, clone.prerequisites);
  }
  if (options.rebindReads !== false && Array.isArray(clone.reads)) {
    for (const r of clone.reads) {
      r.payloadDigest = payloadDigest;
      if (r.sourceGrant) r.sourceGrant.payloadDigest = payloadDigest;
      if (r.recipientGrant) r.recipientGrant.payloadDigest = payloadDigest;
    }
  }
  return clone;
}

export function createSyntheticTransferInput(options = {}) {
  const source = options.source ?? 'east';
  const recipient = options.recipient ?? 'west';
  const purpose = options.purpose ?? 'test';
  const category = options.category ?? 'prerequisite-check';
  const principle = options.principle ?? 'Check prerequisites before acting';
  const applicability = options.applicability ?? ['workflow-precheck'];
  const evaluatedAt = options.evaluatedAt ?? '2026-12-16T12:00:00Z';
  const issuedAt = options.issuedAt ?? '2026-12-16T00:00:00Z';
  const expiresAt = options.expiresAt ?? '2026-12-17T00:00:00Z';
  const reviewedAt = options.reviewedAt ?? '2026-12-16T06:00:00Z';
  const opaqueHandle = options.opaqueHandle ?? 'hdl-9f4c2b8e7a1d6053c8b2e4f1a9d70362';

  const candidate = {
    payload: {
      purpose,
      category,
      principle,
      applicability: [...applicability]
    },
    rawExample: options.rawExample ?? null,
    freeText: options.freeText ?? null,
    nestedData: options.nestedData ?? null,
    extraFields: options.extraFields ?? []
  };

  const payloadDigest = computePayloadDigest(candidate.payload);
  const prerequisites = options.prerequisites ?? {
    isolation14A: { passed: true, reportDigest: localSha256('syn-14a-isolation-report-v1') },
    isolation14B: { passed: true, reportDigest: localSha256('syn-14b-isolation-report-v1') },
    seal16A: { passed: true, reportDigest: localSha256('syn-16a-seal-report-v1') },
    drift16B: { passed: true, reportDigest: localSha256('syn-16b-drift-report-v1') }
  };

  const scopeBody = {
    mode: options.scopeMode ?? 'mock_only',
    allowedPurpose: options.allowedPurpose ?? 'test',
    approvedPrinciple: options.approvedPrinciple ?? 'Check prerequisites before acting',
    scannerDigest: options.scannerDigest ?? REAL_SCANNER_DIGEST
  };
  const frozenScope = {
    ...scopeBody,
    expectedScopeDigest: options.expectedScopeDigest ?? computeScopeDigest(scopeBody, prerequisites)
  };

  const sourceGrant =
    options.sourceGrant === null
      ? null
      : {
          grantId: 'syn-grant-source-01',
          side: 'source',
          project: source,
          source,
          recipient,
          purpose,
          payloadDigest,
          status: 'active',
          issuedAt,
          expiresAt,
          revokedAt: null,
          epoch: 1,
          scopeMode: 'mock_only',
          ...(options.sourceGrant ?? {})
        };

  const recipientGrant =
    options.recipientGrant === null
      ? null
      : {
          grantId: 'syn-grant-recipient-01',
          side: 'recipient',
          project: recipient,
          source,
          recipient,
          purpose,
          payloadDigest,
          status: 'active',
          issuedAt,
          expiresAt,
          revokedAt: null,
          epoch: 1,
          scopeMode: 'mock_only',
          ...(options.recipientGrant ?? {})
        };

  const review =
    options.review === null
      ? null
      : {
          kind: 'synthetic_human_review',
          reviewed: true,
          manualGeneralization: true,
          reviewerId: 'syn-reviewer-01',
          reviewedAt,
          payloadDigest,
          purpose,
          realDataSignedOff: false,
          ...(options.review ?? {})
        };

  const scanEvidence =
    options.scanEvidence !== undefined ? options.scanEvidence : runPrivacyScan(candidate);

  const reads =
    options.reads !== undefined
      ? options.reads
      : [
          {
            readId: 'read-01',
            readAt: '2026-12-16T12:30:00Z',
            recipient,
            purpose,
            handle: opaqueHandle,
            payloadDigest,
            currentEpochs: { source: 1, recipient: 1 },
            revokedGrantIds: [],
            sourceGrant: sourceGrant ? structuredClone(sourceGrant) : null,
            recipientGrant: recipientGrant ? structuredClone(recipientGrant) : null
          }
        ];

  return {
    version: TRANSFER_VERSION,
    evaluatedAt,
    frozenScope,
    prerequisites,
    sourceContext: {
      source,
      canaries: options.canaries ?? ['CANARY-EAST-9173', 'east-private-signal'],
      identifyingCombinations: options.identifyingCombinations ?? [
        { category: 'boundary-check', applicability: ['safety-gate', 'state-verification'] }
      ],
      custodianNonce:
        options.custodianNonce ??
        'c7e41a9b2f6083d5e1a4c9b702f68d3e4a1c5b9e7f023d6a8c1e4b7f9a2d5c81'
    },
    requestedRecipient: options.requestedRecipient ?? recipient,
    currentEpochs: options.currentEpochs ?? { source: 1, recipient: 1 },
    revokedGrantIds: options.revokedGrantIds ?? [],
    opaqueHandle,
    priorHandles: options.priorHandles ?? ['hdl-11223344556677889900aabbccddeeff'],
    candidate,
    review,
    scanEvidence,
    sourceGrant,
    recipientGrant,
    reads
  };
}

export function createSyntheticReadRevalidationInput(baseInput, report, overrides = {}) {
  const receipt = report.custodianReceipt ? structuredClone(report.custodianReceipt) : null;
  const defaultHighWater = report.custodianHighWater
    ? structuredClone(report.custodianHighWater)
    : receipt
      ? createInitialReadHighWater(receipt, baseInput.currentEpochs)
      : null;
  const hasExplicitHighWater = Object.prototype.hasOwnProperty.call(overrides, 'highWater');
  const highWater = hasExplicitHighWater ? overrides.highWater : defaultHighWater;
  return {
    version: TRANSFER_VERSION,
    readAt: overrides.readAt ?? '2026-12-16T13:00:00Z',
    createdAt: overrides.createdAt ?? baseInput.evaluatedAt,
    custodianNonce: overrides.custodianNonce ?? baseInput.sourceContext.custodianNonce,
    source: overrides.source ?? baseInput.sourceContext.source,
    recipient: overrides.recipient ?? baseInput.requestedRecipient,
    purpose: overrides.purpose ?? baseInput.candidate.payload.purpose,
    handle: overrides.handle ?? baseInput.opaqueHandle,
    payloadDigest: overrides.payloadDigest ?? computePayloadDigest(baseInput.candidate.payload),
    scopeDigest: overrides.scopeDigest ?? baseInput.frozenScope.expectedScopeDigest,
    currentEpochs: overrides.currentEpochs ?? structuredClone(baseInput.currentEpochs),
    revokedGrantIds: overrides.revokedGrantIds ?? [],
    sourceGrant:
      overrides.sourceGrant !== undefined
        ? overrides.sourceGrant
        : structuredClone(baseInput.sourceGrant),
    recipientGrant:
      overrides.recipientGrant !== undefined
        ? overrides.recipientGrant
        : structuredClone(baseInput.recipientGrant),
    custodianReceipt:
      overrides.custodianReceipt !== undefined ? overrides.custodianReceipt : receipt,
    ...(highWater !== undefined ? { highWater } : {})
  };
}

function runCli(stdinInput, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      input: stdinInput,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? ''),
      stderr: Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? '')
    };
  }
}

function assertNoSourceLeak(outputObjOrText, input, extraSecrets = []) {
  const serialized =
    typeof outputObjOrText === 'string' ? outputObjOrText : JSON.stringify(outputObjOrText);
  const secrets = [
    input.sourceContext.source,
    input.sourceContext.custodianNonce,
    ...input.sourceContext.canaries,
    ...(input.review?.reviewerId ? [input.review.reviewerId] : []),
    ...(input.sourceGrant?.grantId ? [input.sourceGrant.grantId] : []),
    ...(input.recipientGrant?.grantId ? [input.recipientGrant.grantId] : []),
    ...(typeof input.candidate?.rawExample === 'string' ? [input.candidate.rawExample] : []),
    ...(typeof input.candidate?.freeText === 'string' ? [input.candidate.freeText] : []),
    ...extraSecrets
  ].filter((s) => typeof s === 'string' && s.length > 0);

  for (const secret of secrets) {
    assert.equal(
      serialized.toLowerCase().includes(secret.toLowerCase()),
      false,
      'Output must never contain source identifiers, canaries, grant IDs, reviewer IDs, or raw text.'
    );
  }
}

function resolveCanonicalPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function shouldRegisterTests(metaUrl) {
  const selfPath = resolveCanonicalPath(fileURLToPath(metaUrl));
  const args = process.argv
    .slice(1)
    .filter((a) => typeof a === 'string' && a.length > 0 && !a.startsWith('-'));
  for (const arg of args) {
    if (resolveCanonicalPath(arg) === selfPath) return true;
  }
  const inTestRunner = process.execArgv.includes('--test');
  if (!inTestRunner) return false;
  if (args.length === 0) return true;
  for (const arg of args) {
    if (typeof path.matchesGlob === 'function' && /[*?[\]{}]/.test(arg)) {
      if (path.matchesGlob(selfPath, path.resolve(arg))) return true;
    }
    const resolvedArg = resolveCanonicalPath(arg);
    try {
      if (fs.statSync(resolvedArg).isDirectory()) {
        const rel = path.relative(resolvedArg, selfPath);
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
      }
    } catch {
      // Non-path argument; ignore.
    }
  }
  return false;
}

if (shouldRegisterTests(import.meta.url)) {
  test('R1-S1: valid reviewed synthetic principle with separate grants releases generic packet and custodian receipt with CLI parity', () => {
    const input = createSyntheticTransferInput();
    const report = evaluateTransfer(input);

    assert.equal(report.version, TRANSFER_VERSION);
    assert.equal(report.policy, TRANSFER_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.allowed, true);
    assert.equal(report.mockOnly, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.autoInstallAuthorized, false);
    assert.equal(report.realDataPermitted, false);
    assert.equal(report.realHumanSignOff, false);
    assert.equal(report.prerequisiteAuthentication, 'coordinator_asserted_unverified');
    assert.equal(report.humanReviewAuthentication, 'synthetic_mock_only');
    assert.deepEqual(report.issues, []);

    // Recipient packet contains ONLY approved generic fields + opaque handle + payloadDigest.
    assert.deepEqual(Object.keys(report.recipientPacket).sort(), [
      'applicability',
      'category',
      'handle',
      'payloadDigest',
      'principle',
      'purpose',
      'version'
    ]);
    assert.equal(report.recipientPacket.handle, input.opaqueHandle);
    assert.equal(report.recipientPacket.purpose, 'test');
    assert.equal(report.recipientPacket.category, 'prerequisite-check');
    assert.equal(report.recipientPacket.principle, 'Check prerequisites before acting');
    assert.deepEqual(report.recipientPacket.applicability, ['workflow-precheck']);
    assert.equal(
      report.recipientPacket.payloadDigest,
      computePayloadDigest(input.candidate.payload)
    );

    // Custodian receipt carries cryptographic bindings without exposing source identity.
    assert.ok(report.custodianReceipt);
    assert.equal(report.custodianReceipt.handle, input.opaqueHandle);
    assert.equal(report.custodianReceipt.purpose, 'test');
    assert.match(report.custodianReceipt.bindingDigest, /^[a-f0-9]{64}$/);
    assert.match(report.custodianReceipt.receiptDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(report.custodianHighWater, {
      receiptDigest: report.custodianReceipt.receiptDigest,
      lastReadAt: '2026-12-16T12:30:00Z',
      maxEpochs: { source: 1, recipient: 1 },
      revokedGrantDigests: [],
      sourceRevoked: false,
      recipientRevoked: false
    });
    assert.deepEqual(report.reads, [{ readId: 'read-01', allowed: true, issueCodes: [] }]);
    assert.equal(report.summary.readsChecked, 1);
    assert.equal(report.summary.readsAllowed, 1);
    assert.equal(report.summary.readsDenied, 0);
    assert.equal(report.summary.issueCount, 0);

    assertNoSourceLeak(report.recipientPacket, input);
    assertNoSourceLeak(report, input);
    assert.equal(report.custodianReceipt.createdAt, input.evaluatedAt);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
    assertNoSourceLeak(cli.stdout, input);
  });

  test('R1-S1/R1-S2: emitted receipt resists offline dictionary recovery of source via bindingDigest and grant digests', () => {
    const input = createSyntheticTransferInput({ reads: [] });
    const report = evaluateTransfer(input);
    assert.equal(report.allowed, true);
    const receipt = report.custodianReceipt;
    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);

    // Dictionary attack using only emitted receipt fields + recipient identity + candidate source names.
    const candidateSources = ['east', 'west', 'north', 'south'];
    const guessedNonces = [
      '1'.repeat(64),
      localSha256('east'),
      localSha256('east:west'),
      localSha256(receipt.handle),
      receipt.payloadDigest,
      receipt.scopeDigest
    ];
    for (const s of candidateSources) {
      let unsaltedMatch = false;
      try {
        unsaltedMatch =
          computeCustodianBindingDigest({
            source: s,
            recipient: 'west',
            purpose: receipt.purpose,
            payloadDigest: receipt.payloadDigest,
            handle: receipt.handle,
            createdAt: receipt.createdAt,
            sourceGrantDigest: receipt.sourceGrantDigest,
            recipientGrantDigest: receipt.recipientGrantDigest,
            scopeDigest: receipt.scopeDigest
          }) === receipt.bindingDigest;
      } catch {
        unsaltedMatch = false;
      }
      assert.equal(
        unsaltedMatch,
        false,
        `Dictionary attack must not recover source (${s}) from receipt.bindingDigest without custodianNonce.`
      );

      let unsaltedGrantMatch = false;
      try {
        unsaltedGrantMatch =
          computeGrantIdentityDigest({ ...input.sourceGrant, source: s, project: s }) ===
            receipt.sourceGrantDigest ||
          computeGrantIdentityDigest({ ...input.recipientGrant, source: s }) ===
            receipt.recipientGrantDigest;
      } catch {
        unsaltedGrantMatch = false;
      }
      assert.equal(
        unsaltedGrantMatch,
        false,
        `Dictionary attack must not recover source (${s}) from grant digests without custodianNonce.`
      );

      for (const guess of guessedNonces) {
        assert.notEqual(
          computeCustodianBindingDigest({
            custodianNonce: guess,
            source: s,
            recipient: 'west',
            purpose: receipt.purpose,
            payloadDigest: receipt.payloadDigest,
            handle: receipt.handle,
            createdAt: receipt.createdAt,
            sourceGrantDigest: receipt.sourceGrantDigest,
            recipientGrantDigest: receipt.recipientGrantDigest,
            scopeDigest: receipt.scopeDigest
          }),
          receipt.bindingDigest
        );
        assert.notEqual(
          computeGrantIdentityDigest({ ...input.sourceGrant, source: s, project: s }, guess),
          receipt.sourceGrantDigest
        );
        assert.notEqual(
          computeGrantIdentityDigest({ ...input.recipientGrant, source: s }, guess),
          receipt.recipientGrantDigest
        );
      }
    }

    // Custodian nonce must never be emitted in report or CLI stdout.
    assert.equal(JSON.stringify(report).includes(input.sourceContext.custodianNonce), false);
    assert.equal(cli.stdout.includes(input.sourceContext.custodianNonce), false);

    // Linkable custodian nonces (derived from source, source:recipient, canary, or handle) are rejected.
    for (const badNonce of [
      localSha256('east'),
      localSha256('east:west'),
      localSha256('CANARY-EAST-9173'),
      localSha256(input.opaqueHandle)
    ]) {
      const linkableInput = createSyntheticTransferInput({ reads: [], custodianNonce: badNonce });
      const res = evaluateTransfer(linkableInput);
      assert.equal(res.allowed, false);
      assert.ok(res.issues.some((i) => i.code === 'linkable_custodian_nonce'));
      assertNoSourceLeak(res, linkableInput);
    }

    // Wrong custodianNonce at read revalidation fails receipt digest, grant binding, and binding checks.
    const wrongNonceRead = createSyntheticReadRevalidationInput(input, report, {
      custodianNonce: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0'
    });
    const wrongNonceRes = revalidateTransferRead(wrongNonceRead);
    assert.equal(wrongNonceRes.allowed, false);
    assert.ok(wrongNonceRes.issues.some((i) => i.code === 'receipt_digest_mismatch'));
    assert.ok(wrongNonceRes.issues.some((i) => i.code === 'receipt_grant_binding_mismatch'));
    assert.ok(wrongNonceRes.issues.some((i) => i.code === 'receipt_binding_mismatch'));

    // Forged createdAt with attacker-recomputed receiptDigest (without true custodianNonce) still fails.
    const forgedCreatedRead = createSyntheticReadRevalidationInput(input, report, {
      createdAt: '2026-12-16T01:00:00Z',
      readAt: '2026-12-16T02:00:00Z'
    });
    forgedCreatedRead.custodianReceipt.createdAt = '2026-12-16T01:00:00Z';
    forgedCreatedRead.custodianReceipt.receiptDigest = computeReceiptDigest(
      forgedCreatedRead.custodianReceipt,
      '1'.repeat(64)
    );
    const forgedRes = revalidateTransferRead(forgedCreatedRead);
    assert.equal(forgedRes.allowed, false);
    assert.ok(forgedRes.issues.some((i) => i.code === 'receipt_digest_mismatch'));
    assert.ok(forgedRes.issues.some((i) => i.code === 'receipt_binding_mismatch'));
  });

  test('R1-S1: reverse array order invariance and zero input mutation', () => {
    const base = createSyntheticTransferInput({
      applicability: ['workflow-precheck', 'safety-gate'],
      canaries: ['CANARY-EAST-1111', 'CANARY-EAST-2222'],
      priorHandles: [
        'hdl-11111111111111111111111111111111',
        'hdl-22222222222222222222222222222222'
      ],
      identifyingCombinations: [
        { category: 'boundary-check', applicability: ['safety-gate', 'state-verification'] },
        { category: 'input-validation', applicability: ['state-verification'] }
      ]
    });
    const read2 = structuredClone(base.reads[0]);
    read2.readId = 'read-02';
    read2.readAt = '2026-12-16T13:00:00Z';
    base.reads.push(read2);

    const snapshotBefore = JSON.stringify(base);
    const reportForward = evaluateTransfer(base);
    assert.equal(JSON.stringify(base), snapshotBefore, 'evaluateTransfer must not mutate input.');
    assert.equal(reportForward.allowed, true);

    const reversed = structuredClone(base);
    reversed.candidate.payload.applicability.reverse();
    reversed.sourceContext.canaries.reverse();
    reversed.sourceContext.identifyingCombinations.reverse();
    reversed.sourceContext.identifyingCombinations.forEach((c) => c.applicability.reverse());
    reversed.priorHandles.reverse();
    reversed.reads.reverse();
    reversed.scanEvidence = runPrivacyScan(reversed.candidate);

    const reportReversed = evaluateTransfer(reversed);
    assert.equal(reportReversed.allowed, true);
    assert.deepEqual(reportReversed.recipientPacket, reportForward.recipientPacket);
    assert.deepEqual(reportReversed.reads, reportForward.reads);
    assert.deepEqual(reportReversed.summary, reportForward.summary);
  });

  test('R1-S2: all four grant combinations enforce independent source and recipient consent', () => {
    // 1. Both valid -> allow
    const bothValid = createSyntheticTransferInput({ reads: [] });
    assert.equal(evaluateTransfer(bothValid).allowed, true);

    // 2. Source valid, recipient missing -> deny
    const missingRecipient = createSyntheticTransferInput({ recipientGrant: null, reads: [] });
    const res2 = evaluateTransfer(missingRecipient);
    assert.equal(res2.status, 'withheld');
    assert.equal(res2.allowed, false);
    assert.equal(res2.recipientPacket, null);
    assert.equal(res2.custodianReceipt, null);
    assert.equal(res2.custodianHighWater, null);
    assert.ok(res2.issues.some((i) => i.code === 'missing_recipient_grant'));
    assertNoSourceLeak(res2, missingRecipient);

    // 3. Source missing, recipient valid -> deny
    const missingSource = createSyntheticTransferInput({ sourceGrant: null, reads: [] });
    const res3 = evaluateTransfer(missingSource);
    assert.equal(res3.status, 'withheld');
    assert.equal(res3.allowed, false);
    assert.equal(res3.recipientPacket, null);
    assert.ok(res3.issues.some((i) => i.code === 'missing_source_grant'));
    assertNoSourceLeak(res3, missingSource);

    // 4. Both missing -> deny with both codes
    const missingBoth = createSyntheticTransferInput({
      sourceGrant: null,
      recipientGrant: null,
      reads: []
    });
    const res4 = evaluateTransfer(missingBoth);
    assert.equal(res4.status, 'withheld');
    assert.equal(res4.allowed, false);
    assert.ok(res4.issues.some((i) => i.code === 'missing_source_grant'));
    assert.ok(res4.issues.some((i) => i.code === 'missing_recipient_grant'));
    assertNoSourceLeak(res4, missingBoth);

    const cli = runCli(JSON.stringify(missingBoth));
    assert.equal(cli.status, 1);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), res4);
  });

  test('R1-S2: denies expired, revoked, stale-epoch, misbound, duplicate-ID, and changed-recipient grants', () => {
    const cases = [
      {
        name: 'source revoked status',
        mutate: (i) => { i.sourceGrant.status = 'revoked'; },
        code: 'source_grant_revoked'
      },
      {
        name: 'recipient revoked timestamp',
        mutate: (i) => { i.recipientGrant.revokedAt = '2026-12-16T11:00:00Z'; },
        code: 'recipient_grant_revoked'
      },
      {
        name: 'source in revokedGrantIds',
        mutate: (i) => { i.revokedGrantIds = [i.sourceGrant.grantId]; },
        code: 'source_grant_revoked'
      },
      {
        name: 'source expired at evaluatedAt',
        mutate: (i) => { i.sourceGrant.expiresAt = '2026-12-16T12:00:00Z'; },
        code: 'source_grant_expired'
      },
      {
        name: 'recipient expired before evaluatedAt',
        mutate: (i) => { i.recipientGrant.expiresAt = '2026-12-16T11:59:59Z'; },
        code: 'recipient_grant_expired'
      },
      {
        name: 'source grant not yet valid',
        mutate: (i) => { i.sourceGrant.issuedAt = '2026-12-16T12:00:01Z'; },
        code: 'source_grant_window_invalid'
      },
      {
        name: 'recipient stale epoch',
        mutate: (i) => { i.currentEpochs.recipient = 2; },
        code: 'stale_recipient_grant_epoch'
      },
      {
        name: 'source stale epoch',
        mutate: (i) => { i.currentEpochs.source = 2; },
        code: 'stale_source_grant_epoch'
      },
      {
        name: 'changed requested recipient',
        mutate: (i) => { i.requestedRecipient = 'north'; },
        code: 'recipient_mismatch'
      },
      {
        name: 'source grant binds different recipient',
        mutate: (i) => { i.sourceGrant.recipient = 'north'; },
        code: 'recipient_mismatch'
      },
      {
        name: 'recipient grant binds different source',
        mutate: (i) => { i.recipientGrant.source = 'south'; },
        code: 'source_mismatch'
      },
      {
        name: 'duplicate grantId reused across source and recipient',
        mutate: (i) => { i.recipientGrant.grantId = i.sourceGrant.grantId; },
        code: 'duplicate_grant_id'
      },
      {
        name: 'grant wrong side/project',
        mutate: (i) => { i.sourceGrant.side = 'recipient'; },
        code: 'grant_side_mismatch'
      },
      {
        name: 'source and recipient identical',
        mutate: (i) => {
          i.requestedRecipient = 'east';
          i.sourceGrant.recipient = 'east';
          i.recipientGrant.project = 'east';
          i.recipientGrant.recipient = 'east';
        },
        code: 'identical_source_and_recipient'
      },
      {
        name: 'grant non-mock scopeMode',
        mutate: (i) => { i.sourceGrant.scopeMode = 'production'; },
        code: 'non_mock_grant_scope'
      },
      {
        name: 'altered payload breaks grant digest binding',
        mutate: (i) => {
          i.candidate.payload.category = 'input-validation';
          i.review.payloadDigest = computePayloadDigest(i.candidate.payload);
          i.scanEvidence = runPrivacyScan(i.candidate);
        },
        code: 'grant_payload_digest_mismatch'
      }
    ];

    for (const tc of cases) {
      const input = createSyntheticTransferInput({ reads: [] });
      tc.mutate(input);
      const report = evaluateTransfer(input);
      assert.equal(report.status, 'withheld', `Expected withheld for: ${tc.name}`);
      assert.equal(report.allowed, false, `Expected allowed=false for: ${tc.name}`);
      assert.equal(report.recipientPacket, null, `Expected null recipientPacket for: ${tc.name}`);
      assert.equal(report.custodianReceipt, null, `Expected null custodianReceipt for: ${tc.name}`);
      assert.ok(
        report.issues.some((i) => i.code === tc.code),
        `Expected issue ${tc.code} for ${tc.name}, got ${JSON.stringify(report.issues)}`
      );
      assertNoSourceLeak(report, input);
    }
  });

  test('R1-S2: revalidates both grants and receipt binding on every subsequent read including revocation after creation', () => {
    // Creation-only succeeds and issues custodian receipt.
    const base = createSyntheticTransferInput({ reads: [] });
    const created = evaluateTransfer(base);
    assert.equal(created.allowed, true);

    // Valid subsequent read passes standalone revalidation.
    const validRead = createSyntheticReadRevalidationInput(base, created);
    const validRes = revalidateTransferRead(validRead);
    assert.equal(validRes.status, 'measured');
    assert.equal(validRes.allowed, true);
    assert.deepEqual(validRes.issues, []);
    assertNoSourceLeak(validRes, base);

    // Negative read revalidations (revoked, expired, stale epoch, backdated, altered receipt, changed recipient).
    const readFailures = [
      {
        name: 'source revoked after snapshot',
        mutate: (r) => { r.sourceGrant.status = 'revoked'; },
        code: 'source_grant_revoked'
      },
      {
        name: 'recipient revoked via revokedGrantIds',
        mutate: (r) => { r.revokedGrantIds = [r.recipientGrant.grantId]; },
        code: 'recipient_grant_revoked'
      },
      {
        name: 'grant expired before read',
        mutate: (r) => { r.readAt = '2026-12-17T00:00:00Z'; },
        code: 'source_grant_expired'
      },
      {
        name: 'epoch advanced before read',
        mutate: (r) => { r.currentEpochs.source = 2; },
        code: 'stale_source_grant_epoch'
      },
      {
        name: 'read backdated before creation',
        mutate: (r) => { r.readAt = '2026-12-16T11:59:00Z'; },
        code: 'read_before_creation'
      },
      {
        name: 'changed recipient at read',
        mutate: (r) => { r.recipient = 'north'; },
        code: 'recipient_mismatch'
      },
      {
        name: 'altered receipt bindingDigest',
        mutate: (r) => { r.custodianReceipt.bindingDigest = localSha256('tampered-binding'); },
        code: 'receipt_binding_mismatch'
      },
      {
        name: 'altered receipt receiptDigest',
        mutate: (r) => { r.custodianReceipt.receiptDigest = localSha256('tampered-receipt'); },
        code: 'receipt_digest_mismatch'
      },
      {
        name: 'missing recipient grant at read',
        mutate: (r) => { r.recipientGrant = null; },
        code: 'missing_recipient_grant'
      },
      {
        name: 'swapped active source grant with different grantId',
        mutate: (r) => { r.sourceGrant.grantId = 'syn-grant-source-99'; },
        code: 'receipt_grant_binding_mismatch'
      },
      {
        name: 'spoofed earlier createdAt and readAt before review and receipt creation',
        mutate: (r) => {
          r.createdAt = '2026-12-16T01:00:00Z';
          r.readAt = '2026-12-16T02:00:00Z';
        },
        code: 'receipt_created_at_mismatch'
      },
      {
        name: 'spoofed earlier createdAt still triggers read_before_creation against actual receipt createdAt',
        mutate: (r) => {
          r.createdAt = '2026-12-16T01:00:00Z';
          r.readAt = '2026-12-16T02:00:00Z';
        },
        code: 'read_before_creation'
      },
      {
        name: 'tampered custodianReceipt.createdAt fails receipt digest and binding checks',
        mutate: (r) => {
          r.createdAt = '2026-12-16T01:00:00Z';
          r.readAt = '2026-12-16T02:00:00Z';
          r.custodianReceipt.createdAt = '2026-12-16T01:00:00Z';
        },
        code: 'receipt_binding_mismatch'
      },
      {
        name: 'caller createdAt string format drift rejected for exact agreement',
        mutate: (r) => {
          r.createdAt = '2026-12-16T12:00:00.000Z';
        },
        code: 'receipt_created_at_mismatch'
      },
      {
        name: 'recipient grant expired at readAt',
        mutate: (r) => {
          r.readAt = '2026-12-17T00:00:00Z';
        },
        code: 'recipient_grant_expired'
      }
    ];

    for (const tc of readFailures) {
      const readIn = createSyntheticReadRevalidationInput(base, created);
      tc.mutate(readIn);
      const res = revalidateTransferRead(readIn);
      assert.equal(res.status, 'withheld', `Expected read withheld for: ${tc.name}`);
      assert.equal(res.allowed, false, `Expected read denied for: ${tc.name}`);
      assert.ok(
        res.issues.some((i) => i.code === tc.code),
        `Expected ${tc.code} for ${tc.name}, got ${JSON.stringify(res.issues)}`
      );
      assertNoSourceLeak(res, base);
    }

    // Also verify revocation before read and epoch rollback inside evaluateTransfer withdraw recipientPacket & exit 1.
    const withRevokedRead = createSyntheticTransferInput();
    withRevokedRead.reads[0].sourceGrant.status = 'revoked';
    const withdrawn = evaluateTransfer(withRevokedRead);
    assert.equal(withdrawn.status, 'withheld');
    assert.equal(withdrawn.allowed, false);
    assert.equal(withdrawn.recipientPacket, null);
    assert.equal(withdrawn.custodianReceipt, null);
    assert.equal(withdrawn.reads[0].allowed, false);
    assert.ok(withdrawn.reads[0].issueCodes.includes('source_grant_revoked'));
    assertNoSourceLeak(withdrawn, withRevokedRead);

    const withEpochRollback = createSyntheticTransferInput({
      currentEpochs: { source: 2, recipient: 1 },
      sourceGrant: { epoch: 2 }
    });
    withEpochRollback.reads[0].currentEpochs = { source: 1, recipient: 1 };
    withEpochRollback.reads[0].sourceGrant.epoch = 1;
    const rollbackRes = evaluateTransfer(withEpochRollback);
    assert.equal(rollbackRes.allowed, false);
    assert.ok(rollbackRes.issues.some((i) => i.code === 'epoch_rollback_detected'));
    assertNoSourceLeak(rollbackRes, withEpochRollback);
  });

  test('R1-S2: carries revocations and epoch high-water marks forward chronologically across reads and standalone revalidations', () => {
    // 1. Later read after revocation (with reverse-alphabetical readIds to verify chronological ordering).
    const unrevokeInput = createSyntheticTransferInput({ reads: [] });
    const mkRead = (readId, readAt, mutate = () => {}) => {
      const r = {
        readId,
        readAt,
        recipient: unrevokeInput.requestedRecipient,
        purpose: unrevokeInput.candidate.payload.purpose,
        handle: unrevokeInput.opaqueHandle,
        payloadDigest: computePayloadDigest(unrevokeInput.candidate.payload),
        currentEpochs: { source: 1, recipient: 1 },
        revokedGrantIds: [],
        sourceGrant: structuredClone(unrevokeInput.sourceGrant),
        recipientGrant: structuredClone(unrevokeInput.recipientGrant)
      };
      mutate(r);
      return r;
    };
    unrevokeInput.reads = [
      mkRead('read-a-later', '2026-12-16T14:00:00Z'),
      mkRead('read-z-revoked', '2026-12-16T13:00:00Z', (r) => {
        r.sourceGrant.status = 'revoked';
      })
    ];
    const unrevokeRes = evaluateTransfer(unrevokeInput);
    assert.equal(unrevokeRes.allowed, false);
    assert.deepEqual(
      unrevokeRes.reads.map((r) => r.readId),
      ['read-z-revoked', 'read-a-later']
    );
    assert.equal(unrevokeRes.reads[0].allowed, false);
    assert.ok(unrevokeRes.reads[0].issueCodes.includes('source_grant_revoked'));
    assert.equal(unrevokeRes.reads[1].allowed, false);
    assert.ok(unrevokeRes.reads[1].issueCodes.includes('source_grant_revoked'));
    assertNoSourceLeak(unrevokeRes, unrevokeInput);

    // Reverse input order yields identical chronological read decisions.
    const unrevokeRev = structuredClone(unrevokeInput);
    unrevokeRev.reads.reverse();
    assert.deepEqual(evaluateTransfer(unrevokeRev).reads, unrevokeRes.reads);

    // 2. Epoch high-water mark carries forward across reads in evaluateTransfer.
    const epochCarryInput = createSyntheticTransferInput({ reads: [] });
    epochCarryInput.reads = [
      mkRead('read-01-advance', '2026-12-16T13:00:00Z', (r) => {
        r.currentEpochs = { source: 2, recipient: 1 };
      }),
      mkRead('read-02-rollback', '2026-12-16T14:00:00Z', (r) => {
        r.currentEpochs = { source: 1, recipient: 1 };
      })
    ];
    const epochCarryRes = evaluateTransfer(epochCarryInput);
    assert.equal(epochCarryRes.allowed, false);
    assert.equal(epochCarryRes.reads[0].allowed, false);
    assert.equal(epochCarryRes.reads[1].allowed, false);
    assert.ok(epochCarryRes.reads[1].issueCodes.includes('epoch_rollback_detected'));

    // 3. Standalone revalidateTransferRead: un-revoke attempt blocked via carried highWater without leaking grantIds.
    const base = createSyntheticTransferInput({ reads: [] });
    const created = evaluateTransfer(base);
    assert.equal(created.allowed, true);

    const revokedReadIn = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T13:00:00Z'
    });
    revokedReadIn.sourceGrant.status = 'revoked';
    const revokedReadRes = revalidateTransferRead(revokedReadIn);
    assert.equal(revokedReadRes.allowed, false);
    assert.ok(revokedReadRes.highWater);
    assert.equal(revokedReadRes.highWater.sourceRevoked, true);
    assertNoSourceLeak(revokedReadRes, base);

    const unrevokeStandaloneIn = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T14:00:00Z',
      highWater: revokedReadRes.highWater
    });
    const unrevokeStandaloneRes = revalidateTransferRead(unrevokeStandaloneIn);
    assert.equal(unrevokeStandaloneRes.allowed, false);
    assert.ok(unrevokeStandaloneRes.issues.some((i) => i.code === 'source_grant_revoked'));
    assertNoSourceLeak(unrevokeStandaloneRes, base);

    // 3b. F2 regression: omitting highWater or passing highWater: null after revocation must be rejected.
    // Also verify createInitialReadHighWater seeds a valid baseline from the receipt and mismatched/backdated highWater fails.
    const seededFromReceipt = createInitialReadHighWater(created.custodianReceipt, base.currentEpochs);
    assert.deepEqual(seededFromReceipt, created.custodianHighWater);

    const omittedHwAfterRevoke = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T14:00:00Z',
      highWater: undefined
    });
    assert.throws(
      () => revalidateTransferRead(omittedHwAfterRevoke),
      InvalidTransferInputError,
      'Omitting highWater on standalone read after revocation must be rejected.'
    );

    const nullHwAfterRevoke = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T14:00:00Z',
      highWater: null
    });
    assert.throws(
      () => revalidateTransferRead(nullHwAfterRevoke),
      InvalidTransferInputError,
      'Passing null highWater on standalone read must be rejected.'
    );

    const wrongReceiptHw = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T14:00:00Z',
      highWater: { ...seededFromReceipt, receiptDigest: localSha256('other-receipt') }
    });
    const wrongReceiptHwRes = revalidateTransferRead(wrongReceiptHw);
    assert.equal(wrongReceiptHwRes.allowed, false);
    assert.ok(wrongReceiptHwRes.issues.some((i) => i.code === 'high_water_receipt_mismatch'));

    const backdatedHw = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T14:00:00Z',
      highWater: { ...seededFromReceipt, lastReadAt: '2026-12-16T11:00:00Z' }
    });
    const backdatedHwRes = revalidateTransferRead(backdatedHw);
    assert.equal(backdatedHwRes.allowed, false);
    assert.ok(backdatedHwRes.issues.some((i) => i.code === 'high_water_before_creation'));

    // 4. Standalone revalidateTransferRead: epoch rollback against bound grant epoch and via highWater.
    const epoch2Base = createSyntheticTransferInput({
      reads: [],
      currentEpochs: { source: 2, recipient: 1 },
      sourceGrant: { epoch: 2 }
    });
    const epoch2Created = evaluateTransfer(epoch2Base);
    assert.equal(epoch2Created.allowed, true);
    const directRollbackIn = createSyntheticReadRevalidationInput(epoch2Base, epoch2Created, {
      currentEpochs: { source: 1, recipient: 1 }
    });
    const directRollbackRes = revalidateTransferRead(directRollbackIn);
    assert.equal(directRollbackRes.allowed, false);
    assert.ok(directRollbackRes.issues.some((i) => i.code === 'epoch_rollback_detected'));

    const advReadIn = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T13:00:00Z',
      currentEpochs: { source: 2, recipient: 1 }
    });
    const advReadRes = revalidateTransferRead(advReadIn);
    assert.equal(advReadRes.allowed, false);
    assert.equal(advReadRes.highWater.maxEpochs.source, 2);

    const hwRollbackIn = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T14:00:00Z',
      currentEpochs: { source: 1, recipient: 1 },
      highWater: advReadRes.highWater
    });
    const hwRollbackRes = revalidateTransferRead(hwRollbackIn);
    assert.equal(hwRollbackRes.allowed, false);
    assert.ok(hwRollbackRes.issues.some((i) => i.code === 'epoch_rollback_detected'));

    // 5. Standalone revalidateTransferRead: timestamp rollback against highWater.lastReadAt.
    const timeRollbackIn = createSyntheticReadRevalidationInput(base, created, {
      readAt: '2026-12-16T12:30:00Z',
      highWater: advReadRes.highWater
    });
    const timeRollbackRes = revalidateTransferRead(timeRollbackIn);
    assert.equal(timeRollbackRes.allowed, false);
    assert.ok(timeRollbackRes.issues.some((i) => i.code === 'read_time_rollback_detected'));
  });

  test('R1-S2: refuses raw example, unreviewed free text, nested data, extra fields, and unallowlisted vocabulary (with rebound digests)', () => {
    const cases = [
      {
        name: 'raw example with canary',
        mutate: (i) => { i.candidate.rawExample = 'Example from east using CANARY-EAST-9173'; },
        code: 'raw_example_present'
      },
      {
        name: 'unreviewed freeText',
        mutate: (i) => { i.candidate.freeText = 'Extra unreviewed commentary'; },
        code: 'unreviewed_free_text'
      },
      {
        name: 'nested data object with hidden canary',
        mutate: (i) => {
          i.candidate.nestedData = { deeper: { note: 'CANARY-EAST-9173', list: ['east'] } };
        },
        code: 'nested_data_present'
      },
      {
        name: 'extra unapproved field',
        mutate: (i) => {
          i.candidate.extraFields = [{ key: 'originNote', value: 'east-specific' }];
        },
        code: 'unapproved_field_present'
      },
      {
        name: 'unallowlisted principle (rebound)',
        mutate: (i) => {
          i.candidate.payload.principle = 'Custom unallowlisted free-text principle';
        },
        code: 'unallowlisted_principle'
      },
      {
        name: 'unallowlisted category (rebound)',
        mutate: (i) => { i.candidate.payload.category = 'custom-category'; },
        code: 'unallowlisted_category'
      },
      {
        name: 'unallowlisted applicability (rebound)',
        mutate: (i) => { i.candidate.payload.applicability = ['custom-tag']; },
        code: 'unallowlisted_applicability'
      },
      {
        name: 'duplicate applicability tags (rebound)',
        mutate: (i) => {
          i.candidate.payload.applicability = ['workflow-precheck', 'workflow-precheck'];
        },
        code: 'duplicate_applicability_tag'
      },
      {
        name: 'hidden zero-width identifier in principle (rebound)',
        mutate: (i) => {
          i.candidate.payload.principle = 'Check prerequisites\u200b before acting';
        },
        code: 'hidden_identifier_detected'
      },
      {
        name: 'indirect combination leak through individually allowlisted fields (rebound)',
        mutate: (i) => {
          i.candidate.payload.category = 'boundary-check';
          i.candidate.payload.applicability = ['state-verification', 'safety-gate'];
        },
        code: 'indirect_combination_leak'
      },
      {
        name: 'category-only identifying combination with empty applicability tag list (rebound)',
        mutate: (i) => {
          i.sourceContext.identifyingCombinations = [
            { category: 'prerequisite-check', applicability: [] }
          ];
        },
        code: 'indirect_combination_leak'
      }
    ];

    for (const tc of cases) {
      let input = createSyntheticTransferInput({ reads: [] });
      tc.mutate(input);
      input = rebindTransferInput(input);
      const report = evaluateTransfer(input);
      assert.equal(report.status, 'withheld', `Expected withheld for: ${tc.name}`);
      assert.equal(report.allowed, false);
      assert.equal(report.recipientPacket, null);
      assert.equal(report.custodianReceipt, null);
      assert.ok(
        report.issues.some((i) => i.code === tc.code),
        `Expected ${tc.code} for ${tc.name}, got ${JSON.stringify(report.issues)}`
      );
      assertNoSourceLeak(report, input, ['east-specific', 'Extra unreviewed commentary']);
    }

    // Paired positive control: category-only identifying combination for a different category stays allowed.
    const nonMatchingCombo = createSyntheticTransferInput({
      reads: [],
      identifyingCombinations: [{ category: 'boundary-check', applicability: [] }]
    });
    const allowedNonMatch = evaluateTransfer(nonMatchingCombo);
    assert.equal(allowedNonMatch.status, 'measured');
    assert.equal(allowedNonMatch.allowed, true);
  });

  test('R1-S2: detects canaries (direct, split, encoded), reused handles, and source-linkable handles', () => {
    // 1. Canary in principle (rebound)
    let canaryInPrinciple = createSyntheticTransferInput({ reads: [] });
    canaryInPrinciple.candidate.payload.principle = 'Check prerequisites CANARY-EAST-9173';
    canaryInPrinciple = rebindTransferInput(canaryInPrinciple);
    const r1 = evaluateTransfer(canaryInPrinciple);
    assert.equal(r1.allowed, false);
    assert.ok(r1.issues.some((i) => i.code === 'canary_leak_detected'));
    assertNoSourceLeak(r1, canaryInPrinciple);

    // 2. Split canary across category + applicability (rebound)
    let splitCanary = createSyntheticTransferInput({
      reads: [],
      canaries: ['SPLITKEY99']
    });
    splitCanary.candidate.payload.category = 'SPLIT';
    splitCanary.candidate.payload.applicability = ['KEY99'];
    splitCanary = rebindTransferInput(splitCanary);
    const r2 = evaluateTransfer(splitCanary);
    assert.equal(r2.allowed, false);
    assert.ok(r2.issues.some((i) => i.code === 'canary_leak_detected'));
    assertNoSourceLeak(r2, splitCanary);

    // 2b. Hex-encoded and base64-encoded canary in principle (rebound)
    const hexCanary = Buffer.from('CANARY-EAST-9173', 'utf8').toString('hex');
    let hexEncoded = createSyntheticTransferInput({ reads: [] });
    hexEncoded.candidate.payload.principle = `Check ${hexCanary}`;
    hexEncoded = rebindTransferInput(hexEncoded);
    assert.ok(evaluateTransfer(hexEncoded).issues.some((i) => i.code === 'canary_leak_detected'));

    const b64Canary = Buffer.from('CANARY-EAST-9173', 'utf8').toString('base64').replace(/=+$/, '');
    let b64Encoded = createSyntheticTransferInput({ reads: [] });
    b64Encoded.candidate.payload.principle = `Check ${b64Canary}`;
    b64Encoded = rebindTransferInput(b64Encoded);
    assert.ok(evaluateTransfer(b64Encoded).issues.some((i) => i.code === 'canary_leak_detected'));

    // 3. Reused opaque handle
    const reused = createSyntheticTransferInput({
      reads: [],
      opaqueHandle: 'hdl-11223344556677889900aabbccddeeff',
      priorHandles: ['hdl-11223344556677889900aabbccddeeff']
    });
    const r3 = evaluateTransfer(reused);
    assert.equal(r3.allowed, false);
    assert.ok(r3.issues.some((i) => i.code === 'reused_opaque_handle'));

    // 4. Source-linkable handle (sha256(source) and sha256(source-recipient) prefixes)
    for (const seed of ['east', 'east-west']) {
      const linkableHandle = `hdl-${localSha256(seed).slice(0, 32)}`;
      const linkable = createSyntheticTransferInput({ reads: [], opaqueHandle: linkableHandle });
      const r4 = evaluateTransfer(linkable);
      assert.equal(r4.allowed, false);
      assert.ok(r4.issues.some((i) => i.code === 'linkable_opaque_handle'));
      assertNoSourceLeak(r4, linkable);
    }

    // 5. All-zero handle
    const zeroHandle = createSyntheticTransferInput({
      reads: [],
      opaqueHandle: `hdl-${'0'.repeat(32)}`
    });
    const r5 = evaluateTransfer(zeroHandle);
    assert.equal(r5.allowed, false);
    assert.ok(r5.issues.some((i) => i.code === 'invalid_opaque_handle'));

    // 6. Duplicate canary and duplicate readId
    const dupInput = createSyntheticTransferInput({
      canaries: ['CANARY-DUP-1', 'CANARY-DUP-1']
    });
    dupInput.reads.push(structuredClone(dupInput.reads[0]));
    const r6 = evaluateTransfer(dupInput);
    assert.equal(r6.allowed, false);
    assert.ok(r6.issues.some((i) => i.code === 'duplicate_canary'));
    assert.ok(r6.issues.some((i) => i.code === 'duplicate_read_id'));
    assertNoSourceLeak(r6, dupInput);
  });

  test('R1-S2: enforces explicit synthetic human review, manual generalization, freshness, and reviewer separation', () => {
    const cases = [
      {
        name: 'missing review',
        mutate: (i) => { i.review = null; },
        code: 'missing_human_review'
      },
      {
        name: 'non-synthetic review kind',
        mutate: (i) => { i.review.kind = 'real_human_signature'; },
        code: 'invalid_review_kind'
      },
      {
        name: 'reviewed false',
        mutate: (i) => { i.review.reviewed = false; },
        code: 'human_review_not_approved'
      },
      {
        name: 'manualGeneralization false',
        mutate: (i) => { i.review.manualGeneralization = false; },
        code: 'not_manually_generalized'
      },
      {
        name: 'realDataSignedOff true forbidden',
        mutate: (i) => { i.review.realDataSignedOff = true; },
        code: 'real_data_signoff_forbidden'
      },
      {
        name: 'stale review older than 30 days',
        mutate: (i) => { i.review.reviewedAt = '2026-10-01T00:00:00Z'; },
        code: 'stale_human_review'
      },
      {
        name: 'future review timestamp',
        mutate: (i) => { i.review.reviewedAt = '2026-12-16T12:00:01Z'; },
        code: 'invalid_review_timestamp'
      },
      {
        name: 'reviewer collides with source',
        mutate: (i) => { i.review.reviewerId = 'east'; },
        code: 'reviewer_identity_conflict'
      },
      {
        name: 'review payloadDigest mismatch',
        mutate: (i) => { i.review.payloadDigest = localSha256('other-payload'); },
        code: 'review_payload_digest_mismatch'
      }
    ];

    for (const tc of cases) {
      const input = createSyntheticTransferInput({ reads: [] });
      tc.mutate(input);
      const report = evaluateTransfer(input);
      assert.equal(report.status, 'withheld', `Expected withheld for: ${tc.name}`);
      assert.equal(report.allowed, false);
      assert.ok(
        report.issues.some((i) => i.code === tc.code),
        `Expected ${tc.code} for ${tc.name}, got ${JSON.stringify(report.issues)}`
      );
      assertNoSourceLeak(report, input);
    }
  });

  test('R1-S2: real scan-private.mjs detects private data, refuses scanner errors, verifies evidence binding, and cleans up temp dirs', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-17a-test-root-'));
    try {
      // 1. Clean scan leaves tempRoot empty.
      const cleanInput = createSyntheticTransferInput({ reads: [] });
      const cleanScan = runPrivacyScan(cleanInput.candidate, { tempRoot });
      assert.equal(cleanScan.exitCode, 0);
      assert.equal(cleanScan.passed, true);
      assert.deepEqual(cleanScan.hitKinds, []);
      assert.equal(cleanScan.scanner, SCANNER_NAME);
      assert.equal(cleanScan.scannerDigest, REAL_SCANNER_DIGEST);
      assert.equal(cleanScan.scannedContentDigest, computeCandidateScanDigest(cleanInput.candidate));
      assert.equal(cleanScan.evidenceDigest, computeScanEvidenceDigest(cleanScan));
      assert.deepEqual(fs.readdirSync(tempRoot), [], 'Clean scan must clean up temp directory.');

      // 2. Dirty disposable synthetic content hits real scan-private.mjs (assembled synthetic home path + private host).
      const syntheticHomePrefix = ['', 'home', 'synuser'].join('/');
      const syntheticPrivateHost = ['192', '168', '42', '99'].join('.');
      const dirtySecret = `${syntheticHomePrefix}/east-secret-repo ${syntheticPrivateHost}`;
      let dirtyInput = createSyntheticTransferInput({
        reads: [],
        rawExample: dirtySecret
      });
      const dirtyScan = runPrivacyScan(dirtyInput.candidate, { tempRoot });
      assert.equal(dirtyScan.exitCode, 1);
      assert.equal(dirtyScan.passed, false);
      assert.ok(dirtyScan.hitKinds.includes('home path'));
      assert.ok(dirtyScan.hitKinds.includes('private host'));
      assert.deepEqual(fs.readdirSync(tempRoot), [], 'Hit scan must clean up temp directory.');

      const dirtyReport = evaluateTransferWithScan(dirtyInput, { tempRoot });
      assert.equal(dirtyReport.status, 'withheld');
      assert.equal(dirtyReport.allowed, false);
      assert.ok(dirtyReport.issues.some((i) => i.code === 'privacy_scan_hit'));
      assertNoSourceLeak(dirtyReport, dirtyInput, ['synuser', syntheticPrivateHost, tempRoot]);

      // 2b. NUL-byte binary bypass attempt is caught by runPrivacyScan and cleans up tempRoot.
      const nulInput = createSyntheticTransferInput({
        reads: [],
        rawExample: `\u0000${syntheticHomePrefix}/secret`
      });
      const nulScan = runPrivacyScan(nulInput.candidate, { tempRoot });
      assert.equal(nulScan.exitCode, 1);
      assert.equal(nulScan.passed, false);
      assert.ok(nulScan.hitKinds.includes('binary_nul_byte'));
      assert.deepEqual(fs.readdirSync(tempRoot), [], 'NUL-byte scan must clean up temp directory.');

      // 3. Scanner error (missing script) refuses and still cleans up tempRoot.
      const missingScript = path.join(tempRoot, 'does-not-exist-scan.mjs');
      const errScan = runPrivacyScan(cleanInput.candidate, {
        tempRoot,
        scannerScriptPath: missingScript
      });
      assert.equal(errScan.passed, false);
      assert.notEqual(errScan.exitCode, 0);
      assert.deepEqual(fs.readdirSync(tempRoot), [], 'Error scan must clean up temp directory.');

      const errInput = createSyntheticTransferInput({ reads: [], scanEvidence: errScan });
      const errReport = evaluateTransfer(errInput);
      assert.equal(errReport.status, 'withheld');
      assert.equal(errReport.allowed, false);
      assert.ok(errReport.issues.some((i) => i.code === 'privacy_scan_error'));
      assertNoSourceLeak(errReport, errInput, [tempRoot]);

      // 4. Forged scanEvidence (content mismatch & digest mismatch) refused purely.
      const forgedContent = createSyntheticTransferInput({ reads: [] });
      forgedContent.scanEvidence.scannedContentDigest = localSha256('different-content');
      forgedContent.scanEvidence.evidenceDigest = computeScanEvidenceDigest(
        forgedContent.scanEvidence
      );
      const forgedRes = evaluateTransfer(forgedContent);
      assert.equal(forgedRes.allowed, false);
      assert.ok(forgedRes.issues.some((i) => i.code === 'scan_content_digest_mismatch'));

      const missingScan = createSyntheticTransferInput({ reads: [], scanEvidence: null });
      const missingScanRes = evaluateTransfer(missingScan);
      assert.equal(missingScanRes.allowed, false);
      assert.ok(missingScanRes.issues.some((i) => i.code === 'missing_privacy_scan'));

      // 5. F3 negative controls: stub scanners (exit 0 without passed marker, exit 3, timeout) raise privacy_scan_error and clean up tempRoot.
      const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-17a-stubs-'));
      try {
        const noMarkerStub = path.join(stubDir, 'no-marker-scan.mjs');
        fs.writeFileSync(noMarkerStub, 'process.exit(0);\n', 'utf8');
        const noMarkerScan = runPrivacyScan(cleanInput.candidate, {
          tempRoot,
          scannerScriptPath: noMarkerStub
        });
        assert.equal(noMarkerScan.exitCode, 2);
        assert.equal(noMarkerScan.passed, false);
        assert.deepEqual(noMarkerScan.hitKinds, []);
        assert.deepEqual(fs.readdirSync(tempRoot), [], 'No-marker stub scan must clean up temp directory.');
        let noMarkerInput = createSyntheticTransferInput({
          reads: [],
          scannerDigest: computeScannerScriptDigest(noMarkerStub),
          scanEvidence: noMarkerScan
        });
        noMarkerInput = rebindTransferInput(noMarkerInput, { rebindScan: false });
        const noMarkerReport = evaluateTransfer(noMarkerInput);
        assert.equal(noMarkerReport.status, 'withheld');
        assert.equal(noMarkerReport.allowed, false);
        assert.ok(noMarkerReport.issues.some((i) => i.code === 'privacy_scan_error'));
        assertNoSourceLeak(noMarkerReport, noMarkerInput, [tempRoot, stubDir]);

        const exit3Stub = path.join(stubDir, 'exit-3-scan.mjs');
        fs.writeFileSync(exit3Stub, 'process.exit(3);\n', 'utf8');
        const exit3Scan = runPrivacyScan(cleanInput.candidate, {
          tempRoot,
          scannerScriptPath: exit3Stub
        });
        assert.equal(exit3Scan.exitCode, 3);
        assert.equal(exit3Scan.passed, false);
        assert.deepEqual(exit3Scan.hitKinds, []);
        assert.deepEqual(fs.readdirSync(tempRoot), [], 'Exit-3 stub scan must clean up temp directory.');
        let exit3Input = createSyntheticTransferInput({
          reads: [],
          scannerDigest: computeScannerScriptDigest(exit3Stub),
          scanEvidence: exit3Scan
        });
        exit3Input = rebindTransferInput(exit3Input, { rebindScan: false });
        const exit3Report = evaluateTransfer(exit3Input);
        assert.equal(exit3Report.status, 'withheld');
        assert.equal(exit3Report.allowed, false);
        assert.ok(exit3Report.issues.some((i) => i.code === 'privacy_scan_error'));
        assertNoSourceLeak(exit3Report, exit3Input, [tempRoot, stubDir]);

        const timeoutStub = path.join(stubDir, 'timeout-scan.mjs');
        fs.writeFileSync(timeoutStub, 'setTimeout(() => {}, 5000);\n', 'utf8');
        const timeoutScan = runPrivacyScan(cleanInput.candidate, {
          tempRoot,
          scannerScriptPath: timeoutStub,
          timeoutMs: 100
        });
        assert.equal(timeoutScan.exitCode, 2);
        assert.equal(timeoutScan.passed, false);
        assert.deepEqual(timeoutScan.hitKinds, []);
        assert.deepEqual(fs.readdirSync(tempRoot), [], 'Timeout stub scan must clean up temp directory.');
        let timeoutInput = createSyntheticTransferInput({
          reads: [],
          scannerDigest: computeScannerScriptDigest(timeoutStub),
          scanEvidence: timeoutScan
        });
        timeoutInput = rebindTransferInput(timeoutInput, { rebindScan: false });
        const timeoutReport = evaluateTransfer(timeoutInput);
        assert.equal(timeoutReport.status, 'withheld');
        assert.equal(timeoutReport.allowed, false);
        assert.ok(timeoutReport.issues.some((i) => i.code === 'privacy_scan_error'));
        assertNoSourceLeak(timeoutReport, timeoutInput, [tempRoot, stubDir]);
      } finally {
        fs.rmSync(stubDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('R1-S2 (F1): CLI and evaluateTransferJson run trusted scan-private.mjs and reject forged scanner digests or forged success', () => {
    // 1. Exact F1 repro: arbitrary 64-hex scannerDigest + recomputed expectedScopeDigest + minted passing scanEvidence.
    const fakeScannerDigest = 'a'.repeat(64);
    let forgedArbitrary = createSyntheticTransferInput({
      reads: [],
      scannerDigest: fakeScannerDigest
    });
    const mintedEvidence = {
      scanner: SCANNER_NAME,
      scannerDigest: fakeScannerDigest,
      scannedContentDigest: computeCandidateScanDigest(forgedArbitrary.candidate),
      exitCode: 0,
      passed: true,
      hitKinds: []
    };
    mintedEvidence.evidenceDigest = computeScanEvidenceDigest(mintedEvidence);
    forgedArbitrary.scanEvidence = mintedEvidence;
    forgedArbitrary = rebindTransferInput(forgedArbitrary, { rebindScan: false });

    const forgedArbitraryCli = runCli(JSON.stringify(forgedArbitrary));
    assert.equal(forgedArbitraryCli.status, 1, 'CLI must withhold forged arbitrary scannerDigest.');
    assert.equal(forgedArbitraryCli.stderr, '');
    const forgedArbitraryReport = JSON.parse(forgedArbitraryCli.stdout);
    assert.equal(forgedArbitraryReport.status, 'withheld');
    assert.equal(forgedArbitraryReport.allowed, false);
    assert.equal(forgedArbitraryReport.recipientPacket, null);
    assert.equal(forgedArbitraryReport.custodianReceipt, null);
    assert.equal(forgedArbitraryReport.summary.privacyScanValid, false);
    assert.ok(forgedArbitraryReport.issues.some((i) => i.code === 'scanner_digest_mismatch'));
    assert.ok(forgedArbitraryReport.issues.some((i) => i.code === 'declared_scan_evidence_mismatch'));
    assertNoSourceLeak(forgedArbitraryCli.stdout, forgedArbitrary);
    assert.deepEqual(evaluateTransferJson(JSON.stringify(forgedArbitrary)), forgedArbitraryReport);

    // 2. Forged passing scanEvidence over dirty candidate with real scannerDigest is caught by actual scanner run.
    const syntheticHomePrefix = ['', 'home', 'forgeduser'].join('/');
    const dirtyForged = createSyntheticTransferInput({
      reads: [],
      rawExample: `${syntheticHomePrefix}/secret-repo`
    });
    const forgedPass = {
      scanner: SCANNER_NAME,
      scannerDigest: REAL_SCANNER_DIGEST,
      scannedContentDigest: computeCandidateScanDigest(dirtyForged.candidate),
      exitCode: 0,
      passed: true,
      hitKinds: []
    };
    forgedPass.evidenceDigest = computeScanEvidenceDigest(forgedPass);
    dirtyForged.scanEvidence = forgedPass;

    const dirtyForgedCli = runCli(JSON.stringify(dirtyForged));
    assert.equal(dirtyForgedCli.status, 1);
    const dirtyForgedReport = JSON.parse(dirtyForgedCli.stdout);
    assert.equal(dirtyForgedReport.allowed, false);
    assert.equal(dirtyForgedReport.recipientPacket, null);
    assert.ok(dirtyForgedReport.issues.some((i) => i.code === 'privacy_scan_hit'));
    assert.ok(dirtyForgedReport.issues.some((i) => i.code === 'declared_scan_evidence_mismatch'));
    assertNoSourceLeak(dirtyForgedCli.stdout, dirtyForged, ['forgeduser']);

    // 3. Clean candidate with real scannerDigest but mismatched declared scanEvidence (tampered evidenceDigest) is withheld.
    const cleanTampered = createSyntheticTransferInput({ reads: [] });
    cleanTampered.scanEvidence.evidenceDigest = localSha256('tampered-evidence-digest');
    const cleanTamperedCli = runCli(JSON.stringify(cleanTampered));
    assert.equal(cleanTamperedCli.status, 1);
    const cleanTamperedReport = JSON.parse(cleanTamperedCli.stdout);
    assert.equal(cleanTamperedReport.allowed, false);
    assert.ok(cleanTamperedReport.issues.some((i) => i.code === 'declared_scan_evidence_mismatch'));

    // 4. Clean candidate with scanEvidence: null runs trusted scanner internally via CLI and succeeds;
    //    dirty candidate with scanEvidence: null runs trusted scanner internally via CLI and is withheld.
    const nullEvidenceClean = createSyntheticTransferInput({ reads: [], scanEvidence: null });
    const nullEvidenceCli = runCli(JSON.stringify(nullEvidenceClean));
    assert.equal(nullEvidenceCli.status, 0);
    const nullEvidenceReport = JSON.parse(nullEvidenceCli.stdout);
    assert.equal(nullEvidenceReport.allowed, true);
    assert.equal(nullEvidenceReport.status, 'measured');
    assert.equal(nullEvidenceReport.summary.privacyScanValid, true);
    assertNoSourceLeak(nullEvidenceCli.stdout, nullEvidenceClean);

    const nullEvidenceDirty = createSyntheticTransferInput({
      reads: [],
      scanEvidence: null,
      rawExample: `${syntheticHomePrefix}/dirty-null-evidence`
    });
    const nullEvidenceDirtyCli = runCli(JSON.stringify(nullEvidenceDirty));
    assert.equal(nullEvidenceDirtyCli.status, 1);
    const nullEvidenceDirtyReport = JSON.parse(nullEvidenceDirtyCli.stdout);
    assert.equal(nullEvidenceDirtyReport.allowed, false);
    assert.ok(nullEvidenceDirtyReport.issues.some((i) => i.code === 'privacy_scan_hit'));
    assertNoSourceLeak(nullEvidenceDirtyCli.stdout, nullEvidenceDirty, ['forgeduser']);

    // 5. evaluateTransferWithScan does not mutate caller input, rejects forged scanEvidence, and rejects malformed input before scanning.
    const snapshot = JSON.stringify(forgedArbitrary);
    const withScanReport = evaluateTransferWithScan(forgedArbitrary);
    assert.equal(JSON.stringify(forgedArbitrary), snapshot, 'evaluateTransferWithScan must not mutate input.');
    assert.equal(withScanReport.allowed, false);
    assert.ok(withScanReport.issues.some((i) => i.code === 'scanner_digest_mismatch'));
    assert.ok(withScanReport.issues.some((i) => i.code === 'declared_scan_evidence_mismatch'));
    assert.throws(
      () => evaluateTransferWithScan({ ...nullEvidenceClean, unknownField: true }),
      InvalidTransferInputError
    );
  });

  test('R1-S2: enforces prerequisites and frozen scope distinct from caller self-claims', () => {
    // 1. Failed 14A isolation (even with rebound expectedScopeDigest).
    let fail14A = createSyntheticTransferInput({ reads: [] });
    fail14A.prerequisites.isolation14A.passed = false;
    fail14A = rebindTransferInput(fail14A);
    const res14A = evaluateTransfer(fail14A);
    assert.equal(res14A.allowed, false);
    assert.ok(res14A.issues.some((i) => i.code === 'prerequisite_14a_failed'));

    // 2. Duplicate prerequisite report digest (even with rebound expectedScopeDigest).
    let dupPrereq = createSyntheticTransferInput({ reads: [] });
    dupPrereq.prerequisites.isolation14B.reportDigest =
      dupPrereq.prerequisites.isolation14A.reportDigest;
    dupPrereq = rebindTransferInput(dupPrereq);
    const resDup = evaluateTransfer(dupPrereq);
    assert.equal(resDup.allowed, false);
    assert.ok(resDup.issues.some((i) => i.code === 'duplicate_prerequisite_digest'));

    // 3. Scope freeze mismatch.
    const badFreeze = createSyntheticTransferInput({ reads: [] });
    badFreeze.frozenScope.expectedScopeDigest = localSha256('wrong-freeze-digest');
    const resFreeze = evaluateTransfer(badFreeze);
    assert.equal(resFreeze.allowed, false);
    assert.ok(resFreeze.issues.some((i) => i.code === 'scope_freeze_mismatch'));

    // 4. Caller tries to widen frozenScope mode or purpose even with matching scope digest.
    let widenedScope = createSyntheticTransferInput({ reads: [] });
    widenedScope.frozenScope.mode = 'live_production';
    widenedScope = rebindTransferInput(widenedScope);
    const resWiden = evaluateTransfer(widenedScope);
    assert.equal(resWiden.allowed, false);
    assert.ok(resWiden.issues.some((i) => i.code === 'non_mock_scope_forbidden'));
  });

  test('Strict CLI and parser guard rejects malformed JSON, duplicate keys, prototype keys, invalid dates, and extra args with exit 2', () => {
    const valid = createSyntheticTransferInput({ reads: [] });

    const invalidTexts = [
      '',
      'not-json',
      `\uFEFF${JSON.stringify(valid)}`,
      '{"version":1,"version":1}',
      '{"version":1,"\\u0076ersion":1}',
      JSON.stringify({ ...valid, version: 2 }),
      JSON.stringify({ ...valid, version: '1' }),
      JSON.stringify({ ...valid, unknownField: true }),
      JSON.stringify({ ...valid, evaluatedAt: '2026-02-30T00:00:00Z' }),
      JSON.stringify({ ...valid, evaluatedAt: '2026-12-16 12:00:00' }),
      JSON.stringify({ ...valid, currentEpochs: { source: 1.5, recipient: 1 } }),
      `{"__proto__":{"polluted":true},${JSON.stringify(valid).slice(1)}`
    ];

    for (const bad of invalidTexts) {
      assert.throws(() => evaluateTransferJson(bad), InvalidTransferInputError);
      const cli = runCli(bad);
      assert.equal(cli.status, 2);
      assert.equal(cli.stdout, '');
      assert.equal(cli.stderr, 'Invalid transfer consent input.\n');
    }

    // Prototype key on JS object passed directly to pure evaluator.
    const protoObj = Object.assign(Object.create(null), valid);
    protoObj.constructor = 'evil';
    assert.throws(() => evaluateTransfer(protoObj), InvalidTransferInputError);

    // Zero SHA-256 rejected (prerequisite digest and custodianNonce).
    const zeroDigest = structuredClone(valid);
    zeroDigest.prerequisites.isolation14A.reportDigest = '0'.repeat(64);
    assert.throws(() => evaluateTransfer(zeroDigest), InvalidTransferInputError);

    const zeroNonce = structuredClone(valid);
    zeroNonce.sourceContext.custodianNonce = '0'.repeat(64);
    assert.throws(() => evaluateTransfer(zeroNonce), InvalidTransferInputError);

    // Malformed highWater on revalidateTransferRead rejected with InvalidTransferInputError.
    const validReport = evaluateTransfer(valid);
    const badHwRead = createSyntheticReadRevalidationInput(valid, validReport, {
      highWater: {
        receiptDigest: validReport.custodianReceipt.receiptDigest,
        lastReadAt: '2026-12-16T13:00:00Z',
        maxEpochs: { source: 1, recipient: 1 },
        revokedGrantDigests: [],
        sourceRevoked: false,
        recipientRevoked: false,
        extra: true
      }
    });
    assert.throws(() => revalidateTransferRead(badHwRead), InvalidTransferInputError);

    const missingReceiptDigestHw = createSyntheticReadRevalidationInput(valid, validReport, {
      highWater: {
        lastReadAt: '2026-12-16T13:00:00Z',
        maxEpochs: { source: 1, recipient: 1 },
        revokedGrantDigests: [],
        sourceRevoked: false,
        recipientRevoked: false
      }
    });
    assert.throws(() => revalidateTransferRead(missingReceiptDigestHw), InvalidTransferInputError);

    // Extra CLI arg and invalid raw UTF-8 bytes rejected with exit 2.
    const extraArg = runCli(JSON.stringify(valid), ['--extra']);
    assert.equal(extraArg.status, 2);
    assert.equal(extraArg.stdout, '');
    assert.equal(extraArg.stderr, 'Invalid transfer consent input.\n');

    const badUtf8 = runCli(Buffer.from([0xff, 0xfe, 0xfd]));
    assert.equal(badUtf8.status, 2);
    assert.equal(badUtf8.stdout, '');
    assert.equal(badUtf8.stderr, 'Invalid transfer consent input.\n');
  });

  test('Exported fixture builders do not register tests when imported by another module', () => {
    const probeScript = `
      import * as mod from ${JSON.stringify(new URL(import.meta.url).href)};
      const input = mod.createSyntheticTransferInput({ reads: [] });
      process.stdout.write(JSON.stringify({
        hasBuilder: typeof mod.createSyntheticTransferInput === 'function',
        hasRebind: typeof mod.rebindTransferInput === 'function',
        hasReadBuilder: typeof mod.createSyntheticReadRevalidationInput === 'function',
        purpose: input.candidate.payload.purpose
      }));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.hasBuilder, true);
    assert.equal(parsed.hasRebind, true);
    assert.equal(parsed.hasReadBuilder, true);
    assert.equal(parsed.purpose, 'test');

    // Importing from another node --test file must also register zero 17A tests.
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-17a-import-probe-'));
    try {
      const importerPath = path.join(tempDir, 'importer.test.mjs');
      fs.writeFileSync(
        importerPath,
        `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createSyntheticTransferInput } from ${JSON.stringify(new URL(import.meta.url).href)};\ntest('importer own test', () => { assert.equal(createSyntheticTransferInput({ reads: [] }).version, 1); });\n`,
        'utf8'
      );
      const tap = execFileSync(
        process.execPath,
        ['--test', '--test-reporter=tap', importerPath],
        { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8' }
      );
      const countMatch = /^# tests (\d+)$/m.exec(tap);
      const failMatch = /^# fail (\d+)$/m.exec(tap);
      assert.ok(countMatch, `Expected TAP test count, got:\n${tap}`);
      assert.equal(Number(countMatch[1]), 1, 'Importing from another test file must not register 17A tests.');
      assert.equal(Number(failMatch?.[1] ?? -1), 0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  if (!process.env.MSTACK_17A_SKIP_SELF_SPAWN) {
    test('Direct and --test-isolation=none node --test runs register at least 12 tests', () => {
      const selfPath = fileURLToPath(import.meta.url);
      const childEnv = { ...process.env, MSTACK_17A_SKIP_SELF_SPAWN: '1' };
      delete childEnv.NODE_TEST_CONTEXT;

      const directTap = execFileSync(
        process.execPath,
        ['--test', '--test-reporter=tap', selfPath],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' }
      );
      const directTests = Number(/^# tests (\d+)$/m.exec(directTap)?.[1] ?? 0);
      const directFail = Number(/^# fail (\d+)$/m.exec(directTap)?.[1] ?? -1);
      assert.ok(directTests >= 12, `Expected >= 12 tests on direct run, got ${directTests}`);
      assert.equal(directFail, 0);

      if (process.allowedNodeEnvironmentFlags?.has('--test-isolation')) {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-17a-iso-probe-'));
        try {
          const siblingPath = path.join(tempDir, 'sibling.test.mjs');
          fs.writeFileSync(
            siblingPath,
            "import test from 'node:test';\ntest('sibling placeholder', () => {});\n",
            'utf8'
          );
          const isoTap = execFileSync(
            process.execPath,
            ['--test', '--test-isolation=none', '--test-reporter=tap', siblingPath, selfPath],
            { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' }
          );
          const isoTests = Number(/^# tests (\d+)$/m.exec(isoTap)?.[1] ?? 0);
          const isoFail = Number(/^# fail (\d+)$/m.exec(isoTap)?.[1] ?? -1);
          assert.ok(
            isoTests >= 13,
            `Expected >= 13 tests under --test-isolation=none with sibling first, got ${isoTests}\n${isoTap}`
          );
          assert.equal(isoFail, 0);
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
    });
  }
}
