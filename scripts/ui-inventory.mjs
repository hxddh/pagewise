#!/usr/bin/env node
/**
 * Count what a reader is shown (16.0): `npm run dev`, then `npm run ui:inventory`.
 *
 * 16.0 set numbers for how much the app puts in front of a reader, and these
 * are counted from the running app rather than from the source, where a
 * control behind a condition is easy to miss:
 *
 *   - under an answer: at most 4 visible buttons;
 *   - one export entry in the chat menu and one in the palette, both opening
 *     the same dialog of three;
 *   - at most 12 settings rows on the settings surface, and the Models
 *     card is present on it;
 *   - citation chips in at most three levels (plus the unmarked "none");
 *   - no page number and no margin card cut by a box that clips it (22.0);
 *   - no button under an answer whose label runs past its own box or into the
 *     button beside it, and no menu row whose icon, label and shortcut touch
 *     (24.0);
 *   - fewer surfaces (39.0): ⋯ at most 7 rows, every one of them also in the
 *     palette, the palette at most 10 commands; the page centred in both
 *     panel states, the margin column only beside it; the zoom read out as a
 *     percentage in the header;
 *   - a long document read in Chinese (53.0, `ui-harness/long-document.mjs`);
 *   - reading as Windows and a Mac show it (57.0, `ui-harness/reading.mjs`).
 *
 * A scripted model answers with a table and three citations — found, found
 * with a number the passage lacks, and not found — so every footer action
 * that can appear does.
 */
import { chromium } from "playwright";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessModels, installTauriMock, sampleDocument, PAGE_RUNS } from "./ui-harness/tauri-mock.mjs";
import { longDocumentChecks, secretPanelChecks } from "./ui-harness/long-document.mjs";
import { readingChecks } from "./ui-harness/reading.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const F = join(root, "src-tauri/tests/fixtures/text-pages.pdf");

const chunk = (d, f = null) =>
  `data: ${JSON.stringify({ id: "h", object: "chat.completion.chunk", created: 1, model: "h", choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`;
const answer = (t) =>
  chunk({ role: "assistant", content: "" }) +
  (t.match(/.{1,9}/gsu) ?? []).map((w) => chunk({ content: w })).join("") +
  chunk({}, "stop") +
  "data: [DONE]\n\n";

const ANSWER = [
  "## What page two says",
  "",
  'Page two opens with filler text〔p2 "sed diam nonumy eirmod tempor invidunt ut labore on page 2"〕, and repeats labore 5 times〔p2 "invidunt ut labore on page 2"〕.',
  "",
  "| Page | Says |",
  "|---|---|",
  '| 1 | lorem〔p1 "Lorem ipsum dolor sit amet"〕 |',
  '| 3 | a decline〔p3 "revenue fell sharply in the third quarter"〕 |',
].join("\n");

const b = await chromium.launch({
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_PATH ||
    (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined),
});
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const runtimeErrors = [];
p.on("pageerror", (err) => runtimeErrors.push(`pageerror: ${err.message}`));
p.on("console", (msg) => {
  if (msg.type() === "error") runtimeErrors.push(`console.error: ${msg.text()}`);
});
await p.addInitScript(installTauriMock, {
  pdfB64: readFileSync(F).toString("base64"),
  apiKey: "sk-harness",
  doc: sampleDocument(),
  runs: PAGE_RUNS,
  // A Chat Completions backend is what this harness scripts; against api.openai.com
  // the app would take the Responses API (36.0), so it is pointed elsewhere.
  files: { "models.json": harnessModels() },
});
await p.addInitScript((x) => {
  window.__HARNESS_OPEN_PATH__ = x;
}, F);
// The app's own update check, answered here: a CI runner's requests to GitHub are sometimes refused (55.0).
await p.route("https://api.github.com/**", (route) =>
  route.fulfill({ status: 200, contentType: "application/json", body: '{"tag_name":"v0.0.0"}' }),
);
// The answer, then nothing in reply to the citation check it sets off (v33): its page-3 quote is not on
// page 3 on purpose, to keep a red chip on screen, and the check must not add a sentence to the tally.
let completions = 0;
await p.route("**/chat/completions", (route) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: answer(completions++ === 0 ? ANSWER : ""),
  }),
);

