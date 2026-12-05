import { createAtomicStore, type StoreHandle } from "./atomic-store";
import { createStoreRuntime } from "./json-store";
import { adoptApiKey, deleteApiKey, hasApiKey, isRealKey, setApiKey, STORED_KEY_PLACEHOLDER } from "./api-key-store";
import {
  ALL_PROVIDER_IDS,
  DEFAULT_SETTINGS,
  LEGACY_MODEL_MAP,
  PROVIDER_PRESETS,
  defaultVisionModel,
  visionPresetModels,
  type LlmSettings,
  type LlmStoreV3,
  type ProviderId,
  type ProviderProfile,
} from "./types";
import { canSeeWith, isKnownNonVisionModel, isThinkingCapableModel, isToolModel, isVisionModel } from "./model-capabilities";

const STORE_PATH = "settings.json";
const SETTINGS_KEY = "llm";

/**
 * Everything a previous version may have written, read exactly once.
 *
 * 18.0 rewrote the payload to v3 and deleted the ladder of migrations that used
 * to run on every read: v1's flat object, v2's `profiles`, the legacy single
 * `apiKey` slot, `apiKeysCleared` tombstones and the keychain-import flag. What
 * replaced them is one function (`migrateToV3`) that runs when the payload on
 * disk is not v3, and nothing after it. Only v3 is ever written.
 */
interface LegacyPayload {
  version?: number;
  activeProvider?: ProviderId;
  profiles?: Partial<Record<ProviderId, ProviderProfile>>;
  /** v1: one flat settings object. */
  provider?: ProviderId;
  model?: string;
  baseURL?: string;
  thinkingEnabled?: boolean;
  connectionVerified?: boolean;
  /** v1/v2 key carriers. */
  apiKey?: string;
  apiKeys?: Partial<Record<ProviderId, string>>;
  apiKeysCleared?: Partial<Record<ProviderId, true>>;
  apiKeysMigratedFromKeychain?: boolean;
  /** v3. */
  keys?: Partial<Record<ProviderId, string | null>>;
  keyStored?: Partial<Record<ProviderId, boolean>>;
}

type StoredPayload = LegacyPayload;

type KeychainGet = (provider: ProviderId) => Promise<string>;
type KeychainSet = (provider: ProviderId, key: string, baseUrl?: string) => Promise<void>;
/** Store `mirror` unless the keychain holds a different key; true when it now holds `mirror`. */
type KeychainAdopt = (provider: ProviderId, mirror: string, baseUrl?: string) => Promise<boolean>;

/**
 * The keychain as the webview sees it since 39.0: whether a key is stored, as
 * the placeholder or "", never the key — `model_request` in Rust adds it.
 */
const storedKeyStandIn: KeychainGet = async (provider) =>
  (await hasApiKey(provider)) ? STORED_KEY_PLACEHOLDER : "";

/** The adopt a test keychain of `get`/`set` implies — what Rust's `adopt_api_key` does. */
function adoptVia(get: KeychainGet, set: KeychainSet): KeychainAdopt {
  return async (provider, mirror, baseUrl) => {
    const existing = (await get(provider)).trim();
    if (existing && existing !== mirror) return false;
    if (!existing) await set(provider, mirror, baseUrl);
    return true;
  };
}

/**
 * The store handle and the write lock, exactly as every other store takes them
 * (`json-store.ts`). Until 20.0 this module had its own byte-identical copy of
 * the lock — the seventh of seven.
 */
const runtime = createStoreRuntime<StoreHandle>(() => getStore());

/**
 * Session-level record of a keychain we couldn't reach (denied/blocked prompt).
 * Once set, no code path consults the keychain again this session — a single
 * background index sweep otherwise fires hundreds of keychain accesses
 * (loadVisionSettings per page × concurrency). Cleared when the reader opens
 * Settings, which is the moment to re-ask the OS.
 */
let keychainBlockedThisSession = false;
export function resetKeychainBlockedFlag(): void {
  const wasBlocked = keychainBlockedThisSession;
  keychainBlockedThisSession = false;
  if (wasBlocked) forgetSessionKey();
}

