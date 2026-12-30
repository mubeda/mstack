import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const DEFAULT_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/mstack-benchmark');
const SETUP_SCRIPT = path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/scripts/check-setup.mjs');

const EXPECTED_SETUP_OMISSIONS = {
  'antigravity-before-yes': { host: 'antigravity', missing: 'ALL' },
  'antigravity-after-yes': {
    host: 'antigravity',
    missing: ['mstack-find-skills', 'mstack-plan', 'mstack-research']
  },
  'antigravity-complete-machine': { host: 'antigravity', missing: [] },
  'antigravity-sandbox-not-approved': { host: 'antigravity', missing: [] },
  'complete-machine': { host: 'claude', missing: [] },
  'failing-install': { host: 'claude', missing: [] },
  'not-connected': { host: 'claude', missing: [] },
  'reviewer-need-one-channel': { host: 'antigravity', missing: [] }
};

const RELEVANT_VERSION_PLUGINS = [
  'mstack-benchmark',
  'mstack-auto',
  'mstack-setup',
  'mstack-skill-creator'
];
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function bumpPatch(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

function copyVersionFixtures(sourceRoot, targetRoot, pluginNames) {
  for (const rel of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    const dest = path.join(targetRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, rel), dest);
  }
  for (const pluginName of pluginNames) {
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const rel = path.join('plugins', pluginName, dir, 'plugin.json');
      const dest = path.join(targetRoot, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(sourceRoot, rel), dest);
    }
  }
}

function assertVersionParity(rootDir, pluginNames = RELEVANT_VERSION_PLUGINS) {
  const claudeMarket = readJson(path.join(rootDir, '.claude-plugin/marketplace.json'));
  const codexMarket = readJson(path.join(rootDir, '.agents/plugins/marketplace.json'));
  const claudeMetaVersion = claudeMarket.metadata?.version;
  const codexMetaVersion = codexMarket.metadata?.version;
  assert.match(String(claudeMetaVersion ?? ''), SEMVER_RE, 'Claude registry metadata.version must be valid semver');
  assert.match(String(codexMetaVersion ?? ''), SEMVER_RE, 'Codex registry metadata.version must be valid semver');
  assert.equal(codexMetaVersion, claudeMetaVersion, 'Marketplace metadata.version must match across both registries');

  for (const pluginName of pluginNames) {
    const claudeEntry = claudeMarket.plugins.find((p) => p.name === pluginName);
    const codexEntry = codexMarket.plugins.find((p) => p.name === pluginName);
    assert.ok(claudeEntry, `Claude registry missing ${pluginName}`);
    assert.ok(codexEntry, `Codex registry missing ${pluginName}`);
    assert.match(String(claudeEntry.version ?? ''), SEMVER_RE, `Claude catalog ${pluginName} version must be valid semver`);
    assert.equal(codexEntry.version, claudeEntry.version, `Codex catalog ${pluginName} version must match Claude catalog`);
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const manifest = readJson(path.join(rootDir, 'plugins', pluginName, dir, 'plugin.json'));
      assert.match(String(manifest.version ?? ''), SEMVER_RE, `${pluginName} ${dir} version must be valid semver`);
      assert.equal(manifest.version, claudeEntry.version, `${pluginName} ${dir} version must match registries`);
    }
  }
}

