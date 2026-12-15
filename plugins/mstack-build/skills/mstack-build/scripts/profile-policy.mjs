#!/usr/bin/env node
// Deterministic delivery profile obligation evaluator (Node.js built-ins only).
// v1:        node "<skill-dir>/scripts/profile-policy.mjs" <profile> <risk> <lighter> <authority> <spec> <plan> <specialization> <acceptance> <binding>
// v2:        node "<skill-dir>/scripts/profile-policy.mjs" v2 <requested> <prior> <risk> <dependency> <event> <authority> <spec> <plan> <specialization> <acceptance> <regression> <recovery> <interaction>
// resume-v2: node "<skill-dir>/scripts/profile-policy.mjs" resume-v2 <sha1|sha256> < progress.md
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const INVALID_MSG = 'Invalid input.\n';
export const MAX_RESUME_BYTES = 1024 * 1024;

const PROFILES = new Set(['Express', 'Standard']);
const RISK_RANK = Object.freeze({
  Express: 0,
  Standard: 1,
  Rigorous: 2,
  Critical: 3,
});
const RANK_TO_PROFILE = Object.freeze(['Express', 'Standard', 'Rigorous', 'Critical']);
const LIGHTER_VALUES = new Set(['yes', 'no']);
const AUTHORITY_VALUES = new Set(['cleared', 'pending']);
const STRICT_CHECK_STATES = new Set(['off', 'ready', 'blocked']);
const SPECIALIZATION_STATES = new Set(['off', 'ready', 'gap', 'blocked']);
const BINDING_VALUES = new Set(['clear', 'strict']);

const V2_EVENTS = new Set(['initial', 'lighter', 'steady', 'change', 'repeated', 'reopened']);
const V2_CHECK_STATES = new Set(['off', 'ready', 'passed', 'blocked']);
const V2_SPECIALIZATION_STATES = new Set(['off', 'ready', 'passed', 'gap', 'blocked']);

const BASELINE_ACTIONS = Object.freeze([
  'inspection',
  'criteria',
  'focused-tests',
  'independent-review',
  'mandatory',
]);

const CHECK_NAMES = Object.freeze([
  'spec',
  'plan',
  'specialization',
  'acceptance',
]);

const V2_CHECK_NAMES = Object.freeze([
  'spec',
  'plan',
  'specialization',
  'acceptance',
  'regression',
  'recovery',
  'interaction',
]);

const STRICT_REQUIRED_CHECKS = new Set([
  'spec',
  'plan',
  'specialization',
  'regression',
  'recovery',
]);

export function evaluatePolicy(argv) {
  if (!Array.isArray(argv) || argv.length !== 9) {
    return null;
  }

  const [
    profile,
    risk,
    lighter,
    authority,
    spec,
    plan,
    specialization,
    acceptance,
    binding,
  ] = argv;

  if (
    typeof profile !== 'string' || !PROFILES.has(profile)
    || typeof risk !== 'string' || !Object.prototype.hasOwnProperty.call(RISK_RANK, risk)
    || typeof lighter !== 'string' || !LIGHTER_VALUES.has(lighter)
    || typeof authority !== 'string' || !AUTHORITY_VALUES.has(authority)
    || typeof binding !== 'string' || !BINDING_VALUES.has(binding)
  ) {
    return null;
  }

  const checkStates = [spec, plan, specialization, acceptance];
  for (let i = 0; i < CHECK_NAMES.length; i += 1) {
    const state = checkStates[i];
    const allowed = CHECK_NAMES[i] === 'specialization' ? SPECIALIZATION_STATES : STRICT_CHECK_STATES;
    if (typeof state !== 'string' || !allowed.has(state)) {
      return null;
    }
  }

  const actions = [...BASELINE_ACTIONS];
  const gaps = [];
  const reasons = [];

  if (authority === 'pending') {
    reasons.push('authority');
  }
  if (binding === 'strict') {
    reasons.push('binding');
  }
  if (RISK_RANK[risk] > RISK_RANK[profile] && lighter === 'no') {
    reasons.push('risk');
  }

  for (let i = 0; i < CHECK_NAMES.length; i += 1) {
    const name = CHECK_NAMES[i];
    const state = checkStates[i];
    if (state === 'ready') {
      actions.push(name);
    } else if (state === 'gap') {
      gaps.push(name);
    } else if (state === 'blocked') {
      reasons.push(name);
    }
  }

  const status = reasons.length === 0 ? 'READY' : 'BLOCKED';
  return {
    version: 1,
    profile,
    status,
    actions,
    gaps,
    reasons,
  };
}

