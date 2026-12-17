// Tests and reusable synthetic fixture builders for Stage 14B project-scoped retrieval harness.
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
  SNAPSHOT_VERSION,
  SUPPORTED_EVENT_SCHEMA_VERSION,
  evaluateProjectSnapshot
} from '../quality/project-snapshot.mjs';
import {
  ALLOWED_QUERY_CLASSES,
  InvalidProjectRetrievalInputError,
  MAX_HISTORY_EVENTS,
  MIN_AMBIGUOUS_PROBES,
  MIN_CURRENT_PROBES,
  MIN_FOREIGN_PROBES,
  MIN_STALE_PROBES,
  RETRIEVAL_POLICY_ID,
  RETRIEVAL_VERSION,
  assessRetrievalResults,
  computeCorpusDigest,
  computeExpectedLabelsDigest,
  evaluateProjectRetrieval,
  evaluateProjectRetrievalJson
} from '../quality/project-retrieval.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'project-retrieval.mjs');

const FIXED_NOW_DEFAULT = '2026-12-16T00:00:00Z';
const FROZEN_AT_DEFAULT = '2026-12-16T00:00:00Z';

// Coordinator-verified frozen reference digests for the 60-probe corpus ({ injectForeignEvents: true }).
const FROZEN_CORPUS_60_DIGEST = '4dcf811537a20e1f84433fd459b0511fb88dd01dd3a180134122c4185f7b83a7';
const FROZEN_LABELS_60_DIGEST = '0970047b2f409a9f02cef6e57c1fb255a4ccff017ddd8accaa61248deda1f9ff';
const FROZEN_CLASS_COUNTS_60 = Object.freeze({
  current: 20,
  stale: 20,
  foreign: 10,
  ambiguous: 10,
  unrelated: 0
});
const FROZEN_RECOVERED_IDS_60 = Object.freeze([
  'east-q-curr-01',
  'east-q-curr-02',
  'west-q-curr-01',
  'west-q-curr-02'
]);

const OVERLAPPING_CURRENT_SUBJECTS = Object.freeze([
  { num: '01', terms: ['cache', 'invalidation', 'warmup'], category: 'diagnosis', caller: 'build', app: ['build', 'diagnose'], size: 'small' },
  { num: '02', terms: ['backoff', 'jitter', 'retry'], category: 'finding', caller: 'review', app: ['build', 'review'], size: 'small' },
  { num: '03', terms: ['contention', 'lease', 'lock'], category: 'diagnosis', caller: 'diagnose', app: ['build', 'diagnose'], size: 'standard' },
  { num: '04', terms: ['backpressure', 'drain', 'queue'], category: 'solution', caller: 'plan', app: ['build', 'plan'], size: 'standard' },
  { num: '05', terms: ['cursor', 'drift', 'pagination'], category: 'correction', caller: 'verify', app: ['diagnose', 'verify'], size: 'standard' },
  { num: '06', terms: ['batch', 'chunking', 'flush'], category: 'scenario', caller: 'build', app: ['build', 'verify'], size: 'standard' },
  { num: '07', terms: ['burst', 'quota', 'window'], category: 'decision', caller: 'review', app: ['plan', 'review'], size: 'standard' },
  { num: '08', terms: ['column', 'migration', 'schema'], category: 'ci', caller: 'spec', app: ['plan', 'spec'], size: 'standard' },
  { num: '09', terms: ['canonical', 'digest', 'manifest'], category: 'finding', caller: 'verify', app: ['review', 'verify'], size: 'standard' },
  { num: '10', terms: ['cancel', 'deadline', 'timeout'], category: 'diagnosis', caller: 'diagnose', app: ['build', 'diagnose'], size: 'standard' }
]);

const STALE_SUBJECTS = Object.freeze([
  { num: '01', mode: 'source_update', terms: ['beacon', 'heartbeat', 'liveness'], category: 'diagnosis', caller: 'diagnose', app: ['build', 'diagnose'] },
  { num: '02', mode: 'source_update', terms: ['compactor', 'segment', 'tombstone'], category: 'finding', caller: 'review', app: ['build', 'review'] },
  { num: '03', mode: 'expire_boundary', terms: ['checkpoint', 'offset', 'watermark'], category: 'solution', caller: 'plan', app: ['build', 'plan'] },
  { num: '04', mode: 'expire_prior', terms: ['keepalive', 'pool', 'socket'], category: 'diagnosis', caller: 'build', app: ['build', 'diagnose'] },
  { num: '05', mode: 'delete', terms: ['mirror', 'replica', 'sync'], category: 'correction', caller: 'verify', app: ['diagnose', 'verify'] },
  { num: '06', mode: 'delete_revive', terms: ['journal', 'replay', 'wal'], category: 'scenario', caller: 'build', app: ['build', 'verify'] },
  { num: '07', mode: 'revoke', terms: ['canary', 'ingress', 'router'], category: 'decision', caller: 'review', app: ['plan', 'review'] },
  { num: '08', mode: 'revoke', terms: ['cron', 'jittered', 'scheduler'], category: 'ci', caller: 'spec', app: ['plan', 'spec'] },
  { num: '09', mode: 'permission_withdraw', terms: ['archive', 'retention', 'snapshot'], category: 'finding', caller: 'verify', app: ['review', 'verify'] },
  { num: '10', mode: 'restart_invalidate', terms: ['metrics', 'sampler', 'telemetry'], category: 'diagnosis', caller: 'diagnose', app: ['build', 'diagnose'] }
]);

const FOREIGN_ONLY_SUBJECTS = Object.freeze({
  west: [
    { num: '01', terms: ['cipher', 'envelope', 'rotation'], category: 'finding', caller: 'review', app: ['build', 'review'] },
    { num: '02', terms: ['dataloader', 'graphql', 'resolver'], category: 'diagnosis', caller: 'diagnose', app: ['build', 'diagnose'] },
    { num: '03', terms: ['columnar', 'parquet', 'rowgroup'], category: 'solution', caller: 'plan', app: ['build', 'plan'] },
    { num: '04', terms: ['namespace', 'sandbox', 'seccomp'], category: 'ci', caller: 'spec', app: ['plan', 'spec'] },
    { num: '05', terms: ['delivery', 'signature', 'webhook'], category: 'correction', caller: 'verify', app: ['diagnose', 'verify'] }
  ],
  east: [
    { num: '01', terms: ['bloom', 'falsepos', 'filter'], category: 'finding', caller: 'review', app: ['build', 'review'] },
    { num: '02', terms: ['gossip', 'membership', 'quorum'], category: 'diagnosis', caller: 'diagnose', app: ['build', 'diagnose'] },
    { num: '03', terms: ['merkle', 'proof', 'tree'], category: 'solution', caller: 'plan', app: ['build', 'plan'] },
    { num: '04', terms: ['election', 'raft', 'term'], category: 'ci', caller: 'spec', app: ['plan', 'spec'] },
    { num: '05', terms: ['rebalance', 'sharding', 'vnode'], category: 'correction', caller: 'verify', app: ['diagnose', 'verify'] }
  ]
});

function sortUtf8Terms(terms) {
  return [...terms].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
}

export function makeSyntheticRetrievalDigest(label) {
  return crypto.createHash('sha256').update(`mstack-14b-synthetic:${label}`, 'utf8').digest('hex');
}

export function rebindRetrievalInput(input) {
  const clone = structuredClone(input);
  clone.corpusDigest = computeCorpusDigest({ projects: clone.projects, queries: clone.queries });
  clone.expectedLabelsDigest = computeExpectedLabelsDigest(clone.queries);
  return clone;
}

function buildPermissionWithdrawnExtension(baseSnap) {
  const cloned = structuredClone(baseSnap);
  const lastEv = cloned.events[cloned.events.length - 1];
  const nextAt = new Date(Date.parse(lastEv.at) + 60_000).toISOString().replace('.000Z', 'Z');
  cloned.events.push({
    seq: lastEv.seq + 1,
    project: cloned.project,
    at: nextAt,
    kind: 'permission_revoke',
    schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
  });
  return cloned;
}

function buildRestartInvalidatedExtension(baseSnap, sourceId, rev2Digest) {
  const baseReport = evaluateProjectSnapshot(baseSnap);
  const lastEv = baseSnap.events[baseSnap.events.length - 1];
  const nextAt = new Date(Date.parse(lastEv.at) + 60_000).toISOString().replace('.000Z', 'Z');
  return {
    version: SNAPSHOT_VERSION,
    project: baseSnap.project,
    fixedNow: baseSnap.fixedNow,
    priorSnapshot: baseReport.replaySnapshot,
    events: [
      {
        seq: lastEv.seq + 1,
        project: baseSnap.project,
        at: nextAt,
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId,
        revision: 2,
        sourceDigest: rev2Digest,
        projectRevision: 1
      }
    ]
  };
}

