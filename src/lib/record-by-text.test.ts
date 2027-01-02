/** Whose a record is when neither the name of its file nor the content says so any more (61.0). */
// @isolate
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
const files = vi.hoisted(() => new Map<string, string>());
vi.mock("./file-identity", () => ({
  fileIdentity: async (path: string) => files.get(path) ?? "",
  stillThere: async (path: string, identity?: string) => files.has(path) && (!identity || files.get(path) === identity),
  surelyGone: async (path: string) => !files.has(path),
}));
import { loadChat, saveChat } from "../chat/persist";
import {
  __resetDocumentRecordForTests,
  checkRecord,
  declineRecord,
  lostRecord,
  recordKept,
  recordOpened,
  replacedRecord,
  settleRecord,
  takeRecord,
} from "./document-record";
import { startChecklistTask } from "./checklist-task";
import { BUILTIN_PLAYBOOKS } from "./playbooks";
import { __resetDraftsForTests, draftOf, flushDrafts, loadDrafts, setDraft } from "./drafts";
import { __resetFindingStoreForTests, addFinding, flushFindings, getFindings, loadFindings } from "./finding-store";
import { __resetMarkStoreForTests, addMark, flushMarks, getMarks, loadMarks } from "./mark-store";
import { setMemoryOnly } from "./memory-only";
import { useMemoryStoreBackend } from "./store-testkit";

const disk = useMemoryStoreBackend();
const words = "river stone market letter winter garden engine silver border thread copper mirror forest island candle bridge harbour window pencil orange valley saddle butter rocket".split(" ");
/** Pages of text nobody else has, by `seed`. */
function pages(seed: number, count = 4): { page: number; text: string }[] {
  let n = seed * 7919;
  const word = () => words[(n = (n * 48271) % 2147483647) % words.length]! + String.fromCharCode(97 + (n % 23));
  return Array.from({ length: count }, (_, i) => ({ page: i + 1, text: Array.from({ length: 120 }, word).join(" ") }));
}
const identity = (n: number) => `fnv1a64:000000000000000${n}:100`;
const doc = (path: string, text: { page: number; text: string }[], title?: string) => ({ path, identity: files.get(path)!, totalPages: text.length, pages: text, title });
type Doc = ReturnType<typeof doc>;
const said = (id: string, role: "user" | "assistant" = "user"): UIMessage => ({ id, role, parts: [{ type: "text", text: id }] });
const mark = (path: string, text: string) => addMark(path, { page: 1, rects: [{ x: 1, y: 2, width: 3, height: 4 }], text, stamp: "s" });
const flush = () => Promise.all([flushMarks(), flushFindings(), flushDrafts()]);

