export function run(input) {
  if (input.op === 'filterNonNegative') {
    return [...input.values].filter((value) => value >= 0);
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
