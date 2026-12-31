// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string, v?: object) => `${k}${v ? JSON.stringify(v) : ""}`, locale: "en" }) }));

import { MessageContent } from "./MessageContent";
import { buildPlaybookPrompt, BUILTIN_PLAYBOOKS } from "../lib/playbooks";

const contract = BUILTIN_PLAYBOOKS[0]!;
const prompt = buildPlaybookPrompt(contract, "en");
const draw = (message: object) => render(<MessageContent message={{ id: "m", ...message } as never} />).container;

afterEach(cleanup);

describe("a checklist in the conversation (59.0)", () => {
  it("is its name and how many points, with the points behind the count", () => {
    const task = { title: "Fees of ours", items: [{ key: "Late fee", label: "How much" }], said: "The annex too" };
    const shown = draw({ role: "user", parts: [{ type: "text", text: prompt }], metadata: { task } });
    expect(shown.textContent).toBe('Fees of oursplaybooks.points{"count":1}The annex too');
    const toggle = shown.querySelector("button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(shown.querySelector("li")!.textContent).toBe("Late feeHow much");
  });

  it("is that in an old conversation too, and where it was said to a running answer", () => {
    const count = `{"count":${contract.items.length}}`;
    expect(draw({ role: "user", parts: [{ type: "text", text: prompt }] }).textContent).toBe(`playbooks.contractRiskplaybooks.points${count}`);
    const said = { type: "steering-message", id: "s1", parts: [{ type: "text", text: prompt }] };
    expect(draw({ role: "assistant", parts: [said, { type: "text", text: "Done" }] }).textContent).toContain(`playbooks.contractRisk · playbooks.points${count}`);
  });
});