/** As the workbench opens one: the stores are asked at once, its text is there later. */
async function open(d: Doc, meanwhile: () => void = () => {}, leave?: () => Promise<void>) {
  checkRecord(d.path, d.identity);
  const stores = Promise.all([loadChat(d.path, d.identity), loadMarks(d.path, d.identity, "s"), loadFindings(d.path, d.identity, "s"), loadDrafts(d.path, d.identity)]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  meanwhile();
  const another = await settleRecord(d, leave);
  const [chat] = await stores;
  // What was not saved yet was given back at once, and is parked since: read again, as the workbench does.
  if (another) await Promise.all([loadMarks(d.path, d.identity, "s"), loadFindings(d.path, d.identity, "s")]);
  recordOpened(d);
  return { another, chat: chat.map((m) => m.id) };
}
/** The app is closed and started. */
async function restart() {
  await flush();
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetDraftsForTests();
  __resetDocumentRecordForTests();
}
const text1 = pages(1);
const text2 = pages(2);

async function keptOfFirst(path = "/a.pdf", text = text1) {
  files.set(path, identity(1));
  const first = doc(path, text);
  await open(first);
  mark(path, text[0]!.text.split(" ").slice(0, 20).join(" "));
  addFinding(path, { pages: [1], claim: "of the first", body: "the whole answer", stamp: "s", author: "reader" });
  setDraft(path, "ask", "unsent of the first");
  await saveChat(path, [said("q1"), said("a1", "assistant")], identity(1));
  await flush();
  await recordKept(path);
  await vi.waitFor(() => expect(disk.files.get("document-texts.json")).toContain(identity(1)));
  await restart();
}
const everything = (path: string) => ({ marks: getMarks(path).length, claims: getFindings(path).map((f) => f.claim), bodies: getFindings(path).map((f) => f.body), ask: draftOf(path, "ask") });
const ALL = { marks: 1, claims: ["of the first"], bodies: ["the whole answer"], ask: "unsent of the first" };
const NOTHING = { marks: 0, claims: [], bodies: [], ask: undefined };

beforeEach(() => {
  disk.allowWrites();
  disk.reset();
  files.clear();
  setMemoryOnly("/a.pdf", false);
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetDraftsForTests();
  __resetDocumentRecordForTests();
});

describe("another document saved under the same name", () => {
  it("opens with nothing of the one before, which is asked about, and goes back to its own file", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(2));
    const second = doc("/a.pdf", text2);
    expect(await open(second, () => void mark("/a.pdf", "drawn at once"))).toEqual({ another: true, chat: [] });
    expect(getMarks("/a.pdf").map((m) => m.text)).toEqual(["drawn at once"]);
    expect(getFindings("/a.pdf")).toEqual([]);
    expect(draftOf("/a.pdf", "ask")).toBeUndefined();
    expect(await replacedRecord("/a.pdf")).toMatchObject({ kind: "replaced", name: "a.pdf", marks: 1, findings: 1, questions: 1 });
    await saveChat("/a.pdf", [said("q2")], identity(2));
    await restart();
    // Still asked, and still apart, after a restart.
    expect(await open(second)).toEqual({ another: false, chat: ["q2"] });
    const asked = (await replacedRecord("/a.pdf"))!;
    await declineRecord(asked, second);
    expect(await replacedRecord("/a.pdf")).toBeNull();
    await restart();
    files.set("/old.pdf", identity(1));
    expect((await open(doc("/old.pdf", text1))).chat).toEqual(["q1", "a1"]);
    expect(everything("/old.pdf")).toEqual(ALL);
    await restart();
    expect((await open(second)).chat).toEqual(["q2"]);
    expect(getMarks("/a.pdf").map((m) => m.text)).toEqual(["drawn at once"]);
  });

  it.each(["has words of its own", "has nothing"])("is back whole when its file is back while the app is open, and the other %s", async (other) => {
    await keptOfFirst();
    files.set("/a.pdf", identity(2));
    const second = doc("/a.pdf", text2);
    await open(second);
    if (other === "has words of its own") {
      await saveChat("/a.pdf", [said("q2")], identity(2));
      mark("/a.pdf", "of the second");
      setDraft("/a.pdf", "ask", "unsent of the second");
      await recordKept("/a.pdf");
    }
    await flush();
    files.set("/a.pdf", identity(1));
    expect((await open(doc("/a.pdf", text1))).chat).toEqual(["q1", "a1"]);
    expect(everything("/a.pdf")).toEqual(ALL);
    if (other === "has nothing") return;
    // Its text is remembered a moment after it is open.
    await vi.waitFor(() => expect(disk.peek<{ docs: { path: string; identity: string }[] }>("document-texts.json")!.docs).toContainEqual(expect.objectContaining({ path: "/a.pdf", identity: identity(1) })));
    files.set("/a.pdf", identity(2));
    expect((await open(second)).chat).toEqual(["q2"]);
    expect(everything("/a.pdf")).toEqual({ marks: 1, claims: [], bodies: [], ask: "unsent of the second" });
  });

  it("keeps them when the reader says so, with what was added since", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(2));
    const second = doc("/a.pdf", text2);
    await open(second);
    mark("/a.pdf", "new");
    await saveChat("/a.pdf", [said("q2")], identity(2));
    expect(await takeRecord((await replacedRecord("/a.pdf"))!, second)).toBe(true);
    await restart();
    expect((await open(second)).chat).toEqual(["q1", "a1", "q2"]);
    expect(everything("/a.pdf")).toEqual({ ...ALL, marks: 2 });
    expect(await replacedRecord("/a.pdf")).toBeNull();
  });

  it("is seen when the file is read again while it is open", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(1));
    await open(doc("/a.pdf", text1));
    mark("/a.pdf", "not written yet");
    files.set("/a.pdf", identity(2));
    const leave = vi.fn(async () => saveChat("/a.pdf", [said("q1"), said("a1", "assistant"), said("late")], identity(1)));
    expect(await open(doc("/a.pdf", text2), undefined, leave)).toEqual({ another: true, chat: [] });
    expect(everything("/a.pdf")).toEqual(NOTHING);
    expect(await replacedRecord("/a.pdf")).toMatchObject({ marks: 2, questions: 2 });
  });

  it.each([
    ["a small edit", text1.map((p, i) => (i === 0 ? { ...p, text: `${p.text} and one more sentence` } : p)), false],
    ["a watermark", text1.map((p) => ({ ...p, text: `CONFIDENTIAL DRAFT ${p.text} CONFIDENTIAL DRAFT` })), false],
    ["pages appended", [...text1, ...pages(3, 30)], false],
    ["pages put before", [...pages(3, 30), ...text1], false],
    ["one page kept of four", [text1[2]!, ...pages(3, 3)], true],
    ["no text any more", text1.map((p) => ({ ...p, text: "" })), false],
    ["text on one page in ten", [...text2.slice(0, 1), ...Array.from({ length: 9 }, () => ({ page: 2, text: "" }))], true],
    ["recognised anew, a letter in twenty wrong", text1.map((p) => ({ ...p, text: [...p.text].map((c, i) => (i % 20 === 5 && c !== " " ? "x" : c)).join("") })), true],
    ["a broken text layer", text1.map((p) => ({ ...p, text: "ﬀ � q1 7z §§ x % ¤ bq 9 ".repeat(40) })), false],
  ])("has its record where it was after %s, and asks whether that is right where it cannot tell (62.0)", async (_, text, asks) => {
    await keptOfFirst();
    files.set("/a.pdf", identity(3));
    expect(await open(doc("/a.pdf", text))).toEqual({ another: false, chat: ["q1", "a1"] });
    expect(everything("/a.pdf")).toEqual(ALL);
    expect((await replacedRecord("/a.pdf"))?.kind).toBe(asks ? "changed" : undefined);
  });

  it("loses nothing when it cannot be written", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(2));
    const before = new Map(disk.files);
    disk.failWrites();
    expect(await open(doc("/a.pdf", text2))).toEqual({ another: false, chat: ["q1", "a1"] });
    for (const name of ["marks.json", "findings.json", "pagewise-v3-chats.json"]) expect(disk.files.get(name)).toBe(before.get(name));
    disk.allowWrites();
    await restart();
    expect(await open(doc("/a.pdf", text2))).toEqual({ another: true, chat: [] });
    expect(await replacedRecord("/a.pdf")).toMatchObject({ marks: 1, findings: 1, questions: 1 });
  });
});

