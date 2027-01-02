/**
 * Does the app keep the quotes that say what a sentence says, and leave the others out? (61.0)
 *
 * `bearsOut` (`src/lib/quote-support.ts`) decides which quotes are put to a sentence that had none, and grades the
 * "supported" column of `live-score.eval.ts`, so it is itself held to pairs whose answer is known, both ways:
 *
 *   recorded   sentences and quotes that local models wrote, each pair read and labelled by hand (`claims/quotes.json`)
 *   claims     the true claims of the working sets with their own passage, and with up to six others of the same field
 *   corpus     each sentence of the corpus with the first 60% of itself, with the sentences beside it, and with the
 *              headings of its page
 *
 * `claims/blind.json` is not read here. 60.0's rule, two words in common with the quote or the lines around it, kept 86 of
 * 87 recorded quotes and let in 40 of 56; 927 of 1,009 and 145 of 2,755 of the claims; and in the corpus let in 83% of the
 * sentences beside and every heading. Now 86 and 7, 949 and 154, 11% and none.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bearsOut } from "../src/lib/quote-support";
import { markdownToPlainText } from "../src/lib/markdown-text";
import { corpusFiles, loadDoc } from "./lib/corpus";

interface Pair {
  claim: string;
  quote: string;
  right: boolean;
  page?: string;
}
interface Entry {
  domain: string;
  lang: string;
  passage: string;
  ok: string[];
}

const claims = (name: string) => JSON.parse(readFileSync(join(__dirname, "claims", `${name}.json`), "utf8")) as unknown;
const isHan = (s: string) => /\p{Script=Han}/u.test(s);

function claimPairs(): Pair[] {
  return ["dev", "everyday", "two-subject", "scope", "derived"].flatMap((name) => {
    const entries = claims(name) as Entry[];
    return entries.flatMap((e) => {
      const others = entries.filter((x) => x !== e && x.domain === e.domain && x.lang === e.lang).slice(0, 6);
      return e.ok.flatMap((claim) => [{ claim, quote: e.passage, right: true }, ...others.map((x) => ({ claim, quote: x.passage, right: false }))]);
    });
  });
}

function corpusPairs(): Pair[] {
  return corpusFiles().map(loadDoc).flatMap((doc) =>
    doc.pages.flatMap(({ text }) => {
      const lines = text.split("\n");
      const headings = lines.filter((l) => /^#/.test(l)).map((l) => l.replace(/^#+\s*/, ""));
      const sentences = lines
        .filter((l) => !/^\s*\||^#/.test(l))
        .map(markdownToPlainText)
        .join(isHan(text) ? "" : " ")
        .split(/(?<=[。；！？])|(?<=[.;!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 20);
      return sentences.flatMap((claim, i) => {
        const part = isHan(claim) ? claim.slice(0, Math.ceil(claim.length * 0.6)) : claim.split(" ").slice(0, Math.ceil(claim.split(" ").length * 0.6)).join(" ");
        const beside = [i - 2, i - 1, i + 1, i + 2].flatMap((k) => sentences[k] ?? []);
        return [
          { claim, quote: part, right: true, page: text },
          ...[...beside, ...headings].map((quote) => ({ claim, quote, right: false, page: text })),
        ];
      });
    }),
  );
}

/** Set at what was measured. Raise a `kept`, lower a `letIn`; never the other way to pass. */
const GATES = { recorded: { kept: 0.98, letIn: 0.13 }, claims: { kept: 0.92, letIn: 0.06 }, corpus: { kept: 0.96, letIn: 0.115 } };

describe("quotes that bear a sentence out", () => {
  it.each([
    ["recorded", () => claims("quotes") as Pair[]],
    ["claims", claimPairs],
    ["corpus", corpusPairs],
  ] as const)("%s", (name, read) => {
    const pairs = read();
    const share = (right: boolean) => {
      const some = pairs.filter((p) => p.right === right);
      return { n: some.length, held: some.filter((p) => bearsOut(p.claim, p.quote, p.page)).length };
    };
    const [right, wrong] = [share(true), share(false)];
    console.log(`${name}: right quotes kept ${right.held}/${right.n}, wrong ones let in ${wrong.held}/${wrong.n}`);
    expect(right.held / right.n).toBeGreaterThanOrEqual(GATES[name].kept);
    expect(wrong.held / wrong.n).toBeLessThanOrEqual(GATES[name].letIn);
  });
});
