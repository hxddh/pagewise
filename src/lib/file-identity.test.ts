import { describe, expect, it, vi } from "vitest";

/**
 * Copy or rename (v31.2): a fingerprint match under another path moves the record only when the
 * original file is gone. An original edited since the copy was made no longer holds that fingerprint,
 * but it is still the original: the old copy must not take its marks, findings and chat.
 */
const rust = vi.hoisted(() => ({ says: "there" as string | Error }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("./invoke-cmd", () => ({
  invokeCmd: vi.fn(async () => {
    if (rust.says instanceof Error) throw rust.says;
    return rust.says;
  }),
}));

const { stillThere } = await import("./file-identity");
const { invokeCmd } = await import("./invoke-cmd");

describe("stillThere", () => {
  it("keeps an original that was edited after it was copied", async () => {
    rust.says = "there";
    expect(await stillThere("/w/report.pdf")).toBe(true);
  });
  it("lets a record follow a file that is gone from its path, or renamed by letter case (59.0)", async () => {
    rust.says = "gone";
    expect(await stillThere("/w/report.pdf")).toBe(false);
    rust.says = "renamed";
    expect(await stillThere("/w/report.pdf", undefined, "/w/Report.pdf")).toBe(false);
    expect(invokeCmd).toHaveBeenLastCalledWith("record_file_cmd", { path: "/w/report.pdf", openedAs: "/w/Report.pdf", identity: undefined });
  });
  it("keeps the record of a file whose drive is away, and does not say what it holds (60.0)", async () => {
    rust.says = "away";
    expect(await stillThere("/Volumes/USB/report.pdf", undefined, "/w/report.pdf")).toBe(true);
    expect(await stillThere("/Volumes/USB/report.pdf", "fnv1a64:one")).toBe(false);
  });
  it("tells the file from another one saved under its name (54.0)", async () => {
    rust.says = "there";
    expect(await stillThere("/w/report.pdf", "fnv1a64:edited")).toBe(true);
    rust.says = "other";
    expect(await stillThere("/w/report.pdf", "fnv1a64:before")).toBe(false);
    // Rust does not know the path, or does not answer: taken for the file it was.
    for (const says of ["unknown", new Error("no answer")]) {
      rust.says = says;
      expect(await stillThere("/w/report.pdf", "fnv1a64:before")).toBe(true);
    }
  });
});