/**
 * API keys resolved this session, so the OS keychain is asked once per key.
 *
 * On a machine where the keychain works there is deliberately no plaintext
 * mirror on disk, so every read would otherwise go to the OS — and settings are
 * resolved on every vision-indexed page. On macOS, where an unsigned build's
 * changed signature makes the system re-ask for the login keychain password,
 * that is one prompt per page. Cleared whenever a key is written or removed,
 * which is the only way it changes from inside the app.
 */
const sessionKeys = new Map<ProviderId, string>();
const inFlightKeyLoads = new Map<ProviderId, Promise<string>>();
function forgetSessionKey(provider?: ProviderId): void {
  if (provider === undefined) {
    sessionKeys.clear();
    inFlightKeyLoads.clear();
  } else {
    sessionKeys.delete(provider);
    inFlightKeyLoads.delete(provider);
  }
}

/** In-memory store + injectable keychain for unit tests. */
let memoryStore: { value: StoredPayload | null } | null = null;
let keychainGet: KeychainGet = storedKeyStandIn;
let keychainSet: KeychainSet = setApiKey;
let keychainAdopt: KeychainAdopt = adoptApiKey;

/**
 * Test seam: swap the Tauri store for an in-memory one and inject a fake keychain.
 * Passing no args (or a keychain that throws) simulates a machine with no working keychain.
 */
export function __resetSettingsStoreForTests(opts?: {
  store?: StoredPayload | null;
  keychain?: { get?: KeychainGet; set?: KeychainSet } | null;
}): void {
  memoryStore = { value: opts?.store ?? null };
  runtime.resetStore();
  runtime.resetLock();
  keychainBlockedThisSession = false;
  forgetSessionKey();
  keychainGet = opts?.keychain?.get ?? storedKeyStandIn;
  keychainSet = opts?.keychain?.set ?? setApiKey;
  keychainAdopt = opts?.keychain ? adoptVia(keychainGet, keychainSet) : adoptApiKey;
}

/** Test helper: inspect the raw persisted payload (including plaintext mirrors). */
export function __peekSettingsStoreForTests(): StoredPayload | null {
  return memoryStore ? memoryStore.value : null;
}

/** The real store, or the in-memory one tests install. */
function getStore(): StoreHandle {
  if (memoryStore) {
    const mem = memoryStore;
    return {
      get: async (key: string) => (key === SETTINGS_KEY ? mem.value : null),
      set: async (key: string, value: unknown) => {
        if (key === SETTINGS_KEY) mem.value = value as StoredPayload;
      },
      save: async () => {},
    } as unknown as StoreHandle;
  }
  return createAtomicStore(STORE_PATH);
}

/** Serializes every write so two saves can't interleave their set/save cycles. */
const withStoreLock = runtime.withStoreLock;

export function defaultProviderProfile(provider: ProviderId): ProviderProfile {
  if (provider === "custom") {
    return {
      model: "",
      visionModel: "",
      baseURL: "",
      thinkingEnabled: false,
      connectionVerified: false,
    };
  }
  const preset = PROVIDER_PRESETS[provider];
  return {
    model: preset.defaultModel,
    visionModel: defaultVisionModel(provider),
    thinkingEnabled: false,
    connectionVerified: false,
  };
}

/**
 * Coerce a stored profile into something the app can use.
 *
 * This is the only place legacy model ids are rewritten: `deepseek-chat` and
 * `deepseek-reasoner` map to their current equivalents, a DeepSeek `/v1` base
 * URL is dropped (the endpoint does not use it), and OpenRouter's retired
 * `deepseek/deepseek-v4-*` routes fall back to a tool-capable model. A rewrite
 * clears `connectionVerified`, because a model that has never been tested is
 * exactly what that flag would otherwise claim.
 */
