#!/usr/bin/env node
/**
 * The real app on Linux, in the engine it ships with (61.0).
 *
 *   dbus-run-session -- node scripts/real-app.mjs <pagewise binary> [folder for screenshots]
 *
 * Every other check of the interface runs in Chromium, which only Windows shows the app in. In WebKit, 60.0.0
 * left pictures blank, laid highlights over their words, and wrote the margin's answer across the page; each
 * had passed every check. So this drives the built app through WebKitWebDriver with a local stand-in for a
 * model, and looks at the screen itself — WebDriver's own screenshots are painted another way.
 *
 * Needs `webkitgtk-webdriver` (`webkit2gtk-driver` before Ubuntu 26.04), `xvfb` and `imagemagick`.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodePng, fixturePdf } from "./installed-app.mjs";

const [binary, shotsDir] = process.argv.slice(2).map((p) => resolve(p));
if (!binary) {
  console.error("usage: real-app.mjs <pagewise binary> [folder for screenshots]");
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DISPLAY = process.env.REAL_APP_DISPLAY ?? ":87";
const PORT = Number(process.env.REAL_APP_PORT ?? 4487);
const home = mkdtempSync(join(tmpdir(), "pagewise-real-"));
const shots = shotsDir ?? join(home, "shots");
const data = join(home, ".local/share/com.hxddh.pagewise");
for (const dir of [shots, data]) mkdirSync(dir, { recursive: true });

const ANSWER = "The page checks that the installed app draws what it is given, and the answer is long enough to need several lines of the margin.";
const model = createServer((request, response) => {
  request.resume().on("end", () => {
    if (request.url === "/api/chat") {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      const line = (content, more) => response.write(`${JSON.stringify({ model: "local", message: { role: "assistant", content }, ...more })}\n`);
      line(ANSWER, { done: false });
      line("", { done: true, done_reason: "stop" });
      return response.end();
    }
    const known = { "/api/tags": { models: [{ name: "local", model: "local" }] }, "/api/show": { capabilities: ["completion", "tools"], model_info: {} } }[request.url];
    response.writeHead(known ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(known ?? {}));
  });
});
await new Promise((done) => model.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${model.address().port}`;
writeFileSync(
  join(data, "models.json"),
  JSON.stringify({
    models: {
      version: 1,
      connections: [{ id: "c_local", kind: "ollama", label: "Local", baseURL: `${origin}/v1` }],
      roles: { assistant: { connection: "c_local", model: "local", reasoning: "auto", verbosity: "auto" }, vision: null, quick: null },
    },
  }),
);
writeFileSync(join(data, "local-endpoints.list"), JSON.stringify([origin]));
const [first, second, pictured] = ["first.pdf", "second.pdf", "pictured.pdf"].map((name) => join(home, name));
writeFileSync(first, fixturePdf({ title: "A document of words alone", pictured: false }));
writeFileSync(second, fixturePdf({ title: "Another document, with other words", pictured: false, pages: 400 }));
writeFileSync(pictured, fixturePdf());

const env = {
  ...process.env,
  DISPLAY,
  HOME: home,
  XDG_DATA_HOME: join(home, ".local/share"),
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_CACHE_HOME: join(home, ".cache"),
  TAURI_AUTOMATION: "true",
  TAURI_WEBVIEW_AUTOMATION: "true",
};
const screen = spawn("Xvfb", [DISPLAY, "-screen", "0", "1280x860x24", "-nolisten", "tcp"], { stdio: "ignore" });
await sleep(1000);
const driver = spawn("WebKitWebDriver", [`--port=${PORT}`], { env, stdio: "ignore" });
await sleep(1000);

const ask = async (method, path, body) => {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  const { value } = await response.json();
  if (value?.error) throw new Error(`${value.error}: ${value.message}`);
  return value;
};
let session = "";
const page = (fn, ...args) => ask("POST", `${session}/execute/sync`, { script: `return (${fn}).apply(null, arguments)`, args });
const act = (...actions) => ask("POST", `${session}/actions`, { actions });
const press = (text) => act({ type: "key", id: "keys", actions: [...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]) });
const mouse = (...actions) => act({ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions });
const to = (x, y, duration = 0) => ({ type: "pointerMove", x: Math.round(x), y: Math.round(y), duration });
async function until(what, fn, ...args) {
  for (let i = 0; i < 100; i++) {
    const value = await page(fn, ...args).catch(() => null);
    if (value) return value;
    await sleep(200);
  }
  throw new Error(`${what} never came`);
}
/** The screen's pixels inside a box of the page's own coordinates: no window manager, so the two agree. */
function look(name, [left, top, right, bottom]) {
  const file = join(shots, `${name}.png`);
  execFileSync("import", ["-display", DISPLAY, "-window", "root", `PNG24:${file}`]);
  const { width, channels, pixels } = decodePng(readFileSync(file));
  const seen = [];
  for (let y = Math.ceil(top); y < bottom; y++) for (let x = Math.ceil(left); x < right; x++) seen.push([...pixels.subarray((y * width + x) * channels, (y * width + x) * channels + 3)]);
  return seen;
}
const boxOf = (selector) => {
  const box = [...document.querySelectorAll(selector)].map((e) => e.getBoundingClientRect()).find((r) => r.width > 0);
  return box ? [box.left, box.top, box.right, box.bottom] : null;
};
const share = (pixels, is) => pixels.filter(is).length / pixels.length;

