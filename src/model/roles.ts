/**
 * A role resolved for a call: the connection, the model, and what it can do.
 *
 * - `vision: null` → the assistant model when it can see, else no vision role
 *   (pages without text are read on this computer only).
 * - `vision: "off"` → no vision role, whatever the assistant can do.
 * - `quick: null` → the assistant model (at its lowest reasoning level, policy.ts).
 */
import { ensureCapabilities, resolveCapabilities } from "./capabilities";
import { keyState, keyStateKnown, refreshKeyState } from "./keys";
import { getModelConfig, loadModelConfig } from "./store";
import { VISION_OFF, type Connection, type ModelConfig, type ModelCapabilities, type ResolvedRole, type RoleBinding, type RoleId } from "./types";

/** The binding a role uses, after the null fallbacks that need no capabilities. */
function bindingFor(role: RoleId, config: ModelConfig): RoleBinding | null {
  if (role === "assistant") return config.roles.assistant;
  if (role === "quick") return config.roles.quick ?? config.roles.assistant;
  if (config.roles.vision === VISION_OFF) return null;
  return config.roles.vision ?? config.roles.assistant;
}

function connectionOf(binding: RoleBinding | null, config: ModelConfig): Connection | undefined {
  return binding ? config.connections.find((c) => c.id === binding.connection) : undefined;
}

function resolved(
  role: RoleId,
  config: ModelConfig,
  capabilitiesFor: (c: Connection, model: string) => ModelCapabilities,
): ResolvedRole | null {
  const binding = bindingFor(role, config);
  const connection = connectionOf(binding, config);
  if (!binding || !connection) return null;
  let capabilities = capabilitiesFor(connection, binding.model);
  // The assistant stands in for vision only when it can see.
  if (role === "vision" && !config.roles.vision && !capabilities.vision) return null;
  // A model the reader named for reading pages, that nothing lists as blind or
  // sighted, is taken at their word (47.0): a typed id no catalog knows.
  if (role === "vision" && config.roles.vision && !capabilities.vision && capabilities.sources.vision === "default") {
    capabilities = { ...capabilities, vision: true, sources: { ...capabilities.sources, vision: "declared" } };
  }
  return { role, connection, model: binding.model.trim(), capabilities };
}

/** The role for a call, from the config and capabilities known now; null when it has none. */
export function resolveRole(role: RoleId, config: ModelConfig = getModelConfig()): ResolvedRole | null {
  return resolved(role, config, resolveCapabilities);
}

/**
 * `resolveRole` after reading the config, fetching what the capabilities need
 * (OpenRouter's list, Ollama's show/ps; `fresh` asks Ollama's ps again) and
 * hearing from the OS store whether the connection has a key, so a caller's
 * `keyState` check never reads "missing" only because the store has not
 * answered yet (a scan sweep that starts at launch).
 */
export async function ensureRole(role: RoleId, signal?: AbortSignal, opts: { fresh?: boolean } = {}): Promise<ResolvedRole | null> {
  const config = await loadModelConfig();
  const binding = bindingFor(role, config);
  const connection = connectionOf(binding, config);
  if (!binding || !connection) return null;
  const [capabilities] = await Promise.all([
    ensureCapabilities(connection, binding.model, signal, opts),
    keyStateKnown(connection) ? null : refreshKeyState(connection),
  ]);
  return resolved(role, config, () => capabilities);
}

/** Why the assistant cannot answer, or null when it can. */
export type AssistantBlock = "no-model" | "no-key" | "no-tools";

/** What stands between the reader and an answer (checked before a send). */
export function assistantBlock(config: ModelConfig = getModelConfig()): AssistantBlock | null {
  const role = resolveRole("assistant", config);
  if (!role || !role.model) return "no-model";
  if (keyState(role.connection) === "missing") return "no-key";
  if (!role.capabilities.tools) return "no-tools";
  return null;
}

/** Whether the assistant can be asked: a model, a key where one is needed, and tools. */
export function canUseAssistant(config: ModelConfig = getModelConfig()): boolean {
  return assistantBlock(config) === null;
}

/** Whether pages and figures can be read by a model (a vision role that can see, with its key). */
export function visionRoleReady(config: ModelConfig = getModelConfig()): boolean {
  const role = resolveRole("vision", config);
  return !!role && role.capabilities.vision && keyState(role.connection) !== "missing";
}

/** A short label for a resolved role: "model · connection". */
export function roleLabel(role: Pick<ResolvedRole, "connection" | "model">): string {
  return `${role.model} · ${role.connection.label}`;
}