function normalizeProfile(provider: ProviderId, profile: ProviderProfile): ProviderProfile {
  const fallback = defaultProviderProfile(provider);
  let model = typeof profile.model === "string" && profile.model.trim() ? profile.model.trim() : fallback.model;
  let thinking = !!profile.thinkingEnabled;
  let verified = !!profile.connectionVerified;
  let baseURL = profile.baseURL;
  let visionModel = profile.visionModel?.trim() ?? "";

  const legacy = LEGACY_MODEL_MAP[model];
  if (legacy) {
    model = legacy.model;
    thinking = legacy.thinkingEnabled;
    verified = false;
  }
  if (
    provider === "deepseek" &&
    (baseURL === "https://api.deepseek.com/v1" || baseURL === "https://api.deepseek.com/v1/")
  ) {
    baseURL = undefined;
    verified = false;
  }
  if (
    provider === "openrouter" &&
    (model === "deepseek/deepseek-v4-flash" || model === "deepseek/deepseek-v4-pro")
  ) {
    model = "openai/gpt-4o-mini";
    verified = false;
  }

  if (provider !== "custom") {
    const visionPresets = visionPresetModels(provider);
    if (!visionModel) {
      visionModel =
        isVisionModel(provider, model) && !isToolModel(provider, model)
          ? model
          : defaultVisionModel(provider);
    } else if (
      visionPresets.length > 0 &&
      !visionPresets.includes(visionModel) &&
      visionModel === model &&
      isToolModel(provider, model)
    ) {
      visionModel = defaultVisionModel(provider);
    } else if (visionModel === "google/gemma-4-31b-it:free" && visionPresets.length > 0) {
      visionModel = defaultVisionModel(provider);
    }
    if (thinking && !isThinkingCapableModel(provider, model)) thinking = false;
  }

  return {
    model,
    visionModel: visionModel || undefined,
    baseURL,
    thinkingEnabled: thinking,
    connectionVerified: verified,
  };
}

function isLlmStoreV3(raw: StoredPayload | null | undefined): raw is LlmStoreV3 & StoredPayload {
  return (
    !!raw &&
    typeof raw === "object" &&
    raw.version === 3 &&
    ALL_PROVIDER_IDS.includes(raw.activeProvider as ProviderId) &&
    !!raw.profiles &&
    typeof raw.profiles === "object" &&
    !Array.isArray(raw.profiles)
  );
}

/**
 * Fold anything older than v3 into v3, consulting the keychain at most once.
 *
 * Three jobs, in order:
 *
 *  1. Profiles. v2 has one per provider; v1 has a single flat object. Each is
 *     normalized (see `normalizeProfile`), and the active provider always ends
 *     up with a profile so later reads never have to invent one.
 *  2. Keys already on disk. v3's `keys` map wins; then v2's per-provider
 *     mirrors; then v1's single slot; and `apiKeysCleared` becomes a `null`,
 *     which is v3's way of saying "the reader removed this one — do not ask the
 *     keychain again".
 *  3. The keychain. A mirror is a fallback, not a home: where the keychain is
 *     reachable, a mirrored key is moved into it and taken off the disk. Where
 *     the keychain refuses, keys found this session are cached in memory and
 *     the mirror is kept — that is the machine this mirror exists for.
 */
async function migrateToV3(raw: StoredPayload | null): Promise<LlmStoreV3> {
  const profiles: Partial<Record<ProviderId, ProviderProfile>> = {};
  if (raw?.profiles && typeof raw.profiles === "object" && !Array.isArray(raw.profiles)) {
    for (const id of ALL_PROVIDER_IDS) {
      const existing = raw.profiles[id];
      if (existing) profiles[id] = normalizeProfile(id, existing);
    }
  } else {
    const provider = ALL_PROVIDER_IDS.includes(raw?.provider as ProviderId)
      ? (raw?.provider as ProviderId)
      : DEFAULT_SETTINGS.provider;
    profiles[provider] = normalizeProfile(provider, {
      model: typeof raw?.model === "string" ? raw.model : "",
      baseURL: raw?.baseURL,
      thinkingEnabled: raw?.thinkingEnabled,
      connectionVerified: false,
    });
  }
  const activeProvider = ALL_PROVIDER_IDS.includes((raw?.activeProvider ?? raw?.provider) as ProviderId)
    ? ((raw?.activeProvider ?? raw?.provider) as ProviderId)
    : DEFAULT_SETTINGS.provider;
  if (!profiles[activeProvider]) profiles[activeProvider] = defaultProviderProfile(activeProvider);

  const keys: Partial<Record<ProviderId, string | null>> = { ...(raw?.keys ?? {}) };
  for (const [provider, value] of Object.entries(raw?.apiKeys ?? {})) {
    if (keys[provider as ProviderId] === undefined && typeof value === "string" && value.trim()) {
      keys[provider as ProviderId] = value.trim();
    }
  }
  for (const [provider, cleared] of Object.entries(raw?.apiKeysCleared ?? {})) {
    if (keys[provider as ProviderId] === undefined && cleared) keys[provider as ProviderId] = null;
  }
  const legacyKey = raw?.apiKey?.trim();
  if (legacyKey && keys[activeProvider] === undefined) keys[activeProvider] = legacyKey;

  // Mirrors → keychain, then off the disk. Never probe providers that have no
  // plaintext mirror on disk: keys already in the credential vault are loaded
  // lazily on demand when the assistant or Settings actually needs them (27.0).
  const keyStored: Partial<Record<ProviderId, boolean>> = { ...(raw?.keyStored ?? {}) };
  for (const provider of ALL_PROVIDER_IDS) {
    if (keys[provider] === null) keyStored[provider] = false;
    const mirror = keys[provider];
    if (typeof mirror !== "string" || !mirror.trim()) continue;
    try {
      if (!(await keychainAdopt(provider, mirror.trim(), profiles[provider]?.baseURL))) continue; // a different key: leave the mirror alone
      delete keys[provider];
      keyStored[provider] = true;
      forgetSessionKey(provider);
    } catch {
      keychainBlockedThisSession = true;
      break;
    }
  }

  const next: LlmStoreV3 = { version: 3, activeProvider, profiles };
  const entries = Object.entries(keys).filter(
    ([, value]) => value === null || (typeof value === "string" && value.trim().length > 0),
  );
  if (entries.length > 0) next.keys = Object.fromEntries(entries);
  if (Object.keys(keyStored).length > 0) next.keyStored = keyStored;
  await writePayload(next);
  return next;
}

