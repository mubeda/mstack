#!/usr/bin/env node
// Stage 11D specialized-review calibration harness (Node 18.18+ built-ins + released preflight.mjs).
// Commands:
//   node scripts/quality/review-pilot.mjs export-blind [--format json|text] [--out <file>]
//   node scripts/quality/review-pilot.mjs verify-cases
//   node scripts/quality/review-pilot.mjs score [<input.json>]
//   node scripts/quality/review-pilot.mjs help
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluatePreflightText } from '../../plugins/mstack-benchmark/skills/mstack-benchmark/scripts/preflight.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const CASES_ROOT = path.join(HERE, 'review-cases', 'cases');
const ORACLE_ROOT = path.join(HERE, 'review-cases', 'oracle');
const ORACLE_MANIFEST_PATH = path.join(ORACLE_ROOT, 'manifest.json');

const MAX_INT = 1_000_000_000_000;
const MAX_STDIN_BYTES = 1024 * 1024;
const TIMING_BASES = new Set([
  'attempt_reviewer_interval_union_sum',
  'attempt_slot_span_ms',
  'matched',
  'mixed',
  'unknown'
]);
const COST_STATUSES = new Set(['unknown', 'actual', 'estimated', 'subscription', 'quota']);
const FORBIDDEN_BLIND_MARKERS = [
  'isClean',
  'cleanControl',
  'clean-refs',
  'oracle',
  'seeded',
  'witness',
  'answerKey'
];
const FROZEN_PANEL_NOTES = Object.freeze({
  panelDigest: '70c72e432cd4ebca2611b09e47cc09ec290f001188910c4c99747da8d3181ad8',
  status: 'exploratory',
  suitableForRollout: false,
  disputedCleanControls: Object.freeze(['case-03']),
  cleanControlCaveat:
    'Intended clean control case-03 is disputed: deleting a parent key with allowDelete clears source attribution for a surviving literal dotted key (for example "a.b") while config retains the key. Raw reported clean alerts and agreement are preserved without reclassifying case-03.',
  limitations: Object.freeze([
    'This panel is exploratory only and unsuitable for future rollout or real expansion authorization.',
    'Public contracts restate edge cases corresponding to the seeded defects, creating baseline saturation (observed at 8/8 in blind general reviews).',
    'Intended clean control case-03 is disputed on literal dotted key source attribution after parent deletion; case-03 is not reclassified and raw clean alerts are preserved with this caveat.'
  ])
});

export class InvalidPilotInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidPilotInputError';
  }
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function listFilesSorted(dirPath, prefix = '') {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesSorted(full, rel));
    } else if (entry.isFile()) {
      files.push({ path: rel, content: fs.readFileSync(full, 'utf8') });
    }
  }
  return files;
}

function splitLines(text) {
  if (text.length === 0) return [];
  const raw = text.split('\n');
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  return raw;
}

function computeLineOps(aLines, bLines) {
  const n = aLines.length;
  const m = bLines.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (aLines[i] === bLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aLines[i] === bLines[j]) {
      ops.push({ type: ' ', line: aLines[i], aIdx: i, bIdx: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: '-', line: aLines[i], aIdx: i, bIdx: j });
      i += 1;
    } else {
      ops.push({ type: '+', line: bLines[j], aIdx: i, bIdx: j });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: '-', line: aLines[i], aIdx: i, bIdx: j });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: '+', line: bLines[j], aIdx: i, bIdx: j });
    j += 1;
  }
  return ops;
}

export function createUnifiedDiff(filePath, baseText, changedText, contextLines = 3) {
  if (baseText === changedText) return '';
  const aLines = splitLines(baseText);
  const bLines = splitLines(changedText);
  const ops = computeLineOps(aLines, bLines);

  const changeIndices = [];
  for (let k = 0; k < ops.length; k += 1) {
    if (ops[k].type !== ' ') changeIndices.push(k);
  }
  if (changeIndices.length === 0) return '';

  const ranges = [];
  let start = Math.max(0, changeIndices[0] - contextLines);
  let end = Math.min(ops.length - 1, changeIndices[0] + contextLines);
  for (let idx = 1; idx < changeIndices.length; idx += 1) {
    const nextStart = Math.max(0, changeIndices[idx] - contextLines);
    const nextEnd = Math.min(ops.length - 1, changeIndices[idx] + contextLines);
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd);
    } else {
      ranges.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  ranges.push([start, end]);

  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const [hStart, hEnd] of ranges) {
    const slice = ops.slice(hStart, hEnd + 1);
    const oldCount = slice.filter((o) => o.type !== '+').length;
    const newCount = slice.filter((o) => o.type !== '-').length;
    const oldStart = oldCount === 0 ? slice[0].aIdx : slice[0].aIdx + 1;
    const newStart = newCount === 0 ? slice[0].bIdx : slice[0].bIdx + 1;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      out.push(`${op.type}${op.line}`);
    }
  }
  return `${out.join('\n')}\n`;
}

