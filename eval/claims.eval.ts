/**
 * Does the claim check flag wrong sentences, and only wrong ones? (v48)
 *
 * `numbers.eval.ts` changes a digit in the document's own sentences, so it
 * never sees a correct answer in other words — and 47.1.0 shipped a check
 * that flagged "rates were lifted 25 basis points" over "raised 25 basis
 * points" with that gate green. These are sentences people wrote: true
 * paraphrases, and the errors models make, each over a real-looking passage.
 *
 *   claims/dev.json    the working set: read it, fix against it
 *   claims/blind.json  written by someone who had not seen the checker. Only
 *                      its totals are printed, so it stays a test of the
 *                      rules and not a list to fit them to. PW_CLAIMS_SHOW=1
 *                      prints its sentences; once used to change a rule, a
 *                      sentence belongs in dev.json and needs a replacement.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateClaimAgainstPassage } from "../src/lib/citation-check";

interface Entry {
  domain: string;
  lang: string;
  passage: string;
  ok: string[];
  bad: Array<{ claim: string; why: string }>;
}

/**
 * The words an answer would quote for this claim: the passage's sentence that
 * shares most with it (a table, or a claim in another language, is quoted whole).
 */
function quoteFor(claim: string, passage: string): string {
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

/**
 * Set at what 49.0 measured, not at what was hoped for (≤ 2% false alarms on
 * both): blind 27/248 and 129/240, dev 6/667 and 243/571. 48.0 on the same
 * sentences: blind 29/248 and 131/240, dev 7/667 and 256/571; 47.1: blind
 * 85/248 and 116/240, dev 228/667 and 243/571. Lower them as the check gets
 * better; never raise one to pass.
 */
export const CLAIM_GATES = {
  dev: { falseAlarms: 0.009, missed: 0.426 },
  blind: { falseAlarms: 0.109, missed: 0.538 },
};

describe.each(["dev", "blind"] as const)("claims against passages: %s", (name) => {
  const file = join(__dirname, "claims", `${name}.json`);
  it.skipIf(!existsSync(file))("flags wrong sentences and not correct ones", () => {
    const entries = JSON.parse(readFileSync(file, "utf8")) as Entry[];
    const alarms: string[] = [];
    const misses: string[] = [];
    const byWhy = new Map<string, [number, number]>();
    const byCheck = new Map<string, number>();
    let ok = 0;
    let bad = 0;
    for (const e of entries) {
      for (const claim of e.ok) {
        ok += 1;
        const why = evaluateClaimAgainstPassage(claim, e.passage, quoteFor(claim, e.passage));
        if (why.length > 0) {
          // Which check spoke, not what about: the blind set's sentences stay unread.
          const kind = /role swap/.test(why[0]!) ? "party" : /bound/.test(why[0]!) ? "bound" : /, not /.test(why[0]!) ? "direction or year" : /\d|^[一二三四五六七八九十百]+$/.test(why[0]!) ? "figure" : "negation";
          byCheck.set(kind, (byCheck.get(kind) ?? 0) + 1);
        }
        if (why.length > 0) alarms.push(`${claim}  ⟵ ${e.passage}  [${why.join("; ")}]`);
      }
      for (const { claim, why } of e.bad) {
        bad += 1;
        const [n, missed] = byWhy.get(why) ?? [0, 0];
        const caught = evaluateClaimAgainstPassage(claim, e.passage, quoteFor(claim, e.passage)).length > 0;
        byWhy.set(why, [n + 1, missed + (caught ? 0 : 1)]);
        if (!caught) misses.push(`${why}: ${claim}  ⟵ ${e.passage}`);
      }
    }
    const show = name === "dev" || process.env.PW_CLAIMS_SHOW === "1";
    console.log(
      [
        `${name}: false alarms ${alarms.length}/${ok}, missed ${misses.length}/${bad} — ` +
          [...byWhy].map(([k, [n, m]]) => `${k} ${m}/${n}`).join(", ") +
          `; alarms by check: ${[...byCheck].map(([k, n]) => `${k} ${n}`).join(", ")}`,
        ...(show ? [...alarms.map((a) => `  ALARM ${a}`), ...misses.map((m) => `  MISS  ${m}`)] : []),
      ].join("\n"),
    );
    expect(alarms.length / ok).toBeLessThanOrEqual(CLAIM_GATES[name].falseAlarms);
    expect(misses.length / bad).toBeLessThanOrEqual(CLAIM_GATES[name].missed);
  });
});
