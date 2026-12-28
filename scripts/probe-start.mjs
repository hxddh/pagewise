// PROBE (temporary): opens the app many times, films it, and prints when the page is on the screen.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { decodePng, fixturePdf, markShare } from "./installed-app.mjs";
const app = resolve(process.argv[2]);
const runs = Number(process.argv[3] ?? 5);
const binary = join(app, "Contents/MacOS/pagewise");
const data = join(homedir(), "Library/Application Support", process.argv[4]);
const note = join(data, "first-view.json");
mkdirSync("shots", { recursive: true });
const pdf = resolve("fixture.pdf");
writeFileSync(pdf, fixturePdf());
const long = resolve("long.pdf");
copyFileSync("src-tauri/resources/sample.pdf", long);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = () => spawnSync("pgrep", ["-f", binary]).status === 0;
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
/** `full`: whole screens kept, instead of the quick look at one spot of the page. */
async function once(name, file, { full = false, off = false, wheel = null } = {}) {
  const dir = `shots/${name}`;
  mkdirSync(dir, { recursive: true });
  const times = resolve(`${dir}/times.txt`);
  rmSync(times, { force: true });
  if (off) rmSync(note, { force: true });
  const hadNote = existsSync(note);
  const start = Date.now();
  spawn("open", ["-a", app, "--env", `PAGEWISE_TIMES=${times}`, file], { stdio: "ignore" });
  const seen = [];
  let turned = !wheel;
  let end = start + 25000;
  while (Date.now() < end) {
    if (!turned && /^first-view:scrolls /m.test(read(times))) { turned = true; spawn('./probe-scroll', ['600', '500', String(wheel[0]), String(wheel[1])], { stdio: 'inherit' }); console.log('WHEEL', Date.now() - start); }
    const from = Date.now() - start;
    const shot = `${dir}/${String(from).padStart(5, "0")}.png`;
    execFileSync("screencapture", full ? ["-x", shot] : ["-x", "-R", "300,400,40,40", shot]);
    if (!full) { seen.push([from, Date.now() - start, markShare(decodePng(readFileSync(shot)))]); rmSync(shot); }
    if (end === start + 25000 && /^page /m.test(read(times))) end = Date.now() + 3000;
  }
  try { execFileSync("osascript", ["-e", 'quit app "PageWise"'], { stdio: "ignore" }); } catch { /* held until saved */ }
  for (let i = 0; i < 40 && running(); i++) await sleep(250);
  const left = running();
  if (left) spawnSync("pkill", ["-9", "-f", binary]);
  await sleep(1000);
  const marks = Object.fromEntries(read(times).split("\n").filter(Boolean).map((l) => [l.slice(0, l.lastIndexOf(" ")), Number(l.slice(l.lastIndexOf(" ") + 1)) - start]).reverse());
  const first = seen.find((s) => s[2] > 0.5);
  const row = { name, hadNote, laid: marks["first-view"], window: marks.window, page: marks.page, gone: marks["first-view:gone"], onScreen: first?.[0], blinks: first ? seen.filter((s) => s[0] > first[0] && s[2] < 0.5).length : undefined, killed: left };
  console.log(JSON.stringify(row));
  if (existsSync(join(data, "plog.json"))) copyFileSync(join(data, "plog.json"), `${dir}/plog.json`);
  return row;
}
const steps = (name) => {
  const l = read(`shots/${name}/times.txt`).split("\n").filter(Boolean).map((x) => [x.slice(0, x.lastIndexOf(" ")), Number(x.slice(x.lastIndexOf(" ") + 1))]).sort((a, b) => a[1] - b[1]);
  console.log("STEPS", name, l.map(([n, t]) => `${n} ${t - l[0][1]}`).join(" | "));
};
const wipe = () => { for (const d of [data, join(homedir(), "Library/WebKit", process.argv[4]), join(homedir(), "Library/Caches", process.argv[4])]) rmSync(d, { recursive: true, force: true }); };
wipe();
for (const [name, opts] of [["1-first", {}], ["2-still", {}], ["3-down", { wheel: [-10, 30] }], ["4-after", {}], ["5-up", { wheel: [10, 20] }], ["6-far", { wheel: [-40, 60] }], ["7-late", { wheel: [-6, 200] }]]) {
  await once(name, long, { full: true, ...opts });
  steps(name);
}
