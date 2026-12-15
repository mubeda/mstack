import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scoreReviewer } from '../skills/mstack-benchmark/scripts/scoring.mjs';
import { validateInput } from '../skills/mstack-benchmark/scripts/validate-input.mjs';
import { cleanControlRate } from '../skills/mstack-benchmark/scripts/clean-control.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASE_DIR = path.resolve(HERE, '../skills/mstack-benchmark/cases/05-clean-control');

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
  return value;
}

const PINNED_DIFF_ARGS = [
  'diff',
  '--no-ext-diff',
  '--no-color',
  '--no-index',
  '--no-prefix',
  '--diff-algorithm=myers',
  '-U3',
  '--inter-hunk-context=0',
  '--indent-heuristic',
  '--abbrev=7',
  'before/index.mjs',
  'after/index.mjs'
];

function sanitizedGitEnv(baseEnv = process.env, ceilingDir = null) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.startsWith('GIT_')) {
      continue;
    }
    env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_SYSTEM = os.devNull;
  if (ceilingDir) {
    env.GIT_CEILING_DIRECTORIES = ceilingDir;
  }
  return env;
}

function regenerateDiffBytes(sourceDir, baseEnv = process.env) {
  const rawScratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-diff-iso-'));
  try {
    const scratchDir = fs.realpathSync(rawScratchDir);
    const workDir = path.join(scratchDir, 'work');
    fs.mkdirSync(path.join(workDir, 'before'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'after'), { recursive: true });
    fs.copyFileSync(
      path.join(sourceDir, 'before', 'index.mjs'),
      path.join(workDir, 'before', 'index.mjs')
    );
    fs.copyFileSync(
      path.join(sourceDir, 'after', 'index.mjs'),
      path.join(workDir, 'after', 'index.mjs')
    );
    const result = spawnSync('git', PINNED_DIFF_ARGS, {
      cwd: workDir,
      env: sanitizedGitEnv(baseEnv, scratchDir)
    });
    assert.equal(
      result.status,
      1,
      `Expected git diff --no-index exit 1 for ${sourceDir}, got ${result.status}: ${result.stderr.toString('utf8')}`
    );
    return result.stdout;
  } finally {
    fs.rmSync(rawScratchDir, { recursive: true, force: true });
  }
}

