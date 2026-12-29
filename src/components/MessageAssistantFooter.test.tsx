// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TextItemRect } from "../lib/types";

/** What `page_text_items` answers per page. */
let pages: Record<number, TextItemRect[]> = {};
vi.mock("../lib/pdf", () => ({ pageTextItems: async (_p: string, page: number) => pages[page] ?? [] }));
vi.mock("../lib/ocr/ocr-service", () => ({ ocrEnabled: () => false, ocrPage: async () => null }));
vi.mock("../i18n", () => ({
  useI18n: () => ({
    locale: "en",
    t: (key: string, vars?: Record<string, string>) =>
      vars ? `${key}(${Object.values(vars).join(",")})` : key,
  }),
}));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));

import { MessageAssistantFooter } from "./MessageAssistantFooter";
import { CitationContext } from "./CitationChip";
import { clearCitationChecks } from "../lib/citation-check";
import { uncitedComparisons } from "../lib/answer-sentences";
import { forgetReadings, noteReadings, readingKey } from "../lib/second-reading-store";
import { clearFindingAnchors } from "../lib/finding-anchors";
import type { PageWiseUIMessage } from "../lib/message-metadata";
import { __resetFindingStoreForTests, getFindings, removeFinding } from "../lib/finding-store";
import { useMemoryStoreBackend } from "../lib/store-testkit";
import { useRecordBridge, type RecordBridge } from "../pages/chat/useRecordBridge";
import type { LoadedDocument } from "../lib/types";

const PATH = "/docs/contract.pdf";
const run = (text: string, y = 700): TextItemRect => ({ text, rect: { x: 72, y, width: 400, height: 12 } });
const MD = '质保期为 36 个月〔p3 "最终验收合格之日起三十六个月"〕。乙方负责维修。';

const message = (text: string): PageWiseUIMessage =>
  ({ id: "a1", role: "assistant", parts: [{ type: "text", text }] }) as PageWiseUIMessage;

const view = (text: string, live: boolean) =>
  render(
    <CitationContext.Provider value={{ path: PATH, totalPages: 10, onReveal: () => {} }}>
      <MessageAssistantFooter message={message(text)} live={live} />
    </CitationContext.Provider>,
  );

beforeEach(() => {
  pages = {};
  clearFindingAnchors();
  clearCitationChecks();
});
afterEach(cleanup);

/**
 * The line under an answer, counting sentences (20.0).
 *
 * Until 20.0 it was suppressed while the answer streamed (`!live`), so the
 * reader saw the checking happen nowhere: the chips were already running as
 * each marker closed, and the line appeared only at the end. And the counts
 * were citations, not sentences, so a sentence with no marker was in no count
 * at all.
 */
