// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en", localeMode: "en", setLocaleMode: () => {} }) }));
vi.mock("../lib/onboarding-hints", () => ({
  hasSeenPaletteHint: () => true,
  markPaletteHintSeen: () => {},
  loadRecentCommandIds: () => [],
  recordCommand: () => {},
}));

import { useAppCommands } from "../hooks/useAppCommands";
import { CommandPalette } from "./CommandPalette";

afterEach(cleanup);
Element.prototype.scrollIntoView = function () {};

describe("command palette keyboard order", () => {
  it("ArrowDown moves the highlight to the next row as rendered, section by section", () => {
    const noop = () => {};
    const { result } = renderHook(() =>
      useAppCommands({
        activeDocName: "a.pdf",
        messages: [{ id: "m", role: "user", parts: [] } as unknown as UIMessage],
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
    const commands = result.current.commands;
    cleanup();
    render(<CommandPalette open commands={commands} onClose={() => {}} />);
    const input = screen.getByRole("combobox");
    const rendered = screen.getAllByRole("option");
    for (let step = 1; step < rendered.length; step++) {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      const selected = screen.getAllByRole("option").findIndex((el) => el.getAttribute("aria-selected") === "true");
      expect(selected, `after ${step} ArrowDown`).toBe(step);
    }
  });

  it("names a section only when there are rows to group (58.0)", () => {
    const commands = [["one", "view"], ["two", "view"], ["three", "file"]].map(([id, section]) => ({ id, label: id, section, run: () => {} }));
    render(<CommandPalette open commands={commands as never} onClose={() => {}} />);
    expect(document.querySelectorAll(".palette-section")).toHaveLength(2);
    expect(document.querySelectorAll(".palette-section-label")).toHaveLength(1);
  });

  it("is not moved by a pointer that only rests where a row appears (50.0)", () => {
    const commands = ["one", "two", "three"].map((id) => ({ id, label: id, section: "view", run: () => {} }));
    render(<CommandPalette open commands={commands as never} onClose={() => {}} />);
    const rows = () => screen.getAllByRole("option");
    const selected = () => rows().findIndex((el) => el.getAttribute("aria-selected") === "true");
    fireEvent.mouseEnter(rows()[2]!, { clientX: 50, clientY: 90 });
    fireEvent.mouseMove(rows()[2]!, { clientX: 50, clientY: 90 });
    expect(selected()).toBe(0);
    // Scrolled under the resting pointer.
    fireEvent.mouseMove(rows()[1]!, { clientX: 50, clientY: 90 });
    expect(selected()).toBe(0);
    fireEvent.mouseMove(rows()[1]!, { clientX: 51, clientY: 90 });
    expect(selected()).toBe(1);
  });
});
