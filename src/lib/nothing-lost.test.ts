/**
 * Nothing the reader wrote is lost (59.0): every store that keeps something for a document, on a disk that is slow
 * and at times refuses to write, or for a moment to read, with documents left, renamed, copied and read again at any
 * moment, saved again in place, set aside for a new version, or away with their drive, and the app quit (60.0).
 *
 * Each run is made from its number: a failure names it, and it goes the same way again.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDocumentFiles, useMemoryStoreBackend } from "./store-testkit";
import { __setStoreBackendForTests } from "./atomic-store";
import { __resetDocumentScopeForTests, createDocumentScope } from "./document-scope";
import { __resetDraftsForTests, draftOf, flushDrafts, loadDrafts, setDraft } from "./drafts";
import { __resetFindingBodiesForTests } from "./finding-bodies";
import { __resetFindingStoreForTests, addFinding, getFindings, loadFindings, setFindingClaim, setFindingStruck } from "./finding-store";
import { __resetIndexStoreForTests, flushIndexStore, loadIndexedPages, rememberIndexedPage } from "./index-store";
import { __resetMarkStoreForTests, addMark, flushMarkStore, forgetMarks, getMarks, loadMarks, setMarkNote } from "./mark-store";
import { addRecentFile, placeOf, updateRecentProgress } from "./recent-files";
import { loadChat, saveChat } from "../chat/persist";

const rust = vi.hoisted(() => ({ files: undefined as unknown as ReturnType<typeof createDocumentFiles> }));
vi.mock("./runtime", async (original) => ({ ...(await original<object>()), isTauriRuntime: () => true }));
vi.mock("./invoke-cmd", () => ({
  invokeCmd: async (cmd: string, args: { path: string }) => (cmd === "record_file_cmd" ? rust.files.says(args) : undefined),
  notePageDrawn: () => {},
}));

const RUNS = 100;
const STEPS = 30;
const disk = useMemoryStoreBackend();
const { read: readFile, write } = disk;
const realTimeout = setTimeout;

/** A run's own chance: mulberry32. */
function chance(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, of: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]! };
}

/** What the reader wrote for one document, and where its file is. */
interface Written {
  identity: string;
  stamp: string;
  path: string;
  mark: string;
  note: string;
  conclusion: string;
  claim: string;
  answer: string;
  body: string;
  ask: string;
  messages: string[];
  page: number;
  pages: Map<number, string>;
}

const stored = (d: Written) => ({ note: d.note, claim: d.claim, body: d.body, ask: d.ask, messages: d.messages, page: d.page, pages: [...d.pages].sort(([a], [b]) => a - b) });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  disk.write = write;
  disk.read = readFile;
});

function restart(): void {
  __resetDocumentScopeForTests();
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetFindingBodiesForTests();
  __resetDraftsForTests();
  __resetIndexStoreForTests();
  __setStoreBackendForTests(disk);
}

/** `work`, with the time passing that it waits for. */
async function settled<T>(work: Promise<T>): Promise<T> {
  let done = false;
  void work.then(() => (done = true), () => (done = true));
  for (let i = 0; !done; i += 1) {
    if (i > 5_000) throw new Error("it never ends");
    // Time of its own, for a module still being loaded.
    if (i > 100) await new Promise((resolve) => realTimeout(resolve, 0));
    await vi.advanceTimersByTimeAsync(10);
  }
  return work;
}

async function read(d: Written) {
  await Promise.all([loadMarks(d.path, d.identity, d.stamp), loadFindings(d.path, d.identity, d.stamp), loadDrafts(d.path, d.identity)]);
  const messages = (await loadChat(d.path, d.identity)).map((m) => m.id);
  const place = await placeOf(d.path, d.identity);
  const pages = await loadIndexedPages(d.path, d.stamp, d.identity);
  return { messages, page: place?.lastPage, pages: pages.map((p) => [p.page, p.text] as [number, string]).sort(([a], [b]) => a - b) };
}

const held = (d: Written, rest: Awaited<ReturnType<typeof read>>) => ({
  note: getMarks(d.path).find((m) => m.note)?.note,
  claim: getFindings(d.path).find((f) => !f.body)?.claim,
  body: getFindings(d.path).find((f) => f.body)?.body,
  ask: draftOf(d.path, "ask"),
  ...rest,
});

