import { createIndex } from './index.mjs';

export function createSearchService() {
  const index = createIndex();

  function add(doc) {
    index.add(doc);
  }

  function search(query) {
    return index.search(query);
  }

  return { add, search };
}