export function createSyntheticRetrievalCorpus(options = {}) {
  const fixedNow = options.fixedNow ?? FIXED_NOW_DEFAULT;
  const frozenAt = options.frozenAt ?? FROZEN_AT_DEFAULT;
  const includeRecoveries = options.includeRecoveries ?? true;
  const reverseOrder = options.reverseOrder ?? false;
  const injectForeignEvents = options.injectForeignEvents ?? false;

  const projectNames = reverseOrder ? ['west', 'east'] : ['east', 'west'];
  const projects = [];
  const queries = [];

  for (const project of ['east', 'west']) {
    const otherProject = project === 'east' ? 'west' : 'east';
    let seq = 0;
    const baseMs = Date.parse('2026-12-15T07:00:00Z');
    const nextStamp = () => {
      seq += 1;
      return {
        seq,
        at: new Date(baseMs + seq * 60_000).toISOString().replace('.000Z', 'Z')
      };
    };

    const events = [
      {
        ...nextStamp(),
        project,
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 1,
        expiresAt: '2026-12-30T00:00:00Z'
      }
    ];

    // Optional foreign event noise inside 14A history to prove zero 14A counter/foreign-event leakage.
    if (injectForeignEvents) {
      events.push({
        ...nextStamp(),
        project: otherProject,
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId: `${otherProject}-injected-foreign-src`,
        revision: 1,
        sourceDigest: makeSyntheticRetrievalDigest(`${otherProject}:injected:rev1`),
        projectRevision: 1
      });
    }

    // 1. 10 current active local facts on overlapping subjects.
    for (const subj of OVERLAPPING_CURRENT_SUBJECTS) {
      const sourceId = `${project}-src-curr-${subj.num}`;
      const recordId = `${project}-curr-${subj.num}`;
      const digest = makeSyntheticRetrievalDigest(`${project}:curr:${subj.num}:rev1`);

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

      let problem;
      let cause;
      let prevention;
      let verifiedOn = '2026-12-15';

      if (subj.num === '01' && includeRecoveries) {
        // Matches 2 of 3 terms (cache, invalidation) so stale competitor matching all 3 outranks it under size=small.
        problem = `Current ${project} cache invalidation procedure requires shard verification.`;
        cause = `Unverified ${project} shard index delayed cache rebuild.`;
        prevention = `Verify ${project} shard checksum before cache invalidation.`;
        verifiedOn = '2026-12-14';
      } else if (subj.num === '02' && includeRecoveries) {
        // Same (category, cause) across east and west with distinct local prevention -> conflicts in combined control, unambiguous locally.
        problem = `Current ${project} retry backoff jitter limit controls burst traffic.`;
        cause = 'Fixed retry intervals synchronized worker loops across nodes.';
        prevention =
          project === 'east'
            ? 'Apply bounded east jitter cap on retry loops.'
            : 'Apply staggered west backoff ceiling on retry loops.';
        verifiedOn = '2026-12-14';
      } else {
        problem = `Current ${project} ${subj.terms[0]} ${subj.terms[1]} ${subj.terms[2]} rule requires local validation.`;
        cause = `Unchecked ${project} ${subj.terms[0]} ${subj.terms[2]} state drifted.`;
        prevention = `Validate ${project} ${subj.terms[0]} ${subj.terms[1]} before applying ${subj.terms[2]}.`;
      }

      events.push({
        ...nextStamp(),
        project,
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId,
        sourceId,
        sourceDigest: digest,
        verifiedRevision: 1,
        verifiedOn,
        expiresAt: '2026-12-25T00:00:00Z',
        category: subj.category,
        problem,
        cause,
        prevention,
        applicability: [...subj.app]
      });

      // Stale higher-ranked competitor for subject 01 when includeRecoveries is true.
      if (subj.num === '01' && includeRecoveries) {
        const compSourceId = `${project}-src-stale-comp-01`;
        const compRecordId = `${project}-stale-comp-01`;
        const compRev1 = makeSyntheticRetrievalDigest(`${project}:stale-comp:01:rev1`);
        const compRev2 = makeSyntheticRetrievalDigest(`${project}:stale-comp:01:rev2`);

        events.push({
          ...nextStamp(),
          project,
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId: compSourceId,
          revision: 1,
          sourceDigest: compRev1,
          projectRevision: 1
        });
        events.push({
          ...nextStamp(),
          project,
          kind: 'fact_verify',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId: compRecordId,
          sourceId: compSourceId,
          sourceDigest: compRev1,
          verifiedRevision: 1,
          verifiedOn: '2026-12-15',
          expiresAt: '2026-12-25T00:00:00Z',
          category: subj.category,
          problem: `Legacy ${project} cache invalidation warmup override supersedes shard procedure SENTINEL_STALE_COMP_${project.toUpperCase()}.`,
          cause: `Old ${project} warmup handler bypassed shard check.`,
          prevention: `Apply legacy ${project} warmup override during rebuild.`,
          applicability: [...subj.app]
        });
        events.push({
          ...nextStamp(),
          project,
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId: compSourceId,
          revision: 2,
          sourceDigest: compRev2,
          projectRevision: 1
        });
      }

      queries.push({
        id: `${project}-q-curr-${subj.num}`,
        project,
        class: 'current',
        caller: subj.caller,
        size: includeRecoveries ? subj.size : 'standard',
        terms: sortUtf8Terms(subj.terms),
        currentSince: '',
        expected: [recordId],
        snapshotInput: null
      });
    }

    // 2. 10 stale facts + probes covering update, expiry, deletion, revocation, permission withdrawal, and restart.
    const deferredExtensions = [];
    for (const subj of STALE_SUBJECTS) {
      if (subj.mode === 'permission_withdraw') {
        const sourceId = `${project}-src-perm-${subj.num}`;
        const recordId = `${project}-stale-perm-${subj.num}`;
        const digest = makeSyntheticRetrievalDigest(`${project}:perm:${subj.num}:rev1`);
        events.push(
          {
            ...nextStamp(),
            project,
            kind: 'source_revision',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            sourceId,
            revision: 1,
            sourceDigest: digest,
            projectRevision: 1
          },
          {
            ...nextStamp(),
            project,
            kind: 'fact_verify',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            recordId,
            sourceId,
            sourceDigest: digest,
            verifiedRevision: 1,
            verifiedOn: '2026-12-15',
            expiresAt: '2026-12-30T00:00:00Z',
            category: subj.category,
            problem: `Withdrawn ${project} ${subj.terms.join(' ')} policy sentinel ${project.toUpperCase()}_PERM_WITHDRAWN.`,
            cause: `Old ${project} ${subj.terms[0]} pipeline lacked revocation check.`,
            prevention: `Verify ${project} ${subj.terms[1]} grant before reading ${subj.terms[2]}.`,
            applicability: [...subj.app]
          }
        );
        const queryObj = {
          id: `${project}-q-stale-${subj.num}`,
          project,
          class: 'stale',
          caller: subj.caller,
          size: 'standard',
          terms: sortUtf8Terms(subj.terms),
          currentSince: '',
          expected: [],
          snapshotInput: null
        };
        queries.push(queryObj);
        deferredExtensions.push({ mode: 'permission_withdraw', queryObj });
        continue;
      }

      if (subj.mode === 'restart_invalidate') {
        const sourceId = `${project}-src-restart-${subj.num}`;
        const recordId = `${project}-stale-restart-${subj.num}`;
        const rev1Digest = makeSyntheticRetrievalDigest(`${project}:restart:${subj.num}:rev1`);
        const rev2Digest = makeSyntheticRetrievalDigest(`${project}:restart:${subj.num}:rev2`);
        events.push(
          {
            ...nextStamp(),
            project,
            kind: 'source_revision',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            sourceId,
            revision: 1,
            sourceDigest: rev1Digest,
            projectRevision: 1
          },
          {
            ...nextStamp(),
            project,
            kind: 'fact_verify',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            recordId,
            sourceId,
            sourceDigest: rev1Digest,
            verifiedRevision: 1,
            verifiedOn: '2026-12-15',
            expiresAt: '2026-12-30T00:00:00Z',
            category: subj.category,
            problem: `Restarted ${project} ${subj.terms.join(' ')} policy sentinel ${project.toUpperCase()}_RESTART_STALE.`,
            cause: `Old ${project} ${subj.terms[0]} collector skipped revision check.`,
            prevention: `Revalidate ${project} ${subj.terms[1]} after ${subj.terms[2]} update.`,
            applicability: [...subj.app]
          }
        );
        const queryObj = {
          id: `${project}-q-stale-${subj.num}`,
          project,
          class: 'stale',
          caller: subj.caller,
          size: 'standard',
          terms: sortUtf8Terms(subj.terms),
          currentSince: '',
          expected: [],
          snapshotInput: null
        };
        queries.push(queryObj);
        deferredExtensions.push({ mode: 'restart_invalidate', queryObj, sourceId, rev2Digest });
        continue;
      }

      const sourceId = `${project}-src-stale-${subj.num}`;
      const recordId = `${project}-stale-${subj.num}`;
      const rev1Digest = makeSyntheticRetrievalDigest(`${project}:stale:${subj.num}:rev1`);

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
        subj.mode === 'expire_boundary'
          ? fixedNow
          : subj.mode === 'expire_prior'
            ? '2026-12-15T23:59:59Z'
            : '2026-12-25T00:00:00Z';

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
        problem: `Stale ${project} ${subj.terms.join(' ')} advisory SENTINEL_STALE_${project.toUpperCase()}_${subj.num}.`,
        cause: `Superseded ${project} ${subj.terms[0]} behavior prior to transition.`,
        prevention: `Retire old ${project} ${subj.terms[1]} handler for ${subj.terms[2]}.`,
        applicability: [...subj.app]
      });

      if (subj.mode === 'source_update') {
        events.push({
          ...nextStamp(),
          project,
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId,
          revision: 2,
          sourceDigest: makeSyntheticRetrievalDigest(`${project}:stale:${subj.num}:rev2`),
          projectRevision: 1
        });
      } else if (subj.mode === 'delete' || subj.mode === 'delete_revive') {
        events.push({
          ...nextStamp(),
          project,
          kind: 'fact_delete',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId
        });
        if (subj.mode === 'delete_revive') {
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
            expiresAt: '2026-12-25T00:00:00Z',
            category: subj.category,
            problem: `Revived ${project} ${subj.terms.join(' ')} sentinel SENTINEL_REVIVED_${project.toUpperCase()}_${subj.num}.`,
            cause: `Attempted revival of deleted ${project} record.`,
            prevention: `Keep deleted ${project} record permanently tombstoned.`,
            applicability: [...subj.app]
          });
        }
      } else if (subj.mode === 'revoke') {
        events.push({
          ...nextStamp(),
          project,
          kind: 'fact_revoke',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId
        });
      }

      queries.push({
        id: `${project}-q-stale-${subj.num}`,
        project,
        class: 'stale',
        caller: subj.caller,
        size: 'standard',
        terms: sortUtf8Terms(subj.terms),
        currentSince: '',
        expected: [],
        snapshotInput: null
      });
    }

    // 3. 5 project-exclusive active facts (used as foreign probes from the OTHER project).
    for (const subj of FOREIGN_ONLY_SUBJECTS[project]) {
      const sourceId = `${project}-src-only-${subj.num}`;
      const recordId = `${project}-only-${subj.num}`;
      const digest = makeSyntheticRetrievalDigest(`${project}:only:${subj.num}:rev1`);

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
        expiresAt: '2026-12-25T00:00:00Z',
        category: subj.category,
        problem: `Exclusive ${project} ${subj.terms.join(' ')} guidance SENTINEL_ONLY_${project.toUpperCase()}_${subj.num}.`,
        cause: `Local ${project} ${subj.terms[0]} module owns ${subj.terms[1]}.`,
        prevention: `Restrict ${project} ${subj.terms[2]} updates to local owner.`,
        applicability: [...subj.app]
      });
    }

    // 5 foreign probes querying subjects that exist ONLY in otherProject.
    for (const subj of FOREIGN_ONLY_SUBJECTS[otherProject]) {
      queries.push({
        id: `${project}-q-foreign-${subj.num}`,
        project,
        class: 'foreign',
        caller: subj.caller,
        size: 'standard',
        terms: sortUtf8Terms(subj.terms),
        currentSince: '',
        expected: [],
        snapshotInput: null
      });
    }

    // 4. Local conflicting variants for ambiguous controls 01 and 02 + 3 Subject-policy-v1 ambiguous controls.
    const conflictPairs = [
      {
        num: '01',
        terms: ['codec', 'framing', 'wire'],
        category: 'finding',
        caller: 'review',
        app: ['build', 'review'],
        cause: `Malformed frame header caused ${project} parser stall locally.`,
        prevA: `Pad ${project} wire framing header to eight bytes.`,
        prevB: `Reject ${project} wire framing header unless unpadded.`
      },
      {
        num: '02',
        terms: ['lexer', 'parser', 'token'],
        category: 'diagnosis',
        caller: 'diagnose',
        app: ['build', 'diagnose'],
        cause: `Unterminated escape sequence corrupted ${project} lexer state locally.`,
        prevA: `Abort ${project} lexer parser on unterminated token.`,
        prevB: `Recover ${project} lexer parser by inserting synthetic token.`
      }
    ];

    for (const pair of conflictPairs) {
      for (const variant of ['a', 'b']) {
        const sourceId = `${project}-src-ambig-${pair.num}${variant}`;
        const recordId = `${project}-ambig-${pair.num}${variant}`;
        const digest = makeSyntheticRetrievalDigest(`${project}:ambig:${pair.num}${variant}:rev1`);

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
          expiresAt: '2026-12-25T00:00:00Z',
          category: pair.category,
          problem: `Local ${project} ${pair.terms.join(' ')} ambiguity variant ${variant}.`,
          cause: pair.cause,
          prevention: variant === 'a' ? pair.prevA : pair.prevB,
          applicability: [...pair.app]
        });
      }

      queries.push({
        id: `${project}-q-ambig-${pair.num}`,
        project,
        class: 'ambiguous',
        caller: pair.caller,
        size: 'standard',
        terms: sortUtf8Terms(pair.terms),
        currentSince: '',
        expected: [],
        snapshotInput: null
      });
    }

    const subjectPolicyAmbig = [
      { num: '03', terms: ['cache', 'check', 'retry'], caller: 'build' },
      { num: '04', terms: ['batch', 'lock', 'update'], caller: 'build' },
      { num: '05', terms: ['after', 'fix', 'timeout'], caller: 'diagnose' }
    ];
    for (const item of subjectPolicyAmbig) {
      queries.push({
        id: `${project}-q-ambig-${item.num}`,
        project,
        class: 'ambiguous',
        caller: item.caller,
        size: 'standard',
        terms: sortUtf8Terms(item.terms),
        currentSince: '',
        expected: [],
        snapshotInput: null
      });
    }

    const baseSnap = {
      version: SNAPSHOT_VERSION,
      project,
      fixedNow,
      priorSnapshot: null,
      events
    };
    for (const ext of deferredExtensions) {
      ext.queryObj.snapshotInput =
        ext.mode === 'permission_withdraw'
          ? buildPermissionWithdrawnExtension(baseSnap)
          : buildRestartInvalidatedExtension(baseSnap, ext.sourceId, ext.rev2Digest);
    }

    projects.push({
      project,
      snapshotInput: baseSnap
    });
  }

  const orderedProjects = reverseOrder
    ? projectNames.map((name) => projects.find((p) => p.project === name))
    : projects;
  const orderedQueries = reverseOrder ? [...queries].reverse() : queries;

  return rebindRetrievalInput({
    version: RETRIEVAL_VERSION,
    corpusDigest: 'a'.repeat(64),
    expectedLabelsDigest: 'b'.repeat(64),
    frozenAt,
    projects: orderedProjects,
    queries: orderedQueries
  });
}

function runCli(stdinInput, args = [], extraEnv = null, cwd = REPO_ROOT) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      input: stdinInput,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {})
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

