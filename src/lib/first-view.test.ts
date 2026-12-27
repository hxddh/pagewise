// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sent: [] as Array<{ name: string; contents: string }>, theme: "system" }));
vi.mock("./invoke-cmd", () => ({ invokeCmd: async (_cmd: string, args: never) => void h.sent.push(args) }));
vi.mock("./preferences", () => ({ loadPreferences: async () => ({ theme: h.theme }) }));

/** A page `left` from the window's edge, in a view 1,200 wide and 752 high under a bar of 48. */
function opened(left: number, panel = 0) {
  document.body.innerHTML = `<div class="pdf-scroller"><div class="pdf-page-slot"></div></div>${panel ? `<div class="chat-column"></div>` : ""}`;
  const [scroller, page] = [".pdf-scroller", ".pdf-page-slot"].map((s) => document.querySelector<HTMLElement>(s)!);
  Object.defineProperty(scroller, "clientWidth", { value: 1185 - panel });
  Object.defineProperty(page, "offsetWidth", { value: 920 });
  scroller!.getBoundingClientRect = () => ({ left: 0, top: 48, right: 1200 - panel, bottom: 800, width: 1200 - panel }) as DOMRect;
  page!.getBoundingClientRect = () => ({ left }) as DOMRect;
  Object.assign(window, { innerWidth: 1200, innerHeight: 800 });
}

beforeEach(() => {
  vi.resetModules();
  h.sent.length = 0;
  localStorage.clear();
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

it("takes back what it told when the page is toned, and tells nothing when none was ever opened", async () => {
  const { noteFirstLayout, noteFirstView } = await import("./first-view");
  await noteFirstView();
  expect(told()).toBeNull();
  // Scrolled sideways: not where a page opens.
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

it("keeps what it knew through a launch that opens nothing, and tells the panel apart from the pages (55.0)", async () => {
  const first = await import("./first-view");
  opened(132.5 - 212.5, 425);
  first.noteFirstLayout();
  await first.noteFirstView();
  expect(told()).toMatchObject({ insets: [0, 48, 0, 0], scrollbar: 15, panel: [425, 1200] });
  expect(told().panelOpen).toBeUndefined();
  vi.resetModules();
  const next = await import("./first-view");
  document.body.innerHTML = "";
  localStorage.setItem("pagewise.agentOpen", "0");
  await next.noteFirstView();
  expect(told()).toMatchObject({ insets: [0, 48, 0, 0], panel: [425, 1200], panelOpen: false });
});

it("lets what stands beside the page wait for it, but not for ever (55.0)", async () => {
  vi.useFakeTimers();
  const { notePageShown, usePageShown } = await import("./first-view");
  const { renderHook, act } = await import("@testing-library/react");
  const early = renderHook(() => usePageShown());
  expect(early.result.current).toBe(false);
  act(() => notePageShown());
  expect(early.result.current).toBe(true);
  vi.resetModules();
  const other = await import("./first-view");
  const { renderHook: render2, act: act2 } = await import("@testing-library/react");
  const late = render2(() => other.usePageShown());
  act2(() => void vi.advanceTimersByTime(1000));
  expect(late.result.current).toBe(true);
  vi.useRealTimers();
});

it("says nothing where the system draws no page", async () => {
  delete document.documentElement.dataset.titlebar;
  const { noteFirstView } = await import("./first-view");
  await noteFirstView();
  expect(h.sent).toEqual([]);
});
