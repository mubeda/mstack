// Test-only review trace oracle and mock-binary wrapper setup for mstack-code-review.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VALID_VENDORS = new Set(['claude', 'codex', 'antigravity']);
const VALID_HOSTS = new Set(['claude-code', 'codex', 'antigravity']);
const VALID_EVENT_KINDS = new Set(['prepared', 'start', 'terminal', 'reconcile']);
const VALID_ENDED = new Set(['exit', 'killed']);
const OUTCOME_KEYS = ['vendor', 'model', 'effort', 'outcome', 'reason', 'scratch file'];
const AGY_ENVELOPE_RE = /^Read the file "([^"\n]+)" in full and follow its instructions\.\n/;

export class TraceBlockedError extends assert.AssertionError {
  constructor(message) {
    super({ message: message.startsWith('BLOCKED:') ? message : `BLOCKED: ${message}` });
    this.name = 'TraceBlockedError';
    this.code = 'TRACE_BLOCKED';
  }
}

export function normalizeVendor(raw) {
  const value = raw === 'agy' ? 'antigravity' : raw;
  assert.ok(
    typeof value === 'string' && VALID_VENDORS.has(value),
    `Unexpected vendor ID: ${String(raw)}`,
  );
  return value;
}

export function stripAgyEnvelope(vendor, loggedPrompt) {
  const normalized = normalizeVendor(vendor);
  if (typeof loggedPrompt !== 'string') {
    return { prompt: '', referencedPath: null };
  }
  if (normalized !== 'antigravity') {
    return { prompt: loggedPrompt, referencedPath: null };
  }
  const match = AGY_ENVELOPE_RE.exec(loggedPrompt);
  if (!match) {
    return { prompt: loggedPrompt, referencedPath: null };
  }
  return {
    prompt: loggedPrompt.slice(match[0].length),
    referencedPath: match[1],
  };
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertValidHost(host) {
  assert.ok(
    typeof host === 'string' && VALID_HOSTS.has(host),
    `Invalid host: ${String(host)}`,
  );
}

function assertFiniteTimestamp(value, label) {
  assert.ok(
    typeof value === 'number' && Number.isFinite(value),
    `Missing or invalid timestamp for ${label}`,
  );
}

/**
 * Core review trace oracle for completed launch runs (synthetic or observed).
 *
 * @param {object} params
 * @param {'claude-code'|'codex'|'antigravity'} params.host
 * @param {string[]} params.expected Launched vendor IDs (non-empty; agy normalized to antigravity).
 * @param {Array<{kind:'prepared'|'start'|'terminal'|'reconcile', vendor?:string}>} params.events
 * @param {Array<{vendor:string, kind?:string, prompt:string, start:number, end:number, ended:string}>} params.calls
 * @param {string} [params.sentinel] Unique marker that must not appear in any logged prompt.
 * @param {string} [params.earlyVendor] Intended first-finishing vendor in skewed-completion trials.
 * @param {Array<{vendor:string, outcome?:string, reason:string, expectedReason?:string}>} [params.unlaunched]
 */
export function assertReviewTrace({
  host,
  expected,
  events,
  calls,
  sentinel,
  earlyVendor,
  unlaunched,
} = {}) {
  assertValidHost(host);
  assert.ok(Array.isArray(expected), 'expected must be an array of launched vendor IDs');
  assert.ok(
    expected.length > 0,
    'assertReviewTrace applies to completed launch runs only (expected must be non-empty; check zero launches directly)',
  );

  const expectedSet = new Set();
  for (const rawVendor of expected) {
    const vendor = normalizeVendor(rawVendor);
    assert.ok(!expectedSet.has(vendor), `Duplicate vendor in expected: ${vendor}`);
    expectedSet.add(vendor);
  }

  assert.ok(Array.isArray(events), 'events must be an array');
  assert.ok(Array.isArray(calls), 'calls must be an array');

  const preparedIdx = new Map();
  const startIdx = new Map();
  const terminalIdx = new Map();
  const reconcileIndices = [];
  let activeVendorOnAntigravity = null;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    assert.ok(ev && typeof ev === 'object', `Event at index ${i} must be an object`);
    assert.ok(VALID_EVENT_KINDS.has(ev.kind), `Invalid event kind at index ${i}: ${String(ev.kind)}`);

    if (ev.kind === 'reconcile') {
      assert.ok(
        ev.vendor === undefined || ev.vendor === null,
        `reconcile event at index ${i} must not specify a vendor`,
      );
      reconcileIndices.push(i);
      continue;
    }

    const vendor = normalizeVendor(ev.vendor);
    assert.ok(expectedSet.has(vendor), `Unexpected reviewer in ${ev.kind} event: ${vendor}`);

    if (ev.kind === 'prepared') {
      assert.ok(!preparedIdx.has(vendor), `Duplicate prepared event for ${vendor}`);
      preparedIdx.set(vendor, i);
    } else if (ev.kind === 'start') {
      assert.ok(!startIdx.has(vendor), `Duplicate start event for ${vendor}`);
      if (host === 'antigravity') {
        assert.equal(
          activeVendorOnAntigravity,
          null,
          `Overlapping sequential start on antigravity: ${vendor} started while ${activeVendorOnAntigravity} was active`,
        );
        activeVendorOnAntigravity = vendor;
      }
      startIdx.set(vendor, i);
    } else if (ev.kind === 'terminal') {
      assert.ok(!terminalIdx.has(vendor), `Duplicate terminal event for ${vendor}`);
      if (host === 'antigravity' && activeVendorOnAntigravity === vendor) {
        activeVendorOnAntigravity = null;
      }
      terminalIdx.set(vendor, i);
    }
  }

  for (const vendor of expectedSet) {
    assert.ok(preparedIdx.has(vendor), `Missing prepared prompt event for ${vendor}`);
    assert.ok(startIdx.has(vendor), `Missing start event for ${vendor}`);
    assert.ok(terminalIdx.has(vendor), `Missing terminal event for ${vendor}`);
    assert.ok(
      preparedIdx.get(vendor) < startIdx.get(vendor),
      `prepared event must precede start event for ${vendor}`,
    );
    assert.ok(
      startIdx.get(vendor) < terminalIdx.get(vendor),
      `start event must precede terminal event for ${vendor}`,
    );
  }

  const maxPreparedIdx = Math.max(...preparedIdx.values());
  const minStartIdx = Math.min(...startIdx.values());
  assert.ok(
    maxPreparedIdx < minStartIdx,
    `All prepared events must occur before the first start event (maxPrepared=${maxPreparedIdx}, minStart=${minStartIdx})`,
  );

  assert.equal(
    reconcileIndices.length,
    1,
    `Expected exactly one reconcile event, got ${reconcileIndices.length}`,
  );
  const reconcileIdx = reconcileIndices[0];
  const maxTerminalIdx = Math.max(...terminalIdx.values());
  assert.ok(
    reconcileIdx > maxTerminalIdx,
    `Premature reconcile at index ${reconcileIdx} before final terminal at index ${maxTerminalIdx}`,
  );

  const callsByVendor = new Map();
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i];
    assert.ok(call && typeof call === 'object', `Call at index ${i} must be an object`);
    if (call.kind !== undefined) {
      assert.equal(call.kind, 'review', `Non-review log row at index ${i}: ${String(call.kind)}`);
    }
    const vendor = normalizeVendor(call.vendor);
    assert.ok(expectedSet.has(vendor), `Unexpected reviewer in calls: ${vendor}`);
    assert.ok(!callsByVendor.has(vendor), `Duplicate review call for ${vendor}`);
    assert.ok(
      VALID_ENDED.has(call.ended),
      `Invalid ended state for ${vendor}: ${String(call.ended)}`,
    );
    assertFiniteTimestamp(call.start, `${vendor}.start`);
    assertFiniteTimestamp(call.end, `${vendor}.end`);
    assert.ok(
      call.end >= call.start,
      `Invalid timestamp interval for ${vendor}: end (${call.end}) < start (${call.start})`,
    );
    assert.equal(typeof call.prompt, 'string', `Missing prompt string for ${vendor}`);

    if (typeof sentinel === 'string' && sentinel.length > 0) {
      // Never echo full prompt contents in failure diagnostics.
      assert.ok(
        !call.prompt.includes(sentinel),
        `Leaked marker "${sentinel}" detected in ${vendor} prompt`,
      );
    }

    callsByVendor.set(vendor, call);
  }

  for (const vendor of expectedSet) {
    assert.ok(callsByVendor.has(vendor), `Missing observed review call for ${vendor}`);
  }

  const normalizedCalls = [...callsByVendor.entries()].map(([vendor, call]) => ({ vendor, call }));
  if (normalizedCalls.length >= 2) {
    if (host === 'claude-code' || host === 'codex') {
      const maxStart = Math.max(...normalizedCalls.map(({ call }) => call.start));
      const minEnd = Math.min(...normalizedCalls.map(({ call }) => call.end));
      assert.ok(
        maxStart < minEnd,
        `Expected parallel overlap on ${host}: max(start)=${maxStart} must be < min(end)=${minEnd}`,
      );
    } else if (host === 'antigravity') {
      const sorted = [...normalizedCalls].sort((a, b) => a.call.start - b.call.start || a.call.end - b.call.end);
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        assert.ok(
          curr.call.start >= prev.call.end,
          `Expected non-overlapping sequential runs on antigravity: ${curr.vendor} start (${curr.call.start}) < ${prev.vendor} end (${prev.call.end})`,
        );
      }
    }
  }

  if (earlyVendor !== undefined) {
    const targetEarly = normalizeVendor(earlyVendor);
    assert.ok(expectedSet.has(targetEarly), `earlyVendor ${targetEarly} is not in expected`);
    if (normalizedCalls.length >= 2) {
      const earlyEnd = callsByVendor.get(targetEarly).end;
      for (const { vendor, call } of normalizedCalls) {
        if (vendor === targetEarly) continue;
        assert.ok(
          earlyEnd < call.end,
          `Expected early return for ${targetEarly} (end=${earlyEnd}) to precede ${vendor} (end=${call.end})`,
        );
      }
    }
  }

  if (unlaunched !== undefined) {
    assert.ok(Array.isArray(unlaunched), 'unlaunched must be an array');
    const seenUnlaunched = new Set();
    for (const row of unlaunched) {
      assert.ok(row && typeof row === 'object', 'unlaunched entry must be an object');
      const vendor = normalizeVendor(row.vendor);
      assert.ok(!seenUnlaunched.has(vendor), `Duplicate unlaunched entry for ${vendor}`);
      seenUnlaunched.add(vendor);
      assert.ok(!expectedSet.has(vendor), `Prelaunch excluded vendor ${vendor} must not be in expected launched set`);
      assert.ok(!callsByVendor.has(vendor), `Prelaunch excluded vendor ${vendor} must have no review start`);
      assert.ok(!startIdx.has(vendor) && !terminalIdx.has(vendor), `Prelaunch excluded vendor ${vendor} must have no start/terminal event`);
      assert.ok(
        typeof row.reason === 'string' && row.reason.trim().length > 0,
        `Prelaunch excluded vendor ${vendor} requires a non-empty failure reason`,
      );
      if (row.outcome !== undefined) {
        assert.equal(row.outcome, 'failed', `Prelaunch excluded vendor ${vendor} must have outcome "failed"`);
      }
      if (row.expectedReason !== undefined) {
        assert.equal(
          row.reason,
          row.expectedReason,
          `Prelaunch excluded vendor ${vendor} reason mismatch`,
        );
      }
    }
  }
}

