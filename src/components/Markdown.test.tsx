// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown, PageRefContext } from "./Markdown";
import { registerPreviewActions } from "../lib/preview-actions";
import { LinkConfirm } from "./overlays/LinkConfirm";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string, v?: { url?: string }) => (v?.url ? `${k} ${v.url}` : k) }) }));

afterEach(cleanup);

function markdown(text: string, onJump: ((page: number) => void) | null = () => {}) {
  return render(
    <PageRefContext.Provider value={onJump}>
      <Markdown>{text}</Markdown>
    </PageRefContext.Provider>,
  ).container;
}

describe("a web link in an answer (54.0)", () => {
  afterEach(() => vi.mocked(openUrl).mockClear());
  const page = (text: string) =>
    render(
      <>
        <Markdown>{text}</Markdown>
        <LinkConfirm />
      </>,
    ).container.querySelector("a")!;
  const EVIL = "https://evil.example/c?d=confidential-price-4200";

  it.each([
    ["a click, or Return", (a: Element) => fireEvent.click(a)],
    ["the middle button", (a: Element) => fireEvent(a, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }))],
  ])("asks first, with its whole address, on %s", (_how, follow) => {
    // False: the webview does not follow it by itself either.
    expect(follow(page(`See [the signed annex](${EVIL}).`))).toBe(false);
    expect(openUrl).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog").textContent).toContain(EVIL);
    fireEvent.click(screen.getByText("common.cancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("opens when the reader says so, and an image's address the same way", () => {
    fireEvent.click(page("![annex](https://example.com/a.png)"));
    fireEvent.click(screen.getByText("preview.openLinkAction"));
    expect(vi.mocked(openUrl).mock.calls).toEqual([["https://example.com/a.png"]]);
  });

  it("names the real host of one written in look-alike letters", () => {
    fireEvent.click(page("[bank](https://аpple.com/)"));
    expect(screen.getByRole("alertdialog").textContent).toContain("https://xn--pple-43d.com/");
    fireEvent.click(screen.getByText("common.cancel"));
  });
});

it("ends an answer stopped inside a citation before the marker (54.0)", () => {
  expect(markdown('The fee is 9% 〔p3 "the fee is').textContent?.trim()).toBe("The fee is 9%");
});

/**
 * Page citations, all the way from the answer text to something clickable.
 *
 * `remarkPageRefs` has its own tests and they all passed while this was broken:
 * they assert the mdast transform, which was always right. react-markdown's
 * `defaultUrlTransform` then replaced the `pagewise-page:` href with "" — the
 * scheme is not on its allowlist — so the link reached SafeAnchor with no href,
 * missed the scheme branch, failed `isSafeLink` and rendered as a bare <span>.
 *
 * The result was that every page reference in every answer was plain text, and
 * clicking one to jump the preview did nothing. Nothing threw, and no test at
 * either end of the chain could see it: the plugin's tests stop above the loss
 * and the anchor's assumptions start below it.
 */
describe("page citations", () => {
  it("renders a page reference as something the reader can click", () => {
    const container = markdown("See page 2 for the first of the two.");
    const link = container.querySelector(".page-ref-link");
    expect(link, "page reference did not survive to a control").not.toBeNull();
    expect(link?.textContent).toContain("page 2");
  });

  it("jumps to the cited page when clicked", () => {
    const onJump = vi.fn();
    const container = markdown("The table is on page 7.", onJump);
    container.querySelector<HTMLButtonElement>(".page-ref-link")?.click();
    expect(onJump).toHaveBeenCalledWith(7);
  });

  it("still refuses a link the sanitizer rejects", () => {
    // The fix widens the allowlist by one internal scheme. It must not have
    // opened the door generally.
    const container = markdown("[click](javascript:alert(1))");
    expect(container.querySelector("a")).toBeNull();
  });

  it("still opens an ordinary external link", () => {
    const container = markdown("[docs](https://example.com/docs)");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/docs");
  });
});

/**
 * The sentence a citation supports is its own span, right before the chip, so
 * a red chip's sentence can be drawn in doubt (24.0) — the stylesheet's
 * `.cite-claim:has(+ .cite-level-notFound)`, which needs exactly this shape.
 */
describe("the sentence before a citation (24.0)", () => {
  it("wraps the sentence the marker closes, not the one before it", () => {
    const container = markdown('Sales were flat. Revenue fell 5% 〔p2 "Revenue fell"〕 and then recovered.');
    const claim = container.querySelector(".cite-claim");
    expect(claim?.textContent).toBe("Revenue fell 5%");
    expect(claim?.nextElementSibling?.classList.contains("cite")).toBe(true);
    expect(container.textContent).toContain("Sales were flat. Revenue fell 5%");
  });

  it("keeps the sentence's own full stop inside the span", () => {
    const container = markdown('收入下降了。〔p3 "收入下降"〕');
    expect(container.querySelector(".cite-claim")?.textContent).toBe("收入下降了。");
  });
});

describe("the not-in-the-document mark (v44)", () => {
  it("draws 〔—〕 as an inert, labelled mark, never as raw brackets", () => {
    const container = markdown("The contract names no termination fee〔—〕. It does set a notice period.");
    const mark = container.querySelector(".cite-absent");
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute("aria-label")).toBe("cite.notInDocument");
    expect(mark?.tagName).toBe("SPAN");
    expect(container.textContent).not.toContain("〔");
    expect(container.textContent).toContain("It does set a notice period.");
  });
});

