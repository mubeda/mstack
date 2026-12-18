#!/usr/bin/env node
// Local read-only Git checkout diagnostic for mstack-build.
// Node.js built-ins only; inert on import.
// Usage: node <skill-folder>/scripts/workspace-check.mjs < request.json
import { spawn } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { devNull } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const SMALL_MAX_OUTPUT_BYTES = 64 * 1024;
const CHECK_ATTR_BATCH_MAX_BYTES = 512 * 1024;
const CHECK_ATTR_BATCH_MAX_PATHS = 4096;
const MAX_STDERR_BYTES = 1024 * 1024;
const MAX_ALTERNATES_BYTES = 64 * 1024;
const MAX_ALTERNATES_DEPTH = 5;
const MAX_STDIN_BYTES = 16 * 1024;

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
const UTF8_STDIN = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const REQUIRED_KEYS = ['planDir', 'repository', 'branch'];
const ALLOWED_KEYS = new Set(['planDir', 'repository', 'branch', 'head', 'origin']);

const INVALID_RESULT = Object.freeze({
  status: 'invalid',
  reason: 'invalid_input',
  next: 'provide_valid_input',
  counts: null,
});

const UNAVAILABLE_RESULT = Object.freeze({
  status: 'unavailable',
  reason: 'unavailable_git_state',
  next: 'open_valid_checkout',
  counts: null,
});

const STRIPPED_ENV_KEYS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_SUPER_PREFIX',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_SHALLOW_FILE',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_ATTR_NOSYSTEM',
  'GIT_EXTERNAL_DIFF',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
]);

const SAFE_GIT_PREFIX = [
  '--no-pager',
  '--no-optional-locks',
  '-c', `core.hooksPath=${devNull}`,
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'core.splitIndex=false',
  '-c', 'core.preloadIndex=false',
  '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false',
  '-c', 'protocol.allow=never',
  '-c', 'submodule.recurse=false',
  '-c', 'status.submoduleSummary=false',
  '-c', 'diff.ignoreSubmodules=all',
  '-c', 'trace2.normalTarget=false',
  '-c', 'trace2.perfTarget=false',
  '-c', 'trace2.eventTarget=false',
];

function stripSingleEol(text) {
  if (text.endsWith('\r\n')) return text.slice(0, -2);
  if (text.endsWith('\n')) return text.slice(0, -1);
  return text;
}

function decodeUtf8Strict(buf) {
  try {
    return UTF8_FATAL.decode(buf);
  } catch {
    return null;
  }
}

function realDir(pathStr) {
  if (typeof pathStr !== 'string' || pathStr.length === 0 || pathStr.includes('\0')) {
    return null;
  }
  try {
    const resolved = realpathSync(pathStr);
    if (!statSync(resolved).isDirectory()) return null;
    return resolved;
  } catch {
    return null;
  }
}

function buildSafeGitEnv(baseEnv = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (STRIPPED_ENV_KEYS.has(upper)) continue;
    if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(upper)) continue;
    if (/^GIT_TRACE/i.test(upper)) continue;
    if (/^GIT_REDIRECT_/i.test(upper)) continue;
    out[k] = v;
  }
  out.GIT_OPTIONAL_LOCKS = '0';
  out.GIT_NO_LAZY_FETCH = '1';
  out.GIT_TERMINAL_PROMPT = '0';
  out.GIT_TRACE = '0';
  out.GIT_TRACE2 = '0';
  out.GIT_TRACE2_EVENT = '0';
  out.GIT_TRACE2_PERF = '0';
  return out;
}

function runGit(cwd, args, {
  gitBin = 'git',
  env,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  stdinBuf = null,
} = {}) {
  return new Promise((resolveRun) => {
    let child;
    try {
      child = spawn(gitBin, [...SAFE_GIT_PREFIX, ...args], {
        cwd,
        env,
        stdio: [stdinBuf !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (err) {
      resolveRun({
        ok: false,
        code: err?.code === 'ENOENT' ? 'git_missing' : 'git_failed',
      });
      return;
    }

    const outChunks = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(result);
    };

    const killAndFail = (code) => {
      if (settled) return;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish({ ok: false, code });
    };

    const timer = setTimeout(() => {
      killAndFail('git_timeout');
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (settled) return;
      outLen += chunk.length;
      if (outLen > maxOutputBytes) {
        killAndFail('git_output_oversized');
        return;
      }
      outChunks.push(chunk);
    });

    child.stderr.on('data', (chunk) => {
      if (settled) return;
      errLen += chunk.length;
      if (errLen > MAX_STDERR_BYTES) {
        killAndFail('git_output_oversized');
      }
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        code: err?.code === 'ENOENT' ? 'git_missing' : 'git_failed',
      });
    });

    child.on('close', (status, signal) => {
      if (settled) return;
      if (signal !== null) {
        finish({ ok: false, code: 'git_failed' });
        return;
      }
      finish({
        ok: true,
        status,
        stdout: Buffer.concat(outChunks, outLen),
      });
    });

    if (stdinBuf !== null && child.stdin) {
      child.stdin.on('error', () => { /* child may close early */ });
      child.stdin.end(stdinBuf);
    }
  });
}

function splitNulBuffers(buf) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x00) {
      parts.push(buf.subarray(start, i));
      start = i + 1;
    }
  }
  return { parts, trailingBytes: buf.length - start };
}

