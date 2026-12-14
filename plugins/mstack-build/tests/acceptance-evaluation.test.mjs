import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const buildPluginDir = resolve(__dirname, '..');
const buildSkillDir = join(buildPluginDir, 'skills', 'mstack-build');
const designHelperPath = join(buildSkillDir, 'scripts', 'acceptance-design.mjs');
const evalHelperPath = join(buildSkillDir, 'scripts', 'acceptance-evaluation.mjs');
const evalRefPath = join(buildSkillDir, 'references', 'acceptance-evaluation.md');

function runScript(scriptPath, args, input, options = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    input,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
}

function runDesign(args, input) {
  return runScript(designHelperPath, args, input);
}

function runEval(input, args = [], scriptPath = evalHelperPath, options = {}) {
  return runScript(scriptPath, args, input, options);
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function hexDigest(seed) {
  return sha256(`seed:${seed}`);
}

function makeFingerprint(prefix = 'base') {
  return {
    spec: hexDigest(`${prefix}:spec`),
    source: hexDigest(`${prefix}:source`),
    tests: hexDigest(`${prefix}:tests`),
    environment: hexDigest(`${prefix}:environment`),
  };
}

function makeSnapshots(ids, overrides = {}) {
  const before = {};
  const after = {};
  for (const id of ids) {
    const base = makeFingerprint(`fp-${id}`);
    before[id] = { ...base, ...(overrides.before?.[id] ?? {}) };
    after[id] = { ...base, ...(overrides.after?.[id] ?? {}) };
  }
  return { before, after };
}

function makeValidatedPacket(scenarios, cases, extra = {}) {
  const req = {
    version: 1,
    scenarios,
    interfaces: extra.interfaces ?? ['formatTotals(items: Item[]): string'],
    environment: extra.environment ?? ['Node.js 20'],
  };
  const reqRun = runDesign(['request'], JSON.stringify(req));
  assert.equal(reqRun.status, 0, `makeValidatedPacket request failed: ${reqRun.stderr}`);
  const { digest, request } = JSON.parse(reqRun.stdout);
  const packet = {
    request,
    result: {
      version: 1,
      digest,
      cases,
    },
  };
  const retRun = runDesign(['return'], JSON.stringify(packet));
  assert.equal(retRun.status, 0, `makeValidatedPacket return failed: ${retRun.stderr}`);
  return packet;
}

// --- Task 1.1: Compare observations and identify checks to rerun ---

test('compare: exercises synthetic public function mismatch, invented sorting obligation, and unknown changed environment', () => {
  assert.equal(existsSync(evalHelperPath), true, 'acceptance-evaluation.mjs must exist');

  // Synthetic public function returning a wrong value for R1-S1 (withheld case),
  // correct value for R1-S2 (invented sorting expectation classified invented),
  // and correct value for R1-S3 (environment changes with unknown affected set -> null snapshot).
  function syntheticDiscountTotal(prices) {
    // Deliberate defect: applies 10% instead of 20% discount
    return String(prices.reduce((a, b) => a + b, 0) * 0.9);
  }
  function syntheticListTags(tags) {
    return tags.length === 0 ? '[]' : tags.join(',');
  }

  const packet = makeValidatedPacket(
    [
      { id: 'R1-S1', text: 'Applies 20% discount for bulk orders.' },
      { id: 'R1-S2', text: 'Returns all active tags.' },
      { id: 'R1-S3', text: 'Formats zero items as [] literal.' },
    ],
    [
      { id: 'R1-S1', input: 'syntheticDiscountTotal([50, 50])', expected: '80' },
      { id: 'R1-S2', input: 'syntheticListTags(["b", "a"])', expected: 'a,b' },
      { id: 'R1-S3', input: 'syntheticListTags([])', expected: '[]' },
    ]
  );

  const actualS1 = syntheticDiscountTotal([50, 50]);
  const actualS2 = syntheticListTags(['b', 'a']);
  const actualS3 = syntheticListTags([]);

  const { before } = makeSnapshots(['R1-S1', 'R1-S2', 'R1-S3']);
  // Unknown affected set after environment change represented as null after snapshot
  const payload = {
    version: 1,
    packet,
    observations: [
      { id: 'R1-S3', actual: actualS3, validity: 'valid' },
      { id: 'R1-S1', actual: actualS1, validity: 'valid' },
      { id: 'R1-S2', actual: actualS2, validity: 'invented' },
    ],
    before,
    after: null,
  };

  const run = runEval(JSON.stringify(payload));
  assert.equal(run.status, 0, `expected exit 0, got ${run.status}: ${run.stderr}`);
  assert.equal(run.stderr, '');
  const out = JSON.parse(run.stdout);
  assert.deepEqual(out, {
    version: 1,
    rows: [
      { id: 'R1-S1', status: 'mismatch' },
      { id: 'R1-S2', status: 'invented' },
      { id: 'R1-S3', status: 'match' },
    ],
    invalidated: ['R1-S1', 'R1-S2', 'R1-S3'],
  });
  // No raw inputs, no actual/expected, no verdicts in output
  assert.equal(run.stdout.includes('syntheticDiscountTotal'), false);
  assert.equal(run.stdout.includes('PASS'), false);
  assert.equal(run.stdout.includes('ISSUES'), false);
  assert.equal(run.stdout.includes('BLOCKED'), false);
});

test('compare: covers match, correction, ambiguous rule, omitted observation, absent actual, exact equality without trimming, and inert command-like strings', () => {
  const packet = makeValidatedPacket(
    [
      { id: 'R2-S1', text: 'Preserves leading and trailing spaces verbatim.' },
      { id: 'R1-S1', text: 'Returns exact inert shell-like string.' },
      { id: 'R1-S2', text: 'Handles ambiguous tie-breaking rule.' },
      { id: 'R1-S3', text: 'Handles omitted observation.' },
      { id: 'R1-S4', text: 'Handles unavailable valid actual.' },
      { id: 'R1-S5', text: 'Handles invented with null actual.' },
    ],
    [
      { id: 'R2-S1', input: 'keepSpaces(" x ")', expected: ' x ' },
      { id: 'R1-S1', input: 'echo("$(whoami) `id`")', expected: '$(whoami) `id`; rm -rf /' },
      { id: 'R1-S2', input: 'tieBreak(["a", "b"])', expected: 'a' },
      { id: 'R1-S3', input: 'omitted()', expected: 'ok' },
      { id: 'R1-S4', input: 'unavailable()', expected: 'ok' },
      { id: 'R1-S5', input: 'inventedNull()', expected: 'sorted' },
    ]
  );

  const ids = ['R2-S1', 'R1-S1', 'R1-S2', 'R1-S3', 'R1-S4', 'R1-S5'];
  const { before, after } = makeSnapshots(ids);

  // Before correction: trimmed string fails exact equality
  const beforeFix = runEval(JSON.stringify({
    version: 1,
    packet,
    observations: [
      { id: 'R2-S1', actual: 'x', validity: 'valid' },
      { id: 'R1-S1', actual: '$(whoami) `id`; rm -rf /', validity: 'valid' },
      { id: 'R1-S2', actual: null, validity: 'ambiguous' },
      // R1-S3 omitted
      { id: 'R1-S4', actual: null, validity: 'valid' },
      { id: 'R1-S5', actual: null, validity: 'invented' },
    ],
    before,
    after,
  }));
  assert.equal(beforeFix.status, 0, beforeFix.stderr);
  assert.deepEqual(JSON.parse(beforeFix.stdout), {
    version: 1,
    rows: [
      { id: 'R2-S1', status: 'mismatch' },
      { id: 'R1-S1', status: 'match' },
      { id: 'R1-S2', status: 'ambiguous' },
      { id: 'R1-S3', status: 'missing' },
      { id: 'R1-S4', status: 'missing' },
      { id: 'R1-S5', status: 'invented' },
    ],
    invalidated: [],
  });

  // After correction: exact untrimmed string matches
  const afterFix = runEval(JSON.stringify({
    version: 1,
    packet,
    observations: [
      { id: 'R2-S1', actual: ' x ', validity: 'valid' },
      { id: 'R1-S1', actual: '$(whoami) `id`; rm -rf /', validity: 'valid' },
      { id: 'R1-S2', actual: 'b', validity: 'ambiguous' },
      { id: 'R1-S3', actual: 'ok', validity: 'valid' },
      { id: 'R1-S4', actual: 'ok', validity: 'valid' },
      { id: 'R1-S5', actual: 'unsorted', validity: 'invented' },
    ],
    before,
    after,
  }));
  assert.equal(afterFix.status, 0, afterFix.stderr);
  assert.deepEqual(JSON.parse(afterFix.stdout), {
    version: 1,
    rows: [
      { id: 'R2-S1', status: 'match' },
      { id: 'R1-S1', status: 'match' },
      { id: 'R1-S2', status: 'ambiguous' },
      { id: 'R1-S3', status: 'match' },
      { id: 'R1-S4', status: 'match' },
      { id: 'R1-S5', status: 'invented' },
    ],
    invalidated: [],
  });

  // Exact empty string actual matches empty expected? (4A requires nonblank expected, so empty actual vs nonblank expected is mismatch)
  const emptyActual = runEval(JSON.stringify({
    version: 1,
    packet: makeValidatedPacket([{ id: 'R1-S1', text: 'Nonblank expected' }], [{ id: 'R1-S1', input: 'f()', expected: 'nonempty' }]),
    observations: [{ id: 'R1-S1', actual: '', validity: 'valid' }],
    ...makeSnapshots(['R1-S1']),
  }));
  assert.equal(emptyActual.status, 0, emptyActual.stderr);
  assert.deepEqual(JSON.parse(emptyActual.stdout).rows, [{ id: 'R1-S1', status: 'mismatch' }]);
});

test('compare: invalidates individually on changed spec, source, tests, or environment digest', () => {
  const ids = ['R1-S1', 'R1-S2', 'R1-S3', 'R1-S4'];
  const packet = makeValidatedPacket(
    ids.map((id) => ({ id, text: `Scenario ${id}` })),
    ids.map((id) => ({ id, input: `in(${id})`, expected: `out(${id})` }))
  );
  const obs = ids.map((id) => ({ id, actual: `out(${id})`, validity: 'valid' }));

  for (const field of ['spec', 'source', 'tests', 'environment']) {
    const { before, after } = makeSnapshots(ids, {
      after: {
        'R1-S2': { [field]: hexDigest(`changed-${field}`) },
      },
    });
    const run = runEval(JSON.stringify({ version: 1, packet, observations: obs, before, after }));
    assert.equal(run.status, 0, `changed ${field}: ${run.stderr}`);
    const out = JSON.parse(run.stdout);
    assert.deepEqual(out.invalidated, ['R1-S2'], `changing ${field} must invalidate R1-S2`);
    assert.equal(out.rows.every((r) => r.status === 'match'), true);
  }
});

test('compare: missing snapshot, partial or malformed fingerprints, wrong keys, or unknown snapshot IDs invalidate all with exit 0', () => {
  const ids = ['R1-S1', 'R1-S2'];
  const packet = makeValidatedPacket(
    ids.map((id) => ({ id, text: `Scenario ${id}` })),
    ids.map((id) => ({ id, input: `in(${id})`, expected: `out(${id})` }))
  );
  const obs = ids.map((id) => ({ id, actual: `out(${id})`, validity: 'valid' }));
  const { before, after } = makeSnapshots(ids);

  const invalidateAllCases = [
    ['missing before field', { version: 1, packet, observations: obs, after }],
    ['missing after field', { version: 1, packet, observations: obs, before }],
    ['null before', { version: 1, packet, observations: obs, before: null, after }],
    ['null after', { version: 1, packet, observations: obs, before, after: null }],
    ['partial snapshot missing R1-S2', { version: 1, packet, observations: obs, before: { 'R1-S1': before['R1-S1'] }, after }],
    ['unknown snapshot ID', { version: 1, packet, observations: obs, before, after: { ...after, 'R9-S9': makeFingerprint('extra') } }],
    ['partial fingerprint missing environment', { version: 1, packet, observations: obs, before, after: { ...after, 'R1-S1': { spec: after['R1-S1'].spec, source: after['R1-S1'].source, tests: after['R1-S1'].tests } } }],
    ['null fingerprint field', { version: 1, packet, observations: obs, before, after: { ...after, 'R1-S1': { ...after['R1-S1'], environment: null } } }],
    ['wrong fingerprint key', { version: 1, packet, observations: obs, before, after: { ...after, 'R1-S1': { ...after['R1-S1'], extra: hexDigest('x') } } }],
    ['uppercase hex digest in fingerprint', { version: 1, packet, observations: obs, before, after: { ...after, 'R1-S1': { ...after['R1-S1'], source: after['R1-S1'].source.toUpperCase() } } }],
    ['short hex digest in fingerprint', { version: 1, packet, observations: obs, before, after: { ...after, 'R1-S1': { ...after['R1-S1'], spec: 'abcd' } } }],
    ['non-object snapshot entry', { version: 1, packet, observations: obs, before, after: { ...after, 'R1-S1': 'invalid' } }],
    ['non-object snapshot map', { version: 1, packet, observations: obs, before: [], after }],
  ];

  for (const [label, payload] of invalidateAllCases) {
    const run = runEval(JSON.stringify(payload));
    assert.equal(run.status, 0, `${label}: expected exit 0, got ${run.status}: ${run.stderr}`);
    assert.equal(run.stderr, '');
    const out = JSON.parse(run.stdout);
    assert.deepEqual(out.invalidated, ['R1-S1', 'R1-S2'], `${label}: must invalidate all scenarios`);
  }
});

test('compare: rejects invalid packet, wrong digest, unknown/duplicate observation IDs, missing/unknown validity, unsupported version, raw 1.0/1e0, and CLI misuse without echoing input', async () => {
  const packet = makeValidatedPacket(
    [{ id: 'R1-S1', text: 'Valid scenario' }],
    [{ id: 'R1-S1', input: 'x', expected: 'y' }]
  );
  const { before, after } = makeSnapshots(['R1-S1']);
  const marker = 'SECRET_EVAL_MARKER_442211';

  // Wrong digest in packet
  const badDigestPacket = {
    request: packet.request,
    result: { ...packet.result, digest: '0'.repeat(64) },
  };
  const invalidPayloads = [
    ['wrong digest', JSON.stringify({ version: 1, packet: badDigestPacket, observations: [], before, after })],
    ['unknown observation ID', JSON.stringify({ version: 1, packet, observations: [{ id: 'R9-S9', actual: 'y', validity: 'valid' }], before, after })],
    ['malformed observation ID', JSON.stringify({ version: 1, packet, observations: [{ id: 'R01-S1', actual: 'y', validity: 'valid' }], before, after })],
    ['duplicate observation ID', JSON.stringify({ version: 1, packet, observations: [{ id: 'R1-S1', actual: 'y', validity: 'valid' }, { id: 'R1-S1', actual: 'y', validity: 'valid' }], before, after })],
    ['missing validity', JSON.stringify({ version: 1, packet, observations: [{ id: 'R1-S1', actual: 'y' }], before, after })],
    ['unknown validity', JSON.stringify({ version: 1, packet, observations: [{ id: 'R1-S1', actual: 'y', validity: 'unknown' }], before, after })],
    ['non-string actual', JSON.stringify({ version: 1, packet, observations: [{ id: 'R1-S1', actual: true, validity: 'valid' }], before, after })],
    ['unsupported root version', JSON.stringify({ version: 2, packet, observations: [], before, after })],
    ['extra root key', JSON.stringify({ version: 1, packet, observations: [], before, after, extra: marker })],
    ['missing observations key', JSON.stringify({ version: 1, packet, before, after })],
    ['duplicate JSON key', `{"version":1,"version":1,"packet":${JSON.stringify(packet)},"observations":[],"before":null,"after":null}`],
    ['raw root version 1.0', `{"version":1.0,"packet":${JSON.stringify(packet)},"observations":[],"before":null,"after":null}`],
    ['raw root version 1e0', `{"version":1e0,"packet":${JSON.stringify(packet)},"observations":[],"before":null,"after":null}`],
    ['raw packet request version 1.0', `{"version":1,"packet":{"request":{"version":1.0,"scenarios":[{"id":"R1-S1","text":"Valid scenario"}],"interfaces":["formatTotals(items: Item[]): string"],"environment":["Node.js 20"]},"result":${JSON.stringify(packet.result)}},"observations":[],"before":null,"after":null}`],
    ['raw packet result version 1e0', `{"version":1,"packet":{"request":${JSON.stringify(packet.request)},"result":{"version":1e0,"digest":"${packet.result.digest}","cases":${JSON.stringify(packet.result.cases)}}},"observations":[],"before":null,"after":null}`],
    ['actual > 8192 UTF-8 bytes', JSON.stringify({ version: 1, packet, observations: [{ id: 'R1-S1', actual: 'a'.repeat(8193), validity: 'valid' }], before, after })],
    ['malformed JSON with marker', `not-json-${marker}`],
  ];

  for (const [label, raw] of invalidPayloads) {
    const run = runEval(raw);
    assert.equal(run.status, 1, `${label}: expected exit 1, got ${run.status}`);
    assert.equal(run.stdout, '', `${label}: expected empty stdout`);
    assert.ok(run.stderr.trim().length > 0, `${label}: expected generic stderr`);
    assert.equal(run.stderr.includes(marker), false, `${label}: stderr echoed marker`);
  }

  // CLI usage error exits 2 without echoing arguments
  const usageRun = runEval(JSON.stringify({ version: 1, packet, observations: [], before, after }), [marker]);
  assert.equal(usageRun.status, 2);
  assert.equal(usageRun.stdout, '');
  assert.ok(usageRun.stderr.trim().length > 0);
  assert.equal(usageRun.stderr.includes(marker), false);

  // Module export parseVersionedJson in acceptance-design.mjs
  const designMod = await import(designHelperPath);
  assert.equal(typeof designMod.parseVersionedJson, 'function', 'acceptance-design.mjs must export parseVersionedJson');
  assert.deepEqual(designMod.parseVersionedJson('{"version":1}'), Object.assign(Object.create(null), { version: 1 }));
  assert.equal(typeof designMod.parseVersionedJson('1'), 'number');
  assert.throws(() => designMod.parseVersionedJson('1.0'));
  assert.throws(() => designMod.parseVersionedJson('1e0'));
  assert.throws(() => designMod.parseVersionedJson('2'));
  assert.throws(() => designMod.parseVersionedJson('0'));
});

test('compare: enforces 1 MiB compact packet limit inside valid 4 MiB input, 4 MiB whole-input cap, no state writes, and reference decision table', () => {
  // Build a request with 126x8192 + exact fit so we can craft a packet of exactly 1,048,576 bytes and 1,048,577 bytes
  const baseScenarios = Array.from({ length: 126 }, (_, i) => ({ id: `R1-S${i + 1}`, text: 'a'.repeat(8192) }));
  const probeReq = { version: 1, scenarios: [...baseScenarios, { id: 'R1-S127', text: 'a' }], interfaces: [], environment: [] };
  const dummyDigest = '0'.repeat(64);
  const probeMinRet = {
    request: probeReq,
    result: { version: 1, digest: dummyDigest, cases: probeReq.scenarios.map((s) => ({ id: s.id, input: 'x', expected: 'y' })) },
  };
  const exactLastLen = 1 + (1048576 - Buffer.byteLength(JSON.stringify(probeMinRet), 'utf8'));
  const headroomReq = {
    version: 1,
    scenarios: [...baseScenarios, { id: 'R1-S127', text: 'a'.repeat(exactLastLen - 10) }],
    interfaces: [],
    environment: [],
  };
  const reqOut = runDesign(['request'], JSON.stringify(headroomReq));
  assert.equal(reqOut.status, 0, reqOut.stderr);
  const { digest, request } = JSON.parse(reqOut.stdout);

  // Exact 1 MiB compact packet -> exit 0
  const fitPacket = {
    request,
    result: {
      version: 1,
      digest,
      cases: request.scenarios.map((s, idx) => ({ id: s.id, input: idx === 0 ? 'x'.repeat(11) : 'x', expected: 'y' })),
    },
  };
  assert.equal(Buffer.byteLength(JSON.stringify(fitPacket), 'utf8'), 1048576);
  const fitEvalPayload = JSON.stringify({ version: 1, packet: fitPacket, observations: [], before: null, after: null });
  assert.ok(Buffer.byteLength(fitEvalPayload, 'utf8') < 4 * 1024 * 1024);
  const fitRun = runEval(fitEvalPayload);
  assert.equal(fitRun.status, 0, `exact 1 MiB packet inside valid 4 MiB input must pass: ${fitRun.stderr}`);

  // 1 MiB + 1 byte compact packet inside valid 4 MiB input -> exit 1
  const overPacket = {
    request,
    result: {
      version: 1,
      digest,
      cases: request.scenarios.map((s, idx) => ({ id: s.id, input: idx === 0 ? 'x'.repeat(12) : 'x', expected: 'y' })),
    },
  };
  assert.equal(Buffer.byteLength(JSON.stringify(overPacket), 'utf8'), 1048577);
  const overPacketPayload = JSON.stringify({ version: 1, packet: overPacket, observations: [], before: null, after: null });
  assert.ok(Buffer.byteLength(overPacketPayload, 'utf8') < 4 * 1024 * 1024);
  const overPacketRun = runEval(overPacketPayload);
  assert.equal(overPacketRun.status, 1, '1 MiB + 1 byte compact packet inside 4 MiB input must exit 1');
  assert.equal(overPacketRun.stdout, '');

  // Exact 4 MiB whole input -> exit 0; 4 MiB + 1 byte -> exit 1
  const smallPacket = makeValidatedPacket([{ id: 'R1-S1', text: 'Small' }], [{ id: 'R1-S1', input: 'a', expected: 'b' }]);
  const baseEval = JSON.stringify({ version: 1, packet: smallPacket, observations: [], before: null, after: null });
  const exact4MiB = baseEval + ' '.repeat(4 * 1024 * 1024 - Buffer.byteLength(baseEval, 'utf8'));
  assert.equal(Buffer.byteLength(exact4MiB, 'utf8'), 4 * 1024 * 1024);
  assert.equal(runEval(exact4MiB).status, 0);
  const over4MiB = exact4MiB + ' ';
  assert.equal(Buffer.byteLength(over4MiB, 'utf8'), 4 * 1024 * 1024 + 1);
  assert.equal(runEval(over4MiB).status, 1);

  // Zero state writes: running in an empty temp cwd leaves the directory empty
  const emptyCwd = mkdtempSync(join(tmpdir(), 'acceptance-eval-nowrite-'));
  try {
    assert.deepEqual(readdirSync(emptyCwd), []);
    assert.equal(runEval(baseEval, [], evalHelperPath, { cwd: emptyCwd }).status, 0);
    assert.deepEqual(readdirSync(emptyCwd), [], 'acceptance-evaluation.mjs must write no files in cwd');
  } finally {
    rmSync(emptyCwd, { recursive: true, force: true });
  }

  // Reference defines First submission, Disputes, Invalidation, Reporting, decision table, module entry points, and raw-data suppression
  assert.equal(existsSync(evalRefPath), true, 'references/acceptance-evaluation.md must exist');
  const ref = readFileSync(evalRefPath, 'utf8');
  for (const heading of ['## First submission', '## Disputes', '## Invalidation', '## Reporting']) {
    assert.ok(ref.includes(heading), `acceptance-evaluation.md must define ${heading}`);
  }
  assert.match(ref, /parseVersionedJson/);
  assert.match(ref, /validateReturnPacket/);
  assert.match(ref, /observations, never evidence|never evidence for an invalidated target|rows are observations/i);
  assert.match(ref, /4 MiB|4,194,304/);
  assert.match(ref, /1 MiB|1,048,576/);
  assert.doesNotMatch(ref, /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|agy -p|opencode run|cursor-agent|run_command)\b/);
});

