export function buildGraph(jobs) {
  const byId = new Map();
  const dependents = new Map();
  for (const job of jobs) {
    byId.set(job.id, job);
    dependents.set(job.id, []);
  }
  for (const job of jobs) {
    for (const dep of job.dependsOn ?? []) {
      if (!byId.has(dep)) throw new Error(`Unknown dependency: ${dep}`);
      dependents.get(dep).push(job.id);
    }
  }

  function getReadyIds(stateStore, nowMs) {
    const ready = [];
    for (const job of jobs) {
      if (!stateStore.isEligible(job.id, nowMs)) continue;
      const depsMet = (job.dependsOn ?? []).every((dep) => stateStore.getStatus(dep) === 'succeeded');
      if (depsMet) ready.push(job);
    }
    ready.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return ready.map((job) => job.id);
  }

  function getTransitiveDependents(id) {
    const visited = new Set();
    const queue = [...(dependents.get(id) ?? [])];
    while (queue.length > 0) {
      const current = queue.shift();
      if (visited.has(current)) continue;
      visited.add(current);
      for (const next of dependents.get(current) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }
    return [...visited];
  }

  function getJob(id) {
    return byId.get(id);
  }

  return { getReadyIds, getTransitiveDependents, getJob };
}