function checkObjectsDirLocal(objectsDir, visited, depth) {
  if (depth > MAX_ALTERNATES_DEPTH) return false;
  const realObj = realDir(objectsDir);
  if (!realObj) return false;
  if (visited.has(realObj)) return true;
  visited.add(realObj);

  const infoDir = join(realObj, 'info');
  if (existsSync(join(infoDir, 'http-alternates'))) return false;

  const packDir = join(realObj, 'pack');
  if (existsSync(packDir)) {
    let entries;
    try {
      entries = readdirSync(packDir);
    } catch {
      return false;
    }
    for (const name of entries) {
      if (name.endsWith('.promisor')) return false;
    }
  }

  const alternatesFile = join(infoDir, 'alternates');
  if (existsSync(alternatesFile)) {
    let raw;
    try {
      const st = statSync(alternatesFile);
      if (!st.isFile() || st.size > MAX_ALTERNATES_BYTES) return false;
      raw = readFileSync(alternatesFile);
    } catch {
      return false;
    }
    const text = decodeUtf8Strict(raw);
    if (text === null) return false;
    for (const line of text.split(/\r?\n/)) {
      if (line.length === 0 || line.startsWith('#')) continue;
      const altPath = isAbsolute(line) ? line : resolve(realObj, line);
      if (!checkObjectsDirLocal(altPath, visited, depth + 1)) return false;
    }
  }

  return true;
}

function verifyLocalObjectStores(gitDir, gitCommonDir) {
  const visited = new Set();
  const dirsToCheck = new Set([join(gitCommonDir, 'objects')]);
  const worktreeObjects = join(gitDir, 'objects');
  if (existsSync(worktreeObjects)) dirsToCheck.add(worktreeObjects);
  for (const objDir of dirsToCheck) {
    if (!checkObjectsDirLocal(objDir, visited, 0)) return false;
  }
  return true;
}

function isConfigFalse(value) {
  if (value === null) return false;
  const lower = value.toLowerCase();
  return lower === 'false' || lower === '0' || lower === 'no' || lower === 'off' || lower === '';
}

function parseConfigOutput(buf) {
  if (buf.length === 0) {
    return {
      ok: true,
      hasPartialClone: false,
      activeFilterDrivers: new Set(),
      origin: null,
      originAmbiguous: false,
    };
  }
  const { parts, trailingBytes } = splitNulBuffers(buf);
  if (trailingBytes !== 0 || parts.length % 2 !== 0) {
    return { ok: false, code: 'git_output_invalid' };
  }

  let partialCloneVal = null;
  const promisorByRemote = new Map();
  const filterByRemote = new Map();
  const filterCleanByDriver = new Map();
  const filterProcessByDriver = new Map();
  const localOrigins = [];

  for (let i = 0; i < parts.length; i += 2) {
    const scope = decodeUtf8Strict(parts[i]);
    const entry = decodeUtf8Strict(parts[i + 1]);
    if (scope === null || entry === null || scope.length === 0 || entry.length === 0) {
      return { ok: false, code: 'git_output_invalid' };
    }
    if (scope === 'command') continue;

    const nl = entry.indexOf('\n');
    const key = nl === -1 ? entry : entry.slice(0, nl);
    const val = nl === -1 ? null : entry.slice(nl + 1);
    if (key.length === 0) return { ok: false, code: 'git_output_invalid' };

    if (key === 'extensions.partialclone') {
      partialCloneVal = val === null ? 'true' : val;
    } else if (key.startsWith('remote.') && key.endsWith('.promisor')) {
      const name = key.slice('remote.'.length, -'.promisor'.length);
      if (name.length > 0) promisorByRemote.set(name, val);
    } else if (key.startsWith('remote.') && key.endsWith('.partialclonefilter')) {
      const name = key.slice('remote.'.length, -'.partialclonefilter'.length);
      if (name.length > 0) filterByRemote.set(name, val === null ? 'true' : val);
    } else if (key.startsWith('filter.') && key.endsWith('.clean')) {
      const driver = key.slice('filter.'.length, -'.clean'.length);
      if (driver.length > 0) filterCleanByDriver.set(driver, val);
    } else if (key.startsWith('filter.') && key.endsWith('.process')) {
      const driver = key.slice('filter.'.length, -'.process'.length);
      if (driver.length > 0) filterProcessByDriver.set(driver, val);
    } else if (key === 'remote.origin.url' && (scope === 'local' || scope === 'worktree')) {
      if (val !== null) localOrigins.push(val);
    }
  }

  let hasPartialClone = false;
  if (partialCloneVal !== null && partialCloneVal.length > 0) hasPartialClone = true;
  for (const val of promisorByRemote.values()) {
    if (!isConfigFalse(val)) hasPartialClone = true;
  }
  for (const val of filterByRemote.values()) {
    if (val !== null && val.length > 0) hasPartialClone = true;
  }

  const activeFilterDrivers = new Set();
  for (const [driver, val] of filterCleanByDriver) {
    if (val === null || val.length > 0) activeFilterDrivers.add(driver);
  }
  for (const [driver, val] of filterProcessByDriver) {
    if (val === null || val.length > 0) activeFilterDrivers.add(driver);
  }

  let origin = null;
  let originAmbiguous = false;
  if (localOrigins.length === 1) {
    origin = localOrigins[0];
  } else if (localOrigins.length > 1) {
    const unique = new Set(localOrigins);
    if (unique.size === 1) {
      origin = localOrigins[0];
    } else {
      originAmbiguous = true;
    }
  }

  return {
    ok: true,
    hasPartialClone,
    activeFilterDrivers,
    origin,
    originAmbiguous,
  };
}

