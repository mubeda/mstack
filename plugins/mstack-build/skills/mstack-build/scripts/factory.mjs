#!/usr/bin/env node
import { run } from './factory-input.mjs';

await run({
  async preflight(input) {
    const { preflight } = await import('./factory-preflight.mjs');
    const result = preflight(input);
    return [result, ['ready', 'degraded'].includes(result.status)];
  },
  async impact(input) {
    const { impact } = await import('./factory-impact.mjs');
    const result = impact(input);
    return [result, result.status === 'ready'];
  },
  async recover(input) {
    const { recover } = await import('./factory-recover.mjs');
    const result = recover(input);
    return [result, ['absent', 'completed'].includes(result.status)];
  },
  async build(input) {
    const { build } = await import('./factory-delivery.mjs');
    const result = build(input);
    return [result, result.state === 'delivered'];
  },
  async validate(input) {
    const { validateBuild } = await import('./factory-delivery.mjs');
    const result = validateBuild(input);
    return [result, result.state === 'delivered'];
  },
  async gate(input) {
    const { gate } = await import('./factory-gate.mjs');
    const result = gate(input);
    return [result, result.status === 'ready'];
  },
});
