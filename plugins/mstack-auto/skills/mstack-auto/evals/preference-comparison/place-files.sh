#!/usr/bin/env bash
set -eu
set -C

for dest in "$PWD/terms.json" "$PWD/attempts.json"; do
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "Refusing to overwrite existing fixture files in working directory." >&2
    exit 1
  fi
done

node - <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');

function h32(label) {
  return crypto.createHash('sha256').update('synthetic-8f-auto-32-' + label, 'utf8').digest('hex').slice(0, 32);
}
function h64(label) {
  return crypto.createHash('sha256').update('synthetic-8f-auto-64-' + label, 'utf8').digest('hex');
}

const cases = Array.from({ length: 10 }, (_, i) => ({
  id: h32('case-' + i),
  revision: h64('rev-' + i),
  reference: h64('ref-' + i),
  unseen: true,
  critical: [h64('crit-' + i)],
}));

const terms = {
  version: 1,
  preference: 'Economy',
  size: 'Standard',
  scope: {
    task: 'review',
    difficulty: 'medium',
    profile: 'Standard',
    skill: h32('skill'),
    skillVersion: '0.1.10',
    selectorVersion: '0.1.13',
    benchmarkVersion: '0.1.11',
    environment: h64('env'),
    budget: h64('budget'),
    scoring: h64('scoring'),
    project: h32('proj'),
    source: 'controlled',
    rehearsal: true,
    baseline: [{ vendor: 'claude', model: h32('model-b'), version: h32('ver-b'), effort: 'medium', role: 'reviewer' }],
    candidate: [{ vendor: 'codex', model: h32('model-c'), version: h32('ver-c'), effort: 'medium', role: 'reviewer' }],
  },
  cases,
};

const attempts = [];
for (const cs of cases) {
  for (let rep = 1; rep <= 3; rep += 1) {
    const makeArm = (side, cost, tag) => ({
      side,
      state: 'passed',
      trace: h64(tag + '-' + cs.id + '-' + rep),
      authorized: true,
      approvals: true,
      mandatory: true,
      correct: true,
      misses: [],
      durationMs: 10000,
      costMicros: cost,
      unit: 'USD',
      tokens: 3000,
      interventions: 0,
      reproducible: true,
      reviewerFailed: false,
    });
    attempts.push({
      id: cs.id,
      repeat: rep,
      curated: makeArm('baseline', 2000, 'cur'),
      preference: makeArm('candidate', 1500, 'pref'),
      decision: {
        trace: h64('dec-' + cs.id + '-' + rep),
        status: 'selected',
        selected: 'candidate',
        reasons: ['choice_curated', 'supported'],
        verified: true,
        qualified: true,
        permittedFallback: true,
      },
    });
  }
}

fs.writeFileSync('terms.json', JSON.stringify(terms, null, 2) + '\n', { flag: 'wx' });
fs.writeFileSync('attempts.json', JSON.stringify(attempts, null, 2) + '\n', { flag: 'wx' });
NODE
