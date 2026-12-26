// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sent: [] as Array<{ name: string; contents: string }>, theme: "system" }));
vi.mock("./invoke-cmd", () => ({ invokeCmd: async (_cmd: string, args: never) => void h.sent.push(args) }));
vi.mock("./preferences", () => ({ loadPreferences: async () => ({ theme: h.theme }) }));

/** A page `left` from the window's edge, in a view 1,200 wide and 752 high under a bar of 48. */
function opened(left: number) {
  document.body.innerHTML = `<div class="pdf-scroller"><div class="pdf-page-slot"></div></div>`;
  const [scroller, page] = [".pdf-scroller", ".pdf-page-slot"].map((s) => document.querySelector<HTMLElement>(s)!);
  Object.defineProperty(scroller, "clientWidth", { value: 1185 });
  Object.defineProperty(page, "offsetWidth", { value: 920 });
  scroller!.getBoundingClientRect = () => ({ left: 0, top: 48, right: 1200, bottom: 800, width: 1200 }) as DOMRect;
  page!.getBoundingClientRect = () => ({ left }) as DOMRect;
  Object.assign(window, { innerWidth: 1200, innerHeight: 800 });
}

beforeEach(() => {
  vi.resetModules();
  h.sent.length = 0;
  document.documentElement.dataset.titlebar = "overlay";
  document.documentElement.dataset.page = "white";
  HTMLCanvasElement.prototype.getContext = (() => ({ fillRect: () => {}, getImageData: () => ({ data: [1, 2, 3, 255] }) })) as never;
});

const told = () => JSON.parse(h.sent.at(-1)!.contents);

it("tells the next launch where the pages stand, and whose the appearance is", async () => {
  const { noteFirstLayout, noteFirstView } = await import("./first-view");
  opened(132.5);
  noteFirstLayout();
  await noteFirstView();
  expect(h.sent[0]!.name).toBe("first-view.json");
  expect(told()).toMatchObject({ insets: [0, 48, 0, 0], scrollbar: 15, ground: [1, 2, 3], dark: false, followsSystem: true });
});

it("takes back what it told when the page is toned, stands elsewhere, or none was opened", async () => {
  const { noteFirstLayout, noteFirstView } = await import("./first-view");
  await noteFirstView();
  expect(told()).toBeNull();
  opened(40);
  noteFirstLayout();
  await noteFirstView();
  expect(told()).toBeNull();
  vi.resetModules();
  const again = await import("./first-view");
  opened(132.5);
  again.noteFirstLayout();
  document.documentElement.dataset.page = "dim";
  await again.noteFirstView();
  expect(told()).toBeNull();
});

it("says nothing where the system draws no page", async () => {
  delete document.documentElement.dataset.titlebar;
  const { noteFirstView } = await import("./first-view");
  await noteFirstView();
  expect(h.sent).toEqual([]);
});
