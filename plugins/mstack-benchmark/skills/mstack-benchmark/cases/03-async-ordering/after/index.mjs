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
    const out = [];
    await Promise.all(
      input.items.map(async (item) => {
        out.push(await signals.waitFor(item));
      })
    );
    return out;
  }

  if (input.op === 'failure') {
    const settled = await Promise.allSettled([
      signals.waitFor('resolveA'),
      signals.waitFor('rejectB')
    ]);
    return settled.filter((entry) => entry.status === 'fulfilled').map((entry) => entry.value);
  }

  if (input.op === 'wait') {
    await Promise.race([
      signals.waitFor('first'),
      signals.waitFor('second')
    ]);
    signals.record('done');
    return signals.events;
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
