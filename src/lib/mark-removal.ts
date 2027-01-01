import { removeMark, restoreMark, type Mark } from "./mark-store";

type Toast = (message: string, tone: "default", action: { label: string; onClick: () => void }) => void;

/** Takes one mark off, with Undo beside the word of it: from its bar, its menu, the record or the Delete key (60.0). */
export function takeMarkOff(path: string, mark: Mark, t: (key: string) => string, showToast?: Toast): void {
  removeMark(path, mark.id);
  showToast?.(t("toast.markDeleted"), "default", { label: t("nativeMenu.undo"), onClick: () => restoreMark(path, mark) });
}
