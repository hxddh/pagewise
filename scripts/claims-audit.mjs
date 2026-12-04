#!/usr/bin/env node
/**
 * Watch a citation that is found but does not hold (15.0): `npm run dev`,
 * then `npm run audit:claims`.
 *
 * A scripted model answers with two citations whose words are both on page 2
 * of the harness fixture. One sentence states nothing the passage does not;
 * the other states a number ("5 times") that the passage never mentions. This
 * checks, in the running app, that
 *
 *   - the first chip is found, the second is "mismatch", naming the number;
 *   - the tally counts it, and "keep the verified" does not keep it;
 *   - the run's own citation check (v33) tells the model which number did
 *     not hold, in the same run. (The model review and the next-question
 *     feedback this audit once covered were removed in v33.)
 *
 * Not a CI check — it needs the dev server and a browser, like ui-shots.
 */
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installTauriMock, sampleDocument, PAGE_RUNS } from "./ui-harness/tauri-mock.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const F = join(root, "src-tauri/tests/fixtures/text-pages.pdf");
const shots = join(root, "docs/ui-shots");
mkdirSync(shots, { recursive: true });

const chunk = (d, f = null) =>
  `data: ${JSON.stringify({ id: "h", object: "chat.completion.chunk", created: 1, model: "h",
    choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`;
const answer = (t) => chunk({ role: "assistant", content: "" }) +
  (t.match(/.{1,9}/gsu) ?? []).map((w) => chunk({ content: w })).join("") + chunk({}, "stop") + "data: [DONE]\n\n";
/** A non-streamed structured reply, as generateObject asks for. */
const objectReply = (obj) => JSON.stringify({
  id: "r", object: "chat.completion", created: 1, model: "h",
  choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(obj) }, finish_reason: "stop" }],
  usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
});

const ANSWER =
  'Page two opens with the filler text〔p2 "sed diam nonumy eirmod tempor invidunt ut labore on page 2"〕. ' +
  'Its closing phrase repeats the word labore 5 times〔p2 "invidunt ut labore on page 2"〕.';

const b = await chromium.launch({
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_PATH ||
    (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined),
});
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.addInitScript(installTauriMock, {
  pdfB64: readFileSync(F).toString("base64"),
  apiKey: "sk-harness",
  doc: sampleDocument(),
  runs: PAGE_RUNS,
  // A Chat Completions backend is what this harness scripts; against api.openai.com
  // the app would take the Responses API (36.0), so it is pointed elsewhere.
  settings: { llm: { provider: "openai", model: "gpt-4o", baseURL: "https://harness.invalid/v1", connectionVerified: true, apiKeys: { openai: "sk-harness" } } },
});
await p.addInitScript((x) => { window.__HARNESS_OPEN_PATH__ = x; }, F);

const chats = [];
await p.route("**/chat/completions", async (route) => {
  const body = route.request().postDataJSON();
  chats.push(body);
  return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" },
    body: answer(chats.length === 1 ? ANSWER : "Understood.") });
});

const log = (m) => console.error(`[claims] ${m}`);
p.setDefaultTimeout(15000);
await p.goto("http://localhost:1420/", { waitUntil: "load" });
await p.waitForTimeout(1100);
await p.getByRole("button", { name: /open document/i }).first().click();
await p.waitForTimeout(3000);
// A document with no conversation opens in the margin (31.1); this audit reads
// the panel's answer, so open the panel as a reader would.
await p.locator(".workspace-header-slot").getByRole("button", { name: /more actions/i }).click();
await p.getByRole("menuitem", { name: /show assistant panel/i }).click();
await p.waitForTimeout(500);
const composer = p.locator(".chat-column").getByPlaceholder(/ask about this document/i);
await composer.click();
await composer.fill("What does page two say?");
await p.keyboard.press("Enter");
await p.waitForFunction(() => document.querySelectorAll("button.cite").length === 2 &&
  document.querySelectorAll("button.cite-pending").length === 0, null, { timeout: 20000 });
log("answered");

const chips = await p.$$eval("button.cite", (els) => els.map((e) => ({ cls: e.className, title: e.title })));
const tally = await p.$eval(".citation-tally", (e) => e.textContent).catch(() => "");
const keepLabel = await p.getByRole("button", { name: /keep the verified sentences/i }).getAttribute("aria-label").catch(() => "");

await p.locator(".messages").screenshot({ path: join(shots, "claims-answer.png") });

await composer.click();
await composer.fill("Are you sure about the count?");
await p.keyboard.press("Enter");
await p.waitForTimeout(3000);
await b.close();

const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c?.text ?? "").join("") : "";
// v33: the run checks its own citations — the request after the answer carries
// the check's note as its last user message.
const userTexts = (r) => (r.messages ?? []).filter((m) => m.role === "user").map((m) => textOf(m.content));
const hint = chats.map((r) => userTexts(r).at(-1) ?? "").find((t) => /^Citation check/.test(t)) ?? "";

const results = {
  "the sentence without a stray number is found": /cite-located/.test(chips[0]?.cls ?? ""),
  "the sentence with '5 times' is found but doubted": /cite-mismatch/.test(chips[1]?.cls ?? "") && /cite-level-check/.test(chips[1]?.cls ?? ""),
  "its title names the number": /but 5 in this sentence is not in that passage/.test(chips[1]?.title ?? ""),
  "the tally counts it (16.0: in levels)": /1 verified/.test(tally ?? "") && /1 to check/.test(tally ?? ""),
  "keep-verified offers only the sound sentence": /\(1\)/.test(keepLabel ?? ""),
  "the run's citation check names the number to the model (v33)":
    /〔p2 "invidunt ut labore on page 2"〕: the passage does not state 5/.test(hint),
  "the located sentence is not in the note": !/sed diam nonumy/.test(hint),
};
console.log(JSON.stringify({ chips, tally, keepLabel, hint }, null, 2));
let failed = 0;
for (const [name, ok] of Object.entries(results)) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failed += 1;
}
process.exit(failed ? 1 : 0);