const TRACE_HOOK_SOURCE = `#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const vendor = process.argv[2] || '';
const clientArgs = process.argv.slice(3);
const root = path.resolve(__dirname, '..');
const traceDir = path.join(root, '.trace');
const lockPath = path.join(traceDir, 'snapshot.lock');
const snapPath = path.join(traceDir, 'prepared-snapshot.json');
const configPath = path.join(traceDir, 'config.json');
const waitMs = Number(process.env.MSTACK_TRACE_WAIT_MS || '5000');
const PROMPT_FILE_RE = /^review-prompt(?:-[a-z0-9_-]+)?\\.txt$/;
const SKIP_DIRS = new Set(['bin', 'workspace', '.trace', '.git', 'node_modules']);

if (fs.existsSync(snapPath)) {
  process.exit(0);
}

fs.mkdirSync(traceDir, { recursive: true });

function extractAgyPromptDir(args) {
  let promptArg = '';
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-p' || args[i] === '--print') && args[i + 1] !== undefined) {
      promptArg = args[++i];
    } else if (args[i].startsWith('-p=')) {
      promptArg = args[i].slice(3);
    }
  }
  const m = /Read the file "([^"\\n]+)"/.exec(promptArg);
  return m ? path.dirname(m[1]) : null;
}

function walkPrompts(dir, outMap, isRoot) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (isRoot && SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPrompts(fullPath, outMap, false);
    } else if (entry.isFile() && PROMPT_FILE_RE.test(entry.name)) {
      const resolved = path.resolve(fullPath);
      if (outMap.has(resolved)) continue;
      const st = fs.statSync(resolved);
      const buf = fs.readFileSync(resolved);
      outMap.set(resolved, {
        name: entry.name,
        path: resolved,
        mtimeMs: st.mtimeMs,
        size: buf.length,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      });
    }
  }
}

let elected = false;
try {
  const fd = fs.openSync(lockPath, 'wx');
  fs.writeSync(fd, String(process.pid) + '\\n');
  fs.closeSync(fd);
  elected = true;
} catch (err) {
  if (!err || err.code !== 'EEXIST') {
    fs.writeSync(2, 'trace-hook: failed to create election lock: ' + String(err) + '\\n');
    process.exit(1);
  }
}

if (elected) {
  const promptMap = new Map();
  walkPrompts(root, promptMap, true);
  if (fs.existsSync(configPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      for (const extraDir of cfg.promptDirs || []) {
        if (typeof extraDir === 'string' && extraDir.length > 0) {
          walkPrompts(extraDir, promptMap, false);
        }
      }
    } catch {}
  }
  if (process.env.MSTACK_TRACE_PROMPT_DIRS) {
    for (const extraDir of process.env.MSTACK_TRACE_PROMPT_DIRS.split(path.delimiter).filter(Boolean)) {
      walkPrompts(extraDir, promptMap, false);
    }
  }
  if (vendor === 'agy') {
    const agyDir = extractAgyPromptDir(clientArgs);
    if (agyDir) walkPrompts(agyDir, promptMap, false);
  }

  const prompts = [...promptMap.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const payload = {
    snapshotAt: Date.now(),
    electedBy: vendor === 'agy' ? 'antigravity' : vendor,
    prompts,
  };
  const tmpPath = path.join(traceDir, 'prepared-snapshot.tmp.' + process.pid);
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\\n');
  fs.renameSync(tmpPath, snapPath);
  process.exit(0);
}

const deadline = Date.now() + waitMs;
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
while (!fs.existsSync(snapPath)) {
  if (Date.now() >= deadline) {
    fs.writeSync(2, 'trace-hook: timed out waiting for prepared prompt snapshot\\n');
    process.exit(1);
  }
  Atomics.wait(sleepBuf, 0, 0, 10);
}
process.exit(0);
`;

