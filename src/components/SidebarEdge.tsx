import { useLayoutEffect, type RefObject } from "react";
import { SIDEBAR, useResizeWidth } from "../hooks/useResizeWidth";
import { useI18n } from "../i18n";
import { ResizeHandle } from "./ResizeHandle";

/**
 * The sidebar's edge, dragged or moved with the arrow keys (54.0). It writes the
 * width to `panelRef` as a CSS value, so a drag renders this and not the page.
 */
export function SidebarEdge({ panelRef, shown = true }: { panelRef: RefObject<HTMLElement | null>; shown?: boolean }) {
  const { t } = useI18n();
  const { width, onPointerDown, nudgeWidth, resetWidth, min, max } = useResizeWidth(SIDEBAR);
  useLayoutEffect(() => {
    panelRef.current?.style.setProperty("--sidebar-width", `${width}px`);
  }, [width, panelRef]);
  return shown && (
    <ResizeHandle
      label={t("preview.resizeSidebar")}
      onPointerDown={onPointerDown}
      onNudge={nudgeWidth}
      onReset={resetWidth}
      value={width}
      min={min}
      max={max}
    />
  );
}
