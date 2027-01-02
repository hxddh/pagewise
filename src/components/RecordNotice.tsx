import { useState } from "react";
import { useStoreStates } from "../hooks/useStoreStates";
import { useToast } from "../hooks/useToast";
import { useI18n } from "../i18n";
import type { FoundRecord } from "../lib/document-record";
import { dismissStoreState, type StoreState } from "../lib/store-health";
import { restoreAndReload } from "../lib/store-restore";
import { Button } from "./ui/Button";

/** What each file holds. */
const HOLDS: Record<string, string> = {
  "marks.json": "recordNotice.marks",
  "findings.json": "recordNotice.findings",
  "pagewise-v3-chats.json": "recordNotice.chats",
  "reader-context.json": "recordNotice.aboutYou",
};

/** "10:32" of today, and the day of another. */
function whenOf(at: number, locale: string | undefined): string {
  const [then, now] = [new Date(at), new Date()];
  const time = then.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (then.toDateString() !== now.toDateString()) return then.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const today = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "day");
  return locale?.startsWith("zh") ? `${today} ${time}` : `${today}, ${time}`;
}

/** The one state worth a line: one that holds work back goes before one that only tells. */
function firstOf(states: readonly StoreState[]): StoreState | undefined {
  return states.find((s) => s.problem === "damaged" && s.backupAt !== null) ?? states[0];
}

interface RecordNoticeProps {
  /** The open document, to come back to after a restore. */
  path: string;
  found: FoundRecord | null;
  take: () => Promise<boolean>;
  decline: () => Promise<void>;
}

/**
 * What the reader has to decide about their own work (61.0), on one line over the page: a file that is another one, or
 * the edited one of a record, or a store that is damaged. One at a time, and there until it is answered: as a toast it
 * was gone with its button.
 */
export function RecordNotice({ path, found, take, decline }: RecordNoticeProps) {
  const { t, locale: language } = useI18n();
  const locale = language ?? undefined;
  const { showToast } = useToast();
  const state = firstOf(useStoreStates());
  const [working, setWorking] = useState(false);
  const during = async (work: () => Promise<unknown>) => {
    setWorking(true);
    await work().finally(() => setWorking(false));
  };
  const holdsBack = state?.problem === "damaged" && state.backupAt !== null;

  if (state && (holdsBack || !found)) {
    const what = t(HOLDS[state.file] ?? "recordNotice.data");
    const know = { label: t("recordNotice.know"), onClick: () => dismissStoreState(state.file), plain: false };
    if (state.problem === "newer") return <Line text={t("recordNotice.newer", { what })} actions={[know]} />;
    if (state.backupAt === null) return <Line text={t("recordNotice.noBackup", { what })} actions={[know]} />;
    const restore = async () => {
      const outcome = await restoreAndReload(state.file, undefined, path);
      if (outcome === "none") showToast(t("toast.storeRestoreNone", { file: state.file }), "error");
      if (outcome === "unsaved") showToast(t("toast.closeUnsaved"), "error");
    };
    return (
      <Line
        text={state.backupAt ? t("recordNotice.damagedAt", { what, when: whenOf(state.backupAt, locale) }) : t("recordNotice.damaged", { what })}
        actions={[{ label: t("recordNotice.restore"), onClick: () => void during(restore), plain: false }]}
        working={working}
      />
    );
  }
  if (!found) return null;

  const list = (words: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(words);
  const has = (["marks", "findings", "questions"] as const).filter((kind) => found[kind] > 0);
  const takeIt = () => void during(async () => (await take().catch(() => false)) || showToast(t("recordNotice.later"), "error"));
  const leaveIt = () => void during(decline);
  if (found.kind === "replaced") {
    const what = list(has.map((kind) => t(kind === "questions" ? "recordNotice.chats" : `recordNotice.${kind}`)));
    return (
      <Line
        text={t("recordNotice.replaced", { what })}
        actions={[
          { label: t("recordNotice.keep"), onClick: takeIt, plain: true },
          { label: t("recordNotice.anew"), onClick: leaveIt, plain: false },
        ]}
        working={working}
      />
    );
  }
  const what = list(has.map((kind) => t(`recordNotice.${kind}Count`, { count: found[kind] })));
  return (
    <Line
      text={t("recordNotice.lost", { name: found.name, what })}
      actions={[
        { label: t("recordNotice.no"), onClick: leaveIt, plain: true },
        { label: t("recordNotice.take"), onClick: takeIt, plain: false },
      ]}
      working={working}
    />
  );
}

function Line({ text, actions, working = false }: { text: string; actions: { label: string; onClick: () => void; plain: boolean }[]; working?: boolean }) {
  return (
    <div className="record-notice" role="status">
      <span className="record-notice-text">{text}</span>
      {actions.map(({ label, onClick, plain }) => (
        <Button key={label} variant={plain ? "ghost" : "secondary"} size="sm" disabled={working} onClick={onClick}>
          {label}
        </Button>
      ))}
    </div>
  );
}
