import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  loadPreferences,
  patchPreferences,
  type AppPreferences,
  type LocaleMode,
} from "../lib/preferences";
import en from "./locales/en.json";

export type Locale = "en" | "zh-CN";

const loadedCatalogs: Partial<Record<Locale, typeof en>> = { en };
const pendingCatalogs: Partial<Record<Locale, Promise<typeof en>>> = {};

export function loadLocaleCatalog(locale: Locale): Promise<typeof en> {
  const existing = loadedCatalogs[locale];
  if (existing) return Promise.resolve(existing);
  const inflight = pendingCatalogs[locale];
  if (inflight) return inflight;
  const loader =
    locale === "zh-CN"
      ? import("./locales/zh-CN.json").then((m) => m.default)
      : Promise.resolve(en);
  const promise = loader.then((cat) => {
    loadedCatalogs[locale] = cat;
    delete pendingCatalogs[locale];
    return cat;
  });
  pendingCatalogs[locale] = promise;
  return promise;
}

export function resolveLocale(mode: LocaleMode): Locale {
  if (mode === "system") {
    const lang = navigator.language.toLowerCase();
    if (lang.startsWith("zh")) return "zh-CN";
    return "en";
  }
  return mode;
}

function getPath(obj: Record<string, unknown>, path: string): string {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || !(part in cur)) return path;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === "string" ? cur : path;
}

function interpolate(str: string, vars?: Record<string, string | number>): string {
  if (!vars) return str;
  return str.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : `{{${key}}}`,
  );
}

interface I18nContextValue {
  locale: Locale;
  localeMode: LocaleMode;
  setLocaleMode: (mode: LocaleMode) => Promise<void>;
  t: (key: string, vars?: Record<string, string | number>) => string;
  refreshFromPreferences: () => Promise<void>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<AppPreferences | null>(null);

  const localeMode = prefs?.locale ?? "system";
  const locale = resolveLocale(localeMode);
  const [messages, setMessages] = useState<typeof en>(() => loadedCatalogs[locale] ?? en);

  useEffect(() => {
    const ready = loadedCatalogs[locale];
    if (ready) {
      setMessages(ready);
      return;
    }
    let cancelled = false;
    void loadLocaleCatalog(locale).then((cat) => {
      if (!cancelled) setMessages(cat);
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  const refreshFromPreferences = useCallback(async () => {
    const next = await loadPreferences();
    await loadLocaleCatalog(resolveLocale(next.locale));
    setPrefs(next);
  }, []);

  useEffect(() => {
    // Unreachable store: the language stays the system's (an unreadable file reads as the defaults).
    refreshFromPreferences().catch(() => {});
  }, [refreshFromPreferences]);

  useEffect(() => {
    document.documentElement.lang = locale === "zh-CN" ? "zh-CN" : "en";
  }, [locale]);

  const setLocaleMode = useCallback(
    async (mode: LocaleMode) => {
      // Patch inside the prefs lock (read-modify-write) so a concurrent locked
      // writer's field can't be reverted by a stale snapshot.
      const [next] = await Promise.all([
        patchPreferences({ locale: mode }),
        loadLocaleCatalog(resolveLocale(mode)),
      ]);
      setPrefs(next);
    },
    [],
  );

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const raw = getPath(messages as Record<string, unknown>, key);
      if (vars?.count !== undefined) {
        const pluralKey = vars.count === 1 ? key : `${key}_plural`;
        const pluralRaw = getPath(messages as Record<string, unknown>, pluralKey);
        if (pluralRaw !== pluralKey) {
          return interpolate(pluralRaw, vars);
        }
      }
      return interpolate(raw, vars);
    },
    [messages],
  );

  const value = useMemo(
    () => ({ locale, localeMode, setLocaleMode, t, refreshFromPreferences }),
    [locale, localeMode, setLocaleMode, t, refreshFromPreferences],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used within I18nProvider");
  return ctx;
}
