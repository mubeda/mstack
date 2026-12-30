import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.MSTACK_CHECK_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const json = (path) => JSON.parse(read(path));
const claudeCatalog = json('.claude-plugin/marketplace.json');
const codexCatalog = json('.agents/plugins/marketplace.json');
const claude = claudeCatalog.plugins;
const codex = codexCatalog.plugins;
// A Codex-only reader gets the release version from the Codex registry, so both registries carry the same one.
// Two missing versions are equal, so every version is checked for its form before copies are compared.
const isVersion = (value) => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
assert(isVersion(claudeCatalog.metadata?.version), 'Claude registry has no valid metadata.version');
assert.equal(codexCatalog.metadata?.version, claudeCatalog.metadata.version,
  'Codex registry metadata.version differs from the Claude registry');
const names = (entries) => entries.map((entry) => entry.name).sort();
const folders = readdirSync(resolve(root, 'plugins'), { withFileTypes: true })
  .filter((file) => file.isDirectory()).map((file) => file.name);
const hasManifest = (name, host) => existsSync(resolve(root, 'plugins', name, `.${host}-plugin/plugin.json`));
const hostTitle = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
// Plugins another spec assigns to one host, by name: each carries exactly that host's manifest. Every other plugin carries all
// three. A plugin with only an Antigravity manifest is accepted only when this table names it ('antigravity').
// MSTACK_CHECK_HOSTS (a JSON object of the same shape) adds rows for the tests.
const singleHost = {
  ...JSON.parse(process.env.MSTACK_CHECK_HOSTS ?? '{}'),
};
const agyPlugins = folders.filter((name) => hasManifest(name, 'antigravity'));

assert(folders.includes('mstack-build'), 'mstack-build: delivery plugin missing');

for (const entries of [claude, codex]) {
  assert.equal(new Set(names(entries)).size, entries.length, 'Duplicate plugin names');
}
assert.deepEqual(names(claude), folders.filter((name) => hasManifest(name, 'claude')).sort(),
  'Claude registry and plugins with a .claude-plugin manifest differ');
assert.deepEqual(names(codex), folders.filter((name) => hasManifest(name, 'codex')).sort(),
  'Codex registry and plugins with a .codex-plugin manifest differ');