export function evaluateV2(argv) {
  if (!Array.isArray(argv) || argv.length !== 14) {
    return null;
  }
  for (let i = 0; i < argv.length; i += 1) {
    if (typeof argv[i] !== 'string') return null;
  }

  const [
    mode,
    requested,
    prior,
    risk,
    dependency,
    event,
    authority,
    spec,
    plan,
    specialization,
    acceptance,
    regression,
    recovery,
    interaction,
  ] = argv;

  if (
    mode !== 'v2'
    || !Object.prototype.hasOwnProperty.call(RISK_RANK, requested)
    || (prior !== 'none' && !Object.prototype.hasOwnProperty.call(RISK_RANK, prior))
    || !Object.prototype.hasOwnProperty.call(RISK_RANK, risk)
    || (dependency !== 'none' && !Object.prototype.hasOwnProperty.call(RISK_RANK, dependency))
    || !V2_EVENTS.has(event)
    || !AUTHORITY_VALUES.has(authority)
  ) {
    return null;
  }

  const isInitialEvent = event === 'initial' || event === 'lighter';
  if (isInitialEvent !== (prior === 'none')) {
    return null;
  }

  const checkStates = [spec, plan, specialization, acceptance, regression, recovery, interaction];
  for (let i = 0; i < V2_CHECK_NAMES.length; i += 1) {
    const state = checkStates[i];
    const allowed = V2_CHECK_NAMES[i] === 'specialization' ? V2_SPECIALIZATION_STATES : V2_CHECK_STATES;
    if (!allowed.has(state)) {
      return null;
    }
  }

  let rank = RISK_RANK[requested];
  if (prior !== 'none') {
    const priorRank = RISK_RANK[prior];
    if (priorRank > rank) rank = priorRank;
    if (event === 'repeated' || event === 'reopened') {
      const raised = Math.min(priorRank + 1, 3);
      if (raised > rank) rank = raised;
    }
  }
  if (event === 'initial' || event === 'change' || event === 'repeated' || event === 'reopened') {
    if (RISK_RANK[risk] > rank) rank = RISK_RANK[risk];
  }
  if (dependency !== 'none' && RISK_RANK[dependency] > rank) {
    rank = RISK_RANK[dependency];
  }

  const profile = RANK_TO_PROFILE[rank];
  const isStrict = rank >= 2;
  const actions = [...BASELINE_ACTIONS];
  const gaps = [];
  const reasons = authority === 'pending' ? ['authority'] : [];
  const outstanding = [];

  for (let i = 0; i < V2_CHECK_NAMES.length; i += 1) {
    const name = V2_CHECK_NAMES[i];
    const state = checkStates[i];
    const required = (isStrict && STRICT_REQUIRED_CHECKS.has(name))
      || (name === 'interaction' && dependency !== 'none');

    if (state === 'passed') {
      actions.push(name);
    } else if (state === 'ready') {
      actions.push(name);
      outstanding.push(name);
    } else if (state === 'blocked') {
      actions.push(name);
      reasons.push(name);
      outstanding.push(name);
    } else if (state === 'gap') {
      if (isStrict) {
        actions.push(name);
        gaps.push(name);
        reasons.push(name);
        outstanding.push(name);
      } else {
        gaps.push(name);
      }
    } else if (state === 'off') {
      if (name === 'acceptance' && isStrict) {
        gaps.push(name);
      } else if (name === 'specialization' && isStrict) {
        actions.push(name);
        gaps.push(name);
        reasons.push(name);
        outstanding.push(name);
      } else if (required) {
        actions.push(name);
        reasons.push(name);
        outstanding.push(name);
      }
    }
  }

  const status = reasons.length === 0 ? 'READY' : 'BLOCKED';
  return {
    version: 2,
    profile,
    status,
    actions,
    gaps,
    reasons,
    outstanding,
  };
}

