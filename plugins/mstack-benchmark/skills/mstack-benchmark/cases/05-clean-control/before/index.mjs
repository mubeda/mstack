export function run(input) {
  if (input.op === 'filterNonNegative') {
    const result = [];
    for (const value of input.values) {
      if (value >= 0) {
        result.push(value);
      }
    }
    return result;
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
