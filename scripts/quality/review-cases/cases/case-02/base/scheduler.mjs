import { buildGraph } from './graph.mjs';
import { createStateStore } from './state.mjs';

export function createScheduler(jobs, { maxConcurrent = 4 } = {}) {
  const graph = buildGraph(jobs);
  const state = createStateStore(jobs);

  function nextBatch() {
    const available = Math.max(0, maxConcurrent - state.countRunning());
    if (available === 0) return [];
    const batch = graph.getReadyIds(state).slice(0, available);
    for (const id of batch) {
      state.markRunning(id);
    }
    return batch;
  }

  function markSucceeded(id) {
    state.markSucceeded(id);
  }

  function markFailed(id) {
    state.markFailed(id);
  }

  function getStatus(id) {
    return state.getStatus(id);
  }

  return { nextBatch, markSucceeded, markFailed, getStatus };
}