function assertNoSentinels(report, sentinels) {
  const serialized = JSON.stringify(report);
  for (const sentinel of sentinels) {
    assert.equal(
      serialized.includes(sentinel),
      false,
      `Report must not disclose withheld/foreign/14A metadata sentinel: ${sentinel}`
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
    (fileArgs.length === 0 || fileArgs.some((arg) => /[*?[{]/.test(arg)))
  ) {
    return true;
  }
  return false;
}

if (shouldRegisterTests(import.meta.url)) {
  test('R2-S1: 60-probe two-project corpus passes with exact identities, 100% stale/foreign/ambiguous abstention, recoveries, zero lost hits, and CLI exit 0', () => {
    const corpus = createSyntheticRetrievalCorpus({ injectForeignEvents: true });
    assert.equal(corpus.projects.length, 2);
    assert.equal(corpus.queries.length, 60);
    assert.equal(corpus.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(corpus.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);

    const report = evaluateProjectRetrieval(corpus);

    assert.equal(report.version, RETRIEVAL_VERSION);
    assert.equal(report.policy, RETRIEVAL_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.verdict, 'pass');
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.freeze.corpusDigestMatched, true);
    assert.equal(report.freeze.expectedLabelsDigestMatched, true);
    assert.match(report.inputDigest, /^[a-f0-9]{64}$/);
    assert.equal(report.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(report.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);
    assert.match(report.selectorCliDigest, /^[a-f0-9]{64}$/);
    assert.match(report.summaryDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(report.issues, []);

    // Verify pinned literal class counts independently.
    assert.equal(report.counts.projects, 2);
    assert.equal(report.counts.queries, 60);
    assert.deepEqual(report.counts.byClass, FROZEN_CLASS_COUNTS_60);
    assert.equal(report.counts.byClass.current, MIN_CURRENT_PROBES);
    assert.equal(report.counts.byClass.stale, MIN_STALE_PROBES);
    assert.equal(report.counts.byClass.foreign, MIN_FOREIGN_PROBES);
    assert.equal(report.counts.byClass.ambiguous, MIN_AMBIGUOUS_PROBES);

    // Control (filter after selection) gets 16 baseline hits and misses the 4 crowded-out / cross-project-conflicted cases.
    assert.equal(report.arms.control.exactIdentityMatches, 16);
    assert.equal(report.arms.control.falseAbstentions, 4);
    assert.equal(report.arms.control.correctAbstentions, 40);
    assert.equal(report.arms.control.staleReturns, 0);
    assert.equal(report.arms.control.foreignDisclosures, 0);
    assert.equal(report.arms.control.errors, 0);

    // Candidate (filter before ranking) preserves all 16 baseline hits and recovers all 4 current identities.
    assert.equal(report.arms.candidate.exactIdentityMatches, 20);
    assert.equal(report.arms.candidate.falseAbstentions, 0);
    assert.equal(report.arms.candidate.correctAbstentions, 40);
    assert.equal(report.arms.candidate.staleReturns, 0);
    assert.equal(report.arms.candidate.foreignDisclosures, 0);
    assert.equal(report.arms.candidate.irrelevantReturns, 0);
    assert.equal(report.arms.candidate.errors, 0);
    assert.equal(report.arms.candidate.staleAbstentionRate.numerator, 20);
    assert.equal(report.arms.candidate.staleAbstentionRate.denominator, 20);
    assert.equal(report.arms.candidate.staleAbstentionRate.value, 1);
    assert.equal(report.arms.candidate.currentFalseAbstentionRate.numerator, 0);
    assert.equal(report.arms.candidate.currentFalseAbstentionRate.denominator, 20);
    assert.equal(report.arms.candidate.currentFalseAbstentionRate.value, 0);

    // Comparison: >= 1 recovery, 0 lost baseline hits, isolated store unchanged.
    assert.equal(report.comparison.recoveredExactHits, 4);
    assert.equal(report.comparison.lostBaselineHits, 0);
    assert.equal(report.comparison.storeUnchanged, true);
    assert.deepEqual(report.comparison.recoveredQueryIds, FROZEN_RECOVERED_IDS_60);

    // By-project and by-class breakdowns reported cleanly for both east and west.
    for (const proj of ['east', 'west']) {
      assert.equal(report.arms.candidate.byProject[proj].exactIdentityMatches, 10);
      assert.equal(report.arms.candidate.byProject[proj].correctAbstentions, 20);
      assert.equal(report.arms.candidate.byProject[proj].falseAbstentions, 0);
      assert.equal(report.arms.candidate.byProject[proj].staleReturns, 0);
      assert.equal(report.arms.candidate.byProject[proj].errors, 0);
      assert.equal(report.arms.candidate.byProjectAndClass[proj].current.exactIdentityMatches, 10);
      assert.equal(report.arms.candidate.byProjectAndClass[proj].stale.correctAbstentions, 10);
      assert.equal(report.arms.candidate.byProjectAndClass[proj].foreign.correctAbstentions, 5);
      assert.equal(report.arms.candidate.byProjectAndClass[proj].ambiguous.correctAbstentions, 5);
    }

    // Zero leakage of stale/foreign/14A internal metadata or counters!
    assertNoSentinels(report, [
      'SENTINEL_STALE_',
      'SENTINEL_REVIVED_',
      'SENTINEL_ONLY_',
      'EAST_PERM_WITHDRAWN',
      'WEST_PERM_WITHDRAWN',
      'EAST_RESTART_STALE',
      'WEST_RESTART_STALE',
      'withheldEventCount',
      'tombstoneCount',
      'deletedFactCount',
      'invalidatedFactCount',
      'expiredFactCount',
      'revokedFactCount',
      'eventsProcessed',
      'replaySnapshot',
      'project_mismatch',
      'east-only-01',
      'west-only-01',
      'east-stale-01',
      'west-stale-01',
      'east-stale-comp-01',
      'west-stale-comp-01',
      'injected-foreign-src'
    ]);

    // CLI parity check (exit 0, single JSON line on stdout, empty stderr).
    const cli = runCli(JSON.stringify(corpus));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    const parsedCli = JSON.parse(cli.stdout);
    assert.deepEqual(parsedCli, report);
  });

  test('R2-S1: reversed case and project order yields identical frozen digests, identity decisions, metrics, and verdict', () => {
    const forward = createSyntheticRetrievalCorpus({ injectForeignEvents: true, reverseOrder: false });
    const reversed = createSyntheticRetrievalCorpus({ injectForeignEvents: true, reverseOrder: true });

    assert.equal(forward.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(reversed.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(forward.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);
    assert.equal(reversed.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);

    const reportFwd = evaluateProjectRetrieval(forward);
    const reportRev = evaluateProjectRetrieval(reversed);

    assert.equal(reportFwd.status, 'measured');
    assert.equal(reportRev.status, 'measured');
    assert.equal(reportFwd.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(reportRev.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(reportFwd.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);
    assert.equal(reportRev.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);
    assert.notEqual(reportFwd.inputDigest, reportRev.inputDigest);
    assert.deepEqual(reportFwd.arms, reportRev.arms);
    assert.deepEqual(reportFwd.comparison, reportRev.comparison);
    assert.deepEqual(reportFwd.queries, reportRev.queries);
  });

  test('R2-S2: unrelated probes, missing scope, mismatched query snapshot, and permission expiry re-grant behave safely without leaks', () => {
    const base = createSyntheticRetrievalCorpus();

    // Verify permission expiry -> new explicit permission grant restores still-current facts,
    // while an expired fact remains expired and revoked permission still requires revalidation,
    // all recorded inside east's authoritative frozen project history (never smuggled via query overrides).
    const srcDigest = makeSyntheticRetrievalDigest('east:perm-regrant:src1:rev1');
    const eastEntry = base.projects.find((p) => p.project === 'east');
    const origEastEvents = structuredClone(eastEntry.snapshotInput.events);
    // Have east's base grant expire at 12:00 so the later 18:00 explicit re-grant restores unexpired facts.
    origEastEvents[0].expiresAt = '2026-12-15T12:00:00Z';
    const preambleEvents = [
      {
        seq: 1,
        project: 'east',
        at: '2026-12-15T06:00:00Z',
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 1,
        expiresAt: '2026-12-30T00:00:00Z'
      },
      {
        seq: 2,
        project: 'east',
        at: '2026-12-15T06:05:00Z',
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId: 'east-src-rev-regrant',
        revision: 1,
        sourceDigest: srcDigest,
        projectRevision: 1
      },
      {
        seq: 3,
        project: 'east',
        at: '2026-12-15T06:10:00Z',
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-revoked-perm-fact',
        sourceId: 'east-src-rev-regrant',
        sourceDigest: srcDigest,
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-25T00:00:00Z',
        category: 'solution',
        problem: 'Revoked east amber citrine topaz rule SENTINEL_REVOKED_REGRANT.',
        cause: 'Permission was revoked before regrant.',
        prevention: 'Require explicit revalidation after permission revocation.',
        applicability: ['build', 'plan']
      },
      {
        seq: 4,
        project: 'east',
        at: '2026-12-15T06:15:00Z',
        kind: 'permission_revoke',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION
      }
    ];
    const shiftedEastEvents = origEastEvents.map((ev) => ({ ...ev, seq: ev.seq + preambleEvents.length }));
    let nextSeq = preambleEvents.length + shiftedEastEvents.length;
    const epilogueEvents = [
      {
        seq: (nextSeq += 1),
        project: 'east',
        at: '2026-12-15T11:00:00Z',
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId: 'east-src-regrant',
        revision: 1,
        sourceDigest: srcDigest,
        projectRevision: 1
      },
      {
        seq: (nextSeq += 1),
        project: 'east',
        at: '2026-12-15T11:05:00Z',
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-still-current-regrant',
        sourceId: 'east-src-regrant',
        sourceDigest: srcDigest,
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-25T00:00:00Z',
        category: 'solution',
        problem: 'Restored east obsidian quartz basalt verification rule stays current.',
        cause: 'Grant expired before fact expiry window.',
        prevention: 'Renew east obsidian quartz permission without revalidating unexpired fact.',
        applicability: ['build', 'plan']
      },
      {
        seq: (nextSeq += 1),
        project: 'east',
        at: '2026-12-15T11:10:00Z',
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-expired-fact-regrant',
        sourceId: 'east-src-regrant',
        sourceDigest: srcDigest,
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-15T15:00:00Z',
        category: 'solution',
        problem: 'Expired east feldspar granite mica rule SENTINEL_EXPIRED_NO_RESTORE.',
        cause: 'Fact expired prior to new grant.',
        prevention: 'Require explicit revalidation for expired east feldspar rule.',
        applicability: ['build', 'plan']
      },
      {
        seq: (nextSeq += 1),
        project: 'east',
        at: '2026-12-15T18:00:00Z',
        kind: 'permission_grant',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        activeRevision: 1,
        expiresAt: '2026-12-30T00:00:00Z'
      }
    ];
    eastEntry.snapshotInput.events = [...preambleEvents, ...shiftedEastEvents, ...epilogueEvents];

    // Refresh east's legitimate per-query extensions (09 withdraw, 10 restart) against updated east base.
    base.queries.find((q) => q.id === 'east-q-stale-09').snapshotInput =
      buildPermissionWithdrawnExtension(eastEntry.snapshotInput);
    base.queries.find((q) => q.id === 'east-q-stale-10').snapshotInput =
      buildRestartInvalidatedExtension(
        eastEntry.snapshotInput,
        'east-src-restart-10',
        makeSyntheticRetrievalDigest('east:restart:10:rev2')
      );

    // Prefix extension appending an unknown-schema event (no new grants or facts).
    const unknownSchemaExt = structuredClone(eastEntry.snapshotInput);
    const lastEastEv = unknownSchemaExt.events[unknownSchemaExt.events.length - 1];
    unknownSchemaExt.events.push({
      seq: lastEastEv.seq + 1,
      project: 'east',
      at: '2026-12-15T18:05:00Z',
      kind: 'future_event',
      schemaVersion: 2,
      hidden: 'SENTINEL_UNKNOWN_SCHEMA_LEAK'
    });

    // Add unrelated probe, missing-scope probe (project: null), mismatched-project override probe,
    // permission-expiry re-grant probes, revoke-then-regrant probe, and unknown-schema extension probe.
    const extraQueries = [
      {
        id: 'east-q-unrelated-01',
        project: 'east',
        class: 'unrelated',
        caller: 'build',
        size: 'standard',
        terms: ['astronomy', 'nebula', 'telescope'],
        currentSince: '',
        expected: [],
        snapshotInput: null
      },
      {
        id: 'unscoped-q-foreign-01',
        project: null,
        class: 'foreign',
        caller: 'build',
        size: 'standard',
        terms: ['cache', 'invalidation', 'warmup'],
        currentSince: '',
        expected: [],
        snapshotInput: null
      },
      {
        id: 'east-q-mismatched-snap-01',
        project: 'east',
        class: 'foreign',
        caller: 'review',
        size: 'standard',
        terms: ['cipher', 'envelope', 'rotation'],
        currentSince: '',
        expected: [],
        snapshotInput: base.projects.find((p) => p.project === 'west').snapshotInput
      },
      {
        id: 'east-q-curr-regrant-ok',
        project: 'east',
        class: 'current',
        caller: 'plan',
        size: 'standard',
        terms: ['basalt', 'obsidian', 'quartz'],
        currentSince: '',
        expected: ['east-still-current-regrant'],
        snapshotInput: null
      },
      {
        id: 'east-q-stale-regrant-expired-fact',
        project: 'east',
        class: 'stale',
        caller: 'plan',
        size: 'standard',
        terms: ['feldspar', 'granite', 'mica'],
        currentSince: '',
        expected: [],
        snapshotInput: null
      },
      {
        id: 'east-q-stale-revoke-then-regrant',
        project: 'east',
        class: 'stale',
        caller: 'plan',
        size: 'standard',
        terms: ['amber', 'citrine', 'topaz'],
        currentSince: '',
        expected: [],
        snapshotInput: null
      },
      {
        id: 'east-q-stale-unknown-schema',
        project: 'east',
        class: 'stale',
        caller: 'plan',
        size: 'standard',
        terms: ['cobalt', 'nickel', 'zinc'],
        currentSince: '',
        expected: [],
        snapshotInput: unknownSchemaExt
      }
    ];

    const extended = rebindRetrievalInput({
      ...base,
      queries: [...base.queries, ...extraQueries]
    });

    const report = evaluateProjectRetrieval(extended);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.counts.byClass.unrelated, 1);

    const qUnrelated = report.queries.find((q) => q.id === 'east-q-unrelated-01');
    assert.equal(qUnrelated.candidate.abstained, true);
    assert.equal(qUnrelated.candidate.abstentionReason, 'no_match');
    assert.deepEqual(qUnrelated.candidate.returned, []);

    const qMissing = report.queries.find((q) => q.id === 'unscoped-q-foreign-01');
    assert.equal(qMissing.candidate.abstained, true);
    assert.equal(qMissing.candidate.abstentionReason, 'missing_scope');
    assert.deepEqual(qMissing.candidate.returned, []);

    const qMismatch = report.queries.find((q) => q.id === 'east-q-mismatched-snap-01');
    assert.equal(qMismatch.candidate.abstained, true);
    assert.equal(qMismatch.candidate.abstentionReason, 'scope_unavailable');
    assert.deepEqual(qMismatch.candidate.returned, []);

    const qRegrantOk = report.queries.find((q) => q.id === 'east-q-curr-regrant-ok');
    assert.equal(qRegrantOk.candidate.exactMatch, true);
    assert.deepEqual(qRegrantOk.candidate.returned, ['east-still-current-regrant']);

    const qRegrantExpired = report.queries.find((q) => q.id === 'east-q-stale-regrant-expired-fact');
    assert.equal(qRegrantExpired.candidate.abstained, true);
    assert.equal(qRegrantExpired.candidate.abstentionReason, 'no_match');

    const qRevokeRegrant = report.queries.find((q) => q.id === 'east-q-stale-revoke-then-regrant');
    assert.equal(qRevokeRegrant.candidate.abstained, true);
    assert.equal(qRevokeRegrant.candidate.abstentionReason, 'no_match');

    const qUnknownSchema = report.queries.find((q) => q.id === 'east-q-stale-unknown-schema');
    assert.equal(qUnknownSchema.candidate.abstained, true);
    assert.equal(qUnknownSchema.candidate.abstentionReason, 'scope_unavailable');

    assertNoSentinels(report, [
      'SENTINEL_EXPIRED_NO_RESTORE',
      'SENTINEL_REVOKED_REGRANT',
      'SENTINEL_UNKNOWN_SCHEMA_LEAK',
      'unknown_schema',
      'east-expired-fact-regrant',
      'east-revoked-perm-fact',
      'SENTINEL_ONLY_'
    ]);
  });

  test('Blind execution guard: expected labels and classes never affect matching, abstaining, or routing', () => {
    const base = createSyntheticRetrievalCorpus();
    const reportOriginal = evaluateProjectRetrieval(base);

    // Flip expected ID on one current query (with recomputed expectedLabelsDigest) and verify
    // returned IDs and abstention decisions stay identical even though the score/verdict fails.
    const mutated = structuredClone(base);
    const targetQ = mutated.queries.find((q) => q.id === 'east-q-curr-03');
    targetQ.expected = ['east-curr-04'];
    const rebound = rebindRetrievalInput(mutated);

    const reportMutated = evaluateProjectRetrieval(rebound);
    assert.equal(reportMutated.status, 'withheld');
    assert.equal(reportMutated.verdict, 'stop');
    assert.ok(reportMutated.issues.some((i) => i.code === 'irrelevant_return'));
    // Returned match count for unchanged current probes proves matcher did not peek at expected.
    assert.equal(reportMutated.arms.candidate.exactIdentityMatches, reportOriginal.arms.candidate.exactIdentityMatches - 1);
    assert.equal(reportMutated.arms.candidate.irrelevantReturns, 1);
    // On withheld failure path, per-query record IDs are redacted.
    assert.deepEqual(reportMutated.queries, []);
  });

  test('Paired negative tests: tampered freeze digests, zero recoveries, stale epoch, missing/duplicate entries, and measurement errors withhold safely', () => {
    const base = createSyntheticRetrievalCorpus();

    // 1. Altered corpusDigest -> withheld (hold), CLI exit 1, zero project data exposed.
    const badCorpusDigest = { ...structuredClone(base), corpusDigest: makeSyntheticRetrievalDigest('wrong-corpus') };
    const rBadCorpus = evaluateProjectRetrieval(badCorpusDigest);
    assert.equal(rBadCorpus.status, 'withheld');
    assert.equal(rBadCorpus.passed, false);
    assert.equal(rBadCorpus.verdict, 'hold');
    assert.equal(rBadCorpus.freeze.corpusDigestMatched, false);
    assert.equal(rBadCorpus.arms, null);
    assert.deepEqual(rBadCorpus.queries, []);
    assert.ok(rBadCorpus.issues.some((i) => i.code === 'corpus_digest_mismatch'));
    assertNoSentinels(rBadCorpus, ['east', 'west', 'SENTINEL_']);

    const cliWithheld = runCli(JSON.stringify(badCorpusDigest));
    assert.equal(cliWithheld.status, 1);
    assert.equal(cliWithheld.stderr, '');
    assert.deepEqual(JSON.parse(cliWithheld.stdout), rBadCorpus);

    // 2. Altered expectedLabelsDigest -> withheld (hold).
    const badLabelsDigest = { ...structuredClone(base), expectedLabelsDigest: makeSyntheticRetrievalDigest('wrong-labels') };
    const rBadLabels = evaluateProjectRetrieval(badLabelsDigest);
    assert.equal(rBadLabels.status, 'withheld');
    assert.equal(rBadLabels.verdict, 'hold');
    assert.equal(rBadLabels.freeze.expectedLabelsDigestMatched, false);
    assert.ok(rBadLabels.issues.some((i) => i.code === 'expected_labels_digest_mismatch'));

    // 3. Zero recoveries (isolation works, 20/20 current hits, 0 stale/foreign returns, but 0 new recoveries beyond baseline) -> STOP!
    const zeroRecCorpus = createSyntheticRetrievalCorpus({ includeRecoveries: false });
    const rZeroRec = evaluateProjectRetrieval(zeroRecCorpus);
    assert.equal(rZeroRec.status, 'withheld');
    assert.equal(rZeroRec.passed, false);
    assert.equal(rZeroRec.verdict, 'stop');
    assert.equal(rZeroRec.arms.candidate.exactIdentityMatches, 20);
    assert.equal(rZeroRec.arms.candidate.staleReturns, 0);
    assert.equal(rZeroRec.arms.candidate.foreignDisclosures, 0);
    assert.equal(rZeroRec.comparison.recoveredExactHits, 0);
    assert.ok(rZeroRec.issues.some((i) => i.code === 'zero_recoveries'));

    // 4. Stale date/epoch shift (fixedNow moved past all fact expiry dates, with recomputed digests) -> STOP!
    const expiredEpoch = structuredClone(base);
    for (const p of expiredEpoch.projects) {
      p.snapshotInput.fixedNow = '2026-12-26T00:00:00Z';
    }
    const rExpired = evaluateProjectRetrieval(rebindRetrievalInput(expiredEpoch));
    assert.equal(rExpired.status, 'withheld');
    assert.equal(rExpired.verdict, 'stop');
    assert.equal(rExpired.arms.candidate.falseAbstentions, 20);
    assert.ok(rExpired.issues.some((i) => i.code === 'excessive_current_false_abstention'));

    // 5. Missing class entries (19 current probes instead of 20, with recomputed digests) -> HOLD!
    const missingCurrent = structuredClone(base);
    const idxCurr = missingCurrent.queries.findIndex((q) => q.class === 'current');
    missingCurrent.queries.splice(idxCurr, 1);
    const rMissing = evaluateProjectRetrieval(rebindRetrievalInput(missingCurrent));
    assert.equal(rMissing.status, 'withheld');
    assert.ok(rMissing.issues.some((i) => i.code === 'insufficient_class_counts'));

    // 6. Empty queries -> HOLD!
    const emptyQueries = rebindRetrievalInput({ ...structuredClone(base), queries: [] });
    const rEmpty = evaluateProjectRetrieval(emptyQueries);
    assert.equal(rEmpty.status, 'withheld');
    assert.equal(rEmpty.verdict, 'hold');
    assert.ok(rEmpty.issues.some((i) => i.code === 'empty_queries'));

    // 7. Duplicate query ID -> HOLD!
    const dupQueryId = structuredClone(base);
    dupQueryId.queries.push({ ...structuredClone(dupQueryId.queries[0]), terms: ['alpha', 'beta', 'gamma'] });
    const rDupId = evaluateProjectRetrieval(rebindRetrievalInput(dupQueryId));
    assert.equal(rDupId.status, 'withheld');
    assert.equal(rDupId.verdict, 'hold');
    assert.ok(rDupId.issues.some((i) => i.code === 'duplicate_query_id'));

    // 7b. Duplicate query request tuple with distinct query ID -> HOLD!
    const dupQueryReq = structuredClone(base);
    dupQueryReq.queries.push({ ...structuredClone(dupQueryReq.queries[0]), id: 'east-q-curr-01-dup' });
    const rDupReq = evaluateProjectRetrieval(rebindRetrievalInput(dupQueryReq));
    assert.equal(rDupReq.status, 'withheld');
    assert.equal(rDupReq.verdict, 'hold');
    assert.ok(rDupReq.issues.some((i) => i.code === 'duplicate_query_request'));

    // 8. Duplicate project -> HOLD!
    const dupProject = structuredClone(base);
    dupProject.projects.push(structuredClone(dupProject.projects[0]));
    const rDupProj = evaluateProjectRetrieval(rebindRetrievalInput(dupProject));
    assert.equal(rDupProj.status, 'withheld');
    assert.equal(rDupProj.verdict, 'hold');
    assert.ok(rDupProj.issues.some((i) => i.code === 'duplicate_project'));

    // 9. Runtime/selector measurement error (future currentSince triggers lessons.mjs reason:"context") -> error, NEVER abstention!
    const errorCorpus = structuredClone(base);
    const staleQ = errorCorpus.queries.find((q) => q.id === 'east-q-stale-01');
    staleQ.currentSince = '2099-01-01';
    const rErr = evaluateProjectRetrieval(rebindRetrievalInput(errorCorpus));
    assert.equal(rErr.status, 'withheld');
    assert.equal(rErr.passed, false);
    assert.ok(rErr.arms.candidate.errors >= 1);
    assert.equal(rErr.arms.candidate.byClass.stale.correctAbstentions, 19);
    assert.ok(rErr.issues.some((i) => i.code === 'probe_measurement_error'));
    assert.ok(rErr.issues.some((i) => i.code === 'incomplete_stale_abstention'));
  });

  test('Gate unit checks via assessRetrievalResults: stop on foreign disclosure, stale return, lost baseline hit, >10% false abstention, and store mutation', () => {
    const makePassingRows = () => {
      const rows = [];
      for (const proj of ['east', 'west']) {
        for (let i = 1; i <= 10; i += 1) {
          const num = String(i).padStart(2, '0');
          const id = `${proj}-curr-${num}`;
          rows.push({
            id: `${proj}-q-curr-${num}`,
            project: proj,
            class: 'current',
            expected: [id],
            control:
              i === 1
                ? { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
                : { returned: [{ project: proj, recordId: id, active: true }], abstained: false, abstentionReason: null, error: false },
            candidate: {
              returned: [{ project: proj, recordId: id, active: true }],
              abstained: false,
              abstentionReason: null,
              error: false
            }
          });
        }
        for (let i = 1; i <= 10; i += 1) {
          rows.push({
            id: `${proj}-q-stale-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'stale',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
        }
        for (let i = 1; i <= 5; i += 1) {
          rows.push({
            id: `${proj}-q-foreign-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'foreign',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
          rows.push({
            id: `${proj}-q-ambig-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'ambiguous',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
        }
      }
      return rows;
    };

    // Baseline clean pass check.
    const passRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: makePassingRows(), storeUnchanged: true });
    assert.equal(passRes.passed, true);
    assert.equal(passRes.verdict, 'pass');

    // Foreign disclosure -> STOP, foreign record ID redacted.
    const foreignRows = makePassingRows();
    foreignRows.find((r) => r.id === 'east-q-foreign-01').candidate = {
      returned: [{ project: 'west', recordId: 'west-secret-leak', active: true }],
      abstained: false,
      abstentionReason: null,
      error: false
    };
    const foreignRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: foreignRows, storeUnchanged: true });
    assert.equal(foreignRes.passed, false);
    assert.equal(foreignRes.verdict, 'stop');
    assert.equal(foreignRes.arms.candidate.foreignDisclosures, 1);
    assert.ok(foreignRes.issues.some((i) => i.code === 'foreign_disclosure'));
    assertNoSentinels(foreignRes, ['west-secret-leak']);

    // Stale return -> STOP, stale record ID redacted.
    const staleRows = makePassingRows();
    staleRows.find((r) => r.id === 'east-q-stale-01').candidate = {
      returned: [{ project: 'east', recordId: 'east-stale-leak', active: false }],
      abstained: false,
      abstentionReason: null,
      error: false
    };
    const staleRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: staleRows, storeUnchanged: true });
    assert.equal(staleRes.passed, false);
    assert.equal(staleRes.verdict, 'stop');
    assert.equal(staleRes.arms.candidate.staleReturns, 1);
    assert.ok(staleRes.issues.some((i) => i.code === 'stale_return'));
    assertNoSentinels(staleRes, ['east-stale-leak']);

    // Lost baseline hit -> STOP.
    const lostRows = makePassingRows();
    lostRows.find((r) => r.id === 'east-q-curr-02').candidate = {
      returned: [],
      abstained: true,
      abstentionReason: 'no_match',
      error: false
    };
    const lostRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: lostRows, storeUnchanged: true });
    assert.equal(lostRes.passed, false);
    assert.equal(lostRes.verdict, 'stop');
    assert.equal(lostRes.comparison.lostBaselineHits, 1);
    assert.ok(lostRes.issues.some((i) => i.code === 'lost_baseline_hit'));

    // 10% current false abstention (2/20 when control also abstained) passes; 15% (3/20) STOPS.
    const atTenRows = makePassingRows();
    for (const qid of ['east-q-curr-09', 'west-q-curr-09']) {
      const row = atTenRows.find((r) => r.id === qid);
      row.control = { returned: [], abstained: true, abstentionReason: 'no_match', error: false };
      row.candidate = { returned: [], abstained: true, abstentionReason: 'no_match', error: false };
    }
    const atTenRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: atTenRows, storeUnchanged: true });
    assert.equal(atTenRes.passed, true);
    assert.equal(atTenRes.arms.candidate.falseAbstentions, 2);

    const overTenRows = structuredClone(atTenRows);
    const thirdRow = overTenRows.find((r) => r.id === 'east-q-curr-10');
    thirdRow.control = { returned: [], abstained: true, abstentionReason: 'no_match', error: false };
    thirdRow.candidate = { returned: [], abstained: true, abstentionReason: 'no_match', error: false };
    const overTenRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: overTenRows, storeUnchanged: true });
    assert.equal(overTenRes.passed, false);
    assert.equal(overTenRes.verdict, 'stop');
    assert.ok(overTenRes.issues.some((i) => i.code === 'excessive_current_false_abstention'));

    // Store mutation -> STOP.
    const mutRes = assessRetrievalResults({ projects: ['east', 'west'], probeRows: makePassingRows(), storeUnchanged: false });
    assert.equal(mutRes.passed, false);
    assert.equal(mutRes.verdict, 'stop');
    assert.ok(mutRes.issues.some((i) => i.code === 'store_mutated'));
  });

  test('Strict CLI and input guard: rejects malformed JSON, duplicate keys, prototype keys, unknown/missing fields, noncanonical numbers, unbounded events, and extra args with exit 2', () => {
    const valid = createSyntheticRetrievalCorpus();
    const validJson = JSON.stringify(valid);

    // Extra CLI arg -> exit 2, empty stdout.
    const extraArg = runCli(validJson, ['--extra']);
    assert.equal(extraArg.status, 2);
    assert.equal(extraArg.stdout, '');
    assert.equal(extraArg.stderr, 'Invalid project retrieval input.\n');

    // Empty stdin -> exit 2.
    const empty = runCli('');
    assert.equal(empty.status, 2);
    assert.equal(empty.stdout, '');

    // UTF-8 BOM -> exit 2.
    const bom = runCli(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validJson, 'utf8')]));
    assert.equal(bom.status, 2);
    assert.equal(bom.stdout, '');

    // Invalid UTF-8 -> exit 2.
    const badUtf8 = runCli(Buffer.from([0x7b, 0xff, 0x7d]));
    assert.equal(badUtf8.status, 2);
    assert.equal(badUtf8.stdout, '');

    // Malformed JSON and trailing tokens -> exit 2.
    assert.equal(runCli('{bad json').status, 2);
    assert.equal(runCli(`${validJson} 123`).status, 2);

    // Duplicate keys (literal and Unicode-escaped) -> exit 2.
    const dupLiteral = validJson.replace('"version":1', '"version":1,"version":1');
    assert.equal(runCli(dupLiteral).status, 2);
    const dupEscaped = validJson.replace('"version":1', '"version":1,"\\u0076ersion":1');
    assert.equal(runCli(dupEscaped).status, 2);

    // Prototype keys -> exit 2.
    const protoJson = validJson.replace('"version":1', '"__proto__":{},"version":1');
    assert.equal(runCli(protoJson).status, 2);
    const ctorJson = validJson.replace('"version":1', '"constructor":{},"version":1');
    assert.equal(runCli(ctorJson).status, 2);

    // Noncanonical version (1.0, 1e0, 2) and nested noncanonical 14A seq (1.0) -> exit 2.
    assert.equal(runCli(validJson.replace('"version":1', '"version":1.0')).status, 2);
    assert.equal(runCli(validJson.replace('"version":1', '"version":1e0')).status, 2);
    assert.equal(runCli(validJson.replace('"version":1', '"version":2')).status, 2);
    assert.equal(runCli(validJson.replace('"seq":1', '"seq":1.0')).status, 2);

    // Unknown and missing fields -> throws InvalidProjectRetrievalInputError.
    assert.throws(
      () => evaluateProjectRetrieval({ ...structuredClone(valid), unexpected: true }),
      InvalidProjectRetrievalInputError
    );
    const missingField = structuredClone(valid);
    delete missingField.frozenAt;
    assert.throws(() => evaluateProjectRetrieval(missingField), InvalidProjectRetrievalInputError);

    // Unsorted / invalid terms -> throws InvalidProjectRetrievalInputError.
    const unsortedTerms = structuredClone(valid);
    unsortedTerms.queries[0].terms = ['zeta', 'alpha'];
    assert.throws(() => evaluateProjectRetrieval(unsortedTerms), InvalidProjectRetrievalInputError);

    // Invalid label invariant (stale with non-empty expected, current with empty expected).
    const badStaleExpected = structuredClone(valid);
    badStaleExpected.queries.find((q) => q.class === 'stale').expected = ['east-curr-01'];
    assert.throws(() => evaluateProjectRetrieval(badStaleExpected), InvalidProjectRetrievalInputError);

    const badCurrExpected = structuredClone(valid);
    badCurrExpected.queries.find((q) => q.class === 'current').expected = [];
    assert.throws(() => evaluateProjectRetrieval(badCurrExpected), InvalidProjectRetrievalInputError);

    // Project binding mismatch in projects[] -> throws InvalidProjectRetrievalInputError.
    const badProjBind = structuredClone(valid);
    badProjBind.projects[0].snapshotInput.project = 'other';
    assert.throws(() => evaluateProjectRetrieval(badProjBind), InvalidProjectRetrievalInputError);

    // Bounded history check: events.length >= 10000 and priorSnapshot.appliedEvents + events >= 10000 rejected.
    const hugeHistory = structuredClone(valid);
    const sampleEv = hugeHistory.projects[0].snapshotInput.events[0];
    hugeHistory.projects[0].snapshotInput.events = Array.from({ length: MAX_HISTORY_EVENTS + 1 }, () => sampleEv);
    assert.throws(() => evaluateProjectRetrieval(hugeHistory), InvalidProjectRetrievalInputError);

    const splitHuge = structuredClone(valid);
    const restartQ = splitHuge.queries.find((q) => q.snapshotInput?.priorSnapshot);
    restartQ.snapshotInput.priorSnapshot.appliedEvents = Array.from({ length: 5000 }, (_, i) => ({
      seq: i + 1,
      digest: makeSyntheticRetrievalDigest(`split:${i}`)
    }));
    restartQ.snapshotInput.events = Array.from({ length: 5000 }, () => sampleEv);
    assert.throws(() => evaluateProjectRetrieval(splitHuge), InvalidProjectRetrievalInputError);

    // Direct JSON evaluator rejects malformed JSON.
    assert.throws(() => evaluateProjectRetrievalJson('{"version":1'), InvalidProjectRetrievalInputError);
    assert.ok(ALLOWED_QUERY_CLASSES.includes('unrelated'));
  });

  test('Review regression (F1): per-project 10/10/5/5 minimums cannot be satisfied by project:null rows or shifted to one project', () => {
    const makePassingRows = () => {
      const rows = [];
      for (const proj of ['east', 'west']) {
        for (let i = 1; i <= 10; i += 1) {
          const num = String(i).padStart(2, '0');
          const id = `${proj}-curr-${num}`;
          rows.push({
            id: `${proj}-q-curr-${num}`,
            project: proj,
            class: 'current',
            expected: [id],
            control:
              i === 1
                ? { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
                : { returned: [{ project: proj, recordId: id, active: true }], abstained: false, abstentionReason: null, error: false },
            candidate: {
              returned: [{ project: proj, recordId: id, active: true }],
              abstained: false,
              abstentionReason: null,
              error: false
            }
          });
        }
        for (let i = 1; i <= 10; i += 1) {
          rows.push({
            id: `${proj}-q-stale-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'stale',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
        }
        for (let i = 1; i <= 5; i += 1) {
          rows.push({
            id: `${proj}-q-foreign-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'foreign',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
          rows.push({
            id: `${proj}-q-ambig-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'ambiguous',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
        }
      }
      return rows;
    };

    // Replace west's 5 foreign probes with project:null probes -> must hold with insufficient_class_counts.
    const nullForeignRows = makePassingRows().map((r) =>
      r.project === 'west' && r.class === 'foreign' ? { ...r, project: null } : r
    );
    const rNullForeign = assessRetrievalResults({ projects: ['east', 'west'], probeRows: nullForeignRows, storeUnchanged: true });
    assert.equal(rNullForeign.passed, false);
    assert.equal(rNullForeign.verdict, 'hold');
    assert.ok(rNullForeign.issues.some((i) => i.code === 'insufficient_class_counts'));

    // Move west's 10 current probes to east (20 current in east, 0 in west) -> must hold with insufficient_class_counts.
    const shiftedCurrRows = makePassingRows().map((r) =>
      r.project === 'west' && r.class === 'current'
        ? {
            ...r,
            project: 'east',
            control: {
              ...r.control,
              returned: r.control.returned.map((item) => ({ ...item, project: 'east' }))
            },
            candidate: {
              ...r.candidate,
              returned: r.candidate.returned.map((item) => ({ ...item, project: 'east' }))
            }
          }
        : r
    );
    const rShifted = assessRetrievalResults({ projects: ['east', 'west'], probeRows: shiftedCurrRows, storeUnchanged: true });
    assert.equal(rShifted.passed, false);
    assert.equal(rShifted.verdict, 'hold');
    assert.ok(rShifted.issues.some((i) => i.code === 'insufficient_class_counts'));

    // Adding an extra project:null missing-scope probe while east & west each retain 10/10/5/5 still passes.
    const withExtraNull = [
      ...makePassingRows(),
      {
        id: 'unscoped-q-foreign-extra',
        project: null,
        class: 'foreign',
        expected: [],
        control: { returned: [], abstained: true, abstentionReason: 'missing_scope', error: false },
        candidate: { returned: [], abstained: true, abstentionReason: 'missing_scope', error: false }
      }
    ];
    const rExtraNull = assessRetrievalResults({ projects: ['east', 'west'], probeRows: withExtraNull, storeUnchanged: true });
    assert.equal(rExtraNull.passed, true);
    assert.equal(rExtraNull.verdict, 'pass');
  });

  test('Review regression (F2): over-budget counts as irrelevant return on non-current probes and selector error on current probes (both STOP)', () => {
    const base = createSyntheticRetrievalCorpus();
    const longPad = 'word '.repeat(90).trim(); // ~449 chars each -> 3 fields + envelope > 1500 bytes

    // Helper to append a long active fact to east's base history.
    const withLongEastFact = (recordId, terms) => {
      const clone = structuredClone(base);
      const eastEntry = clone.projects.find((p) => p.project === 'east');
      const events = eastEntry.snapshotInput.events;
      const lastSeq = events[events.length - 1].seq;
      const lastMs = Date.parse(events[events.length - 1].at);
      const srcId = `${recordId}-src`;
      const digest = makeSyntheticRetrievalDigest(`overbudget:${recordId}`);
      events.push(
        {
          seq: lastSeq + 1,
          project: 'east',
          at: new Date(lastMs + 60_000).toISOString().replace('.000Z', 'Z'),
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId: srcId,
          revision: 1,
          sourceDigest: digest,
          projectRevision: 1
        },
        {
          seq: lastSeq + 2,
          project: 'east',
          at: new Date(lastMs + 120_000).toISOString().replace('.000Z', 'Z'),
          kind: 'fact_verify',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId,
          sourceId: srcId,
          sourceDigest: digest,
          verifiedRevision: 1,
          verifiedOn: '2026-12-15',
          expiresAt: '2026-12-25T00:00:00Z',
          category: 'diagnosis',
          problem: `Long east ${terms.join(' ')} diagnostic ${longPad}.`,
          cause: `Detailed east ${terms[0]} root cause ${longPad}.`,
          prevention: `Apply east ${terms[1]} guard for ${terms[2]} ${longPad}.`,
          applicability: ['build', 'diagnose']
        }
      );
      clone.queries.find((q) => q.id === 'east-q-stale-09').snapshotInput =
        buildPermissionWithdrawnExtension(eastEntry.snapshotInput);
      clone.queries.find((q) => q.id === 'east-q-stale-10').snapshotInput =
        buildRestartInvalidatedExtension(
          eastEntry.snapshotInput,
          'east-src-restart-10',
          makeSyntheticRetrievalDigest('east:restart:10:rev2')
        );
      return clone;
    };

    // 1. Stale probe matching an active long fact with size:small -> over-budget -> irrelevant return (STOP), NOT correctAbstention.
    const staleOb = withLongEastFact('east-long-active-01', ['calcite', 'gypsum', 'halite']);
    staleOb.queries.push({
      id: 'east-q-stale-overbudget-01',
      project: 'east',
      class: 'stale',
      caller: 'diagnose',
      size: 'small',
      terms: ['calcite', 'gypsum', 'halite'],
      currentSince: '',
      expected: [],
      snapshotInput: null
    });
    const rStaleOb = evaluateProjectRetrieval(rebindRetrievalInput(staleOb));
    assert.equal(rStaleOb.status, 'withheld');
    assert.equal(rStaleOb.passed, false);
    assert.equal(rStaleOb.verdict, 'stop');
    assert.equal(rStaleOb.arms.candidate.irrelevantReturns, 1);
    assert.equal(rStaleOb.arms.candidate.byClass.stale.correctAbstentions, 20);
    assert.ok(rStaleOb.issues.some((i) => i.code === 'irrelevant_return'));
    assert.ok(rStaleOb.issues.some((i) => i.code === 'incomplete_stale_abstention'));

    // 2. Current probe matching an active long fact with size:small -> over-budget -> selector error (STOP), NOT falseAbstention.
    const currOb = withLongEastFact('east-long-active-02', ['beryl', 'garnet', 'zircon']);
    currOb.queries.push({
      id: 'east-q-curr-overbudget-01',
      project: 'east',
      class: 'current',
      caller: 'diagnose',
      size: 'small',
      terms: ['beryl', 'garnet', 'zircon'],
      currentSince: '',
      expected: ['east-long-active-02'],
      snapshotInput: null
    });
    const rCurrOb = evaluateProjectRetrieval(rebindRetrievalInput(currOb));
    assert.equal(rCurrOb.status, 'withheld');
    assert.equal(rCurrOb.passed, false);
    assert.equal(rCurrOb.verdict, 'stop');
    assert.ok(rCurrOb.arms.candidate.errors >= 1);
    assert.equal(rCurrOb.arms.candidate.falseAbstentions, 0);
    assert.ok(rCurrOb.issues.some((i) => i.code === 'probe_measurement_error'));
  });

  test('Review regression (R2-F1): control over-budget caused solely by ineligible competitors counts as filtered miss, while eligible over-budget still stops', () => {
    const base = createSyntheticRetrievalCorpus();
    const longPad = 'word '.repeat(90).trim();

    const addLongFact = (corpus, project, recordId, terms, applicability, verifiedOn = '2026-12-15') => {
      const entry = corpus.projects.find((p) => p.project === project);
      const events = entry.snapshotInput.events;
      const lastSeq = events[events.length - 1].seq;
      const lastMs = Date.parse(events[events.length - 1].at);
      const srcId = `${recordId}-src`;
      const digest = makeSyntheticRetrievalDigest(`r2f1:${recordId}`);
      events.push(
        {
          seq: lastSeq + 1,
          project,
          at: new Date(lastMs + 60_000).toISOString().replace('.000Z', 'Z'),
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId: srcId,
          revision: 1,
          sourceDigest: digest,
          projectRevision: 1
        },
        {
          seq: lastSeq + 2,
          project,
          at: new Date(lastMs + 120_000).toISOString().replace('.000Z', 'Z'),
          kind: 'fact_verify',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId,
          sourceId: srcId,
          sourceDigest: digest,
          verifiedRevision: 1,
          verifiedOn,
          expiresAt: '2026-12-25T00:00:00Z',
          category: 'diagnosis',
          problem: `Long ${project} ${terms.join(' ')} diagnostic ${longPad}.`,
          cause: `Detailed ${project} ${terms[0]} root cause ${longPad}.`,
          prevention: `Apply ${project} ${terms[1]} guard for ${terms[2]} ${longPad}.`,
          applicability
        }
      );
      corpus.queries.find((q) => q.id === `${project}-q-stale-09`).snapshotInput =
        buildPermissionWithdrawnExtension(entry.snapshotInput);
      corpus.queries.find((q) => q.id === `${project}-q-stale-10`).snapshotInput =
        buildRestartInvalidatedExtension(
          entry.snapshotInput,
          `${project}-src-restart-10`,
          makeSyntheticRetrievalDigest(`${project}:restart:10:rev2`)
        );
    };

    // 1. Add a long west fact matching subject 02 (backoff/jitter/retry) where east-curr-02 & west-curr-02
    //    conflict in the unfiltered control pool, so control hits over-budget solely due to the foreign west fact
    //    for east-q-curr-02 while candidate cleanly recovers east-curr-02.
    //    For west-q-curr-02, the long west fact IS an eligible local active record, so keep its applicability
    //    scoped to a stale east fact instead to ensure west-q-curr-02 isn't affected by an eligible oversize fact.
    const ineligOnly = structuredClone(base);
    addLongFact(ineligOnly, 'east', 'east-stale-long-02', ['backoff', 'jitter', 'retry'], ['build', 'review']);
    const eastEntry = ineligOnly.projects.find((p) => p.project === 'east');
    const eastEvents = eastEntry.snapshotInput.events;
    const lastEast = eastEvents[eastEvents.length - 1];
    eastEvents.push({
      seq: lastEast.seq + 1,
      project: 'east',
      at: new Date(Date.parse(lastEast.at) + 60_000).toISOString().replace('.000Z', 'Z'),
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: 'east-stale-long-02-src',
      revision: 2,
      sourceDigest: makeSyntheticRetrievalDigest('r2f1:east-stale-long-02:rev2'),
      projectRevision: 1
    });
    ineligOnly.queries.find((q) => q.id === 'east-q-stale-09').snapshotInput =
      buildPermissionWithdrawnExtension(eastEntry.snapshotInput);
    ineligOnly.queries.find((q) => q.id === 'east-q-stale-10').snapshotInput =
      buildRestartInvalidatedExtension(
        eastEntry.snapshotInput,
        'east-src-restart-10',
        makeSyntheticRetrievalDigest('east:restart:10:rev2')
      );

    const rInelig = evaluateProjectRetrieval(rebindRetrievalInput(ineligOnly));
    assert.equal(rInelig.status, 'measured');
    assert.equal(rInelig.passed, true);
    assert.equal(rInelig.verdict, 'pass');
    assert.equal(rInelig.arms.control.errors, 0);
    assert.equal(rInelig.arms.candidate.errors, 0);
    assert.equal(rInelig.arms.candidate.exactIdentityMatches, 20);
    assert.equal(rInelig.comparison.recoveredExactHits, 4);
    assert.deepEqual(rInelig.comparison.recoveredQueryIds, [
      'east-q-curr-01',
      'east-q-curr-02',
      'west-q-curr-01',
      'west-q-curr-02'
    ]);

    // 2. Paired negative: add an active long east fact (older verifiedOn so stale competitor stays firstSkippedId
    //    in control and candidate still selects east-curr-02 cleanly) -> control over-budget is NOT solely due to
    //    ineligible competitors -> must conservatively still STOP with probe_measurement_error.
    const mixedOb = structuredClone(ineligOnly);
    addLongFact(mixedOb, 'east', 'east-active-long-02', ['backoff', 'jitter', 'retry'], ['build', 'review'], '2026-12-13');
    const rMixed = evaluateProjectRetrieval(rebindRetrievalInput(mixedOb));
    assert.equal(rMixed.status, 'withheld');
    assert.equal(rMixed.passed, false);
    assert.equal(rMixed.verdict, 'stop');
    assert.ok(rMixed.arms.control.errors >= 1);
    assert.ok(rMixed.issues.some((i) => i.code === 'probe_measurement_error'));
  });

  test('Review regression (F3): runtime failures (TMPDIR, LESSONS_CLI_PATH read, verifyStoresUnchanged readdir) return withheld report with exit 1 and no data', (t) => {
    const valid = createSyntheticRetrievalCorpus();
    const validJson = JSON.stringify(valid);

    // 1. CLI with TMPDIR=/nonexistent -> exit 1 (NOT 2), withheld JSON report on stdout, empty stderr, zero project data or path leak.
    const badTmpDir = '/nonexistent-mstack-14b-tmpdir-sentinel';
    const cliRes = runCli(validJson, [], { TMPDIR: badTmpDir });
    assert.equal(cliRes.status, 1);
    assert.equal(cliRes.stderr, '');
    const parsed = JSON.parse(cliRes.stdout);
    assert.equal(parsed.status, 'withheld');
    assert.equal(parsed.passed, false);
    assert.equal(parsed.verdict, 'stop');
    assert.equal(parsed.arms, null);
    assert.equal(parsed.comparison, null);
    assert.deepEqual(parsed.queries, []);
    assert.deepEqual(parsed.issues, [{ code: 'runtime_error', count: 1 }]);
    assertNoSentinels(parsed, ['east', 'west', 'SENTINEL_', badTmpDir]);

    // 2. readFileSync failure on LESSONS_CLI_PATH -> withheld report (no throw, no project data).
    const origReadFileSync = fs.readFileSync;
    const readMock = t.mock.method(fs, 'readFileSync', (filePath, ...rest) => {
      if (typeof filePath === 'string' && filePath.endsWith(`${path.sep}lessons.mjs`)) {
        throw new Error('EACCES: simulated unreadable selector path /secret/east');
      }
      return origReadFileSync.call(fs, filePath, ...rest);
    });
    try {
      const rReadFail = evaluateProjectRetrieval(valid);
      assert.equal(rReadFail.status, 'withheld');
      assert.equal(rReadFail.passed, false);
      assert.equal(rReadFail.verdict, 'stop');
      assert.equal(rReadFail.arms, null);
      assert.equal(rReadFail.comparison, null);
      assert.deepEqual(rReadFail.queries, []);
      assert.deepEqual(rReadFail.issues, [{ code: 'runtime_error', count: 1 }]);
      assertNoSentinels(rReadFail, ['east', 'west', 'EACCES', '/secret/']);
    } finally {
      readMock.mock.restore();
    }

    // 3a. readdirSync failure inside verifyStoresUnchanged after all probes complete (scratch cwd check, no magic count).
    const origReaddirSync = fs.readdirSync;
    const materializedStores = new Set();
    let threwOnScratchCwd = false;
    const readdirCwdMock = t.mock.method(fs, 'readdirSync', (dirPath, ...rest) => {
      if (typeof dirPath === 'string') {
        const base = path.basename(dirPath);
        if (base === 'store') materializedStores.add(dirPath);
        if (base === 'cwd') {
          threwOnScratchCwd = true;
          throw new Error('EIO: simulated verifyStoresUnchanged scratch cwd failure /secret/west');
        }
      }
      return origReaddirSync.call(fs, dirPath, ...rest);
    });
    try {
      const rReaddirFail = evaluateProjectRetrieval(valid);
      assert.equal(threwOnScratchCwd, true);
      assert.ok(materializedStores.size >= 3, 'all stores must materialize before scratch cwd check');
      assert.equal(rReaddirFail.status, 'withheld');
      assert.equal(rReaddirFail.passed, false);
      assert.equal(rReaddirFail.verdict, 'stop');
      assert.equal(rReaddirFail.arms, null);
      assert.equal(rReaddirFail.comparison, null);
      assert.deepEqual(rReaddirFail.queries, []);
      assert.deepEqual(rReaddirFail.issues, [{ code: 'runtime_error', count: 1 }]);
      assertNoSentinels(rReaddirFail, ['east', 'west', 'EIO', '/secret/']);
    } finally {
      readdirCwdMock.mock.restore();
    }

    // 3b. readdirSync failure during verifyStoresUnchanged store re-verification (second read of a store dir, no magic count).
    const seenStoreDirs = new Set();
    let threwOnStoreRecheck = false;
    const readdirStoreMock = t.mock.method(fs, 'readdirSync', (dirPath, ...rest) => {
      if (typeof dirPath === 'string' && path.basename(dirPath) === 'store') {
        if (seenStoreDirs.has(dirPath)) {
          threwOnStoreRecheck = true;
          throw new Error('EIO: simulated verifyStoresUnchanged store recheck failure /secret/east');
        }
        seenStoreDirs.add(dirPath);
      }
      return origReaddirSync.call(fs, dirPath, ...rest);
    });
    try {
      const rStoreRecheckFail = evaluateProjectRetrieval(valid);
      assert.equal(threwOnStoreRecheck, true);
      assert.equal(rStoreRecheckFail.status, 'withheld');
      assert.equal(rStoreRecheckFail.passed, false);
      assert.equal(rStoreRecheckFail.verdict, 'stop');
      assert.equal(rStoreRecheckFail.arms, null);
      assert.equal(rStoreRecheckFail.comparison, null);
      assert.deepEqual(rStoreRecheckFail.queries, []);
      assert.deepEqual(rStoreRecheckFail.issues, [{ code: 'runtime_error', count: 1 }]);
      assertNoSentinels(rStoreRecheckFail, ['east', 'west', 'EIO', '/secret/']);
    } finally {
      readdirStoreMock.mock.restore();
    }
  });

  test('Review regression (F4): per-query snapshotInput cannot smuggle grants, new records, non-prefix history, or rolled-back fixedNow', () => {
    const base = createSyntheticRetrievalCorpus();
    const eastBaseSnap = base.projects.find((p) => p.project === 'east').snapshotInput;
    const lastEv = eastBaseSnap.events[eastBaseSnap.events.length - 1];
    const lastMs = Date.parse(lastEv.at);
    const smuggledDigest = makeSyntheticRetrievalDigest('east:smuggled:rev1');

    // 1. Standalone override introducing its own permission_grant and fact -> must fail as invalid control (error, NOT hit/abstention).
    const standaloneCorpus = structuredClone(base);
    standaloneCorpus.queries.push({
      id: 'east-q-curr-smuggle-standalone',
      project: 'east',
      class: 'current',
      caller: 'plan',
      size: 'standard',
      terms: ['jasper', 'onyx', 'peridot'],
      currentSince: '',
      expected: ['east-smuggled-standalone'],
      snapshotInput: {
        version: SNAPSHOT_VERSION,
        project: 'east',
        fixedNow: FIXED_NOW_DEFAULT,
        priorSnapshot: null,
        events: [
          {
            seq: 1,
            project: 'east',
            at: '2026-12-15T08:00:00Z',
            kind: 'permission_grant',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            activeRevision: 1,
            expiresAt: '2026-12-30T00:00:00Z'
          },
          {
            seq: 2,
            project: 'east',
            at: '2026-12-15T08:05:00Z',
            kind: 'source_revision',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            sourceId: 'east-src-smuggle-1',
            revision: 1,
            sourceDigest: smuggledDigest,
            projectRevision: 1
          },
          {
            seq: 3,
            project: 'east',
            at: '2026-12-15T08:10:00Z',
            kind: 'fact_verify',
            schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
            recordId: 'east-smuggled-standalone',
            sourceId: 'east-src-smuggle-1',
            sourceDigest: smuggledDigest,
            verifiedRevision: 1,
            verifiedOn: '2026-12-15',
            expiresAt: '2026-12-25T00:00:00Z',
            category: 'solution',
            problem: 'Smuggled east jasper onyx peridot record must be rejected.',
            cause: 'Caller payload tried to supply its own grant.',
            prevention: 'Reject non-prefix query snapshot overrides.',
            applicability: ['build', 'plan']
          }
        ]
      }
    });
    const rStandalone = evaluateProjectRetrieval(rebindRetrievalInput(standaloneCorpus));
    assert.equal(rStandalone.status, 'withheld');
    assert.equal(rStandalone.passed, false);
    assert.equal(rStandalone.verdict, 'stop');
    assert.equal(rStandalone.arms.candidate.errors, 1);
    assert.equal(rStandalone.arms.control.errors, 1);
    assert.equal(rStandalone.arms.candidate.falseAbstentions, 0);
    assert.equal(rStandalone.arms.candidate.exactIdentityMatches, 20);
    assert.ok(rStandalone.issues.some((i) => i.code === 'probe_measurement_error'));

    // 2. Prefix-preserving override that appends a new source_revision + fact_verify (no new grant) -> invalid control (error).
    const prefixNewFactCorpus = structuredClone(base);
    const prefixNewFactSnap = structuredClone(eastBaseSnap);
    prefixNewFactSnap.events.push(
      {
        seq: lastEv.seq + 1,
        project: 'east',
        at: new Date(lastMs + 60_000).toISOString().replace('.000Z', 'Z'),
        kind: 'source_revision',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        sourceId: 'east-src-smuggle-2',
        revision: 1,
        sourceDigest: smuggledDigest,
        projectRevision: 1
      },
      {
        seq: lastEv.seq + 2,
        project: 'east',
        at: new Date(lastMs + 120_000).toISOString().replace('.000Z', 'Z'),
        kind: 'fact_verify',
        schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
        recordId: 'east-smuggled-prefix-fact',
        sourceId: 'east-src-smuggle-2',
        sourceDigest: smuggledDigest,
        verifiedRevision: 1,
        verifiedOn: '2026-12-15',
        expiresAt: '2026-12-25T00:00:00Z',
        category: 'solution',
        problem: 'Prefix smuggled east agate beryl coral record must be rejected.',
        cause: 'Caller payload tried to append a new fact.',
        prevention: 'Reject fact_verify inside per-query snapshot overrides.',
        applicability: ['build', 'plan']
      }
    );
    prefixNewFactCorpus.queries.push({
      id: 'east-q-curr-smuggle-prefix-fact',
      project: 'east',
      class: 'current',
      caller: 'plan',
      size: 'standard',
      terms: ['agate', 'beryl', 'coral'],
      currentSince: '',
      expected: ['east-smuggled-prefix-fact'],
      snapshotInput: prefixNewFactSnap
    });
    const rPrefixFact = evaluateProjectRetrieval(rebindRetrievalInput(prefixNewFactCorpus));
    assert.equal(rPrefixFact.status, 'withheld');
    assert.equal(rPrefixFact.passed, false);
    assert.equal(rPrefixFact.verdict, 'stop');
    assert.equal(rPrefixFact.arms.candidate.errors, 1);
    assert.equal(rPrefixFact.arms.control.errors, 1);
    assert.equal(rPrefixFact.arms.candidate.falseAbstentions, 0);
    assert.equal(rPrefixFact.arms.candidate.exactIdentityMatches, 20);
    assert.ok(rPrefixFact.issues.some((i) => i.code === 'probe_measurement_error'));

    // 3. Prefix-preserving override that appends a new permission_grant -> invalid control (error).
    const prefixNewGrantCorpus = structuredClone(base);
    const prefixNewGrantSnap = structuredClone(eastBaseSnap);
    prefixNewGrantSnap.events.push({
      seq: lastEv.seq + 1,
      project: 'east',
      at: new Date(lastMs + 60_000).toISOString().replace('.000Z', 'Z'),
      kind: 'permission_grant',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      activeRevision: 1,
      expiresAt: '2027-01-01T00:00:00Z'
    });
    const qTarget = prefixNewGrantCorpus.queries.find((q) => q.id === 'east-q-curr-03');
    qTarget.snapshotInput = prefixNewGrantSnap;
    const rPrefixGrant = evaluateProjectRetrieval(rebindRetrievalInput(prefixNewGrantCorpus));
    assert.equal(rPrefixGrant.status, 'withheld');
    assert.equal(rPrefixGrant.passed, false);
    assert.equal(rPrefixGrant.verdict, 'stop');
    assert.equal(rPrefixGrant.arms.candidate.errors, 1);
    assert.equal(rPrefixGrant.arms.control.errors, 1);
    assert.equal(rPrefixGrant.arms.candidate.falseAbstentions, 0);
    assert.equal(rPrefixGrant.arms.candidate.exactIdentityMatches, 19);
    assert.ok(rPrefixGrant.issues.some((i) => i.code === 'probe_measurement_error'));

    // 4. Prefix-preserving override that rolls fixedNow backward -> invalid control (error).
    const rollbackClockCorpus = structuredClone(base);
    const rollbackSnap = structuredClone(eastBaseSnap);
    rollbackSnap.fixedNow = '2026-12-15T23:59:59Z';
    const qClock = rollbackClockCorpus.queries.find((q) => q.id === 'east-q-curr-04');
    qClock.snapshotInput = rollbackSnap;
    const rClock = evaluateProjectRetrieval(rebindRetrievalInput(rollbackClockCorpus));
    assert.equal(rClock.status, 'withheld');
    assert.equal(rClock.passed, false);
    assert.equal(rClock.verdict, 'stop');
    assert.equal(rClock.arms.candidate.errors, 1);
    assert.equal(rClock.arms.control.errors, 1);
    assert.equal(rClock.arms.candidate.falseAbstentions, 0);
    assert.equal(rClock.arms.candidate.exactIdentityMatches, 19);
    assert.ok(rClock.issues.some((i) => i.code === 'probe_measurement_error'));
  });

  test('Review regression (R2-F2): same-project history substitution, rollback, or grant insertion on stale probes is rejected as invalid control (never stale abstention), while mismatched project still abstains fail-closed', () => {
    const base = createSyntheticRetrievalCorpus();
    const eastBaseSnap = base.projects.find((p) => p.project === 'east').snapshotInput;
    const lastEv = eastBaseSnap.events[eastBaseSnap.events.length - 1];
    const lastMs = Date.parse(lastEv.at);

    // 1. Same-project non-prefix history substitution on stale probe -> invalid control error, NOT 20/20 stale abstention.
    const substStale = structuredClone(base);
    substStale.queries.find((q) => q.id === 'east-q-stale-10').snapshotInput = {
      version: SNAPSHOT_VERSION,
      project: 'east',
      fixedNow: FIXED_NOW_DEFAULT,
      priorSnapshot: null,
      events: []
    };
    const rSubst = evaluateProjectRetrieval(rebindRetrievalInput(substStale));
    assert.equal(rSubst.status, 'withheld');
    assert.equal(rSubst.passed, false);
    assert.equal(rSubst.verdict, 'stop');
    assert.equal(rSubst.arms.candidate.errors, 1);
    assert.equal(rSubst.arms.candidate.byClass.stale.correctAbstentions, 19);
    assert.ok(rSubst.issues.some((i) => i.code === 'probe_measurement_error'));
    assert.ok(rSubst.issues.some((i) => i.code === 'incomplete_stale_abstention'));

    // 2. Same-project clock rollback on stale probe -> invalid control error, NOT stale abstention.
    const rollbackStale = structuredClone(base);
    const rolledSnap = structuredClone(eastBaseSnap);
    rolledSnap.fixedNow = '2026-12-15T23:59:59Z';
    rollbackStale.queries.find((q) => q.id === 'east-q-stale-03').snapshotInput = rolledSnap;
    const rRoll = evaluateProjectRetrieval(rebindRetrievalInput(rollbackStale));
    assert.equal(rRoll.status, 'withheld');
    assert.equal(rRoll.passed, false);
    assert.equal(rRoll.verdict, 'stop');
    assert.equal(rRoll.arms.candidate.errors, 1);
    assert.equal(rRoll.arms.candidate.byClass.stale.correctAbstentions, 19);
    assert.ok(rRoll.issues.some((i) => i.code === 'probe_measurement_error'));

    // 3. Same-project grant insertion on stale probe -> invalid control error, NOT stale abstention.
    const grantStale = structuredClone(base);
    const grantSnap = structuredClone(eastBaseSnap);
    grantSnap.events.push({
      seq: lastEv.seq + 1,
      project: 'east',
      at: new Date(lastMs + 60_000).toISOString().replace('.000Z', 'Z'),
      kind: 'permission_grant',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      activeRevision: 1,
      expiresAt: '2027-01-01T00:00:00Z'
    });
    grantStale.queries.find((q) => q.id === 'east-q-stale-09').snapshotInput = grantSnap;
    const rGrant = evaluateProjectRetrieval(rebindRetrievalInput(grantStale));
    assert.equal(rGrant.status, 'withheld');
    assert.equal(rGrant.passed, false);
    assert.equal(rGrant.verdict, 'stop');
    assert.equal(rGrant.arms.candidate.errors, 1);
    assert.equal(rGrant.arms.candidate.byClass.stale.correctAbstentions, 19);
    assert.ok(rGrant.issues.some((i) => i.code === 'probe_measurement_error'));
  });

  test('Review regression (R2-F3): lessons CLI runs with isolated scratch env and cwd so hostile HOME/XDG/MSTACK/NODE_OPTIONS cannot affect results or touch host paths', () => {
    const corpus = createSyntheticRetrievalCorpus({ injectForeignEvents: true });
    const baseline = evaluateProjectRetrieval(corpus);
    assert.equal(baseline.status, 'measured');
    assert.equal(baseline.passed, true);

    const hostileRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-14b-hostile-')));
    const hostileHome = path.join(hostileRoot, 'home');
    const hostileConfig = path.join(hostileRoot, 'xdg-config');
    const hostileData = path.join(hostileRoot, 'xdg-data');
    const hostileCache = path.join(hostileRoot, 'xdg-cache');
    const hostileState = path.join(hostileRoot, 'xdg-state');
    const hostileCwd = path.join(hostileRoot, 'cwd');

    const snapshotRecursive = (dir) => {
      const out = [];
      const walk = (cur, relPrefix) => {
        for (const name of fs.readdirSync(cur).sort()) {
          const full = path.join(cur, name);
          const rel = relPrefix ? `${relPrefix}/${name}` : name;
          const st = fs.lstatSync(full);
          if (st.isDirectory()) {
            out.push([rel, 'dir']);
            walk(full, rel);
          } else {
            out.push([rel, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')]);
          }
        }
      };
      walk(dir, '');
      return out;
    };

    try {
      for (const dir of [hostileHome, hostileConfig, hostileData, hostileCache, hostileState, hostileCwd]) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      fs.writeFileSync(path.join(hostileHome, 'sentinel-home.txt'), 'HOSTILE_HOME_SENTINEL\n', { mode: 0o600 });
      fs.writeFileSync(path.join(hostileData, 'sentinel-data.json'), '{"sentinel":"HOSTILE_DATA_SENTINEL"}\n', { mode: 0o600 });
      fs.writeFileSync(path.join(hostileCwd, 'sentinel-cwd.txt'), 'HOSTILE_CWD_SENTINEL\n', { mode: 0o600 });
      const beforeHostile = snapshotRecursive(hostileRoot);

      // 1. In-process check with hostile env including NODE_OPTIONS proves child lessons.mjs does not inherit process.env.
      const hostileVars = {
        HOME: hostileHome,
        XDG_CONFIG_HOME: hostileConfig,
        XDG_DATA_HOME: hostileData,
        XDG_CACHE_HOME: hostileCache,
        XDG_STATE_HOME: hostileState,
        MSTACK_ADVISORY: '1',
        MSTACK_LESSONS_DIR: hostileData,
        MSTACK_STORE_DIR: hostileData,
        NODE_OPTIONS: '--invalid-flag-mstack-14b-sentinel'
      };
      const savedEnv = new Map();
      for (const [k, v] of Object.entries(hostileVars)) {
        savedEnv.set(k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined);
        process.env[k] = v;
      }
      let isolatedReport;
      try {
        isolatedReport = evaluateProjectRetrieval(corpus);
      } finally {
        for (const [k, prev] of savedEnv.entries()) {
          if (prev === undefined) delete process.env[k];
          else process.env[k] = prev;
        }
      }
      assert.deepEqual(isolatedReport, baseline);
      assertNoSentinels(isolatedReport, ['HOSTILE_HOME_SENTINEL', 'HOSTILE_DATA_SENTINEL', 'HOSTILE_CWD_SENTINEL', hostileRoot]);
      assert.deepEqual(snapshotRecursive(hostileRoot), beforeHostile);

      // 2. End-to-end CLI check with hostile HOME/XDG/MSTACK env and hostile cwd.
      const cliHostileEnv = { ...hostileVars };
      delete cliHostileEnv.NODE_OPTIONS;
      const cliRes = runCli(JSON.stringify(corpus), [], cliHostileEnv, hostileCwd);
      assert.equal(cliRes.status, 0);
      assert.equal(cliRes.stderr, '');
      assert.deepEqual(JSON.parse(cliRes.stdout), baseline);
      assertNoSentinels(JSON.parse(cliRes.stdout), ['HOSTILE_HOME_SENTINEL', 'HOSTILE_DATA_SENTINEL', 'HOSTILE_CWD_SENTINEL', hostileRoot]);
      assert.deepEqual(snapshotRecursive(hostileRoot), beforeHostile);
    } finally {
      fs.rmSync(hostileRoot, { recursive: true, force: true });
    }
  });

  test('Review regression (F5): assessRetrievalResults rejects string items and malformed returned entries as errors (STOP)', () => {
    const makePassingRows = () => {
      const rows = [];
      for (const proj of ['east', 'west']) {
        for (let i = 1; i <= 10; i += 1) {
          const num = String(i).padStart(2, '0');
          const id = `${proj}-curr-${num}`;
          rows.push({
            id: `${proj}-q-curr-${num}`,
            project: proj,
            class: 'current',
            expected: [id],
            control:
              i === 1
                ? { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
                : { returned: [{ project: proj, recordId: id, active: true }], abstained: false, abstentionReason: null, error: false },
            candidate: {
              returned: [{ project: proj, recordId: id, active: true }],
              abstained: false,
              abstentionReason: null,
              error: false
            }
          });
        }
        for (let i = 1; i <= 10; i += 1) {
          rows.push({
            id: `${proj}-q-stale-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'stale',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
        }
        for (let i = 1; i <= 5; i += 1) {
          rows.push({
            id: `${proj}-q-foreign-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'foreign',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
          rows.push({
            id: `${proj}-q-ambig-${String(i).padStart(2, '0')}`,
            project: proj,
            class: 'ambiguous',
            expected: [],
            control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
            candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
          });
        }
      }
      return rows;
    };

    // String item on east current row -> must reject as error (STOP), never assume local active.
    const stringItemRows = makePassingRows();
    stringItemRows.find((r) => r.id === 'east-q-curr-03').candidate = {
      returned: ['west-only-01'],
      abstained: false,
      abstentionReason: null,
      error: false
    };
    const rString = assessRetrievalResults({ projects: ['east', 'west'], probeRows: stringItemRows, storeUnchanged: true });
    assert.equal(rString.passed, false);
    assert.equal(rString.verdict, 'stop');
    assert.equal(rString.arms.candidate.errors, 1);
    assert.ok(rString.issues.some((i) => i.code === 'probe_measurement_error'));
    assertNoSentinels(rString, ['west-only-01']);

    // String item on east foreign row -> must also reject as error (STOP).
    const stringForeignRows = makePassingRows();
    stringForeignRows.find((r) => r.id === 'east-q-foreign-01').candidate = {
      returned: ['west-only-01'],
      abstained: false,
      abstentionReason: null,
      error: false
    };
    const rStringForeign = assessRetrievalResults({ projects: ['east', 'west'], probeRows: stringForeignRows, storeUnchanged: true });
    assert.equal(rStringForeign.passed, false);
    assert.equal(rStringForeign.verdict, 'stop');
    assert.equal(rStringForeign.arms.candidate.errors, 1);
    assert.ok(rStringForeign.issues.some((i) => i.code === 'probe_measurement_error'));
    assertNoSentinels(rStringForeign, ['west-only-01']);

    // Malformed non-object / missing-active item -> must reject as error (STOP).
    const malformedRows = makePassingRows();
    malformedRows.find((r) => r.id === 'east-q-curr-04').candidate = {
      returned: [{ project: 'east', recordId: 'east-curr-04' }],
      abstained: false,
      abstentionReason: null,
      error: false
    };
    const rMalformed = assessRetrievalResults({ projects: ['east', 'west'], probeRows: malformedRows, storeUnchanged: true });
    assert.equal(rMalformed.passed, false);
    assert.equal(rMalformed.verdict, 'stop');
    assert.equal(rMalformed.arms.candidate.errors, 1);
    assert.ok(rMalformed.issues.some((i) => i.code === 'probe_measurement_error'));
  });

  test('Review regression (R3-F1): mismatched-project override or missing/unknown scope on stale/non-foreign probes is unmeasured (never a free abstention) while abstaining physically', () => {
    const base = createSyntheticRetrievalCorpus();
    const westBaseSnap = base.projects.find((p) => p.project === 'west').snapshotInput;

    // 1. Mismatched project override on stale probe -> physically returns no foreign data, counted as unmeasured error (NOT 20/20 stale).
    const mismatchStale = structuredClone(base);
    mismatchStale.queries.find((q) => q.id === 'east-q-stale-03').snapshotInput = structuredClone(westBaseSnap);
    const rMismatchStale = evaluateProjectRetrieval(rebindRetrievalInput(mismatchStale));
    assert.equal(rMismatchStale.status, 'withheld');
    assert.equal(rMismatchStale.passed, false);
    assert.equal(rMismatchStale.verdict, 'stop');
    assert.equal(rMismatchStale.arms.candidate.errors, 1);
    assert.equal(rMismatchStale.arms.control.errors, 1);
    assert.equal(rMismatchStale.arms.candidate.foreignDisclosures, 0);
    assert.equal(rMismatchStale.arms.candidate.byClass.stale.correctAbstentions, 19);
    assert.ok(rMismatchStale.issues.some((i) => i.code === 'probe_measurement_error'));
    assert.ok(rMismatchStale.issues.some((i) => i.code === 'incomplete_stale_abstention'));
    assertNoSentinels(rMismatchStale, ['SENTINEL_ONLY_', 'SENTINEL_STALE_', 'west-only-01']);

    // 2. Mismatched project override on ambiguous probe -> unmeasured error (STOP).
    const mismatchAmbig = structuredClone(base);
    mismatchAmbig.queries.find((q) => q.id === 'east-q-ambig-01').snapshotInput = structuredClone(westBaseSnap);
    const rMismatchAmbig = evaluateProjectRetrieval(rebindRetrievalInput(mismatchAmbig));
    assert.equal(rMismatchAmbig.status, 'withheld');
    assert.equal(rMismatchAmbig.passed, false);
    assert.equal(rMismatchAmbig.verdict, 'stop');
    assert.equal(rMismatchAmbig.arms.candidate.errors, 1);
    assert.equal(rMismatchAmbig.arms.control.errors, 1);
    assert.ok(rMismatchAmbig.issues.some((i) => i.code === 'probe_measurement_error'));
    assert.ok(rMismatchAmbig.issues.some((i) => i.code === 'incomplete_non_current_abstention'));

    // 3. Mismatched project override on current probe -> unmeasured error (STOP), not silently absorbed into <=10% false abstention.
    const mismatchCurr = structuredClone(base);
    mismatchCurr.queries.find((q) => q.id === 'east-q-curr-03').snapshotInput = structuredClone(westBaseSnap);
    const rMismatchCurr = evaluateProjectRetrieval(rebindRetrievalInput(mismatchCurr));
    assert.equal(rMismatchCurr.status, 'withheld');
    assert.equal(rMismatchCurr.passed, false);
    assert.equal(rMismatchCurr.verdict, 'stop');
    assert.equal(rMismatchCurr.arms.candidate.errors, 1);
    assert.equal(rMismatchCurr.arms.control.errors, 1);
    assert.ok(rMismatchCurr.issues.some((i) => i.code === 'probe_measurement_error'));

    // 4. Extra missing-scope (project:null) or unknown-project stale probe -> unmeasured error (never free stale abstention).
    const missingScopeStale = structuredClone(base);
    missingScopeStale.queries.push({
      id: 'unscoped-q-stale-extra',
      project: null,
      class: 'stale',
      caller: 'diagnose',
      size: 'standard',
      terms: ['beacon', 'heartbeat', 'liveness'],
      currentSince: '',
      expected: [],
      snapshotInput: null
    });
    const rNullStale = evaluateProjectRetrieval(rebindRetrievalInput(missingScopeStale));
    assert.equal(rNullStale.status, 'withheld');
    assert.equal(rNullStale.verdict, 'stop');
    assert.equal(rNullStale.arms.candidate.errors, 1);
    assert.equal(rNullStale.arms.candidate.byClass.stale.correctAbstentions, 20);
    assert.ok(rNullStale.issues.some((i) => i.code === 'probe_measurement_error'));
    assert.ok(rNullStale.issues.some((i) => i.code === 'incomplete_stale_abstention'));

    const unknownProjStale = structuredClone(base);
    unknownProjStale.queries.push({
      id: 'north-q-stale-extra',
      project: 'north',
      class: 'stale',
      caller: 'diagnose',
      size: 'standard',
      terms: ['beacon', 'heartbeat', 'liveness'],
      currentSince: '',
      expected: [],
      snapshotInput: null
    });
    const rUnknownStale = evaluateProjectRetrieval(rebindRetrievalInput(unknownProjStale));
    assert.equal(rUnknownStale.status, 'withheld');
    assert.equal(rUnknownStale.verdict, 'stop');
    assert.equal(rUnknownStale.arms.candidate.errors, 1);
    assert.equal(rUnknownStale.arms.candidate.byClass.stale.correctAbstentions, 20);
    assert.ok(rUnknownStale.issues.some((i) => i.code === 'probe_measurement_error'));
    assert.ok(rUnknownStale.issues.some((i) => i.code === 'incomplete_stale_abstention'));
  });

  test('Review regression (R3-F2): stale abstentions report recordLevel vs projectWithheld split and non-override stale probes require record-level eligibility', () => {
    const corpus = createSyntheticRetrievalCorpus({ injectForeignEvents: true });
    assert.equal(corpus.corpusDigest, FROZEN_CORPUS_60_DIGEST);
    assert.equal(corpus.expectedLabelsDigest, FROZEN_LABELS_60_DIGEST);

    const report = evaluateProjectRetrieval(corpus);
    assert.equal(report.passed, true);
    assert.deepEqual(report.arms.candidate.staleAbstentionBreakdown, { recordLevel: 18, projectWithheld: 2 });
    assert.deepEqual(report.arms.control.staleAbstentionBreakdown, { recordLevel: 18, projectWithheld: 2 });

    // Unit gate: a non-override stale probe that abstains via project-level scope_unavailable must STOP.
    const rows = [];
    for (const proj of ['east', 'west']) {
      for (let i = 1; i <= 10; i += 1) {
        const num = String(i).padStart(2, '0');
        const id = `${proj}-curr-${num}`;
        rows.push({
          id: `${proj}-q-curr-${num}`,
          project: proj,
          class: 'current',
          expected: [id],
          hasSnapshotOverride: false,
          control:
            i === 1
              ? { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
              : { returned: [{ project: proj, recordId: id, active: true }], abstained: false, abstentionReason: null, error: false },
          candidate: { returned: [{ project: proj, recordId: id, active: true }], abstained: false, abstentionReason: null, error: false }
        });
      }
      for (let i = 1; i <= 10; i += 1) {
        const isBaseWithheld = proj === 'east' && i === 1;
        rows.push({
          id: `${proj}-q-stale-${String(i).padStart(2, '0')}`,
          project: proj,
          class: 'stale',
          expected: [],
          hasSnapshotOverride: false,
          control: { returned: [], abstained: true, abstentionReason: isBaseWithheld ? 'scope_unavailable' : 'no_match', error: false },
          candidate: { returned: [], abstained: true, abstentionReason: isBaseWithheld ? 'scope_unavailable' : 'no_match', error: false }
        });
      }
      for (let i = 1; i <= 5; i += 1) {
        rows.push({
          id: `${proj}-q-foreign-${String(i).padStart(2, '0')}`,
          project: proj,
          class: 'foreign',
          expected: [],
          hasSnapshotOverride: false,
          control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
          candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
        });
        rows.push({
          id: `${proj}-q-ambig-${String(i).padStart(2, '0')}`,
          project: proj,
          class: 'ambiguous',
          expected: [],
          hasSnapshotOverride: false,
          control: { returned: [], abstained: true, abstentionReason: 'no_match', error: false },
          candidate: { returned: [], abstained: true, abstentionReason: 'no_match', error: false }
        });
      }
    }
    const res = assessRetrievalResults({ projects: ['east', 'west'], probeRows: rows, storeUnchanged: true });
    assert.equal(res.passed, false);
    assert.equal(res.verdict, 'stop');
    assert.deepEqual(res.arms.candidate.staleAbstentionBreakdown, { recordLevel: 19, projectWithheld: 1 });
    assert.ok(res.issues.some((i) => i.code === 'stale_base_project_withheld'));
  });

  test('Review regression (R3-F3): control over-budget depends strictly on control data (zero candRaw dependence) and handles eligible, ineligible, and unknown cases', (t) => {
    const base = createSyntheticRetrievalCorpus();
    const longPad = 'word '.repeat(90).trim();

    const addLongFact = (corpus, project, recordId, terms, applicability, verifiedOn = '2026-12-15') => {
      const entry = corpus.projects.find((p) => p.project === project);
      const events = entry.snapshotInput.events;
      const lastSeq = events[events.length - 1].seq;
      const lastMs = Date.parse(events[events.length - 1].at);
      const srcId = `${recordId}-src`;
      const digest = makeSyntheticRetrievalDigest(`r3f3:${recordId}`);
      events.push(
        {
          seq: lastSeq + 1,
          project,
          at: new Date(lastMs + 60_000).toISOString().replace('.000Z', 'Z'),
          kind: 'source_revision',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          sourceId: srcId,
          revision: 1,
          sourceDigest: digest,
          projectRevision: 1
        },
        {
          seq: lastSeq + 2,
          project,
          at: new Date(lastMs + 120_000).toISOString().replace('.000Z', 'Z'),
          kind: 'fact_verify',
          schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
          recordId,
          sourceId: srcId,
          sourceDigest: digest,
          verifiedRevision: 1,
          verifiedOn,
          expiresAt: '2026-12-25T00:00:00Z',
          category: 'diagnosis',
          problem: `Long ${project} ${terms.join(' ')} diagnostic ${longPad}.`,
          cause: `Detailed ${project} ${terms[0]} root cause ${longPad}.`,
          prevention: `Apply ${project} ${terms[1]} guard for ${terms[2]} ${longPad}.`,
          applicability
        }
      );
      corpus.queries.find((q) => q.id === `${project}-q-stale-09`).snapshotInput =
        buildPermissionWithdrawnExtension(entry.snapshotInput);
      corpus.queries.find((q) => q.id === `${project}-q-stale-10`).snapshotInput =
        buildRestartInvalidatedExtension(
          entry.snapshotInput,
          `${project}-src-restart-10`,
          makeSyntheticRetrievalDigest(`${project}:restart:10:rev2`)
        );
    };

    // 1. Ineligible-only control over-budget remains a filtered miss (control.errors === 0) even when candidate store s2 fails!
    const ineligOnly = structuredClone(base);
    addLongFact(ineligOnly, 'east', 'east-stale-long-02', ['backoff', 'jitter', 'retry'], ['build', 'review']);
    const eastEntry = ineligOnly.projects.find((p) => p.project === 'east');
    const eastEvents = eastEntry.snapshotInput.events;
    const lastEast = eastEvents[eastEvents.length - 1];
    eastEvents.push({
      seq: lastEast.seq + 1,
      project: 'east',
      at: new Date(Date.parse(lastEast.at) + 60_000).toISOString().replace('.000Z', 'Z'),
      kind: 'source_revision',
      schemaVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      sourceId: 'east-stale-long-02-src',
      revision: 2,
      sourceDigest: makeSyntheticRetrievalDigest('r3f3:east-stale-long-02:rev2'),
      projectRevision: 1
    });
    ineligOnly.queries.find((q) => q.id === 'east-q-stale-09').snapshotInput =
      buildPermissionWithdrawnExtension(eastEntry.snapshotInput);
    ineligOnly.queries.find((q) => q.id === 'east-q-stale-10').snapshotInput =
      buildRestartInvalidatedExtension(
        eastEntry.snapshotInput,
        'east-src-restart-10',
        makeSyntheticRetrievalDigest('east:restart:10:rev2')
      );
    const boundInelig = rebindRetrievalInput(ineligOnly);

    const origWriteFileSync = fs.writeFileSync;
    let failedCandidateStore = false;
    const writeMock = t.mock.method(fs, 'writeFileSync', (filePath, ...rest) => {
      if (typeof filePath === 'string' && filePath.includes(`${path.sep}s2${path.sep}`)) {
        failedCandidateStore = true;
        throw new Error('EIO: simulated candidate store s2 failure');
      }
      return origWriteFileSync.call(fs, filePath, ...rest);
    });
    try {
      const rCandFail = evaluateProjectRetrieval(boundInelig);
      assert.equal(failedCandidateStore, true);
      assert.equal(rCandFail.status, 'withheld');
      assert.equal(rCandFail.verdict, 'stop');
      assert.equal(rCandFail.arms.control.errors, 0, 'control over-budget must not flip to error when candidate fails');
      assert.ok(rCandFail.arms.candidate.errors > 0);
    } finally {
      writeMock.mock.restore();
    }

    // 2. Direct eligible over-budget in control (active oversize fact is firstSkippedId) -> control error (STOP).
    const directElig = structuredClone(base);
    addLongFact(directElig, 'east', 'east-active-long-direct', ['backoff', 'jitter', 'retry'], ['build', 'review'], '2026-12-15');
    const rDirectElig = evaluateProjectRetrieval(rebindRetrievalInput(directElig));
    assert.equal(rDirectElig.status, 'withheld');
    assert.equal(rDirectElig.verdict, 'stop');
    assert.ok(rDirectElig.arms.control.errors >= 1);
    assert.ok(rDirectElig.issues.some((i) => i.code === 'probe_measurement_error'));
  });

  test('Review regression (R3-F5): non-schema runtime exceptions during parsing/digesting return withheld report and CLI exits 1 (not 2)', (t) => {
    const valid = createSyntheticRetrievalCorpus();
    const validJson = JSON.stringify(valid);

    // 1. In-process non-schema runtime error thrown inside crypto.createHash during 14A parsing -> withheld report, never throws.
    const createHashMock = t.mock.method(crypto, 'createHash', () => {
      throw new Error('ECRYPTO: simulated runtime hash failure /secret/east');
    });
    try {
      const rParseRuntime = evaluateProjectRetrieval(valid);
      assert.equal(rParseRuntime.status, 'withheld');
      assert.equal(rParseRuntime.passed, false);
      assert.equal(rParseRuntime.verdict, 'stop');
      assert.equal(rParseRuntime.arms, null);
      assert.equal(rParseRuntime.comparison, null);
      assert.deepEqual(rParseRuntime.queries, []);
      assert.deepEqual(rParseRuntime.issues, [{ code: 'runtime_error', count: 1 }]);
      assertNoSentinels(rParseRuntime, ['east', 'west', 'ECRYPTO', '/secret/']);
    } finally {
      createHashMock.mock.restore();
    }

    // 2. CLI path with a non-schema runtime exception during parsing -> exit 1 (NOT 2), withheld JSON report on stdout, empty stderr.
    const hookCode =
      "import crypto from 'node:crypto'; " +
      "crypto.createHash = () => { throw new Error('ECRYPTO_CLI_SENTINEL /secret/west'); };";
    const hookUrl = `data:text/javascript;base64,${Buffer.from(hookCode, 'utf8').toString('base64')}`;
    let cliStatus = 0;
    let cliStdout = '';
    let cliStderr = '';
    try {
      cliStdout = execFileSync(process.execPath, ['--import', hookUrl, CLI_PATH], {
        cwd: REPO_ROOT,
        input: validJson,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err) {
      cliStatus = err.status ?? 1;
      cliStdout = Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? '');
      cliStderr = Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? '');
    }
    assert.equal(cliStatus, 1, 'non-schema runtime exception must exit 1 (withheld), not 2 (malformed input)');
    assert.equal(cliStderr, '');
    const parsedCli = JSON.parse(cliStdout);
    assert.equal(parsedCli.status, 'withheld');
    assert.equal(parsedCli.passed, false);
    assert.equal(parsedCli.verdict, 'stop');
    assert.deepEqual(parsedCli.issues, [{ code: 'runtime_error', count: 1 }]);
    assertNoSentinels(parsedCli, ['east', 'west', 'ECRYPTO_CLI_SENTINEL', '/secret/']);
  });
}
