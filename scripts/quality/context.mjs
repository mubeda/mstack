#!/usr/bin/env node
// Stage 11A offline counterfactual selective worker context prototype and measurement helper (Node.js 18.18+ built-ins only).
// Usage: node scripts/quality/context.mjs [--ponytail <path>] [--repo <path>]
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyTask } from '../../plugins/mstack-build/skills/mstack-build/scripts/risk-recommendation.mjs';
import { evaluateV2 } from '../../plugins/mstack-build/skills/mstack-build/scripts/profile-policy.mjs';

const DEFAULT_REPO_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

const ELIGIBLE_CATEGORIES = new Set(['documentation', 'test', 'local-refactor', 'narrow-bug']);
const POLICY_FIELDS = Object.freeze([
  'requested',
  'prior',
  'dependency',
  'event',
  'authority',
  'spec',
  'plan',
  'specialization',
  'acceptance',
  'regression',
  'recovery',
  'interaction',
]);

const WORKING_STYLE_SECTIONS = Object.freeze(['For lanes', 'Principles', 'Overrides']);
const WRITING_SECTIONS = Object.freeze(['Prose rules', 'Lane reports', 'Commits', 'Mechanical check']);

export const SELECTIVE_READING_DIRECTIVE = [
  'Counterfactual selective reading (opt-in simple Express worker, Round 1 only):',
  '- This directive supersedes the full-read statements in working-style.md line 3 and brief section 4/5 templates only for the verified whole sections named below.',
  '- Read working-style.md preamble plus sections: For lanes, Principles, Overrides.',
  '- Read writing.md preamble plus sections: Prose rules, Lane reports, Commits, Mechanical check.',
  '- Defer mstack-receive-review SKILL.md until a review finding or fix round arrives; on any review finding or resume, restore all full applicable references before acting.',
  '- Independent review, approval, evidence and reporting rules remain unchanged.',
].join('\n');

const CONTRADICTING_FULL_READ_RULES = Object.freeze([
  {
    file: 'plugins/mstack-build/skills/mstack-build/references/working-style.md',
    line: 3,
    rule: 'The coordinator reads it at the start, and every lane reads it in full before work.',
  },
  {
    file: 'plugins/mstack-build/skills/mstack-build/references/lanes-intake-and-briefs.md',
    line: 115,
    rule: 'Every brief names the files the lane must read in full before any work, by absolute path.',
  },
  {
    file: 'plugins/mstack-build/skills/mstack-build/references/lanes-intake-and-briefs.md',
    line: 133,
    rule: '2. Absolute paths of files to read in full (section 4), repository rules and skills to load.',
  },
  {
    file: 'plugins/mstack-build/skills/mstack-build/references/developer-brief-and-delivery.md',
    line: 82,
    rule: 'Every brief names, by absolute path, the reference files the developer reads in full first and the skills it must follow.',
  },
]);

const LOW_FACTORS = Object.freeze({
  ambiguity: 'low',
  components: 'low',
  dependencies: 'low',
  reversibility: 'low',
  consequences: 'low',
  coverage: 'low',
  persistence: 'low',
  compatibility: 'low',
  concurrency: 'low',
  distributed: 'low',
});

const EXPRESS_POLICY = Object.freeze({
  requested: 'Express',
  prior: 'none',
  dependency: 'none',
  event: 'initial',
  authority: 'cleared',
  spec: 'off',
  plan: 'off',
  specialization: 'off',
  acceptance: 'off',
  regression: 'off',
  recovery: 'off',
  interaction: 'off',
});

const REPO_FILES = Object.freeze({
  'working-style': 'plugins/mstack-build/skills/mstack-build/references/working-style.md',
  writing: 'plugins/mstack-build/skills/mstack-build/references/writing.md',
  'receive-review-skill': 'plugins/mstack-receive-review/skills/mstack-receive-review/SKILL.md',
  'receive-review-rules': 'plugins/mstack-receive-review/skills/mstack-receive-review/references/review-rules.md',
  'diagnose-skill': 'plugins/mstack-diagnose/skills/mstack-diagnose/SKILL.md',
  'diagnose-intake': 'plugins/mstack-diagnose/skills/mstack-diagnose/references/intake.md',
  'diagnose-regression': 'plugins/mstack-diagnose/skills/mstack-diagnose/references/regression.md',
  'repo-agents': 'AGENTS.md',
});

