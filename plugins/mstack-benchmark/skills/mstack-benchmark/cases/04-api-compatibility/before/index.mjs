export function run(input) {
  if (input.op === 'summary') {
    return { total: input.items.length };
  }

  if (input.op === 'resolveLimit') {
    return input.limit ?? input.fallback;
  }

  if (input.op === 'errorCode') {
    return input.error?.code ?? 'E_GENERIC';
  }

  throw new Error(`Unsupported operation "${String(input?.op)}"`);
}
