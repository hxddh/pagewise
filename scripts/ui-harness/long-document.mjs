/**
 * A long document read with the interface in Chinese (53.0).
 *
 * `text-pages.pdf` has three pages and the inventory reads it in English, which is how a page strip of
 * bare numbers and a selection 20% wider than its words both went out. This one is made on the spot:
 * 22 pages in a proportional serif face, each naming another section.
 */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { installTauriMock } from "./tauri-mock.mjs";

export const LONG_PAGES = 22;

const LINE = "The Supplier shall deliver the Goods to the Buyer at the place stated in the Order, and shall give the Buyer written notice of each delivery. ";

export async function makeDocument(browser, { landscape = false } = {}) {
  const page = await browser.newPage();
  const section = (n) =>
    `<section><h2>${n}. Supply of Goods, part ${n}</h2>${`<p>${LINE.repeat(3)}</p>`.repeat(6)}<p>This page applies subject to Section ${(n % LONG_PAGES) + 1} of this Agreement.</p></section>`;
  await page.setContent(
    `<style>body{font:11pt/1.5 "Liberation Serif",serif}section{break-before:page}section:first-child{break-before:auto}</style>${Array.from({ length: LONG_PAGES }, (_, i) => section(i + 1)).join("")}`,
  );
  const pdf = await page.pdf({ format: "A4", landscape, margin: { top: "20mm", bottom: "20mm", left: "22mm", right: "22mm" } });
  await page.close();

  // The runs and text the shell would report: the PDF's own lines.
  const parsed = await getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
  const runsByPage = {};
  const pages = [];
  for (let n = 1; n <= parsed.numPages; n += 1) {
    const { items } = await (await parsed.getPage(n)).getTextContent();
    const lines = [];
    for (const { str, transform, width, height } of items) {
      if (!str) continue;
      const [x, y] = [transform[4], transform[5]];
      const line = lines[lines.length - 1];
      if (line && Math.abs(line.rect.y - y) < 2) {
        line.text += str;
        line.rect.width = x + width - line.rect.x;
      } else lines.push({ text: str, rect: { x, y, width, height: height || 11 } });
    }
    runsByPage[n] = lines;
    pages.push({ page: n, text: lines.map((l, i) => (i === 0 ? `## ${l.text}` : l.text)).join("\n"), needs_vision: false, has_table: false });
  }
  await parsed.loadingTask.destroy();
  const outline = pages.map(({ page: n }) => ({ title: `${n}. Supply of Goods, part ${n}`, page: n, level: 1 }));
  return {
    pdfB64: Buffer.from(pdf).toString("base64"),
    runsByPage,
    doc: { page_count: pages.length, title: "Supply Agreement", pages, outline, links: [], figures: [] },
  };
}

/** Runs in the page: the first run of `text` in a mounted text layer that is on screen, as a client box. */
const wordsOnScreen = (text) => {
  const view = document.querySelector(".pdf-scroller").getBoundingClientRect();
  for (const layer of document.querySelectorAll(".pdf-text-layer-active")) {
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent.indexOf(text);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + text.length);
      const r = range.getBoundingClientRect();
      if (r.top > view.top + 60 && r.bottom < view.bottom - 120) return { left: r.left, right: r.right, y: r.top + r.height / 2 };
    }
  }
  return null;
};

