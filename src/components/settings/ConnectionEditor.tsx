import { useState } from "react";
import { useI18n } from "../../i18n";
import { formatLlmError } from "../../lib/llm-errors";
import { DEFAULT_CONTEXT_TOKENS } from "../../model/capabilities";
import { testConnection, testImage } from "../../model/connection-test";
import { listModels } from "../../model/discovery";
import { cleanKey, deleteKey, keyIsWellFormed, keyState, needsKey, saveKey } from "../../model/keys";
import { addConnection, normalizeBaseURL, originOf, removeConnection, updateConnection } from "../../model/store";
import {
  boundRole,
  CONNECTION_KINDS,
  KIND_PRESETS,
  REASONING_ORDER,
  type Connection,
  type ConnectionKind,
  type DeclaredCapabilities,
  type ModelConfig,
  type ReasoningEffort,
  type RoleId,
} from "../../model/types";
import { Button } from "../ui/Button";
import { Field, Input } from "../ui/Field";
import { StatusLine } from "../ui/StatusLine";
import { KeyField } from "./KeyField";

type T = (key: string, vars?: Record<string, string | number>) => string;

interface HeaderRow {
  name: string;
  value: string;
}

/** Declared capabilities as the form holds them: numbers as typed. */
interface DeclaredDraft {
  vision: boolean;
  tools: boolean;
  contextTokens: string;
  maxOutputTokens: string;
  reasoningEfforts: ReasoningEffort[];
}

const isAuthorization = (name: string) => name.trim().toLowerCase() === "authorization";

function declaredDraft(d: DeclaredCapabilities | undefined): DeclaredDraft {
  return {
    vision: d?.vision ?? false,
    tools: d?.tools ?? true,
    contextTokens: String(d?.contextTokens ?? DEFAULT_CONTEXT_TOKENS),
    maxOutputTokens: d?.maxOutputTokens ? String(d.maxOutputTokens) : "",
    reasoningEfforts: d?.reasoningEfforts ?? [],
  };
}

const positive = (s: string) => /^\d+$/.test(s.trim()) && Number(s) > 0;

/** The roles that use a connection, in the reader's words. */
export function rolesOn(config: ModelConfig, id: string, t: T): string[] {
  const names: Record<RoleId, string> = {
    assistant: t("settings.roleAssistant"),
    vision: t("settings.roleVision"),
    quick: t("settings.roleQuick"),
  };
  return (Object.keys(names) as RoleId[]).filter((r) => boundRole(config, r)?.connection === id).map((r) => names[r]);
}

/** Extra request headers for an OpenAI-compatible endpoint; never Authorization (the key is Rust's to add). */
function HeadersEditor({ rows, onChange }: { rows: HeaderRow[]; onChange: (rows: HeaderRow[]) => void }) {
  const { t } = useI18n();
  const set = (i: number, patch: Partial<HeaderRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <fieldset className="settings-fieldset">
      <legend className="ui-field-label">{t("settings.headers")}</legend>
      {rows.map((row, i) => (
        <div key={i} className="settings-header-row">
          <Field label={t("settings.headerName")} error={isAuthorization(row.name) ? t("settings.headerNoAuth") : undefined}>
            {({ id, "aria-describedby": d }) => <Input id={id} aria-describedby={d} value={row.name} spellCheck={false} onChange={(e) => set(i, { name: e.target.value })} />}
          </Field>
          <Field label={t("settings.headerValue")}>
            {({ id }) => <Input id={id} value={row.value} spellCheck={false} onChange={(e) => set(i, { value: e.target.value })} />}
          </Field>
          <Button variant="ghost" size="sm" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            {t("settings.headerRemove")}
          </Button>
        </div>
      ))}
      <Button variant="ghost" size="sm" className="settings-inline-action" onClick={() => onChange([...rows, { name: "", value: "" }])}>
        {t("settings.headerAdd")}
      </Button>
    </fieldset>
  );
}