describe("a file that may be another, or the same edited (62.0)", () => {
  const some = (share: number) => text1.map((p, i) => ({ ...p, text: [...p.text.split(" ").slice(0, 120 * share), ...pages(9)[i]!.text.split(" ").slice(120 * share)].join(" ") }));
  const then = async (text: { page: number; text: string }[]) => {
    files.set("/a.pdf", identity(3));
    const d = doc("/a.pdf", text);
    await open(d);
    return d;
  };

  it.each([
    ["next year's edition of it", some(0.9)],
    ["another manual of one maker", some(0.1)],
    ["another contract on one page", [{ page: 1, text: "A short note between two others, about the same thing." }]],
    ["a scan of more pages", Array.from({ length: 9 }, (_, i) => ({ page: i + 1, text: "" }))],
  ])("is asked about, and what there was is in place meanwhile: %s", async (_, text) => {
    await keptOfFirst();
    const now = await then(text);
    expect(everything("/a.pdf")).toEqual(ALL);
    expect(await replacedRecord("/a.pdf")).toEqual({ kind: "changed", from: "/a.pdf", name: "a.pdf", marks: 1, findings: 1, questions: 1 });
    // Not answered: asked again, and what it was compared with is not written over.
    mark("/a.pdf", "added since");
    await recordKept("/a.pdf");
    await restart();
    await open(now);
    expect(await replacedRecord("/a.pdf")).toMatchObject({ kind: "changed", marks: 2 });
  });

  it("is this one when the reader says so, and is not asked about again", async () => {
    await keptOfFirst();
    const now = await then(some(0.9));
    expect(await takeRecord((await replacedRecord("/a.pdf"))!, now)).toBe(true);
    await restart();
    expect((await open(now)).chat).toEqual(["q1", "a1"]);
    expect(everything("/a.pdf")).toEqual(ALL);
    expect(await replacedRecord("/a.pdf")).toBeNull();
  });

  it("begins anew when the reader says so, and the other has its own when its file is back", async () => {
    await keptOfFirst();
    const now = await then(some(0.9));
    await declineRecord((await replacedRecord("/a.pdf"))!, now);
    await Promise.all([loadMarks("/a.pdf", identity(3), "s"), loadFindings("/a.pdf", identity(3), "s")]);
    expect(everything("/a.pdf")).toEqual(NOTHING);
    expect(await replacedRecord("/a.pdf")).toBeNull();
    mark("/a.pdf", "of the new one");
    await restart();
    expect((await open(now)).chat).toEqual([]);
    expect(getMarks("/a.pdf").map((m) => m.text)).toEqual(["of the new one"]);
    expect(await replacedRecord("/a.pdf")).toBeNull();
    await restart();
    files.set("/old.pdf", identity(1));
    expect((await open(doc("/old.pdf", text1))).chat).toEqual(["q1", "a1"]);
    expect(everything("/old.pdf")).toEqual(ALL);
  });

  it("is not asked about while it is open and saved again", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(3));
    const now = doc("/a.pdf", some(0.9));
    checkRecord(now.path, now.identity);
    expect(await settleRecord(now, undefined, true)).toBe(false);
    expect(await replacedRecord("/a.pdf")).toBeNull();
  });
});