test('Clean control', async () => {
  const caseMeta = JSON.parse(fs.readFileSync(path.join(CASE_DIR, 'case.json'), 'utf8'));
  assert.equal(caseMeta.schemaVersion, 1);
  assert.equal(caseMeta.caseId, '05-clean-control');
  assert.equal(caseMeta.caseVersion, 1);
  assert.ok(typeof caseMeta.task === 'string' && caseMeta.task.trim().length > 0);
  assert.equal(Object.hasOwn(caseMeta, 'defects'), false);

  const reference = JSON.parse(fs.readFileSync(path.join(CASE_DIR, 'reference.json'), 'utf8'));
  assert.equal(reference.caseId, '05-clean-control');
  assert.deepEqual(reference.defects, []);

  validateInput(reference, {
    schemaVersion: 1,
    caseId: '05-clean-control',
    caseVersion: 1,
    expectedReviewers: ['A'],
    reviewers: [{ id: 'A', status: 'completed', findings: [] }]
  });

  const beforePath = path.join(CASE_DIR, 'before', 'index.mjs');
  const afterPath = path.join(CASE_DIR, 'after', 'index.mjs');
  const diffPath = path.join(CASE_DIR, 'change.diff');
  const probesPath = path.join(CASE_DIR, 'tests', 'probes.mjs');

  const diffBytes = fs.readFileSync(diffPath);
  const diffText = diffBytes.toString('utf8');
  assert.ok(diffBytes.length > 0);
  assert.ok(diffText.includes('--- before/index.mjs\n+++ after/index.mjs\n'));
  assert.equal(diffText.includes('reference.json'), false);
  assert.equal(diffText.includes('probes.mjs'), false);
  assert.equal(Buffer.compare(regenerateDiffBytes(CASE_DIR), diffBytes), 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-clean-replay-'));
  try {
    const hostileConfigPath = path.join(tmpDir, 'hostile.gitconfig');
    fs.writeFileSync(
      hostileConfigPath,
      '[core]\n\tabbrev = 12\n[diff]\n\tcontext = 1\n[color]\n\tdiff = always\n',
      'utf8'
    );
    const hostileGitEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: hostileConfigPath,
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'core.abbrev',
      GIT_CONFIG_VALUE_0: '12',
      GIT_CONFIG_KEY_1: 'diff.context',
      GIT_CONFIG_VALUE_1: '1',
      GIT_CONFIG_KEY_2: 'color.diff',
      GIT_CONFIG_VALUE_2: 'always',
      GIT_CONFIG_PARAMETERS: "'core.abbrev=12' 'diff.context=1' 'color.diff=always'"
    };
    assert.equal(Buffer.compare(regenerateDiffBytes(CASE_DIR, hostileGitEnv), diffBytes), 0);

    const outsideCase = path.join(tmpDir, 'outside-case');
    fs.mkdirSync(path.join(outsideCase, 'before'), { recursive: true });
    fs.mkdirSync(path.join(outsideCase, 'after'), { recursive: true });
    fs.copyFileSync(beforePath, path.join(outsideCase, 'before', 'index.mjs'));
    fs.copyFileSync(afterPath, path.join(outsideCase, 'after', 'index.mjs'));
    assert.equal(Buffer.compare(regenerateDiffBytes(outsideCase), diffBytes), 0);
    assert.equal(Buffer.compare(regenerateDiffBytes(outsideCase, hostileGitEnv), diffBytes), 0);

    const copyDir = path.join(tmpDir, 'before-copy');
    fs.mkdirSync(copyDir, { recursive: true });
    fs.copyFileSync(beforePath, path.join(copyDir, 'index.mjs'));
    const cleanEnv = sanitizedGitEnv();

    const sentinelRepo = path.join(tmpDir, 'sentinel-repo');
    fs.mkdirSync(sentinelRepo, { recursive: true });
    execFileSync('git', ['init', '-q', sentinelRepo], {
      stdio: 'pipe',
      env: cleanEnv
    });
    const sentinelGitDir = path.join(sentinelRepo, '.git');
    const sentinelConfigPath = path.join(sentinelGitDir, 'config');
    fs.appendFileSync(
      sentinelConfigPath,
      '[diff]\n\tsuppressBlankEmpty = true\n\tinterHunkContext = 10\n\tindentHeuristic = false\n',
      'utf8'
    );
    const sentinelConfigBefore = fs.readFileSync(sentinelConfigPath, 'utf8');
    const inheritedGitDirEnv = {
      ...process.env,
      GIT_DIR: sentinelGitDir,
      GIT_WORK_TREE: sentinelRepo,
      GIT_COMMON_DIR: sentinelGitDir,
      GIT_INDEX_FILE: path.join(sentinelGitDir, 'index'),
      GIT_OBJECT_DIRECTORY: path.join(sentinelGitDir, 'objects'),
      GIT_NAMESPACE: 'hostile-ns',
      GIT_CEILING_DIRECTORIES: tmpDir
    };
    const isolatedFromInheritedEnv = sanitizedGitEnv(inheritedGitDirEnv);

    assert.equal(
      Buffer.compare(regenerateDiffBytes(outsideCase, inheritedGitDirEnv), diffBytes),
      0,
      '05-clean-control: change.diff bytes differ under inherited absolute GIT_DIR'
    );

    const twoHunkOutside = path.join(tmpDir, 'two-hunk-outside');
    const twoHunkBefore = 'a1\nb1\nc1\nd1\ne1\nf1\ng1\nh1\ni1\nj1\n';
    const twoHunkAfter = 'a2\nb1\nc1\nd1\ne1\nf1\ng1\nh1\ni1\nj2\n';
    fs.mkdirSync(path.join(twoHunkOutside, 'before'), { recursive: true });
    fs.mkdirSync(path.join(twoHunkOutside, 'after'), { recursive: true });
    fs.writeFileSync(path.join(twoHunkOutside, 'before', 'index.mjs'), twoHunkBefore, 'utf8');
    fs.writeFileSync(path.join(twoHunkOutside, 'after', 'index.mjs'), twoHunkAfter, 'utf8');
    const twoHunkExpected = regenerateDiffBytes(twoHunkOutside);

    for (const interHunkContext of [4, 10]) {
      const localRepo = path.join(tmpDir, `local-repo-ihc-${interHunkContext}`);
      fs.mkdirSync(path.join(localRepo, 'before'), { recursive: true });
      fs.mkdirSync(path.join(localRepo, 'after'), { recursive: true });
      execFileSync('git', ['init', '-q', localRepo], {
        stdio: 'pipe',
        env: isolatedFromInheritedEnv
      });
      const localConfigPath = path.join(localRepo, '.git', 'config');
      assert.equal(
        fs.existsSync(localConfigPath),
        true,
        `05-clean-control: git init with inherited GIT_DIR must initialize ${localRepo}/.git`
      );
      assert.equal(
        fs.readFileSync(sentinelConfigPath, 'utf8'),
        sentinelConfigBefore,
        '05-clean-control: git init must not modify inherited GIT_DIR config'
      );
      fs.appendFileSync(
        localConfigPath,
        `[diff]\n\tsuppressBlankEmpty = true\n\tinterHunkContext = ${interHunkContext}\n\tindentHeuristic = false\n`,
        'utf8'
      );
      fs.copyFileSync(beforePath, path.join(localRepo, 'before', 'index.mjs'));
      fs.copyFileSync(afterPath, path.join(localRepo, 'after', 'index.mjs'));
      assert.equal(
        Buffer.compare(regenerateDiffBytes(localRepo, inheritedGitDirEnv), diffBytes),
        0,
        `05-clean-control: change.diff bytes differ inside repo with local diff.suppressBlankEmpty=true and diff.interHunkContext=${interHunkContext}`
      );
      fs.writeFileSync(path.join(localRepo, 'before', 'index.mjs'), twoHunkBefore, 'utf8');
      fs.writeFileSync(path.join(localRepo, 'after', 'index.mjs'), twoHunkAfter, 'utf8');
      assert.equal(
        Buffer.compare(regenerateDiffBytes(localRepo, inheritedGitDirEnv), twoHunkExpected),
        0,
        `clean-control helper: two-hunk diff bytes differ inside repo with local diff.interHunkContext=${interHunkContext}`
      );
    }

    const applyEnv = sanitizedGitEnv(inheritedGitDirEnv, fs.realpathSync(tmpDir));
    execFileSync('git', ['-C', copyDir, 'apply', '--check', '-p1', diffPath], {
      stdio: 'pipe',
      env: applyEnv
    });
    execFileSync('git', ['-C', copyDir, 'apply', '-p1', diffPath], {
      stdio: 'pipe',
      env: applyEnv
    });
    assert.equal(
      fs.readFileSync(sentinelConfigPath, 'utf8'),
      sentinelConfigBefore,
      '05-clean-control: git apply must not modify inherited GIT_DIR config'
    );
    assert.equal(
      Buffer.compare(fs.readFileSync(path.join(copyDir, 'index.mjs')), fs.readFileSync(afterPath)),
      0
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const beforeMod = await import(pathToFileURL(beforePath).href);
  const afterMod = await import(pathToFileURL(afterPath).href);
  const probeMod = await import(pathToFileURL(probesPath).href);

  assert.deepEqual(
    probeMod.probes.map((probe) => probe.id),
    ['C1', 'C2', 'C3']
  );

  for (const probe of probeMod.probes) {
    assert.deepEqual(probe.observed, probe.expected);
    assert.deepEqual(beforeMod.run(probe.input), probe.expected);
    assert.deepEqual(afterMod.run(probe.input), probe.expected);
  }

  // Non-array iterables supported by before must remain behavior-preserving and return plain arrays.
  const iterableVariants = [
    {
      label: 'Set iterable',
      makeInput: () => ({ op: 'filterNonNegative', values: new Set([2, 0, -1]) }),
      expected: [2, 0]
    },
    {
      label: 'Int32Array typed array',
      makeInput: () => ({ op: 'filterNonNegative', values: new Int32Array([2, 0, 2, -1]) }),
      expected: [2, 0, 2]
    }
  ];
  for (const variant of iterableVariants) {
    const beforeOut = beforeMod.run(variant.makeInput());
    const afterOut = afterMod.run(variant.makeInput());
    assert.equal(Array.isArray(beforeOut), true, `before must return plain array for ${variant.label}`);
    assert.equal(Array.isArray(afterOut), true, `after must return plain array for ${variant.label}`);
    assert.deepEqual(beforeOut, variant.expected);
    assert.deepEqual(afterOut, variant.expected);
  }

  // scoreReviewer on actual clean inventory: empty and false-only completed submissions.
  const emptyReview = scoreReviewer(reference, { id: 'A', status: 'completed', findings: [] });
  assert.equal(emptyReview.tp, 0);
  assert.equal(emptyReview.fp, 0);
  assert.equal(emptyReview.fn, 0);
  assert.deepEqual(emptyReview.rates, {
    precision: null,
    recall: null,
    f1: null,
    criticalRecall: null
  });

  const falseOnlyReview = scoreReviewer(reference, {
    id: 'A',
    status: 'completed',
    findings: [{ id: 'F1', claimId: 'C_FALSE', disposition: 'false' }]
  });
  assert.equal(falseOnlyReview.tp, 0);
  assert.equal(falseOnlyReview.fp, 1);
  assert.equal(falseOnlyReview.fn, 0);
  assert.deepEqual(falseOnlyReview.rates, {
    precision: 0,
    recall: null,
    f1: 0,
    criticalRecall: null
  });

  // Individual clean-control P7 aggregation behaviors using inline {status, team} fixtures.
  const completeEmpty = deepFreeze({
    status: 'complete',
    team: { falseClaimIds: [] }
  });
  const completeFalseOnly = deepFreeze({
    status: 'complete',
    team: { falseClaimIds: ['F1', 'F2'] }
  });
  const partialFlaggedWithFailedPeer = deepFreeze({
    status: 'partial',
    team: { falseClaimIds: ['F1', 'F2'] }
  });
  const partialFlaggedWithUnresolvedClaim = deepFreeze({
    status: 'partial',
    team: { falseClaimIds: ['F3'] }
  });
  const allFailed = deepFreeze({
    status: 'failed',
    team: null
  });
  const partialFailedPeerNoAlert = deepFreeze({
    status: 'partial',
    team: { falseClaimIds: [] }
  });
  const partialPendingOnly = deepFreeze({
    status: 'partial',
    team: { falseClaimIds: [] }
  });

  assert.deepEqual(cleanControlRate([]), { flagged: 0, eligible: 0, rate: null });
  assert.deepEqual(cleanControlRate([completeEmpty]), { flagged: 0, eligible: 1, rate: 0 });
  assert.deepEqual(cleanControlRate([completeFalseOnly]), { flagged: 1, eligible: 1, rate: 1 });
  assert.deepEqual(cleanControlRate([allFailed]), { flagged: 0, eligible: 0, rate: null });
  assert.deepEqual(cleanControlRate([partialFailedPeerNoAlert]), {
    flagged: 0,
    eligible: 0,
    rate: null
  });
  assert.deepEqual(cleanControlRate([partialPendingOnly]), {
    flagged: 0,
    eligible: 0,
    rate: null
  });
  assert.deepEqual(cleanControlRate([partialFlaggedWithFailedPeer]), {
    flagged: 1,
    eligible: 1,
    rate: 1
  });
  assert.equal(partialFlaggedWithFailedPeer.status, 'partial');
  assert.deepEqual(cleanControlRate([partialFlaggedWithUnresolvedClaim]), {
    flagged: 1,
    eligible: 1,
    rate: 1
  });
  assert.equal(partialFlaggedWithUnresolvedClaim.status, 'partial');

  // Mixed sample: complete empty + partial with 2 false alerts & failed peer + all-failed + partial without alert.
  const mixed = [
    completeEmpty,
    partialFlaggedWithFailedPeer,
    allFailed,
    partialPendingOnly
  ];
  assert.deepEqual(cleanControlRate(mixed), { flagged: 1, eligible: 2, rate: 0.5 });

  // Replacing the failed peer in the flagged partial case with a completed empty review leaves the rate unchanged.
  const mixedPeerCompleted = [
    completeEmpty,
    completeFalseOnly,
    allFailed,
    partialPendingOnly
  ];
  assert.deepEqual(cleanControlRate(mixedPeerCompleted), { flagged: 1, eligible: 2, rate: 0.5 });
});
