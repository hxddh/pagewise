/**
 * The words an answer would quote for this claim: the passage's sentence that
 * shares most with it (a table, or a claim in another language, is quoted whole).
 */
export function quoteFor(claim: string, passage: string): string {
  if (passage.includes("|")) return passage;
  const parts = (t: string) => new Set(t.toLowerCase().match(/\d[\d,.]*\d|\d|[a-z]{4,}|[\u4e00-\u9fff]{2}/g) ?? []);
  const mine = parts(claim);
  let best = passage;
  let most = 0;
  for (const sentence of passage.split(/(?<=[。；])|(?<=[.;])\s+(?=[A-Z])/)) {
    const shared = [...parts(sentence)].filter((w) => mine.has(w)).length;
    if (shared > most) [best, most] = [sentence.trim(), shared];
  }
  return best;
}
