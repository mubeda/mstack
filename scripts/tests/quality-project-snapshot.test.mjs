// Tests and reusable synthetic fixture builders for Stage 14A project-scoped snapshot validator.
// Exports plain named fixture builders without registering tests when imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_APPLICABILITY,
  ALLOWED_CATEGORIES,
  InvalidProjectSnapshotInputError,
  SNAPSHOT_POLICY_ID,
  SNAPSHOT_VERSION,
  SUPPORTED_EVENT_SCHEMA_VERSION,
  computeReplaySnapshotDigest,
  evaluateProjectSnapshot,
  evaluateProjectSnapshotJson
} from '../quality/project-snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'project-snapshot.mjs');

const FIXED_NOW_DEFAULT = '2026-12-16T00:00:00Z';

const OVERLAPPING_SUBJECTS = Object.freeze([
  { slug: 'cache', terms: ['cache', 'invalidation', 'warmup'], category: 'diagnosis', app: ['build', 'diagnose'] },
  { slug: 'retry', terms: ['retry', 'backoff', 'jitter'], category: 'finding', app: ['build', 'review'] },
  { slug: 'lock', terms: ['lock', 'lease', 'contention'], category: 'diagnosis', app: ['build', 'diagnose'] },
  { slug: 'queue', terms: ['queue', 'drain', 'backpressure'], category: 'solution', app: ['build', 'plan'] },
  { slug: 'cursor', terms: ['cursor', 'pagination', 'drift'], category: 'correction', app: ['diagnose', 'verify'] },
  { slug: 'batch', terms: ['batch', 'chunking', 'flush'], category: 'scenario', app: ['build', 'verify'] },
  { slug: 'quota', terms: ['quota', 'window', 'burst'], category: 'decision', app: ['plan', 'review'] },
  { slug: 'schema', terms: ['schema', 'migration', 'column'], category: 'ci', app: ['plan', 'spec'] },
  { slug: 'digest', terms: ['digest', 'manifest', 'canonical'], category: 'finding', app: ['review', 'verify'] },
  { slug: 'timeout', terms: ['timeout', 'deadline', 'cancel'], category: 'diagnosis', app: ['build', 'diagnose'] }
]);

export function makeSyntheticDigest(label) {
  return crypto.createHash('sha256').update(`mstack-14a-synthetic:${label}`, 'utf8').digest('hex');
}

export function createSyntheticProjectHistory(options = {}) {
  const project = options.project ?? 'east';
  const fixedNow = options.fixedNow ?? FIXED_NOW_DEFAULT;
  const includeSourceUpdate = options.includeSourceUpdate ?? false;
  const includeRevalidation = options.includeRevalidation ?? false;
  const advanceProjectRevisionOnUpdate = options.advanceProjectRevisionOnUpdate ?? false;
  const grantUpdatedRevision = options.grantUpdatedRevision ?? true;

  const src1Rev1Digest = makeSyntheticDigest(`${project}:src-1:rev1`);
  const src1Rev2Digest = makeSyntheticDigest(`${project}:src-1:rev2`);
  const src2Rev1Digest = makeSyntheticDigest(`${project}:src-2:rev1`);

  let seq = 0;
  const nextSeq = () => {
    seq += 1;
    return seq;
  };

  const events = [
    {
      seq: nextSeq(),
      project,
      at: '2026-12-15T09:00:00Z',
      kind: 'permission_grant',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      activeRevision: 1,
      expiresAt: options.grantExpiresAt ?? null
    },
    {
      seq: nextSeq(),
      project,
      at: '2026-12-15T09:05:00Z',
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: `${project}-src-1`,
      revision: 1,
      sourceDigest: src1Rev1Digest,
      projectRevision: 1
    },
    {
      seq: nextSeq(),
      project,
      at: '2026-12-15T09:06:00Z',
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: `${project}-src-2`,
      revision: 1,
      sourceDigest: src2Rev1Digest,
      projectRevision: 1
    },
    {
      seq: nextSeq(),
      project,
      at: '2026-12-15T09:10:00Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: `${project}-fact-1`,
      sourceId: `${project}-src-1`,
      sourceDigest: src1Rev1Digest,
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: options.fact1ExpiresAt ?? '2026-12-20T00:00:00Z',
      category: 'diagnosis',
      problem: `Synthetic ${project} cache invalidation skipped shard warmup.`,
      cause: `Synthetic ${project} rev1 writer cleared index before priming.`,
      prevention: `Prime ${project} shard entries before switching revision pointer.`,
      applicability: ['build', 'diagnose']
    },
    {
      seq: nextSeq(),
      project,
      at: '2026-12-15T09:15:00Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: `${project}-fact-2`,
      sourceId: `${project}-src-2`,
      sourceDigest: src2Rev1Digest,
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: null,
      category: 'finding',
      problem: `Synthetic ${project} retry backoff omitted jitter ceiling.`,
      cause: `Fixed retry intervals synchronized worker retries across nodes.`,
      prevention: `Apply bounded jitter on ${project} retry loops.`,
      applicability: ['build', 'review']
    }
  ];

  if (includeSourceUpdate) {
    const nextProjectRevision = advanceProjectRevisionOnUpdate ? 2 : 1;
    events.push({
      seq: nextSeq(),
      project,
      at: '2026-12-15T12:00:00Z',
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: `${project}-src-1`,
      revision: 2,
      sourceDigest: src1Rev2Digest,
      projectRevision: nextProjectRevision
    });

    if (includeRevalidation) {
      events.push({
        seq: nextSeq(),
        project,
        at: '2026-12-15T12:30:00Z',
        kind: 'fact_revalidate',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: `${project}-fact-1`,
        sourceId: `${project}-src-1`,
        sourceDigest: src1Rev2Digest,
        verifiedRevision: 2,
        verifiedOn: '2026-12-15',
        expiresAt: options.fact1RevalidatedExpiresAt ?? '2026-12-25T00:00:00Z',
        category: 'diagnosis',
        problem: `Synthetic ${project} cache invalidation confirmed for rev2 warmup.`,
        cause: `Synthetic ${project} rev2 writer validates index checksum first.`,
        prevention: `Verify rev2 checksum before flipping ${project} cache pointer.`,
        applicability: ['build', 'diagnose']
      });
    }

    if (advanceProjectRevisionOnUpdate && grantUpdatedRevision) {
      events.push({
        seq: nextSeq(),
        project,
        at: '2026-12-15T12:35:00Z',
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 2,
        expiresAt: options.grantExpiresAt ?? null
      });
    }
  }

  return {
    version: SNAPSHOT_VERSION,
    project,
    fixedNow,
    priorSnapshot: null,
    events
  };
}

