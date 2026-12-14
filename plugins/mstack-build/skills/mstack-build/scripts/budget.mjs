#!/usr/bin/env node
// Deterministic resource budget and snapshot verifier for mstack-build (Node.js built-ins only).
// decide:    node "<skill-dir>/scripts/budget.mjs" decide <agents> <reviews> <corrections> <elapsed> <tokens> <cost>
// stdin:     node "<skill-dir>/scripts/budget.mjs" stdin < line.txt
// dispatch:  node "<skill-dir>/scripts/budget.mjs" dispatch < items.txt
// select:    node "<skill-dir>/scripts/budget.mjs" select <ids> <default> <choices>
// resume-v3: node "<skill-dir>/scripts/budget.mjs" resume-v3 <sha1|sha256> < progress.md
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateResumeV2,
  INTERNAL_V3_LINES_OPTION,
  isLikelyProfileMarkerLine,
  isValidTimestamp,
  ITEM_ID_RE,
  MAX_RESUME_BYTES,
} from './profile-policy.mjs';

const INVALID_MSG = 'Invalid input.\n';
const MAX_STDIN_LINE_BYTES = 1024;
const MAX_DISPATCH_BYTES = 128 * 1024;
const MAX_DISPATCH_ITEMS = 128;
const MAX_V3_LINE_BYTES = 8192;
const NON_NEG_INT_RE = /^(0|[1-9][0-9]*)$/;
const POS_INT_RE = /^[1-9][0-9]*$/;
const JOB_ID_RE = /^J([1-9][0-9]*)$/;
const OBJECT_FORMATS = new Set(['sha1', 'sha256']);

const DIMENSIONS = Object.freeze([
  'agents',
  'reviews',
  'corrections',
  'elapsed',
  'tokens',
  'cost',
]);
const DIMENSION_SET = new Set(DIMENSIONS);
const DIMENSION_INDEX = new Map(DIMENSIONS.map((d, i) => [d, i]));
const CONTINUOUS_DIMENSIONS = new Set(['elapsed', 'tokens', 'cost']);

const V3_CHANGES = new Set(['regular', 'reconcile', 'new']);
const PROFILE_NAMES = new Set(['Express', 'Standard', 'Rigorous', 'Critical']);
const V3_ACTIONS = new Set(['launch', 'review', 'correct', 'verify', 'retry', 'helper', 'research']);
const V3_STATUSES = new Set(['fit', 'wait', 'pause']);
const V3_REASON_CODES = new Set(['unknown', 'overrun', 'committed', 'exhausted', 'insufficient']);
const V3_PAUSE_SPECIAL_REASONS = new Set(['unknown', 'interrupted', 'failed']);
const V3_WAIT_REASONS = new Set(['agents:exhausted', 'agents:insufficient']);
const V3_NEXT_ACTIONS = new Set([
  'launch',
  'settle',
  'retry',
  'review',
  'correct',
  'verify',
  'wait',
  'reconcile',
  'stop',
]);

const V3_MARKER_RE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) Profile execution v3: seq=(\S+) epoch=(\S+) change=(\S+) limits=(\S+) queue=(\S+) active=(\S+) counts=(\S+) status=(\S+) reason=(\S+) next=(\S+)$/;

