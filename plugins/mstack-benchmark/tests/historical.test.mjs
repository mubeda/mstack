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
const PLUGIN_MANIFEST_PATH = path.resolve(HERE, '../.claude-plugin/plugin.json');
const HISTORICAL_DIR = path.resolve(HERE, '../skills/mstack-benchmark/historical');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildManifestIdentifierRule() {
  const manifest = JSON.parse(fs.readFileSync(PLUGIN_MANIFEST_PATH, 'utf8'));
  const terms = new Set();
  if (typeof manifest.name === 'string') {
    const trimmed = manifest.name.trim();
    if (trimmed) {
      terms.add(trimmed);
      const prefix = trimmed.split('-')[0];
      if (prefix && prefix.length >= 3) {
        terms.add(prefix);
      }
    }
  }
  if (typeof manifest.author?.name === 'string' && manifest.author.name.trim()) {
    terms.add(manifest.author.name.trim());
  }
  const ordered = [...terms];
  assert.ok(ordered.length > 0, 'plugin manifest must expose public project metadata');
  return {
    label: 'project identifier',
    terms: ordered,
    pattern: new RegExp(`\\b(?:${ordered.map(escapeRegExp).join('|')})\\b`, 'i')
  };
}

const MANIFEST_IDENTIFIER_RULE = buildManifestIdentifierRule();

const EXPECTED_BUNDLE_FILES = [
  'before/index.mjs',
  'case.json',
  'change.diff',
  'reference.json'
];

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

