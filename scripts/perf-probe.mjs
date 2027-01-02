#!/usr/bin/env node
/**
 * The running app's performance, measured the same way every time.
 *
 *   npm run build
 *   npm run perf            # writes .perf/report.json, prints a table
 *
 * What this is: a regression gate, not a benchmark. Every number here was first
 * measured by hand during the 18.0 evaluation (docs/reviews/2026-10-14-pagewise
 * -v18-next-major-review.md §1.2), and the budgets below are those numbers with
 * room for a slower machine — roughly 2.5–3×, because a runner is not this
 * development machine and a gate that flakes is a gate people delete. A real
 * regression (an unvirtualized list, a re-render per stream chunk, a full-page
 * re-raster per scroll tick) is a 5–50× change, not a 20% one.
 *
 * What it measures, and why each one is here:
 *
 *   boot          — first contentful paint and the welcome screen's button, on
 *                   the production build served from disk.
 *   open          — a 120-page text PDF: click "Open document" to the first
 *                   rasterized canvas and to an active text layer.
 *   scrollReading — 80px a frame for 60 frames (reading pace): frame intervals,
 *                   dropped frames, long tasks, mounted page slots.
 *   scrollFling   — 500px a frame (a trackpad fling, ~30,000px/s).
 *   flingSettle   — from the last frame of a fling to the last page drawn, sharp
 *                   again and not only rough (60.0: two sleeps of the probe's
 *                   own were all it measured).
 *   jumpToEnd     — one scroll assignment to the last page, then long tasks.
 *   thumbnails    — first thumbnail painted, and how many of 120 items exist
 *                   (the sidebar is windowed; a regression here mounts 120).
 *   search        — a 500-page document, ⌘F, first hit located.
 *   answer        — a streamed answer over the real transport: time to the tool
 *                   step, to the first characters, frames during the stream,
 *                   long tasks, heap after.
 *   longchat      — 100 turns of history: render on open, scroll frames, and
 *                   the request body the next question sends.
 *   citedchat     — 12 answers with 8 citations each: a page turn and 12 letters
 *                   typed must not wait for them
 *   largefile     — a 30-page image-only PDF (the shape of a scan): first
 *                   raster, and the text layer, which is the local OCR path.
 *                   The file is ~2MB rather than tens of megabytes on purpose:
 *                   the mocked shell hands bytes to the page as a JavaScript
 *                   array, not Tauri's raw IPC response, so a 50MB fixture
 *                   would measure the harness. The bounded caches in
 *                   src/lib/pdf.ts (128MB of bitmaps, three documents of
 *                   bytes) still get exercised by the scroll scenarios.
 *   bigfile       — a ~200 MB scan-shaped PDF (46.0), served over HTTP with
 *                   Range support rather than as base64: first raster, heap
 *                   and long tasks, which is where reading it by range shows.
 *   idle          — main-thread work per second with the document open and
 *                   nothing happening, read from the DevTools protocol's
 *                   TaskDuration (22.0), with the probe's own frame recorder
 *                   stopped.
 *   geometry      — `getPageGeometry` calls per mounted page once the open
 *                   settles: each overlay layer asks on its own (22.0).
 *   flingRasters  — pages rasterized from the end of a fling to the settle:
 *                   the end of "hurry" re-renders what was drawn rough, and
 *                   the question is whether it re-renders more (22.0).
 *   outline       — a 1,000-entry outline (the Rust cap on a synthesized
 *                   one): time to the first row, rows mounted, long tasks.
 *   dpr2          — the reader's open and reading-pace scroll on a 2× screen
 *                   (v47 review): what a retina window costs, and that no
 *                   canvas passes the pixel cap.
 *   zoom400       — the 120-page document at 400%: on a 2× screen, where the
 *                   canvas cap binds, the largest canvas and its CSS size; on a
 *                   1× screen, scrolled two pages down and back, whether the
 *                   pages it comes back to are painted from the cache.
 *   bigScroll     — the ~200 MB scan scrolled from first page to last: pages
 *                   painted, pages cleaned up, and pages pdf.js still holds
 *                   resources for at the end (`livePages`, v47 review §2.8),
 *                   plus the worker's heap where the DevTools protocol gives it.
 *   record        — the Record opened with 60 and with 500 findings, already
 *                   placed: the longest time the window does not answer (60.0).
 *   switching     — 20 documents opened in turn: what the heap keeps of the
 *                   ones left, which only the built bundle shows (60.0).
 *   bm25          — `rankPages` over 500 pages, in Node: the first call builds
 *                   (and, since 38.0, the assistant's search for a word on every
 *                   page of a 1,000-page book, whose exact hits are ranked)
 *                   the index (what each newly indexed page costs the next
 *                   search), the second reads it.
 *
 * It does NOT measure WebKitGTK, WebView2 or a real window: Chromium here,
 * a mocked Tauri shell (scripts/ui-harness/tauri-mock.mjs), no Rust. The model
 * is a local SSE server, so "time to first token" is transport plus render, not
 * a provider's latency.
 *
 * "Painted" means there is a picture on the canvas (`__painted`, 60.0). Until
 * then it was `canvas.width > 0`, and a canvas nothing has drawn on is 300 wide:
 * with every paint held back 1.4 s, each first raster still passed.
 *
 * The document is generated at run time (Chromium's own `page.pdf()` prints it)
 * rather than committed: a 120-page fixture in git would be a binary nobody can
 * read, and its text has to match what the mocked shell reports anyway — one
 * generator produces both, so they cannot drift.
 */