async function runCheckAttrBatch(root, batch, activeFilterDrivers, gitOpts) {
  const nul = Buffer.from([0x00]);
  const stdinChunks = [];
  for (const p of batch) {
    stdinChunks.push(p, nul);
  }
  const stdinBuf = Buffer.concat(stdinChunks);

  const attrRes = await runGit(root, ['check-attr', '--stdin', '-z', 'filter'], {
    ...gitOpts,
    stdinBuf,
  });
  if (!attrRes.ok) return attrRes;
  if (attrRes.status !== 0) return { ok: false, code: 'git_failed' };

  const attrSplit = splitNulBuffers(attrRes.stdout);
  if (attrSplit.trailingBytes !== 0 || attrSplit.parts.length !== batch.length * 3) {
    return { ok: false, code: 'git_output_invalid' };
  }

  for (let i = 0; i < batch.length; i += 1) {
    const retPath = attrSplit.parts[i * 3];
    const retAttr = decodeUtf8Strict(attrSplit.parts[i * 3 + 1]);
    const retVal = decodeUtf8Strict(attrSplit.parts[i * 3 + 2]);
    if (!retPath.equals(batch[i]) || retAttr !== 'filter' || retVal === null || retVal.length === 0) {
      return { ok: false, code: 'git_output_invalid' };
    }
    if (activeFilterDrivers.has(retVal)) {
      return { ok: false, code: 'unsafe_filter' };
    }
  }

  return { ok: true };
}

async function verifyNoActiveFilters(root, activeFilterDrivers, gitOpts) {
  if (activeFilterDrivers.size === 0) return { ok: true };

  const lsRes = await runGit(root, ['ls-files', '-z'], gitOpts);
  if (!lsRes.ok) return lsRes;
  if (lsRes.status !== 0) return { ok: false, code: 'git_failed' };
  if (lsRes.stdout.length === 0) return { ok: true };

  const { parts, trailingBytes } = splitNulBuffers(lsRes.stdout);
  if (trailingBytes !== 0) return { ok: false, code: 'git_output_invalid' };

  const uniquePaths = [];
  const seen = new Set();
  for (const p of parts) {
    if (p.length === 0) return { ok: false, code: 'git_output_invalid' };
    const key = p.toString('hex');
    if (!seen.has(key)) {
      seen.add(key);
      uniquePaths.push(p);
    }
  }
  if (uniquePaths.length === 0) return { ok: true };

  const perCmdMaxBytes = gitOpts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxBatchBytes = Math.min(
    CHECK_ATTR_BATCH_MAX_BYTES,
    Math.max(1, Math.floor(perCmdMaxBytes / 8)),
  );
  const maxBatchPaths = Math.min(
    CHECK_ATTR_BATCH_MAX_PATHS,
    Math.max(1, Math.floor(perCmdMaxBytes / 1024)),
  );

  let batch = [];
  let batchBytes = 0;
  for (const p of uniquePaths) {
    const entryBytes = p.length + 1;
    if (batch.length > 0 && (batchBytes + entryBytes > maxBatchBytes || batch.length >= maxBatchPaths)) {
      const batchRes = await runCheckAttrBatch(root, batch, activeFilterDrivers, gitOpts);
      if (!batchRes.ok) return batchRes;
      batch = [];
      batchBytes = 0;
    }
    batch.push(p);
    batchBytes += entryBytes;
  }
  if (batch.length > 0) {
    const batchRes = await runCheckAttrBatch(root, batch, activeFilterDrivers, gitOpts);
    if (!batchRes.ok) return batchRes;
  }

  return { ok: true };
}

const VALID_TRACKED_STATUS = new Set([' ', 'M', 'T', 'A', 'D', 'R', 'C', 'U']);
const DIFF_INDEX_HEADER_RE = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) ([ACDMRTUX])([0-9]{0,3})$/;

