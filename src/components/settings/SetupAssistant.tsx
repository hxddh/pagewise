import { useState, type Ref } from "react";
import { useI18n } from "../../i18n";
import { formatLlmError, type TranslateFn } from "../../lib/llm-errors";
import { testImage, testToolCall } from "../../model/connection-test";
import { listModels } from "../../model/discovery";
import { cleanKey, keyIsWellFormed, keyState, needsKey, saveKey } from "../../model/keys";
import { addConnection, normalizeBaseURL, originOf, removeConnection, setRoles, updateConnection } from "../../model/store";
import { KIND_PRESETS, VISION_OFF, type Connection, type ConnectionKind } from "../../model/types";
import { Button } from "../ui/Button";
import { Field, Input } from "../ui/Field";
import { StatusLine } from "../ui/StatusLine";
import { KeyField } from "./KeyField";
import { capabilitiesFor, pickRoles } from "./model-choice";
import { PillRow } from "./PillRow";

interface SetupAssistantProps {
  /** The key field, where the setup opens. */
  keyRef?: Ref<HTMLInputElement>;
  onDone: () => void;
  /** Leave the setup for the full settings surface. */
  onSkip: () => void;
  onSaveError?: () => void;
}

const SERVICES = ["openai", "deepseek", "openrouter", "ollama"] as const satisfies readonly ConnectionKind[];

type Step = "saving" | "listing" | "testing";

/** What the screen still has to say once the assistant works. */
interface Outcome {
  service: string;
  assistant: string;
  /** The scan model as "connection · model", or null when nothing configured can see. */
  vision: string | null;
  /** Some key was kept in memory for this session only. */
  sessionKey: boolean;
}

/** The label a new connection is saved under: the service's name, or the address's host. */
function labelFor(kind: ConnectionKind, baseURL: string): string {
  if (kind !== "openai-compatible") return KIND_PRESETS[kind].label;
  try {
    return new URL(baseURL).host || KIND_PRESETS[kind].label;
  } catch {
    return KIND_PRESETS[kind].label;
  }
}

const message = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e));

/** The model for scans that a service has, tried on an image. */
async function scanModel(connection: Connection, t: TranslateFn): Promise<string> {
  const models = await listModels(connection, { refresh: true });
  const { vision } = pickRoles("openrouter", models, await capabilitiesFor(connection, models));
  if (!vision) throw new Error(t("settings.setupNoVisionModel"));
  await testImage(connection, vision, { t });
  return vision;
}

/**
 * The one-screen setup (docs/MODEL-CONFIG.md, "What the reader sees"): a
 * service, a key, and Continue. The connection is saved first — every test
 * runs against a saved origin — then the service's models are listed, one is
 * picked per role by what it can do, the assistant's model makes one tool call
 * (and the scan model reads one tiny image), and only then are the roles saved.
 *
 * When no model on the service can see, scans are read on this computer only;
 * the screen says so and offers OpenRouter as a second connection for them.
 */