import { chromium } from "playwright";
import { installTauriMock } from "./ui-harness/tauri-mock.mjs";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, existsSync, openSync, writeSync, closeSync, statSync, realpathSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const OUT_DIR = join(ROOT, ".perf");
const WORK = join(tmpdir(), "pagewise-perf");
export const CHROME =
  process.env.PLAYWRIGHT_CHROMIUM_PATH ||
  (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

/** Budgets: the measured value with room for a slower machine. See the header. */
const BUDGETS = {
  bootAppReadyMs: 800,
  // 45.0: the document view no longer suspends behind React's 300 ms fallback
  // throttle and pdf.js's worker is started before the first open. Measured
  // 172–194 / 261–304 ms locally (556 / 645 on CI before). The ceilings keep
  // about 2× room for a slower runner and still fail if that wait comes back.
  openFirstRasterMs: 450,
  openFirstTextLayerMs: 600,
  scrollP95Ms: 25,
  scrollFramesOver50: 1,
  scrollLongTasks: 1,
  // A fling is allowed to drop a frame or two on a busy machine — 33ms is two
  // refresh intervals, not a stall. The regression this catches is a page
  // rasterized on the scroll path: 100ms+ frames, or a settle that never ends.
  flingP95Ms: 40,
  flingFramesOver50: 1,
  // 60.0: measured from the fling's last frame, no sleep in it. The rough pages are
  // drawn sharp 160 ms after the scroll stops; measured 233–284.
  settleMs: 700,
  jumpLongTasks: 1,
  // 60.0: drawn, not only listed: 86 here (listed: 37–66 ms in twelve CI runs).
  thumbFirstMs: 300,
  thumbItemsMax: 40,
  searchFirstHitMs: 1200,
  answerFirstTextMs: 1200,
  // The stream lasts under a second here, ~19 frames: at that count "p95" is the
  // single worst frame, and one dropped frame (33ms) failed the 34.0.0 release on
  // CI while every local run read 16.8. The long-chat allowance below (one or two
  // dropped frames) applies, and a frame over 50ms — what a re-render per stream
  // chunk produces — is counted on its own (v35).
  answerP95Ms: 40,
  answerFramesOver50: 1,
  answerLongTasks: 3,
  // Measured 627–659 ms locally, 748 on CI (44.0.1). Skipping layout for
  // off-screen messages (`content-visibility`) saved ~100 ms but opened the
  // conversation scrolled to the wrong place, so it was not kept (45.0).
  longchatRenderMs: 1200,
  // Time until the newest turns of a 100-turn chat are drawn (46.0).
  longchatFirstTurnsMs: 500,
  // 200 messages scrolled by rAF: the same one-or-two-dropped-frames allowance
  // as the fling. Measured 16.8ms on an idle machine, 33.2ms once when the
  // probe's four scenarios shared it — a gate that fails on that is a gate
  // someone deletes.
  longchatScrollP95Ms: 40,
  longchatRequestBytesMax: 40_000,
  // Time lost past 50 ms, summed, over a page turned and over twelve letters typed beside 12 answers
  // with 96 citations (54.0). Measured 0 and 0; 3,202 and 19,063 while each one checked them all again.
  citedchatBlockedMs: 200,
  // The same conversation as its document opens (55.0). Measured 429; 2,291 while every part of an answer checked it.
  citedchatOpenBlockedMs: 1000,
  largeFileFirstRasterMs: 1200,
  // 46.0: a 200 MB scan is read by range. Measured 502–592 ms to the first
  // page locally (941–1,095 read whole), 15–16 MB of heap (215 read whole) and
  // no long task (two or three of ~130 ms read whole). The heap ceiling is what
  // fails first if the file is read whole again.
  bigFileFirstRasterMs: 1200,
  bigFileHeapMb: 64,
  // 49.0: the time lost past 50 ms, summed, in place of a count of long tasks: a
  // task of 49 ms or 51 moved the count by one from run to run, and moves this
  // by 1 ms. Two tasks of 130 ms — the file read whole again — make 160.
  bigFileBlockedMs: 100,
  // The image-only document's text layer only activates once local OCR has
  // read the page. Since 31.0 the engine is in Rust and the harness answers
  // for it at once (tauri-mock.mjs), so this times the app's side of the OCR
  // path; it is budgeted so a change that makes OCR never finish (the failure
  // mode: a text layer that waits forever) fails the gate.
  // 241–385 ms in twelve CI runs of December 2026 (60.0; it was 40 s, from when the engine ran here).
  largeFileFirstTextLayerMs: 1200,
  // 23–26 MB in the same runs.
  heapAfterAnswerMb: 60,
  // 22.0's measurements, each recorded first (docs/reviews/2026-10-15-pagewise
  // -v22-evaluation.md §3.3 item 12) and given the same room. None was over
  // what it is compared with, so none was "fixed".
  //
  // Measured 2.3ms/s with the recorder stopped: nothing polls or animates
  // while a document sits open. A spinner or an interval left running is
  // tens of ms/s.
  idleCpuMsPerS: 8,
  // 1.5 with one overlay (a link) on every page: 3 calls for 2 mounted pages.
  // Each layer with something to draw asks once; a layer asking per render
  // is the regression.
  geometryPerPageMax: 3,
  // 1.0: the end of "hurry" re-renders each mounted page once, at full
  // quality — the pages it drew rough. Twice is the waste the 20.0 review
  // feared and the effect deps would allow.
  flingRastersPerSlotMax: 2,
  // 34–62 ms in twelve CI runs (60.0; 243–337 when this was first budgeted, all 1,000 rows mounted).
  outlineFirstRowMs: 250,
  outlineLongTasks: 2,
  // 5.5–19 ms in twelve CI runs to build the index over 500 pages (60.0; 130–157 in 22.0). Every
  // newly indexed page makes the next agent search build it again.
  bm25BuildMs: 60,
  // 38.0: a word on all 1,000 pages of a book, exact hits ordered by relevance — the first search
  // builds the index over 500 pages not yet tokenized. CI: 540ms with a quadratic hyphen
  // pattern, 360ms after; 140ms on a dev container. The budget sits below the regression.
  exactBookFirstMs: 500,
  // v47 review, first recorded with generous room. A 2× screen paints four
  // times the pixels: 367–426 ms to the first page here. Reading-pace scroll
  // drops two or three frames as new pages raster (p95 50–83 ms, the same on
  // 47.0.0 before these changes); a raster on the scroll path is hundreds.
  dpr2FirstRasterMs: 900,
  dpr2ScrollP95Ms: 120,
  // pdf.js's canvas, capped (src/lib/pdf.ts MAX_CANVAS_PIXELS): 400% on a 2× screen asks for ~48 Mpx.
  maxCanvasPixels: 16 * 1024 * 1024,
  // Two pages down at 400% and back: the pages returned to come from the cache.
  zoom400ReturnCacheHitsMin: 1,
  // Pages pdf.js holds resources for after a scroll through the whole scan:
  // the mounted window and what is still being cleaned up, not every page seen.
  // Measured 2 of 124 painted. (Worker heap from the DevTools protocol is
  // reported too, but it is the file's bytes — pdf.js sizes its range buffer
  // to the whole file at open — and moved 221 → 226–229 MB with or without
  // cleanup, so it is not what this gates on.)
  bigScrollLivePagesMax: 12,
  // 60.0: the longest task as the Record opens. Measured under 50 and
  // 58–103; 219 and 1,568 while every row judged its finding again.
  record60LongestTaskMs: 100,
  record500LongestTaskMs: 160,
  // 60.0: heap kept from the 8th document to the 20th, collected. Measured 0.7–1.1;
  // 7.3 while each document left stayed.
  switchingHeapGrowthMb: 4,
};

// ---------------------------------------------------------------- fixtures
const WORDS =
  "the quick brown fox jumps over a lazy dog while readers annotate margins and researchers verify claims against the page they came from a table of measurements records each run and the method stays visible so anyone can reproduce it".split(
    " ",
  );

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** One page of prose, deterministic per page number. */
function pageProse(page) {
  const rng = makeRng(42 + page * 7919);
  const paragraphs = [];
  for (let p = 0; p < 6; p++) {
    const words = [];
    for (let i = 0; i < 64; i++) words.push(WORDS[Math.floor(rng() * WORDS.length)]);
    paragraphs.push(words.join(" "));
  }
  return `Section ${page} — working notes\n\n${paragraphs.join("\n\n")}`;
}

function pageHtml(page) {
  const paragraphs = pageProse(page)
    .split("\n\n")
    .map((t, i) => (i === 0 ? `<h2>${t}</h2>` : `<p>${t}</p>`))
    .join("");
  return `<section style="page-break-after: always">${paragraphs}</section>`;
}

/** The lines of those pages, where a quote is looked up. */
function pageLines(pageCount) {
  return Object.fromEntries(
    Array.from({ length: pageCount }, (_, i) => [
      i + 1,
      pageProse(i + 1)
        .split("\n\n")
        .flatMap((text) => text.match(/(?:\S+\s*){1,12}/g))
        .map((text, line) => ({ text: text.trim(), rect: { x: 72, y: 700 - line * 15, width: 460, height: 11 } })),
    ]),
  );
}

/** The mocked shell's document for a text fixture. */
export function textDoc(pageCount, title) {
  return {
    page_count: pageCount,
    title,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      page: i + 1,
      text: pageProse(i + 1),
      needs_vision: false,
      has_table: false,
    })),
    outline: Array.from({ length: Math.min(pageCount, 60) }, (_, i) => ({
      title: `Section ${i + 1}`,
      page: i + 1,
      level: 1,
    })),
    links: [],
    figures: [],
  };
}

/** An image-only page, the shape of a scan: no text, one full-page raster. */
export function scanDoc(pageCount, title) {
  return {
    page_count: pageCount,
    title,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      page: i + 1,
      text: "",
      needs_vision: true,
      has_table: false,
    })),
    outline: [],
    links: [],
    figures: [],
  };
}

// ---------------------------------------------------------------- servers
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};

/** `dist/` over HTTP. One file per request; no caching needed. */
/** Fixtures too large to hand the page as base64, served by path with Range support (46.0). */
const servedFixtures = new Map();

/** Fixture bytes held in memory, as the shell holds an open PDF's snapshot. */
const fixtureBytes = new Map();

