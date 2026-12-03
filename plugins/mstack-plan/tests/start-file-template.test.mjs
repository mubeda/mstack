// Tests that the production execute-plan-template.md fills cleanly, passes check-plan.mjs,
// and names mstack-build and none of the six removed workflows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skill = resolve(dirname(fileURLToPath(import.meta.url)), '../skills/mstack-plan');
const templatePath = join(skill, 'references/execute-plan-template.md');
const script = join(skill, 'scripts/check-plan.mjs');
const sample = join(skill, 'evals/_fixture/sample-plan');

const sixWorkflows = [
  'mstack-claude-led-review',
  'mstack-codex-led-review',
  'mstack-antigravity-led-review',
  'mstack-claude-led-dev',
  'mstack-codex-led-dev',
  'mstack-antigravity-led-dev',
];

function extractTemplate() {
  const raw = readFileSync(templatePath, 'utf8');
  const m = raw.match(/````markdown\n([\s\S]*?)\n````/);
  assert.ok(m, 'template markdown block not found in execute-plan-template.md');
  return m[1];
}

function fillTemplate(text) {
  const replacements = new Map([
    ['<plan title>', 'Greeting plan'],
    ['<path of the plan folder, relative to the repository root>', 'docs/plans/greeting'],
    ['<Claude Code | Codex | Antigravity>', 'Claude Code'],
    ['<yyyy-mm-dd>', '2026-12-02'],
    ['<reviewer and model>', 'codex gpt-6.2-sol high (cross-vendor)'],
    ['<base>', 'main'],
    ['<Inline | Workflow>', 'Inline'],
    ['<one sentence from the plan>', 'the plan has one phase and two small tasks'],
    ['<a | b>', 'a'],
    ['<the reason above>', 'the plan has one phase and two small tasks'],
    ['<slug>', 'greeting'],
    ['<cheap helper: claude>', 'haiku, effort low'],
    ['<standard helper: claude>', 'sonnet, effort medium'],
    ['<cheap helper: codex>', 'gpt-6-luna, effort low'],
    ['<standard helper: codex>', 'gpt-6.2-sol, effort medium'],
    ['<cheap helper: antigravity>', 'none (planned in Claude Code)'],
    ['<standard helper: antigravity>', 'none (planned in Claude Code)'],
  ]);
  let out = text;
  for (const [k, v] of replacements) {
    out = out.split(k).join(v);
  }
  return out;
}

test('filled production execute-plan-template.md passes check-plan.mjs, names mstack-build and none of the six', () => {
  const filled = fillTemplate(extractTemplate());
  assert.match(filled, /\bmstack-build\b/, 'filled template must name mstack-build');
  for (const old of sixWorkflows) {
    assert.doesNotMatch(filled, new RegExp(`\\b${old}\\b`), `filled template must not name ${old}`);
  }

  const root = mkdtempSync(join(tmpdir(), 'start-tpl-'));
  const dir = join(root, 'plan');
  try {
    cpSync(sample, dir, { recursive: true });
    writeFileSync(join(dir, 'execute-plan.md'), filled);
    const r = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    const out = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 0, out);
    assert.doesNotMatch(out, /older start file/i, out);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