const V1_REQUIRED_CODES = new Set([
  'acceptance',
  'authority',
  'binding',
  'criteria',
  'focused-tests',
  'independent-review',
  'inspection',
  'mandatory',
  'plan',
  'risk',
  'spec',
  'specialization',
]);
const V1_BLOCKING_REASONS = new Set(['authority', 'binding', 'risk']);
const V1_CHECK_CODES = new Set(['spec', 'plan', 'specialization', 'acceptance']);
const V1_GAP_CODES = new Set(['specialization']);

const V2_REASONS = new Set([
  'initial',
  'lighter',
  'steady',
  'change',
  'repeated',
  'reopened',
  'dependency',
  'integration',
  'resume',
  'authority',
  'missing',
]);
const V2_OUTSTANDING_CODES = new Set([
  'acceptance',
  'criteria',
  'focused-tests',
  'independent-review',
  'inspection',
  'interaction',
  'mandatory',
  'plan',
  'recovery',
  'regression',
  'spec',
  'specialization',
]);
const V2_GAP_CODES = new Set(['acceptance', 'specialization']);
const V2_OUTCOMES = new Set(['pending', 'failed', 'fixed', 'reopened', 'environment', 'passed']);
const OBJECT_FORMATS = new Set(['sha1', 'sha256']);