for (const name of folders) {
  const manifests = ['claude', 'codex', 'antigravity'].filter((host) => hasManifest(name, host));
  if (singleHost[name]) {
    assert.equal(manifests.join(), singleHost[name], `${name}: a single-host plugin has exactly one manifest, the ${singleHost[name]} one (found: ${manifests.join(', ') || 'none'})`);
  } else {
    assert.equal(manifests.length, 3, `${name}: needs .claude-plugin, .codex-plugin and .antigravity-plugin manifests`);
  }
  const source = `./plugins/${name}`;
  const cc = claude.find((plugin) => plugin.name === name);
  const cx = codex.find((plugin) => plugin.name === name);
  const versions = [];
  const labels = [];
  if (cc) {
    assert.equal(cc.source, source, `${name}: source must be its plugins/ folder`);
    const ccManifest = json(`${source}/.claude-plugin/plugin.json`);
    assert.equal(ccManifest.name, name);
    assert(isVersion(cc.version), `${name}: Claude registry entry has no valid version`);
    assert.equal(ccManifest.version, cc.version, `${name}: Claude manifest version differs`);
    versions.push(cc.version);
    labels.push(`${cc.version} (.claude-plugin/plugin.json)`);
  }
  if (cx) {
    assert.equal(cx.source.source, 'local');
    assert.equal(cx.source.path, source, `${name}: Codex source must be its plugins/ folder`);
    const cxManifest = json(`${source}/.codex-plugin/plugin.json`);
    assert.equal(cxManifest.name, name);
    assert.equal(cxManifest.skills, './skills/');
    assert(isVersion(cx.version), `${name}: Codex registry entry has no valid version`);
    assert.equal(cx.version, cxManifest.version, `${name}: Codex registry version differs from its manifest`);
    versions.push(cxManifest.version);
    labels.push(`${cxManifest.version} (.codex-plugin/plugin.json)`);
  }
  if (agyPlugins.includes(name)) {
    const agyManifest = json(`${source}/.antigravity-plugin/plugin.json`);
    assert.equal(agyManifest.name, name, `${name}: .antigravity-plugin/plugin.json name differs from its folder`);
    for (const field of ['description', 'license']) {
      assert(typeof agyManifest[field] === 'string' && agyManifest[field].trim(), `${name}: .antigravity-plugin/plugin.json has no ${field}`);
    }
    assert(isVersion(agyManifest.version), `${name}: .antigravity-plugin/plugin.json has no valid version`);
    versions.push(agyManifest.version);
    labels.push(`${agyManifest.version} (.antigravity-plugin/plugin.json)`);
  }
  assert(versions.length && new Set(versions).size === 1, `${name}: manifest versions differ or are missing: ${labels.join(', ')}`);
  const skillRoot = resolve(root, source, 'skills');
  for (const skill of readdirSync(skillRoot, { withFileTypes: true }).filter((file) => file.isDirectory())) {
    const skillPath = resolve(skillRoot, skill.name);
    const content = readFileSync(resolve(skillPath, 'SKILL.md'), 'utf8');
    assert(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(content), `${skill.name}: SKILL.md has no frontmatter (a first line --- and a closing ---)`);
    assert.match(content, new RegExp(`^---\\r?\\nname: ${skill.name}\\r?\\n`));
    assert.match(content, /\ndescription:\s*\S+/);
    const referencePath = resolve(skillPath, 'references');
    const hostFiles = readdirSync(skillPath)
      .filter((f) => f === 'host.md' || /^host-[a-z0-9-]+\.md$/.test(f))
      .map((f) => readFileSync(resolve(skillPath, f), 'utf8'));
    const resources = [
      ...hostFiles,
      ...(existsSync(referencePath)
        ? readdirSync(referencePath).filter((name) => name.endsWith('.md'))
          .map((name) => readFileSync(resolve(referencePath, name), 'utf8'))
        : []),
    ].join('\n');
    // Paths under another folder (`<other-skill-dir>/scripts/x.py`) belong to that folder, not this skill.
    for (const [, dir, file] of `${content}\n${resources}`.matchAll(/(?<![\w/>.-])(references|scripts)\/([\w.-]+\.\w+)\b/g)) {
      assert(existsSync(resolve(skillPath, dir, file)), `${skill.name}: missing ${dir}/${file}`);
    }
  }
}

// mstack-build carries one host file per supported host, outside references/, each starting with "# Host: <title>".
for (const [file, title] of [
  ['host-claude-code.md', hostTitle.claude],
  ['host-codex.md', hostTitle.codex],
  ['host-antigravity.md', hostTitle.antigravity],
]) {
  const hostPath = `plugins/mstack-build/skills/mstack-build/${file}`;
  assert(existsSync(resolve(root, hostPath)), `mstack-build: ${file} is missing; mstack-build names each host in skills/mstack-build/${file}`);
  const expected = `# Host: ${title}`;
  const firstLine = read(hostPath).split(/\r?\n/)[0];
  assert.equal(firstLine, expected, `mstack-build: ${file} must start with "${expected}"`);
}

// Keep tracker behavior identical in standalone skills and plugin installs.
for (const relative of ['references/forge.md', 'scripts/forge.mjs']) {
  const file = name => `plugins/mstack-${name}/skills/mstack-${name}/${relative}`;
  const source = read(file('backlog-triage'));
  for (const name of ['build', 'code-review', 'receive-review', 'write-issue']) {
    assert.equal(read(file(name)), source, `${file(name)} differs from mstack-backlog-triage`);
  }
}

// Each install must work alone. Gate validation must use the exact verifier contract.
for (const file of ['factory-input.mjs', 'factory-verification.mjs']) {
  const local = name => `plugins/${name}/skills/${name}/scripts/${file}`;
  for (const name of ['mstack-build', 'mstack-verify']) {
    assert(existsSync(resolve(root, local(name))), `${name}: scripts/${file} is missing`);
  }
  assert.equal(read(local('mstack-build')), read(local('mstack-verify')),
    `${file} differs between mstack-verify and mstack-build; keep byte-identical`);
}

