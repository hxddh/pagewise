// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Modal } from "./Modal";

/**
 * v47 review §3.5-3: a dialog opened from the command palette recorded the
 * palette's input as its opener. The palette is gone by the time the dialog
 * closes, so Escape left the focus on BODY. It goes back to what had focus
 * before the palette opened.
 */
function Harness({ openFirst = false }: { openFirst?: boolean }) {
  const [palette, setPalette] = useState(false);
  const [search, setSearch] = useState(false);
  const paletteInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" onClick={() => setPalette(true)}>
        reader
      </button>
      <Modal open={palette} onClose={() => setPalette(false)} overlayClassName="p" className="p" ariaLabel="palette" initialFocus={paletteInput}>
        <input
          ref={paletteInput}
          aria-label="command"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // As the palette runs a command: close, then the command opens its
            // dialog — or, as a browser may order it, the dialog opens first.
            if (openFirst) {
              setSearch(true);
              setTimeout(() => setPalette(false), 0);
              return;
            }
            setPalette(false);
            setSearch(true);
          }}
        />
      </Modal>
      <Modal
        open={search}
        modal={false}
        onClose={() => setSearch(false)}
        overlayClassName="s"
        className="s"
        ariaLabel="search"
        initialFocus={searchInput}
      >
        <input ref={searchInput} aria-label="find" />
      </Modal>
    </>
  );
}

async function settle() {
  // Radix restores focus from a timer when a focus scope unmounts.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

afterEach(cleanup);

describe("focus after a dialog opened from another one", () => {
  it.each([false, true])("Escape returns to what had focus before the palette, not to BODY (dialog opened first: %s)", async (openFirst) => {
    render(<Harness openFirst={openFirst} />);
    const reader = screen.getByRole("button", { name: "reader" });
    reader.focus();
    fireEvent.click(reader);
    await settle();
    const command = screen.getByRole("textbox", { name: "command" });
    expect(document.activeElement).toBe(command);
    fireEvent.keyDown(command, { key: "Enter" });
    await settle();
    await settle();
    const find = screen.getByRole("textbox", { name: "find" });
    expect(document.activeElement).toBe(find);
    fireEvent.keyDown(find, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("textbox", { name: "find" })).toBeNull();
    expect(document.activeElement).toBe(reader);
  });

  it("a dialog opened directly still returns focus to its opener", async () => {
    render(<Harness />);
    const reader = screen.getByRole("button", { name: "reader" });
    reader.focus();
    fireEvent.click(reader);
    await settle();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "command" }), { key: "Escape" });
    await settle();
    expect(document.activeElement).toBe(reader);
  });
});
