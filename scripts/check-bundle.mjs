#!/usr/bin/env node
/**
 * Nothing the reader should never see reaches the shipped bundle.
 *
 * A setting nobody checks is a promise nobody keeps. This asserts the OUTCOME
 * rather than trusting any knob, so a change of minifier fails here instead of
 * shipping a console call to a reader's devtools.
 *
 * It has now done that twice, and the second time corrected this comment.
 *
 * This paragraph used to say `esbuild: { drop: [...] }` had always been inert
 * because it keyed off `process.env.NODE_ENV === "production"`, which is not
 * set while the config is evaluated, so the array was empty — and it cited the
 * dev-server warning `{ drop: [] }` as proof. That was wrong. `vite build`
 * DOES set NODE_ENV: the same warning under `vite build` reads `{ drop: [
 * 'console', 'debugger' ] }`, and esbuild's minifier honoured it. The empty
 * array appears in DEV, which is what that warning was printed by.
 *
 * The claim was believed until Vite 8.2.2 made `minify: "esbuild"` unloadable
 * and five console.error calls landed in the vendor chunk — at which point
 * "the stripping happens by the minifier's own default" was measurably false
 * too. Stripping is now stated explicitly to oxc, the minifier that actually
 * runs (`rollupOptions.output.minify.compress.dropConsole`).
 *
 * Both readings were reasonable and both were wrong, which is the argument for
 * this file: check the bundle, not the config.
 *
 * Runs as `postbuild`, so `npm run build` covers it and so does CI.
 *
 * Usage: node scripts/check-bundle.mjs
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not `.pathname` — see scripts/css-hygiene.test.mjs for the two
// Windows release builds that idiom cost.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ASSETS = join(ROOT, "dist/assets");

/**
 * The pdf.js workers are vendored, not built from this repo's source.
 *
 * The document worker and the page-renderer worker (pdf.js 6) are emitted
 * whole as `?url` assets and never pass through the bundler's transforms, so
 * their contents are upstream's business. Holding it to this rule
 * would mean either patching someone else's minified worker or turning the
 * check off, and both are worse than naming the exception.
 */
const VENDORED = /^pdf\.(?:worker|renderer)/;

if (!existsSync(ASSETS)) {
  console.error("No dist/assets — run `npm run build` first.");
  process.exit(1);
}

const offenders = [];
const coldBootLeaks = [];
/**
 * The cold-boot entries are what `index.html` itself loads: its module script
 * and its `modulepreload` links. Until 47.0 they were matched by name,
 * `^(?:index|vendor)-`, which also took any chunk whose first module happened
 * to be called `index…` — `index-queue-*` (the background reader) and
 * `index-browser-*` (an AI SDK dependency) — for an entry, and counted the
 * document code a window loads only once a file is open as cold boot.
 */
