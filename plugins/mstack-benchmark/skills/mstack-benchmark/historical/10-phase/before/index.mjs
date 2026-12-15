export function run(input) {
  const { listed, available } = input;
  if (!Array.isArray(listed) || !Array.isArray(available)) {
    throw new Error('listed and available must be arrays');
  }

  const known = new Set(available);
  const scheduled = [];
  const missing = [];

  for (const phaseId of listed) {
    if (!known.has(phaseId)) {
      missing.push(phaseId);
      continue;
    }
    scheduled.push(phaseId);
  }

  const blocked = missing.length > 0;
  if (blocked) {
    return { status: 'blocked', missing, scheduled: [] };
  }
  return { status: 'ready', missing: [], scheduled };
}
