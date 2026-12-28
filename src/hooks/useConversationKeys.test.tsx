// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useConversationKeys } from "./useConversationKeys";

afterEach(cleanup);

it("the page keys in the panel's box read the conversation over it (56.0)", () => {
  const listRef = { current: null as HTMLDivElement | null };
  const stick = { current: true };
  function Panel() {
    return (
      <div onKeyDown={useConversationKeys(listRef, stick).onKeyDown}>
        <div ref={listRef} />
        <form className="composer"><textarea /></form>
      </div>
    );
  }
  const box = render(<Panel />).container.querySelector("textarea")!;
  Object.defineProperty(listRef.current!, "clientHeight", { value: 500 });
  const scrollBy = (listRef.current!.scrollBy = vi.fn() as never) as ReturnType<typeof vi.fn>;
  expect(fireEvent.keyDown(box, { key: "PageUp" })).toBe(false);
  expect(scrollBy).toHaveBeenLastCalledWith({ top: -460, behavior: "auto" });
  expect(fireEvent.keyDown(box, { key: "Home" })).toBe(true);
  expect(scrollBy).toHaveBeenCalledTimes(1);
});
