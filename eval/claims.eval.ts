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
 *   claims/everyday.json  everyday opposites and fair rounding (56.0),
 *                      written before the rules for them (`claim-opposites.ts`).
 *   claims/two-subject.json  passages that say one thing of one subject and
 *                      the opposite of another (57.0): right claims on either,
 *                      and wrong ones with the subject exchanged.
 *   claims/scope.json  "in every case" for "only if", all for some, below for
 *                      above, no consent for consent, cause for correlation (58.0).
 *   padded             the working set again, each passage beside a sentence
 *                      about something else that has a "not" in it (57.0).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateClaimAgainstPassage } from "../src/lib/citation-check";
import { quoteFor } from "./claims-quote";

interface Entry {
  domain: string;
  lang: string;
  passage: string;
  ok: string[];
  bad: Array<{ claim: string; why: string }>;
}

/**
 * Set at what 49.0 measured, not at what was hoped for (≤ 2% false alarms on
 * both): blind 27/248 and 129/240, dev 6/667 and 243/571; 54.0 (`claim-contrasts.ts`):
 * blind 27/248 and 123/240, dev 6/667 and 217/571. 48.0 on the same
 * sentences: blind 29/248 and 131/240, dev 7/667 and 256/571; 47.1: blind
 * 85/248 and 116/240, dev 228/667 and 243/571. Lower them as the check gets
 * better; never raise one to pass.
 */
export const CLAIM_GATES = {
  dev: { falseAlarms: 0.009, missed: 0.381 },
  blind: { falseAlarms: 0.109, missed: 0.513 },
  // 55.0: 4/52 and 35/46.
  everyday: { falseAlarms: 0, missed: 0.31 },
  // 56.0: 26/129 and 41/77; 7/602 and 173/517.
  "two-subject": { falseAlarms: 0, missed: 0.54 },
  // 58.0: figures and dates worked out from the passage. 57.0: 16/41 and 15/44.
  derived: { falseAlarms: 0, missed: 0.341 },
  // 58.0: limits dropped or turned round (`claim-limits.ts`). 57.0: 1/120 and 56/57.
  scope: { falseAlarms: 0.009, missed: 0.246 },
  padded: { falseAlarms: 0.007, missed: 0.333 },
};

/** A neighbour a passage could have: about nothing the claims speak of, with a denial in it. */
const NEIGHBOUR = { en: " Visitors may not park in front of the loading bay.", zh: "访客不得在装卸区门前停车。" };
const padded = (e: Entry): Entry => ({ ...e, passage: `${e.passage}${/[一-鿿]/.test(e.passage) ? NEIGHBOUR.zh : NEIGHBOUR.en}` });

describe.each(["dev", "blind", "everyday", "two-subject", "derived", "scope", "padded"] as const)("claims against passages: %s", (name) => {
  const file = join(__dirname, "claims", `${name === "padded" ? "dev" : name}.json`);
  it.skipIf(!existsSync(file))("flags wrong sentences and not correct ones", () => {
    const read = JSON.parse(readFileSync(file, "utf8")) as Entry[];
    // A table is quoted whole, and a sentence under it is no row of it.
    const entries = name === "padded" ? read.filter((e) => !e.passage.includes("|")).map(padded) : read;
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
    const show = name !== "blind" || process.env.PW_CLAIMS_SHOW === "1";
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
