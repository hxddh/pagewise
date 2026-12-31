// @isolate
/** A damaged settings, models or drafts file is moved aside, its bytes kept, and the change that met it is saved (59.0). */
import { beforeEach, expect, it } from "vitest";
import { __resetDraftsForTests, flushDrafts, setDraft } from "./drafts";
import { patchPreferences } from "./preferences";
import { useMemoryStoreBackend } from "./store-testkit";
import { updateModelConfig } from "../model/store";

const disk = useMemoryStoreBackend();
beforeEach(() => {
  disk.reset();
  __resetDraftsForTests();
});

const change: Record<string, () => Promise<unknown>> = {
  "preferences.json": () => patchPreferences({ theme: "dark" }),
  "models.json": () => updateModelConfig((c) => ({ ...c, connections: [{ id: "c_first001", kind: "ollama", label: "Mine", baseURL: "http://localhost:11434/v1" }] })),
  "drafts.json": () => (setDraft("/a.pdf", "ask", "half a question"), flushDrafts()),
};

it.each(Object.keys(change))("%s: the damaged file is kept beside the new one, and one from before stays too", async (file) => {
  disk.files.set(`${file}.damaged`, "an earlier one");
  disk.files.set(file, '{ "half');
  await change[file]!();
  expect(disk.peek(file)).toBeTruthy();
  expect(disk.files.get(`${file}.damaged`)).toBe("an earlier one");
  expect(disk.files.get(`${file}.damaged.1`)).toBe('{ "half');
});
