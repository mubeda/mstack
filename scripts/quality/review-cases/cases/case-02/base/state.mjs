export function createStateStore(jobs) {
  const entries = new Map();
  for (const job of jobs) {
    entries.set(job.id, {
      id: job.id,
      status: 'pending',
      attempts: 0
    });
  }

  function getStatus(id) {
    return entries.get(id)?.status;
  }

  function markRunning(id) {
    const entry = entries.get(id);
    entry.status = 'running';
    entry.attempts += 1;
  }

  function markSucceeded(id) {
    entries.get(id).status = 'succeeded';
  }

  function markFailed(id) {
    entries.get(id).status = 'failed';
  }

  function countRunning() {
    let count = 0;
    for (const entry of entries.values()) {
      if (entry.status === 'running') count += 1;
    }
    return count;
  }

  return { getStatus, markRunning, markSucceeded, markFailed, countRunning };
}