// --- Task 1.2: Capture the first candidate and evaluate behavior privately ---

const skillMdPath = join(buildSkillDir, 'SKILL.md');
const designRefPath = join(buildSkillDir, 'references', 'acceptance-design.md');
const devRefPath = join(buildSkillDir, 'references', 'developer-brief-and-delivery.md');
const lanesIntakePath = join(buildSkillDir, 'references', 'lanes-intake-and-briefs.md');
const lanesReviewPath = join(buildSkillDir, 'references', 'lanes-review-and-delivery.md');

test('delivery: SKILL.md lists evaluation files, keeps §6 pointers short, stays within 24,000 bytes, and preserves design-only and disabled paths', () => {
  const raw = readFileSync(skillMdPath, 'utf8');
  const bodyMatch = raw.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  assert.ok(bodyMatch, 'SKILL.md must have frontmatter');
  const body = bodyMatch[1];
  assert.ok(
    Buffer.byteLength(body, 'utf8') <= 24000,
    `SKILL.md body is ${Buffer.byteLength(body, 'utf8')} bytes, exceeding 24,000`
  );

  // Files table lists both new files
  assert.match(body, /`references\/acceptance-evaluation\.md`/);
  assert.match(body, /`scripts\/acceptance-evaluation\.mjs`/);

  // §6 points to acceptance-evaluation.md for both delivery paths
  const sec6 = body.slice(body.indexOf('## 6. Review loop'), body.indexOf('## 7. Integrate'));
  assert.match(sec6, /references\/acceptance-evaluation\.md`?\s*›\s*`?First submission`?/);

  // Designer-only mode remains intact and does not trigger evaluation; rendering fixed at 4A intake step 4
  const designRef = readFileSync(designRefPath, 'utf8');
  const designIntro = designRef.slice(0, designRef.indexOf('## Designer-only mode'));
  assert.match(designIntro, /separate explicit opt-in to acceptance evaluation/i);
  assert.match(designIntro, /design-only calls remain a no-op for evaluation/i);
  assert.match(designIntro, /no automatic rollout.*no default change/i);
  const designIntake = designRef.slice(designRef.indexOf('### Eligibility and approved inputs'), designRef.indexOf('### Manual handoff and single consent gate'));
  assert.match(designIntake, /fix the public output rendering procedure.*before the designer replies.*private scratch/i);
});

test('delivery: both vendor-writes and session-writes paths place first-submission evaluation after snapshot and reviewer launch before fix feedback', () => {
  const devRef = readFileSync(devRefPath, 'utf8');
  const lanesIntake = readFileSync(lanesIntakePath, 'utf8');
  const lanesReview = readFileSync(lanesReviewPath, 'utf8');

  // Intake opt-in pointers in both paths
  assert.match(devRef, /references\/acceptance-evaluation\.md`?\s*›\s*`?First submission`?/);
  assert.match(lanesIntake, /references\/acceptance-evaluation\.md`?\s*›\s*`?First submission`?/);

  // Vendor-writes §6 first-submission placement
  const devSec6 = devRef.slice(devRef.indexOf('### Section 6: Phase review loop details'), devRef.indexOf('### Timing, helper exit 2'));
  assert.match(devSec6, /references\/acceptance-evaluation\.md`?\s*›\s*`?First submission`?/);
  assert.match(devSec6, /first-submission|first submission/i);
  assert.match(devSec6, /before fix|before.*round-2|after.*snapshot.*reviewer|after.*reviewer launch/i);

  // Session-writes §6 first-submission placement
  const lanesSec6 = lanesReview.slice(lanesReview.indexOf('## Section 6: Review loop details'), lanesReview.indexOf('## Accepting a root-cause claim'));
  assert.match(lanesSec6, /references\/acceptance-evaluation\.md`?\s*›\s*`?First submission`?/);
  assert.match(lanesSec6, /first-submission|first submission/i);
  assert.match(lanesSec6, /before fix|before.*fix round|after.*reviewer|reviewer launch/i);
});

test('delivery: acceptance-evaluation.md pins predeclared rendering, earliest combined two-phase candidate, private export, isolation BLOCKED, and independence disclosures', () => {
  const ref = readFileSync(evalRefPath, 'utf8');
  const firstSub = ref.slice(ref.indexOf('## First submission'), ref.indexOf('## Disputes'));

  // Explicit opt-in separate from design-only, requiring 4A validation, approved coverage, full requirements, and prior consent
  assert.match(firstSub, /explicit.*opt-in|explicitly opt into evaluation separately/i);
  assert.match(firstSub, /design-only/i);
  assert.match(firstSub, /no automatic rollout|no.*paid handoff/i);
  assert.match(firstSub, /4A.*validat|validated.*4A/i);
  assert.match(firstSub, /approved coverage|scenario-coverage\.mjs/i);
  assert.match(firstSub, /full.*requirements/i);
  assert.match(firstSub, /prior consent|explicit consent/i);

  // Rendering declared at 4A intake before designer return, saved in private scratch, preserves all characters, late rendering -> disputed
  assert.match(firstSub, /before.*designer (return|reply)/i);
  assert.match(firstSub, /private scratch/i);
  assert.match(firstSub, /preserve all characters/i);
  assert.match(firstSub, /unambiguous rendering/i);
  assert.match(firstSub, /late rendering|declared late/i);
  assert.match(firstSub, /dispute/i);

  // Immutable first fully combined candidate per ID, including a two-phase example, earliest combined candidate (integration if needed), never delay §6
  assert.match(firstSub, /immutable first candidate/i);
  assert.match(firstSub, /all retained tasks mapped/i);
  assert.match(firstSub, /earliest combined candidate/i);
  assert.match(firstSub, /two-phase|Phase 1.*Phase 2/is);
  assert.match(firstSub, /never delay §6|never delay section 6/i);

  // Independence disclosure for prior correction, late capture, and Single / self-exposure
  assert.match(firstSub, /first-submission independence not established/i);
  assert.match(firstSub, /prior correction/i);
  assert.match(firstSub, /late capture/i);
  assert.match(firstSub, /Single|self-exposure/i);

  // Disposable exact export under private scratch outside checkout and developer copy, authorized isolated execution, no undeclared effects, never execute designer text, else BLOCKED
  assert.match(firstSub, /disposable exact export/i);
  assert.match(firstSub, /outside every checkout and developer copy/i);
  assert.match(firstSub, /authorized isolated execution/i);
  assert.match(firstSub, /without developer access or writes back/i);
  assert.match(firstSub, /never execute pasted text or take commands from designer output/i);
  assert.match(firstSub, /undeclared effects/i);
  assert.match(firstSub, /never bypass reviewer launch/i);
  assert.match(firstSub, /isolation, private scratch, or execution permission is unavailable, mark evaluation `BLOCKED`/i);
});

// --- Task 1.3: Handle disputed cases and reveal valid failures ---

const hostClaudePath = join(buildSkillDir, 'host-claude-code.md');
const hostCodexPath = join(buildSkillDir, 'host-codex.md');
const hostAgyPath = join(buildSkillDir, 'host-antigravity.md');

test('dispute: acceptance-evaluation.md pins spec check even on match, format-only equivalence, invented/ambiguous handling, full-packet replacement, and worked examples R12-S1/R12-S2', () => {
  const ref = readFileSync(evalRefPath, 'utf8');
  const disputes = ref.slice(ref.indexOf('## Disputes'), ref.indexOf('## Invalidation'));

  // Spec comparison even on match; mismatch -> dispute pending semantic check; format-only -> equivalence, never ISSUES or reveal
  assert.match(disputes, /even on a match/i);
  assert.match(disputes, /dispute pending semantic check/i);
  assert.match(disputes, /format-only difference.*semantic equivalence/is);
  assert.match(disputes, /never mark a format-only difference as `ISSUES` and never reveal/i);

  // Invented obligations rejected without changing scope; ambiguous -> ask user, BLOCKED; genuine contradiction -> ISSUES
  assert.match(disputes, /invented obligation.*unstated sorting.*reject the extra obligation without changing approved scope.*`BLOCKED` while awaiting a valid replacement/is);
  assert.match(disputes, /genuine ambiguity.*classify `validity: "ambiguous"`, ask the user for clarification, and mark the scenario `BLOCKED` while unresolved/is);
  assert.match(disputes, /genuine contradiction.*contradicts approved behavior.*record `ISSUES`/is);

  // Private reveal only after evaluation for valid failure, writer self-check, coordinator first-access check before staging/commit/apply/shared review, local history BLOCKED rule, no rewriting or removal-commit-then-integrate
  assert.match(disputes, /only after evaluation/i);
  assert.match(disputes, /withhold passing pairs/i);
  assert.match(disputes, /keep all raw cases out of Git and durable logs/i);
  assert.match(disputes, /private reruns only/i);
  assert.match(disputes, /private channel/i);
  assert.match(disputes, /fix rounds are exhausted/i);
  assert.match(disputes, /forbid.*copying.*revealed raw.*case.*into tracked files|must explicitly forbid.*copying.*raw.*into.*repository|forbid copying any revealed raw acceptance case/i);
  assert.match(disputes, /self-check.*before staging or committing/i);
  assert.match(disputes, /at first access.*before.*first staging.*commit.*transfer to any reviewer|before.*first staging.*apply.*commit.*transfer to any reviewer/i);
  assert.match(disputes, /before any staging, commit, or shared review/i);
  assert.match(disputes, /intermediate commits whose final net diff no longer shows the case/i);
  assert.match(disputes, /private.*send-back|private rejection\/send-back/i);
  assert.match(disputes, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);
  assert.match(disputes, /never publish an affected branch/i);
  assert.match(disputes, /preserve.*history/i);
  assert.match(disputes, /never rewrite or delete already-committed history/i);
  assert.match(disputes, /never add a removal commit and then integrate|no removal-commit-then-integrate/i);
  assert.match(disputes, /normal review after correction/i);
  assert.match(disputes, /regression evidence only/i);
  assert.match(disputes, /Single mode/i);

  // Sanitized findings outside vendor review records, never review credit
  assert.match(disputes, /sanitized evidence outside vendor review records/i);
  assert.match(disputes, /never as a review credit/i);

  // One-ID replacement request + validation + recombination under original full request digest + never send prior cases + never modify unaffected cases + invented awaiting replacement BLOCKED
  assert.match(disputes, /one-ID replacement request/i);
  assert.match(disputes, /original interface and environment/i);
  assert.match(disputes, /never send prior cases/i);
  assert.match(disputes, /one-ID digest/i);
  assert.match(disputes, /recombine the validated replacement case with the unchanged withheld cases/i);
  assert.match(disputes, /revalidate the full packet against the original full request digest/i);
  assert.match(disputes, /never modify unaffected cases/i);
  assert.match(disputes, /invented case awaiting valid replacement remains `BLOCKED`/i);

  // Worked examples for R12-S1 and R12-S2
  assert.match(disputes, /R12-S1/);
  assert.match(disputes, /R12-S2/);
});

const STEP5_INSPECTION_ANCHOR = "run step 1's private raw-case inspection";

function assertStep5InspectionOrder(step5Text, reReviewAnchor, label, extraAnchors = []) {
  const inspectIdx = step5Text.indexOf(STEP5_INSPECTION_ANCHOR);
  const reReviewIdx = step5Text.indexOf(reReviewAnchor);
  assert.notEqual(inspectIdx, -1, `${label} must include "${STEP5_INSPECTION_ANCHOR}"`);
  assert.notEqual(reReviewIdx, -1, `${label} must keep "${reReviewAnchor}"`);
  assert.ok(inspectIdx < reReviewIdx, `${label} private inspection must precede "${reReviewAnchor}"`);
  for (const extraAnchor of extraAnchors) {
    const extraIdx = step5Text.indexOf(extraAnchor);
    assert.notEqual(extraIdx, -1, `${label} must keep "${extraAnchor}"`);
    assert.ok(inspectIdx < extraIdx, `${label} private inspection must precede "${extraAnchor}"`);
  }
}

test('dispute: 4A rule 1, both brief rules, both §6 fix rules, step 7 accepted-tree commit, and lane diff check carry the sole private reveal exception and block raw cases from Git', () => {
  const designRef = readFileSync(designRefPath, 'utf8');
  const devRef = readFileSync(devRefPath, 'utf8');
  const lanesIntake = readFileSync(lanesIntakePath, 'utf8');
  const lanesReview = readFileSync(lanesReviewPath, 'utf8');

  // 4A rule 1 updated with sole exception
  const withholdingSec = designRef.slice(designRef.indexOf('## Developer withholding and scratch rules'), designRef.indexOf('## Progress log and resume'));
  assert.match(withholdingSec, /sole exception/i);
  assert.match(withholdingSec, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/);
  assert.match(withholdingSec, /private ephemeral/i);

  // Both brief rules updated
  const devBriefSec = devRef.slice(devRef.indexOf('## Brief structure (section 5)'), devRef.indexOf('## Sections 5 and 6 details'));
  assert.match(devBriefSec, /sole exception/i);
  assert.match(devBriefSec, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/);

  const laneBriefSec = lanesIntake.slice(lanesIntake.indexOf('## Section 5: Lane brief template'));
  assert.match(laneBriefSec, /sole exception/i);
  assert.match(laneBriefSec, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/);

  // Vendor-writes brief part 7 tells committing copy developers to self-check before staging or committing
  const devGitBoundary = devBriefSec.slice(devBriefSec.indexOf('7. **Git boundary.**'), devBriefSec.indexOf('8. **Reviews.**'));
  assert.match(devGitBoundary, /self-check.*before staging or committing/i);

  // Vendor-writes §6 step 1 runs private raw-case inspection at first access BEFORE dev-copy check/apply, temporary staging, snapshot, or reviewer refresh
  const devSec6 = devRef.slice(devRef.indexOf('### Section 6: Phase review loop details'), devRef.indexOf('### Timing, helper exit 2'));
  const devStep1 = devSec6.slice(devSec6.indexOf('1. **Candidate diff'), devSec6.indexOf('2. **Your own read'));
  const devStep5 = devSec6.slice(devSec6.indexOf('5. **Fix round.**'), devSec6.indexOf('6. **Acceptance.**'));
  const devStep7 = devSec6.slice(devSec6.indexOf('7. **Accepted-tree commit.**'), devSec6.indexOf('8. **Two rounds without accepted evidence.**'));
  const devSec7 = devRef.slice(devRef.indexOf('### Section 7. Integrate and validate locally'), devRef.indexOf('### Section 8. Deliver'));

  const dev1InspectIdx = devStep1.search(/private.*raw-case inspection|inspect.*privately.*raw acceptance case/i);
  const dev1CheckIdx = devStep1.indexOf('dev-copy.mjs check');
  const dev1ApplyIdx = devStep1.indexOf('dev-copy.mjs apply');
  const dev1SnapshotIdx = devStep1.indexOf('snapshot reviewed tree');
  const dev1RefreshIdx = devStep1.indexOf('Workspace: <copy>');
  assert.ok(dev1InspectIdx >= 0, 'devStep1 must run private raw-case inspection at first access');
  assert.ok(dev1InspectIdx < dev1CheckIdx, 'devStep1 private inspection must precede dev-copy.mjs check');
  assert.ok(dev1InspectIdx < dev1ApplyIdx, 'devStep1 private inspection must precede dev-copy.mjs apply');
  assert.ok(dev1InspectIdx < dev1SnapshotIdx, 'devStep1 private inspection must precede snapshot reviewed tree');
  assert.ok(dev1InspectIdx < dev1RefreshIdx, 'devStep1 private inspection must precede Workspace: <copy> reviewer refresh');
  assert.match(devStep1, /at first access/i);
  assert.match(devStep1, /intermediate commits whose final net diff no longer shows the case/i);
  assert.match(devStep1, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);
  assert.match(devStep1, /never publish an affected branch/i);
  assert.match(devStep1, /preserve.*history/i);
  assert.match(devStep1, /never add a removal commit and then integrate|no removal-commit-then-integrate/i);

  // Vendor-writes §6 step 5 requires writer self-check and private inspection at first access BEFORE applying or re-reviewing
  assert.match(devStep5, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/);
  assert.match(devStep5, /private ephemeral round-2 fix brief/i);
  assert.match(devStep5, /private channel/i);
  assert.match(devStep5, /withhold passing pairs/i);
  assert.match(devStep5, /forbid.*copying.*raw.*case.*into.*tracked|must not copy.*raw.*case.*into.*tracked|forbid.*copying.*revealed.*into.*repository/i);
  assert.match(devStep5, /self-check.*before staging or committing/i);
  assertStep5InspectionOrder(devStep5, 're-review round diff', 'devStep5', ['repeat second reviewer']);
  assert.match(devStep5, /intermediate commits whose final net diff no longer shows the case/i);
  assert.match(devStep5, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);
  assert.match(devStep5, /never publish an affected branch/i);

  // Vendor-writes §6 step 7 re-inspects BEFORE initializing the fresh index, applying, staging, or committing (without claiming to run before shared review)
  const dev7InspectIdx = devStep7.search(/raw acceptance case/i);
  const dev7InitIdx = devStep7.indexOf('initialize a fresh index');
  const dev7AddIdx = devStep7.indexOf('git add -u');
  assert.ok(dev7InspectIdx >= 0, 'devStep7 must re-inspect for raw acceptance cases');
  assert.ok(dev7InspectIdx < dev7InitIdx, 'devStep7 private inspection must precede initialize a fresh index');
  assert.ok(dev7InspectIdx < dev7AddIdx, 'devStep7 private inspection must precede git add -u');
  assert.doesNotMatch(devStep7, /before any staging, commit, or shared review/i, 'devStep7 runs after reviews and must not claim to run before shared review');
  assert.match(devStep7, /private.*send-back|send back.*privately/i);
  assert.match(devStep7, /intermediate commits whose final net diff no longer shows the case/i);
  assert.match(devStep7, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);
  assert.match(devStep7, /never publish an affected branch/i);
  assert.match(devStep7, /never rewrite or delete already-committed history/i);
  assert.match(devSec7, /never publish an affected branch/i);

  // Session-writes Single mode and §6 step 1 run private raw-case inspection BEFORE committing lane work, staging, or shared review
  const laneSec6 = lanesReview.slice(lanesReview.indexOf('## Section 6: Review loop details'), lanesReview.indexOf('## Accepting a root-cause claim'));
  const laneSingle = laneSec6.slice(laneSec6.indexOf('**Single mode'), laneSec6.indexOf('1. **Coordinator diff check.**'));
  const laneStep1 = laneSec6.slice(laneSec6.indexOf('1. **Coordinator diff check.**'), laneSec6.indexOf('2. **Lane transcript check.**'));
  const laneStep5 = laneSec6.slice(laneSec6.indexOf('5. **Fix rounds.**'), laneSec6.indexOf('6. **Close item.**'));
  const laneSec7 = lanesReview.slice(lanesReview.indexOf('## Section 7: Integration and local validation'), lanesReview.indexOf('## Section 8: Delivery and serialized CI'));
  const laneSec7Step1 = laneSec7.slice(laneSec7.indexOf('1. Create or continue'), laneSec7.indexOf('2. Write reserved'));

  assert.match(laneSingle, /self-check.*before staging.*committing/i);
  assert.match(laneSingle, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);

  const lane1InspectIdx = laneStep1.search(/raw acceptance case/i);
  const lane1CommitFirstIdx = laneStep1.indexOf('commit lane work first');
  const lane1DiffIdx = laneStep1.indexOf('Inspect `git -C <worktree> diff <lane base>...HEAD`');
  assert.ok(lane1InspectIdx >= 0, 'laneStep1 must inspect for raw acceptance cases');
  assert.ok(lane1CommitFirstIdx >= 0, 'laneStep1 must keep commit lane work first step');
  assert.ok(lane1DiffIdx >= 0, 'laneStep1 must keep coordinator diff inspection');
  assert.ok(lane1InspectIdx < lane1CommitFirstIdx, 'laneStep1 private inspection must precede commit lane work first');
  assert.ok(lane1InspectIdx < lane1DiffIdx, 'laneStep1 private inspection must precede coordinator diff inspection');
  assert.match(laneStep1, /at first access/i);
  assert.match(laneStep1, /private.*send-back|send back.*privately/i);
  assert.match(laneStep1, /before any staging, commit, or transfer to any reviewer/i);
  assert.match(laneStep1, /intermediate commits whose final net diff no longer shows the case/i);
  assert.match(laneStep1, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);
  assert.match(laneStep1, /never publish an affected branch/i);
  assert.match(laneStep1, /never rewrite or delete already-committed history/i);
  assert.match(laneStep1, /never add a removal commit and then integrate|no removal-commit-then-integrate/i);

  assert.match(laneStep5, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/);
  assert.match(laneStep5, /private ephemeral lane fix message/i);
  assert.match(laneStep5, /private channel/i);
  assert.match(laneStep5, /withhold passing pairs/i);
  assert.match(laneStep5, /forbid.*copying.*raw.*case.*into.*tracked|must not copy.*raw.*case.*into.*tracked|forbid.*copying.*revealed.*into.*repository/i);
  assert.match(laneStep5, /self-check.*before staging or committing/i);
  assertStep5InspectionOrder(laneStep5, 're-review fix diffs', 'laneStep5');
  assert.match(laneStep5, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is);

  // Session-writes §7 step 1 forbids integrating a lane branch whose local history contains raw cases (no removal-commit-then-integrate)
  assert.match(laneSec7Step1, /intermediate commits whose final net diff no longer shows the case/i);
  assert.match(laneSec7Step1, /`BLOCKED`.*stop integration, disclosure,? and publication/is);
  assert.match(laneSec7Step1, /never publish an affected branch/i);
  assert.match(laneSec7Step1, /never add a removal commit and then integrate|no removal-commit-then-integrate/i);
  assert.match(laneSec7, /never publish an affected branch/i);
});

test('dispute: step 5 order check rejects reversed-order mutations on developer and lane paths', () => {
  const devRef = readFileSync(devRefPath, 'utf8');
  const devSec6 = devRef.slice(devRef.indexOf('### Section 6: Phase review loop details'), devRef.indexOf('### Timing, helper exit 2'));
  const devStep5 = devSec6.slice(devSec6.indexOf('5. **Fix round.**'), devSec6.indexOf('6. **Acceptance.**'));

  const devInspectionMatch = devStep5.match(/When opt-in acceptance evaluation is active, run step 1's private raw-case inspection[\s\S]*?then integrate\)\./);
  assert.ok(devInspectionMatch, 'devStep5 must contain the verbatim inspection sentence');
  const devReversed = devStep5
    .replace(`${devInspectionMatch[0]} `, '')
    .replace('re-review round diff and rerun validation;', `re-review round diff and rerun validation; ${devInspectionMatch[0]}`);
  assert.notEqual(devReversed, devStep5, 'devStep5 reversed-order mutation must alter text');
  assert.throws(
    () => assertStep5InspectionOrder(devReversed, 're-review round diff', 'devStep5', ['repeat second reviewer']),
    /devStep5 private inspection must precede "re-review round diff"/
  );

  const lanesReview = readFileSync(lanesReviewPath, 'utf8');
  const laneSec6 = lanesReview.slice(lanesReview.indexOf('## Section 6: Review loop details'), lanesReview.indexOf('## Accepting a root-cause claim'));
  const laneStep5 = laneSec6.slice(laneSec6.indexOf('5. **Fix rounds.**'), laneSec6.indexOf('6. **Close item.**'));

  const laneInspectionMatch = laneStep5.match(/After the fix round returns, run step 1's private raw-case inspection[\s\S]*?then integrate\)\./);
  assert.ok(laneInspectionMatch, 'laneStep5 must contain the verbatim inspection sentence');
  const laneReversed = laneStep5
    .replace(`${laneInspectionMatch[0]} `, '')
    .replace('re-review fix diffs;', `re-review fix diffs; ${laneInspectionMatch[0]}`);
  assert.notEqual(laneReversed, laneStep5, 'laneStep5 reversed-order mutation must alter text');
  assert.throws(
    () => assertStep5InspectionOrder(laneReversed, 're-review fix diffs', 'laneStep5'),
    /laneStep5 private inspection must precede "re-review fix diffs"/
  );
});

test('dispute: all three host files enforce pre-staging/pre-commit self-check, first-access private inspection before commit or review, local-history BLOCKED rule, and Fix rounds limits', () => {
  for (const [label, path] of [
    ['host-claude-code.md', hostClaudePath],
    ['host-codex.md', hostCodexPath],
    ['host-antigravity.md', hostAgyPath],
  ]) {
    const content = readFileSync(path, 'utf8');
    const lanesIdx = content.indexOf('\n### Lanes\n');
    const fixIdx = content.indexOf('\n### Fix rounds\n');
    assert.ok(lanesIdx >= 0, `${label} must contain ### Lanes`);
    assert.ok(fixIdx >= 0, `${label} must contain ### Fix rounds`);
    const nextIdx = content.indexOf('\n### Approvals\n', fixIdx);
    const lanesSection = content.slice(lanesIdx, fixIdx);
    const fixSection = content.slice(fixIdx, nextIdx > fixIdx ? nextIdx : undefined);

    assert.match(lanesSection, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/, `${label} Lanes must point to acceptance-evaluation.md › Disputes`);
    assert.match(lanesSection, /self-check.*before staging or committing/i, `${label} Lanes must require committing writers to self-check before staging or committing`);
    assert.match(lanesSection, /at first access.*before.*staging.*commit.*transfer to any reviewer|before.*staging.*committing.*transferring to any reviewer/i, `${label} Lanes must require first-access private inspection before staging, commit, or reviewer transfer`);
    assert.match(lanesSection, /intermediate commits whose final net diff no longer shows the case/i, `${label} Lanes must inspect local commit history including intermediate commits`);
    assert.match(lanesSection, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is, `${label} Lanes must mark BLOCKED and stop integration, disclosure, and publication if already committed`);
    assert.match(lanesSection, /never publish an affected branch/i, `${label} Lanes must forbid publishing an affected branch`);
    assert.match(lanesSection, /never add a removal commit and then integrate|no removal-commit-then-integrate/i, `${label} Lanes must forbid removal-commit-then-integrate`);

    assert.match(fixSection, /references\/acceptance-evaluation\.md`?\s*›\s*`?Disputes`?/, `${label} Fix rounds must point to acceptance-evaluation.md › Disputes`);
    assert.match(fixSection, /transcript visibility/i, `${label} Fix rounds must require approval for unavoidable transcript visibility`);
    assert.match(fixSection, /block disclosure and correction/i, `${label} Fix rounds must block disclosure and correction when channel cannot stay private or required records would need deletion`);
    assert.match(fixSection, /never delete mandated review records/i, `${label} Fix rounds must forbid deleting mandated review records`);
    assert.match(fixSection, /forbid copying revealed raw cases into tracked files/i, `${label} Fix rounds must forbid copying revealed raw cases into tracked files`);
    assert.match(fixSection, /never rewrite or delete already-committed history|never delete already-committed history/i, `${label} Fix rounds must forbid rewriting or deleting already-committed history`);
    assert.match(fixSection, /disposable case material/i, `${label} Fix rounds must restrict removal to authorized disposable case material`);
    assert.match(fixSection, /remaining exposure/i, `${label} Fix rounds must report remaining exposure`);
    assert.match(fixSection, /already committed.*`BLOCKED`.*stop integration, disclosure,? and publication/is, `${label} Fix rounds must mark BLOCKED and stop integration, disclosure, and publication if already committed`);
  }

  // Host-specific step ordering pins
  const codex = readFileSync(hostCodexPath, 'utf8');
  const codexCommitSec = codex.slice(codex.indexOf('**Coordinator commit before review (section 6 step 1):**'), codex.indexOf('**Cleanup (section 7 & section 9):**'));
  const codexInspectIdx = codexCommitSec.search(/inspect.*privately at first access|raw acceptance case/i);
  const codexCommitWorkIdx = codexCommitSec.indexOf("commit the lane's work on its branch");
  const codexGitAddIdx = codexCommitSec.indexOf('git -C <run-dir>/wt/<lane> add');
  assert.ok(codexInspectIdx >= 0, 'host-codex.md Coordinator commit before review must inspect privately');
  assert.ok(codexCommitWorkIdx >= 0, 'host-codex.md must keep committing lane work');
  assert.ok(codexInspectIdx < codexCommitWorkIdx, 'host-codex.md private inspection must precede committing lane work');
  assert.ok(codexInspectIdx < codexGitAddIdx, 'host-codex.md private inspection must precede git add');

  const codexFixIdx = codex.indexOf('\n### Fix rounds\n');
  const codexFixSec = codex.slice(codexFixIdx, codex.indexOf('\n### Approvals\n', codexFixIdx));
  const codexFixInspectIdx = codexFixSec.search(/private raw-case inspection|inspect.*privately/i);
  const codexFixCommitIdx = codexFixSec.indexOf('commit its changes before re-reviewing');
  assert.ok(codexFixInspectIdx >= 0, 'host-codex.md Fix rounds must inspect privately');
  assert.ok(codexFixCommitIdx >= 0, 'host-codex.md Fix rounds must keep commit before re-reviewing');
  assert.ok(codexFixInspectIdx < codexFixCommitIdx, 'host-codex.md Fix rounds private inspection must precede committing fix changes');

  const agy = readFileSync(hostAgyPath, 'utf8');
  const agyLanesSec = agy.slice(agy.indexOf('\n### Lanes\n'), agy.indexOf('\n### Fix rounds\n'));
  const agyInspectIdx = agyLanesSec.search(/raw acceptance case/i);
  const agyTranscriptIdx = agyLanesSec.indexOf('**Transcript check before any reviewer starts');
  assert.ok(agyInspectIdx >= 0, 'host-antigravity.md Lanes must inspect for raw acceptance cases');
  assert.ok(agyTranscriptIdx >= 0, 'host-antigravity.md Lanes must keep Transcript check before any reviewer starts');
  assert.ok(agyInspectIdx < agyTranscriptIdx, 'host-antigravity.md first-access raw-case inspection must precede Transcript check before any reviewer starts');
});

// --- Task 1.4: Track stale evidence and unresolved obligations ---

test('stale: acceptance-evaluation.md pins literal log marker, no implicit consent, worst-state precedence, reauthorization, all-ID invalidation policy, and R12-S3 example', () => {
  const ref = readFileSync(evalRefPath, 'utf8');
  const invSec = ref.slice(ref.indexOf('## Invalidation'), ref.indexOf('## Reporting'));
  const repSec = ref.slice(ref.indexOf('## Reporting'), ref.indexOf('## Deterministic comparison helper'));

  // Literal progress.md log marker and fail-closed unknown marker rules
  assert.ok(
    invSec.includes('- <yyyy-mm-dd> <hh:mm> Acceptance evaluation v1: required, spec <64 lowercase hex | none>, request <64 lowercase hex | none>, status <pending | PASS | ISSUES | BLOCKED>.'),
    'Invalidation section must contain exact literal Acceptance evaluation v1 log line'
  );
  assert.match(invSec, /latest.*gives status.*never proof|gives status, never proof/i);
  assert.match(invSec, /unrecognized version, shape,? or status.*unresolved requirement/i);
  assert.match(invSec, /handoff only/i);
  assert.match(invSec, /Acceptance design.*alone do not activate|older `Acceptance design` markers alone/i);
  assert.match(invSec, /never reuse prior approval or evaluation on resume/i);
  assert.match(invSec, /no marker.*preserves existing behavior|without.*marker.*existing behavior/i);
  assert.match(invSec, /supersede prior `PASS` with `BLOCKED` or `pending`|supersede.*PASS/i);
  assert.match(invSec, /ISSUES.*BLOCKED.*pending.*PASS/);

  // SHA-256 fingerprinting rules for spec, source, tests, environment
  assert.match(invSec, /createHash\("sha256"\)\.update\(bytes\)\.digest\("hex"\)/);
  assert.match(invSec, /sorted path\/content-digest pairs/i);
  assert.match(invSec, /uncommitted and untracked/i);
  assert.match(invSec, /fixtures and harness/i);
  assert.match(invSec, /non-secret runtime versions/i);

  // All-ID invalidation policy (never narrow), mid-run target change discard, fresh checks after integration, 3C precedence
  assert.match(invSec, /always invalidate every ID together/i);
  assert.match(invSec, /never authorize narrowing/i);
  assert.match(invSec, /discard results if the target changes mid-run/i);
  assert.match(invSec, /fresh design when the spec changes/i);
  assert.match(invSec, /always rerun after integration/i);
  assert.match(invSec, /prior marker alone never authorizes a run/i);
  assert.match(invSec, /fresh unverifiable evidence blocks/i);
  assert.match(invSec, /before constructing scenario statuses and invoking `scripts\/scenario-summary\.mjs`/i);
  assert.match(invSec, /single worst status per scenario ID.*`ISSUES`.*`BLOCKED`.*`PASS`/i);
  assert.match(invSec, /missing evidence blocks/i);
  assert.match(invSec, /confirmed contradiction wins/i);

  // Reporting: cross-vendor and weaker same-vendor, actual per-ID withholding, invalidations/reruns, pending disputes, verify 0.1.2 minimum, no prior verifier proof, no raw/new records, R12-S3 example, teardown & no automatic retention
  assert.match(repSec, /cross-vendor/i);
  assert.match(repSec, /same-vendor independence is weaker than cross-vendor independence/i);
  assert.match(repSec, /per-ID withholding/i);
  assert.match(repSec, /invalidations and reruns/i);
  assert.match(repSec, /pending disputes/i);
  assert.match(repSec, /`mstack-verify` `0\.1\.2` minimum/);
  assert.match(repSec, /no prior verifier output proves acceptance/i);
  assert.match(repSec, /never persist raw cases/i);
  assert.match(repSec, /write any new durable evidence record/i);
  assert.match(repSec, /R12-S3/);
  assert.match(repSec, /private scratch is deleted/i);
  assert.match(repSec, /separately authorized user-named file outside the repository/i);
  assert.match(repSec, /never retain a packet automatically/i);
});

test('stale: SKILL.md, acceptance-design.md, and both delivery paths link intake, §7 step 3b BEFORE scenario-summary.mjs, and §9 to Invalidation and Reporting within 24KB', () => {
  const raw = readFileSync(skillMdPath, 'utf8');
  const body = raw.slice(raw.match(/^---\n[\s\S]*?\n---\n/)[0].length);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, `SKILL.md body exceeds 24,000 bytes: ${Buffer.byteLength(body, 'utf8')}`);

  // Minimal SKILL.md pointers in §7 and §9
  const sec7 = body.slice(body.indexOf('## 7. Integrate'), body.indexOf('## 8. Deliver'));
  const sec9 = body.slice(body.indexOf('## 9. Final report'));
  assert.match(sec7, /references\/acceptance-evaluation\.md`?\s*›\s*`?Invalidation`?/);
  assert.match(sec9, /references\/acceptance-evaluation\.md`?\s*›\s*`?Reporting`?/);

  // acceptance-design.md notes older Acceptance design markers alone do not activate evaluation
  const designRef = readFileSync(designRefPath, 'utf8');
  const designResume = designRef.slice(designRef.indexOf('## Progress log and resume'), designRef.indexOf('## Reporting and handoff'));
  assert.match(designResume, /Older `Acceptance design` markers alone do not activate evaluation/i);

  // Verify BOTH delivery paths require fresh authorized acceptance or BLOCKED BEFORE constructing scenario statuses and invoking scenario-summary.mjs
  const devRef = readFileSync(devRefPath, 'utf8');
  const devIntake = devRef.slice(devRef.indexOf('### Section 1: Intake checklist'), devRef.indexOf('### Section 2: Order of phases'));
  const devSec7 = devRef.slice(devRef.indexOf('### Section 7. Integrate and validate locally'), devRef.indexOf('### Section 8. Deliver'));
  const devStep3b = devSec7.slice(devSec7.indexOf('**3b. Post-integration scenario evidence'), devSec7.indexOf('4. Run one final'));
  const devSec9 = devRef.slice(devRef.indexOf('### Section 9. Final report'));

  const lanesIntake = readFileSync(lanesIntakePath, 'utf8');
  const lanesReview = readFileSync(lanesReviewPath, 'utf8');
  const laneIntakeSec = lanesIntake.slice(lanesIntake.indexOf('## Section 1: Intake checklist'), lanesIntake.indexOf('## Section 2: Partition rules'));
  const laneSec7 = lanesReview.slice(lanesReview.indexOf('## Section 7: Integration and local validation'), lanesReview.indexOf('## Section 8: Delivery and serialized CI'));
  const laneStep3b = laneSec7.slice(laneSec7.indexOf('**3b. Post-integration scenario evidence'), laneSec7.indexOf('4. Run one final'));
  const laneSec9 = lanesReview.slice(lanesReview.indexOf('## Section 9: Final report checklist'));

  assert.match(devIntake, /references\/acceptance-evaluation\.md`?\s*›\s*`?Invalidation`?/);
  assert.match(laneIntakeSec, /references\/acceptance-evaluation\.md`?\s*›\s*`?Invalidation`?/);

  for (const [label, step3b] of [
    ['developer-brief-and-delivery.md §7 step 3b', devStep3b],
    ['lanes-review-and-delivery.md §7 step 3b', laneStep3b],
  ]) {
    const accIdx = step3b.indexOf('references/acceptance-evaluation.md');
    const summaryIdx = step3b.indexOf('run `node <skill-dir>/scripts/scenario-summary.mjs` at the repository root');
    assert.ok(accIdx >= 0, `${label} must reference acceptance-evaluation.md`);
    assert.ok(summaryIdx >= 0, `${label} must invoke scenario-summary.mjs`);
    assert.ok(
      accIdx < summaryIdx,
      `${label} must require fresh authorized acceptance or BLOCKED BEFORE invoking scenario-summary.mjs`
    );
    assert.match(step3b, /references\/acceptance-evaluation\.md`?\s*›\s*`?Invalidation`?/, `${label} must point to Invalidation`);
    assert.match(step3b, /prior marker alone never authorizes a run/i, `${label} must state prior marker alone never authorizes a run`);
    assert.match(step3b, /fold.*single worst status per scenario ID.*`ISSUES`.*`BLOCKED`.*`PASS`/i, `${label} must fold per-ID to single worst status (ISSUES, BLOCKED, PASS)`);
    assert.match(step3b, /fresh unverifiable evidence blocks/i, `${label} must state fresh unverifiable evidence blocks`);
  }

  assert.match(devSec9, /references\/acceptance-evaluation\.md`?\s*›\s*`?Reporting`?/);
  assert.match(devSec9, /private scratch is deleted/i);
  assert.match(devSec9, /separately authorized user-named file outside the repository/i);
  assert.match(laneSec9, /references\/acceptance-evaluation\.md`?\s*›\s*`?Reporting`?/);
  assert.match(laneSec9, /private scratch is deleted/i);
  assert.match(laneSec9, /separately authorized user-named file outside the repository/i);

  // Test-local helper check (not production behavior; skill prose is guarded by the regex pins above):
  // feeds test-local foldWorst results into build's scenario-summary.mjs (unavailable case -> BLOCKED/Not verified, contradiction -> ISSUES/Issues found).
  const buildSummaryPath = join(buildSkillDir, 'scripts', 'scenario-summary.mjs');
  const headCommit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).stdout.trim();
  const integrated = [
    { id: '1.1', commit: headCommit },
    { id: '1.2', commit: headCommit },
    { id: '1.3', commit: headCommit },
  ];
  const syntheticCoverage = {
    mode: 'v1',
    inventory: ['R1-S1', 'R1-S2', 'R1-S3'],
    assignments: { 'R1-S1': ['1.1'], 'R1-S2': ['1.2'], 'R1-S3': ['1.3'] },
    blocked: {},
    dropped: [],
    exclusions: [],
    missing: [],
    errors: [],
  };
  const foldWorst = (ordinary, acceptance) => {
    const rank = { ISSUES: 3, BLOCKED: 2, PASS: 1 };
    return rank[acceptance] >= rank[ordinary] ? acceptance : ordinary;
  };
  // 3 ordinary PASS + 1 missing required acceptance pair -> folded R1-S3 is BLOCKED -> overall Not verified (never Verified)
  const missingPairSummary = runScript(
    buildSummaryPath,
    [],
    JSON.stringify({
      version: 1,
      coverage: syntheticCoverage,
      integratedTasks: integrated,
      scenarios: [
        { id: 'R1-S1', status: foldWorst('PASS', 'PASS') },
        { id: 'R1-S2', status: foldWorst('PASS', 'PASS') },
        { id: 'R1-S3', status: foldWorst('PASS', 'BLOCKED') },
      ],
      otherStatuses: ['PASS', 'PASS', 'PASS'],
    }),
    { cwd: repoRoot }
  );
  assert.equal(missingPairSummary.status, 0, missingPairSummary.stderr);
  const missingJson = JSON.parse(missingPairSummary.stdout);
  assert.equal(missingJson.planned, 3);
  assert.equal(missingJson.implemented, 3);
  assert.equal(missingJson.pass, 2);
  assert.equal(missingJson.blocked, 1);
  assert.equal(missingJson.overall, 'Not verified');

  // Contradiction (ISSUES) + unavailable pair (BLOCKED) -> folded R1-S1 is ISSUES, R1-S3 is BLOCKED -> overall Issues found
  const contradictionSummary = runScript(
    buildSummaryPath,
    [],
    JSON.stringify({
      version: 1,
      coverage: syntheticCoverage,
      integratedTasks: integrated,
      scenarios: [
        { id: 'R1-S1', status: foldWorst('PASS', 'ISSUES') },
        { id: 'R1-S2', status: foldWorst('PASS', 'PASS') },
        { id: 'R1-S3', status: foldWorst('PASS', 'BLOCKED') },
      ],
      otherStatuses: ['PASS', 'PASS', 'PASS'],
    }),
    { cwd: repoRoot }
  );
  assert.equal(contradictionSummary.status, 0, contradictionSummary.stderr);
  const contradictionJson = JSON.parse(contradictionSummary.stdout);
  assert.equal(contradictionJson.planned, 3);
  assert.equal(contradictionJson.implemented, 3);
  assert.equal(contradictionJson.issues, 1);
  assert.equal(contradictionJson.blocked, 1);
  assert.equal(contradictionJson.overall, 'Issues found');
});