const ENTRY_HTML = join(ROOT, "dist/index.html");
const coldEntries = new Set(
  existsSync(ENTRY_HTML)
    ? [...readFileSync(ENTRY_HTML, "utf8").matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\/?assets\/([^"]+\.m?js)"/g)].map(
        (m) => m[1],
      )
    : [],
);
const DEFERRED_CHUNKS = /^\.\/(?:ai-sdk|ai-openai|zod|markdown|pdfjs)-/;
let scanned = 0;

// Minified output writes `import{a as b}from"./x.js"` with no whitespace around
// `from`; until 44.x this pattern required it, so the closure below stopped at
// the entry chunks and the leak check never saw what they import (44.0 shipped
// the AI SDK, its OpenAI package, zod and pdf.js on the cold-boot path).
// `export{…}from"./x"` re-exports load the target too.
const STATIC_IMPORT_RE = /\b(?:import|export)\s*(?:[^"'`;]*?\bfrom\s*)?["'](\.\/[^"']+)["']/g;
const assetCodes = new Map();

for (const file of readdirSync(ASSETS)) {
  if (!file.endsWith(".js") && !file.endsWith(".mjs")) continue;
  if (VENDORED.test(file)) continue;
  scanned += 1;
  const code = readFileSync(join(ASSETS, file), "utf8");
  assetCodes.set(file, code);
  // `console` is a global, so minification cannot rename it away; a match here
  // is a real call that survived.
  const hits = code.match(/console\.[a-zA-Z]+/g);
  if (hits) {
    const counts = new Map();
    for (const h of hits) counts.set(h, (counts.get(h) ?? 0) + 1);
    offenders.push(
      `  ${file}  ${[...counts].map(([k, n]) => `${k} ×${n}`).join(", ")}`,
    );
  }
}

const staticDeps = new Map();
for (const [file, code] of assetCodes) {
  const deps = [];
  for (const m of code.matchAll(STATIC_IMPORT_RE)) {
    deps.push(m[1]);
  }
  staticDeps.set(file, deps);
}

if (coldEntries.size === 0) {
  console.error("dist/index.html names no entry script — the cold-boot closure cannot be measured.");
  process.exit(1);
}

const coldClosure = new Set();
for (const file of assetCodes.keys()) {
  if (!coldEntries.has(file)) continue;
  coldClosure.add(file);
  const seen = new Set([file]);
  const queue = [{ chunk: file, chain: [file] }];
  while (queue.length > 0) {
    const { chunk, chain } = queue.shift();
    for (const dep of staticDeps.get(chunk) ?? []) {
      const target = dep.slice(2);
      if (DEFERRED_CHUNKS.test(dep)) {
        coldBootLeaks.push(`  ${chain.join(" -> ")} statically imports deferred chunk ${dep}`);
        continue;
      }
      if (!seen.has(target) && staticDeps.has(target)) {
        seen.add(target);
        coldClosure.add(target);
        queue.push({ chunk: target, chain: [...chain, target] });
      }
    }
  }
}

// Cold-boot JS closure ceiling: `index-*`, `vendor-*`, and every chunk they
// statically reach. The old "~516 KiB" figure (41.0) was taken while the import
// regex missed minified `}from"./x"` imports, so it counted little beyond index
// and vendor. Re-measured with the fixed regex and no deferred-chunk leaks
// (44.0.1): 628.1 KiB; the ceiling leaves ~2% headroom so real growth still trips it.
// 47.0 stage 1: +6.3 KiB for `citation-fixes.ts` — every view of an answer outside
// the chat (margin card, search, copy, page citations) shows it as the chat does,
// without its raw fix lines.
// 47.0 stage 3: 640.7 → 444.2 KiB. The document code (loader, PDF engine, record,
// marks, OCR, background reading, the conversation store) is one runtime chunk
// fetched on the first open or when the app is idle (src/session/runtime.ts),
// and the open document's columns are their own chunk (src/components/Workspace.tsx).
// The welcome screen loads neither. Ceiling re-set with the same ~2% headroom.
// 55.0: 456.3 → 398.3 KiB. The dialogs the app may ask with (and Radix's, which 1.10 made
// 8.5 KiB larger) load after the first screen (src/components/overlays/AppDialogs.tsx).
const COLD_BOOT_MAX_BYTES = 406 * 1024;
let coldBootBytes = 0;
for (const file of coldClosure) {
  coldBootBytes += Buffer.byteLength(assetCodes.get(file) ?? "", "utf8");
}

if (scanned === 0) {
  // An empty scan passing would be the worst outcome: silent success is how the
  // option this replaces went unnoticed for so long.
  console.error("Bundle check found no JavaScript to scan — that is a failure, not a pass.");
  process.exit(1);
}

if (coldBootLeaks.length > 0) {
  console.error(`Cold-boot entry chunks acquired static imports on deferred bundles:\n\n${coldBootLeaks.join("\n")}\n`);
  process.exit(1);
}

if (coldBootBytes > COLD_BOOT_MAX_BYTES) {
  console.error(
    `Cold-boot JS closure exceeded budget: ${(coldBootBytes / 1024).toFixed(1)} KiB > ${(COLD_BOOT_MAX_BYTES / 1024).toFixed(1)} KiB ` +
      `(${[...coldClosure].sort().join(", ")}).`,
  );
  process.exit(1);
}

if (offenders.length === 0) {
  console.log(
    `Bundle check passed — ${scanned} chunk(s), cold-boot ${(coldBootBytes / 1024).toFixed(1)} KiB / ${(COLD_BOOT_MAX_BYTES / 1024).toFixed(0)} KiB, no console calls or cold-boot leaks shipped.`,
  );
  process.exit(0);
}

console.error(`Console calls reached the shipped bundle:\n\n${offenders.join("\n")}\n`);
console.error(
  "The minifier is expected to strip these. If that changed deliberately, say so\n" +
    "here; if not, this is output going to a reader's devtools.",
);
process.exit(1);
