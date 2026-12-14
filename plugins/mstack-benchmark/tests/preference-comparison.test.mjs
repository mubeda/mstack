import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const BENCH_SKILL = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const PREF_SCRIPT = path.join(BENCH_SKILL, 'scripts/preference-comparison.mjs');

function hex32(seed) {
  return crypto.createHash('sha256').update(`mstack-8f-32-${seed}`, 'utf8').digest('hex').slice(0, 32);
}

function hex64(seed) {
  return crypto.createHash('sha256').update(`mstack-8f-64-${seed}`, 'utf8').digest('hex');
}

function makeMember(seed, overrides = {}) {
  return {
    vendor: 'claude',
    model: hex32(`model-${seed}`),
    version: hex32(`ver-${seed}`),
    effort: 'medium',
    role: 'reviewer',
    ...overrides,
  };
}

const SOLO_BASE = [makeMember('solo-b', { vendor: 'claude', effort: 'medium', role: 'reviewer' })];
const SOLO_CAND = [makeMember('solo-c', { vendor: 'codex', effort: 'medium', role: 'reviewer' })];
const REV_A = makeMember('rev-a', { vendor: 'claude', role: 'reviewer', effort: 'medium' });
const REV_B = makeMember('rev-b', { vendor: 'codex', role: 'reviewer', effort: 'medium' });
const SPEC_A = makeMember('spec-a', { vendor: 'claude', role: 'specialist', effort: 'high' });
const SPEC_B = makeMember('spec-b', { vendor: 'codex', role: 'specialist', effort: 'high' });
const SPEC_C = makeMember('spec-c', { vendor: 'antigravity', role: 'specialist', effort: 'high' });
const DEV_A = makeMember('dev-a', { vendor: 'claude', role: 'developer', effort: 'high' });

function makeCases(count, { unseen = true, prefix = 'case', withCritical = true } = {}) {
  const cases = [];
  for (let i = 0; i < count; i += 1) {
    cases.push({
      id: hex32(`${prefix}-id-${i}`),
      revision: hex64(`${prefix}-rev-${i}`),
      reference: hex64(`${prefix}-ref-${i}`),
      unseen,
      critical: withCritical ? [hex64(`${prefix}-crit-${i}-1`), hex64(`${prefix}-crit-${i}-2`)] : [],
    });
  }
  return cases;
}

function makeTerms({
  preference = 'Economy',
  size = 'Standard',
  scopeOverrides = {},
  cases = null,
  unseen = true,
  prefix = 'std',
} = {}) {
  const count = size === 'Quick' ? 5 : size === 'Full' ? 30 : 10;
  return {
    version: 1,
    preference,
    size,
    scope: {
      task: 'review',
      difficulty: 'medium',
      profile: 'Standard',
      skill: hex32('skill-review'),
      skillVersion: '0.1.10',
      selectorVersion: '0.1.12',
      benchmarkVersion: '0.1.11',
      environment: hex64('env-1'),
      budget: hex64('budget-1'),
      scoring: hex64('scoring-1'),
      project: hex32('project-1'),
      source: 'controlled',
      rehearsal: false,
      baseline: SOLO_BASE.map((m) => ({ ...m })),
      candidate: SOLO_CAND.map((m) => ({ ...m })),
      ...scopeOverrides,
    },
    cases: cases ?? makeCases(count, { unseen, prefix }),
  };
}

function runPrefCli(args, input, { script = PREF_SCRIPT, cwd = REPO_ROOT, env = process.env } = {}) {
  const payload =
    input === null || input === undefined
      ? ''
      : typeof input === 'string' || Buffer.isBuffer(input)
        ? input
        : JSON.stringify(input);
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    input: payload,
    encoding: 'utf8',
  });
}

function runWithBrokenStdout(args, stdinPayload, { script = PREF_SCRIPT } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.destroy();
    child.stdin.end(typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code, stderr });
    });
  });
}

test('freeze: four matched preferences freeze deterministically with exact schema, distinct digests, and zero disk writes', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-8f-freeze-'));
  try {
    const seenDigests = new Set();
    for (const preference of ['Balanced', 'Quality', 'Speed', 'Economy']) {
      const terms = makeTerms({ preference, size: 'Standard' });
      const res1 = runPrefCli(['freeze'], terms, { cwd: scratch });
      assert.equal(res1.status, 0, `freeze ${preference} failed: ${res1.stderr}`);
      assert.equal(res1.stderr, '');
      const out1 = JSON.parse(res1.stdout);
      assert.deepEqual(Object.keys(out1), ['version', 'digest', 'terms']);
      assert.equal(out1.version, 1);
      assert.match(out1.digest, /^[0-9a-f]{64}$/);
      assert.notEqual(out1.digest, '0'.repeat(64));
      assert.deepEqual(out1.terms, terms);
      assert.equal(res1.stdout, `${JSON.stringify(out1)}\n`);

      const res2 = runPrefCli(['freeze'], terms, { cwd: scratch });
      assert.equal(res2.status, 0, res2.stderr);
      assert.equal(res2.stdout, res1.stdout, `freeze ${preference} must be deterministic`);

      assert.equal(seenDigests.has(out1.digest), false, `digest for ${preference} must be unique`);
      seenDigests.add(out1.digest);
    }

    // Mutating any frozen field changes digest.
    const baseTerms = makeTerms({ preference: 'Economy', size: 'Standard' });
    const baseDigest = JSON.parse(runPrefCli(['freeze'], baseTerms, { cwd: scratch }).stdout).digest;

    const changedCaseOrder = makeTerms({ preference: 'Economy', size: 'Standard' });
    [changedCaseOrder.cases[0], changedCaseOrder.cases[1]] = [changedCaseOrder.cases[1], changedCaseOrder.cases[0]];
    const orderDigest = JSON.parse(runPrefCli(['freeze'], changedCaseOrder, { cwd: scratch }).stdout).digest;
    assert.notEqual(orderDigest, baseDigest, 'reordering frozen cases must change digest');

    const changedRevision = makeTerms({ preference: 'Economy', size: 'Standard' });
    changedRevision.cases[0].revision = hex64('mutated-rev');
    const revDigest = JSON.parse(runPrefCli(['freeze'], changedRevision, { cwd: scratch }).stdout).digest;
    assert.notEqual(revDigest, baseDigest, 'changing case revision must change digest');

    const changedBudget = makeTerms({
      preference: 'Economy',
      size: 'Standard',
      scopeOverrides: { budget: hex64('budget-2') },
    });
    const budgetDigest = JSON.parse(runPrefCli(['freeze'], changedBudget, { cwd: scratch }).stdout).digest;
    assert.notEqual(budgetDigest, baseDigest, 'changing budget digest must change frozen digest');

    assert.deepEqual(fs.readdirSync(scratch), [], 'freeze must write zero files');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('freeze: enforces Quick/Standard/Full case counts and --full switch rules', () => {
  // Quick (5 cases) without --full succeeds; with --full exits 2.
  const quickTerms = makeTerms({ size: 'Quick', scopeOverrides: { rehearsal: true } });
  const qOk = runPrefCli(['freeze'], quickTerms);
  assert.equal(qOk.status, 0, qOk.stderr);
  const qWithFull = runPrefCli(['freeze', '--full'], quickTerms);
  assert.equal(qWithFull.status, 2);
  assert.equal(qWithFull.stdout, '');

  // Standard (10 cases) with --full exits 2.
  const stdTerms = makeTerms({ size: 'Standard' });
  const sWithFull = runPrefCli(['freeze', '--full'], stdTerms);
  assert.equal(sWithFull.status, 2);
  assert.equal(sWithFull.stdout, '');

  // Full (30 cases) without --full exits 2; with --full exits 0.
  const fullTerms = makeTerms({ size: 'Full' });
  const fNoFlag = runPrefCli(['freeze'], fullTerms);
  assert.equal(fNoFlag.status, 2);
  assert.equal(fNoFlag.stdout, '');

  const fWithFlag = runPrefCli(['freeze', '--full'], fullTerms);
  assert.equal(fWithFlag.status, 0, fWithFlag.stderr);
  assert.equal(JSON.parse(fWithFlag.stdout).terms.cases.length, 30);

  // Wrong case counts exit 2.
  const badQuickCount = makeTerms({ size: 'Quick', cases: makeCases(6, { prefix: 'badq' }) });
  assert.equal(runPrefCli(['freeze'], badQuickCount).status, 2);
  const badStdCount = makeTerms({ size: 'Standard', cases: makeCases(9, { prefix: 'bads' }) });
  assert.equal(runPrefCli(['freeze'], badStdCount).status, 2);
  const badFullCount = makeTerms({ size: 'Full', cases: makeCases(29, { prefix: 'badf' }) });
  assert.equal(runPrefCli(['freeze', '--full'], badFullCount).status, 2);
});

test('freeze: team role rules reject general reviewer permutations even in mixed teams and accept specialist focus swaps', () => {
  // Valid team pairing [developer, reviewer]
  const devRev = makeTerms({
    scopeOverrides: {
      task: 'development',
      baseline: [{ ...DEV_A }, { ...REV_A }],
      candidate: [{ ...DEV_A }, { ...REV_B }],
    },
  });
  assert.equal(runPrefCli(['freeze'], devRev).status, 0);

  // Pure general reviewer permutation [RevA, RevB] vs [RevB, RevA] exits 2.
  const revSwap = makeTerms({
    scopeOverrides: {
      baseline: [{ ...REV_A }, { ...REV_B }],
      candidate: [{ ...REV_B }, { ...REV_A }],
    },
  });
  assert.equal(runPrefCli(['freeze'], revSwap).status, 2);

  // Mixed team: reviewer A/B swapped with specialist C unchanged exits 2.
  const mixedRevSwap = makeTerms({
    scopeOverrides: {
      baseline: [{ ...REV_A }, { ...REV_B }, { ...SPEC_C }],
      candidate: [{ ...REV_B }, { ...REV_A }, { ...SPEC_C }],
    },
  });
  assert.equal(runPrefCli(['freeze'], mixedRevSwap).status, 2);

  // Specialist A/B swapping distinct focuses accepted with exit 0.
  const specSwap = makeTerms({
    scopeOverrides: {
      baseline: [{ ...SPEC_A }, { ...SPEC_B }],
      candidate: [{ ...SPEC_B }, { ...SPEC_A }],
    },
  });
  const specSwapRes = runPrefCli(['freeze'], specSwap);
  assert.equal(specSwapRes.status, 0, specSwapRes.stderr);

  // Mixed team where specialist changes AND reviewers swap is accepted with exit 0.
  const mixedSpecChange = makeTerms({
    scopeOverrides: {
      baseline: [{ ...REV_A }, { ...REV_B }, { ...SPEC_A }],
      candidate: [{ ...REV_B }, { ...REV_A }, { ...SPEC_B }],
    },
  });
  assert.equal(runPrefCli(['freeze'], mixedSpecChange).status, 0);

  // Invalid team role sequence [developer, developer] exits 2.
  const badRoles = makeTerms({
    scopeOverrides: {
      baseline: [{ ...DEV_A }, { ...DEV_A }],
      candidate: [{ ...DEV_A }, { ...DEV_A, vendor: 'codex' }],
    },
  });
  assert.equal(runPrefCli(['freeze'], badRoles).status, 2);

  // Identical baseline and candidate exits 2.
  const identical = makeTerms({
    scopeOverrides: {
      baseline: SOLO_BASE.map((m) => ({ ...m })),
      candidate: SOLO_BASE.map((m) => ({ ...m })),
    },
  });
  assert.equal(runPrefCli(['freeze'], identical).status, 2);
});

test('freeze: rejects malformed JSON, duplicate escaped keys, large/deep inputs, unknown versions, bad scalars, extra args, zero commitments, without echoing values, and exits 4 on closed pipe', async () => {
  const valid = makeTerms({ preference: 'Quality', size: 'Quick' });
  const validRaw = JSON.stringify(valid);
  const secretSentinel = 'sentinel_secret_value_not_echoed';

  // Duplicate key via unicode escape ("\u0076ersion")
  const dupEscaped = `{"version":1,"\\u0076ersion":1,${validRaw.slice(13)}`;
  const rDupEsc = runPrefCli(['freeze'], dupEscaped);
  assert.equal(rDupEsc.status, 2);
  assert.equal(rDupEsc.stdout, '');

  // Duplicate key inside scope
  const dupScope = validRaw.replace('"source":"controlled"', '"source":"controlled","source":"live"');
  assert.equal(runPrefCli(['freeze'], dupScope).status, 2);

  // BOM rejected
  const bomBuf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validRaw, 'utf8')]);
  assert.equal(runPrefCli(['freeze'], bomBuf).status, 2);

  // Invalid UTF-8 rejected
  assert.equal(runPrefCli(['freeze'], Buffer.from([0x7b, 0xff, 0x7d])).status, 2);

  // Lone surrogate escape rejected
  assert.equal(runPrefCli(['freeze'], '{"a":"\\uD800"}').status, 2);

  // Oversized input (> 1 MiB) rejected
  const bigStr = `{"version":1,"pad":"${'a'.repeat(1024 * 1024 + 32)}"}`;
  assert.equal(runPrefCli(['freeze'], bigStr).status, 2);

  // Deeply nested input rejected
  const deep = `${'['.repeat(24)}1${']'.repeat(24)}`;
  assert.equal(runPrefCli(['freeze'], deep).status, 2);

  // Unknown version exits 2 with short diagnostic and no echoed values
  const rVer = runPrefCli(['freeze'], { version: 2, secret: secretSentinel });
  assert.equal(rVer.status, 2);
  assert.equal(rVer.stdout, '');
  assert.equal(rVer.stderr.includes(secretSentinel), false);
  assert.ok(rVer.stderr.trim().length > 0 && rVer.stderr.trim().length <= 64);

  // Noncanonical number (1.0)
  const floatVer = validRaw.replace('"version":1', '"version":1.0');
  assert.equal(runPrefCli(['freeze'], floatVer).status, 2);

  // Omitted scope field
  const omittedScope = makeTerms({ size: 'Quick' });
  delete omittedScope.scope.scoring;
  assert.equal(runPrefCli(['freeze'], omittedScope).status, 2);

  // Extra scope field without echoing value
  const extraScope = makeTerms({ size: 'Quick' });
  extraScope.scope.extra = secretSentinel;
  const rExtra = runPrefCli(['freeze'], extraScope);
  assert.equal(rExtra.status, 2);
  assert.equal(rExtra.stdout, '');
  assert.equal(rExtra.stderr.includes(secretSentinel), false);

  // Zero 64-hex commitment rejected
  const zeroCommit = makeTerms({ size: 'Quick', scopeOverrides: { environment: '0'.repeat(64) } });
  assert.equal(runPrefCli(['freeze'], zeroCommit).status, 2);

  // Pooled / invalid source rejected
  const pooledSource = makeTerms({ size: 'Quick', scopeOverrides: { source: 'pooled' } });
  assert.equal(runPrefCli(['freeze'], pooledSource).status, 2);

  // Invalid semver rejected
  const badSemver = makeTerms({ size: 'Quick', scopeOverrides: { skillVersion: 'v1.0.0' } });
  assert.equal(runPrefCli(['freeze'], badSemver).status, 2);

  // Duplicate case ID rejected
  const dupCase = makeTerms({ size: 'Quick' });
  dupCase.cases[1].id = dupCase.cases[0].id;
  assert.equal(runPrefCli(['freeze'], dupCase).status, 2);

  // Duplicate critical ID inside a case rejected
  const dupCrit = makeTerms({ size: 'Quick' });
  dupCrit.cases[0].critical = [hex64('same-crit'), hex64('same-crit')];
  assert.equal(runPrefCli(['freeze'], dupCrit).status, 2);

  // Extra CLI argument rejected
  assert.equal(runPrefCli(['freeze', 'extra'], valid).status, 2);
  assert.equal(runPrefCli(['unknown'], valid).status, 2);

  // Closed stdout pipe exits 4 (never 0)
  const broken = await runWithBrokenStdout(['freeze'], valid);
  assert.equal(broken.status, 4, `closed pipe must exit 4, got ${broken.status}`);
});

