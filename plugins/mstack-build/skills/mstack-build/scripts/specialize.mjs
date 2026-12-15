#!/usr/bin/env node
// Deterministic focus allocation for mstack-code-review specialized mode.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CANONICAL_VENDORS = ['claude', 'codex', 'antigravity'];
const VALID_VENDORS = new Set(CANONICAL_VENDORS);
const BASE_FOCUS = ['C', 'A', 'R'];
const RELIABILITY_CUE_RE = /\b(?:async|await|timeout)\b/i;
const ARCHITECTURE_CUE_RE = /\b(?:import|export)\b/i;

function detectPriority(diffBytes) {
  const lines = diffBytes.toString('utf8').split(/\r?\n/);
  let hasArchitectureCue = false;
  for (const line of lines) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const added = line.slice(1);
    if (RELIABILITY_CUE_RE.test(added)) return 'R';
    if (!hasArchitectureCue && ARCHITECTURE_CUE_RE.test(added)) {
      hasArchitectureCue = true;
    }
  }
  return hasArchitectureCue ? 'A' : 'C';
}

export function assignFocus(diffBytes, vendors) {
  if (!Buffer.isBuffer(diffBytes) || diffBytes.length === 0) {
    throw new Error('invalid input: diff must be a non-empty Buffer');
  }
  if (!Array.isArray(vendors) || vendors.length < 1 || vendors.length > 3) {
    throw new Error('invalid input: vendors must contain one to three unique vendor IDs');
  }

  const seen = new Set();
  for (const vendor of vendors) {
    if (typeof vendor !== 'string' || !VALID_VENDORS.has(vendor)) {
      throw new Error('invalid input: unknown vendor ID');
    }
    if (seen.has(vendor)) {
      throw new Error('invalid input: duplicate vendor ID');
    }
    seen.add(vendor);
  }

  const canonical = CANONICAL_VENDORS.filter((v) => seen.has(v));
  if (canonical.length === 1) {
    return {
      mode: 'general',
      assignments: [{ vendor: canonical[0], focus: [] }],
    };
  }

  const priority = detectPriority(diffBytes);
  const orderedFocus = [priority, ...BASE_FOCUS.filter((code) => code !== priority)];
  const firstByte = crypto.createHash('sha256').update(diffBytes).digest()[0];
  const offset = firstByte % canonical.length;
  const rotated = [...canonical.slice(offset), ...canonical.slice(0, offset)];

  const focusByVendor = new Map();
  if (canonical.length === 3) {
    focusByVendor.set(rotated[0], [orderedFocus[0]]);
    focusByVendor.set(rotated[1], [orderedFocus[1]]);
    focusByVendor.set(rotated[2], [orderedFocus[2]]);
  } else {
    focusByVendor.set(rotated[0], [orderedFocus[0]]);
    focusByVendor.set(rotated[1], [orderedFocus[1], orderedFocus[2]]);
  }

  return {
    mode: 'specialized',
    assignments: canonical.map((vendor) => ({
      vendor,
      focus: focusByVendor.get(vendor),
    })),
  };
}

function failCli(message) {
  fs.writeSync(2, `${message}\n`);
  process.exit(2);
}

function runCli(argv) {
  const [diffPath, ...vendors] = argv;
  if (typeof diffPath !== 'string' || diffPath.length === 0 || diffPath.includes('\0')) {
    failCli('invalid input: absolute diff path and one to three vendor IDs are required');
  }
  if (!path.isAbsolute(diffPath)) {
    failCli('invalid input: diff path must be absolute');
  }

  let stat;
  try {
    stat = fs.statSync(diffPath);
  } catch {
    failCli('invalid input: diff file is missing or unreadable');
  }
  if (!stat.isFile()) {
    failCli('invalid input: diff path must be a regular file');
  }

  let diffBytes;
  try {
    diffBytes = fs.readFileSync(diffPath);
  } catch {
    failCli('invalid input: diff file is missing or unreadable');
  }

  let result;
  try {
    result = assignFocus(diffBytes, vendors);
  } catch (err) {
    failCli(err instanceof Error ? err.message : 'invalid input');
  }

  fs.writeSync(1, `${JSON.stringify(result)}\n`);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2));
}