function parsePorcelainStatusZ(buf) {
  const trackedPathKeys = new Set();
  if (buf.length === 0) {
    return { ok: true, tracked: 0, untracked: 0, trackedPathKeys };
  }
  const { parts, trailingBytes } = splitNulBuffers(buf);
  if (trailingBytes !== 0) {
    return { ok: false, code: 'git_output_invalid' };
  }

  let tracked = 0;
  let untracked = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (entry.length < 4 || entry[2] !== 0x20) {
      return { ok: false, code: 'git_output_invalid' };
    }
    const x = String.fromCharCode(entry[0]);
    const y = String.fromCharCode(entry[1]);

    if (x === '?' && y === '?') {
      untracked += 1;
      continue;
    }
    if (!VALID_TRACKED_STATUS.has(x) || !VALID_TRACKED_STATUS.has(y)) {
      return { ok: false, code: 'git_output_invalid' };
    }
    if (x === ' ' && y === ' ') {
      return { ok: false, code: 'git_output_invalid' };
    }
    trackedPathKeys.add(entry.subarray(3).toString('hex'));
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      if (i + 1 >= parts.length || parts[i + 1].length === 0) {
        return { ok: false, code: 'git_output_invalid' };
      }
      if (x === 'R' || y === 'R') {
        trackedPathKeys.add(parts[i + 1].toString('hex'));
      }
      i += 1;
    }
    tracked += 1;
  }

  return { ok: true, tracked, untracked, trackedPathKeys };
}

function parseStagedGitlinksRawZ(buf, trackedPathKeys) {
  if (buf.length === 0) {
    return { ok: true, extraTracked: 0 };
  }
  const { parts, trailingBytes } = splitNulBuffers(buf);
  if (trailingBytes !== 0) {
    return { ok: false, code: 'git_output_invalid' };
  }

  let extraTracked = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const header = decodeUtf8Strict(parts[i]);
    if (header === null) return { ok: false, code: 'git_output_invalid' };
    const match = DIFF_INDEX_HEADER_RE.exec(header);
    if (!match) return { ok: false, code: 'git_output_invalid' };

    const [, oldMode, newMode, oldSha, newSha, statusCode, score] = match;
    if (oldSha.length !== newSha.length || statusCode === 'X') {
      return { ok: false, code: 'git_output_invalid' };
    }

    const isGitlink = oldMode === '160000' || newMode === '160000';
    if (statusCode === 'R' || statusCode === 'C') {
      const pct = score.length > 0 ? Number(score) : Number.NaN;
      if (!Number.isInteger(pct) || pct > 100 || i + 2 >= parts.length || parts[i + 1].length === 0 || parts[i + 2].length === 0) {
        return { ok: false, code: 'git_output_invalid' };
      }
      const srcKey = parts[i + 1].toString('hex');
      const dstKey = parts[i + 2].toString('hex');
      i += 2;
      if (isGitlink) {
        if (statusCode === 'R') {
          if (!trackedPathKeys.has(srcKey) && !trackedPathKeys.has(dstKey)) {
            trackedPathKeys.add(srcKey);
            trackedPathKeys.add(dstKey);
            extraTracked += 1;
          }
        } else if (!trackedPathKeys.has(dstKey)) {
          trackedPathKeys.add(dstKey);
          extraTracked += 1;
        }
      }
      continue;
    }

    if (score.length !== 0 || i + 1 >= parts.length || parts[i + 1].length === 0) {
      return { ok: false, code: 'git_output_invalid' };
    }
    const pathKey = parts[i + 1].toString('hex');
    i += 1;
    if (isGitlink && !trackedPathKeys.has(pathKey)) {
      trackedPathKeys.add(pathKey);
      extraTracked += 1;
    }
  }

  return { ok: true, extraTracked };
}

function parseWorktreeListZ(buf, expectedRoot, expectedBranch, expectedHead) {
  if (buf.length < 2 || buf[buf.length - 1] !== 0x00 || buf[buf.length - 2] !== 0x00) {
    return { ok: false, code: 'git_output_invalid' };
  }
  const { parts, trailingBytes } = splitNulBuffers(buf);
  if (trailingBytes !== 0) {
    return { ok: false, code: 'git_output_invalid' };
  }

  let worktrees = 0;
  let currentMatches = 0;
  const worktreeBranches = [];
  let stanza = [];

  const flushStanza = () => {
    if (stanza.length === 0) return false;
    const first = stanza[0];
    if (!first.startsWith('worktree ')) return false;
    const wtPath = first.slice('worktree '.length);
    if (wtPath.length === 0) return false;

    let stanzaHead = null;
    let isBare = false;
    let isDetached = false;
    let isPrunable = false;
    let branch = null;

    for (let j = 1; j < stanza.length; j += 1) {
      const line = stanza[j];
      if (line.startsWith('HEAD ')) {
        if (stanzaHead !== null) return false;
        const sha = line.slice('HEAD '.length);
        if (!SHA_RE.test(sha)) return false;
        stanzaHead = sha;
      } else if (line.startsWith('branch ')) {
        if (branch !== null || isDetached) return false;
        const ref = line.slice('branch '.length);
        if (!ref.startsWith('refs/heads/') || ref.length <= 'refs/heads/'.length) return false;
        branch = ref.slice('refs/heads/'.length);
      } else if (line === 'bare') {
        isBare = true;
      } else if (line === 'detached') {
        if (branch !== null) return false;
        isDetached = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        // valid locked worktree marker
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        isPrunable = true;
      } else {
        return false;
      }
    }

    if (isBare && (branch !== null || isDetached)) return false;
    if (!isBare && stanzaHead === null) return false;

    if (!isBare) {
      worktrees += 1;
      const canonicalRoot = realDir(wtPath);
      if (canonicalRoot === expectedRoot) {
        currentMatches += 1;
        if (currentMatches > 1 || isDetached || stanzaHead !== expectedHead || branch !== expectedBranch) {
          return false;
        }
      }
      if (branch !== null) {
        worktreeBranches.push({
          branch,
          canonicalRoot,
          prunable: isPrunable || canonicalRoot === null,
        });
      }
    }

    stanza = [];
    return true;
  };

  for (const partBuf of parts) {
    if (partBuf.length === 0) {
      if (!flushStanza()) return { ok: false, code: 'git_output_invalid' };
      continue;
    }
    const text = decodeUtf8Strict(partBuf);
    if (text === null) return { ok: false, code: 'git_output_invalid' };
    stanza.push(text);
  }

  if (stanza.length !== 0 || worktrees < 1 || currentMatches !== 1) {
    return { ok: false, code: 'git_output_invalid' };
  }

  return { ok: true, worktrees, worktreeBranches };
}

