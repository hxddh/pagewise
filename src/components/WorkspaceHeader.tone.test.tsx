// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({
  useI18n: () => ({
    t: (k: string, vars?: Record<string, string>) => (vars?.tone ? `${k}(${vars.tone})` : k),
    locale: "en",
  }),
}));

const setPageTone = vi.fn(async () => {});
vi.mock("../hooks/useTheme", () => ({
  useThemeIfProvided: () => ({ pageTone: "warm", setPageTone }),
}));

const { WorkspaceHeader, WorkspaceChromeProvider } = await import("./WorkspaceHeader");

afterEach(cleanup);

describe("the page tone in the zoom menu (47.0)", () => {
  it("lists the three tones under the sizes, marks the current one, and sets another", () => {
    const chrome = {
      slot: null,
      panelTab: "chat" as const,
      setPanelTab: vi.fn(),
      recordCount: 0,
      agentOpen: true,
      hasMessages: false,
      busy: false,
      onOpenExport: vi.fn(),
      onClearChat: vi.fn(),
      onToggleAgent: vi.fn(),
    };
    const props = {
      filename: "/docs/report.pdf",
      page: 1,
      totalPages: 10,
      zoom: "fit-width" as const,
      zoomScale: 1,
      onZoomChange: vi.fn(),
      onPageChange: vi.fn(),
      thumbsVisible: false,
      onToggleThumbs: vi.fn(),
    };
    const view = render(
      <WorkspaceChromeProvider value={chrome}>
        <WorkspaceHeader {...(props as unknown as Parameters<typeof WorkspaceHeader>[0])} />
      </WorkspaceChromeProvider>,
    );
    fireEvent.click(view.getByText("100%"));
    const items = view.getAllByRole("menuitemradio");
    // Seven sizes, then White, Warm, Dim.
    expect(items).toHaveLength(10);
    const tones = items.slice(7);
    expect(tones.map((i) => i.textContent)).toEqual([
      "preview.pageToneOption(settings.pageToneWhite)",
      "preview.pageToneOption(settings.pageToneWarm)",
      "preview.pageToneOption(settings.pageToneDim)",
    ]);
    expect(tones.map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    // A tick, not the grey that means the pointer is there (57.0); every row keeps its place.
    expect(items.map((i) => i.querySelectorAll(".menu-tick").length)).toEqual(items.map(() => 1));
    expect(tones.map((i) => i.querySelectorAll(".menu-tick svg").length)).toEqual([0, 1, 0]);
    expect(items.filter((i) => i.classList.contains("active"))).toEqual([]);
    fireEvent.click(tones[2]!);
    expect(setPageTone).toHaveBeenCalledWith("dim");
  });
});