function serveFixture(req, res, file) {
  if (!fixtureBytes.has(file)) fixtureBytes.set(file, readFileSync(file));
  const bytes = fixtureBytes.get(file);
  const size = bytes.byteLength;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const head = { "content-type": "application/pdf", "accept-ranges": "bytes", "access-control-allow-origin": "*" };
  if (!range) {
    res.writeHead(200, { ...head, "content-length": size });
    res.end(bytes);
    return;
  }
  const start = Number(range[1]);
  const end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
  res.writeHead(206, { ...head, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}` });
  res.end(bytes.subarray(start, end + 1));
}

export function serveDist(port, dist = DIST) {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const fixture = servedFixtures.get(path);
    if (fixture) {
      serveFixture(req, res, fixture);
      return;
    }
    const file = join(dist, path === "/" ? "index.html" : decodeURIComponent(path));
    if (!file.startsWith(dist) || !existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

/** An OpenAI-compatible endpoint that streams a canned answer word by word. */
export function serveModel(port, answer) {
  let calls = 0;
  const log = [];
  const server = createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls += 1;
      log.push({ call: calls, bytes: body.length });
      res.writeHead(200, { ...cors, "content-type": "text/event-stream", "cache-control": "no-cache" });
      const chunk = (delta, finish = null) =>
        res.write(
          `data: ${JSON.stringify({
            id: "perf",
            object: "chat.completion.chunk",
            created: 1,
            model: "perf",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`,
        );
      if (calls === 1) {
        // One tool step first, so the run exercises the real tool loop.
        chunk({
          role: "assistant",
          tool_calls: [
            { index: 0, id: "t1", type: "function", function: { name: "read", arguments: "" } },
          ],
        });
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"pages":1}' } }] });
        chunk({}, "tool_calls");
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      chunk({ role: "assistant", content: "" });
      const words = answer.split(" ");
      let i = 0;
      const timer = setInterval(() => {
        if (i >= words.length) {
          clearInterval(timer);
          chunk({}, "stop");
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        chunk({ content: `${words[i]} ` });
        i += 1;
      }, 6);
      res.on("close", () => clearInterval(timer));
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, log })));
}

// ---------------------------------------------------------------- measuring
const results = { measuredAt: new Date().toISOString(), stages: {}, notes: [] };

/** rAF frame recorder plus long-task observer, installed in the page. */
async function installProbes(page) {
  await page.evaluate(() => {
    // A picture, and not a canvas with a size: a small copy of it is not all one colour.
    const small = Object.assign(document.createElement("canvas"), { width: 48, height: 48 }).getContext("2d", { willReadFrequently: true });
    window.__painted = (c) => {
      if (!c?.width) return false;
      small.drawImage(c, 0, 0, 48, 48);
      const px = small.getImageData(0, 0, 48, 48).data;
      let [lo, hi] = [255, 0];
      for (let i = 0; i < px.length; i += 4) [lo, hi] = [Math.min(lo, px[i]), Math.max(hi, px[i])];
      return hi - lo > 8 && hi > 128;
    };
    window.__slotsPainted = () => {
      const slots = [...document.querySelectorAll(".pdf-page-slot")];
      return slots.length > 0 && slots.every((s) => window.__painted(s.querySelector("canvas")));
    };
    window.__perf = { frames: [], long: [] };
    const tick = (t) => {
      if (window.__perf.paused) {
        window.__perf.ticking = false;
        return;
      }
      window.__perf.frames.push(t);
      requestAnimationFrame(tick);
    };
    window.__perf.ticking = true;
    window.__perf.resume = () => {
      window.__perf.paused = false;
      if (!window.__perf.ticking) {
        window.__perf.ticking = true;
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__perf.long.push(Math.round(e.duration));
      }).observe({ entryTypes: ["longtask"] });
    } catch {
      // longtask is Chromium-only; the rest of the probe still works.
    }
  });
}

async function frameStats(page, from) {
  const frames = await page.evaluate((f) => window.__perf.frames.slice(f), from);
  const deltas = [];
  for (let i = 1; i < frames.length; i++) deltas.push(frames[i] - frames[i - 1]);
  deltas.sort((a, b) => a - b);
  const at = (p) => (deltas.length ? Math.round(deltas[Math.min(deltas.length - 1, Math.floor(p * deltas.length))] * 10) / 10 : null);
  return {
    frames: frames.length,
    p50: at(0.5),
    p95: at(0.95),
    max: deltas.length ? Math.round(deltas[deltas.length - 1] * 10) / 10 : null,
    over50: deltas.filter((x) => x > 50).length,
  };
}

async function state(page) {
  return page.evaluate(() => ({
    slots: document.querySelectorAll(".pdf-page-slot").length,
    nodes: document.getElementsByTagName("*").length,
    heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    scrollTop: Math.round(document.querySelector(".pdf-scroller")?.scrollTop ?? -1),
  }));
}

/** The app's own counts (`src/lib/perf-counters.ts`). */
async function counters(page) {
  return page.evaluate(() => ({ raster: 0, geometry: 0, ...(globalThis.__pagewiseCounters ?? {}) }));
}

/** Open the mocked document and wait for the first rasterized page. */
export async function openDocument(page) {
  const mark = await page.evaluate(() => performance.now());
  await page.getByRole("button", { name: /open document/i }).first().click();
  await page.waitForFunction(() => window.__painted(document.querySelector(".pdf-page-slot canvas")), null, { timeout: 120_000, polling: 16 });
  const firstRasterMs = Math.round((await page.evaluate(() => performance.now())) - mark);
  await page.waitForFunction(() => document.querySelector(".pdf-text-layer-active"), null, {
    timeout: 120_000,
    polling: 16,
  });
  const firstTextLayerMs = Math.round((await page.evaluate(() => performance.now())) - mark);
  return { firstRasterMs, firstTextLayerMs };
}

/** A page wired to the mocked shell, the model server and the dist server. */
export async function newPage(browser, { pdf, pdfUrl, pdfLength, doc, runsByPage, appPort, modelPort, models, files, dpr = 1, zoom, init }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
  if (zoom !== undefined) {
    // The document's own saved zoom (usePdfViewer.ts), so it opens at it.
    await page.addInitScript(
      ([path, z]) => localStorage.setItem("pagewise.zoomByDocument", JSON.stringify({ [path]: z })),
      [doc.path ?? `/perf/${doc.title}.pdf`, zoom],
    );
  }
  const problems = [];
  // The app's daily update check asks GitHub for the latest release. Answered here: from a CI runner
  // GitHub sometimes refuses it (403, rate limit), and that error would fail the probe for nothing it measures.
  await page.route("https://api.github.com/repos/hxddh/pagewise/releases/latest", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tag_name: "v0.0.0" }) }),
  );
  page.on("pageerror", (e) => problems.push(String(e)));
  // A failed load's text does not say what failed; its location does.
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const url = m.location()?.url;
    problems.push(url ? `${m.text()} (${url})` : m.text());
  });
  await page.addInitScript(installTauriMock, {
    pdfB64: pdf ? pdf.toString("base64") : "",
    pdfUrl,
    pdfLength,
    doc,
    runsByPage,
    apiKey: "sk-perf",
    files: { "models.json": models ?? perfModels(modelPort), ...files },
  });
  await page.addInitScript((p) => {
    window.__HARNESS_OPEN_PATH__ = p;
  }, doc.path ?? `/perf/${doc.title}.pdf`);
  if (init) await page.addInitScript(init);
  await page.goto(`http://127.0.0.1:${appPort}/`, { waitUntil: "load" });
  await installProbes(page);
  return { page, problems };
}

/**
 * `models.json` with the local SSE server as an OpenAI-compatible connection
 * that declares tools, and the assistant role on it (docs/MODEL-CONFIG.md).
 */
export function perfModels(modelPort) {
  return {
    models: {
      version: 1,
      connections: [
        {
          id: "c_perf",
          kind: "openai-compatible",
          label: "Perf",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          declared: { vision: false, tools: true, contextTokens: 128000, reasoningEfforts: [] },
        },
      ],
      roles: { assistant: { connection: "c_perf", model: "perf-model", reasoning: "auto", verbosity: "auto" }, vision: null, quick: null },
    },
  };
}

// ---------------------------------------------------------------- scenarios
async function scenarioReader(browser, ctx) {
  const { page, problems } = await newPage(browser, ctx);
  const out = {};

  await page.getByRole("button", { name: /open document/i }).first().waitFor({ timeout: 30_000 });
  out.boot = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    return {
      fcpMs: fcp ? Math.round(fcp.startTime) : null,
      appReadyMs: Math.round(performance.now()),
      domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
    };
  });

  await page.evaluate(() => {
    window.__perf.long.length = 0;
  });
  Object.assign(out, await openDocument(page));
  out.openLongTasks = await page.evaluate(() => window.__perf.long.slice());
  await page.waitForTimeout(2000);
  out.open = { ...(await state(page)), ...(await counters(page)) };
  out.geometryPerPage = out.open.slots ? Math.round((out.open.geometry / out.open.slots) * 10) / 10 : null;

  // Nothing happening: what the open document costs the main thread anyway.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const taskSeconds = async () =>
    (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration")?.value ?? 0;
  // The frame recorder stops for it: an rAF loop is exactly the idle work
  // this is meant to find, and the probe's own would be all it found.
  await page.evaluate(() => {
    window.__perf.paused = true;
  });
  await page.waitForTimeout(100);
  const idleFrom = await taskSeconds();
  const idleStart = Date.now();
  await page.waitForTimeout(5000);
  out.idleCpuMsPerS = Math.round((((await taskSeconds()) - idleFrom) * 1000 * 10) / ((Date.now() - idleStart) / 1000)) / 10;
  await page.evaluate(() => window.__perf.resume());

  const scroll = async (pxPerFrame, frames) => {
    const meta = await page.evaluate(
      async ([px, n]) => {
        const sc = document.querySelector(".pdf-scroller");
        const f0 = window.__perf.frames.length;
        window.__perf.long.length = 0;
        await new Promise((resolve) => {
          let i = 0;
          const step = () => {
            sc.scrollTop += px;
            i += 1;
            if (i >= n) {
              window.__scrollEnd = performance.now();
              resolve();
              return;
            }
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
        return { f0 };
      },
      [pxPerFrame, frames],
    );
    const stats = await frameStats(page, meta.f0);
    return { ...stats, longTasks: await page.evaluate(() => window.__perf.long.length) };
  };

  out.scrollReading = await scroll(80, 60);
  await page.waitForTimeout(800);
  out.scrollFling = await scroll(500, 40);
  const afterFling = await counters(page);

  // The last moment a mounted page had no picture or one was being drawn, before half a second of neither.
  out.flingSettleMs = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const count = globalThis.__pagewiseCounters;
        let last = window.__scrollEnd;
        const step = () => {
          const now = performance.now();
          if (now - window.__scrollEnd > 30_000) return reject(new Error("the pages never settled after a fling"));
          if (count.raster !== count.rasterDone || !window.__slotsPainted()) last = now;
          if (now - last > 500) resolve(Math.round(last - window.__scrollEnd));
          else requestAnimationFrame(step);
        };
        step();
      }),
  );
  const settled = { ...(await counters(page)), ...(await state(page)) };
  out.flingRasters = { rasters: settled.raster - afterFling.raster, slots: settled.slots };
  out.flingRastersPerSlot = settled.slots ? Math.round((out.flingRasters.rasters / settled.slots) * 10) / 10 : null;

  await page.evaluate(() => {
    window.__perf.long.length = 0;
    const sc = document.querySelector(".pdf-scroller");
    sc.scrollTop = sc.scrollHeight - sc.clientHeight;
  });
  await page.waitForTimeout(1500);
  out.jumpToEnd = { longTasks: await page.evaluate(() => window.__perf.long.length), ...(await state(page)) };

  const thumbStart = Date.now();
  // 39.0 gave the page sidebar its own header button and took it out of ⋯.
  await page.locator(".header-sidebar-toggle").first().click();
  await page.waitForFunction(() => document.querySelector(".thumb-canvas[data-drawn]"), null, {
    timeout: 30_000,
    polling: 16,
  });
  out.thumbFirstMs = Date.now() - thumbStart;
  await page.waitForTimeout(1200);
  out.thumbItems = await page.evaluate(() => document.querySelectorAll(".thumb-item").length);
  // Closing goes through the same button.
  await page.locator(".header-sidebar-toggle").first().click();
  await page.waitForTimeout(400);

  // The streamed answer, over the real transport (the local SSE server).
  const sendMark = await page.evaluate(() => {
    window.__perf.long.length = 0;
    return performance.now();
  });
  const composer = page.getByRole("textbox", { name: /ask about this document/i });
  await composer.click();
  await composer.fill("What does this page say?");
  const sendButton = page.getByRole("button", { name: /^send$/i });
  if (await sendButton.isEnabled().catch(() => false)) await sendButton.click();
  else await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => !!document.querySelector(".tool-fold, .tool-chip") || (document.querySelector(".markdown")?.textContent ?? "").trim().length > 0,
    null,
    { timeout: 60_000, polling: 16 },
  );
  const toolStepMs = Math.round((await page.evaluate(() => performance.now())) - sendMark);
  await page.waitForFunction(() => (document.querySelector(".markdown")?.textContent ?? "").trim().length > 0, null, {
    timeout: 60_000,
    polling: 16,
  });
  const firstTextMs = Math.round((await page.evaluate(() => performance.now())) - sendMark);
  const streamFrom = await page.evaluate(() => window.__perf.frames.length);
  await page.waitForFunction(
    () => !/^\s*stop\s*$/i.test(document.querySelector(".composer-footer")?.textContent ?? ""),
    null,
    { timeout: 120_000, polling: 64 },
  );
  await page.waitForTimeout(300);
  out.answer = {
    toolStepMs,
    firstTextMs,
    streamMs: Math.round((await page.evaluate(() => performance.now())) - sendMark),
    ...(await frameStats(page, streamFrom)),
    longTasks: await page.evaluate(() => window.__perf.long.length),
    heapMb: (await state(page)).heapMb,
  };

  out.problems = problems;
  return out;
}

/** The largest canvas on the page, in pixels, and the CSS width of the first page's. */
async function canvasSizes(page) {
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll(".pdf-page-slot canvas")];
    const px = canvases.map((c) => c.width * c.height);
    return {
      maxCanvasPx: px.length ? Math.max(...px) : 0,
      firstCssWidth: canvases[0] ? Math.round(parseFloat(canvases[0].style.width || "0")) : 0,
      firstPixelWidth: canvases[0]?.width ?? 0,
    };
  });
}