p.setDefaultTimeout(15000);
await p.goto(process.env.PAGEWISE_DEV_URL ?? "http://localhost:1420/", { waitUntil: "load" });
await p.waitForTimeout(1100);
await p.getByRole("button", { name: /open document/i }).first().click();
await p.waitForTimeout(3000);
// A document with no saved conversation opens in the Living Margin (31.1): open the panel as a reader would,
// from its header button (39.0: the ⋯ row is gone).
const zoomReadout = await p.locator(".workspace-header-slot .toolbar-zoom").textContent();
await p.locator(".workspace-header-slot").getByRole("button", { name: /show assistant panel/i }).click();
// The composer takes a moment to settle once the panel has slid in; Enter before that is lost.
await p.waitForTimeout(1500);
const composer = p.locator(".chat-column").getByPlaceholder(/ask about this document/i);
await composer.click();
await composer.fill("What does page two say?");
await p.keyboard.press("Enter");
await p.waitForFunction(
  () => document.querySelectorAll("button.cite").length >= 4 && document.querySelectorAll("button.cite-pending").length === 0,
  null,
  { timeout: 20000 },
);
await p.waitForTimeout(500);

const visible = (els) => els.filter((e) => e.offsetParent !== null).length;

/*
 * Drawn, not only present (24.0). Counting buttons passed while "Copy" and
 * "Keep" were squeezed into 26px boxes meant for an icon — the words ran out
 * of their buttons and into each other, the icons were pushed off, and the row
 * read "CopyKeep". So each button is measured: its content fits its own box
 * (scrollWidth ≤ clientWidth), any icon it carries is drawn inside it, and no
 * two buttons side by side overlap.
 */
