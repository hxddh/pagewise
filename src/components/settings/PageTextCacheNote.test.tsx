// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * v47 review §3.5-4: a failed stats read left the note on "Reading…" for
 * good, and a failed Clear said nothing. §3.5-7: the count goes in as
 * `count`, so the singular form can be chosen.
 */
const h = vi.hoisted(() => ({ statsFail: false, clearFail: false }));

vi.mock("../../i18n", () => ({
  useI18n: () => ({
    t: (k: string, vars?: Record<string, unknown>) => (vars ? `${k}(${JSON.stringify(vars)})` : k),
  }),
}));
vi.mock("../../lib/index-store", () => ({
  getIndexCacheStats: async () => ({ docs: 1, pages: 3, chars: 4096 }),
  clearIndexCache: async () => {
    if (h.clearFail) throw new Error("disk full");
  },
}));
vi.mock("../../lib/ocr/ocr-store", () => ({
  getOcrCacheStats: async () => {
    if (h.statsFail) throw new Error("unreadable");
    return { bytes: 0, docs: 0 };
  },
  clearOcrCache: async () => {},
}));
vi.mock("../../lib/section-map-store", () => ({
  getSectionMapCount: async () => 0,
  clearSectionMaps: async () => {},
}));

const { PageTextCacheNote } = await import("./PageTextCacheNote");

afterEach(() => {
  cleanup();
  h.statsFail = false;
  h.clearFail = false;
});

describe("the read-pages note", () => {
  it("passes the document count as count", async () => {
    render(<PageTextCacheNote />);
    expect(await screen.findByText(/settings\.readPagesCacheStats\(\{"count":1,"size":"4 KB"\}\)/)).toBeTruthy();
  });

  it("says the stats could not be read instead of staying on Reading…, and still offers Clear", async () => {
    h.statsFail = true;
    render(<PageTextCacheNote />);
    expect(await screen.findByText(/settings\.scanCacheUnreadable/)).toBeTruthy();
    expect(screen.queryByText(/settings\.scanCacheLoading/)).toBeNull();
    expect(screen.getByRole("button", { name: "settings.scanCacheClear" })).toBeTruthy();
  });

  it("says when Clear failed", async () => {
    h.clearFail = true;
    render(<PageTextCacheNote />);
    const clear = await screen.findByRole("button", { name: "settings.scanCacheClear" });
    await act(async () => {
      fireEvent.click(clear);
    });
    expect(screen.getByText(/settings\.scanCacheClearFailed/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "settings.scanCacheClear" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
