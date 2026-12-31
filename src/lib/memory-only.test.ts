/** Text read from an encrypted PDF does not reach the disk in the plain: not its pages, nor what is made of them (59.0). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetIndexStoreForTests, flushIndexStore, loadIndexedPages, rememberIndexedPage } from "./index-store";
import { memoryOnly, setMemoryOnly } from "./memory-only";
import { __resetSectionMapsForTests, loadSectionMap, saveSectionMap, sectionMapFor } from "./section-map-store";
import { useMemoryStoreBackend } from "./store-testkit";
import type { MappedSection } from "../document/section-map";
import { saveChat } from "../chat/persist";
import { loadDocument } from "./load-document";

const rust = vi.hoisted(() => ({ preflight: null as object | null }));
vi.mock("./runtime", async (original) => ({ ...(await original<object>()), isTauriRuntime: () => true }));
vi.mock("./preflight-document", () => ({ preflightDocument: async () => rust.preflight }));
vi.mock("./pdf", async (original) => ({ ...(await original<object>()), documentKind: async () => "image" }));
vi.mock("./file-stamp", () => ({ fileStamp: async () => "s" }));
vi.mock("./allowed-paths", () => ({ requireGrantedPath: async () => {} }));

const disk = useMemoryStoreBackend();
const LOCKED = "/w/locked.pdf";
const OPEN = "/w/open.pdf";
const SECRET = "The settlement is 4,200,000 and is not to be told";
const sections = [{ title: "Terms", level: 1, startPage: 1, endPage: 2, summary: SECRET }] as unknown as MappedSection[];
const onDisk = () => [...disk.files.values()].join("\n");

beforeEach(() => {
  disk.reset();
  __resetIndexStoreForTests();
  __resetSectionMapsForTests();
  setMemoryOnly(LOCKED, true);
  setMemoryOnly(OPEN, false);
});

async function readAll(path: string): Promise<void> {
  await loadIndexedPages(path, "s", `id ${path}`);
  rememberIndexedPage(path, "s", 3, 1, SECRET);
  await flushIndexStore();
  await saveSectionMap(path, `id ${path}`, "s", sections);
  const read = { type: "tool-read", toolCallId: "t", state: "output-available", input: { pages: "1" }, output: { pages: [{ page: 1, text: `# ${SECRET}\nmore of it` }] } };
  await saveChat(path, [{ id: "m", role: "assistant", parts: [read, { type: "text", text: "It is on page 1." }] }] as never, `id ${path}`);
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

  it("has what an earlier version wrote of it removed when it is opened", async () => {
    setMemoryOnly(LOCKED, false);
    await readAll(LOCKED);
    await readAll(OPEN);
    __resetIndexStoreForTests();
    __resetSectionMapsForTests();
    setMemoryOnly(LOCKED, true);
    expect(await loadIndexedPages(LOCKED, "s", `id ${LOCKED}`)).toEqual([]);
    expect(await loadSectionMap(LOCKED, `id ${LOCKED}`, "s")).toBeNull();
    for (const name of ["index-cache.json", "section-maps.json"]) {
      expect(disk.files.get(name)).not.toContain(LOCKED);
      expect(disk.files.get(name)).toContain(OPEN);
    }
  });

  it.each([
    ["encrypted", { encrypted: true }, true],
    ["plain", { encrypted: false }, false],
    ["not known", null, true],
  ])("is told by what opening it says: %s", async (_, says, expected) => {
    setMemoryOnly("/w/x.pdf", !expected);
    rust.preflight = says && { kind: "pdf", stamp: "s", identity: "fnv1a64:1", ...says };
    await loadDocument("/w/x.pdf").catch(() => {});
    expect(memoryOnly("/w/x.pdf")).toBe(expected);
  });
});
