import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const commandsPath = resolve(here, '../skills/mstack-vendors/references/commands.md');
const APPROVED = 'Run it as an approved command, because it needs the network and writes under the home folder.';

function section(text, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`^## ${escaped}\\s*$`, 'm'));
  if (parts.length < 2) return '';
  return parts[1].split(/^## /m)[0];
}

test('references/commands.md requires the approved-command sentence on both round-one and fix-round lines for host codex without hiding them from other hosts', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const codexSec = section(text, 'Codex');
  const devCopySec = section(text, 'A developer in a copy');

  assert.ok(codexSec, 'missing ## Codex section');
  assert.ok(devCopySec, 'missing ## A developer in a copy section');

  assert.match(
    codexSec,
    /both\b[^.\n]*command cell[^.\n]*fix-round line[^.\n]*Run it as an approved command, because it needs the network and writes under the home folder\./i,
    '## Codex must explicitly state that both the Command-cell line and the fix-round line carry the exact approved-command sentence',
  );

  const lines = devCopySec.split(/\r?\n/);
  const roundOneLine = lines.find((l) => l.startsWith('Run the Command cell of the claude row'));
  const fixLine = lines.find((l) => l.startsWith('A fix round:'));
  assert.ok(roundOneLine, 'missing round-one Command-cell line in ## A developer in a copy');
  assert.ok(fixLine, 'missing "A fix round:" line in ## A developer in a copy');
  for (const [label, line] of [['round-one', roundOneLine], ['fix-round', fixLine]]) {
    assert.ok(
      line.includes(`(On host codex, append: ${APPROVED})`),
      `${label} line in ## A developer in a copy must carry "(On host codex, append: ${APPROVED})"`,
    );
    assert.ok(
      !line.includes('[host codex]'),
      `${label} line must not use [host codex] bracket-omission syntax, which would drop the whole line on other hosts`,
    );
  }
});

test('references/commands.md holds exactly one read-only Antigravity reviewer command with deny list and 30m limit', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const headingMatches = [...text.matchAll(/^\*\*The `antigravity` review command\*\*/gm)];
  assert.equal(headingMatches.length, 1, 'expected exactly one Antigravity review command heading');

  const blockMatch = text.match(/\*\*The `antigravity` review command\*\*[^\n]*\n\n```text\n([^\n]+)\n```/);
  assert.ok(blockMatch, 'missing fenced command block for the Antigravity review command');
  const cmd = blockMatch[1];

  assert.match(cmd, /"deny":\s*\[[^\]]*"write_file\(\*\)"/, 'deny list must block write_file(*)');
  assert.match(cmd, /"deny":\s*\[[^\]]*"command\(\*\)"/, 'deny list must block command(*)');
  assert.match(cmd, /"deny":\s*\[[^\]]*"mcp\(\*\)"/, 'deny list must block mcp(*)');
  assert.match(cmd, /"deny":\s*\[[^\]]*"execute_url\(\*\)"/, 'deny list must block execute_url(*)');
  assert.doesNotMatch(cmd, /\$\(cat\b/, 'command must not pass the full diff via $(cat ...) in argv (hits 128 KiB MAX_ARG_STRLEN)');
  assert.match(cmd, /--print-timeout 30m\b/, 'command must enforce --print-timeout 30m');
  assert.doesNotMatch(cmd, /--dangerously-skip-permissions|--mode\s+(auto|accept-edits)/, 'command must not carry any flag that approves actions');

  const placeholders = [...cmd.matchAll(/<[^>]+>/g)].map((m) => m[0]);
  const allowed = new Set(['<workspace>', '<channel>', '<model>', '<prompt file>', '<scratch file>']);
  for (const p of placeholders) {
    assert.ok(allowed.has(p), `unexpected placeholder in Antigravity review command: ${p}`);
  }
  assert.ok(placeholders.includes('<prompt file>'), 'command must keep <prompt file>');
  assert.ok(placeholders.includes('<scratch file>'), 'command must keep <scratch file>');
});

test('references/commands.md defines ## Picked reviewers with host ordering, timeout, failure rules, and no replacement', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const pickedSec = section(text, 'Picked reviewers');
  assert.ok(pickedSec, 'missing ## Picked reviewers section');

  assert.match(pickedSec, /MSTACK_REVIEW_LIMIT_SECONDS/, 'must name MSTACK_REVIEW_LIMIT_SECONDS');
  assert.match(pickedSec, /is_error/, 'must name is_error');
  assert.match(pickedSec, /claude-code.*codex.*at the same time|at the same time.*claude-code.*codex/is, 'must require starting at the same time on claude-code and codex');
  assert.match(pickedSec, /antigravity.*one after another|one after another.*antigravity/is, 'must require running one after another on antigravity');
  assert.match(pickedSec, /not repeated, not repaired and not replaced|never repeated, repaired or replaced/i, 'must state that a failed run is not repeated, repaired or replaced');
  assert.match(pickedSec, /<prompt file>/, 'must name <prompt file>');
  assert.match(pickedSec, /<scratch file>/, 'must name <scratch file>');
});