// mstack-plan writes plans in the format mstack-build reads, so plan-format.md ships identically in both,
// and scenario-coverage.mjs ships identically in mstack-plan, mstack-build, and mstack-verify.
// mstack-verify and mstack-build also ship identical copies of scenario-evidence.md and scenario-summary.mjs.
// The review rules live only in mstack-receive-review, which both load.
{
  const path = (n) => `plugins/${n}/skills/${n}/references/plan-format.md`;
  assert(existsSync(resolve(root, path('mstack-build'))), 'mstack-build: references/plan-format.md is missing; copy mstack-plan\'s');
  assert.equal(read(path('mstack-build')), read(path('mstack-plan')), 'plan-format.md differs between mstack-plan and mstack-build; edit every copy');
}
{
  const src = resolve(root, 'plugins/mstack-plan/skills/mstack-plan/scripts/scenario-coverage.mjs');
  assert(existsSync(src), 'mstack-plan: scripts/scenario-coverage.mjs is missing');
  const srcBuf = readFileSync(src);
  for (const name of ['mstack-build', 'mstack-verify']) {
    const dst = resolve(root, `plugins/${name}/skills/${name}/scripts/scenario-coverage.mjs`);
    assert(existsSync(dst), `${name}: scripts/scenario-coverage.mjs is missing; copy mstack-plan's scripts/scenario-coverage.mjs`);
    assert.equal(
      Buffer.compare(readFileSync(dst), srcBuf),
      0,
      `${name}: scripts/scenario-coverage.mjs differs from mstack-plan/scripts/scenario-coverage.mjs; keep byte-identical`
    );
  }
}
{
  const src = resolve(root, 'plugins/mstack-verify/skills/mstack-verify/references/scenario-evidence.md');
  const dst = resolve(root, 'plugins/mstack-build/skills/mstack-build/references/scenario-evidence.md');
  assert(existsSync(src), 'mstack-verify: references/scenario-evidence.md is missing');
  assert(existsSync(dst), 'mstack-build: references/scenario-evidence.md is missing; copy mstack-verify\'s references/scenario-evidence.md');
  assert.equal(
    Buffer.compare(readFileSync(dst), readFileSync(src)),
    0,
    'mstack-build: references/scenario-evidence.md differs from mstack-verify/references/scenario-evidence.md; keep byte-identical'
  );
}
{
  const src = resolve(root, 'plugins/mstack-verify/skills/mstack-verify/scripts/scenario-summary.mjs');
  const dst = resolve(root, 'plugins/mstack-build/skills/mstack-build/scripts/scenario-summary.mjs');
  assert(existsSync(src), 'mstack-verify: scripts/scenario-summary.mjs is missing');
  assert(existsSync(dst), 'mstack-build: scripts/scenario-summary.mjs is missing; copy mstack-verify\'s scripts/scenario-summary.mjs');
  assert.equal(
    Buffer.compare(readFileSync(dst), readFileSync(src)),
    0,
    'mstack-build: scripts/scenario-summary.mjs differs from mstack-verify/scripts/scenario-summary.mjs; keep byte-identical'
  );
}
{
  const src = resolve(root, 'plugins/mstack-build/skills/mstack-build/scripts/acceptance-design.mjs');
  const dst = resolve(root, 'plugins/mstack-verify/skills/mstack-verify/scripts/acceptance-design.mjs');
  assert(existsSync(src), 'mstack-build: scripts/acceptance-design.mjs is missing');
  assert(existsSync(dst), 'mstack-verify: scripts/acceptance-design.mjs is missing; copy mstack-build\'s scripts/acceptance-design.mjs');
  assert.equal(
    Buffer.compare(readFileSync(dst), readFileSync(src)),
    0,
    'mstack-verify: scripts/acceptance-design.mjs differs from mstack-build/scripts/acceptance-design.mjs; keep byte-identical'
  );
}
{
  const src = resolve(root, 'plugins/mstack-plan/skills/mstack-plan/scripts/risk-recommendation.mjs');
  const dst = resolve(root, 'plugins/mstack-build/skills/mstack-build/scripts/risk-recommendation.mjs');
  assert(existsSync(src), 'mstack-plan: scripts/risk-recommendation.mjs is missing');
  assert(existsSync(dst), 'mstack-build: scripts/risk-recommendation.mjs is missing; copy mstack-plan\'s scripts/risk-recommendation.mjs');
  assert.equal(
    Buffer.compare(readFileSync(dst), readFileSync(src)),
    0,
    'mstack-build: scripts/risk-recommendation.mjs differs from mstack-plan/scripts/risk-recommendation.mjs; keep byte-identical'
  );
}
{
  const src = resolve(root, 'plugins/mstack-plan/skills/mstack-plan/references/risk-recommendation.md');
  const dst = resolve(root, 'plugins/mstack-build/skills/mstack-build/references/risk-recommendation.md');
  assert(existsSync(src), 'mstack-plan: references/risk-recommendation.md is missing');
  assert(existsSync(dst), 'mstack-build: references/risk-recommendation.md is missing; copy mstack-plan\'s references/risk-recommendation.md');
  assert.equal(
    Buffer.compare(readFileSync(dst), readFileSync(src)),
    0,
    'mstack-build: references/risk-recommendation.md differs from mstack-plan/references/risk-recommendation.md; keep byte-identical'
  );
}

