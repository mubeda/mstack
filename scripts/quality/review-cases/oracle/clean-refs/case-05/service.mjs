import { createIndex } from './index.mjs';
import { createTokenizer } from './tokenizer.mjs';

export function createSearchService({ extraStopwords = [], cacheLimit = 64 } = {}) {
  const tokenizer = createTokenizer({ extraStopwords });
  const index = createIndex({ tokenizer });
  const cache = new Map();

  function invalidateTerms(terms) {
    if (terms.size === 0) return;
    for (const [key, entry] of cache.entries()) {
      for (const term of entry.terms) {
        if (terms.has(term)) {
          cache.delete(key);
          break;
        }
      }
    }
  }

  function sameTagSet(a, b) {
    if (a.length !== b.length) return false;
    const setB = new Set(b);
    return a.every((tag) => setB.has(tag));
  }

  function upsert(doc) {
    const { oldTerms, newTerms, oldTags, newTags } = index.upsert(doc);
    const oldSet = new Set(oldTerms);
    const newSet = new Set(newTerms);
    const changedTerms = new Set();
    for (const term of oldSet) {
      if (!newSet.has(term)) changedTerms.add(term);
    }
    for (const term of newSet) {
      if (!oldSet.has(term)) changedTerms.add(term);
    }
    if (!sameTagSet(oldTags, newTags)) {
      for (const term of oldSet) changedTerms.add(term);
      for (const term of newSet) changedTerms.add(term);
    }
    invalidateTerms(changedTerms);
  }

  function remove(docId) {
    const removedTerms = index.remove(docId);
    invalidateTerms(new Set(removedTerms));
  }

  function search(query, { tag } = {}) {
    const normTag = tag ? String(tag).trim().toLowerCase() : '';
    const terms = tokenizer.tokenize(query).sort();
    const cacheKey = `${normTag}\0${terms.join(' ')}`;
    if (cache.has(cacheKey)) {
      const hit = cache.get(cacheKey);
      cache.delete(cacheKey);
      cache.set(cacheKey, hit);
      return [...hit.results];
    }
    const results = index.search(query, { tag });
    if (cache.size >= cacheLimit) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
    cache.set(cacheKey, { terms, results });
    return [...results];
  }

  return { upsert, remove, search };
}
