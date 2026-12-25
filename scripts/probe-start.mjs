// PROBE (temporary): opens the app many times and prints where the time to its first page goes.
//   node scripts/probe-start.mjs <app or binary> [runs]
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixturePdf } from "./installed-app.mjs";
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
async function once(name, { visible, direct, look, sample, noengine }) {
  const times = resolve(`shots/${name}.txt`);
  rmSync(times, { force: true });
  const env = { PAGEWISE_TIMES: times, ...(visible ? { PAGEWISE_VISIBLE: "1" } : {}), ...(noengine ? { PAGEWISE_NO_ENGINE: "1" } : {}) };
  const start = Date.now();
  if (mac && !direct) spawn("open", ["-a", app, ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), pdf], { stdio: "ignore" });
  else spawn(binary, [pdf], { env: { ...process.env, ...env }, stdio: "ignore" });
  if (sample) spawn("bash", ["-c", "sleep 0.6; for p in $(pgrep pagewise) $(pgrep -n com.apple.WebKit.WebContent) $(pgrep -n com.apple.WebKit.GPU); do sample $p 5 1 -file shots/sample-$p.txt & done; ps -Ao pid,pcpu,etime,comm | sort -k2 -nr | head -15 > shots/ps.txt; wait"], { stdio: "ignore" });
  let text = "";
  while (Date.now() - start < 30000 && !/^report /m.test(text)) {
    if (look) { execFileSync("screencapture", ["-x", "shots/look.png"]); await sleep(1000); } else await sleep(200);
    text = existsSync(times) ? readFileSync(times, "utf8") : "";
  }
  await sleep(1500);
  if (mac) { try { execFileSync("osascript", ["-e", 'quit app "PageWise"'], { stdio: "ignore" }); } catch { /* held until saved */ } }
  else { try { if (win) execFileSync("taskkill", ["/IM", "pagewise.exe"]); else execFileSync("pkill", ["-f", binary]); } catch { /* gone */ } }
  for (let i = 0; i < 40 && running(); i++) await sleep(250);
  if (running()) { try { if (win) execFileSync("taskkill", ["/F", "/T", "/IM", "pagewise.exe"]); else execFileSync("pkill", ["-9", "-f", binary]); } catch { /* gone */ } }
  await sleep(1000);
  const events = [];
  let gaps = [];
  let entries = [];
  for (const line of text.split("\n").filter(Boolean)) {
    if (line.startsWith("report ")) {
      const r = JSON.parse(line.slice(7, line.lastIndexOf("}") + 1));
      events.push(["js:navigation-origin", r.origin], ...r.marks);
      ({ gaps, entries } = r);
    } else { const at = line.lastIndexOf(" "); events.push([line.slice(0, at), Number(line.slice(at + 1))]); }
  }
  events.sort((a, b) => a[1] - b[1]);
  return { name, start, events: events.map(([k, t]) => [k, t - start]), gaps: gaps.map(([t, d]) => [t - start, d]), entries: entries.map(([n, t, d]) => [n, t - start, d]) };
}
const status = (r) => Number(r.events.find((e) => e[0].startsWith("ipc:ocr_native_status:"))?.[0].match(/(\d+)ms$/)?.[1] ?? NaN);
const at = (r, k) => r.events.find((e) => e[0] === k)?.[1] ?? NaN;
const all = [];
all.push(await once("first", {}));
for (let i = 1; i <= runs; i++) {
  all.push(await once(`hidden-${i}`, {}));
  all.push(await once(`visible-${i}`, { visible: true }));
  all.push(await once(`noengine-${i}`, { noengine: true }));
  all.push(await once(`noengine-visible-${i}`, { noengine: true, visible: true }));
  if (mac && i <= 2) all.push(await once(`direct-${i}`, { direct: true }), await once(`looked-${i}`, { look: true }));
}
if (mac) all.push(await once("sampled", { sample: true }));
const cols = ["rust:main", "rust:setup", "rust:window-built", "js:navigation-origin", "js:first-module", "js:app-mounted", "js:first-frame", "rust:load-Finished", "window", "js:worker-answered", "js:pdfjs-in", "js:switch-start", "js:runtime-in", "js:pdf-open", "js:fast-shell", "js:page-painted", "page"];
console.log(["run", "engine-ms", ...cols].join("\t"));
for (const r of all) console.log([r.name, status(r), ...cols.map((c) => at(r, c))].join("\t"));
for (const r of all.filter((x) => /^(first|hidden-2|visible-2|noengine-2|noengine-visible-2|direct-1)$/.test(x.name))) {
  console.log(`\n== ${r.name}`);
  for (const [k, t] of r.events) console.log(`${t}\t${k}`);
  console.log("gaps over 60 ms on the page's main thread (at, length):", JSON.stringify(r.gaps));
  console.log("files (at, took):", JSON.stringify(r.entries));
}
writeFileSync("shots/probe.json", JSON.stringify(all));