export function SetupAssistant({ keyRef, onDone, onSkip, onSaveError }: SetupAssistantProps) {
  const { t } = useI18n();
  const [kind, setKind] = useState<ConnectionKind>("deepseek");
  const [baseURL, setBaseURL] = useState(KIND_PRESETS.deepseek.baseURL);
  const [key, setKey] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** The connection this screen saved, so Continue again changes it instead of adding another. */
  const [saved, setSaved] = useState<Connection | null>(null);

  const [scansOpen, setScansOpen] = useState(false);
  const [scansKey, setScansKey] = useState("");
  const [scansBusy, setScansBusy] = useState(false);
  const [scansError, setScansError] = useState<string | null>(null);
  const [scansConnection, setScansConnection] = useState<Connection | null>(null);

  const busy = step !== null;
  const keyKept = saved?.kind === kind && keyState(saved) !== "missing";

  function choose(next: ConnectionKind) {
    setKind(next);
    setBaseURL(KIND_PRESETS[next].baseURL);
    setError(null);
  }

  async function saveConnection(url: string): Promise<Connection> {
    const prev = saved;
    if (prev && prev.kind === kind) {
      if (prev.baseURL === url) return prev;
      return updateConnection(prev.id, { baseURL: url, label: labelFor(kind, url) });
    }
    if (prev) await removeConnection(prev.id);
    return addConnection({ kind, label: labelFor(kind, url), baseURL: url });
  }

  async function start() {
    if (busy) return;
    setError(null);
    const url = normalizeBaseURL(kind, baseURL);
    if (!originOf(url)) {
      setError(t(url ? "settings.baseUrlInvalid" : "llm.baseUrlRequired"));
      return;
    }
    if (needsKey({ kind }) && !key.trim() && !keyKept) {
      setError(t("llm.apiKeyRequired"));
      return;
    }
    if (key.trim() && !keyIsWellFormed(cleanKey(key))) {
      setError(t("llm.apiKeyMalformed"));
      return;
    }
    await connect(url).finally(() => setStep(null));
  }

  async function connect(url: string) {
    setStep("saving");
    let connection: Connection;
    try {
      connection = await saveConnection(url);
      setSaved(connection);
    } catch {
      onSaveError?.();
      setError(t("settings.saveFailed"));
      return;
    }
    let sessionKey = keyState(connection) === "session";
    if (needsKey(connection) && key.trim()) {
      sessionKey = (await saveKey(connection, key)) === "session";
      setKey("");
    }

    setStep("listing");
    let models;
    try {
      models = await listModels(connection, { refresh: true });
    } catch (e) {
      setError(formatLlmError(e, t));
      return;
    }
    if (models.length === 0) {
      setError(t("settings.setupNoModels", { service: connection.label }));
      return;
    }
    const picks = pickRoles(kind, models, await capabilitiesFor(connection, models));
    if (!picks.assistant) {
      setError(t("settings.setupNoToolModel", { service: connection.label }));
      return;
    }

    setStep("testing");
    try {
      await testToolCall(connection, picks.assistant, { t });
    } catch (e) {
      setError(message(e));
      return;
    }
    let vision = picks.vision;
    let imageFailed = false;
    if (vision) {
      // A model that cannot read the test image is no scan model; the assistant still works.
      vision = await testImage(connection, vision, { t }).then(
        () => vision,
        () => {
          imageFailed = true;
          return null;
        },
      );
    }

    try {
      await setRoles({
        assistant: { connection: connection.id, model: picks.assistant, reasoning: "auto", verbosity: "auto" },
        // After a failed image test the role is off, not unset: unset would
        // fall back to an assistant that claims to see (roles.ts).
        vision: vision ? { connection: connection.id, model: vision } : imageFailed ? VISION_OFF : null,
        quick: picks.quick ? { connection: connection.id, model: picks.quick } : null,
      });
    } catch {
      onSaveError?.();
      setError(t("settings.saveFailed"));
      return;
    }
    if (vision && !sessionKey) {
      onDone();
      return;
    }
    setOutcome({ service: connection.label, assistant: picks.assistant, vision: vision ? `${connection.label} · ${vision}` : null, sessionKey });
  }

  async function addScans() {
    if (scansBusy) return;
    setScansError(null);
    const known = scansConnection;
    if (!scansKey.trim() && !(known && keyState(known) !== "missing")) {
      setScansError(t("llm.apiKeyRequired"));
      return;
    }
    if (scansKey.trim() && !keyIsWellFormed(cleanKey(scansKey))) {
      setScansError(t("llm.apiKeyMalformed"));
      return;
    }
    setScansBusy(true);
    await connectScans(known).finally(() => setScansBusy(false));
  }

  async function connectScans(known: Connection | null) {
    let connection: Connection;
    try {
      connection = known ?? (await addConnection({ kind: "openrouter", label: KIND_PRESETS.openrouter.label, baseURL: KIND_PRESETS.openrouter.baseURL }));
      setScansConnection(connection);
    } catch {
      onSaveError?.();
      setScansError(t("settings.saveFailed"));
      return;
    }
    let sessionKey = keyState(connection) === "session";
    if (scansKey.trim()) {
      sessionKey = (await saveKey(connection, scansKey)) === "session";
      setScansKey("");
    }
    let vision: string;
    try {
      vision = await scanModel(connection, t);
    } catch (e) {
      setScansError(e instanceof Error && e.message ? e.message : formatLlmError(e, t));
      return;
    }
    await setRoles({ vision: { connection: connection.id, model: vision } });
    if (!sessionKey && !outcome?.sessionKey) {
      onDone();
      return;
    }
    setScansOpen(false);
    setOutcome((o) => (o ? { ...o, vision: `${connection.label} · ${vision}`, sessionKey: true } : o));
  }

  if (outcome) {
    return (
      <div className="settings-page setup-page">
        <StatusLine role="inline" tone="success" message={t("settings.setupConnected", { model: outcome.assistant, service: outcome.service })} />
        {outcome.sessionKey && <StatusLine role="inline" message={t("settings.sessionKeyNotice")} />}
        {outcome.vision ? (
          <p className="settings-row-hint">{t("settings.setupScansWith", { model: outcome.vision })}</p>
        ) : (
          <>
            <StatusLine role="inline" message={t("settings.setupNoVision", { service: outcome.service })} />
            {kind !== "openrouter" && (
              <Button variant="secondary" size="md" className="setup-scans-toggle" aria-expanded={scansOpen} onClick={() => setScansOpen((o) => !o)}>
                {t("settings.setupAddScans")}
              </Button>
            )}
            {scansOpen && (
              <div className="setup-scans">
                <KeyField
                  kind="openrouter"
                  label={t("settings.apiKeyFor", { service: KIND_PRESETS.openrouter.label })}
                  value={scansKey}
                  onChange={(v) => {
                    setScansKey(v);
                    setScansError(null);
                  }}
                  saved={scansConnection ? keyState(scansConnection) : "missing"}
                  onEnter={() => void addScans()}
                />
                {scansError && <StatusLine role="inline" tone="error" message={scansError} />}
                <Button variant="secondary" size="md" disabled={scansBusy} onClick={() => void addScans()}>
                  {scansBusy ? t("settings.setupTesting") : t("settings.setupAddScansConfirm")}
                </Button>
              </div>
            )}
          </>
        )}
        <div className="setup-actions">
          <Button variant="primary" size="lg" disabled={scansBusy} onClick={onDone}>
            {t("settings.setupStart")}
          </Button>
        </div>
      </div>
    );
  }

  const compatible = kind === "openai-compatible";
  const baseUrlField = (
    <Field label={t("settings.baseUrl")} hint={compatible ? undefined : t("settings.baseUrlHint")}>
      {({ id, "aria-describedby": describedBy }) => (
        <Input
          id={id}
          aria-describedby={describedBy}
          type="url"
          value={baseURL}
          placeholder="https://api.example.com/v1"
          onChange={(e) => {
            setBaseURL(e.target.value);
            setError(null);
          }}
        />
      )}
    </Field>
  );

  return (
    <div className="settings-page setup-page">
      <PillRow
        label={t("settings.setupService")}
        value={kind}
        options={SERVICES.map((id) => ({ id, label: KIND_PRESETS[id].label }))}
        onChange={choose}
      />
      <Button variant="link" size="sm" className="setup-other" aria-pressed={compatible} onClick={() => choose("openai-compatible")}>
        {t("settings.setupOtherAddress")}
      </Button>

      {compatible && baseUrlField}

      {needsKey({ kind }) && (
        <KeyField
          inputRef={keyRef}
          kind={kind}
          value={key}
          onChange={(v) => {
            setKey(v);
            setError(null);
          }}
          saved={keyKept && saved ? keyState(saved) : "missing"}
          onEnter={() => void start()}
        />
      )}

      {!compatible && (
        <>
          <Button variant="link" size="sm" className="setup-other" aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)}>
            {t("settings.setupAdvanced")}
          </Button>
          {advanced && baseUrlField}
        </>
      )}

      {error && <StatusLine role="inline" tone="error" message={error} />}

      <div className="setup-actions">
        <Button variant="primary" size="lg" disabled={busy} onClick={() => void start()}>
          {step === "saving"
            ? t("settings.setupSaving")
            : step === "listing"
              ? t("settings.setupListing")
              : step === "testing"
                ? t("settings.setupTesting")
                : t("settings.setupContinue")}
        </Button>
        <Button variant="link" size="sm" disabled={busy} onClick={onSkip}>
          {t("settings.setupSkip")}
        </Button>
      </div>
      <p className="settings-row-hint">{t("settings.setupNote")}</p>
    </div>
  );
}
