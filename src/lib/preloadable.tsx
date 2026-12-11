import { lazy, useState, type ComponentType } from "react";

/**
 * A lazily loaded component that does not suspend once its chunk is in (45.0).
 *
 * `React.lazy` suspends on its first render even when the chunk was warmed
 * earlier, and React then keeps the Suspense fallback up for at least 300 ms
 * before revealing the content. For the document view that throttle was more
 * than half of the time to the first page (490 → 210 ms in the perf probe with
 * it removed; docs/reviews/2026-12-11-pagewise-v45-next-major-review.md §1, S1).
 *
 * Here the loaded component is kept once `preload()` (or the first render)
 * has fetched it, and a mount that starts after that renders it directly. The
 * choice is made once per mount: switching a mounted instance from the lazy
 * wrapper to the direct component would remount it and lose its state.
 */
export interface Preloadable<P extends object> {
  (props: P): React.ReactElement;
  /** Fetch the chunk now; resolves when a mount would no longer suspend. */
  preload(): Promise<void>;
}

export function preloadable<P extends object>(
  load: () => Promise<ComponentType<P>>,
): Preloadable<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const fetchOnce = () =>
    (pending ??= load().then(
      (component) => (loaded = component),
      (error: unknown) => {
        // A failed chunk fetch may succeed later (a transient network or disk hiccup).
        pending = null;
        throw error;
      },
    ));
  const Lazy = lazy(() => fetchOnce().then((component) => ({ default: component })));

  function Component(props: P) {
    const [Direct] = useState(() => loaded);
    return Direct ? <Direct {...props} /> : <Lazy {...props} />;
  }
  return Object.assign(Component, {
    preload: () => fetchOnce().then(() => undefined),
  });
}
