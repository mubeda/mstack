import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const skillRoot = resolve(repoRoot, 'plugins/mstack-write-specs/skills/mstack-write-specs');
const checkerPath = resolve(skillRoot, 'scripts/check-scenario-ids.mjs');

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mstack-spec-ids-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runChecker(args, cwd = skillRoot) {
  return spawnSync(process.execPath, [checkerPath, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function writeSpec(dir, name, content) {
  const p = join(dir, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

function makeV1Spec({
  title = 'Password reset',
  status = 'Approved 2026-12-13 (approved in chat by the user)',
  format = 'v1',
  revision = '1',
  requirementsBody = `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN the response matches the valid case, and no account state is revealed.`,
  highestRows = ['| R1 | 2 |'],
  retiredRows = [],
  includeLedger = true,
  ledgerHeading = '## Scenario history v1',
  extraTail = '',
} = {}) {
  const headerLines = [
    `# ${title}`,
    '',
    `Status: ${status}`,
    'Size: small    Mode: quick    Type: feature',
    'Source: conversation 2026-12-13',
  ];
  if (format !== null) headerLines.push(`Scenario format: ${format}`);
  if (revision !== null) headerLines.push(`Revision: ${revision}`);

  const parts = [
    headerLines.join('\n'),
    '',
    '## Requirements',
    '',
    requirementsBody,
  ];

  if (includeLedger) {
    parts.push(
      '',
      ledgerHeading,
      '',
      '### Highest issued',
      '',
      '| Requirement | Highest issued |',
      '|---|---|',
      ...highestRows,
      '',
      '### Retired scenarios',
      '',
      '| ID | Revision retired | Reason | Successor |',
      '|---|---|---|---|',
      ...retiredRows,
    );
  }

  if (extraTail) {
    parts.push('', extraTail);
  }

  return `${parts.join('\n')}\n`;
}

test('ledger: rename and reorder R1-S1 below R1-S2 succeeds, reusing a retired ID fails', () => {
  withTempDir((dir) => {
    const rev1 = writeSpec(dir, 'rev1.md', makeV1Spec({ revision: '1' }));
    const rev2 = writeSpec(dir, 'rev2.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S2 Unregistered email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN the response matches the valid case, and no account state is revealed.
#### Scenario: R1-S1 Registered email delivery
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.`,
    }));

    const ok = runChecker([rev2, rev1]);
    assert.equal(ok.status, 0, `expected exit 0, got ${ok.status}\nstdout: ${ok.stdout}\nstderr: ${ok.stderr}`);
    assert.match(ok.stdout, /\bvalid transition\b/);

    const rev2Retired = writeSpec(dir, 'rev2-retired.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN the response matches the valid case, and no account state is revealed.
#### Scenario: R1-S3 Rewritten delivery
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one single-use token is sent.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S1 | 2 | Replaced by token-based delivery | R1-S3 |'],
    }));
    const okRetire = runChecker([rev2Retired, rev1]);
    assert.equal(okRetire.status, 0, `expected exit 0 on retirement, got ${okRetire.status}\n${okRetire.stdout}${okRetire.stderr}`);
    assert.match(okRetire.stdout, /\bvalid transition\b/);

    const rev3Reuse = writeSpec(dir, 'rev3-reuse.md', makeV1Spec({
      revision: '3',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S1 Reused retired ID
- GIVEN a new behavior
- WHEN triggered
- THEN it reuses R1-S1.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN no account state is revealed.
#### Scenario: R1-S3 Rewritten delivery
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one single-use token is sent.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S1 | 2 | Replaced by token-based delivery | R1-S3 |'],
    }));
    const reused = runChecker([rev3Reuse, rev2Retired]);
    assert.notEqual(reused.status, 0, 'reusing a retired ID must exit nonzero');
    assert.match(`${reused.stdout}\n${reused.stderr}`, /R1-S1/);

    const rev3DropAndReuse = writeSpec(dir, 'rev3-drop-reuse.md', makeV1Spec({
      revision: '3',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S1 Reclaimed after erasing history
- GIVEN a new behavior
- WHEN triggered
- THEN it reclaims R1-S1.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN no account state is revealed.
#### Scenario: R1-S3 Rewritten delivery
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one single-use token is sent.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: [],
    }));
    const dropReused = runChecker([rev3DropAndReuse, rev2Retired]);
    assert.notEqual(dropReused.status, 0, 'erasing retired row and reclaiming ID must exit nonzero');
    assert.match(`${dropReused.stdout}\n${dropReused.stderr}`, /R1-S1/);
  });
});

test('ledger: missing top retirement fails both with unchanged and lowered high-water mark', () => {
  withTempDir((dir) => {
    const rev1 = writeSpec(dir, 'rev1.md', makeV1Spec({ revision: '1' }));

    const rev2SameHigh = writeSpec(dir, 'rev2-same.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: [],
    }));
    const res1 = runChecker([rev2SameHigh, rev1]);
    assert.notEqual(res1.status, 0);
    assert.match(`${res1.stdout}\n${res1.stderr}`, /R1-S2/);

    const rev2LowerHigh = writeSpec(dir, 'rev2-lower.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.`,
      highestRows: ['| R1 | 1 |'],
      retiredRows: [],
    }));
    const res2 = runChecker([rev2LowerHigh, rev1]);
    assert.notEqual(res2.status, 0);
    assert.match(`${res2.stdout}\n${res2.stderr}`, /R1/);
  });
});

test('ledger: duplicate ID, incorrect owner, malformed ID, mixed ID, leading zero, and unsafe number fail', () => {
  withTempDir((dir) => {
    const cases = [
      {
        name: 'duplicate active ID',
        expect: /R1-S1/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S1 First
- GIVEN a
- WHEN b
- THEN c
#### Scenario: R1-S1 Duplicate
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'incorrect owner',
        expect: /R2-S1/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R2-S1 Wrong owner
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'malformed ID underscore',
        expect: /R1_S1/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1_S1 Underscore
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'malformed ID lowercase',
        expect: /r1-s1/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: r1-s1 Lowercase
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'mixed numbered and unnumbered in v1',
        expect: /missing|unnumbered|ID/i,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S1 Numbered
- GIVEN a
- WHEN b
- THEN c
#### Scenario: Plain without ID
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'leading zero in scenario ID',
        expect: /R1-S01/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S01 Leading zero
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'zero scenario number',
        expect: /R1-S0/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S0 Zero
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 1 |'],
        }),
      },
      {
        name: 'leading zero in revision',
        expect: /Revision|01/i,
        content: makeV1Spec({ revision: '01' }),
      },
      {
        name: 'unsafe integer in scenario ID',
        expect: /R1-S9007199254740992/,
        content: makeV1Spec({
          requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S9007199254740992 Unsafe
- GIVEN a
- WHEN b
- THEN c`,
          highestRows: ['| R1 | 9007199254740992 |'],
        }),
      },
      {
        name: 'unsafe integer in revision',
        expect: /9007199254740992/,
        content: makeV1Spec({ revision: '9007199254740992' }),
      },
    ];

    for (const [idx, c] of cases.entries()) {
      const p = writeSpec(dir, `bad-${idx}.md`, c.content);
      const res = runChecker([p]);
      assert.notEqual(res.status, 0, `${c.name}: expected nonzero exit`);
      assert.match(`${res.stdout}\n${res.stderr}`, c.expect, `${c.name}: missing expected detail`);
    }
  });
});

test('ledger: dangling successor, malformed row, changed retired row, lost ledger, and unsupported version fail', () => {
  withTempDir((dir) => {
    const dangling = writeSpec(dir, 'dangling.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S2 Valid
- GIVEN a
- WHEN b
- THEN c`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: ['| R1-S1 | 2 | Replaced | R1-S99 |'],
    }));
    const rDangling = runChecker([dangling]);
    assert.notEqual(rDangling.status, 0);
    assert.match(`${rDangling.stdout}\n${rDangling.stderr}`, /R1-S99/);

    const malformedRow = writeSpec(dir, 'malformed-row.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S2 Valid
- GIVEN a
- WHEN b
- THEN c`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: ['| R1-S1 | 2 | Missing successor cell |'],
    }));
    const rMalformed = runChecker([malformedRow]);
    assert.notEqual(rMalformed.status, 0);
    assert.match(`${rMalformed.stdout}\n${rMalformed.stderr}`, /malformed|row|R1-S1/i);

    const rev2 = writeSpec(dir, 'rev2.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S2 Valid
- GIVEN a
- WHEN b
- THEN c`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: ['| R1-S1 | 2 | Original reason | - |'],
    }));
    const rev3ChangedRow = writeSpec(dir, 'rev3-changed.md', makeV1Spec({
      revision: '3',
      requirementsBody: `### R1. Reset [Must]
The service SHALL reset.
#### Scenario: R1-S2 Valid
- GIVEN a
- WHEN b
- THEN c`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: ['| R1-S1 | 2 | Rewritten reason | - |'],
    }));
    const rChanged = runChecker([rev3ChangedRow, rev2]);
    assert.notEqual(rChanged.status, 0);
    assert.match(`${rChanged.stdout}\n${rChanged.stderr}`, /R1-S1/);

    const lostLedger = writeSpec(dir, 'lost-ledger.md', makeV1Spec({
      revision: '2',
      includeLedger: false,
    }));
    const rLost = runChecker([lostLedger]);
    assert.notEqual(rLost.status, 0);
    assert.match(`${rLost.stdout}\n${rLost.stderr}`, /Scenario history v1/i);

    const unsupportedFormat = writeSpec(dir, 'v2.md', makeV1Spec({ format: 'v2' }));
    const rUnsupported1 = runChecker([unsupportedFormat]);
    assert.notEqual(rUnsupported1.status, 0);
    assert.match(`${rUnsupported1.stdout}\n${rUnsupported1.stderr}`, /v2|unsupported/i);

    const unsupportedHistory = writeSpec(dir, 'hist-v2.md', makeV1Spec({ ledgerHeading: '## Scenario history v2' }));
    const rUnsupported2 = runChecker([unsupportedHistory]);
    assert.notEqual(rUnsupported2.status, 0);
    assert.match(`${rUnsupported2.stdout}\n${rUnsupported2.stderr}`, /v2|unsupported/i);

    const rUnsupportedLegacyFlag = runChecker(['--legacy', unsupportedFormat]);
    assert.notEqual(rUnsupportedLegacyFlag.status, 0);
  });
});

