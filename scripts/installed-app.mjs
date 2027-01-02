#!/usr/bin/env node
/**
 * The installed app opens a document (48.0): the two parts of the check that
 * are the same on every platform. `.github/workflows/installed-app.yml` does
 * the rest — download, install, launch, screenshot.
 *
 *   node scripts/installed-app.mjs fixture out.pdf     a one-page PDF, mostly one colour
 *   node scripts/installed-app.mjs check shot.png      fails unless that colour is on screen
 *   node scripts/installed-app.mjs start file, times file      notes a launch; how long its window and first page took (52.0)
 *   node scripts/installed-app.mjs lights shot.png     macOS: fails unless the window's buttons stand level with the title
 *
 * The page is a block of a colour no part of the app, a desktop or a runner's
 * wallpaper uses, so finding it means the installed app started, took the file
 * it was handed, and its PDF engine drew it.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

/** Magenta. Matched loosely: a screenshot is in the display's colour space, not sRGB. */
const isMark = (r, g, b) => r > 170 && g < 90 && b > 90 && b < 230 && r - g > 110;
/** Share of the screen it must cover: a fit-width page covers far more, a stray icon far less. */
const MIN_SHARE = 0.02;

/** `marked`: with a highlight over its heading, as "PDF with evidence" writes one (`annotate.rs`), for `installed-journey.mjs` (60.0). */
export function fixturePdf({ marked = false, title = "PageWise installed-app check", pictured = true, pages = 1 } = {}) {
  // The colour is a picture's (61.0): filled by the page itself it was drawn where pictures were not, and 60.0.0 passed; a small one it drew too.
  const picture = deflateSync(Buffer.alloc(400 * 480 * 3, Buffer.from([217, 13, 153]))).toString("hex");
  const content = `${pictured ? "q 468 0 0 560 72 72 cm /Im Do Q " : ""}BT /F1 28 Tf 72 690 Td (${title}) Tj ET`;
  // The pages after the first are the same again, behind everything else.
  const more = Array.from({ length: pages - 1 });
  const last = marked ? 7 : 6;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [3 0 R${more.map((_, i) => ` ${last + 1 + i} 0 R`).join("")}] /Count ${pages} >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im 6 0 R >> >>${marked ? " /Annots [7 0 R]" : ""} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Type /XObject /Subtype /Image /Width 400 /Height 480 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode] /Length ${picture.length + 1} >>\nstream\n${picture}>\nendstream`,
    ...(marked
      ? ["<< /Type /Annot /Subtype /Highlight /Rect [72 684 440 714] /QuadPoints [72 714 440 714 72 684 440 684] /C [1 0.82 0.2] /F 4 /P 3 0 R /NM (pagewise-m-journey) /T (Reader \\267 PageWise) /Contents (Kept) >>"]
      : []),
    ...more.map(() => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im 6 0 R >> >> >>"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1");
}

/** An 8-bit RGB or RGBA PNG's pixels — what every screenshot tool used here writes. */
export function decodePng(file) {
  let at = 8;
  let header = null;
  const data = [];
  while (at < file.length) {
    const length = file.readUInt32BE(at);
    const type = file.toString("latin1", at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], kind: body[9], interlaced: body[12] };
    if (type === "IDAT") data.push(body);
    at += length + 12;
  }
  if (!header || header.depth !== 8 || header.interlaced || ![2, 6].includes(header.kind)) {
    throw new Error(`not an 8-bit RGB(A) PNG: ${JSON.stringify(header)}`);
  }
  const { width, height } = header;
  const channels = header.kind === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + guess) & 255;
    }
  }
  return { width, height, channels, pixels };
}

/** The share of the picture that is the fixture's colour. */
export function markShare({ width, height, channels, pixels }) {
  let marked = 0;
  for (let i = 0; i < pixels.length; i += channels) if (isMark(pixels[i], pixels[i + 1], pixels[i + 2])) marked++;
  return marked / (width * height);
}

/**
 * How dark the words under the fixture's highlight are, 0 to 255; null when no highlight is on the screen (61.0).
 * In WebKit the highlight lay over its words for many releases: black came out as 140.
 */
export function darkestUnderMark({ width, height, channels, pixels }) {
  const at = (x, y) => pixels.subarray((y * width + x) * channels, (y * width + x) * channels + 3);
  const yellow = ([r, g, b]) => r > 200 && g > 180 && b < 190 && r - b > 50;
  // Its rows are those with a long run of yellow: an icon, or a desktop's sand, has none beside white paper's.
  let [x0, x1, y0, y1] = [Infinity, -1, Infinity, -1];
  for (let y = 0; y < height; y++) {
    let [first, last, count] = [-1, -1, 0];
    let best = [0, -1, -1];
    // Letters part it; the mark's dot in the margin, far off on the same line, is no part of it.
    for (let x = 0; x < width; x++) {
      if (!yellow(at(x, y))) continue;
      if (first < 0 || x - last > width * 0.06) [first, count] = [x, 0];
      last = x;
      if (++count > best[0]) best = [count, first, last];
    }
    [count, first, last] = best;
    if (count < width * 0.1) continue;
    [x0, x1, y0, y1] = [Math.min(x0, first), Math.max(x1, last), Math.min(y0, y), Math.max(y1, y)];
  }
  if (x1 < 0) return null;
  const inset = Math.round((x1 - x0) * 0.1);
  let darkest = 255;
  for (let y = y0; y <= y1; y++) for (let x = x0 + inset; x <= x1 - inset; x++) darkest = Math.min(darkest, Math.max(...at(x, y)));
  return darkest;
}

/**
 * What the app wrote to `PAGEWISE_TIMES`, each run's lines after its own `start`:
 * milliseconds from launch to the window and to the first page. Recorded, not
 * gated (52.0): how much one runner differs from the next is not known yet.
 */
export function launchTimes(text) {
  const runs = [];
  for (const line of text.split(/\r?\n/)) {
    const [what, at] = line.trim().split(" ");
    if (what === "start") runs.push({ start: Number(at) });
    else if (runs.length > 0 && at) runs.at(-1)[what] ??= Number(at) - runs.at(-1).start;
  }
  return runs.map(({ window, page }) => ({ window, page }));
}

/** The most the middle of the window's buttons may be from the middle of the title beside them, in points. */
const MAX_TILT = 2.5;

/**
 * macOS: how far the close, minimise and zoom buttons stand above (negative) or
 * below the document's name in the header (50.0). They were 4 pt high for two
 * releases and 8 in a third, in screenshots a person had looked at.
 */
export function lightsTilt({ width, height, channels, pixels }) {
  const at = (x, y) => pixels.subarray((y * width + x) * channels, (y * width + x) * channels + 3);
  const red = ([r, g, b]) => r > 215 && g < 125 && b < 125;
  const green = ([r, g, b]) => g > 150 && r < 110 && b < 130;
  // Below the menu bar, in the window's own corner; a Retina screenshot has two pixels to the point.
  const scale = width > 1600 ? 2 : 1;
  const box = (is) => {
    const found = { x0: Infinity, x1: -1, y0: Infinity, y1: -1 };
    for (let y = 26 * scale; y < Math.min(height, 90 * scale); y++) {
      for (let x = 0; x < Math.min(width, 100 * scale); x++) {
        if (!is(at(x, y))) continue;
        found.x0 = Math.min(found.x0, x);
        found.x1 = Math.max(found.x1, x);
        found.y0 = Math.min(found.y0, y);
        found.y1 = Math.max(found.y1, y);
      }
    }
    return found.x1 < 0 ? null : found;
  };
  const yellow = ([r, g, b]) => r > 215 && g > 160 && b < 110;
  const [close, minimize, zoom] = [box(red), box(yellow), box(green)];
  if (!close || !minimize || !zoom || zoom.x0 <= minimize.x1 || minimize.x0 <= close.x1) return null;
  const middle = (close.y0 + close.y1) / 2;
  // The name: what stands out from the header between the buttons and a hundred points on.
  const ground = at(zoom.x1 + 6 * scale, Math.round(middle));
  let [top, bottom] = [Infinity, -1];
  for (let y = Math.round(middle - 14 * scale); y <= middle + 20 * scale; y++) {
    for (let x = zoom.x1 + 8 * scale; x < zoom.x1 + 100 * scale; x++) {
      const p = at(x, y);
      if (Math.abs(p[0] - ground[0]) + Math.abs(p[1] - ground[1]) + Math.abs(p[2] - ground[2]) < 200) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (bottom < 0) return null;
  // The one furthest off speaks for all three: the green one stood 8 pt high beside two that were level (51.0).
  const tilts = [close, minimize, zoom].map((b) => ((b.y0 + b.y1) / 2 - (top + bottom) / 2) / scale);
  return tilts.reduce((worst, tilt) => (Math.abs(tilt) > Math.abs(worst) ? tilt : worst));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , command, path] = process.argv;
  if (command === "fixture" && path) {
    writeFileSync(path, fixturePdf());
  } else if (command === "check" && path) {
    const share = markShare(decodePng(readFileSync(path)));
    console.log(`${path}: the document covers ${(share * 100).toFixed(1)}% of the screen`);
    if (share < MIN_SHARE) {
      console.error(`::error::the installed app did not draw the document it was opened with (needs ${MIN_SHARE * 100}%)`);
      process.exit(1);
    }
  } else if (command === "start" && path) {
    appendFileSync(path, `start ${Date.now()}\n`);
  } else if (command === "times" && path) {
    const ms = (n) => (n === undefined ? "not recorded" : `${n} ms`);
    const said = launchTimes(existsSync(path) ? readFileSync(path, "utf8") : "")
      .map((r, i) => `- launch ${i + 1}: window ${ms(r.window)}, first page ${ms(r.page)}`)
      .join("\n");
    console.log(said);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${process.env.RUNNER_OS}** ${process.env.ASSET ?? ""}\n\n${said}\n`);
  } else if (command === "lights" && path) {
    const tilt = lightsTilt(decodePng(readFileSync(path)));
    console.log(`${path}: the window's buttons are ${tilt === null ? "not found" : `${tilt.toFixed(1)} pt from the middle of the title`}`);
    if (tilt === null || Math.abs(tilt) > MAX_TILT) {
      console.error(`::error::the window's buttons are not level with the title (at most ${MAX_TILT} pt; see TRAFFIC_LIGHTS in src-tauri/src/lib.rs)`);
      process.exit(1);
    }
  } else {
    console.error("usage: installed-app.mjs fixture <out.pdf> | check <shot.png> | start <file> | times <file> | lights <shot.png>");
    process.exit(2);
  }
}
