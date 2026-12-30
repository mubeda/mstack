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
const workspaceText = readFileSync(
  resolve(__dirname, '..', 'skills', 'mstack-code-review', 'references', 'workspace.md'),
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

test('Section 4 loads the workspace checks for both modes before launch', () => {
  const section = skillText.split('## 4. Run the reviews')[1].split('## 5.')[0];
  assert.match(section, /2\. In either mode, read and follow `references\/workspace\.md`[\s\S]*4\. \*\*Launch/);
  assert.match(workspaceText, /Snapshot the pre-run state[\s\S]*pre-state\.txt/);
  assert.match(workspaceText, /git diff --cached --binary \| sha256sum/);
  assert.match(workspaceText, /every untracked non-ignored file/);
});

test('PR reviews align workspace to PR head or isolate in an empty workspace with non-checkout notice', () => {
  assert.match(skillText, /headRefOid/);
  assert.match(workspaceText, /pull\/<n>\/head/);
  assert.match(workspaceText, /empty-workspace/);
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
  assert.match(workspaceText, /argv without shell expansion/);
  assert.doesNotMatch(skillText + workspaceText, /git worktree add --detach "<scratch>\/review-tree" "<branch>"/);
});

test('mstack-code-review delegates reviewer result classification and Record policy to mstack-vendors', () => {
  assert.doesNotMatch(skillText, /permission_denials|modelUsage|step_update|start agy interactively once to sign in/);
  assert.doesNotMatch(resultRefText, /under the picked-group rule, which depends on `Leader`/);
  assert.match(resultRefText, /take the row's `Record` cell unchanged from the execution block of `mstack-vendors`/i);
});

test('named branch reviews isolate in a detached worktree whenever the checkout is dirty', () => {
  assert.match(workspaceText, /currently checked-out branch while the working tree is dirty/i);
});