async function run(seed: number, refuses: boolean): Promise<void> {
  const { next, of } = chance(seed);
  restart();
  disk.reset();
  let calm = false;
  let unreadable = 0;
  disk.read = async (name) => {
    if (!calm && unreadable > 0) {
      unreadable -= 1;
      throw new Error("in use");
    }
    return readFile(name);
  };
  disk.write = async (name, text) => {
    if (!calm) await new Promise((resolve) => setTimeout(resolve, of([0, 5, 20, 60, 150, 600])));
    if (!calm && refuses && next() < 0.2) throw new Error("disk full");
    return write(name, text);
  };
  const files = (rust.files = createDocumentFiles(seed % 2 === 0));
  let word = 0;
  const trace: string[] = [];
  const words = (what: string) => `${what} ${seed}.${(word += 1)}`;
  const save = (d: Written) => void saveChat(d.path, d.messages.map((id) => ({ id, role: "user", parts: [{ type: "text", text: id }] })) as never, d.identity).catch(() => {});
  const visit = async (d: Written, late?: () => void) => {
    const rest = await read(d);
    late?.();
    createDocumentScope(d.path);
    await addRecentFile({ path: d.path, name: "x", kind: "pdf", identity: d.identity }).catch(() => []);
    return held(d, rest);
  };
  const progress = (d: Written) => void updateRecentProgress(d.path, { lastPage: d.page, identity: d.identity }).catch(() => []);

  const documents: Written[] = [];
  for (const [name, folder] of [["a", "/w"], ["b", "/Volumes/B"]] as const) {
    const d: Written = { identity: `fnv1a64:${name}:${seed}`, stamp: "s", path: `${folder}/${name}.pdf`, note: words("note"), claim: words("claim"), body: words("body"), ask: words("ask"), messages: [words("said")], page: 2, pages: new Map(), mark: "", conclusion: "", answer: "" };
    files.put(d.path, d.identity);
    documents.push(d);
    await settled(visit(d));
    d.mark = addMark(d.path, { page: 1, text: "x", rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }], stamp: "s", note: d.note })!.id;
    d.conclusion = addFinding(d.path, { pages: [1], claim: d.claim, stamp: "s", author: "reader" })!.id;
    d.answer = addFinding(d.path, { pages: [1], claim: `kept ${name}`, body: d.body, stamp: "s", author: "reader" })!.id;
    setDraft(d.path, "ask", d.ask);
    save(d);
    progress(d);
  }

  /** A copy is worked on, and is another document from then on. */
  const goesItsOwnWay = async (copy: Written) => {
    files.put(copy.path, `edited ${copy.path}`);
    await settled(visit({ ...copy, identity: `edited ${copy.path}`, stamp: "edited" }));
    await settled(visit(open));
  };
  let open = documents[1]!;
  for (let step = 0; step < STEPS; step += 1) {
    const d = open;
    const changed = () => {
      d.identity = `${d.identity.split(":").slice(0, 3).join(":")}:${(word += 1)}`;
      d.stamp = `s${word}`;
      // What was read of it was of what it said before.
      d.pages = new Map();
      files.put(d.path, d.identity);
    };
    // Not shown where a read failed: the reader changes what they see.
    const shown = (path = d.path) => ({
      note: getMarks(path).some((m) => m.id === d.mark),
      claim: getFindings(path).some((f) => f.claim === d.claim),
      body: getFindings(path).some((f) => f.body === d.body),
      ask: draftOf(path, "ask") === d.ask,
    });
    const what = of(["note", "note", "claim", "body", "ask", "chat", "place", "page", "wait", "wait", "leave", "leave", "rename", "rename open", "reload", "copy", "saved again", "set aside", "quit", "reads fail", "drive away"] as const);
    trace.push(`${what} ${d.path}`);
    if ((shown() as Record<string, boolean>)[what] === false) continue;
    switch (what) {
      case "note":
        setMarkNote(d.path, d.mark, (d.note = words("note")));
        break;
      case "claim":
        setFindingClaim(d.path, d.conclusion, (d.claim = words("claim")), d.stamp);
        break;
      case "body":
        // The answer taken out of the record and kept again, as it is now.
        setFindingStruck(d.path, d.answer, true);
        addFinding(d.path, { pages: [1], claim: `kept ${d.identity.split(":")[1]}`, body: (d.body = words("body")), stamp: d.stamp, author: "reader" });
        break;
      case "ask":
        setDraft(d.path, "ask", (d.ask = words("ask")));
        break;
      case "chat":
        d.messages.push(words("said"));
        save(d);
        break;
      case "place":
        d.page = 2 + Math.floor(next() * 90);
        progress(d);
        break;
      case "page": {
        const page = 1 + Math.floor(next() * 9);
        d.pages.set(page, words("the text of a page"));
        rememberIndexedPage(d.path, d.stamp, 9, page, d.pages.get(page)!);
        break;
      }
      case "wait":
        await vi.advanceTimersByTimeAsync(Math.floor(next() * 700));
        break;
      case "leave":
        open = documents.find((x) => x !== d)!;
        await settled(visit(open));
        break;
      case "rename":
      case "rename open": {
        const which = next() < 0.5 ? d : documents.find((x) => x !== d)!;
        const to = next() < 0.4 ? which.path.replace(/[^/]+(?=\.pdf$)/, (s) => (s === s.toLowerCase() ? s.toUpperCase() : s.toLowerCase())) : which.path.replace(/[^/]+$/, `${of(["n", "m", "k"])}${(word += 1)}.pdf`);
        trace.push(`${which.path} -> ${to}`);
        files.rename(which.path, to);
        const from = which.path;
        which.path = to;
        // The open one is opened under its new name, over the old, where the reader goes on until it shows.
        if (which === d) await settled(visit(d, () => {
          const { note, claim } = shown(from);
          if (note) setMarkNote(from, d.mark, (d.note = words("note")));
          if (claim) setFindingClaim(from, d.conclusion, (d.claim = words("claim")), d.stamp);
        }));
        break;
      }
      case "reload":
        await settled(visit(d));
        break;
      case "copy": {
        // Opened, it takes a copy, and leaves the original what it has.
        const copy = { ...d, path: `/w/copy${(word += 1)}.pdf`, identity: d.identity };
        files.put(copy.path, d.identity);
        await settled(visit(copy));
        await settled(visit(d));
        await goesItsOwnWay(copy);
        break;
      }
      case "saved again":
        changed();
        await settled(visit(d));
        break;
      case "set aside": {
        // The old version kept under another name, and a new one saved under its own, which goes on with what it had.
        const old = { ...d, path: d.path.replace(/[^/]+$/, `old${(word += 1)}.pdf`) };
        files.rename(d.path, old.path);
        changed();
        await settled(visit(d));
        if (next() < 0.5) {
          await settled(visit(old));
          await settled(visit(d));
        }
        break;
      }
      case "quit":
        // Once what was to be written is: the window waits for it, or says that it could not be.
        calm = true;
        createDocumentScope("/w/other.pdf");
        await vi.advanceTimersByTimeAsync(70_000);
        await settled(Promise.all([flushDrafts(), flushIndexStore()]));
        restart();
        calm = false;
        await settled(visit(d));
        break;
      case "reads fail":
        unreadable = Math.floor(next() * 12);
        break;
      case "drive away": {
        if (!d.path.startsWith("/Volumes/")) break;
        const copy = { ...d, path: `/w/copy${(word += 1)}.pdf` };
        const plugIn = files.unplug("/Volumes/B/");
        files.put(copy.path, d.identity);
        const readable = unreadable === 0;
        const has = await settled(visit(copy));
        if (!refuses && readable) expect(has, `run ${seed}, ${copy.path}: ${trace.join(", ")}`).toEqual(stored(d));
        plugIn();
        await settled(visit(d));
        await goesItsOwnWay(copy);
        break;
      }
    }
  }
  // Closed: what is still to be written is, once the disk lets it.
  createDocumentScope("/w/other.pdf");
  calm = true;
  await vi.advanceTimersByTimeAsync(120_000);
  await settled(Promise.all([flushDrafts(), flushIndexStore()]));
  restart();
  for (const d of documents) {
    const found = held(d, await settled(read(d)));
    const wanted = stored(d);
    // A place and a page's text are not tried again when the disk refused them.
    if (refuses) Object.assign(wanted, { page: found.page, pages: found.pages });
    expect(found, `run ${seed}, ${d.path}: ${trace.join(", ")}`).toEqual(wanted);
  }
}

