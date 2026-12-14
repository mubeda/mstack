#!/usr/bin/env bash
set -eu
set -C

for dest in "$PWD/simplify-freeze.json" "$PWD/simplify-bind.json" "$PWD/simplify-preview.json" "$PWD/simplify-compare.json"; do
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "Refusing to overwrite existing fixture files in working directory." >&2
    exit 1
  fi
done

node - <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}
function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(val).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(val[k])).join(',') + '}';
}
function seedHex(label) {
  return sha256('synthetic-7d-auto-eval-' + label);
}

const skill = 'sample-guard';
const baseline = seedHex('baseline-snap');
const candidate = seedHex('candidate-snap');
const conditions = seedHex('matched-conditions');
const method = 2;
const designer = seedHex('independent-designer');
const author = seedHex('candidate-author');
const reviewer = seedHex('independent-reviewer');

const cases = [];
for (let i = 1; i <= 10; i += 1) {
  const id = 'req-case-' + String(i).padStart(2, '0');
  cases.push({
    id,
    caseDigest: seedHex('case-' + id),
    assertions: ['a01', 'a02', 'a03'],
    contract: ['a01', 'a02', 'a03'],
  });
}

function makeReceipt(caseDef, snap, passed, tag) {
  const terms7b = {
    version: 1,
    skill,
    assertions: caseDef.assertions,
    contract: caseDef.contract,
    caseDigest: caseDef.caseDigest,
    snapshotDigest: snap,
  };
  const termsDigest = sha256(canonicalJson(['mstack-regression-7b-v1', terms7b]));
  const failed = caseDef.assertions.filter((_, idx) => !passed[idx]);
  const cSet = new Set(caseDef.contract);
  const cFail = failed.filter((x) => cSet.has(x)).length;
  const ncFail = failed.length - cFail;
  const status = cFail === cSet.size && ncFail === 0 ? 'reproduced' : cFail === 0 && ncFail > 0 ? 'unrelated' : 'insufficient';
  return {
    version: 1,
    status,
    skill,
    termsDigest,
    caseDigest: caseDef.caseDigest,
    snapshotDigest: snap,
    gradingDigest: seedHex('grade-' + caseDef.id + '-' + tag),
    failed,
    confirmation: 'caller-asserted',
    developmentAuthorized: false,
  };
}

const frozen = {
  version: 1,
  skill,
  baseline,
  conditions,
  method,
  cases,
  basis: {
    kind: 'duplicate',
    evidenceDigest: seedHex('duplication-evidence'),
    baselineBytes: 420,
    attested: true,
    defect: false,
  },
  check: {
    reviewer: designer,
    attestedAt: '2026-12-14T12:00:00Z',
  },
};
const caseSetDigest = sha256(canonicalJson(['mstack-simplify-cases-7d-v1', frozen]));
const bind = {
  version: 1,
  frozen,
  caseSetDigest,
  author,
  candidate,
  edit: {
    candidateBytes: 340,
    addedLines: 0,
    removedLines: 2,
    diffDigest: seedHex('private-diff'),
    justified: true,
  },
};
const termsDigest = sha256(canonicalJson(['mstack-simplify-7d-v1', bind]));

const pairs = [];
for (let ci = 0; ci < cases.length; ci += 1) {
  const c = cases[ci];
  for (let rep = 1; rep <= 3; rep += 1) {
    const beforePassed = [true, true, true];
    const afterPassed = ci === 0 && rep === 1 ? [true, false, true] : [true, true, true];
    pairs.push({
      id: c.id,
      rep,
      before: {
        conditions,
        method,
        receipt: makeReceipt(c, baseline, beforePassed, 'b-' + rep),
        passed: beforePassed,
        confirmed: true,
      },
      after: {
        conditions,
        method,
        receipt: makeReceipt(c, candidate, afterPassed, 'a-' + rep),
        passed: afterPassed,
        confirmed: true,
      },
    });
  }
}

const comparisonDigest = sha256(canonicalJson(['mstack-simplify-result-7d-v1', termsDigest, pairs]));
const preview = {
  version: 1,
  terms: bind,
  pairs,
  review: null,
};
const compare = {
  version: 1,
  terms: bind,
  pairs,
  review: {
    comparisonDigest,
    author,
    reviewer,
    independent: true,
    complete: true,
    open: 0,
    findingsDigest: seedHex('review-findings'),
  },
};

fs.writeFileSync('simplify-freeze.json', JSON.stringify(frozen, null, 2) + '\n', { flag: 'wx' });
fs.writeFileSync('simplify-bind.json', JSON.stringify(bind, null, 2) + '\n', { flag: 'wx' });
fs.writeFileSync('simplify-preview.json', JSON.stringify(preview, null, 2) + '\n', { flag: 'wx' });
fs.writeFileSync('simplify-compare.json', JSON.stringify(compare, null, 2) + '\n', { flag: 'wx' });
NODE
