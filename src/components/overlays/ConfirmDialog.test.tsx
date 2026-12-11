// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const tauri = { on: true };
const invokeCmd = vi.fn();
vi.mock("../../lib/runtime", () => ({ isTauriRuntime: () => tauri.on }));
vi.mock("../../lib/invoke-cmd", () => ({ invokeCmd: (...a: unknown[]) => invokeCmd(...a) }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const { ConfirmDialog } = await import("./ConfirmDialog");

afterEach(() => {
  cleanup();
  invokeCmd.mockReset();
  tauri.on = true;
});

const props = (over: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => ({
  open: true,
  message: "Clear this conversation?",
  confirmLabel: "Clear",
  danger: true,
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
  ...over,
});

describe("ConfirmDialog (45.0)", () => {
  it("asks through the system's alert in the app, and draws no card", async () => {
    invokeCmd.mockResolvedValue(true);
    const p = props();
    render(<ConfirmDialog {...p} />);
    await waitFor(() => expect(p.onConfirm).toHaveBeenCalledTimes(1));
    expect(invokeCmd).toHaveBeenCalledWith("confirm_native", {
      message: "Clear this conversation?",
      confirmLabel: "Clear",
      cancelLabel: "common.cancel",
      danger: true,
    });
    expect(screen.queryByText("Clear this conversation?")).toBeNull();
  });

  it("cancels when the reader declines", async () => {
    invokeCmd.mockResolvedValue(false);
    const p = props();
    render(<ConfirmDialog {...p} />);
    await waitFor(() => expect(p.onCancel).toHaveBeenCalledTimes(1));
    expect(p.onConfirm).not.toHaveBeenCalled();
  });

  it("falls back to the card when the native prompt cannot be shown", async () => {
    invokeCmd.mockRejectedValue(new Error("unknown command"));
    render(<ConfirmDialog {...props()} />);
    expect(await screen.findByText("Clear this conversation?")).toBeTruthy();
  });

  it("is the card in a browser", () => {
    tauri.on = false;
    render(<ConfirmDialog {...props()} />);
    expect(screen.getByText("Clear this conversation?")).toBeTruthy();
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
