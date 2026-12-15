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

test('execute-plan-template.md, plan-review.md, and resume migration implement R7 and R9 for antigravity', () => {
  const tpl = extractTemplate();
  const planReview = readFileSync(join(skill, 'references/plan-review.md'), 'utf8');
  const resumeDoc = readFileSync(join(skill, 'references/resume.md'), 'utf8');
  const oldStartDoc = readFileSync(join(skill, 'references/old-start-file.md'), 'utf8');

  assert.match(tpl, /Vendor: all/, 'execute-plan-template must request Vendor: all from mstack-best-model-for');
  assert.doesNotMatch(tpl, /Vendor: both/, 'execute-plan-template must not restrict inline review lookup to Vendor: both');
  assert.doesNotMatch(tpl, /never offer `antigravity`/i, 'execute-plan-template must not ban antigravity');
  assert.match(tpl, /codex.*antigravity|antigravity.*codex/i, 'execute-plan-template must include antigravity on Claude Code and Codex');
  assert.match(tpl, /extra/i, 'execute-plan-template must offer non-recommended available reviewers as extra (R7)');
  assert.match(tpl, /available` reviewer row|every `available`/i, 'execute-plan-template must run every available reviewer row of the confirmed block (R7)');
  assert.match(tpl, /parallel/i, 'execute-plan-template must state parallel allowed on Claude Code and Codex and sequential on Antigravity');

  assert.doesNotMatch(planReview, /never offer `antigravity`/i, 'plan-review.md must not ban antigravity');
  assert.match(planReview, /codex.*antigravity|antigravity.*codex/i, 'plan-review.md must include antigravity on Claude Code and Codex');
  assert.match(planReview, /extra/i, 'plan-review.md must offer other available reviewer(s) as extra (R7)');
  assert.match(planReview, /available` reviewer row|every `available`/i, 'plan-review.md must run every available reviewer row of the final block (R7)');
  assert.match(planReview, /parallel/i, 'plan-review.md must state parallel allowed on Claude Code and Codex and sequential on Antigravity');

  assert.match(resumeDoc, /Vendor: both/i, 'resume.md must handle saved start files with Vendor: both / never offer antigravity');
  assert.match(resumeDoc, /ask.*user|user.*yes/i, 'resume.md must ask the user once before widening reviewer options in a saved start file');
  assert.match(oldStartDoc, /Vendor: all/, 'old-start-file.md must carry the updated inline review migration passage');
  assert.match(oldStartDoc, /Read-only code review\. Do not edit or run anything that changes files\./, 'old-start-file.md must preserve the fenced review prompt');
  assert.match(tpl, /accepting `Recommend:` alone with a plain "yes"/i, 'execute-plan-template must require refresh when accepting Recommend alone among multiple available reviewers');
});

test('the template names mstack-verify after the run and never loads it', () => {
  const filled = fillTemplate(extractTemplate());
  const section = (text, heading) => {
    const from = text.indexOf(`\n${heading}\n`);
    assert.ok(from >= 0, `the template has no heading ${heading}`);
    const next = text.indexOf('\n## ', from + 1);
    return text.slice(from, next < 0 ? text.length : next);
  };
  const after = section(filled, '## 5. After the run');
  assert.ok(after.split('\n').map((l) => l.trim()).includes('To check the whole plan against the final state, run mstack-verify on docs/plans/greeting.'), 'the line with the filled plan folder is missing');
  assert.doesNotMatch(after, /<plan[ -]folder>/);
  assert.match(after, /skill list/);
  assert.match(after, /never load/i);
  assert.doesNotMatch(after, /plugin install|plugin add|plugin marketplace|npx skills/);
  for (const heading of ['## 3. Workflow execution', '## 4. Inline execution']) {
    assert.ok(section(filled, heading).includes('## 5. After the run'), `${heading} does not name the new section`);
  }

  const root = mkdtempSync(join(tmpdir(), 'start-tpl-'));
  try {
    cpSync(sample, join(root, 'plan'), { recursive: true });
    writeFileSync(join(root, 'plan', 'execute-plan.md'), filled);
    const r = spawnSync(process.execPath, [script, join(root, 'plan')], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    // The line sits outside a code block, so check-plan.mjs sees a placeholder left in it.
    const unfilled = filled.replace('run mstack-verify on docs/plans/greeting.', 'run mstack-verify on <path of the plan folder, relative to the repository root>.');
    assert.notEqual(unfilled, filled);
    writeFileSync(join(root, 'plan', 'execute-plan.md'), unfilled);
    assert.notEqual(spawnSync(process.execPath, [script, join(root, 'plan')], { encoding: 'utf8' }).status, 0, 'check-plan.mjs passes a start file with the placeholder left in section 5');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('start file blocks inline fallback before recovery for any profile marker', () => {
  const template = extractTemplate();
  const first = template.slice(0, template.indexOf('5. **Inspect recovery state'));
  assert.match(first, /Profile execution.*never offer Inline.*mstack-build.*stop/i);
  assert.match(first, /unknown.*malformed/i);
  assert.match(template, /offer inline execution instead only if the profile resume guard permits it/i);
  assert.match(template, /Recheck the profile resume guard.*before any inline action/i);
  assert.match(readFileSync(join(skill, 'references/resume.md'), 'utf8'), /With authorization.*Profile resume guard.*before recovery/i);
});

test('inline coverage and plan readers include transitive prerequisite phases', () => {
  for (const doc of [extractTemplate(), readFileSync(join(skill, 'references/plan-format.md'), 'utf8')]) {
    assert.match(doc, /prerequisite phases.*phase table.*phase file.*transitive/i);
    assert.match(doc, /unknown or self.*phase.*error/i);
  }
});
