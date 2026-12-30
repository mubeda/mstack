// Delivery, routing, packaging, portability and compatibility tests for opt-in specialized standalone reviews (Task 3.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const codeReviewPluginDir = join(repoRoot, 'plugins', 'mstack-code-review');
const codeReviewSkillDir = join(codeReviewPluginDir, 'skills', 'mstack-code-review');
const autoPluginDir = join(repoRoot, 'plugins', 'mstack-auto');
const autoSkillDir = join(autoPluginDir, 'skills', 'mstack-auto');
const checkSkillScript = join(
  repoRoot,
  'plugins',
  'mstack-skill-creator',
  'skills',
  'mstack-skill-creator',
  'scripts',
  'check-skill.mjs',
);
const scanPrivateScript = join(
  repoRoot,
  'plugins',
  'mstack-skill-creator',
  'skills',
  'mstack-skill-creator',
  'scripts',
  'scan-private.mjs',
);

const HOST_TOOLS = [
  'AskUserQuestion',
  'codex exec',
  'claude -p',
  'opencode run',
  'cursor-agent',
  'ask_question',
  'invoke_subagent',
];
const MODEL_ID_RE = /\b(?:opus|sonnet|haiku|gpt-\d|gemini-\d|claude-opus|claude-sonnet|claude-haiku)\b/i;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const BODY_LIMIT_BYTES = 24000;

function readText(filePath) {
  return readFileSync(filePath, 'utf8');
}

function readJson(filePath) {
  return JSON.parse(readText(filePath));
}

function skillBodyBytes(skillText) {
  const fm = skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'SKILL.md must open with YAML frontmatter');
  return Buffer.byteLength(skillText.slice(fm[0].length), 'utf8');
}

function parseRoutingTable(autoSkillText) {
  const section = `\n${autoSkillText}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0];
  assert.ok(section, 'mstack-auto SKILL.md must contain "## Routing table"');
  const rows = section
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'));
  assert.ok(rows.length >= 3, 'Routing table must have header, separator, and data rows');
  const map = new Map();
  for (const row of rows.slice(2)) {
    const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
    assert.equal(cells.length, 5, `Expected 5 columns in routing row: ${row}`);
    const match = cells[1].match(/^`([^`]+)`$/);
    assert.ok(match, `Skill column must hold one backticked skill name: ${row}`);
    map.set(match[1], {
      prompt: cells[0],
      skill: match[1],
      runsIn: cells[2],
      nextInChain: cells[3],
      otherHost: cells[4],
    });
  }
  return map;
}

function findNestedSkillFiles(dir, rootDir = dir) {
  const nested = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      nested.push(...findNestedSkillFiles(full, rootDir));
    } else if (entry.isFile() && entry.name === 'SKILL.md' && dir !== rootDir) {
      nested.push(full);
    }
  }
  return nested;
}

function bumpPatch(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

function staleVersion(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return patch > 0 ? `${major}.${minor}.${patch - 1}` : `${major}.${minor}.${patch + 99}`;
}

function copyVersionFiles(sourceRoot, targetRoot, pluginNames) {
  for (const rel of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    mkdirSync(dirname(join(targetRoot, rel)), { recursive: true });
    copyFileSync(join(sourceRoot, rel), join(targetRoot, rel));
  }
  for (const pluginName of pluginNames) {
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const rel = join('plugins', pluginName, hostDir, 'plugin.json');
      mkdirSync(dirname(join(targetRoot, rel)), { recursive: true });
      copyFileSync(join(sourceRoot, rel), join(targetRoot, rel));
    }
  }
}