export const ITEM_ID_RE = /^([1-9][0-9]*\.[1-9][0-9]*|integration|T[1-9][0-9]*|#[1-9][0-9]*|[A-Z][A-Z0-9]*-[1-9][0-9]*)$/;
const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
const NON_NEG_INT_RE = /^(0|[1-9][0-9]*)$/;
const POS_INT_RE = /^[1-9][0-9]*$/;
const PREFIX_RE = /^(0|[1-9][0-9]*):([0-9a-f]{64})$/;
const V1_MARKER_RE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) Profile execution v1: item=(\S+) required=(\S+) gaps=(\S+) paused=(yes|no)$/;
const V2_MARKER_RE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) Profile execution v2: item=(\S+) criterion=(\S+) event=(\S+) floor=(\S+) reason=(\S+) failures=(\S+) outstanding=(\S+) gaps=(\S+) paused=(yes|no) tree=(\S+) prefix=(\S+) outcome=(\S+)$/;
const PROFILE_EXEC_RE = /profile\s*execution/gi;
const WS_CHAR_RE = /\s/;
const DATED_PROSE_PREFIX_RE = /^\s*-\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(?:ruling:|(?:\S+\s+)?closed\b)/i;
const TRAILING_TS_RE = /(?:\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|\d{2}[-/]\d{1,2}[-/]\d{1,2})(?:[\sT]+\S{0,8}\d\S{0,8})?$/;
const HEAD_PREFIX_RE = /^(?:[*+\-]+|[A-Za-z0-9#|:][*+\-]+)$/;
const MARKER_EXTRA_FIELD_RE = /^(?:required|criterion|event|floor|reason|failures|outstanding|gaps|paused|tree|prefix|outcome)=/i;
const V3_MARKER_EXTRA_FIELD_RE = /^(?:epoch|change|limits|queue|active|counts|status|reason|next)=/i;
export const INTERNAL_V3_LINES_OPTION = Symbol('mstack.prevalidatedV3Lines');
const LOG_HEADING_LIKE_RE = /^\s*#{1,6}\s+log(?:\s|$|:)/i;
const STATE_HEADING_LIKE_RE = /^\s*#{1,6}\s+state(?:\s|$|:)/i;
const HANDOFF_TITLE_RE = /^# Handoff: \S/;
const SECTION_HEADING_RE = /^\s*#{1,2}\s+/;
const ANY_HEADING_RE = /^\s*#{1,6}\s+/;

function isWsChar(ch) {
  return ch === ' ' || ch === '\t' || (ch !== undefined && WS_CHAR_RE.test(ch));
}

export function isLikelyProfileMarkerLine(line) {
  PROFILE_EXEC_RE.lastIndex = 0;
  let match = PROFILE_EXEC_RE.exec(line);
  if (!match) return false;

  let firstNonWs = 0;
  while (firstNonWs < line.length && isWsChar(line[firstNonWs])) {
    firstNonWs += 1;
  }
  const datedProseMatch = DATED_PROSE_PREFIX_RE.exec(line);
  const minTsStart = datedProseMatch ? datedProseMatch[0].length : firstNonWs;

  while (match !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const nextCh = line[end];
    if (nextCh === undefined || nextCh === ':' || isWsChar(nextCh)) {
      let tsEnd = start;
      while (tsEnd > minTsStart && isWsChar(line[tsEnd - 1])) {
        tsEnd -= 1;
      }
      if (tsEnd > minTsStart) {
        const beforeTs = line.slice(Math.max(minTsStart, tsEnd - 40), tsEnd);
        if (TRAILING_TS_RE.test(beforeTs)) {
          return true;
        }
      }

      let p = end;
      while (p < line.length && isWsChar(line[p])) p += 1;
      const hadSpaceBefore = p > end;

      let hasVersion = false;
      if (hadSpaceBefore && (line[p] === 'v' || line[p] === 'V')) {
        const verStart = p;
        const verLimit = Math.min(line.length, p + 32);
        while (p < verLimit && !isWsChar(line[p]) && line[p] !== ':') p += 1;
        hasVersion = (verStart + 1 < p && line[verStart + 1] >= '0' && line[verStart + 1] <= '9') || line[p] === ':';
      }

      let hasColon = false;
      if (line[p] === ':') {
        hasColon = true;
        p += 1;
      }

      const afterVerEnd = p;
      while (p < line.length && isWsChar(line[p])) p += 1;
      const hadSepBeforeItem = hasColon || p > afterVerEnd || (!hasVersion && hadSpaceBefore);

      if (hadSepBeforeItem && line.slice(p, p + 5).toLowerCase() === 'item=') {
        if (!datedProseMatch) return true;
        p += 5;
        const itemLimit = Math.min(line.length, p + 128);
        while (p < itemLimit && !isWsChar(line[p])) p += 1;
        const afterItemEnd = p;
        while (p < line.length && isWsChar(line[p])) p += 1;
        if (p > afterItemEnd && MARKER_EXTRA_FIELD_RE.test(line.slice(p, p + 16))) {
          return true;
        }
      } else if (hadSepBeforeItem && line.slice(p, p + 4).toLowerCase() === 'seq=') {
        if (!datedProseMatch) return true;
        p += 4;
        const seqLimit = Math.min(line.length, p + 64);
        while (p < seqLimit && !isWsChar(line[p])) p += 1;
        const afterSeqEnd = p;
        while (p < line.length && isWsChar(line[p])) p += 1;
        if (p > afterSeqEnd && V3_MARKER_EXTRA_FIELD_RE.test(line.slice(p, p + 16))) {
          return true;
        }
      }

      if (!datedProseMatch && (hasVersion || hasColon || end === line.length)) {
        const prefixLen = tsEnd - firstNonWs;
        if (prefixLen === 0 || (prefixLen > 0 && prefixLen <= 16 && HEAD_PREFIX_RE.test(line.slice(firstNonWs, tsEnd)))) {
          return true;
        }
      }
    }

    match = PROFILE_EXEC_RE.exec(line);
  }

  return false;
}

export function isValidTimestamp(ts) {
  const m = TIMESTAMP_RE.exec(ts);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const dim = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
  return day <= dim;
}

function parseNonNegInt(raw) {
  if (!NON_NEG_INT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function parsePosInt(raw) {
  if (!POS_INT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function parseSortedList(raw, allowedSet) {
  if (raw === 'none') return [];
  const parts = raw.split(',');
  for (let i = 0; i < parts.length; i += 1) {
    const code = parts[i];
    if (!code || !allowedSet.has(code)) return null;
    if (i > 0 && !(parts[i - 1] < code)) return null;
  }
  return parts;
}

function blockedResume() {
  return { version: 2, mode: 'blocked', items: [] };
}

export function evaluateResumeV2(objectFormat, rawInput, internalOptions = undefined) {
  if (typeof objectFormat !== 'string' || !OBJECT_FORMATS.has(objectFormat)) {
    return null;
  }
  const prevalidatedV3 = (
    internalOptions
    && typeof internalOptions === 'object'
    && internalOptions[INTERNAL_V3_LINES_OPTION] instanceof Set
  )
    ? internalOptions[INTERNAL_V3_LINES_OPTION]
    : null;
  const rawBuf = Buffer.isBuffer(rawInput)
    ? rawInput
    : (typeof rawInput === 'string' ? Buffer.from(rawInput, 'utf8') : null);
  if (!rawBuf) return null;
  if (rawBuf.length > MAX_RESUME_BYTES) return blockedResume();

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(rawBuf);
  } catch {
    return blockedResume();
  }

  const lines = [];
  let pos = 0;
  while (pos < rawBuf.length) {
    const nl = rawBuf.indexOf(0x0a, pos);
    const lineStart = pos;
    const lineEnd = nl === -1 ? rawBuf.length : nl;
    const trimmedEnd = lineEnd > lineStart && rawBuf[lineEnd - 1] === 0x0d ? lineEnd - 1 : lineEnd;
    const line = rawBuf.subarray(lineStart, trimmedEnd).toString('utf8');
    lines.push({ lineStart, line });
    pos = nl === -1 ? rawBuf.length : nl + 1;
  }

  const markerIndices = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isLikelyProfileMarkerLine(lines[i].line)) {
      markerIndices.push(i);
    }
  }
  if (markerIndices.length === 0) {
    return { version: 2, mode: 'legacy', items: [] };
  }

  const logHeadingIndices = [];
  const stateHeadingIndices = [];
  const handoffTitleIndices = [];
  let firstHeadingIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const { line } = lines[i];
    if (firstHeadingIdx === -1 && ANY_HEADING_RE.test(line)) {
      firstHeadingIdx = i;
    }
    if (LOG_HEADING_LIKE_RE.test(line)) {
      logHeadingIndices.push(i);
    }
    if (STATE_HEADING_LIKE_RE.test(line)) {
      stateHeadingIndices.push(i);
    }
    if (HANDOFF_TITLE_RE.test(line)) {
      handoffTitleIndices.push(i);
    }
  }

  let anchorOffset = 0;
  if (handoffTitleIndices.length > 0 && logHeadingIndices.length > 0) {
    return blockedResume();
  }
  if (logHeadingIndices.length > 1) {
    return blockedResume();
  }
  if (logHeadingIndices.length === 1) {
    const logIdx = logHeadingIndices[0];
    if (lines[logIdx].line !== '## Log') {
      return blockedResume();
    }
    anchorOffset = lines[logIdx].lineStart;
    let logEndIdx = lines.length;
    for (let i = logIdx + 1; i < lines.length; i += 1) {
      if (SECTION_HEADING_RE.test(lines[i].line)) {
        logEndIdx = i;
        break;
      }
    }
    for (const mi of markerIndices) {
      if (mi <= logIdx || mi >= logEndIdx) {
        return blockedResume();
      }
    }
  } else if (handoffTitleIndices.length > 0) {
    if (
      handoffTitleIndices.length !== 1
      || handoffTitleIndices[0] !== firstHeadingIdx
      || stateHeadingIndices.length !== 1
    ) {
      return blockedResume();
    }
    const stateIdx = stateHeadingIndices[0];
    if (lines[stateIdx].line !== '## State') {
      return blockedResume();
    }
    let stateEndIdx = lines.length;
    for (let i = stateIdx + 1; i < lines.length; i += 1) {
      if (SECTION_HEADING_RE.test(lines[i].line)) {
        stateEndIdx = i;
        break;
      }
    }
    for (let k = 0; k < markerIndices.length; k += 1) {
      const mi = markerIndices[k];
      if (mi <= stateIdx || mi >= stateEndIdx) {
        return blockedResume();
      }
      if (k > 0 && mi !== markerIndices[k - 1] + 1) {
        return blockedResume();
      }
    }
    anchorOffset = lines[markerIndices[0]].lineStart;
  } else if (firstHeadingIdx !== -1) {
    return blockedResume();
  }

  const treeRe = objectFormat === 'sha1' ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/;
  const itemStates = new Map();
  let anyV1 = false;
  let anyV2 = false;

  const getItem = (id) => {
    let st = itemStates.get(id);
    if (!st) {
      st = {
        item: id,
        v1Seen: false,
        v1Required: [],
        v1Gaps: [],
        v1BlockingReasons: [],
        v1EverBlocked: new Set(),
        v1Paused: false,
        v2Seen: false,
        lastEvent: 0,
        floor: null,
        floorRank: null,
        lastReason: null,
        outstanding: [],
        gaps: [],
        paused: false,
        authorityPending: false,
        criteria: new Map(),
      };
      itemStates.set(id, st);
    }
    return st;
  };

  for (const mi of markerIndices) {
    if (prevalidatedV3 && prevalidatedV3.has(mi)) {
      continue;
    }
    const { lineStart, line } = lines[mi];

    const v1m = V1_MARKER_RE.exec(line);
    if (v1m) {
      const [, ts, item, rawRequired, rawGaps, rawPaused] = v1m;
      if (!isValidTimestamp(ts) || !ITEM_ID_RE.test(item)) return blockedResume();
      const required = parseSortedList(rawRequired, V1_REQUIRED_CODES);
      const gaps = parseSortedList(rawGaps, V1_GAP_CODES);
      if (!required || !gaps) return blockedResume();
      const blockingReasons = required.filter((c) => V1_BLOCKING_REASONS.has(c));
      if (rawPaused === 'no' && blockingReasons.length > 0) return blockedResume();

      const st = getItem(item);
      if (st.v2Seen) return blockedResume();
      anyV1 = true;
      st.v1Seen = true;
      st.v1Required = required;
      st.v1Gaps = gaps;
      st.v1BlockingReasons = blockingReasons;
      for (const r of blockingReasons) st.v1EverBlocked.add(r);
      st.v1Paused = rawPaused === 'yes';
      if (st.v1Paused || blockingReasons.length > 0) {
        st.authorityPending = true;
      }
      continue;
    }

    const v2m = V2_MARKER_RE.exec(line);
    if (!v2m) {
      return blockedResume();
    }

    const [
      ,
      ts,
      item,
      rawCriterion,
      rawEvent,
      floor,
      reason,
      rawFailures,
      rawOutstanding,
      rawGaps,
      rawPaused,
      tree,
      prefix,
      outcome,
    ] = v2m;

    if (
      !isValidTimestamp(ts)
      || !ITEM_ID_RE.test(item)
      || !Object.prototype.hasOwnProperty.call(RISK_RANK, floor)
      || !V2_REASONS.has(reason)
      || !V2_OUTCOMES.has(outcome)
    ) {
      return blockedResume();
    }

    const criterion = parseNonNegInt(rawCriterion);
    const event = parsePosInt(rawEvent);
    const failures = parseNonNegInt(rawFailures);
    const outstanding = parseSortedList(rawOutstanding, V2_OUTSTANDING_CODES);
    const gaps = parseSortedList(rawGaps, V2_GAP_CODES);
    if (criterion === null || event === null || failures === null || !outstanding || !gaps) {
      return blockedResume();
    }

    const floorRank = RISK_RANK[floor];
    const isStrict = floorRank >= 2;
    if (!isStrict && gaps.includes('acceptance')) return blockedResume();
    if (isStrict && gaps.includes('specialization') && (rawPaused !== 'yes' || !outstanding.includes('specialization'))) {
      return blockedResume();
    }

    const st = getItem(item);
    if (event !== st.lastEvent + 1) return blockedResume();
    if (event > 1 && (reason === 'initial' || reason === 'lighter')) return blockedResume();
    if (st.v1Seen && event === 1) {
      if (reason === 'lighter' || outcome === 'passed') return blockedResume();
      if ((st.v1Paused || st.v1EverBlocked.size > 0) && rawPaused !== 'yes') {
        return blockedResume();
      }
      for (const reqCode of st.v1Required) {
        if (V1_CHECK_CODES.has(reqCode) && !outstanding.includes(reqCode)) {
          return blockedResume();
        }
      }
      for (const gapCode of st.v1Gaps) {
        if (!gaps.includes(gapCode) && !outstanding.includes(gapCode)) {
          return blockedResume();
        }
      }
    }

    if (st.floorRank !== null && floorRank < st.floorRank) {
      return blockedResume();
    }

    // Non-passed v2 events may never drop previously outstanding obligations.
    if (outcome !== 'passed') {
      for (const prevCode of st.outstanding) {
        if (!outstanding.includes(prevCode)) {
          return blockedResume();
        }
      }
    }

    let crit = st.criteria.get(criterion);
    if (!crit) {
      crit = {
        criterion,
        failures: 0,
        lastOutcome: null,
        hadFixedAfterFail: false,
        hadFixed: false,
        repeatedFailureTrigger: false,
        reopenedTrigger: false,
        proof: null,
        stale: false,
      };
      st.criteria.set(criterion, crit);
    }

    const expectedFailures = outcome === 'failed'
      ? crit.failures + 1
      : (outcome === 'passed' ? 0 : crit.failures);
    if (failures !== expectedFailures) return blockedResume();

    const repeatedTriggerNow = outcome === 'failed' && failures >= 2 && crit.hadFixedAfterFail;
    const reopenedTriggerNow = outcome === 'reopened';
    if (reopenedTriggerNow && !crit.hadFixed) {
      return blockedResume();
    }

    if (repeatedTriggerNow) {
      if (reason !== 'repeated' || rawPaused !== 'yes') return blockedResume();
      if (st.floorRank === null || floorRank < Math.min(st.floorRank + 1, 3)) return blockedResume();
    } else if (reopenedTriggerNow) {
      if (reason !== 'reopened' || rawPaused !== 'yes') return blockedResume();
      if (st.floorRank === null || floorRank < Math.min(st.floorRank + 1, 3)) return blockedResume();
    } else if (reason === 'repeated' || reason === 'reopened') {
      return blockedResume();
    }

    let proof = null;
    if (outcome === 'passed') {
      if (!treeRe.test(tree)) return blockedResume();
      const pm = PREFIX_RE.exec(prefix);
      if (!pm) return blockedResume();
      const prefixBytes = parseNonNegInt(pm[1]);
      const expectedPrefixBytes = lineStart - anchorOffset;
      if (prefixBytes !== expectedPrefixBytes) return blockedResume();
      const actualHash = createHash('sha256').update(rawBuf.subarray(anchorOffset, lineStart)).digest('hex');
      if (pm[2] !== actualHash) return blockedResume();
      proof = { tree, prefixBytes, prefixSha256: pm[2], event };

      // Check sibling criteria (including item-wide criterion 0) for unresolved state or tree drift.
      let anyOtherUnresolvedOrDrifted = false;
      for (const other of st.criteria.values()) {
        if (other.criterion === criterion) continue;
        if (other.proof !== null && other.proof.tree !== tree) {
          other.proof = null;
          other.stale = true;
        }
        if (other.lastOutcome !== 'passed' || other.proof === null || other.proof.tree !== tree) {
          anyOtherUnresolvedOrDrifted = true;
        }
      }
      if (criterion === 0 && anyOtherUnresolvedOrDrifted) {
        return blockedResume();
      }
      if (outstanding.length === 0 && anyOtherUnresolvedOrDrifted) {
        return blockedResume();
      }

      crit.hadFixedAfterFail = false;
      // Verification clears current triggers. A later reopening can still consume the fix once.
      crit.repeatedFailureTrigger = false;
      crit.reopenedTrigger = false;
      crit.stale = false;
    } else {
      if (tree !== 'none' || prefix !== 'none') return blockedResume();
      if (outcome === 'failed') {
        if (repeatedTriggerNow) {
          crit.repeatedFailureTrigger = true;
        }
        crit.hadFixedAfterFail = false;
        crit.hadFixed = false;
      } else if (outcome === 'fixed') {
        crit.hadFixed = true;
        if (crit.failures >= 1) crit.hadFixedAfterFail = true;
      } else if (outcome === 'reopened') {
        crit.reopenedTrigger = true;
        crit.hadFixed = false;
        crit.hadFixedAfterFail = false;
      }
      // A non-passed criterion event invalidates any earlier item-wide summary proof.
      if (criterion > 0) {
        const summaryCrit = st.criteria.get(0);
        if (summaryCrit && summaryCrit.proof !== null) {
          summaryCrit.proof = null;
          summaryCrit.stale = true;
        }
      }
    }

    crit.failures = failures;
    crit.lastOutcome = outcome;
    crit.proof = proof;

    anyV2 = true;
    st.v2Seen = true;
    st.lastEvent = event;
    st.floor = floor;
    st.floorRank = floorRank;
    st.lastReason = reason;
    st.outstanding = outstanding;
    st.gaps = gaps;
    st.paused = rawPaused === 'yes';

    if (
      st.paused
      || reason === 'authority'
      || reason === 'missing'
      || repeatedTriggerNow
      || reopenedTriggerNow
    ) {
      st.authorityPending = true;
    } else if (outcome === 'passed' && outstanding.length === 0) {
      st.authorityPending = false;
    }
  }

  const mode = anyV2 ? 'v2' : (anyV1 ? 'v1' : 'legacy');
  const items = [...itemStates.values()]
    .sort((a, b) => (a.item < b.item ? -1 : (a.item > b.item ? 1 : 0)))
    .map((st) => {
      const carriedV1 = st.v1Seen
        ? {
          required: [...st.v1Required],
          gaps: [...st.v1Gaps],
          blockingReasons: [...st.v1BlockingReasons],
          paused: st.v1Paused,
        }
        : null;
      if (!st.v2Seen) {
        return {
          item: st.item,
          version: 1,
          floor: null,
          bindingFloor: null,
          lastEvent: 0,
          lastReason: null,
          paused: st.v1Paused,
          authorityPending: st.v1Paused || st.v1EverBlocked.size > 0,
          outstanding: [...st.v1Required],
          gaps: [...st.v1Gaps],
          carriedV1,
          criteria: [],
        };
      }
      return {
        item: st.item,
        version: 2,
        floor: st.floor,
        bindingFloor: st.floor,
        lastEvent: st.lastEvent,
        lastReason: st.lastReason,
        paused: st.paused,
        authorityPending: st.authorityPending,
        outstanding: [...st.outstanding],
        gaps: [...st.gaps],
        carriedV1,
        criteria: [...st.criteria.values()]
          .sort((a, b) => a.criterion - b.criterion)
          .map((c) => ({
            criterion: c.criterion,
            failures: c.failures,
            lastOutcome: c.lastOutcome,
            repeatedFailureTrigger: c.repeatedFailureTrigger,
            reopenedTrigger: c.reopenedTrigger,
            proof: c.proof,
            stale: c.stale,
          })),
      };
    });

  return { version: 2, mode, items };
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
  if (argv[0] === 'resume-v2') {
    if (argv.length !== 2 || !OBJECT_FORMATS.has(argv[1])) {
      process.stderr.write(INVALID_MSG);
      process.exitCode = 2;
      return;
    }
    const rawBuf = await readStdinBounded(MAX_RESUME_BYTES);
    const result = rawBuf === null ? blockedResume() : evaluateResumeV2(argv[1], rawBuf);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.mode === 'blocked' ? 1 : 0;
    return;
  }

  const result = argv[0] === 'v2' ? evaluateV2(argv) : evaluatePolicy(argv);
  if (result === null) {
    process.stderr.write(INVALID_MSG);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.status === 'READY' ? 0 : 1;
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
