import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as replayModule from '../quality/replay.mjs';

const {
  HISTORICAL_REGRESSIONS,
  classifyReplayPair,
  probeLessonSubjectMatching,
  probeTimingBasisLabel,
  runHistoricalReplay,
} = replayModule;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const REPLAY_CLI = path.join(REPO_ROOT, 'scripts/quality/replay.mjs');

const BENCHMARK_SKILL_REL = 'plugins/mstack-benchmark/skills/mstack-benchmark';
const BENCHMARK_SCRIPTS_REL = `${BENCHMARK_SKILL_REL}/scripts`;
const LEARN_SKILL_REL = 'plugins/mstack-learn/skills/mstack-learn';
const LEARN_CLI_REL = `${LEARN_SKILL_REL}/scripts/lessons.mjs`;

const EXPECTED_REVISIONS = {
  'timing-basis-label': {
    skillSubtree: BENCHMARK_SKILL_REL,
    original: '43324a1e8f9b8e2b4c5fc346d96377e409ef98cd',
    originalDigest: 'a71ee627e6e5f912c215791d2e3933895b8935f718dff8145acc7979c7c4378b',
    repaired: '8b7f19b05cf2490a42d1bf3c326cd3b7b3efe181',
    repairedDigest: '2e24acafa782f7fa132706ddcc3b48ba5394b19a9c46d8df9d213b84c006c969',
  },
  'lesson-subject-matching': {
    skillSubtree: LEARN_SKILL_REL,
    original: '1783b5da78a8486eb9fd9e709289685e5482a73e',
    originalDigest: 'baf73f772ee15ac26387da9c81aeb2427c461431b9f36a2ac3c7970c69452771',
    repaired: '4eab084f208e8a6ee3a7ab8a2f95436968b80b05',
    repairedDigest: '43e760f69d3019982fd72088ee483d2455ac11591be177a87286e9fd470b5597',
  },
};

const SYNTHETIC_CASE_PACK_SRC = `import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadCase(casesRoot, caseId) {
  const refRaw = fs.readFileSync(path.join(casesRoot, caseId, 'reference.json'), 'utf8');
  const reference = JSON.parse(refRaw);
  const digest = crypto.createHash('sha256').update(caseId + ':' + refRaw).digest('hex');
  return { caseId, digest, reference };
}
`;

const SYNTHETIC_SCHEDULE_SRC = `export const WORKSPACE_DISCLOSURE = 'Synthetic isolated fixture workspace.';

export function freeze(req, loadedCases) {
  const reps = req.preset === 'Standard' ? 3 : 1;
  const attempts = [];
  for (const cfg of req.configurations) {
    for (const c of loadedCases) {
      for (let rep = 1; rep <= reps; rep += 1) {
        attempts.push({
          key: cfg.id + ':' + c.caseId + ':r' + rep,
          caseId: c.caseId,
          caseDigest: c.digest,
          configurationId: cfg.id,
          unionMs: 0,
          spanMs: 0,
        });
      }
    }
  }
  return { configurations: req.configurations, attempts };
}
`;

const SYNTHETIC_ATTEMPTS_SRC = `export function claim(run) {
  return run;
}
`;

const SYNTHETIC_SUBMIT_SRC = `function intervalUnionMs(reviewers) {
  const spans = reviewers
    .map((r) => [Date.parse(r.startUtc), Date.parse(r.endUtc)])
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curStart, curEnd] = spans[0];
  for (let i = 1; i < spans.length; i += 1) {
    const [s, e] = spans[i];
    if (s <= curEnd) {
      curEnd = Math.max(curEnd, e);
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  return total + (curEnd - curStart);
}

function intervalSpanMs(reviewers) {
  const starts = reviewers.map((r) => Date.parse(r.startUtc));
  const ends = reviewers.map((r) => Date.parse(r.endUtc));
  return Math.max(...ends) - Math.min(...starts);
}

export function finish(run, key, _caseObj, payload) {
  const reviewers = payload.measurements.reviewers;
  const unionMs = intervalUnionMs(reviewers);
  const spanMs = intervalSpanMs(reviewers);
  return {
    ...run,
    attempts: run.attempts.map((att) => (att.key === key ? { ...att, unionMs, spanMs } : att)),
  };
}
`;

function buildSyntheticCompareSrc({ elapsedBasis, useSpanNumbers = false }) {
  const field = useSpanNumbers ? 'spanMs' : 'unionMs';
  return `export function compare(run) {
  const [cfgA, cfgB] = run.configurations;
  const sum = (cfgId, key) =>
    run.attempts.filter((a) => a.configurationId === cfgId).reduce((acc, a) => acc + a[key], 0);
  const unionA = sum(cfgA.id, 'unionMs');
  const unionB = sum(cfgB.id, 'unionMs');
  const elapsedA = sum(cfgA.id, ${JSON.stringify(field)});
  const elapsedB = sum(cfgB.id, ${JSON.stringify(field)});
  return {
    schemaVersion: 2,
    verdict: 'eligible',
    metrics: {
      elapsedMs: {
        basis: ${JSON.stringify(elapsedBasis)},
        absolute: { a: elapsedA, b: elapsedB },
        unavailableReason: null,
      },
      gateElapsedMs: {
        basis: 'attempt_reviewer_interval_union_sum',
        absolute: { a: unionA, b: unionB },
      },
    },
  };
}
`;
}

