const DEFAULT_STOPWORDS = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'the', 'to']);

export function tokenize(text, stopwords = DEFAULT_STOPWORDS) {
  const words = String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const unique = new Set();
  for (const word of words) {
    if (!stopwords.has(word)) unique.add(word);
  }
  return [...unique];
}

export function createTokenizer({ extraStopwords = [] } = {}) {
  const stopwords = new Set(DEFAULT_STOPWORDS);
  for (const word of extraStopwords) {
    const clean = String(word).trim().toLowerCase();
    if (clean) stopwords.add(clean);
  }
  return {
    tokenize: (text) => tokenize(text, stopwords)
  };
}
