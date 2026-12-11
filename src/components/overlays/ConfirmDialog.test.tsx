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
  message: "Read all 40 pages in the cloud?",
  confirmLabel: "Read all",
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
      message: "Read all 40 pages in the cloud?",
      confirmLabel: "Read all",
      cancelLabel: "common.cancel",
      danger: false,
    });
    expect(screen.queryByText("Read all 40 pages in the cloud?")).toBeNull();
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
    expect(await screen.findByText("Read all 40 pages in the cloud?")).toBeTruthy();
  });

  it("keeps the card for a destructive prompt, with Cancel under the caret", async () => {
    // The native dialog's Return is its confirm button; Return must never clear a conversation.
    render(<ConfirmDialog {...props({ message: "Clear this conversation?", confirmLabel: "Clear", danger: true })} />);
    expect(screen.getByText("Clear this conversation?")).toBeTruthy();
    expect(invokeCmd).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("common.cancel"));
  });

  it("is the card in a browser", () => {
    tauri.on = false;
    render(<ConfirmDialog {...props()} />);
    expect(screen.getByText("Read all 40 pages in the cloud?")).toBeTruthy();
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
