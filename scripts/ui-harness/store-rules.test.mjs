// @vitest-environment jsdom
/**
 * The tests' disk and the harness's take the names Rust takes, and no others (59.0). Rust's own test is
 * `names_are_taken_as_the_shared_table_says` in store_io.rs, over the same cases.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createDocumentFiles, createMemoryStoreBackend } from "../../src/lib/store-testkit";
import { installTauriMock } from "./tauri-mock.mjs";

const { cases, dirs, files } = JSON.parse(readFileSync(join(import.meta.dirname, "../../src-tauri/store-rules.json"), "utf8"));

const testDisk = () => {
  const disk = createMemoryStoreBackend();
  return {
    put: (name, text) => disk.files.set(name, text),
    read: (n) => disk.read(n),
    write: (n) => disk.write(n, "{}"),
    remove: (n) => disk.remove([n]),
    setAside: (n) => disk.setAside(n),
    list: (d) => disk.list(d),
  };
};
const harnessDisk = () => {
  const seeded = Object.fromEntries(cases.map(({ name }) => [name, "{ damaged"]));
  installTauriMock({ files: seeded, doc: {} });
  const { invoke } = window.__TAURI_INTERNALS__;
  return {
    put: () => {},
    read: (name) => invoke("store_read_cmd", { name }),
    write: (name) => invoke("store_write_cmd", { name, contents: "{ damaged" }),
    remove: (name) => invoke("store_delete_cmd", { names: [name] }),
    setAside: (name) => invoke("store_set_aside_cmd", { name }),
    list: (dir) => invoke("store_list_cmd", { dir }),
  };
};

it.each([["the tests' disk", testDisk], ["the harness's", harnessDisk]])("%s takes what the shared table says", async (_, make) => {
  const disk = make();
  const done = (run) => Promise.resolve().then(run).then(() => true, () => false);
  for (const { name, may } of cases) {
    for (const what of ["read", "write", "setAside", "remove"]) {
      disk.put(name, "{ damaged");
      expect([what, name, await done(() => disk[what](name))]).toEqual([what, name, may.includes(what)]);
    }
  }
  for (const [dir, may] of Object.entries(dirs)) expect([dir, await done(() => disk.list(dir))]).toEqual([dir, may]);
  const kept = "chats/0f8b2c1e.json";
  await disk.write(kept);
  expect(await disk.list("chats")).toContain(kept);
});

it.each(files)("the tests' file system says what Rust does: $why", (c) => {
  const disk = createDocumentFiles(c.ignoresCase);
  for (const [name, content] of Object.entries(c.files)) disk.put(name, content);
  expect(disk.says({ path: c.old, openedAs: c.now, identity: c.content })).toBe(c.says);
});