function checkVersionParity(rootDir, pluginNames) {
  const claudeMarket = readJson(join(rootDir, '.claude-plugin', 'marketplace.json'));
  const codexMarket = readJson(join(rootDir, '.agents', 'plugins', 'marketplace.json'));
  assert.match(String(claudeMarket.metadata?.version ?? ''), SEMVER_RE, 'Claude registry metadata.version must be semver');
  assert.match(String(codexMarket.metadata?.version ?? ''), SEMVER_RE, 'Codex registry metadata.version must be semver');
  assert.equal(codexMarket.metadata?.version, claudeMarket.metadata?.version, 'Marketplace metadata.version must match across both registries');
  for (const name of pluginNames) {
    const ccEntry = claudeMarket.plugins.find((p) => p.name === name);
    const cxEntry = codexMarket.plugins.find((p) => p.name === name);
    assert.ok(ccEntry, `Missing Claude registry entry for ${name}`);
    assert.ok(cxEntry, `Missing Codex registry entry for ${name}`);
    assert.match(String(ccEntry.version ?? ''), SEMVER_RE, `Claude registry ${name} version must be semver`);
    assert.match(String(cxEntry.version ?? ''), SEMVER_RE, `Codex registry ${name} version must be semver`);
    assert.equal(cxEntry.version, ccEntry.version, `Registry version mismatch for ${name}`);
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const manifest = readJson(join(rootDir, 'plugins', name, hostDir, 'plugin.json'));
      assert.match(String(manifest.version ?? ''), SEMVER_RE, `${name} ${hostDir} version must be semver`);
      assert.equal(manifest.version, ccEntry.version, `${name} ${hostDir} version differs from registry`);
    }
  }
}