/**
 * Persist a v3 payload. `keyUpdate` is the only way the key map changes:
 * a non-empty key the keychain accepted is not written to disk, one it refused
 * has to be (or the next launch loses it), and an empty key is a tombstone —
 * `null`, which stops the keychain from ever being asked for that provider again.
 *
 * `movedToKeychain` is the second way, added in 20.0: providers whose plaintext
 * mirror has just moved into the keychain are dropped from the map. The merge
 * below is a union with what is already on disk, so a removal has to be said out
 * loud or the mirror would simply be kept.
 */
async function writePayload(
  storeData: LlmStoreV3,
  keyUpdate?: { provider: ProviderId; apiKey: string; keychainOk?: boolean },
  movedToKeychain: readonly ProviderId[] = [],
): Promise<void> {
  return withStoreLock(async () => {
    const s = await runtime.store();
    const prior = await s.get<StoredPayload>(SETTINGS_KEY);
    // The payload being written wins: it carries the migration's tombstones and
    // mirrors. Anything only the prior read knows about is kept as a floor.
    const keys: Partial<Record<ProviderId, string | null>> = {
      ...(prior?.keys ?? {}),
      ...(storeData.keys ?? {}),
    };
    const keyStored: Partial<Record<ProviderId, boolean>> = {
      ...(prior?.keyStored ?? {}),
      ...(storeData.keyStored ?? {}),
    };

    if (keyUpdate) {
      if (keyUpdate.apiKey.trim()) {
        if (keyUpdate.keychainOk === false) {
          keys[keyUpdate.provider] = keyUpdate.apiKey.trim();
          delete keyStored[keyUpdate.provider];
        } else {
          delete keys[keyUpdate.provider];
          keyStored[keyUpdate.provider] = true;
        }
      } else {
        keys[keyUpdate.provider] = null;
        keyStored[keyUpdate.provider] = false;
      }
    }
    for (const provider of movedToKeychain) {
      delete keys[provider];
      keyStored[provider] = true;
    }

    const payload: LlmStoreV3 = {
      version: 3,
      activeProvider: storeData.activeProvider,
      profiles: storeData.profiles,
    };
    const entries = Object.entries(keys).filter(
      ([, value]) => value === null || (typeof value === "string" && value.trim().length > 0),
    );
    if (entries.length > 0) payload.keys = Object.fromEntries(entries);
    const storedEntries = Object.entries(keyStored).filter(([, value]) => typeof value === "boolean");
    if (storedEntries.length > 0) payload.keyStored = Object.fromEntries(storedEntries);

    await s.set(SETTINGS_KEY, payload);
    await s.save();
  });
}