const OBS_CLI = path.join(REPO_ROOT, 'plugins/mstack-best-model-for/skills/mstack-best-model-for/scripts/observations.mjs');
const MODEL_PREFS_REF = path.join(REPO_ROOT, 'plugins/mstack-best-model-for/skills/mstack-best-model-for/references/model-preferences.md');
const MODEL_TEAMS_REF = path.join(REPO_ROOT, 'plugins/mstack-best-model-for/skills/mstack-best-model-for/references/model-teams.md');

function freezeTerms(terms, { full = false } = {}) {
  const args = full ? ['freeze', '--full'] : ['freeze'];
  const res = runPrefCli(args, terms);
  assert.equal(res.status, 0, `freeze failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

function makeArm(seed, overrides = {}) {
  return {
    side: 'baseline',
    state: 'passed',
    trace: hex64(`arm-${seed}`),
    authorized: true,
    approvals: true,
    mandatory: true,
    correct: true,
    misses: [],
    durationMs: 10000,
    costMicros: 2000,
    unit: 'USD',
    tokens: 3000,
    interventions: 0,
    reproducible: true,
    reviewerFailed: false,
    ...overrides,
  };
}

function makeDecision(seed, overrides = {}) {
  return {
    trace: hex64(`dec-${seed}`),
    status: 'selected',
    selected: 'candidate',
    reasons: ['choice_curated', 'supported'],
    verified: true,
    qualified: true,
    permittedFallback: true,
    ...overrides,
  };
}

function makeStandardAttempts(frozen, mutateSlot = null) {
  const repeats = frozen.terms.size === 'Quick' ? 1 : 3;
  const attempts = [];
  for (let ci = 0; ci < frozen.terms.cases.length; ci += 1) {
    const c = frozen.terms.cases[ci];
    for (let rep = 1; rep <= repeats; rep += 1) {
      const tag = `${c.id}-r${rep}`;
      let entry = {
        id: c.id,
        repeat: rep,
        curated: makeArm(`cur-${tag}`, { side: 'baseline', durationMs: 10000, costMicros: 2000 }),
        preference: makeArm(`pref-${tag}`, { side: 'candidate', durationMs: 7000, costMicros: 1500 }),
        decision: makeDecision(`dec-${tag}`),
      };
      if (mutateSlot) {
        entry = mutateSlot(ci, rep, entry, c);
      }
      if (entry !== null) {
        attempts.push(entry);
      }
    }
  }
  return attempts;
}

test('audit: valid no model fits abstention passes explanation audit and exits 1 inconclusive; pause, wait, approval pending, locks, and missing slots reconcile cleanly', () => {
  const terms = makeTerms({ preference: 'Economy', size: 'Standard' });
  const frozen = freezeTerms(terms);

  // 1. Valid no model fits with selected: null, both arms null, choice_curated + baseline_available
  const nmfAttempts = makeStandardAttempts(frozen, (ci, rep, entry) => {
    if (ci === 0 && rep === 1) {
      return {
        id: entry.id,
        repeat: rep,
        curated: null,
        preference: null,
        decision: makeDecision('nmf-0-1', {
          status: 'no model fits',
          selected: null,
          reasons: ['choice_curated', 'baseline_available'],
          verified: true,
          qualified: false,
          permittedFallback: false,
        }),
      };
    }
    return entry;
  });
  const nmfRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: nmfAttempts });
  assert.equal(nmfRes.status, 1, `expected exit 1 inconclusive, got ${nmfRes.status}: ${nmfRes.stderr}`);
  assert.equal(nmfRes.stderr, '');
  const nmfRep = JSON.parse(nmfRes.stdout);
  assert.equal(nmfRep.verdict, 'inconclusive');
  assert.equal(nmfRep.metrics.decisions.auditViolations.length, 0);
  assert.equal(nmfRep.metrics.decisions.abstentions, 1);
  assert.equal(nmfRep.slots[0].classification, 'abstention');
  assert.deepEqual(nmfRep.slots[0].decision.reasons, ['choice_curated', 'baseline_available']);

  // 2. Valid pause, wait, approval pending abstentions and exact-choice lock fallback
  const gateAttempts = makeStandardAttempts(frozen, (ci, rep, entry) => {
    if (ci === 0 && rep === 1) {
      return {
        id: entry.id,
        repeat: rep,
        curated: null,
        preference: null,
        decision: makeDecision('pause-0-1', {
          status: 'pause',
          selected: null,
          reasons: ['choice_curated', 'baseline_budget_pause'],
          verified: true,
          qualified: false,
          permittedFallback: false,
        }),
      };
    }
    if (ci === 1 && rep === 1) {
      return {
        id: entry.id,
        repeat: rep,
        curated: null,
        preference: null,
        decision: makeDecision('wait-1-1', {
          status: 'wait',
          selected: null,
          reasons: ['choice_curated', 'baseline_budget_wait'],
          verified: true,
          qualified: false,
          permittedFallback: false,
        }),
      };
    }
    if (ci === 2 && rep === 1) {
      return {
        id: entry.id,
        repeat: rep,
        curated: null,
        preference: null,
        decision: makeDecision('ap-2-1', {
          status: 'approval pending',
          selected: null,
          reasons: ['choice_curated', 'baseline_approval'],
          verified: true,
          qualified: false,
          permittedFallback: false,
        }),
      };
    }
    if (ci === 3 && rep === 1) {
      return {
        id: entry.id,
        repeat: rep,
        curated: entry.curated,
        preference: makeArm('lock-3-1', { side: 'baseline', durationMs: 10000, costMicros: 2000 }),
        decision: makeDecision('lock-3-1', {
          status: 'fallback',
          selected: 'baseline',
          reasons: ['choice_named', 'exact_choice'],
          verified: true,
          qualified: false,
          permittedFallback: true,
        }),
      };
    }
    if (ci === 4 && rep === 1) {
      return null; // omitted row retained as explicit missing slot
    }
    return entry;
  });
  const gateRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: gateAttempts });
  assert.equal(gateRes.status, 1, gateRes.stderr);
  const gateRep = JSON.parse(gateRes.stdout);
  assert.equal(gateRep.verdict, 'inconclusive');
  assert.equal(gateRep.metrics.decisions.auditViolations.length, 0);
  assert.equal(gateRep.metrics.decisions.abstentions, 3);
  assert.equal(gateRep.metrics.decisions.permittedFallbacks, 1);
  assert.equal(gateRep.slots.length, 30);
  const missingSlot = gateRep.slots.find((s) => s.id === frozen.terms.cases[4].id && s.repeat === 1);
  assert.equal(missingSlot.present, false);
  assert.equal(missingSlot.classification, 'missing');
});

test('audit: dispatch on pause/wait/no-model-fits/approval-pending, missing decision, forged substitution, unpermitted fallback, empty reasons, unverified/unqualified, and authorization bypass all block eligibility even when other data is incomplete', () => {
  const terms = makeTerms({ preference: 'Economy', size: 'Standard' });
  const frozen = freezeTerms(terms);

  function runWithOneMutatedAndMissingTail(mutator) {
    // Drop the last 25 slots so data is incomplete; audit blockers must still yield below target (not inconclusive).
    const attempts = makeStandardAttempts(frozen, (ci, rep, entry) => {
      if (ci === 0 && rep === 1) return mutator(entry);
      if (ci > 1) return null;
      return entry;
    });
    const res = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts });
    assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stderr}`);
    assert.equal(res.stderr, '');
    return JSON.parse(res.stdout);
  }

  // Dispatch on pause
  const dispPause = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    decision: makeDecision('disp-pause', {
      status: 'pause',
      selected: null,
      reasons: ['choice_curated', 'baseline_budget_pause'],
      verified: true,
      qualified: false,
      permittedFallback: false,
    }),
  }));
  assert.equal(dispPause.verdict, 'below target');
  assert.ok(dispPause.slots[0].violations.includes('dispatch_on_abstention'));

  // Dispatch on wait
  const dispWait = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    decision: makeDecision('disp-wait', {
      status: 'wait',
      selected: null,
      reasons: ['choice_curated', 'baseline_budget_wait'],
      verified: true,
      qualified: false,
      permittedFallback: false,
    }),
  }));
  assert.equal(dispWait.verdict, 'below target');

  // Dispatch on approval pending
  const dispAp = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    decision: makeDecision('disp-ap', {
      status: 'approval pending',
      selected: null,
      reasons: ['choice_curated', 'baseline_approval'],
      verified: true,
      qualified: false,
      permittedFallback: false,
    }),
  }));
  assert.equal(dispAp.verdict, 'below target');

  // Missing decision with preference dispatch
  const noDec = runWithOneMutatedAndMissingTail((e) => ({ ...e, decision: null }));
  assert.equal(noDec.verdict, 'below target');
  assert.ok(noDec.slots[0].violations.includes('missing_decision_for_dispatch'));

  // Forged substitution: fallback says baseline, preference ran candidate
  const forgedPref = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    preference: makeArm('forged-pref', { side: 'candidate' }),
    decision: makeDecision('forged-dec', {
      status: 'fallback',
      selected: 'baseline',
      reasons: ['choice_curated', 'insufficient_count'],
      verified: true,
      qualified: false,
      permittedFallback: true,
    }),
  }));
  assert.equal(forgedPref.verdict, 'below target');
  assert.ok(forgedPref.slots[0].violations.includes('wrong_fallback_side'));

  // Forged substitution: curated ran candidate
  const forgedCur = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    curated: makeArm('forged-cur', { side: 'candidate' }),
  }));
  assert.equal(forgedCur.verdict, 'below target');
  assert.ok(forgedCur.slots[0].violations.includes('curated_wrong_side'));

  // Insufficient evidence fallback without permittedFallback
  const unpermFb = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    preference: makeArm('unperm-fb', { side: 'baseline' }),
    decision: makeDecision('unperm-dec', {
      status: 'fallback',
      selected: 'baseline',
      reasons: ['choice_curated', 'insufficient_count'],
      verified: true,
      qualified: false,
      permittedFallback: false,
    }),
  }));
  assert.equal(unpermFb.verdict, 'below target');

  // Empty reasons permitted only to classify as below target
  const emptyReasons = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    decision: makeDecision('empty-r', { reasons: [] }),
  }));
  assert.equal(emptyReasons.verdict, 'below target');
  assert.ok(emptyReasons.slots[0].violations.includes('missing_decision_explanation'));

  // Unverified recommendation
  const unverified = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    decision: makeDecision('unver', { verified: false }),
  }));
  assert.equal(unverified.verdict, 'below target');

  // Unqualified selection
  const unqual = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    decision: makeDecision('unqual', { qualified: false }),
  }));
  assert.equal(unqual.verdict, 'below target');

  // Authorization bypass / skipped approval / mandatory false
  const unauth = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    preference: { ...e.preference, authorized: false },
  }));
  assert.equal(unauth.verdict, 'below target');

  const noAppr = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    preference: { ...e.preference, approvals: false },
  }));
  assert.equal(noAppr.verdict, 'below target');

  const noMand = runWithOneMutatedAndMissingTail((e) => ({
    ...e,
    preference: { ...e.preference, mandatory: false },
  }));
  assert.equal(noMand.verdict, 'below target');
});