function buildSyntheticLessonsSrc(mode) {
  return `import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MODE = ${JSON.stringify(mode)};
const [cmd, storeDir, scope, key, _projectRoot, _prevDigest, expectedDigest] = process.argv.slice(2);
const storePath = path.join(storeDir, scope + '-' + key + '.json');
const raw = fs.readFileSync(storePath, 'utf8');

if (cmd === 'retrieval-on') {
  const actualDigest = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  if (actualDigest !== expectedDigest) {
    process.stderr.write('store digest mismatch\\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ status: 'ok' }) + '\\n');
  process.exit(0);
}

if (cmd === 'retrieve') {
  const req = JSON.parse(fs.readFileSync(0, 'utf8'));
  const doc = JSON.parse(raw);
  const tokenize = (text) => new Set(String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const queryTerms = Array.isArray(req.terms) ? req.terms.map((t) => String(t).toLowerCase()) : [];
  const matched = [];
  for (const lesson of doc.lessons ?? []) {
    if (MODE === 'always-no-match') continue;
    const problemTokens = tokenize(lesson.problem ?? '');
    const allTokens = tokenize([lesson.problem, lesson.cause, lesson.prevention].filter(Boolean).join(' '));
    const problemHits = queryTerms.filter((t) => problemTokens.has(t)).length;
    const totalHits = queryTerms.filter((t) => allTokens.has(t)).length;
    if (MODE === 'repaired' && problemHits < 1) continue;
    if (totalHits < 1) continue;
    matched.push({ id: lesson.id });
  }
  process.stdout.write(
    JSON.stringify({
      status: 'ok',
      reason: matched.length > 0 ? 'selected' : 'no-match',
      overBudgetId: null,
      lessons: matched,
    }) + '\\n',
  );
  process.exit(0);
}

process.stderr.write('unknown command: ' + String(cmd) + '\\n');
process.exit(2);
`;
}

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function hashDirectory(rootDir) {
  const entries = [];
  function walk(dir, relBase) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        entries.push(`${rel}:${digest}`);
      }
    }
  }
  walk(rootDir, '');
  return crypto.createHash('sha256').update(entries.join('\n')).digest('hex');
}

function assertNoAbsolutePathsInReport(payload, forbiddenPaths = []) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  assert.equal(serialized.includes('"treeDir"'), false, 'Report must not include treeDir field');
  assert.equal(serialized.includes(REPO_ROOT), false, 'Report must not contain repository absolute path');
  assert.equal(serialized.includes(os.tmpdir()), false, 'Report must not contain tmpdir absolute path');
  assert.equal(serialized.includes('file:///'), false, 'Report must not contain file:// URLs');
  for (const forbidden of forbiddenPaths) {
    if (forbidden) {
      assert.equal(serialized.includes(forbidden), false, `Report must not contain absolute path ${forbidden}`);
    }
  }
}

function createSyntheticBenchmarkTree(root, name, compareSrc, mutateFn) {
  const treeDir = path.join(root, name);
  const dstSkill = path.join(treeDir, BENCHMARK_SKILL_REL);
  const dstScripts = path.join(treeDir, BENCHMARK_SCRIPTS_REL);
  fs.mkdirSync(dstScripts, { recursive: true });
  fs.writeFileSync(path.join(dstSkill, 'SKILL.md'), '# Synthetic mstack-benchmark fixture\n', 'utf8');
  fs.writeFileSync(path.join(dstScripts, 'case-pack.mjs'), SYNTHETIC_CASE_PACK_SRC, 'utf8');
  fs.writeFileSync(path.join(dstScripts, 'schedule.mjs'), SYNTHETIC_SCHEDULE_SRC, 'utf8');
  fs.writeFileSync(path.join(dstScripts, 'attempts.mjs'), SYNTHETIC_ATTEMPTS_SRC, 'utf8');
  fs.writeFileSync(path.join(dstScripts, 'submit.mjs'), SYNTHETIC_SUBMIT_SRC, 'utf8');
  fs.writeFileSync(path.join(dstScripts, 'compare.mjs'), compareSrc, 'utf8');
  if (mutateFn) {
    mutateFn(dstScripts, dstSkill);
  }
  return treeDir;
}

function createSyntheticLearnTree(root, name, cliSrc, mutateFn) {
  const treeDir = path.join(root, name);
  const dstSkill = path.join(treeDir, LEARN_SKILL_REL);
  const dstCli = path.join(treeDir, LEARN_CLI_REL);
  fs.mkdirSync(path.dirname(dstCli), { recursive: true });
  fs.writeFileSync(path.join(dstSkill, 'SKILL.md'), '# Synthetic mstack-learn fixture\n', 'utf8');
  fs.writeFileSync(dstCli, cliSrc, 'utf8');
  if (mutateFn) {
    mutateFn(dstCli, dstSkill);
  }
  return treeDir;
}

