export function run(input) {
  if (input.op === 'cap') {
    if (input.value > input.max) {
      return input.max;
    }
    return input.value;
  }

  if (input.op === 'round') {
    return Math.round(input.value);
  }

  if (input.op === 'pageCount') {
    if (input.totalItems === 0) {
      return 0;
    }
    return Math.ceil(input.totalItems / input.pageSize);
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