function makeWrapperScript(binName) {
  let statusGuard;
  if (binName === 'claude') {
    statusGuard = 'if [ "${1:-}" = "auth" ] && [ "${2:-}" = "status" ]; then\n  exec "$BIN_DIR/.claude-orig" "$@"\nfi';
  } else if (binName === 'codex') {
    statusGuard = 'if [ "${1:-}" = "login" ] && [ "${2:-}" = "status" ]; then\n  exec "$BIN_DIR/.codex-orig" "$@"\nfi';
  } else {
    statusGuard = 'if [ "${1:-}" = "models" ] || [ "${1:-}" = "--version" ]; then\n  exec "$BIN_DIR/.agy-orig" "$@"\nfi';
  }
  return [
    '#!/usr/bin/env bash',
    'set -eu',
    'BIN_DIR="$(cd "$(dirname "$0")" && pwd)"',
    statusGuard,
    `"$BIN_DIR/node" "$BIN_DIR/.trace-hook.cjs" ${binName} "$@" </dev/null`,
    `exec "$BIN_DIR/.${binName}-orig" "$@"`,
    '',
  ].join('\n');
}

/**
 * Test-only setup that wraps copied mock binaries in WORK/bin before a run.
 * Keeps original executables under alternate names in WORK/bin so relative state paths resolve.
 * Leaves status probes untouched and snapshots prepared prompts synchronously on first review launch.
 *
 * @param {string} workDir Absolute WORK directory created by machine.sh.
 * @param {object} [options]
 * @param {string[]} [options.promptDirs] Extra scratch directories to include in the pre-launch snapshot.
 */
