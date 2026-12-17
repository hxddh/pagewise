import { afterEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({ items: [] as Array<{ id: string; text: string; accelerator?: string; action?: () => void }>, at: null as unknown, tauri: true }));

vi.mock("./runtime", () => ({ isTauriRuntime: () => shown.tauri }));
vi.mock("@tauri-apps/api/dpi", () => ({
  LogicalPosition: class {
    x: number;
    y: number;
    constructor(x: number, y: number) {
      this.x = x;
      this.y = y;
    }
  },
}));
vi.mock("@tauri-apps/api/menu", () => ({
  MenuItem: { new: async (opts: (typeof shown.items)[number]) => ({ ...opts, close: async () => {} }) },
  Menu: {
    new: async ({ items }: { items: typeof shown.items }) => ({
      popup: async (at: unknown) => {
        shown.items = items;
        shown.at = at;
      },
      close: async () => {},
    }),
  },
}));

const { popupMenu } = await import("./native-popup-menu");

afterEach(() => {
  shown.items = [];
  shown.at = null;
  shown.tauri = true;
});

describe("the system's right-click menu (47.0)", () => {
  it("shows the items at the pointer, with their keys, and runs the one chosen", async () => {
    const run = vi.fn();
    expect(await popupMenu([{ id: "copy", label: "Copy", accelerator: "CmdOrCtrl+C", run }], { x: 12, y: 34 })).toBe(true);
    expect(shown.items.map((i) => [i.id.replace(/#\d+$/, ""), i.text, i.accelerator])).toEqual([["copy", "Copy", "CmdOrCtrl+C"]]);
    expect(shown.at).toEqual({ x: 12, y: 34 });
    shown.items[0]!.action!();
    expect(run).toHaveBeenCalledOnce();
  });

  it("gives each popup its own native ids, so a menu still being released cannot unregister the next one's actions (Codex on #248)", async () => {
    await popupMenu([{ id: "copy", label: "Copy", run: () => {} }], { x: 0, y: 0 });
    const first = shown.items[0]!.id;
    await popupMenu([{ id: "copy", label: "Copy", run: () => {} }], { x: 0, y: 0 });
    const second = shown.items[0]!.id;
    expect(first).not.toBe(second);
    expect([first, second].every((id) => id.startsWith("copy#"))).toBe(true);
  });

  it("shows nothing without a native shell or items", async () => {
    expect(await popupMenu([], { x: 0, y: 0 })).toBe(false);
    shown.tauri = false;
    expect(await popupMenu([{ id: "a", label: "A", run: () => {} }], { x: 0, y: 0 })).toBe(false);
    expect(shown.items).toEqual([]);
  });
});