const buttonFaults = (els) => {
  const faults = [];
  const shown = els.filter((e) => e.offsetParent !== null);
  for (const el of shown) {
    const name = el.getAttribute("aria-label") || el.textContent || el.className;
    if (el.scrollWidth > el.clientWidth + 1) faults.push(`${name}: content ${el.scrollWidth}px in a ${el.clientWidth}px box`);
    const r = el.getBoundingClientRect();
    for (const svg of el.querySelectorAll("svg")) {
      const s = svg.getBoundingClientRect();
      if (s.width === 0 || s.left < r.left - 0.5 || s.right > r.right + 0.5) faults.push(`${name}: icon not drawn inside its button`);
    }
  }
  for (const a of shown)
    for (const b of shown) {
      if (a === b || a.parentElement !== b.parentElement || a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const overlap = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 0.5 && Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 0.5;
      if (overlap) faults.push(`${a.textContent} overlaps ${b.textContent}`);
    }
  return faults;
};

/*
 * A menu row's parts apart (24.0). A row is `ListRow`'s leading icon, label
 * and trailing shortcut in a flex line with a gap; a stylesheet that makes the
 * row a block again lays them out as inline text, which put the icon against
 * its word and read "…conversationCtrl+F". Each part's box — element or text
 * run — is measured, left to right, and neighbours must be at least 4px apart.
 */
const menuRowFaults = (rows) => {
  const faults = [];
  for (const row of rows) {
    const parts = [];
    for (const node of row.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = node.nodeType === Node.TEXT_NODE ? range.getBoundingClientRect() : node.getBoundingClientRect();
      if (r.width > 0) parts.push({ label: (node.textContent || node.nodeName).trim() || node.nodeName, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    parts.sort((x, y) => x.left - y.left);
    for (let i = 1; i < parts.length; i += 1) {
      const sameLine = Math.min(parts[i - 1].bottom, parts[i].bottom) > Math.max(parts[i - 1].top, parts[i].top);
      const gap = parts[i].left - parts[i - 1].right;
      if (!sameLine || gap < 4) faults.push(`${row.textContent}: "${parts[i - 1].label}" and "${parts[i].label}" ${sameLine ? `${gap.toFixed(1)}px apart` : "on different lines"}`);
    }
  }
  return faults;
};
const footerButtons = await p.$$eval(".message-assistant-actions button", visible);
const footerFaults = await p.$$eval(".message-assistant-actions button", buttonFaults);
const chipLevels = await p.$$eval("button.cite", (els) => [
  ...new Set(els.flatMap((e) => [...e.classList].filter((c) => c.startsWith("cite-level-")))),
]);

/*
 * The line under an answer counts sentences, not citations (20.0).
 *
 * The scripted answer above is three sentences — one prose sentence carrying
 * two markers, and two table rows — with four chips on screen. So the tally's
 * counts must sum to 3 and the chips to 4: if the denominator ever goes back
 * to citations, the sum becomes 4 and this fails. It also must be there at
 * all while the answer is live, which is the other half of the change.
 */
const tally = await p.$eval(".message.assistant .citation-tally", (el) => el.title);
const tallyTotal = (tally.match(/\d+/g) ?? []).reduce((n, d) => n + Number(d), 0);
/* A doubtful citation's "?" stands after its number, not over it (55.0): the larger click area had taken its box. */
const doubtful = await p.$eval("button.cite.cite-level-verified", (el) => {
  // The scripted answer earns none: one of its chips stands in for it.
  const width = el.getBoundingClientRect().width;
  el.classList.add("cite-level-check");
  const mark = getComputedStyle(el, "::after");
  const seen = { content: mark.content, position: mark.position, wider: el.getBoundingClientRect().width - width };
  el.classList.remove("cite-level-check");
  return seen;
});
/* No line of text that is cut to its box's width is cut at its foot too (55.0): a button's line height of 1 takes the tails off g and y. */
const cutTails = () =>
  [...document.querySelectorAll("body *")]
    .filter((el) => {
      const s = getComputedStyle(el);
      return s.whiteSpace === "nowrap" && s.overflowY === "hidden" && el.clientWidth > 1 && el.textContent.trim() && el.scrollHeight > el.clientHeight + 1 && el.children.length === 0;
    })
    .map((el) => `${el.className}: ${el.textContent.slice(0, 40)}`);
const tails = await p.evaluate(cutTails);
const chips = await p.$$eval(".message.assistant button.cite", (els) => els.length);

/*
 * The page frame (39.0), measured rather than asserted in a stylesheet. The
 * page used to sit 24px from the left with the margin column's 240px always
 * reserved on the right, cards or none — a quarter of the window empty. Now
 * the page is centred in its scroller in both states: with the panel closed
 * (cards in the margin) the column fits beside it, and the page is capped at a
 * book-like 920px; with the panel open the margins are equal dots. Both states
 * also check the bitmap: the canvas is exactly as wide as its slot, which is
 * what a stale cache key (a bitmap rendered at another scale) breaks.
 */
const pageFrame = async () =>
  p.evaluate(() => {
    const slot = document.querySelector(".pdf-page-slot");
    const scroller = document.querySelector(".pdf-scroller");
    const canvas = slot?.querySelector("canvas");
    if (!slot || !scroller) return { width: 0, canvasWidth: 0, leftGap: 0, rightGap: 0 };
    const r = slot.getBoundingClientRect();
    const s = scroller.getBoundingClientRect();
    return {
      width: Math.round(r.width),
      canvasWidth: canvas ? Math.round(parseFloat(canvas.style.width)) : 0,
      leftGap: Math.round(r.left - s.left),
      rightGap: Math.round(s.left + scroller.clientWidth - r.right),
    };
  });
await p.locator(".workspace-header-slot").getByRole("button", { name: /hide assistant panel/i }).click();
await p.waitForTimeout(1000);
const pageClosed = await pageFrame();

/*
 * Cut, not hidden (22.0). The page number and the margin cards sit at the
 * edges of the page's box, where an `overflow: hidden` ancestor would trim
 * them and nothing on screen would say so — the v21 and v22 reviews could
 * only read the CSS and say "not measured". With the panel closed the cards
 * are in the column. A box that clips counts on both axes; the scroller only
 * across, and the boxes around it not at all (what is scrolled out of view
 * is not cut).
 */
const clipped = await p.evaluate(() => {
  const found = [];
  const seen = { pageNumbers: 0, cards: 0 };
  for (const el of document.querySelectorAll(".pdf-page-number, .gutter-note")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.classList.contains("gutter-note")) seen.cards += 1;
    else seen.pageNumbers += 1;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const style = getComputedStyle(a);
      const clips = (v) => v !== "visible";
      const scrolls = (v) => v === "auto" || v === "scroll";
      const b = a.getBoundingClientRect();
      const cutX = clips(style.overflowX) && (r.left < b.left - 0.5 || r.right > b.right + 0.5);
      const cutY = clips(style.overflowY) && !scrolls(style.overflowY) && (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5);
      if (cutX || cutY) {
        found.push(`${el.className} cut by ${a.className || a.tagName}`);
        break;
      }
      // Past the scroller, where the element is depends on the scroll.
      if (scrolls(style.overflowY)) break;
    }
  }
  return { seen, found };
});
await p.locator(".workspace-header-slot").getByRole("button", { name: /show assistant panel/i }).click();
await p.waitForTimeout(1000);
const pageOpen = await pageFrame();

/* The reading surface (17.0), measured rather than asserted in a stylesheet:
 * how wide the answer's column opens, whether its headings step, whether a
 * table has rules, and whether the two labelled actions under an answer are
 * readable text. All four were defects found by measurement — 45 characters a
 * line, `1em` headings, no `.markdown table` rule at all, and an 11px/3.96:1
 * "Copy"/"Keep" — so they are counting invariants now, not intentions.
 */
const reading = await p.evaluate(() => {
  const px = (v) => parseFloat(v) || 0;
  const toRgb = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s);
    if (!m) return { r: 0, g: 0, b: 0, a: 1 };
    const parts = m[1].split(",").map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const bgOf = (el) => {
    let n = el;
    while (n) {
      const c = toRgb(getComputedStyle(n).backgroundColor);
      if (c.a > 0.95) return c;
      n = n.parentElement;
    }
    return { r: 0, g: 0, b: 0, a: 1 };
  };
  const body = document.querySelector(".markdown p");
  const h2 = document.querySelector(".markdown h2");
  const td = document.querySelector(".markdown td");
  const column = document.querySelector(".chat-column");
  const label = document.querySelector(".message-action-labelled");
  return {
    columnWidth: column ? Math.round(column.getBoundingClientRect().width) : 0,
    bodySize: body ? px(getComputedStyle(body).fontSize) : 0,
    h2Size: h2 ? px(getComputedStyle(h2).fontSize) : 0,
    // Between columns: since 49.0 a table has no frame, so the first cell starts on the text's own edge.
    cellPadding: td ? px(getComputedStyle(td).paddingRight) : 0,
    cellRule: td ? px(getComputedStyle(td).borderBottomWidth) : 0,
    actionSize: label ? px(getComputedStyle(label).fontSize) : 0,
    actionContrast: label ? ratio(toRgb(getComputedStyle(label).color), bgOf(label)) : 0,
  };
});

// The chat menu: how many rows export.
//
// One header since 19.0: the panel's own header is gone and the overflow lives
// in the workspace strip's right-hand group.
await p.locator(".workspace-header-slot").getByRole("button", { name: /^more actions$/i }).click();
const menuExports = await p.$$eval("[role=menuitem]", (els) => els.filter((e) => /export/i.test(e.textContent ?? "")).length);
const menuRows = await p.$$eval(".anchored-popover .list-row", (els) => els.length);
const menuFaults = await p.$$eval(".anchored-popover .list-row", menuRowFaults);
const menuCommands = await p.$$eval(".anchored-popover [data-command]", (els) => els.map((e) => e.getAttribute("data-command")));
await p.keyboard.press("Escape");

// The palette holds everything ⋯ does (39.0), so it is the one place to look.
await p.keyboard.press("Control+k");
await p.waitForSelector("[role=option]");
const paletteCommands = await p.$$eval("[role=option][data-command]", (els) => els.map((e) => e.getAttribute("data-command")));
await p.keyboard.press("Escape");
const menuNotInPalette = menuCommands.filter((id) => id !== "palette" && !paletteCommands.includes(id));

// The palette: how many commands export.
await p.keyboard.press("Control+k");
await p.getByPlaceholder(/type a command/i).fill("export");
const paletteExports = await p.$$eval("[role=option]", (els) => els.length);
await p.keyboard.press("Enter");
await p.waitForSelector(".export-panel");
const dialogChoices = await p.$$eval(".export-option", (els) => els.length);
await p.keyboard.press("Escape");

// Settings: rows on the one page a reader configures.
//
// 18.0 collapsed "General" and "AI Provider" into a single surface (three
// groups: appearance, reading, models). The gate counts the everyday rows
// with the Models card's pickers and connection editors closed — which is how
// the page opens — so a control added to the everyday surface has to fit the
// budget.
await p.keyboard.press("Control+,");
await p.waitForTimeout(800);
// `.settings-row` too: the role rows and the connection rows (21.0, v45).
const rowSelector = ".settings-row-toggle, .settings-pill-row, .ui-field, .settings-row";
const countRows = () => p.$$eval(rowSelector, visible);
await p.getByRole("tab", { name: /general/i }).click().catch(() => p.getByText(/^General$/).first().click());
await p.waitForTimeout(400);
const settingsRows = await countRows();
// The Models card is where the roles and connections live (v45); without it
// the count above could pass on a page that had lost its configuration surface.
const assistantGroup = await p.getByText(/^Models$/).count();
// 37.0: no catch-all "Advanced" row. v45: each connection row names its
// address and whether a key is saved.
const advancedRows = await p.locator(".settings-row-title").filter({ hasText: /^Advanced$/ }).count();
const connectionHint = await p
  .locator(".settings-row")
  .filter({ has: p.locator(".settings-row-title", { hasText: /^OpenAI$/ }) })
  .locator(".settings-row-hint")
  .textContent()
  .catch(() => null);
await p.keyboard.press("Escape");
await p.waitForTimeout(300);
await p.setViewportSize({ width: 900, height: 600 });
await p.waitForTimeout(400);
const headerFitsMinWidth = await p.evaluate(() => {
  const header = document.querySelector(".workspace-header-slot");
  if (!header) return false;
  const hRect = header.getBoundingClientRect();
  const buttons = [...header.querySelectorAll("button")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  return buttons.length > 0 && buttons.every((el) => {
    const r = el.getBoundingClientRect();
    return r.left >= -1 && r.right <= hRect.right + 1;
  });
});
/* The narrowest window (55.0): the assistant lies over the page, which keeps its size, and goes when a citation is followed. */
const overPage = async () =>
  p.evaluate(() => ({
    page: Math.round(document.querySelector(".pdf-page-slot").getBoundingClientRect().width),
    panel: Math.round(document.querySelector(".chat-column").getBoundingClientRect().width),
    card: !!document.querySelector(".margin-reply-card"),
  }));
await p.waitForTimeout(600);
const narrowOpen = await overPage();
await p.locator(".chat-column button.cite").first().click();
await p.waitForTimeout(900);
const narrowFollowed = await overPage();
const url = process.env.PAGEWISE_DEV_URL ?? "http://localhost:1420/";
const longDocument = await longDocumentChecks(b, url);
const secretPanels = await secretPanelChecks(b, url);
const reads = await readingChecks(b, url);
await b.close();

const results = {
  ...longDocument.results,
  ...secretPanels.results,
  ...reads.results,
  "zero runtime console/page errors": runtimeErrors.length === 0,
  "header controls stay within 900px minimum window width": headerFitsMinWidth,
  "narrow window: the panel lies over a page that keeps its size, and a citation followed puts its answer there instead":
    narrowOpen.panel >= 340 && narrowOpen.page > 700 && narrowFollowed.panel === 0 && narrowFollowed.page === narrowOpen.page && narrowFollowed.card,
  "under an answer: at most 4 buttons": footerButtons <= 4,
  "under an answer: every button's label fits it, icons drawn, none overlap": footerButtons > 0 && footerFaults.length === 0,
  "one export entry in the chat menu": menuExports === 1,
  "chat menu rows: icon, label and shortcut apart": menuRows > 0 && menuFaults.length === 0,
  "⋯ has at most 7 rows (39.0; it had 14)": menuRows > 0 && menuRows <= 7,
  "the palette has everything ⋯ has": menuCommands.length > 0 && menuNotInPalette.length === 0,
  "the palette has at most 10 commands": paletteCommands.length > 0 && paletteCommands.length <= 10,
  "the zoom reads out as a percentage in the header": /^\d+%$/.test((zoomReadout ?? "").trim()),
  "one export command in the palette": paletteExports === 1,
  "the export dialog offers three": dialogChoices === 3,
  "settings: at most 9 rows": settingsRows <= 9,
  "settings: the Models card is on the page": assistantGroup >= 1,
  "settings: no catch-all Advanced row": advancedRows === 0,
  "settings: the connection row names its address and key state": /harness\.invalid\/v1 · Key saved/.test(connectionHint ?? ""),
  "citations in at most three levels": chipLevels.filter((l) => l !== "cite-level-none").length <= 3,
  "a doubtful citation's ? stands after its number": doubtful.content === '"?"' && doubtful.position === "static" && doubtful.wider > 3,
  "no name or line cut to one row loses the tails of its letters": tails.length === 0,
  "the line counts 3 sentences, not 4 citations": tallyTotal === 3 && chips === 4,
  "panel closed: the page is centred, capped at 920, the margin column beside it": Math.abs(pageClosed.leftGap - pageClosed.rightGap) <= 2 && pageClosed.width <= 920 && pageClosed.rightGap >= 240,
  "panel open: the page is centred between equal margins": pageOpen.width > 0 && Math.abs(pageOpen.leftGap - pageOpen.rightGap) <= 2,
  "page numbers and margin cards are drawn, and none is cut": clipped.seen.pageNumbers > 0 && clipped.seen.cards > 0 && clipped.found.length === 0,
  "the bitmap matches its slot in both states": pageClosed.canvasWidth === pageClosed.width && pageOpen.canvasWidth === pageOpen.width,
  "reading column at least 420px": reading.columnWidth >= 420,
  "answer headings step by 1.2x the body": reading.bodySize > 0 && reading.h2Size / reading.bodySize >= 1.2,
  "answer tables are ruled": reading.cellPadding >= 6 && reading.cellRule >= 1,
  "answer actions: 12px and 4.5:1": reading.actionSize >= 12 && reading.actionContrast >= 4.5,
};
console.log(
  JSON.stringify(
    { runtimeErrors, headerFitsMinWidth, narrowOpen, narrowFollowed, footerButtons, footerFaults, menuExports, menuRows, menuFaults, menuCommands, paletteCommands, menuNotInPalette, zoomReadout, paletteExports, dialogChoices, settingsRows, assistantGroup, chipLevels, doubtful, tails, tally, tallyTotal, chips, pageClosed, pageOpen, clipped, reading, longDocument: longDocument.measured, secretPanels: secretPanels.measured, reads: reads.measured },
    null,
    2,
  ),
);
let failed = 0;
for (const [name, ok] of Object.entries(results)) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failed += 1;
}
process.exit(failed ? 1 : 0);
