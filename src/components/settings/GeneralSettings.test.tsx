// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * v47 review §3.5-1/§3.5-4: a preference that could not be saved rejected
 * unhandled, and the reader heard nothing. Each change now reports a failed
 * write through the settings' save-error callback.
 */
const h = vi.hoisted(() => ({ fail: false, patched: [] as unknown[] }));

vi.mock("../../i18n", () => ({
  useI18n: () => ({
    t: (k: string) => k,
    localeMode: "system",
    setLocaleMode: async () => {
      if (h.fail) throw new Error("disk full");
    },
  }),
}));
vi.mock("../../hooks/useTheme", () => ({
  useTheme: () => ({
    theme: "dark",
    setTheme: async () => {
      if (h.fail) throw new Error("disk full");
    },
  }),
}));
vi.mock("../../lib/preferences", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/preferences")>();
  return {
    ...real,
    applyReadingScale: () => {},
    loadPreferences: async () => real.DEFAULT_PREFERENCES,
    patchPreferences: async (patch: unknown) => {
      if (h.fail) throw new Error("disk full");
      h.patched.push(patch);
      return { ...real.DEFAULT_PREFERENCES, ...(patch as object) };
    },
  };
});
vi.mock("../../document/index-queue", () => ({ setAgentScanCap: () => {}, setAutoIndexCap: () => {} }));
vi.mock("../../lib/ocr/ocr-service", () => ({ configureOcr: vi.fn() }));
vi.mock("./AssistantSettings", () => ({ AssistantSettings: () => null }));
vi.mock("./PageTextCacheNote", () => ({ PageTextCacheNote: () => null }));

const { GeneralSettings } = await import("./GeneralSettings");
const { configureOcr } = await import("../../lib/ocr/ocr-service");

afterEach(() => {
  cleanup();
  h.fail = false;
  h.patched = [];
  vi.mocked(configureOcr).mockClear();
});

async function mount() {
  const onSaveError = vi.fn();
  const onPreferencesSaved = vi.fn(async () => {});
  render(<GeneralSettings onSaveError={onSaveError} onPreferencesSaved={onPreferencesSaved} />);
  await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(false));
  return { onSaveError, onPreferencesSaved };
}

const pill = (group: string, name: string) =>
  within(screen.getByRole("group", { name: group })).getByRole("button", { name });

describe("a preference that cannot be saved", () => {
  it("says so for the text size, local reading, cloud reading, appearance and language", async () => {
    h.fail = true;
    const { onSaveError, onPreferencesSaved } = await mount();
    fireEvent.click(pill("settings.readingScale", "settings.readingScaleLarge"));
    await waitFor(() => expect(onSaveError).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(onSaveError).toHaveBeenCalledTimes(2));
    expect(configureOcr).not.toHaveBeenCalled();
    fireEvent.click(pill("settings.cloudReading", "settings.autoScanOff"));
    await waitFor(() => expect(onSaveError).toHaveBeenCalledTimes(3));
    fireEvent.click(pill("settings.appearance", "settings.themeLight"));
    await waitFor(() => expect(onSaveError).toHaveBeenCalledTimes(4));
    fireEvent.click(pill("settings.language", "settings.langEn"));
    await waitFor(() => expect(onSaveError).toHaveBeenCalledTimes(5));
    expect(onPreferencesSaved).not.toHaveBeenCalled();
  });

  it("a save that lands says nothing", async () => {
    const { onSaveError, onPreferencesSaved } = await mount();
    fireEvent.click(pill("settings.readingScale", "settings.readingScaleLarge"));
    await waitFor(() => expect(onPreferencesSaved).toHaveBeenCalledTimes(1));
    expect(h.patched).toEqual([{ readingScale: 1.1 }]);
    expect(onSaveError).not.toHaveBeenCalled();
  });
});
