/**
 * What the model settings and the setup screen need to say about models:
 * which ones a role can use and why not, the starting choice per role, and
 * the capability tags a list shows. Everything comes from `ModelCapabilities`
 * (docs/MODEL-CONFIG.md, "Capabilities"); nothing is read from a model's name.
 */
import { ensureCapabilities, resolveCapabilities } from "../../model/capabilities";
import { loadCatalogs } from "../../model/catalogs";
import { RECOMMENDED_MODELS, type ListedModel } from "../../model/discovery";
import type { CapabilitySource, Connection, ConnectionKind, ModelCapabilities, RoleId } from "../../model/types";

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Why a model cannot fill a role, or null when it can. */
export type Unusable = "noTools" | "noVision";

export function unusableFor(role: RoleId, caps: ModelCapabilities): Unusable | null {
  if (role === "assistant" && !caps.tools) return "noTools";
  if (role === "vision" && !caps.vision) return "noVision";
  return null;
}

/**
 * What a typed id the service does not list can do, for the picker (47.0): for
 * scans, a model nothing says is blind can be chosen — the reader names it as one
 * that sees, and `roles.ts` takes it so.
 */
export function typedCapabilities(role: RoleId, caps: ModelCapabilities): ModelCapabilities {
  if (role !== "vision" || caps.vision || caps.sources.vision !== "default") return caps;
  return { ...caps, vision: true, sources: { ...caps.sources, vision: "declared" } };
}

/**
 * Ollama answers capabilities one model at a time; a long list is asked about
 * in part, and the rest as a search brings them into view (`probeOllama`).
 */
export const OLLAMA_SHOW_LIMIT = 40;

/** Capabilities for every listed model, after fetching what the kind needs. Never throws. */
export async function capabilitiesFor(
  connection: Connection,
  models: readonly ListedModel[],
): Promise<Map<string, ModelCapabilities>> {
  const out = new Map<string, ModelCapabilities>();
  if (connection.kind === "openai" || connection.kind === "deepseek") await loadCatalogs();
  if (connection.kind === "ollama") {
    await Promise.all(
      models.slice(0, OLLAMA_SHOW_LIMIT).map(async (m) => {
        out.set(m.id, await ensureCapabilities(connection, m.id));
      }),
    );
  }
  for (const m of models) if (!out.has(m.id)) out.set(m.id, resolveCapabilities(connection, m.id));
  return out;
}

/** Whether an Ollama model's capabilities are still the defaults: it has not been asked yet. */
export function unprobed(connection: Pick<Connection, "kind">, caps: ModelCapabilities | undefined): boolean {
  return connection.kind === "ollama" && (!caps || caps.sources.vision === "default");
}

/** Ask Ollama about up to `OLLAMA_SHOW_LIMIT` of `ids`. Never throws. */
export async function probeOllama(connection: Connection, ids: readonly string[]): Promise<Map<string, ModelCapabilities>> {
  const out = new Map<string, ModelCapabilities>();
  await Promise.all(
    ids.slice(0, OLLAMA_SHOW_LIMIT).map(async (id) => {
      out.set(id, await ensureCapabilities(connection, id).catch(() => resolveCapabilities(connection, id)));
    }),
  );
  return out;
}

export interface RolePicks {
  assistant: string | null;
  vision: string | null;
  quick: string | null;
}

/**
 * One model per role from what a connection lists:
 * - assistant: the recommended model when it takes tools, else the first whose
 *   tools a source confirms, else the first not known to lack them;
 * - vision: the recommended scan model when it can see, else the assistant when
 *   it can, else the first that can; null when none can;
 * - quick: the recommended cheaper model when it is listed, else null (the
 *   assistant at its lowest level).
 */
export function pickRoles(kind: ConnectionKind, models: readonly ListedModel[], caps: Map<string, ModelCapabilities>): RolePicks {
  const rec = RECOMMENDED_MODELS[kind];
  const listed = (id: string | undefined) => (id && models.some((m) => m.id === id) ? id : undefined);
  const capsOf = (id: string) => caps.get(id);
  const tools = models.filter((m) => capsOf(m.id)?.tools);
  const recAssistant = listed(rec.assistant);
  const assistant =
    (recAssistant && capsOf(recAssistant)?.tools ? recAssistant : undefined) ??
    tools.find((m) => capsOf(m.id)?.sources.tools !== "default")?.id ??
    tools[0]?.id ??
    null;
  const recVision = listed(rec.vision);
  const vision =
    (recVision && capsOf(recVision)?.vision ? recVision : undefined) ??
    (assistant && capsOf(assistant)?.vision ? assistant : undefined) ??
    models.find((m) => capsOf(m.id)?.vision)?.id ??
    null;
  const recQuick = listed(rec.quick);
  const quick = recQuick && recQuick !== assistant ? recQuick : null;
  return { assistant, vision, quick };
}

/** 400000 → "400K", 1050000 → "1.05M". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(2))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

/** The tags a model is listed with: sees images, tools, context, reasoning levels. */
export function capabilityTags(caps: ModelCapabilities, t: T): string[] {
  const tags: string[] = [];
  if (caps.vision) tags.push(t("settings.capVision"));
  if (caps.tools) tags.push(t("settings.capTools"));
  tags.push(t("settings.capContext", { tokens: formatTokens(caps.contextTokens) }));
  if (caps.reasoningEfforts.length > 0) {
    tags.push(t("settings.capReasoning", { levels: caps.reasoningEfforts.map((e) => t(`settings.effort.${e}`)).join(" · ") }));
  }
  return tags;
}

/**
 * The tags and where they came from: "Uses tools · 128K context — from OpenRouter". A context size of another source
 * says its own beside it (56.0): "from the AI SDK catalog, assumed" did not say what was assumed.
 */
export function capabilityLine(caps: ModelCapabilities, t: T): string {
  const { tools, vision, reasoning, context } = caps.sources;
  const others = new Set<CapabilitySource>([tools, vision, reasoning]);
  const size = t("settings.capContext", { tokens: formatTokens(caps.contextTokens) });
  const source = t(`settings.source.${context}`);
  // In Chinese, Chinese brackets.
  const beside = /\p{Script=Han}/u.test(size) ? `${size}（${source}）` : `${size} (${source})`;
  const own = others.has(context) && others.size === 1 ? size : beside;
  return t("settings.capsLine", {
    tags: capabilityTags(caps, t).map((tag) => (tag === size ? own : tag)).join(" · "),
    sources: [...others].map((s) => t(`settings.source.${s}`)).join(", "),
  });
}

/** One line per capability and its source, for a tooltip. */
export function capabilityDetail(caps: ModelCapabilities, t: T): string {
  const yesNo = (v: boolean) => (v ? t("settings.capYes") : t("settings.capNo"));
  return [
    `${t("settings.capVision")}: ${yesNo(caps.vision)} (${t(`settings.source.${caps.sources.vision}`)})`,
    `${t("settings.capTools")}: ${yesNo(caps.tools)} (${t(`settings.source.${caps.sources.tools}`)})`,
    `${t("settings.capContext", { tokens: formatTokens(caps.contextTokens) })} (${t(`settings.source.${caps.sources.context}`)})`,
  ].join("\n");
}
