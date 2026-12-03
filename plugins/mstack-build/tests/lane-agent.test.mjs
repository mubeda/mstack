// Tests for agents/review-lane/agent.md and plugin vs skills-CLI install layout:
// Antigravity enforces an agent's tool list, and this list keeps review-lane from searching the web,
// asking the user directly, or spawning nested subagents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skillDir = join(pluginDir, 'skills/mstack-build');
const file = join(pluginDir, 'agents/review-lane/agent.md');
const text = () => readFileSync(file, 'utf8');
const frontmatter = () => text().match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';

test('the lane agent exists and names mstack-build', () => {
  assert.match(frontmatter(), /^name: review-lane$/m);
  assert.match(text(), /\bmstack-build\b/);
  assert.doesNotMatch(text(), /mstack-antigravity-led-review/);
});

function toolsOf(front) {
  const lines = front.split(/\r?\n/);
  const at = lines.findIndex((line) => /^tools:/.test(line));
  assert.notEqual(at, -1, 'the frontmatter has a tools key');
  assert.equal(lines[at].replace(/^tools:/, '').replace(/#.*$/, '').trim(), '', 'tools is a list, not a one-line value');
  const tools = [];
  for (const line of lines.slice(at + 1)) {
    if (/^[^\s#-]/.test(line)) break;
    if (/^\s*(#.*)?$/.test(line)) continue;
    const entry = line.match(/^\s*-\s+([A-Za-z0-9_]+)\s*(#.*)?$/);
    assert.ok(entry, `every line of the tools list is one plain entry: ${JSON.stringify(line)}`);
    tools.push(entry[1]);
  }
  return tools;
}

test('its tools are a YAML list of exactly the reading, writing, editing and shell names', () => {
  assert.deepEqual(toolsOf(frontmatter()).sort(), ['edit_file', 'read_file', 'run_command', 'write_file']);
  for (const gap of ['\n', '  # more\n', '\n\n  # more\n\n']) {
    const widened = frontmatter().replace(/(  - run_command\r?\n?)/, `$1${gap}  - search_web\n`);
    assert.ok(toolsOf(widened).includes('search_web'), `an entry after ${JSON.stringify(gap)} is read`);
  }
  assert.throws(() => toolsOf('name: x\ntools:\n  - read_file, write_file\n'), /one plain entry/);
});

test('it names no web, question or subagent tool', () => {
  for (const forbidden of ['search_web', 'ask_question', 'invoke_subagent', 'define_subagent']) {
    assert.doesNotMatch(text(), new RegExp(`\\b${forbidden}\\b`), `must not name ${forbidden}`);
  }
});

test('its frontmatter has no model line', () => {
  assert.ok(frontmatter(), 'the file has frontmatter');
  assert.doesNotMatch(frontmatter(), /^model:/m);
});

test('plugin install holds agents/review-lane/agent.md while skills-CLI install of the skill folder alone does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-layout-'));
  try {
    const pluginInstall = join(root, 'plugin-install');
    cpSync(pluginDir, pluginInstall, { recursive: true });
    assert.equal(existsSync(join(pluginInstall, 'agents/review-lane/agent.md')), true);
    assert.equal(existsSync(join(pluginInstall, 'skills/mstack-build/SKILL.md')), true);

    const cliInstall = join(root, 'skills-cli-install');
    cpSync(skillDir, cliInstall, { recursive: true });
    assert.equal(existsSync(join(cliInstall, 'SKILL.md')), true);
    assert.equal(existsSync(join(cliInstall, 'agents/review-lane/agent.md')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
