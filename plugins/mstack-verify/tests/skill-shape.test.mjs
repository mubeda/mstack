// Tests for the shape of the mstack-verify plugin: its three manifests, license and notice,
// and the frontmatter of its skill file.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, '..');
const skill = join(plugin, 'skills/mstack-verify');
const root = resolve(here, '../../..');

const read = (rel) => readFileSync(join(skill, rel), 'utf8');
const manifest = (host) => JSON.parse(readFileSync(join(plugin, `.${host}-plugin/plugin.json`), 'utf8'));

test('the three manifests share name, version and description', () => {
  const [claude, codex, antigravity] = ['claude', 'codex', 'antigravity'].map(manifest);
  for (const m of [claude, codex, antigravity]) {
    assert.equal(m.name, 'mstack-verify');
    assert.match(m.version, /^\d+\.\d+\.\d+$/);
    assert.equal(m.version, claude.version);
    assert.equal(m.description, claude.description);
  }
  assert.ok(typeof claude.description === 'string' && claude.description.trim().length > 0, 'the description is empty');
  assert.equal(codex.skills, './skills/');
  assert.ok(typeof antigravity.license === 'string' && antigravity.license.trim().length > 0, 'the Antigravity manifest has no license');
});

test('LICENSE is byte-identical to the root LICENSE', () => {
  assert.ok(readFileSync(join(skill, 'LICENSE')).equals(readFileSync(join(root, 'LICENSE'))));
});

test('THIRD_PARTY_NOTICES.md credits pstack with its copyright line and the MIT text', () => {
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.match(notices, /^Copyright \(c\) 2026 Lauren Tan\r?$/m);
  const mit = ['Permission is hereby granted, free of charge', 'The above copyright notice and this permission notice shall be included', 'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND', 'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE'];
  for (const s of ['cursor/plugins', 'pstack', 'dc596cc', ...mit]) {
    assert.ok(notices.includes(s), `THIRD_PARTY_NOTICES.md does not hold ${s}`);
  }
});

test('SKILL.md starts with frontmatter that has the name and a description', () => {
  const m = read('SKILL.md').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  assert.ok(m, 'SKILL.md has no frontmatter');
  assert.match(m[1], /^name:[ \t]*mstack-verify[ \t]*\r?$/m);
  assert.match(m[1], /^description:[ \t]*[^\s#"']/m);
});

const REFERENCES = ['references/criteria.md', 'references/factory.md', 'references/report-format.md', 'references/scenario-evidence.md'];
const body = () => read('SKILL.md').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const referenceFiles = () => readdirSync(join(skill, 'references')).map((f) => `references/${f}`);

test('SKILL.md has a host table for the three hosts and a body of at most 24,000 bytes', () => {
  assert.match(body(), /^\|[^|\n]*\|\s*Claude Code\s*\|\s*Codex\s*\|\s*Antigravity\s*\|$/m);
  assert.ok(Buffer.byteLength(body(), 'utf8') <= 24000, `body is ${Buffer.byteLength(body(), 'utf8')} bytes`);
});

test('SKILL.md names all reference files, and references/ holds exactly those', () => {
  for (const r of REFERENCES) assert.ok(body().includes(r), `SKILL.md does not name ${r}`);
  assert.deepEqual(referenceFiles().sort(), REFERENCES);
});

test('report-format.md holds the statuses, the overall lines and the table header', () => {
  const report = read('references/report-format.md');
  for (const s of ['`PASS`', '`ISSUES`', '`BLOCKED`', '`Verified`', '`Not verified`', '`Issues found`']) {
    assert.ok(report.includes(s), `report-format.md does not hold ${s}`);
  }
  assert.ok(report.includes('| Criterion | Status | Command or observation | Deciding output |'), 'the table header is missing');
});

test('no reference file names a host tool', () => {
  for (const r of referenceFiles()) {
    assert.deepEqual(read(r).match(/AskUserQuestion|ask_question|invoke_subagent|run_command|codex exec|claude -p/g) ?? [], [], r);
  }
});

test('the skill text names no model and no path of another skill', () => {
  for (const r of ['SKILL.md', ...referenceFiles()]) {
    assert.deepEqual(read(r).match(/\b(opus|sonnet|haiku|fable)\b|gpt-|gemini-/gi) ?? [], [], `${r} names a model`);
    assert.ok(!read(r).includes('references/plan-format.md'), `${r} holds references/plan-format.md`);
  }
});

test('SKILL.md names the two next skills and holds no install command', () => {
  for (const s of ['mstack-code-review', 'mstack-build']) assert.ok(body().includes(s), `SKILL.md does not name ${s}`);
  assert.deepEqual(body().match(/plugin install|plugin add|plugin marketplace|npx skills|npm install|pip install/g) ?? [], []);
});
