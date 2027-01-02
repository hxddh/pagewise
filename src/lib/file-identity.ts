import { invokeCmd } from "./invoke-cmd";
import { unparked } from "./record-hold";
import { isTauriRuntime } from "./runtime";

/**
 * What a file is, independent of where it is: a fingerprint of its whole content and length (see
 * `file_identity_cmd`), the second key the reader's work is stored under, so a rename or a move keeps it.
 * `""` when none can be had (browser dev runtime, unreadable file): such a document is found by path alone.
 */
export async function fileIdentity(path: string): Promise<string> {
  if (!isTauriRuntime()) return "";
  try {
    const id = await invokeCmd<string>("file_identity_cmd", { path });
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

/**
 * Whether a record's original file is still at `path` (30.1, v31.2): only one gone from there (renamed, deleted) was moved.
 * One whose drive is away is there as far as its record goes, which a copy opened elsewhere takes a copy of (60.0).
 * Edited since it was copied, it is still the original and keeps its record. `openedAs`, the document the record is
 * wanted for, may be that very file, renamed by letter case (59.0).
 *
 * With `identity`, whether the file there is still that content (54.0): another one saved under its name is not,
 * and of one that is away it cannot be said.
 * A file that cannot be read, or that Rust does not know, counts as the one it was.
 */
export async function stillThere(path: string, identity?: string, openedAs?: string): Promise<boolean> {
  if (!isTauriRuntime() || unparked(path) !== null) return false;
  const state = await invokeCmd<string>("record_file_cmd", { path, openedAs, identity }).catch(() => "unknown");
  if (state === "away") return identity === undefined;
  return state !== "gone" && state !== "renamed" && state !== "other";
}

/** Whether there is surely no file at `path` any more, for a record that is offered to another (61.0). */
export async function surelyGone(path: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return unparked(path) !== null || (await invokeCmd<string>("record_file_cmd", { path }).catch(() => "unknown")) === "gone";
}
