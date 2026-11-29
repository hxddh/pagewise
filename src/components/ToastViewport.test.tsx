// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { ToastProvider, useToast, type ToastAction } from "../hooks/useToast";
import { ToastViewport } from "./ToastViewport";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(action: ToastAction) {
  let show!: ReturnType<typeof useToast>["showToast"];
  function Probe() {
    show = useToast().showToast;
    return <ToastViewport />;
  }
  render(
    <ToastProvider>
      <Probe />
    </ToastProvider>,
  );
  act(() => show("A newer version", "default", action));
}

describe("a toast that waits for the reader (v31.1)", () => {
  it("stays until acted on when it has to know it was dismissed", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    mount({ label: "Download", onClick: vi.fn(), onDismiss });
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("A newer version")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("toast.dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("A newer version")).toBeNull();
  });

  it("does not count acting on it as dismissing it", () => {
    const onClick = vi.fn();
    const onDismiss = vi.fn();
    mount({ label: "Download", onClick, onDismiss });
    fireEvent.click(screen.getByText("Download"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("still leaves on its own when it does not", () => {
    vi.useFakeTimers();
    mount({ label: "Undo", onClick: vi.fn() });
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.queryByText("A newer version")).toBeNull();
  });
});
