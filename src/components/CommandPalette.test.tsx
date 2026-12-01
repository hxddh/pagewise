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
        onToggleZen: noop,
        onClearChat: noop,
        onStop: noop,
        onOpenExport: noop,
        onOpenRecord: noop,
        onExportReport: noop,
        canExportReport: false,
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
});
