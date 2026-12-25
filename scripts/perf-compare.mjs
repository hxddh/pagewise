#!/usr/bin/env node
/**
 * Opening times of two or more builds, on one machine, in turn (48.0).
 *
 *   node scripts/perf-compare.mjs [--runs 7] [--gate 15] base=../old/dist head=dist
 *
 * `npm run perf` holds the app to fixed ceilings, which need 2–3× room for a
 * slower runner: 47.0 opened a document a quarter slower than 45.0 and every
 * ceiling held. Two builds measured alternately on the same machine need no
 * such room. Each run is a fresh page; the builds take turns, so a machine
 * that slows down slows both; the figure is the median. Times are taken in the
 * page on animation frames, from the click itself.
 *
 * With `--gate N` the last build named fails when any time is more than N%
 * above the first one's and more than `NOISE_MS` above it, and still is when its
 * document is timed again over `AGAIN` times the runs (51.0). `newest` is when the
 * newest message and the page's picture are both there (52.0): the message alone
 * comes before that first paint or after it, and its median jumped between the two.
 */
import { chromium } from "playwright";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CHROME, buildFixtures, newPage, perfModels, scanDoc, serveDist, serveModel, textDoc } from "./perf-probe.mjs";

/** Below this a difference is a frame or two, whatever the percentage. */
const NOISE_MS = 25;
const AGAIN = 3;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const runs = Number(option("runs", 7));
const gate = Number(option("gate", 0));
const out = option("out", "");
const only = option("only", "");
/** How long the welcome screen is up before the click: 0 is an open as fast as a hand can. */
const settle = Number(option("settle", 0));
const builds = args.map((a) => {
  const [name, dir] = a.split("=");
  if (!dir || !existsSync(resolve(dir, "index.html"))) throw new Error(`no build at ${a} — name=path/to/dist`);
  return { name, dist: resolve(dir) };
});

/** Notes when the welcome screen's button is on screen: the frame after the one it was put in. Asking from outside waits for whatever runs next. */
function markWelcome() {
  const watch = new MutationObserver(() => {
    if (![...document.querySelectorAll("button")].some((b) => /open document/i.test(b.textContent ?? ""))) return;
    watch.disconnect();
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => (window.__welcomeAt = performance.now());
      port2.postMessage(0);
    });
  });
  watch.observe(document, { childList: true, subtree: true });
}

