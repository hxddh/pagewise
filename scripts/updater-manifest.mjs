#!/usr/bin/env node
/**
 * latest.json for in-place updates on Windows and Linux (46.0).
 *
 *   node scripts/updater-manifest.mjs <assets-dir> <tag> > latest.json
 *
 * Reads the installers in <assets-dir> that the release workflow signed (each
 * with a `.sig` beside it) and writes the manifest the Tauri updater asks for
 * at releases/latest/download/latest.json. A platform appears only when its
 * installer was signed, so an unsigned build is simply not offered in place;
 * with nothing signed it writes nothing and exits 0. macOS is never listed:
 * it updates from the release page (src-tauri/src/app_update.rs).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = "https://github.com/hxddh/pagewise";

/** Which installer serves which updater target; the first match is the platform's default. */
const KINDS = [
  { suffix: "-setup.exe", targets: ["windows-x86_64", "windows-x86_64-nsis"] },
  { suffix: ".msi", targets: ["windows-x86_64-msi"] },
  { suffix: ".AppImage", targets: ["linux-x86_64", "linux-x86_64-appimage"] },
  { suffix: ".deb", targets: ["linux-x86_64-deb"] },
];

export function buildManifest(files, readSig, tag, notes = "", pubDate = new Date().toISOString()) {
  const version = tag.replace(/^v/i, "");
  const platforms = {};
  for (const { suffix, targets } of KINDS) {
    const installer = files.find((f) => f.endsWith(suffix) && files.includes(`${f}.sig`));
    if (!installer) continue;
    const entry = {
      signature: readSig(`${installer}.sig`).trim(),
      url: `${REPO}/releases/download/${tag}/${encodeURIComponent(installer)}`,
    };
    for (const target of targets) platforms[target] ??= entry;
  }
  if (Object.keys(platforms).length === 0) return null;
  return { version, notes, pub_date: pubDate, platforms };
}

/** The key a minisign public key or signature names: eight bytes after the algorithm's two. */
function keyId(encoded) {
  const line = Buffer.from(encoded.trim(), "base64").toString("utf8").split(/\r?\n/)[1] ?? "";
  return Buffer.from(line, "base64").subarray(2, 10).toString("hex");
}

/** Signed with another key than the apps hold, no reader could install it: known before it is out, not after (57.0). */
export function assertSignedWith(pubkey, manifest) {
  for (const [target, { signature }] of Object.entries(manifest.platforms)) {
    if (!keyId(pubkey) || keyId(signature) !== keyId(pubkey)) {
      throw new Error(`${target} is signed with a key other than PAGEWISE_UPDATER_PUBKEY`);
    }
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop());
if (isMain) {
  const [dir, tag] = process.argv.slice(2);
  if (!dir || !tag) {
    console.error("usage: updater-manifest.mjs <assets-dir> <tag>");
    process.exit(2);
  }
  const manifest = buildManifest(readdirSync(dir), (f) => readFileSync(join(dir, f), "utf8"), tag);
  if (manifest) assertSignedWith(process.env.PAGEWISE_UPDATER_PUBKEY ?? "", manifest);
  if (manifest) process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
}