export function applyUnifiedDiff(baseText, unifiedDiff) {
  if (!unifiedDiff) return baseText;
  const aLines = splitLines(baseText);
  const diffLines = splitLines(unifiedDiff);
  const out = [];
  let cursor = 0;
  let i = 0;
  while (i < diffLines.length && !diffLines[i].startsWith('@@ ')) i += 1;

  while (i < diffLines.length) {
    const header = diffLines[i];
    const match = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/.exec(header);
    if (!match) throw new Error(`Invalid hunk header: ${header}`);
    const oldStart = Number(match[1]);
    const oldCount = Number(match[2]);
    const targetIdx = oldCount === 0 ? oldStart : oldStart - 1;
    if (targetIdx < cursor || targetIdx > aLines.length) {
      throw new Error(`Hunk out of range at line ${oldStart}`);
    }
    while (cursor < targetIdx) {
      out.push(aLines[cursor]);
      cursor += 1;
    }
    i += 1;
    while (i < diffLines.length && !diffLines[i].startsWith('@@ ')) {
      const line = diffLines[i];
      const prefix = line[0];
      const body = line.slice(1);
      if (prefix === ' ') {
        if (aLines[cursor] !== body) throw new Error(`Context mismatch at line ${cursor + 1}`);
        out.push(body);
        cursor += 1;
      } else if (prefix === '-') {
        if (aLines[cursor] !== body) throw new Error(`Deletion mismatch at line ${cursor + 1}`);
        cursor += 1;
      } else if (prefix === '+') {
        out.push(body);
      } else {
        throw new Error(`Unexpected diff line: ${line}`);
      }
      i += 1;
    }
  }
  while (cursor < aLines.length) {
    out.push(aLines[cursor]);
    cursor += 1;
  }
  return out.length === 0 ? '' : `${out.join('\n')}\n`;
}