/** Everything measured, then what it has to be. */
export async function longDocumentChecks(browser, url) {
  const made = await makeDocument(browser);
  const p = await browser.newPage({ viewport: { width: 1200, height: 800 }, locale: "zh-CN" });
  p.setDefaultTimeout(15000);
  await p.addInitScript(installTauriMock, { ...made, apiKey: "sk-harness" });
  await p.addInitScript(() => {
    window.__HARNESS_OPEN_PATH__ = "/docs/Supply Agreement, signed copy.pdf";
  });
  await p.goto(url, { waitUntil: "load" });
  await p.waitForTimeout(1100);
  await p.getByRole("button", { name: /打开/ }).first().click();
  await p.waitForSelector(".pdf-text-layer-active span");
  await p.waitForTimeout(1000);
  const m = { lang: await p.evaluate(() => document.documentElement.lang) };
  const scrollTop = () => p.evaluate(() => document.querySelector(".pdf-scroller").scrollTop);
  /** How far the top of the page the header names is from the view's: 16 where a whole page stands. */
  const place = () =>
    p.evaluate(() => {
      const page = Number(document.querySelector(".toolbar-page-current")?.textContent);
      const slot = document.querySelector(`.pdf-page-slot[data-page="${page}"]`)?.getBoundingClientRect();
      return { page, top: slot ? Math.round(slot.top - document.querySelector(".pdf-scroller").getBoundingClientRect().top) : null };
    });

  m.toastOnOpen = await p.locator(".toast-viewport .status-line-toast").count();

  // Nothing has been clicked in the page yet.
  const before = await scrollTop();
  for (let i = 0; i < 3; i += 1) await p.keyboard.press("ArrowDown");
  await p.waitForTimeout(300);
  m.arrowScroll = (await scrollTop()) - before;

  // The widths the PDF states against the widths the words are laid out at.
  m.widthRatios = await p.evaluate((runs) => {
    const layer = document.querySelector('.pdf-page-slot[data-page="1"] .pdf-text-layer');
    const scale = parseFloat(layer.style.getPropertyValue("--total-scale-factor"));
    const byLine = new Map();
    for (const span of layer.querySelectorAll("span")) {
      const r = span.getBoundingClientRect();
      if (!span.textContent.trim()) continue;
      const line = byLine.get(Math.round(r.top)) ?? { left: r.left, right: r.right };
      byLine.set(Math.round(r.top), { left: Math.min(line.left, r.left), right: Math.max(line.right, r.right) });
    }
    return [...byLine.values()].slice(0, 12).map((l, i) => +((l.right - l.left) / (runs[i].rect.width * scale)).toFixed(3));
  }, made.runsByPage[1].filter((r) => r.text.trim()));

  // The header's words, tails and all.
  m.cutWords = await p.$$eval(".preview-filename-text, .toolbar-page-section", (els) => els.map((e) => e.scrollHeight - e.clientHeight));

  // "Section 2" is boxed where it is printed.
  m.refOffsets = await p.evaluate(() => {
    const slot = document.querySelector('.pdf-page-slot[data-page="1"]');
    const link = slot.querySelector(".pdf-link")?.getBoundingClientRect();
    const walker = document.createTreeWalker(slot.querySelector(".pdf-text-layer"), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && link; n = walker.nextNode()) {
      const i = n.textContent.indexOf("Section 2");
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + 9);
      const r = range.getBoundingClientRect();
      return [Math.abs(link.left - r.left), Math.abs(link.right - r.right)];
    }
    return null;
  });

  // A selection, a screen away and back.
  const phrase = "written notice of each";
  const at = await p.evaluate(wordsOnScreen, phrase);
  await p.mouse.move(at.left + 1, at.y);
  await p.mouse.down();
  await p.mouse.move(at.right - 1, at.y, { steps: 8 });
  await p.mouse.up();
  await p.waitForTimeout(400);
  const selection = () => p.evaluate(() => getSelection().toString());
  const bar = () => p.locator(".selection-actions").isVisible();
  const chosen = { text: await selection(), bar: await bar() };
  await p.keyboard.press("PageDown");
  await p.waitForTimeout(700);
  const away = { text: await selection(), bar: await bar() };
  m.ringAfterKey = await p.$eval(".pdf-scroller", (e) => getComputedStyle(e).boxShadow);
  await p.keyboard.press("PageUp");
  await p.waitForTimeout(700);
  m.selection = { phrase, chosen, away, back: { text: await selection(), bar: await bar() } };
  await p.keyboard.press("Escape");
  await p.waitForTimeout(200);
  m.afterEscape = { text: await selection(), bar: await bar() };

  // The ring is still there for a reader who tabs to the page.
  await p.evaluate(() => document.activeElement?.blur());
  m.ringAfterTab = "none";
  for (let i = 0; i < 40 && m.ringAfterTab === "none"; i += 1) {
    await p.keyboard.press("Tab");
    m.ringAfterTab = await p.evaluate(() => (document.activeElement?.matches(".pdf-scroller") ? getComputedStyle(document.activeElement).boxShadow : "none"));
  }

  // Whole pages: chosen from the middle of page 6, and read on from there.
  await p.evaluate(() => {
    const slot = document.querySelector(".pdf-page-slot");
    document.querySelector(".pdf-scroller").scrollTop = 5 * (slot.offsetHeight + 16) + slot.offsetHeight * 0.45;
  });
  await p.waitForTimeout(600);
  const from = (await place()).page;
  m.whole = [];
  await p.keyboard.press("Control+9");
  await p.waitForTimeout(500);
  m.whole.push(await place());
  for (const key of ["PageDown", "j", "k"]) {
    await p.keyboard.press(key);
    await p.waitForTimeout(400);
    m.whole.push(await place());
  }
  m.wholeWanted = [from, from + 1, from + 2, from + 1];

  // The page strip, far into the document.
  await p.keyboard.press("Control+b");
  for (let i = 0; i < 13; i += 1) await p.keyboard.press("ArrowRight");
  await p.waitForTimeout(1200);
  m.strip = await p.evaluate(() => {
    const list = document.querySelector(".thumb-list");
    const box = list.getBoundingClientRect();
    const current = list.querySelector('[aria-current], .active, [aria-selected="true"]')?.getBoundingClientRect();
    return {
      scrolls: list.scrollHeight > list.clientHeight * 3,
      row: Math.round(list.querySelector(".thumb-item").getBoundingClientRect().height),
      currentShown: !!current && current.top >= box.top - 1 && current.bottom <= box.bottom + 1,
    };
  });

  // A followed reference: the way back is in the toolbar, and no toast says it over the outline (60.0).
  await p.setViewportSize({ width: 900, height: 700 });
  if (await p.locator(".thumb-list").isVisible()) await p.keyboard.press("Control+b");
  await p.waitForTimeout(800);
  await p.locator(".pdf-link").last().evaluate((link) => link.click());
  const back = p.getByRole("button", { name: /^返回第 \d+ 页$/ });
  await back.waitFor();
  await p.waitForTimeout(500);
  m.followed = { toasts: await p.locator(".toast-viewport .status-line-toast").count() };
  await back.click();
  await p.waitForTimeout(700);

  // A toast that does come stands over the ask bar, not on it: here, of a mark removed.
  const words = await p.evaluate(wordsOnScreen, phrase);
  await p.mouse.move(words.left + 1, words.y);
  await p.mouse.down();
  await p.mouse.move(words.right - 1, words.y, { steps: 8 });
  await p.mouse.up();
  await p.getByRole("button", { name: "留存", exact: true }).click();
  await p.locator(".pdf-mark").first().waitFor({ state: "attached" });
  await p.mouse.click((words.left + words.right) / 2, words.y);
  await p.locator(".mark-bar").waitFor();
  await p.keyboard.press("Delete");
  await p.waitForSelector(".toast-viewport .status-line-toast");
  m.marksLeft = await p.locator(".pdf-mark").count();
  await p.locator(".margin-ask-input").focus(); // the bar at its full width, as it is after opening
  await p.waitForTimeout(500);
  m.toastGap = await p.evaluate(() => {
    const bar = document.querySelector(".margin-ask-stack").getBoundingClientRect();
    const toast = document.querySelector(".toast-viewport .status-line-toast").getBoundingClientRect();
    return Math.round(Math.max(bar.top - toast.bottom, bar.left - toast.right));
  });
  await p.close();

  return {
    measured: m,
    results: {
      "long document: the interface is in Chinese": m.lang === "zh-CN",
      "long document: words are laid out as wide as they are printed": m.widthRatios.length >= 10 && m.widthRatios.every((r) => Math.abs(r - 1) < 0.02),
      "long document: the page strip has its thumbnails, scrolls, and shows the current page": m.strip.row >= 200 && m.strip.scrolls && m.strip.currentShown,
      "long document: a selection outlives Page Down, and its bar goes and comes with it":
        m.selection.chosen.text === phrase && m.selection.chosen.bar && m.selection.away.text === phrase && !m.selection.away.bar && m.selection.back.text === phrase && m.selection.back.bar,
      "long document: Escape lets the selection go": m.selection.back.bar && m.afterEscape.text === "" && !m.afterEscape.bar,
      "long document: the arrow keys scroll before the page is clicked": m.arrowScroll > 60,
      "long document: Fit page shows a whole page, and Page Down, j and k keep to whole pages":
        m.whole.every((w, i) => w.page === m.wholeWanted[i] && Math.abs(w.top - 16) <= 1),
      "long document: opening says nothing the header does not": m.toastOnOpen === 0,
      "long document: a followed reference has its way back in the toolbar, and no toast": m.followed.toasts === 0,
      "long document: Delete removes a picked mark": m.marksLeft === 0,
      "long document: a toast keeps clear of the ask bar": m.toastGap >= 0,
      "long document: the header's words keep their tails": m.cutWords.length === 2 && m.cutWords.every((d) => d <= 0),
      "long document: the ring round the page is for a reader who tabbed there": m.ringAfterKey === "none" && m.ringAfterTab !== "none",
      "long document: a written reference is boxed where it is printed": !!m.refOffsets && m.refOffsets.every((d) => d < 1),
    },
  };
}

