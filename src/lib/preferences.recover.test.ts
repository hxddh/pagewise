import { beforeEach, describe, expect, it } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";
import { __resetStoreHealthForTests, subscribeStoreUnreadable, type UnreadableStore } from "./store-health";
import { DEFAULT_PREFERENCES, loadPreferences, patchPreferences, PREFERENCES_FILE, sanitizePreferences } from "./preferences";

/**
 * v47 review §3.5-1: an unreadable preferences.json refused every change for
 * good, each one an unhandled rejection. It now reads as the defaults, is
 * reported once, and the next change replaces it — as models.json is.
 */
const disk = useMemoryStoreBackend();

beforeEach(() => {
  disk.reset();
  __resetStoreHealthForTests();
});

describe("an unreadable preferences.json", () => {
  it("reads as the defaults and is reported once", async () => {
    disk.seed(PREFERENCES_FILE, "{ not json");
    const seen: UnreadableStore[] = [];
    const stop = subscribeStoreUnreadable((s) => seen.push(s));
    try {
      expect(await loadPreferences()).toEqual(DEFAULT_PREFERENCES);
      expect(await loadPreferences()).toEqual(DEFAULT_PREFERENCES);
    } finally {
      stop();
    }
    expect(seen.map((s) => s.file)).toEqual([PREFERENCES_FILE]);
  });

  it("is replaced by the next change, which then sticks", async () => {
    disk.seed(PREFERENCES_FILE, "{ not json");
    const saved = await patchPreferences({ theme: "light" });
    expect(saved.theme).toBe("light");
    expect(disk.peek<{ app: { theme: string } }>(PREFERENCES_FILE)?.app.theme).toBe("light");
    expect((await patchPreferences({ readingScale: 1.1 })).theme).toBe("light");
    expect((await loadPreferences()).readingScale).toBe(1.1);
  });

  it("a readable file is still patched in place, keeping the other choices", async () => {
    disk.seed(PREFERENCES_FILE, { app: { theme: "light", localOcr: false } });
    const saved = await patchPreferences({ readingScale: 0.95 });
    expect(saved).toMatchObject({ theme: "light", localOcr: false, readingScale: 0.95 });
  });

  it("a write that fails for another reason still rejects, for the caller to report", async () => {
    disk.failNextWrite();
    await expect(patchPreferences({ theme: "light" })).rejects.toThrow("disk full");
  });
});

describe("previewQuality (§3.5-5)", () => {
  it("is always crisp: no control has set it for many versions", () => {
    expect(sanitizePreferences({ previewQuality: "performance" }).previewQuality).toBe("crisp");
    expect(sanitizePreferences({ previewQuality: "auto" }).previewQuality).toBe("crisp");
    expect(sanitizePreferences({}).previewQuality).toBe("crisp");
  });
});
