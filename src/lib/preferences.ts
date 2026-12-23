import { createAtomicStore, deleteStoreFiles, StoreUnreadableError } from "./atomic-store";
import type { PreviewQuality } from "./types";
import { createStoreRuntime } from "./json-store";
import { DEFAULT_AGENT_SCAN_PAGES } from "./scan-defaults";

/**
 * The window's appearance, as every native app offers it (45.0): light, dark,
 * or the system's. Until 45.0 there were five, and two of them ("paper",
 * "night") were really about the page; those are `PageTone` now.
 */
export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
/**
 * The page's own tone, whatever the window's appearance (45.0): white as
 * printed, warm like paper, or dim (inverted) for reading in the dark. It
 * changes the document and its thumbnails only, never the interface.
 */
export type PageTone = "white" | "warm" | "dim";
export type LocaleMode = "en" | "zh-CN" | "system";
/** 18.0: the AI provider tab is gone — one settings surface, three groups. */
export type SettingsTab = "general" | "shortcuts" | "about";
export type { PreviewQuality };

export interface AppPreferences {
  theme: ThemeMode;
  pageTone: PageTone;
  locale: LocaleMode;
  lastSettingsTab: SettingsTab;
  /**
   * Always "crisp" (v47 review): the control went long ago, and a reader who had
   * picked "performance" could never get the sharp preview back.
   */
  previewQuality: PreviewQuality;
  /**
   * Pages one automatic sweep may send to the model per document (0 = none).
   * Each one is a billed vision call, so the default stays conservative. It
   * bounds the sweep's CALLS; the pages it READS cost CPU instead and are
   * bounded by `DEFAULT_AUTO_INDEX_PAGES` whatever this says. Full coverage is
   * available on demand from the preview.
   */
  autoIndexPages: number;
  /**
   * Pages the assistant may scan while answering one question (0 = never).
   * Separate from `autoIndexPages`: that budget covers the background sweep,
   * which is the app scanning unprompted, while this one covers scanning the
   * assistant triggers by reading a page you asked about. Both are billed, so
   * both are capped — a single control would conflate "per document" with
   * "per question" and mean neither.
   */
  agentScanPages: number;
  /**
   * Read scanned pages on this computer (14.0). Free and private, and what
   * makes a scan's citations checkable; off only for a reader who would rather
   * spend the CPU on something else.
   */
  localOcr: boolean;
  /** The answer column's text scale (three steps). See `READING_SCALE_CHOICES`. */
  readingScale: number;
}


/**
 * Selectable automatic-index budgets, smallest first (19.0: three, not four).
 *
 * The row is Off / Auto / All: don't read scans, read them in the background,
 * or read the whole document now (which is the old scan-all command, with its
 * confirmation). Two of the old four steps — 50 and 200 — both meant "a lot",
 * and the reader could not tell them apart; the one that remains means the
 * whole document and is wired to the action that says so.
 */
export const AUTO_INDEX_PAGE_CHOICES = [0, 20, 200] as const;

/** Selectable per-question assistant scan allowances, smallest first. */
export const AGENT_SCAN_PAGE_CHOICES = [0, 10, 50] as const;

/** The answer column's text scale: small, default, large. */
export const READING_SCALE_CHOICES = [0.95, 1, 1.1] as const;

export const PREFERENCES_FILE = "preferences.json";
const STORE_PATH = PREFERENCES_FILE;
const KEY = "app";

export const DEFAULT_PREFERENCES: AppPreferences = {
  // 49.0: the system's own appearance; it was dark. A stored choice stands.
  theme: "system",
  pageTone: "white",
  locale: "system",
  lastSettingsTab: "general",
  previewQuality: "crisp",
  // 18.0 lowered both scan budgets: the background sweep was 50 pages of billed
  // vision calls on every document opened, and a question could spend 20 more.
  // Full coverage is still one command away, and the reader now sees the count.
  autoIndexPages: 20,
  agentScanPages: DEFAULT_AGENT_SCAN_PAGES,
  localOcr: true,
  readingScale: 1,
};

const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));

const THEME_MODES: ThemeMode[] = ["light", "dark", "system"];
export const PAGE_TONES: readonly PageTone[] = ["white", "warm", "dim"];
const LOCALE_MODES: LocaleMode[] = ["en", "zh-CN", "system"];
const SETTINGS_TABS: SettingsTab[] = ["general", "shortcuts", "about"];

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Clamp a stored sweep budget to one of the allowed choices.
 *
 * A corrupt or absurd value here would otherwise translate directly into
 * billed vision calls. Snapped to the nearest choice at or below the stored
 * value rather than clamped to the largest: 19.0 removed the 50-page step, and
 * a reader who had it should land on the step below (Auto), not silently on
 * the whole-document budget.
 */
function scanBudget(
  value: unknown,
  fallback: number,
  choices: readonly number[],
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const floored = Math.floor(value);
  let best = choices[0]!;
  for (const choice of choices) {
    if (choice <= floored) best = choice;
  }
  return best;
}

