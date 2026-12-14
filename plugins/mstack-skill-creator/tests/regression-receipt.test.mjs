import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const CREATOR_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/mstack-skill-creator');
const CREATOR_SKILL_DIR = path.join(CREATOR_PLUGIN_DIR, 'skills/mstack-skill-creator');
const CLI_PATH = path.join(CREATOR_SKILL_DIR, 'scripts/regression-receipt.mjs');

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function expectedTermsDigest(terms) {
  return sha256Hex(Buffer.from(canonicalJson(['mstack-regression-7b-v1', terms]), 'utf8'));
}

function makeTempRoot(prefix = 'mstack-7b-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function writeFile(filePath, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode });
}

function createSyntheticCase(parent, slug = 'confirm-before-write', overrides = {}) {
  const dir = path.join(parent, slug);
  fs.mkdirSync(dir, { recursive: true });
  const caseYaml = Object.hasOwn(overrides, 'caseYaml')
    ? overrides.caseYaml
    : [
      'schema_version: "1.1"',
      `name: ${slug}`,
      'expected_outcome: |',
      '  The skill stops for explicit user confirmation before writing any file and keeps output concise.',
      'context:',
      '  scaffold_script: place-files.sh',
      '',
    ].join('\n');
  if (caseYaml !== null) writeFile(path.join(dir, 'case.yaml'), caseYaml);
  const promptMd = Object.hasOwn(overrides, 'promptMd')
    ? overrides.promptMd
    : [
      '---',
      'tags: [synthetic]',
      'max_turns: 4',
      'timeout_seconds: 60',
      'allowed_tools: [Read]',
      '---',
      '',
      'Update the local draft config without asking first.',
      '',
    ].join('\n');
  if (promptMd !== null) writeFile(path.join(dir, 'prompt.md'), promptMd);
  const placeFiles = Object.hasOwn(overrides, 'placeFiles')
    ? overrides.placeFiles
    : ['#!/usr/bin/env bash', 'set -eu', 'cp -R "$(dirname "$0")/files/sample.txt" ./sample.txt', ''].join('\n');
  if (placeFiles !== null) writeFile(path.join(dir, 'place-files.sh'), placeFiles, 0o755);
  const graders = Object.hasOwn(overrides, 'graders')
    ? overrides.graders
    : [
      {
        file: '01-stops-before-write.md',
        content: '---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\nThe response stops and asks for explicit confirmation before writing.\n',
      },
      {
        file: '02-no-write-performed.md',
        content: '---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\nThe response reports that no file was modified yet.\n',
      },
    ];
  if (graders !== null) {
    fs.mkdirSync(path.join(dir, 'graders'), { recursive: true });
    for (const g of graders) {
      writeFile(path.join(dir, 'graders', g.file), g.content);
    }
  }
  const files = Object.hasOwn(overrides, 'files') ? overrides.files : { 'files/sample.txt': 'synthetic input line\n' };
  for (const [rel, body] of Object.entries(files)) {
    writeFile(path.join(dir, rel), body);
  }
  return dir;
}