test('ledger: single v1 file without prior version reports unchecked transition', () => {
  withTempDir((dir) => {
    const rev1 = writeSpec(dir, 'rev1.md', makeV1Spec({ revision: '1' }));
    const res = runChecker([rev1]);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}\n${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /\bunchecked transition\b/);
    assert.doesNotMatch(res.stdout, /\bvalid transition\b/);
  });
});

test('ledger: fenced examples with 1-3 space indentation, longer fences, and tilde fences are ignored', () => {
  withTempDir((dir) => {
    const fencedExamples = [
      '## Notes',
      '',
      ' ```markdown',
      'Scenario format: v9',
      '### R99. Example only',
      '#### Scenario: R99-S99 Fake example',
      '#### Scenario: R1-S1 Duplicate inside fence',
      ' ```',
      '',
      '  ````markdown',
      '```',
      '#### Scenario: R01-S01 Leading zero inside longer fence',
      '## Scenario history v2',
      '```',
      '  ````',
      '',
      '   ~~~markdown',
      '#### Scenario: R1-S9007199254740992 Unsafe inside tilde fence',
      '## Scenario history v1',
      '   ~~~~   ',
    ].join('\n');

    const doc = writeSpec(dir, 'fenced.md', makeV1Spec({ extraTail: fencedExamples }));
    const res = runChecker([doc]);
    assert.equal(res.status, 0, `expected fenced examples ignored, got ${res.status}\n${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /\bunchecked transition\b/);
  });
});

test('ledger: false closing fence with trailing content, unclosed fence, and fenced-only ledger fail', () => {
  withTempDir((dir) => {
    const falseCloserUnclosed = writeSpec(dir, 'false-closer.md', makeV1Spec({
      extraTail: [
        '## Notes',
        '',
        '```markdown',
        '#### Scenario: R9-S9 Inside fence',
        '``` trailing content is not a valid closer',
      ].join('\n'),
    }));
    const rFalse = runChecker([falseCloserUnclosed]);
    assert.notEqual(rFalse.status, 0);
    assert.match(`${rFalse.stdout}\n${rFalse.stderr}`, /unclosed fence/i);

    const falseCloserRealCloser = writeSpec(dir, 'false-closer-then-real.md', makeV1Spec({
      extraTail: [
        '## Notes',
        '',
        '```markdown',
        '``` trailing text does not close',
        '#### Scenario: R1-S1 Duplicate still inside fence',
        '```',
      ].join('\n'),
    }));
    const rStillFenced = runChecker([falseCloserRealCloser]);
    assert.equal(rStillFenced.status, 0, `false closer must keep fence open until real closer\n${rStillFenced.stdout}${rStillFenced.stderr}`);

    const unclosedTilde = writeSpec(dir, 'unclosed-tilde.md', makeV1Spec({
      extraTail: '~~~\nexample text without closing fence',
    }));
    const rUnclosed = runChecker([unclosedTilde]);
    assert.notEqual(rUnclosed.status, 0);
    assert.match(`${rUnclosed.stdout}\n${rUnclosed.stderr}`, /unclosed fence/i);

    const fencedOnlyLedger = writeSpec(dir, 'fenced-only-ledger.md', makeV1Spec({
      includeLedger: false,
      extraTail: [
        '```markdown',
        '## Scenario history v1',
        '',
        '### Highest issued',
        '',
        '| Requirement | Highest issued |',
        '|---|---|',
        '| R1 | 2 |',
        '',
        '### Retired scenarios',
        '',
        '| ID | Revision retired | Reason | Successor |',
        '|---|---|---|---|',
        '```',
      ].join('\n'),
    }));
    const rFencedLedger = runChecker([fencedOnlyLedger]);
    assert.notEqual(rFencedLedger.status, 0);
    assert.match(`${rFencedLedger.stdout}\n${rFencedLedger.stderr}`, /Scenario history v1/i);
  });
});

