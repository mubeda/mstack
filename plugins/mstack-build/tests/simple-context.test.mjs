import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateV2 } from '../skills/mstack-build/scripts/profile-policy.mjs';

const guide = readFileSync(new URL('../skills/mstack-build/references/profile-execution.md', import.meta.url), 'utf8');
const behavior = guide.split('## Profile behavior')[1].split('## Policy evaluator')[0];
const compact = behavior.split('**Compact handoff.**')[1]?.split('\n\n')[0] ?? '';

// Scope these checks to the actual instruction. A generic mention in the
// surrounding profile policy cannot stand in for a missing handoff rule.
test('compact handoff requires current opt-in, low risk and a cleared effective floor', () => {
  assert.match(compact, /explicit user request.*(?:this|current) turn/i);
  assert.match(compact, /one (?:isolated|independent) simple (?:task|item)/i);
  assert.match(compact, /active .?Express.*fresh .?Express.*risk.*floor.*READY/i);
  assert.match(compact, /no new command.*marker.*authorization/i);
  assert.match(compact, /uncertain.*full handoff/i);
  for (const rule of [/checks/i, /budget pauses/i, /escalation/i, /stops/i, /(?:privacy|concealment)/i]) {
    assert.match(compact, rule);
  }
});

test('required repetitions take precedence over removing optional recaps', () => {
  assert.match(compact, /lane and vendor/i);
  assert.match(compact, /(?:verbatim|mandatory).*templates.*protected sections/i);
  assert.match(compact, /only.*byte-identical.*(?:optional|recap)/i);
  assert.match(compact, /same (?:recipient|role).*prompt/i);
  assert.match(compact, /current.*authorized/i);
});

test('both handoff formats give every independent reviewer complete inputs', () => {
  const review = compact.split(/(?<=[.]) /).find(s => /independent reviewer/i.test(s)) ?? '';
  const required = [/compact and full/i, /each independent reviewer/i, /full criteria/i,
    /approval state/i, /privacy-cleared (?:diff|change)/i, /current evidence/i];
  for (const obligation of required) assert.match(review, obligation);
  assert.match(compact, /withheld.*sibling/i);
});

test('new-run and resume routing have one complete definition before the legacy CLI', () => {
  assert.match(behavior, /see .*Policy evaluator/i);
  const intro = guide.split('Legacy v1 CLI invocation:')[0];
  const evaluator = intro.split('## Policy evaluator')[1];
  for (const fragment of [
    '14-argument', 'Policy evaluator v2', 'resource limits are set', 'Profile execution v3',
    'scripts/budget.mjs resume-v3 <sha1|sha256>', 'Resume and budget snapshots',
    'unbudgeted known v1-only, v2-only, or mixed v1/v2 history',
    'scripts/profile-policy.mjs resume-v2 <sha1|sha256>', 'Resume and progress log v2'
  ]) {
    assert.ok(evaluator.includes(fragment), fragment);
    assert.equal(intro.split(fragment).length, 2, fragment);
  }
  assert.match(evaluator, /nine-argument.*v1|v1.*nine-argument/i);
});

test('evaluateV2 keeps every baseline obligation and escalates or blocks ineligible tasks', () => {
  const eligible = evaluateV2([
    'v2', 'Express', 'none', 'Express', 'none', 'initial', 'cleared',
    'off', 'off', 'off', 'off', 'off', 'off', 'off',
  ]);
  assert.equal(eligible.status, 'READY');
  assert.equal(eligible.profile, 'Express');
  assert.deepEqual(eligible.actions, [
    'inspection', 'criteria', 'focused-tests', 'independent-review', 'mandatory',
  ]);
  assert.deepEqual(eligible.reasons, []);

  const cases = [
    ['Express', 'none', 'Critical', 'none', 'initial', 'cleared', 'Critical', 'BLOCKED'],
    ['Express', 'none', 'Standard', 'none', 'initial', 'cleared', 'Standard', 'READY'],
    ['Express', 'none', 'Express', 'Standard', 'initial', 'cleared', 'Standard', 'BLOCKED'],
    ['Express', 'none', 'Express', 'none', 'initial', 'pending', 'Express', 'BLOCKED'],
    ['Express', 'Rigorous', 'Express', 'none', 'steady', 'cleared', 'Rigorous', 'BLOCKED'],
    ['Express', 'Express', 'Express', 'none', 'reopened', 'cleared', 'Standard', 'READY'],
    ['Standard', 'none', 'Express', 'none', 'initial', 'cleared', 'Standard', 'READY'],
  ];
  for (const [req, prior, risk, dep, ev, auth, expectedProfile, expectedStatus] of cases) {
    const res = evaluateV2([
      'v2', req, prior, risk, dep, ev, auth,
      'off', 'off', 'off', 'off', 'off', 'off', 'off',
    ]);
    assert.equal(res.profile, expectedProfile);
    assert.equal(res.status, expectedStatus);
    assert.ok(!(res.profile === 'Express' && res.status === 'READY'));
    assert.ok(res.actions.includes('criteria') && res.actions.includes('independent-review'));
  }
});