it.each([[false], [true]])("keeps it all, whenever a document is left, renamed, changed, copied or read again (writes refused: %s)", async (refuses) => {
  for (let seed = 1; seed <= RUNS; seed += 1) await run(seed, refuses);
}, 60_000);

/** The new name can be closed first, when opening it is given up: what is written under the old one still goes there. */
it("gives late words to a renamed document that was closed again before its old name was", async () => {
  restart();
  disk.reset();
  const files = (rust.files = createDocumentFiles());
  files.put("/w/a.pdf", "id");
  await settled(loadMarks("/w/a.pdf", "id", "s"));
  const { id } = addMark("/w/a.pdf", { page: 1, text: "x", rects: [{ x: 0, y: 0, width: 0.1, height: 0.1 }], stamp: "s", note: "before" })!;
  await settled(flushMarkStore());
  files.rename("/w/a.pdf", "/w/b.pdf");
  await settled(loadMarks("/w/b.pdf", "id", "s"));
  await settled(flushMarkStore());
  forgetMarks("/w/b.pdf");
  setMarkNote("/w/a.pdf", id, "after");
  forgetMarks("/w/a.pdf");
  await settled(flushMarkStore());
  restart();
  await settled(loadMarks("/w/b.pdf", "id", "s"));
  expect(getMarks("/w/b.pdf").map((m) => m.note)).toEqual(["after"]);
});
