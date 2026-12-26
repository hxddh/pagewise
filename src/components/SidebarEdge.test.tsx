// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarEdge } from "./SidebarEdge";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const open = () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  HTMLElement.prototype.setPointerCapture = () => {};
  const panel = document.createElement("div");
  render(<SidebarEdge panelRef={{ current: panel }} />);
  return { edge: screen.getByRole("separator", { name: "preview.resizeSidebar" }), width: () => panel.style.getPropertyValue("--sidebar-width") };
};

it("is dragged, moved by the arrows, bounded, and remembered apart from the assistant panel (54.0)", () => {
  localStorage.setItem("pagewise.chatWidth", "500");
  const { edge, width } = open();
  expect(width()).toBe("200px");
  fireEvent.pointerDown(edge, { pointerId: 1 });
  fireEvent(window, new MouseEvent("pointermove", { clientX: 310 }));
  expect(width()).toBe("310px");
  fireEvent(window, new MouseEvent("pointermove", { clientX: 900 }));
  expect(width()).toBe("420px");
  fireEvent(window, new MouseEvent("pointermove", { clientX: 300 }));
  fireEvent(window, new MouseEvent("pointerup"));
  fireEvent.keyDown(edge, { key: "ArrowRight" });
  expect(width()).toBe("316px");
  expect(edge.getAttribute("aria-valuenow")).toBe("316");
  cleanup();
  expect(open().width()).toBe("316px");
  expect(localStorage.getItem("pagewise.chatWidth")).toBe("500");
});