/** Coerce arbitrary stored data into a valid AppPreferences, ignoring corrupt fields. */
export function sanitizePreferences(raw: unknown): AppPreferences {
  const saved = (raw && typeof raw === "object" ? raw : {}) as Partial<AppPreferences>;
  // 44.x stored the page tone in the theme: paper was a light window with a
  // warm page, night a dark window with a dim one.
  const legacy = saved.theme as string | undefined;
  const theme = legacy === "paper" ? "light" : legacy === "night" ? "dark" : saved.theme;
  const tone = saved.pageTone ?? (legacy === "paper" ? "warm" : legacy === "night" ? "dim" : undefined);
  return {
    theme: pick(theme, THEME_MODES, DEFAULT_PREFERENCES.theme),
    pageTone: pick(tone, PAGE_TONES, DEFAULT_PREFERENCES.pageTone),
    locale: pick(saved.locale, LOCALE_MODES, DEFAULT_PREFERENCES.locale),
    lastSettingsTab: pick(saved.lastSettingsTab, SETTINGS_TABS, DEFAULT_PREFERENCES.lastSettingsTab),
    // No control has set this for many versions: whatever is stored, the preview is crisp.
    previewQuality: DEFAULT_PREFERENCES.previewQuality,
    autoIndexPages: scanBudget(
      saved.autoIndexPages,
      DEFAULT_PREFERENCES.autoIndexPages,
      AUTO_INDEX_PAGE_CHOICES,
    ),
    agentScanPages: scanBudget(
      saved.agentScanPages,
      DEFAULT_PREFERENCES.agentScanPages,
      AGENT_SCAN_PAGE_CHOICES,
    ),
    localOcr: bool(saved.localOcr, DEFAULT_PREFERENCES.localOcr),
    readingScale: pick(saved.readingScale, READING_SCALE_CHOICES, DEFAULT_PREFERENCES.readingScale),
  };
}

/**
 * The stored preferences. A `preferences.json` that cannot be read reads as
 * the defaults, as `models.json` does: it holds only choices the reader can
 * make again, and refusing every change for the rest of time (the 47.0
 * behaviour) left a hand-deleted file as the only way out. The atomic store
 * reports the unreadable file once, and the app says it will be replaced.
 */
export async function loadPreferences(): Promise<AppPreferences> {
  try {
    const s = await runtime.store();
    const saved = await s.get<unknown>(KEY);
    return sanitizePreferences(saved);
  } catch (err) {
    if (err instanceof StoreUnreadableError) return sanitizePreferences(undefined);
    throw err;
  }
}

async function writePreferences(prefs: AppPreferences): Promise<void> {
  const s = await runtime.store();
  try {
    await s.set(KEY, prefs);
    await s.save();
  } catch (err) {
    if (!(err instanceof StoreUnreadableError)) throw err;
    // The unreadable file is replaced by the reader's next change, the way
    // `models.json` is (model/store.ts).
    await deleteStoreFiles([STORE_PATH]);
    runtime.resetStore();
    const fresh = await runtime.store();
    await fresh.set(KEY, prefs);
    await fresh.save();
  }
}

export async function patchPreferences(
  patch: Partial<AppPreferences>,
): Promise<AppPreferences> {
  const saved = await runtime.withStoreLock(async () => {
    const current = await loadPreferences();
    const next = sanitizePreferences({ ...current, ...patch });
    await writePreferences(next);
    return next;
  });

  return saved;
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "system") {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return mode;
}

/**
 * What the last run drew in, for the frame before the preferences are read
 * (49.0): the default follows the system, and a window that opened dark and
 * turned light a moment later is a flash the reader sees every time.
 */
const LAST_THEME_KEY = "pagewise.last-theme";

export function lastResolvedTheme(): ResolvedTheme {
  try {
    const last = localStorage.getItem(LAST_THEME_KEY);
    if (last === "light" || last === "dark") return last;
  } catch {
    // No storage: the system's own appearance is the best guess.
  }
  return resolveTheme("system");
}

export function applyTheme(resolved: ResolvedTheme): void {
  document.documentElement.setAttribute("data-theme", resolved);
  try {
    localStorage.setItem(LAST_THEME_KEY, resolved);
  } catch {
    // Only the next launch's first frame depends on it.
  }
}

/** The page tone, as `data-page` on the root; the preview's styles key on it. */
export function applyPageTone(tone: PageTone): void {
  document.documentElement.setAttribute("data-page", tone);
}

/**
 * The answer column's text scale, as one CSS variable.
 *
 * Scaling only the reading sizes (not the whole panel) is deliberate: the
 * chrome around an answer is already at its floor, and a reader asking for
 * larger text means the prose, not the buttons.
 */
export function applyReadingScale(scale: number): void {
  document.documentElement.style.setProperty("--reading-scale", String(scale));
}
