import { useEffect, useState } from "react";
import { ReaderNotesRow } from "./ReaderNotesRow";
import { useI18n } from "../../i18n";
import { ensureCapabilities, ollamaRunningContext, resolveCapabilities } from "../../model/capabilities";
import { ollamaContextWarning } from "../../model/context";
import { keyState } from "../../model/keys";
import { setAssistantOptions, setRoles, updateModelConfig } from "../../model/store";
import {
  boundRole,
  VISION_OFF,
  type Connection,
  type ModelCapabilities,
  type ModelConfig,
  type ReasoningChoice,
  type RoleBinding,
  type RoleChoice,
  type RoleId,
  type Verbosity,
} from "../../model/types";
import { useModelConfig } from "../../model/use-model-config";
import { Button } from "../ui/Button";
import { StatusLine } from "../ui/StatusLine";
import { AddConnectionForm, ConnectionEditor } from "./ConnectionEditor";
import { capabilityDetail, capabilitySources, capabilityTags, unusableFor } from "./model-choice";
import { PillRow } from "./PillRow";
import { RolePicker } from "./RolePicker";

interface AssistantSettingsProps {
  /** The scan model changed: pages already read by the old one may be read again. */
  onReindexDoc?: () => void;
  onTestResult?: (message: string, ok: boolean) => void;
  onSaveError?: () => void;
  /** Some API key lives in memory only this session (the OS store refused it). */
  sessionOnlyKeys?: boolean;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

/** What a model on a connection can do: what is cached now, then what its sources say. */
function useCapabilities(connection: Connection | undefined, model: string | undefined): ModelCapabilities | null {
  const [caps, setCaps] = useState<ModelCapabilities | null>(null);
  useEffect(() => {
    if (!connection || !model) {
      setCaps(null);
      return;
    }
    let live = true;
    setCaps(resolveCapabilities(connection, model));
    void ensureCapabilities(connection, model).then((c) => live && setCaps(c));
    return () => {
      live = false;
    };
  }, [connection, model]);
  return caps;
}

function connectionOf(config: ModelConfig, binding: RoleBinding | null): Connection | undefined {
  return binding ? config.connections.find((c) => c.id === binding.connection) : undefined;
}

interface RoleRowProps {
  role: RoleId;
  config: ModelConfig;
  caps: ModelCapabilities | null;
  /** What the row says when the role is not set. */
  unset: string;
  open: boolean;
  onToggle: () => void;
  onPick: (choice: RoleChoice) => void;
  /** One more line under the binding (47.0: where the other two roles stand, while they are folded in). */
  note?: string;
  t: T;
}

const ROLE_TITLE: Record<RoleId, string> = {
  assistant: "settings.roleAssistant",
  vision: "settings.roleVision",
  quick: "settings.roleQuick",
};

/** One role: "connection · model", what it can do and where that is known from, and Change. */
function RoleRow({ role, config, caps, unset, open, onToggle, onPick, note, t }: RoleRowProps) {
  const binding = boundRole(config, role);
  const off = config.roles[role] === VISION_OFF;
  const connection = connectionOf(config, binding);
  const title = t(ROLE_TITLE[role]);
  const reason = caps ? unusableFor(role, caps) : null;
  const noKey = connection && keyState(connection) === "missing";
  return (
    <>
      <div className="settings-row">
        <div>
          <span className="settings-row-title">{title}</span>
          <span className="settings-row-hint">
            {binding && connection ? `${connection.label} · ${binding.model}` : off ? t("settings.visionOff") : unset}
            {noKey && ` · ${t("settings.keyState.missing")}`}
          </span>
          {binding && caps && (
            <span className="settings-row-hint" title={capabilityDetail(caps, t)}>
              {t("settings.capsLine", { tags: capabilityTags(caps, t).join(" · "), sources: capabilitySources(caps, t) })}
            </span>
          )}
          {note && <span className="settings-row-hint">{note}</span>}
        </div>
        <Button variant="ghost" size="sm" aria-expanded={open} aria-label={t("settings.changeRole", { role: title })} onClick={onToggle}>
          {open ? t("settings.done") : t("settings.change")}
        </Button>
      </div>
      {reason && <StatusLine role="inline" tone="error" message={t(`settings.unusable.${reason}`)} />}
      {open && (
        <RolePicker
          role={role}
          config={config}
          binding={binding}
          off={off}
          noneLabel={role === "assistant" ? undefined : role === "vision" ? t("settings.visionNone") : t("settings.quickNone")}
          offLabel={role === "vision" ? t("settings.visionOff") : undefined}
          onPick={onPick}
        />
      )}
    </>
  );
}

/** A connection in the list: its name, address and key state; Edit opens it without changing anything. */
function ConnectionRow({
  connection,
  open,
  onToggle,
  t,
}: {
  connection: Connection;
  open: boolean;
  onToggle: () => void;
  t: T;
}) {
  return (
    <div className="settings-row">
      <div>
        <span className="settings-row-title">{connection.label}</span>
        <span className="settings-row-hint">
          {connection.baseURL} · {t(`settings.keyState.${keyState(connection)}`)}
        </span>
      </div>
      <Button variant="ghost" size="sm" aria-expanded={open} aria-label={t("settings.editConnection", { label: connection.label })} onClick={onToggle}>
        {open ? t("settings.done") : t("settings.edit")}
      </Button>
    </div>
  );
}

/**
 * Settings → Models (docs/MODEL-CONFIG.md, "What the reader sees"): the three
 * roles, the assistant's thinking level where its model takes it, and the
 * connections.
 *
 * 47.0: the Scans and Quick tasks rows show while the roles are being changed
 * (the Assistant row's Change, or one of theirs still open); otherwise one
 * line under the Assistant row says where they stand, and a binding that
 * cannot work still says so. Nothing about them is reset by folding them in.
 * Answer length left the card: the stored choice still goes with every
 * request where the model takes one, and a change of assistant model keeps it. A role change and an option are saved when
 * chosen; a connection is edited as a draft and saved with its own button.
 */
export function AssistantSettings({ onReindexDoc, onTestResult, onSaveError, sessionOnlyKeys = false }: AssistantSettingsProps) {
  const { t } = useI18n();
  const { config, keyRevision } = useModelConfig();
  // Read so a key change re-renders the key states below.
  void keyRevision;
  const [openRole, setOpenRole] = useState<RoleId | null>(null);
  const [openConnection, setOpenConnection] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const { assistant, quick } = config.roles;
  const vision = boundRole(config, "vision");
  const assistantConnection = connectionOf(config, assistant);
  const assistantCaps = useCapabilities(assistantConnection, assistant?.model);
  const visionCaps = useCapabilities(connectionOf(config, vision), vision?.model);
  const quickCaps = useCapabilities(connectionOf(config, quick), quick?.model);

  const efforts = assistantCaps?.reasoningEfforts ?? [];
  const smallContext =
    assistant && assistantConnection?.kind === "ollama" && assistantCaps
      ? ollamaContextWarning(assistant.model, ollamaRunningContext(assistantConnection, assistant.model))
      : null;

  async function pick(role: RoleId, binding: RoleChoice) {
    try {
      if (role === "assistant") {
        if (!binding || binding === VISION_OFF) return;
        const connection = config.connections.find((c) => c.id === binding.connection);
        const caps = connection ? await ensureCapabilities(connection, binding.model) : null;
        // Read the binding inside the update, not from this render: a level
        // chosen while the capabilities were being fetched must not be lost.
        await updateModelConfig((latest) => {
          const prev = latest.roles.assistant;
          // A level the new model does not take falls back to automatic. The
          // answer length is kept as stored: a model that does not take one
          // simply does not get it (policy.ts), and the next model may.
          const reasoning: ReasoningChoice =
            prev && (prev.reasoning === "auto" || caps?.reasoningEfforts.includes(prev.reasoning)) ? prev.reasoning : "auto";
          const verbosity: Verbosity = prev?.verbosity ?? "auto";
          return { ...latest, roles: { ...latest.roles, assistant: { ...binding, reasoning, verbosity } } };
        });
      } else {
        await setRoles({ [role]: binding });
        if (role === "vision") onReindexDoc?.();
      }
      setOpenRole(null);
    } catch {
      onSaveError?.();
    }
  }

  async function option(patch: { reasoning?: ReasoningChoice; verbosity?: Verbosity }) {
    try {
      await setAssistantOptions(patch);
    } catch {
      onSaveError?.();
    }
  }

  const toggleRole = (role: RoleId) => setOpenRole((r) => (r === role ? null : role));
  const rolesOpen = openRole !== null;
  const roleText = (role: "vision" | "quick", unset: string) => {
    const binding = boundRole(config, role);
    const connection = connectionOf(config, binding);
    if (binding && connection) return `${connection.label} · ${binding.model}`;
    return config.roles[role] === VISION_OFF ? t("settings.visionOff") : unset;
  };
  const visionUnset = assistantCaps?.vision ? t("settings.visionSameAsAssistant") : t("settings.visionLocalOnly");
  const quickUnset = t("settings.quickSameAsAssistant");
  const otherRolesNote = t("settings.otherRolesLine", {
    vision: roleText("vision", visionUnset),
    quick: roleText("quick", quickUnset),
  });
  const visionReason = visionCaps && vision ? unusableFor("vision", visionCaps) : null;
  const quickReason = quickCaps && quick ? unusableFor("quick", quickCaps) : null;

  return (
    <section className="settings-card">
      <h4 className="settings-card-title">{t("settings.modelsGroup")}</h4>
      {sessionOnlyKeys && <StatusLine role="inline" message={t("settings.sessionKeyNotice")} />}

      <RoleRow
        role="assistant"
        config={config}
        caps={assistantCaps}
        unset={t("settings.roleNotSet")}
        open={openRole === "assistant"}
        onToggle={() => toggleRole("assistant")}
        onPick={(b) => void pick("assistant", b)}
        note={rolesOpen ? undefined : otherRolesNote}
        t={t}
      />
      {smallContext && assistant && (
        <StatusLine
          role="inline"
          message={t("settings.ollamaSmallContext", {
            model: assistant.model,
            tokens: assistantConnection ? (ollamaRunningContext(assistantConnection, assistant.model) ?? 0) : 0,
          })}
        />
      )}
      {rolesOpen ? (
        <>
          <RoleRow
            role="vision"
            config={config}
            caps={visionCaps}
            unset={visionUnset}
            open={openRole === "vision"}
            onToggle={() => toggleRole("vision")}
            onPick={(b) => void pick("vision", b)}
            t={t}
          />
          <RoleRow
            role="quick"
            config={config}
            caps={quickCaps}
            unset={quickUnset}
            open={openRole === "quick"}
            onToggle={() => toggleRole("quick")}
            onPick={(b) => void pick("quick", b)}
            t={t}
          />
        </>
      ) : (
        <>
          {visionReason && <StatusLine role="inline" tone="error" message={t(`settings.unusable.${visionReason}`)} />}
          {quickReason && <StatusLine role="inline" tone="error" message={t(`settings.unusable.${quickReason}`)} />}
        </>
      )}

      {assistant && efforts.length > 0 && (
        <PillRow<ReasoningChoice>
          label={t("settings.thinking")}
          hint={t("settings.thinkingHint")}
          value={assistant.reasoning}
          options={[{ id: "auto", label: t("settings.automatic") }, ...efforts.map((e) => ({ id: e, label: t(`settings.effort.${e}`) }))]}
          onChange={(reasoning) => void option({ reasoning })}
        />
      )}
      <div className="settings-card-divider" />
      <ReaderNotesRow onSaveError={onSaveError} />

      <div className="settings-card-divider" />
      <h5 className="settings-subhead">{t("settings.connections")}</h5>
      {config.connections.map((connection) => (
        <div key={connection.id} className="settings-connection">
          <ConnectionRow
            connection={connection}
            open={openConnection === connection.id}
            onToggle={() => setOpenConnection((id) => (id === connection.id ? null : connection.id))}
            t={t}
          />
          {openConnection === connection.id && (
            <ConnectionEditor
              connection={connection}
              config={config}
              onClose={() => setOpenConnection(null)}
              onTestResult={onTestResult}
              onSaveError={onSaveError}
            />
          )}
        </div>
      ))}
      {adding ? (
        <AddConnectionForm onClose={() => setAdding(false)} onSaveError={onSaveError} />
      ) : (
        <Button variant="secondary" size="sm" className="settings-inline-action" onClick={() => setAdding(true)}>
          {t("settings.addConnection")}
        </Button>
      )}
    </section>
  );
}