// mstack-benchmark (focus-map.mjs) and mstack-build (specialize.mjs) ship byte-identical local copies of mstack-code-review's specialize.mjs.
{
  const src = resolve(root, 'plugins/mstack-code-review/skills/mstack-code-review/scripts/specialize.mjs');
  assert(existsSync(src), 'mstack-code-review: scripts/specialize.mjs is missing');
  const srcBuf = readFileSync(src);
  for (const [pkg, rel] of [
    ['mstack-benchmark', 'scripts/focus-map.mjs'],
    ['mstack-build', 'scripts/specialize.mjs'],
  ]) {
    const dst = resolve(root, `plugins/${pkg}/skills/${pkg}/${rel}`);
    assert(existsSync(dst), `${pkg}: ${rel} is missing; copy mstack-code-review's scripts/specialize.mjs`);
    assert.equal(
      Buffer.compare(readFileSync(dst), srcBuf),
      0,
      `${pkg}: ${rel} differs from mstack-code-review/scripts/specialize.mjs; keep byte-identical`
    );
  }
}

// The skills that read code ship the same codegraph steps; each install copies only its own folder.
for (const name of ['mstack-write-specs', 'mstack-diagnose', 'mstack-backlog-triage', 'mstack-build']) {
  const path = (n) => `plugins/${n}/skills/${n}/references/codegraph.md`;
  assert(existsSync(resolve(root, path(name))), `${name}: references/codegraph.md is missing; copy mstack-plan's`);
  assert.equal(read(path(name)), read(path('mstack-plan')), `${name}: references/codegraph.md differs from mstack-plan's copy`);
}

// The product documents have one format file: mstack-product-plan, mstack-epic, mstack-evidence and mstack-decisions each
// write one kind of document in it, and mstack-write-specs reads them.
// mstack-product-plan and mstack-epic also share their interview and review rules. Each install copies only its own folder, so the copies must match.
for (const [file, names] of [
  ['product-format.md', ['mstack-epic', 'mstack-write-specs', 'mstack-evidence', 'mstack-decisions']],
  ['product-interview.md', ['mstack-epic']],
  ['product-review.md', ['mstack-epic']],
]) {
  const path = (n) => `plugins/${n}/skills/${n}/references/${file}`;
  for (const name of names) {
    assert(existsSync(resolve(root, path(name))), `${name}: references/${file} is missing; copy mstack-product-plan's`);
    assert.equal(read(path(name)), read(path('mstack-product-plan')), `${file} differs between mstack-product-plan and ${name}; edit every copy`);
  }
}

// The skills CLI (npx skills) installs only a skill's own folder, so each one carries its license and notices,
// and no other SKILL.md may sit inside it (an eval fixture's would install as a second skill).
assert.deepEqual(json('skills.sh.json').paths, ['./plugins'], 'skills.sh.json must point the skills CLI at ./plugins');
const license = read('LICENSE');
const nestedSkills = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter((entry) => entry.isFile() && entry.name === 'SKILL.md' && resolve(entry.parentPath ?? entry.path) !== dir);
for (const name of folders) {
  const skillsDir = resolve(root, 'plugins', name, 'skills');
  for (const skill of readdirSync(skillsDir)) {
    const dir = resolve(skillsDir, skill);
    assert.equal(read(`plugins/${name}/skills/${skill}/LICENSE`), license, `${skill}: LICENSE missing or differs from the root LICENSE`);
    assert(existsSync(resolve(dir, 'THIRD_PARTY_NOTICES.md')), `${skill}: THIRD_PARTY_NOTICES.md must sit in the skill folder`);
    assert.deepEqual(nestedSkills(dir).map((entry) => entry.parentPath ?? entry.path), [], `${skill}: nested SKILL.md files; name fixture copies SKILL.md.fixture`);
  }
  assert(!existsSync(resolve(root, 'plugins', name, 'THIRD_PARTY_NOTICES.md')), `${name}: move THIRD_PARTY_NOTICES.md into the skill folder`);
}

