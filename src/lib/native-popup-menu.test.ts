import { afterEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({
  items: [] as Array<{ id: string; text: string; accelerator?: string; action?: () => void }>,
  at: null as unknown,
  tauri: true,
  closed: [] as string[],
  failItem: null as string | null,
  failPopup: false,
}));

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
  MenuItem: {
    new: async (opts: (typeof shown.items)[number]) => {
      if (shown.failItem && opts.id.startsWith(`${shown.failItem}#`)) throw new Error("no item");
      return { ...opts, close: async () => void shown.closed.push(opts.id) };
    },
  },
  Menu: {
    new: async ({ items }: { items: typeof shown.items }) => ({
      popup: async (at: unknown) => {
        if (shown.failPopup) throw new Error("no popup");
        shown.items = items;
        shown.at = at;
      },
      close: async () => void shown.closed.push("menu"),
    }),
  },
}));

const { popupMenu } = await import("./native-popup-menu");

afterEach(() => {
  shown.items = [];
  shown.at = null;
  shown.tauri = true;
  shown.closed = [];
  shown.failItem = null;
  shown.failPopup = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("when the menu's items are released (47.0.1, review §3.1-4)", () => {
  const platform = (p: string) => vi.stubGlobal("navigator", { platform: p, userAgent: p });
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("on Linux keeps an open GTK menu's items past five seconds, until the next menu", async () => {
    platform("Linux x86_64");
    vi.useFakeTimers();
    const run = vi.fn();
    await popupMenu([{ id: "copy", label: "Copy", run }], { x: 0, y: 0 });
    const first = shown.items[0]!;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown.closed).toEqual([]);
    first.action!();
    expect(run).toHaveBeenCalledOnce();
    // Chosen: released after the action's turn.
    await flush();
    expect(shown.closed.sort()).toEqual([first.id, "menu"].sort());
  });

  it("on Linux releases the last menu when the next one opens, or after the long fallback", async () => {
    platform("Linux x86_64");
    vi.useFakeTimers();
    await popupMenu([{ id: "a", label: "A", run: () => {} }], { x: 0, y: 0 });
    const a = shown.items[0]!.id;
    await popupMenu([{ id: "b", label: "B", run: () => {} }], { x: 0, y: 0 });
    const b = shown.items[0]!.id;
    expect(shown.closed).toContain(a);
    expect(shown.closed).not.toContain(b);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(shown.closed).toContain(b);
  });

  it("on macOS and Windows, where the popup blocks until closed, releases after five seconds", async () => {
    platform("MacIntel");
    vi.useFakeTimers();
    await popupMenu([{ id: "a", label: "A", run: () => {} }], { x: 0, y: 0 });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(shown.closed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(shown.closed).toHaveLength(2);
  });

  it("closes what it made and says false when an item or the popup fails, so the caller can show its own", async () => {
    shown.failItem = "b";
    const ok = await popupMenu(
      [
        { id: "a", label: "A", run: () => {} },
        { id: "b", label: "B", run: () => {} },
      ],
      { x: 0, y: 0 },
    );
    expect(ok).toBe(false);
    expect(shown.closed.map((id) => id.replace(/#\d+$/, ""))).toEqual(["a"]);
    shown.failItem = null;
    shown.closed = [];
    shown.failPopup = true;
    expect(await popupMenu([{ id: "a", label: "A", run: () => {} }], { x: 0, y: 0 })).toBe(false);
    expect(shown.closed.map((id) => id.replace(/#\d+$/, "")).sort()).toEqual(["a", "menu"]);
  });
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
