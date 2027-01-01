/**
 * pdf.js's worker with two changes, put in as the app is built: the letters' places (60.0), below, and a shortcut (55.0).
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

/**
 * Where a text item's letters are (60.0). pdf.js answers a run's words and its whole width, and its text layer spreads
 * the one evenly over the other: in a justified line a word was lit up to 9 px beside itself. It knows each glyph's
 * place as it reads, so each is noted on the item here: `at[i]` is how far along the run character `i` begins, in
 * ten-thousandths of its width, and the last is where the run ends. A space begins where the letter before it ends.
 */
export function noteGlyph(item, unicode, advance) {
  // For every glyph of a page: no more work than this.
  const t = item.transform;
  if (!item.at) {
    const [x, y] = item.vertical ? [-t[2], -t[3]] : [t[0], t[1]];
    const size = Math.hypot(x, y) || 1;
    item.at = [];
    item.to = 0;
    item.along = { x: x / size, y: y / size };
  }
  const { at, along, to } = item;
  while (at.length < item.str.length) at.push(to);
  if (advance) item.to = (item.prevTransform[4] - t[4]) * along.x + (item.prevTransform[5] - t[5]) * along.y;
  at.push(item.to - Math.abs(advance) * item.textAdvanceScale);
  item.str.push(unicode);
}

/** The places for `text`, which is the item's letters with its ligatures spelled out and, in Hebrew, in reading order. */
export function placesOf(item, text) {
  const { at, to, str } = item;
  item.at = undefined;
  const size = Math.abs(item.vertical ? item.totalHeight : item.totalWidth);
  if (!at || !size) return undefined;
  while (at.length <= str.length) at.push(to);
  const places = [];
  const note = (along) => places.push(Math.round((along / size) * 1e4));
  let same = str.length === text.length;
  for (let i = 0; same && i < str.length; i += 1) same = str[i] === text[i];
  if (same) {
    for (const along of at) note(along);
    return places;
  }
  let read = "";
  for (let i = 0; i < str.length; i += 1) {
    const letters = /[\u00a0\u037e\u0eb3\u2000-\u200a\u202f\ufb00-\ufdfb\ufe71-\ufe7d]/.test(str[i]) ? str[i].normalize("NFKC") : str[i];
    for (let k = 0; k < letters.length; k += 1) note(at[i] + ((at[i + 1] - at[i]) * k) / letters.length);
    read += letters;
  }
  note(to);
  if (read === text) return places;
  return [...read].reverse().join("") === text ? places.reverse() : undefined;
}

const PUSHED = /(\w+)\|\|(\w+)\.str\.push\((\w+)\)(?=;)/g;
const ADVANCE = /([\w$]+)\.width\+=([\w$]+)\}if\(\2\)\{\1\.prevTransform=/;
const ANSWERED = /\{str:(\w+)\.str,dir:\1\.dir,width:Math\.abs\((\w+)\.totalWidth\)/g;

/** The worker's source with the places; throws when pdf.js no longer reads as it did. */
export function withPlaces(source) {
  const advance = source.match(ADVANCE)?.[2];
  const found = [source.match(PUSHED)?.length ?? 0, source.match(ANSWERED)?.length ?? 0];
  if (!advance || found.some((n) => n !== 1)) throw new Error(`[pdf-worker] expected one place where pdf.js reads a glyph and one where it answers a run, found ${found}: see scripts/pdf-worker.mjs`);
  return `${source
    .replace(PUSHED, (_, skip, item, glyph) => `${skip}||noteGlyph(${item},${glyph},${advance})`)
    .replace(ANSWERED, (made, text, item) => `{at:placesOf(${item},${text}.str),${made.slice(1)}`)}\n${noteGlyph}\n${placesOf}`;
}
