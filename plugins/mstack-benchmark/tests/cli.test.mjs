import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderReport } from '../skills/mstack-benchmark/scripts/report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(HERE, '../skills/mstack-benchmark');
const SCORE_SCRIPT = path.join(SKILL_DIR, 'scripts', 'score.mjs');
const EXAMPLE_REVIEWS = path.join(SKILL_DIR, 'examples', 'reviews.json');

function runCli(args, cwd = SKILL_DIR) {
  return spawnSync(process.execPath, [SCORE_SCRIPT, ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function writeTempJson(dir, name, value) {
  const filePath = path.join(dir, name);
  const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(filePath, text, 'utf8');
  return filePath;
}

function listTree(dir) {
  const entries = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      entries.push(path.relative(dir, full));
      if (entry.isDirectory()) {
        walk(full);
      }
    }
  }
  walk(dir);
  return entries.sort();
}

function splitMarkdownRowCells(row) {
  const trimmed = row.trim();
  assert.ok(trimmed.startsWith('|') && trimmed.endsWith('|'), `Malformed table row: ${row}`);
  const inner = trimmed.slice(1, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\' && i + 1 < inner.length && (inner[i + 1] === '|' || inner[i + 1] === '\\')) {
      current += inner[i + 1];
      i += 1;
    } else if (inner[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += inner[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function assertValidMarkdownTables(markdown) {
  const lines = markdown.split('\n');
  let expectedCols = null;
  for (const line of lines) {
    if (line.startsWith('|')) {
      const cells = splitMarkdownRowCells(line);
      if (expectedCols === null) {
        expectedCols = cells.length;
      } else {
        assert.equal(
          cells.length,
          expectedCols,
          `Markdown table column mismatch (${cells.length} !== ${expectedCols}) on line: ${line}`
        );
      }
    } else {
      expectedCols = null;
    }
  }
}

test('Adjudication and reports', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-cli-test-'));
  try {
    const skillTreeBefore = listTree(SKILL_DIR);
    const exampleBefore = fs.readFileSync(EXAMPLE_REVIEWS, 'utf8');

    // 1. Spawn CLI twice for each format, once from skill dir and once from a different dir.
    const jsonRun1 = runCli(
      ['--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'json'],
      SKILL_DIR
    );
    const jsonRun2 = runCli(
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'json'],
      tmpDir
    );
    assert.equal(jsonRun1.status, 0, jsonRun1.stderr);
    assert.equal(jsonRun2.status, 0, jsonRun2.stderr);
    assert.equal(jsonRun1.stderr, '');
    assert.equal(jsonRun2.stderr, '');
    assert.equal(jsonRun1.stdout, jsonRun2.stdout);
    assert.equal(jsonRun1.stdout.includes('\r'), false);
    assert.ok(jsonRun1.stdout.endsWith('\n') && !jsonRun1.stdout.endsWith('\n\n'));
    assert.equal(jsonRun1.stdout.includes(SKILL_DIR), false);
    assert.equal(jsonRun1.stdout.includes(tmpDir), false);

    const parsed = JSON.parse(jsonRun1.stdout);
    assert.deepEqual(Object.keys(parsed), [
      'schemaVersion',
      'caseId',
      'caseVersion',
      'status',
      'reviewers',
      'team',
      'uniqueByReviewer',
      'duplicates',
      'failures',
      'pending',
      'cleanControl'
    ]);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.caseId, '01-boundary-conditions');
    assert.equal(parsed.caseVersion, 1);
    assert.equal(parsed.status, 'complete');
    assert.deepEqual(parsed.team, {
      confirmedIds: ['D1', 'D2'],
      missedIds: ['D3'],
      falseClaimIds: [],
      tp: 2,
      fp: 0,
      fn: 1,
      rates: {
        precision: 1,
        recall: 2 / 3,
        f1: 0.8,
        criticalRecall: 1
      }
    });
    assert.deepEqual(parsed.uniqueByReviewer, { A: ['D2'], B: [] });
    assert.equal(parsed.duplicates, 1);
    assert.deepEqual(parsed.failures, []);
    assert.deepEqual(parsed.pending, []);
    assert.equal(parsed.cleanControl, null);

    const mdRun1 = runCli(
      ['--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'markdown'],
      SKILL_DIR
    );
    const mdRun2 = runCli(
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'markdown'],
      tmpDir
    );
    assert.equal(mdRun1.status, 0, mdRun1.stderr);
    assert.equal(mdRun2.status, 0, mdRun2.stderr);
    assert.equal(mdRun1.stderr, '');
    assert.equal(mdRun2.stderr, '');
    assert.equal(mdRun1.stdout, mdRun2.stdout);
    assert.equal(mdRun1.stdout.includes('\r'), false);
    assert.ok(mdRun1.stdout.endsWith('\n') && !mdRun1.stdout.endsWith('\n\n'));
    assertValidMarkdownTables(mdRun1.stdout);
    assert.ok(mdRun1.stdout.includes('66.67%'), `Expected 66.67% recall in Markdown:\n${mdRun1.stdout}`);
    assert.ok(mdRun1.stdout.includes(`- Duplicates: ${parsed.duplicates}`));
    const teamRow = mdRun1.stdout
      .split('\n')
      .find((line) => line.startsWith('| D1, D2 | D3 | none |'));
    assert.ok(teamRow, `Expected team summary row in Markdown:\n${mdRun1.stdout}`);
    const teamCells = splitMarkdownRowCells(teamRow);
    assert.deepEqual(teamCells, [
      'D1, D2',
      'D3',
      'none',
      String(parsed.team.tp),
      String(parsed.team.fp),
      String(parsed.team.fn),
      '100.00%',
      '66.67%',
      '80.00%',
      '100.00%'
    ]);
    for (const reviewer of parsed.reviewers) {
      const row = mdRun1.stdout
        .split('\n')
        .find((line) => line.startsWith(`| ${reviewer.id} | completed |`));
      assert.ok(row, `Expected reviewer row for ${reviewer.id} in Markdown`);
      const cells = splitMarkdownRowCells(row);
      assert.equal(cells[5], String(reviewer.metrics.tp));
      assert.equal(cells[6], String(reviewer.metrics.fp));
      assert.equal(cells[7], String(reviewer.metrics.fn));
    }

    // No writes in skill directory or caller directory, example untouched.
    assert.deepEqual(listTree(SKILL_DIR), skillTreeBefore);
    assert.deepEqual(listTree(tmpDir), []);
    assert.equal(fs.readFileSync(EXAMPLE_REVIEWS, 'utf8'), exampleBefore);

    // 2. Exit 2 cases: invalid CLI flags, bad files, invalid JSON, validation errors before scoring.
    const badJsonPath = writeTempJson(tmpDir, 'bad.json', '{not valid json');
    const zeroExpectedPath = writeTempJson(tmpDir, 'zero-expected.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: [],
      reviewers: []
    });
    const missingReviewerPath = writeTempJson(tmpDir, 'missing-reviewer.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [{ id: 'A', status: 'completed', findings: [] }]
    });
    const pendingWithUnknownDefectPath = writeTempJson(tmpDir, 'pending-unknown-defect.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [
            { id: 'F1', claimId: 'C_PEND', disposition: 'pending' },
            { id: 'F2', claimId: 'C_BAD', disposition: 'matched', defectId: 'D99' }
          ]
        }
      ]
    });
    const unknownVersionPath = writeTempJson(tmpDir, 'bad-version.json', {
      schemaVersion: 2,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'completed', findings: [] }]
    });

    const unreadableDir = path.join(tmpDir, 'dir-as-file');
    fs.mkdirSync(unreadableDir);

    const invalidCases = [
      ['--case', '01-boundary-conditions', '--reviews', badJsonPath, '--format', 'json'],
      ['--case', '99-unknown-case', '--reviews', EXAMPLE_REVIEWS, '--format', 'json'],
      ['--case', '../01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'json', '--unknown', '1'],
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'xml'],
      ['--reviews', EXAMPLE_REVIEWS, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS],
      ['--case', '01-boundary-conditions', '--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--reviews', EXAMPLE_REVIEWS, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', EXAMPLE_REVIEWS, '--format', 'json', '--format', 'markdown'],
      ['--case', '01-boundary-conditions', '--reviews', path.join(tmpDir, 'nonexistent.json'), '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', unreadableDir, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', zeroExpectedPath, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', missingReviewerPath, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', pendingWithUnknownDefectPath, '--format', 'json'],
      ['--case', '01-boundary-conditions', '--reviews', unknownVersionPath, '--format', 'json']
    ];

    for (const args of invalidCases) {
      const res = runCli(args, tmpDir);
      assert.equal(res.status, 2, `Expected exit 2 for args ${JSON.stringify(args)}, got ${res.status}`);
      assert.equal(res.stdout, '', `Expected empty stdout for args ${JSON.stringify(args)}, got: ${res.stdout}`);
      assert.match(
        res.stderr,
        /^Invalid input: /,
        `Expected Invalid input diagnostic for args ${JSON.stringify(args)}, got: ${res.stderr}`
      );
    }

    // 3. Incomplete runs: pending only, one failed (with punctuation/pipes/newlines), both together, all failed.
    const pendingPath = writeTempJson(tmpDir, 'pending.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [
            { id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' },
            { id: 'A2', claimId: 'P1', disposition: 'pending' }
          ]
        },
        {
          id: 'B',
          status: 'completed',
          findings: [{ id: 'B1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }]
        }
      ]
    });
    const pendingJson = runCli(['--case', '01-boundary-conditions', '--reviews', pendingPath, '--format', 'json']);
    const pendingMd = runCli(['--case', '01-boundary-conditions', '--reviews', pendingPath, '--format', 'markdown']);
    assert.equal(pendingJson.status, 1);
    assert.equal(pendingMd.status, 1);
    const pendingData = JSON.parse(pendingJson.stdout);
    assert.equal(pendingData.status, 'partial');
    assert.deepEqual(pendingData.team.confirmedIds, ['D1']);
    assert.equal(pendingData.team.missedIds, null);
    assert.equal(pendingData.team.tp, null);
    assert.equal(pendingData.uniqueByReviewer, null);
    assert.equal(pendingData.duplicates, null);
    assert.deepEqual(pendingData.pending, [{ reviewerId: 'A', findingId: 'A2', claimId: 'P1' }]);
    assertValidMarkdownTables(pendingMd.stdout);
    assert.ok(pendingMd.stdout.includes('P1'));

    const punctuationReason = 'client error | code=500; "bad" `quote`\nline 2\\end';
    const oneFailedPath = writeTempJson(tmpDir, 'one-failed.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'A1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }]
        },
        {
          id: 'B',
          status: 'failed',
          reason: punctuationReason,
          findings: []
        }
      ]
    });
    const oneFailedJson = runCli(['--case', '01-boundary-conditions', '--reviews', oneFailedPath, '--format', 'json']);
    const oneFailedMd = runCli(['--case', '01-boundary-conditions', '--reviews', oneFailedPath, '--format', 'markdown']);
    assert.equal(oneFailedJson.status, 1);
    assert.equal(oneFailedMd.status, 1);
    const oneFailedData = JSON.parse(oneFailedJson.stdout);
    assert.equal(oneFailedData.status, 'partial');
    assert.deepEqual(oneFailedData.failures, [{ id: 'B', reason: punctuationReason }]);
    assertValidMarkdownTables(oneFailedMd.stdout);
    const failureRow = oneFailedMd.stdout
      .split('\n')
      .find((line) => line.startsWith('| B | client error'));
    assert.ok(failureRow, `Expected single-row escaped failure entry in Markdown:\n${oneFailedMd.stdout}`);
    const failureCells = splitMarkdownRowCells(failureRow);
    assert.equal(failureCells[0], 'B');
    assert.equal(failureCells[1], 'client error | code=500; "bad" `quote` line 2\\end');

    const pendingAndFailedPath = writeTempJson(tmpDir, 'pending-and-failed.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'A1', claimId: 'P1', disposition: 'pending' }]
        },
        {
          id: 'B',
          status: 'failed',
          reason: 'timed out',
          findings: []
        }
      ]
    });
    const pfJson = runCli(['--case', '01-boundary-conditions', '--reviews', pendingAndFailedPath, '--format', 'json']);
    const pfMd = runCli(['--case', '01-boundary-conditions', '--reviews', pendingAndFailedPath, '--format', 'markdown']);
    assert.equal(pfJson.status, 1);
    assert.equal(pfMd.status, 1);
    const pfData = JSON.parse(pfJson.stdout);
    assert.equal(pfData.status, 'partial');
    assert.deepEqual(pfData.failures, [{ id: 'B', reason: 'timed out' }]);
    assert.deepEqual(pfData.pending, [{ reviewerId: 'A', findingId: 'A1', claimId: 'P1' }]);
    assertValidMarkdownTables(pfMd.stdout);

    const allFailedPath = writeTempJson(tmpDir, 'all-failed.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [
        { id: 'A', status: 'failed', reason: 'timed out', findings: [] },
        { id: 'B', status: 'failed', reason: 'rate limited', findings: [] }
      ]
    });
    const afJson = runCli(['--case', '01-boundary-conditions', '--reviews', allFailedPath, '--format', 'json']);
    const afMd = runCli(['--case', '01-boundary-conditions', '--reviews', allFailedPath, '--format', 'markdown']);
    assert.equal(afJson.status, 1);
    assert.equal(afMd.status, 1);
    const afData = JSON.parse(afJson.stdout);
    assert.equal(afData.status, 'failed');
    assert.equal(afData.team, null);
    assert.equal(afData.uniqueByReviewer, null);
    assert.equal(afData.duplicates, null);
    assertValidMarkdownTables(afMd.stdout);
    assert.ok(afMd.stdout.includes('timed out'));
    assert.ok(afMd.stdout.includes('rate limited'));

    // 4. Clean control: complete empty (exit 0), partial with false alert (exit 1, P7 1/1), partial without alert (exit 1, P7 0/0 + exclusion explanation).
    const cleanCompletePath = writeTempJson(tmpDir, 'clean-complete.json', {
      schemaVersion: 1,
      caseId: '05-clean-control',
      caseVersion: 1,
      expectedReviewers: ['A'],
      reviewers: [{ id: 'A', status: 'completed', findings: [] }]
    });
    const ccJson = runCli(['--case', '05-clean-control', '--reviews', cleanCompletePath, '--format', 'json']);
    const ccMd = runCli(['--case', '05-clean-control', '--reviews', cleanCompletePath, '--format', 'markdown']);
    assert.equal(ccJson.status, 0);
    assert.equal(ccMd.status, 0);
    const ccData = JSON.parse(ccJson.stdout);
    assert.equal(ccData.status, 'complete');
    assert.deepEqual(ccData.cleanControl, { flagged: 0, eligible: 1, rate: 0 });
    assertValidMarkdownTables(ccMd.stdout);
    assert.ok(ccMd.stdout.includes('| 0 | 1 | 0.00% |'));

    const cleanPartialFlaggedPath = writeTempJson(tmpDir, 'clean-partial-flagged.json', {
      schemaVersion: 1,
      caseId: '05-clean-control',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'A1', claimId: 'F1', disposition: 'false' }]
        },
        {
          id: 'B',
          status: 'failed',
          reason: 'reviewer timed out',
          findings: []
        }
      ]
    });
    const cpfJson = runCli(['--case', '05-clean-control', '--reviews', cleanPartialFlaggedPath, '--format', 'json']);
    const cpfMd = runCli(['--case', '05-clean-control', '--reviews', cleanPartialFlaggedPath, '--format', 'markdown']);
    assert.equal(cpfJson.status, 1);
    assert.equal(cpfMd.status, 1);
    const cpfData = JSON.parse(cpfJson.stdout);
    assert.equal(cpfData.status, 'partial');
    assert.deepEqual(cpfData.failures, [{ id: 'B', reason: 'reviewer timed out' }]);
    assert.deepEqual(cpfData.team.rates, {
      precision: null,
      recall: null,
      f1: null,
      criticalRecall: null
    });
    assert.deepEqual(cpfData.cleanControl, { flagged: 1, eligible: 1, rate: 1 });
    assertValidMarkdownTables(cpfMd.stdout);
    assert.ok(cpfMd.stdout.includes('reviewer timed out'));
    assert.ok(cpfMd.stdout.includes('| 1 | 1 | 100.00% |'));

    const cleanPartialExcludedPath = writeTempJson(tmpDir, 'clean-partial-excluded.json', {
      schemaVersion: 1,
      caseId: '05-clean-control',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: []
        },
        {
          id: 'B',
          status: 'failed',
          reason: 'reviewer timed out',
          findings: []
        }
      ]
    });
    const cpeJson = runCli(['--case', '05-clean-control', '--reviews', cleanPartialExcludedPath, '--format', 'json']);
    const cpeMd = runCli(['--case', '05-clean-control', '--reviews', cleanPartialExcludedPath, '--format', 'markdown']);
    assert.equal(cpeJson.status, 1);
    assert.equal(cpeMd.status, 1);
    const cpeData = JSON.parse(cpeJson.stdout);
    assert.equal(cpeData.status, 'partial');
    assert.deepEqual(cpeData.cleanControl, { flagged: 0, eligible: 0, rate: null });
    assertValidMarkdownTables(cpeMd.stdout);
    assert.ok(cpeMd.stdout.includes('| 0 | 0 | N/A |'));
    assert.match(cpeMd.stdout, /excluded/i);

    const cleanPendingOnlyPath = writeTempJson(tmpDir, 'clean-pending-only.json', {
      schemaVersion: 1,
      caseId: '05-clean-control',
      caseVersion: 1,
      expectedReviewers: ['A'],
      reviewers: [
        {
          id: 'A',
          status: 'completed',
          findings: [{ id: 'A1', claimId: 'P1', disposition: 'pending' }]
        }
      ]
    });
    const cpoJson = runCli(['--case', '05-clean-control', '--reviews', cleanPendingOnlyPath, '--format', 'json']);
    const cpoMd = runCli(['--case', '05-clean-control', '--reviews', cleanPendingOnlyPath, '--format', 'markdown']);
    assert.equal(cpoJson.status, 1);
    assert.equal(cpoMd.status, 1);
    const cpoData = JSON.parse(cpoJson.stdout);
    assert.equal(cpoData.status, 'partial');
    assert.deepEqual(cpoData.cleanControl, { flagged: 0, eligible: 0, rate: null });
    assertValidMarkdownTables(cpoMd.stdout);
    assert.ok(cpoMd.stdout.includes('| 0 | 0 | N/A |'));
    assert.match(cpoMd.stdout, /excluded/i);

    // 5. End-to-end reviewer-ID fixes: IDs "9", "10", "__proto__" in ASCII order across credit, raw JSON and Markdown.
    const specialIdsPath = writeTempJson(tmpDir, 'special-ids.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['9', '10', '__proto__'],
      reviewers: [
        {
          id: '9',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C2', disposition: 'matched', defectId: 'D2' }]
        },
        {
          id: '__proto__',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C3', disposition: 'matched', defectId: 'D3' }]
        },
        {
          id: '10',
          status: 'completed',
          findings: [{ id: 'F1', claimId: 'C1', disposition: 'matched', defectId: 'D1' }]
        }
      ]
    });
    const sidJson = runCli(['--case', '01-boundary-conditions', '--reviews', specialIdsPath, '--format', 'json']);
    const sidMd = runCli(['--case', '01-boundary-conditions', '--reviews', specialIdsPath, '--format', 'markdown']);
    assert.equal(sidJson.status, 0, sidJson.stderr);
    assert.equal(sidMd.status, 0, sidMd.stderr);

    const expectedUniqueBlock = [
      '  "uniqueByReviewer": {',
      '    "10": [',
      '      "D1"',
      '    ],',
      '    "9": [',
      '      "D2"',
      '    ],',
      '    "__proto__": [',
      '      "D3"',
      '    ]',
      '  },'
    ].join('\n');
    assert.ok(
      sidJson.stdout.includes(expectedUniqueBlock),
      `Expected ASCII order in raw JSON uniqueByReviewer:\n${sidJson.stdout}`
    );
    const sidData = JSON.parse(sidJson.stdout);
    assert.deepEqual(
      sidData.reviewers.map((r) => r.id),
      ['10', '9', '__proto__']
    );
    assert.equal(Object.hasOwn(sidData.uniqueByReviewer, '__proto__'), true);
    assert.deepEqual(sidData.uniqueByReviewer['10'], ['D1']);
    assert.deepEqual(sidData.uniqueByReviewer['9'], ['D2']);
    assert.deepEqual(sidData.uniqueByReviewer['__proto__'], ['D3']);

    assertValidMarkdownTables(sidMd.stdout);
    const mdLines = sidMd.stdout.split('\n');
    const idx10 = mdLines.findIndex((line) => line.startsWith('| 10 | completed |'));
    const idx9 = mdLines.findIndex((line) => line.startsWith('| 9 | completed |'));
    const idxProto = mdLines.findIndex((line) => line.startsWith('| __proto__ | completed |'));
    assert.ok(idx10 > 0 && idx9 > idx10 && idxProto > idx9, `Expected ASCII reviewer order in Markdown:\n${sidMd.stdout}`);
    assert.ok(mdLines[idx10].includes('| D1 | - |'));
    assert.ok(mdLines[idx9].includes('| D2 | - |'));
    assert.ok(mdLines[idxProto].includes('| D3 | - |'));

    // Direct renderReport check for unsupported format.
    assert.throws(() => renderReport(parsed, 'yaml'), /format/i);

    // 6. Symlinked skill folder from another working directory: valid JSON/Markdown and invalid inputs.
    const linkedSkillDir = path.join(tmpDir, 'linked-skill');
    const callerDir = path.join(tmpDir, 'caller-cwd');
    fs.symlinkSync(SKILL_DIR, linkedSkillDir, 'dir');
    fs.mkdirSync(callerDir, { recursive: true });
    fs.copyFileSync(EXAMPLE_REVIEWS, path.join(callerDir, 'caller-reviews.json'));
    writeTempJson(callerDir, 'caller-bad.json', {
      schemaVersion: 1,
      caseId: '01-boundary-conditions',
      caseVersion: 1,
      expectedReviewers: ['A', 'B'],
      reviewers: [{ id: 'A', status: 'completed', findings: [] }]
    });

    const linkedScoreScript = path.join(linkedSkillDir, 'scripts', 'score.mjs');
    const symJson = spawnSync(
      process.execPath,
      [
        linkedScoreScript,
        '--case',
        '01-boundary-conditions',
        '--reviews',
        'caller-reviews.json',
        '--format',
        'json'
      ],
      { cwd: callerDir, encoding: 'utf8' }
    );
    assert.equal(symJson.status, 0, symJson.stderr);
    assert.equal(symJson.stderr, '');
    assert.equal(symJson.stdout, jsonRun1.stdout);

    const symMd = spawnSync(
      process.execPath,
      [
        linkedScoreScript,
        '--case',
        '01-boundary-conditions',
        '--reviews',
        'caller-reviews.json',
        '--format',
        'markdown'
      ],
      { cwd: callerDir, encoding: 'utf8' }
    );
    assert.equal(symMd.status, 0, symMd.stderr);
    assert.equal(symMd.stderr, '');
    assert.equal(symMd.stdout, mdRun1.stdout);

    const symBadFormat = spawnSync(
      process.execPath,
      [
        linkedScoreScript,
        '--case',
        '01-boundary-conditions',
        '--reviews',
        'caller-reviews.json',
        '--format',
        'xml'
      ],
      { cwd: callerDir, encoding: 'utf8' }
    );
    assert.equal(symBadFormat.status, 2);
    assert.equal(symBadFormat.stdout, '');
    assert.ok(symBadFormat.stderr.trim().length > 0);

    const symInvalidSubmission = spawnSync(
      process.execPath,
      [
        linkedScoreScript,
        '--case',
        '01-boundary-conditions',
        '--reviews',
        'caller-bad.json',
        '--format',
        'json'
      ],
      { cwd: callerDir, encoding: 'utf8' }
    );
    assert.equal(symInvalidSubmission.status, 2);
    assert.equal(symInvalidSubmission.stdout, '');
    assert.match(symInvalidSubmission.stderr, /^Invalid input: /);

    // 7. Disposable skill copy: missing, unreadable, malformed or corrupt packaged reference reports Runtime error.
    const disposableSkillDir = path.join(tmpDir, 'disposable-skill');
    fs.cpSync(SKILL_DIR, disposableSkillDir, { recursive: true });
    const disposableScoreScript = path.join(disposableSkillDir, 'scripts', 'score.mjs');
    const disposableRefPath = path.join(
      disposableSkillDir,
      'cases',
      '01-boundary-conditions',
      'reference.json'
    );
    const validRefBackup = fs.readFileSync(disposableRefPath, 'utf8');

    const runDisposable = (reviewsArg = 'examples/reviews.json') =>
      spawnSync(
        process.execPath,
        [
          disposableScoreScript,
          '--case',
          '01-boundary-conditions',
          '--reviews',
          reviewsArg,
          '--format',
          'json'
        ],
        { cwd: disposableSkillDir, encoding: 'utf8' }
      );

    // Missing packaged reference.
    fs.rmSync(disposableRefPath);
    const missingRefRes = runDisposable();
    assert.equal(missingRefRes.status, 2);
    assert.equal(missingRefRes.stdout, '');
    assert.match(missingRefRes.stderr, /^Runtime error: /);

    // Unreadable packaged reference (directory at reference path).
    fs.mkdirSync(disposableRefPath);
    const unreadableRefRes = runDisposable();
    assert.equal(unreadableRefRes.status, 2);
    assert.equal(unreadableRefRes.stdout, '');
    assert.match(unreadableRefRes.stderr, /^Runtime error: /);
    fs.rmdirSync(disposableRefPath);

    // Malformed JSON packaged reference.
    fs.writeFileSync(disposableRefPath, '{not valid json', 'utf8');
    const malformedRefRes = runDisposable();
    assert.equal(malformedRefRes.status, 2);
    assert.equal(malformedRefRes.stdout, '');
    assert.match(malformedRefRes.stderr, /^Runtime error: /);

    // Corrupt schema packaged reference (valid JSON, unsupported schemaVersion).
    fs.writeFileSync(
      disposableRefPath,
      JSON.stringify({
        schemaVersion: 2,
        caseId: '01-boundary-conditions',
        caseVersion: 1,
        defects: []
      }),
      'utf8'
    );
    const corruptSchemaRefRes = runDisposable();
    assert.equal(corruptSchemaRefRes.status, 2);
    assert.equal(corruptSchemaRefRes.stdout, '');
    assert.match(corruptSchemaRefRes.stderr, /^Runtime error: /);

    // Corrupt packaged reference with mismatched caseId.
    fs.writeFileSync(
      disposableRefPath,
      JSON.stringify({
        schemaVersion: 1,
        caseId: '02-data-consistency',
        caseVersion: 1,
        defects: []
      }),
      'utf8'
    );
    const mismatchedCaseRefRes = runDisposable();
    assert.equal(mismatchedCaseRefRes.status, 2);
    assert.equal(mismatchedCaseRefRes.stdout, '');
    assert.match(mismatchedCaseRefRes.stderr, /^Runtime error: /);

    // Restored packaged reference keeps malformed user review input under Invalid input.
    fs.writeFileSync(disposableRefPath, validRefBackup, 'utf8');
    const userBadReviewsRes = runDisposable(badJsonPath);
    assert.equal(userBadReviewsRes.status, 2);
    assert.equal(userBadReviewsRes.stdout, '');
    assert.match(userBadReviewsRes.stderr, /^Invalid input: /);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
