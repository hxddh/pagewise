// @vitest-environment jsdom
/**
 * The key field is not autosaved on a pause: the 400 ms debounce once saved a
 * half-typed key and cleared the field while the reader was still typing in it.
 */
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ savedKeys: [] as string[] }));
const profile = { provider: "openai", model: "gpt-4o-mini", apiKey: "sk-old", visionModel: "", baseURL: "", thinkingEnabled: false, connectionVerified: false };

vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("../../lib/llm", () => ({
  testConnection: async () => "ok",
  testVisionConnection: async () => "ok",
  validateModel: () => undefined,
  formatLlmError: (e: unknown) => String(e),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
vi.mock("../../lib/settings", () => ({
  loadLlmStore: async () => ({ version: 3, activeProvider: "openai", profiles: { openai: profile } }),
  loadProviderSettings: async () => ({ ...profile }),
  saveProviderProfile: async (_p: string, prof: Record<string, unknown>) => ({ ...profile, ...prof }),
  setActiveProvider: async () => ({ ...profile }),
  saveSettings: async (s: { apiKey: string }) => { h.savedKeys.push(s.apiKey.trim()); },
}));

const { AssistantSettings } = await import("./AssistantSettings");
afterEach(cleanup);

describe("typing an API key with a pause", () => {
  it("does not save a half-typed key and wipe the field mid-typing", async () => {
    const { container } = render(
      <AssistantSettings includeViewingPageDefault={false} onIncludeViewingPageDefaultChange={() => {}} showUsageLine onShowUsageLineChange={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector(".settings-card")).toBeTruthy());
    const adv = container.querySelector<HTMLButtonElement>('button[aria-label="settings.advancedSection"]')!;
    await act(async () => { adv.click(); });
    const input = await waitFor(() => {
      const el = container.querySelector<HTMLInputElement>('input[type="password"]');
      if (!el) throw new Error("no key input");
      return el;
    });
    input.focus();
    // The reader types the first half, glances at the provider page for half a second...
    await act(async () => { fireEvent.change(input, { target: { value: "sk-proj-AbC" } }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    // ...and the field they are still typing in should still hold what they typed.
    expect(input.value).toBe("sk-proj-AbC");
    expect(h.savedKeys).not.toContain("sk-proj-AbC");
    // Leaving the field still saves the key (and clears the field behind the "saved" badge).
    await act(async () => { fireEvent.change(input, { target: { value: "sk-proj-AbCdEf" } }); });
    await act(async () => { fireEvent.blur(input); });
    await waitFor(() => expect(h.savedKeys).toEqual(["sk-proj-AbCdEf"]));
    await waitFor(() => expect(input.value).toBe(""));
  });
});