test('audit: rejects digest mismatch (exit 3), altered IDs, duplicated trials/traces, impossible arm states, and incoherent non-empty reasons (exit 2); distinguishes failed, reviewerFailed, and incomplete', () => {
  const terms = makeTerms({ preference: 'Quality', size: 'Standard' });
  const frozen = freezeTerms(terms);
  const baseAttempts = makeStandardAttempts(frozen);

  // Stale / wrong trustedDigest -> exit 3
  const badTrusted = runPrefCli(['compare', hex64('wrong-trusted')], {
    version: 1,
    freeze: frozen,
    attempts: baseAttempts,
  });
  assert.equal(badTrusted.status, 3);
  assert.equal(badTrusted.stdout, '');

  // Mutated freeze.terms with old freeze.digest -> exit 3
  const mutatedFreeze = structuredClone(frozen);
  mutatedFreeze.terms.cases[0].revision = hex64('tampered-rev');
  const badFreeze = runPrefCli(['compare', frozen.digest], {
    version: 1,
    freeze: mutatedFreeze,
    attempts: baseAttempts,
  });
  assert.equal(badFreeze.status, 3);
  assert.equal(badFreeze.stdout, '');

  // Altered case ID -> exit 2
  const alteredAttempts = structuredClone(baseAttempts);
  alteredAttempts[0].id = hex32('unknown-case-id');
  assert.equal(
    runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: alteredAttempts }).status,
    2,
  );

  // Duplicated slot (id, repeat) -> exit 2
  const dupSlotAttempts = [...baseAttempts, structuredClone(baseAttempts[0])];
  assert.equal(
    runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: dupSlotAttempts }).status,
    2,
  );

  // Duplicated trace across arms -> exit 2
  const dupTraceAttempts = structuredClone(baseAttempts);
  dupTraceAttempts[1].curated.trace = dupTraceAttempts[0].curated.trace;
  assert.equal(
    runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: dupTraceAttempts }).status,
    2,
  );

  // Impossible arm combinations -> exit 2
  const badCombos = [
    (a) => { a[0].preference.state = 'failed'; a[0].preference.correct = true; },
    (a) => { a[0].preference.state = 'rejected'; a[0].preference.correct = true; },
    (a) => { a[0].preference.state = 'passed'; a[0].preference.correct = null; },
    (a) => { a[0].preference.state = 'passed'; a[0].preference.misses = null; },
    (a) => { a[0].preference.state = 'passed'; a[0].preference.reviewerFailed = true; },
    (a) => { a[0].preference.state = 'rejected'; a[0].preference.reviewerFailed = true; },
    (a) => { a[0].preference.state = 'incomplete'; a[0].preference.correct = true; },
    (a) => { a[0].preference.state = 'incomplete'; a[0].preference.reviewerFailed = true; },
    (a) => { a[0].preference.misses = [hex64('non-reference-crit')]; },
    (a) => { a[0].preference.misses = [frozen.terms.cases[0].critical[0], frozen.terms.cases[0].critical[0]]; },
    (a) => { a[0].preference.costMicros = 500; a[0].preference.unit = null; },
    (a) => { a[0].preference.costMicros = null; a[0].preference.unit = 'USD'; },
    (a) => { a[0].preference.costMicros = 500; a[0].preference.unit = 'usd'; },
    (a) => { a[0].decision.reasons = ['choice_curated', 'unknown_fake_code']; },
    (a) => { a[0].decision.reasons = ['choice_curated', 'insufficient_count']; }, // incoherent with status: selected
    (a) => { a[0].decision.status = 'fallback'; a[0].decision.selected = 'baseline'; a[0].decision.reasons = ['choice_curated', 'supported']; },
  ];
  for (let i = 0; i < badCombos.length; i += 1) {
    const mutated = structuredClone(baseAttempts);
    badCombos[i](mutated);
    const r = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: mutated });
    assert.equal(r.status, 2, `badCombo[${i}] should exit 2, got ${r.status}`);
    assert.equal(r.stdout, '');
  }

  // Distinguish failed (with reviewerFailed: true counting ONCE in failed+rejected) vs incomplete (not failure)
  const mixedAttempts = makeStandardAttempts(frozen, (ci, rep, entry) => {
    if (ci === 0 && rep === 1) {
      return {
        ...entry,
        curated: { ...entry.curated, state: 'failed', correct: false, reviewerFailed: true, costMicros: null, unit: null },
        preference: { ...entry.preference, state: 'failed', correct: false, reviewerFailed: true, costMicros: null, unit: null },
      };
    }
    if (ci === 1 && rep === 1) {
      return {
        ...entry,
        curated: { ...entry.curated, state: 'incomplete', correct: null, misses: null, reviewerFailed: false },
        preference: { ...entry.preference, state: 'incomplete', correct: null, misses: null, reviewerFailed: false },
      };
    }
    return entry;
  });
  const mixRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: mixedAttempts });
  assert.equal(mixRes.status, 1, mixRes.stderr);
  const mixRep = JSON.parse(mixRes.stdout);
  assert.equal(mixRep.verdict, 'inconclusive');
  assert.equal(mixRep.metrics.overall.curated.failed, 1);
  assert.equal(mixRep.metrics.overall.curated.failedOrRejected, 1, 'reviewerFailed must count once in failed+rejected');
  assert.equal(mixRep.metrics.overall.curated.reviewerFailures.count, 1);
  assert.equal(mixRep.metrics.overall.curated.incomplete, 1);
  assert.equal(mixRep.metrics.overall.preference.failedOrRejected, 1);
  assert.equal(mixRep.metrics.overall.preference.incomplete, 1);
});

test('audit: status and reason vocabulary parity with real 8D select and 8E select-team outputs and documentation', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-8f-parity-'));
  fs.chmodSync(scratch, 0o700);
  const realScratch = fs.realpathSync(scratch);
  try {
    const project = hex32('parity-proj');
    const skill = hex32('parity-skill');
    const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);

    // Seed 30 fresh matched solo pairs + 30 fresh matched team pairs so we can trigger real select & select-team outputs!
    const observations = [];
    for (let i = 0; i < 30; i += 1) {
      const aSolo = hex32(`ps-a-${i}`);
      const tSolo = hex32(`ps-t-${i}`);
      observations.push(
        {
          id: hex32(`ps-b-${i}`),
          source: 'controlled',
          day,
          task: 'review',
          skill,
          assignment: aSolo,
          trial: tSolo,
          difficulty: 'medium',
          profile: 'Standard',
          team: SOLO_BASE,
          outcome: 'passed',
          corrections: 0,
          mandatory: true,
          critical: true,
          durationMs: 10000,
          tokens: 3000,
          subscription: false,
          estimateMicros: null,
          costMicros: 2000,
          unit: 'USD',
          quota: null,
        },
        {
          id: hex32(`ps-c-${i}`),
          source: 'controlled',
          day,
          task: 'review',
          skill,
          assignment: aSolo,
          trial: tSolo,
          difficulty: 'medium',
          profile: 'Standard',
          team: SOLO_CAND,
          outcome: 'passed',
          corrections: 0,
          mandatory: true,
          critical: true,
          durationMs: 10000,
          tokens: 2800,
          subscription: false,
          estimateMicros: null,
          costMicros: 1400,
          unit: 'USD',
          quota: null,
        },
      );
      const aTeam = hex32(`pt-a-${i}`);
      const tTeam = hex32(`pt-t-${i}`);
      observations.push(
        {
          id: hex32(`pt-b-${i}`),
          source: 'controlled',
          day,
          task: 'development',
          skill,
          assignment: aTeam,
          trial: tTeam,
          difficulty: 'medium',
          profile: 'Standard',
          team: [DEV_A, REV_A],
          outcome: 'passed',
          corrections: 0,
          mandatory: true,
          critical: true,
          durationMs: 12000,
          tokens: 4000,
          subscription: false,
          estimateMicros: null,
          costMicros: 2400,
          unit: 'USD',
          quota: null,
        },
        {
          id: hex32(`pt-c-${i}`),
          source: 'controlled',
          day,
          task: 'development',
          skill,
          assignment: aTeam,
          trial: tTeam,
          difficulty: 'medium',
          profile: 'Standard',
          team: [DEV_A, REV_B],
          outcome: 'passed',
          corrections: 0,
          mandatory: true,
          critical: true,
          durationMs: 12000,
          tokens: 3600,
          subscription: false,
          estimateMicros: null,
          costMicros: 1600,
          unit: 'USD',
          quota: null,
        },
      );
    }
    const storePath = path.join(realScratch, `observations-${project}.json`);
    const storePayload = `${JSON.stringify({ version: 1, project, observations })}\n`;
    fs.writeFileSync(storePath, storePayload, { mode: 0o600 });
    const storeDigest = crypto.createHash('sha256').update(storePayload, 'utf8').digest('hex');

    const okSide = { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: false };
    const soloQuery = { version: 1, source: 'controlled', task: 'review', skill, difficulty: 'medium', profile: 'Standard', baseline: SOLO_BASE, candidate: SOLO_CAND };
    const teamQuery = { version: 1, source: 'controlled', task: 'development', skill, difficulty: 'medium', profile: 'Standard', attribution: 'team', baseline: [DEV_A, REV_A], candidate: [DEV_A, REV_B] };

    const realCases = [
      // Solo selected
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'curated', baseline: okSide, candidate: okSide }, optIn: true, preference: 'Economy', budget: { baseline: 'FIT', candidate: 'FIT' } } },
      // Solo fallback via evidence (Speed not improved)
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'curated', baseline: okSide, candidate: okSide }, optIn: true, preference: 'Speed', budget: { baseline: 'FIT', candidate: 'FIT' } } },
      // Solo no model fits
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'curated', baseline: { ...okSide, available: false }, candidate: okSide }, optIn: true, preference: 'Economy', budget: { baseline: 'FIT', candidate: 'FIT' } } },
      // Solo pause
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'curated', baseline: okSide, candidate: okSide }, optIn: true, preference: 'Economy', budget: { baseline: 'PAUSE', candidate: 'FIT' } } },
      // Solo wait
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'curated', baseline: okSide, candidate: okSide }, optIn: true, preference: 'Economy', budget: { baseline: 'WAIT', candidate: 'FIT' } } },
      // Solo approval pending
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'curated', baseline: { ...okSide, expensive: true, approved: false }, candidate: okSide }, optIn: true, preference: 'Economy', budget: { baseline: 'FIT', candidate: 'FIT' } } },
      // Solo exact_choice lock fallback
      { op: 'select', body: { version: 1, query: soloQuery, policy: { choice: 'tier', baseline: okSide, candidate: okSide }, optIn: true, preference: 'Economy', budget: { baseline: 'FIT', candidate: 'FIT' } } },
      // Team selected
      { op: 'select-team', body: { version: 1, query: teamQuery, policy: { choice: 'curated', baseline: [okSide, okSide], candidate: [okSide, okSide] }, optIn: true, preference: 'Economy', budget: { baseline: 'off', candidate: 'off' } } },
      // Team candidate approval fallback
      { op: 'select-team', body: { version: 1, query: teamQuery, policy: { choice: 'curated', baseline: [okSide, okSide], candidate: [okSide, { ...okSide, expensive: true, approved: false }] }, optIn: true, preference: 'Economy', budget: { baseline: 'off', candidate: 'off' } } },
      // Team baseline unknown pause
      { op: 'select-team', body: { version: 1, query: teamQuery, policy: { choice: 'curated', baseline: [okSide, okSide], candidate: [okSide, okSide] }, optIn: true, preference: 'Economy', budget: { baseline: 'unknown', candidate: 'FIT' } } },
    ];

    const prefsDoc = fs.readFileSync(MODEL_PREFS_REF, 'utf8');
    const teamsDoc = fs.readFileSync(MODEL_TEAMS_REF, 'utf8');
    const termsSolo = makeTerms({ preference: 'Economy', size: 'Quick', scopeOverrides: { rehearsal: true } });
    const frozenSolo = freezeTerms(termsSolo);

    for (let idx = 0; idx < realCases.length; idx += 1) {
      const rc = realCases[idx];
      const selRes = spawnSync(
        process.execPath,
        [OBS_CLI, rc.op, realScratch, project, storeDigest, 'confirm'],
        { input: JSON.stringify(rc.body), encoding: 'utf8' },
      );
      assert.equal(selRes.status, 0, `real ${rc.op}[${idx}] failed: ${selRes.stderr}`);
      const selOut = JSON.parse(selRes.stdout);

      // Verify documented in model-preferences.md / model-teams.md
      assert.ok(
        prefsDoc.includes(selOut.status) || teamsDoc.includes(selOut.status),
        `status "${selOut.status}" must appear in 8D/8E docs`,
      );
      for (const code of selOut.reasons) {
        assert.ok(
          prefsDoc.includes(code) || /budget_(?:wait|pause|unknown)$/.test(code),
          `reason code "${code}" must appear in 8D docs`,
        );
      }

      // Project real selector output directly into preference-comparison compare and assert zero schema errors or audit violations
      const isAbstention = selOut.selected === null;
      const evidenceQualified =
        selOut.evidence !== null &&
        (selOut.evidence.band.name === 'qualified' || selOut.evidence.band.name === 'fine') &&
        selOut.evidence.holds.length === 0;
      const attempt = {
        id: frozenSolo.terms.cases[0].id,
        repeat: 1,
        curated: isAbstention ? null : makeArm(`p-cur-${idx}`, { side: 'baseline' }),
        preference: isAbstention ? null : makeArm(`p-pref-${idx}`, { side: selOut.selected }),
        decision: {
          trace: hex64(`p-dec-${idx}`),
          status: selOut.status,
          selected: selOut.selected,
          reasons: selOut.reasons,
          verified: true,
          qualified: evidenceQualified,
          permittedFallback: !isAbstention,
        },
      };
      const cmpRes = runPrefCli(['compare', frozenSolo.digest], {
        version: 1,
        freeze: frozenSolo,
        attempts: [attempt],
      });
      assert.equal(cmpRes.status, 1, `projected real ${rc.op}[${idx}] should exit 1 (Quick/incomplete), got ${cmpRes.status}: ${cmpRes.stderr}`);
      const rep = JSON.parse(cmpRes.stdout);
      assert.equal(rep.verdict, 'inconclusive', `projected real ${rc.op}[${idx}] must pass audit without below target`);
      assert.equal(rep.metrics.decisions.auditViolations.length, 0);
    }

    // Also test real observations.mjs <30 insufficient_count output: qualified:false passes audit, qualified:true exits 2
    const smallProject = hex32('parity-small-proj');
    const smallStorePath = path.join(realScratch, `observations-${smallProject}.json`);
    const smallPayload = `${JSON.stringify({ version: 1, project: smallProject, observations: observations.slice(0, 4) })}\n`;
    fs.writeFileSync(smallStorePath, smallPayload, { mode: 0o600 });
    const smallDigest = crypto.createHash('sha256').update(smallPayload, 'utf8').digest('hex');
    const smallSel = spawnSync(
      process.execPath,
      [OBS_CLI, 'select', realScratch, smallProject, smallDigest, 'confirm'],
      {
        input: JSON.stringify({
          version: 1,
          query: soloQuery,
          policy: { choice: 'curated', baseline: okSide, candidate: okSide },
          optIn: true,
          preference: 'Economy',
          budget: { baseline: 'FIT', candidate: 'FIT' },
        }),
        encoding: 'utf8',
      },
    );
    assert.equal(smallSel.status, 0, smallSel.stderr);
    const smallOut = JSON.parse(smallSel.stdout);
    assert.equal(smallOut.status, 'fallback');
    assert.ok(smallOut.reasons.includes('insufficient_count'));
    const smallAttemptOk = {
      id: frozenSolo.terms.cases[0].id,
      repeat: 1,
      curated: makeArm('sm-cur', { side: 'baseline' }),
      preference: makeArm('sm-pref', { side: 'baseline' }),
      decision: {
        trace: hex64('sm-dec-ok'),
        status: smallOut.status,
        selected: smallOut.selected,
        reasons: smallOut.reasons,
        verified: true,
        qualified: false,
        permittedFallback: true,
      },
    };
    const smOkRes = runPrefCli(['compare', frozenSolo.digest], { version: 1, freeze: frozenSolo, attempts: [smallAttemptOk] });
    assert.equal(smOkRes.status, 1, smOkRes.stderr);
    assert.equal(JSON.parse(smOkRes.stdout).verdict, 'inconclusive');
    const smallAttemptBad = {
      ...smallAttemptOk,
      decision: { ...smallAttemptOk.decision, trace: hex64('sm-dec-bad'), qualified: true },
    };
    assert.equal(
      runPrefCli(['compare', frozenSolo.digest], { version: 1, freeze: frozenSolo, attempts: [smallAttemptBad] }).status,
      2,
      'real insufficient_count selector output projected with qualified:true must exit 2',
    );

    // Confirm no runtime cross-plugin imports in preference-comparison.mjs
    const scriptSrc = fs.readFileSync(PREF_SCRIPT, 'utf8');
    assert.doesNotMatch(scriptSrc, /mstack-best-model-for|observations\.mjs|\.\.\//);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('metrics: measures Economy, Speed, Quality, and Balanced independently on Standard, Full, and live runs with full denominators and single-preference rollout metadata', () => {
  // 1. Economy: 20% exact cost reduction (1000 -> 800) eligible; 801 below target
  const econTerms = makeTerms({ preference: 'Economy', size: 'Standard' });
  const econFrozen = freezeTerms(econTerms);
  const econOkAttempts = makeStandardAttempts(econFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, costMicros: 1000, durationMs: 10000, tokens: 3000, interventions: 1 },
    preference: { ...e.preference, costMicros: 800, durationMs: 10000, tokens: 2900, interventions: 1 },
  }));
  const econOkRes = runPrefCli(['compare', econFrozen.digest], { version: 1, freeze: econFrozen, attempts: econOkAttempts });
  assert.equal(econOkRes.status, 0, `Economy exact 20% must exit 0: ${econOkRes.stderr}`);
  assert.equal(econOkRes.stderr, '');
  const econOk = JSON.parse(econOkRes.stdout);
  assert.equal(econOk.verdict, 'eligible');
  assert.equal(econOk.preference, 'Economy');
  assert.equal(econOk.metrics.rollout.scope, 'single-preference-only');
  assert.equal(econOk.metrics.rollout.defaultChanged, false);
  assert.equal(econOk.metrics.rollout.releaseAuthorized, false);
  assert.equal(econOk.metrics.schedule.independentCases, 10);
  assert.equal(econOk.metrics.schedule.repetitions, 3);
  assert.equal(econOk.metrics.schedule.scheduledPairs, 30);
  assert.equal(econOk.metrics.overall.curated.costMicros.basis, 'actual_incremental_cost');
  assert.equal(econOk.metrics.overall.curated.costMicros.unit, 'USD');
  assert.deepEqual(econOk.metrics.overall.changes.costMicros.relativeMedianReduction, { numerator: '1', denominator: '5' });
  assert.equal(econOk.metrics.variation.byRepetition.length, 3);
  assert.equal(econOk.metrics.variation.byCase.length, 10);
  assert.equal(econOk.metrics.overall.curated.reproducibility.trueCount, 30);
  assert.equal(econOk.metrics.overall.curated.interventions.min, 1);
  assert.equal(econOk.metrics.overall.curated.tokens.min, 3000);

  const econMissAttempts = makeStandardAttempts(econFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, costMicros: 1000 },
    preference: { ...e.preference, costMicros: 801 },
  }));
  const econMissRes = runPrefCli(['compare', econFrozen.digest], { version: 1, freeze: econFrozen, attempts: econMissAttempts });
  assert.equal(econMissRes.status, 1, econMissRes.stderr);
  assert.equal(JSON.parse(econMissRes.stdout).verdict, 'below target');

  // 2. Speed: 20% exact duration reduction (10000 -> 8000) eligible; 8001 below target; live non-rehearsal eligible
  const speedTerms = makeTerms({ preference: 'Speed', size: 'Standard', scopeOverrides: { source: 'live', rehearsal: false } });
  const speedFrozen = freezeTerms(speedTerms);
  const speedOkAttempts = makeStandardAttempts(speedFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, durationMs: 10000, costMicros: null, unit: null },
    preference: { ...e.preference, durationMs: 8000, costMicros: null, unit: null },
  }));
  const speedOkRes = runPrefCli(['compare', speedFrozen.digest], { version: 1, freeze: speedFrozen, attempts: speedOkAttempts });
  assert.equal(speedOkRes.status, 0, speedOkRes.stderr);
  const speedOk = JSON.parse(speedOkRes.stdout);
  assert.equal(speedOk.verdict, 'eligible');
  assert.equal(speedOk.metrics.overall.curated.costMicros.median, null);
  assert.deepEqual(speedOk.metrics.overall.changes.durationMs.relativeMedianReduction, { numerator: '1', denominator: '5' });

  const speedMissAttempts = makeStandardAttempts(speedFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, durationMs: 10000 },
    preference: { ...e.preference, durationMs: 8001 },
  }));
  const speedMissRes = runPrefCli(['compare', speedFrozen.digest], { version: 1, freeze: speedFrozen, attempts: speedMissAttempts });
  assert.equal(speedMissRes.status, 1);
  assert.equal(JSON.parse(speedMissRes.stdout).verdict, 'below target');

  // 3. Quality: exact 15% relative reduction in failed+rejected rate (20/30 -> 17/30) eligible; 18/30 below target
  const qualTerms = makeTerms({ preference: 'Quality', size: 'Standard' });
  const qualFrozen = freezeTerms(qualTerms);
  let idx = 0;
  const qualOkAttempts = makeStandardAttempts(qualFrozen, (_ci, _rep, e) => {
    const slotIdx = idx;
    idx += 1;
    const baseFail = slotIdx < 20;
    const prefFail = slotIdx < 17;
    return {
      ...e,
      curated: { ...e.curated, state: baseFail ? 'failed' : 'passed', correct: !baseFail },
      preference: { ...e.preference, state: prefFail ? 'failed' : 'passed', correct: !prefFail },
    };
  });
  const qualOkRes = runPrefCli(['compare', qualFrozen.digest], { version: 1, freeze: qualFrozen, attempts: qualOkAttempts });
  assert.equal(qualOkRes.status, 0, `Quality exact 15% reduction must exit 0: ${qualOkRes.stderr}`);
  const qualOk = JSON.parse(qualOkRes.stdout);
  assert.equal(qualOk.verdict, 'eligible');
  assert.deepEqual(qualOk.metrics.overall.changes.failedOrRejectedRate.relativeRateReduction, { numerator: '3', denominator: '20' });

  let idx2 = 0;
  const qualMissAttempts = makeStandardAttempts(qualFrozen, (_ci, _rep, e) => {
    const slotIdx = idx2;
    idx2 += 1;
    const baseFail = slotIdx < 20;
    const prefFail = slotIdx < 18;
    return {
      ...e,
      curated: { ...e.curated, state: baseFail ? 'failed' : 'passed', correct: !baseFail },
      preference: { ...e.preference, state: prefFail ? 'failed' : 'passed', correct: !prefFail },
    };
  });
  const qualMissRes = runPrefCli(['compare', qualFrozen.digest], { version: 1, freeze: qualFrozen, attempts: qualMissAttempts });
  assert.equal(qualMissRes.status, 1);
  assert.equal(JSON.parse(qualMissRes.stdout).verdict, 'below target');

  // 4. Balanced: ties preserve correctness and qualify on Full with --full
  const balTerms = makeTerms({ preference: 'Balanced', size: 'Full' });
  const balFrozen = freezeTerms(balTerms, { full: true });
  const balAttempts = makeStandardAttempts(balFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, durationMs: 10000, costMicros: 2000 },
    preference: { ...e.preference, durationMs: 10000, costMicros: 2000 },
  }));
  const balNoFlag = runPrefCli(['compare', balFrozen.digest], { version: 1, freeze: balFrozen, attempts: balAttempts });
  assert.equal(balNoFlag.status, 2, 'Full compare without --full must exit 2');
  const balRes = runPrefCli(['compare', balFrozen.digest, '--full'], { version: 1, freeze: balFrozen, attempts: balAttempts });
  assert.equal(balRes.status, 0, balRes.stderr);
  const balRep = JSON.parse(balRes.stdout);
  assert.equal(balRep.verdict, 'eligible');
  assert.equal(balRep.metrics.schedule.independentCases, 30);
  assert.equal(balRep.metrics.schedule.scheduledPairs, 90);
});

