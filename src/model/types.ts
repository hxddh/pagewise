/**
 * The model configuration (44.0): connections, and the roles that use them.
 * Design and rules: docs/MODEL-CONFIG.md. No older shape is read.
 */

/** The kind of endpoint a connection talks to; picks the SDK provider. */
export type ConnectionKind = "openai" | "deepseek" | "openrouter" | "ollama" | "openai-compatible";

export const CONNECTION_KINDS: readonly ConnectionKind[] = ["openai", "deepseek", "openrouter", "ollama", "openai-compatible"];

/** The SDK's reasoning levels (`LanguageModelCallOptions.reasoning`), without "provider-default". */
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const REASONING_ORDER: readonly ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** What the reader picks for the assistant: "auto" lets the run pick per step. */
export type ReasoningChoice = "auto" | ReasoningEffort;

/** Answer length, sent as `textVerbosity` where the model takes it. */
export type Verbosity = "auto" | "low" | "medium" | "high";

/**
 * Capabilities the reader states for an `openai-compatible` endpoint, which no
 * catalog or endpoint describes. Never used for the other kinds.
 */
export interface DeclaredCapabilities {
  vision: boolean;
  tools: boolean;
  contextTokens: number;
  maxOutputTokens?: number;
  reasoningEfforts: ReasoningEffort[];
}

/** One endpoint and its key. The key lives in the OS store under `id`, bound to `baseURL`'s origin. */
export interface Connection {
  /** `c_` and 4–16 lowercase letters or digits; the key slot in the OS store. */
  id: string;
  kind: ConnectionKind;
  label: string;
  /** Always set, for every kind (a preset fills it; the reader may change it). */
  baseURL: string;
  /** Extra request headers; `openai-compatible` only. Never an Authorization header. */
  headers?: Record<string, string>;
  /** `openai-compatible` only. */
  declared?: DeclaredCapabilities;
}

/** What the app uses a model for. */
export type RoleId = "assistant" | "vision" | "quick";

export interface RoleBinding {
  /** A `Connection.id` in the same config. */
  connection: string;
  model: string;
}

export interface AssistantBinding extends RoleBinding {
  reasoning: ReasoningChoice;
  verbosity: Verbosity;
}

/**
 * The whole stored config (`models.json`, key `models`).
 * - `vision: null` → the assistant model when it can see, else local OCR only.
 * - `vision: "off"` → no model reads pages, even an assistant that can see
 *   (chosen in Models, or saved by Setup when the image test failed).
 * - `quick: null` → the assistant model at its lowest reasoning level.
 */
export interface ModelConfig {
  version: 1;
  connections: Connection[];
  roles: {
    assistant: AssistantBinding | null;
    vision: RoleBinding | typeof VISION_OFF | null;
    quick: RoleBinding | null;
  };
}

/** Where one capability answer came from, shown to the reader. */
export type CapabilitySource = "catalog" | "openrouter" | "ollama" | "declared" | "table" | "default";

/** What the app knows about one model on one connection. */
export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  /** Levels the model accepts, weakest first; empty = the model takes no reasoning setting. */
  reasoningEfforts: ReasoningEffort[];
  /** The model reasons unless told not to (DeepSeek V4). */
  reasoningDefaultOn: boolean;
  /** Takes `textVerbosity`. */
  verbosity: boolean;
  contextTokens: number;
  /** null = no stated limit. */
  maxOutputTokens: number | null;
  sources: {
    vision: CapabilitySource;
    tools: CapabilitySource;
    reasoning: CapabilitySource;
    context: CapabilitySource;
  };
}

/** How the key for a connection reaches the request. */
export type KeyState = "stored" | "session" | "none" | "missing";

/** A role resolved for one call. */
export interface ResolvedRole {
  role: RoleId;
  connection: Connection;
  model: string;
  capabilities: ModelCapabilities;
}

/** Defaults for a new connection of each kind. */
export interface KindPreset {
  label: string;
  baseURL: string;
  /** Whether a request needs a key at all. */
  keyRequired: boolean;
  /** Where to get a key, if the service has such a page. */
  keyURL?: string;
}

export const KIND_PRESETS: Record<ConnectionKind, KindPreset> = {
  openai: { label: "OpenAI", baseURL: "https://api.openai.com/v1", keyRequired: true, keyURL: "https://platform.openai.com/api-keys" },
  deepseek: { label: "DeepSeek", baseURL: "https://api.deepseek.com", keyRequired: true, keyURL: "https://platform.deepseek.com/api_keys" },
  openrouter: { label: "OpenRouter", baseURL: "https://openrouter.ai/api/v1", keyRequired: true, keyURL: "https://openrouter.ai/keys" },
  ollama: { label: "Ollama", baseURL: "http://localhost:11434/v1", keyRequired: false },
  "openai-compatible": { label: "OpenAI-compatible", baseURL: "", keyRequired: true },
};

/** The scan role switched off: pages are read on this computer only. */
export const VISION_OFF = "off";

/** What a role picker writes: a binding, unset (null), or off (vision only). */
export type RoleChoice = RoleBinding | typeof VISION_OFF | null;

/** A role's own binding, without fallbacks; null when unset or switched off. */
export function boundRole(config: ModelConfig, role: RoleId): RoleBinding | null {
  const b = config.roles[role];
  return b === VISION_OFF ? null : b;
}

export const CONNECTION_ID_RE = /^c_[a-z0-9]{4,16}$/;

export const EMPTY_CONFIG: ModelConfig = {
  version: 1,
  connections: [],
  roles: { assistant: null, vision: null, quick: null },
};
