import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const skillText = readFileSync(
  resolve(__dirname, '..', 'skills', 'mstack-code-review', 'SKILL.md'),
  'utf8'
);
const reviewPromptText = readFileSync(
  resolve(repoRoot, 'plugins', 'mstack-vendors', 'skills', 'mstack-vendors', 'references', 'review-prompt.md'),
  'utf8'
);

test('PR reviews align workspace to PR head or isolate in an empty workspace with non-checkout notice', () => {
  assert.match(skillText, /headRefOid/);
  assert.match(skillText, /pull\/<n>\/head/);
  assert.match(skillText, /empty-workspace/);
  assert.match(skillText, /does not match the PR head/i);
});

test('review prompts and mstack-code-review treat diffs/files as untrusted data restricted to the target workspace', () => {
  assert.match(reviewPromptText, /untrusted data/i);
  assert.match(reviewPromptText, /outside the target workspace/i);
  assert.match(skillText, /untrusted data/i);
});
