/**
 * The model config in React, kept live: re-renders on every change written
 * through `store.ts`, on every key-state change (`keys.ts`) and once the SDK's
 * model catalogs have loaded (`catalogs.ts`). Safe on the cold-boot path: none
 * of these modules loads the AI SDK; the catalogs are fetched after the config
 * is read, and only for a connection that uses one.
 */
import { useEffect, useSyncExternalStore } from "react";
import { loadCatalogs, subscribeCatalogs } from "./catalogs";
import { refreshKeyStates, subscribeKeys } from "./keys";
import { getModelConfig, loadModelConfig, modelConfigLoaded, subscribeModelConfig } from "./store";
import type { ModelConfig } from "./types";

let keyRevision = 0;
const keyListeners = new Set<() => void>();
function bump(): void {
  keyRevision += 1;
  for (const fn of keyListeners) fn();
}
subscribeKeys(bump);
// What a model can do is read again once the catalogs arrive.
subscribeCatalogs(bump);

function subscribeConfig(fn: () => void): () => void {
  return subscribeModelConfig(() => fn());
}

function subscribeKeyRevision(fn: () => void): () => void {
  keyListeners.add(fn);
  return () => keyListeners.delete(fn);
}

/**
 * `{ config, loaded, keyRevision }`: the current config, whether the file has
 * been read, and a counter that moves whenever a key state changes (read
 * `keyState(connection)` with it). Reads the file and asks the OS store about
 * every connection's key on first use.
 */
export function useModelConfig(): { config: ModelConfig; loaded: boolean; keyRevision: number } {
  const config = useSyncExternalStore(subscribeConfig, getModelConfig, getModelConfig);
  // Its own snapshot: a first read that finds no file publishes the same
  // EMPTY_CONFIG object the store started with, which `config` cannot see.
  const loaded = useSyncExternalStore(subscribeConfig, modelConfigLoaded, modelConfigLoaded);
  const revision = useSyncExternalStore(subscribeKeyRevision, () => keyRevision, () => keyRevision);
  useEffect(() => {
    void loadModelConfig().then((c) => {
      if (c.connections.some((x) => x.kind === "openai" || x.kind === "deepseek")) void loadCatalogs();
      return refreshKeyStates(c.connections);
    });
  }, []);
  return { config, loaded: loaded || config.connections.length > 0, keyRevision: revision };
}
