import { describe, expect, it } from "vitest";
import { assertSignedWith, buildManifest } from "./updater-manifest.mjs";

describe("latest.json for in-place updates (46.0)", () => {
  const sig = (f) => `sig-of-${f}\n`;

  it("lists each signed Windows and Linux installer, never macOS", () => {
    const files = [
      "PageWise_46.1.0_x64-setup.exe",
      "PageWise_46.1.0_x64-setup.exe.sig",
      "PageWise_46.1.0_x64_en-US.msi",
      "PageWise_46.1.0_amd64.AppImage",
      "PageWise_46.1.0_amd64.AppImage.sig",
      "PageWise_46.1.0_aarch64.dmg",
    ];
    const m = buildManifest(files, sig, "v46.1.0", "", "2026-12-14T00:00:00Z");
    expect(m.version).toBe("46.1.0");
    expect(Object.keys(m.platforms).sort()).toEqual([
      "linux-x86_64",
      "linux-x86_64-appimage",
      "windows-x86_64",
      "windows-x86_64-nsis",
    ]);
    expect(m.platforms["windows-x86_64"]).toEqual({
      signature: "sig-of-PageWise_46.1.0_x64-setup.exe.sig",
      url: "https://github.com/hxddh/pagewise/releases/download/v46.1.0/PageWise_46.1.0_x64-setup.exe",
    });
  });

  it("writes nothing when nothing was signed", () => {
    expect(buildManifest(["PageWise_46.1.0_x64-setup.exe"], sig, "v46.1.0")).toBeNull();
  });

  it("is refused when the installers were signed with a key the apps do not hold (57.0)", () => {
    const named = (comment, id) => Buffer.from(`${comment}\n${Buffer.from(`Ed${id}rest`).toString("base64")}\n`).toString("base64");
    const signed = { platforms: { "windows-x86_64": { signature: named("untrusted comment: signature", "KEYNO--1") } } };
    expect(() => assertSignedWith(named("untrusted comment: public key", "KEYNO--1"), signed)).not.toThrow();
    expect(() => assertSignedWith(named("untrusted comment: public key", "KEYNO--2"), signed)).toThrow(/windows-x86_64/);
    expect(() => assertSignedWith("", signed)).toThrow();
  });
});
