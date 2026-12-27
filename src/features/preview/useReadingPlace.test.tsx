// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { readingPlaceNow } from "../../lib/reading-place";
import { useReadingPlace } from "./useReadingPlace";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("says where on the page the view starts, once the scroll has stopped (54.0)", () => {
  vi.useFakeTimers();
  const onReadTo = vi.fn();
  function Pane() {
    const ref = useRef<HTMLDivElement>(null);
    useReadingPlace(ref, 2, onReadTo);
    return <div ref={ref}><div className="pdf-scroller"><div className="pdf-page-slot" data-page="2" /></div></div>;
  }
  const { container } = render(<Pane />);
  const slot = container.querySelector(".pdf-page-slot")!;
  Object.defineProperties(slot, { offsetTop: { value: 1000 }, offsetHeight: { value: 800 } });
  const scroller = container.querySelector(".pdf-scroller")!;
  const scrollTo = (top: number) => act(() => { scroller.scrollTop = top; scroller.dispatchEvent(new Event("scroll")); });
  scrollTo(1100);
  act(() => void vi.advanceTimersByTime(500));
  scrollTo(1200);
  act(() => void vi.advanceTimersByTime(500));
  expect(onReadTo).not.toHaveBeenCalled();
  // Asked before then: the document is being closed (55.0).
  expect(readingPlaceNow()).toEqual({ page: 2, topFraction: 0.25 });
  act(() => void vi.advanceTimersByTime(400));
  expect(onReadTo.mock.calls).toEqual([[{ page: 2, topFraction: 0.25 }]]);
  // The page before still shows above it.
  scrollTo(800);
  act(() => void vi.advanceTimersByTime(900));
  expect(onReadTo).toHaveBeenLastCalledWith({ page: 2, topFraction: -0.25 });
  cleanup();
  expect(readingPlaceNow()).toBeNull();
});