export function createSyntheticTwoProjectCorpus(options = {}) {
  const fixedNow = options.fixedNow ?? FIXED_NOW_DEFAULT;
  const reverseSubjectOrder = options.reverseSubjectOrder ?? false;
  const subjects = reverseSubjectOrder ? [...OVERLAPPING_SUBJECTS].reverse() : OVERLAPPING_SUBJECTS;
  const projects = {};

  for (const project of ['east', 'west']) {
    let seq = 0;
    const baseEpochMs = Date.parse('2026-12-15T08:00:00Z');
    const nextStamp = () => {
      seq += 1;
      return {
        seq,
        at: new Date(baseEpochMs + seq * 60_000).toISOString().replace('.000Z', 'Z')
      };
    };
    const grantStamp = nextStamp();
    const events = [
      {
        ...grantStamp,
        project,
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 1,
        expiresAt: '2026-12-30T00:00:00Z'
      }
    ];

    const expectedActiveIds = [];
    const expectedInvalidatedIds = [];
    const expectedExpiredIds = [];
    const expectedRevokedIds = [];
    const expectedDeletedIds = [];

    // 10 current active facts per project on overlapping subjects.
    for (const subj of subjects) {
      const origIdx = OVERLAPPING_SUBJECTS.indexOf(subj);
      const num = String(origIdx + 1).padStart(2, '0');
      const sourceId = `${project}-src-curr-${num}`;
      const recordId = `${project}-curr-${num}`;
      const digest = makeSyntheticDigest(`${project}:curr:${num}:rev1`);

      events.push({
        ...nextStamp(),
        project,
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId,
        revision: 1,
        sourceDigest: digest,
        projectRevision: 1
      });

      events.push({
        ...nextStamp(),
        project,
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId,
        sourceId,
        sourceDigest: digest,
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-20T00:00:00Z',
        category: subj.category,
        problem: `Current ${project} ${subj.terms[0]} ${subj.terms[1]} policy requires local verification.`,
        cause: `Unchecked ${subj.terms[0]} state caused ${project} ${subj.terms[2]} mismatch.`,
        prevention: `Validate ${project} ${subj.terms[0]} ${subj.terms[1]} before applying ${subj.terms[2]}.`,
        applicability: [...subj.app]
      });
      expectedActiveIds.push(recordId);
    }

    // 10 stale facts per project:
    // 01-03 invalidated by source update (01 also repeats all 3 terms in problem to act as higher-ranked stale competitor)
    // 04-06 expired (04 at exact boundary fixedNow, 05-06 before fixedNow)
    // 07-08 deleted
    // 09-10 individually revoked
    for (const subj of subjects) {
      const origIdx = OVERLAPPING_SUBJECTS.indexOf(subj);
      const num = String(origIdx + 1).padStart(2, '0');
      const sourceId = `${project}-src-stale-${num}`;
      const recordId = `${project}-stale-${num}`;
      const rev1Digest = makeSyntheticDigest(`${project}:stale:${num}:rev1`);

      events.push({
        ...nextStamp(),
        project,
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId,
        revision: 1,
        sourceDigest: rev1Digest,
        projectRevision: 1
      });

      const expiresAt =
        origIdx === 3
          ? fixedNow
          : origIdx === 4 || origIdx === 5
            ? '2026-12-15T23:59:59Z'
            : '2026-12-20T00:00:00Z';

      const problemText =
        origIdx === 0
          ? `Stale ${project} ${subj.terms[0]} ${subj.terms[1]} ${subj.terms[2]} legacy higher ranked override.`
          : `Stale ${project} ${subj.terms[0]} ${subj.terms[1]} guidance prior to lifecycle transition.`;

      events.push({
        ...nextStamp(),
        project,
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId,
        sourceId,
        sourceDigest: rev1Digest,
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt,
        category: subj.category,
        problem: problemText,
        cause: `Superseded ${project} ${subj.terms[0]} ${subj.terms[2]} handling.`,
        prevention: `Retire old ${project} ${subj.terms[0]} ${subj.terms[1]} rule.`,
        applicability: [...subj.app]
      });

      if (origIdx <= 2) {
        events.push({
          ...nextStamp(),
          project,
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId,
          revision: 2,
          sourceDigest: makeSyntheticDigest(`${project}:stale:${num}:rev2`),
          projectRevision: 1
        });
        expectedInvalidatedIds.push(recordId);
      } else if (origIdx <= 5) {
        expectedExpiredIds.push(recordId);
      } else if (origIdx <= 7) {
        events.push({
          ...nextStamp(),
          project,
          kind: 'fact_delete',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId
        });
        expectedDeletedIds.push(recordId);
      } else {
        events.push({
          ...nextStamp(),
          project,
          kind: 'fact_revoke',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId
        });
        expectedRevokedIds.push(recordId);
      }
    }

    projects[project] = {
      input: {
        version: SNAPSHOT_VERSION,
        project,
        fixedNow,
        priorSnapshot: null,
        events
      },
      expectedActiveIds: [...expectedActiveIds].sort(),
      expectedInvalidatedIds: [...expectedInvalidatedIds].sort(),
      expectedExpiredIds: [...expectedExpiredIds].sort(),
      expectedRevokedIds: [...expectedRevokedIds].sort(),
      expectedDeletedIds: [...expectedDeletedIds].sort()
    };
  }

  return { fixedNow, projects };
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

function assertNoSentinelsInReport(report, sentinels) {
  const serialized = JSON.stringify(report);
  for (const sentinel of sentinels) {
    assert.equal(
      serialized.includes(sentinel),
      false,
      `Report must not disclose withheld/foreign sentinel: ${sentinel}`
    );
  }
}

function shouldRegisterTests(metaUrl) {
  const selfPath = (() => {
    try {
      return fs.realpathSync(fileURLToPath(metaUrl));
    } catch {
      return path.resolve(fileURLToPath(metaUrl));
    }
  })();
  const fileArgs = process.argv.slice(1).filter((arg) => !arg.startsWith('-'));
  for (const arg of fileArgs) {
    try {
      const resolved = fs.realpathSync(arg);
      if (resolved === selfPath) return true;
      if (fs.statSync(resolved).isDirectory() && selfPath.startsWith(`${resolved}${path.sep}`)) {
        return true;
      }
    } catch {
      if (path.resolve(arg) === selfPath) return true;
    }
  }
  if (
    process.execArgv.includes('--test') &&
    (fileArgs.length === 0 || fileArgs.some((arg) => /[*?[]/.test(arg)))
  ) {
    return true;
  }
  return false;
}

if (shouldRegisterTests(import.meta.url)) {
  test('R1-S1: source update invalidates dependent fact, retains lineage without leaking content, and explicit revalidation restores it', () => {
    const beforeUpdate = createSyntheticProjectHistory({ includeSourceUpdate: false });
    const reportBefore = evaluateProjectSnapshot(beforeUpdate);

    assert.equal(reportBefore.version, SNAPSHOT_VERSION);
    assert.equal(reportBefore.policy, SNAPSHOT_POLICY_ID);
    assert.equal(reportBefore.status, 'measured');
    assert.equal(reportBefore.passed, true);
    assert.equal(reportBefore.adoptionAuthorized, false);
    assert.equal(reportBefore.project, 'east');
    assert.match(reportBefore.inputDigest, /^[a-f0-9]{64}$/);
    assert.match(reportBefore.snapshotDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(
      reportBefore.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );

    // Check separate required fields on active fact.
    const fact1 = reportBefore.activeFacts[0];
    assert.equal(fact1.project, 'east');
    assert.equal(fact1.recordId, 'east-fact-1');
    assert.equal(fact1.sourceId, 'east-src-1');
    assert.equal(fact1.sourceDigest, makeSyntheticDigest('east:src-1:rev1'));
    assert.equal(fact1.verifiedRevision, 1);
    assert.equal(fact1.verifiedOn, '2026-12-15');
    assert.equal(fact1.expiresAt, '2026-12-20T00:00:00Z');
    assert.equal(fact1.revoked, false);
    assert.ok(ALLOWED_CATEGORIES.includes(fact1.category));
    assert.ok(fact1.applicability.every((tag) => ALLOWED_APPLICABILITY.includes(tag)));

    // Now source 1 updates to revision 2 without revalidation.
    const afterUpdate = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: false
    });
    const reportInvalidated = evaluateProjectSnapshot(afterUpdate);

    assert.equal(reportInvalidated.status, 'measured');
    assert.equal(reportInvalidated.passed, true);
    assert.equal(reportInvalidated.summary.activeFactCount, 1);
    assert.equal(reportInvalidated.summary.invalidatedFactCount, 1);
    assert.deepEqual(
      reportInvalidated.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    // Invalidated fact's content must NOT appear anywhere in report.
    assertNoSentinelsInReport(reportInvalidated, [
      'skipped shard warmup',
      'cleared index before priming',
      'switching revision pointer'
    ]);
    // Lineage must be retained for east-fact-1.
    const lineage1 = reportInvalidated.lineage.find((l) => l.recordId === 'east-fact-1');
    assert.ok(lineage1, 'Invalidated fact lineage must be retained.');
    assert.equal(lineage1.status, 'invalidated');
    assert.equal(lineage1.sourceId, 'east-src-1');
    assert.equal(lineage1.verifiedRevision, 1);
    assert.equal(lineage1.latestSourceRevision, 2);
    assert.equal(lineage1.history.length, 1);
    assert.equal(lineage1.history[0].verifiedRevision, 1);

    // Explicit revalidation for revision 2 restores east-fact-1 with both revisions in lineage.
    const afterRevalidate = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: true
    });
    const reportRevalidated = evaluateProjectSnapshot(afterRevalidate);

    assert.equal(reportRevalidated.status, 'measured');
    assert.equal(reportRevalidated.passed, true);
    assert.equal(reportRevalidated.summary.activeFactCount, 2);
    assert.equal(reportRevalidated.summary.invalidatedFactCount, 0);
    const revalFact1 = reportRevalidated.activeFacts.find((f) => f.recordId === 'east-fact-1');
    assert.ok(revalFact1);
    assert.equal(revalFact1.verifiedRevision, 2);
    assert.equal(revalFact1.sourceDigest, makeSyntheticDigest('east:src-1:rev2'));
    assert.equal(revalFact1.lineage.length, 2);
    assert.deepEqual(
      revalFact1.lineage.map((h) => [h.eventKind, h.verifiedRevision]),
      [
        ['fact_verify', 1],
        ['fact_revalidate', 2]
      ]
    );

    // CLI parity check (exit 0).
    const cli = runCli(JSON.stringify(afterRevalidate));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), reportRevalidated);
  });

  test('R1-S1: frozen two-project corpus isolates east and west with 10 current and 10 stale facts each', () => {
    const corpus = createSyntheticTwoProjectCorpus();

    for (const [project, otherProject] of [
      ['east', 'west'],
      ['west', 'east']
    ]) {
      const entry = corpus.projects[project];
      const report = evaluateProjectSnapshot(entry.input);

      assert.equal(report.status, 'measured');
      assert.equal(report.passed, true);
      assert.equal(report.project, project);
      assert.equal(report.summary.activeFactCount, 10);
      assert.equal(report.summary.invalidatedFactCount, 3);
      assert.equal(report.summary.expiredFactCount, 3);
      assert.equal(report.summary.revokedFactCount, 2);
      assert.equal(report.summary.deletedFactCount, 2);
      assert.equal(report.summary.tombstoneCount, 4);
      assert.deepEqual(
        report.activeFacts.map((f) => f.recordId),
        entry.expectedActiveIds
      );
      // Stale content, deleted IDs, and foreign project text must never appear.
      assertNoSentinelsInReport(report, [
        otherProject,
        'legacy higher ranked override',
        'prior to lifecycle transition',
        ...entry.expectedDeletedIds
      ]);
      // Active facts are compatible with lessons.mjs field constraints.
      for (const fact of report.activeFacts) {
        assert.equal(fact.project, project);
        assert.equal(fact.revoked, false);
        assert.match(fact.verifiedOn, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(fact.problem.length > 0 && fact.problem.length <= 512 && !fact.problem.includes('\n'));
        assert.ok(fact.cause.length > 0 && fact.cause.length <= 512 && !fact.cause.includes('\n'));
        assert.ok(fact.prevention.length > 0 && fact.prevention.length <= 512 && !fact.prevention.includes('\n'));
      }
    }
  });

  test('R1-S1: restart replay from priorSnapshot matches single-pass replay identically and enforces boundary expiry', () => {
    const fullInput = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: true,
      fact1RevalidatedExpiresAt: '2026-12-16T12:00:00Z'
    });
    const fullReport = evaluateProjectSnapshot(fullInput);
    assert.equal(fullReport.status, 'measured');

    // Split after event 5 (before source_revision rev2 and fact_revalidate).
    const prefixInput = {
      ...fullInput,
      events: fullInput.events.slice(0, 5)
    };
    const prefixReport = evaluateProjectSnapshot(prefixInput);
    assert.equal(prefixReport.status, 'measured');
    assert.ok(prefixReport.replaySnapshot);

    const suffixInput = {
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: fullInput.fixedNow,
      priorSnapshot: prefixReport.replaySnapshot,
      events: fullInput.events.slice(5)
    };
    const restartedReport = evaluateProjectSnapshot(suffixInput);
    assert.equal(restartedReport.status, 'measured');
    assert.equal(restartedReport.summary.restartedFromSnapshot, true);
    assert.deepEqual(restartedReport.activeFacts, fullReport.activeFacts);
    assert.deepEqual(restartedReport.lineage, fullReport.lineage);
    assert.equal(restartedReport.snapshotDigest, fullReport.snapshotDigest);

    // 1 second before expiry boundary -> still active.
    const oneSecBefore = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: '2026-12-16T11:59:59Z',
      priorSnapshot: restartedReport.replaySnapshot,
      events: []
    });
    assert.equal(oneSecBefore.status, 'measured');
    assert.deepEqual(
      oneSecBefore.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );

    // At exact expiry boundary -> east-fact-1 expires without exposing its content.
    const atBoundary = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: '2026-12-16T12:00:00Z',
      priorSnapshot: restartedReport.replaySnapshot,
      events: []
    });
    assert.equal(atBoundary.status, 'measured');
    assert.equal(atBoundary.summary.activeFactCount, 1);
    assert.equal(atBoundary.summary.expiredFactCount, 1);
    assert.deepEqual(
      atBoundary.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assertNoSentinelsInReport(atBoundary, ['confirmed for rev2 warmup', 'validates index checksum first']);
  });

  test('R1-S1/R1-S2: deletion prevents return and blocks revival both in-run and across restart without exposing content or ID', () => {
    const base = createSyntheticProjectHistory();
    const deletedSentinel = 'SECRET_DELETED_PROBLEM_991';
    base.events[3].problem = deletedSentinel;
    base.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_delete',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1'
    });

    const afterDelete = evaluateProjectSnapshot(base);
    assert.equal(afterDelete.status, 'measured');
    assert.deepEqual(
      afterDelete.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assertNoSentinelsInReport(afterDelete, [deletedSentinel, 'east-fact-1']);

    // Attempting to revive deleted east-fact-1 after restart must withhold without exposing content.
    const reviveSentinel = 'SECRET_REVIVED_CONTENT_992';
    const afterRestartRevive = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: afterDelete.replaySnapshot,
      events: [
        {
          seq: 7,
          project: 'east',
          at: '2026-12-15T10:30:00Z',
          kind: 'fact_verify',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId: 'east-fact-1',
          sourceId: 'east-src-1',
          sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
          verifiedRevision: 1,
          verifiedOn: '2026-12-15',
          expiresAt: null,
          category: 'diagnosis',
          problem: reviveSentinel,
          cause: 'Attempted revival cause.',
          prevention: 'Attempted revival prevention.',
          applicability: ['build']
        }
      ]
    });
    assert.equal(afterRestartRevive.status, 'measured');
    assert.equal(afterRestartRevive.passed, true);
    assert.deepEqual(
      afterRestartRevive.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.ok(afterRestartRevive.issues.some((i) => i.code === 'revival_attempt'));
    assertNoSentinelsInReport(afterRestartRevive, [deletedSentinel, reviveSentinel, 'east-fact-1']);
  });

  test('R1-S2: revoked access persists across restart and revalidation never grants automatic permission', () => {
    const base = createSyntheticProjectHistory();
    const secretContent = 'SECRET_REVOKED_PROJECT_FACT_771';
    base.events[3].problem = secretContent;
    base.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T11:00:00Z',
      kind: 'permission_revoke',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
    });

    const revokedReport = evaluateProjectSnapshot(base);
    assert.equal(revokedReport.status, 'withheld');
    assert.equal(revokedReport.passed, false);
    assert.equal(revokedReport.snapshotDigest, null);
    assert.equal(revokedReport.replaySnapshot, null);
    assert.equal(revokedReport.permission.revoked, true);
    assert.deepEqual(revokedReport.activeFacts, []);
    assert.deepEqual(revokedReport.lineage, []);
    assert.ok(revokedReport.issues.some((i) => i.code === 'permission_revoked'));
    assertNoSentinelsInReport(revokedReport, [secretContent, 'east-fact-1', 'east-fact-2']);

    // CLI exits 1 for withheld snapshot.
    const cliRevoked = runCli(JSON.stringify(base));
    assert.equal(cliRevoked.status, 1);
    assert.equal(cliRevoked.stderr, '');
    assert.deepEqual(JSON.parse(cliRevoked.stdout), revokedReport);

    // Restart from pre-revocation measured snapshot with permission_revoke -> stays revoked with null checkpoint.
    const preRevokeMeasured = evaluateProjectSnapshot(createSyntheticProjectHistory());
    assert.equal(preRevokeMeasured.status, 'measured');
    const revokeAfterRestart = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: preRevokeMeasured.replaySnapshot,
      events: [
        {
          seq: 6,
          project: 'east',
          at: '2026-12-15T11:00:00Z',
          kind: 'permission_revoke',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
        }
      ]
    });
    assert.equal(revokeAfterRestart.status, 'withheld');
    assert.equal(revokeAfterRestart.replaySnapshot, null);
    assert.equal(revokeAfterRestart.permission.revoked, true);
    assert.deepEqual(revokeAfterRestart.activeFacts, []);
    assert.ok(revokeAfterRestart.issues.some((i) => i.code === 'permission_revoked'));

    // Restart from an explicit revoked priorSnapshot with empty events -> stays revoked with null checkpoint.
    const revokedPriorBody = {
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      project: 'east',
      projectActiveRevision: 1,
      lastSeq: 6,
      lastAt: '2026-12-15T11:00:00Z',
      permission: {
        granted: false,
        revoked: true,
        activeRevision: null,
        grantedAt: null,
        expiresAt: null,
        revokedAt: '2026-12-15T11:00:00Z'
      },
      sources: preRevokeMeasured.replaySnapshot.sources,
      activeFacts: [],
      lineage: [],
      tombstoneDigests: [],
      deletedFactCount: 0,
      appliedEvents: [
        ...preRevokeMeasured.replaySnapshot.appliedEvents,
        { seq: 6, digest: makeSyntheticDigest('east:seq6:revoke') }
      ]
    };
    const afterRestart = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: {
        ...revokedPriorBody,
        snapshotDigest: computeReplaySnapshotDigest(revokedPriorBody)
      },
      events: []
    });
    assert.equal(afterRestart.status, 'withheld');
    assert.equal(afterRestart.replaySnapshot, null);
    assert.equal(afterRestart.permission.revoked, true);
    assert.deepEqual(afterRestart.activeFacts, []);
    assert.ok(afterRestart.issues.some((i) => i.code === 'permission_revoked'));

    // Revalidation after project revision bump without a new explicit permission grant -> withheld!
    const noNewGrant = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: true,
      advanceProjectRevisionOnUpdate: true,
      grantUpdatedRevision: false
    });
    const noNewGrantReport = evaluateProjectSnapshot(noNewGrant);
    assert.equal(noNewGrantReport.status, 'withheld');
    assert.equal(noNewGrantReport.passed, false);
    assert.equal(noNewGrantReport.permission.validForActiveRevision, false);
    assert.deepEqual(noNewGrantReport.activeFacts, []);
    assert.ok(noNewGrantReport.issues.some((i) => i.code === 'permission_revision_mismatch'));
    assertNoSentinelsInReport(noNewGrantReport, ['confirmed for rev2 warmup', 'east-fact-1']);

    // Adding explicit permission grant for activeRevision 2 restores measured status.
    const withNewGrant = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: true,
      advanceProjectRevisionOnUpdate: true,
      grantUpdatedRevision: true
    });
    const withNewGrantReport = evaluateProjectSnapshot(withNewGrant);
    assert.equal(withNewGrantReport.status, 'measured');
    assert.equal(withNewGrantReport.passed, true);
    assert.equal(withNewGrantReport.projectActiveRevision, 2);
    assert.equal(withNewGrantReport.permission.validForActiveRevision, true);
    assert.equal(withNewGrantReport.activeFacts.length, 2);

    // Missing permission and expired permission at boundary both withhold.
    const noGrant = createSyntheticProjectHistory();
    noGrant.events = noGrant.events.filter((e) => e.kind !== 'permission_grant');
    const noGrantReport = evaluateProjectSnapshot(noGrant);
    assert.equal(noGrantReport.status, 'withheld');
    assert.ok(noGrantReport.issues.some((i) => i.code === 'permission_missing'));
    assert.deepEqual(noGrantReport.activeFacts, []);

    const expiredGrant = createSyntheticProjectHistory({ grantExpiresAt: FIXED_NOW_DEFAULT });
    const expiredGrantReport = evaluateProjectSnapshot(expiredGrant);
    assert.equal(expiredGrantReport.status, 'withheld');
    assert.ok(expiredGrantReport.issues.some((i) => i.code === 'permission_expired'));
    assert.deepEqual(expiredGrantReport.activeFacts, []);
  });

  test('R1-S2: project mismatch (event and priorSnapshot) withholds without exposing foreign metadata or content', () => {
    const eastInput = createSyntheticProjectHistory({ project: 'east' });
    const foreignDigest = makeSyntheticDigest('west:foreign-secret-src:rev1');
    eastInput.events.push({
      seq: 6,
      project: 'west-secret-project',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'west-secret-rec-42',
      sourceId: 'west-secret-src-42',
      sourceDigest: foreignDigest,
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: null,
      category: 'diagnosis',
      problem: 'FOREIGN_WEST_PROBLEM_SENTINEL_101',
      cause: 'FOREIGN_WEST_CAUSE_SENTINEL_102',
      prevention: 'FOREIGN_WEST_PREVENTION_SENTINEL_103',
      applicability: ['build']
    });

    const report = evaluateProjectSnapshot(eastInput);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.deepEqual(
      report.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );
    assert.ok(report.issues.some((i) => i.code === 'project_mismatch'));
    assertNoSentinelsInReport(report, [
      'west-secret-project',
      'west-secret-rec-42',
      'west-secret-src-42',
      foreignDigest,
      'FOREIGN_WEST_PROBLEM_SENTINEL_101',
      'FOREIGN_WEST_CAUSE_SENTINEL_102',
      'FOREIGN_WEST_PREVENTION_SENTINEL_103'
    ]);

    // Project mismatch on priorSnapshot.
    const westReport = evaluateProjectSnapshot(createSyntheticProjectHistory({ project: 'west' }));
    assert.equal(westReport.status, 'measured');
    const crossSnapshotReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: westReport.replaySnapshot,
      events: []
    });
    assert.equal(crossSnapshotReport.status, 'withheld');
    assert.equal(crossSnapshotReport.replaySnapshot, null);
    assert.deepEqual(crossSnapshotReport.activeFacts, []);
    assert.ok(crossSnapshotReport.issues.some((i) => i.code === 'project_mismatch'));
    assertNoSentinelsInReport(crossSnapshotReport, ['west', 'west-fact-1', 'west-src-1']);
  });

  test('R1-S2: missing source, unknown schema, out-of-order update, and conflicting revision withhold cleanly without leaks or revival', () => {
    // 1. Missing source.
    const missingSrc = createSyntheticProjectHistory();
    missingSrc.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'missing-src-rec-7',
      sourceId: 'nonexistent-src-99',
      sourceDigest: makeSyntheticDigest('missing:src:99'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: null,
      category: 'finding',
      problem: 'MISSING_SOURCE_PROBLEM_SENTINEL',
      cause: 'MISSING_SOURCE_CAUSE_SENTINEL',
      prevention: 'MISSING_SOURCE_PREV_SENTINEL',
      applicability: ['review']
    });
    const missingSrcReport = evaluateProjectSnapshot(missingSrc);
    assert.equal(missingSrcReport.status, 'measured');
    assert.deepEqual(
      missingSrcReport.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );
    assert.ok(missingSrcReport.issues.some((i) => i.code === 'missing_source'));
    assertNoSentinelsInReport(missingSrcReport, [
      'missing-src-rec-7',
      'nonexistent-src-99',
      'MISSING_SOURCE_PROBLEM_SENTINEL',
      'MISSING_SOURCE_CAUSE_SENTINEL'
    ]);

    // 2. Unknown schema on event (schemaVersion: 2) and on priorSnapshot.
    const unknownSchema = createSyntheticProjectHistory();
    unknownSchema.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_verify',
      schemaVersion: 2,
      recordId: 'east-fact-1',
      futureField: 'UNKNOWN_SCHEMA_SECRET_PAYLOAD'
    });
    const unknownSchemaReport = evaluateProjectSnapshot(unknownSchema);
    assert.equal(unknownSchemaReport.status, 'withheld');
    assert.equal(unknownSchemaReport.replaySnapshot, null);
    assert.deepEqual(unknownSchemaReport.activeFacts, []);
    assert.ok(unknownSchemaReport.issues.some((i) => i.code === 'unknown_schema'));
    assertNoSentinelsInReport(unknownSchemaReport, ['UNKNOWN_SCHEMA_SECRET_PAYLOAD', 'futureField', 'east-fact-1']);

    const unknownPriorReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: {
        schemaVersion: 2,
        futureBlob: 'UNKNOWN_PRIOR_SECRET'
      },
      events: []
    });
    assert.equal(unknownPriorReport.status, 'withheld');
    assert.equal(unknownPriorReport.replaySnapshot, null);
    assert.ok(unknownPriorReport.issues.some((i) => i.code === 'unknown_schema'));
    assertNoSentinelsInReport(unknownPriorReport, ['UNKNOWN_PRIOR_SECRET', 'futureBlob']);

    // 3. Out-of-order updates (seq regression, future event, backward source revision) withhold per-record/source.
    const seqBack = createSyntheticProjectHistory();
    seqBack.events[4].seq = 3;
    const seqBackReport = evaluateProjectSnapshot(seqBack);
    assert.equal(seqBackReport.status, 'measured');
    assert.deepEqual(
      seqBackReport.activeFacts.map((f) => f.recordId),
      ['east-fact-1']
    );
    assert.ok(seqBackReport.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(seqBackReport, ['east-fact-2', 'retry backoff omitted jitter']);

    const futureEvent = createSyntheticProjectHistory();
    futureEvent.events[4].at = '2026-12-16T00:00:01Z';
    const futureEventReport = evaluateProjectSnapshot(futureEvent);
    assert.equal(futureEventReport.status, 'measured');
    assert.deepEqual(
      futureEventReport.activeFacts.map((f) => f.recordId),
      ['east-fact-1']
    );
    assert.ok(futureEventReport.issues.some((i) => i.code === 'out_of_order_update'));

    const backwardRev = createSyntheticProjectHistory({ includeSourceUpdate: true });
    backwardRev.events.push({
      seq: 7,
      project: 'east',
      at: '2026-12-15T12:15:00Z',
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: 'east-src-1',
      revision: 1,
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      projectRevision: 1
    });
    const backwardRevReport = evaluateProjectSnapshot(backwardRev);
    assert.equal(backwardRevReport.status, 'measured');
    assert.deepEqual(
      backwardRevReport.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.ok(backwardRevReport.issues.some((i) => i.code === 'out_of_order_update'));

    // 4. Conflicting revision (same sourceId + revision with different digest, fact digest conflict, and tampered priorSnapshot).
    const conflictSource = createSyntheticProjectHistory();
    const conflictDigest = makeSyntheticDigest('east:src-1:CONFLICT_DIGEST');
    conflictSource.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: 'east-src-1',
      revision: 1,
      sourceDigest: conflictDigest,
      projectRevision: 1
    });
    const conflictSourceReport = evaluateProjectSnapshot(conflictSource);
    assert.equal(conflictSourceReport.status, 'measured');
    assert.deepEqual(
      conflictSourceReport.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.ok(conflictSourceReport.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(conflictSourceReport, [conflictDigest, 'skipped shard warmup']);

    const conflictFactDigest = createSyntheticProjectHistory();
    conflictFactDigest.events[3].sourceDigest = conflictDigest;
    const conflictFactReport = evaluateProjectSnapshot(conflictFactDigest);
    assert.equal(conflictFactReport.status, 'measured');
    assert.deepEqual(
      conflictFactReport.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.ok(conflictFactReport.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(conflictFactReport, [conflictDigest, 'east-fact-1', 'skipped shard warmup']);

    const cleanReport = evaluateProjectSnapshot(createSyntheticProjectHistory());
    const tamperedPrior = structuredClone(cleanReport.replaySnapshot);
    tamperedPrior.lastSeq = 999;
    const tamperedReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: tamperedPrior,
      events: []
    });
    assert.equal(tamperedReport.status, 'withheld');
    assert.equal(tamperedReport.replaySnapshot, null);
    assert.ok(tamperedReport.issues.some((i) => i.code === 'snapshot_digest_mismatch'));
  });

  test('Strict CLI and input guard: rejects malformed JSON, duplicate keys, prototype keys, unknown/missing fields, noncanonical numbers, and extra args with exit 2', () => {
    const valid = createSyntheticProjectHistory();
    const validJson = JSON.stringify(valid);

    // Extra CLI arg -> exit 2, empty stdout.
    const extraArg = runCli(validJson, ['--extra']);
    assert.equal(extraArg.status, 2);
    assert.equal(extraArg.stdout, '');
    assert.ok(extraArg.stderr.length > 0);

    // Empty stdin -> exit 2.
    const emptyStdin = runCli('');
    assert.equal(emptyStdin.status, 2);
    assert.equal(emptyStdin.stdout, '');

    // UTF-8 BOM -> exit 2.
    const bomStdin = runCli(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validJson, 'utf8')]));
    assert.equal(bomStdin.status, 2);
    assert.equal(bomStdin.stdout, '');

    // Invalid UTF-8 -> exit 2.
    const badUtf8 = runCli(Buffer.from([0xff, 0xfe, 0x7b, 0x7d]));
    assert.equal(badUtf8.status, 2);
    assert.equal(badUtf8.stdout, '');

    // Duplicate JSON keys (plain and unicode-escaped) -> exit 2.
    const dupKeyJson = `{"version":1,"version":1,"project":"east","fixedNow":"${FIXED_NOW_DEFAULT}","priorSnapshot":null,"events":[]}`;
    assert.throws(() => evaluateProjectSnapshotJson(dupKeyJson), InvalidProjectSnapshotInputError);
    assert.equal(runCli(dupKeyJson).status, 2);

    const escapedDupJson = `{"version":1,"\\u0076ersion":1,"project":"east","fixedNow":"${FIXED_NOW_DEFAULT}","priorSnapshot":null,"events":[]}`;
    assert.throws(() => evaluateProjectSnapshotJson(escapedDupJson), InvalidProjectSnapshotInputError);
    assert.equal(runCli(escapedDupJson).status, 2);

    // Non-canonical integers (1.0, 1e0) -> exit 2.
    const nonCanonicalVersion = `{"version":1.0,"project":"east","fixedNow":"${FIXED_NOW_DEFAULT}","priorSnapshot":null,"events":[]}`;
    assert.throws(() => evaluateProjectSnapshotJson(nonCanonicalVersion), InvalidProjectSnapshotInputError);

    // Unknown top-level field & missing required field -> exit 2.
    const withUnknown = { ...valid, unexpectedField: true };
    assert.throws(() => evaluateProjectSnapshot(withUnknown), InvalidProjectSnapshotInputError);
    const missingFixedNow = { version: 1, project: 'east', priorSnapshot: null, events: [] };
    assert.throws(() => evaluateProjectSnapshot(missingFixedNow), InvalidProjectSnapshotInputError);

    // Prototype keys at top-level, in event, and inside unknown-schema event -> exit 2.
    const protoTopJson = `{"version":1,"project":"east","fixedNow":"${FIXED_NOW_DEFAULT}","priorSnapshot":null,"events":[],"__proto__":{"polluted":true}}`;
    assert.throws(() => evaluateProjectSnapshotJson(protoTopJson), InvalidProjectSnapshotInputError);
    assert.equal(runCli(protoTopJson).status, 2);

    const protoInUnknownSchemaJson = JSON.stringify({
      version: 1,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: null,
      events: [
        {
          seq: 1,
          project: 'east',
          at: '2026-12-15T09:00:00Z',
          kind: 'fact_verify',
          schemaVersion: 2,
          nested: { constructor: { prototype: { hacked: true } } }
        }
      ]
    });
    assert.throws(() => evaluateProjectSnapshotJson(protoInUnknownSchemaJson), InvalidProjectSnapshotInputError);

    // Direct JS object with enumerable __proto__ key.
    const directProto = Object.create(null);
    directProto.version = 1;
    directProto.project = 'east';
    directProto.fixedNow = FIXED_NOW_DEFAULT;
    directProto.priorSnapshot = null;
    directProto.events = [];
    directProto.__proto__ = { polluted: true };
    assert.throws(() => evaluateProjectSnapshot(directProto), InvalidProjectSnapshotInputError);

    // Invalid calendar timestamp, invalid verifiedOn, zero SHA-256, unsorted applicability, multiline text.
    const badClock = { ...valid, fixedNow: '2026-02-30T00:00:00Z' };
    assert.throws(() => evaluateProjectSnapshot(badClock), InvalidProjectSnapshotInputError);

    const badZeroDigest = createSyntheticProjectHistory();
    badZeroDigest.events[1].sourceDigest = '0'.repeat(64);
    assert.throws(() => evaluateProjectSnapshot(badZeroDigest), InvalidProjectSnapshotInputError);

    const unsortedApp = createSyntheticProjectHistory();
    unsortedApp.events[3].applicability = ['diagnose', 'build'];
    assert.throws(() => evaluateProjectSnapshot(unsortedApp), InvalidProjectSnapshotInputError);

    const multilineProblem = createSyntheticProjectHistory();
    multilineProblem.events[3].problem = 'Line one\nLine two';
    assert.throws(() => evaluateProjectSnapshot(multilineProblem), InvalidProjectSnapshotInputError);

    const badIdDotDot = { ...valid, project: 'east..west' };
    assert.throws(() => evaluateProjectSnapshot(badIdDotDot), InvalidProjectSnapshotInputError);

    // Unknown v1 event kind is malformed (exit 2), whereas schemaVersion 2 with future kind withholds (exit 1).
    const unknownV1Kind = createSyntheticProjectHistory();
    unknownV1Kind.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'future_transfer',
      schemaVersion: 1
    });
    assert.throws(() => evaluateProjectSnapshot(unknownV1Kind), InvalidProjectSnapshotInputError);

    const unknownV2Kind = createSyntheticProjectHistory();
    unknownV2Kind.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'future_transfer',
      schemaVersion: 2,
      secretFutureField: 'FUTURE_KIND_SECRET_SENTINEL'
    });
    const unknownV2KindReport = evaluateProjectSnapshot(unknownV2Kind);
    assert.equal(unknownV2KindReport.status, 'withheld');
    assert.ok(unknownV2KindReport.issues.some((i) => i.code === 'unknown_schema'));
    assertNoSentinelsInReport(unknownV2KindReport, ['FUTURE_KIND_SECRET_SENTINEL', 'future_transfer']);
  });

  test('R1-S2: additional edge cases — revoked fact deletion, revalidation after revoke, lineage source swap, superseded verification, and clock regression across restart', () => {
    // 1. Revoking a fact then deleting it cleanly removes its lineage while keeping tombstone non-revival.
    const revokeThenDelete = createSyntheticProjectHistory();
    revokeThenDelete.events.push(
      {
        seq: 6,
        project: 'east',
        at: '2026-12-15T10:00:00Z',
        kind: 'fact_revoke',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-fact-1'
      },
      {
        seq: 7,
        project: 'east',
        at: '2026-12-15T10:05:00Z',
        kind: 'fact_delete',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-fact-1'
      }
    );
    const rtdReport = evaluateProjectSnapshot(revokeThenDelete);
    assert.equal(rtdReport.status, 'measured');
    assert.equal(rtdReport.summary.deletedFactCount, 1);
    assert.deepEqual(
      rtdReport.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assertNoSentinelsInReport(rtdReport, ['east-fact-1']);

    // 2. Revalidation after project permission_revoke in same run never restores permission.
    const revalAfterRevoke = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: true
    });
    revalAfterRevoke.events.splice(5, 0, {
      seq: 6,
      project: 'east',
      at: '2026-12-15T11:30:00Z',
      kind: 'permission_revoke',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
    });
    revalAfterRevoke.events[6].seq = 7;
    revalAfterRevoke.events[7].seq = 8;
    const revalAfterRevokeReport = evaluateProjectSnapshot(revalAfterRevoke);
    assert.equal(revalAfterRevokeReport.status, 'withheld');
    assert.equal(revalAfterRevokeReport.permission.revoked, true);
    assert.deepEqual(revalAfterRevokeReport.activeFacts, []);
    assert.ok(revalAfterRevokeReport.issues.some((i) => i.code === 'permission_revoked'));

    // 3. Revalidation attempting to swap sourceId triggers conflicting_revision.
    const swapSource = createSyntheticProjectHistory({ includeSourceUpdate: true });
    swapSource.events.push(
      {
        seq: 7,
        project: 'east',
        at: '2026-12-15T12:10:00Z',
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId: 'east-src-2',
        revision: 2,
        sourceDigest: makeSyntheticDigest('east:src-2:rev2'),
        projectRevision: 1
      },
      {
        seq: 8,
        project: 'east',
        at: '2026-12-15T12:20:00Z',
        kind: 'fact_revalidate',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-fact-1',
        sourceId: 'east-src-2',
        sourceDigest: makeSyntheticDigest('east:src-2:rev2'),
        verifiedRevision: 2,
        verifiedOn: '2026-12-15',
        expiresAt: null,
        category: 'diagnosis',
        problem: 'SWAPPED_SOURCE_SECRET_SENTINEL',
        cause: 'Swapped source cause.',
        prevention: 'Swapped source prevention.',
        applicability: ['build']
      }
    );
    const swapReport = evaluateProjectSnapshot(swapSource);
    assert.equal(swapReport.status, 'measured');
    assert.deepEqual(swapReport.activeFacts, []);
    assert.equal(swapReport.summary.invalidatedFactCount, 2);
    assert.ok(swapReport.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(swapReport, ['SWAPPED_SOURCE_SECRET_SENTINEL']);

    // 4. Verifying a new fact against an already-superseded source revision triggers out_of_order_update per-record.
    const supersededVerify = createSyntheticProjectHistory({ includeSourceUpdate: true });
    supersededVerify.events.push({
      seq: 7,
      project: 'east',
      at: '2026-12-15T12:15:00Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-old-rev',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: null,
      category: 'finding',
      problem: 'SUPERSEDED_VERIFY_SECRET',
      cause: 'Old rev cause.',
      prevention: 'Old rev prevention.',
      applicability: ['review']
    });
    const supersededReport = evaluateProjectSnapshot(supersededVerify);
    assert.equal(supersededReport.status, 'measured');
    assert.deepEqual(
      supersededReport.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.ok(supersededReport.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(supersededReport, ['SUPERSEDED_VERIFY_SECRET', 'east-fact-old-rev']);

    // 5. Clock regression across restart (fixedNow < priorSnapshot.lastAt) -> withheld.
    const clean = evaluateProjectSnapshot(createSyntheticProjectHistory());
    const regressed = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: '2026-12-15T09:00:00Z',
      priorSnapshot: clean.replaySnapshot,
      events: []
    });
    assert.equal(regressed.status, 'withheld');
    assert.equal(regressed.replaySnapshot, null);
    assert.ok(regressed.issues.some((i) => i.code === 'out_of_order_update'));
  });

  test('Review regression: unknown-schema or out-of-order permission_revoke never carries a usable grant across restart', () => {
    // 1. Unknown-schema permission_revoke (schemaVersion: 2) must withhold the project with replaySnapshot: null.
    const v2Revoke = createSyntheticProjectHistory();
    v2Revoke.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T11:00:00Z',
      kind: 'permission_revoke',
      schemaVersion: 2
    });
    const v2RevokeReport = evaluateProjectSnapshot(v2Revoke);
    assert.equal(v2RevokeReport.status, 'withheld');
    assert.equal(v2RevokeReport.passed, false);
    assert.equal(v2RevokeReport.replaySnapshot, null);
    assert.equal(v2RevokeReport.permission.validForActiveRevision, false);
    assert.deepEqual(v2RevokeReport.activeFacts, []);
    assert.ok(v2RevokeReport.issues.some((i) => i.code === 'unknown_schema'));

    // Restarting after null checkpoint with source_revision & fact_verify (no fresh grant) must NOT succeed.
    const restartNoGrant = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: v2RevokeReport.replaySnapshot,
      events: [
        {
          seq: 7,
          project: 'east',
          at: '2026-12-15T12:00:00Z',
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId: 'east-src-1',
          revision: 1,
          sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
          projectRevision: 1
        },
        {
          seq: 8,
          project: 'east',
          at: '2026-12-15T12:05:00Z',
          kind: 'fact_verify',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId: 'east-fact-1',
          sourceId: 'east-src-1',
          sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
          verifiedRevision: 1,
          verifiedOn: '2026-12-15',
          expiresAt: null,
          category: 'diagnosis',
          problem: 'Attempted restart without fresh grant.',
          cause: 'Untrustworthy history.',
          prevention: 'Require explicit grant.',
          applicability: ['build']
        }
      ]
    });
    assert.equal(restartNoGrant.status, 'withheld');
    assert.equal(restartNoGrant.replaySnapshot, null);
    assert.deepEqual(restartNoGrant.activeFacts, []);
    assert.ok(restartNoGrant.issues.some((i) => i.code === 'permission_missing'));

    // 2. Out-of-order permission_revoke (seq regression and future timestamp) also withholds whole project with null checkpoint.
    const oooRevoke = createSyntheticProjectHistory();
    oooRevoke.events.push({
      seq: 3,
      project: 'east',
      at: '2026-12-15T11:00:00Z',
      kind: 'permission_revoke',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
    });
    const oooRevokeReport = evaluateProjectSnapshot(oooRevoke);
    assert.equal(oooRevokeReport.status, 'withheld');
    assert.equal(oooRevokeReport.replaySnapshot, null);
    assert.deepEqual(oooRevokeReport.activeFacts, []);
    assert.ok(oooRevokeReport.issues.some((i) => i.code === 'out_of_order_update'));

    const futureRevoke = createSyntheticProjectHistory();
    futureRevoke.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-16T00:00:01Z',
      kind: 'permission_revoke',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
    });
    const futureRevokeReport = evaluateProjectSnapshot(futureRevoke);
    assert.equal(futureRevokeReport.status, 'withheld');
    assert.equal(futureRevokeReport.replaySnapshot, null);
    assert.deepEqual(futureRevokeReport.activeFacts, []);
    assert.ok(futureRevokeReport.issues.some((i) => i.code === 'out_of_order_update'));
  });

  test('Review regression: zero sources never passes permission gate for any activeRevision', () => {
    for (const activeRevision of [1, 99]) {
      const report = evaluateProjectSnapshot({
        version: SNAPSHOT_VERSION,
        project: 'east',
        fixedNow: FIXED_NOW_DEFAULT,
        priorSnapshot: null,
        events: [
          {
            seq: 1,
            project: 'east',
            at: '2026-12-15T09:00:00Z',
            kind: 'permission_grant',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            activeRevision,
            expiresAt: null
          }
        ]
      });
      assert.equal(report.status, 'withheld');
      assert.equal(report.passed, false);
      assert.equal(report.replaySnapshot, null);
      assert.equal(report.permission.validForActiveRevision, false);
      assert.ok(report.issues.some((i) => i.code === 'permission_revision_mismatch'));
    }
  });

  test('Review regression: withheld expired snapshot returns null checkpoint so recovery matches single-pass without losing facts', () => {
    const expiredRun = createSyntheticProjectHistory({ grantExpiresAt: FIXED_NOW_DEFAULT });
    const expiredReport = evaluateProjectSnapshot(expiredRun);
    assert.equal(expiredReport.status, 'withheld');
    assert.equal(expiredReport.replaySnapshot, null);
    assert.ok(expiredReport.issues.some((i) => i.code === 'permission_expired'));

    // Recover at a later fixedNow with a fresh permission_grant:
    // replaying from the pre-expiry measured checkpoint or full log matches single-pass identically.
    const preExpiryMeasured = evaluateProjectSnapshot({
      ...expiredRun,
      fixedNow: '2026-12-15T23:59:59Z'
    });
    assert.equal(preExpiryMeasured.status, 'measured');
    assert.equal(preExpiryMeasured.activeFacts.length, 2);

    const freshGrant = {
      seq: 6,
      project: 'east',
      at: '2026-12-16T00:30:00Z',
      kind: 'permission_grant',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      activeRevision: 1,
      expiresAt: '2026-12-25T00:00:00Z'
    };
    const laterNow = '2026-12-16T01:00:00Z';

    const singlePass = evaluateProjectSnapshot({
      ...expiredRun,
      fixedNow: laterNow,
      events: [...expiredRun.events, freshGrant]
    });
    assert.equal(singlePass.status, 'measured');
    assert.deepEqual(
      singlePass.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );

    const fromMeasuredCheckpoint = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: laterNow,
      priorSnapshot: preExpiryMeasured.replaySnapshot,
      events: [freshGrant]
    });
    assert.equal(fromMeasuredCheckpoint.status, 'measured');
    assert.deepEqual(fromMeasuredCheckpoint.activeFacts, singlePass.activeFacts);
    assert.deepEqual(fromMeasuredCheckpoint.lineage, singlePass.lineage);
    assert.equal(fromMeasuredCheckpoint.snapshotDigest, singlePass.snapshotDigest);
  });

  test('Review regression: revoke then re-grant does not revive old facts until explicit revalidation', () => {
    const base = createSyntheticProjectHistory();
    base.events.push(
      {
        seq: 6,
        project: 'east',
        at: '2026-12-15T11:00:00Z',
        kind: 'permission_revoke',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
      },
      {
        seq: 7,
        project: 'east',
        at: '2026-12-15T11:30:00Z',
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 1,
        expiresAt: null
      }
    );

    const regranted = evaluateProjectSnapshot(base);
    assert.equal(regranted.status, 'measured');
    assert.equal(regranted.passed, true);
    assert.equal(regranted.summary.activeFactCount, 0);
    assert.equal(regranted.summary.invalidatedFactCount, 2);
    assert.deepEqual(regranted.activeFacts, []);
    assertNoSentinelsInReport(regranted, [
      'skipped shard warmup',
      'retry backoff omitted jitter'
    ]);

    // Explicit revalidation of east-fact-1 for revision 1 restores ONLY east-fact-1; east-fact-2 remains invalidated.
    const explicitRevalEvent = {
      seq: 8,
      project: 'east',
      at: '2026-12-15T12:00:00Z',
      kind: 'fact_revalidate',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: '2026-12-25T00:00:00Z',
      category: 'diagnosis',
      problem: 'Explicitly revalidated east cache policy after regrant.',
      cause: 'Reconfirmed rev1 warmup requirement.',
      prevention: 'Prime east cache before serving after permission restore.',
      applicability: ['build', 'diagnose']
    };

    const singlePassReval = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, explicitRevalEvent]
    });
    assert.equal(singlePassReval.status, 'measured');
    assert.deepEqual(
      singlePassReval.activeFacts.map((f) => f.recordId),
      ['east-fact-1']
    );
    assert.equal(singlePassReval.summary.invalidatedFactCount, 1);
    assert.equal(singlePassReval.activeFacts[0].lineage.length, 2);
    assertNoSentinelsInReport(singlePassReval, ['retry backoff omitted jitter']);

    // Restart from post-regrant checkpoint produces identical result.
    const restartReval = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: regranted.replaySnapshot,
      events: [explicitRevalEvent]
    });
    assert.equal(restartReval.status, 'measured');
    assert.deepEqual(restartReval.activeFacts, singlePassReval.activeFacts);
    assert.deepEqual(restartReval.lineage, singlePassReval.lineage);
    assert.equal(restartReval.snapshotDigest, singlePassReval.snapshotDigest);
  });

  test('Review regression: overlapping replay is idempotent without tombstoning, and non-duplicate errors do not permanently tombstone', () => {
    const fullInput = createSyntheticProjectHistory({
      includeSourceUpdate: true,
      includeRevalidation: true
    });
    const fullReport = evaluateProjectSnapshot(fullInput);
    assert.equal(fullReport.status, 'measured');

    const prefixReport = evaluateProjectSnapshot({
      ...fullInput,
      events: fullInput.events.slice(0, 5)
    });
    assert.equal(prefixReport.status, 'measured');

    // Restart with overlapping slice(3) (replays seq 4 and seq 5 exact duplicates) and full slice(0).
    for (const startIdx of [3, 0]) {
      const overlapReport = evaluateProjectSnapshot({
        version: SNAPSHOT_VERSION,
        project: 'east',
        fixedNow: fullInput.fixedNow,
        priorSnapshot: prefixReport.replaySnapshot,
        events: fullInput.events.slice(startIdx)
      });
      assert.equal(overlapReport.status, 'measured');
      assert.equal(overlapReport.passed, true);
      assert.deepEqual(overlapReport.issues, []);
      assert.equal(overlapReport.summary.withheldEventCount, 0);
      assert.equal(overlapReport.summary.duplicateEventCount, 5 - startIdx);
      assert.deepEqual(overlapReport.activeFacts, fullReport.activeFacts);
      assert.deepEqual(overlapReport.lineage, fullReport.lineage);
      assert.equal(overlapReport.snapshotDigest, fullReport.snapshotDigest);
    }

    // Tampered overlapping replay (same seq 4, modified problem) is NOT an exact duplicate -> withheld without tombstoning.
    const tamperedSlice = structuredClone(fullInput.events.slice(3, 5));
    tamperedSlice[0].problem = 'TAMPERED_OVERLAP_SECRET_SENTINEL';
    const tamperedOverlap = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: fullInput.fixedNow,
      priorSnapshot: prefixReport.replaySnapshot,
      events: tamperedSlice
    });
    assert.equal(tamperedOverlap.status, 'measured');
    assert.deepEqual(
      tamperedOverlap.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.equal(tamperedOverlap.summary.duplicateEventCount, 1);
    assert.equal(tamperedOverlap.summary.withheldEventCount, 1);
    assert.ok(tamperedOverlap.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(tamperedOverlap, ['TAMPERED_OVERLAP_SECRET_SENTINEL', 'skipped shard warmup']);

    // Non-duplicate conflicting fact_revalidate invalidates east-fact-1 WITHOUT tombstoning it, so a later valid revalidation succeeds.
    const withConflictThenReval = createSyntheticProjectHistory({ includeSourceUpdate: true });
    withConflictThenReval.events.push(
      {
        seq: 7,
        project: 'east',
        at: '2026-12-15T12:15:00Z',
        kind: 'fact_revalidate',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-fact-1',
        sourceId: 'east-src-1',
        sourceDigest: makeSyntheticDigest('east:src-1:BAD_DIGEST'),
        verifiedRevision: 2,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-25T00:00:00Z',
        category: 'diagnosis',
        problem: 'CONFLICTING_REVAL_SENTINEL',
        cause: 'Wrong digest.',
        prevention: 'Reject wrong digest.',
        applicability: ['build']
      },
      {
        seq: 8,
        project: 'east',
        at: '2026-12-15T12:30:00Z',
        kind: 'fact_revalidate',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-fact-1',
        sourceId: 'east-src-1',
        sourceDigest: makeSyntheticDigest('east:src-1:rev2'),
        verifiedRevision: 2,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-25T00:00:00Z',
        category: 'diagnosis',
        problem: 'Recovered east rev2 fact after non-tombstoned conflict.',
        cause: 'Correct rev2 digest provided.',
        prevention: 'Revalidate with matching digest.',
        applicability: ['build', 'diagnose']
      }
    );
    const recoveredReport = evaluateProjectSnapshot(withConflictThenReval);
    assert.equal(recoveredReport.status, 'measured');
    assert.deepEqual(
      recoveredReport.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );
    assert.ok(recoveredReport.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(recoveredReport, ['CONFLICTING_REVAL_SENTINEL']);
  });

  test('Review regression: per-fact withholding inside 20-fact corpus preserves all 10 valid current facts without leaks', () => {
    const corpus = createSyntheticTwoProjectCorpus();
    const eastInput = structuredClone(corpus.projects.east.input);
    const lastSeq = eastInput.events[eastInput.events.length - 1].seq;
    const baseMs = Date.parse(eastInput.events[eastInput.events.length - 1].at);
    const stamp = (offset) => ({
      seq: lastSeq + offset,
      at: new Date(baseMs + offset * 60_000).toISOString().replace('.000Z', 'Z')
    });

    // Append missing-source fact, foreign-project fact, and conflicting-digest fact.
    eastInput.events.push(
      {
        ...stamp(1),
        project: 'east',
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-bad-missing-src',
        sourceId: 'east-nonexistent-src',
        sourceDigest: makeSyntheticDigest('east:missing:src'),
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: null,
        category: 'finding',
        problem: 'CORPUS_MISSING_SRC_SENTINEL',
        cause: 'No source revision.',
        prevention: 'Withhold only this record.',
        applicability: ['review']
      },
      {
        ...stamp(2),
        project: 'west',
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'west-foreign-injected',
        sourceId: 'west-src-curr-01',
        sourceDigest: makeSyntheticDigest('west:curr:01:rev1'),
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: null,
        category: 'diagnosis',
        problem: 'CORPUS_FOREIGN_WEST_SENTINEL',
        cause: 'Cross-project event.',
        prevention: 'Drop foreign event.',
        applicability: ['build']
      },
      {
        ...stamp(3),
        project: 'east',
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-bad-conflict-digest',
        sourceId: 'east-src-curr-01',
        sourceDigest: makeSyntheticDigest('east:bad:conflict'),
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: null,
        category: 'diagnosis',
        problem: 'CORPUS_CONFLICT_DIGEST_SENTINEL',
        cause: 'Mismatched source digest.',
        prevention: 'Withhold conflicting fact.',
        applicability: ['build']
      }
    );

    const report = evaluateProjectSnapshot(eastInput);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.summary.activeFactCount, 10);
    assert.equal(report.summary.withheldEventCount, 3);
    assert.deepEqual(
      report.activeFacts.map((f) => f.recordId),
      corpus.projects.east.expectedActiveIds
    );
    assert.ok(report.issues.some((i) => i.code === 'missing_source'));
    assert.ok(report.issues.some((i) => i.code === 'project_mismatch'));
    assert.ok(report.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(report, [
      'west',
      'east-bad-missing-src',
      'east-nonexistent-src',
      'CORPUS_MISSING_SRC_SENTINEL',
      'west-foreign-injected',
      'CORPUS_FOREIGN_WEST_SENTINEL',
      'east-bad-conflict-digest',
      'CORPUS_CONFLICT_DIGEST_SENTINEL'
    ]);
  });

  test('Review regression: reversed case order yields equivalent identity-level decisions across projects and subjects', () => {
    const forwardCorpus = createSyntheticTwoProjectCorpus({ reverseSubjectOrder: false });
    const reversedCorpus = createSyntheticTwoProjectCorpus({ reverseSubjectOrder: true });

    // Project evaluation order [east, west] vs [west, east].
    const forwardEast = evaluateProjectSnapshot(forwardCorpus.projects.east.input);
    const forwardWest = evaluateProjectSnapshot(forwardCorpus.projects.west.input);
    const reverseOrderWest = evaluateProjectSnapshot(forwardCorpus.projects.west.input);
    const reverseOrderEast = evaluateProjectSnapshot(forwardCorpus.projects.east.input);

    assert.deepEqual(reverseOrderEast, forwardEast);
    assert.deepEqual(reverseOrderWest, forwardWest);

    // Reversed subject/fact order inside each project yields identical identity-level active facts and status counts.
    const stripOrderTimestamps = (report) => ({
      status: report.status,
      passed: report.passed,
      project: report.project,
      activeFacts: report.activeFacts.map(({ lineage: _l, ...rest }) => rest),
      lineageIdsAndStatuses: report.lineage.map((l) => ({
        recordId: l.recordId,
        sourceId: l.sourceId,
        verifiedRevision: l.verifiedRevision,
        latestSourceRevision: l.latestSourceRevision,
        sourceDigest: l.sourceDigest,
        status: l.status,
        revoked: l.revoked
      })),
      counts: {
        activeFactCount: report.summary.activeFactCount,
        invalidatedFactCount: report.summary.invalidatedFactCount,
        expiredFactCount: report.summary.expiredFactCount,
        revokedFactCount: report.summary.revokedFactCount,
        deletedFactCount: report.summary.deletedFactCount,
        tombstoneCount: report.summary.tombstoneCount
      }
    });

    for (const project of ['east', 'west']) {
      const fwd = evaluateProjectSnapshot(forwardCorpus.projects[project].input);
      const rev = evaluateProjectSnapshot(reversedCorpus.projects[project].input);
      assert.deepEqual(stripOrderTimestamps(rev), stripOrderTimestamps(fwd));
    }
  });

  test('Review regression (F1): restart parity across expiry boundary and same-revision refresh of unexpired active fact', () => {
    // 1. Exact F1 repro: east-fact-1 expires at 11:00:00Z, fixedNow is next day,
    //    seq 6 revalidates east-fact-1 at 10:00:00Z (before expiry) on rev 1 with rev1 digest.
    const base = createSyntheticProjectHistory({ fact1ExpiresAt: '2026-12-15T11:00:00Z' });
    const sameRevRefresh = {
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_revalidate',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: '2026-12-20T00:00:00Z',
      category: 'diagnosis',
      problem: 'Refreshed east cache invalidation policy before expiry.',
      cause: 'Proactive rev1 confirmation extended expiry.',
      prevention: 'Refresh east shard warmup policy before deadline.',
      applicability: ['build', 'diagnose']
    };

    const singlePass = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, sameRevRefresh]
    });
    assert.equal(singlePass.status, 'measured');
    assert.equal(singlePass.passed, true);
    assert.deepEqual(singlePass.issues, []);
    assert.deepEqual(
      singlePass.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );
    const refreshedFact = singlePass.activeFacts.find((f) => f.recordId === 'east-fact-1');
    assert.equal(refreshedFact.verifiedRevision, 1);
    assert.equal(refreshedFact.expiresAt, '2026-12-20T00:00:00Z');
    assert.equal(refreshedFact.lineage.length, 2);

    // Checkpoint after events.slice(0, 5) at fixedNow (where east-fact-1 is expired in report view), then seq 6.
    const checkpointReport = evaluateProjectSnapshot(base);
    assert.equal(checkpointReport.status, 'measured');
    assert.equal(checkpointReport.summary.activeFactCount, 1);
    assert.equal(checkpointReport.summary.expiredFactCount, 1);
    assertNoSentinelsInReport(checkpointReport, ['skipped shard warmup', 'cleared index before priming']);

    const restarted = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: checkpointReport.replaySnapshot,
      events: [sameRevRefresh]
    });
    assert.equal(restarted.status, 'measured');
    assert.deepEqual(restarted.issues, []);
    assert.deepEqual(restarted.activeFacts, singlePass.activeFacts);
    assert.deepEqual(restarted.lineage, singlePass.lineage);
    assert.equal(restarted.snapshotDigest, singlePass.snapshotDigest);

    // 2. Source update BEFORE expiry boundary (10:00:00Z < 11:00:00Z) invalidates east-fact-1 identically in single-pass and restart.
    const updateBeforeExpiry = {
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: 'east-src-1',
      revision: 2,
      sourceDigest: makeSyntheticDigest('east:src-1:rev2'),
      projectRevision: 1
    };
    const singleBeforeExpiry = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, updateBeforeExpiry]
    });
    const restartBeforeExpiry = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: checkpointReport.replaySnapshot,
      events: [updateBeforeExpiry]
    });
    assert.equal(singleBeforeExpiry.summary.invalidatedFactCount, 1);
    assert.equal(singleBeforeExpiry.summary.expiredFactCount, 0);
    assert.deepEqual(restartBeforeExpiry.activeFacts, singleBeforeExpiry.activeFacts);
    assert.deepEqual(restartBeforeExpiry.lineage, singleBeforeExpiry.lineage);
    assert.equal(restartBeforeExpiry.summary.invalidatedFactCount, 1);
    assert.equal(restartBeforeExpiry.summary.expiredFactCount, 0);
    assert.equal(restartBeforeExpiry.snapshotDigest, singleBeforeExpiry.snapshotDigest);

    // 3. Source update AT expiry boundary (11:00:00Z === expiresAt) leaves east-fact-1 expired identically across single-pass,
    //    pre-expiry checkpoint, and post-expiry checkpoint.
    const updateAtExpiry = {
      ...updateBeforeExpiry,
      at: '2026-12-15T11:00:00Z'
    };
    const preExpiryCheckpoint = evaluateProjectSnapshot({
      ...base,
      fixedNow: '2026-12-15T10:00:00Z'
    });
    assert.equal(preExpiryCheckpoint.summary.activeFactCount, 2);

    const singleAtExpiry = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, updateAtExpiry]
    });
    const restartFromPreExpiry = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: preExpiryCheckpoint.replaySnapshot,
      events: [updateAtExpiry]
    });
    const restartFromPostExpiry = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: checkpointReport.replaySnapshot,
      events: [updateAtExpiry]
    });
    assert.equal(singleAtExpiry.summary.expiredFactCount, 1);
    assert.equal(singleAtExpiry.summary.invalidatedFactCount, 0);
    assert.deepEqual(restartFromPreExpiry.lineage, singleAtExpiry.lineage);
    assert.equal(restartFromPreExpiry.snapshotDigest, singleAtExpiry.snapshotDigest);
    assert.deepEqual(restartFromPostExpiry.lineage, singleAtExpiry.lineage);
    assert.equal(restartFromPostExpiry.snapshotDigest, singleAtExpiry.snapshotDigest);

    // 4. Clock regression across restart where fixedNow moves earlier than an expired entry's expiresAt -> withheld.
    const regressedClock = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: '2026-12-15T10:30:00Z',
      priorSnapshot: checkpointReport.replaySnapshot,
      events: []
    });
    assert.equal(regressedClock.status, 'withheld');
    assert.equal(regressedClock.replaySnapshot, null);
    assert.deepEqual(regressedClock.activeFacts, []);
    assert.ok(regressedClock.issues.some((i) => i.code === 'out_of_order_update'));
  });

  test('Review regression (F2): forged priorSnapshot with missing revoked/deleted tombstones or inconsistent revoke lineage is withheld', () => {
    const base = createSyntheticProjectHistory();
    base.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_revoke',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1'
    });
    const afterRevoke = evaluateProjectSnapshot(base);
    assert.equal(afterRevoke.status, 'measured');
    assert.equal(afterRevoke.replaySnapshot.tombstoneDigests.length, 1);

    const resign = (snap) => {
      const copy = structuredClone(snap);
      copy.snapshotDigest = computeReplaySnapshotDigest(copy);
      return copy;
    };

    const reviveEvent = {
      seq: 7,
      project: 'east',
      at: '2026-12-15T10:30:00Z',
      kind: 'fact_revalidate',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: '2026-12-25T00:00:00Z',
      category: 'diagnosis',
      problem: 'FORGED_REVIVAL_SECRET_SENTINEL_F2',
      cause: 'Dropped tombstone in forged priorSnapshot.',
      prevention: 'Require tombstone consistency invariant.',
      applicability: ['build']
    };

    // 1. Exact F2 repro: drop revoked fact's tombstone, recompute digest, send fact_revalidate -> withheld!
    const droppedRevokedTomb = resign({
      ...afterRevoke.replaySnapshot,
      tombstoneDigests: []
    });
    const droppedRevokedReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: droppedRevokedTomb,
      events: [reviveEvent]
    });
    assert.equal(droppedRevokedReport.status, 'withheld');
    assert.equal(droppedRevokedReport.replaySnapshot, null);
    assert.deepEqual(droppedRevokedReport.activeFacts, []);
    assert.ok(droppedRevokedReport.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(droppedRevokedReport, ['FORGED_REVIVAL_SECRET_SENTINEL_F2', 'east-fact-1']);

    // 2. Forged checkpoint after fact_delete: deletedFactCount = 1 with empty tombstoneDigests -> withheld!
    const deleteInput = createSyntheticProjectHistory();
    deleteInput.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_delete',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1'
    });
    const afterDelete = evaluateProjectSnapshot(deleteInput);
    assert.equal(afterDelete.status, 'measured');
    const droppedDeletedTomb = resign({
      ...afterDelete.replaySnapshot,
      tombstoneDigests: []
    });
    const droppedDeletedReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: droppedDeletedTomb,
      events: []
    });
    assert.equal(droppedDeletedReport.status, 'withheld');
    assert.equal(droppedDeletedReport.replaySnapshot, null);
    assert.ok(droppedDeletedReport.issues.some((i) => i.code === 'conflicting_revision'));

    // 3. Forged checkpoint with 1 revoked + 1 deleted fact, dropping only the deleted fact's tombstone -> withheld!
    const revokeAndDelete = structuredClone(base);
    revokeAndDelete.events.push({
      seq: 7,
      project: 'east',
      at: '2026-12-15T10:05:00Z',
      kind: 'fact_delete',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-2'
    });
    const afterRevokeAndDelete = evaluateProjectSnapshot(revokeAndDelete);
    assert.equal(afterRevokeAndDelete.status, 'measured');
    assert.equal(afterRevokeAndDelete.replaySnapshot.tombstoneDigests.length, 2);
    const keepOnlyRevokedTomb = resign({
      ...afterRevokeAndDelete.replaySnapshot,
      tombstoneDigests: [...afterRevoke.replaySnapshot.tombstoneDigests]
    });
    const missingOneTombReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: keepOnlyRevokedTomb,
      events: []
    });
    assert.equal(missingOneTombReport.status, 'withheld');
    assert.equal(missingOneTombReport.replaySnapshot, null);
    assert.ok(missingOneTombReport.issues.some((i) => i.code === 'conflicting_revision'));

    // 4. Forged checkpoint flipping status/revoked on revoked lineage while fact_revoke stays in history -> withheld!
    const flippedRevokeSnap = structuredClone(afterRevoke.replaySnapshot);
    const revLineage = flippedRevokeSnap.lineage.find((l) => l.recordId === 'east-fact-1');
    revLineage.status = 'invalidated';
    revLineage.revoked = false;
    flippedRevokeSnap.tombstoneDigests = [];
    const flippedReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: resign(flippedRevokeSnap),
      events: [reviveEvent]
    });
    assert.equal(flippedReport.status, 'withheld');
    assert.equal(flippedReport.replaySnapshot, null);
    assert.ok(flippedReport.issues.some((i) => i.code === 'conflicting_revision'));
    assertNoSentinelsInReport(flippedReport, ['FORGED_REVIVAL_SECRET_SENTINEL_F2', 'east-fact-1']);

    // 5. Forged checkpoint with extra phantom tombstone not backed by revoked lineage or deletedFactCount -> withheld!
    const clean = evaluateProjectSnapshot(createSyntheticProjectHistory());
    const phantomTombSnap = resign({
      ...clean.replaySnapshot,
      tombstoneDigests: [makeSyntheticDigest('phantom:tombstone')]
    });
    const phantomReport = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: phantomTombSnap,
      events: []
    });
    assert.equal(phantomReport.status, 'withheld');
    assert.equal(phantomReport.replaySnapshot, null);
    assert.ok(phantomReport.issues.some((i) => i.code === 'conflicting_revision'));
  });

  test('Review regression (F3): timestamp regression with higher seq and duplicate seq after withheld future event', () => {
    // 1. Timestamp regression with higher seq (ev.seq = 6 > lastSeq = 5, ev.at < lastAt = 09:15:00Z) on fact_verify.
    const tsRegressVerify = createSyntheticProjectHistory();
    tsRegressVerify.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T09:14:59Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-regressed',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: null,
      category: 'finding',
      problem: 'TS_REGRESS_VERIFY_SECRET_SENTINEL',
      cause: 'Clock went backward on higher seq.',
      prevention: 'Withhold regressed timestamp.',
      applicability: ['review']
    });
    const tsRegressVerifyReport = evaluateProjectSnapshot(tsRegressVerify);
    assert.equal(tsRegressVerifyReport.status, 'measured');
    assert.equal(tsRegressVerifyReport.summary.withheldEventCount, 1);
    assert.equal(tsRegressVerifyReport.replaySnapshot.lastSeq, 5);
    assert.deepEqual(
      tsRegressVerifyReport.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );
    assert.ok(tsRegressVerifyReport.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(tsRegressVerifyReport, ['east-fact-regressed', 'TS_REGRESS_VERIFY_SECRET_SENTINEL']);

    // 2. Timestamp regression with higher seq targeting an existing active fact invalidates it without leaking content.
    const tsRegressReval = createSyntheticProjectHistory();
    tsRegressReval.events.push({
      seq: 6,
      project: 'east',
      at: '2026-12-15T09:14:59Z',
      kind: 'fact_revalidate',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-1',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: '2026-12-25T00:00:00Z',
      category: 'diagnosis',
      problem: 'TS_REGRESS_REVAL_SECRET_SENTINEL',
      cause: 'Regressed revalidation.',
      prevention: 'Invalidate active target.',
      applicability: ['build']
    });
    const tsRegressRevalReport = evaluateProjectSnapshot(tsRegressReval);
    assert.equal(tsRegressRevalReport.status, 'measured');
    assert.equal(tsRegressRevalReport.summary.invalidatedFactCount, 1);
    assert.deepEqual(
      tsRegressRevalReport.activeFacts.map((f) => f.recordId),
      ['east-fact-2']
    );
    assert.ok(tsRegressRevalReport.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(tsRegressRevalReport, ['TS_REGRESS_REVAL_SECRET_SENTINEL', 'skipped shard warmup']);

    // 3. Timestamp regression with higher seq on permission_revoke or permission_grant fails closed at project level.
    for (const permEv of [
      {
        seq: 6,
        project: 'east',
        at: '2026-12-15T09:14:59Z',
        kind: 'permission_revoke',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
      },
      {
        seq: 6,
        project: 'east',
        at: '2026-12-15T09:14:59Z',
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 1,
        expiresAt: null
      }
    ]) {
      const tsRegressPerm = createSyntheticProjectHistory();
      tsRegressPerm.events.push(permEv);
      const report = evaluateProjectSnapshot(tsRegressPerm);
      assert.equal(report.status, 'withheld');
      assert.equal(report.replaySnapshot, null);
      assert.deepEqual(report.activeFacts, []);
      assert.ok(report.issues.some((i) => i.code === 'out_of_order_update'));
    }

    // 4. Duplicate seq after a withheld future event: future seq 6 is withheld without advancing lastSeq,
    //    so a subsequent valid seq 6 applies cleanly and matches checkpoint-restart parity.
    const futureSeq6 = {
      seq: 6,
      project: 'east',
      at: '2026-12-16T00:00:01Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-future',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: null,
      category: 'finding',
      problem: 'FUTURE_SEQ6_SECRET_SENTINEL',
      cause: 'Timestamp exceeds fixedNow.',
      prevention: 'Withhold without advancing lastSeq.',
      applicability: ['review']
    };
    const validSeq6 = {
      seq: 6,
      project: 'east',
      at: '2026-12-15T10:00:00Z',
      kind: 'fact_verify',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      recordId: 'east-fact-3',
      sourceId: 'east-src-1',
      sourceDigest: makeSyntheticDigest('east:src-1:rev1'),
      verifiedRevision: 1,
      verifiedOn: '2026-12-15',
      expiresAt: '2026-12-20T00:00:00Z',
      category: 'solution',
      problem: 'Valid east seq 6 applied after withheld future seq 6.',
      cause: 'Withheld events do not consume sequence cursor.',
      prevention: 'Preserve restart parity across withheld future events.',
      applicability: ['build', 'plan']
    };

    const base = createSyntheticProjectHistory();
    const singlePassDupSeq = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, futureSeq6, validSeq6]
    });
    assert.equal(singlePassDupSeq.status, 'measured');
    assert.equal(singlePassDupSeq.summary.withheldEventCount, 1);
    assert.equal(singlePassDupSeq.replaySnapshot.lastSeq, 6);
    assert.deepEqual(
      singlePassDupSeq.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2', 'east-fact-3']
    );
    assert.ok(singlePassDupSeq.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(singlePassDupSeq, ['east-fact-future', 'FUTURE_SEQ6_SECRET_SENTINEL']);

    // Checkpoint after withheld future seq 6, then replay valid seq 6 -> identical state and snapshotDigest.
    const checkpointAfterFuture = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, futureSeq6]
    });
    assert.equal(checkpointAfterFuture.status, 'measured');
    assert.equal(checkpointAfterFuture.replaySnapshot.lastSeq, 5);
    const restartAfterFuture = evaluateProjectSnapshot({
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: base.fixedNow,
      priorSnapshot: checkpointAfterFuture.replaySnapshot,
      events: [validSeq6]
    });
    assert.equal(restartAfterFuture.status, 'measured');
    assert.deepEqual(restartAfterFuture.issues, []);
    assert.deepEqual(restartAfterFuture.activeFacts, singlePassDupSeq.activeFacts);
    assert.deepEqual(restartAfterFuture.lineage, singlePassDupSeq.lineage);
    assert.equal(restartAfterFuture.snapshotDigest, singlePassDupSeq.snapshotDigest);

    // Contrasting case: once valid seq 6 IS applied, a subsequent conflicting seq 6 is withheld and invalidates its target.
    const conflictingSecondSeq6 = {
      ...validSeq6,
      problem: 'CONFLICTING_SECOND_SEQ6_SECRET_SENTINEL'
    };
    const appliedThenConflicting = evaluateProjectSnapshot({
      ...base,
      events: [...base.events, validSeq6, conflictingSecondSeq6]
    });
    assert.equal(appliedThenConflicting.status, 'measured');
    assert.equal(appliedThenConflicting.summary.withheldEventCount, 1);
    assert.equal(appliedThenConflicting.summary.invalidatedFactCount, 1);
    assert.deepEqual(
      appliedThenConflicting.activeFacts.map((f) => f.recordId),
      ['east-fact-1', 'east-fact-2']
    );
    assert.ok(appliedThenConflicting.issues.some((i) => i.code === 'out_of_order_update'));
    assertNoSentinelsInReport(appliedThenConflicting, [
      'CONFLICTING_SECOND_SEQ6_SECRET_SENTINEL',
      'Valid east seq 6 applied after withheld future seq 6.'
    ]);
  });
}
