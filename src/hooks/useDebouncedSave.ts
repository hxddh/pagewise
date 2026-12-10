import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { saveSettings } from "../lib/settings";
import { settingsPersistSnapshot } from "../lib/redact-settings";
import type { LlmSettings } from "../lib/types";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

interface UseDebouncedSaveOptions {
  settings: LlmSettings;
  visionModel?: string;
  apiKeyDraft: string;
  apiKeyTouched: boolean;
  loaded: boolean;
  dirty: boolean;
  onPersisted?: (saved: LlmSettings) => void;
  onStatus?: (status: SaveStatus) => void;
  onUnchanged?: () => void;
}

export function useDebouncedSave({
  settings,
  visionModel = "",
  apiKeyDraft,
  apiKeyTouched,
  loaded,
  dirty,
  onPersisted,
  onStatus,
  onUnchanged,
}: UseDebouncedSaveOptions) {
  const settingsRef = useRef(settings);
  const visionModelRef = useRef(visionModel);
  const draftRef = useRef(apiKeyDraft);
  const touchedRef = useRef(apiKeyTouched);
  const loadedRef = useRef(loaded);
  const dirtyRef = useRef(dirty);
  const lastSavedRef = useRef<string>("");
  const suppressUnmountPersistRef = useRef(false);
  const onPersistedRef = useRef(onPersisted);
  const onStatusRef = useRef(onStatus);
  const onUnchangedRef = useRef(onUnchanged);

  // The latest values, for the debounced save and the save on unmount. Copied
  // after each commit rather than while rendering (42.x): a render-time ref
  // write is a side effect the compiler refuses. Declared before the effects
  // below, so they — and any unmount cleanup — see this commit's values.
  useLayoutEffect(() => {
    settingsRef.current = settings;
    visionModelRef.current = visionModel;
    draftRef.current = apiKeyDraft;
    touchedRef.current = apiKeyTouched;
    loadedRef.current = loaded;
    dirtyRef.current = dirty;
    onPersistedRef.current = onPersisted;
    onStatusRef.current = onStatus;
    onUnchangedRef.current = onUnchanged;
  });

  const discardPending = useCallback(() => {
    dirtyRef.current = false;
    suppressUnmountPersistRef.current = true;
  }, []);

  const buildToSave = useCallback((): LlmSettings => {
    const s = settingsRef.current;
    return {
      ...s,
      apiKey: touchedRef.current ? draftRef.current : s.apiKey,
    };
  }, []);

  const persist = useCallback(async (): Promise<LlmSettings | null> => {
    if (!loadedRef.current) return null;

    const toSave = buildToSave();
    const snap = settingsPersistSnapshot(toSave, visionModelRef.current);
    if (snap === lastSavedRef.current) {
      onUnchangedRef.current?.();
      return toSave;
    }

    onStatusRef.current?.("saving");
    try {
      const persisted = (await saveSettings(toSave, visionModelRef.current)) ?? toSave;
      lastSavedRef.current = settingsPersistSnapshot(persisted, visionModelRef.current);
      onStatusRef.current?.("saved");
      onPersistedRef.current?.(persisted);
      return persisted;
    } catch {
      onStatusRef.current?.("error");
      return null;
    }
  }, [buildToSave]);

  useEffect(() => {
    // A key being typed is saved when the field loses focus (or on Test / provider
    // switch / unmount), never on a pause: the save clears the field, and a
    // half-typed key would replace the stored one.
    if (!loaded || !dirty || apiKeyTouched) return;
    const id = window.setTimeout(() => {
      void persist();
    }, 400);
    return () => window.clearTimeout(id);
  }, [settings, visionModel, apiKeyDraft, apiKeyTouched, loaded, dirty, persist]);

  useEffect(() => {
    if (!loaded) return;
    lastSavedRef.current = settingsPersistSnapshot(buildToSave(), visionModelRef.current);
  }, [loaded, buildToSave]);

  useEffect(() => {
    return () => {
      if (loadedRef.current && dirtyRef.current && !suppressUnmountPersistRef.current) {
        void persist();
      }
    };
  }, [persist]);

  return {
    persistNow: persist,
    markSaved: (saved: LlmSettings) => {
      lastSavedRef.current = settingsPersistSnapshot(saved, visionModelRef.current);
    },
    discardPending,
  };
}
