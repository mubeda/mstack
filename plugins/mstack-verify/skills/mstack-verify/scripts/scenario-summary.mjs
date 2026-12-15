#!/usr/bin/env node
// Deterministic scenario-verdict aggregation and plan-folder probe (read-only, Node.js built-ins only).
//   node <skill-folder>/scripts/scenario-summary.mjs --probe <folder>
//   node <skill-folder>/scripts/scenario-summary.mjs < input.json
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = [
  'usage:',
  '  node <skill-folder>/scripts/scenario-summary.mjs --probe <folder>',
  '  node <skill-folder>/scripts/scenario-summary.mjs   (reads one JSON object from stdin)',
].join('\n');

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const VALID_STATUSES = new Set(['PASS', 'ISSUES', 'BLOCKED']);
const ROOT_KEYS = ['coverage', 'integratedTasks', 'otherStatuses', 'scenarios', 'version'];
const COVERAGE_KEYS = ['assignments', 'blocked', 'dropped', 'errors', 'exclusions', 'inventory', 'missing', 'mode'];
const EXCLUSION_KEYS = ['approval', 'date', 'id', 'reason'];
const INTEGRATED_TASK_KEYS = ['commit', 'id'];
const SCENARIO_KEYS = ['id', 'status'];

const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function hasExactKeys(obj, expectedSorted) {
  if (!isPlainObject(obj)) return false;
  const keys = Object.keys(obj).sort(cmpAscii);
  if (keys.length !== expectedSorted.length) return false;
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] !== expectedSorted[i]) return false;
  }
  return true;
}

function parseCanonicalPositiveInt(raw) {
  if (typeof raw !== 'string') return { ok: false };
  const s = raw.trim();
  if (!/^[1-9]\d*$/.test(s)) return { ok: false };
  if (BigInt(s) > MAX_SAFE) return { ok: false };
  return { ok: true, value: Number(s) };
}

function isCanonicalScenarioId(raw) {
  if (typeof raw !== 'string') return false;
  const m = raw.match(/^R([1-9]\d*)-S([1-9]\d*)$/);
  if (!m) return false;
  return parseCanonicalPositiveInt(m[1]).ok && parseCanonicalPositiveInt(m[2]).ok;
}

function isCanonicalTaskId(raw) {
  if (typeof raw !== 'string') return false;
  const m = raw.match(/^([1-9]\d*)\.([1-9]\d*)$/);
  if (!m) return false;
  return parseCanonicalPositiveInt(m[1]).ok && parseCanonicalPositiveInt(m[2]).ok;
}

function isFullCommitHash(raw) {
  return typeof raw === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(raw);
}

function isValidCalendarDate(raw) {
  if (typeof raw !== 'string') return false;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function isCanonicalDecisionId(raw) {
  if (typeof raw !== 'string') return false;
  const m = raw.match(/^P([1-9]\d*)$/);
  if (!m) return false;
  return parseCanonicalPositiveInt(m[1]).ok;
}

// --- Probe mode (--probe <folder>) ---

function stripFences(text) {
  const lines = text.split(/\r?\n/);
  const visible = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    if (!fence) {
      const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (open) {
        const ch = open[1][0];
        const info = open[2];
        if (!(ch === '`' && info.includes('`'))) {
          fence = { char: ch, len: open[1].length, startLine: lineNum };
          continue;
        }
      }
      visible.push({ line, lineNum });
    } else {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null;
        continue;
      }
    }
  }
  return { visible, unclosedFenceLine: fence ? fence.startLine : null };
}

function splitTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed.slice(1, -1).split('|').map((c) => c.trim());
}

function isSeparatorRow(cells, expectedCols) {
  if (!cells || cells.length !== expectedCols) return false;
  return cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function readInFolder(realDir, relPath) {
  if (!relPath || isAbsolute(relPath)) return { exists: true, unreadable: true };
  const normalized = relPath.replace(/\\/g, '/');
  const candidate = resolve(realDir, normalized);
  const rel = relative(realDir, candidate);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return { exists: true, unreadable: true };
  }
  if (!existsSync(candidate)) {
    return { exists: false, unreadable: false };
  }
  try {
    const realCandidate = realpathSync(candidate);
    const realRel = relative(realDir, realCandidate);
    if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
      return { exists: true, unreadable: true };
    }
    if (!statSync(realCandidate).isFile()) {
      return { exists: true, unreadable: true };
    }
    return { exists: true, unreadable: false, text: readFileSync(realCandidate, 'utf8') };
  } catch {
    return { exists: true, unreadable: true };
  }
}