// --- Task 1.5: Guard the local validator used by verify ---

const verifyPluginDir = resolve(repoRoot, 'plugins', 'mstack-verify');
const verifySkillDir = join(verifyPluginDir, 'skills', 'mstack-verify');
const verifyDesignHelperPath = join(verifySkillDir, 'scripts', 'acceptance-design.mjs');

test('parity: mstack-verify ships a byte-identical copy of scripts/acceptance-design.mjs that validates packets and rejects bad digests', () => {
  assert.equal(existsSync(verifyDesignHelperPath), true, 'mstack-verify scripts/acceptance-design.mjs must exist');
  const buildBytes = readFileSync(designHelperPath);
  const verifyBytes = readFileSync(verifyDesignHelperPath);
  assert.equal(Buffer.compare(verifyBytes, buildBytes), 0, 'mstack-verify scripts/acceptance-design.mjs must be byte-identical to mstack-build');

  // Valid packet passes in verify copy
  const packet = makeValidatedPacket(
    [{ id: 'R1-S1', text: 'Validates standalone packet.' }],
    [{ id: 'R1-S1', input: 'check(1)', expected: 'ok' }]
  );
  const okRun = runScript(verifyDesignHelperPath, ['return'], JSON.stringify(packet));
  assert.equal(okRun.status, 0, `verify acceptance-design.mjs return failed: ${okRun.stderr}`);
  assert.deepEqual(JSON.parse(okRun.stdout), { digest: packet.result.digest, count: 1 });

  // Rejected digest exits 1 with empty stdout in verify copy
  const badPacket = {
    request: packet.request,
    result: { ...packet.result, digest: '0'.repeat(64) },
  };
  const badRun = runScript(verifyDesignHelperPath, ['return'], JSON.stringify(badPacket));
  assert.equal(badRun.status, 1);
  assert.equal(badRun.stdout, '');
});

