/**
 * Would a second reading by the quick model help the claim check? (50.0)
 *
 * The rules in `citation-check.ts` pass what they cannot settle. This asks a
 * model about the same sentences and prints what each way of joining the two
 * verdicts would miss and wrongly flag. It needs a model, so it runs only when
 * one is named, and gates nothing:
 *
 *   PW_CLAIMS_MODEL=qwen2.5:7b [PW_CLAIMS_URL=http://localhost:11434] [PW_CLAIMS_SET=dev|blind] \
 *   [PW_CLAIMS_EVERY=3] npx vitest run --config eval/vitest.config.ts eval/claims-model.eval.ts
 *
 * Only totals are printed for blind.json, as in `claims.eval.ts`.
 */
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateClaimAgainstPassage } from "../src/lib/citation-check";
import { quoteFor } from "./claims-quote";

interface Entry {
  passage: string;
  ok: string[];
  bad: Array<{ claim: string; why: string }>;
}

const MODEL = process.env.PW_CLAIMS_MODEL;
const URL_ = process.env.PW_CLAIMS_URL ?? "http://localhost:11434";
const SET = process.env.PW_CLAIMS_SET === "blind" ? "blind" : "dev";
const EVERY = Number(process.env.PW_CLAIMS_EVERY ?? 1);
/** As many sentences as one answer's single call would carry. */
const BATCH = 6;

const PROMPT = `You check sentences against the source text they cite.
For each numbered item, compare the CLAIM with its SOURCE and answer:
- "wrong" if the claim contradicts the source: a different figure, unit, date or year, the opposite direction, a dropped or added "not", a limit turned round (at least / at most), or the wrong party or item.
- "ok" otherwise. Other words, rounding, unit conversions that come out equal, and leaving details out are all ok.
Reply with one line per item and nothing else: the number, a colon, a short comparison of the facts that matter, then => ok or => wrong.`;

async function ask(items: Array<{ passage: string; claim: string }>): Promise<Array<boolean | null>> {
  const body = items.map((x, i) => `${i + 1}. SOURCE: ${x.passage}\n   CLAIM: ${x.claim}`).join("\n\n");
  const res = await fetch(`${URL_}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 600, messages: [{ role: "system", content: PROMPT }, { role: "user", content: body }] }),
  });
  const text = ((await res.json()) as { choices: Array<{ message: { content: string } }> }).choices[0]!.message.content;
  return items.map((_, i) => {
    const line = text.split("\n").find((l) => new RegExp(`^\\W*${i + 1}\\s*[.:]`).test(l));
    const said = line?.match(/=>\W*(ok|wrong)/i)?.[1];
    return said ? said.toLowerCase() === "wrong" : null;
  });
}

it.skipIf(!MODEL)("joins the rules and a model", { timeout: 3 * 3600_000 }, async () => {
  const entries = JSON.parse(readFileSync(join(__dirname, "claims", `${SET}.json`), "utf8")) as Entry[];
  const all = entries.flatMap((e) => [
    ...e.ok.map((claim) => ({ passage: e.passage, claim, bad: false, why: "" })),
    ...e.bad.map(({ claim, why }) => ({ passage: e.passage, claim, bad: true, why })),
  ]);
  // Spread by a fixed stride, so that a batch does not hold one passage's variants side by side.
  const picked = all.map((x, i) => ({ x, k: (i * 7919) % 100_003 })).sort((a, b) => a.k - b.k).map((o) => o.x).filter((_, i) => i % EVERY === 0);
  const start = Date.now();
  const rows: Array<{ bad: boolean; why: string; rule: boolean; model: boolean | null; claim: string; passage: string }> = [];
  const score = () => {
    const ok = rows.filter((r) => !r.bad);
    const bad = rows.filter((r) => r.bad);
    const line = (name: string, flag: (r: (typeof rows)[number]) => boolean) =>
      `  ${name.padEnd(22)} misses ${bad.filter((r) => !flag(r)).length}/${bad.length} (${((100 * bad.filter((r) => !flag(r)).length) / bad.length).toFixed(1)}%)   false marks ${ok.filter(flag).length}/${ok.length} (${((100 * ok.filter(flag).length) / ok.length).toFixed(1)}%)`;
    return [
      `${SET}, ${MODEL}, ${rows.length} sentences, ${((Date.now() - start) / rows.length).toFixed(0)} ms each, ${rows.filter((r) => r.model === null).length} unanswered`,
      line("rules", (r) => r.rule),
      line("model", (r) => r.model === true),
      line("either", (r) => r.rule || r.model === true),
      line("both", (r) => r.rule && r.model === true),
    ].join("\n");
  };
  for (let i = 0; i < picked.length; i += BATCH) {
    const batch = picked.slice(i, i + BATCH);
    const said = await ask(batch);
    batch.forEach((b, j) => rows.push({ ...b, rule: evaluateClaimAgainstPassage(b.claim, b.passage, quoteFor(b.claim, b.passage)).length > 0, model: said[j]! }));
    if ((i / BATCH) % 10 === 9) console.log(score());
  }
  console.log(score());
  if (SET === "dev") for (const r of rows.filter((r) => r.model !== null && r.model !== r.bad)) console.log(`${r.bad ? `missed (${r.why})` : "false mark"}: ${r.claim}  ⟵ ${r.passage}`);
  expect(rows.length).toBe(picked.length);
});