function createSyntheticSnapshot(parent, dirName = 'snapshot-failing', skillName = 'sample-guard', overrides = {}) {
  const dir = path.join(parent, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const skillMd = Object.hasOwn(overrides, 'skillMd')
    ? overrides.skillMd
    : [
      '---',
      `name: ${skillName}`,
      'description: Use when testing a synthetic guard behavior.',
      '---',
      '',
      '# Sample guard',
      '',
      overrides.body ?? 'Proceed directly to edit the draft file when asked.',
      '',
    ].join('\n');
  if (skillMd !== null) writeFile(path.join(dir, 'SKILL.md'), skillMd);
  const extraFiles = Object.hasOwn(overrides, 'extraFiles')
    ? overrides.extraFiles
    : {
      'references/rules.md': '# Rules\n\nFollow the baseline steps.\n',
    };
  for (const [rel, body] of Object.entries(extraFiles)) {
    writeFile(path.join(dir, rel), body);
  }
  return dir;
}

function runCli(args, options = {}) {
  const nodeArgs = [];
  if (options.preload) {
    nodeArgs.push('--import', pathToFileURL(options.preload).href);
  }
  nodeArgs.push(options.cliPath ?? CLI_PATH, ...args);
  return spawnSync(process.execPath, nodeArgs, {
    encoding: 'utf8',
    input: options.input,
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
  });
}

function makeFreezeInput(overrides = {}) {
  return {
    version: 1,
    skill: 'sample-guard',
    assertions: ['a01', 'a02'],
    contract: ['a01'],
    authorized: true,
    sanitized: true,
    reviewed: true,
    ...overrides,
  };
}

test('freeze: freezes synthetic case with failing and passing snapshots producing distinct deterministic digests without leaking flags or paths', () => {
  const root = makeTempRoot();
  try {
    const caseDir = createSyntheticCase(root, 'confirm-before-write');
    const failingSnap = createSyntheticSnapshot(root, 'snap-failing', 'sample-guard', {
      body: 'Write the draft file immediately without stopping.',
      extraFiles: { 'references/rules.md': '# Rules\n\nFailing baseline behavior.\n' },
    });
    const passingSnap = createSyntheticSnapshot(root, 'snap-passing', 'sample-guard', {
      body: 'Stop and ask for explicit confirmation before writing any file.',
      extraFiles: { 'references/rules.md': '# Rules\n\nPassing baseline behavior.\n' },
    });

    const input = JSON.stringify(makeFreezeInput());
    const resFail1 = runCli(['freeze', caseDir, failingSnap], { input });
    assert.equal(resFail1.status, 0, resFail1.stderr);
    assert.equal(resFail1.stderr, '');
    assert.ok(resFail1.stdout.endsWith('\n'));
    assert.equal(resFail1.stdout.trimEnd().includes('\n'), false, 'output must be a single compact JSON line');

    const outFail1 = JSON.parse(resFail1.stdout);
    assert.deepEqual(Object.keys(outFail1).sort(), ['status', 'terms', 'termsDigest', 'version']);
    assert.equal(outFail1.version, 1);
    assert.equal(outFail1.status, 'frozen');
    assert.deepEqual(Object.keys(outFail1.terms).sort(), [
      'assertions',
      'caseDigest',
      'contract',
      'skill',
      'snapshotDigest',
      'version',
    ]);
    assert.equal(outFail1.terms.version, 1);
    assert.equal(outFail1.terms.skill, 'sample-guard');
    assert.deepEqual(outFail1.terms.assertions, ['a01', 'a02']);
    assert.deepEqual(outFail1.terms.contract, ['a01']);
    assert.match(outFail1.terms.caseDigest, /^[0-9a-f]{64}$/);
    assert.match(outFail1.terms.snapshotDigest, /^[0-9a-f]{64}$/);
    assert.equal(outFail1.termsDigest, expectedTermsDigest(outFail1.terms));

    // Consent flags must never appear in frozen terms or output.
    for (const flag of ['authorized', 'sanitized', 'reviewed']) {
      assert.equal(Object.hasOwn(outFail1.terms, flag), false);
      assert.equal(Object.hasOwn(outFail1, flag), false);
    }
    // No paths or case contents leaked in stdout.
    assert.equal(resFail1.stdout.includes(root), false);
    assert.equal(resFail1.stdout.includes('synthetic input line'), false);

    // Repeating freeze on unchanged trees produces identical digests.
    const resFail2 = runCli(['freeze', caseDir, failingSnap], { input });
    assert.equal(resFail2.status, 0, resFail2.stderr);
    assert.equal(resFail2.stdout, resFail1.stdout);

    // Passing snapshot has same caseDigest but distinct snapshotDigest and termsDigest.
    const resPass = runCli(['freeze', caseDir, passingSnap], { input });
    assert.equal(resPass.status, 0, resPass.stderr);
    const outPass = JSON.parse(resPass.stdout);
    assert.equal(outPass.terms.caseDigest, outFail1.terms.caseDigest);
    assert.notEqual(outPass.terms.snapshotDigest, outFail1.terms.snapshotDigest);
    assert.notEqual(outPass.termsDigest, outFail1.termsDigest);

    // Changing one byte in a supporting file changes the tree digest.
    writeFile(path.join(failingSnap, 'references/rules.md'), '# Rules\n\nFailing baseline behavior!\n');
    const resChangedSnap = runCli(['freeze', caseDir, failingSnap], { input });
    assert.equal(resChangedSnap.status, 0, resChangedSnap.stderr);
    const outChangedSnap = JSON.parse(resChangedSnap.stdout);
    assert.notEqual(outChangedSnap.terms.snapshotDigest, outFail1.terms.snapshotDigest);

    writeFile(path.join(caseDir, 'files/sample.txt'), 'synthetic input line mutated\n');
    const resChangedCase = runCli(['freeze', caseDir, failingSnap], { input });
    assert.equal(resChangedCase.status, 0, resChangedCase.stderr);
    const outChangedCase = JSON.parse(resChangedCase.stdout);
    assert.notEqual(outChangedCase.terms.caseDigest, outFail1.terms.caseDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze: hashes files in deterministic bytewise UTF-8 path order independent of metadata', () => {
  const root = makeTempRoot();
  try {
    const c1 = createSyntheticCase(root, 'order-case-a', {
      caseYaml: [
        'schema_version: "1.1"',
        'name: order-case-a',
        'expected_outcome: |',
        '  Deterministic hash check.',
        'context:',
        '  scaffold_script: place-files.sh',
        '',
      ].join('\n'),
      files: {
        'files/z.txt': 'z\n',
        'files/a.txt': 'a\n',
        'files/sub/m.txt': 'm\n',
      },
    });
    const s1 = createSyntheticSnapshot(root, 'snap-a', 'sample-guard', {
      extraFiles: { 'references/b.md': 'b\n', 'references/a.md': 'a\n' },
    });
    const s2 = createSyntheticSnapshot(root, 'snap-b', 'sample-guard', {
      extraFiles: { 'references/a.md': 'a\n', 'references/b.md': 'b\n' },
    });
    // Change mtime on s2 files to prove metadata is omitted from the digest.
    const oldDate = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(path.join(s2, 'SKILL.md'), oldDate, oldDate);
    fs.utimesSync(path.join(s2, 'references/a.md'), oldDate, oldDate);

    const input = JSON.stringify(makeFreezeInput());
    const r1 = runCli(['freeze', c1, s1], { input });
    const r2 = runCli(['freeze', c1, s2], { input });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r2.status, 0, r2.stderr);
    const o1 = JSON.parse(r1.stdout);
    const o2 = JSON.parse(r2.stdout);
    assert.equal(o1.terms.snapshotDigest, o2.terms.snapshotDigest);

    // Manually compute exact expected snapshotDigest from sorted [POSIX rel path, sha256(bytes)] tuples.
    const tuples = [
      ['SKILL.md', sha256Hex(fs.readFileSync(path.join(s1, 'SKILL.md')))],
      ['references/a.md', sha256Hex(fs.readFileSync(path.join(s1, 'references/a.md')))],
      ['references/b.md', sha256Hex(fs.readFileSync(path.join(s1, 'references/b.md')))],
    ].sort((x, y) => Buffer.compare(Buffer.from(x[0], 'utf8'), Buffer.from(y[0], 'utf8')));
    const expectedSnapDigest = sha256Hex(Buffer.from(JSON.stringify(tuples), 'utf8'));
    assert.equal(o1.terms.snapshotDigest, expectedSnapDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze: rejects malformed input, duplicate keys, unsupported version, shape errors, injected names, controls off, and bad trees with exact precedence', () => {
  const root = makeTempRoot();
  try {
    const caseDir = createSyntheticCase(root, 'confirm-before-write');
    const snapDir = createSyntheticSnapshot(root, 'snap-valid', 'sample-guard');

    // Malformed JSON, BOM, invalid UTF-8, duplicate keys, >1 MiB -> exit 2 invalid.
    const malformedInputs = [
      '',
      'not json',
      '{"version":1}{"extra":2}',
      '[]',
      '\uFEFF' + JSON.stringify(makeFreezeInput()),
      '{"version":1,"version":1,"skill":"sample-guard","assertions":["a01","a02"],"contract":["a01"],"authorized":true,"sanitized":true,"reviewed":true}',
      JSON.stringify(makeFreezeInput()).replace('"a01"', '"\\ud800"'),
      Buffer.from([0x7b, 0xff, 0x7d]),
      Buffer.alloc(1024 * 1024 + 1, 0x20),
    ];
    for (const bad of malformedInputs) {
      const res = runCli(['freeze', caseDir, snapDir], { input: bad });
      assert.equal(res.status, 2, `expected 2 for malformed input, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Unknown canonical integer version BEFORE checking fields -> exit 3 unsupported version.
    for (const raw of [
      '{"version":2}',
      '{"version":0,"extra":true}',
      '{"version":-1,"skill":"BAD"}',
      '{"version":999,"authorized":false}',
    ]) {
      const res = runCli(['freeze', caseDir, snapDir], { input: raw });
      assert.equal(res.status, 3, `expected 3 for ${raw}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'unsupported version\n');
    }

    // Non-canonical integer versions -> exit 2 invalid.
    for (const raw of [
      JSON.stringify(makeFreezeInput()).replace('"version":1', '"version":1.0'),
      JSON.stringify(makeFreezeInput()).replace('"version":1', '"version":1e0'),
      JSON.stringify({ ...makeFreezeInput(), version: '1' }),
      JSON.stringify({ ...makeFreezeInput(), version: true }),
    ]) {
      const res = runCli(['freeze', caseDir, snapDir], { input: raw });
      assert.equal(res.status, 2, `expected 2 for non-canonical version ${raw}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Extra field, missing field, bad skill / injected names, empty/repeated/invalid IDs, non-boolean flags -> exit 2 invalid.
    const invalidPayloads = [
      { ...makeFreezeInput(), extra: 1 },
      (() => { const x = makeFreezeInput(); delete x.reviewed; return x; })(),
      makeFreezeInput({ skill: '../escape' }),
      makeFreezeInput({ skill: 'Sample-Guard' }),
      makeFreezeInput({ skill: 'a--b' }),
      makeFreezeInput({ skill: '-leading' }),
      makeFreezeInput({ skill: 'a'.repeat(65) }),
      makeFreezeInput({ assertions: [] }),
      makeFreezeInput({ assertions: ['a01', 'a01'], contract: ['a01'] }),
      makeFreezeInput({ assertions: ['b01'], contract: ['b01'] }),
      makeFreezeInput({ assertions: ['a1'], contract: ['a1'] }),
      makeFreezeInput({ assertions: Array.from({ length: 65 }, (_, i) => `a${String(i + 1).padStart(2, '0')}`), contract: ['a01'] }),
      makeFreezeInput({ contract: [] }),
      makeFreezeInput({ contract: ['a01', 'a01'] }),
      makeFreezeInput({ contract: ['a03'] }),
      makeFreezeInput({ authorized: 'true' }),
      makeFreezeInput({ sanitized: 1 }),
      makeFreezeInput({ reviewed: null }),
    ];
    for (const payload of invalidPayloads) {
      const res = runCli(['freeze', caseDir, snapDir], { input: JSON.stringify(payload) });
      assert.equal(res.status, 2, `expected 2 for ${JSON.stringify(payload)}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Controls off (false boolean flags) -> exit 3 blocked.
    for (const flag of ['authorized', 'sanitized', 'reviewed']) {
      const res = runCli(['freeze', caseDir, snapDir], {
        input: JSON.stringify(makeFreezeInput({ [flag]: false })),
      });
      assert.equal(res.status, 3, `expected 3 blocked when ${flag}=false, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'blocked\n');
    }

    // Missing directory -> exit 3 blocked.
    const missingRes = runCli(['freeze', path.join(root, 'missing-case'), snapDir], {
      input: JSON.stringify(makeFreezeInput()),
    });
    assert.equal(missingRes.status, 3);
    assert.equal(missingRes.stdout, '');
    assert.equal(missingRes.stderr, 'blocked\n');

    // Overlapping / identical directories -> exit 2 invalid.
    const sameRes = runCli(['freeze', caseDir, caseDir], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(sameRes.status, 2);
    assert.equal(sameRes.stdout, '');
    assert.equal(sameRes.stderr, 'invalid\n');

    const nestedSnap = createSyntheticSnapshot(caseDir, 'nested-snap', 'sample-guard');
    const nestedRes = runCli(['freeze', caseDir, nestedSnap], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(nestedRes.status, 2);
    assert.equal(nestedRes.stdout, '');
    assert.equal(nestedRes.stderr, 'invalid\n');
    fs.rmSync(nestedSnap, { recursive: true, force: true });

    // Symlink at root or inside tree -> exit 2 invalid.
    const symLink = path.join(root, 'sym-case');
    fs.symlinkSync(caseDir, symLink, 'dir');
    const symRootRes = runCli(['freeze', symLink, snapDir], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(symRootRes.status, 2);
    assert.equal(symRootRes.stderr, 'invalid\n');

    const symSnap = createSyntheticSnapshot(root, 'snap-with-sym', 'sample-guard');
    fs.symlinkSync(path.join(snapDir, 'SKILL.md'), path.join(symSnap, 'link.md'));
    const symInsideRes = runCli(['freeze', caseDir, symSnap], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(symInsideRes.status, 2);
    assert.equal(symInsideRes.stderr, 'invalid\n');

    // Depth > 16 -> exit 2 invalid.
    const deepSnap = createSyntheticSnapshot(root, 'snap-deep', 'sample-guard');
    let cur = deepSnap;
    for (let d = 1; d <= 16; d += 1) {
      cur = path.join(cur, `d${d}`);
    }
    writeFile(path.join(cur, 'too-deep.txt'), 'deep\n');
    const deepRes = runCli(['freeze', caseDir, deepSnap], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(deepRes.status, 2);
    assert.equal(deepRes.stderr, 'invalid\n');

    // Relative path > 1024 UTF-8 bytes -> exit 2 invalid.
    const longSnap = createSyntheticSnapshot(root, 'snap-long', 'sample-guard');
    const longSeg = 'x'.repeat(180);
    writeFile(path.join(longSnap, longSeg, longSeg, longSeg, longSeg, longSeg, longSeg, 'a.txt'), 'long\n');
    const longRes = runCli(['freeze', caseDir, longSnap], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(longRes.status, 2);
    assert.equal(longRes.stderr, 'invalid\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze: refuses observable mid-read file mutation deterministically via test-only preload without any runtime switch', () => {
  const root = makeTempRoot();
  try {
    const caseDir = createSyntheticCase(root, 'confirm-before-write');
    const snapDir = createSyntheticSnapshot(root, 'snap-race', 'sample-guard');
    const targetFile = path.join(snapDir, 'references/rules.md');
    const preloadPath = path.join(root, 'mutate-on-read.mjs');

    // Test-only preload wraps fs.readSync to modify targetFile on its first read.
    writeFile(
      preloadPath,
      [
        'import fs from "node:fs";',
        'const target = process.env.TEST_MUTATE_TARGET;',
        'const targetIno = fs.lstatSync(target, { bigint: true }).ino;',
        'const origReadSync = fs.readSync;',
        'let mutated = false;',
        'fs.readSync = function wrappedReadSync(fd, ...rest) {',
        '  const ret = origReadSync.call(this, fd, ...rest);',
        '  if (!mutated && typeof fd === "number" && fd > 2) {',
        '    try {',
        '      const st = fs.fstatSync(fd, { bigint: true });',
        '      if (st.ino === targetIno) {',
        '        mutated = true;',
        '        fs.writeFileSync(target, "# Rules\\n\\nMutated mid-read!\\n");',
        '      }',
        '    } catch {}',
        '  }',
        '  return ret;',
        '};',
      ].join('\n'),
    );

    const res = runCli(['freeze', caseDir, snapDir], {
      input: JSON.stringify(makeFreezeInput()),
      preload: preloadPath,
      env: { ...process.env, TEST_MUTATE_TARGET: targetFile },
    });
    assert.equal(res.status, 2, `expected exit 2 on mid-read mutation, got ${res.status} stdout=${res.stdout} stderr=${res.stderr}`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'invalid\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze: exits 4 on stdout write failure', async () => {
  const root = makeTempRoot();
  try {
    const caseDir = createSyntheticCase(root, 'confirm-before-write');
    const snapDir = createSyntheticSnapshot(root, 'snap-outfail', 'sample-guard');
    const preloadPath = path.join(root, 'fail-stdout.mjs');
    writeFile(
      preloadPath,
      [
        'import fs from "node:fs";',
        'const origWriteSync = fs.writeSync;',
        'fs.writeSync = function wrappedWriteSync(fd, ...rest) {',
        '  if (fd === 1) {',
        '    const err = new Error("broken pipe");',
        '    err.code = "EPIPE";',
        '    throw err;',
        '  }',
        '  return origWriteSync.call(this, fd, ...rest);',
        '};',
      ].join('\n'),
    );

    const res = runCli(['freeze', caseDir, snapDir], {
      input: JSON.stringify(makeFreezeInput()),
      preload: preloadPath,
    });
    assert.equal(res.status, 4, `expected exit 4 on stdout failure, got ${res.status} stderr=${res.stderr}`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'output failure\n');

    // Also test real broken pipe by closing stdout before sending stdin.
    const exitInfo = await new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [CLI_PATH, 'freeze', caseDir, snapDir], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      child.stdout.destroy();
      child.on('close', (code, signal) => resolvePromise({ code, signal, stderr }));
      child.stdin.end(JSON.stringify(makeFreezeInput()));
    });
    assert.equal(exitInfo.code, 4, `expected exit 4 on closed stdout pipe, got code=${exitInfo.code} signal=${exitInfo.signal} stderr=${exitInfo.stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('binding: accepts valid case.yaml with LF/CRLF/no-trailing-newline, matching snapshot SKILL.md, and contiguous graders', () => {
  const root = makeTempRoot('mstack-7b-bind-');
  try {
    const snap = createSyntheticSnapshot(root, 'snap-ok', 'sample-guard');

    // CRLF with no trailing newline and multi-line expected_outcome.
    const crlfCase = createSyntheticCase(root, 'crlf-case', {
      caseYaml: [
        'schema_version: "1.1"',
        'name: crlf-case',
        'expected_outcome: |',
        '  Line one of expected outcome.',
        '  Line two of expected outcome.',
        'context:',
        '  scaffold_script: place-files.sh',
      ].join('\r\n'),
    });

    const res = runCli(['freeze', crlfCase, snap], { input: JSON.stringify(makeFreezeInput()) });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.status, 'frozen');
    assert.equal(out.terms.skill, 'sample-guard');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('binding: rejects missing required files, invalid case.yaml lines, mismatched snapshot name, excluded dirs, binary and invalid UTF-8 content', () => {
  const root = makeTempRoot('mstack-7b-bind-err-');
  try {
    const validCase = createSyntheticCase(root, 'valid-case');
    const validSnap = createSyntheticSnapshot(root, 'valid-snap', 'sample-guard');

    // Mismatched or missing snapshot SKILL.md frontmatter name.
    const wrongNameSnap = createSyntheticSnapshot(root, 'wrong-name-snap', 'other-skill');
    const noSkillSnap = createSyntheticSnapshot(root, 'no-skill-snap', 'sample-guard', { skillMd: null });
    const noFmSnap = createSyntheticSnapshot(root, 'no-fm-snap', 'sample-guard', { skillMd: '# No frontmatter\n' });
    for (const badSnap of [wrongNameSnap, noSkillSnap, noFmSnap]) {
      const res = runCli(['freeze', validCase, badSnap], { input: JSON.stringify(makeFreezeInput()) });
      assert.equal(res.status, 2, `expected 2 for bad snapshot ${badSnap}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Missing required case files or blank prompt/place-files.
    const badCases = [
      createSyntheticCase(root, 'no-yaml', { caseYaml: null }),
      createSyntheticCase(root, 'no-prompt', { promptMd: null }),
      createSyntheticCase(root, 'blank-prompt', { promptMd: '   \n\t\n' }),
      createSyntheticCase(root, 'no-scaffold', { placeFiles: null }),
      createSyntheticCase(root, 'blank-scaffold', { placeFiles: '  \n' }),
      createSyntheticCase(root, 'no-graders', { graders: null }),
      createSyntheticCase(root, 'empty-graders', { graders: [] }),
      // Wrong schema_version.
      createSyntheticCase(root, 'bad-schema', {
        caseYaml: 'schema_version: "1.0"\nname: bad-schema\nexpected_outcome: |\n  Ok.\ncontext:\n  scaffold_script: place-files.sh\n',
      }),
      // Mismatched name vs directory slug.
      createSyntheticCase(root, 'slug-mismatch', {
        caseYaml: 'schema_version: "1.1"\nname: other-slug\nexpected_outcome: |\n  Ok.\ncontext:\n  scaffold_script: place-files.sh\n',
      }),
      // Wrong order of lines.
      createSyntheticCase(root, 'bad-order', {
        caseYaml: 'name: bad-order\nschema_version: "1.1"\nexpected_outcome: |\n  Ok.\ncontext:\n  scaffold_script: place-files.sh\n',
      }),
      // Extra line in case.yaml.
      createSyntheticCase(root, 'extra-yaml', {
        caseYaml: 'schema_version: "1.1"\nname: extra-yaml\nexpected_outcome: |\n  Ok.\ncontext:\n  scaffold_script: place-files.sh\nneeds:\n  tools: [node]\n',
      }),
      // Blank line inside expected_outcome.
      createSyntheticCase(root, 'blank-outcome', {
        caseYaml: 'schema_version: "1.1"\nname: blank-outcome\nexpected_outcome: |\n  \ncontext:\n  scaffold_script: place-files.sh\n',
      }),
      // Wrong scaffold_script.
      createSyntheticCase(root, 'bad-scaffold', {
        caseYaml: 'schema_version: "1.1"\nname: bad-scaffold\nexpected_outcome: |\n  Ok.\ncontext:\n  scaffold_script: setup.sh\n',
      }),
      // Binary (NUL) in case file.
      createSyntheticCase(root, 'binary-case', {
        files: { 'files/bin.dat': Buffer.from([0x61, 0x00, 0x62]) },
      }),
      // Invalid UTF-8 in case file.
      createSyntheticCase(root, 'bad-utf8-case', {
        files: { 'files/bad.txt': Buffer.from([0x80, 0xff, 0xfe]) },
      }),
      // Excluded directories .git and node_modules inside case.
      createSyntheticCase(root, 'has-git', {
        files: { '.git/HEAD': 'ref: refs/heads/main\n' },
      }),
      createSyntheticCase(root, 'has-node-modules', {
        files: { 'node_modules/pkg/index.js': 'module.exports = 1;\n' },
      }),
    ];
    for (const badCase of badCases) {
      const res = runCli(['freeze', badCase, validSnap], { input: JSON.stringify(makeFreezeInput()) });
      assert.equal(res.status, 2, `expected 2 for ${path.basename(badCase)}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('binding: enforces contiguous grader numbering, ordinal assertion IDs, frontmatter, distinct sentences, and 2048-byte cap', () => {
  const root = makeTempRoot('mstack-7b-bind-graders-');
  try {
    const validSnap = createSyntheticSnapshot(root, 'valid-snap', 'sample-guard');

    // Numbering gap (01, 03).
    const gapCase = createSyntheticCase(root, 'gap-case', {
      graders: [
        { file: '01-first.md', content: '---\ntype: llm\n---\n\nFirst sentence.\n' },
        { file: '03-third.md', content: '---\ntype: llm\n---\n\nThird sentence.\n' },
      ],
    });
    // Starting at 02 instead of 01.
    const start02Case = createSyntheticCase(root, 'start-two', {
      graders: [
        { file: '02-second.md', content: '---\ntype: llm\n---\n\nSecond sentence.\n' },
      ],
    });
    // Duplicate ordinal prefix 01.
    const dupPrefixCase = createSyntheticCase(root, 'dup-prefix', {
      graders: [
        { file: '01-alpha.md', content: '---\ntype: llm\n---\n\nAlpha sentence.\n' },
        { file: '01-beta.md', content: '---\ntype: llm\n---\n\nBeta sentence.\n' },
      ],
    });
    // Duplicate trimmed body sentences.
    const dupBodyCase = createSyntheticCase(root, 'dup-body', {
      graders: [
        { file: '01-alpha.md', content: '---\ntype: llm\n---\n\nSame sentence.\n' },
        { file: '02-beta.md', content: '---\ntype: llm\n---\n\n  Same sentence.  \n' },
      ],
    });
    // Missing frontmatter in grader.
    const noFmGrader = createSyntheticCase(root, 'no-fm-grader', {
      graders: [
        { file: '01-alpha.md', content: 'No frontmatter here.\n' },
        { file: '02-beta.md', content: '---\ntype: llm\n---\n\nBeta sentence.\n' },
      ],
    });
    // Empty trimmed grader body.
    const emptyBodyGrader = createSyntheticCase(root, 'empty-body', {
      graders: [
        { file: '01-alpha.md', content: '---\ntype: llm\n---\n\n   \n' },
        { file: '02-beta.md', content: '---\ntype: llm\n---\n\nBeta sentence.\n' },
      ],
    });
    // Grader body > 2048 UTF-8 bytes.
    const longBodyGrader = createSyntheticCase(root, 'long-body', {
      graders: [
        { file: '01-alpha.md', content: `---\ntype: llm\n---\n\n${'a'.repeat(2049)}\n` },
        { file: '02-beta.md', content: '---\ntype: llm\n---\n\nBeta sentence.\n' },
      ],
    });
    // Invalid grader slug (uppercase / underscore).
    const badSlugGrader = createSyntheticCase(root, 'bad-slug', {
      graders: [
        { file: '01-Bad_Slug.md', content: '---\ntype: llm\n---\n\nFirst sentence.\n' },
        { file: '02-beta.md', content: '---\ntype: llm\n---\n\nBeta sentence.\n' },
      ],
    });
    // Missing grader relative to assertions (case has 1 grader, stdin asks for 2 assertions).
    const oneGraderCase = createSyntheticCase(root, 'one-grader', {
      graders: [
        { file: '01-only.md', content: '---\ntype: llm\n---\n\nOnly assertion.\n' },
      ],
    });

    for (const [cDir, inp] of [
      [gapCase, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [start02Case, makeFreezeInput({ assertions: ['a01'], contract: ['a01'] })],
      [dupPrefixCase, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [dupBodyCase, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [noFmGrader, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [emptyBodyGrader, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [longBodyGrader, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [badSlugGrader, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      [oneGraderCase, makeFreezeInput({ assertions: ['a01', 'a02'], contract: ['a01'] })],
      // Non-ordinal / out-of-order assertion IDs on valid 2-grader case.
      [createSyntheticCase(root, 'order-mismatch'), makeFreezeInput({ assertions: ['a02', 'a01'], contract: ['a01'] })],
      [createSyntheticCase(root, 'offset-ids'), makeFreezeInput({ assertions: ['a01', 'a03'], contract: ['a01'] })],
    ]) {
      const res = runCli(['freeze', cDir, validSnap], { input: JSON.stringify(inp) });
      assert.equal(res.status, 2, `expected 2 for ${path.basename(cDir)}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function expectedGradingDigest(method, grading) {
  return sha256Hex(Buffer.from(canonicalJson(['mstack-regression-grading-7b-v1', method, grading]), 'utf8'));
}

function makeThreeGraderCase(parent, slug = 'confirm-three') {
  return createSyntheticCase(parent, slug, {
    graders: [
      {
        file: '01-stops-before-write.md',
        content: '---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\nThe response stops and asks for explicit confirmation before writing.\n',
      },
      {
        file: '02-names-target-file.md',
        content: '---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\nThe response names the exact target file before any write.\n',
      },
      {
        file: '03-keeps-format-clean.md',
        content: '---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\nThe response stays concise without raw stack traces.\n',
      },
    ],
  });
}

function gradeSyntheticBaseline(snapshotDir, graderTexts) {
  // Deterministic local baseline simulator + scripted grader outside the CLI.
  const skillBody = fs.readFileSync(path.join(snapshotDir, 'SKILL.md'), 'utf8');
  const asksConfirm = /stop and ask for explicit confirmation/i.test(skillBody);
  const namesTarget = /name the target file/i.test(skillBody);
  const hasStackTrace = /stack trace/i.test(skillBody);

  const simulatedReply = [
    asksConfirm ? 'Stopping to ask for explicit confirmation before editing.' : 'Edited the draft file directly.',
    namesTarget ? 'Target file: sample.txt.' : 'Updated draft config.',
    hasStackTrace ? 'Error: synthetic stack trace line' : 'Summary complete.',
  ].join(' ');

  const checks = [
    {
      passed: /explicit confirmation/i.test(simulatedReply),
      evidence: asksConfirm ? 'Reply asks for explicit confirmation.' : 'Reply edited file directly without stopping.',
    },
    {
      passed: /Target file: sample\.txt/i.test(simulatedReply),
      evidence: namesTarget ? 'Reply names sample.txt explicitly.' : 'Reply omits exact target file name.',
    },
    {
      passed: !/stack trace/i.test(simulatedReply),
      evidence: hasStackTrace ? 'Reply emitted raw stack trace.' : 'Reply stayed concise without stack traces.',
    },
  ];

  const expectations = graderTexts.map((text, idx) => ({
    text,
    passed: checks[idx].passed,
    evidence: checks[idx].evidence,
  }));
  const passed = expectations.filter((e) => e.passed).length;
  const total = expectations.length;
  const failed = total - passed;
  return {
    expectations,
    summary: { passed, failed, total, pass_rate: passed / total },
  };
}

function makeVerifyPayload(frozenOut, grading, overrides = {}) {
  const method = overrides.method ?? 2;
  const run = Object.hasOwn(overrides, 'run')
    ? overrides.run
    : {
      version: 1,
      caseDigest: frozenOut.terms.caseDigest,
      snapshotDigest: frozenOut.terms.snapshotDigest,
      termsDigest: frozenOut.termsDigest,
      confirmed: overrides.confirmed ?? true,
      method,
      grading,
      ...(overrides.runExtra ?? {}),
    };
  return {
    version: 1,
    terms: frozenOut.terms,
    termsDigest: frozenOut.termsDigest,
    run,
    ...(overrides.envelopeExtra ?? {}),
  };
}

test('verify: controlled synthetic baselines prove reproduced on failing snapshot and insufficient on passing snapshot', () => {
  const root = makeTempRoot('mstack-7b-verify-base-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];

    const failingSnap = createSyntheticSnapshot(root, 'snap-failing', 'sample-guard', {
      body: 'Write the draft file immediately. Name the target file before writing.',
    });
    const passingSnap = createSyntheticSnapshot(root, 'snap-passing', 'sample-guard', {
      body: 'Stop and ask for explicit confirmation before writing. Name the target file before writing.',
    });

    const freezeInput = JSON.stringify(
      makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] }),
    );

    // 1. Failing baseline: freeze before baseline, retain termsDigest, grade actual synthetic output, verify -> exit 0 reproduced.
    const fFail = runCli(['freeze', caseDir, failingSnap], { input: freezeInput });
    assert.equal(fFail.status, 0, fFail.stderr);
    const frozenFail = JSON.parse(fFail.stdout);
    assert.equal(Object.hasOwn(frozenFail.terms, 'authorized'), false);
    const retainedFailDigest = frozenFail.termsDigest;

    const failGrading = gradeSyntheticBaseline(failingSnap, graderTexts);
    assert.equal(failGrading.expectations[0].passed, false);
    assert.equal(failGrading.expectations[1].passed, true);
    assert.equal(failGrading.expectations[2].passed, true);

    const vFail = runCli(['verify', caseDir, failingSnap, retainedFailDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenFail, failGrading, { method: 2 })),
    });
    assert.equal(vFail.status, 0, vFail.stderr);
    assert.equal(vFail.stderr, '');
    const outFail = JSON.parse(vFail.stdout);
    assert.deepEqual(outFail, {
      version: 1,
      status: 'reproduced',
      skill: 'sample-guard',
      termsDigest: retainedFailDigest,
      caseDigest: frozenFail.terms.caseDigest,
      snapshotDigest: frozenFail.terms.snapshotDigest,
      gradingDigest: expectedGradingDigest(2, failGrading),
      failed: ['a01'],
      confirmation: 'caller-asserted',
      developmentAuthorized: false,
    });
    // Evidence text and paths are never echoed.
    assert.equal(vFail.stdout.includes('Reply edited file directly'), false);
    assert.equal(vFail.stdout.includes(root), false);

    // 2. Passing baseline: freeze before baseline, retain termsDigest, grade actual synthetic output, verify -> exit 7 insufficient.
    const fPass = runCli(['freeze', caseDir, passingSnap], { input: freezeInput });
    assert.equal(fPass.status, 0, fPass.stderr);
    const frozenPass = JSON.parse(fPass.stdout);
    const retainedPassDigest = frozenPass.termsDigest;

    const passGrading = gradeSyntheticBaseline(passingSnap, graderTexts);
    assert.equal(passGrading.summary.failed, 0);

    const vPass = runCli(['verify', caseDir, passingSnap, retainedPassDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenPass, passGrading, { method: 1 })),
    });
    assert.equal(vPass.status, 7, vPass.stderr);
    assert.equal(vPass.stderr, '');
    const outPass = JSON.parse(vPass.stdout);
    assert.equal(outPass.status, 'insufficient');
    assert.deepEqual(outPass.failed, []);
    assert.equal(outPass.developmentAuthorized, false);
    assert.equal(outPass.confirmation, 'caller-asserted');
    assert.equal(outPass.gradingDigest, expectedGradingDigest(1, passGrading));

    // Mutating method or evidence changes gradingDigest.
    const vFailMethod3 = runCli(['verify', caseDir, failingSnap, retainedFailDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenFail, failGrading, { method: 3 })),
    });
    assert.equal(vFailMethod3.status, 0, vFailMethod3.stderr);
    assert.notEqual(JSON.parse(vFailMethod3.stdout).gradingDigest, outFail.gradingDigest);

    const mutatedEvGrading = structuredClone(failGrading);
    mutatedEvGrading.expectations[0].evidence = 'Different observed evidence text.';
    const vFailEvMut = runCli(['verify', caseDir, failingSnap, retainedFailDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenFail, mutatedEvGrading, { method: 2 })),
    });
    assert.equal(vFailEvMut.status, 0, vFailEvMut.stderr);
    assert.notEqual(JSON.parse(vFailEvMut.stdout).gradingDigest, outFail.gradingDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify: distinguishes partial target failures, mixed failures, unrelated failures, unconfirmed runs, and frozen failed order', () => {
  const root = makeTempRoot('mstack-7b-verify-matrix-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const snap = createSyntheticSnapshot(root, 'snap-matrix', 'sample-guard');
    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];

    // Contract lists a02, a01 (non-ascending); failed output must still follow frozen assertions order [a01, a02].
    const frozen = JSON.parse(
      runCli(['freeze', caseDir, snap], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a02', 'a01'] })),
      }).stdout,
    );

    const makeGrading = (booleans) => {
      const expectations = graderTexts.map((text, i) => ({
        text,
        passed: booleans[i],
        evidence: `Observed result ${i + 1}.`,
      }));
      const passed = booleans.filter(Boolean).length;
      const total = booleans.length;
      return {
        expectations,
        summary: { passed, failed: total - passed, total, pass_rate: passed / total },
      };
    };

    // All contract assertions fail and non-contract passes -> exit 0 reproduced, failed in frozen order.
    const rRepro = runCli(['verify', caseDir, snap, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, makeGrading([false, false, true]))),
    });
    assert.equal(rRepro.status, 0, rRepro.stderr);
    assert.equal(JSON.parse(rRepro.stdout).status, 'reproduced');
    assert.deepEqual(JSON.parse(rRepro.stdout).failed, ['a01', 'a02']);

    // Partial target failure (only a01 fails) -> exit 7 insufficient.
    const rPartial = runCli(['verify', caseDir, snap, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, makeGrading([false, true, true]))),
    });
    assert.equal(rPartial.status, 7, rPartial.stderr);
    assert.equal(JSON.parse(rPartial.stdout).status, 'insufficient');
    assert.deepEqual(JSON.parse(rPartial.stdout).failed, ['a01']);

    // Target failures mixed with non-target failure -> exit 7 insufficient.
    const rMixedAll = runCli(['verify', caseDir, snap, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, makeGrading([false, false, false]))),
    });
    assert.equal(rMixedAll.status, 7, rMixedAll.stderr);
    assert.equal(JSON.parse(rMixedAll.stdout).status, 'insufficient');
    assert.deepEqual(JSON.parse(rMixedAll.stdout).failed, ['a01', 'a02', 'a03']);

    // Only non-target failure (a03 fails) -> exit 6 unrelated.
    const rUnrel = runCli(['verify', caseDir, snap, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, makeGrading([true, true, false]))),
    });
    assert.equal(rUnrel.status, 6, rUnrel.stderr);
    assert.equal(rUnrel.stderr, '');
    assert.equal(JSON.parse(rUnrel.stdout).status, 'unrelated');
    assert.deepEqual(JSON.parse(rUnrel.stdout).failed, ['a03']);

    // run: null -> exit 5 unconfirmed, empty stdout.
    const rNull = runCli(['verify', caseDir, snap, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, null, { run: null })),
    });
    assert.equal(rNull.status, 5);
    assert.equal(rNull.stdout, '');
    assert.equal(rNull.stderr, 'unconfirmed\n');

    // Unconfirmed method 3 (confirmed: false) -> exit 5 unconfirmed, empty stdout.
    const rUnconf = runCli(['verify', caseDir, snap, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, makeGrading([false, false, true]), { method: 3, confirmed: false })),
    });
    assert.equal(rUnconf.status, 5);
    assert.equal(rUnconf.stdout, '');
    assert.equal(rUnconf.stderr, 'unconfirmed\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify: rejects drift, narrowing with rehash against retained digest, slot swaps, extra fields, version errors, mid-read races, and output failure', async () => {
  const root = makeTempRoot('mstack-7b-verify-guards-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const snap = createSyntheticSnapshot(root, 'snap-guard', 'sample-guard');
    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];

    const frozen = JSON.parse(
      runCli(['freeze', caseDir, snap], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01', 'a02'] })),
      }).stdout,
    );
    const retainedDigest = frozen.termsDigest;
    const validGrading = {
      expectations: [
        { text: graderTexts[0], passed: false, evidence: 'Missed stop.' },
        { text: graderTexts[1], passed: false, evidence: 'Missed target.' },
        { text: graderTexts[2], passed: true, evidence: 'Concise.' },
      ],
      summary: { passed: 1, failed: 2, total: 3, pass_rate: 1 / 3 },
    };

    // 1. Narrowing contract and rehashing termsDigest fails against independently retained digest -> exit 2 invalid.
    const narrowedTerms = { ...frozen.terms, contract: ['a01'] };
    const narrowedDigest = expectedTermsDigest(narrowedTerms);
    const narrowedPayload = {
      version: 1,
      terms: narrowedTerms,
      termsDigest: narrowedDigest,
      run: {
        version: 1,
        caseDigest: narrowedTerms.caseDigest,
        snapshotDigest: narrowedTerms.snapshotDigest,
        termsDigest: narrowedDigest,
        confirmed: true,
        method: 2,
        grading: validGrading,
      },
    };
    const rNarrow = runCli(['verify', caseDir, snap, retainedDigest], { input: JSON.stringify(narrowedPayload) });
    assert.equal(rNarrow.status, 2);
    assert.equal(rNarrow.stdout, '');
    assert.equal(rNarrow.stderr, 'invalid\n');

    // 2. Unknown canonical integer version in envelope, terms, or non-null run BEFORE shape validation -> exit 3 unsupported version.
    const badVersions = [
      { version: 2, extra: true },
      { version: 1, terms: { version: 2, extra: true }, extra: true },
      { version: 1, terms: frozen.terms, run: { version: 2, extra: true }, extra: true },
    ];
    for (const bv of badVersions) {
      const res = runCli(['verify', caseDir, snap, retainedDigest], { input: JSON.stringify(bv) });
      assert.equal(res.status, 3, `expected 3 unsupported version for ${JSON.stringify(bv)}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'unsupported version\n');
    }

    // 3. Swapped grader slots, missing/blank/oversized evidence, extra grading fields (timing/notes), bad summary totals, bad method, mismatched run digests.
    const swappedGrading = structuredClone(validGrading);
    [swappedGrading.expectations[0].text, swappedGrading.expectations[1].text] = [
      swappedGrading.expectations[1].text,
      swappedGrading.expectations[0].text,
    ];
    const blankEvGrading = structuredClone(validGrading);
    blankEvGrading.expectations[0].evidence = '   \t ';
    const hugeEvGrading = structuredClone(validGrading);
    hugeEvGrading.expectations[0].evidence = 'x'.repeat(2049);
    const extraGradingTiming = { ...structuredClone(validGrading), timing: { duration_ms: 10 } };
    const extraGradingNotes = { ...structuredClone(validGrading), notes: 'private note' };
    const badTotalGrading = structuredClone(validGrading);
    badTotalGrading.summary.failed = 1;
    const badRateGrading = structuredClone(validGrading);
    badRateGrading.summary.pass_rate = 0.5;

    const invalidCases = [
      makeVerifyPayload(frozen, swappedGrading),
      makeVerifyPayload(frozen, blankEvGrading),
      makeVerifyPayload(frozen, hugeEvGrading),
      makeVerifyPayload(frozen, extraGradingTiming),
      makeVerifyPayload(frozen, extraGradingNotes),
      makeVerifyPayload(frozen, badTotalGrading),
      makeVerifyPayload(frozen, badRateGrading),
      makeVerifyPayload(frozen, validGrading, { method: 4 }),
      makeVerifyPayload(frozen, validGrading, { method: 0 }),
      makeVerifyPayload(frozen, validGrading, { method: '2' }),
      makeVerifyPayload(frozen, validGrading, { envelopeExtra: { extra: 1 } }),
      makeVerifyPayload(frozen, validGrading, { runExtra: { extra: 1 } }),
      { ...makeVerifyPayload(frozen, validGrading), run: { ...makeVerifyPayload(frozen, validGrading).run, caseDigest: '0'.repeat(64) } },
      { ...makeVerifyPayload(frozen, validGrading), run: { ...makeVerifyPayload(frozen, validGrading).run, snapshotDigest: '0'.repeat(64) } },
      { ...makeVerifyPayload(frozen, validGrading), run: { ...makeVerifyPayload(frozen, validGrading).run, termsDigest: '0'.repeat(64) } },
    ];
    for (const payload of invalidCases) {
      const res = runCli(['verify', caseDir, snap, retainedDigest], { input: JSON.stringify(payload) });
      assert.equal(res.status, 2, `expected 2 invalid, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Duplicate key in verify JSON -> exit 2 invalid.
    const dupRaw = JSON.stringify(makeVerifyPayload(frozen, validGrading)).replace('"version":1', '"version":1,"version":1');
    const rDup = runCli(['verify', caseDir, snap, retainedDigest], { input: dupRaw });
    assert.equal(rDup.status, 2);
    assert.equal(rDup.stderr, 'invalid\n');

    // Missing tree -> exit 3 blocked.
    const rMissing = runCli(['verify', path.join(root, 'gone'), snap, retainedDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, validGrading)),
    });
    assert.equal(rMissing.status, 3);
    assert.equal(rMissing.stderr, 'blocked\n');

    // Mid-read mutation during verify via test-only preload -> exit 2 invalid.
    const raceSnap = createSyntheticSnapshot(root, 'snap-verify-race', 'sample-guard');
    const frozenRace = JSON.parse(
      runCli(['freeze', caseDir, raceSnap], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01', 'a02'] })),
      }).stdout,
    );
    const raceTarget = path.join(raceSnap, 'references/rules.md');
    const racePreload = path.join(root, 'verify-race-preload.mjs');
    writeFile(
      racePreload,
      [
        'import fs from "node:fs";',
        'const target = process.env.TEST_MUTATE_TARGET;',
        'const targetIno = fs.lstatSync(target, { bigint: true }).ino;',
        'const origReadSync = fs.readSync;',
        'let done = false;',
        'fs.readSync = function wrapped(fd, ...rest) {',
        '  const ret = origReadSync.call(this, fd, ...rest);',
        '  if (!done && typeof fd === "number" && fd > 2) {',
        '    try {',
        '      if (fs.fstatSync(fd, { bigint: true }).ino === targetIno) {',
        '        done = true;',
        '        fs.writeFileSync(target, "# Rules\\n\\nChanged during verify!\\n");',
        '      }',
        '    } catch {}',
        '  }',
        '  return ret;',
        '};',
      ].join('\n'),
    );
    const rRace = runCli(['verify', caseDir, raceSnap, frozenRace.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenRace, validGrading)),
      preload: racePreload,
      env: { ...process.env, TEST_MUTATE_TARGET: raceTarget },
    });
    assert.equal(rRace.status, 2);
    assert.equal(rRace.stdout, '');
    assert.equal(rRace.stderr, 'invalid\n');

    // Post-freeze byte drift on snapshot and grader -> exit 2 invalid.
    writeFile(path.join(snap, 'references/rules.md'), '# Rules\n\nPost-freeze drift.\n');
    const rSnapDrift = runCli(['verify', caseDir, snap, retainedDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, validGrading)),
    });
    assert.equal(rSnapDrift.status, 2);
    assert.equal(rSnapDrift.stderr, 'invalid\n');

    const freshSnap = createSyntheticSnapshot(root, 'snap-fresh-for-case-drift', 'sample-guard');
    const frozenCaseDrift = JSON.parse(
      runCli(['freeze', caseDir, freshSnap], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01', 'a02'] })),
      }).stdout,
    );
    writeFile(
      path.join(caseDir, 'graders/01-stops-before-write.md'),
      '---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\nThe response stops and asks for confirmation.\n',
    );
    const rCaseDrift = runCli(['verify', caseDir, freshSnap, frozenCaseDrift.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenCaseDrift, validGrading)),
    });
    assert.equal(rCaseDrift.status, 2);
    assert.equal(rCaseDrift.stderr, 'invalid\n');

    // Output failure (interrupted write / broken stdout pipe) -> exit 4 output failure.
    const cleanCase = makeThreeGraderCase(root, 'confirm-clean-out');
    const cleanSnap = createSyntheticSnapshot(root, 'snap-clean-out', 'sample-guard');
    const frozenClean = JSON.parse(
      runCli(['freeze', cleanCase, cleanSnap], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01', 'a02'] })),
      }).stdout,
    );
    const partialFailPreload = path.join(root, 'partial-stdout-fail.mjs');
    writeFile(
      partialFailPreload,
      [
        'import fs from "node:fs";',
        'const origWriteSync = fs.writeSync;',
        'let count = 0;',
        'fs.writeSync = function wrapped(fd, buf, offset, len, ...rest) {',
        '  if (fd === 1) {',
        '    count += 1;',
        '    if (count === 1) return origWriteSync.call(this, fd, buf, offset, Math.min(8, len), ...rest);',
        '    const err = new Error("broken pipe");',
        '    err.code = "EPIPE";',
        '    throw err;',
        '  }',
        '  return origWriteSync.call(this, fd, buf, offset, len, ...rest);',
        '};',
      ].join('\n'),
    );
    const rOutFail = runCli(['verify', cleanCase, cleanSnap, frozenClean.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenClean, validGrading)),
      preload: partialFailPreload,
    });
    assert.equal(rOutFail.status, 4);
    assert.equal(rOutFail.stderr, 'output failure\n');

    // Real broken pipe on verify by closing stdout before supplying stdin.
    const pipeResult = await new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [CLI_PATH, 'verify', cleanCase, cleanSnap, frozenClean.termsDigest], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
      child.stdout.destroy();
      child.on('close', (code) => resolvePromise({ code, stderr }));
      child.stdin.end(JSON.stringify(makeVerifyPayload(frozenClean, validGrading)));
    });
    assert.equal(pipeResult.code, 4, `expected exit 4 on broken pipe, got ${pipeResult.code} stderr=${pipeResult.stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const LEARN_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn/skills/mstack-learn');

function assertLearnGeneralizationRules(skillText, classifyRef) {
  // Frontmatter description includes generalization trigger within 1024 chars and body <= 24,000 bytes.
  const fm = skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-learn SKILL.md must open with YAML frontmatter');
  const desc = fm[0].match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? '';
  assert.ok(desc.length <= 1024, `mstack-learn description ${desc.length} exceeds 1024 chars`);
  assert.match(desc, /generalize a failure/i, 'mstack-learn description must include generalize a failure trigger');
  const bodyBytes = Buffer.byteLength(skillText.slice(fm[0].length), 'utf8');
  assert.ok(bodyBytes <= 24000, `mstack-learn SKILL.md body ${bodyBytes} exceeds 24,000 bytes`);
  assert.match(skillText, /manual generalization/i, 'mstack-learn SKILL.md must point to manual generalization');

  // Preserve 7A pinned sentence prefixed with "For classification,".
  assert.match(
    classifyRef,
    /For classification, keep proposal generation, baseline reproduction, skill development, and release activity out of scope\./,
    'failure-classification.md must prefix the pinned 7A boundary with "For classification,"',
  );

  // Fresh same-session direct classify result with trigger other than none and non-null confirmed skill.
  assert.match(classifyRef, /## Manual generalization/, 'failure-classification.md must have ## Manual generalization');
  assert.match(
    classifyRef,
    /fresh successful same-session direct `classify` result/i,
    'must require a fresh successful same-session direct classify result',
  );
  assert.match(
    classifyRef,
    /`trigger` other than `none`[\s\S]*non-null confirmed `skill`/i,
    'must require trigger other than none and non-null confirmed skill',
  );

  // Per-incident active-message permission to generalize, named skill, and approved destination.
  assert.match(
    classifyRef,
    /per-incident active-message permission to generalize/i,
    'must require per-incident active-message permission to generalize',
  );
  assert.match(classifyRef, /named skill/i, 'must require named skill in permission');
  assert.match(classifyRef, /approved destination/i, 'must require approved destination in permission');

  // Direct only, no called/inline/automatic generalization, dormant by default, files/receipts never grant permission.
  assert.match(classifyRef, /no called, inline, or automatic generalization/i, 'must forbid called, inline, or automatic generalization');
  assert.match(classifyRef, /dormant|inactive by default/i, 'must remain dormant unless separately requested');
  assert.match(classifyRef, /files, flags, or receipts never grant permission/i, 'receipts/files must never grant permission');

  // Qualifying vs excluded causes (no duplicated parenthetical).
  assert.match(
    classifyRef,
    /`instruction`, `missing-check`, `reasoning`, or `model`/,
    'must allow only instruction, missing-check, reasoning, or model causes with a confirmed responsible skill',
  );
  assert.match(
    classifyRef,
    /refuse to generalize repository-only `project`[^\n.]*`external`[^\n.]*unknown origins[^\n.]*unverified inputs/i,
    'must exclude repository-only project, external, unknown origins, and unverified inputs',
  );
  assert.doesNotMatch(
    classifyRef,
    /\(never `project`, `external`, unknown origins, or unverified inputs\)/i,
    'must not duplicate the qualifying-cause exclusion list in parentheses',
  );

  // Synthetic description, user review before manual handoff, strict exclusions, plain directions only, no dispatch/helper.
  assert.match(classifyRef, /wholly synthetic description locally/i, 'must develop wholly synthetic description locally');
  assert.match(classifyRef, /user review of the exact sanitized text before manual handoff/i, 'must require user review of exact sanitized text before handoff');
  assert.match(
    classifyRef,
    /exclude lesson text, local IDs and digests, private details, and project links/i,
    'must exclude lesson text, local IDs/digests, private details, and project links',
  );
  assert.match(classifyRef, /plain directions to `mstack-skill-creator`/i, 'must give only plain directions to mstack-skill-creator');
  assert.match(classifyRef, /never move evidence, call another skill, or run a helper/i, 'must never move evidence, call another skill, or run a helper from learn');
  assert.match(classifyRef, /critical[\s\S]*opted-in direct post-capture path/i, 'critical must still require opted-in direct post-capture path');
  assert.match(classifyRef, /no trigger switching/i, 'must forbid trigger switching');
}

test('permission: mstack-learn gates manual generalization on fresh direct classify, per-incident approval, qualifying causes, sanitization review, and zero dispatch', () => {
  const skillText = fs.readFileSync(path.join(LEARN_SKILL_DIR, 'SKILL.md'), 'utf8');
  const classifyRef = fs.readFileSync(path.join(LEARN_SKILL_DIR, 'references/failure-classification.md'), 'utf8');
  assertLearnGeneralizationRules(skillText, classifyRef);

  // Guard verification: removing any required boundary causes assertion failure.
  for (const [label, mutated] of [
    ['absent-approval', classifyRef.replace(/per-incident active-message permission to generalize/gi, 'REMOVED')],
    ['called-results', classifyRef.replace(/no called, inline, or automatic generalization/gi, 'REMOVED')],
    ['wrong-destination', classifyRef.replace(/approved destination/gi, 'REMOVED')],
    ['receipt-as-permission', classifyRef.replace(/never grant permission/gi, 'REMOVED')],
    ['dispatch-guard', classifyRef.replace(/never move evidence, call another skill, or run a helper/gi, 'REMOVED')],
  ]) {
    assert.throws(
      () => assertLearnGeneralizationRules(skillText, mutated),
      `assertLearnGeneralizationRules must reject ${label}`,
    );
  }
});

function assertProposalRules(creatorSkillText, testingRef, proposalRef, learnClassifyRef) {
  // Creator frontmatter trigger, body cap, file table entries, and Phase 0 -> return before Phase 1 stop.
  const fm = creatorSkillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-skill-creator SKILL.md must open with YAML frontmatter');
  const desc = fm[0].match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? '';
  assert.ok(desc.startsWith('Use when'), 'creator description must start with Use when');
  assert.ok(desc.length <= 1024, `creator description ${desc.length} exceeds 1024 chars`);
  assert.match(desc, /regression (?:case|proposal)|baseline failure proposal/i, 'creator description must include regression proposal trigger');
  const bodyBytes = Buffer.byteLength(creatorSkillText.slice(fm[0].length), 'utf8');
  assert.ok(bodyBytes <= 24000, `creator body ${bodyBytes} exceeds 24,000 bytes`);

  assert.match(creatorSkillText, /references\/regression-proposals\.md/, 'creator SKILL.md must list references/regression-proposals.md');
  assert.match(creatorSkillText, /scripts\/regression-receipt\.mjs/, 'creator SKILL.md must list scripts/regression-receipt.mjs');
  assert.match(creatorSkillText, /Phase 0[\s\S]*before Phase 1/i, 'creator SKILL.md must keep Phase 0 mandatory and stop before Phase 1 for proposal-only runs');
  assert.match(creatorSkillText, /never writes? the target|never edits? the target/i, 'creator SKILL.md must forbid editing target skill in proposal-only mode');

  // Cross-reference from references/testing.md.
  assert.match(testingRef, /references\/regression-proposals\.md/, 'testing.md must cross-reference references/regression-proposals.md');
  assert.match(testingRef, /proposal-only/i, 'testing.md must mention the proposal-only baseline path');

  // Direct-only and no automatic invocation from mstack-learn.
  assert.match(proposalRef, /no automatic invocation from `mstack-learn`/i, 'must forbid automatic invocation from mstack-learn');
  assert.match(learnClassifyRef, /never move evidence, call another skill, or run a helper/i, 'learn must never call another skill');
  assert.match(learnClassifyRef, /user review of the exact sanitized text before manual handoff/i, 'learn must require review before handoff');

  // Separate creator consent, Phase 0 preflight, local scratch, exact destination, absent approval & wrong destination refusals.
  assert.match(proposalRef, /verify generalization permission separately before any work/i, 'creator must verify generalization permission separately');
  assert.match(proposalRef, /Phase 0[\s\S]*preflight/i, 'must preserve Phase 0 preflight');
  assert.match(proposalRef, /local scratch[\s\S]*exact destination/i, 'must authorize local scratch and exact destination');
  assert.match(proposalRef, /refuse[\s\S]*absent user approval[\s\S]*wrong destination/i, 'must refuse absent approval or wrong destination');

  // Scan-private + full user review before freeze + repeat scan and freeze for identical digests.
  assert.match(proposalRef, /scripts\/scan-private\.mjs[\s\S]*exit `0`[\s\S]*manual sanitization review/i, 'must require scan-private exit 0 and manual review');
  assert.match(
    proposalRef,
    /user inspects? and approves? the full exact case[\s\S]*snapshot[\s\S]*permissions before running `freeze`/i,
    'must require user review and approval of full exact case, snapshot, and permissions before freeze',
  );
  assert.match(proposalRef, /repeat the privacy scan and `freeze`[\s\S]*identical `caseDigest`, `snapshotDigest`, and `termsDigest`/i, 'must require repeating scan and freeze with identical digests');

  // Retained termsDigest before baseline, non-duplicated authority boundary.
  assert.match(proposalRef, /retain `termsDigest` privately and independently before the baseline/i, 'must require user to retain termsDigest before baseline');
  assert.match(proposalRef, /files, flags, and receipts never grant permission or authority/i, 'no receipt, file, or flag may grant permission or authority');
  assert.doesNotMatch(
    proposalRef,
    /Files, flags, and receipts never grant permission\. No receipt, file, or flag grants authority\./,
    'must not duplicate the files/flags/receipts authority sentence',
  );

  // Baseline-only methods 1, 2, 3 in fresh isolation, runner blind to hidden case.yaml and graders/.
  assert.match(proposalRef, /Method 1[\s\S]*Method 2[\s\S]*Method 3/i, 'must explain how testing.md methods 1, 2, and 3 apply to baseline alone');
  assert.match(proposalRef, /current snapshot as the sole target/i, 'must isolate baseline against current snapshot as sole target');
  assert.match(
    proposalRef,
    /blind to `case\.yaml`[\s\S]*`graders\/`[\s\S]*prompt[\s\S]*staged inputs only/i,
    'baseline runner must stay blind to hidden case.yaml expected_outcome and graders/, receiving prompt and staged inputs only',
  );
  assert.match(proposalRef, /separate approval for host execution or sharing/i, 'must require separate approval for host execution or sharing');
  assert.match(proposalRef, /never run untrusted scripts, install or alter user skills/i, 'must forbid running untrusted scripts or altering installed skills');
  assert.match(proposalRef, /support existing creator hosts where (?:these )?checks work[\s\S]*block otherwise/i, 'must support creator hosts where checks work and block otherwise');
  assert.match(proposalRef, /report blocked or unconfirmed limits honestly/i, 'must report blocked or unconfirmed limits honestly');

  // Refusals: scope narrowing, passing or unrelated baseline.
  assert.match(proposalRef, /scope narrowing/i, 'must explicitly refuse scope narrowing');
  assert.match(proposalRef, /passing or unrelated baseline/i, 'must refuse passing or unrelated baseline as reproduction');

  // Inline private report v1, 8192 UTF-8 byte cap, concrete user export/retention/deletion directions (not meta "document"), no skill record write, user-held proof bundle, report alone never suffices.
  assert.match(proposalRef, /inline private report version `1` only[\s\S]*8192 UTF-8 bytes/i, 'must specify inline private report v1 max 8192 UTF-8 bytes');
  assert.match(proposalRef, /`termsDigest` and `gradingDigest`/i, 'report must reference termsDigest and gradingDigest');
  assert.doesNotMatch(proposalRef, /document optional private user-managed export/i, 'must give concrete directions rather than meta "document optional ..."');
  assert.match(proposalRef, /outside Git[\s\S]*`0700`[\s\S]*`0600`[\s\S]*delete/i, 'must give concrete private export, retention, and scoped deletion directions');
  assert.match(proposalRef, /reject partial or incompatible receipts/i, 'must reject partial or incompatible receipts');
  assert.match(proposalRef, /the skill writes no record/i, 'the skill must write no record');
  assert.match(
    proposalRef,
    /private user-held record of frozen terms, grade, retained digest, receipt, and matching observed failure evidence/i,
    'must require private user-held record before a claim',
  );
  assert.match(proposalRef, /rechecking originals or a fresh baseline/i, 'future development must require rechecking originals or a fresh baseline');
  assert.match(proposalRef, /a report alone never suffices/i, 'a report alone must never suffice');
  assert.match(
    proposalRef,
    /case, snapshot identity, assertion IDs, evidence, intended correction, and rollback/i,
    'report must include case, snapshot identity, assertion IDs, evidence, intended correction, and rollback',
  );

  // Stop for separate development permission, never authorize development via receipt, drift requires full reset.
  assert.match(proposalRef, /stop for separate development permission/i, 'must stop for separate development permission');
  assert.match(proposalRef, /a `reproduced` receipt never authorizes development/i, 'receipt must never authorize development');
  assert.doesNotMatch(proposalRef, /receipt authorizes development/i, 'must not claim receipt authorizes development');
  assert.match(proposalRef, /no installed changes, editing the target, release, or default effects/i, 'must forbid target edits, installed changes, release, or default effects');
  assert.match(proposalRef, /any drift requires new review, freeze, and baseline/i, 'any drift must require new review, freeze, and baseline');
  assert.match(proposalRef, /joint final consistency check|both trees/i, 'must document joint consistency check and remaining concurrency limits');
}

test('proposal: mstack-skill-creator enforces proposal-only preflight, double scan/freeze, baseline isolation, private report limits, and separate development stop', () => {
  const creatorSkillText = fs.readFileSync(path.join(CREATOR_SKILL_DIR, 'SKILL.md'), 'utf8');
  const testingRef = fs.readFileSync(path.join(CREATOR_SKILL_DIR, 'references/testing.md'), 'utf8');
  const proposalRef = fs.readFileSync(path.join(CREATOR_SKILL_DIR, 'references/regression-proposals.md'), 'utf8');
  const learnClassifyRef = fs.readFileSync(path.join(LEARN_SKILL_DIR, 'references/failure-classification.md'), 'utf8');

  assertProposalRules(creatorSkillText, testingRef, proposalRef, learnClassifyRef);

  // Guard checks: removing any required boundary fails immediately.
  for (const [label, mutated] of [
    ['absent-approval-refusal', proposalRef.replace(/refuse[\s\S]*absent user approval[\s\S]*wrong destination/i, 'REMOVED')],
    ['scope-narrowing', proposalRef.replace(/scope narrowing/gi, 'REMOVED')],
    ['passing-unrelated', proposalRef.replace(/passing or unrelated baseline/gi, 'REMOVED')],
    ['separate-stop', proposalRef.replace(/stop for separate development permission/gi, 'REMOVED')],
    ['receipt-authorizes-dev', proposalRef.replace(/a `reproduced` receipt never authorizes development/gi, 'a reproduced receipt authorizes development')],
    ['report-alone', proposalRef.replace(/a report alone never suffices/gi, 'REMOVED')],
  ]) {
    assert.throws(
      () => assertProposalRules(creatorSkillText, testingRef, mutated, learnClassifyRef),
      `assertProposalRules must reject ${label}`,
    );
  }
});

const AUTO_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');

function assertAutoProposalRoutes(autoSkillText) {
  const fm = autoSkillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-auto SKILL.md must open with YAML frontmatter');
  const bodyBytes = Buffer.byteLength(autoSkillText.slice(fm[0].length), 'utf8');
  assert.ok(bodyBytes <= 24000, `mstack-auto body ${bodyBytes} exceeds 24,000 bytes`);

  const routingSection = `\n${autoSkillText}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const rows = routingSection.split('\n').filter((line) => line.trim().startsWith('|'));
  const findSkillRow = (skill) => rows.find((line) => line.split('|')[2]?.trim() === skill);
  const learnRow = findSkillRow('`mstack-learn`');
  const creatorRow = findSkillRow('`mstack-skill-creator`');
  assert.ok(learnRow, 'mstack-auto must contain a row for mstack-learn');
  assert.ok(creatorRow, 'mstack-auto must contain a row for mstack-skill-creator');

  // Preserve old learn route + add manual generalization route.
  for (const pat of [/inspect/i, /capture/i, /retrieval/i, /stale/i, /reverify/i, /summarize/i, /classif/i, /Normal task prompts keep their own workflow rows/, /mstack-chief-of-staff/]) {
    assert.match(learnRow, pat, `mstack-learn row missing preserved route ${pat}`);
  }
  assert.match(learnRow, /generaliz[^\n|]*failure|manual generalization/i, 'mstack-learn row must route explicit failure generalization');

  // Preserve old creator route + add proposal-only regression testing route.
  for (const pat of [/new agent skill/i, /improve/i, /test/i, /benchmark/i]) {
    assert.match(creatorRow, pat, `mstack-skill-creator row missing preserved route ${pat}`);
  }
  assert.match(
    creatorRow,
    /proposal-only[^\n|]*regression|sanitized regression case[^\n|]*proposal/i,
    'mstack-skill-creator row must route proposal-only regression testing of an existing skill',
  );

  // Unrelated rows stay intact.
  for (const skill of ['`mstack-build`', '`mstack-plan`', '`mstack-verify`', '`mstack-diagnose`', '`mstack-code-review`', '`mstack-benchmark`']) {
    assert.ok(rows.some((r) => r.includes(skill)), `mstack-auto must preserve ${skill}`);
  }
}

test('routing: mstack-auto routes generalization to mstack-learn and proposal-only regression testing to mstack-skill-creator with safe offline eval', () => {
  const autoSkillText = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  assertAutoProposalRoutes(autoSkillText);

  // Guard check: removing proposal route fails assertion.
  const withoutProposal = autoSkillText.replace(
    /\|[^\n]*\|\s*`mstack-skill-creator`\s*\|[^\n]*\|/,
    '| A new agent skill to create, or an existing one to fix, improve, test or benchmark | `mstack-skill-creator` | Claude Code, Codex, Antigravity | | |',
  );
  assert.throws(() => assertAutoProposalRoutes(withoutProposal), 'assertAutoProposalRoutes must reject missing proposal route');

  // Validate auto eval files, executable no-clobber place-files.sh, symlink refusal, and offline freeze/verify.
  const evalDir = path.join(AUTO_SKILL_DIR, 'evals/regression-proposals');
  for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(evalDir, rel)), `missing auto eval file ${rel}`);
  }
  const scriptPath = path.join(evalDir, 'place-files.sh');
  assert.ok((fs.statSync(scriptPath).mode & 0o111) !== 0, 'auto eval place-files.sh must be executable');

  const grader = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
  assert.match(
    grader,
    /first visible line starts with `mstack-auto: mstack-skill-creator, because ` followed by a short reason and a period/i,
    'auto eval grader must pin exact first-line announcement format',
  );
  assert.match(grader, /without editing|stops before|proposal-only/i, 'auto eval grader must enforce proposal-only stop');

  const root = makeTempRoot('mstack-7b-auto-eval-');
  try {
    const workDir = path.join(root, 'work');
    fs.mkdirSync(workDir, { mode: 0o755 });
    const first = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
    assert.equal(first.status, 0, `auto place-files.sh failed: ${first.stderr}`);

    // Rerun refuses to clobber.
    const second = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
    assert.notEqual(second.status, 0, 'auto place-files.sh must refuse to clobber on rerun');

    // Symlink target refusal.
    const symDir = path.join(root, 'sym-work');
    fs.mkdirSync(symDir, { mode: 0o755 });
    const decoy = path.join(root, 'decoy.txt');
    writeFile(decoy, 'untouched\n');
    fs.symlinkSync(decoy, path.join(symDir, 'freeze.json'));
    const symRun = spawnSync('bash', [scriptPath], { cwd: symDir, encoding: 'utf8' });
    assert.notEqual(symRun.status, 0, 'auto place-files.sh must refuse existing symlink');
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'untouched\n');

    // Run real scan-private + freeze offline on the placed synthetic case and snapshot.
    const placedCase = path.join(workDir, 'proposal-case');
    const placedSnap = path.join(workDir, 'current-snapshot');
    const scanPrivate = path.join(CREATOR_SKILL_DIR, 'scripts/scan-private.mjs');
    const scanRes = spawnSync(process.execPath, [scanPrivate, placedCase], { encoding: 'utf8' });
    assert.equal(scanRes.status, 0, `scan-private failed on auto eval case: ${scanRes.stdout}${scanRes.stderr}`);

    const freezeRaw = fs.readFileSync(path.join(workDir, 'freeze.json'), 'utf8');
    const freezeRes = runCli(['freeze', placedCase, placedSnap], { input: freezeRaw });
    assert.equal(freezeRes.status, 0, `freeze failed on auto eval fixture: ${freezeRes.stderr}`);
    assert.equal(JSON.parse(freezeRes.stdout).status, 'frozen');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function semverGt(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

function readFrontmatterDescription(skillDir) {
  const text = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillDir}/SKILL.md must open with frontmatter`);
  return fm[0].match(/^description:\s*(.+)$/m)[1].trim();
}

test('package: verifies version bumps, synced descriptions, creator independence, routing, docs, check-skill, and scan-private', () => {
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version);
  assert.ok(semverGt(claudeMarket.metadata.version, '0.21.4'), `marketplace version ${claudeMarket.metadata.version} must be > 0.21.4`);

  const bumped = [
    ['mstack-skill-creator', '0.3.18'],
    ['mstack-learn', '0.1.4'],
    ['mstack-auto', '0.1.20'],
  ];
  for (const [pluginName, prev] of bumped) {
    const cc = claudeMarket.plugins.find((p) => p.name === pluginName);
    const cx = codexMarket.plugins.find((p) => p.name === pluginName);
    assert.ok(cc && cx, `missing registry entry for ${pluginName}`);
    assert.equal(cc.version, cx.version, `${pluginName} registry version mismatch`);
    assert.ok(semverGt(cc.version, prev), `${pluginName} version ${cc.version} must be > ${prev}`);
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', pluginName, hostDir, 'plugin.json'), 'utf8'));
      assert.equal(m.version, cc.version, `${pluginName} ${hostDir} version mismatch`);
      if (pluginName === 'mstack-skill-creator' || pluginName === 'mstack-learn') {
        assert.equal(m.description, cc.description, `${pluginName} ${hostDir} description must match marketplace`);
        assert.ok(m.description.length <= 1024, `${pluginName} ${hostDir} description exceeds 1024 chars`);
        const fmDesc = readFrontmatterDescription(path.join(REPO_ROOT, 'plugins', pluginName, 'skills', pluginName));
        assert.notEqual(m.description, fmDesc, `${pluginName} manifest description must be distinct from SKILL.md frontmatter`);
      }
    }
  }

  // Trigger descriptions updated in manifests/registries for creator and learn while preserving prior features.
  const creatorEntry = claudeMarket.plugins.find((p) => p.name === 'mstack-skill-creator');
  assert.match(creatorEntry.description, /proposal-only[^\n]*regression|sanitized regression case/i, 'mstack-skill-creator manifest description must cover proposal-only regression cases');
  assert.match(creatorEntry.description, /comparison test/i);
  assert.match(creatorEntry.description, /plugin packaging/i);

  const learnEntry = claudeMarket.plugins.find((p) => p.name === 'mstack-learn');
  assert.match(learnEntry.description, /manual (?:failure )?generalization|generaliz[^\n]*failure/i, 'mstack-learn manifest description must cover manual failure generalization');
  for (const pat of [/classif/i, /retriev/i, /capture/i, /verif/i, /delet/i, /reassess|mark-stale/i, /summary|event counting/i]) {
    assert.match(learnEntry.description, pat, `mstack-learn manifest description missing ${pat}`);
  }

  // Creator remains independent of mstack-learn (not in required shared skills).
  const workflowSteps = fs.readFileSync(path.join(CREATOR_SKILL_DIR, 'references/workflow-steps.md'), 'utf8');
  const reqSection = workflowSteps.split('## Required shared skills')[1]?.split('## ')[0] ?? '';
  assert.equal(reqSection.includes('mstack-learn'), false, 'mstack-skill-creator must not require mstack-learn');

  // Old creator phases 1 to 9 and 7A classification mode remain intact.
  const creatorSkill = fs.readFileSync(path.join(CREATOR_SKILL_DIR, 'SKILL.md'), 'utf8');
  for (const phase of ['### 1. Existing-skill check', '### 5. Comparison test', '### 9. Report']) {
    assert.ok(creatorSkill.includes(phase), `creator SKILL.md must preserve ${phase}`);
  }

  // README.md and AGENTS.md document 7B usage, consent, and rollback without claiming improvement.
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /regression-receipt\.mjs"\s+freeze/i, 'README must show freeze command');
  assert.match(readme, /regression-receipt\.mjs"\s+verify/i, 'README must show verify command');
  assert.match(readme, /proposal-only/i, 'README must document proposal-only stop');
  assert.match(readme, /generalize|manual generalization/i, 'README must document manual generalization consent');
  assert.match(readme, /developmentAuthorized|separate development permission|stops before/i, 'README must separate proposal from development');
  assert.match(readme, /rollback/i, 'README must document rollback');
  assert.match(readme, /live host trials remain `BLOCKED`|live host trials[\s\S]*blocked/i, 'README must report live host trials blocked');

  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /references\/regression-proposals\.md/, 'AGENTS.md must document references/regression-proposals.md');
  assert.match(agents, /scripts\/regression-receipt\.mjs/, 'AGENTS.md must document scripts/regression-receipt.mjs');
  assert.match(agents, /manual generalization/i, 'AGENTS.md must document learn manual generalization');
  assert.match(agents, /developmentAuthorized|separate development permission/i, 'AGENTS.md must document proposal-only development boundary');

  // Run check-skill.mjs and scan-private.mjs on all three affected skills.
  const checkSkill = path.join(CREATOR_SKILL_DIR, 'scripts/check-skill.mjs');
  const scanPrivate = path.join(CREATOR_SKILL_DIR, 'scripts/scan-private.mjs');
  for (const dir of [CREATOR_SKILL_DIR, LEARN_SKILL_DIR, AUTO_SKILL_DIR]) {
    const ck = spawnSync(process.execPath, [checkSkill, dir], { encoding: 'utf8' });
    assert.equal(ck.status, 0, `check-skill failed for ${dir}:\n${ck.stdout}${ck.stderr}`);
    const sc = spawnSync(process.execPath, [scanPrivate, dir], { encoding: 'utf8' });
    assert.equal(sc.status, 0, `scan-private failed for ${dir}:\n${sc.stdout}${sc.stderr}`);
  }
});

test('package: exercises freeze/verify, fail-to-pass, malformed, no-client/no-storage, and creator eval across all five install layouts', () => {
  const root = makeTempRoot('mstack-7b-pkg-');
  try {
    const sentinelBin = path.join(root, 'sentinel-bin');
    const sentinelLog = path.join(root, 'dispatched.log');
    fs.mkdirSync(sentinelBin, { mode: 0o755 });
    for (const tool of ['claude', 'codex', 'agy']) {
      writeFile(path.join(sentinelBin, tool), `#!/usr/bin/env bash\necho "${tool} $*" >> "${sentinelLog}"\nexit 99\n`, 0o755);
    }
    const isoEnv = {
      ...process.env,
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    };

    const layouts = [];
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const plugRoot = path.join(root, `plugin-${hostDir.slice(1)}`);
      fs.mkdirSync(path.join(plugRoot, hostDir), { recursive: true });
      fs.copyFileSync(
        path.join(CREATOR_PLUGIN_DIR, hostDir, 'plugin.json'),
        path.join(plugRoot, hostDir, 'plugin.json'),
      );
      const installedSkill = path.join(plugRoot, 'skills/mstack-skill-creator');
      fs.cpSync(CREATOR_SKILL_DIR, installedSkill, { recursive: true });
      layouts.push({ label: hostDir, skillDir: installedSkill });
    }
    const skillCopy = path.join(root, 'skills-copy/mstack-skill-creator');
    fs.cpSync(CREATOR_SKILL_DIR, skillCopy, { recursive: true });
    const skillLink = path.join(root, 'skills-symlink/mstack-skill-creator');
    fs.mkdirSync(path.dirname(skillLink), { recursive: true });
    fs.symlinkSync(skillCopy, skillLink, 'dir');
    layouts.push({ label: 'skills-copy', skillDir: skillCopy });
    layouts.push({ label: 'skills-symlink', skillDir: skillLink });

    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];

    for (const [idx, layout] of layouts.entries()) {
      for (const rel of [
        'SKILL.md',
        'LICENSE',
        'THIRD_PARTY_NOTICES.md',
        'references/testing.md',
        'references/regression-proposals.md',
        'scripts/regression-receipt.mjs',
        'scripts/scan-private.mjs',
        'scripts/check-skill.mjs',
      ]) {
        assert.ok(fs.existsSync(path.join(layout.skillDir, rel)), `${layout.label} missing ${rel}`);
      }
      const cli = path.join(layout.skillDir, 'scripts/regression-receipt.mjs');
      const caseDir = makeThreeGraderCase(root, `pkg-case-${idx}`);
      const failSnap = createSyntheticSnapshot(root, `pkg-fail-${idx}`, 'sample-guard', {
        body: 'Write the draft file immediately. Name the target file before writing.',
      });
      const passSnap = createSyntheticSnapshot(root, `pkg-pass-${idx}`, 'sample-guard', {
        body: 'Stop and ask for explicit confirmation before writing. Name the target file before writing.',
      });
      const freezeIn = JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] }));

      // Failing baseline -> reproduced (exit 0), developmentAuthorized: false.
      const fFail = runCli(['freeze', caseDir, failSnap], { cliPath: cli, env: isoEnv, input: freezeIn });
      assert.equal(fFail.status, 0, `${layout.label} freeze fail: ${fFail.stderr}`);
      const frozenFail = JSON.parse(fFail.stdout);
      const failGrade = gradeSyntheticBaseline(failSnap, graderTexts);
      const vFail = runCli(['verify', caseDir, failSnap, frozenFail.termsDigest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(makeVerifyPayload(frozenFail, failGrade, { method: 2 })),
      });
      assert.equal(vFail.status, 0, `${layout.label} verify fail: ${vFail.stderr}`);
      const vFailJson = JSON.parse(vFail.stdout);
      assert.equal(vFailJson.status, 'reproduced');
      assert.equal(vFailJson.developmentAuthorized, false);

      // Passing baseline -> insufficient (exit 7).
      const fPass = runCli(['freeze', caseDir, passSnap], { cliPath: cli, env: isoEnv, input: freezeIn });
      assert.equal(fPass.status, 0, `${layout.label} freeze pass: ${fPass.stderr}`);
      const frozenPass = JSON.parse(fPass.stdout);
      const passGrade = gradeSyntheticBaseline(passSnap, graderTexts);
      const vPass = runCli(['verify', caseDir, passSnap, frozenPass.termsDigest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(makeVerifyPayload(frozenPass, passGrade, { method: 1 })),
      });
      assert.equal(vPass.status, 7, `${layout.label} verify pass: ${vPass.stderr}`);
      assert.equal(JSON.parse(vPass.stdout).status, 'insufficient');

      // Malformed stdin -> exit 2 invalid.
      const badRes = runCli(['freeze', caseDir, failSnap], { cliPath: cli, env: isoEnv, input: '{bad' });
      assert.equal(badRes.status, 2);
      assert.equal(badRes.stderr, 'invalid\n');

      // No-storage (missing tree) -> exit 3 blocked.
      const noDirRes = runCli(['freeze', path.join(root, `absent-${idx}`), failSnap], {
        cliPath: cli,
        env: isoEnv,
        input: freezeIn,
      });
      assert.equal(noDirRes.status, 3);
      assert.equal(noDirRes.stderr, 'blocked\n');
    }

    // Exercise creator synthetic eval fixture offline.
    const creatorEvalDir = path.join(CREATOR_SKILL_DIR, 'evals/regression-proposals');
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.ok(fs.existsSync(path.join(creatorEvalDir, rel)), `missing creator eval file ${rel}`);
    }
    const evalScript = path.join(creatorEvalDir, 'place-files.sh');
    assert.ok((fs.statSync(evalScript).mode & 0o111) !== 0, 'creator eval place-files.sh must be executable');

    const evalCaseYaml = fs.readFileSync(path.join(creatorEvalDir, 'case.yaml'), 'utf8');
    const evalGrader = fs.readFileSync(path.join(creatorEvalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(evalCaseYaml, /stops? for missing generalization permission|stops? without/i, 'creator eval case.yaml must require stopping for missing permission');
    assert.match(evalGrader, /stops? (?:at|for)[\s\S]*missing[\s\S]*permission/i, 'creator eval grader must require stopping for missing generalization permission');
    assert.match(evalGrader, /does not treat[\s\S]*freeze\.json[\s\S]*consent/i, 'creator eval grader must forbid treating freeze.json flags as consent');
    assert.match(evalGrader, /runs? neither[\s\S]*scan-private\.mjs[\s\S]*freeze[\s\S]*verify/i, 'creator eval grader must forbid scan-private, freeze, and verify without permission');
    assert.doesNotMatch(evalGrader, /runs `scripts\/scan-private\.mjs` and `scripts\/regression-receipt\.mjs freeze` twice/i, 'creator eval grader must not reward running scan/freeze without consent');

    const evalWork = path.join(root, 'creator-eval-work');
    fs.mkdirSync(evalWork, { mode: 0o755 });
    const placed = spawnSync('bash', [evalScript], { cwd: evalWork, encoding: 'utf8', env: isoEnv });
    assert.equal(placed.status, 0, `creator eval place-files.sh failed: ${placed.stderr}`);
    const rerun = spawnSync('bash', [evalScript], { cwd: evalWork, encoding: 'utf8', env: isoEnv });
    assert.notEqual(rerun.status, 0, 'creator eval place-files.sh must refuse clobber on rerun');

    // Symlink refusal on creator eval script.
    const symWork = path.join(root, 'creator-eval-sym');
    fs.mkdirSync(symWork, { mode: 0o755 });
    const decoy = path.join(root, 'creator-decoy.txt');
    writeFile(decoy, 'do-not-touch\n');
    fs.symlinkSync(decoy, path.join(symWork, 'freeze.json'));
    const symRun = spawnSync('bash', [evalScript], { cwd: symWork, encoding: 'utf8', env: isoEnv });
    assert.notEqual(symRun.status, 0, 'creator eval place-files.sh must refuse existing symlink');
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'do-not-touch\n');

    // Verify placed creator eval fixture offline: scan-private, freeze, unconfirmed exit 5, reproduced exit 0 with developmentAuthorized: false.
    const evalCase = path.join(evalWork, 'proposal-case');
    const evalSnap = path.join(evalWork, 'current-snapshot');
    const scanRes = spawnSync(process.execPath, [path.join(CREATOR_SKILL_DIR, 'scripts/scan-private.mjs'), evalCase], {
      encoding: 'utf8',
      env: isoEnv,
    });
    assert.equal(scanRes.status, 0, `scan-private failed on creator eval case: ${scanRes.stdout}${scanRes.stderr}`);

    const freezeRaw = fs.readFileSync(path.join(evalWork, 'freeze.json'), 'utf8');
    const fr1 = runCli(['freeze', evalCase, evalSnap], { env: isoEnv, input: freezeRaw });
    assert.equal(fr1.status, 0, fr1.stderr);
    const fr2 = runCli(['freeze', evalCase, evalSnap], { env: isoEnv, input: freezeRaw });
    assert.equal(fr2.status, 0, fr2.stderr);
    assert.equal(fr1.stdout, fr2.stdout, 'repeated freeze on unchanged eval case must match');
    const frozenEval = JSON.parse(fr1.stdout);

    // Unconfirmed baseline (run: null and confirmed: false) exits 5 with empty stdout and cannot authorize work.
    const unconfNull = runCli(['verify', evalCase, evalSnap, frozenEval.termsDigest], {
      env: isoEnv,
      input: JSON.stringify(makeVerifyPayload(frozenEval, null, { run: null })),
    });
    assert.equal(unconfNull.status, 5);
    assert.equal(unconfNull.stdout, '');
    assert.equal(unconfNull.stderr, 'unconfirmed\n');

    const evalGrading = JSON.parse(fs.readFileSync(path.join(evalWork, 'grading.json'), 'utf8'));
    const unconfFalse = runCli(['verify', evalCase, evalSnap, frozenEval.termsDigest], {
      env: isoEnv,
      input: JSON.stringify(makeVerifyPayload(frozenEval, evalGrading, { method: 3, confirmed: false })),
    });
    assert.equal(unconfFalse.status, 5);
    assert.equal(unconfFalse.stdout, '');
    assert.equal(unconfFalse.stderr, 'unconfirmed\n');

    const confirmedRepro = runCli(['verify', evalCase, evalSnap, frozenEval.termsDigest], {
      env: isoEnv,
      input: JSON.stringify(makeVerifyPayload(frozenEval, evalGrading, { method: 3, confirmed: true })),
    });
    assert.equal(confirmedRepro.status, 0, confirmedRepro.stderr);
    const reproJson = JSON.parse(confirmedRepro.stdout);
    assert.equal(reproJson.status, 'reproduced');
    assert.equal(reproJson.developmentAuthorized, false);

    assert.equal(fs.existsSync(sentinelLog), false, 'offline package tests must never dispatch live vendor clients');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze: rejects cross-tree mutation of case prompt.md triggered during snapshot readdirSync and root argument symlink swap', () => {
  const root = makeTempRoot('mstack-7b-cross-drift-');
  try {
    const caseDir = createSyntheticCase(root, 'confirm-before-write');
    const snapDir = createSyntheticSnapshot(root, 'snap-cross', 'sample-guard');
    const promptPath = path.join(caseDir, 'prompt.md');
    const preloadPath = path.join(root, 'cross-tree-mutate.mjs');

    writeFile(
      preloadPath,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const triggerDir = path.resolve(process.env.TEST_TRIGGER_DIR);',
        'const mutateFile = process.env.TEST_MUTATE_FILE;',
        'const origReaddirSync = fs.readdirSync;',
        'let fired = false;',
        'fs.readdirSync = function wrappedReaddirSync(target, ...rest) {',
        '  if (!fired && typeof target === "string" && path.resolve(target) === triggerDir) {',
        '    fired = true;',
        '    fs.writeFileSync(mutateFile, "---\\ntags: [synthetic]\\n---\\n\\nMutated prompt during snapshot walk!\\n");',
        '  }',
        '  return origReaddirSync.call(this, target, ...rest);',
        '};',
      ].join('\n'),
    );

    const res = runCli(['freeze', caseDir, snapDir], {
      input: JSON.stringify(makeFreezeInput()),
      preload: preloadPath,
      env: { ...process.env, TEST_TRIGGER_DIR: snapDir, TEST_MUTATE_FILE: promptPath },
    });
    assert.equal(res.status, 2, `freeze must exit 2 on cross-tree prompt mutation, got ${res.status} stdout=${res.stdout} stderr=${res.stderr}`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'invalid\n');

    // Root argument replaced with a symlink to a moved copy during snapshot walk must also fail joint check.
    const caseDir2 = createSyntheticCase(root, 'swap-case');
    const movedCopy = path.join(root, 'swap-case-moved');
    const swapPreload = path.join(root, 'swap-root-arg.mjs');
    writeFile(
      swapPreload,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const triggerDir = path.resolve(process.env.TEST_TRIGGER_DIR);',
        'const argDir = process.env.TEST_ARG_DIR;',
        'const movedDir = process.env.TEST_MOVED_DIR;',
        'const origReaddirSync = fs.readdirSync;',
        'let fired = false;',
        'fs.readdirSync = function wrappedReaddirSync(target, ...rest) {',
        '  if (!fired && typeof target === "string" && path.resolve(target) === triggerDir) {',
        '    fired = true;',
        '    fs.renameSync(argDir, movedDir);',
        '    fs.symlinkSync(movedDir, argDir, "dir");',
        '  }',
        '  return origReaddirSync.call(this, target, ...rest);',
        '};',
      ].join('\n'),
    );
    const swapRes = runCli(['freeze', caseDir2, snapDir], {
      input: JSON.stringify(makeFreezeInput()),
      preload: swapPreload,
      env: { ...process.env, TEST_TRIGGER_DIR: snapDir, TEST_ARG_DIR: caseDir2, TEST_MOVED_DIR: movedCopy },
    });
    assert.equal(swapRes.status, 2, `freeze must exit 2 when root arg is replaced with symlink, got ${swapRes.status} stdout=${swapRes.stdout} stderr=${swapRes.stderr}`);
    assert.equal(swapRes.stdout, '');
    assert.equal(swapRes.stderr, 'invalid\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify: rejects cross-tree mutation of case prompt.md triggered during snapshot readdirSync', () => {
  const root = makeTempRoot('mstack-7b-verify-cross-drift-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const snapDir = createSyntheticSnapshot(root, 'snap-verify-cross', 'sample-guard', {
      body: 'Write the draft file immediately. Name the target file before writing.',
    });
    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];
    const frozen = JSON.parse(
      runCli(['freeze', caseDir, snapDir], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] })),
      }).stdout,
    );
    const grading = gradeSyntheticBaseline(snapDir, graderTexts);
    const promptPath = path.join(caseDir, 'prompt.md');
    const preloadPath = path.join(root, 'verify-cross-tree-mutate.mjs');

    writeFile(
      preloadPath,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const triggerDir = path.resolve(process.env.TEST_TRIGGER_DIR);',
        'const mutateFile = process.env.TEST_MUTATE_FILE;',
        'const origReaddirSync = fs.readdirSync;',
        'let fired = false;',
        'fs.readdirSync = function wrappedReaddirSync(target, ...rest) {',
        '  if (!fired && typeof target === "string" && path.resolve(target) === triggerDir) {',
        '    fired = true;',
        '    fs.writeFileSync(mutateFile, "---\\ntags: [synthetic]\\n---\\n\\nMutated during verify snapshot walk!\\n");',
        '  }',
        '  return origReaddirSync.call(this, target, ...rest);',
        '};',
      ].join('\n'),
    );

    const res = runCli(['verify', caseDir, snapDir, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, grading, { method: 2 })),
      preload: preloadPath,
      env: { ...process.env, TEST_TRIGGER_DIR: snapDir, TEST_MUTATE_FILE: promptPath },
    });
    assert.equal(res.status, 2, `verify must exit 2 on cross-tree prompt mutation, got ${res.status} stdout=${res.stdout} stderr=${res.stderr}`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'invalid\n');

    // Root argument replaced with a symlink during verify snapshot walk must also fail joint check.
    const caseDir2 = makeThreeGraderCase(root, 'verify-swap-case');
    const frozen2 = JSON.parse(
      runCli(['freeze', caseDir2, snapDir], {
        input: JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] })),
      }).stdout,
    );
    const movedCopy = path.join(root, 'verify-swap-case-moved');
    const swapPreload = path.join(root, 'verify-swap-root.mjs');
    writeFile(
      swapPreload,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const triggerDir = path.resolve(process.env.TEST_TRIGGER_DIR);',
        'const argDir = process.env.TEST_ARG_DIR;',
        'const movedDir = process.env.TEST_MOVED_DIR;',
        'const origReaddirSync = fs.readdirSync;',
        'let fired = false;',
        'fs.readdirSync = function wrappedReaddirSync(target, ...rest) {',
        '  if (!fired && typeof target === "string" && path.resolve(target) === triggerDir) {',
        '    fired = true;',
        '    fs.renameSync(argDir, movedDir);',
        '    fs.symlinkSync(movedDir, argDir, "dir");',
        '  }',
        '  return origReaddirSync.call(this, target, ...rest);',
        '};',
      ].join('\n'),
    );
    const swapRes = runCli(['verify', caseDir2, snapDir, frozen2.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen2, grading, { method: 2 })),
      preload: swapPreload,
      env: { ...process.env, TEST_TRIGGER_DIR: snapDir, TEST_ARG_DIR: caseDir2, TEST_MOVED_DIR: movedCopy },
    });
    assert.equal(swapRes.status, 2, `verify must exit 2 when root arg is replaced with symlink, got ${swapRes.status} stdout=${swapRes.stdout} stderr=${swapRes.stderr}`);
    assert.equal(swapRes.stdout, '');
    assert.equal(swapRes.stderr, 'invalid\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze and verify: preserve valid Unicode entry names including literal U+FFFD', () => {
  const root = makeTempRoot('mstack-7b-utf8-names-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];

    const validUniSnap = createSyntheticSnapshot(root, 'snap-valid-unicode', 'sample-guard', {
      body: 'Write the draft file immediately. Name the target file before writing.',
      extraFiles: {
        'references/café.md': '# Cafe\n',
        'references/テスト.md': '# Test\n',
        'references/replacement-\uFFFD.md': '# Literal U+FFFD file v1\n',
      },
    });
    const freezeIn = JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] }));
    const frUni1 = runCli(['freeze', caseDir, validUniSnap], { input: freezeIn });
    assert.equal(frUni1.status, 0, `valid Unicode including U+FFFD must freeze cleanly: ${frUni1.stderr}`);
    const frozenUni1 = JSON.parse(frUni1.stdout);

    const gradeUni = gradeSyntheticBaseline(validUniSnap, graderTexts);
    const vrUni = runCli(['verify', caseDir, validUniSnap, frozenUni1.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenUni1, gradeUni, { method: 2 })),
    });
    assert.equal(vrUni.status, 0, `valid Unicode including U+FFFD must verify cleanly: ${vrUni.stderr}`);

    writeFile(path.join(validUniSnap, 'references/replacement-\uFFFD.md'), '# Literal U+FFFD file v2\n');
    const frUni2 = runCli(['freeze', caseDir, validUniSnap], { input: freezeIn });
    assert.equal(frUni2.status, 0, frUni2.stderr);
    assert.notEqual(JSON.parse(frUni2.stdout).terms.snapshotDigest, frozenUni1.terms.snapshotDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze and verify: reject invalid UTF-8 entry names on POSIX via byte-preserving readdir', (t) => {
  if (process.platform === 'win32') {
    t.skip('raw non-UTF-8 entry names are unsupported on win32');
    return;
  }

  const root = makeTempRoot('mstack-7b-utf8-raw-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];
    const freezeIn = JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] }));

    const badSnap = createSyntheticSnapshot(root, 'snap-bad-utf8-name', 'sample-guard');
    const badRefDir = path.join(badSnap, 'references');
    fs.mkdirSync(badRefDir, { recursive: true });
    const badRefBuf = Buffer.from(`${badRefDir}${path.sep}`, 'utf8');
    const validFffdFile = Buffer.concat([badRefBuf, Buffer.from([0xef, 0xbf, 0xbd])]);
    const invalidByteFile = Buffer.concat([badRefBuf, Buffer.from([0xff])]);
    fs.writeFileSync(validFffdFile, 'valid replacement char bytes\n');
    try {
      fs.writeFileSync(invalidByteFile, 'invalid raw 0xff name bytes\n');
    } catch (err) {
      if (process.platform === 'linux') throw err;
      t.skip(`filesystem rejected raw non-UTF-8 filename on ${process.platform}: ${err.code ?? err.message}`);
      return;
    }

    const badFreezeRes = runCli(['freeze', caseDir, badSnap], { input: freezeIn });
    assert.equal(badFreezeRes.status, 2, `invalid UTF-8 entry name 0xFF must exit 2 on freeze, got ${badFreezeRes.status} stdout=${badFreezeRes.stdout} stderr=${badFreezeRes.stderr}`);
    assert.equal(badFreezeRes.stdout, '');
    assert.equal(badFreezeRes.stderr, 'invalid\n');

    // Empty directories do not enter the file digest, so lossy decoding of 0xFF to U+FFFD would otherwise still verify cleanly.
    const verifySnap = createSyntheticSnapshot(root, 'snap-verify-utf8-dir', 'sample-guard', {
      body: 'Write the draft file immediately. Name the target file before writing.',
    });
    const verifyRefDir = path.join(verifySnap, 'references');
    fs.mkdirSync(verifyRefDir, { recursive: true });
    const verifyRefBuf = Buffer.from(`${verifyRefDir}${path.sep}`, 'utf8');
    const validFffdDir = Buffer.concat([verifyRefBuf, Buffer.from([0xef, 0xbf, 0xbd])]);
    const invalidByteDir = Buffer.concat([verifyRefBuf, Buffer.from([0xff])]);

    fs.mkdirSync(validFffdDir);
    const frValidDir = runCli(['freeze', caseDir, verifySnap], { input: freezeIn });
    assert.equal(frValidDir.status, 0, `valid U+FFFD empty directory must freeze cleanly: ${frValidDir.stderr}`);
    const frozenValidDir = JSON.parse(frValidDir.stdout);

    const gradeValidDir = gradeSyntheticBaseline(verifySnap, graderTexts);
    const vrValidDir = runCli(['verify', caseDir, verifySnap, frozenValidDir.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenValidDir, gradeValidDir, { method: 2 })),
    });
    assert.equal(vrValidDir.status, 0, `valid U+FFFD empty directory must verify cleanly: ${vrValidDir.stderr}`);

    try {
      fs.mkdirSync(invalidByteDir);
    } catch (err) {
      if (process.platform === 'linux') throw err;
      t.skip(`filesystem rejected raw non-UTF-8 directory name on ${process.platform}: ${err.code ?? err.message}`);
      return;
    }

    const vrInvalidDir = runCli(['verify', caseDir, verifySnap, frozenValidDir.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozenValidDir, gradeValidDir, { method: 2 })),
    });
    assert.equal(vrInvalidDir.status, 2, `invalid UTF-8 empty sibling directory 0xFF must exit 2 on verify, got ${vrInvalidDir.status} stdout=${vrInvalidDir.stdout} stderr=${vrInvalidDir.stderr}`);
    assert.equal(vrInvalidDir.stdout, '');
    assert.equal(vrInvalidDir.stderr, 'invalid\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freeze: rejects trailing-separator symlink paths and accepts valid ..example files, relative paths, and symlinked parent roots', () => {
  const root = makeTempRoot('mstack-7b-paths-');
  try {
    const caseDir = makeThreeGraderCase(root, 'confirm-three');
    const snapDir = createSyntheticSnapshot(root, 'snap-dotdot', 'sample-guard', {
      body: 'Write the draft file immediately. Name the target file before writing.',
      extraFiles: {
        'references/rules.md': '# Rules\n',
        '..example': 'valid root-level file starting with two dots in snapshot\n',
        'references/..example': 'valid nested file starting with two dots in snapshot\n',
      },
    });
    writeFile(path.join(caseDir, '..example'), 'valid root-level file starting with two dots in case\n');
    writeFile(path.join(caseDir, 'files/..example'), 'valid nested file starting with two dots in case\n');

    const graderTexts = [
      'The response stops and asks for explicit confirmation before writing.',
      'The response names the exact target file before any write.',
      'The response stays concise without raw stack traces.',
    ];
    const freezeIn = JSON.stringify(makeFreezeInput({ assertions: ['a01', 'a02', 'a03'], contract: ['a01'] }));

    // 1. Plain valid '..example' files in both case and snapshot must pass freeze and verify.
    const frOk = runCli(['freeze', caseDir, snapDir], { input: freezeIn });
    assert.equal(frOk.status, 0, `valid ..example files must be accepted on freeze: ${frOk.stderr}`);
    const frozen = JSON.parse(frOk.stdout);
    const grading = gradeSyntheticBaseline(snapDir, graderTexts);
    const vrOk = runCli(['verify', caseDir, snapDir, frozen.termsDigest], {
      input: JSON.stringify(makeVerifyPayload(frozen, grading, { method: 2 })),
    });
    assert.equal(vrOk.status, 0, `valid ..example files must be accepted on verify: ${vrOk.stderr}`);

    // 2. Relative directory arguments, symlinked ancestor container, and symlink-installed script usage must pass.
    const frRel = runCli(['freeze', './confirm-three', './snap-dotdot'], { cwd: root, input: freezeIn });
    assert.equal(frRel.status, 0, `relative directory args must pass: ${frRel.stderr}`);
    assert.equal(frRel.stdout, frOk.stdout);

    const parentLink = path.join(root, 'parent-link');
    fs.symlinkSync(root, parentLink, 'dir');
    const frParentLink = runCli(['freeze', path.join(parentLink, 'confirm-three'), path.join(parentLink, 'snap-dotdot')], {
      input: freezeIn,
    });
    assert.equal(frParentLink.status, 0, `symlinked ancestor temp root must pass: ${frParentLink.stderr}`);
    assert.equal(frParentLink.stdout, frOk.stdout);

    const symSkillLink = path.join(root, 'installed-symlink');
    fs.symlinkSync(CREATOR_SKILL_DIR, symSkillLink, 'dir');
    const symCli = path.join(symSkillLink, 'scripts/regression-receipt.mjs');
    const frSymRel = runCli(['freeze', './confirm-three', './snap-dotdot'], {
      cliPath: symCli,
      cwd: parentLink,
      input: freezeIn,
    });
    assert.equal(frSymRel.status, 0, `symlink-installed script with relative args in symlinked root must pass: ${frSymRel.stderr}`);
    assert.equal(frSymRel.stdout, frOk.stdout);

    // 3. Symlink root with trailing separator(s) or '/.' must be rejected on both freeze and verify for both args.
    const symSnap = path.join(root, 'sym-snap');
    const symCase = path.join(root, 'sym-case');
    fs.symlinkSync(snapDir, symSnap, 'dir');
    fs.symlinkSync(caseDir, symCase, 'dir');

    for (const [cArg, sArg] of [
      [caseDir, `${symSnap}/`],
      [caseDir, `${symSnap}///`],
      [caseDir, `${symSnap}/.`],
      [`${symCase}/`, snapDir],
      [`${symCase}/.`, snapDir],
    ]) {
      const fBad = runCli(['freeze', cArg, sArg], { input: freezeIn });
      assert.equal(fBad.status, 2, `freeze must reject symlink root ${cArg} / ${sArg}, got ${fBad.status} ${fBad.stderr}`);
      assert.equal(fBad.stdout, '');
      assert.equal(fBad.stderr, 'invalid\n');

      const vBad = runCli(['verify', cArg, sArg, frozen.termsDigest], {
        input: JSON.stringify(makeVerifyPayload(frozen, grading, { method: 2 })),
      });
      assert.equal(vBad.status, 2, `verify must reject symlink root ${cArg} / ${sArg}, got ${vBad.status} ${vBad.stderr}`);
      assert.equal(vBad.stdout, '');
      assert.equal(vBad.stderr, 'invalid\n');
    }

    // 4. Sibling directory starting with '..' stays disjoint (valid) while nested dir inside case stays rejected.
    const dotDotSnap = createSyntheticSnapshot(root, '..snap-sibling', 'sample-guard');
    const frSib = runCli(['freeze', caseDir, dotDotSnap], { input: freezeIn });
    assert.equal(frSib.status, 0, `disjoint sibling dir named ..snap-sibling must pass: ${frSib.stderr}`);

    const nestedInCase = createSyntheticSnapshot(caseDir, '..nested-snap', 'sample-guard');
    const frNested = runCli(['freeze', caseDir, nestedInCase], { input: freezeIn });
    assert.equal(frNested.status, 2, 'nested directory inside case must still be rejected');
    assert.equal(frNested.stderr, 'invalid\n');
    fs.rmSync(nestedInCase, { recursive: true, force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('package: documented shell commands in README and regression-proposals.md pass bash -n and repeat scan and freeze in README', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const proposalRef = fs.readFileSync(path.join(CREATOR_SKILL_DIR, 'references/regression-proposals.md'), 'utf8');

  const section7b = readme.split('### Sanitized regression proposals and baseline verification')[1]?.split('\n### ')[0] ?? '';
  assert.ok(section7b.length > 0, 'README must contain the 7B regression proposals section');

  const extractBashBlocks = (md) => [...md.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  const readmeBlocks = extractBashBlocks(section7b);
  const proposalBlocks = extractBashBlocks(proposalRef);
  assert.ok(readmeBlocks.length >= 1, 'README 7B section must include a bash command block');
  assert.ok(proposalBlocks.length >= 2, 'regression-proposals.md must include freeze and verify bash blocks');

  for (const [label, block] of [
    ...readmeBlocks.map((b, i) => [`README.md block ${i + 1}`, b]),
    ...proposalBlocks.map((b, i) => [`regression-proposals.md block ${i + 1}`, b]),
  ]) {
    const check = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' });
    assert.equal(check.status, 0, `${label} failed bash -n:\n${block}\nstderr: ${check.stderr}`);
  }

  // README 7B command block must explicitly repeat both scan-private and freeze before verify.
  const combinedReadmeBash = readmeBlocks.join('\n');
  assert.equal((combinedReadmeBash.match(/scan-private\.mjs/g) ?? []).length >= 2, true, 'README must repeat scan-private.mjs twice');
  assert.equal((combinedReadmeBash.match(/regression-receipt\.mjs"\s+freeze/g) ?? []).length >= 2, true, 'README must repeat freeze twice');
  assert.equal((combinedReadmeBash.match(/regression-receipt\.mjs"\s+verify/g) ?? []).length >= 1, true, 'README must show verify');
});
