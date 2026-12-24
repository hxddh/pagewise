import { useLayoutEffect, useRef, useState } from "react";

type Temml = (typeof import("temml"))["default"];
let loaded: Temml | null = null;
let loading: Promise<Temml> | null = null;

/** Only an answer with a formula in it pays for the library and its styles (50.0): a stylesheet of the chat's held up a document's first page. */
const load = () => (loading ??= Promise.all([import("temml"), import("../styles/formula.css")]).then(([m]) => (loaded = m.default)));

/**
 * One formula, set by the webview itself: LaTeX to MathML, no font shipped.
 * Until the library is here, and for LaTeX it cannot read, the source stands.
 */
export function Formula({ tex, display }: { tex: string; display: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const [lib, setLib] = useState<Temml | null>(loaded);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    if (!lib) {
      let live = true;
      load().then(
        (l) => live && setLib(() => l),
        () => live && setFailed(true),
      );
      return () => {
        live = false;
      };
    }
    const node = box.current;
    if (!node) return undefined;
    try {
      // `trust` off: \href, \includegraphics and \class are refused — the source is a model's.
      lib.render(tex, node, { displayMode: display, throwOnError: true, trust: false, maxExpand: 200, maxSize: [20, 20] });
      setFailed(false);
    } catch {
      node.replaceChildren();
      setFailed(true);
    }
    return undefined;
  }, [lib, tex, display]);

  return (
    <span className="md-math" data-display={display || undefined} data-tex={tex}>
      {(!lib || failed) && <code>{tex}</code>}
      <span ref={box} />
    </span>
  );
}
