import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultSkillDir = resolve(__dirname, '..', 'skills', 'mstack-build');
const skillDir = process.env.MSTACK_BUILD_SKILL_DIR
  ? resolve(process.env.MSTACK_BUILD_SKILL_DIR)
  : defaultSkillDir;

function loadSkillBody() {
  const raw = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const match = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  assert.ok(match, 'SKILL.md must start with YAML frontmatter');
  return match[1];
}

function parseNumberedHeadings(body) {
  const headings = new Map();
  const order = [];
  for (const line of body.split('\n')) {
    const m = line.match(/^## (\d+)\.\s+(.+?)\s*$/);
    if (m) {
      const num = Number(m[1]);
      headings.set(num, m[2]);
      order.push(num);
    }
  }
  return { headings, order };
}

test('SKILL.md body is at most 24,000 UTF-8 bytes (Antigravity limit)', () => {
  const body = loadSkillBody();
  const bytes = Buffer.byteLength(body, 'utf8');
  assert.ok(
    bytes <= 24000,
    `SKILL.md body is ${bytes} bytes, exceeding the 24,000-byte limit by ${bytes - 24000} bytes`
  );
});

test('SKILL.md contains numbered sections 0 through 9 in order', () => {
  const body = loadSkillBody();
  const { order } = parseNumberedHeadings(body);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

const POINTER_RULES = [
  {
    file: 'references/follow-up-issues.md',
    pattern: /Read this in section (\d+)/,
    expectedSection: 9,
    headingPattern: /Final report/i,
    subject: 'final report (deferred follow-ups)',
  },
  {
    file: 'references/writing.md',
    pattern: /SKILL\.md section (\d+)/,
    expectedSection: 5,
    headingPattern: /Brief/i,
    subject: 'brief and start (lane report fields)',
  },
  {
    file: 'references/lanes-intake-and-briefs.md',
    pattern: /section (\d+)'s table/,
    expectedSection: 3,
    headingPattern: /Models and effort/i,
    subject: 'models and effort table',
  },
  {
    file: 'references/lanes-intake-and-briefs.md',
    pattern: /Integration \(§(\d+)\)/,
    expectedSection: 7,
    headingPattern: /Integrate/i,
    subject: 'integration and local validation',
  },
  {
    file: 'references/lanes-review-and-delivery.md',
    pattern: /sections (\d+), \d+, \d+ and \d+ of `SKILL\.md`/,
    expectedSection: 6,
    headingPattern: /Review loop/i,
    subject: 'review loop',
  },
  {
    file: 'references/lanes-review-and-delivery.md',
    pattern: /sections \d+, (\d+), \d+ and \d+ of `SKILL\.md`/,
    expectedSection: 7,
    headingPattern: /Integrate/i,
    subject: 'integration and local validation',
  },
  {
    file: 'references/lanes-review-and-delivery.md',
    pattern: /sections \d+, \d+, (\d+) and \d+ of `SKILL\.md`/,
    expectedSection: 8,
    headingPattern: /Deliver/i,
    subject: 'delivery and serialized CI',
  },
  {
    file: 'references/lanes-review-and-delivery.md',
    pattern: /sections \d+, \d+, \d+ and (\d+) of `SKILL\.md`/,
    expectedSection: 9,
    headingPattern: /Final report/i,
    subject: 'final report',
  },
  {
    file: 'references/developer-brief-and-delivery.md',
    pattern: /sections (\d+) to \d+\./,
    expectedSection: 7,
    headingPattern: /Integrate/i,
    subject: 'integration and local validation',
  },
  {
    file: 'references/developer-brief-and-delivery.md',
    pattern: /sections \d+ to (\d+)\./,
    expectedSection: 9,
    headingPattern: /Final report/i,
    subject: 'final report',
  },
  {
    file: 'host-claude-code.md',
    pattern: /cleanup commands for finished worktrees in section (\d+)/,
    expectedSection: 9,
    headingPattern: /Final report/i,
    subject: 'final report cleanup commands',
  },
  {
    file: 'host-codex.md',
    pattern: /Coordinator commit before review \(section (\d+) step 1\)/,
    expectedSection: 6,
    headingPattern: /Review loop/i,
    subject: 'review loop step 1',
  },
  {
    file: 'host-codex.md',
    pattern: /Cleanup \(section (\d+) & section \d+\)/,
    expectedSection: 7,
    headingPattern: /Integrate/i,
    subject: 'integration cleanup',
  },
  {
    file: 'host-codex.md',
    pattern: /Cleanup \(section \d+ & section (\d+)\)/,
    expectedSection: 9,
    headingPattern: /Final report/i,
    subject: 'final report cleanup',
  },
  {
    file: 'host-antigravity.md',
    pattern: /keeps the reason for section (\d+)/,
    expectedSection: 9,
    headingPattern: /Final report/i,
    subject: 'final report leader-model provenance',
  },
];

for (const rule of POINTER_RULES) {
  test(`section pointer in ${rule.file} reaches ${rule.subject}`, () => {
    const body = loadSkillBody();
    const { headings } = parseNumberedHeadings(body);
    const refText = readFileSync(join(skillDir, rule.file), 'utf8');
    const match = refText.match(rule.pattern);
    assert.ok(match, `${rule.file} did not match pointer pattern ${rule.pattern}`);
    const pointedNum = Number(match[1]);
    const targetHeading = headings.get(pointedNum);
    assert.ok(
      targetHeading !== undefined,
      `${rule.file} points to section ${pointedNum}, which does not exist in SKILL.md`
    );
    assert.equal(
      pointedNum,
      rule.expectedSection,
      `${rule.file} points to section ${pointedNum} ("${targetHeading}"), expected section ${rule.expectedSection} for ${rule.subject}`
    );
    assert.match(
      targetHeading,
      rule.headingPattern,
      `${rule.file} points to section ${pointedNum} ("${targetHeading}"), which does not match ${rule.headingPattern}`
    );
  });
}

test('resumed lanes reconcile recorded integration branch before spawning', () => {
  const text = readFileSync(join(skillDir, 'references/lanes-intake-and-briefs.md'), 'utf8');
  assert.match(text, /reconcile.*before spawning lanes/i);
  assert.match(text, /reconciled.*HEAD.*<lane base>|<lane base>.*reconciled/i);
});

test('vendor-writes final review recomputes integrated Writers before refreshing mstack-vendors', () => {
  const text = readFileSync(join(skillDir, 'references/developer-brief-and-delivery.md'), 'utf8');
  assert.match(text, /recompute `Writers:`/i);
  assert.match(text, /differs from.*phase/i);
});

test('Single mode / sequential fallback defines pre-commit review and same-session fixes', () => {
  const text = readFileSync(join(skillDir, 'references/lanes-review-and-delivery.md'), 'utf8');
  assert.match(text, /Single mode.*sequential fallback/i);
  assert.match(text, /before committing/i);
});

test('preflight rules state target repo root and when --github and --web-ui apply', () => {
  const body = loadSkillBody();
  assert.match(body, /target repo root/i);
  assert.match(body, /`--github`.*GitHub|GitHub.*`--github`/i);
  assert.match(body, /`--web-ui`.*web\/frontend|web\/frontend.*`--web-ui`/i);
});

test('mstack-build enables antigravity as developer and reviewer with R3/R4/R7/R8 rules and host routing', () => {
  const body = loadSkillBody();
  assert.doesNotMatch(body, /cannot yet be called as a developer/i);
  assert.doesNotMatch(body, /`codex` alone|`claude` alone/);
  assert.match(body, /Vendor: all|claude, codex and antigravity/i);

  const claudeHost = readFileSync(join(skillDir, 'host-claude-code.md'), 'utf8');
  assert.match(claudeHost, /antigravity.*dev-copy\.mjs|dev-copy\.mjs.*antigravity/is);

  const codexHost = readFileSync(join(skillDir, 'host-codex.md'), 'utf8');
  assert.match(codexHost, /antigravity.*dev-copy\.mjs|dev-copy\.mjs.*antigravity/is);
  assert.match(codexHost, /agy -p/);

  const devRef = readFileSync(join(skillDir, 'references/developer-brief-and-delivery.md'), 'utf8');
  assert.doesNotMatch(devRef, /Never offer `antigravity` as an external reviewer/i);
  assert.doesNotMatch(devRef, /always-proceed|permission check failed|finished_reason|start agy interactively once to sign in/, 'mstack-build must delegate client-specific completion/error policy to mstack-vendors Steps');
  assert.match(devRef, /mstack-vendors.*Steps/i, 'developer-brief-and-delivery must delegate completion and fix-round checks to mstack-vendors Steps');
  assert.match(devRef, /new clean copy/i, 'failed antigravity resume must isolate in a new clean copy');
  assert.match(devRef, /\.mstack-plan\//, 'pinned candidate comparison must account for .mstack-plan/ outside-checkout plans');
  assert.match(devRef, /effort-suffixed/i, 'antigravity effort slots and fix rounds must use effort-suffixed model ids');
  assert.match(devRef, /Workspace: <copy>/, 'antigravity phase second reviewer must refresh Job: code review with Workspace: <copy>');
  assert.match(devRef, /pinned candidate tree|before.*apply/is);

  const lanesIntake = readFileSync(join(skillDir, 'references/lanes-intake-and-briefs.md'), 'utf8');
  assert.doesNotMatch(lanesIntake, /Never offer `antigravity` as an external reviewer/i);
  assert.match(lanesIntake, /extra.*reviewer|other `available` reviewer/i);

  const lanesReview = readFileSync(join(skillDir, 'references/lanes-review-and-delivery.md'), 'utf8');
  assert.match(lanesReview, /available` reviewer row|chosen reviewer\(s\)/i);
  assert.match(lanesReview, /at the same time|parallel/i);
});