async function waitForPaintedSlots(page, timeout = 30_000) {
  await page.waitForFunction(() => window.__slotsPainted(), null, { timeout, polling: 32 });
}

/** Open and read at pace on a 2× screen (v47 review). */
async function scenarioDpr2(browser, ctx) {
  const { page, problems } = await newPage(browser, { ...ctx, dpr: 2 });
  const out = {};
  Object.assign(out, await openDocument(page));
  await page.waitForTimeout(1500);
  const f0 = await page.evaluate(() => {
    window.__perf.long.length = 0;
    return window.__perf.frames.length;
  });
  await page.evaluate(async () => {
    const sc = document.querySelector(".pdf-scroller");
    await new Promise((resolve) => {
      let i = 0;
      const step = () => {
        sc.scrollTop += 80;
        if (++i >= 60) return resolve();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  });
  out.scroll = { ...(await frameStats(page, f0)), longTasks: await page.evaluate(() => window.__perf.long.length) };
  await page.waitForTimeout(800);
  await waitForPaintedSlots(page);
  Object.assign(out, await canvasSizes(page));
  out.problems = problems;
  await page.close();
  return out;
}

/**
 * The document at 400% (v47 review §2.9). On a 2× screen the canvas cap binds:
 * the largest canvas and the first page's CSS width say it is capped and still
 * drawn at full size. On a 1× screen the reader scrolls two pages down and back,
 * and the pages they come back to should be cache hits, not rasters.
 */
async function scenarioZoom400(browser, ctx, dpr) {
  const { page, problems } = await newPage(browser, { ...ctx, dpr, zoom: 4 });
  const out = { dpr };
  await openDocument(page);
  await page.waitForTimeout(1500);
  await waitForPaintedSlots(page);
  Object.assign(out, await canvasSizes(page));
  if (dpr === 1) {
    const pageStep = await page.evaluate(() => {
      const slots = [...document.querySelectorAll(".pdf-page-slot")];
      return slots.length > 1 ? slots[1].offsetTop - slots[0].offsetTop : slots[0]?.offsetHeight ?? 0;
    });
    await page.evaluate((y) => {
      document.querySelector(".pdf-scroller").scrollTop = y;
    }, pageStep * 2);
    await page.waitForTimeout(600);
    await waitForPaintedSlots(page);
    await page.waitForTimeout(1200);
    const before = await counters(page);
    await page.evaluate(() => {
      document.querySelector(".pdf-scroller").scrollTop = 0;
    });
    await page.waitForTimeout(600);
    await waitForPaintedSlots(page);
    await page.waitForTimeout(600);
    const after = await counters(page);
    out.returnRasters = after.raster - before.raster;
    out.returnCacheHits = (after.cacheHit ?? 0) - (before.cacheHit ?? 0);
    Object.assign(out, { maxCanvasPxAfterScroll: (await canvasSizes(page)).maxCanvasPx });
  }
  out.problems = problems;
  await page.close();
  return out;
}

/** The DevTools ids of the browser's workers now: what a scenario started is the ones added after. */
async function workerTargets(browser) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { targetInfos } = await session.send("Target.getTargets");
    return targetInfos.filter((t) => t.type === "worker").map((t) => t.targetId);
  } finally {
    await session.detach().catch(() => {});
  }
}

/**
 * The heap of the given workers (pdf.js's and its renderer's), in MB, summed,
 * through the DevTools protocol: JS heap plus array-buffer backing stores where
 * this Chromium reports them. Null where it gives nothing.
 */
async function workerHeapMb(browser, targetIds) {
  let session;
  try {
    session = await browser.newBrowserCDPSession();
    let total = 0;
    let measured = 0;
    for (const targetId of targetIds) {
      const { sessionId } = await session.send("Target.attachToTarget", { targetId, flatten: false });
      const reply = new Promise((resolve) => {
        const onMessage = (e) => {
          if (e.sessionId !== sessionId) return;
          const msg = JSON.parse(e.message);
          if (msg.id !== 1) return;
          session.off("Target.receivedMessageFromTarget", onMessage);
          resolve(msg.result ?? null);
        };
        session.on("Target.receivedMessageFromTarget", onMessage);
      });
      await session.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id: 1, method: "Runtime.getHeapUsage" }),
      });
      const usage = await Promise.race([reply, new Promise((r) => setTimeout(() => r(null), 2000))]);
      await session.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      if (usage) {
        total += (usage.usedSize ?? 0) + (usage.backingStorageSize ?? 0) + (usage.embedderHeapUsedSize ?? 0);
        measured += 1;
      }
    }
    return measured ? Math.round(total / 1048576) : null;
  } catch {
    return null;
  } finally {
    await session?.detach().catch(() => {});
  }
}

