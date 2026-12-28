// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ notes: "I act for the tenant.", saved: [] as string[], fail: false }));
vi.mock("../../lib/reader-notes", () => ({
  MAX_READER_NOTES: 1200,
  loadReaderNotes: async () => store.notes,
  saveReaderNotes: async (text: string) => {
    if (store.fail) throw new Error("disk full");
    return (store.saved.push(text), text);
  },
}));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { takeTyped } from "../../lib/exit-flush";
import { ReaderNotesRow } from "./ReaderNotesRow";

afterEach(() => {
  cleanup();
  store.saved.length = 0;
  store.fail = false;
  vi.useRealTimers();
});

describe("the reader's notes in Settings (45.0)", () => {
  it("shows what is kept, and saves what is written when the field is left", async () => {
    render(<ReaderNotesRow />);
    const field = (await screen.findByDisplayValue("I act for the tenant.")) as HTMLTextAreaElement;
    expect(field.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.change(field, { target: { value: "I act for the landlord." } });
    fireEvent.blur(field);
    expect(store.saved).toEqual(["I act for the landlord."]);
  });

  it("saves after a pause in typing, once", async () => {
    render(<ReaderNotesRow />);
    const field = await screen.findByDisplayValue("I act for the tenant.");
    vi.useFakeTimers();
    fireEvent.change(field, { target: { value: "Answer in English." } });
    fireEvent.change(field, { target: { value: "Answer in English, briefly." } });
    await act(async () => {
      vi.advanceTimersByTime(700);
    });
    expect(store.saved).toEqual(["Answer in English, briefly."]);
  });

  it("saves what is still being typed before the app goes away (56.0)", async () => {
    render(<ReaderNotesRow />);
    const field = await screen.findByDisplayValue("I act for the tenant.");
    fireEvent.change(field, { target: { value: "Tables please." } });
    await act(async () => void (await takeTyped()));
    expect(store.saved).toEqual(["Tables please."]);
  });

  it("says when the notes could not be saved, and tries again when the field is left (v47 review)", async () => {
    const onSaveError = vi.fn();
    render(<ReaderNotesRow onSaveError={onSaveError} />);
    const field = await screen.findByDisplayValue("I act for the tenant.");
    store.fail = true;
    fireEvent.change(field, { target: { value: "Answer in English." } });
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(onSaveError).toHaveBeenCalledTimes(1);
    store.fail = false;
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(store.saved).toEqual(["Answer in English."]);
    expect(onSaveError).toHaveBeenCalledTimes(1);
  });

  it("says so when the save on closing fails", async () => {
    const onSaveError = vi.fn();
    const view = render(<ReaderNotesRow onSaveError={onSaveError} />);
    const field = await screen.findByDisplayValue("I act for the tenant.");
    store.fail = true;
    fireEvent.change(field, { target: { value: "Tables please." } });
    await act(async () => {
      view.unmount();
    });
    expect(onSaveError).toHaveBeenCalledTimes(1);
  });

  it("does not bring back older notes when an older save fails after a newer one was sent (Codex on #254)", async () => {
    const onSaveError = vi.fn();
    render(<ReaderNotesRow onSaveError={onSaveError} />);
    const field = await screen.findByDisplayValue("I act for the tenant.");
    await act(async () => {
      store.fail = true;
      fireEvent.change(field, { target: { value: "Older." } });
      fireEvent.blur(field);
      store.fail = false;
      fireEvent.change(field, { target: { value: "Newer." } });
      fireEvent.blur(field);
    });
    expect(onSaveError).toHaveBeenCalledTimes(1);
    expect(store.saved).toEqual(["Newer."]);
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(store.saved).toEqual(["Newer."]);
  });
});