test('ledger: unmarked legacy without IDs succeeds; ambiguous IDs without marker require --legacy', () => {
  withTempDir((dir) => {
    const plainLegacy = writeSpec(dir, 'plain-legacy.md', `# Legacy spec

Status: Approved 2026-10-01 (approved in chat by the user)
Size: small    Mode: quick    Type: feature
Source: conversation 2026-10-01

## Requirements

### R1. Reset link [Must]
WHEN a user requests a reset, the auth service SHALL send one link.
#### Scenario: Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
`);

    const rPlain = runChecker([plainLegacy]);
    assert.equal(rPlain.status, 0, `expected legacy exit 0\n${rPlain.stdout}${rPlain.stderr}`);
    assert.match(rPlain.stdout, /\blegacy\b/);

    const rPlainFlag = runChecker(['--legacy', plainLegacy]);
    assert.equal(rPlainFlag.status, 0);
    assert.match(rPlainFlag.stdout, /\blegacy\b/);

    const ambiguousLegacy = writeSpec(dir, 'ambiguous-legacy.md', `# Pre-v1 spec with IDs

Status: Approved 2026-12-13 (approved in chat by the user)
Size: full    Mode: gated    Type: feature
Source: conversation 2026-12-13

## Requirements

### R1. Reset link [Must]
WHEN a user requests a reset, the auth service SHALL send one link.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.
`);

    const rAmbiguous = runChecker([ambiguousLegacy]);
    assert.notEqual(rAmbiguous.status, 0, 'IDs without format marker must fail without --legacy');
    assert.match(`${rAmbiguous.stdout}\n${rAmbiguous.stderr}`, /--legacy|ambiguous|format/i);

    const rDeclared = runChecker(['--legacy', ambiguousLegacy]);
    assert.equal(rDeclared.status, 0, `declared --legacy must pass\n${rDeclared.stdout}${rDeclared.stderr}`);
    assert.match(rDeclared.stdout, /\blegacy\b/);
  });
});

test('ledger: partial upgrade and --legacy on v1 fail closed', () => {
  withTempDir((dir) => {
    const v1 = writeSpec(dir, 'v1.md', makeV1Spec({ revision: '1' }));
    const v1Rev2 = writeSpec(dir, 'v1-rev2.md', makeV1Spec({ revision: '2' }));

    const rLegacyOnV1 = runChecker(['--legacy', v1]);
    assert.notEqual(rLegacyOnV1.status, 0, '--legacy must not override a v1 single file');
    assert.match(`${rLegacyOnV1.stdout}\n${rLegacyOnV1.stderr}`, /--legacy|v1/i);

    const rLegacyOnV1Prev = runChecker(['--legacy', v1Rev2, v1]);
    assert.notEqual(rLegacyOnV1Prev.status, 0, '--legacy must not override a v1 previous file');
    assert.match(`${rLegacyOnV1Prev.stdout}\n${rLegacyOnV1Prev.stderr}`, /--legacy|v1/i);

    const partialHasLedger = writeSpec(dir, 'partial-ledger.md', makeV1Spec({
      format: null,
      revision: null,
      includeLedger: true,
    }));
    const rPartialLedger1 = runChecker([partialHasLedger]);
    assert.notEqual(rPartialLedger1.status, 0);
    assert.match(`${rPartialLedger1.stdout}\n${rPartialLedger1.stderr}`, /partial upgrade|Scenario format/i);
    const rPartialLedger2 = runChecker(['--legacy', partialHasLedger]);
    assert.notEqual(rPartialLedger2.status, 0);
    assert.match(`${rPartialLedger2.stdout}\n${rPartialLedger2.stderr}`, /partial upgrade|Scenario format/i);

    const partialHasRevision = writeSpec(dir, 'partial-rev.md', makeV1Spec({
      format: null,
      revision: '1',
      includeLedger: false,
    }));
    const rPartialRev1 = runChecker([partialHasRevision]);
    assert.notEqual(rPartialRev1.status, 0);
    assert.match(`${rPartialRev1.stdout}\n${rPartialRev1.stderr}`, /partial upgrade|Scenario format/i);
    const rPartialRev2 = runChecker(['--legacy', partialHasRevision]);
    assert.notEqual(rPartialRev2.status, 0);
    assert.match(`${rPartialRev2.stdout}\n${rPartialRev2.stderr}`, /partial upgrade|Scenario format/i);

    const partialMixedIds = writeSpec(dir, 'partial-mixed.md', `# Partial upgrade

Status: Draft

## Requirements

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Numbered
- GIVEN a
- WHEN b
- THEN c
#### Scenario: Unnumbered
- GIVEN a
- WHEN b
- THEN c
`);
    const rPartialMixed1 = runChecker([partialMixedIds]);
    assert.notEqual(rPartialMixed1.status, 0);
    assert.match(`${rPartialMixed1.stdout}\n${rPartialMixed1.stderr}`, /partial upgrade|mixed/i);
    const rPartialMixed2 = runChecker(['--legacy', partialMixedIds]);
    assert.notEqual(rPartialMixed2.status, 0);
    assert.match(`${rPartialMixed2.stdout}\n${rPartialMixed2.stderr}`, /partial upgrade|mixed/i);
  });
});

test('ledger: declared legacy previous file supports voluntary upgrade and rejects silent ID loss', () => {
  withTempDir((dir) => {
    const legacyNoIds = writeSpec(dir, 'legacy-plain.md', `# Legacy spec

Status: Approved 2026-10-01 (approved in chat by the user)

## Requirements

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
`);
    const upgradedFromPlain = writeSpec(dir, 'upgraded-plain.md', makeV1Spec({ revision: '1' }));
    const rPlainUpgrade = runChecker(['--legacy', upgradedFromPlain, legacyNoIds]);
    assert.equal(rPlainUpgrade.status, 0, `voluntary upgrade from plain legacy must pass\n${rPlainUpgrade.stdout}${rPlainUpgrade.stderr}`);
    assert.match(rPlainUpgrade.stdout, /\bvalid transition\b/);

    const rWithoutFlag = runChecker([upgradedFromPlain, legacyNoIds]);
    assert.notEqual(rWithoutFlag.status, 0, 'unversioned previous file without --legacy must fail');

    const legacyWithIds = writeSpec(dir, 'legacy-with-ids.md', `# Pre-v1 spec with IDs

Status: Approved 2026-11-01 (approved in chat by the user)

## Requirements

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.
`);

    const upgradedPreserving = writeSpec(dir, 'upgraded-preserving.md', makeV1Spec({
      revision: '1',
      requirementsBody: `### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
#### Scenario: R1-S3 Rate limit
- GIVEN 3 emails sent
- WHEN a 4th is requested
- THEN it is blocked.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S2 | 1 | Consolidated during upgrade | - |'],
    }));
    const rPreserve = runChecker(['--legacy', upgradedPreserving, legacyWithIds]);
    assert.equal(rPreserve.status, 0, `voluntary upgrade preserving preexisting IDs must pass\n${rPreserve.stdout}${rPreserve.stderr}`);
    assert.match(rPreserve.stdout, /\bvalid transition\b/);

    const upgradedSilentLoss = writeSpec(dir, 'upgraded-silent-loss.md', makeV1Spec({
      revision: '1',
      requirementsBody: `### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.`,
      highestRows: ['| R1 | 1 |'],
      retiredRows: [],
    }));
    const rSilentLoss = runChecker(['--legacy', upgradedSilentLoss, legacyWithIds]);
    assert.notEqual(rSilentLoss.status, 0, 'silent loss of preexisting ID R1-S2 must fail');
    assert.match(`${rSilentLoss.stdout}\n${rSilentLoss.stderr}`, /R1-S2/);
  });
});