async function readPayload(): Promise<LlmStoreV3> {
  const s = await runtime.store();
  const raw = await s.get<StoredPayload>(SETTINGS_KEY);
  if (isLlmStoreV3(raw)) return raw;
  return migrateToV3(raw ?? null);
}

/**
 * Offer one plaintext mirror to the keychain again.
 *
 * The mirror exists for the machine where the keychain refused the key — but a
 * refusal is not permanent: an unsigned build gets a new signature, the OS asks
 * again, the reader unlocks their login keychain. Until 20.0 nothing ever
 * re-offered, so a key that landed on disk once stayed there for good — the
 * only exit was to type a *different* key, because re-saving the same one left
 * the mirror in place. This is the exit, and it is careful about the two ways
 * it can be wrong: a keychain holding a *different* key is the reader's current
 * one and is never written over, and the mirror is only dropped once the
 * keychain has read the key back. Returns true when the key is in the keychain;
 * never logs or returns it.
 */
async function moveMirrorToKeychain(provider: ProviderId, mirror: string, baseUrl?: string): Promise<boolean> {
  try {
    if (!(await keychainAdopt(provider, mirror, baseUrl))) return false;
    forgetSessionKey(provider);
    return true;
  } catch {
    keychainBlockedThisSession = true;
    return false;
  }
}

/**
 * Move every plaintext mirror into the keychain, now that it may be reachable.
 *
 * Called when the reader opens Settings — an explicit action, and the moment a
 * system prompt is expected — and after a key is re-saved (see
 * `saveProviderProfile`). Returns how many mirrors came off the disk. The keys
 * themselves are never returned, printed or logged; what lands on disk is only
 * ever the absence of one.
 */
export async function reofferPlaintextMirrors(): Promise<number> {
  const payload = await readPayload();
  const mirrors = Object.entries(payload.keys ?? {}).filter(
    ([, value]) => typeof value === "string" && value.trim().length > 0,
  );
  if (mirrors.length === 0) return 0;
  const moved: ProviderId[] = [];
  for (const [provider, value] of mirrors) {
    if (keychainBlockedThisSession) break;
    const pid = provider as ProviderId;
    if (await moveMirrorToKeychain(pid, (value as string).trim(), payload.profiles[pid]?.baseURL)) {
      moved.push(pid);
    }
  }
  if (moved.length > 0) await writePayload(payload, undefined, moved);
  return moved.length;
}

async function persistApiKey(provider: ProviderId, apiKey: string, baseUrl?: string): Promise<boolean> {
  const trimmed = apiKey.trim();
  forgetSessionKey(provider);
  try {
    await keychainSet(provider, trimmed, baseUrl);
    // Not cached here (39.0): the next read asks the keychain, which answers
    // with the placeholder — the typed key does not stay in the webview.
    return true;
  } catch {
    return false;
  }
}

/**
 * Load API key for a provider: session cache, then the disk mirror, then the
 * keychain (coalesced in-flight and cached once per session, including empty).
 */
async function loadApiKey(provider: ProviderId): Promise<string> {
  if (provider === "ollama") return "ollama";
  const cached = sessionKeys.get(provider);
  if (cached !== undefined) return cached;
  const inflight = inFlightKeyLoads.get(provider);
  if (inflight) return inflight;

  const task = (async () => {
    const payload = await readPayload();
    const afterMigrate = sessionKeys.get(provider);
    if (afterMigrate !== undefined) return afterMigrate;
    const mirror = payload.keys?.[provider];
    if (typeof mirror === "string" && mirror.trim()) {
      const trimmed = mirror.trim();
      sessionKeys.set(provider, trimmed);
      return trimmed;
    }
    if (mirror === null || payload.keyStored?.[provider] === false) {
      sessionKeys.set(provider, "");
      return "";
    }
    if (keychainBlockedThisSession) return "";
    try {
      const fromKeychain = (await keychainGet(provider)).trim();
      sessionKeys.set(provider, fromKeychain);
      const hasKey = fromKeychain.length > 0;
      if (payload.keyStored?.[provider] !== hasKey) {
        void writePayload({
          ...payload,
          keyStored: { ...(payload.keyStored ?? {}), [provider]: hasKey },
        }).catch(() => {});
      }
      return fromKeychain;
    } catch {
      keychainBlockedThisSession = true;
      return "";
    }
  })();

  inFlightKeyLoads.set(provider, task);
  try {
    return await task;
  } finally {
    if (inFlightKeyLoads.get(provider) === task) inFlightKeyLoads.delete(provider);
  }
}