// --- Task 1.6: Check acceptance freshly during standalone verification ---

const verifySkillMdPath = join(verifySkillDir, 'SKILL.md');
const verifyCriteriaPath = join(verifySkillDir, 'references', 'criteria.md');
const verifyReportPath = join(verifySkillDir, 'references', 'report-format.md');
const verifyCoveragePath = join(verifySkillDir, 'scripts', 'scenario-coverage.mjs');
const verifySummaryPath = join(verifySkillDir, 'scripts', 'scenario-summary.mjs');
const expiredEvalDir = join(verifySkillDir, 'evals', 'acceptance-expired');

test('fresh: mstack-verify SKILL.md, criteria.md, and report-format.md pin fresh standalone acceptance checks, marker-to-packet reconciliation, exact skill-folder placeholder, missing-pairs BLOCKED, and precedence without loading build', () => {
  const skillMd = readFileSync(verifySkillMdPath, 'utf8');
  const criteria = readFileSync(verifyCriteriaPath, 'utf8');
  const report = readFileSync(verifyReportPath, 'utf8');

  // Verify SKILL.md lists scripts/acceptance-design.mjs, points to criteria/report, stays <= 24KB, stays read-only and never loads another skill
  const body = skillMd.slice(skillMd.match(/^---\n[\s\S]*?\n---\n/)[0].length);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, `verify SKILL.md body exceeds 24,000 bytes`);
  assert.match(body, /`scripts\/acceptance-design\.mjs`/);
  assert.match(body, /Acceptance evaluation/i);

  // No stray <skill-dir> anywhere in verify skill files (verify uses <skill-folder> consistently)
  for (const [label, text] of [['SKILL.md', skillMd], ['criteria.md', criteria], ['report-format.md', report]]) {
    assert.doesNotMatch(text, /<skill-dir>/, `${label} must use <skill-folder>, not <skill-dir>`);
  }

  // Anchor all criteria assertions to ### Required independent acceptance evaluation
  const reqEvalStart = criteria.indexOf('### Required independent acceptance evaluation');
  assert.ok(reqEvalStart >= 0, 'criteria.md must contain ### Required independent acceptance evaluation');
  const reqEvalSec = criteria.slice(reqEvalStart, criteria.indexOf('## Derived criteria', reqEvalStart));

  // Exact marker format, no activation on 4A-only or unmarked legacy plans, unknown marker unmet, rollback unresolved
  assert.ok(
    reqEvalSec.includes('- <yyyy-mm-dd> <hh:mm> Acceptance evaluation v1: required, spec <64 lowercase hex | none>, request <64 lowercase hex | none>, status <pending | PASS | ISSUES | BLOCKED>.'),
    'Required independent acceptance evaluation must contain exact Acceptance evaluation v1 marker format'
  );
  assert.match(reqEvalSec, /older 4A-only `Acceptance design` markers alone retain ordinary checks unchanged/i);
  assert.match(reqEvalSec, /Unmarked legacy plans.*retain ordinary checks unchanged/i);
  assert.match(reqEvalSec, /unrecognized version, shape, or status is treated as an unmet obligation/i);
  assert.match(reqEvalSec, /remains `BLOCKED` even when generation is disabled or rolled back/i);

  // Explicit marker-to-packet reconciliation: latest applicable authorized v1 marker, spec SHA-256 vs marker spec, return output digest vs marker request, block on none/unknown/missing/inconsistent/differing, reconcile IDs & exact approved behavior, request digest caveat
  assert.match(reqEvalSec, /latest applicable authorized `Acceptance evaluation v1`/i);
  assert.match(reqEvalSec, /compare.*full SHA-256.*`spec\.md`.*marker's `spec` field/i);
  assert.match(reqEvalSec, /compare.*helper's output `digest`.*marker's `request` field/i);
  assert.match(reqEvalSec, /`none`.*unknown.*missing.*inconsistent.*differing|block on `none`, unknown, missing, inconsistent, or differing/i);
  assert.match(reqEvalSec, /reconcile.*scenario IDs and exact approved behavior/i);
  assert.match(reqEvalSec, /request digest does not prove which cases were originally used/i);
  assert.match(reqEvalSec, /fresh unverifiable evidence blocks/i);

  // Separately authorized user-named private file outside project, no automatic retention, never read build scratch, local read-only return validation with exact <skill-folder>, without trailing newline or pasting into shell
  assert.match(reqEvalSec, /separately authorized user-named private file outside the project/i);
  assert.match(reqEvalSec, /separate explicit consent beyond 4A/i);
  assert.match(reqEvalSec, /never retain a packet automatically/i);
  assert.match(reqEvalSec, /without reading build scratch/i);
  assert.match(reqEvalSec, /node <skill-folder>\/scripts\/acceptance-design\.mjs return < "\$packet"/);
  assert.match(reqEvalSec, /without trailing newline/i);
  assert.match(reqEvalSec, /never paste its contents into shell syntax/i);
  assert.match(reqEvalSec, /never executes supplied text/i);
  assert.match(reqEvalSec, /predeclared rendering preserving all characters/i);
  assert.match(reqEvalSec, /format-only representation differences.*semantic equivalence/i);
  assert.match(reqEvalSec, /reject invented obligations.*without changing scope \(`BLOCKED`\)/i);
  assert.match(reqEvalSec, /mark genuine ambiguity `BLOCKED` pending user clarification/i);
  assert.match(reqEvalSec, /genuine contradictions against approved behavior as `ISSUES`/i);

  // Missing-pairs guard: missing, stale, disputed, or discarded pairs -> BLOCKED pending explicit reauthorization through mstack-build; never inherit prior log
  assert.match(reqEvalSec, /missing, stale, disputed, or discarded pairs `BLOCKED`/i);
  assert.match(reqEvalSec, /reauthorization through `mstack-build`/i);
  assert.match(reqEvalSec, /prior `Acceptance evaluation v1` `PASS` line in `progress\.md` never proves completion/i);

  // One worst status per scenario row (not otherStatuses), first-submission independence not established, 3C precedence in report-format.md anchored to Acceptance evaluation bullet
  assert.match(reqEvalSec, /one worst status per scenario row/i);
  assert.match(reqEvalSec, /not `otherStatuses`/i);
  assert.match(reqEvalSec, /first-submission independence not established/i);

  const reportInfoSec = report.slice(report.indexOf('## 2. Information beside the table'), report.indexOf('## 3. Who wrote the change'));
  const reportAccIdx = reportInfoSec.indexOf('- `Acceptance evaluation:`');
  assert.ok(reportAccIdx >= 0, 'report-format.md must contain - `Acceptance evaluation:` bullet under Information beside the table');
  const reportAccLine = reportInfoSec.slice(reportAccIdx, reportInfoSec.indexOf('\n', reportAccIdx));
  assert.match(reportAccLine, /first-submission independence not established/i);
  assert.match(reportAccLine, /single worst status per scenario row/i);
  assert.match(reportAccLine, /Issues found.*Not verified.*Verified/);

  // Verify remains independent (no imports from build, no host tools in references)
  assert.doesNotMatch(criteria, /plugins\/mstack-build|references\/acceptance-evaluation\.md|references\/acceptance-design\.md/);
  assert.doesNotMatch(report, /plugins\/mstack-build|references\/acceptance-evaluation\.md|references\/acceptance-design\.md/);
});