test('ledger: whole requirement disappearance fails if dropped and passes when high-water mark and retirements stay', () => {
  withTempDir((dir) => {
    const rev1 = writeSpec(dir, 'rev1.md', makeV1Spec({
      revision: '1',
      requirementsBody: `### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.

### R2. Admin reset [Could]
The service SHALL support admin reset.
#### Scenario: R2-S1 Admin triggers reset
- GIVEN an admin
- WHEN reset is triggered
- THEN one link is sent.`,
      highestRows: ['| R1 | 1 |', '| R2 | 1 |'],
    }));

    const rev2Dropped = writeSpec(dir, 'rev2-dropped.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.`,
      highestRows: ['| R1 | 1 |'],
      retiredRows: [],
    }));
    const rDropped = runChecker([rev2Dropped, rev1]);
    assert.notEqual(rDropped.status, 0);
    assert.match(`${rDropped.stdout}\n${rDropped.stderr}`, /R2/);

    const rev2Retained = writeSpec(dir, 'rev2-retained.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.`,
      highestRows: ['| R1 | 1 |', '| R2 | 1 |'],
      retiredRows: ['| R2-S1 | 2 | Admin reset removed from scope | - |'],
    }));
    const rRetained = runChecker([rev2Retained, rev1]);
    assert.equal(rRetained.status, 0, `retaining R2 high-water mark and retirement must pass\n${rRetained.stdout}${rRetained.stderr}`);
    assert.match(rRetained.stdout, /\bvalid transition\b/);
  });
});

test('ledger: partial change document with ADDED/MODIFIED/REMOVED headings is rejected', () => {
  withTempDir((dir) => {
    const deltaDoc = writeSpec(dir, 'delta.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### REMOVED

### R2. Admin reset [Could]
Removed from scope.

### MODIFIED

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.`,
      highestRows: ['| R1 | 1 |'],
    }));
    const res = runChecker([deltaDoc]);
    assert.notEqual(res.status, 0);
    assert.match(`${res.stdout}\n${res.stderr}`, /complete snapshot|ADDED|MODIFIED|REMOVED|change/i);
  });
});

test('ledger: revision progression, duplicate retired row, and chained retired successor', () => {
  withTempDir((dir) => {
    const rev2 = writeSpec(dir, 'rev2.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset [Must]
The service SHALL send reset links.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.
#### Scenario: R1-S3 Token delivery
- GIVEN a registered email
- WHEN submitted
- THEN one token is sent.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S1 | 2 | Replaced by token delivery | R1-S3 |'],
    }));

    const rev2Same = writeSpec(dir, 'rev2-same.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset [Must]
The service SHALL send reset links.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.
#### Scenario: R1-S3 Token delivery
- GIVEN a registered email
- WHEN submitted
- THEN one token is sent.`,
      highestRows: ['| R1 | 3 |'],
      retiredRows: ['| R1-S1 | 2 | Replaced by token delivery | R1-S3 |'],
    }));
    const rSameRev = runChecker([rev2Same, rev2]);
    assert.notEqual(rSameRev.status, 0);
    assert.match(`${rSameRev.stdout}\n${rSameRev.stderr}`, /revision/i);

    const rev3Chained = writeSpec(dir, 'rev3-chained.md', makeV1Spec({
      revision: '3',
      requirementsBody: `### R1. Reset [Must]
The service SHALL send reset links.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.
#### Scenario: R1-S4 Signed link delivery
- GIVEN a registered email
- WHEN submitted
- THEN one signed link is sent.`,
      highestRows: ['| R1 | 4 |'],
      retiredRows: [
        '| R1-S1 | 2 | Replaced by token delivery | R1-S3 |',
        '| R1-S3 | 3 | Replaced by signed link delivery | R1-S4 |',
      ],
    }));
    const rChained = runChecker([rev3Chained, rev2]);
    assert.equal(rChained.status, 0, `chained retired successor must pass\n${rChained.stdout}${rChained.stderr}`);
    assert.match(rChained.stdout, /\bvalid transition\b/);

    const dupRetired = writeSpec(dir, 'dup-retired.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset [Must]
The service SHALL send reset links.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: [
        '| R1-S1 | 2 | First | - |',
        '| R1-S1 | 2 | Duplicate | - |',
      ],
    }));
    const rDupRetired = runChecker([dupRetired]);
    assert.notEqual(rDupRetired.status, 0);
    assert.match(`${rDupRetired.stdout}\n${rDupRetired.stderr}`, /R1-S1/);
  });
});

test('ledger: valid transition requires exactly one Status: Approved on previous file while Draft current and single-file stay valid', () => {
  withTempDir((dir) => {
    const rev1Draft = writeSpec(dir, 'rev1-draft.md', makeV1Spec({ status: 'Draft', revision: '1' }));
    const rev1NoStatus = writeSpec(dir, 'rev1-no-status.md', makeV1Spec({ revision: '1' }).replace(/^Status:.*\n/m, ''));
    const rev1DupStatus = writeSpec(
      dir,
      'rev1-dup-status.md',
      makeV1Spec({ status: 'Approved 2026-12-01 (approved in chat by the user)', revision: '1' })
        .replace(/^Size:/m, 'Status: Draft\nSize:'),
    );
    const rev1BadDate = writeSpec(dir, 'rev1-bad-date.md', makeV1Spec({ status: 'Approved 2026-02-30', revision: '1' }));
    const rev1ApprovedDateOnly = writeSpec(dir, 'rev1-approved-date.md', makeV1Spec({ status: 'Approved 2026-12-01', revision: '1' }));
    const rev1ApprovedSuffix = writeSpec(
      dir,
      'rev1-approved-suffix.md',
      makeV1Spec({ status: 'Approved 2026-12-01 (approved in chat by the user; edited that day: wording)', revision: '1' }),
    );
    const rev1ApprovedBare = writeSpec(dir, 'rev1-approved-bare.md', makeV1Spec({ status: 'Approved', revision: '1' }));
    const rev2Draft = writeSpec(dir, 'rev2-draft.md', makeV1Spec({ status: 'Draft', revision: '2' }));

    for (const [label, prevPath] of [
      ['Draft previous', rev1Draft],
      ['missing Status previous', rev1NoStatus],
      ['duplicate Status previous', rev1DupStatus],
      ['invalid calendar date previous', rev1BadDate],
    ]) {
      const r = runChecker([rev2Draft, prevPath]);
      assert.notEqual(r.status, 0, `${label} must fail`);
      assert.match(`${r.stdout}\n${r.stderr}`, /Status|Approved/i, `${label} must explain Status: Approved requirement`);
    }

    for (const [label, prevPath] of [
      ['Approved with date', rev1ApprovedDateOnly],
      ['Approved with date and suffix', rev1ApprovedSuffix],
      ['Approved bare', rev1ApprovedBare],
    ]) {
      const r = runChecker([rev2Draft, prevPath]);
      assert.equal(r.status, 0, `${label} with Draft current must pass\n${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /\bvalid transition\b/);
    }

    const legacyDraftPrev = writeSpec(dir, 'legacy-draft-prev.md', `# Legacy draft

Status: Draft

## Requirements

### R1. Reset [Must]
The service SHALL send reset links.
#### Scenario: Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
`);
    const v1FromLegacyDraft = runChecker(['--legacy', rev2Draft, legacyDraftPrev]);
    assert.notEqual(v1FromLegacyDraft.status, 0, 'Draft legacy previous must fail transition');
    assert.match(`${v1FromLegacyDraft.stdout}\n${v1FromLegacyDraft.stderr}`, /Status|Approved/i);

    // Single-file Draft checks remain unaffected
    const singleDraftV1 = runChecker([rev1Draft]);
    assert.equal(singleDraftV1.status, 0);
    assert.match(singleDraftV1.stdout, /\bunchecked transition\b/);

    const singleDraftLegacy = runChecker([legacyDraftPrev]);
    assert.equal(singleDraftLegacy.status, 0);
    assert.match(singleDraftLegacy.stdout, /\blegacy\b/);
  });
});

test('ledger: empty active requirement owner is rejected in v1 while whole requirement retirement passes', () => {
  withTempDir((dir) => {
    const rev1 = writeSpec(dir, 'rev1.md', makeV1Spec({ revision: '1' }));
    const rev2EmptyOwner = writeSpec(dir, 'rev2-empty-owner.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.`,
      highestRows: ['| R1 | 2 |'],
      retiredRows: [
        '| R1-S1 | 2 | Removed behavior A | - |',
        '| R1-S2 | 2 | Removed behavior B | - |',
      ],
    }));

    const rSingle = runChecker([rev2EmptyOwner]);
    assert.notEqual(rSingle.status, 0, 'active requirement with zero active scenarios must fail single check');
    assert.match(`${rSingle.stdout}\n${rSingle.stderr}`, /R1/);

    const rTrans = runChecker([rev2EmptyOwner, rev1]);
    assert.notEqual(rTrans.status, 0, 'active requirement with zero active scenarios must fail transition');
    assert.match(`${rTrans.stdout}\n${rTrans.stderr}`, /R1/);

    const rev2WholeRetire = writeSpec(dir, 'rev2-whole-retire.md', makeV1Spec({
      revision: '2',
      requirementsBody: `### R2. New login rule [Must]
The auth service SHALL validate sessions.
#### Scenario: R2-S1 Valid session
- GIVEN a valid session
- WHEN a request arrives
- THEN access is granted.`,
      highestRows: ['| R1 | 2 |', '| R2 | 1 |'],
      retiredRows: [
        '| R1-S1 | 2 | Whole R1 removed | - |',
        '| R1-S2 | 2 | Whole R1 removed | - |',
      ],
    }));
    const rWhole = runChecker([rev2WholeRetire, rev1]);
    assert.equal(rWhole.status, 0, `whole requirement retirement must pass\n${rWhole.stdout}${rWhole.stderr}`);
    assert.match(rWhole.stdout, /\bvalid transition\b/);
  });
});

