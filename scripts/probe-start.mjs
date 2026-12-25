// PROBE (temporary): opens the app many times and prints where the time to its first page goes.
//   node scripts/probe-start.mjs <app or binary> [runs]
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodePng, fixturePdf, markShare } from "./installed-app.mjs";
const app = resolve(process.argv[2]);
const runs = Number(process.argv[3] ?? 5);
const mac = process.platform === "darwin";
const win = process.platform === "win32";
const binary = mac && app.endsWith(".app") ? join(app, "Contents/MacOS/pagewise") : app;
mkdirSync("shots", { recursive: true });
const pdf = resolve("fixture.pdf");
writeFileSync(pdf, fixturePdf());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = () => { try { return win ? /pagewise/i.test(execFileSync("tasklist", ["/FI", "IMAGENAME eq pagewise.exe"]).toString()) : (execFileSync("pgrep", ["-f", binary]), true); } catch { return false; } };
/** The middle of the page's magenta block, again and again: when the page is really on the screen. */
async function once(name, copy) {
  const times = resolve(`shots/${name}.txt`);
  rmSync(times, { force: true });
  const env = { PAGEWISE_TIMES: times, PAGEWISE_COPY: copy };
  const start = Date.now();
  spawn("open", ["-a", app, ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), pdf], { stdio: "ignore" });
  const seen = [];
  let shownAt = NaN;
  let firstAt = NaN;
  while (Date.now() - start < 25000 && (Number.isNaN(shownAt) || Date.now() - shownAt < 1500)) {
    const from = Date.now() - start;
    execFileSync("screencapture", ["-x", "-R", "300,400,40,40", "shots/s.png"]);
    const to = Date.now() - start;
    const share = markShare(decodePng(readFileSync("shots/s.png")));
    seen.push([from, to, Number(share.toFixed(2))]);
    if (share > 0.5 && Number.isNaN(firstAt)) { firstAt = from; shownAt = Date.now(); }
  }
  await sleep(500);
  const text = existsSync(times) ? readFileSync(times, "utf8") : "";
  try { execFileSync("osascript", ["-e", 'quit app "PageWise"'], { stdio: "ignore" }); } catch { /* held until saved */ }
  for (let i = 0; i < 40 && running(); i++) await sleep(250);
  if (running()) { try { execFileSync("pkill", ["-9", "-f", binary]); } catch { /* gone */ } }
  await sleep(1000);
  const marks = {};
  for (const line of text.split("\n").filter(Boolean)) {
    if (line.startsWith("report ")) for (const [k, t] of JSON.parse(line.slice(7, line.lastIndexOf("}") + 1)).marks) marks[k] ??= t - start;
    else { const at = line.lastIndexOf(" "); marks[line.slice(0, at)] ??= Number(line.slice(at + 1)) - start; }
  }
  const before = seen.filter((s) => s[0] < firstAt).at(-1);
  // Gone again after it was there: a page that blinks.
  const blinks = seen.filter((s) => s[0] > firstAt && s[2] < 0.5).length;
  return { name, copy, main: marks["rust:main"], called: marks["js:render-called"], done: marks["js:render-done"], said: marks["js:page-painted"], blankUntil: before?.[0], onScreen: firstAt, blinks, seen };
}
const all = [await once("first", "after")];
const kinds = ["before", "after", "none"];
for (let i = 0; i < runs; i++) for (let k = 0; k < 3; k++) all.push(await once(`${kinds[(i + k) % 3]}-${i}`, kinds[(i + k) % 3]));
const cols = ["main", "called", "done", "said", "blankUntil", "onScreen", "blinks"];
console.log(["run", ...cols, "shown-after-main", "shown-after-render-done"].join("\t"));
for (const r of all) console.log([r.name, ...cols.map((c) => r[c]), r.onScreen - r.main, r.onScreen - r.done].join("\t"));
const median = (l) => l.sort((a, b) => a - b)[Math.floor(l.length / 2)];
for (const k of kinds) { const rs = all.slice(1).filter((r) => r.copy === k); console.log("MEDIAN", k, "on screen after main:", median(rs.map((r) => r.onScreen - r.main)), "after render-done:", median(rs.map((r) => r.onScreen - r.done)), "said after main:", median(rs.map((r) => r.said - r.main))); }
writeFileSync("shots/probe.json", JSON.stringify(all));
