// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("../lib/preferences", () => ({
  loadPreferences: async () => ({ lastSettingsTab: "general" }),
  patchPreferences: async () => ({}),
}));
vi.mock("./settings/GeneralSettings", () => ({ GeneralSettings: () => <p>general-page</p> }));
vi.mock("./settings/ShortcutsSettings", () => ({ ShortcutsSettings: () => null }));
vi.mock("./settings/AboutSettings", () => ({ AboutSettings: () => null }));
vi.mock("./settings/SetupAssistant", () => ({
  SetupAssistant: ({ onDone }: { onDone: () => void }) => (
    <button type="button" onClick={onDone}>
      setup-page
    </button>
  ),
}));

const { SettingsDrawer } = await import("./SettingsDrawer");

afterEach(cleanup);

const drawer = (props: { assistantConfigured: boolean; onClose?: () => void }) => (
  <SettingsDrawer open settingsReady onClose={props.onClose ?? (() => {})} assistantConfigured={props.assistantConfigured} />
);

/**
 * The setup saves the roles before it has finished speaking (a key kept for
 * this session only, no model that can see); that save configures the
 * assistant, and must not swap the page out from under it.
 */
describe("the settings drawer's setup page", () => {
  it("stays on the setup page once the assistant becomes configured, until the setup says it is done", () => {
    const onClose = vi.fn();
    const { rerender } = render(drawer({ assistantConfigured: false, onClose }));
    expect(screen.getByText("setup-page")).toBeTruthy();
    rerender(drawer({ assistantConfigured: true, onClose }));
    expect(screen.getByText("setup-page")).toBeTruthy();
    fireEvent.click(screen.getByText("setup-page"));
    expect(onClose).toHaveBeenCalled();
  });

  it("does not swap the full settings for the setup when the last connection is removed there", () => {
    const { rerender } = render(drawer({ assistantConfigured: true }));
    expect(screen.getByText("general-page")).toBeTruthy();
    rerender(drawer({ assistantConfigured: false }));
    expect(screen.getByText("general-page")).toBeTruthy();
    expect(screen.queryByText("setup-page")).toBeNull();
  });
});

describe("settings as a window (46.0)", () => {
  it("draws the tabs as a toolbar on a Mac and as a list elsewhere", async () => {
    const { settingsTabStyle } = await import("./SettingsDrawer");
    expect(settingsTabStyle("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("toolbar");
    expect(settingsTabStyle("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("sidebar");
    expect(settingsTabStyle("Mozilla/5.0 (X11; Linux x86_64)")).toBe("sidebar");
  });
});
