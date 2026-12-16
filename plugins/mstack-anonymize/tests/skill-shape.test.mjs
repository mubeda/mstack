// Shape regression tests for mstack-anonymize skill instructions, reference, and contract.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const skillPath = resolve(root, 'plugins/mstack-anonymize/skills/mstack-anonymize/SKILL.md');
const refPath = resolve(root, 'plugins/mstack-anonymize/skills/mstack-anonymize/references/what-is-replaced.md');
const contractsPath = resolve(root, 'docs/skill-contracts.md');

const skill = readFileSync(skillPath, 'utf8');
const ref = readFileSync(refPath, 'utf8');
const contracts = readFileSync(contractsPath, 'utf8');

function section(text, startHeading, nextHeading) {
  const start = text.indexOf(startHeading);
  assert.notEqual(start, -1, `missing heading ${startHeading}`);
  const end = nextHeading ? text.indexOf(nextHeading, start + startHeading.length) : -1;
  return end === -1 ? text.slice(start) : text.slice(start, end);
}

const step6 = section(skill, '### 6. A review, only when the user asks', '### 7. The terms file');
const anonymizeContract = section(contracts, '## mstack-anonymize', '\n## ');

test('shape: SKILL.md stays within the 24,000-byte Antigravity body limit', () => {
  assert.ok(Buffer.byteLength(skill, 'utf8') <= 24000, `SKILL.md exceeds 24,000 bytes: ${Buffer.byteLength(skill, 'utf8')}`);
});

test('shape: Step 6 review rerun preserves original options, output destination, earlier extra terms, and never-read boundaries', () => {
  // Never-read boundary in Step 6 covers raw file, terms file, placeholder state file, and .lock file
  assert.match(step6, /never the raw file/i);
  assert.match(step6, /terms file/i);
  assert.match(step6, /placeholder state file/i);
  assert.match(step6, /\.lock/);

  // Must not make an unqualified "stored nowhere" claim when --placeholder-state stores keyed digests
  assert.doesNotMatch(step6, /\bstored nowhere\b/i);
  assert.match(step6, /--placeholder-state/);
  assert.match(step6, /HMAC-SHA256|digest/i);

  // Must preserve original output destination (do not force --out/--replace when original output was stdout)
  assert.match(step6, /--out\b.*--replace/s);
  assert.match(step6, /stdout|standard output|chat/i);
  assert.match(step6, /omit.*--out.*--replace|avoid.*--replace|without.*--replace/i);

  // Must preserve earlier approved extra terms across passes, including stdin ('-')
  assert.match(step6, /earlier.*extra terms|previous.*extra terms/i);
  assert.match(step6, /`-`/);

  // Exactly one concrete POSIX bash example preserving all applicable options
  const bashBlocks = [...step6.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.equal(bashBlocks.length, 1, `expected 1 concrete POSIX bash example in Step 6, found ${bashBlocks.length}`);
  const example = bashBlocks[0];
  assert.match(example, /printf '%s'/);
  assert.match(example, /node <skill-folder>\/scripts\/anonymize\.mjs/);
  assert.match(example, /--extract\b/);
  assert.match(example, /--format\s+text\b/);
  const termsFlags = [...example.matchAll(/--terms\s+'[^']+'/g)];
  assert.ok(termsFlags.length >= 2, `Step 6 example should show repeated --terms: ${example}`);
  assert.match(example, /--check\b/);
  assert.match(example, /--placeholder-state\s+'[^']+'/);
  assert.match(example, /--extra-terms\s+\d+/);
  assert.match(example, /--out\s+'[^']+'/);
  assert.match(example, /--replace\b/);
});

test('shape: --check read-order statements avoid absolute "before input" for stdin', () => {
  for (const [label, text] of [['SKILL.md', skill], ['what-is-replaced.md', ref], ['docs/skill-contracts.md', anonymizeContract]]) {
    assert.doesNotMatch(text, /\bbefore (?:any )?input\b/i, `${label} must not claim --check stops before stdin/any input`);
    assert.match(text, /stdin|standard input/i, `${label} should clarify stdin read order`);
    assert.match(text, /before (?:reading )?(?:any )?file input/i, `${label} should qualify that validation stops before file input`);
  }
});

test('shape: reference and contract accurately explain annotation limits and residual host prose false positives', () => {
  for (const [label, text] of [['what-is-replaced.md', ref], ['docs/skill-contracts.md', anonymizeContract]]) {
    assert.match(text, /CSS\/JSDoc|CSS at-rules|directive/i, `${label} should state the fixed directive list limit for @ annotations`);
    assert.match(text, /false positive/i, `${label} should document residual prose false positives for single-label hosts`);
    assert.match(text, /stopword/i, `${label} should note the finite stopword list`);
  }
  assert.match(anonymizeContract, /Step 6.*--extract|--extract.*Step 6/i);
  assert.match(anonymizeContract, /Step 6.*--placeholder-state|--placeholder-state.*Step 6/i);
});