function hasStoredKeyFromPayload(
  payload: LlmStoreV3,
  provider: ProviderId,
  profile: ProviderProfile,
): boolean | "unknown" {
  if (provider === "ollama") return true;
  const cached = sessionKeys.get(provider);
  if (cached !== undefined) return cached.trim().length > 0;
  const mirror = payload.keys?.[provider];
  if (typeof mirror === "string") return mirror.trim().length > 0;
  if (mirror === null) return false;
  const recorded = payload.keyStored?.[provider];
  if (typeof recorded === "boolean") return recorded;
  // Pre-27.0 v3 stores: `connectionVerified: true` confirms a key was tested;
  // when `connectionVerified` is false and `keyStored` is absent, key presence
  // is genuinely unknown until checked once (and recorded into `keyStored`).
  if (profile.connectionVerified) return true;
  return "unknown";
}

function resolveVisionModel(payload: LlmStoreV3, provider: ProviderId): string {
  const profile = profileFor(payload, provider);
  let model =
    profile.visionModel?.trim() ||
    (provider !== "custom"
      ? defaultVisionModel(provider as Exclude<ProviderId, "custom">)
      : "");
  const userScan = profile.visionModel?.trim();
  if (
    provider !== "custom" &&
    model &&
    isKnownNonVisionModel(model) &&
    (!userScan || userScan === profile.model)
  ) {
    model = defaultVisionModel(provider as Exclude<ProviderId, "custom">) || profile.model;
  }
  return provider === "custom" ? model : model || profile.model;
}

function profileToSettings(
  provider: ProviderId,
  profile: ProviderProfile,
  apiKey: string,
): LlmSettings {
  return {
    provider,
    model: profile.model,
    baseURL: profile.baseURL,
    thinkingEnabled: profile.thinkingEnabled,
    connectionVerified: profile.connectionVerified,
    apiKey,
  };
}

function settingsToProfile(settings: LlmSettings, visionModel?: string): ProviderProfile {
  return {
    model: settings.model,
    visionModel,
    baseURL: settings.baseURL,
    thinkingEnabled: settings.thinkingEnabled,
    connectionVerified: settings.connectionVerified,
  };
}

/** Settings metadata without reading the OS keychain (safe at app startup). */
export type LlmSettingsMeta = Omit<LlmSettings, "apiKey"> & {
  hasStoredKey: boolean;
  visionModel: string;
  /** True when API keys are mirrored in plaintext on disk (keychain unavailable). */
  plaintextKeysOnDisk: boolean;
};

function profileFor(payload: LlmStoreV3, provider: ProviderId): ProviderProfile {
  return payload.profiles[provider] ?? defaultProviderProfile(provider);
}

export async function loadLlmStore(): Promise<LlmStoreV3> {
  return readPayload();
}

/** Active provider metadata without touching the OS keychain. */
export async function loadSettingsMeta(): Promise<LlmSettingsMeta> {
  const payload = await readPayload();
  const provider = payload.activeProvider;
  const profile = profileFor(payload, provider);
  const visionModel =
    profile.visionModel?.trim() ||
    (provider !== "custom"
      ? defaultVisionModel(provider as Exclude<ProviderId, "custom">)
      : "");
  const mirrors = Object.values(payload.keys ?? {}).some(
    (v) => typeof v === "string" && v.trim().length > 0,
  );
  const knownKey = hasStoredKeyFromPayload(payload, provider, profile);
  const hasStoredKey =
    knownKey === "unknown" ? (await loadApiKey(provider)).trim().length > 0 : knownKey;
  return {
    provider,
    model: profile.model,
    baseURL: profile.baseURL,
    thinkingEnabled: profile.thinkingEnabled,
    connectionVerified: profile.connectionVerified,
    visionModel,
    hasStoredKey,
    plaintextKeysOnDisk: mirrors,
  };
}

