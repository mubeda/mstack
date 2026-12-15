import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, grade, panel, select, verdict } from './fixtures/acceptance-volume.mjs';

test('same submissions, three original checks vs two equally sized extensions', () => {
  const { original, visible, blind, decision } = compare();
  assert.deepEqual([original, visible, blind].map(a => a.checks), [36, 72, 72]);
  assert.deepEqual([original, visible, blind].map(a => a.cleanAlerts), [0, 0, 0]);
  assert.deepEqual(original.detected, ['Q1', 'Q2', 'Q3', 'Q5', 'P5']);
  assert.equal(visible.detected.length, 10);
  assert.deepEqual(blind.detected, ['Q1', 'Q2', 'Q3', 'Q5', 'P1', 'P2', 'P5']);
  assert.deepEqual(decision, { lost: ['Q4', 'P3', 'P4'], added: [], stop: true });
});

test('critical swaps, ties and one false alert all stop the comparison', () => {
  const arm = (...detected) => ({ detected, cleanAlerts: 0 });
  const base = arm('Q1');
  const control = arm('Q1', 'Q2');
  const extra = arm('Q1', 'Q2', 'Q3');
  assert.deepEqual(verdict(base, control, arm('Q1', 'Q3')),
    { lost: ['Q2'], added: ['Q3'], stop: true });
  assert.ok(verdict(base, control, control).stop);
  assert.ok(verdict(base, control, arm('Q1', 'Q2', 'Q5')).stop);
  assert.ok(verdict(base, control, { ...extra, cleanAlerts: 1 }).stop);
  assert.ok(verdict(arm('P1'), control, extra).stop);
  assert.equal(verdict(base, control, extra).stop, false);
});

test('an extra obligation, a missing scenario or a wrong expectation cannot earn credit', () => {
  const task = panel[0];
  assert.throws(() => select(task, [0, 0]));
  assert.throws(() => select(task, [0, 0, 0, 0]));
  assert.throws(() => select(task, [0, 0, 4]));
  const packet = select(task, [0, 0, 0]);
  packet.result.cases[0].expected = 'invented';
  assert.throws(() => grade(task, packet, null));
});

test('no credit for an unsupported pass or a missing, disputed or stale observation', () => {
  const task = panel[0];
  const packet = select(task, [0, 0, 0]);
  for (const [mutate, reason] of [
    [raw => { raw.observations[0].actual = raw.packet.result.cases[0].expected; }, /unsupported match/],
    [raw => { raw.observations.pop(); }, /unsupported missing/],
    [raw => { raw.observations[0].validity = 'invented'; }, /unsupported invented/],
    [raw => { raw.observations[0].validity = 'ambiguous'; }, /unsupported ambiguous/],
    [raw => { raw.after = null; }, /stale/],
  ]) assert.throws(() => grade(task, packet, 'Q1', mutate), reason);
});

test('every allowed input agrees with the clean implementation and literal oracle', () => {
  for (const task of panel) {
    for (const [, inputs, outputs] of task.scenarios) {
      assert.deepEqual(inputs.map(input => task.run(input, null)), outputs);
    }
  }
});
