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
const resultRefText = readFileSync(
  resolve(__dirname, '..', 'skills', 'mstack-code-review', 'references', 'result.md'),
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

test('named branch refs are validated with git check-ref-format and never interpolated into shell text', () => {
  assert.match(skillText, /git check-ref-format/);
  assert.match(skillText, /argv|without shell expansion/i);
  assert.doesNotMatch(skillText, /git worktree add --detach "<scratch>\/review-tree" "<branch>"/);
});

test('mstack-code-review delegates reviewer result classification and Record policy to mstack-vendors', () => {
  assert.doesNotMatch(skillText, /permission_denials|modelUsage|step_update|start agy interactively once to sign in/);
  assert.doesNotMatch(resultRefText, /under the picked-group rule, which depends on `Leader`/);
  assert.match(resultRefText, /take the row's `Record` cell unchanged from the execution block of `mstack-vendors`/i);
});

test('named branch reviews isolate in a detached worktree whenever the checkout is dirty', () => {
  assert.match(skillText, /currently checked-out branch while the working tree is dirty/i);
});
