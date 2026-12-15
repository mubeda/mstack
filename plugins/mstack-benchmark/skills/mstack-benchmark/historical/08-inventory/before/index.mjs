export function run(input) {
  const { required, detected } = input;
  if (!Array.isArray(required) || !Array.isArray(detected)) {
    throw new Error('required and detected must be arrays');
  }

  const present = new Set();
  for (const entry of detected) {
    if (entry && typeof entry.name === 'string' && entry.installed === true) {
      present.add(entry.name);
    }
  }

  const missing = required.filter((name) => !present.has(name));
  return { missingCount: missing.length, missing };
}
