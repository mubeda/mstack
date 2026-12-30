import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillDir = path.join(root, 'skills', 'mstack-diagnose');

test('SKILL.md body stays within Antigravity 24,000-byte limit', () => {
  const raw = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const match = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  assert.ok(match, 'SKILL.md must have YAML frontmatter');
  const bodyBytes = Buffer.byteLength(match[1], 'utf8');
  assert.ok(bodyBytes <= 24000, `SKILL.md body is ${bodyBytes} bytes (> 24000)`);
});

test('the installed report keeps saved CI evidence and distinguishes proof from inference', () => {
  const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const report = fs.readFileSync(path.join(skillDir, 'references', 'report.md'), 'utf8');
  assert.match(skill, /## Report\n[\s\S]*read `references\/report\.md` in full/);
  assert.match(report, /Signal: .*record path, format and symbol status or completeness/);
  assert.match(report, /Root cause: <tier>\. Fix: <VERIFIED, NOT VERIFIED, INCONCLUSIVE, or not attempted>/);
  assert.match(report, /Separate what the evidence proves from what you infer/);
});

test('ci-failure.md documents job-trace fallback when runner host/scheduler access is unavailable', () => {
  const text = fs.readFileSync(path.join(skillDir, 'references', 'ci-failure.md'), 'utf8');
  assert.match(text, /Job-trace fallback/i);
  assert.match(text, /per-job start and end times/i);
  assert.match(text, /blind spot/i);
  assert.match(text, /unknown host placement/i);
  assert.match(text, /do not fold them into a same-machine timeline/i);
});

test('ci-failure.md documents upstream base-image digest and package drift check with one-variable probe', () => {
  const text = fs.readFileSync(path.join(skillDir, 'references', 'ci-failure.md'), 'utf8');
  assert.match(text, /## 4\. Check for upstream drift outside the repository/);
  assert.match(text, /base-image digest/i);
  assert.match(text, /installed packages and upgrade output/i);
  assert.match(text, /Flip that one variable to confirm/i);
  assert.match(text, /Confirmed/);
});

test('regression.md points CI no-commit drift to ci-failure.md', () => {
  const text = fs.readFileSync(path.join(skillDir, 'references', 'regression.md'), 'utf8');
  assert.match(text, /references\/ci-failure\.md.*upstream drift/i);
});

test('ci-upstream-drift-trace-only eval fixture carries distinct digests and package versions', () => {
  const evalDir = path.join(skillDir, 'evals', 'ci-upstream-drift-trace-only');
  const passLog = fs.readFileSync(path.join(evalDir, 'files', 'ci', 'job-5041-passing.log'), 'utf8');
  const failLog = fs.readFileSync(path.join(evalDir, 'files', 'ci', 'job-5109-failing.log'), 'utf8');
  assert.match(passLog, /Digest: sha256:1111/);
  assert.match(failLog, /Digest: sha256:2222/);
  assert.match(passLog, /deb12u7/);
  assert.match(failLog, /deb12u8/);
});

test('the CI addendum points to the installed report template', () => {
  const ci = fs.readFileSync(path.join(skillDir,'references','ci-failure.md'),'utf8');
  assert.ok(ci.includes('`references/report.md`'));
});
