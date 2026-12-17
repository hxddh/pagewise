import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { formatLlmError } from "../../lib/llm-errors";
import { resolveCapabilities } from "../../model/capabilities";
import { listModels, RECOMMENDED_MODELS, type ListedModel } from "../../model/discovery";
import { VISION_OFF, type ModelCapabilities, type ModelConfig, type RoleBinding, type RoleChoice, type RoleId } from "../../model/types";
import { Field, Input } from "../ui/Field";
import { ListRow } from "../ui/ListRow";
import { StatusLine } from "../ui/StatusLine";
import { useModelConfig } from "../../model/use-model-config";
import { capabilitiesFor, capabilityTags, probeOllama, typedCapabilities, unprobed, unusableFor } from "./model-choice";

/** More rows than this and the list asks to be searched instead. */
const SHOWN_MAX = 150;

interface RolePickerProps {
  role: RoleId;
  config: ModelConfig;
  /** The role's binding now; null = "same as assistant / not set". */
  binding: RoleBinding | null;
  /** Whether the role is switched off (vision only). */
  off?: boolean;
  /** What "not set" means for this role, for the first row (vision and quick only). */
  noneLabel?: string;
  /** The row that switches the role off (vision only). */
  offLabel?: string;
  onPick: (choice: RoleChoice) => void;
}

interface Listing {
  connectionId: string;
  models: ListedModel[];
  caps: Map<string, ModelCapabilities>;
}

/**
 * Choosing a role's model: a connection, then that connection's models with
 * what each can do. A model the role cannot use stays in the list, disabled,
 * with the reason (the assistant needs tools; scans need a model that sees).
 * When a service lists nothing useful, the search text can be used as an id.
 */
export function RolePicker({ role, config, binding, off = false, noneLabel, offLabel, onPick }: RolePickerProps) {
  const { t } = useI18n();
  const baseId = useId();
  const [connectionId, setConnectionId] = useState(
    binding?.connection ?? config.roles.assistant?.connection ?? config.connections[0]?.id ?? "",
  );
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ollama models already asked about here, by connection and model (47.0: one
  // model id on two Ollama servers is two models), so one that answers nothing is not asked again.
  const asked = useRef(new Set<string>());
  const connection = config.connections.find((c) => c.id === connectionId);
  const settingsKey = JSON.stringify([connection?.headers ?? null, connection?.declared ?? null]);
  // A key saved or removed meanwhile (an empty, failed listing is worth asking again).
  const { keyRevision } = useModelConfig();

  // The listing, read with the connection and words as they are when it runs (47.0:
  // an effect event, rather than an effect with a suppressed dependency rule).
  const listFor = useEffectEvent((alive: () => boolean) => {
    if (!connection) return;
    setError(null);
    void listModels(connection)
      .then(async (models) => {
        const caps = await capabilitiesFor(connection, models);
        if (alive()) setListing({ connectionId: connection.id, models, caps });
      })
      .catch((e) => {
        if (!alive()) return;
        setListing({ connectionId: connection.id, models: [], caps: new Map() });
        setError(formatLlmError(e, t));
      });
  });
  // The connection's identity changes with every config write; its id, address,
  // headers, declared capabilities and key are what the list and its tags depend on.
  const connectionKey = JSON.stringify([connection?.id ?? null, connection?.baseURL ?? null, settingsKey, keyRevision]);
  useEffect(() => {
    let live = true;
    void connectionKey;
    listFor(() => live);
    return () => {
      live = false;
    };
  }, [connectionKey]);

  const current = listing && listing.connectionId === connectionId ? listing : null;
  const recommended = connection ? RECOMMENDED_MODELS[connection.kind][role] : undefined;
  const filtered = useMemo(() => {
    if (!current) return [];
    const q = query.trim().toLowerCase();
    const hits = q
      ? current.models.filter((m) => m.id.toLowerCase().includes(q) || m.name?.toLowerCase().includes(q))
      : current.models;
    // The recommended model first: it is the starting choice.
    return [...hits].sort((a, b) => Number(b.id === recommended) - Number(a.id === recommended));
  }, [current, query, recommended]);
  // A long Ollama list is asked about in part; the models a search shows are
  // asked about as they appear, so none is disabled on defaults alone.
  useEffect(() => {
    if (!current || !connection || connection.kind !== "ollama") return;
    const ids = filtered
      .slice(0, SHOWN_MAX)
      .map((m) => m.id)
      .filter((id) => !asked.current.has(`${connection.id}\u0000${id}`) && unprobed(connection, current.caps.get(id)));
    if (ids.length === 0) return;
    for (const id of ids) asked.current.add(`${connection.id}\u0000${id}`);
    // Kept even if the search moved on meanwhile: these models are not asked again.
    void probeOllama(connection, ids).then((found) => {
      if (found.size === 0) return;
      setListing((l) => (l && l.connectionId === connection.id ? { ...l, caps: new Map([...l.caps, ...found]) } : l));
    });
  }, [current, connection, filtered]);

  const typed = query.trim();
  const offerTyped = !!connection && !!current && typed.length > 0 && !current.models.some((m) => m.id === typed);

  const row = (id: string, caps: ModelCapabilities, key: string) => {
    const reason = unusableFor(role, caps);
    const reasonId = `${baseId}-${key}`;
    const selected = binding?.connection === connectionId && binding.model === id;
    return (
      <li key={key}>
        <ListRow
          className="model-picker-option"
          active={selected}
          disabled={!!reason}
          aria-describedby={reason ? reasonId : undefined}
          onClick={() => onPick({ connection: connectionId, model: id })}
          label={
            <span className="model-picker-name">
              {id}
              {id === recommended && <span className="model-picker-badge">{t("settings.recommended")}</span>}
            </span>
          }
          meta={
            <span className="model-picker-tags">
              {capabilityTags(caps, t).join(" · ")}
              {reason && (
                <span className="model-picker-reason" id={reasonId}>
                  {t(`settings.unusable.${reason}`)}
                </span>
              )}
            </span>
          }
        />
      </li>
    );
  };

  return (
    <div className="model-picker">
      {noneLabel && (
        <ListRow className="model-picker-option" active={!binding && !off} onClick={() => onPick(null)} label={<span className="model-picker-name">{noneLabel}</span>} />
      )}
      {offLabel && (
        <ListRow className="model-picker-option" active={off} onClick={() => onPick(VISION_OFF)} label={<span className="model-picker-name">{offLabel}</span>} />
      )}
      <Field label={t("settings.connectionLabel")}>
        {({ id }) => (
          <select id={id} className="ui-input ui-input--md" value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
            {config.connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t("settings.searchModels")}>
        {({ id }) => <Input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" spellCheck={false} />}
      </Field>
      {connection && !current && <p className="settings-row-hint">{t("settings.listingModels")}</p>}
      {error && <StatusLine role="inline" tone="error" message={error} />}
      {current && (
        <ul className="model-picker-list" aria-label={t("settings.modelsOf", { service: connection?.label ?? "" })}>
          {filtered.slice(0, SHOWN_MAX).map((m) => row(m.id, current.caps.get(m.id) ?? resolveCapabilities(connection!, m.id), m.id))}
          {offerTyped && row(typed, typedCapabilities(role, resolveCapabilities(connection!, typed)), "typed")}
        </ul>
      )}
      {current && filtered.length > SHOWN_MAX && (
        <p className="settings-row-hint">{t("settings.modelsMore", { shown: SHOWN_MAX, total: filtered.length })}</p>
      )}
      {current && !error && filtered.length === 0 && !offerTyped && <p className="settings-row-hint">{t("settings.modelsNone")}</p>}
    </div>
  );
}
