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
  applyPageTone,
  applyTheme,
  lastResolvedTheme,
  loadPreferences,
  patchPreferences,
  resolveTheme,
  type AppPreferences,
  type PageTone,
  type ResolvedTheme,
  type ThemeMode,
} from "../lib/preferences";
import { applyWindowMaterial } from "../lib/window-material";

interface ThemeContextValue {
  theme: ThemeMode;
  resolved: ResolvedTheme;
  setTheme: (theme: ThemeMode) => Promise<void>;
  pageTone: PageTone;
  setPageTone: (tone: PageTone) => Promise<void>;
  reloadPreferences: () => Promise<AppPreferences>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<AppPreferences | null>(null);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => lastResolvedTheme());

  useEffect(() => {
    // A read that fails (an unreadable file reads as the defaults) leaves the
    // window as main.tsx styled it; nothing else to do here.
    loadPreferences().then(setPreferences, () => {});
  }, []);

  useEffect(() => {
    if (!preferences) return;
    applyPageTone(preferences.pageTone);
    // Keep `resolved` in React state (not just the DOM) so an OS theme change in
    // "system" mode re-renders consumers of useTheme().resolved, not only the
    // <html> attribute.
    const apply = () => {
      const next = resolveTheme(preferences.theme);
      setResolved(next);
      applyTheme(next);
      // The window's own colour and material follow the theme (18.0). Best
      // effort by design: without support nothing happens.
      void applyWindowMaterial(next);
    };
    apply();

    if (preferences.theme !== "system") return;

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [preferences]);

  // The choice shows at once; a save that fails rejects, and the caller says
  // so (the settings' save-failed toast) rather than leaving an unhandled rejection.
  const setTheme = useCallback(async (theme: ThemeMode) => {
    applyTheme(resolveTheme(theme));
    setPreferences((prev) => (prev ? { ...prev, theme } : prev));
    setPreferences(await patchPreferences({ theme }));
  }, []);

  const setPageTone = useCallback(async (pageTone: PageTone) => {
    applyPageTone(pageTone);
    setPreferences((prev) => (prev ? { ...prev, pageTone } : prev));
    setPreferences(await patchPreferences({ pageTone }));
  }, []);

  const reloadPreferences = useCallback(async () => {
    const prefs = await loadPreferences();
    setPreferences(prefs);
    return prefs;
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: preferences?.theme ?? "system",
      resolved,
      setTheme,
      pageTone: preferences?.pageTone ?? "white",
      setPageTone,
      reloadPreferences,
    }),
    [preferences?.theme, preferences?.pageTone, resolved, setTheme, setPageTone, reloadPreferences],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}

/**
 * The theme where there is one: a surface drawn both in the app and alone (the
 * workspace header's zoom menu, which has the page tone since 47.0) leaves out
 * what needs it rather than failing without a provider.
 */
export function useThemeIfProvided(): ThemeContextValue | null {
  return useContext(ThemeContext);
}
