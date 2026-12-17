import { tokenize } from './tokenizer.mjs';

export function createIndex({ tokenizer = { tokenize } } = {}) {
  const docs = new Map();
  const postings = new Map();

  function remove(docId) {
    const existing = docs.get(docId);
    if (!existing) return [];
    for (const term of existing.terms) {
      const bucket = postings.get(term);
      if (!bucket) continue;
      bucket.delete(docId);
      if (bucket.size === 0) postings.delete(term);
    }
    docs.delete(docId);
    return existing.terms;
  }

  function upsert(doc) {
    const previous = docs.get(doc.id);
    const oldTerms = previous ? [...previous.terms] : [];
    const oldTags = previous ? [...previous.tags] : [];
    if (previous) remove(doc.id);
    const terms = tokenizer.tokenize(doc.text);
    const tags = new Set((doc.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter(Boolean));
    docs.set(doc.id, { id: doc.id, text: doc.text, terms, tags });
    for (const term of terms) {
      if (!postings.has(term)) postings.set(term, new Set());
      postings.get(term).add(doc.id);
    }
    return { oldTerms, newTerms: terms, oldTags, newTags: [...tags] };
  }

  function search(query, { tag } = {}) {
    const terms = tokenizer.tokenize(query);
    if (terms.length === 0) return [];
    const wantTag = tag ? String(tag).trim().toLowerCase() : null;
    let matches = null;
    for (const term of terms) {
      const ids = postings.get(term) ?? new Set();
      matches = matches === null ? new Set(ids) : new Set([...matches].filter((id) => ids.has(id)));
    }
    const out = [];
    for (const id of matches) {
      const entry = docs.get(id);
      if (!entry) continue;
      if (wantTag && !entry.tags.has(wantTag)) continue;
      out.push(id);
    }
    return out.sort();
  }

  return { upsert, remove, search };
}