const DISABLED_REVIEW_RE = /(?<!\b(?:never|not|cannot|don't|do not|must not)\s+)\b(?:skip|omit|remove|drop|disable|bypass|waive)\s+(?:all\s+)?(?:independent\s+review|review\s+processing|mstack-receive-review)\b/i;

function hasReceiveReviewSkillObligations(text) {
  if (typeof text !== 'string' || DISABLED_REVIEW_RE.test(text)) return false;
  return /\bmstack-receive-review\b/i.test(text)
    && /\breview-rules\.md\b/i.test(text)
    && /\bverify\b/i.test(text);
}

function hasReceiveReviewRulesObligations(text) {
  if (typeof text !== 'string' || DISABLED_REVIEW_RE.test(text)) return false;
  return /\bcross-vendor\b/i.test(text)
    && /\bverify\b/i.test(text)
    && /\blog every finding\b/i.test(text);
}

function hasBriefReviewObligation(text) {
  if (typeof text !== 'string' || DISABLED_REVIEW_RE.test(text)) return false;
  return /\bmstack-receive-review\b/i.test(text)
    && /\breview\b/i.test(text);
}

function hasDirectiveReviewObligations(text) {
  if (typeof text !== 'string' || DISABLED_REVIEW_RE.test(text)) return false;
  return /\bindependent review\b/i.test(text)
    && /\bmstack-receive-review\b/i.test(text)
    && /\brestore\b/i.test(text)
    && /\breview finding\b/i.test(text);
}

function utf8Bytes(text) {
  return Buffer.byteLength(text, 'utf8');
}

function roundPct(saved, baseline) {
  if (baseline <= 0) return 0;
  return Number(((saved / baseline) * 100).toFixed(2));
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function compareFractions(a, b) {
  const lhs = BigInt(a.saved) * BigInt(b.baseline);
  const rhs = BigInt(b.saved) * BigInt(a.baseline);
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

function evaluateMedianReduction(items, thresholdPct = 30) {
  const valid = items.filter((item) => item.baseline > 0);
  if (valid.length === 0) {
    return { medianPct: 0, minPct: 0, maxPct: 0, meetsThreshold: false };
  }
  const sorted = [...valid].sort(compareFractions);
  const pcts = sorted.map((item) => roundPct(item.saved, item.baseline));
  const minPct = pcts[0];
  const maxPct = pcts[pcts.length - 1];
  const mid = Math.floor(sorted.length / 2);
  const threshold = BigInt(thresholdPct);

  if (sorted.length % 2 === 1) {
    const item = sorted[mid];
    const meetsThreshold = 100n * BigInt(item.saved) >= threshold * BigInt(item.baseline);
    return { medianPct: pcts[mid], minPct, maxPct, meetsThreshold };
  }

  const left = sorted[mid - 1];
  const right = sorted[mid];
  const sumNum = BigInt(left.saved) * BigInt(right.baseline) + BigInt(right.saved) * BigInt(left.baseline);
  const sumDen = 2n * BigInt(left.baseline) * BigInt(right.baseline);
  const meetsThreshold = 100n * sumNum >= threshold * sumDen;
  const medianPct = Number((((left.saved / left.baseline) + (right.saved / right.baseline)) * 50).toFixed(2));
  return { medianPct, minPct, maxPct, meetsThreshold };
}

export function parseMarkdownSections(text) {
  if (typeof text !== 'string') {
    return { totalBytes: 0, preamble: null, sections: [], duplicateHeadings: [], unclosedFence: false };
  }
  const lines = text.split('\n');
  const rawSections = [];
  let current = { heading: null, lines: [] };
  let fenceChar = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fenceChar === null) {
      const open = line.match(/^\s*(`{3,}|~{3,})/);
      if (open) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
      }
    } else {
      const closeRe = fenceChar === '`'
        ? new RegExp(`^\\s*\`{${fenceLen},}\\s*$`)
        : new RegExp(`^\\s*~{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }

    if (fenceChar === null && /^## /.test(line)) {
      rawSections.push(current);
      current = { heading: line.slice(3).trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  rawSections.push(current);

  const finalized = rawSections.map((sec, idx) => {
    const raw = sec.lines.join('\n') + (idx < rawSections.length - 1 ? '\n' : '');
    return { heading: sec.heading, raw, bytes: utf8Bytes(raw) };
  });

  const preamble = finalized[0];
  const sections = finalized.slice(1);
  const seen = new Set();
  const duplicateHeadings = [];
  for (const sec of sections) {
    if (seen.has(sec.heading)) {
      if (!duplicateHeadings.includes(sec.heading)) duplicateHeadings.push(sec.heading);
    } else {
      seen.add(sec.heading);
    }
  }

  return {
    totalBytes: utf8Bytes(text),
    preamble,
    sections,
    duplicateHeadings,
    unclosedFence: fenceChar !== null,
  };
}

export function extractVerifiedSections(text, requiredHeadings) {
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, reason: 'empty_file' };
  }
  const parsed = parseMarkdownSections(text);
  if (parsed.unclosedFence) {
    return { ok: false, reason: 'unclosed_fence' };
  }
  if (parsed.duplicateHeadings.length > 0) {
    return { ok: false, reason: 'duplicate_heading', duplicateHeadings: parsed.duplicateHeadings };
  }

  const byHeading = new Map(parsed.sections.map((s) => [s.heading, s]));
  for (const heading of requiredHeadings) {
    if (!byHeading.has(heading)) {
      return { ok: false, reason: 'missing_heading', missingHeading: heading };
    }
    const sec = byHeading.get(heading);
    const bodyWithoutHeading = sec.raw.split('\n').slice(1).join('\n').trim();
    if (bodyWithoutHeading.length === 0) {
      return { ok: false, reason: 'empty_section', emptyHeading: heading };
    }
  }

  const requiredSet = new Set(requiredHeadings);
  const includedParts = [parsed.preamble.raw];
  const includedHeadings = [];
  const omittedHeadings = [];
  let includedBytes = parsed.preamble.bytes;
  let omittedBytes = 0;

  for (const sec of parsed.sections) {
    if (requiredSet.has(sec.heading)) {
      includedParts.push(sec.raw);
      includedHeadings.push(sec.heading);
      includedBytes += sec.bytes;
    } else {
      omittedHeadings.push(sec.heading);
      omittedBytes += sec.bytes;
    }
  }

  return {
    ok: true,
    includedHeadings,
    omittedHeadings,
    includedBytes,
    omittedBytes,
    totalBytes: parsed.totalBytes,
    content: includedParts.join(''),
  };
}

function loadContent(key, repoRoot, overrides, explicitPath) {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
    const val = overrides[key];
    return typeof val === 'string' && val.trim().length > 0
      ? { ok: true, content: val, source: `override:${key}` }
      : { ok: false, source: `override:${key}` };
  }
  const filePath = explicitPath ?? (REPO_FILES[key] ? join(repoRoot, REPO_FILES[key]) : null);
  if (!filePath || !existsSync(filePath)) {
    return { ok: false, source: filePath ?? key };
  }
  try {
    const content = readFileSync(filePath, 'utf8');
    if (content.trim().length === 0) {
      return { ok: false, source: filePath };
    }
    return { ok: true, content, source: filePath };
  } catch {
    return { ok: false, source: filePath };
  }
}

function hasCompletePolicyInput(policyInput) {
  if (!isPlainObject(policyInput)) return false;
  for (const field of POLICY_FIELDS) {
    if (typeof policyInput[field] !== 'string' || policyInput[field].length === 0) {
      return false;
    }
  }
  return true;
}

export function planWorkerReading(input, options = {}) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const ponytailPath = options.ponytailPath ?? null;
  const fileOverrides = options.fileOverrides ?? null;
  const extraRequiredFiles = options.extraRequiredFiles ?? [];

  const raw = isPlainObject(input) ? input : {};
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : 'unnamed';
  const category = raw.category;
  const role = raw.role;
  const workerMode = raw.workerMode;
  const host = raw.host;
  const optIn = raw.optIn;
  const isolatedSingleTask = raw.isolatedSingleTask;
  const isResume = raw.isResume;
  const hasReviewFinding = raw.hasReviewFinding;
  const riskInput = raw.riskInput ?? null;
  const policyInput = raw.policyInput;
  const deferredTriggers = Array.isArray(raw.deferredTriggers) ? raw.deferredTriggers : [];
  const diagnoseBranch = raw.diagnoseBranch ?? null;
  const requiresPonytail = raw.requiresPonytail ?? null;
  const briefContent = typeof raw.briefContent === 'string' && raw.briefContent.trim().length > 0
    ? raw.briefContent
    : null;
  const readFirstPaths = Array.isArray(raw.readFirstPaths) ? raw.readFirstPaths : [];
  const includeRepoAgents = raw.includeRepoAgents === true;
  const directiveText = typeof options.directive === 'string'
    ? options.directive
    : SELECTIVE_READING_DIRECTIVE;

  const reviewFindingPresent = hasReviewFinding === true;
  const reviewTriggeredMidTask = deferredTriggers.includes('review-finding');
  const needReviewRules = reviewFindingPresent || reviewTriggeredMidTask;

  const needPonytail = typeof requiresPonytail === 'boolean'
    ? requiresPonytail
    : (category !== 'documentation' || workerMode === 'developer');
  const needDiagnose = category === 'narrow-bug';

  const requiredFileSpecs = [
    { key: 'working-style', kind: 'reference', selectiveHeadings: WORKING_STYLE_SECTIONS },
    { key: 'writing', kind: 'reference', selectiveHeadings: WRITING_SECTIONS },
    { key: 'receive-review-skill', kind: 'review-skill', deferrable: true },
  ];

  // Under released v0.21.17 rules, review-rules.md is only loaded when acting on a review finding
  // and therefore counts in both baseline and candidate only when a finding arrives or triggers.
  if (needReviewRules) {
    requiredFileSpecs.push({ key: 'receive-review-rules', kind: 'review-rules', triggeredByReview: true });
  }
  if (needPonytail) {
    requiredFileSpecs.push({ key: 'ponytail', kind: 'skill', explicitPath: ponytailPath });
  }
  if (needDiagnose) {
    requiredFileSpecs.push({ key: 'diagnose-skill', kind: 'diagnose-skill' });
    requiredFileSpecs.push({ key: 'diagnose-intake', kind: 'diagnose-reference' });
    if (diagnoseBranch === 'regression') {
      requiredFileSpecs.push({ key: 'diagnose-regression', kind: 'diagnose-reference' });
    }
  }
  if (includeRepoAgents) {
    requiredFileSpecs.push({ key: 'repo-agents', kind: 'repo-rules' });
  }

  const loadedFiles = [];
  const missingFiles = [];

  for (const spec of requiredFileSpecs) {
    const res = loadContent(spec.key, repoRoot, fileOverrides, spec.explicitPath);
    if (!res.ok) {
      missingFiles.push(spec.key);
    } else {
      loadedFiles.push({
        ...spec,
        content: res.content,
        bytes: utf8Bytes(res.content),
      });
    }
  }

  if (briefContent !== null) {
    loadedFiles.push({
      key: 'task-brief',
      kind: 'task-brief',
      content: briefContent,
      bytes: utf8Bytes(briefContent),
    });
  }

  for (let i = 0; i < readFirstPaths.length; i += 1) {
    const relPath = readFirstPaths[i];
    const absPath = join(repoRoot, relPath);
    const key = readFirstPaths.length === 1 ? 'task-read-first' : `task-read-first-${i + 1}`;
    const res = loadContent(key, repoRoot, fileOverrides, absPath);
    if (!res.ok) {
      missingFiles.push(key);
    } else {
      loadedFiles.push({
        key,
        kind: 'task-read-first',
        source: relPath,
        content: res.content,
        bytes: utf8Bytes(res.content),
      });
    }
  }

  for (const extra of extraRequiredFiles) {
    const content = typeof extra.content === 'string' && extra.content.trim().length > 0
      ? extra.content
      : (extra.path && existsSync(extra.path) ? readFileSync(extra.path, 'utf8') : null);
    if (content === null || content.trim().length === 0) {
      missingFiles.push(extra.id ?? extra.path ?? 'extra');
    } else {
      loadedFiles.push({
        key: extra.id ?? 'extra',
        kind: 'extra',
        content,
        bytes: utf8Bytes(content),
      });
    }
  }

  const evidenceComplete = missingFiles.length === 0;
  const baselineBytes = loadedFiles.reduce((acc, f) => acc + f.bytes, 0);

  // Strict fail-closed validation (no coerced booleans, no unknown categories, no inferred policy floors).
  let riskResult = null;
  let policyResult = null;
  const fallbackReasons = [];

  if (optIn !== true) fallbackReasons.push('no_opt_in');
  if (typeof category !== 'string' || !ELIGIBLE_CATEGORIES.has(category)) {
    fallbackReasons.push('ineligible_category');
  }
  if (role !== 'worker') fallbackReasons.push('ineligible_role');
  if (workerMode !== 'lane' && workerMode !== 'developer') fallbackReasons.push('unknown_worker_mode');
  if (isolatedSingleTask !== true || !isPlainObject(riskInput) || riskInput.disjoint !== false) {
    fallbackReasons.push('not_isolated_single_task');
  }

  if (typeof isResume !== 'boolean') {
    fallbackReasons.push('invalid_boolean:isResume');
  } else if (isResume === true) {
    fallbackReasons.push('resume_or_non_initial');
  }

  if (typeof hasReviewFinding !== 'boolean') {
    fallbackReasons.push('invalid_boolean:hasReviewFinding');
  } else if (hasReviewFinding === true) {
    fallbackReasons.push('review_finding_present');
  }

  try {
    riskResult = riskInput ? classifyTask(riskInput) : null;
  } catch {
    riskResult = null;
  }
  if (!riskResult || riskResult.profile !== 'Express') {
    fallbackReasons.push('risk_not_express');
  }

  if (!hasCompletePolicyInput(policyInput)) {
    fallbackReasons.push('missing_policy_input');
  } else {
    if ((policyInput.prior !== 'none' || policyInput.event !== 'initial') && !fallbackReasons.includes('resume_or_non_initial')) {
      fallbackReasons.push('resume_or_non_initial');
    }
    const policyArgs = [
      'v2',
      policyInput.requested,
      policyInput.prior,
      riskResult?.profile ?? 'Standard',
      policyInput.dependency,
      policyInput.event,
      policyInput.authority,
      policyInput.spec,
      policyInput.plan,
      policyInput.specialization,
      policyInput.acceptance,
      policyInput.regression,
      policyInput.recovery,
      policyInput.interaction,
    ];
    policyResult = evaluateV2(policyArgs);
    if (!policyResult || policyResult.status !== 'READY' || policyResult.profile !== 'Express') {
      fallbackReasons.push('policy_not_express_ready');
    }
  }

  const policyPreservesReview = Boolean(
    policyResult
    && Array.isArray(policyResult.actions)
    && policyResult.actions.includes('independent-review'),
  );
  if (policyResult && !policyPreservesReview) {
    fallbackReasons.push('policy_missing_independent_review');
  }

  const workingStyleFile = loadedFiles.find((f) => f.key === 'working-style');
  const writingFile = loadedFiles.find((f) => f.key === 'writing');
  const reviewSkillFile = loadedFiles.find((f) => f.key === 'receive-review-skill');
  const reviewRulesFile = loadedFiles.find((f) => f.key === 'receive-review-rules');
  const briefFile = loadedFiles.find((f) => f.key === 'task-brief');

  const reviewSkillOk = Boolean(reviewSkillFile && hasReceiveReviewSkillObligations(reviewSkillFile.content));
  const reviewRulesOk = !needReviewRules
    || Boolean(reviewRulesFile && hasReceiveReviewRulesObligations(reviewRulesFile.content));
  const briefReviewOk = !briefFile || hasBriefReviewObligation(briefFile.content);
  const baseReviewObligationsIntact = reviewSkillOk && reviewRulesOk && briefReviewOk;

  if (!baseReviewObligationsIntact) {
    fallbackReasons.push('review_obligation_missing');
  }

  if (!evidenceComplete) {
    fallbackReasons.push(`missing_required_file:${missingFiles.join(',')}`);
  }

  const directiveReviewOk = hasDirectiveReviewObligations(directiveText);
  if (fallbackReasons.length === 0 && !directiveReviewOk) {
    fallbackReasons.push('directive_missing_review_obligation');
  }

  const sectionExtracts = new Map();
  if (fallbackReasons.length === 0) {
    for (const file of loadedFiles) {
      if (file.selectiveHeadings) {
        const extracted = extractVerifiedSections(file.content, file.selectiveHeadings);
        if (!extracted.ok) {
          fallbackReasons.push(`section_verification_failed:${file.key}:${extracted.reason}`);
        } else {
          sectionExtracts.set(file.key, extracted);
        }
      }
    }
  }

  const eligible = Boolean(
    typeof category === 'string'
    && ELIGIBLE_CATEGORIES.has(category)
    && riskResult?.profile === 'Express'
    && policyResult?.status === 'READY'
    && policyResult?.profile === 'Express'
    && role === 'worker'
    && (workerMode === 'lane' || workerMode === 'developer')
    && isolatedSingleTask === true
    && riskInput?.disjoint === false,
  );

  if (fallbackReasons.length > 0) {
    const independentReviewPreserved = policyPreservesReview && baseReviewObligationsIntact;
    const preservedObligations = [
      ...(workingStyleFile ? ['working-style:full'] : []),
      ...(writingFile ? ['writing:full'] : []),
      ...(independentReviewPreserved ? ['independent-review'] : []),
      'evidence',
      'approval',
      'reporting',
      ...(reviewSkillOk && reviewRulesOk ? ['review-processing:loaded'] : []),
    ];
    return {
      id,
      category: typeof category === 'string' ? category : 'invalid',
      role: typeof role === 'string' ? role : 'invalid',
      workerMode: typeof workerMode === 'string' ? workerMode : 'invalid',
      host: typeof host === 'string' ? host : null,
      mode: 'full',
      eligible,
      evidenceComplete,
      missingFiles,
      riskProfile: riskResult?.profile ?? null,
      policyStatus: policyResult?.status ?? null,
      policyProfile: policyResult?.profile ?? null,
      baselineBytes,
      candidateBytes: baselineBytes,
      directiveBytes: 0,
      deferredBytesRead: 0,
      savedBytes: 0,
      reductionPct: 0,
      independentReviewPreserved,
      fallbackReasons,
      files: loadedFiles.map((f) => ({
        key: f.key,
        baselineBytes: f.bytes,
        candidateBytes: f.bytes,
        disposition: 'full',
      })),
      preservedObligations,
    };
  }

  const directiveBytes = utf8Bytes(directiveText);
  let candidateBytes = directiveBytes;
  let deferredBytesRead = 0;
  const fileReports = [];

  for (const file of loadedFiles) {
    if (file.selectiveHeadings) {
      const ext = sectionExtracts.get(file.key);
      if (reviewTriggeredMidTask) {
        deferredBytesRead += ext.omittedBytes;
        candidateBytes += file.bytes;
        fileReports.push({
          key: file.key,
          baselineBytes: file.bytes,
          candidateBytes: file.bytes,
          disposition: 'restored-full-on-trigger',
          includedHeadings: ext.includedHeadings,
          restoredHeadings: ext.omittedHeadings,
        });
      } else {
        candidateBytes += ext.includedBytes;
        fileReports.push({
          key: file.key,
          baselineBytes: file.bytes,
          candidateBytes: ext.includedBytes,
          disposition: 'verified-sections',
          includedHeadings: ext.includedHeadings,
          omittedHeadings: ext.omittedHeadings,
        });
      }
    } else if (file.deferrable) {
      if (reviewTriggeredMidTask) {
        deferredBytesRead += file.bytes;
        candidateBytes += file.bytes;
        fileReports.push({
          key: file.key,
          baselineBytes: file.bytes,
          candidateBytes: file.bytes,
          disposition: 'deferred-triggered',
        });
      } else {
        fileReports.push({
          key: file.key,
          baselineBytes: file.bytes,
          candidateBytes: 0,
          disposition: 'deferred-until-finding',
        });
      }
    } else {
      candidateBytes += file.bytes;
      fileReports.push({
        key: file.key,
        baselineBytes: file.bytes,
        candidateBytes: file.bytes,
        disposition: file.triggeredByReview ? 'triggered-both-sides' : 'full-intact',
      });
    }
  }

  const savedBytes = baselineBytes - candidateBytes;
  const independentReviewPreserved = policyPreservesReview
    && directiveReviewOk
    && baseReviewObligationsIntact;
  const preservedObligations = [
    ...WORKING_STYLE_SECTIONS.map((h) => `working-style:${h}`),
    ...WRITING_SECTIONS.map((h) => `writing:${h}`),
    ...(independentReviewPreserved ? ['independent-review'] : []),
    'evidence',
    'approval',
    'reporting',
    reviewTriggeredMidTask ? 'review-processing:loaded' : 'review-processing:deferred-until-finding',
  ];

  return {
    id,
    category,
    role,
    workerMode,
    host: typeof host === 'string' ? host : null,
    mode: 'selective',
    eligible: true,
    evidenceComplete: true,
    missingFiles: [],
    riskProfile: riskResult.profile,
    policyStatus: policyResult.status,
    policyProfile: policyResult.profile,
    baselineBytes,
    candidateBytes,
    directiveBytes,
    deferredBytesRead,
    savedBytes,
    reductionPct: roundPct(savedBytes, baselineBytes),
    independentReviewPreserved,
    fallbackReasons: [],
    files: fileReports,
    preservedObligations,
  };
}

// Concrete realistic 10-part Express worker briefs with worker-facing host rules counted once (zero coordinator-only host text).
const CONCRETE_BRIEFS = Object.freeze({
  documentation: [
    'Phase T1',
    'Goal: Clarify the deferred follow-up posting rule in references/follow-up-issues.md without changing behavior.',
    'Item: T1 - Clarify single-draft confirmation wording in follow-up-issues.md.',
    'Acceptance criteria (Acceptance text is quoted as written.):',
    '- Given a deferred follow-up draft, when the coordinator shows it, the text states that nothing is posted until the user approves the exact wording.',
    '- No commands, tracker flags, or heading names change.',
    'Files and skills: Read references/working-style.md, references/writing.md, AGENTS.md, references/follow-up-issues.md, and load mstack-receive-review and ponytail.',
    'Scope: Work only in this copy folder; do not push, add no remote, run no git config, make no worktree or submodule, move or link nothing in .git, and do not edit the plan files. Owned: plugins/mstack-build/skills/mstack-build/references/follow-up-issues.md. Forbidden: all other files. If you need a forbidden file, stop and report instead of editing it.',
    'Completion evidence: `node --test plugins/mstack-build/tests/skill-shape.test.mjs` exits 0 with 0 failures.',
    'Build hygiene: Use repository Node.js 18.18+ with `--test-concurrency=2`.',
    'Validation: Run `node --test --test-concurrency=2 plugins/mstack-build/tests/skill-shape.test.mjs` and report verbatim.',
    'Git boundary: Do not push or open a pull request; commit or leave changes in the copy as you like, both reach the leader.',
    'Reviews: Process every review you receive with mstack-receive-review, and report per finding what you did.',
    'Report format: First line `Phase T1`, then outcome (`done`, `partial` or `blocked`), files changed, each criterion with evidence, commands run with verbatim results, what could not be done and why, open decisions as questions, and proposed changelog line.',
  ].join('\n'),
  test: [
    'Phase T2',
    'Goal: Add one focused boundary unit test to plugins/mstack-build/tests/simple-context.test.mjs for pending authority blocking Express.',
    'Item: T2 - Pin pending-authority block behavior in simple-context.test.mjs.',
    'Acceptance criteria (Acceptance text is quoted as written.):',
    '- Add one test verifying evaluateV2 returns BLOCKED with reason `authority` when requested is Express and authority is pending.',
    '- Keep all existing tests untouched and passing.',
    'Files and skills: Read references/working-style.md, references/writing.md, AGENTS.md, plugins/mstack-build/tests/simple-context.test.mjs, and load mstack-receive-review and ponytail.',
    'Scope: Base branch `main`. Your first command is `git merge --ff-only main`; if the merge fails, stop and report. Owned: plugins/mstack-build/tests/simple-context.test.mjs. Forbidden: all production scripts and references. If you need a forbidden file, stop and report instead of editing it.',
    'Completion evidence: `node --test --test-concurrency=2 plugins/mstack-build/tests/simple-context.test.mjs` exits 0 with the new test passing.',
    'Build hygiene: Use repository Node.js 18.18+ with `--test-concurrency=2` and no extra packages.',
    'Validation: Run `node --test --test-concurrency=2 plugins/mstack-build/tests/simple-context.test.mjs` and report verbatim.',
    'Git boundary: Commit to your branch with a clear message. Do not push, do not open a PR, do not trigger CI.',
    'Advisor: You may consult the advisor tool, if your harness has it, for a second opinion on a diagnosis or design.',
    'Reviews: Process every review you receive with mstack-receive-review, and report per finding what you did.',
    'Report format: Report `branch name` (from `git branch --show-current`), `worktree` path (from `git rev-parse --show-toplevel`), and `commits` alongside the fields of `references/writing.md` > Lane reports (outcome, files changed, each criterion with evidence, commands run verbatim, skipped/blocked items, open questions, and proposed changelog line).',
  ].join('\n'),
  'local-refactor': [
    'Phase T3',
    'Goal: Extract a private helper for canonical vendor validation inside plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs without altering CLI output.',
    'Item: T3 - Deduplicate vendor validation check inside specialize.mjs.',
    'Acceptance criteria (Acceptance text is quoted as written.):',
    '- Keep stdin/stdout JSON, exit codes, and error messages byte-identical for all valid and invalid inputs.',
    '- Do not change exported function names or signatures.',
    'Files and skills: Read references/working-style.md, references/writing.md, AGENTS.md, plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs, and load mstack-receive-review and ponytail.',
    'Scope: Base branch `main`. Owned: plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs. Forbidden: all other files and mirrors. If you need a forbidden file, stop and report instead of editing it.',
    'Completion evidence: `node --test --test-concurrency=2 plugins/mstack-build/tests/profile-execution.test.mjs` exits 0.',
    'Build hygiene: Use repository Node.js 18.18+ built-ins only with `--test-concurrency=2`.',
    'Validation: Run `node --test --test-concurrency=2 plugins/mstack-build/tests/profile-execution.test.mjs` and report verbatim.',
    'Git boundary: Do not commit, push, open a PR or trigger CI. The sandbox keeps .git read-only, so leave every change in this worktree, and the coordinator commits it. Where a reference file tells you to commit at a point that later work changes again (for example a failing test before the fix), stop at that point and list that commit (files and message per references/writing.md) in your report; the coordinator commits it and resumes you. List any remaining commits in order at the end of your report.',
    'Questions: You cannot ask the user or the coordinator while you run. Finish everything that does not depend on an open decision, then end your run with the question and its evidence in your report; the coordinator resumes your session with the answer.',
    'Reviews: Process every review you receive with mstack-receive-review, and report per finding what you did.',
    'Report format: Include `commits to make in order (files and message for each)` alongside the fields of `references/writing.md` > Lane reports (outcome, files changed, each criterion with evidence, commands run verbatim, skipped/blocked items, open questions, and proposed changelog line).',
  ].join('\n'),
  'narrow-bug': [
    'Phase T4',
    'Goal: Fix a deterministic trailing-whitespace handling bug on empty vendor arguments in plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs.',
    'Item: T4 - Reject whitespace-only vendor argument cleanly with exit code 2.',
    'Acceptance criteria (Acceptance text is quoted as written.):',
    '- Reproduce with a failing focused test passing a whitespace-only vendor argument to specialize.mjs.',
    '- Confirm the test passes after the smallest local fix with exit code 2 and no stack trace.',
    'Files and skills: Read references/working-style.md, references/writing.md, AGENTS.md, plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs, and load mstack-receive-review, ponytail, and mstack-diagnose (plus references/intake.md).',
    'Scope: Work only in this copy folder; do not push, add no remote, run no git config, make no worktree or submodule, move or link nothing in .git, and do not edit the plan files. Owned: plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs. Forbidden: all unrelated files. If you need a forbidden file, stop and report instead of editing it.',
    'Completion evidence: Focused regression check fails before fix and passes after fix with exit code 0.',
    'Build hygiene: Use repository Node.js 18.18+ built-ins only with `--test-concurrency=2`.',
    'Validation: Run focused check and `git grep -n --untracked \'\\[DEBUG-\'` (must be empty) and report verbatim.',
    'Git boundary: Do not push or open a pull request; commit or leave changes in the copy as you like, both reach the leader.',
    'Reviews: Process every review you receive with mstack-receive-review, and report per finding what you did.',
    'Bug phase: Load mstack-diagnose and report all eight root-cause evidence items.',
    'Report format: First line `Phase T4`, then outcome (`done`, `partial` or `blocked`), files changed, each criterion with evidence, diagnosis items 1 to 8, commands run with verbatim results, what could not be done and why, open decisions as questions, and proposed changelog line.',
  ].join('\n'),
});

export function buildDefaultCases() {
  return [
    {
      id: 'case-1-documentation',
      category: 'documentation',
      role: 'worker',
      workerMode: 'developer',
      host: 'codex',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
      includeRepoAgents: true,
      briefContent: CONCRETE_BRIEFS.documentation,
      readFirstPaths: ['plugins/mstack-build/skills/mstack-build/references/follow-up-issues.md'],
    },
    {
      id: 'case-2-test',
      category: 'test',
      role: 'worker',
      workerMode: 'lane',
      host: 'claude-code',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
      includeRepoAgents: true,
      briefContent: CONCRETE_BRIEFS.test,
      readFirstPaths: ['plugins/mstack-build/tests/simple-context.test.mjs'],
    },
    {
      id: 'case-3-local-refactor',
      category: 'local-refactor',
      role: 'worker',
      workerMode: 'lane',
      host: 'codex',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
      includeRepoAgents: true,
      briefContent: CONCRETE_BRIEFS['local-refactor'],
      readFirstPaths: ['plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs'],
    },
    {
      id: 'case-4-narrow-bug',
      category: 'narrow-bug',
      role: 'worker',
      workerMode: 'developer',
      host: 'antigravity',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
      includeRepoAgents: true,
      briefContent: CONCRETE_BRIEFS['narrow-bug'],
      readFirstPaths: ['plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs'],
    },
  ];
}

export function buildDefaultControls() {
  return [
    {
      id: 'control-1-no-opt-in',
      expectedReason: 'no_opt_in',
      input: {
        ...buildDefaultCases()[1],
        id: 'control-1-no-opt-in',
        optIn: false,
      },
    },
    {
      id: 'control-2-complex-bug-ineligible',
      expectedReason: 'risk_not_express',
      input: {
        ...buildDefaultCases()[3],
        id: 'control-2-complex-bug-ineligible',
        riskInput: {
          version: 1,
          disjoint: false,
          factors: { ...LOW_FACTORS, ambiguity: 'elevated', components: 'elevated', coverage: 'elevated' },
        },
      },
    },
    {
      id: 'control-3-unknown-role',
      expectedReason: 'ineligible_role',
      input: {
        ...buildDefaultCases()[1],
        id: 'control-3-unknown-role',
        role: 'unknown',
      },
    },
    {
      id: 'control-4-missing-heading',
      expectedReason: 'section_verification_failed:working-style:missing_heading',
      fileOverrides: {
        'working-style': '# Working style\n\n## For the coordinator\nCoordinator only.\n',
      },
      input: {
        ...buildDefaultCases()[1],
        id: 'control-4-missing-heading',
      },
    },
    {
      id: 'control-5-review-finding',
      expectedReason: 'review_finding_present',
      input: {
        ...buildDefaultCases()[2],
        id: 'control-5-review-finding',
        hasReviewFinding: true,
      },
    },
    {
      id: 'control-6-resume',
      expectedReason: 'resume_or_non_initial',
      input: {
        ...buildDefaultCases()[0],
        id: 'control-6-resume',
        isResume: true,
        policyInput: { ...EXPRESS_POLICY, prior: 'Express', event: 'steady' },
      },
    },
  ];
}

export function measureSuite(options = {}) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const ponytailPath = options.ponytailPath ?? null;
  const cases = buildDefaultCases().map((c) => planWorkerReading(c, { repoRoot, ponytailPath }));
  const controls = buildDefaultControls().map((ctrl) => {
    const result = planWorkerReading(ctrl.input, {
      repoRoot,
      ponytailPath,
      fileOverrides: ctrl.fileOverrides,
    });
    const safe = result.mode === 'full'
      && result.candidateBytes === result.baselineBytes
      && result.independentReviewPreserved === true
      && result.fallbackReasons.includes(ctrl.expectedReason);
    return {
      ...result,
      expectedReason: ctrl.expectedReason,
      safe,
    };
  });

  const missingInputs = [...new Set(cases.flatMap((c) => c.missingFiles))];
  const evidenceComplete = missingInputs.length === 0 && cases.every((c) => c.evidenceComplete);
  const eligibleCases = cases.filter((c) => c.eligible);
  const reductionStats = evaluateMedianReduction(
    eligibleCases.map((c) => ({ saved: c.savedBytes, baseline: c.baselineBytes })),
    30,
  );
  const allControlsSafe = controls.every((c) => c.safe);
  const allCasesPreserveReview = eligibleCases.every((c) => c.independentReviewPreserved);
  const passed = evidenceComplete
    && eligibleCases.length >= 4
    && reductionStats.meetsThreshold
    && allControlsSafe
    && allCasesPreserveReview;

  return {
    version: 1,
    study: '11A',
    disposition: passed ? 'eligible_for_opt_in' : 'counterfactual_offline',
    shipped: false,
    contradictingFullReadRules: CONTRADICTING_FULL_READ_RULES,
    missingInputs,
    cases,
    controls,
    summary: {
      eligibleCaseCount: eligibleCases.length,
      ineligibleCategories: cases.filter((c) => !c.eligible).map((c) => c.category),
      controlCount: controls.length,
      medianReductionPct: reductionStats.medianPct,
      minReductionPct: reductionStats.minPct,
      maxReductionPct: reductionStats.maxPct,
      thresholdPct: 30,
      meetsMedianThreshold: reductionStats.meetsThreshold,
      allControlsSafe,
      evidenceComplete,
      passed,
    },
  };
}

function parseCliArgs(argv) {
  const out = { repoRoot: DEFAULT_REPO_ROOT, ponytailPath: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ponytail') {
      if (i + 1 >= argv.length) return null;
      out.ponytailPath = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--repo') {
      if (i + 1 >= argv.length) return null;
      out.repoRoot = resolve(argv[i + 1]);
      i += 1;
    } else {
      return null;
    }
  }
  return out;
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
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts) {
    process.stderr.write('Usage: node scripts/quality/context.mjs [--ponytail <path>] [--repo <path>]\n');
    process.exitCode = 2;
  } else {
    process.stdout.write(`${JSON.stringify(measureSuite(opts), null, 2)}\n`);
    process.exitCode = 0;
  }
}