function phaseHasTaskScenarioSignal(text) {
  const { visible, unclosedFenceLine } = stripFences(text);
  let inTask = false;
  let inMetadata = false;
  for (const { line } of visible) {
    if (/^### Task (\d+)\.(\d+):[ \t]+(\S.*)$/.test(line)) {
      inTask = true;
      inMetadata = true;
      continue;
    }
    if (!inTask) continue;
    if (/^#{1,6}[ \t]+/.test(line)) {
      if (/^#{1,6}[ \t]+Steps[ \t]*$/i.test(line)) {
        inMetadata = false;
      } else {
        inTask = false;
        inMetadata = false;
      }
      continue;
    }
    if (/^Steps[ \t]*$/i.test(line) || /^\d+\.\s*\[[ x]\]/.test(line.trim())) {
      inMetadata = false;
      continue;
    }
    if (!inMetadata) continue;
    if (/^- Scenarios:[ \t]*(.*)$/.test(line)) {
      return { found: true, unclosedFenceLine };
    }
  }
  return { found: false, unclosedFenceLine };
}

export function probePlanFolder(folder) {
  let realDir;
  try {
    if (!existsSync(folder)) return { state: 'unreadable', exitCode: 1 };
    realDir = realpathSync(resolve(folder));
    if (!statSync(realDir).isDirectory()) return { state: 'unreadable', exitCode: 1 };
  } catch {
    return { state: 'unreadable', exitCode: 1 };
  }

  let essentialUnreadable = false;
  const phaseFilePaths = [];

  // 1. Inspect plan.md for signal #1 (Scenario coverage:), signal #3 (## Scenario exclusions), and listed phase paths
  const planFile = readInFolder(realDir, 'plan.md');
  if (!planFile.exists || planFile.unreadable) {
    essentialUnreadable = true;
  } else {
    const { visible, unclosedFenceLine } = stripFences(planFile.text);
    if (unclosedFenceLine !== null) essentialUnreadable = true;
    let seenH2 = false;
    let section = 'header';
    let sawPhasesHeader = false;
    let sawPhasesSep = false;
    for (const { line } of visible) {
      const h2 = line.match(/^##[ \t]+(.+?)[ \t]*$/);
      if (h2) {
        seenH2 = true;
        const heading = h2[1].trim();
        if (/^Scenario exclusions(?:\b.*)?$/i.test(heading)) {
          return { state: 'aware', exitCode: 0 };
        }
        if (heading === 'Phases') {
          section = 'phases';
          sawPhasesHeader = false;
          sawPhasesSep = false;
        } else {
          section = 'other';
        }
        continue;
      }
      if (!seenH2) {
        if (/^Scenario coverage:[ \t]*(.*)$/.test(line)) {
          return { state: 'aware', exitCode: 0 };
        }
        continue;
      }
      if (section === 'phases') {
        const cells = splitTableRow(line);
        if (!cells) continue;
        if (!sawPhasesHeader) {
          if (cells.length >= 2 && cells[0] === 'Phase' && cells[1] === 'File') {
            sawPhasesHeader = true;
          }
          continue;
        }
        if (!sawPhasesSep) {
          if (isSeparatorRow(cells, cells.length)) sawPhasesSep = true;
          continue;
        }
        if (cells.length >= 2 && cells[1]) {
          phaseFilePaths.push(cells[1].replace(/^`|`$/g, '').trim());
        }
      }
    }
  }

  // 2. Inspect execute-plan.md (optional for legacy) for signal #2 (Scenario coverage required:)
  const execFile = readInFolder(realDir, 'execute-plan.md');
  if (execFile.unreadable) {
    essentialUnreadable = true;
  } else if (execFile.exists) {
    const { visible, unclosedFenceLine } = stripFences(execFile.text);
    if (unclosedFenceLine !== null) essentialUnreadable = true;
    for (const { line } of visible) {
      if (/^Scenario coverage required:[ \t]*(.*)$/.test(line)) {
        return { state: 'aware', exitCode: 0 };
      }
    }
  }

  // 3. Inspect readable listed phase files for signal #4 (- Scenarios:)
  for (const relPath of phaseFilePaths) {
    const ph = readInFolder(realDir, relPath);
    if (!ph.exists || ph.unreadable) {
      essentialUnreadable = true;
      continue;
    }
    const scan = phaseHasTaskScenarioSignal(ph.text);
    if (scan.found) return { state: 'aware', exitCode: 0 };
    if (scan.unclosedFenceLine !== null) essentialUnreadable = true;
  }

  // 4. Essential readable checks before authorizing legacy
  const progFile = readInFolder(realDir, 'progress.md');
  if (!progFile.exists || progFile.unreadable) {
    essentialUnreadable = true;
  }
  const specFile = readInFolder(realDir, 'spec.md');
  if (specFile.unreadable) {
    essentialUnreadable = true;
  }

  if (essentialUnreadable) {
    return { state: 'unreadable', exitCode: 1 };
  }
  return { state: 'legacy', exitCode: 0 };
}

// --- Aggregation mode (stdin JSON) ---

function checkGitAncestor(commit, cwd) {
  const res = spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], {
    cwd,
    stdio: 'ignore',
  });
  return !res.error && res.status === 0;
}

