import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

    // 2. Three host manifests and both marketplace registries have parity at 29 plugins.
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
    assert.equal(claudeMarket.plugins.length, 29);
    assert.equal(codexMarket.plugins.length, 29);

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
      assert.equal(mstackRows.length, 29, `${host}: expected 29 mstack rows`);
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

    // 5. Skill-creator host inventories, README and AGENTS reflect 29 skills including mstack-benchmark.
    for (const hostFile of ['host-claude-code.md', 'host-codex.md', 'host-antigravity.md']) {
      const content = readText(
        path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/references', hostFile)
      );
      assert.match(content, /twenty-nine/i, `${hostFile} must list twenty-nine mstack skills`);
      assert.doesNotMatch(content, /twenty-eight/i, `${hostFile} must not say twenty-eight`);
      assert.match(content, /`mstack-benchmark`/, `${hostFile} must list mstack-benchmark`);
    }

    const readme = readText(path.join(REPO_ROOT, 'README.md'));
    assert.match(readme, /all 29 plugins/);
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
      assert.match(text, /\b29\b/, `antigravity-before-yes/${rel} must reference 29 mstack skills`);
      assert.doesNotMatch(text, /\b28\b/, `antigravity-before-yes/${rel} must not reference 28`);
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
