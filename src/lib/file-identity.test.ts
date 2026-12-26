import { describe, expect, it, vi } from "vitest";

/**
 * Copy or rename (v31.2): a fingerprint match under another path moves the record only when the
 * original file is gone. An original edited since the copy was made no longer holds that fingerprint,
 * but it is still the original: the old copy must not take its marks, findings and chat.
 */
const disk = vi.hoisted(() => ({ status: "granted" as string, identity: "fnv1a64:edited" }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: { paths?: string[] }) => (cmd === "check_recent_paths" ? args.paths!.map(() => disk.status) : cmd === "path_granted")),
}));
vi.mock("./invoke-cmd", () => ({ invokeCmd: vi.fn(async () => disk.identity) }));

const { stillThere } = await import("./file-identity");

describe("stillThere", () => {
  it("keeps an original that was edited after it was copied", async () => {
    disk.status = "granted";
    expect(await stillThere("/w/report.pdf")).toBe(true);
  });
  it("lets a record follow a file that is gone from its path", async () => {
    disk.status = "offline";
    expect(await stillThere("/w/report.pdf")).toBe(false);
  });
  it("tells the file from another one saved under its name (54.0)", async () => {
    disk.status = "granted";
    expect(await stillThere("/w/report.pdf", "fnv1a64:edited")).toBe(true);
    expect(await stillThere("/w/report.pdf", "fnv1a64:before")).toBe(false);
    // Its content, or the list of granted documents, cannot be read: taken for the file it was.
    disk.identity = "";
    expect(await stillThere("/w/report.pdf", "fnv1a64:before")).toBe(true);
    disk.status = "unknown";
    expect(await stillThere("/w/report.pdf")).toBe(true);
  });
});