export async function inspectWorkspace(cwd, options = {}) {
  const cwdReal = realDir(cwd);
  if (!cwdReal) return { ok: false, code: 'invalid_cwd' };

  const gitBin = options.gitBin ?? 'git';
  const env = buildSafeGitEnv(options.env ?? process.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const smallOpts = {
    gitBin,
    env,
    timeoutMs,
    maxOutputBytes: Math.min(SMALL_MAX_OUTPUT_BYTES, maxOutputBytes),
  };
  const largeOpts = {
    gitBin,
    env,
    timeoutMs,
    maxOutputBytes,
  };

  // 1. Repository root and git directories (no object reads)
  const insideRes = await runGit(cwdReal, ['rev-parse', '--is-inside-work-tree'], smallOpts);
  if (!insideRes.ok) return insideRes;
  if (insideRes.status !== 0) return { ok: false, code: 'not_a_repository' };
  const insideText = decodeUtf8Strict(insideRes.stdout);
  if (insideText === null || stripSingleEol(insideText) !== 'true') {
    return { ok: false, code: 'not_a_repository' };
  }

  const topRes = await runGit(cwdReal, ['rev-parse', '--show-toplevel'], smallOpts);
  if (!topRes.ok) return topRes;
  if (topRes.status !== 0) return { ok: false, code: 'git_failed' };
  const topText = decodeUtf8Strict(topRes.stdout);
  if (topText === null) return { ok: false, code: 'git_output_invalid' };
  const rawTop = stripSingleEol(topText);
  const root = realDir(rawTop);
  if (!root) return { ok: false, code: 'git_output_invalid' };

  const gitDirRes = await runGit(cwdReal, ['rev-parse', '--absolute-git-dir'], smallOpts);
  if (!gitDirRes.ok) return gitDirRes;
  if (gitDirRes.status !== 0) return { ok: false, code: 'git_failed' };
  const gitDirText = decodeUtf8Strict(gitDirRes.stdout);
  if (gitDirText === null) return { ok: false, code: 'git_output_invalid' };
  const gitDir = realDir(stripSingleEol(gitDirText));
  if (!gitDir) return { ok: false, code: 'git_output_invalid' };

  const commonDirRes = await runGit(cwdReal, ['rev-parse', '--git-common-dir'], smallOpts);
  if (!commonDirRes.ok) return commonDirRes;
  if (commonDirRes.status !== 0) return { ok: false, code: 'git_failed' };
  const commonDirText = decodeUtf8Strict(commonDirRes.stdout);
  if (commonDirText === null) return { ok: false, code: 'git_output_invalid' };
  const rawCommonDir = stripSingleEol(commonDirText);
  if (rawCommonDir.length === 0) return { ok: false, code: 'git_output_invalid' };
  const gitCommonDir = realDir(isAbsolute(rawCommonDir) ? rawCommonDir : resolve(cwdReal, rawCommonDir));
  if (!gitCommonDir) return { ok: false, code: 'git_output_invalid' };

  // 2. Before any object read: reject partial clones / promisor configuration
  if (!verifyLocalObjectStores(gitDir, gitCommonDir)) {
    return { ok: false, code: 'unsafe_repository' };
  }

  const cfgRes = await runGit(root, ['config', '--list', '--show-scope', '--null'], largeOpts);
  if (!cfgRes.ok) return cfgRes;
  if (cfgRes.status !== 0) return { ok: false, code: 'git_failed' };
  const cfg = parseConfigOutput(cfgRes.stdout);
  if (!cfg.ok) return cfg;
  if (cfg.hasPartialClone) return { ok: false, code: 'unsafe_repository' };

  // 3. Before status: verify no configured clean/process filter can run on tracked paths
  const filterCheck = await verifyNoActiveFilters(root, cfg.activeFilterDrivers, largeOpts);
  if (!filterCheck.ok) return filterCheck;

  // 4. Branch and HEAD
  const symRes = await runGit(root, ['symbolic-ref', '--quiet', 'HEAD'], smallOpts);
  if (!symRes.ok) return symRes;
  if (symRes.status === 1) return { ok: false, code: 'detached_head' };
  if (symRes.status !== 0) return { ok: false, code: 'git_failed' };
  const symText = decodeUtf8Strict(symRes.stdout);
  if (symText === null) return { ok: false, code: 'git_output_invalid' };
  const fullRef = stripSingleEol(symText);
  if (!fullRef.startsWith('refs/heads/') || fullRef.length <= 'refs/heads/'.length) {
    return { ok: false, code: 'git_output_invalid' };
  }
  const branch = fullRef.slice('refs/heads/'.length);

  const headRes = await runGit(root, ['rev-parse', '--quiet', '--verify', 'HEAD^{commit}'], smallOpts);
  if (!headRes.ok) return headRes;
  if (headRes.status !== 0) return { ok: false, code: 'unborn_head' };
  const headText = decodeUtf8Strict(headRes.stdout);
  if (headText === null) return { ok: false, code: 'git_output_invalid' };
  const head = stripSingleEol(headText);
  if (!SHA_RE.test(head)) return { ok: false, code: 'git_output_invalid' };

  // 5. Status counts (tracked and untracked)
  const statusRes = await runGit(
    root,
    [
      '-c', 'diff.renames=true',
      '-c', 'status.renames=true',
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignored=no',
      '--ignore-submodules=all',
      '--renames',
    ],
    largeOpts,
  );
  if (!statusRes.ok) return statusRes;
  if (statusRes.status !== 0) return { ok: false, code: 'git_failed' };
  const statusCounts = parsePorcelainStatusZ(statusRes.stdout);
  if (!statusCounts.ok) return statusCounts;

  // Include staged gitlink changes without traversing submodules.
  const gitlinkRes = await runGit(
    root,
    [
      '-c', 'diff.renames=true',
      '-c', 'diff.external=',
      'diff-index',
      '--cached',
      '--raw',
      '-z',
      '-M',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=none',
      'HEAD',
      '--',
    ],
    largeOpts,
  );
  if (!gitlinkRes.ok) return gitlinkRes;
  if (gitlinkRes.status !== 0) return { ok: false, code: 'git_failed' };
  const stagedGitlinks = parseStagedGitlinksRawZ(gitlinkRes.stdout, statusCounts.trackedPathKeys);
  if (!stagedGitlinks.ok) return stagedGitlinks;

  // 6. Stash count without reading messages
  const stashRefRes = await runGit(
    root,
    ['for-each-ref', '--format=%(refname)', 'refs/stash'],
    smallOpts,
  );
  if (!stashRefRes.ok) return stashRefRes;
  if (stashRefRes.status !== 0) return { ok: false, code: 'git_failed' };
  const stashRefText = decodeUtf8Strict(stashRefRes.stdout);
  if (stashRefText === null) return { ok: false, code: 'git_output_invalid' };
  const stashRefLine = stripSingleEol(stashRefText);
  let stashes = 0;
  if (stashRefLine === 'refs/stash') {
    const stashCountRes = await runGit(
      root,
      ['rev-list', '--walk-reflogs', '--count', 'refs/stash'],
      smallOpts,
    );
    if (!stashCountRes.ok) return stashCountRes;
    if (stashCountRes.status !== 0) return { ok: false, code: 'git_failed' };
    const countText = decodeUtf8Strict(stashCountRes.stdout);
    if (countText === null) return { ok: false, code: 'git_output_invalid' };
    const countStr = stripSingleEol(countText);
    if (!/^\d+$/.test(countStr)) return { ok: false, code: 'git_output_invalid' };
    const parsedCount = Number(countStr);
    if (!Number.isSafeInteger(parsedCount)) return { ok: false, code: 'git_output_invalid' };
    stashes = parsedCount;
  } else if (stashRefLine.length !== 0) {
    return { ok: false, code: 'git_output_invalid' };
  }

  // 7. Worktree count and branch occupancy
  const wtRes = await runGit(root, ['worktree', 'list', '--porcelain', '-z'], largeOpts);
  if (!wtRes.ok) return wtRes;
  if (wtRes.status !== 0) return { ok: false, code: 'git_failed' };
  const wtInfo = parseWorktreeListZ(wtRes.stdout, root, branch, head);
  if (!wtInfo.ok) return wtInfo;

  return {
    ok: true,
    root,
    branch,
    head,
    origin: cfg.origin,
    originAmbiguous: cfg.originAmbiguous,
    counts: {
      tracked: statusCounts.tracked + stagedGitlinks.extraTracked,
      untracked: statusCounts.untracked,
      stashes,
      worktrees: wtInfo.worktrees,
    },
    worktreeBranches: wtInfo.worktreeBranches,
  };
}

// Strict RFC 8259 parser for a single flat JSON object of string values.
// Rejects duplicate keys (including Unicode-escaped duplicates), lone surrogates,
// non-string values, unknown keys, and trailing tokens.
function parseStrictRequestJson(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_STDIN_BYTES) {
    return null;
  }
  const len = text.length;
  let pos = 0;

  const skipWs = () => {
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const parseHex4 = () => {
    if (pos + 4 > len) return -1;
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = text.charCodeAt(pos + i);
      let d;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else return -1;
      code = (code << 4) | d;
    }
    pos += 4;
    return code;
  };

  const parseString = () => {
    if (pos >= len || text.charCodeAt(pos) !== 0x22) return null;
    pos += 1;
    let out = '';
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return out;
      }
      if (c < 0x20) return null;
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) return null;
        const esc = text.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22: out += '"'; break;
          case 0x5c: out += '\\'; break;
          case 0x2f: out += '/'; break;
          case 0x62: out += '\b'; break;
          case 0x66: out += '\f'; break;
          case 0x6e: out += '\n'; break;
          case 0x72: out += '\r'; break;
          case 0x74: out += '\t'; break;
          case 0x75: {
            const unit = parseHex4();
            if (unit < 0) return null;
            if (unit >= 0xd800 && unit <= 0xdbff) {
              if (pos + 2 > len || text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75) {
                return null;
              }
              pos += 2;
              const low = parseHex4();
              if (low < 0xdc00 || low > 0xdfff) return null;
              out += String.fromCharCode(unit, low);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              return null;
            } else {
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            return null;
        }
      } else {
        out += text[pos];
        pos += 1;
      }
    }
    return null;
  };

  skipWs();
  if (pos >= len || text.charCodeAt(pos) !== 0x7b) return null;
  pos += 1;
  skipWs();

  const obj = Object.create(null);
  const seenKeys = new Set();

  if (pos < len && text.charCodeAt(pos) === 0x7d) {
    pos += 1;
    skipWs();
    return pos === len ? obj : null;
  }

  for (;;) {
    skipWs();
    const key = parseString();
    if (key === null || seenKeys.has(key) || !ALLOWED_KEYS.has(key)) return null;
    seenKeys.add(key);

    skipWs();
    if (pos >= len || text.charCodeAt(pos) !== 0x3a) return null;
    pos += 1;

    skipWs();
    const val = parseString();
    if (val === null) return null;
    obj[key] = val;

    skipWs();
    if (pos >= len) return null;
    const sep = text.charCodeAt(pos);
    if (sep === 0x2c) {
      pos += 1;
      continue;
    }
    if (sep === 0x7d) {
      pos += 1;
      break;
    }
    return null;
  }

  skipWs();
  return pos === len ? obj : null;
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function isValidShortBranchName(name) {
  if (typeof name !== 'string' || name.length === 0 || name !== name.trim()) return false;
  if (name === 'HEAD' || name === '@') return false;
  if (name.startsWith('refs/') || name.startsWith('-')) return false;
  if (name.startsWith('/') || name.endsWith('/') || name.startsWith('.') || name.endsWith('.')) return false;
  if (name.includes('//') || name.includes('..') || name.includes('@{')) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return false;
  for (const part of name.split('/')) {
    if (part.length === 0 || part.startsWith('.') || part.endsWith('.lock')) return false;
  }
  return true;
}

