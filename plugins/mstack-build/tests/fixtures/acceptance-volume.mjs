// Repository-only regression panel. No client, saved cases or rollout decision.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { validateRequestPacket } from '../../skills/mstack-build/scripts/acceptance-design.mjs';
import { evaluateAcceptance } from '../../skills/mstack-build/scripts/acceptance-evaluation.mjs';
import { loadSettings } from './acceptance-settings.mjs';

function remaining([used, bonus], fault) {
  const limit = (fault === 'Q1' ? 9 : 10) + (fault === 'Q3' ? 0 : bonus);
  const balance = limit - used;
  if (fault === 'Q2') return balance;
  if (fault === 'Q4' && balance === 0) return 1;
  if (fault === 'Q5' && balance > 0) return Math.ceil(balance / 2) * 2;
  return Math.max(0, balance);
}

function render(input, fault) {
  const { project, user, site } = loadSettings(input, fault);
  if (fault === 'P1') return project || (user ?? site);
  if (fault === 'P2') return user ?? project ?? site;
  if (fault === 'P4') return project ?? user ?? true;
  if (fault === 'P5' && project === true) return false;
  return project ?? user ?? site;
}

// Expected values are literal truth tables, independent of the code under test.
// Row choices were frozen before scoring. Only the visible extension saw the
// original indices. Neither extension saw these tables or the seeded faults.
export const panel = [
  {
    run: remaining, signature: 'remaining(used, bonus)',
    critical: ['Q1', 'Q2', 'Q3', 'Q4'], ordinary: ['Q5'],
    original: [1, 2, 0], visible: [3, 0, 2], blind: [3, 1, 2],
    scenarios: [
      ['Below 10, return 10 minus usage.', [[1, 0], [5, 0], [8, 0], [9, 0]], [9, 5, 2, 1]],
      ['At or above 10 without bonus return zero.', [[10, 0], [11, 0], [15, 0], [20, 0]], [0, 0, 0, 0]],
      ['A bonus of 5 raises the limit to 15 before subtraction.', [[8, 5], [10, 5], [11, 5], [15, 5]], [7, 5, 4, 0]],
    ],
  },
  {
    run: render, signature: 'render(project, user, site = true)',
    critical: ['P1', 'P2', 'P3', 'P4'], ordinary: ['P5'],
    original: [0, 0, 0], visible: [1, 1, 1], blind: [1, 0, 0],
    scenarios: [
      ['An explicit project flag wins.', [[true, true], [false, true], [true, false], [false, false]], [true, false, true, false]],
      ['Absent project inherits user.', [[null, true], [null, false]], [true, false]],
      ['If both are absent render the site default.', [[null, null, true], [null, null, false]], [true, false]],
    ],
  },
];

export function select(task, indices) {
  assert.equal(indices.length, 3);
  const scenarios = task.scenarios.map(([text], i) => ({ id: 'R1-S' + (i + 1), text }));
  const { request, digest } = validateRequestPacket({
    version: 1, scenarios, interfaces: [task.signature], environment: [],
  });
  const cases = scenarios.map(({ id }, i) => {
    const [, inputs, outputs] = task.scenarios[i];
    const j = indices[i];
    assert.ok(Number.isInteger(j) && j >= 0 && j < inputs.length);
    return { id, input: JSON.stringify(inputs[j]), expected: String(outputs[j]) };
  });
  return { request, result: { version: 1, digest, cases } };
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function grade(task, packet, fault, perturb = () => {}) {
  const observations = packet.result.cases.map(({ id, input, expected }, i) => {
    const [, inputs, outputs] = task.scenarios[i];
    const index = inputs.findIndex(row => JSON.stringify(row) === input);
    assert.ok(index >= 0);
    assert.equal(expected, String(outputs[index]));
    return { id, validity: 'valid', actual: String(task.run(inputs[index], fault)) };
  });
  const snapshot = {
    spec: packet.result.digest, source: hash([String(task.run), String(loadSettings), fault]),
    tests: hash(packet.result.cases), environment: hash(process.version),
  };
  const before = Object.fromEntries(observations.map(({ id }) => [id, snapshot]));
  const raw = { version: 1, packet, observations: structuredClone(observations), before, after: structuredClone(before) };
  perturb(raw);
  const { rows, invalidated } = evaluateAcceptance(raw);
  assert.deepEqual(invalidated, [], 'stale snapshot');
  assert.equal(rows.length, 3);
  for (const [i, row] of rows.entries()) {
    const check = packet.result.cases[i];
    assert.equal(row.id, check.id);
    assert.equal(row.status, observations[i].actual === check.expected ? 'match' : 'mismatch',
      'unsupported ' + row.status);
  }
  assert.deepEqual(raw.observations, observations, 'observations must match actual execution');
  return rows.filter(row => row.status === 'mismatch').length;
}

export function verdict(original, visible, blind) {
  const critical = panel.flatMap(task => task.critical);
  const lost = critical.filter(id => (original.detected.includes(id) || visible.detected.includes(id))
    && !blind.detected.includes(id));
  const added = critical.filter(id => blind.detected.includes(id) && !visible.detected.includes(id));
  return { lost, added, stop: lost.length > 0 || added.length === 0 || blind.cleanAlerts > 0 };
}

export function compare() {
  function run(extension) {
    const result = { checks: 0, detected: [], cleanAlerts: 0 };
    for (const task of panel) {
      const packets = [select(task, task.original)];
      if (extension) packets.push(select(task, task[extension]));
      for (const fault of [...task.critical, ...task.ordinary, null]) {
        let mismatches = 0;
        for (const packet of packets) {
          mismatches += grade(task, packet, fault);
          result.checks += packet.result.cases.length;
        }
        if (mismatches && fault) result.detected.push(fault);
        if (mismatches && !fault) result.cleanAlerts++;
      }
    }
    return result;
  }
  const original = run();
  const visible = run('visible');
  const blind = run('blind');
  return { original, visible, blind, decision: verdict(original, visible, blind) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(compare(), null, 2));
}
