import { useEffect, useState } from "react";
import { ClipboardList, FilePenLine, X } from "lucide-react";
import { useI18n } from "../i18n";
import {
  BUILTIN_PLAYBOOKS,
  buildDraftFromRecordPrompt,
  buildPlaybookPrompt,
  parseCustomPlaybook,
} from "../lib/playbooks";
import { startChecklistTask } from "../lib/checklist-task";
import type { Playbook } from "../lib/playbooks";
import { loadChecklists, removeChecklist, saveChecklist, type SavedChecklist } from "../lib/saved-checklists";
import { Button } from "./ui/Button";
import { TextArea } from "./ui/Field";

/**
 * The Record panel's Playbooks bar and drawer (42.0; its own component since
 * v44). Every action here is a prompt for the assistant: a built-in playbook,
 * the reader's own checklist, or a memo drafted from the record — which the
 * assistant lists itself, so this sends it at once rather than inlining
 * entries the panel had to look up first.
 *
 * A checklist the reader runs is kept (`saved-checklists.ts`) and offered
 * again beside the built-in ones, with a way to forget it.
 */
export function PlaybookBar({
  path,
  hasEntries,
  disabled = false,
  onRunPrompt,
}: {
  /** The document the checklist runs on: its run becomes a task kept for it (46.0, checklist-task.ts). */
  path: string;
  hasEntries: boolean;
  /** A send is being prepared (47.0.1): what would start a run waits, so no task or relay starts for nothing. */
  disabled?: boolean;
  onRunPrompt: (prompt: string, opts?: { checklist?: boolean }) => void;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const [saved, setSaved] = useState<SavedChecklist[]>([]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void loadChecklists().then((list) => live && setSaved(list));
    return () => {
      live = false;
    };
  }, [open]);

  const runPlaybook = (pb: Playbook) => {
    if (disabled) return;
    setOpen(false);
    startChecklistTask(path, pb, locale);
    onRunPrompt(buildPlaybookPrompt(pb, locale), { checklist: true });
  };

  const runChecklist = (text: string) => {
    if (disabled) return;
    const parsed = parseCustomPlaybook(text, undefined, locale);
    if (!parsed) return;
    setCustom("");
    runPlaybook(parsed);
    void saveChecklist(text).then(setSaved, () => {});
  };

  return (
    <>
      <div className="record-playbook-bar">
        <Button
          variant={open ? "secondary" : "ghost"}
          size="sm"
          className="record-playbook-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <ClipboardList size={13} aria-hidden />
          {t("playbooks.title")}
        </Button>
        {hasEntries && (
          <Button
            variant="ghost"
            size="sm"
            className="record-draft-btn"
            disabled={disabled}
            onClick={() => onRunPrompt(buildDraftFromRecordPrompt(locale))}
          >
            <FilePenLine size={13} aria-hidden />
            {t("record.draftFromRecord")}
          </Button>
        )}
      </div>

      {open && (
        <div className="record-playbook-drawer">
          <div className="record-playbook-presets">
            {BUILTIN_PLAYBOOKS.map((pb) => (
              // raw-button: structured playbook preset card inside RecordPanel
              <button
                key={pb.id}
                type="button"
                className="record-playbook-card"
                disabled={disabled}
                onClick={() => runPlaybook(pb)}
              >
                <span className="record-playbook-card-title">{t(pb.titleKey)}</span>
                <span className="record-playbook-card-desc">{t(pb.descKey)}</span>
              </button>
            ))}
            {saved.map((c) => (
              <div key={c.id} className="record-playbook-saved">
                {/* raw-button: the reader's saved checklist, a card like the presets beside it */}
                <button type="button" className="record-playbook-card" disabled={disabled} onClick={() => runChecklist(c.text)}>
                  <span className="record-playbook-card-title">{c.name || t("playbooks.customTitle")}</span>
                  <span className="record-playbook-card-desc">{t("playbooks.savedDesc")}</span>
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="record-playbook-forget"
                  aria-label={t("playbooks.forget", { name: c.name })}
                  title={t("playbooks.forget", { name: c.name })}
                  onClick={() => void removeChecklist(c.id).then(setSaved, () => {})}
                >
                  <X size={12} aria-hidden />
                </Button>
              </div>
            ))}
          </div>
          <div className="record-playbook-custom">
            <TextArea
              className="record-playbook-textarea"
              rows={3}
              value={custom}
              placeholder={t("playbooks.customPlaceholder")}
              aria-label={t("playbooks.customTitle")}
              onChange={(e) => setCustom(e.target.value)}
            />
            <Button variant="secondary" size="sm" disabled={disabled || !custom.trim()} onClick={() => runChecklist(custom)}>
              {t("playbooks.runCustom")}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
