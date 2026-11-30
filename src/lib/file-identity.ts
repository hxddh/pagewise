import { invokeCmd } from "./invoke-cmd";
import { isTauriRuntime } from "./runtime";
import { checkRecentPaths } from "./allowed-paths";

/**
 * What a file is, independent of where it is: a content fingerprint (head, tail and length — see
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
 * Whether a record's original file is still at `path` (30.1, v31.2): only one gone from there (renamed, deleted,
 * drive offline) was moved. Edited since it was copied, it is still the original and keeps its record.
 */
export async function stillThere(path: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const [status] = await checkRecentPaths([path]);
  return status !== "offline";
}
