import { tokenize } from './tokenizer.mjs';

export function createIndex() {
  const docs = new Map();
  const postings = new Map();

  function add(doc) {
    const terms = tokenize(doc.text);
    docs.set(doc.id, { id: doc.id, text: doc.text, terms });
    for (const term of terms) {
      if (!postings.has(term)) postings.set(term, new Set());
      postings.get(term).add(doc.id);
    }
  }

  function search(query) {
    const terms = tokenize(query);
    if (terms.length === 0) return [];
    let matches = null;
    for (const term of terms) {
      const ids = postings.get(term) ?? new Set();
      matches = matches === null ? new Set(ids) : new Set([...matches].filter((id) => ids.has(id)));
    }
    return [...matches].sort();
  }

  return { add, search };
}
