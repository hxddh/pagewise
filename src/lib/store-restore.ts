import { restoreStoreFile } from "./atomic-store";
import { flushBeforeExit } from "./exit-flush";
import { reopenAfterReload } from "../hooks/useOpenPathEvent";

/**
 * Put a damaged store's last good copy back and start over from it. What was made since the damage is in memory
 * only, so it is saved first, beside what the copy holds: the reload took it (57.0).
 */
export async function restoreAndReload(file: string, reload: () => void = () => window.location.reload(), reopen?: string): Promise<"reloading" | "none" | "unsaved"> {
  if (!(await restoreStoreFile(file).catch(() => false))) return "none";
  if (!(await flushBeforeExit("close"))) return "unsaved";
  if (reopen) reopenAfterReload(reopen);
  reload();
  return "reloading";
}
