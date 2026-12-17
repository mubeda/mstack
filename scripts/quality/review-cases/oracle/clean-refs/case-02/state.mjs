export function createStateStore(jobs) {
  const entries = new Map();
  for (const job of jobs) {
    entries.set(job.id, {
      id: job.id,
      group: job.group ?? 'default',
      status: 'pending',
      attempts: 0,
      maxRetries: job.maxRetries ?? 0,
      baseDelayMs: job.baseDelayMs ?? 100,
      nextRunAt: 0
    });
  }

  function getStatus(id) {
    return entries.get(id)?.status;
  }

  function isEligible(id, nowMs) {
    const entry = entries.get(id);
    if (!entry) return false;
    if (entry.status === 'pending') return true;
    if (entry.status === 'failed' && entry.attempts <= entry.maxRetries && nowMs >= entry.nextRunAt) {
      return true;
    }
    return false;
  }

  function markRunning(id) {
    const entry = entries.get(id);
    entry.status = 'running';
    entry.attempts += 1;
  }

  function markSucceeded(id) {
    entries.get(id).status = 'succeeded';
  }

  function markFailed(id, nowMs) {
    const entry = entries.get(id);
    entry.status = 'failed';
    if (entry.attempts <= entry.maxRetries) {
      const delay = entry.baseDelayMs * (2 ** (entry.attempts - 1));
      entry.nextRunAt = nowMs + delay;
      return { permanent: false, nextRunAt: entry.nextRunAt };
    }
    return { permanent: true, nextRunAt: null };
  }

  function markCancelled(id) {
    const entry = entries.get(id);
    if (!entry || entry.status === 'succeeded' || entry.status === 'running') return false;
    if (entry.status === 'failed' && entry.attempts > entry.maxRetries) return false;
    entry.status = 'cancelled';
    return true;
  }

  function countRunning() {
    let count = 0;
    for (const entry of entries.values()) {
      if (entry.status === 'running') count += 1;
    }
    return count;
  }

  function countRunningInGroup(group) {
    let count = 0;
    for (const entry of entries.values()) {
      if (entry.status === 'running' && entry.group === group) count += 1;
    }
    return count;
  }

  return {
    getStatus,
    isEligible,
    markRunning,
    markSucceeded,
    markFailed,
    markCancelled,
    countRunning,
    countRunningInGroup
  };
}
