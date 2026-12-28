// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));

it("goes on where the reader scrolled the system's drawing to, before the first page was there", async () => {
  document.body.innerHTML = `<div class="pdf-scroller"></div>`;
  const scrollBy = vi.fn();
  document.querySelector(".pdf-scroller")!.scrollBy = scrollBy;
  invoke.mockResolvedValue(320);
  const { notePageDrawn } = await import("./invoke-cmd");
  notePageDrawn();
  await vi.waitFor(() => expect(scrollBy).toHaveBeenCalledWith({ top: 320, behavior: "instant" }));
  // Told once: a later page moves nothing.
  notePageDrawn();
  await new Promise((r) => setTimeout(r, 30));
  expect(invoke).toHaveBeenCalledTimes(1);
});