/**
 * The ~200 MB scan scrolled from first page to last (v47 review §2.8): what
 * pdf.js still holds at the end should be the pages near the reader, not every
 * page they passed. `livePages` is the app's own count of pages painted and not
 * yet cleaned up; worker heap is reported where Chromium gives it.
 */
async function scenarioBigScroll(browser, ctx) {
  const known = new Set(await workerTargets(browser));
  const { page, problems } = await newPage(browser, ctx);
  const out = {};
  await openDocument(page);
  await page.waitForTimeout(1500);
  // This page's workers: the ones that were not there before it opened.
  const mine = (await workerTargets(browser)).filter((id) => !known.has(id));
  out.workers = mine.length;
  out.workerHeapMbBefore = await workerHeapMb(browser, mine);
  const started = Date.now();
  let steps = 0;
  for (;;) {
    const done = await page.evaluate(() => {
      const sc = document.querySelector(".pdf-scroller");
      const atEnd = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
      if (!atEnd) sc.scrollTop += sc.clientHeight;
      return atEnd;
    });
    if (done || steps > 2000) break;
    steps += 1;
    await page.waitForTimeout(60);
    await waitForPaintedSlots(page, 5_000).catch(() => {});
  }
  out.scrollMs = Date.now() - started;
  out.steps = steps;
  await page.waitForTimeout(1500);
  const c = await counters(page);
  out.pagesPainted = c.pagePainted ?? 0;
  out.pagesCleanedUp = c.pageCleanup ?? 0;
  out.livePages = c.livePages ?? null;
  out.slots = (await state(page)).slots;
  out.heapMb = (await state(page)).heapMb;
  out.workerHeapMbAfter = await workerHeapMb(browser, mine);
  out.problems = problems;
  await page.close();
  return out;
}

async function scenarioSearch(browser, ctx) {
  const { page, problems } = await newPage(browser, ctx);
  const out = {};
  await openDocument(page);
  await page.waitForTimeout(1500);
  const mark = await page.evaluate(() => performance.now());
  await page.keyboard.press("Control+f");
  await page.waitForFunction(() => !!document.querySelector(".doc-search-input"), null, {
    timeout: 30_000,
    polling: 16,
  });
  await page.keyboard.type("measurements records");
  await page.waitForFunction(() => document.querySelectorAll(".doc-search-hit").length > 0, null, {
    timeout: 60_000,
    polling: 32,
  });
  out.searchFirstHitMs = Math.round((await page.evaluate(() => performance.now())) - mark);
  out.hits = await page.evaluate(() => document.querySelectorAll(".doc-search-hit").length);
  out.problems = problems;
  return out;
}

async function scenarioLongChat(browser, ctx) {
  // 100 turns of history, persisted the way the app persists chats.
  const history = [];
  for (let i = 1; i <= 100; i++) {
    history.push({ id: `u${i}`, role: "user", parts: [{ type: "text", text: `Question ${i}: what does section ${i} say?` }] });
    history.push({
      id: `a${i}`,
      role: "assistant",
      parts: [
        {
          type: "text",
          text: `Section ${i} states the pattern in its own words 〔p${i} "working notes"〕. The prose is filler.`,
        },
      ],
    });
  }
  const { page, problems } = await newPage(browser, {
    ...ctx,
    models: ctx.models,
    files: { "pagewise-v3-chats.json": { [ctx.doc.path ?? "/perf/longchat.pdf"]: history } },
  });
  const out = {};
  const mark = await page.evaluate(() => performance.now());
  await page.getByRole("button", { name: /open document/i }).first().click();
  // What the reader sees first (46.0): the newest turns, drawn before the rest.
  await page.waitForFunction(() => document.querySelectorAll(".message").length >= 10, null, {
    timeout: 120_000,
    polling: 16,
  });
  out.firstTurnsMs = Math.round((await page.evaluate(() => performance.now())) - mark);
  await page.waitForFunction(() => document.querySelectorAll(".message").length >= 200, null, {
    timeout: 120_000,
    polling: 32,
  });
  out.renderMs = Math.round((await page.evaluate(() => performance.now())) - mark);
  await page.waitForTimeout(1500);
  out.nodes = (await state(page)).nodes;
  out.heapMb = (await state(page)).heapMb;

  const from = await page.evaluate(() => window.__perf.frames.length);
  await page.evaluate(async () => {
    const list = document.querySelector(".messages");
    await new Promise((resolve) => {
      let i = 0;
      const step = () => {
        list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight - i * 200);
        i += 1;
        if (i >= 40) {
          resolve();
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  });
  out.scroll = await frameStats(page, from);

  const beforeMessages = await page.evaluate(() => document.querySelectorAll(".message").length);
  const composer = page.getByRole("textbox", { name: /ask about this document/i });
  await composer.click();
  await composer.fill("And the last section?");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    (n) => {
      const msgs = document.querySelectorAll(".message");
      if (msgs.length < n + 2) return false;
      const last = msgs[msgs.length - 1];
      return (last?.querySelector(".markdown")?.textContent ?? "").trim().length > 0 || !!last?.querySelector(".tool-fold, .tool-chip");
    },
    beforeMessages,
    { timeout: 60_000, polling: 16 },
  );
  out.problems = problems;
  return out;
}

/**
 * A page turned and a question typed beside a conversation whose answers quote
 * the document (54.0). Until then every answer's citations were checked again
 * at each page and each letter, half a second a letter after eight answers;
 * `longchat`'s one short citation an answer was too little to show it.
 */
async function scenarioCitedChat(browser, ctx) {
  const history = Array.from({ length: 12 }, (_, turn) => [
    { id: `u${turn}`, role: "user", parts: [{ type: "text", text: `What do sections ${turn + 1} to ${turn + 8} say?` }] },
    {
      id: `a${turn}`,
      role: "assistant",
      parts: [
        {
          type: "text",
          text: Array.from({ length: 8 }, (_, k) => {
            const page = turn * 8 + k + 1;
            const quote = pageProse(page).split("\n\n")[1 + (k % 6)].split(" ").slice(4, 18).join(" ");
            return `Section ${page} gives ${k + 2} rules for the records it describes 〔p${page} "${quote}"〕.`;
          }).join("\n\n"),
        },
      ],
    },
  ]).flat();
  const { page, problems } = await newPage(browser, {
    ...ctx,
    runsByPage: pageLines(ctx.doc.page_count),
    files: { "pagewise-v3-chats.json": { [ctx.doc.path ?? "/perf/citedchat.pdf"]: history } },
  });
  await page.evaluate(() => (window.__perf.long.length = 0));
  await page.getByRole("button", { name: /open document/i }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".message").length >= 24, null, { timeout: 60_000, polling: 32 });
  await page.waitForTimeout(2500);
  const openBlockedMs = await page.evaluate(() => Math.round(window.__perf.long.reduce((sum, ms) => sum + Math.max(0, ms - 50), 0)));
  const blocked = async (act) => {
    await page.evaluate(() => (window.__perf.long.length = 0));
    await act();
    await page.waitForTimeout(1500);
    return page.evaluate(() => Math.round(window.__perf.long.reduce((sum, ms) => sum + Math.max(0, ms - 50), 0)));
  };
  const out = { citations: await page.evaluate(() => document.querySelectorAll(".message .cite").length), openBlockedMs };
  out.pageTurnBlockedMs = await blocked(() => page.getByRole("button", { name: /next page/i }).first().click());
  await page.getByRole("textbox", { name: /ask about this document/i }).click();
  out.typingBlockedMs = await blocked(() => page.keyboard.type("And the last", { delay: 60 }));
  out.problems = problems;
  return out;
}

/** The Record opened on `count` findings, one a page, a few seconds after the document (60.0), and read to its end: it draws what is near the reader (61.0). */
async function scenarioRecord(browser, ctx, count) {
  const { path, page_count: pages } = ctx.doc;
  const findings = Array.from({ length: count }, (_, i) => {
    const page = (i % pages) + 1;
    return {
      id: `f${i}`,
      pages: [page],
      claim: `Section ${page} states the working notes and the measured result ${i} with its own qualification`,
      evidence: pageProse(page).split("\n\n")[2].split(" ").slice(3, 20).join(" "),
      createdAt: 1.7e12 + i,
      stamp: "harness-stamp",
      verdict: ["ok", "risk", "missing", "info"][i % 4],
      group: `Group ${i % 8}`,
    };
  });
  const { page, problems } = await newPage(browser, {
    ...ctx,
    runsByPage: pageLines(pages),
    files: { "findings.json": { findings: { version: 2, docs: [{ path, identity: "", findings, savedAt: 1.7e12 }] } } },
  });
  await openDocument(page);
  await page.waitForTimeout(2000);
  const tab = page.getByRole("tab", { name: /record/i }).first();
  if (!(await tab.isVisible())) await page.keyboard.press("Control+\\");
  await tab.waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => (window.__perf.long.length = 0));
  await tab.click();
  await page.waitForFunction(
    (n) => {
      const entries = document.querySelectorAll(".record-entry");
      entries[entries.length - 1]?.scrollIntoView({ block: "start" });
      return entries.length >= n;
    },
    count,
    { timeout: 30_000, polling: 32 },
  );
  await page.waitForTimeout(1000);
  const out = { longestTaskMs: await page.evaluate(() => Math.max(0, ...window.__perf.long)), problems };
  await page.close();
  return out;
}