describe("a record that is parked with trouble", () => {
  it("is asked about where one store could not be written, and the rest follows at the next opening", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(2));
    const { write } = disk;
    disk.write = async (name, text) => {
      if (name === "findings.json") throw new Error("disk full");
      return write(name, text);
    };
    const second = doc("/a.pdf", text2);
    expect(await open(second)).toEqual({ another: true, chat: [] });
    expect(getMarks("/a.pdf")).toEqual([]);
    expect(draftOf("/a.pdf", "ask")).toBeUndefined();
    expect(await replacedRecord("/a.pdf")).toMatchObject({ marks: 1, findings: 0, questions: 1 });
    mark("/a.pdf", "of the second");
    setDraft("/a.pdf", "ask", "typed in the second");
    await saveChat("/a.pdf", [said("q2")], identity(2));
    await flush();
    // Opened again while it still cannot be written.
    __resetDocumentRecordForTests();
    await open(second);
    await recordKept("/a.pdf");
    disk.write = write;
    await restart();
    // What the second has of its own since stays its own, and takes the place of nothing.
    expect((await open(second)).chat).toEqual(["q2"]);
    expect(everything("/a.pdf")).toEqual({ marks: 1, claims: [], bodies: [], ask: "typed in the second" });
    expect(await replacedRecord("/a.pdf")).toMatchObject({ marks: 1, findings: 1, questions: 1 });
    await restart();
    files.set("/old.pdf", identity(1));
    expect((await open(doc("/old.pdf", text1))).chat).toEqual(["q1", "a1"]);
    expect(everything("/old.pdf")).toEqual(ALL);
  });

  it("moves a checklist that could not be written the first time", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(1));
    await open(doc("/a.pdf", text1));
    startChecklistTask("/a.pdf", BUILTIN_PLAYBOOKS[0]!, "en");
    await vi.waitFor(() => expect(disk.files.get("reader-context.json")).toContain("/a.pdf"));
    files.set("/a.pdf", identity(2));
    const { write } = disk;
    let refused = 0;
    disk.write = async (name, text) => {
      if (name === "reader-context.json" && refused++ === 0) throw new Error("disk full");
      return write(name, text);
    };
    await open(doc("/a.pdf", text2));
    disk.write = write;
    expect(refused).toBeGreaterThan(1);
    const kept = disk.peek<{ checklistTasks: { path: string }[] }>("reader-context.json")!.checklistTasks;
    expect(kept.map((t) => t.path)).toEqual([expect.stringContaining("pagewise-parked:")]);
  });

  it("takes what was added while it could not be read, and does not wait for itself", async () => {
    await keptOfFirst();
    const { read } = disk;
    let held = true;
    disk.read = async (name) => {
      if (held && name === "marks.json") throw new Error("os error 32");
      return read(name);
    };
    files.set("/a.pdf", identity(1));
    await open(doc("/a.pdf", text1));
    mark("/a.pdf", "added unread");
    held = false;
    files.set("/a.pdf", identity(2));
    const second = doc("/a.pdf", text2);
    expect(await open(second, () => void mark("/a.pdf", "of the second"))).toEqual({ another: true, chat: [] });
    disk.read = read;
    expect(getMarks("/a.pdf").map((m) => m.text)).toEqual(["of the second"]);
    expect(await replacedRecord("/a.pdf")).toMatchObject({ marks: 2 });
    await restart();
    await open(second);
    expect(getMarks("/a.pdf").map((m) => m.text)).toEqual(["of the second"]);
    await takeRecord((await replacedRecord("/a.pdf"))!, second);
    expect(getMarks("/a.pdf").map((m) => m.text)).toContain("added unread");
  });
});