describe("the sentence tally under an answer", () => {
  it("shows the verification tally while the answer is still streaming", async () => {
    pages[3] = [run("质保期为最终验收合格之日起三十六个月。")];
    const view0 = view(MD, true);
    const tally = await waitFor(() => {
      const el = view0.container.querySelector(".citation-tally");
      if (!el) throw new Error("no tally while live");
      return el;
    });
    // One sentence verified, one with no marker at all: the denominator is the
    // answer's sentences, and the unmarked one has a word of its own.
    await waitFor(() => expect(tally.getAttribute("title")).toContain("cite.tallyLevel.verified(1)"));
    expect(tally.getAttribute("title")).toContain("cite.tallyLevel.unchecked(1)");
    expect(tally.getAttribute("title")).not.toContain("cite.tallyChecking");
  });

  it("offers Copy, Keep and the rest only once the answer is done (56.0)", () => {
    const { container } = view(MD, true);
    expect(container.querySelector(".message-assistant-toolbar")).not.toBeNull();
    expect(container.querySelector(".message-assistant-actions")).toBeNull();
  });

  it("has no action row under a question that got no answer (57.0)", () => {
    const failed = { ...message(""), metadata: { startedAt: 1 } } as PageWiseUIMessage;
    const { container } = render(<MessageAssistantFooter message={failed} live={false} />);
    expect(container.querySelector(".message-assistant-actions")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
  });

  it("counts a sentence whose check is still running, and stops when it lands", async () => {
    const view0 = view(MD, true);
    const tally = await waitFor(() => {
      const el = view0.container.querySelector(".citation-tally");
      if (!el) throw new Error("no tally while live");
      return el;
    });
    // No page text is mocked: the check ends `unreadable`, which is "look at
    // the page" — never `pending` once it has run.
    await waitFor(() => expect(tally.getAttribute("title")).toContain("cite.tallyLevel.check(1)"));
    expect(tally.getAttribute("title")).not.toContain("cite.tallyChecking");
  });

  it("keeps the denominator at the answer's sentences, not its citations", async () => {
    pages[3] = [run("质保期为最终验收合格之日起三十六个月。")];
    const twoCitations = '质保期为 36 个月〔p3 "最终验收合格之日起三十六个月"〕。乙方负责维修〔p3 "最终验收合格之日起三十六个月"〕。';
    const view0 = view(twoCitations, true);
    const tally = await waitFor(() => {
      const el = view0.container.querySelector(".citation-tally");
      if (!el) throw new Error("no tally while live");
      return el;
    });
    await waitFor(() => expect(tally.getAttribute("title")).toContain("cite.tallyLevel.verified(2)"));
    expect(tally.getAttribute("title")).not.toContain("cite.tallyLevel.unchecked");
  });
});

describe("what the line says beside the answer (48.0)", () => {
  const line = (md: string, metadata = {}) => {
    const v = render(
      <CitationContext.Provider value={{ path: PATH, totalPages: 10, onReveal: () => {} }}>
        <MessageAssistantFooter
          message={{ ...message(md), metadata: { startedAt: 1, finishedAt: 2, ...metadata } } as PageWiseUIMessage}
          live={false}
        />
      </CitationContext.Provider>,
    );
    return waitFor(() => {
      const el = v.container.querySelector(".citation-tally");
      if (!el || !/Level\.(verified|check|notFound)/.test(el.getAttribute("title") ?? "")) throw new Error("no tally");
      return el;
    });
  };

  it("nothing when no sentence needs the reader, and the whole count in More", async () => {
    pages[3] = [run("质保期为最终验收合格之日起三十六个月。")];
    const el = await line(MD);
    expect(el.getAttribute("title")).toContain("cite.tallyLevel.unchecked(1)");
    expect(el.textContent).toBe("");
    fireEvent.click(document.querySelector('[aria-label="agent.moreActions"]')!);
    await waitFor(() => expect(document.querySelector(".anchored-menu-note")?.textContent).toBe(el.getAttribute("title")));
  });

  it("says in the whole count how many sentences the second reading left (55.0)", async () => {
    pages[3] = [run("质保期为最终验收合格之日起三十六个月。")];
    const el = await line(MD, { secondReadingLeft: 7 });
    expect(el.getAttribute("title")).toContain("cite.tallyUnread(7)");
    expect(el.textContent).toBe("");
    cleanup();
    expect((await line(MD, { secondReadingLeft: 0 })).getAttribute("title")).not.toContain("tallyUnread");
  });

  it("only the quotes not found, when there are some", async () => {
    pages[3] = [run("乙方负责维修。")];
    const el = await line(MD);
    await waitFor(() => expect(el.textContent).toBe("cite.tallyLevel.notFound(1)"));
  });
});

describe("the line under an answer after the page is read again (21.1.2)", () => {
  it("counts again with the words now on the page", async () => {
    const { ocrTextReplaced } = await import("../lib/ocr/ocr-events");
    const { act } = await import("@testing-library/react");
    pages[3] = [run("质保期为最终验收合格之日起三十六个月。")];
    const v = view(MD, true);
    const tally = await waitFor(() => {
      const el = v.container.querySelector(".citation-tally");
      if (!el) throw new Error("no tally");
      return el;
    });
    await waitFor(() => expect(tally.getAttribute("title")).toContain("cite.tallyLevel.verified(1)"));
    // The scan was read again with other models: the quoted words are gone.
    pages[3] = [run("质保期为最终验收合格之日起二十四个月。")];
    act(() => ocrTextReplaced(PATH));
    await waitFor(() => expect(tally.getAttribute("title")).not.toContain("cite.tallyLevel.verified(1)"));
  });
});

/**
 * Keep remembers through a tab switch (24.0). "Kept" was the button's own
 * state, so turning to the record and back unmounted it, the answer offered
 * Keep again, and a second press wrote a second identical entry. Kept or not
 * is read from the record now, and the record refuses the copy.
 */
describe("keeping an answer, after turning away and back", () => {
  const backend = useMemoryStoreBackend();
  const doc = { path: PATH, name: "contract.pdf", kind: "pdf", pages: [], totalPages: 10, stamp: "s1" } as LoadedDocument;
  const readPage = (page: number) =>
    ({ type: "tool-read", toolCallId: `r${page}`, state: "output-available", input: { pages: page }, output: { pages: [{ page, text: "x" }] } }) as never;
  const settled = (text: string): PageWiseUIMessage =>
    ({
      id: "a1",
      role: "assistant",
      parts: [readPage(3), { type: "text", text }],
      metadata: { startedAt: 1, finishedAt: 2 },
    }) as PageWiseUIMessage;

  let bridge: RecordBridge | null = null;
  // The footer as the transcript mounts it: Keep wired to the record bridge.
  function Transcript({ text }: { text: string }) {
    const record = useRecordBridge({ doc, messages: []});
    bridge = record;
    return (
      <CitationContext.Provider value={{ path: PATH, totalPages: 10, onReveal: () => {} }}>
        <MessageAssistantFooter
          message={settled(text)}
          onKeep={record.keepClaim}
          onKeepVerified={record.keepVerified}
        />
      </CitationContext.Provider>
    );
  }
  const keepButton = (root: HTMLElement) => {
    const el = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      /record\.(keep|kept)Short/.test(b.textContent ?? ""),
    );
    if (!el) throw new Error("no keep button");
    return el;
  };

  beforeEach(() => {
    backend.reset();
    __resetFindingStoreForTests();
    bridge = null;
  });

  it("still has one entry when the whole answer is kept again", async () => {
    const text = "乙方负责维修，质保期内免费。";
    const first = render(<Transcript text={text} />);
    fireEvent.click(keepButton(first.container));
    expect(getFindings(PATH)).toHaveLength(1);
    await waitFor(() => expect(keepButton(first.container).disabled).toBe(true));

    // Turn to the record and back: the footer is unmounted and mounted anew.
    first.unmount();
    const again = render(<Transcript text={text} />);
    const button = keepButton(again.container);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-label")).toBe("record.kept");
    fireEvent.click(button);
    // And had anything got past the button, the record refuses the copy.
    act(() => bridge!.keepClaim(getFindings(PATH)[0]!.claim, [3], { body: text, messageId: "a1" }));
    expect(getFindings(PATH)).toHaveLength(1);
  });

  it("still has one entry per sentence when the verified sentences are kept again", async () => {
    pages[3] = [run("质保期为最终验收合格之日起三十六个月。")];
    const first = render(<Transcript text={MD} />);
    await waitFor(() => expect(keepButton(first.container).getAttribute("aria-label")).toBe("cite.keepVerified(1)"));
    fireEvent.click(keepButton(first.container));
    expect(getFindings(PATH)).toHaveLength(1);

    first.unmount();
    const again = render(<Transcript text={MD} />);
    await waitFor(() => expect(keepButton(again.container).getAttribute("aria-label")).toBe("cite.keptVerified(1)"));
    expect(keepButton(again.container).disabled).toBe(true);
    const [kept] = getFindings(PATH);
    act(() => bridge!.keepVerified([{ claim: kept!.claim, page: 3, quote: kept!.evidence }], "a1"));
    expect(getFindings(PATH)).toHaveLength(1);
  });

  it("offers Keep again once the entry is removed from the record", async () => {
    const text = "乙方负责维修，质保期内免费。";
    const v = render(<Transcript text={text} />);
    fireEvent.click(keepButton(v.container));
    await waitFor(() => expect(keepButton(v.container).disabled).toBe(true));
    act(() => removeFinding(PATH, getFindings(PATH)[0]!.id));
    await waitFor(() => expect(keepButton(v.container).disabled).toBe(false));
  });
});

