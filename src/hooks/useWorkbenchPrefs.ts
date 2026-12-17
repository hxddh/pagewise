import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  type AppPreferences,
} from "../lib/preferences";
import { setRuntimePrefs } from "../session/runtime";

export function useWorkbenchPrefs() {
  const [prefs, setPrefs] = useState<AppPreferences>(DEFAULT_PREFERENCES);
  const [prefsRevision, setPrefsRevision] = useState(0);

  useEffect(() => {
    void loadPreferences()
      .then((p) => {
        setPrefs(p);
        // The sweep budget is read synchronously when pages are picked, so the
        // stored value has to be pushed into the queue rather than pulled — through
        // the runtime, which holds it until the document code has loaded (47.0).
        setRuntimePrefs(p);
      })
      // A store that rejects outright (corrupt JSON) must not become an
      // unhandled rejection — defaults are already in state.
      .catch(() => {});
  }, []);

  const refreshPrefs = useCallback(async () => {
    const p = await loadPreferences();
    setPrefs(p);
    setRuntimePrefs(p);
    setPrefsRevision((r) => r + 1);
    return p;
  }, []);

  return {
    prefs,
    prefsRevision,
    refreshPrefs,
  };
}
