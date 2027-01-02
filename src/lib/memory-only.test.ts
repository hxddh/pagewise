/** Text read from an encrypted PDF does not reach the disk in the plain: not its pages, nor what is made of them (59.0). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetIndexStoreForTests, flushIndexStore, loadIndexedPages, rememberIndexedPage } from "./index-store";
import { memoryOnly, setMemoryOnly } from "./memory-only";
import { __resetSectionMapsForTests, forgetStoredMap, MAX_SECTION_MAPS, saveSectionMap, sectionMapFor, storedMaps } from "./section-map-store";
import { useMemoryStoreBackend } from "./store-testkit";
import type { MappedSection } from "../document/section-map";
import { loadChat, saveChat } from "../chat/persist";
import { __setStoreBackendForTests } from "./atomic-store";
import { clearEncrypted } from "./clear-encrypted";
import { loadDocument } from "./load-document";

const rust = vi.hoisted(() => ({ preflight: null as object | null, kind: "pdf", encrypted: {} as Record<string, boolean>, asked: [] as unknown[][] }));
vi.mock("./invoke-cmd", () => ({
  invokeCmd: async (cmd: string, args: { files: { path: string; identity?: string }[] }) => {
    if (cmd !== "encrypted_files_cmd") throw new Error(cmd);
    rust.asked.push(...args.files.map((f) => [f.path, f.identity]));
    return args.files.map((f) => rust.encrypted[f.path] ?? null);
  },
}));
vi.mock("./runtime", async (original) => ({ ...(await original<object>()), isTauriRuntime: () => true }));
vi.mock("./preflight-document", () => ({ preflightDocument: async () => rust.preflight }));
vi.mock("./pdf", async (original) => ({ ...(await original<object>()), documentKind: async () => rust.kind }));
vi.mock("./file-stamp", () => ({ fileStamp: async () => "s" }));
vi.mock("./allowed-paths", () => ({ requireGrantedPath: async () => {} }));

const disk = useMemoryStoreBackend();
const LOCKED = "/w/locked.pdf";
const OPEN = "/w/open.pdf";
const SECRET = "The settlement is 4,200,000 and is not to be told";
const sections: MappedSection[] = [{ title: "Terms", from: 1, to: 2, summary: SECRET }];
/** What an answer keeps with it of the document's words (62.0). */
const BESIDE = { closest: { page: 1, quote: SECRET }, readOn: { tokens: 900, pages: "1-4", found: [{ page: 1, quote: SECRET }, { page: 3, quote: SECRET }] } };
const ASKED = { page: 1, selection: { page: 1, kind: "text", text: SECRET } };
const onDisk = () => [...disk.files.values()].join("\n");

const { remove, write } = disk;
function restart(): void {
  __resetIndexStoreForTests();
  __resetSectionMapsForTests();
  __setStoreBackendForTests(disk);
}

beforeEach(() => {
  disk.reset();
  disk.remove = remove;
  disk.write = write;
  restart();
  rust.asked = [];
  setMemoryOnly("/w/scan", false);
  setMemoryOnly(LOCKED, true);
  setMemoryOnly(OPEN, false);
});

async function readAll(path: string): Promise<void> {
  await loadIndexedPages(path, "s", `id ${path}`);
  rememberIndexedPage(path, "s", 3, 1, SECRET);
  await flushIndexStore();
  await saveSectionMap(path, `id ${path}`, "s", sections);
  const read = { type: "tool-read", toolCallId: "t", state: "output-available", input: { pages: "1" }, output: { pages: [{ page: 1, text: `# ${SECRET}\nmore of it` }] } };
  await saveChat(path, [{ id: "q", role: "user", parts: [{ type: "text", text: "What of this?" }], metadata: { asked: ASKED } }, { id: "m", role: "assistant", parts: [read, { type: "text", text: "It is on page 1." }], metadata: BESIDE }] as never, `id ${path}`);
}