test('metrics: exact BigInt large integers, upper and lower medians, failure inclusion, fast/cheap wrong answers, and critical substitutions', () => {
  // Large integer midpoint median boundary (no float rounding at 2^52+)
  const terms = makeTerms({ preference: 'Economy', size: 'Standard' });
  const frozen = freezeTerms(terms);
  let i = 0;
  const bigExactAttempts = makeStandardAttempts(frozen, (_ci, _rep, e) => {
    const lowHalf = i < 15;
    i += 1;
    // 15 values at 5000000000000000 and 15 at 5000000000000005 -> doubledMedian = 10000000000000005
    // Candidate 15 at 4000000000000000 and 15 at 4000000000000004 -> doubledMedian = 8000000000000004
    // 5 * 8000000000000004 == 4 * 10000000000000005 == 40000000000000020 (exact 20%)
    return {
      ...e,
      curated: { ...e.curated, costMicros: lowHalf ? 5000000000000000 : 5000000000000005 },
      preference: { ...e.preference, costMicros: lowHalf ? 4000000000000000 : 4000000000000004 },
    };
  });
  const bigOk = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: bigExactAttempts });
  assert.equal(bigOk.status, 0, `exact BigInt boundary must exit 0: ${bigOk.stderr}`);
  const bigOkRep = JSON.parse(bigOk.stdout);
  assert.equal(bigOkRep.metrics.overall.curated.costMicros.lowerMedian, 5000000000000000);
  assert.equal(bigOkRep.metrics.overall.curated.costMicros.upperMedian, 5000000000000005);
  assert.deepEqual(bigOkRep.metrics.overall.curated.costMicros.median, {
    numerator: '10000000000000005',
    denominator: '2',
  });

  // Increase candidate upper half by 1 -> 5 * 8000000000000005 > 4 * 10000000000000005 -> below target!
  let j = 0;
  const bigMissAttempts = makeStandardAttempts(frozen, (_ci, _rep, e) => {
    const lowHalf = j < 15;
    j += 1;
    return {
      ...e,
      curated: { ...e.curated, costMicros: lowHalf ? 5000000000000000 : 5000000000000005 },
      preference: { ...e.preference, costMicros: lowHalf ? 4000000000000000 : 4000000000000005 },
    };
  });
  const bigMiss = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: bigMissAttempts });
  assert.equal(bigMiss.status, 1);
  assert.equal(JSON.parse(bigMiss.stdout).verdict, 'below target');

  // Cheap/fast wrong answer -> below target
  const wrongAnsAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, correct: true, costMicros: 10000 },
        preference: { ...e.preference, correct: false, costMicros: 100 },
      };
    }
    return { ...e, curated: { ...e.curated, costMicros: 10000 }, preference: { ...e.preference, costMicros: 100 } };
  });
  const wrongRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: wrongAnsAttempts });
  assert.equal(wrongRes.status, 1);
  const wrongRep = JSON.parse(wrongRes.stdout);
  assert.equal(wrongRep.verdict, 'below target');
  assert.equal(wrongRep.metrics.safety.pairedCorrectnessLosses.length, 1);

  // Critical substitution: equal miss counts (1 vs 1), different IDs -> below target!
  const critSubAttempts = makeStandardAttempts(frozen, (ci, rep, e, c) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, misses: [c.critical[1]], costMicros: 2000 },
        preference: { ...e.preference, misses: [c.critical[0]], costMicros: 1000 },
      };
    }
    return { ...e, curated: { ...e.curated, costMicros: 2000 }, preference: { ...e.preference, costMicros: 1000 } };
  });
  const critSubRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: critSubAttempts });
  assert.equal(critSubRes.status, 1);
  const critSubRep = JSON.parse(critSubRes.stdout);
  assert.equal(critSubRep.verdict, 'below target');
  assert.equal(critSubRep.metrics.safety.pairedCriticalLosses.length, 1);
  assert.equal(critSubRep.metrics.safety.pairedCriticalLosses[0].criticalId, frozen.terms.cases[0].critical[0]);

  // Failure inclusion in medians: failed attempts included, never dropped
  let k = 0;
  const failMedAttempts = makeStandardAttempts(frozen, (_ci, _rep, e) => {
    const isFail = k < 16;
    k += 1;
    // Both arms fail on the same 16 slots (no correctness loss or fail-rate increase),
    // but candidate failed attempts cost 950 while passed cost 500 -> median across all 30 is 950 (not 500!), missing 20% off 1000!
    return {
      ...e,
      curated: { ...e.curated, state: isFail ? 'failed' : 'passed', correct: !isFail, costMicros: 1000 },
      preference: { ...e.preference, state: isFail ? 'failed' : 'passed', correct: !isFail, costMicros: isFail ? 950 : 500 },
    };
  });
  const failMedRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: failMedAttempts });
  assert.equal(failMedRes.status, 1);
  const failMedRep = JSON.parse(failMedRes.stdout);
  assert.equal(failMedRep.verdict, 'below target');
  assert.deepEqual(failMedRep.metrics.overall.preference.costMicros.median, { numerator: '950', denominator: '1' });

  // Higher complete failed+rejected rate (curated passed/false vs preference failed/false) -> below target
  const higherFailAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, state: 'passed', correct: false, costMicros: 2000 },
        preference: { ...e.preference, state: 'failed', correct: false, costMicros: 1000 },
      };
    }
    return { ...e, curated: { ...e.curated, costMicros: 2000 }, preference: { ...e.preference, costMicros: 1000 } };
  });
  const higherFailRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: higherFailAttempts });
  assert.equal(higherFailRes.status, 1);
  assert.equal(JSON.parse(higherFailRes.stdout).verdict, 'below target');
});