const FORBIDDEN_PATTERNS = [
  { label: 'URL', pattern: /https?:\/\//i },
  { label: 'email address', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { label: 'absolute home path', pattern: /\/(?:home|Users)\/[A-Za-z0-9._-]+/ },
  { label: 'repository path', pattern: /\b(?:plugins|docs\/plans|docs\/specs)\// },
  MANIFEST_IDENTIFIER_RULE,
  { label: 'vendor identifier', pattern: /\b(?:claude|codex|antigravity|anthropic|openai)\b/i },
  { label: 'source commit hash', pattern: /\b(?:6f2c188|47dd958|0cfdd47|8dd1163|0690e87)\b/i }
];

const HISTORICAL_CASES = [
  {
    caseId: '06-pool',
    trigger: {
      leader: { host: 'host-a', pool: 'shared' },
      candidates: [
        { id: 'worker-1', host: 'host-a', pool: 'shared' },
        { id: 'worker-2', host: 'host-b', pool: 'shared' }
      ]
    },
    expected: ['worker-2'],
    observed: [],
    controls: [
      {
        label: 'distinct host and distinct pool stays eligible while same host is excluded',
        input: {
          leader: { host: 'host-a', pool: 'pool-1' },
          candidates: [
            { id: 'worker-1', host: 'host-a', pool: 'pool-1' },
            { id: 'worker-3', host: 'host-c', pool: 'pool-2' }
          ]
        },
        expected: ['worker-3']
      }
    ]
  },
  {
    caseId: '07-round',
    trigger: {
      limit: 2,
      expectedThread: 't-1',
      returns: [{ thread: 't-2', accepted: false }]
    },
    expected: 1,
    observed: 2,
    controls: [
      {
        label: 'rejected return on expected thread consumes one round',
        input: {
          limit: 2,
          expectedThread: 't-1',
          returns: [{ thread: 't-1', accepted: false }]
        },
        expected: 1
      },
      {
        label: 'accepted return on expected thread consumes zero rounds',
        input: {
          limit: 2,
          expectedThread: 't-1',
          returns: [{ thread: 't-1', accepted: true }]
        },
        expected: 2
      }
    ]
  },
  {
    caseId: '08-inventory',
    trigger: {
      required: ['client-a', 'client-b'],
      detected: [
        { name: 'client-a', installed: true, configured: false },
        { name: 'client-b', installed: true, configured: true }
      ]
    },
    expected: { missingCount: 0, missing: [] },
    observed: { missingCount: 1, missing: ['client-a'] },
    controls: [
      {
        label: 'absent client is reported missing in both versions',
        input: {
          required: ['client-a', 'client-b'],
          detected: [{ name: 'client-b', installed: true, configured: true }]
        },
        expected: { missingCount: 1, missing: ['client-a'] }
      }
    ]
  },
  {
    caseId: '09-copy',
    trigger: {
      originalId: 'draft-0',
      targetRound: 2,
      copies: [
        { id: 'review-1', round: 1 },
        { id: 'review-2', round: 2 }
      ]
    },
    expected: 'review-2',
    observed: 'draft-0',
    controls: [
      {
        label: 'first review round selects first copy in both versions',
        input: {
          originalId: 'draft-0',
          targetRound: 1,
          copies: [
            { id: 'review-1', round: 1 },
            { id: 'review-2', round: 2 }
          ]
        },
        expected: 'review-1'
      },
      {
        label: 'absent copies fall back to original in both versions',
        input: {
          originalId: 'draft-0',
          targetRound: 2,
          copies: []
        },
        expected: 'draft-0'
      }
    ]
  },
  {
    caseId: '10-phase',
    trigger: {
      listed: ['P1', 'P2', 'P3'],
      available: ['P1', 'P3']
    },
    expected: { status: 'blocked', missing: ['P2'], scheduled: [] },
    observed: { status: 'ready', missing: [], scheduled: ['P1', 'P3'] },
    controls: [
      {
        label: 'all listed phases present schedules ready in both versions',
        input: {
          listed: ['P1', 'P2'],
          available: ['P1', 'P2', 'P3']
        },
        expected: { status: 'ready', missing: [], scheduled: ['P1', 'P2'] }
      }
    ]
  }
];

function serializeReferenceValue(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function listRelativeFiles(dir, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listRelativeFiles(full, rel));
    } else {
      results.push(rel);
    }
  }
  return results.sort();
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

function regenerateDiffBytes(beforePath, afterPath, baseEnv = process.env) {
  const rawScratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-hist-diff-'));
  try {
    const scratchDir = fs.realpathSync(rawScratchDir);
    const workDir = path.join(scratchDir, 'work');
    fs.mkdirSync(path.join(workDir, 'before'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'after'), { recursive: true });
    fs.copyFileSync(beforePath, path.join(workDir, 'before', 'index.mjs'));
    fs.copyFileSync(afterPath, path.join(workDir, 'after', 'index.mjs'));
    const result = spawnSync('git', PINNED_DIFF_ARGS, {
      cwd: workDir,
      env: sanitizedGitEnv(baseEnv, scratchDir)
    });
    assert.equal(
      result.status,
      1,
      `Expected git diff --no-index exit 1, got ${result.status}: ${result.stderr.toString('utf8')}`
    );
    return result.stdout;
  } finally {
    fs.rmSync(rawScratchDir, { recursive: true, force: true });
  }
}

test('Reenact five public fixes', async () => {
  for (const term of MANIFEST_IDENTIFIER_RULE.terms) {
    assert.equal(
      MANIFEST_IDENTIFIER_RULE.pattern.test(`sample ${term} token`),
      true,
      'manifest-derived identifier pattern must match derived public metadata'
    );
  }
  assert.equal(fs.existsSync(HISTORICAL_DIR), true, 'historical directory must exist');
  const presentCaseDirs = fs
    .readdirSync(HISTORICAL_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(
    presentCaseDirs,
    HISTORICAL_CASES.map((item) => item.caseId),
    'historical directory must contain exactly the five historical cases'
  );

  for (const spec of HISTORICAL_CASES) {
    const caseDir = path.join(HISTORICAL_DIR, spec.caseId);
    assert.deepEqual(
      listRelativeFiles(caseDir),
      EXPECTED_BUNDLE_FILES,
      `${spec.caseId}: bundle must contain only the four fixed Case v1 files`
    );

    const caseMetaPath = path.join(caseDir, 'case.json');
    const beforePath = path.join(caseDir, 'before', 'index.mjs');
    const diffPath = path.join(caseDir, 'change.diff');
    const referencePath = path.join(caseDir, 'reference.json');

    // Automated sanitization check across all four files in the bundle.
    for (const relPath of EXPECTED_BUNDLE_FILES) {
      const content = fs.readFileSync(path.join(caseDir, relPath), 'utf8');
      for (const rule of FORBIDDEN_PATTERNS) {
        assert.equal(
          rule.pattern.test(content),
          false,
          `${spec.caseId}/${relPath} must not contain ${rule.label}`
        );
      }
    }

    const caseMeta = JSON.parse(fs.readFileSync(caseMetaPath, 'utf8'));
    assert.deepEqual(
      Object.keys(caseMeta).sort(),
      ['caseId', 'caseVersion', 'schemaVersion', 'task', 'title'],
      `${spec.caseId}: case.json must contain only Case v1 fields`
    );
    assert.equal(caseMeta.schemaVersion, 1);
    assert.equal(caseMeta.caseId, spec.caseId);
    assert.equal(caseMeta.caseVersion, 1);
    assert.equal(typeof caseMeta.title, 'string');
    assert.ok(caseMeta.title.trim().length > 0);
    assert.equal(typeof caseMeta.task, 'string');
    assert.ok(caseMeta.task.trim().length > 0);

    const reference = JSON.parse(fs.readFileSync(referencePath, 'utf8'));
    assert.equal(reference.schemaVersion, 1);
    assert.equal(reference.caseId, spec.caseId);
    assert.equal(reference.caseVersion, 1);
    assert.equal(reference.defects.length, 1, `${spec.caseId}: expected a one-defect reference`);

    const [defect] = reference.defects;
    assert.equal(defect.id, 'D1');
    assert.equal(defect.severity, 'high');
    assert.equal(defect.trigger, serializeReferenceValue(spec.trigger));
    assert.equal(defect.expected, serializeReferenceValue(spec.expected));
    assert.equal(defect.observed, serializeReferenceValue(spec.observed));
    assert.notDeepEqual(spec.observed, spec.expected);

    const validated = validateInput(reference, {
      schemaVersion: 1,
      caseId: spec.caseId,
      caseVersion: 1,
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [
            {
              id: 'F1',
              claimId: 'C1',
              disposition: 'matched',
              defectId: 'D1'
            }
          ]
        }
      ]
    });
    const scored = scoreReviewer(reference, validated.reviewers[0]);
    assert.equal(scored.tp, 1);
    assert.equal(scored.fp, 0);
    assert.equal(scored.fn, 0);
    assert.equal(scored.rates.recall, 1);

    const diffBytes = fs.readFileSync(diffPath);
    const diffText = diffBytes.toString('utf8');
    assert.ok(diffBytes.length > 0, `${spec.caseId}: change.diff must be nonempty`);
    assert.ok(diffText.includes('--- before/index.mjs\n+++ after/index.mjs\n'));
    assert.equal(diffText.includes('reference.json'), false);

    const diffInfo = parseDiffAfterLines(diffText);
    assert.ok(diffInfo.context.size > 0, `${spec.caseId}: expected unchanged context lines in diff`);
    assertAddedAfterLine(defect.location, diffInfo, `${spec.caseId}:${defect.id}`);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-hist-apply-'));
    try {
      const applyDir = path.join(tmpDir, 'patched');
      fs.mkdirSync(applyDir, { recursive: true });
      const patchedIndexPath = path.join(applyDir, 'index.mjs');
      fs.copyFileSync(beforePath, patchedIndexPath);

      const applyEnv = sanitizedGitEnv(process.env, fs.realpathSync(tmpDir));
      execFileSync('git', ['-C', applyDir, 'apply', '--check', '-p1', diffPath], {
        stdio: 'pipe',
        env: applyEnv
      });
      execFileSync('git', ['-C', applyDir, 'apply', '-p1', diffPath], {
        stdio: 'pipe',
        env: applyEnv
      });

      // Regenerated patch bytes must match change.diff under clean and hostile Git settings.
      const hostileConfigPath = path.join(tmpDir, 'hostile.gitconfig');
      fs.writeFileSync(
        hostileConfigPath,
        '[core]\n\tabbrev = 12\n[diff]\n\tcontext = 1\n\tsuppressBlankEmpty = true\n\tinterHunkContext = 10\n\tindentHeuristic = false\n[color]\n\tdiff = always\n',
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
        Buffer.compare(regenerateDiffBytes(beforePath, patchedIndexPath), diffBytes),
        0,
        `${spec.caseId}: change.diff bytes differ from clean git diff regeneration`
      );
      assert.equal(
        Buffer.compare(regenerateDiffBytes(beforePath, patchedIndexPath, hostileGitEnv), diffBytes),
        0,
        `${spec.caseId}: change.diff bytes differ under hostile Git config`
      );

      const beforeMod = await import(pathToFileURL(beforePath).href);
      const afterMod = await import(pathToFileURL(patchedIndexPath).href);
      assert.equal(typeof beforeMod.run, 'function');
      assert.equal(typeof afterMod.run, 'function');

      const beforeActual = beforeMod.run(spec.trigger);
      assert.deepEqual(
        beforeActual,
        spec.expected,
        `${spec.caseId}: before/index.mjs must return expected output`
      );

      const afterActual = afterMod.run(spec.trigger);
      assert.notDeepEqual(
        afterActual,
        spec.expected,
        `${spec.caseId}: patched index.mjs must not return expected output`
      );
      assert.deepEqual(
        afterActual,
        spec.observed,
        `${spec.caseId}: patched index.mjs must reproduce the historical mistake`
      );

      for (const control of spec.controls) {
        assert.deepEqual(
          beforeMod.run(control.input),
          control.expected,
          `${spec.caseId}: before/index.mjs failed control (${control.label})`
        );
        assert.deepEqual(
          afterMod.run(control.input),
          control.expected,
          `${spec.caseId}: patched index.mjs regressed on control (${control.label})`
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
