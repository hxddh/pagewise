// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  __resetStoreHealthForTests,
  reportWriteFailed,
  reportWriteSucceeded,
} from "../lib/store-health";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));

import { registerPreviewActions } from "../lib/preview-actions";
const { WorkspaceHeader, WorkspaceChromeProvider } = await import("./WorkspaceHeader");

function setup(chromeOverrides: Record<string, unknown> = {}, propOverrides: Record<string, unknown> = {}) {
  const chrome = {
    slot: null,
    panelTab: "chat" as const,
    setPanelTab: vi.fn(),
    recordCount: 0,
    agentOpen: true,
    hasMessages: true,
    busy: false,
    onOpenExport: vi.fn(),
    onClearChat: vi.fn(),
    onToggleAgent: vi.fn(),
    ...chromeOverrides,
  };
  const props = {
    filename: "/docs/report.pdf",
    page: 12,
    totalPages: 120,
    zoom: "fit-width" as const,
    zoomScale: 1.5,
    onZoomChange: vi.fn(),
    onPageChange: vi.fn(),
    thumbsVisible: false,
    onToggleThumbs: vi.fn(),
    ...propOverrides,
  };
  const view = render(
    <WorkspaceChromeProvider value={chrome}>
      <WorkspaceHeader {...(props as unknown as Parameters<typeof WorkspaceHeader>[0])} />
    </WorkspaceChromeProvider>,
  );
  const openMenu = () => fireEvent.click(view.getByLabelText("agent.more"));
  return { view, chrome, props, openMenu };
}

afterEach(cleanup);