/** The usage line rides under a settled answer (docs/MODEL-CONFIG.md), never under one being written. */
describe("the usage line in the footer", () => {
  const finished = (live: boolean) =>
    render(
      <MessageAssistantFooter
        live={live}
        message={
          {
            id: "u1",
            role: "assistant",
            parts: [{ type: "text", text: "Done." }],
            metadata: { startedAt: 1, finishedAt: 2, model: "gpt-5.4-mini", inputTokens: 1200, outputTokens: 300, finishReason: "length" },
          } as PageWiseUIMessage
        }
      />,
    );

  it("says in the row that the answer was cut, and puts the model and tokens first in More", () => {
    const { container } = finished(false);
    // One row under the answer (45.0): the note is in it, the cost line is not.
    expect(container.querySelector(".message-usage-note")?.textContent).toBe("agent.truncated");
    expect(document.querySelector(".message-usage-line")).toBeNull();
    fireEvent.click(container.querySelector<HTMLElement>("[aria-label=\"agent.moreActions\"]")!);
    const line = document.querySelector(".message-usage-line")?.textContent;
    expect(line).toContain("gpt-5.4-mini");
    expect(line).toContain("agent.usageTokens(");
  });

  it("stays out of the way while the answer streams", () => {
    expect(finished(true).container.querySelector(".message-usage")).toBeNull();
  });
});