// The plan linter must accept its own sample plan, so a format change that breaks one breaks the other.
const planSkill = resolve(root, 'plugins/mstack-plan/skills/mstack-plan');
const lint = spawnSync(process.execPath, [resolve(planSkill, 'scripts/check-plan.mjs'), resolve(planSkill, 'evals/_fixture/sample-plan')], { encoding: 'utf8' });
assert.equal(lint.status, 0, `check-plan.mjs rejects evals/_fixture/sample-plan:\n${lint.stdout}${lint.stderr}`);

// The review rules have one home: no plugin ships a copy of them.
for (const name of readdirSync(resolve(root, 'plugins'))) {
  const copy = `plugins/${name}/skills/${name}/references/receiving-review.md`;
  assert(!existsSync(resolve(root, copy)), `${copy} exists; the review rules live only in mstack-receive-review`);
}

// mstack-build carries fixture plan folders that must exist and pass the plan linter.
for (const rel of ['evals/_fixture/plan', 'evals/_fixture/dev-plan']) {
  const fixturePlan = resolve(root, 'plugins/mstack-build/skills/mstack-build', rel);
  assert(existsSync(fixturePlan), `mstack-build: ${rel} is missing`);
  const fixtureLint = spawnSync(process.execPath, [resolve(planSkill, 'scripts/check-plan.mjs'), fixturePlan], { encoding: 'utf8' });
  assert.equal(fixtureLint.status, 0, `mstack-build: check-plan.mjs rejects ${rel}:\n${fixtureLint.stdout}${fixtureLint.stderr}`);
}
// mstack-auto routes a prompt to the fitting skill from its own table, so the table has one row per plugin:
// a skill added without a row would never be chosen, and a row for a removed skill would route to nothing.
const routing = 'plugins/mstack-auto/skills/mstack-auto/SKILL.md';
const table = `\n${read(routing)}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0];
assert(table, `${routing}: no "## Routing table" section; mstack-auto's routing table must sit under that heading`);
const rows = table.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('|'));
assert.equal(rows[0]?.split('|')[2]?.trim(), 'Skill', `${routing}: the second column of mstack-auto's routing table must be headed "Skill"`);
const routed = rows.slice(2).map((row) => {
  const skills = row.split('|')[2].match(/`[^`]+`/g) ?? [];
  assert.equal(skills.length, 1, `mstack-auto's routing table: the Skill cell must hold exactly one name in backticks: ${row}`);
  return skills[0].slice(1, -1);
});
assert(routed.length, `${routing}: mstack-auto's routing table has no rows`);
assert.equal(new Set(routed).size, routed.length, `mstack-auto's routing table names a skill twice: ${routed.sort().join(', ')}`);
const routable = [...new Set([...names(claude), ...names(codex), ...agyPlugins])].filter((name) => name !== 'mstack-auto');
for (const name of routable) {
  assert(routed.includes(name), `${name}: no row in mstack-auto's routing table (${routing})`);
}
for (const name of routed) {
  assert(routable.includes(name), `${name}: mstack-auto's routing table has a row for a skill no registry has`);
}

// Antigravity loads only the first 24,000 bytes of a skill's body (the text after its frontmatter); `agy plugin validate` only warns.
const bodyLimit = 24000;
for (const name of agyPlugins) {
  const skillsDir = resolve(root, 'plugins', name, 'skills');
  for (const skill of readdirSync(skillsDir, { withFileTypes: true }).filter((file) => statSync(resolve(skillsDir, file.name)).isDirectory())) { // statSync follows a linked folder
    const path = `plugins/${name}/skills/${skill.name}/SKILL.md`;
    const text = read(path);
    const size = Buffer.byteLength(text.slice(text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)?.[0].length ?? 0));
    assert(size <= bodyLimit, `${path}: the body is ${size} bytes; Antigravity loads only the first ${bodyLimit}`);
  }
}

