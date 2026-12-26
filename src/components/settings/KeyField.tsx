import { Eye, EyeOff } from "lucide-react";
import { useState, type Ref } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "../../i18n";
import { KIND_PRESETS, type ConnectionKind, type KeyState } from "../../model/types";
import { Button } from "../ui/Button";
import { Field, Input } from "../ui/Field";

interface KeyFieldProps {
  kind: ConnectionKind;
  value: string;
  onChange: (value: string) => void;
  /** How the saved key reaches requests now; a saved one is kept when the field is left blank. */
  saved?: KeyState;
  onEnter?: () => void;
  /** Replaces the label (the setup's second connection names its service). */
  label?: string;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * An API key input: masked with a reveal toggle, and a link to the page the
 * service hands out keys on. The key goes to the OS store when the form it is
 * in is saved; the webview never reads a stored one back.
 */
export function KeyField({ kind, value, onChange, saved = "missing", onEnter, label, inputRef }: KeyFieldProps) {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  const keyURL = KIND_PRESETS[kind].keyURL;
  const kept = saved === "stored" || saved === "session";
  return (
    <Field
      label={label ?? t("settings.apiKey")}
      hint={
        kept || keyURL ? (
        <>
          {kept ? t(saved === "stored" ? "settings.keyKeptStored" : "settings.keyKeptSession") : null}
          {keyURL && (
            <Button variant="link" size="sm" className="settings-key-link" onClick={() => void openUrl(keyURL)}>
              {t("settings.getApiKey", { service: KIND_PRESETS[kind].label })}
            </Button>
          )}
        </>
        ) : undefined
      }
    >
      {({ id, "aria-describedby": describedBy }) => (
        <div className="settings-key-row">
          <Input
            ref={inputRef}
            id={id}
            aria-describedby={describedBy}
            type={show ? "text" : "password"}
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder={kept ? "••••••••" : "sk-…"}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && onEnter) {
                e.preventDefault();
                onEnter();
              }
            }}
          />
          <Button
            variant="ghost"
            size="md"
            icon
            onClick={() => setShow((s) => !s)}
            aria-label={show ? t("settings.hideKey") : t("settings.showKey")}
            aria-pressed={show}
          >
            {show ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
          </Button>
        </div>
      )}
    </Field>
  );
}