describe("copying an answer (51.0)", () => {
  const written: string[] = [];
  beforeEach(() => {
    written.length = 0;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void written.push(t) } });
  });

  it("leaves the thinking out, and says which quote was not on its page", async () => {
    pages = { 3: [run("最终验收合格之日起三十六个月")] };
    const text = '质保三十六个月〔p3 "最终验收合格之日起三十六个月"〕。维修免费〔p3 "一切维修均不收取费用"〕。';
    const said = { id: "a1", role: "assistant", metadata: { startedAt: 1 }, parts: [{ type: "reasoning", text: "SECRET THOUGHT" }, { type: "text", text }] } as PageWiseUIMessage;
    const { container } = render(
      <CitationContext.Provider value={{ path: PATH, totalPages: 10, onReveal: () => {} }}>
        <MessageAssistantFooter message={said} live={false} />
      </CitationContext.Provider>,
    );
    const copy = [...container.querySelectorAll("button")].find((b) => /^agent.cop/.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))!;
    await waitFor(async () => {
      fireEvent.click(copy);
      await Promise.resolve();
      expect(written.at(-1)).toMatch(/一切维修均不收取费用” — /);
    });
    expect(written.at(-1)).not.toContain("SECRET THOUGHT");
    expect(written.at(-1)).toContain("“最终验收合格之日起三十六个月”]");
  });
});

it("names the uncited comparison the quick model found at odds with the cited passages (58.0)", async () => {
  const cited = "The byte miss ratio of Sieve-A was 35.4 and that of LRU was 41.2.";
  pages[3] = [run(cited)];
  const claim = "That is 2.1 points lower than LRU.";
  const text = `Sieve-A reaches 35.4 〔p3 "ratio of Sieve-A was 35.4"〕. ${claim}`;
  const view0 = render(
    <CitationContext.Provider value={{ path: PATH, totalPages: 10, onReveal: () => {} }}>
      <MessageAssistantFooter message={{ ...message(text), metadata: { startedAt: 1 } }} />
    </CitationContext.Provider>,
  );
  await waitFor(() => expect(uncitedComparisons(PATH, text)).toHaveLength(1));
  expect(view0.container.textContent).not.toContain("agent.uncitedOff");
  const [found] = uncitedComparisons(PATH, text);
  act(() => noteReadings({ [readingKey(found!.claim, found!.passage)]: true }));
  await waitFor(() => expect(view0.container.textContent).toContain(`agent.uncitedOff(${claim})`));
  forgetReadings();
});
