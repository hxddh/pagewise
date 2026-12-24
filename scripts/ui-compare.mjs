#!/usr/bin/env node
/**
 * The same screens of two builds, side by side (49.0).
 *
 *   node scripts/ui-compare.mjs base=../old/dist head=dist [--out .ui-compare]
 *
 * For a person to look at: it fails only when a screen of the last build named
 * cannot be reached at all. Nothing is kept as a baseline — a picture taken on
 * another machine differs by its fonts alone, and a check that is always red
 * is not read. Both builds are drawn here, by one browser, a moment apart, so
 * what differs is what the change did.
 *
 * Each screen in light and dark, English and Chinese. `index.html` in the
 * output shows before, after and what changed, the most changed first; the
 * same list goes to the job summary.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { CHROME, serveDist } from "./perf-probe.mjs";
import { harnessModels, installTauriMock } from "./ui-harness/tauri-mock.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--out");
const OUT = resolve(at < 0 ? ".ui-compare" : args.splice(at, 2)[1]);
const builds = args.map((a) => {
  const [name, dir] = a.split("=");
  if (!dir || !existsSync(resolve(dir, "index.html"))) throw new Error(`no build at ${a} — name=path/to/dist`);
  return { name, dist: resolve(dir) };
});
if (builds.length !== 2) throw new Error("two builds: base=path head=path");

const LOCALES = {
  en: {
    pdf: "eval/corpus/paper-en.pdf",
    name: "Adaptive Admission for Small Object Caches",
    ask: "What does the filter keep in memory?",
    find: "cache",
    answer:
      "The filter keeps a **fixed-size sketch**, so its memory does not grow with the cache〔p1 \"cache\"〕. It samples at \\(\\rho = \\frac{1}{64}\\):\n\n\\[m = \\sum_{i=1}^{32} 64 \\times 4 = 8192\\]\n\n### What that means\n\n- It admits an object only when it expects a second request.\n- The paper does not report this for the largest trace〔p2 \"no such words in the paper\"〕.\n\n| Trace | Miss ratio |\n|---|---:|\n| WEB | 35.4 |\n| CDN | 44.6 |",
  },
  "zh-CN": {
    pdf: "eval/corpus/contract-zh.pdf",
    name: "设备采购与维护服务合同",
    ask: "付款方式和违约责任是什么？",
    find: "违约金",
    answer:
      "合同价款分**三期**支付，第二期为 \\(4{,}368{,}000 \\times 60\\% = 2{,}620{,}800\\) 元：\n\n| 期次 | 条件 | 比例 |\n|---|---|---:|\n| 第一期 | 合同生效后三十日内 | 30% |\n| 第二期 | 最终验收合格后三十日内 | 60% |\n\n### 违约责任\n\n- 甲方逾期付款，按逾期金额的万分之三支付违约金〔p3 \"按逾期金额的万分之三向乙方支付违约金\"〕。\n- 原文没有约定这一条〔p2 \"合同里没有的一句话\"〕。",
  },
};
const THEMES = ["light", "dark"];

const button = (page, re) => page.getByRole("button", { name: re }).first();
/** What a reader does to get to each screen, from the one before it. */
const SCREENS = [
  ["welcome", async () => {}],
  ["reading", async (p) => {
    await button(p, /open document|打开文档/i).click();
    await p.locator('.pdf-page-slot[data-page="1"] canvas').first().waitFor();
    await p.waitForTimeout(700);
  }],
  ["answer", async (p, t) => {
    await p.locator("textarea").first().fill(t.ask);
    await p.keyboard.press("Enter");
    await p.waitForTimeout(2000);
  }],
  ["search", async (p, t) => {
    await p.keyboard.press("Control+f");
    await p.locator(".doc-search-input").waitFor();
    await p.keyboard.type(t.find);
    await p.locator(".doc-search-hit").first().waitFor();
  }, 2],
  ["commands", (p) => p.keyboard.press("Control+k"), 1],
  ["chat", async (p) => {
    await p.keyboard.press("Control+Backslash");
    await p.locator(".message-assistant-footer").first().waitFor();
    await p.waitForTimeout(800);
  }],
  ["record", (p) => p.getByRole("tab", { name: /record|记录/i }).first().click()],
  ["settings", (p) => p.keyboard.press("Control+,"), 1],
];

