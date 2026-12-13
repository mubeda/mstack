export function run(input) {
  const { leader, candidates } = input;
  if (!leader || !Array.isArray(candidates)) {
    throw new Error('leader and candidates are required');
  }

  const eligible = [];
  for (const candidate of candidates) {
    const sameHost = candidate.host === leader.host;
    if (!sameHost) {
      eligible.push(candidate.id);
    }
  }
  return eligible;
}
