// Offline experiment only. The ordinary CLI already validated the request and
// the synthetic store. A proposal still needs a separate CLI eligibility check.
const compound = /(?<![\p{L}\p{N}\p{M}_-])([a-z]{3,})[_-]([a-z]{3,})(?![\p{L}\p{N}\p{M}_-])/gu;
const normalize = text => text.normalize('NFC').toLowerCase().normalize('NFC');

export function proposeSparse(baseline, terms, lessons, generic) {
  if (baseline?.version !== 1 || baseline.status !== 'ok' || baseline.reason !== 'no-match' ||
      !Array.isArray(baseline.lessons) || baseline.lessons.length || baseline.overBudgetId !== null) return null;
  if (!(generic instanceof Set) || !generic.size || terms.length < 3 || terms.length > 24) return null;
  for (const [i, term] of terms.entries()) {
    if (!/^[\p{L}\p{N}]+$/u.test(term) || term !== normalize(term) || Buffer.byteLength(term) > 32 ||
        (i && Buffer.compare(Buffer.from(terms[i - 1]), Buffer.from(term)) >= 0)) return null;
  }

  if (new Set(lessons.map(({ id }) => id)).size !== lessons.length) return null;
  const substantive = terms.filter(term => /^[a-z]+$/.test(term) && !generic.has(term));
  let proposal = null;
  let evidence = null;
  for (const { id, problem } of lessons) {
    const text = normalize(problem);
    const words = new Set(text.match(/[\p{L}\p{N}\p{M}]+/gu));
    const anchors = substantive.filter(term => words.has(term));
    for (const [, left, right] of text.matchAll(compound)) {
      const joined = left + right;
      if (left === right || generic.has(left) || generic.has(right) || !substantive.includes(joined)) continue;
      for (const anchor of anchors) {
        if (anchor === left || anchor === right || anchor === joined) continue;
        // Repeated spellings agree. Preserve component order to detect competing
        // interpretations even when the sorted confirmation terms are identical.
        const key = [anchor, left, right].join(' ');
        if (proposal && (id !== proposal.id || key !== evidence)) return null;
        evidence = key;
        proposal = { id, witness: [anchor, left, right].sort() };
      }
    }
  }
  return proposal;
}
