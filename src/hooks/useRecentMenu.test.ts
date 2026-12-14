import { describe, expect, it } from "vitest";
import { recentMenuEntries, RECENT_MENU_MAX } from "./useRecentMenu";
import type { RecentFile } from "../lib/recent-files";

const file = (n: number, openedAt: number): RecentFile => ({ path: `/d/${n}.pdf`, name: `${n}.pdf`, kind: "pdf", openedAt });

describe("File ▸ Open Recent (46.0)", () => {
  it("lists the newest files first, as many as the menu holds", () => {
    const files = Array.from({ length: 14 }, (_, i) => file(i, 1000 + i));
    const entries = recentMenuEntries(files, 0);
    expect(entries).toHaveLength(RECENT_MENU_MAX);
    expect(entries[0]).toEqual({ path: "/d/13.pdf", name: "13.pdf" });
  });

  it("leaves out what was opened before Clear Menu, and only that", () => {
    const entries = recentMenuEntries([file(1, 100), file(2, 300)], 200);
    expect(entries.map((e) => e.name)).toEqual(["2.pdf"]);
  });
});
