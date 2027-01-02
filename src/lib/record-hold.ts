/**
 * A document whose record may be another's (61.0): another file was saved under its name. Its stores wait here before they
 * read or write what is kept under that name, until its text has been compared. Without one on hold they do not wait.
 */
const holds = new Map<string, Promise<unknown>>();

/** Hold the record at `path` until `known` settles. */
export function holdRecord(path: string, known: Promise<unknown>): void {
  const settled = known.then(
    () => {},
    () => {},
  );
  holds.set(path, settled);
  void settled.then(() => holds.get(path) === settled && holds.delete(path));
}

export const recordHeld = (path: string): boolean => holds.has(path);

export async function recordFree(path: string): Promise<void> {
  while (holds.has(path)) await holds.get(path);
}

const PARKED = "pagewise-parked:";

/** The name the record of a document is kept under when its file's name is another's: no file has it. */
export const parkedName = (path: string, identity: string): string => `${PARKED}${identity.replaceAll(":", "-")}:${path}`;

/** The name the file of a parked record had, or null for a file's own name. */
export function unparked(name: string): string | null {
  return name.startsWith(PARKED) ? name.slice(name.indexOf(":", PARKED.length) + 1) : null;
}
