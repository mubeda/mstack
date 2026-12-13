export function run(input) {
  const { limit, expectedThread, returns } = input;
  if (!Number.isInteger(limit) || limit < 0 || !Array.isArray(returns)) {
    throw new Error('limit and returns are required');
  }

  let used = 0;
  for (const item of returns) {
    const consumesRound = item.thread !== expectedThread || !item.accepted;
    if (consumesRound) {
      used += 1;
    }
  }

  return Math.max(0, limit - used);
}