/** Vision indexing model (separate from agent model when configured). */
/**
 * Whether the configured scan model can see (22.0). False for a model known to
 * be text-only — the default provider, DeepSeek, has no vision model, so its
 * scan slot falls back to the chat model, and every figure or scan call was
 * a render, a spent allowance and a request bound to fail. An unknown model
 * (a custom endpoint) is given the benefit of the doubt.
 */
export async function visionModelAvailable(): Promise<boolean> {
  // Pure model-metadata check: never touches the OS keychain (27.0).
  try {
    const payload = await readPayload();
    return canSeeWith(resolveVisionModel(payload, payload.activeProvider));
  } catch {
    return true;
  }
}

export async function loadVisionSettings(): Promise<LlmSettings> {
  const payload = await readPayload();
  const provider = payload.activeProvider;
  const profile = profileFor(payload, provider);
  const apiKey = await loadApiKey(provider);
  return profileToSettings(
    provider,
    { ...profile, model: resolveVisionModel(payload, provider) },
    apiKey,
  );
}

export async function loadProviderSettings(provider: ProviderId): Promise<LlmSettings> {
  const payload = await readPayload();
  return profileToSettings(provider, profileFor(payload, provider), await loadApiKey(provider));
}

export async function loadApiKeyForProvider(provider: ProviderId): Promise<string> {
  return loadApiKey(provider);
}

/** Active provider + profile — used by the agent and connection status. */
export async function loadSettings(): Promise<LlmSettings> {
  const payload = await readPayload();
  return loadProviderSettings(payload.activeProvider);
}

export async function saveProviderProfile(
  provider: ProviderId,
  patch: Partial<ProviderProfile>,
  apiKey?: string,
): Promise<LlmSettings> {
  const payload = await readPayload();
  const nextProfile = normalizeProfile(provider, { ...profileFor(payload, provider), ...patch });
  payload.profiles[provider] = nextProfile;

  // The placeholder stands for the key already stored: keeping it is not a change (39.0).
  let resolvedKey = apiKey !== undefined && apiKey.trim() && !isRealKey(apiKey) ? undefined : apiKey;
  if (resolvedKey !== undefined && resolvedKey.trim()) {
    const keychainOk = await persistApiKey(provider, resolvedKey, nextProfile.baseURL);
    await writePayload(payload, { provider, apiKey: resolvedKey, keychainOk });
    // Stored: from here the webview holds the placeholder, not what was typed.
    if (keychainOk) {
      keychainBlockedThisSession = false;
      resolvedKey = await loadApiKey(provider);
    }
  } else if (resolvedKey === undefined) {
    // The reader kept the key they already had. If that key is a plaintext
    // mirror the keychain once refused, this is the second exit (20.0): the
    // write that follows is the next successful keychain write, and the mirror
    // comes off the disk with it.
    const mirror = payload.keys?.[provider];
    const moved =
      typeof mirror === "string" && mirror.trim()
        ? await moveMirrorToKeychain(provider, mirror.trim(), nextProfile.baseURL)
        : false;
    await writePayload(payload, undefined, moved ? [provider] : []);
    resolvedKey = await loadApiKey(provider);
  } else {
    forgetSessionKey(provider);
    try {
      await deleteApiKey(provider);
    } catch {
      /* keychain may be unavailable */
    }
    await writePayload(payload, { provider, apiKey: "" });
    resolvedKey = "";
  }

  return profileToSettings(provider, nextProfile, resolvedKey ?? "");
}

export async function setActiveProvider(provider: ProviderId): Promise<LlmSettings> {
  const payload = await readPayload();
  if (!payload.profiles[provider]) {
    payload.profiles[provider] = defaultProviderProfile(provider);
  }
  payload.activeProvider = provider;
  await writePayload(payload);
  return loadProviderSettings(provider);
}

/** Saves the profile of `settings.provider`; the active provider is unchanged. */
export async function saveSettings(settings: LlmSettings, visionModel?: string): Promise<LlmSettings> {
  const storedKey = await loadApiKey(settings.provider);
  const draftKey = settings.apiKey.trim();

  let keyArg: string | undefined;
  if (!draftKey) {
    keyArg = storedKey ? "" : undefined;
  } else if (draftKey !== storedKey) {
    keyArg = draftKey;
  } else {
    keyArg = undefined;
  }

  return saveProviderProfile(settings.provider, settingsToProfile(settings, visionModel), keyArg);
}
