import { beforeEach, expect, it, vi } from "vitest";

/** `models.json` as Rust would give it; `held` while another program holds the file. */
const disk = vi.hoisted(() => ({ text: "", held: false, writes: [] as string[] }));
vi.mock("../lib/runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "store_read_cmd") {
      if (disk.held) throw new Error("The process cannot access the file because it is being used by another process.");
      return disk.text;
    }
    if (cmd === "store_write_cmd") disk.writes.push((disk.text = String(args.contents)));
    return null;
  },
}));

const connection = (id: string, label: string) => ({ id, kind: "ollama" as const, label, baseURL: "http://localhost:11434/v1" });

beforeEach(() => {
  disk.held = false;
  disk.writes = [];
});

/** Read as empty, and then written over with the one connection the reader set up again (53.0). */
it("keeps the connections in a file that could not be read when another is added", async () => {
  disk.text = JSON.stringify({ models: { version: 1, connections: [connection("c_first001", "First")], roles: { assistant: null, vision: "off", quick: null } } });
  const store = await import("./store");
  const seen = vi.fn();
  store.subscribeModelConfig(seen);
  disk.held = true;
  expect((await store.loadModelConfig()).connections).toEqual([]);
  const add = () => store.updateModelConfig((c) => ({ ...c, connections: [...c.connections, connection("c_second01", "Second")] }));
  await expect(add()).rejects.toThrow("could not be read");
  expect(disk.writes).toEqual([]);

  disk.held = false;
  expect((await store.loadModelConfig()).connections.map((c) => c.label)).toEqual(["First"]);
  expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ connections: [expect.objectContaining({ label: "First" })] }));
  await add();
  expect(disk.writes.at(-1)).toContain("First");
  expect(disk.writes.at(-1)).toContain("Second");
}, 10_000);