/** What the reader states an OpenAI-compatible endpoint's model can do; nothing else describes it. */
function DeclaredEditor({ value, onChange }: { value: DeclaredDraft; onChange: (v: DeclaredDraft) => void }) {
  const { t } = useI18n();
  const set = (patch: Partial<DeclaredDraft>) => onChange({ ...value, ...patch });
  const toggleEffort = (e: ReasoningEffort) =>
    set({
      reasoningEfforts: value.reasoningEfforts.includes(e)
        ? value.reasoningEfforts.filter((x) => x !== e)
        : REASONING_ORDER.filter((x) => x === e || value.reasoningEfforts.includes(x)),
    });
  return (
    <fieldset className="settings-fieldset">
      <legend className="ui-field-label">{t("settings.declared")}</legend>
      <p className="settings-row-hint">{t("settings.declaredHint")}</p>
      <label className="settings-row-toggle">
        <span className="settings-row-title">{t("settings.capVision")}</span>
        <input type="checkbox" checked={value.vision} onChange={(e) => set({ vision: e.target.checked })} />
      </label>
      <label className="settings-row-toggle">
        <span className="settings-row-title">{t("settings.capTools")}</span>
        <input type="checkbox" checked={value.tools} onChange={(e) => set({ tools: e.target.checked })} />
      </label>
      <Field label={t("settings.contextTokens")} error={positive(value.contextTokens) ? undefined : t("settings.numberInvalid")}>
        {({ id, "aria-describedby": d }) => (
          <Input id={id} aria-describedby={d} numeric inputMode="numeric" value={value.contextTokens} onChange={(e) => set({ contextTokens: e.target.value })} />
        )}
      </Field>
      <Field
        label={t("settings.maxOutputTokens")}
        hint={t("settings.optional")}
        error={value.maxOutputTokens.trim() && !positive(value.maxOutputTokens) ? t("settings.numberInvalid") : undefined}
      >
        {({ id, "aria-describedby": d }) => (
          <Input id={id} aria-describedby={d} numeric inputMode="numeric" value={value.maxOutputTokens} onChange={(e) => set({ maxOutputTokens: e.target.value })} />
        )}
      </Field>
      <div className="settings-pill-row">
        <span className="settings-pill-row-label">{t("settings.reasoningLevels")}</span>
        <div className="settings-pill-group" role="group" aria-label={t("settings.reasoningLevels")}>
          {REASONING_ORDER.map((e) => (
            // raw-button: a segment of a multi-select segmented control; the group is the control
            <button
              key={e}
              type="button"
              className={`settings-pill ${value.reasoningEfforts.includes(e) ? "active" : ""}`}
              aria-pressed={value.reasoningEfforts.includes(e)}
              onClick={() => toggleEffort(e)}
            >
              {t(`settings.effort.${e}`)}
            </button>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

interface ConnectionEditorProps {
  connection: Connection;
  config: ModelConfig;
  onClose: () => void;
  onTestResult?: (message: string, ok: boolean) => void;
  onSaveError?: () => void;
}

type Outcome = { ok: boolean; text: string };

/**
 * One connection, opened. Nothing changes until Save: the form edits a draft.
 * A base URL on another origin forgets the saved key when it is saved (a key
 * is bound to the origin it was saved for), and the form says so beforehand.
 */
export function ConnectionEditor({ connection, config, onClose, onTestResult, onSaveError }: ConnectionEditorProps) {
  const { t } = useI18n();
  const compatible = connection.kind === "openai-compatible";
  const initialHeaders = () => Object.entries(connection.headers ?? {}).map(([name, value]) => ({ name, value }));
  const [label, setLabel] = useState(connection.label);
  const [baseURL, setBaseURL] = useState(connection.baseURL);
  const [key, setKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [headers, setHeaders] = useState<HeaderRow[]>(initialHeaders);
  const [declared, setDeclared] = useState<DeclaredDraft>(() => declaredDraft(connection.declared));
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [results, setResults] = useState<Outcome[]>([]);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const usesKey = needsKey(connection);
  const state = keyState(connection);
  const url = normalizeBaseURL(connection.kind, baseURL);
  const originChanged = originOf(url) !== originOf(connection.baseURL);
  const headersChanged = JSON.stringify(headers.filter((h) => h.name.trim())) !== JSON.stringify(initialHeaders());
  const declaredChanged = JSON.stringify(declared) !== JSON.stringify(declaredDraft(connection.declared));
  const dirty =
    label.trim() !== connection.label ||
    url !== connection.baseURL ||
    key.trim() !== "" ||
    removeKey ||
    (compatible && (headersChanged || declaredChanged));
  const invalid =
    !originOf(url) ||
    (compatible &&
      (headers.some((h) => isAuthorization(h.name)) ||
        !positive(declared.contextTokens) ||
        (declared.maxOutputTokens.trim() !== "" && !positive(declared.maxOutputTokens))));

  async function save() {
    if (!removeKey && key.trim() && !keyIsWellFormed(cleanKey(key))) {
      setResults([{ ok: false, text: t("llm.apiKeyMalformed") }]);
      return;
    }
    setBusy("save");
    setResults([]);
    try {
      const patch: Partial<Omit<Connection, "id" | "kind">> = { label: label.trim() || connection.label, baseURL: url };
      if (compatible) {
        patch.headers = Object.fromEntries(headers.filter((h) => h.name.trim()).map((h) => [h.name.trim(), h.value]));
        if (connection.declared || declaredChanged) {
          patch.declared = {
            vision: declared.vision,
            tools: declared.tools,
            contextTokens: Number(declared.contextTokens),
            ...(declared.maxOutputTokens.trim() ? { maxOutputTokens: Number(declared.maxOutputTokens) } : {}),
            reasoningEfforts: declared.reasoningEfforts,
          };
        }
      }
      const updated = await updateConnection(connection.id, patch);
      let sessionOnly = false;
      if (removeKey) await deleteKey(updated);
      else if (key.trim()) sessionOnly = (await saveKey(updated, key)) === "session";
      setKey("");
      setRemoveKey(false);
      setLabel(updated.label);
      setBaseURL(updated.baseURL);
      setHeaders(Object.entries(updated.headers ?? {}).map(([name, value]) => ({ name, value })));
      setDeclared(declaredDraft(updated.declared));
      setResults([{ ok: true, text: t(sessionOnly ? "settings.sessionKeyNotice" : "settings.connectionSaved") }]);
    } catch {
      onSaveError?.();
      setResults([{ ok: false, text: t("settings.saveFailed") }]);
    }
    // After the catch rather than in a `finally`, which the compiler cannot lower: the catch never rethrows.
    setBusy(null);
  }

  async function test() {
    setBusy("test");
    setResults([]);
    const on = (b: { connection: string; model: string } | null) => (b && b.connection === connection.id ? b.model : null);
    const toolModel = on(config.roles.assistant) ?? on(config.roles.quick);
    const visionModel = on(boundRole(config, "vision"));
    const out: Outcome[] = [];
    try {
      if (toolModel) {
        const r = await testConnection(connection, toolModel, { t });
        out.push(r.tools.ok ? { ok: true, text: t("settings.testTools", { model: toolModel }) } : { ok: false, text: r.tools.error });
        if (r.image) out.push(r.image.ok ? { ok: true, text: t("settings.testImage", { model: visionModel ?? "" }) } : { ok: false, text: r.image.error });
      } else if (visionModel) {
        await testImage(connection, visionModel, { t }).then(
          () => out.push({ ok: true, text: t("settings.testImage", { model: visionModel }) }),
          (e) => out.push({ ok: false, text: e instanceof Error ? e.message : String(e) }),
        );
      } else {
        // No role uses it yet: whether it answers, and what it serves.
        const models = await listModels(connection, { refresh: true });
        out.push({ ok: true, text: t("settings.testReachable", { count: models.length }) });
      }
    } catch (e) {
      out.push({ ok: false, text: formatLlmError(e, t) });
    }
    // After the catch rather than in a `finally`, which the compiler cannot lower: the catch never rethrows.
    setBusy(null);
    setResults(out);
    const failed = out.find((o) => !o.ok);
    onTestResult?.(failed ? failed.text : out.map((o) => o.text).join(" · "), !failed);
  }

  async function remove() {
    try {
      await removeConnection(connection.id);
      onClose();
    } catch {
      onSaveError?.();
      setResults([{ ok: false, text: t("settings.saveFailed") }]);
    }
  }

  const roles = rolesOn(config, connection.id, t);

  return (
    <div className="settings-connection-editor">
      <Field label={t("settings.connectionName")}>
        {({ id }) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} />}
      </Field>
      <Field label={t("settings.baseUrl")} error={originOf(url) ? undefined : t("settings.baseUrlInvalid")}>
        {({ id, "aria-describedby": d }) => (
          <Input id={id} aria-describedby={d} type="url" value={baseURL} spellCheck={false} onChange={(e) => setBaseURL(e.target.value)} />
        )}
      </Field>
      {originChanged && usesKey && (state === "stored" || state === "session") && (
        <StatusLine role="inline" message={t("settings.originChangeWarning", { origin: originOf(connection.baseURL) })} />
      )}
      {usesKey && (
        <>
          <KeyField
            kind={connection.kind}
            value={key}
            onChange={(v) => {
              setKey(v);
              if (v) setRemoveKey(false);
            }}
            saved={removeKey || originChanged ? "missing" : state}
          />
          {(state === "stored" || state === "session") && !originChanged && (
            <label className="settings-row-toggle">
              <span className="settings-row-title">{t("settings.removeKey")}</span>
              <input
                type="checkbox"
                checked={removeKey}
                onChange={(e) => {
                  setRemoveKey(e.target.checked);
                  if (e.target.checked) setKey("");
                }}
              />
            </label>
          )}
        </>
      )}
      {compatible && <HeadersEditor rows={headers} onChange={setHeaders} />}
      {compatible && <DeclaredEditor value={declared} onChange={setDeclared} />}

      {results.map((r, i) => (
        <StatusLine key={i} role="inline" tone={r.ok ? "success" : "error"} message={r.text} />
      ))}

      {confirmRemove ? (
        <StatusLine
          role="inline"
          message={
            roles.length > 0
              ? t("settings.removeConfirmRoles", { label: connection.label, roles: roles.join(", ") })
              : t("settings.removeConfirm", { label: connection.label })
          }
          actions={
            <>
              <Button variant="secondary" size="sm" onClick={() => void remove()}>
                {t("settings.remove")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
                {t("settings.cancel")}
              </Button>
            </>
          }
        />
      ) : (
        <div className="settings-editor-actions">
          <Button variant="primary" size="sm" disabled={!dirty || invalid || busy !== null} onClick={() => void save()}>
            {busy === "save" ? t("settings.saving") : t("settings.save")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={dirty || busy !== null}
            title={dirty ? t("settings.saveBeforeTest") : undefined}
            onClick={() => void test()}
          >
            {busy === "test" ? t("settings.testing") : t("settings.test")}
          </Button>
          <Button variant="ghost" size="sm" className="settings-editor-remove" disabled={busy !== null} onClick={() => setConfirmRemove(true)}>
            {t("settings.remove")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A new connection: its kind, name, address and key. Saved as one step; tested from its row. */
export function AddConnectionForm({ onClose, onSaveError }: { onClose: () => void; onSaveError?: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<ConnectionKind>("openrouter");
  const [label, setLabel] = useState(KIND_PRESETS.openrouter.label);
  const [baseURL, setBaseURL] = useState(KIND_PRESETS.openrouter.baseURL);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = normalizeBaseURL(kind, baseURL);

  function choose(next: ConnectionKind) {
    setKind(next);
    setLabel(KIND_PRESETS[next].label);
    setBaseURL(KIND_PRESETS[next].baseURL);
  }

  async function add() {
    if (key.trim() && !keyIsWellFormed(cleanKey(key))) {
      setError(t("llm.apiKeyMalformed"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const connection = await addConnection({ kind, label: label.trim() || KIND_PRESETS[kind].label, baseURL: url });
      if (needsKey(connection) && key.trim()) await saveKey(connection, key);
      onClose();
    } catch {
      onSaveError?.();
      setError(t("settings.saveFailed"));
    }
    // After the catch rather than in a `finally`, which the compiler cannot lower: the catch never rethrows.
    setBusy(false);
  }

  return (
    <div className="settings-connection-editor">
      <Field label={t("settings.connectionKind")}>
        {({ id }) => (
          <select id={id} className="ui-input ui-input--md" value={kind} onChange={(e) => choose(e.target.value as ConnectionKind)}>
            {CONNECTION_KINDS.map((k) => (
              <option key={k} value={k}>
                {k === "openai-compatible" ? t("settings.kindCompatible") : KIND_PRESETS[k].label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t("settings.connectionName")}>
        {({ id }) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} />}
      </Field>
      <Field label={t("settings.baseUrl")}>
        {({ id }) => (
          <Input id={id} type="url" value={baseURL} spellCheck={false} placeholder="https://api.example.com/v1" onChange={(e) => setBaseURL(e.target.value)} />
        )}
      </Field>
      {needsKey({ kind }) && <KeyField kind={kind} value={key} onChange={setKey} onEnter={() => void add()} />}
      {error && <StatusLine role="inline" tone="error" message={error} />}
      <div className="settings-editor-actions">
        <Button variant="primary" size="sm" disabled={busy || !originOf(url)} onClick={() => void add()}>
          {busy ? t("settings.saving") : t("settings.addConnectionSave")}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
          {t("settings.cancel")}
        </Button>
      </div>
    </div>
  );
}