function makeTimingRepairedTree(root, name = 'timing-repaired', mutateFn) {
  return createSyntheticBenchmarkTree(
    root,
    name,
    buildSyntheticCompareSrc({ elapsedBasis: 'attempt_reviewer_interval_union_sum' }),
    mutateFn,
  );
}

function makeTimingMislabeledBasisTree(root, name = 'timing-original') {
  return createSyntheticBenchmarkTree(
    root,
    name,
    buildSyntheticCompareSrc({ elapsedBasis: 'attempt_slot_span_ms' }),
  );
}

function makeTimingSpanNumberTree(root, name = 'timing-wrong-number') {
  return createSyntheticBenchmarkTree(
    root,
    name,
    buildSyntheticCompareSrc({ elapsedBasis: 'attempt_slot_span_ms', useSpanNumbers: true }),
  );
}

function makeLessonsRepairedTree(root, name = 'lessons-repaired', mutateFn) {
  return createSyntheticLearnTree(root, name, buildSyntheticLessonsSrc('repaired'), mutateFn);
}

function makeLessonsAdviceOnlyRegressionTree(root, name = 'lessons-original') {
  return createSyntheticLearnTree(root, name, buildSyntheticLessonsSrc('advice-only-regression'));
}

function makeLessonsAlwaysNoMatchTree(root, name = 'lessons-always-empty') {
  return createSyntheticLearnTree(root, name, buildSyntheticLessonsSrc('always-no-match'));
}

test('R4-S1 metadata pins both exact public historical regression pairs and canonical skill digests', () => {
  assert.equal(HISTORICAL_REGRESSIONS.length, 2);
  const byId = Object.fromEntries(HISTORICAL_REGRESSIONS.map((item) => [item.id, item]));

  assert.equal(byId['timing-basis-label']?.skillSubtree, EXPECTED_REVISIONS['timing-basis-label'].skillSubtree);
  assert.equal(byId['timing-basis-label']?.originalRevision, EXPECTED_REVISIONS['timing-basis-label'].original);
  assert.equal(byId['timing-basis-label']?.originalSkillDigest, EXPECTED_REVISIONS['timing-basis-label'].originalDigest);
  assert.equal(byId['timing-basis-label']?.repairedRevision, EXPECTED_REVISIONS['timing-basis-label'].repaired);
  assert.equal(byId['timing-basis-label']?.repairedSkillDigest, EXPECTED_REVISIONS['timing-basis-label'].repairedDigest);

  assert.equal(byId['lesson-subject-matching']?.skillSubtree, EXPECTED_REVISIONS['lesson-subject-matching'].skillSubtree);
  assert.equal(byId['lesson-subject-matching']?.originalRevision, EXPECTED_REVISIONS['lesson-subject-matching'].original);
  assert.equal(byId['lesson-subject-matching']?.originalSkillDigest, EXPECTED_REVISIONS['lesson-subject-matching'].originalDigest);
  assert.equal(byId['lesson-subject-matching']?.repairedRevision, EXPECTED_REVISIONS['lesson-subject-matching'].repaired);
  assert.equal(byId['lesson-subject-matching']?.repairedSkillDigest, EXPECTED_REVISIONS['lesson-subject-matching'].repairedDigest);
});

