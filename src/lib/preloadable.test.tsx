// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { Suspense, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preloadable } from "./preloadable";

afterEach(cleanup);

function Counter({ label }: { label: string }) {
  const [n, setN] = useState(0);
  return (
    <button type="button" onClick={() => setN(n + 1)}>
      {label} {n}
    </button>
  );
}

describe("preloadable", () => {
  it("renders without a fallback once preloaded", async () => {
    const load = vi.fn(async () => Counter);
    const View = preloadable(load);
    await View.preload();
    render(
      <Suspense fallback={<p>loading</p>}>
        <View label="page" />
      </Suspense>,
    );
    // Synchronously there: no Suspense fallback, so no 300 ms reveal throttle.
    expect(screen.queryByText("loading")).toBeNull();
    expect(screen.getByRole("button").textContent).toBe("page 0");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("suspends before the chunk is in, and keeps its state when the chunk arrives", async () => {
    let resolve!: (c: typeof Counter) => void;
    const View = preloadable(() => new Promise<typeof Counter>((r) => (resolve = r)));
    const { rerender } = render(
      <Suspense fallback={<p>loading</p>}>
        <View label="a" />
      </Suspense>,
    );
    expect(screen.getByText("loading")).toBeTruthy();
    await act(async () => resolve(Counter));
    act(() => screen.getByRole("button").click());
    expect(screen.getByRole("button").textContent).toBe("a 1");
    // The same mount stays on the lazy path: a re-render must not remount and reset it.
    rerender(
      <Suspense fallback={<p>loading</p>}>
        <View label="b" />
      </Suspense>,
    );
    expect(screen.getByRole("button").textContent).toBe("b 1");
  });

  it("retries a failed load", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(Counter);
    const View = preloadable(load);
    await expect(View.preload()).rejects.toThrow("offline");
    await View.preload();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
