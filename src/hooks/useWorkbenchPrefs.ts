import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  type AppPreferences,
} from "../lib/preferences";
import { configureOcr } from "../lib/ocr/ocr-service";
import { setAgentScanCap, setAutoIndexCap } from "../document/index-queue";

export function useWorkbenchPrefs() {
  const [prefs, setPrefs] = useState<AppPreferences>(DEFAULT_PREFERENCES);
  const [prefsRevision, setPrefsRevision] = useState(0);

  useEffect(() => {
    void loadPreferences()
      .then((p) => {
        setPrefs(p);
        // The sweep budget is read synchronously when pages are picked, so the
        // stored value has to be pushed into the queue rather than pulled.
        setAutoIndexCap(p.autoIndexPages);
        setAgentScanCap(p.agentScanPages);
        configureOcr({ enabled: p.localOcr });
      })
      // A store that rejects outright (corrupt JSON) must not become an
      // unhandled rejection — defaults are already in state.
      .catch(() => {});
  }, []);

  const refreshPrefs = useCallback(async () => {
    const p = await loadPreferences();
    setPrefs(p);
    setAutoIndexCap(p.autoIndexPages);
    setAgentScanCap(p.agentScanPages);
    configureOcr({ enabled: p.localOcr });
    setPrefsRevision((r) => r + 1);
    return p;
  }, []);

  return {
    prefs,
    prefsRevision,
    refreshPrefs,
  };
}
