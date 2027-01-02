import { useEffect, useEffectEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { invokeCmd } from "../lib/invoke-cmd";

export const OPEN_PATH_EVENT = "pagewise://open-path";
export const OPEN_PENDING_EVENT = "pagewise://open-pending";
export const OPEN_REFUSED_EVENT = "pagewise://open-refused";

/** The document to go back to after the app reloads itself: of this window, and read once. */
const REOPEN_KEY = "pagewise.reopen";
export const reopenAfterReload = (path: string) => window.sessionStorage.setItem(REOPEN_KEY, path);
function takeReopen(): string | null {
  const path = window.sessionStorage.getItem(REOPEN_KEY);
  window.sessionStorage.removeItem(REOPEN_KEY);
  return path;
}

export function useOpenPathEvent(
  onPath: (path: string) => void,
  onRefused?: (reason: string) => void,
): void {
  // The latest callbacks, without re-subscribing when their identity changes (v35:
  // useEffectEvent, in place of refs written during render).
  const onOpenPath = useEffectEvent((path: string) => onPath(path));
  const onOpenRefused = useEffectEvent((reason: string) => onRefused?.(reason));

  useEffect(() => {
    let disposed = false;
    const unlisten: Array<() => void> = [];
    const deliver = (raw: unknown) => {
      const path = typeof raw === "string" ? raw.trim() : "";
      if (path && !disposed) onOpenPath(path);
    };
    const deliverError = (raw: unknown) => {
      const err = typeof raw === "string" ? raw.trim() : "";
      if (err && !disposed) onOpenRefused(err);
    };
    const takePending = () => {
      void invokeCmd<string | null>("take_pending_open").then((path) => deliver(path ?? takeReopen()), () => {});
      void invokeCmd<string | null>("take_pending_open_error").then(deliverError, () => {});
    };

    const subscriptions = [
      listen<string>(OPEN_PATH_EVENT, (event) => deliver(event.payload)),
      listen<string>(OPEN_REFUSED_EVENT, (event) => {
        void invokeCmd<string | null>("take_pending_open_error").catch(() => {});
        deliverError(event.payload);
      }),
      listen(OPEN_PENDING_EVENT, () => takePending()),
    ];
    for (const sub of subscriptions) {
      sub.then(
        (fn) => {
          if (disposed) fn();
          else unlisten.push(fn);
        },
        () => {},
      );
    }
    void Promise.allSettled(subscriptions).then(() => {
      if (!disposed) takePending();
    });

    return () => {
      disposed = true;
      for (const fn of unlisten) fn();
    };
  }, []);
}
