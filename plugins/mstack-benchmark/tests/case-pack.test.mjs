import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_CASES_ROOT,
  BUILTIN_HISTORICAL_ROOT,
  loadCase,
  reviewFiles
} from '../skills/mstack-benchmark/scripts/case-pack.mjs';
import { InputError } from '../skills/mstack-benchmark/scripts/validate-input.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const SKILL_DIR = fs.realpathSync(path.resolve(HERE, '../skills/mstack-benchmark'));
const ORIGINAL_CASES_DIR = path.join(SKILL_DIR, 'cases');
const HISTORICAL_CASES_DIR = path.join(SKILL_DIR, 'historical');

const ORIGINAL_IDS = [
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
];

const HISTORICAL_IDS = [
  '06-pool',
  '07-round',
  '08-inventory',
  '09-copy',
  '10-phase'
];

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function writeLocalCase(rootDir, caseId, overrides = {}) {
  const caseDir = path.join(rootDir, caseId);
  fs.mkdirSync(path.join(caseDir, 'before'), { recursive: true });

  const caseJson =
    overrides.caseJson !== undefined
      ? overrides.caseJson
      : JSON.stringify(
          {
            schemaVersion: 1,
            caseId,
            caseVersion: 1,
            title: 'Local synthetic case',
            task: 'Review change.diff against before/index.mjs for regressions.'
          },
          null,
          2
        ) + '\n';

  const beforeSource =
    overrides.beforeSource !== undefined
      ? overrides.beforeSource
      : 'export function run(value) {\n  return value + 1;\n}\n';

  const diffSource =
    overrides.diffSource !== undefined
      ? overrides.diffSource
      : [
          'diff --git before/index.mjs after/index.mjs',
          'index 1111111..2222222 100644',
          '--- before/index.mjs',
          '+++ after/index.mjs',
          '@@ -1,3 +1,3 @@',
          ' export function run(value) {',
          '-  return value + 1;',
          '+  return value + 2;',
          ' }',
          ''
        ].join('\n');

  const referenceJson =
    overrides.referenceJson !== undefined
      ? overrides.referenceJson
      : JSON.stringify(
          {
            schemaVersion: 1,
            caseId,
            caseVersion: 1,
            defects: [
              {
                id: 'D1',
                severity: 'high',
                location: 'index.mjs:2',
                trigger: '1',
                expected: '2',
                observed: '3'
              }
            ]
          },
          null,
          2
        ) + '\n';

  fs.writeFileSync(path.join(caseDir, 'case.json'), caseJson);
  fs.writeFileSync(path.join(caseDir, 'before', 'index.mjs'), beforeSource);
  fs.writeFileSync(path.join(caseDir, 'change.diff'), diffSource);
  fs.writeFileSync(path.join(caseDir, 'reference.json'), referenceJson);

  return caseDir;
}

