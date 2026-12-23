#!/usr/bin/env node
/**
 * Watch a citation go the whole way: `npm run dev`, then `npm run audit:citations`.
 *
 * A scripted model answers with three citations — one whose words are on the
 * page, one whose words are not, one naming a page the document does not have
 * — and this checks, in the running app, what the reader is shown and what the
 * model is told by the run's own citation check (v33). Screenshots go to docs/ui-shots/.
 *
 * WHY IT EXISTS. 8.1.8 and 9.1 were both features correct on each side of a
 * seam and dead at it (see request-audit.mjs). A citation crosses four: the
 * stream, the Markdown plugin, the chip's check, and the note built at the
 * next send. Unit tests cover each; only this covers the joins.
 *
 * Not a CI check — it needs the dev server and a browser, like ui-shots.
 */
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessModels, installTauriMock, sampleDocument, PAGE_RUNS } from "./ui-harness/tauri-mock.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const F = join(root, "src-tauri/tests/fixtures/text-pages.pdf");
const shots = join(root, "docs/ui-shots");
mkdirSync(shots, { recursive: true });

const chunk = (d, f = null) =>
  `data: ${JSON.stringify({ id: "h", object: "chat.completion.chunk", created: 1, model: "h",
    choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`;
const toolCall = (name, args) =>
  chunk({ role: "assistant", tool_calls: [{ index: 0, id: `t${Math.floor(Math.random() * 1e6)}`, type: "function",
    function: { name, arguments: "" } }] }) +
  chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }) +
  chunk({}, "tool_calls") + "data: [DONE]\n\n";
// Streamed in small pieces, so a marker arrives split across chunks the way a
// real stream splits it.
const answer = (t) => chunk({ role: "assistant", content: "" }) +
  (t.match(/.{1,7}/gsu) ?? []).map((w) => chunk({ content: w })).join("") + chunk({}, "stop") + "data: [DONE]\n\n";

const ANSWER =
  'Page two opens with the standard filler text〔p2 "sed diam nonumy eirmod tempor invidunt ut labore on page 2"〕. ' +
  'It also reports that revenue fell sharply〔p1 "revenue fell by twelve percent"〕, ' +
  'and the appendix gives the totals〔p9 "totals for the year"〕.';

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
  files: { "models.json": harnessModels() },
});
await p.addInitScript((x) => { window.__HARNESS_OPEN_PATH__ = x; }, F);

const reqs = [];
let step = 0;
await p.route("**/chat/completions", async (route) => {
  reqs.push(route.request().postDataJSON());
  step += 1;
  const sse = { status: 200, headers: { "content-type": "text/event-stream" } };
  if (step === 1) return route.fulfill({ ...sse, body: toolCall("read", { pages: 2 }) });
  if (step === 2) return route.fulfill({ ...sse, body: answer(ANSWER) });
  return route.fulfill({ ...sse, body: answer("Understood.") });
});

const log = (m) => console.error(`[audit] ${m}`);
p.setDefaultTimeout(15000);
await p.goto("http://localhost:1420/", { waitUntil: "load" });
log("loaded");
await p.waitForTimeout(1100);
await p.getByRole("button", { name: /open document/i }).first().click();
await p.waitForTimeout(3000);
log("opened");
// A document with no conversation opens in the margin (31.1); open the panel via the header button (v39).
await p.locator(".workspace-header-slot button.header-show-agent").click();
await p.waitForTimeout(500);
const composer = p.locator(".chat-column").getByPlaceholder(/ask about this document/i);
await composer.click();
await composer.fill("What does page two say?");
await p.keyboard.press("Enter");
await p.waitForTimeout(6000);
log(`answered; requests=${reqs.length}`);

const chips = await p.$$eval("button.cite", (els) => els.map((e) => ({ label: e.textContent, cls: e.className, title: e.title, color: getComputedStyle(e).color })));
// The levels are told apart by colour, and none is the grey of a number not yet checked.
const muted = await p.$eval("button.cite", (e) => {
  const s = document.createElement("span");
  s.style.color = "var(--text-muted)";
  e.parentElement.append(s);
  const c = getComputedStyle(s).color;
  s.remove();
  return c;
});
const tally = await p.$eval(".citation-tally", (e) => e.title).catch(() => null);
const rawLeft = await p.$$eval(".markdown", (els) => els.some((e) => /〔|〕/.test(e.textContent ?? "")));
await p.locator(".messages").screenshot({ path: join(shots, "citations-answer.png") });

await p.locator("button.cite-located").first().click();
await p.waitForTimeout(1200);
const lit = await p.$$eval(".citation-highlight", (els) => els.length);
await p.screenshot({ path: join(shots, "citations-highlight.png") });

