/**
 * The AI SDK's model catalogs (`openaiModelCapabilities`,
 * `deepSeekModelCapabilities`), loaded on first need instead of at boot.
 *
 * They come with `@ai-sdk/openai` and `@ai-sdk/deepseek`, and with them zod:
 * about 450 KiB that the first screen never uses. `ensureCapabilities` awaits
 * `loadCatalogs()`, so every model call (all of which go through
 * `ensureRole`) sees the full catalog. Synchronous readers — a settings row
 * rendering — read what is loaded, and `subscribeCatalogs` tells them to
 * render again once it is.
 */
type CatalogEntry = { endpoints?: Record<string, unknown> } | undefined;
type Catalog = (model: string) => CatalogEntry;

let catalogs: { openai: Catalog; deepseek: Catalog } | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Load both catalogs once. Never throws: a failed load leaves the defaults and is tried again next time. */
export function loadCatalogs(): Promise<void> {
  if (catalogs) return Promise.resolve();
  loading ??= Promise.all([import("@ai-sdk/openai"), import("@ai-sdk/deepseek")])
    .then(([openai, deepseek]) => {
      catalogs = {
        openai: (m) => openai.openaiModelCapabilities(m) as CatalogEntry,
        deepseek: (m) => deepseek.deepSeekModelCapabilities(m) as CatalogEntry,
      };
      for (const fn of listeners) fn();
    })
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Whether the catalogs are loaded. */
export function catalogsLoaded(): boolean {
  return catalogs !== null;
}

/** The OpenAI catalog's entry for `model`, or undefined (unknown, or not loaded yet). */
export function openaiCatalogEntry(model: string): CatalogEntry {
  return catalogs?.openai(model);
}

/** The DeepSeek catalog's entry for `model`, or undefined (unknown, or not loaded yet). */
export function deepSeekCatalogEntry(model: string): CatalogEntry {
  return catalogs?.deepseek(model);
}

/** Called once the catalogs have loaded. Returns the unsubscribe. */
export function subscribeCatalogs(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
