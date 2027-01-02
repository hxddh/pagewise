#!/usr/bin/env node
/**
 * What the installed app keeps (60.0): a marked passage, the app quit, the file
 * renamed, and the mark still with it; then a question to a model on this
 * machine. `.github/workflows/installed-app.yml` runs it once the app has opened
 * a document, on every platform.
 *
 *   node scripts/installed-journey.mjs <the app>     screenshots go to shots/
 *
 * Nothing in the app knows of this. The document carries a highlight as "PDF
 * with evidence" writes one, which the app takes into its own record when it
 * opens it; the record is then read where the app keeps it. Only the question
 * needs the keyboard, which a Mac may refuse a script (Accessibility).
 *
 * It fails (exit 1) in one case: the renamed document was drawn, and the record
 * does not have its mark. Whatever else goes wrong is a warning: a release must
 * not wait on a runner that would not quit an app or press a key.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { darkestUnderMark, decodePng, fixturePdf } from "./installed-app.mjs";

const ANSWER = "The local model answered this question.";
/** Black words under a highlight are darker than this where it lets them through; covered, they were 140 of 255 (61.0). */
const BLACK = 90;
/** Out with their highlights over the words, on macOS and Linux; anything after them is held to it. */
const KNOWN_COVERED = ["59.0.0", "60.0.0"];

/** Where the app keeps its record: Tauri's `app_data_dir`. */
export function dataDir(platform = process.platform, env = process.env, home = homedir()) {
  const at = platform === "darwin" ? join(home, "Library", "Application Support") : platform === "win32" ? env.APPDATA : env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(at, "com.hxddh.pagewise");
}

/** The ids of the marks `marks.json` has for the document of this name; the folder is written differently on each system. */
export function marksOf(text, name) {
  let docs;
  try {
    docs = JSON.parse(text).marks.docs;
  } catch {
    return [];
  }
  if (!Array.isArray(docs)) return [];
  return docs.filter((d) => d.path.split(/[\\/]/).at(-1) === name).flatMap((d) => d.marks.map((m) => m.id));
}

/**
 * `before`: the marks the app had written; `after`: those the renamed file has; `drawn`: whether it was opened.
 * By id: the app would take the highlight in from the file again, and that is a new mark, not the one kept.
 */
export function verdict(before, after, drawn) {
  if (before.length === 0) return { ran: false, lost: false, says: "the app did not take the document's mark into its record: not tried" };
  if (before.every((id) => after.includes(id))) return { ran: true, lost: false, says: "the mark is with the renamed document" };
  if (!drawn) return { ran: false, lost: false, says: "the renamed document was not drawn: not tried" };
  return { ran: true, lost: true, says: "the document was renamed and its mark is not with it" };
}

/** A connection to a model on this machine, as the app stores one. */
export const modelsFile = (port) => ({
  models: {
    version: 1,
    connections: [
      {
        id: "c_local",
        kind: "ollama",
        label: "Local",
        baseURL: `http://127.0.0.1:${port}/v1`,
      },
    ],
    roles: { assistant: { connection: "c_local", model: "local", reasoning: "auto", verbosity: "auto" }, vision: null, quick: null },
  },
});

/** A server that answers as Ollama does, the one service the app needs no key for. `asked` holds what was sent to it. */
export function localModel() {
  const asked = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      const lines = {
        "/api/chat": [{ model: "local", message: { role: "assistant", content: ANSWER }, done: false }, { model: "local", message: { role: "assistant", content: "" }, done: true, done_reason: "stop" }],
        "/api/tags": [{ models: [{ name: "local", model: "local" }] }],
        "/api/show": [{ capabilities: ["completion", "tools"], model_info: {} }],
      }[req.url];
      if (req.url === "/api/chat") asked.push(body);
      res.writeHead(lines ? 200 : 404, { "content-type": req.url === "/api/chat" ? "application/x-ndjson" : "application/json" });
      res.end((lines ?? [{}]).map((line) => `${JSON.stringify(line)}\n`).join(""));
    });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ asked, port: server.address().port, close: () => server.close() })));
}

