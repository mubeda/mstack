import { buildGraph } from './graph.mjs';
import { createStateStore } from './state.mjs';

export function createScheduler(jobs, { maxConcurrent = 4, maxPerGroup = Infinity } = {}) {
  const graph = buildGraph(jobs);
  const state = createStateStore(jobs);

  function nextBatch(nowMs = 0) {
    const available = Math.max(0, maxConcurrent - state.countRunning());
    if (available === 0) return [];
    const candidates = graph.getReadyIds(state, nowMs);
    const batch = [];
    for (const id of candidates) {
      if (batch.length >= available) break;
      const group = graph.getJob(id)?.group ?? 'default';
      if (state.countRunningInGroup(group) >= maxPerGroup) continue;
      state.markRunning(id);
      batch.push(id);
    }
    return batch;
  }

  function markSucceeded(id) {
    state.markSucceeded(id);
  }

  function markFailed(id, nowMs = 0) {
    const outcome = state.markFailed(id, nowMs);
    if (outcome.permanent) {
      for (const depId of graph.getTransitiveDependents(id)) {
        state.markCancelled(depId);
      }
    }
  }

  function cancel(id) {
    if (!state.markCancelled(id)) return false;
    for (const depId of graph.getTransitiveDependents(id)) {
      state.markCancelled(depId);
    }
    return true;
  }

  function getStatus(id) {
    return state.getStatus(id);
  }

  return { nextBatch, markSucceeded, markFailed, cancel, getStatus };
}
