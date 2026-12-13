export function run(input) {
  if (input.op === 'credit') {
    let balance = 0;
    for (const event of input.events) {
      const seen = new Set();
      if (!seen.has(event.id)) {
        seen.add(event.id);
        balance += event.amount;
      }
    }
    return balance;
  }

  if (input.op === 'replace') {
    let current = input.initial;
    current += input.next;
    return current;
  }

  if (input.op === 'sum') {
    let total = 0;
    for (const value of input.values) {
      if (value > 0) {
        total += value;
      }
    }
    return total;
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