function parseSafeNonNegBigInt(raw) {
  if (typeof raw !== 'string' || !NON_NEG_INT_RE.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return BigInt(raw);
}

function parseSafeNonNegInt(raw) {
  if (typeof raw !== 'string' || !NON_NEG_INT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parseSafePosInt(raw) {
  if (typeof raw !== 'string' || !POS_INT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseDimensionToken(raw) {
  if (typeof raw !== 'string') return null;
  if (raw === 'off') return { off: true };
  const parts = raw.split(':');
  if (parts.length !== 4) return null;
  const cap = parseSafeNonNegBigInt(parts[0]);
  if (cap === null) return null;
  const used = parts[1] === '?' ? null : parseSafeNonNegBigInt(parts[1]);
  if (parts[1] !== '?' && used === null) return null;
  const reserved = parts[2] === '?' ? null : parseSafeNonNegBigInt(parts[2]);
  if (parts[2] !== '?' && reserved === null) return null;
  const next = parts[3] === '?' ? null : parseSafeNonNegBigInt(parts[3]);
  if (parts[3] !== '?' && next === null) return null;
  return { off: false, cap, used, reserved, next };
}

function classifyDimension(name, parsed) {
  if (parsed.off) return null;
  const { cap, used, reserved, next } = parsed;
  if (used === null || reserved === null || next === null) {
    return 'unknown';
  }
  if (used > cap) {
    return 'overrun';
  }
  const committed = used + reserved;
  if (committed > cap) {
    return 'committed';
  }
  if (committed === cap && (next > 0n || CONTINUOUS_DIMENSIONS.has(name))) {
    return 'exhausted';
  }
  if (committed + next > cap) {
    return 'insufficient';
  }
  return null;
}

export function evaluateBudget(argv) {
  if (!Array.isArray(argv) || argv.length !== 7) return null;
  for (let i = 0; i < argv.length; i += 1) {
    if (typeof argv[i] !== 'string') return null;
  }
  if (argv[0] !== 'decide') return null;

  const parsedDims = [];
  for (let i = 0; i < DIMENSIONS.length; i += 1) {
    const parsed = parseDimensionToken(argv[i + 1]);
    if (parsed === null) return null;
    parsedDims.push(parsed);
  }

  const reasons = [];
  for (let i = 0; i < DIMENSIONS.length; i += 1) {
    const name = DIMENSIONS[i];
    const code = classifyDimension(name, parsedDims[i]);
    if (code !== null) {
      reasons.push(`${name}:${code}`);
    }
  }

  let status = 'FIT';
  if (reasons.length > 0) {
    const agents = parsedDims[0];
    const allAgentsWaitable = reasons.every(
      (r) => r === 'agents:exhausted' || r === 'agents:insufficient',
    );
    if (
      allAgentsWaitable
      && !agents.off
      && agents.cap > 0n
      && agents.next !== null
      && agents.next <= agents.cap
    ) {
      status = 'WAIT';
    } else {
      status = 'PAUSE';
    }
  }

  return {
    version: 1,
    status,
    reasons,
  };
}

const STATUS_RANK = Object.freeze({
  FIT: 0,
  WAIT: 1,
  PAUSE: 2,
});

export function evaluateDispatch(rawInput) {
  const rawBuf = Buffer.isBuffer(rawInput)
    ? rawInput
    : (typeof rawInput === 'string' ? Buffer.from(rawInput, 'utf8') : null);
  if (!rawBuf || rawBuf.length === 0 || rawBuf.length > MAX_DISPATCH_BYTES) {
    return null;
  }

  let end = rawBuf.length;
  if (rawBuf[end - 1] === 0x0a) {
    end -= 1;
  }
  if (end === 0) return null;

  for (let i = 0; i < end; i += 1) {
    const b = rawBuf[i];
    if (b !== 0x0a && (b < 0x20 || b > 0x7e)) return null;
  }

  const lines = rawBuf.subarray(0, end).toString('ascii').split('\n');
  if (lines.length < 1 || lines.length > MAX_DISPATCH_ITEMS) return null;

  const seenItems = new Set();
  const items = [];
  let globalSig = null;
  let worstStatus = 'FIT';

  for (const line of lines) {
    if (line.length === 0 || line.startsWith(' ') || line.endsWith(' ') || line.includes('  ')) {
      return null;
    }
    const fields = line.split(' ');
    if (fields.length !== 8 || fields[1] !== 'decide') return null;
    const item = fields[0];
    if (!ITEM_ID_RE.test(item) || seenItems.has(item)) return null;
    seenItems.add(item);

    const lineGlobal = `${fields[2]}\0${fields[5]}\0${fields[6]}\0${fields[7]}`;
    if (globalSig === null) {
      globalSig = lineGlobal;
    } else if (globalSig !== lineGlobal) {
      return null;
    }

    const res = evaluateBudget(fields.slice(1));
    if (res === null) return null;
    items.push({
      item,
      status: res.status,
      reasons: res.reasons,
    });
    if (STATUS_RANK[res.status] > STATUS_RANK[worstStatus]) {
      worstStatus = res.status;
    }
  }

  return {
    version: 1,
    status: worstStatus,
    items,
  };
}

export function evaluateSelect(argv) {
  if (!Array.isArray(argv) || argv.length !== 4) return null;
  for (let i = 0; i < argv.length; i += 1) {
    if (typeof argv[i] !== 'string') return null;
  }
  if (argv[0] !== 'select') return null;

  const [, rawIds, defaultProfile, rawChoices] = argv;
  if (rawIds.length === 0) return null;
  const ids = rawIds.split(',');
  const idSet = new Set();
  for (const id of ids) {
    if (!ITEM_ID_RE.test(id) || idSet.has(id)) return null;
    idSet.add(id);
  }

  if (defaultProfile !== 'none' && !PROFILE_NAMES.has(defaultProfile)) {
    return null;
  }

  const choiceMap = new Map();
  let pause = false;
  if (rawChoices !== 'none') {
    if (rawChoices.length === 0) return null;
    const entries = rawChoices.split(',');
    for (const entry of entries) {
      const segs = entry.split(':');
      if (segs.length !== 2) return null;
      const [item, profile] = segs;
      if (!ITEM_ID_RE.test(item) || !PROFILE_NAMES.has(profile)) return null;
      if (!idSet.has(item)) {
        pause = true;
      } else if (choiceMap.has(item) && choiceMap.get(item) !== profile) {
        pause = true;
      } else {
        choiceMap.set(item, profile);
      }
    }
  }

  if (pause) {
    return {
      version: 1,
      status: 'PAUSE',
      items: [],
    };
  }

  const items = ids.map((item) => ({
    item,
    requested: choiceMap.has(item) ? choiceMap.get(item) : defaultProfile,
  }));

  return {
    version: 1,
    status: 'SELECTED',
    items,
  };
}

function parseV3Limits(raw) {
  const parts = raw.split(',');
  if (parts.length === 0) return null;
  for (let i = 0; i < parts.length; i += 1) {
    const dim = parts[i];
    if (!DIMENSION_SET.has(dim)) return null;
    if (i > 0 && !(parts[i - 1] < dim)) return null;
  }
  return parts;
}

function parseV3Counts(raw) {
  const parts = raw.split(',');
  if (parts.length === 0) return null;
  const entries = [];
  const map = new Map();
  let prevItem = null;
  for (const part of parts) {
    const segs = part.split(':');
    if (segs.length !== 3) return null;
    const [item, rawReviews, rawCorrections] = segs;
    if (!ITEM_ID_RE.test(item)) return null;
    if (prevItem !== null && !(prevItem < item)) return null;
    const reviews = parseSafeNonNegInt(rawReviews);
    const corrections = parseSafeNonNegInt(rawCorrections);
    if (reviews === null || corrections === null) return null;
    prevItem = item;
    entries.push(part);
    map.set(item, { reviews, corrections });
  }
  return { entries, map };
}

function parseV3JobList(raw, countMap, seenJobIds) {
  if (raw === 'none') return { entries: [], jobs: [] };
  const parts = raw.split(',');
  const entries = [];
  const jobs = [];
  for (const part of parts) {
    const segs = part.split(':');
    if (segs.length !== 3) return null;
    const [jobId, action, rawItems] = segs;
    const jm = JOB_ID_RE.exec(jobId);
    if (!jm) return null;
    const jobNum = parseSafePosInt(jm[1]);
    if (jobNum === null) return null;
    if (seenJobIds.has(jobId)) return null;
    if (!V3_ACTIONS.has(action)) return null;
    const items = rawItems.split('+');
    if (items.length === 0) return null;
    for (let i = 0; i < items.length; i += 1) {
      const id = items[i];
      if (!ITEM_ID_RE.test(id) || !countMap.has(id)) return null;
      if (i > 0 && !(items[i - 1] < id)) return null;
    }
    seenJobIds.add(jobId);
    entries.push(part);
    jobs.push({ id: jobId, num: jobNum, action, items, raw: part });
  }
  return { entries, jobs };
}

function parseV3Reason(raw, status, limitsSet) {
  if (status === 'fit') {
    return raw === 'none' ? [] : null;
  }
  if (status === 'wait') {
    if (!V3_WAIT_REASONS.has(raw) || !limitsSet.has('agents')) return null;
    return [raw];
  }
  // status === 'pause'
  if (raw === 'none') return null;
  if (V3_PAUSE_SPECIAL_REASONS.has(raw)) {
    return [raw];
  }
  const parts = raw.split(',');
  if (parts.length === 0) return null;
  let prevIdx = -1;
  for (const part of parts) {
    const segs = part.split(':');
    if (segs.length !== 2) return null;
    const [dim, code] = segs;
    if (!limitsSet.has(dim) || !V3_REASON_CODES.has(code)) return null;
    const dimIdx = DIMENSION_INDEX.get(dim);
    if (dimIdx <= prevIdx) return null;
    prevIdx = dimIdx;
  }
  return parts;
}

function parseV3SnapshotLine(line, expectedSeq) {
  if (Buffer.byteLength(line, 'utf8') > MAX_V3_LINE_BYTES) return null;
  const m = V3_MARKER_RE.exec(line);
  if (!m) return null;
  const [
    ,
    ts,
    rawSeq,
    rawEpoch,
    change,
    rawLimits,
    rawQueue,
    rawActive,
    rawCounts,
    status,
    rawReason,
    next,
  ] = m;

  if (
    !isValidTimestamp(ts)
    || !V3_CHANGES.has(change)
    || !V3_STATUSES.has(status)
    || !V3_NEXT_ACTIONS.has(next)
  ) {
    return null;
  }

  const seq = parseSafePosInt(rawSeq);
  const epoch = parseSafePosInt(rawEpoch);
  if (seq === null || epoch === null || seq !== expectedSeq) {
    return null;
  }

  if (status === 'wait' && next !== 'wait') return null;
  if (status === 'pause' && next !== 'reconcile' && next !== 'stop') return null;
  if (status === 'fit' && next === 'wait') return null;

  const limits = parseV3Limits(rawLimits);
  if (!limits) return null;
  const limitsSet = new Set(limits);

  const counts = parseV3Counts(rawCounts);
  if (!counts) return null;

  const seenJobIds = new Set();
  const queue = parseV3JobList(rawQueue, counts.map, seenJobIds);
  if (!queue) return null;
  const active = parseV3JobList(rawActive, counts.map, seenJobIds);
  if (!active) return null;

  const reason = parseV3Reason(rawReason, status, limitsSet);
  if (!reason) return null;

  return {
    seq,
    epoch,
    change,
    limits,
    queue: queue.entries,
    queueJobs: queue.jobs,
    active: active.entries,
    activeJobs: active.jobs,
    counts: counts.entries,
    countsMap: counts.map,
    status,
    reason,
    next,
  };
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isOrderPreservingSubsequence(sub, sup) {
  let j = 0;
  for (let i = 0; i < sup.length && j < sub.length; i += 1) {
    if (sup[i] === sub[j]) j += 1;
  }
  return j === sub.length;
}

function validateInitialEpochSnapshot(snap, nextExpectedJobNum) {
  if (snap.activeJobs.length !== 0) return null;
  for (const c of snap.countsMap.values()) {
    if (c.reviews !== 0 || c.corrections !== 0) return null;
  }
  let nextNum = nextExpectedJobNum;
  for (const job of snap.queueJobs) {
    if (job.num !== nextNum) return null;
    nextNum += 1;
  }
  return nextNum;
}

function validateV3Transitions(snapshots) {
  if (snapshots.length === 0) return true;

  const first = snapshots[0];
  if (first.epoch !== 1 || first.change !== 'regular') return false;
  let nextJobNum = validateInitialEpochSnapshot(first, 1);
  if (nextJobNum === null) return false;

  for (let idx = 1; idx < snapshots.length; idx += 1) {
    const prev = snapshots[idx - 1];
    const curr = snapshots[idx];

    if (curr.change === 'new') {
      if (
        prev.queue.length !== 0
        || prev.active.length !== 0
        || prev.next !== 'stop'
        || curr.epoch !== prev.epoch + 1
      ) {
        return false;
      }
      nextJobNum = validateInitialEpochSnapshot(curr, nextJobNum);
      if (nextJobNum === null) return false;
      continue;
    }

    if (curr.epoch !== prev.epoch) return false;

    for (const [item, prevC] of prev.countsMap.entries()) {
      const currC = curr.countsMap.get(item);
      if (!currC) return false;
      if (currC.reviews < prevC.reviews || currC.corrections < prevC.corrections) return false;
    }

    if (curr.change === 'reconcile') {
      if (prev.active.length !== 0 || curr.active.length !== 0) return false;
      if (!isOrderPreservingSubsequence(curr.queue, prev.queue)) return false;
      for (const [item, currC] of curr.countsMap.entries()) {
        const prevC = prev.countsMap.get(item) ?? { reviews: 0, corrections: 0 };
        if (currC.reviews !== prevC.reviews || currC.corrections !== prevC.corrections) return false;
      }
      continue;
    }

    if (!arraysEqual(curr.limits, prev.limits)) return false;

    let transferred = [];
    if (arraysEqual(curr.queue, prev.queue) && arraysEqual(curr.active, prev.active)) {
      if (prev.status === 'pause' && curr.status !== 'pause') return false;
      if (prev.status === 'wait' && curr.status === 'fit') return false;
    } else if (arraysEqual(curr.active, prev.active) && curr.queue.length > prev.queue.length) {
      for (let i = 0; i < prev.queue.length; i += 1) {
        if (curr.queue[i] !== prev.queue[i]) return false;
      }
      for (let i = prev.queue.length; i < curr.queueJobs.length; i += 1) {
        if (curr.queueJobs[i].num !== nextJobNum) return false;
        nextJobNum += 1;
      }
      if (prev.status === 'pause' && curr.status !== 'pause') return false;
      if (prev.status === 'wait' && curr.status === 'fit') return false;
    } else if (arraysEqual(curr.queue, prev.queue) && curr.active.length < prev.active.length) {
      if (!isOrderPreservingSubsequence(curr.active, prev.active)) return false;
      if (prev.status === 'pause' && curr.status !== 'pause') return false;
    } else if (curr.queue.length < prev.queue.length && curr.active.length > prev.active.length) {
      if (prev.status === 'pause' || prev.status === 'wait') return false;
      const transferCount = prev.queue.length - curr.queue.length;
      if (curr.active.length !== prev.active.length + transferCount) return false;
      for (let i = 0; i < curr.queue.length; i += 1) {
        if (curr.queue[i] !== prev.queue[i + transferCount]) return false;
      }
      for (let i = 0; i < prev.active.length; i += 1) {
        if (curr.active[i] !== prev.active[i]) return false;
      }
      for (let i = 0; i < transferCount; i += 1) {
        if (curr.active[prev.active.length + i] !== prev.queue[i]) return false;
      }
      transferred = prev.queueJobs.slice(0, transferCount);
    } else {
      return false;
    }

    const expectedReviewAdd = new Map();
    const expectedCorrectionAdd = new Map();
    for (const job of transferred) {
      if (job.action === 'review') {
        for (const id of job.items) {
          expectedReviewAdd.set(id, (expectedReviewAdd.get(id) ?? 0) + 1);
        }
      } else if (job.action === 'correct') {
        for (const id of job.items) {
          expectedCorrectionAdd.set(id, (expectedCorrectionAdd.get(id) ?? 0) + 1);
        }
      }
    }
    for (const [item, currC] of curr.countsMap.entries()) {
      const prevC = prev.countsMap.get(item) ?? { reviews: 0, corrections: 0 };
      const expR = prevC.reviews + (expectedReviewAdd.get(item) ?? 0);
      const expC = prevC.corrections + (expectedCorrectionAdd.get(item) ?? 0);
      if (currC.reviews !== expR || currC.corrections !== expC) return false;
    }
  }

  return true;
}

function blockedResumeV3() {
  return { version: 3, profiles: null, budget: null };
}

function toPublicBudget(snap) {
  return {
    seq: snap.seq,
    epoch: snap.epoch,
    change: snap.change,
    limits: [...snap.limits],
    queue: [...snap.queue],
    active: [...snap.active],
    counts: [...snap.counts],
    status: snap.status,
    reason: [...snap.reason],
    next: snap.next,
  };
}

export function evaluateResumeV3(objectFormat, rawInput) {
  if (typeof objectFormat !== 'string' || !OBJECT_FORMATS.has(objectFormat)) {
    return null;
  }
  const rawBuf = Buffer.isBuffer(rawInput)
    ? rawInput
    : (typeof rawInput === 'string' ? Buffer.from(rawInput, 'utf8') : null);
  if (!rawBuf) return null;
  if (rawBuf.length > MAX_RESUME_BYTES) return blockedResumeV3();

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(rawBuf);
  } catch {
    return blockedResumeV3();
  }

  const lines = [];
  let pos = 0;
  while (pos < rawBuf.length) {
    const nl = rawBuf.indexOf(0x0a, pos);
    const lineStart = pos;
    const lineEnd = nl === -1 ? rawBuf.length : nl;
    const trimmedEnd = lineEnd > lineStart && rawBuf[lineEnd - 1] === 0x0d ? lineEnd - 1 : lineEnd;
    const line = rawBuf.subarray(lineStart, trimmedEnd).toString('utf8');
    lines.push(line);
    pos = nl === -1 ? rawBuf.length : nl + 1;
  }

  const prevalidatedV3Lines = new Set();
  const snapshots = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!isLikelyProfileMarkerLine(line)) continue;
    if (V3_MARKER_RE.test(line)) {
      const snap = parseV3SnapshotLine(line, snapshots.length + 1);
      if (!snap) {
        return blockedResumeV3();
      }
      prevalidatedV3Lines.add(i);
      snapshots.push(snap);
    }
  }

  if (!validateV3Transitions(snapshots)) {
    return blockedResumeV3();
  }

  const profiles = evaluateResumeV2(objectFormat, rawBuf, {
    [INTERNAL_V3_LINES_OPTION]: prevalidatedV3Lines,
  });
  if (!profiles || profiles.mode === 'blocked') {
    return blockedResumeV3();
  }

  const latest = snapshots.length > 0 ? toPublicBudget(snapshots[snapshots.length - 1]) : null;
  return {
    version: 3,
    profiles,
    budget: latest,
  };
}

function parseStdinDecideBuffer(rawBuf) {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length === 0 || rawBuf.length > MAX_STDIN_LINE_BYTES) {
    return null;
  }
  let end = rawBuf.length;
  if (rawBuf[end - 1] === 0x0a) {
    end -= 1;
  }
  if (end === 0) return null;
  for (let i = 0; i < end; i += 1) {
    const b = rawBuf[i];
    if (b < 0x20 || b > 0x7e) return null;
  }
  const line = rawBuf.subarray(0, end).toString('ascii');
  if (line.startsWith(' ') || line.endsWith(' ') || line.includes('  ')) {
    return null;
  }
  const fields = line.split(' ');
  if (fields.length !== 7 || fields[0] !== 'decide') return null;
  return fields;
}

async function readStdinBounded(limitBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

async function runCli(argv) {
  if (argv[0] === 'dispatch') {
    if (argv.length !== 1) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    const rawBuf = await readStdinBounded(MAX_DISPATCH_BYTES);
    const result = rawBuf === null ? null : evaluateDispatch(rawBuf);
    if (result === null) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.status === 'FIT' ? 0 : 1;
    return;
  }

  if (argv[0] === 'select') {
    const result = evaluateSelect(argv);
    if (result === null) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.status === 'SELECTED' ? 0 : 1;
    return;
  }

  if (argv[0] === 'resume-v3') {
    if (argv.length !== 2 || !OBJECT_FORMATS.has(argv[1])) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    const rawBuf = await readStdinBounded(MAX_RESUME_BYTES);
    const result = rawBuf === null ? blockedResumeV3() : evaluateResumeV3(argv[1], rawBuf);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.profiles === null ? 1 : 0;
    return;
  }

  if (argv[0] === 'stdin') {
    if (argv.length !== 1) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    const rawBuf = await readStdinBounded(MAX_STDIN_LINE_BYTES);
    const fields = rawBuf === null ? null : parseStdinDecideBuffer(rawBuf);
    const result = fields === null ? null : evaluateBudget(fields);
    if (result === null) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.status === 'FIT' ? 0 : 1;
    return;
  }

  const result = evaluateBudget(argv);
  if (result === null) {
    process.stderr.write(INVALID_MSG);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.status === 'FIT' ? 0 : 1;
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
  runCli(process.argv.slice(2));
}
