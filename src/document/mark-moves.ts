/**
 * When marks are brought to their words (`mark-locate.ts`, loaded once there is a mark to look for): the
 * document's text is in and its marks are read, and again as OCR reads more of a scan.
 */
import { docCache } from "../lib/doc-cache";
import { getMarks, marksComplete, subscribeMarks } from "../lib/mark-store";
import { onOcrTextReplaced } from "../lib/ocr/ocr-events";

/** Soon for marks over the wrong words; what stands around the others is kept once the reader is reading. */
const SOON_MS = 60;
const LATER_MS = 1_500;
/** Pages of a scan come one by one: marks still lost are looked for this often among them. */
const AGAIN_MS = 5_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let due = 0;
/** The document it is for: another opened meanwhile takes its place, as only one is open. */
let dueFor = "";
let running: Promise<void> | null = null;
/** The version whose marks were looked for once already. */
let looked = "";

function look(path: string): void {
  const doc = docCache.get(path);
  if (!doc?.stamp || doc.extracting || !marksComplete(path)) {
    if (!doc) void import("./mark-locate").then((m) => m.forgetBook(path), () => {});
    return;
  }
  const { stamp } = doc;
  const marks = getMarks(path);
  const astray = marks.some((m) => m.stamp !== stamp);
  const again = looked === `${path}\u0000${stamp}`;
  // Those put there by the runs are looked at once, whether they are on their words (56.0).
  if (!astray && !marks.some((m) => !m.around || (m.kind === "region" && !m.around.picture) || (!again && (m.places || m.origin === "assistant")))) return;
  const wait = !astray ? LATER_MS : again ? AGAIN_MS : SOON_MS;
  const at = Date.now() + wait;
  if (timer && dueFor === path && due <= at) return;
  if (timer) clearTimeout(timer);
  [due, dueFor] = [at, path];
  timer = setTimeout(() => {
    timer = null;
    looked = `${path}\u0000${stamp}`;
    running = (running ?? Promise.resolve())
      .then(() => import("./mark-locate"))
      .then((m) => m.locateMarks(path))
      // The file changed under the search, or could not be read: the next version, or page, looks again.
      .catch(() => {});
  }, wait);
}

export function followMarks(): () => void {
  const stops = [
    docCache.subscribe(look),
    subscribeMarks(look),
    onOcrTextReplaced((path) => void import("./mark-locate").then((m) => m.forgetBook(path), () => {})),
  ];
  return () => {
    stops.forEach((stop) => stop());
    if (timer) clearTimeout(timer);
    timer = null;
    looked = "";
  };
}