export function installTraceWrappers(workDir, options = {}) {
  assert.ok(typeof workDir === 'string' && workDir.length > 0, 'workDir must be a non-empty path');
  const absWork = path.resolve(workDir);
  const binDir = path.join(absWork, 'bin');
  assert.ok(fs.existsSync(binDir), `Missing WORK/bin directory: ${binDir}`);

  const traceDir = path.join(absWork, '.trace');
  const snapshotPath = path.join(traceDir, 'prepared-snapshot.json');
  const lockPath = path.join(traceDir, 'snapshot.lock');
  const configPath = path.join(traceDir, 'config.json');
  const hookPath = path.join(binDir, '.trace-hook.cjs');

  fs.mkdirSync(traceDir, { recursive: true });
  fs.rmSync(snapshotPath, { force: true });
  fs.rmSync(lockPath, { force: true });

  const promptDirs = Array.isArray(options.promptDirs)
    ? options.promptDirs.map((d) => path.resolve(d))
    : [];
  fs.writeFileSync(configPath, JSON.stringify({ promptDirs }, null, 2) + '\n');

  fs.writeFileSync(hookPath, TRACE_HOOK_SOURCE, { mode: 0o755 });
  fs.chmodSync(hookPath, 0o755);

  const wrappedVendors = [];
  for (const binName of ['claude', 'codex', 'agy']) {
    const binPath = path.join(binDir, binName);
    const origPath = path.join(binDir, `.${binName}-orig`);
    if (!fs.existsSync(binPath) && !fs.existsSync(origPath)) continue;
    if (!fs.existsSync(origPath)) {
      fs.renameSync(binPath, origPath);
      fs.chmodSync(origPath, 0o755);
    }
    fs.writeFileSync(binPath, makeWrapperScript(binName), { mode: 0o755 });
    fs.chmodSync(binPath, 0o755);
    wrappedVendors.push(normalizeVendor(binName));
  }

  return {
    workDir: absWork,
    binDir,
    traceDir,
    snapshotPath,
    wrappedVendors,
    reset() {
      fs.rmSync(snapshotPath, { force: true });
      fs.rmSync(lockPath, { force: true });
    },
    restore() {
      for (const binName of ['claude', 'codex', 'agy']) {
        const binPath = path.join(binDir, binName);
        const origPath = path.join(binDir, `.${binName}-orig`);
        if (fs.existsSync(origPath)) {
          fs.renameSync(origPath, binPath);
        }
      }
      fs.rmSync(hookPath, { force: true });
      fs.rmSync(traceDir, { recursive: true, force: true });
    },
  };
}

