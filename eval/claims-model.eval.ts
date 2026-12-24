/**
 * Would a second reading by the quick model help the claim check? (50.0)
 *
 * The rules in `citation-check.ts` pass what they cannot settle. This asks a
 * model about the same sentences and prints what each way of joining the two
 * verdicts would miss and wrongly flag. It needs a model, so it runs only when
 * one is named, and gates nothing:
 *
 *   PW_CLAIMS_MODEL=qwen2.5:7b [PW_CLAIMS_URL=http://localhost:11434] [PW_CLAIMS_SET=dev|blind] \
 *   [PW_CLAIMS_EVERY=3] npx vitest run --config eval/vitest.config.ts eval/claims-model.eval.ts \
 *   --disableConsoleIntercept   (without it an agent's terminal shows no totals)
 *
 * Only totals are printed for blind.json, as in `claims.eval.ts`.
 */
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateClaimAgainstPassage } from "../src/lib/citation-check";
import { COMPARE_PROMPT, COMPARE_TOKENS, compareRequest, parseCompared, parseSecondReading, SECOND_READING_PROMPT, secondReadingRequest } from "../src/lib/second-reading-prompt";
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

/** The model's odds that each claim is wrong, 0 to 1; null where it gave no letter. */
async function ask(items: Array<{ passage: string; claim: string }>): Promise<Array<number | null>> {
  const res = await fetch(`${URL_}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 40, logprobs: true, top_logprobs: 5, messages: [{ role: "system", content: SECOND_READING_PROMPT }, { role: "user", content: secondReadingRequest(items) }] }),
  });
  type Top = { token: string; logprob: number };
  const choice = ((await res.json()) as { choices: Array<{ message: { content: string }; logprobs?: { content?: Array<Top & { top_logprobs: Top[] }> } }> }).choices[0]!;
  const letters = (choice.logprobs?.content ?? []).filter((t) => /^\s*[SD]\s*$/.test(t.token));
  const plain = parseSecondReading(choice.message.content, items.length);
  return items.map((_, i) => {
    const t = letters[i];
    if (!t || plain[i] === null) return plain[i] === null ? null : Number(plain[i]);
    const p = (l: string) => t.top_logprobs.filter((x) => x.token.trim() === l).reduce((n, x) => n + Math.exp(x.logprob), 0);
    return p("D") / (p("D") + p("S") || 1);
  });
}

/** What the app asks about a sentence it would mark (51.0): true, still a contradiction. */
async function askAgain(x: { passage: string; claim: string }): Promise<boolean> {
  const res = await fetch(`${URL_}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: COMPARE_TOKENS + 300, messages: [{ role: "system", content: COMPARE_PROMPT }, { role: "user", content: compareRequest(x) }] }),
  });
  const said = ((await res.json()) as { choices: Array<{ message: { content: string } }> }).choices[0]!.message.content;
  return parseCompared(said) !== false;
}

it.skipIf(!MODEL)("joins the rules and a model", { timeout: 3 * 3600_000 }, async () => {
  const entries = JSON.parse(readFileSync(join(__dirname, "claims", `${SET}.json`), "utf8")) as Entry[];
  const all = entries.flatMap((e) => [
    ...e.ok.map((claim) => ({ passage: e.passage, claim, bad: false, why: "" })),
    ...e.bad.map(({ claim, why }) => ({ passage: e.passage, claim, bad: true, why })),
  ]);
  // Spread by a fixed stride, so that a batch does not hold one passage's variants side by side.
  const picked = all.map((x, i) => ({ x, k: (i * 7919) % 100_003 })).sort((a, b) => a.k - b.k).map((o) => o.x).filter((_, i) => i % EVERY === Math.min(1, EVERY - 1));
  const start = Date.now();
  const rows: Array<{ bad: boolean; why: string; rule: boolean; model: number | null; again: boolean; claim: string; passage: string }> = [];
  const score = () => {
    const ok = rows.filter((r) => !r.bad);
    const bad = rows.filter((r) => r.bad);
    const line = (name: string, flag: (r: (typeof rows)[number]) => boolean) =>
      `  ${name.padEnd(24)} misses ${bad.filter((r) => !flag(r)).length}/${bad.length} (${((100 * bad.filter((r) => !flag(r)).length) / bad.length).toFixed(1)}%)   false marks ${ok.filter(flag).length}/${ok.length} (${((100 * ok.filter(flag).length) / ok.length).toFixed(1)}%)`;
    return [
      `${SET}, ${MODEL}, ${rows.length} sentences, ${((Date.now() - start) / rows.length).toFixed(0)} ms each, ${rows.filter((r) => r.model === null).length} unanswered`,
      line("rules", (r) => r.rule),
      ...[0.5, 0.8, 0.9, 0.95, 0.98, 0.99].flatMap((t) => [
        line(`model at ${t}`, (r) => (r.model ?? 0) >= t),
        line(`rules or model at ${t}`, (r) => r.rule || (r.model ?? 0) >= t),
        // A rule's mark stands unless the model reads the sentence as right.
        line(`${t}, or rule and 0.5`, (r) => (r.model === null ? r.rule : r.model >= (r.rule ? 0.5 : t))),
      ]),
      line("AS SHIPPED", (r) => (r.model === null ? r.rule : r.model >= 0.5 && r.again)),
    ].join("\n");
  };
  for (let i = 0; i < picked.length; i += BATCH) {
    const batch = picked.slice(i, i + BATCH);
    const said = await ask(batch);
    const again: boolean[] = [];
    for (const [j, b] of batch.entries()) again.push((said[j] ?? 0) >= 0.5 && (await askAgain(b)));
    batch.forEach((b, j) => rows.push({ ...b, rule: evaluateClaimAgainstPassage(b.claim, b.passage, quoteFor(b.claim, b.passage)).length > 0, model: said[j]!, again: again[j]! }));
    if ((i / BATCH) % 10 === 9) console.log(score());
  }
  console.log(score());
  if (SET === "dev") for (const r of rows.filter((r) => r.model !== null && (r.model >= 0.5 && r.again) !== r.bad)) console.log(`${r.model!.toFixed(3)} ${r.bad ? `missed (${r.why})` : "false mark"}: ${r.claim}  ⟵ ${r.passage}`);
  expect(rows.length).toBe(picked.length);
});
