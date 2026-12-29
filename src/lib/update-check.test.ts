// @vitest-environment jsdom
import { registerExitFlush } from "./exit-flush";
import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
const tauri = vi.hoisted(() => ({ on: false }));
vi.mock("./invoke-cmd", () => ({ invokeCmd: invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => tauri.on }));

import { getRelease, isNewerSemver, markReleaseOffered, newerRelease, releaseToOffer } from "./update-check";

const latest = (tag: string, url = `https://github.com/hxddh/pagewise/releases/tag/${tag}`) =>
  vi.fn(async () => new Response(JSON.stringify({ tag_name: tag, html_url: url }), { status: 200 })) as unknown as typeof fetch;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => localStorage.clear());

describe("checking for a newer PageWise (v31 E8)", () => {
  it("compares versions numerically", () => {
    expect(isNewerSemver("v31.0.0", "30.1.0")).toBe(true);
    expect(isNewerSemver("v31.0.10", "31.0.9")).toBe(true);
    expect(isNewerSemver("v31.0.0", "31.0.0")).toBe(false);
    expect(isNewerSemver("v30.9.0", "31.0.0")).toBe(false);
  });

  it("offers a newer release by its page, and only this repository's", async () => {
    expect(await newerRelease("30.1.0", latest("v31.0.0"))).toEqual({
      version: "31.0.0",
      url: "https://github.com/hxddh/pagewise/releases/tag/v31.0.0",
    });
    // A page anywhere else is not followed: the repository's own releases page instead.
    expect((await newerRelease("30.1.0", latest("v31.0.0", "https://example.com/pagewise")))?.url).toBe(
      "https://github.com/hxddh/pagewise/releases/latest",
    );
    expect(await newerRelease("31.0.0", latest("v31.0.0"))).toBeNull();
  });

  it("checks again when the last check is in the future: the clock was put right since (58.0)", async () => {
    const t0 = 1_800_000_000_000;
    await releaseToOffer("30.1.0", t0 + 400 * DAY, latest("v31.0.0"));
    expect(await releaseToOffer("30.1.0", t0, latest("v31.0.0"))).toMatchObject({ version: "31.0.0" });
    // And a day apart from there on.
    expect(await releaseToOffer("30.1.0", t0 + 60_000, latest("v31.0.0"))).toBeNull();
  });

  it("checks at most once a day, offers each version once, and is silent offline", async () => {
    const t0 = 1_800_000_000_000;
    const fetch31 = latest("v31.0.0");
    expect(await releaseToOffer("30.1.0", t0, fetch31)).toMatchObject({ version: "31.0.0" });
    // Later the same day: no request at all.
    expect(await releaseToOffer("30.1.0", t0 + 60_000, fetch31)).toBeNull();
    expect(fetch31).toHaveBeenCalledTimes(1);
    // The next day, still 31.0.0, and the reader never saw the offer through: offered again (v31.1).
    expect(await releaseToOffer("30.1.0", t0 + DAY, fetch31)).toMatchObject({ version: "31.0.0" });
    // Once they acted on it or dismissed it, it is not.
    markReleaseOffered("31.0.0");
    expect(await releaseToOffer("30.1.0", t0 + 1.5 * DAY, fetch31)).toBeNull();
    // A later release is offered.
    expect(await releaseToOffer("30.1.0", t0 + 2 * DAY, latest("v31.0.1"))).toMatchObject({ version: "31.0.1" });
    // Offline: nothing, and no error.
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await releaseToOffer("30.1.0", t0 + 3 * DAY, offline)).toBeNull();
  });
});

describe("getting a release (46.0)", () => {
  const release = { version: "46.1.0", url: "https://github.com/hxddh/pagewise/releases/tag/v46.1.0" };
  beforeEach(() => {
    invoke.mockReset();
    openUrl.mockClear();
    tauri.on = true;
  });

  it("installs in place where the build can, once the work is saved", async () => {
    const order: string[] = [];
    invoke.mockImplementation(async (cmd: string) => {
      order.push(cmd);
      return cmd === "app_update_supported" ? true : undefined;
    });
    const unregister = registerExitFlush(async (reason) => {
      order.push(`flush:${reason}`);
      return true;
    });
    expect(await getRelease(release)).toBe("done");
    unregister();
    expect(invoke).toHaveBeenCalledWith("app_update_download", { version: "46.1.0" });
    expect(order.slice(1)).toEqual(["app_update_download", "flush:update", "app_update_install", "flush:update", "app_update_restart"]);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("does not install while some work is not saved, and keeps the offer", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "app_update_supported" ? true : undefined));
    const unregister = registerExitFlush(async () => false);
    expect(await getRelease(release)).toBe("unsaved");
    unregister();
    expect(invoke).not.toHaveBeenCalledWith("app_update_install");
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("does not restart over work done behind the password prompt that will not save, and only restarts next time", async () => {
    const later = { ...release, version: "46.2.0" };
    invoke.mockImplementation(async (cmd: string) => (cmd === "app_update_supported" ? true : undefined));
    let saves = 0;
    const unregister = registerExitFlush(async () => ++saves !== 2);
    expect(await getRelease(later)).toBe("unsaved");
    expect(invoke).not.toHaveBeenCalledWith("app_update_restart");
    invoke.mockClear();
    expect(await getRelease(later)).toBe("done");
    unregister();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(["app_update_restart"]);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("opens the release page where it cannot, or when the install fails", async () => {
    invoke.mockImplementation(async () => false);
    await getRelease(release);
    expect(openUrl).toHaveBeenCalledWith(release.url);

    openUrl.mockClear();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "app_update_supported") return true;
      throw new Error("signature mismatch");
    });
    await getRelease(release);
    expect(openUrl).toHaveBeenCalledWith(release.url);
  });
});
