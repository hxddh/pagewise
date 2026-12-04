#!/usr/bin/env node
/**
 * Fetch the long documents into `eval/corpus/long/`: `npm run eval:fetch-long`.
 *
 * Every other document in the corpus is 3–19 pages, and a 38.0 probe showed
 * what that hides: the same 36 questions asked of the corpus run together as
 * one 51-page document put the right page first 21 times instead of 29. A
 * reader needs the assistant most for what they cannot read through
 * themselves, so these are book-length:
 *
 *   rfc9110.pdf       RFC 9110, HTTP Semantics — the RFC Editor's own PDF,
 *                     194 pages, numbered sections and a bookmark tree. RFCs
 *                     may be copied and redistributed in full (BCP 78).
 *   sanguo-1-24.pdf   《三國志演義》 chapters 1–24, from Project Gutenberg's
 *                     public-domain text (#23950), set here by Chromium with
 *                     one heading per chapter: CJK with no spaces, ~250 pages.
 *
 * They are kept apart from `fetched/` on purpose: the other suites' floors were
 * set on the short corpus, and 400 more pages would move them without anything
 * having changed. Only the searches that ask about length read these.
 * Both sources are pinned by SHA-256, so every run measures the same bytes.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dest = join(here, "long");
mkdirSync(dest, { recursive: true });

async function pinned(url, sha256) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== sha256) throw new Error(`${url}: sha256 ${digest}, expected ${sha256}`);
  return bytes;
}

const rfc = join(dest, "rfc9110.pdf");
if (!existsSync(rfc)) {
  writeFileSync(rfc, await pinned("https://www.rfc-editor.org/rfc/rfc9110.pdf", "60b30efa1048900833d1758440247fe8ac85a3134f2327388dcb24e07d814c89"));
  console.log("fetched rfc9110.pdf");
}

const sanguo = join(dest, "sanguo-1-24.pdf");
if (!existsSync(sanguo)) {
  const text = (
    await pinned("https://www.gutenberg.org/cache/epub/23950/pg23950.txt", "ed422e10c16c19af7ca7b09ca0320012e60776b3d7cb054769b8f7d9a19aea7d")
  ).toString("utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf("第一回：");
  const end = text.indexOf("第二十五回：");
  const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // The text is hard-wrapped at 40 characters; a paragraph is a blank-line
  // block, and CJK lines join with nothing between them.
  const html = text
    .slice(start, end)
    .split(/\n\s*\n/)
    .map((b) => b.split("\n").map((l) => l.trim()).join(""))
    .filter(Boolean)
    .map((p) => (/^第.{1,4}回：/.test(p) ? `<h1>${escape(p)}</h1>` : `<p>${escape(p)}</p>`))
    .join("\n");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  const page = await browser.newPage();
  await page.setContent(
    `<!doctype html><meta charset="utf-8"><title>三國志演義 第一回至第二十四回</title><style>
      body { font: 12pt/1.7 "Noto Serif CJK TC", "Noto Serif CJK SC", "Noto Sans CJK SC", "WenQuanYi Zen Hei", serif; }
      h1 { font-size: 16pt; break-before: page; margin: 0 0 1em; }
      p { margin: 0 0 .6em; text-indent: 0; }
    </style>${html}`,
  );
  await page.pdf({ path: sanguo, format: "A5", margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" }, outline: true, tagged: true });
  await browser.close();
  console.log("built sanguo-1-24.pdf");
}
