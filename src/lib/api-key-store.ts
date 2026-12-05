import { invoke } from "@tauri-apps/api/core";
import type { ProviderId } from "./types";

/**
 * What the webview holds for a key that is stored (39.0). The key itself stays
 * in Rust: `model_request` adds it to a request for the provider's own host,
 * and the Rust side refuses to store this value. Same string as
 * `secrets::STORED_KEY_PLACEHOLDER`.
 */
export const STORED_KEY_PLACEHOLDER = "pagewise-stored-key";

/** A key typed or mirrored in the webview, as opposed to the stand-in for a stored one. */
export function isRealKey(key: string | undefined | null): key is string {
  const trimmed = key?.trim();
  return !!trimmed && trimmed !== STORED_KEY_PLACEHOLDER;
}

/** Whether a key is stored for `provider` — all the webview may learn of it. */
export async function hasApiKey(provider: ProviderId): Promise<boolean> {
  return invoke<boolean>("has_api_key", { provider });
}

/**
 * Move a key the webview already holds into the OS store: true when the store
 * now holds exactly it, false when the store holds a different key (which is
 * never written over). Throws when the store cannot be reached.
 */
export async function adoptApiKey(provider: ProviderId, key: string, baseUrl?: string): Promise<boolean> {
  return invoke<boolean>("adopt_api_key", { provider, key, baseUrl: baseUrl ?? null });
}

export async function setApiKey(provider: ProviderId, key: string, baseUrl?: string): Promise<void> {
  await invoke("set_api_key", { provider, key, baseUrl: baseUrl ?? null });
}

export async function deleteApiKey(provider: ProviderId): Promise<void> {
  await invoke("delete_api_key", { provider });
}