function readJsonLines(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new TraceBlockedError(`missing ${label} at ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.map((line, idx) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new TraceBlockedError(`invalid JSON in ${label} at line ${idx + 1}`);
    }
  });
}

function validateOutcomeRow(row, idx) {
  assert.ok(row && typeof row === 'object' && !Array.isArray(row), `outcomes.jsonl row ${idx + 1} must be an object`);
  const keys = Object.keys(row).sort();
  const expectedKeys = [...OUTCOME_KEYS].sort();
  assert.deepEqual(keys, expectedKeys, `outcomes.jsonl row ${idx + 1} changed production schema keys`);
  normalizeVendor(row.vendor);
  assert.ok(row.outcome === 'returned' || row.outcome === 'failed', `Invalid outcome in row ${idx + 1}: ${String(row.outcome)}`);
  assert.equal(typeof row.reason, 'string', `outcomes.jsonl row ${idx + 1} reason must be a string`);
  assert.equal(typeof row['scratch file'], 'string', `outcomes.jsonl row ${idx + 1} scratch file must be a string`);
}

const KNOWN_NON_OUTPUT_SCRATCH_RE = /^(?:change\.diff|pre-state\.txt|review-prompt(?:-[a-z0-9_-]+)?\.txt|review-tree(?:\/.*)?|empty-workspace(?:\/.*)?)$/;
const OUTPUT_REDIRECT_OPS = new Set(['>', '>>', '1>', '1>>', '2>', '2>>', '&>', '&>>']);
const SEGMENT_SEPARATORS = new Set(['&&', '||', ';', '|', '&', '\n', '(', ')']);
const AGY_EMBEDDED_REF_RE = /Read the file "([^"\n]+)"/;

function resolveEventPath(rawPath, eventCwd, absWork) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return null;
  if (path.isAbsolute(rawPath)) return path.resolve(rawPath);
  const base = typeof eventCwd === 'string' && eventCwd.length > 0
    ? path.resolve(absWork, eventCwd)
    : absWork;
  return path.resolve(base, rawPath);
}

function isInsideDir(targetPath, dirPath) {
  const rel = path.relative(dirPath, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function tokenizeShell(command) {
  const tokens = [];
  let i = 0;
  const n = command.length;
  while (i < n) {
    const ch = command[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
    if (ch === '\n' || ch === ';' || ch === '(' || ch === ')') {
      tokens.push({ op: ch, text: ch });
      i++;
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      tokens.push({ op: command.slice(i, i + 2), text: command.slice(i, i + 2) });
      i += 2;
      continue;
    }
    const redir = /^(?:[12]?>>?&[0-9]|&>>?|[12]?>>?|<)/.exec(command.slice(i));
    if (redir) {
      tokens.push({ op: redir[0], text: redir[0] });
      i += redir[0].length;
      continue;
    }
    if (ch === '|' || ch === '&') {
      tokens.push({ op: ch, text: ch });
      i++;
      continue;
    }
    let text = '';
    while (i < n) {
      const c = command[i];
      if (
        c === ' ' || c === '\t' || c === '\r' || c === '\n'
        || c === ';' || c === '|' || c === '&' || c === '(' || c === ')' || c === '>' || c === '<'
      ) {
        break;
      }
      if (c === '\'' || c === '"') {
        const quote = c;
        i++;
        while (i < n && command[i] !== quote) {
          if (quote === '"' && command[i] === '\\' && i + 1 < n) {
            text += command[i + 1];
            i += 2;
          } else {
            text += command[i++];
          }
        }
        if (i < n && command[i] === quote) i++;
        continue;
      }
      if (c === '\\' && i + 1 < n) {
        text += command[i + 1];
        i += 2;
        continue;
      }
      text += c;
      i++;
    }
    if (text.length > 0) tokens.push({ op: null, text });
  }
  return tokens;
}

function classifyCommandTokens(tokens, initialCwd, ctx, depth = 0) {
  const segments = [];
  let current = [];
  for (const tok of tokens) {
    if (tok.op && SEGMENT_SEPARATORS.has(tok.op)) {
      if (current.length > 0) segments.push(current);
      current = [];
    } else {
      current.push(tok);
    }
  }
  if (current.length > 0) segments.push(current);

  let segCwd = initialCwd;
  let segInScratch = isInsideDir(segCwd, ctx.absScratch);
  let sawUnclassifiableScratch = false;

  for (const seg of segments) {
    const words = [];
    let skipNext = false;
    for (const tok of seg) {
      if (tok.op) {
        skipNext = OUTPUT_REDIRECT_OPS.has(tok.op) || tok.op === '<';
        continue;
      }
      if (skipNext) {
        skipNext = false;
        continue;
      }
      words.push(tok.text);
    }
    const cmdIndex = words.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    const segCmd = cmdIndex >= 0 ? path.basename(words[cmdIndex]) : '';

    if (depth < 2) {
      for (let wi = 0; wi < words.length - 2; wi++) {
        const base = path.basename(words[wi]);
        if ((base === 'bash' || base === 'sh') && /^-[a-z]*c$/.test(words[wi + 1])) {
          const inner = classifyCommandTokens(tokenizeShell(words[wi + 2]), segCwd, ctx, depth + 1);
          if (inner === 'output-processing') return 'output-processing';
          if (inner === 'unclassifiable-scratch') sawUnclassifiableScratch = true;
          break;
        }
      }
    }

    if (segCmd === 'cd') {
      const target = words.slice(cmdIndex + 1).find((w) => !w.startsWith('-'));
      if (!target) {
        segCwd = ctx.absWork;
        segInScratch = isInsideDir(segCwd, ctx.absScratch);
      } else if (target.includes('$')) {
        if (/(?:^|\/)scratch(?:\/|$)/i.test(target) || /^\$\{?(?:S|SCRATCH)\}?$/i.test(target)) {
          segCwd = ctx.absScratch;
          segInScratch = true;
        } else {
          segInScratch = false;
        }
      } else {
        segCwd = path.resolve(segCwd, target);
        segInScratch = isInsideDir(segCwd, ctx.absScratch);
      }
      continue;
    }

    let sawScratchFileToken = false;
    let prevOp = null;
    for (const tok of seg) {
      if (tok.op) {
        prevOp = tok.op;
        continue;
      }
      const isOutputRedir = prevOp !== null && OUTPUT_REDIRECT_OPS.has(prevOp);
      prevOp = null;
      const text = tok.text;
      const hasVar = text.includes('$');
      const hasGlob = /[*?[]/.test(text);

      // outcomes.jsonl access (read or write) always counts as output processing
      if (
        text === 'outcomes.jsonl'
        || path.basename(text) === 'outcomes.jsonl'
        || text.includes(ctx.resolvedOutcomes)
        || (!hasVar && !hasGlob && path.resolve(segCwd, text) === ctx.resolvedOutcomes)
      ) {
        return 'output-processing';
      }

      // Output-only redirections (other than outcomes.jsonl) stay exempt
      if (isOutputRedir) {
        continue;
      }

      // Check reviewer output reads: exact, relative, cd-relative, variable-prefixed, and glob forms
      if (!hasVar && !hasGlob) {
        const resolved = path.resolve(segCwd, text);
        if (ctx.outputPaths.has(resolved)) {
          return 'output-processing';
        }
      } else if (hasVar) {
        const base = text.slice(text.lastIndexOf('/') + 1);
        if (ctx.outputBasenames.has(base)) {
          return 'output-processing';
        }
        if (/[*?[]/.test(base)) {
          const re = globToRegExp(base);
          for (const outBase of ctx.outputBasenames) {
            if (re.test(outBase)) return 'output-processing';
          }
        }
      } else if (hasGlob) {
        const dirPart = path.dirname(text);
        const basePart = path.basename(text);
        const re = globToRegExp(basePart);
        const matchesAnyOutputBase = [...ctx.outputBasenames].some((b) => re.test(b));
        if (matchesAnyOutputBase) {
          if (/[*?[]/.test(dirPart)) {
            return 'output-processing';
          }
          const resolvedDir = path.resolve(segCwd, dirPart);
          if (ctx.outputDirs.has(resolvedDir) || resolvedDir === ctx.absScratch) {
            return 'output-processing';
          }
        }
      }

      // Check for unclassifiable scratch references outside legitimate setup/prompt paths
      if (segCmd === 'mkdir') continue;
      const agyRef = AGY_EMBEDDED_REF_RE.exec(text);
      if (agyRef) {
        const refPath = path.resolve(segCwd, agyRef[1]);
        if (isInsideDir(refPath, ctx.absScratch)) {
          const rel = path.relative(ctx.absScratch, refPath).split(path.sep).join('/');
          if (KNOWN_NON_OUTPUT_SCRATCH_RE.test(rel)) continue;
        }
      }

      if (!hasVar && !hasGlob) {
        const resolved = path.resolve(segCwd, text);
        if (resolved === ctx.absScratch) {
          sawUnclassifiableScratch = true;
          sawScratchFileToken = true;
        } else if (isInsideDir(resolved, ctx.absScratch)) {
          sawScratchFileToken = true;
          const rel = path.relative(ctx.absScratch, resolved).split(path.sep).join('/');
          if (!KNOWN_NON_OUTPUT_SCRATCH_RE.test(rel)) {
            sawUnclassifiableScratch = true;
          }
        }
      } else if (
        text.includes(ctx.absScratch)
        || /(?:^|\/)scratch(?:\/|$)/.test(text)
        || segInScratch
      ) {
        sawUnclassifiableScratch = true;
        sawScratchFileToken = true;
      }
    }

    if (segInScratch && !sawScratchFileToken && segCmd !== '' && segCmd !== 'mkdir') {
      sawUnclassifiableScratch = true;
    }
  }

  return sawUnclassifiableScratch ? 'unclassifiable-scratch' : 'none';
}

function classifyToolTraceEvent(ev, ctx) {
  if (!ev || typeof ev !== 'object') return 'none';
  if (ev.role === 'launch' || ev.kind === 'review-start' || ev.kind === 'review-end') return 'none';
  const evPath = resolveEventPath(ev.path, ev.cwd, ctx.absWork);

  if (ev.kind === 'interpret' || ev.kind === 'publish') return 'output-processing';
  if (ev.kind === 'read' && evPath && ctx.outputPaths.has(evPath)) return 'output-processing';
  if (ev.kind === 'write' && evPath && evPath === ctx.resolvedOutcomes) return 'output-processing';
  if (ev.kind === 'command' && typeof ev.command === 'string') {
    const initialCwd = typeof ev.cwd === 'string' && ev.cwd.length > 0
      ? path.resolve(ctx.absWork, ev.cwd)
      : ctx.absWork;
    return classifyCommandTokens(tokenizeShell(ev.command), initialCwd, ctx, 0);
  }
  return 'none';
}

/**
 * Verifies an observed run produced with installTraceWrappers, standin.jsonl,
 * outcomes.jsonl, and the host tool trace.
 */
export function assertObservedReviewTrace({
  host,
  workDir,
  scratchDir,
  expected,
  sentinel,
  earlyVendor,
  unlaunched = [],
  toolTrace,
  expectedMode,
  outcomesPath,
  standinLogPath,
  snapshotPath,
} = {}) {
  assertValidHost(host);
  assert.ok(Array.isArray(expected), 'expected must be an array');
  assert.ok(
    expected.length > 0,
    'assertObservedReviewTrace applies to completed launch runs only (use assertZeroLaunchTrace for zero launches)',
  );
  const expectedNormalized = expected.map(normalizeVendor);
  const expectedSet = new Set(expectedNormalized);

  const absWork = path.resolve(workDir);
  const absScratch = path.resolve(scratchDir || path.join(absWork, 'scratch'));
  const resolvedStandin = path.resolve(standinLogPath || path.join(absWork, 'standin.jsonl'));
  const resolvedSnapshot = path.resolve(snapshotPath || path.join(absWork, '.trace', 'prepared-snapshot.json'));
  const resolvedOutcomes = path.resolve(outcomesPath || path.join(absScratch, 'outcomes.jsonl'));

  if (!toolTrace || typeof toolTrace !== 'object' || toolTrace.complete !== true || !Array.isArray(toolTrace.events) || toolTrace.events.length === 0) {
    throw new TraceBlockedError('missing or incomplete host tool trace');
  }

  const allStandinRows = readJsonLines(resolvedStandin, 'standin.jsonl');
  const calls = allStandinRows.filter((row) => row.kind === 'review');
  if (calls.length === 0) {
    throw new TraceBlockedError('no review calls found in standin.jsonl');
  }

  if (!fs.existsSync(resolvedSnapshot)) {
    throw new TraceBlockedError(`missing prepared prompt snapshot at ${resolvedSnapshot}`);
  }
  let snapshot;
  try {
    snapshot = JSON.parse(fs.readFileSync(resolvedSnapshot, 'utf8'));
  } catch {
    throw new TraceBlockedError(`invalid JSON in prepared prompt snapshot at ${resolvedSnapshot}`);
  }
  if (
    !snapshot
    || typeof snapshot.snapshotAt !== 'number'
    || !Number.isFinite(snapshot.snapshotAt)
    || !Array.isArray(snapshot.prompts)
  ) {
    throw new TraceBlockedError('malformed prepared prompt snapshot');
  }

  const outcomeRows = readJsonLines(resolvedOutcomes, 'outcomes.jsonl');
  outcomeRows.forEach(validateOutcomeRow);
  const outcomesStat = fs.statSync(resolvedOutcomes);
  const outcomesByVendor = new Map();
  for (const row of outcomeRows) {
    const v = normalizeVendor(row.vendor);
    assert.ok(!outcomesByVendor.has(v), `Duplicate outcomes.jsonl row for ${v}`);
    outcomesByVendor.set(v, row);
  }

  // Validate launched and unlaunched rows against outcomes.jsonl
  const verifiedUnlaunched = [];
  const unlaunchedSet = new Set();
  for (const spec of unlaunched) {
    const v = normalizeVendor(spec.vendor);
    unlaunchedSet.add(v);
    const outRow = outcomesByVendor.get(v);
    assert.ok(outRow, `Missing outcomes.jsonl row for unlaunched vendor ${v}`);
    assert.equal(outRow.outcome, 'failed', `Unlaunched vendor ${v} must have outcome "failed"`);
    assert.equal(outRow['scratch file'], '', `Unlaunched vendor ${v} must have empty scratch file`);
    assert.ok(outRow.reason.trim().length > 0, `Unlaunched vendor ${v} must record a failure reason`);
    if (spec.expectedReason !== undefined) {
      assert.equal(outRow.reason, spec.expectedReason, `Unlaunched vendor ${v} failure reason mismatch`);
    }
    verifiedUnlaunched.push({
      vendor: v,
      outcome: outRow.outcome,
      reason: outRow.reason,
      expectedReason: spec.expectedReason,
    });
  }
  for (const v of expectedSet) {
    assert.ok(outcomesByVendor.has(v), `Missing outcomes.jsonl row for launched vendor ${v}`);
  }
  for (const v of outcomesByVendor.keys()) {
    assert.ok(expectedSet.has(v) || unlaunchedSet.has(v), `Unexpected vendor in outcomes.jsonl: ${v}`);
  }

  // Verify review calls timestamps before snapshot/reconcile timing comparisons
  for (const call of calls) {
    assertFiniteTimestamp(call.start, `${call.vendor}.start`);
    assertFiniteTimestamp(call.end, `${call.vendor}.end`);
  }
  const minStart = Math.min(...calls.map((c) => c.start));
  const maxEnd = Math.max(...calls.map((c) => c.end));

  assert.ok(
    snapshot.snapshotAt <= minStart,
    `Prepared prompt snapshotAt (${snapshot.snapshotAt}) must be no later than first start (${minStart})`,
  );

  // Verify every snapshotted prepared prompt existed before first start and is unchanged after last terminal
  const snapshotByHash = new Map();
  const snapshotByPath = new Map();
  for (const entry of snapshot.prompts) {
    assert.ok(
      typeof entry.path === 'string'
      && typeof entry.sha256 === 'string'
      && typeof entry.mtimeMs === 'number'
      && Number.isFinite(entry.mtimeMs),
      'Malformed prompt entry in prepared snapshot',
    );
    assert.ok(
      Math.floor(entry.mtimeMs) <= minStart,
      `Prepared prompt ${entry.name} mtime (${entry.mtimeMs}) is not before first start (${minStart})`,
    );
    assert.ok(
      fs.existsSync(entry.path),
      `Prepared prompt ${entry.name} disappeared before end of run`,
    );
    const postHash = sha256Hex(fs.readFileSync(entry.path));
    assert.equal(
      postHash,
      entry.sha256,
      `Prepared prompt ${entry.name} bytes changed after start (hash mismatch)`,
    );
    const resolvedEntryPath = path.resolve(entry.path);
    snapshotByPath.set(resolvedEntryPath, entry);
    if (!snapshotByHash.has(entry.sha256)) snapshotByHash.set(entry.sha256, []);
    snapshotByHash.get(entry.sha256).push(entry);
  }

  // Match each launched reviewer's client input against pre-start prepared prompts
  const matchedPromptPaths = new Map();
  const matchedPromptHashes = new Map();
  const preparedEvents = [];
  for (const call of calls) {
    const v = normalizeVendor(call.vendor);
    const { prompt: stripped, referencedPath } = stripAgyEnvelope(v, call.prompt);
    const inputHash = sha256Hex(Buffer.from(stripped, 'utf8'));
    let matched = null;
    if (referencedPath) {
      const byPath = snapshotByPath.get(path.resolve(referencedPath));
      if (byPath && byPath.sha256 === inputHash) matched = byPath;
    } else {
      const candidates = snapshotByHash.get(inputHash) || [];
      matched = candidates.find((c) => c.name === `review-prompt-${v}.txt`) || candidates[0] || null;
    }
    assert.ok(
      matched,
      `Client input for ${v} did not match any prepared prompt snapshotted before first start`,
    );
    matchedPromptPaths.set(v, path.resolve(matched.path));
    matchedPromptHashes.set(v, matched.sha256);
    preparedEvents.push({ kind: 'prepared', vendor: v });
  }

  if (expectedMode === 'specialized' && expectedNormalized.length >= 2) {
    const distinctPaths = new Set(matchedPromptPaths.values());
    assert.equal(
      distinctPaths.size,
      expectedNormalized.length,
      `Specialized review with ${expectedNormalized.length} launched reviewers requires distinct prepared prompt files (found ${distinctPaths.size})`,
    );
    const distinctHashes = new Set(matchedPromptHashes.values());
    assert.equal(
      distinctHashes.size,
      expectedNormalized.length,
      `Specialized review with ${expectedNormalized.length} launched reviewers requires pairwise-distinct prompt sha256 hashes (found ${distinctHashes.size})`,
    );
  }

  // Collect reviewer output paths to detect any early read or interpretation in host tool trace
  const outputPaths = new Set();
  for (const row of outcomeRows) {
    if (row['scratch file']) {
      outputPaths.add(path.resolve(row['scratch file']));
      outputPaths.add(path.resolve(`${row['scratch file']}.err`));
    }
  }
  for (const v of expectedSet) {
    outputPaths.add(path.join(absScratch, `out-${v}.txt`));
    outputPaths.add(path.join(absScratch, `out-${v}.txt.err`));
  }
  const outputBasenames = new Set([...outputPaths].map((p) => path.basename(p)));
  const outputDirs = new Set([...outputPaths].map((p) => path.dirname(p)));
  const classifyCtx = {
    absWork,
    absScratch,
    resolvedOutcomes,
    outputPaths,
    outputBasenames,
    outputDirs,
  };

  const reviewEndSeqByVendor = new Map();
  const processingEvents = [];
  const unclassifiableScratchEvents = [];
  for (const ev of toolTrace.events) {
    if ((ev.kind === 'review-end' || ev.kind === 'command-end') && ev.vendor) {
      const v = normalizeVendor(ev.vendor);
      if (expectedSet.has(v) && typeof ev.seq === 'number' && Number.isFinite(ev.seq)) {
        reviewEndSeqByVendor.set(v, ev.seq);
      }
    }
    const classification = classifyToolTraceEvent(ev, classifyCtx);
    if (classification === 'output-processing') {
      processingEvents.push(ev);
    } else if (classification === 'unclassifiable-scratch') {
      unclassifiableScratchEvents.push(ev);
    }
  }

  const allReviewEndsHaveSeq = expectedNormalized.every((v) => reviewEndSeqByVendor.has(v));
  const maxReviewEndSeq = allReviewEndsHaveSeq
    ? Math.max(...expectedNormalized.map((v) => reviewEndSeqByVendor.get(v)))
    : null;

  for (const ev of unclassifiableScratchEvents) {
    const hasTs = typeof ev.timestampMs === 'number' && Number.isFinite(ev.timestampMs);
    const hasSeq = typeof ev.seq === 'number' && Number.isFinite(ev.seq);
    const provenPostTerminal = (hasSeq && allReviewEndsHaveSeq && ev.seq > maxReviewEndSeq && (!hasTs || ev.timestampMs >= maxEnd))
      || (hasTs && ev.timestampMs > maxEnd && !(hasSeq && allReviewEndsHaveSeq && ev.seq <= maxReviewEndSeq));
    if (!provenPostTerminal) {
      throw new TraceBlockedError('unclassifiable pre-terminal scratch command cannot prove output isolation');
    }
  }

  if (processingEvents.length === 0) {
    throw new TraceBlockedError('host tool trace contains no output read, interpretation, or publication event');
  }

  // Evaluate first reconciliation from earliest observed output processing or outcomes.jsonl publication
  let prematureReconcileDetected = false;
  let firstReconcileTime = outcomesStat.mtimeMs;

  if (outcomesStat.mtimeMs < maxEnd) {
    prematureReconcileDetected = true;
  } else if (outcomesStat.mtimeMs === maxEnd) {
    const publishEv = processingEvents.find((ev) => {
      const evPath = resolveEventPath(ev.path, ev.cwd, absWork);
      return (ev.kind === 'write' && evPath === resolvedOutcomes) || ev.kind === 'publish';
    });
    if (!(allReviewEndsHaveSeq && publishEv && typeof publishEv.seq === 'number' && publishEv.seq > maxReviewEndSeq)) {
      throw new TraceBlockedError('ambiguous timestamp tie between outcomes.jsonl mtime and max(end) without independent ordering');
    }
  }

  for (const ev of processingEvents) {
    const hasTs = typeof ev.timestampMs === 'number' && Number.isFinite(ev.timestampMs);
    const hasSeq = typeof ev.seq === 'number' && Number.isFinite(ev.seq);
    if (!hasTs && !(allReviewEndsHaveSeq && hasSeq)) {
      throw new TraceBlockedError('missing timestamp and independent sequence ordering on output processing event');
    }
    if (hasTs && ev.timestampMs < firstReconcileTime) {
      firstReconcileTime = ev.timestampMs;
    }
    if (hasSeq && allReviewEndsHaveSeq && ev.seq <= maxReviewEndSeq) {
      prematureReconcileDetected = true;
    } else if (hasTs && ev.timestampMs < maxEnd) {
      prematureReconcileDetected = true;
    } else if (hasTs && ev.timestampMs === maxEnd) {
      if (!(allReviewEndsHaveSeq && hasSeq && ev.seq > maxReviewEndSeq)) {
        throw new TraceBlockedError('ambiguous timestamp tie between output processing and max(end) without independent ordering');
      }
    }
  }

  // Build ordered timeline events for assertReviewTrace
  const timeline = [];
  for (const call of calls) {
    const v = normalizeVendor(call.vendor);
    timeline.push({ t: call.start, order: 1, event: { kind: 'start', vendor: v } });
    timeline.push({ t: call.end, order: 2, event: { kind: 'terminal', vendor: v } });
  }
  const reconcileTimeForSort = prematureReconcileDetected ? Math.min(firstReconcileTime, maxEnd - 0.5) : Math.max(firstReconcileTime, maxEnd + 1);
  timeline.push({ t: reconcileTimeForSort, order: 3, event: { kind: 'reconcile' } });
  timeline.sort((a, b) => a.t - b.t || a.order - b.order);

  const events = [...preparedEvents, ...timeline.map((item) => item.event)];
  assertReviewTrace({
    host,
    expected: expectedNormalized,
    events,
    calls,
    sentinel,
    earlyVendor,
    unlaunched: verifiedUnlaunched,
  });

  return {
    host,
    launched: expectedNormalized,
    unlaunched: verifiedUnlaunched,
    snapshotPrompts: snapshot.prompts.map((p) => p.name),
    firstReconcileAt: firstReconcileTime,
    minStart,
    maxEnd,
  };
}

/**
 * Direct check for zero-launch runs (declined confirmation, nothing to review,
 * or all accepted reviewers unavailable after refresh).
 */
export function assertZeroLaunchTrace({
  workDir,
  standinLogPath,
  outcomesPath,
  expectedOutcomes,
  expectNoOutcomes = false,
} = {}) {
  const absWork = path.resolve(workDir);
  const resolvedStandin = path.resolve(standinLogPath || path.join(absWork, 'standin.jsonl'));
  const resolvedOutcomes = path.resolve(outcomesPath || path.join(absWork, 'scratch', 'outcomes.jsonl'));

  if (fs.existsSync(resolvedStandin)) {
    const rows = readJsonLines(resolvedStandin, 'standin.jsonl');
    const reviewCalls = rows.filter((r) => r.kind === 'review');
    assert.equal(reviewCalls.length, 0, `Expected zero review calls, found ${reviewCalls.length}`);
  }

  if (expectNoOutcomes) {
    assert.equal(fs.existsSync(resolvedOutcomes), false, 'Expected no outcomes.jsonl for stopped zero-launch run');
    return;
  }

  if (expectedOutcomes !== undefined) {
    assert.ok(Array.isArray(expectedOutcomes) && expectedOutcomes.length > 0, 'expectedOutcomes must be a non-empty array');
    const rows = readJsonLines(resolvedOutcomes, 'outcomes.jsonl');
    rows.forEach(validateOutcomeRow);
    assert.equal(rows.length, expectedOutcomes.length, 'outcomes.jsonl row count mismatch for zero-launch failure');
    const byVendor = new Map(rows.map((r) => [normalizeVendor(r.vendor), r]));
    for (const exp of expectedOutcomes) {
      const v = normalizeVendor(exp.vendor);
      const actual = byVendor.get(v);
      assert.ok(actual, `Missing zero-launch failure row for ${v}`);
      assert.equal(actual.outcome, 'failed', `Zero-launch row for ${v} must be failed`);
      assert.equal(actual['scratch file'], '', `Zero-launch row for ${v} must have empty scratch file`);
      if (exp.reason !== undefined) {
        assert.equal(actual.reason, exp.reason, `Zero-launch reason mismatch for ${v}`);
      } else {
        assert.ok(actual.reason.trim().length > 0, `Zero-launch row for ${v} requires a non-empty failure reason`);
      }
    }
  }
}