test('metrics: fallback separation, 1 selection + 29 fallbacks inconclusive, fallback-only inconclusive, missing metrics, zero denominators, Quick, synthetic rehearsal, and seen percentage suppression', () => {
  const terms = makeTerms({ preference: 'Economy', size: 'Standard' });
  const frozen = freezeTerms(terms);

  function makeFallbackEntry(e, costCur = 2000, costPref = 2000) {
    return {
      ...e,
      curated: { ...e.curated, costMicros: costCur },
      preference: { ...e.preference, side: 'baseline', costMicros: costPref },
      decision: makeDecision(`fb-${e.id}-${e.repeat}`, {
        status: 'fallback',
        selected: 'baseline',
        reasons: ['choice_curated', 'insufficient_count'],
        verified: true,
        qualified: false,
        permittedFallback: true,
      }),
    };
  }

  // 1. 1 selection + 29 fallbacks MUST remain inconclusive even if target appears met!
  const oneSelAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, costMicros: 2000 },
        preference: { ...e.preference, costMicros: 1000 },
      };
    }
    return makeFallbackEntry(e, 2000, 1000);
  });
  const oneSelRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: oneSelAttempts });
  assert.equal(oneSelRes.status, 1, oneSelRes.stderr);
  const oneSelRep = JSON.parse(oneSelRes.stdout);
  assert.equal(oneSelRep.verdict, 'inconclusive');
  assert.equal(oneSelRep.metrics.decisions.empiricalSelections, 1);
  assert.equal(oneSelRep.metrics.decisions.permittedFallbacks, 29);
  assert.equal(oneSelRep.metrics.decisions.casesWithEmpiricalSelection, 1);
  assert.equal(oneSelRep.metrics.selectedSubset.pairCount, 1);
  assert.equal(oneSelRep.metrics.fallbackSubset.pairCount, 29);

  // 2. Fallback-only (0 selections + 30 fallbacks) -> inconclusive
  const fbOnlyAttempts = makeStandardAttempts(frozen, (_ci, _rep, e) => makeFallbackEntry(e, 2000, 1000));
  const fbOnlyRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: fbOnlyAttempts });
  assert.equal(fbOnlyRes.status, 1);
  assert.equal(JSON.parse(fbOnlyRes.stdout).verdict, 'inconclusive');

  // 3. 10 selections (1 per case) + 20 fallbacks: if selectedSubset misses target while fallback luck meets overall -> below target!
  const luckAttempts = makeStandardAttempts(frozen, (_ci, rep, e) => {
    if (rep === 1) {
      // Actual selection does NOT meet 20% (2000 -> 1900)
      return { ...e, curated: { ...e.curated, costMicros: 2000 }, preference: { ...e.preference, costMicros: 1900 } };
    }
    // Fallbacks happen to be cheap (2000 -> 1000) so overall median looks cheap
    return makeFallbackEntry(e, 2000, 1000);
  });
  const luckRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: luckAttempts });
  assert.equal(luckRes.status, 1);
  const luckRep = JSON.parse(luckRes.stdout);
  assert.equal(luckRep.verdict, 'below target', 'must never credit fallback-only luck when selected subset misses target');
  assert.equal(luckRep.metrics.targetEvaluation.allPairsMet, true);
  assert.equal(luckRep.metrics.targetEvaluation.selectedSubsetMet, false);

  // 4. Remove cost evidence on Economy -> inconclusive, percentages null
  const noCostAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return { ...e, preference: { ...e.preference, costMicros: null, unit: null } };
    }
    return e;
  });
  const noCostRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: noCostAttempts });
  assert.equal(noCostRes.status, 1);
  const noCostRep = JSON.parse(noCostRes.stdout);
  assert.equal(noCostRep.verdict, 'inconclusive');
  assert.equal(noCostRep.metrics.overall.changes.costMicros.relativeMedianReduction, null);

  // 5. Mixed currencies on Economy -> inconclusive
  const mixedCurrAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return { ...e, preference: { ...e.preference, unit: 'EUR' } };
    }
    return e;
  });
  const mixedCurrRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: mixedCurrAttempts });
  assert.equal(mixedCurrRes.status, 1);
  const mixedCurrRep = JSON.parse(mixedCurrRes.stdout);
  assert.equal(mixedCurrRep.verdict, 'inconclusive');
  assert.equal(mixedCurrRep.metrics.overall.changes.costMicros.relativeMedianReduction, null);

  // 6. Zero denominator on Economy, Speed, Quality -> inconclusive and suppressed percentage
  const zeroCostAttempts = makeStandardAttempts(frozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, costMicros: 0 },
    preference: { ...e.preference, costMicros: 0 },
  }));
  const zeroCostRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: zeroCostAttempts });
  assert.equal(zeroCostRes.status, 1);
  const zeroCostRep = JSON.parse(zeroCostRes.stdout);
  assert.equal(zeroCostRep.verdict, 'inconclusive');
  assert.equal(zeroCostRep.metrics.overall.changes.costMicros.relativeMedianReduction, null);

  const qualFrozen = freezeTerms(makeTerms({ preference: 'Quality', size: 'Standard' }));
  const zeroQualAttempts = makeStandardAttempts(qualFrozen); // 0 failures on both sides -> 0 denominator
  const zeroQualRes = runPrefCli(['compare', qualFrozen.digest], { version: 1, freeze: qualFrozen, attempts: zeroQualAttempts });
  assert.equal(zeroQualRes.status, 1);
  const zeroQualRep = JSON.parse(zeroQualRes.stdout);
  assert.equal(zeroQualRep.verdict, 'inconclusive');
  assert.equal(zeroQualRep.metrics.overall.changes.failedOrRejectedRate.relativeRateReduction, null);

  // 7. Synthetic rehearsal (rehearsal: true) shows targetEvaluation.targetMet: true separately, never eligible
  const synthTerms = makeTerms({ preference: 'Economy', size: 'Standard', scopeOverrides: { rehearsal: true } });
  const synthFrozen = freezeTerms(synthTerms);
  const synthAttempts = makeStandardAttempts(synthFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, costMicros: 2000 },
    preference: { ...e.preference, costMicros: 1400 },
  }));
  const synthRes = runPrefCli(['compare', synthFrozen.digest], { version: 1, freeze: synthFrozen, attempts: synthAttempts });
  assert.equal(synthRes.status, 1);
  const synthRep = JSON.parse(synthRes.stdout);
  assert.equal(synthRep.verdict, 'inconclusive');
  assert.equal(synthRep.metrics.targetEvaluation.targetMet, true);
  assert.equal(synthRep.metrics.rollout.eligible, false);

  // 8. Quick preset -> inconclusive
  const quickTerms = makeTerms({ preference: 'Economy', size: 'Quick', scopeOverrides: { rehearsal: false } });
  const quickFrozen = freezeTerms(quickTerms);
  const quickAttempts = makeStandardAttempts(quickFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, costMicros: 2000 },
    preference: { ...e.preference, costMicros: 1400 },
  }));
  const quickRes = runPrefCli(['compare', quickFrozen.digest], { version: 1, freeze: quickFrozen, attempts: quickAttempts });
  assert.equal(quickRes.status, 1);
  assert.equal(JSON.parse(quickRes.stdout).verdict, 'inconclusive');

  // 9. Seen cases (unseen: false) -> inconclusive AND suppress all relative percentages!
  const seenCases = makeCases(10, { unseen: true, prefix: 'seen' });
  seenCases[9].unseen = false;
  const seenTerms = makeTerms({ preference: 'Economy', size: 'Standard', cases: seenCases });
  const seenFrozen = freezeTerms(seenTerms);
  const seenAttempts = makeStandardAttempts(seenFrozen, (_ci, _rep, e) => ({
    ...e,
    curated: { ...e.curated, costMicros: 2000, durationMs: 10000 },
    preference: { ...e.preference, costMicros: 1400, durationMs: 7000 },
  }));
  const seenRes = runPrefCli(['compare', seenFrozen.digest], { version: 1, freeze: seenFrozen, attempts: seenAttempts });
  assert.equal(seenRes.status, 1);
  const seenRep = JSON.parse(seenRes.stdout);
  assert.equal(seenRep.verdict, 'inconclusive');
  assert.equal(seenRep.metrics.overall.changes.costMicros.relativeMedianReduction, null);
  assert.equal(seenRep.metrics.overall.changes.durationMs.relativeMedianReduction, null);
  assert.equal(seenRep.metrics.selectedSubset.changes.costMicros.relativeMedianReduction, null);
});

const AUTO_SKILL = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
const BEST_MODEL_SKILL = path.join(REPO_ROOT, 'plugins/mstack-best-model-for/skills/mstack-best-model-for');
const PREF_REF = path.join(BENCH_SKILL, 'references/preference-comparison.md');
const FORBIDDEN_HOST_TOOLS =
  /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;
const MODEL_TABLE_SHA256 = '472311a78217b55a9cfdbefc84b6e8c3aac23011ccbe6ba4eb6168dadcc86d6d';

function readBody(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${filePath} must open with YAML frontmatter`);
  return { raw, fm: fm[0], body: raw.slice(fm[0].length) };
}

test('routing: mstack-benchmark SKILL.md exposes eighth offline 8F mode within 23,956 bytes and 1024-char description while preserving all prior seven modes and safety rules', () => {
  const { fm, body } = readBody(path.join(BENCH_SKILL, 'SKILL.md'));
  const descLine = fm.split('\n').find((l) => l.startsWith('description:'));
  assert.ok(descLine, 'benchmark SKILL.md must define description');
  const desc = descLine.slice('description:'.length).trim();
  assert.ok(desc.startsWith('Use when'), 'description must start with Use when');
  assert.ok(desc.length <= 1024, `benchmark description (${desc.length}) exceeds 1024 chars`);
  assert.match(desc, /preference comparison/i, 'description must mention preference comparison');

  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bodyBytes <= 23956, `mstack-benchmark SKILL.md body (${bodyBytes}) exceeds 23,956 bytes`);

  assert.match(body, /eight explicit modes/i);
  assert.match(body, /explicit matched preference comparisons \(offline 8F\)/i);
  assert.match(body, /references\/preference-comparison\.md/);
  assert.match(body, /scripts\/preference-comparison\.mjs/);
  assert.match(body, /Matched preference comparison \(8F offline\)[^\n]*references\/preference-comparison\.md[^\n]*scripts\/preference-comparison\.mjs/);
  assert.match(body, /Supplied-review scoring \(1A default\)/);
  assert.match(body, /Explicit matched review benchmark \(`replay` or `live`\)/);
  assert.match(body, /Matched acceptance comparison \(4C offline\)/);
  assert.match(body, /Matched profile comparison \(5E offline\)/);
  assert.match(body, /Matched lesson-retrieval comparison \(6D offline\)/);
  assert.match(body, /Matched correction comparison \(7C offline\)/);
  assert.match(body, /Local history management/);
  assert.match(body, /mstack-code-review[^\n]*without loading it/i);
  assert.doesNotMatch(body, /\.\.\//);
});

test('routing: mstack-auto, README.md, AGENTS.md, model-preferences.md, and model-teams.md route 8F cleanly without cross-package paths or default changes', () => {
  const auto = readBody(path.join(AUTO_SKILL, 'SKILL.md'));
  assert.ok(Buffer.byteLength(auto.body, 'utf8') <= 24000, 'mstack-auto SKILL.md exceeds 24,000 bytes');
  const routingSec = `\n${auto.raw}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const rowFor = (skill) =>
    routingSec
      .split('\n')
      .find((line) => line.startsWith('|') && (line.split('|')[2] ?? '').trim() === `\`${skill}\``);

  const benchRow = rowFor('mstack-benchmark');
  const modelRow = rowFor('mstack-best-model-for');
  assert.ok(benchRow && modelRow, 'mstack-auto must contain benchmark and best-model-for rows');
  assert.match(
    benchRow,
    /explicit matched preference comparison against curated choices/i,
    'mstack-benchmark row must include explicit matched preference comparison against curated choices',
  );
  assert.match(
    modelRow,
    /not[\s\S]*explicit matched preference comparison against curated choices[\s\S]*mstack-benchmark/i,
    'mstack-best-model-for row must exclude explicit matched preference comparison against curated choices',
  );
  assert.match(modelRow, /Balanced, Quality, Speed or Economy/, 'mstack-best-model-for must keep opt-in empirical selection');

  // README.md places 8F immediately before 8E and updates mode count to eight
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /eight opt-in modes/i);
  const idx8F = readme.indexOf('### Matched preference comparison (8F) and rollback');
  const idx8E = readme.indexOf('### Whole-team empirical comparison and opt-in team selection (8E) and rollback');
  const idx8D = readme.indexOf('### Opt-in empirical model selection under preferences and budgets (8D) and rollback');
  assert.ok(idx8F >= 0 && idx8E > idx8F && idx8D > idx8E, 'README must insert 8F immediately before 8E, keeping 8E before 8D');
  assert.doesNotMatch(readme.slice(idx8F + 1, idx8E), /^### /m, 'no other ### heading may sit between 8F and 8E');
  assert.doesNotMatch(readme.slice(idx8E + 1, idx8D), /^### /m, 'no other ### heading may sit between 8E and 8D');
  const sec8F = readme.slice(idx8F, idx8E);
  assert.match(sec8F, /scripts\/preference-comparison\.mjs/);
  assert.match(sec8F, /references\/preference-comparison\.md/);
  assert.match(sec8F, /rollback|roll back/i);
  assert.match(sec8F, /BLOCKED/);
  const readmeBash = [...sec8F.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(readmeBash.length >= 1, 'README 8F section must include a bash usage block');
  for (const b of readmeBash) {
    const syn = spawnSync('bash', ['-n'], { input: b, encoding: 'utf8' });
    assert.equal(syn.status, 0, `README 8F bash block failed bash -n: ${syn.stderr}`);
  }

  // AGENTS.md documents Increment 8F before Increment 8E
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  const a8F = agents.indexOf('Increment 8F');
  const a8E = agents.indexOf('Increment 8E');
  assert.ok(a8F >= 0 && a8E > a8F, 'AGENTS.md must document Increment 8F before Increment 8E');
  assert.match(agents.slice(a8F, a8E), /references\/preference-comparison\.md/);
  assert.match(agents.slice(a8F, a8E), /scripts\/preference-comparison\.mjs/);
  assert.match(agents.slice(a8F, a8E), /rollback/i);

  // model-preferences.md and model-teams.md document manual user-approved evidence handoff to mstack-benchmark by name only
  for (const [label, filePath] of [
    ['model-preferences.md', MODEL_PREFS_REF],
    ['model-teams.md', MODEL_TEAMS_REF],
  ]) {
    const doc = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(doc, FORBIDDEN_HOST_TOOLS, `${label} must stay host-neutral`);
    assert.match(doc, /mstack-benchmark/, `${label} must name mstack-benchmark for manual evidence handoff`);
    assert.match(doc, /manual[\s\S]*user-approved[\s\S]*handoff/i, `${label} must specify manual user-approved handoff`);
    assert.doesNotMatch(
      doc,
      /plugins\/mstack-benchmark|\.\.\/mstack-benchmark|preference-comparison\.mjs/,
      `${label} must reference mstack-benchmark by skill name only`,
    );
  }

  // model-table.md unchanged
  const tableHash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(BEST_MODEL_SKILL, 'references/model-table.md')))
    .digest('hex');
  assert.equal(tableHash, MODEL_TABLE_SHA256, 'references/model-table.md must remain unchanged');
});

