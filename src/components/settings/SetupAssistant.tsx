import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { formatLlmError, testConnection } from "../../lib/llm";
import { modelFetch } from "../../lib/model-fetch";
import { loadProviderSettings, saveProviderProfile, setActiveProvider } from "../../lib/settings";
import { isToolModel } from "../../lib/model-capabilities";
import {
  defaultVisionModel,
  PROVIDER_PRESETS,
  type LlmSettings,
  type ProviderId,
} from "../../lib/types";
import { ApiKeyField } from "./ApiKeyField";
import { Button } from "../ui/Button";
import { Field, Input } from "../ui/Field";

interface SetupAssistantProps {
  onDone: () => void;
  onSkip: () => void;
  onSaveError?: () => void;
  onRefreshConnection?: () => void;
}

const SETUP_PROVIDERS: Array<Exclude<ProviderId, "custom">> = [
  "openai",
  "deepseek",
  "openrouter",
  "ollama",
];

async function probeOllamaModels(baseUrl: string, signal: AbortSignal): Promise<string[]> {
  try {
    const origin = (baseUrl || "http://127.0.0.1:11434").replace(/\/v1\/?$/, "").replace(/\/+$/, "");
    const res = await modelFetch({ provider: "ollama", apiKey: "" })(`${origin}/api/tags`, {
      method: "GET",
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    if (!Array.isArray(data.models)) return [];
    return data.models.map((m) => (typeof m.name === "string" ? m.name.trim() : "")).filter(Boolean);
  } catch {
    return [];
  }
}

export function SetupAssistant({ onDone, onSkip, onSaveError, onRefreshConnection }: SetupAssistantProps) {
  const { t } = useI18n();
  const [provider, setProvider] = useState<ProviderId>("deepseek");
  const [keyDraft, setKeyDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [baseURL, setBaseURL] = useState("");
  const [model, setModel] = useState("");
  const [existing, setExisting] = useState<LlmSettings | null>(null);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void loadProviderSettings(provider).then((loaded) => {
      if (cancelled) return;
      setExisting(loaded);
      setBaseURL(loaded.baseURL ?? "");
      setModel(loaded.model);
    });
    return () => {
      cancelled = true;
    };
  }, [provider]);

  useEffect(() => {
    if (provider !== "ollama") {
      setOllamaModels([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2000);
    void probeOllamaModels(baseURL, controller.signal).then((found) => {
      window.clearTimeout(timer);
      if (controller.signal.aborted) return;
      setOllamaModels(found);
      if (found.length > 0) {
        setModel((cur) => (cur && found.includes(cur) ? cur : found[0]!));
      }
    });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [provider, baseURL]);

  const preset = provider !== "custom" ? PROVIDER_PRESETS[provider] : null;
  const effectiveModel = model || preset?.defaultModel || "";
  const requiresKey = provider !== "ollama";
  const hasKeyInput = keyDraft.trim().length > 0 || !!existing?.apiKey;
  const canStart = (!requiresKey || hasKeyInput) && !busy;

  async function start() {
    setBusy(true);
    setError(null);
    try {
      if (provider === "custom" && (!baseURL.trim() || !model.trim())) {
        throw new Error(t("settings.customNeedsEndpoint"));
      }
      const effectiveKey = keyDraft.trim() || existing?.apiKey || "";
      const candidate: LlmSettings = {
        provider,
        apiKey: effectiveKey,
        model: effectiveModel,
        baseURL: provider === "custom" ? baseURL.trim() : baseURL.trim() || undefined,
      };
      if (!isToolModel(provider, candidate.model) && provider !== "custom") {
        throw new Error(t("settings.agentNeedTools"));
      }
      await testConnection(candidate, t);
      await saveProviderProfile(
        provider,
        {
          model: candidate.model,
          visionModel: provider === "custom" ? "" : defaultVisionModel(provider),
          baseURL: candidate.baseURL,
          connectionVerified: true,
        },
        keyDraft.trim() ? keyDraft.trim() : undefined,
      );
      await setActiveProvider(provider);
      onRefreshConnection?.();
      onDone();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : formatLlmError(e, t));
      onSaveError?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-page setup-page">
      <div className="setup-providers">
        {SETUP_PROVIDERS.map((id) => (
          // raw-button: a provider tile is a card-shaped choice, not a button; Button would give it a box
          <button
            key={id}
            type="button"
            className={`provider-cell ${provider === id ? "active" : ""}`}
            aria-pressed={provider === id}
            onClick={() => {
              setProvider(id);
              setError(null);
            }}
          >
            {PROVIDER_PRESETS[id].label}
          </button>
        ))}
      </div>
      {/* raw-button: a text link into the full settings surface; Button would give it a box */}
      <button type="button" className="setup-more" onClick={onSkip}>
        {t("settings.setupSomethingElse")}
      </button>

      {existing?.apiKey && provider === existing.provider && (
        <p className="settings-row-hint">{t("settings.apiKeySaved")}</p>
      )}

      {provider !== "ollama" && (
        <ApiKeyField
          provider={provider}
          value={keyDraft}
          touched={keyDraft.length > 0}
          hasStoredKey={!!existing?.apiKey}
          onChange={(next) => {
            setKeyDraft(next);
            setError(null);
          }}
          onCommit={() => void start()}
        />
      )}

      {(advanced || provider === "ollama") && (
        <div className="setup-advanced">
          {provider === "custom" ? (
            <>
              <Field label={t("settings.baseUrl")}>
                {({ id }) => (
                  <Input
                    id={id}
                    className="settings-input"
                    type="url"
                    value={baseURL}
                    onChange={(e) => setBaseURL(e.target.value)}
                    placeholder="https://api.example.com"
                  />
                )}
              </Field>
              <Field label={t("settings.model")}>
                {({ id }) => (
                  <Input
                    id={id}
                    className="settings-input"
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="model-id"
                  />
                )}
              </Field>
            </>
          ) : (
            <Field
              label={t("settings.model")}
              hint={
                provider === "ollama" && ollamaModels.length > 0
                  ? t("settings.ollamaDetected", { count: ollamaModels.length })
                  : t("settings.setupModelHint")
              }
            >
              {({ id, "aria-describedby": describedBy }) =>
                provider === "ollama" && ollamaModels.length > 0 ? (
                  <select
                    id={id}
                    aria-describedby={describedBy}
                    className="settings-input settings-select"
                    value={ollamaModels.includes(model) ? model : ollamaModels[0]}
                    onChange={(e) => setModel(e.target.value)}
                  >
                    {ollamaModels.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    id={id}
                    aria-describedby={describedBy}
                    className="settings-input"
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                  />
                )
              }
            </Field>
          )}
        </div>
      )}

      {error && (
        <p className="settings-error-banner" role="alert">
          {error}
        </p>
      )}

      <div className="setup-actions">
        <Button variant="primary" size="lg" disabled={!canStart} onClick={() => void start()}>
          {busy ? t("settings.setupStarting") : t("settings.setupStart")}
        </Button>
        {provider !== "ollama" && (
          <Button variant="link" size="sm" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced}>
            {t("settings.setupAdvanced")}
          </Button>
        )}
      </div>

      <p className="setup-note">{t("settings.setupNote")}</p>
    </div>
  );
}