/** `count` documents opened one after the other, and the heap after each is counted from the 8th: by then every cache is as full as it gets (60.0). */
async function scenarioSwitching(browser, ctx, count = 20) {
  const { page, problems } = await newPage(browser, {
    ...ctx,
    // Each path is a document of its own, and its text a copy of its own, as it is over the real IPC.
    // What the mocked shell would itself hold on to is let go of: a finished channel, a listener taken off.
    init: () => {
      const shell = window.__TAURI_INTERNALS__;
      const { invoke } = shell;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event, id) => shell.unregisterCallback(id) };
      shell.invoke = async (cmd, args) => {
        if (cmd === "plugin:event|listen") return args.handler;
        const reply = await invoke(cmd, args);
        if (cmd === "open_document_cmd") return structuredClone(reply);
        if (cmd === "preflight_document_cmd") return { ...reply, identity: args.path };
        if (cmd === "file_identity_cmd") return args.path;
        if (cmd === "read_file_bytes" && args.onChunk) {
          shell.unregisterCallback(args.onChunk.id);
          args.onChunk.onmessage = () => {};
        }
        return reply;
      };
    },
  });
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => {
    for (let i = 0; i < 2; i += 1) {
      await cdp.send("HeapProfiler.collectGarbage");
      await page.waitForTimeout(100);
    }
    return (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
  };
  await openDocument(page);
  const heaps = {};
  for (let n = 2; n <= count; n += 1) {
    await page.evaluate((path) => {
      window.__HARNESS_OPEN_PATH__ = path;
      window.__left = new WeakRef(document.querySelector(".pdf-page-slot canvas"));
    }, `/perf/document-${n}.pdf`);
    await page.keyboard.press("Control+o");
    await page.waitForFunction(
      () => {
        const c = document.querySelector(".pdf-page-slot canvas");
        return c !== window.__left.deref() && window.__painted(c) && !!document.querySelector(".pdf-text-layer-active");
      },
      null,
      { timeout: 60_000, polling: 16 },
    );
    await page.waitForTimeout(250);
    if (n === 8 || n === count) heaps[n] = Math.round((await heap()) * 10) / 10;
  }
  const out = { heaps, heapGrowthMb: Math.round((heaps[count] - heaps[8]) * 10) / 10, problems };
  await page.close();
  return out;
}

async function scenarioOutline(browser, ctx) {
  const { page, problems } = await newPage(browser, ctx);
  const out = {};
  await openDocument(page);
  await page.waitForTimeout(1500);
  await page.locator(".header-sidebar-toggle").first().click();
  await page.waitForTimeout(600);
  const mark = await page.evaluate(() => {
    window.__perf.long.length = 0;
    return performance.now();
  });
  await page.getByRole("tab", { name: /outline/i }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".outline-item").length > 0, null, {
    timeout: 30_000,
    polling: 16,
  });
  out.firstRowMs = Math.round((await page.evaluate(() => performance.now())) - mark);
  await page.waitForTimeout(1000);
  out.rows = await page.evaluate(() => document.querySelectorAll(".outline-item").length);
  out.entries = ctx.doc.outline.length;
  out.longTasks = await page.evaluate(() => window.__perf.long.slice());
  out.problems = problems;
  return out;
}

/**
 * BM25 over 500 pages of the reader's prose, in Node through Vite's SSR
 * loader — the module as the app compiles it. The first call builds the index;
 * every newly indexed page makes the next search do that again.
 */
async function measureBm25() {
  const { createServer: createVite } = await import("vite");
  const vite = await createVite({ root: ROOT, logLevel: "error", server: { middlewareMode: true }, appType: "custom" });
  try {
    const { rankPages } = await vite.ssrLoadModule("/src/lib/ranked-search.ts");
    const { searchForAgent } = await vite.ssrLoadModule("/src/document/search.ts");
    const pages = Array.from({ length: 500 }, (_, i) => ({ page: i + 1, text: pageProse(i + 1) }));
    const time = (fn) => {
      const t0 = performance.now();
      fn();
      return Math.round((performance.now() - t0) * 10) / 10;
    };
    const builds = [];
    for (let i = 0; i < 3; i++) builds.push(time(() => rankPages([...pages], "measurements records")));
    const cached = pages.slice();
    rankPages(cached, "measurements records");
    // The assistant's search on a 1,000-page book for a word on every page (38.0): every exact hit is
    // read and the pages ordered, which builds the ranking index once.
    const book = Array.from({ length: 1000 }, (_, i) => ({ page: i + 1, text: pageProse(i + 1) }));
    const exactFirstMs = time(() => searchForAgent(book, "records", 13));
    return {
      pages: pages.length,
      buildMs: Math.min(...builds),
      cachedMs: time(() => rankPages(cached, "measurements records")),
      exactBookFirstMs: exactFirstMs,
      exactBookCachedMs: time(() => searchForAgent(book, "records", 13)),
    };
  } finally {
    await vite.close();
  }
}

async function scenarioLargeFile(browser, ctx) {
  const { page, problems } = await newPage(browser, ctx);
  const out = {};
  await page.evaluate(() => {
    window.__perf.long.length = 0;
  });
  Object.assign(out, await openDocument(page));
  await page.waitForTimeout(2500);
  out.longTasks = await page.evaluate(() => window.__perf.long.slice());
  out.heapMb = (await state(page)).heapMb;
  out.problems = problems;
  return out;
}

// ---------------------------------------------------------------- fixtures on disk
/**
 * A scan-shaped PDF of about `targetBytes` (46.0): one full-page JPEG per page,
 * repeated until the file is that large, written object by object so the probe
 * never holds it in memory. Not linearized, like almost every real PDF: its
 * cross-reference table is at the end. Returns the page count.
 */
