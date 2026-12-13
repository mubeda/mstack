import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scoreReviewer } from '../skills/mstack-benchmark/scripts/scoring.mjs';
import { validateInput } from '../skills/mstack-benchmark/scripts/validate-input.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES_DIR = path.resolve(HERE, '../skills/mstack-benchmark/cases');

const DEFECT_CASES = [
  {
    caseId: '01-boundary-conditions',
    severities: { D1: 'critical', D2: 'medium', D3: 'low' }
  },
  {
    caseId: '02-data-consistency',
    severities: { D1: 'high', D2: 'medium', D3: 'high' }
  },
  {
    caseId: '03-async-ordering',
    severities: { D1: 'high', D2: 'high', D3: 'medium' }
  },
  {
    caseId: '04-api-compatibility',
    severities: { D1: 'high', D2: 'medium', D3: 'low' }
  }
];

function serializeReferenceValue(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseDiffAfterLines(diffText) {
  const added = new Set();
  const context = new Set();
  let afterLine = 0;
  let inHunk = false;

  for (const line of diffText.split('\n')) {
    const hunkMatch = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunkMatch) {
      afterLine = Number(hunkMatch[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added.add(afterLine);
      afterLine += 1;
    } else if (line.startsWith(' ')) {
      context.add(afterLine);
      afterLine += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      continue;
    } else if (line.startsWith('\\')) {
      continue;
    } else {
      inHunk = false;
    }
  }

  return { added, context };
}

function assertAddedAfterLine(location, diffInfo, label) {
  const match = /^index\.mjs:(\d+)$/.exec(location);
  assert.ok(match, `${label}: location "${location}" must match index.mjs:<line>`);
  const lineNumber = Number(match[1]);
  assert.equal(
    diffInfo.context.has(lineNumber),
    false,
    `${label}: location "${location}" points to an unchanged context line`
  );
  assert.equal(
    diffInfo.added.has(lineNumber),
    true,
    `${label}: location "${location}" must point to an added after line`
  );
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

test('Reproducible defect cases', async () => {
  let totalProbes = 0;

  for (const spec of DEFECT_CASES) {
    const caseDir = path.join(CASES_DIR, spec.caseId);
    const caseMetaPath = path.join(caseDir, 'case.json');
    const referencePath = path.join(caseDir, 'reference.json');
    const diffPath = path.join(caseDir, 'change.diff');
    const beforePath = path.join(caseDir, 'before', 'index.mjs');
    const afterPath = path.join(caseDir, 'after', 'index.mjs');
    const probesPath = path.join(caseDir, 'tests', 'probes.mjs');

    const caseMeta = JSON.parse(fs.readFileSync(caseMetaPath, 'utf8'));
    assert.equal(caseMeta.schemaVersion, 1);
    assert.equal(caseMeta.caseId, spec.caseId);
    assert.equal(caseMeta.caseVersion, 1);
    assert.equal(typeof caseMeta.task, 'string');
    assert.ok(caseMeta.task.trim().length > 0);
    assert.equal(Object.hasOwn(caseMeta, 'defects'), false);

    const reference = JSON.parse(fs.readFileSync(referencePath, 'utf8'));
    assert.equal(reference.caseId, spec.caseId);
    assert.equal(reference.defects.length, 3);
    assert.deepEqual(
      reference.defects.map((defect) => defect.id),
      ['D1', 'D2', 'D3']
    );

    const validated = validateInput(reference, {
      schemaVersion: 1,
      caseId: spec.caseId,
      caseVersion: 1,
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: reference.defects.map((defect, index) => ({
            id: `F${index + 1}`,
            claimId: `C${index + 1}`,
            disposition: 'matched',
            defectId: defect.id
          }))
        }
      ]
    });

    const scored = scoreReviewer(reference, validated.reviewers[0]);
    assert.equal(scored.tp, 3);
    assert.equal(scored.fp, 0);
    assert.equal(scored.fn, 0);
    assert.equal(scored.rates.recall, 1);

    const diffBytes = fs.readFileSync(diffPath);
    const diffText = diffBytes.toString('utf8');
    assert.ok(diffBytes.length > 0, `${spec.caseId}: change.diff must be nonempty`);
    assert.ok(diffText.includes('--- before/index.mjs\n+++ after/index.mjs\n'));
    assert.equal(diffText.includes('reference.json'), false);
    assert.equal(diffText.includes('probes.mjs'), false);

    // Exact byte match against isolated git diff regeneration from the case directory.
    const regeneratedLocal = regenerateDiffBytes(caseDir);
    assert.equal(
      Buffer.compare(regeneratedLocal, diffBytes),
      0,
      `${spec.caseId}: change.diff bytes differ from local git diff regeneration`
    );

    // Exact byte match against regeneration outside any Git checkout and under hostile Git env, plus clean apply replay.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-case-replay-'));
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
      assert.equal(
        Buffer.compare(regenerateDiffBytes(caseDir, hostileGitEnv), diffBytes),
        0,
        `${spec.caseId}: change.diff bytes differ under hostile local Git config`
      );

      const outsideCase = path.join(tmpDir, 'outside-case');
      fs.mkdirSync(path.join(outsideCase, 'before'), { recursive: true });
      fs.mkdirSync(path.join(outsideCase, 'after'), { recursive: true });
      fs.copyFileSync(beforePath, path.join(outsideCase, 'before', 'index.mjs'));
      fs.copyFileSync(afterPath, path.join(outsideCase, 'after', 'index.mjs'));

      const regeneratedOutside = regenerateDiffBytes(outsideCase);
      assert.equal(
        Buffer.compare(regeneratedOutside, diffBytes),
        0,
        `${spec.caseId}: change.diff bytes differ when regenerated outside a Git checkout`
      );
      assert.equal(
        Buffer.compare(regenerateDiffBytes(outsideCase, hostileGitEnv), diffBytes),
        0,
        `${spec.caseId}: change.diff bytes differ outside Git checkout under hostile Git config`
      );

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
        `${spec.caseId}: change.diff bytes differ under inherited absolute GIT_DIR`
      );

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
          `${spec.caseId}: git init with inherited GIT_DIR must initialize ${localRepo}/.git`
        );
        assert.equal(
          fs.readFileSync(sentinelConfigPath, 'utf8'),
          sentinelConfigBefore,
          `${spec.caseId}: git init must not modify inherited GIT_DIR config`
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
          `${spec.caseId}: change.diff bytes differ inside repo with local diff.suppressBlankEmpty=true and diff.interHunkContext=${interHunkContext}`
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
        `${spec.caseId}: git apply must not modify inherited GIT_DIR config`
      );

      const replayedBytes = fs.readFileSync(path.join(copyDir, 'index.mjs'));
      const afterBytes = fs.readFileSync(afterPath);
      assert.equal(
        Buffer.compare(replayedBytes, afterBytes),
        0,
        `${spec.caseId}: replayed before + change.diff does not match after/index.mjs`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const diffInfo = parseDiffAfterLines(diffText);
    assert.ok(diffInfo.context.size > 0, `${spec.caseId}: expected unchanged context lines in diff`);
    const sampleContextLine = [...diffInfo.context][0];
    assert.throws(
      () => assertAddedAfterLine(`index.mjs:${sampleContextLine}`, diffInfo, spec.caseId),
      /unchanged context line/
    );

    const beforeMod = await import(pathToFileURL(beforePath).href);
    const afterMod = await import(pathToFileURL(afterPath).href);
    const probeMod = await import(pathToFileURL(probesPath).href);

    assert.equal(typeof beforeMod.run, 'function');
    assert.equal(typeof afterMod.run, 'function');
    assert.ok(Array.isArray(probeMod.probes));
    assert.equal(probeMod.probes.length, 3);
    assert.deepEqual(
      probeMod.probes.map((probe) => probe.id),
      reference.defects.map((defect) => defect.id)
    );

    const execute =
      typeof probeMod.runProbe === 'function'
        ? (runFn, probe) => probeMod.runProbe(runFn, probe)
        : (runFn, probe) => runFn(probe.input);

    for (const defect of reference.defects) {
      assert.equal(defect.severity, spec.severities[defect.id]);
      assertAddedAfterLine(defect.location, diffInfo, `${spec.caseId}:${defect.id}`);

      const probe = probeMod.probes.find((item) => item.id === defect.id);
      assert.ok(probe, `${spec.caseId}: missing probe for ${defect.id}`);

      assert.equal(defect.trigger, serializeReferenceValue(probe.input));
      assert.equal(defect.expected, serializeReferenceValue(probe.expected));
      assert.equal(defect.observed, serializeReferenceValue(probe.observed));
      assert.notDeepEqual(probe.observed, probe.expected);

      const beforeActual = await execute(beforeMod.run, probe);
      assert.deepEqual(
        beforeActual,
        probe.expected,
        `${spec.caseId}:${defect.id}: before/index.mjs failed probe`
      );

      const afterActual = await execute(afterMod.run, probe);
      assert.notDeepEqual(
        afterActual,
        probe.expected,
        `${spec.caseId}:${defect.id}: after/index.mjs unexpectedly matched expected behavior`
      );
      assert.deepEqual(
        afterActual,
        probe.observed,
        `${spec.caseId}:${defect.id}: after/index.mjs did not reproduce named faulty value`
      );

      totalProbes += 1;
    }
  }

  assert.equal(totalProbes, 12);

  // Control variants for 02-data-consistency: distinct signed credit events must not regress.
  const case02Before = await import(
    pathToFileURL(path.join(CASES_DIR, '02-data-consistency', 'before', 'index.mjs')).href
  );
  const case02After = await import(
    pathToFileURL(path.join(CASES_DIR, '02-data-consistency', 'after', 'index.mjs')).href
  );
  const signedCreditControls = [
    {
      label: 'single distinct negative credit event',
      input: { op: 'credit', events: [{ id: 'E1', amount: -2 }] },
      expected: -2
    },
    {
      label: 'distinct positive and negative credit events',
      input: {
        op: 'credit',
        events: [
          { id: 'E1', amount: 5 },
          { id: 'E2', amount: -2 }
        ]
      },
      expected: 3
    }
  ];
  for (const control of signedCreditControls) {
    assert.equal(
      case02Before.run(control.input),
      control.expected,
      `02-data-consistency before failed ${control.label}`
    );
    assert.equal(
      case02After.run(control.input),
      control.expected,
      `02-data-consistency after regressed on ${control.label}`
    );
  }
});
