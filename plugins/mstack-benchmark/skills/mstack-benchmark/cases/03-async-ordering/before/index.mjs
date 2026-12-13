function createDefaultSignals() {
  const events = [];
  return {
    events,
    waitFor(name) {
      events.push(name);
      return Promise.resolve(name);
    },
    record(event) {
      events.push(event);
    }
  };
}

export async function run(input, signals = createDefaultSignals()) {
  if (input.op === 'order') {
    return Promise.all(input.items.map((item) => signals.waitFor(item)));
  }

  if (input.op === 'failure') {
    return Promise.all([
      signals.waitFor('resolveA'),
      signals.waitFor('rejectB')
    ]);
  }

  if (input.op === 'wait') {
    await Promise.all([
      signals.waitFor('first'),
      signals.waitFor('second')
    ]);
    signals.record('done');
    return signals.events;
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