function writeImagePdf(path, jpeg, width, height, targetBytes) {
  const pages = Math.max(1, Math.ceil(targetBytes / jpeg.byteLength));
  const fd = openSync(path, "w");
  let offset = 0;
  const offsets = [];
  const put = (data) => {
    const buf = typeof data === "string" ? Buffer.from(data, "latin1") : data;
    writeSync(fd, buf);
    offset += buf.byteLength;
  };
  const obj = (n, body) => {
    offsets[n] = offset;
    put(`${n} 0 obj\n`);
    for (const part of body) put(part);
    put("\nendobj\n");
  };
  put("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
  // 1 catalog, 2 pages; then per page: page, contents, image.
  const pageObj = (i) => 3 + i * 3;
  obj(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  obj(2, [`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${pageObj(i)} 0 R`).join(" ")}] >>`]);
  const draw = "q 612 0 0 792 0 0 cm /Im0 Do Q";
  for (let i = 0; i < pages; i += 1) {
    const p = pageObj(i);
    obj(p, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`]);
    obj(p + 1, [`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`]);
    obj(p + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.byteLength} >>\nstream\n`,
      jpeg,
      "\nendstream",
    ]);
  }
  const count = 3 + pages * 3;
  const xref = offset;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n += 1) put(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  closeSync(fd);
  return pages;
}

export async function buildFixtures(browser) {
  mkdirSync(WORK, { recursive: true });
  const textPath = join(WORK, "reader-120.pdf");
  const searchPath = join(WORK, "search-500.pdf");
  const scanPath = join(WORK, "scan-30.pdf");
  const page = await browser.newPage();
  const MARGIN = { top: "68px", bottom: "68px", left: "72px", right: "72px" };
  const STYLE = "font-family: Georgia, serif; font-size: 10.5pt; line-height: 1.45; color: #111;";
  const print = async (path, body) => {
    await page.setContent(`<!doctype html><html><head><style>body{${STYLE}}</style></head><body>${body}</body></html>`, {
      waitUntil: "load",
    });
    await page.pdf({ path, format: "Letter", margin: MARGIN, printBackground: false });
  };
  await print(textPath, Array.from({ length: 120 }, (_, i) => pageHtml(i + 1)).join(""));
  await print(searchPath, Array.from({ length: 500 }, (_, i) => pageHtml(i + 1)).join(""));

  // A scan-shaped file: one full-page JPEG per page, drawn by the same browser
  // that prints it, so the probe has no image dependencies of its own.
  await page.setContent("<!doctype html><html><body><canvas id='c' width='1700' height='2200'></canvas></body></html>");
  const jpeg = await page.evaluate(() => {
    const c = document.getElementById("c");
    const g = c.getContext("2d");
    g.fillStyle = "#fdfcf8";
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#333";
    g.font = "28px serif";
    for (let y = 120; y < 2000; y += 44) {
      g.fillText("the quick brown fox jumps over a lazy dog 0123456789", 120, y);
    }
    // Noise, so the JPEG cannot compress the page away: a scan-shaped file has
    // to be tens of megabytes for the byte and bitmap caches to mean anything.
    const img = g.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = Math.floor(Math.random() * 48);
      img.data[i] -= n;
      img.data[i + 1] -= n;
      img.data[i + 2] -= n;
    }
    g.putImageData(img, 0, 0);
    return c.toDataURL("image/jpeg", 0.9);
  });
  await print(scanPath, Array.from({ length: 30 }, () => `<section style="page-break-after: always"><img src="${jpeg}" style="width:100%"></section>`).join(""));
  await page.close();
  const bigPath = join(WORK, "big-200mb.pdf");
  const bigPages = writeImagePdf(bigPath, Buffer.from(jpeg.split(",")[1], "base64"), 1700, 2200, 200 * 1024 * 1024);

  const sizes = {
    reader: readFileSync(textPath).byteLength,
    search: readFileSync(searchPath).byteLength,
    scan: readFileSync(scanPath).byteLength,
    big: statSync(bigPath).size,
  };
  return { textPath, searchPath, scanPath, bigPath, bigPages, sizes };
}

// ---------------------------------------------------------------- run
async function main() {
  if (!existsSync(join(DIST, "index.html"))) {
    console.error("dist/index.html is missing — run `npm run build` first.");
    process.exit(2);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  const appServer = await serveDist(0);
  const appPort = appServer.address().port;
  const answer = (
    "The page is a set of working notes rather than an argument, so the answer is what the record shows: " +
    "each section restates the same measurement pattern in different words, and the prose is generated filler. "
  ).repeat(12);
  const { server: modelServer, log: modelLog } = await serveModel(0, answer);
  const modelPort = modelServer.address().port;

  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ["--enable-precise-memory-info", "--disable-dev-shm-usage"],
  });

  const fixtures = await buildFixtures(browser);
  results.fixtures = fixtures.sizes;

  const textModels = perfModels(modelPort);

  const readerDoc = {
    ...textDoc(120, "Reader 120"),
    path: fixtures.textPath,
    // One link a page, so every mounted page has an overlay that asks for its
    // geometry (22.0): without one the layers ask for nothing, and the count
    // would say nothing.
    links: Array.from({ length: 120 }, (_, i) => ({
      page: i + 1,
      url: `https://example.org/section-${i + 1}`,
      context: `Section ${i + 1}`,
      rect: { x: 72, y: 700, width: 200, height: 14 },
    })),
  };
  const searchDoc = { ...textDoc(500, "Search 500"), path: fixtures.searchPath };
  const scan = { ...scanDoc(30, "Scan 30"), path: fixtures.scanPath };

  // Each scenario has the machine to itself (51.0). The pages of earlier ones stayed open, at work
  // behind the one being timed: on two busy cores a single one took the 200 MB scan's first page
  // from 1.1 s to 1.6, in 50.0.0 and 51.0.0 alike, and it failed on a slow runner.
  const alone = () => Promise.all(browser.contexts().map((c) => c.close()));

  try {
    await alone();
    results.stages.reader = await scenarioReader(browser, {
      pdf: readFileSync(fixtures.textPath),
      doc: readerDoc,
      appPort,
      modelPort,
      models: textModels,
    });
    await alone();
    results.stages.search = await scenarioSearch(browser, {
      pdf: readFileSync(fixtures.searchPath),
      doc: searchDoc,
      appPort,
      modelPort,
      models: textModels,
    });
    const callsBeforeLongChat = modelLog.length;
    await alone();
    results.stages.longchat = await scenarioLongChat(browser, {
      pdf: readFileSync(fixtures.textPath),
      doc: readerDoc,
      appPort,
      modelPort,
      models: textModels,
    });
    // The first request the question after 100 turns sends: its body is the
    // history the app chose to resend, which is what this budget is about.
    results.stages.longchat.requestBytes = modelLog[callsBeforeLongChat]?.bytes ?? null;
    await alone();
    results.stages.citedchat = await scenarioCitedChat(browser, {
      pdf: readFileSync(fixtures.textPath),
      doc: readerDoc,
      appPort,
      modelPort,
      models: textModels,
    });
    for (const count of [60, 500]) {
      await alone();
      results.stages[`record${count}`] = await scenarioRecord(
        browser,
        { pdf: readFileSync(fixtures.searchPath), doc: searchDoc, appPort, modelPort, models: textModels },
        count,
      );
    }
    await alone();
    results.stages.switching = await scenarioSwitching(browser, {
      pdf: readFileSync(fixtures.textPath),
      doc: readerDoc,
      appPort,
      modelPort,
      models: textModels,
    });
    await alone();
    results.stages.outline = await scenarioOutline(browser, {
      pdf: readFileSync(fixtures.textPath),
      doc: {
        ...readerDoc,
        // The Rust cap on a synthesized outline, pointing round the 120 pages.
        outline: Array.from({ length: 1000 }, (_, i) => ({ title: `Heading ${i + 1}`, page: (i % 120) + 1, level: 1 + (i % 3) })),
      },
      appPort,
      modelPort,
      models: textModels,
    });
    results.stages.bm25 = await measureBm25();
    servedFixtures.set("/__fixture/big.pdf", fixtures.bigPath);
    // Held in memory before the clock starts, as the shell holds the open PDF.
    fixtureBytes.set(fixtures.bigPath, readFileSync(fixtures.bigPath));
    await alone();
    results.stages.bigfile = await scenarioLargeFile(browser, {
      pdfUrl: `http://127.0.0.1:${appPort}/__fixture/big.pdf`,
      pdfLength: fixtures.sizes.big,
      doc: { ...scanDoc(fixtures.bigPages, "Big 200MB"), path: fixtures.bigPath },
      appPort,
      modelPort,
      models: textModels,
    });
    await alone();
    results.stages.bigScroll = await scenarioBigScroll(browser, {
      pdfUrl: `http://127.0.0.1:${appPort}/__fixture/big.pdf`,
      pdfLength: fixtures.sizes.big,
      doc: { ...scanDoc(fixtures.bigPages, "Big 200MB"), path: fixtures.bigPath },
      appPort,
      modelPort,
      models: textModels,
    });
    const readerCtx = { pdf: readFileSync(fixtures.textPath), doc: readerDoc, appPort, modelPort, models: textModels };
    await alone();
    results.stages.dpr2 = await scenarioDpr2(browser, readerCtx);
    results.stages.zoom400 = {
      dpr2: await alone().then(() => scenarioZoom400(browser, readerCtx, 2)),
      dpr1: await alone().then(() => scenarioZoom400(browser, readerCtx, 1)),
    };
    await alone();
    results.stages.largefile = await scenarioLargeFile(browser, {
      pdf: readFileSync(fixtures.scanPath),
      doc: scan,
      appPort,
      modelPort,
      models: textModels,
    });
  } finally {
    results.modelCalls = modelLog.length;
    writeFileSync(join(OUT_DIR, "report.json"), JSON.stringify(results, null, 2));
    await browser.close();
    appServer.close();
    modelServer.close();
  }

  // ------------------------------------------------------------ verdicts
  const checks = [];
  const check = (name, value, budget, unit = "ms", max = true) => {
    const ok = value === null || value === undefined ? false : max ? value <= budget : value >= budget;
    checks.push({ name, value, budget, unit, ok });
  };
  const reader = results.stages.reader ?? {};
  const answerStage = reader.answer ?? {};
  const search = results.stages.search ?? {};
  const longchat = results.stages.longchat ?? {};
  const large = results.stages.largefile ?? {};
  const outline = results.stages.outline ?? {};
  const bm25 = results.stages.bm25 ?? {};

  check("boot.appReadyMs", reader.boot?.appReadyMs, BUDGETS.bootAppReadyMs);
  check("open.firstRasterMs", reader.firstRasterMs, BUDGETS.openFirstRasterMs);
  check("open.firstTextLayerMs", reader.firstTextLayerMs, BUDGETS.openFirstTextLayerMs);
  check("scrollReading.p95", reader.scrollReading?.p95, BUDGETS.scrollP95Ms);
  check("scrollReading.over50", reader.scrollReading?.over50, BUDGETS.scrollFramesOver50, "frames");
  check("scrollReading.longTasks", reader.scrollReading?.longTasks, BUDGETS.scrollLongTasks, "tasks");
  check("scrollFling.p95", reader.scrollFling?.p95, BUDGETS.flingP95Ms);
  check("scrollFling.over50", reader.scrollFling?.over50, BUDGETS.flingFramesOver50, "frames");
  check("flingSettleMs", reader.flingSettleMs, BUDGETS.settleMs);
  check("jumpToEnd.longTasks", reader.jumpToEnd?.longTasks, BUDGETS.jumpLongTasks, "tasks");
  check("thumbnails.firstMs", reader.thumbFirstMs, BUDGETS.thumbFirstMs);
  check("thumbnails.items", reader.thumbItems, BUDGETS.thumbItemsMax, "items");
  check("search.firstHitMs", search.searchFirstHitMs, BUDGETS.searchFirstHitMs);
  check("answer.firstTextMs", answerStage.firstTextMs, BUDGETS.answerFirstTextMs);
  check("answer.p95", answerStage.p95, BUDGETS.answerP95Ms);
  check("answer.over50", answerStage.over50, BUDGETS.answerFramesOver50, "frames");
  check("answer.longTasks", answerStage.longTasks, BUDGETS.answerLongTasks, "tasks");
  check("answer.heapMb", answerStage.heapMb, BUDGETS.heapAfterAnswerMb, "MB");
  check("longchat.renderMs", longchat.renderMs, BUDGETS.longchatRenderMs);
  check("longchat.firstTurnsMs", longchat.firstTurnsMs, BUDGETS.longchatFirstTurnsMs);
  check("longchat.scroll.p95", longchat.scroll?.p95, BUDGETS.longchatScrollP95Ms);
  // Written into the budgets since the long-chat scenario was added and never
  // compared until 21.0: the probe recorded each body's length and nothing
  // read it against 40,000.
  const citedchat = results.stages.citedchat ?? {};
  check("citedchat.citations", 96 - (citedchat.citations ?? 0), 0, "short of 96");
  check("citedchat.openBlocked", citedchat.openBlockedMs, BUDGETS.citedchatOpenBlockedMs);
  check("citedchat.pageTurnBlocked", citedchat.pageTurnBlockedMs, BUDGETS.citedchatBlockedMs);
  check("citedchat.typingBlocked", citedchat.typingBlockedMs, BUDGETS.citedchatBlockedMs);
  check("longchat.requestBytes", longchat.requestBytes, BUDGETS.longchatRequestBytesMax, "B");
  check("largefile.firstRasterMs", large.firstRasterMs, BUDGETS.largeFileFirstRasterMs);
  check("largefile.firstTextLayerMs", large.firstTextLayerMs, BUDGETS.largeFileFirstTextLayerMs);
  const big = results.stages.bigfile ?? {};
  check("bigfile.firstRasterMs", big.firstRasterMs, BUDGETS.bigFileFirstRasterMs);
  check("bigfile.heapMb", big.heapMb, BUDGETS.bigFileHeapMb, "MB");
  check("bigfile.blockedMs", big.longTasks?.reduce((lost, ms) => lost + Math.max(0, ms - 50), 0), BUDGETS.bigFileBlockedMs);
  check("idle.cpuMsPerS", reader.idleCpuMsPerS, BUDGETS.idleCpuMsPerS, "ms/s");
  check("open.geometryPerPage", reader.geometryPerPage, BUDGETS.geometryPerPageMax, "calls");
  check("fling.rastersPerSlot", reader.flingRastersPerSlot, BUDGETS.flingRastersPerSlotMax, "x");
  check("outline.firstRowMs", outline.firstRowMs, BUDGETS.outlineFirstRowMs);
  check("outline.longTasks", outline.longTasks?.length, BUDGETS.outlineLongTasks, "tasks");
  check("bm25.buildMs", bm25.buildMs, BUDGETS.bm25BuildMs);
  check("bm25.exactBookFirstMs", bm25.exactBookFirstMs, BUDGETS.exactBookFirstMs);

  const dpr2 = results.stages.dpr2 ?? {};
  const zoom = results.stages.zoom400 ?? {};
  const bigScroll = results.stages.bigScroll ?? {};
  check("dpr2.firstRasterMs", dpr2.firstRasterMs, BUDGETS.dpr2FirstRasterMs);
  check("dpr2.scroll.p95", dpr2.scroll?.p95, BUDGETS.dpr2ScrollP95Ms);
  check("dpr2.maxCanvasPx", dpr2.maxCanvasPx, BUDGETS.maxCanvasPixels, "px");
  check("zoom400.dpr2.maxCanvasPx", zoom.dpr2?.maxCanvasPx, BUDGETS.maxCanvasPixels, "px");
  // Capped, the page is still laid out at 400%: 612 pt × 4.
  check("zoom400.dpr2.cssWidth", zoom.dpr2?.firstCssWidth, 612 * 4, "px", false);
  check("zoom400.dpr1.maxCanvasPx", zoom.dpr1?.maxCanvasPxAfterScroll, BUDGETS.maxCanvasPixels, "px");
  check("zoom400.dpr1.returnHits", zoom.dpr1?.returnCacheHits, BUDGETS.zoom400ReturnCacheHitsMin, "hits", false);
  check("record60.longestTaskMs", results.stages.record60?.longestTaskMs, BUDGETS.record60LongestTaskMs);
  check("record500.longestTaskMs", results.stages.record500?.longestTaskMs, BUDGETS.record500LongestTaskMs);
  check("switching.heapGrowth", results.stages.switching?.heapGrowthMb, BUDGETS.switchingHeapGrowthMb, "MB");
  check("bigScroll.livePages", bigScroll.livePages, BUDGETS.bigScrollLivePagesMax, "pages");

  const pad = (s, n) => String(s).padEnd(n);
  console.log(`\nfixtures: ${JSON.stringify(results.fixtures)} (bytes)\n`);
  console.log(`${pad("check", 28)} ${pad("value", 10)} ${pad("budget", 10)} ok`);
  for (const c of checks) {
    console.log(`${pad(c.name, 28)} ${pad(c.value ?? "-", 10)} ${pad(c.budget, 10)} ${c.ok ? "yes" : "NO"}`);
  }
  const problems = [...Object.values(results.stages), ...Object.values(results.stages.zoom400 ?? {})].flatMap((s) => s.problems ?? []);
  if (problems.length > 0) {
    console.log(`\n${new Set(problems).size} distinct console/page error(s):`);
    for (const p of new Set(problems)) console.log(`  ${p}`);
  }
  console.log(`\nreport: ${join(OUT_DIR, "report.json")}`);

  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0 || problems.length > 0) {
    if (failed.length > 0) console.error(`\n${failed.length} budget(s) exceeded.`);
    if (problems.length > 0) console.error(`\n${new Set(problems).size} runtime console/page error(s) occurred.`);
    process.exit(1);
  }
  console.log("\nall budgets hold.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) await main();
