// @isolate
/** A document whose drive is away is not gone: a copy opened elsewhere takes a copy of all of it, and the drive's keeps its own (60.0). */
import { beforeEach, expect, it, vi } from "vitest";
import { createDocumentFiles, useMemoryStoreBackend } from "./store-testkit";
import { __setStoreBackendForTests } from "./atomic-store";
import { __resetDraftsForTests, draftOf, flushDrafts, loadDrafts, setDraft } from "./drafts";
import { __resetFindingStoreForTests, addFinding, flushFindings, getFindings, loadFindings } from "./finding-store";
import { __resetMarkStoreForTests, addMark, flushMarks, getMarks, loadMarks, setMarkNote } from "./mark-store";
import { addRecentFile, placeOf, updateRecentProgress } from "./recent-files";
import { loadChat, saveChat } from "../chat/persist";

const rust = vi.hoisted(() => ({ files: undefined as unknown as ReturnType<typeof createDocumentFiles> }));
vi.mock("./runtime", async (original) => ({ ...(await original<object>()), isTauriRuntime: () => true }));
vi.mock("./invoke-cmd", () => ({
  invokeCmd: async (cmd: string, args: { path: string }) => (cmd === "record_file_cmd" ? rust.files.says(args) : undefined),
}));

const disk = useMemoryStoreBackend();
const DRIVE = "/Volumes/USB/";
const OLD = `${DRIVE}report.pdf`;
const NEW = "/Users/me/report.pdf";

async function restart(): Promise<void> {
  await Promise.all([flushMarks(), flushFindings(), flushDrafts()]);
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetDraftsForTests();
  __setStoreBackendForTests(disk);
}

/** The document opened, and what the reader then has. */
async function open(path: string) {
  await Promise.all([loadMarks(path, "id", "s"), loadFindings(path, "id", "s"), loadDrafts(path, "id")]);
  const messages = (await loadChat(path, "id")).map((m) => m.id);
  const place = (await placeOf(path, "id"))?.lastPage;
  await addRecentFile({ path, name: "report.pdf", kind: "pdf", identity: "id" });
  return { notes: getMarks(path).map((m) => m.note), record: getFindings(path).map((f) => [f.claim, f.body]), draft: draftOf(path, "ask"), messages, place };
}
const say = (path: string, ids: string[]) => saveChat(path, ids.map((id) => ({ id, role: "user", parts: [{ type: "text", text: id }] })) as never, "id");

const ALL = { notes: ["a note"], record: [["kept", "the whole answer"]], draft: "half a question", messages: ["q1"], place: 37 };
beforeEach(async () => {
  await restart();
  disk.reset();
  rust.files = createDocumentFiles();
  rust.files.put(OLD, "id");
  await open(OLD);
  addMark(OLD, { page: 1, rects: [{ x: 1, y: 2, width: 3, height: 4 }], text: "x", note: "a note", stamp: "s" });
  addFinding(OLD, { pages: [1], claim: "kept", body: "the whole answer", stamp: "s", author: "reader" });
  setDraft(OLD, "ask", "half a question");
  await say(OLD, ["q1"]);
  await updateRecentProgress(OLD, { lastPage: 37, identity: "id" });
  await restart();
});

it("gives a copy opened elsewhere all it has, and has it all when the drive is back", async () => {
  const plugIn = rust.files.unplug(DRIVE);
  rust.files.put(NEW, "id");
  expect(await open(NEW)).toEqual(ALL);
  // The two go their own ways from here.
  setMarkNote(NEW, getMarks(NEW)[0]!.id, "changed in the copy");
  setDraft(NEW, "ask", "");
  await say(NEW, ["q1", "q2"]);
  await updateRecentProgress(NEW, { lastPage: 50, identity: "id" });
  await restart();
  // What was sent from the copy does not come back to it.
  expect(await open(NEW)).toEqual({ ...ALL, notes: ["changed in the copy"], draft: undefined, messages: ["q1", "q2"], place: 50 });
  plugIn();
  await restart();
  expect(await open(OLD)).toEqual(ALL);
  await restart();
  expect(await open(NEW)).toMatchObject({ notes: ["changed in the copy"], messages: ["q1", "q2"], place: 50 });
});

it("still moves with its file when the drive is there, whatever its folder is called now", async () => {
  rust.files.put(`${DRIVE}other.pdf`, "other");
  rust.files.rename(OLD, `${DRIVE}2027/report.pdf`);
  expect(await open(`${DRIVE}2027/report.pdf`)).toEqual(ALL);
  await restart();
  expect(disk.files.get("marks.json")).not.toContain(OLD);
  expect(disk.files.get("findings.json")).not.toContain(OLD);
});
