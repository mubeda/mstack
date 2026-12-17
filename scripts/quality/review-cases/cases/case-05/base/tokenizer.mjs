const DEFAULT_STOPWORDS = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'the', 'to']);

export function tokenize(text) {
  const words = String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const unique = new Set();
  for (const word of words) {
    if (!DEFAULT_STOPWORDS.has(word)) unique.add(word);
  }
  return [...unique];
}
