import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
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

const HOST_FILES = ['host-claude-code.md', 'host-codex.md', 'host-antigravity.md'];

// Every heading of a markdown text outside fenced blocks, with its level and line index.
function parseHeadings(text) {
  const out = [];
  let fenced = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m) out.push({ level: m[1].length, text: m[2].replace(/`/g, ''), line: i });
  });
  return out;
}

// A pointer is a file, then `›`, then targets: `a` and `b` are two targets of one level, a second `›` goes one level down.
// Returns one { files, path } per target; the words for the host file stand for all three host files.
function parsePointers(text, filesByName) {
  const out = [];
  const fileToken = /(?:`([^`\n]+)`|(this host's file|host file(?: of this host)?))(?:\s*(?:\([^)\n]*\)|—[^—\n]*—))?\s*›\s*/gi;
  const startsPointer = /^`[^`\n]+`(?:\s*\([^)\n]*\))?\s*›/;
  for (const line of text.split('\n')) {
    for (const m of line.matchAll(fileToken)) {
      // A reference file may name a sibling by its bare name (`writing.md`).
      const named = m[1] && !(m[1] in filesByName) && `references/${m[1]}` in filesByName ? `references/${m[1]}` : m[1];
      if (named && !(named in filesByName) && !/^(references\/|host-)[\w.-]+\.md$/.test(named)) continue;
      const files = named ? [named] : HOST_FILES;
      const levels = [[]];
      let rest = line.slice(m.index + m[0].length);
      for (;;) {
        let target;
        if (rest.startsWith('`')) {
          const end = rest.indexOf('`', 1);
          if (end < 0) break;
          target = rest.slice(1, end);
          rest = rest.slice(end + 1);
        } else {
          const plain = rest.match(/^(.*?)(?=[(),;.|›]|\s+and\s|$)/)[1];
          // A colon ends a plain target, except the one of `Section N: <title>`.
          target = plain.trim().replace(/^Section \d+: /.test(plain.trim()) ? /^(Section \d+: [^:]*):.*$/ : /^([^:]*):.*$/, '$1').trim();
          rest = rest.slice(plain.length);
        }
        if (!target) break;
        levels[levels.length - 1].push(target);
        rest = rest.trimStart();
        const joined = rest.match(/^and\s+(?=`)/);
        if (joined && !startsPointer.test(rest.slice(joined[0].length))) {
          rest = rest.slice(joined[0].length);
        } else if (rest.startsWith('›')) {
          levels.push([]);
          rest = rest.slice(1).trimStart();
        } else break;
      }
      let paths = [[]];
      for (const level of levels.filter((l) => l.length)) paths = paths.flatMap((p) => level.map((t) => [...p, t]));
      for (const path of paths) if (path.length) out.push({ files, path });
    }
  }
  return out;
}

function headingMatches(heading, target) {
  const t = target.replace(/^#+\s*/, '').replace(/`/g, '').trim();
  if (!t) return false;
  // The whole heading, or its part before a colon, a full stop or a bracket (`Section 7` for `Section 7: <title>`).
  const section = t.match(/^Section (\d+)$/);
  const rest = heading.startsWith(t) ? heading.slice(t.length) : null;
  return (rest !== null && /^(?:$|[:.](?:\s|$)|\s+\()/.test(rest)) || (section !== null && heading.startsWith(`${section[1]}. `));
}

// The pointers of `text` that do not resolve: the file is missing, or a target has no heading
// that starts with it under the heading before it in the chain.
function unresolvedPointers(text, filesByName) {
  const out = [];
  for (const { files, path } of parsePointers(text, filesByName)) {
    for (const file of files) {
      const headings = file in filesByName ? parseHeadings(filesByName[file]) : [];
      let from = 0;
      let to = headings.length;
      let ok = file in filesByName;
      for (const target of path) {
        if (!ok) break;
        const i = headings.findIndex((h, n) => n >= from && n < to && headingMatches(h.text, target));
        if (i < 0) { ok = false; break; }
        const next = headings.findIndex((h, n) => n > i && h.level <= headings[i].level);
        from = i + 1;
        to = Math.min(to, next < 0 ? headings.length : next);
      }
      if (!ok) out.push(`${file} › ${path.join(' › ')}`);
    }
  }
  return out;
}

function skillFiles() {
  const names = [...HOST_FILES, ...readdirSync(join(skillDir, 'references')).filter((f) => f.endsWith('.md')).map((f) => `references/${f}`)];
  return Object.fromEntries(names.map((n) => [n, readFileSync(join(skillDir, n), 'utf8')]));
}

test('the pointer resolver reports a pointer whose heading does not exist', () => {
  const host = '# Host\n\n## When this session writes\n\n### Lanes\n\n## When another vendor writes\n\n### Developer runs\n';
  const files = {
    'references/a.md': '# A\n\n## Section 1: Real\n\n## 2. Order\n\n## 3.1 Sub\n\n## Lane reports\n\n```text\n## Section 99: in a fence\n```\n',
    'host-claude-code.md': host,
    'host-codex.md': host,
    'host-antigravity.md': host,
  };
  const text = [
    'Follow `references/a.md` › Section 99 (and more).',
    'Per `a.md` › Lane reports: first line exactly `x`, and `references/a.md` › Section 98: Title here: then prose.',
    'Follow `references/a.md` › `Section 99: Nothing`.',
    'Follow `references/a.md` › `Section 1: Real` and `Section 99 joined`.',
    'Follow `references/a.md` › `## Section 99 hashes`.',
    'Follow `references/missing.md` › Section 1.',
    "Follow this host's file › `When this session writes` › `Section 99 chained`.",
    'Follow the host file of this host (`host-claude-code.md`, `host-codex.md` or `host-antigravity.md`) › When this session writes › Section 99 plain.',
    'Follow `host-codex.md` › `When another vendor writes` › `Lanes`.',
    'Follow `references/a.md` › Section 1: Nonexistent title.',
    'Follow `references/a.md` › `Section 1: Re`, `references/a.md` › `##`, `references/a.md` › Section 3, `host-codex.md` › `When` › `Lane`.',
    'Follow the host file of this host — `host-claude-code.md`, `host-codex.md` or `host-antigravity.md` — › When this session writes › Dashed.',
    'Follow (`a.md` › Bare name).',
    'These resolve: `references/a.md` › Section 1, `references/a.md` › Section 2, `host-codex.md` › `When this session writes` › `Lanes`, `SKILL.md` › §0, `plan.md` › Base.',
  ].join('\n');
  assert.deepEqual(unresolvedPointers(text, files), [
    'references/a.md › Section 99',
    'references/a.md › Section 98: Title here',
    'references/a.md › Section 99: Nothing',
    'references/a.md › Section 99 joined',
    'references/a.md › ## Section 99 hashes',
    'references/missing.md › Section 1',
    ...HOST_FILES.map((f) => `${f} › When this session writes › Section 99 chained`),
    ...HOST_FILES.map((f) => `${f} › When this session writes › Section 99 plain`),
    'host-codex.md › When another vendor writes › Lanes',
    'references/a.md › Section 1: Nonexistent title',
    'references/a.md › Section 1: Re',
    'references/a.md › ##',
    'references/a.md › Section 3',
    'host-codex.md › When › Lane',
    ...HOST_FILES.map((f) => `${f} › When this session writes › Dashed`),
    'references/a.md › Bare name',
  ]);
});

test('every pointer from SKILL.md into a reference or host file resolves by file and heading', () => {
  const files = skillFiles();
  const body = loadSkillBody();
  const count = parsePointers(body, files).length;
  assert.ok(count >= 20, `SKILL.md yields ${count} pointers, expected at least 20`);
  assert.deepEqual(unresolvedPointers(body, files), []);
});

test('every heading pointer between reference and host files resolves', () => {
  const files = skillFiles();
  let count = 0;
  for (const [name, text] of Object.entries(files)) {
    count += parsePointers(text, files).length;
    assert.deepEqual(unresolvedPointers(text, files), [], `unresolved pointers in ${name}`);
  }
  assert.ok(count >= 20, `the reference and host files yield ${count} pointers, expected at least 20`);
});

test('section 0 holds the redirect rule before the plan folder reading', () => {
  const lines = loadSkillBody().split('\n');
  const at = (line) => lines.indexOf(line);
  assert.ok(lines.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'), 'the redirect line is not on a line of its own');
  const heading = at('### No work to deliver (read-only)');
  assert.ok(heading > at('## 0. Ask before starting') && at('## 0. Ask before starting') >= 0, 'the heading is missing or stands before section 0');
  const reading = at('### Plan folder reading, first (read-only)');
  assert.ok(heading < reading, 'the heading stands after the plan folder reading');
  assert.ok(lines.slice(heading, reading).join('\n').includes('before any question'), 'the rule does not say "before any question"');
});

test('the rules for a run in which nobody can answer are read before the first stop or question', () => {
  const body = loadSkillBody();
  const pointer = body.indexOf('read `references/unattended.md` now');
  assert.ok(pointer > body.indexOf('## 0. Ask before starting'), 'section 0 does not point at references/unattended.md');
  assert.ok(pointer < body.indexOf('### Designer-only mode (read-only)'), 'the pointer stands after the first mode of section 0');
  for (const file of ['lanes-intake-and-briefs.md', 'lanes-review-and-delivery.md', 'developer-brief-and-delivery.md', 'grilling.md']) {
    assert.ok(readFileSync(join(skillDir, 'references', file), 'utf8').includes('`references/unattended.md`'), `${file} does not point at references/unattended.md`);
  }
});

test('unattended.md settles every start answer, keeps approvals explicit and fixes the final block', () => {
  const text = readFileSync(join(skillDir, 'references/unattended.md'), 'utf8');
  assert.ok(text.includes('`Nobody can answer questions in this run.`'), 'the documented line is missing');
  const rows = new Map(text.split('\n').filter((l) => l.startsWith('| ')).map((l) => {
    const cells = l.split('|').map((c) => c.trim());
    return [cells[1], cells[3]];
  }));
  for (const name of ['Delivery of a branch an earlier run finished', 'Who writes', 'Mode, when this session writes', 'Developer model and effort, when another vendor writes', 'Reviewers and their models', 'An expensive model for a developer, reviewer or lane', 'Commits', 'Push and one pull request or merge request', 'Replies to review comments on the pull request or merge request', 'An untriaged backlog']) {
    assert.ok(rows.get(name), `the start answer "${name}" has no rule`);
  }
  for (const name of ['Commits', 'Push and one pull request or merge request', 'An untriaged backlog']) {
    assert.match(rows.get(name), /open question/i, `"${name}" must stay open when the request does not settle it`);
  }
  const block = text.match(/```text\n(## mstack-build result\n[\s\S]*?)```/);
  assert.ok(block, 'the final block is missing');
  for (const line of ['State: ', 'Delivered: ', 'Not delivered: ', 'Commits: ', 'Pushed: ', 'Open questions: ', 'Next run: ']) {
    assert.ok(block[1].split('\n').some((l) => l.startsWith(line)), `the final block has no "${line}" line`);
  }
});