test('Validate and isolate case inputs', () => {
  // 1. Accept all five original cases and all five historical cases via resolved built-in roots.
  assert.equal(BUILTIN_CASES_ROOT, ORIGINAL_CASES_DIR);
  assert.equal(BUILTIN_HISTORICAL_ROOT, HISTORICAL_CASES_DIR);

  for (const id of ORIGINAL_IDS) {
    const loaded = loadCase(BUILTIN_CASES_ROOT, id);
    assert.equal(loaded.schemaVersion, 1);
    assert.equal(loaded.caseId, id);
    assert.equal(loaded.caseVersion, 1);
    assert.match(loaded.digest, /^[0-9a-f]{64}$/);
    assert.match(loaded.reviewDigest, /^[0-9a-f]{64}$/);
    assert.notEqual(loaded.digest, loaded.reviewDigest);

    const files = reviewFiles(loaded);
    assert.ok(files instanceof Map);
    assert.equal(files.size, 2);
    assert.deepEqual([...files.keys()], ['before/index.mjs', 'change.diff']);
    assert.ok(Buffer.isBuffer(files.get('before/index.mjs')));
    assert.ok(Buffer.isBuffer(files.get('change.diff')));
  }

  for (const id of HISTORICAL_IDS) {
    const loaded = loadCase(BUILTIN_HISTORICAL_ROOT, id);
    assert.equal(loaded.schemaVersion, 1);
    assert.equal(loaded.caseId, id);
    assert.equal(loaded.caseVersion, 1);
    assert.equal(loaded.reference.defects.length, 1);
    assert.equal(loaded.reference.defects[0].id, 'D1');

    const files = reviewFiles(loaded);
    assert.ok(files instanceof Map);
    assert.equal(files.size, 2);
    assert.deepEqual([...files.keys()], ['before/index.mjs', 'change.diff']);
  }

  // 2. Accept a private temporary local case and verify canonical digest, isolation and snapshot behavior.
  const rawTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-case-pack-'));
  const tmpDir = fs.realpathSync(rawTmpDir);
  try {
    const localRoot = path.join(tmpDir, 'local-cases');
    const localId = 'local-01';
    const localDir = writeLocalCase(localRoot, localId);

    // Plant auxiliary files and a probe with a side effect that must never execute or leak.
    const probeSentinel = path.join(tmpDir, 'probe-ran.txt');
    fs.mkdirSync(path.join(localDir, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(localDir, 'tests', 'probes.mjs'),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(probeSentinel)}, 'ran');\n`,
      'utf8'
    );
    fs.mkdirSync(path.join(localDir, 'after'), { recursive: true });
    fs.writeFileSync(path.join(localDir, 'after', 'index.mjs'), 'export function run(v) { return v + 2; }\n', 'utf8');
    fs.writeFileSync(path.join(localDir, 'results.json'), '{"leaked":true}\n', 'utf8');
    fs.writeFileSync(path.join(localDir, 'hints.txt'), 'secret task hint\n', 'utf8');

    const baseline = loadCase(localRoot, localId);
    assert.equal(fs.existsSync(probeSentinel), false, 'loadCase must never execute probes');

    // Canonical digest formula check.
    const expectedAllDigest = sha256(
      JSON.stringify([
        ['before/index.mjs', sha256(fs.readFileSync(path.join(localDir, 'before', 'index.mjs')))],
        ['case.json', sha256(fs.readFileSync(path.join(localDir, 'case.json')))],
        ['change.diff', sha256(fs.readFileSync(path.join(localDir, 'change.diff')))],
        ['reference.json', sha256(fs.readFileSync(path.join(localDir, 'reference.json')))]
      ])
    );
    const expectedReviewDigest = sha256(
      JSON.stringify([
        ['before/index.mjs', sha256(fs.readFileSync(path.join(localDir, 'before', 'index.mjs')))],
        ['change.diff', sha256(fs.readFileSync(path.join(localDir, 'change.diff')))]
      ])
    );
    assert.equal(baseline.digest, expectedAllDigest);
    assert.equal(baseline.reviewDigest, expectedReviewDigest);

    // reviewFiles emits strictly the two reviewer files and nothing else.
    const isolatedFiles = reviewFiles(baseline);
    assert.equal(isolatedFiles.size, 2);
    assert.deepEqual([...isolatedFiles.keys()], ['before/index.mjs', 'change.diff']);
    assert.equal(isolatedFiles.has('case.json'), false);
    assert.equal(isolatedFiles.has('reference.json'), false);
    assert.equal(isolatedFiles.has('tests/probes.mjs'), false);
    assert.equal(isolatedFiles.has('after/index.mjs'), false);
    assert.equal(isolatedFiles.has('results.json'), false);
    assert.equal(isolatedFiles.has('hints.txt'), false);

    // Mutating returned Buffer or deleting files on disk must not affect the in-memory snapshot.
    const originalBeforeBytes = Buffer.from(isolatedFiles.get('before/index.mjs'));
    isolatedFiles.get('before/index.mjs').fill(0x58);
    assert.equal(
      Buffer.compare(reviewFiles(baseline).get('before/index.mjs'), originalBeforeBytes),
      0,
      'reviewFiles must return defensive Buffer copies'
    );

    // Alter each of the four files independently and prove digest detects every single change.
    const alteredRoot = path.join(tmpDir, 'altered');
    const caseJsonAlt = writeLocalCase(alteredRoot, 'alt-case-json');
    const baseAlt = loadCase(alteredRoot, 'alt-case-json');

    // (a) Modify case.json
    const metaObj = JSON.parse(fs.readFileSync(path.join(caseJsonAlt, 'case.json'), 'utf8'));
    metaObj.title = 'Modified title';
    fs.writeFileSync(path.join(caseJsonAlt, 'case.json'), `${JSON.stringify(metaObj, null, 2)}\n`);
    const afterCaseJsonEdit = loadCase(alteredRoot, 'alt-case-json');
    assert.notEqual(afterCaseJsonEdit.digest, baseAlt.digest, 'modifying case.json must change digest');
    assert.equal(afterCaseJsonEdit.reviewDigest, baseAlt.reviewDigest, 'modifying case.json alone must not change reviewDigest');

    // (b) Modify before/index.mjs
    const beforeAlt = writeLocalCase(alteredRoot, 'alt-before');
    const beforeBase = loadCase(alteredRoot, 'alt-before');
    fs.appendFileSync(path.join(beforeAlt, 'before', 'index.mjs'), '// revision\n');
    const afterBeforeEdit = loadCase(alteredRoot, 'alt-before');
    assert.notEqual(afterBeforeEdit.digest, beforeBase.digest, 'modifying before/index.mjs must change digest');
    assert.notEqual(afterBeforeEdit.reviewDigest, beforeBase.reviewDigest, 'modifying before/index.mjs must change reviewDigest');

    // (c) Modify change.diff
    const diffAlt = writeLocalCase(alteredRoot, 'alt-diff');
    const diffBase = loadCase(alteredRoot, 'alt-diff');
    fs.appendFileSync(path.join(diffAlt, 'change.diff'), '\n');
    const afterDiffEdit = loadCase(alteredRoot, 'alt-diff');
    assert.notEqual(afterDiffEdit.digest, diffBase.digest, 'modifying change.diff must change digest');
    assert.notEqual(afterDiffEdit.reviewDigest, diffBase.reviewDigest, 'modifying change.diff must change reviewDigest');

    // (d) Modify reference.json
    const refAlt = writeLocalCase(alteredRoot, 'alt-ref');
    const refBase = loadCase(alteredRoot, 'alt-ref');
    const refObj = JSON.parse(fs.readFileSync(path.join(refAlt, 'reference.json'), 'utf8'));
    refObj.defects[0].severity = 'critical';
    fs.writeFileSync(path.join(refAlt, 'reference.json'), `${JSON.stringify(refObj, null, 2)}\n`);
    const afterRefEdit = loadCase(alteredRoot, 'alt-ref');
    assert.notEqual(afterRefEdit.digest, refBase.digest, 'modifying reference.json must change digest');
    assert.equal(afterRefEdit.reviewDigest, refBase.reviewDigest, 'modifying reference.json alone must not change reviewDigest');

    // Renamed duplicate detection: different ID, identical review files -> different digest, identical reviewDigest.
    writeLocalCase(alteredRoot, 'renamed-copy');
    const renamed = loadCase(alteredRoot, 'renamed-copy');
    assert.notEqual(renamed.digest, baseline.digest);
    assert.equal(renamed.reviewDigest, baseline.reviewDigest);

    // Deleting source directory after loadCase leaves in-memory snapshot intact.
    fs.rmSync(localDir, { recursive: true, force: true });
    assert.equal(Buffer.compare(reviewFiles(baseline).get('before/index.mjs'), originalBeforeBytes), 0);

    // 3. Reject path traversal and bad IDs.
    for (const badId of ['..', '.', '../01-boundary-conditions', 'a/b', 'a\\b', 'id\0bad', '', 'bad id']) {
      assert.throws(
        () => loadCase(ORIGINAL_CASES_DIR, badId),
        (err) => err instanceof InputError,
        `expected traversal/bad id "${badId}" to be rejected`
      );
    }

    // 4. Reject symlinks in every component (root, case dir, before dir, and each of the four files).
    const outsideFile = path.join(tmpDir, 'outside.txt');
    fs.writeFileSync(outsideFile, 'export function run() { return 0; }\n', 'utf8');

    const realCasesRoot = path.join(tmpDir, 'real-root');
    writeLocalCase(realCasesRoot, 'valid-target');
    const symlinkRoot = path.join(tmpDir, 'symlink-root');
    fs.symlinkSync(realCasesRoot, symlinkRoot);
    assert.throws(
      () => loadCase(symlinkRoot, 'valid-target'),
      (err) => err instanceof InputError,
      'symlink root must be rejected'
    );

    const realParent = path.join(tmpDir, 'real-parent');
    const nestedRoot = path.join(realParent, 'nested-cases');
    writeLocalCase(nestedRoot, 'nested-target');
    const symlinkAncestor = path.join(tmpDir, 'symlink-ancestor');
    fs.symlinkSync(realParent, symlinkAncestor);
    assert.throws(
      () => loadCase(path.join(symlinkAncestor, 'nested-cases'), 'nested-target'),
      (err) => err instanceof InputError,
      'explicit input root with symlinked ancestor must be rejected'
    );

    // Symlinked built-in install keeps loading through the resolved skill root,
    // while passing the un-resolved symlinked install path directly is rejected.
    const realSkillInstall = path.join(tmpDir, 'real-skill-store');
    fs.cpSync(SKILL_DIR, realSkillInstall, { recursive: true });
    const linkedInstallDir = path.join(tmpDir, 'linked-install');
    fs.mkdirSync(linkedInstallDir, { recursive: true });
    const symlinkedSkillDir = path.join(linkedInstallDir, 'mstack-benchmark');
    fs.symlinkSync(realSkillInstall, symlinkedSkillDir);
    const linkedProbe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        [
          `import assert from 'node:assert/strict';`,
          `import path from 'node:path';`,
          `import { pathToFileURL } from 'node:url';`,
          `const mod = await import(pathToFileURL(process.argv[1]).href);`,
          `const orig = mod.loadCase(mod.BUILTIN_CASES_ROOT, '01-boundary-conditions');`,
          `const hist = mod.loadCase(mod.BUILTIN_HISTORICAL_ROOT, '06-pool');`,
          `assert.equal(orig.caseId, '01-boundary-conditions');`,
          `assert.equal(hist.caseId, '06-pool');`,
          `assert.throws(() => mod.loadCase(path.join(process.argv[2], 'cases'), '01-boundary-conditions'), (err) => err?.code === 'INVALID_INPUT');`
        ].join(' '),
        path.join(symlinkedSkillDir, 'scripts/case-pack.mjs'),
        symlinkedSkillDir
      ],
      { encoding: 'utf8' }
    );
    assert.equal(
      linkedProbe.status,
      0,
      `symlinked built-in install probe failed: ${linkedProbe.stderr}`
    );

    const linkCaseRoot = path.join(tmpDir, 'link-components');
    fs.mkdirSync(linkCaseRoot, { recursive: true });
    fs.symlinkSync(path.join(realCasesRoot, 'valid-target'), path.join(linkCaseRoot, 'linked-case'));
    assert.throws(
      () => loadCase(linkCaseRoot, 'linked-case'),
      (err) => err instanceof InputError,
      'symlink case directory must be rejected'
    );

    const linkedBeforeDir = writeLocalCase(linkCaseRoot, 'linked-before-dir');
    fs.rmSync(path.join(linkedBeforeDir, 'before'), { recursive: true, force: true });
    fs.symlinkSync(path.join(realCasesRoot, 'valid-target', 'before'), path.join(linkedBeforeDir, 'before'));
    assert.throws(
      () => loadCase(linkCaseRoot, 'linked-before-dir'),
      (err) => err instanceof InputError,
      'symlink before directory must be rejected'
    );

    for (const relTarget of ['case.json', 'before/index.mjs', 'change.diff', 'reference.json']) {
      const caseName = `linked-file-${relTarget.replace(/[^a-z0-9]/gi, '-')}`;
      const dir = writeLocalCase(linkCaseRoot, caseName);
      const targetPath = path.join(dir, relTarget);
      fs.unlinkSync(targetPath);
      fs.symlinkSync(
        relTarget === 'before/index.mjs' ? outsideFile : path.join(realCasesRoot, 'valid-target', relTarget),
        targetPath
      );
      assert.throws(
        () => loadCase(linkCaseRoot, caseName),
        (err) => err instanceof InputError,
        `symlink at ${relTarget} must be rejected`
      );
    }

    // 4b. Reject hard links in any of the four bundle files (including links to files outside root).
    const hardLinkRoot = path.join(tmpDir, 'hardlink-components');
    for (const relTarget of ['case.json', 'before/index.mjs', 'change.diff', 'reference.json']) {
      const caseName = `hardlinked-${relTarget.replace(/[^a-z0-9]/gi, '-')}`;
      const dir = writeLocalCase(hardLinkRoot, caseName);
      const targetPath = path.join(dir, relTarget);
      const externalCopy = path.join(tmpDir, `outside-hardlink-${caseName}`);
      fs.copyFileSync(targetPath, externalCopy);
      fs.unlinkSync(targetPath);
      fs.linkSync(externalCopy, targetPath);
      assert.throws(
        () => loadCase(hardLinkRoot, caseName),
        (err) => err instanceof InputError,
        `hard link at ${relTarget} must be rejected`
      );
    }

    // 5. Reject nonregular files (directory and FIFO / named pipe).
    const nonRegRoot = path.join(tmpDir, 'non-regular');
    const dirInsteadOfFile = writeLocalCase(nonRegRoot, 'dir-as-diff');
    fs.unlinkSync(path.join(dirInsteadOfFile, 'change.diff'));
    fs.mkdirSync(path.join(dirInsteadOfFile, 'change.diff'));
    assert.throws(
      () => loadCase(nonRegRoot, 'dir-as-diff'),
      (err) => err instanceof InputError,
      'directory in place of change.diff must be rejected'
    );

    if (process.platform !== 'win32') {
      const fifoCaseDir = writeLocalCase(nonRegRoot, 'fifo-before');
      const fifoPath = path.join(fifoCaseDir, 'before', 'index.mjs');
      fs.unlinkSync(fifoPath);
      execFileSync('mkfifo', [fifoPath]);
      assert.throws(
        () => loadCase(nonRegRoot, 'fifo-before'),
        (err) => err instanceof InputError,
        'FIFO in place of before/index.mjs must be rejected without hanging'
      );
    }

    // 6. Accept exact 1 MiB input and reject oversize input (> 1 MiB).
    const oversizeRoot = path.join(tmpDir, 'oversize');
    const exactLimit = Buffer.alloc(1024 * 1024, 'a');
    writeLocalCase(oversizeRoot, 'exact-limit', { beforeSource: exactLimit });
    const exactLoaded = loadCase(oversizeRoot, 'exact-limit');
    assert.equal(reviewFiles(exactLoaded).get('before/index.mjs').length, 1024 * 1024);

    const overLimit = Buffer.alloc(1024 * 1024 + 1, 'a');
    writeLocalCase(oversizeRoot, 'too-big', { beforeSource: overLimit });
    assert.throws(
      () => loadCase(oversizeRoot, 'too-big'),
      (err) => err instanceof InputError,
      'file over 1 MiB must be rejected'
    );

    // 7. Reject malformed UTF-8 and binary input.
    const badEncodingRoot = path.join(tmpDir, 'bad-encoding');
    writeLocalCase(badEncodingRoot, 'bad-utf8', {
      beforeSource: Buffer.from([0x65, 0x78, 0x70, 0x80, 0xff, 0xfe])
    });
    assert.throws(
      () => loadCase(badEncodingRoot, 'bad-utf8'),
      (err) => err instanceof InputError,
      'malformed UTF-8 must be rejected'
    );

    writeLocalCase(badEncodingRoot, 'binary-nul', {
      diffSource: Buffer.from('diff --git before/index.mjs after/index.mjs\x00\n')
    });
    assert.throws(
      () => loadCase(badEncodingRoot, 'binary-nul'),
      (err) => err instanceof InputError,
      'binary NUL byte must be rejected'
    );

    // 8. Reject mismatched IDs, duplicate defects, unsupported versions and extra fields.
    const schemaRoot = path.join(tmpDir, 'schema-errors');
    writeLocalCase(schemaRoot, 'mismatch-case-id', {
      caseJson: JSON.stringify({
        schemaVersion: 1,
        caseId: 'other-id',
        caseVersion: 1,
        title: 'Mismatch',
        task: 'Task'
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'mismatch-case-id'),
      (err) => err instanceof InputError,
      'mismatched case.json caseId must be rejected'
    );

    writeLocalCase(schemaRoot, 'mismatch-ref-id', {
      referenceJson: JSON.stringify({
        schemaVersion: 1,
        caseId: 'other-id',
        caseVersion: 1,
        defects: []
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'mismatch-ref-id'),
      (err) => err instanceof InputError,
      'mismatched reference.json caseId must be rejected'
    );

    writeLocalCase(schemaRoot, 'dup-defects', {
      referenceJson: JSON.stringify({
        schemaVersion: 1,
        caseId: 'dup-defects',
        caseVersion: 1,
        defects: [
          { id: 'D1', severity: 'high', location: 'index.mjs:1', trigger: '1', expected: '2', observed: '3' },
          { id: 'D1', severity: 'low', location: 'index.mjs:2', trigger: '2', expected: '3', observed: '4' }
        ]
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'dup-defects'),
      (err) => err instanceof InputError,
      'duplicate defect IDs must be rejected'
    );

    writeLocalCase(schemaRoot, 'bad-case-schema', {
      caseJson: JSON.stringify({
        schemaVersion: 2,
        caseId: 'bad-case-schema',
        caseVersion: 1,
        title: 'Bad schema',
        task: 'Task'
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'bad-case-schema'),
      (err) => err instanceof InputError,
      'unsupported case.json schemaVersion must be rejected'
    );

    writeLocalCase(schemaRoot, 'bad-case-version', {
      caseJson: JSON.stringify({
        schemaVersion: 1,
        caseId: 'bad-case-version',
        caseVersion: 2,
        title: 'Bad version',
        task: 'Task'
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'bad-case-version'),
      (err) => err instanceof InputError,
      'unsupported case.json caseVersion must be rejected'
    );

    writeLocalCase(schemaRoot, 'bad-ref-version', {
      referenceJson: JSON.stringify({
        schemaVersion: 1,
        caseId: 'bad-ref-version',
        caseVersion: 2,
        defects: []
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'bad-ref-version'),
      (err) => err instanceof InputError,
      'unsupported reference.json caseVersion must be rejected'
    );

    writeLocalCase(schemaRoot, 'extra-case-field', {
      caseJson: JSON.stringify({
        schemaVersion: 1,
        caseId: 'extra-case-field',
        caseVersion: 1,
        title: 'Extra field',
        task: 'Task',
        defects: []
      })
    });
    assert.throws(
      () => loadCase(schemaRoot, 'extra-case-field'),
      (err) => err instanceof InputError,
      'unknown field in case.json must be rejected'
    );

    // 9. reviewFiles rejects non-Case values.
    assert.throws(() => reviewFiles(null), (err) => err instanceof InputError);
    assert.throws(() => reviewFiles({ caseId: 'fake' }), (err) => err instanceof InputError);

    // 10. Old 1A CLI preserves its five-ID allowlist (rejects historical IDs with exit 2).
    const legacyCli = spawnSync(
      process.execPath,
      [
        path.join(SKILL_DIR, 'scripts/score.mjs'),
        '--case',
        '06-pool',
        '--reviews',
        path.join(SKILL_DIR, 'examples/reviews.json'),
        '--format',
        'json'
      ],
      { encoding: 'utf8' }
    );
    assert.equal(legacyCli.status, 2);
    assert.match(legacyCli.stderr, /Unknown built-in case "06-pool"/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