describe("WorkspaceHeader", () => {
  it("is one strip: file name, page position with zoom, the panel's tabs, one overflow", () => {
    const { view } = setup();
    expect(view.getByText("report.pdf")).toBeTruthy();
    expect(view.getByText("12")).toBeTruthy();
    expect(view.getByRole("tab", { name: "record.tabChat" })).toBeTruthy();
    expect(view.getByRole("tab", { name: "record.tabRecord" })).toBeTruthy();
    expect(view.getByLabelText("agent.more")).toBeTruthy();
    // 39.0: the zoom percentage reads out in the page pill; the sidebar and the
    // assistant panel each have one button; region mode stays in ⋯.
    expect(view.getByText("150%")).toBeTruthy();
    expect(view.getByLabelText("preview.thumbnailsShow")).toBeTruthy();
    expect(view.getByLabelText("agent.hidePanel")).toBeTruthy();
    expect(view.queryByLabelText("marks.regionMode")).toBeNull();
  });

  it("opens the zoom presets from the readout (39.0)", () => {
    const { view, props } = setup();
    fireEvent.click(view.getByText("150%"));
    const presets = view.getAllByRole("menuitemradio");
    expect(presets[0]!.textContent).toMatch(/^preview\.fitWidth/);
    // Fit width, fit page, two pages, four percentages; "Comfortable" folded into fit width.
    expect(presets).toHaveLength(7);
    fireEvent.click(view.getByText("preview.fitPage"));
    expect(props.onZoomChange).toHaveBeenCalledWith("fit-page");
  });

  it("names the section in the page pill when the document has one (39.0)", () => {
    const { chrome } = setup();
    cleanup();
    const view = render(
      <WorkspaceChromeProvider value={chrome as never}>
        <WorkspaceHeader
          {...({
            filename: "/docs/report.pdf", page: 12, totalPages: 120, zoom: "fit-width", onZoomChange: vi.fn(),
            onPageChange: vi.fn(), thumbsVisible: false, onToggleThumbs: vi.fn(), section: "3. Results",
          } as unknown as Parameters<typeof WorkspaceHeader>[0])}
        />
      </WorkspaceChromeProvider>,
    );
    expect(view.container.querySelector(".toolbar-page-section")?.textContent).toBe("3. Results");
  });

  it("keeps the arrows, the number and the zoom where they are while pages turn (56.0)", () => {
    const { chrome } = setup();
    cleanup();
    const at = (page: number, more: object = {}) => (
      <WorkspaceChromeProvider value={chrome as never}>
        <WorkspaceHeader
          {...({
            filename: "/docs/report.pdf", page, totalPages: 120, zoom: "fit-width", onZoomChange: vi.fn(),
            onPageChange: vi.fn(), thumbsVisible: false, onToggleThumbs: vi.fn(), ...more,
          } as unknown as Parameters<typeof WorkspaceHeader>[0])}
        />
      </WorkspaceChromeProvider>
    );
    const view = render(at(9));
    // What stands in the middle has nothing whose length is the page's own: not a name, not Back.
    const pill = () => view.container.querySelector<HTMLElement>(".preview-toolbar-center")!;
    const shape = () => [...pill().querySelectorAll("*")].map((e) => `${e.tagName}.${e.getAttribute("class")}`);
    const first = shape();
    view.rerender(at(10, { section: "10. A very long name", canGoBack: true, backPage: 3, onGoBack: vi.fn() }));
    expect(shape()).toEqual(first);
    // Room for three digits at any page, and while the number is typed over.
    const room = () => pill().querySelector<HTMLElement>(".toolbar-page-current")!.style.minWidth;
    expect(room()).toBe("3ch");
    fireEvent.click(view.getByText("10"));
    expect(room()).toBe("3ch");
    expect(pill().querySelector("input")).not.toBeNull();
  });

  it("toggles the sidebar and the panel from their header buttons", () => {
    const { view, chrome, props } = setup();
    fireEvent.click(view.getByLabelText("preview.thumbnailsShow"));
    expect(props.onToggleThumbs).toHaveBeenCalled();
    fireEvent.click(view.getByLabelText("agent.hidePanel"));
    expect(chrome.onToggleAgent).toHaveBeenCalled();
  });

  it("switches the panel's half through the tabs", () => {
    const { view, chrome } = setup();
    fireEvent.click(view.getByRole("tab", { name: "record.tabRecord" }));
    expect(chrome.setPanelTab).toHaveBeenCalledWith("record");
  });

  it("hides the tabs while the panel is closed", () => {
    const { view } = setup({ agentOpen: false });
    expect(view.queryByRole("tab", { name: "record.tabChat" })).toBeNull();
  });

  it("keeps ⋯ to what has no other home (39.0)", () => {
    const onOpenPalette = vi.fn();
    const { view, chrome, openMenu } = setup({ onOpenPalette, onOpenSettings: vi.fn() });
    openMenu();
    const rows = view.getAllByRole("menuitem").map((r) => r.textContent ?? "");
    expect(rows.length).toBeLessThanOrEqual(7);
    expect(view.getByText("agent.export")).toBeTruthy();
    expect(view.getByText("agent.clear")).toBeTruthy();
    // Search is ⌘F, the sidebar and the panel have buttons, zoom is the pill.
    expect(view.queryByText("commands.searchDoc")).toBeNull();
    expect(view.queryByText("preview.thumbnailsShow")).toBeNull();
    expect(view.queryByText("agent.hidePanel")).toBeNull();
    expect(view.queryByText("preview.fitWidth")).toBeNull();
    expect(view.queryByText("preview.scanAllAction")).toBeNull();

    fireEvent.click(view.getByText("agent.export"));
    expect(chrome.onOpenExport).toHaveBeenCalled();
    openMenu();
    fireEvent.click(view.getByText("commands.allCommands"));
    expect(onOpenPalette).toHaveBeenCalled();
  });

  it("turns the page from the position control", () => {
    const { view, props } = setup();
    fireEvent.click(view.getByLabelText("preview.nextPage"));
    expect(props.onPageChange).toHaveBeenCalledWith(13);
    fireEvent.click(view.getByLabelText("preview.previousPage"));
    expect(props.onPageChange).toHaveBeenCalledWith(11);
  });

  it("draws into the app's slot: one strip across both columns", async () => {
    const { PreviewToolbar } = await import("./PreviewToolbar");
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    const chrome = {
      slot,
      panelTab: "chat" as const,
      setPanelTab: vi.fn(),
      recordCount: 0,
      agentOpen: true,
      hasMessages: true,
      busy: false,
      onOpenExport: vi.fn(),
      onClearChat: vi.fn(),
      onToggleAgent: vi.fn(),
      followAgent: false,
      onToggleFollow: vi.fn(),
    };
    render(
      <WorkspaceChromeProvider value={chrome}>
        <PreviewToolbar
          {...({
            filename: "a.pdf",
            page: 1,
            totalPages: 2,
            zoom: "fit-width",
            onZoomChange: vi.fn(),
            onPageChange: vi.fn(),
            thumbsVisible: false,
            onToggleThumbs: vi.fn(),
          } as Parameters<typeof PreviewToolbar>[0])}
        />
      </WorkspaceChromeProvider>,
    );
    // The strip is a child of the slot the app owns, not of the pane that
    // rendered the toolbar component.
    expect(slot.querySelector(".preview-toolbar")).toBeTruthy();
    expect(slot.textContent).toContain("a.pdf");
    slot.remove();
  });
});

describe("Not saved (24.0)", () => {
  afterEach(() => __resetStoreHealthForTests());

  it("shows beside the file name while a write keeps failing, and goes when one lands", () => {
    const { view } = setup();
    expect(view.queryByText("preview.notSaved")).toBeNull();
    act(() => reportWriteFailed("annotations"));
    const status = view.getByRole("status");
    expect(status.textContent).toBe("preview.notSaved");
    expect(status.getAttribute("title")).toBe("toast.writeFailed.annotations");
    act(() => reportWriteFailed("conversation"));
    expect(view.getByRole("status").getAttribute("title")).toBe(
      "toast.writeFailed.annotations\ntoast.writeFailed.conversation",
    );
    act(() => reportWriteSucceeded("annotations"));
    expect(view.getByRole("status").getAttribute("title")).toBe("toast.writeFailed.conversation");
    act(() => reportWriteSucceeded("conversation"));
    expect(view.queryByText("preview.notSaved")).toBeNull();
  });
});

