export function run(input) {
  const { originalId, copies, targetRound } = input;
  if (typeof originalId !== 'string' || !Array.isArray(copies) || !Number.isInteger(targetRound)) {
    throw new Error('originalId, copies and targetRound are required');
  }

  const selected = copies.find((entry) => entry.round === targetRound);
  return selected ? selected.id : originalId;
}