const open = (file, title) => {
  spawn(binary, [file], { env, stdio: "ignore" });
  return until(title, (text) => document.querySelector(".pdf-text-layer")?.textContent.includes(text), title);
};

const failures = [];
const check = (what, held, seen) => {
  console.log(`${held ? "ok  " : "FAIL"} ${what} (${seen})`);
  if (!held) failures.push(what);
};

try {
  session = `/session/${(await ask("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary, args: [first] } } } })).sessionId}`;
  await until("the page's text", () => document.querySelectorAll(".pdf-text-layer span").length > 0);
  // A text PDF needs no recognition; 60.0.0 loaded the engine, a gigabyte of it, while it was read. Before the
  // pictures: the words inside those are recognised once nothing else is going on.
  await open(second, "Another document");
  await sleep(4000);
  const loaded = readdirSync("/proc").some((pid) => {
    try {
      return /^\d+$/.test(pid) && readlinkSync(`/proc/${pid}/exe`) === binary && readFileSync(`/proc/${pid}/maps`, "utf8").includes("onnxruntime");
    } catch {
      return false;
    }
  });
  check("a PDF with text does not start the recognition engine", !loaded, loaded ? "loaded" : "not loaded");

  await open(pictured, "installed-app check");
  await sleep(1500);

  const [left, top, right, bottom] = await page(boxOf, ".pdf-page-slot");
  const at = (x, y) => [left + ((right - left) * x) / 612, top + ((bottom - top) * y) / 792];
  const visible = [...at(150, 200), ...at(450, 300)];
  const picture = look("picture", visible);
  const drawn = share(picture, ([r, g, b]) => r > 170 && g < 90 && b > 90);
  check("a picture in the page is drawn", drawn > 0.95, `${Math.round(drawn * 100)}% of it has its colour`);

  const words = await page(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".pdf-text-layer span"));
    const box = range.getBoundingClientRect();
    return [box.left, box.top, box.right, box.bottom];
  });
  const level = (words[1] + words[3]) / 2;
  await mouse(to(words[0] + 2, level), { type: "pointerDown", button: 0 }, to((words[0] + words[2]) / 2, level, 120), to(words[2] - 2, level, 120), { type: "pointerUp", button: 0 });
  await sleep(500);
  // N marks the words and opens a note; Escape leaves it, and a click beside the page lets the mark go.
  await press("n");
  await sleep(500);
  await press("\uE00C");
  await mouse(to(8, 400), { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 });
  const mark = await until("the mark", boxOf, ".pdf-mark-text");
  await sleep(700);
  const marked = look("mark", mark);
  const darkest = Math.min(...marked.map((p) => Math.max(...p)));
  check("the words under a highlight stay black", darkest < 50, `darkest ${darkest} of 255`);
  const yellow = share(marked, ([r, g, b]) => r > 200 && g > 180 && b < 200);
  check("and are highlighted", yellow > 0.3, `${Math.round(yellow * 100)}% of it is yellow`);

  await press("/");
  await sleep(500);
  await press("What is it?\uE007");
  await until("the answer", (text) => document.querySelector(".margin-ask-stack[data-beside]")?.textContent.includes(text), ANSWER.slice(0, 40));
  await sleep(1200);
  const [answer, sheet] = [await page(boxOf, ".margin-ask-stack"), await page(boxOf, ".pdf-page-slot")];
  look("answer", answer);
  check("the margin's answer is beside the page", sheet[2] <= answer[0] + 1, `the page ends at ${Math.round(sheet[2])}, the answer begins at ${Math.round(answer[0])}`);
} catch (error) {
  failures.push(String(error));
  console.error(error);
  try {
    look("failed", [0, 0, 1, 1]);
  } catch {
    // The screen itself is gone.
  }
} finally {
  await ask("DELETE", session).catch(() => {});
  driver.kill();
  screen.kill();
  model.close();
  if (shotsDir) rmSync(home, { recursive: true, force: true });
}
for (const failure of failures) console.error(`::error::the real app on Linux: ${failure}`);
process.exit(failures.length > 0 ? 1 : 0);