/** The two panels a reader types a secret into: where the caret is, and what is being asked about (53.0). */
export async function secretPanelChecks(browser, url) {
  const p = await browser.newPage({ viewport: { width: 1200, height: 800 }, locale: "en-US" });
  p.setDefaultTimeout(15000);
  await p.addInitScript(installTauriMock, { pdfB64: "", doc: null, apiKey: null });
  await p.addInitScript(() => {
    window.__HARNESS_OPEN_PATH__ = "/docs/Payroll 2026.pdf";
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "preflight_document_cmd" || cmd === "open_document_cmd") throw "pdf-encrypted: PDF requires a password";
      return invoke(cmd, args);
    };
  });
  await p.goto(url, { waitUntil: "load" });
  await p.waitForTimeout(1100);
  await p.keyboard.press("Control+,");
  await p.waitForSelector(".setup-page");
  await p.waitForTimeout(400);
  const setupFocus = await p.evaluate(() => (document.activeElement?.closest(".settings-key-row") ? document.activeElement.tagName : document.activeElement?.getAttribute("aria-label")));
  await p.keyboard.press("Escape");
  await p.waitForTimeout(400);
  await p.getByRole("button", { name: /open document/i }).first().click();
  await p.waitForSelector(".password-unlock-form");
  const passwordPrompt = await p.locator(".password-unlock-form").innerText();
  await p.close();
  return {
    measured: { setupFocus, passwordPrompt },
    results: {
      "the assistant's setup opens on the key field": setupFocus === "INPUT",
      "the password prompt names the file": passwordPrompt.includes("Payroll 2026.pdf"),
    },
  };
}
