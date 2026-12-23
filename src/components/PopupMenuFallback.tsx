import { useRef } from "react";
import { AnchoredMenu } from "./AnchoredMenu";
import { ListRow } from "./ui/ListRow";
import { isApple, modKey } from "../lib/shortcut-display";
import type { PopupMenuItem } from "../lib/native-popup-menu";

export interface FallbackMenu {
  items: readonly PopupMenuItem[];
  at: { x: number; y: number };
}

/** `CmdOrCtrl+Shift+C` as the platform writes it: ⌘⇧C, Ctrl+Shift+C. */
function keyHint(accelerator: string): string {
  const mod = accelerator.replace(/^CmdOrCtrl\+/, modKey());
  return isApple() ? mod.replace(/Shift\+/, "⇧") : mod;
}

/**
 * The same right-click menu, drawn by the webview, for when the system's
 * could not be built or shown (`popupMenu` gave `false`, 47.1.0). The caller
 * has already taken the right-click from the webview, so without this the
 * reader got no menu at all. Not a surface of its own: the menu it stands in for.
 */
export function PopupMenuFallback({ menu, onClose }: { menu: FallbackMenu | null; onClose: () => void }) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span
        ref={anchorRef}
        className="popup-menu-anchor"
        aria-hidden
        style={menu ? { left: menu.at.x, top: menu.at.y } : undefined}
      />
      <AnchoredMenu open={!!menu && menu.items.length > 0} onClose={onClose} anchorRef={anchorRef} align="start">
        {menu?.items.map((item) => (
          <ListRow
            key={item.id}
            role="menuitem"
            label={item.label}
            trailing={item.accelerator ? <kbd>{keyHint(item.accelerator)}</kbd> : undefined}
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