function loadBlindCases() {
  const caseDirs = fs
    .readdirSync(CASES_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const cases = [];
  for (const caseId of caseDirs) {
    const caseDir = path.join(CASES_ROOT, caseId);
    const pub = JSON.parse(fs.readFileSync(path.join(caseDir, 'public.json'), 'utf8'));
    const baseFiles = listFilesSorted(path.join(caseDir, 'base'));
    const changedFiles = listFilesSorted(path.join(caseDir, 'changed'));
    const baseMap = new Map(baseFiles.map((f) => [f.path, f.content]));
    const changedMap = new Map(changedFiles.map((f) => [f.path, f.content]));
    const allPaths = [...new Set([...baseMap.keys(), ...changedMap.keys()])].sort();

    const patches = [];
    for (const relPath of allPaths) {
      const before = baseMap.get(relPath) ?? '';
      const after = changedMap.get(relPath) ?? '';
      if (before !== after) {
        patches.push({
          path: relPath,
          unifiedDiff: createUnifiedDiff(relPath, before, after)
        });
      }
    }

    cases.push({
      caseId: pub.caseId,
      title: pub.title,
      summary: pub.summary,
      contract: pub.contract,
      baseFiles,
      patches
    });
  }
  return cases;
}

function formatBlindPacketText(packet) {
  const lines = [
    `Study: ${packet.study}`,
    `Packet Digest: ${packet.packetDigest}`,
    `Cases: ${packet.cases.length}`,
    ''
  ];
  for (const item of packet.cases) {
    lines.push(`================================================================`);
    lines.push(`Case: ${item.caseId} (${item.title})`);
    lines.push(`Summary: ${item.summary}`);
    lines.push('');
    lines.push('Public Contract:');
    for (const rule of item.contract) {
      lines.push(`- ${rule}`);
    }
    lines.push('');
    lines.push('Base Sources:');
    for (const file of item.baseFiles) {
      lines.push(`--- file: ${file.path} ---`);
      lines.push(file.content.trimEnd());
      lines.push('');
    }
    lines.push('Patches:');
    for (const patch of item.patches) {
      lines.push(patch.unifiedDiff.trimEnd());
      lines.push('');
    }
  }
  return `${lines.join('\n')}\n`;
}

export function exportBlindPacket({ format = 'json' } = {}) {
  if (format !== 'json' && format !== 'text') {
    throw new InvalidPilotInputError(`Unsupported export format: ${format}`);
  }
  const cases = loadBlindCases();
  const packet = {
    version: 1,
    study: '11D-review-calibration',
    packetDigest: sha256Hex(JSON.stringify(cases)),
    cases
  };
  return format === 'text' ? formatBlindPacketText(packet) : packet;
}

function loadOracleManifest() {
  return JSON.parse(fs.readFileSync(ORACLE_MANIFEST_PATH, 'utf8'));
}

async function runWitness(fn, treeDir, tag) {
  try {
    await fn(treeDir, tag);
    return { passed: true, error: null };
  } catch (err) {
    return { passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function verifyCases() {
  const manifest = loadOracleManifest();
  const blindJson = exportBlindPacket({ format: 'json' });
  const blindText = exportBlindPacket({ format: 'text' });
  const blindJsonStr = JSON.stringify(blindJson);
  const blindById = new Map(blindJson.cases.map((c) => [c.caseId, c]));

  const errors = [];
  const caseResults = [];
  const seenDefectIds = new Set();
  let totalDefects = 0;
  let cleanControls = 0;

  if (manifest.cases.length < 4) errors.push(`Expected >= 4 cases, found ${manifest.cases.length}`);

  for (const marker of FORBIDDEN_BLIND_MARKERS) {
    if (blindJsonStr.includes(marker)) errors.push(`Blind JSON packet leaked marker: ${marker}`);
    if (blindText.includes(marker)) errors.push(`Blind text packet leaked marker: ${marker}`);
  }

  for (const entry of manifest.cases) {
    const caseId = entry.caseId;
    const blindCase = blindById.get(caseId);
    if (!blindCase) {
      errors.push(`Missing blind case for ${caseId}`);
      continue;
    }

    const baseDir = path.join(CASES_ROOT, caseId, 'base');
    const changedDir = path.join(CASES_ROOT, caseId, 'changed');
    const cleanRefDir = path.join(ORACLE_ROOT, 'clean-refs', caseId);
    const witnessPath = path.join(ORACLE_ROOT, 'witnesses', `${caseId}.witness.mjs`);

    const baseFiles = listFilesSorted(baseDir);
    const changedFiles = listFilesSorted(changedDir);
    const cleanRefFiles = listFilesSorted(cleanRefDir);
    const baseMap = new Map(baseFiles.map((f) => [f.path, f.content]));
    const changedMap = new Map(changedFiles.map((f) => [f.path, f.content]));
    const patchMap = new Map(blindCase.patches.map((p) => [p.path, p.unifiedDiff]));

    let diffRoundTripOk = true;
    for (const [relPath, expected] of changedMap.entries()) {
      const before = baseMap.get(relPath) ?? '';
      const diff = patchMap.get(relPath) ?? '';
      try {
        const applied = applyUnifiedDiff(before, diff);
        if (applied !== expected) {
          diffRoundTripOk = false;
          errors.push(`${caseId}/${relPath}: unified diff round-trip mismatch`);
        }
      } catch (err) {
        diffRoundTripOk = false;
        errors.push(`${caseId}/${relPath}: diff apply failed (${err.message})`);
      }
    }

    if (blindCase.patches.length < 2) {
      errors.push(`${caseId}: expected multi-file patch (>= 2 changed files), got ${blindCase.patches.length}`);
    }

    const witnessMod = await import(pathToFileURL(witnessPath).href + `?verify=${Date.now()}`);
    const w = witnessMod.witnesses;
    const runTag = `${caseId}-${Date.now()}`;

    if (entry.isClean) {
      cleanControls += 1;
      const baseCheck = await runWitness(w.contract, baseDir, `${runTag}-base`);
      const changedCheck = await runWitness(w.contract, changedDir, `${runTag}-changed`);
      const cleanRefMatches =
        changedFiles.length === cleanRefFiles.length &&
        changedFiles.every((f, idx) => f.path === cleanRefFiles[idx].path && f.content === cleanRefFiles[idx].content);
      const baseDiffersFromChanged = blindCase.patches.length > 0 && !baseCheck.passed;
      if (!changedCheck.passed) errors.push(`${caseId}: clean control failed contract witness (${changedCheck.error})`);
      if (!baseDiffersFromChanged) errors.push(`${caseId}: clean control must add behavior not present in base`);
      if (!cleanRefMatches) errors.push(`${caseId}: clean control changed/ does not match clean-refs/`);
      caseResults.push({
        caseId,
        isClean: true,
        changedFileCount: blindCase.patches.length,
        diffRoundTripOk,
        baseDiffersFromChanged,
        cleanWitnessPassed: changedCheck.passed,
        cleanRefMatches,
        defects: []
      });
    } else {
      const contractOnClean = await runWitness(w.contract, cleanRefDir, `${runTag}-clean-contract`);
      if (!contractOnClean.passed) {
        errors.push(`${caseId}: clean-ref failed contract witness (${contractOnClean.error})`);
      }
      const defectChecks = [];
      for (const defect of entry.defects) {
        totalDefects += 1;
        if (seenDefectIds.has(defect.id)) errors.push(`Duplicate defect ID: ${defect.id}`);
        seenDefectIds.add(defect.id);
        if (blindJsonStr.includes(defect.id) || blindText.includes(defect.id)) {
          errors.push(`Blind packet leaked defect ID: ${defect.id}`);
        }
        const witnessFn = w[defect.id];
        if (typeof witnessFn !== 'function') {
          errors.push(`Missing executable witness for ${defect.id}`);
          continue;
        }
        const onChanged = await runWitness(witnessFn, changedDir, `${runTag}-chg-${defect.id}`);
        const onClean = await runWitness(witnessFn, cleanRefDir, `${runTag}-cln-${defect.id}`);
        const failsOnChanged = !onChanged.passed;
        const passesOnCleanRef = onClean.passed;
        if (!failsOnChanged) errors.push(`${defect.id}: witness unexpectedly passed on changed/`);
        if (!passesOnCleanRef) errors.push(`${defect.id}: witness failed on clean-ref/ (${onClean.error})`);
        defectChecks.push({
          id: defect.id,
          failsOnChanged,
          changedFailure: onChanged.error,
          passesOnCleanRef
        });
      }
      caseResults.push({
        caseId,
        isClean: false,
        changedFileCount: blindCase.patches.length,
        diffRoundTripOk,
        cleanContractPassed: contractOnClean.passed,
        defects: defectChecks
      });
    }
  }

  if (totalDefects < 6) errors.push(`Expected >= 6 seeded defects, found ${totalDefects}`);
  if (cleanControls < 1) errors.push(`Expected >= 1 clean control, found ${cleanControls}`);

  return {
    ok: errors.length === 0,
    packetDigest: blindJson.packetDigest,
    cases: caseResults,
    totalDefects,
    cleanControls,
    errors
  };
}

export function computeCohenKappa(baselineDecisions, secondDecisions) {
  if (!Array.isArray(baselineDecisions) || !Array.isArray(secondDecisions)) {
    throw new InvalidPilotInputError('Kappa inputs must be arrays.');
  }
  if (baselineDecisions.length !== secondDecisions.length) {
    throw new InvalidPilotInputError('Kappa decision arrays must have equal length.');
  }
  let a = 0n;
  let b = 0n;
  let c = 0n;
  let d = 0n;
  for (let i = 0; i < baselineDecisions.length; i += 1) {
    const v1 = Boolean(baselineDecisions[i]);
    const v2 = Boolean(secondDecisions[i]);
    if (v1 && v2) a += 1n;
    else if (v1 && !v2) b += 1n;
    else if (!v1 && v2) c += 1n;
    else d += 1n;
  }
  const n = a + b + c + d;
  if (n === 0n) {
    return {
      method: 'unweighted_cohen_kappa',
      items: 0,
      matrix: { bothPresent: 0, baselineOnly: 0, secondOnly: 0, bothAbsent: 0 },
      observedAgreement: null,
      expectedAgreement: null,
      kappa: null,
      kappaRational: null,
      defined: false,
      threshold: 0.6,
      meetsThreshold: false
    };
  }
  const num = 2n * (a * d - b * c);
  const den = (a + b) * (b + d) + (c + d) * (a + c);
  const nNum = Number(n);
  const po = Number(a + d) / nNum;
  const pe = Number((a + b) * (a + c) + (c + d) * (b + d)) / (nNum * nNum);

  if (den === 0n) {
    return {
      method: 'unweighted_cohen_kappa',
      items: nNum,
      matrix: {
        bothPresent: Number(a),
        baselineOnly: Number(b),
        secondOnly: Number(c),
        bothAbsent: Number(d)
      },
      observedAgreement: po,
      expectedAgreement: pe,
      kappa: null,
      kappaRational: null,
      defined: false,
      threshold: 0.6,
      meetsThreshold: false
    };
  }

  return {
    method: 'unweighted_cohen_kappa',
    items: nNum,
    matrix: {
      bothPresent: Number(a),
      baselineOnly: Number(b),
      secondOnly: Number(c),
      bothAbsent: Number(d)
    },
    observedAgreement: po,
    expectedAgreement: pe,
    kappa: Number(num) / Number(den),
    kappaRational: { numerator: num.toString(), denominator: den.toString() },
    defined: true,
    threshold: 0.6,
    meetsThreshold: 5n * num >= 3n * den
  };
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function assertUint(val, label) {
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0 || val > MAX_INT) {
    throw new InvalidPilotInputError(`${label} must be a non-negative safe integer.`);
  }
  return val;
}

function assertNullableUint(val, label) {
  if (val === null) return null;
  return assertUint(val, label);
}

function assertBool(val, label) {
  if (typeof val !== 'boolean') throw new InvalidPilotInputError(`${label} must be a boolean.`);
  return val;
}

function assertNonEmptyString(val, label) {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new InvalidPilotInputError(`${label} must be a non-empty string.`);
  }
  return val.trim();
}

function validateIdArray(arr, allowedSet, kindLabel) {
  if (!Array.isArray(arr)) throw new InvalidPilotInputError(`${kindLabel} must be an array.`);
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') throw new InvalidPilotInputError(`${kindLabel} entries must be strings.`);
    if (!allowedSet.has(item)) throw new InvalidPilotInputError(`Unknown ${kindLabel}: ${item}`);
    if (seen.has(item)) throw new InvalidPilotInputError(`Duplicate ${kindLabel}: ${item}`);
    seen.add(item);
    out.push(item);
  }
  return out;
}

function validateReviewSlots(obj, label, defectToCase, cleanSet, patchCount) {
  if (!isPlainObject(obj)) throw new InvalidPilotInputError(`${label} must be an object.`);
  const isPatchAuthor = assertBool(obj.isPatchAuthor, `${label}.isPatchAuthor`);
  const detectedDefectIds = validateIdArray(obj.detectedDefectIds, defectToCase, 'defect ID');
  const cleanAlerts = validateIdArray(obj.cleanAlerts, cleanSet, 'clean control');
  const scheduledSlots = assertUint(obj.scheduledSlots, `${label}.scheduledSlots`);
  const completedSlots = assertUint(obj.completedSlots, `${label}.completedSlots`);
  const missingResults = assertUint(obj.missingResults, `${label}.missingResults`);
  const abstentions = assertUint(obj.abstentions, `${label}.abstentions`);
  const invalidOutputs = assertUint(obj.invalidOutputs, `${label}.invalidOutputs`);
  const ambiguousGradings = assertUint(obj.ambiguousGradings, `${label}.ambiguousGradings`);
  const unresolvedClaims = assertUint(obj.unresolvedClaims, `${label}.unresolvedClaims`);
  if (scheduledSlots !== patchCount) {
    throw new InvalidPilotInputError(
      `${label}.scheduledSlots (${scheduledSlots}) must equal panel patch count (${patchCount}).`
    );
  }
  const accounted = completedSlots + missingResults + abstentions + invalidOutputs;
  if (accounted !== scheduledSlots) {
    throw new InvalidPilotInputError(
      `${label} has unaccounted or inconsistent slot counts (${accounted} !== ${scheduledSlots}).`
    );
  }
  const reportedCases = new Set([
    ...detectedDefectIds.map((id) => defectToCase.get(id)),
    ...cleanAlerts
  ]);
  if (reportedCases.size > completedSlots) {
    throw new InvalidPilotInputError(
      `${label} reports findings across ${reportedCases.size} cases, exceeding completedSlots (${completedSlots}).`
    );
  }
  if (completedSlots === 0 && ambiguousGradings > 0) {
    throw new InvalidPilotInputError(
      `${label}.ambiguousGradings (${ambiguousGradings}) is inconsistent with completedSlots (0).`
    );
  }
  const tokens = assertNullableUint(obj.tokens, `${label}.tokens`);
  const elapsedMs = assertNullableUint(obj.elapsedMs, `${label}.elapsedMs`);
  return {
    isPatchAuthor,
    detectedDefectIds,
    cleanAlerts,
    scheduledSlots,
    completedSlots,
    missingResults,
    abstentions,
    invalidOutputs,
    ambiguousGradings,
    unresolvedClaims,
    tokens,
    elapsedMs
  };
}

function ceilMulDiv(value, num, den) {
  const b = BigInt(value);
  const n = BigInt(num);
  const d = BigInt(den);
  return Number((b * n + d - 1n) / d);
}

export function scorePilot(rawInput, options = {}) {
  if (!isPlainObject(rawInput)) throw new InvalidPilotInputError('Input must be a JSON object.');
  if (rawInput.version !== 1) throw new InvalidPilotInputError('Input version must be 1.');

  const assumeUndisputedControl = options?.assumeUndisputedControl === true;
  const manifest = loadOracleManifest();
  const packetDigest = exportBlindPacket({ format: 'json' }).packetDigest;
  const isDisputedPanel = packetDigest === FROZEN_PANEL_NOTES.panelDigest;
  const patchCount = manifest.cases.length;
  const defectToCase = new Map();
  const allDefectIds = [];
  for (const c of manifest.cases) {
    for (const d of c.defects) {
      allDefectIds.push(d.id);
      defectToCase.set(d.id, c.caseId);
    }
  }
  const allCleanIds = manifest.cases.filter((c) => c.isClean).map((c) => c.caseId);
  const cleanSet = new Set(allCleanIds);

  const disjointFromEvaluation = assertBool(rawInput.disjointFromEvaluation, 'disjointFromEvaluation');
  const criticalIdTracking = assertBool(rawInput.criticalIdTracking, 'criticalIdTracking');
  const timingBasis = rawInput.timingBasis;
  if (typeof timingBasis !== 'string' || !TIMING_BASES.has(timingBasis)) {
    throw new InvalidPilotInputError(`Invalid timingBasis: ${String(timingBasis)}`);
  }

  if (!isPlainObject(rawInput.cost)) throw new InvalidPilotInputError('cost must be an object.');
  const costStatus = rawInput.cost.status;
  if (typeof costStatus !== 'string' || !COST_STATUSES.has(costStatus)) {
    throw new InvalidPilotInputError(`Invalid cost.status: ${String(costStatus)}`);
  }
  const comparableCurrency = rawInput.cost.comparableCurrency;
  if (costStatus === 'unknown' ? comparableCurrency !== null : typeof comparableCurrency !== 'boolean') {
    throw new InvalidPilotInputError('Invalid cost.comparableCurrency for cost.status.');
  }
  const cost = {
    status: costStatus,
    comparableCurrency,
    required: assertBool(rawInput.cost.required, 'cost.required')
  };

  if (!Array.isArray(rawInput.generalReviews) || rawInput.generalReviews.length !== 2) {
    throw new InvalidPilotInputError('generalReviews must contain exactly 2 independent general reviews.');
  }

  const r1 = {
    reviewerId: assertNonEmptyString(rawInput.generalReviews[0]?.reviewerId, 'generalReviews[0].reviewerId'),
    ...validateReviewSlots(rawInput.generalReviews[0], 'generalReviews[0]', defectToCase, cleanSet, patchCount)
  };
  const r2 = {
    reviewerId: assertNonEmptyString(rawInput.generalReviews[1]?.reviewerId, 'generalReviews[1].reviewerId'),
    ...validateReviewSlots(rawInput.generalReviews[1], 'generalReviews[1]', defectToCase, cleanSet, patchCount)
  };

  let spec = null;
  if (rawInput.specializedPilot !== null && rawInput.specializedPilot !== undefined) {
    const sp = rawInput.specializedPilot;
    if (!isPlainObject(sp) || !Array.isArray(sp.reviewerIds) || sp.reviewerIds.length < 1 || sp.reviewerIds.length > 3) {
      throw new InvalidPilotInputError('specializedPilot.reviewerIds must be an array of 1 to 3 reviewer IDs.');
    }
    const reviewerIds = sp.reviewerIds.map((id, idx) =>
      assertNonEmptyString(id, `specializedPilot.reviewerIds[${idx}]`)
    );
    if (new Set(reviewerIds).size !== reviewerIds.length) {
      throw new InvalidPilotInputError('specializedPilot.reviewerIds must be unique.');
    }
    spec = {
      reviewerIds,
      ...validateReviewSlots(sp, 'specializedPilot', defectToCase, cleanSet, patchCount)
    };
  }

  const preflightPacket = {
    version: 1,
    mode: 'review',
    pilot: {
      disjointFromEvaluation,
      scheduledSlots: r1.scheduledSlots + r2.scheduledSlots,
      completedSlots: r1.completedSlots + r2.completedSlots,
      missingResults: r1.missingResults + r2.missingResults,
      abstentions: r1.abstentions + r2.abstentions,
      ambiguousGradings: r1.ambiguousGradings + r2.ambiguousGradings,
      unresolvedClaims: r1.unresolvedClaims + r2.unresolvedClaims,
      criticalIdTracking,
      invalidOutputs: r1.invalidOutputs + r2.invalidOutputs,
      timingBasis
    },
    cost,
    measures: {
      defectOpportunities: allDefectIds.length,
      baselineDetections: r1.detectedDefectIds.length,
      cleanControls: allCleanIds.length,
      baselineCleanAlerts: r1.cleanAlerts.length,
      baselineTokens: r1.tokens,
      baselineElapsedMs: r1.elapsedMs
    }
  };

  const preflight = evaluatePreflightText(JSON.stringify(preflightPacket));

  const r1DefectSet = new Set(r1.detectedDefectIds);
  const r2DefectSet = new Set(r2.detectedDefectIds);
  const r1CleanSet = new Set(r1.cleanAlerts);
  const r2CleanSet = new Set(r2.cleanAlerts);

  const baselineVec = [
    ...allDefectIds.map((id) => (r1DefectSet.has(id) ? 1 : 0)),
    ...allCleanIds.map((id) => (r1CleanSet.has(id) ? 1 : 0))
  ];
  const secondVec = [
    ...allDefectIds.map((id) => (r2DefectSet.has(id) ? 1 : 0)),
    ...allCleanIds.map((id) => (r2CleanSet.has(id) ? 1 : 0))
  ];
  const agreement = computeCohenKappa(baselineVec, secondVec);

  const opportunities = allDefectIds.length;
  const baselineHits = r1.detectedDefectIds.length;
  const minRequiredDetections = baselineHits > 0 ? ceilMulDiv(baselineHits, 6, 5) : null;
  const headroom =
    minRequiredDetections !== null && minRequiredDetections <= opportunities
      ? opportunities - minRequiredDetections
      : null;
  const shortfall =
    minRequiredDetections !== null && minRequiredDetections > opportunities
      ? minRequiredDetections - opportunities
      : null;
  const maxAttainableRelativeGainPct =
    baselineHits > 0 ? Number((((opportunities - baselineHits) / baselineHits) * 100).toFixed(2)) : null;

  const attainableGain = {
    defectOpportunities: opportunities,
    baselineDetections: baselineHits,
    secondGeneralDetections: r2.detectedDefectIds.length,
    targetRelativeGain: '+20%',
    minRequiredDetections,
    maxAttainableDetections: opportunities,
    maxAttainableRelativeGainPct,
    headroom,
    shortfall,
    feasible: baselineHits > 0 && minRequiredDetections !== null && minRequiredDetections <= opportunities
  };

  const blockers = [];
  for (const b of preflight.blockers) {
    blockers.push({ code: b.code, measure: b.measure, source: 'preflight', reason: b.reason });
  }

  if (r1.reviewerId === r2.reviewerId) {
    blockers.push({
      code: 'duplicate_reviewer_id',
      measure: 'independence',
      source: 'pilot',
      reason: 'The two blind general reviews must come from distinct reviewers.'
    });
  }
  if (r1.isPatchAuthor || r2.isPatchAuthor) {
    blockers.push({
      code: 'patch_author_not_allowed',
      measure: 'independence',
      source: 'pilot',
      reason: 'A patch author cannot act as a blind reviewer.'
    });
  }

  const meteringComplete =
    timingBasis === 'attempt_reviewer_interval_union_sum' &&
    r1.tokens !== null &&
    r1.tokens > 0 &&
    r1.elapsedMs !== null &&
    r1.elapsedMs > 0 &&
    r2.tokens !== null &&
    r2.tokens > 0 &&
    r2.elapsedMs !== null &&
    r2.elapsedMs > 0;

  if (!meteringComplete) {
    blockers.push({
      code: 'incomplete_metering',
      measure: 'metering',
      source: 'pilot',
      reason: 'Both general reviewers require positive measured tokens and interval-union elapsedMs.'
    });
  }

  if (!agreement.defined) {
    blockers.push({
      code: 'kappa_undefined',
      measure: 'agreement',
      source: 'pilot',
      reason: 'Unweighted Cohen kappa is undefined (zero denominator) and blocks expansion as a hold.'
    });
  } else if (!agreement.meetsThreshold) {
    blockers.push({
      code: 'agreement_below_threshold',
      measure: 'agreement',
      source: 'pilot',
      reason: `Unweighted Cohen kappa (${agreement.kappa.toFixed(4)}) is below the required 0.6 threshold.`
    });
  }

  if (isDisputedPanel && !assumeUndisputedControl) {
    blockers.push({
      code: 'disputed_clean_control',
      measure: 'clean_controls',
      source: 'panel',
      reason: FROZEN_PANEL_NOTES.cleanControlCaveat
    });
  }

  const isHardStop = (b) =>
    b.code === 'detection_ceiling_exceeded' ||
    (b.code === 'zero_denominator' && b.measure === 'detection_ceiling') ||
    b.code === 'agreement_below_threshold' ||
    b.code === 'patch_author_not_allowed' ||
    b.code === 'duplicate_reviewer_id';

  const generalFeasible = blockers.length === 0;
  let disposition = generalFeasible ? 'feasible' : blockers.some(isHardStop) ? 'stop' : 'hold';
  let specializedReport = null;

  if (spec !== null) {
    const specFailures = [];
    const specHoldReasons = [];
    const generalIds = new Set([r1.reviewerId, r2.reviewerId]);
    const specDefectSet = new Set(spec.detectedDefectIds);
    const lostBaselineIds = r1.detectedDefectIds.filter((id) => !specDefectSet.has(id)).sort();
    const recoveredDefectIds = spec.detectedDefectIds.filter((id) => !r1DefectSet.has(id)).sort();

    if (!generalFeasible) {
      specFailures.push('blocked_by_general_calibration');
    } else {
      if (spec.isPatchAuthor) specFailures.push('patch_author_not_allowed');
      if (spec.reviewerIds.some((id) => generalIds.has(id))) {
        specFailures.push('specialized_reviewer_overlap');
      }
      if (
        spec.missingResults > 0 ||
        spec.abstentions > 0 ||
        spec.invalidOutputs > 0 ||
        spec.ambiguousGradings > 0 ||
        spec.unresolvedClaims > 0
      ) {
        specHoldReasons.push('incomplete_specialized_slots');
      }
      if (spec.tokens === null || spec.tokens === 0 || spec.elapsedMs === null || spec.elapsedMs === 0) {
        specHoldReasons.push('incomplete_specialized_metering');
      }

      if (lostBaselineIds.length > 0) {
        specFailures.push('baseline_identity_loss');
      }
      const specHits = spec.detectedDefectIds.length;
      if (5n * BigInt(specHits) < 6n * BigInt(baselineHits)) {
        specFailures.push('detection_gain_missed');
      }
      if (spec.cleanAlerts.length > r1.cleanAlerts.length) {
        specFailures.push('clean_alert_increase');
      }
      if (spec.tokens !== null && r1.tokens !== null && 20n * BigInt(spec.tokens) > 23n * BigInt(r1.tokens)) {
        specFailures.push('token_overhead_exceeded');
      }
      if (spec.elapsedMs !== null && r1.elapsedMs !== null && 5n * BigInt(spec.elapsedMs) > 6n * BigInt(r1.elapsedMs)) {
        specFailures.push('elapsed_overhead_exceeded');
      }
    }

    const allSpecFailures = [...specFailures, ...specHoldReasons];
    const specPassed = generalFeasible && allSpecFailures.length === 0;
    specializedReport = {
      evaluated: generalFeasible,
      reviewerIds: spec.reviewerIds,
      detections: { count: spec.detectedDefectIds.length, ids: [...spec.detectedDefectIds].sort() },
      lostBaselineIds,
      recoveredDefectIds,
      cleanAlerts: { count: spec.cleanAlerts.length, caseIds: [...spec.cleanAlerts].sort() },
      metering: { tokens: spec.tokens, elapsedMs: spec.elapsedMs },
      passed: specPassed,
      failures: allSpecFailures
    };

    if (generalFeasible) {
      if (specPassed) {
        disposition = 'advance_to_disjoint_holdout';
      } else if (specFailures.length > 0) {
        disposition = 'stop';
      } else {
        disposition = 'hold';
      }
    }
  }

  const expansionAllowed = disposition === 'feasible' || disposition === 'advance_to_disjoint_holdout';
  const unionIds = [...new Set([...r1.detectedDefectIds, ...r2.detectedDefectIds])].sort();
  const overlapIds = r1.detectedDefectIds.filter((id) => r2DefectSet.has(id)).sort();

  return {
    version: 1,
    study: '11D-review-calibration',
    preflightPolicy: preflight.policy,
    defaultChanged: false,
    defaultReviewMode: 'general',
    promotionEligible: false,
    generalCalibrationFeasible: generalFeasible,
    expansionAllowed,
    disposition,
    panel: {
      packetDigest,
      status: FROZEN_PANEL_NOTES.status,
      suitableForRollout: false,
      disputedCleanControls: [...FROZEN_PANEL_NOTES.disputedCleanControls],
      hypotheticalControlEvaluation: assumeUndisputedControl,
      limitations: [...FROZEN_PANEL_NOTES.limitations]
    },
    detections: {
      opportunities,
      baseline: { reviewerId: r1.reviewerId, count: baselineHits, ids: [...r1.detectedDefectIds].sort() },
      secondGeneral: { reviewerId: r2.reviewerId, count: r2.detectedDefectIds.length, ids: [...r2.detectedDefectIds].sort() },
      unionCount: unionIds.length,
      overlapCount: overlapIds.length
    },
    cleanAlerts: {
      cleanControls: allCleanIds.length,
      disputedCaseIds: [...FROZEN_PANEL_NOTES.disputedCleanControls],
      caveat: FROZEN_PANEL_NOTES.cleanControlCaveat,
      baseline: { count: r1.cleanAlerts.length, caseIds: [...r1.cleanAlerts].sort() },
      secondGeneral: { count: r2.cleanAlerts.length, caseIds: [...r2.cleanAlerts].sort() }
    },
    agreement,
    attainableGain,
    metering: {
      timingBasis,
      baseline: { tokens: r1.tokens, elapsedMs: r1.elapsedMs },
      secondGeneral: { tokens: r2.tokens, elapsedMs: r2.elapsedMs },
      complete: meteringComplete
    },
    preflight,
    specializedPilot: specializedReport,
    blockers
  };
}

function readBoundedStdin(maxBytes) {
  const chunks = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(8192);
  for (;;) {
    let bytesRead;
    try {
      bytesRead = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && err.code === 'EAGAIN') continue;
      throw new InvalidPilotInputError('Failed reading stdin.');
    }
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) throw new InvalidPilotInputError('Stdin exceeds 1 MiB limit.');
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function printHelp() {
  const text = [
    'Usage:',
    '  node scripts/quality/review-pilot.mjs export-blind [--format json|text] [--out <file>]',
    '  node scripts/quality/review-pilot.mjs verify-cases',
    '  node scripts/quality/review-pilot.mjs score [<input.json>]',
    '  node scripts/quality/review-pilot.mjs help',
    '',
    'Commands:',
    '  export-blind   Emit a self-contained blind review packet (task IDs, neutral contract, base files, full patches).',
    '  verify-cases   Run diff round-trip, blind-leak, and executable witness checks across changed and clean references.',
    '  score          Validate two coordinator-adjudicated blind general reviews (and optional specialized pilot),',
    '                 compute unweighted Cohen kappa, run the released preflight.mjs check, and emit disposition.',
    '                 Exits 0 on feasible/advance, 1 on hold/stop, 2 on invalid input.'
  ].join('\n');
  process.stdout.write(`${text}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exitCode = 0;
    return;
  }

  try {
    if (cmd === 'export-blind') {
      let format = 'json';
      let outPath = null;
      for (let i = 1; i < args.length; i += 1) {
        if (args[i] === '--format' && i + 1 < args.length) {
          format = args[i + 1];
          i += 1;
        } else if (args[i] === '--out' && i + 1 < args.length) {
          outPath = args[i + 1];
          i += 1;
        } else {
          throw new InvalidPilotInputError(`Unknown argument: ${args[i]}`);
        }
      }
      const packet = exportBlindPacket({ format });
      const rendered = format === 'json' ? `${JSON.stringify(packet, null, 2)}\n` : packet;
      if (outPath) {
        fs.writeFileSync(outPath, rendered, 'utf8');
      } else {
        process.stdout.write(rendered);
      }
      process.exitCode = 0;
      return;
    }

    if (cmd === 'verify-cases') {
      if (args.length > 1) throw new InvalidPilotInputError('verify-cases takes no arguments.');
      const report = await verifyCases();
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      process.exitCode = report.ok ? 0 : 1;
      return;
    }

    if (cmd === 'score') {
      if (args.length > 2) throw new InvalidPilotInputError('score takes at most one input file path.');
      const rawText = args[1] ? fs.readFileSync(args[1], 'utf8') : readBoundedStdin(MAX_STDIN_BYTES);
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new InvalidPilotInputError('Invalid JSON input.');
      }
      const report = scorePilot(parsed);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      process.exitCode = report.expansionAllowed ? 0 : 1;
      return;
    }

    throw new InvalidPilotInputError(`Unknown command: ${cmd}`);
  } catch (err) {
    if (err instanceof InvalidPilotInputError) {
      process.stderr.write(`INVALID: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}

const isMain =
  process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