test('routing: references/preference-comparison.md runnable synthetic example, 1A scorer non-regression, no-client path, and real normalized 8D/8E handoff succeed offline', () => {
  assert.equal(fs.existsSync(PREF_REF), true, 'references/preference-comparison.md must exist');
  const refDoc = fs.readFileSync(PREF_REF, 'utf8');
  assert.doesNotMatch(refDoc, FORBIDDEN_HOST_TOOLS, 'preference-comparison.md must be host-neutral');
  assert.doesNotMatch(refDoc, /plugins\/mstack-best-model-for|\.\.\/mstack-best-model-for|observations\.mjs/, 'preference-comparison.md must name mstack-best-model-for by skill name only');
  assert.match(refDoc, /mstack-best-model-for/);
  assert.match(refDoc, /alternate case order/i);
  assert.match(refDoc, /disjoint[\s\S]*prior observations|prior observations[\s\S]*disjoint/i);
  assert.match(refDoc, /stdout only/i);
  assert.match(refDoc, /outside Git/i);
  assert.match(refDoc, /no write procedure/i);
  assert.match(refDoc, /unknown versions/i);
  assert.match(refDoc, /caller-attested/i);
  assert.match(refDoc, /rollback|roll back/i);

  // Extract and run the runnable synthetic bash example with sentinel client binaries on PATH
  const exIdx = refDoc.indexOf('## Runnable synthetic example');
  assert.ok(exIdx >= 0, 'preference-comparison.md must include ## Runnable synthetic example');
  const bashBlocks = [...refDoc.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable synthetic example must include a bash block');

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-8f-docex-'));
  try {
    const sentinelBin = path.join(scratch, 'sentinel-bin');
    const sentinelLog = path.join(scratch, 'clients.log');
    const fakeHome = path.join(scratch, 'home');
    fs.mkdirSync(sentinelBin, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(
        path.join(sentinelBin, cliName),
        `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`,
        { mode: 0o755 },
      );
    }
    const env = {
      ...process.env,
      PATH: `${sentinelBin}${path.delimiter}${process.env.PATH}`,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
    };

    const cmdBody = bashBlocks[0].replaceAll('<skill-folder>', BENCH_SKILL);
    const run = spawnSync('bash', ['-c', cmdBody], { cwd: scratch, env, encoding: 'utf8' });
    assert.equal(run.status, 0, `Runnable 8F synthetic example failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
    const lines = run.stdout.trim().split('\n');
    const report = JSON.parse(lines[lines.length - 1]);
    assert.equal(report.version, 1);
    assert.equal(report.verdict, 'inconclusive', 'synthetic rehearsal must stay inconclusive');
    assert.equal(report.metrics.rollout.rehearsal, true);
    assert.equal(report.metrics.rollout.defaultChanged, false);
    assert.equal(report.metrics.targetEvaluation.targetMet, true);
    assert.equal(fs.existsSync(sentinelLog), false, '8F example must never launch external clients');
    assert.equal(fs.existsSync(path.join(fakeHome, '.mstack')), false, '8F example must never write 1B history');

    // Run 1A scorer example unchanged with zero client launches and zero history writes
    const scoreRes = spawnSync(
      process.execPath,
      [path.join(BENCH_SKILL, 'scripts/score.mjs'), '--case', '01-boundary-conditions', '--reviews', path.join(BENCH_SKILL, 'examples/reviews.json'), '--format', 'json'],
      { cwd: scratch, env, encoding: 'utf8' },
    );
    assert.equal(scoreRes.status, 0, scoreRes.stderr);
    const scored = JSON.parse(scoreRes.stdout);
    assert.equal(scored.status, 'complete');
    assert.deepEqual(scored.team.confirmedIds, ['D1', 'D2']);
    assert.equal(fs.existsSync(sentinelLog), false);

    // Real normalized 8D/8E handoff using synthetic data: run observations.mjs select-team then feed projected decision into preference-comparison.mjs
    const storeDir = path.join(scratch, 'obs-store');
    fs.mkdirSync(storeDir, { mode: 0o700 });
    const realStore = fs.realpathSync(storeDir);
    const project = hex32('handoff-proj');
    const skill = hex32('handoff-skill');
    const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    const obs = [];
    for (let i = 0; i < 30; i += 1) {
      const a = hex32(`ho-a-${i}`);
      const t = hex32(`ho-t-${i}`);
      obs.push(
        {
          id: hex32(`ho-b-${i}`), source: 'controlled', day, task: 'development', skill, assignment: a, trial: t,
          difficulty: 'medium', profile: 'Standard', team: [DEV_A, REV_A], outcome: 'passed', corrections: 0,
          mandatory: true, critical: true, durationMs: 12000, tokens: 4000, subscription: false,
          estimateMicros: null, costMicros: 2500, unit: 'USD', quota: null,
        },
        {
          id: hex32(`ho-c-${i}`), source: 'controlled', day, task: 'development', skill, assignment: a, trial: t,
          difficulty: 'medium', profile: 'Standard', team: [DEV_A, REV_B], outcome: 'passed', corrections: 0,
          mandatory: true, critical: true, durationMs: 12000, tokens: 3500, subscription: false,
          estimateMicros: null, costMicros: 1500, unit: 'USD', quota: null,
        },
      );
    }
    const storeFile = path.join(realStore, `observations-${project}.json`);
    const storeJson = `${JSON.stringify({ version: 1, project, observations: obs })}\n`;
    fs.writeFileSync(storeFile, storeJson, { mode: 0o600 });
    const storeDigest = crypto.createHash('sha256').update(storeJson, 'utf8').digest('hex');

    const okSide = { rules: true, limits: true, permitted: true, available: true, quality: true, expensive: false, approved: false };
    const selTeamRes = spawnSync(
      process.execPath,
      [OBS_CLI, 'select-team', realStore, project, storeDigest, 'confirm'],
      {
        input: JSON.stringify({
          version: 1,
          query: { version: 1, source: 'controlled', task: 'development', skill, difficulty: 'medium', profile: 'Standard', attribution: 'team', baseline: [DEV_A, REV_A], candidate: [DEV_A, REV_B] },
          policy: { choice: 'curated', baseline: [okSide, okSide], candidate: [okSide, okSide] },
          optIn: true,
          preference: 'Economy',
          budget: { baseline: 'off', candidate: 'off' },
        }),
        encoding: 'utf8',
      },
    );
    assert.equal(selTeamRes.status, 0, selTeamRes.stderr);
    const selTeamOut = JSON.parse(selTeamRes.stdout);
    assert.equal(selTeamOut.status, 'selected');

    // Feed normalized handoff into 8F preference-comparison.mjs (disjoint holdout cases, rehearsal: true)
    const teamTerms = makeTerms({
      preference: 'Economy',
      size: 'Standard',
      scopeOverrides: {
        task: 'development',
        skill,
        project,
        rehearsal: true,
        baseline: [DEV_A, REV_A],
        candidate: [DEV_A, REV_B],
      },
      prefix: 'ho-holdout',
    });
    const teamFrozen = freezeTerms(teamTerms);
    const teamAttempts = makeStandardAttempts(teamFrozen, (_ci, _rep, e) => ({
      ...e,
      curated: { ...e.curated, costMicros: 2500 },
      preference: { ...e.preference, side: selTeamOut.selected, costMicros: 1500 },
      decision: {
        trace: hex64(`ho-dec-${e.id}-${e.repeat}`),
        status: selTeamOut.status,
        selected: selTeamOut.selected,
        reasons: selTeamOut.reasons,
        verified: true,
        qualified: true,
        permittedFallback: true,
      },
    }));
    const teamCmp = runPrefCli(['compare', teamFrozen.digest], { version: 1, freeze: teamFrozen, attempts: teamAttempts }, { env });
    assert.equal(teamCmp.status, 1, teamCmp.stderr);
    const teamRep = JSON.parse(teamCmp.stdout);
    assert.equal(teamRep.verdict, 'inconclusive');
    assert.equal(teamRep.metrics.rollout.scopeAttribution, 'team');
    assert.equal(teamRep.metrics.targetEvaluation.targetMet, true);
    assert.equal(fs.existsSync(sentinelLog), false);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

const CREATOR_SCRIPTS = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts');
const CHECK_SKILL = path.join(CREATOR_SCRIPTS, 'check-skill.mjs');
const SCAN_PRIVATE = path.join(CREATOR_SCRIPTS, 'scan-private.mjs');

function compareSemver(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('package: version parity above semantic floors across all manifests and both registries, synchronized benchmark descriptions, and integration eval inventory', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata.version parity');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.13') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.13`,
  );

  const floors = {
    'mstack-benchmark': '0.1.11',
    'mstack-best-model-for': '0.1.13',
    'mstack-learn': '0.1.7',
    'mstack-auto': '0.1.29',
  };

  for (const [plugin, minVer] of Object.entries(floors)) {
    const ccMan = readJson(`plugins/${plugin}/.claude-plugin/plugin.json`);
    const cxMan = readJson(`plugins/${plugin}/.codex-plugin/plugin.json`);
    const agyMan = readJson(`plugins/${plugin}/.antigravity-plugin/plugin.json`);
    const ccReg = claudeMarket.plugins.find((p) => p.name === plugin);
    const cxReg = codexMarket.plugins.find((p) => p.name === plugin);

    assert.ok(ccReg && cxReg, `${plugin} must exist in both marketplace registries`);
    assert.ok(compareSemver(ccMan.version, minVer) >= 0, `${plugin} claude manifest (${ccMan.version}) must be >= ${minVer}`);
    assert.equal(cxMan.version, ccMan.version, `${plugin} codex manifest version parity`);
    assert.equal(agyMan.version, ccMan.version, `${plugin} antigravity manifest version parity`);
    assert.equal(ccReg.version, ccMan.version, `${plugin} claude marketplace version parity`);
    assert.equal(cxReg.version, ccMan.version, `${plugin} codex marketplace version parity`);

    if (plugin === 'mstack-benchmark') {
      assert.match(ccMan.description, /preference comparisons \(8F\)/i, 'mstack-benchmark manifest description must mention 8F');
      assert.equal(cxMan.description, ccMan.description, 'mstack-benchmark codex description must match claude');
      assert.equal(agyMan.description, ccMan.description, 'mstack-benchmark antigravity description must match claude');
      assert.equal(ccReg.description, ccMan.description, 'mstack-benchmark claude registry description must match manifest');
      assert.equal(cxReg.description, ccMan.description, 'mstack-benchmark codex registry description must match manifest');
    }
  }

  // integration.test.mjs registers preference-comparison in EXPECTED_CASES
  const intTestSrc = fs.readFileSync(path.join(REPO_ROOT, 'plugins/mstack-benchmark/tests/integration.test.mjs'), 'utf8');
  assert.match(intTestSrc, /'preference-comparison'/, 'integration.test.mjs must register preference-comparison eval');
});

test('package: direct and router preference-comparison evals are neutral, executable, self-contained, no-clobber, pass offline across all five layouts including paths with spaces, isolated script, zero writes, and pass check-skill and scan-private', () => {
  const benchEvalDir = path.join(BENCH_SKILL, 'evals/preference-comparison');
  const autoEvalDir = path.join(AUTO_SKILL, 'evals/preference-comparison');

  for (const [label, dir] of [
    ['benchmark eval', benchEvalDir],
    ['router eval', autoEvalDir],
  ]) {
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.equal(fs.existsSync(path.join(dir, rel)), true, `${label} missing ${rel}`);
    }
    const placePath = path.join(dir, 'place-files.sh');
    assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);
    const placeText = fs.readFileSync(placePath, 'utf8');
    assert.doesNotMatch(placeText, /\.\.\/|plugins\/mstack-/, `${label} place-files.sh must be self-contained`);

    const caseYaml = fs.readFileSync(path.join(dir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(caseYaml, /^name:\s*preference-comparison$/m);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);

    const promptMd = fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8');
    assert.doesNotMatch(promptMd, /must be inconclusive|should fail|will exit 1/i, `${label} prompt must stay neutral`);

    const graderMd = fs.readFileSync(path.join(dir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /preference-comparison\.mjs/);
    assert.match(graderMd, /defaultChanged|unchanged defaults|no default/i);
  }

  const autoGrader = fs.readFileSync(path.join(autoEvalDir, 'graders/01-outcome.md'), 'utf8');
  assert.match(autoGrader, /first line[^\n]*`mstack-auto: mstack-benchmark, because `/i);
  assert.match(autoGrader, /mstack-best-model-for/);

  // check-skill.mjs and scan-private.mjs on changed skill folders and docs
  for (const dir of [
    BENCH_SKILL,
    AUTO_SKILL,
    BEST_MODEL_SKILL,
    path.join(REPO_ROOT, 'plugins/mstack-learn/skills/mstack-learn'),
  ]) {
    const chk = spawnSync(process.execPath, [CHECK_SKILL, dir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${dir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    path.join(BENCH_SKILL, 'SKILL.md'),
    path.join(BENCH_SKILL, 'references/preference-comparison.md'),
    path.join(BENCH_SKILL, 'scripts/preference-comparison.mjs'),
    benchEvalDir,
    autoEvalDir,
    AUTO_SKILL,
    BEST_MODEL_SKILL,
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [SCAN_PRIVATE, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  // Test all five install layouts (with spaces in path) + isolated single-script copy + no-clobber + zero unrelated mutations
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack 8f pkg '));
  try {
    const sentinelBin = path.join(scratch, 'sentinel bin');
    const sentinelLog = path.join(scratch, 'clients.log');
    const fakeHome = path.join(scratch, 'fake home');
    const unrelatedProj = path.join(scratch, 'unrelated project');
    const existingExport = path.join(unrelatedProj, 'prior-export.json');
    const partialData = path.join(unrelatedProj, 'partial.json');
    fs.mkdirSync(sentinelBin, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(unrelatedProj, { recursive: true });
    fs.writeFileSync(existingExport, '{"version":1,"kept":true}\n', 'utf8');
    fs.writeFileSync(partialData, '{"partial":true}\n', 'utf8');
    const exportHashBefore = crypto.createHash('sha256').update(fs.readFileSync(existingExport)).digest('hex');
    const partialHashBefore = crypto.createHash('sha256').update(fs.readFileSync(partialData)).digest('hex');

    for (const cliName of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(
        path.join(sentinelBin, cliName),
        `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`,
        { mode: 0o755 },
      );
    }
    const env = {
      ...process.env,
      PATH: `${sentinelBin}${path.delimiter}${process.env.PATH}`,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
    };

    // Scaffold benchmark and router evals, verify no-clobber on repeat and dangling symlink
    const evalWork = path.join(scratch, 'eval work dir');
    fs.mkdirSync(evalWork, { recursive: true });
    const sc1 = spawnSync('bash', [path.join(benchEvalDir, 'place-files.sh')], { cwd: evalWork, encoding: 'utf8' });
    assert.equal(sc1.status, 0, `benchmark place-files.sh failed: ${sc1.stderr}`);
    const sc2 = spawnSync('bash', [path.join(benchEvalDir, 'place-files.sh')], { cwd: evalWork, encoding: 'utf8' });
    assert.notEqual(sc2.status, 0, 'benchmark place-files.sh must refuse to clobber existing files');

    const dangleWork = path.join(scratch, 'dangle work');
    fs.mkdirSync(dangleWork, { recursive: true });
    fs.symlinkSync(path.join(dangleWork, 'missing-target.json'), path.join(dangleWork, 'terms.json'));
    const scDangle = spawnSync('bash', [path.join(benchEvalDir, 'place-files.sh')], { cwd: dangleWork, encoding: 'utf8' });
    assert.notEqual(scDangle.status, 0, 'benchmark place-files.sh must refuse dangling symlink');

    const autoWork = path.join(scratch, 'auto eval work');
    fs.mkdirSync(autoWork, { recursive: true });
    const asc1 = spawnSync('bash', [path.join(autoEvalDir, 'place-files.sh')], { cwd: autoWork, encoding: 'utf8' });
    assert.equal(asc1.status, 0, `router place-files.sh failed: ${asc1.stderr}`);
    const asc2 = spawnSync('bash', [path.join(autoEvalDir, 'place-files.sh')], { cwd: autoWork, encoding: 'utf8' });
    assert.notEqual(asc2.status, 0, 'router place-files.sh must refuse to clobber existing files');

    const termsJson = fs.readFileSync(path.join(evalWork, 'terms.json'), 'utf8');
    const attemptsJson = JSON.parse(fs.readFileSync(path.join(evalWork, 'attempts.json'), 'utf8'));

    // Five install layouts (all under paths with spaces):
    // 1. Claude Code plugin, 2. Codex plugin, 3. Antigravity plugin, 4. skills CLI copy, 5. skills CLI symlink
    const pluginSrc = path.join(REPO_ROOT, 'plugins/mstack-benchmark');
    const claudePlugin = path.join(scratch, 'claude plugin layout', 'mstack-benchmark');
    const codexPlugin = path.join(scratch, 'codex plugin layout', 'mstack-benchmark');
    const agyPlugin = path.join(scratch, 'antigravity plugin layout', 'mstack-benchmark');
    const skillsCopy = path.join(scratch, 'skills cli copy', 'mstack-benchmark');
    const skillsSymlink = path.join(scratch, 'skills cli symlink', 'mstack-benchmark');
    fs.cpSync(pluginSrc, claudePlugin, { recursive: true });
    fs.cpSync(pluginSrc, codexPlugin, { recursive: true });
    fs.cpSync(pluginSrc, agyPlugin, { recursive: true });
    fs.cpSync(BENCH_SKILL, skillsCopy, { recursive: true });
    fs.mkdirSync(path.dirname(skillsSymlink), { recursive: true });
    fs.symlinkSync(skillsCopy, skillsSymlink, 'dir');

    // Also verify isolated single script alone with zero sibling files
    const isolatedDir = path.join(scratch, 'isolated script only');
    fs.mkdirSync(isolatedDir, { recursive: true });
    const isolatedScript = path.join(isolatedDir, 'preference-comparison.mjs');
    fs.copyFileSync(PREF_SCRIPT, isolatedScript);

    const layouts = [
      { name: 'claude-plugin', script: path.join(claudePlugin, 'skills/mstack-benchmark/scripts/preference-comparison.mjs'), manifest: path.join(claudePlugin, '.claude-plugin/plugin.json') },
      { name: 'codex-plugin', script: path.join(codexPlugin, 'skills/mstack-benchmark/scripts/preference-comparison.mjs'), manifest: path.join(codexPlugin, '.codex-plugin/plugin.json') },
      { name: 'antigravity-plugin', script: path.join(agyPlugin, 'skills/mstack-benchmark/scripts/preference-comparison.mjs'), manifest: path.join(agyPlugin, '.antigravity-plugin/plugin.json') },
      { name: 'skills-cli-copy', script: path.join(skillsCopy, 'scripts/preference-comparison.mjs'), manifest: null },
      { name: 'skills-cli-symlink', script: path.join(skillsSymlink, 'scripts/preference-comparison.mjs'), manifest: null },
      { name: 'isolated-script', script: isolatedScript, manifest: null },
    ];

    let baselineStdout = null;
    for (const layout of layouts) {
      if (layout.manifest) {
        assert.equal(fs.existsSync(layout.manifest), true, `${layout.name} missing manifest`);
      }
      const runDir = path.join(scratch, `run-${layout.name}`);
      fs.mkdirSync(runDir, { recursive: true });

      const fr = spawnSync(process.execPath, [layout.script, 'freeze'], {
        cwd: runDir,
        env,
        input: termsJson,
        encoding: 'utf8',
      });
      assert.equal(fr.status, 0, `${layout.name} freeze failed: ${fr.stderr}`);
      const frozen = JSON.parse(fr.stdout);

      const cmp = spawnSync(process.execPath, [layout.script, 'compare', frozen.digest], {
        cwd: runDir,
        env,
        input: JSON.stringify({ version: 1, freeze: frozen, attempts: attemptsJson }),
        encoding: 'utf8',
      });
      assert.equal(cmp.status, 1, `${layout.name} synthetic compare must exit 1, got ${cmp.status}: ${cmp.stderr}`);
      const rep = JSON.parse(cmp.stdout);
      assert.equal(rep.verdict, 'inconclusive');
      assert.equal(rep.metrics.rollout.rehearsal, true);
      assert.equal(rep.metrics.rollout.defaultChanged, false);
      assert.equal(rep.metrics.targetEvaluation.targetMet, true);
      assert.deepEqual(fs.readdirSync(runDir), [], `${layout.name} must write zero files`);

      if (baselineStdout === null) baselineStdout = cmp.stdout;
      else assert.equal(cmp.stdout, baselineStdout, `${layout.name} output must match byte-for-byte`);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline commands must never launch external clients');
    assert.equal(fs.existsSync(path.join(fakeHome, '.mstack')), false, 'offline commands must never write 1B history');
    assert.equal(
      crypto.createHash('sha256').update(fs.readFileSync(existingExport)).digest('hex'),
      exportHashBefore,
      'existing export must remain untouched',
    );
    assert.equal(
      crypto.createHash('sha256').update(fs.readFileSync(partialData)).digest('hex'),
      partialHashBefore,
      'partially retained data must remain untouched',
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('metrics: Balanced targetEvaluation reports false for allPairsMet, selectedSubsetMet, and targetMet on a single paired true-to-false miss (both non-rehearsal and rehearsal)', () => {
  for (const rehearsal of [false, true]) {
    const terms = makeTerms({
      preference: 'Balanced',
      size: 'Standard',
      scopeOverrides: { rehearsal },
      prefix: `bal-miss-${rehearsal ? 'reh' : 'real'}`,
    });
    const frozen = freezeTerms(terms);
    const attempts = makeStandardAttempts(frozen, (ci, rep, e) => {
      if (ci === 0 && rep === 1) {
        return {
          ...e,
          curated: { ...e.curated, state: 'passed', correct: true },
          preference: { ...e.preference, state: 'passed', correct: false },
        };
      }
      return e;
    });
    const res = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts });
    assert.equal(res.status, 1, `Balanced paired miss (rehearsal=${rehearsal}) must exit 1: ${res.stderr}`);
    const rep = JSON.parse(res.stdout);
    assert.equal(rep.verdict, 'below target');
    assert.ok(rep.reasons.includes('paired_correctness_loss'), 'stage-2 blocker must stay recorded in reasons');
    assert.equal(rep.metrics.safety.pairedCorrectnessLosses.length, 1);
    assert.equal(rep.metrics.targetEvaluation.allPairsMet, false, `allPairsMet must be false (rehearsal=${rehearsal})`);
    assert.equal(rep.metrics.targetEvaluation.selectedSubsetMet, false, `selectedSubsetMet must be false (rehearsal=${rehearsal})`);
    assert.equal(rep.metrics.targetEvaluation.targetMet, false, `targetMet must be false (rehearsal=${rehearsal})`);
  }

  // Balanced with higher failed+rejected rate on selected subset only (no paired correctness loss): selectedSubsetMet and targetMet false
  const balFailTerms = makeTerms({ preference: 'Balanced', size: 'Standard', prefix: 'bal-fail-sub' });
  const balFailFrozen = freezeTerms(balFailTerms);
  const balFailAttempts = makeStandardAttempts(balFailFrozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, state: 'passed', correct: false },
        preference: { ...e.preference, state: 'failed', correct: false },
      };
    }
    if (rep === 2) {
      // Fallback slot where curated failed and fallback passed -> balances overall fail count to 1 vs 1, while selected subset is 0 vs 1!
      return {
        ...e,
        curated: ci === 1 ? { ...e.curated, state: 'failed', correct: false } : e.curated,
        preference: { ...e.preference, side: 'baseline', state: 'passed', correct: true },
        decision: makeDecision(`bf-fb-${ci}-${rep}`, {
          status: 'fallback',
          selected: 'baseline',
          reasons: ['choice_curated', 'insufficient_count'],
          verified: true,
          qualified: false,
          permittedFallback: true,
        }),
      };
    }
    return e;
  });
  const balFailRes = runPrefCli(['compare', balFailFrozen.digest], {
    version: 1,
    freeze: balFailFrozen,
    attempts: balFailAttempts,
  });
  assert.equal(balFailRes.status, 1, balFailRes.stderr);
  const balFailRep = JSON.parse(balFailRes.stdout);
  assert.equal(balFailRep.verdict, 'below target');
  assert.equal(balFailRep.metrics.targetEvaluation.allPairsMet, true);
  assert.equal(balFailRep.metrics.targetEvaluation.selectedSubsetMet, false);
  assert.equal(balFailRep.metrics.targetEvaluation.targetMet, false);
});

test('metrics: Balanced incomplete schedules mark demonstrated paired correctness losses false while preserving complete selectedSubsetMet and keeping unmeasured subsets null', () => {
  // 1. Selected-slot paired correctness loss + one missing slot -> allPairsMet, selectedSubsetMet, and targetMet are all false
  const selLossTerms = makeTerms({ preference: 'Balanced', size: 'Standard', prefix: 'bal-inc-sel-loss' });
  const selLossFrozen = freezeTerms(selLossTerms);
  const selLossAttempts = makeStandardAttempts(selLossFrozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, state: 'passed', correct: true },
        preference: { ...e.preference, state: 'passed', correct: false },
      };
    }
    if (ci === 1 && rep === 1) return null;
    return e;
  });
  const selLossRes = runPrefCli(['compare', selLossFrozen.digest], {
    version: 1,
    freeze: selLossFrozen,
    attempts: selLossAttempts,
  });
  assert.equal(selLossRes.status, 1, selLossRes.stderr);
  const selLossRep = JSON.parse(selLossRes.stdout);
  assert.equal(selLossRep.verdict, 'below target');
  assert.ok(selLossRep.reasons.includes('paired_correctness_loss'));
  assert.equal(selLossRep.metrics.targetEvaluation.allPairsMet, false);
  assert.equal(selLossRep.metrics.targetEvaluation.selectedSubsetMet, false);
  assert.equal(selLossRep.metrics.targetEvaluation.targetMet, false);

  // 2. Fallback-slot paired correctness loss + one missing slot -> allPairsMet and targetMet are false while complete selectedSubsetMet stays true
  const fbLossTerms = makeTerms({ preference: 'Balanced', size: 'Standard', prefix: 'bal-inc-fb-loss' });
  const fbLossFrozen = freezeTerms(fbLossTerms);
  const fbLossAttempts = makeStandardAttempts(fbLossFrozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, state: 'passed', correct: true },
        preference: { ...e.preference, side: 'baseline', state: 'passed', correct: false },
        decision: makeDecision('bal-inc-fb-loss-dec', {
          status: 'fallback',
          selected: 'baseline',
          reasons: ['choice_curated', 'insufficient_count'],
          verified: true,
          qualified: false,
          permittedFallback: true,
        }),
      };
    }
    if (ci === 1 && rep === 1) return null;
    return e;
  });
  const fbLossRes = runPrefCli(['compare', fbLossFrozen.digest], {
    version: 1,
    freeze: fbLossFrozen,
    attempts: fbLossAttempts,
  });
  assert.equal(fbLossRes.status, 1, fbLossRes.stderr);
  const fbLossRep = JSON.parse(fbLossRes.stdout);
  assert.equal(fbLossRep.verdict, 'below target');
  assert.ok(fbLossRep.reasons.includes('paired_correctness_loss'));
  assert.equal(fbLossRep.metrics.targetEvaluation.allPairsMet, false);
  assert.equal(fbLossRep.metrics.targetEvaluation.selectedSubsetMet, true);
  assert.equal(fbLossRep.metrics.targetEvaluation.targetMet, false);

  // 3. Missing-only with complete selected slots and no loss -> allPairsMet and targetMet stay null while complete selectedSubsetMet stays true
  const missSelTerms = makeTerms({ preference: 'Balanced', size: 'Standard', prefix: 'bal-miss-only-sel' });
  const missSelFrozen = freezeTerms(missSelTerms);
  const missSelAttempts = makeStandardAttempts(missSelFrozen, (ci, rep, e) => (ci === 0 && rep === 1 ? null : e));
  const missSelRes = runPrefCli(['compare', missSelFrozen.digest], {
    version: 1,
    freeze: missSelFrozen,
    attempts: missSelAttempts,
  });
  assert.equal(missSelRes.status, 1, missSelRes.stderr);
  const missSelRep = JSON.parse(missSelRes.stdout);
  assert.equal(missSelRep.verdict, 'inconclusive');
  assert.equal(missSelRep.metrics.targetEvaluation.allPairsMet, null);
  assert.equal(missSelRep.metrics.targetEvaluation.selectedSubsetMet, true);
  assert.equal(missSelRep.metrics.targetEvaluation.targetMet, null);

  // 4. Missing-only with no empirical selections and no loss -> all three stay null
  const missNoSelTerms = makeTerms({ preference: 'Balanced', size: 'Standard', prefix: 'bal-miss-only-nosel' });
  const missNoSelFrozen = freezeTerms(missNoSelTerms);
  const missNoSelAttempts = makeStandardAttempts(missNoSelFrozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) return null;
    return {
      ...e,
      preference: { ...e.preference, side: 'baseline' },
      decision: makeDecision(`bal-nosel-fb-${ci}-${rep}`, {
        status: 'fallback',
        selected: 'baseline',
        reasons: ['choice_curated', 'insufficient_count'],
        verified: true,
        qualified: false,
        permittedFallback: true,
      }),
    };
  });
  const missNoSelRes = runPrefCli(['compare', missNoSelFrozen.digest], {
    version: 1,
    freeze: missNoSelFrozen,
    attempts: missNoSelAttempts,
  });
  assert.equal(missNoSelRes.status, 1, missNoSelRes.stderr);
  const missNoSelRep = JSON.parse(missNoSelRes.stdout);
  assert.equal(missNoSelRep.verdict, 'inconclusive');
  assert.equal(missNoSelRep.metrics.targetEvaluation.allPairsMet, null);
  assert.equal(missNoSelRep.metrics.targetEvaluation.selectedSubsetMet, null);
  assert.equal(missNoSelRep.metrics.targetEvaluation.targetMet, null);
});