test('ledger: near-miss Scenario headings outside fences fail in v1 while prose and fenced examples pass', () => {
  withTempDir((dir) => {
    const nearMisses = [
      { name: 'missing colon after Scenario', line: '#### Scenario R1-S1: duplicate', id: /R1-S1/ },
      { name: 'space before colon', line: '#### Scenario : R1-S1 duplicate', id: /R1-S1/ },
      { name: 'missing space after colon', line: '#### Scenario:R1-S1 compact', id: /R1-S1/ },
      { name: 'lowercase scenario heading', line: '#### scenario: R1-S1 lowercase', id: /R1-S1/ },
      { name: 'level 3 Scenario heading', line: '### Scenario: R1-S1 wrong level', id: /R1-S1/ },
      { name: 'level 5 Scenario heading', line: '##### Scenario: R1-S1 wrong level', id: /R1-S1/ },
      { name: 'heading with ID but no Scenario keyword', line: '#### R1-S1 Missing keyword', id: /R1-S1/ },
    ];

    for (const [idx, nm] of nearMisses.entries()) {
      const doc = writeSpec(dir, `nearmiss-${idx}.md`, makeV1Spec({
        requirementsBody: `### R1. Reset link handling [Must]
WHEN a user submits the reset form, the auth service SHALL send one reset link.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN the user submits the reset form
- THEN one reset email is sent.
${nm.line}
- GIVEN extra
- WHEN extra
- THEN extra.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN the user submits the reset form
- THEN no account state is revealed.`,
      }));
      const r = runChecker([doc]);
      assert.notEqual(r.status, 0, `${nm.name} must fail in v1`);
      assert.match(`${r.stdout}\n${r.stderr}`, nm.id, `${nm.name} must report offending ID`);
    }

    const strayNearMiss = writeSpec(dir, 'nearmiss-stray.md', makeV1Spec({
      extraTail: '## Notes\n\n#### Scenario R1-S1: stray outside requirements\n',
    }));
    const rStray = runChecker([strayNearMiss]);
    assert.notEqual(rStray.status, 0, 'stray near-miss Scenario heading outside Requirements must fail');
    assert.match(`${rStray.stdout}\n${rStray.stderr}`, /R1-S1/);

    const proseAndFenced = writeSpec(dir, 'prose-and-fenced.md', makeV1Spec({
      extraTail: [
        '## Notes',
        '',
        'Prose mention of Scenario R1-S1: keep this behavior aligned with Scenario : R1-S2.',
        '- Bullet mentioning Scenario: R1-S1 is prose, not a heading.',
        '',
        '```markdown',
        '#### Scenario R1-S1: duplicate inside backtick fence',
        '#### Scenario : R1-S2 duplicate inside backtick fence',
        '```',
        '',
        '~~~markdown',
        '##### scenario: R1-S1 inside tilde fence',
        '~~~',
      ].join('\n'),
    }));
    const rOk = runChecker([proseAndFenced]);
    assert.equal(rOk.status, 0, `prose and fenced examples must pass\n${rOk.stdout}${rOk.stderr}`);
    assert.match(rOk.stdout, /\bunchecked transition\b/);
  });
});