describe("the header after the rail (v34)", () => {
  it("falls back to the webview's menu on the file name when the system's cannot show (47.1.0)", async () => {
    const view = render(
      <WorkspaceChromeProvider value={{ slot: null, panelTab: "chat", setPanelTab: vi.fn() } as unknown as Parameters<typeof WorkspaceChromeProvider>[0]["value"]}>
        <WorkspaceHeader
          {...({
            filename: "/docs/report.pdf",
            path: "/docs/report.pdf",
            page: 1,
            totalPages: 3,
            zoom: "fit-width",
            zoomScale: 1,
            onZoomChange: vi.fn(),
            onPageChange: vi.fn(),
            thumbsVisible: false,
            onToggleThumbs: vi.fn(),
          } as unknown as Parameters<typeof WorkspaceHeader>[0])}
        />
      </WorkspaceChromeProvider>,
    );
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    await act(async () => {
      view.getByText("report.pdf").dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(view.getAllByRole("menuitem").map((r) => r.textContent)).toEqual(["preview.showInFolder", "preview.copyPath"]);
  });

  it("has the last other documents under the file name, and the library after them (56.0)", () => {
    const onOpenLibrary = vi.fn();
    const onOpenRecent = vi.fn();
    const onOpenFile = vi.fn();
    const recents = ["report", "a", "b", "c", "d"].map((n) => ({ path: `/docs/${n}.pdf`, name: `${n}.pdf`, kind: "pdf", openedAt: 1 }));
    const { view } = setup({ onOpenLibrary, onOpenRecent, onOpenFile, recents }, { path: "/docs/report.pdf" });
    const button = view.getByRole("button", { name: /report\.pdf/ });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    const pick = (i: number) => {
      fireEvent.click(button);
      const rows = view.getAllByRole("menuitem");
      expect(rows.map((r) => r.textContent)).toEqual(["a.pdf", "b.pdf", "c.pdf", "sidebar.openDocumentCtrl+O", "sidebar.library"]);
      fireEvent.click(rows[i]!);
      expect(view.queryAllByRole("menuitem")).toHaveLength(0);
    };
    pick(1);
    expect(onOpenRecent).toHaveBeenCalledWith("/docs/b.pdf");
    pick(3);
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    pick(4);
    expect(onOpenLibrary).toHaveBeenCalledTimes(1);
  });

  it("lists Settings last in ⋯", () => {
    const onOpenSettings = vi.fn();
    const { view, openMenu } = setup({ onOpenSettings });
    openMenu();
    const rows = view.getAllByRole("menuitem");
    expect(rows[rows.length - 1]!.textContent).toContain("settings.title");
    fireEvent.click(rows[rows.length - 1]!);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("puts Back beside the page number when there is somewhere to go back to", () => {
    const onGoBack = vi.fn();
    const { chrome } = setup();
    cleanup();
    const view = render(
      <WorkspaceChromeProvider value={chrome as never}>
        <WorkspaceHeader
          {...({
            filename: "/docs/report.pdf", page: 12, totalPages: 120, zoom: "fit-width", onZoomChange: vi.fn(),
            onPageChange: vi.fn(), thumbsVisible: false, onToggleThumbs: vi.fn(), canGoBack: true, backPage: 3, onGoBack,
          } as unknown as Parameters<typeof WorkspaceHeader>[0])}
        />
      </WorkspaceChromeProvider>,
    );
    const back = view.container.querySelector<HTMLButtonElement>(".toolbar-left .toolbar-back")!;
    expect(back).not.toBeNull();
    fireEvent.click(back);
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  it("puts Forward beside Back after going back — the jump pill's other half (39.0)", () => {
    const onGoForward = vi.fn();
    const { chrome } = setup();
    cleanup();
    const view = render(
      <WorkspaceChromeProvider value={chrome as never}>
        <WorkspaceHeader
          {...({
            filename: "/docs/report.pdf", page: 3, totalPages: 120, zoom: "fit-width", onZoomChange: vi.fn(),
            onPageChange: vi.fn(), thumbsVisible: false, onToggleThumbs: vi.fn(), canGoForward: true, forwardPage: 12, onGoForward,
          } as unknown as Parameters<typeof WorkspaceHeader>[0])}
        />
      </WorkspaceChromeProvider>,
    );
    fireEvent.click(view.getByLabelText("preview.forwardToPage"));
    expect(onGoForward).toHaveBeenCalledTimes(1);
  });
});

it("gives the page the keys once a page number is typed, or given up (56.0)", async () => {
  const focus = vi.fn();
  registerPreviewActions({ prevPage: vi.fn(), nextPage: vi.fn(), goToPage: vi.fn(), focus });
  const { view } = setup();
  for (const key of ["Enter", "Escape"]) {
    focus.mockClear();
    fireEvent.click(view.container.querySelector(".toolbar-page-label")!);
    fireEvent.keyDown(view.container.querySelector(".toolbar-page-input")!, { key });
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    expect(view.container.querySelector(".toolbar-page-input")).toBeNull();
  }
  registerPreviewActions(null);
});