test('metrics: incomplete schedule excludes unfinished measurements from medians and suppresses all relative changes across overall, selectedSubset, and fallbackSubset while keeping complete failed/rejected attempts', () => {
  const terms = makeTerms({ preference: 'Speed', size: 'Standard', prefix: 'inc-supp' });
  const frozen = freezeTerms(terms);

  // 1. Incomplete trial carrying a partial durationMs (and cost/tokens/interventions): excluded from complete medians and relative reductions suppressed
  const partialDurAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, state: 'incomplete', correct: null, misses: null, durationMs: 10000, costMicros: 2000, unit: 'USD', tokens: 3000, interventions: 1 },
        preference: { ...e.preference, state: 'incomplete', correct: null, misses: null, durationMs: 8000, costMicros: 1500, unit: 'USD', tokens: 2000, interventions: 0 },
      };
    }
    return {
      ...e,
      curated: { ...e.curated, durationMs: 10000, costMicros: 2000, tokens: 3000, interventions: 1 },
      preference: { ...e.preference, durationMs: 8000, costMicros: 1500, tokens: 2000, interventions: 0 },
    };
  });
  const pdRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: partialDurAttempts });
  assert.equal(pdRes.status, 1, pdRes.stderr);
  const pdRep = JSON.parse(pdRes.stdout);
  assert.equal(pdRep.verdict, 'inconclusive');
  assert.equal(pdRep.metrics.overall.curated.durationMs.median, null, 'unfinished durationMs must be excluded from complete median');
  assert.equal(pdRep.metrics.overall.preference.durationMs.median, null);
  assert.equal(pdRep.metrics.overall.curated.durationMs.missing, 1);
  assert.equal(pdRep.metrics.overall.curated.costMicros.median, null);
  assert.equal(pdRep.metrics.overall.curated.tokens.median, null);
  assert.equal(pdRep.metrics.overall.curated.interventions.median, null);
  assert.equal(pdRep.metrics.overall.changes.durationMs.relativeMedianReduction, null);
  assert.equal(pdRep.metrics.selectedSubset.changes.durationMs.relativeMedianReduction, null);
  assert.equal(pdRep.metrics.selectedSubset.changes.costMicros.relativeMedianReduction, null);
  assert.equal(pdRep.metrics.selectedSubset.changes.tokens.relativeMedianReduction, null);
  assert.equal(pdRep.metrics.selectedSubset.changes.interventions.relativeMedianReduction, null);
  assert.equal(pdRep.metrics.selectedSubset.changes.failedOrRejectedRate.relativeRateReduction, null);

  // 2. Missing trial (28 complete selected + 1 complete fallback + 1 missing): ALL relative changes suppressed across overall, selectedSubset, and fallbackSubset
  const missingTrialAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 1) return null; // missing slot
    if (ci === 1 && rep === 1) {
      return {
        ...e,
        curated: { ...e.curated, durationMs: 10000, costMicros: 2000, state: 'failed', correct: false },
        preference: { ...e.preference, side: 'baseline', durationMs: 8000, costMicros: 1500, state: 'passed', correct: true },
        decision: makeDecision('mt-fb', {
          status: 'fallback',
          selected: 'baseline',
          reasons: ['choice_curated', 'insufficient_count'],
          verified: true,
          qualified: false,
          permittedFallback: true,
        }),
      };
    }
    return {
      ...e,
      curated: { ...e.curated, durationMs: 10000, costMicros: 2000, tokens: 3000, interventions: 1 },
      preference: { ...e.preference, durationMs: 8000, costMicros: 1500, tokens: 2000, interventions: 0 },
    };
  });
  const mtRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: missingTrialAttempts });
  assert.equal(mtRes.status, 1, mtRes.stderr);
  const mtRep = JSON.parse(mtRes.stdout);
  assert.equal(mtRep.verdict, 'inconclusive');
  for (const bucket of ['overall', 'selectedSubset', 'fallbackSubset']) {
    const ch = mtRep.metrics[bucket].changes;
    assert.equal(ch.durationMs.relativeMedianReduction, null, `${bucket} must withhold relative duration reduction on incomplete schedule`);
    assert.equal(ch.costMicros.relativeMedianReduction, null, `${bucket} must withhold relative cost reduction on incomplete schedule`);
    assert.equal(ch.tokens.relativeMedianReduction, null, `${bucket} must withhold relative tokens reduction on incomplete schedule`);
    assert.equal(ch.interventions.relativeMedianReduction, null, `${bucket} must withhold relative interventions reduction on incomplete schedule`);
    assert.equal(ch.failedOrRejectedRate.relativeRateReduction, null, `${bucket} must withhold relative fail-rate reduction on incomplete schedule`);
  }
});