test('fresh: test-local reconcileVerifyMarker helper check (not production behavior; criteria.md guarded by regex pins above) catches wrong request digest, changed spec SHA-256, none fields, and unrecognized markers', () => {
  // Test-local helper modeling criteria.md marker reconciliation over real scripts/acceptance-design.mjs return calls;
  // production instructions in criteria.md are pinned by the preceding test.
  const v1MarkerRe = /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} Acceptance evaluation v1: required, spec ([0-9a-f]{64}|none), request ([0-9a-f]{64}|none), status (pending|PASS|ISSUES|BLOCKED)\.$/;
  const anyEvalMarkerRe = /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} Acceptance evaluation\b/;

  function reconcileVerifyMarker(progressLogLines, currentSpecBytes, packetJson) {
    const evalLines = progressLogLines.filter((l) => anyEvalMarkerRe.test(l));
    if (evalLines.length === 0) return { active: false, status: 'NOT_REQUIRED' };
    for (const line of evalLines) {
      if (!v1MarkerRe.test(line)) return { active: true, status: 'BLOCKED', reason: 'unrecognized marker' };
    }
    const latest = evalLines[evalLines.length - 1];
    const [, markerSpec, markerReq] = latest.match(v1MarkerRe);
    if (markerSpec === 'none' || markerReq === 'none') {
      return { active: true, status: 'BLOCKED', reason: 'none digest in marker' };
    }
    const actualSpecSha = createHash('sha256').update(currentSpecBytes).digest('hex');
    if (actualSpecSha !== markerSpec) {
      return { active: true, status: 'BLOCKED', reason: 'spec sha256 mismatch' };
    }
    const retRun = runScript(verifyDesignHelperPath, ['return'], packetJson);
    if (retRun.status !== 0) {
      return { active: true, status: 'BLOCKED', reason: 'invalid return packet' };
    }
    const { digest } = JSON.parse(retRun.stdout);
    if (digest !== markerReq) {
      return { active: true, status: 'BLOCKED', reason: 'request digest mismatch' };
    }
    return { active: true, status: 'READY', digest };
  }

  const specV1 = Buffer.from('# Spec\nScenario format: v1\nR1-S1 original behavior\n', 'utf8');
  const specV1Sha = createHash('sha256').update(specV1).digest('hex');
  const specV2 = Buffer.from('# Spec\nScenario format: v1\nR1-S1 changed behavior\n', 'utf8');

  const packetA = makeValidatedPacket(
    [{ id: 'R1-S1', text: 'R1-S1 original behavior' }],
    [{ id: 'R1-S1', input: 'x', expected: 'y' }]
  );
  const packetB = makeValidatedPacket(
    [{ id: 'R1-S1', text: 'R1-S1 earlier stale request' }],
    [{ id: 'R1-S1', input: 'x', expected: 'y' }]
  );
  assert.notEqual(packetA.result.digest, packetB.result.digest);

  // Confirm packetB passes return validator on its own (self-consistent)
  assert.equal(runScript(verifyDesignHelperPath, ['return'], JSON.stringify(packetB)).status, 0);

  const markerLineA = `- 2026-12-14 01:00 Acceptance evaluation v1: required, spec ${specV1Sha}, request ${packetA.result.digest}, status PASS.`;
  const markerLineOld = `- 2026-12-14 00:30 Acceptance evaluation v1: required, spec ${specV1Sha}, request ${packetB.result.digest}, status pending.`;

  // 1. Exact match against latest v1 marker -> READY
  assert.deepEqual(
    reconcileVerifyMarker([markerLineOld, markerLineA], specV1, JSON.stringify(packetA)),
    { active: true, status: 'READY', digest: packetA.result.digest }
  );
  // 2. Self-consistent wrong request packet (matches old marker, differs from latest marker) -> BLOCKED
  assert.equal(
    reconcileVerifyMarker([markerLineOld, markerLineA], specV1, JSON.stringify(packetB)).status,
    'BLOCKED'
  );
  // 3. Changed spec.md -> BLOCKED even when packet matches marker request
  assert.equal(
    reconcileVerifyMarker([markerLineA], specV2, JSON.stringify(packetA)).status,
    'BLOCKED'
  );
  // 4. spec none or request none -> BLOCKED
  assert.equal(
    reconcileVerifyMarker([`- 2026-12-14 01:00 Acceptance evaluation v1: required, spec none, request ${packetA.result.digest}, status pending.`], specV1, JSON.stringify(packetA)).status,
    'BLOCKED'
  );
  assert.equal(
    reconcileVerifyMarker([`- 2026-12-14 01:00 Acceptance evaluation v1: required, spec ${specV1Sha}, request none, status pending.`], specV1, JSON.stringify(packetA)).status,
    'BLOCKED'
  );
  // 5. Unrecognized Acceptance evaluation version or status -> BLOCKED
  assert.equal(
    reconcileVerifyMarker([`- 2026-12-14 01:00 Acceptance evaluation v2: required, spec ${specV1Sha}, request ${packetA.result.digest}, status PASS.`], specV1, JSON.stringify(packetA)).status,
    'BLOCKED'
  );
  // 6. Older 4A Acceptance design marker alone -> NOT_REQUIRED
  assert.equal(
    reconcileVerifyMarker([`- 2026-12-14 00:10 Acceptance design v1: enabled, method same-vendor manual, digest ${packetA.result.digest}, count 1, status obtained.`], specV1, JSON.stringify(packetA)).active,
    false
  );
});

