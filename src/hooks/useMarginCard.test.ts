// @vitest-environment jsdom
/** An answer read in the panel stays there when the panel closes (57.0). */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useMarginCard } from "./useMarginCard";

afterEach(cleanup);

const mount = () =>
  renderHook(({ path, read }: { path: string; read: boolean }) => useMarginCard(path, read), {
    initialProps: { path: "/a.pdf", read: false },
  });

describe("the answer's card on the page (57.0)", () => {
  it("does not come back once the panel has shown the answer", () => {
    const { result, rerender } = mount();
    act(() => result.current.cardForAnswer());
    expect(result.current.active).toBe(true);
    rerender({ path: "/a.pdf", read: true });
    rerender({ path: "/a.pdf", read: false });
    expect(result.current.active).toBe(false);
  });

  it("stays for an answer still being written when the panel closed", () => {
    const { result, rerender } = mount();
    act(() => result.current.cardForAnswer());
    // The panel was open, and the answer never whole in it: `readInPanel` stayed false.
    rerender({ path: "/a.pdf", read: false });
    expect(result.current.active).toBe(true);
  });

  it("stands for the answer whose citation was followed out of the panel", () => {
    const { result, rerender } = mount();
    rerender({ path: "/a.pdf", read: true });
    act(() => result.current.cardForFollowed("m1"));
    rerender({ path: "/a.pdf", read: false });
    expect(result.current).toMatchObject({ active: true, followedId: "m1" });
    act(() => result.current.dismissCard("m1"));
    expect(result.current.active).toBe(false);
  });
});