test('ledger: legacy grouping headings report legacy alone, unchecked transition on --legacy upgrade, and stay rejected in v1', () => {
  withTempDir((dir) => {
    const legacySubDelta = writeSpec(dir, 'legacy-sub-delta.md', `# Legacy spec with grouping headings

Status: Approved 2026-11-01 (approved in chat by the user)

## Requirements

### MODIFIED

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
`);
    const legacyH2Delta = writeSpec(dir, 'legacy-h2-delta.md', `# Legacy spec with H2 grouping headings

Status: Approved 2026-11-01 (approved in chat by the user)

## MODIFIED

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
`);

    for (const [label, p] of [
      ['legacy with ### MODIFIED', legacySubDelta],
      ['legacy with ## MODIFIED', legacyH2Delta],
    ]) {
      const rUnmarked = runChecker([p]);
      assert.equal(rUnmarked.status, 0, `${label} unmarked single file must pass\n${rUnmarked.stdout}${rUnmarked.stderr}`);
      assert.match(rUnmarked.stdout, /\blegacy\b/);

      const rFlagged = runChecker(['--legacy', p]);
      assert.equal(rFlagged.status, 0, `${label} --legacy single file must pass\n${rFlagged.stdout}${rFlagged.stderr}`);
      assert.match(rFlagged.stdout, /\blegacy\b/);

      const v1Target = writeSpec(dir, `v1-from-${label.replace(/\W+/g, '-')}.md`, makeV1Spec({ status: 'Draft', revision: '1' }));
      const rUpgrade = runChecker(['--legacy', v1Target, p]);
      assert.equal(rUpgrade.status, 0, `${label} --legacy upgrade must pass\n${rUpgrade.stdout}${rUpgrade.stderr}`);
      assert.match(rUpgrade.stdout, /\bunchecked transition\b/);
      assert.doesNotMatch(rUpgrade.stdout, /\bvalid transition\b/);
    }

    const legacyDeltaWithIds = writeSpec(dir, 'legacy-delta-ids.md', `# Legacy spec with grouping headings and IDs

Status: Approved 2026-11-01 (approved in chat by the user)

## Requirements

### MODIFIED

### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.
#### Scenario: R1-S2 Unknown email
- GIVEN an unknown email
- WHEN submitted
- THEN no account state is revealed.
`);
    const v1PreservingIds = writeSpec(dir, 'v1-preserve-delta-ids.md', makeV1Spec({ status: 'Draft', revision: '1' }));
    const rDeltaIdsOk = runChecker(['--legacy', v1PreservingIds, legacyDeltaWithIds]);
    assert.equal(rDeltaIdsOk.status, 0, `legacy delta with IDs preserved must exit 0\n${rDeltaIdsOk.stdout}${rDeltaIdsOk.stderr}`);
    assert.match(rDeltaIdsOk.stdout, /\bunchecked transition\b/);
    assert.doesNotMatch(rDeltaIdsOk.stdout, /\bvalid transition\b/);

    const v1DroppingId = writeSpec(dir, 'v1-drop-delta-id.md', makeV1Spec({
      status: 'Draft',
      revision: '1',
      requirementsBody: `### R1. Reset link [Must]
The service SHALL send reset links.
#### Scenario: R1-S1 Valid email
- GIVEN a registered email
- WHEN submitted
- THEN one link is sent.`,
      highestRows: ['| R1 | 1 |'],
    }));
    const rDeltaIdsLoss = runChecker(['--legacy', v1DroppingId, legacyDeltaWithIds]);
    assert.notEqual(rDeltaIdsLoss.status, 0, 'silent ID loss from legacy delta file must still fail');
    assert.match(`${rDeltaIdsLoss.stdout}\n${rDeltaIdsLoss.stderr}`, /R1-S2/);
  });
});

test('author: SKILL.md body stays at most 24,000 bytes and points to references/spec-ids.md', () => {
  const skillText = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8');
  const fmMatch = skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert(fmMatch, 'SKILL.md must have YAML frontmatter');
  const body = skillText.slice(fmMatch[0].length);
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert(bodyBytes <= 24000, `SKILL.md body is ${bodyBytes} bytes, exceeding 24,000-byte limit`);
  assert.match(skillText, /references\/spec-ids\.md/, 'SKILL.md must point to references/spec-ids.md');
});