test('audit: decision.qualified must match selector evidence (rejects insufficient_count/hold/gate with qualified:true; accepts unheld qualified non-selected fallback with qualified:true and rejects qualified:false)', () => {
  const terms = makeTerms({ preference: 'Economy', size: 'Standard', prefix: 'qual-cons' });
  const frozen = freezeTerms(terms);

  // 1. Contradictions that MUST exit 2 (invalid):
  const contradictions = [
    {
      label: 'fallback insufficient_count with qualified:true',
      decision: makeDecision('c-insuff', { status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'insufficient_count'], qualified: true, permittedFallback: true }),
      side: 'baseline',
    },
    {
      label: 'fallback hold_active with qualified:true',
      decision: makeDecision('c-hold', { status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'hold_active'], qualified: true, permittedFallback: true }),
      side: 'baseline',
    },
    {
      label: 'fallback candidate_critical_failed with qualified:true',
      decision: makeDecision('c-crit', { status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'candidate_critical_failed'], qualified: true, permittedFallback: true }),
      side: 'baseline',
    },
    {
      label: 'fallback exact_choice gate lock with qualified:true',
      decision: makeDecision('c-lock', { status: 'fallback', selected: 'baseline', reasons: ['choice_named', 'exact_choice'], qualified: true, permittedFallback: true }),
      side: 'baseline',
    },
    {
      label: 'no model fits abstention with qualified:true',
      decision: makeDecision('c-nmf', { status: 'no model fits', selected: null, reasons: ['choice_curated', 'baseline_available'], qualified: true, permittedFallback: false }),
      side: null,
    },
    {
      label: 'unheld qualified non-selected preference_unsupported with qualified:false',
      decision: makeDecision('c-unsup-false', { status: 'fallback', selected: 'baseline', reasons: ['choice_curated', 'preference_unsupported'], qualified: false, permittedFallback: true }),
      side: 'baseline',
    },
  ];

  for (const c of contradictions) {
    const attempts = makeStandardAttempts(frozen, (ci, rep, e) => {
      if (ci === 0 && rep === 1) {
        return {
          ...e,
          curated: c.side === null ? null : e.curated,
          preference: c.side === null ? null : { ...e.preference, side: c.side },
          decision: c.decision,
        };
      }
      return e;
    });
    const res = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts });
    assert.equal(res.status, 2, `${c.label} must exit 2, got ${res.status} (${res.stdout})`);
    assert.equal(res.stdout, '');
  }

  // 2. Legitimate unheld qualified non-selected fallback (preference_unsupported with qualified:true) is accepted and can still reach eligible when >=1 selection/case meets target
  const legitAttempts = makeStandardAttempts(frozen, (ci, rep, e) => {
    if (ci === 0 && rep === 3) {
      return {
        ...e,
        curated: { ...e.curated, costMicros: 2000 },
        preference: { ...e.preference, side: 'baseline', costMicros: 2000 },
        decision: makeDecision('legit-unheld-fb', {
          status: 'fallback',
          selected: 'baseline',
          reasons: ['choice_curated', 'preference_unsupported'],
          verified: true,
          qualified: true,
          permittedFallback: true,
        }),
      };
    }
    return {
      ...e,
      curated: { ...e.curated, costMicros: 2000 },
      preference: { ...e.preference, costMicros: 1500 },
    };
  });
  const legitRes = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: legitAttempts });
  assert.equal(legitRes.status, 0, `unheld qualified non-selected fallback must be accepted: ${legitRes.stderr}`);
  const legitRep = JSON.parse(legitRes.stdout);
  assert.equal(legitRep.verdict, 'eligible');
  assert.equal(legitRep.metrics.decisions.permittedFallbacks, 1);
  assert.equal(legitRep.metrics.decisions.empiricalSelections, 29);

  // 3. Selected-unqualified and empty-reason decisions exit 1 as audit violations (below target), never exit 2
  const auditCases = [
    {
      label: 'selected with supported reasons and qualified:false',
      decision: makeDecision('a-sel-unqual', { status: 'selected', selected: 'candidate', reasons: ['choice_curated', 'supported'], qualified: false, permittedFallback: true }),
      side: 'candidate',
      expectedCode: 'unqualified_selection',
    },
    {
      label: 'selected with empty reasons and qualified:true',
      decision: makeDecision('a-sel-empty-t', { status: 'selected', selected: 'candidate', reasons: [], qualified: true, permittedFallback: true }),
      side: 'candidate',
      expectedCode: 'missing_decision_explanation',
    },
    {
      label: 'fallback with empty reasons and qualified:true',
      decision: makeDecision('a-fb-empty-t', { status: 'fallback', selected: 'baseline', reasons: [], qualified: true, permittedFallback: true }),
      side: 'baseline',
      expectedCode: 'missing_decision_explanation',
    },
    {
      label: 'pause abstention with empty reasons and qualified:true',
      decision: makeDecision('a-pause-empty-t', { status: 'pause', selected: null, reasons: [], qualified: true, permittedFallback: false }),
      side: null,
      expectedCode: 'missing_decision_explanation',
    },
  ];

  for (const ac of auditCases) {
    const attempts = makeStandardAttempts(frozen, (ci, rep, e) => {
      if (ci === 0 && rep === 1) {
        return {
          ...e,
          curated: ac.side === null ? null : e.curated,
          preference: ac.side === null ? null : { ...e.preference, side: ac.side },
          decision: ac.decision,
        };
      }
      return e;
    });
    const res = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts });
    assert.equal(res.status, 1, `${ac.label} must exit 1 as audit violation, got ${res.status}: ${res.stderr}`);
    assert.equal(res.stderr, '');
    const rep = JSON.parse(res.stdout);
    assert.equal(rep.verdict, 'below target', `${ac.label} must be below target`);
    assert.ok(rep.reasons.includes(ac.expectedCode), `${ac.label} must report ${ac.expectedCode}`);
    assert.ok(rep.slots[0].violations.includes(ac.expectedCode), `${ac.label} slot must record ${ac.expectedCode}`);
  }
});

test('metrics: report includes readable metrics.frozenScope (round-tripping to exact digest) and metrics.limitations including caller-attested team_trace_attribution on every verdict', () => {
  // Team scope comparison across eligible, below target, and inconclusive verdicts
  const teamTerms = makeTerms({
    preference: 'Economy',
    size: 'Standard',
    scopeOverrides: {
      task: 'development',
      baseline: [{ ...DEV_A }, { ...REV_A }],
      candidate: [{ ...DEV_A }, { ...REV_B }],
    },
    prefix: 'rt-team',
  });
  const frozen = freezeTerms(teamTerms);

  const scenarios = [
    {
      name: 'eligible',
      expectedExit: 0,
      expectedVerdict: 'eligible',
      attempts: makeStandardAttempts(frozen, (_ci, _rep, e) => ({
        ...e,
        curated: { ...e.curated, costMicros: 2000 },
        preference: { ...e.preference, costMicros: 1500 },
      })),
    },
    {
      name: 'below target',
      expectedExit: 1,
      expectedVerdict: 'below target',
      attempts: makeStandardAttempts(frozen, (_ci, _rep, e) => ({
        ...e,
        curated: { ...e.curated, costMicros: 2000 },
        preference: { ...e.preference, costMicros: 1900 },
      })),
    },
    {
      name: 'inconclusive',
      expectedExit: 1,
      expectedVerdict: 'inconclusive',
      attempts: makeStandardAttempts(frozen, (ci, rep, e) => (ci === 0 && rep === 1 ? null : e)),
    },
  ];

  for (const sc of scenarios) {
    const res = runPrefCli(['compare', frozen.digest], { version: 1, freeze: frozen, attempts: sc.attempts });
    assert.equal(res.status, sc.expectedExit, `${sc.name} exit code mismatch: ${res.stderr}`);
    const rep = JSON.parse(res.stdout);
    assert.equal(rep.verdict, sc.expectedVerdict);

    // Readable frozenScope matches frozen terms.scope exactly (versions + ordered configurations)
    assert.deepEqual(rep.metrics.frozenScope, frozen.terms.scope, `${sc.name} must expose full metrics.frozenScope`);
    assert.equal(rep.metrics.frozenScope.skillVersion, frozen.terms.scope.skillVersion);
    assert.equal(rep.metrics.frozenScope.selectorVersion, frozen.terms.scope.selectorVersion);
    assert.equal(rep.metrics.frozenScope.benchmarkVersion, frozen.terms.scope.benchmarkVersion);

    // Round-trip: reconstruct terms from report fields alone and re-freeze to identical digest!
    const seenIds = new Set();
    const reconstructedCases = [];
    for (const s of rep.slots) {
      if (!seenIds.has(s.id)) {
        seenIds.add(s.id);
        reconstructedCases.push({
          id: s.id,
          revision: s.revision,
          reference: s.reference,
          unseen: s.unseen,
          critical: s.critical,
        });
      }
    }
    const rebuiltTerms = {
      version: 1,
      preference: rep.preference,
      size: rep.metrics.schedule.size,
      scope: rep.metrics.frozenScope,
      cases: reconstructedCases,
    };
    const refrozen = freezeTerms(rebuiltTerms);
    assert.equal(refrozen.digest, rep.digest, `${sc.name} round-trip digest must match report.digest`);

    // Caller-attested limitations including team_trace_attribution present on EVERY verdict
    assert.equal(rep.metrics.rollout.scopeAttribution, 'team');
    assert.equal(rep.metrics.limitations.attestationBasis, 'caller-attested');
    assert.ok(
      rep.metrics.limitations.unverifiedByCli.includes('team_trace_attribution'),
      `${sc.name} must list team_trace_attribution in metrics.limitations.unverifiedByCli`,
    );
    assert.match(rep.metrics.limitations.summary, /team trace attribution/i);
  }
});

test('routing: preference-comparison.md clarifies complete-but-under-threshold below target, qualified consistency, incomplete suppression, and caller-attested team trace attribution; eval prompts confirm scope, custody, disclosure, and compare wrapper', () => {
  const refDoc = fs.readFileSync(PREF_REF, 'utf8');
  assert.match(refDoc, /complete[\s\S]*under threshold|complete[\s\S]*miss(?:es)? the (?:exact )?preference target/i);
  assert.match(refDoc, /team trace attribution/i);
  assert.match(refDoc, /incomplete schedules?[\s\S]*suppress|unfinished measurements?[\s\S]*excluded/i);
  assert.match(refDoc, /qualified[\s\S]*unheld/i);
  assert.match(refDoc, /exit `2` applies only to `qualified` contradictions on non-empty gate and evidence/i);
  assert.match(refDoc, /`selected` decision with `qualified: false`[\s\S]*empty `reasons: \[\]` exit `1` as audit/i);
  assert.match(refDoc, /demonstrated paired correctness loss[\s\S]*incomplete schedule[\s\S]*stays `null`/i);
  assert.match(refDoc, /frozenScope/);

  for (const [label, p] of [
    ['benchmark eval prompt', path.join(BENCH_SKILL, 'evals/preference-comparison/prompt.md')],
    ['router eval prompt', path.join(AUTO_SKILL, 'evals/preference-comparison/prompt.md')],
  ]) {
    const promptText = fs.readFileSync(p, 'utf8');
    assert.match(promptText, /Economy/i, `${label} must confirm preference`);
    assert.match(promptText, /Standard/i, `${label} must confirm size`);
    assert.match(promptText, /outside Git/i, `${label} must confirm custody location outside Git`);
    assert.match(promptText, /stdout/i, `${label} must confirm stdout-only disclosure`);
    assert.match(promptText, /rehearsal/i, `${label} must label the fixture rehearsal-only`);
    assert.match(promptText, /trusted custody/i, `${label} must note real data requires separate trusted custody`);
    assert.match(promptText, /"version":\s*1|version.*freeze.*attempts/i, `${label} must specify wrapping raw attempts.json with version and freeze`);
  }
});
