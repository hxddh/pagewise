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
async function once(name, file, { full = false, off = false } = {}) {
  const dir = `shots/${name}`;
  mkdirSync(dir, { recursive: true });
  const times = resolve(`${dir}/times.txt`);
  rmSync(times, { force: true });
  if (off) rmSync(note, { force: true });
  const hadNote = existsSync(note);
  const start = Date.now();
  spawn("open", ["-a", app, "--env", `PAGEWISE_TIMES=${times}`, file], { stdio: "ignore" });
  const seen = [];
  let end = start + 25000;
  while (Date.now() < end) {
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
  return row;
}
await once("0-first", pdf, { full: true });
console.log("noted", read(note));
await once("1-again", pdf, { full: true });
const rows = [];
for (let i = 0; i < 1; i++) for (const off of i % 2 ? [true, false] : [false, true]) rows.push([off, await once(`q-${off ? "off" : "on"}-${i}`, pdf, { off })]);
const median = (l) => l.sort((a, b) => a - b)[Math.floor(l.length / 2)];
for (const off of [false, true]) console.log("MEDIAN on screen", off ? "without" : "with", median(rows.filter((r) => r[0] === off).map((r) => r[1].onScreen)));
await once("2-other", long, { full: true });
const recent = join(data, "recent.json");
const store = JSON.parse(read(recent));
console.log("recent", JSON.stringify(store).slice(0, 900));
for (const f of store.files) if (f.path === long) Object.assign(f, { lastPage: 2, lastTop: 0.3 });
writeFileSync(recent, JSON.stringify(store));
await once("3-place", long, { full: true });
for (const [name, lastPage, lastTop] of [["6-above", 2, -0.15], ["7-first", 1, 0.5]]) {
  const now = JSON.parse(read(recent));
  console.log("left at", JSON.stringify(now.files.find((f) => f.path === long)));
  for (const f of now.files) if (f.path === long) Object.assign(f, { lastPage, lastTop });
  writeFileSync(recent, JSON.stringify(now));
  await once(name, long, { full: true });
}
console.log("dark", spawnSync("osascript", ["-e", 'tell application "System Events" to tell appearance preferences to set dark mode to true'], { timeout: 15000 }).status);
await sleep(2000);
await once("4-dark-first", pdf, { full: true });
await once("5-dark-again", pdf, { full: true });
// The drawing process by itself, and what it may do.
const drawing = JSON.stringify({ view: JSON.parse(read(note)) ?? { insets: [0, 48, 0, 0], ground: [236, 236, 236], bar: [250, 250, 250], line: [230, 230, 230], dark: false, followsSystem: true }, width: 1200, height: 750, scale: 1, page: 1, top: null });
const alone = spawnSync(binary, ["--draw-first-view", drawing, pdf], { maxBuffer: 1e9 });
console.log("drawn unsandboxed", alone.status, alone.stdout.length, String(alone.stderr).slice(0, 500));
const profile = /const SANDBOX: &str = r#"([\s\S]*?)"#;/.exec(readFileSync("src-tauri/src/first_view.rs", "utf8"))[1];
const box = (cmd, extra = profile) => spawnSync("/usr/bin/sandbox-exec", ["-D", `SELF=${binary}`, "-p", extra, ...cmd], { maxBuffer: 1e9 });
let t = Date.now();
const inBox = box([binary, "--draw-first-view", drawing, pdf]);
console.log("drawn in the sandbox", inBox.status, inBox.signal, inBox.stdout.length, inBox.stdout.equals(alone.stdout) ? "same pixels" : "OTHER PIXELS", Date.now() - t, "ms", String(inBox.stderr).slice(0, 500));
const tools = profile + '\n(allow process-exec (literal "/usr/bin/curl") (literal "/usr/bin/touch") (literal "/usr/bin/security"))';
for (const cmd of [["/usr/bin/curl", "-sm5", "http://1.1.1.1"], ["/usr/bin/touch", "/tmp/escaped"], ["/usr/bin/security", "list-keychains"], ["/bin/ls", "/"]]) {
  const r = box(cmd, cmd[0] === "/bin/ls" ? profile : tools);
  console.log("in the sandbox", cmd.join(" "), "->", r.status, r.signal, String(r.stderr).slice(0, 200).trim());
}
