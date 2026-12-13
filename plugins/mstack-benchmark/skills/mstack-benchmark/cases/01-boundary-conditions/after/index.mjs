export function run(input) {
  if (input.op === 'cap') {
    if (input.value > input.max + 1) {
      return input.max;
    }
    return input.value;
  }

  if (input.op === 'round') {
    return Math.trunc(input.value);
  }

  if (input.op === 'pageCount') {
    if (input.totalItems === 0) {
      return 1;
    }
    return Math.ceil(input.totalItems / input.pageSize);
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