test('references/commands.md ## Picked reviewers fails Antigravity on denied write_file, not on a benign denied command(*) when status is SUCCESS', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const pickedSec = section(text, 'Picked reviewers');
  assert.match(pickedSec, /write_file/, 'must scope denied-action failure to write_file denials');
  assert.match(pickedSec, /command\(\*\).*does not fail|denied shell command.*does not fail/is, 'must state that a denied command(*) does not fail a SUCCESS review');
  assert.match(pickedSec, /start agy interactively once to sign in/, 'must name the sign-in fix for a signed-out agy failure');
});

test('references/commands.md host sections and fallback do not contradict ## Picked reviewers', () => {
  const text = readFileSync(commandsPath, 'utf8');
  for (const h of ['Claude Code', 'Codex']) {
    const sec = section(text, h);
    assert.match(sec, /Picked reviewers|picked `code review`/i, `## ${h} must defer picked code review groups to ## Picked reviewers`);
  }
  const fb = section(text, 'The fallback review');
  assert.match(fb, /for a fallback review.*never start/i, 'Antigravity fallback rule must scope the ban to fallback reviews');
});

test('references/commands.md generalizes the Antigravity reviewer command and NDJSON decoding to ordinary reviews', () => {
  const text = readFileSync(commandsPath, 'utf8');
  assert.doesNotMatch(text, /\*\*The `antigravity` review command\*\*[^\n]*picked `code review` groups only/i);
  const top = text.split(/^## Claude Code\s*$/m)[0];
  assert.match(top, /\[antigravity available\]|\[antigravity reviewer\]/i, 'ordinary review steps must decode antigravity NDJSON output');
  assert.match(top, /result\.response/, 'ordinary review steps must read result.response');
  assert.match(top, /start agy interactively once to sign in/, 'ordinary review steps must include sign-in hint');
  assert.match(top, /every `available` reviewer row|chosen reviewer\(s\)/i, 'ordinary review steps must run confirmed selected available rows');
});

test('references/commands.md defines the Antigravity developer command and R3/R4 copy steps', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const devCopySec = section(text, 'A developer in a copy');
  assert.match(devCopySec, /\*\*The `antigravity` developer command\*\*/);
  const cmdMatch = devCopySec.match(/\*\*The `antigravity` developer command\*\*[^\n]*\n\n```text\n([^\n]+)\n```/);
  assert.ok(cmdMatch, 'missing fenced command block for Antigravity developer command');
  const cmd = cmdMatch[1];
  assert.match(cmd, /GIT_CONFIG_GLOBAL="<gitConfig>"/);
  assert.match(cmd, /GIT_CONFIG_SYSTEM="<gitConfig>"/);
  assert.match(cmd, /--dangerously-skip-permissions/);
  assert.match(cmd, /--output-format stream-json/);
  assert.match(cmd, /--model <model>/);
  assert.match(devCopySec, /-r <conversation id>/);
  assert.match(devCopySec, /always-proceed/);
  assert.match(devCopySec, /permission check failed|Permission denied/);
  assert.match(devCopySec, /pre-invocation|per-round/i);
  assert.match(devCopySec, /NEVER reuse that copy/i, 'failed -r resume must never reuse the failed copy');
  assert.match(devCopySec, /new clean copy/i, 'fresh fallback after failed -r resume must start in a new clean copy');
  assert.match(devCopySec, /\.mstack-plan\//, 'pinned patch check must account for .mstack-plan/ outside-checkout plans');
  assert.match(devCopySec, /effort-suffixed|matching model id suffix/i, 'antigravity fix-round escalation must carry effort-suffixed model id');
  assert.match(devCopySec, /Workspace: <copy>/, 'antigravity developer steps must refresh second reviewer with Workspace: <copy>');
  assert.match(devCopySec, /before.*apply|pinned candidate/i);
});

test('references/review-prompt.md blocks unrelated files outside workspace while allowing explicit prompt reading-list inputs', () => {
  const reviewPromptPath = resolve(here, '../skills/mstack-vendors/references/review-prompt.md');
  const text = readFileSync(reviewPromptPath, 'utf8');
  assert.match(text, /never read files outside the target workspace/i, 'must retain restriction on unrelated files outside workspace');
  assert.match(text, /explicitly listed in the prompt's reading list/i, 'must permit explicitly enumerated reading-list inputs outside workspace');
  assert.match(text, /plan or spec folder saved outside the repository/i, 'must cover plans saved outside the repository');
});

test('references/commands.md ## Two reviewers runs sequentially on Antigravity and allows parallel on Claude Code and Codex', () => {
  const text = readFileSync(commandsPath, 'utf8');
  const twoSec = section(text, 'Two reviewers');
  assert.doesNotMatch(twoSec, /only on the host `antigravity`/i);
  assert.match(twoSec, /antigravity.*one after the other|one after the other.*antigravity/is);
  assert.match(twoSec, /claude-code.*codex.*same time|parallel/is);
});

test('every claude command in references/commands.md names its session, so no second model lands in modelUsage', () => {
  const commands = readFileSync(commandsPath, 'utf8').split(/\r?\n/).filter((l) => /^cd .*"<channel>" -p --safe-mode/.test(l));
  assert.equal(commands.length, 2, 'expected the review command and the developer command');
  for (const c of commands) assert.match(c, / -n mstack-(review|developer) /);
});