describe("a document edited and moved while the app was closed", () => {
  const edited = text1.map((p, i) => (i === 1 ? { ...p, text: pages(5, 1)[0]!.text } : p));
  const moved = () => {
    files.delete("/a.pdf");
    files.set("/filed.pdf", identity(4));
    return doc("/filed.pdf", edited);
  };

  it("is offered the record of the file that is gone, and has it when the reader says so", async () => {
    await keptOfFirst();
    const now = moved();
    expect((await open(now)).chat).toEqual([]);
    const found = (await lostRecord(now))!;
    expect(found).toEqual({ kind: "lost", from: "/a.pdf", name: "a.pdf", marks: 1, findings: 1, questions: 1 });
    // Nothing is done by itself.
    expect(everything("/filed.pdf")).toEqual(NOTHING);
    disk.failWrites();
    const before = new Map(disk.files);
    expect(await takeRecord(found, now)).toBe(false);
    expect(disk.files).toEqual(before);
    disk.allowWrites();
    expect(await takeRecord(found, now)).toBe(true);
    await restart();
    expect((await open(now)).chat).toEqual(["q1", "a1"]);
    expect(everything("/filed.pdf")).toEqual(ALL);
    expect(disk.files.get("marks.json")).not.toContain("/a.pdf");
  });

  it("is not offered it again once the reader said no, and it stays", async () => {
    await keptOfFirst();
    const now = moved();
    await open(now);
    await declineRecord((await lostRecord(now))!, now);
    expect(await lostRecord(now)).toBeNull();
    expect(disk.files.get("marks.json")).toContain("/a.pdf");
  });

  it("is offered nothing of a file that is there, of another text, or when it has something of its own", async () => {
    await keptOfFirst();
    const now = moved();
    files.set("/a.pdf", identity(1));
    await open(now);
    expect(await lostRecord(now)).toBeNull();
    files.delete("/a.pdf");
    files.set("/other.pdf", identity(5));
    const other = doc("/other.pdf", text2);
    await open(other);
    expect(await lostRecord(other)).toBeNull();
    mark("/filed.pdf", "its own");
    expect(await lostRecord(now)).toBeNull();
  });

  it("is known by what was marked in it when the record is from before 61.0", async () => {
    await keptOfFirst();
    disk.files.delete("document-texts.json");
    const kept = new Map(disk.files);
    disk.reset();
    for (const [name, text] of kept) disk.files.set(name, text);
    const now = moved();
    await open(now);
    expect(await lostRecord(now)).toMatchObject({ from: "/a.pdf", marks: 1 });
    files.set("/other.pdf", identity(5));
    const other = doc("/other.pdf", text2);
    await open(other);
    expect(await lostRecord(other)).toBeNull();
  });

  it("writes nothing of an encrypted document's text", async () => {
    setMemoryOnly("/a.pdf", true);
    files.set("/a.pdf", identity(1));
    await open(doc("/a.pdf", text1));
    mark("/a.pdf", "kept");
    await recordKept("/a.pdf");
    await flush();
    expect(disk.peek<{ docs: unknown[] }>("document-texts.json")?.docs ?? []).toEqual([]);
  });
});

// Last: the stores of this file stay in the middle of a write.
describe("a record being parked", () => {
  it("is moved to the end when the app was killed on the way", async () => {
    await keptOfFirst();
    files.set("/a.pdf", identity(2));
    // All it writes before the record's turn.
    const { write } = disk;
    disk.write = async (name, text) => (name === "findings.json" ? new Promise<void>(() => {}) : write(name, text));
    void open(doc("/a.pdf", text2));
    await vi.waitFor(() => expect(disk.files.get("marks.json")).toContain("pagewise-parked:"));
    const killed = new Map(disk.files);
    disk.write = write;
    disk.reset();
    for (const [name, text] of killed) disk.files.set(name, text);
    for (const reset of [__resetMarkStoreForTests, __resetFindingStoreForTests, __resetDraftsForTests, __resetDocumentRecordForTests]) reset();
    vi.resetModules();
    const again = await import("./document-record");
    const findings = await import("./finding-store");
    const drafts = await import("./drafts");
    again.checkRecord("/a.pdf", identity(2));
    await Promise.all([findings.loadFindings("/a.pdf", identity(2), "s"), drafts.loadDrafts("/a.pdf", identity(2))]);
    expect(findings.getFindings("/a.pdf")).toEqual([]);
    expect(drafts.draftOf("/a.pdf", "ask")).toBeUndefined();
    expect(await again.replacedRecord("/a.pdf")).toMatchObject({ marks: 1, findings: 1, questions: 1 });
  });
});