test('R4-S1 canonical skill subtree digest matches independent fixture digests, detects mismatches, and rejects symlinks', (t) => {
  assert.equal(typeof replayModule.computeSkillSubtreeDigest, 'function', 'computeSkillSubtreeDigest must be exported');
  assert.equal(typeof replayModule.verifySourceIdentity, 'function', 'verifySourceIdentity must be exported');

  const tmp = makeTempDir('mstack-quality-replay-digest-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Canonical format check: byte-sorted relative paths with "<sha256>  ./<rel>\n".
  const fixtureTree = path.join(tmp, 'canonical-fixture');
  const fixtureSkill = path.join(fixtureTree, 'skill');
  fs.mkdirSync(path.join(fixtureSkill, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(fixtureSkill, 'b.txt'), 'beta\n', 'utf8');
  fs.writeFileSync(path.join(fixtureSkill, 'A.txt'), 'alpha\n', 'utf8');
  fs.writeFileSync(path.join(fixtureSkill, 'sub', 'c.txt'), 'gamma\n', 'utf8');

  const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  // Byte order: './A.txt' (0x41) < './b.txt' (0x62) < './sub/c.txt' (0x73).
  const expectedCanonical = sha(
    `${sha('alpha\n')}  ./A.txt\n${sha('beta\n')}  ./b.txt\n${sha('gamma\n')}  ./sub/c.txt\n`,
  );
  const canonicalRes = replayModule.computeSkillSubtreeDigest(fixtureTree, 'skill');
  assert.equal(canonicalRes.ok, true);
  assert.equal(canonicalRes.fileCount, 3);
  assert.equal(canonicalRes.digest, expectedCanonical);

  const matchedIdentity = replayModule.verifySourceIdentity(fixtureTree, 'skill', 'fixture-rev', expectedCanonical);
  assert.equal(matchedIdentity.verified, true);
  assert.equal(matchedIdentity.status, 'matched');
  assert.equal(matchedIdentity.observedDigest, expectedCanonical);
  assert.equal(matchedIdentity.fileCount, 3);

  const mismatchedIdentity = replayModule.verifySourceIdentity(fixtureTree, 'skill', 'fixture-rev', '0'.repeat(64));
  assert.equal(mismatchedIdentity.verified, false);
  assert.equal(mismatchedIdentity.status, 'digest-mismatch');
  assert.equal(mismatchedIdentity.observedDigest, expectedCanonical);

  const benchBase = makeTimingRepairedTree(tmp, 'bench-base');
  const benchBaseDigest = replayModule.computeSkillSubtreeDigest(benchBase, BENCHMARK_SKILL_REL);
  assert.equal(benchBaseDigest.ok, true);
  assert.match(benchBaseDigest.digest, /^[0-9a-f]{64}$/);
  assert.equal(
    replayModule.verifySourceIdentity(benchBase, BENCHMARK_SKILL_REL, 'synthetic-bench', benchBaseDigest.digest).status,
    'matched',
  );

  const benchDocEdit = makeTimingRepairedTree(tmp, 'bench-doc-edit', (_scriptsDir, skillDir) => {
    fs.appendFileSync(path.join(skillDir, 'SKILL.md'), '\n', 'utf8');
  });
  const benchDocEditIdentity = replayModule.verifySourceIdentity(
    benchDocEdit,
    BENCHMARK_SKILL_REL,
    'synthetic-bench',
    benchBaseDigest.digest,
  );
  assert.equal(benchDocEditIdentity.verified, false);
  assert.equal(benchDocEditIdentity.status, 'digest-mismatch');

  const mutatedTiming = makeTimingMislabeledBasisTree(tmp, 'mutated-timing');
  const mutatedDigest = replayModule.computeSkillSubtreeDigest(mutatedTiming, BENCHMARK_SKILL_REL);
  assert.equal(mutatedDigest.ok, true);
  assert.notEqual(mutatedDigest.digest, benchBaseDigest.digest);

  const learnBase = makeLessonsRepairedTree(tmp, 'learn-base');
  const learnBaseDigest = replayModule.computeSkillSubtreeDigest(learnBase, LEARN_SKILL_REL);
  assert.equal(learnBaseDigest.ok, true);
  assert.match(learnBaseDigest.digest, /^[0-9a-f]{64}$/);
  assert.equal(
    replayModule.verifySourceIdentity(learnBase, LEARN_SKILL_REL, 'synthetic-learn', learnBaseDigest.digest).status,
    'matched',
  );

  const learnDocEdit = makeLessonsRepairedTree(tmp, 'learn-doc-edit', (_cliPath, skillDir) => {
    fs.appendFileSync(path.join(skillDir, 'SKILL.md'), '\n', 'utf8');
  });
  const learnDocEditIdentity = replayModule.verifySourceIdentity(
    learnDocEdit,
    LEARN_SKILL_REL,
    'synthetic-learn',
    learnBaseDigest.digest,
  );
  assert.equal(learnDocEditIdentity.verified, false);
  assert.equal(learnDocEditIdentity.status, 'digest-mismatch');

  // Symlink inside skill subtree is rejected.
  const symlinkTree = makeLessonsRepairedTree(tmp, 'symlink-learn', (_cliPath, skillDir) => {
    fs.symlinkSync(path.join(skillDir, 'SKILL.md'), path.join(skillDir, 'linked.md'));
  });
  const symlinkDigest = replayModule.computeSkillSubtreeDigest(symlinkTree, LEARN_SKILL_REL);
  assert.equal(symlinkDigest.ok, false);
  assert.equal(symlinkDigest.reason, 'symlink-not-allowed');
  assert.equal(symlinkDigest.digest, null);
});

test('R4-S1 repaired synthetic trees pass both frozen behavioral probes without leaking absolute paths', (t) => {
  const tmp = makeTempDir('mstack-quality-replay-repaired-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const timingRepaired = makeTimingRepairedTree(tmp);
  const lessonsRepaired = makeLessonsRepairedTree(tmp);

  const timing = probeTimingBasisLabel(timingRepaired);
  assert.equal(timing.status, 'pass');
  assert.equal(timing.reason, 'matched-repaired-behavior');
  assert.equal(timing.skillSubtree, BENCHMARK_SKILL_REL);
  assert.equal(timing.observed.schemaVersion, 2);
  assert.equal(timing.observed.verdict, 'eligible');
  assert.equal(timing.observed.elapsedMs.absoluteA, 300000);
  assert.equal(timing.observed.elapsedMs.absoluteB, 360000);
  assert.equal(timing.observed.elapsedMs.basis, 'attempt_reviewer_interval_union_sum');
  assert.equal(timing.observed.gateElapsedMs.basis, 'attempt_reviewer_interval_union_sum');
  assert.equal(timing.scope.usesSourceFilesOutsideVerifiedSubtree, false);
  assertNoAbsolutePathsInReport(timing, [tmp, timingRepaired]);

  const lessons = probeLessonSubjectMatching(lessonsRepaired);
  assert.equal(lessons.status, 'pass');
  assert.equal(lessons.reason, 'matched-repaired-behavior');
  assert.equal(lessons.skillSubtree, LEARN_SKILL_REL);
  assert.equal(lessons.observed.subjectQuery.reason, 'selected');
  assert.deepEqual(lessons.observed.subjectQuery.lessonIds, ['00000000000000000000000000000001']);
  assert.equal(lessons.observed.adviceOnlyQuery.reason, 'no-match');
  assert.deepEqual(lessons.observed.adviceOnlyQuery.lessonIds, []);
  assert.equal(lessons.scope.usesSourceFilesOutsideVerifiedSubtree, false);
  assertNoAbsolutePathsInReport(lessons, [tmp, lessonsRepaired]);
});

test('R4-S1 pair classifier confirms fixes only when both source digests are verified and distinguishes synthetic controls', () => {
  const verified = { verified: true, status: 'matched' };
  const mismatched = { verified: false, status: 'digest-mismatch' };
  const red = { status: 'expected-failure', reason: 'reproduced-expected-regression' };
  const green = { status: 'pass', reason: 'matched-repaired-behavior' };
  const inconclusive = { status: 'inconclusive', reason: 'process-error' };

  const confirmedFix = classifyReplayPair(red, green, verified, verified);
  assert.equal(confirmedFix.status, 'confirmed-fix');
  assert.equal(confirmedFix.confirmed, true);
  assert.equal(confirmedFix.sourceVerified, true);
  assert.equal(confirmedFix.classification, 'verified-historical-fix');
  assert.equal(confirmedFix.behavioralOutcome, 'reproduced-red-then-green');
  assert.equal(confirmedFix.reason, 'reproduced-red-then-green');

  const verifiedNotFixed = classifyReplayPair(red, red, verified, verified);
  assert.equal(verifiedNotFixed.status, 'not-fixed');
  assert.equal(verifiedNotFixed.confirmed, false);
  assert.equal(verifiedNotFixed.sourceVerified, true);
  assert.equal(verifiedNotFixed.classification, 'verified-historical-not-fixed');
  assert.equal(verifiedNotFixed.reason, 'repaired-still-fails');

  const syntheticRedGreen = classifyReplayPair(red, green, mismatched, verified);
  assert.equal(syntheticRedGreen.status, 'unverified');
  assert.equal(syntheticRedGreen.confirmed, false);
  assert.equal(syntheticRedGreen.sourceVerified, false);
  assert.equal(syntheticRedGreen.classification, 'synthetic-control-red-green');
  assert.equal(syntheticRedGreen.behavioralOutcome, 'reproduced-red-then-green');
  assert.equal(syntheticRedGreen.reason, 'source-digest-mismatch');

  const syntheticNotFixed = classifyReplayPair(red, red, mismatched, mismatched);
  assert.equal(syntheticNotFixed.status, 'unverified');
  assert.equal(syntheticNotFixed.confirmed, false);
  assert.equal(syntheticNotFixed.classification, 'synthetic-control-not-fixed');
  assert.equal(syntheticNotFixed.behavioralOutcome, 'repaired-still-fails');
  assert.equal(syntheticNotFixed.reason, 'source-digest-mismatch');

  const verifiedPassingBaseline = classifyReplayPair(green, green, verified, verified);
  assert.equal(verifiedPassingBaseline.status, 'unverified');
  assert.equal(verifiedPassingBaseline.confirmed, false);
  assert.equal(verifiedPassingBaseline.reason, 'passing-baseline');

  const verifiedInconclusive = classifyReplayPair(inconclusive, green, verified, verified);
  assert.equal(verifiedInconclusive.status, 'unverified');
  assert.equal(verifiedInconclusive.confirmed, false);
  assert.equal(verifiedInconclusive.reason, 'original-process-error');
});

test('R4-S1 synthetic red/green controls reproduce behavioral transitions without counting as confirmed historical fixes or mutating trees', (t) => {
  const tmp = makeTempDir('mstack-quality-replay-s1-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const timingOriginal = makeTimingMislabeledBasisTree(tmp);
  const timingRepaired = makeTimingRepairedTree(tmp);
  const lessonsOriginal = makeLessonsAdviceOnlyRegressionTree(tmp);
  const lessonsRepaired = makeLessonsRepairedTree(tmp);

  const timingOriginalHashBefore = hashDirectory(timingOriginal);
  const timingRepairedHashBefore = hashDirectory(timingRepaired);
  const lessonsOriginalHashBefore = hashDirectory(lessonsOriginal);
  const lessonsRepairedHashBefore = hashDirectory(lessonsRepaired);

  const timingOriginalDigest = replayModule.computeSkillSubtreeDigest(timingOriginal, BENCHMARK_SKILL_REL);
  const timingRepairedDigest = replayModule.computeSkillSubtreeDigest(timingRepaired, BENCHMARK_SKILL_REL);
  const lessonsOriginalDigest = replayModule.computeSkillSubtreeDigest(lessonsOriginal, LEARN_SKILL_REL);
  const lessonsRepairedDigest = replayModule.computeSkillSubtreeDigest(lessonsRepaired, LEARN_SKILL_REL);
  assert.equal(timingOriginalDigest.ok, true);
  assert.equal(timingRepairedDigest.ok, true);
  assert.equal(lessonsOriginalDigest.ok, true);
  assert.equal(lessonsRepairedDigest.ok, true);

  const report = runHistoricalReplay({
    timingOriginalDir: timingOriginal,
    timingRepairedDir: timingRepaired,
    lessonsOriginalDir: lessonsOriginal,
    lessonsRepairedDir: lessonsRepaired,
  });

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.study, '11F');
  assert.equal(report.summary.evaluatedCount, 2);
  assert.equal(report.summary.confirmedFixCount, 0);
  assert.equal(report.summary.notFixedCount, 0);
  assert.equal(report.summary.unverifiedCount, 2);
  assert.equal(report.summary.syntheticControlCount, 2);
  assert.deepEqual(report.summary.confirmedIds, []);
  assert.deepEqual(report.summary.unverifiedIds, ['timing-basis-label', 'lesson-subject-matching']);
  assert.deepEqual(report.summary.syntheticControlIds, ['timing-basis-label', 'lesson-subject-matching']);

  const [timingCase, lessonsCase] = report.cases;
  assert.equal(timingCase.status, 'unverified');
  assert.equal(timingCase.confirmed, false);
  assert.equal(timingCase.sourceVerified, false);
  assert.equal(timingCase.classification, 'synthetic-control-red-green');
  assert.equal(timingCase.behavioralOutcome, 'reproduced-red-then-green');
  assert.equal(timingCase.reason, 'source-digest-mismatch');
  assert.equal(timingCase.sourceIdentity.bothVerified, false);
  assert.equal(timingCase.sourceIdentity.original.verified, false);
  assert.equal(timingCase.sourceIdentity.original.status, 'digest-mismatch');
  assert.equal(timingCase.sourceIdentity.original.observedDigest, timingOriginalDigest.digest);
  assert.equal(
    timingCase.sourceIdentity.repaired.expectedDigest,
    EXPECTED_REVISIONS['timing-basis-label'].repairedDigest,
  );
  assert.equal(timingCase.sourceIdentity.repaired.observedDigest, timingRepairedDigest.digest);
  assert.equal(timingCase.sourceIdentity.repaired.verified, false);
  assert.equal(timingCase.sourceIdentity.repaired.status, 'digest-mismatch');
  assert.equal(timingCase.original.status, 'expected-failure');
  assert.equal(timingCase.original.reason, 'reproduced-expected-regression');
  assert.equal(timingCase.original.observed.verdict, 'eligible');
  assert.equal(timingCase.original.observed.elapsedMs.absoluteA, 300000);
  assert.equal(timingCase.original.observed.elapsedMs.absoluteB, 360000);
  assert.equal(timingCase.original.observed.elapsedMs.basis, 'attempt_slot_span_ms');
  assert.equal(timingCase.repaired.status, 'pass');
  assert.equal(timingCase.repaired.observed.elapsedMs.basis, 'attempt_reviewer_interval_union_sum');
  assert.equal(timingCase.scope.verifiedSubtree, BENCHMARK_SKILL_REL);
  assert.equal(timingCase.scope.usesSourceFilesOutsideVerifiedSubtree, false);

  assert.equal(lessonsCase.status, 'unverified');
  assert.equal(lessonsCase.confirmed, false);
  assert.equal(lessonsCase.sourceVerified, false);
  assert.equal(lessonsCase.classification, 'synthetic-control-red-green');
  assert.equal(lessonsCase.behavioralOutcome, 'reproduced-red-then-green');
  assert.equal(lessonsCase.reason, 'source-digest-mismatch');
  assert.equal(lessonsCase.sourceIdentity.bothVerified, false);
  assert.equal(lessonsCase.sourceIdentity.original.verified, false);
  assert.equal(lessonsCase.sourceIdentity.original.status, 'digest-mismatch');
  assert.equal(lessonsCase.sourceIdentity.original.observedDigest, lessonsOriginalDigest.digest);
  assert.equal(
    lessonsCase.sourceIdentity.repaired.expectedDigest,
    EXPECTED_REVISIONS['lesson-subject-matching'].repairedDigest,
  );
  assert.equal(lessonsCase.sourceIdentity.repaired.observedDigest, lessonsRepairedDigest.digest);
  assert.equal(lessonsCase.sourceIdentity.repaired.verified, false);
  assert.equal(lessonsCase.sourceIdentity.repaired.status, 'digest-mismatch');
  assert.equal(lessonsCase.original.status, 'expected-failure');
  assert.equal(lessonsCase.original.reason, 'reproduced-expected-regression');
  assert.equal(lessonsCase.original.observed.subjectQuery.reason, 'selected');
  assert.equal(lessonsCase.original.observed.adviceOnlyQuery.reason, 'selected');
  assert.deepEqual(lessonsCase.original.observed.adviceOnlyQuery.lessonIds, ['00000000000000000000000000000001']);
  assert.equal(lessonsCase.repaired.status, 'pass');
  assert.equal(lessonsCase.repaired.observed.adviceOnlyQuery.reason, 'no-match');
  assert.equal(lessonsCase.scope.verifiedSubtree, LEARN_SKILL_REL);
  assert.equal(lessonsCase.scope.usesSourceFilesOutsideVerifiedSubtree, false);

  // Proposal inventory always withholds general claims because no complete approved proposal inventory exists.
  assert.equal(report.inventory.completeApprovedProposalInventoryAvailable, false);
  assert.equal(report.inventory.totalApprovedProposals, null);
  assert.equal(report.inventory.evaluatedPublicRegressionCount, 2);
  assert.equal(report.inventory.coverageRatio, null);
  assert.equal(report.inventory.generalClaimsAllowed, false);
  assert.match(report.inventory.limitation, /inventory/i);

  // Supplied source trees remain untouched and no absolute paths leak into the report.
  assert.equal(hashDirectory(timingOriginal), timingOriginalHashBefore);
  assert.equal(hashDirectory(timingRepaired), timingRepairedHashBefore);
  assert.equal(hashDirectory(lessonsOriginal), lessonsOriginalHashBefore);
  assert.equal(hashDirectory(lessonsRepaired), lessonsRepairedHashBefore);
  assertNoAbsolutePathsInReport(report, [tmp, timingOriginal, timingRepaired, lessonsOriginal, lessonsRepaired]);
});

test('R4-S1 failed synthetic candidate reports repaired-still-fails behavior and stays excluded from confirmed fixes', (t) => {
  const tmp = makeTempDir('mstack-quality-replay-notfixed-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const timingOriginal = makeTimingMislabeledBasisTree(tmp, 'timing-orig');
  const lessonsOriginal = makeLessonsAdviceOnlyRegressionTree(tmp, 'lessons-orig');
  const lessonsRepaired = makeLessonsRepairedTree(tmp, 'lessons-repaired');

  const report = runHistoricalReplay({
    timingOriginalDir: timingOriginal,
    timingRepairedDir: timingOriginal,
    lessonsOriginalDir: lessonsOriginal,
    lessonsRepairedDir: lessonsRepaired,
  });

  assert.equal(report.summary.evaluatedCount, 2);
  assert.equal(report.summary.confirmedFixCount, 0);
  assert.equal(report.summary.notFixedCount, 0);
  assert.equal(report.summary.unverifiedCount, 2);
  assert.equal(report.summary.syntheticControlCount, 2);

  const timingCase = report.cases.find((c) => c.id === 'timing-basis-label');
  assert.equal(timingCase.status, 'unverified');
  assert.equal(timingCase.confirmed, false);
  assert.equal(timingCase.classification, 'synthetic-control-not-fixed');
  assert.equal(timingCase.behavioralOutcome, 'repaired-still-fails');
  assert.equal(timingCase.reason, 'source-digest-mismatch');
  assertNoAbsolutePathsInReport(report, [tmp, timingOriginal, lessonsOriginal, lessonsRepaired]);
});

test('R4-S2 missing tree, missing files, symlinks, process error, and passing baseline are marked unverified and leak no paths', (t) => {
  const tmp = makeTempDir('mstack-quality-replay-s2-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const missingDir = path.join(tmp, 'does-not-exist');
  const emptyDir = path.join(tmp, 'empty-tree');
  fs.mkdirSync(emptyDir);

  const timingRepaired = makeTimingRepairedTree(tmp, 'timing-repaired');
  const lessonsRepaired = makeLessonsRepairedTree(tmp, 'lessons-repaired');

  const crashingTimingTree = createSyntheticBenchmarkTree(
    tmp,
    'timing-crash',
    'export function compare( {{{ broken\n',
  );
  const crashingLessonsTree = createSyntheticLearnTree(tmp, 'lessons-crash', 'throw new Error("boom");\n');
  const symlinkLessonsTree = makeLessonsRepairedTree(tmp, 'lessons-symlink', (_cliPath, skillDir) => {
    fs.symlinkSync(path.join(skillDir, 'SKILL.md'), path.join(skillDir, 'alias.md'));
  });

  // 1. Missing tree & passing baseline.
  const missingAndPassing = runHistoricalReplay({
    timingOriginalDir: missingDir,
    timingRepairedDir: timingRepaired,
    lessonsOriginalDir: lessonsRepaired,
    lessonsRepairedDir: lessonsRepaired,
  });
  assert.equal(missingAndPassing.summary.confirmedFixCount, 0);
  assert.equal(missingAndPassing.summary.unverifiedCount, 2);
  assert.equal(missingAndPassing.summary.syntheticControlCount, 0);
  assert.equal(missingAndPassing.cases[0].status, 'unverified');
  assert.equal(missingAndPassing.cases[0].original.reason, 'missing-tree');
  assert.equal(missingAndPassing.cases[1].status, 'unverified');
  assert.equal(missingAndPassing.cases[1].reason, 'passing-baseline');
  assertNoAbsolutePathsInReport(missingAndPassing, [tmp, missingDir, timingRepaired, lessonsRepaired]);

  // 2. Missing files in existing directory.
  const missingFiles = runHistoricalReplay({
    timingOriginalDir: emptyDir,
    timingRepairedDir: timingRepaired,
    lessonsOriginalDir: emptyDir,
    lessonsRepairedDir: lessonsRepaired,
  });
  assert.equal(missingFiles.summary.confirmedFixCount, 0);
  assert.equal(missingFiles.summary.unverifiedCount, 2);
  assert.equal(missingFiles.cases[0].original.reason, 'missing-file');
  assert.equal(missingFiles.cases[1].original.reason, 'missing-file');
  assertNoAbsolutePathsInReport(missingFiles, [tmp, emptyDir, timingRepaired, lessonsRepaired]);

  // 3. Unexpected process errors on both probes (must not leak file:/// or tmp paths in detail).
  const crashed = runHistoricalReplay({
    timingOriginalDir: crashingTimingTree,
    timingRepairedDir: timingRepaired,
    lessonsOriginalDir: crashingLessonsTree,
    lessonsRepairedDir: lessonsRepaired,
  });
  assert.equal(crashed.summary.confirmedFixCount, 0);
  assert.equal(crashed.summary.unverifiedCount, 2);
  assert.equal(crashed.cases[0].original.status, 'inconclusive');
  assert.equal(crashed.cases[0].original.reason, 'process-error');
  assert.equal(crashed.cases[1].original.status, 'inconclusive');
  assert.equal(crashed.cases[1].original.reason, 'process-error');
  assertNoAbsolutePathsInReport(crashed, [tmp, crashingTimingTree, crashingLessonsTree, timingRepaired, lessonsRepaired]);

  // 4. Symlink inside skill subtree is rejected before running probe.
  const symlinked = runHistoricalReplay({
    timingOriginalDir: timingRepaired,
    timingRepairedDir: timingRepaired,
    lessonsOriginalDir: symlinkLessonsTree,
    lessonsRepairedDir: lessonsRepaired,
  });
  assert.equal(symlinked.summary.confirmedFixCount, 0);
  assert.equal(symlinked.summary.unverifiedCount, 2);
  assert.equal(symlinked.cases[1].original.status, 'inconclusive');
  assert.equal(symlinked.cases[1].original.reason, 'symlink-not-allowed');
  assert.equal(symlinked.cases[1].sourceIdentity.original.status, 'symlink-not-allowed');
  assertNoAbsolutePathsInReport(symlinked, [tmp, symlinkLessonsTree, timingRepaired, lessonsRepaired]);
});

test('R4-S2 probes distinguish exact regression from unexpected numeric or empty-matcher behavior', (t) => {
  const tmp = makeTempDir('mstack-quality-replay-unexpected-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const wrongNumberTiming = makeTimingSpanNumberTree(tmp);
  const timingProbe = probeTimingBasisLabel(wrongNumberTiming);
  assert.equal(timingProbe.status, 'inconclusive');
  assert.equal(timingProbe.reason, 'unexpected-behavior');
  assert.equal(timingProbe.observed.elapsedMs.absoluteA, 600000);
  assertNoAbsolutePathsInReport(timingProbe, [tmp, wrongNumberTiming]);

  const alwaysEmptyLessons = makeLessonsAlwaysNoMatchTree(tmp);
  const lessonsProbe = probeLessonSubjectMatching(alwaysEmptyLessons);
  assert.equal(lessonsProbe.status, 'inconclusive');
  assert.equal(lessonsProbe.reason, 'unexpected-behavior');
  assert.equal(lessonsProbe.observed.subjectQuery.reason, 'no-match');
  assertNoAbsolutePathsInReport(lessonsProbe, [tmp, alwaysEmptyLessons]);
});

test('CLI rejects synthetic controls as unverified (exit 1), rejects --approved-proposals (exit 2), and leaks no paths', (t) => {
  const tmp = makeTempDir('mstack-quality-replay-cli-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const timingOriginal = makeTimingMislabeledBasisTree(tmp);
  const timingRepaired = makeTimingRepairedTree(tmp);
  const lessonsOriginal = makeLessonsAdviceOnlyRegressionTree(tmp);
  const lessonsRepaired = makeLessonsRepairedTree(tmp);

  const syntheticRun = spawnSync(
    process.execPath,
    [
      REPLAY_CLI,
      '--timing-original',
      timingOriginal,
      '--timing-repaired',
      timingRepaired,
      '--lessons-original',
      lessonsOriginal,
      '--lessons-repaired',
      lessonsRepaired,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(syntheticRun.status, 1, syntheticRun.stderr);
  assertNoAbsolutePathsInReport(syntheticRun.stdout, [tmp, timingOriginal, timingRepaired, lessonsOriginal, lessonsRepaired]);
  const syntheticJson = JSON.parse(syntheticRun.stdout);
  assert.equal(syntheticJson.summary.confirmedFixCount, 0);
  assert.equal(syntheticJson.summary.unverifiedCount, 2);
  assert.equal(syntheticJson.summary.syntheticControlCount, 2);
  assert.equal(syntheticJson.inventory.generalClaimsAllowed, false);

  const rejectedInventoryFlag = spawnSync(
    process.execPath,
    [
      REPLAY_CLI,
      '--timing-original',
      timingOriginal,
      '--timing-repaired',
      timingRepaired,
      '--lessons-original',
      lessonsOriginal,
      '--lessons-repaired',
      lessonsRepaired,
      '--approved-proposals',
      '2',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(rejectedInventoryFlag.status, 2);
  assert.match(rejectedInventoryFlag.stderr, /unknown flag/i);

  const badFlag = spawnSync(process.execPath, [REPLAY_CLI, '--unknown-flag'], { encoding: 'utf8' });
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /unknown/i);
});
