/**
 * pdf.js's worker with one shortcut (55.0), put in as the app is built.
 *
 * A scanner writes its colours with a profile, nearly always sRGB or its grey: the colours the screen has already.
 * pdf.js then leaves the browser's own JPEG decoder aside, decodes in JavaScript and runs every pixel through the
 * profile, 0.7–1.2 s a page at 300 dpi. A profile that changes nothing is the plain colour space.
 */

/** The plain space when no colour of a grid through `icc` moves by more than 2 of 255; else `icc` itself. */
export function plainIfSame(icc, components, plain) {
  if (components !== 1 && components !== 3) return icc;
  const seen = new Uint8Array(3);
  const moves = (color) => {
    icc.getRgbItem(components === 1 ? [color[0] / 255] : color.map((n) => n / 255), 0, seen, 0);
    return color.some((n, i) => Math.abs(seen[i] - n) > 2);
  };
  const steps = [0, 16, 48, 80, 128, 176, 208, 240, 255];
  for (const r of steps) {
    if (moves([r, r, r])) return icc;
    if (components === 3) for (const g of steps) for (const b of steps) if (moves([r, g, b])) return icc;
  }
  return components === 1 ? plain.gray : plain.rgb;
}

const MADE = /new IccColorSpace\((\w+)\.getBytes\(\),"ICCBased",(\w+)\)/g;

/** The worker's source with the shortcut; throws when pdf.js no longer reads as it did. */
export function withPlainProfiles(source) {
  const found = source.match(MADE)?.length ?? 0;
  if (found !== 1) throw new Error(`[pdf-worker] expected one place where pdf.js makes an ICC colour space, found ${found}: see scripts/pdf-worker.mjs`);
  return source.replace(MADE, (made, _stream, components) => `(${plainIfSame.toString()})(${made},${components},this)`);
}
