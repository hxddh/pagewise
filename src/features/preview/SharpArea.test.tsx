// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageArea } from "../../lib/canvas-cap";

const draws: { area: PageArea; signal: AbortSignal; finish: (done: boolean) => void }[] = [];
vi.mock("../../lib/pdf", () => ({
  renderPageArea: (...a: unknown[]) =>
    new Promise<boolean>((finish) => draws.push({ area: a[5] as PageArea, signal: a[7] as AbortSignal, finish })),
}));
import { SharpArea } from "./SharpArea";

let scrolled = 0;
beforeEach(() => {
  vi.useFakeTimers();
  draws.length = 0;
  scrolled = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return (this.className === "pdf-scroller" ? new DOMRect(0, 0, 900, 600) : new DOMRect(0, -scrolled, 900, 20_000)) as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps one piece, of where the reader stands, and drops the one they left (56.0)", async () => {
  const { container, unmount } = render(
    <div className="pdf-scroller">
      <SharpArea path="/long.pdf" page={1} scale={1} width={900} height={20_000} quality="crisp" epoch={0} />
    </div>,
  );
  const scrollTo = (y: number) => {
    scrolled = y;
    fireEvent.scroll(container.querySelector(".pdf-scroller")!);
  };
  const still = () => act(() => vi.advanceTimersByTimeAsync(130));
  const pieces = () => [...container.querySelectorAll<HTMLElement>(".pdf-sharp-area")].map((p) => p.style.top);
  await still();
  await act(async () => draws[0]!.finish(true));
  expect(pieces()).toEqual(["0%"]);
  // Within what is drawn: nothing to do. While scrolling: nothing yet.
  scrollTo(100);
  await still();
  scrollTo(5000);
  await act(() => vi.advanceTimersByTimeAsync(60));
  expect(draws).toHaveLength(1);
  await still();
  expect(draws).toHaveLength(2);
  scrollTo(10_000);
  await still();
  expect(draws[1]!.signal.aborted).toBe(true);
  await act(async () => draws[1]!.finish(true));
  expect(pieces()).toEqual(["0%"]);
  await act(async () => draws[2]!.finish(true));
  expect(pieces()).toEqual(["49%"]);
  const canvas = container.querySelector("canvas")!;
  unmount();
  expect(canvas.width).toBe(0);
});
