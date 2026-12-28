// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en", localeMode: "en", setLocaleMode: () => {} }) }));

import { registerPreviewActions } from "../lib/preview-actions";
import { useAppCommands } from "./useAppCommands";

afterEach(() => {
  cleanup();
  registerPreviewActions(null);
});

const noop = () => {};
function mount(activeDocName: string | null) {
  return renderHook(() =>
    useAppCommands({
      activeDocName,
      messages: [],
      busy: false,
      agentOpen: true,
      totalPages: 5,
      onOpenDocument: noop,
      onOpenSettings: noop,
      onToggleAgent: noop,
      onClearChat: noop,
      onOpenExport: noop,
      onOpenRecord: noop,
    }),
  );
}

const press = (key: string, target: EventTarget = window) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true }));

describe("B18: ⌘[ and ⌘] turn the page (16.0)", () => {
  it("turns back and forward with a document open", () => {
    const prevPage = vi.fn();
    const nextPage = vi.fn();
    registerPreviewActions({ prevPage, nextPage, goToPage: noop });
    mount("doc.pdf");
    press("[");
    press("]");
    expect(prevPage).toHaveBeenCalledTimes(1);
    expect(nextPage).toHaveBeenCalledTimes(1);
  });

  it("turns from the question's own box too (56.0)", () => {
    const nextPage = vi.fn();
    registerPreviewActions({ prevPage: noop, nextPage, goToPage: noop });
    mount("doc.pdf");
    const form = document.body.appendChild(document.createElement("form"));
    form.className = "composer";
    press("]", form.appendChild(document.createElement("textarea")));
    form.remove();
    expect(nextPage).toHaveBeenCalledTimes(1);
  });

  it("does nothing while typing, or with no document", () => {
    const nextPage = vi.fn();
    registerPreviewActions({ prevPage: noop, nextPage, goToPage: noop });
    mount("doc.pdf");
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    press("]", input);
    input.remove();
    cleanup();
    mount(null);
    press("]");
    expect(nextPage).not.toHaveBeenCalled();
  });
});

it("the assistant's key opens it with the caret in its box, and closing gives the page the keys (56.0)", () => {
  const focus = vi.fn();
  registerPreviewActions({ prevPage: noop, nextPage: noop, goToPage: noop, focus });
  const opened = vi.fn();
  const options = {
    activeDocName: "doc.pdf", messages: [], busy: false, totalPages: 5, onOpenDocument: noop, onOpenSettings: noop,
    onToggleAgent: noop, onAgentOpened: opened, onClearChat: noop, onOpenExport: noop, onOpenRecord: noop,
  };
  const { rerender } = renderHook((agentOpen: boolean) => useAppCommands({ ...options, agentOpen }), { initialProps: false });
  press("\\");
  expect(opened).toHaveBeenCalledTimes(1);
  expect(focus).not.toHaveBeenCalled();
  rerender(true);
  press("\\");
  expect(focus).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenCalledTimes(1);
});

describe("print and region from the palette (39.0)", () => {
  function mountPdf(onPrint: () => void, isPdf = true) {
    return renderHook(() =>
      useAppCommands({
        activeDocName: "doc.pdf",
        activeDocPath: "/doc.pdf",
        activeDocIsPdf: isPdf,
        messages: [],
        busy: false,
        agentOpen: true,
        totalPages: 5,
        onOpenDocument: noop,
        onOpenSettings: noop,
        onToggleAgent: noop,
        onClearChat: noop,
        onPrint,
        onOpenExport: noop,
        onOpenRecord: noop,
      }),
    );
  }

  it("⌘P / Ctrl+P hands a PDF to print, and holds the webview's own print back", () => {
    const onPrint = vi.fn();
    mountPdf(onPrint);
    const e = new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    expect(onPrint).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("does not print an image, and the palette shows print disabled there", () => {
    const onPrint = vi.fn();
    const { result } = mountPdf(onPrint, false);
    press("p");
    expect(onPrint).not.toHaveBeenCalled();
    expect(result.current.commands.find((c) => c.id === "print")?.disabled).toBe(true);
  });

  it("turns region mode on through the viewer", () => {
    const toggleRegion = vi.fn();
    registerPreviewActions({ prevPage: noop, nextPage: noop, goToPage: noop, toggleRegion });
    const { result } = mountPdf(noop);
    void result.current.commands.find((c) => c.id === "region")!.run();
    expect(toggleRegion).toHaveBeenCalledTimes(1);
  });
});
