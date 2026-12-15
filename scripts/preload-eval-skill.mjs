#!/usr/bin/env node
// Repository-only offline helper for CLI eval drivers.
// Preloads one staged local SKILL.md ahead of original trial stdin so the skill governs turn 1.
// Supply the staged file before turn 1 only; never preload downstream skills.
// No shipped skill may depend on this helper.
//
// Usage: node scripts/preload-eval-skill.mjs <path-to-SKILL.md> < prompt.txt
// Output: exact skill file bytes + "\n\n----- END SKILL -----\n\n" + exact stdin bytes.
// Exits 0 on success, 2 on bad arguments or an unreadable/empty skill file.
import fs from 'node:fs';

const DELIMITER = Buffer.from('\n\n----- END SKILL -----\n\n', 'utf8');
const USAGE = 'usage: node scripts/preload-eval-skill.mjs <path-to-SKILL.md>';

function fail(message) {
  fs.writeSync(2, `${message}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0] || args[0].includes('\0')) fail(USAGE);

let stat;
try {
  stat = fs.statSync(args[0]);
} catch {
  fail('invalid input: skill file is missing or unreadable');
}
if (!stat.isFile()) fail('invalid input: skill path must be a regular file');

let skillBytes;
try {
  skillBytes = fs.readFileSync(args[0]);
} catch {
  fail('invalid input: skill file is missing or unreadable');
}
if (skillBytes.length === 0) fail('invalid input: skill file is empty');

try {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const out = Buffer.concat([skillBytes, DELIMITER, ...chunks]);
  await new Promise((resolve, reject) => {
    process.stdout.write(out, (err) => (err ? reject(err) : resolve()));
  });
} catch (err) {
  fail(err instanceof Error ? err.message : 'failed to process input');
}