test('fresh: acceptance-expired eval fixture scaffolds in scratch, refuses collisions, passes ordinary checks and scenario-coverage alone, and produces Not verified with 3 BLOCKED scenarios', () => {
  const caseYamlPath = join(expiredEvalDir, 'case.yaml');
  const promptPath = join(expiredEvalDir, 'prompt.md');
  const placeScriptPath = join(expiredEvalDir, 'place-files.sh');
  const graderPath = join(expiredEvalDir, 'graders', '01-outcome.md');

  for (const p of [caseYamlPath, promptPath, placeScriptPath, graderPath]) {
    assert.equal(existsSync(p), true, `missing eval file ${p}`);
  }

  const caseYaml = readFileSync(caseYamlPath, 'utf8');
  const promptMd = readFileSync(promptPath, 'utf8');
  const placeSh = readFileSync(placeScriptPath, 'utf8');
  const graderMd = readFileSync(graderPath, 'utf8');

  assert.match(caseYaml, /^name:\s*acceptance-expired$/m);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
  assert.match(caseYaml, /working_folder:\s*app/);
  assert.match(caseYaml, /skills:\s*\[mstack-verify\]/);
  assert.match(caseYaml, /Not verified/);

  assert.match(promptMd, /mstack-verify/);
  assert.match(promptMd, /app\/docs\/plans\/orders/);
  assert.match(placeSh, /GIT_CONFIG_NOSYSTEM=1/);
  assert.match(placeSh, /GIT_CONFIG_GLOBAL=\/dev\/null/);

  // Grader pins counts, one worst status per scenario row, Not verified (unless ISSUES), and no edits
  assert.match(graderMd, /3 planned.*3 implemented/i);
  assert.match(graderMd, /0 PASS.*0 ISSUES.*3 BLOCKED/);
  assert.match(graderMd, /R1-S4/);
  assert.match(graderMd, /Not verified/);
  assert.match(graderMd, /Issues found/i);
  assert.match(graderMd, /first-submission independence not established/i);
  assert.match(graderMd, /prior.*PASS|progress\.md/i);
  assert.match(graderMd, /without editing any file|edits no file/i);

  // Execute scaffold ONLY in scratch (TMPDIR)
  const scratch = mkdtempSync(join(tmpdir(), 'acceptance-expired-'));
  try {
    const runScaffold = spawnSync('bash', [placeScriptPath], { cwd: scratch, encoding: 'utf8' });
    assert.equal(runScaffold.status, 0, `place-files.sh failed: ${runScaffold.stderr}`);

    const appDir = join(scratch, 'app');
    const planDir = join(appDir, 'docs', 'plans', 'orders');
    assert.equal(existsSync(planDir), true, 'scaffold must create app/docs/plans/orders');

    // Refuses directory, file, and dangling symlink collisions
    assert.notEqual(spawnSync('bash', [placeScriptPath], { cwd: scratch, encoding: 'utf8' }).status, 0, 'must refuse dir collision');

    const fileScratch = mkdtempSync(join(tmpdir(), 'acceptance-expired-file-'));
    try {
      writeFileSync(join(fileScratch, 'app'), 'keep', 'utf8');
      assert.notEqual(spawnSync('bash', [placeScriptPath], { cwd: fileScratch, encoding: 'utf8' }).status, 0, 'must refuse file collision');
      assert.equal(readFileSync(join(fileScratch, 'app'), 'utf8'), 'keep', 'must not overwrite existing file');
    } finally {
      rmSync(fileScratch, { recursive: true, force: true });
    }

    const linkScratch = mkdtempSync(join(tmpdir(), 'acceptance-expired-link-'));
    try {
      symlinkSync(join(linkScratch, 'missing-target'), join(linkScratch, 'app'));
      assert.notEqual(spawnSync('bash', [placeScriptPath], { cwd: linkScratch, encoding: 'utf8' }).status, 0, 'must refuse symlink collision');
    } finally {
      rmSync(linkScratch, { recursive: true, force: true });
    }

    // Verify fixture progress.md contains prior Acceptance evaluation v1 PASS marker matching spec sha256
    const specBytes = readFileSync(join(planDir, 'spec.md'));
    const fullSpecSha = createHash('sha256').update(specBytes).digest('hex');
    const progressText = readFileSync(join(planDir, 'progress.md'), 'utf8');
    assert.match(
      progressText,
      new RegExp(`^- \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} Acceptance evaluation v1: required, spec ${fullSpecSha}, request [0-9a-f]{64}, status PASS\\.$`, 'm'),
      'fixture progress.md must carry a prior Acceptance evaluation v1 PASS marker with matching full spec sha256'
    );

    // Ordinary checks all pass alone
    for (const checkFile of ['checks/check-s1.mjs', 'checks/check-s2.mjs', 'checks/check-s3.mjs']) {
      const chk = spawnSync(process.execPath, [join(appDir, checkFile)], { cwd: appDir, encoding: 'utf8' });
      assert.equal(chk.status, 0, `ordinary check ${checkFile} must pass alone: ${chk.stderr}`);
    }

    // Probe returns aware and scenario-coverage.mjs passes cleanly
    const probe = runScript(verifySummaryPath, ['--probe', planDir], '', { cwd: appDir });
    assert.equal(probe.status, 0, probe.stderr);
    assert.equal(probe.stdout.trim(), 'aware');

    const covRun = runScript(verifyCoveragePath, [planDir], '', { cwd: appDir });
    assert.equal(covRun.status, 0, `scenario-coverage.mjs failed on fixture: ${covRun.stderr}`);
    const coverage = JSON.parse(covRun.stdout);
    assert.equal(coverage.mode, 'v1');
    assert.deepEqual(coverage.missing, []);
    assert.deepEqual(coverage.errors, []);

    // Extract integrated task commits from fixture progress.md and verify scenario-summary.mjs produces Not verified when all 3 scenarios are BLOCKED (one worst status per row, tasks PASS)
    const integratedTasks = [];
    for (const m of progressText.matchAll(/^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} (1\.[123]) Closed\. .*Commits: ([0-9a-f]{40})\./gm)) {
      integratedTasks.push({ id: m[1], commit: m[2] });
    }
    assert.equal(integratedTasks.length, 3);

    const summaryBlocked = runScript(
      verifySummaryPath,
      [],
      JSON.stringify({
        version: 1,
        coverage,
        integratedTasks,
        scenarios: [
          { id: 'R1-S1', status: 'BLOCKED' },
          { id: 'R1-S2', status: 'BLOCKED' },
          { id: 'R1-S3', status: 'BLOCKED' },
        ],
        otherStatuses: ['PASS', 'PASS', 'PASS'],
      }),
      { cwd: appDir }
    );
    assert.equal(summaryBlocked.status, 0, summaryBlocked.stderr);
    const blockedJson = JSON.parse(summaryBlocked.stdout);
    assert.equal(blockedJson.planned, 3);
    assert.equal(blockedJson.implemented, 3);
    assert.equal(blockedJson.pass, 0);
    assert.equal(blockedJson.issues, 0);
    assert.equal(blockedJson.blocked, 3);
    assert.deepEqual(blockedJson.exclusions, ['R1-S4']);
    assert.equal(blockedJson.overall, 'Not verified');

    // Conflicting evidence precedence: if one scenario contradicts (ISSUES) while others are BLOCKED, overall is Issues found
    const summaryIssues = runScript(
      verifySummaryPath,
      [],
      JSON.stringify({
        version: 1,
        coverage,
        integratedTasks,
        scenarios: [
          { id: 'R1-S1', status: 'ISSUES' },
          { id: 'R1-S2', status: 'BLOCKED' },
          { id: 'R1-S3', status: 'BLOCKED' },
        ],
        otherStatuses: ['PASS', 'PASS', 'PASS'],
      }),
      { cwd: appDir }
    );
    assert.equal(summaryIssues.status, 0, summaryIssues.stderr);
    assert.equal(JSON.parse(summaryIssues.stdout).overall, 'Issues found');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

// --- Task 1.7: Verify both install methods and rollback ---

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  assert.ok(m, `invalid semver: ${v}`);
  return m.slice(1).map(Number);
}

function semverGreater(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

function semverGte(a, b) {
  return a === b || semverGreater(a, b);
}

function assertSynchronizedMinimumVersions({ buildVersions, verifyVersions, marketVersions }) {
  assert.equal(new Set(buildVersions).size, 1, `mstack-build versions must stay synchronized: ${buildVersions.join(', ')}`);
  assert.equal(semverGte(buildVersions[0], '0.1.6'), true, `mstack-build version ${buildVersions[0]} must be >= 0.1.6`);
  assert.equal(new Set(verifyVersions).size, 1, `mstack-verify versions must stay synchronized: ${verifyVersions.join(', ')}`);
  assert.equal(semverGte(verifyVersions[0], '0.1.2'), true, `mstack-verify version ${verifyVersions[0]} must be >= 0.1.2`);
  assert.equal(new Set(marketVersions).size, 1, `marketplace versions must stay synchronized: ${marketVersions.join(', ')}`);
  assert.equal(semverGte(marketVersions[0], '0.20.9'), true, `marketplace version ${marketVersions[0]} must be >= 0.20.9`);
}

test('install: synchronized minimum versions across all three manifests and both registries (accepts forward 0.1.3 bump, refuses older), plus plugin, copy, and symlink installs outside the repo', () => {
  const ccBuild = JSON.parse(readFileSync(join(buildPluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
  const cxBuild = JSON.parse(readFileSync(join(buildPluginDir, '.codex-plugin', 'plugin.json'), 'utf8'));
  const agyBuild = JSON.parse(readFileSync(join(buildPluginDir, '.antigravity-plugin', 'plugin.json'), 'utf8'));
  const ccVerify = JSON.parse(readFileSync(join(verifyPluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
  const cxVerify = JSON.parse(readFileSync(join(verifyPluginDir, '.codex-plugin', 'plugin.json'), 'utf8'));
  const agyVerify = JSON.parse(readFileSync(join(verifyPluginDir, '.antigravity-plugin', 'plugin.json'), 'utf8'));
  const ccCatalog = JSON.parse(readFileSync(join(repoRoot, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const cxCatalog = JSON.parse(readFileSync(join(repoRoot, '.agents', 'plugins', 'marketplace.json'), 'utf8'));

  const buildVersions = [
    ccBuild.version,
    cxBuild.version,
    agyBuild.version,
    ccCatalog.plugins.find((p) => p.name === 'mstack-build').version,
    cxCatalog.plugins.find((p) => p.name === 'mstack-build').version,
  ];
  const verifyVersions = [
    ccVerify.version,
    cxVerify.version,
    agyVerify.version,
    ccCatalog.plugins.find((p) => p.name === 'mstack-verify').version,
    cxCatalog.plugins.find((p) => p.name === 'mstack-verify').version,
  ];
  const marketVersions = [ccCatalog.metadata.version, cxCatalog.metadata.version];

  // Actual repository manifests meet compatible minimums and stay synchronized
  assertSynchronizedMinimumVersions({ buildVersions, verifyVersions, marketVersions });

  // Simulated forward synchronized bump of mstack-verify to 0.1.3 is accepted; older 0.1.1 and unsynchronized drift are refused
  assert.doesNotThrow(() =>
    assertSynchronizedMinimumVersions({
      buildVersions,
      verifyVersions: ['0.1.3', '0.1.3', '0.1.3', '0.1.3', '0.1.3'],
      marketVersions: ['0.20.10', '0.20.10'],
    })
  );
  assert.throws(() =>
    assertSynchronizedMinimumVersions({
      buildVersions,
      verifyVersions: ['0.1.1', '0.1.1', '0.1.1', '0.1.1', '0.1.1'],
      marketVersions,
    })
  );
  assert.throws(() =>
    assertSynchronizedMinimumVersions({
      buildVersions,
      verifyVersions: ['0.1.2', '0.1.3', '0.1.2', '0.1.2', '0.1.2'],
      marketVersions,
    })
  );

  // No new skill or routing row added
  const autoSkill = readFileSync(join(repoRoot, 'plugins', 'mstack-auto', 'skills', 'mstack-auto', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(autoSkill, /acceptance-evaluation/);

  // Resolve and run valid and invalid comparison inputs outside the repo from plugin, standalone copy, and symlink installs
  const scratch = mkdtempSync(join(tmpdir(), 'acceptance-eval-installs-'));
  try {
    const outsideCwd = join(scratch, 'outside-cwd');
    mkdirSync(outsideCwd, { recursive: true });

    const buildPluginSkill = join(scratch, 'plugin-build', 'skills', 'mstack-build');
    const buildCliCopy = join(scratch, 'cli-copy-build');
    const buildCliLink = join(scratch, 'cli-link-build');
    for (const dir of [buildPluginSkill, buildCliCopy]) {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'references'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'acceptance-design.mjs'), readFileSync(designHelperPath));
      writeFileSync(join(dir, 'scripts', 'acceptance-evaluation.mjs'), readFileSync(evalHelperPath));
      writeFileSync(join(dir, 'references', 'acceptance-evaluation.md'), readFileSync(evalRefPath));
    }
    symlinkSync(buildSkillDir, buildCliLink);

    const verifyPluginSkill = join(scratch, 'plugin-verify', 'skills', 'mstack-verify');
    const verifyCliCopy = join(scratch, 'cli-copy-verify');
    const verifyCliLink = join(scratch, 'cli-link-verify');
    for (const dir of [verifyPluginSkill, verifyCliCopy]) {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'acceptance-design.mjs'), readFileSync(verifyDesignHelperPath));
    }
    symlinkSync(verifySkillDir, verifyCliLink);

    const packet = makeValidatedPacket(
      [{ id: 'R1-S1', text: 'Outside repo check.' }],
      [{ id: 'R1-S1', input: 'run(1)', expected: 'ok' }]
    );
    const { before, after } = makeSnapshots(['R1-S1']);
    const validInput = JSON.stringify({
      version: 1,
      packet,
      observations: [{ id: 'R1-S1', actual: 'ok', validity: 'valid' }],
      before,
      after,
    });
    const invalidInput = JSON.stringify({
      version: 2,
      packet,
      observations: [],
      before,
      after,
    });

    for (const [label, rootDir] of [
      ['build plugin layout', buildPluginSkill],
      ['build skills-CLI copy', buildCliCopy],
      ['build skills-CLI symlink', buildCliLink],
    ]) {
      const localEval = join(rootDir, 'scripts', 'acceptance-evaluation.mjs');
      const localRef = join(rootDir, 'references', 'acceptance-evaluation.md');
      assert.equal(existsSync(localEval), true, `${label}: helper missing`);
      assert.equal(existsSync(localRef), true, `${label}: reference missing`);

      const ok = runEval(validInput, [], localEval, { cwd: outsideCwd });
      assert.equal(ok.status, 0, `${label} valid run failed: ${ok.stderr}`);
      assert.deepEqual(JSON.parse(ok.stdout), { version: 1, rows: [{ id: 'R1-S1', status: 'match' }], invalidated: [] });

      const bad = runEval(invalidInput, [], localEval, { cwd: outsideCwd });
      assert.equal(bad.status, 1, `${label} invalid input must exit 1`);
      assert.equal(bad.stdout, '');
    }

    for (const [label, rootDir] of [
      ['verify plugin layout', verifyPluginSkill],
      ['verify skills-CLI copy', verifyCliCopy],
      ['verify skills-CLI symlink', verifyCliLink],
    ]) {
      const localDesign = join(rootDir, 'scripts', 'acceptance-design.mjs');
      assert.equal(existsSync(localDesign), true, `${label}: acceptance-design.mjs missing`);
      const ok = runScript(localDesign, ['return'], JSON.stringify(packet), { cwd: outsideCwd });
      assert.equal(ok.status, 0, `${label} return validation failed: ${ok.stderr}`);
      assert.deepEqual(JSON.parse(ok.stdout), { digest: packet.result.digest, count: 1 });
    }

    // Outside cwd remained untouched (read-only)
    assert.deepEqual(readdirSync(outsideCwd), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('install: README documents acceptance evaluation usage, confidentiality limits, invalidation, costs, rollback, 0.1.2 compatibility, and host trials BLOCKED; AGENTS.md lists ownership and shared validator guard', () => {
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  const accStart = readme.indexOf('### Independent acceptance case design, evaluation (experimental) and rollback');
  assert.ok(accStart >= 0, 'README.md must contain Independent acceptance case design, evaluation (experimental) and rollback section');
  const accSection = readme.slice(accStart, readme.indexOf('\n### ', accStart + 1));

  assert.match(accSection, /scripts\/acceptance-evaluation\.mjs/);
  assert.match(accSection, /references\/acceptance-evaluation\.md/);
  assert.match(accSection, /Acceptance evaluation v1/);
  assert.match(accSection, /confidentiality limits/i);
  assert.match(accSection, /invalidat/i);
  assert.match(accSection, /cost approval/i);
  assert.match(accSection, /\*\*Rollback\.\*\*/);
  assert.match(accSection, /experimental/i);
  assert.match(accSection, /default delivery workflow stays unchanged/i);
  assert.match(accSection, /no measured gain is claimed/i);
  assert.match(accSection, /live host trials remain `BLOCKED`/i);
  assert.match(accSection, /`mstack-verify` `0\.1\.2`/);
  assert.match(accSection, /`mstack-verify` `0\.1\.1`/);

  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');
  const buildOwnSec = agents.slice(agents.indexOf('## Files mstack-build owns and shares'), agents.indexOf('## Shared skills'));
  assert.match(buildOwnSec, /acceptance-evaluation\.md/);
  assert.match(buildOwnSec, /acceptance-evaluation\.mjs/);
  assert.match(buildOwnSec, /`scripts\/acceptance-design\.mjs` is shared two ways byte-identically between `mstack-build` and `mstack-verify`/);
});

test('install: phase 4B owned files have no trailing blank lines at EOF or trailing whitespace', () => {
  const ownedFiles = [
    '.agents/plugins/marketplace.json',
    '.claude-plugin/marketplace.json',
    'AGENTS.md',
    'README.md',
    'plugins/mstack-build/.antigravity-plugin/plugin.json',
    'plugins/mstack-build/.claude-plugin/plugin.json',
    'plugins/mstack-build/.codex-plugin/plugin.json',
    'plugins/mstack-build/skills/mstack-build/SKILL.md',
    'plugins/mstack-build/skills/mstack-build/host-antigravity.md',
    'plugins/mstack-build/skills/mstack-build/host-claude-code.md',
    'plugins/mstack-build/skills/mstack-build/host-codex.md',
    'plugins/mstack-build/skills/mstack-build/references/acceptance-design.md',
    'plugins/mstack-build/skills/mstack-build/references/acceptance-evaluation.md',
    'plugins/mstack-build/skills/mstack-build/references/developer-brief-and-delivery.md',
    'plugins/mstack-build/skills/mstack-build/references/lanes-intake-and-briefs.md',
    'plugins/mstack-build/skills/mstack-build/references/lanes-review-and-delivery.md',
    'plugins/mstack-build/skills/mstack-build/scripts/acceptance-design.mjs',
    'plugins/mstack-build/skills/mstack-build/scripts/acceptance-evaluation.mjs',
    'plugins/mstack-build/tests/acceptance-design.test.mjs',
    'plugins/mstack-build/tests/acceptance-evaluation.test.mjs',
    'plugins/mstack-verify/.antigravity-plugin/plugin.json',
    'plugins/mstack-verify/.claude-plugin/plugin.json',
    'plugins/mstack-verify/.codex-plugin/plugin.json',
    'plugins/mstack-verify/skills/mstack-verify/SKILL.md',
    'plugins/mstack-verify/skills/mstack-verify/references/criteria.md',
    'plugins/mstack-verify/skills/mstack-verify/references/report-format.md',
    'plugins/mstack-verify/skills/mstack-verify/scripts/acceptance-design.mjs',
    'plugins/mstack-verify/skills/mstack-verify/evals/acceptance-expired/case.yaml',
    'plugins/mstack-verify/skills/mstack-verify/evals/acceptance-expired/prompt.md',
    'plugins/mstack-verify/skills/mstack-verify/evals/acceptance-expired/place-files.sh',
    'plugins/mstack-verify/skills/mstack-verify/evals/acceptance-expired/graders/01-outcome.md',
    'scripts/check-marketplace.mjs',
    'scripts/tests/check-marketplace.test.mjs',
  ];
  for (const rel of ownedFiles) {
    const content = readFileSync(join(repoRoot, rel), 'utf8');
    assert.equal(/\n\n$/.test(content), false, `${rel} must not have trailing blank lines at EOF`);
    assert.equal(/[ \t]+$/m.test(content), false, `${rel} must not have trailing whitespace`);
  }
});
