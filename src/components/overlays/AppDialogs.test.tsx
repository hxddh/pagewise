// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { AppDialogs } from "./AppDialogs";

afterEach(cleanup);

const password = (path: string | null, unlock = vi.fn()) => ({ path, wrongPassword: false, submitting: false, unlock, cancel: vi.fn() });
const shown = (prompt: ReturnType<typeof password>, questions = {}) => (
  <I18nProvider>
    <AppDialogs password={prompt} questions={questions} />
  </I18nProvider>
);

it("asks for a document's password, and forgets what was typed for another", () => {
  const first = password("/d/a.pdf");
  const { rerender } = render(shown(first));
  const field = () => document.querySelector<HTMLInputElement>("input[type=password]")!;
  expect(screen.getByText("a.pdf")).toBeTruthy();
  fireEvent.change(field(), { target: { value: "secret" } });
  fireEvent.submit(field().form!);
  expect(first.unlock).toHaveBeenCalledWith("secret");
  rerender(shown(password("/d/b.pdf")));
  expect(field().value).toBe("");
  fireEvent.submit(field().form!);
  expect(first.unlock).toHaveBeenCalledTimes(1);
});

it("asks each question on its own", () => {
  const clear = { open: true, danger: true, message: "Clear it?", confirmLabel: "Clear", onConfirm: vi.fn(), onCancel: vi.fn() };
  render(shown(password(null), { clear, unsaved: { ...clear, open: false, message: "Close?" } }));
  expect(screen.queryByText("Close?")).toBeNull();
  fireEvent.click(screen.getByText("Clear"));
  expect(clear.onConfirm).toHaveBeenCalledTimes(1);
});