test('mstack-auto routes standalone specialized and plain reviews to mstack-code-review while preserving benchmark, scoring, and delivery routes', () => {
  const autoSkillText = readText(join(autoSkillDir, 'SKILL.md'));
  const table = parseRoutingTable(autoSkillText);

  const reviewRow = table.get('mstack-code-review');
  const benchmarkRow = table.get('mstack-benchmark');
  const buildRow = table.get('mstack-build');
  assert.ok(reviewRow, 'Routing table must contain mstack-code-review');
  assert.ok(benchmarkRow, 'Routing table must contain mstack-benchmark');
  assert.ok(buildRow, 'Routing table must contain mstack-build');

  // Standalone review row covers plain default review and explicit opt-in specialized review without changing chain or hosts.
  assert.equal(reviewRow.runsIn, 'Claude Code, Codex, Antigravity');
  assert.equal(reviewRow.nextInChain, '');
  assert.equal(reviewRow.otherHost, '');
  assert.match(reviewRow.prompt, /uncommitted changes/i);
  assert.match(reviewRow.prompt, /read-only/i);
  assert.match(reviewRow.prompt, /general by default/i);
  assert.match(reviewRow.prompt, /opt-in specialized/i);
  assert.match(reviewRow.prompt, /complementary focus areas/i);
  assert.match(reviewRow.prompt, /no work to deliver/i);
  assert.match(reviewRow.prompt, /not a matched benchmark comparison/i);
  assert.doesNotMatch(
    reviewRow.prompt,
    /emit the|mstack-auto:|leading progress/i,
    'mstack-code-review routing row must not carry presentation or output instructions',
  );

  // Benchmark row owns supplied-finding scoring and explicit matched comparisons only, never standalone specialized reviews.
  assert.equal(benchmarkRow.runsIn, 'Claude Code, Codex, Antigravity');
  assert.equal(benchmarkRow.nextInChain, '');
  assert.match(benchmarkRow.prompt, /supplied code-review findings/i);
  assert.match(benchmarkRow.prompt, /explicit matched review benchmark/i);
  assert.match(benchmarkRow.prompt, /not an ordinary code review \(`mstack-code-review`\)/i);
  assert.doesNotMatch(
    benchmarkRow.prompt,
    /specialized\b|complementary focus|focus areas|standalone specialized/i,
    'mstack-benchmark row must not claim standalone specialized code reviews',
  );

  // Delivery row stays intact and does not claim read-only standalone review.
  assert.equal(buildRow.runsIn, 'Claude Code, Codex, Antigravity');
  assert.match(buildRow.prompt, /work ready to deliver/i);
  assert.doesNotMatch(buildRow.prompt, /specialized.*review|read-only.*review/i);

  // Output ordering stays conditional in ## Then (outcome 2 omits announcement when unavailable; outcome 3 prints first when available).
  assert.match(autoSkillText, /2\. \*\*The skill to load is not available in this session\.\*\*[^\n]*Print no announcement line/);
  assert.match(autoSkillText, /3\. \*\*The skill is available\.\*\* Print this exact plain line as the first line of your answer, before anything else/);
  assert.match(autoSkillText, /mstack-auto: <skill>, because <reason in a few words>\./);
  assert.match(autoSkillText, /load the skill with the user's prompt unchanged/i);
});

test('mstack-auto specialized-review eval follows review-request while preserving existing review, scoring, benchmark, and delivery evals', (t) => {
  const autoEvalsDir = join(autoSkillDir, 'evals');
  const specCaseDir = join(autoEvalsDir, 'specialized-review');

  for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
    assert.equal(existsSync(join(specCaseDir, rel)), true, `Missing specialized-review/${rel}`);
  }

  const caseYaml = readText(join(specCaseDir, 'case.yaml'));
  assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
  assert.match(caseYaml, /^name:\s*specialized-review$/m);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
  assert.match(caseYaml, /mstack-code-review/);
  assert.match(caseYaml, /mstack-benchmark/);
  assert.match(caseYaml, /mstack-build/);
  const needsSkillsLine = caseYaml.match(/skills:\s*\[([^\]]+)\]/);
  assert.ok(needsSkillsLine, 'specialized-review/case.yaml must declare needs.skills');
  const neededSkills = needsSkillsLine[1].split(',').map((s) => s.trim());
  assert.deepEqual(neededSkills, [
    'mstack-auto',
    'mstack-find-skills',
    'mstack-code-review',
    'mstack-vendors',
    'mstack-best-model-for',
  ]);

  const promptMd = readText(join(specCaseDir, 'prompt.md'));
  assert.match(promptMd, /tags:\s*\[mstack-auto\]/);
  assert.match(promptMd, /allowed_tools:\s*\[Read,\s*Glob,\s*Grep,\s*Skill\]/);
  assert.match(promptMd, /Start the mstack-auto skill with this prompt:/);
  assert.match(promptMd, /claude and codex/i);
  assert.match(promptMd, /specialized review/i);
  assert.doesNotMatch(promptMd, MODEL_ID_RE, 'specialized-review prompt must not hardcode vendor-model IDs');

  const grader = readText(join(specCaseDir, 'graders/01-outcome.md'));
  assert.match(grader, /^type:\s*llm$/m);
  assert.match(grader, /^focus:\s*outcome$/m);
  assert.match(grader, /mstack-auto: mstack-code-review, because /);
  assert.match(grader, /first line/i);
  assert.match(grader, /unchanged/i);
  assert.match(grader, /mstack-benchmark/);
  assert.match(grader, /mstack-build/);

  // place-files.sh must be executable, self-contained, and exit 0 in an isolated directory.
  const placePath = join(specCaseDir, 'place-files.sh');
  const placeStat = statSync(placePath);
  assert.ok((placeStat.mode & 0o111) !== 0, 'specialized-review/place-files.sh must be executable');
  const placeText = readText(placePath);
  assert.doesNotMatch(placeText, /mstack-code-review\/skills|\.\.\//, 'place-files.sh must not reference outside plugin paths');
  const workDir = mkdtempSync(join(tmpdir(), 'auto-specialized-eval-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const scaffoldRes = spawnSync('bash', [placePath, workDir], { cwd: workDir, encoding: 'utf8' });
  assert.equal(scaffoldRes.status, 0, `specialized-review/place-files.sh failed: ${scaffoldRes.stderr}`);

  // Existing routing cases and graders remain intact.
  const existingChecks = [
    ['review-request', ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-picks-code-review.md', 'graders/02-not-delivery-workflow.md', 'graders/03-loads-the-skill.md']],
    ['score-supplied-review', ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']],
    ['matched-benchmark', ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']],
    ['delivery-not-review', ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-picks-host-delivery.md']],
  ];
  for (const [caseName, files] of existingChecks) {
    for (const rel of files) {
      assert.equal(existsSync(join(autoEvalsDir, caseName, rel)), true, `Existing route eval missing ${caseName}/${rel}`);
    }
  }
});

test('mstack-code-review installs independently by copy and symlink with required shared skills only and resolves helper', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cr-portable-install-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));

  const diffFile = join(sandbox, 'sample.diff');
  writeFileSync(
    diffFile,
    'diff --git a/app/calc.js b/app/calc.js\n--- a/app/calc.js\n+++ b/app/calc.js\n@@ -1,3 +1,3 @@\n export function add(a, b) {\n-  return a + b;\n+  return a - b;\n }\n',
  );

  // Install only mstack-code-review plus its two required shared skills (no mstack-receive-review, no mstack-benchmark, no mstack-setup).
  const modes = ['copy', 'symlink'];
  for (const mode of modes) {
    const installRoot = join(sandbox, `install-${mode}`);
    mkdirSync(installRoot, { recursive: true });
    const installedCodeReview = join(installRoot, 'mstack-code-review');
    const installedVendors = join(installRoot, 'mstack-vendors');
    const installedBestModel = join(installRoot, 'mstack-best-model-for');

    if (mode === 'copy') {
      cpSync(codeReviewSkillDir, installedCodeReview, { recursive: true });
      cpSync(join(repoRoot, 'plugins', 'mstack-vendors', 'skills', 'mstack-vendors'), installedVendors, { recursive: true });
      cpSync(join(repoRoot, 'plugins', 'mstack-best-model-for', 'skills', 'mstack-best-model-for'), installedBestModel, { recursive: true });
    } else {
      symlinkSync(codeReviewSkillDir, installedCodeReview, 'dir');
      symlinkSync(join(repoRoot, 'plugins', 'mstack-vendors', 'skills', 'mstack-vendors'), installedVendors, 'dir');
      symlinkSync(join(repoRoot, 'plugins', 'mstack-best-model-for', 'skills', 'mstack-best-model-for'), installedBestModel, 'dir');
      assert.equal(lstatSync(installedCodeReview).isSymbolicLink(), true);
    }

    assert.equal(existsSync(join(installRoot, 'mstack-receive-review')), false);
    assert.equal(existsSync(join(installRoot, 'mstack-benchmark')), false);
    assert.equal(existsSync(join(installRoot, 'mstack-setup')), false);

    // Self-contained skill files and matching LICENSE.
    for (const rel of ['SKILL.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'references/result.md', 'references/specialization.md', 'references/workspace.md', 'scripts/specialize.mjs']) {
      assert.equal(existsSync(join(installedCodeReview, rel)), true, `${mode}: missing ${rel}`);
    }
    assert.equal(readText(join(installedCodeReview, 'LICENSE')), readText(join(repoRoot, 'LICENSE')));
    assert.deepEqual(findNestedSkillFiles(installedCodeReview), []);

    // Helper resolves from the installed skill directory and writes nothing to HOME.
    const fakeHome = join(sandbox, `home-${mode}`);
    mkdirSync(fakeHome, { recursive: true });
    const helperPath = join(installedCodeReview, 'scripts', 'specialize.mjs');
    const twoRes = spawnSync(process.execPath, [helperPath, diffFile, 'claude', 'codex'], {
      cwd: sandbox,
      env: { ...process.env, HOME: fakeHome },
      encoding: 'utf8',
    });
    assert.equal(twoRes.status, 0, `${mode} helper failed: ${twoRes.stderr}`);
    const twoJson = JSON.parse(twoRes.stdout);
    assert.equal(twoJson.mode, 'specialized');
    assert.deepEqual(twoJson.assignments.map((a) => a.vendor), ['claude', 'codex']);
    assert.deepEqual(twoJson.assignments.flatMap((a) => a.focus).sort(), ['A', 'C', 'R']);

    const oneRes = spawnSync(process.execPath, [helperPath, diffFile, 'codex'], {
      cwd: sandbox,
      env: { ...process.env, HOME: fakeHome },
      encoding: 'utf8',
    });
    assert.equal(oneRes.status, 0, `${mode} 1-vendor helper failed: ${oneRes.stderr}`);
    assert.deepEqual(JSON.parse(oneRes.stdout), {
      mode: 'general',
      assignments: [{ vendor: 'codex', focus: [] }],
    });
    assert.deepEqual(readdirSync(fakeHome), [], `${mode}: helper must not persist anything in HOME`);
  }
});

test('mstack-code-review text contracts cover required skills, general path without helper, missing-helper fallback, and missing optional receive-review', () => {
  const skillText = readText(join(codeReviewSkillDir, 'SKILL.md'));
  const resultText = readText(join(codeReviewSkillDir, 'references', 'result.md'));
  const specText = readText(join(codeReviewSkillDir, 'references', 'specialization.md'));

  // Required vs optional skills and no benchmark dependency.
  assert.match(skillText, /both `mstack-vendors` and `mstack-best-model-for`/);
  assert.match(skillText, /`mstack-receive-review` is optional: do not stop if it is missing/);
  assert.doesNotMatch(skillText, /mstack-benchmark/);
  assert.doesNotMatch(resultText, /mstack-benchmark/);
  assert.doesNotMatch(specText, /mstack-benchmark/);

  // General path text contract stays on one shared review-prompt.txt without referencing scripts/specialize.mjs.
  assert.match(skillText, /When `Mode: general` is active, send one `Job: code review` group/);
  assert.doesNotMatch(skillText, /scripts\/specialize\.mjs/);

  // Missing or failing helper fallback text contract.
  assert.match(specText, /If `scripts\/specialize\.mjs` is absent, exits unsuccessfully, or returns invalid or mismatched data/);
  assert.match(specText, /set `effectiveMode` to `"general"`, disclose the helper failure clearly/);

  // Missing optional mstack-receive-review text contract on a findings path.
  assert.match(skillText, /If `mstack-receive-review` is not in this session's skill list, print the install block from `references\/result\.md`, ask no fix question, and end your turn\./);
  assert.match(resultText, /When `mstack-receive-review` is NOT in this session's skill list:/);
  assert.match(resultText, /mstack-code-review needs mstack-receive-review to verify and apply fixes, which is not installed\./);
});

test('mstack-auto installs independently by copy and symlink with mstack-find-skills available by name', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'auto-portable-install-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));

  for (const mode of ['copy', 'symlink']) {
    const installRoot = join(sandbox, `install-${mode}`);
    mkdirSync(installRoot, { recursive: true });
    const installedAuto = join(installRoot, 'mstack-auto');
    const installedFindSkills = join(installRoot, 'mstack-find-skills');

    if (mode === 'copy') {
      cpSync(autoSkillDir, installedAuto, { recursive: true });
      cpSync(join(repoRoot, 'plugins', 'mstack-find-skills', 'skills', 'mstack-find-skills'), installedFindSkills, { recursive: true });
    } else {
      symlinkSync(autoSkillDir, installedAuto, 'dir');
      symlinkSync(join(repoRoot, 'plugins', 'mstack-find-skills', 'skills', 'mstack-find-skills'), installedFindSkills, 'dir');
      assert.equal(lstatSync(installedAuto).isSymbolicLink(), true);
    }

    for (const rel of ['SKILL.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      assert.equal(existsSync(join(installedAuto, rel)), true, `${mode}: mstack-auto missing ${rel}`);
    }
    assert.equal(readText(join(installedAuto, 'LICENSE')), readText(join(repoRoot, 'LICENSE')));
    assert.deepEqual(findNestedSkillFiles(installedAuto), []);
    const autoText = readText(join(installedAuto, 'SKILL.md'));
    assert.match(autoText, /Check `mstack-find-skills`, the one skill this skill requires\./);
    assert.doesNotMatch(autoText, /\.\.\//, 'mstack-auto SKILL.md must not point outside its folder');
  }
});

test('both changed skill bodies stay at or below 24,000 bytes, references stay host-neutral, and static/private scans pass', () => {
  const codeReviewBody = skillBodyBytes(readText(join(codeReviewSkillDir, 'SKILL.md')));
  const autoBody = skillBodyBytes(readText(join(autoSkillDir, 'SKILL.md')));
  assert.ok(codeReviewBody <= BODY_LIMIT_BYTES, `mstack-code-review SKILL.md body is ${codeReviewBody} bytes (> ${BODY_LIMIT_BYTES})`);
  assert.ok(autoBody <= BODY_LIMIT_BYTES, `mstack-auto SKILL.md body is ${autoBody} bytes (> ${BODY_LIMIT_BYTES})`);

  // No host tools in new/updated reference files.
  for (const rel of ['references/specialization.md', 'references/result.md']) {
    const refText = readText(join(codeReviewSkillDir, rel));
    for (const tool of HOST_TOOLS) {
      const re = new RegExp(`(?<![A-Za-z0-9_])${tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`);
      assert.doesNotMatch(refText, re, `${rel} must not name host tool "${tool}"`);
    }
  }

  // mstack-skill-creator static check passes on both changed skills.
  for (const dir of [codeReviewSkillDir, autoSkillDir]) {
    const res = spawnSync(process.execPath, [checkSkillScript, dir], { encoding: 'utf8' });
    assert.equal(res.status, 0, `check-skill.mjs failed for ${dir}:\n${res.stdout}${res.stderr}`);
  }

  // Private-data scan passes on changed plugins and repository docs.
  for (const target of [codeReviewPluginDir, autoPluginDir, join(repoRoot, 'README.md'), join(repoRoot, 'AGENTS.md')]) {
    const res = spawnSync(process.execPath, [scanPrivateScript, target], { encoding: 'utf8' });
    assert.equal(res.status, 0, `scan-private.mjs failed for ${target}:\n${res.stdout}${res.stderr}`);
  }
});

test('manifest metadata, skills.sh.json, and real repoRoot version parity hold for mstack-code-review and mstack-auto', (t) => {
  const checkedPlugins = ['mstack-code-review', 'mstack-auto'];

  for (const pluginName of checkedPlugins) {
    const pluginDir = join(repoRoot, 'plugins', pluginName);
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const manifest = readJson(join(pluginDir, hostDir, 'plugin.json'));
      assert.equal(manifest.name, pluginName, `${pluginName} ${hostDir} manifest name`);
      assert.match(String(manifest.version ?? ''), SEMVER_RE, `${pluginName} ${hostDir} version must be semver`);
      assert.equal(manifest.license, 'Apache-2.0', `${pluginName} ${hostDir} manifest license`);
      assert.equal(manifest.author?.name, 'mubeda', `${pluginName} ${hostDir} manifest author`);
      assert.ok(typeof manifest.description === 'string' && manifest.description.trim().length > 0, `${pluginName} ${hostDir} description`);
      if (hostDir === '.codex-plugin') {
        assert.equal(manifest.skills, './skills/', `${pluginName} Codex manifest skills path`);
        assert.ok(manifest.interface?.displayName, `${pluginName} Codex manifest requires interface.displayName`);
      }
    }
  }

  assert.deepEqual(readJson(join(repoRoot, 'skills.sh.json')).paths, ['./plugins']);

  // Verify real repository manifests and both registries directly with no fixture repair.
  checkVersionParity(repoRoot, checkedPlugins);

  // Disposable copy A: a stale registry entry must fail parity (both single-registry drift and dual-registry lag).
  const staleClaudeDir = mkdtempSync(join(tmpdir(), 'cr-stale-claude-'));
  t.after(() => rmSync(staleClaudeDir, { recursive: true, force: true }));
  copyVersionFiles(repoRoot, staleClaudeDir, checkedPlugins);
  const staleClaudePath = join(staleClaudeDir, '.claude-plugin', 'marketplace.json');
  const staleClaudeMarket = readJson(staleClaudePath);
  const staleClaudeAuto = staleClaudeMarket.plugins.find((p) => p.name === 'mstack-auto');
  staleClaudeAuto.version = staleVersion(staleClaudeAuto.version);
  writeFileSync(staleClaudePath, `${JSON.stringify(staleClaudeMarket, null, 2)}\n`, 'utf8');
  assert.throws(() => checkVersionParity(staleClaudeDir, checkedPlugins), /mstack-auto/);

  const staleBothPath = join(staleClaudeDir, '.agents', 'plugins', 'marketplace.json');
  const staleCodexMarket = readJson(staleBothPath);
  staleCodexMarket.plugins.find((p) => p.name === 'mstack-auto').version = staleClaudeAuto.version;
  writeFileSync(staleBothPath, `${JSON.stringify(staleCodexMarket, null, 2)}\n`, 'utf8');
  assert.throws(() => checkVersionParity(staleClaudeDir, checkedPlugins), /mstack-auto/);

  // Disposable copy B: consistent higher versions (plus an extra single-host entry in one registry) must pass.
  const bumpedDir = mkdtempSync(join(tmpdir(), 'cr-bumped-parity-'));
  t.after(() => rmSync(bumpedDir, { recursive: true, force: true }));
  copyVersionFiles(repoRoot, bumpedDir, checkedPlugins);
  const claudeMarketPath = join(bumpedDir, '.claude-plugin', 'marketplace.json');
  const codexMarketPath = join(bumpedDir, '.agents', 'plugins', 'marketplace.json');
  const bumpedClaude = readJson(claudeMarketPath);
  const bumpedCodex = readJson(codexMarketPath);
  const nextMeta = bumpPatch(bumpedClaude.metadata.version);
  bumpedClaude.metadata.version = nextMeta;
  bumpedCodex.metadata.version = nextMeta;
  for (const pluginName of checkedPlugins) {
    const ccEntry = bumpedClaude.plugins.find((p) => p.name === pluginName);
    const cxEntry = bumpedCodex.plugins.find((p) => p.name === pluginName);
    const nextVersion = bumpPatch(ccEntry.version);
    ccEntry.version = nextVersion;
    cxEntry.version = nextVersion;
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const manifestPath = join(bumpedDir, 'plugins', pluginName, hostDir, 'plugin.json');
      const manifest = readJson(manifestPath);
      manifest.version = nextVersion;
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }
  }
  bumpedClaude.plugins.push({ name: 'synthetic-single-host-plugin', version: '0.1.0', source: './plugins/synthetic-single-host-plugin' });
  writeFileSync(claudeMarketPath, `${JSON.stringify(bumpedClaude, null, 2)}\n`, 'utf8');
  writeFileSync(codexMarketPath, `${JSON.stringify(bumpedCodex, null, 2)}\n`, 'utf8');
  checkVersionParity(bumpedDir, checkedPlugins);
});

test('README.md and AGENTS.md document opt-in specialization, fallback, privacy, unchanged defaults, rollback, and plain/specialized examples without vendor-model IDs', () => {
  const readme = readText(join(repoRoot, 'README.md'));
  const agents = readText(join(repoRoot, 'AGENTS.md'));

  // README.md Review table row and standalone code review modes section.
  assert.match(readme, /\|\s*\[`mstack-code-review`\]\(\.\/plugins\/mstack-code-review\)\s*\|/);
  const sectionMatch = readme.match(/### Standalone code review modes and rollback[\s\S]*?(?=\n### |\n## |$)/);
  assert.ok(sectionMatch, 'README.md must include "### Standalone code review modes and rollback"');
  const crSection = sectionMatch[0];

  assert.match(crSection, /general[^.\n]*default|default[^.\n]*general/i);
  assert.match(crSection, /opt-in/i);
  assert.match(crSection, /fallback|falls back/i);
  assert.match(crSection, /one available reviewer|single available reviewer/i);
  assert.match(crSection, /observation and learning off/i);
  assert.match(crSection, /scripts\/specialize\.mjs/);
  assert.match(crSection, /privacy|no sibling output|before the first reviewer starts/i);
  assert.match(crSection, /no new durable record|outcomes\.jsonl/i);
  assert.match(crSection, /rollback|roll back/i);
  assert.match(crSection, /switch back to general/i);
  assert.match(crSection, /bump[^.\n]*versions? forward/i);
  assert.match(crSection, /mstack-benchmark/);

  // Extract fenced examples inside the standalone code review section: one plain, one specialized, zero vendor-model IDs.
  const codeBlocks = [...crSection.matchAll(/```text\r?\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  assert.ok(codeBlocks.length >= 2, 'README.md standalone review section must include one plain and one specialized example');
  assert.ok(
    codeBlocks.some((block) => /review/i.test(block) && !/specialized/i.test(block)),
    'README.md must include one plain review example',
  );
  assert.ok(
    codeBlocks.some((block) => /review/i.test(block) && /specialized/i.test(block)),
    'README.md must include one specialized review example',
  );
  for (const block of codeBlocks) {
    assert.doesNotMatch(block, MODEL_ID_RE, `README.md review example must not contain vendor-model IDs: ${block}`);
  }

  // AGENTS.md documents the same invariants for mstack-code-review.
  const crAgentsLine = agents.split(/\r?\n/).find((line) => line.includes('`mstack-code-review` runs independent'));
  assert.ok(crAgentsLine, 'AGENTS.md must describe mstack-code-review');
  assert.match(crAgentsLine, /general[^.\n]*default|default[^.\n]*general/i);
  assert.match(crAgentsLine, /opt-in/i);
  assert.match(crAgentsLine, /references\/specialization\.md/);
  assert.match(crAgentsLine, /scripts\/specialize\.mjs/);
  assert.match(crAgentsLine, /fallback|falls back/i);
  assert.match(crAgentsLine, /before the first launch|sibling output|outcomes\.jsonl/i);
  assert.match(crAgentsLine, /no new durable record|not persisted|never persisted/i);
  assert.match(crAgentsLine, /rollback|roll back/i);
  assert.match(crAgentsLine, /bump[^.\n]*versions? forward/i);
});