/** Clicks Open and times, frame by frame, when each selector rule first holds. */
async function timeOpen(page, wantTurns) {
  await page.getByRole("button", { name: /open document/i }).first().waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => window.__welcomeAt > 0);
  const appReady = await page.evaluate(() => Math.round(window.__welcomeAt));
  if (settle) await page.waitForTimeout(settle);
  const times = await page.evaluate(
    (turns) =>
      new Promise((done, fail) => {
        // What `perf-probe` calls the first raster is the canvas getting its size, as a paint
        // starts. `picture` is when there is something on it: a downsampled copy that is not one colour.
        const small = Object.assign(document.createElement("canvas"), { width: 48, height: 48 }).getContext("2d", { willReadFrequently: true });
        const drawn = () => {
          const c = document.querySelector(".pdf-page-slot canvas");
          if (!c?.width) return false;
          small.drawImage(c, 0, 0, 48, 48);
          const px = small.getImageData(0, 0, 48, 48).data;
          let [lo, hi] = [255, 0];
          for (let i = 0; i < px.length; i += 4) [lo, hi] = [Math.min(lo, px[i]), Math.max(hi, px[i])];
          return hi - lo > 8 && hi > 128;
        };
        const rules = {
          raster: () => (document.querySelector(".pdf-page-slot canvas")?.width ?? 0) > 0,
          picture: drawn,
          // The first page's own: 47.1 lit page 2's over a blank canvas while page 1 was still being drawn.
          text: () => !!document.querySelector(".pdf-page-slot")?.querySelector(".pdf-text-layer-active"),
          ...(turns ? { newest: () => document.querySelectorAll(".message").length > 0 && drawn(), turns: () => document.querySelectorAll(".message").length >= turns } : {}),
        };
        const found = {};
        const button = [...document.querySelectorAll("button")].find((b) => /open document/i.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
        const from = performance.now();
        button.click();
        const tick = () => {
          const now = performance.now() - from;
          for (const [k, rule] of Object.entries(rules)) if (found[k] === undefined && rule()) found[k] = Math.round(now);
          if (Object.keys(found).length === Object.keys(rules).length) done(found);
          else if (now > 60_000) fail(new Error(`never seen: ${Object.keys(rules).filter((k) => found[k] === undefined)}`));
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    wantTurns,
  );
  return { appReady, ...times };
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

const browser = await chromium.launch({ executablePath: CHROME, args: ["--disable-dev-shm-usage"] });
const { server: modelServer } = await serveModel(0, "ok");
const models = perfModels(modelServer.address().port);
const fixtures = await buildFixtures(browser);
const reader = { pdf: readFileSync(fixtures.textPath), doc: { ...textDoc(120, "Reader 120"), path: fixtures.textPath }, models };
const scan = { pdf: readFileSync(fixtures.scanPath), doc: { ...scanDoc(30, "Scan 30"), path: fixtures.scanPath }, models };
const history = Array.from({ length: 100 }, (_, i) => i + 1).flatMap((i) => [
  { id: `u${i}`, role: "user", parts: [{ type: "text", text: `Question ${i}: what does section ${i} say?` }] },
  { id: `a${i}`, role: "assistant", parts: [{ type: "text", text: `Section ${i} states the pattern in its own words 〔p${i} "working notes"〕. The prose is filler.` }] },
]);
const scenarios = [
  { name: "open", ctx: reader, keys: ["appReady", "raster", "picture", "text"] },
  { name: "scan", ctx: scan, keys: ["raster", "picture", "text"] },
  { name: "chat100", ctx: { ...reader, files: { "pagewise-v3-chats.json": { [fixtures.textPath]: history } } }, turns: 200, keys: ["raster", "picture", "newest", "turns"] },
];

const wanted = scenarios.filter((s) => !only || only.split(",").includes(s.name));
for (const b of builds) b.server = await serveDist(0, b.dist);

/** Every build's times over `rounds` rounds, the builds taking turns. */
async function measure(list, rounds) {
  const samples = {};
  // One round thrown away: the first pages of a browser pay for its own start.
  for (let run = -1; run < rounds; run += 1) {
    for (const s of list) {
      for (const b of run % 2 ? [...builds].reverse() : builds) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        await context.addInitScript(markWelcome);
        const { page } = await newPage(context, { ...s.ctx, appPort: b.server.address().port });
        const t = await timeOpen(page, s.turns);
        await context.close();
        if (run >= 0) for (const k of s.keys) ((samples[`${s.name}.${k}`] ??= {})[b.name] ??= []).push(t[k]);
      }
    }
  }
  return samples;
}

const [first, last] = [builds[0].name, builds.at(-1).name];

/** Prints the medians; returns them, and the times over the gate. */
function report(samples, rounds) {
  const slower = [];
  const medians = {};
  console.log(`median of ${rounds}, ms\n${"".padEnd(18)}${builds.map((b) => b.name.padStart(9)).join("")}   ${last} against ${first}`);
  for (const [key, by] of Object.entries(samples)) {
    const m = Object.fromEntries(builds.map((b) => [b.name, median(by[b.name])]));
    medians[key] = m;
    const change = (m[last] / m[first] - 1) * 100;
    const bad = gate > 0 && change > gate && m[last] - m[first] > NOISE_MS;
    if (bad) slower.push(key);
    console.log(`${key.padEnd(18)}${builds.map((b) => String(m[b.name]).padStart(9)).join("")}   ${change >= 0 ? "+" : ""}${change.toFixed(0)}%${bad ? "  SLOWER" : ""}`);
  }
  return { medians, slower };
}

let slower;
try {
  const samples = await measure(wanted, runs);
  const once = report(samples, runs);
  if (out) writeFileSync(out, `${JSON.stringify({ runs, settle, medians: once.medians, samples }, null, 2)}\n`);
  slower = once.slower;
  if (slower.length > 0) {
    console.log(`\n${slower.join(", ")}: over the gate. Timed again:`);
    const again = wanted.filter((s) => slower.some((k) => k.startsWith(`${s.name}.`)));
    // The new times alone decide, on everything that document is timed for.
    slower = report(await measure(again, runs * AGAIN), runs * AGAIN).slower;
  }
} finally {
  await browser.close();
  modelServer.close();
  for (const b of builds) b.server.close();
}
if (slower.length > 0) {
  console.error(`\n${slower.join(", ")}: more than ${gate}% slower than ${first}.`);
  process.exit(1);
}