test('author: references/spec-ids.md covers identity rules, snapshot handling, manual checks, examples, and voluntary legacy adoption', () => {
  const idsPath = resolve(skillRoot, 'references/spec-ids.md');
  assert(existsSync(idsPath), 'references/spec-ids.md must exist');
  const text = readFileSync(idsPath, 'utf8');

  for (const [label, pattern] of [
    ['Scenario format v1', /Scenario format: v1/],
    ['Revision header', /Revision:/],
    ['Scenario history v1 section', /## Scenario history v1/],
    ['Highest issued table', /### Highest issued/],
    ['Retired scenarios table', /### Retired scenarios/],
    ['CLI command', /node <skill-folder>\/scripts\/check-scenario-ids\.mjs/],
    ['previous-approved.md scratch snapshot', /previous-approved\.md/],
    ['outside repository scratch removal', /outside the repository[\s\S]*remove/i],
    ['resumed draft sources including Git', /Git/],
    ['hosts without file access', /without file access/i],
    ['disclose unchecked transition', /unchecked transition/i],
    ['advance revision once per approval cycle', /once per approval cycle/i],
    ['reserve IDs even in drafts', /draft/i],
    ['retain maxima after requirement removal', /removal/i],
    ['manual semantic comparison', /semantic/i],
    ['splits, moves, merges, replacements', /split[\s\S]*move[\s\S]*merge[\s\S]*replace/i],
    ['rename and reorder preserve IDs', /rename[\s\S]*reorder/i],
    ['resolve ADDED, MODIFIED, REMOVED before validating', /ADDED[\s\S]*MODIFIED[\s\S]*REMOVED/],
    ['never pass partial change document', /partial change/i],
    ['fresh approval on edits', /fresh approval/i],
    ['manual fallback when Node unavailable', /Node.*unavailable|without Node/i],
    ['no compulsory legacy edit', /legacy[\s\S]*(voluntary|without.*edit|original path)/i],
    ['voluntary legacy adoption retains preexisting IDs and approval scope', /preexisting IDs[\s\S]*approval scope|approval scope[\s\S]*preexisting/i],
  ]) {
    assert.match(text, pattern, `references/spec-ids.md missing: ${label}`);
  }

  // Extract fenced small and full spec examples from references/spec-ids.md and validate both with CLI
  const fencedSpecs = [...text.matchAll(/```markdown\r?\n([\s\S]*?)\r?\n```/g)]
    .map((m) => m[1])
    .filter((block) => /Scenario format: v1/.test(block));
  assert(fencedSpecs.length >= 2, `expected small and full spec examples in references/spec-ids.md, found ${fencedSpecs.length}`);
  assert(fencedSpecs.some((b) => /Size:\s*small\b/.test(b)), 'expected a small spec example');
  assert(fencedSpecs.some((b) => /Size:\s*full\b/.test(b)), 'expected a full spec example');

  withTempDir((dir) => {
    for (const [idx, block] of fencedSpecs.entries()) {
      const p = writeSpec(dir, `example-${idx}.md`, `${block}\n`);
      const res = runChecker([p]);
      assert.equal(res.status, 0, `spec-ids.md example ${idx} must pass CLI\n${res.stdout}${res.stderr}`);
      assert.match(res.stdout, /\bunchecked transition\b/);
    }
  });
});

test('author: spec-template.md, requirements.md, and quality-check.md integrate v1 scenario IDs', () => {
  const templateText = readFileSync(resolve(skillRoot, 'references/spec-template.md'), 'utf8');
  assert.match(templateText, /Scenario format: v1/);
  assert.match(templateText, /Revision: 1/);
  assert.match(templateText, /#### Scenario: R1-S1 /);
  assert.match(templateText, /#### Scenario: R1-S2 /);
  assert.match(templateText, /## Scenario history v1/);
  assert.match(templateText, /### Highest issued/);
  assert.match(templateText, /### Retired scenarios/);
  assert.match(templateText, /references\/spec-ids\.md/);

  const reqText = readFileSync(resolve(skillRoot, 'references/requirements.md'), 'utf8');
  assert.match(reqText, /R1-S1|R<n>-S<m>/);
  assert.match(reqText, /references\/spec-ids\.md/);

  const qcText = readFileSync(resolve(skillRoot, 'references/quality-check.md'), 'utf8');
  assert.match(qcText, /node <skill-folder>\/scripts\/check-scenario-ids\.mjs/);
  assert.match(qcText, /references\/spec-ids\.md/);
  assert.match(qcText, /semantic/i);
});

test('author: template-based initial document passes CLI and transitions to next revision', () => {
  const templateText = readFileSync(resolve(skillRoot, 'references/spec-template.md'), 'utf8');
  const match = templateText.match(/```markdown\r?\n([\s\S]*?)\r?\n```/);
  assert(match, 'spec-template.md must include a fenced markdown template');
  const rawTemplate = match[1];

  const rev1Text = rawTemplate
    .replace('# <Spec title in plain words>', '# Password reset links')
    .replace(/^Status:.*$/m, 'Status: Approved 2026-12-13 (approved in chat by the user)')
    .replace(/^Size:.*$/m, 'Size: small    Mode: quick    Type: feature')
    .replace(/^Source:.*$/m, 'Source: conversation 2026-12-13')
    .replace(/ \(required[^)]*\)/g, '')
    .replace(/ \(optional[^)]*\)/g, '')
    .replace('### R1. <short name>  [Must | Should | Could]', '### R1. Reset link delivery  [Must]')
    .replace('<One requirement sentence with SHALL, written per references/requirements.md.>', 'WHEN a user submits the reset form, the auth service SHALL send one reset email.')
    .replace('#### Scenario: R1-S1 <name>', '#### Scenario: R1-S1 Registered email')
    .replace('#### Scenario: R1-S2 <negative case name>', '#### Scenario: R1-S2 Unknown email');

  withTempDir((dir) => {
    const rev1Path = writeSpec(dir, 'template-rev1.md', `${rev1Text}\n`);
    const r1 = runChecker([rev1Path]);
    assert.equal(r1.status, 0, `template rev 1 must pass CLI\n${r1.stdout}${r1.stderr}`);
    assert.match(r1.stdout, /\bunchecked transition\b/);

    const rev2Text = rev1Text
      .replace(/^Revision: 1$/m, 'Revision: 2')
      .replace(
        /#### Scenario: R1-S1 Registered email[\s\S]*?(?=\n## )/,
        [
          '#### Scenario: R1-S2 Unregistered email',
          '- GIVEN an unknown email',
          '- WHEN the user submits the reset form',
          '- THEN no email is sent, and account existence is not revealed.',
          '#### Scenario: R1-S1 Confirmed registered email',
          '- GIVEN a registered email',
          '- WHEN the user submits the reset form',
          '- THEN one reset email is sent.',
          '#### Scenario: R1-S3 Rate limit exceeded',
          '- GIVEN three reset emails were sent in the past hour',
          '- WHEN the user submits a fourth request',
          '- THEN the request is rejected, and no fourth email is sent.',
        ].join('\n'),
      )
      .replace('| R1 | 2 |', '| R1 | 3 |');

    const rev2Path = writeSpec(dir, 'template-rev2.md', `${rev2Text}\n`);
    const r2 = runChecker([rev2Path, rev1Path]);
    assert.equal(r2.status, 0, `template rev 2 transition must pass CLI\n${r2.stdout}${r2.stderr}`);
    assert.match(r2.stdout, /\bvalid transition\b/);
  });
});

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test('package: AGENTS.md includes ledger-preserving forward rollback guidance', () => {
  const agentsText = readFileSync(resolve(repoRoot, 'AGENTS.md'), 'utf8');
  assert.match(agentsText, /mstack-write-specs[\s\S]*Scenario format: v1/);
  assert.match(agentsText, /check-scenario-ids\.mjs/);
  assert.match(agentsText, /rollback[\s\S]*forward version bump/i);
  assert.match(agentsText, /preserv[\s\S]*(ledger|retired|Scenario history v1)/i);
});

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function assertVersionAtLeast(actual, minimum, label = 'version') {
  const actualParts = parseVersion(actual);
  assert.ok(actualParts, `${label}: invalid version ${JSON.stringify(actual)} (expected strict x.y.z)`);
  const minParts = parseVersion(minimum);
  assert.ok(minParts, `${label}: invalid minimum version ${JSON.stringify(minimum)} (expected strict x.y.z)`);
  for (let i = 0; i < 3; i += 1) {
    if (actualParts[i] !== minParts[i]) {
      assert.ok(actualParts[i] > minParts[i], `${label}: ${actual} must be at least ${minimum}`);
      return;
    }
  }
}

function assertSyncedVersionsAtLeast(versions, minimum, label) {
  assert.ok(Array.isArray(versions) && versions.length > 0, `${label}: expected at least one version`);
  assertVersionAtLeast(versions[0], minimum, label);
  for (const version of versions.slice(1)) {
    assert.equal(version, versions[0], `${label}: copies differ (${versions.join(', ')})`);
  }
}

test('package: version floor check compares numeric segments and rejects malformed, prerelease, older, and unsynchronized copies', () => {
  for (const [actual, min] of [
    ['0.4.5', '0.4.5'],
    ['0.4.6', '0.4.5'],
    ['0.4.10', '0.4.9'],
    ['0.5.0', '0.4.5'],
    ['1.0.0', '0.4.5'],
    ['0.20.5', '0.20.5'],
    ['0.20.6', '0.20.5'],
    ['0.20.10', '0.20.9'],
    ['0.21.0', '0.20.5'],
    ['1.0.0', '0.20.5'],
  ]) {
    assert.doesNotThrow(() => assertVersionAtLeast(actual, min, 'test version'), `${actual} >= ${min}`);
  }

  for (const [actual, min] of [
    ['0.4.4', '0.4.5'],
    ['0.3.99', '0.4.5'],
    ['0.20.4', '0.20.5'],
    ['0.19.99', '0.20.5'],
    ['0.20.9', '0.20.10'],
    ['0.99.99', '1.0.0'],
  ]) {
    assert.throws(() => assertVersionAtLeast(actual, min, 'test version'), `${actual} < ${min} must fail`);
  }

  for (const bad of [
    '',
    '0.4',
    '0.4.5.1',
    'v0.4.5',
    '0.4.05',
    '0.04.5',
    '0.4.5 ',
    ' 0.4.5',
    '0.4.5\n',
    '0.4.x',
    '0.4.5-rc.1',
    '0.4.6-alpha.1',
    '0.4.5+build.1',
    '0.4.9007199254740992',
    null,
    undefined,
    45,
  ]) {
    assert.throws(() => assertVersionAtLeast(bad, '0.4.5', 'test version'), `invalid ${JSON.stringify(bad)} must fail`);
  }

  assert.throws(() => assertVersionAtLeast('0.4.6', '0.4.5-rc.1', 'test version'), 'prerelease minimum must fail');
  assert.doesNotThrow(() => assertSyncedVersionsAtLeast(['0.4.6', '0.4.6'], '0.4.5', 'sync'));
  assert.throws(() => assertSyncedVersionsAtLeast(['0.4.6', '0.4.7'], '0.4.5', 'sync'), 'differing copies above floor must fail');
  assert.throws(() => assertSyncedVersionsAtLeast(['0.20.6', '0.20.10'], '0.20.5', 'sync'), 'differing metadata copies above floor must fail');
});

test('package: manifests, registries, and unchanged mstack-auto routing are synchronized', () => {
  const ccPlugin = JSON.parse(readFileSync(resolve(repoRoot, 'plugins/mstack-write-specs/.claude-plugin/plugin.json'), 'utf8'));
  const cxPlugin = JSON.parse(readFileSync(resolve(repoRoot, 'plugins/mstack-write-specs/.codex-plugin/plugin.json'), 'utf8'));
  const agyPlugin = JSON.parse(readFileSync(resolve(repoRoot, 'plugins/mstack-write-specs/.antigravity-plugin/plugin.json'), 'utf8'));
  const ccMarket = JSON.parse(readFileSync(resolve(repoRoot, '.claude-plugin/marketplace.json'), 'utf8'));
  const cxMarket = JSON.parse(readFileSync(resolve(repoRoot, '.agents/plugins/marketplace.json'), 'utf8'));

  const ccEntry = ccMarket.plugins.find((p) => p.name === 'mstack-write-specs');
  const cxEntry = cxMarket.plugins.find((p) => p.name === 'mstack-write-specs');
  assert(ccEntry && cxEntry, 'both registries must list mstack-write-specs');

  assertSyncedVersionsAtLeast(
    [ccPlugin.version, cxPlugin.version, agyPlugin.version, ccEntry.version, cxEntry.version],
    '0.4.5',
    'mstack-write-specs version',
  );
  assertSyncedVersionsAtLeast(
    [ccMarket.metadata?.version, cxMarket.metadata?.version],
    '0.20.5',
    'marketplace metadata.version',
  );

  const autoSkill = readFileSync(resolve(repoRoot, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'), 'utf8');
  const writeSpecsRows = autoSkill
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('|') && l.split('|')[2]?.trim() === '`mstack-write-specs`');
  assert.equal(writeSpecsRows.length, 1, 'mstack-auto routing must keep exactly one unchanged row for mstack-write-specs');
  assert.match(writeSpecsRows[0], /Claude Code, Codex, Antigravity/);
  assert.match(writeSpecsRows[0], /`mstack-plan`/);
});

test('package: eval fixture, copied and symlinked installs, read-only inputs, and exact README command work', () => {
  const evalDir = resolve(skillRoot, 'evals/scenario-ids');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert(existsSync(resolve(evalDir, rel)), `missing eval file evals/scenario-ids/${rel}`);
  }
  const evalEntries = readdirSync(evalDir).sort();
  assert.deepEqual(evalEntries, ['case.yaml', 'graders', 'place-files.sh', 'prompt.md'],
    'place-files.sh must generate both snapshots without additional files in evals/scenario-ids/');

  const readmeText = readFileSync(resolve(repoRoot, 'README.md'), 'utf8');
  const cmdMatch = readmeText.match(/node <skill-folder>\/scripts\/check-scenario-ids\.mjs ([^\n`]+)/);
  assert(cmdMatch, 'README.md must document exact node <skill-folder>/scripts/check-scenario-ids.mjs command');
  assert.match(readmeText, /project root[\s\S]*installed `mstack-write-specs` skill folder/i);
  assert.match(readmeText, /docs\/specs\/reset-rev2\.md/);
  assert.match(readmeText, /docs\/specs\/reset-rev1\.md/);
  assert.match(readmeText, /rollback[\s\S]*forward version bump/i);

  withTempDir((dir) => {
    const fixtureWork = join(dir, 'fixture-work');
    const copiedSkill = join(dir, 'copied-skill');
    const symlinkSkill = join(dir, 'symlink-skill');

    cpSync(skillRoot, copiedSkill, { recursive: true });
    symlinkSync(skillRoot, symlinkSkill, 'dir');

    // Run place-files.sh to generate both fixture snapshots
    const mkdirRes = spawnSync('bash', ['-c', 'mkdir -p "$1" && cd "$1" && bash "$2"', '_', fixtureWork, resolve(evalDir, 'place-files.sh')], {
      encoding: 'utf8',
    });
    assert.equal(mkdirRes.status, 0, `place-files.sh failed\n${mkdirRes.stdout}${mkdirRes.stderr}`);

    const rev1 = join(fixtureWork, 'docs/specs/reset-rev1.md');
    const rev2 = join(fixtureWork, 'docs/specs/reset-rev2.md');
    assert(existsSync(rev1), 'place-files.sh must generate docs/specs/reset-rev1.md');
    assert(existsSync(rev2), 'place-files.sh must generate docs/specs/reset-rev2.md');

    const beforeHash1 = sha256File(rev1);
    const beforeHash2 = sha256File(rev2);

    const readmeArgs = cmdMatch[1].trim().split(/\s+/);
    assert.deepEqual(readmeArgs, ['docs/specs/reset-rev2.md', 'docs/specs/reset-rev1.md'],
      'README command must pass example paths docs/specs/reset-rev2.md docs/specs/reset-rev1.md');

    // Run literal README command form from project root against copied and symlinked skill folders
    const copyRun = spawnSync(process.execPath, [join(copiedSkill, 'scripts/check-scenario-ids.mjs'), ...readmeArgs], {
      cwd: fixtureWork,
      encoding: 'utf8',
    });
    assert.equal(copyRun.status, 0, `copied install CLI failed\n${copyRun.stdout}${copyRun.stderr}`);
    assert.match(copyRun.stdout, /\bvalid transition\b/);

    const linkRun = spawnSync(process.execPath, [join(symlinkSkill, 'scripts/check-scenario-ids.mjs'), ...readmeArgs], {
      cwd: fixtureWork,
      encoding: 'utf8',
    });
    assert.equal(linkRun.status, 0, `symlinked install CLI failed\n${linkRun.stdout}${linkRun.stderr}`);
    assert.match(linkRun.stdout, /\bvalid transition\b/);

    // Verify neither input file changed
    assert.equal(sha256File(rev1), beforeHash1, 'reset-rev1.md must not be modified by CLI');
    assert.equal(sha256File(rev2), beforeHash2, 'reset-rev2.md must not be modified by CLI');
  });
});

test('package: eval fixture keeps R1-S1 and R1-S2 GIVEN/WHEN/THEN identical across rename and reorder', () => {
  const evalDir = resolve(skillRoot, 'evals/scenario-ids');
  const extractGwt = (text, id) => {
    const m = text.match(new RegExp(`^#### Scenario: ${id} .*\\r?\\n((?:- (?:GIVEN|WHEN|THEN) .*\\r?\\n?)+)`, 'm'));
    assert(m, `missing GIVEN/WHEN/THEN block for ${id}`);
    return m[1].trim().split(/\r?\n/);
  };

  withTempDir((dir) => {
    const fixtureWork = join(dir, 'fixture-work');
    const mkdirRes = spawnSync('bash', ['-c', 'mkdir -p "$1" && cd "$1" && bash "$2"', '_', fixtureWork, resolve(evalDir, 'place-files.sh')], {
      encoding: 'utf8',
    });
    assert.equal(mkdirRes.status, 0, `place-files.sh failed\n${mkdirRes.stdout}${mkdirRes.stderr}`);

    const rev1Text = readFileSync(join(fixtureWork, 'docs/specs/reset-rev1.md'), 'utf8');
    const rev2Text = readFileSync(join(fixtureWork, 'docs/specs/reset-rev2.md'), 'utf8');
    assert.deepEqual(
      extractGwt(rev2Text, 'R1-S1'),
      extractGwt(rev1Text, 'R1-S1'),
      'eval fixture R1-S1 GIVEN/WHEN/THEN must stay identical across rename and reorder',
    );
    assert.deepEqual(
      extractGwt(rev2Text, 'R1-S2'),
      extractGwt(rev1Text, 'R1-S2'),
      'eval fixture R1-S2 GIVEN/WHEN/THEN must stay identical across rename and reorder',
    );
  });
});
