import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";
import { Modal } from "../ui/Modal";
import { ConfirmDialog } from "./ConfirmDialog";
import { LinkConfirm } from "./LinkConfirm";

interface PasswordPrompt {
  path: string | null;
  wrongPassword: boolean;
  submitting: boolean;
  unlock: (password: string) => unknown;
  cancel: () => void;
}

/** One question the app asks, and what follows from either answer. */
interface Question {
  open: boolean;
  danger?: boolean;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * What the app may have to ask. Its own chunk (55.0), mounted once the first screen is drawn:
 * none of it can be needed before, and the dialog primitives were in the way of that screen.
 */
export function AppDialogs({ password, questions }: { password: PasswordPrompt; questions: Record<string, Question> }) {
  return (
    <>
      <PasswordDialog {...password} />
      <LinkConfirm />
      {Object.entries(questions).map(([name, question]) => (
        <ConfirmDialog key={name} {...question} />
      ))}
    </>
  );
}

function PasswordDialog({ path, wrongPassword, submitting, unlock, cancel }: PasswordPrompt) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => setDraft(""), [path]);
  return (
    <Modal
      open={path !== null}
      onClose={cancel}
      overlayClassName="palette-root"
      className="palette-panel export-panel"
      tone="elevated"
      ariaLabel={t("errors.pdfUnlockAction")}
      initialFocus={inputRef}
    >
      <form
        className="password-unlock-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft) void unlock(draft);
        }}
      >
        <p className="password-unlock-prompt">
          <strong>{path?.split(/[\\/]/).pop()}</strong>
          <br />
          {t("errors.pdfPasswordPrompt")}
        </p>
        <Input
          ref={inputRef}
          type="password"
          size="md"
          value={draft}
          placeholder={t("errors.pdfPasswordPlaceholder")}
          aria-label={t("errors.pdfPasswordPlaceholder")}
          onChange={(e) => setDraft(e.target.value)}
        />
        {wrongPassword && (
          <p className="password-unlock-error" role="alert">
            {t("errors.pdfPasswordWrong")}
          </p>
        )}
        <div className="confirm-bar-actions">
          <Button type="button" variant="ghost" size="md" onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={!draft || submitting}>
            {t("errors.pdfUnlockAction")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
