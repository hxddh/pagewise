import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes } from "react";
import { focusReader } from "../lib/preview-actions";
import { dropPane, slidePane } from "../lib/pane-slide";

/** A pane beside the page that slides open and shut (58.0). What is in it is mounted until it is out of sight. */
export function SlidePane({ open, children, ...rest }: { open: boolean } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const was = useRef(open);
  useLayoutEffect(() => {
    const pane = ref.current;
    if (!pane || was.current === open) return;
    was.current = open;
    // The keyboard does not stay in a pane that is going.
    if (!open && pane.contains(document.activeElement)) focusReader();
    slidePane(pane, () => setMounted(open));
  }, [open]);
  useEffect(() => {
    const pane = ref.current;
    return () => {
      if (pane) dropPane(pane);
    };
  }, []);
  return (
    <div {...rest} ref={ref} data-closed={open ? undefined : ""} aria-hidden={!open} inert={!open}>
      {mounted && children}
    </div>
  );
}
