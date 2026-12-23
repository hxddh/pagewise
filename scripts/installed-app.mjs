#!/usr/bin/env node
/**
 * The installed app opens a document (48.0): the two parts of the check that
 * are the same on every platform. `.github/workflows/installed-app.yml` does
 * the rest — download, install, launch, screenshot.
 *
 *   node scripts/installed-app.mjs fixture out.pdf     a one-page PDF, mostly one colour
 *   node scripts/installed-app.mjs check shot.png      fails unless that colour is on screen
 *
 * The page is a block of a colour no part of the app, a desktop or a runner's
 * wallpaper uses, so finding it means the installed app started, took the file
 * it was handed, and its PDF engine drew it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

/** Magenta. Matched loosely: a screenshot is in the display's colour space, not sRGB. */
const isMark = (r, g, b) => r > 170 && g < 90 && b > 90 && b < 230 && r - g > 110;
/** Share of the screen it must cover: a fit-width page covers far more, a stray icon far less. */
const MIN_SHARE = 0.02;

export function fixturePdf() {
  const content = "0.85 0.05 0.60 rg 72 72 468 560 re f 0 g BT /F1 28 Tf 72 690 Td (PageWise installed-app check) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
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
  } else {
    console.error("usage: installed-app.mjs fixture <out.pdf> | check <shot.png>");
    process.exit(2);
  }
}
