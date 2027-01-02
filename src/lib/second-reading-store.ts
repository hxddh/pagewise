import { notifyChecks, results } from "./citation-check-store";

/**
 * What the quick model said of an answer's sentences (50.0): `second-reading.ts`
 * asks, `withClaim` in `citation-check.ts` reads. Kept by the words compared,
 * not by document or page, so a verdict can never be applied to other words.
 */
const readings = new Map<string, boolean>();
let revision = 0;

/** Moves with every new verdict: an answer's sentences are read again then (58.0), those with no chip among them. */
export function readingsRevision(): number {
  return revision;
}

/** cyrb53 of the claim and the passage: what the conversation keeps, instead of the passage. */
export function readingKey(claim: string, passage: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  const s = `${claim}\0${passage}`;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** A hard mismatch let go (62.0) is kept under a key of its own: a letter among twelve said of the same words is not that. */
export const clearedKey = (claim: string, passage: string): string => `${readingKey(claim, passage)}+`;

/** Whether the model, asked of this sentence alone and then to work it out, found it right both times. */
export function clearedOf(claim: string, passage: string): boolean {
  return readings.size > 0 && readings.get(clearedKey(claim, passage)) === false;
}

/** True: the passage contradicts the claim. False: it does not. Undefined: nobody has asked. */
export function readingOf(claim: string, passage: string): boolean | undefined {
  return readings.size === 0 ? undefined : readings.get(readingKey(claim, passage));
}

export function noteReadings(said: Readonly<Record<string, boolean>>): void {
  let fresh = false;
  for (const [key, wrong] of Object.entries(said)) {
    if (readings.get(key) === wrong) continue;
    readings.set(key, wrong);
    fresh = true;
  }
  if (!fresh) return;
  revision += 1;
  // Readers are told by the check object: a new one each, so that every sentence is read again.
  for (const [key, check] of results) if (check.status === "located") results.set(key, { ...check });
  notifyChecks();
}

export function forgetReadings(): void {
  readings.clear();
}