// An agent's `tools` must be a YAML list (Antigravity's validator rejects the one-line string form), and the
// mstack-research readers and mstack-build lane agent keep pinned tool lists so an added or
// missing tool is caught here. An agent is agents/<name>.md or agents/<name>/agent.md.
const pinned = {
  'plugins/mstack-research/agents/reader.md': ['Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch'],
  'plugins/mstack-research/agents/antigravity-reader/agent.md': ['read_file', 'search_web'],
  'plugins/mstack-build/agents/review-lane/agent.md': ['read_file', 'write_file', 'edit_file', 'run_command'],
};
const agentFiles = new Set(Object.keys(pinned));
// The block-list syntax is Antigravity's rule, so only a plugin with an Antigravity manifest has its agent files read; the pinned agents always are.
for (const name of agyPlugins) {
  const dir = resolve(root, 'plugins', name, 'agents');
  if (!existsSync(dir)) continue;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = entry.isDirectory() ? `${entry.name}/agent.md` : entry.name.endsWith('.md') ? entry.name : null;
    if (file && existsSync(resolve(dir, file))) agentFiles.add(`plugins/${name}/agents/${file}`);
  }
}
for (const path of agentFiles) {
  const allowed = pinned[path];
  assert(!allowed || existsSync(resolve(root, path)), `${path}: the file is missing; the agent must exist with its pinned tools`);
  const lines = read(path).match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1].split(/\r?\n/) ?? [];
  const keyLine = /^(["']?)tools\1:(.*)$/;
  const at = lines.findIndex((line) => keyLine.test(line));
  assert(at >= 0 || !allowed, `${path}: no tools key; the agent's tools must be listed`);
  if (at < 0) continue;
  assert(!lines[at].match(keyLine)[2].trim(), `${path}: tools must be a YAML list (a "tools:" line, then "  - <name>" lines), not a one-line string`);
  // The list runs to the next key: blank and comment lines inside it do not end it, and any other line that is not an entry fails.
  const tools = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = line.match(/^\s*-\s+(.*?)\s*(?:\s#.*)?$/);
    if (item) { tools.push(item[1].replace(/^(['"])(.*)\1$/, '$2')); continue; }
    if (/^["']?[\w-]+["']?:/.test(line)) break;
    assert.fail(`${path}: tools must hold list entries only, but a line reads "${line}"`);
  }
  assert(tools.length, `${path}: tools must be a YAML list (a "tools:" line, then "  - <name>" lines), not a one-line string`);
  if (allowed) {
    for (const tool of tools.filter((tool) => !allowed.includes(tool))) assert.fail(`${path}: tool ${tool} is not allowed; this agent's tools are pinned`);
    for (const tool of allowed.filter((tool) => !tools.includes(tool))) assert.fail(`${path}: tool ${tool} is missing from the agent's pinned tools`);
  }
}

// Antigravity's own validator, where it is installed. Version 1.5.15 exits non-zero on an error and 0 on a notice such as a missing logo.
// "Not found" means no file named agy in a PATH folder; an agy that exists but cannot start fails the check.
// shortcut: a Windows agy.exe or agy.cmd is not looked for, add the PATHEXT names when the checks run there.
const agyFound = (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, 'agy')));
let validated = agyFound ? 0 : -1;
if (!agyFound) console.log('Antigravity validator step skipped: agy was not found on PATH');
for (const name of agyFound ? agyPlugins : []) {
  const run = spawnSync('agy', ['plugin', 'validate', resolve(root, 'plugins', name)], { encoding: 'utf8' });
  assert(!run.error && run.status === 0, `${name}: agy plugin validate failed:\n${run.stdout}${run.stderr}${run.error ?? ''}`);
  validated++;
}
if (validated >= 0) console.log(`Antigravity validator passed: ${validated} plugins`);

console.log(`Marketplace checks passed: ${claude.length} Claude plugins, ${codex.length} Codex plugins, ${agyPlugins.length} Antigravity plugins`);
