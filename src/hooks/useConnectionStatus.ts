import { useCallback, useEffect, useState } from "react";
import { hasSessionKeys, keyState, keyStateKnown, refreshKeyStates } from "../model/keys";
import { loadModelConfig, reloadModelConfig } from "../model/store";
import { useModelConfig } from "../model/use-model-config";

/**
 * Whether the assistant can be asked, kept live from the model config and the
 * key states (`useModelConfig`). Capabilities load the AI SDK, so whether the
 * assistant's model takes tools is learnt lazily, after first paint.
 */
export function useConnectionStatus() {
  const { config, loaded, keyRevision } = useModelConfig();
  const [toolsSupported, setToolsSupported] = useState(true);

  const assistant = config.roles.assistant;
  const connection = assistant ? config.connections.find((c) => c.id === assistant.connection) : undefined;
  // `keyRevision` moves whenever a key state does; read here so a change re-renders.
  void keyRevision;
  const key = connection ? keyState(connection) : "missing";
  const hasApiKey = !!assistant && !!connection && key !== "missing";

  useEffect(() => {
    let live = true;
    if (!assistant || !connection) {
      setToolsSupported(true);
      return;
    }
    void import("../model/roles")
      .then(({ ensureRole }) => ensureRole("assistant"))
      .then((role) => {
        if (live) setToolsSupported(role?.capabilities.tools !== false);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [assistant, connection]);

  const refresh = useCallback(() => {
    void reloadModelConfig().then((c) => refreshKeyStates(c.connections));
  }, []);

  useEffect(() => {
    void loadModelConfig();
  }, []);

  return {
    /** The model config has been read, and the OS store asked about the assistant's key. */
    settingsReady: loaded && (!connection || keyStateKnown(connection)),
    /** An assistant model is set, with a key where its connection needs one. */
    hasApiKey,
    /** The assistant's model takes tools (true until a source says otherwise). */
    agentToolsSupported: toolsSupported,
    canUseAgent: hasApiKey && toolsSupported,
    /** How the assistant's key reaches requests. */
    keyState: key,
    /** Some key lives in memory only this session (the OS store refused it). */
    sessionOnlyKeys: hasSessionKeys(),
    /** "model · connection" for the assistant, or null. */
    assistantLabel: assistant && connection ? `${assistant.model} · ${connection.label}` : null,
    refresh,
  };
}
