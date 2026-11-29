#!/usr/bin/env node
/**
 * Fetch the local-OCR runtime (v31): ONNX Runtime, PDFium and the PP-OCRv6
 * Small models, laid out the way `ocr_native::paths_in` reads them:
 *
 *   <out>/models/{pp-ocrv6_small_det.onnx, pp-ocrv6_small_rec.onnx, ppocrv6_dict.txt}
 *   <out>/<onnxruntime library>   onnxruntime.dll | libonnxruntime.dylib | libonnxruntime.so
 *   <out>/<pdfium library>        pdfium.dll      | libpdfium.dylib      | libpdfium.so
 *
 * Usage: node scripts/fetch-ocr-runtime.mjs [--platform win-x64|mac-arm64|linux-x64] [--out DIR]
 * Defaults: this machine's platform, src-tauri/resources/ocr (bundled into
 * the app as `ocr/`). Point PAGEWISE_OCR_ASSETS at the directory to use it in
 * development or in the Rust tests.
 *
 * On Windows the Visual C++ runtime ONNX Runtime links against is copied too
 * (`<out>/vcrt/`, installed beside the app's executable, where Windows looks
 * for a library's dependencies): a clean Windows has none. Microsoft allows
 * these DLLs to be shipped app-local; they come from the build machine's
 * System32, which a machine with Visual Studio (every Windows CI runner) has.
 *
 * Every download is pinned by SHA-256 and checked before anything is written;
 * a file already in place with the right digest is not fetched again. Sources:
 * the models from oar-ocr's release, the digests pdf-inspector itself pins
 * (src/vision/models.rs); ONNX Runtime 1.28.0 from Microsoft's PyPI wheels
 * (its GitHub release has no assets for 1.28, and there is no Intel macOS
 * build — the reason PageWise 31 needs Apple Silicon); PDFium chromium/7988
 * from bblanchon/pdfium-binaries.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const MODELS = "https://github.com/GreatV/oar-ocr/releases/download/v0.7.0";
const PDFIUM = "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F7988";
const PYPI = "https://files.pythonhosted.org/packages";

/** Files fetched as they are. */
const MODEL_FILES = [
  { name: "pp-ocrv6_small_det.onnx", sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e" },
  { name: "pp-ocrv6_small_rec.onnx", sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634" },
  { name: "ppocrv6_dict.txt", sha256: "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d" },
];

/** What `onnxruntime.dll` imports from the Visual C++ runtime. */
const VC_RUNTIME = ["msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"];

/** Libraries, each taken out of a pinned archive. */
const PLATFORMS = {
  "win-x64": {
    ort: {
      url: `${PYPI}/3e/3b/986ca67c274932ba9ac5332fb10de56f643dfd433c74e33f8ae8f847cf24/onnxruntime-1.28.0-cp312-cp312-win_amd64.whl`,
      sha256: "c35064f9b3c43c81c5d5d282091401d0f1ff22796d93ccade4ea2ece5e137ab8",
      member: "onnxruntime/capi/onnxruntime.dll",
      as: "onnxruntime.dll",
    },
    pdfium: {
      url: `${PDFIUM}/pdfium-win-x64.tgz`,
      sha256: "654daf488d9357d2787cec439d0dbdb93d7e180e2cb28e5f1d41c66d2645daec",
      member: "bin/pdfium.dll",
      as: "pdfium.dll",
    },
  },
  "mac-arm64": {
    ort: {
      url: `${PYPI}/98/f8/dcbe7700dca82fa540035abd3c868fe5ad0f86af00b9a3db7c2e27d15c7d/onnxruntime-1.28.0-cp312-cp312-macosx_14_0_arm64.whl`,
      sha256: "26ff0fdd06efb6c155bae95387a09db1a2be89c7a03e4d0bffd5a171cc2826da",
      member: /^onnxruntime\/capi\/libonnxruntime\.[\d.]+dylib$/,
      as: "libonnxruntime.dylib",
    },
    pdfium: {
      url: `${PDFIUM}/pdfium-mac-arm64.tgz`,
      sha256: "2229b8a6ffa0fb1634aa78886ed5425a10a8a0bd01762f7f0c9244081d86a921",
      member: "lib/libpdfium.dylib",
      as: "libpdfium.dylib",
    },
  },
  "linux-x64": {
    ort: {
      url: `${PYPI}/95/df/5486ab03e9be288d5268867054c8b04bebcf95bfd12e801c05cc67703dab/onnxruntime-1.28.0-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl`,
      sha256: "0a83bdb70d143cede762b677789bf2a7acca54b3fb82565601d5c30695aa933c",
      member: /^onnxruntime\/capi\/libonnxruntime\.so\.[\d.]+$/,
      as: "libonnxruntime.so",
    },
    pdfium: {
      url: `${PDFIUM}/pdfium-linux-x64.tgz`,
      sha256: "7358c15e26a746cd67854887ea11b3b807c436056788eee9294fb972b8f8e0be",
      member: "lib/libpdfium.so",
      as: "libpdfium.so",
    },
  },
};

/** The license files each archive carries, shipped beside the libraries in `licenses/<name>/`. */
const LICENSES = {
  onnxruntime: /^onnxruntime\/(LICENSE|ThirdPartyNotices\.txt)$/,
  pdfium: /^(LICENSE|licenses\/[^/]+)$/,
};

function hostPlatform() {
  if (process.platform === "win32" && process.arch === "x64") return "win-x64";
  if (process.platform === "darwin" && process.arch === "arm64") return "mac-arm64";
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64";
  throw new Error(`No OCR runtime for ${process.platform}-${process.arch} (PageWise 31 needs Windows x64, Apple Silicon or Linux x64)`);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function download(url, expected) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (got !== expected) throw new Error(`${url}: SHA-256 ${got}, expected ${expected}`);
  return buf;
}

const matches = (name, member) => (typeof member === "string" ? name === member : member.test(name));

/** Every member of a .tgz (ustar, as the PDFium builds are) whose name matches. */
export function fromTgz(tgz, member, all = false) {
  const found = [];
  const tar = gunzipSync(tgz);
  for (let off = 0; off + 512 <= tar.length; ) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, len) => header.subarray(start, start + len).toString("latin1").replace(/\0.*$/s, "");
    const name = (field(345, 155) ? `${field(345, 155)}/` : "") + field(0, 100);
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    const clean = name.replace(/^\.\//, "");
    if ((type === "0" || type === "") && matches(clean, member)) {
      const data = tar.subarray(off + 512, off + 512 + size);
      if (!all) return data;
      found.push({ name: clean, data });
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  if (all) return found;
  throw new Error(`${member} not in archive`);
}

/** Every member of a zip (a wheel) whose name matches, through its central directory. */
export function fromZip(zip, member, all = false) {
  const found = [];
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) throw new Error("not a zip");
  const entries = zip.readUInt16LE(eocd + 10);
  let off = zip.readUInt32LE(eocd + 16);
  for (let i = 0; i < entries; i++) {
    const method = zip.readUInt16LE(off + 10);
    const compressed = zip.readUInt32LE(off + 20);
    const nameLen = zip.readUInt16LE(off + 28);
    const extraLen = zip.readUInt16LE(off + 30);
    const commentLen = zip.readUInt16LE(off + 32);
    const local = zip.readUInt32LE(off + 42);
    const name = zip.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    if (matches(name, member)) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const raw = zip.subarray(start, start + compressed);
      if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported compression ${method}`);
      const data = method === 0 ? raw : inflateRawSync(raw);
      if (!all) return data;
      found.push({ name, data });
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (all) return found;
  throw new Error(`${member} not in archive`);
}

/** True when `path` holds a file whose digest is `expected`. */
function inPlace(path, expected) {
  return existsSync(path) && sha256(readFileSync(path)) === expected;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const platform = opt("--platform") ?? hostPlatform();
  const out = opt("--out") ?? join(ROOT, "src-tauri", "resources", "ocr");
  const libs = PLATFORMS[platform];
  if (!libs) throw new Error(`Unknown platform ${platform}; one of ${Object.keys(PLATFORMS).join(", ")}`);

  mkdirSync(join(out, "models"), { recursive: true });
  for (const m of MODEL_FILES) {
    const dest = join(out, "models", m.name);
    if (inPlace(dest, m.sha256)) continue;
    writeFileSync(dest, await download(`${MODELS}/${m.name}`, m.sha256));
    console.log(`[ocr-runtime] ${m.name}`);
  }
  // A library's digest is the archive's; the extracted file is recorded beside it.
  for (const [name, lib] of [["onnxruntime", libs.ort], ["pdfium", libs.pdfium]]) {
    const dest = join(out, lib.as);
    const stamp = `${dest}.sha256`;
    const licenses = join(out, "licenses", name);
    const current =
      existsSync(dest) && existsSync(stamp) && existsSync(licenses) && readFileSync(stamp, "utf8").trim() === `${lib.sha256} ${sha256(readFileSync(dest))}`;
    if (current) continue;
    const archive = await download(lib.url, lib.sha256);
    const zip = lib.url.endsWith(".whl");
    const file = zip ? fromZip(archive, lib.member) : fromTgz(archive, lib.member);
    mkdirSync(licenses, { recursive: true });
    for (const l of zip ? fromZip(archive, LICENSES[name], true) : fromTgz(archive, LICENSES[name], true)) {
      writeFileSync(join(licenses, l.name.split("/").pop()), l.data);
    }
    writeFileSync(dest, file);
    writeFileSync(stamp, `${lib.sha256} ${sha256(file)}\n`);
    console.log(`[ocr-runtime] ${lib.as} (${(file.length / 1e6).toFixed(1)} MB) and its licenses`);
  }
  if (platform === "win-x64") {
    if (process.platform !== "win32") {
      console.warn("[ocr-runtime] the Visual C++ runtime is copied only on Windows; a Windows bundle needs it");
    } else {
      mkdirSync(join(out, "vcrt"), { recursive: true });
      const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
      for (const dll of VC_RUNTIME) {
        if (!existsSync(join(system, dll))) throw new Error(`${dll} is not in ${system}: install the Visual C++ Redistributable (x64)`);
        copyFileSync(join(system, dll), join(out, "vcrt", dll));
      }
    }
  }
  console.log(`[ocr-runtime] ${platform} runtime in ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`[ocr-runtime] ${err.message}`);
    process.exit(1);
  });
}
