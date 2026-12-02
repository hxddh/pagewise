import { useRef } from "react";
import { AnchoredMenu } from "../../components/AnchoredMenu";
import { ListRow } from "../../components/ui/ListRow";

export interface CanvasMenuItem {
  id: string;
  label: string;
  /** The key that does the same, shown as a hint. */
  shortcut?: string;
  run: () => void;
}

/**
 * The page's own right-click menu (v34), at the pointer.
 *
 * It holds nothing new: on selected words the selection popover's actions
 * (Ask, Mark) plus the two copies the clipboard keys already give; on the page,
 * the region mode, fit width and search the header's ⋯ already lists. A second
 * way to reach the same things where a desktop reader's hand already goes —
 * which is why it is counted with the selection popover, not as a face of its
 * own (scripts/complexity-budget.mjs).
 */
export function CanvasContextMenu({
  at,
  items,
  onClose,
}: {
  at: { x: number; y: number } | null;
  items: CanvasMenuItem[];
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span
        ref={anchorRef}
        className="canvas-menu-anchor"
        aria-hidden
        style={at ? { left: at.x, top: at.y } : undefined}
      />
      <AnchoredMenu open={!!at && items.length > 0} onClose={onClose} anchorRef={anchorRef} align="start">
        {items.map((item) => (
          <ListRow
            key={item.id}
            role="menuitem"
            label={item.label}
            trailing={item.shortcut ? <kbd>{item.shortcut}</kbd> : undefined}
            onClick={() => {
              onClose();
              item.run();
            }}
          />
        ))}
      </AnchoredMenu>
    </>
  );
}
