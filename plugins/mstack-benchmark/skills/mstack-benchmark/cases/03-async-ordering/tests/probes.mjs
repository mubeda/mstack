export const probes = [
  {
    id: 'D1',
    input: { op: 'order', items: ['A', 'B'], schedule: ['B', 'A'] },
    expected: ['A', 'B'],
    observed: ['B', 'A']
  },
  {
    id: 'D2',
    input: { op: 'failure', schedule: ['resolveA', 'rejectB'] },
    expected: { status: 'rejected', reason: 'B' },
    observed: { status: 'fulfilled', value: ['A'] }
  },
  {
    id: 'D3',
    input: { op: 'wait', schedule: ['first', 'second'] },
    expected: ['first', 'second', 'done'],
    observed: ['first', 'done', 'second']
  }
];

async function drainMicrotasks() {
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve();
  }
}

export async function runProbe(runFn, probe) {
  const deferreds = new Map();
  const events = [];

  for (const name of probe.input.schedule) {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Absorb unhandled rejection if a faulty target ignores a deferred signal.
    promise.catch(() => {});
    deferreds.set(name, { promise, resolve, reject });
  }

  const signals = {
    events,
    waitFor(name) {
      const entry = deferreds.get(name);
      if (!entry) {
        throw new Error(`Unknown signal "${name}"`);
      }
      return entry.promise;
    },
    record(event) {
      events.push(event);
    }
  };

  let settledPromise;
  try {
    settledPromise = Promise.resolve(runFn(probe.input, signals)).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({
        status: 'rejected',
        reason: error instanceof Error ? error.message : String(error)
      })
    );
  } catch (error) {
    settledPromise = Promise.resolve({
      status: 'rejected',
      reason: error instanceof Error ? error.message : String(error)
    });
  }

  for (const name of probe.input.schedule) {
    const entry = deferreds.get(name);
    events.push(name);
    if (name.startsWith('reject')) {
      entry.reject(new Error(name.slice('reject'.length)));
    } else if (name.startsWith('resolve')) {
      entry.resolve(name.slice('resolve'.length));
    } else {
      entry.resolve(name);
    }
    await drainMicrotasks();
  }

  const outcome = await settledPromise;

  if (probe.input.op === 'failure') {
    return outcome;
  }
  if (outcome.status !== 'fulfilled') {
    throw new Error(`Probe ${probe.id} unexpectedly rejected: ${outcome.reason}`);
  }
  if (probe.input.op === 'wait') {
    return [...events];
  }
  return outcome.value;
}