describe("an encrypted document", () => {
  it("leaves no text of a page in the page cache, the section map or the conversation", async () => {
    await readAll(OPEN);
    // What is looked for is there for any other document, in each of the three.
    for (const name of ["index-cache.json", "section-maps.json", "chats/"]) expect([...disk.files].some(([n, text]) => n.startsWith(name) && text.includes("settlement"))).toBe(true);
    disk.reset();
    await readAll(LOCKED);
    expect(onDisk()).not.toContain("settlement");
    // The conversation still says what was read, and this session has the map.
    expect(onDisk()).toMatch(/\[Read page 1, \d+ chars — read again/);
    expect(sectionMapFor(LOCKED, `id ${LOCKED}`, "s")).toHaveLength(1);
  });

  it("keeps the pages of the passages found, which reading on goes by, and has what 59 to 61 kept of their words removed (62.0)", async () => {
    await readAll(LOCKED);
    const bare = [{ metadata: { asked: { page: 1, selection: { page: 1, kind: "text", text: "" } } } }, { metadata: { closest: { page: 1, quote: "" }, readOn: { tokens: 900, pages: "1-4", found: [{ page: 1 }, { page: 3 }] } } }];
    expect(await loadChat(LOCKED)).toMatchObject(bare);
    const [name, text] = [...disk.files].find(([n]) => n.startsWith("chats/"))!;
    disk.files.set(name, text.replace('"quote":""', `"quote":"${SECRET}"`));
    expect(onDisk()).toContain("settlement");
    restart();
    expect(await loadChat(LOCKED)).toMatchObject(bare);
    expect(onDisk()).not.toContain("settlement");
  });

  /** As 58 left it: written while nobody knew the document was encrypted. */
  async function leftBy58(): Promise<void> {
    setMemoryOnly(LOCKED, false);
    for (const path of [LOCKED, OPEN]) await readAll(path);
    // The conversation's backups hold it too, and are deleted with its file (`remove_side_file` in Rust).
    for (const [name, text] of [...disk.files]) if (name.startsWith("chats/")) disk.files.set(name.replace(".json", ".bak.json"), text);
    disk.remove = async (names) => {
      for (const n of names) disk.files.delete(n.replace(".json", ".bak.json"));
      return remove(names);
    };
    restart();
  }
  const secrets = () => [...disk.files].filter(([, text]) => text.includes("settlement")).map(([name]) => name.replace(/[0-9a-f-]{36}/, "id"));
  // Of the other document, all of it: it is not encrypted.
  const ofTheOther = ["chats/id.bak.json", "chats/id.json", "index-cache.json", "section-maps.json"];

  it("has what an earlier version wrote of it removed when it is opened", async () => {
    await leftBy58();
    rust.preflight = { kind: "pdf", stamp: "s", identity: `id ${LOCKED}`, encrypted: true };
    await loadDocument(LOCKED).catch(() => {});
    expect((await loadChat(LOCKED, `id ${LOCKED}`)).map((m) => m.id)).toEqual(["q", "m"]);
    expect(secrets().sort()).toEqual(ofTheOther);
    for (const cache of ["index-cache.json", "section-maps.json"]) expect(disk.files.get(cache)).not.toContain(LOCKED);
  });

  it("has it removed once without being opened, and is asked about once", async () => {
    await leftBy58();
    rust.encrypted = { [LOCKED]: true, [OPEN]: false };
    await clearEncrypted();
    expect(secrets().sort()).toEqual(ofTheOther);
    expect(rust.asked.sort()).toEqual([[LOCKED, `id ${LOCKED}`], [OPEN, `id ${OPEN}`]]);
    restart();
    await clearEncrypted();
    expect(rust.asked).toHaveLength(2);
    // The conversation is whole but for that.
    expect((await loadChat(LOCKED, `id ${LOCKED}`)).map((m) => m.id)).toEqual(["q", "m"]);
  });

  it("has it removed from a cache that was damaged and begun again, and again when the note of that is lost (60.0)", async () => {
    const begunAgain = () => {
      for (const name of ["index-cache.json.damaged", "index-cache.json.damaged.1", "section-maps.json.damaged"]) disk.files.set(name, `{ "half": "${SECRET}`);
    };
    begunAgain();
    await clearEncrypted();
    expect(secrets()).toEqual([]);
    begunAgain();
    disk.files.delete("reader-context.json");
    restart();
    await clearEncrypted();
    expect(secrets()).toEqual([]);
  });

  it.each(["index-cache.json", "section-maps.json", "chats/"])("is tried again at the next start when %s could not be written", async (name) => {
    await leftBy58();
    rust.encrypted = { [LOCKED]: true, [OPEN]: false };
    disk.write = async (n, text) => (n.startsWith(name) ? Promise.reject(new Error("disk full")) : write(n, text));
    await clearEncrypted();
    disk.write = write;
    restart();
    await clearEncrypted();
    expect(rust.asked.length).toBeGreaterThan(2);
    expect(secrets().sort()).toEqual(ofTheOther);
    for (const cache of ["index-cache.json", "section-maps.json"]) expect(disk.files.get(cache)).not.toContain(LOCKED);
  });

  it.each(["opened", "left closed"])("has the backups of a conversation removed that no longer has the page itself: %s", async (how) => {
    await leftBy58();
    // Asked again since: only the backups have what was read.
    for (const name of [...disk.files.keys()]) if (/^chats\/[^.]+\.json$/.test(name)) disk.files.set(name, JSON.stringify([{ id: "m", role: "assistant", parts: [{ type: "text", text: "It is on page 1." }] }]));
    rust.encrypted = { [LOCKED]: true, [OPEN]: false };
    if (how === "opened") {
      setMemoryOnly(LOCKED, true);
      await loadChat(LOCKED, `id ${LOCKED}`);
    } else await clearEncrypted();
    expect(secrets().filter((name) => name.startsWith("chats/"))).toEqual(["chats/id.bak.json"]);
    // Once: it keeps its file, and its backups, from then on.
    const names = () => [...disk.files.keys()].filter((name) => name.startsWith("chats/")).sort();
    const before = names();
    setMemoryOnly(LOCKED, true);
    restart();
    expect((await loadChat(LOCKED, `id ${LOCKED}`)).map((m) => m.id)).toEqual(["m"]);
    expect(names()).toEqual(before);
  });

  it("removes the conversation's old file at the next start when it could not be, wherever the document is by then", async () => {
    await leftBy58();
    rust.encrypted = { [LOCKED]: true, [OPEN]: false };
    const { remove: works } = disk;
    disk.remove = async () => Promise.reject(new Error("in use"));
    await clearEncrypted();
    disk.remove = works;
    rust.encrypted = {};
    restart();
    await clearEncrypted();
    expect(secrets().sort()).toEqual(ofTheOther);
    expect((await loadChat(LOCKED, `id ${LOCKED}`)).map((m) => m.id)).toEqual(["q", "m"]);
    expect(disk.files.get("pagewise-v3-chats.json")).not.toContain("replaces");
  });

  it("takes no other document's section map when it has none", async () => {
    for (let n = 0; n < MAX_SECTION_MAPS; n += 1) await saveSectionMap(`/w/${n}.pdf`, `id ${n}`, "s", sections);
    await forgetStoredMap(LOCKED, `id ${LOCKED}`);
    expect(await storedMaps()).toHaveLength(MAX_SECTION_MAPS);
    await forgetStoredMap("/w/3.pdf", "id 3");
    expect(await storedMaps()).toHaveLength(MAX_SECTION_MAPS - 1);
  });

  it("keeps what is of a file Rust cannot say it of", async () => {
    await leftBy58();
    rust.encrypted = {};
    await clearEncrypted();
    expect(disk.files.get("index-cache.json")).toContain(LOCKED);
  });
});

/** A page a vision model read is paid for: any other document keeps it (59.0). */
describe("a document that is not encrypted", () => {
  const PATH = "/w/scan";
  it.each([
    ["a PDF", "pdf", true],
    ["an image", "image", true],
    ["an image Rust did not answer for", "image", false],
  ])("has the pages read by a vision model when it is opened again: %s", async (_, kind, answers) => {
    rust.kind = kind;
    rust.preflight = answers ? { kind, stamp: "s", identity: "fnv1a64:1", encrypted: false } : null;
    await loadDocument(PATH).catch(() => {});
    rememberIndexedPage(PATH, "s", 1, 1, SECRET);
    await flushIndexStore();
    restart();
    await loadDocument(PATH).catch(() => {});
    expect((await loadIndexedPages(PATH, "s", "fnv1a64:1")).map((p) => p.text)).toEqual([SECRET]);
  });

  it("keeps the ones it has, and adds none, when Rust did not answer for a PDF", async () => {
    await loadIndexedPages(PATH, "s");
    rememberIndexedPage(PATH, "s", 2, 1, SECRET);
    await flushIndexStore();
    rust.kind = "pdf";
    rust.preflight = null;
    await loadDocument(PATH).catch(() => {});
    expect(memoryOnly(PATH)).toBe(true);
    rememberIndexedPage(PATH, "s", 2, 2, SECRET);
    await flushIndexStore();
    expect((await loadIndexedPages(PATH, "s")).map((p) => p.page)).toEqual([1]);
  });
});