function hasOriginCredentialsOrDisallowedUriParts(origin) {
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(origin);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const rest = origin.slice(schemeMatch[0].length);
    if (rest.includes('?') || rest.includes('#')) return true;
    const slashIdx = rest.indexOf('/');
    const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const atIdx = authority.lastIndexOf('@');
    if (atIdx !== -1) {
      const userinfo = authority.slice(0, atIdx);
      if (scheme === 'ssh' || scheme === 'git+ssh') {
        if (userinfo.length === 0 || userinfo.includes(':')) return true;
      } else {
        return true;
      }
    }
    return false;
  }

  // SCP-like remote: [user[:pass]@]host:path
  const slashIdx = origin.indexOf('/');
  const headPart = slashIdx === -1 ? origin : origin.slice(0, slashIdx);
  const atIdx = headPart.lastIndexOf('@');
  if (atIdx !== -1 && headPart.indexOf(':', atIdx + 1) !== -1) {
    const userinfo = headPart.slice(0, atIdx);
    if (userinfo.length === 0 || userinfo.includes(':')) return true;
  }

  return false;
}

function validateExpected(raw) {
  if (!isPlainObject(raw)) return null;
  const keys = Object.keys(raw);
  for (const k of keys) {
    if (!ALLOWED_KEYS.has(k)) return null;
  }
  for (const req of REQUIRED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, req)) return null;
  }

  const { planDir, repository, branch, head, origin } = raw;

  if (typeof planDir !== 'string' || planDir.length === 0 || planDir.includes('\0') || !isAbsolute(planDir)) {
    return null;
  }
  const realPlanDir = realDir(planDir);
  if (!realPlanDir) return null;

  if (typeof repository !== 'string' || repository.trim().length === 0 || repository.includes('\0')) {
    return null;
  }
  if (repository.trim().toLowerCase() === 'this repository') {
    return null;
  }
  const resolvedTarget = isAbsolute(repository) ? repository : resolve(realPlanDir, repository);
  const expectedRoot = realDir(resolvedTarget);
  if (!expectedRoot) return null;

  if (!isValidShortBranchName(branch)) return null;

  if (Object.prototype.hasOwnProperty.call(raw, 'head')) {
    if (typeof head !== 'string' || !SHA_RE.test(head)) return null;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'origin')) {
    if (
      typeof origin !== 'string'
      || origin.length === 0
      || origin !== origin.trim()
      || /[\x00-\x1f\x7f]/.test(origin)
    ) {
      return null;
    }
    if (hasOriginCredentialsOrDisallowedUriParts(origin)) return null;
  }

  return {
    expectedRoot,
    branch,
    head,
    origin,
  };
}