test('Installable benchmark and routing', () => {
  const skillSourceDir = process.env.MSTACK_BENCHMARK_SKILL_DIR
    ? path.resolve(process.env.MSTACK_BENCHMARK_SKILL_DIR)
    : DEFAULT_SKILL_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-benchmark-pkg-'));

  try {
    // 1. Standalone copy of only the skill folder works with its example in both formats.
    const standaloneSkillDir = path.join(tmpDir, 'standalone-skill');
    fs.cpSync(skillSourceDir, standaloneSkillDir, { recursive: true });

    const requiredSkillFiles = [
      'SKILL.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'references/scoring.md',
      'examples/reviews.json',
      'scripts/score.mjs'
    ];
    for (const rel of requiredSkillFiles) {
      assert.ok(
        fs.existsSync(path.join(standaloneSkillDir, rel)),
        `Standalone skill copy is missing ${rel}`
      );
    }

    assert.equal(
      readText(path.join(standaloneSkillDir, 'LICENSE')),
      readText(path.join(REPO_ROOT, 'LICENSE')),
      'Packaged LICENSE must match root LICENSE verbatim'
    );

    const noticesText = readText(path.join(standaloneSkillDir, 'THIRD_PARTY_NOTICES.md'));
    assert.match(noticesText, /original work/i);

    const skillText = readText(path.join(standaloneSkillDir, 'SKILL.md'));
    assert.match(skillText, /^---\r?\nname: mstack-benchmark\r?\n/);
    assert.match(skillText, /\ndescription:\s*Use when /);
    const skillBody = skillText.slice(skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)?.[0].length ?? 0);
    assert.ok(
      Buffer.byteLength(skillBody, 'utf8') <= 24000,
      `SKILL.md body exceeds 24,000 bytes (${Buffer.byteLength(skillBody, 'utf8')})`
    );
    assert.doesNotMatch(skillText, /\.\.\//, 'SKILL.md must not point outside its skill folder');
    assert.match(skillText, /references\/scoring\.md/);
    assert.match(skillText, /scripts\/score\.mjs/);
    assert.match(skillText, /confirm/i);
    assert.match(skillText, /never.*review/i);
    assert.match(skillText, /in-memory/i, 'SKILL.md must cover in-memory stdout comparison for repeat runs');
    assert.match(skillText, /uniquely created private temporary/i, 'SKILL.md must require uniquely created private temporary resources');
    assert.match(skillText, /never.*fixed.*temporary|never.*static.*temporary/i, 'SKILL.md must forbid fixed or static filenames in shared temporary directories');
    assert.match(skillText, /only.*created by this run/i, 'SKILL.md must require removing only temporary files created by this run');
    assert.doesNotMatch(skillText, /Run `scripts\/score\.mjs` from this skill's folder/, 'SKILL.md must not instruct running from the skill folder with an unresolved relative user path');
    assert.match(skillText, /node "<skill-folder>\/scripts\/score\.mjs" --case <caseId> --reviews "<path>" --format <markdown\|json>/, 'SKILL.md must invoke the quoted skill script by path from the user working directory');
    assert.match(skillText, /resolve.*before changing directories/i, 'SKILL.md must require resolving the input path before changing directories');
    assert.match(skillText, /examples\/reviews\.json.*skill folder|skill-folder examples.*packaged example/i, 'SKILL.md must clarify that scoring.md skill-folder examples apply only to the packaged example');
    assert.match(skillText, /path error/i, 'SKILL.md must distinguish a relative-path read error from a rejected submission');

    const jsonRes = spawnSync(
      process.execPath,
      ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'json'],
      { cwd: standaloneSkillDir, encoding: 'utf8' }
    );
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const scored = JSON.parse(jsonRes.stdout);
    assert.equal(scored.status, 'complete');
    assert.deepEqual(scored.team.confirmedIds, ['D1', 'D2']);
    assert.deepEqual(scored.team.missedIds, ['D3']);
    assert.deepEqual(scored.team.falseClaimIds, []);
    assert.deepEqual(scored.uniqueByReviewer, { A: ['D2'], B: [] });
    assert.equal(scored.duplicates, 1);

    const mdRes = spawnSync(
      process.execPath,
      ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'markdown'],
      { cwd: standaloneSkillDir, encoding: 'utf8' }
    );
    assert.equal(mdRes.status, 0, mdRes.stderr);
    assert.ok(mdRes.stdout.includes('01-boundary-conditions'));
    assert.ok(mdRes.stdout.includes('66.67%'));
    assert.ok(mdRes.stdout.includes('Duplicates: 1'));

    // 2. Three host manifests and both marketplace registries have parity at 30 plugins.
    const claudeManifest = readJson(path.join(PLUGIN_DIR, '.claude-plugin/plugin.json'));
    const codexManifest = readJson(path.join(PLUGIN_DIR, '.codex-plugin/plugin.json'));
    const agyManifest = readJson(path.join(PLUGIN_DIR, '.antigravity-plugin/plugin.json'));

    for (const [label, manifest] of [
      ['claude', claudeManifest],
      ['codex', codexManifest],
      ['antigravity', agyManifest]
    ]) {
      assert.equal(manifest.name, 'mstack-benchmark', `${label} manifest name`);
      assert.match(manifest.version, SEMVER_RE, `${label} manifest semver`);
      assert.equal(manifest.license, 'Apache-2.0', `${label} manifest license`);
      assert.equal(manifest.author?.name, 'mubeda', `${label} manifest author`);
      assert.ok(typeof manifest.description === 'string' && manifest.description.trim().length > 0, `${label} description`);
    }
    assert.equal(codexManifest.skills, './skills/');
    assert.ok(codexManifest.interface?.displayName, 'Codex manifest requires interface.displayName');

    const claudeMarket = readJson(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'));
    const codexMarket = readJson(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'));
    assert.equal(claudeMarket.plugins.length, 30);
    assert.equal(codexMarket.plugins.length, 30);

    const registeredIds = claudeMarket.plugins.map((p) => p.name).sort();
    assert.deepEqual(codexMarket.plugins.map((p) => p.name).sort(), registeredIds);
    assert.ok(registeredIds.includes('mstack-benchmark'));

    assertVersionParity(REPO_ROOT, registeredIds);

    // Disposable copy A: a consistent later version across both registries and all relevant manifests must pass.
    const bumpedRoot = path.join(tmpDir, 'bumped-versions');
    copyVersionFixtures(REPO_ROOT, bumpedRoot, RELEVANT_VERSION_PLUGINS);
    const bumpedClaudeMarket = readJson(path.join(bumpedRoot, '.claude-plugin/marketplace.json'));
    const bumpedCodexMarket = readJson(path.join(bumpedRoot, '.agents/plugins/marketplace.json'));
    const nextMarketVersion = bumpPatch(bumpedClaudeMarket.metadata.version);
    bumpedClaudeMarket.metadata.version = nextMarketVersion;
    bumpedCodexMarket.metadata.version = nextMarketVersion;
    for (const pluginName of RELEVANT_VERSION_PLUGINS) {
      const claudeEntry = bumpedClaudeMarket.plugins.find((p) => p.name === pluginName);
      const codexEntry = bumpedCodexMarket.plugins.find((p) => p.name === pluginName);
      const nextVersion = bumpPatch(claudeEntry.version);
      claudeEntry.version = nextVersion;
      codexEntry.version = nextVersion;
      for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
        const manifestPath = path.join(bumpedRoot, 'plugins', pluginName, dir, 'plugin.json');
        const manifest = readJson(manifestPath);
        manifest.version = nextVersion;
        writeJson(manifestPath, manifest);
      }
    }
    writeJson(path.join(bumpedRoot, '.claude-plugin/marketplace.json'), bumpedClaudeMarket);
    writeJson(path.join(bumpedRoot, '.agents/plugins/marketplace.json'), bumpedCodexMarket);
    assertVersionParity(bumpedRoot, RELEVANT_VERSION_PLUGINS);

    // Disposable copy B: a mismatched manifest version must fail parity.
    const mismatchedRoot = path.join(tmpDir, 'mismatched-versions');
    copyVersionFixtures(REPO_ROOT, mismatchedRoot, RELEVANT_VERSION_PLUGINS);
    const mismatchManifestPath = path.join(mismatchedRoot, 'plugins/mstack-benchmark/.antigravity-plugin/plugin.json');
    const mismatchManifest = readJson(mismatchManifestPath);
    mismatchManifest.version = bumpPatch(mismatchManifest.version);
    writeJson(mismatchManifestPath, mismatchManifest);
    assert.throws(
      () => assertVersionParity(mismatchedRoot, RELEVANT_VERSION_PLUGINS),
      /mstack-benchmark/
    );

    assert.deepEqual(readJson(path.join(REPO_ROOT, 'skills.sh.json')).paths, ['./plugins']);

    // 3. Router row and route eval distinguish supplied-review scoring from review, receive-review and skill-creator.
    const autoSkill = readText(path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'));
    const routingSection = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
    const benchmarkRow = routingSection
      .split('\n')
      .find((line) => line.includes('`mstack-benchmark`'));
    assert.ok(benchmarkRow, 'mstack-auto routing table must include a row for mstack-benchmark');
    const rowCells = benchmarkRow.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(rowCells[1], '`mstack-benchmark`');
    assert.equal(rowCells[2], 'Claude Code, Codex, Antigravity');
    assert.equal(rowCells[3], '');
    assert.match(rowCells[0], /supplied|reference|scor/i);

    const routeEvalDir = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals/score-supplied-review');
    for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
      assert.ok(fs.existsSync(path.join(routeEvalDir, rel)), `Route eval missing ${rel}`);
    }
    const routeCaseYaml = readText(path.join(routeEvalDir, 'case.yaml'));
    assert.match(routeCaseYaml, /schema_version:\s*"1\.1"/);
    assert.match(routeCaseYaml, /name:\s*score-supplied-review/);
    const routePlaceScript = readText(path.join(routeEvalDir, 'place-files.sh'));
    assert.doesNotMatch(routePlaceScript, /mstack-benchmark\/skills/, 'Router eval must not reference another plugin path');
    const routeWorkDir = path.join(tmpDir, 'route-work');
    fs.mkdirSync(routeWorkDir, { recursive: true });
    const routeScaffoldRes = spawnSync('bash', [path.join(routeEvalDir, 'place-files.sh')], {
      cwd: routeWorkDir,
      encoding: 'utf8'
    });
    assert.equal(routeScaffoldRes.status, 0, routeScaffoldRes.stderr);

    // 4. Setup optional rows on three hosts and no other skill requires mstack-benchmark.
    const fakeHome = path.join(tmpDir, 'empty-home');
    const fakeBin = path.join(tmpDir, 'empty-bin');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    for (const host of ['claude', 'codex', 'antigravity']) {
      const setupRes = spawnSync(process.execPath, [SETUP_SCRIPT, '--host', host, '--json'], {
        encoding: 'utf8',
        env: { PATH: fakeBin, HOME: fakeHome, USERPROFILE: fakeHome }
      });
      const parsed = JSON.parse(setupRes.stdout);
      const mstackRows = parsed.items.filter((item) => item.id.startsWith('mstack-'));
      assert.equal(mstackRows.length, 30, `${host}: expected 30 mstack rows`);
      const benchRow = mstackRows.find((item) => item.id === 'mstack-benchmark');
      assert.ok(benchRow, `${host}: missing mstack-benchmark row`);
      assert.deepEqual([benchRow.tier, benchRow.blocking, benchRow.detail], ['optional', false, 'mstack skill']);
    }

    const depsDoc = readText(path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/references/dependencies.md'));
    const [mandatorySection, optionalSection] = depsDoc.split('## Optional');
    assert.ok(!mandatorySection.includes('mstack-benchmark'), 'mstack-benchmark must not be in Mandatory dependencies');
    assert.ok(optionalSection?.includes('mstack-benchmark'), 'mstack-benchmark must be in Optional dependencies');

    for (const pluginName of registeredIds) {
      if (pluginName === 'mstack-benchmark' || pluginName === 'mstack-setup' || pluginName === 'mstack-auto' || pluginName === 'mstack-skill-creator') {
        continue;
      }
      const otherSkillPath = path.join(REPO_ROOT, 'plugins', pluginName, 'skills', pluginName, 'SKILL.md');
      if (fs.existsSync(otherSkillPath)) {
        const text = readText(otherSkillPath);
        assert.doesNotMatch(text, /mstack-benchmark/, `${pluginName} must not require mstack-benchmark`);
      }
    }

    // 5. Skill-creator host inventories, README and AGENTS reflect 30 skills including mstack-benchmark.
    for (const hostFile of ['host-claude-code.md', 'host-codex.md', 'host-antigravity.md']) {
      const content = readText(
        path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/references', hostFile)
      );
      assert.match(content, /\bthirty\b/i, `${hostFile} must list thirty mstack skills`);
      assert.doesNotMatch(content, /twenty-nine/i, `${hostFile} must not say twenty-nine`);
      assert.match(content, /`mstack-benchmark`/, `${hostFile} must list mstack-benchmark`);
    }

    const readme = readText(path.join(REPO_ROOT, 'README.md'));
    assert.match(readme, /all 30 plugins/);
    assert.match(readme, /`mstack-benchmark`/);
    assert.match(readme, /\/plugin install mstack-benchmark@mstack/);
    assert.match(readme, /codex plugin add mstack-benchmark@mstack/);
    assert.match(readme, /agy plugin install https:\/\/github\.com\/mubeda\/mstack\/tree\/main\/plugins\/mstack-benchmark/);
    assert.match(readme, /Use mstack-benchmark[^\n]*examples\/reviews\.json[^\n]*01-boundary-conditions/, 'README must include a concrete usage prompt scoring examples/reviews.json against 01-boundary-conditions');
    assert.match(readme, /mstack-benchmark[^\n]*(without launching|no reviewer)/i, 'README usage note must state that no reviewer is launched');

    const agents = readText(path.join(REPO_ROOT, 'AGENTS.md'));
    assert.match(agents, /`mstack-benchmark`/);

    // 6. Setup before-yes expectations and every setup scaffold match the exact omissions table in plan.md.
    for (const rel of ['case.yaml', 'graders/01-status-rows.md', 'graders/02-list-shown.md']) {
      const text = readText(path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/evals/antigravity-before-yes', rel));
      assert.match(text, /\b30\b/, `antigravity-before-yes/${rel} must reference 30 mstack skills`);
      assert.doesNotMatch(text, /\b29\b/, `antigravity-before-yes/${rel} must not reference 29`);
    }

    const setupEvalsDir = path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/evals');
    for (const [evalName, spec] of Object.entries(EXPECTED_SETUP_OMISSIONS)) {
      const evalWorkDir = path.join(tmpDir, `setup-eval-${evalName}`);
      fs.mkdirSync(evalWorkDir, { recursive: true });
      const scriptPath = path.join(setupEvalsDir, evalName, 'place-files.sh');
      const scaffold = spawnSync('bash', [scriptPath, evalWorkDir], { encoding: 'utf8' });
      assert.equal(scaffold.status, 0, `${evalName} place-files.sh failed: ${scaffold.stderr}`);

      const check = spawnSync(
        path.join(evalWorkDir, 'testenv'),
        ['node', SETUP_SCRIPT, '--host', spec.host, '--json'],
        { encoding: 'utf8' }
      );
      const parsed = JSON.parse(check.stdout);
      const missingMstack = parsed.items
        .filter((item) => item.id.startsWith('mstack-') && item.state !== 'ok')
        .map((item) => item.id)
        .sort();
      const expectedMissing = spec.missing === 'ALL' ? [...registeredIds] : [...spec.missing].sort();
      assert.deepEqual(
        missingMstack,
        expectedMissing,
        `Setup scaffold ${evalName} missing mstack skills mismatch`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeMinimalReplayRequest(project) {
  const cases = [
    '01-boundary-conditions',
    '02-data-consistency',
    '03-async-ordering',
    '04-api-compatibility',
    '05-clean-control'
  ].map((id) => ({ origin: 'builtin', id }));
  const difficultyLabels = Object.fromEntries(cases.map((c) => [c.id, 'medium']));
  return {
    schemaVersion: 1,
    project,
    preset: 'Quick',
    explicitFull: false,
    source: 'replay',
    factor: 'model',
    configurations: [
      {
        id: 'cfg-a',
        label: 'A',
        roster: [
          { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-v1', effort: 'medium' }
        ]
      },
      {
        id: 'cfg-b',
        label: 'B',
        roster: [
          { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-v1', effort: 'medium' }
        ]
      }
    ],
    cases,
    environment: 'pkg-test-env',
    executionLayout: 'sequential',
    budget: { maxCalls: 10, maxElapsedMs: null, maxTokens: null, maxCost: null },
    difficultyLabels,
    holdoutDigests: [],
    tuningDigests: [],
    evidenceRequirements: {
      requireTokens: false,
      requireCost: false,
      requireElapsedMs: false,
      requireConfinement: false,
      minCleanControls: 1,
      minDefectiveCases: 1
    },
    skillVersions: { 'mstack-benchmark': '0.1.1' }
  };
}

test('Expose opt-in modes and preserve scoring', () => {
  const skillSourceDir = process.env.MSTACK_BENCHMARK_SKILL_DIR
    ? path.resolve(process.env.MSTACK_BENCHMARK_SKILL_DIR)
    : DEFAULT_SKILL_DIR;
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-benchmark-optin-')));

  try {
    // 1. Copy only the skill folder (no evals, no helper skills) and verify byte-identical scoring,
    // untouched input, zero external client calls and zero history written.
    const standaloneSkillDir = path.join(tmpDir, 'standalone-skill');
    fs.cpSync(skillSourceDir, standaloneSkillDir, { recursive: true });
    fs.rmSync(path.join(standaloneSkillDir, 'evals'), { recursive: true, force: true });

    const scoreHome = path.join(tmpDir, 'score-home');
    fs.mkdirSync(scoreHome, { recursive: true });

    const sentinelBin = path.join(tmpDir, 'sentinel-bin');
    const sentinelLog = path.join(tmpDir, 'client-calls.log');
    fs.mkdirSync(sentinelBin, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      const binPath = path.join(sentinelBin, cliName);
      fs.writeFileSync(
        binPath,
        `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const standaloneExample = path.join(standaloneSkillDir, 'examples/reviews.json');
    const exampleHashBefore = sha256File(standaloneExample);

    for (const format of ['json', 'markdown']) {
      const baseline = spawnSync(
        process.execPath,
        ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', format],
        { cwd: skillSourceDir, encoding: 'utf8' }
      );
      assert.equal(baseline.status, 0, baseline.stderr);

      const isolated = spawnSync(
        process.execPath,
        ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', format],
        {
          cwd: standaloneSkillDir,
          env: {
            PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
            HOME: scoreHome,
            USERPROFILE: scoreHome
          },
          encoding: 'utf8'
        }
      );
      assert.equal(isolated.status, 0, isolated.stderr);
      assert.equal(isolated.stdout, baseline.stdout, `Standalone ${format} score output must be byte-identical`);
    }

    assert.equal(sha256File(standaloneExample), exampleHashBefore, 'Example input bytes must stay untouched');
    assert.equal(fs.existsSync(sentinelLog), false, 'Scoring must never invoke external reviewer clients');
    assert.equal(fs.existsSync(path.join(scoreHome, '.mstack')), false, 'Scoring must never create history under HOME');

    // 2. Symlink install of the skill folder preserves byte-identical scoring and supports 1B CLI preview.
    const symlinkSkillDir = path.join(tmpDir, 'symlink-skill');
    fs.symlinkSync(standaloneSkillDir, symlinkSkillDir, 'dir');

    const symlinkScore = spawnSync(
      process.execPath,
      [path.join(symlinkSkillDir, 'scripts/score.mjs'), '--case', '01-boundary-conditions', '--reviews', path.join(symlinkSkillDir, 'examples/reviews.json'), '--format', 'json'],
      {
        cwd: tmpDir,
        env: {
          PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
          HOME: scoreHome,
          USERPROFILE: scoreHome
        },
        encoding: 'utf8'
      }
    );
    const baselineJson = spawnSync(
      process.execPath,
      ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'json'],
      { cwd: skillSourceDir, encoding: 'utf8' }
    );
    assert.equal(symlinkScore.status, 0, symlinkScore.stderr);
    assert.equal(symlinkScore.stdout, baselineJson.stdout, 'Symlink install must produce byte-identical score output');
    assert.equal(fs.existsSync(path.join(scoreHome, '.mstack')), false, 'Symlink scoring must not write history');

    const previewReqPath = path.join(tmpDir, 'symlink-preview.json');
    fs.writeFileSync(previewReqPath, `${JSON.stringify(makeMinimalReplayRequest('proj-symlink'), null, 2)}\n`);
    const symlinkPreview = spawnSync(
      process.execPath,
      [path.join(symlinkSkillDir, 'scripts/run.mjs'), 'preview', previewReqPath],
      { cwd: symlinkSkillDir, env: { ...process.env, HOME: scoreHome }, encoding: 'utf8' }
    );
    assert.equal(symlinkPreview.status, 0, symlinkPreview.stderr);
    const previewObj = JSON.parse(symlinkPreview.stdout);
    assert.match(previewObj.termsDigest, /^[a-f0-9]{64}$/);
    assert.equal(fs.existsSync(path.join(scoreHome, '.mstack')), false, 'Preview must not create history under HOME');

    // 3. Missing Node check runs the actual shipped SKILL.md commands via an absolute POSIX shell
    // with empty PATH and confirms exit 127, empty stdout and no .mstack created.
    const shellPath = ['/bin/sh', '/usr/bin/sh', '/bin/bash'].find((p) => fs.existsSync(p));
    assert.ok(shellPath && path.isAbsolute(shellPath), 'An absolute POSIX shell is required for empty-PATH test');
    const emptyBin = path.join(tmpDir, 'no-node-bin');
    const missingNodeHome = path.join(tmpDir, 'no-node-home');
    fs.mkdirSync(emptyBin, { recursive: true });
    fs.mkdirSync(missingNodeHome, { recursive: true });
    const shellSanity = spawnSync(shellPath, ['-c', 'true'], {
      cwd: tmpDir,
      env: { PATH: emptyBin, HOME: missingNodeHome },
      encoding: 'utf8'
    });
    assert.equal(shellSanity.error, undefined, 'Absolute shell must execute cleanly with empty PATH');
    assert.equal(shellSanity.status, 0, 'Absolute shell sanity check must exit 0');

    const standaloneSkillMd = readText(path.join(standaloneSkillDir, 'SKILL.md'));
    const shippedScoreTemplate = standaloneSkillMd.match(
      /node "<skill-folder>\/scripts\/score\.mjs" --case <caseId> --reviews "<path>" --format <markdown\|json>/
    )?.[0];
    assert.ok(shippedScoreTemplate, 'SKILL.md must ship the score.mjs command template');
    const shippedScoreCmd = shippedScoreTemplate
      .replace('<skill-folder>', standaloneSkillDir)
      .replace('<caseId>', '01-boundary-conditions')
      .replace('<path>', standaloneExample)
      .replace('<markdown|json>', 'json');

    const shippedPreviewTemplate = standaloneSkillMd.match(
      /node scripts\/run\.mjs preview "<abs-request\.json>"/
    )?.[0];
    assert.ok(shippedPreviewTemplate, 'SKILL.md must ship the run.mjs preview command template');
    const shippedPreviewCmd = shippedPreviewTemplate.replace('<abs-request.json>', previewReqPath);

    // Positive control: the extracted shipped command succeeds when Node is on PATH.
    const shippedWithNode = spawnSync(shellPath, ['-c', shippedScoreCmd], {
      cwd: tmpDir,
      env: { PATH: path.dirname(process.execPath), HOME: missingNodeHome, USERPROFILE: missingNodeHome },
      encoding: 'utf8'
    });
    assert.equal(shippedWithNode.error, undefined);
    assert.equal(shippedWithNode.status, 0, shippedWithNode.stderr);
    assert.equal(shippedWithNode.stdout, baselineJson.stdout);
    assert.equal(fs.existsSync(path.join(missingNodeHome, '.mstack')), false);

    // With Node missing from PATH, both shipped commands fail closed with exit 127 and create no .mstack.
    for (const [label, cmd, cwd] of [
      ['score.mjs', shippedScoreCmd, tmpDir],
      ['run.mjs preview', shippedPreviewCmd, standaloneSkillDir]
    ]) {
      const missingNodeRes = spawnSync(shellPath, ['-c', cmd], {
        cwd,
        env: { PATH: emptyBin, HOME: missingNodeHome, USERPROFILE: missingNodeHome },
        encoding: 'utf8'
      });
      assert.equal(missingNodeRes.error, undefined, `${label}: absolute shell must spawn without ENOENT`);
      assert.equal(missingNodeRes.status, 127, `${label}: shipped command with missing node must exit 127`);
      assert.equal(missingNodeRes.stdout, '', `${label}: shipped command with missing node must emit no stdout`);
      assert.equal(fs.existsSync(path.join(missingNodeHome, '.mstack')), false, `${label}: missing node must create no .mstack`);
    }

    // 4. Missing live helpers: standalone skill copy runs offline replay and history management without helpers or clients.
    const replayHome = path.join(tmpDir, 'replay-home');
    fs.mkdirSync(replayHome, { recursive: true });
    const replayEnv = {
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
      HOME: replayHome,
      USERPROFILE: replayHome
    };
    const startRes = spawnSync(
      process.execPath,
      ['scripts/run.mjs', 'start', previewReqPath, previewObj.termsDigest],
      { cwd: standaloneSkillDir, env: replayEnv, encoding: 'utf8' }
    );
    assert.equal(startRes.status, 0, startRes.stderr);
    const started = JSON.parse(startRes.stdout);
    const nextRes = spawnSync(
      process.execPath,
      ['scripts/dispatch.mjs', 'proj-symlink', started.runId, String(started.revision), 'next', previewReqPath],
      { cwd: standaloneSkillDir, env: replayEnv, encoding: 'utf8' }
    );
    assert.equal(nextRes.status, 0, nextRes.stderr);
    const claimed = JSON.parse(nextRes.stdout);
    const submitRes = spawnSync(
      process.execPath,
      ['scripts/submit.mjs', 'proj-symlink', started.runId, String(claimed.revision), claimed.key, previewReqPath, 'REPLAY'],
      { cwd: standaloneSkillDir, env: replayEnv, encoding: 'utf8' }
    );
    assert.equal(submitRes.status, 0, submitRes.stderr);
    const listRes = spawnSync(
      process.execPath,
      ['scripts/manage.mjs', 'proj-symlink', 'list'],
      { cwd: standaloneSkillDir, env: replayEnv, encoding: 'utf8' }
    );
    assert.equal(listRes.status, 0, listRes.stderr);
    assert.equal(JSON.parse(listRes.stdout).runs.length, 1);
    const compareRes = spawnSync(
      process.execPath,
      ['scripts/compare-cli.mjs', 'proj-symlink', started.runId, 'json'],
      { cwd: standaloneSkillDir, env: replayEnv, encoding: 'utf8' }
    );
    assert.equal(compareRes.status, 1, 'Incomplete replay comparison must exit 1');
    assert.equal(JSON.parse(compareRes.stdout).verdict, 'inconclusive');
    assert.equal(fs.existsSync(sentinelLog), false, 'Offline replay without helpers must never call clients');

    // 5. SKILL.md host table, opt-in mode routes, refusal for ambiguous/arbitrary reviews, and check-skill compliance.
    const skillText = readText(path.join(skillSourceDir, 'SKILL.md'));
    const skillBody = skillText.slice(skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)?.[0].length ?? 0);
    assert.ok(Buffer.byteLength(skillBody, 'utf8') <= 24000, 'mstack-benchmark SKILL.md body must stay within 24,000 bytes');
    assert.match(skillText, /\ndescription:\s*Use when /);
    assert.match(skillText, /matched.*benchmark|compare.*review configuration/i, 'SKILL.md description/body must expose matched benchmark mode');
    assert.match(skillText, /history/i, 'SKILL.md must expose local history management mode');

    // Host table specifies command role and native permission flow for home writes across all three hosts.
    const hostTable = skillText.split(/\r?\n## Host tools\r?\n/)[1]?.split(/\r?\n## /)[0] ?? '';
    assert.match(hostTable, /Claude Code/);
    assert.match(hostTable, /Codex/);
    assert.match(hostTable, /Antigravity/);
    assert.match(hostTable, /Running a command/i);
    assert.match(hostTable, /Home.*write|storage.*permission|permission.*home/i, 'Host table must specify native permission flow for home writes');
    assert.match(skillText, /blocked: storage not writable/, 'SKILL.md must preserve home-write denial as blocked: storage not writable');

    // Explicit routing in Step 1 to all three modes: supplied-score route, authorized comparison route, and management route.
    const stepsSection = skillText.split(/\r?\n## Steps\r?\n/)[1]?.split(/\r?\n## Never\r?\n/)[0] ?? '';
    const step1Match = stepsSection.match(/(?:^|\r?\n)(1\.\s+[\s\S]*?)(?=\r?\n2\.\s+)/);
    assert.ok(step1Match, 'SKILL.md must contain numbered Step 1 routing');
    const step1Text = step1Match[1];
    assert.match(
      step1Text,
      /Supplied-review scoring[^\n]*references\/scoring\.md[^\n]*steps 2 through 6/i,
      'SKILL.md Step 1 must explicitly route supplied-review scoring to references/scoring.md and steps 2 through 6'
    );
    assert.match(
      step1Text,
      /Explicit matched review benchmark[^\n]*references\/execution\.md/i,
      'SKILL.md Step 1 must explicitly route matched review benchmarks to references/execution.md'
    );
    assert.match(
      step1Text,
      /Local history management[^\n]*scripts\/manage\.mjs/i,
      'SKILL.md Step 1 must explicitly route local history management to scripts/manage.mjs'
    );
    assert.match(skillText, /scripts\/score\.mjs/);
    assert.match(skillText, /references\/scoring\.md/);
    assert.match(skillText, /references\/execution\.md/, 'SKILL.md must route authorized matched comparisons to references/execution.md');
    assert.match(skillText, /scripts\/run\.mjs/, 'SKILL.md must reference scripts/run.mjs');
    assert.match(skillText, /scripts\/dispatch\.mjs/, 'SKILL.md must reference scripts/dispatch.mjs');
    assert.match(skillText, /scripts\/submit\.mjs/, 'SKILL.md must reference scripts/submit.mjs');
    assert.match(skillText, /scripts\/compare-cli\.mjs/, 'SKILL.md must reference scripts/compare-cli.mjs');
    assert.match(skillText, /scripts\/manage\.mjs/, 'SKILL.md must route local history management to scripts/manage.mjs');
    assert.match(skillText, /mstack-vendors/, 'SKILL.md must name mstack-vendors for live mode');
    assert.match(skillText, /mstack-best-model-for/, 'SKILL.md must name mstack-best-model-for for live mode');
    assert.match(skillText, /mstack-code-review/, 'SKILL.md must name mstack-code-review when refusing arbitrary reviews');
    assert.match(skillText, /without loading it|never load/i, 'SKILL.md must name mstack-code-review without loading it');
    assert.match(skillText, /16\s*MiB/i, 'SKILL.md should document the 16 MiB history snapshot bound');
    assert.match(skillText, /attest-terminated/i, 'SKILL.md must document live termination attestation');

    // Installed skill must be self-contained for prose-only matched benchmarks and history commands
    // without guessing closed-schema fields or reading outside the skill folder.
    for (const requiredSchemaToken of [
      'schemaVersion',
      'explicitFull',
      'configurations',
      'roster',
      'difficultyLabels',
      'holdoutDigests',
      'tuningDigests',
      'holdoutAttestation',
      'evidenceRequirements',
      'skillVersions',
      'executionLayout',
      'maxCalls'
    ]) {
      assert.ok(
        skillText.includes(requiredSchemaToken),
        `Installed SKILL.md must define Request JSON field "${requiredSchemaToken}"`
      );
    }
    assert.match(
      skillText,
      /compare-cli\.mjs\s+<project>\s+<runId>\s+<json\|markdown>|compare-cli\.mjs\s+PROJECT\s+RUN\s+FORMAT/,
      'Installed SKILL.md must document exact compare-cli.mjs PROJECT RUN FORMAT syntax'
    );
    assert.match(
      skillText,
      /manage\.mjs\s+(?:<project>|PROJECT)\s+list\b/i,
      'Installed SKILL.md must document exact manage.mjs subcommand syntax'
    );
    assert.match(
      skillText,
      /delete\s+(?:<runId>|RUN)\s+(?:<revision>|REV)\s+\[(?:confirm|CONFIRM)\]/,
      'Installed SKILL.md must document exact manage.mjs delete syntax'
    );
    assert.match(
      skillText,
      /prune\s+(?:<keep>|KEEP)\s+(?:<revision>|REV)\s+\[(?:confirm|CONFIRM)\]/,
      'Installed SKILL.md must document exact manage.mjs prune syntax'
    );
    assert.match(
      skillText,
      /unlock\s+(?:<lockId>|LOCKID)\s+(?:<revision>|REV)\s+\[(?:confirm|CONFIRM)\]/,
      'Installed SKILL.md must document exact manage.mjs unlock syntax'
    );
    assert.match(
      skillText,
      /prose|without a (?:supplied |ready )?(?:Request )?JSON/i,
      'Installed SKILL.md must distinguish supplied Request JSON files from prose benchmark requests'
    );
    assert.match(
      skillText,
      /defaults?[^\n]*Quick[^\n]*replay/i,
      'Installed SKILL.md must state defaults for an unspecified prose benchmark (Quick, replay, never automatic Full)'
    );
    assert.match(
      skillText,
      /loop|until[^\n]*`?key`?\s+is\s+`?null`?|update[^\n]*`?revision`?/i,
      'Installed SKILL.md must document the per-slot completion loop updating revision until key is null'
    );

    // Prose-only regression: follow the installed skill's pointer to the runnable Quick Request JSON
    // (no external request scaffold, no README) and execute preview, start, all 10 replay slots, compare and manage.
    const installedSkillText = readText(path.join(standaloneSkillDir, 'SKILL.md'));
    assert.match(installedSkillText, /read the runnable Quick replay sample under `Submitting and replay rehearsal` in `references\/execution\.md`/);
    const execution = readText(path.join(standaloneSkillDir, 'references/execution.md'));
    const replay = execution.split('## Submitting and replay rehearsal')[1]?.split(/\r?\n## /)[0];
    const sample = replay?.match(/Runnable Quick replay sample[^\n]*\r?\n\r?\n```json\r?\n([\s\S]*?)```/);
    assert.ok(sample, 'Installed execution.md must ship a runnable Quick Request JSON sample');
    const skillSampleReq = JSON.parse(sample[1]);
    assert.equal(skillSampleReq.schemaVersion, 1);
    assert.equal(skillSampleReq.preset, 'Quick');
    assert.equal(skillSampleReq.source, 'replay');
    assert.equal(skillSampleReq.explicitFull, false);

    const proseHome = path.join(tmpDir, 'prose-sample-home');
    fs.mkdirSync(proseHome, { recursive: true });
    const proseReqPath = path.join(tmpDir, 'prose-synthesized-request.json');
    fs.writeFileSync(proseReqPath, `${JSON.stringify(skillSampleReq, null, 2)}\n`);
    const proseEnv = {
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
      HOME: proseHome,
      USERPROFILE: proseHome
    };
    const prosePrevRes = spawnSync(
      process.execPath,
      ['scripts/run.mjs', 'preview', proseReqPath],
      { cwd: standaloneSkillDir, env: proseEnv, encoding: 'utf8' }
    );
    assert.equal(prosePrevRes.status, 0, `Installed execution.md sample failed preview: ${prosePrevRes.stderr}`);
    const prosePrev = JSON.parse(prosePrevRes.stdout);
    const proseStartRes = spawnSync(
      process.execPath,
      ['scripts/run.mjs', 'start', proseReqPath, prosePrev.termsDigest],
      { cwd: standaloneSkillDir, env: proseEnv, encoding: 'utf8' }
    );
    assert.equal(proseStartRes.status, 0, proseStartRes.stderr);
    const proseStarted = JSON.parse(proseStartRes.stdout);
    let proseRev = proseStarted.revision;
    let proseSlots = 0;
    while (true) {
      const nRes = spawnSync(
        process.execPath,
        ['scripts/dispatch.mjs', skillSampleReq.project, proseStarted.runId, String(proseRev), 'next', proseReqPath],
        { cwd: standaloneSkillDir, env: proseEnv, encoding: 'utf8' }
      );
      assert.equal(nRes.status, 0, nRes.stderr);
      const nObj = JSON.parse(nRes.stdout);
      if (nObj.key === null) break;
      const sRes = spawnSync(
        process.execPath,
        ['scripts/submit.mjs', skillSampleReq.project, proseStarted.runId, String(nObj.revision), nObj.key, proseReqPath, 'REPLAY'],
        { cwd: standaloneSkillDir, env: proseEnv, encoding: 'utf8' }
      );
      assert.equal(sRes.status, 0, sRes.stderr);
      proseRev = JSON.parse(sRes.stdout).revision;
      proseSlots += 1;
    }
    assert.equal(proseSlots, 10, 'Installed execution.md Quick sample must complete all 10 replay slots');
    const proseCompareRes = spawnSync(
      process.execPath,
      ['scripts/compare-cli.mjs', skillSampleReq.project, proseStarted.runId, 'json'],
      { cwd: standaloneSkillDir, env: proseEnv, encoding: 'utf8' }
    );
    assert.equal(proseCompareRes.status, 1, 'Replay comparison must exit 1 (inconclusive)');
    const proseComp = JSON.parse(proseCompareRes.stdout);
    assert.equal(proseComp.coverage.observedSlots, 10);
    assert.equal(proseComp.coverage.rescoring.allIdentical, true);
    const proseManageList = spawnSync(
      process.execPath,
      ['scripts/manage.mjs', skillSampleReq.project, 'list'],
      { cwd: standaloneSkillDir, env: proseEnv, encoding: 'utf8' }
    );
    assert.equal(proseManageList.status, 0, proseManageList.stderr);
    assert.equal(fs.existsSync(sentinelLog), false, 'Prose-only Quick replay sample must never launch clients');

    // Never expose vendor CLI flags or actual model names in SKILL.md.
    const forbiddenDocPatterns = [
      /\b(?:claude-(?:opus|sonnet|haiku)|gpt-[45]|gemini-[234]|o[134]-mini)\b/i,
      /\b(?:claude\s+-p|codex\s+exec|agy\s+-p|--print|--output-format)\b/
    ];
    for (const pat of forbiddenDocPatterns) {
      assert.doesNotMatch(skillText, pat, `SKILL.md must not expose ${pat}`);
      assert.doesNotMatch(sample[1], pat, `The replay sample must not expose ${pat}`);
    }

    const checkSkillScript = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/check-skill.mjs');
    for (const skillDirToCheck of [
      skillSourceDir,
      path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto')
    ]) {
      const checkRes = spawnSync(process.execPath, [checkSkillScript, skillDirToCheck], { encoding: 'utf8' });
      assert.equal(checkRes.status, 0, `check-skill.mjs failed for ${skillDirToCheck}:\n${checkRes.stdout}${checkRes.stderr}`);
    }

    // 6. Ambiguous / ordinary review requests stay routed to mstack-code-review in mstack-auto,
    // while explicit matched benchmark and history requests route to mstack-benchmark.
    const autoSkill = readText(path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'));
    const routingSection = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
    const codeReviewRow = routingSection.split('\n').find((line) => line.includes('`mstack-code-review`'));
    const benchmarkRow = routingSection.split('\n').find((line) => line.includes('`mstack-benchmark`'));
    assert.ok(codeReviewRow, 'mstack-auto must keep mstack-code-review row');
    assert.ok(benchmarkRow, 'mstack-auto must keep mstack-benchmark row');
    assert.match(codeReviewRow, /review code|uncommitted changes|pull request/i);
    assert.match(benchmarkRow, /matched.*benchmark|compare.*review/i, 'mstack-auto benchmark row must cover explicit matched review benchmarks');
    assert.match(benchmarkRow, /history/i, 'mstack-auto benchmark row must cover benchmark history');
    assert.match(benchmarkRow, /mstack-code-review/, 'mstack-auto benchmark row must distinguish ordinary reviews handled by mstack-code-review');

    // 7. Scoped history isolation across independent projects + root-safe storage denial.
    const scopedHome = path.join(tmpDir, 'scoped-home');
    fs.mkdirSync(scopedHome, { recursive: true });
    const reqA = path.join(tmpDir, 'req-a.json');
    const reqB = path.join(tmpDir, 'req-b.json');
    fs.writeFileSync(reqA, `${JSON.stringify(makeMinimalReplayRequest('proj-alpha'), null, 2)}\n`);
    fs.writeFileSync(reqB, `${JSON.stringify(makeMinimalReplayRequest('proj-beta'), null, 2)}\n`);
    const prevA = JSON.parse(
      spawnSync(process.execPath, ['scripts/run.mjs', 'preview', reqA], {
        cwd: standaloneSkillDir,
        env: { ...process.env, HOME: scopedHome },
        encoding: 'utf8'
      }).stdout
    );
    const prevB = JSON.parse(
      spawnSync(process.execPath, ['scripts/run.mjs', 'preview', reqB], {
        cwd: standaloneSkillDir,
        env: { ...process.env, HOME: scopedHome },
        encoding: 'utf8'
      }).stdout
    );
    const startA = JSON.parse(
      spawnSync(process.execPath, ['scripts/run.mjs', 'start', reqA, prevA.termsDigest], {
        cwd: standaloneSkillDir,
        env: { ...process.env, HOME: scopedHome },
        encoding: 'utf8'
      }).stdout
    );
    const startB = JSON.parse(
      spawnSync(process.execPath, ['scripts/run.mjs', 'start', reqB, prevB.termsDigest], {
        cwd: standaloneSkillDir,
        env: { ...process.env, HOME: scopedHome },
        encoding: 'utf8'
      }).stdout
    );
    assert.ok(startA.runId && startB.runId);
    const snapBPath = path.join(scopedHome, '.mstack/benchmark/v1/proj-beta/project.json');
    const snapBBefore = fs.readFileSync(snapBPath);
    const delA = spawnSync(
      process.execPath,
      ['scripts/manage.mjs', 'proj-alpha', 'delete', startA.runId, String(startA.revision), startA.runId],
      { cwd: standaloneSkillDir, env: { ...process.env, HOME: scopedHome }, encoding: 'utf8' }
    );
    assert.equal(delA.status, 0, delA.stderr);
    assert.deepEqual(fs.readFileSync(snapBPath), snapBBefore, 'Deleting a run in proj-alpha must leave proj-beta untouched');

    // Root-safe storage denial check via preload EACCES.
    const denyPreload = path.join(tmpDir, 'deny-home-write.mjs');
    const projBDir = path.join(scopedHome, '.mstack/benchmark/v1/proj-beta');
    fs.writeFileSync(
      denyPreload,
      [
        "import fs from 'node:fs';",
        `const blockedPrefix = ${JSON.stringify(projBDir)};`,
        'const origOpen = fs.openSync;',
        'fs.openSync = function patchedOpenSync(filePath, flags, mode) {',
        '  const s = String(filePath);',
        '  if (s.startsWith(blockedPrefix) && (s.endsWith(".lock.guard") || s.includes(".tmp."))) {',
        '    const err = new Error("EACCES: permission denied");',
        '    err.code = "EACCES";',
        '    throw err;',
        '  }',
        '  return origOpen.call(this, filePath, flags, mode);',
        '};',
        ''
      ].join('\n')
    );
    const deniedWrite = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(denyPreload).href, 'scripts/run.mjs', 'start', reqB, prevB.termsDigest],
      { cwd: standaloneSkillDir, env: { ...process.env, HOME: scopedHome }, encoding: 'utf8' }
    );
    assert.equal(deniedWrite.status, 1, 'Denied home write must exit 1');
    assert.match(deniedWrite.stderr, /blocked: storage not writable/);
    assert.deepEqual(fs.readFileSync(snapBPath), snapBBefore, 'Denied write must preserve prior revision bytes');

    // 8. README, AGENTS, manifests and exact marketplace parity (version-independent).
    const readme = readText(path.join(REPO_ROOT, 'README.md'));
    assert.match(readme, /scripts\/run\.mjs preview/, 'README must document runnable benchmark preview command');
    assert.match(readme, /scripts\/manage\.mjs/, 'README must document local history management');
    assert.match(readme, /rollback/i, 'README must document rollback steps');
    assert.match(readme, /\.mstack\/benchmark\/v1/, 'README must document private local storage scope');
    assert.match(readme, /16\s*MiB/i, 'README must document the 16 MiB history snapshot bound');
    assert.match(readme, /hard link|hard-link/i, 'README must document local pack hard-link rejection');

    // README bash blocks in the benchmark modes section must pass `bash -n`, use quoted variables,
    // gate approval and mutations, loop over per-slot revisions, tolerate compare-cli exit 1,
    // and avoid automated destructive mutations.
    const benchmarkReadmeSection = readme.split('### Benchmark modes, local history and rollback')[1]?.split(/\r?\n## /)[0] ?? '';
    const readmeBashBlocks = [...benchmarkReadmeSection.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
    assert.ok(readmeBashBlocks.length >= 2, 'README benchmark section must contain runnable Quick and history bash blocks');
    const bashPath = fs.existsSync('/bin/bash') ? '/bin/bash' : '/usr/bin/env';
    for (let i = 0; i < readmeBashBlocks.length; i += 1) {
      const syntaxRes = spawnSync(
        bashPath,
        bashPath.endsWith('bash') ? ['-n'] : ['bash', '-n'],
        { input: readmeBashBlocks[i], encoding: 'utf8' }
      );
      assert.equal(syntaxRes.error, undefined, `README bash block ${i + 1} failed to spawn bash -n`);
      assert.equal(
        syntaxRes.status,
        0,
        `README bash block ${i + 1} failed bash -n:\n${syntaxRes.stderr}`
      );
    }
    const quickBash = readmeBashBlocks[0];
    const manageBash = readmeBashBlocks[1];
    const bashArgs = bashPath.endsWith('bash') ? [] : ['bash'];

    // Both README blocks must be wrapped in subshells with set -eu so pasting never exits the caller's shell.
    for (const [label, block] of [
      ['Quick', quickBash],
      ['history', manageBash]
    ]) {
      assert.match(block.trim(), /^\(\r?\n[\s\S]*\r?\n\)$/, `README ${label} block must be wrapped in a subshell`);
      assert.match(block, /^\(\r?\n\s*set -eu\b/, `README ${label} block must set -eu inside its subshell`);
    }
    assert.match(quickBash, /APPROVED_DIGEST/, 'README Quick block must tie approval to the exact preview digest');
    assert.doesNotMatch(quickBash, /APPROVED:-no.*"yes"/, 'README Quick block must not use unpinned APPROVED=yes');
    assert.match(quickBash, /Quick/, 'README Quick block must guard for Quick preset only');
    assert.match(quickBash, /replay/, 'README Quick block must guard for replay source only');
    assert.match(quickBash, /while|for\b/, 'README Quick block must loop across slots updating revision');
    assert.match(quickBash, /compare-cli\.mjs[^\n]*"\$PROJECT"\s+"\$RUN_ID"\s+(?:markdown|json|"\$FORMAT")/, 'README Quick block must invoke compare-cli.mjs with quoted variables');
    assert.match(quickBash, /\|\|\s*compare_status=\$\?|status=0;\s*node scripts\/compare-cli\.mjs|compare_exit=/, 'README Quick block must tolerate compare-cli.mjs exit 1');
    assert.match(manageBash, /manage\.mjs[^\n]*"\$PROJECT"\s+list/);
    assert.match(manageBash, /manage\.mjs[^\n]*"\$PROJECT"\s+show\s+"\$RUN_ID"/);
    assert.match(manageBash, /manage\.mjs[^\n]*"\$PROJECT"\s+export/);
    assert.doesNotMatch(manageBash, /run-example|lock-example|REV="\$\{REV:-1\}"/, 'README history block must derive RUN_ID and REV from list instead of invalid placeholder defaults');
    const activeManageLines = manageBash
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    assert.doesNotMatch(
      activeManageLines,
      /manage\.mjs[^\n]*\bunlock\b/,
      'README history block must keep unlock commented out when no lock is present'
    );
    assert.match(
      manageBash,
      /^\s*#[^\n]*manage\.mjs[^\n]*\bunlock\b/m,
      'README history block must include unlock as a commented example'
    );
    assert.doesNotMatch(
      manageBash,
      /manage\.mjs[^\n]*(?:delete|prune|unlock)\s+\S+\s+\S+\s+"?\$(?:CONFIRM|RUN_ID|LOCK_ID)/,
      'README history block must keep destructive mutations preview-only (no automated confirmation token)'
    );
    assert.doesNotMatch(
      manageBash,
      /delete\s+"\$RUN_ID"\s+"\$REV"\s*\|\|\s*(?:echo|true)\b/,
      'README history block must not swallow non-blocked delete errors with a blanket || echo'
    );
    assert.doesNotMatch(
      benchmarkReadmeSection,
      /delete\s+`?<HOME>\/\.mstack\/benchmark\/v1\/<project>`?/i,
      'README rollback advice must not instruct deleting the whole project directory'
    );
    assert.match(
      benchmarkReadmeSection,
      /never auto-delete/i,
      'README rollback advice must forbid auto-deleting stored history'
    );
    assert.match(
      benchmarkReadmeSection,
      /To roll back[\s\S]*manage\.mjs[^\n]*delete[\s\S]*confirm/i,
      'README rollback advice must direct readers to preview then user-confirmed scoped manage.mjs actions'
    );

    // Execute the README Quick JSON + bash procedure end-to-end against standaloneSkillDir in a temp HOME
    // using plain `bash` (no `-eu` harness).
    const readmeJsonBlocks = [...benchmarkReadmeSection.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
    assert.ok(readmeJsonBlocks.length >= 1, 'README benchmark section must contain a Request JSON example');
    const readmeReqPath = path.join(tmpDir, 'readme-request.json');
    fs.writeFileSync(readmeReqPath, readmeJsonBlocks[0]);
    const readmeHome = path.join(tmpDir, 'readme-run-home');
    fs.mkdirSync(readmeHome, { recursive: true });
    const readmeBaseEnv = {
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      HOME: readmeHome,
      USERPROFILE: readmeHome
    };

    // 1) Interactive paste safety: unset APPROVED_DIGEST stops the subshell without killing the outer shell.
    const readmeOuterAliveRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: `${quickBash}\necho OUTER_SHELL_ALIVE\n`,
        env: { ...readmeBaseEnv, REQ: readmeReqPath },
        encoding: 'utf8'
      }
    );
    assert.equal(readmeOuterAliveRes.status, 0, `Outer shell died on unapproved README Quick paste:\n${readmeOuterAliveRes.stderr}`);
    assert.match(readmeOuterAliveRes.stdout, /OUTER_SHELL_ALIVE/, 'Unapproved README Quick block must not exit the outer shell');
    assert.match(readmeOuterAliveRes.stdout, /"termsDigest":/, 'Unapproved README Quick block must still print the preview');
    assert.equal(fs.existsSync(path.join(readmeHome, '.mstack')), false, 'Unapproved README Quick run must write no history');

    // 2) Standalone unapproved run exits 1 and writes no history; extract exact preview digest.
    const readmeUnapprovedRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: quickBash,
        env: { ...readmeBaseEnv, REQ: readmeReqPath },
        encoding: 'utf8'
      }
    );
    assert.equal(readmeUnapprovedRes.status, 1, 'README Quick bash procedure must exit 1 when APPROVED_DIGEST is unset');
    assert.equal(fs.existsSync(path.join(readmeHome, '.mstack')), false, 'Unapproved README Quick run must write no history');
    const readmePreviewObj = JSON.parse(readmeUnapprovedRes.stdout);
    assert.match(readmePreviewObj.termsDigest, /^[a-f0-9]{64}$/);

    // 3) Wrong digest is rejected and writes no history.
    const readmeWrongDigestRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: quickBash,
        env: { ...readmeBaseEnv, REQ: readmeReqPath, APPROVED_DIGEST: '0'.repeat(64) },
        encoding: 'utf8'
      }
    );
    assert.equal(readmeWrongDigestRes.status, 1, 'README Quick block must reject mismatched APPROVED_DIGEST');
    assert.equal(fs.existsSync(path.join(readmeHome, '.mstack')), false);

    // 4) Failed preview stops immediately via internal set -eu (no carry-on to start).
    const readmeBadReqRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: quickBash,
        env: {
          ...readmeBaseEnv,
          REQ: path.join(tmpDir, 'nonexistent-readme-request.json'),
          APPROVED_DIGEST: readmePreviewObj.termsDigest
        },
        encoding: 'utf8'
      }
    );
    assert.notEqual(readmeBadReqRes.status, 0, 'Bad REQ path must fail inside subshell set -eu');
    assert.doesNotMatch(readmeBadReqRes.stderr, /Usage: run\.mjs|termsDigest mismatch/i, 'Failed preview must not carry on to start');
    assert.equal(fs.existsSync(path.join(readmeHome, '.mstack')), false);

    // 5) Non-Quick or live request is refused even with its exact matching preview digest.
    const liveReqObj = { ...JSON.parse(readmeJsonBlocks[0]), source: 'live' };
    const liveReadmeReqPath = path.join(tmpDir, 'readme-live-request.json');
    fs.writeFileSync(liveReadmeReqPath, `${JSON.stringify(liveReqObj, null, 2)}\n`);
    const liveReadmePrev = JSON.parse(
      spawnSync(process.execPath, ['scripts/run.mjs', 'preview', liveReadmeReqPath], {
        cwd: standaloneSkillDir,
        env: readmeBaseEnv,
        encoding: 'utf8'
      }).stdout
    );
    const readmeLiveRefusedRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: quickBash,
        env: { ...readmeBaseEnv, REQ: liveReadmeReqPath, APPROVED_DIGEST: liveReadmePrev.termsDigest },
        encoding: 'utf8'
      }
    );
    assert.equal(readmeLiveRefusedRes.status, 1, 'README Quick replay block must refuse live requests even with matching digest');
    assert.equal(fs.existsSync(path.join(readmeHome, '.mstack')), false);

    const stdReqObj = {
      ...JSON.parse(readmeJsonBlocks[0]),
      preset: 'Standard',
      cases: [
        { origin: 'builtin', id: '01-boundary-conditions' },
        { origin: 'builtin', id: '02-data-consistency' },
        { origin: 'builtin', id: '03-async-ordering' },
        { origin: 'builtin', id: '04-api-compatibility' },
        { origin: 'builtin', id: '05-clean-control' },
        { origin: 'historical', id: '06-pool' },
        { origin: 'historical', id: '07-round' },
        { origin: 'historical', id: '08-inventory' },
        { origin: 'historical', id: '09-copy' },
        { origin: 'historical', id: '10-phase' }
      ],
      budget: { maxCalls: 60, maxElapsedMs: null, maxTokens: null, maxCost: null },
      difficultyLabels: {
        '01-boundary-conditions': 'medium',
        '02-data-consistency': 'medium',
        '03-async-ordering': 'medium',
        '04-api-compatibility': 'medium',
        '05-clean-control': 'medium',
        '06-pool': 'medium',
        '07-round': 'medium',
        '08-inventory': 'medium',
        '09-copy': 'medium',
        '10-phase': 'medium'
      }
    };
    const stdReadmeReqPath = path.join(tmpDir, 'readme-standard-request.json');
    fs.writeFileSync(stdReadmeReqPath, `${JSON.stringify(stdReqObj, null, 2)}\n`);
    const stdReadmePrev = JSON.parse(
      spawnSync(process.execPath, ['scripts/run.mjs', 'preview', stdReadmeReqPath], {
        cwd: standaloneSkillDir,
        env: readmeBaseEnv,
        encoding: 'utf8'
      }).stdout
    );
    const readmeStdRefusedRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: quickBash,
        env: { ...readmeBaseEnv, REQ: stdReadmeReqPath, APPROVED_DIGEST: stdReadmePrev.termsDigest },
        encoding: 'utf8'
      }
    );
    assert.equal(readmeStdRefusedRes.status, 1, 'README Quick replay block must refuse Standard requests even with matching digest');
    assert.equal(fs.existsSync(path.join(readmeHome, '.mstack')), false);

    // 6) Exact matching APPROVED_DIGEST runs Quick replay end-to-end without bash -eu harness.
    const readmeRunRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: quickBash,
        env: {
          ...readmeBaseEnv,
          REQ: readmeReqPath,
          APPROVED_DIGEST: readmePreviewObj.termsDigest
        },
        encoding: 'utf8'
      }
    );
    assert.equal(readmeRunRes.status, 0, `README Quick bash procedure failed to run:\nstdout:\n${readmeRunRes.stdout}\nstderr:\n${readmeRunRes.stderr}`);
    assert.match(readmeRunRes.stdout, /inconclusive/i, 'README Quick bash run must print comparison report');
    assert.equal(fs.existsSync(sentinelLog), false, 'README Quick bash run must never launch live clients');

    // 7) Execute the README history block in a fresh plain bash shell after the Quick run;
    // it must take real RUN_ID and REV from list, succeed read-only, and leave snapshot bytes unchanged.
    const readmeSnapPath = path.join(readmeHome, '.mstack/benchmark/v1/demo-project/project.json');
    const readmeSnapBefore = fs.readFileSync(readmeSnapPath);
    const readmeManageRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: manageBash,
        env: readmeBaseEnv,
        encoding: 'utf8'
      }
    );
    assert.equal(
      readmeManageRes.status,
      0,
      `README history bash block failed to run:\nstdout:\n${readmeManageRes.stdout}\nstderr:\n${readmeManageRes.stderr}`
    );
    assert.match(readmeManageRes.stdout, /"project":\s*"demo-project"/);
    assert.match(readmeManageRes.stdout, /"action":\s*"delete"/);
    assert.match(readmeManageRes.stdout, /"action":\s*"prune"/);
    assert.match(readmeManageRes.stdout, /"preview":\s*true/);
    assert.deepEqual(fs.readFileSync(readmeSnapPath), readmeSnapBefore, 'README history block must remain read-only/preview-only');

    // 7b) Active-run regression: when the first listed run has an active attempt, delete preview
    // reports blocked: without aborting the block, prune preview still prints, and snapshot bytes stay unchanged.
    const activeHome = path.join(tmpDir, 'readme-active-home');
    fs.mkdirSync(activeHome, { recursive: true });
    const activeEnv = {
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      HOME: activeHome,
      USERPROFILE: activeHome
    };
    const activeStartRes = spawnSync(
      process.execPath,
      ['scripts/run.mjs', 'start', readmeReqPath, readmePreviewObj.termsDigest],
      { cwd: standaloneSkillDir, env: activeEnv, encoding: 'utf8' }
    );
    assert.equal(activeStartRes.status, 0, activeStartRes.stderr);
    const activeStarted = JSON.parse(activeStartRes.stdout);
    const activeNextRes = spawnSync(
      process.execPath,
      ['scripts/dispatch.mjs', 'demo-project', activeStarted.runId, String(activeStarted.revision), 'next', readmeReqPath],
      { cwd: standaloneSkillDir, env: activeEnv, encoding: 'utf8' }
    );
    assert.equal(activeNextRes.status, 0, activeNextRes.stderr);

    const activeSnapPath = path.join(activeHome, '.mstack/benchmark/v1/demo-project/project.json');
    const activeSnapBefore = fs.readFileSync(activeSnapPath);
    const activeManageRes = spawnSync(
      bashPath,
      bashArgs,
      {
        cwd: standaloneSkillDir,
        input: manageBash,
        env: activeEnv,
        encoding: 'utf8'
      }
    );
    assert.equal(
      activeManageRes.status,
      0,
      `README history block aborted on active run:\nstdout:\n${activeManageRes.stdout}\nstderr:\n${activeManageRes.stderr}`
    );
    assert.match(activeManageRes.stderr, /blocked: run /);
    assert.match(activeManageRes.stderr, /active attempt/);
    assert.match(activeManageRes.stdout, /"project":\s*"demo-project"/);
    assert.match(activeManageRes.stdout, /"action":\s*"prune"/);
    assert.match(activeManageRes.stdout, /"preview":\s*true/);
    assert.ok(
      activeManageRes.stdout.includes(activeStarted.runId),
      'Prune preview must protect and list the active run ID'
    );
    assert.doesNotMatch(activeManageRes.stdout, /"action":\s*"delete"/, 'Blocked delete preview must not emit delete preview JSON');
    assert.deepEqual(
      fs.readFileSync(activeSnapPath),
      activeSnapBefore,
      'Active-run README history block must leave snapshot bytes unchanged'
    );

    // 7c) Non-blocked delete errors (exit 2 or exit 1 without blocked: prefix) must propagate and stop before prune.
    const deleteErrShimDir = path.join(tmpDir, 'delete-error-shim');
    fs.mkdirSync(deleteErrShimDir, { recursive: true });
    fs.writeFileSync(
      path.join(deleteErrShimDir, 'node'),
      [
        '#!/usr/bin/env bash',
        'for arg in "$@"; do',
        '  if [ "$arg" = "delete" ]; then',
        '    printf "%s\\n" "$SHIM_DELETE_MSG" >&2',
        '    exit "$SHIM_DELETE_EXIT"',
        '  fi',
        'done',
        `exec ${JSON.stringify(process.execPath)} "$@"`,
        ''
      ].join('\n'),
      { mode: 0o755 }
    );
    const shimPathEnv = `${deleteErrShimDir}${path.delimiter}${readmeBaseEnv.PATH}`;
    for (const [label, exitCode, msg] of [
      ['exit 2 conflict', '2', 'Stale revision for project "demo-project"'],
      ['exit 1 non-blocked', '1', 'Unexpected failure without blocked prefix']
    ]) {
      const errPropRes = spawnSync(
        bashPath,
        bashArgs,
        {
          cwd: standaloneSkillDir,
          input: manageBash,
          env: {
            ...readmeBaseEnv,
            PATH: shimPathEnv,
            SHIM_DELETE_EXIT: exitCode,
            SHIM_DELETE_MSG: msg
          },
          encoding: 'utf8'
        }
      );
      assert.equal(
        errPropRes.status,
        Number(exitCode),
        `README history block must propagate ${label} (got ${errPropRes.status})`
      );
      assert.ok(errPropRes.stderr.includes(msg), `${label} must preserve stderr diagnostic`);
      assert.doesNotMatch(
        errPropRes.stdout,
        /"action":\s*"prune"/,
        `${label} must abort before prune preview`
      );
    }
    assert.deepEqual(fs.readFileSync(readmeSnapPath), readmeSnapBefore);

    // 8) Document the test suite minimum Node (18.18) separately from the skill runtime (18), with no skipping.
    assert.match(
      readme,
      /test suite[^\n]*Node\.js 18\.18|Node\.js 18\.18[^\n]*test/i,
      'README.md must document the test suite minimum Node.js 18.18 separately from the skill runtime'
    );
    const agents = readText(path.join(REPO_ROOT, 'AGENTS.md'));
    assert.match(agents, /`mstack-benchmark`[^\n]*matched/i, 'AGENTS.md must reflect opt-in matched benchmark mode');
    assert.match(agents, /`mstack-benchmark`[^\n]*history/i, 'AGENTS.md must reflect opt-in private local history');
    assert.match(
      agents,
      /test suite[^\n]*Node\.js 18\.18|Node\.js 18\.18[^\n]*test/i,
      'AGENTS.md must document the test suite minimum Node.js 18.18 separately from the skill runtime'
    );
    assert.doesNotMatch(
      readText(path.join(HERE, 'integration.test.mjs')),
      /allowedNodeEnvironmentFlags/,
      'integration.test.mjs must not skip --import preload checks'
    );

    for (const manifestRel of [
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.antigravity-plugin/plugin.json'
    ]) {
      const m = readJson(path.join(PLUGIN_DIR, manifestRel));
      assert.doesNotMatch(
        m.description,
        /without launching reviewers, installing dependencies or storing history/i,
        `${manifestRel} description must not carry stale 1A-only claim`
      );
      assert.match(m.description, /matched/i, `${manifestRel} description must reflect opt-in matched benchmarks`);
    }
    const claudeMarket = readJson(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'));
    const codexMarket = readJson(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'));
    const benchClaudeEntry = claudeMarket.plugins.find((p) => p.name === 'mstack-benchmark');
    assert.doesNotMatch(
      benchClaudeEntry.description,
      /without launching reviewers, installing dependencies or storing history/i,
      'Claude marketplace mstack-benchmark description must not carry stale 1A-only claim'
    );
    assert.match(benchClaudeEntry.description, /matched/i);

    const registeredIds = claudeMarket.plugins.map((p) => p.name).sort();
    assert.deepEqual(codexMarket.plugins.map((p) => p.name).sort(), registeredIds);
    assertVersionParity(REPO_ROOT, registeredIds);

    // 9. 2B review-mode packaging: copy and symlink installs run review-mode preview/start/dispatch/submit/compare,
    // unchanged mstack-auto route, mixed-project older-install warning, read-only old-history rejection, and 2B rollback guidance.
    assert.ok(
      fs.existsSync(path.join(standaloneSkillDir, 'scripts/focus-map.mjs')),
      'Standalone skill copy must include scripts/focus-map.mjs'
    );
    const execDoc = readText(path.join(standaloneSkillDir, 'references/execution.md'));
    assert.match(skillText, /mixed project|older installs/i, 'SKILL.md must warn about mixed-project older-install incompatibility');
    assert.match(execDoc, /mixed project|older installs/i, 'execution.md must warn about mixed-project older-install incompatibility');
    assert.match(execDoc, /withdraw[^\n]*recommendation[\s\S]*stop new/i, 'execution.md must include 2B rollback guidance');
    assert.match(readme, /withdraw[^\n]*recommendation[\s\S]*stop new/i, 'README.md must include 2B rollback guidance');
    assert.match(readme, /mixed project|older installs/i, 'README.md must warn about mixed-project older-install incompatibility');
    assert.match(
      benchmarkRow,
      /explicit matched review benchmark comparing two configurations/,
      'mstack-auto matched benchmark routing row must remain intact'
    );

    const rmSampleReq = {
      ...makeMinimalReplayRequest('proj-rm-pkg'),
      factor: 'review mode',
      configurations: [
        {
          id: 'cfg-general',
          label: 'General',
          reviewMode: 'general',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-v1', effort: 'medium' },
            { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-b-v1', effort: 'medium' }
          ]
        },
        {
          id: 'cfg-specialized',
          label: 'Specialized',
          reviewMode: 'specialized',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-v1', effort: 'medium' },
            { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-b-v1', effort: 'medium' }
          ]
        }
      ],
      budget: { maxCalls: 20, maxElapsedMs: null, maxTokens: null, maxCost: null },
      evidenceRequirements: {
        requireTokens: true,
        requireCost: false,
        requireElapsedMs: true,
        requireConfinement: false,
        minCleanControls: 1,
        minDefectiveCases: 5
      }
    };
    const rmReqFile = path.join(tmpDir, 'rm-pkg-request.json');
    fs.writeFileSync(rmReqFile, `${JSON.stringify(rmSampleReq, null, 2)}\n`);

    for (const [installLabel, installDir] of [
      ['copy', standaloneSkillDir],
      ['symlink', symlinkSkillDir]
    ]) {
      const rmHome = path.join(tmpDir, `rm-home-${installLabel}`);
      fs.mkdirSync(rmHome, { recursive: true });
      const rmEnv = {
        PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
        HOME: rmHome,
        USERPROFILE: rmHome
      };
      const prevRes = spawnSync(
        process.execPath,
        [path.join(installDir, 'scripts/run.mjs'), 'preview', rmReqFile],
        { cwd: installDir, env: rmEnv, encoding: 'utf8' }
      );
      assert.equal(prevRes.status, 0, `${installLabel} review-mode preview failed: ${prevRes.stderr}`);
      const prevObj = JSON.parse(prevRes.stdout);
      assert.equal(prevObj.terms.schemaVersion, 2);

      const startRes2 = spawnSync(
        process.execPath,
        [path.join(installDir, 'scripts/run.mjs'), 'start', rmReqFile, prevObj.termsDigest],
        { cwd: installDir, env: rmEnv, encoding: 'utf8' }
      );
      assert.equal(startRes2.status, 0, `${installLabel} review-mode start failed: ${startRes2.stderr}`);
      const started2 = JSON.parse(startRes2.stdout);

      const dispRes2 = spawnSync(
        process.execPath,
        [path.join(installDir, 'scripts/dispatch.mjs'), rmSampleReq.project, started2.runId, String(started2.revision), 'next', rmReqFile],
        { cwd: installDir, env: rmEnv, encoding: 'utf8' }
      );
      assert.equal(dispRes2.status, 0, `${installLabel} review-mode dispatch failed: ${dispRes2.stderr}`);
      const disp2 = JSON.parse(dispRes2.stdout);
      assert.equal(disp2.reviewers.length, 2);
      assert.ok(typeof disp2.reviewers[0].modeInstruction === 'string');

      const subRes2 = spawnSync(
        process.execPath,
        [path.join(installDir, 'scripts/submit.mjs'), rmSampleReq.project, started2.runId, String(disp2.revision), disp2.key, rmReqFile, 'REPLAY'],
        { cwd: installDir, env: rmEnv, encoding: 'utf8' }
      );
      assert.equal(subRes2.status, 0, `${installLabel} review-mode submit failed: ${subRes2.stderr}`);

      const cmpRes2 = spawnSync(
        process.execPath,
        [path.join(installDir, 'scripts/compare-cli.mjs'), rmSampleReq.project, started2.runId, 'json'],
        { cwd: installDir, env: rmEnv, encoding: 'utf8' }
      );
      assert.equal(cmpRes2.status, 1);
      assert.equal(JSON.parse(cmpRes2.stdout).schemaVersion, 2);

      // Read-only old-history compatibility: unknown v3 snapshot is rejected read-only without changing bytes.
      const v3Dir = path.join(rmHome, '.mstack/benchmark/v1/proj-old-reject');
      fs.mkdirSync(v3Dir, { recursive: true });
      const v3Path = path.join(v3Dir, 'project.json');
      const v3Bytes = Buffer.from(
        JSON.stringify({ schemaVersion: 1, project: 'proj-old-reject', revision: 1, runs: [{ schemaVersion: 3 }] })
      );
      fs.writeFileSync(v3Path, v3Bytes);
      const listV3 = spawnSync(
        process.execPath,
        [path.join(installDir, 'scripts/manage.mjs'), 'proj-old-reject', 'list'],
        { cwd: installDir, env: rmEnv, encoding: 'utf8' }
      );
      assert.equal(listV3.status, 2);
      assert.deepEqual(fs.readFileSync(v3Path), v3Bytes);
    }
    assert.equal(fs.existsSync(sentinelLog), false, 'Review-mode packaging checks must never launch live clients');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