export function aggregateScenarioSummary(input, { cwd = process.cwd() } = {}) {
  if (!hasExactKeys(input, ROOT_KEYS)) {
    return { ok: false, error: 'invalid input: root must be a JSON object with exact keys version, coverage, integratedTasks, scenarios, otherStatuses' };
  }
  if (typeof input.version !== 'number' || input.version !== 1) {
    return { ok: false, error: `unsupported version: expected number 1, got ${JSON.stringify(input.version)}` };
  }

  const cov = input.coverage;
  if (!hasExactKeys(cov, COVERAGE_KEYS)) {
    return { ok: false, error: 'invalid coverage: expected exact 3B keys mode, inventory, assignments, dropped, blocked, exclusions, missing, errors' };
  }
  if (cov.mode !== 'v1') {
    return { ok: false, error: `unsupported coverage.mode: expected "v1", got ${JSON.stringify(cov.mode)}` };
  }

  if (!Array.isArray(cov.inventory)) {
    return { ok: false, error: 'invalid coverage.inventory: expected array' };
  }
  const inventorySet = new Set();
  for (const id of cov.inventory) {
    if (!isCanonicalScenarioId(id)) {
      return { ok: false, error: `invalid scenario ID in coverage.inventory: ${JSON.stringify(id)}` };
    }
    if (inventorySet.has(id)) {
      return { ok: false, error: `duplicate scenario ID in coverage.inventory: ${id}` };
    }
    inventorySet.add(id);
  }

  if (!Array.isArray(cov.dropped)) {
    return { ok: false, error: 'invalid coverage.dropped: expected array' };
  }
  const droppedSet = new Set();
  for (const taskId of cov.dropped) {
    if (!isCanonicalTaskId(taskId)) {
      return { ok: false, error: `invalid task ID in coverage.dropped: ${JSON.stringify(taskId)}` };
    }
    if (droppedSet.has(taskId)) {
      return { ok: false, error: `duplicate task ID in coverage.dropped: ${taskId}` };
    }
    droppedSet.add(taskId);
  }

  if (!isPlainObject(cov.blocked)) {
    return { ok: false, error: 'invalid coverage.blocked: expected object' };
  }
  const blockedTaskSet = new Set();
  for (const [taskId, deps] of Object.entries(cov.blocked)) {
    if (!isCanonicalTaskId(taskId)) {
      return { ok: false, error: `invalid task ID in coverage.blocked: ${JSON.stringify(taskId)}` };
    }
    if (!Array.isArray(deps)) {
      return { ok: false, error: `invalid dependency list in coverage.blocked[${taskId}]` };
    }
    const seenDeps = new Set();
    for (const d of deps) {
      if (!isCanonicalTaskId(d) || seenDeps.has(d)) {
        return { ok: false, error: `invalid or duplicate dependency in coverage.blocked[${taskId}]: ${JSON.stringify(d)}` };
      }
      seenDeps.add(d);
    }
    blockedTaskSet.add(taskId);
  }

  if (!isPlainObject(cov.assignments)) {
    return { ok: false, error: 'invalid coverage.assignments: expected object' };
  }
  const assignmentsByScenario = new Map();
  for (const [scenId, tasks] of Object.entries(cov.assignments)) {
    if (!isCanonicalScenarioId(scenId)) {
      return { ok: false, error: `invalid scenario ID in coverage.assignments: ${JSON.stringify(scenId)}` };
    }
    if (!inventorySet.has(scenId)) {
      return { ok: false, error: `stale scenario ID in coverage.assignments outside inventory: ${scenId}` };
    }
    if (!Array.isArray(tasks)) {
      return { ok: false, error: `invalid task list in coverage.assignments[${scenId}]` };
    }
    const seenTasks = new Set();
    const list = [];
    for (const taskId of tasks) {
      if (!isCanonicalTaskId(taskId)) {
        return { ok: false, error: `invalid task ID in coverage.assignments[${scenId}]: ${JSON.stringify(taskId)}` };
      }
      if (seenTasks.has(taskId)) {
        return { ok: false, error: `duplicate task ID in coverage.assignments[${scenId}]: ${taskId}` };
      }
      seenTasks.add(taskId);
      list.push(taskId);
    }
    assignmentsByScenario.set(scenId, list);
  }

  if (!Array.isArray(cov.exclusions)) {
    return { ok: false, error: 'invalid coverage.exclusions: expected array' };
  }
  const excludedSet = new Set();
  const seenExclusionApprovals = new Set();
  for (const row of cov.exclusions) {
    if (!hasExactKeys(row, EXCLUSION_KEYS)) {
      return { ok: false, error: 'invalid coverage.exclusions row: expected exact keys id, date, reason, approval' };
    }
    if (!isCanonicalScenarioId(row.id)) {
      return { ok: false, error: `invalid scenario ID in coverage.exclusions: ${JSON.stringify(row.id)}` };
    }
    if (!inventorySet.has(row.id)) {
      return { ok: false, error: `stale exclusion ID outside inventory: ${row.id}` };
    }
    if (excludedSet.has(row.id)) {
      return { ok: false, error: `duplicate exclusion ID in coverage.exclusions: ${row.id}` };
    }
    if (!isValidCalendarDate(row.date)) {
      return { ok: false, error: `invalid calendar date in coverage.exclusions for ${row.id}: ${JSON.stringify(row.date)}` };
    }
    if (typeof row.reason !== 'string' || row.reason.trim().length === 0 || row.reason.trim() === '-') {
      return { ok: false, error: `invalid reason in coverage.exclusions for ${row.id}` };
    }
    if (!isCanonicalDecisionId(row.approval)) {
      return { ok: false, error: `invalid approval decision ID in coverage.exclusions for ${row.id}: ${JSON.stringify(row.approval)}` };
    }
    if (seenExclusionApprovals.has(row.approval)) {
      return { ok: false, error: `duplicate approval decision ID in coverage.exclusions: ${row.approval}` };
    }
    seenExclusionApprovals.add(row.approval);
    const assigned = (assignmentsByScenario.get(row.id) ?? []).filter(
      (t) => !droppedSet.has(t) && !blockedTaskSet.has(t),
    );
    if (assigned.length > 0) {
      return { ok: false, error: `exclusion for ${row.id} conflicts with retained task assignment` };
    }
    excludedSet.add(row.id);
  }

  if (!Array.isArray(cov.missing)) {
    return { ok: false, error: 'invalid coverage.missing: expected array' };
  }
  const coverageMissingSet = new Set();
  for (const id of cov.missing) {
    if (!isCanonicalScenarioId(id)) {
      return { ok: false, error: `invalid scenario ID in coverage.missing: ${JSON.stringify(id)}` };
    }
    if (!inventorySet.has(id)) {
      return { ok: false, error: `stale scenario ID in coverage.missing outside inventory: ${id}` };
    }
    if (coverageMissingSet.has(id)) {
      return { ok: false, error: `duplicate scenario ID in coverage.missing: ${id}` };
    }
    if (excludedSet.has(id)) {
      return { ok: false, error: `exclusion for ${id} conflicts with coverage.missing` };
    }
    const retainedAssigned = (assignmentsByScenario.get(id) ?? []).filter(
      (t) => !droppedSet.has(t) && !blockedTaskSet.has(t),
    );
    if (retainedAssigned.length > 0) {
      return { ok: false, error: `coverage.missing for ${id} conflicts with retained task assignment` };
    }
    coverageMissingSet.add(id);
  }

  if (!Array.isArray(cov.errors) || !cov.errors.every((e) => typeof e === 'string')) {
    return { ok: false, error: 'invalid coverage.errors: expected array of strings' };
  }

  const standalone = input.integratedTasks === null;
  const integratedMap = new Map();
  if (standalone) {
    if (
      assignmentsByScenario.size > 0 ||
      droppedSet.size > 0 ||
      blockedTaskSet.size > 0 ||
      excludedSet.size > 0 ||
      coverageMissingSet.size > 0 ||
      cov.errors.length > 0
    ) {
      return {
        ok: false,
        error: 'standalone spec mode (integratedTasks: null) requires empty assignments, dropped, blocked, exclusions, missing, and errors',
      };
    }
  } else {
    if (!Array.isArray(input.integratedTasks)) {
      return { ok: false, error: 'invalid integratedTasks: expected null or array of {id, commit}' };
    }
    for (const item of input.integratedTasks) {
      if (!hasExactKeys(item, INTEGRATED_TASK_KEYS)) {
        return { ok: false, error: 'invalid integratedTasks entry: expected exact keys id and commit' };
      }
      if (!isCanonicalTaskId(item.id)) {
        return { ok: false, error: `invalid task ID in integratedTasks: ${JSON.stringify(item.id)}` };
      }
      if (integratedMap.has(item.id)) {
        return { ok: false, error: `duplicate task ID in integratedTasks: ${item.id}` };
      }
      if (!isFullCommitHash(item.commit)) {
        return { ok: false, error: `invalid full commit hash in integratedTasks for ${item.id}: ${JSON.stringify(item.commit)}` };
      }
      integratedMap.set(item.id, item.commit);
    }
  }

  if (!Array.isArray(input.scenarios)) {
    return { ok: false, error: 'invalid scenarios: expected array of {id, status}' };
  }
  const scenarioStatus = new Map();
  for (const row of input.scenarios) {
    if (!hasExactKeys(row, SCENARIO_KEYS)) {
      return { ok: false, error: 'invalid scenarios entry: expected exact keys id and status' };
    }
    if (!isCanonicalScenarioId(row.id)) {
      return { ok: false, error: `invalid scenario ID in scenarios: ${JSON.stringify(row.id)}` };
    }
    if (!inventorySet.has(row.id)) {
      return { ok: false, error: `stale or unknown scenario ID outside approved inventory: ${row.id}` };
    }
    if (excludedSet.has(row.id)) {
      return { ok: false, error: `excluded scenario ID cannot appear in scenarios: ${row.id}` };
    }
    if (scenarioStatus.has(row.id)) {
      return { ok: false, error: `duplicate or conflicting scenario verdict for ${row.id}` };
    }
    if (typeof row.status !== 'string' || !VALID_STATUSES.has(row.status)) {
      return { ok: false, error: `invalid status for ${row.id}: expected PASS, ISSUES, or BLOCKED` };
    }
    scenarioStatus.set(row.id, row.status);
  }

  if (!Array.isArray(input.otherStatuses)) {
    return { ok: false, error: 'invalid otherStatuses: expected array of PASS, ISSUES, or BLOCKED' };
  }
  for (const st of input.otherStatuses) {
    if (typeof st !== 'string' || !VALID_STATUSES.has(st)) {
      return { ok: false, error: `invalid status in otherStatuses: ${JSON.stringify(st)}` };
    }
  }

  const excludedIds = [...excludedSet].sort(cmpAscii);
  const applicableIds = [...inventorySet].filter((id) => !excludedSet.has(id)).sort(cmpAscii);

  const plannedIds = [];
  const implementedIds = [];
  const passIds = [];
  const issuesIds = [];
  const blockedIds = [];
  const missingIds = [];

  let hasGap = cov.errors.length > 0 || coverageMissingSet.size > 0;
  let hasContradiction = input.otherStatuses.includes('ISSUES');
  const otherHasBlocked = input.otherStatuses.includes('BLOCKED');

  if (standalone) {
    for (const id of applicableIds) {
      const st = scenarioStatus.get(id);
      if (st === undefined) {
        hasGap = true;
        missingIds.push(id);
        blockedIds.push(id);
      } else if (st === 'PASS') {
        passIds.push(id);
      } else if (st === 'ISSUES') {
        issuesIds.push(id);
        hasContradiction = true;
      } else {
        blockedIds.push(id);
      }
    }
  } else {
    // Collect retained mapped tasks (support, dropped, and blocked tasks are excluded)
    const retainedTasksByScenario = new Map();
    const allRetainedMappedTasks = new Set();
    for (const id of applicableIds) {
      const retained = (assignmentsByScenario.get(id) ?? []).filter(
        (t) => !droppedSet.has(t) && !blockedTaskSet.has(t),
      );
      retainedTasksByScenario.set(id, retained);
      for (const t of retained) allRetainedMappedTasks.add(t);
    }

    const verifiedIntegratedTasks = new Set();
    for (const [taskId, commit] of integratedMap) {
      if (!allRetainedMappedTasks.has(taskId)) continue;
      if (checkGitAncestor(commit, cwd)) {
        verifiedIntegratedTasks.add(taskId);
      }
    }

    for (const id of applicableIds) {
      const retained = retainedTasksByScenario.get(id) ?? [];
      const unassigned = retained.length === 0 || coverageMissingSet.has(id);
      if (!unassigned) {
        plannedIds.push(id);
        if (retained.every((t) => verifiedIntegratedTasks.has(t))) {
          implementedIds.push(id);
        }
      }

      const st = scenarioStatus.get(id);
      if (unassigned) {
        hasGap = true;
        missingIds.push(id);
        blockedIds.push(id);
        if (st === 'ISSUES') hasContradiction = true;
      } else if (st === undefined) {
        hasGap = true;
        missingIds.push(id);
        blockedIds.push(id);
      } else if (st === 'PASS') {
        passIds.push(id);
      } else if (st === 'ISSUES') {
        issuesIds.push(id);
        hasContradiction = true;
      } else {
        blockedIds.push(id);
      }
    }
  }

  let overall;
  if (hasContradiction) {
    overall = 'Issues found';
  } else if (blockedIds.length > 0 || otherHasBlocked || hasGap || applicableIds.length === 0) {
    overall = 'Not verified';
  } else {
    overall = 'Verified';
  }

  const report = {
    planned: standalone ? null : plannedIds.length,
    implemented: standalone ? null : implementedIds.length,
    pass: passIds.length,
    issues: issuesIds.length,
    blocked: blockedIds.length,
    exclusions: excludedIds,
    ids: {
      planned: plannedIds,
      implemented: implementedIds,
      pass: passIds,
      issues: issuesIds,
      blocked: blockedIds,
      missing: missingIds,
    },
    overall,
  };

  return { ok: true, report, exitCode: hasGap ? 1 : 0 };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

function runCli() {
  const argv = process.argv.slice(2);
  if (argv.length > 0) {
    if (argv.length === 2 && argv[0] === '--probe' && !argv[1].startsWith('-')) {
      const res = probePlanFolder(argv[1]);
      process.stdout.write(`${res.state}\n`);
      process.exitCode = res.exitCode;
      return;
    }
    console.error(`invalid arguments\n${USAGE}`);
    process.exitCode = 2;
    return;
  }

  let raw;
  try {
    raw = readFileSync(0, 'utf8');
  } catch (err) {
    console.error(`cannot read stdin: ${err.message}`);
    process.exitCode = 2;
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error(`invalid JSON on stdin: ${err.message}`);
    process.exitCode = 2;
    return;
  }

  const result = aggregateScenarioSummary(parsed, { cwd: process.cwd() });
  if (!result.ok) {
    console.error(result.error);
    process.exitCode = 2;
    return;
  }

  process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
  process.exitCode = result.exitCode;
}

if (isMain()) {
  runCli();
}