const run = (file, ...args) => execFileSync(file, args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
const powershell = (script) => run("powershell", "-NoProfile", "-Command", script);
const osascript = (...lines) => run("osascript", ...lines.flatMap((line) => ["-e", line]));
/** One that cannot be started is a document not drawn, not an end to this script. */
const start = (app, file, env) => spawn(app, [file], { env, detached: true, stdio: "ignore" }).on("error", (e) => console.log(e.message));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** `is()` once it is true, or null after `seconds`. */
async function until(seconds, is) {
  for (let i = 0; i < seconds * 2; i++) {
    const found = is();
    if (found) return found;
    await sleep(500);
  }
  return null;
}

/** Opening a document, quitting, a look at the screen and a question typed, on each system. */
function driver(app, times) {
  const env = { ...process.env, PAGEWISE_TIMES: times };
  if (process.platform === "darwin") {
    const running = () => {
      try {
        return run("pgrep", "-f", "PageWise.app/Contents/MacOS") !== "";
      } catch {
        return false;
      }
    };
    return {
      running,
      open: (file) => run("open", "-a", app, "--env", `PAGEWISE_TIMES=${times}`, file),
      // Held until the window has saved, which the script hears as "cancelled" (look-macos.sh).
      quit: () => osascript('quit app "PageWise"'),
      shot: (to) => run("screencapture", "-x", to),
      ask: (question) =>
        osascript(
          'tell application "PageWise" to activate',
          "delay 1",
          'tell application "System Events" to keystroke "l" using command down',
          "delay 2",
          `tell application "System Events" to keystroke "${question}"`,
          "delay 1",
          'tell application "System Events" to key code 36',
        ),
    };
  }
  if (process.platform === "win32") {
    return {
      running: () => powershell("@(Get-Process pagewise -ErrorAction SilentlyContinue).Count").trim() !== "0",
      open: (file) => start(app, file, env).unref(),
      quit: () => powershell("Get-Process pagewise -ErrorAction SilentlyContinue | ForEach-Object { [void]$_.CloseMainWindow() }"),
      shot: (to) =>
        powershell(
          `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $b = New-Object System.Drawing.Bitmap $s.Width, $s.Height; [System.Drawing.Graphics]::FromImage($b).CopyFromScreen($s.Location, [System.Drawing.Point]::Empty, $s.Size); $b.Save('${to}', [System.Drawing.Imaging.ImageFormat]::Png)`,
        ),
      ask: (question) =>
        powershell(
          `Add-Type -AssemblyName System.Windows.Forms; $p = Get-Process pagewise | Where-Object MainWindowHandle | Select-Object -First 1; if (-not (New-Object -ComObject WScript.Shell).AppActivate($p.Id)) { throw 'the window did not come forward' }; Start-Sleep 1; [System.Windows.Forms.SendKeys]::SendWait('^l'); Start-Sleep 2; [System.Windows.Forms.SendKeys]::SendWait('${question}'); Start-Sleep 1; [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')`,
        ),
    };
  }
  let child = null;
  return {
    running: () => child !== null && child.exitCode === null && child.signalCode === null,
    open: (file) => (child = start(app, file, env)),
    // No window manager here to close a window, so the mark is waited for before this. The group: an AppImage starts the app from a script.
    quit: () => child && process.kill(-child.pid, "SIGTERM"),
    shot: (to) => run("import", "-window", "root", `PNG24:${to}`),
    ask: async (question) => {
      const window = run("xdotool", "search", "--onlyvisible", "--name", "PageWise|pdf").trim().split("\n").at(-1);
      run("xdotool", "windowfocus", window);
      await sleep(1000);
      run("xdotool", "key", "ctrl+l");
      await sleep(2000);
      run("xdotool", "type", "--delay", "30", question);
      run("xdotool", "key", "Return");
    },
  };
}

const marksIn = (name) => marksOf(readIf(join(dataDir(), "marks.json")), name);
const readIf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

async function journey(app) {
  const said = [];
  const say = (line, problem = "") => {
    said.push(`- ${line}`);
    console.log(`${problem}${line}`);
  };
  mkdirSync("shots", { recursive: true });
  const times = resolve("shots/journey-times.txt");
  const on = driver(app, times);
  const drawn = () => readIf(times).includes("page ");
  const closed = async () => {
    try {
      if (on.running()) on.quit();
    } catch {
      // Whether it is gone is what counts.
    }
    return until(20, () => !on.running());
  };
  const shot = (name) => {
    try {
      on.shot(resolve("shots", name));
    } catch (e) {
      say(`no screenshot ${name}: ${e.message}`);
    }
  };
  const [first, second] = [resolve("journey.pdf"), resolve("journey-renamed.pdf")];
  const model = await localModel();
  let lost = false;
  const picture = resolve("shots", "journey-renamed.png");
  let [inked, covered] = [null, false];
  try {
    rmSync(second, { force: true });
    writeFileSync(first, fixturePdf({ marked: true }));
    if (!(await closed())) throw new Error("the app that was open did not quit");
    on.open(first);
    const before = (await until(60, () => (marksIn(basename(first)).length > 0 ? marksIn(basename(first)) : null))) ?? [];
    shot("journey-marked.png");
    if (!(await closed())) throw new Error("the app did not quit");
    renameSync(first, second);
    rmSync(times, { force: true });
    const models = join(dataDir(), "models.json");
    const asking = before.length > 0 && !existsSync(models);
    if (asking) {
      writeFileSync(models, JSON.stringify(modelsFile(model.port)));
      // The app asks its reader once before it reaches an address on this machine. On a runner that reader is this script, and this its yes.
      writeFileSync(join(dataDir(), "local-endpoints.list"), JSON.stringify([`http://127.0.0.1:${model.port}`]));
    }
    if (before.length > 0) {
      on.open(second);
      await until(60, drawn);
      // From the page on it has half a minute to read its record and write it under the new name.
      await until(30, () => !verdict(before, marksIn(basename(second)), true).lost);
      // Half a second after the page is drawn its words may still be on their way to the screen.
      const darkest = await until(20, () => {
        shot("journey-renamed.png");
        const seen = existsSync(picture) ? darkestUnderMark(decodePng(readFileSync(picture))) : null;
        // Lighter than any covered word: the page's words are not there yet.
        if (seen !== null && seen < 200) inked = seen;
        return seen !== null && seen < BLACK;
      });
      if (!darkest && inked !== null) {
        covered = true;
        say(`the highlight lies over its words instead of letting them through: the darkest is ${inked} of 255`, KNOWN_COVERED.includes(process.env.VERSION_WANTED) ? "::warning::" : "::error::");
      } else say(darkest ? "the words under the highlight are black" : "the highlight was not seen on the screen", darkest ? "" : "::warning::");
    }
    const marks = verdict(before, marksIn(basename(second)), drawn());
    lost = marks.lost;
    say(marks.says, lost ? "::error::" : marks.ran ? "" : "::warning::");
    if (asking && drawn()) {
      // The window is there before all of it listens.
      await sleep(3000);
      await on.ask("What does this page say");
      const sent = await until(30, () => model.asked.length > 0);
      const chats = join(dataDir(), "chats");
      const kept = sent && (await until(20, () => existsSync(chats) && readdirSync(chats).some((f) => readIf(join(chats, f)).includes(ANSWER))));
      shot("journey-answer.png");
      const how = !sent ? "the question did not reach the local model" : kept ? "the local model was asked, and its answer is kept with the document" : "the local model was asked, and its answer was not seen in the conversation";
      say(how, kept ? "" : "::warning::");
    }
  } catch (e) {
    say(`not finished: ${e.message.split("\n")[0]}`, "::warning::");
  }
  await closed().catch(() => {});
  model.close();
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n**${process.env.RUNNER_OS}** ${process.env.ASSET ?? ""}: a mark, a rename, a question\n\n${said.join("\n")}\n`);
  return lost || (covered && !KNOWN_COVERED.includes(process.env.VERSION_WANTED)) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // It writes in the app's own record and quits the app: not on a reader's machine.
  if (!process.argv[2] || !process.env.CI) {
    console.error("usage, on CI only: installed-journey.mjs <the app>");
    process.exit(2);
  }
  // A runner that hangs must not hold the release either.
  setTimeout(() => {
    console.log("::warning::not finished in seven minutes");
    process.exit(0);
  }, 7 * 60_000).unref();
  process.exit(await journey(process.argv[2]));
}