const chunk = (delta, finish = null) =>
  `data: ${JSON.stringify({ id: "h", object: "chat.completion.chunk", created: 1, model: "h", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

async function documentOf(locale) {
  const bytes = readFileSync(locale.pdf);
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    pages.push({ page: n, text: items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join(""), needs_vision: false, has_table: false });
  }
  await task.destroy();
  return { b64: bytes.toString("base64"), doc: { page_count: pages.length, title: locale.name, outline: [{ title: locale.name, page: 1, level: 1 }], pages } };
}

/** Every screen of one build in one theme and language; a name maps to its picture, or to why there is none. */
async function photograph(browser, port, theme, lang, { b64, doc }) {
  const t = LOCALES[lang];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: theme, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  const path = `/docs/${t.name}.pdf`;
  await page.route("https://api.github.com/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"tag_name":"v0.0.0"}' }));
  await page.route("**/chat/completions", (r) =>
    r.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `${chunk({ role: "assistant", content: "" })}${t.answer.match(/[\s\S]{1,40}/gu).map((w) => chunk({ content: w })).join("")}${chunk({}, "stop")}data: [DONE]\n\n`,
    }),
  );
  await page.addInitScript(installTauriMock, {
    pdfB64: b64,
    apiKey: "sk-harness",
    doc,
    files: {
      "models.json": harnessModels(),
      "preferences.json": { app: { theme, locale: lang } },
      "recent.json": { files: [{ path, name: `${t.name}.pdf`, kind: "pdf", openedAt: Date.now() - 20 * 60_000, lastPage: 2, totalPages: doc.page_count, findingCount: 2 }] },
    },
  });
  await page.addInitScript((p) => {
    window.__HARNESS_OPEN_PATH__ = p;
  }, path);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  await page.addStyleTag({ content: "*{caret-color:transparent!important;animation:none!important;transition:none!important}" });
  await page.waitForTimeout(500);
  const shots = {};
  for (const [name, act, escapes = 0] of SCREENS) {
    try {
      await act(page, t);
      await page.waitForTimeout(400);
      shots[name] = await page.screenshot();
    } catch (e) {
      shots[name] = String(e.message ?? e).split("\n")[0];
    }
    for (let i = 0; i < escapes; i += 1) await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
  }
  await page.close();
  return shots;
}

/** How much of two pictures differs, and a picture of where. */
const compare = (page, a, b) =>
  page.evaluate(
    async ([x, y]) => {
      const read = async (src) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const c = new OffscreenCanvas(img.width, img.height);
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        return { c, g, d: g.getImageData(0, 0, img.width, img.height) };
      };
      const [p, q] = [await read(x), await read(y)];
      let changed = 0;
      const n = p.d.data;
      const m = q.d.data;
      for (let i = 0; i < m.length; i += 4) {
        const far = Math.max(Math.abs(n[i] - m[i]), Math.abs(n[i + 1] - m[i + 1]), Math.abs(n[i + 2] - m[i + 2])) > 8;
        if (far) changed += 1;
        const grey = 255 - (255 - (m[i] + m[i + 1] + m[i + 2]) / 3) * 0.25;
        [m[i], m[i + 1], m[i + 2]] = far ? [217, 48, 37] : [grey, grey, grey];
      }
      q.g.putImageData(q.d, 0, 0);
      const bytes = new Uint8Array(await (await q.c.convertToBlob()).arrayBuffer());
      let s = "";
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { share: changed / (m.length / 4), png: btoa(s) };
    },
    [a.toString("base64"), b.toString("base64")],
  );

const browser = await chromium.launch({ executablePath: CHROME });
const servers = await Promise.all(builds.map((b) => serveDist(0, b.dist)));
const docs = Object.fromEntries(await Promise.all(Object.keys(LOCALES).map(async (l) => [l, await documentOf(LOCALES[l])])));
const sets = THEMES.flatMap((theme) => Object.keys(LOCALES).map((lang) => ({ theme, lang })));
mkdirSync(OUT, { recursive: true });
const viewer = await browser.newPage();
const rows = [];
// Two sets at a time: four pages is what a runner's four cores draw without waiting on each other.
const taken = [];
for (let i = 0; i < sets.length; i += 2) {
  taken.push(...(await Promise.all(sets.slice(i, i + 2).map(async (set) => ({
    ...set,
    shots: await Promise.all(servers.map((s) => photograph(browser, s.address().port, set.theme, set.lang, docs[set.lang]))),
  })))));
}
for (const { theme, lang, shots: [before, after] } of taken) {
  for (const [name] of SCREENS) {
    const id = `${name}-${theme}-${lang}`;
    const [a, b] = [before[name], after[name]];
    if (Buffer.isBuffer(a)) writeFileSync(join(OUT, `${id}.before.png`), a);
    if (!Buffer.isBuffer(b)) {
      rows.push({ id, share: 2, note: `not reached: ${b}` });
      continue;
    }
    writeFileSync(join(OUT, `${id}.after.png`), b);
    if (!Buffer.isBuffer(a)) {
      rows.push({ id, share: 1, note: "new, or not reached before" });
      continue;
    }
    const { share, png } = await compare(viewer, a, b);
    writeFileSync(join(OUT, `${id}.diff.png`), Buffer.from(png, "base64"));
    rows.push({ id, share, note: `${(share * 100).toFixed(2)}%` });
  }
}
await browser.close();
for (const s of servers) s.close();

rows.sort((a, b) => b.share - a.share);
const pictures = (id) => ["before", "after", "diff"].map((k) => (existsSync(join(OUT, `${id}.${k}.png`)) ? `<a href="${id}.${k}.png"><img loading="lazy" src="${id}.${k}.png" alt="${id}, ${k}"></a>` : "<span>—</span>")).join("");
writeFileSync(
  join(OUT, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>Screens, ${builds.map((b) => b.name).join(" and ")}</title><style>body{font:14px system-ui;margin:24px}section div{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}img{width:100%;border:1px solid #ccc}</style><h1>Before, after, what changed</h1>${rows.map((r) => `<section><h2>${r.id} — ${r.note.replace(/</g, "&lt;")}</h2><div>${pictures(r.id)}</div></section>`).join("")}`,
);
const table = `### Screens: before and after\n\nPictures are in this run's \`ui-compare\` artifact (open \`index.html\`).\n\n| Screen | Pixels changed |\n|---|---:|\n${rows.map((r) => `| ${r.id} | ${r.note} |`).join("\n")}\n`;
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
const lost = rows.filter((r) => r.share === 2);
if (lost.length > 0) {
  console.error(`::error::${lost.length} screen(s) could not be reached: ${lost.map((r) => r.id).join(", ")}`);
  process.exit(1);
}
