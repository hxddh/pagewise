// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { ChatNotices } from "./ChatNotices";

afterEach(cleanup);

it("a failed run leads to Settings from the panel, as from the card over the page (55.0)", () => {
  const onOpenSettings = vi.fn();
  render(
    <ChatNotices
      unscanned={0}
      scanDismissed
      onDismissScan={() => {}}
      error={new Error("401")}
      errorMessage="llm.invalidApiKey"
      onRetry={() => {}}
      onOpenSettings={onOpenSettings}
      onDismissError={() => {}}
      interactionBusy={false}
      canRetry
    />,
  );
  expect(screen.getByText("llm.invalidApiKey")).toBeTruthy();
  fireEvent.click(screen.getByText("settings.title"));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
});