// Off the chip first: its card stays open under the pointer, over the row below.
await p.mouse.move(400, 600);
await p.getByRole("button", { name: /keep the verified sentences \(1\)/i }).click();
await p.getByRole("tab", { name: /record/i }).click().catch(() => p.getByText(/^Record$/).first().click());
await p.waitForTimeout(1200);
const recordText = await p.locator(".record-panel, [class*=record]").first().innerText().catch(() => "");
await p.locator(".messages-panel, .chat-panel").first().screenshot({ path: join(shots, "citations-record.png") });
await p.getByRole("tab", { name: /chat/i }).click().catch(() => p.getByText(/^Chat$/).first().click());
await p.waitForTimeout(500);

// 14.1: the kept sentence, written into a copy of the PDF where its words are.
await p.evaluate(() => { window.__HARNESS_SAVE_PATH__ = "/harness/out/text-pages-annotated.pdf"; });
await p.getByRole("button", { name: /more/i }).first().click();
// 16.0: every export goes through one dialog.
await p.getByRole("menuitem", { name: /export/i }).click();
await p.getByRole("button", { name: /pdf with evidence/i }).click();
await p.waitForTimeout(1500);
const exported = await p.evaluate(() => window.__HARNESS_EXPORTS__ ?? []);
const annotations = exported[0]?.annotations ?? [];

await composer.click();
await composer.fill("And the totals?");
await p.keyboard.press("Enter");
await p.waitForTimeout(4000);
await b.close();

const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c?.text ?? "").join("") : "";
// An array of parts once it carries OpenAI's cache breakpoint (see table-audit).
const systemContent = (reqs[0].messages ?? []).find((m) => m.role === "system")?.content ?? "";
const sys = typeof systemContent === "string"
  ? systemContent
  : systemContent.map((part) => part.text ?? "").join("");
// v33: the check runs inside the same run — the request after the answer
// carries the citation check's note as its last user message.
const userTexts = (r) => (r.messages ?? []).filter((m) => m.role === "user").map((m) => textOf(m.content));
const hint = reqs.map((r) => userTexts(r).at(-1) ?? "").find((t) => /^Citation check/.test(t)) ?? "";

const results = {
  "system prompt carries the citation rule": /〔p12 "exact words from page 12"〕/.test(sys),
  "three chips rendered": chips.length === 3,
  "no raw marker left in the answer": !rawLeft,
  "chip 1 located": /cite-located/.test(chips[0]?.cls ?? "") && /cite-level-verified/.test(chips[0]?.cls ?? ""),
  "each level has its own colour": new Set(chips.slice(0, 2).map((c) => c.color)).size === 2 && chips.every((c) => c.color !== muted),
  "chip 2 unlocated": /cite-unlocated/.test(chips[1]?.cls ?? "") && /cite-level-notFound/.test(chips[1]?.cls ?? ""),
  "chip 3 out of range": /cite-outOfRange/.test(chips[2]?.cls ?? ""),
  // 20.0 counts sentences, not citations: the second sentence carries both
  // failing citations, so it is one sentence not found. This audit still
  // expected "2 not found" — the citation count — until 21.0.
  "tally reads in levels, counting sentences (20.0)": /1 verified/.test(tally ?? "") && /1 not found/.test(tally ?? ""),
  "located chip lights the words": lit > 0,
  "the run's citation check tells the model p1 is not on the page": /〔p1 "revenue fell by twelve percent"〕: not on the page/.test(hint),
  "the run's citation check tells the model p9 is out of range": /〔p9 "totals for the year"〕: page out of range/.test(hint),
  "keeping verified sentences records only the located one":
    /Page two opens with the standard filler text/.test(recordText) && !/revenue fell sharply/.test(recordText),
  "the kept sentence enters the record as found on its page": /Wording found on page 2/.test(recordText),
  "evidence export writes the kept sentence, on page 2, over its words":
    annotations.length === 1 &&
    annotations[0].page === 2 &&
    annotations[0].frame === "pdf" &&
    /Page two opens with the standard filler text/.test(annotations[0].contents) &&
    annotations[0].rects.some((r) => Math.abs(r.y - 640) < 1),
  "evidence export goes to a new file, not over the open one": exported[0]?.outPath === "/harness/out/text-pages-annotated.pdf",
  "the located citation is not reported": !/sed diam nonumy/.test(hint),
};
console.log(JSON.stringify({ chips, tally, recordText: recordText.slice(0, 400), annotations }, null, 2));
let failed = 0;
for (const [name, ok] of Object.entries(results)) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failed += 1;
}
process.exit(failed ? 1 : 0);
