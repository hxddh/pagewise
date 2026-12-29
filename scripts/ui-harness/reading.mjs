/**
 * Reading, as the two shells show it (57.0).
 *
 * The rest of the inventory runs with this machine's own user agent, a Linux one, which has no window material:
 * a sidebar and an assistant lying over the page with the page's words showing through them were never seen here.
 */
import { installTauriMock } from "./tauri-mock.mjs";
import { LONG_PAGES, makeDocument } from "./long-document.mjs";

const SHELLS = {
  Windows: {
    platform: "Win32",
    colorScheme: "light",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  },
  Mac: {
    platform: "MacIntel",
    colorScheme: "dark",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  },
};
const NAME = "Supply and maintenance agreement 2024 final revision v2.pdf";
const TONES = { warm: 1, dim: 2 };

async function openAs(browser, url, shell, made, size) {
  const { platform, ...options } = SHELLS[shell];
  const context = await browser.newContext({ ...options, viewport: size, locale: "en-US" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const p = await context.newPage();
  p.setDefaultTimeout(15000);
  await p.addInitScript(installTauriMock, { ...made, apiKey: "sk-harness" });
  await p.addInitScript(([name, os]) => {
    window.__HARNESS_OPEN_PATH__ = `/docs/${name}`;
    Object.defineProperty(navigator, "platform", { get: () => os });
  }, [NAME, platform]);
  await p.goto(url, { waitUntil: "load" });
  await p.waitForTimeout(1100);
  await p.getByRole("button", { name: /open document/i }).first().click();
  await p.waitForSelector(".pdf-text-layer-active span");
  await p.waitForTimeout(1000);
  return { p, mod: shell === "Mac" ? "Meta" : "Control", close: () => context.close() };
}

/** How opaque an element's own ground is, 0 to 255; null when it is not drawn. */
const groundOf = (p, selector) =>
  p.evaluate((sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const ink = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
    ink.fillStyle = getComputedStyle(el).backgroundColor;
    ink.fillRect(0, 0, 1, 1);
    return ink.getImageData(0, 0, 1, 1).data[3];
  }, selector);

/** The colour on screen in the first page's corner, where there is only paper. */
async function paperColour(p) {
  const at = await p.locator(".pdf-page-slot").first().boundingBox();
  const shot = await p.screenshot({ clip: { x: Math.round(at.x + 10), y: Math.round(at.y + 10), width: 2, height: 2 } });
  return p.evaluate(async (b64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${b64}`;
    await image.decode();
    const ink = document.createElement("canvas").getContext("2d");
    ink.drawImage(image, 0, 0);
    return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, shot.toString("base64"));
}

const blankColour = (p) =>
  p.$eval(".pdf-page-slot", (el) => getComputedStyle(el).backgroundColor.match(/\d+/g).slice(0, 3).map(Number));

async function readAs(browser, url, shell, made) {
  const { p, mod, close } = await openAs(browser, url, shell, made, { width: 1440, height: 800 });
  const m = {};
  const lit = () => p.locator(".search-highlight-focus").count();
  const scrollTop = () => p.$eval(".pdf-scroller", (el) => el.scrollTop);

  // The whole document, and nothing that is not its text.
  await p.locator(".pdf-scroller").focus();
  await p.keyboard.press(`${mod}+a`);
  await p.keyboard.press(`${mod}+c`);
  const copied = await p.evaluate(() => navigator.clipboard.readText());
  m.sections = [...copied.matchAll(/^(\d+)\. Supply of Goods, part/gm)].map((x) => Number(x[1]));
  m.copiedOther = await p.$$eval(".margin-ask-input", (els, text) => els.some((el) => el.placeholder && text.includes(el.placeholder)), copied);
  await p.keyboard.press("Escape");

  // The end of a long name, in its place in the header.
  m.nameEnd = await p.evaluate(() => {
    const [name, box] = [".file-name", ".preview-filename-btn"].map((s) => document.querySelector(s));
    return name.dataset.cut && { text: name.dataset.cut, inside: name.getBoundingClientRect().right <= box.getBoundingClientRect().right && name.clientWidth > 0 };
  });

  // A look at the whole page, and back to the line.
  await p.$eval(".pdf-scroller", (el) => (el.scrollTop = 3300));
  await p.waitForTimeout(500);
  const line = await scrollTop();
  await p.keyboard.press(`${mod}+9`);
  await p.waitForTimeout(500);
  await p.keyboard.press(`${mod}+0`);
  await p.waitForTimeout(500);
  m.lineLost = Math.abs((await scrollTop()) - line);

  // Search closed: its hit stays lit for the next Escape, and the chord still knows the words.
  await p.keyboard.press(`${mod}+f`);
  await p.keyboard.type("written notice");
  await p.waitForTimeout(400);
  await p.keyboard.press("Enter");
  await p.waitForTimeout(700);
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);
  m.lit = [await lit()];
  await p.keyboard.press("Escape");
  await p.waitForTimeout(200);
  m.lit.push(await lit());
  await p.keyboard.press(`${mod}+g`);
  await p.waitForTimeout(700);
  m.lit.push(await lit());

  // The page tones, and what marks the one in force.
  await p.$eval(".pdf-scroller", (el) => (el.scrollTop = 0));
  m.tones = {};
  for (const [tone, at] of Object.entries(TONES)) {
    await p.locator(".toolbar-zoom").click();
    await p.locator('[role="menuitemradio"]').nth(7 + at).click();
    await p.waitForTimeout(500);
    m.tones[tone] = { blank: await blankColour(p), drawn: await paperColour(p) };
  }
  await p.locator(".toolbar-zoom").click();
  m.ticks = await p.$$eval('[role="menuitemradio"]', (rows) =>
    rows.map((r) => [r.getAttribute("aria-checked") === "true", !!r.querySelector(".menu-tick svg"), r.classList.contains("active")]),
  );
  await p.keyboard.press("Escape");

  // What stands beside the page lets the window through; what lies over the page does not.
  m.material = await p.evaluate(() => document.documentElement.dataset.material ?? null);
  await p.keyboard.press(`${mod}+b`);
  await p.waitForTimeout(900);
  m.beside = { strip: await groundOf(p, ".preview-with-thumbs:not([data-narrow]) > .thumb-sidebar") };
  // The assistant takes the strip's room: opened again, the strip lies over the page.
  await p.keyboard.press(`${mod}+Backslash`);
  await p.setViewportSize({ width: 1000, height: 800 });
  await p.waitForTimeout(900);
  m.beside.chat = await groundOf(p, ".chat-column:not(.chat-column-over)");
  await p.keyboard.press(`${mod}+b`);
  await p.waitForTimeout(900);
  m.over = { strip: await groundOf(p, ".preview-with-thumbs[data-narrow] > .thumb-sidebar") };
  await p.setViewportSize({ width: 900, height: 800 });
  await p.waitForTimeout(700);
  if ((await groundOf(p, ".chat-column")) === null) await p.keyboard.press(`${mod}+Backslash`);
  await p.waitForTimeout(500);
  m.over.chat = await groundOf(p, ".chat-column-over");
  await close();
  return m;
}

/** A landscape page fitted to the width is at least as large as one shown whole. */
async function slideWidths(browser, url) {
  const made = await makeDocument(browser, { landscape: true });
  const { p, mod, close } = await openAs(browser, url, "Windows", made, { width: 1920, height: 1080 });
  const width = () => p.$eval(".pdf-page-slot", (el) => Math.round(el.getBoundingClientRect().width));
  const fitWidth = await width();
  await p.keyboard.press(`${mod}+9`);
  await p.waitForTimeout(500);
  const fitPage = await width();
  await close();
  return { fitWidth, fitPage };
}

export async function readingChecks(browser, url) {
  const made = await makeDocument(browser);
  const measured = { slides: await slideWidths(browser, url) };
  const results = {
    "a landscape page fitted to the width is no smaller than shown whole": measured.slides.fitPage > 920 && measured.slides.fitWidth >= measured.slides.fitPage,
  };
  for (const shell of Object.keys(SHELLS)) {
    const m = (measured[shell] = await readAs(browser, url, shell, made));
    Object.assign(results, {
      [`${shell}: what lies over the page is opaque, what stands beside it is the window's material`]:
        m.material === "on" && m.beside.chat < 255 && m.beside.strip < 255 && m.over.chat === 255 && m.over.strip === 255,
      [`${shell}: Select All and Copy take every page, in order, and only the document`]:
        m.sections.length === LONG_PAGES && m.sections.every((n, i) => n === i + 1) && !m.copiedOther,
      [`${shell}: the header shows the end of a long file name`]: !!m.nameEnd && m.nameEnd.text.endsWith("v2.pdf") && m.nameEnd.inside,
      [`${shell}: Fit page and back returns to the line`]: m.lineLost <= 1,
      [`${shell}: a second Escape puts a closed search's light out, and the chord still steps on`]: m.lit.join() === "1,0,1",
      [`${shell}: a drawn page is the colour of the blank one`]: Object.values(m.tones).every(({ blank, drawn }) => blank.every((v, i) => Math.abs(v - drawn[i]) <= 1)),
      [`${shell}: a menu's choice in force has a tick, not the pointer's grey`]:
        m.ticks.filter(([on]) => on).length === 2 && m.ticks.every(([on, tick, grey]) => on === tick && !grey),
    });
  }
  return { measured, results };
}