function isNonNegSafeInt(n) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function isValidSnapshot(snap) {
  if (!snap || typeof snap !== 'object' || snap.ok !== true) return false;
  if (typeof snap.root !== 'string' || snap.root.length === 0) return false;
  if (typeof snap.branch !== 'string' || snap.branch.length === 0) return false;
  if (typeof snap.head !== 'string' || !SHA_RE.test(snap.head)) return false;
  if (!snap.counts || typeof snap.counts !== 'object') return false;
  const { tracked, untracked, stashes, worktrees } = snap.counts;
  if (!isNonNegSafeInt(tracked) || !isNonNegSafeInt(untracked)
    || !isNonNegSafeInt(stashes) || !isNonNegSafeInt(worktrees) || worktrees < 1) {
    return false;
  }
  if (!Array.isArray(snap.worktreeBranches)) return false;
  return true;
}

export function assessWorkspace(snapshot, expected) {
  // Priority 1: invalid input
  const target = validateExpected(expected);
  if (!target) {
    return { ...INVALID_RESULT };
  }

  // Priority 2: unavailable Git state
  if (!isValidSnapshot(snapshot)) {
    return { ...UNAVAILABLE_RESULT };
  }

  const counts = {
    tracked: snapshot.counts.tracked,
    untracked: snapshot.counts.untracked,
    stashes: snapshot.counts.stashes,
    worktrees: snapshot.counts.worktrees,
  };

  // Priority 3: wrong root
  if (snapshot.root !== target.expectedRoot) {
    return {
      status: 'mismatch',
      reason: 'wrong_root',
      next: 'reopen_intended_checkout',
      counts,
    };
  }

  // Priority 4: wrong origin (only when explicitly requested)
  if (target.origin !== undefined) {
    if (snapshot.originAmbiguous || typeof snapshot.origin !== 'string' || snapshot.origin !== target.origin) {
      return {
        status: 'mismatch',
        reason: 'wrong_origin',
        next: 'confirm_origin_or_reopen_checkout',
        counts,
      };
    }
  }

  // Priority 5: branch occupied by a different worktree (including stale linked records)
  const occupiedElsewhere = snapshot.worktreeBranches.some(
    (entry) => entry
      && typeof entry === 'object'
      && entry.branch === target.branch
      && entry.canonicalRoot !== snapshot.root,
  );
  if (occupiedElsewhere) {
    return {
      status: 'mismatch',
      reason: 'branch_occupied',
      next: 'reopen_branch_worktree',
      counts,
    };
  }

  // Priority 6: wrong branch
  if (snapshot.branch !== target.branch) {
    return {
      status: 'mismatch',
      reason: 'wrong_branch',
      next: 'switch_or_reopen_expected_branch',
      counts,
    };
  }

  // Priority 7: changed HEAD (only when explicitly requested)
  if (target.head !== undefined && snapshot.head !== target.head) {
    return {
      status: 'mismatch',
      reason: 'changed_head',
      next: 'reconcile_head_change',
      counts,
    };
  }

  return {
    status: 'match',
    reason: 'ok',
    next: 'continue_intake_checks',
    counts,
  };
}

async function readStdinBounded() {
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of process.stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_STDIN_BYTES) {
        return null;
      }
      chunks.push(buf);
    }
    const combined = Buffer.concat(chunks, total);
    return UTF8_STDIN.decode(combined);
  } catch {
    return null;
  }
}

function emitResult(result) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.status === 'match') process.exitCode = 0;
  else if (result.status === 'mismatch') process.exitCode = 1;
  else process.exitCode = 2;
}

async function runCli() {
  try {
    if (process.argv.slice(2).length !== 0) {
      emitResult({ ...INVALID_RESULT });
      return;
    }
    const rawText = await readStdinBounded();
    if (rawText === null) {
      emitResult({ ...INVALID_RESULT });
      return;
    }
    const parsed = parseStrictRequestJson(rawText);
    if (parsed === null || validateExpected(parsed) === null) {
      emitResult({ ...INVALID_RESULT });
      return;
    }
    const snapshot = await inspectWorkspace(process.cwd());
    emitResult(assessWorkspace(snapshot, parsed));
  } catch {
    emitResult({ ...UNAVAILABLE_RESULT });
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isMain()) {
  runCli();
}
