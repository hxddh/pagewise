// @isolate
/** A damaged settings, models or drafts file, and since 60.0 a list of recent files or what was read of scans, is moved aside, its bytes kept, and the change that met it is saved (59.0). */
import { beforeEach, expect, it } from "vitest";
import { __resetDraftsForTests, flushDrafts, setDraft } from "./drafts";
import { __resetIndexStoreForTests, flushIndexStore, loadIndexedPages, rememberIndexedPage } from "./index-store";
import { patchPreferences } from "./preferences";
import { addRecentFile, getRecentFiles } from "./recent-files";
import { saveSectionMap, storedMaps } from "./section-map-store";
import { useMemoryStoreBackend } from "./store-testkit";
import { updateModelConfig } from "../model/store";

const disk = useMemoryStoreBackend();
beforeEach(() => {
  disk.reset();
  __resetDraftsForTests();
  __resetIndexStoreForTests();
});

const change: Record<string, () => Promise<unknown>> = {
  "preferences.json": () => patchPreferences({ theme: "dark" }),
  "models.json": () => updateModelConfig((c) => ({ ...c, connections: [{ id: "c_first001", kind: "ollama", label: "Mine", baseURL: "http://localhost:11434/v1" }] })),
  "drafts.json": () => (setDraft("/a.pdf", "ask", "half a question"), flushDrafts()),
  "recent.json": async () => {
    await addRecentFile({ path: "/a.pdf", name: "a", kind: "pdf" });
    expect(await getRecentFiles()).toHaveLength(1);
  },
  "index-cache.json": async () => {
    rememberIndexedPage("/a.pdf", "s", 1, 1, "what was read of a scanned page, which is paid for once and kept");
    await flushIndexStore();
    expect(await loadIndexedPages("/a.pdf", "s")).toHaveLength(1);
  },
  "section-maps.json": async () => {
    await saveSectionMap("/a.pdf", "id", "s", [{ title: "Terms", from: 1, to: 2, summary: "x" }]);
    expect(await storedMaps()).toHaveLength(1);
  },
};

it.each(Object.keys(change))("%s: the damaged file is kept beside the new one, and one from before stays too", async (file) => {
  disk.files.set(`${file}.damaged`, "an earlier one");
  disk.files.set(file, '{ "half');
  await change[file]!();
  expect(disk.peek(file)).toBeTruthy();
  expect(disk.files.get(`${file}.damaged`)).toBe("an earlier one");
  expect(disk.files.get(`${file}.damaged.1`)).toBe('{ "half');
});