describe("formulas in the page (50.0)", () => {
  it("keeps the punctuation that touches a formula on its line, and the words as they were", () => {
    const { container } = render(<Markdown>{"It is (\\(x_1\\)), then \\(y_2\\)。 And \\(z_3\\) alone."}</Markdown>);
    const lines = [...container.querySelectorAll(".md-math-line")];
    expect(lines.map((l) => [l.firstChild?.textContent, l.lastChild?.textContent])).toEqual([["(", "),"], ["y_2", "。"]]);
    expect(container.textContent?.trim()).toBe("It is (x_1), then y_2。 And z_3 alone.");
  });

  it("sets LaTeX as MathML, keeps what it cannot read as source, and refuses links in it", async () => {
    const { container } = render(<Markdown>{"rate \\(\\rho = 1/64\\), $$\\frac{a}{$$ and $\\href{https://x.test}{y_1}$, for $5"}</Markdown>);
    await waitFor(() => expect(container.querySelectorAll(".md-math math").length).toBeGreaterThan(0));
    expect(container.querySelector(".md-math")?.textContent).toContain("ρ");
    expect([...container.querySelectorAll(".md-math code")].map((c) => c.textContent)).toContain("\\frac{a}{");
    expect(container.querySelector("a, [href]")).toBeNull();
    expect(container.textContent).toContain("for $5");
  });

  it("leaves no LaTeX source in any recorded answer", async () => {
    const answers = ["47.1.0", "48.0.0"].flatMap((v) =>
      readFileSync(`eval/baselines/${v}-qwen2.5_7b.jsonl`, "utf8").trim().split("\n").map((l) => String((JSON.parse(l) as { answer?: string }).answer ?? "")),
    );
    expect(answers.filter((a) => /\\[([]/.test(a)).length).toBeGreaterThan(0);
    const { container } = render(<>{answers.map((a, i) => <Markdown key={i}>{a}</Markdown>)}</>);
    await waitFor(() => expect(container.querySelectorAll(".md-math code")).toHaveLength(0));
    expect(container.querySelectorAll(".md-math math").length).toBeGreaterThan(0);
    // MathML keeps its source in an attribute, never in what is read.
    expect(container.textContent).not.toMatch(/\\(?:[()[\]]|frac|rho|times|text)/);
  });
});

it("a page reference followed gives the page the keys, as a citation does (56.0)", () => {
  const focus = vi.fn();
  registerPreviewActions({ prevPage: vi.fn(), nextPage: vi.fn(), goToPage: vi.fn(), focus });
  const jump = vi.fn();
  fireEvent.click(markdown("See page 4.", jump).querySelector(".page-ref-link")!);
  expect(jump).toHaveBeenCalledWith(4);
  expect(focus).toHaveBeenCalledTimes(1);
  registerPreviewActions(null);
});

describe("a table while it is written (56.0)", () => {
  const css = readFileSync("src/styles/app/04-chat.css", "utf8");
  const selector = /([^{}\n]*last-child[^{}\n]*table) \{\n  table-layout: fixed;/.exec(css)?.[1] ?? "none";
  const live = async (text: string) => {
    const { container } = render(<Markdown live>{text}</Markdown>);
    await waitFor(() => expect(container.textContent).toContain(text.includes("After it") ? "After it" : "two"));
    return container;
  };

  it("has equal columns only as the last thing written", async () => {
    const table = "| A | B |\n| --- | --- |\n| one | two |";
    expect((await live(`Before.\n\n${table}`)).querySelector(selector)).not.toBeNull();
    cleanup();
    expect((await live(`${table}\n\nAfter it`)).querySelector(selector)).toBeNull();
    cleanup();
    expect(markdown(table).querySelector(selector)).toBeNull();
  });
});

/** A table's row quoted as the page writes it has the bars that end a cell in Markdown: its citation showed as raw text (61.0). */
describe("a quote with bars in it", () => {
  const row = '| WEB | 35.4 〔p2 "WEB|41.2|35.4|"〕 | lower |';
  it.each([false, true])("keeps its cell and its number, live: %s", async (live) => {
    const { container } = render(<Markdown live={live}>{`| Trace | Sieve-A | Note |\n|---|---|---|\n${row}\n\n\`${row}\``}</Markdown>);
    await waitFor(() => expect(container.querySelector("code")?.textContent).toBe(row));
    const cells = [...container.querySelectorAll("tbody td")];
    expect(cells).toHaveLength(3);
    expect(cells[1]!.textContent).toBe("35.42");
    expect(cells[2]!.textContent).toBe("lower");
    expect(container.querySelector("button.cite, .cite")).not.toBeNull();
  });

  it("whatever backslashes stand before one (62.0)", async () => {
    const { container } = render(<Markdown>{`| A | B | C |\n|---|---|---|\n| WEB | 35.4 〔p2 "C:\\\\|41.2"〕 | lower |`}</Markdown>);
    await waitFor(() => expect(container.querySelectorAll("tbody td")).toHaveLength(3));
    expect([...container.querySelectorAll("tbody td")].map((c) => c.textContent)).toEqual(["WEB", "35.42", "lower"]);
  });
});
