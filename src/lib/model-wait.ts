/**
 * What a run is waiting for while nothing comes from the model (54.0): its first word, or the end of a
 * rate limit. Both read as "Thinking…", for a minute and more, whatever the model was doing.
 */
export type ModelWait = { kind: "reply"; since: number } | { kind: "rate"; until: number };

let current: ModelWait | null = null;
const listeners = new Set<() => void>();

export function noteModelWait(wait: ModelWait | null): void {
  if (wait === current) return;
  current = wait;
  for (const listener of listeners) listener();
}

export function modelWait(): ModelWait | null {
  return current;
}

export function subscribeModelWait(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** A wait for the first word is ordinary until it has lasted this long. */
const WORTH_SAYING_MS = 15_000;

/** The wait in words, as of `now`; null while there is nothing worth saying. */
export function modelWaitLine(
  wait: ModelWait | null,
  now: number,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string | null {
  if (!wait) return null;
  if (wait.kind === "rate") return t("llm.rateLimitedFor", { seconds: Math.max(1, Math.ceil((wait.until - now) / 1000)) });
  const waited = now - wait.since;
  return waited < WORTH_SAYING_MS ? null : t("agent.waitingForModel", { seconds: Math.floor(waited / 1000) });
}
