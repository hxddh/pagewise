// PROBE (temporary, not for main): the same machine, the released apps and one with the scrolling turned off, in turn.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fixturePdf } from "./installed-app.mjs";
const id = process.argv[2];
const rounds = Number(process.argv[3]);
const apps = { v55: ["/Applications/A55/PageWise.app"], v56: ["/Applications/A56/PageWise.app"], on: ["/Applications/P57/PageWise.app", "on"], off: ["/Applications/P57/PageWise.app", "off"], late: ["/Applications/P57/PageWise.app", "late"] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pdfs = { small: resolve("fixture.pdf"), long: resolve("src-tauri/resources/sample.pdf") };
writeFileSync(pdfs.small, fixturePdf());
const home = homedir();
const wipe = () => { for (const d of ["Library/Application Support", "Library/WebKit", "Library/Caches"]) rmSync(join(home, d, id), { recursive: true, force: true }); };
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const all = {};
async function once(name, file, kind) {
  const [app, scroll] = apps[name];
  const binary = join(app, "Contents/MacOS/pagewise");
  const times = resolve("times.txt");
  rmSync(times, { force: true });
  if (kind === "first") { wipe(); spawnSync("sudo", ["purge"]); await sleep(1500); }
  const start = Date.now();
  execFileSync("open", ["-n", "-a", app, "--env", `PAGEWISE_TIMES=${times}`, "--env", `PAGEWISE_PROBE_SCROLL=${scroll ?? ""}`, pdfs[file]]);
  while (Date.now() < start + 30000 && !/^page /m.test(read(times))) await sleep(100);
  await sleep(2500);
  try { execFileSync("osascript", ["-e", `tell application "${app}" to quit`], { stdio: "ignore" }); } catch { /* held until saved */ }
  for (let i = 0; i < 40 && spawnSync("pgrep", ["-f", binary]).status === 0; i++) await sleep(250);
  spawnSync("pkill", ["-9", "-f", binary]);
  const at = {};
  for (const l of read(times).split("\n").filter(Boolean)) { const i = l.lastIndexOf(" "); at[l.slice(0, i)] ??= Number(l.slice(i + 1)) - start; }
  console.log([kind, file, name, ...Object.entries(at).map(([k, v]) => `${k}=${v}`)].join(" "));
  ((all[`${kind} ${file} ${name}`] ??= {}).page ??= []).push(at.page);
  (all[`${kind} ${file} ${name}`].shown ??= []).push(at["first-view"] ?? at.window);
  (all[`${kind} ${file} ${name}`].gap ??= []).push(at.page - at.window);
  await sleep(1500);
}
const names = Object.keys(apps);
for (let r = 0; r < rounds; r++) for (const file of ["small", "long"]) {
  const order = names.map((_, i) => names[(i + r) % names.length]);
  for (const n of order) { await once(n, file, "first"); await once(n, file, "again"); }
}
const mid = (l) => l.filter(Number.isFinite).sort((a, b) => a - b)[Math.floor(l.length / 2)];
for (const [k, v] of Object.entries(all).sort()) console.log("MEDIAN", k, "shown", mid(v.shown), "page", mid(v.page), "gap", mid(v.gap), "| page all", v.page.join(","));
