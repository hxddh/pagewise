// @vitest-environment jsdom
/** One answer to "where am I", for the header, the outline and the suggestions (55.0). */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ tops: {} as Record<string, number>, asked: [] as Array<[number, boolean]> }));
vi.mock("../../lib/jump-spot", () => ({
  headingTops: async (_path: string, at: number, headings: Array<{ title: string }>, readText: boolean) => {
    page.asked.push([at, readText]);
    return new Map(headings.filter((h) => h.title in page.tops).map((h) => [h, page.tops[h.title]!]));
  },
}));

import { readingSection, subscribeReadingSection } from "../../lib/reading-section";
import type { DocHeading, LoadedDocument } from "../../lib/types";
import { useReadingSection } from "./useReadingSection";

const outline: DocHeading[] = [["3. Fees", 4], ["4. Term", 5], ["4.1 Start", 5], ["4.2 End", 5], ["5. Notices", 6]].map(([title, p]) => ({ title: title as string, page: p as number, level: 1 }));
let paths = 0;
let doc: LoadedDocument;
const words = "Enough words for a page to be one that has been read. ".repeat(4);
const nonce = { current: 1 };
const now = () => readingSection(doc.path)?.title ?? null;

function open(from: { page: number; fraction: number } | null = { page: 4, fraction: 0.5 }) {
  doc = { path: `/a${(paths += 1)}.pdf`, name: "a", kind: "pdf", totalPages: 9, outline, pages: [4, 5, 6].map((p) => ({ page: p, text: words, charCount: words.length })) } as unknown as LoadedDocument;
  const hook = renderHook(({ d }) => useReadingSection(d, outline, nonce), { initialProps: { d: doc } });
  if (from) act(() => hook.result.current.onRead(from, 0, false));
  return hook;
}

beforeEach(() => {
  page.tops = { "3. Fees": 0.1, "4. Term": 0.4, "4.1 Start": 0.6, "4.2 End": 0.8, "5. Notices": 0.7 };
  page.asked = [];
  nonce.current = 1;
});
afterEach(cleanup);

it("is the last heading at or above the reading line, and is said once a section", async () => {
  const { result } = open();
  await waitFor(() => expect(now()).toBe("3. Fees"));
  const said: Array<string | null> = [];
  const stop = subscribeReadingSection(() => said.push(now()));
  for (let y = 0; y <= 100; y += 1) act(() => result.current.onRead({ page: 5, fraction: y / 100 }, 1000 + y * 8, false));
  stop();
  expect(said).toEqual(["4. Term", "4.1 Start", "4.2 End"]);
});

it("is the heading pressed, though others stand above the line, until the reader reads on", async () => {
  const { result } = open();
  await waitFor(() => expect(page.asked.map(([p]) => p)).toContain(5));
  act(() => {
    result.current.onLand({ page: 5, fraction: 0.4 }, 1000, outline[1]);
    // The view arrives: 4.1 is above the line too.
    result.current.onRead({ page: 5, fraction: 0.7 }, 1320, true);
  });
  expect(now()).toBe("4. Term");
  act(() => result.current.onRead({ page: 5, fraction: 0.72 }, 1340, false));
  expect(now()).toBe("4. Term");
  act(() => result.current.onRead({ page: 5, fraction: 0.79 }, 1400, false));
  expect(now()).toBe("4.1 Start");
});

it("is the heading pressed at the end of the document, where the view cannot take it to the top", async () => {
  const { result } = open({ page: 5, fraction: 0.9 });
  await waitFor(() => expect(now()).toBe("4.2 End"));
  // No scroll at all: the last page is already as high as it goes.
  act(() => result.current.onLand({ page: 6, fraction: 0.012 }, 2000, outline[4]));
  expect(now()).toBe("5. Notices");
  // A page turned since is another place.
  nonce.current = 2;
  act(() => result.current.onRead({ page: 5, fraction: 0.5 }, 2000, true));
  expect(now()).toBe("4. Term");
});

it("is the section at the place, after a link to one", async () => {
  const { result } = open();
  await waitFor(() => expect(page.asked.map(([p]) => p)).toContain(5));
  act(() => result.current.onLand({ page: 5, fraction: 0.612 }, 1000));
  expect(now()).toBe("4.1 Start");
});

it("does not name a page's first section and then another while its headings are looked for", async () => {
  const { result } = open();
  await waitFor(() => expect(now()).toBe("3. Fees"));
  const hook = open(null);
  const said: Array<string | null> = [];
  const stop = subscribeReadingSection(() => said.push(now()));
  act(() => hook.result.current.onRead({ page: 5, fraction: 0.7 }, 0, false));
  await waitFor(() => expect(now()).toBe("4.1 Start"));
  stop();
  expect(said).toEqual(["4.1 Start"]);
  void result;
});

it("goes by the page where nothing is found, and looks again once the page is read", async () => {
  page.tops = {};
  const { result, rerender } = open({ page: 5, fraction: 0.9 });
  await waitFor(() => expect(now()).toBe("4. Term"));
  expect(page.asked).toContainEqual([5, true]);
  page.tops = { "4. Term": 0.1, "4.1 Start": 0.6 };
  rerender({ d: { ...doc, pages: [...doc.pages] } });
  await waitFor(() => expect(now()).toBe("4.1 Start"));
  void result;
});

it("does not have a page read for its headings' sake", async () => {
  const hook = renderHook(() => useReadingSection(doc, outline, nonce));
  doc = { ...doc, path: "/scan.pdf", pages: [] };
  hook.rerender();
  act(() => hook.result.current.onRead({ page: 5, fraction: 0.5 }, 0, false));
  await waitFor(() => expect(page.asked).toContainEqual([5, false]));
});
